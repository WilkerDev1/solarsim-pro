/**
 * Lo que cada cuenta dejó sin sincronizar (`accountPending["servidor|organización|cuenta"]` y los espacios con dueño,
 * `lastAccountId`) cuando el mismo servidor quedó guardado escrito de varias formas: al fijarlo nada se queda en una clave
 * inalcanzable, dos parcelas de la misma cuenta se fusionan y lo de una persona nunca pasa a otra.
 *
 * `persist` real del store, formato 2.17.1+ y puente de Electron; cada caso se repite tras reabrir desde el disco.
 */
import assert from 'node:assert/strict';
import { flushSimulationStorePersistence, useSimulationStore as store } from '../store/useSimulationStore';
import { serializeSimulationStore } from '../store/persistence/serializeSimulationStore';
import { persistedAssetsKey } from '../store/persistence/persistedDocumentAssets';
import { changeSession } from '../store/sync/accountHandover';
import { emptyWorkspace } from '../store/sync/organizationWorkspace';
import { featureScope } from '../../shared/applicationFeatures';
import { BENCHMARK_PROJECT } from '../engine/referenceCase';
import type { ProjectSimulation, SyncSettings, UserProfile } from '../types';

const STORAGE_KEY = 'solarsim-pro-storage';
const PINNED = 'https://solarsim.electsun.net';
const VARIANT = 'https://SolarSim.electsun.net';
const PORT = 'https://solarsim.electsun.net:443';
const ORG = 'org-qa-parcelas';
const SCOPE = featureScope(PINNED, ORG);
const VSCOPE = featureScope(VARIANT, ORG);
const PSCOPE = featureScope(PORT, ORG);
const stamp = '2026-12-01T12:00:00.000Z';
const later = '2026-12-05T12:00:00.000Z';
type State = ReturnType<typeof store.getState>;
type Data = Record<string, unknown>;

const user = (id: string): UserProfile => ({ id, name: id, email: `${id}@example.invalid`, role: 'EDITOR', organizationId: ORG });
const session = (id: string | null, serverUrl = PINNED): SyncSettings => ({ serverUrl, authToken: id ? `t-${id}` : null, currentUser: id ? user(id) : null, autoSyncEnabled: false, lastSyncTimestamp: null });
function project(id: string, server: string, name = id, extra: Partial<ProjectSimulation> = {}): ProjectSimulation {
  const base = structuredClone(BENCHMARK_PROJECT) as ProjectSimulation;
  return { ...base, id, createdAt: stamp, updatedAt: stamp, lastModifiedAt: stamp, client: { ...base.client, name, projectId: 'SP-2026-010', quoteNumber: 'C-0010' }, organizationId: ORG, syncServerUrl: server, version: 3, baseVersion: 3, isDeleted: false, syncStatus: 'pending', ...extra };
}
const json = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const archive = (partial: Data) => ({ ...json(emptyWorkspace()), ...partial });
const snapshot = (id: string, data: ProjectSimulation) => ({ id, projectId: data.id, versionNumber: 1, label: id, type: 'manual', authorName: 'QA', createdAt: stamp, systemCapacityKWp: 1, netInvestmentUSD: 1, panelCount: 1, data });
const PARCEL = ['projects', 'snapshotsByProject', 'projectDeletionQueue', 'projectConflicts', 'folders', 'folderChanges', 'folderDeletionQueue', 'clients', 'clientChanges', 'clientDeletionQueue', 'quotations', 'quotationChanges', 'quotationDeletionQueue', 'quotationLibrary', 'equipmentCatalog', 'equipmentChanges', 'equipmentDeletionQueue', 'equipmentConflicts', 'deletedEquipmentIds'] as const;
const parcel = (partial: Data) => { const all = archive({ equipmentCatalog: [], ...partial }) as Data; return Object.fromEntries(PARCEL.map((key) => [key, all[key]])); };
const names = (projects: readonly ProjectSimulation[] | undefined) => (projects ?? []).map((p) => p.client.name).sort();

