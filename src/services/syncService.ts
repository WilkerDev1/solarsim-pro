import { networkErrorMessage } from '../features/session/cloudAccess';
import { ProjectSimulation, UserProfile, UserRole } from '../types';
import type { SolarEquipmentItem } from '../types/equipment';
import { migrateLegacySpecs } from '../../shared/equipment';
import { CLIENT_OUTDATED, isClientGateOpen } from '../../shared/clientVersion';
import { CLIENT_IDENTITY_HEADER, CLIENT_IDENTITY_VALUE } from './clientIdentity';
import { getWebDefaultApiOrigin } from '../platform/runtime';
import { ACCOUNT_ERROR_CODES, PASSWORD_CHANGE_REQUIRED_BODY } from '../../shared/accounts';
import { credentialOnHold, notifyPasswordChangeRequired, notifySessionInvalidated, notifyTokenRenewed } from './sessionEvents';
import { clientOutdatedText, getClientOutdated, isServerBlocked, reportClientOutdated } from './clientVersionGate';
import { isObservationId, type EquipmentPriceObservation, type GenericPriceInfo, type ObservationInput } from '../../shared/equipmentPrices';
import { priceHistoryFilterParams, type PriceHistoryFilter } from '../../shared/priceHistoryFilter';
import { UNKNOWN_DOCUMENT_ASSET, withAssetRefs, assetRef, collectAssetRefs, isAssetCandidate, mapDocumentAssetFields, replaceAssetRefs } from '../../shared/documentAssets';

/**
 * Imágenes del documento (shared/documentAssets.ts). Contenido por sha256 (verificado o calculado aquí) y, por
 * servidor, los hashes que ese servidor confirmó tener: solo esos viajan como referencia en un push. Con una API
 * anterior que nunca devuelve referencias, nada se compacta.
 */
const documentAssetContents = new Map<string, string>();
const serverDocumentAssets = new Map<string, Set<string>>();
export function clearDocumentAssetCache(): void {
  documentAssetContents.clear();
  serverDocumentAssets.clear();
}
async function sha256Hex(text: string): Promise<string | null> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return null;
  const digest = new Uint8Array(await subtle.digest('SHA-256', new TextEncoder().encode(text)));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export type EquipmentPushOutcome =
  | { id: string; status: 'created' | 'updated'; version: number; item: SolarEquipmentItem }
  | { id: string; status: 'conflict'; reason: string; serverVersion?: number; serverItem?: SolarEquipmentItem };

/** Lote de `POST /api/equipment-prices/batch` (máximo 200 + 200, `PRICE_OBSERVATION_LIMITS`). */
export interface PriceObservationBatch {
  observations: ObservationInput[];
  voids: { id: string }[];
}
export type PriceItemStatus = 'created' | 'duplicate' | 'conflict' | 'rejected' | 'voided' | 'already_voided' | 'not_found';
export interface PriceItemResult {
  id: string;
  status: PriceItemStatus;
  observation?: EquipmentPriceObservation;
}
export type PriceBatchOutcome =
  | { status: 'ok'; observations: PriceItemResult[]; voids: PriceItemResult[] }
  | { status: 'unsupported' }
  | { status: 'error'; error: string };
const PRICE_ITEM_STATUSES: readonly PriceItemStatus[] = ['created', 'duplicate', 'conflict', 'rejected', 'voided', 'already_voided', 'not_found'];
/** Keeps only well-formed per-item results: an unknown status is never treated as an acknowledgement. */
function priceItemResults(value: unknown): PriceItemResult[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((raw) =>
    raw && typeof raw.id === 'string' && PRICE_ITEM_STATUSES.includes(raw.status)
      ? [{ id: raw.id, status: raw.status as PriceItemStatus, ...(raw.observation && typeof raw.observation === 'object' ? { observation: raw.observation } : {}) }]
      : [],
  );
}

export interface PingResult {
  online: boolean;
  latencyMs: number;
  service?: string;
  version?: string;
  database?: string;
  error?: string;
}

export interface AuthResponse {
  success: boolean;
  token?: string;
  user?: UserProfile;
  error?: string;
  failure?: 'rejected' | 'unavailable';
  /** `code` de la API (`ACCOUNT_ERROR_CODES`); la interfaz ramifica por él, nunca por el texto. */
  code?: string;
  /** `Retry-After` de un 429, si el navegador deja leerlo (mismo origen). */
  retryAfterSeconds?: number;
}

export interface SyncPullResult {
  deletedIds?: string[];
  success: boolean;
  projects?: ProjectSimulation[];
  serverTimestamp?: string;
  count?: number;
  error?: string;
}

export type SyncPushOutcome =
  | { id: string; originalId?: string; status: 'created' | 'updated' | 'forked'; version: number; project?: ProjectSimulation; awaitingConfirmation?: boolean }
  | { id: string; originalId?: string; status: 'conflict'; reason?: string; serverVersion: number; serverProject?: ProjectSimulation; localVersion?: number; lastModifiedByName?: string; lastModifiedAt?: string };

export interface SyncPushResult {
  success: boolean;
  message?: string;
  serverTimestamp?: string;
  results?: SyncPushOutcome[];
  error?: string;
}

export * from './sessionEvents';

/** `code` de una respuesta de error de la API sin consumir su cuerpo. */
async function responseCode(response: Response): Promise<string | undefined> {
  const body = await response.clone().json().catch(() => null) as { code?: unknown } | null;
  return typeof body?.code === 'string' ? body.code : undefined;
}

async function computeTokenKey(serverUrl: string, token: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return `${SyncService.cleanUrl(serverUrl)}:${Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')}`;
}

const MAX_INVALID_TOKENS = 50;
const invalidTokens = new Set<string>();

export async function markTokenInvalid(serverUrl: string, token: string): Promise<void> {
  if (!serverUrl || !token) return;
  const key = await computeTokenKey(serverUrl, token);
  if (!invalidTokens.has(key) && invalidTokens.size >= MAX_INVALID_TOKENS) {
    const oldest = invalidTokens.values().next().value;
    if (oldest) invalidTokens.delete(oldest);
  }
  invalidTokens.add(key);
}

export async function clearInvalidToken(serverUrl: string, token: string): Promise<void> {
  if (!serverUrl || !token) return;
  invalidTokens.delete(await computeTokenKey(serverUrl, token));
}

