import { ORGANIZATION_AI_KEY_PATH, isOrganizationAiKeyStatus, type OrganizationAiKeyStatus } from '../../shared/organizationAi';
import { networkErrorMessage } from '../features/session/cloudAccess';
import { fetchWithSessionRetry } from './syncService';

export interface AiKeySession { serverUrl: string; token: string; organizationId: string }

/** `unsupported`: API anterior a la 014. `current`: estado real que acompaña a un conflicto (409). */
export class AiKeyRequestError extends Error {
  constructor(message: string, readonly unsupported = false, readonly current?: OrganizationAiKeyStatus) {
    super(message);
    this.name = 'AiKeyRequestError';
  }
}

async function call(session: AiKeySession, method: 'GET' | 'PUT' | 'DELETE', path = '', body?: unknown): Promise<any> {
  let response: Response;
  try {
    response = await fetchWithSessionRetry(`${session.serverUrl.trim().replace(/\/+$/, '')}${ORGANIZATION_AI_KEY_PATH}${path}`, {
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
async function status(request: Promise<any>): Promise<OrganizationAiKeyStatus> {
  const data = await request;
  if (!isOrganizationAiKeyStatus(data)) throw new AiKeyRequestError('El servidor devolvió un estado de IA inválido.');
  const { organizationId, configured, version, last4, needsReentry } = data;
  return { organizationId, configured, version, ...(typeof last4 === 'string' ? { last4 } : {}), ...(needsReentry === true ? { needsReentry } : {}) };
}

export const OrganizationAiKeyService = {
  status: (session: AiKeySession) => status(call(session, 'GET')),
  save: (session: AiKeySession, apiKey: string, baseVersion: number) => status(call(session, 'PUT', '', { apiKey, baseVersion })),
  remove: (session: AiKeySession, baseVersion: number) => status(call(session, 'DELETE', `?baseVersion=${baseVersion}`)),
  /** Solo ADMIN. Quien la pide la guarda únicamente en el estado de su componente. */
  async reveal(session: AiKeySession): Promise<string> {
    const { apiKey } = await call(session, 'GET', '/reveal');
    if (typeof apiKey !== 'string' || !apiKey) throw new AiKeyRequestError('El servidor no devolvió la clave.');
    return apiKey;
  },
};
