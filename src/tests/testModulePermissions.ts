/**
 * Permisos por módulo en el cliente (ADR 0016, P4): sincronización filtrada, recorte de la caché con apartado de lo sin
 * enviar, navegación y guardas del store. Red 100 % sintética (`globalThis.fetch` de la prueba).
 */
import assert from 'node:assert/strict';
import { featureScope, DEFAULT_FEATURE_SETTINGS } from '../../shared/applicationFeatures';
import { emptyQuotationContent } from '../../shared/quotations';
import { effectivePermissions, type ModulePermissions } from '../../shared/permissions';
import { BENCHMARK_PROJECT } from '../engine/referenceCase';
import { useSimulationStore as store, useSimulationStore } from '../store/useSimulationStore';
import { SyncService } from '../services/syncService';
import { AccountService } from '../services/accountService';
import { QuotationSyncService } from '../services/quotationSyncService';
import { QuotationLibrarySyncService } from '../services/quotationLibrarySyncService';
import { ClientSyncService } from '../services/clientSyncService';
import { CompanyService } from '../services/companyService';
import { ShareProposalService } from '../services/shareProposalService';
import { bootstrapStepSkipped, priceObservationsWritable, syncStepVisible, syncStepWritable } from '../store/sync/moduleSync';
import { applyPermissionScope, permissionsChanged, restrictedArchiveOf, restrictedArchiveText, restrictedCount, visibilityKey, type PermissionScopeState } from '../store/sync/permissionScope';
import { allowedView, showsModuleLanding, viewAllowed, viewModule } from '../features/session/viewAccess';
import { readModulePermissions, withSessionPermissions } from '../features/session/sessionUser';
import { homeQuickActions, homeViewActions } from '../features/assistant/homeActions';
import { cloudAccess } from '../features/session/cloudAccess';
import { draftOwnerKey } from '../utils/draftOwnerKey';
import { CRITICAL_BOOTSTRAP_STEPS } from '../features/session/accessBootstrap';
import type { ProjectSimulation, UserProfile } from '../types';
import { section, finish, resetEachSection, restoreEachSection } from './support/testKitA';

resetEachSection(useSimulationStore);
restoreEachSection(SyncService, AccountService, QuotationSyncService, QuotationLibrarySyncService, CompanyService, ClientSyncService, ShareProposalService);

const SERVER = 'https://api.permisos.invalid';
const ORG = 'org-permisos';
const SCOPE = featureScope(SERVER, ORG);
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const levels = (role: UserProfile['role'], overrides?: Record<string, string>) => effectivePermissions({ role, overrides });
const user = (id: string, role: UserProfile['role'], permissions?: ModulePermissions): UserProfile =>
  ({ id, name: id, email: `${id}@permisos.invalid`, role, organizationId: ORG, ...(permissions ? { permissions } : {}) }) as UserProfile;
const CATALOGO = user('u-cat', 'CATALOGO', levels('CATALOGO'));
const EDITOR = user('u-edi', 'EDITOR', levels('EDITOR'));
const EDITOR_SIN_PROPUESTAS = user('u-edi', 'EDITOR', levels('EDITOR', { proposals: 'none', quotations: 'none', clients: 'none' }));
const EDITOR_SOLO_VER = user('u-edi', 'EDITOR', levels('EDITOR', { proposals: 'view', quotations: 'view', clients: 'view' }));

