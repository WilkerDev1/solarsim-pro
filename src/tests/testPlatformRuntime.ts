import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import pkg from '../../package.json';
import { useSimulationStore } from '../store/useSimulationStore';
import { hydrateSimulationStore } from '../store/persistence/hydrateSimulationStore';
import { SyncService, fetchWithSessionRetry } from '../services/syncService';
import { ShareProposalService, DEFAULT_WORKER_URL } from '../services/shareProposalService';
import { CLIENT_IDENTITY_VALUE, resolveClientName } from '../services/clientIdentity';
import {
  PRODUCTION_API_ORIGIN,
  SHARE_DISABLED_IN_RUNTIME_TEXT,
  getRuntimeConfig,
  getWebDefaultApiOrigin,
  isElectron,
  isRuntimeConfigFailed,
  isSharePublishingAllowedInRuntime,
  isWebRuntime,
  loadWebRuntimeConfig,
  pinnedApiOrigin,
  desktopApiOrigin,
  qaFixturesAllowedInBuild,
  resetRuntimeConfigForTests,
  resolveWebRuntimeConfig,
} from '../platform/runtime';
import { PRELOAD_RELOAD_WINDOW_MS, shouldReloadAfterPreloadError } from '../platform/preloadRecovery';

const STAGING = 'https://staging.example.invalid';
const user = { id: 'web-user', name: 'QA', email: 'qa@example.invalid', organizationId: 'web-org', role: 'EDITOR' as const };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const g = globalThis as { window?: unknown };
const setWindow = (value: unknown) => { if (value === undefined) delete g.window; else g.window = value; };
const initial = useSimulationStore.getState();

