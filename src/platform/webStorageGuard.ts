/**
 * Almacenamiento local seguro (sobre todo en el navegador):
 * - Cuota: una escritura que el navegador rechaza por cuota llena (`QuotaExceededError`) nunca se pierde en silencio:
 *   queda como estado reactivo (`getStorageHealth`) que la app muestra (`StorageQuotaNotice`) y la siguiente escritura
 *   lo reintenta.
 * - Pestaña única: en web una sola pestaña escribe (`navigator.locks`, cerrojo `solarsim-web-writer`). Otra pestaña
 *   queda bloqueada, no persiste nada y ofrece «Usar en esta pestaña» (recarga y toma el cerrojo).
 * - `navigator.storage.persist()` al iniciar sesión, best-effort.
 */

export type StorageHealth = { status: 'ok' } | { status: 'quota_exceeded'; key: string; at: number };

let health: StorageHealth = { status: 'ok' };
const healthListeners = new Set<() => void>();
const emitHealth = () => healthListeners.forEach((listener) => listener());

export function getStorageHealth(): StorageHealth {
  return health;
}

export function subscribeStorageHealth(listener: () => void): () => void {
  healthListeners.add(listener);
  return () => healthListeners.delete(listener);
}

/** Chromium/WebKit: `QuotaExceededError` (código 22); Firefox: `NS_ERROR_DOM_QUOTA_REACHED` (código 1014). */
export function isQuotaExceededError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const { name, code } = error as { name?: unknown; code?: unknown };
  return name === 'QuotaExceededError' || name === 'NS_ERROR_DOM_QUOTA_REACHED' || code === 22 || code === 1014;
}

export function reportStorageQuotaExceeded(key: string, error: unknown): void {
  console.error(`No se pudo guardar «${key}» en el almacenamiento local: cuota llena.`, error);
  health = { status: 'quota_exceeded', key, at: Date.now() };
  emitHealth();
}

export function reportStorageWriteSucceeded(): void {
  if (health.status === 'ok') return;
  health = { status: 'ok' };
  emitHealth();
}

/** Solo pruebas. */
export function resetStorageGuardForTests(): void {
  health = { status: 'ok' };
  writerStatus = 'unsupported';
  inflightLock = null;
  emitHealth();
  emitWriter();
}

// ── Pestaña única ──────────────────────────────────────────────────────────────────────────────────────────────

export const WEB_WRITER_LOCK = 'solarsim-web-writer';
/** Marca de una sola recarga: «Usar en esta pestaña» recarga y, al arrancar, toma el cerrojo aunque otra lo tenga. */
export const CLAIM_WRITER_KEY = 'solarsim:claim-writer';

/**
 * `unsupported`: sin Web Locks (o en Electron), se escribe como siempre. `pending`: pidiéndolo. `owner`: esta pestaña
 * escribe. `blocked`: otra pestaña lo tiene. `lost`: otra pestaña lo tomó después.
 */
export type WriterLockStatus = 'unsupported' | 'pending' | 'owner' | 'blocked' | 'lost';

/** Lo que se usa de `LockManager` (inyectable en pruebas). */
export interface LockManagerLike {
  request(name: string, options: { ifAvailable?: boolean; steal?: boolean; mode?: 'exclusive' | 'shared' }, callback: (lock: unknown) => Promise<unknown> | unknown): Promise<unknown>;
}

let writerStatus: WriterLockStatus = 'unsupported';
let inflightLock: Promise<WriterLockStatus> | null = null;
const writerListeners = new Set<() => void>();
const emitWriter = () => writerListeners.forEach((listener) => listener());
const setWriterStatus = (status: WriterLockStatus) => {
  if (writerStatus === status) return;
  writerStatus = status;
  emitWriter();
};

export function getWriterLockStatus(): WriterLockStatus {
  return writerStatus;
}

export function subscribeWriterLock(listener: () => void): () => void {
  writerListeners.add(listener);
  return () => writerListeners.delete(listener);
}

