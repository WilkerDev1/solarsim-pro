// QA de Wilker (2026-12): «Crea solo Test 1, Santo Domingo, EDEEste, 650 kWh/mes, inyección cero sin baterías». La propuesta
// se guardó bien (EDEESTE, inyección cero, 650 kWh/mes, «Incluir batería» = No), pero la tarjeta «Propuesta creada» decía
// «2 baterías» después de aplicar los cambios del mismo turno.
// Causa: la tarjeta listaba el grupo de batería que la fábrica deja OCULTO con «Incluir batería» apagado (`hasBattery:
// false`, ver `newProposal.ts`) y se congelaba con la respuesta de `create_proposal`, sin ver los cambios posteriores.
// Comprueba, sin LLM real (modelo guionizado y store real):
//  1. Creación directa sin baterías: el estado guardado no usa baterías y la tarjeta no las lista.
//  2. Ajustes con batería: crear + quitar baterías + inyección cero en el mismo turno → estado guardado sin baterías, la
//     tarjeta de creación al día (sin «× Batería», cifras del estado final) y la ChangeCard sin baterías.
//  3. No se rompe lo que sí lleva baterías: híbrido e inyección cero CON baterías las siguen mostrando.
//  4. Se conservan las reglas: incompleta sin cifras, «Creación deshecha».
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { useSimulationStore } from '../store/useSimulationStore';
import { BENCHMARK_PROJECT } from '../engine/referenceCase';
import { DEFAULT_EQUIPMENT_CATALOG } from '../data/defaultEquipmentCatalog';
import { DEFAULT_SIMULATION_SETTINGS } from '../store/defaultSimulationSettings';
import { DEFAULT_AGENT_POLICY } from '../store/slices/agentSlice';
import { DEFAULT_FEATURE_SETTINGS } from '../../shared/applicationFeatures';
import { readEquipment } from '../../shared/equipment';
import { resolveGridConnection } from '../../shared/gridConnection';
import { EMPTY_UNDO_HISTORY } from '../store/undo/projectUndoJournal';
import { ScriptedLlm } from './support/scriptedLlm';
import { resetAssistantToolPorts } from '../features/agentTools/appAssistant/ports';
import { createAssistantSession, type AssistantSession, type SessionMessage } from '../features/assistant/session/assistantSession';
import { createdProposalCard, refreshCreatedProposalCard, turnChangeCards } from '../features/assistant/panelState';
import { AssistantTurnDetails, type TurnDetailsLive } from '../features/assistant/components/AssistantTurnDetails';
import { ChangeCard } from '../features/assistantFeedback/ChangeCard';
import { engineResults, proposalStateSummary } from '../domain/proposalSnapshot';
import type { AssistantToolResponse } from '../features/agentTools/appAssistant/toolset';
import type { ProjectSimulation } from '../types';

const store = useSimulationStore;
const s = () => store.getState();
const stamp = '2026-12-01T00:00:00.000Z';
const catalog = structuredClone(DEFAULT_EQUIPMENT_CATALOG).map((item) => ({ ...item, supplierPrices: [] as NonNullable<typeof item.supplierPrices> }));
// Precios sintéticos para que la propuesta nazca completa (con cifras) y la prueba vea también las métricas.
for (const item of catalog) item.supplierPrices = [{ id: `sp-${item.id}`, supplierName: 'QA Sintético', priceUSD: item.type === 'panel' ? 95 : item.type === 'inverter' ? 1400 : 1199, stockStatus: 'in_stock', updatedAt: stamp }];
const reset = (settings: Record<string, unknown> = {}) => store.setState({
  appAssistantEnabled: true, workspaceScope: 'local', projects: [{ ...structuredClone(BENCHMARK_PROJECT), id: 'qa-base', syncStatus: 'local_only' } as ProjectSimulation],
  activeProjectId: '', activeView: 'dashboard',
  equipmentCatalog: structuredClone(catalog), deletedEquipmentIds: [], equipmentConflicts: {}, sessionGeneration: 0,
  defaultSimulationSettings: { ...DEFAULT_SIMULATION_SETTINGS, ...settings }, localFeatureSettings: { ...DEFAULT_FEATURE_SETTINGS },
  agentPolicy: DEFAULT_AGENT_POLICY, agentActivity: [], pendingAgentActions: [], undoHistory: EMPTY_UNDO_HISTORY, canUndo: false, canRedo: false,
  geminiApiKey: 'synthetic-key', geminiModel: 'gemini-4-hydrogen', isNewProjectModalOpen: false, isSettingsModalOpen: false,
  syncSettings: { ...s().syncSettings, currentUser: null, authToken: null, autoSyncEnabled: false },
});
let turnSeq = 0;
function newSession(llm: ScriptedLlm): AssistantSession {
  resetAssistantToolPorts();
  const session = createAssistantSession({ createClient: () => llm, newTurnId: () => `qa-created-${++turnSeq}`, sleep: async () => {} });
  session.connectPorts();
  return session;
}
const assistants = (session: AssistantSession) => session.getState().messages.filter((m): m is SessionMessage & { role: 'assistant' } => m.role === 'assistant');
const liveNow = (): TurnDetailsLive => ({ agentActivity: s().agentActivity, pendingAgentActions: s().pendingAgentActions, projects: s().projects, now: Date.now() });
const details = (session: AssistantSession) => renderToStaticMarkup(createElement(AssistantTurnDetails, {
  message: assistants(session).at(-1)!, busy: false, live: liveNow(),
  actions: { confirmPending() {}, rejectPending() {}, undo() {}, undoTurn() {}, continueTurn() {} },
}));
/** Solo el HTML de la tarjeta «Propuesta creada». */
const createdHtml = (html: string) => {
  const start = html.indexOf('assistant-created-card');
  assert.ok(start >= 0, 'hay tarjeta «Propuesta creada»');
  return html.slice(start, html.indexOf('</section>', start));
};
const BATTERY_IN_CARD = /\d+× [^·<]*Bater/i;
const CREATE_ARGS = { clientName: 'Test 1', province: 'Santo Domingo', distributor: 'EDEESTE', averageMonthlyKWh: 650 };
const createdId = (session: AssistantSession) => assistants(session).at(-1)!.createdProposals![0].card.proposalId;
const projectById = (id: string) => s().projects.find((p) => p.id === id)!;
const usesBatteries = (p: ProjectSimulation) => readEquipment(p.specs).batteries.length;

