import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Info } from 'lucide-react';
import { anchorVisible, computeTipPosition, scrollMovesAnchor, scrollReaction, type TipRect, type TipSide } from './infoTipPosition';
import { useShellMode } from '../../../../features/shell/useShellMode';

/** ¿El ⓘ se ve dentro de la ventana y de sus ancestros con scroll o recorte (el dock)? */
function isInView(element: HTMLElement): boolean {
  const clips: TipRect[] = [];
  for (let node = element.parentElement; node && node !== document.body; node = node.parentElement) {
    const { overflowX, overflowY } = window.getComputedStyle(node);
    if (/(auto|scroll|hidden|clip)/.test(overflowX + overflowY)) clips.push(node.getBoundingClientRect());
  }
  return anchorVisible(element.getBoundingClientRect(), clips, { width: window.innerWidth, height: window.innerHeight });
}

export interface InfoTipProps {
  /** Explicación completa: va solo en el tooltip, que el botón describe con `aria-describedby`. */
  text: string;
  /** Nombre accesible corto del botón (no repite el texto). Por defecto «Más información». */
  label?: string;
  /** Dónde se abre; por defecto, encima y hacia la izquierda. */
  side?: TipSide;
}

/** Retardo de cierre: deja al puntero cruzar el hueco entre el ⓘ y el tooltip (WCAG 1.4.13, «hoverable»). */
const CLOSE_DELAY_MS = 150;

/**
 * Ícono ⓘ que sustituye a los párrafos explicativos. El tooltip se abre con puntero o foco, se posiciona con
 * `position: fixed` (no lo recorta el overflow del dock) acotado a la ventana, y Escape lo cierra sin mover el foco
 * (WCAG 1.4.13). El scroll de un ancestro o de la ventana lo cierra si se abrió con el puntero; con foco de teclado lo
 * recoloca mientras el ⓘ siga a la vista. El cambio de tamaño lo cierra. El puntero puede pasar al tooltip: React propaga mouseenter/leave a través del portal y el cierre lleva retardo.
 */
