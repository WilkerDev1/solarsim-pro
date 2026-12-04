import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createDeferredJSONStorage, type TextStorage } from '../store/persistence/deferredStorage';
import {
  CLAIM_WRITER_KEY,
  WEB_WRITER_LOCK,
  acquireWebWriterLock,
  claimWriterInThisTab,
  getStorageHealth,
  getWriterLockStatus,
  isPersistenceSuspended,
  isQuotaExceededError,
  requestPersistentStorage,
  resetStorageGuardForTests,
  startWebWriterLock,
  subscribeStorageHealth,
  type LockManagerLike,
} from '../platform/webStorageGuard';
import { STORAGE_QUOTA_TEXT, StorageQuotaNoticeView, WriterLockNoticeView } from '../platform/PlatformShell';

const quotaError = () => Object.assign(new Error('The quota has been exceeded.'), { name: 'QuotaExceededError', code: 22 });
const memory = () => {
  const data = new Map<string, string>();
  let failWith: (() => Error) | null = null;
  const storage: TextStorage & { data: Map<string, string>; fail: (make: (() => Error) | null) => void } = {
    data,
    fail: (make) => { failWith = make; },
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => { if (failWith) throw failWith(); data.set(key, value); },
    removeItem: (key) => { data.delete(key); },
  };
  return storage;
};
const value = (n: number) => ({ state: { n }, version: 1 });

/** Web Locks simulado: un cerrojo exclusivo que otra «pestaña» puede tener o robar. */
function fakeLocks() {
  let holder: { reject: (error: Error) => void } | null = null;
  const requests: { name: string; options: Record<string, unknown> }[] = [];
  const manager: LockManagerLike & { heldByOtherTab: () => void; stealFromThisTab: () => void; requests: typeof requests } = {
    requests,
    heldByOtherTab: () => { holder = { reject: () => undefined }; },
    stealFromThisTab: () => {
      const current = holder;
      holder = { reject: () => undefined };
      current?.reject(Object.assign(new Error('Lock broken by another request with the "steal" option.'), { name: 'AbortError' }));
    },
    request: (name, options, callback) => {
      requests.push({ name, options });
      if (holder && options.ifAvailable) return Promise.resolve(callback(null));
      if (holder && options.steal) holder.reject(Object.assign(new Error('stolen'), { name: 'AbortError' }));
      return new Promise((_resolve, reject) => {
        holder = { reject };
        void callback({ name });
      });
    },
  };
  return manager;
}

