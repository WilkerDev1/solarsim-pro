import type { SimulationSlice, LocalImportSlice, SimulationStore } from '../types';
import { isWriterRole } from '../../../shared/permissions';
import { canRunBootstrapInTab, passwordChangePending, shouldShowAccessGate } from '../../features/session/accessGate';
import { getWriterLockStatus } from '../../platform/webStorageGuard';
import { flushPersistedState } from '../persistence/persistFlush';
import { EMPTY_LOCAL_IMPORT, importLocalWorkspace, isEmptyOffer, localImportOffer, type LocalImportOffer } from '../sync/localImport';
import { captureWorkspace, workspaceScope, type OrganizationWorkspace } from '../sync/organizationWorkspace';

export const IMPORT_STORAGE_FULL_TEXT = 'No hay espacio en este equipo para copiar las propuestas. No se cambió nada: siguen archivadas aquí. Expórtalas o libera espacio y vuelve a intentarlo.';

/** Lo que queda por ofrecer en el espacio activo (vacío sin sesión). */
export function currentLocalImportOffer(state: SimulationStore): LocalImportOffer {
  const signedIn = !!state.syncSettings.currentUser && state.workspaceScope !== 'local';
  return localImportOffer(state, signedIn ? state.organizationWorkspaces?.local : undefined, state.localImport.importedIds);
}

/**
 * ¿Se ofrece ahora, sin que nadie lo pida? Una vez por INSTALACIÓN: con la app abierta, hasta que alguien con permiso decide.
 * A un LECTOR se le explica una sola vez y no gasta la oferta.
 */
export function shouldOfferLocalImport(state: SimulationStore): boolean {
  const user = state.syncSettings.currentUser;
  if (!user || state.localImport.status !== 'undecided' || shouldShowAccessGate(state.syncSettings, state.accessBootstrap, { qaFixture: false })) return false;
  if (!isWriterRole(user.role) && state.localImport.readersTold.includes(user.id)) return false;
  return !isEmptyOffer(currentLocalImportOffer(state));
}

/** Deja pintar «Importando…» antes de un trabajo síncrono. */
const nextPaint = () => new Promise<void>((resolve) => { setTimeout(resolve, 30); });

