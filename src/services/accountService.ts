/**
 * Cuenta propia en la API (`shared/accounts.ts`): `GET /api/bootstrap` (primera configuración: cuenta, empresa y funciones
 * en una respuesta) y `GET /api/me/profile`. Una API 2.17.1 no las tiene (404): quien llama sigue con lo de siempre.
 */
import { fetchWithIdleTimeout, fetchWithSessionRetry, SyncService, type TransportOptions } from './syncService';
import { parseAccountProfile } from '../features/session/knownAccount';
import type { AccountProfile } from '../../shared/accounts';
import type { CompanyProfile } from '../types';
import { isCompatibleFeatureSettings, managedFeatureKeys, normalizeFeatureSettings, type OrganizationFeaturePolicy } from '../../shared/applicationFeatures';

export interface AccountBootstrap {
  account: AccountProfile;
  /** Ausentes si no llegaron con la forma esperada: el paso correspondiente los pide por su ruta. */
  company?: { profile: Partial<CompanyProfile>; version: number };
  policy?: OrganizationFeaturePolicy;
}

async function getJson(serverUrl: string, token: string, path: string, options: TransportOptions, onStatus?: (status: number) => void): Promise<Record<string, any> | null> {
  const call = (signal?: AbortSignal) => fetchWithSessionRetry(`${SyncService.cleanUrl(serverUrl)}${path}`, { headers: { Authorization: `Bearer ${token}` }, ...(signal ? { signal } : {}) });
  try {
    const response = options.transport === 'idle' ? await fetchWithIdleTimeout(call, 'La descarga de la cuenta', options) : await call();
    if (!response.ok) { onStatus?.(response.status); return null; }
    const data = await response.json();
    // Con el cuerpo ya leído: un corte a mitad de la respuesta no es una respuesta.
    onStatus?.(response.status);
    return data?.success ? data : null;
  } catch {
    return null;
  }
}

export const AccountService = {
  /** `final`: la API contestó (con la ficha, o que no la tiene) y repetir no cambia nada; falso sin red o con un fallo pasajero. */
  profile: async (serverUrl: string, token: string): Promise<{ profile: AccountProfile | null; final: boolean }> => {
    let status = 0;
    const data = await getJson(serverUrl, token, '/api/me/profile', {}, (value) => { status = value; });
    return { profile: parseAccountProfile(data?.profile), final: (status >= 200 && status < 300) || status === 404 };
  },

  bootstrap: async (serverUrl: string, token: string, organizationId: string, options: TransportOptions = {}): Promise<AccountBootstrap | null> => {
    const data = await getJson(serverUrl, token, '/api/bootstrap', options);
    const account = parseAccountProfile(data?.account);
    if (!data || !account || data.organization?.id !== organizationId) return null;
    const { companyProfile, featurePolicy } = data;
    return {
      account,
      ...(companyProfile?.profile && typeof companyProfile.profile === 'object' && Number.isSafeInteger(companyProfile.version) ? { company: { profile: companyProfile.profile, version: companyProfile.version } } : {}),
      ...(Number.isSafeInteger(featurePolicy?.version) && featurePolicy.version >= 1 && isCompatibleFeatureSettings(featurePolicy.settings)
        ? { policy: { organizationId, version: featurePolicy.version, settings: normalizeFeatureSettings(featurePolicy.settings), managedFeatures: managedFeatureKeys(featurePolicy.settings) } } : {}),
    };
  },
};
