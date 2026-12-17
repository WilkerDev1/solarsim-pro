// Suite consolidada «Sync uploads». Cada sección es una suite original (su nombre) con todas sus comprobaciones; el kit
// restaura store, fetch y localStorage entre secciones.
import { isolateStore, section, suite } from './support/testKitB';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { featureScope } from '../../shared/applicationFeatures';
import { assetRef, assetRefHash } from '../../shared/documentAssets';
import { AnnexCard } from '../components/pdf/annexes/AnnexCard';
import { collectAttachmentBuffers } from '../components/pdf/export/proposalAttachmentCollection';
import { BENCHMARK_PROJECT } from '../engine/referenceCase';
import { pendingChanges } from '../features/session/pendingChanges';
import { DocumentAssetService, sha256Hex, assetRefFor } from '../services/documentAssetService';
import { equipmentPreviewCache, previewCacheKey } from '../services/equipmentPreviewCache';
import { PDFAttachmentStorage, PDFAttachmentStorageService } from '../services/pdfAttachmentStorage';
import { ProjectAttachmentSyncService } from '../services/projectAttachmentSyncService';
import { createProposalAttachmentResolver, createRemoteManualAnnexFetcher, cachedLinkList, clearManualAnnexLinkCache, remoteAnnexRecorder } from '../services/proposalAttachmentResolver';
import { unifyEquivalentScopes } from '../store/persistence/equivalentServerScopes';
import { pinWebApiOrigin, sweepForeignAnnexCache } from '../store/persistence/hydrateSimulationStore';
import { registerPersistFlush } from '../store/persistence/persistFlush';
import { createManualAnnexRegistry, manualAnnexKey, manualAnnexRegistry, MANUAL_ANNEX_SYNC_STORAGE_KEY, type ManualAnnexRegistry, createRemoteAnnexCacheIndex, remoteAnnexCacheIndex, REMOTE_ANNEX_CACHE_STORAGE_KEY, isForeignAnnex } from '../store/sync/manualAnnexRegistry';
import { MANUAL_ANNEX_RECHECK_MS, MANUAL_ANNEX_UNSUPPORTED_BACKOFF_MS, MAX_MANUAL_ANNEX_BYTES, reattachedAnnexList, requestManualAnnexSync, resetManualAnnexBackoff, retryManualAnnex, runManualAnnexSync, safeAnnexFileName, type ManualAnnexSyncDeps } from '../store/sync/manualAnnexSync';
import { emptyWorkspace } from '../store/sync/organizationWorkspace';
import { purgeRemoteAnnexCache, settleSessionAnnexPurge } from '../store/sync/remoteAnnexPurge';
import { useSimulationStore as store, flushSimulationStorePersistence, useSimulationStore } from '../store/useSimulationStore';
import type { ProjectFolder, ProjectSimulation, AttachedPDFDocument, UserProfile } from '../types';
import { bytesToDataUrl, dataUrlToBytes } from '../utils/dataUrl';
import { STAMP, createLocalInstall, localProject, projectOf } from './support/localInstall';
import { sleep } from './support/syntheticAccountsApi';

const done = suite('Sync uploads');
isolateStore(useSimulationStore);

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
await section('ProposalUploadOrder', async () => {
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
  if (failed.length) throw new Error(`${failed.join('\n')}\n${failed.length} caso(s) fallan.`);
});

