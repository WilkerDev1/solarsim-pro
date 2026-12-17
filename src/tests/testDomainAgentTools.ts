import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { useSimulationStore } from '../store/useSimulationStore';
import { BENCHMARK_PROJECT, BENCHMARK_LEGACY_SPECS } from '../engine/referenceCase';
import { DEFAULT_AGENT_POLICY, type AgentActivityEntry, normalizeAgentPolicy } from '../store/slices/agentSlice';
import { hydrateSimulationStore } from '../store/persistence/hydrateSimulationStore';
import { serializeSimulationStore } from '../store/persistence/serializeSimulationStore';
import { captureWorkspace, changeWorkspace, emptyWorkspace } from '../store/sync/organizationWorkspace';
import { executeAgentTool, listAgentTools } from '../features/agentTools/registry';
import { matchesFingerprint } from '../features/agentTools/nativeTools';
import { assistantOwner, executeAssistantTool, applyAssistantAction } from '../features/assistant/tools';
import { agentSourceLabel, listAgentActivity } from '../features/agentTools/activityList';
import type { SimulationStore } from '../store/types';
import { jsPDF } from 'jspdf';
import { DEFAULT_EQUIPMENT_CATALOG } from '../data/defaultEquipmentCatalog';
import { registerChatFile } from '../features/assistant/chatFiles';
import { PDFAttachmentStorage } from '../services/pdfAttachmentStorage';
import { findAgentTool, AGENT_TOOL_DEFINITIONS } from '../../shared/agentTools/definitions';
import { renderRichTextHtml } from '../../shared/documentTexts';
import { resolveSectionVisibility } from '../../shared/documentLayout';
import { PDFMergeService } from '../services/pdfMergeService';
import type { LegacyProjectSpecs } from '../types';
import { featureScope } from '../../shared/applicationFeatures';
import { toGeminiFunctionDeclarations, toGeminiSchema, validateJsonSchema } from '../../shared/agentTools/jsonSchema';
import { AGENT_RULES_ES } from '../../shared/agentTools/rules';
import { validateAssistantEdits, AssistantEditsError } from '../features/assistant/validation';
import { MAX_GRID_USE_CHARGE_DOP_PER_KWH, NET_METERING_REGIMES, isValidGridUseCharge } from '../../shared/netMetering';
import { REMOTE_INSTRUCTIONS } from '../../mcp-remote/src/protocol';
import { appAssistantToolDefinitions, APP_ASSISTANT_TOOLSET } from '../features/agentTools/appAssistant/definitions';
import { INSTRUCTION_LAYER_SEPARATOR, RULES_TOOL_ALIASES, appAssistantConductLayer, buildSystemInstruction, instructionLayers, sharedInvariantsLayer, toolGuideLayer } from '../features/agentTools/appAssistant/instructions';
import { ASSUMPTION_SOURCES, ASSUMPTION_SOURCE_LABELS } from '../features/agentTools/appAssistant/assumptions';
import { NEW_PROPOSAL_DEFAULTS } from '../domain/newProposal';
import { SIZING_ASSUMPTIONS } from '../domain/sizing';
import { PROJECT_FIELDS } from '../domain/projectFields';
import { DEFAULT_TARGET_MARGIN_PCT } from '../store/defaultSimulationSettings';
import { assertGolden } from './support/golden';
import { executeAssistantToolset, listAssistantToolset } from '../features/agentTools/appAssistant/toolset';
import { setSharedHistorySync } from '../features/agentTools/appAssistant/deliverables';
import { setRevocationExecutor, awaitRevocation } from '../features/agentTools/appAssistant/revocation';
import { confirmsTool } from '../features/assistant/session/chatConfirmation';
import { turnChangeCards } from '../features/assistant/panelState';
import { setPublicationExecutor } from '../features/agentTools/appAssistant/publication';
import { linkNotice, liveLinkState } from '../features/assistantFeedback/toolCards';
import { ScriptedLlm } from './support/scriptedLlm';
import { ShareProposalService } from '../services/shareProposalService';
import { SECOND_SHARED_URL, SHARED_URL, enterSyntheticOrganization, newEvalSession, projectOf, resetEvalStore, seedFreshProposal, seedSharedLink } from '../../scripts/qa/assistantEvalHarness';
import { section, finish, resetEachSection, restoreEachSection } from './support/testKitA';
import { agentToolPermission } from '../../shared/agentTools/toolPermissions';
import { ROLE_MODULE_DEFAULTS, type ModulePermissions } from '../../shared/permissions';

resetEachSection(useSimulationStore);
restoreEachSection(PDFMergeService, ShareProposalService);

const store = useSimulationStore;
const s = () => store.getState();
const project = (id: string) => store.getState().projects.find((p) => p.id === id)!;

await section('AgentActivityLegacySource', async () => {
  const project = { ...structuredClone(BENCHMARK_PROJECT), id: 'legacy-activity-p', syncStatus: 'local_only' as const };
  const SECTIONS = ['client', 'specs', 'rates', 'financials', 'monthlyConsumption', 'customization'];
  const fields = [...SECTIONS, 'aiSource'];
  const pick = (source: object, keys: string[]) => Object.fromEntries(keys.map((k) => [k, structuredClone((source as Record<string, unknown>)[k])]));
  const fingerprint = (value: unknown) => JSON.stringify(value ?? null);
  // Lo que el modal dejó al «Aplicar» una actualización: antes de cambiar la propuesta y la huella de después.
  const before = pick(project, fields);
  const changed = { ...structuredClone(project), rates: { ...project.rates, targetCoveragePct: 63 } };
  const after = pick(changed, fields);
  const legacyUpdate: AgentActivityEntry = {
    id: 'legacy-update', at: '2026-10-01T10:00:00.000Z', source: 'proposal-assistant', tool: 'apply_proposal_draft', kind: 'draft',
    targetType: 'project', targetId: project.id, title: `Actualizar ${project.client.name}`,
    changes: [{ label: 'Cliente', value: project.client.name }, { label: 'Modalidad', value: 'Simple (Catálogo IA) · matriz de costos' }],
    status: 'applied', undo: { before, fields, afterFingerprint: fingerprint(after) },
  };
  const legacyCreate: AgentActivityEntry = {
    id: 'legacy-create', at: '2026-10-01T09:00:00.000Z', source: 'proposal-assistant', tool: 'apply_proposal_draft', kind: 'draft',
    targetType: 'project', targetId: 'legacy-created', title: 'Crear propuesta para Hotel Legado',
    changes: [{ label: 'Cliente', value: 'Hotel Legado' }, { label: 'Modalidad', value: 'Simple (Catálogo IA) · matriz de costos' }],
    status: 'applied', undo: { op: 'trash', before: {}, afterFingerprint: '' },
  };
  const legacyUndone: AgentActivityEntry = { ...legacyCreate, id: 'legacy-undone', status: 'undone', undo: undefined };
  const appEntry: AgentActivityEntry = { ...legacyCreate, id: 'app-1', source: 'app-assistant', tool: 'create_proposal', title: 'Crear propuesta nueva' };
  const mcpEntry: AgentActivityEntry = { ...legacyCreate, id: 'mcp-1', source: 'mcp', clientLabel: 'codex', tool: 'create_proposal', title: 'Crear por MCP' };
  // Lo que queda en disco: JSON no guarda los `undefined` (por eso la entrada lleva `fields`).
  const onDisk = <T,>(value: T): T => JSON.parse(JSON.stringify(value));
  const ACTIVITY = [appEntry, legacyUpdate, mcpEntry, legacyCreate, legacyUndone];
  const reset = () => store.setState({
    appAssistantEnabled: true, workspaceScope: 'local', projects: [structuredClone(changed), { ...structuredClone(project), id: 'legacy-created', client: { ...project.client, name: 'Hotel Legado' } }],
    activeProjectId: project.id, sessionGeneration: 0, clients: [], agentPolicy: structuredClone(DEFAULT_AGENT_POLICY),
    agentActivity: structuredClone(ACTIVITY), pendingAgentActions: [],
    syncSettings: { ...s().syncSettings, currentUser: null, authToken: null, autoSyncEnabled: false },
  });
  // 1. Etiquetas: la entrada antigua se nombra «anterior»; las demás fuentes no cambian.
  assert.equal(agentSourceLabel('proposal-assistant'), 'Asistente de propuestas (anterior)');
  assert.equal(agentSourceLabel('app-assistant'), 'Asistente general');
  assert.equal(agentSourceLabel('mcp'), 'Agente externo');
  // Una fuente que esta versión no conoce (un estado guardado por una versión futura) no rompe el listado.
  assert.equal(typeof agentSourceLabel('otro-origen' as never), 'string');
  assert.ok(agentSourceLabel('otro-origen' as never).length > 0);
  // 2. Estado guardado: serializar, pasar por JSON (como el disco) e hidratar no pierde ni cambia la actividad antigua.
  reset();
  const saved = JSON.parse(JSON.stringify(serializeSimulationStore(s()))) as SimulationStore;
  assert.doesNotThrow(() => hydrateSimulationStore(saved));
  assert.deepEqual(saved.agentActivity.map((a) => a.id), ACTIVITY.map((a) => a.id), 'ninguna entrada se descarta al hidratar');
  const hydratedUpdate = saved.agentActivity.find((a) => a.id === 'legacy-update')!;
  assert.deepEqual({ ...hydratedUpdate, undo: { ...hydratedUpdate.undo, afterFingerprint: '' } }, onDisk({ ...legacyUpdate, undo: { ...legacyUpdate.undo, afterFingerprint: '' } }), 'la entrada antigua llega intacta');
  // Solo la huella cambia de forma: de JSON entero a un resumen que reconoce el mismo contenido y ningún otro.
  assert.ok(hydratedUpdate.undo!.afterFingerprint.length < 64);
  assert.ok(matchesFingerprint(hydratedUpdate.undo!.afterFingerprint, after));
  assert.equal(matchesFingerprint(hydratedUpdate.undo!.afterFingerprint, before), false);
  assert.deepEqual(saved.agentActivity.find((a) => a.id === 'legacy-create'), onDisk(legacyCreate));
  // 3. Listado: con su etiqueta, en el filtro de los asistentes de la aplicación y nunca en el de agentes externos.
  const rows = listAgentActivity(saved.agentActivity, 'all');
  assert.deepEqual(rows.map((r) => r.entry.id), ACTIVITY.map((a) => a.id));
  const legacyRow = rows.find((r) => r.entry.id === 'legacy-update')!;
  assert.equal(legacyRow.sourceLabel, 'Asistente de propuestas (anterior)');
  assert.equal(legacyRow.targetLabel, 'Propuesta');
  assert.deepEqual(listAgentActivity(saved.agentActivity, 'internal').map((r) => r.entry.id), ['app-1', 'legacy-update', 'legacy-create', 'legacy-undone']);
  assert.deepEqual(listAgentActivity(saved.agentActivity, 'mcp').map((r) => r.entry.id), ['mcp-1']);
  assert.equal(listAgentActivity(Array.from({ length: 150 }, (_, i) => ({ ...legacyCreate, id: `n${i}` })), 'all').length, 100, 'el panel muestra como mucho 100');
  assert.deepEqual(listAgentActivity([], 'all'), []);
  // 4. El archivo del espacio de trabajo (cambiar de organización y volver) conserva la actividad antigua.
  reset();
  const session = s().syncSettings;
  const archive = captureWorkspace(s());
  assert.deepEqual(archive.agentActivity?.map((a) => a.id), ACTIVITY.map((a) => a.id));
  const away = changeWorkspace(s(), { ...session, serverUrl: 'https://otra.invalid', authToken: 'x', currentUser: { id: 'u', organizationId: 'org-x', role: 'ADMIN', email: 'qa@example.invalid', name: 'QA' } as never });
  assert.deepEqual(away.agentActivity, [], 'el otro espacio empieza sin actividad');
  store.setState(away as Partial<SimulationStore>);
  const back = changeWorkspace(s(), session);
  assert.deepEqual(back.agentActivity?.map((a) => a.id), ACTIVITY.map((a) => a.id), 'al volver, la actividad antigua sigue ahí');
  assert.deepEqual(back.agentActivity?.find((a) => a.id === 'legacy-update'), legacyUpdate, 'la entrada vuelve tal cual (en memoria)');
  // 5. Deshacer sigue funcionando con la entrada antigua: restaura las secciones y `aiSource`; crear va a la papelera.
  reset();
  const undoUpdate = s().undoAgentActivity('legacy-update');
  assert.deepEqual(undoUpdate, { success: true }, JSON.stringify(undoUpdate));
  assert.equal(s().projects.find((p) => p.id === project.id)!.rates.targetCoveragePct, project.rates.targetCoveragePct, 'el cambio del modal se deshace');
  assert.equal(s().agentActivity.find((a) => a.id === 'legacy-update')!.status, 'undone');
  const undoCreate = s().undoAgentActivity('legacy-create');
  assert.deepEqual(undoCreate, { success: true }, JSON.stringify(undoCreate));
  assert.equal(s().projects.find((p) => p.id === 'legacy-created')!.isDeleted, true, 'la propuesta creada por el modal va a la papelera');
  // Una entrada cuya propuesta cambió después no se deshace a ciegas (la huella manda, como siempre).
  reset();
  store.setState((state) => ({ projects: state.projects.map((p) => (p.id === project.id ? { ...p, rates: { ...p.rates, targetCoveragePct: 12 } } : p)) }));
  const stale = s().undoAgentActivity('legacy-update');
  assert.equal(stale.success, false);
  assert.match(stale.error || '', /cambió después/);
  // 6. Nada ejecuta con la fuente antigua: la herramienta que aplicaba el borrador ya no existe, ni siquiera con la fuente de antes.
  reset();
  const ctx = { source: 'proposal-assistant' as const, owner: assistantOwner() };
  const retired = await executeAgentTool({ name: 'apply_proposal_draft', args: { draft: {}, createNew: true } }, ctx);
  assert.equal(retired.status, 'error');
  assert.equal((retired as { code: string }).code, 'unknown_tool');
  const retiredRead = await executeAgentTool({ name: 'search_projects', args: { query: '' } }, ctx);
  assert.equal(retiredRead.status, 'error', 'la fuente antigua es solo de lectura del historial: tampoco consulta');
  assert.equal((retiredRead as { code: string }).code, 'unknown_tool');
  assert.equal(s().projects.length, 2, 'nada se creó ni se tocó');
});

await section('AgentAttachmentTools', async () => {
  const catalog = structuredClone(DEFAULT_EQUIPMENT_CATALOG);
  const panel = catalog.find((e) => e.type === 'panel')!;
  panel.datasheetAssetId = 'asset-panel-ds';
  panel.datasheetName = 'ficha.pdf';
  const project = { ...structuredClone(BENCHMARK_PROJECT), id: 'att-p', status: 'Draft' as const, syncStatus: 'local_only' as const,
    specs: { ...structuredClone(BENCHMARK_PROJECT.specs), panels: [{ id: 'g1', catalogItemId: panel.id, brandModel: panel.displayName, powerW: panel.powerW || 600, count: 10 }] },
    customization: { ...structuredClone(BENCHMARK_PROJECT.customization), attachedPdfs: [] } };
  store.setState({ workspaceScope: 'local', projects: [project], activeProjectId: 'other', sessionGeneration: 0, equipmentCatalog: catalog, deletedEquipmentIds: [],
    agentPolicy: DEFAULT_AGENT_POLICY, agentActivity: [], pendingAgentActions: [],
    syncSettings: { ...store.getState().syncSettings, currentUser: null, authToken: null, autoSyncEnabled: false } });
  const ctx = () => ({ source: 'mcp' as const, owner: assistantOwner(), clientLabel: 'codex' });
  const attachments = () => store.getState().projects.find((p) => p.id === project.id)!.customization?.attachedPdfs ?? [];
  assert.equal(findAgentTool('attach_file_to_proposal')?.kind, 'draft');
  assert.equal(findAgentTool('remove_proposal_attachment')?.kind, 'guarded');
  // 1. Catalog datasheets of the equipment in use are annexed on request (same policy as the PDF view).
  const synced = await executeAgentTool({ name: 'sync_catalog_datasheets', args: { proposalId: project.id } }, ctx());
  assert(synced.status === 'applied', JSON.stringify(synced));
  assert.equal(attachments().length, 1);
  assert.equal(attachments()[0].origin, 'catalog');
  assert.match(attachments()[0].title, new RegExp(panel.displayName.replace(/[()]/g, '.')));
  // 2. A PDF dropped in the chat (by id) or sent as base64 by an external agent becomes a manual annex with its pages counted.
  const doc = new jsPDF(); doc.text('Plano', 10, 10); doc.addPage(); doc.text('Detalle', 10, 10);
  const bytes = doc.output('arraybuffer');
  const chatFile = registerChatFile('Plano eléctrico.pdf', bytes);
  const fromChat = await executeAgentTool({ name: 'attach_file_to_proposal', args: { proposalId: project.id, fileId: chatFile.id, title: 'Plano eléctrico' } }, ctx());
  assert(fromChat.status === 'applied', JSON.stringify(fromChat));
  const manual = attachments().find((a) => a.title === 'Plano eléctrico')!;
  assert.equal(manual.origin, 'manual');
  assert.equal(manual.pageCount, 2);
  assert.equal(manual.enabled, true);
  assert(await PDFAttachmentStorage.getAttachment(manual.id), 'bytes are stored for the export merge');
  const base64 = Buffer.from(bytes).toString('base64');
  const fromAgent = await executeAgentTool({ name: 'attach_file_to_proposal', args: { proposalId: project.id, fileName: 'certificado.pdf', contentBase64: base64 } }, ctx());
  assert(fromAgent.status === 'applied');
  // A request cancelled while the PDF was being read never applies.
  const controller = new AbortController();
  const pendingAttach = executeAgentTool({ name: 'attach_file_to_proposal', args: { proposalId: project.id, fileName: 'cancelado.pdf', contentBase64: base64 } }, { ...ctx(), signal: controller.signal });
  controller.abort();
  const cancelled = await pendingAttach;
  assert(cancelled.status === 'error' && cancelled.code === 'cancelled');
  assert(!attachments().some((a) => a.fileName === 'cancelado.pdf'));
  const notPdf = await executeAgentTool({ name: 'attach_file_to_proposal', args: { proposalId: project.id, fileName: 'x.pdf', contentBase64: Buffer.from('<html>').toString('base64') } }, ctx());
  assert.equal(notPdf.status, 'error', 'only real PDFs (signature check)');
  const image = registerChatFile('foto.png', new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]).buffer);
  assert.equal((await executeAgentTool({ name: 'attach_file_to_proposal', args: { proposalId: project.id, fileId: image.id } }, ctx())).status, 'error');
  assert.equal((await executeAgentTool({ name: 'attach_file_to_proposal', args: { proposalId: project.id } }, ctx())).status, 'error', 'needs fileId or contentBase64');
  // 3. Listing and toggling.
  const listed = await executeAgentTool({ name: 'list_proposal_attachments', args: { proposalId: project.id } }, ctx());
  assert(listed.status === 'ok');
  assert.equal((listed.data as { attachments: unknown[] }).attachments.length, 3);
  const toggled = await executeAgentTool({ name: 'set_attachment_enabled', args: { proposalId: project.id, attachmentId: manual.id, enabled: false, inTableOfContents: true } }, ctx());
  assert(toggled.status === 'applied');
  assert.equal(attachments().find((a) => a.id === manual.id)?.enabled, false);
  assert.equal(attachments().find((a) => a.id === manual.id)?.addToTableOfContents, true);
  // 4. Removal needs confirmation; a removed catalog datasheet is remembered as dismissed (not re-added).
  const catalogId = attachments().find((a) => a.origin === 'catalog')!.id;
  const removal = await executeAgentTool({ name: 'remove_proposal_attachment', args: { proposalId: project.id, attachmentId: catalogId } }, ctx());
  assert(removal.status === 'pending_confirmation');
  assert.equal(store.getState().confirmAgentAction(removal.actionId).success, true);
  assert(!attachments().some((a) => a.id === catalogId));
  await executeAgentTool({ name: 'sync_catalog_datasheets', args: { proposalId: project.id } }, ctx());
  assert(!attachments().some((a) => a.origin === 'catalog'), 'dismissed datasheets stay out');
  assert.equal(store.getState().undoAgentActivity(store.getState().agentActivity.find((a) => a.tool === 'remove_proposal_attachment')!.id).success, true);
  // 5. Catalog still loading: equipment in use that cannot be resolved keeps its automatic annex.
  assert(attachments().some((a) => a.origin === 'catalog'), 'precondition: the automatic annex is back after undo');
  const annexBefore = attachments().find((a) => a.origin === 'catalog')!;
  store.setState({ equipmentCatalog: catalog.filter((e) => e.id !== annexBefore.catalogItemId) });
  const whileLoading = await executeAgentTool({ name: 'sync_catalog_datasheets', args: { proposalId: project.id } }, ctx());
  assert.equal(whileLoading.status, 'ok', JSON.stringify(whileLoading)); // nothing to change
  assert.deepEqual(attachments().find((a) => a.id === annexBefore.id), annexBefore, 'The annex is kept untouched while its equipment is unresolved');
  store.setState({ equipmentCatalog: catalog });
});

