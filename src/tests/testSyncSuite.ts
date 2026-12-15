// Suite consolidada «Sync». Cada sección es una suite original (su nombre) con todas sus comprobaciones; el kit
// restaura store, fetch y localStorage entre secciones.
import { isolateStore, section, suite } from './support/testKitB';
import assert from 'node:assert/strict';
import { featureScope } from '../../shared/applicationFeatures';
import { DEFAULT_EQUIPMENT_CATALOG } from '../data/defaultEquipmentCatalog';
import { BENCHMARK_PROJECT } from '../engine/referenceCase';
import { ClientSyncService } from '../services/clientSyncService';
import { SyncService, SyncPushOutcome, fetchWithSessionRetry } from '../services/syncService';
import { hydrateSimulationStore } from '../store/persistence/hydrateSimulationStore';
import { serializeSimulationStore } from '../store/persistence/serializeSimulationStore';
import { acknowledgeQueuedProjectDeletions, createProjectDeletion } from '../store/sync/projectDeletion';
import { projectDifferences, contentEqual } from '../store/sync/projectDifferences';
import { restoreProjectContent } from '../store/sync/projectMutation';
import { acknowledgeProjectPush, reconcilePulledProjects } from '../store/sync/projectReconciliation';
import { useSimulationStore as store, useSimulationStore } from '../store/useSimulationStore';
import type { ProjectSimulation, ProjectFolder } from '../types';
import type { ClientRecord } from '../types/client';
import { createProjectId } from '../utils/projectId';

const done = suite('Sync');
isolateStore(useSimulationStore);

