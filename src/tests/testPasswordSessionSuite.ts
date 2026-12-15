// Suite consolidada «Password and session». Cada sección es una suite original (su nombre) con todas sus comprobaciones; el kit
// restaura store, fetch y localStorage entre secciones.
import { isolateStore, section, suite } from './support/testKitB';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { featureScope } from '../../shared/applicationFeatures';
import { canWrite } from '../../shared/permissions';
import { BENCHMARK_PROJECT } from '../engine/referenceCase';
import { accessGateStage, passwordChangePending, shouldShowAccessGate, accessHold } from '../features/session/accessGate';
import { cloudAccess, reauthText, sessionStatus } from '../features/session/cloudAccess';
import { AccessGate } from '../features/session/components/AccessGate';
import { PasswordChangeCard } from '../features/session/components/PasswordChangeCard';
import { SignOutDialog, SignOutDialogView } from '../features/session/components/SignOutDialog';
import { consultantIdentity } from '../features/session/knownAccount';
import { passwordChangeError, passwordRules, validateNewPassword } from '../features/session/passwordChange';
import { pendingChanges, pendingChangesText } from '../features/session/pendingChanges';
import { SyncService } from '../services/syncService';
import { hydrateSimulationStore } from '../store/persistence/hydrateSimulationStore';
import { registerPersistFlush } from '../store/persistence/persistFlush';
import { serializeSimulationStore } from '../store/persistence/serializeSimulationStore';
import { useSimulationStore as store, flushSimulationStorePersistence } from '../store/useSimulationStore';
import type { ProjectSimulation } from '../types';
import { installSyntheticAccountsApi, until, json, sleep, withOnline } from './support/syntheticAccountsApi';

const done = suite('Password and session');
isolateStore(store);

/**
 * «Crea tu nueva contraseña» dentro de la puerta de acceso: contraseña temporal → cambio → arranque; 403
 * `password_change_required` tardío sin perder nada local; errores por `code`, 429, sin conexión; la contraseña temporal
 * nunca llega al disco ni al estado. Transporte sintético.
 */
