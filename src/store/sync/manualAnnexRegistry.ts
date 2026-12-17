/**
 * Estado de sincronización de los anexos manuales de este equipo (Alternativa A). Vive en una clave propia de
 * localStorage y NO en `solarsim_pdf_attachments`: esa base de IndexedDB sigue en su versión 1, así un instalador
 * anterior la abre sin `VersionError`. Solo claves cortas por anexo; los bytes nunca pasan por aquí.
 */
import { serverBase } from '../../services/clientVersionGate';
import type { ProjectAttachmentListResult } from '../../services/projectAttachmentSyncService';

export type ManualAnnexSyncState = 'pending' | 'uploading' | 'synced' | 'conflict' | 'too_large' | 'rejected' | 'missing_local' | 'reader' | 'locked';

export interface ManualAnnexSyncEntry {
  status: ManualAnnexSyncState;
  /** sha256 confirmado por el servidor (`synced`) o el que tiene allí otro equipo (`conflict`). */
  sha256?: string;
  updatedAt: string;
  message?: string;
  /** `locked`: versión de la propuesta cuando se vio bloqueada; otra versión (p. ej. tras desbloquearla) la revisa. */
  projectVersion?: number;
  /**
   * Cuenta que dejó este PDF sin subir. Solo ella lo sube (el servidor registra como autor a quien lo hace). Sin dueño:
   * registro de una versión anterior, o nadie lo ha revisado aún; el relevo entre cuentas se lo anota a quien sale.
   */
  ownerId?: string;
}

/** Lo dejó otra cuenta de este equipo: esta no lo sube ni lo cuenta como suyo. */
export const isForeignAnnex = (entry: ManualAnnexSyncEntry | undefined, accountId: string | undefined): boolean => !!entry?.ownerId && entry.ownerId !== accountId;

/** Estados que esperan subir: un registro así sin dueño lo reclama la cuenta que sale. */
const WAITING: readonly ManualAnnexSyncState[] = ['pending', 'uploading', 'reader', 'locked'];
/** `reader`, `locked`, `missing_local` y lo de otra cuenta se vuelven a consultar pasado este tiempo. */
export const MANUAL_ANNEX_RECHECK_MS = 10 * 60_000;

export interface ManualAnnexRegistry {
  get: (key: string) => ManualAnnexSyncEntry | undefined;
  set: (key: string, entry: ManualAnnexSyncEntry) => void;
  remove: (key: string) => void;
  /** Anota `ownerId` en lo que espera subir y no tiene dueño, también si aún no tiene registro. Una sola escritura. */
  claim: (keys: Iterable<string>, ownerId: string) => void;
  /** Reescribe el servidor de las claves (`canonicalServerText`); si dos coinciden, queda la entrada más reciente. */
  rekey: (canonical: (key: string) => string) => void;
  /** Cambia cuando cambia cualquier entrada (para `useSyncExternalStore`). */
  version: () => number;
  subscribe: (listener: () => void) => () => void;
}

export const MANUAL_ANNEX_SYNC_STORAGE_KEY = 'solarsim-manual-annex-sync-v1';
const MAX_ENTRIES = 5000;
const STATES: readonly ManualAnnexSyncState[] = ['pending', 'uploading', 'synced', 'conflict', 'too_large', 'rejected', 'missing_local', 'reader', 'locked'];

/** Clave `serverUrl|orgId|projectId|attachmentId` (URL sin barras finales). */
export const manualAnnexKey = (serverUrl: string, organizationId: string, projectId: string, attachmentId: string) =>
  `${serverBase(serverUrl)}|${organizationId}|${projectId}|${attachmentId}`;

const isEntry = (value: unknown): value is ManualAnnexSyncEntry => {
  const entry = value as ManualAnnexSyncEntry | null;
  return !!entry && typeof entry === 'object' && STATES.includes(entry.status) && typeof entry.updatedAt === 'string';
};

