// Runtime for the shared agent tools: one entry point for both in-app assistants and the local MCP bridge.
import { AGENT_TOOL_DEFINITIONS, findAgentTool } from '../../../shared/agentTools/definitions';
import { readOnlyMessage } from '../session/cloudAccess';
import { accessHold } from '../session/accessGate';
import { validateJsonSchema } from '../../../shared/agentTools/jsonSchema';
import type { AgentSource, AgentToolCall, AgentToolDefinition, AgentToolOutcome } from '../../../shared/agentTools/types';
import type { AgentCard } from '../../../shared/agentCards';
import { useSimulationStore } from '../../store/useSimulationStore';
import { isWriterRole } from '../../../shared/permissions';
import { agentPolicyKey, installAgentRuntime, type AgentActivityEntry, type AgentChange, type PendingAgentAction } from '../../store/slices/agentSlice';
import { editableAssistantFields } from '../assistant/validation';
import { applyAssistantAction, assistantOwner, executeAssistantTool } from '../assistant/tools';
import { fingerprint, matchesFingerprint, type AgentToolContext, type NativeHandler, type NativePlan } from './nativeTools';
import { PROPOSAL_TOOL_HANDLERS } from './proposalTools';
import { CATALOG_TOOL_HANDLERS } from './catalogTools';
import { DOCUMENT_TOOL_HANDLERS } from './documentTools';
import { ATTACHMENT_TOOL_HANDLERS } from './attachmentTools';
import { CLIENT_TOOL_HANDLERS } from './clientTools';
import { PRICE_TOOL_HANDLERS } from './priceTools';
import { touchesPricing } from '../assistant/pricingFields';
import { assistantFieldLabel, assistantValueLabel } from '../assistant/labels';
import type { AssistantAction, AssistantCard, AssistantToolResult } from '../assistant/types';
import { decideAgentToolPermission, type AgentToolScope } from './permissionProfile';
import { undoCatalogBatch } from './catalogBatchUndo';

export type { AgentToolContext } from './nativeTools';
const NATIVE_HANDLERS: Record<string, NativeHandler> = { ...PROPOSAL_TOOL_HANDLERS, ...CATALOG_TOOL_HANDLERS, ...DOCUMENT_TOOL_HANDLERS, ...ATTACHMENT_TOOL_HANDLERS, ...CLIENT_TOOL_HANDLERS, ...PRICE_TOOL_HANDLERS };

const MAX_RESULT_BYTES = 64000;
/**
 * Guarded tools whose effect the activity log cannot undo (the server keeps commercial reports; company templates and the
 * directory deletion are outside the proposal). Bypass mode never skips the confirmation for them.
 */
export const BYPASS_EXEMPT_TOOLS: ReadonlySet<string> = new Set(['add_commercial_report', 'save_document_text_to_company_template', 'delete_client']);
/**
 * Herramientas cuyo propósito ES la confirmación del usuario: tampoco el modo sin confirmación las aplica solas.
 * `suggest_equipment_alternative`: el equipo pedido no está en el catálogo y aceptar otro en su lugar lo decide el usuario.
 * `publish_proposal_link`: publicar hace pública la propuesta para quien tenga el enlace y no se deshace.
 * `revoke_proposal_link`: el enlace deja de funcionar para el cliente y no se deshace.
 * `apply_scan_draft`: lo leído de un documento adjunto (datos no confiables) solo entra al catálogo compartido si el usuario lo revisa.
 * `attach_file_to_proposal`: un archivo del chat (p. ej. factura del cliente) entra al PDF entregable y se sincroniza; en la app se confirma siempre, salvo que el usuario encienda «Anexar archivos sin pedir confirmación» (`permissionProfile.ts`), que solo lee el asistente de la app.
 */
export const ALWAYS_CONFIRM_TOOLS: ReadonlySet<string> = new Set(['suggest_equipment_alternative', 'publish_proposal_link', 'revoke_proposal_link', 'apply_scan_draft', 'attach_file_to_proposal']);
/**
 * Solo desde el asistente de la app: mandar una propuesta a la papelera siempre lo confirma una persona, también en modo sin
 * confirmación (decisión del dueño, diciembre de 2026). Los agentes externos siguen con su política (contrato congelado).
 */
