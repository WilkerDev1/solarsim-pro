/**
 * Tarjetas propias de las herramientas que no son un cambio de propuesta: los entregables (PDF fusionado y enlace del visor)
 * y la revisión de un documento escaneado. Puro: de la respuesta común de la herramienta a la vista de la tarjeta. Los bytes
 * del PDF no están aquí (viven en `appAssistant/deliverables.ts`): la tarjeta solo conoce su `pdfId`.
 */
import type { AssistantToolResponse } from '../agentTools/appAssistant/toolset';
import type { ProposalLinkState, ProposalPdfMeta } from '../agentTools/appAssistant/deliverables';
import type { PublicationState } from '../agentTools/appAssistant/publication';
import type { ScanSummary } from '../agentTools/appAssistant/scanner';

export interface DeliverablesCardView {
  kind: 'deliverables';
  proposalId: string;
  name: string;
  /** Propuesta incompleta: sin PDF ni enlace, solo los motivos (nunca cifras). */
  complete: boolean;
  reasons: string[];
  pdf?: (ProposalPdfMeta & { ready: true; complete?: boolean }) | { ready: false; reason: string };
  link?: ProposalLinkState;
}
export interface ScanCardView {
  kind: 'scan';
  scan: ScanSummary;
  warnings: string[];
}
export type AssistantToolCard = DeliverablesCardView | ScanCardView;

interface DeliverablesData { proposalComplete?: boolean; complete?: boolean; reasons?: string[]; pdf?: DeliverablesCardView['pdf']; link?: ProposalLinkState }

/** La tarjeta de una respuesta, o `null` si esa herramienta no tiene una propia. */
export function toolCardFromResponse(response: AssistantToolResponse): AssistantToolCard | null {
  if (response.tool === 'scan_document' && response.status === 'ok') {
    const scan = (response.data as { scan?: ScanSummary } | undefined)?.scan;
    return scan ? { kind: 'scan', scan, warnings: [...response.warnings] } : null;
  }
  const deliverables = response.tool === 'get_proposal_deliverables' && response.status === 'ok';
  const publishing = response.tool === 'publish_proposal_link' && (response.status === 'pending_confirmation' || response.status === 'applied');
  if ((!deliverables && !publishing) || !response.proposalId) return null;
  const data = (response.data ?? {}) as DeliverablesData;
  const proposalComplete = data.proposalComplete !== undefined ? data.proposalComplete : data.complete !== false;
  return {
    kind: 'deliverables', proposalId: response.proposalId, name: response.proposal?.name ?? 'Propuesta', complete: proposalComplete,
    reasons: proposalComplete ? [] : [...(data.reasons ?? [])],
    ...(proposalComplete && data.pdf ? { pdf: data.pdf } : {}),
    ...(proposalComplete && data.link ? { link: data.link } : {}),
  };
}

/** El enlace al día: lo que diga la publicación en curso o terminada de esa propuesta manda sobre lo que traía la respuesta. */
export function liveLinkState(link: ProposalLinkState | undefined, publication: PublicationState | undefined, isRevoked: (shareUrl: string) => boolean = () => false): ProposalLinkState | undefined {
  // Revocado después de esta respuesta (desde el chat o desde «Enlaces compartidos»): la tarjeta deja de ofrecerlo.
  if (!publication) return link?.published && isRevoked(link.shareUrl) ? { published: false, canPublish: false, reason: 'Enlace revocado.' } : link;
  if (publication.status === 'published' && publication.shareUrl && (!publication.expiresAt || Date.parse(publication.expiresAt) > Date.now()))
    return { published: true, shareUrl: publication.shareUrl, ...(publication.expiresAt ? { expiresAt: publication.expiresAt } : {}), validityDays: publication.validityDays, staleSinceUpdate: false };
  if (publication.status === 'publishing') return { published: false, canPublish: false, publishing: true, reason: 'Publicando el enlace…' };
  if (link?.published) return link;
  return { published: false, canPublish: link?.canPublish ?? false, reason: `No se pudo publicar: ${(publication.error ?? 'error desconocido').replace(/[.\s]+$/, '')}.` };
}

/**
 * Lo que la tarjeta dice de un enlace sin publicar: solo el error accionable real (sesión, rol, versión, conexión, fallo de
 * la publicación), nunca el texto para el modelo que nombra herramientas. `null` = nada que avisar (se puede publicar).
 */
export function linkNotice(link: ProposalLinkState): string | null {
  if (link.published) return null;
  if (link.publishing) return 'Publicando el enlace…';
  const text = link.reason
    .split(/(?<=\.)\s+/)
    .filter((sentence) => sentence && !/^Esta propuesta no tiene un enlace publicado vigente\.?$/.test(sentence) && !/[a-z]+_[a-z_]+/.test(sentence))
    .join(' ')
    .trim();
  return text || null;
}

export function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toLocaleString('es-DO', { maximumFractionDigits: 1 })} MB`;
  return `${Math.max(1, Math.round(bytes / 1024)).toLocaleString('es-DO')} KB`;
}

export const formatExpiry = (iso: string | undefined): string | undefined => {
  const time = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(time) ? new Date(time).toLocaleDateString('es-DO', { day: 'numeric', month: 'long', year: 'numeric' }) : undefined;
};
