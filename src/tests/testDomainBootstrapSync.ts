import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { flushSimulationStorePersistence, useSimulationStore as store, useSimulationStore } from '../store/useSimulationStore';
import { shouldShowAccessGate } from '../features/session/accessGate';
import { featureScope, DEFAULT_FEATURE_SETTINGS } from '../../shared/applicationFeatures';
import { emptyQuotationContent } from '../../shared/quotations';
import { BENCHMARK_PROJECT } from '../engine/referenceCase';
import { hiddenFolderIdSet, isProjectInFolderView } from '../utils/folderVisibility';
import { LOCK_LOST_TEXT, type CriticalBootstrapStep, CRITICAL_BOOTSTRAP_STEPS, DEFERRED_BOOTSTRAP_STEPS, OFFLINE_FIRST_RUN_TEXT, STORAGE_FULL_TEXT, bootstrapForSignIn, migrateAccessBootstrap, runAccessBootstrap, runDeferredBootstrap, type BootstrapDeps, type BootstrapEvent } from '../features/session/accessBootstrap';
import { acquireWebWriterLock, type LockManagerLike, getWriterLockStatus } from '../platform/webStorageGuard';
import { ProjectSimulation, type SystemSpecs as EquipmentSpecs, CompanyProfile, ProjectSnapshot } from '../types';
import { registerPersistFlush } from '../store/persistence/persistFlush';
import { REQUEST_CANCELLED_TEXT, SyncService, fetchWithIdleTimeout, type SyncPushOutcome, clearDocumentAssetCache, EquipmentPushOutcome } from '../services/syncService';
import { AccountService } from '../services/accountService';
import { resetClientOutdated } from '../services/clientVersionGate';
import { QuotationSyncService } from '../services/quotationSyncService';
import { QuotationLibrarySyncService } from '../services/quotationLibrarySyncService';
import type { LibraryKind } from '../types/quotationLibrary';
import { CompanyService } from '../services/companyService';
import { ClientSyncService } from '../services/clientSyncService';
import { DEFAULT_EQUIPMENT_CATALOG } from '../data/defaultEquipmentCatalog';
import { reconcilePulledProjects } from '../store/sync/projectReconciliation';
import { createDeferredJSONStorage } from '../store/persistence/deferredStorage';
import { serializeSimulationStore } from '../store/persistence/serializeSimulationStore';
import { createProjectDeletion } from '../store/sync/projectDeletion';
import { editEquipment, equipmentTotals, readEquipment } from '../../shared/equipment';
import { ASSET_REFS_QUERY, assetRef, isAssetRef, mapDocumentAssetFields, replaceAssetRefs } from '../../shared/documentAssets';
import { ShareProposalService, SharedProposalRecord, DEFAULT_WORKER_URL } from '../services/shareProposalService';
import type { SolarEquipmentItem } from '../types/equipment';
import { section, finish, resetEachSection, restoreEachSection } from './support/testKitA';

resetEachSection(useSimulationStore);
restoreEachSection(SyncService, AccountService, QuotationSyncService, QuotationLibrarySyncService, CompanyService, ClientSyncService, ShareProposalService);

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

await section('BootstrapCollections', async () => {
  const PINNED = 'https://solarsim.electsun.net';
  const VARIANT = 'https://SolarSim.electsun.net';
  const stamp = '2026-12-01T12:00:00.000Z';
  const accounts = {
    ana: { id: 'u-ana', name: 'Ana', email: 'ana@example.invalid', role: 'ADMIN' as const, organizationId: 'org-uno' },
    eva: { id: 'u-eva', name: 'Eva', email: 'eva@example.invalid', role: 'EDITOR' as const, organizationId: 'org-uno' },
    leo: { id: 'u-leo', name: 'Leo', email: 'leo@example.invalid', role: 'LECTOR' as const, organizationId: 'org-dos' },
  };
  const scopeOf = (server: string, organizationId = 'org-uno') => featureScope(server, organizationId);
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
  let inFlight = 0;
  const server = async (input: RequestInfo | URL, init?: RequestInit) => {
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
  };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    inFlight++;
    try { return await server(input, init); } finally { inFlight--; }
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
  /** Hasta que la sesión deja de pedir: nada en vuelo y ninguna petición nueva en una ventana de 30 ms (bajo carga, 30 ms fijos no bastaban). */
  const settle = async () => {
    for (let seen = -1; seen !== requests.length || inFlight;) { seen = requests.length; await new Promise((resolve) => setTimeout(resolve, 30)); }
  };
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
    await settle();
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
      folderChanges: { 'org-uno-visible': { revision: 'r', ownerId, baseVersion: 1 } }, activeFolderId: 'org-uno-visible',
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
  if (failed.length) throw new Error(`${failed.join('\n')}\n${failed.length} caso(s) fallan.`);
});

await section('BootstrapPull', async () => {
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
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const seen: string[] = [];
  const requests: Array<{ method: string; path: string; signal?: AbortSignal | null }> = [];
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
    const account = tokenAccount(init);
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
      syncSettings: { serverUrl, authToken: null, currentUser: null, autoSyncEnabled: false, lastSyncTimestamp: null }, workspaceScope: 'local', organizationWorkspaces: {},
      projects: [localProject], activeProjectId: localProject.id, accessBootstrap: null, accessBootstrapRun: null,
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
      if (navigatorDescriptor) Object.defineProperty(globalThis, 'navigator', navigatorDescriptor); else delete (globalThis as { navigator?: unknown }).navigator;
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
    // Entrar en otra organización (el servidor movió la cuenta) reinicia el marcador al espacio nuevo: la puerta vuelve y descarga ese espacio.
    reset();
    await signIn('ana');
    assert.deepEqual(await store.getState().runAccessBootstrap(), { status: 'done' });
    assert.equal(shouldShowAccessGate(store.getState().syncSettings, store.getState().accessBootstrap, { qaFixture: false }), false);
    seen.length = 0;
    store.getState().logoutUser();
    accounts.ana.organizationId = 'org-cambio';
    await signIn('ana');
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
  } finally {
    registerPersistFlush(flushSimulationStorePersistence);
    store.setState(initial, true);
  }
});

await section('IdleQuotationSyncPersistence', async () => {
  // El latido de sincronización corre cada 15 s y cada escritura persistida serializa todo el espacio de trabajo en el
  // hilo principal (JSON.stringify + localStorage.setItem: decenas de ms con unos MB). La API devuelve en cada listado
  // un serverTimestamp nuevo aunque no haya cambios: si cotizaciones, plantillas o firmas guardan ese cursor (o
  // rehacen sus colecciones) en un listado vacío, cada latido reescribe todo y la app se traba cada 15 s.
  const user = { id: 'qa-editor', name: 'QA', email: 'qa@example.invalid', role: 'EDITOR' as const, organizationId: 'qa-org' };
  const serverUrl = 'https://idle-quotations.example.invalid';
  const scope = featureScope(serverUrl, user.organizationId);
  let clock = Date.parse('2026-12-01T00:00:00.000Z');
  const tick = () => new Date((clock += 15_000)).toISOString().replace('Z', '000Z');
  const json = (value: unknown, status = 200) => Response.json(value, { status });
  const quotation = (version: number, attention = '') => ({
    ...emptyQuotationContent('2026-12-01', { exchangeRate: 60, client: { name: 'Cliente sintético', attention, taxId: '', phone: '', email: '', address: '' } }),
    id: 'qa-quotation', number: 'COT-2026-0001', organizationId: user.organizationId, version, baseVersion: version,
    createdById: user.id, createdBy: user.name, createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z',
  });
  let quotationsListed: { quotations: unknown[]; deletedIds: string[] } = { quotations: [quotation(1)], deletedIds: [] };
  let libraryListed: Record<LibraryKind, { items: unknown[]; deletedIds: string[] }> = { templates: { items: [], deletedIds: [] }, signatures: { items: [], deletedIds: [] } };
  const sinceSeen: string[] = [];
  const librarySeen: Record<LibraryKind, string[]> = { templates: [], signatures: [] };
  QuotationSyncService.setTransportFactory(() => async (path, init = {}) => {
    assert.equal(init.method ?? 'GET', 'GET', 'Sin cambios locales no hay escrituras');
    sinceSeen.push(path);
    return json({ success: true, ...quotationsListed, serverTimestamp: tick(), localOnlyFieldsStored: [] });
  });
  QuotationLibrarySyncService.setTransportFactory(() => async (kind, path, init = {}) => {
    assert.equal(init.method ?? 'GET', 'GET');
    librarySeen[kind].push(path);
    return json({ success: true, [kind]: libraryListed[kind].items, deletedIds: libraryListed[kind].deletedIds, serverTimestamp: tick() });
  });
  const stringify = JSON.stringify;
  let persisted = 0;
  JSON.stringify = ((...args: Parameters<typeof JSON.stringify>) => {
    const value = args[0] as { state?: unknown; version?: unknown } | null;
    if (value && typeof value === 'object' && 'state' in value && 'version' in value) persisted++;
    return stringify(...args);
  }) as typeof JSON.stringify;
  async function cycle() {
    persisted = 0;
    const api = store.getState();
    assert.equal((await api.syncQuotationsWithServer()).success, true);
    assert.equal((await store.getState().syncQuotationLibraryWithServer()).success, true);
    flushSimulationStorePersistence();
    return persisted;
  }
  async function run() {
    store.setState({
      syncSettings: { serverUrl, currentUser: user, authToken: 'synthetic', autoSyncEnabled: false, lastSyncTimestamp: null }, workspaceScope: scope, organizationWorkspaces: {},
      quotations: [], quotationChanges: {}, quotationDeletionQueue: [], quotationSyncCursor: null,
    });
    // Primer ciclo: descarga completa con una cotización.
    await cycle();
    const primed = store.getState();
    assert.equal(primed.quotations.length, 1);
    assert.equal(primed.quotationSyncCursor?.scope, scope);
    assert.ok(primed.quotationLibrary.templates.cursor && primed.quotationLibrary.signatures.cursor, 'La biblioteca fija sus cursores');
    // Ciclos inactivos: listados vacíos con serverTimestamp nuevo. Cero escrituras; todo conserva su identidad.
    quotationsListed = { quotations: [], deletedIds: [] };
    for (let i = 0; i < 3; i++) {
      assert.equal(await cycle(), 0, `Un latido sin cambios de cotizaciones, plantillas ni firmas no persiste (ciclo ${i + 1})`);
      assert.equal(store.getState().quotationSyncCursor, primed.quotationSyncCursor, 'El cursor de cotizaciones conserva su identidad');
      assert.equal(store.getState().quotations, primed.quotations, 'Las cotizaciones conservan su arreglo');
      assert.equal(store.getState().quotationChanges, primed.quotationChanges);
      assert.equal(store.getState().quotationLibrary, primed.quotationLibrary, 'La biblioteca conserva su identidad');
    }
    assert.ok(sinceSeen.at(-1)!.includes(encodeURIComponent(primed.quotationSyncCursor!.serverTimestamp)), 'La descarga sigue siendo incremental desde el cursor guardado');
    for (const kind of ['templates', 'signatures'] as const)
      assert.ok(librarySeen[kind].at(-1)!.includes(encodeURIComponent(primed.quotationLibrary[kind].cursor!.serverTimestamp)), `La descarga de ${kind} sigue siendo incremental desde su cursor`);
    // Un cambio real del servidor avanza el cursor con una sola escritura.
    quotationsListed = { quotations: [quotation(2, 'Gerencia')], deletedIds: [] };
    assert.equal(await cycle(), 1, 'Un cambio de cotización persiste exactamente una vez');
    const advanced = store.getState();
    assert.equal(advanced.quotations[0].client.attention, 'Gerencia');
    assert.notEqual(advanced.quotationSyncCursor, primed.quotationSyncCursor, 'El cursor avanza con la descarga que describe');
    assert.equal(advanced.quotationLibrary, primed.quotationLibrary, 'La biblioteca sin cambios no se toca');
    // Una lápida sola también es un cambio: se aplica y el cursor avanza.
    quotationsListed = { quotations: [], deletedIds: ['qa-quotation'] };
    await cycle();
    assert.equal(store.getState().quotations.length, 0);
    assert.notEqual(store.getState().quotationSyncCursor, advanced.quotationSyncCursor);
    quotationsListed = { quotations: [], deletedIds: [] };
    libraryListed = { templates: { items: [], deletedIds: ['qa-template-gone'] }, signatures: { items: [], deletedIds: [] } };
    const beforeTombstone = store.getState().quotationLibrary;
    await cycle();
    assert.notEqual(store.getState().quotationLibrary.templates.cursor, beforeTombstone.templates.cursor, 'Una lápida de plantilla avanza su cursor');
    assert.equal(store.getState().quotationLibrary.signatures, beforeTombstone.signatures, 'Las firmas sin cambios conservan su identidad');
  }
  try {
    await run();
  } finally {
    JSON.stringify = stringify;
    QuotationSyncService.setTransportFactory(null);
    QuotationLibrarySyncService.setTransportFactory(null);
  }
});