const originalError = console.error;
console.error = () => undefined;
try {
  // ── Detección de cuota llena en los navegadores.
  assert.equal(isQuotaExceededError(quotaError()), true);
  assert.equal(isQuotaExceededError({ name: 'NS_ERROR_DOM_QUOTA_REACHED' }), true, 'Firefox');
  assert.equal(isQuotaExceededError({ code: 1014 }), true, 'Firefox por código');
  assert.equal(isQuotaExceededError(new TypeError('otra cosa')), false);
  assert.equal(isQuotaExceededError(null), false);

  // ── QuotaExceededError: nunca en silencio. El estado reactivo avisa y la próxima escritura reintenta.
  resetStorageGuardForTests();
  const storage = memory();
  const persisted = createDeferredJSONStorage<{ n: number }>(() => storage, 10);
  let notified = 0;
  const unsubscribe = subscribeStorageHealth(() => notified++);
  storage.fail(quotaError);
  persisted.setItem('solarsim-pro-storage', value(1));
  assert.doesNotThrow(() => persisted.flush(), 'la cuota llena no rompe el temporizador de persistencia');
  const health = getStorageHealth();
  assert.equal(health.status, 'quota_exceeded');
  assert.equal(health.status === 'quota_exceeded' && health.key, 'solarsim-pro-storage');
  assert.equal(notified, 1);
  assert.equal(storage.data.size, 0);
  assert.match(renderToStaticMarkup(React.createElement(StorageQuotaNoticeView, { health })), /role="alert"/);
  assert.ok(renderToStaticMarkup(React.createElement(StorageQuotaNoticeView, { health })).includes(STORAGE_QUOTA_TEXT.slice(0, 40)));
  // El mismo estado no se da por escrito: al liberar espacio la siguiente escritura lo guarda y el aviso se va.
  storage.fail(null);
  persisted.setItem('solarsim-pro-storage', value(1));
  persisted.flush();
  assert.equal(storage.data.get('solarsim-pro-storage'), JSON.stringify(value(1)));
  assert.deepEqual(getStorageHealth(), { status: 'ok' });
  assert.equal(notified, 2);
  assert.equal(renderToStaticMarkup(React.createElement(StorageQuotaNoticeView, { health: getStorageHealth() })), '');
  // Otros errores siguen siendo errores (no se tapan como cuota).
  storage.fail(() => new TypeError('disco roto'));
  persisted.setItem('solarsim-pro-storage', value(2));
  assert.throws(() => persisted.flush(), /disco roto/);
  storage.fail(null);
  unsubscribe();

  // ── Pestaña única con Web Locks: otra pestaña lo tiene → bloqueada y sin escribir.
  resetStorageGuardForTests();
  const locks = fakeLocks();
  locks.heldByOtherTab();
  assert.equal(await acquireWebWriterLock({ locks }), 'blocked');
  assert.deepEqual(locks.requests[0], { name: WEB_WRITER_LOCK, options: { ifAvailable: true } });
  assert.equal(isPersistenceSuspended(), true);
  const tabStorage = memory();
  const tabPersisted = createDeferredJSONStorage<{ n: number }>(() => tabStorage, 10);
  tabPersisted.setItem('solarsim-pro-storage', value(3));
  tabPersisted.flush();
  assert.equal(tabStorage.data.size, 0, 'una pestaña bloqueada no pisa lo que guarda la otra');
  const blockedMarkup = renderToStaticMarkup(React.createElement(WriterLockNoticeView, { status: 'blocked', onClaim: () => undefined }));
  assert.ok(blockedMarkup.includes('SolarSim está abierto en otra pestaña'));
  assert.ok(blockedMarkup.includes('Usar en esta pestaña'));

  // «Usar en esta pestaña»: marca una sola vez y recarga; al arrancar roba el cerrojo.
  const session = new Map<string, string>();
  const sessionStore = { getItem: (k: string) => session.get(k) ?? null, setItem: (k: string, v: string) => { session.set(k, v); }, removeItem: (k: string) => { session.delete(k); } };
  let reloads = 0;
  claimWriterInThisTab(sessionStore, () => reloads++);
  assert.equal(reloads, 1);
  assert.equal(session.get(CLAIM_WRITER_KEY), '1');
  const navigatorLocks = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { locks } });
  assert.equal(await startWebWriterLock(sessionStore), 'owner');
  assert.deepEqual(locks.requests.at(-1)?.options, { steal: true });
  assert.equal(session.has(CLAIM_WRITER_KEY), false, 'la marca vale para una sola recarga');
  assert.equal(isPersistenceSuspended(), false);
  tabPersisted.setItem('solarsim-pro-storage', value(4));
  tabPersisted.flush();
  assert.equal(tabStorage.data.get('solarsim-pro-storage'), JSON.stringify(value(4)));
  // Otra pestaña lo toma después: esta deja de escribir.
  locks.stealFromThisTab();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(getWriterLockStatus(), 'lost');
  assert.equal(isPersistenceSuspended(), true);
  assert.ok(renderToStaticMarkup(React.createElement(WriterLockNoticeView, { status: 'lost', onClaim: () => undefined })).includes('dejó de guardar'));
  if (navigatorLocks) Object.defineProperty(globalThis, 'navigator', navigatorLocks);
  else delete (globalThis as { navigator?: unknown }).navigator;

  // Libre: esta pestaña es la dueña. Una segunda llamada (React StrictMode) es idempotente y no bloquea la misma pestaña.
  resetStorageGuardForTests();
  const strictLocks = fakeLocks();
  assert.equal(await acquireWebWriterLock({ locks: strictLocks }), 'owner');
  assert.equal(await acquireWebWriterLock({ locks: strictLocks }), 'owner', 'StrictMode: no debe bloquearse a sí misma');
  assert.equal(strictLocks.requests.length, 1, 'no vuelve a pedir el cerrojo no reentrante');
  assert.equal(await acquireWebWriterLock({ locks: null }), 'unsupported');
  assert.equal(isPersistenceSuspended(), false);
  assert.equal(renderToStaticMarkup(React.createElement(WriterLockNoticeView, { status: 'owner', onClaim: () => undefined })), '');

  // Mientras la petición del cerrojo está pendiente, la persistencia permanece suspendida.
  resetStorageGuardForTests();
  let releasePending!: () => void;
  const pendingLockManager: LockManagerLike = {
    request: (_name, _options, callback) => new Promise((_resolve) => {
      releasePending = () => { void callback({ name: WEB_WRITER_LOCK }); };
    }),
  };
  const pendingFirst = acquireWebWriterLock({ locks: pendingLockManager });
  const pendingSecond = acquireWebWriterLock({ locks: pendingLockManager });
  assert.equal(getWriterLockStatus(), 'pending');
  assert.equal(isPersistenceSuspended(), true, 'pendiente no debe persistir antes de tomar el cerrojo');
  releasePending();
  assert.deepEqual(await Promise.all([pendingFirst, pendingSecond]), ['owner', 'owner']);
  assert.equal(isPersistenceSuspended(), false);

  // ── Almacenamiento persistente: best-effort, nunca lanza.
  assert.equal(await requestPersistentStorage({ persist: async () => true }), true);
  assert.equal(await requestPersistentStorage({ persist: async () => { throw new Error('denegado'); } }), false);
  assert.equal(await requestPersistentStorage(undefined), false);
  assert.equal(await requestPersistentStorage({}), false);

  console.log('PASS: cuota llena visible y reintentada, pestaña única con Web Locks y almacenamiento persistente.');
} finally {
  console.error = originalError;
  resetStorageGuardForTests();
}
