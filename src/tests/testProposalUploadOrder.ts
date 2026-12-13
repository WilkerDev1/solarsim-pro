/**
 * Orden y salida del envío de propuestas (store y puerta reales; API sintética con las comprobaciones de la real):
 *
 *  1. Una variante nunca sale antes que su original: espera con él (retenido por su carpeta, en conflicto o recién cambiado de
 *     id en otro lote) y sube cuando el original está en el servidor.
 *  2. Lo que la propia sincronización devuelve a la cola se reenvía en ella; si algo queda, no se declara completada.
 *  3. Un `.json` restaurado con ids de otra organización entra con ids nuevos.
 *  4. Un ciclo de enlaces nunca deja propuestas esperando: se suelta el de la más antigua y suben todas.
 *  5. Una variante nueva espera mientras su original esté en la papelera y sale al restaurarlo; si se elimina, sube sin enlace.
 *  6. Una copia importada rechazada por otro motivo no pierde una carpeta que el servidor tiene.
 */
import assert from 'node:assert/strict';
import { useSimulationStore as store, flushSimulationStorePersistence } from '../store/useSimulationStore';
import { registerPersistFlush } from '../store/persistence/persistFlush';
import { emptyWorkspace } from '../store/sync/organizationWorkspace';
import type { ProjectFolder, ProjectSimulation } from '../types';
import { sleep } from './support/syntheticAccountsApi';
import { STAMP, createLocalInstall, localProject, projectOf } from './support/localInstall';

const serverUrl = 'https://orden.example.invalid', org = 'org-principal';
const app = createLocalInstall(serverUrl, org, [{ id: 'u-ana', name: 'Ana', email: 'ana@example.invalid', password: 'clave-ana-1', role: 'EDITOR' }]);
const { api, gateDone } = app;
const state = () => store.getState();
/** Una propuesta nueva de este espacio, aún sin subir. */
const fresh = (id: string, extra: Partial<ProjectSimulation> = {}) => localProject(id, { organizationId: org, syncServerUrl: serverUrl, version: 1, baseVersion: 0, syncStatus: 'pending', ...extra });
const variant = (id: string, parentId: string, extra: Partial<ProjectSimulation> = {}) => fresh(id, { proposalLink: { parentId }, ...extra });
const folder = (id: string): ProjectFolder => ({ id, name: `Carpeta ${id}`, color: '#10b981', description: '', hideFromGeneral: false, visibility: 'public', organizationId: org, createdAt: STAMP, createdById: 'u-eva' } as ProjectFolder);
/** Carpeta que otra cuenta de este equipo creó y aún no ha subido. */
const foreignFolder = () => ({ folders: [folder('f-eva')], folderChanges: { 'f-eva': { revision: 'r-eva', ownerId: 'u-eva', baseVersion: 0 } } });
const begin = async (projects: ProjectSimulation[], extra: object = {}, seed: () => void = () => {}) => {
  app.install({ ...emptyWorkspace() }, seed);
  await gateDone('u-ana');
  api.seen.length = 0;
  store.setState({ projects, ...extra } as never);
};
const sync = async () => { const result = await state().syncProjectsWithServer(); await sleep(5); return result; };
const onServer = () => [...app.data.rows.projects.keys()].sort();
const statuses = () => Object.fromEntries(state().projects.map((p) => [p.id, p.syncStatus]));
const pulls = () => api.seen.filter((line) => line === 'POST /api/sync/pull').length;
const autoSync = (autoSyncEnabled: boolean) => store.setState((s) => ({ syncSettings: { ...s.syncSettings, autoSyncEnabled } }));
/** Ejecuta `run` una vez, tras la descarga de propuestas y antes del envío. */
const beforePush = (run: () => void) => {
  const handle = app.data.handle;
  app.data.handle = (request) => { const reply = handle(request); if (request.path === '/api/sync/pull') { app.data.handle = handle; run(); } return reply; };
};

const failed: string[] = [];
async function check(name: string, run: () => Promise<void>) {
  try { await run(); } catch (error) { failed.push(`✗ ${name}\n    ${(error as Error).message.split('\n').slice(0, 24).join('\n    ')}`); }
}

