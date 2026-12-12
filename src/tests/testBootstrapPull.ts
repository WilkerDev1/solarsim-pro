/**
 * Primera configuración por pasos (src/features/session/accessBootstrap.ts y `runAccessBootstrap` del store):
 * orden, reanudación desde el paso fallido, sin conexión, 426, cuota llena, transporte por inactividad en cada paso
 * crítico, avance de propuestas y respuesta tardía de una sesión anterior descartada con la época de sesión.
 * Todo con transporte sintético.
 */
import assert from 'node:assert/strict';
import { useSimulationStore as store } from '../store/useSimulationStore';
import {
  CRITICAL_BOOTSTRAP_STEPS, DEFERRED_BOOTSTRAP_STEPS, LOCK_LOST_TEXT, OFFLINE_FIRST_RUN_TEXT, STORAGE_FULL_TEXT,
  bootstrapForSignIn, migrateAccessBootstrap, runAccessBootstrap, runDeferredBootstrap,
  type BootstrapDeps, type BootstrapEvent, type CriticalBootstrapStep,
} from '../features/session/accessBootstrap';
import { shouldShowAccessGate } from '../features/session/accessGate';
import { registerPersistFlush } from '../store/persistence/persistFlush';
import { flushSimulationStorePersistence } from '../store/useSimulationStore';
import { REQUEST_CANCELLED_TEXT, SyncService, fetchWithIdleTimeout } from '../services/syncService';
import { AccountService } from '../services/accountService';
import { acquireWebWriterLock, getWriterLockStatus, type LockManagerLike } from '../platform/webStorageGuard';
import { resetClientOutdated } from '../services/clientVersionGate';
import { featureScope, DEFAULT_FEATURE_SETTINGS } from '../../shared/applicationFeatures';
import { BENCHMARK_PROJECT } from '../engine/referenceCase';
import type { ProjectSimulation } from '../types';

// ── 1. Corredor puro ────────────────────────────────────────────────────────────────────────────────────────────────
type Harness = { deps: BootstrapDeps; calls: CriticalBootstrapStep[]; marked: CriticalBootstrapStep[]; events: BootstrapEvent[]; persisted: number; completed: number };
function harness(overrides: Partial<BootstrapDeps> = {}, fail: Partial<Record<CriticalBootstrapStep, string>> = {}): Harness {
  const h: Harness = { calls: [], marked: [], events: [], persisted: 0, completed: 0, deps: undefined as never };
  const steps = Object.fromEntries(CRITICAL_BOOTSTRAP_STEPS.map((step) => [step, async ({ progress }: { progress: (d: number, t: number) => void }) => {
    h.calls.push(step);
    if (step === 'projects') { progress(0, 2); progress(1, 2); progress(2, 2); }
    return fail[step] ? { ok: false as const, error: fail[step]! } : { ok: true as const };
  }])) as unknown as BootstrapDeps['steps'];
  h.deps = {
    steps, completed: [], isOnline: () => true, outdatedMessage: () => null, isCurrent: () => true,
    markStep: (step) => { h.marked.push(step); },
    persist: () => { h.persisted++; return true; },
    complete: () => { h.completed++; return true; },
    onEvent: (event) => h.events.push(event),
    ...overrides,
  };
  return h;
}