// ── 1. Creación directa sin baterías (Ajustes de fábrica: «Incluir batería» apagado) ───────────────────────────────────
reset();
{
  const llm = new ScriptedLlm([
    { functionCalls: [{ id: 'fc-create', name: 'create_proposal', args: CREATE_ARGS }] },
    { text: 'Creada sin baterías.' },
  ]);
  const session = newSession(llm);
  await session.send('Crea solo Test 1, Santo Domingo, EDEEste, 650 kWh/mes, sin baterías');
  const id = createdId(session);
  const project = projectById(id);
  assert.equal(project.specs.hasBattery, false, 'persistido: «Incluir batería» = No');
  assert.equal(usesBatteries(project), 0, 'persistido: el motor no usa ninguna batería');
  // La fábrica deja el grupo oculto a propósito (encender la batería no inventa un precio): no es una batería en uso.
  assert.ok((project.specs.batteries ?? []).length >= 1 && (project.specs.batteries![0].count ?? 0) >= 1, 'precondición: el grupo oculto existe (era lo que la tarjeta listaba)');
  const card = assistants(session).at(-1)!.createdProposals![0].card;
  assert.ok(!card.equipment.some((line) => /bater/i.test(line)), `la tarjeta no lista baterías: ${card.equipment.join(' | ')}`);
  assert.ok(card.equipment.length >= 2, 'paneles e inversores sí');
  assert.doesNotMatch(createdHtml(details(session)), BATTERY_IN_CARD);
}

