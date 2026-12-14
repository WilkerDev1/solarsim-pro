/**
 * Cambiar la contraseña cambia la credencial sin cambiar de sesión (los borradores no se remontan), así que una respuesta
 * que salió con la credencial anterior y llega después no puede deshacer el cambio: ni volver a poner
 * `mustChangePassword`, ni quitar el token nuevo, ni abrir la reautenticación. Transporte sintético con respuestas retenidas.
 */
import assert from 'node:assert/strict';
import { useSimulationStore as store } from '../store/useSimulationStore';
import { accessGateStage, accessHold } from '../features/session/accessGate';
import { hydrateSimulationStore } from '../store/persistence/hydrateSimulationStore';
import { SyncService } from '../services/syncService';
import { installSyntheticAccountsApi, json, sleep, until } from './support/syntheticAccountsApi';

const serverUrl = 'https://clave-tardia.example.invalid';
const org = 'org-tardia';
const NEW = 'clave-nueva-sintetica';
const api = installSyntheticAccountsApi(serverUrl, org, [{ id: 'u-caro', name: 'Carolina', email: 'carolina@example.invalid', password: 'temporal-0', mustChangePassword: true, role: 'EDITOR' }]);
const caro = api.user('u-caro');
const initial = { ...store.getState() };
const s = () => store.getState();

/** Retiene una ruta: la petición llega al servidor cuando se le dice (`arrive`) y su respuesta al equipo con `deliver`. */
type Held = { arrive: () => Promise<void>; deliver: () => void };
const server = globalThis.fetch;
const held: Array<Held & { path: string }> = [];
let holding: string | null = null;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const path = new URL(String(input)).pathname;
  if (path !== holding) return server(input, init);
  holding = null;
  let response: Response;
  return new Promise<Response>((resolve) => held.push({ path, arrive: async () => { response = await server(input, init); }, deliver: () => resolve(response) }));
}) as typeof fetch;
const hold = async (path: string, run: () => Promise<unknown>) => {
  holding = path;
  const promise = run();
  await until(() => held.length > 0, `petición a ${path}`);
  return { request: held.pop()!, promise };
};

/** Sesión abierta con una contraseña temporal pendiente y la configuración hecha. */
async function start() {
  await until(() => !s().isSyncing, 'nada en curso');
  store.setState(initial, true);
  store.setState({ syncSettings: { serverUrl, authToken: null, currentUser: null, autoSyncEnabled: false, lastSyncTimestamp: null }, workspaceScope: 'local', organizationWorkspaces: {}, projects: [], activeProjectId: '', accessBootstrap: null, accessBootstrapRun: null });
  Object.assign(caro, { password: 'temporal-0', mustChangePassword: false, isActive: true });
  assert.equal((await s().loginUser(caro.email, 'temporal-0')).success, true);
  assert.deepEqual(await s().runAccessBootstrap(), { status: 'done' });
  caro.mustChangePassword = true;
  await s().syncProjectsWithServer(true);
  assert.equal(accessGateStage(s().syncSettings, s().accessBlock), 'password_change');
  return { generation: s().sessionGeneration, oldToken: s().syncSettings.authToken! };
}
const change = () => s().changePassword(NEW, 'temporal-0');
async function intact({ generation, oldToken }: Awaited<ReturnType<typeof start>>, newToken?: string | null) {
  await sleep(20);
  const { syncSettings, reauthPrompt, sessionGeneration, syncFeedbackMessage } = s();
  assert.ok(syncSettings.authToken && syncSettings.authToken !== oldToken, 'conserva el token nuevo');
  if (newToken) assert.equal(syncSettings.authToken, newToken);
  assert.equal(syncSettings.currentUser?.mustChangePassword, false, 'no vuelve a pedir el cambio');
  assert.equal(reauthPrompt.open, false, 'no pide iniciar sesión');
  assert.equal(sessionGeneration, generation, 'sin cambiar de sesión: los borradores no se remontan');
  assert.doesNotMatch(syncFeedbackMessage ?? '', /expiró/);
  assert.equal(accessGateStage(syncSettings, s().accessBlock), 'bootstrap', 'ni la puerta ni el bloqueo');
  assert.equal((await SyncService.getSessionIdentity(serverUrl, syncSettings.authToken!)).success, true, 'y el token vale');
}