await section('AgentBypassPolicy', async () => {
  const project = { ...structuredClone(BENCHMARK_PROJECT), id: 'agent-bypass', syncStatus: 'local_only' as const };
  const reset = () => store.setState({
    appAssistantEnabled: true, workspaceScope: 'local', projects: [structuredClone(project)], activeProjectId: project.id, activeView: 'simulator',
    equipmentCatalog: structuredClone(DEFAULT_EQUIPMENT_CATALOG), deletedEquipmentIds: [], equipmentConflicts: {}, sessionGeneration: 0,
    agentPolicy: structuredClone(DEFAULT_AGENT_POLICY), agentActivity: [], pendingAgentActions: [],
    syncSettings: { ...store.getState().syncSettings, currentUser: null, authToken: null, autoSyncEnabled: false },
  });
  const internal = () => ({ source: 'app-assistant' as const, owner: assistantOwner() });
  const external = () => ({ source: 'mcp' as const, owner: assistantOwner(), clientLabel: 'claude-code' });
  const bypass = { read: 'allow', draft: 'allow', guarded: 'allow' } as const;
  const confirm = { read: 'allow', draft: 'allow', guarded: 'confirm' } as const;
  const asReader = () => store.setState({ workspaceScope: 'https://qa.invalid|org', syncSettings: { ...store.getState().syncSettings, serverUrl: 'https://qa.invalid', authToken: 'synthetic',
    currentUser: { id: 'r', name: 'Lector', email: 'r@example.invalid', role: 'LECTOR', organizationId: 'org' } as any } });
  const margin = (value: number) => ({ name: 'propose_project_update', args: { id: project.id, title: 'Margen', edits: [{ section: 'specs', field: 'saleMarginMultiplier', valueJson: String(value) }] } });
  const equipmentEdit = (id: string, name: string) => ({ name: 'propose_equipment_update', args: { id, edits: [{ section: 'equipment', field: 'displayName', valueJson: JSON.stringify(name) }] } });
  const id = store.getState().equipmentCatalog.find((e) => e.type === 'panel')!.id;
  const displayName = () => store.getState().equipmentCatalog.find((e) => e.id === id)?.displayName;
  const original = displayName();
  const marginNow = () => store.getState().getActiveProject().specs.saleMarginMultiplier;
  const proposal = () => store.getState().projects.find((p) => p.id === project.id);
  // 1. Normalization keeps a persisted 'allow' and turns junk into the safe default.
  reset();
  assert.equal(normalizeAgentPolicy({ external: { read: 'allow', draft: 'allow', guarded: 'allow' } }).external.guarded, 'allow');
  assert.equal(normalizeAgentPolicy({ internal: { read: 'allow', draft: 'allow', guarded: 'allow' } }).internal.guarded, 'allow');
  assert.equal(normalizeAgentPolicy({ internal: { read: 'allow', draft: 'allow', guarded: 'deny' } }).internal.guarded, 'deny');
  for (const junk of ['yes', 'ALLOW', 1, true, null, undefined, {}]) assert.equal(normalizeAgentPolicy({ internal: { guarded: junk } } as any).internal.guarded, 'confirm');
  assert.equal(normalizeAgentPolicy(undefined).external.guarded, 'confirm', 'default stays confirm');
  assert.equal(DEFAULT_AGENT_POLICY.internal.guarded, 'confirm');
  store.getState().setAgentPolicy({ external: { ...bypass } });
  assert.equal(store.getState().agentPolicy.external.guarded, 'allow', 'setAgentPolicy accepts bypass');
  assert.equal(store.getState().agentPolicy.internal.guarded, 'confirm', 'sources are independent');
  // 2. Under "confirm" a guarded catalog edit waits; under bypass it applies at once with activity and undo.
  reset();
  assert((await executeAgentTool(equipmentEdit(id, 'Panel A'), external())).status === 'pending_confirmation');
  assert.equal(displayName(), original);
  reset();
  store.getState().setAgentPolicy({ external: { ...bypass } });
  const applied = await executeAgentTool(equipmentEdit(id, 'Panel B'), external());
  assert(applied.status === 'applied', JSON.stringify(applied));
  assert.equal(displayName(), 'Panel B');
  assert.equal(store.getState().pendingAgentActions.length, 0, 'no confirmation card queued');
  const entry = store.getState().agentActivity[0];
  assert.equal(entry.id, applied.activityId);
  assert.equal(entry.kind, 'guarded');
  assert.equal(entry.source, 'mcp');
  assert.equal(entry.clientLabel, 'claude-code');
  assert.equal(store.getState().undoAgentActivity(entry.id).success, true);
  assert.equal(displayName(), original);
  // 3. Sources are independent: bypass on one does not open the other.
  reset();
  store.getState().setAgentPolicy({ external: { ...bypass } });
  assert((await executeAgentTool(equipmentEdit(id, 'Panel C'), internal())).status === 'pending_confirmation');
  reset();
  store.getState().setAgentPolicy({ internal: { ...bypass } });
  assert((await executeAgentTool(equipmentEdit(id, 'Panel D'), external())).status === 'pending_confirmation');
  assert((await executeAgentTool(equipmentEdit(id, 'Panel D'), internal())).status === 'applied');
  // 4. Pricing edits through a draft tool are guarded as a whole: bypass applies them (with undo), confirm queues them.
  reset();
  const marginBefore = marginNow();
  assert((await executeAgentTool(margin(1.4), internal())).status === 'pending_confirmation');
  assert.equal(marginNow(), marginBefore);
  reset();
  store.getState().setAgentPolicy({ internal: { ...bypass } });
  const priced = await executeAgentTool(margin(1.4), internal());
  assert(priced.status === 'applied', JSON.stringify(priced));
  assert.equal(marginNow(), 1.4);
  assert.equal(store.getState().agentActivity[0].kind, 'guarded');
  assert.equal(store.getState().undoAgentActivity(priced.activityId).success, true);
  assert.equal(marginNow(), marginBefore);
  // 5. Bypass skips the human, not the validations: invalid edits are still rejected and nothing changes.
  reset();
  store.getState().setAgentPolicy({ internal: { ...bypass } });
  assert.notEqual((await executeAgentTool(margin(0.5), internal())).status, 'applied');
  assert.equal(marginNow(), marginBefore);
  const badField = await executeAgentTool({ name: 'propose_equipment_update', args: { id, edits: [{ section: 'equipment', field: 'notAField', valueJson: '1' }] } }, internal());
  assert.notEqual(badField.status, 'applied');
  assert.equal(store.getState().agentActivity.length, 0);
  // 6. Native guarded tools (status, trash) also apply without confirmation and stay undoable.
  reset();
  store.getState().setAgentPolicy({ external: { ...bypass } });
  const trashed = await executeAgentTool({ name: 'move_proposal_to_trash', args: { id: project.id } }, external());
  assert(trashed.status === 'applied', JSON.stringify(trashed));
  assert.equal(proposal()?.isDeleted, true);
  // Proposals in the trash are not modified, even under bypass.
  assert.notEqual((await executeAgentTool({ name: 'set_proposal_status', args: { id: project.id, status: 'Archived' } }, external())).status, 'applied');
  assert.notEqual(proposal()?.status, 'Archived');
  assert.notEqual((await executeAgentTool(margin(1.3), internal())).status, 'applied');
  assert.equal(store.getState().undoAgentActivity(trashed.activityId).success, true);
  assert.equal(!!proposal()?.isDeleted, false);
  const status = await executeAgentTool({ name: 'set_proposal_status', args: { id: project.id, status: 'Archived' } }, external());
  assert(status.status === 'applied', JSON.stringify(status));
  assert.equal(store.getState().undoAgentActivity(status.activityId).success, true);
  // 7. Deny still blocks, even next to other bypass sources.
  reset();
  store.getState().setAgentPolicy({ external: { read: 'allow', draft: 'allow', guarded: 'deny' }, internal: { ...bypass } });
  const denied = await executeAgentTool(equipmentEdit(id, 'Panel E'), external());
  assert(denied.status === 'error' && denied.code === 'denied');
  const deniedPrice = await executeAgentTool(margin(1.4), external());
  assert(deniedPrice.status === 'error' && deniedPrice.code === 'denied');
  // 8. A reader never writes, whatever the policy.
  reset();
  store.getState().setAgentPolicy({ internal: { ...bypass }, external: { ...bypass } });
  asReader();
  for (const ctx of [internal(), external()]) {
    assert.notEqual((await executeAgentTool(equipmentEdit(id, 'Panel R'), ctx)).status, 'applied');
    assert.notEqual((await executeAgentTool(margin(1.5), ctx)).status, 'applied');
    assert.notEqual((await executeAgentTool({ name: 'move_proposal_to_trash', args: { id: project.id } }, ctx)).status, 'applied');
  }
  assert.equal(displayName(), original);
  assert.equal(marginNow(), marginBefore);
  assert.equal(!!proposal()?.isDeleted, false);
  assert.equal(store.getState().agentActivity.length, 0);
  // 9. Tools that the activity log cannot undo keep the confirmation even under bypass.
  reset();
  store.getState().setAgentPolicy({ internal: { ...bypass }, external: { ...bypass } });
  const report = await executeAgentTool({ name: 'add_commercial_report', args: { id: project.id, note: 'Cliente interesado' } }, external());
  assert(report.status === 'pending_confirmation', JSON.stringify(report));
  const clientCreate = await executeAgentTool({ name: 'create_client', args: { name: 'Cliente QA' } }, external());
  assert(clientCreate.status === 'applied', JSON.stringify(clientCreate));
  const clientId = (clientCreate.data as { clientId: string }).clientId;
  const removal = await executeAgentTool({ name: 'delete_client', args: { id: clientId } }, external());
  assert(removal.status === 'pending_confirmation', 'delete_client has no undo entry: keeps confirmation');
  assert(store.getState().clients.some((c) => c.id === clientId));
  // 10. Under confirm nothing changed for the rest: guarded native tools still queue.
  reset();
  store.getState().setAgentPolicy({ external: { ...confirm } });
  assert((await executeAgentTool({ name: 'move_proposal_to_trash', args: { id: project.id } }, external())).status === 'pending_confirmation');
  assert.equal(!!proposal()?.isDeleted, false);
});

await section('AgentClientTools', async () => {
  const p1 = { ...structuredClone(BENCHMARK_PROJECT), id: 'cl-p1', status: 'Draft' as const, syncStatus: 'local_only' as const };
  const p2 = { ...structuredClone(BENCHMARK_PROJECT), id: 'cl-p2', status: 'Final' as const, syncStatus: 'local_only' as const,
    commercial: { status: 'approved' as const, note: '' } };
  store.setState({ workspaceScope: 'local', projects: [p1, p2], activeProjectId: 'none', sessionGeneration: 0, clients: [], clientChanges: {}, clientDeletionQueue: [],
    agentPolicy: DEFAULT_AGENT_POLICY, agentActivity: [], pendingAgentActions: [],
    syncSettings: { ...store.getState().syncSettings, currentUser: null, authToken: null, autoSyncEnabled: false } });
  const ctx = () => ({ source: 'mcp' as const, owner: assistantOwner(), clientLabel: 'claude-code' });
  assert.equal(findAgentTool('create_client')?.kind, 'draft');
  assert.equal(findAgentTool('link_proposal_to_client')?.kind, 'draft');
  assert.equal(findAgentTool('delete_client')?.kind, 'guarded');
  // 1. Create with optional basic info; validation errors are reported.
  const created = await executeAgentTool({ name: 'create_client', args: { name: 'Hotel Caribe SRL', kind: 'empresa', taxId: '1-31-12345-6', phone: '809-555-1010', email: 'compras@hotel.invalid' } }, ctx());
  assert(created.status === 'applied', JSON.stringify(created));
  const clientId = (created.data as { clientId: string }).clientId;
  assert.equal(store.getState().clients.find((c) => c.id === clientId)?.name, 'Hotel Caribe SRL');
  assert.equal((await executeAgentTool({ name: 'create_client', args: { name: 'X', email: 'no-es-correo' } }, ctx())).status, 'error');
  // 2. Link two proposals; the printed client name in the proposal is untouched.
  const printed = project('cl-p1').client.name;
  for (const id of ['cl-p1', 'cl-p2']) assert.equal((await executeAgentTool({ name: 'link_proposal_to_client', args: { proposalId: id, clientId } }, ctx())).status, 'applied');
  assert.equal(project('cl-p1').clientId, clientId);
  assert.equal(project('cl-p1').client.name, printed, 'linking never rewrites the printed client data');
  // 3. Search and detail with the status summary.
  const found = await executeAgentTool({ name: 'search_clients', args: { query: '131123456' } }, ctx());
  assert(found.status === 'ok');
  assert.equal((found.data as any).clients[0].id, clientId);
  assert.equal((found.data as any).clients[0].proposalCount, 2);
  const detail = await executeAgentTool({ name: 'get_client', args: { id: clientId } }, ctx());
  assert(detail.status === 'ok');
  const summary = (detail.data as any).summary;
  assert.equal(summary.total, 2);
  assert.equal(summary.documents.Final, 1);
  assert.equal(summary.decisions.approved, 1);
  assert.equal((detail.data as any).proposals.length, 2);
  assert.equal(detail.cards?.[0].type, 'client');
  // 4. Update; unlink with undo.
  assert.equal((await executeAgentTool({ name: 'update_client', args: { id: clientId, phone: '809-555-2020', notes: 'Prefiere WhatsApp' } }, ctx())).status, 'applied');
  assert.equal(store.getState().clients.find((c) => c.id === clientId)?.phone, '809-555-2020');
  const unlink = await executeAgentTool({ name: 'link_proposal_to_client', args: { proposalId: 'cl-p2', clientId: null } }, ctx());
  assert(unlink.status === 'applied');
  assert.equal(project('cl-p2').clientId, undefined);
  assert.equal(store.getState().undoAgentActivity(unlink.activityId).success, true);
  assert.equal(project('cl-p2').clientId, clientId);
  assert.equal((await executeAgentTool({ name: 'link_proposal_to_client', args: { proposalId: 'cl-p1', clientId: 'ghost' } }, ctx())).status, 'error');
  // 4b. Undo of an unlink is refused once the previous client was deleted.
  const tmp = await executeAgentTool({ name: 'create_client', args: { name: 'Temporal' } }, ctx());
  const tmpId = (tmp as any).data.clientId;
  await executeAgentTool({ name: 'link_proposal_to_client', args: { proposalId: 'cl-p2', clientId: tmpId } }, ctx());
  const tmpUnlink = await executeAgentTool({ name: 'link_proposal_to_client', args: { proposalId: 'cl-p2', clientId: null } }, ctx());
  assert(tmpUnlink.status === 'applied');
  store.getState().deleteClientRecord(tmpId);
  assert.equal(store.getState().undoAgentActivity(tmpUnlink.activityId).success, false);
  assert.equal(project('cl-p2').clientId, undefined, 'no dangling link to a deleted client');
  await executeAgentTool({ name: 'link_proposal_to_client', args: { proposalId: 'cl-p2', clientId } }, ctx());
  // 4c. Search stays within the payload budget with long notes (compact projection).
  for (let i = 0; i < 20; i++) store.getState().createClientRecord({ name: `Cliente ${i}`, notes: 'n'.repeat(3900) });
  const many = await executeAgentTool({ name: 'search_clients', args: {} }, ctx());
  assert(many.status === 'ok', JSON.stringify(many).slice(0, 200));
  assert.equal((many.data as any).clients[0].notes, undefined);
  // 5. Deletion is guarded and unlinks local proposals.
  const removal = await executeAgentTool({ name: 'delete_client', args: { id: clientId } }, ctx());
  assert(removal.status === 'pending_confirmation');
  assert(store.getState().clients.some((c) => c.id === clientId));
  assert.equal(store.getState().confirmAgentAction(removal.actionId).success, true);
  assert(!store.getState().clients.some((c) => c.id === clientId));
  assert.equal(project('cl-p1').clientId, undefined);
  // 6. Readers can search but not create.
  store.setState({ workspaceScope: 'https://qa.invalid|org', syncSettings: { ...store.getState().syncSettings, serverUrl: 'https://qa.invalid', authToken: 'synthetic',
    currentUser: { id: 'r', name: 'Lector', email: 'r@example.invalid', role: 'LECTOR', organizationId: 'org' } as never } });
  assert.equal((await executeAgentTool({ name: 'search_clients', args: {} }, ctx())).status, 'ok');
  assert.equal((await executeAgentTool({ name: 'create_client', args: { name: 'Nuevo' } }, ctx())).status, 'error');
});