try {
  // ── Node (scripts, tsx): ni Electron ni navegador. La identidad sigue siendo la del escritorio.
  assert.equal(isElectron(), false);
  assert.equal(isWebRuntime(), false);
  assert.equal(CLIENT_IDENTITY_VALUE, `desktop/${pkg.version}`);
  assert.equal(resolveClientName({ electron: true, viteClient: undefined, browser: true }), 'desktop', 'Electron es desktop');
  assert.equal(resolveClientName({ electron: true, viteClient: 'web', browser: true }), 'desktop', 'el puente de Electron manda');
  assert.equal(resolveClientName({ electron: false, viteClient: 'web', browser: false }), 'web', 'compilación web');
  assert.equal(resolveClientName({ electron: false, viteClient: undefined, browser: true }), 'web', 'navegador sin Electron');
  assert.equal(resolveClientName({ electron: false, viteClient: undefined, browser: false }), 'desktop', 'scripts de Node');
  // Sin archivo ni navegador no se consulta nada y vale producción.
  let calls = 0;
  assert.equal((await loadWebRuntimeConfig({ fetchImpl: async () => { calls++; return json({}); } })).apiOrigin, null);
  assert.equal(calls, 0);
  assert.equal(getWebDefaultApiOrigin(), PRODUCTION_API_ORIGIN);
  assert.equal(SyncService.cleanUrl(''), PRODUCTION_API_ORIGIN);

  // ── Interpretación pura de /runtime-config.json.
  assert.deepEqual(resolveWebRuntimeConfig({ schema: 1, environment: 'staging', apiOrigin: 'same-origin', shareViewerOrigin: '' }, STAGING), { environment: 'staging', apiOrigin: STAGING, shareViewerOrigin: '' });
  assert.deepEqual(resolveWebRuntimeConfig({ schema: 1, environment: 'production', apiOrigin: 'none' }, STAGING), { environment: 'production', apiOrigin: null, shareViewerOrigin: null });
  assert.deepEqual(resolveWebRuntimeConfig({ environment: 'production', apiOrigin: 'https://api.example.invalid/', shareViewerOrigin: 'https://viewer.example.invalid//' }, STAGING), { environment: 'production', apiOrigin: 'https://api.example.invalid', shareViewerOrigin: 'https://viewer.example.invalid' });
  assert.equal(resolveWebRuntimeConfig({ apiOrigin: 'http://api.example.invalid' }, STAGING).apiOrigin, null, 'http fuera de loopback se ignora');
  assert.equal(resolveWebRuntimeConfig({ apiOrigin: 'http://127.0.0.1:8787' }, STAGING).apiOrigin, 'http://127.0.0.1:8787');
  assert.equal(resolveWebRuntimeConfig({ apiOrigin: 'https://user:pw@api.example.invalid' }, STAGING).apiOrigin, null, 'sin credenciales');
  assert.equal(resolveWebRuntimeConfig({ apiOrigin: 'https://api.example.invalid/?x=1' }, STAGING).apiOrigin, null, 'sin consulta');
  assert.deepEqual(resolveWebRuntimeConfig({ environment: 'qa', apiOrigin: 42, shareViewerOrigin: 'javascript:alert(1)' }, STAGING), { environment: null, apiOrigin: null, shareViewerOrigin: null });
  assert.deepEqual(resolveWebRuntimeConfig(['nope'], STAGING), { environment: null, apiOrigin: null, shareViewerOrigin: null });

  // ── Navegador: staging con API en el mismo origen y el visor deshabilitado.
  setWindow({ location: { origin: STAGING } });
  assert.equal(isWebRuntime(), true);
  const requested: string[] = [];
  const staging = await loadWebRuntimeConfig({ fetchImpl: async (url) => { requested.push(String(url)); return json({ environment: 'staging', apiOrigin: 'same-origin', shareViewerOrigin: '' }); } });
  assert.deepEqual(requested, ['/runtime-config.json']);
  assert.deepEqual(staging, { kind: 'web', environment: 'staging', apiOrigin: STAGING, shareViewerOrigin: '', source: 'file' });
  assert.equal(pinnedApiOrigin(), STAGING);
  assert.equal(getWebDefaultApiOrigin(), STAGING);
  assert.equal(SyncService.cleanUrl(''), STAGING, 'sin URL, el origen fijado y nunca producción');
  assert.equal(isSharePublishingAllowedInRuntime(), false);
  const shared = await ShareProposalService.shareProposal({} as never, {} as never);
  assert.deepEqual(shared, { success: false, error: SHARE_DISABLED_IN_RUNTIME_TEXT });

  // Hidratación: lo guardado de producción con sesión pasa a staging y suelta la sesión ajena.
  const stored = () => ({ ...useSimulationStore.getState(), workspaceScope: '', validateSession: async () => ({ valid: false }) }) as ReturnType<typeof useSimulationStore.getState>;
  const fromProduction = { ...stored(), syncSettings: { serverUrl: PRODUCTION_API_ORIGIN, authToken: 'prod-token', currentUser: user, autoSyncEnabled: true, lastSyncTimestamp: 'x' } };
  hydrateSimulationStore(fromProduction);
  assert.equal(fromProduction.syncSettings.serverUrl, STAGING);
  assert.equal(fromProduction.syncSettings.authToken, null);
  assert.equal(fromProduction.syncSettings.currentUser, null);
  assert.equal(fromProduction.workspaceScope, 'local');
  assert.equal(fromProduction.accessBootstrap, null, 'sesión ajena soltada: vuelve a la puerta de acceso');
  // Lo guardado ya en staging conserva la sesión; una URL vacía o retirada va a staging, no a producción.
  const fromStaging = { ...stored(), syncSettings: { serverUrl: `${STAGING}/`, authToken: 'stg-token', currentUser: user, autoSyncEnabled: true, lastSyncTimestamp: null } };
  hydrateSimulationStore(fromStaging);
  assert.equal(fromStaging.syncSettings.serverUrl, STAGING);
  assert.equal(fromStaging.syncSettings.authToken, 'stg-token');
  assert.equal(fromStaging.syncSettings.currentUser?.id, user.id);
  for (const legacy of ['', 'https://api.electsun.com']) {
    const state = { ...stored(), syncSettings: { serverUrl: legacy, authToken: 'legacy-prod-token', currentUser: user, autoSyncEnabled: true, lastSyncTimestamp: 'x' } };
    hydrateSimulationStore(state);
    assert.equal(state.syncSettings.serverUrl, STAGING, `URL retirada «${legacy}»`);
    assert.equal(state.syncSettings.authToken, null, `URL retirada «${legacy}» debe soltar token de producción`);
    assert.equal(state.syncSettings.currentUser, null, `URL retirada «${legacy}» debe soltar usuario de producción`);
    assert.equal(state.workspaceScope, 'local', `URL retirada «${legacy}» debe cambiar espacio`);
  }
  // Ajustes no desvía la sesión a otro servidor.
  useSimulationStore.setState({ syncSettings: { serverUrl: STAGING, authToken: null, currentUser: null, autoSyncEnabled: false, lastSyncTimestamp: null } });
  useSimulationStore.getState().setSyncSettings({ serverUrl: PRODUCTION_API_ORIGIN });
  assert.equal(useSimulationStore.getState().syncSettings.serverUrl, STAGING);
  // Las llamadas a la API del mismo origen llevan la identidad del cliente.
  const headers: (string | null)[] = [];
  globalThis.fetch = async (_url, init) => { headers.push(new Headers(init?.headers).get('X-SolarSim-Client')); return json({ success: true }); };
  await fetchWithSessionRetry(`${STAGING}/api/sync/pull`, { method: 'POST', headers: { Authorization: 'Bearer stg' } });
  await SyncService.login('', user.email, 'secreto-sintetico');
  assert.deepEqual(headers, [CLIENT_IDENTITY_VALUE, CLIENT_IDENTITY_VALUE]);

  // ── Origen explícito y visor propio.
  await loadWebRuntimeConfig({ fetchImpl: async () => json({ environment: 'production', apiOrigin: 'https://api.example.invalid/', shareViewerOrigin: 'https://viewer.example.invalid' }) });
  assert.equal(pinnedApiOrigin(), 'https://api.example.invalid');
  assert.equal(isSharePublishingAllowedInRuntime(), true);
  assert.equal(ShareProposalService.getWorkerUrl(), 'https://viewer.example.invalid');

  // ── Fallback seguro: sin archivo (404), HTML del servidor de desarrollo, JSON roto o red caída.
  for (const [label, fetchImpl] of [
    ['404', async () => new Response('no', { status: 404 })],
    ['html', async () => new Response('<!doctype html><html></html>', { status: 200, headers: { 'Content-Type': 'text/html' } })],
    ['json roto', async () => new Response('{', { status: 200 })],
    ['red', async () => { throw new TypeError('offline'); }],
  ] as const) {
    const config = await loadWebRuntimeConfig({ fetchImpl: fetchImpl as typeof fetch });
    assert.equal(config.source, 'fallback', label);
    assert.equal(config.apiOrigin, null, label);
    assert.equal(getWebDefaultApiOrigin(), PRODUCTION_API_ORIGIN, label);
    assert.equal(isSharePublishingAllowedInRuntime(), true, label);
    assert.equal(ShareProposalService.getWorkerUrl(), DEFAULT_WORKER_URL, label);
  }
  // Un archivo que no responde a tiempo en modo desarrollo no detiene el arranque.
  const slow = await loadWebRuntimeConfig({ timeoutMs: 20, strict: false, fetchImpl: (async (_url: string, init?: RequestInit) => new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('timeout'))))) as typeof fetch });
  assert.equal(slow.source, 'fallback');
  assert.equal(isRuntimeConfigFailed(), false);

  // En compilación web estricta (`strict: true`), un fallo de `/runtime-config.json` cierra el arranque: nunca cae a producción ni habilita el visor.
  const strictFailed = await loadWebRuntimeConfig({ strict: true, fetchImpl: async () => new Response('boom', { status: 503 }) });
  assert.equal(strictFailed.source, 'failed');
  assert.equal(isRuntimeConfigFailed(), true);
  assert.equal(isSharePublishingAllowedInRuntime(), false, 'fallo cerrado: no habilita publicar al visor');
  const strictTimeout = await loadWebRuntimeConfig({ strict: true, timeoutMs: 20, fetchImpl: (async (_url: string, init?: RequestInit) => new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('timeout'))))) as typeof fetch });
  assert.equal(strictTimeout.source, 'failed');
  assert.equal(isRuntimeConfigFailed(), true);

  // ── Electron: nunca consulta /runtime-config.json; el servidor queda fijado en producción (como la web con apiOrigin).
  setWindow({ location: { origin: 'file://' }, electronAPI: { checkForUpdates: async () => ({ success: true }) } });
  assert.equal(isElectron(), true);
  assert.equal(isWebRuntime(), false);
  calls = 0;
  const electron = await loadWebRuntimeConfig({ fetchImpl: async () => { calls++; return json({ apiOrigin: 'same-origin', shareViewerOrigin: '' }); } });
  assert.equal(calls, 0);
  assert.equal(electron.kind, 'electron');
  assert.equal(pinnedApiOrigin(), PRODUCTION_API_ORIGIN, 'Electron fija producción: el usuario no puede cambiar el servidor');
  assert.equal(getWebDefaultApiOrigin(), PRODUCTION_API_ORIGIN);
  // Override solo de desarrollo/QA (variable de compilación); en una compilación de producción se ignora.
  assert.equal(desktopApiOrigin({ DEV: true, MODE: 'development', VITE_SOLARSIM_DESKTOP_API_ORIGIN: 'http://localhost:8787/' }), 'http://localhost:8787');
  assert.equal(desktopApiOrigin({ DEV: false, MODE: 'qa', VITE_SOLARSIM_DESKTOP_API_ORIGIN: 'https://qa.example.invalid' }), 'https://qa.example.invalid');
  assert.equal(desktopApiOrigin({ DEV: false, MODE: 'production', VITE_SOLARSIM_DESKTOP_API_ORIGIN: 'https://otro.example.invalid' }), PRODUCTION_API_ORIGIN, 'npm run build ignora el override');
  assert.equal(desktopApiOrigin({ DEV: true, VITE_SOLARSIM_DESKTOP_API_ORIGIN: 'http://10.0.0.5:3000' }), PRODUCTION_API_ORIGIN, 'http fuera de loopback no vale');
  assert.equal(desktopApiOrigin(undefined), PRODUCTION_API_ORIGIN);
  assert.equal(qaFixturesAllowedInBuild({ DEV: true, MODE: 'development' }), true);
  assert.equal(qaFixturesAllowedInBuild({ DEV: false, MODE: 'qa' }), true);
  assert.equal(qaFixturesAllowedInBuild({ DEV: false, MODE: 'production' }), false, 'npm run build');
  assert.equal(qaFixturesAllowedInBuild({ DEV: false, MODE: 'web' }), false, 'npm run build:web');
  assert.equal(qaFixturesAllowedInBuild(undefined), false);
  // `vite build` lanzado con NODE_ENV=development deja DEV=true pero MODE='production'/'web': sigue siendo producción.
  assert.equal(qaFixturesAllowedInBuild({ DEV: true, MODE: 'production' }), false, 'NODE_ENV=development npm run build');
  assert.equal(qaFixturesAllowedInBuild({ DEV: true, MODE: 'web' }), false, 'NODE_ENV=development npm run build:web');
  assert.equal(desktopApiOrigin({ DEV: true, MODE: 'production', VITE_SOLARSIM_DESKTOP_API_ORIGIN: 'http://localhost:8787' }), PRODUCTION_API_ORIGIN, 'NODE_ENV=development npm run build ignora el override');
  assert.equal(isSharePublishingAllowedInRuntime(), true);
  assert.equal(getRuntimeConfig().kind, 'electron');

  // ── Recarga tras un despliegue web: una vez, con guardia anti-bucle.
  const now = 1_000_000;
  assert.equal(shouldReloadAfterPreloadError(now, null), true);
  assert.equal(shouldReloadAfterPreloadError(now, 'basura'), true);
  assert.equal(shouldReloadAfterPreloadError(now, String(now - 1000)), false, 'recargó hace poco: no hay bucle');
  assert.equal(shouldReloadAfterPreloadError(now, String(now - PRELOAD_RELOAD_WINDOW_MS)), true);

  // ── Guarda: el renderer pregunta a src/platform/runtime.ts y no lee el puente de Electron por su cuenta.
  const walk = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
    const file = path.join(dir, name);
    return statSync(file).isDirectory() ? walk(file) : /\.tsx?$/.test(name) ? [file] : [];
  });
  const offenders = walk('src').filter((file) => !file.startsWith(path.join('src', 'tests')) && file !== path.join('src', 'platform', 'runtime.ts'))
    .filter((file) => /window\??\.electronAPI\b/.test(readFileSync(file, 'utf8').replace(/^\s*(\/\*|\*|\/\/).*$/gm, '')));
  assert.deepEqual(offenders, [], 'usar getElectronBridge()/isElectron() de src/platform/runtime.ts');

  console.log('PASS: runtime web/Electron, /runtime-config.json, identidad del cliente y origen de la API fijado.');
} finally {
  setWindow(undefined);
  resetRuntimeConfigForTests();
  useSimulationStore.setState(initial, true);
}
