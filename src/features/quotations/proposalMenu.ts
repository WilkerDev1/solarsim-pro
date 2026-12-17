/**
 * Acciones de cotización del menú «⋯» de una propuesta en el listado (docs/QUOTATION_FROM_PROPOSAL.md#interfaz). Puro:
 * recibe la propuesta, la función `quotations`, la cuenta y las cotizaciones del store.
 */
import { authorizeProposal, type PermissionSubject } from '../../../shared/permissions';
import { proposalActionBlock } from '../../domain/proposalCompleteness';
import type { ProjectSimulation } from '../../types';
import type { QuotationDeletionCommand, QuotationRecord } from '../../types/quotation';
import { quotationsFromProposal } from './linkedQuotations';

export interface ProposalMenuQuotation {
  /** «Crear cotización»: `null` si no se ofrece (función apagada, papelera o LECTOR); con motivo si está deshabilitada. */
  create: { disabledReason: string | null } | null;
  /** Cotizaciones ya creadas desde esta propuesta, la más reciente primero, con su número (o «Borrador» sin número). */
  linked: { id: string; label: string }[];
}

export function proposalMenuQuotation(
  project: ProjectSimulation,
  context: {
    enabled: boolean;
    user: PermissionSubject | null | undefined;
    quotations: readonly QuotationRecord[];
    deletionQueue?: readonly Pick<QuotationDeletionCommand, 'id' | 'rejected'>[];
  },
): ProposalMenuQuotation {
  if (!context.enabled || project.isDeleted) return { create: null, linked: [] };
  const linked = quotationsFromProposal(context.quotations, project.id, context.deletionQueue)
    .map((q) => ({ id: q.id, label: q.number || 'Borrador sin número' }));
  // F2b (ADR 0009): una propuesta incompleta no se convierte; la acción se ve deshabilitada con el motivo.
  const create = authorizeProposal(context.user, 'createQuotation', { isDeleted: !!project.isDeleted, lock: project.lock }).ok ? { disabledReason: proposalActionBlock(project).reason } : null;
  return { create, linked };
}