// ── 1. Variantes y originales ────────────────────────────────────────────────────────────────────────────────────────
await check('1a. original retenido por la carpeta de otra cuenta: su variante espera con él, se cuenta y no hay bucle', async () => {
  // La nieta también espera; una suelta sube igual.
  await begin([variant('v-2', 'v-1'), variant('v-1', 'p-1'), fresh('p-1', { folderId: 'f-eva' }), fresh('suelta')], foreignFolder());
  autoSync(true);
  const result = await sync();
  assert.deepEqual(statuses(), { 'v-2': 'pending', 'v-1': 'pending', 'p-1': 'pending', suelta: 'synced' });
  assert.deepEqual(onServer(), ['suelta']);
  assert.equal(result.success, false);
  assert.match(result.message, /^3 propuesta\(s\) sin subir:.*otra cuenta de este equipo.*otra carpeta/);
  const before = pulls();
  await sleep(3500);
  assert.equal(pulls(), before, 'la sincronización automática no se relanza sola');
  autoSync(false);
  state().moveProjectToFolder('p-1', null);
  assert.deepEqual(await sync(), { success: true, message: 'Sincronización completada.' });
  assert.deepEqual(onServer(), ['p-1', 'suelta', 'v-1', 'v-2']);
  assert.equal(app.data.rows.projects.get('v-1')!.proposalLink.parentId, 'p-1');
});

await check('1a. un original que el servidor ya tiene no retiene nada, aunque sus cambios estén retenidos o en conflicto', async () => {
  const seeded = (id: string, extra: object = {}) => () => app.data.seed('projects', { ...fresh(id), syncStatus: 'synced', ...extra });
  await begin([fresh('p-1', { folderId: 'f-eva', baseVersion: 1 }), variant('v-1', 'p-1')], foreignFolder(), seeded('p-1'));
  await sync();
  assert.deepEqual(statuses(), { 'p-1': 'pending', 'v-1': 'synced' });
  // Alta cuyo recibo se perdió y que cambió allí: conflicto con copia del servidor, luego el original existe.
  await begin([fresh('p-1'), variant('v-1', 'p-1')], {}, seeded('p-1', { client: { ...fresh('p-1').client, name: 'De otro equipo' } }));
  await sync();
  assert.deepEqual(statuses(), { 'p-1': 'conflict', 'v-1': 'synced' });
  // Original borrado allí: la variante que ya estaba subida con ese enlace sigue guardando sus cambios.
  const link = { proposalLink: { parentId: 'p-1' } };
  await begin([fresh('p-1'), variant('v-1', 'p-1', { baseVersion: 1 })], {}, () => { seeded('v-1', link)(); app.data.purge('projects', 'p-1'); });
  await sync();
  assert.deepEqual(statuses(), { 'p-1': 'conflict', 'v-1': 'synced' });
});

await check('1. original rechazado sin copia en el servidor: la variante espera pendiente, se dice y no hay bucle', async () => {
  await begin([fresh('p-1', { clientId: 'x'.repeat(65) }), variant('v-1', 'p-1')]);
  autoSync(true);
  await sync();
  const result = await sync();
  assert.deepEqual(statuses(), { 'p-1': 'conflict', 'v-1': 'pending' });
  assert.equal(result.success, false);
  assert.match(result.message, /1 propuesta\(s\) sin subir:.*original/);
  const before = pulls();
  await sleep(3500);
  assert.equal(pulls(), before, 'nada que relanzar');
  autoSync(false);
  store.setState((s) => ({ projects: s.projects.map((p) => (p.id === 'p-1' ? { ...p, clientId: undefined, syncStatus: 'pending' as const } : p)) }));
  assert.equal((await sync()).success, true);
  assert.deepEqual(onServer(), ['p-1', 'v-1']);
});

await check('1b. más de 100: el original cambia de id en el primer lote y su variante, del segundo, sube en la misma pasada', async () => {
  const rest = Array.from({ length: 99 }, (_, i) => fresh(`s-${i}`));
  await begin([fresh('p-1'), ...rest, variant('v-1', 'p-1')], {}, () => app.data.foreign.projects.add('p-1'));
  store.setState((s) => ({ localImport: { ...s.localImport, status: 'accepted', scope: s.workspaceScope, importedIds: s.projects.map((p) => p.id) } }));
  const result = await sync();
  assert.equal(onServer().length, 101);
  assert.deepEqual(Object.values(statuses()).filter((status) => status !== 'synced'), []);
  assert.deepEqual(result, { success: true, message: 'Sincronización completada.' });
  const parent = app.data.rows.projects.get('v-1')!.proposalLink.parentId;
  assert.ok(parent !== 'p-1' && app.data.rows.projects.has(parent));
});

