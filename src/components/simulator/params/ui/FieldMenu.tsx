import React from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown } from 'lucide-react';
import { cx } from './cx';
import { moveActiveIndex } from './selectNavigation';
import { PopoverRowContent, usePopover } from './usePopover';

export interface FieldMenuItem {
  label: string;
  /** Dato a la derecha, en mono (p. ej. la tarifa oficial). */
  hint?: string;
  /** Ya aplicado: se marca con ✓, queda deshabilitado y no hace nada. */
  checked?: boolean;
  onSelect: () => void;
}

export interface FieldMenuProps {
  ariaLabel: string;
  items: FieldMenuItem[];
  /** Punto ámbar en la flecha: hay una acción pendiente (p. ej. el precio difiere del oficial). */
  attention?: boolean;
}

export type FieldMenuKeyAction = { type: 'open'; focus: number } | { type: 'close' } | { type: 'focus'; index: number } | null;

/** Teclado del botón de menú (WAI-ARIA menu button): flechas abren y recorren, Escape cierra; Enter y Espacio los resuelve el botón nativo. */
export function fieldMenuKey(open: boolean, key: string, focused: number, count: number): FieldMenuKeyAction {
  if (count <= 0) return null;
  if (!open) return key === 'ArrowDown' ? { type: 'open', focus: 0 } : key === 'ArrowUp' ? { type: 'open', focus: count - 1 } : null;
  if (key === 'Escape') return { type: 'close' };
  if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(key)) return { type: 'focus', index: moveActiveIndex(focused, key, count) };
  return null;
}

const ITEM_HEIGHT = 32;

/**
 * Flecha dentro de un `Field` (ranura derecha) que abre acciones en un portal, con el estilo de `SelectField`.
 * El campo sigue editándose a mano; el panel se alinea con el campo completo, no con la flecha.
 */
export const FieldMenu: React.FC<FieldMenuProps> = ({ ariaLabel, items, attention }) => {
  const menuId = React.useId();
  const itemRefs = React.useRef<Array<HTMLButtonElement | null>>([]);
  const [open, setOpen] = React.useState(false);
  const [focusIndex, setFocusIndex] = React.useState(-1);
  // El panel se alinea con el campo completo (el padre de la flecha).
  const { triggerRef, panelRef, place, setPlace } = usePopover(open, items.length * ITEM_HEIGHT + 8, () => closeMenu(), (trigger) => trigger.parentElement ?? trigger);

  const openMenu = (focus: number) => { setFocusIndex(focus); setOpen(true); };
  const closeMenu = (restoreFocus = false) => {
    setOpen(false);
    setPlace(null);
    setFocusIndex(-1);
    if (restoreFocus) triggerRef.current?.focus();
  };

  const onKeyDown = (event: React.KeyboardEvent) => {
    // Enter mantenido: el primer pulso abre y enfoca un ítem; las repeticiones no deben aplicarlo.
    if (event.repeat && (event.key === 'Enter' || event.key === ' ')) {
      event.preventDefault();
      return;
    }
    const current = itemRefs.current.findIndex(item => item === document.activeElement);
    const action = fieldMenuKey(open, event.key, current, items.length);
    if (!action) {
      // El panel vive al final del body: Tab debe seguir desde la flecha, no desde el portal.
      if (event.key === 'Tab' && open) closeMenu(true);
      return;
    }
    event.preventDefault();
    // Los eventos del portal suben por el árbol de React: Escape no debe cerrar también el dock.
    event.stopPropagation();
    if (action.type === 'open') openMenu(action.focus);
    else if (action.type === 'close') closeMenu(true);
    else setFocusIndex(action.index);
  };

  // El foco entra en el ítem activo en cuanto el panel está colocado.
  React.useEffect(() => {
    if (open && place && focusIndex >= 0) itemRefs.current[focusIndex]?.focus();
  }, [open, place !== null, focusIndex]);

  const panel = open && place && typeof document !== 'undefined'
    ? createPortal(
      <div ref={panelRef} id={menuId} role="menu" aria-label={ariaLabel} onKeyDown={onKeyDown} tabIndex={-1} onBlur={event => {
          const next = event.relatedTarget as Node | null;
          // Cambiar de ventana no cierra el menú; el relleno del panel es enfocable (tabIndex -1).
          if (!document.hasFocus()) return;
          if (!panelRef.current?.contains(next) && next !== triggerRef.current) closeMenu();
        }} style={{ top: place.top, bottom: place.bottom, left: place.left, minWidth: place.minWidth, maxHeight: place.maxHeight }}
        className="pd-select-panel fixed outline-none z-[1100] w-max max-w-[min(20rem,calc(100vw-1rem))] overflow-y-auto overscroll-contain rounded-lg border border-pd-border bg-pd-panel p-1 shadow-lg">
        {items.map((item, index) => (
          <button
            // Clave estable: la etiqueta cambia al aplicar y remontar el botón haría perder el foco.
            key={index}
            ref={element => { itemRefs.current[index] = element; }}
            type="button"
            role="menuitem"
            tabIndex={-1}
            aria-disabled={item.checked || undefined}
            onMouseMove={() => itemRefs.current[index]?.focus()}
            onClick={() => {
              if (!item.checked) item.onSelect();
              closeMenu(true);
            }}
            className={cx(
              'flex h-8 w-full cursor-pointer items-center gap-2 rounded-md border-0 bg-transparent px-2 text-left text-[13px] outline-none focus:bg-pd-field',
              item.checked ? 'cursor-default font-semibold text-pd-accent' : 'font-medium text-pd-text',
            )}
          >
            <PopoverRowContent checked={!!item.checked} label={item.label} hint={item.hint} />
          </button>
        ))}
      </div>,
      document.body,
    )
    : null;

  return (
    <>
      <button ref={triggerRef} type="button" aria-haspopup="menu" aria-expanded={open} aria-controls={open && place ? menuId : undefined} aria-label={ariaLabel} onClick={() => (open ? closeMenu() : openMenu(0))}
        onKeyDown={onKeyDown}
        className="relative -mr-1 flex h-6 w-5 flex-none cursor-pointer items-center justify-center rounded border-0 bg-transparent p-0 text-pd-muted hover:text-pd-text focus-visible:text-pd-text focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-pd-accent">
        <ChevronDown size={16} strokeWidth={2} aria-hidden="true" className={cx('transition-transform duration-150 motion-reduce:transition-none', open && 'rotate-180')} />
        {attention && <span aria-hidden="true" className="absolute right-0 top-0.5 h-1.5 w-1.5 rounded-full bg-pd-warn-text" />}
      </button>
      {panel}
    </>
  );
};
