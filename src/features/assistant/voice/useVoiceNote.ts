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
  error: string;
  start(): void;
  /** Termina y entrega la nota. */
  stop(): void;
  cancel(): void;
}

export function useVoiceNote(onAudio: (audio: VoiceNoteAudio) => void): VoiceNoteControls {
  const [recording, setRecording] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [error, setError] = useState('');
  const active = useRef<VoiceRecording | null>(null);
  const starting = useRef(false);
  const unmounted = useRef(false);
  // Cada grabación lleva su número: cancelar (o cerrar el panel) invalida el inicio que espera el permiso y la entrega pendiente.
  const attempt = useRef(0);
  const deliver = useRef(onAudio);
  deliver.current = onAudio;

  const stop = useCallback(() => {
    const current = active.current;
    if (!current) return;
    active.current = null;
    setRecording(false);
    // La decodificación tarda: si mientras tanto se cancela, se oculta el panel o cambia el espacio (desmontaje), el audio
    // ya no se entrega a nadie.
    const mine = attempt.current;
    const valid = () => !unmounted.current && mine === attempt.current;
    current.stop().then((audio) => { if (valid()) deliver.current(audio); }, () => { if (valid()) setError('No se pudo leer la grabación.'); });
  }, []);
  const cancel = useCallback(() => {
    attempt.current++;
    active.current?.cancel();
    active.current = null;
    setRecording(false);
  }, []);
  const start = useCallback(() => {
    if (active.current || starting.current) return;
    starting.current = true;
    setError('');
    const mine = ++attempt.current;
    startVoiceRecording().then((started) => {
      // El panel se cerró (o se canceló) mientras el sistema pedía el permiso: se suelta el micrófono, nadie podría pararlo.
      if (unmounted.current || mine !== attempt.current) { started.cancel(); return; }
      active.current = started;
      setSeconds(0);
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
      if (elapsed >= VOICE_NOTE_LIMITS.maxSeconds) stop();
    }, 250);
    return () => window.clearInterval(timer);
  }, [recording, stop]);
  // Al desmontar el panel se suelta el micrófono.
  useEffect(() => {
    unmounted.current = false;
    return () => { unmounted.current = true; active.current?.cancel(); active.current = null; };
  }, []);

  return { supported: voiceRecordingSupported(), recording, seconds, error, start, stop, cancel };
}