await section('IdleSyncPersistence', async () => {
  // El latido de sincronización corre cada 15 s y cada escritura persistida serializa todo el espacio en el hilo
  // principal. Un ciclo sin cambios no debe persistir nada; uno que solo avanza el cursor, una sola vez, aunque el
  // perfil de empresa y el catálogo tarden más que la ventana de 400 ms de la persistencia diferida.
  const user = { id: 'qa-editor', name: 'QA', email: 'qa@example.invalid', role: 'EDITOR' as const, organizationId: 'qa-org' };
  const serverUrl = 'https://idle-persist.example.invalid';
  const scope = featureScope(serverUrl, user.organizationId);
  const synced = { ...structuredClone(BENCHMARK_PROJECT), id: 'qa-document', organizationId: user.organizationId, syncServerUrl: serverUrl, version: 4, baseVersion: 4, syncStatus: 'synced' as const };
  const serverCopy = structuredClone({ ...synced, syncStatus: undefined, baseVersion: undefined, syncServerUrl: undefined });
  const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
  const original = { fetch: globalThis.fetch, fetchGenericPrices: SyncService.fetchGenericPrices, pullProjects: SyncService.pullProjects, pushProjects: SyncService.pushProjects, pullEquipment: SyncService.pullEquipment, profile: CompanyService.profile, listClients: ClientSyncService.list };
  const stringify = JSON.stringify;
  let persisted = 0;
  JSON.stringify = ((...args: Parameters<typeof JSON.stringify>) => {
    const value = args[0] as { state?: unknown; version?: unknown } | null;
    if (value && typeof value === 'object' && 'state' in value && 'version' in value) persisted++;
    return stringify(...args);
  }) as typeof JSON.stringify;
  async function run() {
    const equipment = { ...structuredClone(DEFAULT_EQUIPMENT_CATALOG[0]), organizationId: user.organizationId, syncServerUrl: serverUrl, version: 2, baseVersion: 2 };
    const folder = { id: 'qa-folder', name: 'QA', organizationId: user.organizationId, version: 3, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' };
    globalThis.fetch = async url => {
      if (String(url).startsWith(`${serverUrl}/api/folders`)) return Response.json({ success: true, folders: [structuredClone(folder)], deletedIds: [] });
      throw new Error(`Unexpected request ${url}`);
    };
    ClientSyncService.list = async () => ({ clients: [], deletedIds: [] });
    let clock = Date.parse('2026-11-20T00:00:00.000Z');
    let pullReturns: 'changes' | 'nothing' | 'fail' = 'changes';
    const pulls: (string | null | undefined)[] = [];
    SyncService.pullProjects = async (_url, _token, since) => {
      pulls.push(since);
      if (pullReturns === 'fail') return { success: false, error: 'Sin conexión' };
      clock += 15_000;
      // Como la API: serverTimestamp es la hora del servidor y avanza en cada descarga.
      return { success: true, projects: pullReturns === 'changes' ? [structuredClone(serverCopy)] : [], deletedIds: [], serverTimestamp: new Date(clock).toISOString(), count: 0 };
    };
    SyncService.pushProjects = async () => { throw new Error('Nothing is pending'); };
    // Precio genérico (ADR 0006): la API devuelve el mapa entero en cada latido; un mapa nuevo con el mismo contenido
    // no debe contar como cambio.
    SyncService.fetchGenericPrices = async () => ({ status: 'ok', prices: { [equipment.id]: { priceUSD: 120, observedAt: '2026-11-01T00:00:00.000Z', observationId: 'obs-qa-generic' } } });
    SyncService.pullEquipment = async () => { await sleep(450); return { success: true, items: [structuredClone({ ...equipment, syncServerUrl: undefined, baseVersion: undefined })], deletedIds: [] }; };
    CompanyService.profile = async () => { await sleep(450); return { success: true, organizationId: user.organizationId, version: 7, profile: { name: 'Shared QA' } }; };
    useSimulationStore.setState({
      syncSettings: { serverUrl, currentUser: user, authToken: 'synthetic', autoSyncEnabled: false, lastSyncTimestamp: null },
      workspaceScope: scope, organizationWorkspaces: {}, projectSyncCursor: null,
      projects: [synced], equipmentCatalog: [equipment], equipmentChanges: {}, equipmentDeletionQueue: [], equipmentConflicts: {}, deletedEquipmentIds: [],
      folders: [], folderChanges: {}, folderDeletionQueue: [], clients: [], clientChanges: {}, clientDeletionQueue: [], projectDeletionQueue: [], projectConflicts: {}, isSyncing: false,
    });
    const sync = () => useSimulationStore.getState().syncProjectsWithServer(true);
    // Primer ciclo: descarga completa, fija cursor y catálogo/perfil de la organización.
    assert.equal((await sync()).success, true);
    await sleep(450);
    flushSimulationStorePersistence();
    const primed = useSimulationStore.getState();
    assert.equal(primed.projectSyncCursor?.scope, scope);
    // Ciclo inactivo: el servidor no tiene cambios. Cero serializaciones; ajustes y cursor conservan su identidad.
    pullReturns = 'nothing';
    persisted = 0;
    assert.equal((await sync()).success, true);
    await sleep(450);
    flushSimulationStorePersistence();
    assert.equal(persisted, 0, 'Un ciclo sin cambios no persiste nada');
    assert.equal(useSimulationStore.getState().syncSettings, primed.syncSettings, 'syncSettings conserva su identidad');
    assert.equal(useSimulationStore.getState().projectSyncCursor, primed.projectSyncCursor, 'El cursor conserva su identidad');
    assert.equal(useSimulationStore.getState().genericPrices, primed.genericPrices, 'El mapa de precios genéricos conserva su identidad');
    assert.equal(primed.genericPrices[equipment.id]?.priceUSD, 120, 'El mapa se descargó en el primer ciclo');
    assert.equal(pulls.at(-1), primed.projectSyncCursor!.serverTimestamp, 'La descarga fue incremental desde el cursor');
    // El servidor reenvía un documento (p. ej. eco de un envío propio): el cursor avanza con una sola escritura.
    pullReturns = 'changes';
    persisted = 0;
    assert.equal((await sync()).success, true);
    await sleep(450);
    flushSimulationStorePersistence();
    assert.ok(persisted <= 1, `Un ciclo que solo avanza el cursor persiste una vez como mucho (fueron ${persisted})`);
    const advanced = useSimulationStore.getState().projectSyncCursor;
    assert.equal(advanced?.serverTimestamp, new Date(clock).toISOString(), 'El cursor avanza al serverTimestamp de la descarga');
    assert.equal(useSimulationStore.getState().syncSettings.lastSyncTimestamp, advanced?.serverTimestamp);
    assert.equal(useSimulationStore.getState().projects, primed.projects, 'Un documento idéntico conserva el arreglo');
    // Una descarga fallida no mueve el cursor ni reescribe los ajustes.
    pullReturns = 'fail';
    const beforeFailure = useSimulationStore.getState();
    await sync();
    assert.equal(useSimulationStore.getState().projectSyncCursor, beforeFailure.projectSyncCursor);
    assert.equal(useSimulationStore.getState().syncSettings, beforeFailure.syncSettings);
    // Si la sincronización falla después de aplicar la descarga (p. ej. el catálogo), el cursor igual avanza con la
    // caché que describe: un fallo persistente no puede hacer crecer cada descarga incremental.
    pullReturns = 'changes';
    SyncService.pullEquipment = async () => ({ success: false, error: 'Catálogo caído' } as any);
    const failed = await sync();
    assert.equal(failed.success, false);
    assert.equal(useSimulationStore.getState().projectSyncCursor?.serverTimestamp, new Date(clock).toISOString(), 'El cursor acompaña a la caché aplicada');
    assert.equal(useSimulationStore.getState().isSyncing, false);
  }
  try {
    await run();
  } finally {
    JSON.stringify = stringify;
    globalThis.fetch = original.fetch;
    SyncService.fetchGenericPrices = original.fetchGenericPrices;
    SyncService.pullProjects = original.pullProjects;
    SyncService.pushProjects = original.pushProjects;
    SyncService.pullEquipment = original.pullEquipment;
    CompanyService.profile = original.profile;
    ClientSyncService.list = original.listClients;
  }
});

await section('IdleSyncStability', async () => {
  // The background sync runs every 15 s; an unchanged server must not invalidate every view.
  const user = { id: 'qa-editor', name: 'QA', email: 'qa@example.invalid', role: 'EDITOR' as const, organizationId: 'qa-org' };
  const serverUrl = 'https://qa.example.invalid';
  const synced = { ...structuredClone(BENCHMARK_PROJECT), id: 'qa-document', organizationId: user.organizationId, syncServerUrl: serverUrl, version: 4, baseVersion: 4, syncStatus: 'synced' as const };
  const serverCopy = structuredClone({ ...synced, syncStatus: undefined, baseVersion: undefined, syncServerUrl: undefined });
  const local = [synced];
  assert.equal(reconcilePulledProjects(local, [serverCopy], [], new Set(), serverUrl, user.organizationId), local, 'An identical pull keeps the projects array');
  const edited = { ...serverCopy, version: 5, client: { ...serverCopy.client, name: 'Remote edit' } };
  const changed = reconcilePulledProjects(local, [edited], [], new Set(), serverUrl, user.organizationId);
  assert.notEqual(changed, local);
  assert.equal(changed[0].client.name, 'Remote edit', 'A real server change still replaces the document');
  assert.equal(changed[0].baseVersion, 5);
  // Persisting serializes the whole workspace: writes are coalesced and skipped when nothing durable changed.
  const writes: string[] = [];
  const backing = new Map<string, string>();
  const storage = createDeferredJSONStorage<{ projects: unknown[]; theme: string }>(() => ({
    getItem: key => backing.get(key) ?? null,
    setItem: (key, value) => { writes.push(value); backing.set(key, value); },
    removeItem: key => { backing.delete(key); },
  }), 20);
  const projects: unknown[] = [];
  storage.setItem('qa', { state: { projects, theme: 'light' }, version: 0 });
  storage.setItem('qa', { state: { projects, theme: 'dark' }, version: 0 });
  assert.equal(writes.length, 0, 'set() never serializes synchronously');
  assert.equal((storage.getItem('qa') as any).state.theme, 'dark', 'Reads see the pending value');
  storage.flush();
  assert.equal(writes.length, 1);
  assert.equal(JSON.parse(writes[0]).state.theme, 'dark');
  storage.setItem('qa', { state: { projects, theme: 'dark' }, version: 0 });
  storage.flush();
  assert.equal(writes.length, 1, 'Identical references are not serialized again');
  storage.setItem('qa', { state: { projects: [1], theme: 'dark' }, version: 0 });
  await new Promise(resolve => setTimeout(resolve, 40));
  assert.equal(writes.length, 2, 'Pending writes flush on their own after the delay');
  // End to end: two background syncs against an unchanged server keep every reference.
  const initial = useSimulationStore.getState();
  const original = { fetch: globalThis.fetch, pullProjects: SyncService.pullProjects, pushProjects: SyncService.pushProjects, pullEquipment: SyncService.pullEquipment, profile: CompanyService.profile, listClients: ClientSyncService.list };
  try {
    const equipment = { ...structuredClone(DEFAULT_EQUIPMENT_CATALOG[0]), organizationId: user.organizationId, syncServerUrl: serverUrl, version: 2, baseVersion: 2 };
    const folder = { id: 'qa-folder', name: 'QA', organizationId: user.organizationId, version: 3, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' };
    globalThis.fetch = async url => {
      if (String(url).startsWith(`${serverUrl}/api/folders`)) return Response.json({ success: true, folders: [structuredClone(folder)], deletedIds: [] });
      throw new Error(`Unexpected request ${url}`);
    };
    const client = { id: 'qa-client', name: 'Cliente QA', organizationId: user.organizationId, version: 1, createdAt: '2026-01-01T00:00:00.000Z' };
    ClientSyncService.list = async () => ({ clients: [structuredClone(client)] as any, deletedIds: [] });
    SyncService.pullProjects = async () => ({ success: true, projects: [structuredClone(serverCopy)], deletedIds: [], serverTimestamp: '2026-10-22T00:00:00.000Z', count: 1 });
    SyncService.pushProjects = async () => { throw new Error('Nothing is pending'); };
    SyncService.pullEquipment = async () => ({ success: true, items: [structuredClone({ ...equipment, syncServerUrl: undefined, baseVersion: undefined })], deletedIds: [] });
    CompanyService.profile = async () => ({ success: true, organizationId: user.organizationId, version: 7, profile: { name: 'Shared QA' } });
    useSimulationStore.setState({
      syncSettings: { serverUrl, currentUser: user, authToken: 'synthetic', autoSyncEnabled: false, lastSyncTimestamp: null },
      projects: [synced], equipmentCatalog: [equipment], equipmentChanges: {}, equipmentDeletionQueue: [], equipmentConflicts: {}, deletedEquipmentIds: [],
      folders: [], folderChanges: {}, folderDeletionQueue: [], clients: [], clientChanges: {}, clientDeletionQueue: [], projectDeletionQueue: [], projectConflicts: {}, isSyncing: false,
    });
    assert.equal((await initial.syncProjectsWithServer(true)).success, true);
    const first = useSimulationStore.getState();
    assert.equal((await initial.syncProjectsWithServer(true)).success, true);
    const second = useSimulationStore.getState();
    for (const key of ['projects', 'equipmentCatalog', 'equipmentConflicts', 'deletedEquipmentIds', 'folders', 'folderChanges', 'clients', 'clientChanges', 'companies', 'projectConflicts'] as const) {
      assert.equal(second[key], first[key], `An unchanged sync keeps ${key}`);
    }
    const persisted = useSimulationStore.persist.getOptions();
    flushSimulationStorePersistence();
    let serialized = 0;
    const stringify = JSON.stringify;
    JSON.stringify = ((...args: Parameters<typeof JSON.stringify>) => { serialized++; return stringify(...args); }) as typeof JSON.stringify;
    try {
      useSimulationStore.setState({ sidebarTheme: first.sidebarTheme === 'dark' ? 'light' : 'dark' });
      useSimulationStore.setState({ isSyncing: true });
      useSimulationStore.setState({ isSyncing: false });
      assert.equal(serialized, 0, 'The store does not serialize inside set()');
      flushSimulationStorePersistence();
      assert.equal(serialized, 1, 'Coalesced sets are serialized once');
    } finally {
      JSON.stringify = stringify;
    }
    assert.equal((persisted.storage!.getItem(persisted.name!) as any).state.sidebarTheme, useSimulationStore.getState().sidebarTheme);
  } finally {
    globalThis.fetch = original.fetch;
    SyncService.pullProjects = original.pullProjects;
    SyncService.pushProjects = original.pushProjects;
    SyncService.pullEquipment = original.pullEquipment;
    CompanyService.profile = original.profile;
    ClientSyncService.list = original.listClients;
    useSimulationStore.setState(initial, true);
  }
  // Subscribing to the whole store re-renders a component on every set(), including sync bookkeeping.
  const unscoped: string[] = [];
  // Getters are stable functions: selecting one alone never re-renders when the data it reads changes.
  const getterDependencies: Record<string, string[]> = {
    getActiveProject: ['projects', 'activeProjectId'], getFinancialSummary: ['projects', 'activeProjectId', 'energyMode'], getActiveCompany: ['companies', 'activeCompanyId'],
  };
  const staleGetters: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const file = path.join(dir, name);
      if (statSync(file).isDirectory()) { if (file !== path.join('src', 'tests')) walk(file); continue; }
      if (!/\.(ts|tsx)$/.test(name)) continue;
      const source = readFileSync(file, 'utf8');
      if (/useSimulationStore\(\s*\)/.test(source)) unscoped.push(file);
      for (const selector of source.match(/useShallow\(\(s\) => \(\{.*?\}\)\)/g) ?? []) {
        for (const [getter, dependencies] of Object.entries(getterDependencies)) {
          if (!selector.includes(`${getter}: s.${getter}`)) continue;
          const missing = dependencies.filter(key => !selector.includes(`${key}: `));
          if (missing.length) staleGetters.push(`${file}: ${getter} without ${missing.join(', ')}`);
        }
      }
    }
  };
  walk('src');
  assert.deepEqual(staleGetters, [], `Select the state a getter reads:\n${staleGetters.join('\n')}`);
  assert.deepEqual(unscoped, [], `Components must select the slices they render:\n${unscoped.join('\n')}`);
});