const initial = store.getState();
const g = globalThis as { window?: unknown };
async function boot(files: Record<string, string>): Promise<State> {
  store.setState(initial, true);
  flushSimulationStorePersistence();
  localStorage.clear();
  for (const [key, value] of Object.entries(files)) localStorage.setItem(key, value);
  g.window = { location: { origin: 'file://', pathname: '/index.html' }, electronAPI: { checkForUpdates: async () => ({ success: true }) } };
  try { await store.persist.rehydrate(); } finally { delete g.window; }
  return store.getState();
}
const first = (state: Data) => boot({ [STORAGE_KEY]: JSON.stringify({ state: { sidebarTheme: 'light', activeView: 'dashboard', ...state }, version: 0 }) });
async function restart(): Promise<State> {
  assert.equal(flushSimulationStorePersistence(), true);
  return boot(Object.fromEntries([STORAGE_KEY, persistedAssetsKey(STORAGE_KEY)].flatMap((key) => { const raw = localStorage.getItem(key); return raw === null ? [] : [[key, raw]]; })));
}
const durable = (state: State) => json(serializeSimulationStore(state)) as Data;
/** Entra una cuenta desde un estado dado, sin red (mismo camino que el inicio de sesión). */
const enter = (state: State, id: string): State => ({ ...state, ...changeSession(state, session(id)), syncSettings: session(id) } as State);
/** Lo que cuenta de una migración, sin los `revision` aleatorios de las altas nuevas. */
const stable = (value: unknown) => JSON.stringify(value, (key, item) => (key === 'revision' ? 'r' : item));
const signedOut = (extra: Data) => ({ syncSettings: session(null), workspaceScope: 'local', projects: [], organizationWorkspaces: {}, ...extra });

let failures = 0;
async function scenario(name: string, run: () => Promise<void>) {
  try { await run(); console.log(`  ✔ ${name}`); } catch (error) { failures++; console.error(`  ✘ ${name}\n    ${(error as Error).message.split('\n').slice(0, 14).join('\n    ')}`); }
}

// ── 3a. Solo las claves de lo apartado llevan la otra forma de la URL: también dispara la migración.
await scenario('3a · única clave equivalente en accountPending', async () => {
  for (const variant of [VSCOPE, PSCOPE]) {
    const check = (state: State, when: string) => {
      assert.deepEqual(Object.keys(state.accountPending), [`${SCOPE}|ana`], when);
      const saved = state.accountPending[`${SCOPE}|ana`];
      assert.deepEqual(names(saved.projects), ['Única'], when);
      assert.equal(saved.projects[0].syncServerUrl, PINNED, when);
      const ana = enter(state, 'ana');
      assert.deepEqual(names(ana.projects), ['Única'], `${when}: vuelve al entrar su dueña`);
      assert.deepEqual(ana.accountPending, {}, when);
    };
    check(await first(signedOut({ accountPending: { [`${variant}|ana`]: parcel({ projects: [project('p', variant.split('|')[0], 'Única')] }) } })), 'primer arranque');
    check(await restart(), 'segundo arranque');
  }
});

// Un campo dentro de la parcela con la otra forma, bajo una clave ya canónica.
await scenario('3b · la otra forma solo dentro de la parcela', async () => {
  const state = await first(signedOut({ accountPending: { [`${SCOPE}|ana`]: parcel({ projects: [project('p', VARIANT, 'Dentro')], projectDeletionQueue: [{ scope: VSCOPE, id: 'borrada', baseVersion: 2 }] }) } }));
  const saved = state.accountPending[`${SCOPE}|ana`];
  assert.equal(saved.projects[0].syncServerUrl, PINNED);
  assert.deepEqual(saved.projectDeletionQueue.map((c) => c.scope), [SCOPE]);
});