await section('AgentDocumentTools', async () => {
  const other = { ...structuredClone(BENCHMARK_PROJECT), id: 'doc-other', status: 'Draft' as const, syncStatus: 'local_only' as const };
  const active = { ...structuredClone(BENCHMARK_PROJECT), id: 'doc-active', status: 'Draft' as const, syncStatus: 'local_only' as const };
  store.setState({ workspaceScope: 'local', projects: [active, other], activeProjectId: active.id, activeView: 'simulator', sessionGeneration: 0,
    agentPolicy: DEFAULT_AGENT_POLICY, agentActivity: [], pendingAgentActions: [],
    syncSettings: { ...store.getState().syncSettings, currentUser: null, authToken: null, autoSyncEnabled: false } });
  const ctx = () => ({ source: 'mcp' as const, owner: assistantOwner(), clientLabel: 'claude-code' });
  assert.equal(findAgentTool('list_document_texts')?.kind, 'read');
  assert.equal(findAgentTool('set_document_text')?.kind, 'draft');
  assert.equal(findAgentTool('save_document_text_to_company_template')?.kind, 'guarded');
  // 1. Listing: keys, labels, resolved text and flags, filterable by section; works without opening the proposal.
  const listed = await executeAgentTool({ name: 'list_document_texts', args: { proposalId: other.id, section: 'quotation' } }, ctx());
  assert(listed.status === 'ok');
  const texts = (listed.data as { texts: { key: string; section: string; text: string; templatable: boolean }[] }).texts;
  assert(texts.some((t) => t.key === 'quotation.warranty.panel' && t.text.length > 0));
  assert(texts.every((t) => t.section === 'quotation'), 'section filter');
  // Long paragraphs are returned complete (no silent truncation before a replace).
  const long = 'Párrafo largo. '.repeat(180).trim();
  await executeAgentTool({ name: 'set_document_text', args: { proposalId: other.id, key: 'aboutUs.intro', text: long } }, ctx());
  const fullIntro = (await executeAgentTool({ name: 'list_document_texts', args: { proposalId: other.id, section: 'aboutUs' } }, ctx()) as any).data.texts.find((t: any) => t.key === 'aboutUs.intro').text;
  assert.equal(fullIntro.length, long.length);
  // 2. The user's example: change the panel warranty text of a proposal that is not open.
  const warranty = await executeAgentTool({ name: 'set_document_text', args: { proposalId: other.id, key: 'quotation.warranty.panel', text: '30 años de **producción lineal**' } }, ctx());
  assert(warranty.status === 'applied', JSON.stringify(warranty));
  const relisted = await executeAgentTool({ name: 'list_document_texts', args: { proposalId: other.id, section: 'quotation' } }, ctx());
  assert.equal((relisted as any).data.texts.find((t: any) => t.key === 'quotation.warranty.panel').text, '30 años de **producción lineal**');
  assert.equal(store.getState().activeProjectId, active.id, 'editing another proposal does not switch the active one');
  // 2b. Transparencia: el registro nombra la propuesta, el texto (etiqueta legible) y antes → después; marca «otra propuesta».
  const entry = store.getState().agentActivity.find((x) => x.id === (warranty as any).activityId)!;
  assert.deepEqual(entry.subject, { proposalId: other.id, label: `${other.client.projectId} · ${other.client.name}`, outsideOpen: true });
  assert.equal(entry.changes.length, 1);
  assert.equal(entry.changes[0].label, 'Garantía de paneles');
  assert(entry.changes[0].value.includes('→') && entry.changes[0].value.includes('«30 años de **producción lineal**»'), entry.changes[0].value);
  const own = await executeAgentTool({ name: 'set_document_text', args: { proposalId: active.id, key: 'quotation.warranty.panel', text: '12 años' } }, ctx());
  assert(own.status === 'applied');
  assert.equal(store.getState().agentActivity.find((x) => x.id === (own as any).activityId)!.subject?.outsideOpen, false, 'la propuesta abierta no se marca como otra');
  // 2c. Con el panel (dashboard) activeProjectId conserva la última propuesta visitada, pero no hay ninguna abierta.
  store.setState({ activeView: 'dashboard' });
  const viaDashboard = await executeAgentTool({ name: 'set_document_text', args: { proposalId: active.id, key: 'quotation.warranty.panel', text: '15 años' } }, ctx());
  assert(viaDashboard.status === 'applied');
  assert.equal(store.getState().agentActivity.find((x) => x.id === (viaDashboard as any).activityId)!.subject?.outsideOpen, true, 'en dashboard ninguna propuesta cuenta como abierta');
  store.setState({ activeView: 'simulator' });
  // 3. The client phone is mirrored into the printed client data.
  const phone = await executeAgentTool({ name: 'set_document_text', args: { proposalId: other.id, key: 'client.phone', text: '809-555-7777' } }, ctx());
  assert(phone.status === 'applied');
  assert.equal(project(other.id).client.contactPhone, '809-555-7777');
  // 4. Undo restores the previous text; reset returns to the default.
  assert.equal(store.getState().undoAgentActivity(phone.activityId).success, true);
  assert.notEqual(project(other.id).client.contactPhone, '809-555-7777');
  const reset = await executeAgentTool({ name: 'reset_document_text', args: { proposalId: other.id, key: 'quotation.warranty.panel' } }, ctx());
  assert(reset.status === 'applied');
  const afterReset = await executeAgentTool({ name: 'list_document_texts', args: { proposalId: other.id, section: 'quotation' } }, ctx());
  assert.equal((afterReset as any).data.texts.find((t: any) => t.key === 'quotation.warranty.panel').isCustomized, false);
  // 5. Unknown keys and HTML are handled safely.
  assert.equal((await executeAgentTool({ name: 'set_document_text', args: { proposalId: other.id, key: 'nope.key', text: 'x' } }, ctx())).status, 'error');
  await executeAgentTool({ name: 'set_document_text', args: { proposalId: other.id, key: 'aboutUs.intro', text: '<script>x</script> Hola' } }, ctx());
  const intro = (await executeAgentTool({ name: 'list_document_texts', args: { proposalId: other.id, section: 'aboutUs' } }, ctx()) as any).data.texts.find((t: any) => t.key === 'aboutUs.intro').text;
  assert(!renderRichTextHtml(intro).includes('<script'), 'markup is stored as text and escaped when rendered');
  // 6. Layout: hide sections and change theme; invalid ids are rejected.
  const layout = await executeAgentTool({ name: 'set_document_layout', args: { proposalId: other.id, hiddenSections: ['costMatrix', 'roi'], themeId: 'navy', showHeadersFooters: false } }, ctx());
  assert(layout.status === 'applied', JSON.stringify(layout));
  assert.equal(resolveSectionVisibility(project(other.id).customization?.layout).roi, false);
  assert.equal(resolveSectionVisibility(project(other.id).customization?.layout).costMatrix, false);
  // An explicit "visible" override (cost matrix shown in the editor) is cleared when an agent hides it.
  await executeAgentTool({ name: 'set_document_layout', args: { proposalId: other.id, visibleSections: ['costMatrix'] } }, ctx());
  assert.equal(resolveSectionVisibility(project(other.id).customization?.layout).costMatrix, true);
  await executeAgentTool({ name: 'set_document_layout', args: { proposalId: other.id, hiddenSections: ['costMatrix'] } }, ctx());
  assert.equal(resolveSectionVisibility(project(other.id).customization?.layout).costMatrix, false, 'confidential costs stay hidden');
  assert.equal(project(other.id).customization?.layout?.themeId, 'navy');
  assert.equal((await executeAgentTool({ name: 'set_document_layout', args: { proposalId: other.id, hiddenSections: ['bogus'] } }, ctx())).status, 'error');
  assert.equal((await executeAgentTool({ name: 'set_document_layout', args: { proposalId: other.id, themeId: 'bogus' } }, ctx())).status, 'error');
  // 7. Company template saving needs confirmation and the proposal open.
  assert.equal((await executeAgentTool({ name: 'save_document_text_to_company_template', args: { proposalId: other.id, keys: ['quotation.warranty.panel'] } }, ctx())).status, 'error');
  const template = await executeAgentTool({ name: 'save_document_text_to_company_template', args: { proposalId: active.id, keys: ['quotation.warranty.panel'] } }, ctx());
  assert(template.status === 'pending_confirmation' || template.status === 'error');
  // 8. Trashed proposals are read-only.
  store.getState().moveToTrash(other.id);
  assert.equal((await executeAgentTool({ name: 'set_document_text', args: { proposalId: other.id, key: 'quotation.warranty.panel', text: 'x' } }, ctx())).status, 'error');
});

await section('AgentLivePolicy', async () => {
  const project = { ...structuredClone(BENCHMARK_PROJECT), id: 'live-p', status: 'Draft' as const, syncStatus: 'local_only' as const,
    customization: { ...structuredClone(BENCHMARK_PROJECT.customization), attachedPdfs: [] } };
  const reset = () => store.setState({
    appAssistantEnabled: true, workspaceScope: 'local', projects: [structuredClone(project)], activeProjectId: 'other', sessionGeneration: 0,
    equipmentCatalog: structuredClone(DEFAULT_EQUIPMENT_CATALOG), deletedEquipmentIds: [], equipmentConflicts: {}, agentPolicy: structuredClone(DEFAULT_AGENT_POLICY),
    agentActivity: [], pendingAgentActions: [], syncSettings: { ...store.getState().syncSettings, currentUser: null, authToken: null, autoSyncEnabled: false },
  });
  const ctx = (source: 'mcp' | 'app-assistant') => ({ source, owner: assistantOwner(), clientLabel: 'codex' });
  const policy = (key: 'external' | 'internal', draft: 'allow' | 'confirm' | 'deny', guarded: 'allow' | 'confirm' | 'deny') =>
    store.getState().setAgentPolicy({ [key]: { read: 'allow', draft, guarded } });
  const doc = new jsPDF(); doc.text('Plano', 10, 10);
  const base64 = Buffer.from(doc.output('arraybuffer')).toString('base64');
  const attach = { name: 'attach_file_to_proposal', args: { proposalId: project.id, fileName: 'plano.pdf', contentBase64: base64 } };
  const attachments = () => store.getState().projects.find((p) => p.id === project.id)!.customization?.attachedPdfs ?? [];
  const trashed = () => !!store.getState().projects.find((p) => p.id === project.id)?.isDeleted;
  // The page count is the await in attach_file_to_proposal: hold it on a promise we control.
  const realCount = PDFMergeService.getPdfPageCount;
  let release: (() => void) | undefined;
  PDFMergeService.getPdfPageCount = (async (bytes: ArrayBuffer) => {
    await new Promise<void>((resolve) => { release = resolve; });
    return realCount.call(PDFMergeService, bytes);
  }) as typeof PDFMergeService.getPdfPageCount;
  const inFlight = async (call: { name: string; args: Record<string, unknown> }, source: 'mcp' | 'app-assistant', change: () => void) => {
    release = undefined as (() => void) | undefined;
    const pending = executeAgentTool(call, ctx(source));
    change(); // synchronous: the registry is still suspended at its first await, even for handlers that resolve at once
    await new Promise((resolve) => setTimeout(resolve, 0));
    (release as (() => void) | undefined)?.();
    return pending;
  };
  try {
    // 1. draft allow -> deny while the handler awaits: rejected, nothing applied, no activity.
    reset(); policy('external', 'allow', 'confirm');
    const denied = await inFlight(attach, 'mcp', () => policy('external', 'deny', 'confirm'));
    assert(denied.status === 'error' && denied.code === 'denied', JSON.stringify(denied));
    assert.equal(attachments().length, 0);
    assert.equal(store.getState().agentActivity.length, 0);
    assert.equal(store.getState().pendingAgentActions.length, 0);
    // 2. draft allow -> confirm: a pending confirmation instead of an automatic write.
    reset(); policy('external', 'allow', 'confirm');
    const queued = await inFlight(attach, 'mcp', () => policy('external', 'confirm', 'confirm'));
    assert(queued.status === 'pending_confirmation', JSON.stringify(queued));
    assert.equal(attachments().length, 0);
    assert.equal(store.getState().agentActivity.length, 0);
    assert.equal(store.getState().pendingAgentActions.length, 1);
    // 3. The internal source is independent: external changes do not affect an internal in-flight call.
    reset(); policy('internal', 'allow', 'confirm');
    const internal = await inFlight(attach, 'app-assistant', () => policy('external', 'deny', 'deny'));
    assert(internal.status === 'applied', JSON.stringify(internal));
    assert.equal(attachments().length, 1);
    // 4. The account loses write access in flight: nothing is written.
    reset(); policy('external', 'allow', 'confirm');
    const lost = await inFlight(attach, 'mcp', () => store.setState({ workspaceScope: 'https://qa.invalid|org', syncSettings: { ...store.getState().syncSettings, serverUrl: 'https://qa.invalid', authToken: 'synthetic',
      currentUser: { id: 'r', name: 'Lector', email: 'r@example.invalid', role: 'LECTOR', organizationId: 'org' } as any } }));
    assert.notEqual(lost.status, 'applied', JSON.stringify(lost));
    assert.equal(attachments().length, 0);
    // 5. Guarded bypass (allow) changed to confirm / deny in flight (sync handlers still await in the registry).
    const trash = { name: 'move_proposal_to_trash', args: { id: project.id } };
    reset(); policy('external', 'allow', 'allow');
    const asks = await inFlight(trash, 'mcp', () => policy('external', 'allow', 'confirm'));
    assert(asks.status === 'pending_confirmation', JSON.stringify(asks));
    assert.equal(trashed(), false);
    reset(); policy('external', 'allow', 'allow');
    const refused = await inFlight(trash, 'mcp', () => policy('external', 'allow', 'deny'));
    assert(refused.status === 'error' && refused.code === 'denied', JSON.stringify(refused));
    assert.equal(trashed(), false);
    assert.equal(store.getState().agentActivity.length, 0);
    // 6. Unchanged policy still behaves as before (allow applies, guarded bypass applies).
    reset(); policy('external', 'allow', 'allow');
    assert((await inFlight(attach, 'mcp', () => undefined)).status === 'applied');
    assert((await inFlight(trash, 'mcp', () => undefined)).status === 'applied');
    assert.equal(trashed(), true);
  } finally {
    PDFMergeService.getPdfPageCount = realCount;
  }
});

await section('AgentPermissions', async () => {
  const project = { ...structuredClone(BENCHMARK_PROJECT), id: 'agent-perm', syncStatus: 'local_only' as const };
  const reset = () => store.setState({
    appAssistantEnabled: true, workspaceScope: 'local', projects: [structuredClone(project)], activeProjectId: project.id, activeView: 'simulator',
    equipmentCatalog: structuredClone(DEFAULT_EQUIPMENT_CATALOG), deletedEquipmentIds: [], equipmentConflicts: {}, sessionGeneration: 0, agentPolicy: DEFAULT_AGENT_POLICY,
    agentActivity: [], pendingAgentActions: [], syncSettings: { ...store.getState().syncSettings, currentUser: null, authToken: null, autoSyncEnabled: false },
  });
  reset();
  const coverage = (value: number) => ({ name: 'propose_project_update', args: { id: project.id, title: `Cobertura ${value}`, edits: [{ section: 'rates', field: 'targetCoveragePct', valueJson: String(value) }] } });
  const internal = () => ({ source: 'app-assistant' as const, owner: assistantOwner() });
  const external = () => ({ source: 'mcp' as const, owner: assistantOwner(), clientLabel: 'claude-code' });
  // 1. Defaults follow the user's decision: reads free, drafts applied with undo, guarded changes confirmed. Guarded is bypassed only by an explicit choice.
  assert.deepEqual(DEFAULT_AGENT_POLICY.internal, { read: 'allow', draft: 'allow', guarded: 'confirm' });
  assert.deepEqual(DEFAULT_AGENT_POLICY.external, { read: 'allow', draft: 'allow', guarded: 'confirm' });
  assert.equal(normalizeAgentPolicy({ external: { read: 'allow', draft: 'allow', guarded: 'allow' } } as any).external.guarded, 'allow', 'bypass is a valid persisted choice');
  assert.equal(normalizeAgentPolicy(undefined).internal.draft, 'allow');
  // 2. Draft tool applies immediately and is recorded with an undo entry.
  const applied = await executeAgentTool(coverage(90), external());
  assert(applied.status === 'applied', JSON.stringify(applied));
  assert.equal(store.getState().getActiveProject().rates.targetCoveragePct, 90);
  const entry = store.getState().agentActivity[0];
  assert.equal(entry.id, applied.activityId);
  assert.equal(entry.source, 'mcp');
  assert.equal(entry.clientLabel, 'claude-code');
  assert.equal(entry.status, 'applied');
  // 3. Undo restores the touched sections; a second undo is refused.
  assert.equal(store.getState().undoAgentActivity(entry.id).success, true);
  assert.notEqual(store.getState().getActiveProject().rates.targetCoveragePct, 90);
  assert.equal(store.getState().agentActivity[0].status, 'undone');
  assert.equal(store.getState().undoAgentActivity(entry.id).success, false);
  // 4. Undo is refused when the proposal changed afterwards (points to version history instead).
  const again = await executeAgentTool(coverage(85), internal());
  assert(again.status === 'applied');
  store.getState().updateRates({ targetCoveragePct: 70 });
  const refused = store.getState().undoAgentActivity(again.activityId);
  assert.equal(refused.success, false);
  assert.match(refused.error || '', /historial/);
  assert.equal(store.getState().getActiveProject().rates.targetCoveragePct, 70);
  // 5. Draft policy "confirm" → pending; confirming applies and records; rejecting does nothing.
  store.getState().setAgentPolicy({ external: { read: 'allow', draft: 'confirm', guarded: 'confirm' } });
  const pending = await executeAgentTool(coverage(60), external());
  assert(pending.status === 'pending_confirmation');
  assert.equal(store.getState().getActiveProject().rates.targetCoveragePct, 70, 'pending never mutates');
  assert.equal(store.getState().pendingAgentActions[0].status, 'pending');
  const confirmed = store.getState().confirmAgentAction(pending.actionId);
  assert.equal(confirmed.success, true);
  assert.equal(store.getState().getActiveProject().rates.targetCoveragePct, 60);
  assert.equal(store.getState().pendingAgentActions.find((a) => a.id === pending.actionId)?.status, 'applied');
  const pending2 = await executeAgentTool(coverage(55), external());
  assert(pending2.status === 'pending_confirmation');
  store.getState().rejectAgentAction(pending2.actionId);
  assert.equal(store.getState().getActiveProject().rates.targetCoveragePct, 60);
  assert.equal(store.getState().confirmAgentAction(pending2.actionId).success, false, 'rejected plans cannot be confirmed later');
  // 6. Status tool lets an external agent learn the decision.
  const status = await executeAgentTool({ name: 'get_agent_action_status', args: { actionId: pending.actionId } }, external());
  assert(status.status === 'ok');
  assert.equal((status.data as { status: string }).status, 'applied');
  // 7. Guarded tools always wait for confirmation, even from the internal assistant.
  const panel = store.getState().equipmentCatalog.find((e) => e.type === 'panel')!;
  const guarded = await executeAgentTool({ name: 'propose_equipment_update', args: { id: panel.id, edits: [{ section: 'equipment', field: 'displayName', valueJson: '"Panel QA"' }] } }, internal());
  assert(guarded.status === 'pending_confirmation');
  assert.notEqual(store.getState().equipmentCatalog.find((e) => e.id === panel.id)?.displayName, 'Panel QA');
  assert.equal(store.getState().confirmAgentAction(guarded.actionId).success, true);
  assert.equal(store.getState().equipmentCatalog.find((e) => e.id === panel.id)?.displayName, 'Panel QA');
  const equipmentEntry = store.getState().agentActivity[0];
  assert.equal(equipmentEntry.targetType, 'equipment');
  assert.equal(store.getState().undoAgentActivity(equipmentEntry.id).success, true);
  assert.equal(store.getState().equipmentCatalog.find((e) => e.id === panel.id)?.displayName, panel.displayName);
  // 8. Deny blocks the tool kind entirely.
  store.getState().setAgentPolicy({ external: { read: 'deny', draft: 'deny', guarded: 'deny' } });
  const denied = await executeAgentTool({ name: 'search_projects', args: {} }, external());
  assert(denied.status === 'error' && denied.code === 'denied');
  assert.equal((await executeAgentTool({ name: 'search_projects', args: {} }, internal())).status, 'ok', 'policies are per source');
  // 9. Readers never mutate, whatever the policy.
  reset();
  store.setState({ workspaceScope: 'https://qa.invalid|org', syncSettings: { ...store.getState().syncSettings, serverUrl: 'https://qa.invalid', authToken: 'synthetic',
    currentUser: { id: 'r', name: 'Lector', email: 'r@example.invalid', role: 'LECTOR', organizationId: 'org' } as any } });
  const reader = await executeAgentTool(coverage(50), internal());
  assert.equal(reader.status, 'error');
  // 10. Persistence: policy is device-level; activity belongs to the workspace and is capped.
  reset();
  for (let i = 0; i < 305; i++) store.getState().recordAgentActivity({ source: 'app-assistant', tool: 'x', kind: 'draft', targetType: 'project', targetId: 'p', title: `#${i}`, changes: [] });
  assert.equal(store.getState().agentActivity.length, 300);
  assert.equal(store.getState().agentActivity[0].title, '#304', 'newest first');
  const persisted = serializeSimulationStore(store.getState());
  assert.deepEqual(persisted.agentPolicy, store.getState().agentPolicy);
  assert.equal(persisted.agentActivity.length, 300);
  assert.equal(captureWorkspace(store.getState()).agentActivity?.length, 300);
  assert.deepEqual(emptyWorkspace().agentActivity, []);
  assert.equal((persisted as Record<string, unknown>).pendingAgentActions, undefined, 'pending plans are never persisted');
  // 11. Undo revalidates today's permissions: a reader keeps "Deshacer" visible but cannot use it.
  reset();
  const readerUndo = await executeAgentTool(coverage(77), internal());
  assert(readerUndo.status === 'applied');
  store.setState({ workspaceScope: 'https://qa.invalid|org', syncSettings: { ...store.getState().syncSettings, serverUrl: 'https://qa.invalid', authToken: 'synthetic',
    currentUser: { id: 'r', name: 'Lector', email: 'r@example.invalid', role: 'LECTOR', organizationId: 'org' } as any } });
  assert.equal(store.getState().undoAgentActivity(readerUndo.activityId).success, false);
  assert.equal(store.getState().agentActivity[0].status, 'applied', 'activity unchanged when permission is denied');
  assert.equal(store.getState().getActiveProject().rates.targetCoveragePct, 77);
  // 12. Undo survives JSON persistence when the agent filled a previously absent field.
  reset();
  const bare = store.getState().equipmentCatalog.find((e) => e.type === 'panel')!;
  store.getState().updateEquipmentItem(bare.id, { cellType: undefined });
  const filled = await executeAgentTool({ name: 'propose_equipment_update', args: { id: bare.id, edits: [{ section: 'equipment', field: 'cellType', valueJson: '"N-Type"' }] } }, internal());
  assert(filled.status === 'pending_confirmation');
  assert.equal(store.getState().confirmAgentAction(filled.actionId).success, true);
  store.setState({ agentActivity: JSON.parse(JSON.stringify(store.getState().agentActivity)) });
  assert.equal(store.getState().undoAgentActivity(store.getState().agentActivity[0].id).success, true);
  assert.equal(store.getState().equipmentCatalog.find((e) => e.id === bare.id)?.cellType, undefined);
  // 13. Evicted or unknown plans cannot be confirmed (no direct-apply fallback).
  assert.equal(store.getState().confirmAgentAction('evicted-plan').success, false);
  // 14. External agents work with the general assistant switched off, including confirmation.
  reset();
  store.setState({ appAssistantEnabled: false });
  const offRead = await executeAgentTool({ name: 'search_projects', args: {} }, external());
  assert.equal(offRead.status, 'ok');
  const offEdit = await executeAgentTool(coverage(66), external());
  assert(offEdit.status === 'applied', JSON.stringify(offEdit));
  store.getState().setAgentPolicy({ external: { read: 'allow', draft: 'confirm', guarded: 'confirm' } });
  const offPending = await executeAgentTool(coverage(64), external());
  assert(offPending.status === 'pending_confirmation');
  assert.equal(store.getState().confirmAgentAction(offPending.actionId).success, true);
  assert.equal(store.getState().getActiveProject().rates.targetCoveragePct, 64);
  assert.equal((await executeAgentTool({ name: 'search_projects', args: {} }, internal())).status, 'error', 'the in-app assistant still honours its switch');
  // 15. (Un fallo del modelo tras un cambio aplicado conserva el cambio y su deshacer: lo cubre testAssistantLoop sobre el bucle nuevo.)
  // 16. Pricing edits of a proposal are "guarded": they wait for confirmation even when drafts apply freely.
  reset();
  const margin = await executeAgentTool({ name: 'propose_project_update', args: { id: project.id, title: 'Margen 35%', edits: [{ section: 'specs', field: 'saleMarginMultiplier', valueJson: '1.35' }] } }, external());
  assert(margin.status === 'pending_confirmation', JSON.stringify(margin));
  assert.notEqual(store.getState().getActiveProject().specs.saleMarginMultiplier, 1.35);
  const mixed = await executeAgentTool({ name: 'propose_project_update', args: { id: project.id, edits: [
    { section: 'rates', field: 'targetCoveragePct', valueJson: '88' }, { section: 'financials', field: 'customDiscounts', valueJson: '[{"id":"d1","description":"Cortesía","type":"percentage","value":5,"target":"general"}]' }] } }, external());
  assert(mixed.status === 'pending_confirmation', 'a mixed plan with pricing waits as a whole');
  const coverageOnly = await executeAgentTool(coverage(87), external());
  assert.equal(coverageOnly.status, 'applied', 'non-pricing edits keep the drafts-free policy');
  store.getState().setAgentPolicy({ external: { read: 'allow', draft: 'allow', guarded: 'deny' } });
  assert.equal((await executeAgentTool({ name: 'propose_project_update', args: { id: project.id, edits: [{ section: 'specs', field: 'saleMarginMultiplier', valueJson: '1.4' }] } }, external())).status, 'error', 'blocked sensitive changes stay blocked');
  // 17. Undo on a 2.6.0 proposal (no group arrays) restores the original equipment without keeping new group data.
  reset();
  const legacyProject = store.getState().getActiveProject();
  // Una propuesta 2.6.0 sin grupos solo existe en el formato heredado (espejo): se instala directo en el estado, no por una edición (que migra).
  store.setState({ projects: store.getState().projects.map((p) => (p.id === legacyProject.id ? { ...p, specs: { ...BENCHMARK_LEGACY_SPECS } } : p)) });
  const legacyBefore: LegacyProjectSpecs = store.getState().getActiveProject().specs;
  assert.equal(legacyBefore.panels, undefined);
  const altPanel = store.getState().equipmentCatalog.filter((e) => e.type === 'panel').at(-1)!;
  const replace = await executeAgentTool({ name: 'propose_project_update', args: { id: legacyProject.id, edits: [{ section: 'specs', field: 'panels', valueJson: JSON.stringify([{ id: altPanel.id, count: 20, unitPriceUSD: 100 }]) }] } }, internal());
  assert(replace.status === 'pending_confirmation', 'equipment groups carry prices: confirmation required');
  assert.equal(store.getState().confirmAgentAction(replace.actionId).success, true);
  const replacedEntry = store.getState().agentActivity[0];
  assert.equal(store.getState().undoAgentActivity(replacedEntry.id).success, true);
  const restoredSpecs: LegacyProjectSpecs = store.getState().getActiveProject().specs;
  assert.equal(restoredSpecs.panelBrandModel, legacyBefore.panelBrandModel);
  assert.equal(restoredSpecs.panelCount, legacyBefore.panelCount);
  assert(!restoredSpecs.panels?.some((g) => g.id === altPanel.id), 'no replacement group survives the undo');
  // 18. A direct_watt proposal never switches mode as a side effect: unrelated edits keep it, mode/price-basis edits are guarded.
  const setDirectWatt = () => {
    reset();
    store.getState().updateProjectById(project.id, (p) => ({ specs: { ...p.specs, pricingMode: 'direct_watt', isDetailed: true } }));
  };
  const specsOf = () => store.getState().getActiveProject().specs;
  const losses = (value: number) => ({ name: 'propose_project_update', args: { id: project.id, title: 'Pérdidas', edits: [{ section: 'specs', field: 'systemLosses', valueJson: String(value) }] } });
  setDirectWatt();
  store.getState().setAgentPolicy({ external: { read: 'allow', draft: 'allow', guarded: 'deny' } });
  const lossesDenied = await executeAgentTool(losses(15), external());
  assert.equal(lossesDenied.status, 'applied', 'system losses are a plain draft edit');
  assert.equal(specsOf().systemLosses, 15);
  assert.equal(specsOf().pricingMode, 'direct_watt', 'guarded: deny: the pricing mode must not change');
  assert.equal(specsOf().isDetailed, true);
  setDirectWatt();
  store.getState().setAgentPolicy({ external: { read: 'allow', draft: 'allow', guarded: 'confirm' } });
  const lossesConfirm = await executeAgentTool(losses(14), external());
  assert.equal(lossesConfirm.status, 'applied');
  assert.equal(specsOf().pricingMode, 'direct_watt');
  // Mode fields are not agent-editable at all (whitelist), and the price basis is guarded.
  for (const [field, valueJson] of [['pricingMode', '"cost_matrix"'], ['isDetailed', 'false'], ['directPriceSurplusTarget', '"labor"'], ['pricePerWattUSD', '1.2']] as const) {
    setDirectWatt();
    const rejected = await executeAgentTool({ name: 'propose_project_update', args: { id: project.id, edits: [{ section: 'specs', field, valueJson }] } }, external());
    assert.equal(rejected.status, 'error', `${field} cannot be edited by agents`);
    assert.equal(specsOf().pricingMode, 'direct_watt');
  }
  setDirectWatt();
  const rate = { name: 'propose_project_update', args: { id: project.id, edits: [{ section: 'specs', field: 'dopExchangeRate', valueJson: '61' }] } };
  store.getState().setAgentPolicy({ external: { read: 'allow', draft: 'allow', guarded: 'deny' } });
  assert.equal((await executeAgentTool(rate, external())).status, 'error', 'dopExchangeRate is blocked with guarded: deny');
  store.getState().setAgentPolicy({ external: { read: 'allow', draft: 'allow', guarded: 'confirm' } });
  assert.equal((await executeAgentTool(rate, external())).status, 'pending_confirmation');
  assert.equal(specsOf().pricingMode, 'direct_watt');
  for (const [section, field, valueJson] of [['specs', 'panelPowerW', '600'], ['specs', 'panelCount', '30'], ['specs', 'inverterCount', '2'], ['specs', 'batteryCount', '2'], ['financials', 'applyITBISExemption', 'false'], ['financials', 'applyLey5707', 'false'], ['rates', 'usdExchangeRate', '61']] as const) {
    reset();
    const outcome = await executeAgentTool({ name: 'propose_project_update', args: { id: project.id, edits: [{ section, field, valueJson }] } }, external());
    assert.equal(outcome.status, 'pending_confirmation', `${field} changes the contract price: confirmation required`);
  }
});

