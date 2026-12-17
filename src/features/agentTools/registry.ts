// Runtime for the shared agent tools: one entry point for both in-app assistants and the local MCP bridge.
import { AGENT_TOOL_DEFINITIONS, findAgentTool } from '../../../shared/agentTools/definitions';
import { accessHold } from '../session/accessGate';
import { validateJsonSchema } from '../../../shared/agentTools/jsonSchema';
import type { AgentSource, AgentToolCall, AgentToolDefinition, AgentToolOutcome } from '../../../shared/agentTools/types';
import type { AgentCard } from '../../../shared/agentCards';
import { agentPolicyKey, installAgentRuntime, type AgentActivityEntry, type AgentChange, type PendingAgentAction } from '../../store/slices/agentSlice';
import { editableAssistantFields } from '../assistant/validation';
import { applyAssistantAction, assistantOwner, executeAssistantTool, findScopedAssistantProject } from '../assistant/tools';
import { agentToolAllowed } from '../../../shared/agentTools/toolPermissions';
import type { PermissionModule, ProposalAction } from '../../../shared/permissions';
import { agentSubject, agentToolDecision, permissionErrorCode, proposalDecision, writeRefusal } from './toolAccess';
import { assistantToolDecision } from './appAssistant/toolPermissions';
import { canWriteWorkspace, fingerprint, matchesFingerprint, pickFields, PROJECT_SECTIONS, store, workspaceReadOnlyMessage, type AgentToolContext, type NativeHandler, type NativePlan, type NativeResult } from './nativeTools';
import { PROPOSAL_TOOL_HANDLERS } from './proposalTools';
import { CATALOG_TOOL_HANDLERS } from './catalogTools';
import { DOCUMENT_TOOL_HANDLERS } from './documentTools';
import { ATTACHMENT_TOOL_HANDLERS } from './attachmentTools';
import { CLIENT_TOOL_HANDLERS } from './clientTools';
import { touchesPricing } from '../assistant/pricingFields';
import { assistantFieldLabel, assistantValueLabel } from '../assistant/labels';
import type { AssistantAction, AssistantCard, AssistantToolResult } from '../assistant/types';
import { decideAgentToolPermission, type AgentToolScope } from './permissionProfile';
import { undoCatalogBatch } from './catalogBatchUndo';

export type { AgentToolContext } from './nativeTools';
const NATIVE_HANDLERS: Record<string, NativeHandler> = { ...PROPOSAL_TOOL_HANDLERS, ...CATALOG_TOOL_HANDLERS, ...DOCUMENT_TOOL_HANDLERS, ...ATTACHMENT_TOOL_HANDLERS, ...CLIENT_TOOL_HANDLERS };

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
/** Queued plans carry no card of their own: expose the pending changes so MCP Apps hosts (and the app) can render them. */
const pendingCard = (actionId: string, title: string, changes: AgentChange[]): AgentCard => ({
  type: 'pending-action', id: actionId, title, actionId, changes: changes.slice(0, 20).map((c) => ({ label: c.label, after: c.value })),
});
const fail = (code: string, message: string): Extract<AgentToolOutcome, { status: 'error' }> => ({ status: 'error', code, message });
const DENIED_BY_DEVICE = 'Los permisos de agentes de este dispositivo no permiten esta acción.';
const errorText = (error: unknown, fallback: string) => (error instanceof Error ? error.message : fallback);
/** Un error lanzado por una herramienta: con su código si es de permisos (`AgentPermissionError`), si no `fallbackCode`. */
const failWith = (error: unknown, fallbackCode: string, fallback: string) => fail(permissionErrorCode(error) ?? fallbackCode, errorText(error, fallback));

/**
 * Herramientas que se anuncian a una superficie: las de su lista que la política del dispositivo no niega y que la cuenta
 * puede usar (`agentToolAllowed`, ADR 0016). Las declaraciones congeladas no cambian: solo se filtra cuáles se anuncian.
 */
export function listAgentTools(source: AgentSource): AgentToolDefinition[] {
  const policy = store().agentPolicy[agentPolicyKey(source)];
  const subject = agentSubject();
  return AGENT_TOOL_DEFINITIONS.filter((d) => d.surfaces.includes(source) && policy[d.kind] !== 'deny' && agentToolAllowed(subject, d.name)).map(describeAgentTool);
}

