// Lo que hizo un turno en el panel del asistente (F5b): una tarjeta de cambio (ChangeCard de F5a) por respuesta de herramienta,
// con los datos reales de la respuesta (diff, resultados del motor antes/después, avisos y supuestos), y Deshacer,
// Confirmar y Rechazar conectados a la sesión; una tarjeta «Propuesta creada» por creación; y «Deshacer todo el turno» con
// dos o más cambios deshacibles. Debajo, lo que no es de una tarjeta: supuestos sueltos, qué falta (sin repetir lo que ya dice
// una tarjeta), qué falló, el modelo de respaldo y «Continuar». Lee el estado del turno de la sesión (`TurnState` de F3c,
// `changeCards`, `createdProposals`, `toolCards`: entregables y documento escaneado) y, con `live`, la actividad y la cola de confirmaciones del store.
import React, { useState, useSyncExternalStore } from 'react';
import { ArrowRight, Undo2 } from 'lucide-react';
import { ChangeCard } from '../../assistantFeedback/ChangeCard';
import { DeliverablesCard } from '../../assistantFeedback/DeliverablesCard';
import { ScanReviewCard } from '../../assistantFeedback/ScanReviewCard';
import { liveLinkState, type DeliverablesCardView } from '../../assistantFeedback/toolCards';
import { findProposalPdf } from '../../agentTools/appAssistant/deliverables';
import { publicationFor, publicationsVersion, subscribePublications } from '../../agentTools/appAssistant/publication';
import { PDFMergeService } from '../../../services/pdfMergeService';
import { openExternalUrl } from '../../../utils/openExternalUrl';
import { assistantOwner } from '../tools';
import { createdProposalStatus, pendingValidUntil, turnChangeCards, turnUndoTargets, type CreatedProposalCardView, type TurnDetailsLive } from '../panelState';

export type { TurnDetailsLive } from '../panelState';
import type { SessionAssistantMessage } from '../session/assistantSession';
import { assistantToolLabel } from '../session/assistantSession';
import { assistantValueLabel } from '../labels';
import { recoveredToolCalls } from '../../agentTools/appAssistant/turnEvents';
import { InfoTip } from '../../../components/simulator/params/ui/InfoTip';
import { AgentApprovalCard } from './AgentApprovalCard';
import { CardMetrics, CardPill } from '../../assistantFeedback/cardChrome';

/** Valor legible para la lista de cambios (nunca JSON largo). */
export function formatChangeValue(value: unknown): string {
  if (typeof value === 'number') return Number.isFinite(value) ? value.toLocaleString('es-DO', { maximumFractionDigits: 2 }) : '—';
  if (Array.isArray(value)) {
    if (value.every((v) => typeof v === 'number')) return value.length === 12 ? `12 meses (${(value as number[]).reduce((a, b) => a + b, 0).toLocaleString('es-DO', { maximumFractionDigits: 0 })} al año)` : `${value.length} valores`;
    return value.length === 1 ? '1 elemento' : `${value.length} elementos`;
  }
  if (value && typeof value === 'object') {
    const named = (value as { brandModel?: unknown; description?: unknown }).brandModel ?? (value as { description?: unknown }).description;
    return typeof named === 'string' && named ? named : 'cambiado';
  }
  const label = assistantValueLabel(value);
  return label.length > 80 ? `${label.slice(0, 77)}…` : label;
}

export interface TurnDetailsActions {
  confirmPending(actionId: string): void;
  rejectPending(actionId: string): void;
  undo(activityId: string): void;
  /** «Deshacer todo el turno» (sin él no se ofrece). */
  undoTurn?(turnId: string): void;
  continueTurn(): void;
}

/**
 * Tarjeta «Propuesta creada»: equipos y, solo si está completa, las cifras del motor (nunca ceros de una incompleta). Si la
 * creación se deshizo o la propuesta está en la papelera, lo dice y no muestra cifras.
 */