await section('AgentModulePermissions', async () => {
  // P6 (ADR 0016): el registro compartido (MCP local y asistente) ofrece y ejecuta cada herramienta por módulo y nivel; las
  // declaraciones congeladas no cambian: solo se filtra qué se anuncia.
  const project = { ...structuredClone(BENCHMARK_PROJECT), id: 'mod-perm', syncStatus: 'local_only' as const };
  const reset = () => store.setState({
    appAssistantEnabled: true, workspaceScope: 'local', projects: [structuredClone(project)], activeProjectId: project.id, activeView: 'simulator',
    equipmentCatalog: structuredClone(DEFAULT_EQUIPMENT_CATALOG), deletedEquipmentIds: [], equipmentConflicts: {}, sessionGeneration: 0, agentPolicy: DEFAULT_AGENT_POLICY,
    agentActivity: [], pendingAgentActions: [], clients: [], syncSettings: { ...store.getState().syncSettings, currentUser: null, authToken: null, autoSyncEnabled: false },
  });
  const as = (role: string, permissions?: Partial<ModulePermissions>) => store.setState((st) => ({
    workspaceScope: featureScope('https://qa.invalid', 'org'),
    projects: st.projects.map((p) => ({ ...p, organizationId: 'org', syncServerUrl: 'https://qa.invalid' })),
    equipmentCatalog: st.equipmentCatalog.map((e) => ({ ...e, organizationId: 'org', syncServerUrl: 'https://qa.invalid' })),
    syncSettings: { ...st.syncSettings, serverUrl: 'https://qa.invalid', authToken: 'synthetic',
      currentUser: { id: `u-${role}`, name: role, email: 'qa@example.invalid', role, organizationId: 'org', ...(permissions ? { permissions: { ...ROLE_MODULE_DEFAULTS.EDITOR, ...permissions } } : {}) } as never },
  }));
  const ctx = () => ({ source: 'mcp' as const, owner: assistantOwner(), clientLabel: 'claude-code' });
  const mcpNames = () => listAgentTools('mcp').map((d) => d.name);
  const everything = AGENT_TOOL_DEFINITIONS.filter((d) => d.surfaces.includes('mcp')).map((d) => d.name);
  const panel = () => store.getState().equipmentCatalog.find((e) => e.type === 'panel')!;
  const rename = (name: string) => ({ name: 'propose_equipment_update', args: { id: panel().id, edits: [{ section: 'equipment', field: 'displayName', valueJson: JSON.stringify(name) }] } });
  // 1. Modo local, EDITOR y ADMIN: la lista de siempre, con las mismas declaraciones (nada se reescribe).
  reset();
  assert.deepEqual(mcpNames(), everything);
  for (const definition of listAgentTools('mcp')) {
    const frozen = findAgentTool(definition.name)!;
    assert.equal(definition.inputSchema, frozen.inputSchema, `${definition.name}: mismo esquema`);
    assert.equal(definition.kind, frozen.kind);
  }
  for (const role of ['EDITOR', 'ADMIN']) { reset(); as(role); assert.deepEqual(mcpNames(), everything, role); }
  // 2. CATALOGO: catálogo y tarifas; nada de propuestas ni clientes.
  reset(); as('CATALOGO');
  for (const name of mcpNames()) assert.ok(['catalog', 'tariffs', null].includes(agentToolPermission(name)!.module), `CATALOGO no ve ${name}`);
  for (const name of ['search_equipment', 'get_equipment', 'list_supplier_offers', 'get_price_history', 'audit_catalog', 'propose_equipment_update', 'update_supplier_price', 'get_tariffs'])
    assert.ok(mcpNames().includes(name), `CATALOGO ve ${name}`);
  const denied = await executeAgentTool({ name: 'search_projects', args: {} }, ctx());
  assert(denied.status === 'error');
  assert.equal(denied.code, 'module_forbidden');
  assert.match(denied.message, /Propuestas/);
  assert.equal((await executeAgentTool({ name: 'search_clients', args: {} }, ctx())).status, 'error');
  const catalogEdit = await executeAgentTool(rename('Panel catálogo'), ctx());
  // La capa de agentes lo deja pasar; las guardas del store por módulo llegan con la fase P4.
  assert.equal(catalogEdit.status, 'pending_confirmation', 'CATALOGO edita el catálogo');
  // 3. LECTOR: solo lectura.
  reset(); as('LECTOR');
  for (const name of mcpNames()) assert.equal(agentToolPermission(name)!.level, 'view', `LECTOR no ve ${name}`);
  assert.ok(mcpNames().includes('search_projects') && mcpNames().includes('search_equipment'));
  // 4. Excepción por cuenta: Clientes en Sin acceso oculta el directorio y el enlace; Catálogo en Ver, sus escrituras.
  reset(); as('EDITOR', { clients: 'none' });
  for (const name of ['search_clients', 'get_client', 'create_client', 'update_client', 'delete_client', 'link_proposal_to_client']) assert.ok(!mcpNames().includes(name), name);
  assert.ok(mcpNames().includes('propose_project_update'));
  reset(); as('EDITOR', { catalog: 'view' });
  assert.ok(!mcpNames().includes('propose_equipment_update') && !mcpNames().includes('update_supplier_price'));
  assert.ok(mcpNames().includes('search_equipment') && mcpNames().includes('create_proposal'));
  const catalogDenied = await executeAgentTool(rename('X'), ctx());
  assert(catalogDenied.status === 'error');
  assert.equal(catalogDenied.code, 'module_forbidden');
  assert.match(catalogDenied.message, /no tiene acceso de «Editar» en Catálogo y proveedores/);
  // 5. Re-chequeo al confirmar: la acción preparada con Editar no se aplica si la cuenta pasó a Ver.
  reset(); as('EDITOR');
  const queued = await executeAgentTool(rename('Panel en cola'), ctx());
  assert.equal(queued.status, 'pending_confirmation');
  as('EDITOR', { catalog: 'view' });
  assert.equal(store.getState().confirmAgentAction((queued as { actionId: string }).actionId).success, false);
  assert.notEqual(panel().displayName, 'Panel en cola');
  // 6. Propuesta en papelera o bloqueada: código y mensaje de authorizeProposal.
  reset(); as('EDITOR');
  store.setState((st) => ({ projects: st.projects.map((p) => ({ ...p, isDeleted: true })) }));
  const trashed = await executeAgentTool({ name: 'set_document_texts', args: { proposalId: project.id, texts: [{ key: 'cover.title', text: 'X' }] } }, ctx());
  assert(trashed.status === 'error');
  assert.equal(trashed.code, 'proposal_trashed');
  store.setState((st) => ({ projects: st.projects.map((p) => ({ ...p, isDeleted: false, lock: { lockedAt: '2026-12-16T00:00:00.000Z', lockedById: 'a', lockedByName: 'Admin' } })) }));
  const locked = await executeAgentTool({ name: 'set_proposal_status', args: { id: project.id, status: 'Final' } }, ctx());
  assert(locked.status === 'error');
  assert.equal(locked.code, 'proposal_locked');
  assert.equal((await executeAgentTool({ name: 'set_commercial_status', args: { id: project.id, status: 'approved' } }, ctx())).status, 'pending_confirmation');
  // Bloqueo al confirmar: la acción preparada antes del bloqueo no pasa.
  store.setState((st) => ({ projects: st.projects.map((p) => ({ ...p, lock: undefined })) }));
  const beforeLock = await executeAgentTool({ name: 'set_proposal_status', args: { id: project.id, status: 'Final' } }, ctx());
  assert.equal(beforeLock.status, 'pending_confirmation');
  store.setState((st) => ({ projects: st.projects.map((p) => ({ ...p, lock: { lockedAt: '2026-12-16T00:00:00.000Z', lockedById: 'a', lockedByName: 'Admin' } })) }));
  const lockedConfirm = store.getState().confirmAgentAction((beforeLock as { actionId: string }).actionId);
  assert.equal(lockedConfirm.success, false);
  assert.match(lockedConfirm.error ?? '', /bloqueada/);
});

