// Audio de una nota de voz → WAV PCM de 16 bits, mono, 16 kHz (el formato que Gemini documenta para audio y el que menos
// pesa para voz). Puro: sin Web Audio ni DOM; la grabadora (`recorder.ts`) le pasa las muestras ya decodificadas.

export const VOICE_SAMPLE_RATE = 16_000;

/** Mezcla los canales en uno (promedio). */
export function mixToMono(channels: readonly Float32Array[]): Float32Array {
  if (!channels.length) return new Float32Array(0);
  if (channels.length === 1) return channels[0];
  const length = Math.min(...channels.map((c) => c.length));
  const mono = new Float32Array(length);
  for (const channel of channels) for (let i = 0; i < length; i++) mono[i] += channel[i] / channels.length;
  return mono;
}

/**
 * Cambia la frecuencia de muestreo. Al bajar, cada muestra de salida es el promedio de su tramo de entrada (un filtro de
 * caja: suficiente para voz y sin aliasing audible); al subir, interpolación lineal.
 */
export function resample(samples: Float32Array, from: number, to: number): Float32Array {
  if (from === to || !samples.length) return samples;
  const length = Math.max(1, Math.round((samples.length * to) / from));
  const out = new Float32Array(length);
  const ratio = from / to;
  for (let i = 0; i < length; i++) {
    if (ratio > 1) {
      const start = Math.floor(i * ratio);
      const end = Math.min(samples.length, Math.max(start + 1, Math.floor((i + 1) * ratio)));
      let sum = 0;
      for (let j = start; j < end; j++) sum += samples[j];
      out[i] = sum / (end - start);
    } else {
      const position = i * ratio;
      const left = Math.floor(position);
      const right = Math.min(samples.length - 1, left + 1);
      out[i] = samples[left] + (samples[right] - samples[left]) * (position - left);
    }
  }
  return out;
}

/** Archivo WAV (RIFF, PCM de 16 bits, mono) con esas muestras en [-1, 1]. */
export function encodeWavPcm16(samples: Float32Array, sampleRate: number): Uint8Array {
  const bytes = new Uint8Array(44 + samples.length * 2);
  const view = new DataView(bytes.buffer);
  const ascii = (offset: number, text: string) => { for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i)); };
  ascii(0, 'RIFF');
  view.setUint32(4, 36 + samples.length * 2, true);
  ascii(8, 'WAVE');
  ascii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  ascii(36, 'data');
  view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const value = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(44 + i * 2, Math.round(value < 0 ? value * 0x8000 : value * 0x7fff), true);
  }
  return bytes;
}

/** Canales decodificados → WAV de voz (mono, 16 kHz). */
export function voiceWav(channels: readonly Float32Array[], sampleRate: number): { bytes: Uint8Array; seconds: number } {
  const mono = resample(mixToMono(channels), sampleRate, VOICE_SAMPLE_RATE);
  return { bytes: encodeWavPcm16(mono, VOICE_SAMPLE_RATE), seconds: mono.length / VOICE_SAMPLE_RATE };
}

/** `m:ss` del cronómetro de grabación. */
export const formatVoiceTime = (seconds: number): string => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