await section('ModulePermissionsPure', async () => {
  // Pasos de sincronización: CATALOGO solo descarga catálogo y tarifas; LECTOR descarga todo y no envía nada.
  for (const step of ['folders', 'clients', 'projects', 'quotations', 'quotationLibrary'] as const) assert.equal(syncStepVisible(CATALOGO, step), false, step);
  for (const step of ['catalog', 'priceObservations', 'tariffs'] as const) assert.equal(syncStepWritable(CATALOGO, step), true, step);
  const lector = user('u-lec', 'LECTOR');
  for (const step of ['folders', 'clients', 'projects', 'quotations', 'catalog', 'tariffs'] as const) {
    assert.equal(syncStepVisible(lector, step), true, step);
    assert.equal(syncStepWritable(lector, step), false, step);
  }
  assert.equal(syncStepVisible(null, 'projects'), true, 'modo local: todo');
  // Carpetas: valen para Propuestas o Cotizaciones.
  assert.equal(syncStepVisible(user('u', 'EDITOR', levels('EDITOR', { proposals: 'view', quotations: 'none' })), 'folders'), true);
  // Precios observados: los registra quien edita el catálogo o las propuestas.
  assert.equal(priceObservationsWritable(CATALOGO), true);
  assert.equal(priceObservationsWritable(lector), false);
  // Primer acceso: cuenta, política y empresa nunca se saltan.
  assert.deepEqual(CRITICAL_BOOTSTRAP_STEPS.filter((step) => bootstrapStepSkipped(CATALOGO, step)), ['folders', 'clients', 'projects', 'quotations', 'quotationLibrary']);
  assert.deepEqual(CRITICAL_BOOTSTRAP_STEPS.filter((step) => bootstrapStepSkipped(EDITOR, step)), []);

  // Vistas: cada una con su módulo; sin acceso, Inicio.
  assert.equal(viewModule('simulator'), 'proposals');
  assert.equal(viewModule('clients-hub'), 'clients');
  assert.equal(viewModule('quotation-library'), 'quotations');
  assert.equal(viewModule('companies-hub'), null);
  for (const view of ['simulator', 'pdf-preview', 'project-hub', 'clients-hub', 'quotations-hub', 'quotation-editor', 'quotation-library'] as const) {
    assert.equal(viewAllowed(view, CATALOGO), false, view);
    assert.equal(allowedView(view, CATALOGO), 'dashboard', view);
    assert.equal(viewAllowed(view, EDITOR), true, view);
  }
  assert.equal(viewAllowed('companies-hub', CATALOGO), true);
  assert.equal(showsModuleLanding(CATALOGO), true);
  assert.equal(showsModuleLanding(EDITOR), false);
  assert.equal(showsModuleLanding(null), false);

  // Navegación del asistente y del cajón: lo que no ve no se ofrece.
  const context = { quotations: true, hasActiveProposal: false, account: CATALOGO };
  assert.deepEqual(homeViewActions(context).map((a) => [a.id, a.label]), [['proposals', 'Inicio'], ['company', 'Empresa'], ['catalog', 'Catálogo'], ['tariffs', 'Tarifas'], ['settings', 'Ajustes']]);
  assert.deepEqual(homeQuickActions(context).map((a) => a.id), ['scan-datasheet', 'scan-price-list']);
  assert.deepEqual(homeViewActions({ ...context, account: EDITOR }).map((a) => a.id), ['proposals', 'simulator', 'pdf-preview', 'quotations', 'clients', 'company', 'catalog', 'settings']);
  assert.deepEqual(homeQuickActions({ ...context, account: EDITOR_SOLO_VER }).map((a) => a.id), ['scan-datasheet', 'scan-price-list', 'proposal-pdf', 'proposal-link'], 'sin Editar no hay «Nueva propuesta»');

  // Sesión: los permisos llegan saneados; un valor inválido se descarta y `can()` usa los del rol.
  assert.deepEqual(readModulePermissions(levels('CATALOGO')), levels('CATALOGO'));
  assert.equal(readModulePermissions({ proposals: 'edit' }), undefined, 'incompleto');
  assert.equal(readModulePermissions({ ...levels('EDITOR'), proposals: 'todo' }), undefined, 'nivel desconocido');
  assert.equal('permissions' in withSessionPermissions({ id: 'u', permissions: 'x' }), false);
  assert.deepEqual(withSessionPermissions({ id: 'u', permissions: levels('LECTOR') }).permissions, levels('LECTOR'));
  assert.equal(permissionsChanged(user('u', 'EDITOR'), EDITOR), false, 'una API vieja sin permisos equivale a los del rol');
  assert.equal(permissionsChanged(EDITOR, EDITOR_SOLO_VER), true);

  // Huella de lo visible: cambia la conversación del asistente solo si un módulo se oculta o vuelve.
  assert.equal(visibilityKey(EDITOR), '');
  assert.equal(visibilityKey(EDITOR_SOLO_VER), '');
  assert.equal(visibilityKey(CATALOGO), 'sin:proposals,quotations,clients');
  const settings = (currentUser: UserProfile) => ({ serverUrl: SERVER, authToken: 't', currentUser, autoSyncEnabled: false, lastSyncTimestamp: null });
  assert.equal(draftOwnerKey(SCOPE, settings(EDITOR), true), draftOwnerKey(SCOPE, settings(EDITOR_SOLO_VER), true));
  assert.notEqual(draftOwnerKey(SCOPE, settings(EDITOR), true), draftOwnerKey(SCOPE, settings(EDITOR_SIN_PROPUESTAS), true));

  // Nube: publicar exige Propuestas = Editar.
  const sync = { ...settings(CATALOGO), serverUrl: SERVER };
  const denied = cloudAccess(sync, { write: 'proposals', online: true });
  assert.equal(denied.ok ? null : denied.reason, 'read_only');
  assert.equal(cloudAccess(sync, { write: 'catalog', online: true }).ok, true);
});

