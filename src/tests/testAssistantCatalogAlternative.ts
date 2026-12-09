// Punto 2: un equipo que no está en el catálogo no se inventa. `search_equipment` sin coincidencia real lo avisa en su
// resultado; `suggest_equipment_alternative` propone un equipo del catálogo como un cambio que SIEMPRE espera la confirmación
// del usuario (también con el modo sin confirmación), con una tarjeta que dice qué se pidió; confirmar lo aplica como una
// elección normal del catálogo (con su precio y su deshacer) y rechazar no cambia nada.
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { useSimulationStore } from '../store/useSimulationStore';
import { BENCHMARK_PROJECT } from '../engine/referenceCase';
import { DEFAULT_EQUIPMENT_CATALOG } from '../data/defaultEquipmentCatalog';
import { DEFAULT_SIMULATION_SETTINGS } from '../store/defaultSimulationSettings';
import { DEFAULT_AGENT_POLICY } from '../store/slices/agentSlice';
import { DEFAULT_FEATURE_SETTINGS } from '../../shared/applicationFeatures';
import { EMPTY_UNDO_HISTORY } from '../store/undo/projectUndoJournal';
import { assistantOwner } from '../features/assistant/tools';
import { catalogMissWarning, executeAssistantToolset, listAssistantToolset } from '../features/agentTools/appAssistant/toolset';
import { buildSystemInstruction } from '../features/agentTools/appAssistant/instructions';
import { resetAssistantToolPorts } from '../features/agentTools/appAssistant/ports';
import { createAssistantSession, type SessionAssistantMessage } from '../features/assistant/session/assistantSession';
import { AssistantTurnDetails } from '../features/assistant/components/AssistantTurnDetails';
import { ScriptedLlm } from './support/scriptedLlm';
import type { ProjectSimulation } from '../types';

const store = useSimulationStore;
const s = () => store.getState();
const stamp = '2026-10-01T00:00:00.000Z';
const catalog = structuredClone(DEFAULT_EQUIPMENT_CATALOG).map((item) => ({ ...item, supplierPrices: [] as NonNullable<typeof item.supplierPrices> }));
const inverters = catalog.filter((e) => e.type === 'inverter');
const [current, other] = inverters;
assert.ok(current && other, 'el catálogo de prueba tiene al menos dos inversores');
other.supplierPrices = [{ id: 'sp-alt', supplierName: 'QA Inversores', priceUSD: 1650, stockStatus: 'in_stock', updatedAt: stamp }];
const base: ProjectSimulation = {
  ...structuredClone(BENCHMARK_PROJECT), id: 'alt-base', syncStatus: 'local_only',
  specs: {
    ...structuredClone(BENCHMARK_PROJECT.specs), hasBattery: false, batteries: [],
    inverters: [{ id: 'g-i', catalogItemId: current.id, brandModel: current.displayName, powerKW: current.powerKW ?? 8, count: 1, unitPriceUSD: 1400, priceSource: 'manual' }],
  } as ProjectSimulation['specs'],
};
const reset = (patch: Record<string, unknown> = {}) => store.setState({
  appAssistantEnabled: true, workspaceScope: 'local', projects: [structuredClone(base)], activeProjectId: '', activeView: 'dashboard',
  equipmentCatalog: structuredClone(catalog), deletedEquipmentIds: [], equipmentConflicts: {}, sessionGeneration: 0,
  defaultSimulationSettings: DEFAULT_SIMULATION_SETTINGS, localFeatureSettings: { ...DEFAULT_FEATURE_SETTINGS },
  agentPolicy: DEFAULT_AGENT_POLICY, agentActivity: [], pendingAgentActions: [], undoHistory: EMPTY_UNDO_HISTORY, canUndo: false, canRedo: false,
  geminiApiKey: 'synthetic-key', geminiModel: 'gemini-4-hydrogen',
  syncSettings: { ...s().syncSettings, currentUser: null, authToken: null, autoSyncEnabled: false },
  ...patch,
});
let seq = 0;
const run = (name: string, args: Record<string, unknown>) => executeAssistantToolset({ name, args }, { source: 'app-assistant', owner: assistantOwner(), turnId: 'turn-alt', callId: `c${seq++}` });
const inverterOf = () => s().projects[0].specs.inverters![0];
const REQUESTED = 'Inversor Zeta Quantum 9.7 kW';
const suggestion = { proposalId: 'alt-base', requested: REQUESTED, equipment: 'inverter', catalogItemId: other.id, reason: 'la potencia más cercana.' };

// ── 1. La herramienta está declarada (protegida) y las instrucciones dicen cuándo usarla ──────────────────────────────
reset();
{
  const definition = listAssistantToolset().find((d) => d.name === 'suggest_equipment_alternative');
  assert.equal(definition?.kind, 'guarded');
  const instruction = buildSystemInstruction('app-assistant', { tools: listAssistantToolset() });
  assert.match(instruction, /nunca inventes un equipo/i);
  assert.match(instruction, /suggest_equipment_alternative/);
}

