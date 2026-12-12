/**
 * Relevo entre cuentas de la misma organización (puro): qué se aparta con su dueño, qué se queda para la otra cuenta y
 * cómo vuelve. Ida y vuelta sin pérdidas, también con carpetas privadas y equipos de fábrica editados.
 */
import assert from 'node:assert/strict';
import { changeSession, restoreAccountPending, splitAccountPending } from '../store/sync/accountHandover';
import { captureWorkspace, emptyWorkspace, type OrganizationWorkspace } from '../store/sync/organizationWorkspace';
import { createPersistedDocumentAssets } from '../store/persistence/persistedDocumentAssets';
import { useSimulationStore as store } from '../store/useSimulationStore';
import { DEFAULT_EQUIPMENT_CATALOG } from '../data/defaultEquipmentCatalog';
import { featureScope } from '../../shared/applicationFeatures';
import type { SyncSettings, UserProfile } from '../types';

const serverUrl = 'https://relevo.example.invalid';
const scope = featureScope(serverUrl, 'org');
const user = (id: string): UserProfile => ({ id, name: id, email: `${id}@example.invalid`, role: 'EDITOR', organizationId: 'org' });
const session = (id: string | null): SyncSettings => ({ serverUrl, authToken: id ? `t-${id}` : null, currentUser: id ? user(id) : null, autoSyncEnabled: false, lastSyncTimestamp: null });
const factory = DEFAULT_EQUIPMENT_CATALOG[0];
const removed = DEFAULT_EQUIPMENT_CATALOG[1];
const change = (ownerId?: string) => ({ revision: `r-${ownerId}`, ...(ownerId ? { ownerId } : {}), baseVersion: 1 });

const workspace = (): OrganizationWorkspace => ({
  ...emptyWorkspace(),
  lastAccountId: 'ana',
  projectSyncCursor: { scope, serverTimestamp: '2026-12-01T00:00:00.000Z' },
  folders: [
    { id: 'f-sync', name: 'Compartida', baseVersion: 1 },
    { id: 'f-ana', name: 'De Ana', baseVersion: 0 },
    { id: 'f-priv', name: 'Privada de Ana', baseVersion: 0, visibility: 'private', createdById: 'ana' },
  ] as never,
  folderChanges: { 'f-ana': change('ana'), 'f-priv': change('ana') },
  clients: [{ id: 'c1', name: 'Uno' }, { id: 'c2', name: 'Dos' }, { id: 'c3', name: 'Tres' }] as never,
  clientChanges: { c1: change('ana'), c3: change('tercera') },
  clientDeletionQueue: [{ id: 'c9', ownerId: 'ana', baseVersion: 2 }],
  equipmentCatalog: [{ ...factory, displayName: 'Editado por Ana' }, ...DEFAULT_EQUIPMENT_CATALOG.slice(2), { ...factory, id: 'eq-ana', displayName: 'Nuevo de Ana' }],
  equipmentChanges: { [factory.id]: { scope, ...change() }, 'eq-ana': { scope, ...change() } },
  equipmentDeletionQueue: [{ scope, id: removed.id, baseVersion: 1 }],
  deletedEquipmentIds: [removed.id, 'otro-borrado'],
});

