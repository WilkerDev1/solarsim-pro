import { useSyncExternalStore } from 'react';
import { useSimulationStore } from '../../store/useSimulationStore';
import { getClientOutdated, isServerBlocked, subscribeClientOutdated } from '../../services/clientVersionGate';
import { SyncService } from '../../services/syncService';
import { cloudAccess, type CloudAccess, type CloudAccessContext } from './cloudAccess';

const subscribeOnline = (listener: () => void) => {
  if (typeof window === 'undefined') return () => undefined;
  window.addEventListener('online', listener);
  window.addEventListener('offline', listener);
  return () => { window.removeEventListener('online', listener); window.removeEventListener('offline', listener); };
};
const readOnline = () => (typeof navigator === 'undefined' ? true : navigator.onLine !== false);

/** Acceso a la nube con la sesión, la versión mínima y la conexión actuales (se vuelve a pintar si cambian). */
export function useCloudAccess(options: Pick<CloudAccessContext, 'write'> = {}): CloudAccess {
  const syncSettings = useSimulationStore((s) => s.syncSettings);
  useSyncExternalStore(subscribeClientOutdated, getClientOutdated, getClientOutdated);
  const online = useSyncExternalStore(subscribeOnline, readOnline, () => true);
  return cloudAccess(syncSettings, { outdated: isServerBlocked(SyncService.cleanUrl(syncSettings.serverUrl)), online, write: options.write });
}
