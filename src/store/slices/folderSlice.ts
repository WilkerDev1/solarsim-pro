import { canAdminister, isWriterRole } from '../../../shared/permissions';
import { SimulationSlice, FolderSlice } from "../types";
import { ProjectFolder } from "../../types";
import { fetchWithTransport } from "../../services/syncService";
import { networkErrorMessage } from "../../features/session/cloudAccess";
import { ownsProject } from "../sync/projectReconciliation";
import { workspaceScope } from "../sync/organizationWorkspace";
import { contentEqual } from "../sync/projectDifferences";
import { reuseArray, reuseIfEqual, reuseRecord } from "../sync/structuralSharing";
import { dropQuotationLinks } from "../sync/quotationContent";
import { FOREIGN_FOLDER_CONFLICT_TEXT, folderMoveTargets, isForeignFolderConflict } from "../../utils/folderConflicts";

// Compare the editable definition, excluding server attribution and receipt metadata.
const folderContent = (folder: ProjectFolder) => ({
  name: folder.name,
  color: folder.color || "#10b981",
  description: folder.description || "",
  hideFromGeneral: folder.hideFromGeneral ?? false,
  visibility: folder.visibility ?? "public",
});

type FolderReceiptState = Pick<FolderSlice, "folders" | "folderChanges" | "folderDeletionQueue">;
// Clear an acknowledged change and store the server's folder in the same update, so a later failure
// in the pass cannot leave the folder marked clean with a stale version. A newer local revision stays
// pending and only adopts the server version as its base.
const installReceipt = (
  s: FolderReceiptState,
  id: string,
  revision: string,
  server: ProjectFolder,
): Partial<FolderReceiptState> => {
  const changes = { ...s.folderChanges };
  const acknowledged = changes[id]?.revision === revision;
  if (acknowledged) delete changes[id];
  else if (changes[id])
    changes[id] = { ...changes[id], baseVersion: server.version ?? changes[id].baseVersion };
  return {
    folders: s.folders.map((f) =>
      f.id !== id
        ? f
        : acknowledged
          ? server
          : { ...f, version: server.version, baseVersion: server.version },
    ),
    folderChanges: changes,
    folderDeletionQueue: s.folderDeletionQueue.map((command) =>
      command.id === id ? { ...command, baseVersion: server.version ?? command.baseVersion } : command,
    ),
  };
};