// ── Recorte de la caché ──────────────────────────────────────────────────────────────────────────────────────────────
const stamp = '2026-12-16T10:00:00.000Z';
const project = (id: string, syncStatus: ProjectSimulation['syncStatus']) =>
  ({ ...structuredClone(BENCHMARK_PROJECT), id, organizationId: ORG, syncServerUrl: SERVER, syncStatus, version: 1, updatedAt: stamp }) as unknown as ProjectSimulation;
const quotation = (id: string) => ({ ...emptyQuotationContent('2026-12-16', { projectLabel: id }), id, number: null, organizationId: ORG, version: 1, createdAt: stamp, updatedAt: stamp }) as never;
const client = (id: string) => ({ id, kind: 'company', name: id, organizationId: ORG, version: 1, createdAt: stamp, updatedAt: stamp }) as never;
const change = { revision: 'r', ownerId: 'u-edi', baseVersion: 1 } as never;

function seededCache(): PermissionScopeState {
  const s = store.getState();
  return {
    ...s,
    projects: [project('p-sync', 'synced'), project('p-mia', 'pending'), project('p-choque', 'conflict')],
    activeProjectId: 'p-sync',
    projectDeletionQueue: [{ id: 'p-borrada', scope: SCOPE, baseVersion: 2 } as never, { id: 'p-otra', scope: 'otro|espacio', baseVersion: 1 } as never],
    projectConflicts: { 'p-choque': { scope: SCOPE } as never, 'p-ajeno': { scope: 'otro|espacio' } as never },
    activeConflict: { scope: SCOPE } as never,
    projectSyncCursor: { at: stamp } as never,
    quotations: [quotation('q-sync'), quotation('q-mia')],
    quotationChanges: { 'q-mia': change },
    quotationDeletionQueue: [{ id: 'q-borrada', baseVersion: 1, ownerId: 'u-edi' } as never],
    quotationSyncCursor: stamp as never,
    activeQuotationId: 'q-sync',
    clients: [client('c-sync'), client('c-mio')],
    clientChanges: { 'c-mio': change },
    clientDeletionQueue: [],
    activeClientId: 'c-sync',
    agentActivity: [{ id: 'a1', targetType: 'project', targetId: 'p-sync' } as never, { id: 'a2', targetType: 'equipment', targetId: 'e1' } as never],
    restrictedArchive: {},
  };
}