let failures = 0;
async function scenario(name: string, run: () => Promise<void>) {
  try { await run(); console.log(`  ✔ ${name}`); } catch (error) { failures++; console.error(`  ✘ ${name}\n    ${(error as Error).message.split('\n').slice(0, 10).join('\n    ')}`); }
  held.length = 0; holding = null; api.beforePasswordResponse = null;
}

await scenario('/me correcto, llega después del cambio', async () => {
  const before = await start();
  const { request, promise } = await hold('/api/auth/me', () => s().validateSession());
  await request.arrive();
  assert.equal((await change()).success, true);
  const token = s().syncSettings.authToken;
  request.deliver();
  await promise;
  await intact(before, token);
});

await scenario('/me rechazado (credentials_changed), llega después del cambio', async () => {
  const before = await start();
  const { request, promise } = await hold('/api/auth/me', () => s().validateSession());
  assert.equal((await change()).success, true);
  const token = s().syncSettings.authToken;
  await request.arrive();
  request.deliver();
  await promise;
  await intact(before, token);
});

await scenario('/me rechazado entre el cambio en el servidor y su respuesta', async () => {
  const before = await start();
  const { request, promise } = await hold('/api/auth/me', () => s().validateSession());
  const password = await hold('/api/auth/password', change);
  await password.request.arrive();
  await request.arrive();
  request.deliver();
  await promise;
  await sleep(10);
  password.request.deliver();
  assert.deepEqual(await password.promise, { success: true });
  await intact(before);
});

await scenario('una petición de datos rechazada entre el cambio y su respuesta', async () => {
  const before = await start();
  const password = await hold('/api/auth/password', change);
  await password.request.arrive();
  await SyncService.pullProjects(serverUrl, before.oldToken, null);
  await sleep(10);
  password.request.deliver();
  assert.deepEqual(await password.promise, { success: true });
  await intact(before);
});

await scenario('si el cambio no se confirma, el rechazo aplazado sí cierra la sesión', async () => {
  const before = await start();
  const password = await hold('/api/auth/password', async () => s().changePassword(NEW, 'equivocada'));
  api.team.resetPassword('u-caro', 'otra-temporal');
  await SyncService.pullProjects(serverUrl, before.oldToken, null);
  await password.request.arrive();
  password.request.deliver();
  assert.equal(((await password.promise) as { success: boolean }).success, false);
  assert.equal(s().syncSettings.authToken, null);
  assert.equal(s().reauthPrompt.code, 'credentials_changed');
});

await scenario('la respuesta del cambio llega a otra sesión de la misma cuenta, restablecida entretanto: no la desbloquea', async () => {
  await start();
  const password = await hold('/api/auth/password', change);
  await password.request.arrive();
  s().logoutUser();
  api.team.resetPassword('u-caro', 'temporal-1');
  assert.equal((await s().loginUser(caro.email, 'temporal-1')).success, true);
  const token = s().syncSettings.authToken;
  password.request.deliver();
  assert.equal(((await password.promise) as { success: boolean }).success, false);
  assert.equal(s().syncSettings.authToken, token, 'conserva el token vigente');
  assert.equal(s().syncSettings.currentUser?.mustChangePassword, true);
  assert.equal(accessGateStage(s().syncSettings, s().accessBlock), 'password_change');
  assert.deepEqual(await s().changePassword(NEW), { success: true }, 'y el cambio pendiente se completa');
});

await scenario('/refresh de la credencial anterior, correcto o rechazado, después del cambio', async () => {
  for (const early of [true, false]) {
    const before = await start();
    const { request, promise } = await hold('/api/auth/refresh', () => SyncService.refreshToken(serverUrl, before.oldToken));
    if (early) await request.arrive();
    assert.equal((await change()).success, true);
    const token = s().syncSettings.authToken;
    if (!early) await request.arrive();
    request.deliver();
    assert.equal(((await promise) as { success: boolean }).success, early);
    await intact(before, token);
  }
});