await section('IncrementalProjectSync', async () => {
  // Sincronización de propuestas en enlaces lentos (incidente del 2026-11-20): pull incremental con cursor por
  // sesión, envío aunque la descarga falle y tiempo de espera por inactividad en la descarga.
  const serverUrl = 'https://incremental-sync.invalid';
  const user = { id: 'inc-user', name: 'QA', email: 'qa@example.invalid', role: 'EDITOR' as const, organizationId: 'inc-org' };
  const otherOrg = { ...user, organizationId: 'inc-org-2' };
  const scope = featureScope(serverUrl, user.organizationId);
  const project = (id: string, overrides: Partial<ProjectSimulation> = {}): ProjectSimulation => ({
    ...structuredClone(BENCHMARK_PROJECT), id, organizationId: user.organizationId, syncServerUrl: serverUrl, version: 3, baseVersion: 3, syncStatus: 'synced', ...overrides,
  });
  const originals = { pull: SyncService.pullProjects, push: SyncService.pushProjects, remove: SyncService.deleteProject, get: SyncService.getProject };
  /** Servidor sintético que respeta el contrato de `/api/sync/pull`: cambios desde el cursor y lápidas completas. */
  function server(initial: ProjectSimulation[]) {
    let clock = 1000;
    const tick = () => new Date(Date.UTC(2026, 10, 20, 0, 0, clock++)).toISOString();
    const rows = new Map(initial.map((p) => [p.id, { project: structuredClone(p), updatedAt: tick() }]));
    const tombstones = new Set<string>();
    const pulls: Array<string | null | undefined> = [];
    const gets: string[] = [];
    const pushes: ProjectSimulation[][] = [];
    let pullFailure: string | null = null;
    SyncService.pullProjects = async (_url, _token, since) => {
      pulls.push(since);
      if (pullFailure) return { success: false, error: pullFailure };
      const cursor = tick();
      const projects = [...rows.values()].filter((row) => !since || row.updatedAt >= since).map((row) => structuredClone(row.project));
      return { success: true, projects, deletedIds: [...tombstones], serverTimestamp: cursor, count: projects.length };
    };
    SyncService.getProject = async (_url, _token, id) => {
      gets.push(id);
      const row = rows.get(id);
      return row ? { success: true, project: structuredClone(row.project) } : { success: false, notFound: true, error: 'Proyecto no encontrado' };
    };
    SyncService.pushProjects = async (_url, _token, items) => {
      pushes.push(structuredClone(items));
      const results: SyncPushOutcome[] = items.map((item) => {
        const prior = rows.get(item.id)?.project;
        if (tombstones.has(item.id)) return { id: item.id, originalId: item.id, status: 'conflict', reason: 'deleted', serverVersion: 0 };
        if (prior ? prior.version !== item.baseVersion : (item.baseVersion ?? 0) !== 0) return { id: item.id, originalId: item.id, status: 'conflict', reason: 'version_conflict', serverVersion: prior?.version ?? 0, serverProject: prior && structuredClone(prior) };
        const version = (prior?.version ?? 0) + 1;
        const saved: ProjectSimulation = { ...structuredClone(item), version, baseVersion: version, syncStatus: 'synced' };
        rows.set(item.id, { project: saved, updatedAt: tick() });
        return { id: item.id, originalId: item.id, status: prior ? 'updated' : 'created', version, project: structuredClone(saved) };
      });
      return { success: true, results };
    };
    SyncService.deleteProject = async (_url, _token, id, permanent, baseVersion) => {
      const prior = rows.get(id)?.project;
      if (!prior || !permanent || !prior.isDeleted || prior.version !== baseVersion) return false;
      rows.delete(id);
      tombstones.add(id);
      return true;
    };
    return {
      rows, tombstones, pulls, gets, pushes,
      edit(id: string, patch: Partial<ProjectSimulation>) {
        const prior = rows.get(id)!.project;
        rows.set(id, { project: { ...prior, ...patch, version: prior.version! + 1, baseVersion: prior.version! + 1 }, updatedAt: tick() });
      },
      failPulls(message: string | null) { pullFailure = message; },
    };
  }
  function reset(projects: ProjectSimulation[], who = user) {
    store.getState().setSyncSettings({ serverUrl, authToken: 'synthetic-token', currentUser: who, autoSyncEnabled: false });
    store.setState({
      projects, activeProjectId: projects[0]?.id || '', projectDeletionQueue: [], projectConflicts: {}, activeConflict: null, snapshotsByProject: {}, isSyncing: false,
      syncFoldersWithServer: async () => ({ success: true, message: 'Synthetic folders' }), syncClientsWithServer: async () => ({ success: true, message: 'Synthetic clients' }),
      syncEquipmentWithServer: async () => ({ success: true, message: 'Synthetic catalog' }),
      syncOrganizationCompanyProfile: async () => ({ success: true, message: 'Synthetic profile' }),
    });
  }
  const byId = (id: string) => store.getState().projects.find((p) => p.id === id);
  const byIdFrom = (remote: ReturnType<typeof server>, id: string) => structuredClone(remote.rows.get(id)!.project);
  async function run() {
    try {
      // 1. Sin cursor se descarga todo; luego solo lo cambiado desde el último serverTimestamp de esta sesión.
      const remote = server([project('a'), project('b')]);
      reset([]);
      store.setState({ projectSyncCursor: null });
      assert.ok((await store.getState().syncProjectsWithServer(true)).success);
      assert.equal(remote.pulls.length, 1);
      assert.ok(!remote.pulls[0], 'First sync of a scope is a full pull');
      assert.deepEqual(store.getState().projects.map((p) => p.id).sort(), ['a', 'b']);
      const cursor = store.getState().projectSyncCursor;
      assert.equal(cursor?.scope, scope, 'Cursor belongs to server URL + organization');
      assert.ok(cursor?.serverTimestamp);
      remote.edit('a', { client: { ...byId('a')!.client, name: 'Cliente editado por otro' } });
      assert.ok((await store.getState().syncProjectsWithServer(true)).success);
      assert.equal(remote.pulls[1], cursor!.serverTimestamp, 'Next sync sends the persisted cursor');
      assert.equal(byId('a')!.client.name, 'Cliente editado por otro');
      assert.equal(byId('a')!.version, 4);
      // 2. Un proyecto ausente de un pull parcial no está borrado ni es versión 0.
      const b = byId('b')!;
      assert.equal(b.syncStatus, 'synced');
      assert.equal(b.version, 3);
      assert.equal(b.baseVersion, 3);
      // 3. El cursor sobrevive a la persistencia y es por alcance: otra organización arranca con pull completo.
      const durable = JSON.parse(JSON.stringify(serializeSimulationStore(store.getState())));
      assert.equal(durable.projectSyncCursor?.scope, scope, 'Cursor is persisted');
      const scopedCursor = store.getState().projectSyncCursor!.serverTimestamp;
      reset([], otherOrg);
      assert.equal(store.getState().projectSyncCursor ?? null, null, 'Another organization has no cursor');
      remote.pulls.length = 0;
      await store.getState().syncProjectsWithServer(true);
      assert.ok(!remote.pulls[0], 'Another organization pulls in full');
      store.getState().setSyncSettings({ currentUser: user });
      assert.equal(store.getState().projectSyncCursor?.serverTimestamp, scopedCursor, 'Returning to the scope restores its cursor with its cache');
      // A cursor stored under another scope is never sent.
      store.setState({ projectSyncCursor: { scope: 'https://other.invalid|inc-org', serverTimestamp: '2030-01-01T00:00:00.000Z' } });
      remote.pulls.length = 0;
      await store.getState().syncProjectsWithServer(true);
      assert.ok(!remote.pulls[0], 'Foreign cursor falls back to a full pull');
      // 4. Pull completo a pedido.
      remote.pulls.length = 0;
      await store.getState().syncProjectsWithServer(false, { fullPull: true });
      assert.ok(!remote.pulls[0], 'fullPull ignores the cursor');
      // 5. Una descarga fallida no bloquea el envío; el error de descarga se informa aparte y el cursor no avanza.
      const beforeFailure = store.getState().projectSyncCursor;
      store.setState({ projects: store.getState().projects.map((p) => p.id === 'b' ? { ...p, client: { ...p.client, name: 'Cambio local' }, syncStatus: 'pending' as const } : p) });
      remote.failPulls('Tiempo de espera agotado');
      remote.pushes.length = 0;
      const failed = await store.getState().syncProjectsWithServer(false);
      assert.equal(remote.pushes.length, 1, 'Pending local work is pushed even when the pull failed');
      assert.deepEqual(remote.pushes[0].map((p) => p.id), ['b']);
      assert.equal(byId('b')!.syncStatus, 'synced');
      assert.equal(byId('b')!.version, 4);
      assert.equal(failed.success, false, 'A failed pull is not a complete sync');
      assert.match(failed.message, /Tiempo de espera agotado/);
      assert.match(store.getState().syncFeedbackMessage || '', /Tiempo de espera agotado/);
      assert.deepEqual(store.getState().projectSyncCursor, beforeFailure, 'Cursor does not advance without a pull');
      // 6. Con la descarga caída, un conflicto de versión del envío sigue llegando al diálogo de conflictos.
      remote.edit('a', { client: { ...byId('a')!.client, name: 'Otro cambio remoto' } });
      store.setState({ projects: store.getState().projects.map((p) => p.id === 'a' ? { ...p, client: { ...p.client, name: 'Cambio local en conflicto' }, syncStatus: 'pending' as const } : p) });
      await store.getState().syncProjectsWithServer(true);
      assert.equal(byId('a')!.syncStatus, 'conflict');
      assert.ok(store.getState().projectConflicts[scope + '|a'], 'Conflict is recorded for the dialog');
      assert.equal(store.getState().projectConflicts[scope + '|a'].serverProject.client.name, 'Otro cambio remoto');
      remote.failPulls(null);
      // 7. Borrados en cola con pull parcial: el proyecto sin cambios no está en el pull y aun así se borra con su versión real.
      const deletion = server([project('c'), project('d')]);
      reset([]);
      store.setState({ projectSyncCursor: null });
      await store.getState().syncProjectsWithServer(true);
      store.getState().moveToTrash('c');
      store.getState().hardDeleteProject('c');
      assert.ok((await store.getState().syncProjectsWithServer(true)).success, 'Queued deletion of an unchanged project succeeds');
      assert.ok(deletion.pulls.at(-1), 'That sync was incremental');
      assert.ok(deletion.tombstones.has('c'), 'Unchanged project is purged with its confirmed version');
      assert.equal(store.getState().projectDeletionQueue.length, 0);
      assert.ok(byId('d'), 'Unrelated project is kept');
      // A legacy command without a snapshot reads the server copy directly instead of assuming it is gone.
      store.setState({ projectDeletionQueue: [{ scope, id: 'd', baseVersion: 3, stage: 'trash' }], projects: store.getState().projects.filter((p) => p.id !== 'd') });
      deletion.gets.length = 0;
      assert.ok((await store.getState().syncProjectsWithServer(true)).success, 'Snapshotless deletion resolves with a targeted read');
      assert.deepEqual(deletion.gets, ['d']);
      assert.ok(deletion.tombstones.has('d'));
      // A teammate restores a trashed proposal while its purge waits, and the cursor moves past that change without the
      // queue being processed (here: a reader session). The next writer sync must still see the restore and recover.
      const restored = server([project('f', { isDeleted: true })]);
      reset([]);
      store.setState({ projectSyncCursor: null });
      await store.getState().syncProjectsWithServer(true);
      store.setState({ projects: store.getState().projects.filter((p) => p.id !== 'f'), projectDeletionQueue: [createProjectDeletion(byIdFrom(restored, 'f'), scope)] });
      assert.equal(store.getState().projectDeletionQueue[0].stage, 'delete');
      restored.edit('f', { isDeleted: false });
      store.getState().setSyncSettings({ currentUser: { ...user, role: 'LECTOR' } });
      await store.getState().syncProjectsWithServer(true);
      assert.equal(store.getState().projectDeletionQueue.length, 1, 'A reader cannot process the queue');
      store.getState().setSyncSettings({ currentUser: user });
      await store.getState().syncProjectsWithServer(true);
      assert.ok(restored.pulls.at(-1), 'Incremental pull that no longer contains the restored proposal');
      assert.ok(!restored.tombstones.has('f'), 'A restored proposal is never purged');
      assert.equal(store.getState().projectDeletionQueue.length, 0, 'The stale purge does not stay stuck');
      assert.equal(byId('f')?.syncStatus, 'conflict', 'The local deletion intent becomes a reviewable conflict');
      // 8. Abrir un conflicto lee solo esa propuesta, no el catálogo entero de propuestas.
      const conflictServer = server([project('e', { version: 5, baseVersion: 5 })]);
      reset([project('e', { syncStatus: 'conflict', baseVersion: 3 })]);
      conflictServer.pulls.length = 0;
      const opened = await store.getState().openProjectConflict('e');
      assert.ok(opened.success, opened.error);
      assert.equal(conflictServer.pulls.length, 0, 'No full pull to open one conflict');
      assert.deepEqual(conflictServer.gets, ['e']);
      assert.equal(store.getState().activeConflict?.serverVersion, 5);
      // A purged proposal (404 + lápida) opens as a deleted conflict.
      conflictServer.rows.delete('e');
      conflictServer.tombstones.add('e');
      const purged = await store.getState().openProjectConflict('e');
      assert.ok(purged.success, purged.error);
      assert.equal(store.getState().activeConflict?.reason, 'deleted');
      // A creation the push rejected (invalid folder, client…) never existed on the server: 404 is not a purge.
      store.setState({ projects: [project('g', { syncStatus: 'conflict', version: 1, baseVersion: 0 })], activeConflict: null, projectConflicts: {} });
      const rejected = await store.getState().openProjectConflict('g');
      assert.equal(rejected.success, false);
      assert.match(rejected.error || '', /ya no está disponible/);
      assert.equal(store.getState().activeConflict, null);
    } finally {
      Object.assign(SyncService, { pullProjects: originals.pull, pushProjects: originals.push, deleteProject: originals.remove, getProject: originals.get });
    }
    // 9. Tiempo de espera de la descarga: por inactividad, no por duración total; el resto conserva 12 s.
    const realFetch = globalThis.fetch;
    const realTimeout = AbortSignal.timeout;
    const timeouts: number[] = [];
    AbortSignal.timeout = ((ms: number) => { timeouts.push(ms); return realTimeout.call(AbortSignal, ms); }) as typeof AbortSignal.timeout;
    const savedTimeouts = { ...SyncService.pullTimeouts };
    try {
      const body = JSON.stringify({ success: true, projects: [], deletedIds: [], serverTimestamp: '2026-11-20T00:00:00.000Z', count: 0, padding: 'x'.repeat(2000) });
      const slowStream = (chunkDelayMs: number, stallAfter?: number) => new ReadableStream<Uint8Array>({
        async start(controller) {
          const bytes = new TextEncoder().encode(body);
          const size = Math.ceil(bytes.length / 10);
          for (let i = 0; i < 10; i++) {
            if (stallAfter !== undefined && i === stallAfter) { await new Promise((r) => setTimeout(r, 2000)); }
            await new Promise((r) => setTimeout(r, chunkDelayMs));
            try { controller.enqueue(bytes.slice(i * size, (i + 1) * size)); } catch { return; }
          }
          try { controller.close(); } catch { /* aborted */ }
        },
      });
      // Margen amplio (ventana 600 ms frente a fragmentos cada 40 ms y una pausa de 2 s): estable con la máquina cargada.
      SyncService.pullTimeouts = { idleMs: 600, maxMs: 8000 };
      let stream = slowStream(40);
      globalThis.fetch = (async (_url: string, init: RequestInit) => {
        const signal = init.signal!;
        const piped = stream.pipeThrough(new TransformStream(), { signal });
        return new Response(piped, { status: 200, headers: { 'Content-Type': 'application/json' } });
      }) as typeof fetch;
      const started = Date.now();
      const slow = await SyncService.pullProjects(serverUrl, 'synthetic-token', null);
      assert.ok(slow.success, `A slow but steady pull completes: ${slow.error}`);
      assert.ok(Date.now() - started >= 300, 'The download took longer than the idle window');
      assert.ok(!timeouts.includes(12000), 'The pull does not use the 12 s whole-request timeout');
      stream = slowStream(10, 3);
      const stalled = await SyncService.pullProjects(serverUrl, 'synthetic-token', null);
      assert.equal(stalled.success, false, 'A stalled pull is aborted');
      assert.match(stalled.error || '', /sin recibir datos|se detuvo/i);
      timeouts.length = 0;
      globalThis.fetch = (async () => Response.json({ success: true, results: [] })) as typeof fetch;
      await SyncService.pushProjects(serverUrl, 'synthetic-token', []);
      assert.deepEqual(timeouts, [12000], 'Small requests keep the 12 s timeout');
    } finally {
      SyncService.pullTimeouts = savedTimeouts;
      AbortSignal.timeout = realTimeout;
      globalThis.fetch = realFetch;
    }
  }
  await run();
});

