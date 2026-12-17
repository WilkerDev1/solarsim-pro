import { authorizeProposal, type PermissionSubject } from '../../../../shared/permissions';
import type { ProjectSimulation } from '../../../types';

export { documentTextContextFor, buildDocumentTextContext } from '../../../utils/documentTextContext';

/** 'view' = vista previa, 'edit' = edición en vivo, 'export' = captura para PDF (sin cromo). */
export type DocumentEditorMode = 'view' | 'edit' | 'export';

/**
 * Quién puede editar el documento: Propuestas = Editar (o modo local), nunca una propuesta en papelera, con un conflicto
 * de sincronización pendiente o bloqueada por un ADMIN si la cuenta no lo es (ADR 0016: el editor queda en solo lectura).
 */
export function canEditDocument({ project, user }: { project: Pick<ProjectSimulation, 'isDeleted' | 'syncStatus' | 'lock'>; user: PermissionSubject | null | undefined }): boolean {
  return authorizeProposal(user, 'edit', { isDeleted: !!project.isDeleted, lock: project.lock }).ok && project.syncStatus !== 'conflict';
}