// ── 2. Ajustes con batería: crear + quitar baterías + inyección cero en el MISMO turno ─────────────────────────────────
reset({ defaultHasBattery: true });
{
  let id = '';
  const llm = new ScriptedLlm([
    { functionCalls: [{ id: 'fc-create', name: 'create_proposal', args: CREATE_ARGS }] },
    () => {
      id = s().projects[0].id;
      return { functionCalls: [{ id: 'fc-edit', name: 'edit_proposal', args: { proposalId: id, title: 'Inyección cero sin baterías', ops: [
        { op: 'set', path: 'rates.gridConnection', valueJson: '"zero_export"' },
        { op: 'set_storage', enabled: false },
      ] } }] };
    },
    () => ({ functionCalls: [{ id: 'fc-open', name: 'navigate_app_view', args: { view: 'simulator', proposalId: id } }] }),
    { text: 'Listo: inyección cero, sin baterías.' },
  ]);
  const session = newSession(llm);
  await session.send('Crea solo Test 1, Santo Domingo, EDEEste, 650 kWh/mes, inyección cero sin baterías; no inventes precios');
  const reply = assistants(session).at(-1)!;
  assert.equal(createdId(session), id);
  const project = projectById(id);
  // Estado persistido final.
  assert.equal(project.client.distributor, 'EDEESTE');
  assert.deepEqual(project.monthlyConsumption, Array(12).fill(650));
  assert.equal(resolveGridConnection(project.rates), 'zero_export');
  assert.equal(project.specs.hasBattery, false);
  assert.equal(usesBatteries(project), 0);
  // La creación SÍ nació con baterías (lo que la tarjeta mostraba antes del arreglo).
  const createResponse = { status: 'applied' as const, tool: 'create_proposal', proposalId: id, changes: [], warnings: [] };
  const born = { ...project, specs: { ...project.specs, hasBattery: true }, rates: { ...project.rates, gridConnection: 'grid_export', isZeroExport: false } } as ProjectSimulation;
  const bornCard = createdProposalCard({ ...createResponse, results: { before: null, after: engineResults(born) }, proposal: proposalStateSummary(born) });
  assert.ok(bornCard!.equipment.some((line) => /bater/i.test(line)), 'precondición: con baterías la tarjeta sí las lista');

  // La tarjeta de creación, al día con el estado final del turno.
  const card = reply.createdProposals![0].card;
  assert.ok(!card.equipment.some((line) => /bater/i.test(line)), `sin baterías en la tarjeta: ${card.equipment.join(' | ')}`);
  const finalResults = engineResults(project);
  if (finalResults.complete) {
    assert.ok(card.metrics, 'completa: con cifras');
    assert.equal(card.metrics!.find((m) => m.label === 'Precio de contrato')!.value, `$${finalResults.metrics.contractPriceUSD.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`, 'las cifras son las del estado final (sin el precio de las baterías)');
  } else assert.equal(card.metrics, null);
  const html = details(session);
  assert.doesNotMatch(createdHtml(html), BATTERY_IN_CARD, 'jamás «N× Batería» en la tarjeta si quedó sin baterías');
  assert.match(createdHtml(html), /Propuesta creada/);

  // La ChangeCard del cambio: dice el modo y no presenta baterías en uso.
  const cards = turnChangeCards(reply, liveNow());
  const edit = cards.find((c) => c.input.title === 'Inyección cero sin baterías')!;
  assert.equal(edit.input.status, 'applied');
  const changeHtml = renderToStaticMarkup(createElement(ChangeCard, { input: edit.input }));
  assert.doesNotMatch(changeHtml, BATTERY_IN_CARD);
  assert.ok(edit.input.changes?.some((c) => c.path === 'specs.hasBattery'), 'el cambio de baterías está en el diff');

  // Al pulsar «Deshacer» sobre esa edición, la propuesta recupera las baterías y la tarjeta de creación también se recalcula.
  const editActivityId = edit.input.activityId!;
  assert.ok(editActivityId, 'la edición trae activityId para deshacer');
  const undone = session.undoActivity(editActivityId);
  assert.equal(undone.success, true, undone.error);
  const restored = projectById(id);
  assert.equal(restored.specs.hasBattery, true, 'deshacer restaura las baterías');
  const cardAfterUndo = assistants(session).at(-1)!.createdProposals![0].card;
  assert.ok(cardAfterUndo.equipment.some((line) => /bater/i.test(line)), `tras deshacer vuelve a listar baterías: ${cardAfterUndo.equipment.join(' | ')}`);
  const restoredResults = engineResults(restored);
  assert.equal(restoredResults.complete, true);
  assert.equal(
    cardAfterUndo.metrics!.find((m) => m.label === 'Precio de contrato')!.value,
    `$${restoredResults.metrics.contractPriceUSD.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
    'tras deshacer las cifras vuelven a coincidir con la propuesta restaurada',
  );
}

// ── 3. Lo que sí lleva baterías las sigue mostrando ────────────────────────────────────────────────────────────────────
reset({ defaultHasBattery: true });
{
  let id = '';
  const llm = new ScriptedLlm([
    { functionCalls: [{ id: 'fc-create', name: 'create_proposal', args: CREATE_ARGS }] },
    () => {
      id = s().projects[0].id;
      return { functionCalls: [{ id: 'fc-edit', name: 'edit_proposal', args: { proposalId: id, title: 'Inyección cero con baterías', ops: [{ op: 'set', path: 'rates.gridConnection', valueJson: '"zero_export"' }] } }] };
    },
    { text: 'Inyección cero con baterías.' },
  ]);
  const session = newSession(llm);
  await session.send('Crea Test 2 híbrido con baterías e inyección cero');
  const project = projectById(id);
  assert.equal(project.specs.hasBattery, true);
  assert.ok(usesBatteries(project) >= 1);
  assert.equal(resolveGridConnection(project.rates), 'zero_export');
  const card = assistants(session).at(-1)!.createdProposals![0].card;
  const battery = readEquipment(project.specs).batteries[0];
  assert.ok(card.equipment.includes(`${battery.count}× ${battery.brandModel}`), `inyección cero CON baterías: se listan (${card.equipment.join(' | ')})`);
  assert.match(createdHtml(details(session)), BATTERY_IN_CARD);
}

// ── 4. Reglas que se conservan ─────────────────────────────────────────────────────────────────────────────────────────
{
  const base = { ...structuredClone(BENCHMARK_PROJECT), id: 'qa-rules', syncStatus: 'local_only' } as ProjectSimulation;
  const card = createdProposalCard({ status: 'applied', tool: 'create_proposal', proposalId: base.id, changes: [], warnings: [], results: { before: null, after: engineResults(base) }, proposal: proposalStateSummary(base) })!;
  // Un cambio que deja la propuesta incompleta: sin cifras, con los motivos.
  const broken = { ...base, monthlyConsumption: Array(12).fill(0) } as ProjectSimulation;
  const after = engineResults(broken);
  assert.equal(after.complete, false);
  const edit = (patch: Partial<AssistantToolResponse>): AssistantToolResponse => ({ status: 'applied', tool: 'edit_proposal', proposalId: base.id, changes: [], warnings: [], results: { before: null, after }, proposal: proposalStateSummary(broken), ...patch });
  const refreshed = refreshCreatedProposalCard(card, edit({}));
  assert.equal(refreshed.metrics, null, 'incompleta: nunca cifras');
  assert.ok(refreshed.reasons.length > 0);
  // Lo que no aplica a esta tarjeta no la toca.
  assert.equal(refreshCreatedProposalCard(card, edit({ proposalId: 'otra' })), card);
  assert.equal(refreshCreatedProposalCard(card, edit({ status: 'pending_confirmation' })), card);
  assert.equal(refreshCreatedProposalCard(card, edit({ duplicate: true })), card);
  // Sin resultados nuevos: equipos al día, cifras anteriores.
  const noResults = refreshCreatedProposalCard(card, edit({ results: { before: null, after: null }, proposal: proposalStateSummary(base) }));
  assert.deepEqual(noResults.metrics, card.metrics);
}
reset({ defaultHasBattery: true });
{
  // «Creación deshecha» sigue mandando sobre la tarjeta al día.
  const llm = new ScriptedLlm([{ functionCalls: [{ id: 'fc-create', name: 'create_proposal', args: CREATE_ARGS }] }, { text: 'Creada.' }]);
  const session = newSession(llm);
  await session.send('Crea Test 3');
  const reply = assistants(session).at(-1)!;
  const activityId = reply.turn.tools[reply.createdProposals![0].callId]?.activityId ?? '';
  assert.ok(activityId);
  store.setState({ agentActivity: s().agentActivity.map((a) => (a.id === activityId ? { ...a, status: 'undone' as const } : a)) });
  const html = details(session);
  assert.match(html, /Creación deshecha/);
  assert.doesNotMatch(createdHtml(html), /\$\d/, 'deshecha: sin cifras');
}

// ── 5. Deshacer una edición que completó una propuesta incompleta vuelve a quitar sus cifras ────────────────────────────
reset({ defaultHasBattery: false });
store.setState({ equipmentCatalog: s().equipmentCatalog.map((item) => ({ ...item, priceUSD: 0, supplierPrices: [] })) });
{
  let id = '';
  const llm = new ScriptedLlm([
    { functionCalls: [{ id: 'fc-create-inc', name: 'create_proposal', args: CREATE_ARGS }] },
    () => {
      id = s().projects[0].id;
      return { functionCalls: [{ id: 'fc-complete', name: 'edit_proposal', args: { proposalId: id, title: 'Poner precios', ops: [
        { op: 'set', path: 'specs.panels[0].unitPriceUSD', valueJson: '100' },
        { op: 'set', path: 'specs.inverters[0].unitPriceUSD', valueJson: '1200' },
      ] } }] };
    },
    { text: 'Propuesta completada.' },
  ]);
  const session = newSession(llm);
  await session.send('Crea y completa Test 4');
  const reply = assistants(session).at(-1)!;
  const completedCard = reply.createdProposals![0].card;
  assert.ok(completedCard.metrics, 'tras completar en el mismo turno, la tarjeta tiene cifras');
  const editActivityId = turnChangeCards(reply, liveNow()).find((c) => c.input.title === 'Poner precios')?.input.activityId ?? '';
  assert.ok(editActivityId);
  const undone = session.undoActivity(editActivityId);
  assert.equal(undone.success, true, undone.error);
  const afterUndo = assistants(session).at(-1)!.createdProposals![0].card;
  assert.equal(afterUndo.metrics, null, 'al revertir la edición que completó la propuesta, desaparecen las cifras');
  assert.ok(afterUndo.reasons.length > 0, 'vuelve a mostrar los motivos de incompleta');
  assert.doesNotMatch(createdHtml(details(session)), /\$\d/, 'HTML sin cifras tras volver a incompleta');
}

console.log('PASS: assistant created-proposal card reflects the final state of the turn (no hidden batteries, no stale configuration).');
