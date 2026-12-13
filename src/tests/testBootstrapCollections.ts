/**
 * Primer acceso con la sincronización automática desactivada: al terminar la configuración están TODAS las colecciones
 * (carpetas, clientes, cotizaciones, plantillas, firmas y sellos), no solo propuestas, catálogo y tarifas.
 *
 *  1. Descarga completa antes de abrir la app; las carpetas, antes que las propuestas; `hideFromGeneral` vale desde el principio.
 *  2. Solo descarga: no sube nada local ni activa la sincronización automática.
 *  3. Un fallo se reintenta desde esa colección; lo hecho no se repite en ese espacio.
 *  4. Reingreso con otra cuenta y marcador guardado bajo otra forma de la misma URL.
 *  5. Nada que termine tarde se instala en otro espacio ni sin el cerrojo; lo editado aquí y borrado en el servidor queda
 *     como conflicto recuperable.
 *
 * Store real y transporte sintético.
 */
import assert from 'node:assert/strict';
import { flushSimulationStorePersistence, useSimulationStore as store } from '../store/useSimulationStore';
import { shouldShowAccessGate } from '../features/session/accessGate';
import { featureScope, DEFAULT_FEATURE_SETTINGS } from '../../shared/applicationFeatures';
import { emptyQuotationContent } from '../../shared/quotations';
import { BENCHMARK_PROJECT } from '../engine/referenceCase';
import { hiddenFolderIdSet, isProjectInFolderView } from '../utils/folderVisibility';
import { LOCK_LOST_TEXT, type CriticalBootstrapStep } from '../features/session/accessBootstrap';
import { acquireWebWriterLock, type LockManagerLike } from '../platform/webStorageGuard';
import type { ProjectSimulation } from '../types';

const PINNED = 'https://solarsim.electsun.net';
const VARIANT = 'https://SolarSim.electsun.net';
const stamp = '2026-12-01T12:00:00.000Z';
const accounts = {
  ana: { id: 'u-ana', name: 'Ana', email: 'ana@example.invalid', role: 'ADMIN' as const, organizationId: 'org-uno' },
  eva: { id: 'u-eva', name: 'Eva', email: 'eva@example.invalid', role: 'EDITOR' as const, organizationId: 'org-uno' },
  leo: { id: 'u-leo', name: 'Leo', email: 'leo@example.invalid', role: 'LECTOR' as const, organizationId: 'org-dos' },
};
const scopeOf = (server: string, organizationId = 'org-uno') => featureScope(server, organizationId);
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

// ── Servidor sintético: cada organización con sus colecciones ────────────────────────────────────────────────────────
const meta = { version: 1, createdById: 'u-ana', createdBy: 'Ana', createdAt: stamp, updatedAt: stamp };
const serverData = (org: string) => {
  const project = (id: string, folderId: string) => ({ ...structuredClone(BENCHMARK_PROJECT), id: `${org}-${id}`, organizationId: org, folderId: `${org}-${folderId}`, clientId: `${org}-cliente`, version: 1, updatedAt: stamp }) as unknown as ProjectSimulation;
  return {
    projects: [project('p1', 'visible'), project('p2', 'oculta')],
    folders: [{ ...meta, id: `${org}-visible`, name: 'Visible', visibility: 'public', organizationId: org }, { ...meta, id: `${org}-oculta`, name: 'Oculta', hideFromGeneral: true, visibility: 'public', organizationId: org }],
    clients: [{ ...meta, id: `${org}-cliente`, kind: 'company', name: 'Cliente', organizationId: org }],
    quotations: [{ ...meta, ...emptyQuotationContent('2026-12-01', { projectLabel: 'Obra' }), id: `${org}-cot`, number: 'COT-2026-0001', organizationId: org }],
    templates: [{ ...meta, id: `${org}-plantilla`, name: 'Plantilla', description: '', notes: '', paymentTerms: '', validityDays: null, isDefault: true, design: emptyQuotationContent('2026-12-01').design }],
    signatures: (['signature', 'stamp'] as const).map((kind) => ({ ...meta, id: `${org}-${kind}`, kind, name: kind, role: '', image: 'data:image/png;base64,AAAA', isDefault: true })),
  };
};
const PATHS: Record<string, CriticalBootstrapStep> = {
  '/api/auth/me': 'account', '/api/organization/features': 'policy', '/api/organization/profile': 'company', '/api/folders': 'folders', '/api/clients': 'clients', '/api/sync/pull': 'projects',
  '/api/quotations': 'quotations', '/api/quotation-templates': 'quotationLibrary', '/api/quotation-signatures': 'quotationLibrary', '/api/equipment': 'catalog', '/api/tariffs': 'tariffs',
};
const requests: { method: string; path: string }[] = [];
const failures = new Map<string, () => Response>();
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const { pathname: path, searchParams } = new URL(String(input));
  requests.push({ method: init?.method ?? 'GET', path });
  const failure = failures.get(path);
  if (failure) return failure();
  if (path === '/api/auth/login') {
    const user = Object.values(accounts).find((account) => account.email === JSON.parse(String(init?.body)).email)!;
    return json({ success: true, token: `token-${user.id}`, user });
  }
  const user = Object.values(accounts).find((account) => new Headers(init?.headers).get('Authorization') === `Bearer token-${account.id}`)!;
  const data = serverData(user.organizationId);
  const list = { success: true, deletedIds: [], serverTimestamp: '2026-12-11T10:00:00.000Z' };
  switch (path) {
    case '/api/auth/me': return json({ success: true, user });
    case '/api/organization/features': return json({ organizationId: user.organizationId, version: 1, settings: DEFAULT_FEATURE_SETTINGS });
    case '/api/organization/profile': return json({ success: true, organizationId: user.organizationId, version: 1, profile: { name: 'Empresa' } });
    case '/api/sync/pull': return json({ ...list, projects: data.projects, count: 2 });
    case '/api/folders': return json({ ...list, folders: data.folders });
    case '/api/clients': return json({ ...list, clients: data.clients });
    case '/api/quotations': return json({ ...list, quotations: searchParams.has('since') ? [] : data.quotations }); // incremental: nada nuevo
    case '/api/quotation-templates': return json({ ...list, templates: data.templates });
    case '/api/quotation-signatures': return json({ ...list, signatures: data.signatures });
    case '/api/equipment': return json({ ...list, items: [] });
    case '/api/tariffs': return json({ success: true, matrix: null });
    default: return json({ success: true, prices: {}, keys: {} });
  }
}) as typeof fetch;