export const APP_ASSISTANT_ALWAYS_CONFIRM_TOOLS: ReadonlySet<string> = new Set(['move_proposal_to_trash']);
const alwaysConfirms = (tool: string, source: AgentSource) => ALWAYS_CONFIRM_TOOLS.has(tool) || (source === 'app-assistant' && APP_ASSISTANT_ALWAYS_CONFIRM_TOOLS.has(tool));
const PROJECT_SECTIONS = ['client', 'specs', 'rates', 'financials', 'monthlyConsumption', 'consumptionEstimate', 'customization'] as const;
const store = () => useSimulationStore.getState();
/** Queued plans carry no card of their own: expose the pending changes so MCP Apps hosts (and the app) can render them. */
const pendingCard = (actionId: string, title: string, changes: AgentChange[]): AgentCard => ({
  type: 'pending-action', id: actionId, title, actionId, changes: changes.slice(0, 20).map((c) => ({ label: c.label, after: c.value })),
});
const pick = (source: object, keys: readonly string[]) =>
  Object.fromEntries(keys.map((k) => [k, structuredClone((source as Record<string, unknown>)[k])]));

export function listAgentTools(source: AgentSource): AgentToolDefinition[] {
  const policy = store().agentPolicy[agentPolicyKey(source)];
  return AGENT_TOOL_DEFINITIONS.filter((d) => d.surfaces.includes(source) && policy[d.kind] !== 'deny').map(describeAgentTool);
}

/** Appends the live editable-field whitelist so models see exactly which fields are accepted. */
export function describeAgentTool(definition: AgentToolDefinition): AgentToolDefinition {
  if (definition.name === 'propose_project_update')
    return { ...definition, description: `${definition.description} Campos: ${JSON.stringify({ ...editableAssistantFields, equipment: undefined })}` };
  if (definition.name === 'propose_equipment_update')
    return { ...definition, description: `${definition.description} Campos: ${editableAssistantFields.equipment.join(',')}` };
  return definition;
}

export function toAgentCard(card: AssistantCard): AgentCard {
  return card.kind === 'project'
    ? { type: 'proposal', id: card.id, title: card.title, detail: card.detail }
    : { type: 'equipment', id: card.id, title: card.title, detail: card.detail };
}

/** `edits[].valueJson` (string, model-friendly) → `edits[].value` (parsed) for the planners. */
function decodeArgs(args: Record<string, unknown>): Record<string, unknown> {
  if (!Array.isArray(args.edits)) return args;
  return {
    ...args,
    edits: args.edits.map((edit: { valueJson: string }) => {
      try {
        return { ...edit, value: JSON.parse(edit.valueJson) };
      } catch {
        throw new Error('valueJson no es JSON válido.');
      }
    }),
  };
}

export { touchesPricing };

const describeChanges = (action: AssistantAction): AgentChange[] =>
  action.edits.map((e) => ({ label: assistantFieldLabel(e.field), value: assistantValueLabel(e.value) }));

