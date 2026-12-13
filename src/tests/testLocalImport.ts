/**
 * Importación explícita de lo guardado en este equipo sin cuenta (docs/WEB_RUNTIME.md, «Propuestas de este equipo sin
 * cuenta»): una oferta por instalación, copias con su id que quedan por sincronizar, original archivado, referencias
 * resueltas, y lo que Electsun ya tiene o borró manda. Store y puerta reales; API sintética con CAS y lápidas.
 */
import assert from 'node:assert/strict';
import { useSimulationStore as store, flushSimulationStorePersistence } from '../store/useSimulationStore';
import { currentLocalImportOffer, shouldOfferLocalImport, IMPORT_STORAGE_FULL_TEXT } from '../store/slices/localImportSlice';
import { importLocalWorkspace } from '../store/sync/localImport';
import { emptyWorkspace, type OrganizationWorkspace } from '../store/sync/organizationWorkspace';
import { registerPersistFlush } from '../store/persistence/persistFlush';
import { serializeSimulationStore } from '../store/persistence/serializeSimulationStore';
import { BENCHMARK_PROJECT } from '../engine/referenceCase';
import { DEFAULT_EQUIPMENT_CATALOG } from '../data/defaultEquipmentCatalog';
import { DEFAULT_LOCAL_COMPANY } from '../types/companyProfile';
import { documentCompany } from '../utils/documentTextContext';
import { resolveGroupCatalogItem } from '../utils/equipmentGroups';
import { featureScope } from '../../shared/applicationFeatures';
import { emptyQuotationContent } from '../../shared/quotations';
import { printedSignature, printedStamp } from '../features/quotations/library';
import type { ProjectSimulation, SolarEquipmentItem } from '../types';
import { withOnline } from './support/syntheticAccountsApi';
import { STAMP, createLocalInstall, localProject, projectOf } from './support/localInstall';

const serverUrl = 'https://importacion.example.invalid';
const org = 'org-importacion';
const scope = featureScope(serverUrl, org);
const stamp = STAMP;
const app = createLocalInstall(serverUrl, org, [
  { id: 'u-ana', name: 'Ana', email: 'ana@example.invalid', password: 'clave-ana-1', role: 'EDITOR' },
  { id: 'u-beto', name: 'Beto', email: 'beto@example.invalid', password: 'clave-beto-1', role: 'EDITOR' },
  { id: 'u-lector', name: 'Lia', email: 'lia@example.invalid', password: 'clave-lia-1', role: 'LECTOR' },
]);
const { api, initial, gateDone, sync, importNow, reopen } = app;
const panel = DEFAULT_EQUIPMENT_CATALOG.find((item) => item.type === 'panel')!;
const battery = DEFAULT_EQUIPMENT_CATALOG.find((item) => item.type === 'battery')!;
const item = (id: string, name: string, extra: Partial<SolarEquipmentItem> = {}): SolarEquipmentItem => ({ ...structuredClone(panel), id, displayName: name, organizationId: undefined, powerW: 611, isCustom: true, supplierPrices: [{ id: `sp-${id}`, supplierName: 'Suplidor local', priceUSD: 99, updatedAt: stamp }] as never, ...extra });
const panelGroup = (extra: object) => ({ ...structuredClone(BENCHMARK_PROJECT.specs.panels![0]), catalogItemId: undefined, ...extra });
const local = localProject;
const snapshot = (project: ProjectSimulation) => ({ id: `s-${project.id}`, projectId: project.id, versionNumber: 1, label: 'v1', type: 'manual' as const, authorName: 'Local', createdAt: stamp, systemCapacityKWp: 1, netInvestmentUSD: 1, panelCount: 1, data: project });
const quotation = (id: string, extra: object = {}) => ({
  ...emptyQuotationContent('2026-11-01', { client: { name: 'Hotel', attention: '', taxId: '', phone: '', email: '', address: '' }, issuer: { name: 'Mi empresa', taxId: '', address: '', phone: '', email: '', website: '', logo: '' }, items: [{ id: 'l1', kind: 'item', description: 'Panel', detail: '', quantity: 1, unit: 'ud', unitPriceCents: 1000 }] as never }),
  id, number: 'COT-2026-0001', version: 0, baseVersion: 0, createdById: '', createdBy: 'Local', createdAt: stamp, updatedAt: stamp, ...extra,
});

