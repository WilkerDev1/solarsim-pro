/**
 * Bloqueo de propuestas en el cliente (ADR 0016, P7): guardas del store, reconciliación del `lock` del servidor, opciones
 * de un conflicto `proposal_locked`, intenciones de las herramientas de agentes y la acción de bloquear con transporte
 * sintético. Ninguna prueba sale a la red: `globalThis.fetch` lo define cada sección.
 */
import assert from 'node:assert/strict';
import { featureScope } from '../../shared/applicationFeatures';
import { effectivePermissions, PROPOSAL_LOCKED_MESSAGE } from '../../shared/permissions';
import type { ProposalLock } from '../../shared/projectLock';
import { BENCHMARK_PROJECT } from '../engine/referenceCase';
import { useSimulationStore as store } from '../store/useSimulationStore';
import { SyncService } from '../services/syncService';
import { acknowledgeProjectPush, reconcilePulledProjects } from '../store/sync/projectReconciliation';
import { conflictChoiceIds } from '../store/sync/conflictChoices';
import { canEditDocument } from '../components/pdf/editor/documentEditorState';
import { canEditCommercial } from '../features/proposals/commercial';
import { proposalLockNotice, withoutLock } from '../features/proposals/proposalLock';
import { requireEditableProject } from '../features/agentTools/nativeTools';
import { PROPOSAL_TOOL_HANDLERS } from '../features/agentTools/proposalTools';
import { assistantOwner } from '../features/assistant/tools';
import { historyEntrySummary } from '../features/projectHistory/describeHistory';
import type { ProjectConflictInfo, ProjectSimulation, UserProfile } from '../types';
import { section, finish, resetEachSection, restoreEachSection } from './support/testKitA';

resetEachSection(store);
restoreEachSection(SyncService);

const SERVER = 'https://api.bloqueo.invalid';
const ORG = 'org-bloqueo';
const SCOPE = featureScope(SERVER, ORG);
const stamp = '2026-12-16T10:00:00.000Z';
const LOCK: ProposalLock = { lockedAt: '2026-12-16T12:30:00.000Z', lockedById: 'u-adm', lockedByName: 'Ana Admin' };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const user = (id: string, role: UserProfile['role']): UserProfile =>
  ({ id, name: id, email: `${id}@bloqueo.invalid`, role, organizationId: ORG, permissions: effectivePermissions({ role }) }) as UserProfile;
const ADMIN = user('u-adm', 'ADMIN');
const EDITOR = user('u-edi', 'EDITOR');
const project = (id: string, extra: Partial<ProjectSimulation> = {}) =>
  ({ ...structuredClone(BENCHMARK_PROJECT), id, organizationId: ORG, syncServerUrl: SERVER, syncStatus: 'synced', version: 3, baseVersion: 3, updatedAt: stamp, ...extra }) as unknown as ProjectSimulation;
const signIn = (account: UserProfile, projects: ProjectSimulation[], activeProjectId = projects[0]?.id ?? '') =>
  store.setState({
    syncSettings: { serverUrl: SERVER, authToken: `token-${account.id}`, currentUser: account, autoSyncEnabled: false, lastSyncTimestamp: null },
    workspaceScope: SCOPE, projects, activeProjectId, activeView: 'simulator', projectConflicts: {}, activeConflict: null,
  });
const find = (id: string) => store.getState().projects.find((p) => p.id === id)!;
const content = (id: string) => { const { commercial: _c, updatedAt: _u, lastModifiedAt: _l, lastModifiedBy: _b, syncStatus: _s, ...rest } = find(id); return JSON.stringify(rest); };

