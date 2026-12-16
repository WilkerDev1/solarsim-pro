/**
 * Bloqueo de propuestas (ADR 0016). TypeScript puro: la API decide con `changesLockedContent` si una escritura de un
 * no-ADMIN sobre una propuesta bloqueada toca contenido protegido; el cliente lo usa para avisar antes de enviar.
 *
 * - Lo fija y lo quita solo un ADMIN (`authorizeProposal(subject, 'lock')`). Vive en columnas de `projects`, no en el
 *   documento: la API lo añade como `lock` al servirlo y descarta el `lock` que un cliente envíe.
 * - Bloqueada, solo un ADMIN cambia equipos, precios, consumo, tarifa, finanzas, textos y diseño, anexos, el `status`
 *   técnico o la papelera (`isDeleted`). Los demás con Propuestas = Editar siguen cambiando lo exento
 *   (`LOCK_EXEMPT_FIELDS`): seguimiento comercial, cliente del directorio, carpeta y grupo de versiones.
 * - Sellos y metadatos técnicos (versión, fechas, autoría, estado de sincronización, el propio `lock`) nunca cuentan:
 *   el contenido comparable es el del historial (`historyContent`).
 */
import { historyContentEqual } from './projectHistory.js';

/** Who locked a proposal and when (`projects.locked_at`, `locked_by_id`, `locked_by_name`). */
export interface ProposalLock {
  /** ISO instant. */
  lockedAt: string;
  lockedById: string;
  lockedByName: string;
}

/** Top-level fields a non-ADMIN may still change on a locked proposal. */
export const LOCK_EXEMPT_FIELDS = Object.freeze(['commercial', 'clientId', 'folderId', 'proposalLink'] as const);
export type LockExemptField = (typeof LOCK_EXEMPT_FIELDS)[number];

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const filled = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;

/** A well-formed lock (all three fields filled). */
export function isProposalLock(value: unknown): value is ProposalLock {
  return isObject(value) && filled(value.lockedAt) && filled(value.lockedById) && filled(value.lockedByName);
}

/** The document without the exempt fields; `isDeleted` stays (the trash is protected). */
function lockedContent(project: unknown): Record<string, unknown> {
  if (!isObject(project)) return {};
  const content = { ...project };
  for (const field of LOCK_EXEMPT_FIELDS) delete content[field];
  return content;
}

/**
 * Does going from `before` to `after` change what a lock protects? A missing `before` (a new document) always does.
 * Only exempt fields, stamps or technical metadata changing → false. `isDeleted` changing → true.
 */
export function changesLockedContent(before: unknown, after: unknown): boolean {
  if (!isObject(before)) return true;
  return !historyContentEqual(lockedContent(before), lockedContent(after));
}