/** Una pestaña sin el cerrojo confirmado (o esperando tomarlo) no persiste: pisaría lo que escribe la que lo tiene. */
export function isPersistenceSuspended(): boolean {
  return writerStatus === 'pending' || writerStatus === 'blocked' || writerStatus === 'lost';
}

/**
 * Pide el cerrojo de escritura (idempotente: bajo `React.StrictMode` una segunda llamada mientras ya es dueña o está
 * pendiente no vuelve a pedir el cerrojo no reentrante). Con `steal` lo toma aunque otra pestaña lo tenga (esa pasa a
 * `lost`). El cerrojo se conserva mientras viva la página. Sin `navigator.locks` queda `unsupported` y nada se bloquea.
 */
export async function acquireWebWriterLock(options: { locks?: LockManagerLike | null; steal?: boolean } = {}): Promise<WriterLockStatus> {
  const locks = options.locks === undefined ? defaultLockManager() : options.locks;
  if (!locks || typeof locks.request !== 'function') {
    inflightLock = null;
    setWriterStatus('unsupported');
    return writerStatus;
  }
  if (!options.steal) {
    if (writerStatus === 'owner') return 'owner';
    if (inflightLock) return inflightLock;
  }
  setWriterStatus('pending');
  let settle!: (status: WriterLockStatus) => void;
  const decided = new Promise<WriterLockStatus>((resolve) => {
    settle = (status) => {
      if (inflightLock === decided) inflightLock = null;
      resolve(status);
    };
  });
  inflightLock = decided;
  const request = locks.request(WEB_WRITER_LOCK, options.steal ? { steal: true } : { ifAvailable: true }, (lock) => {
    if (!lock) {
      setWriterStatus('blocked');
      settle('blocked');
      return undefined;
    }
    setWriterStatus('owner');
    settle('owner');
    // Se conserva hasta cerrar la página o hasta que otra pestaña lo robe (la promesa se rechaza).
    return new Promise<never>(() => undefined);
  });
  request.catch(() => {
    // Robado por otra pestaña (AbortError) o el navegador lo negó: esta pestaña deja de escribir.
    if (writerStatus === 'owner') setWriterStatus('lost');
    else {
      setWriterStatus('unsupported');
      settle('unsupported');
    }
  });
  return decided;
}

function defaultLockManager(): LockManagerLike | null {
  if (typeof navigator === 'undefined') return null;
  return ((navigator as Navigator & { locks?: LockManagerLike }).locks ?? null) as LockManagerLike | null;
}

/** Arranque web: toma el cerrojo, o lo roba una vez si la pestaña viene de «Usar en esta pestaña». */
export function startWebWriterLock(session: Pick<Storage, 'getItem' | 'removeItem'> | null = safeSessionStorage()): Promise<WriterLockStatus> {
  let steal = false;
  try {
    steal = session?.getItem(CLAIM_WRITER_KEY) === '1';
    if (steal) session?.removeItem(CLAIM_WRITER_KEY);
  } catch {
    steal = false;
  }
  return acquireWebWriterLock({ steal });
}

/** «Usar en esta pestaña»: recarga (lee lo último guardado por la otra pestaña) y toma el cerrojo al arrancar. */
export function claimWriterInThisTab(session: Pick<Storage, 'setItem'> | null = safeSessionStorage(), reload: () => void = () => window.location.reload()): void {
  try {
    session?.setItem(CLAIM_WRITER_KEY, '1');
  } catch {
    // Sin sessionStorage solo recarga; si la otra pestaña sigue abierta volverá a avisar.
  }
  reload();
}

function safeSessionStorage(): Storage | null {
  try {
    return typeof sessionStorage === 'undefined' ? null : sessionStorage;
  } catch {
    return null;
  }
}

/** Pide que el navegador no borre el almacenamiento bajo presión. Best-effort: nunca lanza. */
export async function requestPersistentStorage(storage: { persist?: () => Promise<boolean> } | undefined = typeof navigator === 'undefined' ? undefined : navigator.storage): Promise<boolean> {
  try {
    return typeof storage?.persist === 'function' ? await storage.persist() : false;
  } catch {
    return false;
  }
}