// ── 2. search_equipment sin coincidencia real lo dice en el resultado; con coincidencia, no ───────────────────────────
{
  const miss = await run('search_equipment', { query: 'Zeta Quantum Hiperbólico' });
  assert.equal(miss.status, 'ok');
  assert.ok(miss.warnings.some((w) => /no está en el catálogo/.test(w) && /suggest_equipment_alternative/.test(w)), miss.warnings.join(' | '));
  const hit = await run('search_equipment', { query: current.displayName });
  assert.equal(hit.status, 'ok');
  assert.deepEqual(hit.warnings, [], 'una coincidencia literal no avisa');
  assert.equal(catalogMissWarning({ query: '' }, { equipment: [] }), undefined, 'listar sin texto no es una búsqueda fallida');
  // Un candidato por marca y especificación, o por marca y nombre, SÍ está en el catálogo (el emparejador solo devuelve equipos
  // en los que aparecen todas las palabras pedidas y cuya potencia o capacidad coincide): no es una ausencia.
  assert.equal(catalogMissWarning({ query: 'x' }, { equipment: [{ match: 'spec' }, { match: 'partial' }] }), undefined);
  assert.match(catalogMissWarning({ query: 'x' }, { equipment: [] })!, /«x» no está en el catálogo/);
  assert.equal(catalogMissWarning({ query: 'x' }, { equipment: [{ match: 'exact' }] }), undefined);
  assert.equal(catalogMissWarning({ query: 'x' }, { equipment: [{}] }), undefined);
}

// ── 2b. QA con modelo real (PR #318): marca y potencia que coinciden no llevan aviso de ausencia ───────────────────────────
// «Jinko 650», «Jinko 650W», «Inversor weco 16 kw» y «Bateria WECO 16.0 kwh 51.2 vdc» devolvían el equipo correcto JUNTO con
// «no está en el catálogo… dile al usuario que no está», y el modelo se lo repetía al usuario.
{
  const of = (type: string) => catalog.find((e) => e.type === type)!;
  const jinko = { ...of('panel'), id: 'qa-jinko-650', brand: 'Jinko Solar', modelSeries: 'Tiger Neo', displayName: 'Módulos Jinko Solar JKM650N-78HL4 (650W)', powerW: 650 };
  const wecoInverter = { ...of('inverter'), id: 'qa-weco-inv-16', brand: 'WeCo', modelSeries: 'HBI', displayName: 'Inversor híbrido WeCo HBI 16K-LV (16 kW)', powerKW: 16 };
  const wecoBattery = { ...of('battery'), id: 'qa-weco-bat-16', brand: 'WeCo', modelSeries: '16K3-XP', displayName: 'Batería de litio WeCo 16K3-XP 51.2V (16 kWh)', capacityKWh: 16 };
  reset({ equipmentCatalog: [...structuredClone(catalog), jinko, wecoInverter, wecoBattery] });
  type Found = { equipment: { id: string; match?: string }[] };
  for (const [query, id] of [['Jinko 650', jinko.id], ['Jinko 650W', jinko.id], ['Inversor weco 16 kw', wecoInverter.id], ['Bateria WECO 16.0 kwh 51.2 vdc', wecoBattery.id]]) {
    const found = await run('search_equipment', { query });
    assert.equal((found.data as Found).equipment[0]?.id, id, `«${query}» encuentra el equipo: ${JSON.stringify((found.data as Found).equipment.map((e) => [e.id, e.match]))}`);
    assert.deepEqual(found.warnings, [], `«${query}»: el equipo está en el catálogo, sin aviso de ausencia`);
  }
  // El caso legítimo se conserva: la marca existe pero esa potencia no, o el modelo no existe → aviso y alternativa.
  for (const query of ['Jinko 700W', 'Inversor weco 25 kw', 'Batería Zeta Quantum 16 kWh']) {
    const absent = await run('search_equipment', { query });
    assert.deepEqual((absent.data as Found).equipment, [], `«${query}» no está`);
    assert.ok(absent.warnings.some((w) => /no está en el catálogo/.test(w) && /suggest_equipment_alternative/.test(w)), `«${query}»: ${absent.warnings.join(' | ')}`);
  }
  reset();
}

