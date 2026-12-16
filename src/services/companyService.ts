import { networkErrorMessage } from '../features/session/cloudAccess';
import type { CompanyProfile } from '../types';
import { apiFetch, type TransportOptions } from './syncService';

export interface CompanyResult {
  success: boolean;
  error?: string;
  /** Código HTTP; ausente si el servidor no respondió. */
  status?: number;
  organizationId?: string;
  profile?: Partial<CompanyProfile>;
  version?: number;
}

async function request(server: string, token: string, method: string, body?: unknown, options: TransportOptions = {}): Promise<CompanyResult> {
  try {
    // Primera configuración: el perfil trae los logos en base64 y se corta por inactividad, no a los 12 s.
    const response = await apiFetch(server, token, '/api/organization/profile', { method, body, label: 'La descarga de la empresa', options });
    const { status } = response;
    const data = await response.json().catch(() => null);
    if (response.ok && data?.success) return { ...data, status };
    return {
      success: false, status,
      error: status === 404 || status === 405
        ? 'Este servidor todavía no admite el perfil de la empresa. Se requiere actualizar la API.'
        : data?.error || `No se pudo completar la operación (HTTP ${status}).`,
    };
  } catch (error) {
    return { success: false, error: networkErrorMessage(error, 'No se pudo conectar al servidor.') };
  }
}

export const CompanyService = {
  profile: (server: string, token: string, options: TransportOptions = {}) => request(server, token, 'GET', undefined, options),
  saveProfile: (server: string, token: string, profile: Partial<CompanyProfile>, baseVersion: number) => request(server, token, 'PATCH', { profile, baseVersion }),
};