await section('ProposalLockPure', async () => {
  const locked = project('p', { lock: LOCK });
  // Documento y comercial: el bloqueo frena el contenido a un EDITOR, no a un ADMIN ni el seguimiento comercial.
  assert.equal(canEditDocument({ project: locked, user: EDITOR }), false);
  assert.equal(canEditDocument({ project: locked, user: ADMIN }), true);
  assert.equal(canEditDocument({ project: locked, user: null }), true, 'modo local: sin restricción');
  const session = { serverUrl: SERVER, authToken: 't', currentUser: EDITOR, autoSyncEnabled: false, lastSyncTimestamp: null };
  assert.equal(canEditCommercial(locked, session), true);
  // Aviso discreto: quién y cuándo, y qué se puede hacer.
  const notice = proposalLockNotice(locked, EDITOR)!;
  assert.equal(notice.editable, false);
  assert.match(notice.title, /Bloqueada por Ana Admin el 16\/12\/2026/);
  assert.match(notice.detail, /seguimiento comercial/);
  const readerNotice = proposalLockNotice(locked, user('u-read', 'LECTOR'))!;
  assert.doesNotMatch(readerNotice.detail, /registrar seguimiento|publicar el enlace|crear una cotización/);
  assert.match(readerNotice.detail, /exportar el PDF/);
  assert.equal(proposalLockNotice(locked, ADMIN)!.editable, true);
  assert.match(proposalLockNotice(locked, ADMIN)!.detail, /administrador/);
  assert.equal(proposalLockNotice(project('q'), EDITOR), null);
  // Una copia nunca hereda el bloqueo.
  assert.equal('lock' in withoutLock(locked), false);
  // Opciones de conflicto: nunca sobrescribir una bloqueada.
  assert.deepEqual(conflictChoiceIds('proposal_locked', false), ['fork', 'accept_server']);
  assert.deepEqual(conflictChoiceIds('version_conflict', false), ['fork', 'accept_server', 'keep_local']);
  assert.deepEqual(conflictChoiceIds('deleted', false), ['fork']);
  assert.deepEqual(conflictChoiceIds('proposal_locked', true), ['accept_server']);
  // Historial: entradas propias del bloqueo.
  assert.equal(historyEntrySummary({ kind: 'locked' } as never), 'Propuesta bloqueada');
  assert.equal(historyEntrySummary({ kind: 'unlocked' } as never), 'Propuesta desbloqueada');
});

await section('ProposalLockStoreGuards', async () => {
  signIn(EDITOR, [project('p1', { lock: LOCK }), project('p2', { lock: LOCK, isDeleted: true, deletedAt: stamp })], 'p1');
  const before = content('p1');
  const s = store.getState();
  s.updateClient({ name: 'Cambiado' });
  s.updateSpecs({ saleMarginMultiplier: 9 });
  s.updateMonthlyConsumption(0, 99999);
  s.updateDocumentCustomization({ introText: 'otro' } as never);
  s.setDocumentLayout({ themeId: 'dark' } as never);
  assert.equal(s.updateProjectById('p1', (p) => ({ client: { ...p.client, name: 'Otro' } })), false);
  assert.equal(s.setDerivedAnnexes('p1', []), false);
  s.setProjectStatus('p1', 'Final');
  s.moveToTrash('p1');
  const edit = s.commitProjectEdits('p1', [{ path: 'specs.saleMarginMultiplier', value: 2 }] as never, { source: 'assistant' } as never);
  assert.equal(edit.ok, false);
  assert.equal(edit.ok === false && edit.errors[0].message, PROPOSAL_LOCKED_MESSAGE);
  assert.equal(content('p1'), before, 'el contenido de una bloqueada no cambia para un EDITOR');
  assert.equal(find('p1').syncStatus, 'synced', 'ni queda pendiente');
  assert.equal(store.getState().saveFeedbackMessage, PROPOSAL_LOCKED_MESSAGE, 'mandarla a la papelera avisa del bloqueo');
  // Lo comercial sí, y queda pendiente de subir.
  assert.equal(s.setProposalCommercialState('p1', { status: 'approved' }).success, true);
  assert.equal(find('p1').commercial?.status, 'approved');
  assert.equal(s.addProposalCommercialReport('p1', { status: 'approved', note: 'Firmó' }, false).success, true);
  assert.equal(find('p1').commercial?.reports?.at(-1)?.note, 'Firmó');
  assert.equal(find('p1').syncStatus, 'pending');
  assert.deepEqual(find('p1').lock, LOCK, 'el bloqueo sigue');
  // En la papelera y bloqueada: un EDITOR no la recupera ni la borra.
  s.restoreProject('p2');
  s.hardDeleteProject('p2');
  assert.equal(find('p2').isDeleted, true);
  // Duplicar crea una propuesta sin bloqueo, editable.
  const copyId = s.duplicateProject('p1', { activate: false })!;
  assert.ok(copyId);
  assert.equal(find(copyId).lock, undefined);
  assert.equal(store.getState().updateProjectById(copyId, (p) => ({ client: { ...p.client, name: 'Copia editada' } })), true);
  // Un ADMIN sí edita la bloqueada.
  signIn(ADMIN, [project('p1', { lock: LOCK })], 'p1');
  store.getState().updateSpecs({ saleMarginMultiplier: 1.5 });
  assert.equal(find('p1').specs.saleMarginMultiplier, 1.5);
  assert.deepEqual(find('p1').lock, LOCK);
});

