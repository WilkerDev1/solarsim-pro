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

  // 5b. Volver a lo ya guardado (deshacer) cierra la racha de fallos: el siguiente fallo vuelve a informarse como 1.
  const streak: number[] = [];
  const undoing = memory();
  const undoStorage = createDeferredJSONStorage<any>(() => undoing, 5, undefined, { retryMs: 1_000, onWriteError: (_n, _e, attempt) => streak.push(attempt) });
  const saved = { state: workspace(1), version: 0 };
  undoStorage.setItem(NAME, saved);
  undoStorage.flush();
  undoing.failNext = 1;
  undoStorage.setItem(NAME, { state: { ...saved.state, activeView: 'dashboard' }, version: 0 });
  undoStorage.flush();
  undoStorage.setItem(NAME, saved); // deshacer: lo guardado ya es esto
  undoStorage.flush();
  undoing.failNext = 1;
  undoStorage.setItem(NAME, { state: { ...saved.state, activeView: 'project-hub' }, version: 0 });
  undoStorage.flush();
  assert.deepEqual(streak, [1, 1], 'cada racha de fallos empieza en 1');
  undoStorage.flush();
  assert.equal(JSON.parse(undoing.map.get(NAME)!).state.activeView, 'project-hub');

  // 5c. Si el valor ya se guardó y solo falla la poda de la clave de imágenes (`committed`), no se reescribe en bucle.
  const pruning = memory();
  const reported: number[] = [];
  const throwingCodec = { encode: (_n: string, state: unknown) => state, committed: () => { throw new Error('poda fallida'); }, decode: (_n: string, state: unknown) => state, remove: () => {} };
  const prunedStorage = createDeferredJSONStorage<any>(() => pruning, 5, throwingCodec, { retryMs: 10, onWriteError: (_n, _e, attempt) => reported.push(attempt) });
  prunedStorage.setItem(NAME, { state: workspace(1), version: 0 });
  await sleep(80);
  assert.equal(pruning.writes, 1, 'una sola escritura: el valor ya está guardado');
  assert.deepEqual(reported, [], 'no es un fallo de escritura');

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

  // 8. Con el códec de imágenes (logos en propuestas, versiones, cola de borrado y el archivo de otra organización),
  //    una edición tampoco vuelve a serializar los contenedores sin cambios: el códec conserva su copia colapsada.
  const withLogo = (p: ReturnType<typeof project>) => ({ ...p, customization: { ...(p as { customization?: object }).customization, coverLogoBase64: logo } });
  const heavy = {
    ...workspace(0),
    projects: Array.from({ length: 40 }, (_, i) => withLogo(project(i))),
    snapshotsByProject: Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`p-${i}`, [1, 2, 3].map((v) => ({ id: `s-${i}-${v}`, data: withLogo(project(i, `versión ${v}`)) }))])),
    projectDeletionQueue: [{ id: 'p-gone', scope: 'org-a', project: withLogo(project(77)) }],
    organizationWorkspaces: { 'https://incremental.example.invalid|org-b': { projects: Array.from({ length: 40 }, (_, i) => withLogo(project(200 + i))) } },
  };
  const codecBacking = memory();
  const codecAssets = createPersistedDocumentAssets({ hash: async (text) => sha(text) });
  const codecStorage = createDeferredJSONStorage<any>(() => codecBacking, 5, codecAssets);
  codecStorage.setItem(NAME, { state: heavy, version: 0 });
  codecStorage.flush();
  await codecAssets.settled();
  codecStorage.rewrite(NAME, { state: heavy, version: 0 }); // ya con los hashes: imágenes colapsadas
  codecStorage.flush();
  const stored = codecBacking.map.get(NAME)!;
  assert.ok(!stored.includes(logo) && stored.includes('asset:sha256:'), 'las imágenes van en la clave de activos');
  let serializedBytes = 0;
  JSON.stringify = ((...args: Parameters<typeof JSON.stringify>) => { const out = stringify(...args); if (typeof out === 'string' && args[0] && typeof args[0] === 'object') serializedBytes += out.length; return out; }) as typeof JSON.stringify;
  let editedBytes = 0;
  try {
    const edited = { ...heavy, projects: heavy.projects.map((p, i) => (i === 3 ? { ...p, client: { ...p.client, name: 'editada con logo' } } : p)) };
    codecStorage.setItem(NAME, { state: edited, version: 0 });
    codecStorage.flush();
    editedBytes = stringify(JSON.parse(codecBacking.map.get(NAME)!).state.projects[3]).length;
  } finally {
    JSON.stringify = stringify;
  }
  const total = codecBacking.map.get(NAME)!.length;
  assert.ok(serializedBytes <= editedBytes * 2, `con imágenes, una edición serializa ~la propuesta editada (${serializedBytes} B de ${total} B; propuesta ${editedBytes} B)`);
  assert.equal(JSON.parse(codecBacking.map.get(NAME)!).state.projects[3].client.name, 'editada con logo');

  // 9. Al reabrir, la hidratación (hydrateSimulationStore) migra en sitio los archivos de otras organizaciones justo
  //    después de leerlos (pliego tarifario, ajustes, precios). La primera escritura debe guardar esa versión migrada,
  //    no una copia colapsada durante la lectura.
  const reopenBacking = memory();
  const archived = { 'https://incremental.example.invalid|org-b': { projects: [withLogo(project(300))], tariffMatrix: { version: 'fábrica anterior' } } };
  const seeded = { ...workspace(1), organizationWorkspaces: archived };
  const seedAssets = createPersistedDocumentAssets({ hash: async (text) => sha(text) });
  const seedStorage = createDeferredJSONStorage<any>(() => reopenBacking, 5, seedAssets);
  seedStorage.setItem(NAME, { state: seeded, version: 0 });
  seedStorage.flush();
  await seedAssets.settled();
  seedStorage.rewrite(NAME, { state: seeded, version: 0 });
  seedStorage.flush();
  assert.ok(!reopenBacking.map.get(NAME)!.includes(logo), 'el archivo de la otra organización quedó con la imagen colapsada');
  const afterReopen = createDeferredJSONStorage<any>(() => reopenBacking, 5, createPersistedDocumentAssets({ hash: async (text) => sha(text) }));
  const reloaded = afterReopen.getItem(NAME) as { state: any; version: number };
  for (const archive of Object.values(reloaded.state.organizationWorkspaces) as any[]) archive.tariffMatrix = { version: 'vigente' };
  afterReopen.setItem(NAME, { ...reloaded, state: { ...reloaded.state, activeView: 'dashboard' } });
  afterReopen.flush();
  const rewritten = createDeferredJSONStorage<any>(() => reopenBacking, 5, createPersistedDocumentAssets({ hash: async (text) => sha(text) })).getItem(NAME) as { state: any };
  const reread = rewritten.state.organizationWorkspaces['https://incremental.example.invalid|org-b'];
  assert.deepEqual(reread.tariffMatrix, { version: 'vigente' }, 'se guarda el archivo migrado al hidratar, no la copia leída');
  assert.equal(reread.projects[0].customization.coverLogoBase64, logo, 'y conserva su imagen');
}

run()
  .then(() => console.log('Guardado local incremental: texto idéntico, una propuesta por edición y sin pérdidas ante fallos.'))
  .catch((error) => { console.error(error); process.exitCode = 1; });
