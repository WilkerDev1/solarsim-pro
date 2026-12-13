/**
 * «Exportar copia (.json)» de lo guardado sin cuenta promete un respaldo: «Importar copia de seguridad» tiene que recuperar
 * también sus cotizaciones y clientes, y no solo las propuestas. Store real, sin red.
 */
import assert from 'node:assert/strict';
import { useSimulationStore as store } from '../store/useSimulationStore';
import { localBackupPayload, localWorkspaceBackup } from '../features/session/localWorkspaceBackup';
import { emptyWorkspace } from '../store/sync/organizationWorkspace';
import { BENCHMARK_PROJECT } from '../engine/referenceCase';
import { emptyQuotationContent } from '../../shared/quotations';
import { featureScope } from '../../shared/applicationFeatures';

const serverUrl = 'https://respaldo.example.invalid', org = 'org-respaldo', scope = featureScope(serverUrl, org);
const stamp = '2026-11-01T12:00:00.000Z';
const initial = { ...store.getState() };
const party = { name: 'Hotel', attention: '', taxId: '', phone: '', email: '', address: '' };
const quotation = (id: string, extra: object = {}) => ({
  ...emptyQuotationContent('2026-11-01', { client: party, issuer: { name: 'Mi empresa', taxId: '', address: '', phone: '', email: '', website: '', logo: '' }, items: [{ id: 'l1', kind: 'item', description: 'Panel', detail: '', quantity: 2, unit: 'ud', unitPriceCents: 1000 }] as never }),
  id, number: 'COT-2026-0001', version: 3, baseVersion: 3, createdById: 'otra', createdBy: 'Local', createdAt: stamp, updatedAt: stamp, ...extra,
});
const client = (id: string, name: string, taxId = '') => ({ id, kind: 'persona', name, taxId, phone: '', email: '', address: '', province: '', notes: '', createdAt: stamp });
const project = { ...structuredClone(BENCHMARK_PROJECT), id: 'p-1', clientId: 'c-1', client: { ...BENCHMARK_PROJECT.client, name: 'Uno', projectId: 'SP-R-1', quoteNumber: 'C-R-1' }, createdAt: stamp, updatedAt: stamp };
const file = (workspace: object) => JSON.parse(JSON.stringify(localBackupPayload(localWorkspaceBackup({ ...store.getState(), workspaceScope: 'local', ...emptyWorkspace(), ...workspace } as never), stamp)));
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

store.setState(initial, true);
console.log('Local backup restore tests passed.');
process.exit(0);
