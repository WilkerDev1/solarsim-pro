/**
 * Estado derivado del panel del asistente (F5b). Puro: sin React ni store, sobre el estado de la sesión.
 *
 * - `assistantBadge`: la insignia discreta del botón del asistente (trabajo en curso o cambios sin ver con el panel cerrado).
 * - `turnChangeCards`: las tarjetas de cambio (ChangeCard de F5a) de un turno, sin las de un fallo que el modelo reintentó
 *   con éxito (`recoveredToolCalls`), que con el turno en curso tampoco se adelantan, y con su estado al día: lo deshecho (desde el
 *   panel o por `undo_change`) pasa a «deshecho», un Deshacer fallido muestra su motivo (y solo deja de ofrecerse si el fallo
 *   es permanente), lo confirmado o rechazado deja de pedir confirmación y lo caducado se ve caducado antes de pulsarlo.
 * - `turnUndoTargets`: lo que revierte «Deshacer todo el turno» (sin lo que ya falló de forma permanente).
 * - `createdProposalCard` / `refreshCreatedProposalCard` / `createdProposalStatus`: la tarjeta «Propuesta creada» (equipos en
 *   uso y, si está completa, kWp, precio, ahorro y retorno), al día con los cambios posteriores del mismo turno, y si sigue
 *   viva, se deshizo o está en la papelera.
 * - `assistantPanelBlock`: qué hace el panel con un modal o la papelera encima.
 */
import type { ChangeCardInput } from '../assistantFeedback/changeCardModel';
import type { AssistantSessionState, SessionAssistantMessage } from './session/assistantSession';
import type { AgentActivityEntry, PendingAgentAction } from '../../store/slices/agentSlice';
import type { AssistantToolResponse } from '../agentTools/appAssistant/toolset';
import { recoveredToolCalls } from '../agentTools/appAssistant/turnEvents';
import type { EngineResults, ProposalStateSummary } from '../../domain/proposalSnapshot';

export type AssistantBadgeKind = 'working' | 'unseen' | null;

export function assistantBadge(state: Pick<AssistantSessionState, 'busy' | 'unseen' | 'queued'>): { kind: AssistantBadgeKind; label: string } {
  if (state.busy) return { kind: 'working', label: state.queued ? 'trabajando; tu mensaje está en cola' : 'trabajando' };
  if (state.unseen) return { kind: 'unseen', label: 'respuesta o cambios sin ver' };
  return { kind: null, label: '' };
}

/**
 * El texto de la burbuja del asistente: el que está llegando, la respuesta final o, mientras trabaja, su última nota
 * (`progress`), que se queda en su sitio hasta que otro texto la sustituye.
 */
export function turnVisibleText(message: Pick<SessionAssistantMessage, 'turn' | 'liveText' | 'progressText'>): { text: string; progress: boolean } {
  const text = message.liveText.trim() ? message.liveText : message.turn.text;
  return text || !message.progressText ? { text, progress: false } : { text: message.progressText, progress: true };
}

export interface TurnChangeCard { callId: string; input: ChangeCardInput; }

/**
 * Lo que dice el store en este momento: la actividad (un cambio deshecho por el modelo con `undo_change` o desde Ajustes) y
 * la cola de confirmaciones (resuelta fuera del panel, o caducada). `now` para la caducidad (puro: sin reloj propio).
 */
export interface TurnDetailsLive {
  agentActivity: readonly Pick<AgentActivityEntry, 'id' | 'status' | 'source' | 'turnId' | 'undo'>[];
  pendingAgentActions: readonly (Pick<PendingAgentAction, 'id' | 'status' | 'expiresAt' | 'activityId' | 'error'> & Partial<Pick<PendingAgentAction, 'createdAt' | 'running'>>)[];
  /** Las propuestas (para saber si una creada sigue viva o está en la papelera). */
  projects?: readonly { id: string; isDeleted?: boolean }[];
  now: number;
}

const EXPIRED_MESSAGE = 'La acción caducó. Pide al asistente que la prepare de nuevo.';

/**
 * Las tarjetas del turno, en orden de llamada, al día: lo resuelto desde el panel (deshacer, su fallo, confirmar, rechazar)
 * y, con `live`, lo que dice el store (deshecho por otra vía, confirmación resuelta fuera o caducada al pintarla).
 */
