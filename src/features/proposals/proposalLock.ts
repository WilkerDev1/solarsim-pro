/**
 * Bloqueo de propuestas en el cliente (ADR 0016, P7). Puro: lo que se decide y se muestra a partir del `lock` que sirve
 * la API. Quién puede qué lo dice siempre `authorizeProposal` (`shared/permissions.ts`); aquí solo se presenta.
 */
import { authorizeProposal, isAdministrator, type ProposalAction, type PermissionSubject } from '../../../shared/permissions';
import { isProposalLock, type ProposalLock } from '../../../shared/projectLock';
import type { ProjectSimulation } from '../../types';

/** El bloqueo de la propuesta, si es válido. */
export const proposalLockOf = (project: Pick<ProjectSimulation, 'lock'> | null | undefined): ProposalLock | null =>
  project && isProposalLock(project.lock) ? project.lock : null;

/** Una copia (duplicar, bifurcar, importar, copia local) nunca hereda el bloqueo: sin la clave, no con `undefined`. */
export function withoutLock<T extends { lock?: unknown }>(project: T): Omit<T, 'lock'> {
  if (!('lock' in project)) return project;
  const { lock: _lock, ...rest } = project;
  return rest;
}

const lockDate = (iso: string) => {
  const date = new Date(iso);
  return Number.isFinite(date.getTime()) ? date.toLocaleDateString('es-DO', { day: '2-digit', month: '2-digit', year: 'numeric' }) : '';
};

export interface ProposalLockNotice {
  /** «Bloqueada por Ana el 16/12/2026». */
  title: string;
  /** Qué sigue permitido (va en el ⓘ, nunca en una caja grande). */
  detail: string;
  /** ¿Puede esta cuenta cambiar el contenido? (solo un ADMIN, o el modo local). */
  editable: boolean;
}

/** Aviso discreto del bloqueo para esta cuenta, o `null` si la propuesta no está bloqueada. */
export function proposalLockNotice(project: Pick<ProjectSimulation, 'lock' | 'isDeleted'>, user: PermissionSubject | null | undefined): ProposalLockNotice | null {
  const lock = proposalLockOf(project);
  if (!lock) return null;
  const date = lockDate(lock.lockedAt);
  const title = `Bloqueada por ${lock.lockedByName}${date ? ` el ${date}` : ''}`;
  const allowed = (action: ProposalAction) => authorizeProposal(user, action, project).ok;
  const editable = allowed('edit');
  const actions = [
    allowed('commercial') && 'registrar seguimiento comercial y reportes',
    allowed('linkClient') && 'vincular el cliente',
    allowed('organize') && 'moverla de carpeta',
    allowed('export') && 'exportar el PDF',
    allowed('share') && 'publicar el enlace',
    allowed('createQuotation') && 'crear una cotización',
  ].filter((label): label is string => typeof label === 'string');
  const restriction = 'Solo un administrador puede editar el contenido, cambiar el estado técnico o mandar la propuesta a la papelera.';
  const detail = editable && isAdministrator(user)
    ? restriction + ' Como administrador puedes editarla o desbloquearla.'
    : actions.length ? restriction + ' Puedes ' + new Intl.ListFormat('es').format(actions) + '.' : restriction;
  return { title, detail, editable };
}