/** Applies a revalidated plan and records it with the sections needed to undo it. */
function applyPlan(action: AssistantAction, meta: { source: AgentSource; clientLabel?: string; tool: string; kind: 'draft' | 'guarded' }) {
  // Only the general assistant depends on its own on/off switch; other agent surfaces keep working without it.
  const requireAssistantEnabled = meta.source === 'app-assistant';
  const s = store();
  const fields = action.kind === 'equipment' ? [...new Set(action.edits.map((e) => e.field))] : [...PROJECT_SECTIONS];
  const target = action.kind === 'equipment' ? s.equipmentCatalog.find((e) => e.id === action.targetId) : s.projects.find((p) => p.id === action.targetId);
  if (!target) throw new Error('Destino no disponible.');
  const before = pick(target, fields);
  // F5a: lo que aplica el asistente de la app queda con su origen (deshacer) y se destaca en el dock; un agente externo, como siempre.
  applyAssistantAction(action, { requireAssistantEnabled, editSource: requireAssistantEnabled ? 'assistant' : undefined });
  const after = action.kind === 'equipment'
    ? store().equipmentCatalog.find((e) => e.id === action.targetId)
    : store().projects.find((p) => p.id === action.targetId);
  return store().recordAgentActivity({
    source: meta.source, clientLabel: meta.clientLabel, tool: meta.tool, kind: meta.kind,
    targetType: action.kind, targetId: action.targetId, title: action.title, changes: describeChanges(action),
    // `fields` survives JSON persistence even when a field was absent (undefined) before the change.
    undo: after ? { before, fields, afterFingerprint: fingerprint(pick(after, fields)) } : undefined,
  });
}

/** Undo is a new write: revalidate today's permissions and target state, never the ones from when the agent acted. */
function canWriteNow(): boolean {
  const s = store();
  const user = s.syncSettings.currentUser;
  return user ? !!s.syncSettings.authToken && isWriterRole(user.role) : s.workspaceScope === 'local';
}

/** La puerta tiene parada la app (contraseña temporal, cuenta suspendida): ninguna herramienta lee ni escribe. */
function heldOutcome(): Extract<AgentToolOutcome, { status: 'error' }> | null {
  const hold = accessHold(store());
  return hold && { status: 'error', ...hold };
}

type PlanMeta = { source: AgentSource; clientLabel?: string; tool: string; kind: 'draft' | 'guarded' };
const isNativePlan = (plan: unknown): plan is NativePlan => !!plan && typeof (plan as NativePlan).execute === 'function';

function runNativePlan(plan: NativePlan, meta: PlanMeta) {
  const execution = plan.execute();
  const activityId = store().recordAgentActivity({
    ...meta, targetType: plan.targetType, targetId: execution.targetId, title: plan.title, changes: execution.changes ?? plan.changes, undo: execution.undo,
    ...(execution.subject ? { subject: execution.subject } : {}),
    ...(execution.activity?.turnId ? { turnId: execution.activity.turnId } : {}),
    ...(execution.activity?.editKey ? { editKey: execution.activity.editKey } : {}),
  });
  return { activityId, execution };
}

function undoEntry(entry: AgentActivityEntry) {
  const s = store();
  const held = heldOutcome();
  if (held) return { success: false, error: held.message };
  if (!canWriteNow()) return { success: false, error: readOnlyMessage(store().syncSettings) };
  if (entry.undo?.op === 'trash' || entry.undo?.op === 'restore') {
    const project = s.projects.find((p) => p.id === entry.targetId);
    if (!project) return { success: false, error: 'La propuesta ya no existe.' };
    if (entry.undo.op === 'trash') s.moveToTrash(project.id);
    else s.restoreProject(project.id);
    return { success: true };
  }
  if (entry.undo?.op === 'catalog') return undoCatalogBatch(entry);
  const fields = entry.undo!.fields || Object.keys(entry.undo!.before);
  const restored = Object.fromEntries(fields.map((f) => [f, structuredClone(entry.undo!.before[f])]));
  if (entry.targetType === 'equipment') {
    const current = s.equipmentCatalog.find((e) => e.id === entry.targetId);
    if (!current) return { success: false, error: 'El equipo ya no existe.' };
    if (s.equipmentConflicts[entry.targetId]) return { success: false, error: 'Resuelve primero el conflicto del equipo.' };
    if (!matchesFingerprint(entry.undo!.afterFingerprint, pick(current, fields)))
      return { success: false, error: 'El equipo cambió después; revísalo en el catálogo.' };
    // Restoring offers is not a new price seen: nothing is recorded, and the agent's own records are voided.
    s.updateEquipmentItem(entry.targetId, restored, { recordPrices: false });
    const after = store().equipmentCatalog.find((e) => e.id === entry.targetId);
    if (!after || fingerprint(pick(after, fields)) !== fingerprint(restored)) return { success: false, error: 'El catálogo rechazó el cambio.' };
    for (const id of entry.undo!.priceObservationIds ?? []) store().voidPriceObservation(id);
    return { success: true };
  }
  const current = s.projects.find((p) => p.id === entry.targetId);
  if (!current) return { success: false, error: 'La propuesta ya no existe.' };
  // A client link may only be restored while that client still exists (the API rejects links to deleted clients).
  const previousClientId = fields.includes('clientId') ? restored.clientId : undefined;
  if (typeof previousClientId === 'string' && !s.clients.some((c) => c.id === previousClientId))
    return { success: false, error: 'El cliente enlazado antes ya no existe en el directorio.' };
  if (current.isDeleted || current.syncStatus === 'conflict') return { success: false, error: 'La propuesta no admite cambios (papelera o conflicto).' };
  if (!matchesFingerprint(entry.undo!.afterFingerprint, pick(current, fields)))
    return { success: false, error: 'La propuesta cambió después; usa el historial de versiones para revertir.' };
  if (!s.updateProjectById(entry.targetId, () => restored, { restore: true })) return { success: false, error: 'La propuesta no admite cambios.' };
  const after = store().projects.find((p) => p.id === entry.targetId);
  if (!after || fingerprint(pick(after, fields)) !== fingerprint(restored))
    return { success: false, error: 'No se pudo restaurar el estado anterior; usa el historial de versiones.' };
  return { success: true };
}