await section('OfflineClientSync', async () => {
  const serverUrl = 'https://offline-clients.invalid';
  const user = { id: 'owner', name: 'QA', email: 'qa@example.invalid', role: 'EDITOR' as const, organizationId: 'qa-org' };
  const record = (id: string, name: string, version: number, extra: Partial<ClientRecord> = {}): ClientRecord => ({
    id, name, kind: 'persona', taxId: '', phone: '', email: '', address: '', province: '', notes: '',
    organizationId: user.organizationId, createdById: user.id, createdBy: user.name,
    version, baseVersion: version, createdAt: '2026-10-01T00:00:00.000Z', updatedAt: '2026-10-01T00:00:00.000Z', ...extra,
  });
  let remote = new Map<string, ClientRecord>([['client-a', record('client-a', 'Cliente A', 1)]]);
  let deletedIds = ['client-gone'];
  let online = true;
  let failPutFor: string | null = null;
  const calls: string[] = [];
  const json = (value: unknown, status = 200) => Response.json(value, { status });
  ClientSyncService.setTransportFactory((url, token) => async (path, init = {}) => {
    assert.equal(url, serverUrl, 'Only the session server');
    assert.equal(token(), 'synthetic');
    const method = init.method || 'GET';
    calls.push(`${method} ${path}`);
    if (!online) throw new Error('Sin conexión');
    if (method === 'GET') return json({ success: true, clients: [...remote.values()], deletedIds });
    const id = decodeURIComponent(path.slice(1).split('?')[0]);
    const current = remote.get(id);
    if (method === 'DELETE') {
      const baseVersion = Number(new URLSearchParams(path.split('?')[1]).get('baseVersion'));
      if (!current) return json({ error: 'Cliente no encontrado' }, 404);
      if (current.version !== baseVersion) return json({ error: 'conflicto', client: current }, 409);
      remote.delete(id);
      deletedIds = [...deletedIds, id];
      return json({ success: true });
    }
    if (id === failPutFor) throw new Error('Conexión interrumpida');
    const body = JSON.parse(String(init.body));
    if (deletedIds.includes(id) || (current ? body.baseVersion !== current.version : body.baseVersion !== 0))
      return json({ error: 'conflicto', client: current ?? null }, 409);
    const saved = record(id, body.name, (current?.version ?? 0) + 1, { phone: body.phone ?? '', taxId: body.taxId ?? '' });
    remote.set(id, saved);
    return json({ success: true, client: saved });
  });
  const proposal = (id: string, clientId?: string): ProjectSimulation => ({
    ...structuredClone(BENCHMARK_PROJECT), id, clientId, organizationId: user.organizationId, syncServerUrl: serverUrl,
    version: 1, baseVersion: 1, syncStatus: 'pending',
  });
  try {
    store.getState().setSyncSettings({ serverUrl, currentUser: user, authToken: 'synthetic', autoSyncEnabled: false, lastSyncTimestamp: null });
    store.setState({ clients: [], clientChanges: {}, clientDeletionQueue: [], projects: [{ ...proposal('p-gone', 'client-gone'), syncStatus: 'synced' as const }, proposal('p-kept', 'client-a')] });
    // Pull: server records replace the list and links to deleted clients are dropped locally.
    assert.equal((await store.getState().syncClientsWithServer()).success, true);
    assert.deepEqual(store.getState().clients.map((c) => c.id), ['client-a']);
    assert.equal(store.getState().projects.find((p) => p.id === 'p-gone')!.clientId, undefined);
    assert.equal(store.getState().projects.find((p) => p.id === 'p-gone')!.baseVersion, 1, 'Synced copies keep their confirmed version until the project pull delivers the server revision');
    assert.equal(store.getState().projects.find((p) => p.id === 'p-kept')!.clientId, 'client-a');
    // Offline creation is durable and published once the connection returns.
    online = false;
    const offline = store.getState().createClientRecord({ name: 'Cliente sin conexión', phone: '809-555-0000' });
    assert.ok(offline.ok);
    const offlineId = offline.client.id;
    const failed = await store.getState().syncClientsWithServer();
    assert.equal(failed.success, false);
    assert.ok(store.getState().clientSyncFeedback);
    await store.persist.rehydrate();
    assert.ok(store.getState().clients.some((c) => c.id === offlineId));
    assert.equal(store.getState().clientChanges[offlineId].baseVersion, 0);
    online = true;
    calls.length = 0;
    assert.equal((await store.getState().syncClientsWithServer()).success, true);
    assert.deepEqual(calls, ['GET ', `PUT /${encodeURIComponent(offlineId)}`]);
    assert.equal(store.getState().clientChanges[offlineId], undefined);
    assert.equal(store.getState().clients.find((c) => c.id === offlineId)!.version, 1);
    assert.equal(store.getState().clientSyncFeedback, null);
    // A partial failure keeps each acknowledged version: later edits do not conflict with this device's own write.
    const first = store.getState().createClientRecord({ name: 'Primero en cola' });
    const second = store.getState().createClientRecord({ name: 'Segundo en cola' });
    assert.ok(first.ok && second.ok);
    failPutFor = second.client.id;
    assert.equal((await store.getState().syncClientsWithServer()).success, false);
    failPutFor = null;
    const acknowledged = store.getState().clients.find((c) => c.id === first.client.id)!;
    assert.equal(acknowledged.version, 1);
    assert.equal(acknowledged.baseVersion, 1);
    assert.equal(store.getState().clientChanges[first.client.id], undefined);
    store.getState().updateClientRecord(first.client.id, { phone: '809-555-1111' });
    assert.equal(store.getState().clientChanges[first.client.id].baseVersion, 1);
    assert.equal((await store.getState().syncClientsWithServer()).success, true);
    assert.equal(remote.get(first.client.id)!.version, 2);
    assert.ok(remote.has(second.client.id));
    // A lost creation receipt with identical content is acknowledged without a second write.
    const lost = store.getState().createClientRecord({ name: 'Recibo perdido' });
    assert.ok(lost.ok);
    remote.set(lost.client.id, record(lost.client.id, 'Recibo perdido', 1));
    calls.length = 0;
    assert.equal((await store.getState().syncClientsWithServer()).success, true);
    assert.deepEqual(calls, ['GET ']);
    // A recovered receipt is installed when it is acknowledged: a later PUT that throws in the same pass cannot orphan it.
    const recovered = store.getState().createClientRecord({ name: 'Recibo recuperado' });
    const crashing = store.getState().createClientRecord({ name: 'Falla después' });
    assert.ok(recovered.ok && crashing.ok);
    remote.set(recovered.client.id, record(recovered.client.id, 'Recibo recuperado', 1));
    failPutFor = crashing.client.id;
    assert.equal((await store.getState().syncClientsWithServer()).success, false);
    failPutFor = null;
    const installed = store.getState().clients.find((c) => c.id === recovered.client.id)!;
    assert.equal(installed.version, 1, 'The recovered client carries the server version');
    assert.equal(installed.baseVersion, 1);
    assert.equal(installed.updatedAt, '2026-10-01T00:00:00.000Z');
    assert.equal(store.getState().clientChanges[recovered.client.id], undefined);
    store.getState().updateClientRecord(recovered.client.id, { phone: '809-555-2222' });
    assert.equal(store.getState().clientChanges[recovered.client.id].baseVersion, 1);
    assert.equal((await store.getState().syncClientsWithServer()).success, true, 'No CAS conflict against its own creation');
    assert.equal(remote.get(recovered.client.id)!.version, 2);
    assert.equal(remote.get(recovered.client.id)!.phone, '809-555-2222');
    // Concurrent edits conflict through CAS; the user chooses which version survives.
    remote.set('client-a', record('client-a', 'Cliente A (otro equipo)', 2));
    store.getState().updateClientRecord('client-a', { name: 'Cliente A (local)' });
    assert.equal((await store.getState().syncClientsWithServer()).success, false);
    assert.equal(store.getState().clientChanges['client-a'].serverClient?.name, 'Cliente A (otro equipo)');
    assert.match(store.getState().clientSyncFeedback!, /cliente/i);
    store.getState().resolveClientConflict('client-a', 'keep_local');
    assert.equal(store.getState().clientChanges['client-a'].baseVersion, 2);
    assert.equal((await store.getState().syncClientsWithServer()).success, true);
    assert.equal(remote.get('client-a')!.name, 'Cliente A (local)');
    assert.equal(remote.get('client-a')!.version, 3);
    remote.set('client-a', record('client-a', 'Servidor gana', 4));
    store.getState().updateClientRecord('client-a', { name: 'Se descarta' });
    await store.getState().syncClientsWithServer();
    store.getState().resolveClientConflict('client-a', 'accept_server');
    assert.equal(store.getState().clients.find((c) => c.id === 'client-a')!.name, 'Servidor gana');
    assert.equal(store.getState().clientChanges['client-a'], undefined);
    // Deletions use the acknowledged version; a stale deletion restores the server record for review.
    // Published clients are unlinked only once the server confirms the deletion.
    store.setState((s) => ({ projects: [...s.projects, proposal('p-offline', offlineId)] }));
    store.getState().deleteClientRecord(offlineId);
    assert.equal(store.getState().projects.find((p) => p.id === 'p-offline')!.clientId, offlineId);
    remote.set('client-a', record('client-a', 'Servidor gana', 5));
    store.getState().deleteClientRecord('client-a');
    assert.equal((await store.getState().syncClientsWithServer()).success, false);
    assert.equal(store.getState().projects.find((p) => p.id === 'p-offline')!.clientId, undefined, 'Confirmed deletion unlinks');
    assert.equal(store.getState().projects.find((p) => p.id === 'p-kept')!.clientId, 'client-a', 'A rejected deletion keeps its links');
    assert.ok(!remote.has(offlineId));
    assert.ok(!store.getState().clients.some((c) => c.id === offlineId));
    assert.equal(store.getState().clients.find((c) => c.id === 'client-a')!.version, 5, 'Stale deletion is not applied blindly');
    assert.deepEqual(store.getState().clientDeletionQueue, []);
    assert.ok(store.getState().clientChanges['client-a'].serverClient);
    // A member demoted to reader can still discard local work in favour of the server record, never keep it.
    store.getState().setSyncSettings({ currentUser: { ...user, role: 'LECTOR' } });
    store.getState().resolveClientConflict('client-a', 'keep_local');
    assert.ok(store.getState().clientChanges['client-a'].serverClient);
    store.getState().resolveClientConflict('client-a', 'accept_server');
    assert.equal(store.getState().clientChanges['client-a'], undefined);
    store.getState().setSyncSettings({ currentUser: user });
    // Never-published clients are deleted locally without a server request.
    online = false;
    const draft = store.getState().createClientRecord({ name: 'Borrador' });
    assert.ok(draft.ok);
    store.getState().deleteClientRecord(draft.client.id);
    online = true;
    calls.length = 0;
    assert.equal((await store.getState().syncClientsWithServer()).success, true);
    assert.deepEqual(calls, ['GET ']);
    assert.deepEqual(store.getState().clientDeletionQueue, []);
    // A session change during a pass discards its results.
    remote.set('client-late', record('client-late', 'Tardío', 1));
    const pass = store.getState().syncClientsWithServer();
    store.setState({ sessionGeneration: store.getState().sessionGeneration + 1 });
    assert.equal((await pass).success, false);
    assert.ok(!store.getState().clients.some((c) => c.id === 'client-late'));
    // Project sync runs the client pass right after folders; client errors do not block proposals.
    const order: string[] = [];
    store.setState({
      syncFoldersWithServer: async () => { order.push('folders'); return { success: true, message: 'ok' }; },
      syncClientsWithServer: async () => { order.push('clients'); return { success: false, message: 'Sin conexión' }; },
      syncEquipmentWithServer: async () => ({ success: true, message: 'Synthetic' }),
      syncOrganizationCompanyProfile: async () => ({ success: true }),
      projects: [],
    });
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (input) => {
      order.push('pull');
      assert.ok(new URL(String(input)).pathname.endsWith('/api/sync/pull'));
      return json({ success: true, projects: [], deletedIds: [] });
    };
    try {
      const result = await store.getState().syncProjectsWithServer();
      assert.equal(result.success, true);
      assert.match(result.message, /clientes/i);
    } finally {
      globalThis.fetch = originalFetch;
    }
    assert.deepEqual(order.slice(0, 3), ['folders', 'clients', 'pull']);
  } finally {
    ClientSyncService.setTransportFactory(null);
  }
});

