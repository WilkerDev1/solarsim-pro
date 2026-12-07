// Feedback del dueño (2026-11-28, tras usar la 2.11.0): el asistente debe ser más proactivo con los precios.
//  · Por defecto, un costo de equipo que el usuario dicta (o que figura en su hoja adjunta) se aplica al momento, con deshacer:
//    el control estricto («confirmar precios escritos a mano») existe, pero viene apagado y se elige en Ajustes → Agentes.
//  · Puede duplicar una propuesta (duplicate_proposal está en su conjunto).
//  · Sus instrucciones fijan la prioridad de precios (hoja/usuario → oferta → genérico → preguntar), piden pasar TODAS las
//    filas de equipos de una hoja y respuestas cortas.
import assert from 'node:assert/strict';
import { useSimulationStore } from '../store/useSimulationStore';
import { BENCHMARK_PROJECT } from '../engine/referenceCase';
import { DEFAULT_AGENT_POLICY, normalizeAgentPolicy, type AgentPolicy } from '../store/slices/agentSlice';
import { assistantOwner } from '../features/assistant/tools';
import { executeAssistantToolset, listAssistantToolset } from '../features/agentTools/appAssistant/toolset';
import { APP_ASSISTANT_TOOLSET } from '../features/agentTools/appAssistant/definitions';
import { appAssistantConductLayer } from '../features/agentTools/appAssistant/instructions';
import type { ProjectSimulation } from '../types';
import { offerCatalog, resetEvalStore } from './support/assistantHarness';

const store = useSimulationStore;
let seq = 0;
function seed(policy: AgentPolicy = DEFAULT_AGENT_POLICY): ProjectSimulation {
  const p = structuredClone(BENCHMARK_PROJECT);
  p.id = 'proactive';
  p.syncStatus = 'local_only';
  resetEvalStore({ catalog: offerCatalog(), projects: [p], view: 'simulator', patch: { agentPolicy: policy } });
  store.setState({ activeProjectId: p.id });
  return p;
}
const current = () => store.getState().projects.find((p) => p.id === 'proactive')!;
const manualPrice = () => executeAssistantToolset(
  { name: 'edit_proposal', args: { proposalId: 'proactive', title: 'Precio de la hoja', ops: [{ op: 'set', path: 'specs.inverters[0].unitPriceUSD', valueJson: '2250' }] } },
  { source: 'app-assistant', owner: assistantOwner(), turnId: 'proactive', callId: `p-${++seq}` },
);

// ── 1. Por defecto: el precio dictado se aplica al momento, con procedencia manual y deshacer ───────────────────────────────
assert.equal(DEFAULT_AGENT_POLICY.appAssistantProfile, 'live-edit');
seed();
let response = await manualPrice();
assert.equal(response.status, 'applied', `por defecto se aplica al momento (fue ${response.status}: ${response.error?.message ?? ''})`);
assert.equal(current().specs.inverters?.[0].unitPriceUSD, 2250);
assert.equal(current().specs.inverters?.[0].priceSource, 'manual', 'queda como precio manual');
assert.ok(response.activityId, 'con actividad para deshacer');
assert.equal(store.getState().pendingAgentActions.filter((a) => a.status === 'pending').length, 0);