export function createManualAnnexRegistry(storage: Pick<Storage, 'getItem' | 'setItem'> | null = typeof localStorage !== 'undefined' ? localStorage : null): ManualAnnexRegistry {
  const entries = new Map<string, ManualAnnexSyncEntry>();
  try {
    const parsed = JSON.parse(storage?.getItem(MANUAL_ANNEX_SYNC_STORAGE_KEY) || '{}');
    if (parsed && typeof parsed === 'object') for (const [key, value] of Object.entries(parsed)) if (isEntry(value)) entries.set(key, value);
  } catch { /* clave dañada: se empieza de cero, los bytes locales no dependen de ella */ }
  const listeners = new Set<() => void>();
  let revision = 0;
  const save = () => {
    // Las entradas más antiguas salen primero si se pasa del tope (vuelven a calcularse en la siguiente pasada).
    if (entries.size > MAX_ENTRIES) {
      // Lo que espera subir, al final: con su registro se perdería de quién es.
      const waits = (entry: ManualAnnexSyncEntry) => Number(WAITING.includes(entry.status));
      const oldest = [...entries.entries()].sort((a, b) => waits(a[1]) - waits(b[1]) || a[1].updatedAt.localeCompare(b[1].updatedAt)).slice(0, entries.size - MAX_ENTRIES);
      for (const [key] of oldest) entries.delete(key);
    }
    try { storage?.setItem(MANUAL_ANNEX_SYNC_STORAGE_KEY, JSON.stringify(Object.fromEntries(entries))); } catch { /* cuota o modo privado */ }
    revision++;
    listeners.forEach((listener) => listener());
  };
  return {
    get: (key) => entries.get(key),
    set: (key, entry) => {
      const current = entries.get(key);
      // Repetir lo mismo no reescribe, salvo para renovar la hora de la última consulta.
      if (current && current.status === entry.status && current.sha256 === entry.sha256 && current.message === entry.message && current.ownerId === entry.ownerId
        && !(Date.parse(entry.updatedAt) - Date.parse(current.updatedAt) >= MANUAL_ANNEX_RECHECK_MS)) return;
      entries.set(key, entry);
      save();
    },
    claim: (keys, ownerId) => {
      let changed = false;
      for (const key of keys) {
        const current = entries.get(key);
        if (current && (current.ownerId || !WAITING.includes(current.status))) continue;
        // Sin revisar todavía: la hora cero hace que la primera pasada lo consulte enseguida.
        entries.set(key, { ...(current ?? { status: 'pending', updatedAt: new Date(0).toISOString() }), ownerId });
        changed = true;
      }
      if (changed) save();
    },
    remove: (key) => { if (entries.delete(key)) save(); },
    rekey: (canonical) => {
      let changed = false;
      for (const [key, entry] of [...entries]) {
        const next = canonical(key);
        if (next === key) continue;
        changed = true;
        entries.delete(key);
        const existing = entries.get(next);
        const kept = !existing || existing.updatedAt < entry.updatedAt ? entry : existing;
        const ownerId = kept.ownerId ?? (kept === entry ? existing : entry)?.ownerId;
        entries.set(next, ownerId && kept.status !== 'synced' ? { ...kept, ownerId } : kept);
      }
      if (changed) save();
    },
    version: () => revision,
    subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
  };
}

export const manualAnnexRegistry = createManualAnnexRegistry();

/** Texto corto y explicación (InfoTip) de cada estado visible. */
export const MANUAL_ANNEX_STATE_TEXT: Record<ManualAnnexSyncState, { label: string; tip: string }> = {
  synced: { label: 'Sincronizado', tip: 'El PDF está en el servidor: otros equipos de tu organización lo descargan al abrir o exportar la propuesta.' },
  pending: { label: 'Pendiente', tip: 'Pendiente de comprobar o sincronizar con el servidor en la próxima sincronización.' },
  uploading: { label: 'Subiendo…', tip: 'Subiendo el PDF al servidor. El original se conserva en este equipo.' },
  too_large: { label: 'Solo en este equipo (> 8 MB)', tip: 'Solo en este equipo: supera 8 MB. Se fusiona al exportar aquí, pero otros equipos no lo reciben.' },
  rejected: { label: 'No es un PDF válido', tip: 'No es un PDF válido: reemplázalo con «Volver a adjuntar».' },
  conflict: { label: 'Conflicto de archivo', tip: 'Otro equipo ya vinculó un archivo distinto a este anexo. Quítalo y vuelve a adjuntarlo para usar este PDF.' },
  missing_local: { label: 'Falta en este equipo', tip: 'Aún no está en el servidor; llegará cuando el equipo que lo adjuntó sincronice. Si ese archivo ya no existe, vuelve a adjuntarlo.' },
  reader: { label: 'Solo lectura', tip: 'Solo un editor puede subirlo. Este PDF aún no está en el servidor.' },
  locked: { label: 'Propuesta bloqueada', tip: 'La propuesta está bloqueada: solo un administrador puede subir este PDF. Se subirá cuando la desbloqueen.' },
};
/** Lo que otra cuenta de este equipo dejó sin subir. */
export const FOREIGN_ANNEX_TEXT = { label: 'Pendiente de otra cuenta', tip: 'Lo adjuntó otra cuenta en este equipo y aún no se subió. Se subirá a su nombre cuando vuelva a entrar aquí. Mientras tanto, desde este equipo se exporta igual.' };
/** Texto de un anexo para la cuenta que lo mira. */
export const manualAnnexText = (entry: ManualAnnexSyncEntry, foreign: boolean) => (foreign && WAITING.includes(entry.status) ? FOREIGN_ANNEX_TEXT : MANUAL_ANNEX_STATE_TEXT[entry.status]);

