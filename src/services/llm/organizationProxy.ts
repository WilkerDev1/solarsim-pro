// Transporte de los adaptadores hacia el proxy de la API (ADR 0014): cada SDK habla como siempre y este `fetch` cambia la
// autenticación (sesión en vez de clave) y da la forma de error del proveedor a lo que responda la API fuera del proxy.
import { AI_PROXY_REASONS, ANTHROPIC_PROXY_BASE, GEMINI_PROXY_BASE, anthropicErrorBody, geminiErrorBody, type AiProvider, type AiProxyReason } from '../../../shared/organizationAi';
import { fetchWithSessionRetry } from '../syncService';
import type { AnthropicLlmClientOptions } from './anthropicAdapter';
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

const failure = (provider: AiProvider, status: number, message: string, reason?: AiProxyReason) =>
  Response.json(
    provider === 'anthropic'
      ? anthropicErrorBody('api_error', message, reason)
      : geminiErrorBody(status, reason ? 'FAILED_PRECONDITION' : 'UNKNOWN', message, reason ? [reason] : []),
    { status },
  );

/** Respuesta de error que no escribió el proxy (sesión, versión, API anterior, túnel) → forma del proveedor con su motivo. */
async function shapeError(provider: AiProvider, response: Response): Promise<Response> {
  const body = await response.clone().json().catch(() => null);
  if (body?.error && typeof body.error === 'object') return response;
  const message = typeof body?.error === 'string' ? body.error : '';
  if (response.status === 401) {
    // La renovación falló por la red o el servidor: no demuestra que la sesión haya caducado.
    return response.headers.get('x-solarsim-session-status') === 'unavailable'
      ? failure(provider, 503, 'No se pudo renovar la sesión. Revisa la conexión y vuelve a intentarlo.', AI_PROXY_REASONS.sessionUnavailable)
      : failure(provider, 401, message, AI_PROXY_REASONS.sessionExpired);
  }
  if (response.status === 426) return failure(provider, 426, message, AI_PROXY_REASONS.clientOutdated);
  if (response.status === 404) return failure(provider, 404, message, AI_PROXY_REASONS.proxyUnsupported);
  return failure(provider, response.status, message || `El servidor respondió HTTP ${response.status}.`);
}

/** `forwarded`: las únicas cabeceras del SDK que pasan. */
function proxyFetch(session: OrganizationProxySession, provider: AiProvider, forwarded: readonly string[]): LlmFetch {
  return async (input, init) => {
    const token = session.token();
    if (!token) return failure(provider, 401, '', AI_PROXY_REASONS.sessionExpired);
    // Sesión, tipo de contenido y `forwarded`: ni la clave ficticia ni el resto de cabeceras del SDK (que además no pasarían el CORS).
    const sent = new Headers(init?.headers);
    const kept = forwarded.flatMap((name) => { const value = sent.get(name); return value ? [[name, value]] : []; });
    const response = await fetchWithSessionRetry(String(input instanceof Request ? input.url : input), {
      method: init?.method,
      body: init?.body,
      signal: init?.signal,
      headers: { ...Object.fromEntries(kept), Authorization: `Bearer ${token}`, ...(init?.body ? { 'Content-Type': 'application/json' } : {}) },
    });
    return response.ok ? response : shapeError(provider, response);
  };
}

export const organizationProxyFetch = (session: OrganizationProxySession): LlmFetch => proxyFetch(session, 'gemini', []);
/** La versión de la API la decide el SDK: sin reenviarla, el servidor usaría la suya y cambiaría el formato de la respuesta. */
export const anthropicOrganizationProxyFetch = (session: OrganizationProxySession): LlmFetch => proxyFetch(session, 'anthropic', ['anthropic-version', 'anthropic-beta']);

/** Error del puerto con el texto que corresponde a quien usa la clave de su organización. */
export function describeProxyError(error: LlmError, session: Pick<OrganizationProxySession, 'admin' | 'onKeyUnavailable'>, provider: AiProvider = 'gemini'): LlmError {
  const company = provider === 'anthropic' ? 'Anthropic' : 'Google';
  const rewrite = (kind: LlmError['kind'], message: string) => new LlmError(kind, { provider, status: error.status, message, cause: error });
  const has = (reason: AiProxyReason) => error.reasons.includes(reason);
  const ask = (admin: string, member: string) => (session.admin ? admin : member);
  if (has(AI_PROXY_REASONS.keyRejected))
    return rewrite('organization_key', `${company} rechazó la clave de IA de la organización. ${ask('Revísala en Ajustes → IA.', 'Pide a un administrador que la revise.')}`);
  if (has(AI_PROXY_REASONS.keyMissing) || has(AI_PROXY_REASONS.proxyUnsupported)) {
    session.onKeyUnavailable();
    return rewrite('organization_key', `La organización no tiene una clave de IA de ${company} disponible. ${ask('Configúrala en Ajustes → IA.', 'Pide a un administrador que la configure.')}`);
  }
  if (has(AI_PROXY_REASONS.sessionUnavailable) || has(AI_PROXY_REASONS.busy) || has(AI_PROXY_REASONS.clientOutdated))
    return rewrite(has(AI_PROXY_REASONS.busy) ? 'rate_limited' : has(AI_PROXY_REASONS.clientOutdated) ? 'bad_request' : 'network', error.serverMessage || error.message);
  if (error.kind === 'network') return rewrite('network', 'No hay conexión con el servidor de la organización. Revisa tu conexión a internet.');
  return error;
}

/** Lo común a los dos SDK. */
const proxyOptions = (session: OrganizationProxySession, provider: AiProvider, base: string) => ({
  // El SDK exige una; `proxyFetch` nunca la envía.
  apiKey: 'organization-proxy',
  baseUrl: `${session.serverUrl.trim().replace(/\/+$/, '')}${base}`,
  // El túnel corta a los ~100 s una respuesta sin bytes; en streaming el proxy manda latidos.
  streamOnly: true,
  mapError: (error: LlmError) => describeProxyError(error, session, provider),
});

export const organizationProxyOptions = (session: OrganizationProxySession): GeminiLlmClientOptions =>
  ({ ...proxyOptions(session, 'gemini', GEMINI_PROXY_BASE), fetch: organizationProxyFetch(session) });

export const anthropicOrganizationProxyOptions = (session: OrganizationProxySession): AnthropicLlmClientOptions =>
  ({ ...proxyOptions(session, 'anthropic', ANTHROPIC_PROXY_BASE), fetch: anthropicOrganizationProxyFetch(session) });
