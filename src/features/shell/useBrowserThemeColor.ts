import { useEffect } from 'react';
import { browserThemeColor, type ShellMode } from './shellMode';

/** Mantiene `<meta name="theme-color">` (barra del sistema en el teléfono y en la PWA) al día con el shell y el tema. */
export function useBrowserThemeColor(shell: ShellMode, dark: boolean): void {
  useEffect(() => {
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', browserThemeColor({ shell, dark }));
  }, [shell, dark]);
}
