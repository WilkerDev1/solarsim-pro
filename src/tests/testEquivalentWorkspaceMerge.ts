/**
 * Dos espacios de la MISMA organización abiertos con la URL del servidor escrita de dos formas (hasta la 2.17.1 el
 * servidor se podía editar en Electron): al fijar el servidor se fusionan sin perder trabajo pendiente.
 *
 * `persist` real del store, formato 2.17.1 y puente de Electron. Cada caso comprueba lo que queda tras el primer
 * arranque, tras un SEGUNDO arranque desde lo que se escribió en disco y tras la validación de la sesión (`/me`), que es
 * cuando antes se borraba el archivo de la otra forma.
 */
import assert from 'node:assert/strict';
import { flushSimulationStorePersistence, useSimulationStore as store } from '../store/useSimulationStore';
import { serializeSimulationStore } from '../store/persistence/serializeSimulationStore';
import { persistedAssetsKey } from '../store/persistence/persistedDocumentAssets';
import { emptyWorkspace, type OrganizationWorkspace } from '../store/sync/organizationWorkspace';
import { mergeEquivalentWorkspaces } from '../store/sync/workspaceMerge';
import { bootstrapForSignIn } from '../features/session/accessBootstrap';
import { featureScope } from '../../shared/applicationFeatures';
import { cleanClientName } from '../../shared/proposalPresentation';
import { emptyQuotationContent } from '../../shared/quotations';
import { BENCHMARK_PROJECT } from '../engine/referenceCase';
import type { ProjectSimulation, SyncSettings } from '../types';

const STORAGE_KEY = 'solarsim-pro-storage';
const PINNED = 'https://solarsim.electsun.net';
const VARIANT = 'https://SolarSim.electsun.net';
const PORT = 'https://solarsim.electsun.net:443';
const ORG = 'org-qa-fusion';
const SCOPE = featureScope(PINNED, ORG);
const VSCOPE = featureScope(VARIANT, ORG);
const PSCOPE = featureScope(PORT, ORG);
const stamp = '2026-12-01T12:00:00.000Z';
const later = '2026-12-05T12:00:00.000Z';
const user = { id: 'u-qa', name: 'Rafael QA', email: 'rafael@example.invalid', role: 'ADMIN' as const, organizationId: ORG, organizationName: 'QA' };
type State = ReturnType<typeof store.getState>;
type Status = NonNullable<ProjectSimulation['syncStatus']>;

function project(id: string, server: string, syncStatus: Status, name = id, extra: Partial<ProjectSimulation> = {}): ProjectSimulation {
  const base = structuredClone(BENCHMARK_PROJECT) as ProjectSimulation;
  return { ...base, id, createdAt: stamp, updatedAt: stamp, lastModifiedAt: stamp, client: { ...base.client, name, projectId: 'SP-2026-010', quoteNumber: 'C-0010' }, organizationId: ORG, syncServerUrl: server, version: 3, baseVersion: 3, isDeleted: false, syncStatus, ...extra };
}
const sync = (partial: Partial<SyncSettings>): SyncSettings => ({ serverUrl: PINNED, autoSyncEnabled: false, lastSyncTimestamp: null, authToken: null, currentUser: null, ...partial });
const session = (serverUrl: string) => sync({ serverUrl, authToken: 'token-qa', currentUser: user });
/** Archivo de espacio con la forma completa que escribe la 2.17.1. */
const archive = (partial: Record<string, unknown>) => ({ ...JSON.parse(JSON.stringify(emptyWorkspace())), ...partial });
const ids = (items: readonly { id: string }[] | undefined) => (items ?? []).map((item) => item.id).sort();

const initial = store.getState();
const realFetch = globalThis.fetch;
const g = globalThis as { window?: unknown };
const bridge = () => ({ location: { origin: 'file://', pathname: '/index.html' }, electronAPI: { checkForUpdates: async () => ({ success: true }) } });

