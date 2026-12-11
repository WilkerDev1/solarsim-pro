import { isWriterRole } from '../../../shared/permissions';
import { changeWorkspace, workspaceScope as scopeOfSession } from '../sync/organizationWorkspace';
import { annexSessionKey } from '../sync/manualAnnexRegistry';
import { purgeSessionAnnexCaches } from '../sync/remoteAnnexPurge';
import { CompanyService } from '../../services/companyService';
import { projectDifferences } from '../sync/projectDifferences';
import { SimulationSlice, SyncAuthSlice } from '../types';
import { featureScope } from '../../../shared/applicationFeatures';
import { ownsProject, reconcilePulledProjects, acknowledgeProjectPush } from '../sync/projectReconciliation';
import { reuseRecord } from '../sync/structuralSharing';
import { SyncService, registerTokenRenewedListener, registerSessionInvalidatedListener, clearInvalidToken } from '../../services/syncService';
import { acknowledgeQueuedProjectDeletions, createProjectDeletion, ProjectDeletionCommand } from '../sync/projectDeletion';
import type { ProjectConflictInfo, ProjectSimulation } from '../../types';
import { renameJournal } from '../undo/projectUndoJournal';
import { cloudAccess, networkErrorMessage, reauthKey, sessionStatus, shouldAutoOpenReauth } from '../../features/session/cloudAccess';
import { clientOutdatedText, getClientOutdated, isServerBlocked } from '../../services/clientVersionGate';
import { getWebDefaultApiOrigin, pinnedApiOrigin } from '../../platform/runtime';
import { aiKeyScope } from '../../features/ai/aiAccess';
import { requestManualAnnexSync } from '../sync/manualAnnexSync';

let autoSyncDebounceTimer: ReturnType<typeof setTimeout> | null = null;


