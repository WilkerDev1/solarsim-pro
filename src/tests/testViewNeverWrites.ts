// Mirar una propuesta no la actualiza: abrirla, pasar por el resumen, el simulador y el PDF no sella `updatedAt`, no la deja
// pendiente, no sube nada ni crea un paso de deshacer. Las fichas del catálogo y su número de páginas que deriva la vista
// PDF se completan en local sin contar como edición y viajan con la siguiente edición real. Un escritor del store que no
// cambia el contenido tampoco escribe.
import { readFileSync } from 'node:fs';
import { assert, isolateStore, section, suite } from './support/testKitB';
import { BENCHMARK_PROJECT } from '../engine/referenceCase';
import { useSimulationStore as store } from '../store/useSimulationStore';
import { hydrateSimulationStore } from '../store/persistence/hydrateSimulationStore';
import { serializeSimulationStore } from '../store/persistence/serializeSimulationStore';
import { applyAnnexPlan, planDatasheetAnnexes, unresolvedEquipmentIds, workspaceCatalog } from '../utils/proposalAnnexes';
import type { ProjectSimulation } from '../types';

const done = suite('ViewNeverWrites');
isolateStore(store);

const SERVER = 'https://api.sintetica.invalid', ORG = 'org-sintetica', NOW = '2026-11-30T12:00:00.000Z';
const user = { id: 'u-editor', name: 'Editora Sintética', email: 'e@sintetica.invalid', role: 'EDITOR', organizationId: ORG } as never;
const item = {
  id: 'eq-ficha', type: 'panel', brand: 'QA', modelSeries: 'F', displayName: 'Módulo con ficha', powerW: 620, datasheetAssetId: 'asset-ficha-1',
  organizationId: ORG, syncServerUrl: SERVER, version: 1, createdAt: NOW, updatedAt: NOW,
} as never;
const synced = (): ProjectSimulation => ({
  ...structuredClone(BENCHMARK_PROJECT), id: 'p-synced', organizationId: ORG, syncServerUrl: SERVER, version: 3, baseVersion: 3,
  syncStatus: 'synced', updatedAt: NOW, lastModifiedAt: NOW, isDeleted: false,
  specs: { ...BENCHMARK_PROJECT.specs, panels: BENCHMARK_PROJECT.specs.panels!.map((g) => ({ ...g, catalogItemId: 'eq-ficha' })) },
  customization: { attachedPdfs: [] },
});
let autosyncs = 0;
const setup = (project = synced()) => {
  autosyncs = 0;
  store.setState({
    projects: [project], activeProjectId: '', equipmentCatalog: [...store.getState().equipmentCatalog, item],
    syncSettings: { ...store.getState().syncSettings, serverUrl: SERVER, authToken: 'tok-sintetico', currentUser: user, autoSyncEnabled: true },
    triggerAutoSync: () => { autosyncs++; },
  });
};
const current = () => store.getState().projects[0];
const stamps = () => {
  const p = current();
  return { updatedAt: p.updatedAt, syncStatus: p.syncStatus, baseVersion: p.baseVersion, version: p.version, lastModifiedAt: p.lastModifiedAt };
};
const unchanged = { updatedAt: NOW, syncStatus: 'synced', baseVersion: 3, version: 3, lastModifiedAt: NOW };

await section('abrir y navegar no escribe', () => {
  setup();
  const before = current();
  store.getState().setActiveProject('p-synced', 'project-hub');
  for (const view of ['simulator', 'pdf-preview', 'project-hub', 'dashboard'] as const) store.getState().setActiveView(view);
  assert.equal(current(), before, 'el mismo objeto: nada escribió en la propuesta');
  assert.equal(autosyncs, 0);
  assert.equal(store.getState().canUndo, false);
});

