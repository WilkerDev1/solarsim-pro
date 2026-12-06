/**
 * Purga de la caché de anexos de la cuenta al cerrar sesión o cambiar de cuenta, organización o servidor.
 *
 * 1. Vacía la caché en memoria de vínculos de anexos manuales (`clearManualAnnexLinkCache`), en el acto.
 * 2. Borra de `PDFAttachmentStorage` (IndexedDB) los bytes que este equipo DESCARGÓ de la cuenta (índice
 *    `solarsim-remote-annex-cache-v1`) y los saca del índice. Los anexos que el usuario adjuntó en este equipo nunca están
 *    en el índice: se conservan, también los de propuestas locales sin sincronizar.
 * 3. Borra las vistas previas de equipos del espacio de trabajo anterior (`equipmentPreviewCache.clearScope`).
 *
 * Las purgas van en cola (una detrás de otra) y nunca lanzan. El borrado es estricto (`deleteAttachmentStrict`): un id
 * sale del índice solo cuando IndexedDB confirmó el borrado; si falla, se queda para la próxima purga.
 */
import { PDFAttachmentStorage } from '../../services/pdfAttachmentStorage';
import { equipmentPreviewCache } from '../../services/equipmentPreviewCache';
import { clearManualAnnexLinkCache, remoteAnnexCacheIndex, type RemoteAnnexCacheIndex } from './manualAnnexRegistry';

export interface RemoteAnnexPurgeDeps {
  index: Pick<RemoteAnnexCacheIndex, 'ids' | 'forget'>;
  deleteBytes: (attachmentId: string) => Promise<void>;
  /** Vistas previas de un espacio de trabajo (`servidor|organización`). */
  clearPreviews?: (scope: string) => Promise<void>;
  /** Espacio de trabajo de la sesión que termina; `local` (sin sesión) no tiene nada de una cuenta. */
  previousScope?: string;
  /** Identidad de la sesión que empieza: lo que ella misma descargó se conserva. Sin ella (cerrar sesión) se purga todo. */
  keepSession?: string;
}

export interface RemoteAnnexPurgeResult {
  purged: string[];
  /** Ids cuyo borrado falló: siguen en el índice para la próxima purga. */
  failed: string[];
}

export async function purgeRemoteAnnexCache(deps: RemoteAnnexPurgeDeps): Promise<RemoteAnnexPurgeResult> {
  const result: RemoteAnnexPurgeResult = { purged: [], failed: [] };
  const ids = deps.index.ids((entry) => !deps.keepSession || entry.session !== deps.keepSession);
  for (const id of ids) {
    try {
      await deps.deleteBytes(id);
      deps.index.forget(id);
      result.purged.push(id);
    } catch {
      result.failed.push(id);
    }
  }
  if (deps.clearPreviews && deps.previousScope && deps.previousScope !== 'local') await deps.clearPreviews(deps.previousScope).catch(() => undefined);
  return result;
}

let queue: Promise<unknown> = Promise.resolve();

/** Purga de la app (servicios reales). La caché de vínculos se vacía antes de volver; los bytes, en segundo plano. */
export function purgeSessionAnnexCaches(options: { previousScope?: string; keepSession?: string } = {}): Promise<RemoteAnnexPurgeResult> {
  clearManualAnnexLinkCache();
  const run = queue.then(() => purgeRemoteAnnexCache({
    index: remoteAnnexCacheIndex,
    // Estricto: si IndexedDB no confirma el borrado, el id se queda en el índice para reintentarlo.
    deleteBytes: (id) => PDFAttachmentStorage.deleteAttachmentStrict(id),
    clearPreviews: (scope) => equipmentPreviewCache.clearScope(scope),
    ...options,
  })).catch((): RemoteAnnexPurgeResult => ({ purged: [], failed: [] }));
  queue = run;
  return run;
}

/** Espera a que terminen las purgas en curso (pruebas y cierre ordenado). */
export const settleSessionAnnexPurge = (): Promise<unknown> => queue;
