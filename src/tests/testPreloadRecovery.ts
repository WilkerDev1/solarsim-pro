/**
 * Recarga tras un despliegue (`vite:preloadError`): solo si el servidor responde con la aplicación y no hay nada que perder.
 * Sin red, por un fallo de la precarga de fondo o con cambios sin guardar, recargar cambiaría la página por un error del
 * navegador y borraría lo escrito. Ventana sintética, sin red.
 */
import assert from 'node:assert/strict';
import { PRELOAD_RELOAD_KEY, installPreloadErrorRecovery, preloadInBackground } from '../platform/preloadRecovery';
import { registerLeaveGuard } from '../features/shell/viewLeaveGuard';

type Served = Response | Error | (() => Response | Promise<Response>);
const page = (body = '<!doctype html><div id="root"></div>', init: ResponseInit = {}) => new Response(body, { status: 200, headers: { 'Content-Type': 'text/html' }, ...init });

function browser(served: Served = page()) {
  const target = new EventTarget() as EventTarget & Record<string, unknown>;
  const stored = new Map<string, string>();
  const seen: { reloads: number; requests: Array<[string, RequestInit | undefined]>; stored: typeof stored } = { reloads: 0, requests: [], stored };
  Object.assign(target, {
    navigator: { onLine: true },
    document: { baseURI: 'https://web.example.invalid/' },
    location: { reload: () => { seen.reloads++; } },
    sessionStorage: { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => void stored.set(key, value) },
    fetch: async (url: string, init?: RequestInit) => { seen.requests.push([String(url), init]); if (served instanceof Error) throw served; return typeof served === 'function' ? served() : served; },
  });
  installPreloadErrorRecovery(target as never);
  /** Como Vite: avisa y, si nadie lo evita, el error sigue hasta quien pidió el chunk. */
  const chunkFails = () => {
    const error = new TypeError('Failed to fetch dynamically imported module');
    const event = Object.assign(new Event('vite:preloadError', { cancelable: true }), { payload: error });
    target.dispatchEvent(event);
    return event.defaultPrevented ? Promise.resolve(undefined) : Promise.reject(error);
  };
  return { target, seen, chunkFails };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
/** Lo que hace una vista diferida: el error llega a su límite (ErrorBoundary). */
const open = async (app: ReturnType<typeof browser>) => { const failed = await app.chunkFails().then(() => false, () => true); await settle(); return failed; };

try {
  // Despliegue de verdad: abrir una vista cuyo chunk ya no existe recarga una vez, tras comprobar que hay aplicación.
  const deployed = browser();
  await open(deployed);
  assert.equal(deployed.seen.reloads, 1);
  assert.equal(deployed.seen.requests.length, 1);
  assert.equal(deployed.seen.requests[0][0], 'https://web.example.invalid/index.html');
  assert.equal(deployed.seen.requests[0][1]?.cache, 'no-store', 'la copia en caché no prueba que haya red');
  await open(deployed);
  assert.equal(deployed.seen.reloads, 1, 'sin bucle: una sola vez por minuto');

  // La precarga de fondo no la pidió nadie: si falla, nadie pierde la página.
  const background = browser();
  await preloadInBackground(background.chunkFails);
  await settle();
  assert.deepEqual([background.seen.reloads, background.seen.requests.length, background.seen.stored.size], [0, 0, 0]);
  await open(background);
  assert.equal(background.seen.reloads, 1, 'al abrirla de verdad sí');

  // Sin red, avise el navegador o no.
  const offline = browser();
  offline.target.navigator = { onLine: false };
  assert.equal(await open(offline), true, 'el error llega a su límite en vez de perderse');
  assert.deepEqual([offline.seen.reloads, offline.seen.requests.length, offline.seen.stored.get(PRELOAD_RELOAD_KEY)], [0, 0, undefined]);
  const dead = browser(new TypeError('Failed to fetch'));
  await open(dead);
  assert.deepEqual([dead.seen.reloads, dead.seen.stored.size], [0, 0], 'onLine miente a menudo: manda la petición, y no gasta el intento');
  for (const [served, why] of [[page('', { status: 503 }), 'un servidor caído no es un despliegue'], [page('{}', { headers: { 'Content-Type': 'application/json' } }), 'ni una respuesta que no es la aplicación']] as const) {
    const down = browser(served);
    await open(down);
    assert.equal(down.seen.reloads, 0, why);
  }

  // Con cambios sin guardar manda la guarda de salida, también si se escribió mientras se comprobaba.
  const guarded = browser();
  registerLeaveGuard(async () => true);
  await open(guarded);
  assert.deepEqual([guarded.seen.reloads, guarded.seen.requests.length], [0, 0]);
  registerLeaveGuard(null);
  let answer: (response: Response) => void = () => {};
  const typing = browser(() => new Promise<Response>((resolve) => { answer = resolve; }));
  await open(typing);
  registerLeaveGuard(async () => true);
  answer(page());
  await settle();
  assert.equal(typing.seen.reloads, 0);
  registerLeaveGuard(null);

  // Varios chunks a la vez: una comprobación y una recarga.
  const several = browser();
  await Promise.allSettled([several.chunkFails(), several.chunkFails(), several.chunkFails()]);
  await settle();
  assert.deepEqual([several.seen.requests.length, several.seen.reloads], [1, 1]);

  // Sin sessionStorage no hay guardia contra bucles: no se recarga.
  const blocked = browser();
  blocked.target.sessionStorage = { getItem: () => { throw new Error('bloqueado'); }, setItem: () => { throw new Error('bloqueado'); } };
  await open(blocked);
  assert.equal(blocked.seen.reloads, 0);
  console.log('PASS: la recarga tras un despliegue nunca cambia la página por un error ni pierde lo escrito.');
} finally {
  registerLeaveGuard(null);
}
