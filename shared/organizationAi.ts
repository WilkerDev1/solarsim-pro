/**
 * Clave de IA de la organización (ADR 0014): contrato común de la API y la app. TypeScript puro.
 *
 * La clave vive cifrada en PostgreSQL y nunca se entrega a quien no es ADMIN: los miembros llaman a Gemini por el proxy
 * de la API (`GEMINI_PROXY_BASE`) con su sesión y el servidor añade la clave.
 */

export const ORGANIZATION_AI_KEY_PATH = '/api/organization/ai-key';
/** Base del proxy: detrás va la misma ruta que en Google (`/v1beta/models/…`). */
export const GEMINI_PROXY_BASE = '/api/ai/gemini';
/**
 * Cuerpo máximo del proxy. Los escáneres admiten un documento de 20 MiB, que en base64 ocupa 26,7 MiB; el resto es el
 * catálogo de referencia, las instrucciones y el esquema. Las demás rutas siguen en 20 MiB.
 */
export const GEMINI_PROXY_MAX_BODY_BYTES = 32 * 1024 * 1024;

export interface OrganizationAiKeyStatus {
  organizationId: string;
  configured: boolean;
  /** Base de CAS: 0 = nunca guardada; sube con cada cambio, también al quitarla. */
  version: number;
  /** Últimos 4 caracteres; solo para ADMIN. */
  last4?: string;
  /** Hay una clave guardada que ya no se puede descifrar (cambió el secreto): hay que volver a escribirla. Solo ADMIN. */
  needsReentry?: boolean;
}

export function isOrganizationAiKeyStatus(value: unknown): value is OrganizationAiKeyStatus {
  const v = value as Partial<OrganizationAiKeyStatus> | null;
  return !!v && typeof v === 'object' && typeof v.organizationId === 'string' && typeof v.configured === 'boolean' && Number.isSafeInteger(v.version) && v.version! >= 0;
}

/** Clave utilizable (sin espacios alrededor) o `null`. Solo el alfabeto de las claves de Google: nunca rompe una cabecera. */
export function normalizeAiKey(value: unknown): string | null {
  const key = typeof value === 'string' ? value.trim() : '';
  return /^[A-Za-z0-9._-]{20,256}$/.test(key) ? key : null;
}

/** Identificador de modelo admitido por el proxy: sin barras, sin `..` y sin empezar por signo. */
export const GEMINI_MODEL_ID = /^(?!.*\.\.)[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

/**
 * Motivos propios del proxy, en `error.details[].reason` con la misma forma que los errores de Google. Ninguno usa el
 * 401: ese código significa siempre «sesión», nunca «clave».
 */
export const AI_PROXY_REASONS = {
  /** Google rechazó la clave de la organización (424). */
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
