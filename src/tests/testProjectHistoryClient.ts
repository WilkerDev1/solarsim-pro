// Historial de cambios en el cliente: etiquetas en español del presentador (nunca la ruta técnica), la página que
// descarga la pestaña y «Restaurar a este punto» con un transporte sintético (sin red real).
import { assert, fakeFetch, isolateStore, json, section, suite, type Call } from './support/testKitB';
import { BENCHMARK_PROJECT } from '../engine/referenceCase';
import { useSimulationStore as store } from '../store/useSimulationStore';
import { SyncService } from '../services/syncService';
import {
  formatHistoryValue, groupHistoryChanges, historyEntrySummary, historyFieldLabel, historyKindLabel,
} from '../features/projectHistory/describeHistory';
import type { ProjectHistoryEntry } from '../../shared/projectHistory';
import type { ProjectSimulation } from '../types';

const done = suite('ProjectHistoryClient');
isolateStore(store);

const SERVER = 'https://api.sintetica.invalid', ORG = 'org-sintetica', NOW = '2026-12-10T15:00:00.000Z';
const entry = (over: Partial<ProjectHistoryEntry>): ProjectHistoryEntry => ({
  id: 'h1', projectId: 'p-hist', version: 2, kind: 'edited', source: 'app', authorId: 'u1', authorName: 'Ana', createdAt: NOW, updatedAt: NOW,
  changes: [], changeCount: 0, restorable: true, ...over,
});