/** ¿Puede la cuenta usar ahora la herramienta con estos argumentos (módulo y, sobre la propuesta indicada, papelera y bloqueo)? */
export const toolAccess = (name: string, args: Record<string, unknown> = {}) => agentToolDecision(name, args, findScopedAssistantProject);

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
      try { return { ...edit, value: JSON.parse(edit.valueJson) }; } catch { throw new Error('valueJson no es JSON válido.'); }
    }),
  };
}

export { touchesPricing };

const describeChanges = (action: AssistantAction): AgentChange[] =>
  action.edits.map((e) => ({ label: assistantFieldLabel(e.field), value: assistantValueLabel(e.value) }));

/** Applies a revalidated plan and records it with the sections needed to undo it. */
function applyPlan(action: AssistantAction, meta: PlanMeta) {
  // Only the general assistant depends on its own on/off switch; other agent surfaces keep working without it.
  const requireAssistantEnabled = meta.source === 'app-assistant';
  const fields = action.kind === 'equipment' ? [...new Set(action.edits.map((e) => e.field))] : [...PROJECT_SECTIONS];
  const find = () => (action.kind === 'equipment' ? store().equipmentCatalog : store().projects).find((t: { id: string }) => t.id === action.targetId);
  const target = find();
  if (!target) throw new Error('Destino no disponible.');
  const before = pickFields(target, fields);
  // F5a: lo que aplica el asistente de la app queda con su origen (deshacer) y se destaca en el dock; un agente externo, como siempre.
  applyAssistantAction(action, { requireAssistantEnabled, editSource: requireAssistantEnabled ? 'assistant' : undefined });
  const after = find();
  return store().recordAgentActivity({
    ...meta, targetType: action.kind, targetId: action.targetId, title: action.title, changes: describeChanges(action),
    // `fields` survives JSON persistence even when a field was absent (undefined) before the change.
    undo: after ? { before, fields, afterFingerprint: fingerprint(pickFields(after, fields)) } : undefined,
  });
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

const UNDO_MODULE: Record<AgentActivityEntry['targetType'], PermissionModule> = { project: 'proposals', equipment: 'catalog', client: 'clients' };
/** Acción que es deshacer este cambio de una propuesta: sacar de la papelera, mandarla (deshacer una creación), lo comercial, el enlace o el contenido. */
function undoIntent(entry: AgentActivityEntry): ProposalAction {
  if (entry.undo?.op === 'trash') return 'trash';
  if (entry.undo?.op === 'restore') return 'untrash';
  const fields = entry.undo?.fields ?? Object.keys(entry.undo?.before ?? {});
  if (fields.length && fields.every((f) => f === 'commercial')) return 'commercial';
  if (fields.length && fields.every((f) => f === 'clientId')) return 'linkClient';
  return 'edit';
}

/** Undo is a new write: revalidate today's permissions and target state, never the ones from when the agent acted. */
function undoEntry(entry: AgentActivityEntry) {
  const s = store();
  const refuse = (error: string) => ({ success: false, error });
  const held = heldOutcome();
  if (held) return refuse(held.message);
  const writable = writeRefusal(UNDO_MODULE[entry.targetType]);
  if (writable) return refuse(writable.message);
  if (entry.targetType === 'project') {
    const target = s.projects.find((p) => p.id === entry.targetId);
    const decision = target && proposalDecision(target, undoIntent(entry));
    if (decision && !decision.ok) return refuse(decision.message);
  }
  if (entry.undo?.op === 'trash' || entry.undo?.op === 'restore') {
    const project = s.projects.find((p) => p.id === entry.targetId);
    if (!project) return refuse('La propuesta ya no existe.');
    if (entry.undo.op === 'trash') s.moveToTrash(project.id); else s.restoreProject(project.id);
    return { success: true };
  }
  if (entry.undo?.op === 'catalog') return undoCatalogBatch(entry);
  const fields = entry.undo!.fields || Object.keys(entry.undo!.before);
  const restored = Object.fromEntries(fields.map((f) => [f, structuredClone(entry.undo!.before[f])]));
  if (entry.targetType === 'equipment') {
    const current = s.equipmentCatalog.find((e) => e.id === entry.targetId);
    if (!current) return refuse('El equipo ya no existe.');
    if (s.equipmentConflicts[entry.targetId]) return refuse('Resuelve primero el conflicto del equipo.');
    if (!matchesFingerprint(entry.undo!.afterFingerprint, pickFields(current, fields)))
      return refuse('El equipo cambió después; revísalo en el catálogo.');
    // Restoring offers is not a new price seen: nothing is recorded, and the agent's own records are voided.
    s.updateEquipmentItem(entry.targetId, restored, { recordPrices: false });
    const after = store().equipmentCatalog.find((e) => e.id === entry.targetId);
    if (!after || fingerprint(pickFields(after, fields)) !== fingerprint(restored)) return refuse('El catálogo rechazó el cambio.');
    for (const id of entry.undo!.priceObservationIds ?? []) store().voidPriceObservation(id);
    return { success: true };
  }
  const current = s.projects.find((p) => p.id === entry.targetId);
  if (!current) return refuse('La propuesta ya no existe.');
  // A client link may only be restored while that client still exists (the API rejects links to deleted clients).
  const previousClientId = fields.includes('clientId') ? restored.clientId : undefined;
  if (typeof previousClientId === 'string' && !s.clients.some((c) => c.id === previousClientId))
    return refuse('El cliente enlazado antes ya no existe en el directorio.');
  if (current.isDeleted || current.syncStatus === 'conflict') return refuse('La propuesta no admite cambios (papelera o conflicto).');
  if (!matchesFingerprint(entry.undo!.afterFingerprint, pickFields(current, fields)))
    return refuse('La propuesta cambió después; usa el historial de versiones para revertir.');
  if (!s.updateProjectById(entry.targetId, () => restored, { restore: true })) return refuse('La propuesta no admite cambios.');
  const after = store().projects.find((p) => p.id === entry.targetId);
  if (!after || fingerprint(pickFields(after, fields)) !== fingerprint(restored))
    return refuse('No se pudo restaurar el estado anterior; usa el historial de versiones.');
  return { success: true };
}

installAgentRuntime({
  apply(pending: PendingAgentAction) {
    try {
      // Sin resolverla: la acción sigue esperando y se puede confirmar al volver.
      const held = heldOutcome();
      if (held) return { success: false, held: true, error: held.message };
      // Confirming is a new write: today's policy and account role win over those from when the action was queued.
      const policy = store().agentPolicy;
      const kind = pending.kind === 'guarded' ? 'guarded' : 'draft';
      // Con «Anexar archivos sin pedir confirmación», el anexo se decide como un borrador: «Borradores: Bloquear» también lo frena al confirmar.
      const blockedAttachment = pending.tool === 'attach_file_to_proposal' && pending.source === 'app-assistant' && policy.appAssistantAttachWithoutConfirm && policy.internal.draft === 'deny';
      if (policy[agentPolicyKey(pending.source)][kind] === 'deny' || blockedAttachment)
        return { success: false, error: 'Los permisos de agentes de este dispositivo ya no permiten esta acción.' };
      if (!canWriteWorkspace()) return { success: false, error: workspaceReadOnlyMessage() };
      // Los permisos de la cuenta de ahora (ADR 0016): el plan revalida además su propuesta al ejecutarse.
      const access = assistantToolDecision(agentSubject(), pending.tool);
      if (!access.ok) return { success: false, error: access.message };
      const meta: PlanMeta = { source: pending.source, clientLabel: pending.clientLabel, tool: pending.tool, kind };
      if (!isNativePlan(pending.plan)) return { success: true, activityId: applyPlan(pending.plan as AssistantAction, meta) };
      const { activityId, execution } = runNativePlan(pending.plan, meta);
      return { success: true, activityId, ...(execution.settled ? { settled: execution.settled } : {}) };
    } catch (error) {
      return { success: false, error: errorText(error, 'No se pudo aplicar.') };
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
    if (!action) return fail('not_found', 'Acción desconocida o ya descartada.');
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
    return fail('unknown_tool', 'Herramienta no permitida.');
  const args = call.args && typeof call.args === 'object' && !Array.isArray(call.args) ? call.args : {};
  // Lo que la cuenta no puede usar no se anuncia (listAgentTools) y tampoco se ejecuta si se pide igual.
  const access = toolAccess(definition.name, args);
  if (!access.ok) return fail(access.code, access.message);
  const policy = store().agentPolicy[agentPolicyKey(ctx.source)];
  if (policy[definition.kind] === 'deny')
    return fail('denied', DENIED_BY_DEVICE);
  const errors = validateJsonSchema(definition.inputSchema, args);
  if (errors.length) return fail('invalid_arguments', errors.slice(0, 5).join(' '));
  if (ctx.signal?.aborted) return fail('cancelled', 'Solicitud cancelada.');
  if (definition.name === 'get_agent_action_status') return actionStatus(args, ctx);
  const native = NATIVE_HANDLERS[definition.name];
  if (native) return runNativeTool(native, definition, args, ctx);
  let result: AssistantToolResult;
  try {
    result = executeAssistantTool({ name: call.name, args: decodeArgs(args) }, ctx.owner, { requireAssistantEnabled: ctx.source === 'app-assistant' });
  } catch (error) {
    return failWith(error, 'tool_failed', 'Herramienta no disponible.');
  }
  if (JSON.stringify(result.data ?? null).length > MAX_RESULT_BYTES)
    return fail('result_too_large', 'Resultado demasiado grande. Consulta un equipo o una propuesta específica.');
  const cards = result.cards?.map(toAgentCard);
  const action = result.action;
  if (!action) return { status: 'ok', data: result.data, cards };
  // Prices are sensitive whatever tool carries them: a plan that touches any pricing field is guarded as a whole.
  const kind = definition.kind === 'guarded' || touchesPricing(action) ? 'guarded' : 'draft';
  if (kind === 'guarded' && policy.guarded === 'deny')
    return fail('denied', 'Los permisos de agentes de este dispositivo no permiten cambiar precios.');
  const meta = { source: ctx.source, clientLabel: ctx.clientLabel, tool: definition.name, kind } as const;
  // Bypass (guarded = allow) only skips the human click: validations, permissions and the undoable activity entry stay.
  if ((kind === 'draft' && policy.draft === 'allow') || (kind === 'guarded' && policy.guarded === 'allow')) {
    try {
      const activityId = applyPlan(action, meta);
      return { status: 'applied', data: { status: 'applied', edits: action.edits }, activityId, cards };
    } catch (error) {
      return failWith(error, 'apply_failed', 'No se pudo aplicar.');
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
export async function runNativeTool(handler: NativeHandler, definition: AgentToolDefinition, args: Record<string, unknown>, ctx: AgentToolContext, { scope = 'shared' }: { scope?: AgentToolScope } = {}): Promise<AgentToolOutcome> {
  const unavailable = () => heldOutcome()
    ?? (ctx.signal?.aborted ? fail('cancelled', 'Solicitud cancelada.') : ctx.owner !== assistantOwner() ? fail('stale_owner', 'El espacio o la sesión cambió.') : null);
  const blocked = unavailable();
  if (blocked) return blocked;
  let result: NativeResult;
  try {
    result = await handler(args, ctx);
  } catch (error) {
    return failWith(error, 'tool_failed', 'Herramienta no disponible.');
  }
  // Preparation may have awaited (e.g. counting PDF pages): the request could be cancelled or the session changed meanwhile.
  const interrupted = unavailable();
  if (interrupted) return interrupted;
  // Los permisos de la cuenta también pudieron cambiar durante la espera: módulo, papelera y bloqueo, con los de ahora.
  const access = toolAccess(definition.name, args);
  if (!access.ok) return fail(access.code, access.message);
  if (JSON.stringify(result.data ?? null).length > MAX_RESULT_BYTES)
    return fail('result_too_large', 'Resultado demasiado grande. Usa filtros más concretos.');
  if (!result.plan) return { status: 'ok', data: result.data, cards: result.cards };
  const kind = definition.kind === 'guarded' ? 'guarded' : 'draft';
  // The policy or the account role may have changed while the handler awaited: decide with today's permissions,
  // never with the ones captured before the await.
  // Una sola decisión (permissionProfile.ts): política por fuente, perfil «edición en vivo», bypass y sus excepciones.
  const decision = decideAgentToolPermission(store().agentPolicy, { source: ctx.source, kind, scope, undoable: !BYPASS_EXEMPT_TOOLS.has(definition.name) && !alwaysConfirms(definition.name, ctx.source), chatAttachment: definition.name === 'attach_file_to_proposal' });
  if (decision === 'deny') return fail('denied', DENIED_BY_DEVICE);
  if (!canWriteWorkspace()) return fail('tool_failed', workspaceReadOnlyMessage());
  const meta = { source: ctx.source, clientLabel: ctx.clientLabel, tool: definition.name, kind } as const;
  if (decision === 'apply') {
    try {
      const { activityId, execution } = runNativePlan(result.plan, meta);
      return { status: 'applied', data: { status: 'applied', ...(execution.data as object) }, activityId, cards: execution.cards ?? result.cards };
    } catch (error) {
      return failWith(error, 'apply_failed', 'No se pudo aplicar.');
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