await section('PasswordChangeGate', async () => {
  const serverUrl = 'https://cambio-clave.example.invalid';
  const org = 'org-clave';
  const scope = featureScope(serverUrl, org);
  const TEMP = 'temporal-Xy7-sintetica';
  const NEW = 'mi-clave-nueva-sintetica';
  const api = installSyntheticAccountsApi(serverUrl, org, [{ id: 'u-caro', name: 'Carolina Ventura', email: 'carolina@example.invalid', password: TEMP, mustChangePassword: true, role: 'EDITOR', phone: '809-555-0101', jobTitle: 'Asesora' }, { id: 'u-otro', name: 'Otro Usuario', email: 'otro@example.invalid', password: 'clave-de-otro', role: 'EDITOR' }]);
  const caro = api.user('u-caro');
  const initial = { ...store.getState() };
  /** React lee el estado inicial al renderizar en el servidor. */
  const markup = (element: React.ReactElement) => { Object.assign(store.getInitialState(), store.getState()); return renderToStaticMarkup(element); };
  const gate = () => shouldShowAccessGate(store.getState().syncSettings, store.getState().accessBootstrap, { qaFixture: false });
  const stage = () => accessGateStage(store.getState().syncSettings, store.getState().accessBlock);
  const project = (id: string, extra: Partial<ProjectSimulation> = {}) => ({ ...structuredClone(BENCHMARK_PROJECT), id, organizationId: org, syncServerUrl: serverUrl, version: 1, baseVersion: 1, syncStatus: 'synced', updatedAt: '2026-12-01T00:00:00.000Z', ...extra }) as ProjectSimulation;
  const reset = () => {
    store.setState(initial, true);
    store.setState({ syncSettings: { serverUrl, authToken: null, currentUser: null, autoSyncEnabled: false, lastSyncTimestamp: null }, workspaceScope: 'local', organizationWorkspaces: {}, projects: [], activeProjectId: '', accessBootstrap: null, accessBootstrapRun: null });
    api.seen.length = 0; api.bodies.length = 0; api.online = true; api.team.passwordLimited = false; api.beforePasswordResponse = null;
    Object.assign(caro, { password: TEMP, mustChangePassword: true, isActive: true });
  };
  // ── Reglas puras ─────────────────────────────────────────────────────────────────────────────────────────────────────
  assert.deepEqual(passwordRules('corta', () => false), { length: false, different: true });
  assert.deepEqual(passwordRules('', () => false), { length: false, different: false }, 'vacía no cumple nada');
  assert.deepEqual(passwordRules(TEMP, (value) => value === TEMP), { length: true, different: false });
  assert.deepEqual(validateNewPassword({ next: 'corta', repeat: 'corta', isCurrent: () => false }), { field: 'next', message: 'La contraseña debe tener al menos 8 caracteres.' });
  assert.deepEqual(validateNewPassword({ next: 'x'.repeat(257), repeat: 'x'.repeat(257), isCurrent: () => false }), { field: 'next', message: 'La contraseña puede tener hasta 256 caracteres.' });
  assert.deepEqual(validateNewPassword({ next: TEMP, repeat: TEMP, isCurrent: (v) => v === TEMP }), { field: 'next', message: 'Elige una contraseña distinta de la temporal.' });
  assert.deepEqual(validateNewPassword({ next: NEW, repeat: 'otra', isCurrent: () => false }), { field: 'repeat', message: 'Las contraseñas no coinciden.' });
  assert.equal(validateNewPassword({ next: NEW, repeat: NEW, isCurrent: () => false }), null);
  assert.deepEqual(validateNewPassword({ next: NEW, repeat: NEW, current: '', isCurrent: () => false }), { field: 'current', message: 'Escribe la contraseña temporal que te dieron.' });
  // Por `code`, nunca por el texto: cada error va a su campo y en español.
  assert.equal(passwordChangeError({ code: 'wrong_current_password' }).field, 'current');
  assert.equal(passwordChangeError({ code: 'current_password_required' }).field, 'current');
  assert.equal(passwordChangeError({ code: 'password_too_short' }).field, 'next');
  assert.equal(passwordChangeError({ code: 'password_unchanged' }).field, 'next');
  assert.deepEqual(passwordChangeError({ code: 'rate_limited', retryAfterSeconds: 610 }), { field: 'form', message: 'Demasiados intentos. Espera 11 minutos y vuelve a intentarlo; tu contraseña no cambió.' });
  assert.match(passwordChangeError({ code: 'rate_limited', retryAfterSeconds: 20 }).message, /Espera 1 minuto y/);
  assert.match(passwordChangeError({ code: 'rate_limited' }).message, /Espera unos minutos/);
  assert.equal(passwordChangeError({ error: 'Mensaje del servidor' }).message, 'Mensaje del servidor');
  try {
    // ── Login con temporal: el paso aparece antes del arranque y no sale ninguna descarga de datos.
    reset();
    assert.equal((await store.getState().loginUser(caro.email, TEMP)).success, true);
    assert.equal(passwordChangePending(store.getState().syncSettings), true);
    assert.equal(stage(), 'password_change');
    assert.equal(gate(), true);
    assert.deepEqual(await store.getState().runAccessBootstrap(), { status: 'stale' }, 'sin cambiarla no hay arranque');
    assert.deepEqual(api.seen, ['POST /api/auth/login']);
    const denied = cloudAccess(store.getState().syncSettings);
    assert.equal(!denied.ok && denied.reason, 'password_change_required', 'nada se sincroniza mientras tanto');
    const html = markup(React.createElement(PasswordChangeCard, { isDark: false, staging: false }));
    for (const text of ['Crea tu nueva contraseña', 'Entraste con una contraseña temporal. Elige una propia para continuar.', caro.email, 'Al menos 8 caracteres', 'Distinta de la contraseña temporal', 'Repite la contraseña', 'Guardar y continuar', '¿No eres Carolina?', 'Cerrar sesión']) assert.ok(html.includes(text), text);
    assert.equal((html.match(/autocomplete="new-password"/gi) ?? []).length, 2);
    assert.match(html, /autocomplete="username"/i, 'el gestor de contraseñas sabe de qué cuenta es');
    assert.ok(!html.includes('Contraseña temporal<'), 'recién tecleada: no se vuelve a pedir');
    assert.match(html, /aria-label="Mostrar contraseña"/);
    // La temporal no está en el estado ni llega al disco.
    flushSimulationStorePersistence();
    assert.ok(!JSON.stringify(store.getState()).includes(TEMP), 'fuera del estado');
    assert.ok(!(localStorage.getItem('solarsim-pro-storage') ?? '').includes(TEMP), 'fuera del disco');
    assert.equal(store.getState().matchesTemporaryPassword(TEMP), true);
    assert.equal(store.getState().matchesTemporaryPassword(NEW), false);
    // ── Errores de la API: no cambian nada y se puede reintentar.
    let result = await store.getState().changePassword(TEMP);
    assert.equal(result.code, 'password_unchanged');
    api.team.passwordLimited = true;
    result = await store.getState().changePassword(NEW);
    assert.deepEqual([result.success, result.code, result.retryAfterSeconds], [false, 'rate_limited', 600]);
    api.team.passwordLimited = false;
    api.online = false;
    result = await store.getState().changePassword(NEW);
    assert.equal(result.success, false);
    assert.match(result.error ?? '', /conexi/i, 'en español, no «Failed to fetch»');
    api.online = true;
    assert.equal(stage(), 'password_change');
    assert.equal(store.getState().temporaryPasswordKnown, true, 'tras un fallo no se vuelve a pedir');
    // ── Cambio: usa la temporal recién tecleada, sustituye el token y el arranque sigue.
    const before = store.getState().syncSettings.authToken;
    result = await store.getState().changePassword(NEW);
    assert.equal(result.success, true);
    assert.deepEqual(api.bodies.filter((b) => b.path === '/api/auth/password').at(-1)!.body, { currentPassword: TEMP, newPassword: NEW });
    const after = store.getState().syncSettings;
    assert.ok(after.authToken && after.authToken !== before);
    assert.equal(after.currentUser?.mustChangePassword, false);
    assert.equal(store.getState().temporaryPasswordKnown, false);
    assert.equal(store.getState().matchesTemporaryPassword(TEMP), false, 'olvidada tras usarla');
    assert.equal(stage(), 'bootstrap');
    assert.deepEqual(await store.getState().runAccessBootstrap(), { status: 'done' });
    assert.equal(gate(), false);
    assert.equal(store.getState().knownAccount?.jobTitle, 'Asesora', 'cuenta descargada con /api/bootstrap');
    assert.ok(!api.seen.includes('GET /api/organization/profile'), 'la empresa llega en la misma respuesta');
    // ── 403 tardío: el servidor exige el cambio con la app abierta (p. ej. la marca se puso tras emitir el token).
    const draft = project('borrador', { syncStatus: 'pending', baseVersion: 0 });
    store.setState((s) => ({ projects: [...s.projects, draft] }));
    const generation = store.getState().sessionGeneration;
    caro.mustChangePassword = true; caro.password = 'otra-temporal-1';
    await store.getState().syncProjectsWithServer(true);
    await until(() => stage() === 'password_change', 'paso de contraseña tras el 403');
    assert.equal(gate(), true);
    assert.equal(store.getState().sessionGeneration, generation, 'sin cambiar de sesión: los borradores abiertos no se remontan');
    assert.ok(store.getState().projects.some((p) => p.id === 'borrador' && p.syncStatus === 'pending'));
    assert.ok(store.getState().syncSettings.authToken, 'la sesión sigue');
    assert.equal(store.getState().temporaryPasswordKnown, false);
    assert.ok(markup(React.createElement(PasswordChangeCard, { isDark: false, staging: false })).includes('Contraseña temporal<'), 'no se tecleó ahora: se pide');
    assert.equal((await store.getState().changePassword('otra-clave-propia')).code, 'current_password_required', 'sin la temporal no sale nada');
    result = await store.getState().changePassword('otra-clave-propia', 'equivocada');
    assert.equal(result.code, 'wrong_current_password');
    result = await store.getState().changePassword('otra-clave-propia', 'otra-temporal-1');
    assert.equal(result.success, true);
    assert.equal(gate(), false, 'vuelve a la app sin repetir la descarga');
    assert.equal(store.getState().sessionGeneration, generation);
    await until(() => api.projects.has('borrador'), 'lo pendiente se sube tras el cambio');
    // ── ADMIN restablece con la sesión abierta: el token muere (credentials_changed) → reautenticar con la temporal → paso.
    await until(() => !store.getState().isSyncing, 'fin de la sincronización');
    api.team.resetPassword('u-caro', 'temporal-dos');
    await store.getState().syncProjectsWithServer(true);
    await until(() => !store.getState().syncSettings.authToken, 'sesión invalidada');
    assert.equal(gate(), false, 'lo local sigue usable');
    assert.equal(store.getState().reauthPrompt.code, 'credentials_changed');
    assert.equal((await store.getState().loginUser(caro.email, 'temporal-dos')).success, true);
    assert.equal(stage(), 'password_change');
    assert.ok(store.getState().projects.some((p) => p.id === 'borrador'));
    // El cambio confirmado se aplica aunque una petición con el token viejo invalide la sesión antes de llegar la respuesta.
    api.beforePasswordResponse = () => store.setState((s) => ({ syncSettings: { ...s.syncSettings, authToken: null }, sessionGeneration: s.sessionGeneration + 1 }));
    assert.equal((await store.getState().changePassword('clave-propia-tres')).success, true);
    assert.ok(store.getState().syncSettings.authToken, 'token nuevo aplicado');
    api.beforePasswordResponse = null;
    // ── Si la marca llega a mitad del arranque, se detiene y se reanuda tras el cambio.
    reset();
    caro.mustChangePassword = false;
    await store.getState().loginUser(caro.email, TEMP);
    caro.mustChangePassword = true;
    assert.deepEqual(await store.getState().runAccessBootstrap(), { status: 'stale' });
    assert.equal(stage(), 'password_change');
    assert.equal(store.getState().accessBootstrapRun, null);
    assert.equal((await store.getState().changePassword(NEW, TEMP)).success, true);
    assert.deepEqual(await store.getState().runAccessBootstrap(), { status: 'done' });
    // ── Otra cuenta entra en este equipo mientras el cambio está en marcha: su sesión conserva su token, llegue cuando llegue.
    const otherSession = () => {
      const { id, name, email, role } = api.user('u-otro');
      store.getState().setSyncSettings({ authToken: 'token-de-otro', currentUser: { id, name, email, role, organizationId: org, organizationName: 'Org sintética' } });
    };
    const digest = crypto.subtle.digest.bind(crypto.subtle);
    /** `response`: antes de que llegue la respuesta. `digest`: ya comprobada, mientras se limpia el token (una espera más). */
    for (const when of ['response', 'digest'] as const) {
      reset();
      await store.getState().loginUser(caro.email, TEMP);
      api.beforePasswordResponse = when === 'response' ? otherSession : () => {
        crypto.subtle.digest = (async (...args: Parameters<typeof digest>) => { crypto.subtle.digest = digest; const value = await digest(...args); otherSession(); return value; }) as typeof digest;
      };
      const crossed = await store.getState().changePassword(`clave-cruzada-${when}`);
      const { currentUser, authToken } = store.getState().syncSettings;
      assert.deepEqual([currentUser?.id, currentUser?.name, authToken], ['u-otro', 'Otro Usuario', 'token-de-otro'], `${when}: el token nuevo no entra en la otra cuenta`);
      if (when === 'response') assert.match(crossed.error ?? '', /ya es otra/);
      assert.equal(caro.password, `clave-cruzada-${when}`, 'el servidor sí la cambió');
    }
    crypto.subtle.digest = digest;
    // ── Cerrar sesión en el paso olvida la temporal.
    reset();
    await store.getState().loginUser(caro.email, TEMP);
    store.getState().logoutUser();
    assert.equal(store.getState().temporaryPasswordKnown, false);
    assert.equal(store.getState().matchesTemporaryPassword(TEMP), false);
    assert.equal(stage(), 'sign_in');
    assert.equal(scope.length > 0, true);
    await new Promise((resolve) => setTimeout(resolve, 20));
  } finally {
    store.setState(initial, true);
  }
});

