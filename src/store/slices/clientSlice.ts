import { clientContent, validateClientInput, type ClientInput } from '../../../shared/clients';
import type { SimulationSlice } from '../types';
import type { ClientChange, ClientDeletionCommand, ClientMutationResult, ClientRecord } from '../../types/client';
import { ClientSyncService } from '../../services/clientSyncService';
import type { CollectionSyncOptions } from '../../services/syncService';
import { ownsProject } from '../sync/projectReconciliation';
import { createFullListCollection } from '../sync/collectionSync';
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

const fail = (error: string) => ({ ok: false as const, error });

export const createClientSlice: SimulationSlice<ClientSlice> = (set, get) => {
  // Quotations are not touched by a server deletion: the API unlinks them in the same transaction and the quotations pull
  // delivers that revision, so the local copy never diverges from its server version.
  const collection = createFullListCollection<ClientRecord>(set, get, {
    fields: { items: 'clients', changes: 'clientChanges', queue: 'clientDeletionQueue', feedback: 'clientSyncFeedback', active: 'activeClientId', conflict: 'serverClient', link: 'clientId' },
    idPrefix: 'client',
    content: clientContent,
    texts: {
      signIn: 'Inicia sesión para sincronizar clientes.', failed: 'No se pudieron sincronizar los clientes.', done: 'Clientes sincronizados.',
      pending: (count) => `${count} cliente(s) pendientes: hay cambios o permisos distintos. Sincroniza y revisa.`,
    },
    api: {
      transport: (...session) => ClientSyncService.transport(...session),
      list: async (transport) => {
        const { clients, deletedIds } = await ClientSyncService.list(transport);
        return { items: clients, deletedIds };
      },
      put: async (transport, client, baseVersion) => {
        const saved = await ClientSyncService.put(transport, client, baseVersion);
        return { ok: saved.ok, status: saved.ok ? 200 : saved.status, record: saved.client };
      },
      // 404: ya no existe en el servidor.
      remove: async (transport, id, baseVersion) => {
        const { ok, status, client } = await ClientSyncService.remove(transport, id, baseVersion);
        return { ok: ok || status === 404, status, record: client };
      },
    },
    rerun: () => get().syncClientsWithServer(),
  });

  return {
    clients: [],
    clientChanges: {},
    clientDeletionQueue: [],
    clientSyncFeedback: null,
    activeClientId: null,
    setActiveClientId: (id) => set({ activeClientId: id }),
    createClientRecord: (input) => {
      if (!collection.writable()) return fail('Tu rol no permite crear clientes.');
      const validation = validateClientInput(input);
      if (!validation.ok) return fail(validation.error);
      const user = get().syncSettings.currentUser;
      const client: ClientRecord = {
        ...validation.value, id: `client-${crypto.randomUUID()}`, organizationId: user?.organizationId, createdById: user?.id,
        createdBy: user?.name || 'Local', createdAt: new Date().toISOString(), baseVersion: 0,
      };
      set((s) => ({ clients: [...s.clients, client], ...collection.dirty(client.id) }));
      collection.publish();
      return { ok: true, client };
    },
    updateClientRecord: (id, updates) => {
      const { clients } = get(), existing = clients.find((c) => c.id === id);
      if (!collection.writable()) return fail('Tu rol no permite editar clientes.');
      if (!existing) return fail('Cliente no encontrado.');
      const validation = validateClientInput({ ...clientContent(existing), ...updates });
      if (!validation.ok) return fail(validation.error);
      const client = { ...existing, ...validation.value };
      set({ clients: clients.map((c) => (c.id === id ? client : c)), ...collection.dirty(id, existing) });
      collection.publish();
      return { ok: true, client };
    },
    deleteClientRecord: (id) => {
      const state = get(), client = state.clients.find((c) => c.id === id), user = state.syncSettings.currentUser;
      if (!collection.writable() || !client) return false;
      const updatedAt = new Date().toISOString();
      // A published client may still be rejected by CAS: its links go only when the server confirms (deletedIds).
      const unlinkNow = !user || !(client.baseVersion ?? client.version);
      set({
        ...collection.removed(client),
        // The server unlinks its copies in the same transaction; local copies follow without touching printed data.
        ...(unlinkNow ? {
          projects: state.projects.map((p) => (p.clientId === id && !p.isDeleted ? { ...p, clientId: undefined, syncStatus: 'pending' as const, updatedAt } : p)),
          ...dropQuotationLinks(state, 'clientId', new Set([id]), user?.id, { localWorkspace: !user }),
        } : {}),
      });
      collection.publish();
      return true;
    },
    linkProposalToClient: (projectId, clientId) => {
      const state = get(), project = state.projects.find((p) => p.id === projectId), user = state.syncSettings.currentUser;
      if (!collection.writable()) return fail('Tu rol no permite enlazar propuestas.');
      if (!project) return fail('Propuesta no encontrada.');
      if (project.isDeleted) return fail('Las propuestas en papelera son de solo lectura.');
      if (project.syncStatus === 'conflict') return fail('Resuelve primero el conflicto de la propuesta.');
      if (user && project.organizationId && !ownsProject(project, state.syncSettings.serverUrl, user.organizationId))
        return fail('La propuesta pertenece a otro espacio de trabajo.');
      if (clientId && !state.clients.some((c) => c.id === clientId)) return fail('Cliente no encontrado.');
      if ((project.clientId ?? null) === clientId) return { ok: true };
      set({
        projects: state.projects.map((p) => (p.id === projectId ? { ...p, clientId: clientId || undefined, syncStatus: 'pending', updatedAt: new Date().toISOString() } : p)),
      });
      state.triggerAutoSync(false);
      return { ok: true };
    },
    resolveClientConflict: (id, resolution) => {
      const change = get().clientChanges[id];
      if (!(change?.serverClient || change?.serverDeleted) || (change.ownerId && change.ownerId !== get().syncSettings.currentUser?.id)) return;
      // Discarding local work is always allowed to its owner; keeping it requires write access.
      if (resolution === 'keep_local' && !collection.writable()) return;
      collection.resolve(id, resolution === 'keep_local');
    },
    syncClientsWithServer: collection.sync,
  };
};
