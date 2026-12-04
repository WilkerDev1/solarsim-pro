import assert from 'node:assert/strict';
import { useSimulationStore as store, flushSimulationStorePersistence } from '../store/useSimulationStore';
import { QuotationSyncService } from '../services/quotationSyncService';
import { QuotationLibrarySyncService } from '../services/quotationLibrarySyncService';
import { emptyQuotationContent } from '../../shared/quotations';
import { featureScope } from '../../shared/applicationFeatures';
import type { LibraryKind } from '../types/quotationLibrary';

// El latido de sincronización corre cada 15 s y cada escritura persistida serializa todo el espacio de trabajo en el
// hilo principal (JSON.stringify + localStorage.setItem: decenas de ms con unos MB). La API devuelve en cada listado
// un serverTimestamp nuevo aunque no haya cambios: si cotizaciones, plantillas o firmas guardan ese cursor (o
// rehacen sus colecciones) en un listado vacío, cada latido reescribe todo y la app se traba cada 15 s.
const user = { id: 'qa-editor', name: 'QA', email: 'qa@example.invalid', role: 'EDITOR' as const, organizationId: 'qa-org' };
const serverUrl = 'https://idle-quotations.example.invalid';
const scope = featureScope(serverUrl, user.organizationId);
let clock = Date.parse('2026-12-01T00:00:00.000Z');
const tick = () => new Date((clock += 15_000)).toISOString().replace('Z', '000Z');
const json = (value: unknown, status = 200) => Response.json(value, { status });

const quotation = (version: number, attention = '') => ({
  ...emptyQuotationContent('2026-12-01', { exchangeRate: 60, client: { name: 'Cliente sintético', attention, taxId: '', phone: '', email: '', address: '' } }),
  id: 'qa-quotation', number: 'COT-2026-0001', organizationId: user.organizationId, version, baseVersion: version,
  createdById: user.id, createdBy: user.name, createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z',
});
let quotationsListed: { quotations: unknown[]; deletedIds: string[] } = { quotations: [quotation(1)], deletedIds: [] };
let libraryListed: Record<LibraryKind, { items: unknown[]; deletedIds: string[] }> = { templates: { items: [], deletedIds: [] }, signatures: { items: [], deletedIds: [] } };
const sinceSeen: string[] = [];
const librarySeen: Record<LibraryKind, string[]> = { templates: [], signatures: [] };
QuotationSyncService.setTransportFactory(() => async (path, init = {}) => {
  assert.equal(init.method ?? 'GET', 'GET', 'Sin cambios locales no hay escrituras');
  sinceSeen.push(path);
  return json({ success: true, ...quotationsListed, serverTimestamp: tick(), localOnlyFieldsStored: [] });
});
QuotationLibrarySyncService.setTransportFactory(() => async (kind, path, init = {}) => {
  assert.equal(init.method ?? 'GET', 'GET');
  librarySeen[kind].push(path);
  return json({ success: true, [kind]: libraryListed[kind].items, deletedIds: libraryListed[kind].deletedIds, serverTimestamp: tick() });
});

// Escrituras reales del espacio de trabajo en el almacenamiento (no llamadas a JSON.stringify: la serialización es
// incremental y no siempre pasa por él).
const storage = globalThis.localStorage;
const setItem = storage.setItem;
let persisted = 0;
storage.setItem = (key: string, value: string) => {
  if (key === 'solarsim-pro-storage') persisted++;
  return setItem.call(storage, key, value);
};

async function cycle() {
  persisted = 0;
  const api = store.getState();
  assert.equal((await api.syncQuotationsWithServer()).success, true);
  assert.equal((await store.getState().syncQuotationLibraryWithServer()).success, true);
  flushSimulationStorePersistence();
  return persisted;
}

