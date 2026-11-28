// Decisión del dueño (2026-11-28): una propuesta sin inversor («ampliación» con 0 inversores) NO es válida si la hace la IA.
// El asistente de la app no puede dejar una propuesta sin inversor por ningún camino de edit_proposal: cada intento se rechaza
// con el motivo y la propuesta queda intacta. Por el dock el mínimo ya era 1.
import assert from 'node:assert/strict';
import { useSimulationStore } from '../store/useSimulationStore';
import { BENCHMARK_PROJECT } from '../engine/referenceCase';
import { assistantOwner } from '../features/assistant/tools';
import { executeAssistantToolset } from '../features/agentTools/appAssistant/toolset';
import { executeAgentTool } from '../features/agentTools/registry';
import { buildSystemInstruction } from '../features/agentTools/appAssistant/instructions';
import type { ProjectSimulation } from '../types';
import { offerCatalog, resetEvalStore } from './support/assistantHarness';

const store = useSimulationStore;
let seq = 0;

function seed(): ProjectSimulation {
  const p = structuredClone(BENCHMARK_PROJECT);
  p.id = 'inv-required';
  p.syncStatus = 'local_only';
  resetEvalStore({ catalog: offerCatalog(), projects: [p], view: 'simulator' });
  store.setState({ activeProjectId: p.id });
  return p;
}
const current = () => store.getState().projects.find((p) => p.id === 'inv-required')!;
const inverterUnits = (p: ProjectSimulation) => (p.specs.inverters ?? []).reduce((sum, g) => sum + (g.count ?? 0), 0);

const ATTEMPTS: Array<{ name: string; ops: Array<Record<string, unknown>> }> = [
  { name: 'cantidad 0 por ruta', ops: [{ op: 'set', path: 'specs.inverters[0].count', valueJson: '0' }] },
  { name: 'lista de inversores vacía', ops: [{ op: 'set', path: 'specs.inverters', valueJson: '[]' }] },
  { name: 'quitar el único grupo de inversores', ops: [{ op: 'remove_equipment', equipment: 'inverter', index: 0 }] },
  { name: 'elegir inversor con cantidad 0', ops: [{ op: 'select_equipment', equipment: 'inverter', index: 0, catalogItemId: 'eq-inv-luxpower-10k', count: 0 }] },
  { name: 'añadir un grupo con cantidad 0', ops: [{ op: 'add_equipment', equipment: 'inverter', catalogItemId: 'eq-inv-luxpower-10k', count: 0 }] },
  { name: 'espejo heredado inverterCount 0', ops: [{ op: 'set', path: 'specs.inverterCount', valueJson: '0' }] },
];

for (const attempt of ATTEMPTS) {
  const before = seed();
  assert.ok(inverterUnits(before) >= 1, 'la propuesta de partida tiene inversor');
  const response = await executeAssistantToolset(
    { name: 'edit_proposal', args: { proposalId: before.id, title: attempt.name, ops: attempt.ops } },
    { source: 'app-assistant', owner: assistantOwner(), turnId: 'inv-required', callId: `inv-${++seq}` },
  );
  const after = current();
  assert.equal(response.status, 'error', `${attempt.name}: debe rechazarse (fue ${response.status})`);
  assert.ok((response.error?.message ?? '').length > 0, `${attempt.name}: el rechazo lleva motivo`);
  assert.ok(inverterUnits(after) >= 1 && (after.specs.inverters ?? []).every((g) => (g.count ?? 0) >= 1), `${attempt.name}: la propuesta conserva su inversor`);
  assert.deepEqual(after.specs, before.specs, `${attempt.name}: nada cambió`);
}

// Los agentes externos (MCP) tampoco: propose_project_update no deja preparado un cambio que quite el inversor.
for (const [name, edits] of [
  ['MCP: inversores vacíos', [{ section: 'specs', field: 'inverters', valueJson: '[]' }]],
  ['MCP: inverterCount 0', [{ section: 'specs', field: 'inverterCount', valueJson: '0' }]],
  ['MCP: grupo de inversores con cantidad 0', [{ section: 'specs', field: 'inverters', valueJson: JSON.stringify([{ id: 'eq-inv-luxpower-10k', count: 0, unitPriceUSD: 1400 }]) }]],
] as const) {
  const before = seed();
  const outcome = await executeAgentTool(
    { name: 'propose_project_update', args: { id: before.id, title: name, edits } },
    { source: 'mcp', owner: assistantOwner() } as never,
  );
  assert.equal(outcome.status, 'error', `${name}: debe rechazarse (fue ${outcome.status})`);
  assert.deepEqual(current().specs, before.specs, `${name}: nada cambió`);
  assert.equal(store.getState().pendingAgentActions.length, 0, `${name}: no queda nada pendiente de confirmar`);
}

// El modelo lo sabe: no ofrece una propuesta sin inversor.
assert.match(buildSystemInstruction('app-assistant'), /sin inversor/i, 'la conducta dice que una propuesta sin inversor no es válida');

console.log('PASS: el asistente no puede dejar una propuesta sin inversor por ningún camino.');
