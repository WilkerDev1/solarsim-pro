import type { FolderSlice } from '../store/types';

type FolderChange = FolderSlice['folderChanges'][string];

/**
 * Conflicto sin resolver (cambiada o borrada en el servidor) de una edición que hizo otra cuenta en este equipo: solo esa
 * cuenta decide. Editar, eliminar o resolver la carpeta desde aquí destruiría su trabajo sin enviar.
 */
export const isForeignFolderConflict = (change: FolderChange | undefined, userId: string | undefined): boolean =>
  !!change && !!(change.serverFolder || change.serverDeleted) && !!change.ownerId && change.ownerId !== userId;

/** Carpetas que admiten propuestas y cotizaciones: una borrada en el servidor conserva un id que la API rechaza. */
export const folderMoveTargets = <T extends { id: string }>(folders: readonly T[], changes: Record<string, FolderChange>): T[] =>
  folders.filter((folder) => !changes[folder.id]?.serverDeleted);

export const FOREIGN_FOLDER_CONFLICT_TEXT =
  'Otra cuenta tiene cambios sin resolver en esta carpeta. Solo esa cuenta puede editarla, eliminarla o resolver el conflicto.';
export const FOREIGN_FOLDER_CONFLICT_ADMIN_TEXT = `${FOREIGN_FOLDER_CONFLICT_TEXT} Como administrador puedes descartar sus cambios.`;

/**
 * Por qué una propuesta espera a su carpeta, y si lo que falta por enviar es de otra cuenta de este equipo. `original`: una
 * variante cuyo original no llegó al servidor por un conflicto; `trashed`: variante nueva con su original en la papelera
 * (`store/sync/proposalHold.ts`).
 */
export interface FolderHold { reason: 'missing' | 'deleting' | 'original' | 'trashed'; foreign: boolean }

/** El servidor no tiene la carpeta: alta sin subir o ya borrada allí. Una edición o un conflicto de versión no cuentan. */
export const isFolderMissing = (change: FolderChange | undefined): boolean =>
  !!change && !!(change.serverDeleted || (change.baseVersion === 0 && !change.serverFolder));

/**
 * ¿Debe esperar la propuesta a su carpeta? Solo si el servidor aún no la tiene (alta sin subir o ya borrada allí) o si hay
 * un borrado de ella en cola. Una edición o un conflicto de versión, propio o ajeno, no la retiene: la carpeta existe.
 */
export function folderHold(folderId: string | undefined, state: Pick<FolderSlice, 'folderChanges' | 'folderDeletionQueue'>, userId: string | undefined): FolderHold | null {
  if (!folderId) return null;
  const foreign = (ownerId: string | undefined) => !!ownerId && ownerId !== userId;
  const deletion = state.folderDeletionQueue.find((command) => command.id === folderId);
  if (deletion) return { reason: 'deleting', foreign: foreign(deletion.ownerId) };
  const change = state.folderChanges[folderId];
  return isFolderMissing(change) ? { reason: 'missing', foreign: foreign(change.ownerId) } : null;
}

/** Cuántas propuestas se quedaron sin subir y por qué; `null` sin retenidas. */
export function heldProposalsText(holds: readonly FolderHold[]): string | null {
  if (!holds.length) return null;
  const foreign = holds.filter((hold) => hold.foreign);
  const originals = holds.filter((hold) => hold.reason === 'original');
  const trashed = holds.filter((hold) => hold.reason === 'trashed');
  const ownFolder = holds.length > foreign.length + originals.length + trashed.length;
  const causes = [
    ...(foreign.some((hold) => hold.reason === 'missing') ? ['su carpeta tiene cambios sin enviar de otra cuenta de este equipo y aún no está en el servidor'] : []),
    ...(foreign.some((hold) => hold.reason === 'deleting') ? ['otra cuenta de este equipo eliminó su carpeta y ese borrado aún no se ha enviado'] : []),
    ...(originals.length ? ['su propuesta original no se ha podido subir'] : []),
    ...(trashed.length ? ['su propuesta original está en la papelera'] : []),
    ...(ownFolder ? ['su carpeta aún tiene cambios tuyos por enviar'] : []),
  ];
  return `${holds.length} propuesta(s) sin subir: ${causes.join('; ')}. ${foreign.length ? 'Entra con esa cuenta o mueve la propuesta a otra carpeta para subirla.' : ownFolder ? 'Vuelve a sincronizar.' : originals.length ? 'Revisa primero la original.' : 'Restáurala para subirlas, o quítales la propuesta principal.'}`;
}
