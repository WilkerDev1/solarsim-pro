/**
 * Cambios de la cuenta activa que el servidor aún no confirmó (puro): lo que se perdería de vista al cerrar sesión. Cuenta
 * solo lo propio del espacio activo; las propuestas `local_only` no son pendientes (no se suben). Un conflicto cuenta:
 * sigue sin llegar al servidor.
 */
import type { SimulationStore } from '../../store/types';
import { featureScope } from '../../../shared/applicationFeatures';
import { ownsProject } from '../../store/sync/projectReconciliation';
import { isForeignAnnex, manualAnnexKey, manualAnnexRegistry, type ManualAnnexRegistry } from '../../store/sync/manualAnnexRegistry';

export const PENDING_CATEGORIES = ['projects', 'clients', 'quotations', 'library', 'folders', 'equipment', 'prices', 'annexes'] as const;
export type PendingCategory = (typeof PENDING_CATEGORIES)[number];
export type PendingChanges = Record<PendingCategory, number> & { total: number };

const NOUNS: Record<PendingCategory, [string, string]> = {
  projects: ['propuesta', 'propuestas'],
  clients: ['cliente', 'clientes'],
  quotations: ['cotización', 'cotizaciones'],
  library: ['plantilla o firma', 'plantillas o firmas'],
  folders: ['carpeta', 'carpetas'],
  equipment: ['equipo del catálogo', 'equipos del catálogo'],
  prices: ['precio', 'precios'],
  annexes: ['anexo PDF', 'anexos PDF'],
};

type PendingState = Pick<SimulationStore, 'syncSettings' | 'projects' | 'projectDeletionQueue' | 'clientChanges' | 'clientDeletionQueue' | 'quotationChanges' | 'quotationDeletionQueue' | 'quotationLibrary' | 'folderChanges' | 'folderDeletionQueue' | 'equipmentChanges' | 'equipmentDeletionQueue' | 'pricePending'>;

export function pendingChanges(state: PendingState, registry: Pick<ManualAnnexRegistry, 'get'> = manualAnnexRegistry): PendingChanges {
  const counts = Object.fromEntries(PENDING_CATEGORIES.map((key) => [key, 0])) as Record<PendingCategory, number>;
  const { serverUrl, currentUser: user } = state.syncSettings;
  if (user) {
    const scope = featureScope(serverUrl, user.organizationId);
    const own = (entry: { ownerId?: string }) => !entry.ownerId || entry.ownerId === user.id;
    // Un registro cambiado y en la cola de borrado cuenta una vez.
    const records = (changes: Record<string, { ownerId?: string }>, deletions: readonly { id: string; ownerId?: string }[]) =>
      new Set([...Object.entries(changes ?? {}).filter(([, change]) => own(change)).map(([id]) => id), ...(deletions ?? []).filter(own).map((command) => command.id)]).size;
    const ownProjects = state.projects.filter((project) => ownsProject(project, serverUrl, user.organizationId));
    counts.projects = new Set([
      ...ownProjects.filter((project) => project.syncStatus === 'pending' || project.syncStatus === 'conflict').map((project) => project.id),
      ...state.projectDeletionQueue.filter((command) => command.scope === scope).map((command) => command.id),
    ]).size;
    counts.clients = records(state.clientChanges, state.clientDeletionQueue);
    counts.quotations = records(state.quotationChanges, state.quotationDeletionQueue);
    counts.library = [state.quotationLibrary?.templates, state.quotationLibrary?.signatures].reduce((sum, collection) => sum + (collection ? records(collection.changes, collection.deletions) : 0), 0);
    counts.folders = records(state.folderChanges, state.folderDeletionQueue);
    counts.equipment = new Set([
      ...Object.entries(state.equipmentChanges ?? {}).filter(([, change]) => change.scope === scope).map(([id]) => id),
      ...(state.equipmentDeletionQueue ?? []).filter((command) => command.scope === scope).map((command) => command.id),
    ]).size;
    const ownPrice = (entry: { scope: string; userId: string }) => entry.scope === scope && entry.userId === user.id;
    counts.prices = (state.pricePending?.observations ?? []).filter(ownPrice).length + (state.pricePending?.voids ?? []).filter(ownPrice).length;
    for (const project of ownProjects) {
      if (project.isDeleted) continue;
      for (const annex of project.customization?.attachedPdfs ?? []) {
        const entry = registry.get(manualAnnexKey(serverUrl, user.organizationId, project.id, annex.id));
        if ((entry?.status === 'pending' || entry?.status === 'uploading') && !isForeignAnnex(entry, user.id)) counts.annexes++;
      }
    }
  }
  return { ...counts, total: PENDING_CATEGORIES.reduce((sum, key) => sum + counts[key], 0) };
}

/** «3 propuestas, 1 cliente y 1 precio». */
export function pendingChangesText(pending: PendingChanges): string {
  const parts = PENDING_CATEGORIES.filter((key) => pending[key] > 0).map((key) => `${pending[key]} ${NOUNS[key][pending[key] === 1 ? 0 : 1]}`);
  return parts.length > 1 ? `${parts.slice(0, -1).join(', ')} y ${parts.at(-1)}` : parts[0] ?? '';
}

/** «1 cambio sin sincronizar» / «4 cambios sin sincronizar». */
export const pendingCountText = (total: number): string => `${total} ${total === 1 ? 'cambio' : 'cambios'} sin sincronizar`;
