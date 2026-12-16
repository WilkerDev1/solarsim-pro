/**
 * Bloqueo de propuestas en el cliente (ADR 0016, P7). Puro: lo que se decide y se muestra a partir del `lock` que sirve
 * la API. Quién puede qué lo dice siempre `authorizeProposal` (`shared/permissions.ts`); aquí solo se presenta.
 */
import { authorizeProposal, isAdministrator, type PermissionSubject } from '../../../shared/permissions';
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
  const editable = authorizeProposal(user, 'edit', { lock, isDeleted: false }).ok;
  const detail = editable && isAdministrator(user)
    ? 'Solo un administrador cambia equipos, precios, consumo, documento o estado técnico, o la manda a la papelera. Como administrador puedes editarla o desbloquearla.'
    : 'Solo un administrador cambia equipos, precios, consumo, documento o estado técnico, o la manda a la papelera. Puedes registrar seguimiento comercial y reportes, vincular el cliente, moverla de carpeta, exportar el PDF, publicar el enlace o crear una cotización.';
  return { title, detail, editable };
}