installAgentRuntime({
  apply(pending: PendingAgentAction) {
    try {
      // Sin resolverla: la acción sigue esperando y se puede confirmar al volver.
      const held = heldOutcome();
      if (held) return { success: false, held: true, error: held.message };
      // Confirming is a new write: today's policy and account role win over those from when the action was queued.
      if (store().agentPolicy[agentPolicyKey(pending.source)][pending.kind === 'guarded' ? 'guarded' : 'draft'] === 'deny')
        return { success: false, error: 'Los permisos de agentes de este dispositivo ya no permiten esta acción.' };
      // Con «Anexar archivos sin pedir confirmación», el anexo se decide como un borrador: «Borradores: Bloquear» también lo frena al confirmar.
      const policy = store().agentPolicy;
      if (pending.tool === 'attach_file_to_proposal' && pending.source === 'app-assistant' && policy.appAssistantAttachWithoutConfirm && policy.internal.draft === 'deny')
        return { success: false, error: 'Los permisos de agentes de este dispositivo ya no permiten esta acción.' };
      if (!canWriteNow()) return { success: false, error: readOnlyMessage(store().syncSettings) };
      if (isNativePlan(pending.plan)) {
        const meta = { source: pending.source, clientLabel: pending.clientLabel, tool: pending.tool, kind: pending.kind === 'guarded' ? 'guarded' : 'draft' } as const;
        const { activityId, execution } = runNativePlan(pending.plan, meta);
        return { success: true, activityId, ...(execution.settled ? { settled: execution.settled } : {}) };
      }
      const activityId = applyPlan(pending.plan as AssistantAction, { source: pending.source, clientLabel: pending.clientLabel, tool: pending.tool, kind: pending.kind === 'guarded' ? 'guarded' : 'draft' });
      return { success: true, activityId };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'No se pudo aplicar.' };
    }
  },
  undo: undoEntry,
});

