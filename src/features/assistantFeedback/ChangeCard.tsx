/**
 * Tarjeta de cambio del asistente (F5a): componente de presentación. Pinta el modelo de `changeCardModel.ts` (diff compacto
 * antes → después, lo que se ajustó solo, resultados del motor, avisos y supuestos) y expone los botones por callbacks:
 * `onUndo` (aplicado), `onConfirm` / `onReject` (pendiente). No lee el store, no llama a herramientas y no navega: quien la
 * monte (el panel de F5b) decide qué hace cada botón. Sin CSS propio (clases de Tailwind) para poder importarla en pruebas;
 * pensada para la superficie oscura del chat (misma paleta que `chat.css`).
 *
 * Uso desde el panel: `changeCardInputFromResponse(response, { assumptions })` convierte la respuesta de una herramienta
 * (la `AssistantToolResponse` completa, no el evento `tool_call_finished`, que no trae resultados) en la entrada; `null` = no hay tarjeta que mostrar.
 */
import React from 'react';
import { AlertTriangle, Check, Clock, HelpCircle, Undo2, X, type LucideIcon } from 'lucide-react';
import { buildChangeCardView, type ChangeCardInput, type ChangeCardStatus, type ChangeRowView, type ChangeCardView } from './changeCardModel';
import { CardPill, type CardTone } from './cardChrome';

export interface ChangeCardProps {
  input: ChangeCardInput;
  /** Deshacer el cambio aplicado (`activityId` de la entrada). */
  onUndo?: () => void;
  /** Confirmar o rechazar el cambio pendiente (`actionId` de la entrada). */
  onConfirm?: () => void;
  onReject?: () => void;
  /** Mientras una acción está en curso: los botones quedan deshabilitados. */
  busy?: boolean;
  /**
   * Dentro de la tarjeta de aprobación (`AgentApprovalCard`), que ya dice «Confirmación pendiente» con su reloj: sin la
   * línea de estado ni el chip duplicados y sin la pregunta, para que Rechazar y Confirmar queden en una sola fila.
   */
  framed?: boolean;
}

const TONE: Record<ChangeCardView['tone'], string> = {
  applied: 'text-emerald-300',
  pending: 'text-[#f3d98b]',
  neutral: 'text-[#bac7d8]',
  error: 'text-[#ffb5bd]',
};
/** Acento de la tarjeta por tono: una franja a la izquierda y el círculo del icono (sin cajas grandes de color). */
const ACCENT: Record<ChangeCardView['tone'], { edge: string; icon: string }> = {
  applied: { edge: 'border-l-[#5fd6ad]', icon: 'bg-[#5fd6ad]/15 text-[#8ff0cb]' },
  pending: { edge: 'border-l-[#e6c36a]', icon: 'bg-[#e6c36a]/15 text-[#f3d98b]' },
  neutral: { edge: 'border-l-[#52647b]', icon: 'bg-[#52647b]/25 text-[#bac7d8]' },
  error: { edge: 'border-l-[#f08a96]', icon: 'bg-[#f08a96]/15 text-[#ffb5bd]' },
};
const STATUS_ICON: Record<ChangeCardStatus, LucideIcon> = {
  applied: Check, running: Clock, pending_confirmation: HelpCircle, undone: Undo2, rejected: X, expired: Clock, error: AlertTriangle,
};

/** Píldora de estado real de la tarjeta. */
const STATUS_PILL: Record<ChangeCardStatus, [string, CardTone]> = {
  applied: ['Aplicado', 'ok'], running: ['En curso', 'warn'], pending_confirmation: ['Pendiente', 'warn'], undone: ['Deshecho', 'neutral'], rejected: ['Rechazado', 'neutral'], expired: ['Caducado', 'neutral'], error: ['Error', 'error'],
};

/** Filas a la vista; el resto va en «Ver detalle» (el panel es pequeño: feedback del dueño, 2026-11-28). */
const VISIBLE_ROWS = 2;
/** Filas a la vista de una acción sin diff: son lo único que dice qué se confirma. */
const VISIBLE_PLANNED = 3;
const buttonBase = 'inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs transition-colors disabled:cursor-default disabled:opacity-50';
const primaryButtonClass = `ai-btn-primary ${buttonBase} border border-white bg-white font-semibold text-[#0f1a2a] hover:bg-[#e8eef6]`;
const buttonClass = `ai-btn-secondary ${buttonBase} border border-[#52647b] bg-transparent text-[#eef3fb] hover:bg-[#26374d]`;

