import { useEffect, useReducer, useRef, useState, useSyncExternalStore } from 'react';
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

const syncUnloadWarning = () => {
  if (typeof window === 'undefined') return;
  if (isLeaveGuarded()) window.addEventListener('beforeunload', onBeforeUnload);
  else window.removeEventListener('beforeunload', onBeforeUnload);
};

export const registerLeaveGuard: RegisterLeaveGuard = (guard) => {
  current = guard;
  syncUnloadWarning();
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

/** Solo frena el segundo clic: mientras se instala la app sigue abierta y la guarda, puesta. */
let installing = false;

/**
 * Instala una actualización, que cierra la app sin vuelta atrás: se pregunta ANTES de lanzar el instalador (en Windows mata el
 * proceso aunque el cierre se cancele). En Linux `install` dura lo que la descarga y la contraseña de Polkit, con la app en uso:
 * la guarda no se suelta y salir vuelve a preguntar, también por lo escrito después de aceptar. Que el cierre final no
 * pregunte es cosa del proceso principal (`closeForUpdateWithoutAsking`), no de quitar aquí el aviso.
 */
export async function leaveToInstall(install: () => Promise<{ success: boolean } | void>, onStarted?: () => void): Promise<void> {
  if (installing || !(await confirmLeave()) || installing) return;
  installing = true;
  onStarted?.();
  let closing = false;
  try {
    closing = (await install())?.success !== false;
  } finally {
    if (!closing) installing = false;
  }
}

/**
 * El instalador no llegó a cerrar la app: electron-updater emite «error» DESPUÉS de que el IPC de Windows ya devolvió
 * `success: true` (por ejemplo, falta el archivo descargado). Sin soltar `installing`, «Reiniciar e Instalar Ahora» dejaría
 * de responder hasta reiniciar. La guarda del borrador no se toca: sigue puesta.
 */
export function installerFailed(): void {
  installing = false;
}

// ── Esperar a un guardado en vuelo ─────────────────────────────────────────────────────────────────────────────────────
export const WAITING_FOR_SAVE = 'Esperando a que termine el guardado…';
let waits = 0;
const waitListeners = new Set<() => void>();
const changeWaits = (by: number) => { waits += by; waitListeners.forEach((listener) => listener()); };
const subscribeWaits = (listener: () => void) => { waitListeners.add(listener); return () => { waitListeners.delete(listener); }; };

/** La guarda espera aquí el guardado en vuelo, para que el botón que pidió salir pueda decirlo. */
export async function waitForSave<T>(save: Promise<T>): Promise<T> {
  changeWaits(1);
  try { return await save; } finally { changeWaits(-1); }
}

/**
 * Botón que sale (cerrar sesión, cambiar de servidor, instalar) desde un diálogo que tapa la página. `waiting`: lo pulsaron y
 * se espera a que termine un guardado; el botón lo dice con `WAITING_FOR_SAVE`. Pulsarlo otra vez mientras tanto no hace nada.
 * `started`: la salida ya pasó la guarda y está en marcha (instalando); desde ahí el botón ya no espera a ningún guardado,
 * aunque otra salida sí lo espere.
 */
export function useLeaveButton() {
  const saving = useSyncExternalStore(subscribeWaits, () => waits > 0, () => false);
  const [pressed, setPressed] = useState(false);
  const busy = useRef(false);
  const press = async (leave: (started: () => void) => Promise<unknown>): Promise<void> => {
    if (busy.current) return;
    busy.current = true;
    setPressed(true);
    try { await leave(() => setPressed(false)); } finally { busy.current = false; setPressed(false); }
  };
  return { waiting: pressed && saving, press };
}
