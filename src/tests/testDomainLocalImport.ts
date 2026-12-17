import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { useSimulationStore as store, flushSimulationStorePersistence } from '../store/useSimulationStore';
import { localBackupPayload, localWorkspaceBackup } from '../features/session/localWorkspaceBackup';
import { emptyWorkspace, type OrganizationWorkspace } from '../store/sync/organizationWorkspace';
import { BENCHMARK_PROJECT, BENCHMARK_LEGACY_SPECS } from '../engine/referenceCase';
import { emptyQuotationContent, freezePrintedDesign, validateQuotationTemplate, type QuotationSignature, type QuotationTemplate } from '../../shared/quotations';
import { featureScope } from '../../shared/applicationFeatures';
import { effectivePermissions } from '../../shared/permissions';
import { printedSignature, printedStamp } from '../features/quotations/library';
import { importLocalWorkspace, normalizeLocalImport } from '../store/sync/localImport';
import { sha256HexSync } from '../utils/sha256';
import { assetRef } from '../../shared/documentAssets';
import { localArchiveStatus, shouldOfferLocalImport, currentLocalImportOffer, IMPORT_STORAGE_FULL_TEXT } from '../store/slices/localImportSlice';
import { serializeSimulationStore } from '../store/persistence/serializeSimulationStore';
import { createLocalInstall, localProject, STAMP, localProject as local, projectOf } from './support/localInstall';
import { sleep, withOnline } from './support/syntheticAccountsApi';
import { registerPersistFlush } from '../store/persistence/persistFlush';
import { hydrateSimulationStore } from '../store/persistence/hydrateSimulationStore';
import { DEFAULT_EQUIPMENT_CATALOG } from '../data/defaultEquipmentCatalog';
import { localArchiveText } from '../features/session/localImportText';
import type { ProjectSimulation, SolarEquipmentItem } from '../types';
import { DEFAULT_LOCAL_COMPANY } from '../types/companyProfile';
import { documentCompany } from '../utils/documentTextContext';
import { resolveGroupCatalogItem } from '../utils/equipmentGroups';
import { section, finish } from './support/testKitA';

const stamp = '2026-11-01T12:00:00.000Z';
const file = (workspace: object) => JSON.parse(JSON.stringify(localBackupPayload(localWorkspaceBackup({ ...store.getState(), workspaceScope: 'local', ...emptyWorkspace(), ...workspace } as never), stamp)));
const offered = () => shouldOfferLocalImport(store.getState());

