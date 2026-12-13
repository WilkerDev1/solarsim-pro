import type { AttachedPDFDocument, ProjectSimulation, UserProfile } from '../../types';
import type { SimulationStore } from '../types';
import { assetRefHash } from '../../../shared/documentAssets';
import { featureScope } from '../../../shared/applicationFeatures';
import { isWriterRole } from '../../../shared/permissions';
import { QUOTATION_LIBRARY_LIMITS } from '../../../shared/quotations/library';
import { bytesToDataUrl } from '../../utils/dataUrl';
import { DocumentAssetService, DocumentAssetUploadError, assetRefFor } from '../../services/documentAssetService';
import { PDFAttachmentStorage } from '../../services/pdfAttachmentStorage';
import { annexAssetId } from '../../services/annexAssetId';
import {
  ProjectAttachmentSyncService,
  type ProjectAttachmentLinkInput,
  type ProjectAttachmentListResult,
  type ProjectAttachmentPutResult,
} from '../../services/projectAttachmentSyncService';
import { isPermanentUploadFailure } from './quotationAssets';
import { ownsProject } from './projectReconciliation';
import { MANUAL_ANNEX_RECHECK_MS, isForeignAnnex, manualAnnexKey, manualAnnexRegistry, type ManualAnnexRegistry, type ManualAnnexSyncEntry, type ManualAnnexSyncState } from './manualAnnexRegistry';

/**
 * Cola de subida de anexos manuales (Equipo A → servidor). Solo propuestas propias de la organización activa, ya
 * confirmadas por el servidor y fuera de la papelera; solo anexos manuales sin activo de catálogo. Los bytes locales
 * (IndexedDB) nunca se borran ni se tocan: un anexo pasa a `synced` solo cuando el servidor tiene sus bytes y confirma
 * el vínculo con el mismo sha256. Lo que falla por red, sesión o 5xx queda `pending` para la siguiente pasada.
 *
 * Un anexo pendiente es de la cuenta que lo dejó (`ownerId`, como el resto de sus pendientes: `accountHandover.ts`). Otra
 * cuenta solo pregunta, cada diez minutos, si el servidor ya lo tiene; nunca lo sube.
 */
export const MAX_MANUAL_ANNEX_BYTES = QUOTATION_LIBRARY_LIMITS.attachmentBytes;
export const MANUAL_ANNEXES_PER_PASS = 4;
export { MANUAL_ANNEX_RECHECK_MS };
/** Una API sin la ruta nueva (404) no se vuelve a consultar hasta pasado este tiempo. */
export const MANUAL_ANNEX_UNSUPPORTED_BACKOFF_MS = 15 * 60_000;

export const MANUAL_ANNEX_MESSAGES = {
  tooLarge: 'Solo en este equipo: supera 8 MB',
  rejected: 'No es un PDF válido: reemplázalo',
  missingLocal: 'No recuperable automáticamente: vuelve a adjuntar el PDF',
  reader: 'Solo un editor puede subirlo',
  conflict: 'Otro equipo ya vinculó un archivo distinto a este anexo',
} as const;

export interface ManualAnnexSyncDeps {
  serverUrl: string;
  organizationId: string;
  /** Cuenta de la sesión: lo que dejó otra no se sube. */
  accountId?: string;
  canWrite: boolean;
  projects: readonly ProjectSimulation[];
  /** Bytes del anexo en este equipo (`PDFAttachmentStorage.getAttachment`). */
  attachmentBytes: (attachmentId: string) => Promise<ArrayBuffer | null>;
  listLinks: (projectId: string) => Promise<ProjectAttachmentListResult>;
  putLink: (projectId: string, attachmentId: string, input: ProjectAttachmentLinkInput) => Promise<ProjectAttachmentPutResult>;
  /** Sube un data URL (`DocumentAssetService.ensureUploaded`) y devuelve su referencia; lanza si no se pudo. */
  upload: (dataUrl: string) => Promise<string>;
  /** El servidor dice no tener ese hash: la próxima pasada lo vuelve a subir. */
  forgetUploaded?: (sha256: string) => void;
  registry?: ManualAnnexRegistry;
  maxPerPass?: number;
  now?: () => number;
  /** Falso si la sesión cambió: la pasada se detiene sin escribir más estados. */
  isCurrent?: () => boolean;
}

