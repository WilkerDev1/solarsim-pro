import { authorizeProposal, isAdministrator } from '../../../shared/permissions';
import type { FolderSlice, SimulationSlice } from '../types';
import type { ProjectFolder } from '../../types';
import { FolderSyncService } from '../../services/folderSyncService';
import { ownsProject } from '../sync/projectReconciliation';
import { createFullListCollection } from '../sync/collectionSync';
import { dropQuotationLinks } from '../sync/quotationContent';
import { FOREIGN_FOLDER_CONFLICT_TEXT, folderMoveTargets, isForeignFolderConflict } from '../../utils/folderConflicts';

const FOLDER_COLOR = '#10b981';

export const createFolderSlice: SimulationSlice<FolderSlice> = (set, get) => {
  const account = () => get().syncSettings.currentUser;
  const collection = createFullListCollection<ProjectFolder>(set, get, {
    step: 'folders',
    fields: { items: 'folders', changes: 'folderChanges', queue: 'folderDeletionQueue', feedback: 'folderSyncFeedback', active: 'activeFolderId', conflict: 'serverFolder', link: 'folderId' },
    idPrefix: 'folder',
    content: ({ name, color, description, hideFromGeneral, visibility }) => ({
      name, color: color || FOLDER_COLOR, description: description || '', hideFromGeneral: hideFromGeneral ?? false, visibility: visibility ?? 'public',
    }),
    texts: {
      signIn: 'Inicia sesión para sincronizar carpetas.', failed: 'No se pudieron sincronizar las carpetas.', done: 'Carpetas sincronizadas.',
      pending: (count) => `${count} carpeta(s) pendientes: hay cambios o permisos distintos. Sincroniza y revisa.`,
    },
    api: {
      transport: FolderSyncService.transport,
      list: async (transport) => {
        const listed = await FolderSyncService.list(transport);
        if (!listed.supported) throw new Error('El servidor no admite sincronización de carpetas.');
        return listed;
      },
      put: async (transport, folder, baseVersion) => ({ status: 200, ...(await FolderSyncService.put(transport, folder.id, { ...folder, baseVersion })) }),
      remove: FolderSyncService.remove,
    },
    // So its proposals do not wait for a folder the server already has.
    reconcileForeignCreations: true,
    // Existing local folders are explicitly in this organization workspace; keep their IDs and publish once. Loaded before
    // publishing legacy local definitions: never overwrite an existing shared folder blindly.
    adopt: (onServer) => {
      for (const { id, version } of get().folders) if (!version && !onServer(id) && !get().folderChanges[id] && collection.writable()) set(collection.dirty(id));
    },
    rerun: () => get().syncFoldersWithServer(),
  });
  const createdByAnother = (folder: ProjectFolder) => !!folder.createdById && folder.createdById !== account()?.id;
  /** Carpeta que esta cuenta puede editar o eliminar. Con ediciones sin resolver de otra cuenta se perderían: se rechaza y se dice. */
  const editable = (id: string): ProjectFolder | null => {
    const folder = get().folders.find((f) => f.id === id);
    if (!collection.writable() || !folder || (folder.visibility === 'private' && createdByAnother(folder))) return null;
    if (!isForeignFolderConflict(get().folderChanges[id], account()?.id)) return folder;
    set({ folderSyncFeedback: FOREIGN_FOLDER_CONFLICT_TEXT });
    return null;
  };

  return {
    folders: [],
    folderChanges: {},
    folderDeletionQueue: [],
    folderSyncFeedback: null,
    activeFolderId: null,
    activeTeamMemberFilter: null,
    setActiveFolderId: (id) => set({ activeFolderId: id, activeTeamMemberFilter: null }),
    setActiveTeamMemberFilter: (member) => set({ activeTeamMemberFilter: member, activeFolderId: null }),
    createFolder: (name, color = FOLDER_COLOR, description = '', hideFromGeneral = false, visibility = 'public') => {
      if (!collection.writable() || !name.trim()) return null;
      const user = account();
      const folder: ProjectFolder = {
        id: `folder-${crypto.randomUUID()}`, name: name.trim(), color, description, hideFromGeneral, visibility, createdAt: new Date().toISOString(),
        createdBy: user?.name || 'Local', createdById: user?.id, organizationId: user?.organizationId, baseVersion: 0,
      };
      set((state) => ({ folders: [...state.folders, folder], ...collection.dirty(folder.id), saveFeedbackMessage: `Carpeta "${folder.name}" creada.` }));
      collection.publish();
      return folder;
    },
    updateFolder: (id, updates) => {
      const existing = editable(id);
      if (!existing) return;
      if (updates.visibility === 'private' && createdByAnother(existing)) {
        set({ folderSyncFeedback: 'Solo el creador puede hacer privada esta carpeta.' });
        return;
      }
      const { name = existing.name, color = existing.color, description = existing.description, hideFromGeneral = existing.hideFromGeneral, visibility = existing.visibility } = updates;
      if (!name.trim()) return;
      set((state) => ({
        folders: state.folders.map((f) => (f.id === id ? { ...f, name: name.trim(), color, description, hideFromGeneral, visibility } : f)),
        ...collection.dirty(id, existing),
      }));
      collection.publish();
    },
    deleteFolder: (id) => {
      const folder = editable(id), state = get(), user = account();
      if (!folder) return;
      const updatedAt = new Date().toISOString();
      set({
        ...collection.removed(folder),
        projects: state.projects.map((p) => (p.folderId === id ? { ...p, folderId: undefined, syncStatus: 'pending', updatedAt } : p)),
        saveFeedbackMessage: 'Carpeta eliminada; los proyectos se conservan.',
        // Draft quotations lose only the link; the others keep it (see dropQuotationLinks).
        ...dropQuotationLinks(state, 'folderId', new Set([id]), user?.id, { localWorkspace: !user }),
      });
      collection.publish();
    },
    moveProjectToFolder: (projectId, targetFolderId) => {
      const state = get(), project = state.projects.find((p) => p.id === projectId), user = account();
      if (!project || !authorizeProposal(user, 'organize', { isDeleted: project.isDeleted, lock: project.lock }).ok || (user && !ownsProject(project, state.syncSettings.serverUrl, user.organizationId))) return;
      if (targetFolderId && !folderMoveTargets(state.folders, state.folderChanges).some((f) => f.id === targetFolderId)) return;
      set({
        projects: state.projects.map((p) => (p.id === projectId ? { ...p, folderId: targetFolderId || undefined, syncStatus: 'pending', updatedAt: new Date().toISOString() } : p)),
      });
      state.triggerAutoSync(false);
    },
    resolveFolderConflict: (id, resolution) => {
      const change = get().folderChanges[id], user = account();
      if (!(change?.serverFolder || change?.serverDeleted)) return;
      // Another account's conflict is only for its owner, except for an ADMIN who explicitly discards it.
      if (isForeignFolderConflict(change, user?.id) ? resolution !== 'discard_foreign' || !user || !isAdministrator(user) : resolution === 'discard_foreign') return;
      // Discarding local work is always allowed to its owner; keeping it requires write access.
      if (resolution === 'keep_local' && !collection.writable()) return;
      // The former proposals of a deleted folder are already outside (the server took them out in the same deletion); they
      // are not moved into the new one. Links left to the dead id (data saved by an earlier version) are dropped as the
      // download does. Among the quotations, only drafts waiting to be sent: the API already unlinked the rest and the
      // pull brings it.
      collection.resolve(id, resolution === 'keep_local', (state, copyId) => ({
        ...collection.unlinked(state, (folderId) => folderId === id),
        ...(state.quotations.some((q) => q.folderId === id)
          ? { quotations: state.quotations.map((q) => (q.folderId === id && q.status === 'draft' && state.quotationChanges[q.id] ? { ...q, folderId: undefined } : q)) }
          : {}),
        activeFolderId: state.activeFolderId === id ? copyId : state.activeFolderId,
      }));
    },
    syncFoldersWithServer: collection.sync,
  };
};