await section('ProposalLockReconciliation', async () => {
  const local = [
    project('pend', { syncStatus: 'pending', folderId: 'carpeta-nueva' }),
    project('conf', { syncStatus: 'conflict', lock: LOCK }),
    project('sync', { lock: LOCK }),
  ];
  const remote = [project('pend', { version: 4, lock: LOCK }), project('conf', { version: 4 }), project('sync', { version: 4 })];
  const next = reconcilePulledProjects(local, remote, [], new Set(), SERVER, ORG);
  const by = (id: string) => next.find((p) => p.id === id)!;
  assert.deepEqual(by('pend').lock, LOCK, 'una copia pendiente aprende el bloqueo del servidor');
  assert.equal(by('pend').syncStatus, 'pending', 'y conserva su cambio sin enviar');
  assert.equal(by('pend').folderId, 'carpeta-nueva');
  assert.equal(by('conf').lock, undefined, 'una copia en conflicto pierde el bloqueo que el servidor quitó');
  assert.equal('lock' in by('conf'), false);
  assert.equal(by('sync').lock, undefined, 'una sincronizada toma el del servidor');
  // El acuse de un push: el documento confirmado manda también en el bloqueo (aquí, ya no lo hay).
  const sent = project('ack', { syncStatus: 'pending', lock: LOCK });
  const confirmed = project('ack', { version: 4, baseVersion: 4 });
  const ack = acknowledgeProjectPush([sent], [sent], [{ id: 'ack', status: 'updated', version: 4, project: confirmed } as never], SERVER, ORG);
  assert.equal('lock' in ack.projects[0], false);
  assert.equal(ack.projects[0].syncStatus, 'synced');
});

await section('ProposalLockConflict', async () => {
  // Un push de contenido sobre una bloqueada vuelve como conflicto `proposal_locked` con la versión del servidor.
  const server = project('p1', { version: 4, baseVersion: 4, lock: LOCK });
  const local = project('p1', { syncStatus: 'pending', specs: { ...BENCHMARK_PROJECT.specs, saleMarginMultiplier: 3 } });
  signIn(EDITOR, [local], 'p1');
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const { pathname } = new URL(String(input));
    if (pathname === '/api/sync/pull') return json({ success: true, projects: [], deletedIds: [], serverTimestamp: stamp, count: 0 });
    if (pathname === '/api/sync/push') return json({ success: true, results: [{ id: 'p1', status: 'conflict', reason: 'proposal_locked', serverVersion: 4, serverProject: server }] });
    return json({ success: true, folders: [], clients: [], quotations: [], templates: [], signatures: [], items: [], deletedIds: [], matrix: null, prices: {}, observations: [] });
  }) as typeof fetch;
  await store.getState().syncProjectsWithServer(true);
  const conflict = store.getState().projectConflicts[`${SCOPE}|p1`];
  assert.equal(conflict?.reason, 'proposal_locked');
  assert.deepEqual(conflict.serverProject.lock, LOCK);
  store.getState().setActiveConflict(conflict);
  // «Enviar mis cambios» no existe para una bloqueada.
  store.getState().resolveConflict('keep_local');
  assert.equal(find('p1').syncStatus, 'conflict');
  assert.ok(store.getState().projectConflicts[`${SCOPE}|p1`]);
  // «Guardar una copia»: la original vuelve a la de la nube (bloqueada) y la copia, sin bloqueo, lleva el cambio.
  store.getState().resolveConflict('fork');
  assert.deepEqual(find('p1').lock, LOCK);
  assert.equal(find('p1').syncStatus, 'synced');
  const copy = store.getState().projects.find((p) => p.id !== 'p1')!;
  assert.equal(copy.lock, undefined);
  assert.equal(copy.specs.saleMarginMultiplier, 3);
  assert.equal(copy.syncStatus, 'pending');
});