const Row: React.FC<{ row: ChangeRowView }> = ({ row }) => (
  // La etiqueta conserva un ancho mínimo: un valor largo (el nombre de un equipo) parte líneas en su columna y no la aplasta.
  <div className="grid grid-cols-[minmax(6.5rem,1fr)_minmax(0,auto)] items-baseline gap-x-3 px-2.5 py-1.5">
    <dt className="ai-muted min-w-0 text-[11px] text-[#bac7d8]">{row.label}</dt>
    <dd className="m-0 min-w-0 text-right text-[12px] tabular-nums [overflow-wrap:anywhere]">
      <del className="ai-muted text-[#93a4ba] decoration-[#52647b]">{row.before}</del>
      <span className="sr-only"> pasa a </span>
      <span aria-hidden="true" className="ai-muted px-1 text-[#93a4ba]">→</span>
      <ins className="ai-strong font-semibold text-white no-underline">{row.after}</ins>
    </dd>
  </div>
);
/** Lista de filas dentro de un recuadro suave, separadas por una línea. */
const Rows: React.FC<{ children: React.ReactNode; className?: string }> = ({ children, className = '' }) => (
  <dl className={`ai-well ai-divide m-0 divide-y divide-white/[0.06] rounded-lg bg-white/[0.04] ${className}`}>{children}</dl>
);

/** Lo que hará una acción sin diff: «etiqueta: valor», sin antes/después. Un nombre largo manda el valor a otra línea. */
const Planned: React.FC<{ rows: ChangeCardView['planned']; className?: string }> = ({ rows, className }) => (
  <Rows className={className}>
    {rows.map((row, index) => (
      <div key={`${index}-${row.label}`} className="flex flex-wrap items-baseline justify-between gap-x-3 px-2.5 py-1.5">
        <dt className="ai-muted min-w-0 text-[11px] text-[#bac7d8] [overflow-wrap:anywhere]">{row.label}<span className="sr-only">: </span></dt>
        <dd className="ai-strong m-0 ml-auto min-w-0 text-right text-[12px] font-semibold tabular-nums text-white [overflow-wrap:anywhere]">{row.value}</dd>
      </div>
    ))}
  </Rows>
);

