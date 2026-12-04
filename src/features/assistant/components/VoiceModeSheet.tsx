/**
 * Modo voz del asistente (móvil, panel web y Electron): lámina sobre la conversación mientras se graba o se transcribe una nota de voz
 * (`useVoiceNote`). Píldora superior «Modo voz» con el cronómetro real, matriz radial de puntos con pulso suave, barras con
 * el nivel REAL del micrófono (AnalyserNode) y un control circular grande para terminar; «Descartar» la tira. Terminar
 * transcribe y deja el texto en el mensaje para revisarlo: nunca detiene el turno del asistente. Estática con
 * `prefers-reduced-motion: reduce`. Estilos en `agentPanels.css` (tamaños táctiles en `mobileAgent.css`).
 */
import React from 'react';
import { Square, X } from 'lucide-react';
import { formatVoiceTime } from '../voice/wav';
import type { ComposerVoice } from './ChatComposer';

const BARS = 24;

export function VoiceModeSheet({ voice }: { voice: ComposerVoice }) {
  const { recording, transcribing } = voice;
  if (!recording && !transcribing) return null;
  const levels = voice.levels ?? [];
  // Las barras más recientes a la derecha; sin muestras aún, en reposo.
  const bars = Array.from({ length: BARS }, (_, i) => levels[levels.length - BARS + i] ?? 0);
  const peak = levels.length ? levels[levels.length - 1] : 0;
  return (
    <div className="voice-sheet" role="region" aria-label="Modo voz" data-state={recording ? 'recording' : 'transcribing'}>
      <div className="voice-sheet-top">
        <span className="voice-sheet-pill">
          <i aria-hidden="true" />Modo voz
          <span className="voice-sheet-clock" aria-label={`${recording ? 'Grabando' : 'Grabado'}, ${Math.floor(voice.seconds)} segundos`}>{formatVoiceTime(voice.seconds)}</span>
        </span>
        {recording && (
          <button type="button" className="voice-sheet-close" aria-label="Descartar nota de voz" title="Descartar" onClick={voice.onCancel}><X size={20} /></button>
        )}
      </div>
      <div className="voice-sheet-copy" role="status" aria-live="polite">
        <p className="voice-sheet-status">{recording ? 'Te escucho…' : 'Transcribiendo tu nota…'}</p>
        <p className="voice-sheet-hint">
          {recording ? `Habla con naturalidad. Al terminar, el texto queda en el mensaje para revisarlo (máx. ${formatVoiceTime(voice.maxSeconds)}).` : 'El texto aparecerá en el mensaje; nada se envía sin que lo revises.'}
        </p>
      </div>
      <div className="voice-sheet-matrix" aria-hidden="true" style={{ '--voice-peak': peak.toFixed(2) } as React.CSSProperties} />
      <div className="voice-sheet-wave" aria-hidden="true">
        {bars.map((level, i) => <i key={i} style={{ '--level': level.toFixed(2) } as React.CSSProperties} />)}
      </div>
      <div className="voice-sheet-controls">
        {recording ? (
          <button type="button" className="voice-sheet-stop" aria-label="Terminar y transcribir" title="Terminar y transcribir" onClick={voice.onStop}>
            <Square size={22} fill="currentColor" />
          </button>
        ) : (
          <span className="voice-sheet-stop" data-busy="" aria-hidden="true"><span className="voice-sheet-ring" /></span>
        )}
      </div>
    </div>
  );
}
