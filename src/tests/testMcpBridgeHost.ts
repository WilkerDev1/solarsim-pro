import assert from 'node:assert/strict';
import { useSimulationStore } from '../store/useSimulationStore';
import { BENCHMARK_PROJECT } from '../engine/referenceCase';
import { DEFAULT_AGENT_POLICY } from '../store/slices/agentSlice';
import { connectMcpBridge } from '../features/agentTools/mcpBridge';
import { featureScope } from '../../shared/applicationFeatures';
import type { ElectronMcpApi, McpInvokeMessage, McpRendererSnapshot } from '../../shared/agentTools/bridge';
import type { AgentToolOutcome } from '../../shared/agentTools/types';

const store = useSimulationStore;
const project = { ...structuredClone(BENCHMARK_PROJECT), id: 'mcp-host', syncStatus: 'local_only' as const };
store.setState({
  workspaceScope: 'local', projects: [structuredClone(project)], activeProjectId: project.id, agentPolicy: DEFAULT_AGENT_POLICY, agentActivity: [], pendingAgentActions: [],
  syncSettings: { ...store.getState().syncSettings, currentUser: null, authToken: null, autoSyncEnabled: false },
});

// Fake preload API: records what the renderer announces and answers.
let invoke: (message: McpInvokeMessage) => void = () => {};
let unsubscribed = 0;
let notReady = 0;
const ready: McpRendererSnapshot[] = [];
const responses: { requestId: string; outcome: AgentToolOutcome }[] = [];
const api: ElectronMcpApi = {
  getStatus: async () => { throw new Error('unused'); },
  setEnabled: async () => { throw new Error('unused'); },
  regenerateToken: async () => { throw new Error('unused'); },
  copyToken: async () => true,
  onInvoke: (callback) => { invoke = callback; return () => { unsubscribed++; }; },
  respond: (requestId, outcome) => { responses.push({ requestId, outcome }); },
  ready: (snapshot) => { ready.push(snapshot); },
  notReady: () => { notReady++; },
};
const settle = () => new Promise((r) => setTimeout(r, 10));

const dispose = connectMcpBridge(api);

// Announces exactly the tools the device policy exposes to external agents.
assert.equal(ready.length, 1);
const names = ready[0].tools.map((t) => t.name);
assert(names.includes('search_projects') && names.includes('create_proposal'));
assert(ready[0].tools.every((t) => t.surfaces.includes('mcp')));

// Calls run through executeAgentTool as source "mcp", keep the client label and answer by request id.
invoke({ requestId: 'r1', call: { name: 'search_projects', args: {} }, clientLabel: 'claude-code' });
await settle();
assert.equal(responses[0].requestId, 'r1');
assert.equal(responses[0].outcome.status, 'ok');
const coverage = { name: 'propose_project_update', args: { id: project.id, title: 'Cobertura', edits: [{ section: 'rates', field: 'targetCoveragePct', valueJson: '88' }] } };
invoke({ requestId: 'r2', call: coverage, clientLabel: 'codex' });
await settle();
assert.equal(responses[1].outcome.status, 'applied');
assert.equal(store.getState().agentActivity[0].source, 'mcp');
assert.equal(store.getState().agentActivity[0].clientLabel, 'codex');

// Guarded changes answer immediately with a pending action; policy denial and bad arguments are plain errors.
const panel = store.getState().equipmentCatalog.find((e) => e.type === 'panel')!;
invoke({ requestId: 'r3', call: { name: 'propose_equipment_update', args: { id: panel.id, edits: [{ section: 'equipment', field: 'displayName', valueJson: '"X"' }] } } });
await settle();
assert.equal(responses[2].outcome.status, 'pending_confirmation');
// The MCP Apps view needs a pending-action card; native plans return none, so the bridge builds it from the queued action.
const pendingOutcome = responses[2].outcome as Extract<AgentToolOutcome, { status: 'pending_confirmation' }>;
const pendingCard = pendingOutcome.cards?.find((c) => c.type === 'pending-action') as { actionId: string; title: string; changes: { label: string; after: string }[] } | undefined;
assert(pendingCard, 'pending outcome carries a pending-action card');
assert.equal(pendingCard.actionId, pendingOutcome.actionId);
assert.equal(pendingCard.title, pendingOutcome.summary);
assert(pendingCard.changes.length > 0 && pendingCard.changes.every((c) => c.label && typeof c.after === 'string'));
assert.deepEqual(pendingCard.changes.map((c) => c.label), store.getState().pendingAgentActions.find((a) => a.id === pendingOutcome.actionId)!.changes.map((c) => c.label));
// Same for planners of the general assistant when the draft policy asks for confirmation.
store.getState().setAgentPolicy({ external: { read: 'allow', draft: 'confirm', guarded: 'confirm' } });
invoke({ requestId: 'r3b', call: { ...coverage, args: { ...coverage.args, edits: [{ section: 'rates', field: 'targetCoveragePct', valueJson: '70' }] } } });
await settle();
const planned = responses[responses.length - 1].outcome as Extract<AgentToolOutcome, { status: 'pending_confirmation' }>;
assert.equal(planned.status, 'pending_confirmation');
assert(planned.cards?.some((c) => c.type === 'pending-action' && c.actionId === planned.actionId && c.changes.length > 0));
store.getState().setAgentPolicy({ external: { read: 'allow', draft: 'allow', guarded: 'confirm' } });
responses.pop();
invoke({ requestId: 'r4', call: { name: 'search_projects', args: { limit: 'many' } } });
await settle();
assert(responses[3].outcome.status === 'error' && responses[3].outcome.code === 'invalid_arguments');

