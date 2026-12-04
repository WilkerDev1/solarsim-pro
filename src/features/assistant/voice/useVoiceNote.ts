// Estado de la nota de voz del compositor: grabar (con cronómetro y tope de duración), parar y entregar el audio, o cancelar.
// La transcripción y lo que se hace con el texto son de la sesión (`sendVoiceNote`).
import { useCallback, useEffect, useRef, useState } from 'react';
import { VOICE_NOTE_LIMITS } from '../../../services/llm/transcription';
import { microphoneErrorMessage, startVoiceRecording, voiceRecordingSupported, type VoiceNoteAudio, type VoiceRecording } from './recorder';

export interface VoiceNoteControls {
  supported: boolean;
  recording: boolean;
  /** Segundos grabados. */
  seconds: number;
  /** Últimos niveles REALES del micrófono (0 a 1), del más antiguo al más reciente, mientras graba. */
  levels: readonly number[];
  /** La nota terminada aún se está preparando para entregarla: no se puede grabar otra. */
  processing: boolean;
  error: string;
  start(): void;
  /** Termina y entrega la nota. */
  stop(): void;
  cancel(): void;
}

/** Muestras de nivel que se conservan (una cada 250 ms: los últimos ~6 s). */
export const VOICE_LEVEL_SAMPLES = 24;

/**
 * `captureToken` se lee al terminar cada grabación (a mano o por el tope de duración) y viaja con su audio: así quien la
 * recibe sabe qué pasó entre terminarla y recibirla (p. ej. un Detener mientras se decodifica).
 */
export function useVoiceNote<T = undefined>(onAudio: (audio: VoiceNoteAudio, token: T | undefined) => void, captureToken?: () => T): VoiceNoteControls {
  const [recording, setRecording] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [levels, setLevels] = useState<readonly number[]>([]);
  const [error, setError] = useState('');
  const [processing, setProcessing] = useState(false);
  const delivering = useRef(false);
  const active = useRef<VoiceRecording | null>(null);
  const starting = useRef(false);
  const unmounted = useRef(false);
  // Cada grabación lleva su número: cancelar (o cerrar el panel) invalida el inicio que espera el permiso y la entrega pendiente.
  const attempt = useRef(0);
  const deliver = useRef(onAudio);
  deliver.current = onAudio;
  const capture = useRef(captureToken);
  capture.current = captureToken;

  const stop = useCallback(() => {
    const current = active.current;
    if (!current) return;
    active.current = null;
    setRecording(false);
    // La decodificación tarda: si mientras tanto se cancela, se oculta el panel o cambia el espacio (desmontaje), el audio
    // ya no se entrega a nadie.
    const mine = attempt.current;
    const token = capture.current?.();
    const valid = () => !unmounted.current && mine === attempt.current;
    // Hasta entregarla no se empieza otra: así una nota terminada nunca se pierde por grabar la siguiente.
    delivering.current = true;
    setProcessing(true);
    const settle = () => { delivering.current = false; if (!unmounted.current) setProcessing(false); };
    current.stop().then(
      (audio) => { settle(); if (valid()) deliver.current(audio, token); },
      () => { settle(); if (valid()) setError('No se pudo leer la grabación.'); },
    );
  }, []);
  const cancel = useCallback(() => {
    attempt.current++;
    active.current?.cancel();
    active.current = null;
    setRecording(false);
  }, []);
  const start = useCallback(() => {
    if (active.current || starting.current || delivering.current) return;
    starting.current = true;
    setError('');
    const mine = ++attempt.current;
    startVoiceRecording().then((started) => {
      // El panel se cerró (o se canceló) mientras el sistema pedía el permiso: se suelta el micrófono, nadie podría pararlo.
      if (unmounted.current || mine !== attempt.current) { started.cancel(); return; }
      active.current = started;
      setSeconds(0);
      setLevels([]);
      setRecording(true);
    }, (failure) => { if (!unmounted.current) setError(microphoneErrorMessage(failure)); }).finally(() => { starting.current = false; });
  }, []);

  // Cronómetro y tope: al llegar al máximo la nota se entrega sola.
  useEffect(() => {
    if (!recording) return undefined;
    const began = Date.now();
    const timer = window.setInterval(() => {
      const elapsed = (Date.now() - began) / 1000;
      setSeconds(elapsed);
      const level = active.current?.level() ?? 0;
      setLevels((previous) => [...previous.slice(-(VOICE_LEVEL_SAMPLES - 1)), level]);
      if (elapsed >= VOICE_NOTE_LIMITS.maxSeconds) stop();
    }, 250);
    return () => window.clearInterval(timer);
  }, [recording, stop]);
  // Al desmontar el panel se suelta el micrófono.
  useEffect(() => {
    unmounted.current = false;
    return () => { unmounted.current = true; active.current?.cancel(); active.current = null; };
  }, []);

  return { supported: voiceRecordingSupported(), recording, seconds, levels, processing, error, start, stop, cancel };
}
