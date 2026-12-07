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
 * - `revoke_proposal_link` (guarded, SIEMPRE con confirmación): revoca UN enlace exacto por el servicio de siempre
 *   (`revocation.ts`). No se deshace; con varios vigentes no elige: los devuelve para preguntar cuál. El visor solo se toca tras
 *   confirmar, y `get_proposal_deliverables` no vuelve a dar un enlace revocado ni uno que se está revocando.
 * - `move_proposal_to_trash`: el plan compartido de siempre, con la propuesta exacta y los 30 días en la tarjeta. Aquí siempre
 *   se confirma (`APP_ASSISTANT_ALWAYS_CONFIRM_TOOLS`); para los agentes externos no cambia nada.
 * Una propuesta incompleta no tiene PDF ni enlace: se devuelven sus motivos, sin cifras.
 */
import { proposalActionBlock, proposalCompleteness } from '../../../domain/proposalCompleteness';
import { ShareProposalService } from '../../../services/shareProposalService';
import { isServerBlocked } from '../../../services/clientVersionGate';
import { cloudAccess, restrictionText } from '../../session/cloudAccess';
import type { ProjectSimulation } from '../../../types';
import { findVisibleProject, proposalCard, requireEditableProject, store, type NativeHandler } from '../nativeTools';
import { assistantOwner } from '../../assistant/tools';
import { assistantToolPorts, type RenderedProposalPdf } from './ports';
import { awaitRevocation, liveLinks, startRevocation, type LiveLink } from './revocation';
import { PROPOSAL_TOOL_HANDLERS } from '../proposalTools';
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
  | { published: false; canPublish: boolean; reason: string; publishing?: boolean; unchecked?: true };

const PUBLISH_ACTION = 'publicar el enlace de la propuesta';
const online = () => (typeof navigator === 'undefined' ? undefined : navigator.onLine !== false);

/** ¿Puede esta cuenta publicar ahora? El motivo sale de `cloudAccess`/`restrictionText` (sesión, versión, conexión, rol). */
export function publishAccess(action = PUBLISH_ACTION): { ok: true } | { ok: false; reason: string } {
  const sync = store().syncSettings;
  const access = cloudAccess(sync, { write: true, online: online(), outdated: isServerBlocked(sync.serverUrl.trim().replace(/\/+$/, '')) });
  return access.ok ? { ok: true } : { ok: false, reason: restrictionText(access.reason, action).message };
}

const SYNC_TIMEOUT_MS = 6000;
type SharedHistorySync = () => Promise<{ errors: number }>;
const defaultHistorySync: SharedHistorySync = () => ShareProposalService.syncSharedHistory();
let historySync = defaultHistorySync;
/** Sustituye la consulta al visor (evaluación sin red); sin argumento, la real. */
export function setSharedHistorySync(next?: SharedHistorySync): void { historySync = next ?? defaultHistorySync; }

/**
 * Pone al día el historial de enlaces de la organización y dice si se pudo. Sin red, con error o lento se sigue con lo que hay en el
 * equipo, pero entonces no encontrar un enlace no prueba que no exista. Sin sesión no hay organización que consultar.
 */
async function refreshSharedHistory(): Promise<boolean> {
  if (!store().syncSettings.authToken) return true;
  if (online() === false) return false;
  return Promise.race([
    historySync().then((result) => result.errors === 0, () => false),
    new Promise<boolean>((resolve) => setTimeout(() => resolve(false), SYNC_TIMEOUT_MS)),
  ]);
}
const uncheckedLinks = (subject: string) => `No se pudo comprobar si ${subject} tiene un enlace publicado: puede haber uno hecho desde otro equipo. Inténtalo de nuevo en un momento.`;

