/**
 * «Crea tu nueva contraseña» dentro de la puerta de acceso: contraseña temporal → cambio → arranque; 403
 * `password_change_required` tardío sin perder nada local; errores por `code`, 429, sin conexión; la contraseña temporal
 * nunca llega al disco ni al estado. Transporte sintético.
 */
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { useSimulationStore as store, flushSimulationStorePersistence } from '../store/useSimulationStore';
import { accessGateStage, passwordChangePending, shouldShowAccessGate } from '../features/session/accessGate';
import { PasswordChangeCard } from '../features/session/components/PasswordChangeCard';
import { passwordChangeError, passwordRules, validateNewPassword } from '../features/session/passwordChange';
import { cloudAccess } from '../features/session/cloudAccess';
import { BENCHMARK_PROJECT } from '../engine/referenceCase';
import { featureScope } from '../../shared/applicationFeatures';
import type { ProjectSimulation } from '../types';
import { installSyntheticAccountsApi, until } from './support/syntheticAccountsApi';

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
  console.log('OK testPasswordChangeGate');
} finally {
  store.setState(initial, true);
}
process.exit(0);