await section('OfflineFolderSync', async () => {
  const serverUrl = 'https://offline-folders.invalid';
  const user = { id: 'owner', name: 'QA', email: 'qa@example.invalid', role: 'ADMIN' as const, organizationId: 'qa-org' };
  const folder: ProjectFolder = { id: 'shared', name: 'Vendidas', hideFromGeneral: true, visibility: 'public', organizationId: user.organizationId, createdById: user.id, createdAt: '2026-10-01', version: 1, baseVersion: 1 };
  let remote: ProjectSimulation = { ...structuredClone(BENCHMARK_PROJECT), id: 'offline-proposal', folderId: folder.id, organizationId: user.organizationId, syncServerUrl: serverUrl, version: 1, baseVersion: 1, syncStatus: 'synced' };
  const original = store.getState();
  const originalFetch = globalThis.fetch;
  let online = true;
  let pushes = 0;
  const json = (value: unknown, status = 200) => Response.json(value, { status });
  try {
    globalThis.fetch = async (input, init) => {
      assert.ok(String(input).startsWith(serverUrl), 'Only synthetic transport');
      if (!online) throw new Error('Sin conexión');
      if (String(input).endsWith('/api/folders')) return json({ success: true, folders: [folder], deletedIds: [] });
      if (new URL(String(input)).pathname.endsWith('/api/sync/pull')) return json({ success: true, projects: [remote], deletedIds: [] });
      if (new URL(String(input)).pathname.endsWith('/api/sync/push')) {
        pushes++;
        const submitted = JSON.parse(String(init?.body)).projects[0];
        if (submitted.baseVersion !== remote.version) return json({ success: true, results: [{ id: remote.id, status: 'conflict', reason: 'version_conflict', serverVersion: remote.version, serverProject: remote }] });
        remote = { ...submitted, version: remote.version! + 1, baseVersion: remote.version! + 1, syncStatus: 'synced' };
        return json({ success: true, results: [{ id: remote.id, status: 'updated', version: remote.version, project: remote }] });
      }
      throw new Error(`Unexpected request: ${input}`);
    };
    store.getState().setSyncSettings({ serverUrl, currentUser: user, authToken: 'synthetic', autoSyncEnabled: false, lastSyncTimestamp: null });
    store.setState({ projects: [], folders: [], folderChanges: {}, folderDeletionQueue: [], projectConflicts: {}, syncEquipmentWithServer: async () => ({ success: true, message: 'Synthetic' }), syncOrganizationCompanyProfile: async () => ({ success: true }) });
    assert.equal((await store.getState().syncProjectsWithServer()).success, true);
    assert.equal(store.getState().folders[0].hideFromGeneral, true);
    online = false;
    // Exercise the actual Zustand storage round trip, not just partialize's return value.
    await store.persist.rehydrate();
    assert.equal(store.getState().folders[0].id, folder.id);
    assert.equal(store.getState().projects[0].folderId, folder.id);
    assert.equal((await store.getState().syncProjectsWithServer()).success, false);
    assert.equal(store.getState().folders[0].hideFromGeneral, true);
    assert.equal(store.getState().projects[0].folderId, folder.id);
    store.getState().setSyncSettings({ authToken: null });
    store.getState().setSyncSettings({ autoSyncEnabled: false });
    assert.equal(store.getState().folders[0].id, folder.id, 'Expired token cannot switch to an empty local workspace');
    assert.equal(store.getState().projects[0].folderId, folder.id);
    store.getState().setSyncSettings({ authToken: 'synthetic' });
    store.getState().moveProjectToFolder(remote.id, null);
    await store.persist.rehydrate();
    assert.equal(store.getState().projects[0].syncStatus, 'pending');
    online = true;
    assert.equal((await store.getState().syncProjectsWithServer()).success, true);
    assert.equal(pushes, 1, 'A folder-only edit must reach the server');
    assert.equal(remote.folderId, undefined);
    remote = { ...remote, folderId: folder.id, version: 3, baseVersion: 3 };
    await store.getState().syncProjectsWithServer();
    assert.equal(store.getState().projects[0].folderId, folder.id, 'Remote moves propagate to another device');
    const base = store.getState().projects[0];
    const moved = { ...base, folderId: undefined, syncStatus: 'pending' as const };
    assert.ok(projectDifferences(base, moved).some(diff => diff.field === 'Carpeta'));
    assert.equal(reconcilePulledProjects([moved], [base], [], new Set(), serverUrl, user.organizationId)[0].syncStatus, 'pending');
    const withoutFolder = { ...base, folderId: undefined, version: 4, baseVersion: 4 };
    assert.equal(reconcilePulledProjects([base], [withoutFolder], [], new Set(), serverUrl, user.organizationId)[0].folderId, undefined);
    assert.equal(acknowledgeProjectPush([base], [base], [{ id: base.id, status: 'updated', version: 4, project: JSON.parse(JSON.stringify(withoutFolder)) }], serverUrl, user.organizationId).projects[0].folderId, undefined);
    // A cloud choice must restore the full canonical document, including its folder.
    store.setState({ projects: [{ ...moved, syncStatus: 'conflict' }], activeConflict: null });
    store.getState().setActiveConflict({ projectId: base.id, localProject: moved, serverProject: base, localVersion: 2, serverVersion: 3, lastModifiedByName: 'QA', lastModifiedAt: '', diffs: projectDifferences(base, moved) });
    store.getState().resolveConflict('accept_server');
    assert.equal(store.getState().projects[0].folderId, folder.id);
    assert.equal(store.getState().snapshotsByProject[base.id][0].data.folderId, undefined);
    // Two writers moving/editing the same proposal cannot bypass CAS after resolution.
    store.setState({ projects: [{ ...base, folderId: undefined, syncStatus: 'pending' }] });
    remote = { ...base, client: { ...base.client, name: 'Otro miembro' }, version: 4, baseVersion: 4 };
    assert.equal((await store.getState().syncProjectsWithServer()).success, false);
    assert.equal(store.getState().projects[0].folderId, undefined);
    assert.equal(store.getState().activeConflict?.serverVersion, 4);
    store.getState().resolveConflict('keep_local');
    assert.equal(store.getState().projects[0].baseVersion, 4);
    remote = { ...remote, version: 5, baseVersion: 5 };
    assert.equal((await store.getState().syncProjectsWithServer()).success, false);
    assert.equal(remote.client.name, 'Otro miembro', 'A later cloud edit is never overwritten blindly');
    assert.equal(store.getState().projects[0].folderId, undefined);
    assert.equal(store.getState().activeConflict?.serverVersion, 5);
    store.getState().resolveConflict('accept_server');
    assert.equal(store.getState().projects[0].client.name, remote.client.name);
    // A folder outage cannot be reported as complete just because projects downloaded.
    const syncFolders = store.getState().syncFoldersWithServer;
    store.setState({ syncFoldersWithServer: async () => ({ success: false, message: 'Carpetas sin conexión' }) });
    assert.equal((await store.getState().syncProjectsWithServer()).success, false);
    store.setState({ syncFoldersWithServer: syncFolders });
    // Persisted conflicts remain pending on later syncs without another push.
    store.setState({ projects: [{ ...base, client: { ...base.client, name: 'Divergente' }, syncStatus: 'conflict' }] });
    assert.equal((await store.getState().syncProjectsWithServer()).success, false);
    assert.match(store.getState().syncFeedbackMessage!, /conflictos/);
    // Lost folder creation receipt: divergence stays reviewable instead of being discarded.
    store.setState({ folders: [{ ...folder, name: 'Edición offline', version: undefined, baseVersion: 0 }], folderChanges: { [folder.id]: { revision: 'offline', ownerId: user.id, baseVersion: 0 } } });
    assert.equal((await store.getState().syncFoldersWithServer()).success, false);
    assert.equal(store.getState().folders[0].name, 'Edición offline');
    assert.equal(store.getState().folderChanges[folder.id].serverFolder?.name, folder.name);
    store.getState().resolveFolderConflict(folder.id, 'accept_server');
    store.setState({ folderChanges: { [folder.id]: { revision: 'lost-receipt', ownerId: user.id, baseVersion: 0 } } });
    assert.equal((await store.getState().syncFoldersWithServer()).success, true);
    assert.equal(store.getState().folderChanges[folder.id], undefined);
  } finally {
    globalThis.fetch = originalFetch;
    store.setState(original, true);
  }
});

