// Grabadora de notas de voz (micrófono del equipo, MediaRecorder). Al parar, decodifica lo grabado y lo entrega como WAV de
// voz (`wav.ts`); si el navegador no puede decodificarlo, entrega la grabación tal cual con su tipo. Solo DOM: sin store.
import { voiceWav } from './wav';

export interface VoiceNoteAudio {
  mimeType: string;
  bytes: Uint8Array;
  seconds: number;
}
export interface VoiceRecording {
  /** Termina y devuelve el audio. */
  stop(): Promise<VoiceNoteAudio>;
  /** Descarta la grabación y suelta el micrófono. */
  cancel(): void;
}

export function voiceRecordingSupported(): boolean {
  return typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== 'undefined';
}

/** Motivo legible de un fallo al abrir el micrófono. */
export function microphoneErrorMessage(error: unknown): string {
  const name = error instanceof DOMException || error instanceof Error ? error.name : '';
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'No hay permiso para usar el micrófono. Actívalo en los ajustes del sistema y vuelve a intentarlo.';
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'No se encontró ningún micrófono conectado.';
  if (name === 'NotReadableError') return 'Otra aplicación está usando el micrófono.';
  return 'No se pudo usar el micrófono.';
}

async function decodeToWav(blob: Blob, fallbackSeconds: number): Promise<VoiceNoteAudio> {
  const raw = await blob.arrayBuffer();
  const Context = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (Context) {
    const context = new Context();
    try {
      const audio = await context.decodeAudioData(raw.slice(0));
      const channels = Array.from({ length: audio.numberOfChannels }, (_, index) => audio.getChannelData(index));
      const wav = voiceWav(channels, audio.sampleRate);
      return { mimeType: 'audio/wav', bytes: wav.bytes, seconds: wav.seconds };
    } catch {
      // Sin decodificador para ese contenedor: se envía la grabación original.
    } finally {
      void context.close().catch(() => undefined);
    }
  }
  return { mimeType: (blob.type || 'audio/webm').split(';')[0], bytes: new Uint8Array(raw), seconds: fallbackSeconds };
}

/** Abre el micrófono y empieza a grabar. Lanza si no hay permiso o no hay micrófono (`microphoneErrorMessage`). */
export async function startVoiceRecording(): Promise<VoiceRecording> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
  const release = () => stream.getTracks().forEach((track) => track.stop());
  let recorder: MediaRecorder;
  try {
    recorder = new MediaRecorder(stream);
  } catch (error) {
    release();
    throw error;
  }
  const chunks: Blob[] = [];
  const started = performance.now();
  recorder.addEventListener('dataavailable', (event) => { if (event.data.size) chunks.push(event.data); });
  recorder.start();
  let finished = false;
  return {
    stop() {
      return new Promise<VoiceNoteAudio>((resolve, reject) => {
        if (finished) { reject(new Error('La grabación ya terminó.')); return; }
        finished = true;
        const seconds = (performance.now() - started) / 1000;
        recorder.addEventListener('stop', () => {
          release();
          decodeToWav(new Blob(chunks, { type: recorder.mimeType }), seconds).then(resolve, reject);
        }, { once: true });
        recorder.addEventListener('error', () => { release(); reject(new Error('La grabación falló.')); }, { once: true });
        recorder.stop();
      });
    },
    cancel() {
      if (finished) return;
      finished = true;
      try { recorder.stop(); } catch { /* ya detenida */ }
      release();
    },
  };
}
