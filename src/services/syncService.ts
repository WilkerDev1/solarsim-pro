import { networkErrorMessage } from '../features/session/cloudAccess';
import type { ProjectSimulation, UserProfile } from '../types';
import type { ProjectHistoryEntry } from '../../shared/projectHistory';
import type { SolarEquipmentItem } from '../types/equipment';
import type { GlobalTariffMatrix } from '../types/tariffs';
import { migrateLegacySpecs } from '../../shared/equipment';
import { CLIENT_OUTDATED, isClientGateOpen } from '../../shared/clientVersion';
import { withClientIdentity } from './clientIdentity';
import { getWebDefaultApiOrigin } from '../platform/runtime';
import { ACCOUNT_ERROR_CODES, PASSWORD_CHANGE_REQUIRED_BODY } from '../../shared/accounts';
import { credentialOnHold, notifyModuleForbidden, notifyPasswordChangeRequired, notifySessionInvalidated, notifyTokenRenewed } from './sessionEvents';
import { PERMISSION_ERROR_CODES } from '../../shared/permissions';
import { isSessionRole, withSessionPermissions } from '../features/session/sessionUser';
import { clientOutdatedText, getClientOutdated, isServerBlocked, reportClientOutdated, serverBase } from './clientVersionGate';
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
async function digestHex(text: string): Promise<string> {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))), (byte) => byte.toString(16).padStart(2, '0')).join('');
}
const sha256Hex = async (text: string): Promise<string | null> => (globalThis.crypto?.subtle ? digestHex(text) : null);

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
  /** Sin respuesta válida del servidor: el cambio pudo haberse aplicado. */
  unconfirmed?: boolean;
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

const computeTokenKey = async (serverUrl: string, token: string): Promise<string> => `${SyncService.cleanUrl(serverUrl)}:${await digestHex(token)}`;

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
export function fetchWithTransport(url: string, init: RequestInit, label: string, options: TransportOptions & IdleReadOptions = {}): Promise<Response> {
  return options.transport === 'idle'
    ? fetchWithIdleTimeout((signal) => fetchWithSessionRetry(url, { ...init, signal }), label, options)
    : fetchWithSessionRetry(url, init);
}

