/**
 * Importación de lo guardado sin cuenta cuando algo sale mal: respuesta perdida, otra cuenta con la copia sin subir, una
 * organización retirada, un id que es de otra organización y propuestas de antes de los grupos de equipos. Nada queda en un
 * conflicto sin salida ni se da por subido lo que no lo está. Store y puerta reales; API sintética fiel a la real.
 */
import assert from 'node:assert/strict';
import { useSimulationStore as store, flushSimulationStorePersistence } from '../store/useSimulationStore';
import { currentLocalImportOffer, localArchiveStatus, shouldOfferLocalImport } from '../store/slices/localImportSlice';
import { importLocalWorkspace, normalizeLocalImport } from '../store/sync/localImport';
import { emptyWorkspace, type OrganizationWorkspace } from '../store/sync/organizationWorkspace';
import { registerPersistFlush } from '../store/persistence/persistFlush';
import { serializeSimulationStore } from '../store/persistence/serializeSimulationStore';
import { hydrateSimulationStore } from '../store/persistence/hydrateSimulationStore';
import { BENCHMARK_LEGACY_SPECS, BENCHMARK_PROJECT } from '../engine/referenceCase';
import { DEFAULT_EQUIPMENT_CATALOG } from '../data/defaultEquipmentCatalog';
import { featureScope } from '../../shared/applicationFeatures';
import { emptyQuotationContent } from '../../shared/quotations';
import { localArchiveText } from '../features/session/localImportText';
import type { ProjectSimulation, SolarEquipmentItem } from '../types';
import { withOnline } from './support/syntheticAccountsApi';
import { STAMP, createLocalInstall, localProject as local, projectOf } from './support/localInstall';

const serverUrl = 'https://recuperacion.example.invalid', org = 'org-principal', scope = featureScope(serverUrl, org);
const app = createLocalInstall(serverUrl, org, [
  { id: 'u-ana', name: 'Ana', email: 'ana@example.invalid', password: 'clave-ana-1', role: 'EDITOR' },
  { id: 'u-beto', name: 'Beto', email: 'beto@example.invalid', password: 'clave-beto-1', role: 'EDITOR' },
  { id: 'u-lector', name: 'Lia', email: 'lia@example.invalid', password: 'clave-lia-1', role: 'LECTOR' },
]);
const { api, initial, gateDone, sync, importNow, reopen } = app;
const state = () => store.getState();
const offered = () => shouldOfferLocalImport(state());
const report = (id: string, projectId: string, extra: object = {}) => ({ id, projectId, status: 'approved', note: 'visita hecha', ownerName: 'Persona local', createdByName: 'Consultor viejo', createdAt: STAMP, ...extra });
const followed = (id: string, extra: object = {}) => local(id, { commercial: { status: 'approved', note: 'ok', ownerName: 'Persona local', reports: [report('r1', id)], ...extra } as never });
const quotation = (id: string, extra: object = {}) => ({
  ...emptyQuotationContent('2026-11-01', { client: { name: 'Hotel', attention: '', taxId: '', phone: '', email: '', address: '' }, issuer: { name: 'Mi empresa', taxId: '', address: '', phone: '', email: '', website: '', logo: '' }, items: [{ id: 'l1', kind: 'item', description: 'Panel', detail: '', quantity: 1, unit: 'ud', unitPriceCents: 1000 }] as never }),
  id, number: 'COT-2026-0001', version: 0, baseVersion: 0, createdById: '', createdBy: 'Local', createdAt: STAMP, updatedAt: STAMP, ...extra,
});
const panel = DEFAULT_EQUIPMENT_CATALOG.find((e) => e.type === 'panel')!;
const own = (id: string, name: string): SolarEquipmentItem => ({ ...structuredClone(panel), id, displayName: name, organizationId: undefined, powerW: 611, isCustom: true, supplierPrices: [] });
const stuck = () => state().projects.filter((p) => p.syncStatus !== 'synced').map((p) => [p.id, p.syncStatus]);
const cleanRun = () => assert.deepEqual(app.data.rejected, [], 'nada de lo importado lo rechaza la API por su contenido');
const importOffline = async () => { api.online = false; await withOnline(false, async () => { await importNow(); }); };
const switchTo = async (id: string) => { state().logoutUser(); api.online = true; await gateDone(id); };