export function turnChangeCards(
  message: Pick<SessionAssistantMessage, 'changeCards' | 'undone' | 'undoErrors' | 'undoBlocked' | 'resolutions'> & Partial<Pick<SessionAssistantMessage, 'turn'>>,
  live?: TurnDetailsLive,
): TurnChangeCard[] {
  // Un fallo que el modelo reintentó con éxito en el mismo turno no deja tarjeta de error: la acción sí se completó.
  const recovered = new Set(message.turn ? recoveredToolCalls(message.turn) : []);
  const activity = (id: string) => live?.agentActivity.find((a) => a.id === id);
  const pending = (id: string) => live?.pendingAgentActions.find((a) => a.id === id);
  const applied = (input: ChangeCardInput): ChangeCardInput => {
    const id = input.activityId;
    if (!id) return input;
    if (message.undone?.[id] || activity(id)?.status === 'undone') return { ...input, status: 'undone' };
    const failed = message.undoErrors?.[id];
    if (!failed) return input;
    // El motivo queda en la tarjeta (role=alert). Si el fallo es permanente (la propuesta cambió después en lo que tocó el
    // cambio, o ya no existe) Deshacer no se vuelve a ofrecer: fallaría igual. Si es pasajero (solo lectura, conflicto,
    // papelera), se mantiene para reintentar.
    return { ...input, ...(message.undoBlocked?.[id] ? { activityId: undefined } : {}), error: { code: 'undo_failed', message: failed } };
  };
  // Y mientras el turno sigue, el fallo espera: el modelo suele corregirlo en la ronda siguiente. Al cerrar sin recuperarlo, sale.
  const running = message.turn?.status === 'running';
  return (message.changeCards ?? []).filter(({ callId, input }) => !(input.status === 'error' && (running || recovered.has(callId)))).map(({ callId, input }) => {
    if (input.status === 'applied') return { callId, input: applied(input) };
    if (input.status === 'pending_confirmation' && input.actionId) {
      const resolution = message.resolutions?.[input.actionId];
      const action = pending(input.actionId);
      // Confirmada, pero su efecto está en la red (revocar): en curso, y si al final falla, el fallo.
      if (action?.status === 'applied' && action.running) return { callId, input: { ...input, status: 'running', actionId: undefined } };
      if (resolution === 'applied' && action?.status === 'failed')
        return { callId, input: { ...input, status: 'error', actionId: undefined, error: { code: 'confirm_failed', message: action.error || 'No se pudo aplicar.' } } };
      if (resolution === 'applied' || (!resolution && action?.status === 'applied'))
      {
        // Lo que no se puede deshacer (p. ej. publicar el enlace) queda aplicado sin ofrecer Deshacer.
        const undoable = action?.activityId && activity(action.activityId)?.undo === undefined && activity(action.activityId) ? undefined : action?.activityId;
        return { callId, input: applied({ ...input, status: 'applied', actionId: undefined, ...(undoable ? { activityId: undoable } : {}) }) };
      }
      if (resolution === 'rejected' || (!resolution && action?.status === 'rejected')) return { callId, input: { ...input, status: 'rejected' } };
      if (resolution) return { callId, input: { ...input, status: /caduc/i.test(resolution) ? 'expired' : 'error', error: { code: 'confirm_failed', message: resolution } } };
      if (action && (action.status === 'expired' || (action.status === 'pending' && live && Date.parse(action.expiresAt) < live.now)))
        return { callId, input: { ...input, status: 'expired', actionId: undefined, error: { code: 'expired', message: EXPIRED_MESSAGE } } };
      if (action?.status === 'failed')
        return { callId, input: { ...input, status: 'error', actionId: undefined, error: { code: 'confirm_failed', message: action.error || 'No se pudo aplicar.' } } };
    }
    return { callId, input };
  });
}

/** Hasta cuándo vale una confirmación pendiente (para su ⓘ), o `undefined` si ya no está pendiente. */
export function pendingValidUntil(actionId: string, live: TurnDetailsLive | undefined): string | undefined {
  const action = live?.pendingAgentActions.find((a) => a.id === actionId);
  return action?.status === 'pending' ? action.expiresAt : undefined;
}

/**
 * Lo que revierte «Deshacer todo el turno»: los cambios del asistente de ese turno aún aplicados y deshacibles, del más
 * reciente al más antiguo (la actividad ya va en ese orden). Mandar a la papelera o restaurar no entra: esos piden la
 * confirmación de siempre (`undo_change` o la papelera).
 */
export function turnUndoTargets(turnId: string, agentActivity: TurnDetailsLive['agentActivity'], blocked?: Readonly<Record<string, boolean>>): string[] {
  return agentActivity
    .filter((a) => a.turnId === turnId && a.source === 'app-assistant' && a.status === 'applied' && !!a.undo && a.undo.op !== 'trash' && a.undo.op !== 'restore' && !blocked?.[a.id])
    .map((a) => a.id);
}

/**
 * Qué hace el panel con algo encima: la papelera lo oculta; un modal (ajustes, lectores de IA, nueva simulación, conflicto)
 * también, salvo acoplado, donde se reserva la columna vacía para que el contenido no salte de ancho al abrir y cerrar el modal.
 */
