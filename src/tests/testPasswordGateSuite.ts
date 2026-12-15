// Suite consolidada «Password gate». Cada sección es una suite original (su nombre) con todas sus comprobaciones; el kit
// restaura store, fetch y localStorage entre secciones.
import { isolateStore, section, suite } from './support/testKitB';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ElectronMcpApi, McpInvokeMessage, McpRendererSnapshot } from '../../shared/agentTools/bridge';
import type { AgentToolDefinition, AgentToolOutcome } from '../../shared/agentTools/types';
import { featureScope } from '../../shared/applicationFeatures';
import { calculateProjectFinancialSummary } from '../engine/financeEngine';
import { BENCHMARK_PROJECT } from '../engine/referenceCase';
import { resetAssistantToolPorts } from '../features/agentTools/appAssistant/ports';
import { executeAssistantToolset } from '../features/agentTools/appAssistant/toolset';
import { connectMcpBridge } from '../features/agentTools/mcpBridge';
import { executeAgentTool, runNativeTool } from '../features/agentTools/registry';
import { ensureAiAccess } from '../features/ai/aiClient';
import { createAssistantSession, type SessionMessage } from '../features/assistant/session/assistantSession';
import { assistantOwner } from '../features/assistant/tools';
import { accessGateStage, accessHold, passwordChangePending, shouldShowAccessGate } from '../features/session/accessGate';
import { sessionStatus } from '../features/session/cloudAccess';
import { ReauthDialog } from '../features/session/components/ReauthDialog';
import { PlatformShell } from '../platform/PlatformShell';
import { ShareProposalService } from '../services/shareProposalService';
import { fetchWithSessionRetry, SyncService } from '../services/syncService';
import { hydrateSimulationStore } from '../store/persistence/hydrateSimulationStore';
import { DEFAULT_AGENT_POLICY } from '../store/slices/agentSlice';
import { useSimulationStore as store, flushSimulationStorePersistence } from '../store/useSimulationStore';
import type { ProjectSimulation } from '../types';
import { emptyQuotationLibrary } from '../types/quotationLibrary';
import { ScriptedLlm } from './support/scriptedLlm';
import { installSyntheticAccountsApi, sleep, until, withOnline, json } from './support/syntheticAccountsApi';

const done = suite('Password gate');
isolateStore(store);

/**
 * Con la app abierta, el cambio de contraseña obligatorio es un modal: App sigue montada (con sus borradores) y con ella el
 * puente MCP, el asistente y la sincronización. Nada de eso puede actuar hasta que se cambie, y todo vuelve después sin
 * remontar. Transporte sintético.
 */