/** Un equipo que trabajó sin sesión: carpetas, clientes, equipos propios, historial, cotizaciones y una en la papelera. */
function localWorkspace(): Partial<OrganizationWorkspace> {
  const main = local('l-1', {
    folderId: 'f-usada', clientId: 'c-1',
    specs: { ...BENCHMARK_PROJECT.specs, panels: [panelGroup({ id: 'g1', catalogItemId: 'eq-propio', brandModel: 'Panel propio 611', selectedSupplierInfo: { supplierName: 'Suplidor local', priceUSD: 99, supplierPriceId: 'sp-eq-propio' } }), panelGroup({ id: 'g2', brandModel: 'Panel comun 600' })] } as never,
    commercial: { status: 'approved', note: 'ok', reports: [{ id: 'r1', projectId: 'l-1', status: 'approved', note: 'visita', ownerName: 'Persona local', createdAt: stamp }] },
  });
  return {
    projects: [main, local('l-2', { proposalLink: { parentId: 'l-1' }, folderId: 'f-fantasma' }), local('l-papelera', { isDeleted: true }), local('l-3', { proposalLink: { parentId: 'l-papelera' }, clientId: 'c-igual' })],
    activeProjectId: 'l-1',
    snapshotsByProject: { 'l-1': [snapshot({ ...main, folderId: 'f-sin-uso' })] },
    folders: [{ id: 'f-usada', name: 'Residencial', createdAt: stamp }, { id: 'f-sin-uso', name: 'Vacía', createdAt: stamp }],
    clients: [{ id: 'c-1', kind: 'persona', name: 'Uno', taxId: '', phone: '', email: '', address: '', province: '', notes: '', createdAt: stamp }, { id: 'c-igual', kind: 'empresa', name: 'Hotel Local', taxId: '1-01-00001-1', phone: '', email: '', address: '', province: '', notes: '', createdAt: stamp }] as never,
    quotations: [
      quotation('q-1', { status: 'issued', sourceProjectId: 'l-1', folderId: 'f-usada', clientId: 'c-1', items: [{ id: 'l1', kind: 'item', description: 'Panel', detail: '', quantity: 1, unit: 'ud', unitPriceCents: 1000, catalogItemId: 'eq-propio' }], design: { ...emptyQuotationContent('2026-11-01').design, showSignature: true, signature: { name: 'Firma local', role: '', image: 'data:image/png;base64,iVBORw0KGgo=' } } }),
      quotation('q-2', { sourceProjectId: 'l-papelera', issuer: { name: 'Otra Firma SRL', taxId: '', address: '', phone: '', email: '', website: '', logo: '' } }),
      quotation('q-anulada', { status: 'void' }),
    ] as never,
    quotationLibrary: {
      signatures: { items: [{ id: 'firma-local', kind: 'signature', name: 'Firma local', role: '', image: 'data:image/png;base64,iVBORw0KGgo=', isDefault: true, version: 0, baseVersion: 0, createdById: '', createdBy: 'Local', createdAt: stamp, updatedAt: stamp }] as never, changes: {}, deletions: [], cursor: null },
      templates: { items: [], changes: {}, deletions: [], cursor: null },
    },
    equipmentCatalog: [...DEFAULT_EQUIPMENT_CATALOG, item('eq-propio', 'Panel propio 611'), item('eq-comun-local', 'Panel comun 600', { powerW: 600 }), item('eq-sin-uso', 'Sin uso 1')],
  };
}
let data = app.data;
const install = (workspace: Partial<OrganizationWorkspace>, seed: () => void = () => {}) => app.install(workspace, () => { data = app.data; seed(); });
const offered = () => shouldOfferLocalImport(store.getState());