// ── Ayudas ───────────────────────────────────────────────────────────────────────────────────────────────────────────
const initial = store.getState();
const reset = () => {
  store.setState(initial, true);
  store.setState({ syncSettings: { serverUrl: PINNED, authToken: null, currentUser: null, autoSyncEnabled: false, lastSyncTimestamp: null }, workspaceScope: 'local', organizationWorkspaces: {}, projects: [], accessBootstrap: null, accessBootstrapRun: null });
  requests.length = 0;
  failures.clear();
};
const signIn = async (who: keyof typeof accounts) => assert.equal((await store.getState().loginUser(accounts[who].email, 'x')).success, true);
const gate = () => shouldShowAccessGate(store.getState().syncSettings, store.getState().accessBootstrap, { qaFixture: false });
const stepsSeen = () => [...new Set(requests.filter((r) => PATHS[r.path]).map((r) => PATHS[r.path]))];
/** Todo lo que no es leer: la descarga de propuestas es un POST de lectura. */
const writes = () => requests.filter((r) => r.method !== 'GET' && !['/api/auth/login', '/api/sync/pull'].includes(r.path));
const settle = () => new Promise((resolve) => setTimeout(resolve, 30));
const ids = (items: readonly { id: string }[]) => items.map((item) => item.id).sort();
function assertEverything(org: string) {
  const s = store.getState();
  assert.deepEqual(ids(s.projects), [`${org}-p1`, `${org}-p2`], 'propuestas');
  assert.deepEqual(ids(s.folders), [`${org}-oculta`, `${org}-visible`], 'carpetas');
  assert.deepEqual(ids(s.clients), [`${org}-cliente`], 'clientes');
  assert.deepEqual(ids(s.quotations), [`${org}-cot`], 'cotizaciones');
  assert.deepEqual(ids(s.quotationLibrary.templates.items), [`${org}-plantilla`], 'plantillas');
  assert.deepEqual(ids(s.quotationLibrary.signatures.items), [`${org}-signature`, `${org}-stamp`], 'firmas y sellos');
  const hidden = hiddenFolderIdSet(s.folders);
  assert.deepEqual(ids(s.projects.filter((p) => isProjectInFolderView(p, hidden))), [`${org}-p1`], 'hideFromGeneral oculta su propuesta de la vista general');
}
const ORDER: CriticalBootstrapStep[] = ['account', 'policy', 'company', 'folders', 'clients', 'projects', 'quotations', 'quotationLibrary', 'catalog', 'tariffs'];

const failed: string[] = [];
async function check(name: string, run: () => Promise<void>) {
  try { reset(); await run(); } catch (error) { failed.push(`✗ ${name}\n    ${(error as Error).message.split('\n').slice(0, 14).join('\n    ')}`); }
}

await check('sin sincronización automática, el primer acceso termina con todas las colecciones', async () => {
  await signIn('ana');
  // Nunca hay una propuesta en memoria sin su carpeta: tampoco mientras dura la configuración.
  let exposed = false;
  const stop = store.subscribe((s) => { exposed ||= s.projects.some((p) => p.folderId && !s.folders.some((f) => f.id === p.folderId)); });
  assert.deepEqual(await store.getState().runAccessBootstrap(), { status: 'done' });
  stop();
  assertEverything('org-uno');
  assert.equal(exposed, false, 'las carpetas llegan antes que las propuestas');
  assert.deepEqual(stepsSeen(), ORDER);
  assert.equal(gate(), false);
  await settle();
  assert.deepEqual(writes(), [], 'solo descarga');
  assert.equal(store.getState().syncSettings.autoSyncEnabled, false, 'la preferencia del usuario no cambia');
  // Llegó al disco y no se repite.
  const saved = JSON.parse(localStorage.getItem('solarsim-pro-storage') ?? '{}').state;
  assert.deepEqual([saved.folders.length, saved.clients.length, saved.quotations.length, saved.quotationLibrary.signatures.items.length], [2, 1, 1, 2]);
  requests.length = 0;
  assert.deepEqual(await store.getState().runAccessBootstrap(), { status: 'done' });
  assert.deepEqual(requests, [], 'hecha una vez, no se repite');
});

for (const [path, step] of [['/api/folders', 'folders'], ['/api/clients', 'clients'], ['/api/quotations', 'quotations'], ['/api/quotation-signatures', 'quotationLibrary']] as const)
  await check(`si falla ${path}, la puerta no abre y reintentar sigue desde ahí`, async () => {
    await signIn('ana');
    failures.set(path, () => json({ success: false, error: 'Caída de prueba.' }, 500));
    const outcome = await store.getState().runAccessBootstrap();
    assert.deepEqual(outcome, { status: 'failed', step, reason: 'error', message: 'Caída de prueba.' });
    assert.equal(gate(), true);
    failures.clear();
    requests.length = 0;
    assert.deepEqual(await store.getState().runAccessBootstrap(), { status: 'done' });
    assert.deepEqual(stepsSeen(), ORDER.slice(ORDER.indexOf(step)), 'lo ya descargado no se repite');
    assertEverything('org-uno');
  });

await check('una API sin cotizaciones ni biblioteca no bloquea el primer acceso', async () => {
  await signIn('ana');
  for (const path of ['/api/quotations', '/api/quotation-templates', '/api/quotation-signatures']) failures.set(path, () => json({ error: 'Not Found' }, 404));
  assert.deepEqual(await store.getState().runAccessBootstrap(), { status: 'done' });
});

