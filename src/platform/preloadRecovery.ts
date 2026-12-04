/**
 * Tras un despliegue web, una pestaña abierta puede pedir un chunk que ya no existe (`vite:preloadError`). Se recarga
 * una vez para tomar el `index.html` nuevo; si vuelve a fallar en menos de `PRELOAD_RELOAD_WINDOW_MS`, no recarga de
 * nuevo (guardia anti-bucle en `sessionStorage`) y el error sigue su curso hasta el ErrorBoundary.
 */
import { isElectron } from './runtime';

export const PRELOAD_RELOAD_KEY = 'solarsim:preload-reload-at';
export const PRELOAD_RELOAD_WINDOW_MS = 60_000;

/** Puro: recargar solo si no hubo una recarga por la misma causa hace poco. */
export function shouldReloadAfterPreloadError(now: number, lastReloadRaw: string | null): boolean {
  const last = Number(lastReloadRaw);
  return !(Number.isFinite(last) && last > 0 && now - last >= 0 && now - last < PRELOAD_RELOAD_WINDOW_MS);
}

export function installPreloadErrorRecovery(target: Window | undefined = typeof window === 'undefined' ? undefined : window): void {
  if (!target || isElectron()) return;
  target.addEventListener('vite:preloadError', (event) => {
    let last: string | null = null;
    try {
      last = target.sessionStorage.getItem(PRELOAD_RELOAD_KEY);
    } catch {
      // Sin sessionStorage no hay guardia: mejor no recargar que entrar en bucle.
      return;
    }
    const now = Date.now();
    if (!shouldReloadAfterPreloadError(now, last)) return;
    try {
      target.sessionStorage.setItem(PRELOAD_RELOAD_KEY, String(now));
    } catch {
      return;
    }
    event.preventDefault();
    target.location.reload();
  });
}
