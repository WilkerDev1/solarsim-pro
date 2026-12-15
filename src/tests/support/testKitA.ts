// Section runner for the A–L domain suites: one process runs many former single-file suites in sequence.
// Each section starts from the same world a fresh process would see: globals, localStorage and the registered
// stores are snapshotted before the first section and restored around every section. `TEST_SECTION=<text>`
// runs only the sections whose name contains <text>.
type Hook = () => void | Promise<void>;
type Store = { getState: () => object; setState: (state: object, replace: true) => void };

const failures: string[] = [];
const resets: Hook[] = [];
const only = process.env.TEST_SECTION?.toLowerCase();
let ran = 0;

const storageEntries = () => Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)!).map((k) => [k, localStorage.getItem(k)!] as const);
const restoreStorage = (entries: (readonly [string, string])[]) => { localStorage.clear(); for (const [k, v] of entries) localStorage.setItem(k, v); };

const keysOf = () => Reflect.ownKeys(globalThis);
const snapshotGlobals = () => new Map(keysOf().map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)!]));
const same = (a: PropertyDescriptor, b: PropertyDescriptor) => a.value === b.value && a.get === b.get && a.set === b.set && a.writable === b.writable;
const restoreGlobals = (before: Map<PropertyKey, PropertyDescriptor>) => {
  for (const key of keysOf()) {
    const was = before.get(key);
    const now = Object.getOwnPropertyDescriptor(globalThis, key)!;
    if (!was) { if (now.configurable) delete (globalThis as any)[key]; else (globalThis as any)[key] = undefined; }
    else if (!same(was, now)) {
      if (now.configurable) Object.defineProperty(globalThis, key, was);
      else if (now.writable) (globalThis as any)[key] = was.value;
    }
  }
  for (const [key, was] of before) if (!Object.getOwnPropertyDescriptor(globalThis, key)) Object.defineProperty(globalThis, key, was);
};

const pristineGlobals = snapshotGlobals();
const pristineStorage = storageEntries();

/** Registers a store whose state is put back to its current (fresh) value before every section. */
export function resetEachSection(...stores: Store[]) {
  for (const store of stores) {
    const fresh = Object.entries(store.getState());
    resets.push(() => store.setState(Object.fromEntries(fresh.map(([k, v]) => [k, typeof v === 'function' ? v : structuredClone(v)])), true));
  }
}

/** Puts back the own properties (static methods, transports) of objects that sections monkeypatch. */
export function restoreEachSection(...targets: object[]) {
  for (const target of targets) {
    const before = new Map(Reflect.ownKeys(target).map((k) => [k, Object.getOwnPropertyDescriptor(target, k)!]));
    resets.push(() => {
      for (const key of Reflect.ownKeys(target)) if (!before.has(key)) delete (target as any)[key];
      for (const [key, was] of before) {
        const now = Object.getOwnPropertyDescriptor(target, key);
        if (!now || !same(was, now)) Object.defineProperty(target, key, was);
      }
    });
  }
}

/** Extra per-section reset (module caches, singletons). */
export const beforeEachSection = (hook: Hook) => { resets.push(hook); };

export async function section(name: string, body: () => Promise<void>) {
  if (only && !name.toLowerCase().includes(only)) return;
  ran++;
  restoreGlobals(pristineGlobals);
  restoreStorage(pristineStorage);
  const started = performance.now();
  try {
    for (const reset of resets) await reset();
    await body();
    console.log(`✓ ${name} (${Math.round(performance.now() - started)} ms)`);
  } catch (error) {
    failures.push(name);
    console.error(`✗ ${name}:`, error);
  }
  // Let continuations the section left running settle inside it, not inside the next one.
  await new Promise((resolve) => setTimeout(resolve, 25));
}

export function finish(): never {
  if (only && ran === 0) {
    console.error(`No section matched TEST_SECTION=${process.env.TEST_SECTION}`);
    process.exit(1);
  }
  if (failures.length) {
    console.error(`\n${failures.length}/${ran} section(s) failed: ${failures.join(', ')}`);
    process.exit(1);
  }
  process.exit(0);
}