await section('ProjectConflicts', async () => {
  const url = 'https://qa.example.invalid';
  const user = { id: 'qa', organizationId: 'qa-org', role: 'EDITOR' as const, name: 'Consultor QA', email: 'qa@example.invalid' };
  const session = { serverUrl: url, currentUser: user, authToken: 'synthetic', autoSyncEnabled: false, lastSyncTimestamp: null };
  const local = { ...structuredClone(BENCHMARK_PROJECT), id: 'qa-conflict', organizationId: user.organizationId, syncServerUrl: url, version: 1, baseVersion: 0, syncStatus: 'pending' as const };
  const remote = { ...local, isDeleted: false, baseVersion: 1, syncStatus: 'synced' as const, client: Object.fromEntries(Object.entries(local.client).reverse()) as typeof local.client };
  assert.ok(contentEqual({ a: 1, b: [2, 3] }, { b: [2, 3], a: 1 }));
  assert.ok(!contentEqual([1, 2], [2, 1]));
  assert.equal(projectDifferences(remote, local).length, 0, 'PostgreSQL JSONB key order is not a content change');
  assert.equal(reconcilePulledProjects([local], [remote], [], new Set(), url, user.organizationId)[0].syncStatus, 'synced', 'Creation with lost ACK is confirmed by identical authoritative read');
  const edited = { ...local, client: { ...local.client, name: 'Cambios locales' } };
  assert.equal(reconcilePulledProjects([edited], [remote], [], new Set(), url, user.organizationId)[0].baseVersion, 0, 'Real divergence is not silently rebased');
  const diff = projectDifferences(remote, edited)[0];
  assert.equal(diff.field, 'Nombre'); assert.equal(diff.formattedNew, 'Cambios locales'); assert.equal(diff.formattedOld, remote.client.name);
  assert.equal(reconcilePulledProjects([edited], [], [edited.id], new Set(), url, user.organizationId)[0].syncStatus, 'conflict', 'Remote purge preserves unconfirmed work');
  const forkAck = acknowledgeProjectPush([local], [local], [{ id: 'qa-fork-confirmed', originalId: local.id, status: 'conflict', serverVersion: 2, localVersion: 1, serverProject: { ...remote, id: 'qa-fork-confirmed', version: 2 } }], url, user.organizationId);
  assert.equal(forkAck.projects[0].id, 'qa-fork-confirmed'); assert.equal(forkAck.conflicts[0].local.id, 'qa-fork-confirmed'); assert.equal(forkAck.idChanges[local.id], 'qa-fork-confirmed');
  const initial = useSimulationStore.getState();
  const fetchOriginal = globalThis.fetch;
  const pullOriginal = SyncService.pullProjects;
  const getOriginal = SyncService.getProject;
  try {
    initial.setSyncSettings(session);
    // Legacy successful ACK requires canonical read-back, not guessing from the payload.
    globalThis.fetch = async (input) => new URL(String(input)).pathname.endsWith('/push') ? Response.json({ success: true, results: [{ id: local.id, status: 'created', version: 1 }] }) : Response.json({ success: true, projects: [remote] });
    const result = await SyncService.pushProjects(url, 'synthetic', [local]);
    assert.equal(result.success, true); assert.equal(result.results?.[0].status, 'created');
    const duringSend = { ...local, client: { ...local.client, name: 'Edición durante envío' } };
    const ack = acknowledgeProjectPush([duringSend], [local], result.results!, url, user.organizationId).projects[0];
    assert.equal(ack.client.name, duringSend.client.name); assert.equal(ack.syncStatus, 'pending'); assert.equal(ack.baseVersion, 1);
    globalThis.fetch = async (input) => new URL(String(input)).pathname.endsWith('/push') ? Response.json({ success: true, results: [{ id: local.id, status: 'created', version: 1 }] }) : Response.json({ success: true, projects: [{ ...remote, version: 2 }] });
    assert.equal((await SyncService.pushProjects(url, 'synthetic', [local])).results?.[0].status, 'conflict', 'A concurrent change during readback stays reviewable');
    globalThis.fetch = async (input) => new URL(String(input)).pathname.endsWith('/push') ? Response.json({ success: true, results: [{ id: local.id, status: 'created', version: 1 }] }) : new Response('', { status: 503 });
    const sparse = await SyncService.pushProjects(url, 'synthetic', [local]);
    assert.equal(sparse.success, true);
    const deferred = acknowledgeProjectPush([local], [local], sparse.results!, url, user.organizationId).projects[0];
    assert.equal(deferred.syncStatus, 'pending'); assert.equal(deferred.pendingCanonicalAck?.version, 1);
    assert.equal(reconcilePulledProjects([deferred], [], [], new Set(), url, user.organizationId)[0].pendingCanonicalAck?.version, 1);
    assert.equal(reconcilePulledProjects([deferred], [remote], [], new Set(), url, user.organizationId)[0].syncStatus, 'synced');
    globalThis.fetch = async (input) => new URL(String(input)).pathname.endsWith('/push') ? Response.json({ success: true, results: [{ id: 'qa-fork-readback', originalId: local.id, status: 'forked', version: 1 }] }) : new Response('', { status: 503 });
    const sparseFork = await SyncService.pushProjects(url, 'synthetic', [local]);
    const forkReceipt = acknowledgeProjectPush([edited], [local], sparseFork.results!, url, user.organizationId).projects[0];
    assert.equal(forkReceipt.id, 'qa-fork-readback'); assert.equal(forkReceipt.client.name, edited.client.name);
    assert.equal(forkReceipt.baseVersion, 1); assert.equal(forkReceipt.pendingCanonicalAck?.version, 1);
    const serializedReceipt = JSON.parse(JSON.stringify(forkReceipt));
    assert.equal(reconcilePulledProjects([serializedReceipt], [], [], new Set(), url, user.organizationId)[0].pendingCanonicalAck?.version, 1);
    const afterReadback = reconcilePulledProjects([serializedReceipt], [{ ...remote, id: forkReceipt.id }], [], new Set(), url, user.organizationId)[0];
    assert.equal(afterReadback.pendingCanonicalAck, undefined); assert.equal(afterReadback.syncStatus, 'pending'); assert.equal(afterReadback.baseVersion, 1);
    const conflicted = { ...edited, syncStatus: 'conflict' as const };
    useSimulationStore.setState({ syncSettings: session, projects: [conflicted], projectConflicts: {}, snapshotsByProject: {}, activeConflict: null });
    initial.setActiveConflict({ projectId: local.id, localVersion: 0, serverVersion: 1, localProject: conflicted, serverProject: remote, lastModifiedByName: '', lastModifiedAt: '', diffs: projectDifferences(remote, conflicted) });
    initial.setActiveConflict(null);
    const scope = featureScope(url, user.organizationId);
    assert.ok(serializeSimulationStore(useSimulationStore.getState()).projectConflicts[scope + '|' + local.id], 'Closing preserves durable conflict');
    // Opening a conflict reads only that proposal.
    SyncService.getProject = async () => ({ success: true, project: remote });
    assert.equal((await initial.openProjectConflict(local.id)).success, true);
    assert.equal(useSimulationStore.getState().activeConflict?.localVersion, 0);
    initial.resolveConflict('fork');
    const copies = useSimulationStore.getState().projects;
    assert.equal(copies.length, 2); assert.equal(copies[0].syncStatus, 'synced'); assert.equal(copies[1].baseVersion, 0); assert.equal(copies[1].client.name, 'Cambios locales (copia)');
    assert.equal(useSimulationStore.getState().snapshotsByProject[local.id][0].data.client.name, 'Cambios locales');
    assert.equal(Object.keys(useSimulationStore.getState().projectConflicts).length, 0);
    assert.notEqual(copies[1].client.projectId, copies[0].client.projectId);
    assert.notEqual(copies[1].client.quoteNumber, copies[0].client.quoteNumber);
    assert.equal(copies[1].authorId, user.id);
    assert.equal(copies[1].proposalLink?.parentId, local.id, 'Copies of existing proposals remain linked');
    useSimulationStore.setState({ projects: [conflicted], syncEquipmentWithServer: async () => ({success:true,message:'QA'}), isSyncing:false });
    initial.setActiveConflict({ projectId: local.id, localVersion: 0, serverVersion: 1, localProject: conflicted, serverProject: remote, lastModifiedByName: '', lastModifiedAt: '', diffs: [] });
    SyncService.pullProjects = async () => ({ success: true, projects: [], deletedIds: [local.id] });
    await initial.syncProjectsWithServer();
    assert.equal(useSimulationStore.getState().activeConflict?.reason, 'deleted', 'An open modal must follow a fresh tombstone');
    initial.resolveConflict('accept_server');
    assert.equal(useSimulationStore.getState().projects[0].client.name, conflicted.client.name, 'A stale modal cannot discard deleted-cloud local work');
    // The purged proposal no longer exists in the organization: the API answers 404.
    SyncService.getProject = async () => ({ success: false, notFound: true, error: 'Proyecto no encontrado' });
    assert.equal((await initial.openProjectConflict(local.id)).success, true);
    assert.equal(useSimulationStore.getState().activeConflict?.reason, 'deleted');
    initial.resolveConflict('accept_server');
    assert.equal(useSimulationStore.getState().projects[0].syncStatus, 'conflict');
    initial.resolveConflict('fork');
    assert.equal(useSimulationStore.getState().projects.length, 1);
    assert.notEqual(useSimulationStore.getState().projects[0].id, local.id);
    assert.equal(useSimulationStore.getState().projects[0].isDeleted, false);
    assert.equal(useSimulationStore.getState().projects[0].proposalLink, undefined, 'Recovery after remote deletion must not reference a deleted parent');
    assert.equal(useSimulationStore.getState().projects[0].baseVersion, 0);
    assert.equal(useSimulationStore.getState().projects[0].syncStatus, 'pending');
    useSimulationStore.setState({ projects: [conflicted], activeConflict: null, syncSettings: session });
    let finish!: (result: any) => void;
    SyncService.getProject = () => new Promise(resolve => { finish = resolve; });
    const opening = initial.openProjectConflict(local.id);
    initial.logoutUser(); initial.setSyncSettings(session);
    finish({ success: true, project: remote });
    assert.equal((await opening).success, false, 'Old session readback cannot open a conflict');
    assert.equal(useSimulationStore.getState().activeConflict, null);
    SyncService.getProject = async () => ({ success: true, project: remote });
    useSimulationStore.setState({ syncSettings: { ...session, currentUser: { ...user, role: 'VIEWER' } } });
    await initial.openProjectConflict(local.id);
    initial.resolveConflict('keep_local');
    assert.equal(useSimulationStore.getState().projects[0].syncStatus, 'conflict', 'Viewer cannot queue an overwrite');
    initial.resolveConflict('accept_server');
    assert.equal(useSimulationStore.getState().projects[0].syncStatus, 'synced', 'Viewer may accept an authorized server read');
  } finally {
    globalThis.fetch = fetchOriginal; SyncService.pullProjects = pullOriginal; SyncService.getProject = getOriginal; useSimulationStore.setState(initial, true);
  }
});