await scenario('renovación automática (401 → /refresh) de la credencial anterior, correcta o rechazada, después del cambio', async () => {
  for (const early of [true, false]) {
    const before = await start();
    const base = globalThis.fetch;
    // El token acaba de caducar para una petición de datos; su renovación queda en el aire.
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (new URL(String(input)).pathname !== '/api/sync/pull') return base(input, init);
      globalThis.fetch = base;
      return json({ error: 'Token caducado' }, 401);
    }) as typeof fetch;
    // Salió antes de aparecer la puerta (con ella puesta, el transporte ya no la dejaría salir).
    const user = s().syncSettings.currentUser!;
    store.setState((state) => ({ syncSettings: { ...state.syncSettings, currentUser: { ...user, mustChangePassword: false } } }));
    const { request, promise } = await hold('/api/auth/refresh', () => SyncService.pullProjects(serverUrl, before.oldToken, null));
    store.setState((state) => ({ syncSettings: { ...state.syncSettings, currentUser: user } }));
    if (early) await request.arrive();
    assert.equal((await change()).success, true);
    const token = s().syncSettings.authToken;
    if (!early) await request.arrive();
    request.deliver();
    await promise;
    await intact(before, token);
  }
});

await scenario('la ficha de la cuenta pedida con la credencial anterior no pisa la identidad vigente', async () => {
  const before = await start();
  caro.mustChangePassword = false;
  const user = s().syncSettings.currentUser!;
  store.setState((state) => ({ syncSettings: { ...state.syncSettings, currentUser: { ...user, mustChangePassword: false } } }));
  Object.assign(caro, { name: 'Nombre anterior', version: caro.version + 1 });
  const { request, promise } = await hold('/api/me/profile', () => s().refreshKnownAccount());
  await request.arrive();
  store.setState((state) => ({ syncSettings: { ...state.syncSettings, currentUser: user } }));
  // El cambio trae la identidad vigente; la ficha que la acompaña no llega (sin red a mitad, API anterior).
  Object.assign(caro, { name: 'Nombre vigente', version: caro.version + 1 });
  api.legacy = true;
  try {
    assert.equal((await change()).success, true);
    await until(() => !s().isSyncing, 'fin de la sincronización');
    assert.equal(s().syncSettings.currentUser?.name, 'Nombre vigente');
    request.deliver();
    await promise;
    assert.equal(s().syncSettings.currentUser?.name, 'Nombre vigente');
    assert.notEqual(s().knownAccount?.name, 'Nombre anterior');
    await intact(before);
  } finally { api.legacy = false; caro.name = 'Carolina'; }
});

await scenario('403 password_change_required de la credencial anterior, después del cambio', async () => {
  const before = await start();
  // Salió antes de aparecer la puerta (con ella puesta, el transporte ya no la dejaría salir).
  const user = s().syncSettings.currentUser!;
  store.setState((state) => ({ syncSettings: { ...state.syncSettings, currentUser: { ...user, mustChangePassword: false } } }));
  const { request, promise } = await hold('/api/sync/pull', () => SyncService.pullProjects(serverUrl, before.oldToken, null));
  store.setState((state) => ({ syncSettings: { ...state.syncSettings, currentUser: user } }));
  await request.arrive();
  assert.equal((await change()).success, true);
  request.deliver();
  await promise;
  await intact(before);
});

/** Cierre y apertura con el cambio pendiente: la hidratación real programa su validación silenciosa (necesita `window`). */
function reboot() {
  const saved = JSON.parse(JSON.stringify(s()));
  const state = { ...initial, ...saved } as ReturnType<typeof s>;
  const before = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const timer = globalThis.setTimeout;
  const scheduled: Array<() => void> = [];
  Object.defineProperty(globalThis, 'window', { configurable: true, value: {} });
  globalThis.setTimeout = ((run: () => void) => { scheduled.push(run); return 0; }) as unknown as typeof setTimeout;
  try { hydrateSimulationStore(state); } finally {
    globalThis.setTimeout = timer;
    if (before) Object.defineProperty(globalThis, 'window', before); else delete (globalThis as { window?: unknown }).window;
  }
  store.setState(state, true);
  assert.equal(scheduled.length, 1, 'una sola validación programada');
  return async () => { scheduled[0](); };
}
/** Vigila que el bloqueo no se levante ni un instante: datos, MCP, asistente y sincronización dependen de él. */
function watchHold() {
  let lifted = false;
  const stop = store.subscribe((state) => { lifted ||= !accessHold(state); });
  return () => { stop(); return lifted || !accessHold(s()); };
}
/** Lo que hace App al recuperar el foco o la red. */
const refocus = async () => { for (let i = 0; i < 3; i++) await Promise.all([s().confirmKnownAccount(), s().syncProjectsWithServer(true), s().loadOrganizationAiKey()]); };