const refreshRequests = new Map<string, Promise<string | null>>();

/** Identidad del cliente en una solicitud, conservando la forma de los encabezados que recibió. */
function withClientIdentity(headers: HeadersInit | undefined): HeadersInit {
  if (headers instanceof Headers) { const copy = new Headers(headers); copy.set(CLIENT_IDENTITY_HEADER, CLIENT_IDENTITY_VALUE); return copy; }
  if (Array.isArray(headers)) return [...headers.filter(([name]) => name.toLowerCase() !== CLIENT_IDENTITY_HEADER.toLowerCase()), [CLIENT_IDENTITY_HEADER, CLIENT_IDENTITY_VALUE]];
  return { ...headers, [CLIENT_IDENTITY_HEADER]: CLIENT_IDENTITY_VALUE };
}

/** 426 con la forma `client_outdated` de la API; el cuerpo se reescribe con el texto en español para quien lo muestre. */
const outdatedResponse = (minVersion: string | null) => Response.json({ success: false, error: clientOutdatedText(minVersion), code: CLIENT_OUTDATED, minVersion }, { status: 426 });

/**
 * Transporte de una solicitud a la API. `idle`: se corta por inactividad (sin recibir datos), no por duración total,
 * como la descarga de proyectos; lo usan los pasos críticos de la primera configuración (`accessBootstrap.ts`). Sin
 * opción, el plazo fijo de siempre (12 s).
 */
export interface TransportOptions {
  transport?: 'idle';
  /** Cancela la solicitud en vuelo (p. ej. «Cancelar y cerrar sesión» o pérdida del cerrojo de pestaña). */
  signal?: AbortSignal;
  /**
   * Primera configuración (web): `false` en cuanto esta pestaña pierde el cerrojo de escritura. Quien lo recibe deja de
   * escribir y de enviar cambios (p. ej. el catálogo no sube lo pendiente desde una pestaña que ya no tiene el control).
   */
  stillWriter?: () => boolean;
}

/** Sincronización de una colección. */
export interface CollectionSyncOptions extends TransportOptions {
  /**
   * Solo descarga (primera configuración): trae lo del servidor y no envía nada. Lo pendiente de este equipo sigue en su
   * cola y no cuenta como fallo: subirlo o resolverlo le toca a la sincronización normal.
   */
  pullOnly?: boolean;
}

/** Opciones propias de la lectura por inactividad. */
export interface IdleReadOptions {
  signal?: AbortSignal;
  /** Bytes recibidos del cuerpo; `total` es `Content-Length` si llegó (sin comprimir) o `null`. */
  onBytes?: (received: number, total: number | null) => void;
}

/** Solicitud cancelada por quien la pidió (no por inactividad ni por la red). */
export const REQUEST_CANCELLED_TEXT = 'Descarga cancelada.';

/**
 * Lee la respuesta completa con vigilancia de inactividad (`SyncService.pullTimeouts`); devuelve una `Response` ya
 * descargada. `start` recibe la señal que debe usar la solicitud. Con `signal`, abortarla corta también la lectura.
 */
export async function fetchWithIdleTimeout(start: (signal: AbortSignal) => Promise<Response>, label: string, options: IdleReadOptions = {}): Promise<Response> {
  const { idleMs, maxMs } = SyncService.pullTimeouts;
  const controller = new AbortController();
  const external = options.signal;
  const cancelled = () => new Error(REQUEST_CANCELLED_TEXT);
  if (external?.aborted) throw cancelled();
  const onExternalAbort = () => controller.abort();
  external?.addEventListener('abort', onExternalAbort, { once: true });
  let expired: 'idle' | 'max' | null = null;
  let idle: ReturnType<typeof setTimeout> | undefined;
  const touch = () => {
    if (expired) return;
    clearTimeout(idle);
    idle = setTimeout(() => { expired = 'idle'; controller.abort(); }, idleMs);
  };
  const cap = setTimeout(() => { expired = 'max'; controller.abort(); }, maxMs);
  const timeoutError = () => new Error(expired === 'idle'
    ? `${label} se detuvo: ${Math.ceil(idleMs / 1000)} s sin recibir datos.`
    : `${label} superó ${Math.ceil(maxMs / 60_000)} min.`);
  touch();
  try {
    const res = await start(controller.signal);
    if (external?.aborted) throw cancelled();
    // A deadline that fired while the headers arrived already aborted the signal (late listeners never run).
    if (expired || controller.signal.aborted) throw timeoutError();
    touch();
    if (!res.body) return res;
    const reader = res.body.getReader();
    // Some fetch implementations do not error the body on abort: cancelling ends the read, and `expired` reports it.
    controller.signal.addEventListener('abort', () => { reader.cancel().catch(() => undefined); }, { once: true });
    const length = Number(res.headers.get('content-length'));
    const total = Number.isFinite(length) && length > 0 && !res.headers.get('content-encoding') ? length : null;
    const chunks: Uint8Array[] = [];
    let received = 0;
    options.onBytes?.(0, total);
    for (;;) {
      const { done, value } = await reader.read();
      if (external?.aborted) throw cancelled();
      if (expired) throw timeoutError();
      if (done) break;
      chunks.push(value);
      received += value.byteLength;
      options.onBytes?.(received, total);
      touch();
    }
    return new Response(new Blob(chunks as BlobPart[]), { status: res.status, statusText: res.statusText, headers: res.headers });
  } catch (error) {
    if (external?.aborted) throw cancelled();
    if (expired) throw timeoutError();
    throw error;
  } finally {
    external?.removeEventListener('abort', onExternalAbort);
    clearTimeout(idle);
    clearTimeout(cap);
  }
}

/** Solicitud con sesión: por inactividad (`transport: 'idle'`) o con el plazo fijo de siempre. `label` nombra la descarga en el error. */
export function fetchWithTransport(url: string, init: RequestInit, label: string, options: TransportOptions = {}): Promise<Response> {
  return options.transport === 'idle'
    ? fetchWithIdleTimeout((signal) => fetchWithSessionRetry(url, { ...init, signal }), label, options)
    : fetchWithSessionRetry(url, init);
}