await section('ModulePermissionsShrink', async () => {
  const before = seededCache();
  const context = { scope: SCOPE, accountId: 'u-edi', now: stamp };
  const lost = applyPermissionScope(before, { ...context, subject: EDITOR_SIN_PROPUESTAS });
  assert.deepEqual(lost.hidden, ['proposals', 'quotations', 'clients']);
  // Sin enviar: 2 propuestas + 1 borrado del espacio, 1 cotización + 1 borrado, 1 cliente.
  assert.equal(lost.archived, 6);
  assert.equal(lost.removed, 3, 'las copias sincronizadas se eliminan');
  const p = lost.patch;
  assert.deepEqual([p.projects, p.activeProjectId, p.projectSyncCursor, p.activeConflict], [[], '', null, null]);
  assert.deepEqual(p.projectDeletionQueue!.map((c) => c.id), ['p-otra'], 'la cola de otro espacio no se toca');
  assert.deepEqual(Object.keys(p.projectConflicts!), ['p-ajeno']);
  assert.deepEqual([p.quotations, p.quotationChanges, p.quotationDeletionQueue, p.activeQuotationId, p.quotationSyncCursor], [[], {}, [], null, null]);
  assert.deepEqual([p.clients, p.clientChanges, p.activeClientId], [[], {}, null]);
  assert.deepEqual(p.agentActivity!.map((entry) => entry.id), ['a2'], 'las instantáneas del agente de propuestas se van');
  const archive = restrictedArchiveOf(p.restrictedArchive, SCOPE, 'u-edi')!;
  assert.deepEqual(archive.proposals!.projects.map((x) => [x.id, x.syncStatus]), [['p-mia', 'pending'], ['p-choque', 'pending']], 'un conflicto vuelve como pendiente');
  assert.deepEqual(archive.proposals!.deletions.map((c) => c.id), ['p-borrada']);
  assert.deepEqual(archive.quotations!.quotations.map((q) => q.id), ['q-mia']);
  assert.deepEqual(archive.clients!.clients.map((c) => c.id), ['c-mio']);
  assert.equal(restrictedCount(archive), 6);
  assert.match(restrictedArchiveText(6), /^6 cambios sin enviar quedaron guardados/);
  assert.equal(restrictedArchiveOf(p.restrictedArchive, SCOPE, 'otra-cuenta'), undefined, 'el apartado es de la cuenta');

  // Idempotente: con la caché ya recortada no cambia nada.
  const after = { ...before, ...p } as PermissionScopeState;
  assert.deepEqual(applyPermissionScope(after, { ...context, subject: EDITOR_SIN_PROPUESTAS }).patch, {});
  // Otra cuenta del mismo espacio no recibe lo apartado.
  assert.equal(applyPermissionScope(after, { ...context, accountId: 'otra-cuenta', subject: EDITOR }).restored, 0);
  // Recupera el acceso: vuelve tal cual y el apartado se vacía.
  const back = applyPermissionScope(after, { ...context, subject: EDITOR });
  assert.equal(back.restored, 6);
  assert.deepEqual(back.patch.projects!.map((x) => x.id), ['p-mia', 'p-choque']);
  assert.deepEqual(back.patch.projectDeletionQueue!.map((c) => c.id).sort(), ['p-borrada', 'p-otra']);
  assert.deepEqual(Object.keys(back.patch.quotationChanges!), ['q-mia']);
  assert.deepEqual(Object.keys(back.patch.clientChanges!), ['c-mio']);
  assert.deepEqual(back.patch.restrictedArchive, {});
  // Editar → Ver no toca la caché: lo pendiente se queda sin enviar, como con un LECTOR.
  assert.deepEqual(applyPermissionScope(before, { ...context, subject: EDITOR_SOLO_VER }).patch, {});
});

// ── Store con red sintética ──────────────────────────────────────────────────────────────────────────────────────────
type Call = { method: string; path: string };
function syntheticServer(accounts: Record<string, () => UserProfile>) {
  const calls: Call[] = [];
  const forbidden = new Set<string>();
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const { pathname: path } = new URL(String(input));
    calls.push({ method: init?.method ?? 'GET', path });
    if (path === '/api/auth/login') {
      const email = JSON.parse(String(init?.body)).email as string;
      const found = Object.values(accounts).map((read) => read()).find((account) => account.email === email)!;
      return json({ success: true, token: `token-${found.id}`, user: found });
    }
    const token = new Headers(init?.headers).get('Authorization')?.replace('Bearer ', '');
    const current = accounts[token!.replace('token-', '')]();
    if (forbidden.has(path)) return json({ error: 'Sin acceso a este módulo.', code: 'module_forbidden' }, 403);
    const list = { success: true, deletedIds: [], serverTimestamp: stamp };
    switch (path) {
      case '/api/auth/me': return json({ success: true, user: current });
      case '/api/organization/features': return json({ organizationId: ORG, version: 1, settings: { ...DEFAULT_FEATURE_SETTINGS, quotations: true } });
      case '/api/organization/profile': return json({ success: true, organizationId: ORG, version: 1, profile: { name: 'Empresa' } });
      case '/api/bootstrap': return json({ success: true });
      case '/api/sync/pull': return json({ ...list, projects: [project('p-nube', 'synced')], count: 1 });
      case '/api/folders': return json({ ...list, folders: [] });
      case '/api/clients': return json({ ...list, clients: [] });
      case '/api/quotations': return json({ ...list, quotations: [] });
      case '/api/quotation-templates': return json({ ...list, templates: [] });
      case '/api/quotation-signatures': return json({ ...list, signatures: [] });
      case '/api/equipment': return json({ ...list, items: [] });
      case '/api/tariffs': return json({ success: true, matrix: null });
      default: return json({ success: true, prices: {}, keys: {}, observations: [] });
    }
  }) as typeof fetch;
  return { calls, forbidden };
}
const signedOut = () => store.setState({ syncSettings: { serverUrl: SERVER, authToken: null, currentUser: null, autoSyncEnabled: false, lastSyncTimestamp: null }, workspaceScope: 'local', organizationWorkspaces: {}, projects: [], accessBootstrap: null, accessBootstrapRun: null });
const settle = () => new Promise((resolve) => setTimeout(resolve, 60));
const PROPOSAL_PATHS = ['/api/sync/pull', '/api/sync/push', '/api/folders', '/api/clients', '/api/quotations', '/api/quotation-templates', '/api/quotation-signatures'];