{
  // Orden fijo (las carpetas, antes que las propuestas); cada uno anotado al terminar.
  const h = harness();
  assert.deepEqual(await runAccessBootstrap(h.deps), { status: 'done' });
  assert.deepEqual(h.calls, [...CRITICAL_BOOTSTRAP_STEPS]);
  assert.deepEqual(h.marked, [...CRITICAL_BOOTSTRAP_STEPS]);
  assert.equal(h.persisted, 1, 'lo descargado se guarda antes de marcar el arranque como completo');
  assert.equal(h.completed, 1);
  assert.deepEqual(h.events.filter((e) => e.type === 'progress').map((e) => e.type === 'progress' && `${e.done}/${e.total}`), ['0/2', '1/2', '2/2']);
  assert.deepEqual(CRITICAL_BOOTSTRAP_STEPS, ['account', 'policy', 'company', 'folders', 'clients', 'projects', 'quotations', 'quotationLibrary', 'catalog', 'tariffs']);
  // Diferidos: solo lo que no es trabajo del espacio.
  assert.deepEqual(DEFERRED_BOOTSTRAP_STEPS, ['priceObservations', 'aiKey']);
}
{
  // Un fallo detiene el arranque en ese paso; reintentar reanuda desde él sin repetir lo ya descargado.
  const first = harness({}, { projects: 'La descarga de proyectos se detuvo: 30 s sin recibir datos.' });
  const outcome = await runAccessBootstrap(first.deps);
  assert.deepEqual(outcome, { status: 'failed', step: 'projects', reason: 'error', message: 'La descarga de proyectos se detuvo: 30 s sin recibir datos.' });
  assert.deepEqual(first.calls, ['account', 'policy', 'company', 'folders', 'clients', 'projects']);
  assert.deepEqual(first.marked, ['account', 'policy', 'company', 'folders', 'clients']);
  assert.equal(first.completed, 0);
  const retry = harness({ completed: first.marked });
  assert.deepEqual(await runAccessBootstrap(retry.deps), { status: 'done' });
  assert.deepEqual(retry.calls, ['projects', 'quotations', 'quotationLibrary', 'catalog', 'tariffs'], 'reanuda desde el paso fallido');
}
{
  // Sin conexión: bloqueada con el mensaje fijo, sin intentar nada; un fallo de red estando sin conexión, igual.
  const offline = harness({ isOnline: () => false });
  assert.deepEqual(await runAccessBootstrap(offline.deps), { status: 'failed', step: 'account', reason: 'offline', message: OFFLINE_FIRST_RUN_TEXT });
  assert.deepEqual(offline.calls, []);
  let online = true;
  const dropped = harness({ isOnline: () => online, completed: ['account', 'policy', 'company', 'folders', 'clients'] }, { projects: 'Sin conexión con el servidor.' });
  dropped.deps.steps.projects = async () => { online = false; return { ok: false, error: 'Failed to fetch' }; };
  const result = await runAccessBootstrap(dropped.deps);
  assert.deepEqual(result, { status: 'failed', step: 'projects', reason: 'offline', message: OFFLINE_FIRST_RUN_TEXT });
}
{
  // 426: «Actualiza SolarSim»; antes de empezar un paso o cuando un paso lo descubre.
  const blocked = harness({ outdatedMessage: () => 'Actualiza SolarSim: este servidor exige la versión 2.18.0 o superior.' });
  const outcome = await runAccessBootstrap(blocked.deps);
  assert.equal(outcome.status === 'failed' && outcome.reason, 'client_outdated');
  assert.deepEqual(blocked.calls, []);
  let outdated: string | null = null;
  const discovered = harness({ outdatedMessage: () => outdated });
  discovered.deps.steps.policy = async () => { outdated = 'Actualiza SolarSim'; return { ok: false, error: 'HTTP 426' }; };
  assert.deepEqual(await runAccessBootstrap(discovered.deps), { status: 'failed', step: 'policy', reason: 'client_outdated', message: 'Actualiza SolarSim' });
}
{
  // Cuota llena: nunca se marca completo; con el guardado fallido al marcar, tampoco.
  const full = harness({ persist: () => false });
  assert.deepEqual(await runAccessBootstrap(full.deps), { status: 'failed', step: 'save', reason: 'storage_full', message: STORAGE_FULL_TEXT });
  assert.equal(full.completed, 0);
  const lost = harness({ complete: () => false });
  assert.equal((await runAccessBootstrap(lost.deps)).status, 'failed');
}
{
  // Respuesta tardía de una sesión anterior: se descarta (ni se anota ni se muestra).
  let current = true;
  const stale = harness({ isCurrent: () => current });
  stale.deps.steps.company = async () => { current = false; return { ok: true }; };
  assert.deepEqual(await runAccessBootstrap(stale.deps), { status: 'stale' });
  assert.deepEqual(stale.marked, ['account', 'policy'], 'la empresa de la sesión anterior no se anota');
  assert.ok(!stale.events.some((e) => e.type === 'failed'));
}
{
  // Cerrojo de pestaña (web): sin él no empieza nada; perdido durante un paso, lo traído no se anota y nada posterior
  // corre; un guardado rechazado por el cerrojo es «otra pestaña tiene el control», no «sin espacio».
  const blocked = harness({ canWrite: () => false });
  assert.deepEqual(await runAccessBootstrap(blocked.deps), { status: 'failed', step: 'account', reason: 'lock_lost', message: LOCK_LOST_TEXT });
  assert.deepEqual(blocked.calls, []);
  let owner = true;
  const stolen = harness({ canWrite: () => owner });
  stolen.deps.steps.projects = async () => { stolen.calls.push('projects'); owner = false; return { ok: true }; };
  assert.deepEqual(await runAccessBootstrap(stolen.deps), { status: 'failed', step: 'projects', reason: 'lock_lost', message: LOCK_LOST_TEXT });
  assert.deepEqual(stolen.calls, ['account', 'policy', 'company', 'folders', 'clients', 'projects'], 'ni catálogo ni tarifas');
  assert.deepEqual(stolen.marked, ['account', 'policy', 'company', 'folders', 'clients'], 'lo de la pestaña sin control no se anota');
  assert.equal(stolen.persisted, 0);
  let writer = true;
  const atSave = harness({ canWrite: () => writer, persist: () => { writer = false; return false; } });
  assert.deepEqual(await runAccessBootstrap(atSave.deps), { status: 'failed', step: 'save', reason: 'lock_lost', message: LOCK_LOST_TEXT });
  // Avance por bytes (antes del recuento de propuestas) llega como evento propio.
  const withBytes = harness();
  withBytes.deps.steps.projects = async ({ bytes }) => { bytes(0, null); bytes(1_500_000, null); return { ok: true }; };
  await runAccessBootstrap(withBytes.deps);
  assert.deepEqual(withBytes.events.filter((e) => e.type === 'bytes').map((e) => e.type === 'bytes' && e.received), [0, 1_500_000]);
}
{
  // Transporte por inactividad: informa los bytes recibidos (con `Content-Length` sin comprimir, o sin total) y se
  // cancela con la señal de quien lo pidió.
  const body = new Uint8Array(3000);
  const reported: Array<[number, number | null]> = [];
  await fetchWithIdleTimeout(async () => new Response(body, { headers: { 'Content-Length': '3000' } }), 'Prueba', { onBytes: (r, t) => reported.push([r, t]) });
  assert.deepEqual(reported[0], [0, 3000]);
  assert.deepEqual(reported[reported.length - 1], [3000, 3000]);
  const unknown: Array<[number, number | null]> = [];
  await fetchWithIdleTimeout(async () => new Response(body, { headers: { 'Content-Length': '3000', 'Content-Encoding': 'gzip' } }), 'Prueba', { onBytes: (r, t) => unknown.push([r, t]) });
  assert.equal(unknown[unknown.length - 1][1], null, 'comprimido: el total no es fiable');
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(fetchWithIdleTimeout(async () => new Response('x'), 'Prueba', { signal: controller.signal }), new RegExp(REQUEST_CANCELLED_TEXT));
}
{
  const other = { scope: 'srv|org-a', status: 'done' as const, completedAt: 'hoy', completedSteps: [...CRITICAL_BOOTSTRAP_STEPS] };
  // Marcador por espacio: uno de otra organización o servidor no vale para el activo (pendiente), pero su espacio queda
  // recordado como configurado.
  assert.deepEqual(migrateAccessBootstrap(other, true, 'srv|org-b'), { scope: 'srv|org-b', status: 'pending', completedAt: null, completedSteps: [], doneScopes: ['srv|org-a'] }, 'la hidratación no conserva uno discordante');
  assert.deepEqual(migrateAccessBootstrap(other, false, 'local'), other, 'sin usuario se conserva para volver a ese espacio');
  assert.equal(shouldShowAccessGate({ serverUrl: 'srv', currentUser: { organizationId: 'org-b' } as never }, other, { qaFixture: false }), true, 'marcador de otra organización');
}
{
  // Diferidos: independientes, con reintento y espera creciente; un fallo no bloquea a los demás.
  const waits: number[] = [];
  let priceTries = 0;
  const outcome = await runDeferredBootstrap({
    isCurrent: () => true,
    wait: async (ms) => { waits.push(ms); },
    backoffMs: [5, 20],
    steps: {
      priceObservations: async () => ({ ok: ++priceTries >= 2 }),
      aiKey: async () => { throw new Error('caída'); },
    },
  });
  assert.deepEqual(outcome, { priceObservations: true, aiKey: false });
  assert.deepEqual(waits, [5, 5, 20], 'precios: 1 espera; clave de IA: 2 esperas y se rinde');
  assert.equal(await runDeferredBootstrap({ isCurrent: () => false, wait: async () => undefined, steps: {} as never }), 'stale');
}
{
  // Marcador: 2.17.1 con usuario ⇒ completo; sin usuario ⇒ ninguno; uno válido se conserva; iniciar sesión en el mismo
  // espacio no repite la descarga.
  assert.equal(migrateAccessBootstrap(undefined, true, 's')?.status, 'done');
  assert.equal(migrateAccessBootstrap(undefined, false, 's'), null);
  assert.deepEqual(migrateAccessBootstrap({ scope: 's', status: 'pending', completedAt: null, completedSteps: ['policy', 'account', 'otro'] }, true, 's'), { scope: 's', status: 'pending', completedAt: null, completedSteps: ['account', 'policy'] });
  const done = { scope: 's', status: 'done' as const, completedAt: 'hoy', completedSteps: [...CRITICAL_BOOTSTRAP_STEPS] };
  assert.equal(bootstrapForSignIn(done, 's'), done);
  assert.deepEqual(bootstrapForSignIn(done, 'otro'), { scope: 'otro', status: 'pending', completedAt: null, completedSteps: [], doneScopes: ['s'] });
  assert.equal(bootstrapForSignIn(bootstrapForSignIn(done, 'otro'), 's').status, 'done', 'volver al espacio configurado no repite la descarga');
}

