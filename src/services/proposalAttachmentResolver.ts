import type { AttachedPDFDocument } from '../types';
import { assetRef } from '../../shared/documentAssets';
import { PDFAttachmentStorage } from './pdfAttachmentStorage';
import { equipmentPreviewCache } from './equipmentPreviewCache';
import { loadEquipmentAssetBlob, sourceKey, type PreviewSession } from '../features/equipmentPreview/equipmentPreviewLoader';
import { useSimulationStore } from '../store/useSimulationStore';
import { annexAssetId } from './annexAssetId';
import { DocumentAssetService } from './documentAssetService';
import { ProjectAttachmentSyncService, type ProjectAttachmentLink, type ProjectAttachmentListResult } from './projectAttachmentSyncService';
import { ownsProject } from '../store/sync/projectReconciliation';
import { manualAnnexKey, manualAnnexRegistry } from '../store/sync/manualAnnexRegistry';

export { annexAssetId } from './annexAssetId';

export interface ProposalAttachmentResolverDeps {
  projectId: string;
  storage: Pick<typeof PDFAttachmentStorage, 'getAttachment' | 'saveAttachment'>;
  /** Bytes already on this device in the equipment preview cache. */
  cachedAsset: (assetId: string) => Promise<Blob | null>;
  /** Server download (the default caps it at 15 s). */
  fetchAsset: (assetId: string) => Promise<Blob | null>;
  /** Manual annex uploaded by another device (links of migration 013): verified bytes or `null`. */
  remoteManual?: (attachment: AttachedPDFDocument) => Promise<ArrayBuffer | null>;
}

const isPdf = (bytes: ArrayBuffer) => new TextDecoder().decode(new Uint8Array(bytes, 0, Math.min(5, bytes.byteLength))) === '%PDF-';

/**
 * Locates the bytes of a proposal annex: this device's annex storage → catalog asset (preview cache, then server) →
 * manual annex linked on the server by another device. Bytes recovered remotely are saved back as the annex, so the
 * next export is local. A missing annex resolves to `null` (the export then asks before continuing), never throws.
 */
export function createProposalAttachmentResolver(deps: ProposalAttachmentResolverDeps) {
  const keep = async (attachment: AttachedPDFDocument, bytes: ArrayBuffer | null) => {
    if (!bytes || !isPdf(bytes)) return null;
    await deps.storage.saveAttachment(attachment.id, deps.projectId, attachment.fileName, bytes).catch(() => undefined);
    return bytes;
  };
  return async (attachment: AttachedPDFDocument): Promise<ArrayBuffer | null> => {
    try {
      const local = await deps.storage.getAttachment(attachment.id);
      if (local) return local;
      const assetId = annexAssetId(attachment);
      if (assetId) {
        const blob = (await deps.cachedAsset(assetId).catch(() => null)) ?? (await deps.fetchAsset(assetId).catch(() => null));
        const fromCatalog = await keep(attachment, blob ? await blob.arrayBuffer() : null);
        if (fromCatalog) return fromCatalog;
      }
      if (attachment.origin === 'catalog' || !deps.remoteManual) return null;
      return await keep(attachment, await deps.remoteManual(attachment).catch(() => null));
    } catch {
      return null;
    }
  };
}

export interface RemoteManualAnnexDeps {
  projectId: string;
  /** Links of the proposal (`GET /api/projects/:id/attachments`), usually cached per session and proposal. */
  list: (projectId: string) => Promise<ProjectAttachmentListResult>;
  /** Bytes checked against their reference (`DocumentAssetService.fileBytes`). */
  fileBytes: (ref: string) => Promise<ArrayBuffer | null>;
  onLinked?: (link: ProjectAttachmentLink) => void;
}

