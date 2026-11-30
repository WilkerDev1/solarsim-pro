import assert from 'node:assert/strict';
import { cloudAccess, networkErrorMessage, readOnlyMessage, reauthKey, restrictionText, sessionStatus, shouldAutoOpenReauth } from '../features/session/cloudAccess';
import { useSimulationStore } from '../store/useSimulationStore';
import { notifySessionInvalidated } from '../services/syncService';
import { resetClientOutdated, reportClientOutdated } from '../services/clientVersionGate';
import type { SyncSettings, UserProfile } from '../types';

const serverUrl = 'https://cloud-access.solarsim.invalid';
const user: UserProfile = { id: 'usr-1', name: 'Jefe', email: 'jefe@empresa.invalid', role: 'ADMIN', organizationId: 'org-1', organizationName: 'Empresa' } as UserProfile;
const reader: UserProfile = { ...user, id: 'usr-2', role: 'LECTOR' } as UserProfile;
const settings = (patch: Partial<SyncSettings>): SyncSettings => ({ serverUrl, autoSyncEnabled: true, lastSyncTimestamp: null, authToken: null, currentUser: null, ...patch });

// --- Estado de la sesión (derivado de lo persistido) ---
assert.equal(sessionStatus(settings({})), 'signed_out');
assert.equal(sessionStatus(settings({ currentUser: user })), 'reauth_required', 'usuario recordado sin token = la sesión expiró');
assert.equal(sessionStatus(settings({ currentUser: user, authToken: 't' })), 'active');

// --- Motivo tipado de cada restricción, en orden de prioridad ---
const signedOut = cloudAccess(settings({}));
assert.equal(signedOut.ok, false);
assert.equal(!signedOut.ok && signedOut.reason, 'signed_out');
const expired = cloudAccess(settings({ currentUser: user }), { online: false, outdated: true });
assert.equal(!expired.ok && expired.reason, 'reauth_required', 'la sesión expirada se explica antes que la conexión');
const outdated = cloudAccess(settings({ currentUser: user, authToken: 't' }), { outdated: true, online: false });
assert.equal(!outdated.ok && outdated.reason, 'client_outdated');
const offline = cloudAccess(settings({ currentUser: user, authToken: 't' }), { online: false });
assert.equal(!offline.ok && offline.reason, 'offline');
const readOnly = cloudAccess(settings({ currentUser: reader, authToken: 't' }), { write: true });
assert.equal(!readOnly.ok && readOnly.reason, 'read_only');
assert.equal(cloudAccess(settings({ currentUser: reader, authToken: 't' })).ok, true, 'LECTOR puede leer');
const allowed = cloudAccess(settings({ currentUser: user, authToken: 't' }), { write: true, online: true });
assert.ok(allowed.ok && allowed.token === 't' && allowed.user.id === user.id && allowed.serverUrl === serverUrl);

// --- Textos: causa y qué hacer, sin errores genéricos ---
for (const reason of ['signed_out', 'reauth_required', 'client_outdated', 'offline', 'read_only'] as const) {
  const text = restrictionText(reason, 'compartir la propuesta');
  assert.ok(text.title.length > 0 && text.detail.length > 0, reason);
  assert.ok(!/error/i.test(text.title), `${reason}: el título no habla de «error»`);
}
assert.match(restrictionText('reauth_required').title, /sesión expiró/i);
assert.match(restrictionText('reauth_required', 'compartir la propuesta').message, /compartir la propuesta/);
assert.match(restrictionText('reauth_required').detail, /local/i, 'aclara que el trabajo local se conserva');
assert.equal(restrictionText('reauth_required').action, 'sign_in');
assert.equal(restrictionText('signed_out').action, 'sign_in');
assert.equal(restrictionText('client_outdated').action, 'update');
assert.equal(!expired.ok && expired.message, restrictionText('reauth_required').message);

// --- El asistente no confunde sesión expirada con rol de solo lectura ---
assert.match(readOnlyMessage(settings({ currentUser: user })), /sesión expiró/i);
assert.equal(readOnlyMessage(settings({ currentUser: reader, authToken: 't' })), 'Tu cuenta solo puede consultar.');

// --- Fallos de red en español, nunca «Failed to fetch» ---
assert.match(networkErrorMessage(new TypeError('Failed to fetch'), 'x'), /conexión/i);
assert.match(networkErrorMessage(Object.assign(new Error('signal timed out'), { name: 'TimeoutError' }), 'x'), /tard/i);
assert.match(networkErrorMessage(Object.assign(new Error('aborted'), { name: 'AbortError' }), 'x'), /tard/i);
assert.equal(networkErrorMessage(new Error('El servidor dijo algo concreto'), 'x'), 'El servidor dijo algo concreto');
assert.equal(networkErrorMessage(null, 'Mensaje de respaldo'), 'Mensaje de respaldo');
const badUrl = "Failed to execute 'fetch' on 'Window': Failed to parse URL from htp:/mal";
assert.equal(networkErrorMessage(new TypeError(badUrl), 'x'), badUrl, 'una URL mal escrita no se disfraza de «sin conexión»');
assert.match(networkErrorMessage(new TypeError('fetch failed'), 'x'), /conexión/i);
assert.match(networkErrorMessage(new TypeError('Load failed'), 'x'), /conexión/i);
assert.doesNotMatch(networkErrorMessage(new TypeError('NetworkError when attempting to fetch resource.'), 'x'), /NetworkError/);

