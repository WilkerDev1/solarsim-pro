import { collectionApi, jsonTransport } from './apiClient';
import type { ProjectFolder } from '../types/folder';

/** HTTP adapter for the proposal folders (`/api/folders`). */
export const FolderSyncService = {
  transport: jsonTransport('/api/folders', 'La descarga de carpetas'),
  ...collectionApi<ProjectFolder>('folders', 'folder', {
    unsupported: 'El servidor no admite sincronización de carpetas.', save: 'No se pudo guardar la carpeta.', remove: 'No se pudo eliminar la carpeta.',
  }),
};
