import assert from 'node:assert/strict';
import { useSimulationStore as store } from '../store/useSimulationStore';
import { BENCHMARK_PROJECT } from '../engine/referenceCase';
import { DEFAULT_FEATURE_SETTINGS } from '../../shared/applicationFeatures';
import type { ProjectFolder, ProjectSimulation, SyncSettings } from '../types';
import { serializeSimulationStore } from '../store/persistence/serializeSimulationStore';
import { hiddenFolderIdSet, isProjectInFolderView } from '../utils/folderVisibility';
import { section, finish } from './support/testKitA';

await section('FolderHeldProposals', async () => {
  const serverUrl = 'https://held-folders.invalid';
  const stamp = '2026-12-01T12:00:00.000Z';
  const ana = { id: 'u-ana', name: 'Ana', email: 'ana@example.invalid', role: 'ADMIN' as const, organizationId: 'org' };
  const json = (body: unknown, status = 200) => Response.json(body, { status });
  const folder = (extra: Partial<ProjectFolder> = {}): ProjectFolder => ({
    id: 'f-1', name: 'Licitaciones', color: '#10b981', description: '', hideFromGeneral: false, visibility: 'public', organizationId: 'org',
    createdAt: stamp, createdBy: 'Eva', createdById: 'u-eva', version: 1, baseVersion: 1, ...extra,
  });
  // ── Servidor sintético ───────────────────────────────────────────────────────────────────────────────────────────────
  let serverFolders: ProjectFolder[] = [];
  let deletedFolders: string[] = [];
  let pulls = 0;
  const pushed: { id: string; folderId?: string }[][] = [];
  const folderWrites: string[] = [];
  /** Se ejecuta al llegar la descarga de propuestas: después de la pasada de carpetas y antes del envío. */
  let duringPull: (() => void) | null = null;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const { pathname: path } = new URL(String(input)), method = init?.method ?? 'GET';
    const list = { success: true, deletedIds: [], serverTimestamp: stamp };
    if (path === '/api/folders') return json({ ...list, folders: serverFolders, deletedIds: deletedFolders });
    if (path.startsWith('/api/folders/')) {
      folderWrites.push(`${method} ${path}`);
      if (method !== 'PUT') return json({ error: 'No permitido' }, 403);
      const saved = { ...JSON.parse(String(init?.body)), version: 1, baseVersion: 1 };
      serverFolders = [...serverFolders.filter((f) => f.id !== saved.id), saved];
      return json({ success: true, folder: saved });
    }
    if (path === '/api/sync/pull') { pulls++; duringPull?.(); duringPull = null; return json({ ...list, projects: [], count: 0 }); }
    if (path === '/api/sync/push') {
      const projects = JSON.parse(String(init?.body)).projects as ProjectSimulation[];
      pushed.push(projects.map((p) => ({ id: p.id, folderId: p.folderId })));
      return json({ success: true, serverTimestamp: stamp, results: projects.map((p) => ({ id: p.id, status: 'updated', version: 2, project: { ...p, version: 2, baseVersion: 2 } })) });
    }
    if (path === '/api/organization/features') return json({ organizationId: 'org', version: 1, settings: DEFAULT_FEATURE_SETTINGS });
    if (path === '/api/organization/profile') return json({ success: true, organizationId: 'org', version: 1, profile: { name: 'Empresa' } });
    if (path === '/api/tariffs') return json({ success: true, matrix: null });
    return json({ ...list, clients: [], quotations: [], templates: [], signatures: [], items: [], prices: {}, keys: {} });
  }) as typeof fetch;
  const initial = store.getState();
  const api = () => store.getState();
  type Seed = { folders?: ProjectFolder[]; folderChanges?: unknown; folderDeletionQueue?: unknown; autoSync?: boolean; role?: 'ADMIN' | 'EDITOR' | 'LECTOR' };
  function begin({ folders = [folder()], folderChanges = {}, folderDeletionQueue = [], autoSync = false, role = 'ADMIN' }: Seed) {
    api().setSyncSettings({ autoSyncEnabled: false });
    store.setState(initial, true);
    serverFolders = [folder()]; deletedFolders = []; pulls = 0; pushed.length = 0; folderWrites.length = 0; duringPull = null;
    api().setSyncSettings({ serverUrl, authToken: 'synthetic', currentUser: { ...ana, role }, autoSyncEnabled: false, lastSyncTimestamp: null });
    store.setState({
      folders, folderChanges, folderDeletionQueue,
      projects: [{ ...structuredClone(BENCHMARK_PROJECT), id: 'p-1', folderId: 'f-1', organizationId: 'org', syncServerUrl: serverUrl, version: 1, baseVersion: 1, syncStatus: 'pending' }],
    } as never);
    store.setState((s) => ({ syncSettings: { ...s.syncSettings, autoSyncEnabled: autoSync } })); // sin lanzar una pasada aparte
  }
  const project = () => api().projects.find((p) => p.id === 'p-1')!;
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const eva = (extra: object) => ({ 'f-1': { revision: 'r-eva', ownerId: 'u-eva', baseVersion: 1, ...extra } });
  const failed: string[] = [];
  async function check(name: string, run: () => Promise<void> | void) {
    try { await run(); } catch (error) { failed.push(`✗ ${name}\n    ${(error as Error).message.split('\n').slice(0, 14).join('\n    ')}`); }
  }
  // ── 1. Carpeta que el servidor ya conoce ─────────────────────────────────────────────────────────────────────────────
  for (const [name, changes] of [
    ['con un conflicto de otra cuenta', eva({ serverFolder: folder({ name: 'Servidor', version: 2, baseVersion: 2 }) })],
    ['con una edición de otra cuenta todavía sin conflicto', eva({})], ['creada por otra cuenta y ya en el servidor, con el recibo perdido y otro nombre', eva({ baseVersion: 0 })],
    ['creada por otra cuenta y ya en el servidor, en conflicto', eva({ baseVersion: 0, serverFolder: folder() })],
  ] as const)
    await check(`la propuesta de una carpeta ${name} sube y la cola ajena se conserva`, async () => {
      begin({ folders: [folder({ name: 'De Eva' })], folderChanges: changes, autoSync: true });
      const result = await api().syncProjectsWithServer();
      assert.deepEqual(pushed, [[{ id: 'p-1', folderId: 'f-1' }]]);
      assert.equal(project().syncStatus, 'synced');
      assert.deepEqual(result, { success: true, message: 'Sincronización completada.' });
      assert.deepEqual([api().folderChanges['f-1'].ownerId, api().folderChanges['f-1'].revision, api().folders[0].name], ['u-eva', 'r-eva', 'De Eva']);
      assert.deepEqual(folderWrites, [], 'lo de Eva no se publica con la sesión de Ana');
      await wait(1800);
      assert.equal(pulls, 1, 'sin vueltas de más');
    });
  await check('el conflicto propio de una carpeta tampoco retiene sus propuestas', async () => {
    begin({ folderChanges: { 'f-1': { revision: 'r', ownerId: 'u-ana', baseVersion: 1, serverFolder: folder({ version: 2 }) } } });
    const result = await api().syncProjectsWithServer();
    assert.equal(project().syncStatus, 'synced');
    assert.equal(result.success, false, 'el conflicto de carpeta se sigue avisando');
    assert.match(result.message, /carpetas pendientes/);
  });
  await check('alta de otra cuenta con el recibo perdido y el mismo contenido: el recibo se recupera', async () => {
    begin({ folderChanges: eva({ baseVersion: 0 }) });
    await api().syncFoldersWithServer();
    assert.deepEqual(api().folderChanges, {});
  });
  // ── 2 y 3. Retenidas: se dice y no hay bucle ─────────────────────────────────────────────────────────────────────────
  for (const [name, seed, reason] of ([
    ['creada por otra cuenta y aún sin subir', { folders: [folder({ version: undefined, baseVersion: 0 })], folderChanges: eva({ baseVersion: 0 }) }, /1 propuesta\(s\) sin subir:.*otra cuenta.*aún no está en el servidor.*otra carpeta/],
    ['con un borrado de otra cuenta en cola', { folders: [], folderDeletionQueue: [{ id: 'f-1', ownerId: 'u-eva', baseVersion: 1 }] }, /1 propuesta\(s\) sin subir:.*otra cuenta.*eliminó.*otra carpeta/],
  ] satisfies [string, Seed, RegExp][]))
    await check(`carpeta ${name}: la propuesta se retiene, se dice por qué y no hay bucle`, async () => {
      begin({ ...seed, autoSync: true });
      if (name.startsWith('creada')) serverFolders = [];
      const result = await api().syncProjectsWithServer();
      assert.deepEqual([pushed, project().syncStatus], [[], 'pending']);
      assert.equal(result.success, false, 'no se anuncia como completada');
      assert.match(result.message, reason);
      assert.equal(api().syncFeedbackMessage, result.message);
      const before = pulls;
      await wait(3500); // el relanzamiento espera 1,5 s: aquí cabrían dos vueltas
      assert.equal(pulls - before, 0, 'la sincronización automática no se relanza sola');
      // Salida que ofrece el mensaje: moverla a otra carpeta (o sacarla) la sube.
      store.setState((s) => ({ syncSettings: { ...s.syncSettings, autoSyncEnabled: false } }));
      api().moveProjectToFolder('p-1', null);
      assert.equal((await api().syncProjectsWithServer()).success, true);
      assert.deepEqual(pushed, [[{ id: 'p-1', folderId: undefined }]]);
    });
  await check('una propuesta retenida no impide relanzar por otra que sí puede salir', async () => {
    begin({ folders: [folder({ version: undefined, baseVersion: 0 })], folderChanges: eva({ baseVersion: 0 }), autoSync: true });
    serverFolders = [];
    // Otra propuesta entra en la cola después del envío: durante la empresa, el catálogo…
    const push = api().syncOrganizationCompanyProfile;
    let added = false;
    store.setState({ syncOrganizationCompanyProfile: (async (...args: []) => {
      if (!added) { added = true; store.setState((s) => ({ projects: [...s.projects, { ...s.projects[0], id: 'p-2', folderId: undefined }] })); }
      return push(...args);
    }) as never });
    await api().syncProjectsWithServer();
    assert.deepEqual(pushed, []);
    await wait(3500);
    assert.deepEqual(pushed, [[{ id: 'p-2', folderId: undefined }]]);
    assert.equal(pulls, 2, 'una sola vuelta más');
  });
  await check('carpeta propia creada a mitad de la pasada: se relanza una vez y la propuesta sube', async () => {
    begin({ autoSync: true });
    duringPull = () => {
      store.setState((s) => ({
        folders: [...s.folders, folder({ id: 'f-nueva', createdById: 'u-ana', version: undefined, baseVersion: 0 })],
        folderChanges: { 'f-nueva': { revision: 'n', ownerId: 'u-ana', baseVersion: 0 } }, projects: s.projects.map((p) => ({ ...p, folderId: 'f-nueva' })),
      }));
    };
    await api().syncProjectsWithServer();
    assert.deepEqual(pushed, [], 'primero la carpeta');
    await wait(3500);
    assert.deepEqual(folderWrites, ['PUT /api/folders/f-nueva']);
    assert.deepEqual(pushed, [[{ id: 'p-1', folderId: 'f-nueva' }]]);
    assert.equal(pulls, 2);
  });
  await check('una cuenta de solo lectura con propuestas pendientes tampoco da vueltas', async () => {
    begin({ role: 'LECTOR', autoSync: true });
    await api().syncProjectsWithServer();
    await wait(1800);
    assert.deepEqual([pushed, pulls], [[], 1]);
  });
  // ── 4. Descartar los cambios de otra cuenta (solo ADMIN) ─────────────────────────────────────────────────────────────
  for (const [name, conflict] of [['cambiada', { serverFolder: folder({ name: 'Servidor', version: 2, baseVersion: 2 }) }], ['borrada', { serverDeleted: true }]] as const)
    await check(`un ADMIN descarta el conflicto de otra cuenta (carpeta ${name} en el servidor)`, async () => {
      const seed = { folders: [folder({ name: 'De Eva' })], folderChanges: eva(conflict) };
      begin({ ...seed, role: 'EDITOR' });
      api().resolveFolderConflict('f-1', 'discard_foreign');
      assert.ok(api().folderChanges['f-1'], 'un EDITOR no puede');
      store.setState((s) => ({ syncSettings: { ...s.syncSettings, currentUser: null } }));
      api().resolveFolderConflict('f-1', 'discard_foreign');
      assert.ok(api().folderChanges['f-1'], 'sin sesión tampoco');
      begin(seed);
      api().resolveFolderConflict('f-1', 'keep_local');
      api().resolveFolderConflict('f-1', 'accept_server');
      assert.ok(api().folderChanges['f-1'], 'ni se resuelve como si fuera propio');
      api().resolveFolderConflict('f-1', 'discard_foreign');
      assert.deepEqual(api().folderChanges, {});
      assert.deepEqual(api().folders.map((f) => f.name), name === 'borrada' ? [] : ['Servidor']);
      assert.equal(project().folderId, name === 'borrada' ? undefined : 'f-1', 'la propuesta se conserva');
      assert.equal(project().syncStatus, 'pending');
      if (name === 'cambiada') { api().updateFolder('f-1', { name: 'De Ana' }); assert.equal(api().folders[0].name, 'De Ana', 'ya se puede editar'); }
    });
  await check('descartar lo ajeno exige un conflicto ajeno: no toca lo propio ni una edición sin conflicto', () => {
    for (const changes of [eva({}), { 'f-1': { revision: 'r', ownerId: 'u-ana', baseVersion: 1, serverFolder: folder({ version: 2 }) } }]) {
      begin({ folderChanges: changes });
      api().resolveFolderConflict('f-1', 'discard_foreign');
      assert.deepEqual(api().folderChanges, changes);
    }
  });
  store.setState(initial, true);
  if (failed.length) throw new Error(`${failed.join('\n')}\n${failed.length} caso(s) fallan.`);
});

