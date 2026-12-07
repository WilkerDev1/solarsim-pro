// Transporte del adaptador hacia el proxy de la API (ADR 0014): el SDK habla como siempre y este `fetch` cambia la
// autenticación (sesión en vez de clave) y da forma de error de Google a lo que responda la API fuera del proxy.
import { AI_PROXY_REASONS, GEMINI_PROXY_BASE, geminiErrorBody, type AiProxyReason } from '../../../shared/organizationAi';
import { fetchWithSessionRetry } from '../syncService';
import { LlmError } from './errors';
import type { GeminiLlmClientOptions } from './geminiAdapter';
import type { LlmFetch } from './types';

export interface OrganizationProxySession {
  serverUrl: string;
  /** La cuenta es ADMIN: los avisos sobre la clave la llevan a Ajustes → IA en vez de a «pide a un administrador». */
  admin: boolean;
  /** Token vigente de la cuenta con la que se creó el cliente; `null` si expiró o si la sesión es otra. */
  token(): string | null;
  /** La organización ya no tiene clave utilizable (o la API no tiene proxy): hay que volver a consultar el estado. */
  onKeyUnavailable(): void;
}

const failure = (status: number, reason: AiProxyReason, message: string) =>
  Response.json(geminiErrorBody(status, 'FAILED_PRECONDITION', message, [reason]), { status });

/** Respuesta de error que no escribió el proxy (sesión, versión, API anterior, túnel) → forma de Google con su motivo. */
async function shapeError(response: Response): Promise<Response> {
  const body = await response.clone().json().catch(() => null);
  if (body?.error && typeof body.error === 'object') return response;
  const message = typeof body?.error === 'string' ? body.error : '';
  if (response.status === 401) {
    // La renovación falló por la red o el servidor: no demuestra que la sesión haya caducado.
    return response.headers.get('x-solarsim-session-status') === 'unavailable'
      ? failure(503, AI_PROXY_REASONS.sessionUnavailable, 'No se pudo renovar la sesión. Revisa la conexión y vuelve a intentarlo.')
      : failure(401, AI_PROXY_REASONS.sessionExpired, message);
  }
  if (response.status === 426) return failure(426, AI_PROXY_REASONS.clientOutdated, message);
  if (response.status === 404) return failure(404, AI_PROXY_REASONS.proxyUnsupported, message);
  return Response.json(geminiErrorBody(response.status, 'UNKNOWN', message || `El servidor respondió HTTP ${response.status}.`), { status: response.status });
}

export function organizationProxyFetch(session: OrganizationProxySession): LlmFetch {
  return async (input, init) => {
    const token = session.token();
    if (!token) return failure(401, AI_PROXY_REASONS.sessionExpired, '');
    // Solo sesión y tipo de contenido: ni la clave ficticia ni las cabeceras del SDK (que además no pasarían el CORS).
    const response = await fetchWithSessionRetry(String(input instanceof Request ? input.url : input), {
      method: init?.method,
      body: init?.body,
      signal: init?.signal,
      headers: { Authorization: `Bearer ${token}`, ...(init?.body ? { 'Content-Type': 'application/json' } : {}) },
    });
    return response.ok ? response : shapeError(response);
  };
}

/** Error del puerto con el texto que corresponde a quien usa la clave de su organización. */
export function describeProxyError(error: LlmError, session: Pick<OrganizationProxySession, 'admin' | 'onKeyUnavailable'>): LlmError {
  const rewrite = (kind: LlmError['kind'], message: string) => new LlmError(kind, { status: error.status, message, cause: error });
  const has = (reason: AiProxyReason) => error.reasons.includes(reason);
  const ask = (admin: string, member: string) => (session.admin ? admin : member);
  if (has(AI_PROXY_REASONS.keyRejected))
    return rewrite('organization_key', `Google rechazó la clave de IA de la organización. ${ask('Revísala en Ajustes → IA.', 'Pide a un administrador que la revise.')}`);
  if (has(AI_PROXY_REASONS.keyMissing) || has(AI_PROXY_REASONS.proxyUnsupported)) {
    session.onKeyUnavailable();
    return rewrite('organization_key', `La organización no tiene una clave de IA disponible. ${ask('Configúrala en Ajustes → IA.', 'Pide a un administrador que la configure.')}`);
  }
  if (has(AI_PROXY_REASONS.sessionUnavailable) || has(AI_PROXY_REASONS.busy) || has(AI_PROXY_REASONS.clientOutdated))
    return rewrite(has(AI_PROXY_REASONS.busy) ? 'rate_limited' : has(AI_PROXY_REASONS.clientOutdated) ? 'bad_request' : 'network', error.serverMessage || error.message);
  if (error.kind === 'network') return rewrite('network', 'No hay conexión con el servidor de la organización. Revisa tu conexión a internet.');
  return error;
}

export function organizationProxyOptions(session: OrganizationProxySession): GeminiLlmClientOptions {
  return {
    // El SDK exige una; `organizationProxyFetch` nunca la envía.
    apiKey: 'organization-proxy',
    baseUrl: `${session.serverUrl.trim().replace(/\/+$/, '')}${GEMINI_PROXY_BASE}`,
    fetch: organizationProxyFetch(session),
    // El túnel corta a los ~100 s una respuesta sin bytes; en streaming el proxy manda latidos.
    streamOnly: true,
    mapError: (error) => describeProxyError(error, session),
  };
}
