import { isAdminRole } from '../../../shared/permissions';
import { ApplicationFeatureSettings, DEFAULT_FEATURE_SETTINGS, featureScope, normalizeFeatureSettings, OrganizationFeaturePolicy, pickFeatureSettings } from '../../../shared/applicationFeatures';
import { organizationManagedFeatures } from '../../features/application/featurePolicy';
import { requestFeaturePolicy } from '../../services/featurePolicyService';
import type { TransportOptions } from '../../services/syncService';
import { SimulationSlice } from '../types';

export interface FeatureSettingsSlice {
  localFeatureSettings: ApplicationFeatureSettings;
  organizationFeaturePolicies: Record<string, OrganizationFeaturePolicy>;
  featurePolicyRequest: { scope: string; status: 'loading' | 'saving' | 'ready' | 'error'; error?: string } | null;
  setLocalFeatureSettings: (settings: ApplicationFeatureSettings) => void;
  loadOrganizationFeaturePolicy: (options?: TransportOptions) => Promise<void>;
  saveOrganizationFeaturePolicy: (settings: ApplicationFeatureSettings) => Promise<void>;
}

export const createFeatureSettingsSlice: SimulationSlice<FeatureSettingsSlice> = (set, get) => {
  let requestSequence = 0;
  /** Consulta (no guardado) en vuelo: otra consulta del mismo espacio y sesión la reutiliza en vez de descartarla. */
  let inflightLoad: { key: string; promise: Promise<void> } | null = null;
  const request = async (settings?: ApplicationFeatureSettings, options: TransportOptions = {}) => {
    const { serverUrl, authToken, currentUser } = get().syncSettings;
    if (!currentUser || !authToken) return;
    const generation = get().sessionGeneration;
    const scope = featureScope(serverUrl, currentUser.organizationId);
    const sequence = ++requestSequence;
    const stillCurrent = () => {
      const session = get().syncSettings;
      return generation === get().sessionGeneration && sequence === requestSequence && session.currentUser?.id === currentUser.id && session.currentUser.organizationId === currentUser.organizationId && session.serverUrl === serverUrl && !!session.authToken && options.stillWriter?.() !== false;
    };
    const mine: FeatureSettingsSlice['featurePolicyRequest'] = { scope, status: settings ? 'saving' : 'loading' };
    set({ featurePolicyRequest: mine });
    /** Petición cancelada (cerrojo o sesión): suelta su indicador solo si sigue siendo el suyo. */
    const release = () => { if (get().featurePolicyRequest === mine) set({ featurePolicyRequest: null }); };
    try {
      const confirmed = get().organizationFeaturePolicies[scope];
      if (settings && !isAdminRole(currentUser.role)) throw new Error('Solo un administrador puede cambiar esta configuración.');
      if (settings && !confirmed) throw new Error('Consulta primero la configuración del servidor.');
      const policy = await requestFeaturePolicy(serverUrl, authToken, currentUser.organizationId, settings ? { settings: pickFeatureSettings(normalizeFeatureSettings(settings), organizationManagedFeatures(confirmed)), baseVersion: confirmed.version } : undefined, options);
      if (!stillCurrent()) return release();
      set((state) => ({ organizationFeaturePolicies: { ...state.organizationFeaturePolicies, [scope]: policy }, featurePolicyRequest: { scope, status: 'ready' } }));
    } catch (error) {
      if (!stillCurrent()) return release();
      set({ featurePolicyRequest: { scope, status: 'error', error: error instanceof Error ? error.message : 'No se pudo consultar la configuración.' } });
    }
  };
  return {
    localFeatureSettings: { ...DEFAULT_FEATURE_SETTINGS }, organizationFeaturePolicies: {}, featurePolicyRequest: null,
    setLocalFeatureSettings: (settings) => {
      if (!get().syncSettings.currentUser) set({ localFeatureSettings: normalizeFeatureSettings(settings) });
    },
    // Dos consultas a la vez (p. ej. el paso «Funciones» de la puerta y la validación tras hidratar) comparten la
    // petición: si la segunda reemplazara a la primera, el paso que espera la suya fallaría sin motivo.
    loadOrganizationFeaturePolicy: (options) => {
      const { serverUrl, currentUser, authToken } = get().syncSettings;
      const key = `${get().sessionGeneration}|${currentUser ? featureScope(serverUrl, currentUser.organizationId) : ''}|${authToken ?? ''}`;
      if (inflightLoad?.key === key && get().featurePolicyRequest?.status === 'loading') return inflightLoad.promise;
      const promise = request(undefined, options).finally(() => { if (inflightLoad?.promise === promise) inflightLoad = null; });
      inflightLoad = { key, promise };
      return promise;
    },
    saveOrganizationFeaturePolicy: (settings) => request(settings),
  };
};
