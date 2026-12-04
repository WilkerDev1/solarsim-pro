import type { PersistStorage, StorageValue } from 'zustand/middleware';
import { createIncrementalJson } from './incrementalJson';

export type TextStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/**
 * Transforms the persisted state around storage, e.g. document images kept once in a side key
 * (`persistedDocumentAssets.ts`). `encode` writes its side data before the main value; `committed` runs after.
 */
export interface PersistCodec {
  encode(name: string, state: unknown, storage: TextStorage): unknown;
  committed(name: string, storage: TextStorage): void;
  decode(name: string, state: unknown, storage: TextStorage): unknown;
  remove(name: string, storage: TextStorage): void;
}

const sameState = (left: unknown, right: unknown) => {
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object') return left === right;
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length && keys.every(key => (left as Record<string, unknown>)[key] === (right as Record<string, unknown>)[key]);
};

export interface DeferredStorageOptions {
  /** Called when a write fails (e.g. QuotaExceededError). The value stays queued and is retried; it is never dropped. */
  onWriteError?: (name: string, error: unknown, attempt: number) => void;
  /** First retry delay after a failed write; it doubles up to `maxRetryMs`. */
  retryMs?: number;
  maxRetryMs?: number;
}

/**
 * persist calls setItem on every set(); serializing the whole workspace there blocks the UI thread.
 * Writes are coalesced and skipped when every persisted slice keeps its reference (`rewrite` forces one). A write
 * reuses the JSON text of every record that kept its reference (`incrementalJson.ts`), so an edit serializes the
 * record it changed, not the whole workspace. A failed write keeps the value queued and retries it with backoff
 * (and on the next flush, e.g. when the window closes): a full disk or quota never silently discards an edit.
 */
export function createDeferredJSONStorage<S>(resolve: () => TextStorage, delayMs = 400, codec?: PersistCodec, options: DeferredStorageOptions = {}): PersistStorage<S> & { flush: () => void; rewrite: (name: string, value: StorageValue<S>) => void } {
  const pending = new Map<string, StorageValue<S>>();
  const written = new Map<string, StorageValue<S>>();
  const forced = new Set<string>();
  const failures = new Map<string, number>();
  const json = createIncrementalJson();
  const retryMs = options.retryMs ?? 2_000;
  const maxRetryMs = options.maxRetryMs ?? 30_000;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const flush = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    let retryIn: number | null = null;
    // A copy: a failed write re-queues its value, and a Map iterator would visit it again.
    for (const [name, value] of [...pending]) {
      pending.delete(name);
      const force = forced.delete(name);
      const last = written.get(name);
      if (!force && last && last.version === value.version && sameState(last.state, value.state)) {
        failures.delete(name); // What is stored is already this value: a failure streak ends here.
        continue;
      }
      const storage = resolve();
      try {
        if (codec) storage.setItem(name, json.stringify({ ...value, state: codec.encode(name, value.state, storage) })!);
        else storage.setItem(name, json.stringify(value)!);
        written.set(name, value);
        failures.delete(name);
      } catch (error) {
        // The previous value stays in storage untouched; this one waits in the queue unless a newer one replaced it.
        if (!pending.has(name)) pending.set(name, value);
        if (force) forced.add(name);
        const attempt = (failures.get(name) ?? 0) + 1;
        failures.set(name, attempt);
        const wait = Math.min(maxRetryMs, retryMs * 2 ** (attempt - 1));
        retryIn = retryIn === null ? wait : Math.min(retryIn, wait);
        options.onWriteError?.(name, error, attempt);
        continue;
      }
      // The value is stored; only pruning the image side key can fail here, and the next write prunes it again.
      try {
        codec?.committed(name, storage);
      } catch {
        // Side key keeps old ∪ new entries: larger than needed, never a dangling reference.
      }
    }
    if (retryIn !== null && pending.size) timer = setTimeout(flush, retryIn);
  };
  const schedule = () => { timer ??= setTimeout(flush, delayMs); };
  return {
    getItem: name => {
      const queued = pending.get(name);
      if (queued) return queued;
      const storage = resolve();
      const raw = storage.getItem(name);
      if (raw === null) return null;
      const value = JSON.parse(raw) as StorageValue<S>;
      return codec ? { ...value, state: codec.decode(name, value.state, storage) as S } : value;
    },
    setItem: (name, value) => {
      pending.set(name, value);
      schedule();
    },
    rewrite: (name, value) => {
      pending.set(name, value);
      forced.add(name);
      schedule();
    },
    removeItem: name => {
      pending.delete(name);
      written.delete(name);
      forced.delete(name);
      failures.delete(name);
      const storage = resolve();
      storage.removeItem(name);
      codec?.remove(name, storage);
    },
    flush,
  };
}
