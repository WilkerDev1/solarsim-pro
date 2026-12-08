// Navegación autorizada del asistente (`navigate_app_view`): lista CERRADA de vistas (nunca URL ni rutas), propuesta activa
// o visible para las vistas de propuesta, lo que oculta la organización se rechaza, y navegar no pierde ni la conversación
// ni la propuesta activa (tampoco al entrar o salir del documento). `chatHidden` avisa de las vistas que tapan el chat.
import assert from 'node:assert/strict';
import { useSimulationStore } from '../store/useSimulationStore';
import { BENCHMARK_PROJECT } from '../engine/referenceCase';
import { DEFAULT_EQUIPMENT_CATALOG } from '../data/defaultEquipmentCatalog';
import { DEFAULT_SIMULATION_SETTINGS } from '../store/defaultSimulationSettings';
import { DEFAULT_AGENT_POLICY } from '../store/slices/agentSlice';
import { DEFAULT_FEATURE_SETTINGS } from '../../shared/applicationFeatures';
import { EMPTY_UNDO_HISTORY } from '../store/undo/projectUndoJournal';
import { assistantOwner } from '../features/assistant/tools';
import { executeAssistantToolset, listAssistantToolset } from '../features/agentTools/appAssistant/toolset';
import { resetAssistantToolPorts, setAssistantToolPorts, type NavigationEffect } from '../features/agentTools/appAssistant/ports';
import { ASSISTANT_APP_VIEWS, ASSISTANT_SETTINGS_TABS, resolveNavigation, type NavigationState } from '../features/agentTools/appAssistant/navigation';
import { createAssistantSession } from '../features/assistant/session/assistantSession';
import { applyNavigationEffect, navigateToProposal } from '../features/assistant/session/navigation';
import type { ProjectSimulation } from '../types';

const store = useSimulationStore;
const s = () => store.getState();
const project = (id: string): ProjectSimulation => ({ ...structuredClone(BENCHMARK_PROJECT), id, syncStatus: 'local_only' });
const reset = (patch: Record<string, unknown> = {}) => store.setState({
  appAssistantEnabled: true, workspaceScope: 'local', projects: [project('p1'), project('p2')], activeProjectId: 'p1', activeView: 'simulator',
  isTrashActive: false, isSettingsModalOpen: false, equipmentCatalog: structuredClone(DEFAULT_EQUIPMENT_CATALOG), sessionGeneration: 0,
  defaultSimulationSettings: DEFAULT_SIMULATION_SETTINGS, localFeatureSettings: { ...DEFAULT_FEATURE_SETTINGS, quotations: true },
  agentPolicy: DEFAULT_AGENT_POLICY, agentActivity: [], pendingAgentActions: [], undoHistory: EMPTY_UNDO_HISTORY, quotations: [],
  syncSettings: { ...s().syncSettings, currentUser: null, authToken: null, autoSyncEnabled: false },
  ...patch,
});
let seq = 0;
const run = (args: Record<string, unknown>) => executeAssistantToolset({ name: 'navigate_app_view', args }, { source: 'app-assistant', owner: assistantOwner(), turnId: 'turn-nav', callId: `c${seq++}` });
const state = (patch: Partial<NavigationState> = {}): NavigationState => ({
  activeProjectId: 'p1', isProposalVisible: (id) => id === 'p1' || id === 'p2', isQuotationVisible: (id) => id === 'q1',
  features: { quotations: true, clientsDirectory: true }, ...patch,
});

// ── 1. Lista cerrada: once vistas, ocho pestañas; nada más se abre ──────────────────────────────────────────────────────
assert.deepEqual([...ASSISTANT_APP_VIEWS], ['dashboard', 'project-hub', 'simulator', 'pdf-preview', 'quotations-hub', 'quotation-editor', 'quotation-library', 'clients-hub', 'companies-hub', 'trash', 'settings']);
reset();
{
  const definition = listAssistantToolset().find((d) => d.name === 'navigate_app_view')!;
  assert.equal(definition.kind, 'read');
  assert.deepEqual(definition.inputSchema.properties!.view.enum, [...ASSISTANT_APP_VIEWS], 'el esquema declara exactamente la lista cerrada');
  assert.deepEqual(definition.inputSchema.properties!.settingsTab.enum, [...ASSISTANT_SETTINGS_TABS]);
  assert.deepEqual(Object.keys(definition.inputSchema.properties!).sort(), ['proposalId', 'quotationId', 'settingsTab', 'view'], 'sin campos de URL, ruta ni comando');
  for (const view of ['https://evil.example/x', 'file:///etc/passwd', '../settings', 'shell', 'javascript:alert(1)', '']) {
    const rejected = resolveNavigation({ view }, state());
    assert.equal(rejected.ok, false, view);
    assert.equal(!rejected.ok && rejected.code, 'unknown_view');
  }
  assert.deepEqual(resolveNavigation({ view: 'settings', settingsTab: 'https://evil.example' }, state()), { ok: false, code: 'invalid_settings_tab', message: (resolveNavigation({ view: 'settings', settingsTab: 'x' }, state()) as { message: string }).message });
}

