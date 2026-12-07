import { AI_PROVIDERS, DEFAULT_AI_PROVIDER, ORGANIZATION_AI_KEYS_PATH, isOrganizationAiKeyStatus, organizationAiKeyPath, type AiProvider, type OrganizationAiKeyStatus } from '../../shared/organizationAi';
import { networkErrorMessage } from '../features/session/cloudAccess';
import { fetchWithSessionRetry } from './syncService';

export interface AiKeySession { serverUrl: string; token: string; organizationId: string }

/** `unsupported`: API sin claves de IA por proveedor. `current`: estado real que acompaña a un conflicto (409). */
export class AiKeyRequestError extends Error {
  constructor(message: string, readonly unsupported = false, readonly current?: OrganizationAiKeyStatus) {
    super(message);
    this.name = 'AiKeyRequestError';
  }
}

async function call(session: AiKeySession, method: 'GET' | 'PUT' | 'DELETE', path: string, body?: unknown): Promise<any> {
  let response: Response;
  try {
    response = await fetchWithSessionRetry(`${session.serverUrl.trim().replace(/\/+$/, '')}${path}`, {
      method,
      cache: 'no-store',
      headers: { Authorization: `Bearer ${session.token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(8000),
    });
  } catch (error) {
    throw new AiKeyRequestError(networkErrorMessage(error, 'No se pudo conectar con el servidor.'));
  }
  const data = await response.json().catch(() => null);
  const current = isOrganizationAiKeyStatus(data?.current) && data.current.organizationId === session.organizationId ? data.current : undefined;
  if (!response.ok) throw new AiKeyRequestError(typeof data?.error === 'string' ? data.error : `El servidor respondió HTTP ${response.status}.`, response.status === 404, current);
  // Una respuesta de otra organización (cambio de sesión a mitad) nunca se aplica.
  if (data?.organizationId !== session.organizationId) throw new AiKeyRequestError('El servidor devolvió un estado de IA inválido.');
  return data;
}
/** Solo los campos conocidos, y solo si el estado es de la organización y del proveedor que se pidieron. */
function statusOf(session: AiKeySession, provider: AiProvider, data: unknown): OrganizationAiKeyStatus {
  if (!isOrganizationAiKeyStatus(data) || data.provider !== provider || data.organizationId !== session.organizationId) throw new AiKeyRequestError('El servidor devolvió un estado de IA inválido.');
  const { organizationId, configured, version, last4, needsReentry } = data;
  return { organizationId, provider, configured, version, ...(typeof last4 === 'string' ? { last4 } : {}), ...(needsReentry === true ? { needsReentry } : {}) };
}

export const OrganizationAiKeyService = {
  /** Estado de todos los proveedores en una sola consulta. */
  async statusAll(session: AiKeySession): Promise<Record<AiProvider, OrganizationAiKeyStatus>> {
    const { providers } = await call(session, 'GET', ORGANIZATION_AI_KEYS_PATH);
    return Object.fromEntries(AI_PROVIDERS.map((provider) => [provider, statusOf(session, provider, providers?.[provider])])) as Record<AiProvider, OrganizationAiKeyStatus>;
  },
  async save(session: AiKeySession, apiKey: string, baseVersion: number, provider: AiProvider = DEFAULT_AI_PROVIDER): Promise<OrganizationAiKeyStatus> {
    return statusOf(session, provider, await call(session, 'PUT', organizationAiKeyPath(provider), { apiKey, baseVersion }));
  },
  async remove(session: AiKeySession, baseVersion: number, provider: AiProvider = DEFAULT_AI_PROVIDER): Promise<OrganizationAiKeyStatus> {
    return statusOf(session, provider, await call(session, 'DELETE', `${organizationAiKeyPath(provider)}?baseVersion=${baseVersion}`));
  },
  /** Solo ADMIN. Quien la pide la guarda únicamente en el estado de su componente. */
  async reveal(session: AiKeySession, provider: AiProvider = DEFAULT_AI_PROVIDER): Promise<string> {
    const { apiKey } = await call(session, 'GET', `${organizationAiKeyPath(provider)}/reveal`);
    if (typeof apiKey !== 'string' || !apiKey) throw new AiKeyRequestError('El servidor no devolvió la clave.');
    return apiKey;
  },
};
