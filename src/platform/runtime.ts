/**
 * Plataforma de ejecución del renderer: escritorio (Electron, con el puente `window.electronAPI` del preload) o web
 * (navegador). Todo `src/` pregunta aquí en lugar de mirar `window.electronAPI` por su cuenta; la excepción es
 * `src/utils/openExternalUrl.ts`, que recibe el puente por inyección.
 *
 * En web, el despliegue sirve `/runtime-config.json` (`WebRuntimeConfigFile`) y `loadWebRuntimeConfig()` lo lee en
 * `src/main.tsx` antes de montar la app. Sin el archivo (Vite en desarrollo, Electron) vale lo de siempre: la API de
 * producción y el visor predeterminado. Ver docs/WEB_RUNTIME.md.
 */

export type RuntimeKind = 'electron' | 'web';
export type RuntimeEnvironment = 'staging' | 'production' | 'development';

/** Forma de `/runtime-config.json`. `apiOrigin: 'same-origin'` usa el origen de la página; `'none'` u omitido usa producción; `shareViewerOrigin: ''` deshabilita publicar al visor. */
export interface WebRuntimeConfigFile {
  schema?: number;
  environment?: RuntimeEnvironment;
  apiOrigin?: string;
  shareViewerOrigin?: string;
}

export interface RuntimeConfig {
  kind: RuntimeKind;
  /** Entorno declarado por el despliegue web; `null` sin archivo. */
  environment: RuntimeEnvironment | null;
  /** Origen de la API fijado por el despliegue web, ya resuelto y sin barra final; `null` si no lo fija. */
  apiOrigin: string | null;
  /** Origen del visor: `null` = el predeterminado de la app; `''` = publicar al visor deshabilitado en este entorno. */
  shareViewerOrigin: string | null;
  /** `file`: leído de `/runtime-config.json`; `fallback`: desarrollo sin archivo; `failed`: fallo en build web estricto (cerrado). */
  source: 'default' | 'file' | 'fallback' | 'failed';
}

/** API de producción: el valor predeterminado del escritorio y de una web sin `apiOrigin`. */
export const PRODUCTION_API_ORIGIN = 'https://solarsim.electsun.net';
export const RUNTIME_CONFIG_PATH = '/runtime-config.json';
/** Corto: sin archivo la app arranca igual con lo predeterminado. */
export const RUNTIME_CONFIG_TIMEOUT_MS = 2500;
export const SHARE_DISABLED_IN_RUNTIME_TEXT = 'La publicación al visor web está deshabilitada en este entorno (pruebas). Usa la exportación a PDF.';

type ElectronBridge = NonNullable<Window['electronAPI']>;
const ENVIRONMENTS: readonly RuntimeEnvironment[] = ['staging', 'production', 'development'];

const currentWindow = (): (Window & typeof globalThis) | undefined => (typeof window === 'undefined' ? undefined : window);

/** Variable de compilación de `npm run build:web` (`vite.config.ts`); `undefined` en Electron y en `tsx`. */
export function viteClientFlag(): string | undefined {
  try {
    // Sin `?.`: con él Vite no sustituye el campo sino el objeto `env` entero, y todas las `VITE_*` acabarían en el bundle.
    return import.meta.env.VITE_SOLARSIM_CLIENT;
  } catch {
    return undefined;
  }
}

/** Modos de Vite donde valen las excepciones de desarrollo/QA: el servidor de Vite y `vite build --mode qa`. */
const DEV_OR_QA_MODES: readonly string[] = ['development', 'qa'];

/**
 * Entorno de compilación de Vite; `undefined` fuera de Vite (`tsx`, scripts). Cada campo se lee por su nombre para que
 * Vite lo sustituya por su valor: el override solo se lee en desarrollo/QA, así una compilación de producción no lo
 * incluye en el bundle aunque la variable exista al compilar.
 */
function viteEnv(): { DEV?: boolean; MODE?: string; VITE_SOLARSIM_DESKTOP_API_ORIGIN?: string } | undefined {
  try {
    // Comparación literal (sin variable intermedia): Vite sustituye `MODE` y la rama muerta desaparece del bundle.
    const override = import.meta.env.MODE === 'development' || import.meta.env.MODE === 'qa' ? import.meta.env.VITE_SOLARSIM_DESKTOP_API_ORIGIN : undefined;
    return { DEV: import.meta.env.DEV, MODE: import.meta.env.MODE, VITE_SOLARSIM_DESKTOP_API_ORIGIN: override };
  } catch {
    return undefined;
  }
}