await section('ConcurrencyAndOfflineProfiles', async () => {
  // Los equipos viven solo en grupos: la cantidad se edita y se lee ahí (no hay panelCount).
  const withPanelCount = (specs: EquipmentSpecs, count: number) => editEquipment(specs, 'panel', { type: 'update', index: 0, patch: { count } });
  const panelCountOf = (specs?: EquipmentSpecs) => (specs ? equipmentTotals(readEquipment(specs)).panelCount : undefined);
  function assert(condition: boolean, msg: string) {
    if (!condition) {
      console.error(`❌ ASSERTION FAILED: ${msg}`);
      throw new Error(msg);
    }
  }
  async function runTests() {
    const store = useSimulationStore.getState();
    // 1. MODO OFFLINE & IDENTIDAD LIMPIA
    assert(store.syncSettings.currentUser === null, 'currentUser inicia como null (Modo Offline auténtico)');
    assert(store.localUserProfile !== undefined, 'localUserProfile está disponible');
    assert(typeof store.localUserProfile.name === 'string', 'Nombre de perfil local es string');
    assert(!store.localUserProfile.name.includes('James W.'), 'No existe el placeholder ficticio "James W."');
    // 3. PILA DE DESHACER Y REHACER (Undo / Redo)
    const testProject: ProjectSimulation = {
      ...JSON.parse(JSON.stringify(BENCHMARK_PROJECT)), id: 'test-undo-redo-proj', client: { ...BENCHMARK_PROJECT.client, projectId: 'TEST-001', name: 'Proyecto Test Undo' },
      specs: withPanelCount(BENCHMARK_PROJECT.specs, 38),
    };
    useSimulationStore.setState((s) => ({ projects: [testProject, ...s.projects], activeProjectId: testProject.id }));
    // Inicializar estado base: el primer registro de una propuesta sin diario activo es su base.
    store.recordUndoState(testProject);
    let vState = useSimulationStore.getState();
    assert(vState.undoHistory.activeId === testProject.id, 'diario de la propuesta activa inicializado');
    assert(vState.undoHistory.journals[testProject.id].undo.length === 0, 'la base no es un paso');
    assert(vState.canUndo === false, 'canUndo es falso con solo la base');
    // Modificar paneles de 38 a 50
    const modified1 = { ...testProject, specs: withPanelCount(testProject.specs, 50) };
    useSimulationStore.setState((s) => ({ projects: s.projects.map((p) => (p.id === testProject.id ? modified1 : p)) }));
    store.recordUndoState(modified1);
    assert(useSimulationStore.getState().canUndo === true, 'canUndo es verdadero tras mutación');
    // Ejecutar Undo
    store.undo();
    let afterUndo = useSimulationStore.getState();
    let currentActive = afterUndo.projects.find((p) => p.id === testProject.id);
    assert(panelCountOf(currentActive?.specs) === 38, 'Undo restauró los paneles a 38');
    assert(afterUndo.canRedo === true, 'canRedo es verdadero tras Undo');
    // Ejecutar Redo
    store.redo();
    let afterRedo = useSimulationStore.getState();
    currentActive = afterRedo.projects.find((p) => p.id === testProject.id);
    assert(panelCountOf(currentActive?.specs) === 50, 'Redo restauró los paneles a 50');
    assert(afterRedo.canRedo === false, 'canRedo es falso tras agotar los pasos que rehacer');
    // 4. CONTROL DE VERSIONES GIT & HITOS (Snapshots)
    // Crear Snapshot v1
    store.createSnapshot(testProject.id, 'Hito Inicial Base', 'Primera propuesta técnica', 'manual');
    let snaps = store.getProjectSnapshots(testProject.id);
    assert(snaps.length === 1, 'Snapshot v1 creado exitosamente');
    assert(snaps[0].versionNumber === 1, 'Versión del snapshot es 1');
    assert(snaps[0].label === 'Hito Inicial Base', 'Etiqueta de versión correcta');
    // Modificar proyecto a 64 paneles
    const modified2: ProjectSimulation = { ...testProject, specs: withPanelCount(testProject.specs, 64) };
    useSimulationStore.setState((s) => ({ projects: s.projects.map((p) => (p.id === testProject.id ? modified2 : p)) }));
    // Crear Snapshot v2
    store.createSnapshot(testProject.id, 'Ampliación 64 Paneles', 'Revisión solicitada por cliente', 'manual');
    snaps = store.getProjectSnapshots(testProject.id);
    assert(snaps.length === 2, 'Snapshot v2 creado');
    assert(snaps[0].versionNumber === 2, 'Versión del snapshot más reciente es 2');
    assert(snaps[1].versionNumber === 1, 'Versión del snapshot anterior es 1');
    // Comparar diferencias (Diff) entre Snapshot 1 (antiguo) y Snapshot 2 (nuevo)
    const diffs = store.compareSnapshots(snaps[1], snaps[0]);
    assert(diffs.length > 0, 'compareSnapshots detectó diferencias de versión');
    const panelDiff = diffs.find((d) => d.field === 'Cantidad de Paneles');
    assert(panelDiff !== undefined, 'Diff detectó cambio en Cantidad de Paneles');
    assert(panelDiff?.oldValue === 50 && panelDiff?.newValue === 64, 'Diff compara fielmente 50 vs 64 módulos');
    // Revertir a Snapshot v1 (índice 1)
    const restoreSuccess = store.restoreSnapshot(testProject.id, snaps[1].id);
    assert(restoreSuccess, 'restoreSnapshot ejecutado con éxito');
    const restoredProj = useSimulationStore.getState().projects.find((p) => p.id === testProject.id);
    assert(panelCountOf(restoredProj?.specs) === 50, 'Proyecto restaurado a 50 paneles de la versión v1');
    // 5. CONFLICTO DE CONCURRENCIA & RESOLUCIÓN
    const localVersionProj: ProjectSimulation = { ...testProject, version: 2, baseVersion: 1, specs: withPanelCount(testProject.specs, 45) };
    const remoteServerProj: ProjectSimulation = {
      ...testProject,
      version: 3, // El servidor ya avanzó a v3 por otro usuario
      specs: withPanelCount(testProject.specs, 60),
    };
    useSimulationStore.setState({ syncSettings: { ...store.syncSettings, autoSyncEnabled: false, serverUrl: 'https://qa.example.invalid', authToken: 'synthetic', currentUser: { id: 'qa-editor', name: 'QA', email: 'qa@example.invalid', role: 'EDITOR', organizationId: 'qa-org' } }, projects: useSimulationStore.getState().projects.map(project => project.id === testProject.id ? { ...localVersionProj, organizationId: 'qa-org', syncServerUrl: 'https://qa.example.invalid' } : project) });
    store.setActiveConflict({
      projectId: testProject.id,
      localVersion: 1,
      serverVersion: 3,
      localProject: { ...localVersionProj, organizationId: 'qa-org', syncServerUrl: 'https://qa.example.invalid' },
      serverProject: remoteServerProj,
      lastModifiedByName: 'Ing. Alejandro Santos',
      lastModifiedAt: new Date().toISOString(),
      diffs: [{ field: 'Cantidad de Paneles', section: 'Equipos', oldValue: 45, newValue: 60, formattedOld: '45 módulos', formattedNew: '60 módulos' }],
    });
    assert(useSimulationStore.getState().activeConflict !== null, 'activeConflict registrado en el store');
    // Resolución por Fork (Bifurcación recomendada)
    store.resolveConflict('fork');
    const afterFork = useSimulationStore.getState();
    assert(afterFork.activeConflict === null, 'activeConflict cerrado tras resolución');
    const forked = afterFork.projects.find((p) => p.id !== testProject.id && p.client.name === localVersionProj.client.name + ' (copia)');
    assert(forked !== undefined, 'Propuesta bifurcada creada independientemente sin sobreescribir');
    assert(Boolean(forked?.client.projectId && forked?.client.quoteNumber), 'La copia tiene códigos independientes de propuesta y cotización');
    // 6. NOTIFICACIONES DE EQUIPO
    store.addNotification({
      projectId: testProject.id, projectCode: 'SP-2026-TEST', clientName: 'Cliente Test Notificación', authorName: 'Ing. Carlos Mendoza', action: 'CREATE',
      title: 'Nueva propuesta técnica', message: 'Ing. Carlos Mendoza creó la propuesta técnica para Cliente Test',
    });
    const notifs = useSimulationStore.getState().notifications;
    assert(notifs.length > 0, 'Notificación agregada al feed del equipo');
    assert(useSimulationStore.getState().unreadNotificationsCount > 0, 'unreadNotificationsCount se incrementó');
    store.markAllAsRead();
    assert(useSimulationStore.getState().unreadNotificationsCount === 0, 'markAllAsRead limpió el contador de no leídas');
    // Limpiar proyecto de prueba
    useSimulationStore.setState((s) => ({ projects: s.projects.filter((p) => p.id !== testProject.id && p.id !== forked?.id) }));
  }
  await runTests();
});