await check('1. una variante que ya quedó en conflicto sin diálogo sale cuando su original está en el servidor', async () => {
  // Ids propios: el reintento es uno por ejecución de la app.
  await begin([fresh('p-1', { folderId: 'f-eva' }), variant('v-a', 'p-1', { syncStatus: 'conflict' })], foreignFolder());
  const held = await sync();
  assert.deepEqual(statuses(), { 'p-1': 'pending', 'v-a': 'pending' });
  assert.match(held.message, /^2 propuesta/);
  state().moveProjectToFolder('p-1', null);
  assert.equal((await sync()).success, true);
  assert.deepEqual(onServer(), ['p-1', 'v-a']);
  // También si el original subió con la versión anterior.
  await begin([fresh('p-1', { baseVersion: 1, syncStatus: 'synced' }), variant('v-b', 'p-1', { syncStatus: 'conflict' })], {}, () => app.data.seed('projects', { ...fresh('p-1'), syncStatus: 'synced' }));
  assert.equal((await sync()).success, true);
  assert.deepEqual(onServer(), ['p-1', 'v-b']);
});

await check('1. lo que la API vuelve a rechazar no se reenvía en cada sincronización', async () => {
  await begin([fresh('p-mala', { clientId: 'x'.repeat(65), syncStatus: 'conflict' })]);
  const before = app.data.batches.length;
  await sync(); await sync(); await sync();
  assert.equal(app.data.batches.length - before, 1, 'un solo reintento');
  assert.deepEqual(statuses(), { 'p-mala': 'conflict' });
});

// ── 2. Éxito solo si no queda nada ───────────────────────────────────────────────────────────────────────────────────
await check('2. importadas y enlazadas, con el id del original en otra organización: suben en la primera sincronización', async () => {
  app.install({ projects: [localProject('h-1'), localProject('h-2', { proposalLink: { parentId: 'h-1' } })] }, () => app.data.foreign.projects.add('h-1'));
  await gateDone('u-ana');
  await app.importNow();
  const result = await sync();
  assert.equal(onServer().length, 2);
  assert.deepEqual(Object.values(statuses()), ['synced', 'synced']);
  assert.deepEqual(result, { success: true, message: 'Sincronización completada.' });
});

await check('2. si tras el reenvío aún queda algo que esta pasada devolvió a la cola, no se declara completada', async () => {
  await begin([fresh('h-1')], {}, () => app.data.foreign.projects.add('h-1'));
  // Los ids nuevos también están ocupados: ni el reenvío los admite.
  const has = app.data.foreign.projects.has.bind(app.data.foreign.projects);
  app.data.foreign.projects.has = () => true;
  const before = app.data.batches.length;
  const result = await sync();
  assert.equal(app.data.batches.length - before, 2, 'una sola pasada extra');
  assert.deepEqual(Object.values(statuses()), ['pending']);
  assert.equal(result.success, false);
  assert.match(result.message, /1 propuesta\(s\).*[Vv]uelve a sincronizar/);
  app.data.foreign.projects.has = has;
  assert.equal((await sync()).success, true);
  assert.equal(onServer().length, 1);
});

// ── 3. `.json` de otra organización ──────────────────────────────────────────────────────────────────────────────────
const retiredFile = () => ({ type: 'projects_backup', projects: ['r-1', 'r-2'].map((id, i) => ({
  ...localProject(id), organizationId: 'org-retirada', syncServerUrl: serverUrl, version: 4, baseVersion: 4, syncStatus: 'synced', clientId: 'c-1', folderId: 'f-1',
  client: { ...localProject(id).client, projectId: `SP-R-${i}`, quoteNumber: `C-R-${i}` }, ...(i ? { proposalLink: { parentId: 'r-1' } } : {}),
})) });
await check('3. restaurar un archivo de una organización retirada: ids nuevos, mismos enlaces y todo en el servidor', async () => {
  await begin([], {}, () => {
    app.data.foreign.projects.add('r-1').add('r-2');
    app.data.seed('clients', { id: 'c-1', kind: 'persona', name: 'Uno', taxId: '', phone: '', email: '', address: '', province: '', notes: '', createdAt: STAMP });
    app.data.seed('folders', { ...folder('f-1') });
  });
  const imported = state().importProjectsFromJSON(retiredFile());
  assert.equal(imported.count, 2, imported.message);
  const result = await sync();
  assert.equal(onServer().length, 2);
  assert.deepEqual(Object.values(statuses()), ['synced', 'synced']);
  assert.deepEqual(result, { success: true, message: 'Sincronización completada.' });
  const rows = [...app.data.rows.projects.values()], child = rows.find((row) => row.proposalLink?.parentId)!;
  assert.ok(rows.every((row) => /^proj-/.test(row.id) && row.clientId === 'c-1' && row.folderId === 'f-1'), JSON.stringify(rows.map((row) => [row.id, row.clientId, row.folderId])));
  assert.ok(app.data.rows.projects.has(child.proposalLink.parentId));
  assert.ok(projectOf(state().activeProjectId), 'la propuesta abierta sigue abierta');
  assert.deepEqual(state().localImport.importedIds, [], 'restaurar un archivo no es importar lo guardado sin cuenta');
});