await section('ProjectDeletionOutbox', async () => {
  function assert(condition: unknown, message: string): asserts condition {
    if (!condition) throw new Error(message);
  }
  const serverUrl = 'https://deletion-test.invalid';
  const user = { id: 'deletion-test-user', name: 'Synthetic reviewer', email: 'test@example.invalid', role: 'EDITOR' as const, organizationId: 'deletion-test-org' };
  function project(id: string, overrides: Partial<ProjectSimulation> = {}): ProjectSimulation {
    return { ...structuredClone(BENCHMARK_PROJECT), id, organizationId: user.organizationId, syncServerUrl: serverUrl, version: 1, baseVersion: 1, syncStatus: 'synced', ...overrides };
  }
  function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((done) => { resolve = done; });
    return { promise, resolve };
  }
  function mockServer(initial: ProjectSimulation[]) {
    const remote = new Map(initial.map((item) => [item.id, structuredClone(item)]));
    const deleted = new Set<string>();
    const pushes: ProjectSimulation[][] = [];
    let deleteCalls = 0;
    SyncService.pullProjects = async () => ({ success: true, projects: structuredClone([...remote.values()]), deletedIds: [...deleted], serverTimestamp: '2026-10-03T00:00:00Z' });
    const push = async (_url: string, _token: string, items: ProjectSimulation[]) => {
      pushes.push(structuredClone(items));
      const results: SyncPushOutcome[] = items.map((item) => {
        const prior = remote.get(item.id);
        if (prior && prior.version !== item.baseVersion) return { id: item.id, originalId: item.id, status: 'conflict', reason: 'version_conflict', serverVersion: prior.version!, serverProject: structuredClone(prior) };
        const version = prior ? prior.version! + 1 : 1;
        const saved: ProjectSimulation = { ...structuredClone(item), version, baseVersion: version, syncStatus: 'synced' };
        remote.set(item.id, saved);
        return { id: item.id, originalId: item.id, status: prior ? 'updated' : 'created', version, project: structuredClone(saved) };
      });
      return { success: true, results };
    };
    SyncService.pushProjects = push;
    SyncService.deleteProject = async (_url, _token, id, permanent, baseVersion) => {
      deleteCalls++;
      const prior = remote.get(id);
      if (!prior) return deleted.has(id);
      if (!permanent || !prior.isDeleted || prior.version !== baseVersion) return false;
      remote.delete(id);
      deleted.add(id);
      return true;
    };
    return { remote, deleted, pushes, push, deleteCalls: () => deleteCalls };
  }
  function reset(projects: ProjectSimulation[]) {
    store.getState().setSyncSettings({ serverUrl, authToken: 'synthetic-token', currentUser: user, autoSyncEnabled: false });
    store.setState({ projects, activeProjectId: projects[0]?.id || '', projectDeletionQueue: [], activeConflict: null,
      snapshotsByProject: {}, isSyncing: false, syncFoldersWithServer: async () => ({ success: true, message: 'Synthetic folders' }), syncEquipmentWithServer: async () => ({ success: true, message: 'Synthetic catalog' }) });
  }
  async function run() {
    const oldFetch = globalThis.fetch;
    const originals = { pull: SyncService.pullProjects, push: SyncService.pushProjects, remove: SyncService.deleteProject };
    globalThis.fetch = async () => { throw new Error('Real network forbidden in deletion-outbox tests'); };
    try {
      const mapped = acknowledgeQueuedProjectDeletions([createProjectDeletion(project('old-id'), 'synthetic-scope'), createProjectDeletion(project('old-id'), 'other-scope')],
        [{ originalId: 'old-id', id: 'forked-id', status: 'forked', version: 7, project: project('forked-id', { version: 7, isDeleted: true }) }], 'synthetic-scope');
      assert(mapped[0].id === 'forked-id' && mapped[0].project?.id === 'forked-id' && mapped[0].baseVersion === 7 && mapped[0].stage === 'delete', 'Queued ACK must migrate identity and confirmed deletion stage');
      assert(mapped[1].id === 'old-id' && mapped[1].baseVersion === 1, 'Queued ACK must never mutate a foreign scope');
      // A document created offline with an account has never reached the server.
      const unsent = project('new-offline', { baseVersion: 0, syncStatus: 'pending' });
      reset([unsent]);
      const offline = mockServer([]);
      store.getState().moveToTrash(unsent.id);
      store.getState().hardDeleteProject(unsent.id);
      const durable = JSON.parse(JSON.stringify(serializeSimulationStore(store.getState())));
      assert(durable.projectDeletionQueue[0].project.isDeleted === true, 'Deletion snapshot must survive serialization');
      const offlineResult = await store.getState().syncProjectsWithServer(true);
      assert(offlineResult.success && offline.deleted.has(unsent.id), 'Unsent offline document must create trash then durable server tombstone');
      assert(offline.pushes[0][0].isDeleted, 'Creation for deletion must enter trash directly');
      assert(store.getState().projectDeletionQueue.length === 0, 'Confirmed offline deletion leaves no stuck command');
      // Local soft deletion is followed immediately by permanent deletion without a sync.
      const active = project('soft-offline');
      reset([active]);
      const soft = mockServer([active]);
      store.getState().moveToTrash(active.id);
      store.getState().hardDeleteProject(active.id);
      assert((await store.getState().syncProjectsWithServer(true)).success, 'Pending soft deletion must be confirmed before physical delete');
      assert(soft.deleted.has(active.id) && soft.deleteCalls() === 1, 'Physical delete uses the newly acknowledged trash version');
      // The create response arrives after the visible document was removed.
      const creating = project('create-in-flight', { baseVersion: 0, syncStatus: 'pending' });
      reset([creating]);
      const creation = mockServer([]);
      const createStarted = deferred<void>();
      const createRelease = deferred<void>();
      let firstCreate = true;
      SyncService.pushProjects = async (...args) => {
        if (firstCreate) { firstCreate = false; createStarted.resolve(); await createRelease.promise; }
        return creation.push(...args);
      };
      const creatingSync = store.getState().syncProjectsWithServer(true);
      await createStarted.promise;
      store.getState().hardDeleteProject(creating.id);
      createRelease.resolve();
      await creatingSync;
      const queuedCreate = store.getState().projectDeletionQueue[0];
      assert(queuedCreate.baseVersion === 1 && queuedCreate.stage === 'trash', 'Create ACK must update an invisible queued document');
      assert((await store.getState().syncProjectsWithServer(true)).success && creation.deleted.has(creating.id), 'Created-in-flight deletion must complete on next cycle');
      // The soft-delete response arrives after the permanent deletion intent.
      const softSource = project('soft-in-flight');
      reset([softSource]);
      const softFlight = mockServer([softSource]);
      store.getState().moveToTrash(softSource.id);
      const softStarted = deferred<void>();
      const softRelease = deferred<void>();
      let firstSoft = true;
      SyncService.pushProjects = async (...args) => {
        if (firstSoft) { firstSoft = false; softStarted.resolve(); await softRelease.promise; }
        return softFlight.push(...args);
      };
      const deletingSync = store.getState().syncProjectsWithServer(true);
      await softStarted.promise;
      store.getState().hardDeleteProject(softSource.id);
      softRelease.resolve();
      await deletingSync;
      const queuedSoft = store.getState().projectDeletionQueue[0];
      assert(queuedSoft.baseVersion === 2 && queuedSoft.stage === 'delete', 'Soft-delete ACK updates the invisible queued revision');
      assert((await store.getState().syncProjectsWithServer(true)).success && softFlight.deleted.has(softSource.id), 'Soft-delete-in-flight must delete exactly the confirmed version');
      // A teammate modified the remote document; retain a recoverable local copy and sync unrelated work.
      const stale = project('remote-conflict');
      const unrelated = project('unrelated', { baseVersion: 0, syncStatus: 'pending' });
      reset([stale, unrelated]);
      const conflictServer = mockServer([{ ...stale, version: 2, baseVersion: 2, client: { ...stale.client, name: 'Teammate revision' } }]);
      store.getState().hardDeleteProject(stale.id);
      const conflictResult = await store.getState().syncProjectsWithServer(true);
      assert(!conflictResult.success && conflictServer.deleteCalls() === 0, 'Stale deletion must not issue physical delete');
      assert(conflictServer.remote.get(stale.id)?.client.name === 'Teammate revision', 'Remote teammate work must remain unchanged');
      assert(store.getState().projects.find((item) => item.id === stale.id)?.syncStatus === 'conflict', 'Local snapshot must remain recoverable in trash');
      assert(store.getState().activeConflict?.projectId === stale.id, 'Deletion conflict must be resolvable');
      assert(store.getState().projectDeletionQueue.length === 0 && conflictServer.remote.has(unrelated.id), 'Conflict cannot block synchronization of other projects');
      // A transport failure leaves its snapshot durable but still allows unrelated pushes.
      const transportSource = project('transport-failure', { isDeleted: true });
      const pending = project('transport-unrelated', { baseVersion: 0, syncStatus: 'pending' });
      reset([transportSource, pending]);
      const transport = mockServer([transportSource]);
      SyncService.deleteProject = async () => false;
      store.getState().hardDeleteProject(transportSource.id);
      const transportResult = await store.getState().syncProjectsWithServer(true);
      assert(!transportResult.success && store.getState().projectDeletionQueue[0].project?.id === transportSource.id, 'Failed deletion remains durable');
      assert(transport.remote.has(pending.id), 'A failed deletion must not block other documents');
    } finally {
      globalThis.fetch = oldFetch;
      SyncService.pullProjects = originals.pull;
      SyncService.pushProjects = originals.push;
      SyncService.deleteProject = originals.remove;
    }
  }
  await run();
});

