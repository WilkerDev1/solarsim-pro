// Entregables del asistente: «dame el PDF fusionado y el enlace de esta propuesta».
// - Incompleta: ni PDF ni enlace, solo los motivos (sin cifras).
// - PDF fusionado real con el motor de siempre; los anexos sin bytes se informan; los bytes nunca van al modelo.
// - Enlace: el real del visor, o `published: false` con su motivo; jamás una URL inventada ni una publicación silenciosa.
// - `publish_proposal_link` SIEMPRE pide confirmación (también con bypass y «edición en vivo»); sin sesión o LECTOR se rechaza.
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { PDFDocument } from 'pdf-lib';
import { useSimulationStore } from '../store/useSimulationStore';
import { BENCHMARK_PROJECT } from '../engine/referenceCase';
import { DEFAULT_EQUIPMENT_CATALOG } from '../data/defaultEquipmentCatalog';
import { DEFAULT_SIMULATION_SETTINGS } from '../store/defaultSimulationSettings';
import { DEFAULT_AGENT_POLICY, type AgentPolicy } from '../store/slices/agentSlice';
import { DEFAULT_FEATURE_SETTINGS, featureScope } from '../../shared/applicationFeatures';
import { EMPTY_UNDO_HISTORY } from '../store/undo/projectUndoJournal';
import { proposalActionBlock, proposalCompleteness } from '../domain/proposalCompleteness';
import { assistantOwner } from '../features/assistant/tools';
import { executeAssistantToolset, listAssistantToolset } from '../features/agentTools/appAssistant/toolset';
import { resetAssistantToolPorts, setAssistantToolPorts } from '../features/agentTools/appAssistant/ports';
import { findProposalPdf, publishAccess, resetProposalPdfs, setSharedHistorySync } from '../features/agentTools/appAssistant/deliverables';
import { awaitPublication, publicationFor, resetPublications, setPublicationExecutor } from '../features/agentTools/appAssistant/publication';
import { ALWAYS_CONFIRM_TOOLS } from '../features/agentTools/registry';
import { decideAgentToolPermission } from '../features/agentTools/permissionProfile';
import { renderProposalPdfBytes } from '../components/pdf/export/exportProposalPdf';
import { DeliverablesCard } from '../features/assistantFeedback/DeliverablesCard';
import { liveLinkState, toolCardFromResponse, type DeliverablesCardView } from '../features/assistantFeedback/toolCards';
import type { AttachedPDFDocument, ProjectSimulation, UserProfile } from '../types';

// El visor sintético contesta que la organización no tiene más enlaces que los de este equipo.
setSharedHistorySync(async () => ({ errors: 0 }));

const store = useSimulationStore;
const s = () => store.getState();
const SERVER = 'https://api.example.test';
const ORG = 'org-qa';
const user = (role: UserProfile['role']): UserProfile => ({ id: `u-${role}`, name: 'QA', email: 'qa@example.test', role, organizationId: ORG });
const annex = (id: string): AttachedPDFDocument => ({ id, fileName: `${id}.pdf`, fileSize: 1, pageCount: 1, title: id, uploadedAt: '2026-10-21T00:00:00.000Z', enabled: true, addToTableOfContents: false });
const complete = (extra: Partial<ProjectSimulation> = {}): ProjectSimulation => ({
  ...structuredClone(BENCHMARK_PROJECT), id: 'd-complete', syncStatus: 'local_only', updatedAt: '2026-11-01T00:00:00.000Z',
  customization: { ...structuredClone(BENCHMARK_PROJECT.customization), attachedPdfs: [annex('ficha-panel'), annex('ficha-perdida')] } as ProjectSimulation['customization'],
  ...extra,
});
const incomplete = (extra: Partial<ProjectSimulation> = {}): ProjectSimulation => ({ ...complete(extra), id: 'd-incomplete', monthlyConsumption: Array(12).fill(0) });
assert.equal(proposalActionBlock(complete()).blocked, false, 'el caso de referencia está completo');
assert.equal(proposalActionBlock(incomplete()).blocked, true);

