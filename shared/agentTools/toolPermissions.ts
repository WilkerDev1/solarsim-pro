/**
 * Módulo y nivel que pide cada herramienta compartida de agentes (ADR 0016). Archivo aparte de `definitions.ts` para no
 * cambiar las declaraciones congeladas (`testFrozenAgentContract`). `testPermissions` exige una entrada por herramienta:
 * las de lectura piden `view`; las demás, `edit`.
 *
 * - `module: null`: ningún módulo (consultar la acción pendiente propia).
 * - `proposalIntent`: la acción de `authorizeProposal` que la herramienta hace sobre una propuesta existente; quien la
 *   ejecuta comprueba además el bloqueo y la papelera de esa propuesta con ella.
 */
import { authorizeProposal, can, type PermissionModule, type PermissionSubject, type ProposalAction } from '../permissions.js';

export interface AgentToolPermission {
  module: PermissionModule | null;
  level: 'view' | 'edit';
  proposalIntent?: ProposalAction;
}

const view = (module: PermissionModule, proposalIntent?: ProposalAction): AgentToolPermission =>
  proposalIntent ? { module, level: 'view', proposalIntent } : { module, level: 'view' };
const edit = (module: PermissionModule, proposalIntent?: ProposalAction): AgentToolPermission =>
  proposalIntent ? { module, level: 'edit', proposalIntent } : { module, level: 'edit' };

export const AGENT_TOOL_PERMISSIONS: Readonly<Record<string, AgentToolPermission>> = Object.freeze({
  // Propuestas: lectura
  search_projects: view('proposals'),
  get_project: view('proposals', 'view'),
  get_simulation: view('proposals', 'view'),
  open_proposal: view('proposals', 'view'),
  list_document_texts: view('proposals', 'view'),
  list_proposal_attachments: view('proposals', 'view'),
  // Propuestas: escritura del contenido (bloqueable)
  create_proposal: edit('proposals'),
  apply_proposal_draft: edit('proposals', 'edit'),
  propose_project_update: edit('proposals', 'edit'),
  set_proposal_status: edit('proposals', 'edit'),
  set_document_text: edit('proposals', 'edit'),
  set_document_texts: edit('proposals', 'edit'),
  reset_document_text: edit('proposals', 'edit'),
  set_document_layout: edit('proposals', 'edit'),
  sync_catalog_datasheets: edit('proposals', 'edit'),
  set_attachment_enabled: edit('proposals', 'edit'),
  attach_file_to_proposal: edit('proposals', 'edit'),
  remove_proposal_attachment: edit('proposals', 'edit'),
  // Propuestas: lo que sigue permitido sobre una bloqueada (o tiene su propia regla)
  duplicate_proposal: edit('proposals', 'duplicate'),
  set_commercial_status: edit('proposals', 'commercial'),
  add_commercial_report: edit('proposals', 'commercial'),
  link_proposal_to_client: edit('proposals', 'linkClient'),
  move_proposal_to_trash: edit('proposals', 'trash'),
  // Lee la propuesta abierta, escribe la plantilla de textos de la empresa: no cambia la propuesta.
  save_document_text_to_company_template: edit('proposals'),
  // Clientes y proveedores
  search_clients: view('clients'),
  get_client: view('clients'),
  create_client: edit('clients'),
  update_client: edit('clients'),
  delete_client: edit('clients'),
  // Catálogo y proveedores
  search_equipment: view('catalog'),
  get_equipment: view('catalog'),
  audit_catalog: view('catalog'),
  list_supplier_offers: view('catalog'),
  get_price_history: view('catalog'),
  propose_equipment_update: edit('catalog'),
  update_supplier_price: edit('catalog'),
  // Tarifas
  get_tariffs: view('tariffs'),
  // Sin módulo
  get_agent_action_status: { module: null, level: 'view' },
});

export function agentToolPermission(name: string): AgentToolPermission | undefined {
  return Object.prototype.hasOwnProperty.call(AGENT_TOOL_PERMISSIONS, name) ? AGENT_TOOL_PERMISSIONS[name] : undefined;
}

/**
 * May the subject see and call the tool at all (module level and the module rules of its intent, without a target
 * proposal)? An unknown tool never. The executor still calls `authorizeProposal(subject, intent, { lock, isDeleted })`
 * on the proposal it touches.
 */
export function agentToolAllowed(subject: PermissionSubject | null | undefined, name: string): boolean {
  const entry = agentToolPermission(name);
  if (!entry) return false;
  if (entry.module && !can(subject, entry.module, entry.level)) return false;
  return !entry.proposalIntent || authorizeProposal(subject, entry.proposalIntent).ok;
}
