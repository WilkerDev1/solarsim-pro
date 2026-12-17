/**
 * Opciones para resolver el conflicto de una propuesta, en el orden en que se ofrecen. La misma regla para el diálogo
 * (`ConflictResolutionModal`) y para el store (`resolveConflict`), que rechaza lo que el diálogo no ofrece.
 *
 * - `deleted` (ya no está en la nube): solo guardarla como nueva.
 * - `proposal_locked` (un ADMIN la bloqueó, ADR 0016): usar la de la nube o guardar una copia; nunca sobrescribirla.
 * - Sin Propuestas = Editar (`readOnly`): solo usar la de la nube (no puede subir nada).
 */
export type ConflictChoice = 'fork' | 'accept_server' | 'keep_local';

export function conflictChoiceIds(reason: string | undefined, readOnly: boolean): ConflictChoice[] {
  if (reason === 'deleted') return readOnly ? [] : ['fork'];
  if (readOnly) return ['accept_server'];
  return reason === 'proposal_locked' ? ['fork', 'accept_server'] : ['fork', 'accept_server', 'keep_local'];
}
