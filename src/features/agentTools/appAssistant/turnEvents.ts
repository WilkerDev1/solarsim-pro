import { findProjectField, suggestFieldPaths } from '../../../domain/projectFields';
/**
 * Eventos del turno del asistente de la app (F3c) y su reducción pura. Los emite el bucle (F4) y los consume el panel (F5):
 * aquí solo hay tipos y funciones puras, sin interfaz, sin reloj y sin store.
 *
 * Un turno es la secuencia de eventos desde el mensaje del usuario hasta el cierre. La reducción es reproducible (los
 * mismos eventos dan el mismo estado, paso a paso o de golpe) y no muta su entrada; `turn_finished` y un error no
 * recuperable cierran el turno igual (llamadas en curso `interrupted` y resumen), y luego los eventos tardíos se ignoran. Una
 * llamada aplicada no se sobrescribe, y un `idempotency_conflict` no sustituye a la llamada ya terminada de su callId.
 *
 * Los supuestos solo entran si salen de la lista cerrada (`assumptions.ts`); uno inventado queda como error recuperable
 * `assumption_rejected`, que el bucle devuelve al modelo para que lo corrija.
 */
import type { ProjectFieldChange } from '../../../domain/projectEditTransaction';
import type { AgentChange } from '../../../store/slices/agentSlice';
import type { SizingAssumptionUsed } from '../../../domain/sizing';
import {
  assumptionFromSizing, validateDeclaredAssumption, type AssumptionReferences, type DeclaredAssumption, type SizingCitationContext,
} from './assumptions';
import type { AssistantToolResponse } from './toolset';

export const TURN_EVENT_TYPES = [
  'text_delta', 'tool_call_started', 'tool_call_finished', 'confirmation_pending', 'assumption_declared', 'recoverable_error', 'turn_finished',
] as const;
export type TurnEventType = (typeof TURN_EVENT_TYPES)[number];

/** Estado con que termina una llamada (el de `AssistantToolResponse`). */
export type ToolCallStatus = AssistantToolResponse['status'];

export interface TurnSummaryInput {
  /** Lo que falta para completar la propuesta o el pedido, en español. */
  missing?: string[];
  /** Siguientes pasos sugeridos. */
  nextSteps?: string[];
}

export type AssistantTurnEvent =
  /** Texto parcial del modelo (se concatena). */
  | { type: 'text_delta'; text: string }
  | { type: 'tool_call_started'; callId: string; name: string; args?: Record<string, unknown> }
  /** Llamada terminada con su diff por ruta (vacío si no cambió nada). */
  | {
    type: 'tool_call_finished'; callId: string; name: string; status: ToolCallStatus; changes: ProjectFieldChange[];
    proposalId?: string; activityId?: string; error?: { code: string; message: string };
  }
  /** Un cambio espera la confirmación del usuario en la app (cola de acciones). */
  | { type: 'confirmation_pending'; callId: string; actionId: string; title: string; changes: AgentChange[] }
  | { type: 'assumption_declared'; assumption: DeclaredAssumption }
  /** Error del que el turno se puede recuperar (por defecto); `recoverable: false` lo termina. */
  | { type: 'recoverable_error'; code: string; message: string; callId?: string; recoverable?: boolean }
  /** Cierre del turno: lo que el bucle sabe además de lo que ya dicen los eventos. */
  | { type: 'turn_finished'; summary: TurnSummaryInput };

export interface TurnToolCall {
  callId: string;
  name: string;
  /** `running` mientras no termina; `interrupted` si el turno se cerró antes. */
  status: ToolCallStatus | 'running' | 'interrupted';
  /** Argumentos con que la pidió el modelo (para saber a qué apuntaba y para el registro exportable). */
  args?: Record<string, unknown>;
  changes: ProjectFieldChange[];
  proposalId?: string;
  activityId?: string;
  error?: { code: string; message: string };
}