await section('AgentProposalTools', async () => {
  const catalog = structuredClone(DEFAULT_EQUIPMENT_CATALOG);
  const panel = catalog.find((e) => e.type === 'panel')!;
  const inverter = catalog.find((e) => e.type === 'inverter')!;
  panel.supplierPrices = [
    { id: 'sp-cheap-oos', supplierName: 'A', priceUSD: 80, stockStatus: 'out_of_stock', updatedAt: '2026-10-01T00:00:00.000Z' },
    { id: 'sp-instock', supplierName: 'B', priceUSD: 95, stockStatus: 'in_stock', updatedAt: '2026-10-01T00:00:00.000Z' },
  ];
  inverter.supplierPrices = [{ id: 'sp-inv', supplierName: 'B', priceUSD: 1400, stockStatus: 'in_stock', updatedAt: '2026-10-01T00:00:00.000Z' }];
  const existing = { ...structuredClone(BENCHMARK_PROJECT), id: 'tools-existing', status: 'Draft' as const, syncStatus: 'local_only' as const };
  store.setState({
    appAssistantEnabled: true, workspaceScope: 'local', projects: [existing], activeProjectId: existing.id, activeView: 'dashboard', equipmentCatalog: catalog,
    deletedEquipmentIds: [], equipmentConflicts: {}, sessionGeneration: 0, agentPolicy: DEFAULT_AGENT_POLICY, agentActivity: [], pendingAgentActions: [],
    syncSettings: { ...store.getState().syncSettings, currentUser: null, authToken: null, autoSyncEnabled: false },
  });
  const ctx = () => ({ source: 'mcp' as const, owner: assistantOwner(), clientLabel: 'codex' });
  // 1. Kinds follow the permission decision.
  assert.equal(findAgentTool('create_proposal')?.kind, 'draft');
  assert.equal(findAgentTool('duplicate_proposal')?.kind, 'draft');
  for (const name of ['set_proposal_status', 'set_commercial_status', 'add_commercial_report', 'move_proposal_to_trash', 'update_supplier_price'])
    assert.equal(findAgentTool(name)?.kind, 'guarded', `${name} needs confirmation`);
  assert.equal(findAgentTool('audit_catalog')?.kind, 'read');
  // 2. create_proposal: catalog mode, real ids, supplier prices (in-stock preferred), no navigation, undo = trash.
  const created = await executeAgentTool({ name: 'create_proposal', args: {
    clientName: 'Cliente MCP', province: 'Santiago', distributor: 'EDENORTE', tariffCode: 'BTS1', averageMonthlyKWh: 800, phone: '809-555-0101',
    panels: [{ catalogItemId: panel.id, count: 14 }], inverters: [{ catalogItemId: inverter.id, count: 1 }],
  } }, ctx());
  assert(created.status === 'applied', JSON.stringify(created));
  const proposalId = (created.data as { proposalId: string }).proposalId;
  const proposal = store.getState().projects.find((p) => p.id === proposalId)!;
  assert.equal(proposal.client.name, 'Cliente MCP');
  assert.equal(proposal.client.contactPhone, '809-555-0101');
  assert.equal(proposal.specs.isDetailed, false);
  assert.equal(proposal.specs.pricingMode, 'cost_matrix');
  assert.equal(proposal.specs.panels?.[0].id, panel.id);
  assert.equal(proposal.specs.panels?.[0].unitPriceUSD, 95, 'cheapest in-stock offer, not the out-of-stock one');
  assert.equal(proposal.monthlyConsumption.length, 12);
  assert.equal(store.getState().activeView, 'dashboard', 'agents do not navigate the user away');
  assert.equal(created.cards?.[0].type, 'proposal');
  assert.deepEqual((created.data as { warnings: string[] }).warnings, [], 'priced equipment: no warnings');
  // Régimen de medición neta: la propuesta nueva nace en SIE-007-2026 con el cargo de fábrica de su distribuidora.
  assert.equal(proposal.rates.netMeteringRegime, 'sie007_2026');
  assert.equal(proposal.rates.gridUseChargeDOPPerKWh, 4.02);
  assert.equal(store.getState().undoAgentActivity(created.activityId).success, true);
  assert.equal(store.getState().projects.find((p) => p.id === proposalId)?.isDeleted, true, 'undoing a creation moves it to the trash');
  // 2a. Régimen explícito: el anterior sin cargo, o SIE-007 con un cargo propio.
  for (const [args, regime, charge] of [
    [{ netMeteringRegime: 'legacy_retention' }, 'legacy_retention', undefined], [{ netMeteringRegime: 'sie007_2026', gridUseChargeDOPPerKWh: 3.5 }, 'sie007_2026', 3.5],
  ] as const) {
    const result = await executeAgentTool({ name: 'create_proposal', args: { clientName: `Régimen ${regime}`, distributor: 'EDESUR', tariffCode: 'BTS1', averageMonthlyKWh: 500,
      panels: [{ catalogItemId: panel.id, count: 8 }], inverters: [{ catalogItemId: inverter.id, count: 1 }], ...args } }, ctx());
    assert(result.status === 'applied', JSON.stringify(result));
    const made = store.getState().projects.find((p) => p.id === (result.data as { proposalId: string }).proposalId)!;
    assert.equal(made.rates.netMeteringRegime, regime);
    assert.equal(made.rates.gridUseChargeDOPPerKWh, charge);
  }
  // 2b. Equipment without supplier prices is reported in the result (seen in the Claude Code end-to-end test).
  const unpricedPanel = catalog.find((e) => e.type === 'panel' && e.id !== panel.id && !e.supplierPrices?.length)!;
  const unpriced = await executeAgentTool({ name: 'create_proposal', args: { clientName: 'Sin precios', distributor: 'EDESUR', tariffCode: 'BTS1', averageMonthlyKWh: 400,
    panels: [{ catalogItemId: unpricedPanel.id, count: 6 }], inverters: [{ catalogItemId: inverter.id, count: 1 }] } }, ctx());
  assert(unpriced.status === 'applied');
  assert.match((unpriced.data as { warnings: string[] }).warnings[0], /Sin oferta de proveedor/);
  // 2c. Precio genérico (ADR 0006): con sesión, un equipo sin oferta toma el genérico y el resultado lo avisa.
  {
    const saved = store.getState().syncSettings;
    const savedCatalog = store.getState().equipmentCatalog;
    store.setState({
      workspaceScope: featureScope('https://prices.invalid', 'org-a'),
      equipmentCatalog: savedCatalog.map((e) => ({ ...e, organizationId: 'org-a' })),
      syncSettings: { ...saved, serverUrl: 'https://prices.invalid', authToken: 'token', currentUser: { id: 'ana', name: 'Ana', email: 'ana@example.invalid', role: 'EDITOR', organizationId: 'org-a' }, autoSyncEnabled: false },
      genericPrices: { [unpricedPanel.id]: { priceUSD: 77, observedAt: '2026-11-10T00:00:00.000Z', observationId: 'po-00000000-0000-4000-8000-000000000077' } },
      pricePending: { observations: [], voids: [] },
    });
    const genericResult = await executeAgentTool({ name: 'create_proposal', args: { clientName: 'Genérico', distributor: 'EDESUR', tariffCode: 'BTS1', averageMonthlyKWh: 400,
      panels: [{ catalogItemId: unpricedPanel.id, count: 6 }], inverters: [{ catalogItemId: inverter.id, count: 1 }] } }, ctx());
    assert(genericResult.status === 'applied', JSON.stringify(genericResult));
    const made = store.getState().projects.find((p) => p.id === (genericResult.data as { proposalId: string }).proposalId)!;
    assert.equal(made.specs.panels?.[0].unitPriceUSD, 77);
    assert.equal(made.specs.panels?.[0].priceSource, 'generic');
    assert.equal(made.specs.autoSupplierPricing, true, 'el genérico no apaga el precio automático');
    const warnings = (genericResult.data as { warnings: string[] }).warnings;
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /Precio genérico, sin proveedor/);
    store.setState({ workspaceScope: 'local', equipmentCatalog: savedCatalog, syncSettings: saved, genericPrices: {}, projects: store.getState().projects.filter((p) => p.id !== made.id) });
  }
  // 3. Invalid creations are rejected without side effects.
  const before = store.getState().projects.length;
  const wrongType = await executeAgentTool({ name: 'create_proposal', args: { clientName: 'X', distributor: 'EDESUR', tariffCode: 'BTS1', averageMonthlyKWh: 300,
    panels: [{ catalogItemId: inverter.id, count: 2 }], inverters: [{ catalogItemId: inverter.id, count: 1 }] } }, ctx());
  assert.equal(wrongType.status, 'error');
  const unknownId = await executeAgentTool({ name: 'create_proposal', args: { clientName: 'X', distributor: 'EDESUR', tariffCode: 'BTS1', averageMonthlyKWh: 300,
    panels: [{ catalogItemId: 'nope', count: 2 }], inverters: [{ catalogItemId: inverter.id, count: 1 }] } }, ctx());
  assert.equal(unknownId.status, 'error');
  assert.equal(store.getState().projects.length, before);
  // 4. duplicate_proposal returns the new id and links the family.
  const dup = await executeAgentTool({ name: 'duplicate_proposal', args: { id: existing.id } }, ctx());
  assert(dup.status === 'applied');
  const dupId = (dup.data as { proposalId: string }).proposalId;
  assert.equal(store.getState().projects.find((p) => p.id === dupId)?.proposalLink?.parentId, existing.id);
  // 5. Guarded proposal tools wait; confirmation applies; trashed proposals are refused.
  const status = await executeAgentTool({ name: 'set_proposal_status', args: { id: existing.id, status: 'Final' } }, ctx());
  assert(status.status === 'pending_confirmation');
  assert.equal(store.getState().projects.find((p) => p.id === existing.id)?.status, 'Draft');
  assert.equal(store.getState().confirmAgentAction(status.actionId).success, true);
  assert.equal(store.getState().projects.find((p) => p.id === existing.id)?.status, 'Final');
  const decision = await executeAgentTool({ name: 'set_commercial_status', args: { id: existing.id, status: 'approved' } }, ctx());
  assert(decision.status === 'pending_confirmation');
  assert.equal(store.getState().confirmAgentAction(decision.actionId).success, true);
  assert.equal(store.getState().projects.find((p) => p.id === existing.id)?.commercial?.status, 'approved');
  const report = await executeAgentTool({ name: 'add_commercial_report', args: { id: existing.id, note: 'Cliente pidió financiamiento.' } }, ctx());
  assert(report.status === 'pending_confirmation');
  assert.equal(store.getState().confirmAgentAction(report.actionId).success, true);
  assert.equal(store.getState().projects.find((p) => p.id === existing.id)?.commercial?.reports?.at(-1)?.note, 'Cliente pidió financiamiento.');
  const trash = await executeAgentTool({ name: 'move_proposal_to_trash', args: { id: dupId } }, ctx());
  assert(trash.status === 'pending_confirmation');
  assert.equal(store.getState().confirmAgentAction(trash.actionId).success, true);
  assert.equal(store.getState().projects.find((p) => p.id === dupId)?.isDeleted, true);
  assert.equal((await executeAgentTool({ name: 'set_proposal_status', args: { id: dupId, status: 'Final' } }, ctx())).status, 'error', 'trashed proposals are read-only');
  // 6. open_proposal navigates on request only.
  const opened = await executeAgentTool({ name: 'open_proposal', args: { id: existing.id, view: 'pdf-preview' } }, ctx());
  assert(opened.status === 'ok');
  assert.equal(store.getState().activeProjectId, existing.id);
  assert.equal(store.getState().activeView, 'pdf-preview');
  // 7. Catalog: audit, offers and guarded price edits.
  const audit = await executeAgentTool({ name: 'audit_catalog', args: {} }, ctx());
  assert(audit.status === 'ok');
  assert.equal(audit.cards?.[0].type, 'catalog-audit');
  const offers = await executeAgentTool({ name: 'list_supplier_offers', args: { equipmentId: panel.id } }, ctx());
  assert(offers.status === 'ok');
  assert.equal((offers.data as { offers: unknown[] }).offers.length, 2);
  const price = await executeAgentTool({ name: 'update_supplier_price', args: { equipmentId: panel.id, offerId: 'sp-instock', priceUSD: 91, stockStatus: 'on_order' } }, ctx());
  assert(price.status === 'pending_confirmation');
  assert.equal(store.getState().equipmentCatalog.find((e) => e.id === panel.id)?.supplierPrices?.find((o) => o.id === 'sp-instock')?.priceUSD, 95);
  assert.equal(store.getState().confirmAgentAction(price.actionId).success, true);
  const updatedOffer = store.getState().equipmentCatalog.find((e) => e.id === panel.id)?.supplierPrices?.find((o) => o.id === 'sp-instock');
  assert.equal(updatedOffer?.priceUSD, 91);
  assert.equal(updatedOffer?.stockStatus, 'on_order');
  const badOffer = await executeAgentTool({ name: 'update_supplier_price', args: { equipmentId: panel.id, offerId: 'missing', priceUSD: 1 } }, ctx());
  assert.equal(badOffer.status, 'error');
  // 8. In-app assistant: guarded native plans render as confirmation cards and confirm through the queue.
  store.setState({ activeView: 'simulator' });
  const uiResult = await executeAgentTool({ name: 'set_proposal_status', args: { id: existing.id, status: 'Archived' } }, { source: 'app-assistant', owner: assistantOwner() });
  assert.equal(uiResult.status, 'pending_confirmation');
  const uiPending = store.getState().pendingAgentActions.find((a) => a.id === (uiResult as { actionId: string }).actionId);
  assert(uiPending && uiPending.changes.length > 0, 'the queued plan has displayable changes');
  assert.equal(store.getState().confirmAgentAction(uiPending.id).success, true);
  assert.equal(store.getState().projects.find((p) => p.id === existing.id)?.status, 'Archived');
  // 9. A queued duplicate is refused if the member became a reader before confirming.
  store.getState().setAgentPolicy({ external: { read: 'allow', draft: 'confirm', guarded: 'confirm' } });
  const queuedDup = await executeAgentTool({ name: 'duplicate_proposal', args: { id: existing.id } }, ctx());
  assert(queuedDup.status === 'pending_confirmation');
  const countBeforeReader = store.getState().projects.length;
  store.setState({ syncSettings: { ...store.getState().syncSettings, currentUser: { id: 'w', name: 'Ex editor', email: 'w@example.invalid', role: 'LECTOR', organizationId: 'org' } as never, authToken: 'synthetic' } });
  assert.equal(store.getState().confirmAgentAction(queuedDup.actionId).success, false);
  assert.equal(store.getState().projects.length, countBeforeReader);
  store.getState().setAgentPolicy({ external: { read: 'allow', draft: 'allow', guarded: 'confirm' } });
  // 9b. Undo of a commercial decision survives persistence when the proposal had no commercial object.
  store.setState({ projects: [...store.getState().projects, { ...structuredClone(existing), id: 'no-commercial', commercial: undefined, status: 'Draft' as const }] });
  store.setState({ syncSettings: { ...store.getState().syncSettings, currentUser: null, authToken: null } });
  const firstDecision = await executeAgentTool({ name: 'set_commercial_status', args: { id: 'no-commercial', status: 'rejected' } }, ctx());
  assert(firstDecision.status === 'pending_confirmation');
  assert.equal(store.getState().confirmAgentAction(firstDecision.actionId).success, true);
  store.setState({ agentActivity: JSON.parse(JSON.stringify(store.getState().agentActivity)) });
  assert.equal(store.getState().undoAgentActivity(store.getState().agentActivity[0].id).success, true);
  assert.equal(store.getState().projects.find((p) => p.id === 'no-commercial')?.commercial, undefined);
  // 10. Readers cannot create proposals.
  store.setState({ workspaceScope: 'https://qa.invalid|org', syncSettings: { ...store.getState().syncSettings, serverUrl: 'https://qa.invalid', authToken: 'synthetic',
    currentUser: { id: 'r', name: 'Lector', email: 'r@example.invalid', role: 'LECTOR', organizationId: 'org' } as never } });
  const reader = await executeAgentTool({ name: 'create_proposal', args: { clientName: 'X', distributor: 'EDESUR', tariffCode: 'BTS1', averageMonthlyKWh: 300,
    panels: [{ catalogItemId: panel.id, count: 2 }], inverters: [{ catalogItemId: inverter.id, count: 1 }] } }, ctx());
  assert.equal(reader.status, 'error');
});

await section('AgentQueuedPolicy', async () => {
  const project = { ...structuredClone(BENCHMARK_PROJECT), id: 'queued-p', syncStatus: 'local_only' as const };
  const reset = () => store.setState({
    appAssistantEnabled: true, workspaceScope: 'local', projects: [structuredClone(project)], activeProjectId: project.id, sessionGeneration: 0,
    clients: [], agentPolicy: structuredClone(DEFAULT_AGENT_POLICY), agentActivity: [], pendingAgentActions: [],
    syncSettings: { ...store.getState().syncSettings, currentUser: null, authToken: null, autoSyncEnabled: false },
  });
  const ctxs = { mcp: () => ({ source: 'mcp' as const, owner: assistantOwner(), clientLabel: 'codex' }), 'app-assistant': () => ({ source: 'app-assistant' as const, owner: assistantOwner() }) };
  const keys = { mcp: 'external', 'app-assistant': 'internal' } as const;
  const setPolicy = (source: 'mcp' | 'app-assistant', draft: 'allow' | 'confirm' | 'deny', guarded: 'allow' | 'confirm' | 'deny') =>
    store.getState().setAgentPolicy({ [keys[source]]: { read: 'allow', draft, guarded } });
  const trashed = () => !!store.getState().projects.find((p) => p.id === project.id)?.isDeleted;
  const trash = { name: 'move_proposal_to_trash', args: { id: project.id } };
  const createClient = { name: 'create_client', args: { name: 'Cliente Cola' } };
  for (const source of ['mcp', 'app-assistant'] as const) {
    // 1. queue (guarded) -> deny -> confirm: rejected, nothing changes, the action is no longer pending.
    reset(); setPolicy(source, 'confirm', 'confirm');
    const queued = await executeAgentTool(trash, ctxs[source]());
    assert(queued.status === 'pending_confirmation', JSON.stringify(queued));
    setPolicy(source, 'confirm', 'deny');
    const denied = store.getState().confirmAgentAction((queued as { actionId: string }).actionId);
    assert.equal(denied.success, false);
    assert.match(denied.error || '', /permisos/);
    assert.equal(trashed(), false);
    assert.equal(store.getState().agentActivity.length, 0);
    assert.notEqual(store.getState().pendingAgentActions[0].status, 'pending');
    assert.equal(store.getState().confirmAgentAction((queued as { actionId: string }).actionId).success, false);
    // 2. draft queued -> draft denied -> confirm: rejected too.
    reset(); setPolicy(source, 'confirm', 'confirm');
    const draft = await executeAgentTool(createClient, ctxs[source]());
    assert(draft.status === 'pending_confirmation', JSON.stringify(draft));
    setPolicy(source, 'deny', 'confirm');
    assert.equal(store.getState().confirmAgentAction((draft as { actionId: string }).actionId).success, false);
    assert.equal(store.getState().clients.length, 0);
    // 3. queue -> still confirm / allow / bypass -> confirm applies (the human is confirming).
    for (const [d, g] of [['confirm', 'confirm'], ['allow', 'allow'], ['allow', 'confirm']] as const) {
      reset(); setPolicy(source, 'confirm', 'confirm');
      const again = await executeAgentTool(trash, ctxs[source]());
      assert(again.status === 'pending_confirmation');
      setPolicy(source, d, g);
      const ok = store.getState().confirmAgentAction((again as { actionId: string }).actionId);
      assert(ok.success, JSON.stringify(ok));
      assert.equal(trashed(), true);
    }
    // 4. The account loses write access while the action waits.
    reset(); setPolicy(source, 'confirm', 'confirm');
    const waiting = await executeAgentTool(trash, ctxs[source]());
    store.setState({ workspaceScope: 'https://qa.invalid|org', syncSettings: { ...store.getState().syncSettings, serverUrl: 'https://qa.invalid', authToken: 'synthetic',
      currentUser: { id: 'r', name: 'Lector', email: 'r@example.invalid', role: 'LECTOR', organizationId: 'org' } as any } });
    assert.equal(store.getState().confirmAgentAction((waiting as { actionId: string }).actionId).success, false);
    assert.equal(trashed(), false);
  }
  // 5. Confirmation copy matches the real target of a native plan.
  reset(); setPolicy('app-assistant', 'confirm', 'confirm');
  const created = await executeAgentTool(createClient, ctxs['app-assistant']());
  store.getState().confirmAgentAction((created as { actionId: string }).actionId);
  const target = store.getState().clients[0];
  // (el panel pinta la cola de confirmaciones: título y cambios de cada plan, con el destino real en `plan.targetType`)
  const pendingOf = (outcome: { status: string; actionId?: string }) => store.getState().pendingAgentActions.find((a) => a.id === outcome.actionId)!;
  const delClient = await executeAgentTool({ name: 'delete_client', args: { id: target.id } }, ctxs['app-assistant']());
  assert.equal(delClient.status, 'pending_confirmation', 'a confirmable action is queued');
  assert.equal((pendingOf(delClient).plan as { targetType: string }).targetType, 'client');
  assert.equal(pendingOf(delClient).tool, 'delete_client');
  assert.match(pendingOf(delClient).title, /Cliente Cola/);
  const trashCard = await executeAgentTool(trash, ctxs['app-assistant']());
  assert.equal((pendingOf(trashCard).plan as { targetType: string }).targetType, 'project');
  assert.match(pendingOf(trashCard).title, /papelera/i);
  reset(); setPolicy('app-assistant', 'confirm', 'confirm');
  const template = await executeAgentTool({ name: 'save_document_text_to_company_template', args: { proposalId: project.id } }, ctxs['app-assistant']());
  if (template.status === 'pending_confirmation') assert.equal(pendingOf(template).tool, 'save_document_text_to_company_template');
});

