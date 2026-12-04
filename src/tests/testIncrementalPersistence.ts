import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createIncrementalJson } from '../store/persistence/incrementalJson';
import { createDeferredJSONStorage, type TextStorage } from '../store/persistence/deferredStorage';
import { createPersistedDocumentAssets } from '../store/persistence/persistedDocumentAssets';
import { BENCHMARK_PROJECT } from '../engine/referenceCase';

/**
 * Guardado local incremental: cada escritura reutiliza el texto JSON de los registros que conservan su referencia
 * (una propuesta editada se serializa sola, no las 300) y el resultado es byte a byte el de JSON.stringify, así que
 * el formato guardado no cambia. Una escritura fallida nunca descarta la edición: queda en cola y se reintenta.
 */
const NAME = 'qa-incremental-storage';
const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const project = (i: number, name = `Cliente sintético ${i}`) => ({ ...structuredClone(BENCHMARK_PROJECT), id: `p-${i}`, client: { ...BENCHMARK_PROJECT.client, name } });
const workspace = (count: number) => ({
  projects: Array.from({ length: count }, (_, i) => project(i)),
  snapshotsByProject: { 'p-0': [{ id: 's-1', data: project(0, 'versión anterior'), createdAt: '2026-12-01T00:00:00.000Z' }] },
  quotations: [{ id: 'q-1', client: { name: 'Ñandú & «comillas» "dobles" \\   😀' } }],
  activeProjectId: 'p-0',
  activeView: 'simulator',
  syncSettings: { serverUrl: 'https://incremental.example.invalid', authToken: null, currentUser: null, autoSyncEnabled: false },
});

function memory(): TextStorage & { map: Map<string, string>; failNext: number; writes: number } {
  const map = new Map<string, string>();
  const storage = {
    map, failNext: 0, writes: 0,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      if (storage.failNext > 0) { storage.failNext--; const e = new Error('quota'); e.name = 'QuotaExceededError'; throw e; }
      storage.writes++;
      map.set(k, v);
    },
    removeItem: (k: string) => { map.delete(k); },
  };
  return storage;
}