/** Estado REAL del enlace: el vigente del historial o el que acaba de devolver el visor; si no hay, por qué y si se puede publicar. `checked`: el historial está al día. */
export function proposalLinkState(project: ProjectSimulation, publication?: PublicationState, checked = true): ProposalLinkState {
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
  if (!checked) return { published: false, canPublish: access.ok, unchecked: true, reason: `${uncheckedLinks('esta propuesta')}${access.ok ? '' : ` ${access.reason}`}` };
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
    const revocation = await awaitRevocation(ctx.owner, project.id, PUBLICATION_WAIT_MS);
    const checked = await refreshSharedHistory();
    link = proposalLinkState(project, publication, checked);
    // Uno que se está revocando (o recién revocado) no se entrega aunque el historial aún no lo diga.
    if (link.published && revocation && revocation.status !== 'failed' && link.shareUrl === revocation.shareUrl)
      link = { published: false, canPublish: revocation.status === 'revoked' && publishAccess().ok, reason: revocation.status === 'revoked' ? 'El enlace se revocó: ya no funciona.' : 'El enlace se está revocando.' };
    // Lo que confirmó el visor se sabe aunque ahora no conteste el historial.
    if (!link.published && link.unchecked && revocation?.status === 'revoked') link = { ...link, reason: 'El enlace se revocó: ya no funciona. No se pudo comprobar si hay otro.' };
    if (revocation?.status === 'failed' && link.published && link.shareUrl === revocation.shareUrl) warnings.push(`No se pudo revocar el enlace: ${(revocation.error ?? 'error desconocido').replace(/[.\s]+$/, '')}. Sigue funcionando.`);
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
      title: `Publicar enlace de ${name}`, targetType: 'project', replacesPending: project.id,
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

// ── revoke_proposal_link ────────────────────────────────────────────────────────────────────────────────────────────────
const REVOKE_ACTION = 'revocar el enlace de la propuesta';
/** Lo mismo que acepta la sesión (`confirmLatestPending`). */
const CONFIRM_STRICT = 'espera la confirmación del usuario en la app (botón, o «sí» si es lo único que espera; con varias, solo el botón de cada una)';
const IRREVERSIBLE = 'Revocar no se puede deshacer: quien tenga el enlace dejará de ver la propuesta, y publicar de nuevo da otro distinto.';
const day = (iso: string | undefined) => (iso && Number.isFinite(Date.parse(iso)) ? new Date(iso).toLocaleDateString('es-DO', { day: 'numeric', month: 'short', year: 'numeric' }) : undefined);
const describeLink = (link: LiveLink) => [link.shareUrl, day(link.createdAt) && `publicado ${day(link.createdAt)}`, day(link.expiresAt) && `vence ${day(link.expiresAt)}`].filter(Boolean).join(' · ');

const revokeProposalLink: NativeHandler = async (args, ctx) => {
  const proposalId = args.proposalId || store().activeProjectId;
  if (!proposalId) throw new Error('Indica proposalId (search_projects) o abre una propuesta.');
  const project = findVisibleProject(proposalId);
  const access = publishAccess(REVOKE_ACTION);
  if (!access.ok) throw new Error(access.reason);
  await awaitPublication(ctx.owner, project.id, PUBLICATION_WAIT_MS);
  await awaitRevocation(ctx.owner, project.id, PUBLICATION_WAIT_MS);
  const checked = await refreshSharedHistory();
  const links = liveLinks(ctx.owner, project.id);
  const base = { proposalId: project.id, changes: [], results: NO_FIGURES, warnings: [] as string[] };
  const refuse = (code: string, message: string, data?: unknown) => ({ data: { ...base, ...(data ? { data } : {}), error: { code, message } }, cards: [proposalCard(project)] });
  if (!links.length && !checked) return refuse('link_check_failed', uncheckedLinks(`«${project.client.name}»`));
  if (!links.length) return refuse('no_live_link', `«${project.client.name}» no tiene ningún enlace vigente que revocar.`);
  if (!args.linkId && links.length > 1)
    return refuse('ambiguous_link', `Hay ${links.length} enlaces vigentes: pregunta cuál (por fecha de publicación o vencimiento) y repite con su linkId. No elijas tú.`,
      { links: links.map((l) => ({ ...l, label: describeLink(l) })) });
  const link = args.linkId ? links.find((l) => l.linkId === args.linkId) : links[0];
  if (!link) return refuse('not_found', 'Ese enlace no es uno vigente de esta propuesta.', { links });
  const name = project.client.name;
  return {
    data: { ...base, warnings: [IRREVERSIBLE], data: { revoking: describeLink(link), next: `Todavía NO está revocado: ${CONFIRM_STRICT}. Dile que no se puede deshacer.` } },
    cards: [proposalCard(project)],
    plan: {
      title: `Revocar el enlace de ${name}`, targetType: 'project',
      changes: [{ label: 'Propuesta', value: [name, project.client.projectId].filter(Boolean).join(' · ') }, { label: 'Enlace', value: describeLink(link) }, { label: 'Atención', value: 'No se puede deshacer' }],
      execute() {
        // La confirmación puede llegar minutos después: propuesta, sesión, rol, conexión y el propio enlace, otra vez.
        // Mandarla antes a la papelera no impide revocar: su enlace sigue abierto.
        const current = store().projects.find((p) => p.id === project.id);
        if (!current || ctx.owner !== assistantOwner()) throw new Error('Propuesta no disponible en este espacio.');
        const now = publishAccess(REVOKE_ACTION);
        if (!now.ok) throw new Error(now.reason);
        if (!liveLinks(ctx.owner, current.id).some((l) => l.linkId === link.linkId)) throw new Error('Ese enlace ya no está vigente.');
        const settled = startRevocation(ctx.owner, current.id, link);
        return {
          targetId: current.id, settled,
          data: { ...base, data: { revocation: 'en curso', next: 'Compruébalo con get_proposal_deliverables (include: ["link"]) antes de darlo por revocado. No vuelvas a dar ese enlace.' } },
          cards: [proposalCard(current)],
          activity: ctx.turnId ? { turnId: ctx.turnId } : undefined,
        };
      },
    },
  };
};

// ── move_proposal_to_trash ──────────────────────────────────────────────────────────────────────────────────────────────
const TRASH_NOTE = 'Va a la papelera y se puede recuperar durante 30 días.';
const moveToTrash: NativeHandler = async (args, ctx) => {
  const project = requireEditableProject(args.id);
  const shared = await PROPOSAL_TOOL_HANDLERS.move_proposal_to_trash(args, ctx);
  const live = liveLinks(ctx.owner, project.id).length;
  return {
    data: {
      proposalId: project.id, changes: [], results: NO_FIGURES,
      warnings: [TRASH_NOTE, ...(live ? [`Tiene ${live === 1 ? 'un enlace publicado' : `${live} enlaces publicados`}: la papelera no lo revoca; sigue funcionando hasta que venza o se revoque.`] : [])],
      data: { next: `Todavía está en su sitio: ${CONFIRM_STRICT}. Nombra la propuesta y di que se recupera durante 30 días.` },
    },
    cards: [proposalCard(project)],
    plan: shared.plan && {
      ...shared.plan,
      changes: [{ label: 'Propuesta', value: [project.client.name, project.client.projectId].filter(Boolean).join(' · ') }, { label: 'Papelera', value: 'Recuperable durante 30 días' }],
    },
  };
};

export const DELIVERABLES_HANDLERS: Record<string, NativeHandler> = {
  revoke_proposal_link: revokeProposalLink,
  move_proposal_to_trash: moveToTrash,
  get_proposal_deliverables: getProposalDeliverables,
  publish_proposal_link: publishProposalLink,
};