/** Vínculos por sesión y proyecto durante un minuto: una exportación con varios anexos pregunta una vez. Un fallo no se guarda. */
const LINK_CACHE_MS = 60_000;
const linkCache = new Map<string, { at: number; result: Promise<ProjectAttachmentListResult> }>();
/** Vacía la caché en memoria de vínculos (al cerrar sesión o cambiar de cuenta, organización o servidor). */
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

/**
 * Índice de anexos que ESTE equipo descargó de la cuenta (ficha del catálogo de la organización o anexo manual de otro
 * equipo) y guardó en `PDFAttachmentStorage` para exportar sin red. Es una caché de la sesión: al cerrar sesión o cambiar de
 * cuenta, organización o servidor se purgan esos bytes (`purgeSessionAnnexCaches`). Va aparte de los anexos que el usuario
 * adjuntó en este equipo, que nunca entran aquí: guardar un anexo a mano (`saveAttachment`) lo saca del índice.
 */
export const REMOTE_ANNEX_CACHE_STORAGE_KEY = 'solarsim-remote-annex-cache-v1';

export interface RemoteAnnexCacheEntry {
  projectId: string;
  /** Identidad de la sesión que lo descargó (`annexSessionKey`). */
  session: string;
  savedAt: string;
}

export interface RemoteAnnexCacheIndex {
  record: (attachmentId: string, entry: RemoteAnnexCacheEntry) => void;
  forget: (attachmentId: string) => void;
  get: (attachmentId: string) => RemoteAnnexCacheEntry | undefined;
  /** Anexos registrados, opcionalmente solo los que cumplen `filter`. */
  ids: (filter?: (entry: RemoteAnnexCacheEntry) => boolean) => string[];
  /** Reescribe el servidor de cada sesión (`canonicalServerText`); la organización y el usuario no cambian. */
  rekey: (canonical: (session: string) => string) => void;
}

/** Identidad `servidor|organización|usuario` de una sesión; vacía sin usuario. */
export const annexSessionKey = (serverUrl: string, organizationId?: string | null, userId?: string | null): string =>
  organizationId && userId ? `${serverBase(serverUrl)}|${organizationId}|${userId}` : '';

const isRemoteEntry = (value: unknown): value is RemoteAnnexCacheEntry => {
  const entry = value as RemoteAnnexCacheEntry | null;
  return !!entry && typeof entry === 'object' && typeof entry.projectId === 'string' && typeof entry.session === 'string' && typeof entry.savedAt === 'string';
};

export function createRemoteAnnexCacheIndex(storage: Pick<Storage, 'getItem' | 'setItem'> | null = typeof localStorage !== 'undefined' ? localStorage : null): RemoteAnnexCacheIndex {
  const entries = new Map<string, RemoteAnnexCacheEntry>();
  try {
    const parsed = JSON.parse(storage?.getItem(REMOTE_ANNEX_CACHE_STORAGE_KEY) || '{}');
    if (parsed && typeof parsed === 'object') for (const [id, value] of Object.entries(parsed)) if (isRemoteEntry(value)) entries.set(id, value);
  } catch { /* clave dañada: se empieza de cero (la purga siguiente no verá esos ids; los bytes los reescribe la próxima descarga) */ }
  const save = () => { try { storage?.setItem(REMOTE_ANNEX_CACHE_STORAGE_KEY, JSON.stringify(Object.fromEntries(entries))); } catch { /* cuota o modo privado */ } };
  return {
    record: (attachmentId, entry) => { entries.set(attachmentId, entry); save(); },
    forget: (attachmentId) => { if (entries.delete(attachmentId)) save(); },
    get: (attachmentId) => entries.get(attachmentId),
    ids: (filter) => [...entries.entries()].filter(([, entry]) => !filter || filter(entry)).map(([id]) => id),
    rekey: (canonical) => {
      let changed = false;
      for (const [id, entry] of entries) {
        const session = canonical(entry.session);
        if (session !== entry.session) { changed = true; entries.set(id, { ...entry, session }); }
      }
      if (changed) save();
    },
  };
}

export const remoteAnnexCacheIndex = createRemoteAnnexCacheIndex();
