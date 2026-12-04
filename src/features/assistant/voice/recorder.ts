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
  /** Nivel de entrada del micrófono ahora mismo (RMS en escala perceptual, de 0 a 1); 0 si el navegador no permite medirlo. */
  level(): number;
}

/** Medidor del nivel REAL del micrófono (AnalyserNode sobre el mismo flujo). Sin Web Audio, mide 0. */
function inputMeter(stream: MediaStream): { level: () => number; close: () => void } {
  const Context = typeof window === 'undefined' ? undefined : window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Context) return { level: () => 0, close: () => undefined };
  try {
    const context = new Context();
    // Creado tras `getUserMedia` (ya fuera del gesto): puede nacer suspendido y medir silencio; la activación del clic lo reanuda.
    if (context.state === 'suspended') void context.resume().catch(() => undefined);
    const analyser = context.createAnalyser();
    analyser.fftSize = 512;
    context.createMediaStreamSource(stream).connect(analyser);
    const samples = new Float32Array(analyser.fftSize);
    return {
      level: () => {
        analyser.getFloatTimeDomainData(samples);
        let sum = 0;
        for (const sample of samples) sum += sample * sample;
        // Escala perceptual: la voz normal (RMS ≈ 0.02–0.12) llena las barras sin saturar; el silencio queda casi plano.
        return Math.min(1, Math.sqrt(Math.sqrt(sum / samples.length) * 8));
      },
      close: () => { void context.close().catch(() => undefined); },
    };
  } catch {
    return { level: () => 0, close: () => undefined };
  }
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
  const meter = inputMeter(stream);
  const release = () => { meter.close(); stream.getTracks().forEach((track) => track.stop()); };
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
    level: () => (finished ? 0 : meter.level()),
  };
}