await section('ModulePermissionsCatalogAccount', async () => {
  const server = syntheticServer({ 'u-cat': () => CATALOGO });
  signedOut();
  assert.equal((await store.getState().loginUser(CATALOGO.email, 'x')).success, true);
  assert.deepEqual(store.getState().syncSettings.currentUser?.permissions, levels('CATALOGO'), 'la sesión guarda los permisos');
  assert.deepEqual(await store.getState().runAccessBootstrap(), { status: 'done' });
  const marks = store.getState().accessBootstrap;
  assert.ok(marks, 'el primer acceso queda marcado');
  await store.getState().syncProjectsWithServer(true);
  await settle();
  assert.deepEqual(server.calls.filter((c) => PROPOSAL_PATHS.includes(c.path)), [], 'nunca pide módulos sin acceso');
  assert.ok(server.calls.some((c) => c.path === '/api/equipment'), 'el catálogo sí');
  assert.ok(server.calls.some((c) => c.path === '/api/tariffs'), 'las tarifas sí');
  // Guardas del store: no crea propuestas.
  const count = store.getState().projects.length;
  store.getState().createNewProject('Prueba');
  assert.equal(store.getState().projects.length, count);
});

await section('ModulePermissionsEditorLosesProposals', async () => {
  let current = EDITOR;
  const server = syntheticServer({ 'u-edi': () => current });
  signedOut();
  assert.equal((await store.getState().loginUser(EDITOR.email, 'x')).success, true);
  // Caché con trabajo sin enviar.
  store.setState({ projects: [project('p-sync', 'synced'), project('p-mia', 'pending')], activeProjectId: 'p-sync', activeView: 'simulator', clients: [client('c-sync')], restrictedArchive: {} });
  current = EDITOR_SIN_PROPUESTAS;
  // La API responde 403 module_forbidden: el cliente vuelve a pedir la sesión y recorta.
  for (const path of PROPOSAL_PATHS) server.forbidden.add(path);
  await store.getState().syncProjectsWithServer(true);
  for (let i = 0; i < 20 && store.getState().projects.length; i++) await settle();
  const s = store.getState();
  assert.deepEqual(s.syncSettings.currentUser?.permissions, EDITOR_SIN_PROPUESTAS.permissions);
  assert.deepEqual([s.projects, s.clients, s.activeProjectId], [[], [], '']);
  assert.equal(restrictedCount(restrictedArchiveOf(s.restrictedArchive, SCOPE, 'u-edi')), 1);
  assert.match(s.syncFeedbackMessage ?? '', /Un cambio sin enviar quedó guardado/);
  // Persistido (oculto) y nunca enviado.
  const saved = JSON.parse(localStorage.getItem('solarsim-pro-storage') ?? '{}').state;
  assert.equal(saved.restrictedArchive[SCOPE]['u-edi'].proposals.projects[0].id, 'p-mia');
  assert.equal(server.calls.filter((c) => c.path === '/api/sync/push').length, 0);

  // Recupera el acceso: lo apartado vuelve.
  current = EDITOR;
  server.forbidden.clear();
  assert.equal((await store.getState().validateSession()).valid, true);
  assert.deepEqual(store.getState().projects.map((x) => x.id).filter((id) => id === 'p-mia'), ['p-mia']);
  assert.deepEqual(store.getState().restrictedArchive, {});
});

/**
 * Una descarga ya autorizada que llega después de que `/me` retirara el módulo no reinstala lo retirado (hallazgo de
 * Codex en #356): la pasada comprueba los permisos vigentes antes de instalar su respuesta.
 */