// ── 3. Proponer la alternativa: queda pendiente (nada cambia), con el aviso y el diff del cambio ─────────────────────
{
  const pending = await run('suggest_equipment_alternative', suggestion);
  assert.equal(pending.status, 'pending_confirmation', JSON.stringify(pending.error));
  assert.equal(inverterOf().brandModel, current.displayName, 'sin confirmar no cambia nada');
  assert.ok(pending.actionId);
  assert.match(pending.warnings[0], new RegExp(`«${REQUESTED}» no está en el catálogo\\. Alternativa propuesta: .+ \\(la potencia más cercana\\)\\.`));
  assert.ok(pending.changes.some((c) => c.path === 'specs.inverters[0].brandModel' && c.after === other.displayName), 'el diff es el de elegir ese equipo');
  assert.deepEqual((pending.data as { catalogAlternative: unknown }).catalogAlternative, { requested: REQUESTED, equipment: 'inverter', alternative: { catalogItemId: other.id, name: other.displayName }, reason: 'la potencia más cercana.' });
  const action = s().pendingAgentActions.find((a) => a.id === pending.actionId)!;
  assert.match(action.title, new RegExp(`Usar .+ en lugar de «${REQUESTED}»`));
  // Confirmar lo aplica como una elección del catálogo: modelo, enlace al catálogo y precio de la oferta.
  assert.equal(s().confirmAgentAction(action.id).success, true);
  assert.equal(inverterOf().brandModel, other.displayName);
  assert.equal(inverterOf().catalogItemId, other.id);
  assert.equal(inverterOf().unitPriceUSD, 1650, 'con el precio de su oferta, no uno inventado');
}

// ── 4. Rechazar no cambia nada ─────────────────────────────────────────────────────────────────────────────────────────
reset();
{
  const pending = await run('suggest_equipment_alternative', suggestion);
  s().rejectAgentAction(pending.actionId!);
  assert.equal(inverterOf().brandModel, current.displayName);
  assert.equal(s().agentActivity.length, 0);
}

// ── 5. Siempre pide confirmación: tampoco el modo sin confirmación (todo «permitir») la aplica sola ─────────────────────
reset({ agentPolicy: { ...DEFAULT_AGENT_POLICY, internal: { read: 'allow', draft: 'allow', guarded: 'allow' } } });
{
  const pending = await run('suggest_equipment_alternative', suggestion);
  assert.equal(pending.status, 'pending_confirmation', 'la confirmación es el propósito de la herramienta');
  assert.equal(inverterOf().brandModel, current.displayName);
}

// ── 6. Errores que orientan al modelo: tipo equivocado, o el equipo pedido SÍ está en el catálogo ─────────────────────
reset();
{
  const wrongType = await run('suggest_equipment_alternative', { ...suggestion, equipment: 'panel' });
  assert.equal(wrongType.status, 'error');
  assert.match(wrongType.error!.message, /no es un panel del catálogo/);
  const listed = await run('suggest_equipment_alternative', { ...suggestion, requested: `  ${current.displayName.toUpperCase()} ` });
  assert.equal(listed.status, 'error');
  assert.match(listed.error!.message, /sí está en el catálogo .*select_equipment/);
  const unknown = await run('suggest_equipment_alternative', { ...suggestion, catalogItemId: 'no-existe' });
  assert.equal(unknown.status, 'error');
  assert.equal(s().pendingAgentActions.length, 0);
}

// ── 7. En el panel: la tarjeta dice a la vista qué se pidió y ofrece Confirmar y Rechazar; «sí» en el chat confirma ───
reset();
{
  resetAssistantToolPorts();
  const llm = new ScriptedLlm([
    { functionCalls: [{ id: 'a', name: 'suggest_equipment_alternative', args: suggestion }] },
    { text: 'Ese inversor no está en el catálogo; te propongo otro, confírmalo.' },
    { text: 'Hecho.' },
  ]);
  let turn = 0;
  const session = createAssistantSession({ createClient: () => llm, newTurnId: () => `turn-ui-${++turn}`, sleep: async () => {} });
  session.connectPorts();
  await session.send(`Ponle un ${REQUESTED}`);
  const reply = session.getState().messages[1] as SessionAssistantMessage;
  const card = reply.changeCards?.[0].input;
  assert.equal(card?.status, 'pending_confirmation');
  assert.equal(card?.title, 'Alternativa del catálogo');
  assert.match(card?.notice ?? '', new RegExp(`«${REQUESTED}» no está en el catálogo`));
  const noop = { confirmPending() {}, rejectPending() {}, undo() {}, continueTurn() {} };
  const live = { agentActivity: s().agentActivity, pendingAgentActions: s().pendingAgentActions, projects: s().projects, now: Date.now() };
  const html = renderToStaticMarkup(createElement(AssistantTurnDetails, { message: reply, busy: false, actions: noop, live }));
  assert.match(html, /data-change-card-notice[^>]*>«Inversor Zeta Quantum 9\.7 kW» no está en el catálogo\. Alternativa propuesta:/);
  assert.match(html, />Confirmar<\/button>/);
  assert.match(html, />Rechazar<\/button>/);
  assert.equal(inverterOf().brandModel, current.displayName, 'aún sin aplicar');
  await session.send('sí');
  assert.equal(inverterOf().brandModel, other.displayName, 'el «sí» del chat confirma la alternativa');
  llm.assertDone();
}

console.log('testAssistantCatalogAlternative: ok');
