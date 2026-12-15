/**
 * Kit compartido de las suites consolidadas `test[M-Z]*`: secciones aisladas (store, `fetch` y `localStorage` se restauran
 * tras cada una), comprobaciones en tabla y fábricas pequeñas. Sin red: lo que hable HTTP inyecta su transporte.
 */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

export { assert };
/** `assert.deepEqual` estricto, con el tipo explícito que exigen las funciones de aserción. */
export const eq: typeof assert.deepStrictEqual = assert.deepStrictEqual;
type Resettable = { getState(): unknown; setState(state: never, replace: true): void };
const failures: string[] = [];
const resets: Array<() => void> = [];
const baseFetch = globalThis.fetch;
let finished = false;

/** Registra un store cuyo estado inicial se repone al terminar cada sección. */
export function isolateStore(store: Resettable) {
  const initial = store.getState();
  resets.push(() => store.setState(initial as never, true));
}
/** Repone algo más tras cada sección (un global, un temporizador falso…). */
export const onReset = (reset: () => void) => { resets.push(reset); };

/** Globales de navegador que una sección puede simular; se reponen (o se quitan) al terminar. */
const BROWSER_GLOBALS = ['window', 'document', 'navigator', 'location', 'self', 'sessionStorage', 'matchMedia', 'requestAnimationFrame', 'cancelAnimationFrame', 'requestIdleCallback', 'alert', 'confirm', 'open', 'electronAPI'];

/** Una sección aislada: su fallo se anota y la suite sigue con estado limpio. */
export async function section(name: string, run: () => unknown) {
  const globals = BROWSER_GLOBALS.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  try { await run(); } catch (error) {
    failures.push(`✗ ${name}\n    ${String((error as Error)?.stack ?? error).split('\n').slice(0, 14).join('\n    ')}`);
  } finally {
    globalThis.fetch = baseFetch;
    for (const [key, descriptor] of globals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete (globalThis as Record<string, unknown>)[key];
    }
    for (const reset of resets) reset();
    try { globalThis.localStorage?.clear(); } catch { /* sin almacenamiento */ }
  }
}

/** Llamar al empezar la suite; `done()` en la última línea. Una promesa sin resolver que vacía el bucle cuenta como fallo. */
export function suite(name: string) {
  process.on('beforeExit', () => {
    if (finished) return;
    console.error(`${name}: terminó sin llegar al final (una promesa quedó sin resolver).`);
    process.exit(1);
  });
  return () => {
    finished = true;
    if (failures.length) { console.error(`${name}: ${failures.length} fallo(s)\n${failures.join('\n')}`); process.exit(1); }
    console.log(`${name}: OK`);
  };
}

/** Campos elegidos de un objeto, para comparar varios de una vez con `deepEqual`. */
export const pick = <T extends object, K extends keyof T>(value: T, ...keys: K[]): Pick<T, K> =>
  Object.fromEntries(keys.map((key) => [key, value[key]])) as Pick<T, K>;
/** `[entrada, esperado]` → `fn(entrada)`, con la entrada en el mensaje. */
export function table<I, O>(fn: (input: I) => O, rows: ReadonlyArray<readonly [I, O]>, label = '') {
  for (const [input, expected] of rows) assert.deepEqual(fn(input), expected, `${label} ${JSON.stringify(input)}`.trim());
}
export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
/** Espera hasta que `check` se cumpla (o falla con `label`). */
export async function until(check: () => boolean, label: string, ms = 2000) {
  const end = Date.now() + ms;
  while (!check()) { if (Date.now() > end) throw new Error(`tiempo agotado: ${label}`); await sleep(2); }
}

// ── Fuente del repositorio (guardas estáticas) ────────────────────────────────────────────────────────────────────────
export const ROOT = process.cwd();
export const read = (file: string) => readFileSync(path.join(ROOT, file), 'utf8');
/** Archivos bajo `dir` (relativos a la raíz) cuyo nombre cumple `match`. */
export function walk(dir: string, match: RegExp = /\.(ts|tsx)$/): string[] {
  const out: string[] = [];
  const visit = (rel: string) => {
    for (const name of readdirSync(path.join(ROOT, rel))) {
      const child = path.posix.join(rel, name);
      if (statSync(path.join(ROOT, child)).isDirectory()) { if (name !== 'node_modules') visit(child); } else if (match.test(name)) out.push(child);
    }
  };
  visit(dir);
  return out.sort();
}

// ── Transporte sintético ─────────────────────────────────────────────────────────────────────────────────────────────
export const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
export type Call = { url: string; path: string; method: string; body: any; headers: Record<string, string> };
/** Instala un `fetch` sintético que anota cada llamada y responde con `reply`; se restaura al terminar la sección. */
export function fakeFetch(reply: (call: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    const raw = init?.body;
    let body: any = raw;
    if (typeof raw === 'string') { try { body = JSON.parse(raw); } catch { body = raw; } }
    const call: Call = { url, path: new URL(url).pathname, method: init?.method ?? 'GET', body, headers: Object.fromEntries(new Headers(init?.headers).entries()) };
    calls.push(call);
    return reply(call);
  }) as typeof fetch;
  return calls;
}
