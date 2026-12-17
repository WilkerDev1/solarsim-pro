/**
 * Permisos por módulo de los agentes (asistente de la app y MCP local), ADR 0016, fase P6. Un solo sitio decide:
 *
 * - quién pregunta (`agentSubject`: la cuenta de la sesión, o `null` en el espacio local, que puede todo);
 * - si una herramienta se ofrece y se puede llamar (`agentToolDecision`, con el mapa compartido y el del cliente);
 * - si una acción cabe sobre una propuesta concreta (`proposalDecision`: módulo, papelera y bloqueo con `authorizeProposal`);
 * - si la sesión permite escribir en un módulo (`writeRefusal`).
 *
 * Un rechazo viaja como `AgentPermissionError` con el `code` estable (`module_forbidden`, `proposal_trashed`,
 * `proposal_locked`…) y el mensaje en español, que el registro devuelve tal cual. No importa `assistant/tools.ts` (que lo
 * importa a él): quien busca la propuesta pasa la búsqueda.
 */
import {
  authorizeProposal, can, PERMISSION_MODULES, subjectPermissions, type ModulePermissions, type PermissionDecision, type PermissionModule,
  type PermissionSubject, type ProposalAction,
} from '../../../shared/permissions';
import { useSimulationStore } from '../../store/useSimulationStore';
import { readOnlyMessage } from '../session/cloudAccess';
import { assistantToolDecision, assistantToolPermission, executionIntent, moduleRefusal } from './appAssistant/toolPermissions';

/** Rechazo de una escritura: de permisos (`code` de `PERMISSION_ERROR_CODES`) o de la sesión (sin `code`: caducada, fuera del espacio, solo consulta). */
export interface WriteRefusal { code?: string; message: string }
const OK: PermissionDecision = { ok: true };

/** Un permiso rechazado: `code` para el agente y la interfaz, `message` en español para mostrar tal cual. */
export class AgentPermissionError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = 'AgentPermissionError';
  }
}

/** Código de un error lanzado por una herramienta, si es de permisos. */
export const permissionErrorCode = (error: unknown): string | undefined => (error instanceof AgentPermissionError ? error.code : undefined);

/** La cuenta de la sesión, o `null` sin cuenta (espacio local: puede todo). Con la sesión caducada sigue siendo la cuenta. */
export function agentSubject(): PermissionSubject | null {
  return useSimulationStore.getState().syncSettings.currentUser ?? null;
}

/** Niveles de la cuenta para las instrucciones del asistente, o `null` en el espacio local (sin restricciones que contar). */
export function agentModulePermissions(): ModulePermissions | null {
  const subject = agentSubject();
  return subject ? subjectPermissions(subject) : null;
}

/** Propiedades de una propuesta que deciden una acción: papelera y bloqueo (`lock` lo trae la API desde P2/P7; opcional). */
export interface ProposalAccessState { isDeleted?: boolean; deletedAt?: string | null; lock?: unknown }

/**
 * Punto único: ¿puede la cuenta hacer `intent` sobre ESTA propuesta? Módulos, solo ADMIN, papelera y bloqueo, en ese orden
 * (`authorizeProposal`). La fase P7 completa aquí lo que falte del bloqueo; nadie más lo decide.
 */
export function proposalDecision(project: ProposalAccessState, intent: ProposalAction, subject: PermissionSubject | null = agentSubject()): PermissionDecision {
  return authorizeProposal(subject, intent, { isDeleted: !!(project.isDeleted || project.deletedAt), lock: project.lock });
}

/** Igual, lanzando `AgentPermissionError` si no cabe. */
export function assertProposalAction(project: ProposalAccessState, intent: ProposalAction): void {
  const decision = proposalDecision(project, intent);
  if (!decision.ok) throw new AgentPermissionError(decision.code, decision.message);
}

/** Herramientas cuya propuesta, si no se indica, es la abierta. */
const ACTIVE_PROPOSAL_DEFAULT = new Set(['get_proposal_deliverables', 'publish_proposal_link', 'revoke_proposal_link']);

/** Id de la propuesta sobre la que actúa una llamada: `proposalId`, o `id` si la herramienta actúa sobre una propuesta. */
export function targetProposalId(name: string, args: Record<string, unknown>): string | undefined {
  if (typeof args.proposalId === 'string') return args.proposalId;
  if (assistantToolPermission(name)?.proposalIntent && typeof args.id === 'string') return args.id;
  if (ACTIVE_PROPOSAL_DEFAULT.has(name)) return useSimulationStore.getState().activeProjectId || undefined;
  return undefined;
}

/**
 * ¿Se puede llamar ahora la herramienta con estos argumentos? Requisito de módulo y, si actúa sobre una propuesta que existe
 * en este espacio (también en la papelera), la acción sobre ella. `findProject` busca entre las del espacio, papelera incluida.
 */
export function agentToolDecision(
  name: string, args: Record<string, unknown> = {}, findProject?: (id: string) => ProposalAccessState | undefined,
): PermissionDecision {
  const subject = agentSubject();
  const tool = assistantToolDecision(subject, name);
  if (!tool.ok) return tool;
  const intent = executionIntent(name, args);
  if (!intent) return OK;
  const id = targetProposalId(name, args);
  const project = id ? findProject?.(id) : undefined;
  return project ? proposalDecision(project, intent, subject) : authorizeProposal(subject, intent);
}

/**
 * Motivo por el que no se puede escribir ahora en `module` (o, sin módulo, en ninguno), o `null` si se puede. Primero la
 * sesión (caducada o fuera del espacio: el motivo de `cloudAccess`); luego el nivel de la cuenta en el módulo.
 */
export function writeRefusal(module?: PermissionModule): WriteRefusal | null {
  const s = useSimulationStore.getState();
  const user = s.syncSettings.currentUser;
  const session = { message: readOnlyMessage(s.syncSettings) };
  if (!user) return s.workspaceScope === 'local' ? null : session;
  if (!s.syncSettings.authToken) return session;
  if (!module) return PERMISSION_MODULES.some((m) => can(user, m, 'edit')) ? null : session;
  if (can(user, module, 'edit')) return null;
  const { code, message } = moduleRefusal(module, 'edit');
  return { code, message };
}

/** `writeRefusal` que lanza: `AgentPermissionError` si es de permisos, un error sin código si es de la sesión. */
export function assertWritable(module?: PermissionModule): void {
  const refusal = writeRefusal(module);
  if (refusal) throw refusal.code ? new AgentPermissionError(refusal.code, refusal.message) : new Error(refusal.message);
}
