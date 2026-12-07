/**
 * Entregables de una propuesta para el asistente: el PDF fusionado real y el enlace real del visor.
 *
 * - `get_proposal_deliverables` (read): con la propuesta completa, genera el PDF con el motor de siempre (puerto
 *   `renderProposalPdf`) y consulta el enlace publicado. Los BYTES del PDF se quedan aquí, en memoria por `owner`: al modelo
 *   solo van metadatos (`pdfId`, nombre, páginas, peso, anexos). Un anexo sin bytes en este equipo se dice
 *   (`missingAnnexes`); nunca se omite en silencio. Sin enlace vigente responde `published: false` con el motivo: jamás
 *   inventa una URL ni publica por su cuenta.
 * - `publish_proposal_link` (guarded, SIEMPRE con confirmación humana: `ALWAYS_CONFIRM_TOOLS`): revalida al preparar y al
 *   confirmar (propuesta completa, sesión, rol de escritura, conexión) y lanza la publicación (`publication.ts`).
 * Una propuesta incompleta no tiene PDF ni enlace: se devuelven sus motivos, sin cifras.
 */
import { proposalActionBlock, proposalCompleteness } from '../../../domain/proposalCompleteness';
import { ShareProposalService } from '../../../services/shareProposalService';
import { isServerBlocked } from '../../../services/clientVersionGate';
import { cloudAccess, restrictionText } from '../../session/cloudAccess';
import type { ProjectSimulation } from '../../../types';
import { findVisibleProject, proposalCard, store, type NativeHandler } from '../nativeTools';
import { assistantToolPorts, type RenderedProposalPdf } from './ports';
import {
  DEFAULT_PUBLICATION_VALIDITY_DAYS, awaitPublication, publicationFor, startPublication, type PublicationState, type PublicationValidityDays,
} from './publication';

// ── PDF en memoria ──────────────────────────────────────────────────────────────────────────────────────────────────────
export interface ProposalPdfMeta {
  pdfId: string;
  fileName: string;
  pageCount: number;
  sizeBytes: number;
  annexCount: number;
  missingAnnexes: string[];
}
interface StoredPdf extends ProposalPdfMeta { owner: string; proposalId: string; bytes: Uint8Array }

/** Pocos: cada uno pesa varios MB y solo sirven para descargarlos desde su tarjeta. */
const MAX_STORED_PDFS = 4;
const pdfs = new Map<string, StoredPdf>();
let sequence = 0;

export function rememberProposalPdf(owner: string, proposalId: string, rendered: RenderedProposalPdf): ProposalPdfMeta {
  const meta: ProposalPdfMeta = {
    pdfId: `pdf-${Date.now().toString(36)}-${(sequence++).toString(36)}`, fileName: rendered.fileName, pageCount: rendered.pageCount,
    sizeBytes: rendered.bytes.byteLength, annexCount: rendered.annexCount, missingAnnexes: [...rendered.missingAnnexes],
  };
  pdfs.set(meta.pdfId, { ...meta, owner, proposalId, bytes: rendered.bytes });
  while (pdfs.size > MAX_STORED_PDFS) pdfs.delete(pdfs.keys().next().value!);
  return meta;
}

/** Los bytes de un PDF generado en este espacio/sesión (otra sesión nunca los ve), o nada si ya se descartó. */
export function findProposalPdf(owner: string, pdfId: string): { bytes: Uint8Array; fileName: string } | undefined {
  const entry = pdfs.get(pdfId);
  return entry && entry.owner === owner ? { bytes: entry.bytes, fileName: entry.fileName } : undefined;
}
export const resetProposalPdfs = (): void => pdfs.clear();

// ── Enlace del visor ────────────────────────────────────────────────────────────────────────────────────────────────────
export type ProposalLinkState =
  | { published: true; shareUrl: string; expiresAt?: string; validityDays?: number; staleSinceUpdate: boolean }
  | { published: false; canPublish: boolean; reason: string; publishing?: boolean };

const PUBLISH_ACTION = 'publicar el enlace de la propuesta';
const online = () => (typeof navigator === 'undefined' ? undefined : navigator.onLine !== false);

/** ¿Puede esta cuenta publicar ahora? El motivo sale de `cloudAccess`/`restrictionText` (sesión, versión, conexión, rol). */
export function publishAccess(): { ok: true } | { ok: false; reason: string } {
  const sync = store().syncSettings;
  const access = cloudAccess(sync, { write: true, online: online(), outdated: isServerBlocked(sync.serverUrl.trim().replace(/\/+$/, '')) });
  return access.ok ? { ok: true } : { ok: false, reason: restrictionText(access.reason, PUBLISH_ACTION).message };
}

