import type { SyncSettings } from '../../types';

/**
 * Al abrir el catálogo de cotizaciones se sincroniza una vez si hay sesión con token y la sincronización automática está
 * encendida; el resto lo hacen solos cada edición (`syncQuotationsWithServer`) y el latido de 15 s, el foco y la vuelta
 * de la conexión (`syncProjectsWithServer`, en `App.tsx`). No hay botón manual.
 */
export function shouldSyncQuotationsOnOpen(settings: Pick<SyncSettings, 'authToken' | 'currentUser' | 'autoSyncEnabled'>): boolean {
  return Boolean(settings.authToken && settings.currentUser && settings.autoSyncEnabled);
}