await section('el presentador habla en español, nunca en rutas', () => {
  assert.equal(historyFieldLabel('client.name'), 'Nombre del cliente');
  assert.equal(historyFieldLabel('status'), 'Estado de la propuesta');
  assert.equal(historyFieldLabel('commercial.status'), 'Decisión comercial');
  assert.equal(historyFieldLabel('rates.billingTariff'), 'Tarifa de facturación');
  assert.equal(historyFieldLabel('specs.panels[1].selectedSupplierInfo'), 'Proveedor del panel (#2)');
  assert.equal(historyFieldLabel('customization.attachedPdfs[0].title'), 'Título del anexo (#1)');
  // Un texto del documento lleva la etiqueta de su registro (shared/documentTexts).
  const text = historyFieldLabel('customization.texts.aboutUs.intro');
  assert.ok(text && !text.includes('customization'), text);
  for (const path of ['client.name', 'specs.panels[0].count', 'specs.panels[0].unitPriceUSD', 'financials.applyLey5707', 'zzz.desconocido']) {
    assert.ok(!/[.[\]]/.test(historyFieldLabel(path).replace(/\(#\d+\)/, '')), `sin ruta técnica: ${historyFieldLabel(path)}`);
  }
  assert.equal(historyFieldLabel('zzz.desconocido'), 'Otro ajuste');

  assert.equal(formatHistoryValue('financials.applyLey5707', true), 'Sí');
  assert.equal(formatHistoryValue('status', 'Final'), 'Final');
  assert.equal(formatHistoryValue('status', 'Draft'), 'Borrador');
  assert.equal(formatHistoryValue('commercial.status', 'approved'), 'Aprobada');
  assert.equal(formatHistoryValue('customization.headerLogoBase64', { file: true }), 'Imagen o archivo');
  assert.equal(formatHistoryValue('client.name', null), 'Sin valor');
  assert.equal(formatHistoryValue('monthlyConsumption', { items: 30 }), '30 elementos');
  assert.match(formatHistoryValue('specs.panels[0].unitPriceUSD', 95), /^US\$ 95/);

  const groups = groupHistoryChanges([
    { path: 'specs.panels[0].unitPriceUSD', section: 'pricing', before: 95, after: 90 },
    { path: 'client.name', section: 'client', before: 'Hotel', after: 'Hotel Caribe' },
    { path: 'specs.batteries[0]', section: 'equipment', before: null, after: { summary: '2 × Pylontech US5000' }, op: 'added' },
  ]);
  assert.deepEqual(groups.map((g) => g.title), ['Cliente', 'Equipos', 'Precios y costos'], 'ordenados por sección');
  assert.equal(groups[1].lines[0].after, '2 × Pylontech US5000');
  assert.equal(groups[1].lines[0].op, 'added');

  assert.equal(historyKindLabel('created'), 'Propuesta creada');
  assert.equal(historyEntrySummary(entry({ changeCount: 3 })), 'Cambios · 3 campos');
  assert.equal(historyEntrySummary(entry({ changeCount: 0 })), 'Ajustes internos sin campos visibles');
  assert.match(historyEntrySummary(entry({ kind: 'restored', restoredFrom: { entryId: 'h0', version: 1, at: NOW } })), /^Restaurada al punto del .*\(v1\)$/);
});

// ── Transporte sintético (cada sección repone `fetch`: `setup` lo instala) ─────────────────────────────────────────
let calls: Call[] = [];
let respond: (call: Call) => Response = () => json({}, 500);

const user = { id: 'u-editor', name: 'Editora Sintética', email: 'e@sintetica.invalid', role: 'EDITOR', organizationId: ORG } as never;
const synced = (over: Partial<ProjectSimulation> = {}): ProjectSimulation => ({
  ...structuredClone(BENCHMARK_PROJECT), id: 'p-hist', organizationId: ORG, syncServerUrl: SERVER,
  version: 5, baseVersion: 5, syncStatus: 'synced', updatedAt: NOW, lastModifiedAt: NOW, isDeleted: false, client: { ...BENCHMARK_PROJECT.client, name: 'Hotel Caribe actual' }, ...over,
});
let syncs = 0;
const setup = (project = synced(), role = 'EDITOR') => {
  calls = fakeFetch((call) => respond(call));
  syncs = 0;
  store.setState({
    projects: [project], activeProjectId: project.id,
    syncSettings: { ...store.getState().syncSettings, serverUrl: SERVER, authToken: 'tok-sintetico', currentUser: { ...(user as object), role } as never },
    syncProjectsWithServer: async () => { syncs++; return { success: true } as never; },
  });
};

await section('la pestaña descarga una página con cursor; 404 es «aún no está en la nube»', async () => {
  setup();
  respond = () => json({ success: true, entries: [entry({ id: 'h9', version: 5 })], nextCursor: '41' });
  const first = await SyncService.getProjectHistory(SERVER, 'tok', 'p-hist');
  assert.ok(first.success && first.entries[0].id === 'h9' && first.nextCursor === '41');
  await SyncService.getProjectHistory(SERVER, 'tok', 'p-hist', '41');
  assert.equal(calls[0].method, 'GET');
  assert.ok(calls[0].url.endsWith('/api/projects/p-hist/history'), calls[0].url);
  assert.ok(calls[1].url.endsWith('/api/projects/p-hist/history?cursor=41'), calls[1].url);
  respond = () => json({ success: false, error: 'Proyecto no encontrado' }, 404);
  const missing = await SyncService.getProjectHistory(SERVER, 'tok', 'p-otra');
  assert.ok(!missing.success && missing.notFound);
});

await section('restaurar reemplaza la propuesta por la versión nueva de la nube', async () => {
  setup();
  respond = (call) => {
    assert.ok(call.url.includes('/api/projects/p-hist/history/h-created/restore'), call.url);
    assert.deepEqual(call.body, { baseVersion: 5 }, 'CAS sobre la versión confirmada');
    return json({ success: true, project: { ...synced(), client: { ...BENCHMARK_PROJECT.client, name: 'Hotel Caribe original' }, version: 6, baseVersion: undefined, syncStatus: undefined } });
  };
  const result = await store.getState().restoreProjectFromHistory('p-hist', 'h-created');
  assert.deepEqual(result, { success: true });
  const p = store.getState().projects[0];
  assert.equal(p.client.name, 'Hotel Caribe original');
  assert.equal(p.version, 6);
  assert.equal(p.baseVersion, 6);
  assert.equal(p.syncStatus, 'synced');
  assert.equal(calls.length, 1);
});

await section('conflicto: no toca la propuesta y descarga la versión actual', async () => {
  setup();
  respond = () => json({ success: false, error: 'Conflicto de versión', serverVersion: 7 }, 409);
  const result = await store.getState().restoreProjectFromHistory('p-hist', 'h-created');
  assert.equal(result.success, false);
  assert.match(result.error ?? '', /cambió en la nube/);
  assert.equal(store.getState().projects[0].client.name, 'Hotel Caribe actual');
  assert.equal(syncs, 1);
});

await section('fuera de la retención: el mensaje del servidor', async () => {
  setup();
  respond = () => json({ success: false, error: 'Este punto ya no se puede restaurar (fuera de la retención)' }, 410);
  const result = await store.getState().restoreProjectFromHistory('p-hist', 'h-old');
  assert.equal(result.success, false);
  assert.match(result.error ?? '', /retención/);
});

await section('no se restaura sin poder escribir, en la papelera ni con cambios sin subir', async () => {
  for (const [project, role, reason] of [
    [synced(), 'LECTOR', /solo permite consultar/],
    [synced({ isDeleted: true }), 'EDITOR', /papelera/],
    [synced({ syncStatus: 'pending' }), 'EDITOR', /sin subir/],
    [synced({ organizationId: 'otra-org' }), 'EDITOR', /Inicia sesión/],
  ] as const) {
    setup(project, role);
    const result = await store.getState().restoreProjectFromHistory('p-hist', 'h-created');
    assert.equal(result.success, false);
    assert.match(result.error ?? '', reason);
    assert.equal(calls.length, 0, 'ni una petición');
  }
});

done();
