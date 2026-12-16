/** Lo que la respuesta de una herramienta deja en la app (propuesta abierta) y en el mensaje del asistente (sus tarjetas). */
import { energyCalculationMode } from '../../../../shared/applicationFeatures';
import { proposalStateSummary } from '../../../domain/proposalSnapshot';
import { dockHighlightStore } from '../../../store/dockHighlightStore';
import { useSimulationStore } from '../../../store/useSimulationStore';
import { catalogAlternativeNotice, type CatalogAlternative } from '../../agentTools/appAssistant/handlers';
import type { AssistantToolResponse } from '../../agentTools/appAssistant/toolset';
import { effectiveFeatureSettings } from '../../application/featurePolicy';
import { changeCardInputFromResponse } from '../../assistantFeedback/changeCardModel';
import { toolCardFromResponse } from '../../assistantFeedback/toolCards';
import { createdProposalCard, refreshCreatedProposalCard } from '../panelState';
import { openProposalView } from './navigation';
import type { SessionAssistantMessage } from './sessionTypes';
import { assistantToolLabel, isWriteTool } from './turnText';

/** Lo que llena una propuesta recién creada (cliente, tarifa, consumo y equipos): lo que destaca el dock al abrirla. */
const CREATED_PROPOSAL_HIGHLIGHTS = [
  { path: 'client.name', label: 'Cliente' }, { path: 'rates.distributor', label: 'Distribuidora' }, { path: 'monthlyConsumption[0]', label: 'Consumo' },
  { path: 'specs.panels[0].count', label: 'Paneles' }, { path: 'specs.inverters[0].count', label: 'Inversores' },
] as const;

interface ToolCall { name: string; callId: string; args: Record<string, unknown> }
const dataOf = <T>(response: AssistantToolResponse) => response.data as T | undefined;

export const toolError = (tool: string, code: string, message: string): AssistantToolResponse =>
  ({ status: 'error', tool, changes: [], results: { before: null, after: null }, warnings: [], proposal: null, error: { code, message } });

/**
 * `create_proposal` con `openSimulator` y `duplicate_proposal`, ya aplicadas, dejan su propuesta abierta en el simulador, y el
 * resultado se lo dice al modelo. De la copia solo cambia lo que recibe el modelo (que pase a hablar de ella): las tarjetas y
 * el estado del turno siguen con la respuesta de la herramienta.
 */
export function openResultingProposal(call: ToolCall, response: AssistantToolResponse): { response: AssistantToolResponse; forModel?: Partial<AssistantToolResponse>; openedId?: string } {
  if (response.status !== 'applied') return { response };
  if (call.name === 'create_proposal') {
    const data = dataOf<{ openSimulator?: boolean; next?: string }>(response);
    if (!response.proposalId || !data?.openSimulator) return { response };
    openProposalView({ proposalId: response.proposalId, view: 'simulator' });
    // La creación no pasa por un lote por ruta: el dock destaca aquí las secciones que llenó (las rutas sin ancla no destacan nada).
    dockHighlightStore.publish(response.proposalId, response.changes.length ? response.changes.map((c) => ({ path: c.path, label: c.label })) : CREATED_PROPOSAL_HIGHLIGHTS);
    const { next: _next, ...rest } = data;
    return {
      openedId: response.proposalId,
      response: {
        ...response,
        data: { ...rest, opened: 'simulator', note: 'La app ya la abrió en el simulador: el usuario la está viendo.' },
        ...(response.proposal ? { proposal: { ...response.proposal, open: true } } : {}),
      },
    };
  }
  const copyId = call.name === 'duplicate_proposal' ? dataOf<{ proposalId?: string }>(response)?.proposalId : undefined;
  const state = useSimulationStore.getState();
  const copy = copyId ? state.projects.find((p) => p.id === copyId) : undefined;
  if (!copy) return { response };
  openProposalView({ proposalId: copy.id, view: 'simulator' });
  return {
    response, openedId: copy.id,
    forModel: {
      proposalId: copy.id,
      data: { ...(response.data as object), sourceProposalId: response.proposalId, opened: 'simulator', note: 'La app ya abrió la copia en el simulador: es la propuesta activa y el usuario la está viendo. No hace falta abrirla.' },
      proposal: proposalStateSummary(copy, { open: true, mode: energyCalculationMode(effectiveFeatureSettings(useSimulationStore.getState())) }),
    },
  };
}

