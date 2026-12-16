/**
 * Conjunto de herramientas del asistente de la app (F3a): las declaraciones en un solo sitio (`definitions.ts`) y una sola
 * entrada para ejecutarlas, `executeAssistantToolset`, que devuelve SIEMPRE la misma forma (`AssistantToolResponse`): estado,
 * cambios por ruta, resultados del motor antes y después (o los motivos de «incompleta», nunca cifras), avisos, datos propios
 * y el resumen compacto y actualizado de la propuesta. Ese contexto vivo es el cuerpo de `functionResponse.response`: el bucle
 * de F4 lo manda tal cual (sin las tarjetas, que son de la interfaz, y con `appContext`), nunca como un texto aparte.
 *
 * Lo usa el bucle del asistente flotante desde F4 (`src/features/assistant/session/`); `listAgentTools('app-assistant')` queda
 * para las copias doradas del contrato y el MCP local.
 * Permisos: los de siempre (política por fuente y rol; un lote con precios es protegido entero) más el perfil «edición en
 * vivo» (F3b, ADR 0010): `edit_proposal` y el deshacer de sus cambios se quedan dentro de una propuesta (`scope: 'proposal'`),
 * así desde el asistente de la app se aplican al momento con diff y deshacer; la misma llamada desde otra superficie, o lo
 * compartido (estado, decisión comercial, clientes, papelera…), sigue la decisión de siempre (`permissionProfile.ts`).
 */
import type { AgentToolCall, AgentToolDefinition, AgentToolOutcome } from '../../../../shared/agentTools/types';
import type { AgentCard } from '../../../../shared/agentCards';
import { validateJsonSchema } from '../../../../shared/agentTools/jsonSchema';
import { agentPolicyKey } from '../../../store/slices/agentSlice';
import { diffProjectFields } from '../../../domain/projectEditTransaction';
import { engineResults, proposalStateSummary, type ProposalStateSummary } from '../../../domain/proposalSnapshot';
import { energyCalculationMode } from '../../../../shared/applicationFeatures';
import { effectiveFeatureSettings } from '../../application/featurePolicy';
import { operationsRenamePricedEquipment, operationsTouchPricing, operationsWriteEquipmentCost } from './pricingOps';
import { visibleAssistantProjects } from '../../assistant/tools';
import { executeAgentTool, runNativeTool, toolAccess } from '../registry';
import { can } from '../../../../shared/permissions';
import { agentSubject } from '../toolAccess';
import { assistantToolAllowed } from './toolPermissions';
import { ASSISTANT_APP_VIEWS, ASSISTANT_SETTINGS_TABS, navigationTargets } from './navigation';
import { ATTACHMENT_TOOL_HANDLERS } from '../attachmentTools';
import { store, type AgentToolContext, type NativeHandler } from '../nativeTools';
import { APP_ASSISTANT_HANDLERS, undoNeedsConfirmation, undoStaysInProposal, type ToolPayload } from './handlers';
import type { AgentToolScope } from '../permissionProfile';
import { accessHold } from '../../session/accessGate';
import { appAssistantToolDefinitions } from './definitions';
import { DELIVERABLES_HANDLERS } from './deliverables';
import { SCAN_HANDLERS } from './scanner';
import { readChatFile } from './chatFileReader';
import { getTariffs } from './tariffs';

/**
 * En el asistente de la app, anexar un archivo del chat exige confirmación (privacidad del entregable PDF), salvo que el
 * usuario encienda «Anexar archivos sin pedir confirmación» (lo decide `permissionProfile.ts`). El aviso de cada caso es
 * distinto: la vista previa habla de confirmar; lo aplicado, de que ya está en el entregable y se puede deshacer.
 */
