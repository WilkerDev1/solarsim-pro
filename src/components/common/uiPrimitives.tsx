import React from 'react';
import { AlertCircle, CheckCircle2 } from 'lucide-react';

/** Controles que reciben el foco con Tab dentro de un diálogo (lo que no está deshabilitado). */
export const FOCUSABLE_CONTROLS = 'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled)';

interface TabKeyEvent { key: string; shiftKey: boolean; preventDefault(): void }

/**
 * Foco atrapado en un diálogo: Tab desde el último control vuelve al primero y Mayús+Tab desde el primero va al último.
 * `skipHidden` ignora los controles dentro de `[hidden]`; con `containerIsEdge` el propio contenedor enfocado cuenta como
 * borde (el diálogo recién abierto con `tabIndex={-1}`). Otras teclas no hacen nada.
 */
export function trapTabFocus(event: TabKeyEvent, container: HTMLElement | null, selector = FOCUSABLE_CONTROLS, options: { skipHidden?: boolean; containerIsEdge?: boolean } = {}): void {
  if (event.key !== 'Tab' || !container) return;
  const items = Array.from(container.querySelectorAll<HTMLElement>(selector)).filter((el) => !options.skipHidden || !el.closest('[hidden]'));
  const first = items[0], last = items.at(-1);
  if (!first || !last) return;
  const active = document.activeElement;
  const at = (edge: HTMLElement) => active === edge || (!!options.containerIsEdge && active === container);
  if (event.shiftKey ? at(first) : at(last)) {
    event.preventDefault();
    (event.shiftKey ? last : first).focus();
  }
}

/** Aviso de resultado de Ajustes: verde si salió bien, rosa si no (`FailIcon` cambia el icono del fallo). */
export const ResultNote: React.FC<{ ok: boolean; pad?: string; FailIcon?: React.ElementType; textClassName?: string; children: React.ReactNode }> = ({ ok, pad = 'p-2.5', FailIcon = AlertCircle, textClassName, children }) => (
  <div className={`${pad} rounded-xl text-xs flex items-center gap-2 ${ok ? 'bg-emerald-50 border border-emerald-200 text-emerald-700 dark:bg-emerald-950/40 dark:border-emerald-800' : 'bg-rose-50 border border-rose-200 text-rose-700 dark:bg-rose-950/40 dark:border-rose-800'}`}>
    {ok ? <CheckCircle2 className="w-4 h-4 shrink-0" /> : <FailIcon className="w-4 h-4 shrink-0" />}
    <span className={textClassName}>{children}</span>
  </div>
);

/** Tarjeta de una sección de Ajustes (`data-settings-card`, que el shell móvil aplana). `className` añade espaciado y disposición. */
export const SettingsCard: React.FC<{ className?: string; children: React.ReactNode } & React.HTMLAttributes<HTMLDivElement>> = ({ className = 'p-6', children, ...rest }) => (
  <div data-settings-card="" className={`bg-white dark:bg-[#18181b] border border-slate-200/80 dark:border-[#27272a] rounded-2xl shadow-xs ${className}`} {...rest}>{children}</div>
);
