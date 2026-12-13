/**
 * Anexos manuales pendientes y relevo entre cuentas (docs/WEB_RUNTIME.md, «Otra cuenta en el mismo equipo»): un PDF que Ana
 * adjuntó a una propuesta YA sincronizada y no llegó a subir sigue siendo suyo. Beto no lo sube con su sesión; Ana, al volver, sí.
 * Store y cola reales; transporte sintético que anota con qué cuenta sale cada escritura.
 */
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { useSimulationStore as store } from '../store/useSimulationStore';
import { BENCHMARK_PROJECT } from '../engine/referenceCase';
import { AnnexCard } from '../components/pdf/annexes/AnnexCard';
import { pendingChanges } from '../features/session/pendingChanges';
import { DocumentAssetService } from '../services/documentAssetService';
import { PDFAttachmentStorage } from '../services/pdfAttachmentStorage';
import { ProjectAttachmentSyncService } from '../services/projectAttachmentSyncService';
import { emptyWorkspace } from '../store/sync/organizationWorkspace';
import { unifyEquivalentScopes } from '../store/persistence/equivalentServerScopes';
import { createManualAnnexRegistry, isForeignAnnex, manualAnnexKey, manualAnnexRegistry, MANUAL_ANNEX_SYNC_STORAGE_KEY } from '../store/sync/manualAnnexRegistry';
import { MANUAL_ANNEX_RECHECK_MS, requestManualAnnexSync, resetManualAnnexBackoff, retryManualAnnex, runManualAnnexSync } from '../store/sync/manualAnnexSync';
import { assetRef } from '../../shared/documentAssets';
import { featureScope } from '../../shared/applicationFeatures';
import type { AttachedPDFDocument, ProjectSimulation, UserProfile } from '../types';

const SERVER = 'https://anexos.example.invalid', ORG = 'org-anexos', scope = featureScope(SERVER, ORG);
const initial = { ...store.getState() };
const pdf = (label: string) => new TextEncoder().encode(`%PDF-1.7 ${label}`).buffer as ArrayBuffer;
const user = (id: string, role = 'EDITOR') => ({ id, name: id, email: `${id}@example.invalid`, role, organizationId: ORG }) as UserProfile;
const annex = (id: string): AttachedPDFDocument => ({ id, fileName: `${id}.pdf`, fileSize: 20, pageCount: 1, title: id, uploadedAt: '2026-12-01T00:00:00.000Z', enabled: true, addToTableOfContents: false, origin: 'manual' });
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
  links.set('p4|att-4a', { sha256: 'a'.repeat(64), by: 'u-ana' });
  store.setState({ projects: [proposal('p4', many), proposal('p4b', ['att-4z'])] });
  await PDFAttachmentStorage.saveAttachment('att-4z', 'p4b', 'z.pdf', pdf('otro de Beto'));
  await pass();
  assert.equal(links.get('p4b|att-4z')?.by, 'u-beto', 'los ajenos no gastan el turno de los propios');
  assert.equal(entry('p4', 'att-4a')?.status, 'synced');
  assert.deepEqual(uploads, ['u-beto']);
  // Una cuenta de solo lectura tampoco cambia el dueño, y lo ajeno se vuelve a mirar cada 10 minutos, no en cada pasada.
  let asked = 0;
  const now = Date.now();
  const lector = (at: number) => runManualAnnexSync({
    serverUrl: SERVER, organizationId: ORG, accountId: 'u-lia', canWrite: false, projects: [proposal('p4', ['att-4b'])], now: () => at, attachmentBytes: PDFAttachmentStorage.getAttachment.bind(PDFAttachmentStorage),
    listLinks: async () => { asked++; return { status: 'ok', links: [] }; }, putLink: async () => assert.fail('no escribe'), upload: async () => assert.fail('no sube'),
  });
  for (const at of [now + MANUAL_ANNEX_RECHECK_MS + 5000, now + MANUAL_ANNEX_RECHECK_MS + 6000]) await lector(at);
  assert.deepEqual([asked, entry('p4', 'att-4b')?.ownerId], [1, 'u-ana']);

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
      [featureScope(`${SERVER}:443`, ORG)]: { ...emptyWorkspace(), lastAccountId: 'u-ana', projects: [proposal('p6', ['att-6'], { syncServerUrl: `${SERVER}:443` })] },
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
  console.log('OK testManualAnnexHandover');
} finally {
  console.warn = warn;
  store.setState(initial, true);
}
process.exit(0);