// ── 3c. Dos (y tres) parcelas de la misma cuenta: se fusionan, con sus referencias, colas e historial.
await scenario('3c · dos parcelas de la misma cuenta no se pisan', async () => {
  const change = { revision: 'r1', ownerId: 'ana', baseVersion: 1 };
  const inCanonical = parcel({ projects: [project('kept', PINNED, 'Conservada'), project('mismo', PINNED, 'Mismo, aquí')], clients: [{ id: 'c', name: 'Cliente aquí', version: 1, createdAt: stamp }], clientChanges: { c: change } });
  const lost = project('lost', VARIANT, 'Perdida', { clientId: 'c' });
  const inVariant = parcel({
    projects: [lost, project('mismo', VARIANT, 'Mismo, allí')], snapshotsByProject: { lost: [snapshot('s-lost', lost)], mismo: [snapshot('s-mismo', project('mismo', VARIANT, 'Antes'))] },
    clients: [{ id: 'c', name: 'Cliente allí', version: 1, createdAt: stamp }], clientChanges: { c: change },
    projectDeletionQueue: [{ scope: VSCOPE, id: 'borrada', baseVersion: 2 }],
  });
  const inPort = parcel({ projects: [project('puerto', PORT, 'Con puerto')] });
  const check = (pending: State['accountPending'], when: string) => {
    assert.deepEqual(Object.keys(pending), [`${SCOPE}|ana`], when);
    const saved = pending[`${SCOPE}|ana`];
    assert.deepEqual(names(saved.projects), ['Con puerto', 'Conservada', 'Mismo, allí (copia local)', 'Mismo, aquí', 'Perdida'], when);
    const copy = saved.clients!.find((c) => c.name === 'Cliente allí (copia local)');
    assert.ok(copy && saved.clientChanges![copy.id]?.ownerId === 'ana', `${when}: el cliente distinto queda como copia de Ana`);
    assert.equal(saved.projects.find((p) => p.id === 'lost')!.clientId, copy.id, `${when}: la propuesta sigue a su cliente`);
    assert.equal(saved.snapshotsByProject.lost[0].data.clientId, copy.id, when);
    const twin = saved.projects.find((p) => p.client.name.startsWith('Mismo, allí'))!;
    assert.deepEqual(saved.snapshotsByProject[twin.id].map((s) => s.id), ['s-mismo'], `${when}: su historial viaja con la copia`);
    assert.deepEqual(saved.projectDeletionQueue.map((c) => `${c.scope}#${c.id}`), [`${SCOPE}#borrada`], when);
    assert.ok(saved.projects.every((p) => p.syncServerUrl === PINNED && p.syncStatus === 'pending'), when);
  };
  for (const order of [[2, 1, 0], [0, 1, 2]]) {
    const entries = [[`${SCOPE}|ana`, inCanonical], [`${VSCOPE}|ana`, inVariant], [`${PSCOPE}|ana`, inPort]] as const;
    // Con otro espacio que ya disparaba la migración, la reescritura genérica dejaba una parcela y perdía las otras.
    const other = order[0] ? { [VSCOPE]: archive({ projects: [project('sincronizada', VARIANT, 'S', { syncStatus: 'synced' })] }) } : {};
    const before = signedOut({ organizationWorkspaces: other, accountPending: Object.fromEntries(order.map((i) => entries[i])) });
    const one = await first(before);
    check(one.accountPending, 'primer arranque');
    const result = stable(one.accountPending);
    // Interrumpida antes de llegar al disco: repetirla da lo mismo.
    const again = await first(before);
    assert.equal(stable(again.accountPending), result, 'repetir la migración da el mismo resultado');
    const reopened = await restart();
    check(reopened.accountPending, 'segundo arranque');
    assert.equal(stable(json(reopened.accountPending)), stable(json(one.accountPending)), 'segundo arranque sin cambios');
    // Una versión anterior volvió a escribir la otra forma: la misma fusión, ninguna copia más.
    const remerged = await first(signedOut({ accountPending: { ...json(one.accountPending), [`${VSCOPE}|ana`]: inVariant } }));
    check(remerged.accountPending, 'fusionada otra vez');
  }
});

