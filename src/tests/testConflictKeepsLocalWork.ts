// «Usar la versión de la nube» en un conflicto: los cambios de este equipo nunca llegaron al servidor, así que no están en
// el historial de cambios. Antes de sustituirlos se guardan como una copia (salvo que el usuario la rechace); un lector,
// que no puede subir copias, recibe la versión de la nube y el modal le dice que sus cambios se descartan.
import { readFileSync } from 'node:fs';
import { assert, isolateStore, section, suite } from './support/testKitB';
import { BENCHMARK_PROJECT } from '../engine/referenceCase';
import { projectDifferences } from '../store/sync/projectDifferences';
import { useSimulationStore as store } from '../store/useSimulationStore';
import type { ProjectSimulation } from '../types';

const done = suite('ConflictKeepsLocalWork');
isolateStore(store);

const SERVER = 'https://api.sintetica.invalid', ORG = 'org-sintetica', NOW = '2026-12-10T15:00:00.000Z';
const project = (name: string, over: Partial<ProjectSimulation> = {}): ProjectSimulation => ({
  ...structuredClone(BENCHMARK_PROJECT), id: 'p-conflicto', organizationId: ORG, syncServerUrl: SERVER, version: 3, baseVersion: 3,
  syncStatus: 'synced', createdAt: NOW, updatedAt: NOW, lastModifiedAt: NOW, isDeleted: false,
  client: { ...BENCHMARK_PROJECT.client, name, projectId: 'SP-2026-040', quoteNumber: 'SP-2026-040' }, ...over,
});
let autosyncs = 0;
const open = (role: string, local: ProjectSimulation, cloud: ProjectSimulation) => {
  autosyncs = 0;
  store.setState({
    projects: [local], activeProjectId: local.id, projectConflicts: {}, activeConflict: null,
    syncSettings: { ...store.getState().syncSettings, serverUrl: SERVER, authToken: 'tok-sintetico', autoSyncEnabled: false,
      currentUser: { id: 'u1', name: 'Carlos Méndez', email: 'c@sintetica.invalid', role, organizationId: ORG } as never },
    triggerAutoSync: () => { autosyncs++; },
  });
  store.getState().setActiveConflict({ projectId: local.id, localProject: local, serverProject: cloud, localVersion: 3, serverVersion: 4, lastModifiedByName: 'Ana', lastModifiedAt: NOW, diffs: projectDifferences(cloud, local) });
  assert.ok(store.getState().activeConflict, 'conflicto abierto');
};
const cloud = () => project('Hotel Playa Dorada (nube)', { version: 4, baseVersion: 4 });
const local = () => project('Hotel Playa Dorada (este equipo)', { syncStatus: 'conflict' });

await section('un editor que usa la versión de la nube conserva sus cambios como copia', () => {
  open('EDITOR', local(), cloud());
  store.getState().resolveConflict('accept_server');
  const [kept, copy, ...rest] = store.getState().projects;
  assert.equal(rest.length, 0);
  assert.equal(kept.id, 'p-conflicto');
  assert.equal(kept.client.name, 'Hotel Playa Dorada (nube)');
  assert.equal(kept.syncStatus, 'synced');
  assert.equal(kept.baseVersion, 4);
  assert.ok(copy, 'se creó la copia con los cambios de este equipo');
  assert.notEqual(copy.id, 'p-conflicto');
  assert.equal(copy.client.name, 'Hotel Playa Dorada (este equipo) (copia)');
  assert.equal(copy.baseVersion, 0);
  assert.equal(copy.syncStatus, 'pending', 'la copia se sube como propuesta nueva');
  assert.equal(copy.proposalLink?.parentId, 'p-conflicto');
  assert.notEqual(copy.client.projectId, kept.client.projectId);
  assert.equal(store.getState().activeConflict, null);
  assert.equal(autosyncs, 1);
});

await section('rechazar la copia descarta los cambios de este equipo', () => {
  open('EDITOR', local(), cloud());
  store.getState().resolveConflict('accept_server', { keepLocalCopy: false });
  assert.equal(store.getState().projects.length, 1);
  assert.equal(store.getState().projects[0].client.name, 'Hotel Playa Dorada (nube)');
});

await section('sin diferencias de contenido no hay nada que copiar', () => {
  open('EDITOR', { ...cloud(), version: 3, baseVersion: 3, syncStatus: 'conflict' }, cloud());
  store.getState().resolveConflict('accept_server');
  assert.equal(store.getState().projects.length, 1);
  assert.equal(store.getState().projects[0].baseVersion, 4);
});

await section('un lector recibe la versión de la nube sin copia', () => {
  open('LECTOR', local(), cloud());
  store.getState().resolveConflict('accept_server');
  assert.equal(store.getState().projects.length, 1, 'un lector no puede subir una copia');
  assert.equal(store.getState().projects[0].client.name, 'Hotel Playa Dorada (nube)');
});

await section('el modal dice la verdad: nada de «historial local»', () => {
  const source = readFileSync(new URL('../components/common/ConflictResolutionModal.tsx', import.meta.url), 'utf8');
  assert.ok(!source.includes('historial local'), 'ya no existe un historial local');
  assert.ok(source.includes('keepLocalCopy'), 'el modal pasa la elección de la copia');
  assert.match(source, /se descartan/, 'avisa cuando los cambios se pierden');
});

done();