/** One bounded refresh on 401. A revoked account or forbidden role is never retried. */
export async function fetchWithSessionRetry(url: string, init: RequestInit = {}, sessionServerUrl?: string): Promise<Response> {
  const authorization = new Headers(init.headers).get('Authorization');
  // Worker requests authenticate against the API, so their renewal origin must be explicit.
  const apiStart = url.indexOf('/api/');
  const base = serverBase(sessionServerUrl ?? '') || url.slice(0, apiStart);
  // Solo las solicitudes a la propia API llevan la identidad del cliente y se detienen con la versión mínima.
  const toApi = apiStart >= 0 && url.slice(0, apiStart).replace(/\/+$/, '') === base;
  const route = toApi ? url.slice(apiStart).split(/[?#]/)[0] : '';
  const send = async (options: RequestInit) => {
    const response = await fetch(url, { ...options, ...(toApi ? { headers: withClientIdentity(options.headers) } : {}), signal: options.signal ?? AbortSignal.timeout(12000) });
    if (toApi && response.status === 403) {
      const code = await responseCode(response);
      const sent = new Headers(options.headers).get('Authorization')?.replace(/^Bearer /, '');
      if (sent && code === ACCOUNT_ERROR_CODES.passwordChangeRequired) notifyPasswordChangeRequired({ serverUrl: base, token: sent });
      // La cuenta perdió un módulo (ADR 0016): el store vuelve a pedir la sesión para ajustar permisos y caché.
      if (sent && code === PERMISSION_ERROR_CODES.moduleForbidden) notifyModuleForbidden({ serverUrl: base, token: sent });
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
    return Response.json({ success: false, error: 'Sesión no válida o expirada' }, { status: 401 });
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

const ITEM_STATUSES = ['created', 'updated', 'conflict'];
const PROJECT_STATUSES = [...ITEM_STATUSES, 'forked'];
/** Acuse de uno de los documentos enviados (`expected`, del que se retira), con estado conocido y versión si no es conflicto. */
function acknowledges(result: any, expected: Set<string>, statuses: string[]): boolean {
  return expected.delete(result?.originalId || result?.id) && statuses.includes(result?.status) && (result.status === 'conflict' || (Number.isSafeInteger(result.version) && result.version >= 1));
}

function validatePushResults(results: unknown, ids: string[], content: 'project'): SyncPushOutcome[];
function validatePushResults(results: unknown, ids: string[], content: 'item'): EquipmentPushOutcome[];
function validatePushResults(results: unknown, ids: string[], content: 'project' | 'item'): any[] {
  const expected = new Set(ids);
  const statuses = content === 'project' ? PROJECT_STATUSES : ITEM_STATUSES;
  if (!Array.isArray(results) || results.length !== ids.length) throw new Error('El servidor no confirmó todos los documentos.');
  for (const result of results) {
    if (!expected.has(result?.originalId || result?.id) || !statuses.includes(result?.status)) throw new Error('Confirmación de sincronización inválida. Actualiza el servidor.');
    const confirmed = result[content]?.id === result.id || (content === 'project' && result.awaitingConfirmation === true);
    if (!acknowledges(result, expected, statuses) || (result.status !== 'conflict' && !confirmed)) throw new Error('El servidor no devolvió el documento confirmado y su versión.');
  }
  return results;
}

/** Solicitud con sesión a una ruta de la API. Con `label` (cómo se llama la descarga en un error) admite el plazo por inactividad. */
export interface ApiRequest extends Omit<RequestInit, 'body' | 'headers'> {
  /** `FormData` tal cual; cualquier otro valor viaja como JSON. */
  body?: unknown;
  label?: string;
  options?: TransportOptions & IdleReadOptions;
}
export function apiFetch(serverUrl: string, token: string | null, path: string, { method = 'GET', body, label, options, ...init }: ApiRequest = {}): Promise<Response> {
  const json = body !== undefined && !(body instanceof FormData);
  const url = `${SyncService.cleanUrl(serverUrl)}${path}`;
  const request: RequestInit = {
    ...init, method,
    headers: { ...(json ? { 'Content-Type': 'application/json' } : {}), ...(token === null ? {} : { Authorization: `Bearer ${token}` }) },
    ...(body === undefined ? {} : { body: json ? JSON.stringify(body) : (body as FormData) }),
  };
  return label ? fetchWithTransport(url, request, label, options) : fetchWithSessionRetry(url, request);
}

interface Failure { success: false; error: string }
/** Resultado de `run`, o su fallo (de red, o el texto con el que el servidor lo rechazó). */
async function attempt<T>(fallback: string, run: () => Promise<T>): Promise<T | Failure> {
  try {
    return await run();
  } catch (error) {
    return { success: false, error: networkErrorMessage(error, fallback) };
  }
}

/** Cuerpo de una respuesta correcta `{ success: true }`; si no, lanza el error del servidor o `label (HTTP n)`. */
async function readSuccess(response: Response, label: string): Promise<any> {
  const data = await response.json().catch(() => null);
  if (!response.ok || !data?.success) throw new Error(data?.error || `${label} (HTTP ${response.status})`);
  return data;
}

/** Cuerpo de las rutas de tarifas, que también responden texto o HTML cuando falla el proxy. */
async function readTariffs(response: Response, fallback: string): Promise<any> {
  const text = await response.text();
  let data: any;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(response.ok ? 'Respuesta inválida del servidor (formato no JSON)' : `El servidor retornó error HTTP ${response.status} (${response.statusText || 'No disponible'})`);
  }
  if (!response.ok || data.success === false) throw new Error(data?.error || fallback);
  return data;
}

type Unavailable = { status: 'unsupported' } | { status: 'error'; error: string };
const codeOf = (data: any) => (typeof data?.code === 'string' ? { code: data.code as string } : {});

export class SyncService {
  /**
   * Limpia y normaliza la URL base del servidor. Sin URL vale el servidor predeterminado: el que fijó el despliegue
   * web (`/runtime-config.json`, p. ej. staging) o producción; nunca producción por encima de un origen fijado.
   */
  static cleanUrl(url: string): string {
    return serverBase(url || getWebDefaultApiOrigin());
  }

  /** Prueba la conectividad HTTP con el servidor y mide la latencia. */
  static async testConnection(serverUrl: string): Promise<PingResult> {
    const start = performance.now();
    const latency = () => Math.round(performance.now() - start);
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 4000);
      const res = await apiFetch(serverUrl, null, '/api/health', { signal: controller.signal });
      clearTimeout(timeout);
      const latencyMs = latency();
      if (!res.ok) return { online: false, latencyMs, error: `Respuesta HTTP ${res.status}: ${res.statusText}` };
      const { status, service, version, database } = await res.json();
      return { online: status === 'ok', latencyMs, service, version, database };
    } catch (err) {
      return { online: false, latencyMs: latency(), error: networkErrorMessage(err, 'No se pudo conectar al servidor') };
    }
  }

  static async login(serverUrl: string, email: string, password: string): Promise<AuthResponse> {
    return attempt<AuthResponse>('Fallo de conexión al autenticar', async () => {
      const res = await apiFetch(serverUrl, null, '/api/auth/login', { method: 'POST', body: { email, password } });
      const data = await res.json();
      if (!res.ok || !data.success) return { success: false, error: data.error || 'Error al iniciar sesión', ...codeOf(data) };
      return { success: true, token: data.token, user: withSessionPermissions(data.user) };
    });
  }

  /** Cambio propio de contraseña, también con la temporal. El token y la cuenta devueltos sustituyen a los de la sesión. */
  static async changePassword(serverUrl: string, token: string, currentPassword: string, newPassword: string): Promise<AuthResponse> {
    const failed = 'No se pudo cambiar la contraseña. Inténtalo de nuevo.';
    try {
      const res = await apiFetch(serverUrl, token, '/api/auth/password', { method: 'POST', body: { currentPassword, newPassword } });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.success && typeof data.token === 'string' && typeof data.user?.id === 'string') return { success: true, token: data.token, user: withSessionPermissions(data.user) };
      const retryAfter = Number(res.headers.get('Retry-After'));
      return {
        success: false, error: data?.error || failed, ...codeOf(data),
        ...(Number.isFinite(retryAfter) && retryAfter > 0 ? { retryAfterSeconds: retryAfter } : {}),
        ...(res.ok || res.status >= 500 ? { unconfirmed: true } : {}),
      };
    } catch (err) {
      return { success: false, error: networkErrorMessage(err, failed), unconfirmed: true };
    }
  }

  /** Cuenta actual y validez del token (con auto-renovación). */
  static async getSessionIdentity(serverUrl: string, token: string, options: TransportOptions = {}): Promise<AuthResponse> {
    const retry = 'No se pudo verificar la sesión. Reintenta cuando haya conexión.';
    try {
      const res = await this.send(serverUrl, token, '/api/auth/me', { label: 'La verificación de la cuenta', options });
      if (!res.ok) {
        const rejected = (res.status === 401 || res.status === 403) && res.headers.get('x-solarsim-session-status') !== 'unavailable';
        const code = rejected ? await responseCode(res) : undefined;
        const outdated = res.status === 426 ? (await res.json().catch(() => null))?.error || 'No se pudo verificar la sesión.' : null;
        return { success: false, failure: rejected ? 'rejected' : 'unavailable', ...(code ? { code } : {}), error: rejected ? 'La sesión expiró o fue revocada. Inicia sesión nuevamente.' : outdated ?? retry };
      }
      const data = await res.json();
      const user = data?.user;
      if (!data?.success || !user || typeof user.id !== 'string' || typeof user.organizationId !== 'string' || !isSessionRole(user.role))
        return { success: false, failure: 'unavailable', error: 'El servidor devolvió un perfil de sesión inválido.' };
      return { success: true, user: withSessionPermissions(user) };
    } catch (err) {
      return { success: false, failure: 'unavailable', error: networkErrorMessage(err, retry) };
    }
  }

  static async getMe(serverUrl: string, token: string): Promise<UserProfile | null> {
    const result = await this.getSessionIdentity(serverUrl, token);
    return result.success ? result.user ?? null : null;
  }

  static async refreshToken(serverUrl: string, token: string): Promise<AuthResponse> {
    const base = this.cleanUrl(serverUrl);
    try {
      const res = await this.send(serverUrl, token, '/api/auth/refresh', { method: 'POST' });
      if (res.status === 401 || res.status === 403) {
        await markTokenInvalid(base, token);
        notifySessionInvalidated({ serverUrl: base, token });
        return { success: false, failure: 'rejected', error: 'La sesión expiró o fue revocada.' };
      }
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.success || typeof data.token !== 'string' || !data.token)
        return { success: false, failure: 'unavailable', error: data?.error || 'No se pudo renovar la sesión. Reintenta cuando haya conexión.' };
      return { success: true, token: data.token, user: data.user ? withSessionPermissions(data.user) : data.user };
    } catch {
      return { success: false, failure: 'unavailable', error: 'Fallo de red al renovar sesión' };
    }
  }

  /** Solicitud con sesión que además propaga el token que el servidor renueve por su cuenta. */
  private static async send(serverUrl: string, token: string, path: string, request: ApiRequest = {}): Promise<Response> {
    const res = await apiFetch(serverUrl, token, path, request);
    const renewed = res.headers.get('x-renewed-token');
    if (renewed) notifyTokenRenewed(renewed, { serverUrl: this.cleanUrl(serverUrl), token });
    return res;
  }

  /** Para rutas cuyo único contrato es el código HTTP. */
  private static async sendOk(serverUrl: string, token: string, method: string, path: string): Promise<boolean> {
    return this.send(serverUrl, token, path, { method }).then((res) => res.ok, () => false);
  }

  /** Usuarios de la organización (solo ADMIN). */
  static async getCompanyUsers(serverUrl: string, token: string): Promise<{ success: boolean; users: UserProfile[]; error?: string }> {
    const result = await attempt('Error de conexión al obtener usuarios', async () => {
      const data = await readSuccess(await this.send(serverUrl, token, '/api/users'), 'Error al obtener usuarios');
      const users: UserProfile[] = (data.users || []).map((u: any) => ({
        id: u.id, name: u.name, email: u.email, role: u.role,
        organizationId: u.organization_id || u.organizationId,
        isActive: u.isActive ?? u.is_active ?? true,
        createdAt: u.created_at || u.createdAt,
      }));
      return { success: true, users };
    });
    return { users: [], ...result };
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
        const res = await this.send(serverUrl, token, `/api/document-assets/${hash}`, { label: 'La descarga de una imagen', options: { transport: 'idle', signal } });
        content = (await readSuccess(res, 'Error al descargar una imagen')).content;
      } catch (err) {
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

  /**
   * Pull: Descargar proyectos cambiados en el servidor desde `lastSyncTimestamp` (el `serverTimestamp` de la
   * descarga anterior de la misma sesión). Sin cursor la descarga es completa. `deletedIds` siempre llega completo.
   */
  static async pullProjects(serverUrl: string, token: string, lastSyncTimestamp?: string | null, options: IdleReadOptions & { onProgress?: (done: number, total: number) => void } = {}): Promise<SyncPullResult> {
    const { signal, onBytes, onProgress } = options;
    return attempt<SyncPullResult>('Error de conexión al sincronizar', async () => {
      const body = { lastSyncTimestamp: lastSyncTimestamp || '1970-01-01T00:00:00.000Z' };
      // Primera configuración: avance por bytes mientras llega el cuerpo (la parte lenta) y cancelable.
      const res = await this.send(serverUrl, token, withAssetRefs('/api/sync/pull'), { method: 'POST', body, label: 'La descarga de proyectos', options: { transport: 'idle', signal, onBytes } });
      const data = await readSuccess(res, 'Error al descargar proyectos');
      if (!Array.isArray(data.projects)) throw new Error('Respuesta de proyectos inválida.');
      let projects: ProjectSimulation[];
      if (onProgress) {
        // Avance por propuesta (primera configuración): las imágenes de cada una se resuelven antes de contarla.
        projects = [];
        onProgress(0, data.projects.length);
        for (const project of data.projects as ProjectSimulation[]) {
          if (signal?.aborted) throw new Error(REQUEST_CANCELLED_TEXT);
          projects.push(await this.expandDocumentAssets(serverUrl, token, project, signal));
          onProgress(projects.length, data.projects.length);
        }
      } else projects = await this.expandDocumentAssets(serverUrl, token, data.projects, signal);
      return { success: true, projects: projects.map(withGroupsOnly), deletedIds: data.deletedIds || [], serverTimestamp: data.serverTimestamp, count: data.count || 0 };
    });
  }

  /**
   * Lectura puntual de una propuesta (incluida la papelera). `notFound` solo cuando la API responde que no existe
   * en la organización (purgada o nunca enviada); cualquier otro fallo es desconocido y no prueba nada.
   */
  static async getProject(serverUrl: string, token: string, projectId: string): Promise<{ success: boolean; project?: ProjectSimulation; notFound?: boolean; error?: string }> {
    return attempt<{ success: boolean; project?: ProjectSimulation; notFound?: boolean; error?: string }>('Error de conexión al consultar el proyecto', async () => {
      const res = await this.send(serverUrl, token, withAssetRefs(`/api/projects/${encodeURIComponent(projectId)}`));
      if (res.status === 404) {
        const body = await res.clone().json().catch(() => null);
        if (body && typeof body.error === 'string' && body.success !== true) return { success: false, notFound: true, error: body.error };
      }
      const data = await readSuccess(res, 'Error al consultar el proyecto');
      if (!data.project || data.project.id !== projectId) throw new Error('Respuesta de proyecto inválida.');
      return { success: true, project: withGroupsOnly(await this.expandDocumentAssets(serverUrl, token, data.project as ProjectSimulation)) };
    });
  }

  /** Una página del historial de cambios de una propuesta (migración 018), de la más reciente a la más antigua. */
  static async getProjectHistory(serverUrl: string, token: string, projectId: string, cursor?: string | null): Promise<{ success: true; entries: ProjectHistoryEntry[]; nextCursor: string | null } | { success: false; error: string; notFound?: boolean }> {
    return attempt('Error de conexión al consultar el historial', async () => {
      const query = cursor ? `?cursor=${encodeURIComponent(cursor)}` : '';
      const res = await this.send(serverUrl, token, `/api/projects/${encodeURIComponent(projectId)}/history${query}`);
      if (res.status === 404) return { success: false as const, notFound: true, error: 'La propuesta aún no está en la nube.' };
      const data = await readSuccess(res, 'Error al consultar el historial');
      if (!Array.isArray(data.entries)) throw new Error('Respuesta de historial inválida.');
      return { success: true as const, entries: data.entries as ProjectHistoryEntry[], nextCursor: typeof data.nextCursor === 'string' ? data.nextCursor : null };
    });
  }

  /**
   * Devuelve la propuesta al punto `entryId` de su historial, como versión nueva sobre `baseVersion` (CAS). `conflict`: la
   * propuesta cambió en la nube; `gone`: el punto salió de la retención. La propuesta llega con sus imágenes.
   */
  static async restoreProjectHistory(serverUrl: string, token: string, projectId: string, entryId: string, baseVersion: number): Promise<{ success: true; project: ProjectSimulation } | { success: false; error: string; conflict?: boolean; gone?: boolean }> {
    return attempt('Error de conexión al restaurar', async () => {
      const path = `/api/projects/${encodeURIComponent(projectId)}/history/${encodeURIComponent(entryId)}/restore`;
      const res = await this.send(serverUrl, token, withAssetRefs(path), { method: 'POST', body: { baseVersion } });
      if (res.status === 409 || res.status === 410) {
        const body = await res.json().catch(() => null);
        return { success: false as const, error: body?.error || 'No se pudo restaurar.', ...(res.status === 409 ? { conflict: true } : { gone: true }) };
      }
      const data = await readSuccess(res, 'Error al restaurar');
      if (!data.project || data.project.id !== projectId) throw new Error('Respuesta de restauración inválida.');
      return { success: true as const, project: withGroupsOnly(await this.expandDocumentAssets(serverUrl, token, data.project as ProjectSimulation)) };
    });
  }

  /**
   * Bloquea o desbloquea una propuesta (ADR 0016, solo ADMIN): `PUT /api/projects/:id/lock` con CAS sobre `baseVersion`.
   * `conflict`: la versión cambió en la nube (409 con `serverVersion`); `code`: `admin_only` (403), `proposal_trashed` (409).
   * La propuesta confirmada llega con sus imágenes y, si quedó bloqueada, con su `lock`.
   */
  static async setProjectLock(serverUrl: string, token: string, projectId: string, locked: boolean, baseVersion: number): Promise<
    { success: true; project: ProjectSimulation } | { success: false; error: string; code?: string; conflict?: boolean; notFound?: boolean }
  > {
    return attempt('Error de conexión al cambiar el bloqueo', async () => {
      const res = await this.send(serverUrl, token, withAssetRefs(`/api/projects/${encodeURIComponent(projectId)}/lock`), { method: 'PUT', body: { locked, baseVersion } });
      if (!res.ok && [403, 404, 409].includes(res.status)) {
        const body = await res.json().catch(() => null);
        const code = typeof body?.code === 'string' ? body.code : undefined;
        const error = typeof body?.error === 'string' && body.error ? body.error : 'No se pudo cambiar el bloqueo.';
        return { success: false as const, error, code, conflict: res.status === 409 && !code, notFound: res.status === 404 };
      }
      const data = await readSuccess(res, 'Error al cambiar el bloqueo');
      const project = data.project && { ...data.project, version: data.project.version ?? data.version };
      if (!project || project.id !== projectId || !Number.isSafeInteger(project.version)) throw new Error('Respuesta de bloqueo inválida.');
      return { success: true as const, project: withGroupsOnly(await this.expandDocumentAssets(serverUrl, token, project as ProjectSimulation)) };
    });
  }

  /** Push: Subir proyectos locales modificados hacia el servidor */
  static async pushProjects(serverUrl: string, token: string, projects: ProjectSimulation[]): Promise<SyncPushResult> {
    return attempt<SyncPushResult>('Error de conexión al enviar proyectos', async () => {
      const documents = projects.map(withGroupsOnly);
      const push = (body: ProjectSimulation[]) => this.send(serverUrl, token, withAssetRefs('/api/sync/push'), { method: 'POST', body: { projects: body } });
      let res = await push(await this.compactDocumentAssets(serverUrl, documents));
      if (res.status === 400 && (await responseCode(res)) === UNKNOWN_DOCUMENT_ASSET) {
        // The server lacks an image it was referenced by (another organization, restored database): send the images once.
        serverDocumentAssets.get(this.cleanUrl(serverUrl))?.clear();
        res = await push(documents);
      }
      const data = await this.expandDocumentAssets(serverUrl, token, await readSuccess(res, 'Error al subir proyectos'));

      const ids = projects.map((project) => project.id);
      const unconfirmed = (result: SyncPushOutcome) => result.status !== 'conflict' && !result.project;
      if (Array.isArray(data.results) && data.results.some((result: any) => result.awaitingConfirmation !== undefined)) throw new Error('Confirmación de sincronización inválida.');
      // Legacy servers acknowledge versions without returning the canonical document.
      // Read back once; never guess a confirmed document from the submitted payload.
      if (Array.isArray(data.results) && data.results.some(unconfirmed)) {
        const expected = new Set(ids);
        if (data.results.length !== projects.length || data.results.some((result: SyncPushOutcome) => typeof result.id !== 'string' || !result.id || !acknowledges(result, expected, PROJECT_STATUSES))) throw new Error('Confirmación de sincronización inválida.');
        const readback = await this.pullProjects(serverUrl, token);
        const pending = (result: SyncPushOutcome) => ({ ...result, awaitingConfirmation: true });
        if (!readback.success || !readback.projects) return { success: true, results: data.results.map((result: SyncPushOutcome) => unconfirmed(result) ? pending(result) : result), message: 'El servidor guardó cambios; su confirmación sigue pendiente.' };
        data.results = data.results.map((result: SyncPushOutcome) => {
          if (result.status === 'conflict' || result.project) return result;
          const confirmed = readback.projects!.find((project) => project.id === result.id);
          if (!confirmed || !Number.isSafeInteger(confirmed.version) || confirmed.version! < result.version || !confirmed.client || !confirmed.specs || !confirmed.rates || !confirmed.financials) return pending(result);
          if (confirmed.version !== result.version) return { id: result.id, originalId: result.originalId, status: 'conflict', serverVersion: confirmed.version, localVersion: result.version, serverProject: confirmed };
          return { ...result, project: confirmed };
        });
      }
      return { success: true, message: data.message, serverTimestamp: data.serverTimestamp, results: validatePushResults(data.results, ids, 'project').map(outcomeWithGroupsOnly) };
    });
  }

  /** Eliminar un proyecto en el servidor: a la papelera o, con `permanent`, definitivamente. */
  static async deleteProject(serverUrl: string, token: string, projectId: string, permanent = false, baseVersion?: number): Promise<boolean> {
    return this.sendOk(serverUrl, token, 'DELETE', `/api/projects/${encodeURIComponent(projectId)}?permanent=${permanent}${baseVersion !== undefined ? `&baseVersion=${baseVersion}` : ''}`);
  }

  static async restoreProject(serverUrl: string, token: string, projectId: string, baseVersion?: number): Promise<boolean> {
    return this.sendOk(serverUrl, token, 'POST', `/api/projects/${encodeURIComponent(projectId)}/restore?baseVersion=${baseVersion ?? ''}`);
  }

  /** Pull: Descargar catálogo global de equipos desde el servidor */
  static async pullEquipment(serverUrl: string, token: string, options: TransportOptions = {}): Promise<{ success: boolean; items?: SolarEquipmentItem[]; deletedIds?: string[]; error?: string }> {
    return attempt('Error de conexión al obtener equipos', async () => {
      const data = await readSuccess(await this.send(serverUrl, token, '/api/equipment', { label: 'La descarga del catálogo', options }), 'Error al descargar catálogo de equipos');
      return { success: true, items: data.items || [], deletedIds: data.deletedIds || [] };
    });
  }

  /** Push: Subir lote de equipos locales hacia el servidor */
  static async pushEquipmentBatch(serverUrl: string, token: string, items: SolarEquipmentItem[]): Promise<{ success: boolean; count?: number; results?: EquipmentPushOutcome[]; error?: string }> {
    return attempt('Error de conexión al enviar equipos', async () => {
      const data = await readSuccess(await this.send(serverUrl, token, '/api/equipment/batch', { method: 'POST', body: { items } }), 'Error al subir equipos');
      return { success: true, count: data.count, results: validatePushResults(data.results, items.map((item) => item.id), 'item') };
    });
  }

  static async deleteEquipment(serverUrl: string, token: string, equipmentId: string, baseVersion?: number): Promise<boolean> {
    return this.sendOk(serverUrl, token, 'DELETE', `/api/equipment/${encodeURIComponent(equipmentId)}${baseVersion !== undefined ? `?baseVersion=${baseVersion}` : ''}`);
  }

  /**
   * Registros de precio (ADR 0006). Un 404 significa «API sin esta función»: `unsupported`, sin mensaje de error, y el
   * llamador conserva su cola. `doing` completa los textos de fallo.
   */
  private static async prices<T extends object>(serverUrl: string, token: string, path: string, doing: string, read: (data: any) => T, request?: ApiRequest): Promise<({ status: 'ok' } & T) | Unavailable> {
    try {
      const res = await this.send(serverUrl, token, `/api/equipment-prices${path}`, request);
      if (res.status === 404) return { status: 'unsupported' };
      return { status: 'ok', ...read(await readSuccess(res, `Error al ${doing}`)) };
    } catch (err) {
      return { status: 'error', error: networkErrorMessage(err, `Error de conexión al ${doing}`) };
    }
  }

  static async pushPriceObservations(serverUrl: string, token: string, batch: PriceObservationBatch): Promise<PriceBatchOutcome> {
    return this.prices(serverUrl, token, '/batch', 'enviar registros de precio', (data) => ({ observations: priceItemResults(data.observations), voids: priceItemResults(data.voids) }), { method: 'POST', body: batch });
  }

  /** Precio genérico vigente por equipo (`GET /api/equipment-prices/generic`). */
  static async fetchGenericPrices(serverUrl: string, token: string): Promise<{ status: 'ok'; prices: Record<string, GenericPriceInfo> } | Unavailable> {
    return this.prices(serverUrl, token, '/generic', 'descargar precios genéricos', (data) => {
      const prices: Record<string, GenericPriceInfo> = {};
      for (const [id, raw] of Object.entries((data.prices && typeof data.prices === 'object' ? data.prices : {}) as Record<string, any>)) {
        if (raw && Number.isFinite(raw.priceUSD) && raw.priceUSD > 0 && typeof raw.observedAt === 'string' && isObservationId(raw.observationId))
          prices[id] = { priceUSD: raw.priceUSD, observedAt: raw.observedAt, observationId: raw.observationId };
      }
      return { prices };
    });
  }

  /** Historial de un equipo, más recientes primero, paginado por `seq` (`before`). */
  static async fetchPriceHistory(serverUrl: string, token: string, equipmentId: string, options: { limit?: number; before?: number | null; filter?: PriceHistoryFilter } = {}): Promise<{ status: 'ok'; observations: EquipmentPriceObservation[]; nextBefore: number | null; suppliers?: string[] } | Unavailable> {
    const query = new URLSearchParams({ equipmentId });
    if (options.limit !== undefined) query.set('limit', String(options.limit));
    if (options.before !== undefined && options.before !== null) query.set('before', String(options.before));
    // Sin filtro la consulta es la de siempre; una API anterior a los filtros los ignora (la vista vuelve a filtrar).
    for (const [key, value] of priceHistoryFilterParams(options.filter ?? {})) query.append(key, value);
    return this.prices(serverUrl, token, `?${query.toString()}`, 'descargar el historial de precios', (data) => ({
      observations: (Array.isArray(data.observations) ? data.observations : []) as EquipmentPriceObservation[],
      nextBefore: (Number.isSafeInteger(data.nextBefore) ? data.nextBefore : null) as number | null,
      ...(Array.isArray(data.suppliers) ? { suppliers: data.suppliers.filter((name: unknown): name is string => typeof name === 'string') as string[] } : {}),
    }));
  }

  /** Pull: Descargar matriz tarifaria eléctrica (SIE / CEPM) desde el servidor */
  static async fetchTariffMatrix(serverUrl: string, token: string, options: TransportOptions = {}): Promise<{ success: boolean; matrix?: GlobalTariffMatrix | null; error?: string }> {
    return attempt('Error de conexión al obtener tarifas', async () => {
      const data = await readTariffs(await apiFetch(serverUrl, token, '/api/tariffs', { label: 'La descarga de tarifas', options }), 'Error al descargar tarifas del servidor');
      return { success: true, matrix: data.matrix || null };
    });
  }

  /** Push: Sincronizar matriz tarifaria eléctrica con el servidor */
  static async syncTariffMatrix(serverUrl: string, token: string, matrix: GlobalTariffMatrix): Promise<{ success: boolean; message?: string; error?: string }> {
    return attempt('Error de conexión al subir tarifas', async () => {
      const data = await readTariffs(await apiFetch(serverUrl, token, '/api/tariffs/sync', { method: 'POST', body: { matrix } }), 'Error al guardar tarifas en el servidor');
      return { success: true, message: data.message || 'Tarifas sincronizadas correctamente' };
    });
  }
}
