// Lote C del análisis de los registros reales del asistente (8 de diciembre de 2026, «Jinko 650»): la búsqueda cortaba a 12 sin
// decirlo y el modelo concluyó que el equipo no estaba en el catálogo.
//  C4. `search_equipment` dice cuántos hay y si recortó, y pone primero lo que coincide con un número de la consulta.
import assert from 'node:assert/strict';
import { useSimulationStore } from '../store/useSimulationStore';
import { BENCHMARK_PROJECT } from '../engine/referenceCase';
import { assistantOwner } from '../features/assistant/tools';
import { executeAssistantToolset } from '../features/agentTools/appAssistant/toolset';
import type { ProjectSimulation } from '../types';
import { offerCatalog, resetEvalStore } from './support/assistantHarness';

const store = useSimulationStore;
const ID = 'lote-c';
let seq = 0;
function seed(patch: (p: ProjectSimulation) => void = () => {}, catalog = offerCatalog()): ProjectSimulation {
  const p = structuredClone(BENCHMARK_PROJECT);
  p.id = ID;
  p.syncStatus = 'local_only';
  p.specs.dopExchangeRate = 61.1;
  p.customization = { ...p.customization, attachedPdfs: [] };
  patch(p);
  resetEvalStore({ catalog, projects: [p], view: 'simulator' });
  store.setState({ activeProjectId: p.id });
  return p;
}
const current = () => store.getState().projects.find((p) => p.id === ID)!;
const run = (name: string, args: Record<string, unknown>) =>
  executeAssistantToolset({ name, args }, { source: 'app-assistant', owner: assistantOwner(), turnId: 'lote-c', callId: `c-${++seq}` });
const edit = (ops: Record<string, unknown>[], extra: Record<string, unknown> = {}) => run('edit_proposal', { proposalId: ID, ops, ...extra });
type Response = Awaited<ReturnType<typeof run>>;
const why = (r: Response) => `${r.status}: ${JSON.stringify(r.error ?? r.warnings)}`;
const errorAt = (r: Response, path: string, pattern: RegExp) =>
  assert.ok(r.status === 'error' && r.error?.errors?.some((e) => e.path === path && pattern.test(e.message)), `${path} ~ ${pattern}: ${why(r)}`);
const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;

// ── C4. search_equipment: cuántos hay, si recortó, y primero lo del número pedido ─────────────────────────────────────────────
{
  const catalog = offerCatalog().filter((e) => e.type !== 'panel');
  const template = offerCatalog().find((e) => e.type === 'panel')!;
  const jinko = (powerW: number) => ({ ...template, id: `eq-jinko-${powerW}`, brand: 'Jinko Solar', modelSeries: 'Tiger Neo', displayName: `Módulos Jinko Solar JKM${powerW}N (${powerW}W)`, powerW, supplierPrices: [] });
  // Catorce Jinko; el de 650 W queda el último, fuera del corte a 12 (el caso del registro: «no está en el catálogo»).
  const powers = [565, 570, 575, 580, 585, 590, 595, 600, 605, 610, 615, 620, 625, 650];
  seed(undefined, [...catalog, ...powers.map(jinko)]);
  type Found = { equipment: { id: string; name: string }[]; limit: number; total: number; truncated: boolean };
  const search = async (args: Record<string, unknown>) => (await run('search_equipment', args)).data as Found;
  let found = await search({ query: 'Jinko', type: 'panel' });
  assert.deepEqual([found.equipment.length, found.limit, found.total, found.truncated], [12, 12, 14, true], 'dice que hay más de los que muestra');
  found = await search({ query: 'Jinko 650' });
  assert.equal(found.equipment[0].id, 'eq-jinko-650', `«Jinko 650» encuentra el de 650 W: ${found.equipment.map((e) => e.name).join(' | ')}`);
  // La consulta literal con un número: primero el equipo cuya potencia es ese número, aunque estuviera fuera del corte.
  seed(undefined, [...catalog, ...powers.slice(0, 13).map((w) => ({ ...jinko(w), displayName: `Módulos Jinko Solar Serie 650 (${w}W)` })), jinko(650)]);
  found = await search({ query: '650' });
  assert.deepEqual([found.total, found.truncated, found.equipment[0].id], [14, true, 'eq-jinko-650']);
  found = await search({ query: 'JKM650N' });
  assert.deepEqual([found.equipment.length, found.total, found.truncated], [1, 1, false]);
}

console.log('PASS: search_equipment dice el total y si recortó, y pone primero el equipo cuya potencia o capacidad es el número pedido.');
