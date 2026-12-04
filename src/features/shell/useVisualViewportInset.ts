import { useEffect } from 'react';
import { keyboardInset } from './shellMode';

/**
 * Teclado virtual: publica en `--kb-inset` (en `<html>`) lo que el teclado tapa por abajo, para que el compositor del chat
 * quede a la vista en iOS, que no encoge el viewport de diseño. En Android (`interactive-widget=resizes-content`) vale 0.
 */
export function useVisualViewportInset(active: boolean): void {
  useEffect(() => {
    const viewport = typeof window === 'undefined' ? undefined : window.visualViewport;
    if (!active || !viewport) return;
    const root = document.documentElement;
    const update = () => {
      root.style.setProperty('--kb-inset', `${keyboardInset({ innerHeight: window.innerHeight, viewportHeight: viewport.height, offsetTop: viewport.offsetTop })}px`);
    };
    update();
    viewport.addEventListener('resize', update);
    viewport.addEventListener('scroll', update);
    return () => {
      viewport.removeEventListener('resize', update);
      viewport.removeEventListener('scroll', update);
      root.style.removeProperty('--kb-inset');
    };
  }, [active]);
}