// ── 2. Store con transporte sintético ────────────────────────────────────────────────────────────────────────────────
const serverUrl = 'https://bootstrap.example.invalid';
const accounts = {
  ana: { id: 'u-ana', name: 'Ana QA', email: 'ana@example.invalid', role: 'ADMIN' as const, organizationId: 'org-bootstrap' },
  eva: { id: 'u-eva', name: 'Eva QA', email: 'eva@example.invalid', role: 'EDITOR' as const, organizationId: 'org-otra' },
};
const scopeOf = (organizationId: string) => featureScope(serverUrl, organizationId);
const remoteProject = (id: string, organizationId: string): ProjectSimulation => ({ ...structuredClone(BENCHMARK_PROJECT), id, organizationId, syncServerUrl: serverUrl, version: 1, baseVersion: 1, syncStatus: 'synced', updatedAt: '2026-12-01T00:00:00.000Z' } as ProjectSimulation);
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const seen: string[] = [];
const requests: Array<{ method: string; path: string; signal?: AbortSignal | null }> = [];
const switched = { ...accounts.ana, organizationId: 'org-cambio' };
const delays = new Map<string, number>();
const failures = new Map<string, () => Response>();
let pullGate: Promise<void> | null = null;
let equipmentGate: Promise<void> | null = null;
const tokenAccount = (init?: RequestInit) => Object.values(accounts).find((a) => new Headers(init?.headers).get('Authorization') === `Bearer token-${a.id}`);
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input));
  const path = url.pathname;
  seen.push(path);
  requests.push({ method: init?.method ?? 'GET', path, signal: init?.signal });
  if (delays.has(path)) await sleep(delays.get(path)!);
  const failure = failures.get(path);
  if (failure) return failure();
  if (path === '/api/auth/login') {
    const body = JSON.parse(String(init?.body));
    const account = Object.values(accounts).find((a) => a.email === body.email);
    return account ? json({ success: true, token: `token-${account.id}`, user: account }) : json({ success: false, error: 'Credenciales inválidas' }, 401);
  }
  if (path === '/api/auth/switch-organization') return json({ success: true, token: 'token-switch', user: switched });
  const account = new Headers(init?.headers).get('Authorization') === 'Bearer token-switch' ? switched : tokenAccount(init);
  if (!account) return json({ success: false, error: 'No autorizado' }, 401);
  if (path === '/api/auth/me') return json({ success: true, user: account });
  if (path === '/api/organization/features') return json({ organizationId: account.organizationId, version: 2, settings: DEFAULT_FEATURE_SETTINGS });
  if (path === '/api/organization/profile') return json({ success: true, organizationId: account.organizationId, version: 6, profile: { name: `Empresa ${account.name}` } });
  if (path === '/api/sync/pull') {
    if (pullGate && account.id === 'u-ana') await pullGate;
    const projects = [remoteProject(`${account.organizationId}-p1`, account.organizationId), remoteProject(`${account.organizationId}-p2`, account.organizationId)];
    return json({ success: true, projects, deletedIds: [], serverTimestamp: '2026-12-11T10:00:00.000Z', count: projects.length });
  }
  if (path === '/api/equipment' && (init?.method ?? 'GET') === 'GET') {
    if (equipmentGate) await equipmentGate;
    return json({ success: true, items: [], deletedIds: [] });
  }
  if (path === '/api/tariffs') return json({ success: true, matrix: null });
  return json({ success: true, clients: [], quotations: [], templates: [], signatures: [], deletedIds: [], folders: [], prices: {}, observations: [], serverTimestamp: '2026-12-11T10:00:00.000Z' });
}) as typeof fetch;