/**
 * Cambiar la contraseña cambia la credencial sin cambiar de sesión (los borradores no se remontan), así que una respuesta
 * que salió con la credencial anterior y llega después no puede deshacer el cambio: ni volver a poner
 * `mustChangePassword`, ni quitar el token nuevo, ni abrir la reautenticación. Transporte sintético con respuestas retenidas.
 */
await section('PasswordChangeStaleResponses', async () => {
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
  if (failures) throw new Error(`PasswordChangeStaleResponses: ${failures} escenario(s) fallan`);
});

/**
 * Última cuenta conocida sin conexión y regla de sesión caducada ≠ cuenta suspendida (docs/WEB_RUNTIME.md): sin red no
 * cambia nada; caducada o con la contraseña cambiada, se sigue en local y se pide volver a entrar sin perder pendientes;
 * suspendida (respuesta explícita del servidor), el espacio se archiva entero y la puerta lo explica. Transporte sintético.
 */
await section('SessionExpiredVsSuspended', async () => {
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
  } finally {
    store.setState(initial, true);
  }
});

/**
 * Cierre de sesión con cambios sin sincronizar: aviso con el recuento y sus tres salidas, vuelta a la puerta, y segunda
 * cuenta en el mismo equipo (los pendientes de la anterior se apartan por cuenta y vuelven con su autor). Transporte
 * sintético.
 */
