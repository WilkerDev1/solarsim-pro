import { authorizeProposal, can } from '../../../shared/permissions';
import { withoutLock } from '../../features/proposals/proposalLock';
import { conflictChoiceIds } from '../sync/conflictChoices';
import { commercialCopy } from '../../../shared/proposalCommercial';
import { generateDuplicateProjectIdentifiers } from '../initialData';
import { ownsProject } from '../sync/projectReconciliation';
import { sessionFence } from '../sync/sessionFence';
import { projectDifferences } from '../sync/projectDifferences';
import { SyncService } from '../../services/syncService';
import { serverBase } from '../../services/clientVersionGate';
import { featureScope } from '../../../shared/applicationFeatures';
import { restoreProjectContent } from '../sync/projectMutation';
import { SimulationSlice, VersionHistorySlice } from '../types';
import { DEFAULT_EDIT_COALESCE_KEY, EMPTY_UNDO_HISTORY, activateJournal, dropJournal, recordUndo, redoStep, undoAvailability, undoStep, type UndoHistory, type UndoSnapshot } from '../undo/projectUndoJournal';
import { ProjectSimulation } from '../../types';
import { historyContentEqual } from '../../../shared/projectHistory';

/** Solo vuelven las rutas del paso, también las que valían `undefined` (la instantánea JSON no tiene esa clave); el resto queda como está. */
const asRestoreSource = (project: ProjectSimulation, snapshot: UndoSnapshot, paths: string[]): ProjectSimulation =>
  ({ ...project, ...Object.fromEntries(paths.map((path) => [path, (snapshot as Record<string, unknown>)[path]])) });