// ── 1b. Una hoja en un solo cambio: elegir el modelo y ponerle el precio de la hoja no choca («se pisan») ni lo pierde ──────────
seed();
response = await executeAssistantToolset(
  { name: 'edit_proposal', args: { proposalId: 'proactive', title: 'Hoja', ops: [
    { op: 'select_equipment', equipment: 'panel', catalogItemId: 'eq-mod-cs-620', count: 30 },
    { op: 'set', path: 'specs.panels[0].unitPriceUSD', valueJson: '90' },
    { op: 'select_equipment', equipment: 'inverter', catalogItemId: 'eq-inv-luxpower-8k', count: 2 },
    { op: 'set', path: 'specs.inverters[0].unitPriceUSD', valueJson: '1300' },
    { op: 'add_equipment', equipment: 'inverter', catalogItemId: 'eq-inv-luxpower-10k', count: 1 },
    { op: 'set', path: 'specs.inverters[1].unitPriceUSD', valueJson: '1650' },
  ] } },
  { source: 'app-assistant', owner: assistantOwner(), turnId: 'proactive', callId: `p-${++seq}` },
);
assert.equal(response.status, 'applied', `la hoja se aplica en un solo cambio (fue ${response.status}: ${response.error?.message ?? ''})`);
const sheet = current().specs;
assert.deepEqual([sheet.panels?.[0].count, sheet.panels?.[0].unitPriceUSD, sheet.panels?.[0].priceSource], [30, 90, 'manual'], 'paneles con la cantidad y el precio de la hoja');
assert.equal(sheet.autoCalculatePanels, false, 'una cantidad explícita apaga el dimensionado automático');
assert.deepEqual(sheet.inverters?.map((g) => [g.count, g.unitPriceUSD, g.priceSource]), [[2, 1300, 'manual'], [1, 1650, 'manual']], 'dos grupos de inversores con sus precios');
// El orden que usa a veces el modelo: precio y cantidad del inversor existente ANTES de añadir el segundo. Tampoco choca.
seed();
response = await executeAssistantToolset(
  { name: 'edit_proposal', args: { proposalId: 'proactive', title: 'Hoja', ops: [
    { op: 'set', path: 'specs.inverters[0].count', valueJson: '2' },
    { op: 'set', path: 'specs.inverters[0].unitPriceUSD', valueJson: '1300' },
    { op: 'add_equipment', equipment: 'inverter', catalogItemId: 'eq-inv-luxpower-10k', count: 1 },
    { op: 'set', path: 'specs.inverters[1].unitPriceUSD', valueJson: '1650' },
  ] } },
  { source: 'app-assistant', owner: assistantOwner(), turnId: 'proactive', callId: `p-${++seq}` },
);
assert.equal(response.status, 'applied', `campos antes de añadir: ${response.status} ${response.error?.message ?? ''}`);
assert.deepEqual(current().specs.inverters?.map((g) => [g.count, g.unitPriceUSD]), [[2, 1300], [1, 1650]]);
// Sin precio en la hoja, el del catálogo (oferta de proveedor).
seed();
response = await executeAssistantToolset(
  { name: 'edit_proposal', args: { proposalId: 'proactive', ops: [{ op: 'select_equipment', equipment: 'inverter', catalogItemId: 'eq-inv-luxpower-8k', count: 1 }] } },
  { source: 'app-assistant', owner: assistantOwner(), turnId: 'proactive', callId: `p-${++seq}` },
);
assert.deepEqual([current().specs.inverters?.[0].unitPriceUSD, current().specs.inverters?.[0].priceSource], [1400, 'supplier'], 'sin precio dictado: la oferta del catálogo');

// ── 2. Control estricto, elegido en Ajustes: el mismo cambio espera confirmación ────────────────────────────────────────────
seed({ ...DEFAULT_AGENT_POLICY, appAssistantProfile: 'confirm-manual-prices' });
response = await manualPrice();
assert.equal(response.status, 'pending_confirmation', 'con el control estricto, el precio a mano se confirma');
assert.notEqual(current().specs.inverters?.[0].unitPriceUSD, 2250);
// …pero lo demás sigue en vivo.
response = await executeAssistantToolset(
  { name: 'edit_proposal', args: { proposalId: 'proactive', title: 'Cobertura', ops: [{ op: 'set', path: 'rates.targetCoveragePct', valueJson: '90' }] } },
  { source: 'app-assistant', owner: assistantOwner(), turnId: 'proactive', callId: `p-${++seq}` },
);
assert.equal(response.status, 'applied');

// El ajuste se guarda y se normaliza; lo desconocido vuelve al de fábrica.
assert.equal(normalizeAgentPolicy({ appAssistantProfile: 'confirm-manual-prices' }).appAssistantProfile, 'confirm-manual-prices');
assert.equal(normalizeAgentPolicy({ appAssistantProfile: 'confirm' }).appAssistantProfile, 'confirm');
assert.equal(normalizeAgentPolicy({ appAssistantProfile: 'otra' } as never).appAssistantProfile, 'live-edit');

// ── 3. Duplicar: está en el conjunto y crea la copia ────────────────────────────────────────────────────────────────────────
assert.ok((APP_ASSISTANT_TOOLSET as readonly string[]).includes('duplicate_proposal'));
seed();
assert.ok(listAssistantToolset().some((tool) => tool.name === 'duplicate_proposal'));
response = await executeAssistantToolset(
  { name: 'duplicate_proposal', args: { id: 'proactive' } },
  { source: 'app-assistant', owner: assistantOwner(), turnId: 'proactive', callId: `p-${++seq}` },
);
assert.equal(response.status, 'applied', `duplicar se aplica (fue ${response.status}: ${response.error?.message ?? ''})`);
assert.equal(store.getState().projects.filter((p) => !p.isDeleted).length, 2, 'hay una copia');

// ── 4. Instrucciones ────────────────────────────────────────────────────────────────────────────────────────────────────────
const conduct = appAssistantConductLayer();
assert.match(conduct, /precio que el usuario dicta o que figura en su hoja/i, 'el precio de la hoja o del usuario va primero');
assert.match(conduct, /oferta de proveedor.*precio genérico/is, 'después, oferta y genérico');
assert.match(conduct, /todas las filas de equipos/i, 'una hoja se pasa entera');
assert.match(conduct, /dupl[ií]ca/i, 'sabe duplicar');
assert.match(conduct, /una o dos frases cortas/i, 'respuestas cortas');
assert.doesNotMatch(conduct, /qué cambió, qué supusiste, qué falta/i, 'sin el resumen largo de cada turno');

console.log('PASS: precios proactivos por defecto, control estricto opcional, duplicar y conducta breve.');
