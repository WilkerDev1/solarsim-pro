import { isWriterRole } from '../../../shared/permissions';
import { clientContent, validateClientInput, type ClientInput } from '../../../shared/clients';
import type { SimulationSlice } from '../types';
import type { ClientChange, ClientDeletionCommand, ClientMutationResult, ClientRecord } from '../../types/client';
import { ClientSyncService } from '../../services/clientSyncService';
import type { CollectionSyncOptions } from '../../services/syncService';
import { networkErrorMessage } from '../../features/session/cloudAccess';
import { ownsProject } from '../sync/projectReconciliation';
import { workspaceScope } from '../sync/organizationWorkspace';
import { contentEqual } from '../sync/projectDifferences';
import { reuseArray, reuseIfEqual, reuseRecord } from '../sync/structuralSharing';
import { dropQuotationLinks } from '../sync/quotationContent';

export interface ClientSlice {
  clients: ClientRecord[];
  clientChanges: Record<string, ClientChange>;
  clientDeletionQueue: ClientDeletionCommand[];
  clientSyncFeedback: string | null;
  /** Client opened in the clients hub (UI state, not persisted). */
  activeClientId: string | null;
  setActiveClientId: (id: string | null) => void;
  createClientRecord: (input: Partial<ClientInput> & { name: string }) => ClientMutationResult;
  updateClientRecord: (id: string, updates: Partial<ClientInput>) => ClientMutationResult;
  deleteClientRecord: (id: string) => boolean;
  /** Links or unlinks (null) a proposal; the client data printed in the proposal is never changed. */
  linkProposalToClient: (projectId: string, clientId: string | null) => { ok: true } | { ok: false; error: string };
  resolveClientConflict: (id: string, resolution: 'accept_server' | 'keep_local') => void;
  syncClientsWithServer: (options?: CollectionSyncOptions) => Promise<{ success: boolean; message: string }>;
}

const SESSION_CHANGED = { success: false, message: 'La sesión cambió.' };