const SYNC_TIMEOUT_MS = 6000;
/** Pone al día el historial de enlaces de la organización. Sin red, sin sesión o lento: se sigue con lo que hay en el equipo. */
async function refreshSharedHistory(): Promise<void> {
  if (!store().syncSettings.authToken || online() === false) return;
  await Promise.race([
    ShareProposalService.syncSharedHistory().catch(() => undefined),
    new Promise((resolve) => setTimeout(resolve, SYNC_TIMEOUT_MS)),
  ]);
}

/** Estado REAL del enlace: el vigente del historial o el que acaba de devolver el visor; si no hay, por qué y si se puede publicar. */
export function proposalLinkState(project: ProjectSimulation, publication?: PublicationState): ProposalLinkState {
  const stale = (since: string | undefined) => !!since && !!project.updatedAt && Date.parse(project.updatedAt) > Date.parse(since);
  const shared = ShareProposalService.getLastSharedInfo(project.id);
  if (shared) return { published: true, shareUrl: shared.shareUrl, expiresAt: shared.expiresAt, validityDays: shared.validityDays, staleSinceUpdate: stale(shared.savedAt) };
  if (publication?.status === 'published' && publication.shareUrl && !ShareProposalService.isShareUrlRevoked(publication.shareUrl) && (!publication.expiresAt || Date.parse(publication.expiresAt) > Date.now()))
    return { published: true, shareUrl: publication.shareUrl, ...(publication.expiresAt ? { expiresAt: publication.expiresAt } : {}), validityDays: publication.validityDays, staleSinceUpdate: stale(publication.startedAt) };
  const access = publishAccess();
  if (publication?.status === 'publishing')
    return { published: false, canPublish: false, publishing: true, reason: 'La publicación está en curso: todavía no hay enlace. Consulta de nuevo en unos segundos.' };
  if (publication?.status === 'failed')
    return { published: false, canPublish: access.ok, reason: `La última publicación falló: ${(publication.error ?? 'error desconocido').replace(/[.\s]+$/, '')}.${access.ok ? '' : ` ${access.reason}`}` };
  return access.ok
    ? { published: false, canPublish: true, reason: 'Esta propuesta no tiene un enlace publicado vigente. Se puede publicar con publish_proposal_link, que pide la confirmación del usuario.' }
    : { published: false, canPublish: false, reason: `Esta propuesta no tiene un enlace publicado vigente. ${access.reason}` };
}

// ── get_proposal_deliverables ───────────────────────────────────────────────────────────────────────────────────────────
const INCLUDE = ['pdf', 'link'] as const;
const PUBLICATION_WAIT_MS = 20_000;
const NO_FIGURES = { before: null, after: null };

const incompletePayload = (project: ProjectSimulation) => ({
  proposalId: project.id, changes: [], results: NO_FIGURES, warnings: [],
  data: {
    proposalComplete: false, complete: false, reasons: proposalCompleteness(project).reasons.map((reason) => reason.message),
    note: 'Propuesta incompleta: no hay PDF ni enlace hasta completarla. No des cifras.',
  },
});