await section('PasswordGateAgents', async () => {
  const serverUrl = 'https://puerta-agentes.example.invalid';
  const org = 'org-puerta';
  const TEMP = 'temporal-sintetica-1';
  const CODE = 'password_change_required';
  const api = installSyntheticAccountsApi(serverUrl, org, [{ id: 'u-caro', name: 'Carolina', email: 'carolina@example.invalid', password: TEMP, role: 'EDITOR' }]);
  const caro = api.user('u-caro');
  const initial = { ...store.getState() };
  const s = () => store.getState();
  const project = () => ({ ...structuredClone(BENCHMARK_PROJECT), id: 'p-abierta', organizationId: org, syncServerUrl: serverUrl, version: 1, baseVersion: 1, syncStatus: 'synced', updatedAt: '2026-12-01T00:00:00.000Z' }) as ProjectSimulation;
  const coverage = (value: number) => ({ name: 'propose_project_update', args: { id: 'p-abierta', title: 'Cobertura', edits: [{ section: 'rates', field: 'targetCoveragePct', valueJson: String(value) }] } });
  const covered = () => s().projects.find((p) => p.id === 'p-abierta')!.rates.targetCoveragePct;
  const codeOf = (outcome: AgentToolOutcome | undefined) => (outcome?.status === 'error' ? outcome.code : outcome?.status);
  async function start() {
    store.setState(initial, true);
    store.setState({
      syncSettings: { serverUrl, authToken: null, currentUser: null, autoSyncEnabled: false, lastSyncTimestamp: null }, workspaceScope: 'local', organizationWorkspaces: {}, projects: [], activeProjectId: '',
      accessBootstrap: null, accessBootstrapRun: null, agentPolicy: DEFAULT_AGENT_POLICY, agentActivity: [], pendingAgentActions: [], appAssistantEnabled: true, geminiApiKey: 'clave-local-sintetica', geminiModel: 'gemini-4-hydrogen',
    });
    Object.assign(caro, { password: TEMP, mustChangePassword: false, isActive: true });
    api.failPush = false;
    assert.equal((await s().loginUser(caro.email, TEMP)).success, true);
    assert.deepEqual(await s().runAccessBootstrap(), { status: 'done' });
    await sleep(30);
    store.setState({ projects: [project()], activeProjectId: 'p-abierta' });
  }
  /** Un administrador restablece la contraseña: la API lo dice en la primera petición. */
  async function requireChange() {
    caro.mustChangePassword = true;
    await SyncService.pullProjects(serverUrl, s().syncSettings.authToken!, null);
    assert.equal(accessGateStage(s().syncSettings, s().accessBlock), 'password_change');
  }
  async function change() {
    assert.equal((await s().changePassword(`clave-propia-${Date.now()}`, caro.password)).success, true);
    await until(() => !s().isSyncing, 'fin de la sincronización');
  }
  let failures = 0;
  async function scenario(name: string, run: () => Promise<void>) {
    await start();
    try { await run(); console.log(`  ✔ ${name}`); } catch (error) { failures++; console.error(`  ✘ ${name}\n    ${(error as Error).message.split('\n').slice(0, 12).join('\n    ')}`); }
  }
  await scenario('el puente MCP se suspende, no ejecuta nada y vuelve al cambiarla', async () => {
    let invoke: (message: McpInvokeMessage) => void = () => {};
    const events: string[] = [];
    const ready: McpRendererSnapshot[] = [];
    const answers = new Map<string, AgentToolOutcome>();
    const bridge = {
      onInvoke: (callback: typeof invoke) => { invoke = callback; return () => {}; },
      respond: (id: string, outcome: AgentToolOutcome) => { answers.set(id, outcome); },
      ready: (snapshot: McpRendererSnapshot) => { events.push('ready'); ready.push(snapshot); },
      notReady: () => { events.push('notReady'); },
    } as unknown as ElectronMcpApi;
    const dispose = connectMcpBridge(bridge);
    const generation = s().sessionGeneration;
    invoke({ requestId: 'antes', call: { name: 'search_projects', args: {} } });
    await until(() => answers.has('antes'), 'respuesta normal');
    assert.equal(answers.get('antes')!.status, 'ok');
    // Una espera larga que empezó antes: también se corta.
    store.setState({ pendingAgentActions: [{ id: 'accion', source: 'mcp', tool: 'x', kind: 'guarded', title: 'T', changes: [], plan: null, createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(), status: 'pending' }] as never });
    invoke({ requestId: 'espera', call: { name: 'get_agent_action_status', args: { actionId: 'accion', waitSeconds: 20 } } });
    await requireChange();
    assert.deepEqual(events, ['ready', 'notReady'], 'main responde `renderer_not_ready` al instante');
    const before = covered();
    invoke({ requestId: 'lee', call: { name: 'search_projects', args: {} } });
    invoke({ requestId: 'escribe', call: coverage(88) });
    await until(() => answers.has('lee') && answers.has('escribe'), 'respuestas');
    assert.deepEqual([codeOf(answers.get('lee')), codeOf(answers.get('escribe'))], [CODE, CODE]);
    assert.equal(covered(), before, 'la propuesta no cambió');
    await until(() => answers.has('espera'), 'la espera se corta');
    assert.equal(codeOf(answers.get('espera')), CODE);
    // Un cambio de permisos con la puerta puesta no vuelve a anunciar las herramientas.
    s().setAgentPolicy({ external: { read: 'allow', draft: 'deny', guarded: 'confirm' } });
    s().setAgentPolicy({ external: DEFAULT_AGENT_POLICY.external });
    assert.deepEqual(events, ['ready', 'notReady']);
    await change();
    assert.deepEqual(events, ['ready', 'notReady', 'ready'], 'se anuncia otra vez');
    assert.ok(ready.at(-1)!.tools.length > 0);
    assert.equal(s().sessionGeneration, generation, 'sin remontar App');
    invoke({ requestId: 'despues', call: coverage(88) });
    await until(() => answers.has('despues'), 'respuesta tras el cambio');
    assert.equal(answers.get('despues')!.status, 'applied');
    assert.equal(covered(), 88);
    dispose();
  });
  await scenario('un puente que se conecta con la puerta puesta no anuncia nada', async () => {
    await requireChange();
    const events: string[] = [];
    const dispose = connectMcpBridge({ onInvoke: () => () => {}, respond: () => {}, ready: () => events.push('ready'), notReady: () => events.push('notReady') } as unknown as ElectronMcpApi);
    assert.ok(!events.includes('ready'));
    await change();
    assert.equal(events.at(-1), 'ready');
    dispose();
  });
  await scenario('herramientas: ninguna entrada ejecuta, confirma ni deshace', async () => {
    const owner = assistantOwner();
    const done = await executeAgentTool(coverage(77), { source: 'mcp', owner });
    assert.equal(done.status, 'applied');
    s().setAgentPolicy({ external: { read: 'allow', draft: 'confirm', guarded: 'confirm' } });
    const waiting = await executeAgentTool(coverage(66), { source: 'mcp', owner });
    assert.ok(waiting.status === 'pending_confirmation');
    // Una que ya estaba preparándose cuando llegó la puerta.
    let executed = false;
    const definition = { name: 'qa_lenta', kind: 'draft', description: '', inputSchema: { type: 'object' }, surfaces: ['app-assistant'] } as unknown as AgentToolDefinition;
    const slow = runNativeTool(async () => {
      await sleep(60);
      return { plan: { title: 'Lenta', targetType: 'project', changes: [], execute: () => { executed = true; return { targetId: 'p-abierta' }; } } } as never;
    }, definition, {}, { source: 'app-assistant', owner }, { scope: 'proposal' });
    await requireChange();
    assert.equal(codeOf(await slow), CODE);
    assert.equal(executed, false);
    assert.equal(codeOf(await executeAgentTool(coverage(10), { source: 'app-assistant', owner })), CODE);
    for (const call of [{ name: 'search_projects', args: {} }, { name: 'get_proposal_state', args: {} }, { name: 'navigate_app_view', args: { view: 'clients' } }]) {
      const result = await executeAssistantToolset(call, { source: 'app-assistant', owner });
      assert.deepEqual([result.status, result.error?.code], ['error', CODE], call.name);
    }
    const confirmed = s().confirmAgentAction(waiting.actionId);
    assert.equal(confirmed.success, false);
    assert.match(confirmed.error ?? '', /contraseña/);
    assert.equal(s().pendingAgentActions.find((a) => a.id === waiting.actionId)?.status, 'pending', 'sigue esperando: no se pierde');
    const undone = s().undoAgentActivity(done.activityId!);
    assert.equal(undone.success, false);
    assert.match(undone.error ?? '', /contraseña/);
    assert.equal(covered(), 77);
    // Sin que el servidor reciba aún la propuesta (con otra versión, la revalidación de siempre pediría prepararla de nuevo).
    api.failPush = true;
    await change();
    assert.equal(s().confirmAgentAction(waiting.actionId).error, undefined);
    assert.equal(covered(), 66);
  });
  await scenario('cuenta suspendida: lo mismo, aunque quede algo conectado', async () => {
    const owner = assistantOwner();
    caro.isActive = false;
    await SyncService.pullProjects(serverUrl, s().syncSettings.authToken!, null);
    await until(() => accessGateStage(s().syncSettings, s().accessBlock) === 'blocked', 'bloqueo');
    assert.equal(codeOf(await executeAgentTool({ name: 'search_equipment', args: { query: 'a' } }, { source: 'mcp', owner: assistantOwner() })), 'account_blocked');
    assert.equal(codeOf(await executeAgentTool({ name: 'search_projects', args: {} }, { source: 'mcp', owner })), 'account_blocked');
    const events: string[] = [];
    connectMcpBridge({ onInvoke: () => () => {}, respond: () => {}, ready: () => events.push('ready'), notReady: () => events.push('notReady') } as unknown as ElectronMcpApi)();
    assert.ok(!events.includes('ready'));
  });
  await scenario('asistente: corta el turno, devuelve la cola y no envía', async () => {
    resetAssistantToolPorts();
    const llm = new ScriptedLlm();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let opened = 0;
    const session = createAssistantSession({ createClient: () => { opened++; return llm; }, newTurnId: () => `turno-${opened}`, sleep: async () => {} });
    session.connectPorts();
    const stop = store.subscribe(() => { session.syncOwner(); session.syncEnabled(); });
    session.syncOwner();
    llm.push(async () => { await gate; return { text: 'Voy.', functionCalls: [{ id: 'c1', name: 'get_proposal_state', args: {} }] }; });
    const sending = session.send('Sube la cobertura');
    await until(() => llm.calls.length === 1, 'el modelo trabajando');
    session.setDraft('Y después otra cosa');
    await session.send();
    assert.equal(session.getState().queued?.text, 'Y después otra cosa');
    await requireChange();
    release();
    await sending;
    const last = session.getState().messages.at(-1) as SessionMessage & { role: 'assistant' };
    assert.equal(last.outcome, 'cancelled');
    assert.match(last.notice ?? '', /contraseña/);
    assert.equal(session.getState().draft, 'Y después otra cosa', 'lo encolado vuelve al compositor');
    assert.equal(llm.calls.length, 1, 'el modelo no recibe nada más');
    const turns = session.getState().messages.length;
    await session.send();
    assert.equal(session.getState().messages.length, turns, 'no se envía con la puerta puesta');
    assert.equal(session.getState().draft, 'Y después otra cosa', 'el borrador sigue');
    // Ni los escáneres: el acceso a la IA se niega antes de preguntar a nadie, también con la clave del dispositivo.
    api.seen.length = 0;
    const access = await ensureAiAccess(undefined, 'gemini');
    assert.deepEqual([access.kind, access.kind === 'none' && access.reason], ['none', CODE]);
    assert.deepEqual(api.seen, []);
    await change();
    llm.push(() => ({ text: 'Hecho.' }));
    await session.send();
    assert.equal((session.getState().messages.at(-1) as typeof last).turn.text, 'Hecho.');
    stop();
  });
  await scenario('asistente: confirmar con la puerta puesta no resuelve la tarjeta', async () => {
    resetAssistantToolPorts();
    const llm = new ScriptedLlm();
    const session = createAssistantSession({ createClient: () => llm, newTurnId: () => 'turno-confirmar', sleep: async () => {} });
    session.connectPorts();
    s().setAgentPolicy({ appAssistantProfile: 'confirm' });
    llm.push(() => ({ functionCalls: [{ id: 'bat', name: 'edit_proposal', args: { proposalId: 'p-abierta', title: 'Quita las baterías', ops: [{ op: 'set_storage', enabled: false }] } }] }));
    llm.push(() => ({ text: 'Confírmalo en la tarjeta.' }));
    await session.send('Quita las baterías');
    const last = () => session.getState().messages.at(-1) as SessionMessage & { role: 'assistant' };
    const [{ actionId }] = last().turn.pendingConfirmations;
    const battery = () => s().projects.find((p) => p.id === 'p-abierta')!.specs.hasBattery;
    assert.equal(battery(), true);
    await requireChange();
    const refused = session.confirmPending(actionId);
    assert.equal(refused.success, false);
    assert.match(refused.error ?? '', /contraseña/);
    assert.equal(last().resolutions?.[actionId], undefined, 'la tarjeta sigue esperando, sin error');
    assert.equal(battery(), true);
    api.failPush = true;
    await change();
    assert.deepEqual(session.confirmPending(actionId).error, undefined);
    assert.equal(last().resolutions?.[actionId], 'applied');
    assert.equal(battery(), false);
  });
  await scenario('acceso a la IA: con la puerta puesta no se consulta la clave; si aparece durante la consulta, tampoco hay acceso', async () => {
    let asked = 0;
    let during = async () => {};
    store.setState({ loadOrganizationAiKey: async () => { asked++; await during(); } });
    assert.equal((await ensureAiAccess(undefined, 'gemini')).kind, 'local', 'sin puerta vale la clave del dispositivo');
    assert.ok(asked > 0);
    during = requireChange;
    const late = await ensureAiAccess(undefined, 'gemini');
    assert.deepEqual([late.kind, late.kind === 'none' && late.reason], ['none', CODE], 'la puerta llegó mientras se preguntaba');
    asked = 0;
    during = async () => {};
    assert.equal((await ensureAiAccess(undefined, 'gemini')).kind, 'none');
    assert.equal(asked, 0, 'ni siquiera se pregunta');
  });
  await scenario('publicar: si la puerta aparece mientras se confirma la configuración, el visor no recibe nada', async () => {
    const VIEWER = 'https://visor.example.invalid';
    const proposal = project();
    const publish = () => ShareProposalService.shareProposal(proposal, calculateProjectFinancialSummary(proposal), 7, VIEWER);
    // Sin puerta la petición sí sale (y esta red sintética la rechaza): el camino llega hasta el envío.
    await publish();
    assert.ok(api.seen.includes(`POST ${VIEWER}/api/share`));
    api.seen.length = 0;
    const server = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const response = await server(input, init);
      if (String(input).includes('/api/organization/features')) { globalThis.fetch = server; await requireChange(); }
      return response;
    }) as typeof fetch;
    let result;
    try { result = await publish(); } finally { globalThis.fetch = server; }
    assert.equal(s().featurePolicyRequest?.status, 'ready', 'la configuración llegó bien');
    assert.equal(result.success, false);
    assert.match(result.error ?? '', /contraseña/);
    assert.deepEqual(api.seen.filter((request) => request.includes(VIEWER)), []);
  });
  await scenario('nada sale hacia las rutas de datos con el token temporal', async () => {
    await requireChange();
    store.setState({
      projects: [{ ...project(), syncStatus: 'pending' }], folderChanges: {}, syncSettings: { ...s().syncSettings, autoSyncEnabled: true },
      clients: [{ id: 'c', name: 'C', createdAt: '2026-12-01T00:00:00.000Z' }] as never, clientChanges: { c: { revision: 'r', ownerId: caro.id, baseVersion: 0 } },
    });
    api.seen.length = 0;
    const token = s().syncSettings.authToken!;
    s().triggerAutoSync(true);
    await Promise.allSettled([
      s().syncProjectsWithServer(true), s().syncFoldersWithServer(), s().syncClientsWithServer(), s().syncQuotationsWithServer(), s().syncQuotationLibraryWithServer(),
      s().syncEquipmentWithServer(), s().syncPriceObservations({ refresh: true }), s().fetchTariffsFromServer(), s().syncOrganizationCompanyProfile(),
      s().loadOrganizationFeaturePolicy(), s().loadOrganizationAiKey({ fresh: true }), s().refreshKnownAccount(),
      SyncService.pullProjects(serverUrl, token, null), SyncService.getCompanyUsers(serverUrl, token),
      // Visor: se autentica con el mismo token.
      fetchWithSessionRetry('https://visor.example.invalid/api/share/list', { headers: { Authorization: `Bearer ${token}` } }, serverUrl),
    ]);
    assert.deepEqual([...new Set(api.seen)], [], 'ni a la API ni al visor');
    const held = await fetchWithSessionRetry(`${serverUrl}/api/clients`, { headers: { Authorization: `Bearer ${token}` } });
    assert.deepEqual([held.status, (await held.json()).code], [403, CODE]);
    // Lo que la propia puerta necesita sí sale.
    assert.equal((await s().validateSession()).valid, true);
    assert.deepEqual(api.seen, ['GET /api/auth/me']);
    assert.ok(s().projects.some((p) => p.syncStatus === 'pending') && s().clientChanges.c, 'lo pendiente espera');
    await change();
    await until(() => api.projects.has('p-abierta'), 'lo pendiente se sube tras el cambio');
    assert.equal(s().workspaceScope, featureScope(serverUrl, org));
    assert.equal(s().featurePolicyRequest?.status, 'ready', 'sin errores de la puerta guardados');
  });
  store.setState(initial, true);
  if (failures) throw new Error(`PasswordGateAgents: ${failures} escenario(s) fallan`);
});