export const createLocalImportSlice: SimulationSlice<LocalImportSlice> = (set, get) => {
  let running: ReturnType<LocalImportSlice['importLocalProposals']> | null = null;
  const signature = () => ({ at: new Date().toISOString(), byName: get().syncSettings.currentUser?.name });
  const run: LocalImportSlice['importLocalProposals'] = async () => {
    const refuse = (error: string) => ({ ok: false as const, error });
    const session = get().syncSettings, generation = get().sessionGeneration, user = session.currentUser;
    if (!user) return refuse('Inicia sesión para importar.');
    if (!isWriterRole(user.role)) return refuse('Tu cuenta es de solo lectura: no puede importar propuestas.');
    if (passwordChangePending(session)) return refuse('Cambia primero la contraseña temporal.');
    if (!canRunBootstrapInTab(getWriterLockStatus())) return refuse('SolarSim está abierto en otra pestaña: importa desde allí.');
    await nextPaint();
    const state = get();
    if (state.sessionGeneration !== generation || state.syncSettings.currentUser?.id !== user.id) return refuse('La sesión cambió.');
    const local = state.organizationWorkspaces?.local;
    const scope = workspaceScope(state.syncSettings);
    if (!local || state.workspaceScope !== scope) return refuse('No hay nada que importar.');
    const { workspace, copies, importedIds, ...counts } = importLocalWorkspace(captureWorkspace(state), local, {
      scope, serverUrl: state.syncSettings.serverUrl, user, importedIds: state.localImport.importedIds,
    });
    const next = { ...workspace, localImport: { ...state.localImport, ...signature(), status: 'accepted' as const, importedIds, copies: { ...state.localImport.copies, ...copies } } };
    // Copias y decisión en UNA escritura: si la app se cierra a mitad, en el disco están las dos o ninguna.
    const before = Object.fromEntries(Object.keys(next).map((key) => [key, state[key as keyof SimulationStore]])) as Partial<SimulationStore>;
    set(next);
    if (!flushPersistedState()) {
      set(before);
      return refuse(IMPORT_STORAGE_FULL_TEXT);
    }
    get().triggerAutoSync();
    return { ok: true, ...counts };
  };
  return {
    localImport: EMPTY_LOCAL_IMPORT,
    importLocalProposals: () => (running ??= run().finally(() => { running = null; })),
    declineLocalImport: () => {
      if (get().localImport.status !== 'undecided') return;
      set((s) => ({ localImport: { ...s.localImport, ...signature(), status: 'declined' } }));
      flushPersistedState();
    },
    acknowledgeReaderLocalImport: () => {
      const id = get().syncSettings.currentUser?.id;
      if (!id || get().localImport.readersTold.includes(id)) return;
      set((s) => ({ localImport: { ...s.localImport, readersTold: [...s.localImport.readersTold, id] } }));
    },
    settleLocalImport: () => {
      const { copies } = get().localImport;
      if (!Object.keys(copies).length) return 0;
      const scope = workspaceScope(get().syncSettings);
      /** La copia sigue tal como se importó: nadie la ha tocado aquí. */
      const intact = (id: string, revision: string | undefined) => !!revision && copies[id] === revision;

      for (const [id, change] of Object.entries(get().folderChanges))
        if (intact(id, change.revision) && (change.serverFolder || change.serverDeleted)) get().resolveFolderConflict(id, 'accept_server');
      for (const [id, change] of Object.entries(get().clientChanges))
        if (intact(id, change.revision) && (change.serverClient || change.serverDeleted)) get().resolveClientConflict(id, 'accept_server');
      for (const [id, change] of Object.entries(get().quotationChanges))
        if (intact(id, change.revision) && (change.serverQuotation || change.serverDeleted)) get().resolveQuotationConflict(id, 'accept_server');
      for (const kind of ['signatures', 'templates'] as const)
        for (const [id, change] of Object.entries(get().quotationLibrary[kind].changes))
          if (intact(id, change.revision) && change.server !== undefined) get().resolveQuotationLibraryConflict(kind, id, 'accept_server');

      const removedEquipment = new Set<string>();
      for (const [id, conflict] of Object.entries(get().equipmentConflicts)) {
        if (!intact(id, get().equipmentChanges[id]?.revision)) continue;
        if (conflict.serverItem) get().resolveEquipmentConflict(id, 'accept_server');
        else if (conflict.reason === 'deleted') removedEquipment.add(id);
      }
      if (removedEquipment.size) set((s) => dropEquipment(s, removedEquipment));

      const before = get().projects;
      set((s) => settleProjects(s, scope, copies));
      const after = new Map(get().projects.map((project) => [project.id, project]));
      const settled = before.filter((project) => project.syncStatus === 'conflict' && after.get(project.id)?.syncStatus !== 'conflict').length;

      // Lo ya confirmado, resuelto o editado a mano deja de ser una copia por confirmar.
      // Las de otra cuenta esperan apartadas (`accountPending`) y las de otro espacio, archivadas: conservan su marca.
      const s = get();
      const archived = Object.entries(s.organizationWorkspaces).filter(([key]) => key !== 'local' && key !== s.workspaceScope).map(([, space]) => space);
      const waiting = new Set([s, ...Object.values(s.accountPending), ...archived].flatMap(pendingRevisions));
      const left = Object.fromEntries(Object.entries(copies).filter(([id, revision]) => waiting.has(`${id}|${revision}`)));
      if (Object.keys(left).length !== Object.keys(copies).length) set((current) => ({ localImport: { ...current.localImport, copies: left } }));
      return settled;
    },
  };
};

/** `id|marca` de lo que un espacio o una parcela tiene sin sincronizar. Un archivo antiguo puede no traer todas las colecciones. */
function pendingRevisions(space: Partial<OrganizationWorkspace> | undefined): string[] {
  const library = space?.quotationLibrary;
  return [
    ...[space?.folderChanges, space?.clientChanges, space?.quotationChanges, library?.signatures?.changes, library?.templates?.changes, space?.equipmentChanges]
      .flatMap((changes) => Object.entries((changes ?? {}) as Record<string, { revision?: string }>).map(([id, change]) => `${id}|${change.revision}`)),
    ...(space?.projects ?? []).filter((project) => project.syncStatus !== 'synced').map((project) => `${project.id}|${project.updatedAt}`),
  ];
}