await section('LocalBackupRestore', async () => {
  const serverUrl = 'https://respaldo.example.invalid', org = 'org-respaldo', scope = featureScope(serverUrl, org);
  const initial = { ...store.getState() };
  const party = { name: 'Hotel', attention: '', taxId: '', phone: '', email: '', address: '' };
  const quotation = (id: string, extra: object = {}) => ({
    ...emptyQuotationContent('2026-11-01', { client: party, issuer: { name: 'Mi empresa', taxId: '', address: '', phone: '', email: '', website: '', logo: '' }, items: [{ id: 'l1', kind: 'item', description: 'Panel', detail: '', quantity: 2, unit: 'ud', unitPriceCents: 1000 }] as never }),
    id, number: 'COT-2026-0001', version: 3, baseVersion: 3, createdById: 'otra', createdBy: 'Local', createdAt: stamp, updatedAt: stamp, ...extra,
  });
  const client = (id: string, name: string, taxId = '') => ({ id, kind: 'persona', name, taxId, phone: '', email: '', address: '', province: '', notes: '', createdAt: stamp });
  const project = { ...structuredClone(BENCHMARK_PROJECT), id: 'p-1', clientId: 'c-1', client: { ...BENCHMARK_PROJECT.client, name: 'Uno', projectId: 'SP-R-1', quoteNumber: 'C-R-1' }, createdAt: stamp, updatedAt: stamp };
  const signIn = (role = 'EDITOR') => {
    store.setState(initial, true);
    const user = { id: 'u-ana', name: 'Ana', email: 'ana@example.invalid', role, organizationId: org };
    store.setState({ ...emptyWorkspace(), workspaceScope: scope, syncSettings: { serverUrl, authToken: null, currentUser: user, autoSyncEnabled: false, lastSyncTimestamp: null } } as never);
  };
  const importFile = (data: unknown) => store.getState().importProjectsFromJSON(data);
  // 1. Solo cotizaciones: antes se rechazaba el archivo entero.
  signIn();
  const onlyQuotations = file({ quotations: [quotation('q-1', { status: 'issued', clientId: 'c-1' })], clients: [client('c-1', 'Uno')] });
  const first = importFile(onlyQuotations);
  assert.equal(first.success, true, first.message);
  assert.match(first.message, /1 cotización/);
  let [restored] = store.getState().quotations;
  assert.equal(restored.id, 'q-1');
  assert.deepEqual([restored.number, restored.status, restored.baseVersion, restored.createdById, restored.organizationId], [null, 'draft', 0, 'u-ana', org], 'borrador sin número, a nombre de quien importa');
  assert.equal(restored.items[0].quantity, 2);
  assert.equal(restored.issuer.name, 'Electsun S.R.L.', '«Mi empresa» nunca se conserva');
  assert.ok(store.getState().quotationChanges['q-1'], 'queda por sincronizar');
  assert.equal(restored.clientId, 'c-1');
  assert.ok(store.getState().clients.some((item) => item.id === 'c-1') && store.getState().clientChanges['c-1']);
  // 2. Repetirla no duplica ni pisa lo editado.
  store.setState((s) => ({ quotations: s.quotations.map((item) => ({ ...item, notes: 'editada aquí' })) }));
  const again = importFile(onlyQuotations);
  assert.equal(again.success, true);
  assert.match(again.message, /ya estaba/);
  assert.equal(store.getState().quotations.length, 1);
  assert.equal(store.getState().quotations[0].notes, 'editada aquí');
  // 3. Con propuestas: se recuperan las dos cosas y la cotización sigue enlazada a su propuesta.
  signIn();
  const both = importFile(file({ projects: [project], clients: [client('c-1', 'Uno')], quotations: [quotation('q-1', { sourceProjectId: 'p-1' }), quotation('q-2', { sourceProjectId: 'p-perdida' })] }));
  assert.equal(both.success, true);
  assert.match(both.message, /2 cotizaciones/);
  assert.equal(both.count, 1);
  assert.ok(store.getState().projects.some((item) => item.id === 'p-1'));
  assert.deepEqual(store.getState().quotations.map((item) => [item.id, item.sourceProjectId]), [['q-1', 'p-1'], ['q-2', undefined]], 'ningún enlace sin destino');
  // 4. Una propuesta que choca abre su diálogo: las cotizaciones esperan a saber a qué propuesta quedan unidas.
  for (const [strategy, sameId] of [['next_sequence', true], ['copy_version', true], ['overwrite', true], ['next_sequence', false], ['overwrite', false]] as const) {
    const existing = sameId ? 'p-1' : 'p-otra', why = `${strategy}, ${sameId ? 'mismo id' : 'mismo número'}`;
    signIn();
    store.setState({ projects: [{ ...project, id: existing }] as never });
    const anexo = { id: 'a1', fileName: 'a.pdf', fileSize: 1, pageCount: 1, title: 'A', uploadedAt: stamp, mode: 'include', origin: 'proposal', sourceProjectId: 'p-1' };
    assert.equal(importFile(file({ projects: [project], quotations: [quotation('q-1', { sourceProjectId: 'p-1', attachments: [anexo] })] })).success, true);
    assert.ok(store.getState().pendingImportConflict);
    assert.equal(store.getState().quotations.length, 0, `${why}: todavía no`);
    store.getState().resolveImportConflict(strategy);
    const target = store.getState().activeProjectId, [linked] = store.getState().quotations;
    assert.equal(target === existing, strategy === 'overwrite', why);
    assert.equal(linked?.sourceProjectId, target, `${why}: unida a la propuesta que quedó`);
    assert.equal(linked.attachments[0].sourceProjectId, target, why);
    assert.match(store.getState().saveFeedbackMessage ?? '', /1 cotización/, why);
  }
  signIn();
  store.setState({ projects: [project] as never });
  importFile(file({ projects: [project], quotations: [quotation('q-1')] }));
  store.getState().cancelImportConflict();
  assert.equal(store.getState().quotations.length, 0, 'cancelar no importa nada');
  // Con varias propuestas no hay diálogo: la que choca entra con otro id y su cotización la sigue.
  signIn();
  store.setState({ projects: [project] as never });
  importFile(file({ projects: [project, { ...project, id: 'p-2' }], quotations: [quotation('q-1', { sourceProjectId: 'p-1' }), quotation('q-2', { sourceProjectId: 'p-2' })] }));
  const copyId = store.getState().projects.find((item) => !['p-1', 'p-2'].includes(item.id))!.id;
  assert.deepEqual(store.getState().quotations.map((item) => item.sourceProjectId), [copyId, 'p-2']);
  // 5. El archivo no es de fiar: lo inválido se salta y se dice; un LECTOR no importa cotizaciones.
  signIn();
  const broken = onlyQuotations;
  const dirty = importFile({ ...broken, clients: [{ id: 'c-x' }, null], quotations: [quotation('q-buena'), { id: 'q-mala', items: 'no' }, null, { ...quotation('q-sin'), id: 7 }] });
  assert.equal(dirty.success, true);
  assert.match(dirty.message, /3 cotizaciones no se pudieron leer/);
  assert.deepEqual(store.getState().quotations.map((item) => item.id), ['q-buena']);
  assert.equal(store.getState().clients.length, 0);
  signIn('LECTOR');
  assert.equal(importFile(onlyQuotations).success, false);
  assert.equal(store.getState().quotations.length, 0);
  assert.equal(importFile({ quotations: [] }).success, false, 'un archivo vacío sigue sin ser válido');
  // 6. El servidor ya la tenía (restaurada antes en otro equipo): la copia intacta cede y no deja un conflicto que resolver.
  signIn();
  importFile(onlyQuotations);
  const served = { ...store.getState().quotations[0], number: 'COT-2026-0042', notes: 'del servidor', version: 5, baseVersion: 5 };
  store.setState((s) => ({ quotationChanges: { ...s.quotationChanges, 'q-1': { ...s.quotationChanges['q-1'], serverQuotation: served } } }));
  store.getState().settleLocalImport();
  assert.deepEqual([store.getState().quotations[0].number, store.getState().quotations[0].notes], ['COT-2026-0042', 'del servidor']);
  assert.equal(store.getState().quotationChanges['q-1'], undefined);
  // 7. Sin cotizaciones en el archivo: los clientes y las carpetas en uso vuelven igual, y las variantes siguen a su original.
  const folder = (id: string, name: string) => ({ id, name, createdAt: stamp });
  const second = { ...project, id: 'p-2', client: { ...project.client, name: 'Dos', projectId: 'SP-R-2', quoteNumber: 'C-R-2' } };
  const without = file({
    projects: [{ ...project, folderId: 'f-1' }, { ...second, clientId: 'c-perdido', folderId: 'f-perdida', proposalLink: { parentId: 'p-1', color: '#2563b8' } }, { ...second, id: 'p-papelera', isDeleted: true, folderId: 'f-papelera' }],
    clients: [client('c-1', 'Uno')], folders: [folder('f-1', 'Residencial'), folder('f-sin-uso', 'Vacía'), folder('f-papelera', 'Vieja')],
  });
  assert.deepEqual(without.folders.map((item: { id: string }) => item.id), ['f-1'], 'el archivo lleva solo las carpetas en uso');
  signIn();
  const noQuotations = importFile(without);
  assert.equal(noQuotations.success, true);
  assert.match(noQuotations.message, /2 proyecto.*1 cliente/);
  const saved = (id: string) => store.getState().projects.find((item) => item.id === id)!;
  assert.deepEqual([saved('p-1').clientId, saved('p-1').folderId], ['c-1', 'f-1']);
  assert.deepEqual([store.getState().clients.map((item) => item.id), store.getState().folders.map((item) => item.name)], [['c-1'], ['Residencial']]);
  assert.ok(store.getState().clientChanges['c-1'] && store.getState().folderChanges['f-1'], 'quedan por sincronizar');
  assert.deepEqual([saved('p-2').clientId, saved('p-2').folderId], [undefined, undefined], 'sin destino: nada apunta a un cliente o carpeta que no existe');
  assert.deepEqual(saved('p-2').proposalLink, { parentId: 'p-1', color: '#2563b8' });
  // Repetirlo: las propuestas entran como copias nuevas, unidas entre sí; ni el cliente ni la carpeta se duplican.
  importFile(without);
  const twins = store.getState().projects.filter((item) => !['p-1', 'p-2'].includes(item.id));
  assert.deepEqual([twins.length, store.getState().clients.length, store.getState().folders.length], [2, 1, 1]);
  assert.equal(twins.find((item) => item.proposalLink)!.proposalLink!.parentId, twins.find((item) => !item.proposalLink)!.id, 'la variante sigue a la copia de su original');
  // Solo clientes, y un enlace circular escrito a mano.
  signIn();
  const onlyClients = importFile(file({ clients: [client('c-1', 'Uno'), client('c-2', 'Dos')] }));
  assert.deepEqual([onlyClients.success, store.getState().clients.length], [true, 2], onlyClients.message);
  assert.match(onlyClients.message, /2 clientes/);
  signIn();
  importFile({ projects: [{ ...project, proposalLink: { parentId: 'p-2' } }, { ...second, proposalLink: { parentId: 'p-1' } }] });
  assert.ok(store.getState().projects.some((item) => !item.proposalLink?.parentId), 'nunca un círculo: la API lo rechazaría');
  // El cliente del archivo es uno que Electsun ya tiene (mismo RNC), o el mismo id: las propuestas usan el suyo.
  signIn();
  store.setState({ clients: [client('c-electsun', 'Hotel SRL', '101000011')] as never });
  importFile(file({ projects: [project, second], clients: [client('c-1', 'Hotel', '1-01-00001-1')] }));
  assert.deepEqual([store.getState().clients.length, saved('p-1').clientId], [1, 'c-electsun']);
  // Una sola propuesta que choca: los clientes esperan a la respuesta, como las cotizaciones.
  for (const strategy of ['next_sequence', 'overwrite'] as const) {
    signIn();
    store.setState({ projects: [{ ...project, clientId: 'c-suyo' }], clients: [client('c-suyo', 'Suyo')] } as never);
    importFile(file({ projects: [project], clients: [client('c-1', 'Uno')] }));
    assert.equal(store.getState().clients.length, 1, 'todavía no');
    store.getState().resolveImportConflict(strategy);
    assert.deepEqual([saved(store.getState().activeProjectId).clientId, store.getState().clients.length], ['c-1', 2], strategy);
  }
  // Un archivo de una sola propuesta (sin clientes): al sobrescribir no se lleva el cliente que la propuesta ya tenía.
  signIn();
  store.setState({ projects: [{ ...project, clientId: 'c-suyo' }], clients: [client('c-suyo', 'Suyo')] } as never);
  importFile({ project });
  store.getState().resolveImportConflict('overwrite');
  assert.equal(saved('p-1').clientId, 'c-suyo');
  signIn();
  importFile({ project });
  assert.equal(saved('p-1').clientId, undefined, 'y una nueva no nombra un cliente que nadie tiene');
  // Un LECTOR no da de alta clientes, y sus propuestas no los nombran.
  signIn('LECTOR');
  importFile(without);
  assert.deepEqual([store.getState().clients.length, store.getState().folders.length, store.getState().projects.filter((item) => item.clientId || item.folderId).length], [0, 0, 0]);
  // Propuestas = Editar con Clientes = Ver y Cotizaciones = Sin acceso: cada colección pide su propio permiso (ADR 0016).
  signIn();
  store.setState((s) => ({ syncSettings: { ...s.syncSettings, currentUser: { ...s.syncSettings.currentUser!, permissions: effectivePermissions({ role: 'EDITOR', overrides: { clients: 'view', quotations: 'none' } }) } } }));
  const partial = importFile(file({ projects: [project], quotations: [quotation('q-1')], clients: [client('c-1', 'Uno')] }));
  assert.equal(store.getState().clients.length, 0, 'sin Clientes = Editar no da de alta clientes');
  assert.equal(store.getState().quotations.length, 0, 'sin Cotizaciones = Editar no importa cotizaciones');
  assert.deepEqual(store.getState().projects.map((item) => item.clientId), [undefined], 'la propuesta entra sin nombrar un cliente que no se pudo crear');
  assert.match(partial.message, /no se importaron/);
  // Con Cotizaciones = Editar pero sin Propuestas = Editar, un archivo de solo cotizaciones sí entra.
  signIn();
  store.setState((s) => ({ syncSettings: { ...s.syncSettings, currentUser: { ...s.syncSettings.currentUser!, permissions: effectivePermissions({ role: 'EDITOR', overrides: { proposals: 'view' } }) } } }));
  assert.equal(importFile(onlyQuotations).success, true);
  assert.deepEqual(store.getState().quotations.map((item) => item.id), ['q-1']);
  store.setState(initial, true);
});