/**
 * Compilación de desarrollo o QA: el servidor de Vite (`npm run dev`, `electron:dev`; modo `development`) o
 * `vite build --mode qa`. Nunca `npm run build` (Electron empaquetado, modo `production`) ni `build:web` (modo `web`),
 * donde las excepciones de QA no existen. Se decide por el modo y no por `DEV`: un `vite build` lanzado con
 * `NODE_ENV=development` deja `DEV=true`, pero el modo sigue siendo el de producción.
 */
export function qaFixturesAllowedInBuild(env = viteEnv()): boolean {
  return !!env && typeof env.MODE === 'string' && DEV_OR_QA_MODES.includes(env.MODE);
}

/**
 * Servidor de la API del escritorio. Electron empaquetado usa siempre producción (como la web con `apiOrigin`): el
 * usuario no puede cambiarlo. Solo en compilaciones de desarrollo/QA (`qaFixturesAllowedInBuild`) se acepta otro origen
 * con la variable de compilación `VITE_SOLARSIM_DESKTOP_API_ORIGIN` (p. ej. `VITE_SOLARSIM_DESKTOP_API_ORIGIN=
 * http://localhost:8787 npm run electron:dev`); la lee Vite al compilar y se ignora en `npm run build`.
 */
export function desktopApiOrigin(env = viteEnv()): string {
  const override = qaFixturesAllowedInBuild(env) && typeof env?.VITE_SOLARSIM_DESKTOP_API_ORIGIN === 'string' ? cleanOrigin(env.VITE_SOLARSIM_DESKTOP_API_ORIGIN) : null;
  return override ?? PRODUCTION_API_ORIGIN;
}

/** Puente del preload; `undefined` fuera de Electron. Úsalo solo para capacidades sin adaptador propio aquí. */
export function getElectronBridge(): ElectronBridge | undefined {
  return currentWindow()?.electronAPI ?? undefined;
}

export function isElectron(): boolean {
  return !!getElectronBridge();
}

/** Navegador sin el puente de Electron (incluye `npm run dev` en un navegador). Fuera de un navegador (Node) es web solo si se compiló para web. */
export function isWebRuntime(): boolean {
  if (isElectron()) return false;
  return viteClientFlag() === 'web' || !!currentWindow();
}

const BASE_CONFIG: Omit<RuntimeConfig, 'kind'> = { environment: null, apiOrigin: null, shareViewerOrigin: null, source: 'default' };
let current: Omit<RuntimeConfig, 'kind'> = BASE_CONFIG;

export function getRuntimeConfig(): RuntimeConfig {
  return { ...current, kind: isElectron() ? 'electron' : 'web' };
}

/** Solo pruebas: vuelve a lo predeterminado. */
export function resetRuntimeConfigForTests(): void {
  current = BASE_CONFIG;
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

/** URL http(s) sin credenciales, consulta ni fragmento; http solo en loopback. Devuelve el texto sin barra final. */
function cleanOrigin(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  if (url.username || url.password || url.search || url.hash) return null;
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOOPBACK.has(url.hostname))) return null;
  return `${url.origin}${url.pathname}`.replace(/\/+$/, '');
}

/** Compilación de producción web (`npm run build:web` / `VITE_SOLARSIM_CLIENT=web`): exige `/runtime-config.json` válido. */
export function isStrictWebBuild(): boolean {
  return !isElectron() && viteClientFlag() === 'web';
}

/** Puro: interpreta el contenido de `/runtime-config.json` con el origen de la página. Lo inválido se ignora campo a campo. */
export function resolveWebRuntimeConfig(raw: unknown, pageOrigin: string | undefined): Omit<RuntimeConfig, 'kind' | 'source'> {
  const file = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const environment = ENVIRONMENTS.includes(file.environment as RuntimeEnvironment) ? (file.environment as RuntimeEnvironment) : null;
  let apiOrigin: string | null = null;
  if (file.apiOrigin === 'same-origin') {
    // El origen de la propia página: http solo vale en loopback salvo que la página ya sea así (p. ej. un ensayo local).
    try {
      apiOrigin = pageOrigin ? new URL(pageOrigin).origin : null;
    } catch {
      apiOrigin = null;
    }
  } else if (file.apiOrigin === 'none') {
    apiOrigin = null;
  } else if (typeof file.apiOrigin === 'string') apiOrigin = cleanOrigin(file.apiOrigin);
  let shareViewerOrigin: string | null = null;
  if (file.shareViewerOrigin === '') shareViewerOrigin = '';
  else if (typeof file.shareViewerOrigin === 'string') shareViewerOrigin = cleanOrigin(file.shareViewerOrigin);
  return { environment, apiOrigin, shareViewerOrigin };
}