await section('DocumentAssetSync', async () => {
  // El escritorio recibe referencias `asset:sha256:` y las convierte en el contenido antes de que lleguen al store:
  // el PDF, el visor web y la caché local siguen viendo imágenes; por la red viaja cada logo una sola vez.
  const serverUrl = 'https://document-assets.invalid';
  const logo = (seed: string) => `data:image/png;base64,${Buffer.from(seed.repeat(400)).toString('base64')}`;
  const shared = logo('empresa-');
  const own = logo('distinto-');
  const thumb = logo('miniatura-');
  const sha = (value: string) => createHash('sha256').update(value).digest('hex');
  // --- Contrato compartido ---
  assert.ok(isAssetRef(assetRef(sha(shared))));
  assert.equal(isAssetRef(shared), false);
  assert.equal(isAssetRef('asset:sha256:xyz'), false);
  const sample = { id: 'x', customization: { companyName: 'E', coverLogoBase64: shared, headerLogoBase64: '', attachedPdfs: [{ id: 'a', thumbnailDataUrl: thumb, fileName: 'f.pdf' }] }, client: { name: shared } };
  const mapped = mapDocumentAssetFields(sample, (value) => `X${value.length}`);
  assert.equal(mapped.customization.coverLogoBase64, `X${shared.length}`);
  assert.equal(mapped.customization.headerLogoBase64, '', 'Empty values are not assets');
  assert.equal(mapped.customization.attachedPdfs[0].thumbnailDataUrl, `X${thumb.length}`);
  assert.equal(mapped.client.name, shared, 'Only the declared image fields are touched');
  assert.equal(mapped.customization.companyName, 'E');
  assert.equal(sample.customization.coverLogoBase64, shared, 'The input is not mutated');
  const plain = { id: 'y', customization: { companyName: 'E' } };
  assert.strictEqual(mapDocumentAssetFields(plain, () => 'never'), plain, 'Documents without images keep their identity');
  const nested = { results: [{ project: { customization: { coverLogoBase64: assetRef(sha(own)) } } }] };
  assert.equal(replaceAssetRefs(nested, (hash) => (hash === sha(own) ? own : undefined)).results[0].project.customization.coverLogoBase64, own);
  // --- Transporte sintético ---
  const project = (id: string, customization: Record<string, unknown>): ProjectSimulation => ({
    ...structuredClone(BENCHMARK_PROJECT), id, version: 2, baseVersion: 2, syncStatus: 'synced',
    customization: { ...structuredClone(BENCHMARK_PROJECT.customization || {}), ...customization } as ProjectSimulation['customization'],
  });
  const assets = new Map([[sha(shared), shared], [sha(own), own], [sha(thumb), thumb]]);
  const withRefs = (p: ProjectSimulation) => mapDocumentAssetFields(p, (value) => assetRef(sha(value)));
  const remote = [
    project('a', { coverLogoBase64: shared, headerLogoBase64: shared, attachedPdfs: [{ id: 't', fileName: 'f.pdf', fileSize: 1, pageCount: 1, title: 'F', uploadedAt: '2026-11-20T00:00:00.000Z', enabled: true, addToTableOfContents: true, thumbnailDataUrl: thumb }] }),
    project('b', { coverLogoBase64: own, headerLogoBase64: shared }),
  ];
  const calls: Array<{ path: string; refs: boolean; body?: any }> = [];
  let failAssets = false;
  let forgetAssets = false;
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const refs = url.searchParams.get(ASSET_REFS_QUERY) === '1';
    // A new header would change the CORS preflight and an older API would block the request.
    assert.equal([...new Headers(init.headers).keys()].some((name) => name.includes('asset')), false);
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ path: url.pathname, refs, body });
    if (url.pathname.startsWith('/api/document-assets/')) {
      const hash = url.pathname.split('/').pop()!;
      if (failAssets) throw new TypeError('Sin conexión');
      return assets.has(hash) ? Response.json({ success: true, sha256: hash, content: assets.get(hash) }) : Response.json({ error: 'Activo no encontrado' }, { status: 404 });
    }
    if (url.pathname === '/api/sync/pull') {
      return Response.json({ success: true, projects: remote.map((p) => (refs ? withRefs(p) : p)), deletedIds: [], serverTimestamp: '2026-11-20T00:00:00.000Z', count: remote.length });
    }
    if (url.pathname.startsWith('/api/projects/')) {
      const found = remote.find((p) => p.id === decodeURIComponent(url.pathname.split('/').pop()!));
      return Response.json({ success: true, project: refs ? withRefs(found!) : found });
    }
    if (url.pathname === '/api/sync/push') {
      const sent: ProjectSimulation[] = body.projects;
      const unknown = sent.flatMap((p) => JSON.stringify(p).match(/asset:sha256:[0-9a-f]{64}/g) || []).some((ref) => forgetAssets || !assets.has(ref.slice(13)));
      if (unknown) return Response.json({ error: 'Logo desconocido', code: 'unknown_document_asset' }, { status: 400 });
      return Response.json({ success: true, results: sent.map((p) => ({ id: p.id, originalId: p.id, status: 'updated', version: (p.baseVersion ?? 0) + 1, project: (() => { const saved = mapDocumentAssetFields({ ...p, version: (p.baseVersion ?? 0) + 1 }, (value) => (isAssetRef(value) ? assets.get(value.slice(13))! : value)); return refs ? withRefs(saved) : saved; })() })) });
    }
    throw new Error(`Unexpected ${url.pathname}`);
  }) as typeof fetch;
  async function run() {
    try {
      // Pull: announces references, expands them, and downloads each distinct asset once.
      const pulled = await SyncService.pullProjects(serverUrl, 'synthetic', null);
      assert.ok(pulled.success, pulled.error);
      assert.ok(calls[0].refs, 'The pull announces references');
      const a = pulled.projects!.find((p) => p.id === 'a')!;
      const b = pulled.projects!.find((p) => p.id === 'b')!;
      assert.equal(a.customization?.coverLogoBase64, shared, 'The store receives the image, never a reference');
      assert.equal(a.customization?.attachedPdfs?.[0].thumbnailDataUrl, thumb);
      assert.equal(b.customization?.coverLogoBase64, own);
      assert.ok(!JSON.stringify(pulled.projects).includes('asset:sha256:'));
      const assetCalls = calls.filter((c) => c.path.startsWith('/api/document-assets/')).map((c) => c.path).sort();
      assert.deepEqual(assetCalls, [`/api/document-assets/${sha(own)}`, `/api/document-assets/${sha(shared)}`, `/api/document-assets/${sha(thumb)}`].sort(), 'One download per distinct image');
      // A second pull reuses the cache.
      calls.length = 0;
      assert.ok((await SyncService.pullProjects(serverUrl, 'synthetic', null)).success);
      assert.equal(calls.filter((c) => c.path.startsWith('/api/document-assets/')).length, 0, 'Cached assets are not downloaded again');
      // GET of one proposal also expands.
      const one = await SyncService.getProject(serverUrl, 'synthetic', 'b');
      assert.equal(one.project?.customization?.coverLogoBase64, own);
      // Push: images the server already has travel as references; the response comes back as images.
      calls.length = 0;
      const edited = { ...a, baseVersion: 2, syncStatus: 'pending' as const, client: { ...a.client, name: 'Editado' } };
      const pushed = await SyncService.pushProjects(serverUrl, 'synthetic', [edited]);
      assert.ok(pushed.success, pushed.error);
      const sent = calls.find((c) => c.path === '/api/sync/push')!;
      assert.ok(sent.refs);
      assert.equal(sent.body.projects[0].customization.coverLogoBase64, assetRef(sha(shared)), 'Known image is sent as a reference');
      assert.equal(sent.body.projects[0].customization.attachedPdfs[0].thumbnailDataUrl, assetRef(sha(thumb)));
      assert.ok(JSON.stringify(sent.body).length < shared.length, 'The push payload no longer carries the logos');
      const result = pushed.results![0];
      assert.equal(result.status, 'updated');
      assert.equal((result as { project?: ProjectSimulation }).project?.customization?.coverLogoBase64, shared, 'Acknowledged document carries the image');
      // A new image the server has never seen travels inline once.
      calls.length = 0;
      const fresh = logo('nuevo-');
      const withNew = { ...edited, customization: { ...edited.customization!, watermarkLogoBase64: fresh } };
      await SyncService.pushProjects(serverUrl, 'synthetic', [withNew]);
      assert.equal(calls.find((c) => c.path === '/api/sync/push')!.body.projects[0].customization.watermarkLogoBase64, fresh);
      // The server does not know a reference (other organization, restored database): retry once with images.
      forgetAssets = true;
      calls.length = 0;
      const retried = await SyncService.pushProjects(serverUrl, 'synthetic', [edited]);
      forgetAssets = false;
      const pushes = calls.filter((c) => c.path === '/api/sync/push');
      assert.equal(pushes.length, 2, 'One retry');
      assert.equal(pushes[1].body.projects[0].customization.coverLogoBase64, shared, 'The retry sends images');
      assert.ok(retried.success, retried.error);
      // An image that cannot be downloaded fails the pull instead of storing a reference.
      clearDocumentAssetCache();
      failAssets = true;
      const failed = await SyncService.pullProjects(serverUrl, 'synthetic', null);
      failAssets = false;
      assert.equal(failed.success, false);
      assert.match(failed.error || '', /logo|imagen/i);
    } finally {
      globalThis.fetch = realFetch;
    }
  }
  await run();
});

