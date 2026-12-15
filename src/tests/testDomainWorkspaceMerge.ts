import assert from 'node:assert/strict';
import { flushSimulationStorePersistence, useSimulationStore as store } from '../store/useSimulationStore';
import { serializeSimulationStore } from '../store/persistence/serializeSimulationStore';
import { persistedAssetsKey } from '../store/persistence/persistedDocumentAssets';
import { changeSession } from '../store/sync/accountHandover';
import { emptyWorkspace, type OrganizationWorkspace } from '../store/sync/organizationWorkspace';
import { featureScope } from '../../shared/applicationFeatures';
import { BENCHMARK_PROJECT } from '../engine/referenceCase';
import type { ProjectSimulation, SyncSettings, UserProfile, SolarEquipmentItem } from '../types';
import { mergeEquivalentWorkspaces } from '../store/sync/workspaceMerge';
import { bootstrapForSignIn } from '../features/session/accessBootstrap';
import { cleanClientName } from '../../shared/proposalPresentation';
import { emptyQuotationContent } from '../../shared/quotations';
import { effectiveGenericPrice, type PendingPriceObservation } from '../store/slices/equipmentPriceSlice';
import { isObservationId } from '../../shared/equipmentPrices';
import { PDFAttachmentStorage } from '../services/pdfAttachmentStorage';
import { annexSessionKey, createManualAnnexRegistry, manualAnnexKey, remoteAnnexCacheIndex } from '../store/sync/manualAnnexRegistry';
import { settleSessionAnnexPurge } from '../store/sync/remoteAnnexPurge';
import { ACTIVITY_REFERENCES, CLIENT_REFERENCES, COMPANY_REFERENCES, CONFLICT_REFERENCES, EQUIPMENT_REFERENCES, FOLDER_REFERENCES, OBSERVATION_REFERENCES, PROJECT_REFERENCES, QUOTATION_REFERENCES, SIGNATURE_REFERENCES, SNAPSHOT_REFERENCES, TEMPLATE_REFERENCES, VOID_REFERENCES, WORKSPACE_ENTITIES, mapReferences, type WorkspaceEntity } from '../store/sync/workspaceReferences';
import { digestFingerprint, fingerprint, matchesFingerprint } from '../store/agentActivity/undoFingerprint';
import { canonicalServerText } from '../store/persistence/equivalentServerScopes';
import type { AgentActivityEntry } from '../store/slices/agentSlice';
import { DEFAULT_LOCAL_COMPANY } from '../types/companyProfile';
import { DEFAULT_DOCUMENT_CUSTOMIZATION } from '../constants/defaultDocumentCustomization';
import { resolveGroupCatalogItem } from '../utils/equipmentGroups';
import { printedSignature } from '../features/quotations/library';
import type { QuotationRecord } from '../types/quotation';
import type { QuotationSignature, QuotationTemplate } from '../types/quotationLibrary';
import { section, finish } from './support/testKitA';