/** Trabajo sin enviar de cada colección, como lo deja una fusión de espacios. */
const pendingWork = (server: string) => {
  const scope = scopeOf(server), change = (baseVersion = 0) => ({ revision: 'r', ownerId: 'u-ana', baseVersion });
  const data = serverData('org-uno');
  const local = { ...meta, version: 0, baseVersion: 0 };
  return {
    folders: [{ ...data.folders[0], name: 'Visible, editada aquí', baseVersion: 1 }, { ...local, id: 'f-local', name: 'Mía' }], folderChanges: { 'org-uno-visible': change(1), 'f-local': change() },
    folderDeletionQueue: [{ id: 'org-uno-oculta', baseVersion: 1, ownerId: 'u-ana' }],
    clients: [{ ...local, id: 'c-local', kind: 'company', name: 'Mío' }], clientChanges: { 'c-local': change() }, clientDeletionQueue: [{ id: 'org-uno-cliente', baseVersion: 1, ownerId: 'u-ana' }],
    quotations: [{ ...local, ...emptyQuotationContent('2026-12-01', { projectLabel: 'Mía' }), id: 'q-local', number: null }], quotationChanges: { 'q-local': change() }, quotationDeletionQueue: [{ id: 'org-uno-cot', baseVersion: 1, ownerId: 'u-ana' }],
    quotationLibrary: {
      templates: { items: [], changes: {}, deletions: [{ id: 'org-uno-plantilla', baseVersion: 1, ownerId: 'u-ana' }], cursor: null },
      signatures: { items: [{ ...local, ...data.signatures[0], id: 's-local', isDefault: false }], changes: { 's-local': change() }, deletions: [], cursor: null },
    },
    equipmentCatalog: [{ ...initial.equipmentCatalog[0], id: 'e-local', organizationId: 'org-uno', syncServerUrl: server }], equipmentChanges: { 'e-local': { scope, baseVersion: 0, revision: 'r' } },
    pricePending: { observations: [{ id: 'po-00000000-0000-4000-8000-000000000001', equipmentId: 'e-local', kind: 'generic', priceUSD: 5, source: 'manual', observedAt: stamp, scope, userId: 'u-ana' }], voids: [] },
  };
};
async function assertPendingKept() {
  await settle();
  const s = store.getState();
  assert.deepEqual(writes(), [], 'nada local sube');
  assert.deepEqual(s.folders.map((f) => f.name).sort(), ['Mía', 'Visible, editada aquí'], 'carpetas: lo editado se conserva y lo borrado no reaparece');
  assert.deepEqual([Object.keys(s.folderChanges).length, s.folderDeletionQueue.length], [2, 1]);
  assert.deepEqual([ids(s.clients), Object.keys(s.clientChanges), s.clientDeletionQueue.length], [['c-local'], ['c-local'], 1]);
  assert.deepEqual([ids(s.quotations), Object.keys(s.quotationChanges), s.quotationDeletionQueue.length], [['q-local'], ['q-local'], 1]);
  assert.deepEqual([s.quotationLibrary.templates.items.length, s.quotationLibrary.templates.deletions.length], [0, 1]);
  assert.deepEqual([ids(s.quotationLibrary.signatures.items), Object.keys(s.quotationLibrary.signatures.changes)], [['org-uno-signature', 'org-uno-stamp', 's-local'], ['s-local']]);
  assert.ok(s.equipmentChanges['e-local'] && s.equipmentCatalog.some((e) => e.id === 'e-local'), 'equipo pendiente');
  assert.equal(s.pricePending.observations.length, 1, 'precio pendiente');
}

await check('lo pendiente de este equipo no sube: se conserva en su cola', async () => {
  await signIn('ana');
  store.setState(pendingWork(PINNED) as never);
  assert.deepEqual(await store.getState().runAccessBootstrap(), { status: 'done' });
  await assertPendingKept();
});

await check('una sincronización pedida después sí sube lo pendiente', async () => {
  await signIn('ana');
  store.setState(pendingWork(PINNED) as never);
  await store.getState().runAccessBootstrap();
  await settle();
  await store.getState().syncFoldersWithServer();
  assert.deepEqual(writes().map((r) => `${r.method} ${r.path}`).sort(), ['DELETE /api/folders/org-uno-oculta', 'PUT /api/folders/f-local', 'PUT /api/folders/org-uno-visible']);
});

await check('un equipo con cambios sin enviar que el servidor borró queda en conflicto, pero no deja fuera de la app', async () => {
  await signIn('ana');
  store.setState(pendingWork(PINNED) as never);
  failures.set('/api/equipment', () => json({ success: true, items: [], deletedIds: ['e-local'] }));
  assert.deepEqual(await store.getState().runAccessBootstrap(), { status: 'done' });
  assert.equal(store.getState().equipmentConflicts['e-local']?.reason, 'deleted');
  assert.ok(store.getState().equipmentCatalog.some((e) => e.id === 'e-local'));
});

await check('cotización con el recibo perdido: la sincronización siguiente lo recupera, sin conflicto ni otro envío', async () => {
  await signIn('ana');
  const { version: _v, ...server } = serverData('org-uno').quotations[0];
  // El servidor ya tiene justo este contenido (versión 1); aquí sigue como creación sin confirmar.
  store.setState({ quotations: [{ ...server, number: null, version: 0, baseVersion: 0 }], quotationChanges: { 'org-uno-cot': { revision: 'r', ownerId: 'u-ana', baseVersion: 0 } } } as never);
  assert.deepEqual(await store.getState().runAccessBootstrap(), { status: 'done' });
  assert.ok(store.getState().quotationChanges['org-uno-cot'], 'la descarga sola no decide');
  await store.getState().syncQuotationsWithServer();
  assert.deepEqual([store.getState().quotationChanges, store.getState().quotations[0].number], [{}, 'COT-2026-0001']);
  assert.deepEqual(writes(), []);
});

await check('un fallo de red se cuenta en español', async () => {
  for (const path of ['/api/folders', '/api/clients', '/api/quotations', '/api/quotation-templates']) {
    reset();
    await signIn('ana');
    failures.set(path, () => { throw new TypeError('Failed to fetch'); });
    const outcome = await store.getState().runAccessBootstrap();
    assert.match(outcome.status === 'failed' ? outcome.message : '', /No hay conexión con el servidor/, path);
  }
});