await section('CloudflareShareHistory', async () => {
  // Limpiar estado inicial
  localStorage.clear();
  useSimulationStore.setState({ syncSettings: { ...useSimulationStore.getState().syncSettings,
    serverUrl: 'https://qa.example.invalid', authToken: 'synthetic-share-test',
    currentUser: { id: 'synthetic-user', email: 'qa@example.invalid', name: 'Synthetic', role: 'ADMIN', organizationId: 'synthetic-org' } }, sessionGeneration: 0 });
  // --- TEST 1: Default Worker URL and Custom URL ---
  const defaultUrl = ShareProposalService.getWorkerUrl();
  assert.ok(!(defaultUrl !== DEFAULT_WORKER_URL), `❌ Expected default URL "${DEFAULT_WORKER_URL}", got "${defaultUrl}"`);
  const customTestUrl = 'https://custom-worker.solarsim.dev/';
  ShareProposalService.setWorkerUrl(customTestUrl);
  const sanitizedUrl = ShareProposalService.getWorkerUrl();
  if (sanitizedUrl !== 'https://custom-worker.solarsim.dev') {
    throw new Error(`❌ Expected trailing slash to be removed, got "${sanitizedUrl}"`);
  }
  // Restablecer
  ShareProposalService.setWorkerUrl('');
  assert.ok(!(ShareProposalService.getWorkerUrl() !== DEFAULT_WORKER_URL), '❌ Clearing worker URL should revert to DEFAULT_WORKER_URL');
  // --- TEST 2: Save and Retrieve Shared Records ---
  const now = new Date();
  const sampleRecord1: SharedProposalRecord = {
    id: 'prop-abc1',
    projectId: 'proj-101',
    projectCode: 'SP-2026-101-V1',
    quoteNumber: 'C-0001',
    clientName: 'Residencial Juan Bosch',
    companyName: 'Constructora Bisonó',
    location: 'Santo Domingo Este, RD',
    systemKWp: 12.3,
    shareUrl: 'https://propuesta.electsun.net/p/prop-abc1',
    createdAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + 7 * 86400 * 1000).toISOString(),
    validityDays: 7,
    workerUrl: DEFAULT_WORKER_URL,
  };
  const sampleRecord2: SharedProposalRecord = {
    id: 'prop-xyz2',
    projectId: 'proj-102',
    projectCode: 'SP-2026-102-V1',
    quoteNumber: 'C-0002',
    clientName: 'Ing. Carlos Gómez',
    location: 'Santiago, RD',
    systemKWp: 8.5,
    shareUrl: 'https://propuesta.electsun.net/p/prop-xyz2',
    createdAt: new Date(now.getTime() - 2 * 86400 * 1000).toISOString(),
    expiresAt: new Date(now.getTime() + 5 * 86400 * 1000).toISOString(),
    validityDays: 7,
    workerUrl: DEFAULT_WORKER_URL,
  };
  ShareProposalService.saveSharedRecord(sampleRecord1);
  ShareProposalService.saveSharedRecord(sampleRecord2);
  const retrievedHistory = ShareProposalService.getSharedHistory();
  if (retrievedHistory.length !== 2) {
    throw new Error(`❌ Expected 2 history records, got ${retrievedHistory.length}`);
  }
  const found1 = retrievedHistory.find((r) => r.id === 'prop-abc1');
  assert.ok(!(!found1 || found1.clientName !== 'Residencial Juan Bosch' || found1.systemKWp !== 12.3), '❌ Failed to retrieve sampleRecord1 correctly');
  // --- TEST 3: Remaining Time Calculation for Active Proposals ---
  const activeCreated = new Date(now.getTime() - 1 * 86400 * 1000).toISOString();
  const activeExpires = new Date(now.getTime() + 6 * 86400 * 1000).toISOString();
  const activeTimeInfo = ShareProposalService.getRemainingTime(activeCreated, activeExpires);
  assert.ok(!(activeTimeInfo.isExpired), '❌ Expected proposal to be active (isExpired: false)');
  if (activeTimeInfo.days < 5 || activeTimeInfo.days > 6) {
    throw new Error(`❌ Expected approximately 5-6 days remaining, got ${activeTimeInfo.days}`);
  }
  if (!activeTimeInfo.formattedText.includes('restantes')) {
    throw new Error(`❌ Expected formattedText to include "restantes", got "${activeTimeInfo.formattedText}"`);
  }
  if (activeTimeInfo.color !== 'emerald') {
    throw new Error(`❌ Expected color "emerald" for >3 days remaining, got "${activeTimeInfo.color}"`);
  }
  // --- TEST 4: Remaining Time Calculation for Expired Proposals ---
  const expiredCreated = new Date(now.getTime() - 10 * 86400 * 1000).toISOString();
  const expiredExpires = new Date(now.getTime() - 3 * 86400 * 1000).toISOString();
  const expiredTimeInfo = ShareProposalService.getRemainingTime(expiredCreated, expiredExpires);
  assert.ok(expiredTimeInfo.isExpired, '❌ Expected proposal to be expired (isExpired: true)');
  if (expiredTimeInfo.formattedText !== 'Expirado') {
    throw new Error(`❌ Expected formattedText "Expirado", got "${expiredTimeInfo.formattedText}"`);
  }
  if (expiredTimeInfo.percentRemaining !== 0) {
    throw new Error(`❌ Expected percentRemaining to be 0 for expired proposal, got ${expiredTimeInfo.percentRemaining}`);
  }
  if (expiredTimeInfo.color !== 'rose') {
    throw new Error(`❌ Expected color "rose" for expired proposal, got "${expiredTimeInfo.color}"`);
  }
  // --- TEST 6: Record Deletion and Clear Expired Records ---
  // Añadir un registro ya vencido
  const expiredRecord: SharedProposalRecord = {
    id: 'prop-expired-99',
    projectId: 'proj-exp',
    projectCode: 'SP-2026-EXP',
    quoteNumber: 'C-EXP',
    clientName: 'Cliente Antiguo Vencido',
    systemKWp: 5.0,
    shareUrl: 'https://propuesta.electsun.net/p/prop-expired-99',
    createdAt: new Date(now.getTime() - 15 * 86400 * 1000).toISOString(),
    expiresAt: new Date(now.getTime() - 8 * 86400 * 1000).toISOString(),
    validityDays: 7,
    workerUrl: DEFAULT_WORKER_URL,
  };
  ShareProposalService.saveSharedRecord(expiredRecord);
  const beforePurge = ShareProposalService.getSharedHistory();
  const purgedCount = ShareProposalService.clearExpiredRecords();
  assert.ok(!(purgedCount < 1), '❌ Expected at least 1 expired record to be purged');
  const afterPurge = ShareProposalService.getSharedHistory();
  assert.ok(!(afterPurge.some((r) => r.id === 'prop-expired-99')), '❌ Expired record prop-expired-99 was not purged');
  // Probar borrado individual
  ShareProposalService.deleteSharedRecord('prop-abc1');
  const finalHistory = ShareProposalService.getSharedHistory();
  assert.ok(!(finalHistory.some((r) => r.id === 'prop-abc1')), '❌ Failed to delete record prop-abc1 individually');
});