export interface TurnPendingConfirmation {
  callId: string;
  actionId: string;
  title: string;
  changes: AgentChange[];
}

export interface TurnError {
  code: string;
  message: string;
  callId?: string;
  recoverable: boolean;
}

/** Resumen del turno: qué cambió, qué se supuso, qué espera confirmación, qué falta y qué sigue. */
export interface TurnSummary {
  changes: (ProjectFieldChange & { proposalId?: string })[];
  assumptions: DeclaredAssumption[];
  pendingConfirmations: TurnPendingConfirmation[];
  missing: string[];
  nextSteps: string[];
  /** Herramientas que fallaron o quedaron interrumpidas (sin las que un reintento posterior sí completó). */
  failedTools: string[];
  /** Propuestas tocadas, en orden de aparición. */
  proposalIds: string[];
}

export interface TurnState {
  turnId: string;
  status: 'running' | 'finished' | 'failed';
  text: string;
  tools: Record<string, TurnToolCall>;
  /** Orden de las llamadas (por primera aparición). */
  toolOrder: string[];
  pendingConfirmations: TurnPendingConfirmation[];
  assumptions: DeclaredAssumption[];
  errors: TurnError[];
  /** Solo al terminar. */
  summary?: TurnSummary;
}

export function initialTurnState(turnId: string): TurnState {
  return { turnId, status: 'running', text: '', tools: {}, toolOrder: [], pendingConfirmations: [], assumptions: [], errors: [] };
}

const sameAssumption = (a: DeclaredAssumption, b: DeclaredAssumption) => a.source === b.source && a.key === b.key && JSON.stringify(a.value) === JSON.stringify(b.value);
const unique = (values: readonly string[]) => [...new Set(values)];

function withTool(state: TurnState, call: TurnToolCall): TurnState {
  return {
    ...state,
    tools: { ...state.tools, [call.callId]: call },
    toolOrder: state.toolOrder.includes(call.callId) ? state.toolOrder : [...state.toolOrder, call.callId],
  };
}

const SUCCEEDED: ReadonlySet<TurnToolCall['status']> = new Set(['ok', 'applied', 'pending_confirmation']);
/** A qué propuesta (o registro) apuntaba una llamada: la de su resultado o, si falló antes, la de sus argumentos. */
function callTarget(call: TurnToolCall): string | undefined {
  if (call.proposalId) return call.proposalId;
  const { proposalId, id } = call.args ?? {};
  return typeof proposalId === 'string' ? proposalId : typeof id === 'string' ? id : undefined;
}