export const createClientSlice: SimulationSlice<ClientSlice> = (set, get) => {
  let running: { generation: number; rerun: boolean; promise: Promise<{ success: boolean; message: string }> } | null = null;
  const writable = () => !get().syncSettings.currentUser || isWriterRole(get().syncSettings.currentUser!.role);
  const dirty = (id: string, baseVersion: number) => ({
    ...get().clientChanges,
    [id]: { revision: crypto.randomUUID(), ownerId: get().syncSettings.currentUser?.id, baseVersion },
  });
  const sync = () => {
    if (get().syncSettings.authToken && get().syncSettings.autoSyncEnabled) void get().syncClientsWithServer();
  };
  // Server deletions unlink proposals locally too; the push would otherwise be rejected as invalid_client.
  // Versions are never inferred: the server's own revision arrives with the project pull, and unsynced work keeps its CAS base.
  // Quotations are not touched here: the API unlinks them in the deletion transaction and the quotations pull
  // delivers that revision, so the local copy never diverges from its server version.
  const unlinkDeleted = (deleted: Set<string>) =>
    set((s) => s.projects.some((p) => p.clientId && deleted.has(p.clientId))
      ? { projects: s.projects.map((p) => (p.clientId && deleted.has(p.clientId) ? { ...p, clientId: undefined } : p)) }
      : {});

  return {
    clients: [],
    clientChanges: {},
    clientDeletionQueue: [],
    clientSyncFeedback: null,
    activeClientId: null,
    setActiveClientId: (id) => set({ activeClientId: id }),
    createClientRecord: (input) => {
      if (!writable()) return { ok: false, error: 'Tu rol no permite crear clientes.' };
      const validation = validateClientInput(input);
      if (!validation.ok) return { ok: false, error: validation.error };
      const user = get().syncSettings.currentUser;
      const client: ClientRecord = {
        ...validation.value,
        id: `client-${crypto.randomUUID()}`,
        organizationId: user?.organizationId,
        createdById: user?.id,
        createdBy: user?.name || 'Local',
        createdAt: new Date().toISOString(),
        baseVersion: 0,
      };
      set((s) => ({ clients: [...s.clients, client], clientChanges: dirty(client.id, 0) }));
      sync();
      return { ok: true, client };
    },
    updateClientRecord: (id, updates) => {
      const state = get(), existing = state.clients.find((c) => c.id === id);
      if (!writable()) return { ok: false, error: 'Tu rol no permite editar clientes.' };
      if (!existing) return { ok: false, error: 'Cliente no encontrado.' };
      const validation = validateClientInput({ ...clientContent(existing), ...updates });
      if (!validation.ok) return { ok: false, error: validation.error };
      const client = { ...existing, ...validation.value };
      set({
        clients: state.clients.map((c) => (c.id === id ? client : c)),
        clientChanges: dirty(id, state.clientChanges[id]?.baseVersion ?? existing.baseVersion ?? existing.version ?? 0),
      });
      sync();
      return { ok: true, client };
    },
    deleteClientRecord: (id) => {
      const state = get(), client = state.clients.find((c) => c.id === id);
      if (!writable() || !client) return false;
      const changes = { ...state.clientChanges };
      delete changes[id];
      const now = new Date().toISOString();
      // A published client may still be rejected by CAS: its links go only when the server confirms (deletedIds).
      const unlinkNow = !state.syncSettings.currentUser || !(client.baseVersion ?? client.version);
      set({
        clients: state.clients.filter((c) => c.id !== id),
        clientChanges: changes,
        clientDeletionQueue: [
          ...state.clientDeletionQueue.filter((c) => c.id !== id),
          { id, ownerId: state.syncSettings.currentUser?.id, baseVersion: client.baseVersion ?? client.version ?? 0 },
        ],
        activeClientId: state.activeClientId === id ? null : state.activeClientId,
        // The server unlinks its copies in the same transaction; local copies follow without touching printed data.
        projects: unlinkNow
          ? state.projects.map((p) => (p.clientId === id && !p.isDeleted ? { ...p, clientId: undefined, syncStatus: 'pending', updatedAt: now } : p))
          : state.projects,
        ...(unlinkNow ? dropQuotationLinks(state, 'clientId', new Set([id]), state.syncSettings.currentUser?.id, { localWorkspace: !state.syncSettings.currentUser }) : {}),
      });
      sync();
      return true;
    },
    linkProposalToClient: (projectId, clientId) => {
      const state = get(), project = state.projects.find((p) => p.id === projectId), user = state.syncSettings.currentUser;
      if (!writable()) return { ok: false, error: 'Tu rol no permite enlazar propuestas.' };
      if (!project) return { ok: false, error: 'Propuesta no encontrada.' };
      if (project.isDeleted) return { ok: false, error: 'Las propuestas en papelera son de solo lectura.' };
      if (project.syncStatus === 'conflict') return { ok: false, error: 'Resuelve primero el conflicto de la propuesta.' };
      if (user && project.organizationId && !ownsProject(project, state.syncSettings.serverUrl, user.organizationId))
        return { ok: false, error: 'La propuesta pertenece a otro espacio de trabajo.' };
      if (clientId && !state.clients.some((c) => c.id === clientId)) return { ok: false, error: 'Cliente no encontrado.' };
      if ((project.clientId ?? null) === clientId) return { ok: true };
      set({
        projects: state.projects.map((p) =>
          p.id === projectId
            ? { ...p, clientId: clientId || undefined, syncStatus: 'pending', updatedAt: new Date().toISOString() }
            : p,
        ),
      });
      state.triggerAutoSync(false);
      return { ok: true };
    },
    resolveClientConflict: (id, resolution) => {
      const state = get(), change = state.clientChanges[id];
      if (!(change?.serverClient || change?.serverDeleted) || (change.ownerId && change.ownerId !== state.syncSettings.currentUser?.id)) return;
      // Discarding local work is always allowed to its owner; keeping it requires write access.
      if (resolution === 'keep_local' && !writable()) return;
      const changes = { ...state.clientChanges };
      if (change.serverDeleted) {
        // The id is a tombstone: keeping the edits recreates the client under a new id.
        const local = state.clients.find((c) => c.id === id);
        delete changes[id];
        const user = state.syncSettings.currentUser;
        const copy: ClientRecord | null = resolution === 'keep_local' && local
          ? { ...local, id: `client-${crypto.randomUUID()}`, createdById: user?.id, createdBy: user?.name || 'Local', createdAt: new Date().toISOString(), version: undefined, updatedAt: undefined, baseVersion: 0 }
          : null;
        if (copy) changes[copy.id] = { revision: crypto.randomUUID(), ownerId: user?.id, baseVersion: 0 };
        set({
          clients: [...state.clients.filter((c) => c.id !== id), ...(copy ? [copy] : [])],
          clientChanges: changes,
          clientSyncFeedback: null,
        });
        if (copy) sync();
        return;
      }
      if (resolution === 'accept_server') {
        delete changes[id];
        set({
          clients: [...state.clients.filter((c) => c.id !== id), change.serverClient!],
          clientChanges: changes,
          clientSyncFeedback: null,
        });
      } else {
        changes[id] = {
          revision: crypto.randomUUID(),
          ownerId: change.ownerId,
          baseVersion: change.serverClient!.baseVersion ?? change.serverClient!.version ?? 0,
        };
        set({ clientChanges: changes, clientSyncFeedback: null });
        sync();
      }
    },
    syncClientsWithServer: (options = {}) => {
      const initial = get(), generation = initial.sessionGeneration, user = initial.syncSettings.currentUser;
      if (running?.generation === generation) {
        if (!options.pullOnly) running.rerun = true;
        return running.promise;
      }
      if (!user || !initial.syncSettings.authToken)
        return Promise.resolve({ success: false, message: 'Inicia sesión para sincronizar clientes.' });
      const scope = workspaceScope(initial.syncSettings);
      const current = () =>
        get().sessionGeneration === generation &&
        get().syncSettings.currentUser?.id === user.id &&
        get().syncSettings.serverUrl === initial.syncSettings.serverUrl &&
        workspaceScope(get().syncSettings) === scope &&
        options.stillWriter?.() !== false;
      const transport = ClientSyncService.transport(initial.syncSettings.serverUrl, () => get().syncSettings.authToken || '', options);
      const promise = (async () => {
        try {
          const listed = await ClientSyncService.list(transport);
          if (!current()) return SESSION_CHANGED;
          const remote = new Map(listed.clients.map((c) => [c.id, c]));
          const deleted = new Set(listed.deletedIds);
          // Sent and refused without a conflict record. Conflicts are counted at the end, from the definitive ones: one may
          // appear in the final reconciliation, or be resolved by the user while this pass was sending.
          const refused = new Set<string>();
          let failures = 0;
          const conflict = (id: string, serverClient: ClientRecord, baseVersion?: number) =>
            set((s) => ({
              clientChanges: {
                ...s.clientChanges,
                [id]: { ...(s.clientChanges[id] ?? { revision: crypto.randomUUID(), ownerId: user.id, baseVersion: baseVersion ?? 0 }), serverClient },
              },
            }));
          for (const command of [...get().clientDeletionQueue]) {
            if (!current()) return SESSION_CHANGED;
            if (command.ownerId && command.ownerId !== user.id) continue;
            const release = () => set((s) => ({ clientDeletionQueue: s.clientDeletionQueue.filter((c) => c.id !== command.id) }));
            if (deleted.has(command.id) || (!remote.has(command.id) && command.baseVersion === 0)) {
              release();
              continue;
            }
            if (options.pullOnly) continue;
            const result = await ClientSyncService.remove(transport, command.id, command.baseVersion);
            if (!current()) return SESSION_CHANGED;
            if (result.ok || result.status === 404) {
              remote.delete(command.id);
              deleted.add(command.id);
              release();
              continue;
            }
            if (!(result.status === 409 && result.client)) refused.add(command.id);
            else {
              // A stale deletion is never applied blindly: the server record returns for review.
              const serverClient = result.client;
              set((s) => ({
                clients: [...s.clients.filter((c) => c.id !== command.id), serverClient],
                clientDeletionQueue: s.clientDeletionQueue.filter((c) => c.id !== command.id),
              }));
              conflict(command.id, serverClient, command.baseVersion);
            }
          }
          for (const [id, change] of Object.entries(get().clientChanges)) {
            if (!current()) return SESSION_CHANGED;
            const foreign = !!change.ownerId && change.ownerId !== user.id;
            const local = get().clients.find((c) => c.id === id);
            if (!local) continue;
            if (foreign) {
              // A teammate's retained change is never uploaded or resolved here, but a tombstone must still
              // protect it from the final reconciliation so its owner sees the deletion conflict.
              if (deleted.has(id) && !change.serverDeleted)
                set((s) => ({
                  clientChanges: { ...s.clientChanges, [id]: { ...s.clientChanges[id], serverClient: undefined, serverDeleted: true } },
                }));
              continue;
            }
            if (deleted.has(id)) {
              // Deleted by a teammate while this device holds unsynced edits: kept for review, never pushed.
              // An earlier update conflict is superseded: the server record no longer exists.
              set((s) => ({
                clientChanges: { ...s.clientChanges, [id]: { ...s.clientChanges[id], serverClient: undefined, serverDeleted: true } },
              }));
              continue;
            }
            if (change.serverClient || change.serverDeleted) continue;
            const serverClient = remote.get(id);
            if (serverClient && contentEqual(clientContent(serverClient), clientContent(local))) {
              // Recover a lost PUT receipt only from identical authoritative content.
              // The authoritative metadata is installed together with the cleared change, as in the PUT branch.
              set((s) => {
                const changes = { ...s.clientChanges };
                const acknowledged = changes[id]?.revision === change.revision;
                if (acknowledged) delete changes[id];
                else if (changes[id]) changes[id] = { ...changes[id], baseVersion: serverClient.version ?? changes[id].baseVersion };
                return {
                  clients: s.clients.map((c) =>
                    c.id !== id ? c : acknowledged ? serverClient : { ...c, version: serverClient.version, baseVersion: serverClient.version },
                  ),
                  clientChanges: changes,
                  clientDeletionQueue: s.clientDeletionQueue.map((c) => (c.id === id ? { ...c, baseVersion: serverClient.version ?? c.baseVersion } : c)),
                };
              });
              continue;
            }
            if (serverClient && change.baseVersion === 0) {
              conflict(id, serverClient);
              continue;
            }
            if (options.pullOnly) continue;
            const saved = await ClientSyncService.put(transport, local, change.baseVersion);
            if (!current()) return SESSION_CHANGED;
            if (!saved.ok) {
              if (saved.status === 409 && saved.client) conflict(id, saved.client);
              else refused.add(id);
              continue;
            }
            remote.set(id, saved.client);
            set((s) => {
              const changes = { ...s.clientChanges };
              const acknowledged = changes[id]?.revision === change.revision;
              if (acknowledged) delete changes[id];
              else if (changes[id]) changes[id] = { ...changes[id], baseVersion: saved.client.version ?? changes[id].baseVersion };
              return {
                // Store the receipt with the change it clears, so a later failure in this pass cannot orphan it.
                clients: s.clients.map((c) =>
                  c.id !== id ? c : acknowledged ? saved.client : { ...c, version: saved.client.version, baseVersion: saved.client.version },
                ),
                clientChanges: changes,
                clientDeletionQueue: s.clientDeletionQueue.map((c) => (c.id === id ? { ...c, baseVersion: saved.client.version ?? c.baseVersion } : c)),
              };
            });
          }
          if (!current()) return SESSION_CHANGED;
          set((s) => {
            // Unsynced edits to a tombstoned client stay as a deletion conflict (also those made while this pass awaited
            // another request); everything else about it is dropped.
            const changes = reuseRecord(s.clientChanges, Object.fromEntries(
              Object.entries(s.clientChanges)
                .filter(([id]) => !deleted.has(id) || s.clients.some((x) => x.id === id))
                .map(([id, c]) => [id, !deleted.has(id) || c.serverDeleted ? c : { ...c, serverClient: undefined, serverDeleted: true }]),
            ));
            const pending = s.clients.filter((c) => changes[c.id]);
            const inConflict = pending.filter(({ id }) => (changes[id].serverClient || changes[id].serverDeleted) && (!changes[id].ownerId || changes[id].ownerId === user.id));
            failures = new Set([...refused, ...inConflict.map((c) => c.id)]).size;
            const hidden = new Set(s.clientDeletionQueue.map((c) => c.id));
            const clients = reuseArray(s.clients, [
              ...pending,
              ...[...remote.values()]
                .filter((c) => !changes[c.id] && !hidden.has(c.id))
                .map((c) => reuseIfEqual(s.clients.find((x) => x.id === c.id), c)),
            ]);
            return {
              clients,
              clientChanges: changes,
              activeClientId: clients.some((c) => c.id === s.activeClientId) ? s.activeClientId : null,
              clientSyncFeedback:
                failures
                  ? `${failures} cliente(s) pendientes: hay cambios o permisos distintos. Sincroniza y revisa.`
                  : null,
            };
          });
          unlinkDeleted(deleted);
          return { success: !!options.pullOnly || failures === 0, message: failures ? get().clientSyncFeedback! : 'Clientes sincronizados.' };
        } catch (error) {
          const message = networkErrorMessage(error, 'No se pudieron sincronizar los clientes.');
          if (current()) set({ clientSyncFeedback: message });
          return { success: false, message };
        }
      })().finally(() => {
        if (running?.promise !== promise) return;
        const rerun = running.rerun;
        running = null;
        // Repeat only when local edits arrived during a successful pass; errors require review.
        if (rerun && current() && !get().clientSyncFeedback)
          queueMicrotask(() => {
            if (current()) void get().syncClientsWithServer();
          });
      });
      running = { generation, promise, rerun: false };
      return promise;
    },
  };
};
