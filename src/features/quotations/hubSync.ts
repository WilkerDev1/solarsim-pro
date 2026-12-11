import type { SimulationState } from '../../store/types';
import type { SyncSettings } from '../../types';

/**
 * Al abrir el catálogo de cotizaciones se sincroniza una vez si hay sesión con token y la sincronización automática está
 * encendida; el resto lo hacen solos cada edición (`syncQuotationsWithServer`) y el latido de 15 s, el foco y la vuelta
 * de la conexión (`syncProjectsWithServer`, en `App.tsx`). No hay botón manual.
 */
export function shouldSyncQuotationsOnOpen(settings: Pick<SyncSettings, 'authToken' | 'currentUser' | 'autoSyncEnabled'>): boolean {
  return Boolean(settings.authToken && settings.currentUser && settings.autoSyncEnabled);
}

/**
 * Sincronización al abrir el catálogo. Si la sincronización global ya está en marcha (arranque, latido) no hace nada: esa
 * pasada incluye las cotizaciones. Si hay una pasada de cotizaciones en curso, se une a ella sin repetirla. Devuelve la
 * promesa de la pasada, o `null` si no se sincroniza.
 */
export function syncQuotationsOnOpen(
  state: Pick<SimulationState, 'syncSettings' | 'isSyncing' | 'syncQuotationsWithServer'>,
): Promise<{ success: boolean; message: string }> | null {
  if (!shouldSyncQuotationsOnOpen(state.syncSettings) || state.isSyncing) return null;
  return state.syncQuotationsWithServer({ joinRunning: true });
}