/**
 * Contraseña temporal cuya credencial muere ANTES de cambiarla (`credentials_changed`), en un equipo donde la organización ya
 * estaba configurada: la cuenta se queda fuera de los datos locales, con agentes, asistente e IA parados, hasta que vuelva a
 * iniciar sesión y la cambie; también tras reiniciar sin red. Otra cuenta entra con normalidad y una sesión que solo caducó
 * sigue trabajando en local. Store real y transporte sintético.
 */
await section('PasswordGateTokenLost', async () => {
  const serverUrl = 'https://token-perdido.example.invalid';
  const org = 'org-token-perdido';
  const TEMP = 'temporal-sintetica-1';
  const TEMP_2 = 'temporal-sintetica-2';
  const OWN = 'clave-propia-sintetica';
  const CODE = 'password_change_required';
  const api = installSyntheticAccountsApi(serverUrl, org, [
    { id: 'u-ana', name: 'Ana Peña', email: 'ana@example.invalid', password: 'clave-ana-1', role: 'EDITOR' },
    { id: 'u-caro', name: 'Carolina Ventura', email: 'carolina@example.invalid', password: TEMP, role: 'EDITOR', mustChangePassword: true },
  ]);
  const ana = api.user('u-ana');
  const caro = api.user('u-caro');
  const initial = { ...store.getState() };
  const s = () => store.getState();
  const gateOf = (state: Pick<ReturnType<typeof s>, 'syncSettings' | 'accessBootstrap'>) => shouldShowAccessGate(state.syncSettings, state.accessBootstrap, { qaFixture: false });
  const codeOf = (outcome: AgentToolOutcome | undefined) => (outcome?.status === 'error' ? outcome.code : outcome?.status);
  const project = (id: string, extra: Partial<ProjectSimulation> = {}) => ({ ...structuredClone(BENCHMARK_PROJECT), id, organizationId: org, syncServerUrl: serverUrl, version: 1, baseVersion: 1, syncStatus: 'synced', updatedAt: '2026-12-01T00:00:00.000Z', ...extra }) as ProjectSimulation;
  /** React lee el estado inicial al renderizar en el servidor. */
  const markup = (element: React.ReactElement) => { Object.assign(store.getInitialState(), s()); return renderToStaticMarkup(element); };
  const shell = () => markup(React.createElement(PlatformShell, null, 'DATOS-LOCALES'));
  const disk = () => JSON.parse(localStorage.getItem('solarsim-pro-storage')!).state;
  /** Cierre de la app y arranque nuevo con lo que hay en disco. */
  const restart = () => {
    const state = { ...initial, ...disk() } as ReturnType<typeof s>;
    hydrateSimulationStore(state);
    return state;
  };
  const DATA_ROUTE = (request: string) => !request.includes('/api/auth/');
  /** Ana configuró el equipo y dejó la organización descargada; cerró sesión. */
  async function configuredDevice() {
    store.setState(initial, true);
    store.setState({
      syncSettings: { serverUrl, authToken: null, currentUser: null, autoSyncEnabled: false, lastSyncTimestamp: null }, workspaceScope: 'local', organizationWorkspaces: {}, projects: [], activeProjectId: '',
      accessBootstrap: null, accessBootstrapRun: null, accessBlock: null, knownAccount: null, accountPending: {}, geminiApiKey: 'clave-local-sintetica',
    });
    Object.assign(ana, { isActive: true });
    Object.assign(caro, { password: TEMP, mustChangePassword: true, isActive: true });
    api.online = true;
    api.projects.clear();
    api.projects.set('p-org', project('p-org'));
    assert.equal((await s().loginUser(ana.email, ana.password)).success, true);
    assert.deepEqual(await s().runAccessBootstrap(), { status: 'done' });
    await sleep(20);
    assert.ok(s().projects.some((p) => p.id === 'p-org'));
    s().logoutUser();
  }
  /** Carolina entra con la temporal y la credencial muere antes de terminar el cambio. */
  async function loseToken() {
    assert.equal((await s().loginUser(caro.email, TEMP)).success, true);
    assert.equal(accessGateStage(s().syncSettings, s().accessBlock), 'password_change');
    assert.equal(s().accessBootstrap?.status, 'done', 'la organización ya estaba configurada');
    api.team.resetPassword('u-caro', TEMP_2);
    const changed = await s().changePassword(OWN);
    assert.equal(changed.success, false);
    assert.equal(s().syncSettings.authToken, null, 'la API rechazó la credencial');
    assert.equal(s().syncSettings.currentUser?.mustChangePassword, true);
  }
  async function recover() {
    assert.equal((await s().loginUser(caro.email, TEMP_2)).success, true);
    assert.equal(accessGateStage(s().syncSettings, s().accessBlock), 'password_change');
    assert.ok(accessHold(s()));
    assert.equal((await s().changePassword(OWN)).success, true);
  }
  /** Puente MCP conectado, con lo que anuncia y responde. */
  function bridge() {
    let invoke: (message: McpInvokeMessage) => void = () => {};
    const events: string[] = [];
    const answers = new Map<string, AgentToolOutcome>();
    const dispose = connectMcpBridge({
      onInvoke: (callback: typeof invoke) => { invoke = callback; return () => {}; },
      respond: (id: string, outcome: AgentToolOutcome) => { answers.set(id, outcome); },
      ready: () => events.push('ready'), notReady: () => events.push('notReady'),
    } as unknown as ElectronMcpApi);
    const call = async (requestId: string) => { invoke({ requestId, call: { name: 'search_projects', args: {} } }); await until(() => answers.has(requestId), requestId); return codeOf(answers.get(requestId)); };
    return { events, call, dispose };
  }
  let failures = 0;
  async function scenario(name: string, run: () => Promise<void>) {
    await configuredDevice();
    try { await run(); console.log(`  ✔ ${name}`); } catch (error) { failures++; console.error(`  ✘ ${name}\n    ${(error as Error).message.split('\n').slice(0, 12).join('\n    ')}`); }
  }
  await scenario('rechazada: la puerta sigue, con inicio de sesión y sin «Continuar sin conexión»', async () => {
    await loseToken();
    assert.equal(passwordChangePending(s().syncSettings), true, 'con o sin token');
    assert.equal(gateOf(s()), true);
    assert.equal(accessGateStage(s().syncSettings, s().accessBlock), 'temporary_sign_in');
    const html = shell();
    assert.ok(!html.includes('DATOS-LOCALES'), 'la app no se monta');
    for (const text of ['Vuelve a iniciar sesión', caro.email, '¿No eres Carolina?', 'Cerrar sesión', 'Entrar']) assert.ok(html.includes(text), text);
    assert.ok(!html.includes('Continuar sin conexión'));
    // El diálogo de sesión caducada (que sí ofrece seguir sin conexión) no se abre por ningún camino.
    assert.equal(s().reauthPrompt.open, false);
    s().ensureReauthPrompt({ reconnected: true });
    s().requestSignIn();
    assert.equal(s().reauthPrompt.open, false);
    store.setState({ reauthPrompt: { ...s().reauthPrompt, open: true } });
    assert.equal(markup(React.createElement(ReauthDialog)), '');
    s().dismissReauthPrompt();
    assert.equal(gateOf(s()), true, 'descartarlo no abre nada');
  });
  await scenario('rechazada: MCP, herramientas, asistente, IA y sincronización siguen parados', async () => {
    const mcp = bridge();
    let dead = '';
    const stop = store.subscribe((state) => { dead = state.syncSettings.authToken ?? dead; });
    await loseToken();
    stop();
    assert.equal(accessHold(s())?.code, CODE);
    mcp.events.length = 0;
    assert.equal(await mcp.call('lee'), CODE);
    s().setAgentPolicy({ ...s().agentPolicy });
    assert.deepEqual(mcp.events, [], 'no vuelve a anunciar herramientas');
    const owner = assistantOwner();
    assert.equal(codeOf(await executeAgentTool({ name: 'search_projects', args: {} }, { source: 'mcp', owner })), CODE);
    assert.equal((await executeAssistantToolset({ name: 'search_projects', args: {} }, { source: 'app-assistant', owner })).error?.code, CODE);
    const access = await ensureAiAccess(undefined, 'gemini');
    assert.deepEqual([access.kind, access.kind === 'none' && access.reason], ['none', CODE], 'tampoco con la clave del dispositivo');
    api.seen.length = 0;
    store.setState((state) => ({ syncSettings: { ...state.syncSettings, autoSyncEnabled: true } }));
    s().triggerAutoSync(true);
    assert.equal((await s().syncProjectsWithServer(true)).success, false);
    await s().refreshKnownAccount();
    assert.deepEqual(await s().runAccessBootstrap(), { status: 'stale' });
    // Algo que ya llevaba el token muerto: el transporte lo responde sin salir, ni a la API ni al visor.
    for (const url of [`${serverUrl}/api/clients`, 'https://visor.example.invalid/api/share']) assert.equal((await fetchWithSessionRetry(url, { headers: { Authorization: `Bearer ${dead}` } }, serverUrl)).status, 401);
    await sleep(20);
    assert.deepEqual(api.seen.filter(DATA_ROUTE), []);
    mcp.dispose();
  });
  await scenario('arranque en frío sin red: la puerta sigue con y sin token', async () => {
    // Sin esperar al guardado diferido: cerrar la app a la fuerza tras entrar no lo salta.
    assert.equal((await s().loginUser(caro.email, TEMP)).success, true);
    assert.equal(disk().syncSettings.currentUser?.mustChangePassword, true, 'en disco al momento');
    assert.equal(gateOf(restart()), true);
    s().logoutUser();
    await loseToken();
    flushSimulationStorePersistence();
    assert.equal(disk().syncSettings.authToken, null);
    const cold = restart();
    assert.equal(cold.accessBootstrap?.status, 'done');
    assert.equal(gateOf(cold), true);
    assert.equal(accessHold(cold)?.code, CODE);
    store.setState(cold, true);
    api.online = false;
    await withOnline(false, async () => {
      assert.equal((await s().validateSession()).valid, false);
      assert.equal((await s().loginUser(caro.email, TEMP_2)).success, false);
      assert.ok(!shell().includes('DATOS-LOCALES'));
      const mcp = bridge();
      assert.ok(!mcp.events.includes('ready'));
      mcp.dispose();
    });
    api.online = true;
    await recover();
    assert.equal(gateOf(s()), false);
  });
  await scenario('marca que llega con `/me`: también queda en disco al momento', async () => {
    Object.assign(caro, { mustChangePassword: false });
    assert.equal((await s().loginUser(caro.email, TEMP)).success, true);
    await until(() => !s().isSyncing, 'sincronización');
    flushSimulationStorePersistence();
    caro.mustChangePassword = true;
    await s().validateSession();
    assert.equal(gateOf(s()), true);
    assert.equal(gateOf(restart()), true);
  });
  await scenario('al volver a entrar y cambiarla todo vuelve, sin repetir la descarga', async () => {
    const mcp = bridge();
    await loseToken();
    await recover();
    assert.equal(gateOf(s()), false);
    assert.equal(accessHold(s()), null);
    assert.ok(shell().includes('DATOS-LOCALES'));
    assert.equal(mcp.events.at(-1), 'ready');
    assert.equal(await mcp.call('despues'), 'ok');
    assert.ok(s().projects.some((p) => p.id === 'p-org'));
    flushSimulationStorePersistence();
    assert.equal(gateOf(restart()), false);
    mcp.dispose();
  });
  await scenario('si ya la cambió en otro equipo, entra con la suya y abre directamente', async () => {
    await loseToken();
    Object.assign(caro, { password: OWN, mustChangePassword: false });
    assert.equal((await s().loginUser(caro.email, OWN)).success, true);
    assert.equal(gateOf(s()), false);
    assert.equal(accessHold(s()), null);
  });
  await scenario('relevo: otra cuenta entra con normalidad; al volver, la de la temporal sigue teniendo que cambiarla', async () => {
    await loseToken();
    // Salir deja la puerta normal, no los datos.
    s().requestSignOut();
    assert.equal(s().syncSettings.currentUser, null);
    assert.equal(accessGateStage(s().syncSettings, s().accessBlock), 'sign_in');
    assert.ok(!shell().includes('DATOS-LOCALES'));
    assert.equal((await s().loginUser(ana.email, ana.password)).success, true);
    assert.equal(gateOf(s()), false);
    assert.equal(accessHold(s()), null);
    assert.ok(s().projects.some((p) => p.id === 'p-org'));
    await until(() => !s().isSyncing, 'sincronización de Ana');
    s().logoutUser();
    await recover();
    assert.equal(gateOf(s()), false);
  });
  await scenario('restablecida con la app abierta y después rechazada: bloqueada, con lo pendiente conservado', async () => {
    Object.assign(caro, { mustChangePassword: false });
    assert.equal((await s().loginUser(caro.email, TEMP)).success, true);
    await until(() => !s().isSyncing, 'sincronización');
    store.setState((state) => ({ projects: [...state.projects, project('p-caro', { syncStatus: 'pending', baseVersion: 0 })] }));
    flushSimulationStorePersistence();
    caro.mustChangePassword = true;
    await s().syncProjectsWithServer(true);
    await until(() => passwordChangePending(s().syncSettings), 'marca de la API');
    assert.equal(disk().syncSettings.currentUser?.mustChangePassword, true, 'en disco al momento');
    api.team.resetPassword('u-caro', TEMP_2);
    await s().validateSession();
    assert.equal(s().syncSettings.authToken, null);
    assert.equal(gateOf(s()), true);
    assert.equal(s().reauthPrompt.open, false);
    assert.ok(s().projects.some((p) => p.id === 'p-caro' && p.syncStatus === 'pending'));
    await recover();
    assert.equal(gateOf(s()), false);
    await until(() => api.projects.has('p-caro'), 'lo pendiente sube');
  });
  await scenario('sesión que solo caducó (sin cambio pendiente): datos abiertos y pendientes conservados, como siempre', async () => {
    assert.equal((await s().loginUser(ana.email, ana.password)).success, true);
    await until(() => !s().isSyncing, 'sincronización');
    store.setState((state) => ({ projects: [...state.projects, project('p-ana', { syncStatus: 'pending', baseVersion: 0 })] }));
    for (const token of api.team.tokens.values()) token.expired = true;
    const mcp = bridge();
    await s().validateSession();
    assert.equal(sessionStatus(s().syncSettings), 'reauth_required');
    assert.equal(gateOf(s()), false);
    assert.equal(accessHold(s()), null);
    assert.equal(s().reauthPrompt.open, true);
    assert.ok(markup(React.createElement(ReauthDialog)).includes('Continuar sin conexión'));
    // Por MCP no se ve nada de la organización sin sesión: un error claro, no una lista vacía.
    assert.equal(await mcp.call('local'), 'reauth_required');
    flushSimulationStorePersistence();
    const cold = restart();
    assert.equal(gateOf(cold), false);
    assert.ok(cold.projects.some((p) => p.id === 'p-ana' && p.syncStatus === 'pending'));
    mcp.dispose();
  });
  store.setState(initial, true);
  if (failures) throw new Error(`PasswordGateTokenLost: ${failures} escenario(s) fallan`);
});