await section('FolderReceiptRecovery', async () => {
  // A folder receipt (recovered from identical content, or from a successful PUT) is installed with the
  // change it clears: a later PUT that throws in the same pass cannot leave a stale version behind.
  const serverUrl = 'https://folder-receipts.invalid';
  const user = { id: 'owner', name: 'QA', email: 'qa@example.invalid', role: 'ADMIN' as const, organizationId: 'qa-org' };
  const original = store.getState();
  const originalFetch = globalThis.fetch;
  const remote = new Map<string, ProjectFolder>();
  let failFor: string | null = null;
  const json = (value: unknown, status = 200) => Response.json(value, { status });
  try {
    globalThis.fetch = async (input, init) => {
      const url = String(input);
      assert.ok(url.startsWith(serverUrl), 'Only synthetic transport');
      if (url.endsWith('/api/folders')) return json({ success: true, folders: [...remote.values()], deletedIds: [] });
      const id = decodeURIComponent(url.split('/api/folders/')[1].split('?')[0]);
      assert.equal(init?.method, 'PUT');
      assert.ok(!(id === failFor), 'Conexión interrumpida');
      const body = JSON.parse(String(init?.body));
      const current = remote.get(id);
      if (body.baseVersion !== (current?.version ?? 0)) return json({ error: 'conflicto', folder: current ?? null }, 409);
      const version = (current?.version ?? 0) + 1;
      const saved: ProjectFolder = { ...body, version, baseVersion: version, updatedAt: '2026-10-02T00:00:00.000Z' };
      remote.set(id, saved);
      return json({ success: true, folder: saved });
    };
    store.getState().setSyncSettings({ serverUrl, currentUser: user, authToken: 'synthetic', autoSyncEnabled: false, lastSyncTimestamp: null });
    for (const lostReceipt of [true, false]) {
      remote.clear();
      store.setState({ folders: [], folderChanges: {}, folderDeletionQueue: [] });
      const first = store.getState().createFolder(lostReceipt ? 'Recibo perdido' : 'PUT exitoso')!;
      const second = store.getState().createFolder('Falla después')!;
      assert.ok(first && second);
      if (lostReceipt) remote.set(first.id, { ...first, version: 1, baseVersion: 1, updatedAt: '2026-10-02T00:00:00.000Z' });
      failFor = second.id;
      assert.equal((await store.getState().syncFoldersWithServer()).success, false);
      failFor = null;
      const installed = store.getState().folders.find((f) => f.id === first.id)!;
      assert.equal(installed.version, 1, 'The acknowledged folder carries the server version');
      assert.equal(installed.baseVersion, 1);
      assert.equal(installed.updatedAt, '2026-10-02T00:00:00.000Z');
      assert.equal(store.getState().folderChanges[first.id], undefined);
      store.getState().updateFolder(first.id, { description: 'Editada' });
      assert.equal(store.getState().folderChanges[first.id].baseVersion, 1);
      assert.equal((await store.getState().syncFoldersWithServer()).success, true, 'No CAS conflict against its own write');
      assert.equal(remote.get(first.id)!.version, 2);
      assert.equal(remote.get(first.id)!.description, 'Editada');
    }
  } finally {
    globalThis.fetch = originalFetch;
    store.setState(original, true);
  }
});

