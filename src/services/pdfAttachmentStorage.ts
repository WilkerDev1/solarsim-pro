/**
 * Binarios de los PDF adjuntos en IndexedDB: evita el límite de 5-10 MB de localStorage y mantiene una caché en memoria
 * para exportar al instante.
 */

import { remoteAnnexCacheIndex } from '../store/sync/manualAnnexRegistry';
import { databaseOpener, requestResult } from './indexedDb';

const DB_NAME = 'solarsim_pdf_attachments';
const DB_VERSION = 1;
const STORE_NAME = 'pdf_files';

interface StoredPDFAttachment {
  id: string;
  projectId: string;
  fileName: string;
  data: ArrayBuffer;
  updatedAt: string;
}

// Caché en memoria para acceso ultra-rápido durante la sesión activa
const memoryCache = new Map<string, ArrayBuffer>();

const browserIndexedDB = (): IDBFactory | undefined => (typeof window === 'undefined' ? undefined : window.indexedDB ?? undefined);

export class PDFAttachmentStorageService {
  private readonly db: () => Promise<IDBDatabase>;

  /** `factory` se inyecta en pruebas (IndexedDB sintético); en la app es el del navegador. */
  constructor(private readonly factory: () => IDBFactory | undefined = browserIndexedDB) {
    this.db = databaseOpener(factory, DB_NAME, DB_VERSION, (db) => {
      if (!db.objectStoreNames.contains(STORE_NAME)) db.createObjectStore(STORE_NAME, { keyPath: 'id' }).createIndex('projectId', 'projectId', { unique: false });
    });
  }

  private async store(mode: IDBTransactionMode): Promise<IDBObjectStore> {
    return (await this.db()).transaction(STORE_NAME, mode).objectStore(STORE_NAME);
  }

  /** Guarda un PDF en IndexedDB y en la caché de memoria. Nunca lanza: sin IndexedDB vale la memoria. */
  async saveAttachment(id: string, projectId: string, fileName: string, buffer: ArrayBuffer): Promise<void> {
    memoryCache.set(id, buffer);
    // Bytes escritos aquí son del usuario (adjuntar, volver a adjuntar…): dejan de ser una copia descargada de la cuenta y
    // ya no se purgan al cerrar sesión. El resolutor de anexos vuelve a registrar lo que él descarga después de guardarlo.
    remoteAnnexCacheIndex.forget(id);
    try {
      const record: StoredPDFAttachment = { id, projectId, fileName, data: buffer, updatedAt: new Date().toISOString() };
      await requestResult((await this.store('readwrite')).put(record));
    } catch (err) {
      console.warn('Advertencia: No se pudo persistir en IndexedDB, usando caché en memoria:', err);
    }
  }

  /** Bytes de un PDF por su id (memoria o IndexedDB), o `null`. */
  async getAttachment(id: string): Promise<ArrayBuffer | null> {
    const cached = memoryCache.get(id);
    if (cached) return cached;
    try {
      const stored: StoredPDFAttachment | undefined = await requestResult((await this.store('readonly')).get(id));
      if (!stored?.data) return null;
      memoryCache.set(id, stored.data);
      return stored.data;
    } catch (err) {
      console.warn(`Error al recuperar adjunto ${id} de IndexedDB:`, err);
      return null;
    }
  }

  /** Si hay bytes guardados para el id en este equipo (sin cargarlos en memoria). Nunca lanza. */
  async hasAttachment(id: string): Promise<boolean> {
    if (memoryCache.has(id)) return true;
    try {
      return (await requestResult((await this.store('readonly')).getKey(id))) !== undefined;
    } catch {
      return false;
    }
  }

  /**
   * Borrado estricto: quita los bytes de la memoria y de IndexedDB y PROPAGA cualquier fallo (apertura, transacción o
   * petición). Solo resuelve cuando IndexedDB confirmó el borrado (o cuando no existe en este entorno, donde los bytes
   * solo vivían en memoria). No toca el índice de anexos descargados: quien purga saca el id solo si esto resolvió.
   */
  async deleteAttachmentStrict(id: string): Promise<void> {
    memoryCache.delete(id);
    if (!this.factory()) return;
    const db = await this.db();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const req = tx.objectStore(STORE_NAME).delete(id);
      let failed = false;
      const fail = (error: unknown) => { if (failed) return; failed = true; reject(error instanceof Error ? error : new Error(`No se pudo borrar el adjunto ${id} de IndexedDB.`)); };
      req.onerror = () => fail(req.error);
      tx.onerror = () => fail(tx.error);
      tx.onabort = () => fail(tx.error);
      tx.oncomplete = () => { if (!failed) resolve(); };
    });
  }

  /**
   * Elimina un archivo PDF de la caché y de IndexedDB (uso del editor: nunca lanza). Solo si el borrado se confirmó, el id
   * sale del índice de anexos descargados; si falló, sigue ahí para que la próxima purga lo reintente.
   */
  async deleteAttachment(id: string): Promise<void> {
    try {
      await this.deleteAttachmentStrict(id);
      remoteAnnexCacheIndex.forget(id);
    } catch (err) {
      console.warn(`Error al eliminar adjunto ${id} de IndexedDB:`, err);
    }
  }

  /** Elimina todos los PDF adjuntos de un proyecto. */
  async clearProjectAttachments(projectId: string): Promise<void> {
    try {
      const store = await this.store('readwrite');
      await new Promise<void>((resolve, reject) => {
        const request = store.index('projectId').openCursor(IDBKeyRange.only(projectId));
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const cursor = request.result;
          if (!cursor) return resolve();
          memoryCache.delete(cursor.value.id);
          cursor.delete();
          cursor.continue();
        };
      });
    } catch (err) {
      console.warn(`Error al limpiar adjuntos del proyecto ${projectId}:`, err);
    }
  }
}

export const PDFAttachmentStorage = new PDFAttachmentStorageService();