await scenario('arranque con el cambio pendiente: una validación, sin ráfaga al recuperar foco o red, ni otra petición', async () => {
  await start();
  store.setState({ knownAccount: null });
  const boot = reboot();
  assert.ok(accessHold(s()));
  const lifted = watchHold();
  api.seen.length = 0;
  await refocus();
  assert.deepEqual(api.seen, [], 'el foco antes de la validación no pregunta');
  const { request } = await hold('/api/auth/me', boot);
  await refocus();
  await request.arrive();
  request.deliver();
  await sleep(20);
  await refocus();
  await sleep(20);
  assert.deepEqual(api.seen, ['GET /api/auth/me'], 'solo la del arranque');
  assert.equal(lifted(), false);
});

await scenario('arranque con la contraseña ya cambiada en otro equipo: la validación lo descubre y pide entrar, sin abrir nada', async () => {
  await start();
  const boot = reboot();
  // Cambiarla en otro equipo invalida este token.
  Object.assign(caro, { password: 'propia-otro-equipo', mustChangePassword: false });
  caro.authVersion++;
  const lifted = watchHold();
  api.seen.length = 0;
  await boot();
  await until(() => !s().syncSettings.authToken, 'credencial rechazada');
  await refocus();
  assert.deepEqual(api.seen, ['GET /api/auth/me', 'POST /api/auth/refresh'], 'el 401 intenta renovar una vez y no se repite');
  assert.equal(accessGateStage(s().syncSettings, s().accessBlock), 'temporary_sign_in');
  assert.equal(s().reauthPrompt.open, false);
  assert.equal(lifted(), false);
  assert.equal((await s().loginUser(caro.email, 'propia-otro-equipo')).success, true, 'y entra con la suya');
  assert.equal(accessHold(s()), null);
});

await scenario('/me dice «sin cambio pendiente» y el ADMIN la restablece antes de que llegue: no levanta el bloqueo', async () => {
  for (const origin of ['validateSession', 'arranque'] as const) {
    await start();
    const run = origin === 'arranque' ? reboot() : () => s().validateSession();
    const lifted = watchHold();
    const { request, promise } = await hold('/api/auth/me', run);
    caro.mustChangePassword = false;
    await request.arrive();
    api.team.resetPassword('u-caro', 'temporal-2');
    api.seen.length = 0;
    request.deliver();
    await promise;
    await sleep(20);
    assert.equal(lifted(), false, `${origin}: el bloqueo no se levanta`);
    assert.equal(s().syncSettings.currentUser?.mustChangePassword, true);
    assert.deepEqual(api.seen, [], `${origin}: no sale ninguna petición de datos`);
  }
});

await scenario('/me de la sesión anterior llega a otra de la misma cuenta, restablecida entretanto: no la desbloquea', async () => {
  await start();
  const { request, promise } = await hold('/api/auth/me', () => s().validateSession());
  caro.mustChangePassword = false;
  await request.arrive();
  s().logoutUser();
  api.team.resetPassword('u-caro', 'temporal-3');
  assert.equal((await s().loginUser(caro.email, 'temporal-3')).success, true);
  const token = s().syncSettings.authToken;
  const lifted = watchHold();
  request.deliver();
  await promise;
  await sleep(20);
  assert.equal(lifted(), false);
  assert.equal(s().syncSettings.authToken, token);
});

store.setState(initial, true);
if (failures) { console.error(`FALLO testPasswordChangeStaleResponses: ${failures}`); process.exit(1); }
console.log('OK testPasswordChangeStaleResponses');
process.exit(0);