await section('ProposalLockAgentIntents', async () => {
  signIn(EDITOR, [project('p1', { lock: LOCK })], 'p1');
  assert.throws(() => requireEditableProject('p1', 'edit'), (error: Error) => error.message === PROPOSAL_LOCKED_MESSAGE);
  assert.throws(() => requireEditableProject('p1', 'trash'), (error: Error) => error.message === PROPOSAL_LOCKED_MESSAGE);
  assert.equal(requireEditableProject('p1', 'commercial').id, 'p1');
  assert.equal(requireEditableProject('p1', 'linkClient').id, 'p1');
  assert.equal(requireEditableProject('p1', 'share').id, 'p1');
  // Una acción preparada antes del bloqueo se vuelve a comprobar al confirmarla.
  signIn(EDITOR, [project('p1')], 'p1');
  const ctx = { source: 'app-assistant' as const, owner: assistantOwner() };
  const prepared = await PROPOSAL_TOOL_HANDLERS.set_proposal_status({ id: 'p1', status: 'Final' }, ctx);
  store.setState((s) => ({ projects: s.projects.map((p) => (p.id === 'p1' ? { ...p, lock: LOCK } : p)) }));
  assert.throws(() => prepared.plan!.execute(), (error: Error) => error.message === PROPOSAL_LOCKED_MESSAGE);
  assert.equal(find('p1').status, BENCHMARK_PROJECT.status);
  // Lo comercial preparado igual pasa.
  const commercial = await PROPOSAL_TOOL_HANDLERS.set_commercial_status({ id: 'p1', status: 'approved' }, ctx);
  commercial.plan!.execute();
  assert.equal(find('p1').commercial?.status, 'approved');
});

await section('ProposalLockAction', async () => {
  const calls: { method: string; path: string; body?: unknown }[] = [];
  let serverVersion = 5;
  let serverLock: ProposalLock | undefined;
  const serverCopy = () => project('p1', { version: serverVersion, baseVersion: serverVersion, ...(serverLock ? { lock: serverLock } : {}) });
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const { pathname } = new URL(String(input));
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, path: pathname, body });
    if (pathname === '/api/projects/p1/lock') {
      if (body.baseVersion !== serverVersion) return json({ error: 'La propuesta cambió. Consulta la versión actual.', serverVersion, serverProject: serverCopy() }, 409);
      serverVersion++;
      serverLock = body.locked ? { ...LOCK, lockedAt: '2026-12-16T15:00:00.000Z' } : undefined;
      return json({ success: true, version: serverVersion, project: serverCopy() });
    }
    if (pathname === '/api/projects/p1') return json({ success: true, project: serverCopy() });
    return json({ error: 'ruta inesperada' }, 500);
  }) as typeof fetch;

  // Un EDITOR no puede: ni siquiera llama a la API.
  signIn(EDITOR, [project('p1', { version: 5, baseVersion: 5 })], 'p1');
  const refused = await store.getState().setProposalLock('p1', true);
  assert.equal(refused.success, false);
  assert.match(refused.error ?? '', /administrador/);
  assert.equal(calls.length, 0);

  // ADMIN con la versión al día: bloquea y la propuesta local queda con el bloqueo y la versión nueva, sincronizada.
  signIn(ADMIN, [project('p1', { version: 5, baseVersion: 5 })], 'p1');
  assert.deepEqual(await store.getState().setProposalLock('p1', true), { success: true });
  assert.deepEqual(calls.at(-1), { method: 'PUT', path: '/api/projects/p1/lock', body: { locked: true, baseVersion: 5 } });
  assert.equal(find('p1').lock?.lockedByName, 'Ana Admin');
  assert.equal(find('p1').version, 6);
  assert.equal(find('p1').baseVersion, 6);
  assert.equal(find('p1').syncStatus, 'synced');

  // La copia local quedó atrás (otro cambió la nube): recarga la versión actual y reintenta una vez.
  serverVersion = 9;
  calls.length = 0;
  assert.deepEqual(await store.getState().setProposalLock('p1', false), { success: true });
  assert.deepEqual(calls.map((c) => `${c.method} ${c.path}`), ['PUT /api/projects/p1/lock', 'GET /api/projects/p1', 'PUT /api/projects/p1/lock']);
  assert.equal(find('p1').lock, undefined);
  assert.equal(find('p1').version, 10);

  // 403 admin_only (el rol cambió en el servidor): el mensaje de la API llega tal cual.
  globalThis.fetch = (async () => json({ error: 'Solo un administrador bloquea o desbloquea propuestas.', code: 'admin_only' }, 403)) as typeof fetch;
  const forbidden = await store.getState().setProposalLock('p1', true);
  assert.equal(forbidden.success, false);
  assert.match(forbidden.error ?? '', /Solo un administrador/);
  assert.equal(find('p1').lock, undefined);
});

finish();