const getProposalDeliverables: NativeHandler = async (args, ctx) => {
  const proposalId = args.proposalId || store().activeProjectId;
  if (!proposalId) throw new Error('Indica proposalId (search_projects) o abre una propuesta.');
  const project = findVisibleProject(proposalId);
  if (proposalActionBlock(project).blocked) return { data: incompletePayload(project), cards: [proposalCard(project)] };
  const include = new Set<string>(Array.isArray(args.include) && args.include.length ? args.include : INCLUDE);
  const warnings: string[] = [];
  let pdf: (ProposalPdfMeta & { ready: true; complete: boolean }) | { ready: false; reason: string } | undefined;
  if (include.has('pdf')) {
    const port = assistantToolPorts().renderProposalPdf;
    if (!port) pdf = { ready: false, reason: 'Generar el PDF no está disponible en esta superficie: expórtalo desde el documento de la propuesta.' };
    else {
      try {
        const meta = rememberProposalPdf(ctx.owner, project.id, await port({ proposalId: project.id, signal: ctx.signal }));
        const pdfComplete = meta.missingAnnexes.length === 0;
        pdf = { ready: true, complete: pdfComplete, ...meta };
        if (!pdfComplete)
          warnings.push(`El PDF NO incluye ${meta.missingAnnexes.length === 1 ? 'un anexo' : `${meta.missingAnnexes.length} anexos`} sin archivo en este equipo: ${meta.missingAnnexes.join(', ')}. Vuelve a adjuntarlos para incluirlos.`);
      } catch (error) {
        pdf = { ready: false, reason: error instanceof Error ? error.message : 'No se pudo generar el PDF.' };
      }
    }
  }
  let link: ProposalLinkState | undefined;
  if (include.has('link')) {
    const publication = await awaitPublication(ctx.owner, project.id, PUBLICATION_WAIT_MS);
    await refreshSharedHistory();
    link = proposalLinkState(project, publication);
    if (link.published && link.staleSinceUpdate) warnings.push('La propuesta cambió después de publicar el enlace: el visor muestra la versión anterior hasta publicarla de nuevo.');
  }
  const deliverablesComplete = !pdf || (pdf.ready && pdf.complete);
  return {
    data: {
      proposalId: project.id, changes: [], results: NO_FIGURES, warnings,
      data: {
        proposalComplete: true,
        complete: deliverablesComplete,
        ...(pdf ? { pdf } : {}), ...(link ? { link } : {}),
        note: deliverablesComplete
          ? 'El PDF se descarga desde su tarjeta en la app (no viaja en el chat). El enlace, solo el de este resultado: nunca escribas otro.'
          : pdf && !pdf.ready
            ? 'El PDF no se generó: di el motivo (pdf.reason) y no lo des por listo. El enlace, solo el de este resultado.'
            : 'El PDF NO está completo porque faltan anexos sin archivo en este equipo: avísalo explícitamente y no lo llames completo. El enlace, solo el de este resultado.',
      },
    },
    cards: [proposalCard(project)],
  };
};

// ── publish_proposal_link ───────────────────────────────────────────────────────────────────────────────────────────────
/** Lo mismo al preparar y al confirmar: propuesta visible y completa, y una cuenta que puede publicar ahora. */
function publishableProject(proposalId: string): ProjectSimulation {
  const project = findVisibleProject(proposalId);
  const block = proposalActionBlock(project);
  if (block.blocked) throw new Error(block.reason ?? 'La propuesta está incompleta.');
  const access = publishAccess();
  if (!access.ok) throw new Error(access.reason);
  return project;
}

const publishProposalLink: NativeHandler = (args, ctx) => {
  const proposalId = args.proposalId || store().activeProjectId;
  if (!proposalId) throw new Error('Indica proposalId (search_projects) o abre una propuesta.');
  const visible = findVisibleProject(proposalId);
  const block = proposalActionBlock(visible);
  if (block.blocked) return { data: { ...incompletePayload(visible), error: { code: 'incomplete', message: block.reason ?? 'La propuesta está incompleta.' } }, cards: [proposalCard(visible)] };
  const project = publishableProject(proposalId);
  const validityDays = (args.validityDays ?? DEFAULT_PUBLICATION_VALIDITY_DAYS) as PublicationValidityDays;
  const name = project.client.name;
  const confirmNotice = `Publicar el enlace del visor de «${name}» (cualquiera con el enlace podrá verla) con vigencia de ${validityDays} días.`;
  return {
    data: {
      proposalId: project.id, changes: [], results: NO_FIGURES, warnings: [],
      data: { confirmNotice, validityDays, link: proposalLinkState(project, publicationFor(ctx.owner, project.id)), next: 'Espera la confirmación del usuario en la app (botón o «sí»): todavía no hay enlace nuevo. No lo des por publicado.' },
    },
    cards: [proposalCard(project)],
    plan: {
      title: `Publicar enlace de ${name}`, targetType: 'project',
      changes: [{ label: 'Enlace del visor', value: `público · vigencia ${validityDays} días` }],
      execute() {
        // La confirmación puede llegar minutos después: propuesta, sesión, rol y conexión se comprueban de nuevo.
        const current = publishableProject(project.id);
        const publication = startPublication(ctx.owner, current.id, validityDays);
        return {
          targetId: current.id,
          data: {
            proposalId: current.id, changes: [], results: NO_FIGURES, warnings: [],
            data: { validityDays, publication: { status: publication.status }, next: 'La publicación está en curso. El enlace real se consulta con get_proposal_deliverables (include: ["link"]): no lo escribas tú.' },
          },
          cards: [proposalCard(current)],
          activity: ctx.turnId ? { turnId: ctx.turnId } : undefined,
        };
      },
    },
  };
};

export const DELIVERABLES_HANDLERS: Record<string, NativeHandler> = {
  get_proposal_deliverables: getProposalDeliverables,
  publish_proposal_link: publishProposalLink,
};