await section('SyncReconciliation', async () => {
  const user = { id: 'qa-editor', name: 'QA', email: 'qa@example.invalid', role: 'EDITOR' as const, organizationId: 'qa-org' };
  const serverUrl = 'https://qa.example.invalid';
  const session = { serverUrl, currentUser: user, authToken: 'synthetic', autoSyncEnabled: false, lastSyncTimestamp: null };
  const confirmed = { ...structuredClone(BENCHMARK_PROJECT), id: 'qa-document', organizationId: user.organizationId, syncServerUrl: serverUrl, version: 4, baseVersion: 4, syncStatus: 'synced' as const };
  const local = { ...confirmed, client: { ...confirmed.client, name: 'Local edit' }, syncStatus: 'pending' as const };
  const remote = { ...confirmed, client: { ...confirmed.client, name: 'Remote edit' }, version: 5, baseVersion: 5 };
  assert.equal(reconcilePulledProjects([local], [remote], [], new Set(), serverUrl, user.organizationId)[0].baseVersion, 4, 'Pull never rebases unconfirmed local edits silently');
  assert.equal(reconcilePulledProjects([confirmed], [remote], [], new Set(), serverUrl + '/', user.organizationId)[0].client.name, 'Remote edit');
  assert.equal(reconcilePulledProjects([confirmed], [], ['qa-document'], new Set(), serverUrl, user.organizationId).length, 0, 'Tombstone prevents resurrection');
  const otherTenant = { ...local, organizationId: 'other-org' };
  assert.equal(reconcilePulledProjects([otherTenant], [remote], [], new Set(), serverUrl, user.organizationId)[0], otherTenant);
  const unscoped = { ...local, organizationId: undefined, syncStatus: 'local_only' as const };
  assert.equal(reconcilePulledProjects([unscoped], [remote], [], new Set(), serverUrl, user.organizationId)[0].organizationId, undefined);
  const newerEdit = { ...local, client: { ...local.client, name: 'Edited during push' } };
  const ack = [{ id: local.id, status: 'updated' as const, version: 5, project: remote }];
  let reconciled = acknowledgeProjectPush([newerEdit], [local], ack, serverUrl, user.organizationId).projects[0];
  assert.equal(reconciled.client.name, 'Edited during push');
  assert.equal(reconciled.baseVersion, 5);
  assert.equal(reconciled.syncStatus, 'pending');
  reconciled = acknowledgeProjectPush([local], [local], [{ id: local.id, status: 'conflict', serverVersion: 5, serverProject: remote }], serverUrl, user.organizationId).projects[0];
  assert.equal(reconciled.syncStatus, 'conflict');
  assert.equal(reconciled.client.name, 'Local edit');
  const restored = restoreProjectContent(confirmed, { ...local, version: 1, baseVersion: 1 }, session);
  assert.equal(restored.baseVersion, 4, 'Undo restores content while preserving confirmed transport version');
  const initial = useSimulationStore.getState();
  const originalFetch = globalThis.fetch;
  const pullProjects = SyncService.pullProjects;
  const pushProjects = SyncService.pushProjects;
  const pullEquipment = SyncService.pullEquipment;
  const pushEquipment = SyncService.pushEquipmentBatch;
  try {
    globalThis.fetch = async () => { throw new Error("Real network forbidden in client reconciliation QA"); };
    useSimulationStore.setState({ syncFoldersWithServer: async () => ({ success: true, message: "Folders isolated in project QA" }) });
    initial.setSyncSettings(session);
    useSimulationStore.setState({ syncSettings: session, projects: [local], equipmentCatalog: [], equipmentChanges: {}, projectDeletionQueue: [], equipmentDeletionQueue: [], isSyncing: false });
    SyncService.pullProjects = async () => ({ success: false, error: 'Network unavailable' });
    const failure = await initial.syncProjectsWithServer(true);
    assert.equal(failure.success, false);
    assert.equal(useSimulationStore.getState().syncSettings.lastSyncTimestamp, null);
    assert.equal(useSimulationStore.getState().projects[0].syncStatus, 'pending');
    let completePull!: (value: any) => void;
    let pullStarted!: () => void;
    const reachedPull = new Promise<void>(resolve => { pullStarted = resolve; });
    SyncService.pullProjects = () => new Promise(resolve => { completePull = resolve; pullStarted(); });
    const pending = initial.syncProjectsWithServer(true);
    await reachedPull; // Invalidate after the old session actually dispatched its request.
    initial.logoutUser();
    initial.setSyncSettings(session);
    completePull({ success: true, projects: [remote], serverTimestamp: '2030-01-01T00:00:00.123456Z' });
    assert.equal((await pending).success, false, 'Logout and same-account login invalidates old requests');
    assert.equal(useSimulationStore.getState().projects[0].client.name, 'Local edit');
    assert.equal(useSimulationStore.getState().isSyncing, false);
    const equipment = { ...structuredClone(DEFAULT_EQUIPMENT_CATALOG[0]), organizationId: user.organizationId, baseVersion: 1, version: 1 };
    useSimulationStore.setState({ equipmentCatalog: [equipment], equipmentChanges: {}, equipmentDeletionQueue: [], equipmentConflicts: {} });
    SyncService.pullEquipment = async () => ({ success: true, items: [] });
    let pushed: any[] = [];
    SyncService.pushEquipmentBatch = async (_server, _token, items) => { pushed = items; return { success: true, results: items.map(item => ({ id: item.id, status: 'updated', version: 2, item: { ...item, version: 2 } })) }; };
    initial.addEquipmentItem({ ...equipment, displayName: 'Edited catalog item' });
    assert.equal((await initial.syncEquipmentWithServer()).success, true);
    assert.equal(pushed.length, 1, 'Only dirty equipment is sent');
    assert.equal(useSimulationStore.getState().equipmentChanges[equipment.id], undefined);
    assert.equal(useSimulationStore.getState().equipmentCatalog[0].baseVersion, 2);
    useSimulationStore.setState({ syncSettings: { ...session, currentUser: { ...user, role: 'VIEWER' } } });
    pushed = [];
    assert.equal((await initial.syncEquipmentWithServer()).success, true, 'Viewer can pull the catalog');
    assert.equal(pushed.length, 0);
    const calls: string[] = [];
    globalThis.fetch = async (url, init) => {
      calls.push(String(url));
      if (String(url).endsWith('/refresh')) return Response.json({ success: true, token: 'renewed' });
      return new Headers(init?.headers).get('Authorization') === 'Bearer renewed' ? Response.json({ success: true }) : new Response('', { status: 401 });
    };
    assert.equal((await fetchWithSessionRetry(`${serverUrl}/api/test`, { headers: { Authorization: 'Bearer expired' } })).status, 200);
    assert.equal(calls.length, 3, '401 renews once then retries once');
    calls.length = 0;
    globalThis.fetch = async url => { calls.push(String(url)); return new Response('', { status: 403 }); };
    assert.equal((await fetchWithSessionRetry(`${serverUrl}/api/test`, { headers: { Authorization: 'Bearer forbidden' } })).status, 403);
    assert.equal(calls.length, 1, '403 is never refreshed');
    globalThis.fetch = async () => Response.json({ success: true, results: [{ id: 'qa-document', status: 'synced' }] });
    SyncService.pushProjects = pushProjects;
    assert.equal((await SyncService.pushProjects(serverUrl, 'synthetic', [local])).success, false, 'Old or malformed ACK cannot mark a project synchronized');
  } finally {
    globalThis.fetch = originalFetch;
    SyncService.pullProjects = pullProjects;
    SyncService.pushProjects = pushProjects;
    SyncService.pullEquipment = pullEquipment;
    SyncService.pushEquipmentBatch = pushEquipment;
    useSimulationStore.setState(initial, true);
  }
});