await check('3. más de 100 de otra organización: la variante del segundo lote no se da por subida hasta que lo está', async () => {
  await begin([fresh('o-1'), ...Array.from({ length: 99 }, (_, i) => fresh(`o-s${i}`)), variant('o-v', 'o-1')]);
  for (const project of state().projects) app.data.foreign.projects.add(project.id);
  const first = await sync();
  assert.equal(onServer().length, 100);
  assert.equal(first.success, false, first.message);
  assert.equal((await sync()).success, true);
  assert.equal(onServer().length, 101);
});

await check('3. la que quedó atascada con una versión anterior también sale', async () => {
  await begin([fresh('r-1', { syncStatus: 'conflict' }), variant('r-2', 'r-1', { syncStatus: 'conflict' })], {}, () => app.data.foreign.projects.add('r-1').add('r-2'));
  assert.equal((await sync()).success, true);
  assert.equal(onServer().length, 2);
});

await check('3. lo que el servidor ya confirmó nunca cambia de id', async () => {
  await begin([fresh('p-1', { baseVersion: 3 })], {}, () => app.data.foreign.projects.add('p-1'));
  await sync();
  assert.deepEqual(statuses(), { 'p-1': 'conflict' });
});

// ── 4. Ciclos de enlaces ─────────────────────────────────────────────────────────────────────────────────────────────
const accepted = () => store.setState((s) => ({ localImport: { ...s.localImport, status: 'accepted', scope: s.workspaceScope, importedIds: s.projects.map((p) => p.id) } }));
const parents = (...ids: string[]) => ids.map((id) => app.data.rows.projects.get(id)?.proposalLink?.parentId ?? null);
const older = { createdAt: '2026-10-01T12:00:00.000Z' };
await check('4. 99 sueltas y dos enlazadas entre sí: suben las 101, la más antigua queda como original y no hay bucle', async () => {
  await begin([...Array.from({ length: 99 }, (_, i) => fresh(`c-${i}`)), variant('v-a', 'v-b'), variant('v-b', 'v-a', older)]);
  accepted();
  autoSync(true);
  const result = await sync();
  const before = pulls();
  await sleep(3500);
  autoSync(false);
  assert.equal(pulls(), before, 'la sincronización automática no se relanza sola');
  assert.deepEqual(result, { success: true, message: 'Sincronización completada.' });
  assert.equal(onServer().length, 101);
  assert.deepEqual(Object.values(statuses()).filter((status) => status !== 'synced'), []);
  assert.deepEqual(parents('v-a', 'v-b'), ['v-b', null]);
});

await check('4. ciclo en un solo lote, de tres con una variante colgada y enlace a sí misma: suben en la primera', async () => {
  await begin([variant('v-a', 'v-b'), variant('v-b', 'v-c', older), variant('v-c', 'v-a'), variant('hoja', 'v-a'), variant('sola', 'sola', { proposalLink: { parentId: 'sola', color: '#2563b8' } })]);
  assert.deepEqual(await sync(), { success: true, message: 'Sincronización completada.' });
  assert.deepEqual(onServer(), ['hoja', 'sola', 'v-a', 'v-b', 'v-c']);
  assert.deepEqual(parents('v-a', 'v-b', 'v-c', 'hoja', 'sola'), ['v-b', null, 'v-a', 'v-a', null]);
  assert.equal(projectOf('sola')!.proposalLink?.color, '#2563b8');
});

await check('4. un ciclo que ya quedó en conflicto sin diálogo también sale', async () => {
  await begin([variant('cc-a', 'cc-b', { syncStatus: 'conflict' }), variant('cc-b', 'cc-a', { syncStatus: 'conflict' })]);
  assert.equal((await sync()).success, true);
  assert.deepEqual(onServer(), ['cc-a', 'cc-b']);
});

