import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { CirclePause, CirclePlay, KeyRound, Pencil, Shield, UserRoundX, type LucideIcon } from 'lucide-react';
import type { TeamAccount } from '../../../../shared/accounts';
import type { AccountAction } from '../../../features/accounts/teamAccounts';

const ITEMS: Record<AccountAction, { label: string; icon: LucideIcon; note?: string }> = {
  edit: { label: 'Editar datos', icon: Pencil },
  reset: { label: 'Restablecer contraseña', icon: KeyRound },
  role: { label: 'Rol y permisos', icon: Shield },
  suspend: { label: 'Suspender', icon: CirclePause, note: 'Puede reactivarse después' },
  reactivate: { label: 'Reactivar', icon: CirclePlay, note: 'Entrará con su contraseña de siempre' },
  remove: { label: 'Quitar acceso', icon: UserRoundX, note: 'Sus propuestas se quedan en Electsun' },
};

/** Menú de una fila, fijo a la ventana: ni la tabla ni su desplazamiento lo recortan. */
export function AccountActionsMenu({ account, actions, anchor, onSelect, onClose }: {
  account: TeamAccount; actions: AccountAction[]; anchor: HTMLElement; onSelect: (action: AccountAction) => void; onClose: () => void;
}) {
  const menu = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{ top: number; right: number } | null>(null);
  useLayoutEffect(() => {
    const button = anchor.getBoundingClientRect();
    const height = menu.current?.offsetHeight ?? 0;
    const below = button.bottom + 6;
    setPosition({ top: Math.max(8, below + height > window.innerHeight - 8 ? button.top - height - 6 : below), right: Math.max(8, document.documentElement.clientWidth - button.right) });
  }, [anchor]);
  useEffect(() => { if (position) menu.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus({ preventScroll: true }); }, [position]);
  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => { const target = event.target as Node; if (!menu.current?.contains(target) && !anchor.contains(target)) onClose(); };
    // Fijo a la ventana: se cierra si el botón se mueve (no con el desplazamiento que lo trajo a la vista al pulsarlo).
    const { top, left } = anchor.getBoundingClientRect();
    const onMove = () => { const now = anchor.getBoundingClientRect(); if (Math.abs(now.top - top) > 4 || Math.abs(now.left - left) > 4) onClose(); };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('scroll', onMove, true);
    window.addEventListener('resize', onMove);
    return () => { document.removeEventListener('pointerdown', onPointerDown); document.removeEventListener('scroll', onMove, true); window.removeEventListener('resize', onMove); };
  }, [anchor]);
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Tab') return onClose();
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); anchor.focus(); return onClose(); }
    const items = [...menu.current!.querySelectorAll<HTMLElement>('[role="menuitem"]')];
    const index = items.indexOf(document.activeElement as HTMLElement);
    const next = { ArrowDown: index + 1, ArrowUp: index - 1, Home: 0, End: -1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    items.at(next % items.length)?.focus();
  };
  return (
    <div ref={menu} id="ac-menu" role="menu" aria-label={`Acciones para ${account.name}`} className="ac-menu" style={position ?? { top: 0, right: 0, visibility: 'hidden' }} onKeyDown={onKeyDown}>
      {actions.map((action) => {
        const { label, icon: Icon, note } = ITEMS[action];
        return (
          <button key={action} type="button" role="menuitem" tabIndex={-1} className={action === 'remove' ? 'cc-danger ac-menu-last' : undefined} onClick={() => { anchor.focus(); onClose(); onSelect(action); }}>
            <Icon size={15} aria-hidden="true" />
            <span>{label}{note && <small>{note}</small>}</span>
          </button>
        );
      })}
    </div>
  );
}