export interface ManualAnnexSyncReport {
  processed: number;
  synced: number;
  /** Quedan anexos por revisar (se alcanzó el tope de la pasada). */
  more: boolean;
  unsupported: boolean;
}

const unsupportedUntil = new Map<string, number>();
export function resetManualAnnexBackoff(): void { unsupportedUntil.clear(); }

const isPdf = (bytes: ArrayBuffer) => bytes.byteLength >= 5 && new TextDecoder().decode(new Uint8Array(bytes, 0, 5)) === '%PDF-';
const isManual = (att: AttachedPDFDocument) => att.origin !== 'catalog' && !annexAssetId(att);
const isServerProject = (project: ProjectSimulation, serverUrl: string, organizationId: string) =>
  !project.isDeleted && project.syncStatus === 'synced' && Number.isSafeInteger(project.version) && ownsProject(project, serverUrl, organizationId);

/** Nombre aceptado por la API: 1–255 caracteres, sin controles ni sustitutos UTF-16 sueltos. */
export function safeAnnexFileName(name: string | undefined): string {
  const clean = (name ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '')
    .trim();
  // La API cuenta unidades UTF-16: el corte nunca deja medio par sustituto.
  const cut = clean.slice(0, 255).replace(/[\ud800-\udbff]$/, '');
  return cut || 'anexo.pdf';
}

/** ¿Hay que revisar este anexo en esta pasada? Lo confirmado y lo que espera una acción del usuario, no. */
export function isManualAnnexDue(entry: ManualAnnexSyncEntry | undefined, canWrite: boolean, now: number, accountId?: string): boolean {
  if (!entry) return true;
  const stale = now - Date.parse(entry.updatedAt) >= MANUAL_ANNEX_RECHECK_MS;
  if (isForeignAnnex(entry, accountId)) return stale && ['pending', 'uploading', 'reader', 'missing_local'].includes(entry.status);
  switch (entry.status) {
    case 'pending': case 'uploading': return true;
    case 'reader': return canWrite || stale;
    case 'missing_local': return stale;
    default: return false;
  }
}

/** Anexos manuales por revisar, agrupados por propuesta (en el orden de la lista de propuestas); los de otra cuenta, al final. */
export function manualAnnexCandidates(projects: readonly ProjectSimulation[], serverUrl: string, organizationId: string, canWrite: boolean, registry: ManualAnnexRegistry, now: number, accountId?: string) {
  const out: Array<{ project: ProjectSimulation; annexes: AttachedPDFDocument[] }> = [];
  const foreign: typeof out = [];
  for (const project of projects) {
    if (!isServerProject(project, serverUrl, organizationId)) continue;
    const entryOf = (att: AttachedPDFDocument) => registry.get(manualAnnexKey(serverUrl, organizationId, project.id, att.id));
    const due = (project.customization?.attachedPdfs ?? []).filter((att) => isManual(att) && isManualAnnexDue(entryOf(att), canWrite, now, accountId));
    for (const [list, theirs] of [[out, false], [foreign, true]] as const) {
      const annexes = due.filter((att) => isForeignAnnex(entryOf(att), accountId) === theirs);
      if (annexes.length) list.push({ project, annexes });
    }
  }
  return [...out, ...foreign];
}

/**
 * Lo que espera subir en este espacio y no tiene dueño pasa a ser de `ownerId` (relevo entre cuentas, `accountHandover.ts`).
 * También lo que la cola no mira pero puede volver con otra cuenta: papelera, historial, conflictos y borrados en cola.
 */
