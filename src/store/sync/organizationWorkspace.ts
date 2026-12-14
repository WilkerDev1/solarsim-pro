import { EMPTY_UNDO_HISTORY } from '../undo/projectUndoJournal';
import { REFERENCE_EQUIPMENT_IDS } from '../../../shared/referenceEquipment';
import type { SimulationStore } from '../types';
import type { SyncSettings } from '../../types';
import { featureScope } from '../../../shared/applicationFeatures';
import { DEFAULT_EQUIPMENT_CATALOG } from '../../data/defaultEquipmentCatalog';
import { DEFAULT_RD_TARIFF_MATRIX } from '../../data/rdTariffs';
import { DEFAULT_DOCUMENT_CUSTOMIZATION } from '../../constants/defaultDocumentCustomization';
import { DEFAULT_LOCAL_COMPANY, DEFAULT_LOCAL_USER } from '../../types/companyProfile';
import { DEFAULT_SIMULATION_SETTINGS } from '../defaultSimulationSettings';
import { emptyQuotationLibrary } from '../../types/quotationLibrary';
import { without } from './structuralSharing';

/** Every store field that belongs to a workspace, with the value it has in a new one. The only list of them. */
const blank = () => ({
  projects: [],
  activeProjectId: '',
  folders: [],
  folderChanges: {},
  folderDeletionQueue: [],
  clients: [],
  clientChanges: {},
  clientDeletionQueue: [],
  // Quotations, their queues, pull cursor and local numbering belong to the workspace (docs/QUOTATIONS.md).
  quotations: [],
  quotationChanges: {},
  quotationDeletionQueue: [],
  quotationSyncCursor: null,
  quotationNumberCounters: {},
  // Templates, signatures and stamps follow the workspace too (docs/QUOTATIONS.md#plantillas-firmas-y-sellos).
  quotationLibrary: emptyQuotationLibrary(),
  equipmentCatalog: DEFAULT_EQUIPMENT_CATALOG,
  deletedEquipmentIds: [],
  equipmentChanges: {},
  equipmentDeletionQueue: [],
  equipmentConflicts: {},
  snapshotsByProject: {},
  projectDeletionQueue: [],
  projectConflicts: {},
  tariffMatrix: DEFAULT_RD_TARIFF_MATRIX,
  defaultSimulationSettings: DEFAULT_SIMULATION_SETTINGS,
  defaultDocumentCustomization: DEFAULT_DOCUMENT_CUSTOMIZATION,
  documentTemplatesByCompany: {},
  companies: [DEFAULT_LOCAL_COMPANY],
  activeCompanyId: DEFAULT_LOCAL_COMPANY.id,
  localUserProfile: DEFAULT_LOCAL_USER,
  agentActivity: [],
  // The pull cursor describes this workspace's project cache: a new or reset cache always starts with a full pull.
  projectSyncCursor: null,
  genericPrices: {},
  pricePending: { observations: [], voids: [] },
  proposalPriceLive: {},
  // Last known account and who used this workspace last (accountHandover.ts).
  knownAccount: null,
  lastAccountId: null,
}) satisfies Partial<SimulationStore>;
type WorkspaceKey = keyof ReturnType<typeof blank>;

// Keys added after 2.6 are optional: archives written by older versions lack them and fall back to emptyWorkspace().
type OptionalWorkspaceKey =
  | 'agentActivity' | 'projectSyncCursor' | 'genericPrices' | 'pricePending' | 'proposalPriceLive' | 'knownAccount' | 'lastAccountId'
  | 'quotations' | 'quotationChanges' | 'quotationDeletionQueue' | 'quotationSyncCursor' | 'quotationNumberCounters' | 'quotationLibrary';
export type OrganizationWorkspace = Pick<SimulationStore, Exclude<WorkspaceKey, OptionalWorkspaceKey>> & Partial<Pick<SimulationStore, OptionalWorkspaceKey>>;