await section('las fichas derivadas al ver el PDF no cuentan como edición', () => {
  setup();
  store.getState().setActiveProject('p-synced');
  store.getState().setActiveView('pdf-preview');
  // Lo que calcula ProposalAnnexSync al montar la vista PDF.
  const state = store.getState();
  const visible = workspaceCatalog(state.equipmentCatalog, SERVER, ORG);
  const plan = applyAnnexPlan(current().customization ?? {}, planDatasheetAnnexes(current(), visible), NOW, unresolvedEquipmentIds(current(), visible));
  assert.equal(plan.changed, true, 'la propuesta necesita su ficha');
  assert.equal(store.getState().setDerivedAnnexes('p-synced', plan.attachedPdfs), true);
  assert.equal(current().customization?.attachedPdfs?.length, 1, 'la ficha queda anexada en este equipo');
  assert.deepEqual(stamps(), unchanged, 'ni sello, ni pendiente, ni versión');
  assert.equal(autosyncs, 0, 'no se encola ninguna subida');
  assert.equal(store.getState().canUndo, false, 'no es un paso de deshacer');
  // El número de páginas, cuando llegan los bytes de la ficha.
  const [annex] = current().customization!.attachedPdfs!;
  assert.equal(annex.pageCountPending, true);
  assert.equal(store.getState().setDerivedAnnexes('p-synced', [{ ...annex, pageCount: 4, fileSize: 2048, pageCountPending: false }]), true);
  assert.equal(current().customization!.attachedPdfs![0].pageCount, 4);
  assert.deepEqual(stamps(), unchanged);
  assert.equal(autosyncs, 0);
  // Nunca toca anexos manuales ni otra parte del documento.
  const manual = { id: 'att-manual', fileName: 'plano.pdf', fileSize: 10, pageCount: 1, title: 'Plano', uploadedAt: NOW, enabled: true, addToTableOfContents: true, origin: 'manual' as const };
  assert.equal(store.getState().setDerivedAnnexes('p-synced', [...current().customization!.attachedPdfs!, manual]), false, 'un anexo manual es una edición');
  assert.equal(current().customization!.attachedPdfs!.length, 1);
  // La siguiente edición real se sella y lleva las fichas consigo.
  const count = current().specs.panels![0].count;
  const committed = store.getState().commitProjectEdits('p-synced', [{ path: 'specs.panels[0].count', value: count + 2 }], { source: 'user' } as never);
  assert.equal(committed.ok, true);
  assert.equal(current().syncStatus, 'pending');
  assert.notEqual(current().updatedAt, NOW);
  assert.equal(current().customization!.attachedPdfs![0].pageCount, 4, 'la ficha viaja con la edición');
  assert.equal(autosyncs, 1);
});

await section('cambiar de equipo con la vista PDF cerrada: la ficha correcta viaja con esa edición', () => {
  // Hasta ahora la subida llevaba la ficha del equipo anterior y la corrección de la vista PDF quedaba solo en local.
  const other = { ...(item as object), id: 'eq-ficha-2', modelSeries: 'G', displayName: 'Módulo nuevo con ficha', powerW: 650, datasheetAssetId: 'asset-ficha-2' } as never;
  const withOldSheet = synced();
  const visibleBefore = workspaceCatalog([item], SERVER, ORG);
  withOldSheet.customization = { attachedPdfs: applyAnnexPlan({}, planDatasheetAnnexes(withOldSheet, visibleBefore), NOW, new Set()).attachedPdfs };
  setup(withOldSheet);
  store.setState({ equipmentCatalog: [...store.getState().equipmentCatalog, other] });
  store.getState().setActiveProject('p-synced', 'simulator');
  assert.deepEqual(current().customization!.attachedPdfs!.map((a) => a.sourceDatasheetKey), ['asset-ficha-1']);
  const committed = store.getState().commitProjectEdits('p-synced', [{ path: 'specs.panels[0].catalogItemId', value: 'eq-ficha-2' }], { source: 'user' } as never);
  assert.equal(committed.ok, true, JSON.stringify(committed));
  assert.equal(current().syncStatus, 'pending');
  assert.deepEqual(current().customization!.attachedPdfs!.map((a) => a.sourceDatasheetKey), ['asset-ficha-2'], 'lo que se sube lleva la ficha del equipo nuevo');
  assert.equal(autosyncs, 1);
  // Abrir después la vista PDF ya no tiene nada que corregir: no escribe.
  const after = current();
  const visible = workspaceCatalog(store.getState().equipmentCatalog, SERVER, ORG);
  assert.equal(applyAnnexPlan(after.customization ?? {}, planDatasheetAnnexes(after, visible), NOW, unresolvedEquipmentIds(after, visible)).changed, false);
  // Deshacer devuelve el equipo y su ficha a la vez.
  store.getState().undo();
  assert.deepEqual(current().customization!.attachedPdfs!.map((a) => a.sourceDatasheetKey), ['asset-ficha-1']);
  // Lo mismo por el camino del dock que no usa rutas (`updateSpecs`).
  store.getState().updateSpecs({ panels: current().specs.panels!.map((g) => ({ ...g, catalogItemId: 'eq-ficha-2' })) });
  assert.deepEqual(current().customization!.attachedPdfs!.map((a) => a.sourceDatasheetKey), ['asset-ficha-2']);
  // Una edición que no toca equipos (margen, cliente…) no reescribe anexos.
  const margin = current().specs.saleMarginMultiplier ?? 1.3;
  const annexes = current().customization!.attachedPdfs;
  store.getState().commitProjectEdits('p-synced', [{ path: 'specs.saleMarginMultiplier', value: margin + 0.1 }], { source: 'user' } as never);
  assert.equal(current().customization!.attachedPdfs, annexes, 'mismo arreglo: no se tocó');
});