const BYPASS: AgentPolicy = { ...DEFAULT_AGENT_POLICY, internal: { read: 'allow', draft: 'allow', guarded: 'allow' }, appAssistantProfile: 'live-edit' };
const reset = (session: UserProfile | null, patch: Record<string, unknown> = {}) => {
  const scoped = session ? { organizationId: ORG, syncServerUrl: SERVER } : {};
  store.setState({
    appAssistantEnabled: true, workspaceScope: session ? featureScope(SERVER, ORG) : 'local',
    projects: [complete(scoped), incomplete(scoped)], activeProjectId: '', activeView: 'dashboard',
    equipmentCatalog: structuredClone(DEFAULT_EQUIPMENT_CATALOG), sessionGeneration: 0, defaultSimulationSettings: DEFAULT_SIMULATION_SETTINGS,
    localFeatureSettings: { ...DEFAULT_FEATURE_SETTINGS }, agentPolicy: DEFAULT_AGENT_POLICY, agentActivity: [], pendingAgentActions: [], undoHistory: EMPTY_UNDO_HISTORY,
    syncSettings: { ...s().syncSettings, serverUrl: SERVER, currentUser: session, authToken: session ? 'synthetic-token' : null, autoSyncEnabled: false },
    ...patch,
  });
  localStorage.clear();
  resetPublications();
  resetProposalPdfs();
};
let seq = 0;
const run = (name: string, args: Record<string, unknown>) => executeAssistantToolset({ name, args }, { source: 'app-assistant', owner: assistantOwner(), turnId: 'turn-d', callId: `c${seq++}` });

// El puerto del PDF con el motor real (`renderProposalPdfBytes`: pdf-lib fusiona los anexos); solo la captura es sintética.
const pdfOf = async (pages: number) => {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i++) doc.addPage([595, 842]);
  return (await doc.save()).slice().buffer as ArrayBuffer;
};
const annexFile = await pdfOf(2);
let renders = 0;
const connectPdfPort = () => setAssistantToolPorts({
  async renderProposalPdf({ proposalId }) {
    renders++;
    const project = s().projects.find((p) => p.id === proposalId)!;
    return renderProposalPdfBytes({
      pages: [{}, {}, {}] as unknown as HTMLElement[], fileName: 'Propuesta_SolarSim_QA.pdf', attachments: project.customization?.attachedPdfs ?? [],
      resolveAttachmentBytes: async (a) => (a.id === 'ficha-panel' ? annexFile : null),
    }, { rasterize: (pages) => pdfOf(pages.length) });
  },
});

// ── 1. Declaradas: consultar es read; publicar es guarded y siempre confirma ────────────────────────────────────────────
reset(null);
{
  const tools = listAssistantToolset();
  assert.equal(tools.find((d) => d.name === 'get_proposal_deliverables')?.kind, 'read');
  assert.equal(tools.find((d) => d.name === 'publish_proposal_link')?.kind, 'guarded');
  assert.ok(ALWAYS_CONFIRM_TOOLS.has('publish_proposal_link'));
  // La decisión de permisos: ni el bypass ni «edición en vivo» aplican lo que no es deshacible.
  for (const scope of ['shared', 'proposal'] as const)
    assert.equal(decideAgentToolPermission(BYPASS, { source: 'app-assistant', kind: 'guarded', scope, undoable: false }), 'confirm');
}

// ── 2. Propuesta incompleta: ni PDF ni enlace, los motivos exactos y ninguna cifra ───────────────────────────────────────
connectPdfPort();
{
  const result = await run('get_proposal_deliverables', { proposalId: 'd-incomplete' });
  assert.equal(result.status, 'ok');
  const data = result.data as { complete: boolean; reasons: string[]; pdf?: unknown; link?: unknown };
  assert.equal(data.complete, false);
  assert.deepEqual(data.reasons, proposalCompleteness(incomplete()).reasons.map((r) => r.message), 'los motivos exactos de «incompleta»');
  assert.equal(data.pdf, undefined);
  assert.equal(data.link, undefined);
  assert.equal(renders, 0, 'no se genera el PDF de una propuesta incompleta');
  assert.deepEqual(result.results, { before: null, after: null }, 'sin cifras');
  assert.doesNotMatch(JSON.stringify({ data: result.data, results: result.results }), /contractPriceUSD|paybackYears|http/);
  const card = toolCardFromResponse(result) as DeliverablesCardView;
  assert.equal(card.complete, false);
  const html = renderToStaticMarkup(createElement(DeliverablesCard, { view: card }));
  assert.match(html, /Propuesta incompleta<[\s\S]*Sin PDF ni enlace hasta completarla/);
  assert.doesNotMatch(html, /Descargar PDF|Copiar enlace/);
}

