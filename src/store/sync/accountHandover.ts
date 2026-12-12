/**
 * Relevo entre cuentas en un mismo equipo (puro). El espacio es de la organización, pero lo que una persona dejó sin
 * sincronizar es suyo: si entra OTRA cuenta de la misma organización, esos cambios se apartan bajo `servidor|organización|cuenta`
 * (`accountPending`), la otra cuenta ni los ve ni los sube (el servidor registraría un autor falso) y vuelven, con sus
 * conflictos y su historial, cuando entra de nuevo su dueño. Los cursores se borran para que la siguiente descarga sea
 * completa y traiga las versiones del servidor. Ver docs/WEB_RUNTIME.md («Otra cuenta en el mismo equipo»).
 *
 * `pricePending` no se aparta: cada entrada lleva su `userId` y solo se envía con su cuenta.
 */
import type { SyncSettings } from '../../types';
import type { SimulationStore } from '../types';
import type { LibraryCollectionState } from '../../types/quotationLibrary';
import { DEFAULT_EQUIPMENT_CATALOG } from '../../data/defaultEquipmentCatalog';
import { EMPTY_UNDO_HISTORY } from '../undo/projectUndoJournal';
import { captureWorkspace, changeWorkspace, emptyWorkspace, initializeWorkspaces, workspaceScope, type OrganizationWorkspace } from './organizationWorkspace';
import { mergeEquivalentWorkspaces } from './workspaceMerge';
import { PROJECT_REFERENCES, mapReferences, type ResolveId } from './workspaceReferences';

/** Colecciones con cambios propios; el resto del espacio (tarifas, empresa, ajustes) es de la organización. */
const PARCEL_KEYS = [
  'projects', 'snapshotsByProject', 'projectDeletionQueue', 'projectConflicts',
  'folders', 'folderChanges', 'folderDeletionQueue',
  'clients', 'clientChanges', 'clientDeletionQueue',
  'quotations', 'quotationChanges', 'quotationDeletionQueue', 'quotationLibrary',
  'equipmentCatalog', 'equipmentChanges', 'equipmentDeletionQueue', 'equipmentConflicts', 'deletedEquipmentIds',
] as const;
export type AccountParcel = Pick<OrganizationWorkspace, (typeof PARCEL_KEYS)[number]>;

export const accountPendingKey = (scope: string, accountId: string): string => `${scope}|${accountId}`;

const pickParcel = (workspace: OrganizationWorkspace): AccountParcel =>
  Object.fromEntries(PARCEL_KEYS.map((key) => [key, workspace[key]])) as AccountParcel;

function partition<T>(items: readonly T[], moves: (item: T) => boolean): [moved: T[], kept: T[]] {
  const moved: T[] = [];
  const kept: T[] = [];
  for (const item of items) (moves(item) ? moved : kept).push(item);
  return [moved, kept];
}
function partitionRecord<V>(record: Record<string, V>, moves: (key: string, value: V) => boolean): [moved: Record<string, V>, kept: Record<string, V>] {
  const [moved, kept] = partition(Object.entries(record), ([key, value]) => moves(key, value));
  return [Object.fromEntries(moved), Object.fromEntries(kept)];
}