await section('SharedHistoryDiscovery', async () => {
  const { useSimulationStore } = await import('../store/useSimulationStore');
  const { ShareProposalService } = await import('../services/shareProposalService');
  const realFetch = globalThis.fetch;
  const initial = useSimulationStore.getState();
  const session = { ...initial.syncSettings,serverUrl:'https://api.example.test',authToken:'test.jwt.token',autoSyncEnabled:false,currentUser:{ id:'reader',name:'Lector',email:'reader@example.test',role:'LECTOR' as const,organizationId:'org-team' } };
  useSimulationStore.setState({ syncSettings:session,sessionGeneration:1 });
  const entry = {id:'linked123',organizationId:'org-team',projectId:'project1',projectCode:'SP-1',quoteNumber:'C-1',clientName:'Cliente equipo',systemKWp:5,createdAt:new Date().toISOString(),expiresAt:new Date(Date.now()+86400000).toISOString(),validityDays:1,createdById:'editor',createdByName:'Ana'};
  try {
    let calls = 0;
    globalThis.fetch = async (_input,init) => {
      assert.equal(new Headers(init?.headers).get('Authorization'),'Bearer test.jwt.token');calls++;
      return Response.json({ success:true,proposals:calls===1 ? [entry,{...entry,id:'foreign12',organizationId:'org-other'}] : [{...entry,id:'linked456'}],cursor:calls===1 ? 'next' : null });
    };
    const result = await ShareProposalService.syncSharedHistory();
    assert.equal(result.errors,0);assert.equal(calls,2);
    assert.equal(ShareProposalService.getSharedHistory().length,2);
    assert.equal(ShareProposalService.getSharedHistory()[0].createdByName,'Ana');
    ShareProposalService.deleteSharedRecord('linked123');
    calls=0;await ShareProposalService.syncSharedHistory();
    assert.ok(!ShareProposalService.getSharedHistory().some(r => r.id==='linked123'));
    // A Worker 401 renews on the API origin, then retries using its new token.
    let renewed = false;
    globalThis.fetch = async (input, init) => {
      const url = String(input);
      if (url === 'https://api.example.test/api/auth/refresh') {
        renewed = true;
        return Response.json({ success:true, token:'new.jwt.token' });
      }
      assert.ok(url.startsWith('https://propuesta.electsun.net/api/share/history'));
      if (new Headers(init?.headers).get('Authorization') === 'Bearer test.jwt.token') return Response.json({error:'Expired token'},{status:401});
      assert.equal(new Headers(init?.headers).get('Authorization'),'Bearer new.jwt.token');
      return Response.json({success:true,proposals:[],cursor:null});
    };
    const refreshed = await ShareProposalService.syncSharedHistory();
    assert.equal(refreshed.errors,0); assert.equal(renewed,true);
    assert.equal(useSimulationStore.getState().syncSettings.authToken,'new.jwt.token');
    // Storage failures must not be reported as successfully discovered links.
    const originalSetItem = localStorage.setItem;
    localStorage.setItem = () => { throw new Error('Synthetic quota exceeded'); };
    globalThis.fetch = async () => Response.json({success:true,proposals:[{...entry,id:'quota123'}],cursor:null});
    const quota = await ShareProposalService.syncSharedHistory();
    assert.equal(quota.errors,1); assert.equal(quota.updatedCount,0);
    localStorage.setItem = originalSetItem;
    // A response from the old identity must not contaminate another organization.
    globalThis.fetch = async () => { useSimulationStore.setState({ sessionGeneration:2,syncSettings:{...session,currentUser:{...session.currentUser,organizationId:'other'}} });return Response.json({success:true,proposals:[entry]}); };
    const stale = await ShareProposalService.syncSharedHistory();assert.equal(stale.updatedCount,0);assert.equal(ShareProposalService.getSharedHistory().length,0);
  } finally { globalThis.fetch=realFetch;useSimulationStore.setState(initial); }
});