export function claimManualAnnexes(
  { projects, snapshotsByProject, projectConflicts, projectDeletionQueue }: Partial<Pick<SimulationStore, 'projects' | 'snapshotsByProject' | 'projectConflicts' | 'projectDeletionQueue'>>,
  ownerId: string, serverUrl: string, registry: Pick<ManualAnnexRegistry, 'claim'> = manualAnnexRegistry,
): void {
  const documents: [id: string, document: ProjectSimulation | null | undefined][] = [
    ...(projects ?? []).map((project) => [project.id, project] as [string, ProjectSimulation]),
    ...Object.entries(snapshotsByProject ?? {}).flatMap(([id, points]) => (points ?? []).map((point) => [id, point.data] as [string, ProjectSimulation])),
    ...Object.values(projectConflicts ?? {}).flatMap(({ projectId, localProject, serverProject }) => [localProject, serverProject].map((project) => [projectId, project] as [string, ProjectSimulation | null])),
    ...(projectDeletionQueue ?? []).map(({ id, project }) => [id, project] as [string, ProjectSimulation | undefined]),
  ];
  // Sin servidor anotado, una propuesta de la organización es de este (`ownsProject`).
  registry.claim(documents.flatMap(([id, project]) => (!project?.organizationId ? []
    : (project.customization?.attachedPdfs ?? []).filter(isManual).map((att) => manualAnnexKey(project.syncServerUrl || serverUrl, project.organizationId!, id, att.id)))), ownerId);
}

