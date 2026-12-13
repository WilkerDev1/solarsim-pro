/**
 * Qué propuestas pendientes esperan y por qué. Puro. Una propuesta espera a su carpeta (`folderHold`) y, si es variante, a su
 * original: la API rechaza un enlace a una propuesta que no tiene o, en un alta, que está en la papelera
 * (`invalid_proposal_link`), y no hay nada que resolver a mano. Lo que nunca podría salir así pierde el enlace
 * (`releaseBrokenLinks`).
 */
import type { ProjectSimulation } from '../../types';
import type { SimulationStore } from '../types';
import { folderHold, type FolderHold } from '../../utils/folderConflicts';
import { featureScope } from '../../../shared/applicationFeatures';
import { ownsProject } from './projectReconciliation';

export interface UploadSpace { serverUrl: string; organizationId: string; userId: string }
type HoldState = Pick<SimulationStore, 'projects' | 'projectConflicts' | 'projectDeletionQueue' | 'folderChanges' | 'folderDeletionQueue'>;

/** Nunca confirmada por el servidor: la API exige que toda la cadena de originales exista y esté fuera de la papelera. */
const isNew = (project: ProjectSimulation): boolean => project.baseVersion === 0 && !project.pendingCanonicalAck;

/** Sobre una foto del estado: `hold`, por qué espera una propuesta; `ready`, cuáles de un lote pueden ir juntas. */
export function uploadHolds(state: HoldState, { serverUrl, organizationId, userId }: UploadSpace) {
  const scope = featureScope(serverUrl, organizationId);
  let byId: Map<string, ProjectSimulation> | null = null;
  const projectOf = (id: string) => (byId ??= new Map(state.projects.map((item) => [item.id, item]))).get(id);
  /** El original de una variante si el servidor aún no lo tiene. Uno que aquí no está lo decide la API. */
  const unsentParent = (project: ProjectSimulation): ProjectSimulation | null => {
    const parentId = project.proposalLink?.parentId;
    if (!parentId) return null;
    const parent = projectOf(parentId);
    const conflict = state.projectConflicts[`${scope}|${parentId}`];
    const confirmed = !parent || parent.syncStatus === 'synced' || !!parent.baseVersion || !!parent.pendingCanonicalAck || (conflict?.serverVersion ?? 0) >= 1
      // Borrada allí: la API admite el enlace que una variante ya subida tenía.
      || (conflict?.reason === 'deleted' && !!project.baseVersion);
    return confirmed ? null : parent;
  };
  /** Originales de los que cuelga, del más cercano al primero, con lo que hay aquí de cada uno. */
  const ancestors = (project: ProjectSimulation): { id: string; project?: ProjectSimulation }[] => {
    const chain: { id: string; project?: ProjectSimulation }[] = [], seen = new Set([project.id]);
    for (let id = project.proposalLink?.parentId; id && !seen.has(id);) {
      seen.add(id);
      const found = projectOf(id);
      chain.push({ id, project: found });
      id = found?.proposalLink?.parentId;
    }
    return chain;
  };
  /** Una variante nueva no entra mientras un original suyo esté en la papelera o borrado con cambios sin resolver aquí. */
  const unavailable = (project: ProjectSimulation): FolderHold | null => {
    if (!isNew(project)) return null;
    for (const { id, project: parent } of ancestors(project)) {
      if (state.projectDeletionQueue.some((command) => command.scope === scope && command.id === id)) return { reason: 'trashed', foreign: false };
      const conflict = parent?.syncStatus === 'conflict' ? state.projectConflicts[`${scope}|${id}`] : undefined;
      if (conflict?.reason === 'deleted') return { reason: 'original', foreign: false };
      if ((conflict?.serverProject ?? parent)?.isDeleted) return { reason: 'trashed', foreign: false };
    }
    return null;
  };
  const hold = (project: ProjectSimulation, path: ReadonlySet<string> = new Set()): FolderHold | null => {
    const own = folderHold(project.folderId, state, userId);
    if (own) return own;
    const parent = unsentParent(project);
    if (!parent) return unavailable(project);
    const visited = new Set([...path, project.id]);
    // Un ciclo no se suelta esperando: `releaseBrokenLinks` lo abre antes del envío.
    if (visited.has(parent.id) || parent.syncStatus !== 'pending' || !ownsProject(parent, serverUrl, organizationId)) return { reason: 'original', foreign: false };
    return hold(parent, visited) ?? unavailable(project);
  };
  /** Sin las variantes cuyo original no está en el servidor ni va delante en el mismo lote. */
  const ready = (batch: readonly ProjectSimulation[]): ProjectSimulation[] => {
    let sendable = [...batch];
    for (;;) {
      const ids = new Set(sendable.map((project) => project.id));
      const next = sendable.filter((project) => { const parent = unsentParent(project); return !parent || ids.has(parent.id); });
      if (next.length === sendable.length) return next;
      sendable = next;
    }
  };
  return {
    hold: (project: ProjectSimulation) => hold(project), ready,
    /** ¿Espera a que suba su original? */
    waits: (project: ProjectSimulation) => !!unsentParent(project),
    /** Cambia cuando cambia alguno de sus originales (al restaurarlo, por ejemplo): un rechazo anterior ya no vale. */
    lineage: (project: ProjectSimulation) => ancestors(project).map(({ id, project: parent }) => `${id}@${parent?.baseVersion ?? ''}`).join('>'),
  };
}