await section('una propuesta en la papelera o en conflicto no recibe fichas derivadas', () => {
  setup({ ...synced(), isDeleted: true });
  assert.equal(store.getState().setDerivedAnnexes('p-synced', [{ id: 'att-catalog-x', fileName: 'x.pdf', fileSize: 0, pageCount: 1, title: 'x', uploadedAt: NOW, enabled: true, addToTableOfContents: true, origin: 'catalog' }]), false);
  setup({ ...synced(), syncStatus: 'conflict' });
  assert.equal(store.getState().setDerivedAnnexes('p-synced', []), false);
});

await section('un escritor sin cambios de contenido no escribe', () => {
  setup();
  store.getState().setActiveProject('p-synced');
  store.getState().setActiveView('pdf-preview');
  const before = current();
  store.getState().updateDocumentCustomization({});
  store.getState().updateDocumentCustomization({ attachedPdfs: [] });
  assert.equal(store.getState().updateProjectById('p-synced', () => ({})), true);
  store.getState().updateProjectById('p-synced', (p) => ({ client: { ...p.client } }));
  store.getState().setProjectStatus('p-synced', before.status);
  store.getState().saveActiveProject();
  assert.equal(current(), before, 'mismo objeto');
  assert.equal(store.getState().canUndo, false);
  // «Guardar» sincroniza lo pendiente, pero no inventa una actualización.
  assert.ok(autosyncs <= 1);
  // Un cambio real sí escribe y se sella.
  store.getState().setProjectStatus('p-synced', before.status === 'Final' ? 'Draft' : 'Final');
  assert.equal(current().syncStatus, 'pending');
  assert.notEqual(current().updatedAt, NOW);
});

await section('la vista PDF no llama a escritores de la propuesta', () => {
  const source = readFileSync(new URL('../components/pdf/annexes/ProposalAnnexSync.tsx', import.meta.url), 'utf8');
  for (const writer of ['updateDocumentCustomization', 'updateProjectById', 'updateActiveProject', 'commitProjectEdits', 'saveActiveProject'])
    assert.ok(!source.includes(writer), `ProposalAnnexSync no usa ${writer}`);
  assert.ok(source.includes('setDerivedAnnexes'));
});

await section('lo guardado con «versiones locales» (2.19 y anteriores) se sigue abriendo y deja de ocupar espacio', () => {
  const point = { id: 's1', projectId: 'p-synced', versionNumber: 1, label: 'v1', type: 'manual', authorName: 'QA', createdAt: NOW, systemCapacityKWp: 1, netInvestmentUSD: 1, panelCount: 1, data: synced() };
  const scope = `${SERVER}|${ORG}`;
  const saved = {
    ...store.getState(), projects: [synced()], workspaceScope: scope,
    snapshotsByProject: { 'p-synced': [point] },
    organizationWorkspaces: { local: { projects: [synced()], snapshotsByProject: { 'p-synced': [point] } } },
    accountPending: { [`${scope}|u-otra`]: { projects: [], snapshotsByProject: { 'p-synced': [point] } } },
  } as never as ReturnType<typeof store.getState>;
  assert.doesNotThrow(() => hydrateSimulationStore(saved));
  const holders = [saved, ...Object.values(saved.organizationWorkspaces), ...Object.values(saved.accountPending)] as object[];
  assert.ok(holders.every((holder) => !('snapshotsByProject' in holder)), 'se descarta en el estado, los espacios archivados y las parcelas');
  assert.equal(saved.projects.length, 1, 'las propuestas siguen ahí');
  assert.ok(!('snapshotsByProject' in serializeSimulationStore(saved)), 'y no se vuelve a guardar');
});

done();