/** Un equipo importado que Electsun ya había quitado no vuelve; las propuestas importadas sueltan el enlace y conservan sus datos. */
function dropEquipment(state: SimulationStore, gone: ReadonlySet<string>): Partial<SimulationStore> {
  const without = <V>(record: Record<string, V>) => Object.fromEntries(Object.entries(record).filter(([id]) => !gone.has(id)));
  const imported = new Set(state.localImport.importedIds);
  const unlink = <G extends { catalogItemId?: string }>(groups: G[] | undefined) =>
    groups?.some((group) => gone.has(group.catalogItemId ?? '')) ? groups.map((group) => (gone.has(group.catalogItemId ?? '') ? { ...group, catalogItemId: undefined } : group)) : groups;
  return {
    equipmentCatalog: state.equipmentCatalog.filter((item) => !gone.has(item.id)),
    equipmentChanges: without(state.equipmentChanges), equipmentConflicts: without(state.equipmentConflicts),
    deletedEquipmentIds: [...new Set([...(state.deletedEquipmentIds ?? []), ...gone])],
    projects: state.projects.map((project) => {
      if (!imported.has(project.id)) return project;
      const { panels, inverters, batteries } = project.specs;
      const specs = { ...project.specs, panels: unlink(panels), inverters: unlink(inverters), batteries: unlink(batteries) };
      return specs.panels === panels && specs.inverters === inverters && specs.batteries === batteries ? project
        : { ...project, specs, syncStatus: project.syncStatus === 'synced' ? 'pending' as const : project.syncStatus, updatedAt: project.syncStatus === 'synced' ? new Date().toISOString() : project.updatedAt };
    }),
  };
}

/**
 * Propuestas importadas e intactas que chocaron con el servidor: ya existía (importada desde otro equipo, o en su papelera) ⇒
 * la del servidor; borrada definitivamente ⇒ no vuelve; un enlace que el servidor no admite ⇒ se suelta y se reintenta.
 */
function settleProjects(state: SimulationStore, scope: string, copies: Record<string, string>): Partial<SimulationStore> {
  const key = (id: string) => `${scope}|${id}`;
  const clashed = state.projects.filter((project) => project.syncStatus === 'conflict' && copies[project.id] === project.updatedAt);
  if (!clashed.length) return {};
  const gone = new Set(clashed.filter((project) => state.projectConflicts[key(project.id)]?.reason === 'deleted').map((project) => project.id));
  const projectConflicts = { ...state.projectConflicts };
  const snapshotsByProject = { ...state.snapshotsByProject };
  const replaced = new Map<string, ProjectRecord>();
  for (const project of clashed) {
    const conflict = projectConflicts[key(project.id)];
    if (gone.has(project.id)) { delete snapshotsByProject[project.id]; delete projectConflicts[key(project.id)]; continue; }
    if (conflict && !conflict.reason?.startsWith('invalid_')) {
      replaced.set(project.id, { ...conflict.serverProject, organizationId: project.organizationId, syncServerUrl: project.syncServerUrl, version: conflict.serverVersion, baseVersion: conflict.serverVersion, syncStatus: 'synced' });
      delete projectConflicts[key(project.id)];
    }
  }
  const alive = new Set(state.projects.filter((project) => !gone.has(project.id) && !(replaced.get(project.id) ?? project).isDeleted).map((project) => project.id));
  const folders = new Set(state.folders.filter((folder) => !state.folderChanges[folder.id]).map((folder) => folder.id));
  const clients = new Set(state.clients.filter((client) => !state.clientChanges[client.id]).map((client) => client.id));
  const conflicted = new Set(clashed.map((project) => project.id));
  const projects = state.projects.flatMap((project): ProjectRecord[] => {
    if (gone.has(project.id)) return [];
    const server = replaced.get(project.id);
    if (server) return [server];
    const parentId = project.proposalLink?.parentId;
    const orphan = !!parentId && (gone.has(parentId) || (!alive.has(parentId) && copies[project.id] === project.updatedAt));
    const unlinked = orphan ? { ...project, proposalLink: { ...project.proposalLink!, parentId: null } } : project;
    if (!conflicted.has(project.id)) return [unlinked];
    // Rechazada sin decir con qué choca: se suelta lo que el servidor no conoce; si no queda nada que soltar, se revisa a mano.
    const folderGone = !!project.folderId && !folders.has(project.folderId), clientGone = !!project.clientId && !clients.has(project.clientId);
    if (!orphan && !folderGone && !clientGone) return [project];
    delete projectConflicts[key(project.id)];
    return [{ ...unlinked, ...(folderGone ? { folderId: undefined } : {}), ...(clientGone ? { clientId: undefined } : {}), syncStatus: 'pending' }];
  });
  const opened = state.activeConflict;
  return {
    projects, projectConflicts, snapshotsByProject,
    activeConflict: opened && opened.scope === scope && !projectConflicts[key(opened.projectId)] ? null : opened,
    activeProjectId: projects.some((project) => project.id === state.activeProjectId) ? state.activeProjectId : projects.find((project) => !project.isDeleted)?.id ?? '',
  };
}
type ProjectRecord = SimulationStore['projects'][number];