await section('LocalImportLibrary', async () => {
  const serverUrl = 'https://biblioteca.example.invalid', org = 'org-biblioteca', scope = featureScope(serverUrl, org);
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  const other = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const hash = (text: string) => createHash('sha256').update(text).digest('hex');
  for (const text of ['', 'abc', 'ñandú €', png, ...[54, 55, 56, 63, 64, 65, 119, 120].map((n) => 'a'.repeat(n))]) assert.equal(sha256HexSync(text), hash(text), text.slice(0, 20));
  const meta = (id: string) => ({ id, version: 0, baseVersion: 0, createdById: '', createdBy: '', createdAt: stamp, updatedAt: stamp });
  const signer = (id: string, name: string, extra: Partial<QuotationSignature> = {}): QuotationSignature => ({ ...meta(id), kind: 'signature', name, role: 'Ventas', image: png, isDefault: false, ...extra });
  const seal = (id: string, image: string, extra: Partial<QuotationSignature> = {}) => signer(id, 'Sello', { kind: 'stamp', role: '', image, isDefault: true, ...extra });
  const design = emptyQuotationContent('2026-11-01').design;
  const template = (id: string, name: string, extra: object = {}): QuotationTemplate => {
    const valid = validateQuotationTemplate({ name, design, notes: 'Notas', ...extra });
    assert.ok(valid.ok);
    return { ...meta(id), ...valid.value };
  };
  const library = (signatures: QuotationSignature[], templates: QuotationTemplate[] = [], deleted: string[] = []) => ({
    signatures: { items: signatures, changes: {}, deletions: deleted.map((id) => ({ id, baseVersion: 1 })), cursor: null }, templates: { items: templates, changes: {}, deletions: [], cursor: null },
  }) as never;
  const ownIssuer = { name: 'Otra Firma SRL', taxId: '', address: '', phone: '', email: '', website: '', logo: '' };
  const quotation = (id: string, extra: { design?: object } & Record<string, unknown> = {}) => ({
    ...emptyQuotationContent('2026-11-01', { client: { name: 'Hotel', attention: '', taxId: '', phone: '', email: '', address: '' }, issuer: ownIssuer, items: [{ id: 'l1', kind: 'item', description: 'Panel', detail: '', quantity: 1, unit: 'ud', unitPriceCents: 1000 }] as never }),
    ...meta(id), number: null, ...extra, design: { ...design, ...extra.design },
  }) as never;
  const context = { scope, serverUrl, user: { id: 'u', name: 'U', email: 'u@example.invalid', organizationId: org } };
  const run = (orgLibrary: never, localLibrary: never, quotations: never[], extra: object = {}) =>
    importLocalWorkspace({ ...emptyWorkspace(), quotationLibrary: orgLibrary }, { quotations, quotationLibrary: localLibrary }, { ...context, ...extra }).workspace;
  const signs = (out: ReturnType<typeof run>, at = 0) => printedSignature(out.quotations[at], out.quotationLibrary.signatures.items);
  // ── 1. Firma: mismo id en Electsun con otro contenido (borrador que la elige, borrador que usa la predeterminada, emitida).
  const local = signer('f-1', 'Ana Local', { isDefault: true });
  for (const [why, extra] of [
    ['elegida', { design: { showSignature: true, signatureId: 'f-1' } }], ['predeterminada', { design: { showSignature: true } }],
    ['emitida', { status: 'issued', design: { showSignature: true, signature: { name: 'Ana Local', role: 'Ventas', image: png } } }],
  ] as const) {
    for (const theirs of [signer('f-1', 'Otra Persona', { version: 3 }), signer('f-1', 'Ana Local', { image: other }), signer('f-1', 'Ana Local', { role: 'Gerente' })]) {
      const out = run(library([theirs]), library([local]), [quotation('q', extra)]);
      assert.deepEqual(signs(out), { name: 'Ana Local', role: 'Ventas', image: png }, why);
      const { items, changes } = out.quotationLibrary.signatures;
      assert.equal(items.find((item) => item.id === 'f-1'), theirs, 'la de Electsun no se toca');
      assert.equal(items.length, 2);
      const copy = items.find((item) => item.id !== 'f-1')!;
      assert.ok(changes[copy.id] && !copy.isDefault && copy.id.length <= 64, 'la copia queda por subir');
      // Determinista, y repetirla (otra cotización, otro equipo) reutiliza la copia.
      assert.equal(run(library([theirs]), library([local]), [quotation('q', extra)]).quotationLibrary.signatures.items[1].id, copy.id);
      const again = run(library(items), library([local]), [quotation('q2', extra)]);
      assert.deepEqual([again.quotationLibrary.signatures.items.length, again.quotations[0].design.signatureId], [2, copy.id]);
    }
  }
  // Idéntica: se reutiliza, también si Electsun guarda la imagen por su referencia o la marca como predeterminada.
  for (const same of [signer('f-1', 'Ana Local'), signer('f-1', 'Ana Local', { image: assetRef(hash(png)), isDefault: true, version: 4, updatedAt: '2026-12-01T00:00:00.000Z' })]) {
    const out = run(library([same]), library([local]), [quotation('q', { design: { showSignature: true, signatureId: 'f-1' } })]);
    assert.deepEqual([out.quotationLibrary.signatures.items, out.quotations[0].design.signatureId], [[same], 'f-1']);
  }
  // Ya importada desde aquí y editada después en Electsun: no se duplica si nadie la usa; si una cotización la imprimía, sí.
  assert.equal(run(library([signer('f-1', 'Editada')]), library([local]), [], { importedIds: ['f-1'] }).quotationLibrary.signatures.items.length, 1);
  assert.equal(signs(run(library([signer('f-1', 'Editada')]), library([local]), [quotation('q', { design: { showSignature: true } })], { importedIds: ['f-1'] }))?.name, 'Ana Local');
  // ── 2. Sello: el local con el mismo id se conserva aparte y la cotización con emisor propio imprime el suyo, no el de Electsun.
  const stamped = { design: { showStamp: true, showSignature: false } };
  const clash = run(library([seal('s-1', other)]), library([seal('s-1', png)]), [quotation('q', stamped)]);
  assert.deepEqual(clash.quotationLibrary.signatures.items.map((item) => [item.image, item.isDefault]), [[other, true], [png, false]]);
  const stampOf = (out: ReturnType<typeof run>, issuerSeal: string | null = null) => printedStamp(out.quotations[0], out.quotationLibrary.signatures.items, issuerSeal);
  assert.equal(stampOf(clash), png);
  // Emitida con su copia fija (esté o no en la biblioteca), borrador con sello elegido, y sello del membrete local.
  const issued = { status: 'issued', design: { showStamp: true, showSignature: false, stampImage: png } };
  const letterhead = { companies: [{ id: 'co', name: ownIssuer.name, signatureSealBase64: png }] } as never;
  const local1 = library([seal('s-1', png, { isDefault: false }), seal('s-2', other)]);
  for (const [why, shelf, extra, rest] of [
    ['emitida, sello aún en la biblioteca', local1, issued, {}], ['emitida, sello ya borrado', library([]), issued, {}],
    ['borrador con sello elegido', local1, { design: { ...stamped.design, stampId: 's-1' } }, {}], ['borrador con el del membrete', library([]), stamped, letterhead],
    ['emitida con el del membrete', library([]), { status: 'issued', design: stamped.design }, letterhead],
  ] as const) for (const theirs of [[], [seal('s-electsun', other)], [seal('s-1', other)]]) {
    const bring = (orgLibrary: never) => importLocalWorkspace({ ...emptyWorkspace(), quotationLibrary: orgLibrary }, { quotations: [quotation('q', extra)], quotationLibrary: shelf, ...(rest as object) }, context).workspace;
    const out = bring(library(theirs));
    assert.equal(stampOf(out), png, why);
    assert.deepEqual(out.quotationLibrary.signatures.items.filter((item) => item.isDefault), theirs, `${why}: no desplaza al de Electsun`);
    // Al emitirla se fija el mismo, y repetir la importación no añade otro.
    assert.equal(freezePrintedDesign(out.quotations[0].design, out.quotationLibrary.signatures.items).stampImage, png, why);
    const { items } = out.quotationLibrary.signatures;
    assert.equal(bring(library(items)).quotationLibrary.signatures.items.length, items.length, why);
    // Si luego se borra su sello, tampoco estrena el de otro emisor.
    assert.equal(printedStamp(out.quotations[0], theirs, null), null, why);
  }
  // El mismo sello ya en Electsun con otro id: es ese, sin copia.
  const twin = run(library([seal('s-electsun', png)]), library([]), [quotation('q', issued)]);
  assert.deepEqual([twin.quotationLibrary.signatures.items.length, twin.quotations[0].design.stampId, stampOf(twin)], [1, 's-electsun', png]);
  const sameSeal = run(library([seal('s-1', assetRef(hash(png)))]), library([seal('s-1', png)]), [quotation('q', stamped)]);
  assert.equal(sameSeal.quotationLibrary.signatures.items.length, 1);
  assert.equal(printedStamp(sameSeal.quotations[0], sameSeal.quotationLibrary.signatures.items, null), assetRef(hash(png)), 'es el mismo sello, guardado por su referencia');
  // ── 3. Plantilla: igual; la cotización apunta a la suya, y la plantilla copiada a la firma copiada.
  const mine = template('t-1', 'Mi plantilla', { design: { ...design, accent: '#1f3fb4', signatureId: 'f-1' } });
  const templated = { design: { showSignature: true, signatureId: 'f-1', templateId: 't-1' } };
  const both = run(library([signer('f-1', 'Otra Persona')], [template('t-1', 'Mi plantilla')]), library([local], [mine]), [quotation('q', templated)]);
  const copied = both.quotationLibrary.templates.items.find((item) => item.id !== 't-1')!;
  assert.equal(both.quotationLibrary.templates.items.length, 2);
  assert.deepEqual([both.quotations[0].design.templateId, copied.design.accent], [copied.id, '#1f3fb4']);
  assert.equal(both.quotationLibrary.signatures.items.find((item) => item.id === copied.design.signatureId)?.name, 'Ana Local');
  assert.ok(both.quotationLibrary.templates.changes[copied.id]);
  const sameTemplate = run(library([local], [{ ...mine, isDefault: true, version: 7 }]), library([local], [mine]), [quotation('q', templated)]);
  assert.deepEqual([sameTemplate.quotationLibrary.templates.items.length, sameTemplate.quotations[0].design.templateId], [1, 't-1']);
  // Borrada en Electsun: no vuelve, como siempre.
  assert.deepEqual(run(library([], [], ['f-1']), library([local]), [quotation('q', { design: { showSignature: true } })]).quotationLibrary.signatures.items, []);
  // ── 4. La copia `.json` lleva las firmas, el sello y las plantillas que usan sus cotizaciones, y solo esas.
  const initial = { ...store.getState() };
  const signIn = (extra: object = {}) => {
    store.setState(initial, true);
    store.setState({ ...emptyWorkspace(), workspaceScope: scope, syncSettings: { serverUrl, authToken: null, currentUser: { ...context.user, role: 'EDITOR' }, autoSyncEnabled: false, lastSyncTimestamp: null }, ...extra } as never);
  };
  const shelf = library([local, signer('f-2', 'Elegida'), signer('f-3', 'De la plantilla'), signer('f-sin-uso', 'Nadie'), seal('s-1', png), seal('s-viejo', other, { isDefault: false })], [template('t-1', 'Mi plantilla', { design: { ...design, signatureId: 'f-3' } }), template('t-sin-uso', 'Otra')]);
  const seals = () => Object.fromEntries(store.getState().quotations.map((item) => [item.id, printedStamp(item, store.getState().quotationLibrary.signatures.items, null)]));
  const drafts = [
    quotation('q-elegida', { design: { showSignature: true, signatureId: 'f-2', templateId: 't-1' } }), quotation('q-predeterminada', { design: { showSignature: true } }),
    quotation('q-sin-firma', { design: { showSignature: false } }), quotation('q-sello', stamped),
  ];
  const backup = file({ quotations: drafts, quotationLibrary: shelf });
  assert.deepEqual([backup.signatures.map((item: { id: string }) => item.id).sort(), backup.templates.map((item: { id: string }) => item.id)], [['f-1', 'f-2', 'f-3', 's-1'], ['t-1']]);
  signIn();
  const printsBefore = { 'q-elegida': png, 'q-predeterminada': png, 'q-sin-firma': png, 'q-sello': png };
  const restored = store.getState().importProjectsFromJSON(backup);
  assert.equal(restored.success, true, restored.message);
  const printed = () => Object.fromEntries(store.getState().quotations.map((item) => [item.id, printedSignature(item, store.getState().quotationLibrary.signatures.items)?.name]));
  assert.deepEqual(printed(), { 'q-elegida': 'Elegida', 'q-predeterminada': 'Ana Local', 'q-sin-firma': undefined, 'q-sello': undefined });
  assert.deepEqual(seals(), printsBefore, 'el sello que imprimía, aunque aquí no sea el predeterminado');
  const shelfNow = () => store.getState().quotationLibrary;
  assert.deepEqual(shelfNow().signatures.items.map((item) => [item.id, item.isDefault]).sort(), [['f-1', false], ['f-2', false], ['f-3', false], ['s-1', false]], 'ninguna desplaza a las predeterminadas');
  assert.ok(Object.keys(shelfNow().signatures.changes).length === 4 && shelfNow().templates.changes['t-1'], 'quedan por subir');
  assert.equal(store.getState().quotations.find((item) => item.id === 'q-elegida')!.design.templateId, 't-1');
  // Repetirla con todo ya aquí no añade nada, aunque la firma se haya editado o borrado después.
  store.setState((s) => ({ quotationLibrary: { ...s.quotationLibrary, signatures: { ...s.quotationLibrary.signatures, items: s.quotationLibrary.signatures.items.filter((item) => item.id !== 'f-3').map((item) => (item.id === 'f-1' ? { ...item, name: 'Editada' } : item)) } } }));
  store.getState().importProjectsFromJSON(backup);
  assert.deepEqual([store.getState().quotations.length, shelfNow().signatures.items.length], [4, 3]);
  // Electsun tiene otra firma con ese id, y su predeterminada: la restaurada sigue imprimiendo la suya.
  signIn({ quotationLibrary: library([signer('f-1', 'Otra Persona', { isDefault: true }), seal('s-1', other)]) });
  store.getState().importProjectsFromJSON(backup);
  assert.deepEqual(seals(), printsBefore);
  assert.deepEqual(shelfNow().signatures.items.filter((item) => item.kind === 'stamp' && item.isDefault).map((item) => item.image), [other], 'el predeterminado de Electsun sigue siendo el suyo');
  assert.deepEqual(printed(), { 'q-elegida': 'Elegida', 'q-predeterminada': 'Ana Local', 'q-sin-firma': undefined, 'q-sello': undefined });
  // Emitidas con el sello fijado (aunque ya no esté en la biblioteca) y cotizaciones que imprimían el del membrete: igual.
  for (const orgLibrary of [library([]), library([seal('s-electsun', other)])]) {
    signIn({ quotationLibrary: orgLibrary });
    const made = file({
      quotations: [quotation('q-emitida', issued), quotation('q-membrete', stamped), quotation('q-membrete-emitida', { status: 'issued', design: stamped.design }), quotation('q-sin-sello', { design: { showStamp: false } })],
      quotationLibrary: library([]), ...(letterhead as object),
    });
    store.getState().importProjectsFromJSON(made);
    assert.deepEqual(seals(), { 'q-emitida': png, 'q-membrete': png, 'q-membrete-emitida': png, 'q-sin-sello': null });
  }
  // ── 5. Archivos anteriores (sin biblioteca) y archivos que no son de fiar.
  signIn({ quotationLibrary: library([signer('f-9', 'De Electsun', { isDefault: true })]) });
  const { signatures: _signatures, templates: _templates, ...older } = backup;
  assert.equal(store.getState().importProjectsFromJSON(older).success, true);
  assert.ok(Object.values(printed()).every((name) => name === undefined), 'sin la firma en el archivo no se estrena la de otra persona');
  assert.equal(shelfNow().signatures.items.length, 1);
  signIn();
  assert.equal(store.getState().importProjectsFromJSON({ ...backup, signatures: [null, 7, { id: 'f-1', kind: 'signature', name: 'X', image: 'javascript:1' }, { ...signer('f-2', 'Elegida'), version: 9, createdById: 'otro' }], templates: 'no' }).success, true);
  assert.equal(printed()['q-elegida'], 'Elegida');
  assert.deepEqual(shelfNow().signatures.items.map((item) => [item.id, item.version, item.createdById]), [['f-2', 0, 'u']]);
  store.setState(initial, true);
});