const attachProposalFile: NativeHandler = async (args, ctx) => {
  const raw = await ATTACHMENT_TOOL_HANDLERS.attach_file_to_proposal(args, ctx);
  const proposalId = typeof args.proposalId === 'string' ? args.proposalId : undefined;
  const payload = (warning: string, data: unknown): ToolPayload => ({
    ...(proposalId ? { proposalId } : {}), changes: [], results: { before: null, after: null }, warnings: [warning], data,
  });
  const plan = raw.plan;
  return {
    data: payload('El archivo saldrá al final del PDF entregable y se sincronizará con la organización si confirmas.', raw.data),
    plan: plan && {
      ...plan,
      // `appliedPlan` (archivo y destino) es lo que enseña la tarjeta del cambio aplicado, junto a su Deshacer.
      execute: () => ({
        ...plan.execute(),
        data: payload('Anexado sin pedir confirmación, por el ajuste del usuario: sale al final del PDF entregable y se sincroniza con la organización. Se puede deshacer.', { appliedPlan: { title: plan.title, changes: plan.changes } }),
      }),
    },
    cards: raw.cards,
  };
};

/** Las herramientas propias: edición y navegación (`handlers.ts`), entregables (`deliverables.ts`), escáner (`scanner.ts`), lectura de archivos del chat, tarifas filtradas y anexos protegidos. */
const OWN_HANDLERS: Record<string, NativeHandler> = {
  ...APP_ASSISTANT_HANDLERS, ...DELIVERABLES_HANDLERS, ...SCAN_HANDLERS, read_chat_file: readChatFile, get_tariffs: getTariffs,
  attach_file_to_proposal: attachProposalFile,
};

export { APP_ASSISTANT_TOOLSET, appAssistantToolDefinitions } from './definitions';
export { operationsRenamePricedEquipment, operationsTouchPricing, operationsWriteEquipmentCost } from './pricingOps';

export interface AssistantToolResponse extends Required<Pick<ToolPayload, 'changes' | 'results' | 'warnings'>> {
  status: 'ok' | 'applied' | 'pending_confirmation' | 'error';
  tool: string;
  proposalId?: string;
  /** Resumen compacto y actualizado de la propuesta afectada (el «contexto vivo»), o `null` si la herramienta no toca ninguna. */
  proposal: ProposalStateSummary | null;
  data?: unknown;
  cards?: AgentCard[];
  error?: NonNullable<ToolPayload['error']>;
  /** Cambio aplicado (para deshacerlo con undo_change). */
  activityId?: string;
  /** Acción que espera la confirmación del usuario en la app. */
  actionId?: string;
  /** Misma llamada del mismo turno ya ejecutada: no se volvió a aplicar. */
  duplicate?: boolean;
}

/**
 * Declaraciones activas para el asistente de la app: el conjunto fijo, sin las que la política de este dispositivo niega
 * ni las que la cuenta no puede usar (ADR 0016: módulo y nivel, `toolPermissions.ts`). Las compartidas no se reescriben;
 * solo `navigate_app_view`, que es del cliente, deja de ofrecer las vistas de módulos sin acceso.
 */
export function listAssistantToolset(): AgentToolDefinition[] {
  const policy = store().agentPolicy[agentPolicyKey('app-assistant')];
  const subject = agentSubject();
  return appAssistantToolDefinitions()
    .filter((definition) => policy[definition.kind] !== 'deny' && assistantToolAllowed(subject, definition.name))
    .map((definition) => (definition.name === 'navigate_app_view' ? reachableNavigation(definition) : definition));
}

/** `navigate_app_view` con solo las vistas y pestañas de Ajustes que la cuenta puede abrir; la misma declaración si puede todas. */
function reachableNavigation(definition: AgentToolDefinition): AgentToolDefinition {
  const subject = agentSubject();
  const { views, settingsTabs } = navigationTargets((module) => can(subject, module));
  if (views.length === ASSISTANT_APP_VIEWS.length && settingsTabs.length === ASSISTANT_SETTINGS_TABS.length) return definition;
  const properties = definition.inputSchema.properties ?? {};
  return {
    ...definition,
    inputSchema: {
      ...definition.inputSchema,
      properties: { ...properties, view: { ...properties.view, enum: views }, settingsTab: { ...properties.settingsTab, enum: settingsTabs } },
    },
  };
}