/**
 * Lo que cada propuesta deja sin completar en este turno: lo que ya faltaba antes no es suyo. Una vista previa (size_system,
 * previewOnly) no deja nada pendiente: su «después» no es el estado de la propuesta.
 */
export function incompleteTracker() {
  const incomplete = new Map<string, string[]>();
  const knownBefore = new Map<string, Set<string>>();
  return {
    note(response: AssistantToolResponse): void {
      const { before, after } = response.results ?? { before: null, after: null };
      if (!response.proposalId || !after || dataOf<{ applied?: boolean }>(response)?.applied === false) return;
      if (!knownBefore.has(response.proposalId)) knownBefore.set(response.proposalId, new Set(before && !before.complete ? before.reasons.map((r) => r.message) : []));
      const already = knownBefore.get(response.proposalId)!;
      incomplete.set(response.proposalId, after.complete ? [] : after.reasons.map((r) => r.message).filter((m) => !already.has(m)));
    },
    missing: () => [...new Set([...incomplete.values()].flat())],
  };
}

/** El mensaje con las tarjetas de esta llamada. `knownAssumptions`: cuántos supuestos había antes de ella. */
export function withToolCards(message: SessionAssistantMessage, call: ToolCall, response: AssistantToolResponse, knownAssumptions: number): SessionAssistantMessage {
  const { callId } = call;
  const next = { ...message };
  if (!response.duplicate) {
    // La tarjeta de cambio con los datos reales: diff, resultados antes/después, avisos y los supuestos que esta llamada
    // declaró. Una consulta no tiene tarjeta; un error, solo si la herramienta escribe. Una alternativa de catálogo dice a la
    // vista qué se pidió y que no está; lo que siempre se confirma sin diff (publicar, guardar un escaneo), qué se va a hacer.
    const data = dataOf<{ catalogAlternative?: CatalogAlternative; confirmNotice?: string }>(response);
    const alternative = data?.catalogAlternative;
    const notice = alternative ? catalogAlternativeNotice(alternative) : response.status === 'pending_confirmation' ? data?.confirmNotice : undefined;
    const title = typeof call.args.title === 'string' && call.args.title.trim() ? call.args.title.trim() : assistantToolLabel(call.name);
    const input = changeCardInputFromResponse(response, {
      title: alternative ? 'Alternativa del catálogo' : title, ...(notice ? { notice } : {}), assumptions: message.turn.assumptions.slice(knownAssumptions),
    });
    if (input && (input.status !== 'error' || isWriteTool(call.name))) next.changeCards = [...(next.changeCards ?? []), { callId, input }];
    // Entregables (PDF fusionado y enlace real) y documento escaneado: su tarjeta propia. Los bytes del PDF no van aquí.
    const card = toolCardFromResponse(response);
    if (card) next.toolCards = [...(next.toolCards ?? []), { callId, card }];
    // La creación no tiene diff por ruta: su tarjeta es «Propuesta creada» (equipos y cifras del motor si está completa).
    const created = createdProposalCard(response);
    if (created) return { ...next, createdProposals: [...(next.createdProposals ?? []), { callId, card: created }] };
  }
  // Un cambio posterior del mismo turno sobre una propuesta creada (quitar baterías, inyección cero…) pone su tarjeta al día:
  // nunca muestra la configuración inicial contraria a la que quedó guardada.
  if (response.status === 'applied' && next.createdProposals?.some((c) => c.card.proposalId === response.proposalId))
    next.createdProposals = next.createdProposals.map((c) => ({ ...c, card: refreshCreatedProposalCard(c.card, response) }));
  return next;
}