await check('otra pestaña toma el control durante una colección: lo que llega no se aplica', async () => {
  let steal!: () => void;
  const locks: LockManagerLike = { request: (_name, _options, callback) => new Promise((_resolve, reject) => { steal = () => reject(new Error('AbortError')); void callback({}); }) };
  try {
    for (const [path, count] of [['/api/folders', () => store.getState().folders.length], ['/api/clients', () => store.getState().clients.length], ['/api/quotations', () => store.getState().quotations.length], ['/api/quotation-templates', () => store.getState().quotationLibrary.templates.items.length]] as const) {
      await acquireWebWriterLock({ locks: null });
      reset();
      assert.equal(await acquireWebWriterLock({ locks }), 'owner');
      await signIn('ana');
      const before = count();
      failures.set(path, () => { steal(); return json({ success: true, folders: [{ ...meta, id: 'x' }], clients: [{ ...meta, id: 'x' }], quotations: [{ ...meta, id: 'x' }], templates: [{ ...meta, id: 'x' }], deletedIds: [] }); });
      const outcome = await store.getState().runAccessBootstrap();
      assert.deepEqual(outcome, { status: 'failed', step: PATHS[path], reason: 'lock_lost', message: LOCK_LOST_TEXT });
      assert.equal(count(), before, path);
    }
  } finally { await acquireWebWriterLock({ locks: null }); }
});

await check('reingreso: otra cuenta de la misma organización y otra organización', async () => {
  await signIn('ana');
  await store.getState().runAccessBootstrap();
  store.getState().logoutUser();
  // La misma organización ya está configurada en este equipo: sin puerta y con todo.
  await signIn('eva');
  assert.equal(gate(), false);
  await settle();
  assertEverything('org-uno');
  store.getState().logoutUser();
  requests.length = 0;
  await signIn('leo');
  assert.equal(gate(), true, 'otra organización configura su espacio');
  assert.deepEqual(await store.getState().runAccessBootstrap(), { status: 'done' });
  assert.deepEqual(stepsSeen(), ORDER);
  assertEverything('org-dos');
});

async function boot(state: Record<string, unknown>) {
  store.setState(initial, true);
  flushSimulationStorePersistence();
  localStorage.clear();
  localStorage.setItem('solarsim-pro-storage', JSON.stringify({ state: { sidebarTheme: 'light', activeView: 'dashboard', projects: [], ...state }, version: 0 }));
  const g = globalThis as { window?: unknown };
  g.window = { location: { origin: 'file://', pathname: '/index.html' }, electronAPI: { checkForUpdates: async () => ({ success: true }) } };
  try { await store.persist.rehydrate(); } finally { delete g.window; }
}
await check('marcador a medias guardado con otra forma de la URL: sigue donde iba, trae lo que falta y no sube lo fusionado', async () => {
  const session = { serverUrl: VARIANT, autoSyncEnabled: false, lastSyncTimestamp: null, authToken: 'token-u-ana', currentUser: accounts.ana };
  await boot({
    workspaceScope: scopeOf(VARIANT), syncSettings: session, accessBootstrap: { scope: scopeOf(VARIANT), status: 'pending', completedAt: null, completedSteps: ['account', 'policy', 'company'] },
    organizationWorkspaces: { [scopeOf(PINNED)]: pendingWork(PINNED) },
  });
  assert.equal(store.getState().accessBootstrap?.scope, scopeOf(PINNED));
  assert.deepEqual(await store.getState().runAccessBootstrap(), { status: 'done' });
  assert.deepEqual(stepsSeen(), ORDER.slice(3));
  await assertPendingKept();
});
await check('marcador completo guardado con otra forma de la URL: no repite la descarga', async () => {
  const session = { serverUrl: VARIANT, autoSyncEnabled: false, lastSyncTimestamp: null, authToken: 'token-u-ana', currentUser: accounts.ana };
  await boot({ workspaceScope: scopeOf(VARIANT), syncSettings: session, accessBootstrap: { scope: scopeOf(VARIANT), status: 'done', completedAt: stamp, completedSteps: ORDER } });
  assert.equal(gate(), false);
  assert.deepEqual(await store.getState().runAccessBootstrap(), { status: 'done' });
  assert.deepEqual(stepsSeen(), []);
});

// ── Instalaciones tardías ────────────────────────────────────────────────────────────────────────────────────────────
/** Pausa solo el hash de `content`: deja la pasada entre la comprobación de vigencia y la escritura en el store. */
function holdHashOf(content: string) {
  const subtle = crypto.subtle, digest = subtle.digest.bind(subtle);
  let reached!: () => void, release!: () => void;
  const started = new Promise<void>((resolve) => { reached = resolve; });
  const gateOpen = new Promise<void>((resolve) => { release = resolve; });
  Object.defineProperty(subtle, 'digest', { configurable: true, value: async (algorithm: AlgorithmIdentifier, data: BufferSource) => {
    if (new TextDecoder().decode(data) === content) { reached(); await gateOpen; }
    return digest(algorithm, data);
  } });
  return { started, release, restore: () => { delete (subtle as { digest?: unknown }).digest; } };
}
const INLINE = 'data:image/png;base64,iVBORw0KGgo=';

await check('cambiar de organización mientras se calcula el hash de una firma no la instala en la otra', async () => {
  await signIn('ana');
  const [signature] = serverData('org-uno').signatures;
  store.setState((s) => ({ quotationLibrary: { ...s.quotationLibrary, signatures: { ...s.quotationLibrary.signatures, items: [{ ...signature, image: INLINE }] } } }) as never);
  const hash = holdHashOf(INLINE);
  try {
    const running = store.getState().runAccessBootstrap();
    await hash.started;
    store.getState().logoutUser();
    await signIn('leo');
    hash.release();
    assert.deepEqual(await running, { status: 'stale' });
    assert.deepEqual(store.getState().quotationLibrary.signatures, { items: [], changes: {}, deletions: [], cursor: null }, 'el espacio nuevo no recibe nada de org-uno');
    flushSimulationStorePersistence();
    const saved = JSON.parse(localStorage.getItem('solarsim-pro-storage') ?? '{}').state;
    assert.equal(saved.workspaceScope, scopeOf(PINNED, 'org-dos'));
    assert.deepEqual(saved.quotationLibrary.signatures.items, [], 'tampoco en disco');
  } finally { hash.restore(); }
});