/** Una pasada de la cola: como mucho `maxPerPass` anexos, nunca bloquea ni lanza. */
export async function runManualAnnexSync(deps: ManualAnnexSyncDeps): Promise<ManualAnnexSyncReport> {
  const registry = deps.registry ?? manualAnnexRegistry;
  const now = deps.now ?? Date.now;
  const max = deps.maxPerPass ?? MANUAL_ANNEXES_PER_PASS;
  const isCurrent = deps.isCurrent ?? (() => true);
  const server = deps.serverUrl.trim().replace(/\/+$/, '');
  const report: ManualAnnexSyncReport = { processed: 0, synced: 0, more: false, unsupported: false };
  if ((unsupportedUntil.get(server) ?? 0) > now()) return { ...report, unsupported: true };
  const groups = manualAnnexCandidates(deps.projects, server, deps.organizationId, deps.canWrite, registry, now(), deps.accountId);
  for (const { project, annexes } of groups) {
    let links: ProjectAttachmentListResult | null = null;
    for (const att of annexes) {
      if (report.processed >= max) return { ...report, more: true };
      if (!isCurrent()) return report;
      report.processed++;
      const key = manualAnnexKey(server, deps.organizationId, project.id, att.id);
      const mark = (status: ManualAnnexSyncState, extra: { sha256?: string; message?: string } = {}) => {
        if (!isCurrent()) return;
        // Sin bytes aquí (o sin poder escribir) no se le atribuye a nadie; con dueño, lo conserva hasta que se suba.
        const ownerId = status === 'synced' ? undefined : registry.get(key)?.ownerId ?? (status === 'missing_local' || status === 'reader' ? undefined : deps.accountId);
        registry.set(key, { status, updatedAt: new Date(now()).toISOString(), ...extra, ...(ownerId ? { ownerId } : {}) });
        if (status === 'synced') report.synced++;
      };
      // Lo que ya conoce el servidor de esta propuesta (una consulta por propuesta y pasada).
      links ??= await deps.listLinks(project.id);
      if (!isCurrent()) return report;
      if (links.status === 'unsupported') {
        unsupportedUntil.set(server, now() + MANUAL_ANNEX_UNSUPPORTED_BACKOFF_MS);
        if (!registry.get(key)) mark('pending');
        return { ...report, unsupported: true };
      }
      if (links.status === 'retry') { mark('pending', { message: links.message }); return report; }
      if (links.status === 'not_found') { mark('pending'); break; }
      const link = links.links.find((item) => item.attachmentId === att.id);
      const foreign = isForeignAnnex(registry.get(key), deps.accountId);
      // Quien no puede escribir y nunca dejó aquí este PDF no tiene nada que comparar: vale el del servidor.
      if (!deps.canWrite && !registry.get(key)?.ownerId) {
        if (link) mark('synced', { sha256: link.sha256 }); else mark('reader', { message: MANUAL_ANNEX_MESSAGES.reader });
        continue;
      }
      const bytes = await deps.attachmentBytes(att.id).catch(() => null);
      if (!isCurrent()) return report;
      if (!bytes) {
        if (link) mark('synced', { sha256: link.sha256 });
        else if (deps.canWrite) mark('missing_local', { message: MANUAL_ANNEX_MESSAGES.missingLocal });
        else mark('reader', { message: MANUAL_ANNEX_MESSAGES.reader });
        continue;
      }
      if (!link && (foreign || !deps.canWrite)) {
        // El de otra cuenta espera a la suya.
        if (foreign) mark('pending'); else mark('reader', { message: MANUAL_ANNEX_MESSAGES.reader });
        continue;
      }
      const tooLarge = bytes.byteLength > MAX_MANUAL_ANNEX_BYTES;
      const pdf = isPdf(bytes);
      if (link && (tooLarge || !pdf)) { mark('conflict', { sha256: link.sha256, message: MANUAL_ANNEX_MESSAGES.conflict }); continue; }
      if (tooLarge) { mark('too_large', { message: MANUAL_ANNEX_MESSAGES.tooLarge }); continue; }
      if (!pdf) { mark('rejected', { message: MANUAL_ANNEX_MESSAGES.rejected }); continue; }
      const dataUrl = bytesToDataUrl(bytes, 'application/pdf');
      const sha256 = assetRefHash(await assetRefFor(dataUrl));
      if (!isCurrent()) return report;
      if (link) {
        if (link.sha256 === sha256) mark('synced', { sha256 }); else mark('conflict', { sha256: link.sha256, message: MANUAL_ANNEX_MESSAGES.conflict });
        continue;
      }
      if (!isCurrent()) return report;
      mark('uploading');
      try {
        await deps.upload(dataUrl);
      } catch (error) {
        if (!isPermanentUploadFailure(error)) { mark('pending', { message: error instanceof Error ? error.message : undefined }); return report; }
        const status = (error as DocumentAssetUploadError).status;
        if (status === 413) mark('too_large', { message: MANUAL_ANNEX_MESSAGES.tooLarge }); else mark('rejected', { message: MANUAL_ANNEX_MESSAGES.rejected });
        continue;
      }
      if (!isCurrent()) return report;
      const pageCount = !att.pageCountPending && Number.isSafeInteger(att.pageCount) && att.pageCount > 0 ? att.pageCount : null;
      const put = await deps.putLink(project.id, att.id, { sha256, fileName: safeAnnexFileName(att.fileName), sizeBytes: bytes.byteLength, pageCount });
      if (!isCurrent()) return report;
      switch (put.status) {
        case 'linked':
          if (put.link.sha256 === sha256) mark('synced', { sha256 }); else mark('conflict', { sha256: put.link.sha256, message: MANUAL_ANNEX_MESSAGES.conflict });
          break;
        case 'conflict': mark('conflict', { sha256: put.link?.sha256, message: MANUAL_ANNEX_MESSAGES.conflict }); break;
        case 'rejected': mark('rejected', { message: MANUAL_ANNEX_MESSAGES.rejected }); break;
        case 'forbidden': mark('reader', { message: MANUAL_ANNEX_MESSAGES.reader }); break;
        case 'unknown_asset': deps.forgetUploaded?.(sha256); mark('pending'); break;
        case 'not_ready': mark('pending', { message: put.message }); break;
        case 'unsupported':
          unsupportedUntil.set(server, now() + MANUAL_ANNEX_UNSUPPORTED_BACKOFF_MS);
          mark('pending');
          return { ...report, unsupported: true };
        case 'retry': mark('pending', { message: put.message }); return report;
      }
    }
  }
  return report;
}

/** Estado mínimo de la app que necesita la cola (evita importar el store: sin ciclos). */
export interface ManualAnnexSyncHost {
  /** Cambia con cada sesión (entrar, salir, otra organización), también con la misma cuenta; renovar el token no la cambia. */
  sessionGeneration: number;
  syncSettings: { serverUrl: string; authToken: string | null; currentUser: UserProfile | null };
  projects: ProjectSimulation[];
}

let running: Promise<void> | null = null;
let rerun = false;
let followUp: ReturnType<typeof setTimeout> | null = null;