// La cuenta de la sesión recupera lo suyo en el mismo arranque, sin esperar a que el servidor valide la sesión.
await scenario('3d · la cuenta activa recupera su parcela al migrar', async () => {
  const state = await first({ syncSettings: session('ana'), workspaceScope: SCOPE, lastAccountId: 'ana', projects: [project('activa', PINNED, 'Activa')], activeProjectId: 'activa', organizationWorkspaces: {},
    accountPending: { [`${VSCOPE}|ana`]: parcel({ projects: [project('apartada', VARIANT, 'Apartada')] }), [`${VSCOPE}|beto`]: parcel({ projects: [project('de-beto', VARIANT, 'De Beto')] }) } });
  for (const [at, when] of [[state, 'primer arranque'], [await restart(), 'segundo']] as const) {
    assert.deepEqual(names(at.projects), ['Activa', 'Apartada'], when);
    assert.equal(at.activeProjectId, 'activa', when);
    assert.deepEqual(Object.keys(at.accountPending), [`${SCOPE}|beto`], when);
    assert.deepEqual(names(at.accountPending[`${SCOPE}|beto`].projects), ['De Beto'], when);
  }
});

// ── 4. Espacios de cuentas distintas.
const anaSpace = (server: string, extra: Data = {}) => archive({ lastAccountId: 'ana', knownAccount: { id: 'ana', name: 'Ana' }, projects: [project('p-ana', server, 'Ana'), project('comun', server, 'Común de Ana')], activeProjectId: 'p-ana', ...extra });
const betoSpace = (server: string, extra: Data = {}) => archive({ lastAccountId: 'beto', knownAccount: { id: 'beto', name: 'Beto' }, projects: [project('p-beto', server, 'Beto'), project('comun', server, 'Común de Beto'), project('del-servidor', server, 'Servidor', { syncStatus: 'synced' })], activeProjectId: 'p-beto', ...extra });
const cursor = (scope: string, at: string) => ({ projectSyncCursor: { scope, serverTimestamp: at } });

await scenario('4a · dos archivos: cada cuenta recupera solo lo suyo', async () => {
  for (const recent of ['ana', 'beto']) {
    const check = (state: State, when: string) => {
      const ana = enter(state, 'ana');
      assert.deepEqual(names(ana.projects), ['Ana', 'Común de Ana', 'Servidor'], `${when}: Ana`);
      const beto = enter(state, 'beto');
      assert.deepEqual(names(beto.projects), ['Beto', 'Común de Beto', 'Servidor'], `${when}: Beto`);
      // Y por turnos, sin perder nada por el camino.
      const back = enter(enter(state, 'ana'), 'beto');
      assert.deepEqual(names(back.projects), ['Beto', 'Común de Beto', 'Servidor'], `${when}: Beto después de Ana`);
      assert.deepEqual(names(enter(back, 'ana').projects), ['Ana', 'Común de Ana', 'Servidor'], `${when}: Ana después de Beto`);
      assert.deepEqual(Object.keys(state.organizationWorkspaces), [SCOPE], when);
      const { lastAccountId, knownAccount } = state.organizationWorkspaces[SCOPE];
      assert.ok(!knownAccount || knownAccount.id === lastAccountId, `${when}: la cuenta conocida es la dueña`);
    };
    const data = signedOut({ organizationWorkspaces: {
      [SCOPE]: anaSpace(PINNED, cursor(SCOPE, recent === 'ana' ? later : stamp)), [VSCOPE]: betoSpace(VARIANT, cursor(VSCOPE, recent === 'beto' ? later : stamp)),
    } });
    const state = await first(data);
    check(state, `${recent} más reciente, primer arranque`);
    const result = stable([state.organizationWorkspaces, state.accountPending]);
    const again = await first(data);
    assert.equal(stable([again.organizationWorkspaces, again.accountPending]), result, 'repetible');
    check(await restart(), `${recent} más reciente, segundo arranque`);
    const saved = durable(store.getState());
    assert.equal(stable(durable(await restart()).accountPending), stable(saved.accountPending), 'tercer arranque sin cambios');
  }
});