// Cached identity keeps the offline workspace selected even when its token expires.
// Only explicit logout (no currentUser) returns to the personal local workspace.
export const workspaceScope = (session: SyncSettings): string =>
  session.currentUser ? featureScope(session.serverUrl, session.currentUser.organizationId) : 'local';

export const captureWorkspace = (state: SimulationStore): OrganizationWorkspace =>
  Object.fromEntries((Object.keys(blank()) as WorkspaceKey[]).map((key) => [key, state[key]])) as OrganizationWorkspace;

export const emptyWorkspace = (): OrganizationWorkspace => structuredClone(blank());

const upsert = <T extends { id: string }>(items: readonly T[], item: T): T[] => [...items.filter(({ id }) => id !== item.id), item];
const isReferenceEquipment = (id: string) => (REFERENCE_EQUIPMENT_IDS as readonly string[]).includes(id);
const FACTORY_ORGANIZATION = 'org-electsun-default';

/** One-time partition of legacy mixed project caches. No document is reassigned. */
export function initializeWorkspaces(state: SimulationStore): void {
  if (state.workspaceScope) return;
  const scope = workspaceScope(state.syncSettings);
  const current = captureWorkspace(state);
  const archives = { ...state.organizationWorkspaces };
  /** Workspace of the organization a document says it belongs to; `fallback` when it names none. */
  const ownerScope = (doc: { organizationId?: string; syncServerUrl?: string }, fallback: string) =>
    (doc.organizationId ? featureScope(doc.syncServerUrl || state.syncSettings.serverUrl, doc.organizationId) : fallback);
  const projectScope = (project: OrganizationWorkspace['projects'][number]) => ownerScope(project, 'local');
  const targets = new Map<string, OrganizationWorkspace>([[scope, {
    ...current, projects: [], snapshotsByProject: {}, projectDeletionQueue: [], projectConflicts: {}, folders: [],
    equipmentCatalog: [], equipmentChanges: {}, equipmentDeletionQueue: [], equipmentConflicts: {}, deletedEquipmentIds: [],
  }]]);
  const target = (key: string) => {
    if (!targets.has(key)) targets.set(key, archives[key] ? structuredClone(archives[key]) : emptyWorkspace());
    return targets.get(key)!;
  };
  type RecordKey = 'snapshotsByProject' | 'projectConflicts' | 'equipmentChanges' | 'equipmentConflicts';
  const place = <K extends RecordKey>(key: string, field: K, id: string, value: OrganizationWorkspace[K][string]) => {
    const workspace = target(key);
    workspace[field] = { ...workspace[field], [id]: value };
  };

  const projectScopes = new Map(current.projects.map((project) => [project.id, projectScope(project)]));
  for (const project of current.projects) {
    const workspace = target(projectScope(project));
    workspace.projects = upsert(workspace.projects, project);
  }
  for (const [id, snapshots] of Object.entries(current.snapshotsByProject))
    place(projectScopes.get(id) || (snapshots[0]?.data ? projectScope(snapshots[0].data) : scope), 'snapshotsByProject', id, snapshots);
  for (const command of current.projectDeletionQueue) {
    const workspace = target(command.scope || (command.project ? projectScope(command.project) : scope));
    workspace.projectDeletionQueue = upsert(workspace.projectDeletionQueue, command);
  }
  for (const [id, conflict] of Object.entries(current.projectConflicts))
    place(conflict.scope || projectScope(conflict.localProject), 'projectConflicts', id, conflict);

  const documents = [
    ...current.projects,
    ...Object.values(current.snapshotsByProject).flat().map((snapshot) => snapshot.data),
    ...current.projectDeletionQueue.flatMap((command) => (command.project ? [command.project] : [])),
  ];
  for (const folder of current.folders) {
    const usedIn = new Set(documents.filter((project) => project.folderId === folder.id).map(projectScope));
    if (!usedIn.size) usedIn.add(scope); // Unassigned legacy folders have no inferable tenant.
    for (const key of usedIn) {
      const workspace = target(key);
      workspace.folders = upsert(workspace.folders, folder);
    }
  }

  // The last source that names an item decides its workspace: conflict, catalog, pending change, pending deletion.
  const equipmentScopes = new Map<string, string>();
  for (const [id, { serverItem }] of Object.entries(current.equipmentConflicts))
    if (serverItem?.organizationId) equipmentScopes.set(id, ownerScope(serverItem, scope));
  for (const item of current.equipmentCatalog)
    equipmentScopes.set(item.id, item.organizationId === FACTORY_ORGANIZATION && isReferenceEquipment(item.id) ? scope : ownerScope(item, scope));
  for (const [id, change] of Object.entries(current.equipmentChanges)) equipmentScopes.set(id, change.scope);
  for (const command of current.equipmentDeletionQueue) equipmentScopes.set(command.id, command.scope);
  for (const item of current.equipmentCatalog) {
    const destination = equipmentScopes.get(item.id) || scope;
    const owner = ownerScope(item, destination);
    const isForeignReference = item.organizationId === FACTORY_ORGANIZATION && destination !== owner && isReferenceEquipment(item.id);
    const workspace = target(destination);
    if (isForeignReference && item.supplierPrices?.length) {
      const owning = target(owner);
      owning.equipmentCatalog = upsert(owning.equipmentCatalog, item);
    }
    workspace.equipmentCatalog = upsert(workspace.equipmentCatalog, isForeignReference ? { ...item, supplierPrices: [], preferredSupplierId: undefined } : item);
  }
  for (const [id, change] of Object.entries(current.equipmentChanges)) place(change.scope, 'equipmentChanges', id, change);
  for (const command of current.equipmentDeletionQueue) {
    const workspace = target(command.scope);
    workspace.equipmentDeletionQueue = upsert(workspace.equipmentDeletionQueue, command);
  }
  for (const [id, conflict] of Object.entries(current.equipmentConflicts)) place(equipmentScopes.get(id) || scope, 'equipmentConflicts', id, conflict);
  for (const id of current.deletedEquipmentIds || []) {
    const workspace = target(equipmentScopes.get(id) || scope);
    workspace.deletedEquipmentIds = [...new Set([...(workspace.deletedEquipmentIds || []), id])];
  }

  for (const [key, workspace] of targets) if (key !== scope) archives[key] = workspace;
  Object.assign(current, targets.get(scope));
  if (!current.projects.some((p) => p.id === current.activeProjectId)) current.activeProjectId = current.projects[0]?.id || '';
  Object.assign(state, current, { workspaceScope: scope, organizationWorkspaces: archives });
}