const initial = { ...store.getState() };
try {
  // Sin nada pendiente no se copia nada.
  const clean = { ...emptyWorkspace(), lastAccountId: 'ana' };
  const untouched = splitAccountPending(clean, 'ana');
  assert.equal(untouched.parcel, null);
  assert.equal(untouched.workspace, clean);

  const original = workspace();
  const snapshot = structuredClone(original);
  const { workspace: rest, parcel } = splitAccountPending(original, 'ana');
  assert.deepEqual(original, snapshot, 'pura: no muta el espacio');
  assert.deepEqual(rest.folders.map((f) => f.id), ['f-sync']);
  assert.deepEqual(rest.clients.map((c) => c.id), ['c2', 'c3'], 'lo de una tercera cuenta se queda con su dueño anotado');
  assert.deepEqual(Object.keys(rest.clientChanges), ['c3']);
  assert.deepEqual(rest.clientDeletionQueue, []);
  assert.equal(rest.equipmentCatalog.find((e) => e.id === factory.id)?.displayName, factory.displayName, 'vuelve el de fábrica');
  assert.ok(rest.equipmentCatalog.some((e) => e.id === removed.id));
  assert.ok(!rest.equipmentCatalog.some((e) => e.id === 'eq-ana'));
  assert.deepEqual(rest.deletedEquipmentIds, ['otro-borrado']);
  assert.equal(rest.projectSyncCursor, null, 'la siguiente descarga es completa');

  const back = restoreAccountPending(rest, parcel!, scope);
  assert.deepEqual(back.folders.map((f) => f.id).sort(), ['f-ana', 'f-priv', 'f-sync']);
  assert.deepEqual(Object.keys(back.clientChanges).sort(), ['c1', 'c3']);
  assert.deepEqual(back.clientDeletionQueue, original.clientDeletionQueue);
  assert.equal(back.equipmentCatalog.find((e) => e.id === factory.id)?.displayName, 'Editado por Ana');
  assert.ok(back.equipmentCatalog.some((e) => e.id === 'eq-ana'));
  assert.ok(!back.equipmentCatalog.some((e) => e.id === removed.id), 'su borrado pendiente sigue');
  assert.equal(back.equipmentDeletionQueue.length, 1);
  assert.equal(back.tariffMatrix, rest.tariffMatrix, 'los ajustes del espacio no cambian');

  // Un borrador sin firma elegida sigue usando la predeterminada de la organización: que la parcela solo lleve la firma sin
  // sincronizar no la convierte en la de ese borrador.
  const signature = (id: string, isDefault: boolean) => ({ id, kind: 'signature', name: id, isDefault, updatedAt: '2026-12-01T00:00:00.000Z', baseVersion: 1 });
  const signing: OrganizationWorkspace = {
    ...emptyWorkspace(), lastAccountId: 'ana',
    quotations: [{ id: 'q-ana', status: 'draft', design: { showSignature: true } }] as never,
    quotationChanges: { 'q-ana': change('ana') } as never,
    quotationLibrary: { templates: emptyWorkspace().quotationLibrary!.templates, signatures: { items: [signature('s-empresa', true), signature('s-ana', false)], changes: { 's-ana': change('ana') }, deletions: [], cursor: null } } as never,
  };
  const signed = splitAccountPending(signing, 'ana');
  const signedBack = restoreAccountPending(signed.workspace, signed.parcel!, scope);
  assert.equal(signedBack.quotations![0].design.signatureId, undefined, 'el relevo no cambia la firma de una cotización');
  assert.deepEqual(signedBack.quotationLibrary!.signatures.items.map((s) => s.id).sort(), ['s-ana', 's-empresa']);

  // Por la sesión: la carpeta privada pendiente de Ana no queda en ninguna copia del espacio de Beto.
  const ana = { ...initial, ...workspace(), syncSettings: session('ana'), workspaceScope: scope, organizationWorkspaces: { [scope]: workspace() }, accountPending: {} };
  const asBeto = { ...ana, ...changeSession(ana, session('beto')), syncSettings: session('beto') };
  assert.equal(asBeto.lastAccountId, 'beto');
  assert.deepEqual(Object.keys(asBeto.accountPending), [`${scope}|ana`]);
  assert.ok(!JSON.stringify([captureWorkspace(asBeto), asBeto.organizationWorkspaces]).includes('f-priv'));
  const asAna = { ...asBeto, ...changeSession(asBeto, session('ana')) };
  assert.deepEqual(asAna.accountPending, {});
  assert.ok(asAna.folders!.some((f) => f.id === 'f-priv') && asAna.clientChanges!.c1);
  // Sus precios en cola viajan con sus pendientes: la otra cuenta no los tiene, y vuelven iguales y con su registro vivo.
  const priceOf = (n: number, userId: string) => ({ id: `po-${n}`, equipmentId: 'eq-ana', kind: 'generic', priceUSD: n, source: 'manual', observedAt: '2026-12-01T00:00:00.000Z', scope, userId });
  const queued = { pricePending: { observations: [priceOf(1, 'ana'), priceOf(2, 'tercera')], voids: [{ id: 'po-9', scope, userId: 'ana' }] }, proposalPriceLive: { 'p|eq-ana': 'po-1', 'p|eq-x': 'po-servidor' } };
  const pricedAna = { ...ana, ...queued } as never as typeof ana;
  const pricedBeto = { ...pricedAna, ...changeSession(pricedAna, session('beto')), syncSettings: session('beto') };
  assert.deepEqual([pricedBeto.pricePending.observations.map((o) => o.id), pricedBeto.pricePending.voids, pricedBeto.proposalPriceLive], [['po-2'], [], { 'p|eq-x': 'po-servidor' }]);
  const pricedBack = changeSession(pricedBeto, session('ana'));
  assert.deepEqual(pricedBack.pricePending!.observations.map((o) => o.id).sort(), ['po-1', 'po-2']);
  assert.deepEqual([pricedBack.pricePending!.voids, pricedBack.proposalPriceLive], [queued.pricePending.voids, queued.proposalPriceLive]);

  // Renovar o verificar la misma sesión no toca nada.
  assert.equal(changeSession(ana, session('ana')).projectSyncCursor, ana.projectSyncCursor);
  // Un archivo de una versión anterior no dice de quién es: sigue como estaba.
  const legacy = { ...initial, syncSettings: session(null), workspaceScope: 'local', organizationWorkspaces: { [scope]: { ...workspace(), lastAccountId: undefined } }, accountPending: {} };
  const opened = changeSession(legacy, session('beto'));
  assert.deepEqual(Object.keys(opened.clientChanges!), ['c1', 'c3']);
  assert.deepEqual(opened.accountPending, {});

  // Lo apartado también guarda sus imágenes una sola vez y las recupera.
  const logo = `data:image/png;base64,${'QUJD'.repeat(3000)}`;
  const codec = createPersistedDocumentAssets();
  const state = { projects: [], accountPending: { [`${scope}|ana`]: { projects: [{ id: 'p', customization: { coverLogoBase64: logo, headerLogoBase64: logo } }] } } };
  const memory = new Map<string, string>();
  const storage = { getItem: (k: string) => memory.get(k) ?? null, setItem: (k: string, v: string) => void memory.set(k, v), removeItem: (k: string) => void memory.delete(k) };
  codec.encode('qa', state, storage);
  await codec.settled();
  const encoded = JSON.stringify(codec.encode('qa', state, storage));
  assert.ok(!encoded.includes(logo), 'lo apartado guarda referencias, no la imagen repetida');
  assert.deepEqual(createPersistedDocumentAssets().decode('qa', JSON.parse(encoded), storage), state);
  console.log('OK testAccountHandover');
} finally {
  store.setState(initial, true);
}
process.exit(0);