await section('ManualAnnexSync', async () => {
  const SERVER = 'https://api.qa.invalid';
  const ORG = 'org-1';
  const T0 = Date.parse('2026-12-03T12:00:00.000Z');
  const enc = new TextEncoder();
  const pdf = (label: string) => enc.encode(`%PDF-1.7 ${label}`).buffer as ArrayBuffer;
  const text = (bytes: ArrayBuffer | null) => (bytes ? new TextDecoder().decode(bytes) : null);
  const annex = (id: string, extra: Partial<AttachedPDFDocument> = {}): AttachedPDFDocument => ({
    id, fileName: `${id}.pdf`, fileSize: 20, pageCount: 2, title: `Título ${id}`, uploadedAt: '2026-12-01T00:00:00.000Z', enabled: true, addToTableOfContents: false, origin: 'manual', ...extra,
  });
  const catalogAnnex = annex('cat-sheet', { origin: 'catalog', assetId: 'sheet-x', title: 'Ficha técnica' });
  const proposal = (id: string, attachedPdfs: AttachedPDFDocument[], extra: Partial<ProjectSimulation> = {}): ProjectSimulation => {
    const p = structuredClone(BENCHMARK_PROJECT);
    return { ...p, id, organizationId: ORG, syncServerUrl: SERVER, syncStatus: 'synced', version: 3, baseVersion: 3, isDeleted: false, customization: { ...p.customization, attachedPdfs }, ...extra };
  };
  // ─── Servidor sintético (rutas de la migración 013 + /api/document-assets) ─────────────────────────────────────────
  type Fault = 'network' | 'lost_response';
  function createApi() {
    const projects = new Map<string, ProjectSimulation>();
    const assets = new Map<string, string>();
    const links = new Map<string, { attachmentId: string; sha256: string; fileName: string; sizeBytes: number; pageCount: number | null }>();
    const calls: string[] = [];
    const faults: Partial<Record<'post' | 'put' | 'get', Fault>> = {};
    const api = { projects, assets, links, calls, faults, supported: true, beforePut: null as null | ((projectId: string, attachmentId: string) => void) };
    const linkJson = (projectId: string, link: { attachmentId: string; sha256: string; fileName: string; sizeBytes: number; pageCount: number | null }) => ({
      projectId, ...link, ref: assetRef(link.sha256), createdById: 'u', createdAt: '2026-12-03T00:00:00.000Z', inherited: false, sourceProjectId: projectId,
    });
    const manualIds = (project: ProjectSimulation) => (project.customization?.attachedPdfs ?? []).filter((att) => att.origin !== 'catalog').map((att) => att.id);
    const fault = async (kind: 'post' | 'put' | 'get', apply: () => Promise<Response> | Response) => {
      const mode = faults[kind];
      delete faults[kind];
      if (mode === 'network') throw new TypeError('Failed to fetch');
      const response = await apply();
      if (mode === 'lost_response') throw new TypeError('Failed to fetch');
      return response;
    };
    /** Transporte de `/api/projects` de un equipo con su rol. */
    const projectsTransport = (role: UserProfile['role']) => async (path: string, init: RequestInit = {}) => {
      const method = init.method ?? 'GET';
      calls.push(`${role} ${method} ${path}`);
      if (!api.supported) return new Response('404 Not Found', { status: 404 });
      const [, projectId, , attachmentId] = path.split('/').map(decodeURIComponent);
      const project = projects.get(projectId);
      if (method === 'GET') return fault('get', () => {
        if (!project) return Response.json({ error: 'Proyecto no encontrado' }, { status: 404 });
        const own = [...links.entries()].filter(([key]) => key.startsWith(`${projectId}|`)).map(([, link]) => linkJson(projectId, link));
        return Response.json({ success: true, projectId, attachments: own });
      });
      return fault('put', () => {
        if (role === 'LECTOR') return Response.json({ error: 'Permisos insuficientes' }, { status: 403 });
        if (!project) return Response.json({ error: 'Proyecto no encontrado' }, { status: 404 });
        if (project.lock && role !== 'ADMIN') return Response.json({ error: 'Propuesta bloqueada', code: 'proposal_locked' }, { status: 409 });
        const body = JSON.parse(String(init.body));
        assert.equal(body.baseVersion, 0, 'CAS contra ausencia');
        if (!manualIds(project).includes(attachmentId)) return Response.json({ error: 'sin anexo', code: 'attachment_not_in_project' }, { status: 409 });
        api.beforePut?.(projectId, attachmentId);
        const content = assets.get(body.sha256);
        if (!content) return Response.json({ error: 'sin archivo', code: 'unknown_document_asset' }, { status: 400 });
        if (!content.startsWith('data:application/pdf;base64,JVBERi0')) return Response.json({ error: 'no pdf', code: 'unsupported_media_type' }, { status: 415 });
        const key = `${projectId}|${attachmentId}`;
        const current = links.get(key);
        if (!current) {
          const link = { attachmentId, sha256: body.sha256, fileName: body.fileName, sizeBytes: body.sizeBytes, pageCount: body.pageCount };
          links.set(key, link);
          return Response.json({ success: true, status: 'linked', attachment: linkJson(projectId, link) }, { status: 201 });
        }
        if (current.sha256 === body.sha256) return Response.json({ success: true, status: 'unchanged', attachment: linkJson(projectId, current) });
        return Response.json({ error: 'otro archivo', code: 'attachment_conflict', attachment: linkJson(projectId, current) }, { status: 409 });
      });
    };
    /** Transporte de `/api/document-assets`. */
    const assetTransport = (role: UserProfile['role']) => async (path: string, init: RequestInit = {}) => {
      const method = init.method ?? 'GET';
      calls.push(`${role} ${method} assets${path}`);
      if (method === 'POST') return fault('post', async () => {
        if (role === 'LECTOR') return Response.json({ error: 'Permisos insuficientes' }, { status: 403 });
        const { content } = JSON.parse(String(init.body));
        const bytes = dataUrlToBytes(content)!;
        if (bytes.byteLength > MAX_MANUAL_ANNEX_BYTES) return Response.json({ error: 'grande', code: 'asset_too_large' }, { status: 413 });
        if (!content.startsWith('data:application/pdf;base64,JVBERi0')) return Response.json({ error: 'tipo', code: 'unsupported_asset_type' }, { status: 415 });
        const sha256 = await sha256Hex(content);
        assets.set(sha256, content);
        return Response.json({ success: true, sha256 });
      });
      const hash = path.split('/')[1];
      const content = assets.get(hash);
      if (!content) return Response.json({ error: 'no' }, { status: 404 });
      return new Response(dataUrlToBytes(content)!.slice().buffer as ArrayBuffer);
    };
    return Object.assign(api, { projectsTransport, assetTransport });
  }
  /** Un equipo: su IndexedDB (mapa), su registro local y su rol. */
  function createDevice(server: ReturnType<typeof createApi>, role: UserProfile['role'], name: string) {
    const local = new Map<string, ArrayBuffer>();
    const registry = createManualAnnexRegistry(null);
    const links = server.projectsTransport(role);
    const assets = server.assetTransport(role);
    const scope = `${SERVER}|${ORG}|${name}`;
    let now = T0;
    const deps = (projects: ProjectSimulation[], extra: Partial<ManualAnnexSyncDeps> = {}): ManualAnnexSyncDeps => ({
      serverUrl: SERVER, organizationId: ORG, canWrite: role !== 'LECTOR', subject: { role }, projects, registry, now: () => now,
      attachmentBytes: async (id) => local.get(id) ?? null,
      listLinks: (projectId) => ProjectAttachmentSyncService.list(links, projectId),
      putLink: (projectId, attachmentId, input) => ProjectAttachmentSyncService.put(links, projectId, attachmentId, input),
      upload: (dataUrl) => DocumentAssetService.ensureUploaded(assets, scope, dataUrl),
      forgetUploaded: (sha256) => DocumentAssetService.forgetUploaded(scope, [sha256]),
      ...extra,
    });
    const resolver = (projectId: string, catalog: (assetId: string) => Blob | null = () => null) => createProposalAttachmentResolver({
      projectId,
      storage: { getAttachment: async (id) => local.get(id) ?? null, saveAttachment: async (id, _p, _n, buffer) => { local.set(id, buffer); } },
      cachedAsset: async () => null,
      fetchAsset: async (assetId) => catalog(assetId),
      remoteManual: createRemoteManualAnnexFetcher({
        projectId,
        list: (id) => ProjectAttachmentSyncService.list(links, id),
        fileBytes: (ref) => DocumentAssetService.fileBytes(assets, ref),
        onLinked: (link) => registry.set(manualAnnexKey(SERVER, ORG, projectId, link.attachmentId), { status: 'synced', sha256: link.sha256, updatedAt: new Date(now).toISOString() }),
      }),
    });
    const state = (projectId: string, attachmentId: string) => registry.get(manualAnnexKey(SERVER, ORG, projectId, attachmentId))?.status;
    return { local, registry, deps, resolver, state, advance: (ms: number) => { now += ms; }, run: (projects: ProjectSimulation[], extra?: Partial<ManualAnnexSyncDeps>) => runManualAnnexSync(deps(projects, extra)) };
  }
  const writes = (server: ReturnType<typeof createApi>) => server.calls.filter((call) => / (POST|PUT) /.test(call));
  // 1. Ida y vuelta entre dos equipos: 2 PDF manuales + 1 ficha de catálogo, en el orden de `attachedPdfs`.
  {
    const server = createApi();
    const order = [annex('att-plano'), catalogAnnex, annex('att-cert', { fileName: 'Certificado\u0007.pdf' })];
    const project = proposal('p-1', order);
    server.projects.set(project.id, project);
    const a = createDevice(server, 'EDITOR', 'A');
    a.local.set('att-plano', pdf('plano'));
    a.local.set('att-cert', pdf('certificado'));
    const report = await a.run([project]);
    assert.deepEqual({ processed: report.processed, synced: report.synced }, { processed: 2, synced: 2 });
    assert.equal(a.state('p-1', 'att-plano'), 'synced');
    assert.equal(a.state('p-1', 'att-cert'), 'synced');
    assert.equal(a.state('p-1', 'cat-sheet'), undefined, 'Las fichas de catálogo nunca pasan por los vínculos manuales');
    assert.equal(server.links.size, 2);
    assert.equal(server.links.get('p-1|att-cert')!.fileName, 'Certificado.pdf', 'Nombre saneado para la API');
    assert.equal(server.links.get('p-1|att-plano')!.pageCount, 2);
    assert.equal(text(a.local.get('att-plano')!), '%PDF-1.7 plano', 'Los bytes locales siguen intactos');
    const callsBefore = server.calls.length;
    assert.deepEqual(await a.run([project]), { processed: 0, synced: 0, more: false, unsupported: false }, 'Un proyecto con todo confirmado no se consulta');
    assert.equal(server.calls.length, callsBefore);
    const b = createDevice(server, 'EDITOR', 'B');
    const resolve = b.resolver('p-1', (assetId) => (assetId === 'sheet-x' ? new Blob([pdf('ficha')]) : null));
    const { ready, missing } = await collectAttachmentBuffers(order, resolve);
    assert.deepEqual(missing, []);
    assert.deepEqual(ready.map((item) => text(item.buffer)), ['%PDF-1.7 plano', '%PDF-1.7 ficha', '%PDF-1.7 certificado'], 'Equipo B fusiona en el orden exacto');
    assert.equal(text(b.local.get('att-plano')!), '%PDF-1.7 plano', 'Equipo B guarda la copia para la próxima vez');
    assert.equal(b.state('p-1', 'att-cert'), 'synced', 'La descarga confirma el estado en Equipo B');
    const downloads = server.calls.length;
    await collectAttachmentBuffers(order.filter((att) => att.origin !== 'catalog'), resolve);
    assert.equal(server.calls.length, downloads, 'La segunda exportación es local');
  }
  // 2. Propuesta histórica con un PDF > 8 MiB: solo en este equipo, nunca se sube ni se borra.
  {
    const server = createApi();
    const project = proposal('p-big', [annex('att-big')]);
    server.projects.set(project.id, project);
    const a = createDevice(server, 'EDITOR', 'A2');
    const big = new Uint8Array(MAX_MANUAL_ANNEX_BYTES + 1);
    big.set(enc.encode('%PDF-1.4'));
    a.local.set('att-big', big.buffer);
    await a.run([project]);
    assert.equal(a.state('p-big', 'att-big'), 'too_large');
    assert.equal(a.registry.get(manualAnnexKey(SERVER, ORG, 'p-big', 'att-big'))!.message, 'Solo en este equipo: supera 8 MB');
    assert.deepEqual(writes(server), [], 'Nunca se intenta subir');
    assert.equal(a.local.get('att-big')!.byteLength, MAX_MANUAL_ANNEX_BYTES + 1, 'Los bytes locales siguen intactos');
    assert.equal((await a.resolver('p-big')(annex('att-big')))!.byteLength, MAX_MANUAL_ANNEX_BYTES + 1, 'Equipo A sigue exportándolo');
    const calls = server.calls.length;
    await a.run([project]);
    assert.equal(server.calls.length, calls, 'Un anexo demasiado grande no se reintenta solo');
  }
  // 3. Archivo que no es PDF aunque se llame .pdf: rechazado, bytes intactos.
  {
    const server = createApi();
    const project = proposal('p-html', [annex('att-html', { fileName: 'falso.pdf' })]);
    server.projects.set(project.id, project);
    const a = createDevice(server, 'EDITOR', 'A3');
    a.local.set('att-html', enc.encode('<html>no</html>').buffer as ArrayBuffer);
    await a.run([project]);
    assert.equal(a.state('p-html', 'att-html'), 'rejected');
    assert.equal(a.registry.get(manualAnnexKey(SERVER, ORG, 'p-html', 'att-html'))!.message, 'No es un PDF válido: reemplázalo');
    assert.deepEqual(writes(server), []);
    assert.equal(text(a.local.get('att-html')!), '<html>no</html>');
  }
  // 4. Bytes ausentes en este equipo y en el servidor: «Volver a adjuntar» conserva id, orden y título, y sincroniza.
  {
    const server = createApi();
    const list = [annex('att-a'), annex('att-lost', { title: 'Plano eléctrico', enabled: false }), annex('att-c')];
    let project = proposal('p-lost', list);
    server.projects.set(project.id, project);
    const a = createDevice(server, 'EDITOR', 'A4');
    a.local.set('att-a', pdf('a'));
    a.local.set('att-c', pdf('c'));
    await a.run([project]);
    assert.equal(a.state('p-lost', 'att-lost'), 'missing_local');
    assert.equal(a.registry.get(manualAnnexKey(SERVER, ORG, 'p-lost', 'att-lost'))!.message, 'No recuperable automáticamente: vuelve a adjuntar el PDF');
    assert.equal(server.links.has('p-lost|att-lost'), false);
    const reattached = reattachedAnnexList(project.customization!.attachedPdfs!, 'att-lost', { fileName: 'plano-v2.pdf', fileSize: 30, pageCount: 3 });
    assert.deepEqual(reattached.map((att) => att.id), ['att-a', 'att-lost', 'att-c'], 'Mismo orden');
    assert.deepEqual({ id: reattached[1].id, title: reattached[1].title, enabled: reattached[1].enabled, fileName: reattached[1].fileName, pageCount: reattached[1].pageCount },
      { id: 'att-lost', title: 'Plano eléctrico', enabled: false, fileName: 'plano-v2.pdf', pageCount: 3 });
    assert.equal(reattached[0], list[0], 'Los demás anexos no cambian');
    a.local.set('att-lost', pdf('plano v2'));
    project = proposal('p-lost', reattached, { version: 4 });
    server.projects.set(project.id, project);
    a.registry.set(manualAnnexKey(SERVER, ORG, 'p-lost', 'att-lost'), { status: 'pending', updatedAt: new Date(T0).toISOString() });
    await a.run([project]);
    assert.equal(a.state('p-lost', 'att-lost'), 'synced');
    assert.equal(server.links.get('p-lost|att-lost')!.fileName, 'plano-v2.pdf');
  }
  // 5. Cortes en cada punto: el reintento es idempotente, no duplica vínculos ni borra bytes locales.
  for (const cut of ['before_upload', 'after_upload', 'lost_put_response', 'before_confirm'] as const) {
    const server = createApi();
    const project = proposal(`p-cut-${cut}`, [annex('att-cut')]);
    server.projects.set(project.id, project);
    const a = createDevice(server, 'EDITOR', `A5-${cut}`);
    a.local.set('att-cut', pdf(cut));
    let current = true;
    if (cut === 'before_upload') server.faults.post = 'network';
    if (cut === 'after_upload') server.faults.put = 'network';
    if (cut === 'lost_put_response') server.faults.put = 'lost_response';
    if (cut === 'before_confirm') server.beforePut = () => { current = false; };
    await a.run([project], { isCurrent: () => current });
    const first = a.state(project.id, 'att-cut');
    assert.ok(first === 'pending' || first === 'uploading', `${cut}: queda por reintentar (${first})`);
    assert.equal(server.assets.size, cut === 'before_upload' ? 0 : 1, `${cut}: bytes en el servidor`);
    current = true;
    server.beforePut = null;
    await a.run([project]);
    assert.equal(a.state(project.id, 'att-cut'), 'synced', `${cut}: el reintento confirma`);
    assert.equal(server.links.size, 1, `${cut}: un solo vínculo`);
    assert.equal(server.assets.size, 1, `${cut}: un solo archivo`);
    assert.equal(text(a.local.get('att-cut')!), `%PDF-1.7 ${cut}`, `${cut}: bytes locales intactos`);
  }
  // 6. Aislamiento: borradores locales, otra organización, papelera y cambios sin confirmar nunca se suben.
  {
    const server = createApi();
    const a = createDevice(server, 'EDITOR', 'A6');
    const projects = [
      proposal('p-local', [annex('att-l1')], { syncStatus: 'local_only', version: undefined, organizationId: undefined, syncServerUrl: undefined }),
      proposal('p-other', [annex('att-o1')], { organizationId: 'org-2' }),
      proposal('p-other-server', [annex('att-s1')], { syncServerUrl: 'https://otro.invalid' }),
      proposal('p-trash', [annex('att-t1')], { isDeleted: true }),
      proposal('p-pending', [annex('att-p1')], { syncStatus: 'pending' }),
      proposal('p-unversioned', [annex('att-u1')], { version: undefined }),
    ];
    for (const project of projects) { server.projects.set(project.id, project); a.local.set(project.customization!.attachedPdfs![0].id, pdf(project.id)); }
    const report = await a.run(projects);
    assert.equal(report.processed, 0);
    assert.deepEqual(server.calls, [], 'Ninguna consulta ni subida');
  }
  // 7. Conflicto 409: otro equipo vinculó un archivo distinto.
  {
    const server = createApi();
    const project = proposal('p-409', [annex('att-x'), annex('att-race')]);
    server.projects.set(project.id, project);
    const other = await sha256Hex(bytesToDataUrl(pdf('del otro equipo'), 'application/pdf'));
    server.assets.set(other, bytesToDataUrl(pdf('del otro equipo'), 'application/pdf'));
    server.links.set('p-409|att-x', { attachmentId: 'att-x', sha256: other, fileName: 'x.pdf', sizeBytes: 10, pageCount: 1 });
    // Carrera: el otro equipo vincula «att-race» entre la consulta y el PUT de este equipo.
    server.beforePut = (projectId, attachmentId) => { if (attachmentId === 'att-race') server.links.set(`${projectId}|${attachmentId}`, { attachmentId, sha256: other, fileName: 'r.pdf', sizeBytes: 10, pageCount: 1 }); };
    const a = createDevice(server, 'EDITOR', 'A7');
    a.local.set('att-x', pdf('mío'));
    a.local.set('att-race', pdf('mío también'));
    await a.run([project]);
    assert.equal(a.state('p-409', 'att-x'), 'conflict', 'Vínculo distinto ya en el servidor');
    assert.equal(a.state('p-409', 'att-race'), 'conflict', '409 attachment_conflict del PUT');
    assert.equal(a.registry.get(manualAnnexKey(SERVER, ORG, 'p-409', 'att-race'))!.sha256, other);
    assert.equal(server.links.get('p-409|att-x')!.sha256, other, 'El primer vínculo es inmutable');
    assert.equal(text(a.local.get('att-x')!), '%PDF-1.7 mío');
  }
  // 8. Roles: LECTOR nunca escribe; ve «reader» o «synced» y descarga bajo demanda.
  {
    const server = createApi();
    const project = proposal('p-role', [annex('att-r')]);
    server.projects.set(project.id, project);
    const reader = createDevice(server, 'LECTOR', 'R');
    reader.local.set('att-r', pdf('copia del lector'));
    await reader.run([project]);
    assert.equal(reader.state('p-role', 'att-r'), 'reader');
    assert.equal(reader.registry.get(manualAnnexKey(SERVER, ORG, 'p-role', 'att-r'))!.message, 'Solo un editor puede subirlo');
    assert.deepEqual(writes(server), [], 'El lector no sube ni vincula');
    const editor = createDevice(server, 'ADMIN', 'E');
    editor.local.set('att-r', pdf('original'));
    await editor.run([project]);
    assert.equal(editor.state('p-role', 'att-r'), 'synced');
    const calls = server.calls.length;
    await reader.run([project]);
    assert.equal(server.calls.length, calls, '«reader» no se vuelve a consultar en cada pasada');
    reader.advance(MANUAL_ANNEX_RECHECK_MS);
    await reader.run([project]);
    assert.equal(reader.state('p-role', 'att-r'), 'synced', 'Pasado el intervalo, el lector lo ve sincronizado');
    const fresh = createDevice(server, 'LECTOR', 'R2');
    assert.equal(text(await fresh.resolver('p-role')(annex('att-r'))), '%PDF-1.7 original', 'Descarga bajo demanda para LECTOR');
    assert.equal(server.calls.filter((call) => call.startsWith('LECTOR') && / (POST|PUT) /.test(call)).length, 0);
  }
  // 8b. Propuesta bloqueada (ADR 0016): un no ADMIN no sube ni vincula su PDF y no la vuelve a consultar en cada pasada;
  // si el servidor ya lo tiene, queda «synced». Al desbloquearse (versión nueva) se sube enseguida.
  {
    const lock = { lockedAt: '2026-12-03T00:00:00.000Z', lockedById: 'admin', lockedByName: 'Admin' };
    const server = createApi();
    const project = proposal('p-lock', [annex('att-l')], { lock });
    server.projects.set(project.id, project);
    const editor = createDevice(server, 'EDITOR', 'L1');
    editor.local.set('att-l', pdf('bloqueada'));
    await editor.run([project]);
    assert.equal(editor.state('p-lock', 'att-l'), 'locked');
    assert.match(editor.registry.get(manualAnnexKey(SERVER, ORG, 'p-lock', 'att-l'))!.message ?? '', /bloqueada/);
    assert.deepEqual(writes(server), [], 'El editor no sube ni vincula en una bloqueada');
    const calls = server.calls.length;
    await editor.run([project]);
    assert.equal(server.calls.length, calls, '«locked» no se vuelve a consultar en cada pasada');
    const admin = createDevice(server, 'ADMIN', 'L2');
    admin.local.set('att-l', pdf('bloqueada'));
    await admin.run([project]);
    assert.equal(admin.state('p-lock', 'att-l'), 'synced', 'El ADMIN sí vincula');
    editor.advance(MANUAL_ANNEX_RECHECK_MS);
    await editor.run([project]);
    assert.equal(editor.state('p-lock', 'att-l'), 'synced', 'Con el vínculo en el servidor queda sincronizado');
    // Otro anexo, ya desbloqueada (versión nueva del pull): sale enseguida.
    const second = proposal('p-lock2', [annex('att-l2')], { lock });
    server.projects.set(second.id, second);
    editor.local.set('att-l2', pdf('segundo'));
    await editor.run([second]);
    assert.equal(editor.state('p-lock2', 'att-l2'), 'locked');
    const opened = { ...second, lock: undefined, version: 4, baseVersion: 4 };
    server.projects.set(second.id, opened);
    await editor.run([opened]);
    assert.equal(editor.state('p-lock2', 'att-l2'), 'synced', 'Desbloqueada, se sube sin esperar el intervalo');
  }
  // 8c. Carrera: la copia local aún no sabe del bloqueo y el servidor responde 409 proposal_locked: rechazo sin bucle.
  {
    const lock = { lockedAt: '2026-12-03T00:00:00.000Z', lockedById: 'admin', lockedByName: 'Admin' };
    const server = createApi();
    const project = proposal('p-race', [annex('att-race')]);
    server.projects.set(project.id, { ...project, lock });
    const editor = createDevice(server, 'EDITOR', 'L3');
    editor.local.set('att-race', pdf('carrera'));
    await editor.run([project]);
    assert.equal(editor.state('p-race', 'att-race'), 'locked', '409 proposal_locked marca el anexo como bloqueado');
    assert.equal(server.links.size, 0);
    const puts = () => server.calls.filter((call) => / PUT /.test(call)).length;
    const before = puts();
    await editor.run([project]);
    await editor.run([project]);
    assert.equal(puts(), before, 'No reintenta el vínculo en bucle');
    assert.equal(text(editor.local.get('att-race')!), '%PDF-1.7 carrera', 'Los bytes locales siguen intactos');
  }
  // 9. API anterior (404 en la ruta nueva) o rollback: queda pendiente, sin errores ni pérdida local, con espera.
  {
    resetManualAnnexBackoff();
    const server = createApi();
    server.supported = false;
    const project = proposal('p-old', [annex('att-old')]);
    server.projects.set(project.id, project);
    const a = createDevice(server, 'EDITOR', 'A9');
    a.local.set('att-old', pdf('antiguo'));
    const report = await a.run([project]);
    assert.equal(report.unsupported, true);
    assert.equal(a.state('p-old', 'att-old'), 'pending');
    assert.deepEqual(writes(server), [], 'Sin ruta de vínculos no se suben bytes');
    const calls = server.calls.length;
    await a.run([project]);
    assert.equal(server.calls.length, calls, 'Sin repetir consultas durante la espera');
    assert.equal(text(a.local.get('att-old')!), '%PDF-1.7 antiguo');
    server.supported = true;
    a.advance(MANUAL_ANNEX_UNSUPPORTED_BACKOFF_MS + 1);
    await a.run([project]);
    assert.equal(a.state('p-old', 'att-old'), 'synced', 'Con la API actualizada se sube sola');
    resetManualAnnexBackoff();
    // Equipo B con la API antigua: la descarga devuelve null (la exportación pregunta), nunca lanza.
    server.supported = false;
    assert.equal(await createDevice(server, 'EDITOR', 'B9').resolver('p-old')(annex('att-old')), null);
  }
  // 10. IndexedDB sigue en la versión 1 (un instalador anterior la abre sin VersionError).
  {
    const source = readFileSync('src/services/pdfAttachmentStorage.ts', 'utf8');
    assert.match(source, /const DB_VERSION = 1;/);
    assert.match(source, /const DB_NAME = 'solarsim_pdf_attachments';/);
  }
  // 11. El enlace público (Worker) no lleva anexos privados.
  {
    const source = readFileSync('src/services/shareProposalService.ts', 'utf8');
    assert.doesNotMatch(source, /attachedPdfs/, 'La publicación no incluye attachedPdfs');
    assert.doesNotMatch(source, /\.\.\.project\.customization\b/, 'La personalización se publica por lista blanca, nunca entera');
    assert.doesNotMatch(source, /projects\/[^'"`]*attachments/, 'La publicación no consulta vínculos de anexos');
  }
  // Servicio: clasificación de respuestas de la API.
  {
    const respond = (response: Response | Error) => async () => { if (response instanceof Error) throw response; return response; };
    assert.deepEqual(await ProjectAttachmentSyncService.list(respond(new Response('404 Not Found', { status: 404 })), 'p'), { status: 'unsupported' });
    assert.deepEqual(await ProjectAttachmentSyncService.list(respond(Response.json({ error: 'Proyecto no encontrado' }, { status: 404 })), 'p'), { status: 'not_found' });
    assert.equal((await ProjectAttachmentSyncService.list(respond(new Response('', { status: 503 })), 'p')).status, 'retry');
    assert.equal((await ProjectAttachmentSyncService.list(respond(new TypeError('offline')), 'p')).status, 'retry');
    const input = { sha256: 'a'.repeat(64), fileName: 'x.pdf', sizeBytes: 1, pageCount: null };
    for (const [status, body, expected] of [
      [401, { error: 'No autorizado' }, 'retry'], [403, { error: 'Permisos insuficientes' }, 'forbidden'], [403, { error: 'La sesión o los permisos cambiaron' }, 'retry'],
      [408, {}, 'retry'], [429, {}, 'retry'], [500, {}, 'retry'], [415, { code: 'unsupported_media_type' }, 'rejected'], [400, { code: 'unknown_document_asset' }, 'unknown_asset'],
      [409, { code: 'project_deleted' }, 'not_ready'], [409, { code: 'attachment_not_in_project' }, 'not_ready'], [409, { code: 'attachment_conflict' }, 'conflict'],
    ] as const) assert.equal((await ProjectAttachmentSyncService.put(respond(Response.json(body, { status })), 'p', 'a', input)).status, expected, `PUT ${status} ${JSON.stringify(body)}`);
    assert.equal((await ProjectAttachmentSyncService.put(respond(new Response('404 Not Found', { status: 404 })), 'p', 'a', input)).status, 'unsupported');
    assert.equal(safeAnnexFileName('\u0000\u0007'), 'anexo.pdf');
    assert.equal(safeAnnexFileName('a'.repeat(254) + '😀').length, 254, 'Nunca medio par sustituto');
  }
  // Registro: persistencia en su clave propia, suscripción y tolerancia a datos dañados.
  {
    const store = new Map<string, string>();
    const storage = { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => { store.set(key, value); } };
    const registry: ManualAnnexRegistry = createManualAnnexRegistry(storage);
    let notified = 0;
    const unsubscribe = registry.subscribe(() => { notified++; });
    const key = manualAnnexKey(`${SERVER}//`, ORG, 'p', 'a');
    assert.equal(key, `${SERVER}|${ORG}|p|a`);
    registry.set(key, { status: 'synced', sha256: 'f'.repeat(64), updatedAt: new Date(T0).toISOString() });
    registry.set(key, { status: 'synced', sha256: 'f'.repeat(64), updatedAt: new Date(T0 + 1).toISOString() });
    assert.equal(notified, 1, 'Sin cambios no hay notificación');
    unsubscribe();
    assert.deepEqual([...store.keys()], [MANUAL_ANNEX_SYNC_STORAGE_KEY]);
    assert.equal(createManualAnnexRegistry(storage).get(key)?.status, 'synced', 'Sobrevive al reinicio');
    store.set(MANUAL_ANNEX_SYNC_STORAGE_KEY, '{dañado');
    assert.equal(createManualAnnexRegistry(storage).get(key), undefined);
  }
  // Caché de vínculos por sesión y proyecto: un fallo no se guarda.
  {
    clearManualAnnexLinkCache();
    let loads = 0;
    const load = async () => { loads++; return loads === 1 ? { status: 'retry' as const, message: 'x' } : { status: 'ok' as const, links: [] }; };
    await cachedLinkList('k', load, T0);
    await cachedLinkList('k', load, T0);
    await cachedLinkList('k', load, T0 + 1);
    assert.equal(loads, 2, 'El fallo se vuelve a pedir; el éxito se reutiliza');
    await cachedLinkList('k', load, T0 + 120_000);
    assert.equal(loads, 3, 'Caduca al minuto');
  }
  // Pegamento de la app: `requestManualAnnexSync` y «Reintentar» con los servicios reales y transportes sintéticos.
  {
    resetManualAnnexBackoff();
    const server = createApi();
    ProjectAttachmentSyncService.setTransportFactory(() => server.projectsTransport('EDITOR'));
    DocumentAssetService.setTransportFactory(() => server.assetTransport('EDITOR'));
    const project = proposal('p-app', [annex('att-app1'), annex('att-app2')]);
    server.projects.set(project.id, project);
    const user = { id: 'u-1', organizationId: ORG, role: 'EDITOR' } as UserProfile;
    const host = { sessionGeneration: 1, syncSettings: { serverUrl: SERVER, authToken: 'token', currentUser: user }, projects: [project] };
    server.faults.put = 'network';
    // Sin IndexedDB en Node, el almacén usa su caché en memoria (y avisa): mismo camino de lectura que la app.
    const warn = console.warn;
    console.warn = () => undefined;
    try {
      await PDFAttachmentStorage.saveAttachment('att-app1', 'p-app', 'a.pdf', pdf('app 1'));
      await PDFAttachmentStorage.saveAttachment('att-app2', 'p-app', 'b.pdf', pdf('app 2'));
      await requestManualAnnexSync(() => host);
      assert.equal(manualAnnexRegistry.get(manualAnnexKey(SERVER, ORG, 'p-app', 'att-app1'))?.status, 'pending', 'Un fallo de red deja el anexo pendiente');
      await retryManualAnnex(() => host, 'p-app', 'att-app1');
      assert.equal(manualAnnexRegistry.get(manualAnnexKey(SERVER, ORG, 'p-app', 'att-app1'))?.status, 'synced');
      assert.equal(manualAnnexRegistry.get(manualAnnexKey(SERVER, ORG, 'p-app', 'att-app2'))?.status, 'synced');
      assert.ok(localStorage.getItem(MANUAL_ANNEX_SYNC_STORAGE_KEY)?.includes('att-app1'), 'Persistido en su clave propia');
      assert.equal(await PDFAttachmentStorage.hasAttachment('att-app1'), true, 'Bytes locales conservados');
    } finally {
      console.warn = warn;
      ProjectAttachmentSyncService.setTransportFactory(null);
      DocumentAssetService.setTransportFactory(null);
    }
  }
  // 11b. Cambiar de organización mientras se calcula el hash del PDF: los bytes no salen con la sesión nueva.
  {
    resetManualAnnexBackoff();
    const server = createApi();
    const project = proposal('p-cambio', [annex('att-cambio')]);
    server.projects.set(project.id, project);
    const user = { id: 'u-1', organizationId: ORG, role: 'EDITOR' } as UserProfile;
    const host = { sessionGeneration: 1, syncSettings: { serverUrl: SERVER, authToken: 'token', currentUser: user }, projects: [project] };
    const sentWith: string[] = [];
    ProjectAttachmentSyncService.setTransportFactory(() => server.projectsTransport('EDITOR'));
    DocumentAssetService.setTransportFactory((_url, token) => async (path, init) => { sentWith.push(token()); return server.assetTransport('EDITOR')(path, init); });
    const warn = console.warn;
    console.warn = () => undefined;
    const subtle = crypto.subtle, digest = subtle.digest.bind(subtle);
    let hashes = 0;
    // El primer hash es el de la pasada; el segundo, el de la subida, ya comprobada la sesión.
    Object.defineProperty(subtle, 'digest', { configurable: true, value: async (algorithm: AlgorithmIdentifier, data: BufferSource) => {
      if (++hashes === 2) host.syncSettings = { serverUrl: SERVER, authToken: 'token-otra', currentUser: { ...user, organizationId: 'otra-org' } as UserProfile };
      return digest(algorithm, data);
    } });
    try {
      await PDFAttachmentStorage.saveAttachment('att-cambio', 'p-cambio', 'a.pdf', pdf('cambio'));
      await requestManualAnnexSync(() => host);
      assert.ok(hashes >= 2);
      assert.deepEqual(sentWith, []);
    } finally {
      delete (subtle as { digest?: unknown }).digest;
      console.warn = warn;
      ProjectAttachmentSyncService.setTransportFactory(null);
      DocumentAssetService.setTransportFactory(null);
    }
  }
  // 11c. Sesión nueva de la MISMA cuenta (cerrar y volver a entrar) mientras se calcula el hash o se suben los bytes: la
  //      pasada anterior no envía nada con el token nuevo. Renovar el token dentro de la misma sesión no la detiene.
  for (const [moment, expected] of [['hash', []], ['subida', ['token']], ['renovación', ['token-2', 'vínculo token-2']]] as const) {
    resetManualAnnexBackoff();
    const server = createApi();
    const id = `att-sesion-${moment}`, projectId = `p-sesion-${moment}`;
    const project = proposal(projectId, [annex(id)]);
    server.projects.set(project.id, project);
    const user = { id: 'u-1', organizationId: ORG, role: 'EDITOR' } as UserProfile;
    const host = { sessionGeneration: 1, syncSettings: { serverUrl: SERVER, authToken: 'token', currentUser: user }, projects: [project] };
    const signInAgain = () => { host.sessionGeneration = 2; host.syncSettings = { ...host.syncSettings, authToken: 'token-2', currentUser: { ...user } }; host.projects = []; };
    const sentWith: string[] = [];
    ProjectAttachmentSyncService.setTransportFactory((_url, token) => async (path, init = {}) => {
      const value = token();
      if (init.method === 'PUT') sentWith.push(`vínculo ${value}`);
      return server.projectsTransport('EDITOR')(path, init);
    });
    DocumentAssetService.setTransportFactory((_url, token) => async (path, init) => {
      sentWith.push(token());
      const response = await server.assetTransport('EDITOR')(path, init);
      if (moment === 'subida') signInAgain();
      return response;
    });
    const warn = console.warn;
    console.warn = () => undefined;
    const subtle = crypto.subtle, digest = subtle.digest.bind(subtle);
    let hashes = 0;
    Object.defineProperty(subtle, 'digest', { configurable: true, value: async (algorithm: AlgorithmIdentifier, data: BufferSource) => {
      if (++hashes === 2) {
        if (moment === 'hash') signInAgain();
        if (moment === 'renovación') host.syncSettings = { ...host.syncSettings, authToken: 'token-2' };
      }
      return digest(algorithm, data);
    } });
    try {
      await PDFAttachmentStorage.saveAttachment(id, projectId, 'a.pdf', pdf(`sesión ${moment}`));
      await requestManualAnnexSync(() => host);
      assert.deepEqual(sentWith, expected, moment);
      assert.equal(manualAnnexRegistry.get(manualAnnexKey(SERVER, ORG, projectId, id))?.status, moment === 'renovación' ? 'synced' : 'uploading', moment);
    } finally {
      delete (subtle as { digest?: unknown }).digest;
      console.warn = warn;
      ProjectAttachmentSyncService.setTransportFactory(null);
      DocumentAssetService.setTransportFactory(null);
    }
  }
  // 12. Caché de anexos de la cuenta: cerrar sesión o cambiar de cuenta, organización o servidor purga los bytes que este
  //     equipo descargó (ficha del catálogo y anexo manual de otro equipo), los vínculos en memoria y las vistas previas del
  //     espacio anterior; los anexos que el usuario adjuntó en este equipo (propuesta local sin sincronizar) se conservan.
  {
    const warn = console.warn;
    console.warn = () => undefined;
    const store = useSimulationStore;
    const user = (id: string, organizationId = ORG) => ({ id, organizationId, role: 'EDITOR', name: id, email: `${id}@example.test` }) as UserProfile;
    const signIn = async (who: UserProfile) => {
      store.getState().setSyncSettings({ serverUrl: SERVER, authToken: `token-${who.id}`, currentUser: who, autoSyncEnabled: false });
      await settleSessionAnnexPurge();
    };
    /** Descarga de la cuenta con el pegamento real de la app: guarda en PDFAttachmentStorage y registra en el índice. */
    const download = (projectId: string, attachment: AttachedPDFDocument, label: string) => createProposalAttachmentResolver({
      projectId,
      storage: PDFAttachmentStorage,
      cachedAsset: async () => null,
      fetchAsset: async () => new Blob([pdf(`${label} catálogo`)]),
      remoteManual: async () => pdf(`${label} manual`),
      onRemoteSaved: remoteAnnexRecorder(projectId),
    })(attachment);
    const stored = (id: string) => PDFAttachmentStorage.hasAttachment(id);
    let linkLoads = 0;
    const loadLinks = async () => { linkLoads++; return { status: 'ok' as const, links: [] }; };
    try {
      // (a) Cerrar sesión borra los bytes remotos cacheados, vacía `linkCache` y las vistas previas del espacio anterior.
      clearManualAnnexLinkCache();
      await signIn(user('u-a'));
      await PDFAttachmentStorage.saveAttachment('own-local', 'p-local', 'plano-propio.pdf', pdf('propio'));
      assert.equal(text(await download('p-org', catalogAnnex, 'A')), '%PDF-1.7 A catálogo');
      assert.equal(text(await download('p-org', annex('att-remote'), 'A')), '%PDF-1.7 A manual');
      assert.deepEqual(remoteAnnexCacheIndex.ids().sort(), ['att-remote', 'cat-sheet'], 'Solo lo descargado de la cuenta entra en el índice');
      assert.equal(remoteAnnexCacheIndex.get('cat-sheet')?.session, `${SERVER}|${ORG}|u-a`);
      assert.ok(localStorage.getItem(REMOTE_ANNEX_CACHE_STORAGE_KEY)?.includes('att-remote'), 'Índice persistido en su clave propia');
      await cachedLinkList('links-a', loadLinks);
      await cachedLinkList('links-a', loadLinks);
      assert.equal(linkLoads, 1);
      const scopeA = store.getState().workspaceScope;
      const previewKey = previewCacheKey(scopeA, 'sheet-x', 'source');
      await equipmentPreviewCache.put(previewKey, new Blob([pdf('vista previa')]));
      await equipmentPreviewCache.put(previewCacheKey('local', 'logo', 'source'), new Blob(['local']));
      store.getState().logoutUser();
      await cachedLinkList('links-a', loadLinks);
      assert.equal(linkLoads, 2, 'linkCache vacío en el acto al cerrar sesión');
      await settleSessionAnnexPurge();
      assert.equal(await stored('cat-sheet'), false, 'Ficha del catálogo descargada: purgada');
      assert.equal(await stored('att-remote'), false, 'Anexo manual de otro equipo: purgado');
      assert.equal(text(await PDFAttachmentStorage.getAttachment('own-local')), '%PDF-1.7 propio', '(c) El anexo propio de la propuesta local se conserva');
      assert.deepEqual(remoteAnnexCacheIndex.ids(), []);
      assert.equal(localStorage.getItem(REMOTE_ANNEX_CACHE_STORAGE_KEY), '{}');
      assert.equal(equipmentPreviewCache.peek(previewKey), null, 'Vistas previas del espacio anterior: purgadas');
      assert.ok(equipmentPreviewCache.peek(previewCacheKey('local', 'logo', 'source')), 'Las del espacio local no son de la cuenta');
      // (b) Cambiar de organización (o de cuenta o de servidor) purga lo de la sesión anterior y conserva lo de la nueva.
      await signIn(user('u-a'));
      await download('p-org', annex('att-org1'), 'org1');
      // «Volver a adjuntar» a mano: los bytes pasan a ser del usuario y salen del índice.
      await download('p-org', annex('att-reattached'), 'org1');
      await PDFAttachmentStorage.saveAttachment('att-reattached', 'p-org', 'reemplazo.pdf', pdf('reemplazo propio'));
      assert.deepEqual(remoteAnnexCacheIndex.ids(), ['att-org1']);
      store.getState().setSyncSettings({ authToken: 'token-renovado' });
      await settleSessionAnnexPurge();
      assert.equal(await stored('att-org1'), true, 'Renovar el token de la misma cuenta no purga nada');
      await signIn(user('u-a', 'org-2'));
      assert.equal(await stored('att-org1'), false, 'Al cambiar de organización se purgan los bytes de la anterior');
      assert.equal(text(await PDFAttachmentStorage.getAttachment('att-reattached')), '%PDF-1.7 reemplazo propio');
      await download('p-org2', annex('att-org2'), 'org2');
      assert.equal(remoteAnnexCacheIndex.get('att-org2')?.session, `${SERVER}|org-2|u-a`);
      await signIn(user('u-b', 'org-2'));
      assert.equal(await stored('att-org2'), false, 'Otra cuenta en la misma organización: purgado');
      await download('p-org2', annex('att-b'), 'B');
      store.getState().setSyncSettings({ serverUrl: 'https://otro-servidor.invalid' });
      await settleSessionAnnexPurge();
      assert.equal(await stored('att-b'), false, 'Cambiar de servidor también purga');
      assert.equal(text(await PDFAttachmentStorage.getAttachment('own-local')), '%PDF-1.7 propio');
      // Una descarga que termina después de cambiar la sesión no se queda: se borra en el acto y no entra en el índice.
      const deleted: string[] = [];
      const late = remoteAnnexRecorder('p-x', 'srv|org|old', { current: () => 'srv|org|new', deleteBytes: async (id) => { deleted.push(id); } });
      await late!(annex('att-late'));
      assert.deepEqual(deleted, ['att-late']);
      assert.equal(remoteAnnexCacheIndex.get('att-late'), undefined);
      assert.equal(remoteAnnexRecorder('p-x', ''), undefined, 'Sin sesión no hay nada de una cuenta que registrar');
      // Purga pura: conserva lo de la sesión que empieza y deja en el índice lo que no se pudo borrar.
      const index = createRemoteAnnexCacheIndex(null);
      index.record('x-old', { projectId: 'p', session: 'old', savedAt: 'now' });
      index.record('x-fail', { projectId: 'p', session: 'old', savedAt: 'now' });
      index.record('x-new', { projectId: 'p', session: 'new', savedAt: 'now' });
      const result = await purgeRemoteAnnexCache({ index, keepSession: 'new', deleteBytes: async (id) => { if (id === 'x-fail') throw new Error('IndexedDB'); } });
      assert.deepEqual(result, { purged: ['x-old'], failed: ['x-fail'] });
      assert.deepEqual(index.ids().sort(), ['x-fail', 'x-new']);
      // Borrado estricto con el almacén real sobre un IndexedDB sintético: si IndexedDB no confirma el borrado, el error se
      // propaga, la purga no hace `forget` y el id queda en el índice para reintentar; cuando confirma, sale del índice.
      const syntheticIdb = (outcome: { fail: boolean; deletes: string[] }) => ({
        open() {
          const request: { result?: unknown; onsuccess?: () => void; onerror?: () => void; onupgradeneeded?: () => void } = {};
          const db = {
            objectStoreNames: { contains: () => true },
            transaction() {
              const tx: { error?: Error; oncomplete?: () => void; onerror?: () => void; onabort?: () => void; objectStore?: () => unknown } = {};
              tx.objectStore = () => ({
                delete(id: string) {
                  const req: { error?: Error; onsuccess?: () => void; onerror?: () => void } = {};
                  setTimeout(() => {
                    if (outcome.fail) { req.error = new Error('QuotaExceededError'); tx.error = req.error; req.onerror?.(); tx.onerror?.(); tx.onabort?.(); return; }
                    outcome.deletes.push(id);
                    req.onsuccess?.();
                    tx.oncomplete?.();
                  });
                  return req;
                },
              });
              return tx;
            },
          };
          setTimeout(() => { request.result = db; request.onsuccess?.(); });
          return request;
        },
      }) as unknown as IDBFactory;
      const strictIndex = createRemoteAnnexCacheIndex(null);
      strictIndex.record('idb-1', { projectId: 'p', session: 'old', savedAt: 'now' });
      const broken = { fail: true, deletes: [] as string[] };
      const brokenStorage = new PDFAttachmentStorageService(() => syntheticIdb(broken));
      await assert.rejects(brokenStorage.deleteAttachmentStrict('idb-1'), /QuotaExceededError/, 'el borrado estricto propaga el fallo de IndexedDB');
      const failedPurge = await purgeRemoteAnnexCache({ index: strictIndex, deleteBytes: (id) => brokenStorage.deleteAttachmentStrict(id) });
      assert.deepEqual(failedPurge, { purged: [], failed: ['idb-1'] });
      assert.deepEqual(strictIndex.ids(), ['idb-1'], 'sin confirmación de IndexedDB no hay forget: el id queda para reintentar');
      const healthy = { fail: false, deletes: [] as string[] };
      const healthyStorage = new PDFAttachmentStorageService(() => syntheticIdb(healthy));
      const retried = await purgeRemoteAnnexCache({ index: strictIndex, deleteBytes: (id) => healthyStorage.deleteAttachmentStrict(id) });
      assert.deepEqual([retried.purged, healthy.deletes, strictIndex.ids()], [['idb-1'], ['idb-1'], []], 'el reintento borra de verdad y solo entonces sale del índice');
      // El borrado del editor (no estricto) nunca lanza, pero tampoco olvida un id cuyo borrado falló.
      remoteAnnexCacheIndex.record('idb-editor', { projectId: 'p', session: 'old', savedAt: 'now' });
      await brokenStorage.deleteAttachment('idb-editor');
      assert.ok(remoteAnnexCacheIndex.get('idb-editor'), 'un borrado fallido no saca el id del índice');
      await healthyStorage.deleteAttachment('idb-editor');
      assert.equal(remoteAnnexCacheIndex.get('idb-editor'), undefined);
      // Web con servidor fijado: si lo guardado apunta a otro servidor, se suelta la sesión y se purga la caché de anexos
      // de la cuenta anterior (con su espacio, para las vistas previas). Mismo servidor: nada.
      const purges: Array<{ previousScope?: string; keepSession?: string } | undefined> = [];
      const spy = (options?: { previousScope?: string; keepSession?: string }) => { purges.push(options); };
      const host = () => ({ ...store.getState(), syncSettings: { ...store.getState().syncSettings, serverUrl: SERVER, authToken: 'token-x', currentUser: user('u-x') } });
      const same = host();
      pinWebApiOrigin(same, { pinned: SERVER, purge: spy });
      assert.deepEqual([purges.length, same.syncSettings.authToken], [0, 'token-x'], 'mismo servidor: ni purga ni cierre de sesión');
      const moved = host();
      const scopeBefore = moved.workspaceScope;
      pinWebApiOrigin(moved, { pinned: 'https://fijado.example.invalid', purge: spy });
      assert.deepEqual([moved.syncSettings.serverUrl, moved.syncSettings.authToken, moved.syncSettings.currentUser], ['https://fijado.example.invalid', null, null]);
      assert.deepEqual(purges, [{ previousScope: scopeBefore }], 'cambiar de servidor fijado purga todo lo de la cuenta anterior');
      pinWebApiOrigin(host(), { pinned: null, purge: spy });
      assert.equal(purges.length, 1, 'Electron o web sin servidor fijado: nada');
      // Barrido al arrancar: conserva solo lo de la sesión activa; sin sesión, purga todo lo descargado de una cuenta.
      purges.length = 0;
      sweepForeignAnnexCache(host(), spy);
      sweepForeignAnnexCache({ syncSettings: { ...host().syncSettings, currentUser: null } }, spy);
      assert.deepEqual(purges, [{ keepSession: `${SERVER}|${ORG}|u-x` }, {}]);
      // Con los servicios reales: la entrada de otra sesión sale del índice; la de la sesión activa se queda.
      remoteAnnexCacheIndex.record('sweep-foreign', { projectId: 'p', session: `${SERVER}|${ORG}|otra`, savedAt: 'now' });
      remoteAnnexCacheIndex.record('sweep-active', { projectId: 'p', session: `${SERVER}|${ORG}|u-x`, savedAt: 'now' });
      sweepForeignAnnexCache(host());
      await settleSessionAnnexPurge();
      assert.deepEqual([remoteAnnexCacheIndex.get('sweep-foreign'), !!remoteAnnexCacheIndex.get('sweep-active')], [undefined, true]);
      remoteAnnexCacheIndex.forget('sweep-active');
    } finally {
      console.warn = warn;
    }
  }
});

/**
 * Anexos manuales pendientes y relevo entre cuentas (docs/WEB_RUNTIME.md, «Otra cuenta en el mismo equipo»): un PDF que Ana
 * adjuntó a una propuesta YA sincronizada y no llegó a subir sigue siendo suyo. Beto no lo sube con su sesión; Ana, al volver, sí.
 * Store y cola reales; transporte sintético que anota con qué cuenta sale cada escritura.
 */
await section('ManualAnnexHandover', async () => {
  const SERVER = 'https://anexos.example.invalid', ORG = 'org-anexos', scope = featureScope(SERVER, ORG);
  const initial = { ...store.getState() };
  const pdf = (label: string) => new TextEncoder().encode(`%PDF-1.7 ${label}`).buffer as ArrayBuffer;
  const user = (id: string, role = 'EDITOR') => ({ id, name: id, email: `${id}@example.invalid`, role, organizationId: ORG }) as UserProfile;
  const annex = (id: string): AttachedPDFDocument => ({ id, fileName: `${id}.pdf`, fileSize: 20, pageCount: 1, title: id, uploadedAt: '2026-12-01T00:00:00.000Z', enabled: true, addToTableOfContents: false, origin: 'manual' });
  const sha = async (label: string) => assetRefHash(await assetRefFor(bytesToDataUrl(pdf(label), 'application/pdf')));
  const proposal = (id: string, annexes: string[], extra: Partial<ProjectSimulation> = {}) => {
    const base = structuredClone(BENCHMARK_PROJECT);
    return { ...base, id, organizationId: ORG, syncServerUrl: SERVER, syncStatus: 'synced', version: 2, baseVersion: 2, isDeleted: false, customization: { ...base.customization, attachedPdfs: annexes.map(annex) }, ...extra } as ProjectSimulation;
  };
  const key = (project: string, id: string) => manualAnnexKey(SERVER, ORG, project, id);
  const entry = (project: string, id: string) => manualAnnexRegistry.get(key(project, id));
  // Servidor: quién sube cada archivo y quién queda como autor del vínculo.
  const links = new Map<string, { sha256: string; by: string }>();
  const uploads: string[] = [];
  let online = true;
  const net = () => { if (!online) throw new TypeError('Failed to fetch'); };
  ProjectAttachmentSyncService.setTransportFactory((_url, token) => async (path, init = {}) => {
    const by = token().replace('t-', '');
    net();
    const [, projectId, , attachmentId] = path.split('/').map(decodeURIComponent);
    const json = (id: string, link: { sha256: string; by: string }) => ({ projectId, attachmentId: id, sha256: link.sha256, ref: assetRef(link.sha256), fileName: 'a.pdf', sizeBytes: 1, pageCount: 1, createdById: link.by, createdAt: '2026-12-03T00:00:00.000Z', inherited: false, sourceProjectId: projectId });
    if ((init.method ?? 'GET') === 'GET') return Response.json({ success: true, projectId, attachments: [...links].filter(([id]) => id.startsWith(`${projectId}|`)).map(([id, link]) => json(id.split('|')[1], link)) });
    const link = { sha256: JSON.parse(String(init.body)).sha256, by };
    links.set(`${projectId}|${attachmentId}`, link);
    return Response.json({ success: true, status: 'linked', attachment: json(attachmentId, link) }, { status: 201 });
  });
  DocumentAssetService.setTransportFactory((_url, token) => async (_path, init = {}) => {
    const by = token().replace('t-', '');
    net();
    uploads.push(by);
    const { content } = JSON.parse(String(init.body));
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(content));
    return Response.json({ success: true, sha256: [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('') });
  });
  const signIn = (id: string, role?: string) => store.getState().setSyncSettings({ serverUrl: SERVER, authToken: `t-${id}`, currentUser: user(id, role), autoSyncEnabled: false });
  const pass = () => requestManualAnnexSync(store.getState);
  const fresh = async (projects: ProjectSimulation[], bytes: string[]) => {
    store.setState(initial, true);
    store.setState({ ...emptyWorkspace(), workspaceScope: 'local', organizationWorkspaces: {}, accountPending: {}, syncSettings: { serverUrl: SERVER, authToken: null, currentUser: null, autoSyncEnabled: false, lastSyncTimestamp: null } } as never);
    links.clear(); uploads.length = 0; online = true; resetManualAnnexBackoff();
    signIn('u-ana');
    store.setState({ projects });
    for (const id of bytes) await PDFAttachmentStorage.saveAttachment(id, 'p', `${id}.pdf`, pdf(id));
  };
  const warn = console.warn;
  console.warn = () => undefined;
  try {
    // ── 1. La subida de Ana falló: entra Beto (con y sin cerrar sesión) y no la sube; vuelve Ana y sí.
    for (const how of ['cerrar', 'directo'] as const) {
      const id = `att-1-${how}`;
      await fresh([proposal('p1', [id])], [id]);
      online = false;
      await pass();
      assert.equal(entry('p1', id)?.status, 'pending');
      assert.equal(pendingChanges(store.getState()).annexes, 1);
      online = true;
      if (how === 'cerrar') store.getState().logoutUser();
      signIn('u-beto');
      assert.ok(store.getState().projects.some((project) => project.id === 'p1'), 'la propuesta sincronizada es de la organización');
      await pass();
      assert.deepEqual([uploads, links.size], [[], 0], `${how}: Beto no sube el anexo de Ana`);
      assert.equal(pendingChanges(store.getState()).annexes, 0, 'ni cuenta como suyo al salir');
      await retryManualAnnex(store.getState, 'p1', id);
      assert.deepEqual([uploads, links.size], [[], 0], '«Reintentar» tampoco lo hace suyo');
      if (how === 'cerrar') store.getState().logoutUser();
      signIn('u-ana');
      assert.equal(pendingChanges(store.getState()).annexes, 1, 'al volver sigue pendiente');
      await pass();
      assert.deepEqual([uploads, links.get(`p1|${id}`)?.by, entry('p1', id)?.status, entry('p1', id)?.ownerId], [['u-ana'], 'u-ana', 'synced', undefined]);
    }
    // ── 2. La app se cerró antes de la primera pasada: no hay registro. El relevo lo anota igual, también si la propuesta
    //      estaba pendiente y su recibo se perdió (Beto la descarga ya con el anexo).
    for (const syncStatus of ['synced', 'pending'] as const) {
      const id = `att-2-${syncStatus}`;
      await fresh([proposal('p2', [id], { syncStatus })], [id]);
      signIn('u-beto');
      store.setState({ projects: [proposal('p2', [id])] });
      await pass();
      assert.deepEqual([uploads, entry('p2', id)?.ownerId], [[], 'u-ana'], syncStatus);
      signIn('u-ana');
      store.setState({ projects: [proposal('p2', [id])] });
      await pass();
      assert.deepEqual(uploads, ['u-ana'], syncStatus);
    }
    // ── 3. Un anexo que no está en este equipo no es de nadie de aquí: Beto ve que falta y, si lo vuelve a adjuntar, es suyo.
    await fresh([proposal('p3', ['att-3'])], []);
    signIn('u-beto');
    await pass();
    assert.equal(entry('p3', 'att-3')?.status, 'missing_local');
    await PDFAttachmentStorage.saveAttachment('att-3', 'p3', 'nuevo.pdf', pdf('de Beto'));
    await retryManualAnnex(store.getState, 'p3', 'att-3', { reattached: true });
    assert.equal(links.get('p3|att-3')?.by, 'u-beto');
    // ── 4. Si otro equipo de Ana ya lo subió, Beto lo ve sincronizado; y lo de Beto sube aunque haya muchos de Ana delante.
    const many = ['a', 'b', 'c', 'd', 'e'].map((letter) => `att-4${letter}`);
    await fresh([proposal('p4', many), proposal('p4b', [])], many);
    signIn('u-beto');
    links.set('p4|att-4a', { sha256: await sha('att-4a'), by: 'u-ana' });
    store.setState({ projects: [proposal('p4', many), proposal('p4b', ['att-4z'])] });
    await PDFAttachmentStorage.saveAttachment('att-4z', 'p4b', 'z.pdf', pdf('otro de Beto'));
    await pass();
    assert.equal(links.get('p4b|att-4z')?.by, 'u-beto', 'los ajenos no gastan el turno de los propios');
    assert.equal(entry('p4', 'att-4a')?.status, 'synced');
    assert.deepEqual(uploads, ['u-beto']);
    // Con OTRO archivo en el servidor el PDF de Ana no ha subido: conflicto, suyo y a la vista también cuando vuelve.
    for (const role of ['EDITOR', 'LECTOR']) {
      await fresh([proposal('p4c', ['att-4c'])], ['att-4c']);
      signIn('u-beto', role);
      links.set('p4c|att-4c', { sha256: 'a'.repeat(64), by: 'u-carla' });
      await pass();
      assert.deepEqual([entry('p4c', 'att-4c')?.status, entry('p4c', 'att-4c')?.ownerId, uploads], ['conflict', 'u-ana', []], role);
      signIn('u-ana');
      await pass();
      assert.deepEqual([entry('p4c', 'att-4c')?.status, links.get('p4c|att-4c')?.by], ['conflict', 'u-carla'], 'Ana ve que el suyo no subió');
    }
    // Lo mismo si es la propia Ana quien vuelve sin permiso de escritura.
    await fresh([proposal('p4d', ['att-4d'])], ['att-4d']);
    online = false;
    await pass();
    online = true;
    links.set('p4d|att-4d', { sha256: 'a'.repeat(64), by: 'u-carla' });
    signIn('u-ana', 'LECTOR');
    await pass();
    assert.equal(entry('p4d', 'att-4d')?.status, 'conflict');
    // Una cuenta de solo lectura tampoco cambia el dueño, y lo ajeno se vuelve a mirar cada 10 minutos, no en cada pasada.
    let asked = 0;
    const now = Date.now();
    const lector = (at: number) => runManualAnnexSync({
      serverUrl: SERVER, organizationId: ORG, accountId: 'u-lia', canWrite: false, projects: [proposal('p4', ['att-4b'])], now: () => at, attachmentBytes: PDFAttachmentStorage.getAttachment.bind(PDFAttachmentStorage),
      listLinks: async () => { asked++; return { status: 'ok', links: [] }; }, putLink: async () => assert.fail('no escribe'), upload: async () => assert.fail('no sube'),
    });
    for (const at of [now + MANUAL_ANNEX_RECHECK_MS + 5000, now + MANUAL_ANNEX_RECHECK_MS + 6000]) await lector(at);
    assert.deepEqual([asked, entry('p4', 'att-4b')?.ownerId], [1, 'u-ana']);
    // ── 4b. Estados que una sincronización no mira pero de los que un anexo vuelve: papelera, conflicto, carpeta privada o sin
    //      servidor anotado. Beto lo trae de vuelta y sigue siendo de Ana.
    const restores: [string, (id: string) => ProjectSimulation, (id: string) => object, (id: string) => void][] = [
      ['papelera', (id) => proposal('p7', [id], { isDeleted: true, deletedAt: '2026-12-01T00:00:00.000Z' }), () => ({}), () => store.getState().restoreProject('p7')],
      ['conflicto', (id) => proposal('p7', [id], { syncStatus: 'conflict' }), () => ({}), (id) => store.setState({ projects: [proposal('p7', [id])] })],
      ['conflicto sin la propuesta', () => proposal('p7b', []), (id) => ({ projectConflicts: { p7: { projectId: 'p7', scope, localProject: proposal('p7', [id]), serverProject: null } } }), (id) => store.setState({ projects: [proposal('p7', [id])] })],
      ['borrado en cola', () => proposal('p7b', []), (id) => ({ projectDeletionQueue: [{ id: 'p7', scope, baseVersion: 2, project: proposal('p7', [id]) }] }), (id) => store.setState({ projects: [proposal('p7', [id])] })],
      ['carpeta privada', (id) => proposal('p7', [id], { folderId: 'f-ana' }), () => ({ folders: [{ id: 'f-ana', name: 'De Ana', visibility: 'private', createdById: 'u-ana', createdAt: '2026-12-01T00:00:00.000Z' }] }), () => undefined],
      ['sin servidor anotado', (id) => proposal('p7', [id], { syncServerUrl: undefined }), () => ({}), () => undefined],
    ];
    for (const [index, [why, project, extra, restore]] of restores.entries()) {
      const id = `att-7-${index}`;
      await fresh([project(id)], [id]);
      store.setState(extra(id) as never);
      signIn('u-beto');
      restore(id);
      // Restaurar es un cambio: el servidor lo confirma y solo entonces sale la cola de anexos.
      store.setState((s) => ({ projects: s.projects.map((item) => ({ ...item, syncStatus: 'synced' as const })) }));
      assert.ok(store.getState().projects.some((item) => item.id === 'p7' && !item.isDeleted && item.customization?.attachedPdfs?.some((att) => att.id === id)), why);
      await pass();
      assert.deepEqual([uploads, links.size, entry('p7', id)?.ownerId], [[], 0, 'u-ana'], why);
      signIn('u-ana');
      store.setState({ projects: [proposal('p7', [id])] });
      await pass();
      assert.deepEqual([uploads, links.get(`p7|${id}`)?.by], [['u-ana'], 'u-ana'], why);
    }
    // ── 5. Instalación que actualiza: un registro sin dueño es de la cuenta que trabajaba en ese espacio; si tampoco se sabe
    //      (archivado por una versión anterior), lo sube quien entre primero, como el resto de sus pendientes. Nada se pierde.
    for (const known of [true, false]) {
      const id = `att-5-${known}`;
      await fresh([proposal('p5', [id])], [id]);
      manualAnnexRegistry.set(key('p5', id), { status: 'pending', updatedAt: '2026-12-01T00:00:00.000Z' });
      store.getState().logoutUser();
      if (!known) store.setState((s) => ({ lastAccountId: null, organizationWorkspaces: { ...s.organizationWorkspaces, [scope]: { ...s.organizationWorkspaces[scope], lastAccountId: null } } }));
      signIn('u-beto');
      await pass();
      assert.deepEqual(uploads, known ? [] : ['u-beto']);
    }
    // ── 6. El mismo servidor escrito de dos formas, archivado por dos cuentas: al unirlos cada anexo conserva a su dueña.
    await fresh([], []);
    store.setState((s) => ({
      syncSettings: { ...s.syncSettings, authToken: null, currentUser: null }, workspaceScope: 'local', projects: [],
      organizationWorkspaces: {
        [scope]: { ...emptyWorkspace(), lastAccountId: 'u-beto', projects: [proposal('p6b', ['att-6b'])] },
        [featureScope(`${SERVER}:443`, ORG)]: { ...emptyWorkspace(), lastAccountId: 'u-ana', projects: [proposal('p6', ['att-6'], { syncServerUrl: `${SERVER}:443`, isDeleted: true })] },
      },
    }) as never);
    const state = { ...store.getState() };
    unifyEquivalentScopes(state, SERVER, (project) => project);
    assert.equal(Object.keys(state.organizationWorkspaces).length, 1);
    assert.deepEqual([entry('p6', 'att-6')?.ownerId, entry('p6b', 'att-6b')?.ownerId], ['u-ana', 'u-beto']);
    // ── 7. Registro: el dueño sobrevive al reinicio y a cambiar la forma del servidor; el tope nunca descarta un pendiente.
    const data = new Map<string, string>();
    const storage = { getItem: (name: string) => data.get(name) ?? null, setItem: (name: string, value: string) => { data.set(name, value); } };
    const registry = createManualAnnexRegistry(storage);
    registry.claim(['viejo|o|p|a', 'b'], 'u-ana');
    registry.claim(['b'], 'u-beto');
    registry.set('nuevo|o|p|a', { status: 'pending', updatedAt: '2026-12-02T00:00:00.000Z' });
    registry.rekey((text) => text.replace('viejo', 'nuevo'));
    const reopened = createManualAnnexRegistry(storage);
    assert.deepEqual([reopened.get('nuevo|o|p|a')?.ownerId, reopened.get('b')?.ownerId], ['u-ana', 'u-ana']);
    data.set(MANUAL_ANNEX_SYNC_STORAGE_KEY, JSON.stringify({ suyo: { status: 'pending', ownerId: 'u-ana', updatedAt: '2020-01-01T00:00:00.000Z' }, ...Object.fromEntries(Array.from({ length: 5000 }, (_, i) => [`s${i}`, { status: 'synced', updatedAt: '2026-12-01T00:00:00.000Z' }])) }));
    const full = createManualAnnexRegistry(storage);
    full.set('otro', { status: 'synced', updatedAt: '2026-12-02T00:00:00.000Z' });
    assert.equal(full.get('suyo')?.ownerId, 'u-ana');
    // ── 8. La tarjeta lo dice y no ofrece «Reintentar».
    const card = (foreign: boolean) => renderToStaticMarkup(React.createElement(AnnexCard, {
      doc: annex('x'), idx: 0, isDark: false, draggedAttIndex: null, dragOverAttIndex: null, setDraggedAttIndex() {}, setDragOverAttIndex() {}, handleReorderAttachments() {}, handleUpdateTitle() {}, handlePreviewAttachment() {}, handleRemoveAttachment() {}, handleToggleEnabled() {}, handleToggleAddToToc() {},
      syncState: { status: 'pending', updatedAt: '', ownerId: 'u-ana' }, syncForeign: foreign, onRetry() {}, onReattach() {},
    }));
    assert.ok(card(true).includes('Pendiente de otra cuenta') && !card(true).includes('Reintentar'));
    assert.ok(!card(false).includes('otra cuenta') && card(false).includes('Reintentar'));
    assert.deepEqual([isForeignAnnex({ status: 'pending', updatedAt: '' }, 'u'), isForeignAnnex(undefined, 'u')], [false, false]);
  } finally {
    console.warn = warn;
    store.setState(initial, true);
  }
});

done();