async function actionStatus(args: Record<string, unknown>, ctx: AgentToolContext): Promise<AgentToolOutcome> {
  const deadline = Date.now() + Math.min(20, Number(args.waitSeconds) || 0) * 1000;
  for (;;) {
    const held = heldOutcome();
    if (held) return held;
    const action = store().pendingAgentActions.find((a) => a.id === args.actionId);
    if (!action) return { status: 'error', code: 'not_found', message: 'Acción desconocida o ya descartada.' };
    const expired = action.status === 'pending' && Date.parse(action.expiresAt) < Date.now();
    if (action.status !== 'pending' || expired || Date.now() >= deadline || ctx.signal?.aborted)
      return { status: 'ok', data: { actionId: action.id, status: expired ? 'expired' : action.status, error: action.error, activityId: action.activityId } };
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

export async function executeAgentTool(call: AgentToolCall, ctx: AgentToolContext): Promise<AgentToolOutcome> {
  const held = heldOutcome();
  if (held) return held;
  const definition = findAgentTool(call.name);
  // `proposal-assistant` (el modal retirado en F6) solo queda como origen de actividad guardada: ya nada ejecuta con esa fuente.
  if (!definition || ctx.source === 'proposal-assistant' || !definition.surfaces.includes(ctx.source))
    return { status: 'error', code: 'unknown_tool', message: 'Herramienta no permitida.' };
  const policy = store().agentPolicy[agentPolicyKey(ctx.source)];
  if (policy[definition.kind] === 'deny')
    return { status: 'error', code: 'denied', message: 'Los permisos de agentes de este dispositivo no permiten esta acción.' };
  const args = call.args && typeof call.args === 'object' && !Array.isArray(call.args) ? call.args : {};
  const errors = validateJsonSchema(definition.inputSchema, args);
  if (errors.length) return { status: 'error', code: 'invalid_arguments', message: errors.slice(0, 5).join(' ') };
  if (ctx.signal?.aborted) return { status: 'error', code: 'cancelled', message: 'Solicitud cancelada.' };
  if (definition.name === 'get_agent_action_status') return actionStatus(args, ctx);
  const native = NATIVE_HANDLERS[definition.name];
  if (native) return executeNative(native, definition, args, ctx);
  let result: AssistantToolResult;
  try {
    result = executeAssistantTool({ name: call.name, args: decodeArgs(args) }, ctx.owner, { requireAssistantEnabled: ctx.source === 'app-assistant' });
  } catch (error) {
    return { status: 'error', code: 'tool_failed', message: error instanceof Error ? error.message : 'Herramienta no disponible.' };
  }
  if (JSON.stringify(result.data ?? null).length > MAX_RESULT_BYTES)
    return { status: 'error', code: 'result_too_large', message: 'Resultado demasiado grande. Consulta un equipo o una propuesta específica.' };
  const cards = result.cards?.map(toAgentCard);
  const action = result.action;
  if (!action) return { status: 'ok', data: result.data, cards };
  // Prices are sensitive whatever tool carries them: a plan that touches any pricing field is guarded as a whole.
  const kind = definition.kind === 'guarded' || touchesPricing(action) ? 'guarded' : 'draft';
  if (kind === 'guarded' && policy.guarded === 'deny')
    return { status: 'error', code: 'denied', message: 'Los permisos de agentes de este dispositivo no permiten cambiar precios.' };
  const meta = { source: ctx.source, clientLabel: ctx.clientLabel, tool: definition.name, kind } as const;
  // Bypass (guarded = allow) only skips the human click: validations, permissions and the undoable activity entry stay.
  if ((kind === 'draft' && policy.draft === 'allow') || (kind === 'guarded' && policy.guarded === 'allow')) {
    try {
      const activityId = applyPlan(action, meta);
      return { status: 'applied', data: { status: 'applied', edits: action.edits }, activityId, cards };
    } catch (error) {
      return { status: 'error', code: 'apply_failed', message: error instanceof Error ? error.message : 'No se pudo aplicar.' };
    }
  }
  const changes = describeChanges(action);
  store().queueAgentAction({ id: action.id, ...meta, title: action.title, changes, plan: action });
  return { status: 'pending_confirmation', actionId: action.id, summary: action.title, cards: [...(cards ?? []), pendingCard(action.id, action.title, changes)] };
}

/**
 * Ejecuta una herramienta nativa con las MISMAS reglas de permisos que las compartidas (política por fuente, rol actual,
 * confirmación, bypass y sus excepciones). La usan las herramientas propias del asistente de la app (F3a,
 * `appAssistant/toolset.ts`), que no están en `shared/agentTools/definitions.ts`. `scope: 'proposal'` (F3b) dice que el plan
 * solo cambia una propuesta y tiene deshacer: con el perfil «edición en vivo» el asistente de la app lo aplica al momento
 * (`permissionProfile.ts`); sin él, `shared`, la decisión de siempre.
 */
export const runNativeTool = (handler: NativeHandler, definition: AgentToolDefinition, args: Record<string, unknown>, ctx: AgentToolContext, options: { scope?: AgentToolScope } = {}) =>
  executeNative(handler, definition, args, ctx, options.scope ?? 'shared');

async function executeNative(handler: NativeHandler, definition: AgentToolDefinition, args: Record<string, unknown>, ctx: AgentToolContext, scope: AgentToolScope = 'shared'): Promise<AgentToolOutcome> {
  const heldBefore = heldOutcome();
  if (heldBefore) return heldBefore;
  if (ctx.owner !== assistantOwner()) return { status: 'error', code: 'stale_owner', message: 'El espacio o la sesión cambió.' };
  let result;
  try {
    result = await handler(args, ctx);
  } catch (error) {
    return { status: 'error', code: 'tool_failed', message: error instanceof Error ? error.message : 'Herramienta no disponible.' };
  }
  // Preparation may have awaited (e.g. counting PDF pages): the request could be cancelled or the session changed meanwhile.
  const heldAfter = heldOutcome();
  if (heldAfter) return heldAfter;
  if (ctx.signal?.aborted) return { status: 'error', code: 'cancelled', message: 'Solicitud cancelada.' };
  if (ctx.owner !== assistantOwner()) return { status: 'error', code: 'stale_owner', message: 'El espacio o la sesión cambió.' };
  if (JSON.stringify(result.data ?? null).length > MAX_RESULT_BYTES)
    return { status: 'error', code: 'result_too_large', message: 'Resultado demasiado grande. Usa filtros más concretos.' };
  if (!result.plan) return { status: 'ok', data: result.data, cards: result.cards };
  const kind = definition.kind === 'guarded' ? 'guarded' : 'draft';
  // The policy or the account role may have changed while the handler awaited: decide with today's permissions,
  // never with the ones captured before the await.
  // Una sola decisión (permissionProfile.ts): política por fuente, perfil «edición en vivo», bypass y sus excepciones.
  const decision = decideAgentToolPermission(store().agentPolicy, { source: ctx.source, kind, scope, undoable: !BYPASS_EXEMPT_TOOLS.has(definition.name) && !alwaysConfirms(definition.name, ctx.source), chatAttachment: definition.name === 'attach_file_to_proposal' });
  if (decision === 'deny')
    return { status: 'error', code: 'denied', message: 'Los permisos de agentes de este dispositivo no permiten esta acción.' };
  if (!canWriteNow()) return { status: 'error', code: 'tool_failed', message: readOnlyMessage(store().syncSettings) };
  const meta = { source: ctx.source, clientLabel: ctx.clientLabel, tool: definition.name, kind } as const;
  if (decision === 'apply') {
    try {
      const { activityId, execution } = runNativePlan(result.plan, meta);
      return { status: 'applied', data: { status: 'applied', ...(execution.data as object) }, activityId, cards: execution.cards ?? result.cards };
    } catch (error) {
      return { status: 'error', code: 'apply_failed', message: error instanceof Error ? error.message : 'No se pudo aplicar.' };
    }
  }
  const actionId = globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const { replacesPending } = result.plan;
  if (replacesPending)
    for (const old of store().pendingAgentActions)
      if (old.tool === definition.name && old.source === ctx.source && (old.plan as NativePlan).replacesPending === replacesPending) store().rejectAgentAction(old.id);
  store().queueAgentAction({ id: actionId, ...meta, title: result.plan.title, changes: result.plan.changes, plan: result.plan });
  return { status: 'pending_confirmation', actionId, summary: result.plan.title, cards: [...(result.cards ?? []), pendingCard(actionId, result.plan.title, result.plan.changes)] };
}
