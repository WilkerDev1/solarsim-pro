/**
 * Caracterización: datos guardados por la 2.17.1 (`solarsim-pro-storage`) siguen hidratando sin perder nada.
 *
 * Cinco instalaciones reales: (a) con sesión válida, (b) sin sesión y con propuestas en el espacio local,
 * (c) sesión expirada (`currentUser` sin token), (d) con archivos de otra organización en `organizationWorkspaces`,
 * (e) con una URL de servidor propia (Electron la fija en producción y archiva su espacio). (a) se repite en Electron, también
 * con la URL de producción escrita de forma equivalente (mayúsculas, `:443`, barra final). Se escriben en el almacenamiento tal como los dejó la 2.17.1 (sin `accessBootstrap`)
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
import { bootstrapForSignIn } from '../features/session/accessBootstrap';
import { pinnedApiOrigin } from '../platform/runtime';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { LocalBackupLinkView } from '../features/session/components/AccessGate';
import { localBackupFileName, localBackupPayload, localWorkspaceBackup } from '../features/session/localWorkspaceBackup';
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
/** Hidrata como Electron empaquetado (puente del preload presente): el servidor queda fijado en producción. */
async function hydrateInElectron(state: Record<string, unknown>) {
  const g = globalThis as { window?: unknown };
  g.window = { location: { origin: 'file://', pathname: '/index.html' }, electronAPI: { checkForUpdates: async () => ({ success: true }) } };
  try {
    assert.equal(pinnedApiOrigin(), PRODUCTION, 'Electron empaquetado: producción');
    return await hydrateFrom(state);
  } finally {
    delete g.window;
  }
}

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

  // (a') Lo mismo en Electron (servidor fijado en producción), también con la URL de producción escrita de otra forma
  // equivalente (mayúsculas, puerto 443 explícito, barra final, espacios): conserva token, espacio y propuestas, sin puerta,
  // y todo queda con el espacio canónico de producción.
  for (const stored of [PRODUCTION, `${PRODUCTION}/`, ` ${PRODUCTION} `, 'https://SolarSim.electsun.net', 'https://solarsim.electsun.net:443', 'HTTPS://SOLARSIM.ELECTSUN.NET:443/']) {
    const storedScope = featureScope(stored, ORG);
    const scope = featureScope(PRODUCTION, ORG);
    const otherStoredScope = featureScope(stored, OTHER_ORG);
    const state = await hydrateInElectron({
      syncSettings: sync({ serverUrl: stored, authToken: 'token-sintetico-a', currentUser: user(), lastSyncTimestamp: stamp }),
      workspaceScope: storedScope,
      organizationWorkspaces: { [otherStoredScope]: { projects: [project('a-otra', OTHER_ORG, stored.trim().replace(/\/+$/, ''))], activeProjectId: 'a-otra', folders: [] } },
      projects: [project('a-org-1', ORG, stored.trim().replace(/\/+$/, '')), { ...project('a-org-2', ORG, stored.trim().replace(/\/+$/, '')), syncStatus: 'pending' }],
      activeProjectId: 'a-org-2',
      projectSyncCursor: { scope: storedScope, serverTimestamp: stamp },
      projectDeletionQueue: [{ scope: storedScope, id: 'a-borrada', baseVersion: 2 }],
    });
    const label = JSON.stringify(stored);
    assert.equal(state.syncSettings.serverUrl, PRODUCTION, label);
    assert.equal(state.syncSettings.authToken, 'token-sintetico-a', `${label}: conserva el token`);
    assert.equal(state.syncSettings.currentUser?.id, 'u-qa', label);
    assert.equal(state.workspaceScope, scope, `${label}: espacio canónico`);
    assert.deepEqual(state.projects.map((p) => p.id), ['a-org-1', 'a-org-2'], `${label}: propuestas en el espacio activo`);
    assert.equal(state.projects.find((p) => p.id === 'a-org-2')?.syncStatus, 'pending', `${label}: el cambio pendiente se conserva`);
    assert.ok(state.projects.every((p) => p.syncServerUrl === PRODUCTION), `${label}: propuestas del servidor canónico`);
    assert.deepEqual(state.projectSyncCursor, { scope, serverTimestamp: stamp }, label);
    assert.deepEqual(state.projectDeletionQueue.map((item) => item.scope), [scope], label);
    assert.deepEqual(Object.keys(state.organizationWorkspaces), [featureScope(PRODUCTION, OTHER_ORG)], `${label}: el archivo de la otra organización con su espacio canónico`);
    assert.equal(state.accessBootstrap?.status, 'done', label);
    assert.equal(state.accessBootstrap?.scope, scope, label);
    assert.equal(gateFor(state), false, `${label}: sin puerta`);
  }

  // (b) Sin sesión y con propuestas locales: siguen en el espacio local (nada se pierde ni se asigna) y se ve la puerta.
  {
    const state = await hydrateFrom({
      syncSettings: sync({}),
      workspaceScope: 'local',
      organizationWorkspaces: {},
      projects: [project('b-local-1'), project('b-local-2')],
      clients: [{ id: 'b-client', name: 'Cliente sin cuenta', createdAt: stamp, updatedAt: stamp }],
      activeProjectId: 'b-local-1',
    });
    assert.equal(state.workspaceScope, 'local');
    assert.deepEqual(state.projects.map((p) => p.id), ['b-local-1', 'b-local-2']);
    assert.ok(state.projects.every((p) => !p.organizationId), 'ninguna propuesta local se asigna a una organización');
    assert.equal(state.activeProjectId, 'b-local-1');
    assert.equal(sessionStatus(state.syncSettings), 'signed_out');
    assert.equal(state.accessBootstrap, null, 'sin sesión no hay arranque que migrar');
    assert.equal(gateFor(state), true, 'sin sesión: puerta de acceso (Electron y web)');

    // Salida mínima: la puerta ofrece exportar una copia .json (formato de respaldo existente) sin asignarlas ni borrarlas.
    const backup = localWorkspaceBackup(state);
    const notice = renderToStaticMarkup(React.createElement(LocalBackupLinkView, { count: backup.projects.length, onExport: () => undefined }));
    assert.ok(notice.includes('Tienes 2 propuestas guardadas en este equipo sin cuenta'), 'aviso discreto en la puerta');
    assert.ok(notice.includes('Exportar copia (.json)'));
    assert.equal(renderToStaticMarkup(React.createElement(LocalBackupLinkView, { count: 0, onExport: () => undefined })), '', 'sin propuestas, nada');
    assert.match(readFileSync('src/features/session/components/AccessGate.tsx', 'utf8'), /\{NO_ACCOUNT_TEXT\}<\/p>\s*<LocalBackupLink \/>/, 'en la tarjeta de inicio de sesión');
    assert.deepEqual(backup.projects.map((p) => p.id), ['b-local-1', 'b-local-2']);
    const payload = localBackupPayload(backup, '2026-12-11T00:00:00.000Z');
    assert.equal(payload.type, 'projects_backup', 'mismo formato que «Exportar todo»');
    assert.equal(payload.totalProjects, 2);
    assert.deepEqual(payload.clients.map((c) => c.id), ['b-client']);
    assert.match(localBackupFileName('2026-12-11T00:00:00.000Z'), /\.json$/);
    // Con sesión siguen conservadas en el archivo `local` y se pueden exportar igual.
    useSimulationStore.getState().setSyncSettings({ authToken: 'token-sintetico-b', currentUser: user() });
    const signedIn = useSimulationStore.getState();
    assert.notEqual(signedIn.workspaceScope, 'local');
    assert.deepEqual(signedIn.organizationWorkspaces.local?.projects.map((p) => p.id), ['b-local-1', 'b-local-2'], 'archivadas, no asignadas');
    assert.deepEqual(localWorkspaceBackup(signedIn).projects.map((p) => p.id), ['b-local-1', 'b-local-2']);
    assert.ok(localWorkspaceBackup(signedIn).projects.every((p) => !p.organizationId));
    // El archivo se importa con el importador de siempre.
    useSimulationStore.getState().logoutUser();
    useSimulationStore.setState({ projects: [], organizationWorkspaces: {} });
    const imported = useSimulationStore.getState().importProjectsFromJSON(JSON.parse(JSON.stringify(payload)));
    assert.equal(imported.success, true);
    assert.equal(imported.count, 2);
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
        [otherScope]: { projectSyncCursor: { scope: otherScope, serverTimestamp: stamp }, projects: [project('d-other', OTHER_ORG)], activeProjectId: 'd-other', folders: [], clients: [{ id: 'd-client', name: 'Cliente de la otra' }] },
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
    // La otra organización ya tenía sus datos en el equipo: volver a ella no repite la primera configuración.
    assert.equal(bootstrapForSignIn(state.accessBootstrap, otherScope).status, 'done', 'el espacio archivado cuenta como configurado');
  }

  // (d bis) Archivo cuya descarga nunca terminó (sin cursor, o con el de otro espacio): se conserva, pero no cuenta como configurado.
  {
    const scope = featureScope(PRODUCTION, ORG);
    const otherScope = featureScope(PRODUCTION, OTHER_ORG);
    for (const projectSyncCursor of [undefined, null, { scope, serverTimestamp: stamp }]) {
      const state = await hydrateFrom({
        syncSettings: sync({ authToken: 'token-sintetico-d', currentUser: user() }),
        workspaceScope: scope,
        organizationWorkspaces: { [otherScope]: { projectSyncCursor, projects: [project('d-parcial', OTHER_ORG)], activeProjectId: 'd-parcial', folders: [], clients: [] } },
        projects: [project('d-org', ORG)],
        activeProjectId: 'd-org',
      });
      assert.deepEqual(state.organizationWorkspaces[otherScope]?.projects.map((p) => p.id), ['d-parcial']);
      assert.equal(state.accessBootstrap?.status, 'done', 'el espacio activo sigue configurado');
      assert.equal(bootstrapForSignIn(state.accessBootstrap, otherScope).status, 'pending', 'un archivo a medias pasa por la primera configuración');
    }
  }

  // (e) Servidor propio: Electron fija producción. La URL antigua no bloquea la puerta: su espacio se archiva sin perder
  // nada, su sesión se suelta y la puerta pide entrar en producción (Ajustes la muestra en solo lectura).
  {
    const ownScope = featureScope(OWN_SERVER, ORG);
    const g = globalThis as { window?: unknown };
    g.window = { location: { origin: 'file://', pathname: '/index.html' }, electronAPI: { checkForUpdates: async () => ({ success: true }) } };
    let state;
    try {
      assert.equal(pinnedApiOrigin(), PRODUCTION, 'Electron empaquetado: producción');
      state = await hydrateFrom({
        syncSettings: sync({ serverUrl: OWN_SERVER, authToken: 'token-sintetico-e', currentUser: user() }),
        workspaceScope: ownScope,
        organizationWorkspaces: {},
        projects: [project('e-org', ORG, OWN_SERVER)],
        activeProjectId: 'e-org',
      });
    } finally {
      delete g.window;
    }
    assert.equal(state.syncSettings.serverUrl, PRODUCTION);
    assert.equal(state.syncSettings.authToken, null);
    assert.equal(state.syncSettings.currentUser, null);
    assert.equal(state.workspaceScope, 'local');
    assert.deepEqual(state.organizationWorkspaces[ownScope]?.projects.map((p) => p.id), ['e-org'], 'el espacio del servidor propio queda archivado');
    assert.equal(state.accessBootstrap, null);
    assert.equal(gateFor(state), true, 'la puerta pide entrar en producción');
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