export const createFolderSlice: SimulationSlice<FolderSlice> = (set, get) => {
  let running: {
    generation: number;
    rerun: boolean;
    promise: Promise<{ success: boolean; message: string }>;
  } | null = null;
  const writable = () =>
    !get().syncSettings.currentUser ||
    isWriterRole(get().syncSettings.currentUser!.role);
  const dirty = (id: string, baseVersion: number) => ({
    ...get().folderChanges,
    [id]: {
      revision: crypto.randomUUID(),
      ownerId: get().syncSettings.currentUser?.id,
      baseVersion,
    },
  });
  /** Editing or deleting would replace the owner of another account's unresolved edits, or drop them: refused and said. */
  const heldByAnother = (id: string) => {
    if (!isForeignFolderConflict(get().folderChanges[id], get().syncSettings.currentUser?.id)) return false;
    set({ folderSyncFeedback: FOREIGN_FOLDER_CONFLICT_TEXT });
    return true;
  };
  const sync = () => {
    if (get().syncSettings.authToken && get().syncSettings.autoSyncEnabled)
      void get().syncFoldersWithServer();
  };
  return {
    folders: [],
    folderChanges: {},
    folderDeletionQueue: [],
    folderSyncFeedback: null,
    activeFolderId: null,
    activeTeamMemberFilter: null,
    setActiveFolderId: (id) =>
      set({ activeFolderId: id, activeTeamMemberFilter: null }),
    setActiveTeamMemberFilter: (member) =>
      set({ activeTeamMemberFilter: member, activeFolderId: null }),
    createFolder: (
      name,
      color = "#10b981",
      description = "",
      hideFromGeneral = false,
      visibility = "public",
    ) => {
      if (!writable() || !name.trim()) return null;
      const user = get().syncSettings.currentUser;
      const folder: ProjectFolder = {
        id: `folder-${crypto.randomUUID()}`,
        name: name.trim(),
        color,
        description,
        hideFromGeneral,
        visibility,
        createdAt: new Date().toISOString(),
        createdBy: user?.name || "Local",
        createdById: user?.id,
        organizationId: user?.organizationId,
        baseVersion: 0,
      };
      set((state) => ({
        folders: [...state.folders, folder],
        folderChanges: dirty(folder.id, 0),
        saveFeedbackMessage: `Carpeta "${folder.name}" creada.`,
      }));
      sync();
      return folder;
    },
    updateFolder: (id, updates) => {
      const state = get(),
        existing = state.folders.find((f) => f.id === id);
      if (
        !writable() ||
        !existing ||
        (existing.visibility === "private" &&
          existing.createdById &&
          existing.createdById !== state.syncSettings.currentUser?.id) ||
        heldByAnother(id)
      )
        return;
      if (
        updates.visibility === "private" &&
        existing.createdById &&
        existing.createdById !== state.syncSettings.currentUser?.id
      ) {
        set({
          folderSyncFeedback:
            "Solo el creador puede hacer privada esta carpeta.",
        });
        return;
      }
      const {
        name = existing.name,
        color = existing.color,
        description = existing.description,
        hideFromGeneral = existing.hideFromGeneral,
        visibility = existing.visibility,
      } = updates;
      if (!name.trim()) return;
      set({
        folders: state.folders.map((f) =>
          f.id === id
            ? {
                ...f,
                name: name.trim(),
                color,
                description,
                hideFromGeneral,
                visibility,
              }
            : f,
        ),
        folderChanges: dirty(
          id,
          state.folderChanges[id]?.baseVersion ??
            existing.baseVersion ??
            existing.version ??
            0,
        ),
      });
      sync();
    },
    deleteFolder: (id) => {
      const state = get(),
        folder = state.folders.find((f) => f.id === id);
      if (
        !writable() ||
        !folder ||
        (folder.visibility === "private" &&
          folder.createdById &&
          folder.createdById !== state.syncSettings.currentUser?.id) ||
        heldByAnother(id)
      )
        return;
      const changes = { ...state.folderChanges };
      delete changes[id];
      set({
        folders: state.folders.filter((f) => f.id !== id),
        folderChanges: changes,
        folderDeletionQueue: [
          ...state.folderDeletionQueue.filter((c) => c.id !== id),
          {
            id,
            ownerId: state.syncSettings.currentUser?.id,
            baseVersion: folder.baseVersion ?? folder.version ?? 0,
          },
        ],
        activeFolderId:
          state.activeFolderId === id ? null : state.activeFolderId,
        projects: state.projects.map((p) =>
          p.folderId === id
            ? {
                ...p,
                folderId: undefined,
                syncStatus: "pending",
                updatedAt: new Date().toISOString(),
              }
            : p,
        ),
        saveFeedbackMessage: "Carpeta eliminada; los proyectos se conservan.",
        // Draft quotations lose only the link; the others keep it (see dropQuotationLinks).
        ...dropQuotationLinks(
          state,
          "folderId",
          new Set([id]),
          state.syncSettings.currentUser?.id,
          { localWorkspace: !state.syncSettings.currentUser },
        ),
      });
      sync();
    },
    moveProjectToFolder: (projectId, targetFolderId) => {
      const state = get(),
        project = state.projects.find((p) => p.id === projectId),
        user = state.syncSettings.currentUser;
      if (
        !writable() ||
        !project ||
        project.isDeleted ||
        (user &&
          !ownsProject(
            project,
            state.syncSettings.serverUrl,
            user.organizationId,
          )) ||
        (targetFolderId &&
          !folderMoveTargets(state.folders, state.folderChanges).some((f) => f.id === targetFolderId))
      )
        return;
      set({
        projects: state.projects.map((p) =>
          p.id === projectId
            ? {
                ...p,
                folderId: targetFolderId || undefined,
                syncStatus: "pending",
                updatedAt: new Date().toISOString(),
              }
            : p,
        ),
      });
      state.triggerAutoSync(false);
    },
    resolveFolderConflict: (id, resolution) => {
      const state = get(),
        change = state.folderChanges[id],
        account = state.syncSettings.currentUser;
      if (!(change?.serverFolder || change?.serverDeleted)) return;
      // Another account's conflict is only for its owner, except for an ADMIN who explicitly discards it.
      if (isForeignFolderConflict(change, account?.id) ? resolution !== "discard_foreign" || !account || !canAdminister(account) : resolution === "discard_foreign")
        return;
      // Discarding local work is always allowed to its owner; keeping it requires write access.
      if (resolution === "keep_local" && !writable()) return;
      const changes = { ...state.folderChanges };
      if (change.serverDeleted) {
        // The id is a tombstone: keeping the edits creates a new folder with a new id. Its former proposals are already
        // outside (the server took them out in the same deletion); they are not moved into the new one.
        const local = state.folders.find((f) => f.id === id),
          user = state.syncSettings.currentUser;
        delete changes[id];
        const copy: ProjectFolder | null =
          resolution === "keep_local" && local
            ? {
                ...local,
                id: `folder-${crypto.randomUUID()}`,
                createdAt: new Date().toISOString(),
                createdBy: user?.name || "Local",
                createdById: user?.id,
                version: undefined,
                baseVersion: 0,
              }
            : null;
        if (copy)
          changes[copy.id] = {
            revision: crypto.randomUUID(),
            ownerId: user?.id,
            baseVersion: 0,
          };
        set({
          folders: [
            ...state.folders.filter((f) => f.id !== id),
            ...(copy ? [copy] : []),
          ],
          folderChanges: changes,
          folderSyncFeedback: null,
          // Links left to the dead id (data saved by an earlier version): dropped as the download does, without touching
          // status or CAS base. Among the quotations, only drafts waiting to be sent: the API already unlinked the rest and
          // the pull brings it.
          projects: state.projects.some((p) => p.folderId === id)
            ? state.projects.map((p) =>
                p.folderId === id ? { ...p, folderId: undefined } : p,
              )
            : state.projects,
          quotations: state.quotations.some((q) => q.folderId === id)
            ? state.quotations.map((q) =>
                q.folderId === id && q.status === "draft" && state.quotationChanges[q.id]
                  ? { ...q, folderId: undefined }
                  : q,
              )
            : state.quotations,
          activeFolderId:
            state.activeFolderId === id
              ? (copy?.id ?? null)
              : state.activeFolderId,
        });
        if (copy) sync();
        return;
      }
      if (resolution !== "keep_local") {
        delete changes[id];
        set({
          folders: state.folders.map((f) =>
            f.id === id ? change.serverFolder! : f,
          ),
          folderChanges: changes,
          folderSyncFeedback: null,
        });
      } else {
        changes[id] = {
          revision: crypto.randomUUID(),
          ownerId: change.ownerId,
          baseVersion:
            change.serverFolder!.baseVersion ??
            change.serverFolder!.version ??
            0,
        };
        set({ folderChanges: changes, folderSyncFeedback: null });
        sync();
      }
    },
    syncFoldersWithServer: (options = {}) => {
      const initial = get(),
        generation = initial.sessionGeneration,
        user = initial.syncSettings.currentUser;
      if (running?.generation === generation) {
        if (!options.pullOnly) running.rerun = true;
        return running.promise;
      }
      if (!user || !initial.syncSettings.authToken)
        return Promise.resolve({
          success: false,
          message: "Inicia sesión para sincronizar carpetas.",
        });
      const scope = workspaceScope(initial.syncSettings);
      const current = () =>
        get().sessionGeneration === generation &&
        get().syncSettings.currentUser?.id === user.id &&
        get().syncSettings.serverUrl === initial.syncSettings.serverUrl &&
        workspaceScope(get().syncSettings) === scope &&
        options.stillWriter?.() !== false;
      const request = (path: string, init: RequestInit = {}) =>
        fetchWithTransport(
          `${initial.syncSettings.serverUrl.replace(/\/+$/, "")}/api/folders${path}`,
          {
            ...init,
            headers: {
              Authorization: `Bearer ${get().syncSettings.authToken}`,
              "Content-Type": "application/json",
            },
          },
          "La descarga de carpetas",
          options,
        );
      const promise = (async () => {
        try {
          // Load before publishing legacy local definitions: never overwrite an existing shared folder blindly.
          const response = await request("");
          const data = await response.json();
          if (!response.ok || !data.success || !Array.isArray(data.folders))
            throw new Error(
              data.error || "El servidor no admite sincronización de carpetas.",
            );
          if (!current())
            return { success: false, message: "La sesión cambió." };
          const remote = new Map<string, ProjectFolder>(
            data.folders.map((f: ProjectFolder) => [f.id, f]),
          );
          const deleted = new Set<string>(data.deletedIds || []);
          // Existing local folders are explicitly in this organization workspace; keep their IDs and publish once.
          for (const f of get().folders)
            if (
              !f.version &&
              !remote.has(f.id) &&
              !deleted.has(f.id) &&
              !get().folderChanges[f.id] &&
              writable()
            )
              set({ folderChanges: dirty(f.id, 0) });
          let failures = 0;
          for (const command of [...get().folderDeletionQueue]) {
            if (!current())
              return { success: false, message: "La sesión cambió." };
            if (command.ownerId && command.ownerId !== user.id) continue;
            if (
              deleted.has(command.id) ||
              (!remote.has(command.id) && command.baseVersion === 0)
            ) {
              set((s) => ({
                folderDeletionQueue: s.folderDeletionQueue.filter(
                  (v) => v.id !== command.id,
                ),
              }));
              continue;
            }
            if (options.pullOnly) continue;
            const r = await request(
              `/${encodeURIComponent(command.id)}?baseVersion=${command.baseVersion}`,
              { method: "DELETE" },
            );
            if (!current())
              return { success: false, message: "La sesión cambió." };
            if (r.ok) {
              remote.delete(command.id);
              deleted.add(command.id);
              set((s) => ({
                folderDeletionQueue: s.folderDeletionQueue.filter(
                  (v) => v.id !== command.id,
                ),
              }));
            } else {
              failures++;
              const body = await r.json();
              if (!current())
                return { success: false, message: "La sesión cambió." };
              if (r.status === 409 && body.folder)
                set((s) => ({
                  folders: [
                    ...s.folders.filter((f) => f.id !== command.id),
                    body.folder,
                  ],
                  folderDeletionQueue: s.folderDeletionQueue.filter(
                    (v) => v.id !== command.id,
                  ),
                  folderChanges: {
                    ...s.folderChanges,
                    [command.id]: {
                      revision: crypto.randomUUID(),
                      ownerId: user.id,
                      baseVersion: command.baseVersion,
                      serverFolder: body.folder,
                    },
                  },
                }));
            }
          }
          for (const [id, change] of Object.entries(get().folderChanges)) {
            if (!current())
              return { success: false, message: "La sesión cambió." };
            // Another account's work is never sent. Only its creation is reconciled with the download, so that a lost
            // receipt does not keep hiding that the server already has the folder (its proposals would wait for nothing).
            const foreign = !!change.ownerId && change.ownerId !== user.id;
            if (foreign && change.baseVersion !== 0) continue;
            const f = get().folders.find((v) => v.id === id);
            if (!f || deleted.has(id)) continue;
            if (change.serverFolder) {
              if (!foreign) failures++;
              continue;
            }
            const serverFolder = remote.get(id);
            if (serverFolder && contentEqual(folderContent(serverFolder), folderContent(f))) {
              // Recover a lost PUT receipt only from identical authoritative content.
              // Install the authoritative folder together with the cleared change, as the PUT branch does.
              set((s) => installReceipt(s, id, change.revision, serverFolder));
              continue;
            }
            if (serverFolder && change.baseVersion === 0) {
              // A lost creation ACK or legacy definition must not discard divergent local work.
              if (!foreign) failures++;
              set((s) => ({ folderChanges: {
                ...s.folderChanges,
                [id]: { ...s.folderChanges[id], serverFolder },
              } }));
              continue;
            }
            if (options.pullOnly || foreign) continue;
            const r = await request(`/${encodeURIComponent(id)}`, {
              method: "PUT",
              body: JSON.stringify({ ...f, baseVersion: change.baseVersion }),
            });
            const saved = await r.json();
            if (!current())
              return { success: false, message: "La sesión cambió." };
            if (!r.ok || !saved.folder) {
              failures++;
              if (r.status === 409 && saved.folder)
                set((s) => ({
                  folderChanges: {
                    ...s.folderChanges,
                    [id]: {
                      ...s.folderChanges[id],
                      serverFolder: saved.folder,
                    },
                  },
                }));
              continue;
            }
            remote.set(id, saved.folder);
            set((s) => installReceipt(s, id, change.revision, saved.folder));
          }
          if (!current())
            return { success: false, message: "La sesión cambió." };
          set((s) => {
            // Unsent edits to a folder deleted on the server stay as a deletion conflict, never published again under
            // that id; a teammate's are kept for their owner. Everything else about a tombstone is dropped.
            const changes = reuseRecord(
              s.folderChanges,
              Object.fromEntries(
                Object.entries(s.folderChanges)
                  .filter(
                    ([id]) =>
                      !deleted.has(id) || s.folders.some((f) => f.id === id),
                  )
                  .map(([id, change]) => [
                    id,
                    !deleted.has(id) || change.serverDeleted
                      ? change
                      : { ...change, serverFolder: undefined, serverDeleted: true },
                  ]),
              ),
            );
            const own = Object.values(changes).filter(
              (c) => !c.ownerId || c.ownerId === user.id,
            );
            failures += own.filter((c) => c.serverDeleted).length;
            const pending = s.folders.filter((f) => changes[f.id]);
            const hiddenDeletes = new Set(
              s.folderDeletionQueue.map((c) => c.id),
            );
            const folders = reuseArray(s.folders, [
              ...pending,
              ...[...remote.values()]
                .filter(
                  (f) =>
                    !pending.some((p) => p.id === f.id) &&
                    !hiddenDeletes.has(f.id),
                )
                .map((f) => reuseIfEqual(s.folders.find((v) => v.id === f.id), f)),
            ]);
            return {
              folders,
              folderChanges: changes,
              // The API took the proposals out of the folder in the same deletion. Local copies lose only the dead link:
              // the push would reject it (invalid_folder). Status and CAS base stay; the server's revision comes with the pull.
              ...(s.projects.some((p) => p.folderId && deleted.has(p.folderId))
                ? {
                    projects: s.projects.map((p) =>
                      p.folderId && deleted.has(p.folderId)
                        ? { ...p, folderId: undefined }
                        : p,
                    ),
                  }
                : {}),
              activeFolderId: folders.some((f) => f.id === s.activeFolderId)
                ? s.activeFolderId
                : null,
              folderSyncFeedback:
                failures || own.some((c) => c.serverFolder)
                  ? `${failures} carpeta(s) pendientes: hay cambios o permisos distintos. Sincroniza y revisa.`
                  : null,
            };
          });
          return {
            success: !!options.pullOnly || failures === 0,
            message: failures
              ? get().folderSyncFeedback!
              : "Carpetas sincronizadas.",
          };
        } catch (error) {
          const message = networkErrorMessage(error, "No se pudieron sincronizar las carpetas.");
          if (current()) set({ folderSyncFeedback: message });
          return { success: false, message };
        }
      })().finally(() => {
        if (running?.promise !== promise) return;
        const rerun = running.rerun;
        running = null;
        // Repeat only when local edits arrived during this successful pass; errors require review.
        if (rerun && current() && !get().folderSyncFeedback)
          queueMicrotask(() => {
            if (current()) void get().syncFoldersWithServer();
          });
      });
      running = { generation, promise, rerun: false };
      return promise;
    },
  };
};