await section('LocalImportReconnect', async () => {
  const app = createLocalInstall('https://reconexion.example.invalid', 'org-reconexion', [
    { id: 'u-ana', name: 'Ana', email: 'ana@example.invalid', password: 'clave-ana-1', role: 'EDITOR' },
    { id: 'u-lector', name: 'Lia', email: 'lia@example.invalid', password: 'clave-lia-1', role: 'LECTOR' },
  ]);
  const { api, gateDone, reopen, sync } = app;
  const asked = (path: string) => api.seen.filter((line) => line === `GET ${path}`).length;
  const checks = () => [asked('/api/auth/me'), asked('/api/me/profile')];
  /** Disco de la versión anterior (sesión iniciada, espacio configurado y cuenta nunca confirmada), abierto sin red. */
  async function openOffline(id: string) {
    app.install({ projects: [localProject('l-1'), localProject('l-2')], activeProjectId: 'l-1' });
    await gateDone(id);
    const saved = { ...JSON.parse(JSON.stringify(serializeSimulationStore(store.getState()))), knownAccount: null };
    api.online = false;
    reopen(JSON.stringify(saved));
    // Lo que hace la app al abrir: validación silenciosa y primera sincronización.
    assert.equal((await store.getState().validateSession()).valid, false);
    assert.equal((await sync()).success, false);
    assert.equal(offered(), false, 'sin cuenta confirmada no se ofrece');
    assert.equal(localArchiveStatus(store.getState()).kind, 'unverified');
    api.seen.length = 0;
  }
  /** Retiene la primera petición a `path` hasta `release`: entonces entrega lo que el servidor contestó al enviarla, o falla la red. */
  function holdFirst(path: string, outcome: 'answers' | 'fails') {
    const transport = globalThis.fetch;
    let count = 0;
    let release = () => {};
    let markSent = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const sent = new Promise<void>((resolve) => { markSent = resolve; });
    globalThis.fetch = async (input, init) => {
      if (!String(input instanceof Request ? input.url : input).endsWith(path) || count++) return transport(input, init);
      const response = outcome === 'answers' ? await transport(input, init) : null;
      markSent();
      await gate;
      if (!response) throw new TypeError('Failed to fetch');
      return response;
    };
    return { sent, release: () => release(), count: () => count, restore: () => { globalThis.fetch = transport; } };
  }
  try {
    // ── 1. Vuelve la red: la sincronización confirma la cuenta y aparece la oferta; después no se pregunta más.
    await openOffline('u-ana');
    assert.equal((await sync()).success, false);
    assert.deepEqual(checks(), [0, 0], 'sin red no se insiste con la cuenta');
    api.online = true;
    assert.equal((await sync()).success, true);
    await sleep(20);
    assert.ok(offered(), 'al volver la red se ofrece, sin cerrar la app');
    assert.deepEqual(checks(), [1, 1]);
    await sync(3);
    await sleep(20);
    assert.deepEqual(checks(), [1, 1], 'cuenta confirmada: no se repite');
    // «No importar» sigue valiendo tras otro corte.
    store.getState().declineLocalImport();
    api.online = false; await sync();
    api.online = true; await sync(2);
    assert.equal(offered(), false);
    // ── 2. «No importar» ya decidido antes: la cuenta se confirma y no se pregunta.
    await openOffline('u-ana');
    store.setState((s) => ({ localImport: { ...s.localImport, status: 'declined', scope: s.workspaceScope } }));
    api.online = true;
    await sync(); await sleep(20);
    assert.ok(store.getState().knownAccount);
    assert.equal(offered(), false);
    // ── 3. LECTOR: se le explica una vez y no gasta la oferta.
    await openOffline('u-lector');
    api.online = true;
    await sync(); await sleep(20);
    assert.ok(offered());
    store.getState().acknowledgeReaderLocalImport();
    await sync(); await sleep(20);
    assert.equal(offered(), false);
    assert.equal(store.getState().localImport.status, 'undecided');
    // ── 4. Una API sin `/api/me/profile` contesta 404: se le pregunta una vez, no en cada sincronización.
    await openOffline('u-ana');
    api.legacy = true;
    api.online = true;
    await sync(4); await sleep(20);
    assert.deepEqual(checks(), [1, 1], 'respuesta definitiva: no se repite');
    assert.equal(offered(), false);
    api.legacy = false;
    // ── 5. Con la sincronización automática apagada no hay pasada que la confirme: el aviso de red de App lo hace solo.
    await openOffline('u-ana');
    api.online = true;
    await Promise.all([store.getState().confirmKnownAccount(), store.getState().confirmKnownAccount()]);
    await sleep(20);
    assert.ok(offered());
    assert.deepEqual(checks(), [1, 1], 'dos avisos seguidos son una petición');
    // ── 5b. La red se corta a mitad de la ficha (cabeceras 200, cuerpo cortado): no es una respuesta definitiva y se reintenta.
    await openOffline('u-ana');
    const transport = globalThis.fetch;
    let cut = 0;
    globalThis.fetch = async (input, init) => {
      const response = await transport(input, init);
      if (!String(input instanceof Request ? input.url : input).endsWith('/api/me/profile') || cut++) return response;
      return new Response(new ReadableStream({ start: (body) => body.error(new TypeError('conexión cortada')) }), { status: 200 });
    };
    api.online = true;
    await sync(); await sleep(20);
    assert.equal(cut, 1);
    assert.equal(offered(), false);
    await sync(); await sleep(20);
    globalThis.fetch = transport;
    assert.ok(offered(), 'tras un corte pasajero se vuelve a preguntar');
    // ── 5c. La red vuelve con la comprobación anterior todavía en curso y esa comprobación acaba fallando (sin sincronización
    // automática no hay otra pasada): el aviso no se pierde y se repite una sola vez.
    await openOffline('u-ana');
    {
      const held = holdFirst('/api/auth/me', 'fails');
      const opening = store.getState().validateSession();
      await held.sent;
      api.online = true;
      for (let i = 0; i < 3; i++) await store.getState().confirmKnownAccount();
      assert.equal(held.count(), 1, 'con una en curso no se lanza otra');
      held.release();
      assert.equal((await opening).valid, false);
      await sleep(20);
      assert.ok(offered(), 'al terminar la que estaba en curso se confirma la cuenta');
      assert.deepEqual([held.count(), asked('/api/me/profile')], [2, 1], 'varios avisos son una sola repetición');
      held.restore();
    }
    // Si la repetición también falla no hay bucle: se espera al siguiente aviso.
    await openOffline('u-ana');
    {
      const held = holdFirst('/api/auth/me', 'fails');
      const opening = store.getState().validateSession();
      await held.sent;
      await store.getState().confirmKnownAccount();
      held.release();
      await opening; await sleep(30);
      assert.equal(held.count(), 2, 'una repetición y nada más');
      held.restore();
    }
    // Si la que estaba en curso sale bien, no hace falta repetir nada.
    await openOffline('u-ana');
    {
      api.online = true;
      const held = holdFirst('/api/auth/me', 'answers');
      const opening = store.getState().validateSession();
      await held.sent;
      await store.getState().confirmKnownAccount();
      held.release();
      await opening; await sleep(20);
      assert.ok(offered());
      assert.deepEqual([held.count(), asked('/api/me/profile')], [1, 1]);
      held.restore();
    }
    // ── 5d. Contraseña temporal pendiente y cuenta sin confirmar: el foco no vuelve a preguntar por la cuenta.
    await openOffline('u-ana');
    app.api.user('u-ana').mustChangePassword = true;
    api.online = true;
    await sync(); await sleep(20);
    assert.equal(store.getState().syncSettings.currentUser?.mustChangePassword, true);
    assert.ok(store.getState().syncSettings.authToken);
    api.seen.length = 0;
    for (let i = 0; i < 3; i++) await store.getState().confirmKnownAccount();
    assert.deepEqual(checks(), [0, 0], 'con el cambio pendiente no se valida');
    app.api.user('u-ana').mustChangePassword = false;
    // ── 5e. Una respuesta de `/me` anterior al bloqueo llega después: no lo levanta.
    await openOffline('u-ana');
    {
      api.online = true;
      const held = holdFirst('/api/auth/me', 'answers');
      const opening = store.getState().validateSession();
      await held.sent;
      app.api.user('u-ana').mustChangePassword = true;
      await sync(); await sleep(20);
      assert.equal(store.getState().syncSettings.currentUser?.mustChangePassword, true);
      // Ni un instante: la puerta se abriría hasta que otra petición volviera a recibir el 403 (sin red, no volvería a cerrarse).
      let lifted = false;
      const stop = store.subscribe((state) => { lifted ||= !state.syncSettings.currentUser?.mustChangePassword; });
      held.release();
      await opening; await sleep(20);
      stop();
      assert.equal(lifted, false, 'el bloqueo no se levanta');
      assert.equal(store.getState().syncSettings.currentUser?.mustChangePassword, true);
      assert.equal(store.getState().knownAccount, null);
      held.restore();
      app.api.user('u-ana').mustChangePassword = false;
    }
    // ── 6. La sesión ya no vale: no se ofrece nada y se pide volver a entrar, sin bucle.
    await openOffline('u-ana');
    app.api.user('u-ana').authVersion++;
    api.online = true;
    await sync(3); await sleep(20);
    assert.equal(offered(), false);
    assert.equal(store.getState().syncSettings.authToken, null);
    assert.ok(checks()[0] <= 1 && checks()[1] === 0);
  } finally {
    // sin limpieza: el runner restaura el entorno
  }
});