/** Downloads a manual annex by its server link; the reference is rebuilt from the sha256, never trusted as sent. */
export function createRemoteManualAnnexFetcher(deps: RemoteManualAnnexDeps) {
  return async (attachment: AttachedPDFDocument): Promise<ArrayBuffer | null> => {
    const links = await deps.list(deps.projectId);
    if (links.status !== 'ok') return null;
    const link = links.links.find((item) => item.attachmentId === attachment.id);
    if (!link) return null;
    deps.onLinked?.(link);
    const bytes = await deps.fileBytes(assetRef(link.sha256));
    return bytes && isPdf(bytes) ? bytes : null;
  };
}

/** Links per session and proposal for a minute: an export with several annexes asks once. Failures are not cached. */
const LINK_CACHE_MS = 60_000;
const linkCache = new Map<string, { at: number; result: Promise<ProjectAttachmentListResult> }>();
export function clearManualAnnexLinkCache(): void { linkCache.clear(); }
export function cachedLinkList(key: string, load: () => Promise<ProjectAttachmentListResult>, now = Date.now()): Promise<ProjectAttachmentListResult> {
  const hit = linkCache.get(key);
  if (hit && now - hit.at < LINK_CACHE_MS) return hit.result;
  const result = load().then((value) => {
    if (value.status !== 'ok') linkCache.delete(key);
    return value;
  });
  linkCache.set(key, { at: now, result });
  return result;
}

/** The current workspace session for asset downloads. */
export function currentPreviewSession(): PreviewSession {
  const state = useSimulationStore.getState();
  return { scope: state.workspaceScope || 'local', serverUrl: state.syncSettings.serverUrl, authToken: state.syncSettings.authToken };
}

/** Remote manual annexes of a proposal of the signed-in organization already on the server (any role), or none. */
function remoteManualFor(projectId: string): ProposalAttachmentResolverDeps['remoteManual'] {
  const state = useSimulationStore.getState();
  const { serverUrl, authToken, currentUser } = state.syncSettings;
  const project = state.projects.find((item) => item.id === projectId);
  if (!authToken || !currentUser || !project || !Number.isSafeInteger(project.version) || !ownsProject(project, serverUrl, currentUser.organizationId)) return undefined;
  const token = () => useSimulationStore.getState().syncSettings.authToken || '';
  const links = ProjectAttachmentSyncService.transport(serverUrl, token);
  const assets = DocumentAssetService.transport(serverUrl, token);
  const organizationId = currentUser.organizationId;
  return createRemoteManualAnnexFetcher({
    projectId,
    list: (id) => cachedLinkList(`${serverUrl}|${organizationId}|${currentUser.id}|${id}`, () => ProjectAttachmentSyncService.list(links, id)),
    fileBytes: (ref) => DocumentAssetService.fileBytes(assets, ref),
    onLinked: (link) => manualAnnexRegistry.set(manualAnnexKey(serverUrl, organizationId, projectId, link.attachmentId), { status: 'synced', sha256: link.sha256, updatedAt: new Date().toISOString() }),
  });
}

/**
 * Resolver of one proposal's annexes (`projectId` is the proposal that owns them), with the app's storage, cache and
 * session. Remote manual annexes are only fetched here, on demand (open or export), never while syncing.
 */
export function proposalAttachmentBytesResolver(projectId: string): (attachment: AttachedPDFDocument) => Promise<ArrayBuffer | null> {
  const session = currentPreviewSession();
  return createProposalAttachmentResolver({
    projectId,
    storage: PDFAttachmentStorage,
    cachedAsset: (assetId) => equipmentPreviewCache.get(sourceKey(session, assetId)),
    fetchAsset: (assetId) => loadEquipmentAssetBlob(session, assetId),
    remoteManual: remoteManualFor(projectId),
  });
}

/** Resolver with an explicit owner proposal (falls back to the active one for older callers). */
export async function resolveProposalAttachmentBytes(attachment: AttachedPDFDocument, projectId?: string): Promise<ArrayBuffer | null> {
  return proposalAttachmentBytesResolver(projectId || useSimulationStore.getState().activeProjectId || 'default-proj')(attachment);
}