/** Herramientas compartidas cuyo `id` es el de una propuesta. */
const PROPOSAL_BY_ID = new Set(['set_proposal_status', 'set_commercial_status', 'duplicate_proposal', 'move_proposal_to_trash', 'get_project', 'get_simulation']);
const proposalIdOf = (name: string, args: Record<string, unknown>) =>
  typeof args.proposalId === 'string' ? args.proposalId : PROPOSAL_BY_ID.has(name) && typeof args.id === 'string' ? args.id : undefined;
function proposalOf(name: string, args: Record<string, unknown>) {
  const id = proposalIdOf(name, args);
  return id ? visibleAssistantProjects().find((p) => p.id === id) : undefined;
}

function response(tool: string, status: AssistantToolResponse['status'], payload: ToolPayload | undefined, extra: Partial<AssistantToolResponse> = {}): AssistantToolResponse {
  const proposalId = payload?.proposalId ?? extra.proposalId;
  const s = store();
  const project = proposalId ? s.projects.find((p) => p.id === proposalId) : undefined;
  return {
    status, tool,
    ...(proposalId ? { proposalId } : {}),
    changes: payload?.changes ?? [],
    results: payload?.results ?? { before: null, after: null },
    warnings: payload?.warnings ?? [],
    // Un error no cambió nada: no repite el resumen (el modelo ya lo tiene o lo pide con get_proposal_state).
    proposal: project && status !== 'error' ? proposalStateSummary(project, { open: project.id === s.activeProjectId, mode: energyCalculationMode(effectiveFeatureSettings(s)) }) : null,
    ...(payload?.data !== undefined ? { data: payload.data } : {}),
    ...(payload?.error ? { error: payload.error } : {}),
    ...extra,
  };
}
const failed = (tool: string, code: string, message: string, extra: Partial<AssistantToolResponse> = {}) =>
  response(tool, 'error', undefined, { error: { code, message }, ...extra });

async function runOwn(handler: NativeHandler, definition: AgentToolDefinition, args: Record<string, unknown>, ctx: AgentToolContext): Promise<AssistantToolResponse> {
  const name = definition.name;
  if (store().agentPolicy[agentPolicyKey(ctx.source)][definition.kind] === 'deny') return failed(name, 'denied', 'Los permisos de agentes de este dispositivo no permiten esta acción.');
  const errors = validateJsonSchema(definition.inputSchema, args);
  if (errors.length) return failed(name, 'invalid_arguments', errors.slice(0, 5).join(' '));
  if (ctx.signal?.aborted) return failed(name, 'cancelled', 'Solicitud cancelada.');
  // Precios ⇒ protegida entera (como touchesPricing hoy); deshacer un cambio protegido o una creación, también.
  const guarded = (name === 'edit_proposal' && operationsTouchPricing(args.ops)) || (name === 'undo_change' && undoNeedsConfirmation(args));
  const effective: AgentToolDefinition = guarded ? { ...definition, kind: 'guarded' } : definition;
  // Dentro de una propuesta y con deshacer: el perfil «edición en vivo» decide (solo para el asistente de la app).
  // Un costo de equipo escrito a mano, o un equipo con precio renombrado o redimensionado, no sale de la transacción: se
  // confirma también en la app (operationsSetManualPrice).
  // Solo con el control estricto de Ajustes → Agentes («confirmar precios escritos a mano»); de fábrica va en vivo.
  const strictManualPrices = store().agentPolicy.appAssistantProfile === 'confirm-manual-prices';
  const outsideLiveEdit = name === 'edit_proposal' && ((strictManualPrices && operationsWriteEquipmentCost(args.ops)) || operationsRenamePricedEquipment(args.ops, proposalOf(name, args)));
  const scope: AgentToolScope = (name === 'edit_proposal' && !outsideLiveEdit) || (name === 'undo_change' && undoStaysInProposal(args)) ? 'proposal' : 'shared';
  let preview: ToolPayload | undefined;
  const capture: NativeHandler = async (a, c) => {
    const result = await handler(a, c);
    preview = result.data as ToolPayload | undefined;
    return result;
  };
  const outcome: AgentToolOutcome = await runNativeTool(capture, effective, args, ctx, { scope });
  const proposalId = proposalIdOf(name, args);
  switch (outcome.status) {
    case 'error': return response(name, 'error', preview?.error ? preview : undefined, { error: { code: outcome.code, message: outcome.message }, ...(proposalId ? { proposalId } : {}) });
    case 'ok': return response(name, preview?.error ? 'error' : 'ok', outcome.data as ToolPayload, { cards: outcome.cards });
    case 'applied': return response(name, 'applied', outcome.data as ToolPayload, { activityId: outcome.activityId, cards: outcome.cards });
    case 'pending_confirmation': return response(name, 'pending_confirmation', preview, { actionId: outcome.actionId, cards: outcome.cards });
  }
}