await check('perder el cerrojo mientras se calcula el hash de una firma no instala nada', async () => {
  await signIn('ana');
  const [signature] = serverData('org-uno').signatures;
  store.setState((s) => ({ quotationLibrary: { ...s.quotationLibrary, signatures: { ...s.quotationLibrary.signatures, items: [{ ...signature, image: INLINE }] } } }) as never);
  const hash = holdHashOf(INLINE);
  let owner = true;
  try {
    const running = store.getState().syncQuotationLibraryWithServer({ pullOnly: true, stillWriter: () => owner });
    await hash.started;
    owner = false;
    hash.release();
    assert.equal((await running).success, false);
    assert.deepEqual(ids(store.getState().quotationLibrary.signatures.items), ['org-uno-signature']);
  } finally { hash.restore(); }
});

for (const [name, path, count, run] of [
  ['carpetas', '/api/folders', () => store.getState().folders.length, () => store.getState().syncFoldersWithServer({ pullOnly: true })],
  ['clientes', '/api/clients', () => store.getState().clients.length, () => store.getState().syncClientsWithServer({ pullOnly: true })],
  ['cotizaciones', '/api/quotations', () => store.getState().quotations.length, () => store.getState().syncQuotationsWithServer({ pullOnly: true })],
  ['biblioteca', '/api/quotation-templates', () => store.getState().quotationLibrary.templates.items.length, () => store.getState().syncQuotationLibraryWithServer({ pullOnly: true })],
] as const)
  await check(`${name}: si la cuenta pasa a otra organización durante la descarga, lo que llega no se instala`, async () => {
    await signIn('ana');
    let moving: Promise<unknown> | null = null;
    // El servidor movió la cuenta: `/me` cambia el espacio sin cerrar la sesión.
    failures.set('/api/auth/me', () => json({ success: true, user: { ...accounts.ana, organizationId: 'org-dos' } }));
    const real = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const response = await real(input, init);
      if (new URL(String(input)).pathname === path) await (moving ??= store.getState().validateSession());
      return response;
    }) as typeof fetch;
    try {
      assert.equal((await run()).success, false);
    } finally { globalThis.fetch = real; }
    assert.equal(store.getState().workspaceScope, scopeOf(PINNED, 'org-dos'));
    assert.equal(count(), 0);
  });

await check('la cuenta pasa a otra organización durante la sincronización general: la siguiente no queda bloqueada', async () => {
  await signIn('ana');
  await store.getState().runAccessBootstrap();
  const real = globalThis.fetch;
  let hold: 'move' | 'wait' | null = 'move';
  const releases: (() => void)[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const response = await real(input, init);
    if (new URL(String(input)).pathname === '/api/folders' && hold) {
      const mode = hold;
      hold = null;
      if (mode === 'move') await store.getState().validateSession();
      await new Promise<void>((resolve) => { releases.push(resolve); });
    }
    return response;
  }) as typeof fetch;
  const held = async (count: number) => { for (let i = 0; i < 500 && releases.length < count; i++) await new Promise((resolve) => setTimeout(resolve, 2)); assert.equal(releases.length, count); };
  try {
    accounts.ana.organizationId = 'org-dos';
    const generation = store.getState().sessionGeneration;
    const old = store.getState().syncProjectsWithServer();
    await held(1);
    assert.equal(store.getState().workspaceScope, scopeOf(PINNED, 'org-dos'));
    assert.ok(store.getState().sessionGeneration > generation, 'otro espacio es otra generación');
    assert.equal(store.getState().isSyncing, false, 'el indicador de la anterior se suelta en el acto');
    assert.deepEqual(await store.getState().runAccessBootstrap(), { status: 'done' });
    // La nueva está a medias cuando la antigua por fin termina: no puede pisarla.
    hold = 'wait';
    const next = store.getState().syncProjectsWithServer();
    await held(2);
    releases[0]();
    assert.equal((await old).success, false);
    assert.deepEqual([store.getState().isSyncing, store.getState().syncFeedbackMessage], [true, 'Sincronizando…'], 'la antigua no toca el estado de la nueva');
    releases[1]();
    const result = await next;
    assert.deepEqual([result.success, store.getState().isSyncing], [true, false], result.message);
    assertEverything('org-dos');
  } finally { globalThis.fetch = real; accounts.ana.organizationId = 'org-uno'; }
});

await check('`/me` con la misma cuenta y organización no interrumpe la sincronización en curso', async () => {
  await signIn('ana');
  await store.getState().runAccessBootstrap();
  const generation = store.getState().sessionGeneration;
  const real = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (new URL(String(input)).pathname === '/api/folders') await store.getState().validateSession();
    return real(input, init);
  }) as typeof fetch;
  try { assert.equal((await store.getState().syncProjectsWithServer()).success, true); } finally { globalThis.fetch = real; }
  assert.equal(store.getState().sessionGeneration, generation);
});