/** Separa lo que `ownerId` dejó sin sincronizar. `parcel` es `null` si no había nada. */
export function splitAccountPending(source: OrganizationWorkspace, ownerId: string): { workspace: OrganizationWorkspace; parcel: AccountParcel | null } {
  const ws = { ...emptyWorkspace(), ...Object.fromEntries(Object.entries(source).filter(([, value]) => value !== undefined && value !== null)) } as Required<OrganizationWorkspace>;
  const own = (entry: { ownerId?: string }) => !entry.ownerId || entry.ownerId === ownerId;
  /** Registros con cola propia: el cambio, su registro y las órdenes de borrado. */
  const split = <R extends { id: string }, C extends { ownerId?: string }, D extends { ownerId?: string }>(items: readonly R[], changes: Record<string, C>, deletions: readonly D[]) => {
    const [movedChanges, keptChanges] = partitionRecord(changes, (_id, change) => own(change));
    const [movedItems, keptItems] = partition(items, (item) => item.id in movedChanges);
    const [movedDeletions, keptDeletions] = partition(deletions, own);
    return { moved: { items: movedItems, changes: movedChanges, deletions: movedDeletions }, kept: { items: keptItems, changes: keptChanges, deletions: keptDeletions } };
  };
  const library = <T extends { id: string }>(collection: LibraryCollectionState<T>) => {
    const { moved, kept } = split(collection.items, collection.changes, collection.deletions);
    return { moved: { ...moved, cursor: null }, kept: { ...kept, cursor: null } };
  };

  const [projects, keptProjects] = partition(ws.projects, (project) => (project.syncStatus ? project.syncStatus !== 'synced' : !(project.baseVersion ?? project.version)));
  const movedIds = new Set(projects.map((project) => project.id));
  const [snapshotsByProject, keptSnapshots] = partitionRecord(ws.snapshotsByProject, (id) => movedIds.has(id));
  const [projectConflicts, keptConflicts] = partitionRecord(ws.projectConflicts, (_key, conflict) => movedIds.has(conflict.projectId));
  const folders = split(ws.folders, ws.folderChanges, ws.folderDeletionQueue);
  const clients = split(ws.clients, ws.clientChanges, ws.clientDeletionQueue);
  const quotations = split(ws.quotations, ws.quotationChanges, ws.quotationDeletionQueue);
  const templates = library(ws.quotationLibrary.templates);
  const signatures = library(ws.quotationLibrary.signatures);
  const [equipment, keptEquipment] = partition(ws.equipmentCatalog, (item) => item.id in ws.equipmentChanges);
  const equipmentIds = new Set([...Object.keys(ws.equipmentChanges), ...ws.equipmentDeletionQueue.map((command) => command.id)]);
  const [deletedEquipmentIds, keptDeletedEquipment] = partition(ws.deletedEquipmentIds ?? [], (id) => equipmentIds.has(id));

  const parcel: AccountParcel = {
    projects, snapshotsByProject, projectConflicts, projectDeletionQueue: ws.projectDeletionQueue,
    folders: folders.moved.items, folderChanges: folders.moved.changes, folderDeletionQueue: folders.moved.deletions,
    clients: clients.moved.items, clientChanges: clients.moved.changes, clientDeletionQueue: clients.moved.deletions,
    quotations: quotations.moved.items, quotationChanges: quotations.moved.changes, quotationDeletionQueue: quotations.moved.deletions,
    quotationLibrary: { templates: templates.moved, signatures: signatures.moved },
    equipmentCatalog: equipment, equipmentChanges: ws.equipmentChanges, equipmentDeletionQueue: ws.equipmentDeletionQueue,
    equipmentConflicts: ws.equipmentConflicts, deletedEquipmentIds,
  };
  const isEmpty = !projects.length && !ws.projectDeletionQueue.length
    && [folders, clients, quotations, templates, signatures].every(({ moved }) => !Object.keys(moved.changes).length && !moved.deletions.length)
    && !equipmentIds.size;
  if (isEmpty) return { workspace: source, parcel: null };
  return {
    parcel,
    workspace: {
      ...ws,
      projects: keptProjects, snapshotsByProject: keptSnapshots, projectConflicts: keptConflicts, projectDeletionQueue: [],
      activeProjectId: keptProjects.some((project) => project.id === ws.activeProjectId) ? ws.activeProjectId : keptProjects.find((project) => !project.isDeleted)?.id ?? '',
      folders: folders.kept.items, folderChanges: folders.kept.changes, folderDeletionQueue: folders.kept.deletions,
      clients: clients.kept.items, clientChanges: clients.kept.changes, clientDeletionQueue: clients.kept.deletions,
      quotations: quotations.kept.items, quotationChanges: quotations.kept.changes, quotationDeletionQueue: quotations.kept.deletions,
      quotationLibrary: { templates: templates.kept, signatures: signatures.kept },
      // Un equipo de fábrica que la otra cuenta editó o quitó vuelve al de fábrica hasta que llegue el del servidor.
      equipmentCatalog: [...keptEquipment, ...DEFAULT_EQUIPMENT_CATALOG.filter((item) => equipmentIds.has(item.id))],
      equipmentChanges: {}, equipmentDeletionQueue: [], equipmentConflicts: {}, deletedEquipmentIds: keptDeletedEquipment,
      projectSyncCursor: null, quotationSyncCursor: null,
    },
  };
}

/** Une dos parcelas de la MISMA cuenta sin perder nada: lo distinto con el mismo id queda como copia (`workspaceMerge.ts`). */
export const joinParcels = (first: AccountParcel, second: AccountParcel, scope: string): AccountParcel =>
  pickParcel(mergeEquivalentWorkspaces({ ...emptyWorkspace(), ...first }, { ...emptyWorkspace(), ...second }, scope));