function CreatedProposalCard({ card, status }: { card: CreatedProposalCardView; status: 'live' | 'undone' | 'trashed' }) {
  // Píldora de estado real y las cifras del motor como fila de métricas.
  if (status !== 'live')
    return (
      <section className="assistant-created-card" data-created-proposal={status} aria-label={`Propuesta creada: ${card.name}`}>
        <CardPill tone="neutral">{status === 'undone' ? 'Deshecha' : 'En la papelera'}</CardPill>
        <h3>{status === 'undone' ? 'Creación deshecha' : 'Propuesta en la papelera'} <small>{card.name}</small></h3>
        <p className="assistant-created-pending">
          {status === 'undone' ? 'La propuesta pasó a la papelera.' : 'Ya no está entre tus propuestas.'}{' '}
          <InfoTip label="Cómo recuperarla" text="Puedes restaurarla desde la papelera de propuestas." />
        </p>
      </section>
    );
  return (
    <section className="assistant-created-card" data-created-proposal={card.metrics ? 'complete' : 'incomplete'} aria-label={`Propuesta creada: ${card.name}`}>
      <CardPill tone={card.metrics ? 'ok' : 'warn'}>{card.metrics ? 'Creada' : 'Incompleta'}</CardPill>
      <h3>Propuesta creada <small>{card.name}</small></h3>
      {card.equipment.length > 0 && <p className="assistant-created-equipment">{card.equipment.join(' · ')}</p>}
      {card.metrics ? (
        <CardMetrics items={card.metrics} />
      ) : card.reasons.length > 0 ? (
        <p className="assistant-created-pending">Propuesta incompleta: sin resultados todavía <InfoTip label="Qué falta en la propuesta" text={card.reasons.join(' ')} /></p>
      ) : null}
    </section>
  );
}

const pdfFile = (pdf: { bytes: Uint8Array; fileName: string }) => new File([pdf.bytes.slice().buffer], pdf.fileName, { type: 'application/pdf' });
/** ¿Este navegador comparte archivos PDF (`navigator.share({ files })`)? En escritorio normalmente no: el botón no se ofrece. */
function canSharePdf(): boolean {
  if (typeof navigator === 'undefined' || typeof navigator.share !== 'function' || typeof navigator.canShare !== 'function' || typeof File === 'undefined') return false;
  try { return navigator.canShare({ files: [new File([], 'propuesta.pdf', { type: 'application/pdf' })] }); } catch { return false; }
}

/**
 * La tarjeta de entregables conectada: el enlace al día con la publicación en curso o terminada (`publication.ts`) y los
 * botones sobre los bytes del PDF que guarda la app (`deliverables.ts`). Nada de esto pasa por el modelo.
 */
function TurnDeliverablesCard({ view }: { view: DeliverablesCardView }) {
  useSyncExternalStore(subscribePublications, publicationsVersion, publicationsVersion);
  const [copied, setCopied] = useState(false);
  const owner = assistantOwner();
  const link = liveLinkState(view.link, publicationFor(owner, view.proposalId));
  const pdfId = view.pdf?.ready ? view.pdf.pdfId : undefined;
  const stored = () => (pdfId ? findProposalPdf(owner, pdfId) : undefined);
  const url = link?.published ? link.shareUrl : undefined;
  return (
    <DeliverablesCard
      view={{ ...view, ...(link ? { link } : {}) }}
      pdfAvailable={!!stored()}
      copied={copied}
      onDownloadPdf={pdfId ? () => { const pdf = stored(); if (pdf) PDFMergeService.downloadPdfBytes(pdf.bytes, pdf.fileName); } : undefined}
      onSharePdf={pdfId && canSharePdf() ? () => { const pdf = stored(); if (pdf) void navigator.share({ files: [pdfFile(pdf)], title: pdf.fileName }).catch(() => undefined); } : undefined}
      onCopyLink={url ? () => { void navigator.clipboard?.writeText(url).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2500); }).catch(() => undefined); } : undefined}
      onOpenLink={url ? () => { void openExternalUrl(url); } : undefined}
    />
  );
}

/** Llamadas del turno en curso como pasos legibles (para «Pensando…»). */
export function turnSteps(message: SessionAssistantMessage): string[] {
  const recovered = new Set(recoveredToolCalls(message.turn));
  return message.turn.toolOrder.map((id) => {
    const call = message.turn.tools[id];
    const label = assistantToolLabel(call.name);
    // Un fallo ya reintentado con éxito es un paso intermedio, no un fallo del turno.
    if (recovered.has(id)) return `${label} (reintentado)`;
    return call.status === 'error' ? `${label} (falló)` : call.status === 'pending_confirmation' ? `${label} (espera confirmación)` : label;
  });
}