await check('perder el cerrojo suelta el indicador de la petición cancelada, sin pisar una más reciente', async () => {
  await signIn('ana');
  const policy = () => store.getState().featurePolicyRequest?.status;
  const tariffs = () => store.getState().tariffSyncStatus;
  const stuck: string[] = [];
  for (const [path, fail] of [['ok', false], ['fallo de red', true]] as const) {
    for (const route of ['/api/organization/features', '/api/tariffs']) if (fail) failures.set(route, () => { throw new TypeError('Failed to fetch'); }); else failures.delete(route);
    await store.getState().loadOrganizationFeaturePolicy({ stillWriter: () => false });
    await store.getState().fetchTariffsFromServer({ stillWriter: () => false });
    if (policy() === 'loading') stuck.push(`funciones (${path})`);
    if (tariffs() !== 'idle') stuck.push(`tarifas (${path}): ${tariffs()}`);
    store.setState({ featurePolicyRequest: null, tariffSyncStatus: 'idle', tariffSyncError: null });
  }
  failures.clear();
  assert.deepEqual(stuck, []);
  // Una petición nueva sale mientras la cancelada sigue esperando: su indicador es suyo.
  const real = globalThis.fetch;
  const waiting: (() => void)[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => { const response = await real(input, init); await new Promise<void>((resolve) => { waiting.push(resolve); }); return response; }) as typeof fetch;
  const until = async (count: number) => { for (let i = 0; i < 500 && waiting.length < count; i++) await new Promise((resolve) => setTimeout(resolve, 2)); assert.equal(waiting.length, count); };
  try {
    let owner = true;
    const lost = store.getState().fetchTariffsFromServer({ stillWriter: () => owner });
    await until(1);
    const newer = store.getState().fetchTariffsFromServer();
    await until(2);
    owner = false;
    waiting[0]();
    await lost;
    assert.equal(tariffs(), 'syncing', 'la más reciente sigue en curso');
    waiting[1]();
    await newer;
    assert.equal(tariffs(), 'synced');
    owner = true;
    const lostPolicy = store.getState().loadOrganizationFeaturePolicy({ stillWriter: () => owner });
    await until(3);
    store.setState({ featurePolicyRequest: { scope: scopeOf(PINNED), status: 'saving' } }); // un guardado posterior
    owner = false;
    waiting[2]();
    await lostPolicy;
    assert.equal(policy(), 'saving');
  } finally { globalThis.fetch = real; }
});

await check('sin el cerrojo, los pasos de un solo documento tampoco escriben', async () => {
  await signIn('ana');
  const lost = { stillWriter: () => false };
  const before = store.getState();
  failures.set('/api/auth/me', () => json({ success: true, user: { ...accounts.ana, name: 'Otro nombre' } }));
  failures.set('/api/tariffs', () => json({ success: true, matrix: { ...before.tariffMatrix, resolutionCode: 'DEL-SERVIDOR' } }));
  failures.set('/api/equipment-prices/generic', () => json({ success: true, prices: { e1: { priceUSD: 9, observedAt: stamp, observationId: 'po-00000000-0000-4000-8000-000000000009' } } }));
  const applied: string[] = [];
  await before.validateSession(lost);
  if (store.getState().syncSettings.currentUser?.name !== 'Ana') applied.push('cuenta');
  await before.loadOrganizationFeaturePolicy(lost);
  if (Object.keys(store.getState().organizationFeaturePolicies).length !== Object.keys(before.organizationFeaturePolicies).length) applied.push('funciones');
  await before.syncOrganizationCompanyProfile(lost);
  if (store.getState().companies.some((c) => c.organizationId === 'org-uno')) applied.push('empresa');
  await before.fetchTariffsFromServer(lost);
  if (store.getState().tariffMatrix.resolutionCode === 'DEL-SERVIDOR') applied.push('tarifas');
  const prices = before.genericPrices;
  await before.syncPriceObservations({ pullOnly: true, ...lost });
  if (store.getState().genericPrices !== prices) applied.push('precios');
  assert.deepEqual(applied, []);
});

// ── Editado aquí y borrado en el servidor ────────────────────────────────────────────────────────────────────────────
/** Una carpeta con nombre y descripción sin enviar que el servidor borró, con tres propuestas dentro. */
const deletedFolder = (ownerId = 'u-ana') => {
  const [folder] = serverData('org-uno').folders, [project] = serverData('org-uno').projects;
  const inside = (id: string, syncStatus: string) => ({ ...project, id, syncServerUrl: PINNED, baseVersion: 1, syncStatus });
  return {
    folders: [{ ...folder, name: 'Nombre nuevo', description: 'Descripción nueva', baseVersion: 1 }],
    folderChanges: { 'org-uno-visible': { revision: 'r', ownerId, baseVersion: 1 } },
    activeFolderId: 'org-uno-visible',
    projects: [inside('org-uno-p1', 'synced'), inside('p-pendiente', 'pending')],
  };
};
const folderGone = () => json({ success: true, folders: [], deletedIds: ['org-uno-visible'] });
const folderState = () => { const s = store.getState(); return { folders: s.folders.map((f) => [f.id, f.name, f.description]), changes: s.folderChanges }; };

for (const [name, run] of [
  ['primera configuración', async () => { failures.set('/api/sync/pull', () => json({ success: true, deletedIds: [], projects: serverData('org-uno').projects.slice(0, 1).map((p) => ({ ...p, folderId: undefined, version: 2 })) })); assert.deepEqual(await store.getState().runAccessBootstrap(), { status: 'done' }); }],
  ['sincronización normal', async () => { assert.equal((await store.getState().syncFoldersWithServer()).success, false, 'el conflicto se avisa'); }],
] as const)
  await check(`carpeta editada aquí y borrada en el servidor (${name}): queda en conflicto, no se pierde`, async () => {
    await signIn('ana');
    store.setState(deletedFolder() as never);
    failures.set('/api/folders', folderGone);
    await run();
    assert.deepEqual(folderState().folders, [['org-uno-visible', 'Nombre nuevo', 'Descripción nueva']]);
    assert.equal(folderState().changes['org-uno-visible']?.serverDeleted, true);
    assert.match(store.getState().folderSyncFeedback ?? '', /^1 carpeta/);
    assert.deepEqual(writes(), [], 'el id borrado no se vuelve a publicar');
    // Las propuestas se conservan; solo pierden el enlace muerto, sin tocar su estado ni su versión base.
    const pending = store.getState().projects.find((p) => p.id === 'p-pendiente')!;
    assert.deepEqual([pending.folderId, pending.syncStatus, pending.baseVersion], [undefined, 'pending', 1]);
    assert.ok(store.getState().projects.every((p) => p.folderId !== 'org-uno-visible'));
    // Sigue ahí tras otra pasada y en disco.
    await store.getState().syncFoldersWithServer();
    flushSimulationStorePersistence();
    const saved = JSON.parse(localStorage.getItem('solarsim-pro-storage') ?? '{}').state;
    assert.deepEqual([saved.folders[0].name, saved.folderChanges['org-uno-visible'].serverDeleted], ['Nombre nuevo', true]);
    // «Conservar como carpeta nueva»: otro id, alta pendiente.
    store.getState().resolveFolderConflict('org-uno-visible', 'keep_local');
    const [copy] = store.getState().folders;
    assert.notEqual(copy.id, 'org-uno-visible');
    assert.deepEqual([store.getState().folders.length, copy.name, copy.description, copy.version, copy.baseVersion], [1, 'Nombre nuevo', 'Descripción nueva', undefined, 0]);
    assert.deepEqual(Object.entries(store.getState().folderChanges).map(([id, c]) => [id, c.baseVersion, c.serverDeleted]), [[copy.id, 0, undefined]]);
    assert.equal(store.getState().folderSyncFeedback, null);
  });

