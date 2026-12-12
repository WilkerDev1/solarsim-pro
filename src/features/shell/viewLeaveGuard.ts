import { useEffect, useReducer, useRef } from 'react';
import type { AppView } from '../../store/types';

/**
 * Guarda común de salida (docs/COMPANY_CENTER.md): la página con cambios sin guardar registra su pregunta y `App` retiene
 * su vista hasta que se responda. Vive en lo que se pinta, no en cada botón: toda escritura de `activeView` (barra lateral,
 * menú móvil, asistente, abrir o crear una propuesta) pasa por ella. Recargar o cerrar usa el aviso del navegador; en
 * Electron, el de `electron/window/unloadPrompt.ts`.
 */
/** Pregunta antes de salir; `true` si se puede. `null`: no hay nada que proteger. */
export type LeaveGuard = (() => Promise<boolean>) | null;
export type RegisterLeaveGuard = (guard: LeaveGuard) => void;

let current: LeaveGuard = null;
let asking: Promise<boolean> | null = null;

const onBeforeUnload = (event: BeforeUnloadEvent) => {
  event.preventDefault();
  event.returnValue = '';
};

export const registerLeaveGuard: RegisterLeaveGuard = (guard) => {
  current = guard;
  if (typeof window === 'undefined') return;
  if (guard) window.addEventListener('beforeunload', onBeforeUnload);
  else window.removeEventListener('beforeunload', onBeforeUnload);
};

export const isLeaveGuarded = (): boolean => current !== null;

/** Pregunta si hace falta. Dos salidas mientras el diálogo está abierto comparten la misma respuesta. */
export function confirmLeave(): Promise<boolean> {
  if (!current) return Promise.resolve(true);
  asking ??= current().finally(() => { asking = null; });
  return asking;
}

/** La vista que se pinta: la actual mientras haya algo que proteger. */
export const shownView = (shown: AppView, requested: AppView): AppView => (isLeaveGuarded() ? shown : requested);

/** Vista que debe pintar `App`. `restore` deja el store como estaba si el usuario decide quedarse. */
export function useGuardedView(requested: AppView, restore: (view: AppView) => void): AppView {
  const shown = useRef(requested);
  const [, refresh] = useReducer((count: number) => count + 1, 0);
  const view = shownView(shown.current, requested);
  const held = view !== requested;
  useEffect(() => { shown.current = view; }, [view]);
  useEffect(() => {
    if (!held) return undefined;
    let active = true;
    void confirmLeave().then((leave) => {
      if (!active) return;
      if (!leave) return restore(shown.current);
      registerLeaveGuard(null);
      refresh();
    });
    return () => { active = false; };
  }, [held]);
  return view;
}