// A policy change republishes the tool list; unrelated updates do not.
const before = ready.length;
store.setState({ activeView: 'dashboard' });
await settle();
assert.equal(ready.length, before);
store.getState().setAgentPolicy({ external: { read: 'allow', draft: 'deny', guarded: 'confirm' } });
await settle();
assert.equal(ready.length, before + 1);
assert(!ready[ready.length - 1].tools.some((t) => t.kind === 'draft'));
store.getState().setAgentPolicy({ external: { read: 'allow', draft: 'allow', guarded: 'confirm' } });
await settle();
assert.equal(ready.length, before + 2);

// Everything that crosses IPC must be structured-cloneable plain data.
for (const { outcome } of responses) assert.doesNotThrow(() => structuredClone(outcome));

// Sesión caducada (cuenta recordada sin token): un error claro, nunca una lista vacía que parezca «no hay propuestas».
{
  const before = { syncSettings: store.getState().syncSettings, workspaceScope: store.getState().workspaceScope, projects: store.getState().projects };
  const account = { id: 'u-mcp', name: 'Ana', email: 'ana@example.invalid', organizationId: 'org-mcp', organizationName: 'Org', role: 'EDITOR' as const };
  const serverUrl = 'https://mcp-caducada.example.invalid';
  const ask = async (requestId: string, name = 'search_projects', args: Record<string, unknown> = {}) => {
    invoke({ requestId, call: { name, args } });
    await settle();
    const answer = responses.pop()!;
    assert.equal(answer.requestId, requestId);
    return answer.outcome;
  };
  store.setState({
    syncSettings: { ...before.syncSettings, serverUrl, currentUser: account, authToken: 't', autoSyncEnabled: false },
    workspaceScope: featureScope(serverUrl, account.organizationId),
    projects: [{ ...structuredClone(project), organizationId: account.organizationId, syncServerUrl: serverUrl, syncStatus: 'synced' }],
  });
  const found = await ask('s1');
  assert(found.status === 'ok' && JSON.stringify(found.data).includes(project.id), 'con sesión la propuesta se ve');
  store.setState((s) => ({ syncSettings: { ...s.syncSettings, authToken: null } }));
  for (const [name, args] of [['search_projects', {}], ['get_project', { id: project.id }], ['search_equipment', {}], [coverage.name, coverage.args]] as const) {
    const expired = await ask('s2', name, args);
    assert(expired.status === 'error' && expired.code === 'reauth_required', `${name}: ${JSON.stringify(expired)}`);
    assert.match(expired.message, /sesión expiró.*iniciar sesión/i);
  }
  store.setState((s) => ({ syncSettings: { ...s.syncSettings, authToken: 't2' } }));
  assert.equal((await ask('s3')).status, 'ok', 'al volver a entrar sigue sin reconectar');
  store.setState(before);
}

dispose();
assert.equal(unsubscribed, 1);
// Al desmontar App (cerrar sesión → puerta) el renderer deja de atender: main responde `renderer_not_ready` al instante
// en lugar de esperar al tiempo límite.
assert.equal(notReady, 1, 'anuncia que ya no atiende');
const after = ready.length;
store.getState().setAgentPolicy({ external: { read: 'allow', draft: 'deny', guarded: 'confirm' } });
await settle();
assert.equal(ready.length, after, 'disposed bridge stops announcing');
console.log('MCP bridge host: tool snapshot, execution, labels and policy refresh verified.');

// Device feature contract: registered, device-scoped (not part of the one-key organization settings) and off by default.
{
  const { DEVICE_APPLICATION_FEATURES, isDeviceFeatureAvailable, DEFAULT_FEATURE_SETTINGS, isFeatureSettings } = await import('../../shared/applicationFeatures');
  const feature = DEVICE_APPLICATION_FEATURES.find((f) => f.id === 'localMcpServer');
  assert(feature, 'local MCP is registered');
  assert.equal(feature.scope, 'device');
  assert.equal(feature.defaultEnabled, false);
  assert.equal(isDeviceFeatureAvailable('localMcpServer'), true);
  assert.equal(isDeviceFeatureAvailable('nope' as never), false);
  assert.equal(isFeatureSettings({ ...DEFAULT_FEATURE_SETTINGS, localMcpServer: true }), false, '2.6.x validation keeps exactly one organization key');

  // When the capability is unavailable the bridge announces no tools and refuses forwarded calls.
  const quiet: McpRendererSnapshot[] = [];
  const answers: AgentToolOutcome[] = [];
  let push: (m: McpInvokeMessage) => void = () => {};
  const off = connectMcpBridge({ ...api, onInvoke: (cb) => { push = cb; return () => {}; }, ready: (s) => { quiet.push(s); }, respond: (_id, o) => { answers.push(o); } }, { available: () => false });
  assert.deepEqual(quiet[0].tools, []);
  push({ requestId: 'u1', call: { name: 'search_projects', args: {} } });
  await settle();
  assert(answers[0].status === 'error' && answers[0].code === 'unavailable');
  off();
}
