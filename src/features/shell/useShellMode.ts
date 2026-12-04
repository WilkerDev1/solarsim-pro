import { useSyncExternalStore } from 'react';
import { isElectron } from '../../platform/runtime';
import { DESKTOP_SHELL_MIN_PX, shellMode, type ShellMode } from './shellMode';

/** Cambios de ancho: `resize` y, por si el navegador no lo emite al girar o al hacer zoom, la media query del umbral. */
function subscribe(onChange: () => void): () => void {
  if (typeof window === 'undefined') return () => undefined;
  window.addEventListener('resize', onChange);
  window.addEventListener('orientationchange', onChange);
  const query = typeof window.matchMedia === 'function' ? window.matchMedia(`(min-width: ${DESKTOP_SHELL_MIN_PX}px)`) : null;
  query?.addEventListener?.('change', onChange);
  return () => {
    window.removeEventListener('resize', onChange);
    window.removeEventListener('orientationchange', onChange);
    query?.removeEventListener?.('change', onChange);
  };
}

const width = () => (typeof window === 'undefined' ? 1280 : window.innerWidth);

/** Ancho de la ventana, al día. */
export function useViewportWidth(): number {
  return useSyncExternalStore(subscribe, width, () => 1280);
}

const currentShell = (): ShellMode => shellMode({ viewportWidth: width(), isElectron: isElectron() });

/** Shell actual (`desktop` o `mobile`), reactivo al ancho. Electron siempre es `desktop`. */
export function useShellMode(): ShellMode {
  return useSyncExternalStore(subscribe, currentShell, () => 'desktop');
}
