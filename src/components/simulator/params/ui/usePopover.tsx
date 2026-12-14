import React from 'react';
import { Check } from 'lucide-react';
import { cx } from './cx';
import { placePopover, type PopoverPlacement } from './selectNavigation';

/**
 * Lo común de los paneles en portal del dock (`SelectField`, `FieldMenu`): se colocan al abrir y al desplazar o
 * redimensionar cualquier contenedor (el dock hace scroll), y un clic fuera los cierra sin mover el foco.
 */
export function usePopover(open: boolean, desiredHeight: number, onOutside: () => void, anchorOf: (trigger: HTMLButtonElement) => Element = (trigger) => trigger) {
  const triggerRef = React.useRef<HTMLButtonElement>(null);
  const panelRef = React.useRef<HTMLDivElement>(null);
  const [place, setPlace] = React.useState<PopoverPlacement | null>(null);

  const reposition = React.useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    setPlace(placePopover(anchorOf(trigger).getBoundingClientRect(), { width: window.innerWidth, height: window.innerHeight }, desiredHeight));
  }, [desiredHeight]);

  React.useLayoutEffect(() => {
    if (!open) return undefined;
    reposition();
    window.addEventListener('resize', reposition);
    window.addEventListener('scroll', reposition, true);
    return () => {
      window.removeEventListener('resize', reposition);
      window.removeEventListener('scroll', reposition, true);
    };
  }, [open, reposition]);

  React.useEffect(() => {
    if (!open) return undefined;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (triggerRef.current?.contains(target) || panelRef.current?.contains(target)) return;
      onOutside();
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [open]);

  return { triggerRef, panelRef, place, setPlace };
}

export const POPOVER_PANEL_CLASS = 'pd-select-panel fixed z-[1100] w-max max-w-[min(20rem,calc(100vw-1rem))] overflow-y-auto overscroll-contain rounded-lg border border-pd-border bg-pd-panel p-1 shadow-lg';

/** Contenido de una fila del panel: ✓ si está elegida, etiqueta y dato secundario en mono. */
export const PopoverRowContent: React.FC<{ checked: boolean; label: string; hint?: string }> = ({ checked, label, hint }) => (
  <>
    <Check size={14} strokeWidth={2.5} aria-hidden="true" className={cx('flex-none', !checked && 'invisible')} />
    <span className="min-w-0 flex-1 truncate">{label}</span>
    {hint && <span className="flex-none pl-2 font-mono text-[11px] font-medium text-pd-muted">{hint}</span>}
  </>
);
