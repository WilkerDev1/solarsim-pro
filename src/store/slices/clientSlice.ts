import { clientContent, validateClientInput, type ClientInput } from '../../../shared/clients';
import { UNKNOWN_DOCUMENT_ASSET, isAssetRef } from '../../../shared/documentAssets';
import type { SimulationSlice } from '../types';
import { authorizeProposal } from '../../../shared/permissions';
import type { ClientChange, ClientDeletionCommand, ClientMutationResult, ClientRecord } from '../../types/client';
import { ClientSyncService } from '../../services/clientSyncService';
import { DocumentAssetService, DocumentAssetUploadError, assetRefFor } from '../../services/documentAssetService';
import type { CollectionSyncOptions } from '../../services/syncService';
import { refusedBySession } from '../../features/session/accessGate';
import { ownsProject } from '../sync/projectReconciliation';
import { SessionChangedError, createFullListCollection, type SyncPass } from '../sync/collectionSync';
import { dropQuotationLinks } from '../sync/quotationContent';

/**
 * Copia del servidor sobre la local (docs/CLIENTS.md#roles-y-logo). La API guarda el logo como referencia: si es la del
 * logo en línea de este equipo, se conserva la imagen. Una API sin la migración 017 no trae `role` (ni `logo`): se
 * conservan los locales (solo viven en este equipo hasta que se despliegue la API).
 */
async function keepLocalClientFields(server: ClientRecord, local: ClientRecord | undefined): Promise<ClientRecord> {
  if (!local) return server;
  if (server.role === undefined) return { ...server, role: local.role, logo: local.logo };
  const mine = local.logo;
  if (!mine || isAssetRef(mine) || !server.logo || !isAssetRef(server.logo)) return server;
  return server.logo === (await assetRefFor(mine)) ? { ...server, logo: mine } : server;
}

/** Sube el logo en línea (una vez por espacio de trabajo) y devuelve el registro con su referencia. */
async function withUploadedLogo(client: ClientRecord, session: SyncPass): Promise<ClientRecord | { refused: number }> {
  if (!client.logo || isAssetRef(client.logo)) return client;
  try {
    const assets = DocumentAssetService.transport(session.serverUrl, session.currentToken);
    const logo = await DocumentAssetService.ensureUploaded(assets, session.scope, client.logo);
    session.ensure();
    return { ...client, logo };
  } catch (error) {
    if (!session.current() || (error instanceof DocumentAssetUploadError && refusedBySession(error))) throw new SessionChangedError();
    // Red o 5xx: la pasada se detiene y lo reintenta la siguiente. Un rechazo definitivo (415, 413…) deja el cambio pendiente y visible.
    if (!(error instanceof DocumentAssetUploadError) || error.status >= 500) throw error;
    return { refused: error.status };
  }
}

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
    step: 'clients',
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
        const local = new Map(get().clients.map((client) => [client.id, client]));
        return { items: await Promise.all(clients.map((client) => keepLocalClientFields(client, local.get(client.id)))), deletedIds };
      },
      put: async (transport, client, baseVersion, session) => {
        const sent = await withUploadedLogo(client, session);
        if ('refused' in sent) return { ok: false, status: sent.refused, record: null };
        const saved = await ClientSyncService.put(transport, sent, baseVersion);
        // El servidor no tiene el activo (p. ej. tras restaurar su base): la próxima pasada lo vuelve a subir.
        if (!saved.ok && saved.code === UNKNOWN_DOCUMENT_ASSET && saved.missing) DocumentAssetService.forgetUploaded(session.scope, saved.missing);
        const record = saved.client ? await keepLocalClientFields(saved.client, client) : null;
        return { ok: saved.ok, status: saved.ok ? 200 : saved.status, record };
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
      if (!project) return fail('Propuesta no encontrada.');
      if (project.isDeleted) return fail('Las propuestas en papelera son de solo lectura.');
      // ADR 0016: Propuestas = Editar y Clientes ≥ Ver; un cliente del directorio se enlaza aunque la propuesta esté bloqueada.
      if (!authorizeProposal(user, 'linkClient', { lock: project.lock, isDeleted: project.isDeleted }).ok) return fail('Tu rol no permite enlazar propuestas.');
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