const STORAGE_KEY = 'solarsim-pro-storage';
const PINNED = 'https://solarsim.electsun.net';
const VARIANT = 'https://SolarSim.electsun.net';
const PORT = 'https://solarsim.electsun.net:443';
const stamp = '2026-12-01T12:00:00.000Z';
const later = '2026-12-05T12:00:00.000Z';
type State = ReturnType<typeof store.getState>;
const g = globalThis as { window?: unknown };
const po = (n: number) => `po-00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
type Full = Required<OrganizationWorkspace>;
const USER = 'u-qa';
const ws = (partial: Partial<Full> = {}): Full => ({ ...(emptyWorkspace() as Full), equipmentCatalog: [], ...partial });
const quotation = (id: string, label: string, extra: Partial<QuotationRecord> = {}): QuotationRecord => ({ ...emptyQuotationContent('2026-12-01', { projectLabel: label }), id, number: 'COT-2026-0001', version: 2, baseVersion: 2, createdById: USER, createdBy: 'QA', createdAt: stamp, updatedAt: stamp, ...extra });

await section('EquivalentAccountPending', async () => {
  const ORG = 'org-qa-parcelas';
  const SCOPE = featureScope(PINNED, ORG);
  const VSCOPE = featureScope(VARIANT, ORG);
  const PSCOPE = featureScope(PORT, ORG);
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
    try { await run();  } catch (error) { failures++; console.error(`  ✘ ${name}\n    ${(error as Error).message.split('\n').slice(0, 14).join('\n    ')}`); }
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
  assert.ok(!(failures), `FALLO testEquivalentAccountPending: ${failures}`);
});

await section('EquivalentWorkspaceMerge', async () => {
  const ORG = 'org-qa-fusion';
  const SCOPE = featureScope(PINNED, ORG);
  const VSCOPE = featureScope(VARIANT, ORG);
  const PSCOPE = featureScope(PORT, ORG);
  const user = { id: 'u-qa', name: 'Rafael QA', email: 'rafael@example.invalid', role: 'ADMIN' as const, organizationId: ORG, organizationName: 'QA' };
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
        syncSettings: session(VARIANT), workspaceScope: VSCOPE, activeProjectId: 'p', projects: [project('p', VARIANT, a, 'Versión activa')],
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
  } finally {
    globalThis.fetch = realFetch;
    store.setState(initial, true);
    localStorage.clear();
  }
});

await section('EquivalentWorkspacePriceReceipt', async () => {
  type Row = Record<string, any>;
  const ORG = 'org-qa-recibo';
  const SCOPE = featureScope(PINNED, ORG);
  const VARIANT_SCOPE = featureScope(VARIANT, ORG);
  const user = { id: 'u-qa', name: 'QA', email: 'qa@example.invalid', role: 'ADMIN' as const, organizationId: ORG };
  // ── Servidor: el handler real con una tabla en memoria ───────────────────────────────────────────────────────────────
  const table = new Map<string, Row>();
  let seq = 0;
  async function query(sql: string, params: any[] = []): Promise<{ rows: Row[]; rowCount: number }> {
    const result = (rows: Row[]) => ({ rows, rowCount: rows.length });
    if (/^\s*(BEGIN|COMMIT|ROLLBACK)/.test(sql) || /FOR (UPDATE|SHARE)/.test(sql)) return result([]);
    if (/FROM users u JOIN organizations/.test(sql)) return result([{ ...user, auth_version: 0, organization_id: ORG, org_name: 'QA' }]);
    if (/FROM equipment_catalog/.test(sql)) return result([]);
    if (/INSERT INTO equipment_price_observations/.test(sql)) {
      const [organization_id, id, equipment_id, kind, price_usd, original_currency, original_price, source, supplier_name, supplier_offer_id, project_id, derived_from_id, observed_at, created_by_id] = params;
      if (table.has(id)) return result([]);
      const row = { organization_id, id, seq: ++seq, equipment_id, kind, price_usd, original_currency, original_price, source, supplier_name, supplier_offer_id, project_id, derived_from_id, observed_at: new Date(observed_at), created_by_id, created_at: new Date(), voided_at: null };
      table.set(id, row);
      return result([row]);
    }
    if (/^\s*UPDATE equipment_price_observations SET voided_at/.test(sql)) {
      const row = table.get(params[1]);
      if (!row || row.voided_at) return result([]);
      row.voided_at = new Date();
      return result([row]);
    }
    if (/^\s*SELECT (\*|1) FROM equipment_price_observations WHERE organization_id=\$1 AND id=\$2/.test(sql)) return result([table.get(params[1])].filter((row): row is Row => !!row));
    if (/DISTINCT ON \(o\.equipment_id\)/.test(sql)) {
      const current = new Map<string, Row>();
      for (const row of table.values()) if (row.kind === 'generic' && !row.voided_at) current.set(row.equipment_id, row);
      return result([...current.values()]);
    }
    throw new Error(`Consulta no prevista: ${sql}`);
  }
  const { Hono } = await import('hono');
  const app = new Hono();
  // Ruta en una variable: el cliente no compila los tipos del servidor.
  const handler = '../../server/src/modules/equipmentPrices.ts';
  (await import(handler)).registerEquipmentPriceRoutes(app, { pool: { query, connect: async () => ({ query, release() {} }) }, authenticate: async () => user });
  const sent: { id: string; status: string }[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    assert.ok(url.pathname.startsWith('/api/equipment-prices'), `solo precios: ${url.pathname}`);
    const response = await app.request(url.pathname + url.search, { method: init?.method, headers: init?.headers as HeadersInit, body: init?.body as string });
    if (init?.method === 'POST') sent.push(...((await response.clone().json()).observations ?? []).map((r: Row) => ({ id: r.id, status: r.status })));
    return response;
  }) as typeof fetch;
  /** El envío llegó y su respuesta se perdió: el servidor lo tiene y la cola local también. */
  async function received(observations: PendingPriceObservation[]) {
    const response = await app.request('/api/equipment-prices/batch', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ observations: observations.map(({ scope: _s, userId: _u, ...input }) => input) }) });
    assert.ok((await response.json()).observations.every((r: Row) => r.status === 'created'));
  }
  // ── Equipo: el espacio activo y otro archivado bajo otra forma de la misma URL ───────────────────────────────────────
  const observation = (n: number, scope: string, extra: Partial<PendingPriceObservation> = {}): PendingPriceObservation => ({ id: po(n), equipmentId: 'eq', kind: 'generic', priceUSD: 999, source: 'manual', observedAt: stamp, scope, userId: user.id, ...extra });
  const equipment = (id: string, name: string, server: string): SolarEquipmentItem => ({ id, type: 'panel', brand: 'X', modelSeries: 'X', displayName: name, organizationId: ORG, syncServerUrl: server, version: 1, baseVersion: 1, createdAt: stamp, updatedAt: stamp });
  const project = (name: string, server: string, observationId?: string): ProjectSimulation => {
    const base = structuredClone(BENCHMARK_PROJECT) as ProjectSimulation;
    return {
      ...base, id: 'p', createdAt: stamp, updatedAt: stamp, client: { ...base.client, name }, organizationId: ORG, syncServerUrl: server, version: 3, baseVersion: 3, syncStatus: 'pending',
      specs: { ...base.specs, panels: [{ id: 'g', brandModel: 'Panel', quantity: 1, catalogItemId: 'eq', ...(observationId ? { unitPriceUSD: 999, priceSource: 'generic', genericPriceInfo: { priceUSD: 999, observedAt: stamp, observationId } } : {}) }] } as unknown as ProjectSimulation['specs'],
    };
  };
  const space = (server: string, scope: string, tag: string, extra: Partial<Full> = {}): Full => ({
    ...(emptyWorkspace() as Full), equipmentCatalog: [equipment('eq', `Panel ${tag}`, server), equipment('eq-igual', 'Inversor', server)],
    equipmentChanges: { eq: { scope, baseVersion: 1, revision: tag } }, projects: [project(`Propuesta ${tag}`, server)], activeProjectId: 'p', ...extra,
  });
  const initial = store.getState();
  async function boot(active: Full, archived: Full) {
    store.setState(initial, true);
    flushSimulationStorePersistence();
    localStorage.clear();
    localStorage.setItem('solarsim-pro-storage', JSON.stringify({ state: {
      sidebarTheme: 'light', activeView: 'dashboard', ...active, workspaceScope: SCOPE, organizationWorkspaces: { [VARIANT_SCOPE]: archived },
      syncSettings: { serverUrl: PINNED, autoSyncEnabled: false, lastSyncTimestamp: null, authToken: 'token-qa', currentUser: user },
    }, version: 0 }));
    const g = globalThis as { window?: unknown };
    g.window = { location: { origin: 'file://', pathname: '/index.html' }, electronAPI: { checkForUpdates: async () => ({ success: true }) } };
    try { await store.persist.rehydrate(); } finally { delete g.window; }
    return store.getState();
  }
  const copyOf = <T extends { id: string }>(items: readonly T[], original: string, others: readonly string[] = []): T => {
    const copy = items.find((item) => item.id !== original && !others.includes(item.id) && /\(copia local\)$/.test((item as Row).displayName ?? (item as Row).client?.name ?? ''));
    assert.ok(copy, 'falta la copia');
    return copy;
  };
  const reset = () => { table.clear(); sent.length = 0; };
  // ── 1. Recibo perdido → fusión → sincronización ──────────────────────────────────────────────────────────────────────
  {
    reset();
    // Una cadena entera: el precio de la propuesta, el genérico que salió de él y lo que los nombra.
    const proposalPrice = observation(1, VARIANT_SCOPE, { kind: 'observation', source: 'proposal', projectId: 'p', originalCurrency: 'USD', originalPrice: 999 });
    const generic = observation(2, VARIANT_SCOPE, { source: 'proposal', derivedFromId: po(1) });
    const untouched = observation(3, VARIANT_SCOPE, { equipmentId: 'eq-igual', priceUSD: 50 });
    const queue = [proposalPrice, generic, untouched];
    await received(queue);
    const build = () => [
      space(PINNED, SCOPE, 'A'),
      space(VARIANT, VARIANT_SCOPE, 'B', {
        projects: [project('Propuesta B', VARIANT, po(2))], pricePending: { observations: queue, voids: [] }, proposalPriceLive: { 'p|eq': po(1) },
        agentActivity: [{ id: 'act', at: stamp, source: 'app-assistant', tool: 'x', kind: 'guarded', targetType: 'equipment', targetId: 'eq', title: 'B', changes: [], status: 'applied', undo: { before: {}, afterFingerprint: 'x', priceObservationIds: [po(2)] } }] as unknown as Full['agentActivity'],
      }),
    ] as const;
    let state = await boot(...build());
    const copy = copyOf(state.equipmentCatalog, 'eq');
    const copiedProject = copyOf(state.projects, 'p');
    const pending = state.pricePending.observations;
    assert.equal(effectiveGenericPrice(state, copy.id)?.priceUSD, 999, 'tras fusionar, la copia tiene su precio');
    const [movedPrice, movedGeneric, same] = pending;
    assert.deepEqual([movedPrice.equipmentId, movedPrice.projectId, movedGeneric.equipmentId], [copy.id, copiedProject.id, copy.id]);
    assert.ok(movedPrice.id !== po(1) && movedGeneric.id !== po(2), 'con otro equipo o propuesta, el registro es otro: id nuevo');
    assert.ok(pending.every((entry) => isObservationId(entry.id)));
    assert.deepEqual(same, { ...untouched, scope: SCOPE }, 'el que se reenvía igual conserva su id');
    // Todo lo que los nombraba los sigue.
    assert.equal(movedGeneric.derivedFromId, movedPrice.id, 'derivado');
    assert.deepEqual(state.proposalPriceLive, { [`${copiedProject.id}|${copy.id}`]: movedPrice.id }, 'registro vivo de la propuesta');
    assert.equal(copiedProject.specs.panels![0].genericPriceInfo?.observationId, movedGeneric.id, 'precio genérico copiado en la propuesta');
    assert.deepEqual(state.agentActivity[0].undo?.priceObservationIds, [movedGeneric.id], 'deshacer del asistente');
    // Repetir la migración (el guardado no llegó al disco) da exactamente los mismos registros.
    state = await boot(...build());
    assert.deepEqual(state.pricePending.observations, pending, 'ids deterministas');
    assert.deepEqual(await state.syncPriceObservations(), { status: 'ok' });
    state = store.getState();
    assert.deepEqual(sent, [{ id: movedPrice.id, status: 'created' }, { id: movedGeneric.id, status: 'created' }, { id: po(3), status: 'duplicate' }]);
    assert.deepEqual(state.pricePending, { observations: [], voids: [] }, 'cola vacía porque llegó, no porque se descartó');
    assert.equal(effectiveGenericPrice(state, copy.id)?.priceUSD, 999, 'el precio de la copia sobrevive a la sincronización');
    assert.equal(state.genericPrices[copy.id]?.observationId, movedGeneric.id, 'y lo confirma el servidor');
    assert.equal(table.get(movedGeneric.id)?.derived_from_id, movedPrice.id);
    assert.equal(table.get(po(2))?.equipment_id, 'eq', 'lo que el servidor ya tenía no cambia');
    // Cierre antes de guardar, con el envío ya hecho: la migración se repite y el reenvío es un duplicado.
    sent.length = 0;
    state = await boot(...build());
    assert.deepEqual(await state.syncPriceObservations(), { status: 'ok' });
    assert.deepEqual(sent.map((r) => r.status), ['duplicate', 'duplicate', 'duplicate']);
    assert.equal(effectiveGenericPrice(store.getState(), copy.id)?.priceUSD, 999);
  }
  // ── 2. El mismo registro en la cola de los dos espacios: cada equipo se queda con el suyo ────────────────────────────
  {
    reset();
    await received([observation(1, SCOPE)]);
    let state = await boot(
      space(PINNED, SCOPE, 'A', { pricePending: { observations: [observation(1, SCOPE)], voids: [] } }),
      space(VARIANT, VARIANT_SCOPE, 'B', { pricePending: { observations: [observation(1, VARIANT_SCOPE)], voids: [] } }),
    );
    const copy = copyOf(state.equipmentCatalog, 'eq');
    assert.deepEqual(await state.syncPriceObservations(), { status: 'ok' });
    state = store.getState();
    assert.deepEqual(sent.map((r) => r.status), ['duplicate', 'created']);
    assert.deepEqual(['eq', copy.id].map((id) => effectiveGenericPrice(state, id)?.priceUSD), [999, 999]);
  }
  // ── 3. Registro anulado antes de enviarse ────────────────────────────────────────────────────────────────────────────
  for (const arrived of [true, false]) {
    // Nadie lo usa ya: se reenvía tal cual con su anulación. Con otro id, la anulación del original no encontraría su registro
    // si nunca llegó (la cola no se vaciaría) o lo dejaría vigente en el servidor si llegó.
    reset();
    if (arrived) await received([observation(1, VARIANT_SCOPE)]);
    const build = () => [space(PINNED, SCOPE, 'A'), space(VARIANT, VARIANT_SCOPE, 'B', { pricePending: { observations: [observation(1, VARIANT_SCOPE), observation(2, VARIANT_SCOPE, { priceUSD: 777 })], voids: [{ id: po(1), scope: VARIANT_SCOPE, userId: user.id }] } })] as const;
    let state = await boot(...build());
    const copy = copyOf(state.equipmentCatalog, 'eq');
    assert.equal(effectiveGenericPrice(state, copy.id)?.priceUSD, 777);
    assert.deepEqual(await state.syncPriceObservations(), { status: 'ok' });
    state = store.getState();
    assert.deepEqual(state.pricePending, { observations: [], voids: [] }, `cola vacía (${arrived ? 'recibo perdido' : 'nunca llegó'})`);
    assert.ok(table.get(po(1))?.voided_at, 'anulado en el servidor');
    assert.deepEqual([effectiveGenericPrice(state, copy.id)?.priceUSD, effectiveGenericPrice(state, 'eq')], [777, null], 'el anulado no vuelve en ningún equipo');
  }
  store.setState(initial, true);
  localStorage.clear();
});

await section('EquivalentWorkspaceReferences', async () => {
  type Tag = 'A' | 'B';
  const ORG = 'org-qa-referencias';
  const SCOPE = featureScope(PINNED, ORG);
  const change = (baseVersion = 1) => ({ revision: `rev-${baseVersion}`, ownerId: USER, baseVersion });
  const project = (id: string, name: string, extra: Partial<ProjectSimulation> = {}): ProjectSimulation => {
    const base = structuredClone(BENCHMARK_PROJECT) as ProjectSimulation;
    return { ...base, id, createdAt: stamp, updatedAt: stamp, client: { ...base.client, name, projectId: 'SP-2026-010', quoteNumber: 'C-0010' }, organizationId: ORG, syncServerUrl: PINNED, version: 3, baseVersion: 3, isDeleted: false, syncStatus: 'pending', ...extra };
  };
  const equipment = (id: string, name: string, extra: Partial<SolarEquipmentItem> = {}): SolarEquipmentItem => ({ id, type: 'panel', brand: 'X', modelSeries: 'X', displayName: name, organizationId: ORG, syncServerUrl: PINNED, version: 1, baseVersion: 1, createdAt: stamp, updatedAt: stamp, ...extra });
  const library = { version: 1, baseVersion: 1, createdById: USER, createdBy: 'QA', createdAt: stamp, updatedAt: stamp };
  const signature = (id: string, name: string, extra: Partial<QuotationSignature> = {}): QuotationSignature => ({ ...library, id, kind: 'signature', name, role: '', image: `data:image/png;base64,${name}`, isDefault: false, ...extra });
  const template = (id: string, name: string, design: Partial<QuotationTemplate['design']> = {}): QuotationTemplate => ({ ...library, id, name, description: '', notes: '', paymentTerms: '', validityDays: null, isDefault: false, design: { ...emptyQuotationContent('2026-12-01').design, ...design } });
  const collection = <T extends { id: string }>(...items: T[]) => ({ items, changes: Object.fromEntries(items.map((item) => [item.id, change()])), deletions: [], cursor: null });
  const observation = (n: number, equipmentId: string, extra: Partial<PendingPriceObservation> = {}): PendingPriceObservation => ({ id: po(n), equipmentId, kind: 'generic', priceUSD: 100, source: 'manual', observedAt: stamp, scope: SCOPE, userId: USER, ...extra });
  const find = <T,>(items: readonly T[] | undefined, test: (item: T) => boolean): T => { const item = (items ?? []).find(test); assert.ok(item, 'falta el registro esperado'); return item; };
  const session = { serverUrl: PINNED, autoSyncEnabled: false, lastSyncTimestamp: null, authToken: 'token-qa', currentUser: { id: USER, name: 'QA', email: 'qa@example.invalid', role: 'ADMIN' as const, organizationId: ORG } };
  const failures: string[] = [];
  /** Cada caso corre aunque otro falle: el informe dice todos los que fallan. */
  async function check(name: string, run: () => void | Promise<void>) {
    try { await run(); } catch (error) { failures.push(`✗ ${name}\n    ${(error as Error).message.split('\n').slice(0, 12).join('\n    ')}`); }
  }
  // ── 1. Reproducciones ────────────────────────────────────────────────────────────────────────────────────────────────
  await check('1. los precios pendientes siguen al equipo y a la propuesta de su espacio', () => {
    const side = (tag: Tag, price: number) => ws({
      equipmentCatalog: [equipment('eq', `Panel ${tag}`)], equipmentChanges: { eq: { scope: SCOPE, baseVersion: 1, revision: tag } }, projects: [project('p', `Propuesta ${tag}`)],
      pricePending: { observations: [observation(price, 'eq', { priceUSD: price }), observation(price + 1, 'eq', { kind: 'observation', source: 'proposal', projectId: 'p', priceUSD: price })], voids: [] },
      proposalPriceLive: { 'p|eq': po(price + 1) },
    });
    const merged = mergeEquivalentWorkspaces(side('A', 100), side('B', 999), SCOPE) as Full;
    const copy = find(merged.equipmentCatalog, (item) => item.id !== 'eq');
    const copiedProject = find(merged.projects, (item) => item.id !== 'p');
    const state = { syncSettings: session, genericPrices: merged.genericPrices, pricePending: merged.pricePending };
    assert.equal(effectiveGenericPrice(state, 'eq')?.priceUSD, 100, 'el genérico del secundario no se aplica al equipo del principal');
    assert.equal(effectiveGenericPrice(state, copy.id)?.priceUSD, 999, 'la copia conserva su genérico pendiente');
    const [, , generic, live] = merged.pricePending.observations;
    assert.deepEqual(merged.pricePending.observations.map((o) => [o.id, o.equipmentId, o.projectId]), [
      [po(100), 'eq', undefined], [po(101), 'eq', 'p'], [generic.id, copy.id, undefined], [live.id, copy.id, copiedProject.id],
    ], 'los que se reenvían iguales conservan su id; referencias de su espacio');
    assert.equal(new Set([po(999), po(1000), generic.id, live.id]).size, 4, 'los que cambian de equipo o propuesta son registros nuevos (testEquivalentWorkspacePriceReceipt)');
    assert.deepEqual(merged.proposalPriceLive, { 'p|eq': po(101), [`${copiedProject.id}|${copy.id}`]: live.id });
  });
  await check('1b. equipo copiado y propuesta no copiada: el registro vivo también sigue al equipo', () => {
    const side = (tag: Tag, n: number) => ws({
      equipmentCatalog: [equipment('eq', `Panel ${tag}`)], equipmentChanges: { eq: { scope: SCOPE, baseVersion: 1, revision: tag } },
      projects: tag === 'B' ? [project('solo-b', 'Solo B')] : [], proposalPriceLive: tag === 'B' ? { 'solo-b|eq': po(n) } : {},
    });
    const merged = mergeEquivalentWorkspaces(side('A', 1), side('B', 2), SCOPE) as Full;
    const copy = find(merged.equipmentCatalog, (item) => item.id !== 'eq');
    assert.deepEqual(merged.proposalPriceLive, { [`solo-b|${copy.id}`]: po(2) });
  });
  await check('2. una cotización imprime la firma de su espacio', () => {
    const side = (tag: Tag, id: string) => ws({
      quotationLibrary: { signatures: collection(signature('s', `Firma ${tag}`)), templates: collection(template('t', `Plantilla ${tag}`, { signatureId: 's' })) },
      quotations: [quotation(id, `Obra ${tag}`, { design: { ...emptyQuotationContent('2026-12-01').design, signatureId: 's', templateId: 't' } })], quotationChanges: { [id]: change() },
    });
    const merged = mergeEquivalentWorkspaces(side('A', 'qa'), side('B', 'qb'), SCOPE) as Full;
    const { signatures, templates } = merged.quotationLibrary;
    for (const tag of ['A', 'B'] as Tag[]) {
      const own = find(merged.quotations, (q) => q.projectLabel === `Obra ${tag}`);
      assert.match(printedSignature(own, signatures.items)?.name ?? '', new RegExp(`^Firma ${tag}`), `la cotización ${tag} imprime la firma ${tag}`);
      const ownTemplate = find(templates.items, (t) => t.name.startsWith(`Plantilla ${tag}`));
      assert.equal(own.design.templateId, ownTemplate.id);
      assert.match(find(signatures.items, (s) => s.id === ownTemplate.design.signatureId).name, new RegExp(`^Firma ${tag}`), `la plantilla ${tag} usa la firma ${tag}`);
    }
  });
  await check('2b. un borrador sin firma elegida conserva la predeterminada de su espacio', () => {
    const side = (tag: Tag, id: string) => ws({
      quotationLibrary: { signatures: collection(signature('s', `Firma ${tag}`, { isDefault: true })), templates: collection() },
      quotations: [quotation(id, `Obra ${tag}`)], quotationChanges: { [id]: change() },
    });
    const merged = mergeEquivalentWorkspaces(side('A', 'qa'), side('B', 'qb'), SCOPE) as Full;
    for (const tag of ['A', 'B'] as Tag[])
      assert.match(printedSignature(find(merged.quotations, (q) => q.projectLabel === `Obra ${tag}`), merged.quotationLibrary.signatures.items)?.name ?? '', new RegExp(`^Firma ${tag}`));
  });
  await check('3. con la principal en la papelera gana la secundaria y cada cotización sigue a la suya', () => {
    const side = (tag: Tag, isDeleted: boolean) => ws({
      projects: [project('p', `Propuesta ${tag}`, { isDeleted })], activeProjectId: 'p',
      quotations: [quotation(`q${tag}`, `Obra ${tag}`, { sourceProjectId: 'p' })], quotationChanges: { [`q${tag}`]: change() },
      pricePending: { observations: [observation(tag === 'A' ? 1 : 2, 'eq', { kind: 'observation', source: 'proposal', projectId: 'p' })], voids: [] },
    });
    const merged = mergeEquivalentWorkspaces(side('A', true), side('B', false), SCOPE) as Full;
    const kept = find(merged.projects, (p) => p.id === 'p');
    const copy = find(merged.projects, (p) => p.id !== 'p');
    assert.deepEqual([kept.client.name, kept.isDeleted, copy.isDeleted], ['Propuesta B', false, true]);
    assert.deepEqual(merged.quotations.map((q) => [q.id, q.sourceProjectId]), [['qA', copy.id], ['qB', 'p']]);
    assert.deepEqual(merged.pricePending.observations.map((o) => [o.projectId, o.id === po(1) || o.id === po(2)]), [[copy.id, false], ['p', true]]);
    assert.equal(merged.activeProjectId, 'p');
  });
  const initial = store.getState();
  async function boot(state: Record<string, unknown>) {
    store.setState(initial, true);
    flushSimulationStorePersistence();
    localStorage.clear();
    localStorage.setItem('solarsim-pro-storage', JSON.stringify({ state: { sidebarTheme: 'light', activeView: 'dashboard', ...state }, version: 0 }));
    const g = globalThis as { window?: unknown };
    g.window = { location: { origin: 'file://', pathname: '/index.html' }, electronAPI: { checkForUpdates: async () => ({ success: true }) } };
    try { await store.persist.rehydrate(); } finally { delete g.window; }
    await settleSessionAnnexPurge();
    return store.getState();
  }
  await check('4. normalizar la URL conserva los anexos descargados de la misma cuenta, y solo esos', async () => {
    const bytes = new TextEncoder().encode('%PDF-1.7 sintetico').buffer as ArrayBuffer;
    const sessions: Record<string, string> = {
      'att-propio': annexSessionKey(VARIANT, ORG, USER), 'att-puerto': annexSessionKey(`${PINNED}:443`, ORG, USER), 'att-canonico': annexSessionKey(PINNED, ORG, USER),
      'att-otra-org': annexSessionKey(VARIANT, 'org-otra', USER), 'att-otro-usuario': annexSessionKey(VARIANT, ORG, 'u-otro'), 'att-otro-servidor': annexSessionKey('https://otro.example.invalid', ORG, USER),
    };
    for (const [id, key] of Object.entries(sessions)) {
      await PDFAttachmentStorage.saveAttachment(id, 'p', `${id}.pdf`, bytes);
      remoteAnnexCacheIndex.record(id, { projectId: 'p', session: key, savedAt: stamp });
    }
    const state = await boot({ syncSettings: { ...session, serverUrl: VARIANT }, workspaceScope: featureScope(VARIANT, ORG), projects: [project('p', 'P', { syncServerUrl: VARIANT })], organizationWorkspaces: {} });
    assert.equal(state.syncSettings.serverUrl, PINNED);
    for (const id of ['att-propio', 'att-puerto', 'att-canonico']) {
      assert.equal(await PDFAttachmentStorage.hasAttachment(id), true, `${id}: sigue disponible sin conexión`);
      assert.equal(remoteAnnexCacheIndex.get(id)?.session, annexSessionKey(PINNED, ORG, USER), `${id}: se purgará al cerrar sesión`);
    }
    for (const id of ['att-otra-org', 'att-otro-usuario', 'att-otro-servidor']) assert.equal(await PDFAttachmentStorage.hasAttachment(id), false, `${id}: ajeno, se purga`);
  });
  // ── 2. Inventario ────────────────────────────────────────────────────────────────────────────────────────────────────
  /** El id que cada entidad tiene en los DOS espacios. Al ser únicos como texto, un cruce se ve en cualquier parte. */
  const ID: Record<WorkspaceEntity, string> = { folder: 'id-folder', client: 'id-client', equipment: 'id-equipment', company: 'id-company', signature: 'id-signature', template: 'id-template', project: 'id-project', price: po(7) };
  const linkedCustomization = (tag: Tag): Full['defaultDocumentCustomization'] => ({ ...DEFAULT_DOCUMENT_CUSTOMIZATION, attachedPdfs: [{ id: `att-${tag}`, title: `Ficha ${tag}`, fileName: `${tag}.pdf`, fileSize: 1, pageCount: 1, enabled: true, addToTableOfContents: true, uploadedAt: stamp, catalogItemId: ID.equipment }] });
  const linkedSpecs = (qty: number) => ({ ...structuredClone(BENCHMARK_PROJECT).specs,
    panels: [{ id: 'grupo-panel', brandModel: 'Panel', quantity: qty, catalogItemId: ID.equipment, genericPriceInfo: { priceUSD: 100, observedAt: stamp, observationId: ID.price } }],
    inverters: [{ id: 'grupo-inversor', brandModel: 'Inversor', quantity: 1, catalogItemId: ID.equipment, genericPriceInfo: { priceUSD: 100, observedAt: stamp, observationId: ID.price } }],
    batteries: [{ id: 'grupo-bateria', brandModel: 'Batería', quantity: 1, catalogItemId: ID.equipment, genericPriceInfo: { priceUSD: 100, observedAt: stamp, observationId: ID.price } }],
  }) as unknown as ProjectSimulation['specs'];
  const linkedProject = (id: string, tag: Tag, extra: Partial<ProjectSimulation> = {}) => project(id, `${tag} ${id === ID.project ? 'principal' : 'otra'}`, {
    folderId: ID.folder, clientId: ID.client, companyProfileId: ID.company, specs: linkedSpecs(tag === 'A' ? 10 : 20), customization: linkedCustomization(tag),
    commercial: { status: 'draft', reports: [{ id: `rep-${id}-${tag}`, projectId: id, type: 'note', title: tag, date: stamp, createdAt: stamp, updatedAt: stamp }] } as unknown as ProjectSimulation['commercial'],
    ...extra,
  });
  const linkedQuotation = (id: string, tag: Tag) => quotation(id, `${tag} cotización`, {
    folderId: ID.folder, clientId: ID.client, sourceProjectId: ID.project,
    design: { ...emptyQuotationContent('2026-12-01').design, signatureId: ID.signature, stampId: ID.signature, templateId: ID.template },
    items: [{ id: `linea-${tag}`, description: tag, quantity: 1, unitPrice: 1, catalogItemId: ID.equipment }] as unknown as QuotationRecord['items'],
    attachments: [{ id: `adj-${tag}`, name: tag, catalogItemId: ID.equipment, sourceProjectId: ID.project }] as unknown as QuotationRecord['attachments'],
  });
  const childOf = (tag: Tag) => linkedProject('id-child', tag, { proposalLink: { parentId: ID.project, color: '#123456' } as unknown as ProjectSimulation['proposalLink'] });
  /** Un espacio con TODAS las entidades, los mismos ids en los dos lados y todo con cambios sin enviar. */
  function inventorySide(tag: Tag, options: { trashed?: boolean; factory?: boolean } = {}): Full {
    const main = linkedProject(ID.project, tag, { isDeleted: !!options.trashed });
    const beforeSpecs = linkedSpecs(1);
    const activity = (id: string, targetType: AgentActivityEntry['targetType'], targetId: string, extra: Partial<AgentActivityEntry> = {}): AgentActivityEntry => ({ id: `act-${id}-${tag}`, at: stamp, source: 'app', tool: 'x', kind: 'update', targetType, targetId, title: tag, changes: [], status: 'applied', ...extra } as AgentActivityEntry);
    return ws({
      folders: [{ id: ID.folder, name: `${tag} carpeta`, visibility: 'organization', organizationId: ORG, createdById: USER, version: 1, baseVersion: 1, createdAt: stamp, updatedAt: stamp } as unknown as Full['folders'][number]],
      folderChanges: { [ID.folder]: change() },
      clients: [{ id: ID.client, name: `${tag} cliente`, organizationId: ORG, createdById: USER, version: 1, baseVersion: 1, createdAt: stamp, updatedAt: stamp } as unknown as Full['clients'][number]],
      clientChanges: { [ID.client]: change() },
      equipmentCatalog: [equipment(ID.equipment, `${tag} equipo`)], equipmentChanges: { [ID.equipment]: { scope: SCOPE, baseVersion: 1, revision: tag } },
      companies: [...(emptyWorkspace() as Full).companies, { ...DEFAULT_LOCAL_COMPANY, id: ID.company, name: `${tag} empresa`, isDefault: false }],
      activeCompanyId: options.factory ? DEFAULT_LOCAL_COMPANY.id : ID.company,
      localUserProfile: { ...(emptyWorkspace() as Full).localUserProfile, activeCompanyId: options.factory ? DEFAULT_LOCAL_COMPANY.id : ID.company },
      documentTemplatesByCompany: { [ID.company]: linkedCustomization(tag) }, defaultDocumentCustomization: options.factory ? DEFAULT_DOCUMENT_CUSTOMIZATION : linkedCustomization(tag),
      quotationLibrary: {
        signatures: collection(signature(ID.signature, `${tag} firma`)),
        templates: { ...collection(template(ID.template, `${tag} plantilla`, { signatureId: ID.signature })), deletions: [{ id: `plantilla-borrada-${tag}`, baseVersion: 1, operationId: tag, record: template(`plantilla-borrada-${tag}`, `${tag} borrada`, { signatureId: ID.signature }) }] as unknown as Full['quotationLibrary']['templates']['deletions'] },
      },
      projects: [main, childOf(tag)], activeProjectId: ID.project,
      projectDeletionQueue: [{ id: `borrada-${tag}`, scope: SCOPE, baseVersion: 1, project: linkedProject(`borrada-${tag}`, tag) }] as unknown as Full['projectDeletionQueue'],
      projectConflicts: { [`${SCOPE}|${ID.project}`]: { projectId: ID.project, scope: SCOPE, localProject: main, serverProject: project(ID.project, 'servidor'), serverVersion: 9, detectedAt: stamp } as unknown as Full['projectConflicts'][string] },
      snapshotsByProject: { [ID.project]: [{ id: `punto-${tag}`, projectId: ID.project, name: tag, createdAt: stamp, data: main } as unknown as Full['snapshotsByProject'][string][number]] },
      quotations: [linkedQuotation('id-quotation', tag)], quotationChanges: { 'id-quotation': change() },
      quotationDeletionQueue: [{ id: `cot-borrada-${tag}`, baseVersion: 1, operationId: tag, quotation: linkedQuotation(`cot-borrada-${tag}`, tag) }] as unknown as Full['quotationDeletionQueue'],
      // El derivado va antes que su origen: el orden de la cola no importa. `supplierName` dice de qué espacio es cada uno.
      pricePending: { observations: [
        observation(8, ID.equipment, { source: 'proposal', derivedFromId: ID.price, supplierName: `${tag} derivado` }),
        observation(7, ID.equipment, { kind: 'observation', source: 'proposal', projectId: ID.project, supplierName: `${tag} precio` }),
      ], voids: [] },
      proposalPriceLive: { [`${ID.project}|${ID.equipment}`]: ID.price },
      agentActivity: [
        activity('nueva', 'project', ID.project, { at: later, subject: { proposalId: ID.project, label: tag, outsideOpen: false }, undo: { before: { specs: beforeSpecs }, afterFingerprint: digestFingerprint(fingerprint({ specs: main.specs })) } }),
        activity('vieja', 'project', ID.project, { undo: { before: { specs: linkedSpecs(2) }, afterFingerprint: digestFingerprint(fingerprint({ specs: beforeSpecs })) } }),
        activity('lote', 'equipment', ID.equipment, { undo: { op: 'catalog', priceObservationIds: [ID.price], before: { updated: { [ID.equipment]: { displayName: 'antes' } }, created: { [ID.equipment]: 'huella' } }, afterFingerprint: '' } }),
        activity('cliente', 'client', ID.client),
      ],
    });
  }
  type Row = { table: string; references: Readonly<Record<string, string>>; tag: Tag; document: object };
  const tagOf = (text: string | undefined): Tag => { assert.match(text ?? '', /^[AB]( |$)/); return text![0] as Tag; };
  /** Todo documento del espacio que referencia a otro, con su tabla y el espacio del que viene. */
  function referencingDocuments(w: Full): Row[] {
    const row = (table: string, references: Readonly<Record<string, string>>, tag: Tag, document: object): Row => ({ table, references, tag, document });
    const proposal = (table: string, p: ProjectSimulation) => row(table, PROJECT_REFERENCES, tagOf(p.client.name), p);
    const conflicts = Object.values(w.projectConflicts);
    const snapshots = Object.values(w.snapshotsByProject).flat();
    const withoutDocuments = <T extends object>(value: T, ...fields: string[]) => Object.fromEntries(Object.entries(value).filter(([key]) => !fields.includes(key)));
    return [
      ...w.projects.map((p) => proposal('propuesta', p)), ...w.projectDeletionQueue.map((c) => proposal('propuesta (cola de borrado)', c.project!)),
      ...snapshots.map((s) => row('punto de historial', SNAPSHOT_REFERENCES, s.id.slice(-1) as Tag, withoutDocuments(s, 'data'))),
      ...snapshots.map((s) => proposal('propuesta (historial)', s.data)),
      ...conflicts.map((c) => row('conflicto', CONFLICT_REFERENCES, tagOf(c.localProject!.client.name), withoutDocuments(c, 'localProject', 'serverProject'))),
      ...conflicts.map((c) => proposal('propuesta (conflicto)', c.localProject!)), ...w.quotations.map((q) => row('cotización', QUOTATION_REFERENCES, tagOf(q.projectLabel), q)),
      ...w.quotationDeletionQueue.map((c) => row('cotización (cola de borrado)', QUOTATION_REFERENCES, tagOf(c.quotation!.projectLabel), c.quotation!)),
      ...w.quotationLibrary.templates.items.map((t) => row('plantilla', TEMPLATE_REFERENCES, tagOf(t.name), t)),
      ...w.quotationLibrary.templates.deletions.map((c) => row('plantilla (cola de borrado)', TEMPLATE_REFERENCES, tagOf(c.record!.name), c.record!)),
      ...w.pricePending.observations.map((o) => row('precio pendiente', OBSERVATION_REFERENCES, tagOf(o.supplierName), o)),
      ...w.agentActivity.map((e) => row('actividad', ACTIVITY_REFERENCES, e.title as Tag, e)),
    ];
  }
  const isReference = ([, target]: [string, string]) => !target.startsWith('fija: ');
  const valuesAt = (document: object, path: string, target: string): string[] => {
    const found: string[] = [];
    mapReferences(document, { [path]: target as WorkspaceEntity }, (_entity, id) => { found.push(id); return id; });
    return found;
  };
  /** Id final de cada entidad de un lado, localizado por su contenido. */
  function finalIds(w: Full, tag: Tag): Record<WorkspaceEntity, string> {
    const own = <T extends { id: string }>(items: readonly T[], name: (item: T) => string | undefined) => find(items, (item) => (name(item) ?? '').startsWith(`${tag} `)).id;
    return {
      folder: own(w.folders, (f) => f.name), client: own(w.clients, (c) => c.name), equipment: own(w.equipmentCatalog, (e) => e.displayName), company: own(w.companies, (c) => c.name),
      signature: own(w.quotationLibrary.signatures.items, (s) => s.name), template: own(w.quotationLibrary.templates.items, (t) => t.name),
      project: find(w.projects, (p) => p.client.name.startsWith(`${tag} principal`)).id, price: find(w.pricePending.observations, (o) => o.supplierName === `${tag} precio`).id,
    };
  }
  const same = (actual: unknown, expected: unknown, message: string) => assert.deepEqual(JSON.parse(JSON.stringify(actual)), JSON.parse(JSON.stringify(expected)), message);
  await check('inventario: los espacios de prueba siembran TODAS las referencias de las tablas', () => {
    const missing = new Set<string>();
    const seeded = referencingDocuments(inventorySide('A'));
    for (const row of seeded) for (const [path, target] of Object.entries(row.references).filter(isReference)) {
      const peers = seeded.filter((other) => other.references === row.references);
      if (!peers.some((other) => valuesAt(other.document, path, target).includes(ID[target as WorkspaceEntity]))) missing.add(`${row.table}.${path}`);
    }
    assert.deepEqual([...missing], [], 'una referencia nueva de workspaceReferences.ts se siembra en inventorySide');
    const exercised = new Set<unknown>(seeded.map((row) => row.references));
    for (const [name, table] of Object.entries({ PROJECT_REFERENCES, QUOTATION_REFERENCES, TEMPLATE_REFERENCES, SIGNATURE_REFERENCES, FOLDER_REFERENCES, CLIENT_REFERENCES, COMPANY_REFERENCES, EQUIPMENT_REFERENCES, OBSERVATION_REFERENCES, VOID_REFERENCES, SNAPSHOT_REFERENCES, CONFLICT_REFERENCES, ACTIVITY_REFERENCES }))
      assert.ok(exercised.has(table) || !Object.entries(table).some(isReference), `${name} tiene referencias y ningún documento la recorre`);
  });
  for (const swap of [false, true]) {
    const label = swap ? 'la principal en la papelera (el secundario conserva el id de la propuesta)' : 'el principal conserva todos los ids';
    const a = inventorySide('A', { trashed: swap, factory: swap });
    const b = inventorySide('B');
    const untouched = structuredClone([a, b]);
    const merged = mergeEquivalentWorkspaces(a, b, SCOPE) as Full;
    await check(`inventario, ${label}: cada referencia apunta a lo de su espacio`, () => {
      same([a, b], untouched, 'la fusión no muta los espacios');
      const ids = { A: finalIds(merged, 'A'), B: finalIds(merged, 'B') };
      for (const entity of WORKSPACE_ENTITIES) {
        assert.notEqual(ids.A[entity], ids.B[entity], `${entity}: hay una versión por espacio`);
        // Con la propuesta del principal copiada, los dos precios cambian de referencias: ninguno conserva el id.
        if (swap && entity === 'price') assert.ok(!Object.values(ids).some((own) => own.price === ID.price));
        else assert.equal(ids[swap && entity === 'project' ? 'B' : 'A'][entity], ID[entity], `${entity}: quién conserva el id`);
      }
      const wrong: string[] = [];
      for (const { table, references, tag, document } of referencingDocuments(merged)) for (const [path, target] of Object.entries(references).filter(isReference)) {
        const own = path === 'commercial.reports.[].projectId' ? (document as ProjectSimulation).id : ids[tag][target as WorkspaceEntity];
        for (const id of valuesAt(document, path, target)) if (id !== own) wrong.push(`${tag} ${table}.${path} → ${id} (se esperaba ${own})`);
      }
      assert.deepEqual(wrong, []);
      // Sin tablas: ningún id del otro lado en ninguna parte de lo de cada espacio (también claves e ids sin sufijo «Id»).
      const entityOf = (tag: Tag) => merged.agentActivity.filter((e) => e.title === tag);
      for (const tag of ['A', 'B'] as Tag[]) {
        const other = tag === 'A' ? 'B' : 'A';
        const text = JSON.stringify([referencingDocuments(merged).filter((row) => row.tag === tag).map((row) => row.document), entityOf(tag), merged.companies.filter((c) => c.name.startsWith(`${tag} `))]);
        for (const entity of WORKSPACE_ENTITIES) assert.ok(!text.includes(`"${ids[other][entity]}"`), `${tag} nombra ${ids[other][entity]} (${entity} de ${other})`);
      }
      const child = (tag: Tag) => find(merged.projects, (p) => p.client.name.startsWith(`${tag} otra`));
      assert.equal(child('B').proposalLink?.parentId, ids.B.project);
      assert.equal(child('A').proposalLink?.parentId, swap ? null : ID.project, 'una principal copiada en la papelera no se puede enlazar: la API lo rechazaría');
      // Mapas con ids en la clave y campos sueltos.
      for (const tag of ['A', 'B'] as Tag[]) {
        assert.equal(merged.proposalPriceLive[`${ids[tag].project}|${ids[tag].equipment}`], ids[tag].price);
        same(merged.documentTemplatesByCompany[ids[tag].company].attachedPdfs?.map((pdf) => [pdf.id, pdf.catalogItemId]), [[`att-${tag}`, ids[tag].equipment]], 'plantilla de documento de su empresa');
        same(merged.snapshotsByProject[ids[tag].project].map((s) => [s.id, s.projectId, s.data.id]), [[`punto-${tag}`, ids[tag].project, ids[tag].project]], 'historial');
        const entry = (name: string) => find(merged.agentActivity, (e) => e.id === `act-${name}-${tag}`);
        assert.deepEqual(['nueva', 'lote', 'cliente'].map((name) => entry(name).targetId), [ids[tag].project, ids[tag].equipment, ids[tag].client]);
        same([entry('lote').undo?.before.updated, entry('lote').undo?.before.created].map((r) => Object.keys(r as object)), [[ids[tag].equipment], [ids[tag].equipment]], 'lote de catálogo');
        const own = find(merged.projects, (p) => p.id === ids[tag].project);
        assert.ok(matchesFingerprint(entry('nueva').undo!.afterFingerprint, { specs: own.specs }), `${tag}: el último cambio del asistente se puede deshacer`);
        assert.ok(matchesFingerprint(entry('vieja').undo!.afterFingerprint, entry('nueva').undo!.before), `${tag}: y después el anterior`);
      }
      const active = swap ? 'B' : 'A';
      assert.equal(merged.activeProjectId, ids[active].project);
      assert.deepEqual([merged.activeCompanyId, merged.localUserProfile.activeCompanyId], [ids[active].company, ids[active].company]);
      assert.equal(merged.defaultDocumentCustomization.attachedPdfs?.[0].catalogItemId, ids[active].equipment);
      const conflict = merged.projectConflicts[`${SCOPE}|${ID.project}`];
      assert.equal(tagOf(conflict.localProject!.client.name), active, 'el conflicto viaja con quien conserva el id');
      assert.equal(conflict.serverProject.client.name, 'servidor');
    });
    await check(`idempotencia, ${label}: repetir la fusión no cambia nada ni crea copias`, () => {
      const ids = (w: Full) => [w.folders, w.clients, w.equipmentCatalog, w.companies, w.quotationLibrary.signatures.items, w.quotationLibrary.templates.items, w.projects, w.quotations, w.pricePending.observations].map((items) => items.map((item) => item.id));
      assert.deepEqual(ids(merged).map((list) => new Set(list).size), [2, 2, 2, 3, 2, 2, 4, 2, 4]);
      assert.deepEqual(ids(mergeEquivalentWorkspaces(a, b, SCOPE) as Full), ids(merged), 'desde cero: los mismos ids');
      const twice = mergeEquivalentWorkspaces(merged, b, SCOPE) as Full;
      same(twice, merged, 'segunda vez');
      same(mergeEquivalentWorkspaces(twice, b, SCOPE), merged, 'tercera vez');
    });
  }
  // ── 3. Casos que las tablas no expresan ──────────────────────────────────────────────────────────────────────────────
  await check('un documento sin cambios pendientes no se toca: sus referencias son del servidor', () => {
    const synced = linkedProject('sincronizada', 'B', { syncStatus: 'synced' });
    const sent = linkedQuotation('enviada', 'B');
    const b = inventorySide('B');
    const merged = mergeEquivalentWorkspaces(inventorySide('A'), { ...b, projects: [...b.projects, synced], quotations: [...b.quotations, sent] }, SCOPE) as Full;
    same(find(merged.projects, (p) => p.id === 'sincronizada'), synced, 'propuesta');
    same(find(merged.quotations, (q) => q.id === 'enviada'), sent, 'cotización');
  });
  await check('un grupo vinculado por su id o por el nombre exacto sigue a su equipo', () => {
    const side = (tag: Tag) => ws({
      equipmentCatalog: [equipment('eq', tag === 'A' ? 'Panel' : 'Panel ajustado')], equipmentChanges: { eq: { scope: SCOPE, baseVersion: 1, revision: tag } },
      projects: [project(`p${tag}`, tag, { specs: { ...linkedSpecs(1), panels: [{ id: 'eq', brandModel: 'x', quantity: 1 }, { id: 'g2', brandModel: tag === 'A' ? 'Panel' : 'Panel ajustado', quantity: 1 }, { id: 'eq', brandModel: 'a mano', quantity: 1, manualModel: true }] } as unknown as ProjectSimulation['specs'] })],
    });
    const merged = mergeEquivalentWorkspaces(side('A'), side('B'), SCOPE) as Full;
    const copy = find(merged.equipmentCatalog, (e) => e.id !== 'eq');
    const linked = (id: string) => find(merged.projects, (p) => p.id === id).specs.panels!.map((g) => resolveGroupCatalogItem(g, 'panel', merged.equipmentCatalog)?.id ?? null);
    assert.deepEqual(linked('pA'), ['eq', 'eq', null]);
    assert.deepEqual(linked('pB'), [copy.id, copy.id, null]);
  });
  await check('carpeta y cliente borrados en un espacio: lo pendiente del otro pierde solo ese enlace', () => {
    const base = inventorySide('B');
    const b: Full = { ...base, folderChanges: {}, clientChanges: {} };
    const a = ws({ folderDeletionQueue: [{ id: ID.folder, baseVersion: 1, operationId: 'x' }] as unknown as Full['folderDeletionQueue'], clientDeletionQueue: [{ id: ID.client, baseVersion: 1, operationId: 'y' }] as unknown as Full['clientDeletionQueue'] });
    const merged = mergeEquivalentWorkspaces(a, b, SCOPE) as Full;
    for (const doc of [...merged.projects, ...merged.quotations]) assert.deepEqual([doc.folderId, doc.clientId], [undefined, undefined], doc.id);
    same(mergeEquivalentWorkspaces(merged, b, SCOPE), merged, 'repetir');
  });
  await check('el precio vivo de una propuesta es el del espacio cuya versión se conservó', () => {
    const side = (tag: Tag, syncStatus: 'synced' | 'pending') => ws({ projects: [project('p', tag, { syncStatus })], proposalPriceLive: { 'p|eq': po(tag === 'A' ? 1 : 2) } });
    assert.deepEqual((mergeEquivalentWorkspaces(side('A', 'synced'), side('B', 'pending'), SCOPE) as Full).proposalPriceLive, { 'p|eq': po(2) });
    assert.deepEqual((mergeEquivalentWorkspaces(side('A', 'pending'), side('B', 'synced'), SCOPE) as Full).proposalPriceLive, { 'p|eq': po(1) });
  });
  await check('una cadena de propuestas enlazadas sigue entera en su espacio', () => {
    const chain = (tag: Tag) => ws({ projects: ['p3', 'p2', 'p1'].map((id) => project(id, id === 'p1' ? `${tag} p1` : 'igual', {
      proposalLink: { parentId: id === 'p1' ? null : `p${Number(id[1]) - 1}`, color: '#123456' } as unknown as ProjectSimulation['proposalLink'],
    })) });
    const merged = mergeEquivalentWorkspaces(chain('A'), chain('B'), SCOPE) as Full;
    const root = find(merged.projects, (p) => p.client.name.startsWith('B p1'));
    assert.equal(root.id.startsWith('proj-'), true);
    // Iguales tal como estaban guardadas: una sola, y con la principal de quien conserva el id.
    assert.deepEqual(merged.projects.filter((p) => p.id.startsWith('p') && !p.id.startsWith('proj-')).map((p) => [p.id, p.proposalLink?.parentId]), [['p3', 'p2'], ['p2', 'p1'], ['p1', null]]);
    same(mergeEquivalentWorkspaces(merged, chain('B'), SCOPE), merged, 'repetir');
  });
  await check('el registro de anexos manuales pasa a la URL canónica; si dos claves coinciden, la más reciente', () => {
    const registry = createManualAnnexRegistry(null);
    registry.set(manualAnnexKey(VARIANT, ORG, 'p', 'x'), { status: 'conflict', sha256: 'h', updatedAt: later });
    registry.set(manualAnnexKey(PINNED, ORG, 'p', 'x'), { status: 'pending', updatedAt: stamp });
    registry.set(manualAnnexKey('https://otro.example.invalid', ORG, 'p', 'x'), { status: 'synced', updatedAt: stamp });
    registry.rekey(canonicalServerText(PINNED));
    assert.equal(registry.get(manualAnnexKey(PINNED, ORG, 'p', 'x'))?.status, 'conflict');
    assert.equal(registry.get(manualAnnexKey(VARIANT, ORG, 'p', 'x')), undefined);
    assert.equal(registry.get(manualAnnexKey('https://otro.example.invalid', ORG, 'p', 'x'))?.status, 'synced');
  });
  store.setState(initial, true);
  localStorage.clear();
  if (failures.length) throw new Error(`${failures.join('\n')}\n${failures.length} caso(s) fallan.`);
});

await section('EquivalentWorkspaceRemerge', async () => {
  const ORG = 'org-qa-refusion';
  const SCOPE = featureScope(PINNED, ORG);
  const change = () => ({ revision: 'rev', ownerId: USER, baseVersion: 1 });
  const changesOf = (items: readonly { id: string }[]) => Object.fromEntries(items.map((item) => [item.id, change()]));
  const base = structuredClone(BENCHMARK_PROJECT) as ProjectSimulation;
  const project = (id: string, name: string, extra: Partial<ProjectSimulation> = {}): ProjectSimulation => ({ ...base, id, createdAt: stamp, updatedAt: stamp, client: { ...base.client, name, projectId: `SP-2026-${id}`, quoteNumber: `C-${id}` }, organizationId: ORG, syncServerUrl: PINNED, version: 3, baseVersion: 3, isDeleted: false, syncStatus: 'pending', ...extra });
  const link = (parentId: string | null) => ({ parentId, color: '#123456' }) as unknown as ProjectSimulation['proposalLink'];
  const equipment = (id: string, name: string): SolarEquipmentItem => ({ id, type: 'panel', brand: 'X', modelSeries: 'X', displayName: name, organizationId: ORG, syncServerUrl: PINNED, version: 1, baseVersion: 1, createdAt: stamp, updatedAt: stamp });
  const signature = (id: string, name: string, isDefault: boolean): QuotationSignature => ({ id, kind: 'signature', name, role: '', image: `data:image/png;base64,${name}`, isDefault, version: 1, baseVersion: 1, createdById: USER, createdBy: 'QA', createdAt: stamp, updatedAt: stamp });
  const merge = (a: OrganizationWorkspace, b: OrganizationWorkspace) => mergeEquivalentWorkspaces(a, b, SCOPE) as Full;
  const plain = <T,>(value: T): T => JSON.parse(JSON.stringify(value));
  const failures: string[] = [];
  function check(name: string, run: () => void) {
    try { run(); } catch (error) { failures.push(`✗ ${name}\n    ${(error as Error).message.split('\n').slice(0, 25).join('\n    ')}`); }
  }
  /** Segunda y tercera fusión, con el mismo secundario y consigo mismo: nada cambia. */
  function assertStable(merged: Full, b: Full, label = '') {
    const expected = plain(merged);
    const twice = merge(merged, b);
    assert.deepEqual(plain(twice), expected, `${label}segunda fusión`);
    assert.deepEqual(plain(merge(twice, b)), expected, `${label}tercera fusión`);
    assert.deepEqual(plain(merge(merged, merged)), expected, `${label}consigo mismo`);
  }
  // ── 1. Iguales tal como estaban guardados, distintos con sus referencias resueltas ───────────────────────────────────
  for (const trashedSide of ['A', 'B'] as const) check(`cotización igual en los dos lados y su propuesta en la papelera solo en ${trashedSide}: una, con la propuesta viva`, () => {
    const side = (tag: 'A' | 'B') => {
      const quotations = [quotation('q', 'Obra', { sourceProjectId: 'P' })];
      return ws({ projects: [project('P', `Propuesta ${tag}`, { isDeleted: tag === trashedSide })], quotations, quotationChanges: changesOf(quotations) });
    };
    const b = side('B');
    const merged = merge(side('A'), b);
    assert.deepEqual(merged.quotations.map((q) => [q.id, q.sourceProjectId]), [['q', 'P']]);
    assert.equal(merged.projects.find((p) => p.id === 'P')?.isDeleted, false, 'el id se lo queda la propuesta viva');
    assertStable(merged, b);
  });
  check('cotización igual en los dos lados y su propuesta viva y distinta en cada uno: una cotización por propuesta', () => {
    const side = (tag: 'A' | 'B') => {
      const quotations = [quotation('q', 'Obra', { sourceProjectId: 'P' })];
      return ws({ projects: [project('P', `Propuesta ${tag}`)], quotations, quotationChanges: changesOf(quotations) });
    };
    const b = side('B');
    const merged = merge(side('A'), b);
    const copy = merged.projects.find((p) => p.id !== 'P')!;
    assert.deepEqual(merged.quotations.map((q) => [q.projectLabel, q.sourceProjectId]), [['Obra', 'P'], ['Obra (copia local)', copy.id]]);
    assertStable(merged, b);
  });
  check('propuesta igual en los dos lados y su principal en la papelera solo en el principal: conserva el enlace', () => {
    const side = (tag: 'A' | 'B') => ws({ projects: [project('P', `Principal ${tag}`, { isDeleted: tag === 'A' }), project('H', 'Hija', { proposalLink: link('P') })] });
    const b = side('B');
    const merged = merge(side('A'), b);
    assert.deepEqual(merged.projects.filter((p) => p.client.name.startsWith('Hija')).map((p) => [p.id, p.proposalLink?.parentId]), [['H', 'P']]);
    assertStable(merged, b);
  });
  // ── 2. Enlaces en ciclo que no se estabilizan ────────────────────────────────────────────────────────────────────────
  /**
   * Anillos de propuestas iguales en los dos espacios: cada una cuelga de la siguiente. En el principal, que ya se fusionó
   * antes, `copied` de ellas cuelgan de la copia de la siguiente: son iguales en los dos lados solo si esa siguiente se vuelve
   * a copiar. Con un número impar de esos enlaces la condición da la vuelta al anillo negada y no hay punto fijo. Sin
   * `withCopies` esas copias ya no están (se vaciaron de la papelera): no queda rastro de la fusión anterior.
   */
  function rings(sizes: readonly number[], copied: (size: number) => number, loose: number, withCopies: boolean): { a: Full; b: Full } {
    const a: ProjectSimulation[] = [];
    const b: ProjectSimulation[] = [];
    for (const [ring, size] of sizes.entries()) {
      const id = (index: number) => `r${ring}-${index % size}`;
      const docs = Array.from({ length: size }, (_, index) => project(id(index), `Anillo ${ring} ${index}`, { proposalLink: link(id(index + 1)) }));
      const copyOf = (index: number) => merge(ws({ projects: [project(id(index), 'Otra')] }), ws({ projects: [docs[index % size]] })).projects.find((p) => p.id !== id(index))!;
      const copies = Array.from({ length: copied(size) }, (_, index) => copyOf(index + 1));
      a.push(...docs.map((doc, index) => (copies[index] ? { ...doc, proposalLink: link(copies[index].id) } : doc)), ...(withCopies ? copies : []));
      b.push(...docs);
    }
    for (let index = 0; index < loose; index++) {
      a.push(project(`s${index}`, `Suelta ${index}`));
      b.push(project(`s${index}`, `Suelta ${index}`));
    }
    return { a: ws({ projects: a }), b: ws({ projects: b }) };
  }
  // El primero repite estado enseguida; antes seguía hasta el tope (una pasada por propuesta). Los segundos solo lo repiten
  // tras el mínimo común múltiplo de sus vueltas: los corta el número de niveles posibles. El plazo es holgado a propósito.
  for (const withCopies of [true, false]) for (const [name, sizes, copied, loose] of [
    ['un anillo entre 555 propuestas', [3], (size: number) => size, 552], ['anillos de 5, 7, 11, 13, 17 y 19', [5, 7, 11, 13, 17, 19], () => 1, 0],
  ] as const)
    check(`${name}${withCopies ? '' : ', sin las copias anteriores'}: termina pronto y cada enlace apunta a una propuesta que existe`, () => {
      const { a, b } = rings(sizes, copied, loose, withCopies);
      const started = performance.now();
      const merged = merge(a, b);
      const elapsed = performance.now() - started;
      assert.ok(elapsed < 5_000, `tardó ${Math.round(elapsed)} ms`);
      const present = new Set(merged.projects.map((p) => p.id));
      assert.equal(present.size, merged.projects.length, 'sin ids repetidos');
      for (const p of merged.projects) assert.ok(!p.proposalLink?.parentId || present.has(p.proposalLink.parentId), `${p.id} cuelga de ${p.proposalLink?.parentId}`);
      for (const p of [...a.projects, ...b.projects]) assert.ok(present.has(p.id), `se perdió ${p.id}`);
      assertStable(merged, b);
    });
  check('enlaces con varios resultados estables: refusionar repite el de la primera fusión', () => {
    const a = ws({ projects: [project('p0', 'uno', { isDeleted: true, proposalLink: link('p2') }), project('p2', 'uno', { proposalLink: link('p3') }), project('p3', 'uno', { isDeleted: true, proposalLink: link('p2') })] });
    const b = ws({ projects: [project('p0', 'uno', { isDeleted: true, proposalLink: link('p2') }), project('p2', 'uno', { proposalLink: link('p0') }), project('p3', 'uno', { proposalLink: link('p0') })] });
    assertStable(merge(a, b), b);
  });
  // ── 3. Parejas aleatorias ────────────────────────────────────────────────────────────────────────────────────────────
  /** Generador con semilla (mulberry32): la misma semilla da siempre los mismos espacios. */
  function seeded(seed: number) {
    let state = seed >>> 0;
    const next = () => { state = (state + 0x6d2b79f5) >>> 0; let t = state; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    return { chance: (p: number) => next() < p, pick: <T,>(items: readonly T[]): T => items[Math.floor(next() * items.length)] };
  }
  type Random = ReturnType<typeof seeded>;
  const PROJECTS = ['p1', 'p2', 'p3', 'p4'];
  /** Un espacio pequeño con pocos ids y pocos nombres: los choques, iguales y distintos, son frecuentes. */
  function randomSide(r: Random): Full {
    const name = () => r.pick(['uno', 'dos']);
    const maybe = (ids: readonly string[]) => (r.chance(0.6) ? r.pick(ids) : undefined);
    const some = <T,>(ids: readonly string[], make: (id: string) => T) => ids.filter(() => r.chance(0.75)).map(make);
    const dirty = <T extends { id: string }>(items: T[]) => changesOf(items.filter(() => r.chance(0.75)));
    const folders = some(['f'], (id) => ({ id, name: name(), visibility: 'organization', organizationId: ORG, createdById: USER, version: 1, baseVersion: 1, createdAt: stamp, updatedAt: stamp })) as unknown as Full['folders'];
    const clients = some(['c'], (id) => ({ id, name: name(), organizationId: ORG, createdById: USER, version: 1, baseVersion: 1, createdAt: stamp, updatedAt: stamp })) as unknown as Full['clients'];
    const equipmentCatalog = some(['e'], (id) => equipment(id, name()));
    const signatures = some(['s1', 's2'], (id) => signature(id, name(), r.chance(0.5)));
    const projects = some(PROJECTS, (id) => project(id, name(), {
      isDeleted: r.chance(0.3), syncStatus: r.chance(0.85) ? 'pending' : 'synced', folderId: maybe(['f']), clientId: maybe(['c']),
      specs: { panels: [{ id: 'g', brandModel: 'x', quantity: 1, catalogItemId: maybe(['e']) }] } as unknown as ProjectSimulation['specs'],
      ...(r.chance(0.7) ? { proposalLink: link(r.pick(PROJECTS.filter((other) => other !== id))) } : {}),
    }));
    const quotations = some(['q1', 'q2'], (id) => quotation(id, name(), {
      folderId: maybe(['f']), clientId: maybe(['c']), sourceProjectId: maybe(PROJECTS), status: r.pick(['draft', 'issued']),
      design: { ...emptyQuotationContent('2026-12-01').design, showSignature: r.chance(0.7), ...(r.chance(0.5) ? { signatureId: r.pick(['s1', 's2']) } : {}) },
      items: [{ id: 'l', description: 'x', quantity: 1, unitPrice: 1, catalogItemId: maybe(['e']) }] as unknown as QuotationRecord['items'],
    }));
    const gone = <T extends { id: string }>(id: string, items: readonly T[]) => (!items.some((item) => item.id === id) && r.chance(0.4) ? [{ id, baseVersion: 1, scope: SCOPE, operationId: 'x' }] : []);
    return ws({
      folders, folderChanges: dirty(folders), folderDeletionQueue: gone('f', folders) as unknown as Full['folderDeletionQueue'],
      clients, clientChanges: dirty(clients), clientDeletionQueue: gone('c', clients) as unknown as Full['clientDeletionQueue'],
      equipmentCatalog, equipmentChanges: Object.fromEntries(Object.keys(dirty(equipmentCatalog)).map((id) => [id, { scope: SCOPE, baseVersion: 1, revision: 'x' }])),
      quotationLibrary: { signatures: { items: signatures, changes: dirty(signatures), deletions: [], cursor: null }, templates: { items: [], changes: {}, deletions: [], cursor: null } },
      projects, projectDeletionQueue: gone('p1', projects) as unknown as Full['projectDeletionQueue'],
      quotations, quotationChanges: dirty(quotations), quotationDeletionQueue: gone('q1', quotations) as unknown as Full['quotationDeletionQueue'],
    });
  }
  /**
   * Precios en cola, sobre una pareja ya creada: el mismo id es siempre el mismo registro, esté en un espacio o en los dos.
   * Con su propio generador: las semillas siguen dando los mismos documentos.
   */
  function withRandomPrices(seed: number, ...sides: [Full, Full]): [Full, Full] {
    const r = seeded(seed ^ 0x5bd1e995);
    const po = (n: number) => `po-00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
    const common = { priceUSD: 100, observedAt: stamp, scope: SCOPE, userId: USER };
    const records = [
      { ...common, id: po(3), equipmentId: r.pick(['e', 'otro']), kind: 'generic' as const, source: 'proposal' as const, derivedFromId: po(r.pick([1, 2])) },
      { ...common, id: po(1), equipmentId: r.pick(['e', 'otro']), kind: 'observation' as const, source: 'proposal' as const, projectId: r.pick(PROJECTS) },
      { ...common, id: po(2), equipmentId: r.pick(['e', 'otro']), kind: 'observation' as const, source: 'proposal' as const, projectId: r.pick(PROJECTS) },
    ];
    return sides.map((side) => {
      const observations = records.filter(() => r.chance(0.7));
      return {
        ...side,
        projects: side.projects.map((p) => (r.chance(0.5) ? { ...p, specs: { ...p.specs, panels: [{ ...p.specs.panels![0], genericPriceInfo: { priceUSD: 100, observedAt: stamp, observationId: po(3) } }] } } : p)),
        pricePending: { observations, voids: observations.filter(() => r.chance(0.2)).map(({ id }) => ({ id, scope: SCOPE, userId: USER })) },
        proposalPriceLive: Object.fromEntries(observations.flatMap((o) => ('projectId' in o ? [[`${o.projectId}|${o.equipmentId}`, o.id]] : []))),
      };
    }) as [Full, Full];
  }
  /** Las primeras, más las que cambiaban al refusionar en versiones anteriores de la fusión. */
  const SEEDS = [...Array.from({ length: Number(process.env.REMERGE_PAIRS) || 450 }, (_, index) => index + 1), 1082, 1223, 1842, 2201, 26384];
  check(`${SEEDS.length} parejas aleatorias: refusionar no cambia nada`, () => {
    const broken: string[] = [];
    let first = '';
    for (const seed of SEEDS) {
      const r = seeded(seed);
      const [a, b] = withRandomPrices(seed, randomSide(r), randomSide(r));
      const merged = merge(a, b);
      try {
        const present = new Set(merged.projects.map((p) => p.id));
        for (const id of [...merged.projects.map((p) => p.proposalLink?.parentId), ...merged.quotations.map((q) => q.sourceProjectId)])
          if (id?.startsWith('proj-')) assert.ok(present.has(id), `enlace a una copia que no existe: ${id}`);
        for (const w of [a, b]) {
          for (const p of w.projects.filter((item) => item.syncStatus === 'pending')) assert.ok(merged.projects.some((m) => m.client.name.startsWith(p.client.name) && !!m.isDeleted === !!p.isDeleted), `se perdió la propuesta ${p.id}`);
          for (const q of w.quotations.filter((item) => w.quotationChanges[item.id])) assert.ok(merged.quotations.some((m) => m.projectLabel.startsWith(q.projectLabel)), `se perdió la cotización ${q.id}`);
        }
        const prices = new Map(merged.pricePending.observations.map((o) => [o.id, o]));
        assert.equal(prices.size, merged.pricePending.observations.length, 'registros de precio sin repetir');
        const copyOf = (id: string | undefined, name: string) => id === name || !!id?.startsWith('proj-') || !!id?.startsWith('eq-');
        for (const w of [a, b]) for (const o of w.pricePending.observations) {
          if (prices.has(o.id)) assert.deepEqual(prices.get(o.id), o, `${o.id}: mismo id con otro contenido`);
          else assert.ok(merged.pricePending.observations.some((m) => m.kind === o.kind && copyOf(m.equipmentId, o.equipmentId) && (!o.projectId || copyOf(m.projectId, o.projectId))), `se perdió el precio ${o.id}`);
        }
        const known = new Set([...prices.keys(), ...[a, b].flatMap((w) => w.pricePending.observations.map((o) => o.id)), ...[1, 2, 3].map((n) => `po-00000000-0000-4000-8000-${String(n).padStart(12, '0')}`)]);
        for (const id of [...Object.values(merged.proposalPriceLive), ...merged.pricePending.observations.map((o) => o.derivedFromId), ...merged.projects.map((p) => p.specs.panels?.[0].genericPriceInfo?.observationId)])
          assert.ok(!id || known.has(id), `nombra un precio que no existe: ${id}`);
        assertStable(merged, b);
      } catch (error) { broken.push(String(seed)); first ||= (error as Error).message; }
    }
    assert.equal(broken.length, 0, `${broken.length} de ${SEEDS.length} parejas cambian (semillas ${broken.slice(0, 12).join(', ')}). La primera: ${first}`);
  });
  if (failures.length) throw new Error(`${failures.join('\n')}\n${failures.length} caso(s) fallan.`);
});

finish();
