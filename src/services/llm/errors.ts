import { AI_PROXY_REASONS, type AiProvider } from '../../../shared/organizationAi';
import type { LlmFinishReason } from './types';

/**
 * Errores tipados del puerto. La política (reintentos, modelo de reserva, plazo global) la decide quien llama
 * mirando `kind`, nunca el adaptador.
 * - `cancelled`: la señal de quien llama se abortó; `reason` lleva su motivo.
 * - `timeout`: venció nuestro plazo del intento.
 * - `rate_limited` (429), `server` (5xx y 408 del servidor), `invalid_key` (401 o API_KEY_INVALID), `bad_request` (otro 4xx, 403 de permiso incluido,
 *   con el mensaje del servidor), `not_found` (404: modelo inexistente o retirado), `network` (sin respuesta HTTP).
 * - `malformed_response`: la respuesta no se pudo leer o no trae lo pedido (JSON inválido, salida truncada).
 * - `blocked`: la petición o la respuesta se bloqueó por seguridad.
 * - `session_expired` y `organization_key`: solo por el proxy de la organización (ADR 0014): la API no acepta la sesión
 *   (lo atiende el diálogo de reanudar sesión) o el proveedor no acepta la clave de la organización. Nunca `invalid_key`, que
 *   es la clave de este dispositivo.
 */
export type LlmErrorKind =
  | 'cancelled' | 'timeout' | 'rate_limited' | 'server' | 'invalid_key' | 'bad_request' | 'not_found' | 'network'
  | 'malformed_response' | 'blocked' | 'session_expired' | 'organization_key';

/** Nombre del proveedor en los mensajes. */
export const LLM_PROVIDER_NAMES: Readonly<Record<AiProvider, string>> = { gemini: 'Google Gemini', anthropic: 'Anthropic Claude' };

const messagesFor = (name: string): Record<LlmErrorKind, string> => ({
  cancelled: 'Solicitud cancelada.',
  timeout: `${name} tardó demasiado. Reintenta la solicitud.`,
  rate_limited: `${name} rechazó la solicitud por límite de uso o cuota. Espera un momento o revisa tu plan.`,
  server: `${name} no respondió temporalmente. Reintenta en unos minutos.`,
  invalid_key: `${name} rechazó la API Key. Revísala en Ajustes → IA.`,
  bad_request: `${name} rechazó la solicitud.`,
  not_found: `${name} no ofrece ese modelo. Elige otro en Ajustes → IA.`,
  network: `No se pudo conectar con ${name}. Revisa la conexión.`,
  malformed_response: `${name} devolvió una respuesta inválida. No se aplicaron datos parciales.`,
  blocked: `${name} bloqueó la solicitud por sus filtros de seguridad.`,
  session_expired: 'Tu sesión expiró por seguridad. Vuelve a iniciar sesión para seguir usando la IA; tu trabajo local se conserva.',
  organization_key: 'La clave de IA de la organización no está disponible. Pide a un administrador que la revise.',
});
const MESSAGES: Readonly<Record<AiProvider, Record<LlmErrorKind, string>>> = { gemini: messagesFor(LLM_PROVIDER_NAMES.gemini), anthropic: messagesFor(LLM_PROVIDER_NAMES.anthropic) };

export interface LlmErrorDetails {
  /** Proveedor que nombra el mensaje; por defecto Gemini. */
  provider?: AiProvider;
  status?: number;
  /** Mensaje que devolvió el servidor (sin la clave: la clave nunca viaja en la URL ni en el cuerpo). */
  serverMessage?: string;
  /** Motivo de la cancelación de quien llama (`signal.reason`). */
  reason?: unknown;
  finishReason?: LlmFinishReason;
  blockReason?: string;
  /** `malformed_response` de una salida estructurada sin texto visible (vacía o solo razonamiento): no es JSON inválido. */
  emptyOutput?: boolean;
  /** `error.details[].reason` del servidor. */
  reasons?: readonly string[];
  cause?: unknown;
  message?: string;
}

