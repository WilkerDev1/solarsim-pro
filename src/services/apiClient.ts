import { fetchWithSessionRetry, fetchWithTransport, type TransportOptions } from './syncService';
import { serverBase } from './clientVersionGate';

/**
 * Adaptadores HTTP con sesión de los servicios de la API: un transporte sustituible por ruta base y la lectura y
 * escritura CAS de una colección. La renovación del token, los plazos y los avisos de sesión viven en `syncService.ts`.
 */

/** Solicitud relativa a la ruta base de un servicio (p. ej. `""`, `?since=…`, `/id`, `/id?baseVersion=2`). */
export type ApiTransport = (path: string, init?: RequestInit) => Promise<Response>;
export type ApiTransportFactory<T = ApiTransport> = (serverUrl: string, token: () => string, options?: TransportOptions) => T;

/** Transporte de un servicio; las pruebas y los agentes inyectan uno sintético. */
export function injectableTransport<T = ApiTransport>(defaultFactory: ApiTransportFactory<T>, onReplaced?: () => void) {
  let factory = defaultFactory;
  return {
    setTransportFactory(next: ApiTransportFactory<T> | null): void {
      factory = next ?? defaultFactory;
      onReplaced?.();
    },
    transport: (serverUrl: string, token: () => string, options?: TransportOptions): T => factory(serverUrl, token, options),
  };
}

/** JSON con sesión bajo `base`. Con `label` (cómo se llama la descarga en un error) admite el plazo por inactividad. */
export const jsonTransport = (base: string, label?: string, defaults?: () => RequestInit): ApiTransportFactory => (serverUrl, token, options) => (path, init = {}) => {
  const url = `${serverBase(serverUrl)}${base}${path}`;
  const request = { ...defaults?.(), ...init, headers: { Authorization: `Bearer ${token()}`, 'Content-Type': 'application/json' } };
  return label ? fetchWithTransport(url, request, label, options) : fetchWithSessionRetry(url, request);
};

/** Cuerpo JSON de una respuesta, o `{}` si no es un objeto. */
export async function readBody(response: Response): Promise<Record<string, any>> {
  const value = await response.json().catch(() => null);
  return value && typeof value === 'object' ? value : {};
}

export const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []);

export type CollectionList<T> =
  | { supported: true; items: T[]; deletedIds: string[]; serverTimestamp: string | null; data: Record<string, any> }
  /** La API es anterior a esta colección (404). */
  | { supported: false };
export interface WriteFailure<T> { ok: false; status: number; error: string; code?: string; record: T | null; data: Record<string, any> }
export type CollectionWrite<T> = { ok: true; record: T; data: Record<string, any> } | WriteFailure<T>;

/**
 * Colección de la organización con el contrato común de la API: `GET ?since=`, `PUT {baseVersion, …}` y
 * `DELETE ?baseVersion=`, con 409 y el registro del servidor cuando la versión no es la esperada.
 */
export function collectionApi<T>(list: string, item: string, texts: { unsupported: string; save: string; remove: string }, normalize?: (record: T) => T) {
  /** Registro del servidor con los campos de recibo en los que confía el store (`baseVersion` = `version`). */
  const record = (raw: unknown): T | null => {
    if (!raw || typeof raw !== 'object' || typeof (raw as { id?: unknown }).id !== 'string') return null;
    const value = raw as T & { version?: number };
    const version = Number.isSafeInteger(value.version) ? value.version! : 0;
    const saved = { ...value, version, baseVersion: version };
    return normalize ? normalize(saved) : saved;
  };
  const failure = (response: Response, data: Record<string, any>, text: string): WriteFailure<T> => ({
    ok: false, status: response.status, error: data.error || text, ...(typeof data.code === 'string' ? { code: data.code } : {}), record: record(data[item]), data,
  });
  return {
    async list(transport: ApiTransport, since?: string | null): Promise<CollectionList<T>> {
      const response = await transport(since ? `?since=${encodeURIComponent(since)}` : '');
      if (response.status === 404) return { supported: false };
      const data = await readBody(response);
      if (!response.ok || !data.success || !Array.isArray(data[list])) throw new Error(data.error || texts.unsupported);
      return {
        supported: true,
        items: data[list].map(record).filter((value: T | null): value is T => !!value),
        deletedIds: strings(data.deletedIds),
        serverTimestamp: typeof data.serverTimestamp === 'string' && Number.isFinite(Date.parse(data.serverTimestamp)) ? data.serverTimestamp : null,
        data,
      };
    },
    async put(transport: ApiTransport, id: string, body: object): Promise<CollectionWrite<T>> {
      const response = await transport(`/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(body) });
      const data = await readBody(response);
      const saved = record(data[item]);
      return response.ok && saved ? { ok: true, record: saved, data } : failure(response, data, texts.save);
    },
    async remove(transport: ApiTransport, id: string, baseVersion: number): Promise<{ ok: boolean; status: number; error: string; code?: string; record: T | null }> {
      const response = await transport(`/${encodeURIComponent(id)}?baseVersion=${baseVersion}`, { method: 'DELETE' });
      if (response.ok) return { ok: true, status: response.status, error: '', record: null };
      const { data: _data, ...result } = failure(response, await readBody(response), texts.remove);
      return result;
    },
  };
}