/** Private folders of another member: kept out of the store, so only the active scope's archive remembers them. */
export const hiddenPrivateFolders = (folders: OrganizationWorkspace['folders'], session: SyncSettings) =>
  folders.filter((f) => f.visibility === 'private' && !!f.createdById && f.createdById !== session.currentUser?.id);

/**
 * Drops a persisted archive of the active scope (written by 2.8.2 and earlier on every launch) unless it holds
 * another member's private folders. Mutates the state being hydrated.
 */
export function dropActiveWorkspaceArchive(state: SimulationStore): void {
  const archive = state.workspaceScope ? state.organizationWorkspaces?.[state.workspaceScope] : undefined;
  if (archive && !hiddenPrivateFolders(archive.folders || [], state.syncSettings).length)
    state.organizationWorkspaces = without(state.organizationWorkspaces, state.workspaceScope);
}

/** A workspace as `session` may see it; what an older archive lacks is what an empty one has. */
function accessible(workspace: OrganizationWorkspace, session: SyncSettings): OrganizationWorkspace {
  const hidden = new Set(hiddenPrivateFolders(workspace.folders, session));
  return {
    ...workspace,
    folderChanges: workspace.folderChanges || {},
    folderDeletionQueue: workspace.folderDeletionQueue || [],
    clients: workspace.clients || [],
    clientChanges: workspace.clientChanges || {},
    clientDeletionQueue: workspace.clientDeletionQueue || [],
    quotations: workspace.quotations || [],
    quotationChanges: workspace.quotationChanges || {},
    quotationDeletionQueue: workspace.quotationDeletionQueue || [],
    quotationSyncCursor: workspace.quotationSyncCursor ?? null,
    quotationNumberCounters: workspace.quotationNumberCounters || {},
    quotationLibrary: workspace.quotationLibrary || emptyQuotationLibrary(),
    folders: workspace.folders.filter((f) => !hidden.has(f)),
  };
}

