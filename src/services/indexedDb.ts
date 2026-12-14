/** Promesas sobre IndexedDB para los almacenes binarios de este equipo (anexos PDF y vistas previas de equipos). */

/** Abre la base una sola vez por instancia. Un fallo no se recuerda: la siguiente operación vuelve a intentarlo. */
export function databaseOpener(factory: () => IDBFactory | undefined, name: string, version: number, upgrade: (db: IDBDatabase) => void): () => Promise<IDBDatabase> {
  let opened: Promise<IDBDatabase> | null = null;
  return () => {
    opened ??= new Promise<IDBDatabase>((resolve, reject) => {
      const idb = factory();
      if (!idb) throw new Error('IndexedDB no está disponible en este entorno.');
      const request = idb.open(name, version);
      request.onupgradeneeded = () => upgrade(request.result);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    }).catch((error) => { opened = null; throw error; });
    return opened;
  };
}

export const requestResult = <T>(request: IDBRequest<T>): Promise<T> => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

export const transactionDone = (tx: IDBTransaction): Promise<void> => new Promise((resolve, reject) => {
  tx.oncomplete = () => resolve();
  tx.onerror = () => reject(tx.error);
  tx.onabort = () => reject(tx.error);
});
