/**
 * Qué propuestas pendientes esperan y por qué. Puro. Una propuesta espera a su carpeta (`folderHold`) y, si es variante, a su
 * original: la API rechaza un enlace a una propuesta que no tiene (`invalid_proposal_link`) y no hay nada que resolver a mano.
 */
import type { ProjectSimulation } from '../../types';
import type { SimulationStore } from '../types';
import { folderHold, type FolderHold } from '../../utils/folderConflicts';
import { featureScope } from '../../../shared/applicationFeatures';
import { ownsProject } from './projectReconciliation';

export interface UploadSpace { serverUrl: string; organizationId: string; userId: string }
type HoldState = Pick<SimulationStore, 'projects' | 'projectConflicts' | 'folderChanges' | 'folderDeletionQueue'>;

/** Sobre una foto del estado: `hold`, por qué espera una propuesta; `ready`, cuáles de un lote pueden ir juntas. */
export function uploadHolds(state: HoldState, { serverUrl, organizationId, userId }: UploadSpace) {
  const scope = featureScope(serverUrl, organizationId);
  let byId: Map<string, ProjectSimulation> | null = null;
  /** El original de una variante si el servidor aún no lo tiene. Uno que aquí no está lo decide la API. */
  const unsentParent = (project: ProjectSimulation): ProjectSimulation | null => {
    const parentId = project.proposalLink?.parentId;
    if (!parentId) return null;
    const parent = (byId ??= new Map(state.projects.map((item) => [item.id, item]))).get(parentId);
    const conflict = state.projectConflicts[`${scope}|${parentId}`];
    const confirmed = !parent || parent.syncStatus === 'synced' || !!parent.baseVersion || !!parent.pendingCanonicalAck || (conflict?.serverVersion ?? 0) >= 1
      // Borrada allí: la API admite el enlace que una variante ya subida tenía.
      || (conflict?.reason === 'deleted' && !!project.baseVersion);
    return confirmed ? null : parent;
  };
  const hold = (project: ProjectSimulation, seen: ReadonlySet<string> = new Set()): FolderHold | null => {
    const own = folderHold(project.folderId, state, userId);
    if (own) return own;
    const parent = unsentParent(project);
    if (!parent || seen.has(parent.id)) return null;
    if (parent.syncStatus !== 'pending' || !ownsProject(parent, serverUrl, organizationId)) return { reason: 'original', foreign: false };
    return hold(parent, new Set([...seen, project.id]));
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
  return { hold: (project: ProjectSimulation) => hold(project), ready };
}

/** ¿La puede soltar otra pasada de esta sesión? Lo de otra cuenta, o un original en conflicto, no: relanzar daría vueltas. */
export const isReleasable = (hold: FolderHold | null): boolean => !hold || (!hold.foreign && hold.reason !== 'original');