await check('carpeta borrada en el servidor: «Descartar mi copia» la quita, y la de otra cuenta se guarda para su dueño', async () => {
  await signIn('ana');
  store.setState(deletedFolder() as never);
  failures.set('/api/folders', folderGone);
  await store.getState().syncFoldersWithServer({ pullOnly: true });
  store.getState().resolveFolderConflict('org-uno-visible', 'accept_server');
  assert.deepEqual([store.getState().folders, store.getState().folderChanges, store.getState().activeFolderId], [[], {}, null]);
  store.setState(deletedFolder('u-eva') as never);
  await store.getState().syncFoldersWithServer({ pullOnly: true });
  assert.equal(store.getState().folderChanges['org-uno-visible']?.serverDeleted, true);
  store.getState().resolveFolderConflict('org-uno-visible', 'accept_server');
  assert.equal(store.getState().folders.length, 1, 'otra cuenta no lo resuelve');
  assert.equal(store.getState().folderSyncFeedback, null, 'ni se le avisa');
});

await check('una carpeta borrada sin cambios locales desaparece y suelta sus propuestas', async () => {
  await signIn('ana');
  store.setState({ ...deletedFolder(), folderChanges: {} } as never);
  failures.set('/api/folders', folderGone);
  assert.equal((await store.getState().syncFoldersWithServer()).success, true);
  assert.deepEqual([store.getState().folders, store.getState().folderChanges], [[], {}]);
  assert.ok(store.getState().projects.every((p) => !p.folderId), 'un enlace a un id borrado lo rechazaría la API');
});

// ── Conflicto de otra cuenta, destinos de movimiento y enlaces residuales ────────────────────────────────────────────
for (const [name, conflict] of [['borrada en el servidor', { serverDeleted: true }], ['cambiada en el servidor', { serverFolder: { ...serverData('org-uno').folders[0], version: 2 } }]] as const)
  await check(`carpeta con un conflicto de otra cuenta (${name}): ni editarla ni eliminarla lo destruye`, async () => {
    await signIn('ana');
    const eva = deletedFolder('u-eva');
    const changes = { 'org-uno-visible': { ...eva.folderChanges['org-uno-visible'], ...conflict } };
    store.setState({ ...eva, folderChanges: changes } as never);
    store.getState().updateFolder('org-uno-visible', { name: 'De Ana' });
    assert.deepEqual([store.getState().folderChanges, store.getState().folders[0].name], [changes, 'Nombre nuevo'], 'editar no cambia de dueño el conflicto');
    assert.match(store.getState().folderSyncFeedback ?? '', /otra cuenta/i, 'se dice por qué no se aplicó');
    store.getState().resolveFolderConflict('org-uno-visible', 'accept_server');
    store.getState().deleteFolder('org-uno-visible');
    assert.deepEqual([store.getState().folderChanges, store.getState().folders.length, store.getState().folderDeletionQueue], [changes, 1, []]);
    assert.ok(store.getState().projects.every((p) => p.folderId === 'org-uno-visible'), 'las propuestas no se tocan');
    // Su dueño sí puede.
    store.getState().setSyncSettings({ currentUser: accounts.eva, authToken: 'token-u-eva' });
    store.getState().deleteFolder('org-uno-visible');
    assert.equal(store.getState().folders.length, 0);
  });

await check('a otra cuenta no se le anuncia como pendiente un conflicto de carpeta que no puede resolver', async () => {
  await signIn('ana');
  const [folder] = serverData('org-uno').folders;
  store.setState({ ...deletedFolder('u-eva'), folderChanges: { 'org-uno-visible': { revision: 'r', ownerId: 'u-eva', baseVersion: 1, serverFolder: { ...folder, version: 2 } } } } as never);
  assert.equal((await store.getState().syncFoldersWithServer()).success, true);
  assert.equal(store.getState().folderSyncFeedback, null);
  assert.ok(store.getState().folderChanges['org-uno-visible']?.serverFolder, 'se guarda para su dueño');
});

