/**
 * Shell responsivo (web móvil). Puro: decide qué cromo monta la app según el ancho y la plataforma.
 *
 * - Electron es siempre `desktop`, a cualquier ancho (la pantalla dividida estrecha conserva la interfaz de escritorio).
 * - Web con 1024 px o más: `desktop`, exactamente la misma interfaz que Electron.
 * - Web con menos de 1024 px: `mobile`, con el asistente como pantalla principal.
 *
 * Es una sola app: cambiar de shell solo cambia el cromo (dock o barra superior) y la colocación del asistente; el store,
 * la sesión del asistente y la vista activa son los mismos y cruzar el umbral no remonta el panel del asistente.
 */
export type ShellMode = 'desktop' | 'mobile';
/** Qué se ve en el shell móvil: la conversación o la vista activa. No se persiste. */
export type MobileSurface = 'chat' | 'view';

/** Primer ancho con interfaz de escritorio en web (el mínimo de la ventana de Electron, PRODUCT.md). */
export const DESKTOP_SHELL_MIN_PX = 1024;
/** Alto de la barra superior móvil, sin el área segura (`--mobile-topbar-h` en index.css). */
export const MOBILE_TOPBAR_PX = 48;

/** Lienzo del shell móvil (`--ms-bg` en index.css): la barra de estado y la de navegación del teléfono llevan el mismo. */
export const MOBILE_CANVAS = { light: '#f6f6f4', dark: '#0b0b0e' } as const;
/** `theme-color` de la página: en móvil, el lienzo del tema de la app (no el del sistema); en escritorio, el de siempre. */
export function browserThemeColor({ shell, dark }: { shell: ShellMode; dark: boolean }): string {
  return shell === 'mobile' ? MOBILE_CANVAS[dark ? 'dark' : 'light'] : '#10141d';
}

export function shellMode({ viewportWidth, isElectron }: { viewportWidth: number; isElectron: boolean }): ShellMode {
  if (isElectron || !Number.isFinite(viewportWidth)) return 'desktop';
  return viewportWidth >= DESKTOP_SHELL_MIN_PX ? 'desktop' : 'mobile';
}

export interface ShellChrome {
  /** Dock vertical de navegación (escritorio). */
  primaryDock: boolean;
  mobileTopBar: boolean;
  mobileNavDrawer: boolean;
  /** Portada del asistente al estilo Copilot (solo con la conversación vacía). */
  assistantHome: boolean;
}

/** Cromo de cada shell: el escritorio nunca monta el del móvil, ni al revés. */
export function shellChrome(shell: ShellMode): ShellChrome {
  const mobile = shell === 'mobile';
  return { primaryDock: !mobile, mobileTopBar: mobile, mobileNavDrawer: mobile, assistantHome: mobile };
}

/**
 * Superficie que de verdad se muestra en móvil: sin asistente disponible (apagado en Ajustes, oculto por la organización en
 * esa vista o en la papelera) solo queda la vista.
 */
export function effectiveMobileSurface({ surface, assistantAvailable }: { surface: MobileSurface; assistantAvailable: boolean }): MobileSurface {
  return assistantAvailable ? surface : 'view';
}

/** Teclado virtual: lo que tapa por abajo, según `visualViewport` (iOS no encoge el viewport de diseño). */
export function keyboardInset({ innerHeight, viewportHeight, offsetTop }: { innerHeight: number; viewportHeight: number; offsetTop: number }): number {
  const inset = innerHeight - viewportHeight - offsetTop;
  return Number.isFinite(inset) && inset > 0 ? Math.round(inset) : 0;
}

/** Ancho de la hoja del documento (`.pdf-page`) y margen lateral del lienzo en móvil. */
export const PDF_PAGE_PX = 850;
export const PDF_MOBILE_GUTTER_PX = 12;

/** Escala visual de la hoja en móvil para que quepa entera a lo ancho (nunca amplía; nunca se aplica a `.pdf-page`). */
export function pdfCanvasScale(viewportWidth: number): number {
  if (!Number.isFinite(viewportWidth)) return 1;
  const scale = (viewportWidth - 2 * PDF_MOBILE_GUTTER_PX) / PDF_PAGE_PX;
  return Math.round(Math.max(0.3, Math.min(1, scale)) * 1000) / 1000;
}