// Papelera: borrado suave con autor y fecha, purga a los 30 días al rehidratar, restaurar, borrado definitivo, vaciar y
// estado de navegación.
await section('Trash', async () => {
  const store = useSimulationStore.getState();
  const projects = () => useSimulationStore.getState().projects;
  const find = (id: string) => projects().find((p) => p.id === id);
  // 1. Mover a la papelera: marca isDeleted con fecha y autor; sale de la vista activa y entra en la papelera.
  store.createNewProject({ name: 'Cliente Prueba Papelera Solar', company: 'Industrias Verde SRL', province: 'Santiago', distributor: 'EDENORTE' });
  const created = projects().find((p) => p.client.name === 'Cliente Prueba Papelera Solar');
  assert.ok(created && !created.isDeleted, 'se crea activo');
  store.moveToTrash(created.id);
  const trashed = find(created.id);
  assert.ok(trashed?.isDeleted && trashed.deletedAt && trashed.deletedBy, 'isDeleted con deletedAt y deletedBy');
  assert.ok(!projects().filter((p) => !p.isDeleted).some((p) => p.id === created.id), 'fuera de la vista activa');
  assert.ok(projects().filter((p) => p.isDeleted).some((p) => p.id === created.id), 'dentro de la papelera');
  // 2. Rehidratar purga la papelera de más de 30 días; un proyecto activo nunca se purga por antigüedad.
  const dayMs = 24 * 60 * 60 * 1000;
  const persisted = {
    ...useSimulationStore.getState(),
    projects: [
      { ...trashed, id: 'trash-12-days', deletedAt: new Date(Date.now() - 12 * dayMs).toISOString() },
      { ...trashed, id: 'trash-35-days', deletedAt: new Date(Date.now() - 35 * dayMs).toISOString() },
      { ...trashed, id: 'active-old', isDeleted: false, deletedAt: null, updatedAt: new Date(Date.now() - 90 * dayMs).toISOString() },
    ],
  };
  hydrateSimulationStore(persisted);
  assert.deepEqual(persisted.projects.map((p) => p.id), ['trash-12-days', 'active-old']);
  // 3. Restaurar limpia la marca y lo devuelve a la vista activa.
  store.restoreProject(created.id);
  const restored = find(created.id);
  assert.ok(restored && !restored.isDeleted);
  assert.equal(restored.deletedAt, null);
  assert.equal(restored.deletedBy, null);
  assert.ok(projects().filter((p) => !p.isDeleted).some((p) => p.id === created.id));
  // 4. Borrado definitivo de uno.
  store.moveToTrash(created.id);
  assert.ok(find(created.id)?.isDeleted);
  store.hardDeleteProject(created.id);
  assert.equal(find(created.id), undefined);
  // 5. Vaciar la papelera borra todos los eliminados.
  store.createNewProject({ name: 'Propuesta Trash 1' });
  store.createNewProject({ name: 'Propuesta Trash 2' });
  const [p1, p2] = ['Propuesta Trash 1', 'Propuesta Trash 2'].map((name) => projects().find((p) => p.client.name === name)!);
  store.moveToTrash(p1.id);
  store.moveToTrash(p2.id);
  assert.ok(projects().filter((p) => p.isDeleted).length >= 2);
  store.emptyTrash();
  assert.equal(projects().filter((p) => p.isDeleted).length, 0);
  assert.ok(!projects().some((p) => p.id === p1.id || p.id === p2.id));
  // 6. Estado de navegación de la papelera.
  store.setIsTrashActive(true);
  assert.equal(useSimulationStore.getState().isTrashActive, true);
  store.setIsTrashActive(false);
  assert.equal(useSimulationStore.getState().isTrashActive, false);
});

await section('ProjectIds', async () => {
  // Congela el reloj: los ids deben seguir siendo únicos dentro del mismo milisegundo.
  const realNow = Date.now;
  Date.now = () => 1_700_000_000_000;
  try {
    const ids = Array.from({ length: 500 }, () => createProjectId());
    assert.equal(new Set(ids).size, ids.length, "createProjectId repite ids");
    assert.ok(ids.every((id) => id.startsWith("proj-") && id.length <= 128));
    assert.ok(createProjectId("proj-imported").startsWith("proj-imported-"));
    // Sin crypto.randomUUID se usa el respaldo monotónico.
    const cryptoDescriptor = Object.getOwnPropertyDescriptor(globalThis, "crypto");
    Object.defineProperty(globalThis, "crypto", { value: undefined, configurable: true });
    try {
      const fallback = Array.from({ length: 500 }, () => createProjectId());
      assert.equal(new Set(fallback).size, fallback.length, "el respaldo repite ids");
      assert.ok(fallback.every((id) => id.startsWith("proj-")));
    } finally {
      if (cryptoDescriptor) Object.defineProperty(globalThis, "crypto", cryptoDescriptor);
    }
    const api = store.getState();
    api.createNewProject({ name: "Cliente A" });
    const first = store.getState().activeProjectId;
    api.createNewProject({ name: "Cliente B" });
    const second = store.getState().activeProjectId;
    assert.notEqual(first, second, "createNewProject repite id");
    const copyA = store.getState().duplicateProject(second);
    const copyB = store.getState().duplicateProject(second);
    assert.ok(copyA && copyB && copyA !== copyB, "duplicateProject repite id");
    const sample = store.getState().projects.find((p) => p.id === second)!;
    const draft = (name: string) => ({ ...sample, id: "", client: { ...sample.client, name } });
    const result = store
      .getState()
      .importProjectsFromJSON([draft("Importado 1"), draft("Importado 2"), draft("Importado 3")]);
    assert.ok(result.success);
    const all = store.getState().projects.map((p) => p.id);
    assert.equal(new Set(all).size, all.length, "la importación genera ids duplicados");
  } finally {
    Date.now = realNow;
  }
});

done();
