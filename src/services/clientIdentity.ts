import { version } from '../../package.json';
import { CLIENT_HEADER, formatClientHeader } from '../../shared/clientVersion';
import { isElectron, viteClientFlag } from '../platform/runtime';

export type ClientName = 'desktop' | 'web';

export interface ClientNameEnv {
  /** Hay puente de Electron (`window.electronAPI`). */
  electron: boolean;
  /** `import.meta.env.VITE_SOLARSIM_CLIENT` (`web` en `npm run build:web`). */
  viteClient: string | undefined;
  /** Corre en un navegador (`window` existe). */
  browser: boolean;
}

/**
 * Puro: Electron es `desktop`; la compilación web o un navegador sin Electron es `web`. Fuera de un navegador (scripts
 * de Node que hablan con la API: ensayos, compatibilidad) sigue siendo `desktop`.
 */
export function resolveClientName(env: ClientNameEnv): ClientName {
  if (env.electron) return 'desktop';
  if (env.viteClient === 'web' || env.browser) return 'web';
  return 'desktop';
}

/** Identidad que el cliente presenta a la API (`X-SolarSim-Client`); la versión sale de package.json en la compilación. */
export const CLIENT_NAME: ClientName = resolveClientName({ electron: isElectron(), viteClient: viteClientFlag(), browser: typeof window !== 'undefined' });
export const CLIENT_VERSION: string = version;
export const CLIENT_IDENTITY_HEADER = CLIENT_HEADER;
export const CLIENT_IDENTITY_VALUE = formatClientHeader(CLIENT_NAME, CLIENT_VERSION);

/** Identidad del cliente en una solicitud, conservando la forma de los encabezados que recibió. */
export function withClientIdentity(headers: HeadersInit | undefined): HeadersInit {
  if (headers instanceof Headers) { const copy = new Headers(headers); copy.set(CLIENT_IDENTITY_HEADER, CLIENT_IDENTITY_VALUE); return copy; }
  if (Array.isArray(headers)) return [...headers.filter(([name]) => name.toLowerCase() !== CLIENT_IDENTITY_HEADER.toLowerCase()), [CLIENT_IDENTITY_HEADER, CLIENT_IDENTITY_VALUE]];
  return { ...headers, [CLIENT_IDENTITY_HEADER]: CLIENT_IDENTITY_VALUE };
}
