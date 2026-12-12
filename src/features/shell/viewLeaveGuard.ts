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

/** Instalando una actualización con el permiso del usuario: la app se va a cerrar y ya no se protege nada. */
let installing = false;

const syncUnloadWarning = () => {
  if (typeof window === 'undefined') return;
  if (isLeaveGuarded()) window.addEventListener('beforeunload', onBeforeUnload);
  else window.removeEventListener('beforeunload', onBeforeUnload);
};

export const registerLeaveGuard: RegisterLeaveGuard = (guard) => {
  current = guard;
  syncUnloadWarning();
};

export const isLeaveGuarded = (): boolean => current !== null && !installing;

/** Pregunta si hace falta. Dos salidas mientras el diálogo está abierto comparten la misma respuesta. */
export function confirmLeave(): Promise<boolean> {
  if (!current || installing) return Promise.resolve(true);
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

/**
 * Instala una actualización, que cierra la app sin vuelta atrás: se pregunta ANTES de lanzar el instalador (en Windows mata el
 * proceso aunque el cierre se cancele) y, aceptado, nada vuelve a preguntar. Si falla, la app sigue y el borrador, protegido.
 */
export async function leaveToInstall(install: () => Promise<{ success: boolean } | void>): Promise<void> {
  if (!(await confirmLeave()) || installing) return;
  installing = true;
  syncUnloadWarning();
  let closing = false;
  try {
    closing = (await install())?.success !== false;
  } finally {
    if (!closing) { installing = false; syncUnloadWarning(); }
  }
}