await check('una carpeta borrada en el servidor no admite propuestas ni cotizaciones, y al resolver no quedan enlaces a su id', async () => {
  for (const resolution of ['keep_local', 'accept_server'] as const) {
    reset();
    await signIn('ana');
    const { projects, ...rest } = deletedFolder();
    const [quotation] = serverData('org-uno').quotations;
    store.setState({ ...rest, projects: projects.map((p) => ({ ...p, folderId: undefined })), quotations: [{ ...quotation, baseVersion: 1 }], quotationChanges: {} } as never);
    failures.set('/api/folders', folderGone);
    await store.getState().syncFoldersWithServer();
    store.getState().moveProjectToFolder('org-uno-p1', 'org-uno-visible');
    const moved = store.getState().projects.find((p) => p.id === 'org-uno-p1')!;
    assert.deepEqual([moved.folderId, moved.syncStatus], [undefined, 'synced'], 'la propuesta no entra en la carpeta borrada');
    assert.equal(store.getState().moveQuotationToFolder('org-uno-cot', 'org-uno-visible').ok, false, 'ni una cotización');
    assert.equal(store.getState().createQuotationRecord({ folderId: 'org-uno-visible' }).ok, false, 'ni una nueva');
    // Enlaces residuales (guardados por una versión anterior): se sueltan al resolver, sin tocar estado ni versión base.
    const other = { ...quotation, id: 'cot-emitida', status: 'issued', folderId: 'org-uno-visible', baseVersion: 1 };
    store.setState((s) => ({
      projects: s.projects.map((p) => ({ ...p, folderId: 'org-uno-visible' })),
      quotations: [{ ...s.quotations[0], folderId: 'org-uno-visible' }, other], quotationChanges: { 'org-uno-cot': { revision: 'q', ownerId: 'u-ana', baseVersion: 1 } },
    }) as never);
    const before = store.getState().projects.map((p) => [p.id, p.syncStatus, p.baseVersion]);
    store.getState().resolveFolderConflict('org-uno-visible', resolution);
    const s = store.getState();
    assert.ok(s.projects.every((p) => !p.folderId), `${resolution}: ninguna propuesta conserva el id borrado`);
    assert.deepEqual(s.projects.map((p) => [p.id, p.syncStatus, p.baseVersion]), before);
    assert.deepEqual([s.quotations.find((q) => q.id === 'org-uno-cot')?.folderId, s.quotationChanges['org-uno-cot']], [undefined, { revision: 'q', ownerId: 'u-ana', baseVersion: 1 }], 'el borrador pendiente pierde el enlace');
    assert.equal(s.quotations.find((q) => q.id === 'cot-emitida')?.folderId, 'org-uno-visible', 'una emitida no se edita: la API la desenlaza y llega con su descarga');
    assert.deepEqual(Object.keys(s.quotationChanges), ['org-uno-cot'], 'no aparecen cambios nuevos por enviar');
  }
});

await check('carpeta: un conflicto de edición seguido de su borrado pasa a conflicto de borrado y al aceptar no reaparece', async () => {
  await signIn('ana');
  store.setState(deletedFolder() as never);
  const [folder] = serverData('org-uno').folders;
  const real = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => (init?.method === 'PUT' ? json({ folder: { ...folder, version: 2 } }, 409) : real(input, init))) as typeof fetch;
  try { await store.getState().syncFoldersWithServer(); } finally { globalThis.fetch = real; }
  assert.ok(store.getState().folderChanges['org-uno-visible'].serverFolder, 'conflicto CAS');
  failures.set('/api/folders', folderGone);
  await store.getState().syncFoldersWithServer();
  const change = store.getState().folderChanges['org-uno-visible'];
  assert.deepEqual([change.serverDeleted, change.serverFolder, store.getState().folders[0].name], [true, undefined, 'Nombre nuevo']);
  store.getState().resolveFolderConflict('org-uno-visible', 'accept_server');
  assert.deepEqual([store.getState().folders, store.getState().folderChanges], [[], {}]);
});

await check('clientes, cotizaciones, plantillas, firmas y propuestas editados aquí y borrados en el servidor: conflicto recuperable', async () => {
  await signIn('ana');
  const data = serverData('org-uno'), change = { revision: 'r', ownerId: 'u-ana', baseVersion: 1 };
  store.setState({
    clients: [{ ...data.clients[0], name: 'Editado' }], clientChanges: { 'org-uno-cliente': change },
    quotations: [{ ...data.quotations[0], baseVersion: 1, projectLabel: 'Editada' }], quotationChanges: { 'org-uno-cot': change },
    quotationLibrary: {
      templates: { items: [{ ...data.templates[0], name: 'Editada' }], changes: { 'org-uno-plantilla': change }, deletions: [], cursor: null },
      signatures: { items: [{ ...data.signatures[0], name: 'Editada' }], changes: { 'org-uno-signature': change }, deletions: [], cursor: null },
    },
    projects: [{ ...data.projects[0], syncServerUrl: PINNED, baseVersion: 1, syncStatus: 'pending' }],
  } as never);
  const gone = (key: string, id: string) => () => json({ success: true, [key]: [], deletedIds: [id], serverTimestamp: stamp });
  failures.set('/api/clients', gone('clients', 'org-uno-cliente'));
  failures.set('/api/quotations', gone('quotations', 'org-uno-cot'));
  failures.set('/api/quotation-templates', gone('templates', 'org-uno-plantilla'));
  failures.set('/api/quotation-signatures', gone('signatures', 'org-uno-signature'));
  failures.set('/api/sync/pull', gone('projects', 'org-uno-p1'));
  assert.deepEqual(await store.getState().runAccessBootstrap(), { status: 'done' });
  const s = store.getState();
  assert.deepEqual([s.clients[0]?.name, s.clientChanges['org-uno-cliente']?.serverDeleted], ['Editado', true]);
  assert.deepEqual([s.quotations[0]?.projectLabel, s.quotationChanges['org-uno-cot']?.serverDeleted], ['Editada', true]);
  assert.deepEqual([s.quotationLibrary.templates.items[0]?.name, s.quotationLibrary.templates.changes['org-uno-plantilla']?.server], ['Editada', null]);
  assert.deepEqual([s.quotationLibrary.signatures.items[0]?.name, s.quotationLibrary.signatures.changes['org-uno-signature']?.server], ['Editada', null]);
  assert.equal(s.projects[0]?.syncStatus, 'conflict');
  assert.equal(s.projectConflicts[`${scopeOf(PINNED)}|org-uno-p1`]?.reason, 'deleted', 'la propuesta dice que se borró, igual que tras una sincronización');
});

store.setState(initial, true);
localStorage.clear();
if (failed.length) { console.error(`${failed.join('\n')}\n${failed.length} caso(s) fallan.`); process.exit(1); }
console.log('PASS: el primer acceso descarga todas las colecciones sin sincronización automática y sin subir nada.');
process.exit(0);
