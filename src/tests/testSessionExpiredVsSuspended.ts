/**
 * Última cuenta conocida sin conexión y regla de sesión caducada ≠ cuenta suspendida (docs/WEB_RUNTIME.md): sin red no
 * cambia nada; caducada o con la contraseña cambiada, se sigue en local y se pide volver a entrar sin perder pendientes;
 * suspendida (respuesta explícita del servidor), el espacio se archiva entero y la puerta lo explica. Transporte sintético.
 */
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { useSimulationStore as store, flushSimulationStorePersistence } from '../store/useSimulationStore';
import { accessGateStage, shouldShowAccessGate } from '../features/session/accessGate';
import { AccessGate } from '../features/session/components/AccessGate';
import { consultantIdentity } from '../features/session/knownAccount';
import { reauthText, sessionStatus } from '../features/session/cloudAccess';
import { serializeSimulationStore } from '../store/persistence/serializeSimulationStore';
import { hydrateSimulationStore } from '../store/persistence/hydrateSimulationStore';
import { BENCHMARK_PROJECT } from '../engine/referenceCase';
import { featureScope } from '../../shared/applicationFeatures';
import { canWrite } from '../../shared/permissions';
import type { ProjectSimulation } from '../types';
import { installSyntheticAccountsApi, sleep, until, withOnline } from './support/syntheticAccountsApi';

const serverUrl = 'https://suspendida.example.invalid';
const org = 'org-suspendida';
const scope = featureScope(serverUrl, org);
const api = installSyntheticAccountsApi(serverUrl, org, [
  { id: 'u-luis', name: 'Luis Batista', email: 'luis@example.invalid', password: 'clave-luis-1', role: 'EDITOR', phone: '809-555-0102', jobTitle: 'Ingeniero' },
  { id: 'u-lina', name: 'Lina Lectora', email: 'lina@example.invalid', password: 'clave-lina-1', role: 'LECTOR' },
]);
const luis = api.user('u-luis');
const initial = { ...store.getState() };
/** React lee el estado inicial al renderizar en el servidor. */
const markup = (element: React.ReactElement) => { Object.assign(store.getInitialState(), store.getState()); return renderToStaticMarkup(element); };
const gate = () => shouldShowAccessGate(store.getState().syncSettings, store.getState().accessBootstrap, { qaFixture: false });
const stage = () => accessGateStage(store.getState().syncSettings, store.getState().accessBlock);
const pending = (id: string) => ({ ...structuredClone(BENCHMARK_PROJECT), id, organizationId: org, syncServerUrl: serverUrl, version: 1, baseVersion: 0, syncStatus: 'pending', updatedAt: new Date().toISOString() }) as ProjectSimulation;
const currentToken = () => store.getState().syncSettings.authToken!;
const signIn = async (id = 'u-luis') => {
  const u = api.user(id);
  store.setState(initial, true);
  store.setState({ syncSettings: { serverUrl, authToken: null, currentUser: null, autoSyncEnabled: false, lastSyncTimestamp: null }, workspaceScope: 'local', organizationWorkspaces: {}, projects: [], activeProjectId: '', accessBootstrap: null, accessBootstrapRun: null, accessBlock: null, knownAccount: null, accountPending: {} });
  api.projects.clear();
  assert.equal((await store.getState().loginUser(u.email, u.password)).success, true);
  assert.deepEqual(await store.getState().runAccessBootstrap(), { status: 'done' });
  await sleep(20);
};