// ── 2. Vistas de propuesta: la activa o un proposalId visible; si falta, needs_proposal ─────────────────────────────────
for (const view of ['project-hub', 'simulator', 'pdf-preview']) {
  const none = resolveNavigation({ view }, state({ activeProjectId: null }));
  assert.equal(!none.ok && none.code, 'needs_proposal', view);
  const hidden = resolveNavigation({ view, proposalId: 'de-otra-organizacion' }, state());
  assert.equal(!hidden.ok && hidden.code, 'needs_proposal', `${view}: una propuesta no visible no se abre`);
  assert.deepEqual(resolveNavigation({ view }, state()), { ok: true, view, proposalId: 'p1', chatHidden: false }, `${view}: usa la activa`);
  assert.deepEqual(resolveNavigation({ view, proposalId: 'p2' }, state()), { ok: true, view, proposalId: 'p2', chatHidden: false });
}

// ── 3. Lo que oculta la organización se rechaza; el editor exige una cotización visible ─────────────────────────────────
for (const view of ['quotations-hub', 'quotation-editor', 'quotation-library']) {
  const off = resolveNavigation({ view, quotationId: 'q1' }, state({ features: { quotations: false, clientsDirectory: true } }));
  assert.equal(!off.ok && off.code, 'hidden_by_organization', view);
}
assert.equal((resolveNavigation({ view: 'clients-hub' }, state({ features: { quotations: true, clientsDirectory: false } })) as { code: string }).code, 'hidden_by_organization');
assert.equal((resolveNavigation({ view: 'quotation-editor' }, state()) as { code: string }).code, 'needs_quotation');
assert.equal((resolveNavigation({ view: 'quotation-editor', quotationId: 'ajena' }, state()) as { code: string }).code, 'needs_quotation');
assert.deepEqual(resolveNavigation({ view: 'quotation-editor', quotationId: 'q1' }, state()), { ok: true, view: 'quotation-editor', quotationId: 'q1', chatHidden: false });

// ── 4. chatHidden: Ajustes y la papelera tapan el chat; el resto no ─────────────────────────────────────────────────────
for (const view of ASSISTANT_APP_VIEWS) {
  const resolved = resolveNavigation({ view, quotationId: 'q1' }, state());
  assert.equal(resolved.ok && resolved.chatHidden, view === 'settings' || view === 'trash', view);
}
// Navegar a otra vista nunca arrastra un proposalId: la propuesta activa no es parte del efecto.
for (const view of ['dashboard', 'clients-hub', 'companies-hub', 'trash', 'settings', 'quotations-hub']) {
  const resolved = resolveNavigation({ view, proposalId: 'p2' }, state());
  assert.equal(resolved.ok && 'proposalId' in resolved && resolved.proposalId !== undefined, false, `${view}: no cambia de propuesta`);
}

// ── 5. Por la herramienta: sin puerto no navega; el esquema rechaza una URL antes de llegar al puerto ───────────────────
reset();
resetAssistantToolPorts();
{
  const unavailable = await run({ view: 'dashboard' });
  assert.equal(unavailable.status, 'error');
  assert.equal(unavailable.error?.code, 'not_available');
  assert.equal(s().activeView, 'simulator');
}
const effects: NavigationEffect[] = [];
setAssistantToolPorts({ navigate: (effect) => { effects.push(effect); applyNavigationEffect(effect); } });
{
  const url = await run({ view: 'https://evil.example/phishing' });
  assert.equal(url.status, 'error');
  assert.equal(url.error?.code, 'invalid_arguments');
  const extra = await run({ view: 'dashboard', url: 'https://evil.example' });
  assert.equal(extra.error?.code, 'invalid_arguments', 'un campo que no está en el esquema se rechaza');
  assert.equal(effects.length, 0, 'nada llegó al puerto');
  assert.equal(s().activeView, 'simulator');
}

