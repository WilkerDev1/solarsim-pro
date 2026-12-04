/**
 * Animaciones de estado del asistente en todas las superficies (estilos en `aiStateAnimations.css`). Comunican SOLO estados reales y verificables
 * del producto, derivados por `agentActivity.ts` de lo que la sesión ya registró: el modelo respondiendo, la herramienta en
 * curso con su nombre real y su cronómetro, los archivos reales que lee, los términos reales que consulta y la secuencia
 * real de herramientas del turno. Nunca muestran el razonamiento interno del modelo ni inventan pasos. Con
 * `prefers-reduced-motion: reduce` todo queda estático (la hoja de estilos lo garantiza).
 */
import React, { useEffect, useState } from 'react';
import { AlertTriangle, Check, Clock, FileText, Search, X } from 'lucide-react';
import { formatClock, formatStepDuration, phaseLabel, type TurnActivity, type TurnStep } from '../agentActivity';

/** Hora actual que late cada segundo mientras `active` (cronómetros reales). */
export function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [active]);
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
export function MiniOrb({ className = '' }: { className?: string }) {
  return <span className={`aia-orb-mini ${className}`} aria-hidden="true" />;
}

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

const elapsedOf = (step: TurnStep, now: number) => (step.ms !== undefined ? step.ms : step.startedAt !== undefined ? now - step.startedAt : undefined);

/** Cabecera común de una llamada: indicador, etiqueta real, nombre real de la herramienta y cronómetro. */
function CallHead({ step, now, indicator }: { step: TurnStep; now: number; indicator: React.ReactNode }) {
  const running = step.state === 'running';
  const elapsed = elapsedOf(step, now);
  return (
    <>
      <span className="aia-call-indicator" aria-hidden="true">{running ? indicator : <Check size={14} strokeWidth={2.6} />}</span>
      <span className="aia-call-body">
        <span className="aia-tool-label">{step.label}</span>
        <code className="aia-tool-name">{step.name}</code>
      </span>
      {elapsed !== undefined && <span className="aia-timer" aria-hidden="true">{formatClock(elapsed)}</span>}
    </>
  );
}

/** 2. Herramienta en curso: punto vivo que pulsa (check verde al completar), barra de progreso que barre y cronómetro real. */
export function AgentToolCall({ step, now }: { step: TurnStep; now: number }) {
  return (
    <div className="aia aia-agent-tool-call" data-state={step.state === 'running' ? 'running' : 'done'} data-tool={step.name}>
      <CallHead step={step} now={now} indicator={<span className="aia-live-dot" />} />
      <span className="aia-progress" aria-hidden="true" />
    </div>
  );
}

function Chips({ chips, icon }: { chips: readonly string[]; icon: 'file' | 'search' }) {
  if (!chips.length) return null;
  const Icon = icon === 'file' ? FileText : Search;
  return (
    <ul className="aia-chips" aria-label={icon === 'file' ? 'Archivos' : 'Consulta'}>
      {chips.map((chip) => <li key={chip} className="aia-chip" title={chip}><Icon size={12} aria-hidden="true" /><span>{chip}</span></li>)}
    </ul>
  );
}

/** 3. Lectura de archivos: anillo cónico que gira (check al terminar) y los nombres reales de los archivos. */
export function ReadingFiles({ step, now }: { step: TurnStep; now: number }) {
  return (
    <div className="aia aia-agent-tool-call aia-reading-files" data-state={step.state === 'running' ? 'running' : 'done'} data-tool={step.name}>
      <CallHead step={step} now={now} indicator={<span className="aia-ring" />} />
      <Chips chips={step.chips} icon="file" />
      <span className="aia-progress" aria-hidden="true" />
    </div>
  );
}

/** 4. Consulta en catálogo, ofertas, propuestas o clientes: lupa que orbita y los términos reales de la consulta. */
export function SearchSources({ step, now }: { step: TurnStep; now: number }) {
  return (
    <div className="aia aia-agent-tool-call aia-web-search-sources" data-state={step.state === 'running' ? 'running' : 'done'} data-tool={step.name}>
      <CallHead step={step} now={now} indicator={<span className="aia-lens"><Search size={14} strokeWidth={2.4} /></span>} />
      <Chips chips={step.chips} icon="search" />
      <span className="aia-progress" aria-hidden="true" />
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

/** 5. Secuencia REAL de herramientas del turno (pasos verificables del producto, nunca pensamientos). */
export function StepTimeline({ steps, now }: { steps: readonly TurnStep[]; now: number }) {
  if (!steps.length) return null;
  return (
    <ol className="aia aia-step-timeline" aria-label="Pasos del turno">
      {steps.map((step) => {
        const elapsed = elapsedOf(step, now);
        return (
          <li key={step.callId} className="aia-step" data-state={step.state}>
            <span className="aia-step-node" aria-hidden="true"><StepNode state={step.state} /></span>
            <span className="aia-step-text">
              <span className="aia-step-label">{step.label}</span>
              <span className="sr-only"> ({STEP_TEXT[step.state]})</span>
              <code className="aia-tool-name">{step.name}</code>
            </span>
            {elapsed !== undefined && <span className="aia-step-dur" aria-hidden="true">{step.state === 'running' ? formatClock(elapsed) : formatStepDuration(elapsed)}</span>}
          </li>
        );
      })}
    </ol>
  );
}

/** La animación que corresponde a la herramienta en curso. */
export function ActiveStep({ step, now }: { step: TurnStep; now: number }) {
  if (step.family === 'files') return <ReadingFiles step={step} now={now} />;
  if (step.family === 'search') return <SearchSources step={step} now={now} />;
  return <AgentToolCall step={step} now={now} />;
}

/**
 * Estado del turno en curso (todas las superficies): «Pensando…» / «Generando respuesta…» sin herramientas; la herramienta en
 * curso con su animación; y la secuencia real de pasos cuando ya hay alguno.
 */
export function AgentLiveStatus({ activity, turnStartedAt }: { activity: TurnActivity; turnStartedAt?: number }) {
  const now = useNow(true);
  const { phase, steps, active } = activity;
  const status = active ? `${active.label}…` : phaseLabel(phase as Exclude<typeof phase, 'tool'>);
  return (
    <div className="aia-live" data-phase={phase}>
      <p className="sr-only" role="status" aria-live="polite">{status}</p>
      <MiniOrb />
      <div className="aia-live-body">
        {active
          ? <ActiveStep step={active} now={now} />
          : <ThinkingShimmer label={phaseLabel(phase as Exclude<typeof phase, 'tool'>)} elapsedMs={turnStartedAt !== undefined ? now - turnStartedAt : undefined} />}
        {steps.length > (active ? 1 : 0) && <StepTimeline steps={steps} now={now} />}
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
      <StepTimeline steps={steps} now={Date.now()} />
    </details>
  );
}