export function AssistantTurnDetails({ message, busy, actions, live }: { message: SessionAssistantMessage; busy: boolean; actions: TurnDetailsActions; live?: TurnDetailsLive }) {
  const { turn } = message;
  const summary = turn.summary;
  if (!summary) return null;
  const cards = turnChangeCards(message, live);
  const created = message.createdProposals ?? [];
  const toolCards = message.toolCards ?? [];
  // Los supuestos y los motivos de «incompleta» que ya muestra una tarjeta no se repiten abajo.
  const inCards = new Set(cards.flatMap(({ input }) => (input.assumptions ?? []).map((a) => `${a.source}:${a.key}`)));
  const looseAssumptions = summary.assumptions.filter((a) => !inCards.has(`${a.source}:${a.key}`));
  const shownReasons = new Set([
    ...cards.flatMap(({ input }) => (input.results?.after && !input.results.after.complete ? input.results.after.reasons.map((r) => r.message) : [])),
    ...created.flatMap(({ card }) => card.reasons),
  ]);
  const missing = summary.missing.filter((reason) => !shownReasons.has(reason));
  const failed = summary.failedTools.map(assistantToolLabel);
  const undoAll = live ? turnUndoTargets(message.id, live.agentActivity, message.undoBlocked).length : 0;
  if (!cards.length && !created.length && !toolCards.length && !looseAssumptions.length && !failed.length && !missing.length && !message.canContinue && !message.modelNotice) return null;
  return (
    <div className="assistant-turn-details">
      {created.map(({ callId, card }) => <CreatedProposalCard key={callId} card={card} status={createdProposalStatus(message, callId, card.proposalId, live)} />)}
      {toolCards.map(({ callId, card }) => (card.kind === 'scan'
        ? <ScanReviewCard key={callId} view={card} />
        : <TurnDeliverablesCard key={callId} view={card} />))}
      {cards.map(({ callId, input }) => {
        const until = input.status === 'pending_confirmation' && input.actionId ? pendingValidUntil(input.actionId, live) : undefined;
        const card = (
          <ChangeCard
            input={input}
            // Deshacer espera a que el turno termine (el modelo podría estar usando ese cambio); confirmar o rechazar no.
            busy={busy && input.status === 'applied'}
            onUndo={input.activityId ? () => actions.undo(input.activityId!) : undefined}
            onConfirm={input.actionId ? () => actions.confirmPending(input.actionId!) : undefined}
            onReject={input.actionId ? () => actions.rejectPending(input.actionId!) : undefined}
          />
        );
        // La confirmación pendiente va en la tarjeta de aprobación: pulso ámbar y cronómetro real desde que se pidió.
        if (until)
          return (
            <AgentApprovalCard key={callId} title={input.title ?? 'Cambio'} since={live?.pendingAgentActions.find((a) => a.id === input.actionId)?.createdAt} validUntil={until}>
              {card}
            </AgentApprovalCard>
          );
        return <React.Fragment key={callId}>{card}</React.Fragment>;
      })}
      {undoAll >= 2 && actions.undoTurn && (
        <div className="assistant-turn-actions">
          <button type="button" disabled={busy} onClick={() => actions.undoTurn?.(message.id)}><Undo2 size={12} aria-hidden /> Deshacer todo el turno</button>
          {message.undoTurnError && <p className="assistant-turn-undo-error" role="alert">{message.undoTurnError}</p>}
        </div>
      )}
      {looseAssumptions.length > 0 && (
        <section aria-label="Supuestos">
          <h3>Supuse</h3>
          <ul className="assistant-turn-list">
            {looseAssumptions.map((a) => <li key={`${a.source}:${a.key}`}>{a.label}: {formatChangeValue(a.value)}</li>)}
          </ul>
        </section>
      )}
      {(missing.length > 0 || failed.length > 0 || message.modelNotice) && (
        <p className="assistant-turn-notes">
          {missing.length > 0 && <span>Propuesta incompleta <InfoTip label="Qué falta en la propuesta" text={missing.join(' ')} /></span>}
          {failed.length > 0 && <span>Sin completar: {failed.join(', ')}</span>}
          {message.modelNotice && <span>Modelo de respaldo <InfoTip label="Modelo de respaldo" text={message.modelNotice} /></span>}
        </p>
      )}
      {message.canContinue && (
        <div className="assistant-turn-actions">
          <button type="button" disabled={busy} onClick={actions.continueTurn}><ArrowRight size={12} aria-hidden /> Continuar</button>
        </div>
      )}
    </div>
  );
}
