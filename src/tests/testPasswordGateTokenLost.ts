/**
 * Contraseña temporal cuya credencial muere ANTES de cambiarla (`credentials_changed`), en un equipo donde la organización ya
 * estaba configurada: la cuenta se queda fuera de los datos locales, con agentes, asistente e IA parados, hasta que vuelva a
 * iniciar sesión y la cambie; también tras reiniciar sin red. Otra cuenta entra con normalidad y una sesión que solo caducó
 * sigue trabajando en local. Store real y transporte sintético.
 */
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { useSimulationStore as store, flushSimulationStorePersistence } from '../store/useSimulationStore';
import { accessGateStage, accessHold, passwordChangePending, shouldShowAccessGate } from '../features/session/accessGate';
import { ReauthDialog } from '../features/session/components/ReauthDialog';
import { PlatformShell } from '../platform/PlatformShell';
import { connectMcpBridge } from '../features/agentTools/mcpBridge';
import { executeAgentTool } from '../features/agentTools/registry';
import { executeAssistantToolset } from '../features/agentTools/appAssistant/toolset';
import { assistantOwner } from '../features/assistant/tools';
import { fetchWithSessionRetry } from '../services/syncService';
import { ensureAiAccess } from '../features/ai/aiClient';
import { sessionStatus } from '../features/session/cloudAccess';
import { hydrateSimulationStore } from '../store/persistence/hydrateSimulationStore';
import { BENCHMARK_PROJECT } from '../engine/referenceCase';
import type { ElectronMcpApi, McpInvokeMessage } from '../../shared/agentTools/bridge';
import type { AgentToolOutcome } from '../../shared/agentTools/types';
import type { ProjectSimulation } from '../types';
import { installSyntheticAccountsApi, sleep, until, withOnline } from './support/syntheticAccountsApi';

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
if (failures) { console.error(`FALLO testPasswordGateTokenLost: ${failures}`); process.exit(1); }
console.log('OK testPasswordGateTokenLost');
process.exit(0);