async function runShared(call: AgentToolCall, args: Record<string, unknown>, ctx: AgentToolContext): Promise<AssistantToolResponse> {
  const before = proposalOf(call.name, args);
  const snapshot = before ? structuredClone(before) : undefined;
  const outcome = await executeAgentTool({ name: call.name, args }, ctx);
  const after = snapshot ? store().projects.find((p) => p.id === snapshot.id) : undefined;
  const mode = energyCalculationMode(effectiveFeatureSettings(store()));
  const applied = outcome.status === 'applied';
  const payload: ToolPayload = {
    ...(snapshot ? { proposalId: snapshot.id } : {}),
    changes: applied && snapshot && after ? diffProjectFields(snapshot, after) : [],
    results: { before: applied && snapshot ? engineResults(snapshot, mode) : null, after: after ? engineResults(after, mode) : null },
    warnings: [],
  };
  switch (outcome.status) {
    case 'error': return response(call.name, 'error', payload, { error: { code: outcome.code, message: outcome.message } });
    case 'ok': {
      const miss = call.name === 'search_equipment' ? catalogMissWarning(args, outcome.data) : undefined;
      return response(call.name, 'ok', { ...payload, ...(miss ? { warnings: [miss] } : {}), data: outcome.data }, { cards: outcome.cards });
    }
    case 'applied': return response(call.name, 'applied', { ...payload, data: outcome.data }, { activityId: outcome.activityId, cards: outcome.cards });
    case 'pending_confirmation': return response(call.name, 'pending_confirmation', { ...payload, data: { summary: outcome.summary } }, { actionId: outcome.actionId, cards: outcome.cards });
  }
}

/**
 * `search_equipment` sin ningún resultado: el equipo pedido no está en el catálogo, y el resultado se lo dice al modelo para
 * que no lo invente ni invente su precio y proponga la alternativa, que confirma el usuario.
 *
 * Un resultado que no es «exacto» NO es una ausencia: el emparejador (`shared/equipmentMatch.ts`) solo devuelve equipos en los
 * que aparecen todas las palabras pedidas (marca incluida) y cuya potencia o capacidad, si se pidió, coincide (1–2 %). «Jinko
 * 650» o «Inversor weco 16 kw» dan `partial` o `spec` sobre el equipo correcto; avisar ahí de que «no está» hacía que el modelo
 * se lo dijera al usuario con el equipo delante. Cada resultado ya explica su coincidencia en `match` y `matchReason`.
 */
export function catalogMissWarning(args: Record<string, unknown>, data: unknown): string | undefined {
  const query = typeof args.query === 'string' ? args.query.trim() : '';
  const equipment = (data as { equipment?: unknown[] } | undefined)?.equipment;
  if (!query || !Array.isArray(equipment) || equipment.length) return undefined;
  return `«${query}» no está en el catálogo. No inventes ese equipo ni su precio: dile al usuario que no está en el catálogo y, si hay un equipo comparable (busca por tipo o potencia), propón la alternativa más cercana con suggest_equipment_alternative, que él confirma. Solo si el usuario dio modelo y precio (o están en su hoja) puedes escribirlo fuera del catálogo.`;
}