export interface LoadRuntimeConfigOptions {
  fetchImpl?: typeof fetch;
  pageOrigin?: string;
  timeoutMs?: number;
  /** Si es `true` (por defecto en compilación web `build:web`), un fallo cierra el arranque en lugar de caer a producción. */
  strict?: boolean;
}

/**
 * Lee `/runtime-config.json` una vez al arrancar en web. En compilación web (`strict: true`) falla cerrado (`source:
 * 'failed'`) para que un fallo transitorio en staging nunca desvíe peticiones hacia producción. En desarrollo sin
 * archivo cae al valor predeterminado (`fallback`). En Electron no consulta nada.
 */
export async function loadWebRuntimeConfig(options: LoadRuntimeConfigOptions = {}): Promise<RuntimeConfig> {
  if (!isWebRuntime()) {
    current = BASE_CONFIG;
    return getRuntimeConfig();
  }
  const strict = options.strict ?? isStrictWebBuild();
  const fetchImpl = options.fetchImpl ?? (typeof fetch === 'function' ? fetch : undefined);
  const pageOrigin = options.pageOrigin ?? currentWindow()?.location?.origin;
  try {
    if (!fetchImpl) throw new Error('fetch no disponible');
    const response = await fetchImpl(RUNTIME_CONFIG_PATH, { cache: 'no-store', headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(options.timeoutMs ?? RUNTIME_CONFIG_TIMEOUT_MS) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const raw = JSON.parse(await response.text());
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Configuración inválida');
    current = { ...resolveWebRuntimeConfig(raw, pageOrigin), source: 'file' };
  } catch {
    current = strict
      ? { environment: null, apiOrigin: null, shareViewerOrigin: '', source: 'failed' }
      : { ...BASE_CONFIG, source: 'fallback' };
  }
  return getRuntimeConfig();
}

/** `true` si la compilación web no pudo leer `/runtime-config.json` y debe mostrar reintento en lugar de arrancar contra producción. */
export function isRuntimeConfigFailed(): boolean {
  return isWebRuntime() && current.source === 'failed';
}

/**
 * Origen de la API fijado: el del despliegue web (`apiOrigin`) o, en Electron, `desktopApiOrigin()` (producción salvo el
 * override de desarrollo). `null` solo en una web sin `apiOrigin` (Vite en desarrollo sin archivo).
 */
export function pinnedApiOrigin(): string | null {
  if (isElectron()) return desktopApiOrigin();
  return isWebRuntime() ? current.apiOrigin : null;
}

/** Servidor predeterminado: el fijado por el despliegue web o, si no, producción. */
export function getWebDefaultApiOrigin(): string {
  return pinnedApiOrigin() ?? PRODUCTION_API_ORIGIN;
}

/** `false` solo en web con `shareViewerOrigin: ''` (staging): publicar al visor se deshabilita con `SHARE_DISABLED_IN_RUNTIME_TEXT`. */
export function isSharePublishingAllowedInRuntime(): boolean {
  return !(isWebRuntime() && current.shareViewerOrigin === '');
}

/** Visor fijado por el despliegue web (no vacío); `null` si vale el de la app. */
export function runtimeShareViewerOrigin(): string | null {
  return isWebRuntime() && current.shareViewerOrigin ? current.shareViewerOrigin : null;
}

// ── Capacidades de Electron con adaptador ───────────────────────────────────────────────────────────────────────

/** Lector de archivos copiados en el gestor de archivos (proceso principal); `undefined` en web. */
export function clipboardFileReader(): (() => Promise<{ name: string; bytes: Uint8Array }[]>) | undefined {
  const read = getElectronBridge()?.readClipboardFiles;
  return typeof read === 'function' ? read : undefined;
}

/** Puente del servidor MCP local (solo escritorio). */
export function localMcpBridge(): ElectronBridge['mcp'] | undefined {
  return getElectronBridge()?.mcp;
}

/** Actualizador del escritorio (electron-updater); `undefined` en web, donde se recarga la página. */
export function desktopUpdater(): ElectronBridge | undefined {
  const bridge = getElectronBridge();
  return bridge && typeof bridge.checkForUpdates === 'function' ? bridge : undefined;
}