const NO_COLLECTION_FEEDBACK = { clientSyncFeedback: null, quotationSyncFeedback: null, quotationLibrarySyncFeedback: null, quotationAssetIssues: {} };

export function changeWorkspace(state: SimulationStore, nextSession: SyncSettings): Partial<SimulationStore> {
  // Initialization is performed on a shallow state copy, preserving Zustand immutability.
  const initialized = { ...state };
  initializeWorkspaces(initialized);
  const { workspaceScope: scope, organizationWorkspaces } = initialized;
  const nextScope = workspaceScope(nextSession);
  const captured = captureWorkspace(initialized);
  const visible = new Set(captured.folders.map((f) => f.id));
  captured.folders = [
    ...(organizationWorkspaces[scope]?.folders || []).filter((f) => f.visibility === 'private' && f.createdById !== state.syncSettings.currentUser?.id && !visible.has(f.id)),
    ...captured.folders,
  ];
  if (nextScope === scope) {
    // The active workspace lives in the store: archiving it too duplicated half of the persisted data on every
    // launch (validateSession). It is archived only to keep another member's private folders hidden.
    const others = without(organizationWorkspaces, nextScope);
    const workspace = accessible(captured, nextSession);
    return {
      ...workspace,
      ...NO_COLLECTION_FEEDBACK,
      activeFolderId: workspace.folders.some((f) => f.id === state.activeFolderId) ? state.activeFolderId : null,
      activeTeamMemberFilter: null,
      folderSyncFeedback: null,
      workspaceScope: scope,
      organizationWorkspaces: hiddenPrivateFolders(captured.folders, nextSession).length ? { ...others, [nextScope]: captured } : others,
    };
  }
  // The restored workspace becomes the store: its archive stays only for another member's private folders.
  const archives = { ...organizationWorkspaces, [scope]: captured };
  const restored: OrganizationWorkspace | undefined = archives[nextScope];
  return {
    ...emptyWorkspace(),
    ...accessible(restored || emptyWorkspace(), nextSession),
    ...NO_COLLECTION_FEEDBACK,
    documentTemplatesByCompany: restored?.documentTemplatesByCompany || {},
    workspaceScope: nextScope,
    organizationWorkspaces: restored && hiddenPrivateFolders(restored.folders || [], nextSession).length ? archives : without(archives, nextScope),
    activeFolderId: null,
    activeClientId: null,
    activeConflict: null,
    pendingImportConflict: null,
    pendingAgentActions: [],
    undoHistory: EMPTY_UNDO_HISTORY,
    canUndo: false,
    canRedo: false,
    notifications: [],
    unreadNotificationsCount: 0,
    searchQuery: '',
    statusFilter: 'All',
    isTrashActive: false,
    tariffSyncStatus: 'idle',
    tariffSyncError: null,
    organizationTariffOutdated: null,
    featurePolicyRequest: null,
    isShareModalOpen: false,
    isAIDatasheetModalOpen: false,
    isAIPriceCatalogModalOpen: false,
    isNewProjectModalOpen: false,
    supplierPriceModalEquipment: null,
  };
}