try {
  // ── 1a. El servidor guardó el lote y la respuesta se perdió: al reintentar, la copia cede ante la suya.
  app.install({ projects: [followed('a-1')] });
  await gateDone('u-ana');
  await importNow();
  api.losePushReply = true;
  await sync();
  assert.ok(app.data.rows.projects.has('a-1'), 'el servidor la tiene');
  assert.notEqual(projectOf('a-1')!.syncStatus, 'synced');
  api.losePushReply = false;
  await sync(2);
  assert.deepEqual([stuck(), state().activeConflict, Object.keys(state().projectConflicts)], [[], null, []], 'sin conflicto que resolver');

  // ── 1b. El nombre del responsable y de quien registró no se pierden: la API no guarda nombres sin cuenta.
  for (const commercial of [app.data.rows.projects.get('a-1')!.commercial, projectOf('a-1')!.commercial]) {
    const [first] = commercial.reports;
    assert.match(first.note, /^visita hecha/);
    assert.match(first.note, /Responsable: Persona local/);
    assert.match(first.note, /Registrado por: Consultor viejo/);
    assert.equal(commercial.reports.length, 1, 'el responsable actual ya consta en el reporte');
  }
  // La nota vieja sin reportes pasa a ser uno, como al registrar el primero; sin nota, queda el responsable.
  const commercialOf = (project: ProjectSimulation) => importLocalWorkspace(emptyWorkspace(), { projects: [project] }, { scope, serverUrl, user: { id: 'u', name: 'U', email: 'u@example.invalid', organizationId: org } }).workspace.projects[0].commercial!;
  const oldNote = commercialOf(followed('a-2', { reports: undefined, updatedByName: 'Vieja autora' }));
  assert.deepEqual([oldNote.ownerName, oldNote.note, oldNote.reports!.length, oldNote.reports![0].id], ['U', 'ok', 1, 'legacy-a-2']);
  assert.match(oldNote.reports![0].note, /^ok[^]*Persona local[^]*Vieja autora/);
  const ownerOnly = commercialOf(followed('a-3', { reports: undefined, note: '' }));
  assert.match(ownerOnly.reports![0].note, /Responsable: Persona local/);
  assert.equal(commercialOf(followed('a-4', { reports: undefined, note: '', ownerName: undefined })).reports?.length ?? 0, 0, 'sin nada que contar no se inventa un reporte');
  const full = commercialOf(followed('a-5', { ownerName: undefined, reports: [report('r-largo', 'a-5', { note: 'x'.repeat(4000) })] }));
  assert.deepEqual([full.reports!.length, full.reports![0].note.length], [2, 4000], 'una nota llena no se recorta: los nombres van aparte');
  assert.match(full.reports![1].note, /Persona local/);
  for (const r of [...oldNote.reports!, ...full.reports!]) assert.deepEqual([r.ownerId, r.ownerName], [undefined, undefined]);

  // ── 1c. Otro equipo ya subió ese id con otros reportes: gana la del servidor, también por `invalid_*`.
  app.install({ projects: [followed('a-1')] });
  await gateDone('u-ana');
  await importOffline();
  api.online = true;
  app.data.seed('projects', { ...followed('a-1', { reports: [report('r1', 'a-1', { note: 'la de otro equipo' })] }), organizationId: org, syncStatus: 'synced' });
  await sync(2);
  assert.equal(projectOf('a-1')!.commercial!.reports![0].note, 'la de otro equipo');
  assert.deepEqual([stuck(), state().activeConflict], [[], null]);

  // ── 2. Ana importa sin conexión y sale; entra Beto: nada está «ya en Electsun» y él puede importarlo.
  const twoProjects = (): Partial<OrganizationWorkspace> => ({
    projects: [local('b-1', { clientId: 'c-1', folderId: 'f-1' }), local('b-2')],
    clients: [{ id: 'c-1', kind: 'persona', name: 'Uno', taxId: '', phone: '', email: '', address: '', province: '', notes: '', createdAt: STAMP }] as never,
    folders: [{ id: 'f-1', name: 'Residencial', createdAt: STAMP }], quotations: [quotation('q-1', { sourceProjectId: 'b-1' })] as never,
  });
  app.install(twoProjects());
  await gateDone('u-ana');
  assert.deepEqual(localArchiveStatus(state()), { kind: 'offer' });
  await importOffline();
  assert.deepEqual(localArchiveStatus(state()), { kind: 'pending' }, 'tampoco para Ana hasta que suba');
  // Sin marca de copia (alguien la editó) sigue sin subir.
  const { copies } = state().localImport;
  store.setState((s) => ({ localImport: { ...s.localImport, copies: {} } }));
  assert.deepEqual(localArchiveStatus(state()), { kind: 'pending' });
  store.setState((s) => ({ localImport: { ...s.localImport, copies } }));
  await switchTo('u-lector');
  assert.deepEqual(localArchiveStatus(state()), { kind: 'pending', account: 'Ana' });
  await switchTo('u-beto');
  assert.deepEqual(localArchiveStatus(state()), { kind: 'pending', account: 'Ana' });
  assert.deepEqual({ ...currentLocalImportOffer(state()) }, { projects: 2, quotations: 1, clients: 1, alreadyThere: 0 });
  assert.equal(offered(), false, 'la ventana no vuelve a abrirse sola: está en Ajustes');
  const byBeto = await importNow();
  assert.deepEqual([byBeto.projects, byBeto.quotations, byBeto.clients], [2, 1, 1]);
  assert.deepEqual(currentLocalImportOffer(state()).projects, 0, 'no se ofrece dos veces');
  await sync(3);
  assert.deepEqual(localArchiveStatus(state()), { kind: 'there' });
  assert.deepEqual([...app.data.rows.projects.keys()].sort(), ['b-1', 'b-2'], 'los mismos ids');
  assert.equal(app.data.rows.projects.get('b-1')!.createdById, 'u-beto');
  await switchTo('u-ana');
  await sync(3);
  assert.deepEqual([state().projects.map((p) => p.id).sort(), stuck(), Object.keys(state().projectConflicts), state().quotations.length, state().clients.length, state().folders.length], [['b-1', 'b-2'], [], [], 1, 1, 1], 'la copia de Ana cede: sin duplicados ni conflictos');
  assert.deepEqual([Object.keys(state().clientChanges), Object.keys(state().quotationChanges), Object.keys(state().folderChanges), state().localImport.copies], [[], [], [], {}]);
  assert.deepEqual([app.data.rows.projects.size, app.data.rows.quotations.size, app.data.rows.clients.size], [2, 1, 1]);
  cleanRun();
  // Ajustes lo dice con esas palabras, nunca «ya en Electsun» por adelantado.
  assert.deepEqual([
    localArchiveText({ kind: 'there' }, true), localArchiveText({ kind: 'offer' }, true), localArchiveText({ kind: 'pending' }, true),
    localArchiveText({ kind: 'pending', account: 'Ana' }, true), localArchiveText({ kind: 'unverified' }, true),
  ], ['ya en Electsun', '', 'pendiente de subir', 'pendiente de subir con la cuenta de Ana', 'falta verificar tu cuenta con Electsun']);
  assert.match(localArchiveText({ kind: 'offer' }, false), /solo lectura/);
  // Lo que Ana sí subió y alguien borró después no se ofrece a Beto.
  app.data.purge('projects', 'b-2');
  await switchTo('u-beto');
  await sync();
  assert.equal(currentLocalImportOffer(state()).projects, 0);
  // Marcas guardadas por una versión anterior (un texto por id) siguen valiendo.
  assert.deepEqual(normalizeLocalImport({ status: 'accepted', copies: { a: 'x', b: ['y', 3], c: 4 } }).copies, { a: ['x'], b: ['y'] });

  // ── 4. Sesión recordada de una organización retirada: no se ofrece ni se ejecuta hasta que la API confirme la cuenta.
  const retired = 'org-retirada', retiredScope = featureScope(serverUrl, retired);
  const remembered = { id: 'u-ana', name: 'Ana', email: 'ana@example.invalid', role: 'EDITOR' as const, organizationId: retired };
  const oldInstall = (extra: object = {}) => {
    app.install({ projects: [local('d-1')] });
    const archived = { ...emptyWorkspace(), projects: structuredClone(state().projects) };
    store.setState({ ...emptyWorkspace(), workspaceScope: retiredScope, organizationWorkspaces: { local: archived }, syncSettings: { serverUrl, authToken: null, currentUser: remembered, autoSyncEnabled: false, lastSyncTimestamp: null }, accessBootstrap: { scope: retiredScope, status: 'done', completedSteps: [], doneScopes: [retiredScope] }, ...extra } as never);
  };
  oldInstall();
  assert.equal(offered(), false, 'sin confirmar la cuenta no se ofrece');
  assert.equal(currentLocalImportOffer(state()).projects, 0);
  assert.deepEqual(localArchiveStatus(state()), { kind: 'unverified' }, 'y Ajustes no dice que ya está en Electsun');
  const refused = await state().importLocalProposals();
  assert.ok(!refused.ok && /verific/i.test(refused.error), JSON.stringify(refused));
  assert.deepEqual([state().projects, state().localImport.status], [[], 'undecided'], 'no se gasta la oferta');
  // Quien ya la aceptó allí con una versión anterior la recibe al entrar en la organización de verdad.
  oldInstall({ localImport: { status: 'accepted', scope: retiredScope, importedIds: ['d-1'], copies: { 'd-1': [STAMP] }, readersTold: [], importers: {} } });
  store.setState({ projects: [{ ...local('d-1'), organizationId: retired, syncServerUrl: serverUrl, version: 1, baseVersion: 0, syncStatus: 'pending' }] as never });
  await switchTo('u-ana');
  assert.ok(offered(), 'la decisión era de otro destino');
  assert.equal((await importNow()).projects, 1);
  assert.equal(offered(), false);
  await sync(2);
  assert.deepEqual([[...app.data.rows.projects.keys()], stuck()], [['d-1'], []]);
  assert.deepEqual([state().localImport.scope, localArchiveStatus(state())], [scope, { kind: 'there' }]);
  // Confirmada una vez, se puede importar después sin conexión.
  app.install({ projects: [local('d-1')] });
  await gateDone('u-ana');
  const saved = JSON.stringify(serializeSimulationStore(state()));
  api.online = false;
  await withOnline(false, async () => { reopen(saved); assert.ok(offered(), 'la confirmación se guarda'); await importNow(); });
  assert.equal(projectOf('d-1')?.syncStatus, 'pending');
  api.online = true;

  // ── 7. Propuesta anterior a los grupos de equipos (2.7.0): se migra, y su equipo propio se enlaza y se copia.
  const legacy = { ...local('g-1'), specs: { ...structuredClone(BENCHMARK_LEGACY_SPECS), panelBrandModel: 'Panel propio 611', panelPowerW: 611 } } as unknown as ProjectSimulation;
  delete (legacy.specs as { panels?: unknown }).panels;
  const history = { 'g-1': [{ id: 's-1', projectId: 'g-1', versionNumber: 1, label: 'v1', type: 'manual', authorName: 'Local', createdAt: STAMP, systemCapacityKWp: 1, netInvestmentUSD: 1, panelCount: 1, data: structuredClone(legacy) }] } as never;
  const migrated = importLocalWorkspace(emptyWorkspace(), { projects: [legacy], snapshotsByProject: history, equipmentCatalog: [own('eq-propio', 'Panel propio 611')] }, { scope, serverUrl, user: { id: 'u', name: 'U', email: 'u@example.invalid', organizationId: org } }).workspace;
  assert.equal(migrated.projects[0].specs.panels?.[0]?.brandModel, 'Panel propio 611');
  assert.equal(migrated.projects[0].specs.panels![0].catalogItemId, 'eq-propio');
  assert.ok(migrated.equipmentCatalog.some((e) => e.id === 'eq-propio'), 'su equipo viaja');
  assert.equal('panelBrandModel' in migrated.projects[0].specs, false, 'sin campos del espejo');
  assert.equal(migrated.snapshotsByProject['g-1'][0].data.specs.panels?.[0]?.catalogItemId, 'eq-propio');
  // Y el archivo se normaliza al abrir, también el de otra organización y lo apartado de otra cuenta.
  app.install({ projects: [] });
  const raw = { ...state(), workspaceScope: scope, syncSettings: { ...state().syncSettings, currentUser: { ...remembered, organizationId: org } }, organizationWorkspaces: { local: { ...emptyWorkspace(), projects: [legacy], snapshotsByProject: history }, 'x|y': { ...emptyWorkspace(), projects: [legacy] } }, accountPending: { [`${scope}|u-beto`]: { projects: [legacy], snapshotsByProject: {} } } } as never as ReturnType<typeof state>;
  hydrateSimulationStore(raw);
  for (const p of [raw.organizationWorkspaces.local.projects[0], raw.organizationWorkspaces.local.snapshotsByProject['g-1'][0].data, raw.organizationWorkspaces['x|y'].projects[0], raw.accountPending[`${scope}|u-beto`]!.projects[0]])
    assert.deepEqual([p.specs.panels?.length, 'panelBrandModel' in p.specs], [1, false]);
  const settledArchive = raw.organizationWorkspaces.local.projects;
  hydrateSimulationStore(raw);
  assert.equal(raw.organizationWorkspaces.local.projects, settledArchive, 'ya normalizado no se reescribe');

  // ── 8. Un id que en el servidor es de otra organización: entra con un id nuevo, siempre el mismo, y lo suyo la sigue.
  const clashing = (): Partial<OrganizationWorkspace> => ({
    projects: [
      followed('h-1'), local('h-2', { proposalLink: { parentId: 'h-1' } }),
      local('h-3', { specs: { ...BENCHMARK_PROJECT.specs, panels: [{ ...structuredClone(BENCHMARK_PROJECT.specs.panels![0]), id: 'g', catalogItemId: 'eq-ajeno', brandModel: 'Panel ajeno 611' }] } as never }),
    ],
    snapshotsByProject: { 'h-1': [{ ...(history as any)['g-1'][0], projectId: 'h-1', data: local('h-1') }] } as never,
    quotations: [quotation('q-1', { sourceProjectId: 'h-1' })] as never,
    equipmentCatalog: [...DEFAULT_EQUIPMENT_CATALOG, own('eq-ajeno', 'Panel ajeno 611')],
  });
  const run = async (edit = false) => {
    app.install(clashing(), () => { app.data.foreign.projects.add('h-1'); app.data.foreign.equipment.add('eq-ajeno'); });
    await gateDone('u-ana');
    await importNow();
    if (edit) store.setState((s) => ({ projects: s.projects.map((p) => (p.id === 'h-1' ? { ...p, updatedAt: '2026-12-12T00:00:00.000Z', client: { ...p.client, name: 'Editada' } } : p)) }));
    await sync(4);
    assert.deepEqual([stuck(), Object.keys(state().equipmentConflicts)], [[], []], 'nada queda en conflicto sin explicación');
    return [...app.data.rows.projects.keys()].find((id) => !['h-1', 'h-2', 'h-3'].includes(id))!;
  };
  const renamed = await run();
  assert.match(renamed, /^proj-/);
  assert.equal(projectOf('h-1'), undefined);
  assert.equal(projectOf('h-2')!.proposalLink?.parentId, renamed);
  assert.equal(app.data.rows.projects.get(renamed)!.commercial.reports[0].projectId, renamed);
  assert.deepEqual([state().snapshotsByProject['h-1'], state().snapshotsByProject[renamed][0].projectId, state().snapshotsByProject[renamed][0].data.id], [undefined, renamed, renamed]);
  assert.deepEqual([state().quotations[0].sourceProjectId, app.data.rows.quotations.get('q-1')!.sourceProjectId], [renamed, renamed]);
  const equipmentId = [...app.data.rows.equipment.keys()][0];
  assert.match(equipmentId, /^eq-/);
  assert.equal(app.data.rows.projects.get('h-3')!.specs.panels[0].catalogItemId, equipmentId);
  assert.equal(currentLocalImportOffer(state()).projects, 0, 'no se vuelve a ofrecer');
  assert.deepEqual(state().localImport.copies, {});
  cleanRun();
  assert.equal(await run(), renamed, 'repetir da el mismo id');
  assert.equal(await run(true), renamed);
  assert.equal(projectOf(renamed)!.client.name, 'Editada', 'también si ya la habían editado');
  // Otro equipo ya la subió con ese id nuevo: la copia cede.
  app.install(clashing(), () => { app.data.foreign.projects.add('h-1'); app.data.seed('projects', { ...local(renamed, { client: { ...BENCHMARK_PROJECT.client, name: 'De otro equipo' } }), organizationId: org, syncStatus: 'synced' }); });
  await gateDone('u-ana');
  await importNow();
  await sync(4);
  assert.deepEqual([projectOf(renamed)!.client.name, state().projects.length, stuck()], ['De otro equipo', 3, []]);

  console.log('PASS: importación local con fallos (respuesta perdida, otra cuenta, organización retirada, id ajeno, propuestas antiguas).');
} finally {
  registerPersistFlush(flushSimulationStorePersistence);
  store.setState(initial, true);
}
process.exit(0);
