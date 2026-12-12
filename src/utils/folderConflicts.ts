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