async function run() {
  // 1. Byte a byte igual que JSON.stringify, también en los casos límite de JSON.
  const json = createIncrementalJson();
  const odd = {
    state: {
      ...workspace(3),
      sparse: [1, , 3], // eslint-disable-line no-sparse-arrays
      skipped: undefined, fn: () => 1, sym: Symbol('x'),
      numbers: [NaN, Infinity, -0, 1e21, 0.1],
      date: new Date('2026-12-04T00:00:00.000Z'),
      boxed: [new String('s'), new Number(2), new Boolean(false)],
      nested: { list: [[undefined, () => 1], { a: undefined, b: null }], deep: { deeper: { deepest: [new Date(0)] } } },
      organizationWorkspaces: { 'https://incremental.example.invalid|org-b': { projects: [project(9)], quotations: [] } },
      withToJSON: { toJSON: (key: string) => ({ key }) },
    },
    version: 7,
  };
  assert.equal(json.stringify(odd), JSON.stringify(odd), 'mismo texto que JSON.stringify en casos límite');
  for (const value of [null, 1, 'texto', true, [], {}, [undefined], { a: undefined }]) assert.equal(json.stringify(value), JSON.stringify(value));
  assert.equal(json.stringify(undefined), undefined);

  // 2. Solo se vuelve a serializar el registro que cambió de referencia.
  const stringify = JSON.stringify;
  const serialized: unknown[] = [];
  JSON.stringify = ((...args: Parameters<typeof JSON.stringify>) => { serialized.push(args[0]); return stringify(...args); }) as typeof JSON.stringify;
  try {
    const counter = createIncrementalJson();
    const state = workspace(300);
    const first = counter.stringify({ state, version: 0 });
    const projectsSerialized = () => serialized.filter((value) => state.projects.includes(value as never) || (value as { id?: string })?.id === 'p-7').length;
    assert.equal(projectsSerialized(), 300, 'la primera escritura serializa cada propuesta una vez');
    serialized.length = 0;
    const edited = { ...state, projects: state.projects.map((p, i) => (i === 7 ? { ...p, client: { ...p.client, name: 'EDITADO' } } : p)) };
    const second = counter.stringify({ state: edited, version: 0 });
    assert.equal(serialized.filter((value) => (value as { id?: string })?.id?.startsWith('p-')).length, 1, 'una edición serializa solo la propuesta editada');
    assert.equal(second, stringify({ state: edited, version: 0 }), 'y el texto completo sigue siendo el de JSON.stringify');
    assert.notEqual(first, second);
  } finally {
    JSON.stringify = stringify;
  }

  // 3. Ráfaga: muchas ediciones seguidas se agrupan en una escritura con el último estado.
  const backing = memory();
  const storage = createDeferredJSONStorage<any>(() => backing, 20);
  let state = workspace(20);
  for (let i = 0; i < 50; i++) {
    state = { ...state, projects: state.projects.map((p, k) => (k === 3 ? { ...p, client: { ...p.client, name: `tecla ${i}` } } : p)) };
    storage.setItem(NAME, { state, version: 0 });
  }
  await sleep(60);
  assert.equal(backing.writes, 1, 'una ráfaga de 50 ediciones escribe una vez');
  assert.equal(backing.map.get(NAME), JSON.stringify({ state, version: 0 }), 'con el último estado, en el formato de siempre');
  // La escritura siguiente, a través del almacenamiento, serializa solo la propuesta editada.
  const ids: string[] = [];
  JSON.stringify = ((...args: Parameters<typeof JSON.stringify>) => { const id = (args[0] as { id?: unknown })?.id; if (typeof id === 'string') ids.push(id); return stringify(...args); }) as typeof JSON.stringify;
  try {
    state = { ...state, projects: state.projects.map((p, k) => (k === 5 ? { ...p, client: { ...p.client, name: 'otra edición' } } : p)) };
    storage.setItem(NAME, { state, version: 0 });
    storage.flush();
  } finally {
    JSON.stringify = stringify;
  }
  assert.deepEqual(ids.filter((id) => id.startsWith('p-')), ['p-5'], 'el almacenamiento solo vuelve a serializar la propuesta editada');
  assert.equal(backing.map.get(NAME), JSON.stringify({ state, version: 0 }));

  // 4. Cierre y reapertura: el vaciado al cerrar guarda lo pendiente y otra instancia lo lee idéntico.
  state = { ...state, projects: [...state.projects, project(99, 'creada justo antes de cerrar')] };
  storage.setItem(NAME, { state, version: 0 });
  storage.flush(); // pagehide / beforeunload
  const reopened = createDeferredJSONStorage<any>(() => backing, 20);
  assert.deepEqual(reopened.getItem(NAME), JSON.parse(JSON.stringify({ state, version: 0 })), 'al reabrir está la última edición');

  // 5. Fallo de escritura (cuota llena): la edición no se pierde; se reintenta y gana la más reciente.
  const errors: number[] = [];
  const failing = memory();
  const retrying = createDeferredJSONStorage<any>(() => failing, 5, undefined, { retryMs: 15, maxRetryMs: 40, onWriteError: (_name, _error, attempt) => errors.push(attempt) });
  failing.map.set(NAME, JSON.stringify({ state: workspace(2), version: 0 }));
  const before = failing.map.get(NAME);
  failing.failNext = 2;
  const pendingEdit = { ...workspace(2), activeProjectId: 'p-1' };
  retrying.setItem(NAME, { state: pendingEdit, version: 0 });
  await sleep(10);
  assert.deepEqual(errors, [1], 'el primer fallo se informa');
  assert.equal(failing.map.get(NAME), before, 'lo guardado antes sigue intacto (nunca un valor a medias)');
  assert.deepEqual(retrying.getItem(NAME), { state: pendingEdit, version: 0 }, 'la edición sigue en cola y se lee desde ahí');
  assert.doesNotThrow(() => retrying.flush(), 'vaciar al cerrar con el almacenamiento fallando no lanza');
  assert.deepEqual(errors, [1, 2]);
  const newer = { ...pendingEdit, activeView: 'dashboard' };
  retrying.setItem(NAME, { state: newer, version: 0 });
  await sleep(80);
  assert.equal(failing.map.get(NAME), JSON.stringify({ state: newer, version: 0 }), 'el reintento guarda la edición más reciente');
  failing.failNext = 1;
  retrying.setItem(NAME, { state: { ...newer, activeView: 'project-hub' }, version: 0 });
  await sleep(10);
  assert.deepEqual(errors, [1, 2, 1], 'tras un éxito, un fallo nuevo vuelve a informarse');
  retrying.flush();
  assert.equal(JSON.parse(failing.map.get(NAME)!).state.activeView, 'project-hub', 'un vaciado posterior lo guarda');

  // 6. Cambio de organización: el espacio activo pasa al archivo y llega otro; el texto sigue siendo exacto.
  const orgA = 'https://incremental.example.invalid|org-a', orgB = 'https://incremental.example.invalid|org-b';
  const accounts = memory();
  const switching = createDeferredJSONStorage<any>(() => accounts, 5);
  const a = { ...workspace(30), workspaceScope: orgA, organizationWorkspaces: {} as Record<string, unknown> };
  switching.setItem(NAME, { state: a, version: 0 });
  switching.flush();
  const { workspaceScope: _scope, organizationWorkspaces: _archives, ...archivedA } = a;
  const b = { ...workspace(0), projects: [project(500, 'Cliente de B')], workspaceScope: orgB, organizationWorkspaces: { [orgA]: archivedA } };
  switching.setItem(NAME, { state: b, version: 0 });
  switching.flush();
  assert.equal(accounts.map.get(NAME), JSON.stringify({ state: b, version: 0 }), 'tras el cambio de cuenta el texto es exacto');
  const back = { ...archivedA, workspaceScope: orgA, organizationWorkspaces: { [orgB]: { projects: b.projects, quotations: b.quotations } } };
  switching.setItem(NAME, { state: back, version: 0 });
  switching.flush();
  assert.deepEqual(JSON.parse(accounts.map.get(NAME)!).state.projects.map((p: { id: string }) => p.id), a.projects.map((p) => p.id), 'al volver, A conserva sus propuestas');

  // 7. Compatibilidad: datos escritos por versiones anteriores (JSON.stringify con el códec de imágenes) se leen
  //    igual, y lo que escribe esta versión lo lee el mismo decodificador que usaban las anteriores (mismo formato).
  const sha = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
  const legacy = memory();
  const logo = `data:image/png;base64,${'L'.repeat(40_000)}`;
  const withImages = { ...workspace(5), projects: workspace(5).projects.map((p) => ({ ...p, customization: { ...(p as { customization?: object }).customization, coverLogoBase64: logo } })) };
  legacy.map.set(NAME, JSON.stringify({ state: withImages, version: 3 })); // formato anterior, imágenes en línea
  const assets = createPersistedDocumentAssets({ hash: async (text) => sha(text) });
  const upgraded = createDeferredJSONStorage<any>(() => legacy, 5, assets);
  const hydrated = upgraded.getItem(NAME) as { state: typeof withImages; version: number };
  assert.deepEqual(hydrated, plain({ state: withImages, version: 3 }), 'lo guardado por la versión anterior se lee igual');
  await assets.settled();
  upgraded.setItem(NAME, { state: { ...hydrated.state, activeView: 'dashboard' }, version: 3 });
  upgraded.flush();
  const again = createDeferredJSONStorage<any>(() => legacy, 5, createPersistedDocumentAssets({ hash: async (text) => sha(text) }));
  assert.deepEqual((again.getItem(NAME) as { state: unknown }).state, plain({ ...withImages, activeView: 'dashboard' }), 'y la escritura nueva se vuelve a leer completa, con sus imágenes');
}

run()
  .then(() => console.log('Guardado local incremental: texto idéntico, una propuesta por edición y sin pérdidas ante fallos.'))
  .catch((error) => { console.error(error); process.exitCode = 1; });
