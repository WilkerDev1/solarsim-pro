/**
 * 📦 PDFAttachmentStorage
 * 
 * Almacenamiento seguro de binarios de archivos PDF externos en IndexedDB.
 * Evita la saturación del límite de 5-10MB de localStorage y mantiene
 * una caché en memoria para operaciones instantáneas de exportación.
 */

import { remoteAnnexCacheIndex } from '../store/sync/manualAnnexRegistry';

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
  private dbPromise: Promise<IDBDatabase> | null = null;

  /** `factory` se inyecta en pruebas (IndexedDB sintético); en la app es el del navegador. */
  constructor(private readonly factory: () => IDBFactory | undefined = browserIndexedDB) {}

  private getDB(): Promise<IDBDatabase> {
    if (this.dbPromise) return this.dbPromise;

    this.dbPromise = new Promise((resolve, reject) => {
      const idb = this.factory();
      if (!idb) {
        reject(new Error('IndexedDB no está disponible en este entorno.'));
        return;
      }

      const request = idb.open(DB_NAME, DB_VERSION);

      request.onupgradeneeded = (event) => {
        const db = (event.target as IDBOpenDBRequest).result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          const store = db.createObjectStore(STORE_NAME, { keyPath: 'id' });
          store.createIndex('projectId', 'projectId', { unique: false });
        }
      };

      request.onsuccess = () => {
        resolve(request.result);
      };

      request.onerror = () => {
        reject(request.error);
      };
    });

    return this.dbPromise;
  }

  /**
   * Guarda un archivo PDF en IndexedDB y en la caché de memoria
   */
  async saveAttachment(
    id: string,
    projectId: string,
    fileName: string,
    buffer: ArrayBuffer
  ): Promise<void> {
    // Guardar siempre en memoria primero
    memoryCache.set(id, buffer);
    // Bytes escritos aquí son del usuario (adjuntar, volver a adjuntar…): dejan de ser una copia descargada de la cuenta y
    // ya no se purgan al cerrar sesión. El resolutor de anexos vuelve a registrar lo que él descarga después de guardarlo.
    remoteAnnexCacheIndex.forget(id);

    try {
      const db = await this.getDB();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);

        const record: StoredPDFAttachment = {
          id,
          projectId,
          fileName,
          data: buffer,
          updatedAt: new Date().toISOString(),
        };

        const req = store.put(record);
        req.onsuccess = () => resolve();
        req.onerror = () => reject(req.error);
      });
    } catch (err) {
      console.warn('Advertencia: No se pudo persistir en IndexedDB, usando caché en memoria:', err);
    }
  }

  /**
   * Recupera los bytes de un archivo PDF por su ID (desde memoria o IndexedDB)
   */
  async getAttachment(id: string): Promise<ArrayBuffer | null> {
    if (memoryCache.has(id)) {
      return memoryCache.get(id)!;
    }

    try {
      const db = await this.getDB();
      return await new Promise<ArrayBuffer | null>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const store = tx.objectStore(STORE_NAME);
        const req = store.get(id);

        req.onsuccess = () => {
          const result = req.result as StoredPDFAttachment | undefined;
          if (result && result.data) {
            memoryCache.set(id, result.data);
            resolve(result.data);
          } else {
            resolve(null);
          }
        };

        req.onerror = () => reject(req.error);
      });
    } catch (err) {
      console.warn(`Error al recuperar adjunto ${id} de IndexedDB:`, err);
      return null;
    }
  }

  /** Si hay bytes guardados para el id en este equipo (sin cargarlos en memoria). Nunca lanza. */
  async hasAttachment(id: string): Promise<boolean> {
    if (memoryCache.has(id)) return true;
    try {
      const db = await this.getDB();
      return await new Promise<boolean>((resolve) => {
        const req = db.transaction(STORE_NAME, 'readonly').objectStore(STORE_NAME).getKey(id);
        req.onsuccess = () => resolve(req.result !== undefined);
        req.onerror = () => resolve(false);
      });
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
    const db = await this.getDB();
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

  /**
   * Elimina todos los archivos adjuntos vinculados a un proyecto
   */
  async clearProjectAttachments(projectId: string): Promise<void> {
    try {
      const db = await this.getDB();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        const index = store.index('projectId');
        const req = index.openCursor(IDBKeyRange.only(projectId));

        req.onsuccess = (event) => {
          const cursor = (event.target as IDBRequest<IDBCursorWithValue>).result;
          if (cursor) {
            memoryCache.delete(cursor.value.id);
            cursor.delete();
            cursor.continue();
          } else {
            resolve();
          }
        };

        req.onerror = () => reject(req.error);
      });
    } catch (err) {
      console.warn(`Error al limpiar adjuntos del proyecto ${projectId}:`, err);
    }
  }
}

export const PDFAttachmentStorage = new PDFAttachmentStorageService();
