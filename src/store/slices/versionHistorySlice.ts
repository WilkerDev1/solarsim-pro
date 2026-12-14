import { isWriterRole } from '../../../shared/permissions';
import { commercialCopy } from '../../../shared/proposalCommercial';
import { generateDuplicateProjectIdentifiers } from '../initialData';
import { ownsProject } from '../sync/projectReconciliation';
import { sessionFence } from '../sync/sessionFence';
import { projectDifferences } from '../sync/projectDifferences';
import { SyncService } from '../../services/syncService';
import { calculateProjectFinancialSummary } from '../../engine/financeEngine';
import { effectiveFeatureSettings } from '../../features/application/featurePolicy';
import { energyCalculationMode, featureScope } from '../../../shared/applicationFeatures';
import { restoreProjectContent } from '../sync/projectMutation';
import { equipmentTotals, readEquipment } from '../../../shared/equipment';
import { SimulationSlice, VersionHistorySlice } from '../types';
import { DEFAULT_EDIT_COALESCE_KEY, EMPTY_UNDO_HISTORY, activateJournal, dropJournal, recordUndo, redoStep, undoAvailability, undoStep, type UndoHistory, type UndoSnapshot } from '../undo/projectUndoJournal';
import { ProjectSimulation, ProjectSnapshot, DiffFieldChange } from '../../types';

/** Solo vuelven las rutas del paso, también las que valían `undefined` (la instantánea JSON no tiene esa clave); el resto queda como está. */
const asRestoreSource = (project: ProjectSimulation, snapshot: UndoSnapshot, paths: string[]): ProjectSimulation =>
  ({ ...project, ...Object.fromEntries(paths.map((path) => [path, (snapshot as Record<string, unknown>)[path]])) });

