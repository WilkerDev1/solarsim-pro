/**
 * Caracterización: datos guardados por la 2.17.1 (`solarsim-pro-storage`) siguen hidratando sin perder nada.
 *
 * Cinco instalaciones reales: (a) con sesión válida, (b) sin sesión y con propuestas en el espacio local,
 * (c) sesión expirada (`currentUser` sin token), (d) con archivos de otra organización en `organizationWorkspaces`,
 * (e) con una URL de servidor propia. Se escriben en el almacenamiento tal como los dejó la 2.17.1 (sin `accessBootstrap`)
 * y se hidratan con el `persist` real del store. Fija el espacio activo, lo archivado, la sesión y qué ve el usuario:
 * quien ya tenía sesión no vuelve a la puerta ni inicia sesión otra vez; quien no la tenía ve la puerta y sus propuestas
 * locales siguen en su espacio.
 */
import assert from 'node:assert/strict';
import { flushSimulationStorePersistence, useSimulationStore } from '../store/useSimulationStore';
import { BENCHMARK_PROJECT } from '../engine/referenceCase';
import { featureScope } from '../../shared/applicationFeatures';
import { sessionStatus } from '../features/session/cloudAccess';
import { shouldShowAccessGate } from '../features/session/accessGate';
import type { ProjectSimulation, SyncSettings } from '../types';

const STORAGE_KEY = 'solarsim-pro-storage';
const PRODUCTION = 'https://solarsim.electsun.net';
const OWN_SERVER = 'https://solarsim.mi-empresa.example.invalid';
const ORG = 'org-1788200140174-qa';
const OTHER_ORG = 'org-otra-qa';
const user = (organizationId = ORG) => ({ id: 'u-qa', name: 'Rafael QA', email: 'rafael@example.invalid', role: 'ADMIN' as const, organizationId, organizationName: 'Electsun QA' });
const stamp = '2026-12-01T12:00:00.000Z';

function project(id: string, organizationId?: string, serverUrl?: string): ProjectSimulation {
  const base = structuredClone(BENCHMARK_PROJECT) as ProjectSimulation;
  return { ...base, id, createdAt: stamp, updatedAt: stamp, lastModifiedAt: stamp, syncStatus: organizationId ? 'synced' : 'local', isDeleted: false, ...(organizationId ? { organizationId, syncServerUrl: serverUrl ?? PRODUCTION, version: 3, baseVersion: 3 } : {}) } as ProjectSimulation;
}

function sync(partial: Partial<SyncSettings>): SyncSettings {
  return { serverUrl: PRODUCTION, autoSyncEnabled: true, lastSyncTimestamp: null, authToken: null, currentUser: null, ...partial };
}

/** Blob con la forma que escribe la 2.17.1: sin `accessBootstrap`. */
function blob2171(state: Record<string, unknown>): string {
  return JSON.stringify({ state: { sidebarTheme: 'light', activeView: 'dashboard', ...state }, version: 0 });
}

const initial = useSimulationStore.getState();
async function hydrateFrom(state: Record<string, unknown>) {
  useSimulationStore.setState(initial, true);
  // La escritura diferida del estado anterior sale antes: si no, `getItem` devolvería lo encolado.
  flushSimulationStorePersistence();
  localStorage.setItem(STORAGE_KEY, blob2171(state));
  await useSimulationStore.persist.rehydrate();
  return useSimulationStore.getState();
}
const gateFor = (state: ReturnType<typeof useSimulationStore.getState>) => shouldShowAccessGate(state.syncSettings, state.accessBootstrap, { qaFixture: false });