await section('EquipmentDeletionOutbox', async () => {
  function assert(condition: unknown, message: string): asserts condition {
    if (!condition) throw new Error(message);
  }
  const serverUrl = 'https://equipment-outbox.invalid';
  const user = { id: 'equipment-review-user', name: 'Synthetic reviewer', email: 'test@example.invalid', role: 'EDITOR' as const, organizationId: 'equipment-review-org' };
  function item(id: string, overrides: Partial<SolarEquipmentItem> = {}): SolarEquipmentItem {
    return { id, type: 'panel', brand: 'Synthetic', modelSeries: id, displayName: id, powerW: 600, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', organizationId: user.organizationId, syncServerUrl: serverUrl, version: 1, baseVersion: 1, ...overrides };
  }
  function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((done) => { resolve = done; });
    return { promise, resolve };
  }
  function reset(catalog: SolarEquipmentItem[], autoSyncEnabled = false) {
    store.getState().setSyncSettings({ serverUrl, authToken: 'synthetic-token', currentUser: user, autoSyncEnabled });
    store.setState({ equipmentCatalog: catalog, equipmentChanges: {}, equipmentDeletionQueue: [], equipmentConflicts: {}, deletedEquipmentIds: [] });
  }
  function mockServer(initial: SolarEquipmentItem[]) {
    const remote = new Map(initial.map((entry) => [entry.id, structuredClone(entry)]));
    const deleted = new Set<string>();
    let pushCalls = 0;
    let deleteCalls = 0;
    SyncService.pullEquipment = async () => ({ success: true, items: structuredClone([...remote.values()]), deletedIds: [...deleted] });
    const push = async (_url: string, _token: string, items: SolarEquipmentItem[]) => {
      pushCalls++;
      const results: EquipmentPushOutcome[] = items.map((entry) => {
        const prior = remote.get(entry.id);
        if (deleted.has(entry.id)) return { id: entry.id, status: 'conflict', reason: 'deleted' };
        if (prior && prior.version !== entry.baseVersion) return { id: entry.id, status: 'conflict', reason: 'version_conflict', serverVersion: prior.version, serverItem: structuredClone(prior) };
        const version = prior ? prior.version! + 1 : 1;
        const saved = { ...structuredClone(entry), version, baseVersion: version };
        remote.set(saved.id, saved);
        return { id: entry.id, status: prior ? 'updated' : 'created', version, item: structuredClone(saved) };
      });
      return { success: true, results };
    };
    SyncService.pushEquipmentBatch = push;
    SyncService.deleteEquipment = async (_url, _token, id, baseVersion) => {
      deleteCalls++;
      const prior = remote.get(id);
      if (prior && prior.version !== baseVersion) return false;
      remote.delete(id);
      deleted.add(id); // Real endpoint records tombstones for absent IDs as well.
      return true;
    };
    return { remote, deleted, push, pushCalls: () => pushCalls, deleteCalls: () => deleteCalls };
  }
  async function run() {
    const oldFetch = globalThis.fetch;
    const originals = { pull: SyncService.pullEquipment, push: SyncService.pushEquipmentBatch, remove: SyncService.deleteEquipment };
    globalThis.fetch = async () => { throw new Error('Real network forbidden in equipment-outbox tests'); };
    try {
      reset([]);
      const offline = mockServer([]);
      store.getState().addEquipmentItem(item('never-uploaded', { baseVersion: 0, version: undefined }));
      store.getState().removeEquipmentItem('never-uploaded');
      const durable = JSON.parse(JSON.stringify(serializeSimulationStore(store.getState())));
      assert(durable.equipmentDeletionQueue[0].item.id === 'never-uploaded', 'Deletion snapshot must survive restart');
      assert((await store.getState().syncEquipmentWithServer()).success && offline.deleted.has('never-uploaded'), 'Never-uploaded ID receives a tenant tombstone without failed version-0 update');
      for (const isCreation of [true, false]) {
        const target = item(isCreation ? 'create-in-flight' : 'update-in-flight', { baseVersion: isCreation ? 0 : 1 });
        reset(isCreation ? [] : [target]);
        const server = mockServer(isCreation ? [] : [target]);
        if (isCreation) store.getState().addEquipmentItem(target); else store.getState().updateEquipmentItem(target.id, { powerW: 620 });
        const started = deferred<void>();
        const release = deferred<void>();
        let first = true;
        SyncService.pushEquipmentBatch = async (...args) => {
          if (first) { first = false; started.resolve(); await release.promise; }
          return server.push(...args);
        };
        const syncing = store.getState().syncEquipmentWithServer();
        await started.promise;
        store.getState().removeEquipmentItem(target.id);
        release.resolve();
        await syncing;
        assert(store.getState().equipmentDeletionQueue[0].baseVersion === (isCreation ? 1 : 2), 'Invisible deletion command receives the in-flight ACK version');
        assert((await store.getState().syncEquipmentWithServer()).success && server.deleted.has(target.id), 'In-flight creation/update can subsequently be deleted without stale CAS');
      }
      const stale = item('deletion-conflict');
      reset([stale]);
      const conflict = mockServer([{ ...stale, version: 2, baseVersion: 2, powerW: 650 }]);
      store.getState().removeEquipmentItem(stale.id);
      store.getState().addEquipmentItem(item('unrelated', { baseVersion: 0 }));
      const conflictResult = await store.getState().syncEquipmentWithServer();
      assert(!conflictResult.success && conflict.deleteCalls() === 0, 'Stale deletion must not issue a physical delete');
      assert(conflict.remote.get(stale.id)?.powerW === 650 && conflict.remote.has('unrelated'), 'Remote work is protected and unrelated changes synchronize');
      assert(store.getState().equipmentCatalog.find((entry) => entry.id === stale.id)?.powerW === 600, 'Deleted local snapshot is restored for recovery');
      assert(store.getState().equipmentConflicts[stale.id]?.reason === 'deletion_version_conflict' && !(store.getState().deletedEquipmentIds || []).includes(stale.id), 'Recovery is visible and resolvable rather than hidden by tombstone');
      assert(store.getState().equipmentDeletionQueue.length === 0, 'Recovered conflict cannot block later deletion commands');
      reset([item('network-failure')]);
      const failure = mockServer([item('network-failure')]);
      store.getState().removeEquipmentItem('network-failure');
      store.getState().addEquipmentItem(item('network-unrelated', { baseVersion: 0 }));
      SyncService.deleteEquipment = async () => false;
      assert(!(await store.getState().syncEquipmentWithServer()).success, 'Failed deletion must report partial failure');
      assert(store.getState().equipmentDeletionQueue[0].item?.id === 'network-failure' && failure.remote.has('network-unrelated'), 'Failure preserves recovery snapshot and does not block other pushes');
      // A second mutation during the first push must schedule its own confirmation automatically.
      reset([item('follow-up')]);
      const follow = mockServer([item('follow-up')]);
      store.getState().updateEquipmentItem('follow-up', { powerW: 610 });
      const started = deferred<void>();
      const release = deferred<void>();
      const followed = deferred<void>();
      let sequence = 0;
      SyncService.pushEquipmentBatch = async (...args) => {
        if (++sequence === 1) { started.resolve(); await release.promise; }
        const result = await follow.push(...args);
        if (sequence === 2) followed.resolve();
        return result;
      };
      store.setState((state) => ({ syncSettings: { ...state.syncSettings, autoSyncEnabled: true } }));
      const followingSync = store.getState().syncEquipmentWithServer();
      await started.promise;
      store.getState().updateEquipmentItem('follow-up', { powerW: 630 });
      release.resolve();
      await followingSync;
      await Promise.race([followed.promise, new Promise<never>((_resolve, reject) => setTimeout(() => reject(new Error('Dirty ACK never scheduled follow-up')), 1000))]);
      await store.getState().syncEquipmentWithServer();
      assert(follow.remote.get('follow-up')?.powerW === 630 && follow.pushCalls() === 2, 'Automatic follow-up confirms the edit made during push');
      store.getState().setSyncSettings({ autoSyncEnabled: false });
      // A tombstone cannot erase unconfirmed supplier data; retain it as a forkable conflict.
      reset([item('remote-tombstone')]);
      const tombstone = mockServer([]);
      tombstone.deleted.add('remote-tombstone');
      store.getState().updateEquipmentItem('remote-tombstone', { powerW: 645 });
      assert(!(await store.getState().syncEquipmentWithServer()).success && tombstone.pushCalls() === 0, 'Dirty remote tombstone must not be pushed back');
      assert(store.getState().equipmentCatalog.find((entry) => entry.id === 'remote-tombstone')?.powerW === 645 && store.getState().equipmentConflicts['remote-tombstone']?.reason === 'deleted', 'Dirty tombstone snapshot must be preserved for fork recovery');
      // Logout + login to the same identity is still a different session generation.
      reset([item('old-session')]);
      mockServer([]);
      const oldStarted = deferred<void>();
      const oldRelease = deferred<void>();
      let firstPull = true;
      SyncService.pullEquipment = async () => {
        if (firstPull) { firstPull = false; oldStarted.resolve(); await oldRelease.promise; return { success: true, items: [item('stale-response')] }; }
        return { success: true, items: [item('current-response')] };
      };
      const oldSync = store.getState().syncEquipmentWithServer();
      await oldStarted.promise;
      store.getState().logoutUser();
      store.getState().setSyncSettings({ serverUrl, authToken: 'new-synthetic-token', currentUser: user, autoSyncEnabled: false });
      assert((await store.getState().syncEquipmentWithServer()).success, 'New generation starts its own catalog request while the old one is in flight');
      oldRelease.resolve();
      assert(!(await oldSync).success, 'Old generation response must be discarded');
      assert(!store.getState().equipmentCatalog.some((entry) => entry.id === 'stale-response') && store.getState().equipmentCatalog.some((entry) => entry.id === 'current-response'), 'Stale session cannot contaminate a renewed session of the same account');
    } finally {
      store.getState().setSyncSettings({ autoSyncEnabled: false });
      globalThis.fetch = oldFetch;
      SyncService.pullEquipment = originals.pull;
      SyncService.pushEquipmentBatch = originals.push;
      SyncService.deleteEquipment = originals.remove;
    }
  }
  await run();
});

finish();