const saw = (path: string) => seen.includes(path);
const criticalPaths: Record<CriticalBootstrapStep, string[]> = {
  account: ['/api/auth/me'], policy: ['/api/organization/features'], company: ['/api/organization/profile'], folders: ['/api/folders'], clients: ['/api/clients'],
  projects: ['/api/sync/pull'], quotations: ['/api/quotations'], quotationLibrary: ['/api/quotation-templates', '/api/quotation-signatures'], catalog: ['/api/equipment'], tariffs: ['/api/tariffs'],
};
const critical = CRITICAL_BOOTSTRAP_STEPS.flatMap((step) => criticalPaths[step]);
const criticalSeen = () => seen.filter((path) => critical.includes(path));
const localProject = { ...structuredClone(BENCHMARK_PROJECT), id: 'solo-local', organizationId: undefined, syncServerUrl: undefined } as unknown as ProjectSimulation;
const initial = store.getState();
let flushResult = true;
registerPersistFlush(() => { const written = flushSimulationStorePersistence(); return written && flushResult; });
const reset = () => {
  store.setState(initial, true);
  store.setState({
    syncSettings: { serverUrl, authToken: null, currentUser: null, autoSyncEnabled: false, lastSyncTimestamp: null },
    workspaceScope: 'local', organizationWorkspaces: {}, projects: [localProject], activeProjectId: localProject.id,
    accessBootstrap: null, accessBootstrapRun: null,
  });
  seen.length = 0;
  requests.length = 0;
  delays.clear();
  failures.clear();
  flushResult = true;
  resetClientOutdated();
};
const signIn = async (who: keyof typeof accounts = 'ana') => {
  const result = await store.getState().loginUser(accounts[who].email, 'secreto-sintetico');
  assert.equal(result.success, true);
};