async function boot(files: Record<string, string>): Promise<State> {
  store.setState(initial, true);
  flushSimulationStorePersistence();
  localStorage.clear();
  for (const [key, value] of Object.entries(files)) localStorage.setItem(key, value);
  g.window = bridge();
  try { await store.persist.rehydrate(); } finally { delete g.window; }
  return store.getState();
}
const first = (state: Record<string, unknown>) => boot({ [STORAGE_KEY]: JSON.stringify({ state: { sidebarTheme: 'light', activeView: 'dashboard', ...state }, version: 0 }) });
/** Cierra la app (lo pendiente se escribe) y vuelve a abrirla desde el disco. */
async function restart(): Promise<State> {
  assert.equal(flushSimulationStorePersistence(), true);
  const files = Object.fromEntries([STORAGE_KEY, persistedAssetsKey(STORAGE_KEY)].flatMap((key) => { const raw = localStorage.getItem(key); return raw === null ? [] : [[key, raw]]; }));
  return boot(files);
}
async function validate(): Promise<State> {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    assert.equal(new URL(String(input)).pathname, '/api/auth/me');
    return new Response(JSON.stringify({ success: true, user }), { headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  try { assert.equal((await store.getState().validateSession()).valid, true); } finally { globalThis.fetch = realFetch; }
  return store.getState();
}
const durable = (state: State) => JSON.parse(JSON.stringify(serializeSimulationStore(state)));

try {
  // ── A. Sesión activa en la variante y archivo en la forma canónica, cada uno con su propuesta pendiente.
  for (const [active, archived] of [[VARIANT, PINNED], [PINNED, VARIANT], [PORT, VARIANT]]) {
    const label = `A (${active} activo, ${archived} archivado)`;
    const activeScope = featureScope(active, ORG);
    const archivedScope = featureScope(archived, ORG);
    const check = (state: State, when: string) => {
      const at = `${label}, ${when}`;
      assert.equal(state.workspaceScope, SCOPE, at);
      assert.equal(state.syncSettings.authToken, 'token-qa', `${at}: conserva la sesión`);
      assert.deepEqual(ids(state.projects), ['activa-pend', 'archivo-pend', 'comun'], `${at}: las dos pendientes siguen ahí`);
      for (const id of ['activa-pend', 'archivo-pend']) assert.equal(state.projects.find((p) => p.id === id)?.syncStatus, 'pending', `${at}: ${id} sigue pendiente`);
      assert.ok(state.projects.every((p) => p.syncServerUrl === PINNED), at);
      assert.deepEqual(ids(state.clients), ['cliente-activo', 'cliente-archivo'], at);
      assert.deepEqual(Object.keys(state.clientChanges), ['cliente-archivo'], `${at}: la cola de clientes del archivo`);
      assert.deepEqual(state.projectDeletionQueue.map((c) => `${c.scope}#${c.id}`), [`${SCOPE}#borrada`], at);
      assert.ok(state.snapshotsByProject['archivo-pend']?.length === 1, `${at}: historial del archivo`);
      assert.equal(state.projectSyncCursor, null, `${at}: próxima descarga completa`);
      assert.equal(state.quotationSyncCursor, null, at);
      assert.deepEqual(Object.keys(state.organizationWorkspaces), [], `${at}: nada queda en una clave inalcanzable`);
      assert.equal(state.activeProjectId, 'activa-pend', at);
      assert.deepEqual(state.accessBootstrap?.doneScopes ?? [], [], at);
    };
    let state = await first({
      syncSettings: session(active), workspaceScope: activeScope, activeProjectId: 'activa-pend',
      projects: [project('activa-pend', active, 'pending'), project('comun', active, 'synced')],
      clients: [{ id: 'cliente-activo', name: 'Activo', version: 1, createdAt: stamp }],
      projectSyncCursor: { scope: activeScope, serverTimestamp: later },
      quotationSyncCursor: { scope: activeScope, serverTimestamp: later },
      organizationWorkspaces: {
        [archivedScope]: archive({
          projects: [project('archivo-pend', archived, 'pending'), project('comun', archived, 'synced')], activeProjectId: 'archivo-pend',
          clients: [{ id: 'cliente-archivo', name: 'Archivo', createdAt: stamp }], clientChanges: { 'cliente-archivo': { revision: 'r1', ownerId: user.id, baseVersion: 0 } },
          projectDeletionQueue: [{ scope: archivedScope, id: 'borrada', baseVersion: 2 }],
          snapshotsByProject: { 'archivo-pend': [{ id: 'snap-1', projectId: 'archivo-pend', versionNumber: 1, label: 'Hito', type: 'manual', authorName: 'QA', createdAt: stamp, systemCapacityKWp: 1, netInvestmentUSD: 1, panelCount: 1, data: project('archivo-pend', archived, 'pending') }] },
          projectSyncCursor: { scope: archivedScope, serverTimestamp: stamp },
        }),
      },
    });
    check(state, 'primer arranque');
    check(await validate(), 'tras validar la sesión');
    state = await restart();
    check(state, 'segundo arranque');
    const before = durable(state);
    check(await validate(), 'segundo arranque y sesión validada');
    assert.deepEqual(durable(await restart()).projects, before.projects, `${label}: tercer arranque sin cambios`);
  }

  // ── B. Sin sesión, dos (y tres) archivos de la misma organización: ninguno gana en silencio.
  for (const serverUrl of [PINNED, VARIANT]) {
    const check = (state: State, when: string) => {
      assert.equal(state.workspaceScope, 'local', when);
      assert.deepEqual(Object.keys(state.organizationWorkspaces), [SCOPE], `${when}: un solo archivo`);
      const merged = state.organizationWorkspaces[SCOPE];
      assert.deepEqual(ids(merged.projects), ['pend-canonica', 'pend-puerto', 'pend-variante'], when);
      assert.ok(merged.projects.every((p) => p.syncStatus === 'pending' && p.syncServerUrl === PINNED), when);
      assert.equal(merged.projectSyncCursor, null, when);
    };
    const one = (id: string, server: string) => archive({ projects: [project(id, server, 'pending')], activeProjectId: id });
    const state = await first({
      syncSettings: sync({ serverUrl }), workspaceScope: 'local', projects: [],
      organizationWorkspaces: { [SCOPE]: one('pend-canonica', PINNED), [VSCOPE]: one('pend-variante', VARIANT), [PSCOPE]: one('pend-puerto', PORT) },
    });
    check(state, 'B, primer arranque');
    check(await restart(), 'B, segundo arranque');
    // Al entrar, las tres propuestas están en el espacio activo, también tras validar la sesión y reiniciar.
    store.getState().setSyncSettings({ authToken: 'token-qa', currentUser: user });
    assert.deepEqual(ids((await validate()).projects), ['pend-canonica', 'pend-puerto', 'pend-variante'], 'B, con sesión');
    assert.deepEqual(ids((await restart()).projects), ['pend-canonica', 'pend-puerto', 'pend-variante'], 'B, con sesión y reinicio');
  }

  // ── Hallazgo 2. Servidor ya canónico, o un servidor distinto: el archivo de la variante no queda inalcanzable.
  {
    const OTHER = 'org-otra-fusion';
    const otherVariant = featureScope(VARIANT, OTHER);
    const other = (id: string) => archive({ projects: [{ ...project(id, VARIANT, 'pending'), organizationId: OTHER }], activeProjectId: id, projectSyncCursor: { scope: otherVariant, serverTimestamp: stamp } });
    let state = await first({ syncSettings: session(PINNED), workspaceScope: SCOPE, projects: [project('mia', PINNED, 'synced')], projectSyncCursor: { scope: SCOPE, serverTimestamp: stamp }, organizationWorkspaces: { [otherVariant]: other('otra-pend') } });
    for (const when of ['primer arranque', 'segundo arranque']) {
      assert.deepEqual(Object.keys(state.organizationWorkspaces), [featureScope(PINNED, OTHER)], when);
      assert.deepEqual(ids(state.organizationWorkspaces[featureScope(PINNED, OTHER)].projects), ['otra-pend'], when);
      assert.deepEqual(state.organizationWorkspaces[featureScope(PINNED, OTHER)].projectSyncCursor, { scope: featureScope(PINNED, OTHER), serverTimestamp: stamp }, `${when}: sin colisión conserva el cursor`);
      assert.deepEqual(state.projectSyncCursor, { scope: SCOPE, serverTimestamp: stamp }, when);
      assert.deepEqual(state.accessBootstrap?.doneScopes, [featureScope(PINNED, OTHER)], `${when}: marcador en la forma canónica`);
      state = await restart();
    }
    const OWN = 'https://solarsim.mi-empresa.example.invalid';
    state = await first({ syncSettings: session(OWN), workspaceScope: featureScope(OWN, ORG), projects: [project('propia', OWN, 'pending')], organizationWorkspaces: { [VSCOPE]: archive({ projects: [project('pend-variante', VARIANT, 'pending')] }) } });
    assert.deepEqual(ids(state.organizationWorkspaces[featureScope(OWN, ORG)]?.projects), ['propia'], 'otro servidor: se archiva aparte, sin mezclar');
    assert.deepEqual(ids(state.organizationWorkspaces[SCOPE]?.projects), ['pend-variante']);
    assert.equal(state.organizationWorkspaces[VSCOPE], undefined);
  }

  // ── Dos archivos fusionados de los que uno completó su descarga cuentan como espacio configurado (hallazgo 5).
  {
    const OTHER = 'org-otra-fusion';
    const make = (server: string, done: boolean) => archive({ projects: [{ ...project(`p-${server.length}`, server, 'synced'), organizationId: OTHER }], projectSyncCursor: done ? { scope: featureScope(server, OTHER), serverTimestamp: stamp } : null });
    const run = async (done: boolean) => (await first({ syncSettings: session(PINNED), workspaceScope: SCOPE, projects: [], organizationWorkspaces: { [featureScope(PINNED, OTHER)]: make(PINNED, false), [featureScope(PORT, OTHER)]: make(PORT, done) } })).accessBootstrap;
    assert.equal(bootstrapForSignIn(await run(true), featureScope(PINNED, OTHER)).status, 'done');
    assert.equal(bootstrapForSignIn(await run(false), featureScope(PINNED, OTHER)).status, 'pending', 'ninguno completó su descarga');
  }

  // ── Mismo id en los dos espacios, por el camino real del store.
  {
    const build = (a: Status, b: Status) => first({
      syncSettings: session(VARIANT), workspaceScope: VSCOPE, activeProjectId: 'p',
      projects: [project('p', VARIANT, a, 'Versión activa')],
      organizationWorkspaces: { [SCOPE]: archive({ projects: [project('p', PINNED, b, 'Versión archivada')], proposalPriceLive: {}, snapshotsByProject: { p: [{ id: 's-b', projectId: 'p', versionNumber: 1, label: 'B', type: 'manual', authorName: 'QA', createdAt: stamp, systemCapacityKWp: 1, netInvestmentUSD: 1, panelCount: 1, data: project('p', PINNED, b) }] } }) },
    });
    let state = await build('synced', 'pending');
    assert.deepEqual(state.projects.map((p) => [p.client.name, p.syncStatus]), [['Versión archivada', 'pending']], 'gana la que tiene cambios sin sincronizar');
    state = await build('conflict', 'synced');
    assert.deepEqual(state.projects.map((p) => [p.client.name, p.syncStatus]), [['Versión activa', 'conflict']]);

    state = await build('pending', 'conflict');
    const check = (current: State, when: string) => {
      assert.equal(current.projects.length, 2, `${when}: se conservan las dos`);
      const original = current.projects.find((p) => p.id === 'p')!;
      const copy = current.projects.find((p) => p.id !== 'p')!;
      assert.equal(original.client.name, 'Versión activa', when);
      assert.equal(copy.client.name, 'Versión archivada (copia local)', `${when}: marca clara`);
      assert.notEqual(copy.client.projectId, original.client.projectId, `${when}: código propio`);
      assert.equal(copy.syncStatus, 'pending', when);
      assert.equal(copy.baseVersion, 0, `${when}: documento nuevo para la API`);
      assert.deepEqual(current.snapshotsByProject[copy.id].map((s) => [s.projectId, s.data.id]), [[copy.id, copy.id]], `${when}: su historial viaja con ella`);
      return copy.id;
    };
    const copyId = check(state, 'primer arranque');
    assert.equal(check(await restart(), 'segundo arranque'), copyId);
    assert.equal(check(await validate(), 'sesión validada'), copyId);
    // Repetible: si el primer guardado no llegó al disco, la segunda migración da la misma copia (no una más).
    assert.equal(check(await build('pending', 'conflict'), 'migración repetida'), copyId);
    assert.equal(cleanClientName('Versión archivada (copia local)'), 'Versión archivada', 'la marca nunca se imprime en el documento');
    // El mismo cambio hecho en los dos lados no duplica nada.
    state = await first({ syncSettings: session(VARIANT), workspaceScope: VSCOPE, projects: [project('p', VARIANT, 'pending', 'Igual')], organizationWorkspaces: { [SCOPE]: archive({ projects: [project('p', PINNED, 'pending', 'Igual', { updatedAt: later })] }) } });
    assert.deepEqual(ids(state.projects), ['p']);
  }

  // ── Carpetas privadas de otra persona: siguen ocultas y guardadas; la copia vieja del archivo activo no resucita nada.
  {
    const folder = (id: string, createdById: string) => ({ id, name: id, visibility: 'private', createdById, version: 1, baseVersion: 1, createdAt: stamp });
    const state = await first({
      syncSettings: session(VARIANT), workspaceScope: VSCOPE, projects: [project('viva', VARIANT, 'pending')], folders: [folder('mia', user.id)],
      organizationWorkspaces: {
        [VSCOPE]: archive({ projects: [project('vieja-del-activo', VARIANT, 'synced')], folders: [folder('ajena-1', 'u-otra')] }),
        [SCOPE]: archive({ projects: [project('pend-canonica', PINNED, 'pending')], folders: [folder('ajena-2', 'u-otra')] }),
      },
    });
    assert.deepEqual(ids(state.projects), ['pend-canonica', 'viva']);
    assert.deepEqual(ids(state.folders), ['mia']);
    assert.deepEqual(ids(state.organizationWorkspaces[SCOPE]?.folders), ['ajena-1', 'ajena-2', 'mia']);
  }

  // ── Todo lo demás que guarda un espacio (función pura).
  {
    const ws = (partial: Record<string, unknown>) => archive(partial) as OrganizationWorkspace;
    const change = (baseVersion = 1) => ({ revision: `r-${Math.random()}`, ownerId: user.id, baseVersion });
    const quotation = (id: string, label: string) => ({ ...emptyQuotationContent('2026-12-01', { projectLabel: label }), id, number: 'COT-2026-0001', version: 2, baseVersion: 2, createdById: user.id, createdBy: 'QA', createdAt: stamp, updatedAt: stamp });
    const template = (id: string, name: string) => ({ id, name, description: '', notes: '', paymentTerms: '', validityDays: null, isDefault: true, design: {}, version: 1, baseVersion: 1, createdById: user.id, createdBy: 'QA', createdAt: stamp, updatedAt: stamp });
    const library = (name: string) => ({ templates: { items: [template('t', name)], changes: { t: change() }, deletions: [], cursor: { scope: SCOPE, serverTimestamp: stamp } }, signatures: { items: [], changes: {}, deletions: [{ id: `firma-${name}`, baseVersion: 1 }], cursor: null } });
    const item = (name: string) => ({ id: 'eq', type: 'panel', brand: 'X', displayName: name, organizationId: ORG, syncServerUrl: PINNED, version: 1, baseVersion: 1 });
    const po = (n: number) => ({ id: `po-${n}`, scope: SCOPE, userId: user.id });
    const side = (tag: string) => ws({
      projects: [project('p', PINNED, 'pending', tag, { folderId: 'f', clientId: 'c', companyProfileId: 'comp-default-rd' })],
      folders: [{ id: 'f', name: `Carpeta ${tag}`, createdAt: stamp, version: 1 }], folderChanges: { f: change() },
      clients: [{ id: 'c', name: `Cliente ${tag}`, createdAt: stamp, version: 1 }], clientChanges: { c: change() },
      quotations: [{ ...quotation('q', `Obra ${tag}`), clientId: 'c', folderId: 'f', sourceProjectId: 'p', status: 'void' }], quotationChanges: { q: { ...change(), rejected: { revision: 'x', status: 400, error: 'x' } } },
      quotationNumberCounters: { 2026: tag === 'A' ? 4 : 9 }, quotationLibrary: library(tag), quotationSyncCursor: { scope: SCOPE, serverTimestamp: stamp }, projectSyncCursor: { scope: SCOPE, serverTimestamp: stamp },
      equipmentCatalog: [item(`Panel ${tag}`)], equipmentChanges: { eq: { scope: SCOPE, baseVersion: 1, revision: tag } },
      companies: [{ ...emptyWorkspace().companies[0], name: `Empresa ${tag}`, rncOrId: tag }], documentTemplatesByCompany: { 'comp-default-rd': { coverTitle: tag } },
      pricePending: { observations: [po(1), po(tag === 'A' ? 2 : 3)], voids: [po(tag === 'A' ? 4 : 5)] },
      genericPrices: { eq: { priceUSD: tag === 'A' ? 1 : 2, observedAt: tag === 'A' ? stamp : later, observationId: 'po-9' } },
      proposalPriceLive: { 'p|eq': `po-${tag}` },
      agentActivity: [{ id: `act-${tag}`, at: tag === 'A' ? stamp : later, source: 'app-assistant', tool: 'edit_proposal', kind: 'draft', targetType: 'project', targetId: 'p', title: tag, changes: [], status: 'applied' }],
    });
    const a = side('A'), b = side('B');
    const frozen = JSON.stringify([a, b]);
    const merged = mergeEquivalentWorkspaces(a, b, SCOPE);
    assert.equal(JSON.stringify([a, b]), frozen, 'no muta sus entradas');
    const copyOf = <T extends { id: string }>(items: T[] | undefined, id: string): T => { assert.deepEqual(items?.length, 2); return items!.find((x) => x.id !== id)!; };
    const p = copyOf(merged.projects, 'p'), f = copyOf(merged.folders, 'f'), c = copyOf(merged.clients, 'c'), q = copyOf(merged.quotations, 'q'), e = copyOf(merged.equipmentCatalog, 'eq');
    const t = copyOf(merged.quotationLibrary!.templates.items, 't'), company = copyOf(merged.companies, 'comp-default-rd');
    for (const name of [f.name, c.name, q.projectLabel, t.name, company.name, e.displayName, p.client.name]) assert.match(name, /B \(copia local\)$/);
    assert.deepEqual([p.folderId, p.clientId, p.companyProfileId], [f.id, c.id, company.id], 'la copia apunta a las copias de su espacio');
    assert.deepEqual([q.folderId, q.clientId, q.sourceProjectId], [f.id, c.id, p.id]);
    assert.deepEqual([q.number, q.version, q.status], [null, 0, 'draft'], 'cotización nueva: la API le da número');
    assert.equal(merged.quotationChanges![q.id].rejected, undefined);
    assert.equal(merged.quotationChanges!.q.rejected?.status, 400, 'el original conserva su cambio tal cual');
    for (const [changes, id] of [[merged.folderChanges, f.id], [merged.clientChanges, c.id], [merged.quotationChanges, q.id], [merged.equipmentChanges, e.id], [merged.quotationLibrary!.templates.changes, t.id]] as [Record<string, { baseVersion: number }>, string][]) {
      assert.equal(Object.keys(changes).length, 2);
      assert.equal(changes[id].baseVersion, 0, 'la copia sale como alta nueva');
    }
    assert.equal(t.isDefault, false, 'una sola predeterminada');
    assert.deepEqual(merged.quotationLibrary!.signatures.deletions.map((d) => d.id).sort(), ['firma-A', 'firma-B']);
    assert.deepEqual(merged.quotationNumberCounters, { 2026: 9 });
    assert.deepEqual([merged.projectSyncCursor, merged.quotationSyncCursor, merged.quotationLibrary!.templates.cursor], [null, null, null]);
    assert.deepEqual(ids(merged.pricePending!.observations), ['po-1', 'po-2', 'po-3']);
    assert.deepEqual(ids(merged.pricePending!.voids), ['po-4', 'po-5']);
    assert.equal(merged.genericPrices!.eq.priceUSD, 2, 'el precio genérico más reciente');
    assert.deepEqual(merged.proposalPriceLive, { 'p|eq': 'po-A', [`${p.id}|${e.id}`]: 'po-B' });
    assert.deepEqual(merged.agentActivity!.map((x) => [x.id, x.targetId]), [['act-B', p.id], ['act-A', 'p']]);
    assert.equal((merged.documentTemplatesByCompany[company.id] as unknown as { coverTitle: string }).coverTitle, 'B');
    assert.equal(merged.companies.filter((x) => x.isDefault).length, 1);
    // Repetirla sobre su resultado no cambia nada.
    const again = mergeEquivalentWorkspaces(merged, b, SCOPE);
    assert.deepEqual([ids(again.projects), ids(again.folders), ids(again.clients), ids(again.quotations), ids(again.equipmentCatalog), ids(again.companies)], [ids(merged.projects), ids(merged.folders), ids(merged.clients), ids(merged.quotations), ids(merged.equipmentCatalog), ids(merged.companies)], 'idempotente');

    // Borrado pendiente frente a la otra copia: gana el borrado si la otra no cambió; si cambió, se conserva la edición.
    const deletion = { scope: SCOPE, id: 'p', baseVersion: 3 };
    for (const order of [0, 1]) {
      const run = (status: Status) => { const pair = [ws({ projectDeletionQueue: [deletion] }), ws({ projects: [project('p', PINNED, status)] })]; return order ? mergeEquivalentWorkspaces(pair[1], pair[0], SCOPE) : mergeEquivalentWorkspaces(pair[0], pair[1], SCOPE); };
      assert.deepEqual([ids(run('synced').projects), run('synced').projectDeletionQueue.length], [[], 1]);
      assert.deepEqual([ids(run('pending').projects), run('pending').projectDeletionQueue.length], [['p'], 0]);
    }
    // Carpeta borrada en uno y propuesta editada en el otro: se conserva la propuesta, sin el enlace muerto.
    const orphan = mergeEquivalentWorkspaces(ws({ folderDeletionQueue: [{ id: 'f', baseVersion: 1 }] }), ws({ folders: [{ id: 'f', name: 'F', version: 1, createdAt: stamp }], projects: [project('p', PINNED, 'pending', 'P', { folderId: 'f' })] }), SCOPE);
    assert.deepEqual([orphan.folders.length, orphan.projects[0].folderId, orphan.projects[0].syncStatus], [0, undefined, 'pending']);
    // Sin cambios locales en ninguna: la versión más alta del servidor.
    const versions = mergeEquivalentWorkspaces(ws({ projects: [project('p', PINNED, 'synced', 'v3')] }), ws({ projects: [project('p', PINNED, 'synced', 'v7', { version: 7, baseVersion: 7 })] }), SCOPE);
    assert.equal(versions.projects[0].client.name, 'v7');
    // Archivos antiguos a los que les faltan colecciones.
    assert.deepEqual(ids(mergeEquivalentWorkspaces({ projects: [project('a', PINNED, 'synced')] } as unknown as OrganizationWorkspace, { projects: [project('b', PINNED, 'pending')], folders: [] } as unknown as OrganizationWorkspace, SCOPE).projects), ['a', 'b']);
    // Ajustes de un solo valor: lo personalizado gana a lo de fábrica.
    const settings = { ...emptyWorkspace().defaultSimulationSettings, defaultTargetMarginPct: 33 };
    assert.equal(mergeEquivalentWorkspaces(ws({}), ws({ defaultSimulationSettings: settings }), SCOPE).defaultSimulationSettings.defaultTargetMarginPct, 33);
  }

  console.log('PASS: espacios de la misma organización con la URL escrita de otra forma se fusionan sin perder trabajo pendiente (dos arranques y sesión validada).');
} finally {
  globalThis.fetch = realFetch;
  store.setState(initial, true);
  localStorage.clear();
}
process.exit(0);