await section('AgentToolSchemas', async () => {
  // 1. Every definition is a strict object schema with consistent required fields and unique names.
  const names = new Set<string>();
  for (const def of AGENT_TOOL_DEFINITIONS) {
    assert(!names.has(def.name), `duplicate tool ${def.name}`);
    names.add(def.name);
    assert.match(def.name, /^[a-z][a-z0-9_]{2,63}$/);
    assert.equal(def.inputSchema.type, 'object');
    assert.equal(def.inputSchema.additionalProperties, false, `${def.name} rejects unknown arguments`);
    for (const key of def.inputSchema.required || []) assert(def.inputSchema.properties?.[key], `${def.name}.${key} declared`);
    assert(def.surfaces.length > 0);
    assert(['read', 'draft', 'guarded'].includes(def.kind));
  }
  assert.equal(findAgentTool('propose_equipment_update')?.kind, 'guarded', 'catalog edits require confirmation');
  // ADR 0006 §6: price history is a read tool on every surface, with a bounded page and a strict schema.
  assert.equal(findAgentTool('get_price_history')?.kind, 'read');
  assert.deepEqual(findAgentTool('get_price_history')?.inputSchema.required, ['equipmentId']);
  assert.equal(findAgentTool('get_price_history')?.inputSchema.properties?.limit?.maximum, 100);
  assert.match(AGENT_RULES_ES, /Catálogo IA/);
  // 2. Validator subset.
  const schema = findAgentTool('search_equipment')!.inputSchema;
  assert.deepEqual(validateJsonSchema(schema, { query: 'ja', unavailableOnly: true }), []);
  assert.match(validateJsonSchema(schema, { query: 'ja', extra: 1 })[0], /no permitido/);
  assert.match(validateJsonSchema(schema, { unavailableOnly: 'yes' })[0], /boolean/);
  assert.match(validateJsonSchema(schema, { type: 'cable' })[0], /no permitido/);
  assert.match(validateJsonSchema(findAgentTool('get_equipment')!.inputSchema, {})[0], /obligatorio/);
  assert.match(validateJsonSchema({ type: 'number', maximum: 3 }, 4)[0], /máximo 3/);
  assert.deepEqual(validateJsonSchema({ type: 'number' }, 4), []);
  assert.match(validateJsonSchema({ type: 'integer' }, 4.5)[0], /integer/);
  // 3. Gemini conversion is pinned.
  assert.deepEqual(toGeminiSchema(schema), {
    type: 'OBJECT',
    properties: {
      query: { type: 'STRING', description: 'Texto a buscar; vacío lista los primeros resultados.' }, type: { type: 'STRING', enum: ['panel', 'inverter', 'battery'] },
      unavailableOnly: { type: 'BOOLEAN' },
    },
  });
  const declarations = toGeminiFunctionDeclarations(AGENT_TOOL_DEFINITIONS);
  assert.equal(declarations.find((d) => d.name === 'get_tariffs')!.parameters, undefined, 'argument-less tools omit parameters');
  assert.deepEqual((declarations.find((d) => d.name === 'get_equipment')!.parameters as any).required, ['id']);
  // 4. Registry: surface filter, validation, outcomes and pending actions.
  const project = { ...structuredClone(BENCHMARK_PROJECT), id: 'agent-project', syncStatus: 'local_only' as const };
  useSimulationStore.setState({
    appAssistantEnabled: true, workspaceScope: 'local', projects: [project], activeProjectId: project.id, activeView: 'simulator',
    equipmentCatalog: structuredClone(DEFAULT_EQUIPMENT_CATALOG), deletedEquipmentIds: [], sessionGeneration: 0,
    syncSettings: { ...useSimulationStore.getState().syncSettings, currentUser: null, authToken: null, autoSyncEnabled: false },
  });
  assert.equal(listAgentTools('app-assistant').length, AGENT_TOOL_DEFINITIONS.filter((d) => d.surfaces.includes('app-assistant')).length);
  useSimulationStore.getState().setAgentPolicy({ external: { read: 'deny', draft: 'deny', guarded: 'deny' } });
  assert.equal(listAgentTools('mcp').length, 0, 'denied kinds are not even listed');
  const ctx = { source: 'app-assistant' as const, owner: assistantOwner() };
  const unknown = await executeAgentTool({ name: 'drop_database', args: {} }, ctx);
  assert.equal(unknown.status, 'error');
  const extra = await executeAgentTool({ name: 'search_projects', args: { query: '', sql: '1' } }, ctx);
  assert(extra.status === 'error' && /no permitido/.test(extra.message));
  const found = await executeAgentTool({ name: 'search_projects', args: { query: project.client.name } }, ctx);
  assert(found.status === 'ok');
  assert.equal(found.cards?.[0].type, 'proposal');
  assert.equal(found.cards?.[0].id, project.id);
  const badJson = await executeAgentTool({ name: 'propose_project_update', args: { id: project.id, edits: [{ section: 'rates', field: 'targetCoveragePct', valueJson: '{' }] } }, ctx);
  assert(badJson.status === 'error' && /JSON/.test(badJson.message));
  // With drafts set to "confirm" the plan waits; the default "allow" path is covered by testAgentPermissions.
  useSimulationStore.getState().setAgentPolicy({ internal: { read: 'allow', draft: 'confirm', guarded: 'confirm' } });
  const pending = await executeAgentTool({ name: 'propose_project_update', args: { id: project.id, title: 'Cobertura', edits: [{ section: 'rates', field: 'targetCoveragePct', valueJson: '90' }] } }, ctx);
  assert(pending.status === 'pending_confirmation');
  assert.equal((useSimulationStore.getState().pendingAgentActions.find((a) => a.id === pending.actionId)?.plan as { edits: { value: unknown }[] }).edits[0].value, 90);
  assert.notEqual(useSimulationStore.getState().getActiveProject().rates.targetCoveragePct, 90, 'planning never mutates');
  const stale = await executeAgentTool({ name: 'search_projects', args: {} }, { ...ctx, owner: 'other-owner' });
  assert(stale.status === 'error' && /sesión cambió/.test(stale.message));
  // 5. The 64 KB cap is uniform in the registry: read results (assistant and native handlers) never reach the model whole.
  const huge = 'X'.repeat(3000);
  const bloated = { ...structuredClone(DEFAULT_EQUIPMENT_CATALOG[0]), id: 'bloated', displayName: 'Bloated QA',
    supplierPrices: Array.from({ length: 50 }, (_, i) => ({ id: `o${i}`, supplierName: `${huge}${i}`, priceUSD: 1, updatedAt: '2026-01-01' })) };
  useSimulationStore.setState({ equipmentCatalog: [...structuredClone(DEFAULT_EQUIPMENT_CATALOG), bloated as any] });
  useSimulationStore.getState().setAgentPolicy({ internal: { read: 'allow', draft: 'confirm', guarded: 'confirm' } });
  const bigRead = await executeAgentTool({ name: 'search_equipment', args: { query: 'Bloated QA' } }, ctx);
  assert(bigRead.status === 'error' && bigRead.code === 'result_too_large', 'assistant read tools are capped');
  const bigNative = await executeAgentTool({ name: 'list_supplier_offers', args: { equipmentId: 'bloated' } }, ctx);
  assert(bigNative.status === 'error' && bigNative.code === 'result_too_large', 'native read tools are capped');
  // (que el bucle conteste un resultado enorme con un error y nunca lo añada a los contenidos lo cubre testAssistantLoop)
  // Fase 5: régimen y cargo por uso de la red se declaran y validan con las reglas de shared/netMetering.
  {
    const update = findAgentTool('propose_project_update')!;
    assert.match(update.description, /rates\.netMeteringRegime/, 'la descripción de la edición explica el régimen');
    assert.match(update.description, /rates\.gridUseChargeDOPPerKWh/, 'y el cargo por uso de la red');
    assert.match(findAgentTool('get_tariffs')!.description, /rango/, 'get_tariffs anuncia el cargo fijo por rango');
    const create = findAgentTool('create_proposal')!.inputSchema.properties as Record<string, any>;
    assert.deepEqual(create.netMeteringRegime.enum, [...NET_METERING_REGIMES]);
    assert.equal(create.gridUseChargeDOPPerKWh.maximum, MAX_GRID_USE_CHARGE_DOP_PER_KWH);
    // Mismos límites que `isValidGridUseCharge`: lo que la regla compartida rechaza, la validación lo rechaza.
    for (const value of [-0.01, MAX_GRID_USE_CHARGE_DOP_PER_KWH + 0.01, Number.NaN, '3.78' as never]) {
      assert.equal(isValidGridUseCharge(value), false);
      assert.throws(() => validateAssistantEdits([{ section: 'rates', field: 'gridUseChargeDOPPerKWh', value }], 'project'), Error, String(value));
    }
    for (const value of [0, 3.78, MAX_GRID_USE_CHARGE_DOP_PER_KWH]) {
      assert.equal(isValidGridUseCharge(value), true);
      assert.equal(validateAssistantEdits([{ section: 'rates', field: 'gridUseChargeDOPPerKWh', value }], 'project')[0].value, value);
    }
    // La herramienta de lectura devuelve rangos del cargo fijo y cargos por uso con su procedencia.
    const tariffs = await executeAgentTool({ name: 'get_tariffs', args: {} }, ctx);
    const data = (tariffs as any).data;
    const edesurBts1 = data.schedules.find((s: any) => s.distributor === 'EDESUR').tariffs.find((t: any) => t.code === 'BTS1');
    assert.deepEqual(edesurBts1.fixedChargeTiersDOP.map((t: any) => t.minKWh), [0, 101]);
    assert.deepEqual(data.gridUseCharges.map((g: any) => g.distributor).sort(), ['CEPM', 'EDEESTE', 'EDENORTE', 'EDESUR']);
  }
});

await section('AppAssistant', async () => {
  const state = useSimulationStore;
  const project = { ...structuredClone(BENCHMARK_PROJECT), id: 'assistant-project', syncStatus: 'local_only' as const };
  const equipment = structuredClone(DEFAULT_EQUIPMENT_CATALOG);
  assert.equal(state.getState().appAssistantEnabled, true, 'F5b: el asistente único está encendido de fábrica (antes, experimental y apagado)');
  state.setState({
    appAssistantEnabled: true, workspaceScope: 'local', projects: [project], activeProjectId: project.id, activeView: 'simulator', equipmentCatalog: equipment,
    deletedEquipmentIds: [], syncSettings: { ...state.getState().syncSettings, currentUser: null, authToken: null, autoSyncEnabled: false }, sessionGeneration: 0,
  });
  const owner = assistantOwner();
  assert(executeAssistantTool({ name: 'get_simulation', args: {} }, owner).data);
  const read = executeAssistantTool({ name: 'search_projects', args: { query: project.client.name } }, owner);
  assert.equal(read.cards?.[0].id, project.id);
  {
    // «La última propuesta»: la búsqueda vacía viene de la más reciente a la más antigua y trae sus fechas.
    const at = (day: number) => `2026-11-${String(day).padStart(2, '0')}T12:00:00.000Z`;
    const older = { ...structuredClone(project), id: 'older', createdAt: at(1), updatedAt: at(2) };
    const newest = { ...structuredClone(project), id: 'newest', createdAt: at(20), updatedAt: at(21) };
    const touched = { ...structuredClone(project), id: 'touched', createdAt: at(3), updatedAt: at(22) };
    state.setState({ projects: [older, newest, touched] });
    const recent = executeAssistantTool({ name: 'search_projects', args: { query: '' } }, owner).data as { projects: { id: string; createdAt?: string; updatedAt?: string }[]; };
    assert.deepEqual(recent.projects.map((p) => p.id), ['touched', 'newest', 'older'], 'most recently modified first');
    assert.equal(recent.projects.find((p) => p.id === 'newest')?.createdAt, at(20), 'creation date lets the model tell «la última creada»');
    assert.equal(recent.projects.find((p) => p.id === 'touched')?.updatedAt, at(22));
    // Fecha de modificación inválida: cuenta la de creación; sin ninguna fecha válida, al final.
    const legacy = { ...structuredClone(project), id: 'legacy', createdAt: at(10), updatedAt: 'n/d' };
    const undated = { ...structuredClone(project), id: 'undated', createdAt: '', updatedAt: '' };
    state.setState({ projects: [undated, older, legacy, newest] });
    const fallback = executeAssistantTool({ name: 'search_projects', args: { query: '' } }, owner).data as { projects: { id: string }[] };
    assert.deepEqual(fallback.projects.map((p) => p.id), ['newest', 'legacy', 'older', 'undated']);
    state.setState({ projects: [project] });
  }
  // Texto libre sin coincidencia literal: el emparejador compartido encuentra el equipo por marca y capacidad.
  const freeText = executeAssistantTool(
    { name: 'search_equipment', args: { query: 'batería de litio HinaESS 16.1 kWh' } }, owner,
  ).data as { equipment: { id: string; match?: string; matchReason?: string }[] };
  assert.equal(freeText.equipment[0]?.id, 'eq-bat-hinaess-16k');
  assert.equal(freeText.equipment[0]?.match, 'spec');
  assert.match(freeText.equipment[0]?.matchReason || '', /16\.08 kWh/);
  {
    // «Muéstrame los paneles»: el tipo filtra la búsqueda (sin él, un listado vacío mezcla inversores y baterías).
    const byType = (type: string, query = '') =>
      (executeAssistantTool({ name: 'search_equipment', args: { query, type } }, owner).data as { equipment: { type: string }[] }).equipment;
    const panels = byType('panel');
    assert(panels.length > 0 && panels.every((e) => e.type === 'panel'));
    assert(byType('inverter').every((e) => e.type === 'inverter'));
    assert(byType('battery', 'HinaESS 16.1 kWh').every((e) => e.type === 'battery'), 'the spec matcher honours the type too');
    assert.equal(byType('panel', 'HinaESS 16.1 kWh').length, 0);
    assert.throws(() => executeAssistantTool({ name: 'search_equipment', args: { query: '', type: 'cable' } }, owner), /tipo/i);
  }
  const pending = executeAssistantTool(
    { name: 'propose_project_update', args: { id: project.id, title: 'Cobertura 90%', edits: [{ section: 'rates', field: 'targetCoveragePct', value: 90 }] } }, owner,
  ).action!;
  assert.notEqual(state.getState().getActiveProject().rates.targetCoveragePct, 90, 'planning never mutates');
  applyAssistantAction(pending);
  assert.equal(state.getState().getActiveProject().rates.targetCoveragePct, 90);
  assert.throws(() => applyAssistantAction(pending), /cambiaron/, 'replay is rejected');
  const stale = executeAssistantTool(
    { name: 'propose_project_update', args: { id: project.id, edits: [{ section: 'rates', field: 'targetCoveragePct', value: 80 }] } }, owner,
  ).action!;
  state.getState().updateClient({ name: 'Edición concurrente' });
  assert.throws(() => applyAssistantAction(stale), /cambiaron/);
  assert.throws(() => validateAssistantEdits([{ section: 'client', field: 'organizationId', value: 'foreign' }], 'project'), /no permitido/);
  // Validates every edit and reports the whole set, so the model fixes everything in one round (all or nothing).
  {
    const batch = [
      { section: 'specs', field: 'systemLosses', value: 110 }, { section: 'rates', field: 'targetCoveragePct', value: 90 }, { section: 'specs', field: 'panelCount', value: 1.5 },
      { section: 'client', field: 'organizationId', value: 'foreign' },
    ];
    let caught: unknown;
    try { validateAssistantEdits(batch, 'project'); } catch (error) { caught = error; }
    assert(caught instanceof AssistantEditsError, 'one error with every problem');
    assert.deepEqual(caught.errors.map((e) => e.index), [0, 2, 3]);
    assert.deepEqual(caught.errors.map((e) => e.field), ['specs.systemLosses', 'specs.panelCount', 'client.organizationId']);
    assert.match(caught.message, /3 de 4 cambios/);
    assert.match(caught.message, /100%/);
    assert.match(caught.message, /entero/);
    assert.match(caught.message, /no permitido/);
    assert.match(caught.message, /ninguno/i, 'nothing is applied');
    // The tool call fails as a whole: the valid coverage edit is not prepared either.
    const before = JSON.stringify(state.getState().projects);
    assert.throws(() => executeAssistantTool({ name: 'propose_project_update', args: { id: project.id, title: 'Lote', edits: batch } }, owner), /3 de 4 cambios/);
    assert.equal(JSON.stringify(state.getState().projects), before);
    // A single invalid edit keeps its plain message.
    assert.throws(() => validateAssistantEdits([{ section: 'specs', field: 'systemLosses', value: 110 }], 'project'), (e: Error) => e instanceof AssistantEditsError && /^systemLosses no puede superar 100%\.$/.test(e.message));
  }
  assert.throws(() => validateAssistantEdits([{ section: 'specs', field: 'systemLosses', value: 110 }], 'project'), /100/);
  assert.throws(() => validateAssistantEdits([{ section: 'consumption', field: 'monthlyConsumption', value: [100] }], 'project'), /doce/);
  assert.throws(() => validateAssistantEdits([{ section: 'equipment', field: 'imageAssetIds', value: ['foreign'] }], 'equipment'), /no permitido/);
  assert.throws(() => validateAssistantEdits([{ section: 'specs', field: 'panelCount', value: 1.5 }], 'project'), /entero/);
  const pnl = equipment.find((e) => e.type === 'panel')!;
  const groupAction = executeAssistantTool(
    { name: 'propose_project_update', args: { id: project.id, edits: [{ section: 'specs', field: 'panels', value: [{ id: pnl.id, count: 7, unitPriceUSD: 100 }] }] } }, owner,
  ).action!;
  applyAssistantAction(groupAction);
  assert.equal(state.getState().getActiveProject().specs.panels?.[0].brandModel, pnl.displayName);
  assert.equal(state.getState().getActiveProject().specs.panels?.reduce((n, g) => n + g.count, 0), 7); // cantidad total de los grupos (no hay espejo)
  assert.equal('panelCount' in state.getState().getActiveProject().specs, false);
  assert.equal(state.getState().getActiveProject().specs.autoCalculatePanels, false);
  assert.throws(
    () =>
      executeAssistantTool(
        { name: 'propose_project_update', args: { id: project.id, edits: [{ section: 'specs', field: 'panels', value: [{ id: 'invented', count: 7, unitPriceUSD: 100 }] }] } },
        owner
      ),
    /catálogo/
  );
  const catalogAction = executeAssistantTool(
    { name: 'propose_equipment_update', args: { id: pnl.id, edits: [{ section: 'equipment', field: 'displayName', value: 'Nombre actualizado' }] } }, owner,
  ).action!;
  applyAssistantAction(catalogAction);
  assert.equal(state.getState().equipmentCatalog.find((e) => e.id === pnl.id)?.displayName, 'Nombre actualizado');
  assert.deepEqual(state.getState().equipmentCatalog.find((e) => e.id === pnl.id)?.supplierPrices, pnl.supplierPrices);
  // (el bucle del chat —ids y firmas de pensamiento de las llamadas, truncado por MAX_TOKENS sin tocar nada— lo cubren testAssistantLoop y testAssistantSession)
  assert.equal(state.getState().projects.length, 1);
  const foreign = { ...project, id: 'foreign', organizationId: 'foreign-org' };
  state.setState({ projects: [state.getState().getActiveProject(), foreign] });
  assert.equal(executeAssistantTool({ name: 'search_projects', args: { query: '' } }, owner).cards?.length, 1);
  assert.throws(() => executeAssistantTool({ name: 'get_project', args: { id: 'foreign' } }, owner), /no disponible/);
  assert.throws(() => validateAssistantEdits([{ section: 'financials', field: 'projectLifespanYears', value: 100000000 }], 'project'), /100 años/);
  assert.throws(() => validateAssistantEdits([{ section: 'financials', field: 'customCostUSD', value: 200 }], 'project'), /no permitido/);
  state.setState({
    workspaceScope: featureScope(state.getState().syncSettings.serverUrl, 'test'),
    syncSettings: {
      ...state.getState().syncSettings, authToken: 'synthetic-token',
      currentUser: { id: 'reader', organizationId: 'test', role: 'VIEWER', email: 'qa@example.invalid', name: 'Lector' } as any,
    },
  });
  assert.throws(() => applyAssistantAction(catalogAction), /sesión cambió/);
  assert.throws(
    () => executeAssistantTool({ name: 'propose_equipment_update', args: { id: pnl.id, edits: [{ section: 'equipment', field: 'powerW', value: 620 }] } }, assistantOwner()),
    /no tiene acceso de «Editar» en Catálogo y proveedores/
  );
  state.setState({
    projects: [{ ...project, organizationId: 'test', syncServerUrl: 'https://other.invalid' }],
    equipmentCatalog: [{ ...pnl, organizationId: 'test', syncServerUrl: 'https://other.invalid' }],
  });
  assert.equal(executeAssistantTool({ name: 'search_equipment', args: {} }, assistantOwner()).cards?.length, 0);
  assert.equal(executeAssistantTool({ name: 'search_projects', args: {} }, assistantOwner()).cards?.length, 0);
  state.getState().setAppAssistantEnabled(false);
  assert.throws(() => executeAssistantTool({ name: 'search_equipment', args: {} }, assistantOwner()), /experimental/);
});

