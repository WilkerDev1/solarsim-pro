import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { BENCHMARK_PROJECT } from '../engine/referenceCase';
import type { AttachedPDFDocument, ProjectSimulation, UserProfile } from '../types';
import { assetRef } from '../../shared/documentAssets';
import { DocumentAssetService, sha256Hex } from '../services/documentAssetService';
import { ProjectAttachmentSyncService } from '../services/projectAttachmentSyncService';
import { createProposalAttachmentResolver, createRemoteManualAnnexFetcher, cachedLinkList, clearManualAnnexLinkCache } from '../services/proposalAttachmentResolver';
import { collectAttachmentBuffers } from '../components/pdf/export/proposalAttachmentCollection';
import { createManualAnnexRegistry, manualAnnexKey, manualAnnexRegistry, MANUAL_ANNEX_SYNC_STORAGE_KEY, type ManualAnnexRegistry } from '../store/sync/manualAnnexRegistry';
import {
  MANUAL_ANNEX_RECHECK_MS, MANUAL_ANNEX_UNSUPPORTED_BACKOFF_MS, MAX_MANUAL_ANNEX_BYTES, reattachedAnnexList, requestManualAnnexSync,
  resetManualAnnexBackoff, retryManualAnnex, runManualAnnexSync, safeAnnexFileName, type ManualAnnexSyncDeps,
} from '../store/sync/manualAnnexSync';
import { bytesToDataUrl, dataUrlToBytes } from '../utils/dataUrl';
import { PDFAttachmentStorage, PDFAttachmentStorageService } from '../services/pdfAttachmentStorage';
import { remoteAnnexRecorder } from '../services/proposalAttachmentResolver';
import { createRemoteAnnexCacheIndex, remoteAnnexCacheIndex, REMOTE_ANNEX_CACHE_STORAGE_KEY } from '../store/sync/manualAnnexRegistry';
import { purgeRemoteAnnexCache, settleSessionAnnexPurge } from '../store/sync/remoteAnnexPurge';
import { pinWebApiOrigin, sweepForeignAnnexCache } from '../store/persistence/hydrateSimulationStore';
import { equipmentPreviewCache, previewCacheKey } from '../services/equipmentPreviewCache';
import { CompanyService } from '../services/companyService';
import { useSimulationStore } from '../store/useSimulationStore';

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
    serverUrl: SERVER, organizationId: ORG, canWrite: role !== 'LECTOR', projects, registry, now: () => now,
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
  const originalSwitch = CompanyService.switch;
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
    CompanyService.switch = async () => ({ success: true, token: 'token-org2', user: user('u-a', 'org-2') });
    const switched = await store.getState().switchOrganization('org-2');
    assert.equal(switched.success, true);
    await settleSessionAnnexPurge();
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
    CompanyService.switch = originalSwitch;
  }
}

console.log('Manual annex sync: two-device round trip, >8 MiB, non-PDF, re-attach, interruptions, isolation, 409, roles, old API, IndexedDB v1 and private share passed; logout and account switches purge the account annex cache and keep the annexes owned by this device.');