try {
  // ── 1. Recorrido completo: se ofrece tras la puerta, se copia con referencias resueltas y sube con quien importa como autor.
  const before = localWorkspace();
  install(before, () => {
    data.seed('projects', { ...local('e-1'), organizationId: org, syncStatus: 'synced' });
    data.seed('equipment', item('eq-comun', ' PANEL  Común 600', { powerW: 600, organizationId: org }));
    data.seed('clients', { id: 'c-electsun', kind: 'empresa', name: 'Hotel SRL', taxId: '101000011', phone: '', email: '', address: '', province: '', notes: '', createdAt: stamp });
    data.seed('signatures', { id: 'firma-electsun', kind: 'signature', name: 'Oficial', role: '', image: 'data:image/png;base64,iVBORw0KGgo=', isDefault: true, createdById: 'u-beto', createdBy: 'Beto', createdAt: stamp });
  });
  assert.equal(offered(), false, 'sin sesión no hay oferta');
  await gateDone('u-ana');
  assert.ok(offered(), 'tras la primera configuración se ofrece');
  assert.deepEqual(currentLocalImportOffer(store.getState()), { projects: 3, quotations: 2, clients: 2, alreadyThere: 0 }, 'sin la papelera ni la anulada');
  const archive = structuredClone(store.getState().organizationWorkspaces.local);
  const result = await importNow();
  assert.deepEqual(result, { ok: true, projects: 3, quotations: 2, clients: 2, alreadyThere: 0 });
  assert.deepEqual(store.getState().organizationWorkspaces.local, archive, 'el original queda archivado tal cual');
  assert.equal(offered(), false, 'no se vuelve a ofrecer');
  const imported = projectOf('l-1')!;
  assert.deepEqual([imported.syncStatus, imported.organizationId, imported.authorId, imported.authorName, imported.lastModifiedBy], ['pending', org, 'u-ana', 'Ana', 'Ana'], 'pendiente y de quien importa');
  assert.deepEqual([imported.commercial?.ownerId, imported.commercial?.reports?.[0].ownerName, imported.commercial?.reports?.[0].ownerId, imported.commercial?.reports?.[0].note], ['u-ana', undefined, undefined, 'visita\n\nResponsable: Persona local']);
  assert.equal(imported.folderId, 'f-usada');
  assert.ok(store.getState().folders.some((f) => f.id === 'f-usada') && !store.getState().folders.some((f) => f.id === 'f-sin-uso'), 'solo las carpetas en uso');
  assert.equal(projectOf('l-2')!.folderId, undefined, 'un enlace que ya no llevaba a nada se suelta');
  assert.equal(projectOf('l-2')!.proposalLink?.parentId, 'l-1');
  assert.equal(projectOf('l-3')!.proposalLink?.parentId, null, 'su original está en la papelera: queda suelta');
  assert.equal(projectOf('l-3')!.clientId, 'c-electsun', 'el mismo RNC es el cliente que ya está en Electsun');
  assert.deepEqual(store.getState().clients.map((c) => c.id).sort(), ['c-1', 'c-electsun'], 'y no se da de alta otra vez');
  const groups = imported.specs.panels!;
  assert.equal(groups[0].catalogItemId, 'eq-propio');
  assert.equal(groups[0].selectedSupplierInfo?.supplierPriceId, 'sp-eq-propio', 'el equipo copiado lleva su oferta');
  assert.equal(groups[1].catalogItemId, 'eq-comun', 'el mismo modelo del catálogo de Electsun, encontrado por nombre');
  const catalog = store.getState().equipmentCatalog;
  assert.ok(catalog.some((e) => e.id === 'eq-propio') && !catalog.some((e) => ['eq-sin-uso', 'eq-comun-local'].includes(e.id)), 'solo se copia el equipo en uso que falta');
  assert.equal(documentCompany(store.getState().companies, imported)?.organizationId, org, '«Mi empresa» pasa a emitir como Electsun');
  assert.equal(imported.companyProfileId, store.getState().companies.find((c) => c.organizationId === org)!.id, 'y lo dice su propio enlace, no un repuesto');
  assert.equal(store.getState().snapshotsByProject['l-1'][0].data.folderId, undefined, 'el historial viaja y no nombra carpetas que no se copiaron');
  const copied = store.getState().quotations.find((q) => q.id === 'q-1')!;
  assert.deepEqual([copied.status, copied.number, copied.sourceProjectId, copied.folderId, copied.items[0].catalogItemId], ['draft', null, 'l-1', 'f-usada', 'eq-propio']);
  assert.equal(copied.design.signatureId, 'firma-local', 'no sale con la firma predeterminada de otra persona');
  assert.match(copied.issuer.name, /Electsun/);
  const other = store.getState().quotations.find((q) => q.id === 'q-2')!;
  assert.deepEqual([other.sourceProjectId, other.issuer.name], [undefined, 'Otra Firma SRL'], 'un emisor propio se respeta');
  assert.equal(store.getState().quotationLibrary.signatures.items.find((s) => s.id === 'firma-local')?.isDefault, false, 'la predeterminada sigue siendo la de Electsun');

  for (let i = 0; i < 3; i++) await sync();
  assert.deepEqual([...data.rows.projects.keys()].sort(), ['e-1', 'l-1', 'l-2', 'l-3']);
  assert.equal(data.rows.projects.get('l-1')!.createdById, 'u-ana');
  assert.deepEqual([...data.rows.quotations.keys()].sort(), ['q-1', 'q-2']);
  assert.deepEqual([...data.rows.clients.keys()].sort(), ['c-1', 'c-electsun']);
  assert.deepEqual(data.rejected, [], 'la API no rechaza nada por su contenido');
  assert.ok(data.rows.equipment.has('eq-propio') && data.rows.folders.has('f-usada') && data.rows.clients.has('c-1') && data.rows.signatures.has('firma-local'));
  assert.ok(store.getState().projects.every((p) => p.syncStatus === 'synced'), 'todo confirmado');
  assert.deepEqual(store.getState().localImport.copies, {}, 'sin copias por confirmar');
  const pushes = data.batches.length;
  await sync();
  assert.equal(data.batches.length, pushes, 'sin bucles: nada que reenviar');

  // Ids ya importados que luego se borran en Electsun no se ofrecen ni vuelven.
  data.purge('projects', 'l-2');
  await sync();
  assert.equal(projectOf('l-2'), undefined);
  assert.equal(currentLocalImportOffer(store.getState()).projects, 0);

  // ── 2. La decisión es de la instalación: otra cuenta en el mismo equipo no recibe la oferta, y al rechazar se puede más tarde.
  store.getState().logoutUser();
  await gateDone('u-beto');
  assert.equal(offered(), false);
  install(before);
  await gateDone('u-ana');
  store.getState().declineLocalImport();
  assert.equal(offered(), false);
  store.getState().logoutUser();
  await gateDone('u-beto');
  assert.equal(offered(), false, 'rechazada para cualquiera');
  assert.equal(currentLocalImportOffer(store.getState()).projects, 3, 'sigue disponible en Ajustes');
  await importNow();
  assert.equal(projectOf('l-1')!.authorId, 'u-beto', 'quien importa es quien firma');

  // ── 3. LECTOR: se le explica una vez, no importa ni gasta la oferta, y sus datos siguen archivados.
  install(before);
  await gateDone('u-lector');
  assert.ok(offered());
  const refused = await store.getState().importLocalProposals();
  assert.ok(!refused.ok && /solo lectura/.test(refused.error));
  assert.deepEqual(store.getState().projects, []);
  store.getState().acknowledgeReaderLocalImport();
  assert.equal(offered(), false);
  assert.equal(store.getState().organizationWorkspaces.local?.projects.length, 4);
  store.getState().logoutUser();
  await gateDone('u-ana');
  assert.ok(offered(), 'quien sí puede la recibe');

  // ── 4. Ya estaba en Electsun (otro equipo), en su papelera o borrada: ni se duplica, ni se pisa, ni revive.
  install(before, () => {
    data.seed('projects', { ...local('l-1', { client: { ...BENCHMARK_PROJECT.client, name: 'Editada en Electsun' } }), organizationId: org, syncStatus: 'synced' });
    data.seed('projects', { ...local('l-2', { isDeleted: true }), organizationId: org, syncStatus: 'synced' });
    data.purge('projects', 'l-3');
  });
  await gateDone('u-ana');
  assert.deepEqual([currentLocalImportOffer(store.getState()).projects, currentLocalImportOffer(store.getState()).alreadyThere], [1, 2]);
  await importNow();
  await sync(); await sync();
  assert.equal(projectOf('l-1')!.client.name, 'Editada en Electsun');
  assert.equal(projectOf('l-2')!.isDeleted, true);
  assert.equal(projectOf('l-3'), undefined, 'la lápida manda');
  assert.deepEqual([...data.rows.projects.keys()].sort(), ['l-1', 'l-2']);
  assert.equal(store.getState().activeConflict, null, 'sin preguntar nada');
  assert.deepEqual(Object.keys(store.getState().projectConflicts), []);

  // ── 5. Sin conexión: se copia en local y, al volver, lo que entretanto subió, movió a la papelera o borró otro equipo manda.
  install(before);
  await gateDone('u-ana');
  api.online = false;
  await withOnline(false, async () => { await importNow(); assert.equal((await sync()).success, false); });
  assert.equal(store.getState().projects.filter((p) => p.syncStatus === 'pending').length, 3, 'queda pendiente');
  api.online = true;
  data.seed('projects', { ...local('l-1', { isDeleted: true, client: { ...BENCHMARK_PROJECT.client, name: 'De otro equipo' } }), organizationId: org, syncStatus: 'synced' });
  data.purge('projects', 'l-3');
  data.purge('folders', 'f-usada');
  data.purge('clients', 'c-1');
  data.purge('equipment', 'eq-propio');
  data.seed('quotations', { ...quotation('q-1', { projectLabel: 'La de otro equipo' }), number: 'COT-2026-0777', version: 1, baseVersion: 1 });
  for (let i = 0; i < 5; i++) await sync();
  assert.deepEqual([projectOf('l-1')!.client.name, projectOf('l-1')!.isDeleted], ['De otro equipo', true]);
  assert.equal(projectOf('l-3'), undefined);
  assert.deepEqual([projectOf('l-2')!.syncStatus, projectOf('l-2')!.proposalLink?.parentId], ['synced', null], 'su original está en la papelera de Electsun: queda suelta y sube');
  assert.equal(data.rows.projects.get('l-2')!.proposalLink.parentId, null);
  assert.ok(!store.getState().folders.some((f) => f.id === 'f-usada') && !store.getState().clients.some((c) => c.id === 'c-1') && !store.getState().equipmentCatalog.some((e) => e.id === 'eq-propio'));
  assert.deepEqual([store.getState().quotations.find((q) => q.id === 'q-1')?.projectLabel, store.getState().quotations.filter((q) => q.id === 'q-1').length], ['La de otro equipo', 1]);
  assert.deepEqual([store.getState().activeConflict, Object.keys(store.getState().projectConflicts), Object.keys(store.getState().equipmentConflicts)], [null, [], []]);
  assert.equal((await sync()).success, true);

  // Una copia que la persona ya editó no se descarta sola: sigue el conflicto de siempre.
  install(before);
  await gateDone('u-ana');
  await importNow();
  store.setState((s) => ({ projects: s.projects.map((p) => (p.id === 'l-3' ? { ...p, updatedAt: '2026-12-12T00:00:00.000Z', client: { ...p.client, name: 'Trabajo nuevo' } } : p)) }));
  data.purge('projects', 'l-3');
  await sync();
  assert.deepEqual([projectOf('l-3')?.syncStatus, projectOf('l-3')?.client.name], ['conflict', 'Trabajo nuevo']);

  // ── 6. Interrupciones: sin sitio en el disco no cambia nada; un cierre antes o después del guardado no duplica.
  install(before);
  await gateDone('u-ana');
  const clean = JSON.stringify(serializeSimulationStore(store.getState()));
  registerPersistFlush(() => false);
  assert.deepEqual(await store.getState().importLocalProposals(), { ok: false, error: IMPORT_STORAGE_FULL_TEXT });
  assert.equal(JSON.stringify(serializeSimulationStore(store.getState())), clean, 'cuota llena: todo como estaba');
  let disk = '';
  registerPersistFlush(() => { disk = JSON.stringify(serializeSimulationStore(store.getState())); return true; });
  assert.equal(await store.getState().importLocalProposals().then((r) => r.ok), true);
  assert.equal(await Promise.all([store.getState().importLocalProposals(), store.getState().importLocalProposals()]).then(([a, b]) => a === b), true, 'dos pulsaciones son una');
  // Cerró antes de guardar: se vuelve a ofrecer y el resultado es el mismo.
  reopen(clean);
  assert.ok(offered());
  await importNow();
  assert.equal(store.getState().projects.length, 3);
  await sync();
  // Cerró después de subir pero con el disco de antes: los mismos ids, sin duplicados.
  reopen(disk);
  assert.equal(offered(), false);
  await sync(); await sync();
  assert.deepEqual([store.getState().projects.length, data.rows.projects.size, data.rows.quotations.size], [3, 3, 2]);
  assert.ok(store.getState().projects.every((p) => p.syncStatus === 'synced'), JSON.stringify(store.getState().projects.map((p) => [p.id, p.syncStatus])));
  reopen(clean);
  await sync();
  assert.equal(currentLocalImportOffer(store.getState()).projects, 0, 'ya están en Electsun: nada que importar');
  registerPersistFlush(flushSimulationStorePersistence);

  // La sesión cambia mientras se prepara: no se copia nada al espacio de otra cuenta ni se gasta la oferta.
  install(before);
  await gateDone('u-ana');
  const late = store.getState().importLocalProposals();
  store.getState().logoutUser();
  await gateDone('u-beto');
  const lateResult = await late;
  assert.ok(!lateResult.ok && /sesión/.test(lateResult.error), JSON.stringify(lateResult));
  assert.deepEqual([store.getState().projects.length, offered()], [0, true]);

  // Ana importa sin conexión, entra y sincroniza Beto, y vuelve Ana: sus copias apartadas siguen cediendo ante el servidor.
  install(before);
  await gateDone('u-ana');
  api.online = false;
  await importNow();
  store.getState().logoutUser();
  api.online = true;
  data.seed('projects', { ...local('l-1', { client: { ...BENCHMARK_PROJECT.client, name: 'Editada en Electsun' } }), organizationId: org, syncStatus: 'synced' });
  data.purge('projects', 'l-3');
  await gateDone('u-beto');
  await sync(); await sync();
  store.getState().logoutUser();
  await gateDone('u-ana');
  await sync(); await sync();
  assert.deepEqual([projectOf('l-1')?.client.name, projectOf('l-3'), Object.keys(store.getState().projectConflicts).length], ['Editada en Electsun', undefined, 0], 'sin conflictos que resolver a mano');
  assert.ok(data.rows.projects.has('l-2'), 'y lo demás sube');
  assert.deepEqual(store.getState().localImport.copies, {}, 'sin marcas de más');

  // ── 7. Cientos: se copian deprisa y suben por lotes que la API admite, originales antes que variantes.
  const many = Array.from({ length: 500 }, (_, i) => local(`m-${String(499 - i).padStart(3, '0')}`, i < 499 ? { proposalLink: { parentId: i % 7 ? null : 'm-000' } } : {}));
  install({ projects: many });
  await gateDone('u-ana');
  const started = performance.now();
  importLocalWorkspace(store.getState(), store.getState().organizationWorkspaces.local!, { scope, serverUrl, user: store.getState().syncSettings.currentUser! });
  const elapsed = performance.now() - started;
  assert.ok(elapsed < 1500, `500 propuestas en ${Math.round(elapsed)} ms`);
  await importNow();
  await sync(); await sync();
  assert.equal(data.rows.projects.size, 500);
  assert.ok(data.batches.length >= 3 && Math.max(...data.batches) <= 200, JSON.stringify(data.batches));
  assert.ok(store.getState().projects.every((p) => p.syncStatus === 'synced'));

  // ── 8. Choques de equipos (puro): el de Electsun gana; un id igual de otro equipo distinto no se confunde; lo quitado no vuelve.
  const using = (id: string, name: string) => local('p', { specs: { ...BENCHMARK_PROJECT.specs, panels: [panelGroup({ id: 'g', catalogItemId: id, brandModel: name, unitPriceUSD: 77, selectedSupplierInfo: { supplierName: 'Suplidor local', priceUSD: 99, supplierPriceId: `sp-${id}` } })] } as never });
  const context = { scope, serverUrl, user: { id: 'u', name: 'U', email: 'u@example.invalid', organizationId: org } };
  const run = (localItem: SolarEquipmentItem, orgItems: SolarEquipmentItem[], gone: string[] = []) => {
    const out = importLocalWorkspace({ ...emptyWorkspace(), equipmentCatalog: orgItems, deletedEquipmentIds: gone }, { projects: [using(localItem.id, localItem.displayName)], equipmentCatalog: [localItem] }, context);
    return { group: out.workspace.projects[0].specs.panels![0], added: out.workspace.equipmentCatalog.filter((e) => !orgItems.includes(e)) };
  };
  const sameId = run(item('x', 'Panel A 611'), [item('x', 'Panel A rebautizado', { supplierPrices: [] })]);
  assert.deepEqual([sameId.added.length, sameId.group.catalogItemId, sameId.group.unitPriceUSD, sameId.group.selectedSupplierInfo?.supplierName, sameId.group.selectedSupplierInfo?.supplierPriceId], [0, 'x', 77, 'Suplidor local', undefined], 'mismo equipo: el de Electsun, con el precio que la propuesta tenía escrito');
  const clash = run(item('x', 'Panel A 611'), [item('x', 'Inversor raro', { type: 'inverter', powerW: undefined })]);
  assert.equal(clash.added.length, 1);
  assert.notEqual(clash.group.catalogItemId, 'x');
  assert.equal(clash.group.catalogItemId, clash.added[0].id);
  assert.equal(run(item('x', 'Panel A 611'), [item('x', 'Inversor raro', { type: 'inverter', powerW: undefined })]).added[0].id, clash.added[0].id, 'el id nuevo siempre es el mismo');
  const homonym = run(item('x', 'Panel A 611'), [item('y', 'PANEL a 611', { powerW: 400 })]);
  assert.match(homonym.added[0].displayName, /copia local/, 'mismo nombre y otra potencia: son dos equipos');
  assert.equal(homonym.group.brandModel, 'Panel A 611', 'lo que imprime la propuesta no cambia');
  const gone = run(item('x', 'Panel A 611'), [], ['x']);
  assert.deepEqual([gone.added.length, gone.group.catalogItemId, gone.group.unitPriceUSD], [0, undefined, 77], 'quitado del catálogo: no vuelve');
  assert.equal(run(item('x', 'Panel A 611', { datasheetAssetId: 'ficha-ajena', imageAssetIds: ['img'] }), []).added[0].datasheetAssetId, undefined, 'una ficha de otra organización no viaja');
  assert.ok(resolveGroupCatalogItem({ catalogItemId: battery.id }, 'battery', [battery]));

  // Una carpeta borrada en Electsun tampoco vuelve: la propuesta entra sin carpeta.
  // Firma: el borrador importado imprime la que imprimía aquí, o ninguna; nunca la predeterminada de Electsun.
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  const signer = (id: string, name: string, isDefault: boolean) => ({ id, kind: 'signature' as const, name, role: 'Ventas', image: png, isDefault, version: 0, baseVersion: 0, createdById: '', createdBy: '', createdAt: stamp, updatedAt: stamp });
  const library = (...items: ReturnType<typeof signer>[]) => ({ signatures: { items, changes: {}, deletions: [], cursor: null }, templates: { items: [], changes: {}, deletions: [], cursor: null } });
  const printedAfter = (extra: object, localLibrary: ReturnType<typeof library>) => {
    const out = importLocalWorkspace({ ...emptyWorkspace(), quotationLibrary: library(signer('f-electsun', 'Oficial', true)) }, { quotations: [quotation('q', extra)] as never, quotationLibrary: localLibrary }, context).workspace;
    return { name: printedSignature(out.quotations[0], out.quotationLibrary.signatures.items)?.name, signatures: out.quotationLibrary.signatures };
  };
  const design = { ...emptyQuotationContent('2026-11-01').design, showSignature: true };
  const frozen = { name: 'Firma borrada', role: 'Ventas', image: png };
  const lost = printedAfter({ status: 'issued', design: { ...design, signature: frozen } }, library(signer('f-local', 'Actual', true)));
  assert.equal(lost.name, 'Firma borrada', 'la firma fijada se recupera aunque ya no esté en la biblioteca');
  assert.equal(lost.signatures.items.length, 3);
  assert.equal(Object.keys(lost.signatures.changes).length, 2, 'y queda por subir');
  const kept = printedAfter({ status: 'issued', design: { ...design, signature: { name: 'Actual', role: 'Ventas', image: png } } }, library(signer('f-local', 'Actual', false)));
  assert.deepEqual([kept.name, kept.signatures.items.length], ['Actual', 2], 'si sigue en la biblioteca, es esa y no otra');
  assert.equal(printedAfter({ status: 'issued', design }, library(signer('f-local', 'Actual', true))).name, undefined, 'emitida sin firma: sigue sin firma');
  assert.equal(printedAfter({ status: 'issued', design: { ...design, signature: { ...frozen, image: '' } } }, library()).name, undefined);
  assert.equal(printedAfter({ design }, library()).name, undefined, 'un borrador que no imprimía firma no estrena la de otra persona');
  assert.equal(printedAfter({ design }, library(signer('f-local', 'Actual', true))).name, 'Actual');
  assert.equal(printedAfter({ design: { ...design, signatureId: 'f-2' } }, library(signer('f-local', 'Actual', true), signer('f-2', 'Elegida', false))).name, 'Elegida');
  // Sello: un emisor propio no sale con el de Electsun; queda elegido el suyo.
  const seal = (image: string) => ({ ...signer('s-electsun', 'Sello', true), kind: 'stamp' as const, image });
  const stampAfter = (extra: object, orgStamp: string | null) => {
    const out = importLocalWorkspace({ ...emptyWorkspace(), quotationLibrary: library(...(orgStamp ? [seal(orgStamp)] as never[] : [])) }, { quotations: [quotation('q', extra)] as never }, context).workspace;
    return printedStamp(out.quotations[0], out.quotationLibrary.signatures.items, null);
  };
  const ownIssuer = { name: 'Otra Firma SRL', taxId: '', address: '', phone: '', email: '', website: '', logo: '' };
  const stamped = { status: 'issued', design: { ...design, showStamp: true, stampImage: png } };
  assert.equal(stampAfter({ ...stamped, issuer: ownIssuer }, 'data:image/png;base64,ELECTSUN'), png, 'nunca el sello de otro emisor: el suyo');
  assert.equal(stampAfter({ design: { ...design, showStamp: true }, issuer: ownIssuer }, 'data:image/png;base64,ELECTSUN'), null, 'sin sello propio no estrena el de Electsun');
  assert.equal(stampAfter({ ...stamped, issuer: ownIssuer }, png), png, 'el mismo sello se conserva');
  assert.equal(stampAfter(stamped, 'data:image/png;base64,ELECTSUN'), 'data:image/png;base64,ELECTSUN', 'si pasa a emitir Electsun, su sello');
  const folderless = importLocalWorkspace({ ...emptyWorkspace(), folderDeletionQueue: [{ id: 'f', baseVersion: 1 }] as never }, { projects: [local('p', { folderId: 'f' })], folders: [{ id: 'f', name: 'Vieja', createdAt: stamp }] }, context).workspace;
  assert.deepEqual([folderless.folders, folderless.folderChanges, folderless.projects[0].folderId], [[], {}, undefined]);

  // Lo que esta organización ya mandó borrar no se ofrece ni se copia, aunque el borrado siga en cola.
  const queued = { ...emptyWorkspace(), projectDeletionQueue: [{ id: 'l-1' }], quotationDeletionQueue: [{ id: 'q-1' }], clientDeletionQueue: [{ id: 'c-1' }] } as never as OrganizationWorkspace;
  const rest = importLocalWorkspace(queued, { projects: [local('l-1'), local('l-2')], quotations: [quotation('q-1'), quotation('q-2')] as never, clients: before.clients }, context);
  assert.deepEqual([rest.workspace.projects.map((p) => p.id), rest.workspace.quotations.map((q) => q.id), rest.workspace.clients.map((c) => c.id), rest.alreadyThere], [['l-2'], ['q-2'], ['c-igual'], 1]);
  // Cuentas de otro servidor en los seguimientos y un precio genérico que Electsun no tiene: la API los rechazaría o no llevarían a nada.
  const stale = importLocalWorkspace(emptyWorkspace(), { projects: [local('p', {
    commercial: { status: 'approved', note: 'n', ownerId: 'u-vieja', updatedById: 'u-vieja', reports: [{ id: 'r', projectId: 'p', status: 'approved', note: 'n', ownerId: 'u-vieja', createdById: 'u-vieja', createdAt: stamp }] },
    specs: { ...BENCHMARK_PROJECT.specs, panels: [panelGroup({ id: 'g', brandModel: 'Panel suelto 999', genericPriceInfo: { priceUSD: 88, observedAt: stamp, observationId: 'obs-local' } })] } as never,
  })] }, context).workspace.projects[0];
  assert.deepEqual([stale.commercial!.ownerId, stale.commercial!.updatedById, stale.commercial!.reports![0].ownerId, stale.commercial!.reports![0].createdById], ['u', undefined, undefined, 'u']);
  assert.deepEqual(stale.specs.panels![0].genericPriceInfo, { priceUSD: 88, observedAt: stamp, observationId: '' }, 'el precio escrito queda; el registro que nadie tiene, no');

  // Nada que ofrecer: instalación nueva o sin propuestas.
  install({});
  await gateDone('u-ana');
  assert.equal(offered(), false);
  console.log('PASS: importación local (oferta única por instalación, referencias, autoría, LECTOR, lápidas y papelera, sin conexión, interrupciones, 500 propuestas en', Math.round(elapsed), 'ms, choques de equipos).');
} finally {
  registerPersistFlush(flushSimulationStorePersistence);
  store.setState(initial, true);
}
process.exit(0);