await section('ModulePermissionsInFlightPullAfterRevoke', async () => {
  const cases: Array<{ path: string; seed: () => void; run: () => Promise<unknown>; reply: () => unknown; left: () => unknown[]; revoked: UserProfile }> = [
    {
      path: '/api/clients',
      seed: () => store.setState({ clients: [client('c-sync')] }),
      run: () => store.getState().syncClientsWithServer(),
      reply: () => ({ success: true, deletedIds: [], serverTimestamp: stamp, clients: [client('c-sync'), client('c-nube')] }),
      left: () => store.getState().clients,
      revoked: EDITOR_SIN_PROPUESTAS,
    },
    {
      path: '/api/sync/pull',
      seed: () => store.setState({ projects: [project('p-sync', 'synced')] }),
      run: () => store.getState().syncProjectsWithServer(true),
      reply: () => ({ success: true, deletedIds: [], serverTimestamp: stamp, projects: [project('p-sync', 'synced'), project('p-nube', 'synced')], count: 2 }),
      left: () => store.getState().projects,
      revoked: EDITOR_SIN_PROPUESTAS,
    },
    {
      path: '/api/equipment',
      seed: () => store.setState({ equipmentCatalog: [] }),
      run: () => store.getState().syncEquipmentWithServer(),
      reply: () => ({ success: true, deletedIds: [], serverTimestamp: stamp, items: [{ id: 'eq-nube', type: 'PANEL', brand: 'X', model: 'Y', organizationId: ORG, version: 1 }] }),
      left: () => store.getState().equipmentCatalog.filter((item) => item.id === 'eq-nube'),
      revoked: user('u-edi', 'EDITOR', levels('EDITOR', { proposals: 'none', quotations: 'none', clients: 'none', catalog: 'none' })),
    },
  ];
  for (const c of cases) {
    let current = EDITOR;
    syntheticServer({ 'u-edi': () => current });
    signedOut();
    assert.equal((await store.getState().loginUser(EDITOR.email, 'x')).success, true);
    await settle();
    store.setState({ restrictedArchive: {} });
    c.seed();
    const base = globalThis.fetch;
    let release: () => void = () => undefined;
    let held = false;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (new URL(String(input)).pathname === c.path && !held) {
        held = true;
        await gate;
        return json(c.reply());
      }
      return base(input, init);
    }) as typeof fetch;
    const pass = c.run();
    for (let i = 0; i < 50 && !held; i++) await new Promise((resolve) => setTimeout(resolve, 5));
    assert.ok(held, `${c.path}: la descarga quedó en vuelo`);
    // `/me` retira el módulo mientras la descarga sigue en vuelo.
    current = c.revoked;
    assert.equal((await store.getState().validateSession()).valid, true);
    assert.deepEqual(c.left(), [], `${c.path}: la caché se vacía al retirar el permiso`);
    release();
    await pass.catch(() => undefined);
    await settle();
    assert.deepEqual(c.left(), [], `${c.path}: la respuesta en vuelo no reinstala lo retirado`);
    globalThis.fetch = base;
  }
});

await section('ModulePermissionsStoreGuards', async () => {
  const lector = user('u-lec', 'LECTOR', levels('LECTOR'));
  store.setState({ syncSettings: { serverUrl: SERVER, authToken: 't', currentUser: lector, autoSyncEnabled: false, lastSyncTimestamp: null }, workspaceScope: SCOPE, projects: [project('p1', 'synced'), { ...project('p2', 'synced'), isDeleted: true }], activeProjectId: 'p1' });
  const snapshot = () => JSON.stringify(store.getState().projects);
  const before = snapshot();
  const s = store.getState();
  s.moveToTrash('p1');
  s.restoreProject('p2');
  s.duplicateProject('p1');
  s.updateProjectById('p1', () => ({ name: 'Cambiado' }) as Partial<ProjectSimulation>);
  s.setProjectStatus('p1', 'Final');
  assert.equal(snapshot(), before, 'LECTOR no cambia propuestas desde el store');
  // Con Editar, el estado de una propuesta en la papelera tampoco cambia.
  store.setState({ syncSettings: { ...store.getState().syncSettings, currentUser: EDITOR } });
  const trashed = JSON.stringify(store.getState().projects.find((x) => x.id === 'p2'));
  store.getState().setProjectStatus('p2', 'Final');
  assert.equal(JSON.stringify(store.getState().projects.find((x) => x.id === 'p2')), trashed);
});

finish();