export const createSyncAuthSlice: SimulationSlice<SyncAuthSlice> = (set, get) => {
  let sessionEpoch = 0;
  let authenticationAttempt: number | null = null;
  const bumpSessionEpoch = () => {
    sessionEpoch = Math.max(sessionEpoch, get()?.sessionGeneration || 0) + 1;
    return sessionEpoch;
  };
  const captureSession = () => {
    const captured = get().syncSettings;
    const epoch = sessionEpoch;
    return { ...captured, isCurrent: () => {
      const current = get().syncSettings;
      return epoch === sessionEpoch && current.serverUrl === captured.serverUrl && current.currentUser?.id === captured.currentUser?.id && current.currentUser?.organizationId === captured.currentUser?.organizationId && !!current.authToken;
    } };
  };
  registerTokenRenewedListener((newToken, origin) => {
    const session = get().syncSettings;
    if (origin && origin.serverUrl === session.serverUrl.trim().replace(/\/+$/, '') && origin.token === session.authToken) set({ syncSettings: { ...session, authToken: newToken } });
  });
  registerSessionInvalidatedListener((origin) => {
    const session = get().syncSettings;
    if (origin && origin.serverUrl === session.serverUrl.trim().replace(/\/+$/, '') && origin.token === session.authToken) {
      if (autoSyncDebounceTimer) {
        clearTimeout(autoSyncDebounceTimer);
        autoSyncDebounceTimer = null;
      }
      const epoch = authenticationAttempt === sessionEpoch ? sessionEpoch : bumpSessionEpoch();
      set((state) => ({
        syncSettings: {
          ...state.syncSettings,
          authToken: null,
        },
        sessionGeneration: epoch,
        isSyncing: false,
        activeConflict: null,
        featurePolicyRequest: null,
        syncFeedbackMessage: 'Tu sesión expiró por seguridad. Inicia sesión nuevamente; tu trabajo local se conserva.',
      }));
      get().ensureReauthPrompt();
    }
  });
  const closedReauthPrompt = { open: false, dismissedKey: null };
  // Caché de anexos de la cuenta (bytes descargados, vínculos y vistas previas): se purga al cerrar sesión y cuando la
  // identidad `servidor|organización|usuario` cambia (otra cuenta, organización o servidor). Renovar el token o volver a
  // entrar con la misma cuenta no purga nada.
  const annexSession = () => {
    const { syncSettings, workspaceScope } = get();
    return { identity: annexSessionKey(syncSettings.serverUrl, syncSettings.currentUser?.organizationId, syncSettings.currentUser?.id), scope: workspaceScope || scopeOfSession(syncSettings) };
  };
  const purgeAnnexesIfSessionChanged = (before: ReturnType<typeof annexSession>) => {
    const after = annexSession().identity;
    if (after === before.identity) return;
    void purgeSessionAnnexCaches({ previousScope: before.scope, ...(after ? { keepSession: after } : {}) });
  };

  return {
  reauthPrompt: closedReauthPrompt,
  ensureReauthPrompt: () => {
    const { syncSettings, reauthPrompt } = get();
    if (!reauthPrompt.open && shouldAutoOpenReauth(sessionStatus(syncSettings), reauthKey(syncSettings), reauthPrompt.dismissedKey)) set({ reauthPrompt: { ...reauthPrompt, open: true } });
  },
  dismissReauthPrompt: () => set({ reauthPrompt: { open: false, dismissedKey: reauthKey(get().syncSettings) } }),
  requestSignIn: () => {
    const { syncSettings, reauthPrompt } = get();
    if (sessionStatus(syncSettings) === 'reauth_required') set({ reauthPrompt: { ...reauthPrompt, open: true } });
    else get().openSettingsModal('account');
  },
  sessionGeneration: 0,
  workspaceScope: '',
  organizationWorkspaces: {},
  switchOrganization: async (organizationId) => {
    const session = captureSession();
    if (!session.authToken) return { success: false, error: 'Inicia sesión primero.' };
    const result = await CompanyService.switch(session.serverUrl, session.authToken, organizationId);
    if (!session.isCurrent()) return { success: false, error: 'La sesión cambió.' };
    if (!result.success || !result.token || !result.user) return { success: false, error: result.error || 'Respuesta de sesión inválida.' };
    const epoch = bumpSessionEpoch();
    if (autoSyncDebounceTimer) { clearTimeout(autoSyncDebounceTimer); autoSyncDebounceTimer = null; }
    const before = annexSession();
    set(state => { const syncSettings = { ...state.syncSettings, authToken: result.token!, currentUser: result.user!, lastSyncTimestamp: null }; return { ...changeWorkspace(state, syncSettings), syncSettings, sessionGeneration: epoch, isSyncing: false, organizationAiKeys: null }; });
    purgeAnnexesIfSessionChanged(before);
    void get().loadOrganizationFeaturePolicy();
    void get().loadOrganizationAiKey();
    void get().syncOrganizationCompanyProfile();
    void get().syncProjectsWithServer(false);
    return { success: true };
  },
  syncSettings: {
    serverUrl: getWebDefaultApiOrigin(),
    autoSyncEnabled: true,
    lastSyncTimestamp: null,
    authToken: null,
    currentUser: null,
  },
  projectDeletionQueue: [],
  projectSyncCursor: null,
  queueProjectDeletion: (project) => {
    const { serverUrl, currentUser } = get().syncSettings;
    if (!currentUser || !ownsProject(project, serverUrl, currentUser.organizationId)) return;
    const scope = featureScope(serverUrl, currentUser.organizationId);
    set((state) => ({ projectDeletionQueue: [...state.projectDeletionQueue.filter((item) => item.scope !== scope || item.id !== project.id), createProjectDeletion(project, scope)] }));
  },
  isSyncing: false,
  syncFeedbackMessage: null,

  setSyncSettings: (requested) => {
    // En web con `apiOrigin` fijado por el despliegue, la sesión no se desvía a otro servidor (staging ↔ producción).
    const pinned = pinnedApiOrigin();
    const settingsPartial = pinned && requested.serverUrl !== undefined ? { ...requested, serverUrl: pinned } : requested;
    if (settingsPartial.serverUrl || settingsPartial.currentUser !== undefined || settingsPartial.authToken === null) bumpSessionEpoch();
    const before = annexSession();
    set((state) => {
      const syncSettings = { ...state.syncSettings, ...settingsPartial };
      if (settingsPartial.serverUrl && settingsPartial.serverUrl !== state.syncSettings.serverUrl && settingsPartial.authToken === undefined && settingsPartial.currentUser === undefined) { syncSettings.authToken = null; syncSettings.currentUser = null; }
      const organizationAiKeys = state.organizationAiKeys?.scope === aiKeyScope(syncSettings) ? state.organizationAiKeys : null;
      return { ...changeWorkspace(state, syncSettings), syncSettings, organizationAiKeys, sessionGeneration: sessionEpoch, isSyncing: false, activeConflict: null };
    });
    purgeAnnexesIfSessionChanged(before);
    if (settingsPartial.autoSyncEnabled && get().syncSettings.authToken) {
      get().triggerAutoSync(true);
    }
  },

  loginUser: async (email, password) => {
    const { serverUrl } = get().syncSettings;
    const epoch = bumpSessionEpoch();
    authenticationAttempt = epoch;
    set({ sessionGeneration: epoch, isSyncing: false });
    const res = await SyncService.login(serverUrl, email, password);
    if (epoch !== sessionEpoch || serverUrl !== get().syncSettings.serverUrl) return { success: false, error: 'La sesión cambió mientras se iniciaba el acceso.' };
    if (res.success && res.token && res.user) {
      await clearInvalidToken(serverUrl, res.token!);
      if (epoch !== sessionEpoch || serverUrl !== get().syncSettings.serverUrl) return { success: false, error: 'La sesión cambió mientras se iniciaba el acceso.' };
      const before = annexSession();
      set((state) => ({
        ...changeWorkspace(state, { ...state.syncSettings, authToken: res.token!, currentUser: res.user! }),
        syncSettings: {
          ...state.syncSettings,
          authToken: res.token!,
          currentUser: res.user!,
          lastSyncTimestamp: null,
        },
        reauthPrompt: closedReauthPrompt,
      }));
      purgeAnnexesIfSessionChanged(before);
      void get().loadOrganizationFeaturePolicy();
      void get().loadOrganizationAiKey();
    void get().syncOrganizationCompanyProfile();
      get().syncProjectsWithServer(false);
      if (authenticationAttempt === epoch) authenticationAttempt = null;
      return { success: true };
    }
    if (authenticationAttempt === epoch) authenticationAttempt = null;
    return { success: false, error: res.error || 'Error al iniciar sesión' };
  },

  registerUser: async (name, email, password, organizationName) => {
    const { serverUrl } = get().syncSettings;
    const epoch = bumpSessionEpoch();
    authenticationAttempt = epoch;
    set({ sessionGeneration: epoch, isSyncing: false });
    const res = await SyncService.register(serverUrl, { name, email, password, organizationName });
    if (epoch !== sessionEpoch || serverUrl !== get().syncSettings.serverUrl) return { success: false, error: 'La sesión cambió mientras se iniciaba el acceso.' };
    if (res.success && res.token && res.user) {
      const before = annexSession();
      set((state) => ({
        ...changeWorkspace(state, { ...state.syncSettings, authToken: res.token!, currentUser: res.user! }),
        syncSettings: {
          ...state.syncSettings,
          authToken: res.token!,
          currentUser: res.user!,
          lastSyncTimestamp: null,
        },
        reauthPrompt: closedReauthPrompt,
      }));
      purgeAnnexesIfSessionChanged(before);
      void get().loadOrganizationFeaturePolicy();
      void get().loadOrganizationAiKey();
    void get().syncOrganizationCompanyProfile();
      get().syncProjectsWithServer(false);
      if (authenticationAttempt === epoch) authenticationAttempt = null;
      return { success: true };
    }
    if (authenticationAttempt === epoch) authenticationAttempt = null;
    return { success: false, error: res.error || 'Error al registrar usuario' };
  },

  logoutUser: () => {
    const previousScope = annexSession().scope;
    const epoch = bumpSessionEpoch();
    set({ sessionGeneration: epoch, isSyncing: false, featurePolicyRequest: null, organizationAiKeys: null, activeConflict: null });
    if (autoSyncDebounceTimer) {
      clearTimeout(autoSyncDebounceTimer);
      autoSyncDebounceTimer = null;
    }
    set((state) => ({
      ...changeWorkspace(state, { ...state.syncSettings, authToken: null, currentUser: null }),
      syncSettings: {
        ...state.syncSettings,
        lastSyncTimestamp: null,
        authToken: null,
        currentUser: null,
      },
      reauthPrompt: closedReauthPrompt,
    }));
    // Cerrar sesión purga toda la caché de anexos de la cuenta; los anexos propios de este equipo se conservan.
    void purgeSessionAnnexCaches({ previousScope });
  },

  triggerAutoSync: (immediate = false) => {
    const { autoSyncEnabled, authToken } = get().syncSettings;
    if (!autoSyncEnabled || !authToken) return;

    if (autoSyncDebounceTimer) {
      clearTimeout(autoSyncDebounceTimer);
      autoSyncDebounceTimer = null;
    }

    if (immediate) {
      get().syncProjectsWithServer(true);
    } else {
      autoSyncDebounceTimer = setTimeout(() => {
        get().syncProjectsWithServer(true);
      }, 1500);
    }
  },

  syncProjectsWithServer: async (silent = false, options = {}) => {
    if (get().isSyncing) return { success: false, message: 'Ya hay una sincronización en curso.' };
    const session = captureSession();
    const { serverUrl, currentUser } = session;
    // Una sincronización que no puede salir dice por qué (motivo tipado), sin tocar la red.
    const access = cloudAccess(session, { outdated: isServerBlocked(SyncService.cleanUrl(serverUrl)) });
    if (!access.ok || !currentUser) {
      const reason = access.ok ? 'signed_out' as const : access.reason;
      const message = access.ok ? 'Inicia sesión para sincronizar proyectos.' : access.reason === 'client_outdated' ? clientOutdatedText(getClientOutdated()?.minVersion ?? null) : access.message;
      if (!silent) set({ syncFeedbackMessage: message });
      return { success: false, message, reason };
    }
    const scope = featureScope(serverUrl, currentUser.organizationId);
    const canWrite = isWriterRole(currentUser.role);
    const ensureCurrent = () => { if (!session.isCurrent()) throw new Error('La sesión cambió durante la sincronización.'); };
    const token = () => get().syncSettings.authToken!;
    set({ isSyncing: true, syncFeedbackMessage: silent ? null : 'Sincronizando…' });
    let conflicts = 0;
    let deletionErrors = 0;
    // A failed download is reported on its own: it never blocks uploading local work (CAS still guards every write).
    let pullError: string | null = null;
    // Pull cursor applied with the cache it describes, committed in the final set() of this cycle: every persisted
    // set() serializes the whole workspace on the UI thread, so one sync cycle writes at most once.
    let nextCursor: { scope: string; serverTimestamp: string } | null = null;
    const releaseDeletion = (command: ProjectDeletionCommand) => set((state) => ({ projectDeletionQueue: state.projectDeletionQueue.filter((item) => item.scope !== command.scope || item.id !== command.id) }));
    const recoverDeletion = (command: ProjectDeletionCommand, server?: ProjectSimulation) => {
      conflicts++;
      const local = command.project;
      set((state) => ({
        projectDeletionQueue: state.projectDeletionQueue.filter((item) => item.scope !== command.scope || item.id !== command.id),
        projects: local ? [...state.projects.filter((project) => project.id !== command.id), { ...local, syncStatus: 'conflict' as const }] : state.projects,
        activeConflict: local && server ? {
          projectId: command.id, localVersion: command.baseVersion, serverVersion: server.version ?? 1,
          localProject: local, serverProject: server, scope, lastModifiedByName: '',
          lastModifiedAt: server.updatedAt, diffs: projectDifferences(server, local),
        } : state.activeConflict,
      }));
      if (get().activeConflict) get().setActiveConflict(get().activeConflict);
    };
    try {
      const folders = await get().syncFoldersWithServer();
      ensureCurrent();
      // Clients are independent records: unknown ids are accepted by the push, so their errors never block proposals.
      const clients = await get().syncClientsWithServer();
      ensureCurrent();
      // Quotations are independent records too: their errors never block proposals either.
      const quotations = await get().syncQuotationsWithServer({ joinRunning: true }).catch((error: unknown) => ({ success: false, message: networkErrorMessage(error, 'No se pudieron sincronizar las cotizaciones.') }));
      ensureCurrent();
      // Templates and signatures: their state is shown in their own view (quotationLibrarySyncFeedback), never here.
      await get().syncQuotationLibraryWithServer().catch(() => undefined);
      ensureCurrent();
      // Folder errors must not prevent downloading independent project updates.
      // Incremental: only what changed since this scope's last applied pull; tombstones always arrive in full.
      const cursor = get().projectSyncCursor;
      const since = !options.fullPull && cursor?.scope === scope && typeof cursor.serverTimestamp === 'string' && Number.isFinite(Date.parse(cursor.serverTimestamp)) ? cursor.serverTimestamp : null;
      const pull = await SyncService.pullProjects(serverUrl, token(), since);
      ensureCurrent();
      if (!pull.success || !pull.projects) pullError = pull.error || 'No se pudieron descargar los proyectos.';
      const pulled = pull.projects ?? [];
      const deletedIds = pull.deletedIds ?? [];
      /** Server copy of one document: absent from a full pull means absent; a partial pull falls back to a targeted read. `null` = unknown. */
      const serverCopy = async (id: string): Promise<{ project?: ProjectSimulation } | null> => {
        const found = pulled.find((project) => project.id === id);
        if (found || !since) return { project: found };
        const read = await SyncService.getProject(serverUrl, token(), id);
        ensureCurrent();
        return read.success ? { project: read.project } : read.notFound ? { project: undefined } : null;
      };
      if (!pullError) set((state) => {
        const projects = reconcilePulledProjects(state.projects, pulled, deletedIds, new Set(state.projectDeletionQueue.filter((item) => item.scope === scope).map((item) => item.id)), serverUrl, currentUser.organizationId);
        let projectConflicts = Object.fromEntries(Object.entries(state.projectConflicts).filter(([, conflict]) => conflict.scope !== scope || projects.some(project => project.id === conflict.projectId && project.syncStatus === 'conflict')));
        for (const project of projects) {
          if (project.syncStatus === 'conflict' && ownsProject(project, serverUrl, currentUser.organizationId) && deletedIds.includes(project.id)) {
            projectConflicts[scope + '|' + project.id] = { scope, reason: 'deleted', projectId: project.id, localVersion: project.baseVersion ?? 0, serverVersion: 0, localProject: project, serverProject: { ...project, isDeleted: true }, lastModifiedByName: '', lastModifiedAt: '', diffs: [] };
          }
        }
        projectConflicts = reuseRecord(state.projectConflicts, projectConflicts);
        const activeConflict = state.activeConflict?.scope === scope ? projectConflicts[scope + '|' + state.activeConflict.projectId] ?? null : state.activeConflict;
        return { projects, projectConflicts, activeConflict };
      });
      // The cursor advances with the cache it describes; later steps read missing documents directly. An empty
      // incremental pull leaves the cache unchanged, so the previous cursor stays valid and keeps its identity.
      if (!pullError && typeof pull.serverTimestamp === 'string' && Number.isFinite(Date.parse(pull.serverTimestamp)) && (!since || pulled.length > 0)) nextCursor = { scope, serverTimestamp: pull.serverTimestamp };
      // Confirm trash through CAS before physical deletion, including documents created offline.
      // A failed command remains durable without preventing unrelated documents from syncing.
      // Without a pull there are no tombstones to compare against: deletions wait for the next sync.
      if (canWrite && !pullError) for (const captured of get().projectDeletionQueue.filter((item) => item.scope === scope)) {
        let command = captured;
        if (deletedIds.includes(command.id)) { releaseDeletion(command); continue; }
        let server = pulled.find((project) => project.id === command.id);
        // A document missing from a partial pull may still have changed before this cursor (e.g. a teammate restored it
        // while this command waited): read its real server copy so CAS recovery and the ACK stages see it.
        if (!server && (since || command.project?.pendingCanonicalAck || !command.project)) {
          const read = await serverCopy(command.id);
          if (!read) { deletionErrors++; continue; }
          server = read.project;
        }
        if (command.project?.pendingCanonicalAck) {
          if (!server || !Number.isSafeInteger(server.version) || server.version! < command.project.pendingCanonicalAck.version) { deletionErrors++; continue; }
          command = { ...command, stage: server.isDeleted ? 'delete' : 'trash', project: { ...command.project, pendingCanonicalAck: undefined } };
          set(state => ({ projectDeletionQueue: state.projectDeletionQueue.map(item => item.scope === scope && item.id === command.id ? command : item) }));
        }
        if (!command.project) {
          if (!server) { deletionErrors++; continue; }
          command = { ...command, project: { ...server, isDeleted: true, baseVersion: command.baseVersion, syncStatus: 'pending' }, stage: server.isDeleted ? 'delete' : 'trash' };
          set((state) => ({ projectDeletionQueue: state.projectDeletionQueue.map((item) => item === captured ? command : item) }));
        }
        if (server && server.version !== command.baseVersion) { recoverDeletion(command, server); continue; }
        if (command.stage !== 'delete') {
          const sentDeletion = { ...command.project!, baseVersion: command.baseVersion, isDeleted: true, syncStatus: 'pending' as const };
          const pushed = await SyncService.pushProjects(serverUrl, token(), [sentDeletion]);
          ensureCurrent();
          const outcome = pushed.results?.find((result) => (result.originalId || result.id) === command.id);
          if (!pushed.success || !outcome) { deletionErrors++; continue; }
          if (outcome.status === 'conflict') {
            if (outcome.reason === 'deleted') releaseDeletion(command);
            else recoverDeletion(command, outcome.serverProject);
            continue;
          }
          set((state) => ({ projectDeletionQueue: acknowledgeQueuedProjectDeletions(state.projectDeletionQueue, [outcome], scope, [sentDeletion]) }));
          const acknowledged = get().projectDeletionQueue.find((item) => item.scope === scope && item.id === outcome.id);
          if (!acknowledged) continue;
          command = acknowledged;
          if (command.project?.pendingCanonicalAck) { deletionErrors++; continue; }
        }
        const success = await SyncService.deleteProject(serverUrl, token(), command.id, true, command.baseVersion);
        ensureCurrent();
        if (success) { releaseDeletion(command); continue; }
        // DELETE may race a teammate or lose its response; re-read before deciding. Changes since this sync's
        // cursor include our own trash push, so an unchanged document is absent exactly as before (still pending).
        const latest = await SyncService.pullProjects(serverUrl, token(), pull.serverTimestamp ?? null);
        ensureCurrent();
        if (latest.success && latest.deletedIds?.includes(command.id)) { releaseDeletion(command); continue; }
        let changed = latest.projects?.find((project) => project.id === command.id);
        if (!changed && latest.success && pull.serverTimestamp) {
          const read = await SyncService.getProject(serverUrl, token(), command.id);
          ensureCurrent();
          changed = read.project;
        }
        if (changed && (changed.version !== command.baseVersion || !changed.isDeleted)) recoverDeletion(command, changed);
        else deletionErrors++;
      }
      const sent = canWrite ? get().projects.filter((project) => project.syncStatus === 'pending' && !project.pendingCanonicalAck && ownsProject(project, serverUrl, currentUser.organizationId) && (!project.folderId || (!get().folderChanges[project.folderId] && !get().folderDeletionQueue.some(c => c.id === project.folderId)))) : [];
      if (sent.length) {
        const push = await SyncService.pushProjects(serverUrl, token(), sent);
        ensureCurrent();
        if (!push.success || !push.results) throw new Error(push.error || 'No se pudo confirmar el envío de proyectos.');
        set((state) => {
          const reconciled = acknowledgeProjectPush(state.projects, sent, push.results!, serverUrl, currentUser.organizationId);
          conflicts += reconciled.conflicts.length;
          const projectConflicts = { ...state.projectConflicts };
          let activeConflict = state.activeConflict;
          for (const conflict of reconciled.conflicts) {
            if (!conflict.result.serverProject && conflict.result.reason !== 'deleted') continue;
            const serverProject = conflict.result.serverProject || { ...conflict.local, isDeleted: true };
            const info: ProjectConflictInfo = {
              scope, reason: conflict.result.reason, projectId: conflict.local.id, localVersion: conflict.result.localVersion ?? conflict.local.baseVersion ?? 0, serverVersion: conflict.result.serverVersion,
              localProject: conflict.local, serverProject,
              lastModifiedByName: ['Otro consultor', 'Otro miembro'].includes(conflict.result.lastModifiedByName || '') ? '' : conflict.result.lastModifiedByName || '',
              lastModifiedAt: conflict.result.lastModifiedAt || '', diffs: conflict.result.reason === 'deleted' ? [] : projectDifferences(serverProject, conflict.local),
            };
            projectConflicts[scope + '|' + info.projectId] = info;
            if (!activeConflict) activeConflict = info;
          }
          const snapshotsByProject = { ...state.snapshotsByProject };
          let undoHistory = state.undoHistory;
          for (const [oldId, newId] of Object.entries(reconciled.idChanges)) {
            if (oldId !== newId) delete projectConflicts[scope + '|' + oldId];
            // El fork del servidor cambia el id: el diario de deshacer viaja con la propuesta.
            undoHistory = renameJournal(undoHistory, oldId, newId);
            if (oldId !== newId && snapshotsByProject[oldId]) {
              snapshotsByProject[newId] = snapshotsByProject[oldId].map((snapshot) => ({ ...snapshot, projectId: newId, data: { ...snapshot.data, id: newId } }));
              delete snapshotsByProject[oldId];
            }
          }
          return { projects: reconciled.projects, projectDeletionQueue: acknowledgeQueuedProjectDeletions(state.projectDeletionQueue, push.results!, scope, sent), activeProjectId: reconciled.idChanges[state.activeProjectId] || state.activeProjectId, activeConflict, projectConflicts, snapshotsByProject, undoHistory };
        });
        if (push.results.length !== sent.length) throw new Error('El servidor no confirmó todos los documentos enviados.');
      }
      await get().syncOrganizationCompanyProfile();
      ensureCurrent();
      const equipment = await get().syncEquipmentWithServer();
      ensureCurrent();
      // Price records (ADR 0006) are independent of every other step: their result never fails the sync, the queue
      // stays until acknowledged and an API without the feature (404) is silently skipped.
      await get().syncPriceObservations().catch(() => undefined);
      ensureCurrent();
      if (!equipment.success) throw new Error(`Proyectos procesados; catálogo pendiente: ${equipment.message}`);
      const pendingConfirmations = get().projects.filter(project => project.pendingCanonicalAck && ownsProject(project, serverUrl, currentUser.organizationId)).length;
      const unresolvedConflicts = get().projects.filter(project => project.syncStatus === 'conflict' && ownsProject(project, serverUrl, currentUser.organizationId)).length;
      conflicts = Math.max(conflicts, unresolvedConflicts);
      const message = pullError ? `No se pudieron descargar los proyectos: ${pullError}${sent.length ? ' Los cambios locales se enviaron igualmente.' : ''}` : !folders.success ? `Proyectos descargados; carpetas pendientes: ${folders.message}` : pendingConfirmations ? `${pendingConfirmations} documento(s) guardados en la nube, pendientes de verificar. Vuelve a sincronizar.` : deletionErrors ? `${deletionErrors} eliminación(es) pendientes de confirmar; otros proyectos procesados.` : conflicts ? `${conflicts} proyecto(s) requieren resolver conflictos.` : !clients.success ? `Proyectos sincronizados; clientes pendientes: ${clients.message}` : !quotations.success ? `Proyectos sincronizados; cotizaciones pendientes: ${quotations.message}` : 'Sincronización completada.';
      set((state) => {
        const lastSyncTimestamp = deletionErrors || pullError ? state.syncSettings.lastSyncTimestamp : nextCursor?.serverTimestamp ?? state.syncSettings.lastSyncTimestamp;
        return {
          isSyncing: false,
          syncFeedbackMessage: silent && !pullError ? null : message,
          ...(nextCursor ? { projectSyncCursor: nextCursor } : {}),
          ...(lastSyncTimestamp !== state.syncSettings.lastSyncTimestamp ? { syncSettings: { ...state.syncSettings, lastSyncTimestamp } } : {}),
        };
      });
      // A failing download must not spin: the regular heartbeat retries it.
      // Manual annexes (bytes + immutable link) go up after the proposals are confirmed, in the background and capped per
      // pass: never blocks this cycle nor downloads anything.
      if (!pullError) void requestManualAnnexSync(get);
      if (!pullError && folders.success && (get().projects.some((project) => project.syncStatus === 'pending' && !project.pendingCanonicalAck && ownsProject(project, serverUrl, currentUser.organizationId)) || (!deletionErrors && get().projectDeletionQueue.some((command) => command.scope === scope)))) get().triggerAutoSync();
      return { success: !pullError && folders.success && conflicts === 0 && deletionErrors === 0 && pendingConfirmations === 0, message };
    } catch (error) {
      const failure = networkErrorMessage(error, 'No se pudo sincronizar.');
      const message = pullError && !failure.includes(pullError) ? `${failure} No se pudieron descargar los proyectos: ${pullError}` : failure;
      // A pull already applied keeps its cursor: a step failing on every cycle must not grow each incremental pull.
      if (session.isCurrent()) set({ isSyncing: false, syncFeedbackMessage: message, ...(nextCursor ? { projectSyncCursor: nextCursor } : {}) });
      return { success: false, message };
    }
  },

  validateSession: async () => {
    const session = captureSession();
    const { serverUrl, authToken } = session;
    if (!authToken) {
      return { valid: false, error: 'No hay token de sesión configurado' };
    }

    const result = await SyncService.getSessionIdentity(serverUrl, authToken);
    if (!session.isCurrent()) return { valid: false, error: 'La sesión cambió durante la verificación.' };
    if (result.success && result.user) {
      const freshUser = result.user;
      set((state) => ({
        ...changeWorkspace(state, { ...state.syncSettings, currentUser: freshUser }),
        syncSettings: { ...state.syncSettings, currentUser: freshUser },
      }));
      return { valid: true, user: freshUser };
    }
    if (result.failure !== 'rejected') return { valid: false, error: result.error };

    if (session.isCurrent()) {
      const epoch = bumpSessionEpoch();
      set((state) => ({
        syncSettings: { ...state.syncSettings, authToken: null },
        sessionGeneration: epoch,
        isSyncing: false,
        activeConflict: null,
        featurePolicyRequest: null,
        syncFeedbackMessage: 'Tu sesión expiró por seguridad. Inicia sesión nuevamente; tu trabajo local se conserva.',
      }));
      get().ensureReauthPrompt();
    }
    return { valid: false, error: result.error || 'La sesión ha expirado en el servidor' };
  },
};
};