await section('AssistantInstructions', async () => {
  const goldenText = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
  // ── 1. Capa 1: AGENT_RULES_ES sin tocar, la misma que reciben el MCP local y el remoto ─────────────────────────────────
  assert.equal(sharedInvariantsLayer(), AGENT_RULES_ES, 'la capa 1 es AGENT_RULES_ES tal cual');
  assert.equal(sharedInvariantsLayer(), goldenText('./golden/agent-rules-es.txt'), 'y coincide byte a byte con su copia dorada de F0');
  assert.ok(REMOTE_INSTRUCTIONS.startsWith(`${sharedInvariantsLayer()} `), 'el remoto recibe la misma capa 1 como prefijo');
  assert.ok(goldenText('../../mcp-remote/tests/golden/remote-instructions.txt').startsWith(`${sharedInvariantsLayer()} `), 'y su copia dorada también');
  const app = buildSystemInstruction('app-assistant');
  assert.ok(app.startsWith(`${AGENT_RULES_ES}${INSTRUCTION_LAYER_SEPARATOR}`), 'la instrucción de la app empieza por la capa 1 intacta');
  assert.equal(Buffer.compare(Buffer.from(app.slice(0, AGENT_RULES_ES.length)), Buffer.from(AGENT_RULES_ES)), 0, 'byte a byte');
  // Los agentes externos: solo la capa 1 (contrato congelado). Es exactamente lo que el MCP local anuncia hoy.
  assert.equal(buildSystemInstruction('mcp'), AGENT_RULES_ES, 'superficie externa: solo los invariantes compartidos');
  assert.equal(buildSystemInstruction('mcp', { tools: appAssistantToolDefinitions() }), AGENT_RULES_ES, 'ni con herramientas cambia');
  // ── 2. Composición: tres capas, en orden, separadas siempre igual ───────────────────────────────────────────────────────
  const layers = instructionLayers('app-assistant');
  assert.deepEqual(layers.map((l) => l.id), ['shared-invariants', 'tool-guide', 'app-conduct']);
  assert.equal(app, layers.map((l) => l.text).join(INSTRUCTION_LAYER_SEPARATOR));
  assert.equal(layers[1].text, toolGuideLayer('app-assistant', appAssistantToolDefinitions()));
  assert.equal(layers[2].text, appAssistantConductLayer());
  for (const layer of layers) assert.ok(layer.text.trim().length > 0 && !layer.text.includes(INSTRUCTION_LAYER_SEPARATOR), `capa ${layer.id} sin separadores dentro`);
  // ── 3. Pura y determinista: mismo resultado en cada llamada, sin reloj ni estado ─────────────────────────────────────────
  assert.equal(buildSystemInstruction('app-assistant'), app);
  assert.equal(buildSystemInstruction('app-assistant', { tools: appAssistantToolDefinitions() }), app, 'el conjunto por defecto es el de F3a');
  assert.doesNotMatch(app, /\d{4}-\d{2}-\d{2}T|activeProjectId|"appContext":\{/, 'nada vivo (fecha, propuesta abierta) en las instrucciones: eso va al final del turno');
  // ── 4. Capa 2 generada de las declaraciones: cada herramienta del conjunto una vez, en el orden del conjunto ─────────────
  const guide = toolGuideLayer('app-assistant', appAssistantToolDefinitions());
  const order = APP_ASSISTANT_TOOLSET.map((name) => guide.indexOf(`- ${name} `));
  for (const [i, name] of APP_ASSISTANT_TOOLSET.entries()) {
    assert.ok(order[i] >= 0, `${name} aparece en la guía`);
    assert.equal(guide.split(`- ${name} `).length - 1, 1, `${name} aparece una sola vez`);
  }
  // Dentro de cada grupo (por tipo), el orden es el del conjunto declarado.
  for (const kind of ['read', 'draft', 'guarded'] as const) {
    const names = APP_ASSISTANT_TOOLSET.filter((name) => appAssistantToolDefinitions().find((d) => d.name === name)!.kind === kind);
    const positions = names.map((name) => guide.indexOf(`- ${name} `));
    assert.deepEqual([...positions].sort((a, b) => a - b), positions, `grupo ${kind} en el orden del conjunto`);
  }
  // Lo que cambia el conjunto cambia la guía (y solo eso): quitar una herramienta la quita.
  const withoutStatus = appAssistantToolDefinitions().filter((d) => d.name !== 'set_proposal_status');
  const smaller = toolGuideLayer('app-assistant', withoutStatus);
  assert.doesNotMatch(smaller, /- set_proposal_status /);
  assert.equal(toolGuideLayer('app-assistant', withoutStatus), smaller, 'determinista también con otro conjunto');
  // Una herramienta que no está declarada no aparece aunque la nombren las reglas: se traduce a la que sí está.
  assert.doesNotMatch(guide, /- propose_project_update /);
  for (const [ruleName, replacement] of Object.entries(RULES_TOOL_ALIASES)) {
    assert.ok(AGENT_RULES_ES.includes(ruleName), `${ruleName} lo nombra la capa 1`);
    assert.ok(findAgentTool(ruleName), `${ruleName} existe como herramienta compartida`);
    assert.ok(guide.includes(`${ruleName} → ${replacement}`), `la guía dice que en la app ${ruleName} es ${replacement}`);
  }
  // Toda herramienta que nombra la capa 1 está en el conjunto o tiene su equivalente declarado.
  const named = [...new Set(AGENT_RULES_ES.match(/\b[a-z]+(?:_[a-z]+)+\b/g) ?? [])].filter((name) => findAgentTool(name));
  assert.ok(named.length >= 3);
  for (const name of named)
    assert.ok((APP_ASSISTANT_TOOLSET as readonly string[]).includes(name) || (RULES_TOOL_ALIASES[name] && (APP_ASSISTANT_TOOLSET as readonly string[]).includes(RULES_TOOL_ALIASES[name])), `${name}: en el conjunto o con equivalente`);
  // El registro de campos: secciones con su número de rutas editables, sacadas de PROJECT_FIELDS.
  const editable = PROJECT_FIELDS.filter((f) => !f.readOnly);
  assert.match(guide, new RegExp(`${editable.length} rutas editables`), 'el total de rutas sale del registro');
  for (const section of ['client', 'rates', 'specs', 'financials', 'monthlyConsumption'])
    assert.match(guide, new RegExp(`${section} \\(\\d+\\)`), `sección ${section} con su número de rutas`);
  // Revisión F3c: los encabezados no prometen sin condición cómo se aplica cada tipo, porque la política del dispositivo lo
  // cambia (borradores con confirmación, protegidas permitidas, precio manual): manda el estado de cada resultado.
  assert.doesNotMatch(guide, /se aplican al momento;|piden la confirmación del usuario en la app\)/, 'sin promesas absolutas por tipo');
  assert.match(guide, /normalmente se aplican al momento/i);
  assert.match(guide, /según la política del dispositivo/i);
  // Un conjunto sin edit_proposal no habla de rutas.
  assert.doesNotMatch(toolGuideLayer('app-assistant', [findAgentTool('search_projects')!]), /rutas editables/);
  // ── 5. Capa 3: la conducta, con la lista cerrada de supuestos y valores que salen del código ─────────────────────────────
  const conduct = appAssistantConductLayer();
  for (const source of ASSUMPTION_SOURCES) assert.ok(conduct.includes(ASSUMPTION_SOURCE_LABELS[source]), `la lista cerrada nombra «${ASSUMPTION_SOURCE_LABELS[source]}»`);
  assert.match(conduct, /solo de esta lista/i, 'la lista es cerrada');
  assert.match(conduct, new RegExp(`${String(NEW_PROPOSAL_DEFAULTS.monthlyConsumptionKWh).replace(/\B(?=(\d{3})+(?!\d))/g, '\\.')} kWh`), 'el consumo de fábrica sale de NEW_PROPOSAL_DEFAULTS');
  // Revisión F3c: el margen de fábrica no vale para todas las instalaciones (las que guardaron Ajustes conservan el anterior),
  // así que la conducta no da la cifra; dice que se informe el que devuelve la herramienta o el de Ajustes.
  assert.doesNotMatch(conduct, new RegExp(`\\b${DEFAULT_TARGET_MARGIN_PCT} %`), 'sin cifra de margen de fábrica');
  assert.match(conduct, /margen objetivo/i, 'pero sí dice que informe el margen usado');
  // La base del mes pico es la de las propuestas NUEVAS (lo guardado sin el campo usa la heredada).
  assert.match(conduct, /propuestas nuevas/i, 'la base citada es la de las propuestas nuevas');
  assert.match(conduct, new RegExp(`${String(SIZING_ASSUMPTIONS.targetDcAcRatio).replace('.', ',')}`), 'la relación DC/AC sale de SIZING_ASSUMPTIONS');
  assert.match(conduct, new RegExp(`${Math.round(SIZING_ASSUMPTIONS.battery.peakDailyFraction * 100)} %`), 'la regla de baterías también');
  assert.match(conduct, /no te rindes|no te rindas/i, 'no se rinde');
  assert.match(conduct, /cambia de estrategia/i, 'si una herramienta falla cambia de estrategia');
  assert.match(conduct, /exactamente qué falta/i, 'si no puede, dice exactamente qué falta');
  assert.match(conduct, /valores por defecto/i, 'crea sin datos con los valores por defecto');
  assert.match(conduct, /nunca inventes (un )?precio/i, 'nunca inventa precios');
  assert.match(conduct, /precio genérico, sin proveedor/, 'el genérico se señala como tal (mismas palabras que la capa 1)');
  assert.match(conduct, /español/i);
  assert.match(conduct, /una o dos frases cortas/i, 'respuestas cortas: el panel es pequeño (feedback del dueño, 2026-11-28; más corto tras medirlo con el modelo real, 2026-12-06)');
  assert.match(conduct, /No cierres ofreciendo/i, 'sin ofrecimientos de cierre');
  assert.match(conduct, /Una pregunta no escribe nunca[^\n]*previewOnly/i, 'los «¿y si…?» se calculan sin escribir ni deshacer');
  assert.match(conduct, /pricing\.dopExchangeRate/, 'los pesos van a la tasa de la propuesta');
  assert.match(conduct, /la tarjeta ya muestra los cambios/i, 'no repite lo que ya dice la tarjeta');
  assert.match(conduct, /una pregunta/i, 'pregunta solo una cosa y solo si hace falta');
  // Evaluación con el modelo real (2026-11-28): a veces consultaba y dimensionaba, y cerraba el turno sin aplicar el cambio pedido.
  assert.match(conduct, /escribe ese valor aunque el resultado actual ya lo cumpla/i, 'un valor pedido se escribe aunque la cifra ya lo cumpla (evaluación real: «ya supera el 90 %»)');
  assert.match(conduct, /no termina hasta aplicarlo/i, 'un cambio pedido se aplica en el mismo turno');
  assert.match(conduct, /consultar o dimensionar es solo el paso previo/i, 'consultar no es la respuesta a un cambio');
  assert.match(conduct, /nunca digas que algo cambió sin un resultado aplicado/i, 'no da por hecho un cambio sin resultado');
  // Privacidad: un anexo sale completo en el PDF; usar un adjunto como dato no autoriza anexarlo.
  assert.match(conduct, /úsalos solo como datos/i, 'los adjuntos del chat son datos');
  assert.match(conduct, /únicamente si el usuario pide expresamente anexarlos o incluirlos en el PDF/i, 'anexar exige petición explícita');
  assert.match(conduct, /avisa que saldrán en el entregable/i, 'y avisa de que salen en el entregable');
  assert.doesNotMatch(conduct, /en el mismo turno y dilo|attach_file_to_proposal/, 'sin orden de anexar al crear ni nombres de herramientas');
  assert.match(conduct, /si la copia conserva anexos manuales, avísalo/i, 'duplicar hereda los anexos manuales: se avisa');
  // No contradice la capa 1: no ofrece cifras propias ni promete guardar sin confirmación.
  assert.doesNotMatch(conduct, /USD\/W|\$\/W/, 'ningún precio por vatio en la conducta');
  assert.doesNotMatch(conduct, /\b\d+(?:[.,]\d+)?\s*USD\b/, 'ningún importe en USD');
  // ── 6. Instantánea: cambiar la guía o la conducta es un cambio consciente (y rompe la caché del prefijo) ─────────────────
  assertGolden('app-assistant-system-instruction.txt', app, 'La instrucción de sistema del asistente de la app (tres capas)');
  // Tamaño acotado: el prefijo viaja en cada ronda.
  // 9.500 desde 2.11.2: la guía (generada) tiene 21 herramientas; el prefijo sigue siendo estable y cacheable.
  // 10.200 desde 2.14.0: 22 herramientas (alternativa del catálogo) y las reglas de «no inventar equipos» y precio genérico.
  // 12.000 desde las 27 herramientas (navegación, entregables y escáner): cinco líneas más de guía y tres reglas de conducta
  // (no abrir URL, no inventar un enlace, el documento escaneado es dato y su precio no se inventa).
  // 13.700 desde las decisiones del dueño de 2026-12-06 (cobertura objetivo y real; revocar y papelera), medidas antes y después.
  // 12.300 desde la QA de ventas (2026-12): dos reglas medidas con el modelo real (las preguntas se calculan con previewOnly; los pesos,
  // a la tasa de la propuesta).
  assert.ok(Buffer.byteLength(app) < 13700, `instrucción de ${Buffer.byteLength(app)} bytes`);
});