try {
  // ── Última cuenta conocida: de /api/bootstrap, guardada con el espacio y usable sin red.
  await signIn();
  assert.deepEqual(store.getState().knownAccount, api.team.profile('u-luis'));
  flushSimulationStorePersistence();
  const saved = JSON.parse(localStorage.getItem('solarsim-pro-storage')!).state;
  assert.equal(saved.knownAccount.phone, '809-555-0102');
  assert.deepEqual(consultantIdentity(store.getState()), { name: 'Luis Batista', email: 'luis@example.invalid', role: 'EDITOR', phone: '809-555-0102', jobTitle: 'Ingeniero' });
  // Reinicio sin red: misma identidad, rol y permisos; nada bloquea la app.
  api.online = false;
  const restarted = { ...store.getState(), ...structuredClone(serializeSimulationStore(store.getState())) };
  hydrateSimulationStore(restarted);
  assert.equal(shouldShowAccessGate(restarted.syncSettings, restarted.accessBootstrap, { qaFixture: false }), false);
  assert.equal(consultantIdentity(restarted).jobTitle, 'Ingeniero');
  await withOnline(false, async () => {
    const check = await store.getState().validateSession();
    assert.equal(check.valid, false);
    assert.equal(sessionStatus(store.getState().syncSettings), 'active', 'sin red no se decide nada sobre la cuenta');
    await store.getState().refreshKnownAccount();
    assert.equal(store.getState().knownAccount?.phone, '809-555-0102', 'sin red queda la última conocida');
    assert.equal(canWrite(store.getState().syncSettings.currentUser), true);
  });
  api.online = true;
  // Al volver la red se refresca (rol y datos); la cuenta de otra persona nunca se usa como propia.
  Object.assign(luis, { phone: '809-555-9999', version: 5 });
  await store.getState().refreshKnownAccount();
  assert.equal(store.getState().knownAccount?.phone, '809-555-9999');
  assert.equal(store.getState().knownAccount?.version, 5);
  store.getState().applyAccountProfile({ ...api.team.profile('u-lina') });
  assert.equal(store.getState().knownAccount?.id, 'u-luis', 'el perfil de otra cuenta se descarta');
  assert.equal(consultantIdentity({ ...store.getState(), knownAccount: api.team.profile('u-lina') }).phone, '', 'cuenta distinta: solo la sesión');
  // API 2.17.1 sin las rutas nuevas: el arranque termina igual, sin cuenta ampliada.
  api.legacy = true;
  await signIn();
  assert.equal(store.getState().knownAccount, null);
  api.legacy = false;

  // ── Caducada: se sigue en local, se pide volver a entrar y nada pendiente se pierde.
  await signIn();
  store.setState((s) => ({ projects: [...s.projects, pending('p-caducada')] }));
  api.team.tokens.get(currentToken())!.expired = true;
  for (const t of api.team.tokens.values()) t.expired = true;
  await store.getState().syncProjectsWithServer(true);
  await until(() => sessionStatus(store.getState().syncSettings) === 'reauth_required', 'sesión caducada');
  assert.equal(gate(), false, 'la app sigue abierta');
  assert.equal(store.getState().accessBlock, null);
  assert.equal(store.getState().reauthPrompt.open, true);
  assert.equal(store.getState().reauthPrompt.code, 'session_expired');
  assert.equal(store.getState().workspaceScope, scope);
  assert.ok(store.getState().projects.some((p) => p.id === 'p-caducada'));
  assert.equal(consultantIdentity(store.getState()).jobTitle, 'Ingeniero', 'identidad sin sesión');
  assert.notEqual(reauthText('credentials_changed').title, reauthText('session_expired').title);
  assert.match(reauthText('credentials_changed').detail, /temporal/);
  // «Continuar sin conexión» sin red: al reconectar se vuelve a pedir una vez. Descartado con red, solo lo reabre la persona.
  await withOnline(false, () => store.getState().dismissReauthPrompt());
  store.getState().ensureReauthPrompt();
  assert.equal(store.getState().reauthPrompt.open, false, 'sin red no insiste');
  store.getState().ensureReauthPrompt({ reconnected: true });
  assert.equal(store.getState().reauthPrompt.open, true, 'al reconectar pide volver a entrar');
  assert.equal(store.getState().reauthPrompt.code, 'session_expired');
  await withOnline(true, () => store.getState().dismissReauthPrompt());
  store.getState().ensureReauthPrompt({ reconnected: true });
  assert.equal(store.getState().reauthPrompt.open, false, 'una conexión inestable no repite el aviso');
  await store.getState().loginUser(luis.email, luis.password);
  await until(() => api.projects.has('p-caducada'), 'lo pendiente sube al volver a entrar');

  // ── Un 403 sin el código de cuenta suspendida (proxy, portal cautivo) no bloquea: solo caduca.
  await signIn();
  const base = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => (String(input).endsWith('/api/auth/me') ? new Response('<html>403</html>', { status: 403 }) : base(input, init))) as typeof fetch;
  await store.getState().validateSession();
  globalThis.fetch = base;
  assert.equal(store.getState().accessBlock, null);
  assert.equal(sessionStatus(store.getState().syncSettings), 'reauth_required');

  // ── Suspendida: respuesta explícita. El espacio se archiva entero, la puerta bloquea y lo explica.
  await signIn();
  store.setState((s) => ({ projects: [...s.projects, pending('p-suspendida')] }));
  api.team.suspend('u-luis');
  await store.getState().syncProjectsWithServer(true);
  await until(() => !!store.getState().accessBlock, 'cuenta suspendida');
  const onDisk = JSON.parse(localStorage.getItem('solarsim-pro-storage')!).state;
  assert.equal(onDisk.accessBlock?.accountId, 'u-luis', 'el bloqueo llega al disco al momento: cerrar la app no lo salta');
  assert.equal(onDisk.syncSettings.currentUser, null);
  let state = store.getState();
  assert.equal(state.accessBlock?.code, 'account_disabled');
  assert.equal(state.accessBlock?.email, luis.email);
  assert.equal(state.accessBlock?.pendingCount, 1);
  assert.equal(state.syncSettings.currentUser, null);
  assert.equal(state.syncSettings.authToken, null);
  assert.equal(state.workspaceScope, 'local');
  assert.ok(!state.projects.some((p) => p.organizationId === org), 'nada de la organización queda a la vista');
  assert.ok(state.organizationWorkspaces[scope]?.projects.some((p) => p.id === 'p-suspendida'), 'archivado, no borrado');
  assert.equal(gate(), true);
  assert.equal(stage(), 'blocked');
  assert.equal(serializeSimulationStore(state).accessBlock?.email, luis.email, 'sobrevive a un reinicio');
  const html = markup(React.createElement(AccessGate));
  assert.ok(html.includes('Tu cuenta está suspendida'));
  assert.ok(html.includes(luis.email));
  assert.ok(html.includes('1 cambio sin sincronizar'));
  // Con la cuenta aún suspendida el inicio de sesión lo dice y el bloqueo sigue.
  const refused = await store.getState().loginUser(luis.email, luis.password);
  assert.equal(refused.success, false);
  assert.equal(stage(), 'blocked');
  // Reactivada: al entrar vuelve todo y lo pendiente se sube.
  luis.isActive = true;
  assert.equal((await store.getState().loginUser(luis.email, luis.password)).success, true);
  state = store.getState();
  assert.equal(state.accessBlock, null);
  assert.equal(gate(), false);
  await until(() => api.projects.has('p-suspendida'), 'sube lo archivado');

  // ── Suspendida descubierta al volver a entrar tras caducar (login 403 de la cuenta recordada).
  await signIn();
  for (const t of api.team.tokens.values()) t.expired = true;
  await store.getState().validateSession();
  assert.equal(sessionStatus(store.getState().syncSettings), 'reauth_required');
  luis.isActive = false;
  // Otra cuenta suspendida no bloquea a la recordada.
  api.user('u-lina').isActive = false;
  await store.getState().loginUser('lina@example.invalid', 'clave-lina-1');
  assert.equal(store.getState().accessBlock, null, 'era otra cuenta');
  await store.getState().loginUser(luis.email, luis.password);
  assert.equal(store.getState().accessBlock?.code, 'account_disabled');
  assert.equal(gate(), true);
  luis.isActive = true;
  api.user('u-lina').isActive = true;
  console.log('OK testSessionExpiredVsSuspended');
} finally {
  store.setState(initial, true);
}
process.exit(0);