await section('FolderSharing', async () => {
  const serverUrl = "https://folders-qa.invalid";
  const session = (id: string, organizationId = "qa-org"): SyncSettings => ({
    serverUrl, authToken: "synthetic-token", autoSyncEnabled: false, lastSyncTimestamp: null,
    currentUser: { id, name: id, email: `${id}@example.test`, role: "ADMIN", organizationId },
  });
  const folder = (
    id: string,
    visibility: "public" | "private" = "public",
    owner = "owner",
  ): ProjectFolder => ({
    id, name: id, visibility, createdById: owner, organizationId: "qa-org", color: "#10b981", description: "", createdAt: new Date().toISOString(), version: 1, baseVersion: 1,
  });
  const json = (value: unknown) => new Response(JSON.stringify(value), { status: 200, headers: { "Content-Type": "application/json" } });
  function hideFromGeneralScenario() {
    const normal = store.getState().createFolder("Abierta", "#10b981", "", false);
    const hidden = store.getState().createFolder("Confidencial", "#8b5cf6", "", true);
    assert.ok(normal && hidden);
    assert.equal(normal.hideFromGeneral, false);
    assert.equal(hidden.hideFromGeneral, true);
    store.getState().updateFolder(hidden.id, { hideFromGeneral: false });
    assert.equal(store.getState().folders.find((f) => f.id === hidden.id)?.hideFromGeneral, false);
    store.getState().updateFolder(hidden.id, { hideFromGeneral: true });
    const hiddenIds = hiddenFolderIdSet(store.getState().folders);
    assert.deepEqual([...hiddenIds], [hidden.id]);
    assert.equal(isProjectInFolderView({ folderId: undefined }, hiddenIds), true);
    assert.equal(isProjectInFolderView({ folderId: normal.id }, hiddenIds), true);
    assert.equal(isProjectInFolderView({ folderId: hidden.id }, hiddenIds), false);
    assert.equal(isProjectInFolderView({ folderId: hidden.id }, hiddenIds, hidden.id), true);
    assert.equal(isProjectInFolderView({ folderId: normal.id }, hiddenIds, hidden.id), false);
    store.getState().deleteFolder(normal.id);
    store.getState().deleteFolder(hidden.id);
  }
  async function run() {
    hideFromGeneralScenario();
    const originalFetch = globalThis.fetch;
    try {
      globalThis.fetch = async () => {
        throw new Error("Real network forbidden");
      };
      store.getState().setSyncSettings(session("owner"));
      store.setState({ folders: [], folderChanges: {}, folderDeletionQueue: [] });
      const publicFolder = store.getState().createFolder("Pública")!;
      const privateFolder = store.getState().createFolder("Privada", "#10b981", "", false, "private")!;
      assert.equal(publicFolder.visibility, "public");
      assert.equal(privateFolder.createdById, "owner");
      const serialized = serializeSimulationStore(store.getState());
      assert.ok(serialized.folderChanges[publicFolder.id]);
      assert.equal(serialized.folderChanges[privateFolder.id].ownerId, "owner");
      store.setState((s) => ({ folders: [...s.folders, folder("ya-sincronizada")] }));
      store.getState().setSyncSettings(session("member"));
      assert.ok(store.getState().folders.some((f) => f.id === "ya-sincronizada"));
      // Lo que la otra cuenta dejó sin sincronizar es suyo aunque la carpeta sea pública (accountHandover.ts).
      assert.ok(!store.getState().folders.some((f) => f.id === publicFolder.id));
      assert.deepEqual(store.getState().folderChanges, {});
      assert.ok(!store.getState().folders.some((f) => f.id === privateFolder.id));
      store.getState().setSyncSettings(session("owner"));
      assert.ok(store.getState().folders.some((f) => f.id === privateFolder.id));
      store.getState().setSyncSettings(session("owner", "foreign-org"));
      assert.equal(store.getState().folders.length, 0);
      store.getState().setSyncSettings(session("owner"));
      assert.ok(store.getState().folders.some((f) => f.id === publicFolder.id));
      // An authoritative snapshot removes a folder made private by another member.
      store.setState({ folders: [folder("previously-public")], folderChanges: {}, folderDeletionQueue: [] });
      globalThis.fetch = async () => json({ success: true, folders: [], deletedIds: [] });
      assert.equal((await store.getState().syncFoldersWithServer()).success, true);
      assert.equal(store.getState().folders.length, 0);
      // A delayed response from a previous account cannot restore its private folder.
      store.setState({ folders: [], folderChanges: {}, folderDeletionQueue: [] });
      let release!: (value: Response) => void;
      globalThis.fetch = async () =>
        new Promise((resolve) => {
          release = resolve;
        });
      const pending = store.getState().syncFoldersWithServer();
      while (!release) await new Promise((resolve) => setTimeout(resolve, 0));
      store.getState().setSyncSettings(session("member"));
      release(json({ success: true, folders: [folder("stale-private", "private")], deletedIds: [] }));
      assert.equal((await pending).success, false);
      assert.ok(!store.getState().folders.some((f) => f.id === "stale-private"));
      // Tombstones beat a pending edit and cannot be republished automatically.
      store.setState({ folders: [folder("retired")], folderChanges: { retired: { revision: "edit", ownerId: "member", baseVersion: 1 } }, folderDeletionQueue: [] });
      let puts = 0;
      globalThis.fetch = async (_url, init) => {
        if (init?.method === "PUT") {
          puts++;
          return new Response(JSON.stringify({ error: "deleted" }), { status: 409 });
        }
        return json({ success: true, folders: [], deletedIds: ["retired"] });
      };
      await store.getState().syncFoldersWithServer();
      assert.equal(store.getState().folders.length, 1, "The edit stays as a deletion conflict");
      assert.equal(store.getState().folderChanges.retired.serverDeleted, true);
      await store.getState().syncFoldersWithServer();
      assert.equal(puts, 0);
      store.getState().resolveFolderConflict("retired", "accept_server");
      assert.equal(store.getState().folders.length, 0);
      assert.equal(store.getState().folderChanges.retired, undefined);
      // CAS conflicts preserve local edits until the user explicitly accepts/rebases.
      store.setState({ folders: [folder("conflicted")], folderChanges: { conflicted: { revision: "local-edit", ownerId: "member", baseVersion: 1 } }, folderDeletionQueue: [] });
      globalThis.fetch = async (_url, init) =>
        init?.method === "PUT"
          ? new Response(JSON.stringify({ folder: { ...folder("conflicted"), name: "Servidor", version: 2, baseVersion: 2 } }), { status: 409 })
          : json({ success: true, folders: [{ ...folder("conflicted"), name: "Servidor", version: 2, baseVersion: 2 }], deletedIds: [] });
      assert.equal((await store.getState().syncFoldersWithServer()).success, false);
      assert.equal(store.getState().folders[0].name, "conflicted");
      assert.equal(store.getState().folderChanges.conflicted.serverFolder?.name, "Servidor");
      store.getState().resolveFolderConflict("conflicted", "keep_local");
      assert.equal(store.getState().folderChanges.conflicted.baseVersion, 2);
      assert.equal(store.getState().folderChanges.conflicted.serverFolder, undefined);
      await store.getState().syncFoldersWithServer();
      store.getState().resolveFolderConflict("conflicted", "accept_server");
      assert.equal(store.getState().folders[0].name, "Servidor");
      assert.equal(store.getState().folderChanges.conflicted, undefined);
      // Delete during a creation PUT uses the acknowledged version when retrying.
      store.setState({ folders: [], folderChanges: {}, folderDeletionQueue: [] });
      const racing = store.getState().createFolder("Pendiente")!;
      let remoteFolder: ProjectFolder | null = null, releasePut!: () => void;
      let deleteVersion: string | null = null;
      globalThis.fetch = async (url, init) => {
        if (init?.method === "PUT") {
          await new Promise<void>((resolve) => {
            releasePut = resolve;
          });
          remoteFolder = { ...racing, version: 1, baseVersion: 1 };
          return json({ success: true, folder: remoteFolder });
        }
        if (init?.method === "DELETE") {
          deleteVersion = new URL(String(url)).searchParams.get("baseVersion");
          remoteFolder = null;
          return json({ success: true });
        }
        return json({ success: true, folders: remoteFolder ? [remoteFolder] : [], deletedIds: [] });
      };
      const creating = store.getState().syncFoldersWithServer();
      while (!releasePut) await new Promise((resolve) => setTimeout(resolve, 0));
      store.getState().deleteFolder(racing.id);
      releasePut();
      await creating;
      assert.equal(store.getState().folderDeletionQueue[0].baseVersion, 1);
      await store.getState().syncFoldersWithServer();
      assert.equal(deleteVersion, "1");
      assert.equal(store.getState().folderDeletionQueue.length, 0);
      // Auto-sync drains an edit received while the original PUT is still running.
      store.setState({ folders: [], folderChanges: {}, folderDeletionQueue: [] });
      const editing = store.getState().createFolder("Primera edición")!;
      store.setState((state) => ({ syncSettings: { ...state.syncSettings, autoSyncEnabled: true } }));
      let persisted: ProjectFolder | null = null, releaseEdit!: () => void, putCount = 0;
      globalThis.fetch = async (_url, init) => {
        if (init?.method === "PUT") {
          const data = JSON.parse(String(init.body));
          putCount++;
          if (putCount === 1)
            await new Promise<void>((resolve) => {
              releaseEdit = resolve;
            });
          persisted = { ...data, version: putCount, baseVersion: putCount };
          return json({ success: true, folder: persisted });
        }
        return json({ success: true, folders: persisted ? [persisted] : [], deletedIds: [] });
      };
      const firstEdit = store.getState().syncFoldersWithServer();
      while (!releaseEdit) await new Promise((resolve) => setTimeout(resolve, 0));
      store.getState().updateFolder(editing.id, { name: "Edición más reciente" });
      releaseEdit();
      await firstEdit;
      for (let i = 0; i < 100 && store.getState().folderChanges[editing.id]; i++)
        await new Promise((resolve) => setTimeout(resolve, 1));
      assert.equal(putCount, 2);
      assert.equal(store.getState().folderChanges[editing.id], undefined);
      assert.equal(store.getState().folders[0].name, "Edición más reciente");
    } finally {
      globalThis.fetch = originalFetch;
    }
  }
  await run();
});

finish();