/**
 * Lo que una parcela nombra y no lleva consigo —empresas y registros de precio— se queda en el espacio. Si al fusionarlo con
 * otro cambia de id, la parcela lo sigue. Las demás referencias son suyas o nombran lo del servidor, que conserva su id.
 */
export function followSharedIds(parcel: AccountParcel, finalId: ResolveId): AccountParcel {
  const follow = <D extends object>(doc: D): D => mapReferences(doc, PROJECT_REFERENCES, (entity, id) => (entity === 'company' || entity === 'price' ? finalId(entity, id) : id));
  return {
    ...parcel,
    projects: parcel.projects.map(follow),
    snapshotsByProject: Object.fromEntries(Object.entries(parcel.snapshotsByProject).map(([id, list]) => [id, list.map((snapshot) => (snapshot.data ? { ...snapshot, data: follow(snapshot.data) } : snapshot))])),
    projectDeletionQueue: parcel.projectDeletionQueue.map((command) => (command.project ? { ...command, project: follow(command.project) } : command)),
    projectConflicts: Object.fromEntries(Object.entries(parcel.projectConflicts).map(([key, conflict]) => [key, conflict.localProject ? { ...conflict, localProject: follow(conflict.localProject) } : conflict])),
  };
}

/** Devuelve a su dueño lo apartado. Solo se fusionan las colecciones de la parcela; los ajustes son los del espacio. */
export function restoreAccountPending(workspace: OrganizationWorkspace, parcel: AccountParcel, scope: string): OrganizationWorkspace {
  const merged = mergeEquivalentWorkspaces(workspace, { ...emptyWorkspace(), ...parcel }, scope);
  return { ...workspace, ...pickParcel(merged), projectSyncCursor: null, quotationSyncCursor: null };
}

/**
 * `changeWorkspace` para cualquier cambio de sesión: además de archivar y restaurar el espacio, anota de quién es
 * (`lastAccountId`) y hace el relevo. Un archivo de una versión anterior no dice de quién es: se queda como estaba.
 */
export function changeSession(state: SimulationStore, nextSession: SyncSettings): Partial<SimulationStore> {
  const initialized = { ...state };
  initializeWorkspaces(initialized);
  if (state.syncSettings.currentUser) initialized.lastAccountId = state.syncSettings.currentUser.id;
  const account = nextSession.currentUser;
  if (!account) return changeWorkspace(initialized, nextSession);

  const scope = workspaceScope(nextSession);
  const active = initialized.workspaceScope === scope;
  const archive = initialized.organizationWorkspaces[scope];
  let workspace = active ? captureWorkspace(initialized) : archive;
  let accountPending = initialized.accountPending ?? {};
  const owner = workspace?.lastAccountId ?? null;
  const handover = !!workspace && !!owner && owner !== account.id;
  if (workspace && handover) {
    const split = splitAccountPending(workspace, owner!);
    workspace = split.workspace;
    if (split.parcel) {
      const key = accountPendingKey(scope, owner!);
      const earlier = accountPending[key];
      accountPending = { ...accountPending, [key]: earlier ? joinParcels(split.parcel, earlier, scope) : split.parcel };
    }
  }
  const ownKey = accountPendingKey(scope, account.id);
  const own = accountPending[ownKey];
  if (own) {
    workspace = restoreAccountPending(workspace ?? emptyWorkspace(), own, scope);
    const { [ownKey]: _restored, ...others } = accountPending;
    accountPending = others;
  }
  if (workspace) {
    if (active) {
      Object.assign(initialized, workspace);
      // La copia del espacio activo solo recuerda carpetas privadas ajenas: tampoco guarda pendientes de la otra cuenta.
      if (archive && handover) initialized.organizationWorkspaces = { ...initialized.organizationWorkspaces, [scope]: splitAccountPending(archive, owner!).workspace };
    } else initialized.organizationWorkspaces = { ...initialized.organizationWorkspaces, [scope]: workspace };
  }
  const changed = changeWorkspace(initialized, nextSession);
  const known = changed.knownAccount;
  return {
    ...changed,
    accountPending,
    lastAccountId: account.id,
    knownAccount: known?.id === account.id ? known : null,
    // Lo que la otra cuenta tenía a medias no pasa a esta, aunque el espacio sea el mismo.
    ...(handover ? { undoHistory: EMPTY_UNDO_HISTORY, canUndo: false, canRedo: false, pendingAgentActions: [], activeConflict: null, pendingImportConflict: null } : {}),
  };
}