// ── 3. PDF fusionado real: metadatos al modelo, bytes en la app, anexos faltantes informados ────────────────────────────
{
  const result = await run('get_proposal_deliverables', { proposalId: 'd-complete' });
  assert.equal(result.status, 'ok', result.error?.message);
  const { complete, proposalComplete, pdf, link } = result.data as { complete: boolean; proposalComplete: boolean; pdf: { ready: boolean; complete: boolean; pdfId: string; fileName: string; pageCount: number; sizeBytes: number; annexCount: number; missingAnnexes: string[] }; link: { published: boolean; canPublish: boolean; reason: string } };
  assert.equal(renders, 1);
  assert.equal(proposalComplete, true);
  assert.equal(complete, false, 'con anexos faltantes nunca se marca como completo');
  assert.equal(pdf.ready, true);
  assert.equal(pdf.complete, false, 'pdf.complete es false si faltan anexos');
  assert.equal(pdf.fileName, 'Propuesta_SolarSim_QA.pdf');
  assert.equal(pdf.pageCount, 5, 'tres páginas del documento + dos del anexo con bytes');
  assert.equal(pdf.annexCount, 1);
  assert.deepEqual(pdf.missingAnnexes, ['ficha-perdida.pdf'], 'el anexo sin bytes locales se informa');
  assert.ok(result.warnings.some((w) => /NO incluye un anexo/.test(w) && /ficha-perdida\.pdf/.test(w)), result.warnings.join(' | '));
  // Los bytes se quedan en la app, por owner: la respuesta solo lleva metadatos.
  const stored = findProposalPdf(assistantOwner(), pdf.pdfId)!;
  assert.equal(stored.bytes.byteLength, pdf.sizeBytes);
  assert.equal((await PDFDocument.load(stored.bytes)).getPageCount(), 5);
  assert.equal(findProposalPdf('otro-espacio|0', pdf.pdfId), undefined, 'otra sesión nunca ve el PDF');
  const wire = JSON.stringify(result);
  assert.ok(wire.length < 6_000, `la respuesta ocupa ${wire.length} bytes`);
  assert.doesNotMatch(wire, /"bytes"|%PDF|JVBERi/, 'ni bytes ni base64 del PDF en la respuesta al modelo');
  // Sin sesión no hay enlace: published false con el motivo, y ninguna URL.
  assert.equal(link.published, false);
  assert.equal(link.canPublish, false);
  assert.match(link.reason, /inicia sesión/i);
  assert.doesNotMatch(JSON.stringify(result.data), /https?:\/\//, 'sin enlace publicado no aparece ninguna URL');
  assert.equal(s().pendingAgentActions.length, 0, 'consultar no publica ni encola nada');
  assert.equal(s().projects.find((p) => p.id === 'd-complete')!.updatedAt, '2026-11-01T00:00:00.000Z', 'consultar no escribe en la propuesta');
  const html = renderToStaticMarkup(createElement(DeliverablesCard, { view: toolCardFromResponse(result) as DeliverablesCardView, onDownloadPdf() {}, onSharePdf() {} }));
  assert.match(html, /data-deliverables-card="partial-annexes"/, 'tarjeta con anexos faltantes nunca se marca complete');
  assert.match(html, /PDF parcial/);
  assert.match(html, /data-tone="warn"[^>]*><i aria-hidden="true"><\/i>Parcial/, 'chip «Parcial», nunca «Listo»');
  assert.doesNotMatch(html, /Propuesta lista|>Listo</, 'no dice listo cuando faltan anexos');
  assert.match(html, /Descargar PDF/);
  assert.match(html, /Compartir PDF/);
  assert.match(html, /5 pág\. · [\d.,]+ (KB|MB) · 1 anexo</);
  assert.match(html, /1 anexo no incluido[^<]*ficha-perdida\.pdf/);
  // Sin sesión: solo el error accionable real, nunca el texto para el modelo.
  assert.match(html, /data-deliverables-link="unpublished"/);
  assert.match(html, /inicia sesión/i);
  assert.doesNotMatch(html, /publish_proposal_link|no tiene un enlace publicado vigente/, 'nada del texto para el modelo');
  assert.doesNotMatch(html, /ai-metrics|<dl/, 'sin mini-panel de métricas');
  assert.match(html, /min-h-\[44px\]/, 'botones táctiles de al menos 44 px');
  // Solo el enlace: no se vuelve a generar el PDF.
  const onlyLink = await run('get_proposal_deliverables', { proposalId: 'd-complete', include: ['link'] });
  assert.equal(renders, 1);
  assert.equal((onlyLink.data as { pdf?: unknown }).pdf, undefined);
  // Con la propuesta activa no hace falta el id.
  store.setState({ activeProjectId: 'd-complete', activeView: 'simulator' });
  assert.equal((await run('get_proposal_deliverables', { include: ['link'] })).proposalId, 'd-complete');
}
// Sin puerto (otra superficie) el PDF se declara no disponible, sin romper el enlace.
resetAssistantToolPorts();
{
  const result = await run('get_proposal_deliverables', { proposalId: 'd-complete' });
  const { pdf, link } = result.data as { pdf: { ready: boolean; reason: string }; link: { published: boolean } };
  assert.equal(pdf.ready, false);
  assert.match(pdf.reason, /no está disponible/);
  assert.equal(link.published, false);
}

// ── 4. Publicar: sin sesión y LECTOR se rechazan con su motivo; nada queda en cola ──────────────────────────────────────
let published: { proposalId: string; validityDays: number }[] = [];
const fakeViewer = (url = 'https://propuesta.example.test/p/abc123') => setPublicationExecutor(async (project, _summary, validityDays) => {
  published.push({ proposalId: project.id, validityDays });
  return { success: true, id: 'abc123', shareUrl: url, expiresAt: new Date(Date.now() + validityDays * 86_400_000).toISOString(), validityDays };
});
reset(null);
fakeViewer();
{
  const local = await run('publish_proposal_link', { proposalId: 'd-complete' });
  assert.equal(local.status, 'error');
  assert.match(local.error!.message, /inicia sesión/i);
  assert.equal(s().pendingAgentActions.length, 0);
}
reset(user('LECTOR'), { agentPolicy: BYPASS });
fakeViewer();
{
  const reader = await run('publish_proposal_link', { proposalId: 'd-complete' });
  assert.equal(reader.status, 'error');
  assert.match(reader.error!.message, /Lector/);
  assert.equal(s().pendingAgentActions.length, 0);
  // La consulta le dice lo mismo, sin URL.
  const state = await run('get_proposal_deliverables', { proposalId: 'd-complete', include: ['link'] });
  const link = (state.data as { link: { published: boolean; canPublish: boolean; reason: string } }).link;
  assert.deepEqual([link.published, link.canPublish], [false, false]);
  assert.match(link.reason, /Lector/);
  assert.equal(published.length, 0);
}
// Sesión expirada (cuenta recordada sin token): no se publica, y el motivo de acceso es la sesión, no el rol.
reset(user('EDITOR'));
store.setState({ syncSettings: { ...s().syncSettings, authToken: null } });
{
  const expired = await run('publish_proposal_link', { proposalId: 'd-complete' });
  assert.equal(expired.status, 'error');
  assert.match(expired.error!.message, /no disponible en este espacio/, 'sin token nada de la organización es visible');
  assert.equal(s().pendingAgentActions.length, 0);
  const access = publishAccess();
  assert.equal(access.ok, false);
  assert.match(access.ok ? '' : access.reason, /sesión expiró/i);
}

// ── 5. Con permiso: SIEMPRE espera confirmación, también con bypass y «edición en vivo» ─────────────────────────────────
for (const policy of [DEFAULT_AGENT_POLICY, BYPASS]) {
  reset(user('EDITOR'), { agentPolicy: policy });
  published = [];
  fakeViewer();
  const before = await run('get_proposal_deliverables', { proposalId: 'd-complete', include: ['link'] });
  const unpublished = (before.data as { link: { published: boolean; canPublish: boolean; reason: string } }).link;
  assert.deepEqual([unpublished.published, unpublished.canPublish], [false, true]);
  assert.match(unpublished.reason, /publish_proposal_link/);
  assert.equal(published.length, 0, 'consultar el enlace nunca publica por su cuenta');

  const pending = await run('publish_proposal_link', { proposalId: 'd-complete' });
  assert.equal(pending.status, 'pending_confirmation', `política ${JSON.stringify(policy.internal)}: ${pending.error?.message}`);
  assert.equal(published.length, 0, 'nada se publica antes de confirmar');
  assert.equal(publicationFor(assistantOwner(), 'd-complete'), undefined);
  assert.match((pending.data as { confirmNotice: string }).confirmNotice, /vigencia de 15 días/);
  assert.doesNotMatch(JSON.stringify(pending.data), /https?:\/\//);
  const action = s().pendingAgentActions.find((a) => a.id === pending.actionId)!;
  assert.equal(action.tool, 'publish_proposal_link');
  assert.equal(action.kind, 'guarded');

  // El usuario confirma: se lanza la publicación y el enlace REAL queda disponible.
  assert.deepEqual(s().confirmAgentAction(action.id), { success: true, activityId: s().pendingAgentActions.find((a) => a.id === action.id)!.activityId });
  assert.equal(publicationFor(assistantOwner(), 'd-complete')?.status, 'publishing');
  const done = await awaitPublication(assistantOwner(), 'd-complete', 2000);
  assert.equal(done?.status, 'published');
  assert.deepEqual(published, [{ proposalId: 'd-complete', validityDays: 15 }]);
  const activity = s().agentActivity[0];
  assert.equal(activity.tool, 'publish_proposal_link');
  assert.equal(activity.undo, undefined, 'publicar no se deshace');
  const after = await run('get_proposal_deliverables', { proposalId: 'd-complete', include: ['link'] });
  const link = (after.data as { link: { published: boolean; shareUrl: string; validityDays: number; staleSinceUpdate: boolean; expiresAt: string } }).link;
  assert.equal(link.published, true);
  assert.equal(link.shareUrl, 'https://propuesta.example.test/p/abc123', 'la URL es la que devolvió el visor');
  assert.equal(link.validityDays, 15);
  assert.equal(link.staleSinceUpdate, false);
  assert.ok(Date.parse(link.expiresAt) > Date.now());
  const html = renderToStaticMarkup(createElement(DeliverablesCard, { view: toolCardFromResponse(after) as DeliverablesCardView, onCopyLink() {}, onOpenLink() {} }));
  assert.match(html, /https:\/\/propuesta\.example\.test\/p\/abc123/);
  assert.match(html, /Copiar enlace/);
  assert.match(html, /Abrir enlace/);
  assert.match(html, /select-all/);
  assert.doesNotMatch(html, /truncate|text-ellipsis|line-clamp/, 'el enlace se muestra completo');
  // La propuesta cambia después: el enlace sigue siendo el real, avisado como desactualizado.
  store.setState({ projects: s().projects.map((p) => (p.id === 'd-complete' ? { ...p, updatedAt: new Date(Date.now() + 60_000).toISOString() } : p)) });
  const stale = await run('get_proposal_deliverables', { proposalId: 'd-complete', include: ['link'] });
  assert.equal((stale.data as { link: { staleSinceUpdate: boolean } }).link.staleSinceUpdate, true);
  assert.ok(stale.warnings.some((w) => /cambió después de publicar/.test(w)));
}

// ── 6. Vigencia elegida, publicación fallida y revalidación al confirmar ────────────────────────────────────────────────
reset(user('ADMIN'));
published = [];
fakeViewer();
{
  assert.equal((await run('publish_proposal_link', { proposalId: 'd-complete', validityDays: 10 })).error?.code, 'invalid_arguments', 'solo 7, 15 o 30');
  const pending = await run('publish_proposal_link', { proposalId: 'd-complete', validityDays: 30 });
  s().confirmAgentAction(pending.actionId!);
  await awaitPublication(assistantOwner(), 'd-complete', 2000);
  assert.deepEqual(published, [{ proposalId: 'd-complete', validityDays: 30 }]);
}
reset(user('EDITOR'));
setPublicationExecutor(async () => ({ success: false, error: 'El visor rechazó la publicación (503).' }));
{
  const pending = await run('publish_proposal_link', { proposalId: 'd-complete' });
  s().confirmAgentAction(pending.actionId!);
  const failed = await awaitPublication(assistantOwner(), 'd-complete', 2000);
  assert.equal(failed?.status, 'failed');
  const after = await run('get_proposal_deliverables', { proposalId: 'd-complete', include: ['link'] });
  const link = (after.data as { link: { published: false; canPublish: boolean; reason: string } }).link;
  assert.equal(link.published, false);
  assert.match(link.reason, /La última publicación falló: El visor rechazó la publicación \(503\)\./);
  assert.doesNotMatch(JSON.stringify(after.data), /https?:\/\//, 'una publicación fallida no deja ninguna URL');
  // La tarjeta sigue la publicación en vivo: en curso, publicada o fallida; nunca una URL que no devolvió el visor.
  assert.deepEqual(liveLinkState(link, { proposalId: 'd-complete', status: 'publishing', validityDays: 15, startedAt: 'x' }), { published: false, canPublish: false, publishing: true, reason: 'Publicando el enlace…' });
  assert.equal((liveLinkState(link, { proposalId: 'd-complete', status: 'published', validityDays: 15, startedAt: 'x', shareUrl: 'https://propuesta.example.test/p/z' }) as { shareUrl: string }).shareUrl, 'https://propuesta.example.test/p/z');
  assert.equal(liveLinkState(link, undefined), link);
  // Un lanzamiento síncrono dentro del ejecutor nunca deja la publicación atascada en `publishing`.
  setPublicationExecutor((() => { throw new Error('Fallo síncrono inesperado'); }) as unknown as Parameters<typeof setPublicationExecutor>[0]);
  const syncPending = await run('publish_proposal_link', { proposalId: 'd-complete' });
  s().confirmAgentAction(syncPending.actionId!);
  const syncFailed = await awaitPublication(assistantOwner(), 'd-complete', 2000);
  assert.equal(syncFailed?.status, 'failed');
  assert.match(syncFailed?.error ?? '', /Fallo síncrono inesperado/);
}
// Confirmar minutos después revalida: si la cuenta ya es LECTOR, o la propuesta quedó incompleta, no se publica.
reset(user('EDITOR'), { agentPolicy: BYPASS });
published = [];
fakeViewer();
{
  const pending = await run('publish_proposal_link', { proposalId: 'd-complete' });
  store.setState({ syncSettings: { ...s().syncSettings, currentUser: user('LECTOR') } });
  assert.equal(s().confirmAgentAction(pending.actionId!).success, false);
  store.setState({ syncSettings: { ...s().syncSettings, currentUser: user('EDITOR') } });
  const again = await run('publish_proposal_link', { proposalId: 'd-complete' });
  store.setState({ projects: s().projects.map((p) => (p.id === 'd-complete' ? { ...p, monthlyConsumption: Array(12).fill(0) } : p)) });
  const late = s().confirmAgentAction(again.actionId!);
  assert.equal(late.success, false);
  assert.match(late.error ?? '', /Completa la propuesta/);
  assert.equal(published.length, 0);
  // Y pedir publicar una incompleta se rechaza con sus motivos, sin encolar nada.
  const incompleteCall = await run('publish_proposal_link', { proposalId: 'd-incomplete' });
  assert.equal(incompleteCall.status, 'error');
  assert.equal(incompleteCall.error?.code, 'incomplete');
  assert.ok((incompleteCall.data as { reasons: string[] }).reasons.length > 0);
  assert.equal(s().pendingAgentActions.filter((a) => a.status === 'pending').length, 0);
}
resetAssistantToolPorts();
resetPublications();

console.log('PASS: assistant deliverables return the real merged PDF and the real viewer link, and publishing always asks.');