await section('LocalImportRecovery', async () => {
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
    const migrated = importLocalWorkspace(emptyWorkspace(), { projects: [legacy], equipmentCatalog: [own('eq-propio', 'Panel propio 611')] }, { scope, serverUrl, user: { id: 'u', name: 'U', email: 'u@example.invalid', organizationId: org } }).workspace;
    assert.equal(migrated.projects[0].specs.panels?.[0]?.brandModel, 'Panel propio 611');
    assert.equal(migrated.projects[0].specs.panels![0].catalogItemId, 'eq-propio');
    assert.ok(migrated.equipmentCatalog.some((e) => e.id === 'eq-propio'), 'su equipo viaja');
    assert.equal('panelBrandModel' in migrated.projects[0].specs, false, 'sin campos del espejo');
    // Y el archivo se normaliza al abrir, también el de otra organización y lo apartado de otra cuenta.
    app.install({ projects: [] });
    const raw = { ...state(), workspaceScope: scope, syncSettings: { ...state().syncSettings, currentUser: { ...remembered, organizationId: org } }, organizationWorkspaces: { local: { ...emptyWorkspace(), projects: [legacy] }, 'x|y': { ...emptyWorkspace(), projects: [legacy] } }, accountPending: { [`${scope}|u-beto`]: { projects: [legacy] } } } as never as ReturnType<typeof state>;
    hydrateSimulationStore(raw);
    for (const p of [raw.organizationWorkspaces.local.projects[0], raw.organizationWorkspaces['x|y'].projects[0], raw.accountPending[`${scope}|u-beto`]!.projects[0]])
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
  } finally {
    registerPersistFlush(flushSimulationStorePersistence);
    store.setState(initial, true);
  }
});

