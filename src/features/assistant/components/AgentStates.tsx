/**
 * Animaciones de estado del asistente en todas las superficies (estilos en `aiStateAnimations.css`). Comunican SOLO estados reales y verificables
 * del producto, derivados por `agentActivity.ts` de lo que la sesión ya registró: el modelo respondiendo, la herramienta en
 * curso en una línea legible (sin nombres técnicos), los archivos reales que lee, los términos reales que consulta y la
 * secuencia real de herramientas del turno. Nunca muestran el razonamiento interno del modelo ni inventan pasos. Con
 * `prefers-reduced-motion: reduce` todo queda estático (la hoja de estilos lo garantiza).
 */
import { useEffect, useState } from 'react';
import { AlertTriangle, Check, Clock, FileText, Search, X } from 'lucide-react';
import { formatClock, formatStepDuration, phaseLabel, stepText, type TurnActivity, type TurnStep } from '../agentActivity';

/** Hora actual que late cada `everyMs` (un segundo: cronómetros reales) solo mientras `active`. */
export function useNow(active: boolean, everyMs = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), everyMs);
    return () => window.clearInterval(timer);
  }, [active, everyMs]);
  return now;
}

/** Estrella de cuatro puntas (marca de «pensando»). */
function Star() {
  return (
    <svg className="aia-star" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 1.5c.5 5.6 4.9 10 10.5 10.5-5.6.5-10 4.9-10.5 10.5-.5-5.6-4.9-10-10.5-10.5C7.1 11.5 11.5 7.1 12 1.5Z" fill="currentColor" />
    </svg>
  );
}

/** Mini orbe del asistente (identidad en la conversación). */
export function MiniOrb({ className = '' }: { className?: string }) { return <span className={`aia-orb-mini ${className}`} aria-hidden="true" />; }

/** 1. El modelo está respondiendo y aún no ejecuta herramientas: estrella que gira y barrido sutil del texto. */
export function ThinkingShimmer({ label, elapsedMs }: { label: string; elapsedMs?: number }) {
  return (
    <div className="aia aia-thinking-shimmer" data-aia="thinking">
      <Star />
      <span className="aia-shimmer-text">{label}</span>
      {elapsedMs !== undefined && elapsedMs >= 3000 && <span className="aia-timer" aria-hidden="true">{formatClock(elapsedMs)}</span>}
    </div>
  );
}


/** Indicador de la línea: punto vivo, anillo de lectura o lupa mientras corre; check verde al terminar. */
function Indicator({ step }: { step: TurnStep }) {
  if (step.state !== 'running') return <Check size={14} strokeWidth={2.6} />;
  if (step.family === 'files') return <span className="aia-ring" />;
  if (step.family === 'search') return <span className="aia-lens"><Search size={13} strokeWidth={2.4} /></span>;
  return <span className="aia-live-dot" />;
}

/**
 * 2–4. Herramienta en curso en UNA línea compacta: indicador real (punto vivo, anillo de lectura de archivos o lupa de
 * consulta → check verde), la frase legible («Leyendo PDF…» → «Lista de precios leída») y, si los hay, el archivo real o
 * los términos reales de la consulta. Sin nombres técnicos de herramientas ni tiempos.
 */
export function AgentToolCall({ step }: { step: TurnStep }) {
  const family = step.family === 'files' ? 'aia-reading-files' : step.family === 'search' ? 'aia-web-search-sources' : '';
  const Icon = step.family === 'files' ? FileText : Search;
  return (
    <div className={`aia aia-agent-tool-call ${family}`} data-state={step.state === 'running' ? 'running' : 'done'} data-tool={step.name}>
      <span className="aia-call-indicator" aria-hidden="true"><Indicator step={step} /></span>
      <span className="aia-tool-label">{stepText(step)}</span>
      {step.chips.length > 0 && (
        <span className="aia-chips" aria-label={step.family === 'files' ? 'Archivos' : 'Consulta'}>
          {step.chips.map((chip) => <span key={chip} className="aia-chip" title={chip}><Icon size={12} aria-hidden="true" /><span>{chip}</span></span>)}
        </span>
      )}
    </div>
  );
}

const STEP_TEXT: Record<TurnStep['state'], string> = {
  running: 'en curso', done: 'hecho', error: 'falló', recovered: 'reintentado', pending: 'espera confirmación', interrupted: 'interrumpido',
};

function StepNode({ state }: { state: TurnStep['state'] }) {
  if (state === 'done' || state === 'recovered') return <Check size={11} strokeWidth={3} />;
  if (state === 'error') return <AlertTriangle size={10} strokeWidth={2.6} />;
  if (state === 'interrupted') return <X size={11} strokeWidth={2.8} />;
  if (state === 'pending') return <Clock size={10} strokeWidth={2.6} />;
  return <i className="aia-step-pulse" />;
}

/**
 * 5. Secuencia REAL de herramientas del turno (pasos verificables del producto, nunca pensamientos), una línea por paso.
 * Con `durations`, la duración real registrada de cada paso terminado (solo en la traza plegada del turno ya terminado).
 */
export function StepTimeline({ steps, durations = false }: { steps: readonly TurnStep[]; durations?: boolean }) {
  if (!steps.length) return null;
  return (
    <ol className="aia aia-step-timeline" aria-label="Pasos del turno">
      {steps.map((step) => (
        <li key={step.callId} className="aia-step" data-state={step.state}>
          <span className="aia-step-node" aria-hidden="true"><StepNode state={step.state} /></span>
          <span className="aia-step-text">
            <span className="aia-step-label">{stepText(step)}</span>
            <span className="sr-only"> ({STEP_TEXT[step.state]})</span>
          </span>
          {durations && step.ms !== undefined && <span className="aia-step-dur" aria-hidden="true">{formatStepDuration(step.ms)}</span>}
        </li>
      ))}
    </ol>
  );
}

/**
 * Estado del turno en curso (todas las superficies): «Pensando…» / «Generando respuesta…» sin herramienta en curso; los
 * pasos ya terminados (sin repetir el activo) y la línea de la herramienta en curso. Sin región `status` propia: el anuncio
 * accesible lo hace una sola región fuera del registro de la conversación (`AppAssistant`), para no anunciar dos veces.
 */
export function AgentLiveStatus({ activity, turnStartedAt }: { activity: TurnActivity; turnStartedAt?: number }) {
  const now = useNow(true);
  const { phase, steps, active } = activity;
  const previous = active ? steps.filter((step) => step.callId !== active.callId) : steps;
  return (
    <div className="aia-live" data-phase={phase}>
      <MiniOrb />
      <div className="aia-live-body">
        <StepTimeline steps={previous} />
        {active
          ? <AgentToolCall step={active} />
          : <ThinkingShimmer label={phaseLabel(phase as Exclude<typeof phase, 'tool'>)} elapsedMs={turnStartedAt !== undefined ? now - turnStartedAt : undefined} />}
      </div>
    </div>
  );
}

/** Pasos de un turno ya terminado, plegados bajo la respuesta («3 pasos · 4.2 s»). */
export function TurnTrace({ steps }: { steps: readonly TurnStep[] }) {
  if (!steps.length) return null;
  const total = steps.reduce((sum, step) => sum + (step.ms ?? 0), 0);
  return (
    <details className="aia-trace">
      <summary>{steps.length === 1 ? '1 paso' : `${steps.length} pasos`}{total > 0 ? ` · ${formatStepDuration(total)}` : ''}</summary>
      <StepTimeline steps={steps} durations />
    </details>
  );
}
