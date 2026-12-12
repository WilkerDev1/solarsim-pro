/**
 * Primera configuración por espacio (servidor|organización) con el store real y transporte sintético:
 *  1. Un espacio ya configurado no repite la descarga al volver a él (otra organización, otra cuenta, sin conexión).
 *  2. Si el `/me` del paso «Cuenta» trae la cuenta en otra organización, el arranque no queda «en curso» para siempre.
 *  3. «Cancelar y cerrar sesión» corta también la descarga de imágenes `asset:sha256:` de las propuestas.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { useSimulationStore as store } from '../store/useSimulationStore';
import { shouldShowAccessGate } from '../features/session/accessGate';
import { CRITICAL_BOOTSTRAP_STEPS, bootstrapForSignIn, migrateAccessBootstrap } from '../features/session/accessBootstrap';
import { featureScope, DEFAULT_FEATURE_SETTINGS } from '../../shared/applicationFeatures';
import { BENCHMARK_PROJECT } from '../engine/referenceCase';
import type { ProjectSimulation } from '../types';

const serverUrl = 'https://scopes.example.invalid';
const ana = { id: 'u-ana', name: 'Ana', email: 'ana@example.invalid', role: 'ADMIN' as const, organizationId: 'org-a' };
const beto = { id: 'u-beto', name: 'Beto', email: 'beto@example.invalid', role: 'ADMIN' as const, organizationId: 'org-b' };
const scopeA = featureScope(serverUrl, 'org-a');
const scopeB = featureScope(serverUrl, 'org-b');
const CRITICAL_PATHS = ['/api/auth/me', '/api/organization/features', '/api/organization/profile', '/api/folders', '/api/clients', '/api/sync/pull', '/api/quotations', '/api/quotation-templates', '/api/quotation-signatures', '/api/equipment', '/api/tariffs'];

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const sha = (value: string) => createHash('sha256').update(value).digest('hex');

let loginUser = ana;
let userOrg = 'org-a';
let meOrg: string | null = null;
let assetDelay = 0;
let images: Record<string, string> = {};
const seen: string[] = [];
let loggedOut = false;
const requests: Array<{ path: string; auth: string | null; signal: AbortSignal | null; afterLogout: boolean }> = [];

function pulled(id: string, cover: string, watermark: string): ProjectSimulation {
  const base = structuredClone(BENCHMARK_PROJECT) as ProjectSimulation;
  return { ...base, id, organizationId: userOrg, syncServerUrl: serverUrl, version: 1, baseVersion: 1, syncStatus: 'synced', updatedAt: '2026-12-01T00:00:00.000Z', customization: { ...base.customization, coverLogoBase64: `asset:sha256:${cover}`, watermarkLogoBase64: `asset:sha256:${watermark}` } } as ProjectSimulation;
}

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const path = new URL(String(input)).pathname;
  seen.push(path);
  requests.push({ path, auth: new Headers(init?.headers).get('Authorization'), signal: init?.signal ?? null, afterLogout: loggedOut });
  if (path === '/api/auth/login') return json({ success: true, token: `tok-${loginUser.id}`, user: { ...loginUser, organizationId: userOrg } });
  if (path === '/api/auth/switch-organization') {
    userOrg = JSON.parse(String(init?.body)).organizationId;
    return json({ success: true, token: `tok-${userOrg}`, user: { ...loginUser, organizationId: userOrg } });
  }
  if (path === '/api/auth/me') { await sleep(5); return json({ success: true, user: { ...loginUser, organizationId: meOrg ?? userOrg } }); }
  if (path === '/api/organization/features') return json({ organizationId: userOrg, version: 1, settings: DEFAULT_FEATURE_SETTINGS });
  if (path === '/api/organization/profile') return json({ success: true, organizationId: userOrg, version: 1, profile: { name: 'Empresa' } });
  if (path === '/api/sync/pull') {
    const hashes = Object.keys(images);
    const [first, second] = hashes.length ? [hashes[0], hashes[1] ?? hashes[0]] : [null, null];
    const projects = first ? [pulled(`${userOrg}-p1`, first, second!), pulled(`${userOrg}-p2`, second!, first)] : [];
    return json({ success: true, projects, deletedIds: [], serverTimestamp: '2026-12-11T10:00:00.000Z', count: projects.length });
  }
  if (path.startsWith('/api/document-assets/')) {
    if (assetDelay) await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(resolve, assetDelay);
      init?.signal?.addEventListener('abort', () => { clearTimeout(timer); reject(new DOMException('Aborted', 'AbortError')); });
    });
    return json({ success: true, content: images[path.split('/').pop()!] });
  }
  if (path === '/api/equipment') return json({ success: true, items: [], deletedIds: [] });
  if (path === '/api/tariffs') return json({ success: true, matrix: null });
  return json({ success: true, clients: [], quotations: [], templates: [], signatures: [], deletedIds: [], folders: [], prices: {}, observations: [], serverTimestamp: '2026-12-11T10:00:00.000Z' });
}) as typeof fetch;

const initial = store.getState();
function reset() {
  store.setState(initial, true);
  store.setState({ syncSettings: { serverUrl, authToken: null, currentUser: null, autoSyncEnabled: false, lastSyncTimestamp: null }, workspaceScope: 'local', organizationWorkspaces: {}, projects: [], accessBootstrap: null, accessBootstrapRun: null });
  seen.length = 0;
  requests.length = 0;
  loginUser = ana;
  userOrg = 'org-a';
  meOrg = null;
  assetDelay = 0;
  images = {};
  loggedOut = false;
}
const gate = () => shouldShowAccessGate(store.getState().syncSettings, store.getState().accessBootstrap, { qaFixture: false });
const critical = () => seen.filter((path) => CRITICAL_PATHS.includes(path));

try {
  // ── 1. Puro: el marcador recuerda los espacios ya configurados.
  {
    const a = { scope: scopeA, status: 'done' as const, completedAt: '2026-12-11T00:00:00.000Z', completedSteps: [...CRITICAL_BOOTSTRAP_STEPS] };
    const b = bootstrapForSignIn(a, scopeB);
    assert.equal(b.status, 'pending', 'otro espacio empieza pendiente');
    assert.equal(bootstrapForSignIn(b, scopeA).status, 'done', 'volver a un espacio configurado no repite la descarga');
    // Marcador de esta rama (sin lista) con usuario en otro espacio: el espacio del marcador ya estaba configurado.
    const migrated = migrateAccessBootstrap(a, true, scopeB);
    assert.equal(migrated?.status, 'pending');
    assert.equal(migrated?.scope, scopeB);
    assert.equal(bootstrapForSignIn(migrated, scopeA).status, 'done', 'migración: el marcador completo de otro espacio se recuerda');
    assert.equal(bootstrapForSignIn(migrateAccessBootstrap(a, false, 'local'), scopeA).status, 'done', 'sin usuario se conserva');
  }

  // ── 1. Store: A configurada → B → volver a A no muestra la puerta ni repite las descargas críticas.
  {
    reset();
    assert.equal((await store.getState().loginUser(ana.email, 'x')).success, true);
    assert.deepEqual(await store.getState().runAccessBootstrap(), { status: 'done' });
    assert.equal((await store.getState().switchOrganization('org-b')).success, true);
    assert.equal(store.getState().accessBootstrap?.status, 'pending', 'B no está configurada');
    assert.equal(gate(), true);
    assert.deepEqual(await store.getState().runAccessBootstrap(), { status: 'done' });
    assert.equal((await store.getState().switchOrganization('org-a')).success, true);
    assert.equal(store.getState().accessBootstrap?.scope, scopeA);
    assert.equal(store.getState().accessBootstrap?.status, 'done', 'A ya estaba configurada');
    assert.equal(gate(), false, 'volver a A no muestra la puerta');
    seen.length = 0;
    assert.deepEqual(await store.getState().runAccessBootstrap(), { status: 'done' });
    assert.deepEqual(critical(), [], 'sin descargas críticas repetidas');

    // Sin conexión al volver a B (también configurada): abre igual, nada de «Sin conexión».
    assert.equal((await store.getState().switchOrganization('org-b')).success, true);
    const nav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { onLine: false } });
    try {
      assert.equal(gate(), false, 'B configurada: sin puerta');
      assert.deepEqual(await store.getState().runAccessBootstrap(), { status: 'done' }, 'sin conexión no queda failed/offline');
    } finally {
      if (nav) Object.defineProperty(globalThis, 'navigator', nav); else delete (globalThis as { navigator?: unknown }).navigator;
    }
  }

  // ── 1. Store: cerrar sesión → otra cuenta (otra organización) → volver a la primera.
  {
    reset();
    await store.getState().loginUser(ana.email, 'x');
    assert.deepEqual(await store.getState().runAccessBootstrap(), { status: 'done' });
    store.getState().logoutUser();
    loginUser = beto; userOrg = 'org-b';
    await store.getState().loginUser(beto.email, 'x');
    assert.equal(gate(), true, 'la cuenta de B configura su espacio');
    assert.deepEqual(await store.getState().runAccessBootstrap(), { status: 'done' });
    store.getState().logoutUser();
    loginUser = ana; userOrg = 'org-a';
    await store.getState().loginUser(ana.email, 'x');
    assert.equal(store.getState().accessBootstrap?.status, 'done', 'el espacio de A sigue configurado');
    assert.equal(gate(), false);
    // El guardado lleva la lista: tras reiniciar la app se recuerda igual.
    const { serializeSimulationStore } = await import('../store/persistence/serializeSimulationStore');
    const saved = serializeSimulationStore(store.getState()).accessBootstrap;
    assert.equal(bootstrapForSignIn(migrateAccessBootstrap(JSON.parse(JSON.stringify(saved)), true, scopeA), scopeB).status, 'done', 'persistido: B sigue configurada');
  }

  // ── 2. El `/me` del paso «Cuenta» trae la cuenta en otra organización: el arranque no queda «en curso».
  {
    reset();
    await store.getState().loginUser(ana.email, 'x');
    meOrg = 'org-movida';
    const outcome = await store.getState().runAccessBootstrap();
    const state = store.getState();
    assert.equal(state.syncSettings.currentUser?.organizationId, 'org-movida');
    assert.equal(state.accessBootstrap?.scope, featureScope(serverUrl, 'org-movida'));
    assert.notEqual(state.accessBootstrapRun?.running, true, `la puerta no queda «en curso» para siempre (resultado ${outcome.status})`);
    // La puerta relanza para el espacio nuevo y termina.
    userOrg = 'org-movida'; meOrg = null;
    assert.deepEqual(await store.getState().runAccessBootstrap(), { status: 'done' });
    assert.equal(store.getState().accessBootstrapRun, null);
    assert.equal(gate(), false);
  }

  // ── 3. «Cancelar y cerrar sesión» durante la resolución de imágenes: no sale ninguna petición más con el token anterior.
  {
    reset();
    const first = 'data:image/png;base64,' + 'C'.repeat(600);
    const second = 'data:image/png;base64,' + 'D'.repeat(600);
    images = { [sha(first)]: first, [sha(second)]: second };
    await store.getState().loginUser(ana.email, 'x');
    store.setState((s) => ({ accessBootstrap: { ...s.accessBootstrap!, completedSteps: ['account', 'policy', 'company'] } }));
    assetDelay = 60;
    const run = store.getState().runAccessBootstrap();
    for (let i = 0; i < 2000 && !seen.some((path) => path.startsWith('/api/document-assets/')); i++) await sleep(2);
    assert.ok(seen.some((path) => path.startsWith('/api/document-assets/')), 'la descarga de imágenes empezó');
    loggedOut = true;
    store.getState().logoutUser();
    const inFlight = requests.find((request) => request.path.startsWith('/api/document-assets/'));
    assert.equal(inFlight?.signal?.aborted, true, 'la imagen en vuelo se cancela');
    assert.equal((await run).status, 'stale');
    await sleep(150);
    const after = requests.filter((request) => request.path.startsWith('/api/document-assets/') && request.afterLogout);
    assert.deepEqual(after.map((request) => request.auth), [], 'ninguna imagen se pide con el token anterior tras cerrar sesión');
  }

  console.log('PASS: espacios configurados recordados, cuenta movida y cancelación de imágenes en la primera configuración.');
} finally {
  store.setState(initial, true);
}
process.exit(0);
