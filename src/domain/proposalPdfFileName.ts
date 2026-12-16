import { safeFileBase, safeFileName } from '../../shared/fileName';
import { proposalSystemKind, type ProposalSystemKind } from '../../shared/proposalSystemKind';
import type { ProjectSimulation } from '../types';

const TITLE: Record<ProposalSystemKind, string> = {
  injection: 'Propuesta de Inyección ELECTSUN',
  hybrid: 'Propuesta Híbrida ELECTSUN',
  off_grid: 'Propuesta Aislada ELECTSUN',
};

/**
 * Nombre del PDF de una propuesta: «<título según el tipo> - <cliente>.pdf». Único para la vista del documento y el
 * asistente. Conserva espacios, acentos y ñ (NFC) y usa «Cliente» si el nombre queda vacío al sanearlo.
 */
export const proposalPdfFileName = (kind: ProposalSystemKind, clientName: string | undefined): string =>
  safeFileName(`${TITLE[kind]} - ${safeFileBase(clientName ?? '') || 'Cliente'}`, 'pdf');

/** El nombre del PDF de un proyecto: tipo por `proposalSystemKind` y cliente impreso (`project.client.name`). */
export const proposalPdfFileNameFor = (project: Pick<ProjectSimulation, 'client' | 'rates' | 'specs'>): string =>
  proposalPdfFileName(proposalSystemKind(project), project.client?.name);