/** ¿La puede soltar otra pasada de esta sesión? Lo de otra cuenta, o un original en conflicto o en la papelera, no: relanzar daría vueltas. */
export const isReleasable = (hold: FolderHold | null): boolean => !hold || (!hold.foreign && hold.reason !== 'original' && hold.reason !== 'trashed');

/**
 * Suelta el enlace de las altas que ninguna espera haría subir; suben como propuestas independientes, con su contenido intacto:
 *  - Un ciclo (A variante de B y B de A, más largo o consigo misma): la API rechaza todo enlace circular. Se suelta solo el de
 *    la más antigua, que queda como original; los demás se conservan.
 *  - Con la descarga al día (`pulled`), un original que ya no existe ni aquí ni en el servidor, también si es el de una
 *    variante ya subida de la que cuelga. Uno cuyo borrado aún no se confirmó sigue esperando (`trashed`).
 * Devuelve la misma lista si no hay nada que soltar.
 */
export function releaseBrokenLinks(state: HoldState, { serverUrl, organizationId }: UploadSpace, pulled: boolean): ProjectSimulation[] {
  const scope = featureScope(serverUrl, organizationId);
  const byId = new Map(state.projects.map((project) => [project.id, project]));
  const parentOf = (id: string) => byId.get(id)?.proposalLink?.parentId ?? null;
  const releasable = (id: string) => {
    const project = byId.get(id)!;
    return isNew(project) && ownsProject(project, serverUrl, organizationId)
      && (project.syncStatus === 'pending' || (project.syncStatus === 'conflict' && !state.projectConflicts[`${scope}|${id}`]));
  };
  let changed = false;
  const release = (id: string) => { const project = byId.get(id)!; byId.set(id, { ...project, proposalLink: { ...project.proposalLink!, parentId: null } }); changed = true; };
  const linked = state.projects.filter((project) => project.proposalLink?.parentId && releasable(project.id)).map((project) => project.id);

  const age = (id: string) => Date.parse(byId.get(id)!.createdAt) || Infinity;
  for (const start of linked) {
    const path = [start];
    let cursor = parentOf(start);
    while (cursor && byId.has(cursor) && !path.includes(cursor)) { path.push(cursor); cursor = parentOf(cursor); }
    if (cursor === start) release(path.filter(releasable).reduce((oldest, id) => (age(id) < age(oldest) ? id : oldest)));
  }

  if (pulled) {
    const queued = new Set(state.projectDeletionQueue.filter((command) => command.scope === scope).map((command) => command.id));
    for (const start of linked) {
      const seen = new Set([start]);
      let cursor = parentOf(start);
      // Solo a través de las ya subidas: el enlace de un original que aún es un alta se suelta en él.
      while (cursor && !seen.has(cursor) && byId.has(cursor) && !isNew(byId.get(cursor)!)) { seen.add(cursor); cursor = parentOf(cursor); }
      if (cursor && !byId.has(cursor) && !queued.has(cursor)) release(start);
    }
  }
  return changed ? state.projects.map((project) => byId.get(project.id)!) : state.projects;
}
