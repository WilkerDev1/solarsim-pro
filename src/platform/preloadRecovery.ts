/**
 * Tras un despliegue web, una pestaña abierta puede pedir un chunk que ya no existe (`vite:preloadError`). Se recarga
 * una vez para tomar el `index.html` nuevo; si vuelve a fallar en menos de `PRELOAD_RELOAD_WINDOW_MS`, no recarga de
 * nuevo (guardia anti-bucle en `sessionStorage`).
 *
 * El mismo aviso salta sin red, y recargar entonces cambia la aplicación por la página de error del navegador. Por eso solo
 * se recarga si el chunk lo pidió alguien (no la precarga de fondo), no hay cambios sin guardar y el servidor acaba de
 * responder con la aplicación. El error sigue siempre su curso hasta el ErrorBoundary.
 */
import { isLeaveGuarded } from '../features/shell/viewLeaveGuard';
import { isElectron } from './runtime';

export const PRELOAD_RELOAD_KEY = 'solarsim:preload-reload-at';
export const PRELOAD_RELOAD_WINDOW_MS = 60_000;
const CHECK_TIMEOUT_MS = 10_000;

/** Puro: recargar solo si no hubo una recarga por la misma causa hace poco. */
export function shouldReloadAfterPreloadError(now: number, lastReloadRaw: string | null): boolean {
  const last = Number(lastReloadRaw);
  return !(Number.isFinite(last) && last > 0 && now - last >= 0 && now - last < PRELOAD_RELOAD_WINDOW_MS);
}

/** Fallos de la precarga de fondo: Vite entrega a quien pidió el chunk el mismo error que anuncia. */
const backgroundErrors = new WeakSet<object>();

/** Descarga un chunk por adelantado. Si falla no pasa nada: se vuelve a pedir al abrir la vista. */
export async function preloadInBackground(load: () => Promise<unknown>): Promise<void> {
  try { await load(); } catch (error) { if (error && typeof error === 'object') backgroundErrors.add(error); }
}

/** ¿Responde el servidor con la aplicación? Sin caché: una copia guardada no prueba que haya red. */
async function serverHasApp(target: Window): Promise<boolean> {
  try {
    const response = await target.fetch(new URL('index.html', target.document.baseURI).href, { cache: 'no-store', signal: AbortSignal.timeout(CHECK_TIMEOUT_MS) });
    return response.ok && /text\/html/i.test(response.headers.get('Content-Type') ?? '');
  } catch {
    return false;
  }
}

export function installPreloadErrorRecovery(target: Window | undefined = typeof window === 'undefined' ? undefined : window): void {
  if (!target || isElectron()) return;
  const mayReload = () => {
    if (target.navigator.onLine === false || isLeaveGuarded()) return false;
    try {
      return shouldReloadAfterPreloadError(Date.now(), target.sessionStorage.getItem(PRELOAD_RELOAD_KEY));
    } catch {
      // Sin sessionStorage no hay guardia: mejor no recargar que entrar en bucle.
      return false;
    }
  };
  let checking = false;
  const recover = async (error: unknown) => {
    // El aviso llega antes que el error a quien pidió el chunk: un turno después ya se sabe si fue la precarga.
    await new Promise((resolve) => { setTimeout(resolve, 0); });
    if (checking || (error && typeof error === 'object' && backgroundErrors.has(error)) || !mayReload()) return;
    checking = true;
    try {
      if (!(await serverHasApp(target)) || !mayReload()) return;
      target.sessionStorage.setItem(PRELOAD_RELOAD_KEY, String(Date.now()));
      target.location.reload();
    } catch {
      // Sin poder anotar la recarga, no se recarga.
    } finally {
      checking = false;
    }
  };
  target.addEventListener('vite:preloadError', (event) => { void recover((event as Event & { payload?: unknown }).payload); });
}