export const createVersionHistorySlice: SimulationSlice<VersionHistorySlice> = (set, get) => {
  const projectById = (id: string) => get().projects.find((p) => p.id === id);
  const author = () => {
    const { syncSettings: { currentUser }, localUserProfile } = get();
    return { name: currentUser?.name || localUserProfile.name || 'Consultor Local', email: currentUser?.email || localUserProfile.email || '' };
  };
  const snapshotsOf = (projectId: string) => get().snapshotsByProject[projectId] || [];
  const setSnapshots = (projectId: string, snapshots: ProjectSnapshot[]) => set((state) => ({ snapshotsByProject: { ...state.snapshotsByProject, [projectId]: snapshots } }));

  /** Deshacer o rehacer en el diario de la propuesta activa; restaura como `restore` (sin reglas de edición), igual que antes. */
  const move = (direction: 'undo' | 'redo') => {
    const { activeProjectId, projects } = get();
    const current = projects.find((p) => p.id === activeProjectId);
    // La papelera es de solo lectura también para el historial.
    if (!current || current.isDeleted) return;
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
  snapshotsByProject: {},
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

  createSnapshot: (projectId, label, notes = '', type = 'manual') => {
    const project = projectById(projectId);
    if (!project) throw new Error(`Proyecto ${projectId} no encontrado`);
    const existing = snapshotsOf(projectId), versionNumber = existing.length + 1, { name: authorName, email: authorEmail } = author();
    const summary = calculateProjectFinancialSummary(project, energyCalculationMode(effectiveFeatureSettings(get())));
    const snapshot: ProjectSnapshot = {
      id: `snap-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
      projectId, versionNumber, label: label.trim() || `Versión ${versionNumber}`, notes: notes.trim(), type, authorName, authorEmail,
      createdAt: new Date().toISOString(),
      systemCapacityKWp: summary.systemCapacityKWp,
      netInvestmentUSD: summary.netInvestmentUSD,
      panelCount: equipmentTotals(readEquipment(project.specs)).panelCount,
      data: JSON.parse(JSON.stringify(project)),
    };
    setSnapshots(projectId, [snapshot, ...existing]);

    // Add team notification if connected
    get().addNotification({
      projectId, projectCode: project.client.projectId, clientName: project.client.name, authorName, action: 'SNAPSHOT',
      title: `Nuevo punto de guardado: v${versionNumber}`,
      message: `${authorName} guardó el hito "${snapshot.label}" en ${project.client.name}`,
    });
    return snapshot;
  },

  restoreSnapshot: (projectId, snapshotId) => {
    const target = snapshotsOf(projectId).find((s) => s.id === snapshotId);
    if (!target) return false;
    // Create an auto-checkpoint of current state before restoring
    try {
      get().createSnapshot(projectId, `Auto-checkpoint antes de restaurar a v${target.versionNumber}`, `Creado automáticamente antes de revertir cambios.`, 'auto');
    } catch {}
    const content: ProjectSimulation = JSON.parse(JSON.stringify(target.data));
    set((state) => ({ projects: state.projects.map((p) => (p.id === projectId ? restoreProjectContent(p, content, get().syncSettings) : p)) }));
    get().triggerAutoSync();
    return true;
  },

  getProjectSnapshots: snapshotsOf,

  deleteSnapshot: (projectId, snapshotId) => setSnapshots(projectId, snapshotsOf(projectId).filter((s) => s.id !== snapshotId)),

  compareSnapshots: (oldSnap, newSnap) => {
    const describe = ({ data }: ProjectSnapshot) => {
      // Los equipos se comparan por sus grupos (módulo shared/equipment), no por campos sueltos.
      const equipment = readEquipment(data.specs), totals = equipmentTotals(equipment);
      const powers = equipment.panels.map((p) => `${p.powerW}W`).join(' + ') || 'Sin módulos';
      return { data, totals, powers, battery: data.specs.hasBattery ? `${totals.batteryNominalKWh} kWh` : 'Sin Baterías' };
    };
    type Described = ReturnType<typeof describe>;
    const a = describe(oldSnap), b = describe(newSnap);
    const diff = (changed: boolean, field: string, section: DiffFieldChange['section'], value: (side: Described) => string | number, format: (side: Described) => string = (side) => String(value(side))): DiffFieldChange[] =>
      (changed ? [{ field, section, oldValue: value(a), newValue: value(b), formattedOld: format(a), formattedNew: format(b) }] : []);
    const differs = (value: (side: Described) => unknown) => value(a) !== value(b);
    return [
      ...diff(differs((s) => s.data.client.name), 'Cliente', 'Cliente', (s) => s.data.client.name),
      ...diff(differs((s) => s.totals.panelCount), 'Cantidad de Paneles', 'Equipos', (s) => s.totals.panelCount, (s) => `${s.totals.panelCount} módulos`),
      ...diff(differs((s) => s.powers) || differs((s) => s.totals.capacityKWp), 'Potencia de Panel', 'Equipos', (s) => s.totals.capacityKWp, (s) => `${s.powers} · ${s.totals.capacityKWp} kWp`),
      ...diff(differs((s) => s.totals.inverterKW), 'Inversor AC', 'Equipos', (s) => s.totals.inverterKW, (s) => `${s.totals.inverterKW} kW`),
      ...diff(differs((s) => !!s.data.specs.hasBattery) || differs((s) => s.totals.batteryNominalKWh), 'Baterías BESS', 'Equipos', (s) => s.battery),
      ...diff(differs((s) => s.data.rates.distributor), 'Distribuidora', 'Tarifas', (s) => s.data.rates.distributor),
    ];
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

  resolveConflict: (resolution) => {
    const { activeConflict: opened, projectConflicts, projects, syncSettings } = get();
    const activeConflict = opened ? projectConflicts[(opened.scope || '') + '|' + opened.projectId] : null;
    if (!activeConflict || !syncSettings.currentUser || !syncSettings.authToken) return;
    const { projectId, serverProject } = activeConflict;
    const localProject = projects.find(project => project.id === projectId);
    const scope = featureScope(syncSettings.serverUrl, syncSettings.currentUser.organizationId);
    if (!localProject || !ownsProject(localProject, syncSettings.serverUrl, syncSettings.currentUser.organizationId) || activeConflict.scope !== scope) return;
    if (!isWriterRole(syncSettings.currentUser.role) && resolution !== 'accept_server') return;
    if (activeConflict.reason === 'deleted' && resolution !== 'fork') return;
    // A local checkpoint keeps discarded content recoverable in the version history.
    get().createSnapshot(projectId, 'Antes de resolver conflicto', undefined, 'manual');
    const canonical: ProjectSimulation = { ...serverProject, organizationId: localProject.organizationId, syncServerUrl: localProject.syncServerUrl, baseVersion: activeConflict.serverVersion, version: activeConflict.serverVersion, syncStatus: 'synced' };
    let next = canonical;
    let copy: ProjectSimulation | undefined;
    if (resolution === 'keep_local') next = { ...localProject, version: activeConflict.serverVersion, baseVersion: activeConflict.serverVersion, syncStatus: 'pending' };
    const identifiers = generateDuplicateProjectIdentifiers(localProject, projects);
    const now = new Date().toISOString();
    if (resolution === 'fork') copy = { ...localProject, commercial: commercialCopy(localProject, syncSettings.currentUser), proposalLink: activeConflict.reason === 'deleted' ? undefined : { parentId: localProject.id }, id: crypto.randomUUID(), client: { ...localProject.client, name: localProject.client.name + ' (copia)', projectId: identifiers.projectId, quoteNumber: identifiers.quoteNumber }, createdAt: now, updatedAt: now, authorId: syncSettings.currentUser.id, authorName: syncSettings.currentUser.name, authorEmail: syncSettings.currentUser.email, lastModifiedBy: syncSettings.currentUser.name, lastModifiedAt: now, version: 1, baseVersion: 0, pendingCanonicalAck: undefined, syncStatus: 'pending', isDeleted: false, deletedAt: undefined, deletedBy: undefined };
    set(state => {
      const projectConflicts = { ...state.projectConflicts };
      delete projectConflicts[scope + '|' + projectId];
      return { projects: [...(activeConflict.reason === 'deleted' ? state.projects.filter(project => project.id !== projectId) : state.projects.map(project => project.id === projectId ? next : project)), ...(copy ? [copy] : [])], projectConflicts, activeConflict: null };
    });
    get().triggerAutoSync();
  },
};
};