async function run() {
  store.setState({
    syncSettings: { serverUrl, currentUser: user, authToken: 'synthetic', autoSyncEnabled: false, lastSyncTimestamp: null },
    workspaceScope: scope, organizationWorkspaces: {},
    quotations: [], quotationChanges: {}, quotationDeletionQueue: [], quotationSyncCursor: null,
  });

  // Primer ciclo: descarga completa con una cotización.
  await cycle();
  const primed = store.getState();
  assert.equal(primed.quotations.length, 1);
  assert.equal(primed.quotationSyncCursor?.scope, scope);
  assert.ok(primed.quotationLibrary.templates.cursor && primed.quotationLibrary.signatures.cursor, 'La biblioteca fija sus cursores');

  // Ciclos inactivos: listados vacíos con serverTimestamp nuevo. Cero escrituras; todo conserva su identidad.
  quotationsListed = { quotations: [], deletedIds: [] };
  for (let i = 0; i < 3; i++) {
    assert.equal(await cycle(), 0, `Un latido sin cambios de cotizaciones, plantillas ni firmas no persiste (ciclo ${i + 1})`);
    assert.equal(store.getState().quotationSyncCursor, primed.quotationSyncCursor, 'El cursor de cotizaciones conserva su identidad');
    assert.equal(store.getState().quotations, primed.quotations, 'Las cotizaciones conservan su arreglo');
    assert.equal(store.getState().quotationChanges, primed.quotationChanges);
    assert.equal(store.getState().quotationLibrary, primed.quotationLibrary, 'La biblioteca conserva su identidad');
  }
  assert.ok(sinceSeen.at(-1)!.includes(encodeURIComponent(primed.quotationSyncCursor!.serverTimestamp)), 'La descarga sigue siendo incremental desde el cursor guardado');
  for (const kind of ['templates', 'signatures'] as const)
    assert.ok(librarySeen[kind].at(-1)!.includes(encodeURIComponent(primed.quotationLibrary[kind].cursor!.serverTimestamp)), `La descarga de ${kind} sigue siendo incremental desde su cursor`);

  // Un cambio real del servidor avanza el cursor con una sola escritura.
  quotationsListed = { quotations: [quotation(2, 'Gerencia')], deletedIds: [] };
  assert.equal(await cycle(), 1, 'Un cambio de cotización persiste exactamente una vez');
  const advanced = store.getState();
  assert.equal(advanced.quotations[0].client.attention, 'Gerencia');
  assert.notEqual(advanced.quotationSyncCursor, primed.quotationSyncCursor, 'El cursor avanza con la descarga que describe');
  assert.equal(advanced.quotationLibrary, primed.quotationLibrary, 'La biblioteca sin cambios no se toca');

  // Una lápida sola también es un cambio: se aplica y el cursor avanza.
  quotationsListed = { quotations: [], deletedIds: ['qa-quotation'] };
  await cycle();
  assert.equal(store.getState().quotations.length, 0);
  assert.notEqual(store.getState().quotationSyncCursor, advanced.quotationSyncCursor);
  quotationsListed = { quotations: [], deletedIds: [] };
  libraryListed = { templates: { items: [], deletedIds: ['qa-template-gone'] }, signatures: { items: [], deletedIds: [] } };
  const beforeTombstone = store.getState().quotationLibrary;
  await cycle();
  assert.notEqual(store.getState().quotationLibrary.templates.cursor, beforeTombstone.templates.cursor, 'Una lápida de plantilla avanza su cursor');
  assert.equal(store.getState().quotationLibrary.signatures, beforeTombstone.signatures, 'Las firmas sin cambios conservan su identidad');
}

run()
  .then(() => console.log('Un latido sin cambios de cotizaciones, plantillas ni firmas no reescribe el espacio de trabajo.'))
  .catch((error) => { console.error(error); process.exitCode = 1; })
  .finally(() => {
    storage.setItem = setItem;
    QuotationSyncService.setTransportFactory(null);
    QuotationLibrarySyncService.setTransportFactory(null);
  });