export const InfoTip: React.FC<InfoTipProps> = ({ text, label = 'Más información', side }) => {
  const id = useId();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const tipRef = useRef<HTMLSpanElement>(null);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Tras montar, el tooltip va en un portal a `body`: ni el overflow ni el apilamiento del dock (barra lateral) lo tapan.
  // Dentro de un <dialog> modal el portal va al propio diálogo: lo que queda fuera de la capa superior no se ve.
  const [host, setHost] = useState<HTMLElement | null>(null);
  useEffect(() => { setHost(buttonRef.current?.closest('dialog') ?? document.body); }, []);
  // Shell móvil (táctil): tocar el ⓘ abre y vuelve a tocar cierra; el ratón emulado y el foco no lo abren solos.
  const touch = useShellMode() === 'mobile';
  const [pinned, setPinned] = useState(false);
  const open = touch ? pinned && !dismissed : (hovered || focused) && !dismissed;

  const place = useCallback(() => {
    const button = buttonRef.current;
    const tip = tipRef.current;
    if (!button || !tip) return;
    const anchor = button.getBoundingClientRect();
    const size = tip.getBoundingClientRect();
    const { left, top } = computeTipPosition(anchor, { width: size.width, height: size.height }, { width: window.innerWidth, height: window.innerHeight }, side);
    setPos({ left, top });
  }, [side]);

  const cancelClose = () => { if (closeTimer.current) { clearTimeout(closeTimer.current); closeTimer.current = null; } };
  useEffect(() => cancelClose, []);

  useEffect(() => {
    if (!open) { setPos(null); return undefined; }
    place();
    // El tooltip es `fixed`: si el dock, otro ancestro o la ventana se desplazan, el abierto con puntero se cierra en vez
    // de quedarse fijo tapando otros controles. Con foco de teclado (Tab hasta un ⓘ fuera de vista hace que el navegador
    // desplace el dock) sigue al ⓘ mientras esté a la vista. El scroll de un contenedor ajeno no lo toca; el resize lo
    // cierra. Vuelve a abrirse al salir y volver a entrar con el puntero o el foco.
    const onScroll = (event: Event) => {
      const button = buttonRef.current;
      const movesAnchor = scrollMovesAnchor(event.target, button);
      const focused = document.activeElement === button;
      // isInView recorre los ancestros: solo se calcula cuando decide algo (scroll que mueve un ⓘ con foco).
      const reaction = scrollReaction({ movesAnchor, focused, anchorInView: movesAnchor && focused && button ? isInView(button) : false });
      if (reaction === 'follow') place();
      else if (reaction === 'close') setDismissed(true);
    };
    // En móvil, la barra del navegador cambia solo la altura al desplazar: eso no lo cierra; un cambio de ancho (giro), sí.
    let lastWidth = window.innerWidth;
    const onResize = () => {
      if (touch && window.innerWidth === lastWidth) { place(); return; }
      lastWidth = window.innerWidth;
      setDismissed(true);
    };
    // Táctil: tocar fuera del ⓘ y del tooltip lo cierra.
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!touch || !target) return;
      if (buttonRef.current?.contains(target) || tipRef.current?.contains(target)) return;
      setDismissed(true);
    };
    document.addEventListener('pointerdown', onPointerDown);
    // Escape cierra también cuando solo hay puntero (sin foco en el ⓘ). El listener vive solo mientras está abierto.
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === 'Escape') setDismissed(true); };
    window.addEventListener('resize', onResize);
    window.addEventListener('scroll', onScroll, true);
    document.addEventListener('keydown', onKeyDown);
    // Dentro de un paso que no deja pasar el teclado a la app (`PlatformShell`), `document` no recibe Escape: se escucha antes.
    if (buttonRef.current?.closest('[data-key-shield]')) window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('resize', onResize);
      window.removeEventListener('scroll', onScroll, true);
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('pointerdown', onPointerDown);
    };
  }, [open, place, text, touch]);

  // Al cerrarse (Escape, scroll, toque fuera) en táctil, el siguiente toque vuelve a abrir.
  useEffect(() => {
    if (touch && dismissed) { setPinned(false); setDismissed(false); }
  }, [touch, dismissed]);

  const tooltip = (
    <span
      ref={tipRef}
      role="tooltip"
      id={id}
      style={{ left: pos?.left ?? 0, top: pos?.top ?? 0 }}
      className={`fixed z-[1200] w-64 whitespace-pre-line rounded-md border border-pd-border bg-pd-panel px-2.5 py-2 text-left text-xs font-normal leading-snug text-pd-text shadow-lg ${open && pos ? 'visible' : 'invisible'}`}
    >
      {text}
    </span>
  );

  return (
    <span
      className="relative inline-flex"
      onMouseEnter={() => { cancelClose(); setHovered(true); }}
      onMouseLeave={() => {
        cancelClose();
        closeTimer.current = setTimeout(() => { closeTimer.current = null; setHovered(false); if (!focused) setDismissed(false); }, CLOSE_DELAY_MS);
      }}
      onFocus={() => { setFocused(true); }}
      onBlur={() => { setFocused(false); if (!hovered) setDismissed(false); }}
      onKeyDown={(event) => { if (event.key === 'Escape' && open) { setDismissed(true); event.stopPropagation(); } }}
    >
      <button
        ref={buttonRef}
        type="button"
        aria-label={label}
        aria-describedby={id}
        aria-expanded={touch ? open : undefined}
        // Con `!`: las vistas con estilos propios para `button` (Resumen) le ponían relleno y borde, y el icono quedaba en nada.
        onClick={touch ? () => setPinned((value) => !value) : undefined}
        className={touch
          // Área táctil de 44 px (pseudo-elemento) sin cambiar la altura de la fila.
          ? "relative inline-flex !h-5 !min-h-0 !w-5 cursor-pointer items-center justify-center rounded-md !border-0 !bg-transparent !p-0 text-pd-muted before:absolute before:-inset-3 before:content-['']"
          : 'inline-flex !h-5 !min-h-0 !w-5 cursor-help items-center justify-center rounded-md !border-0 !bg-transparent !p-0 text-pd-muted hover:text-pd-text focus-visible:text-pd-text'}
      >
        <Info size={14} strokeWidth={2} aria-hidden="true" />
      </button>
      {host ? createPortal(tooltip, host) : tooltip}
    </span>
  );
};