/**
 * Lanza una pasada con los servicios de la app, sin esperar (la sincronización y la UI siguen). Una pasada a la vez:
 * si ya hay una, se repite al terminar. Con anexos por revisar, la siguiente pasada sale sola a los 20 s.
 */
export function requestManualAnnexSync(getState: () => ManualAnnexSyncHost): Promise<void> {
  if (running) { rerun = true; return running; }
  if (followUp) { clearTimeout(followUp); followUp = null; }
  running = (async () => {
    do {
      rerun = false;
      const { sessionGeneration: generation, syncSettings: { serverUrl, authToken, currentUser } } = getState();
      if (!authToken || !currentUser) return;
      const organizationId = currentUser.organizationId;
      const isCurrent = () => {
        const { sessionGeneration, syncSettings: now } = getState();
        return sessionGeneration === generation && now.serverUrl === serverUrl && !!now.authToken && now.currentUser?.id === currentUser.id && now.currentUser?.organizationId === organizationId;
      };
      // Se lee justo antes de cada petición (tras el hash): con otra sesión no sale nada con su token.
      const token = () => {
        if (!isCurrent()) throw new Error('La sesión cambió.');
        return getState().syncSettings.authToken || '';
      };
      const scope = featureScope(serverUrl, organizationId);
      const links = ProjectAttachmentSyncService.transport(serverUrl, token);
      const assets = DocumentAssetService.transport(serverUrl, token);
      const report = await runManualAnnexSync({
        serverUrl, organizationId, accountId: currentUser.id, canWrite: isWriterRole(currentUser.role), projects: getState().projects, isCurrent,
        attachmentBytes: (id) => PDFAttachmentStorage.getAttachment(id),
        listLinks: (projectId) => ProjectAttachmentSyncService.list(links, projectId),
        putLink: (projectId, attachmentId, input) => ProjectAttachmentSyncService.put(links, projectId, attachmentId, input),
        upload: (dataUrl) => DocumentAssetService.ensureUploaded(assets, scope, dataUrl),
        forgetUploaded: (sha256) => DocumentAssetService.forgetUploaded(scope, [sha256]),
      }).catch(() => null);
      if (report?.more && !rerun) followUp = setTimeout(() => { followUp = null; void requestManualAnnexSync(getState); }, 20_000);
    } while (rerun);
  })().finally(() => { running = null; });
  return running;
}

/**
 * «Reintentar» / «Volver a adjuntar»: el anexo vuelve a `pending` y sale una pasada enseguida. Con un archivo nuevo
 * (`reattached`) pasa a ser de quien lo adjuntó; reintentar no hace suyo el PDF de otra cuenta.
 */
export function retryManualAnnex(getState: () => ManualAnnexSyncHost, projectId: string, attachmentId: string, { reattached = false }: { reattached?: boolean } = {}): Promise<void> {
  const { serverUrl, currentUser } = getState().syncSettings;
  if (currentUser) {
    const key = manualAnnexKey(serverUrl, currentUser.organizationId, projectId, attachmentId);
    if (reattached || !isForeignAnnex(manualAnnexRegistry.get(key), currentUser.id)) manualAnnexRegistry.set(key, { status: 'pending', updatedAt: new Date().toISOString(), ownerId: currentUser.id });
  }
  return requestManualAnnexSync(getState);
}

/**
 * «Volver a adjuntar»: el mismo anexo (mismo `id`, orden, título, índice y `enabled`) con los datos del archivo nuevo.
 * Los bytes se guardan aparte con `PDFAttachmentStorage.saveAttachment(id, …)`.
 */
export function reattachedAnnexList(attachedPdfs: readonly AttachedPDFDocument[], attachmentId: string, file: { fileName: string; fileSize: number; pageCount: number }): AttachedPDFDocument[] {
  return attachedPdfs.map((att) => (att.id === attachmentId
    ? { ...att, fileName: file.fileName, fileSize: file.fileSize, pageCount: Math.max(1, file.pageCount), pageCountPending: false, thumbnailDataUrl: undefined }
    : att));
}
