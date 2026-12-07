/**
 * Clave de IA de la organización (ADR 0014): contrato común de la API y la app. TypeScript puro.
 *
 * Las claves (una por proveedor) viven cifradas en PostgreSQL y nunca se entregan a quien no es ADMIN: los miembros llaman
 * al modelo por el proxy de la API (`GEMINI_PROXY_BASE`, `ANTHROPIC_PROXY_BASE`) con su sesión y el servidor añade la clave.
 */

export const AI_PROVIDERS = ['gemini', 'anthropic'] as const;
export type AiProvider = (typeof AI_PROVIDERS)[number];
export const DEFAULT_AI_PROVIDER: AiProvider = 'gemini';
export const isAiProvider = (value: unknown): value is AiProvider => (AI_PROVIDERS as readonly unknown[]).includes(value);

/** Ruta de la 2.16.0: siempre la clave de Gemini. */
export const ORGANIZATION_AI_KEY_PATH = '/api/organization/ai-key';
/** Estado de todos los proveedores (`OrganizationAiKeysStatus`); detrás, `/:provider` y `/:provider/reveal`. */
export const ORGANIZATION_AI_KEYS_PATH = '/api/organization/ai-keys';
export const organizationAiKeyPath = (provider: AiProvider): string => `${ORGANIZATION_AI_KEYS_PATH}/${provider}`;
/** Base del proxy: detrás va la misma ruta que en Google (`/v1beta/models/…`). */
export const GEMINI_PROXY_BASE = '/api/ai/gemini';
/** Base del proxy de Anthropic: detrás va la misma ruta que en su API (`/v1/messages`, `/v1/models`). */
export const ANTHROPIC_PROXY_BASE = '/api/ai/anthropic';
/**
 * Cuerpo máximo del proxy. Los escáneres admiten un documento de 20 MiB, que en base64 ocupa 26,7 MiB; el resto es el
 * catálogo de referencia, las instrucciones y el esquema. Las demás rutas siguen en 20 MiB.
 */
export const GEMINI_PROXY_MAX_BODY_BYTES = 32 * 1024 * 1024;
/** El mismo tope para todos los proveedores. */
export const AI_PROXY_MAX_BODY_BYTES = GEMINI_PROXY_MAX_BODY_BYTES;

export interface OrganizationAiKeyStatus {
  organizationId: string;
  /** Ausente en la ruta de la 2.16.0 (`ORGANIZATION_AI_KEY_PATH`), que es siempre Gemini. */
  provider?: AiProvider;
  configured: boolean;
  /** Base de CAS: 0 = nunca guardada; sube con cada cambio, también al quitarla. */
  version: number;
  /** Últimos 4 caracteres; solo para ADMIN. */
  last4?: string;
  /** Hay una clave guardada que ya no se puede descifrar (cambió el secreto): hay que volver a escribirla. Solo ADMIN. */
  needsReentry?: boolean;
}
export interface OrganizationAiKeysStatus {
  organizationId: string;
  providers: Record<AiProvider, OrganizationAiKeyStatus>;
}

export function isOrganizationAiKeyStatus(value: unknown): value is OrganizationAiKeyStatus {
  const v = value as Partial<OrganizationAiKeyStatus> | null;
  return !!v && typeof v === 'object' && typeof v.organizationId === 'string' && typeof v.configured === 'boolean' && Number.isSafeInteger(v.version) && v.version! >= 0 && (v.provider === undefined || isAiProvider(v.provider));
}

/** Clave utilizable (sin espacios alrededor) o `null`. Solo el alfabeto de las claves de Google: nunca rompe una cabecera. */
export function normalizeAiKey(value: unknown): string | null {
  const key = typeof value === 'string' ? value.trim() : '';
  return /^[A-Za-z0-9._-]{20,256}$/.test(key) ? key : null;
}

/** Como `normalizeAiKey`, para Anthropic: exige su prefijo, así una clave de Google no se guarda en el sitio equivocado. */
export function normalizeAnthropicAiKey(value: unknown): string | null {
  const key = typeof value === 'string' ? value.trim() : '';
  return /^sk-ant-[A-Za-z0-9._-]{16,250}$/.test(key) ? key : null;
}

/** Cada clave en su sitio: una de Anthropic tampoco vale como clave de Gemini (se enviaría a Google). */
export const normalizeProviderAiKey = (provider: AiProvider, value: unknown): string | null =>
  provider === 'anthropic' ? normalizeAnthropicAiKey(value) : isAnthropicKeyShape(value) ? null : normalizeAiKey(value);
export const isAnthropicKeyShape = (value: unknown): boolean => typeof value === 'string' && value.trim().startsWith('sk-ant-');

/** Identificador de modelo admitido por el proxy: sin barras, sin `..` y sin empezar por signo. */
export const GEMINI_MODEL_ID = /^(?!.*\.\.)[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
export const ANTHROPIC_MODEL_ID = /^(?!.*\.\.)[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

/**
 * Motivos propios del proxy, en `error.details[].reason` dentro de la forma de error de cada proveedor. Ninguno usa el
 * 401: ese código significa siempre «sesión», nunca «clave».
 */
export const AI_PROXY_REASONS = {
  /** El proveedor rechazó la clave de la organización (424). */
  keyRejected: 'ORGANIZATION_KEY_REJECTED',
  /** La organización ya no tiene clave utilizable (409). */
  keyMissing: 'ORGANIZATION_KEY_MISSING',
  /** Límite por usuario del proxy (429). */
  busy: 'ORGANIZATION_PROXY_BUSY',
  /** Los pone el cliente al traducir respuestas que no son del proxy. */
  sessionExpired: 'SESSION_EXPIRED',
  sessionUnavailable: 'SESSION_UNAVAILABLE',
  clientOutdated: 'CLIENT_OUTDATED',
  proxyUnsupported: 'ORGANIZATION_PROXY_UNSUPPORTED',
} as const;
export type AiProxyReason = (typeof AI_PROXY_REASONS)[keyof typeof AI_PROXY_REASONS];

export interface GeminiErrorBody {
  error: { code: number; status: string; message: string; details?: { reason: string }[] };
}
export const geminiErrorBody = (code: number, status: string, message: string, reasons: string[] = []): GeminiErrorBody => ({
  error: { code, status, message, ...(reasons.length ? { details: reasons.map((reason) => ({ reason })) } : {}) },
});

/**
 * Forma de error de Anthropic. Los motivos van dentro de `error`: el SDK conserva el cuerpo entero en `APIError.error`
 * (`apiError.error.error.details[].reason`), también en un evento `error` del flujo, donde no hay estado HTTP.
 */
export interface AnthropicErrorBody {
  type: 'error';
  error: { type: string; message: string; details?: { reason: string }[] };
}
export const anthropicErrorBody = (type: string, message: string, ...reasons: (string | undefined)[]): AnthropicErrorBody => {
  const details = reasons.flatMap((reason) => (reason ? [{ reason }] : []));
  return { type: 'error', error: { type, message, ...(details.length ? { details } : {}) } };
};