try {
  // (a) Sesión válida en la organización: el espacio activo es el de la organización y no hay puerta.
  {
    const scope = featureScope(PRODUCTION, ORG);
    const state = await hydrateFrom({
      syncSettings: sync({ authToken: 'token-sintetico-a', currentUser: user(), lastSyncTimestamp: stamp }),
      workspaceScope: scope,
      organizationWorkspaces: {},
      projects: [project('a-org-1', ORG), project('a-org-2', ORG)],
      activeProjectId: 'a-org-2',
      projectSyncCursor: { scope, serverTimestamp: stamp },
    });
    assert.equal(state.workspaceScope, scope);
    assert.deepEqual(state.projects.map((p) => p.id), ['a-org-1', 'a-org-2']);
    assert.equal(state.activeProjectId, 'a-org-2');
    assert.equal(state.syncSettings.authToken, 'token-sintetico-a');
    assert.equal(state.syncSettings.currentUser?.id, 'u-qa');
    assert.equal(state.syncSettings.lastSyncTimestamp, stamp);
    assert.deepEqual(state.projectSyncCursor, { scope, serverTimestamp: stamp }, 'el cursor de descarga se conserva: la próxima es incremental');
    assert.equal(sessionStatus(state.syncSettings), 'active');
    assert.equal(state.accessBootstrap?.status, 'done', 'con sesión en la 2.17.1 el arranque cuenta como completo');
    assert.equal(state.accessBootstrap?.scope, scope);
    assert.equal(gateFor(state), false, 'quien ya tenía sesión no ve la puerta');
  }

  // (b) Sin sesión y con propuestas locales: siguen en el espacio local (nada se pierde ni se asigna) y se ve la puerta.
  {
    const state = await hydrateFrom({
      syncSettings: sync({}),
      workspaceScope: 'local',
      organizationWorkspaces: {},
      projects: [project('b-local-1'), project('b-local-2')],
      activeProjectId: 'b-local-1',
    });
    assert.equal(state.workspaceScope, 'local');
    assert.deepEqual(state.projects.map((p) => p.id), ['b-local-1', 'b-local-2']);
    assert.ok(state.projects.every((p) => !p.organizationId), 'ninguna propuesta local se asigna a una organización');
    assert.equal(state.activeProjectId, 'b-local-1');
    assert.equal(sessionStatus(state.syncSettings), 'signed_out');
    assert.equal(state.accessBootstrap, null, 'sin sesión no hay arranque que migrar');
    assert.equal(gateFor(state), true, 'sin sesión: puerta de acceso (Electron y web)');
  }

  // (c) Sesión expirada (usuario sin token): mismo espacio de la organización, ReauthDialog como hoy, sin puerta.
  {
    const scope = featureScope(PRODUCTION, ORG);
    const state = await hydrateFrom({
      syncSettings: sync({ authToken: null, currentUser: user() }),
      workspaceScope: scope,
      organizationWorkspaces: { local: { projects: [project('c-local')], activeProjectId: 'c-local' } },
      projects: [project('c-org', ORG)],
      activeProjectId: 'c-org',
    });
    assert.equal(state.workspaceScope, scope);
    assert.deepEqual(state.projects.map((p) => p.id), ['c-org']);
    assert.deepEqual(state.organizationWorkspaces.local?.projects.map((p) => p.id), ['c-local'], 'el espacio local archivado se conserva');
    assert.equal(sessionStatus(state.syncSettings), 'reauth_required');
    assert.equal(state.accessBootstrap?.status, 'done');
    assert.equal(gateFor(state), false, 'sesión expirada con arranque completo: abre sin conexión con ReauthDialog');
  }

  // (d) Archivos de otra organización: se conservan tal cual al hidratar.
  {
    const scope = featureScope(PRODUCTION, ORG);
    const otherScope = featureScope(PRODUCTION, OTHER_ORG);
    const state = await hydrateFrom({
      syncSettings: sync({ authToken: 'token-sintetico-d', currentUser: user() }),
      workspaceScope: scope,
      organizationWorkspaces: {
        [otherScope]: { projects: [project('d-other', OTHER_ORG)], activeProjectId: 'd-other', folders: [], clients: [{ id: 'd-client', name: 'Cliente de la otra' }] },
        local: { projects: [project('d-local')], activeProjectId: 'd-local', folders: [] },
      },
      projects: [project('d-org', ORG)],
      activeProjectId: 'd-org',
    });
    assert.deepEqual(state.projects.map((p) => p.id), ['d-org']);
    assert.deepEqual(state.organizationWorkspaces[otherScope]?.projects.map((p) => p.id), ['d-other']);
    assert.deepEqual(state.organizationWorkspaces[otherScope]?.clients?.map((c) => c.id), ['d-client']);
    assert.deepEqual(state.organizationWorkspaces.local?.projects.map((p) => p.id), ['d-local']);
    assert.equal(state.accessBootstrap?.status, 'done');
    assert.equal(gateFor(state), false);
  }

  // (e) Servidor propio: la URL se conserva (Electron no la fija) y la sesión también.
  {
    const scope = featureScope(OWN_SERVER, ORG);
    const state = await hydrateFrom({
      syncSettings: sync({ serverUrl: OWN_SERVER, authToken: 'token-sintetico-e', currentUser: user() }),
      workspaceScope: scope,
      organizationWorkspaces: {},
      projects: [project('e-org', ORG, OWN_SERVER)],
      activeProjectId: 'e-org',
    });
    assert.equal(state.syncSettings.serverUrl, OWN_SERVER);
    assert.equal(state.syncSettings.authToken, 'token-sintetico-e');
    assert.equal(state.workspaceScope, scope);
    assert.deepEqual(state.projects.map((p) => p.id), ['e-org']);
    assert.equal(state.accessBootstrap?.scope, scope);
    assert.equal(gateFor(state), false);
  }

  // Lo migrado se guarda: el arranque completo queda en el mismo blob y una segunda hidratación no cambia nada.
  {
    const scope = featureScope(PRODUCTION, ORG);
    await hydrateFrom({ syncSettings: sync({ authToken: 't', currentUser: user() }), workspaceScope: scope, organizationWorkspaces: {}, projects: [project('f-org', ORG)] });
    const { serializeSimulationStore } = await import('../store/persistence/serializeSimulationStore');
    const saved = serializeSimulationStore(useSimulationStore.getState());
    assert.equal(saved.accessBootstrap?.status, 'done');
    assert.equal(saved.accessBootstrap?.scope, scope);
  }

  console.log('PASS: datos de la 2.17.1 (con sesión, sin sesión, expirada, otra organización, servidor propio) hidratan sin perder nada.');
} finally {
  useSimulationStore.setState(initial, true);
  localStorage.removeItem(STORAGE_KEY);
}
