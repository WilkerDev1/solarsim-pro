import { apiFetch, type TransportOptions } from './syncService';
import { isCompatibleFeatureSettings, managedFeatureKeys, normalizeFeatureSettings, type ApplicationFeatureSettings, type OrganizationFeaturePolicy } from '../../shared/applicationFeatures';

export async function requestFeaturePolicy(serverUrl: string, authToken: string, organizationId: string, change?: { settings: Partial<ApplicationFeatureSettings>; baseVersion: number }, options: TransportOptions = {}): Promise<OrganizationFeaturePolicy> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);
  try {
    // Primera configuración: por inactividad, como el resto de pasos críticos; si no, 8 s.
    const response = await apiFetch(serverUrl, authToken, '/api/organization/features', {
      method: change ? 'PATCH' : 'GET', body: change, label: 'La consulta de funciones', options: change ? {} : options, signal: controller.signal,
    });
    if (!response.ok) {
      const known: Record<number, string> = {
        404: 'Este servidor todavía no admite la configuración de funciones. Actualiza el backend para gestionarla.',
        409: 'Otro administrador modificó esta configuración. Actualiza antes de guardar.',
        403: 'Solo un administrador puede cambiar las funciones de la organización.',
      };
      throw new Error(known[response.status] ?? `No se pudo consultar la configuración (HTTP ${response.status}).`);
    }
    const policy = await response.json() as OrganizationFeaturePolicy;
    if (policy.organizationId !== organizationId || !Number.isSafeInteger(policy.version) || policy.version < 1 || !isCompatibleFeatureSettings(policy.settings)) throw new Error('El servidor devolvió una configuración de funciones inválida.');
    // El servidor envía las claves que gestiona para la versión de este cliente: solo esas se pueden cambiar
    // (`managedFeatures`); las demás toman su valor por defecto para mostrarse.
    return { organizationId: policy.organizationId, version: policy.version, settings: normalizeFeatureSettings(policy.settings), managedFeatures: managedFeatureKeys(policy.settings) };
  } finally { clearTimeout(timeout); }
}