// ── 6. Navegar conserva la conversación y la propuesta activa (también al entrar y salir del documento) ─────────────────
{
  const session = createAssistantSession();
  session.setDraft('borrador que no se pierde');
  session.setPanelOpen(true);
  const before = session.getState();
  const journey: [Record<string, unknown>, { view: string; trash?: boolean; settings?: boolean }][] = [
    [{ view: 'pdf-preview' }, { view: 'pdf-preview' }],
    [{ view: 'simulator' }, { view: 'simulator' }],
    [{ view: 'pdf-preview' }, { view: 'pdf-preview' }],
    [{ view: 'project-hub' }, { view: 'project-hub' }],
    [{ view: 'clients-hub' }, { view: 'clients-hub' }],
    [{ view: 'trash' }, { view: 'dashboard', trash: true }],
    [{ view: 'companies-hub' }, { view: 'companies-hub' }],
    [{ view: 'settings', settingsTab: 'ai' }, { view: 'companies-hub', settings: true }],
    [{ view: 'dashboard' }, { view: 'dashboard' }],
    [{ view: 'simulator' }, { view: 'simulator' }],
  ];
  for (const [args, expected] of journey) {
    const result = await run(args);
    assert.equal(result.status, 'ok', `${JSON.stringify(args)}: ${result.error?.message}`);
    const data = result.data as { view: string; chatHidden: boolean; note?: string };
    assert.equal(data.view, args.view);
    assert.equal(data.chatHidden, args.view === 'trash' || args.view === 'settings');
    if (data.chatHidden) assert.match(data.note ?? '', /conversación sigue intacta/);
    assert.equal(s().activeView, expected.view, JSON.stringify(args));
    assert.equal(s().isTrashActive, !!expected.trash, `${JSON.stringify(args)}: papelera`);
    assert.equal(s().activeProjectId, 'p1', `${JSON.stringify(args)}: la propuesta activa se conserva`);
    assert.equal(session.getState(), before, `${JSON.stringify(args)}: la sesión (conversación, borrador, panel) no cambia`);
    if (expected.settings) { assert.equal(s().isSettingsModalOpen, true); assert.equal(s().settingsActiveTab, 'ai'); s().closeSettingsModal(); }
  }
  assert.equal(session.getState().draft, 'borrador que no se pierde');
  // Abrir OTRA propuesta solo cuando se pide con su id.
  const other = await run({ view: 'simulator', proposalId: 'p2' });
  assert.equal(other.status, 'ok');
  assert.equal(s().activeProjectId, 'p2');
  assert.equal(other.proposalId, 'p2');
  assert.equal(session.getState(), before);
}

// ── 7. Con la política de la organización apagada, la herramienta responde hidden_by_organization y no navega ───────────
reset({ localFeatureSettings: { ...DEFAULT_FEATURE_SETTINGS, quotations: false } });
effects.length = 0;
{
  const hidden = await run({ view: 'quotations-hub' });
  assert.equal(hidden.status, 'error');
  assert.equal(hidden.error?.code, 'hidden_by_organization');
  assert.equal(effects.length, 0);
  assert.equal(s().activeView, 'simulator');
}
// Sin propuesta activa ni id: needs_proposal, y la vista no cambia.
reset({ activeProjectId: '', activeView: 'dashboard' });
{
  const missing = await run({ view: 'pdf-preview' });
  assert.equal(missing.error?.code, 'needs_proposal');
  assert.equal(s().activeView, 'dashboard');
  const trashed = await run({ view: 'simulator', proposalId: 'no-existe' });
  assert.equal(trashed.error?.code, 'needs_proposal');
}
// ── 8. Shell móvil: navegar muestra la vista (mobileSurface → view) y «Chat» vuelve sin perder nada ────────────────────
reset({ activeView: 'dashboard', mobileSurface: 'chat' });
{
  const { openAssistant } = await import('../features/assistant/assistantEntry');
  const session = createAssistantSession();
  session.setDraft('conversación móvil');
  session.setPanelOpen(true);
  const toSimulator = await run({ view: 'simulator' });
  assert.equal(toSimulator.status, 'ok');
  assert.equal(s().mobileSurface, 'view', 'navegar desde el chat enseña la vista pedida en móvil');
  assert.equal(s().activeView, 'simulator');
  openAssistant('dock-menu', { session });
  assert.equal(s().mobileSurface, 'chat', '«Chat» vuelve a la conversación');
  const toPdf = await run({ view: 'pdf-preview' });
  assert.equal(toPdf.status, 'ok');
  assert.equal(s().mobileSurface, 'view');
  assert.equal(s().activeView, 'pdf-preview');
  openAssistant('dock-menu', { session });
  assert.equal(s().mobileSurface, 'chat', '«Chat» desde el documento a pantalla completa vuelve a la conversación');
  assert.equal(s().activeView, 'pdf-preview', 'la vista sigue montada detrás');
  assert.equal(s().activeProjectId, 'p1', 'la propuesta activa se conserva');
  assert.equal(session.getState().draft, 'conversación móvil');
  // Ajustes es un modal: no cambia de superficie.
  await run({ view: 'settings', settingsTab: 'ai' });
  assert.equal(s().mobileSurface, 'chat');
  s().closeSettingsModal();
  // open_proposal (explícito) también enseña la vista.
  setAssistantToolPorts({ openProposal: (input) => navigateToProposal(input) });
  const opened = await executeAssistantToolset({ name: 'open_proposal', args: { proposalId: 'p2', view: 'simulator' } }, { source: 'app-assistant', owner: assistantOwner(), turnId: 'turn-nav', callId: `c${seq++}` });
  assert.equal(opened.status, 'ok', opened.error?.message);
  assert.equal(s().activeProjectId, 'p2');
  assert.equal(s().mobileSurface, 'view');
}
resetAssistantToolPorts();

console.log('PASS: assistant navigation is a closed list that keeps the conversation and the active proposal.');
