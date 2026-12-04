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
import { annexSessionKey, cachedLinkList, manualAnnexKey, manualAnnexRegistry, remoteAnnexCacheIndex } from '../store/sync/manualAnnexRegistry';

export { annexAssetId } from './annexAssetId';
export { cachedLinkList, clearManualAnnexLinkCache } from '../store/sync/manualAnnexRegistry';

export interface ProposalAttachmentResolverDeps {
  projectId: string;
  storage: Pick<typeof PDFAttachmentStorage, 'getAttachment' | 'saveAttachment'>;
  /** Bytes already on this device in the equipment preview cache. */
  cachedAsset: (assetId: string) => Promise<Blob | null>;
  /** Server download (the default caps it at 15 s). */
  fetchAsset: (assetId: string) => Promise<Blob | null>;
  /** Manual annex uploaded by another device (links of migration 013): verified bytes or `null`. */
  remoteManual?: (attachment: AttachedPDFDocument) => Promise<ArrayBuffer | null>;
  /**
   * Bytes of the account (catalog asset or another device's manual annex) were saved as this annex: the app records the id
   * in the remote annex cache index so logout or an account switch purges them. Never called for this device's own annexes.
   */
  onRemoteSaved?: (attachment: AttachedPDFDocument) => void | Promise<void>;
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
    const saved = await deps.storage.saveAttachment(attachment.id, deps.projectId, attachment.fileName, bytes).then(() => true, () => false);
    if (saved) await Promise.resolve(deps.onRemoteSaved?.(attachment)).catch(() => undefined);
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

/** Identity of the signed-in session (`servidor|organización|usuario`), or empty. */
export function currentAnnexSession(): string {
  const { serverUrl, currentUser } = useSimulationStore.getState().syncSettings;
  return annexSessionKey(serverUrl, currentUser?.organizationId, currentUser?.id);
}

/**
 * Records remotely recovered annex bytes in the session cache index. If the session changed while they were downloading
 * (logout or another account), the bytes belong to the previous account: they are deleted right away instead.
 */
export function remoteAnnexRecorder(projectId: string, session = currentAnnexSession(), deps: {
  current?: () => string;
  index?: Pick<typeof remoteAnnexCacheIndex, 'record'>;
  deleteBytes?: (id: string) => Promise<void>;
  now?: () => Date;
} = {}): ProposalAttachmentResolverDeps['onRemoteSaved'] {
  // Signed out, the only source is this device's local preview cache: nothing of an account to purge later.
  if (!session) return undefined;
  const current = deps.current ?? currentAnnexSession;
  const index = deps.index ?? remoteAnnexCacheIndex;
  const deleteBytes = deps.deleteBytes ?? ((id: string) => PDFAttachmentStorage.deleteAttachment(id));
  return async (attachment) => {
    if (current() !== session) { await deleteBytes(attachment.id); return; }
    index.record(attachment.id, { projectId, session, savedAt: (deps.now?.() ?? new Date()).toISOString() });
  };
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
    onRemoteSaved: remoteAnnexRecorder(projectId),
  });
}

/** Resolver with an explicit owner proposal (falls back to the active one for older callers). */
export async function resolveProposalAttachmentBytes(attachment: AttachedPDFDocument, projectId?: string): Promise<ArrayBuffer | null> {
  return proposalAttachmentBytesResolver(projectId || useSimulationStore.getState().activeProjectId || 'default-proj')(attachment);
}