export const ChangeCard: React.FC<ChangeCardProps> = ({ input, onUndo, onConfirm, onReject, busy = false, framed = false }) => {
  const view = buildChangeCardView(input);
  const { actions } = view;
  const showUndo = actions.undo && !!onUndo;
  const showConfirm = actions.confirm && !!onConfirm;
  const showReject = actions.reject && !!onReject;
  const visibleRows = view.rows.slice(0, VISIBLE_ROWS);
  const restRows = view.rows.slice(VISIBLE_ROWS);
  const visiblePlanned = view.planned.slice(0, VISIBLE_PLANNED);
  const restPlanned = view.planned.slice(VISIBLE_PLANNED);
  const keyResult = view.results.kind === 'metrics' && !view.results.unchanged
    ? view.results.rows.find((row) => row.key === 'contractPriceUSD') ?? view.results.rows[0]
    : undefined;
  const hasDetail = restPlanned.length > 0 || restRows.length > 0 || view.hiddenRows > 0 || !!view.derived || view.results.kind === 'metrics' || (view.results.kind === 'incomplete' && view.results.reasons.length > 1) || view.warnings.length > 0 || view.assumptions.length > 0;
  const accent = ACCENT[view.tone];
  const Icon = STATUS_ICON[view.status];
  const asking = showConfirm || showReject;
  const pill = STATUS_PILL[view.status];
  return (
    <section aria-label={`${view.headline}: ${view.title}`} data-change-card={view.status} data-framed={framed ? '' : undefined}
      className={`ai-card mt-2 rounded-xl border border-l-[3px] border-[#374458] ${accent.edge} bg-[#172131] px-3 py-2.5 text-xs leading-normal text-[#edf2f8]`}>
      <header className="ai-card-head mb-2 flex items-start gap-2.5">
        <span aria-hidden="true" data-tone={view.tone} className={`ai-card-badge mt-px flex h-6 w-6 shrink-0 items-center justify-center rounded-full ${accent.icon}`}><Icon size={13} strokeWidth={2.4} /></span>
        <div className="min-w-0 flex-1">
          <h3 className="ai-card-title m-0 text-[13px] font-semibold leading-snug [overflow-wrap:anywhere]">{view.title}</h3>
        </div>
        {pill && !framed && <CardPill tone={pill[1]}>{pill[0]}</CardPill>}
      </header>

      {input.notice && <p className="ai-warn m-0 mb-2 text-[12px] leading-relaxed text-[#f3d98b]" data-change-card-notice>{input.notice}</p>}
      {view.error && <p role="alert" className="ai-error my-1.5 text-[#ffb5bd]">{view.error}</p>}

      {view.plannedTitle && <p className="ai-strong m-0 mb-1.5 text-[12px] text-white [overflow-wrap:anywhere]" data-change-card-planned-title>{view.plannedTitle}</p>}
      {visiblePlanned.length > 0 && <Planned rows={visiblePlanned} />}

      {/* Compacta: a la vista, las dos primeras filas y la cifra que más importa; el resto, plegado en «Ver detalle». */}
      {(visibleRows.length > 0 || keyResult) && (
        <Rows>
          {visibleRows.map((row) => <Row key={row.path} row={row} />)}
          {keyResult && <Row row={{ path: keyResult.key, label: keyResult.label, before: keyResult.before, after: keyResult.after, derived: false }} />}
        </Rows>
      )}
      {view.results.kind === 'incomplete' && view.results.reasons[0] && (
        <p className="ai-warn m-0 mt-1.5 text-[11px] text-[#f3d98b]"><span className="font-semibold">Resultados pendientes</span> <span aria-hidden="true">—</span> {view.results.reasons[0]}</p>
      )}

      {hasDetail && (
        <details className="mt-1.5" data-change-card-detail>
          <summary className="ai-muted cursor-pointer text-[11px] text-[#bac7d8] hover:text-white">Ver detalle</summary>
          {restPlanned.length > 0 && <Planned rows={restPlanned} className="mt-1.5" />}
          {restRows.length > 0 && (
            <Rows className="mt-1.5">
              {restRows.map((row) => <Row key={row.path} row={row} />)}
            </Rows>
          )}
          {view.hiddenRows > 0 && <p className="ai-muted m-0 mt-1 text-[11px] text-[#bac7d8]">y {view.hiddenRows} más</p>}

          {view.derived && (
            <details className="mt-2">
              <summary className="ai-muted cursor-pointer text-[11px] text-[#bac7d8] hover:text-white">{view.derived.label}</summary>
              <Rows className="mt-1.5">
                {view.derived.rows.map((row) => <Row key={row.path} row={row} />)}
              </Rows>
            </details>
          )}

          {view.results.kind === 'metrics' && (
            <div className="mt-2">
              <p className="ai-muted m-0 mb-1 text-[11px] font-semibold text-[#bac7d8]">Resultados</p>
              {view.results.unchanged
                ? <p className="ai-muted m-0 text-[11px] text-[#bac7d8]">Los resultados no cambian.</p>
                : (
                  <Rows>
                    {view.results.rows.map((row) => (
                      <Row key={row.key} row={{ path: row.key, label: row.label, before: row.before, after: row.after, derived: false }} />
                    ))}
                  </Rows>
                )}
            </div>
          )}
          {view.results.kind === 'incomplete' && view.results.reasons.length > 1 && (
            <div className="mt-2">
              <p className="ai-muted m-0 mb-1 text-[11px] font-semibold text-[#bac7d8]">Más motivos</p>
              <ul className="m-0 grid list-none gap-1 p-0">
                {/* El primer motivo ya está a la vista: aquí, los demás. */}
                {view.results.reasons.slice(1).map((reason) => <li key={reason} className="ai-muted text-[11px] text-[#bac7d8]">{reason}</li>)}
              </ul>
            </div>
          )}

          {(view.warnings.length > 0 || view.assumptions.length > 0) && (
            <ul className="ai-muted m-0 mt-2 grid list-none gap-1 p-0 text-[11px] text-[#bac7d8]">
              {view.warnings.map((warning) => (
                <li key={warning}><span aria-hidden="true">ⓘ </span>{warning}</li>
              ))}
              {view.assumptions.map((assumption) => (
                <li key={`${assumption.label}-${assumption.value}`}>
                  <span aria-hidden="true">ⓘ </span>Supuesto · {assumption.label}: <span className="tabular-nums">{assumption.value}</span> ({assumption.origin})
                </li>
              ))}
            </ul>
          )}
        </details>
      )}

      {asking && (
        <footer className="ai-foot mt-2.5 flex flex-wrap items-center justify-end gap-x-3 gap-y-2 border-t border-white/[0.07] pt-2.5" data-framed={framed ? '' : undefined}>
          <div className="flex gap-1.5 ai-card-actions-end">
            {showReject && <button type="button" disabled={busy} onClick={onReject} className={buttonClass}>Rechazar</button>}
            {showConfirm && <button type="button" disabled={busy} onClick={onConfirm} className={primaryButtonClass}><Check size={13} strokeWidth={2.6} aria-hidden="true" />Confirmar</button>}
          </div>
        </footer>
      )}
      {showUndo && !asking && (
        <footer className="mt-2 flex">
          <button type="button" disabled={busy} onClick={onUndo} className={buttonClass}><Undo2 size={12} aria-hidden="true" />Deshacer</button>
        </footer>
      )}
    </section>
  );
};