export const createVersionHistorySlice: SimulationSlice<VersionHistorySlice> = (set, get) => {
  const projectById = (id: string) => get().projects.find((p) => p.id === id);

  /** Deshacer o rehacer en el diario de la propuesta activa; restaura como `restore` (sin reglas de edición), igual que antes. */
  const move = (direction: 'undo' | 'redo') => {
    const { activeProjectId, projects } = get();
    const current = projects.find((p) => p.id === activeProjectId);
    // La papelera es de solo lectura también para el historial, y deshacer en una bloqueada sería cambiar su contenido.
    if (!current || current.isDeleted || !authorizeProposal(get().syncSettings.currentUser, 'edit', { lock: current.lock }).ok) return;
    let history = get().undoHistory;
    // La activa cambió sin pasar por activateUndoJournal (p. ej. un setState directo): se activa SU diario, nunca el de otra.
    if (history.activeId !== activeProjectId) history = activateJournal(history, current);
    const result = direction === 'undo' ? undoStep(history, activeProjectId, current) : redoStep(history, activeProjectId, current);
    if (!result) return commit(history);
    set((state) => ({
      undoHistory: result.history,
      ...undoAvailability(result.history, activeProjectId),
      projects: state.projects.map((p) => (p.id === activeProjectId ? restoreProjectContent(p, asRestoreSource(p, result.snapshot, result.entry.paths.map((change) => change.path)), get().syncSettings) : p)),
    }));
    get().triggerAutoSync();
  };

  /** Guarda un diario nuevo y sus indicadores; sin cambios no escribe (ni notifica a los suscriptores). */
  const commit = (undoHistory: UndoHistory) => {
    if (undoHistory !== get().undoHistory) set({ undoHistory, ...undoAvailability(undoHistory, get().activeProjectId) });
  };

  return {
  undoHistory: EMPTY_UNDO_HISTORY,
  canUndo: false,
  canRedo: false,
  activeConflict: null,
  projectConflicts: {},

  recordUndoState: (project, options) => {
    const state = get();
    if (!project?.id || project.id !== state.activeProjectId) return;
    commit(recordUndo(state.undoHistory, project, { source: 'user', coalesceKey: DEFAULT_EDIT_COALESCE_KEY, ...options, now: Date.now() }));
  },

  activateUndoJournal: (project) => {
    const state = get();
    if (!project?.id || project.id !== state.activeProjectId) return;
    commit(activateJournal(state.undoHistory, project));
  },

  forgetUndoJournal: (projectId) => commit(dropJournal(get().undoHistory, projectId)),

  undo: () => move('undo'),
  redo: () => move('redo'),

  restoreProjectFromHistory: async (projectId, entryId) => {
    const sameSession = sessionFence(get);
    const { serverUrl, authToken, currentUser } = get().syncSettings;
    const local = projectById(projectId);
    if (!authToken || !currentUser || !local || !ownsProject(local, serverUrl, currentUser.organizationId)) return { success: false, error: 'Inicia sesión en la organización de esta propuesta.' };
    if (!can(currentUser, 'proposals', 'edit')) return { success: false, error: 'Tu rol solo permite consultar el historial.' };
    if (local.isDeleted) return { success: false, error: 'La propuesta está en la papelera: restáurala antes de volver a un punto anterior.' };
    // Bloqueada: solo un ADMIN la devuelve a un punto anterior (la API respondería 409 `proposal_locked`).
    const decision = authorizeProposal(currentUser, 'restoreHistory', { lock: local.lock });
    if (!decision.ok) return { success: false, error: decision.message };
    // Lo que aún no subió este equipo no está en el historial: restaurar encima lo perdería sin avisar.
    if (local.syncStatus !== 'synced') return { success: false, error: 'Hay cambios de este equipo sin subir. Espera a que se sincronicen y vuelve a intentarlo.' };
    const baseVersion = local.baseVersion ?? local.version ?? 1;
    const result = await SyncService.restoreProjectHistory(serverUrl, authToken, projectId, entryId, baseVersion);
    if (!sameSession()) return { success: false, error: 'La sesión cambió. Vuelve a intentarlo.' };
    if (!result.success) {
      // Otra persona cambió la propuesta: se descarga la versión actual antes de volver a intentarlo.
      if (result.conflict) void get().syncProjectsWithServer(true);
      return { success: false, error: result.conflict ? 'La propuesta cambió en la nube. Se descargó la versión actual: revisa el historial y vuelve a intentarlo.' : result.error };
    }
    const latest = projectById(projectId);
    // Una edición local llegó mientras tanto: la sincronización la compara con la versión restaurada (conflicto visible).
    if (!latest || latest.syncStatus !== 'synced' || (latest.baseVersion ?? latest.version) !== baseVersion) {
      void get().syncProjectsWithServer(true);
      return { success: true };
    }
    const server = result.project;
    set((state) => ({ projects: state.projects.map((p) => (p.id === projectId ? { ...server, organizationId: currentUser.organizationId, syncServerUrl: serverBase(serverUrl), baseVersion: server.version, syncStatus: 'synced' } : p)) }));
    // El contenido saltó a otro punto: el diario de deshacer empieza de nuevo desde ahí.
    get().forgetUndoJournal(projectId);
    const restored = projectById(projectId);
    if (restored && get().activeProjectId === projectId) get().activateUndoJournal(restored);
    return { success: true };
  },

  setProposalLock: async (projectId, locked) => {
    const sameSession = sessionFence(get);
    const { serverUrl, authToken, currentUser } = get().syncSettings;
    const local = projectById(projectId);
    if (!authToken || !currentUser || !local || !ownsProject(local, serverUrl, currentUser.organizationId)) return { success: false, error: 'Inicia sesión en la organización de esta propuesta.' };
    const decision = authorizeProposal(currentUser, 'lock', { isDeleted: !!local.isDeleted });
    if (!decision.ok) return { success: false, error: decision.message };
    if ((local.baseVersion ?? 0) < 1) return { success: false, error: 'La propuesta aún no está en la nube: sincronízala antes de bloquearla.' };
    // Lo que este equipo no ha subido iría sobre una versión que el bloqueo deja atrás: primero se sincroniza.
    if (local.syncStatus !== 'synced') {
      await get().syncProjectsWithServer(true);
      if (!sameSession()) return { success: false, error: 'La sesión cambió. Vuelve a intentarlo.' };
      if (projectById(projectId)?.syncStatus !== 'synced') return { success: false, error: 'Hay cambios de este equipo sin subir. Espera a que se sincronicen y vuelve a intentarlo.' };
    }
    /** La copia de la nube pasa a ser la local, si la local no cambió mientras tanto (si cambió, la sincronización la compara). */
    const install = (server: ProjectSimulation, from: number) => {
      const latest = projectById(projectId);
      if (!latest || latest.syncStatus !== 'synced' || (latest.baseVersion ?? latest.version) !== from) { void get().syncProjectsWithServer(true); return; }
      set((state) => ({ projects: state.projects.map((p) => (p.id === projectId ? { ...server, organizationId: currentUser.organizationId, syncServerUrl: serverBase(serverUrl), baseVersion: server.version, syncStatus: 'synced' } : p)) }));
    };
    for (let attempt = 0; ; attempt++) {
      const current = projectById(projectId);
      if (!current) return { success: false, error: 'La propuesta ya no está disponible.' };
      const baseVersion = current.baseVersion ?? current.version ?? 1;
      const result = await SyncService.setProjectLock(serverUrl, authToken, projectId, locked, baseVersion);
      if (!sameSession()) return { success: false, error: 'La sesión cambió. Vuelve a intentarlo.' };
      if (result.success) { install(result.project, baseVersion); return { success: true }; }
      if (result.conflict && attempt === 0) {
        // Otra persona cambió la propuesta: se recarga su versión actual y se reintenta una vez.
        const fresh = await SyncService.getProject(serverUrl, authToken, projectId);
        if (!sameSession()) return { success: false, error: 'La sesión cambió. Vuelve a intentarlo.' };
        if (fresh.success && fresh.project) {
          install(fresh.project, baseVersion);
          if (projectById(projectId)?.baseVersion === fresh.project.version) continue;
        }
        return { success: false, error: 'La propuesta cambió en la nube. Se descargó la versión actual: vuelve a intentarlo.' };
      }
      // En la papelera, o la nube aún cambia: se descarga lo actual para que la vista lo muestre.
      if (result.conflict || result.code === 'proposal_trashed') void get().syncProjectsWithServer(true);
      return { success: false, error: result.conflict ? 'La propuesta sigue cambiando en la nube. Vuelve a intentarlo en un momento.' : result.error };
    }
  },

  setActiveConflict: (conflict) => {
    if (!conflict) { set({ activeConflict: null }); return; }
    const { serverUrl, currentUser } = get().syncSettings;
    if (!currentUser || !ownsProject(conflict.localProject, serverUrl, currentUser.organizationId)) return;
    const scope = featureScope(serverUrl, currentUser.organizationId);
    const scoped = { ...conflict, scope };
    set(state => ({ activeConflict: scoped, projectConflicts: { ...state.projectConflicts, [scope + '|' + conflict.projectId]: scoped } }));
  },

  openProjectConflict: async (projectId) => {
    const sameSession = sessionFence(get);
    const { serverUrl, authToken, currentUser } = get().syncSettings;
    const local = projectById(projectId);
    if (!authToken || !currentUser || !local || !ownsProject(local, serverUrl, currentUser.organizationId)) return { success: false, error: 'Inicia sesión en la organización de esta propuesta.' };
    const scope = featureScope(serverUrl, currentUser.organizationId);
    // One targeted read, not the organization's full pull (it can weigh megabytes on a slow link).
    const result = await SyncService.getProject(serverUrl, authToken, projectId);
    const fresh = get();
    if (!sameSession()) return { success: false, error: 'La sesión cambió. Vuelve a abrir el conflicto.' };
    const latest = fresh.projects.find(project => project.id === projectId);
    if (!latest || latest.syncStatus !== 'conflict' || !ownsProject(latest, serverUrl, currentUser.organizationId)) return { success: false, error: 'El estado de la propuesta cambió. Actualiza la lista.' };
    const previous = fresh.projectConflicts[scope + '|' + projectId];
    if (!result.success && !result.notFound) return { success: false, error: result.error || 'No se pudo consultar la nube. Tu copia local se conserva.' };
    const server = result.project;
    // "Not found" means purged only for a document the server had confirmed; a creation rejected by the push
    // (invalid folder, client, link…) never existed there.
    const deleted = !server && ((latest.baseVersion ?? 0) > 0 || previous?.reason === 'deleted');
    if (!server && !deleted) return { success: false, error: 'La propuesta ya no está disponible en la nube. Tu copia local se conserva.' };
    get().setActiveConflict({ projectId, scope, reason: deleted ? 'deleted' : undefined, localVersion: latest.baseVersion ?? 0, serverVersion: server?.version ?? 0, localProject: latest, serverProject: server || { ...latest, isDeleted: true },
      lastModifiedByName: !deleted && previous?.serverVersion === server?.version ? previous.lastModifiedByName : '', lastModifiedAt: server?.updatedAt || '', diffs: deleted ? [] : projectDifferences(server!, latest) });
    return { success: true };
  },

  resolveConflict: (resolution, options = {}) => {
    const { activeConflict: opened, projectConflicts, projects, syncSettings } = get();
    const activeConflict = opened ? projectConflicts[(opened.scope || '') + '|' + opened.projectId] : null;
    if (!activeConflict || !syncSettings.currentUser || !syncSettings.authToken) return;
    const { projectId, serverProject } = activeConflict;
    const localProject = projects.find(project => project.id === projectId);
    const scope = featureScope(syncSettings.serverUrl, syncSettings.currentUser.organizationId);
    if (!localProject || !ownsProject(localProject, syncSettings.serverUrl, syncSettings.currentUser.organizationId) || activeConflict.scope !== scope) return;
    // Solo las opciones que el diálogo ofrece: una bloqueada nunca se sobrescribe; sin Editar, solo la de la nube.
    if (!conflictChoiceIds(activeConflict.reason, !can(syncSettings.currentUser, 'proposals', 'edit')).includes(resolution)) return;
    // The server keeps every confirmed version in the proposal's history (migration 018), but local changes that never
    // reached it are not there: choosing the cloud version keeps them as a linked copy unless the user declines it. A
    // reader cannot upload a copy (the modal tells them their changes are discarded).
    const keepCopy = resolution === 'fork' || (resolution === 'accept_server' && activeConflict.reason !== 'deleted' && options.keepLocalCopy !== false
      && can(syncSettings.currentUser, 'proposals', 'edit') && !localProject.isDeleted && !historyContentEqual(localProject, serverProject));
    const canonical: ProjectSimulation = { ...serverProject, organizationId: localProject.organizationId, syncServerUrl: localProject.syncServerUrl, baseVersion: activeConflict.serverVersion, version: activeConflict.serverVersion, syncStatus: 'synced' };
    let next = canonical;
    let copy: ProjectSimulation | undefined;
    if (resolution === 'keep_local') next = { ...localProject, version: activeConflict.serverVersion, baseVersion: activeConflict.serverVersion, syncStatus: 'pending' };
    const identifiers = generateDuplicateProjectIdentifiers(localProject, projects);
    const now = new Date().toISOString();
    // La copia es otra propuesta: sin el bloqueo de la original (ADR 0016).
    if (keepCopy) copy = { ...withoutLock(localProject), commercial: commercialCopy(localProject, syncSettings.currentUser), proposalLink: activeConflict.reason === 'deleted' ? undefined : { parentId: localProject.id }, id: crypto.randomUUID(), client: { ...localProject.client, name: localProject.client.name + ' (copia)', projectId: identifiers.projectId, quoteNumber: identifiers.quoteNumber }, createdAt: now, updatedAt: now, authorId: syncSettings.currentUser.id, authorName: syncSettings.currentUser.name, authorEmail: syncSettings.currentUser.email, lastModifiedBy: syncSettings.currentUser.name, lastModifiedAt: now, version: 1, baseVersion: 0, pendingCanonicalAck: undefined, syncStatus: 'pending', isDeleted: false, deletedAt: undefined, deletedBy: undefined };
    set(state => {
      const projectConflicts = { ...state.projectConflicts };
      delete projectConflicts[scope + '|' + projectId];
      return { projects: [...(activeConflict.reason === 'deleted' ? state.projects.filter(project => project.id !== projectId) : state.projects.map(project => project.id === projectId ? next : project)), ...(copy ? [copy] : [])], projectConflicts, activeConflict: null };
    });
    get().triggerAutoSync();
  },
};
};