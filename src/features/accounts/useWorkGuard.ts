import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { confirmAction } from '../../components/common/confirmAction';
import type { RegisterLeaveGuard } from '../shell/viewLeaveGuard';

type Question = Parameters<typeof confirmAction>[0];
/** Envío a la API: termina cuando su resultado ya está en la página; devuelve el motivo si no se completó. */
export type Work = () => Promise<string | null>;
export type TrackWork = (work: Work) => Promise<void>;

/**
 * Guarda de salida de «Cuentas»: con un envío en marcha se espera su resultado, porque salir lo perdería (una contraseña
 * temporal se enseña una sola vez). Después se pregunta por lo que quede a la vista (`question`) o por el fallo; si todo
 * terminó bien, se sale sin preguntar.
 */
export function useWorkGuard(registerLeaveGuard: RegisterLeaveGuard, question: Question | null): { working: boolean; track: TrackWork } {
  const current = useRef(question);
  current.current = question;
  const inFlight = useRef<Promise<string | null> | null>(null);
  const [working, setWorking] = useState(false);
  const mounted = useRef(true);
  const painted = useRef<(() => void) | null>(null);
  const [paint, repaint] = useReducer((count: number) => count + 1, 0);
  const settlePaint = () => { painted.current?.(); painted.current = null; };
  useEffect(settlePaint, [paint]);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; settlePaint(); }; }, []);

  const leave = useCallback(async () => {
    let failure: string | null = null;
    while (inFlight.current) {
      failure = await inFlight.current;
      if (!mounted.current) return true;
      // Con el resultado ya pintado: la pregunta va encima del diálogo que haya abierto.
      await new Promise<void>((resolve) => { painted.current = resolve; repaint(); });
      if (!mounted.current) return true;
    }
    if (current.current) return confirmAction(current.current);
    return failure ? confirmAction({ title: 'El cambio no se completó', message: `${failure}\n¿Salir de todos modos?`, confirmLabel: 'Salir', tone: 'danger' }) : true;
  }, []);
  const guarded = working || !!question;
  useEffect(() => {
    registerLeaveGuard(guarded ? leave : null);
    return () => registerLeaveGuard(null);
  }, [guarded, registerLeaveGuard, leave]);

  const track = useCallback(async (work: Work) => {
    const running = work().catch(() => 'No se pudo completar la operación.');
    inFlight.current = running;
    setWorking(true);
    await running;
    if (inFlight.current === running) inFlight.current = null;
    if (mounted.current) setWorking(false);
  }, []);
  return { working, track };
}