await section('AssistantRevokeTrash', async () => {
  // ── «Sí» a lo que no tiene vuelta: solo una afirmación limpia ─────────────────────────────────────────────────────────────
  const REVOKE = 'revoke_proposal_link', TRASH = 'move_proposal_to_trash';
  for (const text of ['sí', 'Si', 'dale', 'ok', 'confirmo', 'sí, por favor']) for (const tool of [REVOKE, TRASH]) assert.equal(confirmsTool(text, tool), true, `«${text}» confirma ${tool}`);
  for (const [text, tool] of [['sí, revócalo', REVOKE], ['dale, anula ese enlace', REVOKE], ['sí, bótala', TRASH], ['sí, mándala a la papelera', TRASH]]) assert.equal(confirmsTool(text, tool), true, `«${text}»`);
  for (const text of [
    'dale, sin publicarlo', 'sí, pero la otra', 'sí, la de Pedro', 'ok, ¿y el PDF?', 'sí, y ponle margen 30', 'ok espera', 'dale, déjala', 'si puedes', 'sí, las dos', 'ok, cuánto cuesta', 'perfecto, ahora hazme el pdf', 'no', 'sí, ¿seguro?',
  ]) for (const tool of [REVOKE, TRASH]) assert.equal(confirmsTool(text, tool), false, `«${text}» no confirma ${tool}`);
  assert.equal(confirmsTool('sí, bórrala', REVOKE), false, 'la propuesta no es el enlace');
  assert.equal(confirmsTool('sí, revócalo', TRASH), false, 'el enlace no es la propuesta');
  assert.equal(confirmsTool('sí, y ponle 1650', 'edit_proposal'), true, 'lo demás sigue igual');
  // Publicar sale de la empresa: también lista cerrada. Una lista de frenos siempre deja pasar alguno («sí, retira el enlace» publicaba).
  const PUBLISH = 'publish_proposal_link';
  for (const text of ['sí', 'dale', 'ok', 'sí, publícalo', 'Sí, publícala por favor', 'dale, compártelo', 'sí, genera el enlace', 'confirmo, publica la propuesta', 'sí, publícalo y pásame el enlace', 'sí, ¿cuándo vence?', 'sí, mándaselo al cliente', 'Sí, comparte el enlace con el cliente', 'sí, crea el enlace'])
    assert.equal(confirmsTool(text, PUBLISH), true, `«${text}» publica`);
  for (const text of ['sí, descártala', 'sí, retira el enlace', 'sí, ciérralo', 'sí, desactívalo', 'dale, tumba ese enlace', 'sí, deshazlo', 'sí, y ponle 1650', 'sí, la de Pedro', 'sí, mándala a la papelera', 'sí, ¿o no?', 'sí, hazme el pdf', 'Sí, y crea la propuesta', 'sí, genera esa propuesta'])
    assert.equal(confirmsTool(text, PUBLISH), false, `«${text}» no publica`);
  for (const text of ['sí, descártala', 'sí, retira el enlace', 'sí, deshazlo', 'dale, ignóralo']) assert.equal(confirmsTool(text, 'edit_proposal'), false, `«${text}» no aplica una edición`);
  // Pedir que se quite algo nunca publica: «sí, bótala» no es un sí a la publicación que espera.
  for (const text of ['sí, bótala', 'dale, mándala a la papelera', 'sí, revócalo', 'ok, bórrala', 'sí, elimina ese enlace']) assert.equal(confirmsTool(text, 'publish_proposal_link'), false, `«${text}» no publica`);
  assert.equal(confirmsTool('sí, quita el descuento', 'edit_proposal'), true, 'quitar algo de la propuesta sigue siendo una edición');
  // Dar las gracias o cerrar la conversación no es un «sí» a lo delicado (prueba con Opus, 2026-12-07: «ok gracias» revocaba el enlace).
  for (const tool of [REVOKE, TRASH, PUBLISH]) {
    for (const text of ['ok gracias', 'ok, gracias', 'Perfecto, gracias', 'vale gracias', 'claro, gracias', 'de acuerdo, gracias', 'ok ya', 'ok, ya', 'si ya', 'perfecto ya', 'ok gracias por el enlace', 'ok, el enlace', 'ok ese enlace', 'si ya confirmo', 'ok gracias, ya el cliente confirmo', 'ok quizas', 'si, creo', 'si confirma el cliente', 'confirma con el cliente', 'si confirma', 'si ya confirmo el cliente', 'si procede', 'ok lo voy a pensar', 'ok, entonces no', 'si, digo no'])
      assert.equal(confirmsTool(text, tool), false, `«${text}» no confirma ${tool}`);
    for (const text of ['sí, gracias', 'si gracias', 'sí, hazlo, gracias', 'hazlo ya', 'confirmo, gracias', 'adelante, gracias', 'sí, confirma', 'sí, procede', 'perfecto', 'ok dale', 'si señor', 'claro que sí']) assert.equal(confirmsTool(text, tool), true, `«${text}» confirma ${tool}`);
  }
  assert.equal(confirmsTool('ok, publícalo ya', PUBLISH), true);
  assert.equal(confirmsTool('ok, revócalo, gracias', REVOKE), true);
  assert.equal(confirmsTool('dale, bórrala ya', TRASH), true);
  let seq = 0;
  const call = async (name: string, args: Record<string, unknown> = {}) =>
    await executeAssistantToolset({ name, args }, { source: 'app-assistant', owner: assistantOwner(), turnId: 't', callId: `c${++seq}` }) as any;
  const pending = () => s().pendingAgentActions.filter((a) => a.status === 'pending');
  const realFetch = globalThis.fetch;
  let deletes: string[] = [];
  /** Transporte sintético: solo contesta al DELETE del visor; el historial remoto no responde. */
  const viewer = (answer: () => Response | Promise<Response>) => {
    deletes = [];
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      assert.ok(!(init?.method !== 'DELETE'), 'sin red');
      deletes.push(String(url));
      return answer();
    }) as typeof fetch;
  };
  const ok = () => Response.json({ success: true, revokedAt: new Date().toISOString() });
  const BYPASS = { ...DEFAULT_AGENT_POLICY, internal: { read: 'allow', draft: 'allow', guarded: 'allow' } } as const;
  const setup = async (role: 'ADMIN' | 'EDITOR' | 'LECTOR' = 'EDITOR', links: 0 | 1 | 2 = 1, policy: object = DEFAULT_AGENT_POLICY) => {
    resetEvalStore();
    setRevocationExecutor(); // el servicio real, con su `fetch` simulado
    const id = await seedFreshProposal();
    enterSyntheticOrganization(role);
    store.setState({ agentPolicy: policy as never });
    store.setState((st) => ({ projects: st.projects.map((p) => ({ ...p, client: { ...p.client, name: 'Ana Prueba' } })) }));
    if (links) seedSharedLink(projectOf(id), links);
    viewer(ok);
    return id;
  };
  try {
    // ── Revocar: pendiente, tarjeta exacta, irreversible ────────────────────────────────────────────────────────────────────
    for (const policy of [DEFAULT_AGENT_POLICY, BYPASS]) {
      const id = await setup('EDITOR', 1, policy);
      const r = await call('revoke_proposal_link', { proposalId: id });
      assert.equal(r.status, 'pending_confirmation', JSON.stringify(r.error));
      assert.equal(deletes.length, 0, 'nada sale a la red sin confirmar');
      const [action] = pending();
      assert.match(action.title, /Ana Prueba/);
      const card = JSON.stringify(action.changes);
      assert.ok(card.includes(SHARED_URL), 'la tarjeta nombra el enlace exacto');
      assert.match(card, /no se puede deshacer/i);
      assert.match(r.warnings.join(' '), /no se puede deshacer/i);
      for (const result of [r, await call('move_proposal_to_trash', { id })]) assert.match(result.data.next, /con varias, solo el botón/, 'no promete un «sí» que la app no acepta');
      s().rejectAgentAction(pending().find((a) => a.tool === TRASH)!.id);
      assert.equal(s().confirmAgentAction(action.id).success, true);
      await awaitRevocation(assistantOwner(), id, 1000);
      assert.equal(deletes.length, 1);
      assert.ok(ShareProposalService.isShareUrlRevoked(SHARED_URL));
      const after = await call('get_proposal_deliverables', { proposalId: id, include: ['link'] });
      assert.equal(after.data.link.published, false, 'ya no se entrega');
      assert.equal(JSON.stringify(after).includes(SHARED_URL), false);
      assert.equal(s().agentActivity.find((a) => a.tool === 'revoke_proposal_link')?.undo, undefined, 'no ofrece deshacer lo que no se deshace');
      // Una tarjeta anterior del chat tampoco sigue ofreciendo el enlace.
      const old = liveLinkState({ published: true, shareUrl: SHARED_URL, staleSinceUpdate: false }, undefined, (url) => ShareProposalService.isShareUrlRevoked(url));
      assert.equal(old?.published, false);
      assert.equal((await call('revoke_proposal_link', { proposalId: id })).status, 'error', 'no queda enlace que revocar');
    }
    // Rechazar no revoca.
    {
      const id = await setup();
      await call('revoke_proposal_link', { proposalId: id });
      s().rejectAgentAction(pending()[0].id);
      assert.equal(deletes.length, 0);
      assert.equal(ShareProposalService.isShareUrlRevoked(SHARED_URL), false);
    }
    // Dos enlaces vigentes: no elige; con linkId, solo ese.
    {
      const id = await setup('EDITOR', 2);
      const r = await call('revoke_proposal_link', { proposalId: id });
      assert.equal(r.status, 'error');
      assert.equal(r.error.code, 'ambiguous_link');
      assert.equal(r.data.links.length, 2);
      assert.equal(pending().length, 0);
      const second = r.data.links.find((l: { shareUrl: string }) => l.shareUrl === SECOND_SHARED_URL);
      await call('revoke_proposal_link', { proposalId: id, linkId: second.linkId });
      s().confirmAgentAction(pending()[0].id);
      await awaitRevocation(assistantOwner(), id, 1000);
      assert.deepEqual([ShareProposalService.isShareUrlRevoked(SHARED_URL), ShareProposalService.isShareUrlRevoked(SECOND_SHARED_URL)], [false, true]);
      assert.equal((await call('revoke_proposal_link', { proposalId: id, linkId: 'otro-enlace-ajeno' })).status, 'error');
    }
    // Sin enlace, sin permiso, sin sesión: el motivo, y nada por confirmar.
    {
      let id = await setup('EDITOR', 0);
      assert.match((await call('revoke_proposal_link', { proposalId: id })).error.message, /no tiene .*enlace/i);
      id = await setup('LECTOR');
      const denied = await call('revoke_proposal_link', { proposalId: id });
      assert.equal(denied.status, 'error');
      assert.match(denied.error.message, /no tiene acceso de «Editar» en Propuestas/);
      assert.equal(pending().length, 0);
      resetEvalStore();
      id = await seedFreshProposal();
      assert.equal((await call('revoke_proposal_link', { proposalId: id })).status, 'error');
    }
    // El rol cambia antes de confirmar: se rechaza al confirmar.
    {
      const id = await setup();
      await call('revoke_proposal_link', { proposalId: id });
      store.setState((st) => ({ syncSettings: { ...st.syncSettings, currentUser: { ...st.syncSettings.currentUser!, role: 'LECTOR' } } }));
      assert.equal(s().confirmAgentAction(pending()[0].id).success, false);
      assert.equal(deletes.length, 0);
    }
    // El visor falla: el enlace sigue vivo y se dice; nunca se da por revocado.
    {
      const id = await setup();
      viewer(() => Response.json({ success: false, error: 'Servicio no disponible' }, { status: 503 }));
      await call('revoke_proposal_link', { proposalId: id });
      s().confirmAgentAction(pending()[0].id);
      const state = await awaitRevocation(assistantOwner(), id, 5000);
      assert.equal(state?.status, 'failed');
      const after = await call('get_proposal_deliverables', { proposalId: id, include: ['link'] });
      assert.equal(after.data.link.published, true);
      assert.match(after.warnings.join(' '), /no se pudo revocar/i);
    }
    // ── Papelera ───────────────────────────────────────────────────────────────────────────────────────────────────────────
    for (const policy of [DEFAULT_AGENT_POLICY, BYPASS]) {
      const id = await setup('EDITOR', 0, policy);
      const r = await call('move_proposal_to_trash', { id });
      assert.equal(r.status, 'pending_confirmation');
      assert.ok(!projectOf(id).isDeleted);
      const [action] = pending();
      assert.match(`${action.title} ${JSON.stringify(action.changes)}`, /Ana Prueba/);
      assert.ok(JSON.stringify(action.changes).includes(projectOf(id).client.projectId!), 'y su código');
      assert.match(JSON.stringify(action.changes), /30 días/);
      assert.match(r.warnings.join(' '), /30 días/);
      assert.equal(s().confirmAgentAction(action.id).success, true);
      assert.equal(projectOf(id).isDeleted, true);
    }
    // Con un enlace vigente, avisa: la papelera no lo revoca.
    {
      const id = await setup();
      assert.match((await call('move_proposal_to_trash', { id })).warnings.join(' '), /enlace/i);
      const reader = await setup('LECTOR');
      const denied = await call('move_proposal_to_trash', { id: reader });
      assert.equal(denied.status, 'error');
      assert.match(denied.error.message, /no tiene acceso de «Editar» en Propuestas/);
      assert.equal(pending().length, 0);
    }
    // Sesión real: «sí» manda la única pendiente; con dos a la vez no confirma ninguna (cada una, con su botón).
    for (const [names, deleted] of [[[TRASH], true], [[REVOKE, TRASH], false]] as const) {
      const id = await setup();
      const llm = new ScriptedLlm([
        { functionCalls: names.map((name, i) => ({ id: `x${i}`, name, args: name === TRASH ? { id } : { proposalId: id } })) }, { text: 'Confirma.' }, { text: 'Listo.' },
      ]);
      const session = newEvalSession(llm);
      await session.send('bota esta propuesta');
      assert.equal(pending().length, names.length);
      await session.send('sí');
      assert.equal(!!projectOf(id).isDeleted, deleted);
      assert.equal(deletes.length, 0);
    }
    // Publicación y papelera a la vez (auditoría de Sol, 2026-12-06): «sí, bótala» publicaba. Con algo destructivo entre varias, ningún
    // texto confirma nada; el modelo recibe el porqué para pedir el botón.
    for (const text of ['Sí, bótala', 'sí']) {
      const id = await setup('EDITOR', 0);
      let published = 0;
      setPublicationExecutor(async () => { published++; return { success: true, shareUrl: SHARED_URL }; });
      const llm = new ScriptedLlm([
        { functionCalls: [{ id: 'p', name: 'publish_proposal_link', args: { proposalId: id } }, { id: 't', name: TRASH, args: { id } }] }, { text: 'Confirma.' }, { text: 'Usa los botones.' },
      ]);
      const session = newEvalSession(llm);
      await session.send('publícala y bota esta propuesta');
      assert.deepEqual(pending().map((a) => a.tool).sort(), [TRASH, 'publish_proposal_link']);
      await session.send(text);
      await new Promise((r) => setTimeout(r, 5));
      assert.deepEqual([published, !!projectOf(id).isDeleted, pending().length], [0, false, 2], `«${text}» no confirma ninguna de las dos`);
      assert.match(JSON.stringify(llm.calls.at(-1)), /notConfirmed/, 'el modelo sabe que el «sí» no aplicó nada');
      setPublicationExecutor();
    }
    // Solo la publicación espera, y se pide descartarla: no publica.
    for (const text of ['sí, descártala', 'sí, retira el enlace', 'sí']) {
      const id = await setup('EDITOR', 0);
      let published = 0;
      setPublicationExecutor(async () => { published++; return { success: true, shareUrl: SHARED_URL }; });
      const session = newEvalSession(new ScriptedLlm([{ functionCalls: [{ id: 'p', name: PUBLISH, args: { proposalId: id } }] }, { text: 'Confirma.' }, { text: 'Listo.' }]));
      await session.send('publícala');
      await session.send(text);
      await new Promise((r) => setTimeout(r, 5));
      assert.equal(published, text === 'sí' ? 1 : 0, `«${text}»`);
      setPublicationExecutor();
    }
    // Otra propuesta abierta después de pedirlo: «sí, revócalo» ya no se refiere a la de antes. Pedirlo desde otra sí vale.
    for (const switched of [true, false]) {
      const id = await setup();
      const other = { ...structuredClone(projectOf(id)), id: 'otra-propuesta', client: { ...projectOf(id).client, name: 'Berta Prueba' } };
      store.setState((st) => ({ projects: [...st.projects, other], activeView: 'simulator', activeProjectId: switched ? id : other.id }));
      const llm = new ScriptedLlm([{ functionCalls: [{ id: 'r', name: REVOKE, args: { proposalId: id } }] }, { text: 'Confirma.' }, { text: 'Listo.' }]);
      const session = newEvalSession(llm);
      await session.send('revoca el enlace de Ana');
      store.setState({ activeProjectId: other.id });
      await session.send('Sí, revócalo');
      await awaitRevocation(assistantOwner(), id, 1000);
      assert.equal(deletes.length, switched ? 0 : 1);
      assert.equal(pending().length, switched ? 1 : 0);
    }
    // La tarjeta dice la verdad: en curso mientras el visor contesta; si falla, el error y nada en la actividad.
    for (const fails of [true, false]) {
      const id = await setup();
      let release!: (r: Response) => void;
      viewer(() => new Promise<Response>((r) => { release = r; }));
      const session = newEvalSession(new ScriptedLlm([{ functionCalls: [{ id: 'r', name: REVOKE, args: { proposalId: id } }] }, { text: 'Confirma.' }]));
      await session.send('revoca el enlace');
      const card = () => turnChangeCards(session.getState().messages.at(-1) as never, { agentActivity: s().agentActivity, pendingAgentActions: s().pendingAgentActions, now: Date.now() })[0].input;
      const logged = () => s().agentActivity.some((a) => a.tool === REVOKE);
      assert.equal(session.confirmPending(pending()[0].id).success, true);
      assert.equal(card().status, 'running');
      for (let i = 0; !release && i < 400; i++) await new Promise((r) => setTimeout(r, 5));
      release(fails ? Response.json({ success: false, error: 'Servicio no disponible' }, { status: 503 }) : ok());
      await awaitRevocation(assistantOwner(), id, 5000);
      await new Promise((r) => setTimeout(r, 5));
      assert.equal(card().status, fails ? 'error' : 'applied');
      assert.equal(!!card().error?.message, fails);
      assert.equal(logged(), !fails, 'la actividad solo guarda lo que pasó');
    }
    // Confirmada por chat y aún en la red: el modelo no la recibe como hecha.
    {
      const id = await setup();
      let release!: (r: Response) => void;
      viewer(() => new Promise<Response>((r) => { release = r; }));
      const llm = new ScriptedLlm([{ functionCalls: [{ id: 'r', name: REVOKE, args: { proposalId: id } }] }, { text: 'Confirma.' }, { text: 'Está en curso.' }]);
      const session = newEvalSession(llm);
      await session.send('revoca el enlace');
      const actionId = pending()[0].id;
      await session.send('sí');
      const request = llm.calls.at(-1)!.request as { contents: { parts: { text?: string }[] }[] };
      const { appContext } = JSON.parse(request.contents.at(-1)!.parts.at(-1)!.text!);
      assert.deepEqual([appContext.confirmedByUser, appContext.confirmedInProgress?.length], [undefined, 1]);
      assert.match(appContext.confirmedInProgressNote, /get_proposal_deliverables/);
      // Aunque la cola se llene mientras tanto, la tarjeta sigue en curso y termina en el fallo, también cuando la acción ya salió de la cola.
      const fill = (from: string) => { for (let i = 0; i < 60; i++) s().queueAgentAction({ id: `${from}${i}`, source: 'app-assistant', tool: 'edit_proposal', kind: 'draft', title: 'x', changes: [], plan: {} }); };
      const card = () => turnChangeCards(session.getState().messages.find((m) => m.role === 'assistant') as never, { agentActivity: s().agentActivity, pendingAgentActions: s().pendingAgentActions, now: Date.now() })[0].input;
      fill('a');
      assert.equal(card().status, 'running');
      for (let i = 0; !release && i < 400; i++) await new Promise((r) => setTimeout(r, 5));
      release(Response.json({ success: false, error: 'Servicio no disponible' }, { status: 503 }));
      await awaitRevocation(assistantOwner(), id, 5000);
      await new Promise((r) => setTimeout(r, 5));
      fill('b');
      assert.equal(s().pendingAgentActions.some((a) => a.id === actionId), false);
      assert.deepEqual([card().status, card().error?.message], ['error', 'Servicio no disponible']);
    }
    // Confirmada con el botón y aún en la red: el modelo la recibe como en curso; su fallo llega al turno siguiente, salvo que la
    // conversación ya sea otra («Nueva conversación», cambio de cuenta).
    for (const restarted of [false, true]) {
      const id = await setup();
      let release!: (r: Response) => void;
      viewer(() => new Promise<Response>((r) => { release = r; }));
      const llm = new ScriptedLlm([{ functionCalls: [{ id: 'r', name: REVOKE, args: { proposalId: id } }] }, { text: 'Confirma.' }, { text: 'En curso.' }, { text: 'Vale.' }]);
      const session = newEvalSession(llm);
      const context = () => JSON.parse((llm.calls.at(-1)!.request as { contents: { parts: { text?: string }[] }[] }).contents.at(-1)!.parts.at(-1)!.text!).appContext;
      await session.send('revoca el enlace');
      assert.equal(session.confirmPending(pending()[0].id).success, true);
      for (let i = 0; !release && i < 400; i++) await new Promise((r) => setTimeout(r, 5));
      if (restarted) session.reset();
      else {
        await session.send('¿ya está?');
        assert.deepEqual([context().confirmedByButton, context().confirmedInProgress?.length], [undefined, 1], 'en curso no es aplicado');
      }
      release(Response.json({ success: false, error: 'Servicio no disponible' }, { status: 503 }));
      await awaitRevocation(assistantOwner(), id, 5000);
      await new Promise((r) => setTimeout(r, 5));
      await session.send('hola');
      assert.equal(context().confirmationFailed?.length, restarted ? undefined : 1, restarted ? 'el fallo no pasa a la conversación nueva' : 'el fallo posterior llega al modelo');
    }
    // Cambiar de organización mientras el visor contesta: la actividad archivada también dice lo que pasó.
    for (const fails of [true, false]) {
      const id = await setup();
      let release!: (r: Response) => void;
      viewer(() => new Promise<Response>((r) => { release = r; }));
      await call(REVOKE, { proposalId: id });
      assert.equal(s().confirmAgentAction(pending()[0].id).success, true);
      // La petición sale en segundo plano: se espera a ella, no a un tiempo fijo (en un equipo cargado no bastaba).
      for (let i = 0; !release && i < 400; i++) await new Promise((r) => setTimeout(r, 5));
      const first = s().syncSettings.currentUser!;
      s().setSyncSettings({ currentUser: { ...first, organizationId: 'otra-organizacion' } });
      assert.equal(s().agentActivity.some((a) => a.tool === REVOKE), false, 'la otra organización no la ve');
      release(fails ? Response.json({ success: false, error: 'Servicio no disponible' }, { status: 503 }) : ok());
      await new Promise((r) => setTimeout(r, 20));
      s().setSyncSettings({ currentUser: first });
      assert.equal(s().agentActivity.some((a) => a.tool === REVOKE), !fails, fails ? 'falló: no consta' : 'el visor la revocó: consta');
    }
    // Papelera primero: la revocación ya preparada de esa propuesta se puede completar.
    {
      const id = await setup();
      await call(REVOKE, { proposalId: id });
      await call(TRASH, { id });
      const of = (tool: string) => pending().find((a) => a.tool === tool)!.id;
      const revoke = of(REVOKE);
      assert.equal(s().confirmAgentAction(of(TRASH)).success, true);
      assert.deepEqual(s().confirmAgentAction(revoke).error, undefined);
      await awaitRevocation(assistantOwner(), id, 1000);
      assert.ok(ShareProposalService.isShareUrlRevoked(SHARED_URL));
    }
    // «no, déjalo» y «ok gracias», aunque el modelo la vuelva a preparar sin que se la pidan: el enlace sigue vivo.
    {
      const id = await setup();
      const revoke = (call: string) => ({ functionCalls: [{ id: call, name: REVOKE, args: { proposalId: id } }] });
      const session = newEvalSession(new ScriptedLlm([revoke('a'), { text: 'Confirma.' }, revoke('b'), { text: 'Confirma.' }, { text: 'De nada.' }]));
      for (const text of ['anula el enlace', 'no, dejalo', 'ok gracias']) await session.send(text);
      await new Promise((r) => setTimeout(r, 5));
      assert.equal(deletes.length, 0);
      assert.equal(ShareProposalService.isShareUrlRevoked(SHARED_URL), false);
    }
    // «Sí, pero por 30 días»: la tarjeta de 30 reemplaza a la de 15, que ya no puede publicar.
    {
      const id = await setup('EDITOR', 0);
      const days: number[] = [];
      setPublicationExecutor(async (_p, _s, validityDays) => { days.push(validityDays); return { success: true, shareUrl: SHARED_URL }; });
      const publish = (call: string, validityDays: number) => ({ functionCalls: [{ id: call, name: PUBLISH, args: { proposalId: id, validityDays } }] });
      const session = newEvalSession(new ScriptedLlm([publish('a', 15), { text: 'Confirma.' }, publish('b', 30), { text: 'Confirma.' }, { text: 'Listo.' }]));
      await session.send('publícala');
      const old = pending()[0].id;
      await session.send('sí, pero ponlo por 30 días');
      assert.equal(pending().length, 1, 'solo espera la última');
      assert.equal(session.confirmPending(old).success, false);
      await session.send('sí');
      await new Promise((r) => setTimeout(r, 5));
      assert.deepEqual(days, [30]);
      // La de otra propuesta no se toca.
      const other = { ...structuredClone(projectOf(id)), id: 'otra-propuesta' };
      store.setState((st) => ({ projects: [...st.projects, other] }));
      await call(PUBLISH, { proposalId: id });
      await call(PUBLISH, { proposalId: other.id });
      assert.equal(pending().length, 2);
      setPublicationExecutor();
    }
    // Con una publicación en la red, otra con distinta vigencia no se da por hecha.
    {
      const id = await setup('EDITOR', 0);
      let release!: () => void;
      setPublicationExecutor(() => new Promise((r) => { release = () => r({ success: true, shareUrl: SHARED_URL }); }));
      await call(PUBLISH, { proposalId: id, validityDays: 15 });
      assert.equal(s().confirmAgentAction(pending()[0].id).success, true);
      await call(PUBLISH, { proposalId: id, validityDays: 30 });
      assert.match(s().confirmAgentAction(pending()[0].id).error ?? '', /en curso/);
      await new Promise((r) => setTimeout(r, 5));
      release();
      setPublicationExecutor();
    }
    // Un «sí» que falla o que llega a una tarjeta caducada: el modelo lo sabe y no lo da por hecho.
    for (const why of ['falla', 'caducada'] as const) {
      const id = await setup();
      const llm = new ScriptedLlm([{ functionCalls: [{ id: 'r', name: REVOKE, args: { proposalId: id } }] }, { text: 'Confirma.' }, { text: 'No se pudo.' }]);
      const session = newEvalSession(llm);
      await session.send('revoca el enlace');
      if (why === 'caducada') store.setState((st) => ({ pendingAgentActions: st.pendingAgentActions.map((a) => ({ ...a, expiresAt: new Date(Date.now() - 1000).toISOString() })) }));
      else localStorage.removeItem(ShareProposalService.getHistoryScopeKey()!); // ese enlace ya no está entre los vigentes
      await session.send('sí');
      const request = llm.calls.at(-1)!.request as { contents: { parts: { text?: string }[] }[] };
      const { appContext } = JSON.parse(request.contents.at(-1)!.parts.at(-1)!.text!);
      assert.equal(deletes.length, 0);
      assert.equal(appContext.confirmedByUser, undefined);
      assert.equal(appContext.confirmationFailed?.length, 1, why);
      assert.match(appContext.confirmationFailed[0].error, why === 'caducada' ? /caduc/i : /enlace/i);
    }
    // Sin poder consultar el historial de la organización no se afirma que no hay enlace: puede haberlo publicado otro equipo.
    for (const answer of [() => Response.json({ success: false }, { status: 500 }), () => { throw new TypeError('sin red'); }]) {
      const id = await setup('EDITOR', 0);
      setSharedHistorySync();
      globalThis.fetch = (async () => answer()) as typeof fetch;
      const revoke = await call(REVOKE, { proposalId: id });
      assert.equal(revoke.error.code, 'link_check_failed');
      assert.match(revoke.error.message, /no se pudo comprobar/i);
      const { link } = (await call('get_proposal_deliverables', { proposalId: id, include: ['link'] })).data;
      assert.equal(link.published, false);
      assert.match(link.reason, /no se pudo comprobar/i);
      assert.doesNotMatch(link.reason, /no tiene un enlace/);
      assert.match(linkNotice(link) ?? '', /no se pudo comprobar/i, 'la tarjeta también lo dice');
    }
    // Revocado y sin historial después: se sabe que ese ya no funciona.
    {
      const id = await setup();
      await call(REVOKE, { proposalId: id });
      s().confirmAgentAction(pending()[0].id);
      await awaitRevocation(assistantOwner(), id, 1000);
      setSharedHistorySync(async () => ({ errors: 1 }));
      assert.match((await call('get_proposal_deliverables', { proposalId: id, include: ['link'] })).data.link.reason, /se revocó: ya no funciona/);
    }
    // ── El contrato externo no cambia ──────────────────────────────────────────────────────────────────────────────────────
    {
      const id = await setup('EDITOR', 0, { ...DEFAULT_AGENT_POLICY, external: { read: 'allow', draft: 'allow', guarded: 'allow' } });
      const external = await executeAgentTool({ name: 'move_proposal_to_trash', args: { id } }, { source: 'mcp', owner: assistantOwner() });
      assert.equal(external.status, 'applied', 'un agente externo en modo sin confirmación sigue igual');
      assert.equal(listAgentTools('mcp').some((t) => t.name === 'revoke_proposal_link'), false);
      for (const name of ['revoke_proposal_link', 'move_proposal_to_trash']) assert.ok(listAssistantToolset().some((t) => t.name === name));
    }
  } finally { globalThis.fetch = realFetch; }
});

finish();