await scenario('4b · Ana con la sesión abierta y el espacio de Beto archivado', async () => {
  const active = anaSpace(VARIANT) as Data;
  const check = (state: State, when: string) => {
    assert.equal(state.lastAccountId, 'ana', when);
    assert.deepEqual(names(state.projects), ['Ana', 'Común de Ana', 'Servidor'], `${when}: Ana no ve lo de Beto`);
    assert.ok(!state.projects.some((p) => /Beto/.test(p.client.name)), when);
    assert.deepEqual(names(state.accountPending[`${SCOPE}|beto`]?.projects), ['Beto', 'Común de Beto'], when);
    const beto = enter(state, 'beto');
    assert.deepEqual(names(beto.projects), ['Beto', 'Común de Beto', 'Servidor'], `${when}: Beto recupera lo suyo`);
    assert.deepEqual(names(beto.accountPending[`${SCOPE}|ana`]?.projects), ['Ana', 'Común de Ana'], when);
  };
  check(await first({ ...active, syncSettings: session('ana', VARIANT), workspaceScope: VSCOPE, organizationWorkspaces: { [SCOPE]: betoSpace(PINNED) }, accountPending: {} }), 'primer arranque');
  check(await restart(), 'segundo arranque');
});

await scenario('4c · lo separado se suma a lo que la cuenta ya tenía apartado y sigue a su empresa', async () => {
  const company = (name: string) => ({ id: 'comp-propia', name, rncOrId: '', phone: '', email: '', address: '', createdAt: stamp, isDefault: false });
  const state = await first(signedOut({
    organizationWorkspaces: {
      [SCOPE]: anaSpace(PINNED, { ...cursor(SCOPE, later), companies: [company('Empresa de Ana')], activeCompanyId: 'comp-propia' }),
      [VSCOPE]: betoSpace(VARIANT, { companies: [company('Empresa de Beto')], activeCompanyId: 'comp-propia', projects: [project('p-beto', VARIANT, 'Beto', { companyProfileId: 'comp-propia' })] }),
    },
    accountPending: { [`${SCOPE}|beto`]: parcel({ projects: [project('antes', PINNED, 'Beto de antes')] }) },
  }));
  const beto = enter(state, 'beto');
  assert.deepEqual(names(beto.projects), ['Beto', 'Beto de antes']);
  const own = beto.projects.find((p) => p.id === 'p-beto')!;
  assert.match(beto.companies.find((c) => c.id === own.companyProfileId)?.name ?? '(sin empresa)', /^Empresa de Beto/, 'la propuesta de Beto sigue saliendo con su empresa');
  assert.deepEqual(names(enter(state, 'ana').projects), ['Ana', 'Común de Ana']);
});

await scenario('4d · un archivo antiguo sin dueño sigue siendo de quien entre primero; lo de Ana, de Ana', async () => {
  const state = await first(signedOut({ organizationWorkspaces: {
    [SCOPE]: anaSpace(PINNED, cursor(SCOPE, later)), [VSCOPE]: archive({ projects: [project('antigua', VARIANT, 'Antigua')] }),
  } }));
  const beto = enter(state, 'beto');
  assert.deepEqual(names(beto.projects), ['Antigua'], 'límite documentado: lo sin dueño es de quien entra primero');
  assert.deepEqual(names(enter(beto, 'ana').projects), ['Ana', 'Común de Ana']);
  assert.deepEqual(names(enter(state, 'ana').projects), ['Ana', 'Antigua', 'Común de Ana']);
  // Sin nada pendiente en el antiguo, el espacio conserva a su dueña.
  const clean = await first(signedOut({ organizationWorkspaces: { [SCOPE]: anaSpace(PINNED), [VSCOPE]: archive({}) } }));
  assert.equal(clean.organizationWorkspaces[SCOPE].lastAccountId, 'ana');
  assert.deepEqual(clean.accountPending, {});
});