try {
  // Instalación nueva: el login solo autentica; la puerta descarga lo crítico en orden y después abre la app.
  reset();
  await signIn();
  assert.deepEqual(seen, ['/api/auth/login'], 'con el arranque pendiente el login no lanza descargas sueltas');
  assert.deepEqual(store.getState().accessBootstrap, { scope: scopeOf('org-bootstrap'), status: 'pending', completedAt: null, completedSteps: [] });
  assert.equal(shouldShowAccessGate(store.getState().syncSettings, store.getState().accessBootstrap, { qaFixture: false }), true);
  const progress: string[] = [];
  const unsubscribe = store.subscribe((state) => {
    const p = state.accessBootstrapRun?.steps.projects.progress;
    if (p && progress[progress.length - 1] !== `${p.done}/${p.total}`) progress.push(`${p.done}/${p.total}`);
  });
  assert.deepEqual(await store.getState().runAccessBootstrap(), { status: 'done' });
  unsubscribe();
  assert.deepEqual(criticalSeen(), critical, 'orden de los pasos críticos');
  assert.deepEqual(progress, ['0/2', '1/2', '2/2'], '«Propuestas 1 de 2»');
  let state = store.getState();
  assert.equal(state.accessBootstrap?.status, 'done');
  assert.ok(state.accessBootstrap?.completedAt);
  assert.equal(state.accessBootstrapRun, null);
  assert.deepEqual(state.projects.map((p) => p.id).sort(), ['org-bootstrap-p1', 'org-bootstrap-p2']);
  assert.deepEqual(state.projectSyncCursor, { scope: scopeOf('org-bootstrap'), serverTimestamp: '2026-12-11T10:00:00.000Z' }, 'la siguiente descarga es incremental');
  assert.ok(state.organizationFeaturePolicies[scopeOf('org-bootstrap')], 'funciones de la organización');
  assert.ok(state.companies.some((c) => c.organizationId === 'org-bootstrap' && c.organizationProfileVersion === 6), 'empresa y marca');
  assert.equal(state.tariffSyncStatus, 'synced', 'tarifas');
  assert.deepEqual(state.organizationWorkspaces.local?.projects.map((p) => p.id), ['solo-local'], 'lo local queda en su espacio');
  assert.equal(shouldShowAccessGate(state.syncSettings, state.accessBootstrap, { qaFixture: false }), false);
  const saved = JSON.parse(localStorage.getItem('solarsim-pro-storage') ?? '{}');
  assert.equal(saved.state?.accessBootstrap?.status, 'done', 'el marcador completo llegó al disco');
  // Los diferidos corren en segundo plano después del desbloqueo, sin repetir lo ya descargado.
  await sleep(30);
  assert.deepEqual(criticalSeen(), critical, 'cada colección, una sola vez');
  assert.ok(store.getState().organizationAiKeys, 'diferido: estado de la clave de IA');

  // Cerrar sesión vuelve a la puerta sin perder el espacio de la organización; volver a entrar no repite la descarga.
  store.getState().logoutUser();
  state = store.getState();
  assert.equal(shouldShowAccessGate(state.syncSettings, state.accessBootstrap, { qaFixture: false }), true);
  assert.deepEqual(state.organizationWorkspaces[scopeOf('org-bootstrap')]?.projects.map((p) => p.id).sort(), ['org-bootstrap-p1', 'org-bootstrap-p2']);
  seen.length = 0;
  await signIn();
  assert.equal(store.getState().accessBootstrap?.status, 'done');
  assert.ok(store.getState().projects.some((p) => p.id === 'org-bootstrap-p1'), 'el espacio vuelve al entrar');
  assert.equal(shouldShowAccessGate(store.getState().syncSettings, store.getState().accessBootstrap, { qaFixture: false }), false);

  // Cada paso crítico usa el transporte por inactividad (no los 12 s): una respuesta muda más allá del plazo lo corta.
  const savedTimeouts = { ...SyncService.pullTimeouts };
  SyncService.pullTimeouts = { idleMs: 40, maxMs: 5_000 };
  try {
    for (const [index, step] of CRITICAL_BOOTSTRAP_STEPS.entries()) for (const path of criticalPaths[step]) {
      reset();
      await signIn();
      store.setState((s) => ({ accessBootstrap: { ...s.accessBootstrap!, completedSteps: CRITICAL_BOOTSTRAP_STEPS.slice(0, index) } }));
      delays.set(path, 120);
      const outcome = await store.getState().runAccessBootstrap();
      assert.equal(outcome.status, 'failed', path);
      assert.equal(outcome.status === 'failed' && outcome.step, step, path);
      assert.match(outcome.status === 'failed' ? outcome.message : '', /sin recibir datos/, `${path}: corte por inactividad`);
    }
  } finally {
    SyncService.pullTimeouts = savedTimeouts;
  }

  // Reanudación: el catálogo falla; «Reintentar» sigue desde el catálogo sin volver a descargar cuenta ni propuestas.
  reset();
  await signIn();
  failures.set('/api/equipment', () => json({ success: false, error: 'El servidor no respondió.' }, 500));
  let outcome = await store.getState().runAccessBootstrap();
  assert.equal(outcome.status === 'failed' && outcome.step, 'catalog');
  assert.deepEqual(store.getState().accessBootstrap?.completedSteps, ['account', 'policy', 'company', 'folders', 'clients', 'projects', 'quotations', 'quotationLibrary']);
  assert.equal(store.getState().accessBootstrapRun?.failure?.step, 'catalog');
  assert.equal(store.getState().accessBootstrapRun?.steps.catalog.status, 'error');
  // El guardado se agrupa (400 ms): hasta que vence, el disco tiene un estado anterior entero. Al cerrar la ventana
  // (`pagehide`, `beforeunload`) se escribe lo pendiente; aquí se hace lo mismo en vez de depender del temporizador.
  assert.equal(flushSimulationStorePersistence(), true);
  assert.equal(JSON.parse(localStorage.getItem('solarsim-pro-storage') ?? '{}').state?.accessBootstrap?.status, 'pending', 'en disco sigue pendiente');
  failures.clear();
  seen.length = 0;
  assert.deepEqual(await store.getState().runAccessBootstrap(), { status: 'done' });
  assert.deepEqual(criticalSeen(), ['/api/equipment', '/api/tariffs']);

  // Sin conexión en el primer arranque: bloqueada con el mensaje fijo y sin peticiones.
  reset();
  await signIn();
  seen.length = 0;
  const navigatorDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { onLine: false } });
  try {
    outcome = await store.getState().runAccessBootstrap();
  } finally {
    if (navigatorDescriptor) Object.defineProperty(globalThis, 'navigator', navigatorDescriptor);
    else delete (globalThis as { navigator?: unknown }).navigator;
  }
  assert.deepEqual(outcome, { status: 'failed', step: 'account', reason: 'offline', message: OFFLINE_FIRST_RUN_TEXT });
  assert.deepEqual(seen, []);
  assert.equal(store.getState().accessBootstrap?.status, 'pending');

  // 426 de la API: «Actualiza SolarSim» y la puerta sigue (la cuenta ya quedó verificada).
  reset();
  await signIn();
  failures.set('/api/organization/features', () => json({ success: false, error: 'client_outdated', minVersion: '9.0.0' }, 426));
  outcome = await store.getState().runAccessBootstrap();
  assert.equal(outcome.status === 'failed' && outcome.reason, 'client_outdated');
  assert.match(outcome.status === 'failed' ? outcome.message : '', /9\.0\.0/);
  assert.deepEqual(store.getState().accessBootstrap?.completedSteps, ['account']);
  resetClientOutdated();

  // Cuota llena: todo descargado pero el guardado falla ⇒ sigue pendiente; al liberar espacio se completa sin repetir.
  reset();
  await signIn();
  flushResult = false;
  outcome = await store.getState().runAccessBootstrap();
  assert.deepEqual(outcome, { status: 'failed', step: 'save', reason: 'storage_full', message: STORAGE_FULL_TEXT });
  assert.equal(store.getState().accessBootstrap?.status, 'pending', 'en memoria tampoco se marca completo');
  assert.equal(shouldShowAccessGate(store.getState().syncSettings, store.getState().accessBootstrap, { qaFixture: false }), true);
  flushResult = true;
  seen.length = 0;
  assert.deepEqual(await store.getState().runAccessBootstrap(), { status: 'done' });
  assert.deepEqual(criticalSeen(), [], 'nada se vuelve a descargar');

  // Respuesta tardía de una sesión anterior: Ana cierra sesión mientras descarga y entra Eva; las propuestas de Ana
  // llegan después y se descartan (época de sesión).
  reset();
  await signIn('ana');
  let release!: () => void;
  pullGate = new Promise<void>((resolve) => { release = resolve; });
  const anaRun = store.getState().runAccessBootstrap();
  for (let i = 0; i < 50 && !saw('/api/sync/pull'); i++) await sleep(2);
  store.getState().logoutUser();
  await signIn('eva');
  release();
  pullGate = null;
  assert.deepEqual(await anaRun, { status: 'stale' });
  state = store.getState();
  assert.equal(state.syncSettings.currentUser?.id, 'u-eva');
  assert.deepEqual(state.accessBootstrap, { scope: scopeOf('org-otra'), status: 'pending', completedAt: null, completedSteps: [] }, 'nada de Ana se anota en el arranque de Eva');
  assert.ok(!state.projects.some((p) => p.organizationId === 'org-bootstrap'), 'las propuestas de Ana no entran en el espacio de Eva');
  assert.equal(state.accessBootstrapRun, null);
  assert.deepEqual(await store.getState().runAccessBootstrap(), { status: 'done' });
  assert.deepEqual(store.getState().projects.map((p) => p.id).sort(), ['org-otra-p1', 'org-otra-p2']);

  // ── Cerrojo de pestaña (web): otra pestaña lo roba mientras esta descarga propuestas. Esta corta lo que tenía en
  // vuelo, no pide catálogo ni tarifas, no aplica lo que llegue y lo dice como «otra pestaña», no como «sin espacio».
  let stealLock!: () => void;
  const locks: LockManagerLike = { request: (_name, _options, callback) => new Promise((_resolve, reject) => { stealLock = () => reject(new Error('AbortError')); void callback({}); }) };
  const takeLock = async () => { assert.equal(await acquireWebWriterLock({ locks }), 'owner'); };
  const dropLockFake = async () => { await acquireWebWriterLock({ locks: null }); };
  try {
    reset();
    await takeLock();
    await signIn('ana');
    let releasePull!: () => void;
    pullGate = new Promise<void>((resolve) => { releasePull = resolve; });
    const run = store.getState().runAccessBootstrap();
    for (let i = 0; i < 50 && !saw('/api/sync/pull'); i++) await sleep(2);
    const pullRequest = requests.find((r) => r.path === '/api/sync/pull');
    stealLock();
    await sleep(0);
    assert.equal(getWriterLockStatus(), 'lost');
    assert.equal(pullRequest?.signal?.aborted, true, 'la descarga en vuelo se cancela');
    releasePull();
    pullGate = null;
    outcome = await run;
    assert.deepEqual(outcome, { status: 'failed', step: 'projects', reason: 'lock_lost', message: LOCK_LOST_TEXT });
    assert.ok(!saw('/api/equipment') && !saw('/api/tariffs'), 'nada posterior');
    assert.equal(store.getState().accessBootstrapRun?.failure?.reason, 'lock_lost');
    assert.ok(!store.getState().projects.some((p) => p.organizationId === 'org-bootstrap'), 'lo que llegó no se aplica');
    assert.deepEqual(store.getState().accessBootstrap?.completedSteps, ['account', 'policy', 'company', 'folders', 'clients']);

    // Al terminar de llegar `/api/bootstrap` (ya leído, antes de aplicarlo): la ficha de la cuenta no se escribe.
    await dropLockFake();
    reset();
    await takeLock();
    await signIn('ana');
    const { bootstrap } = AccountService;
    AccountService.bootstrap = async () => {
      stealLock();
      await sleep(0);
      return { account: { ...accounts.ana, jobTitle: 'Tardía', phone: null, version: 9, mustChangePassword: false, passwordChangedAt: null, lastLoginAt: null } };
    };
    try { outcome = await store.getState().runAccessBootstrap(); } finally { AccountService.bootstrap = bootstrap; }
    assert.equal(outcome.status === 'failed' && outcome.reason, 'lock_lost');
    assert.notEqual(store.getState().knownAccount?.jobTitle, 'Tardía', 'la ficha no se escribe sin el cerrojo');

    // Durante el catálogo y con cambios pendientes: no se sube nada ni se piden tarifas.
    await dropLockFake();
    reset();
    await takeLock();
    await signIn('ana');
    store.setState((s) => ({
      accessBootstrap: { ...s.accessBootstrap!, completedSteps: ['account', 'policy', 'company', 'folders', 'clients', 'projects', 'quotations', 'quotationLibrary'] },
      equipmentCatalog: [...s.equipmentCatalog, { ...s.equipmentCatalog[0], id: 'eq-pendiente', organizationId: 'org-bootstrap' }],
      equipmentChanges: { 'eq-pendiente': { scope: scopeOf('org-bootstrap'), baseVersion: 0, revision: 'r1' } },
    }));
    let releaseEquipment!: () => void;
    equipmentGate = new Promise<void>((resolve) => { releaseEquipment = resolve; });
    const catalogRun = store.getState().runAccessBootstrap();
    for (let i = 0; i < 50 && !saw('/api/equipment'); i++) await sleep(2);
    stealLock();
    await sleep(0);
    releaseEquipment();
    equipmentGate = null;
    outcome = await catalogRun;
    assert.equal(outcome.status === 'failed' && outcome.reason, 'lock_lost');
    assert.deepEqual(requests.filter((r) => r.path.startsWith('/api/equipment') && r.method !== 'GET'), [], 'el catálogo no envía lo pendiente');
    assert.ok(!saw('/api/tariffs'));
  } finally {
    pullGate = null;
    equipmentGate = null;
    await dropLockFake();
  }

  // «Cancelar y cerrar sesión» corta las peticiones en vuelo (no solo descarta lo que llegue).
  reset();
  await signIn('ana');
  let releaseCancel!: () => void;
  pullGate = new Promise<void>((resolve) => { releaseCancel = resolve; });
  const cancelled = store.getState().runAccessBootstrap();
  for (let i = 0; i < 50 && !saw('/api/sync/pull'); i++) await sleep(2);
  store.getState().logoutUser();
  assert.equal(requests.find((r) => r.path === '/api/sync/pull')?.signal?.aborted, true, 'la descarga se aborta');
  releaseCancel();
  pullGate = null;
  assert.deepEqual(await cancelled, { status: 'stale' });

  // Carrera en «Funciones»: otra consulta de funciones (p. ej. la validación tras hidratar) mientras el paso espera la
  // suya no lo hace fallar: se reutiliza la petición vigente.
  reset();
  await signIn('ana');
  delays.set('/api/organization/features', 30);
  store.setState((s) => ({ accessBootstrap: { ...s.accessBootstrap!, completedSteps: ['account'] } }));
  const racing = store.getState().runAccessBootstrap();
  for (let i = 0; i < 50 && !saw('/api/organization/features'); i++) await sleep(2);
  void store.getState().loadOrganizationFeaturePolicy();
  assert.deepEqual(await racing, { status: 'done' });
  assert.equal(seen.filter((p) => p === '/api/organization/features').length, 1, 'una sola consulta');
  delays.clear();

  // Cambiar de organización reinicia el marcador al espacio nuevo: la puerta vuelve y descarga ese espacio.
  reset();
  await signIn('ana');
  assert.deepEqual(await store.getState().runAccessBootstrap(), { status: 'done' });
  assert.equal(shouldShowAccessGate(store.getState().syncSettings, store.getState().accessBootstrap, { qaFixture: false }), false);
  seen.length = 0;
  assert.equal((await store.getState().switchOrganization('org-cambio')).success, true);
  state = store.getState();
  assert.deepEqual(state.accessBootstrap, { scope: scopeOf('org-cambio'), status: 'pending', completedAt: null, completedSteps: [], doneScopes: [scopeOf('org-bootstrap')] });
  assert.equal(shouldShowAccessGate(state.syncSettings, state.accessBootstrap, { qaFixture: false }), true);
  assert.deepEqual(criticalSeen(), [], 'sin descargas sueltas: las hace la puerta');
  assert.deepEqual(await store.getState().runAccessBootstrap(), { status: 'done' });
  assert.ok(store.getState().projects.some((p) => p.id === 'org-cambio-p1'));
  // Cambiar de servidor suelta la sesión: puerta de inicio de sesión.
  store.getState().setSyncSettings({ serverUrl: 'https://otro-servidor.example.invalid' });
  state = store.getState();
  assert.equal(state.syncSettings.currentUser, null);
  assert.equal(shouldShowAccessGate(state.syncSettings, state.accessBootstrap, { qaFixture: false }), true);

  console.log('PASS: primera configuración por pasos: orden, reanudación, sin conexión, 426, cuota llena, inactividad y época de sesión.');
} finally {
  registerPersistFlush(flushSimulationStorePersistence);
  store.setState(initial, true);
}