/**
 * Un administrador restablece la contraseña a mitad de una sincronización: las cotizaciones, plantillas y firmas que faltaban
 * por subir esperan a que se cambie. El 403 de la sesión no es un rechazo de su contenido, así que nada queda a la espera
 * de un reintento a mano. Transporte sintético.
 */
await section('PasswordGateQuotationSync', async () => {
  const serverUrl = 'https://puerta-cotizaciones.example.invalid';
  const org = 'org-cotizaciones';
  const TEMP = 'temporal-sintetica-1';
  const api = installSyntheticAccountsApi(serverUrl, org, [{ id: 'u-caro', name: 'Carolina', email: 'carolina@example.invalid', password: TEMP, role: 'EDITOR' }]);
  const caro = api.user('u-caro');
  const s = () => store.getState();
  const initial = { ...s() };
  /** Rutas de cotizaciones, plantillas y firmas con la autenticación de la API sintética. */
  const server = globalThis.fetch;
  const rows = new Map<string, any>();
  const writes: string[] = [];
  /** Se llama justo antes de que el servidor reciba cada escritura; puede retener su respuesta. */
  let onWrite: (route: string) => void | Promise<void> = () => {};
  let onAnswer: (status: number) => void | Promise<void> = () => {};
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const [, kind, id] = /^\/api\/(quotations|quotation-templates|quotation-signatures)\/(.+)$/.exec(url.pathname) ?? [];
    if (!kind) return server(input, init);
    const method = init!.method!;
    writes.push(`${method} ${kind}`);
    await onWrite(`${method} ${kind}`);
    const allowed = await server(input, init);
    await onAnswer(allowed.status);
    if (!allowed.ok) return allowed;
    if (method === 'DELETE') { rows.delete(id); return json({ success: true }); }
    const { content, baseVersion } = JSON.parse(String(init!.body));
    const record = { ...content, id, organizationId: org, version: baseVersion + 1, updatedAt: new Date().toISOString(), ...(kind === 'quotations' ? { number: `COT-${rows.size + 1}` } : {}) };
    rows.set(id, record);
    return json({ success: true, [kind === 'quotations' ? 'quotation' : kind === 'quotation-templates' ? 'template' : 'signature']: record, cleared: [] });
  }) as typeof fetch;
  async function start() {
    await until(() => !s().isSyncing, 'nada en curso');
    store.setState(initial, true);
    store.setState({
      syncSettings: { serverUrl, authToken: null, currentUser: null, autoSyncEnabled: false, lastSyncTimestamp: null }, workspaceScope: 'local', organizationWorkspaces: {}, projects: [], activeProjectId: '',
      accessBootstrap: null, accessBootstrapRun: null, quotations: [], quotationChanges: {}, quotationDeletionQueue: [], quotationSyncCursor: null, quotationLibrary: emptyQuotationLibrary(),
    });
    onWrite = () => {}; onAnswer = () => {};
    rows.clear(); writes.length = 0;
    Object.assign(caro, { password: TEMP, mustChangePassword: false, isActive: true });
    assert.equal((await s().loginUser(caro.email, TEMP)).success, true);
    assert.deepEqual(await s().runAccessBootstrap(), { status: 'done' });
    await until(() => !s().isSyncing, 'fin de la entrada');
  }
  const change = async () => {
    assert.equal((await s().changePassword(`clave-propia-${Date.now()}`, TEMP)).success, true);
    await until(() => !s().isSyncing, 'fin de la sincronización');
  };
  const quotation = (notes: string) => {
    const created = s().createQuotationRecord({ client: { name: 'Cliente', attention: '', taxId: '', phone: '', email: '', address: '' }, notes });
    assert.ok(created.ok);
    return created.quotation.id;
  };
  const template = (name: string) => {
    const created = s().createQuotationTemplate({ name, isDefault: false, notes: '', lines: [] } as never);
    assert.ok(created.ok, JSON.stringify(created));
  };
  const rejected = (changes: Record<string, { rejected?: unknown }>) => Object.values(changes).filter((c) => c.rejected).length;
  let failures = 0;
  async function scenario(name: string, run: () => Promise<void>) {
    await start();
    try { await run(); console.log(`  ✔ ${name}`); } catch (error) { failures++; console.error(`  ✘ ${name}\n    ${(error as Error).message.split('\n').slice(0, 12).join('\n    ')}`); }
  }
  await scenario('cotizaciones: lo que faltaba por subir espera y se sube solo tras el cambio', async () => {
    quotation('uno'); quotation('dos'); quotation('tres');
    onWrite = () => { if (writes.length === 2) caro.mustChangePassword = true; };
    await s().syncQuotationsWithServer();
    assert.ok(accessHold(s()));
    assert.equal(rejected(s().quotationChanges), 0, 'la sesión retenida no es un rechazo');
    assert.equal(Object.keys(s().quotationChanges).length, 2);
    assert.equal(writes.length, 2, 'tras el aviso no se intenta nada más');
    assert.equal(s().quotationSyncFeedback, null, 'sin errores de la puerta guardados');
    await change();
    await until(() => rows.size === 3, 'las tres publicadas');
    assert.deepEqual(s().quotationChanges, {});
  });
  await scenario('cotizaciones: un borrado a medias sigue en la cola', async () => {
    const id = quotation('uno');
    assert.equal((await s().syncQuotationsWithServer()).success, true);
    // Como si la descarga ya lo hubiera traído (esta API sintética no lista cotizaciones).
    s().deleteQuotationRecord(id);
    onWrite = () => { caro.mustChangePassword = true; };
    await s().syncQuotationsWithServer();
    assert.ok(accessHold(s()));
    assert.deepEqual(s().quotationDeletionQueue.map((c) => [c.id, c.rejected]), [[id, undefined]]);
    assert.ok(!s().quotations.some((q) => q.id === id), 'no reaparece');
    onWrite = () => {};
    await change();
    await until(() => rows.size === 0 && !s().quotationDeletionQueue.length, 'borrada');
  });
  await scenario('cotizaciones: la respuesta de la credencial anterior llega con la contraseña ya cambiada', async () => {
    quotation('uno');
    let deliver!: () => void;
    const gate = new Promise<void>((resolve) => { deliver = resolve; });
    let answered = false;
    onWrite = () => { caro.mustChangePassword = true; };
    onAnswer = async () => { onAnswer = () => {}; answered = true; await gate; };
    const pass = s().syncQuotationsWithServer();
    await until(() => answered, 'el servidor ya respondió');
    onWrite = () => {};
    await s().validateSession();
    assert.ok(accessHold(s()));
    // Sin esperar a su sincronización: se une a la pasada retenida.
    assert.equal((await s().changePassword('clave-propia-tardia', TEMP)).success, true);
    deliver();
    await pass;
    assert.equal(accessHold(s()), null);
    assert.equal(rejected(s().quotationChanges), 0);
    await until(() => !s().isSyncing, 'fin de la sincronización');
    await s().syncQuotationsWithServer();
    assert.equal(rows.size, 1);
    assert.deepEqual(s().quotationChanges, {});
  });
  await scenario('plantillas: lo mismo', async () => {
    template('Una'); template('Otra');
    onWrite = () => { caro.mustChangePassword = true; };
    await s().syncQuotationLibraryWithServer();
    assert.ok(accessHold(s()));
    const { changes } = s().quotationLibrary.templates;
    assert.equal(Object.keys(changes).length, 2);
    assert.equal(rejected(changes), 0);
    assert.equal(writes.length, 1);
    assert.equal(s().quotationLibrarySyncFeedback, null);
    onWrite = () => {};
    await change();
    await until(() => rows.size === 2 && !Object.keys(s().quotationLibrary.templates.changes).length, 'las dos publicadas');
  });
  await scenario('una pasada con la puerta ya puesta no deja su aviso guardado', async () => {
    quotation('uno'); template('Una');
    caro.mustChangePassword = true;
    await s().validateSession();
    assert.ok(accessHold(s()));
    assert.equal((await s().syncQuotationsWithServer()).success, false);
    assert.equal((await s().syncQuotationLibraryWithServer()).success, false);
    assert.deepEqual([s().quotationSyncFeedback, s().quotationLibrarySyncFeedback, writes.length], [null, null, 0]);
    await change();
    await until(() => rows.size === 2, 'las dos publicadas tras el cambio');
  });
  await scenario('un 403 por permisos sigue siendo un rechazo', async () => {
    const id = quotation('uno');
    const before = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => (init?.method === 'PUT' ? json({ error: 'Permisos insuficientes' }, 403) : before(input, init))) as typeof fetch;
    try { await s().syncQuotationsWithServer(); } finally { globalThis.fetch = before; }
    assert.equal(s().quotationChanges[id].rejected?.status, 403);
  });
  store.setState(initial, true);
  if (failures) throw new Error(`PasswordGateQuotationSync: ${failures} escenario(s) fallan`);
});

done();