await section('LocalImport', async () => {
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
  const quotation = (id: string, extra: object = {}) => ({
    ...emptyQuotationContent('2026-11-01', { client: { name: 'Hotel', attention: '', taxId: '', phone: '', email: '', address: '' }, issuer: { name: 'Mi empresa', taxId: '', address: '', phone: '', email: '', website: '', logo: '' }, items: [{ id: 'l1', kind: 'item', description: 'Panel', detail: '', quantity: 1, unit: 'ud', unitPriceCents: 1000 }] as never }),
    id, number: 'COT-2026-0001', version: 0, baseVersion: 0, createdById: '', createdBy: 'Local', createdAt: stamp, updatedAt: stamp, ...extra,
  });
  /** Un equipo que trabajó sin sesión: carpetas, clientes, equipos propios, cotizaciones y una en la papelera. */
  function localWorkspace(): Partial<OrganizationWorkspace> {
    const main = local('l-1', {
      folderId: 'f-usada', clientId: 'c-1',
      specs: { ...BENCHMARK_PROJECT.specs, panels: [panelGroup({ id: 'g1', catalogItemId: 'eq-propio', brandModel: 'Panel propio 611', selectedSupplierInfo: { supplierName: 'Suplidor local', priceUSD: 99, supplierPriceId: 'sp-eq-propio' } }), panelGroup({ id: 'g2', brandModel: 'Panel comun 600' })] } as never,
      commercial: { status: 'approved', note: 'ok', reports: [{ id: 'r1', projectId: 'l-1', status: 'approved', note: 'visita', ownerName: 'Persona local', createdAt: stamp }] },
    });
    return {
      projects: [main, local('l-2', { proposalLink: { parentId: 'l-1' }, folderId: 'f-fantasma' }), local('l-papelera', { isDeleted: true }), local('l-3', { proposalLink: { parentId: 'l-papelera' }, clientId: 'c-igual' })],
      activeProjectId: 'l-1',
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
  } finally {
    registerPersistFlush(flushSimulationStorePersistence);
    store.setState(initial, true);
  }
});

finish();