export function assistantPanelBlock(
  state: { isSettingsModalOpen: boolean; isAIDatasheetModalOpen: boolean; isAIPriceCatalogModalOpen: boolean; isNewProjectModalOpen: boolean; activeConflict: unknown; isTrashActive: boolean },
  docked: boolean,
): 'reserve' | 'hide' | null {
  if (state.isTrashActive) return 'hide';
  const modal = state.isSettingsModalOpen || state.isAIDatasheetModalOpen || state.isAIPriceCatalogModalOpen || state.isNewProjectModalOpen || !!state.activeConflict;
  if (!modal) return null;
  return docked ? 'reserve' : 'hide';
}

// ── Tarjeta «Propuesta creada» ──────────────────────────────────────────────────────────────────────────────────────────
export interface CreatedProposalCardView {
  proposalId: string;
  name: string;
  /** «10× Canadian 620 W», por grupo (paneles, inversores, baterías). */
  equipment: string[];
  /** Cifras del motor, solo si la propuesta está completa; `null` si no (nunca ceros falsos, ADR 0009). */
  metrics: { label: string; value: string }[] | null;
  /** Lo que falta si está incompleta. */
  reasons: string[];
}

/**
 * Si la propuesta creada sigue viva: `undone` si su creación se deshizo (desde Ajustes o con `undo_change`, que la manda a la
 * papelera), `trashed` si está en la papelera o ya no existe. En ambos casos la tarjeta no muestra cifras.
 */
export function createdProposalStatus(
  message: Pick<SessionAssistantMessage, 'turn'>,
  callId: string,
  proposalId: string,
  live: TurnDetailsLive | undefined,
): 'live' | 'undone' | 'trashed' {
  if (!live) return 'live';
  const activityId = message.turn.tools[callId]?.activityId;
  if (activityId && live.agentActivity.find((a) => a.id === activityId)?.status === 'undone') return 'undone';
  if (live.projects) {
    const project = live.projects.find((p) => p.id === proposalId);
    if (!project || project.isDeleted) return 'trashed';
  }
  return 'live';
}

const money = (v: number) => `$${v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/**
 * Vista de la tarjeta a partir del resumen de la propuesta y de los resultados del motor. Los equipos son los que el motor
 * usa: con «Incluir batería» apagado (`hasBattery: false`) el grupo de batería que la fábrica deja oculto (para no inventar
 * un precio al encenderla, ver `newProposal.ts`) NO se lista, igual que `readEquipment` no lo devuelve.
 */
export function createdProposalView(proposalId: string, summary: ProposalStateSummary | null, after: EngineResults | null): CreatedProposalCardView {
  const groups = summary ? [...summary.equipment.panels, ...summary.equipment.inverters, ...(summary.hasBattery ? summary.equipment.batteries : [])] : [];
  const equipment = groups.filter((g) => g.count > 0 && g.brandModel).map((g) => `${g.count}× ${g.brandModel}`);
  const metrics = after?.complete
    ? [
      { label: 'Potencia', value: `${after.metrics.systemCapacityKWp.toLocaleString('en-US', { maximumFractionDigits: 2 })} kWp` },
      { label: 'Precio de contrato', value: money(after.metrics.contractPriceUSD) },
      { label: 'Ahorro del año 1', value: money(after.metrics.year1SavingsUSD) },
      { label: 'Retorno', value: `${after.metrics.paybackYears.toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} años` },
    ]
    : null;
  return {
    proposalId,
    name: summary?.name || 'Propuesta nueva',
    equipment,
    metrics,
    reasons: after && !after.complete ? after.reasons.map((r) => r.message) : [],
  };
}

/** La tarjeta de una `create_proposal` aplicada, a partir de su respuesta (`results.after` y el resumen de la propuesta). */
export function createdProposalCard(response: AssistantToolResponse): CreatedProposalCardView | null {
  if (response.tool !== 'create_proposal' || response.status !== 'applied' || !response.proposalId) return null;
  return createdProposalView(response.proposalId, response.proposal, response.results?.after ?? null);
}

/**
 * La tarjeta «Propuesta creada» al día con un cambio aplicado DESPUÉS en el mismo turno sobre esa propuesta (p. ej.
 * `edit_proposal` que quita las baterías o pone inyección cero): equipos del resumen actualizado y, si la respuesta trae
 * resultados del motor, sus cifras (o los motivos de «incompleta», nunca cifras). Sin resultados nuevos (una herramienta
 * que no recalcula) conserva las cifras anteriores. Devuelve la misma tarjeta si la respuesta no la toca.
 */
export function refreshCreatedProposalCard(card: CreatedProposalCardView, response: AssistantToolResponse): CreatedProposalCardView {
  if (response.status !== 'applied' || response.duplicate || response.proposalId !== card.proposalId || !response.proposal) return card;
  const after = response.results?.after ?? null;
  const next = createdProposalView(card.proposalId, response.proposal, after);
  return after ? next : { ...next, metrics: card.metrics, reasons: card.reasons };
}