/** One bounded refresh on 401. A revoked account or forbidden role is never retried. */
export async function fetchWithSessionRetry(url: string, init: RequestInit = {}, sessionServerUrl?: string): Promise<Response> {
  const authorization = new Headers(init.headers).get('Authorization');
  // Worker requests authenticate against the API, so their renewal origin must be explicit.
  const apiStart = url.indexOf('/api/');
  const base = sessionServerUrl?.trim().replace(/\/+$/, '') || url.slice(0, apiStart);
  // Solo las solicitudes a la propia API llevan la identidad del cliente y se detienen con la versión mínima.
  const toApi = apiStart >= 0 && url.slice(0, apiStart).replace(/\/+$/, '') === base;
  const route = toApi ? url.slice(apiStart).split(/[?#]/)[0] : '';
  const send = async (options: RequestInit) => {
    const response = await fetch(url, { ...options, ...(toApi ? { headers: withClientIdentity(options.headers) } : {}), signal: options.signal ?? AbortSignal.timeout(12000) });
    if (toApi && response.status === 403 && (await responseCode(response)) === ACCOUNT_ERROR_CODES.passwordChangeRequired) {
      const sent = new Headers(options.headers).get('Authorization')?.replace(/^Bearer /, '');
      if (sent) notifyPasswordChangeRequired({ serverUrl: base, token: sent });
    }
    if (!toApi || response.status !== 426) return response;
    const body = await response.clone().json().catch(() => null);
    if (body?.error !== CLIENT_OUTDATED) return response;
    return outdatedResponse(reportClientOutdated(base, body.minVersion).minVersion);
  };
  const token = authorization?.startsWith('Bearer ') ? authorization.slice(7) : null;
  const key = base && token ? await computeTokenKey(base, token) : null;

  // Si el token ya fue marcado como definitivamente inválido, no enviamos solicitudes ni refrescos inútiles
  if (key && invalidTokens.has(key)) {
    return new Response(JSON.stringify({ success: false, error: 'Sesión no válida o expirada' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });
  }
  // Contraseña temporal pendiente: ni la API ni el visor reciben nada con este token hasta que se cambie.
  if (token && base && !route.startsWith('/api/auth/') && credentialOnHold(token)) return Response.json(PASSWORD_CHANGE_REQUIRED_BODY, { status: 403 });
  // La API ya dijo que esta versión no puede sincronizar: no se reintenta hasta actualizar (trabajo local intacto).
  if (toApi && !isClientGateOpen(init.method ?? 'GET', route) && isServerBlocked(base)) return outdatedResponse(getClientOutdated()?.minVersion ?? null);

  const response = await send(init);
  if (response.status !== 401 || !token || !base || /\/api\/auth\/(?:refresh|login|register)$/.test(url)) return response;

  let renewal = refreshRequests.get(key!);
  if (!renewal) {
    renewal = (async () => {
      try {
        const refreshed = await fetch(`${base}/api/auth/refresh`, {
          method: 'POST',
          headers: withClientIdentity({ Authorization: authorization! }),
          signal: AbortSignal.timeout(8000),
        });
        if (refreshed.status === 401 || refreshed.status === 403) {
          // El token fue definitivamente rechazado por la API (firma inválida tras rotación o sesión revocada)
          const code = await responseCode(refreshed);
          await markTokenInvalid(base, token);
          notifySessionInvalidated({ serverUrl: base, token, ...(code ? { code } : {}) });
          return null;
        }
        if (!refreshed.ok) return null;
        const data = await refreshed.json().catch(() => null);
        if (!data?.success || typeof data.token !== 'string') return null;
        notifyTokenRenewed(data.token, { serverUrl: base, token });
        return data.token as string;
      } catch {
        // Error de red transitorio; no invalidar la sesión permanentemente
        return null;
      }
    })();
    refreshRequests.set(key!, renewal);
  }
  const renewed = await renewal;
  if (refreshRequests.get(key!) === renewal) refreshRequests.delete(key!);
  if (!renewed) {
    if (invalidTokens.has(key!)) return response;
    // A refresh outage is not evidence that the original session was revoked.
    const headers = new Headers(response.headers);
    headers.set('x-solarsim-session-status', 'unavailable');
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  }
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${renewed}`);
  const retried = await send({ ...init, headers });
  if (retried.status === 401) {
    await markTokenInvalid(base, renewed);
    notifySessionInvalidated({ serverUrl: base, token: renewed });
  }
  return retried;
}

/**
 * Frontera de sincronización (ADR 0001): lo que viaja de ida y vuelta lleva los equipos solo como grupos. Una instantánea
 * anterior a 2.7.1 (historial del servidor restaurado, cliente viejo) puede traer el espejo heredado; `migrateLegacySpecs`
 * es invariante e idempotente, y devuelve el mismo objeto si no hay nada que migrar.
 */
function withGroupsOnly<P extends ProjectSimulation | undefined>(project: P): P {
  if (!project?.specs || typeof project.specs !== 'object') return project;
  const specs = migrateLegacySpecs(project.specs);
  return specs === project.specs ? project : { ...project, specs };
}
function outcomeWithGroupsOnly(outcome: SyncPushOutcome): SyncPushOutcome {
  if (outcome.status === 'conflict') return outcome.serverProject ? { ...outcome, serverProject: withGroupsOnly(outcome.serverProject) } : outcome;
  return outcome.project ? { ...outcome, project: withGroupsOnly(outcome.project) } : outcome;
}

function validatePushResults(results: unknown, ids: string[], content: 'project'): SyncPushOutcome[];
function validatePushResults(results: unknown, ids: string[], content: 'item'): EquipmentPushOutcome[];
function validatePushResults(results: unknown, ids: string[], content: 'project' | 'item'): any[] {
  const expected = new Set(ids);
  if (!Array.isArray(results) || results.length !== ids.length) throw new Error('El servidor no confirmó todos los documentos.');
  for (const result of results) {
    const source = result?.originalId || result?.id;
    if (!expected.delete(source) || !['created', 'updated', ...(content === 'project' ? ['forked'] : []), 'conflict'].includes(result?.status)) throw new Error('Confirmación de sincronización inválida. Actualiza el servidor.');
    if (result.status !== 'conflict' && (!Number.isSafeInteger(result.version) || result.version < 1 || (result[content]?.id !== result.id && !(content === 'project' && result.awaitingConfirmation === true)))) throw new Error('El servidor no devolvió el documento confirmado y su versión.');
  }
  return results;
}

export class SyncService {
  /**
   * Limpia y normaliza la URL base del servidor. Sin URL vale el servidor predeterminado: el que fijó el despliegue
   * web (`/runtime-config.json`, p. ej. staging) o producción; nunca producción por encima de un origen fijado.
   */
  static cleanUrl(url: string): string {
    return (url || getWebDefaultApiOrigin()).trim().replace(/\/+$/, '');
  }

  /**
   * Detecta y propaga tokens renovados automáticamente por el servidor
   */
  private static checkRenewedToken(res: Response, serverUrl: string, token: string) {
    try {
      const renewed = res.headers.get('x-renewed-token');
      if (renewed) {
        notifyTokenRenewed(renewed, { serverUrl: this.cleanUrl(serverUrl), token });
      }
    } catch {}
  }

  /**
   * Prueba la conectividad HTTP con el servidor y mide la latencia
   */
  static async testConnection(serverUrl: string): Promise<PingResult> {
    const base = this.cleanUrl(serverUrl);
    const start = performance.now();
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 4000);

      const res = await fetchWithSessionRetry(`${base}/api/health`, {
        method: 'GET',
        signal: controller.signal,
      });
      clearTimeout(timeoutId);

      const latencyMs = Math.round(performance.now() - start);

      if (!res.ok) {
        return {
          online: false,
          latencyMs,
          error: `Respuesta HTTP ${res.status}: ${res.statusText}`,
        };
      }

      const data = await res.json();
      return {
        online: data.status === 'ok',
        latencyMs,
        service: data.service,
        version: data.version,
        database: data.database,
      };
    } catch (err: any) {
      const latencyMs = Math.round(performance.now() - start);
      return {
        online: false,
        latencyMs,
        error: networkErrorMessage(err, 'No se pudo conectar al servidor'),
      };
    }
  }

  /**
   * Iniciar sesión
   */
  static async login(serverUrl: string, email: string, password: string): Promise<AuthResponse> {
    const base = this.cleanUrl(serverUrl);
    try {
      const res = await fetchWithSessionRetry(`${base}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });

      const data = await res.json();
      if (!res.ok || !data.success) {
        return { success: false, error: data.error || 'Error al iniciar sesión', ...(typeof data.code === 'string' ? { code: data.code } : {}) };
      }

      return {
        success: true,
        token: data.token,
        user: data.user,
      };
    } catch (err: any) {
      return { success: false, error: networkErrorMessage(err, 'Fallo de conexión al autenticar') };
    }
  }

  /**
   * Obtener perfil actual y verificar validez de token (con auto-renovación)
   */
  /** Cambio propio de contraseña, también con la temporal. El token y la cuenta devueltos sustituyen a los de la sesión. */
  static async changePassword(serverUrl: string, token: string, currentPassword: string, newPassword: string): Promise<AuthResponse> {
    try {
      const res = await fetchWithSessionRetry(`${this.cleanUrl(serverUrl)}/api/auth/password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.success || typeof data.token !== 'string' || typeof data.user?.id !== 'string') {
        const retryAfter = Number(res.headers.get('Retry-After'));
        return {
          success: false, error: data?.error || 'No se pudo cambiar la contraseña. Inténtalo de nuevo.',
          ...(typeof data?.code === 'string' ? { code: data.code } : {}),
          ...(Number.isFinite(retryAfter) && retryAfter > 0 ? { retryAfterSeconds: retryAfter } : {}),
        };
      }
      return { success: true, token: data.token, user: data.user };
    } catch (err) {
      return { success: false, error: networkErrorMessage(err, 'No se pudo cambiar la contraseña. Inténtalo de nuevo.') };
    }
  }

  static async getSessionIdentity(serverUrl: string, token: string, options: TransportOptions = {}): Promise<AuthResponse> {
    const base = this.cleanUrl(serverUrl);
    try {
      const call = (signal?: AbortSignal) => fetchWithSessionRetry(`${base}/api/auth/me`, {
        headers: { Authorization: `Bearer ${token}` },
        ...(signal ? { signal } : {}),
      });
      const res = options.transport === 'idle' ? await fetchWithIdleTimeout(call, 'La verificación de la cuenta', options) : await call();
      this.checkRenewedToken(res, serverUrl, token);
      if (!res.ok) {
        const rejected = (res.status === 401 || res.status === 403) && res.headers.get('x-solarsim-session-status') !== 'unavailable';
        const code = rejected ? await responseCode(res) : undefined;
        return { success: false, failure: rejected ? 'rejected' : 'unavailable', ...(code ? { code } : {}), error: rejected ? 'La sesión expiró o fue revocada. Inicia sesión nuevamente.' : res.status === 426 ? (await res.json().catch(() => null))?.error || 'No se pudo verificar la sesión.' : 'No se pudo verificar la sesión. Reintenta cuando haya conexión.' };
      }
      const data = await res.json();
      const user = data?.user;
      if (!data?.success || !user || typeof user.id !== 'string' || typeof user.organizationId !== 'string' || !['ADMIN', 'EDITOR', 'LECTOR', 'VIEWER'].includes(user.role)) {
        return { success: false, failure: 'unavailable', error: 'El servidor devolvió un perfil de sesión inválido.' };
      }
      return { success: true, user };
    } catch (err) {
      return { success: false, failure: 'unavailable', error: networkErrorMessage(err, 'No se pudo verificar la sesión. Reintenta cuando haya conexión.') };
    }
  }

  static async getMe(serverUrl: string, token: string): Promise<UserProfile | null> {
    const result = await this.getSessionIdentity(serverUrl, token);
    return result.success ? result.user ?? null : null;
  }

  /**
   * Renovar sesión y obtener token fresco
   */
  static async refreshToken(serverUrl: string, token: string): Promise<AuthResponse> {
    const base = this.cleanUrl(serverUrl);
    try {
      const res = await fetchWithSessionRetry(`${base}/api/auth/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      });
      if (res.status === 401 || res.status === 403) {
        await markTokenInvalid(base, token);
        notifySessionInvalidated({ serverUrl: base, token });
        return { success: false, failure: 'rejected', error: 'La sesión expiró o fue revocada.' };
      }
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.success || typeof data.token !== 'string' || !data.token) {
        return { success: false, failure: 'unavailable', error: data?.error || 'No se pudo renovar la sesión. Reintenta cuando haya conexión.' };
      }
      this.checkRenewedToken(res, serverUrl, token);
      return { success: true, token: data.token, user: data.user };
    } catch {
      return { success: false, failure: 'unavailable', error: 'Fallo de red al renovar sesión' };
    }
  }

  /** Authenticated request with session retry; propagates a renewed token sent by the server. */
  private static async send(serverUrl: string, token: string, method: string, path: string, body?: unknown, signal?: AbortSignal, extraHeaders: Record<string, string> = {}): Promise<Response> {
    const headers: Record<string, string> = { ...extraHeaders, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) };
    headers.Authorization = `Bearer ${token}`;
    const res = await fetchWithSessionRetry(`${this.cleanUrl(serverUrl)}${path}`, {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      ...(signal ? { signal } : {}),
    });
    this.checkRenewedToken(res, serverUrl, token);
    return res;
  }

  /** `{ data }` for an ok `{ success: true }` reply; otherwise the server error or `label (HTTP n)`. */
  private static async readSuccess(res: Response, label: string): Promise<{ data: any; error?: undefined } | { data?: undefined; error: string }> {
    const data = await res.json().catch(() => null);
    return res.ok && data?.success ? { data } : { error: data?.error || `${label} (HTTP ${res.status})` };
  }

  /** For endpoints whose only contract is the HTTP status. */
  private static async sendOk(serverUrl: string, token: string, method: string, path: string): Promise<boolean> {
    try {
      return (await this.send(serverUrl, token, method, path)).ok;
    } catch {
      return false;
    }
  }

  /**
   * Obtener listado de usuarios de la organización (Solo ADMIN)
   */
  static async getCompanyUsers(serverUrl: string, token: string): Promise<{ success: boolean; users: UserProfile[]; error?: string }> {
    try {
      const { data, error } = await this.readSuccess(await this.send(serverUrl, token, 'GET', '/api/users'), 'Error al obtener usuarios');
      if (error) return { success: false, users: [], error };
      const users: UserProfile[] = (data.users || []).map((u: any) => ({
        id: u.id,
        name: u.name,
        email: u.email,
        role: u.role,
        organizationId: u.organization_id || u.organizationId,
        canEditIdentity: u.canEditIdentity,
        isActive: u.isActive !== undefined ? u.isActive : u.is_active !== undefined ? u.is_active : true,
        createdAt: u.created_at || u.createdAt,
      }));
      return { success: true, users };
    } catch (err: any) {
      return { success: false, users: [], error: networkErrorMessage(err, 'Error de conexión al obtener usuarios') };
    }
  }

  /**
   * Crear nuevo usuario de equipo (Solo ADMIN)
   */
  static async createCompanyUser(
    serverUrl: string,
    token: string,
    payload: { name: string; email: string; password: string; role: UserRole }
  ): Promise<{ success: boolean; user?: UserProfile; error?: string }> {
    try {
      const { data, error } = await this.readSuccess(await this.send(serverUrl, token, 'POST', '/api/users', payload), 'Error al crear usuario');
      return error ? { success: false, error } : { success: true, user: data.user };
    } catch (err: any) {
      return { success: false, error: networkErrorMessage(err, 'Fallo de red al crear usuario') };
    }
  }

  /**
   * Actualizar usuario de equipo (Solo ADMIN)
   */
  static async updateCompanyUser(
    serverUrl: string,
    token: string,
    userId: string,
    payload: { name?: string; role?: UserRole; isActive?: boolean; password?: string }
  ): Promise<{ success: boolean; user?: UserProfile; error?: string }> {
    try {
      const { data, error } = await this.readSuccess(await this.send(serverUrl, token, 'PATCH', `/api/users/${userId}`, payload), 'Error al actualizar usuario');
      return error ? { success: false, error } : { success: true, user: data.user };
    } catch (err: any) {
      return { success: false, error: networkErrorMessage(err, 'Fallo de red al actualizar usuario') };
    }
  }

  /**
   * Eliminar usuario de equipo de la organización (Solo ADMIN)
   */
  static async deleteCompanyUser(serverUrl: string, token: string, userId: string): Promise<{ success: boolean; error?: string }> {
    try {
      const { error } = await this.readSuccess(await this.send(serverUrl, token, 'DELETE', `/api/users/${userId}`), 'Error al eliminar usuario');
      return error ? { success: false, error } : { success: true };
    } catch (err: any) {
      return { success: false, error: networkErrorMessage(err, 'Fallo de red al eliminar usuario') };
    }
  }

  private static knownDocumentAssets(serverUrl: string): Set<string> {
    const key = this.cleanUrl(serverUrl);
    let known = serverDocumentAssets.get(key);
    if (!known) serverDocumentAssets.set(key, (known = new Set()));
    return known;
  }

  /**
   * Replaces every `asset:sha256:` reference in a response with its content, downloading each image this session
   * has not seen yet. Nothing with a reference reaches the store: an image that cannot be read fails the request.
   * With `signal` (first-run bootstrap) a cancelled session stops before each image and aborts the one in flight.
   */
  private static async expandDocumentAssets<T>(serverUrl: string, token: string, value: T, signal?: AbortSignal): Promise<T> {
    const hashes = [...collectAssetRefs(value)];
    if (!hashes.length) return value;
    const known = this.knownDocumentAssets(serverUrl);
    for (const hash of hashes) {
      if (signal?.aborted) throw new Error(REQUEST_CANCELLED_TEXT);
      known.add(hash);
      if (documentAssetContents.has(hash)) continue;
      let content: unknown;
      try {
        const res = await this.sendWithIdleTimeout(serverUrl, token, 'GET', `/api/document-assets/${hash}`, undefined, 'La descarga de una imagen', {}, { signal });
        const { data, error } = await this.readSuccess(res, 'Error al descargar una imagen');
        if (error) throw new Error(error);
        content = data.content;
      } catch (err: any) {
        known.delete(hash);
        if (signal?.aborted) throw new Error(REQUEST_CANCELLED_TEXT);
        throw new Error(`No se pudo descargar un logo o imagen de la propuesta: ${networkErrorMessage(err, 'error de conexión')}`);
      }
      const actual = typeof content === 'string' ? await sha256Hex(content) : undefined;
      if (typeof content !== 'string' || (actual !== null && actual !== hash)) {
        known.delete(hash);
        throw new Error('El servidor devolvió una imagen de la propuesta que no corresponde.');
      }
      documentAssetContents.set(hash, content);
    }
    return replaceAssetRefs(value, (hash) => documentAssetContents.get(hash));
  }

  /** Images this server already confirmed travel as references; new ones go inline once (the server stores them). */
  private static async compactDocumentAssets(serverUrl: string, projects: ProjectSimulation[]): Promise<ProjectSimulation[]> {
    const known = this.knownDocumentAssets(serverUrl);
    const refs = new Map<string, string>();
    for (const project of projects) {
      const values: string[] = [];
      mapDocumentAssetFields(project, (value) => { if (isAssetCandidate(value)) values.push(value); return value; });
      for (const value of values) {
        if (refs.has(value)) continue;
        const hash = await sha256Hex(value);
        if (!hash) return projects;
        // The acknowledged document comes back with references: its content is already here.
        documentAssetContents.set(hash, value);
        if (known.has(hash)) refs.set(value, assetRef(hash));
      }
    }
    return refs.size ? projects.map((project) => mapDocumentAssetFields(project, (value) => refs.get(value) ?? value)) : projects;
  }

  /**
   * Plazos de la descarga de proyectos. Su tamaño depende de cuánto cambió (incremental) o de toda la
   * organización (completa, ~12 MB con logos): se corta por inactividad, no por duración total, para que un
   * enlace lento pero estable termine y uno detenido falle pronto. El resto de solicitudes conserva 12 s.
   */
  static pullTimeouts = { idleMs: 30_000, maxMs: 10 * 60_000 };

  /** Lee la respuesta completa con vigilancia de inactividad; devuelve una `Response` ya descargada. */
  private static sendWithIdleTimeout(serverUrl: string, token: string, method: string, path: string, body: unknown, label: string, extraHeaders: Record<string, string> = {}, read: IdleReadOptions = {}): Promise<Response> {
    return fetchWithIdleTimeout((signal) => this.send(serverUrl, token, method, path, body, signal, extraHeaders), label, read);
  }

  /**
   * Pull: Descargar proyectos cambiados en el servidor desde `lastSyncTimestamp` (el `serverTimestamp` de la
   * descarga anterior de la misma sesión). Sin cursor la descarga es completa. `deletedIds` siempre llega completo.
   */
  static async pullProjects(serverUrl: string, token: string, lastSyncTimestamp?: string | null, options: IdleReadOptions & { onProgress?: (done: number, total: number) => void } = {}): Promise<SyncPullResult> {
    try {
      const body = { lastSyncTimestamp: lastSyncTimestamp || '1970-01-01T00:00:00.000Z' };
      // Primera configuración: avance por bytes mientras llega el cuerpo (la parte lenta) y cancelable.
      const res = await this.sendWithIdleTimeout(serverUrl, token, 'POST', withAssetRefs('/api/sync/pull'), body, 'La descarga de proyectos', {}, { signal: options.signal, onBytes: options.onBytes });
      const { data, error } = await this.readSuccess(res, 'Error al descargar proyectos');
      if (error) return { success: false, error };
      if (!Array.isArray(data.projects)) throw new Error('Respuesta de proyectos inválida.');
      let projects: ProjectSimulation[];
      if (options.onProgress) {
        // Avance por propuesta (primera configuración): las imágenes de cada una se resuelven antes de contarla.
        projects = [];
        options.onProgress(0, data.projects.length);
        for (const project of data.projects as ProjectSimulation[]) {
          if (options.signal?.aborted) throw new Error(REQUEST_CANCELLED_TEXT);
          projects.push(await this.expandDocumentAssets(serverUrl, token, project, options.signal));
          options.onProgress(projects.length, data.projects.length);
        }
      } else projects = await this.expandDocumentAssets(serverUrl, token, data.projects, options.signal);
      return {
        success: true,
        projects: projects.map(withGroupsOnly),
        deletedIds: data.deletedIds || [],
        serverTimestamp: data.serverTimestamp,
        count: data.count || 0,
      };
    } catch (err: any) {
      return { success: false, error: networkErrorMessage(err, 'Error de conexión al sincronizar') };
    }
  }

  /**
   * Lectura puntual de una propuesta (incluida la papelera). `notFound` solo cuando la API responde que no existe
   * en la organización (purgada o nunca enviada); cualquier otro fallo es desconocido y no prueba nada.
   */
  static async getProject(serverUrl: string, token: string, projectId: string): Promise<{ success: boolean; project?: ProjectSimulation; notFound?: boolean; error?: string }> {
    try {
      const res = await this.send(serverUrl, token, 'GET', withAssetRefs(`/api/projects/${encodeURIComponent(projectId)}`));
      if (res.status === 404) {
        const body = await res.clone().json().catch(() => null);
        if (body && typeof body.error === 'string' && body.success !== true) return { success: false, notFound: true, error: body.error };
      }
      const { data, error } = await this.readSuccess(res, 'Error al consultar el proyecto');
      if (error) return { success: false, error };
      if (!data.project || data.project.id !== projectId) throw new Error('Respuesta de proyecto inválida.');
      return { success: true, project: withGroupsOnly(await this.expandDocumentAssets(serverUrl, token, data.project as ProjectSimulation)) };
    } catch (err: any) {
      return { success: false, error: networkErrorMessage(err, 'Error de conexión al consultar el proyecto') };
    }
  }

  /**
   * Push: Subir proyectos locales modificados hacia el servidor
   */
  static async pushProjects(serverUrl: string, token: string, projects: ProjectSimulation[]): Promise<SyncPushResult> {
    try {
      const documents = projects.map(withGroupsOnly);
      let res = await this.send(serverUrl, token, 'POST', withAssetRefs('/api/sync/push'), { projects: await this.compactDocumentAssets(serverUrl, documents) });
      if (res.status === 400 && (await res.clone().json().catch(() => null))?.code === UNKNOWN_DOCUMENT_ASSET) {
        // The server lacks an image it was referenced by (another organization, restored database): send the images once.
        serverDocumentAssets.get(this.cleanUrl(serverUrl))?.clear();
        res = await this.send(serverUrl, token, 'POST', withAssetRefs('/api/sync/push'), { projects: documents });
      }
      const read = await this.readSuccess(res, 'Error al subir proyectos');
      if (read.error) return { success: false, error: read.error };
      const data = await this.expandDocumentAssets(serverUrl, token, read.data);

      if (Array.isArray(data.results) && data.results.some((result: any) => result.awaitingConfirmation !== undefined)) throw new Error('Confirmación de sincronización inválida.');
      // Legacy servers acknowledge versions without returning the canonical document.
      // Read back once; never guess a confirmed document from the submitted payload.
      if (Array.isArray(data.results) && data.results.some((result: SyncPushOutcome) => result.status !== 'conflict' && !result.project)) {
        const expected = new Set(projects.map(project => project.id));
        if (data.results.length !== projects.length || data.results.some((result: SyncPushOutcome) => typeof result.id !== 'string' || !result.id || !expected.delete(result.originalId || result.id) || !['created', 'updated', 'forked', 'conflict'].includes(result.status) || (result.status !== 'conflict' && (!Number.isSafeInteger(result.version) || result.version < 1)))) throw new Error('Confirmación de sincronización inválida.');
        const readback = await this.pullProjects(serverUrl, token);
        const receipts = data.results.map((result: SyncPushOutcome) => result.status !== 'conflict' && !result.project ? { ...result, awaitingConfirmation: true } : result);
        if (!readback.success || !readback.projects) return { success: true, results: receipts, message: 'El servidor guardó cambios; su confirmación sigue pendiente.' };
        data.results = data.results.map((result: SyncPushOutcome) => {
          if (result.status === 'conflict' || result.project) return result;
          const confirmed = readback.projects!.find(project => project.id === result.id);
          if (!confirmed || !Number.isSafeInteger(confirmed.version) || confirmed.version! < result.version || !confirmed.client || !confirmed.specs || !confirmed.rates || !confirmed.financials) return { ...result, awaitingConfirmation: true };
          if (confirmed.version !== result.version) return { id: result.id, originalId: result.originalId, status: 'conflict', serverVersion: confirmed.version, localVersion: result.version, serverProject: confirmed };
          return { ...result, project: confirmed };
        });
      }
      return {
        success: true,
        message: data.message,
        serverTimestamp: data.serverTimestamp,
        results: validatePushResults(data.results, projects.map((item) => item.id), 'project').map(outcomeWithGroupsOnly),
      };
    } catch (err: any) {
      return { success: false, error: networkErrorMessage(err, 'Error de conexión al enviar proyectos') };
    }
  }

  /**
   * Eliminar un proyecto en el servidor (Soft-Delete a papelera o eliminación definitiva física)
   */
  static async deleteProject(serverUrl: string, token: string, projectId: string, permanent: boolean = false, baseVersion?: number): Promise<boolean> {
    const versionQuery = baseVersion !== undefined ? `&baseVersion=${baseVersion}` : '';
    return this.sendOk(serverUrl, token, 'DELETE', `/api/projects/${encodeURIComponent(projectId)}?permanent=${permanent}${versionQuery}`);
  }

  /**
   * Restaurar un proyecto desde la papelera de reciclaje en el servidor
   */
  static async restoreProject(serverUrl: string, token: string, projectId: string, baseVersion?: number): Promise<boolean> {
    return this.sendOk(serverUrl, token, 'POST', `/api/projects/${encodeURIComponent(projectId)}/restore?baseVersion=${baseVersion ?? ''}`);
  }

  /**
   * Vaciar toda la papelera de reciclaje en el servidor
   */
  static async emptyTrash(serverUrl: string, token: string): Promise<boolean> {
    return this.sendOk(serverUrl, token, 'DELETE', '/api/trash');
  }

  /**
   * Pull: Descargar catálogo global de equipos desde el servidor
   */
  static async pullEquipment(serverUrl: string, token: string, options: TransportOptions = {}): Promise<{ success: boolean; items?: SolarEquipmentItem[]; deletedIds?: string[]; error?: string }> {
    try {
      const res = options.transport === 'idle'
        ? await this.sendWithIdleTimeout(serverUrl, token, 'GET', '/api/equipment', undefined, 'La descarga del catálogo', {}, options)
        : await this.send(serverUrl, token, 'GET', '/api/equipment');
      const { data, error } = await this.readSuccess(res, 'Error al descargar catálogo de equipos');
      return error ? { success: false, error } : { success: true, items: data.items || [], deletedIds: data.deletedIds || [] };
    } catch (err: any) {
      return { success: false, error: networkErrorMessage(err, 'Error de conexión al obtener equipos') };
    }
  }

  /**
   * Push: Subir lote de equipos locales hacia el servidor
   */
  static async pushEquipmentBatch(serverUrl: string, token: string, items: SolarEquipmentItem[]): Promise<{ success: boolean; count?: number; results?: EquipmentPushOutcome[]; error?: string }> {
    try {
      const { data, error } = await this.readSuccess(await this.send(serverUrl, token, 'POST', '/api/equipment/batch', { items }), 'Error al subir equipos');
      if (error) return { success: false, error };
      return { success: true, count: data.count, results: validatePushResults(data.results, items.map((item) => item.id), 'item') };
    } catch (err: any) {
      return { success: false, error: networkErrorMessage(err, 'Error de conexión al enviar equipos') };
    }
  }

  /**
   * Delete: Eliminar un equipo del catálogo en el servidor
   */
  static async deleteEquipment(serverUrl: string, token: string, equipmentId: string, baseVersion?: number): Promise<boolean> {
    return this.sendOk(serverUrl, token, 'DELETE', `/api/equipment/${encodeURIComponent(equipmentId)}${baseVersion !== undefined ? `?baseVersion=${baseVersion}` : ''}`);
  }

  /**
   * Registros de precio (ADR 0006). Un 404 significa «API sin esta función»: `unsupported`, sin mensaje de error, y el
   * llamador conserva su cola.
   */
  static async pushPriceObservations(serverUrl: string, token: string, batch: PriceObservationBatch): Promise<PriceBatchOutcome> {
    try {
      const res = await this.send(serverUrl, token, 'POST', '/api/equipment-prices/batch', batch);
      if (res.status === 404) return { status: 'unsupported' };
      const { data, error } = await this.readSuccess(res, 'Error al enviar registros de precio');
      if (error) return { status: 'error', error };
      return { status: 'ok', observations: priceItemResults(data.observations), voids: priceItemResults(data.voids) };
    } catch (err: any) {
      return { status: 'error', error: networkErrorMessage(err, 'Error de conexión al enviar registros de precio') };
    }
  }

  /** Precio genérico vigente por equipo (`GET /api/equipment-prices/generic`). */
  static async fetchGenericPrices(serverUrl: string, token: string): Promise<{ status: 'ok'; prices: Record<string, GenericPriceInfo> } | { status: 'unsupported' } | { status: 'error'; error: string }> {
    try {
      const res = await this.send(serverUrl, token, 'GET', '/api/equipment-prices/generic');
      if (res.status === 404) return { status: 'unsupported' };
      const { data, error } = await this.readSuccess(res, 'Error al descargar precios genéricos');
      if (error) return { status: 'error', error };
      const prices: Record<string, GenericPriceInfo> = {};
      for (const [id, raw] of Object.entries((data.prices && typeof data.prices === 'object' ? data.prices : {}) as Record<string, any>)) {
        if (raw && Number.isFinite(raw.priceUSD) && raw.priceUSD > 0 && typeof raw.observedAt === 'string' && isObservationId(raw.observationId))
          prices[id] = { priceUSD: raw.priceUSD, observedAt: raw.observedAt, observationId: raw.observationId };
      }
      return { status: 'ok', prices };
    } catch (err: any) {
      return { status: 'error', error: networkErrorMessage(err, 'Error de conexión al descargar precios genéricos') };
    }
  }

  /** Historial de un equipo, más recientes primero, paginado por `seq` (`before`). */
  static async fetchPriceHistory(serverUrl: string, token: string, equipmentId: string, options: { limit?: number; before?: number | null; filter?: PriceHistoryFilter } = {}): Promise<{ status: 'ok'; observations: EquipmentPriceObservation[]; nextBefore: number | null; suppliers?: string[] } | { status: 'unsupported' } | { status: 'error'; error: string }> {
    try {
      const query = new URLSearchParams({ equipmentId });
      if (options.limit !== undefined) query.set('limit', String(options.limit));
      if (options.before !== undefined && options.before !== null) query.set('before', String(options.before));
      // Sin filtro la consulta es la de siempre; una API anterior a los filtros los ignora (la vista vuelve a filtrar).
      for (const [key, value] of priceHistoryFilterParams(options.filter ?? {})) query.append(key, value);
      const res = await this.send(serverUrl, token, 'GET', `/api/equipment-prices?${query.toString()}`);
      if (res.status === 404) return { status: 'unsupported' };
      const { data, error } = await this.readSuccess(res, 'Error al descargar el historial de precios');
      if (error) return { status: 'error', error };
      const suppliers = Array.isArray(data.suppliers) ? data.suppliers.filter((name: unknown): name is string => typeof name === 'string') : undefined;
      return { status: 'ok', observations: Array.isArray(data.observations) ? data.observations : [], nextBefore: Number.isSafeInteger(data.nextBefore) ? data.nextBefore : null, ...(suppliers ? { suppliers } : {}) };
    } catch (err: any) {
      return { status: 'error', error: networkErrorMessage(err, 'Error de conexión al descargar el historial de precios') };
    }
  }

  /**
   * Helper defensivo para procesar respuestas JSON evitando SyntaxError por respuestas HTML/texto plano
   */
  private static async safeJsonParse<T = any>(res: Response, fallbackError: string): Promise<{ ok: boolean; data: T; error?: string }> {
    const text = await res.text();
    let data: any = {};
    try {
      data = JSON.parse(text);
    } catch {
      return {
        ok: false,
        data: {} as T,
        error: !res.ok
          ? `El servidor retornó error HTTP ${res.status} (${res.statusText || 'No disponible'})`
          : 'Respuesta inválida del servidor (formato no JSON)',
      };
    }

    if (!res.ok || data.success === false) {
      return {
        ok: false,
        data,
        error: data?.error || fallbackError,
      };
    }

    return { ok: true, data };
  }

  /**
   * Pull: Descargar matriz tarifaria eléctrica (SIE / CEPM) desde el servidor
   */
  static async fetchTariffMatrix(serverUrl: string, token: string, options: TransportOptions = {}): Promise<{ success: boolean; matrix?: import('../types/tariffs').GlobalTariffMatrix | null; error?: string }> {
    const base = this.cleanUrl(serverUrl);
    try {
      const call = (signal?: AbortSignal) => fetchWithSessionRetry(`${base}/api/tariffs`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
        },
        ...(signal ? { signal } : {}),
      });
      const res = options.transport === 'idle' ? await fetchWithIdleTimeout(call, 'La descarga de tarifas', options) : await call();

      const parsed = await this.safeJsonParse(res, 'Error al descargar tarifas del servidor');
      if (!parsed.ok) {
        return { success: false, error: parsed.error };
      }

      return {
        success: true,
        matrix: parsed.data.matrix || null,
      };
    } catch (err: any) {
      return { success: false, error: networkErrorMessage(err, 'Error de conexión al obtener tarifas') };
    }
  }

  /**
   * Push: Sincronizar matriz tarifaria eléctrica con el servidor
   */
  static async syncTariffMatrix(serverUrl: string, token: string, matrix: import('../types/tariffs').GlobalTariffMatrix): Promise<{ success: boolean; message?: string; error?: string }> {
    const base = this.cleanUrl(serverUrl);
    try {
      const res = await fetchWithSessionRetry(`${base}/api/tariffs/sync`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ matrix }),
      });

      const parsed = await this.safeJsonParse(res, 'Error al guardar tarifas en el servidor');
      if (!parsed.ok) {
        return { success: false, error: parsed.error };
      }

      return {
        success: true,
        message: parsed.data.message || 'Tarifas sincronizadas correctamente',
      };
    } catch (err: any) {
      return { success: false, error: networkErrorMessage(err, 'Error de conexión al subir tarifas') };
    }
  }
}