const EQUIPMENT_LISTS: Readonly<Record<string, string>> = { panels: 'panel', inverters: 'inverter', batteries: 'battery' };
/** Extras y descuentos: partes distintas de la propuesta, y cada operación es una fila (un lote puede traer varias). */
const ROW_AREAS: Readonly<Record<string, string>> = { customItems: 'financials:items', customDiscounts: 'financials:discounts' };
/** Qué parte de la propuesta toca una operación de un lote: una lista de equipos, los extras, los descuentos o la sección. */
function operationArea(op: unknown): string | undefined {
  const { op: kind, path, equipment, what } = (op ?? {}) as { op?: unknown; path?: unknown; equipment?: unknown; what?: unknown };
  if (kind === 'set' && typeof path === 'string') {
    // Una ruta que no existe (`energyCostPerKWh`) cuenta como la que la app le sugirió al modelo (`rates.energyCostPerKWh`).
    const [section, field = ''] = (findProjectField(path) ? path : suggestFieldPaths(path, 1)[0] ?? path).split('.');
    const name = field.replace(/\[.*$/, '');
    const list = EQUIPMENT_LISTS[name];
    if (section === 'financials' && ROW_AREAS[name]) return ROW_AREAS[name];
    return section === 'specs' && list ? `equipment:${list}` : section === 'specs' && /^(hasBattery|battery)/.test(field) ? 'equipment:battery' : section.replace(/\[.*$/, '');
  }
  if (kind === 'select_equipment' || kind === 'add_equipment' || kind === 'remove_equipment') return typeof equipment === 'string' ? `equipment:${equipment}` : undefined;
  if (kind === 'set_storage') return 'equipment:battery';
  if (kind === 'set_tariff' || kind === 'apply_official_tariff' || kind === 'set_net_metering') return 'rates';
  if (kind === 'set_radiation') return 'client';
  if (kind === 'set_consumption') return 'monthlyConsumption';
  if (kind === 'set_margin_pct') return 'specs';
  if (kind === 'set_coverage') return 'rates';
  if (kind === 'adjust') return what === 'consumption' ? 'monthlyConsumption' : what === 'coverage' ? 'rates' : what === 'panels' ? 'equipment:panel' : 'specs';
  if (kind === 'upsert_item' || kind === 'remove_item') return ROW_AREAS.customItems;
  if (kind === 'upsert_discount' || kind === 'remove_discount') return ROW_AREAS.customDiscounts;
  return typeof kind === 'string' ? `op:${kind}` : undefined;
}
const isRowArea = (area: string) => Object.values(ROW_AREAS).includes(area);
/**
 * Partes que toca un lote (`args.ops`) y cuánto de cada una, o `undefined` si la llamada no es un lote o no se sabe. Las
 * secciones cuentan una vez. En extras y descuentos cuenta cada fila (`upsert_*`, `remove_*`); un `set` por ruta sobre la lista
 * no dice cuántas filas toca: como intento fallido vale por una, como reintento las cubre todas.
 */
function callAreas(call: TurnToolCall, role: 'failed' | 'retry'): Map<string, number> | undefined {
  const ops = call.args?.ops;
  if (!Array.isArray(ops)) return undefined;
  const areas = new Map<string, number>();
  for (const op of ops) {
    const area = operationArea(op);
    if (!area) continue;
    const byPath = (op as { op?: unknown }).op === 'set';
    if (!isRowArea(area)) areas.set(area, 1);
    else if (byPath) areas.set(area, role === 'retry' ? Infinity : Math.max(areas.get(area) ?? 0, 1));
    else areas.set(area, (areas.get(area) ?? 0) + 1);
  }
  return areas.size ? areas : undefined;
}
/**
 * ¿Los lotes posteriores cubren TODO lo que intentó el fallido? Un lote es atómico: si el reintento solo hace una parte (la
 * grúa pero no el descuento, un extra de dos), lo demás sigue sin hacerse y el fallo cuenta. El reintento puede ir repartido en
 * varias llamadas. Sin lotes que comparar, vale la herramienta y el destino.
 */
function sameIntent(failed: TurnToolCall, later: readonly TurnToolCall[]): boolean {
  const needed = callAreas(failed, 'failed');
  if (!needed) return true;
  const retried = later.map((call) => callAreas(call, 'retry'));
  if (retried.some((areas) => !areas)) return true;
  return [...needed].every(([area, count]) => retried.reduce((sum, areas) => sum + (areas!.get(area) ?? 0), 0) >= count);
}

/**
 * Llamadas que fallaron pero que el modelo reintentó con éxito en el mismo turno: llamadas POSTERIORES de la misma
 * herramienta, sobre el mismo destino (o sin destino conocido en alguna de las dos), que terminaron bien y, si son lotes de
 * operaciones, cubren entre todas las partes de la propuesta que tocaba el fallido, fila a fila en extras y descuentos (otra
 * edición distinta, o solo una parte del lote, no recupera nada). Ese fallo fue un paso
 * intermedio, no el resultado del turno: no cuenta como «sin completar» ni deja tarjeta de error (sigue en el registro).
 */
export function recoveredToolCalls(state: Pick<TurnState, 'tools' | 'toolOrder'>): string[] {
  const calls = state.toolOrder.map((id) => state.tools[id]);
  return calls
    .filter((call, index) => {
      if (call.status !== 'error') return false;
      const a = callTarget(call);
      const later = calls.slice(index + 1).filter((other) => {
        const b = callTarget(other);
        return other.name === call.name && SUCCEEDED.has(other.status) && (!a || !b || a === b);
      });
      return later.length > 0 && sameIntent(call, later);
    })
    .map((call) => call.callId);
}

/** El resumen del estado actual (con lo que añadió el cierre, si lo hubo). */
export function turnSummary(state: TurnState, input: TurnSummaryInput = { missing: state.summary?.missing, nextSteps: state.summary?.nextSteps }): TurnSummary {
  const calls = state.toolOrder.map((id) => state.tools[id]);
  const recovered = new Set(recoveredToolCalls(state));
  return {
    changes: calls.flatMap((call) => (call.status === 'applied' ? call.changes.map((change) => ({ ...(call.proposalId ? { proposalId: call.proposalId } : {}), ...change })) : [])),
    assumptions: state.assumptions,
    pendingConfirmations: state.pendingConfirmations,
    missing: [...(input.missing ?? [])],
    nextSteps: [...(input.nextSteps ?? [])],
    failedTools: unique(calls.filter((call) => (call.status === 'error' && !recovered.has(call.callId)) || call.status === 'interrupted').map((call) => call.name)),
    proposalIds: unique(calls.flatMap((call) => (call.proposalId ? [call.proposalId] : []))),
  };
}

/** Cierra el turno con `status`: las llamadas en curso quedan interrumpidas y se calcula el resumen. */
function closeTurn(state: TurnState, status: 'finished' | 'failed', input: TurnSummaryInput): TurnState {
  const tools = Object.fromEntries(Object.entries(state.tools).map(([id, call]) => [id, call.status === 'running' ? { ...call, status: 'interrupted' as const } : call]));
  const closed: TurnState = { ...state, tools, status };
  return { ...closed, summary: turnSummary(closed, input) };
}

/**
 * Aplica un evento. No muta `state`; devuelve el mismo objeto si el evento no cambia nada. `refs` (Ajustes vigentes y la
 * propuesta del turno) valida los supuestos de esas fuentes: sin ellas, un supuesto de Ajustes o de la propuesta se rechaza.
 */
export function reduceTurnEvent(state: TurnState, event: AssistantTurnEvent, refs: AssumptionReferences = {}): TurnState {
  if (state.status !== 'running') return state;
  switch (event?.type) {
    case 'text_delta':
      return event.text ? { ...state, text: state.text + event.text } : state;
    case 'tool_call_started': {
      // Un reinicio del mismo callId (reintento) no borra una llamada que ya terminó: conserva su estado y su diff.
      const known = state.tools[event.callId];
      if (known && known.status !== 'running') return state;
      return withTool(state, { callId: event.callId, name: event.name, status: 'running', ...(event.args ? { args: event.args } : {}), changes: [] });
    }
    case 'tool_call_finished': {
      // Una llamada ya terminada no se pierde: una respuesta posterior del mismo callId solo cuenta si es la transición real
      // de una confirmación (pendiente → aplicada o error, el estado de la acción en la cola). Un idempotency_conflict (el
      // callId se reutilizó con otros argumentos) nunca sustituye a la llamada: queda como error recuperable, que el mismo
      // toolResponseEvents emite. Tampoco un error posterior borra lo aplicado.
      const known = state.tools[event.callId];
      if (known && known.status !== 'running') {
        if (event.error?.code === 'idempotency_conflict') return state;
        if (known.status === 'applied') return state;
      }
      const next = withTool(state, {
        callId: event.callId, name: event.name, status: event.status, ...(known?.args ? { args: known.args } : {}), changes: [...event.changes],
        ...(event.proposalId ? { proposalId: event.proposalId } : {}), ...(event.activityId ? { activityId: event.activityId } : {}),
        ...(event.error ? { error: event.error } : {}),
      });
      // Una llamada que terminó aplicada o con error ya no espera confirmación.
      return event.status === 'pending_confirmation' ? next : { ...next, pendingConfirmations: next.pendingConfirmations.filter((p) => p.callId !== event.callId) };
    }
    case 'confirmation_pending': {
      const pending = { callId: event.callId, actionId: event.actionId, title: event.title, changes: [...event.changes] };
      return { ...state, pendingConfirmations: [...state.pendingConfirmations.filter((p) => p.actionId !== event.actionId), pending] };
    }
    case 'assumption_declared': {
      const result = validateDeclaredAssumption(event.assumption, refs);
      if (!result.ok) return { ...state, errors: [...state.errors, { code: 'assumption_rejected', message: result.reason, recoverable: true }] };
      if (state.assumptions.some((a) => sameAssumption(a, result.assumption))) return state;
      return { ...state, assumptions: [...state.assumptions, result.assumption] };
    }
    case 'recoverable_error': {
      const recoverable = event.recoverable !== false;
      const error: TurnError = { code: event.code, message: event.message, ...(event.callId ? { callId: event.callId } : {}), recoverable };
      const next = { ...state, errors: [...state.errors, error] };
      // Un error no recuperable cierra el turno como turn_finished: lo en curso queda interrumpido y hay resumen de lo hecho.
      return recoverable ? next : closeTurn(next, 'failed', {});
    }
    case 'turn_finished':
      return closeTurn(state, 'finished', event.summary);
    default:
      return state;
  }
}

export const reduceTurnEvents = (state: TurnState, events: readonly AssistantTurnEvent[], refs: AssumptionReferences = {}): TurnState =>
  events.reduce((acc, event) => reduceTurnEvent(acc, event, refs), state);

/**
 * Eventos de una respuesta del conjunto del asistente (`executeAssistantToolset`): la llamada terminada con su diff, la
 * confirmación pendiente (con los cambios de su tarjeta), el error recuperable y los supuestos que cite el dimensionado
 * (`data.assumptions`, de la lista cerrada; el resto se descarta). `context` lleva la propuesta del turno y los argumentos
 * de la llamada: sin la propuesta no se declara un dato «de la propuesta», y lo pedido por argumento no es un supuesto.
 */
export function toolResponseEvents(callId: string, response: AssistantToolResponse, context: SizingCitationContext = {}): AssistantTurnEvent[] {
  const events: AssistantTurnEvent[] = [{
    type: 'tool_call_finished', callId, name: response.tool, status: response.status,
    ...(response.proposalId ? { proposalId: response.proposalId } : {}), ...(response.activityId ? { activityId: response.activityId } : {}),
    changes: [...response.changes],
    ...(response.error ? { error: { code: response.error.code, message: response.error.message } } : {}),
  }];
  if (response.status === 'pending_confirmation' && response.actionId) {
    const card = response.cards?.find((c) => c.type === 'pending-action' && c.actionId === response.actionId);
    const changes: AgentChange[] = card && card.type === 'pending-action'
      ? card.changes.map((c) => ({ label: c.label, value: c.after }))
      : response.changes.map((c) => ({ label: c.label, value: JSON.stringify(c.after) }));
    events.push({ type: 'confirmation_pending', callId, actionId: response.actionId, title: card?.title ?? response.tool, changes });
  }
  if (response.status === 'error' && response.error) events.push({ type: 'recoverable_error', callId, code: response.error.code, message: response.error.message });
  const cited = (response.data as { assumptions?: unknown } | undefined)?.assumptions;
  if (Array.isArray(cited))
    for (const used of cited) {
      const assumption = used && typeof used === 'object' ? assumptionFromSizing(used as SizingAssumptionUsed, context) : undefined;
      if (assumption) events.push({ type: 'assumption_declared', assumption });
    }
  return events;
}
