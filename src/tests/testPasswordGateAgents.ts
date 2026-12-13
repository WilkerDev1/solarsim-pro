/**
 * Con la app abierta, el cambio de contraseña obligatorio es un modal: App sigue montada (con sus borradores) y con ella el
 * puente MCP, el asistente y la sincronización. Nada de eso puede actuar hasta que se cambie, y todo vuelve después sin
 * remontar. Transporte sintético.
 */
import assert from 'node:assert/strict';
import { useSimulationStore as store } from '../store/useSimulationStore';
import { BENCHMARK_PROJECT } from '../engine/referenceCase';
import { DEFAULT_AGENT_POLICY } from '../store/slices/agentSlice';
import { connectMcpBridge } from '../features/agentTools/mcpBridge';
import { executeAgentTool, runNativeTool } from '../features/agentTools/registry';
import { executeAssistantToolset } from '../features/agentTools/appAssistant/toolset';
import { assistantOwner } from '../features/assistant/tools';
import { createAssistantSession, type SessionMessage } from '../features/assistant/session/assistantSession';
import { resetAssistantToolPorts } from '../features/agentTools/appAssistant/ports';
import { accessGateStage } from '../features/session/accessGate';
import { ensureAiAccess } from '../features/ai/aiClient';
import { fetchWithSessionRetry, SyncService } from '../services/syncService';
import { featureScope } from '../../shared/applicationFeatures';
import type { ElectronMcpApi, McpInvokeMessage, McpRendererSnapshot } from '../../shared/agentTools/bridge';
import type { AgentToolDefinition, AgentToolOutcome } from '../../shared/agentTools/types';
import type { ProjectSimulation } from '../types';
import { installSyntheticAccountsApi, sleep, until } from './support/syntheticAccountsApi';
import { ScriptedLlm } from './support/scriptedLlm';
import { ShareProposalService } from '../services/shareProposalService';
import { calculateProjectFinancialSummary } from '../engine/financeEngine';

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
if (failures) { console.error(`FALLO testPasswordGateAgents: ${failures}`); process.exit(1); }
console.log('OK testPasswordGateAgents');
process.exit(0);