await check('4. si una pasada no sube nada, lo que ella misma devolvió a la cola no relanza la automática', async () => {
  await begin([fresh('n-1'), variant('n-2', 'n-1')], {}, () => { app.data.foreign.projects.has = () => true; });
  autoSync(true);
  const result = await sync();
  const before = pulls();
  await sleep(3500);
  autoSync(false);
  assert.equal(result.success, false);
  assert.deepEqual(Object.values(statuses()), ['pending', 'pending']);
  assert.equal(pulls(), before);
});

// ── 5. Original en la papelera ───────────────────────────────────────────────────────────────────────────────────────
/** El original, ya en el servidor, con la versión y la papelera que le pone otro equipo (tras `begin`: llega en la descarga). */
const remoteOriginal = (id: string, version: number, isDeleted: boolean) =>
  app.data.seed('projects', { ...fresh(id), syncStatus: 'synced', version, baseVersion: version, isDeleted, updatedAt: new Date(Date.now() + 60_000).toISOString() });
const known = (id: string, extra: Partial<ProjectSimulation> = {}) => fresh(id, { baseVersion: 1, syncStatus: 'synced', ...extra });

await check('5. variante nueva con el original en la papelera: no se envía, se explica, no hay bucle y sale al restaurarlo', async () => {
  await begin([known('p-1'), variant('t-1', 'p-1'), variant('t-2', 't-1'), fresh('suelta')]);
  remoteOriginal('p-1', 2, true);
  autoSync(true);
  const result = await sync();
  const before = pulls();
  await sleep(3500);
  autoSync(false);
  assert.equal(pulls(), before, 'la sincronización automática no se relanza sola');
  assert.deepEqual(statuses(), { 'p-1': 'synced', 't-1': 'pending', 't-2': 'pending', suelta: 'synced' });
  assert.equal(result.success, false);
  assert.match(result.message, /^2 propuesta\(s\) sin subir: su propuesta original está en la papelera\. Restáurala/);
  remoteOriginal('p-1', 3, false);
  assert.deepEqual(await sync(), { success: true, message: 'Sincronización completada.' });
  assert.deepEqual(parents('t-1', 't-2'), ['p-1', 't-1']);
});

await check('5. papelera y restauración hechas aquí, sin sincronizar entre medias: la variante espera y sube con él', async () => {
  await begin([known('p-1'), variant('t-3', 'p-1')], {}, () => remoteOriginal('p-1', 1, false));
  state().moveToTrash('p-1');
  await sync();
  assert.deepEqual(statuses(), { 'p-1': 'synced', 't-3': 'pending' });
  state().restoreProject('p-1');
  assert.equal((await sync()).success, true);
  assert.deepEqual(parents('t-3'), ['p-1']);
});

await check('5. variante de una variante ya subida cuyo original está en la papelera: también espera; la ya subida guarda', async () => {
  const link = { proposalLink: { parentId: 'p-1' } };
  await begin([known('p-1'), variant('m-1', 'p-1', { baseVersion: 1 }), variant('t-4', 'm-1')], {}, () => app.data.seed('projects', { ...fresh('m-1', link), client: { ...fresh('m-1').client, name: 'Antes' } }));
  remoteOriginal('p-1', 2, true);
  await sync();
  assert.deepEqual(statuses(), { 'p-1': 'synced', 'm-1': 'synced', 't-4': 'pending' });
  remoteOriginal('p-1', 3, false);
  assert.equal((await sync()).success, true);
  assert.deepEqual(parents('t-4'), ['m-1']);
});

await check('5. la que ya quedó en conflicto por la papelera sale al restaurarlo, también tras gastar su reintento', async () => {
  await begin([known('p-1'), variant('t-5', 'p-1', { syncStatus: 'conflict' })], {}, () => remoteOriginal('p-1', 1, false));
  // Dos veces: otro equipo lo manda a la papelera justo entre la descarga y el envío, y lo restaura antes de la siguiente.
  for (const version of [2, 4]) {
    beforePush(() => remoteOriginal('p-1', version, true));
    await sync();
    assert.equal(statuses()['t-5'], 'conflict');
    remoteOriginal('p-1', version + 1, false);
  }
  assert.equal((await sync()).success, true);
  assert.deepEqual(parents('t-5'), ['p-1']);
  // Y con el original aún en la papelera deja de ser un conflicto: espera.
  await begin([known('p-1'), variant('t-6', 'p-1', { syncStatus: 'conflict' })]);
  remoteOriginal('p-1', 2, true);
  await sync(); await sync();
  assert.deepEqual(statuses(), { 'p-1': 'synced', 't-6': 'pending' });
  remoteOriginal('p-1', 3, false);
  assert.equal((await sync()).success, true);
});