await section('SignOutPending', async () => {
  const serverUrl = 'https://cierre.example.invalid';
  const org = 'org-cierre';
  const scope = featureScope(serverUrl, org);
  const api = installSyntheticAccountsApi(serverUrl, org, [
    { id: 'u-ana', name: 'Ana', email: 'ana@example.invalid', password: 'clave-ana-1', role: 'EDITOR' },
    { id: 'u-beto', name: 'Beto', email: 'beto@example.invalid', password: 'clave-beto-1', role: 'EDITOR' },
  ]);
  const initial = { ...store.getState() };
  /** React lee el estado inicial al renderizar en el servidor. */
  const markup = (element: React.ReactElement) => { Object.assign(store.getInitialState(), store.getState()); return renderToStaticMarkup(element); };
  const gate = () => shouldShowAccessGate(store.getState().syncSettings, store.getState().accessBootstrap, { qaFixture: false });
  const project = (id: string, extra: Partial<ProjectSimulation> = {}) => ({ ...structuredClone(BENCHMARK_PROJECT), id, client: { ...BENCHMARK_PROJECT.client, name: id }, organizationId: org, syncServerUrl: serverUrl, version: 1, baseVersion: 1, syncStatus: 'synced', updatedAt: '2026-12-01T00:00:00.000Z', ...extra }) as ProjectSimulation;
  const login = async (id: string) => {
    const u = api.user(id);
    assert.equal((await store.getState().loginUser(u.email, u.password)).success, true);
    if (store.getState().accessBootstrap?.status !== 'done') assert.deepEqual(await store.getState().runAccessBootstrap(), { status: 'done' });
    await until(() => !store.getState().isSyncing, 'sincronización tras entrar');
    await sleep(10);
  };
  const fresh = async () => {
    store.setState(initial, true);
    store.setState({ syncSettings: { serverUrl, authToken: null, currentUser: null, autoSyncEnabled: false, lastSyncTimestamp: null }, workspaceScope: 'local', organizationWorkspaces: {}, projects: [], activeProjectId: '', accessBootstrap: null, accessBootstrapRun: null, accessBlock: null, knownAccount: null, accountPending: {} });
    api.projects.clear(); api.pushes.length = 0; api.failPush = false; api.online = true;
    api.projects.set('compartida', project('compartida'));
    await login('u-ana');
    assert.deepEqual(store.getState().projects.map((p) => p.id), ['compartida']);
  };
  /** Ana edita la compartida y crea una propuesta y un cliente, sin sincronizar. */
  const editAsAna = () => store.setState((s) => ({
    projects: [...s.projects.map((p) => (p.id === 'compartida' ? { ...p, client: { ...p.client, name: 'nota de Ana' }, syncStatus: 'pending' as const } : p)), project('nueva-ana', { syncStatus: 'pending', baseVersion: 0, version: undefined })],
    snapshotsByProject: { 'nueva-ana': [{ id: 's1', projectId: 'nueva-ana', versionNumber: 1, label: 'v1', type: 'manual', authorName: 'Ana', createdAt: '2026-12-01T00:00:00.000Z', systemCapacityKWp: 1, netInvestmentUSD: 1, panelCount: 1, data: project('nueva-ana') }] },
  }));
  const visible = () => store.getState().projects.map((p) => p.id).sort();
  try {
    // ── Recuento puro.
    await fresh();
    assert.equal(pendingChanges(store.getState()).total, 0);
    store.setState((s) => ({
      projects: [...s.projects, project('a', { syncStatus: 'pending' }), project('b', { syncStatus: 'conflict' }), project('ajena', { organizationId: 'otra', syncStatus: 'pending' })],
      projectDeletionQueue: [{ scope, id: 'c', baseVersion: 1 }, { scope: 'otro', id: 'd', baseVersion: 1 }],
      clientChanges: { c1: { revision: 'r', ownerId: 'u-ana', baseVersion: 0 }, c2: { revision: 'r', ownerId: 'u-beto', baseVersion: 0 } },
      pricePending: { observations: [{ scope, userId: 'u-ana', id: 'o1' }, { scope, userId: 'u-beto', id: 'o2' }] as never, voids: [] },
    }));
    const count = pendingChanges(store.getState());
    assert.equal(count.total, 5);
    assert.deepEqual([count.projects, count.clients, count.prices], [3, 1, 1], 'solo lo propio de este espacio');
    assert.equal(pendingChangesText(count), '3 propuestas, 1 cliente y 1 precio');
    assert.equal(pendingChangesText({ ...count, projects: 1, clients: 0, prices: 0, total: 1 }), '1 propuesta');
    // ── Sin pendientes: cierra directo y vuelve a la puerta.
    await fresh();
    store.setState({ isSettingsModalOpen: true, activeView: 'clients-hub' });
    store.getState().requestSignOut();
    assert.equal(store.getState().signOutPrompt.open, false);
    assert.equal(store.getState().syncSettings.currentUser, null);
    assert.equal(gate(), true, 'a la puerta, no a una app local sin sesión');
    assert.equal(store.getState().isSettingsModalOpen, false, 'quien entre después no aterriza en la Configuración de la cuenta anterior');
    assert.equal(store.getState().activeView, 'dashboard');
    // ── Cancelar: no cambia nada.
    await fresh();
    editAsAna();
    store.getState().requestSignOut();
    assert.equal(store.getState().signOutPrompt.open, true);
    assert.ok(store.getState().syncSettings.currentUser, 'no cierra sin preguntar');
    store.getState().cancelSignOut();
    assert.equal(store.getState().signOutPrompt.open, false);
    assert.deepEqual(visible(), ['compartida', 'nueva-ana']);
    // ── Sincronizar y salir: sube todo y entonces cierra; si algo falla se queda dentro y lo dice.
    store.getState().requestSignOut();
    api.failPush = true;
    await store.getState().syncAndSignOut();
    assert.equal(store.getState().signOutPrompt.open, true);
    assert.ok(store.getState().syncSettings.currentUser);
    assert.match(store.getState().signOutPrompt.error ?? '', /2 cambios sin sincronizar/);
    api.failPush = false;
    await store.getState().syncAndSignOut();
    assert.equal(store.getState().syncSettings.currentUser, null);
    assert.equal(store.getState().signOutPrompt.open, false);
    assert.equal(api.projects.get('compartida')!.client.name, 'nota de Ana');
    assert.ok(api.projects.has('nueva-ana'));
    assert.equal(gate(), true);
    // Cancelar mientras sincroniza: termina de subir pero no cierra.
    await fresh();
    editAsAna();
    store.getState().requestSignOut();
    const running = store.getState().syncAndSignOut();
    assert.equal(store.getState().signOutPrompt.syncing, true);
    store.getState().cancelSignOut();
    await running;
    assert.ok(store.getState().syncSettings.currentUser, 'cancelar gana');
    // ── Salir y conservarlos: archivados en el equipo; con la misma cuenta vuelven y se suben.
    await fresh();
    editAsAna();
    store.getState().requestSignOut();
    store.getState().keepAndSignOut();
    assert.equal(store.getState().syncSettings.currentUser, null);
    assert.ok(store.getState().organizationWorkspaces[scope].projects.some((p) => p.id === 'nueva-ana'));
    assert.equal(api.pushes.length, 0);
    await login('u-ana');
    await until(() => api.projects.has('nueva-ana'), 'se suben al volver a entrar');
    assert.deepEqual(api.pushes.map((p) => p.userId), ['u-ana']);
    // Si el equipo no puede guardar, no se cierra: se avisa.
    await fresh();
    editAsAna();
    store.getState().requestSignOut();
    registerPersistFlush(() => false);
    store.getState().keepAndSignOut();
    assert.ok(store.getState().syncSettings.currentUser);
    assert.match(store.getState().signOutPrompt.error ?? '', /No se pudo guardar/);
    registerPersistFlush(flushSimulationStorePersistence);
    store.getState().cancelSignOut();
    // ── Segunda cuenta en el mismo equipo: no ve ni sube lo de Ana.
    await fresh();
    editAsAna();
    store.getState().requestSignOut();
    store.getState().keepAndSignOut();
    api.pushes.length = 0;
    await login('u-beto');
    assert.deepEqual(visible(), ['compartida'], 'sin la propuesta nueva de Ana');
    assert.equal(store.getState().projects[0].client.name, 'compartida', 'la compartida, como está en el servidor');
    assert.equal(store.getState().projects[0].syncStatus, 'synced');
    assert.equal(store.getState().snapshotsByProject['nueva-ana'], undefined);
    assert.equal(pendingChanges(store.getState()).total, 0);
    assert.equal(api.pushes.length, 0, 'Beto no firma cambios de Ana');
    assert.equal(Object.keys(store.getState().accountPending).length, 1, 'apartados en este equipo');
    assert.equal(Object.keys(serializeSimulationStore(store.getState()).accountPending).length, 1, 'también en disco');
    // Beto deja algo suyo y vuelve Ana: cada cual lo suyo.
    store.setState((s) => ({ projects: [...s.projects, project('nueva-beto', { syncStatus: 'pending', baseVersion: 0 })] }));
    store.getState().requestSignOut();
    store.getState().keepAndSignOut();
    await login('u-ana');
    await until(() => api.projects.has('nueva-ana'), 'Ana recupera y sube lo suyo');
    assert.ok(!visible().includes('nueva-beto'));
    assert.deepEqual([...new Set(api.pushes.map((p) => p.userId))], ['u-ana']);
    assert.equal(api.projects.get('compartida')!.client.name, 'nota de Ana');
    assert.equal(store.getState().snapshotsByProject['nueva-ana']?.length, 1, 'con su historial');
    store.getState().logoutUser();
    await login('u-beto');
    await until(() => api.projects.has('nueva-beto'), 'y Beto lo suyo');
    assert.equal(api.pushes.at(-1)!.userId, 'u-beto');
    assert.deepEqual(store.getState().accountPending, {}, 'nada queda apartado');
    // Directo desde la sesión caducada de Ana (sin cerrar sesión): igual.
    await fresh();
    editAsAna();
    store.setState((s) => ({ syncSettings: { ...s.syncSettings, authToken: null } }));
    api.pushes.length = 0;
    await login('u-beto');
    assert.deepEqual(visible(), ['compartida']);
    assert.equal(api.pushes.length, 0);
    // ── Diálogo.
    const base = { pending: count, canSync: true, reason: null, syncing: false, error: null, onSync() {}, onKeep() {}, onCancel() {} };
    const html = markup(React.createElement(SignOutDialogView, base));
    for (const text of ['Tienes 5 cambios sin sincronizar', '3 propuestas, 1 cliente y 1 precio', 'Sincronizar y salir', 'Salir y conservarlos en este equipo', 'Cancelar']) assert.ok(html.includes(text), text);
    const offline = markup(React.createElement(SignOutDialogView, { ...base, canSync: false, reason: 'Sin conexión: ahora no se pueden subir.' }));
    assert.ok(!offline.includes('Sincronizar y salir') && offline.includes('Sin conexión: ahora no se pueden subir.'));
    // Cuenta que pasó a LECTOR con cambios de cuando editaba: no puede subirlos, así que no se le ofrece.
    await fresh();
    editAsAna();
    const asReader = store.getState().syncSettings;
    store.setState({ syncSettings: { ...asReader, currentUser: { ...asReader.currentUser!, role: 'LECTOR' } }, signOutPrompt: { open: true, syncing: false, error: null } });
    const reader = await withOnline(true, () => markup(React.createElement(SignOutDialog)));
    assert.ok(reader.includes('Salir y conservarlos en este equipo'));
    assert.ok(!reader.includes('Sincronizar y salir') && reader.includes('Tu rol es Lector'), 'dice por qué');
  } finally {
    store.setState(initial, true);
  }
});

done();