export class LlmError extends Error {
  readonly kind: LlmErrorKind;
  readonly provider: AiProvider;
  readonly status?: number;
  readonly serverMessage?: string;
  readonly reason?: unknown;
  readonly finishReason?: LlmFinishReason;
  readonly blockReason?: string;
  readonly emptyOutput?: boolean;
  readonly reasons: readonly string[];
  constructor(kind: LlmErrorKind, details: LlmErrorDetails = {}) {
    const provider = details.provider ?? 'gemini';
    const base = details.message ?? MESSAGES[provider][kind];
    super(kind === 'bad_request' && details.serverMessage ? `${base} ${details.serverMessage}` : base, { cause: details.cause });
    this.name = 'LlmError';
    this.kind = kind;
    this.provider = provider;
    this.status = details.status;
    this.serverMessage = details.serverMessage;
    this.reason = details.reason;
    this.finishReason = details.finishReason;
    this.blockReason = details.blockReason;
    this.emptyOutput = details.emptyOutput;
    this.reasons = details.reasons ?? [];
  }
}

export const isLlmError = (error: unknown, kind?: LlmErrorKind): error is LlmError =>
  error instanceof LlmError && (kind === undefined || error.kind === kind);

/** Error HTTP de la API → error del puerto. `body` es el JSON de error de Google si se pudo leer. */
export function llmErrorFromHttp(status: number, body: unknown, cause?: unknown): LlmError {
  const error = (body as { error?: { message?: unknown; status?: unknown; details?: unknown } } | undefined)?.error;
  const serverMessage = typeof error?.message === 'string' ? error.message : undefined;
  const details = Array.isArray(error?.details) ? error.details : [];
  const keyRejected = details.some((d: any) => d?.reason === 'API_KEY_INVALID') || /API key not valid/i.test(serverMessage ?? '');
  const reasons = details.map((d: any) => d?.reason).filter((r): r is string => typeof r === 'string');
  const common = { status, serverMessage, reasons, cause };
  if (reasons.includes(AI_PROXY_REASONS.sessionExpired)) return new LlmError('session_expired', common);
  // Un 403 sin API_KEY_INVALID es de permiso (servicio deshabilitado, región, modelo sin acceso): va a `bad_request`
  // con el mensaje del servidor, no a «revisa tu clave».
  if (keyRejected || status === 401) return new LlmError('invalid_key', common);
  if (status === 429) return new LlmError('rate_limited', common);
  if (status === 404) return new LlmError('not_found', common);
  if (status === 408 || status >= 500) return new LlmError('server', common);
  return new LlmError('bad_request', common);
}

/** Estado HTTP que corresponde a cada `error.type` de Anthropic: un error a mitad de stream llega como evento, sin estado. */
const ANTHROPIC_ERROR_STATUS: Readonly<Record<string, number>> = {
  invalid_request_error: 400, authentication_error: 401, billing_error: 402, permission_error: 403, not_found_error: 404,
  request_too_large: 413, rate_limit_error: 429, api_error: 500, timeout_error: 504, overloaded_error: 529,
};

/**
 * Error de la API de Anthropic (o del proxy de la organización, que usa su misma forma) → error del puerto. `body` es el JSON
 * `{ type: 'error', error: { type, message } }` si se pudo leer; sin `status` (evento `error` del stream) decide `error.type`.
 */
export function llmErrorFromAnthropicHttp(status: number | undefined, body: unknown, cause?: unknown): LlmError {
  const envelope = body as { error?: { type?: unknown; message?: unknown; details?: unknown; solarsim_reason?: unknown }; solarsim_reason?: unknown } | undefined;
  const error = envelope?.error;
  const type = typeof error?.type === 'string' ? error.type : '';
  const code = status ?? (Object.hasOwn(ANTHROPIC_ERROR_STATUS, type) ? ANTHROPIC_ERROR_STATUS[type] : 500);
  const reasons = [...(Array.isArray(error?.details) ? error.details.map((d: any) => d?.reason) : []), error?.solarsim_reason, envelope?.solarsim_reason]
    .filter((r): r is string => typeof r === 'string');
  const common = { provider: 'anthropic' as const, status: code, serverMessage: typeof error?.message === 'string' ? error.message : undefined, reasons, cause };
  if (reasons.includes(AI_PROXY_REASONS.sessionExpired)) return new LlmError('session_expired', common);
  if (reasons.includes(AI_PROXY_REASONS.keyRejected) || reasons.includes(AI_PROXY_REASONS.keyMissing)) return new LlmError('organization_key', common);
  if (code === 401) return new LlmError('invalid_key', common);
  if (code === 429) return new LlmError('rate_limited', common);
  if (code === 404) return new LlmError('not_found', common);
  if (code === 408 || code >= 500) return new LlmError('server', common);
  // 400, 402 (facturación), 403 (permiso, región) y 413: el mensaje del servidor dice qué hacer.
  return new LlmError('bad_request', common);
}