await check('5. original eliminado definitivamente: la variante sube sin el enlace', async () => {
  // m-1, ya subida, conserva su enlace a la eliminada; una variante nueva suya tampoco la admitiría la API.
  const link = { proposalLink: { parentId: 'p-1' } };
  await begin([known('p-1', { isDeleted: true }), known('m-1', link), variant('t-7', 'p-1'), variant('t-8', 't-7'), variant('t-9', 'm-1')], {}, () => { app.data.seed('projects', { ...fresh('m-1', link), syncStatus: 'synced' }); app.data.purge('projects', 'p-1'); });
  assert.deepEqual(await sync(), { success: true, message: 'Sincronización completada.' });
  assert.deepEqual(parents('t-7', 't-8', 't-9', 'm-1'), [null, 't-7', null, 'p-1']);
});

await check('5. eliminado aquí: la variante espera a que el borrado se confirme y entonces sube sin el enlace', async () => {
  await begin([known('p-1', { isDeleted: true, version: 2, baseVersion: 2 }), variant('t-10', 'p-1')], {}, () => remoteOriginal('p-1', 2, true));
  state().hardDeleteProject('p-1');
  const handle = app.data.handle;
  let online = false;
  app.data.handle = (request) => {
    if (!request.path.startsWith('/api/projects/')) return handle(request);
    const id = request.path.slice('/api/projects/'.length);
    if (request.method !== 'DELETE') return { status: 200, body: { success: true, project: app.data.rows.projects.get(id) } };
    if (!online) return { status: 500, body: { error: 'No disponible' } };
    app.data.purge('projects', id);
    return { status: 200, body: { success: true, deletedIds: [id] } };
  };
  assert.equal((await sync()).success, false);
  assert.deepEqual([statuses(), projectOf('t-10')!.proposalLink?.parentId], [{ 't-10': 'pending' }, 'p-1']);
  online = true;
  assert.equal((await sync()).success, true);
  assert.deepEqual([onServer(), parents('t-10')], [['t-10'], [null]]);
});

await check('5. original eliminado allí con cambios sin enviar aquí: la variante nueva espera a que se resuelva', async () => {
  await begin([known('p-1', { syncStatus: 'pending' }), variant('t-11', 'p-1')], {}, () => app.data.purge('projects', 'p-1'));
  await sync();
  assert.deepEqual(statuses(), { 'p-1': 'conflict', 't-11': 'pending' });
});

// ── 6. Carpeta válida con una edición pendiente ──────────────────────────────────────────────────────────────────────
await check('6. copia importada rechazada por su cliente: conserva la carpeta que el servidor tiene, con una edición ajena sin enviar', async () => {
  const client = { id: 'c-1', kind: 'persona', name: 'Uno', taxId: '', phone: '', email: '', address: '', province: '', notes: '', createdAt: STAMP };
  app.install({ projects: [localProject('i-1', { clientId: 'c-1', folderId: 'f-local' })], clients: [client] as never, folders: [{ ...folder('f-local'), name: 'Residencial' }] },
    () => app.data.seed('folders', { ...folder('f-1'), name: 'Residencial' }));
  await gateDone('u-ana');
  await app.importNow();
  assert.equal(projectOf('i-1')!.folderId, 'f-1');
  store.setState({ folderChanges: { 'f-1': { revision: 'r-eva', ownerId: 'u-eva', baseVersion: 1 } } } as never);
  beforePush(() => app.data.purge('clients', 'c-1'));
  await sync();
  assert.equal(projectOf('i-1')!.folderId, 'f-1');
  await sync(); await sync();
  assert.deepEqual([app.data.rows.projects.get('i-1')?.folderId, app.data.rows.projects.get('i-1')?.clientId, statuses()], ['f-1', undefined, { 'i-1': 'synced' }]);
});

store.setState(app.initial, true);
registerPersistFlush(flushSimulationStorePersistence);
if (failed.length) { console.error(`${failed.join('\n')}\n${failed.length} caso(s) fallan.`); process.exit(1); }
console.log('PASS: orden y salida del envío de propuestas.');
process.exit(0);
