/**
 * Requisito de permisos de cada herramienta del asistente de la app (ADR 0016, fase P6). Puro: sin store.
 *
 * Las compartidas llevan el suyo en `shared/agentTools/toolPermissions.ts`; las propias del cliente que no están allí, en
 * `APP_ASSISTANT_TOOL_PERMISSIONS`, con la misma forma y las mismas reglas (lectura pide Ver; lo demás, Editar). Una propia
 * con el nombre de una compartida (`create_proposal`, `open_proposal`, `attach_file_to_proposal`, `get_tariffs`) usa la
 * entrada compartida. `testDomainAssistantTools` exige que todo el conjunto tenga requisito y que los mapas no se solapen.
 */
import { agentToolPermission, type AgentToolPermission } from '../../../../shared/agentTools/toolPermissions';
import {
  authorizeProposal, can, LEVEL_LABELS, MODULE_LABELS, PERMISSION_ERROR_CODES, type PermissionDecision, type PermissionModule,
  type PermissionSubject, type ProposalAction,
} from '../../../../shared/permissions';

const view = (module: PermissionModule | null, proposalIntent?: ProposalAction): AgentToolPermission =>
  proposalIntent ? { module, level: 'view', proposalIntent } : { module, level: 'view' };
const edit = (module: PermissionModule, proposalIntent?: ProposalAction): AgentToolPermission =>
  proposalIntent ? { module, level: 'edit', proposalIntent } : { module, level: 'edit' };

export const APP_ASSISTANT_TOOL_PERMISSIONS: Readonly<Record<string, AgentToolPermission>> = Object.freeze({
  get_proposal_state: view('proposals', 'view'),
  // Lee una factura del chat para crear o completar una propuesta.
  extract_invoice: view('proposals'),
  size_system: view('proposals', 'view'),
  // También es la vista previa (`previewOnly`) de una cuenta que solo consulta: se ofrece con Ver y escribir pide Editar
  // sobre la propuesta (`executionIntent`).
  edit_proposal: view('proposals', 'view'),
  suggest_equipment_alternative: edit('proposals', 'edit'),
  undo_change: edit('proposals', 'edit'),
  // La lista de vistas se recorta por módulo (`navigation.ts`); ir a Ajustes no pide ninguno.
  navigate_app_view: view(null),
  get_proposal_deliverables: view('proposals', 'export'),
  publish_proposal_link: edit('proposals', 'share'),
  revoke_proposal_link: edit('proposals', 'share'),
  // El archivo es del propio chat.
  read_chat_file: view(null),
  scan_document: view('catalog'),
  apply_scan_draft: edit('catalog'),
});

/** Requisito de una herramienta del asistente de la app o de los agentes externos; `undefined` si no tiene (no se ofrece). */
export function assistantToolPermission(name: string): AgentToolPermission | undefined {
  return agentToolPermission(name)
    ?? (Object.prototype.hasOwnProperty.call(APP_ASSISTANT_TOOL_PERMISSIONS, name) ? APP_ASSISTANT_TOOL_PERMISSIONS[name] : undefined);
}

/** La acción sobre la propuesta concreta que hará esta llamada: `edit_proposal` sin `previewOnly` escribe. */
export function executionIntent(name: string, args: Record<string, unknown>): ProposalAction | undefined {
  if (name === 'edit_proposal' && args.previewOnly !== true) return 'edit';
  return assistantToolPermission(name)?.proposalIntent;
}

/** Rechazo por nivel de módulo, con el código y la forma del mensaje de `authorizeProposal`. */
export function moduleRefusal(module: PermissionModule, level: 'view' | 'edit'): Extract<PermissionDecision, { ok: false }> {
  return { ok: false, code: PERMISSION_ERROR_CODES.moduleForbidden, message: `Tu cuenta no tiene acceso de «${LEVEL_LABELS[level]}» en ${MODULE_LABELS[module]}.` };
}

const OK: PermissionDecision = { ok: true };
const UNDECLARED: PermissionDecision = { ok: false, code: PERMISSION_ERROR_CODES.moduleForbidden, message: 'Herramienta sin permisos declarados.' };

/**
 * ¿Puede el sujeto usar la herramienta, sin mirar aún una propuesta concreta? Módulo y nivel de su requisito y, si actúa
 * sobre una propuesta, las reglas de módulo de esa acción. `null` (modo local) puede todo.
 */
export function assistantToolDecision(subject: PermissionSubject | null | undefined, name: string): PermissionDecision {
  const entry = assistantToolPermission(name);
  if (!entry) return UNDECLARED;
  if (entry.module && !can(subject, entry.module, entry.level)) return moduleRefusal(entry.module, entry.level);
  return entry.proposalIntent ? authorizeProposal(subject, entry.proposalIntent) : OK;
}

/** Igual que `agentToolAllowed` (shared) para todo el conjunto del asistente de la app. */
export const assistantToolAllowed = (subject: PermissionSubject | null | undefined, name: string): boolean => assistantToolDecision(subject, name).ok;