// --- Apertura automática del diálogo: una vez por sesión expirada ---
const key = reauthKey(settings({ currentUser: user }));
assert.equal(shouldAutoOpenReauth('reauth_required', key, null), true);
assert.equal(shouldAutoOpenReauth('reauth_required', key, key), false, 'descartado para esta sesión: no reaparece');
assert.equal(shouldAutoOpenReauth('active', key, null), false);
assert.equal(shouldAutoOpenReauth('signed_out', key, null), false);

async function storeSuite() {
  const store = useSimulationStore;
  const token = 'token-expira';
  store.setState({ syncSettings: settings({ currentUser: user, authToken: token, autoSyncEnabled: false }) });
  assert.equal(store.getState().reauthPrompt.open, false);

  // Invalidación definitiva: estado global de reauth y diálogo abierto.
  notifySessionInvalidated({ serverUrl, token });
  assert.equal(sessionStatus(store.getState().syncSettings), 'reauth_required');
  assert.equal(store.getState().syncSettings.currentUser?.id, user.id, 'se recuerda la cuenta para reanudar');
  assert.equal(store.getState().reauthPrompt.open, true);

  // «Continuar sin conexión»: se cierra y no vuelve en bucle.
  store.getState().dismissReauthPrompt();
  assert.equal(store.getState().reauthPrompt.open, false);
  notifySessionInvalidated({ serverUrl, token });
  store.getState().ensureReauthPrompt();
  store.getState().ensureReauthPrompt();
  assert.equal(store.getState().reauthPrompt.open, false, 'ni invalidaciones repetidas ni el arranque reabren el diálogo descartado');

  // El indicador lo reabre a petición.
  store.getState().requestSignIn();
  assert.equal(store.getState().reauthPrompt.open, true);
  store.getState().dismissReauthPrompt();

  // Acciones bloqueadas: motivo tipado, sin red.
  globalThis.fetch = async () => { throw new Error('no debe salir a la red'); };
  const sync = await store.getState().syncProjectsWithServer(false);
  assert.equal(sync.success, false);
  assert.equal(sync.reason, 'reauth_required');
  assert.match(sync.message, /sesión expiró/i);

  // Reanudar: sesión activa, diálogo cerrado y el descarte se olvida.
  globalThis.fetch = async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/api/auth/login')) return Response.json({ success: true, token: 'token-nuevo', user });
    if (url.includes('/api/sync/pull')) return Response.json({ success: true, projects: [], serverTimestamp: '2026-11-30T00:00:00Z' });
    if (url.includes('/api/organization/features')) return Response.json({ settings: {}, version: 1 });
    return Response.json({ success: true, items: [], clients: [], folders: [], quotations: [] });
  };
  store.getState().requestSignIn();
  const login = await store.getState().loginUser(user.email, 'clave');
  assert.equal(login.success, true);
  assert.equal(sessionStatus(store.getState().syncSettings), 'active');
  assert.equal(store.getState().reauthPrompt.open, false);
  assert.equal(store.getState().reauthPrompt.dismissedKey, null);

  // Una nueva expiración tras reanudar sí avisa otra vez.
  notifySessionInvalidated({ serverUrl, token: 'token-nuevo' });
  assert.equal(store.getState().reauthPrompt.open, true);

  // Cerrar sesión: sin cuenta, sin diálogo; «Iniciar sesión» lleva a Ajustes › Cuenta.
  store.getState().logoutUser();
  assert.equal(sessionStatus(store.getState().syncSettings), 'signed_out');
  assert.equal(store.getState().reauthPrompt.open, false);
  const signedOutSync = await store.getState().syncProjectsWithServer(false);
  assert.equal(signedOutSync.reason, 'signed_out');
  store.getState().requestSignIn();
  assert.equal(store.getState().reauthPrompt.open, false);
  assert.equal(store.getState().isSettingsModalOpen, true);

  // Cliente desactualizado: motivo propio.
  store.setState({ syncSettings: settings({ currentUser: user, authToken: 't2', autoSyncEnabled: false }) });
  reportClientOutdated(serverUrl, '9.0.0');
  const outdatedSync = await store.getState().syncProjectsWithServer(false);
  assert.equal(outdatedSync.reason, 'client_outdated');
  assert.match(outdatedSync.message, /9\.0\.0/, 'nombra la versión mínima que exige el servidor');
  resetClientOutdated();
}

storeSuite().then(() => console.log('✅ testCloudAccess: estados de sesión, motivos tipados y diálogo sin bucle')).catch((error) => { console.error(error); process.exit(1); });