/** Respuestas de las escrituras por `owner + turno + llamada`: un reintento del mismo turno no vuelve a aplicar. */
const completed = new Map<string, { fingerprint: string; response: AssistantToolResponse }>();
const MAX_COMPLETED = 200;

/**
 * Una respuesta «pendiente» repetida dice el estado real de su acción en la cola: si el usuario ya la confirmó, aplicada; si la
 * rechazó, caducó o falló, error con ese motivo; solo si sigue esperando, otra vez pendiente.
 */
function withActionStatus(cached: AssistantToolResponse): AssistantToolResponse {
  if (cached.status !== 'pending_confirmation' || !cached.actionId) return cached;
  const action = store().pendingAgentActions.find((a) => a.id === cached.actionId);
  const expired = action?.status === 'pending' && Date.parse(action.expiresAt) < Date.now();
  if (action?.status === 'pending' && !expired) return cached;
  if (action?.status === 'applied') return { ...cached, status: 'applied', ...(action.activityId ? { activityId: action.activityId } : {}) };
  const status = expired ? 'expired' : action?.status ?? 'missing';
  const message = {
    rejected: 'El usuario rechazó este cambio: no lo repitas sin que lo pida de nuevo.',
    expired: 'La confirmación de este cambio caducó: prepáralo de nuevo si el usuario aún lo quiere.',
    failed: `El cambio no se pudo aplicar al confirmarlo: ${(action?.error ?? 'error desconocido').replace(/[.\s]+$/, '')}.`,
    missing: 'Ese cambio ya no está en la cola de confirmación.',
  }[status as 'rejected' | 'expired' | 'failed' | 'missing'] ?? 'Ese cambio ya no está pendiente.';
  return { ...cached, status: 'error', error: { code: `action_${status}`, message } };
}

/** Ejecuta una herramienta del conjunto del asistente de la app. Ver el encabezado del módulo. */
export async function executeAssistantToolset(call: AgentToolCall, ctx: AgentToolContext): Promise<AssistantToolResponse> {
  const definition = appAssistantToolDefinitions().find((d) => d.name === call.name);
  if (!definition) return failed(call.name, 'unknown_tool', 'Esa herramienta no está en el conjunto del asistente.');
  // Antes que la respuesta guardada: con la puerta puesta tampoco se repite lo que ya se leyó.
  const held = accessHold(store());
  if (held) return failed(call.name, held.code, held.message);
  const args = call.args && typeof call.args === 'object' && !Array.isArray(call.args) ? call.args : {};
  // Permisos de la cuenta (ADR 0016), antes que la respuesta guardada: lo que no se ofrece tampoco se ejecuta, y sobre la
  // propuesta indicada deciden papelera y bloqueo, con el código y el mensaje de `authorizeProposal`.
  const access = toolAccess(definition.name, args);
  if (!access.ok) {
    const proposalId = proposalIdOf(definition.name, args);
    return failed(call.name, access.code, access.message, proposalId ? { proposalId } : {});
  }
  const key = definition.kind !== 'read' && ctx.turnId && ctx.callId ? `${ctx.owner}\u0000${ctx.turnId}\u0000${ctx.callId}` : undefined;
  const fingerprint = `${call.name}\u0000${JSON.stringify(args)}`;
  const previous = key ? completed.get(key) : undefined;
  if (previous) {
    if (previous.fingerprint !== fingerprint) return failed(call.name, 'idempotency_conflict', 'Esta llamada del turno ya se usó con otros argumentos.');
    return { ...withActionStatus(previous.response), duplicate: true };
  }
  const handler = OWN_HANDLERS[definition.name];
  const result = handler ? await runOwn(handler, definition, args, ctx) : await runShared(call, args, ctx);
  if (key && result.status !== 'error') {
    completed.set(key, { fingerprint, response: result });
    while (completed.size > MAX_COMPLETED) completed.delete(completed.keys().next().value!);
  }
  return result;
}