// ── 5. Los precios en cola siguen al equipo y a la propuesta que su cuenta tenía en ese espacio, también si quedan como copia.
const po = (n: number) => `po-00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const price = (n: number, scope: string, userId: string, extra: Data = {}) => ({ id: po(n), equipmentId: 'eq-1', kind: 'generic', priceUSD: n, source: 'manual', observedAt: stamp, scope, userId, ...extra });
const panel = (name: string, server: string) => ({ id: 'eq-1', type: 'panel', brand: 'X', modelSeries: 'X', displayName: name, organizationId: ORG, syncServerUrl: server, version: 1, baseVersion: 1, createdAt: stamp, updatedAt: stamp });
/** Lo que una cuenta editó en un espacio: `eq-1` y la propuesta `p`. */
const edits = (tag: string, scope: string) => {
  const server = scope.split('|')[0];
  return { projects: [project('p', server, `Propuesta ${tag}`)], equipmentCatalog: [panel(`Panel ${tag}`, server)], equipmentChanges: { 'eq-1': { revision: tag, scope, baseVersion: 1 } } };
};
/** Sus precios en cola: el genérico `n` de `eq-1` y el de la propuesta, `n + 1`, que es el registro vivo del par. */
const queue = (n: number, scope: string, userId: string) => [price(n, scope, userId), price(n + 1, scope, userId, { kind: 'observation', source: 'proposal', projectId: 'p' })];
const prices = (n: number, scope: string, userId: string) => ({ pricePending: { observations: queue(n, scope, userId), voids: [] }, proposalPriceLive: { 'p|eq-1': po(n + 1) } });
/** Los precios de una cuenta, con el nombre de lo que nombra cada uno. */
const priced = (state: State, userId: string) => state.pricePending.observations.filter((o) => o.userId === userId).map((o) => {
  const equipment = state.equipmentCatalog.find((e) => e.id === o.equipmentId)?.displayName ?? '(sin equipo)';
  if (!o.projectId) return `$${o.priceUSD} ${equipment}`;
  const live = state.proposalPriceLive[`${o.projectId}|${o.equipmentId}`] === o.id ? ' · vivo' : '';
  return `$${o.priceUSD} ${equipment} · ${state.projects.find((p) => p.id === o.projectId)?.client.name ?? '(sin propuesta)'}${live}`;
}).sort();
const kept = ['$100 Panel A', '$101 Panel A · Propuesta A · vivo'];
const copied = ['$200 Panel B (copia local)', '$201 Panel B (copia local) · Propuesta B (copia local) · vivo'];
const each = [...kept, ...copied];
/** Primer arranque, migración repetida sin llegar al disco y segundo arranque. */
async function everyBoot(data: Data, check: (state: State, when: string) => void) {
  const one = await first(data);
  check(one, 'primer arranque');
  const saved = stable(durable(one));
  assert.equal(stable(durable(await first(data))), saved, 'repetir la migración da lo mismo');
  check(await restart(), 'segundo arranque');
}
const withAna = { syncSettings: session('ana'), workspaceScope: SCOPE, lastAccountId: 'ana', projects: [], accountPending: {}, organizationWorkspaces: {} };

await scenario('5a · dos espacios de Beto con la sesión de Ana: cada precio con su copia', async () => {
  const archives = {
    [VSCOPE]: archive({ lastAccountId: 'beto', ...edits('A', VSCOPE), ...prices(100, VSCOPE, 'beto'), ...cursor(VSCOPE, later) }),
    [PSCOPE]: archive({ lastAccountId: 'beto', ...edits('B', PSCOPE), ...prices(200, PSCOPE, 'beto'), ...cursor(PSCOPE, stamp) }),
  };
  await everyBoot({ ...withAna, organizationWorkspaces: archives }, (state, when) => {
    assert.deepEqual(priced(state, 'ana'), [], when);
    const beto = enter(state, 'beto');
    assert.deepEqual(priced(beto, 'beto'), each, when);
    assert.deepEqual(priced(enter(enter(beto, 'ana'), 'beto'), 'beto'), each, `${when}: tras otro relevo`);
  });
  // Una versión anterior volvió a escribir las otras formas: ni copias ni precios de más.
  const migrated = durable(store.getState());
  const again = enter(await first({ ...migrated, organizationWorkspaces: { ...(migrated.organizationWorkspaces as Data), ...archives } }), 'beto');
  assert.deepEqual(priced(again, 'beto'), each, 'fusionada otra vez');
});

await scenario('5b · parcelas ya apartadas cuyos precios seguían en el espacio de Ana', async () => {
  await everyBoot(signedOut({
    organizationWorkspaces: { [SCOPE]: archive({ lastAccountId: 'ana', ...prices(100, SCOPE, 'beto') }), [VSCOPE]: archive({ lastAccountId: 'ana', ...prices(200, VSCOPE, 'beto') }) },
    accountPending: { [`${SCOPE}|beto`]: parcel(edits('A', SCOPE)), [`${VSCOPE}|beto`]: parcel(edits('B', VSCOPE)) },
  }), (state, when) => assert.deepEqual(priced(enter(state, 'beto'), 'beto'), each, when));
});

await scenario('5c · lo apartado de la propia sesión o de quien era dueño del archivo', async () => {
  const other = { [VSCOPE]: archive({ lastAccountId: 'ana', ...prices(200, VSCOPE, 'beto') }) };
  const pending = { [`${VSCOPE}|beto`]: parcel(edits('B', VSCOPE)) };
  const own = { lastAccountId: 'beto', ...edits('A', SCOPE), ...prices(100, SCOPE, 'beto') };
  await everyBoot({ ...withAna, ...own, syncSettings: session('beto'), organizationWorkspaces: other, accountPending: pending },
    (state, when) => assert.deepEqual(priced(state, 'beto'), each, `${when}: con la sesión abierta`));
  await everyBoot(signedOut({ organizationWorkspaces: { ...other, [SCOPE]: archive({ ...own, ...cursor(SCOPE, later) }) }, accountPending: pending }),
    (state, when) => assert.deepEqual(priced(enter(state, 'beto'), 'beto'), each, `${when}: sin sesión`));
  // El espacio activo con la otra forma y una parcela bajo la canónica, sin más espacios.
  await everyBoot({ ...withAna, syncSettings: session('ana', VARIANT), workspaceScope: VSCOPE, ...prices(200, VSCOPE, 'beto'), accountPending: { [`${SCOPE}|beto`]: { ...parcel(edits('A', SCOPE)), ...prices(100, SCOPE, 'beto') }, ...pending } },
    (state, when) => assert.deepEqual(priced(enter(state, 'beto'), 'beto'), each, `${when}: sin otros espacios`));
});

await scenario('5d · la copia de una persona no se lleva los precios de otra', async () => {
  const betoToo = { pricePending: { observations: [...queue(200, VSCOPE, 'ana'), ...queue(900, VSCOPE, 'beto')], voids: [] } };
  await everyBoot(signedOut({ organizationWorkspaces: {
    [SCOPE]: archive({ lastAccountId: 'ana', ...edits('A', SCOPE), ...prices(100, SCOPE, 'ana'), ...cursor(SCOPE, later) }),
    [VSCOPE]: archive({ lastAccountId: 'ana', ...edits('B', VSCOPE), ...prices(200, VSCOPE, 'ana'), ...betoToo, ...cursor(VSCOPE, stamp) }),
  } }), (state, when) => {
    assert.deepEqual(priced(enter(state, 'ana'), 'ana'), each, when);
    const ofBeto = enter(state, 'beto').pricePending.observations.filter((o) => o.userId === 'beto');
    assert.deepEqual(ofBeto.map((o) => [o.id, o.equipmentId, o.projectId]), [[po(900), 'eq-1', undefined], [po(901), 'eq-1', 'p']], `${when}: Beto puso precio a lo del servidor`);
  });
});

await scenario('5e · un espacio sin dueño y lo apartado de Ana', async () => {
  await everyBoot(signedOut({ organizationWorkspaces: {
    [SCOPE]: archive({ ...edits('A', SCOPE), ...cursor(SCOPE, later) }), [VSCOPE]: archive({ lastAccountId: 'ana', ...edits('B', VSCOPE), ...prices(200, VSCOPE, 'ana') }),
  } }), (state, when) => assert.deepEqual(priced(enter(state, 'ana'), 'ana'), copied, when));
});

await scenario('5f · lo apartado en el espacio principal sigue al precio que ahí cambió de id', async () => {
  // Ana descartó `p` en el espacio principal y la siguió en el otro: la descartada queda como copia, y con ella el precio que
  // salió de esa propuesta y el genérico derivado de él, que es el que nombra la propuesta de Beto.
  const trashed = { ...edits('A', SCOPE), projects: [project('p', PINNED, 'Propuesta A', { isDeleted: true })] };
  const ofAna = { pricePending: { observations: [price(100, SCOPE, 'ana', { derivedFromId: po(101) }), price(101, SCOPE, 'ana', { kind: 'observation', source: 'proposal', projectId: 'p' })], voids: [] } };
  const priceInfo = { priceUSD: 100, observedAt: stamp, observationId: po(100) };
  const base = project('q', PINNED, 'De Beto');
  const ofBeto = { ...base, specs: { ...base.specs, panels: [{ id: 'g', catalogItemId: 'eq-1', brandModel: 'Panel A', quantity: 1, genericPriceInfo: priceInfo }] } } as unknown as ProjectSimulation;
  await everyBoot(signedOut({
    organizationWorkspaces: {
      [SCOPE]: archive({ lastAccountId: 'ana', ...trashed, ...ofAna, ...cursor(SCOPE, later) }),
      [VSCOPE]: archive({ lastAccountId: 'ana', projects: [project('p', VARIANT, 'Propuesta B')], ...cursor(VSCOPE, stamp) }),
    },
    accountPending: { [`${SCOPE}|beto`]: parcel({ projects: [ofBeto] }) },
  }), (state, when) => {
    const generic = state.organizationWorkspaces[SCOPE].pricePending!.observations.find((o) => o.priceUSD === 100)!;
    assert.notEqual(generic.id, po(100), `${when}: el genérico derivado cambió de id`);
    const [group] = state.accountPending[`${SCOPE}|beto`].projects[0].specs.panels!;
    assert.equal(group.genericPriceInfo?.observationId, generic.id, `${when}: la propuesta de Beto lo sigue`);
  });
});

// ── 6. El aviso de cuenta suspendida también guarda su espacio: basta él para migrar.
await scenario('6 · la otra forma solo en el bloqueo de la cuenta', async () => {
  const accessBlock = { scope: VSCOPE, accountId: 'ana', email: 'ana@example.invalid', name: 'Ana', code: 'account_disabled', at: stamp, pendingCount: 1 };
  const check = (state: State, when: string) => assert.deepEqual(state.accessBlock, { ...accessBlock, scope: SCOPE }, when);
  check(await first(signedOut({ accessBlock })), 'primer arranque');
  check(await restart(), 'segundo arranque');
});

store.setState(initial, true);
if (failures) { console.error(`FALLO testEquivalentAccountPending: ${failures}`); process.exit(1); }
console.log('OK testEquivalentAccountPending');
process.exit(0);
