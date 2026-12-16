import assert from 'node:assert/strict';
import { useSimulationStore } from '../store/useSimulationStore';
import { BENCHMARK_PROJECT } from '../engine/referenceCase';
import { DEFAULT_EQUIPMENT_CATALOG } from '../data/defaultEquipmentCatalog';
import { DEFAULT_SIMULATION_SETTINGS } from '../store/defaultSimulationSettings';
import { DEFAULT_AGENT_POLICY, normalizeAgentPolicy, type AgentPolicy } from '../store/slices/agentSlice';
import { DEFAULT_FEATURE_SETTINGS, featureScope } from '../../shared/applicationFeatures';
import { EMPTY_UNDO_HISTORY } from '../store/undo/projectUndoJournal';
import { AGENT_TOOL_DEFINITIONS, findAgentTool } from '../../shared/agentTools/definitions';
import type { AgentSource, JsonSchema } from '../../shared/agentTools/types';
import { executeAgentTool, listAgentTools, ALWAYS_CONFIRM_TOOLS } from '../features/agentTools/registry';
import { assistantOwner, executeAssistantTool } from '../features/assistant/tools';
import { recommendBatteryCount } from '../domain/sizing';
import { APP_ASSISTANT_TOOLSET, appAssistantToolDefinitions, executeAssistantToolset, listAssistantToolset, type AssistantToolResponse, catalogMissWarning, operationsTouchPricing } from '../features/agentTools/appAssistant/toolset';
import { APP_ASSISTANT_OWN_TOOLS } from '../features/agentTools/appAssistant/definitions';
import { resetAssistantToolPorts, setAssistantToolPorts } from '../features/agentTools/appAssistant/ports';
import type { ProjectSimulation, AttachedPDFDocument } from '../types';
import { PDFDocument } from 'pdf-lib';
import { registerChatFile, forgetChatFiles } from '../features/assistant/chatFiles';
import { buildAITariffContext } from '../utils/aiTariffContext';
import type { SolarEquipmentItem } from '../types/equipment';
import { offerCatalog, resetEvalStore, frOf, lastAssistant, newEvalSession } from './support/assistantHarness';
import { suggestFieldPaths, PROJECT_FIELDS, fieldCurrency, fieldUnit } from '../domain/projectFields';
import { batchDopRate, dopToUsd } from '../domain/proposalCurrency';
import { responseForModel, isBookkeepingPath } from '../features/agentTools/appAssistant/modelView';
import { changeCardInputFromResponse, buildChangeCardView } from '../features/assistantFeedback/changeCardModel';
import { effectiveGenericPrice } from '../store/slices/equipmentPriceSlice';
import { serializeSimulationStore } from '../store/persistence/serializeSimulationStore';
import { undoAssistantActivity } from '../features/agentTools/appAssistant/handlers';
import { appAssistantConductLayer, buildSystemInstruction } from '../features/agentTools/appAssistant/instructions';
import { calculateProjectFinancialSummary } from '../engine/financeEngine';
import type { GenericPriceInfo } from '../../shared/equipmentPrices';
import { ScriptedLlm } from './support/scriptedLlm';
import { assistantPanelKey, assistantProjectId, assistantVisibleIn } from '../features/assistant/assistantScope';
import { editableFieldPaths, editablePathsDigest, proposalStateSummary, engineResults } from '../domain/proposalSnapshot';
import { averageBlockEnergyRateDOP } from '../../shared/tariffRules';
import { enterSyntheticOrganization, projectOf, seedFreshProposal, sectionsOf } from '../../scripts/qa/assistantEvalHarness';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createAssistantSession, type SessionAssistantMessage } from '../features/assistant/session/assistantSession';
import { AssistantTurnDetails } from '../features/assistant/components/AssistantTurnDetails';
import { createNewProposal, isConsumptionEstimated } from '../domain/newProposal';
import { section, finish, resetEachSection } from './support/testKitA';
import { agentToolPermission } from '../../shared/agentTools/toolPermissions';
import { APP_ASSISTANT_TOOL_PERMISSIONS, assistantToolPermission } from '../features/agentTools/appAssistant/toolPermissions';
import { ASSISTANT_APP_VIEWS, resolveNavigation } from '../features/agentTools/appAssistant/navigation';
import { ROLE_MODULE_DEFAULTS, type ModulePermissions } from '../../shared/permissions';

resetEachSection(useSimulationStore);

/** Banco de pruebas de una propuesta para `executeAssistantToolset` (cada sección con su id, turno y contador de llamadas). */
function toolBench(ID: string, turnId: string, prefix: string, base: (p: ProjectSimulation) => void = () => {}) {
  let seq = 0;
  const seed = (patch: (p: ProjectSimulation) => void = () => {}, catalog = offerCatalog()): ProjectSimulation => {
    const p = structuredClone(BENCHMARK_PROJECT);
    p.id = ID;
    p.syncStatus = 'local_only';
    p.specs.dopExchangeRate = 61.1;
    base(p);
    p.customization = { ...p.customization, attachedPdfs: [] };
    patch(p);
    resetEvalStore({ catalog, projects: [p], view: 'simulator' });
    useSimulationStore.setState({ activeProjectId: p.id });
    return p;
  };
  const current = () => useSimulationStore.getState().projects.find((p) => p.id === ID)!;
  const run = (name: string, args: Record<string, unknown>) => executeAssistantToolset({ name, args }, { source: 'app-assistant', owner: assistantOwner(), turnId, callId: `${prefix}-${++seq}` });
  const edit = (ops: Record<string, unknown>[], extra: Record<string, unknown> = {}) => run('edit_proposal', { proposalId: ID, ops, ...extra });
  const why = (r: ToolResponse) => `${r.status}: ${JSON.stringify(r.error ?? r.warnings)}`;
  const errorAt = (r: ToolResponse, path: string, pattern: RegExp) =>
    assert.ok(r.status === 'error' && r.error?.errors?.some((e) => e.path === path && pattern.test(e.message)), `${path} ~ ${pattern}: ${why(r)}`);
  return { store: useSimulationStore, ID, seed, current, run, edit, why, errorAt };
}
type ToolResponse = Awaited<ReturnType<typeof executeAssistantToolset>>;

const store = useSimulationStore;
const s = () => store.getState();
const stamp = '2026-10-01T00:00:00.000Z';
const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;

await section('AssistantToolset', async () => {
  const catalog = structuredClone(DEFAULT_EQUIPMENT_CATALOG).map((item) => ({ ...item, supplierPrices: [] as NonNullable<typeof item.supplierPrices> }));
  const panel = catalog.find((e) => e.id === 'eq-mod-cs-620')!;
  const inverter = catalog.find((e) => e.id === 'eq-inv-luxpower-8k')!;
  const battery = catalog.find((e) => e.type === 'battery')!;
  panel.supplierPrices = [{ id: 'sp-p', supplierName: 'QA Paneles', priceUSD: 95, stockStatus: 'in_stock', updatedAt: stamp }];
  inverter.supplierPrices = [{ id: 'sp-i', supplierName: 'QA Inversores', priceUSD: 1400, stockStatus: 'in_stock', updatedAt: stamp }];
  battery.supplierPrices = [{ id: 'sp-b', supplierName: 'QA Baterías', priceUSD: 2100, stockStatus: 'in_stock', updatedAt: stamp }];
  /** La propuesta de referencia sin batería: la de Ajustes oculta, sin precio ni equipo del catálogo. */
  const base: ProjectSimulation = {
    ...structuredClone(BENCHMARK_PROJECT), id: 'f3a-base', syncStatus: 'local_only',
    specs: { ...structuredClone(BENCHMARK_PROJECT.specs), hasBattery: false, batteries: [{ id: 'b0', brandModel: 'Batería de Ajustes 10 kWh', capacityKWh: 10, count: 1, dodPct: 90 }] },
  };
  const other: ProjectSimulation = { ...structuredClone(BENCHMARK_PROJECT), id: 'f3a-other', syncStatus: 'local_only' };
  const reset = (options: { catalog?: SolarEquipmentItem[] } = {}) => store.setState({
    appAssistantEnabled: true, workspaceScope: 'local', projects: [structuredClone(base), structuredClone(other)], activeProjectId: '', activeView: 'dashboard',
    equipmentCatalog: structuredClone(options.catalog ?? catalog), deletedEquipmentIds: [], equipmentConflicts: {}, sessionGeneration: 0,
    defaultSimulationSettings: DEFAULT_SIMULATION_SETTINGS, localFeatureSettings: { ...DEFAULT_FEATURE_SETTINGS },
    agentPolicy: DEFAULT_AGENT_POLICY, agentActivity: [], pendingAgentActions: [], undoHistory: EMPTY_UNDO_HISTORY, canUndo: false, canRedo: false,
    syncSettings: { ...store.getState().syncSettings, currentUser: null, authToken: null, autoSyncEnabled: false },
  });
  let call = 0;
  const ctx = (turnId = 'turn-1', callId = String(call++)) => ({ source: 'app-assistant' as AgentSource, owner: assistantOwner(), turnId, callId });
  const run = (name: string, args: Record<string, unknown>, context = ctx()) => executeAssistantToolset({ name, args }, context);
  const projectOf = (id: string) => s().projects.find((p) => p.id === id)!;
  const undoSteps = (id: string) => s().undoHistory.journals[id]?.undo.length ?? 0;
  const allowAll = () => store.setState({ agentPolicy: { ...DEFAULT_AGENT_POLICY, internal: { read: 'allow', draft: 'allow', guarded: 'allow' } } });
  /** Perfil «confirmar» (F3b): los precios vuelven a pedir confirmación en la app; así se prueba el camino de la cola. */
  const confirmPrices = () => store.setState({ agentPolicy: { ...DEFAULT_AGENT_POLICY, appAssistantProfile: 'confirm' } });
  /** La forma común de todas las herramientas: cambios, resultados antes y después, avisos y el resumen vivo. */
  function assertCommonShape(result: AssistantToolResponse, label: string) {
    assert.ok(['ok', 'applied', 'pending_confirmation', 'error'].includes(result.status), `${label}: estado`);
    assert.ok(Array.isArray(result.changes), `${label}: changes`);
    for (const change of result.changes) {
      assert.equal(typeof change.path, 'string', `${label}: ruta del cambio`);
      assert.equal(typeof change.label, 'string', `${label}: etiqueta del cambio`);
      assert.ok('before' in change && 'after' in change && typeof change.derived === 'boolean', `${label}: antes, después y derivado`);
    }
    assert.ok(result.results && 'before' in result.results && 'after' in result.results, `${label}: resultados antes y después`);
    assert.ok(Array.isArray(result.warnings), `${label}: avisos`);
    assert.ok('proposal' in result, `${label}: resumen vivo de la propuesta`);
    // Una propuesta incompleta nunca lleva cifras: lleva sus motivos.
    for (const side of [result.results.before, result.results.after]) {
      if (!side) continue;
      if (side.complete) assert.equal(typeof side.metrics.contractPriceUSD, 'number', `${label}: métricas`);
      else { assert.ok(side.reasons.length > 0, `${label}: motivos`); assert.equal('metrics' in side, false, `${label}: sin cifras`); }
    }
  }
  // ── 1. El conjunto de declaraciones: un solo sitio, entre 10 y 20, kinds existentes, sin tocar las compartidas ──────────
  reset();
  const sharedBefore = JSON.stringify(AGENT_TOOL_DEFINITIONS);
  const surfacesBefore = JSON.stringify((['mcp', 'app-assistant', 'proposal-assistant'] as AgentSource[]).map((source) => listAgentTools(source)));
  const declared = listAssistantToolset();
  // 30 desde 2026-12-08: read_chat_file (leer un archivo del chat de cualquier turno) y el get_tariffs propio con filtro; caben
  // en los mismos 32.000 bytes porque la regla de precios dejó de repetirse en dos declaraciones (vive en la conducta).
  // 29 desde 2026-12-06: revocar el enlace y mandar a la papelera (decisión del dueño), con 32.000 bytes en total.
  // Google recomienda unas 10–20. Eran 27: a las 22 anteriores se suman cinco compactas (navegación autorizada, entregables
  // —PDF fusionado y enlace—, publicar el enlace, escanear un documento y guardar el escaneo). El tope sube con ellas y lo
  // que de verdad acota el coste por turno sigue igual: profundidad ≤ 3, ≤ 8.000 bytes por declaración y ≤ 30.000 en total.
  assert.ok(declared.length >= 10 && declared.length <= 30, `entre 10 y 30 declaraciones activas; hay ${declared.length}`);
  assert.deepEqual(declared.map((d) => d.name), [...APP_ASSISTANT_TOOLSET], 'el orden y la lista salen de APP_ASSISTANT_TOOLSET');
  assert.equal(new Set(declared.map((d) => d.name)).size, declared.length, 'nombres únicos');
  for (const d of declared) assert.ok(['read', 'draft', 'guarded'].includes(d.kind), `${d.name}: un kind existente (un kind nuevo vacía la lista en electron/mcp)`);
  for (const name of ['get_proposal_state', 'create_proposal', 'size_system', 'edit_proposal', 'undo_change', 'extract_invoice', 'open_proposal'])
    assert.ok(declared.some((d) => d.name === name), `${name} declarada`);
  assert.equal(JSON.stringify(AGENT_TOOL_DEFINITIONS), sharedBefore, 'construir el conjunto no altera las definiciones compartidas');
  assert.equal(JSON.stringify((['mcp', 'app-assistant', 'proposal-assistant'] as AgentSource[]).map((source) => listAgentTools(source))), surfacesBefore,
    'las superficies compartidas (MCP local, asistentes actuales) no ven las herramientas nuevas');
  for (const own of APP_ASSISTANT_OWN_TOOLS) assert.deepEqual(own.surfaces, ['app-assistant'], `${own.name}: solo el asistente de la app`);
  // attach_file_to_proposal: el asistente de la app tiene su declaración (anexar solo si el usuario lo pide: el anexo sale en
  // el PDF), con los mismos argumentos; la compartida, la de los agentes externos, no cambia.
  {
    const own = declared.find((d) => d.name === 'attach_file_to_proposal')!;
    const shared = AGENT_TOOL_DEFINITIONS.find((d) => d.name === 'attach_file_to_proposal')!;
    assert.ok(APP_ASSISTANT_OWN_TOOLS.includes(own), 'declaración propia del asistente de la app');
    assert.equal(own.kind, 'guarded', 'en el asistente de la app siempre exige confirmación');
    assert.equal(shared.kind, 'draft', 'la compartida (agentes externos) conserva su kind');
    assert.deepEqual(own.inputSchema, shared.inputSchema, 'mismos argumentos');
    assert.match(own.description, /solo si el usuario pide expresamente anexar o incluir el archivo en el PDF/i);
    assert.doesNotMatch(shared.description, /expresamente/, 'la compartida sigue como estaba');
  }
  // La create_proposal compartida (MCP local y remoto) conserva sus obligatorios; la del asistente es otra declaración.
  assert.deepEqual(AGENT_TOOL_DEFINITIONS.find((d) => d.name === 'create_proposal')!.inputSchema.required, ['clientName', 'distributor', 'tariffCode', 'panels', 'inverters']);
  assert.deepEqual(appAssistantToolDefinitions().find((d) => d.name === 'create_proposal')!.inputSchema.required ?? [], []);
  // Profundidad y tamaño del esquema declarado (Gemini rechaza la petición entera ante una sola declaración inválida).
  const depth = (schema: JsonSchema): number => {
    const container = schema.type === 'object' || schema.type === 'array' || !!schema.properties || !!schema.items;
    const children = [...Object.values(schema.properties ?? {}), ...(schema.items ? [schema.items] : [])];
    return (container ? 1 : 0) + Math.max(0, ...children.map(depth));
  };
  for (const d of declared) {
    assert.ok(depth(d.inputSchema) <= 3, `${d.name}: profundidad del esquema ${depth(d.inputSchema)} > 3`);
    assert.ok(JSON.stringify(d).length <= 8_000, `${d.name}: declaración de ${JSON.stringify(d).length} bytes (> 8.000)`);
    assert.equal(d.inputSchema.type, 'object', `${d.name}: el esquema raíz es un objeto`);
  }
  const totalBytes = JSON.stringify(declared).length;
  assert.ok(totalBytes <= 32_000, `declaraciones del asistente: ${totalBytes} bytes (> 32.000)`);
  // `currency` está DECLARADA (el modelo la ve y el esquema la valida): antes solo se aceptaba al validar.
  {
    const edit = declared.find((d) => d.name === 'edit_proposal')!;
    const op = edit.inputSchema.properties!.ops.items!.properties!;
    assert.deepEqual(op.currency.enum, ['DOP', 'USD']);
    assert.match(op.currency.description!, /DOP.*la app los convierte/);
    assert.match(edit.description, /set \{path, valueJson, currency\?\}/);
    assert.match(edit.description, /upsert_item \{[^}]*unitPriceUSD, currency\?/);
    // Las rutas dicen la unidad de los montos: el modelo sabe cuáles van en US$ y cuáles en RD$.
    assert.match(op.path.description!, /energyCostPerKWh \(US\$\/kWh\)/);
    assert.match(op.path.description!, /gridUseChargeDOPPerKWh \(RD\$\/kWh\)/);
    assert.doesNotMatch(op.path.description!, /targetCoveragePct \(/, 'solo los montos llevan unidad');
    // La regla de precios entera vive una sola vez, en la conducta; la declaración conserva solo lo que toca a la operación.
    assert.match(edit.description, /Nunca inventes un equipo ni un precio/);
    assert.doesNotMatch(declared.find((d) => d.name === 'create_proposal')!.description, /Nunca inventes precios/);
  }
  // get_tariffs y read_chat_file son declaraciones propias; la compartida de tarifas (agentes externos) no cambia.
  {
    const own = declared.find((d) => d.name === 'get_tariffs')!;
    assert.ok(APP_ASSISTANT_OWN_TOOLS.includes(own));
    assert.deepEqual(Object.keys(own.inputSchema.properties!), ['distributor', 'tariffCode']);
    assert.deepEqual(AGENT_TOOL_DEFINITIONS.find((d) => d.name === 'get_tariffs')!.inputSchema.properties, {});
    const reader = declared.find((d) => d.name === 'read_chat_file')!;
    assert.equal(reader.kind, 'read', 'leer un archivo no pide confirmación');
    assert.deepEqual(reader.inputSchema.required, ['fileId']);
  }
  // ── 2. «Ponle baterías» en UNA llamada de edit_proposal ─────────────────────────────────────────────────────────────────
  reset();
  s().setActiveProject(base.id, 'simulator');
  const stepsBefore = undoSteps(base.id);
  const storageOps = [{ op: 'set_storage', enabled: true }];
  // Invertida en F3b: con la política por defecto (perfil «edición en vivo») un lote con precios se aplica al momento, con
  // diff y un paso de deshacer, sin tarjeta de confirmación.
  const liveDefault = await run('edit_proposal', { proposalId: base.id, title: 'Ponle baterías', ops: storageOps });
  assertCommonShape(liveDefault, 'edit_proposal en vivo');
  assert.equal(liveDefault.status, 'applied', JSON.stringify(liveDefault.error ?? liveDefault));
  assert.equal(projectOf(base.id).specs.hasBattery, true, 'en vivo: escrito al momento');
  assert.equal(s().pendingAgentActions.length, 0, 'sin tarjeta de confirmación');
  assert.equal(undoSteps(base.id), stepsBefore + 1, 'un solo paso de deshacer');
  s().undo();
  assert.equal(projectOf(base.id).specs.hasBattery, false, 'Ctrl+Z deshace el cambio en vivo');
  // Con el perfil «confirmar» (lo de antes de F3b: precios ⇒ protegida, «confirm»): queda pendiente con el diff ya calculado.
  confirmPrices();
  const pending = await run('edit_proposal', { proposalId: base.id, title: 'Ponle baterías', ops: storageOps });
  assertCommonShape(pending, 'edit_proposal pendiente');
  assert.equal(pending.status, 'pending_confirmation', JSON.stringify(pending.error ?? pending));
  assert.equal(projectOf(base.id).specs.hasBattery, false, 'pendiente: nada escrito');
  assert.ok(pending.changes.some((c) => c.path === 'specs.hasBattery' && c.after === true), 'el diff previo dice que se incluyen las baterías');
  const confirmed = s().confirmAgentAction(pending.actionId!);
  assert.equal(confirmed.success, true, confirmed.error);
  const withBattery = projectOf(base.id);
  assert.equal(withBattery.specs.hasBattery, true, 'baterías incluidas');
  assert.equal(withBattery.specs.batteries?.[0].catalogItemId, battery.id, 'modelo elegido del catálogo');
  assert.equal(withBattery.specs.batteries?.[0].unitPriceUSD, 2100, 'precio resuelto: la oferta del proveedor');
  assert.equal(withBattery.specs.batteries?.[0].priceSource, 'supplier');
  assert.equal(withBattery.specs.batteries?.[0].selectedSupplierInfo?.supplierPriceId, 'sp-b');
  const expectedCount = recommendBatteryCount({ unit: { capacityKWh: battery.capacityKWh!, dodPct: battery.dodPct, efficiencyPct: battery.batteryEfficiencyPct }, monthlyConsumption: base.monthlyConsumption }).count;
  assert.equal(withBattery.specs.batteries?.[0].count, expectedCount, 'cantidad dimensionada con la regla activa');
  assert.equal(undoSteps(base.id), stepsBefore + 1, 'un solo paso de deshacer');
  s().undo();
  assert.equal(projectOf(base.id).specs.hasBattery, false, 'Ctrl+Z deshace la llamada entera');
  assert.equal(projectOf(base.id).specs.batteries?.[0].catalogItemId, undefined);
  // Con «sin confirmación» (bypass ya existente): aplicada en la misma llamada, con la forma común y la propuesta SIN abrir.
  reset();
  allowAll();
  const live = await run('edit_proposal', { proposalId: other.id, ops: [{ op: 'set_storage', enabled: false }] });
  assertCommonShape(live, 'edit_proposal aplicada');
  assert.equal(live.status, 'applied', JSON.stringify(live.error));
  const direct = await run('edit_proposal', { proposalId: base.id, title: 'Ponle baterías', ops: storageOps });
  assert.equal(direct.status, 'applied', JSON.stringify(direct.error));
  assert.equal(s().activeProjectId, '', 'no exige tener la propuesta abierta ni navega');
  assert.equal(projectOf(base.id).specs.batteries?.[0].unitPriceUSD, 2100);
  assert.ok(direct.results.before?.complete && direct.results.after?.complete);
  assert.notEqual(direct.results.before.metrics.contractPriceUSD, direct.results.after.metrics.contractPriceUSD, 'resultados del motor antes y después');
  assert.equal(direct.proposal?.id, base.id, 'el resumen vivo viaja dentro del resultado');
  assert.equal(direct.proposal?.hasBattery, true);
  assert.ok(direct.activityId, 'queda en la actividad, con su deshacer');
  // Idempotencia: el mismo turno y la misma llamada no vuelven a aplicar.
  const again = await executeAssistantToolset({ name: 'edit_proposal', args: { proposalId: base.id, title: 'Ponle baterías', ops: storageOps } }, { ...ctx('turn-idem', '7') });
  const repeated = await executeAssistantToolset({ name: 'edit_proposal', args: { proposalId: base.id, title: 'Ponle baterías', ops: storageOps } }, { ...ctx('turn-idem', '7') });
  assert.equal(repeated.duplicate, true, 'repetido: duplicate');
  assert.equal(s().agentActivity.filter((a) => a.turnId === 'turn-idem').length, again.status === 'applied' ? 1 : 0);
  // ── 3. Errores por ruta, en español y accionables; validación estricta ──────────────────────────────────────────────────
  reset();
  allowAll();
  store.setState({ projects: s().projects.map((p) => (p.id === base.id ? { ...p, rates: { ...p.rates, netMeteringRegime: 'legacy_retention' } } : p)) });
  const badCharge = await run('edit_proposal', { proposalId: base.id, ops: [{ op: 'set', path: 'rates.gridUseChargeDOPPerKWh', valueJson: '1.2' }] });
  assertCommonShape(badCharge, 'edit_proposal con error');
  assert.equal(badCharge.status, 'error');
  assert.ok(badCharge.error?.errors?.some((e) => e.path === 'rates.gridUseChargeDOPPerKWh' && /inclúyelo en el mismo lote/.test(e.message)), JSON.stringify(badCharge.error));
  const outOfRange = await run('edit_proposal', { proposalId: base.id, ops: [{ op: 'set', path: 'rates.targetCoveragePct', valueJson: '9999' }, { op: 'set', path: 'nope.field', valueJson: '1' }] });
  assert.equal(outOfRange.status, 'error');
  assert.ok(outOfRange.error?.errors?.some((e) => e.path === 'rates.targetCoveragePct' && /fuera de rango/.test(e.message)));
  assert.ok(outOfRange.error?.errors?.some((e) => e.path === 'nope.field' && /no existe/.test(e.message)));
  assert.equal(projectOf(base.id).rates.targetCoveragePct, base.rates.targetCoveragePct, 'todo o nada');
  const badJson = await run('edit_proposal', { proposalId: base.id, ops: [{ op: 'set', path: 'rates.targetCoveragePct' }] });
  assert.equal(badJson.status, 'error');
  assert.ok(badJson.error?.errors?.some((e) => e.path === 'ops[0].valueJson'), JSON.stringify(badJson.error));
  // Varias operaciones tipadas en UN lote: equipo del catálogo con su precio, extra, descuento, tarifa y consumo.
  reset();
  allowAll();
  const multi = await run('edit_proposal', { proposalId: base.id, ops: [
    { op: 'select_equipment', equipment: 'panel', catalogItemId: panel.id, count: 20 }, { op: 'upsert_item', description: 'Transporte', quantity: 1, unitPriceUSD: 150 },
    { op: 'upsert_discount', description: 'Cortesía', value: 5, discountType: 'percentage' }, { op: 'set_tariff', distributor: 'EDESUR' },
    { op: 'set_consumption', averageMonthlyKWh: 1500 },
  ] });
  assert.equal(multi.status, 'applied', JSON.stringify(multi.error));
  const multiProject = projectOf(base.id);
  assert.equal(multiProject.specs.panels?.[0].catalogItemId, panel.id);
  assert.equal(multiProject.specs.panels?.[0].count, 20);
  assert.equal(multiProject.specs.panels?.[0].unitPriceUSD, 95, 'precio de la oferta, no inventado');
  assert.ok(multiProject.financials.customItems?.some((item) => item.description === 'Transporte' && item.unitPriceUSD === 150));
  assert.ok(multiProject.financials.customDiscounts?.some((d) => d.description === 'Cortesía' && d.type === 'percentage' && d.value === 5));
  assert.equal(multiProject.rates.distributor, 'EDESUR');
  assert.deepEqual(multiProject.monthlyConsumption, Array(12).fill(1500));
  assert.equal(s().agentActivity.filter((a) => a.targetId === base.id && a.tool === 'edit_proposal').length, 1, 'un solo cambio en la actividad');
  const itemId = multiProject.financials.customItems!.find((item) => item.description === 'Transporte')!.id;
  const removed = await run('edit_proposal', { proposalId: base.id, ops: [{ op: 'remove_item', id: itemId }] });
  assert.equal(removed.status, 'applied', JSON.stringify(removed.error));
  assert.equal(projectOf(base.id).financials.customItems?.some((item) => item.id === itemId), false);
  const noPrice = await run('edit_proposal', { proposalId: base.id, ops: [{ op: 'upsert_item', description: 'Sin precio', quantity: 1 }] });
  assert.equal(noPrice.status, 'error');
  assert.ok(noPrice.error?.errors?.some((e) => e.path === 'ops[0].unitPriceUSD' && /no lo inventes/.test(e.message)), 'un extra nuevo nunca nace con un precio inventado');
  const wrongType = await run('edit_proposal', { proposalId: base.id, ops: [{ op: 'select_equipment', equipment: 'inverter', catalogItemId: panel.id }] });
  assert.equal(wrongType.status, 'error');
  assert.ok(wrongType.error?.errors?.some((e) => e.path === 'ops[0].catalogItemId'));
  store.setState({ projects: s().projects.map((p) => (p.id === base.id ? { ...p, rates: { ...p.rates, netMeteringRegime: 'legacy_retention' } } : p)) });
  // Lo que la organización oculta (régimen de medición neta) se rechaza y se explica.
  store.setState({ localFeatureSettings: { ...DEFAULT_FEATURE_SETTINGS, netMeteringRegimeSelector: false } });
  const hidden = await run('edit_proposal', { proposalId: base.id, ops: [{ op: 'set_net_metering', regime: 'sie007_2026' }] });
  assert.equal(hidden.status, 'error');
  assert.ok(hidden.error?.errors?.some((e) => e.path === 'rates.netMeteringRegime' && /organización/.test(e.message)), JSON.stringify(hidden.error));
  assert.equal(projectOf(base.id).rates.netMeteringRegime, 'legacy_retention');
  // ── 4. create_proposal sin argumentos: la fábrica única, sin navegar; con el resultado que pide abrir el simulador ─────
  reset();
  allowAll();
  const created = await run('create_proposal', {});
  assertCommonShape(created, 'create_proposal');
  assert.equal(created.status, 'applied', JSON.stringify(created.error));
  const born = projectOf(created.proposalId!);
  assert.deepEqual(born.monthlyConsumption, Array(12).fill(1000), 'consumo estimado de fábrica');
  assert.equal(born.consumptionEstimate?.kind, 'factory_default');
  assert.equal(born.specs.saleMarginMultiplier, 1.4, 'margen objetivo de Ajustes (40 % de fábrica)');
  assert.equal(born.specs.installationUnitPriceUSD, 170);
  assert.equal(born.specs.pricingMode, 'cost_matrix');
  assert.equal(born.specs.panels?.[0].catalogItemId, panel.id, 'equipos del catálogo con precio');
  assert.equal(s().activeProjectId, '', 'no navega: abrirla es de open_proposal (F4)');
  assert.equal((created.data as { openSimulator?: boolean }).openSimulator, true, 'el resultado indica que hay que abrir el simulador');
  assert.ok(created.warnings.some((w) => /Consumo estimado/.test(w)));
  // El mismo turno y la misma llamada no crean dos propuestas.
  const createCtx = ctx('turn-create', '1');
  const first = await run('create_proposal', { clientName: 'Idempotente' }, createCtx);
  const second = await run('create_proposal', { clientName: 'Idempotente' }, createCtx);
  assert.equal(second.proposalId, first.proposalId);
  assert.equal(s().projects.filter((p) => p.client.name === 'Idempotente').length, 1);
  // Con una extracción de factura por referencia.
  setAssistantToolPorts({ extractInvoice: async () => ({ clientName: 'Factura QA', distributor: 'EDESUR', tariffCode: 'BTS1', monthlyConsumptionKWh: [500, 520, 540, 560, 580, 600, 620, 640, 660, 680, 700, 720] }) });
  const extraction = await run('extract_invoice', { fileId: 'file-1' });
  assertCommonShape(extraction, 'extract_invoice');
  assert.equal(extraction.status, 'ok', JSON.stringify(extraction.error));
  const extractionId = (extraction.data as { extractionId: string }).extractionId;
  const fromInvoice = await run('create_proposal', { extractionId });
  assert.equal(fromInvoice.status, 'applied', JSON.stringify(fromInvoice.error));
  assert.equal(projectOf(fromInvoice.proposalId!).client.name, 'Factura QA');
  assert.equal(projectOf(fromInvoice.proposalId!).rates.distributor, 'EDESUR');
  assert.equal(projectOf(fromInvoice.proposalId!).monthlyConsumption[11], 720);
  resetAssistantToolPorts();
  const noPort = await run('extract_invoice', { fileId: 'file-1' });
  assert.equal(noPort.status, 'error');
  assert.equal(noPort.error?.code, 'not_available');
  const noNavigation = await run('open_proposal', { proposalId: base.id });
  assert.equal(noNavigation.status, 'error', 'la navegación es un puerto que conecta F4');
  assert.equal(noNavigation.error?.code, 'not_available');
  assert.equal(s().activeProjectId, '');
  // La create_proposal compartida (agentes externos, MCP local) sigue exigiendo sus campos: no cambia.
  const external = await executeAgentTool({ name: 'create_proposal', args: {} }, { source: 'mcp', owner: assistantOwner() });
  assert.equal(external.status, 'error');
  // ── 5. size_system calcula sin escribir; su resultado se aplica con edit_proposal ────────────────────────────────────────
  reset();
  allowAll();
  const frozen = JSON.stringify(s().projects);
  const sized = await run('size_system', { proposalId: base.id, includeBatteries: true });
  assertCommonShape(sized, 'size_system');
  assert.equal(sized.status, 'ok', JSON.stringify(sized.error));
  assert.equal(JSON.stringify(s().projects), frozen, 'size_system no escribe');
  const sizing = sized.data as { panels: { count: number }; inverters: { count: number }; batteries: { count: number }; ops: unknown[] };
  assert.ok(sizing.panels.count > 0 && sizing.inverters.count > 0 && sizing.batteries.count > 0);
  assert.ok(sized.changes.length > 0 && sized.results.after, 'vista previa: diff y resultados tras aplicar, sin escribir');
  const appliedSizing = await run('edit_proposal', { proposalId: base.id, ops: sizing.ops });
  assert.equal(appliedSizing.status, 'applied', JSON.stringify(appliedSizing.error));
  assert.equal(projectOf(base.id).specs.panels?.[0].count, sizing.panels.count);
  assert.equal(projectOf(base.id).specs.hasBattery, true);
  // ── 6. undo_change revierte un turno entero (abierta: diario de deshacer; cerrada: actividad) ───────────────────────────
  reset();
  allowAll();
  s().setActiveProject(base.id, 'simulator');
  const coverageBefore = projectOf(base.id).rates.targetCoveragePct;
  const marginBefore = projectOf(base.id).specs.saleMarginMultiplier;
  await run('edit_proposal', { proposalId: base.id, ops: [{ op: 'set', path: 'rates.targetCoveragePct', valueJson: '80' }] }, ctx('turn-undo', '1'));
  await run('edit_proposal', { proposalId: base.id, ops: [{ op: 'set_margin_pct', pct: 35 }] }, ctx('turn-undo', '2'));
  assert.equal(projectOf(base.id).rates.targetCoveragePct, 80);
  assert.notEqual(projectOf(base.id).specs.saleMarginMultiplier, marginBefore);
  const undone = await run('undo_change', { proposalId: base.id, turnId: 'turn-undo' }, ctx('turn-after', '1'));
  assertCommonShape(undone, 'undo_change');
  assert.equal(undone.status, 'applied', JSON.stringify(undone.error));
  assert.equal(projectOf(base.id).rates.targetCoveragePct, coverageBefore, 'turno revertido: cobertura');
  assert.equal(projectOf(base.id).specs.saleMarginMultiplier, marginBefore, 'turno revertido: margen');
  assert.equal(s().undoHistory.journals[base.id]?.redo.length, 2, 'por el diario de deshacer: los dos pasos pasan a rehacer');
  assert.ok(s().agentActivity.filter((a) => a.turnId === 'turn-undo').every((a) => a.status === 'undone'));
  // Una propuesta que no está abierta: por la actividad.
  await run('edit_proposal', { proposalId: other.id, ops: [{ op: 'set', path: 'rates.targetCoveragePct', valueJson: '70' }] }, ctx('turn-closed', '1'));
  assert.equal(projectOf(other.id).rates.targetCoveragePct, 70);
  const undoneClosed = await run('undo_change', { proposalId: other.id, turnId: 'turn-closed' });
  assert.equal(undoneClosed.status, 'applied', JSON.stringify(undoneClosed.error));
  assert.equal(projectOf(other.id).rates.targetCoveragePct, other.rates.targetCoveragePct);
  const nothing = await run('undo_change', { proposalId: other.id, turnId: 'turn-missing' });
  assert.equal(nothing.status, 'error');
  // ── 7. Una propuesta incompleta nunca devuelve cifras (las nuevas y get_project) ────────────────────────────────────────
  reset({ catalog: structuredClone(DEFAULT_EQUIPMENT_CATALOG) });
  allowAll();
  const unpriced = await run('create_proposal', { clientName: 'Sin precios' });
  assert.equal(unpriced.status, 'applied', JSON.stringify(unpriced.error));
  const state = await run('get_proposal_state', { proposalId: unpriced.proposalId! });
  assertCommonShape(state, 'get_proposal_state');
  assert.equal(state.status, 'ok');
  assert.equal(state.results.after?.complete, false, 'incompleta');
  assert.ok(!state.results.after?.complete && state.results.after.reasons.some((r) => r.code === 'missing_equipment_price'));
  assert.equal(state.proposal?.completeness.incomplete, true);
  assert.equal(/contractPriceUSD|paybackYears|year1SavingsUSD/.test(JSON.stringify(state)), false, 'ninguna cifra del motor en el resultado');
  // Las rutas editables viajan solo si se piden (ya van resumidas en la descripción de edit_proposal): el contexto vivo es corto.
  assert.equal((state.data as { editablePaths?: unknown } | undefined)?.editablePaths, undefined, 'sin includeEditablePaths no se vuelcan las rutas');
  assert.ok(JSON.stringify(state).length < 6_000, `get_proposal_state ocupa ${JSON.stringify(state).length} bytes`);
  const withPaths = await run('get_proposal_state', { proposalId: unpriced.proposalId!, includeEditablePaths: true });
  const editable = (withPaths.data as { editablePaths: { path: string }[] }).editablePaths;
  const ratesOnly = await run('get_proposal_state', { proposalId: unpriced.proposalId!, includeEditablePaths: true, section: 'rates' });
  assert.ok((ratesOnly.data as { editablePaths: { path: string }[] }).editablePaths.every((p) => p.path.startsWith('rates.')), 'filtro por sección');
  assert.ok(editable.some((p) => p.path === 'rates.targetCoveragePct') && !editable.some((p) => p.path === 'specs.panels[].priceSource'), 'rutas editables desde el registro de campos');
  const legacyGet = await executeAgentTool({ name: 'get_project', args: { id: unpriced.proposalId! } }, { source: 'app-assistant', owner: assistantOwner() });
  assert.equal(legacyGet.status, 'ok');
  const legacyData = (legacyGet as { data: { summary: unknown; energy: unknown; incomplete?: { reasons: unknown[] } } }).data;
  assert.equal(legacyData.summary, null, 'get_project: sin métricas para una incompleta');
  assert.equal(legacyData.energy, null);
  assert.ok(legacyData.incomplete?.reasons.length, 'get_project: con los motivos');
  // Una completa sigue devolviendo su resumen.
  const completeGet = await executeAgentTool({ name: 'get_project', args: { id: base.id } }, { source: 'app-assistant', owner: assistantOwner() });
  assert.ok((completeGet as { data: { summary: { contractPriceUSD: number } } }).data.summary.contractPriceUSD > 0);
  // ── 8. Cada herramienta del conjunto devuelve la forma común (también las compartidas que reutiliza) ────────────────────
  reset();
  allowAll();
  // Un PDF adjuntado en el chat, para anexarlo a la propuesta.
  const samplePdfDoc = await PDFDocument.create();
  samplePdfDoc.addPage([100, 100]);
  const samplePdf = registerChatFile('factura.pdf', (await samplePdfDoc.save()).buffer as ArrayBuffer);
  const sample: Record<string, Record<string, unknown>> = {
    get_proposal_state: { proposalId: base.id }, size_system: { proposalId: base.id }, undo_change: { proposalId: base.id },
    edit_proposal: { proposalId: base.id, ops: [{ op: 'set', path: 'rates.targetCoveragePct', valueJson: '95' }] }, create_proposal: {},
    extract_invoice: { fileId: 'x' }, open_proposal: { proposalId: base.id },
    // El equipo pedido no está en el catálogo: propone uno que sí está y espera la confirmación (nunca se aplica sola).
    suggest_equipment_alternative: { proposalId: base.id, requested: 'Inversor Inexistente 9,7 kW', equipment: 'inverter', catalogItemId: s().equipmentCatalog.find((e) => e.type === 'inverter')!.id },
    duplicate_proposal: { id: base.id }, search_projects: { query: '' }, search_equipment: { query: '' }, get_tariffs: {}, read_chat_file: { fileId: samplePdf.id }, list_supplier_offers: {}, list_document_texts: { proposalId: base.id },
    set_document_texts: { proposalId: base.id, texts: [{ key: 'quote.validityDays', text: '20' }] }, set_document_layout: { proposalId: base.id, showHeadersFooters: true },
    attach_file_to_proposal: { proposalId: base.id, fileId: samplePdf.id, title: 'Factura' },
    list_proposal_attachments: { proposalId: base.id }, search_clients: { query: '' }, link_proposal_to_client: { proposalId: base.id, clientId: null },
    set_proposal_status: { id: base.id, status: 'Final' }, set_commercial_status: { id: base.id, status: 'approved' },
    navigate_app_view: { view: 'dashboard' }, get_proposal_deliverables: { proposalId: base.id, include: ['link'] },
    revoke_proposal_link: { proposalId: base.id }, move_proposal_to_trash: { id: base.id },
    publish_proposal_link: { proposalId: base.id }, scan_document: { fileId: samplePdf.id, kind: 'price_list' },
    apply_scan_draft: { scanId: 'scan-inexistente', rows: [{ rowId: 'r1', action: 'create' }] },
  };
  // Sin puerto conectado (F4), estas responden «no disponible»; el resto debe funcionar de verdad, no solo tener la forma.
  const expectedError: Record<string, string> = { extract_invoice: 'not_available', open_proposal: 'not_available', navigate_app_view: 'not_available', scan_document: 'not_available', read_chat_file: 'not_available' };
  // Estas se rechazan aquí con su motivo (sin sesión no se publica ni se revoca; el escaneo no existe): la forma común también vale para el error.
  const rejected = new Set(['publish_proposal_link', 'revoke_proposal_link', 'apply_scan_draft']);
  for (const name of APP_ASSISTANT_TOOLSET) {
    assert.ok(sample[name], `falta un ejemplo para ${name}`);
    const result = await run(name, sample[name]);
    assertCommonShape(result, name);
    if (expectedError[name]) assert.equal(result.error?.code, expectedError[name], `${name}: ${JSON.stringify(result.error)}`);
    else if (rejected.has(name)) { assert.equal(result.status, 'error', name); assert.ok(result.error?.message, name); }
    else if (name === 'undo_change') assert.ok(result.status !== 'error' || result.error?.code === 'not_found', `${name}: ${JSON.stringify(result.error)}`);
    else assert.notEqual(result.status, 'error', `${name}: ${JSON.stringify(result.error)}`);
  }
  // get_tariffs: sin filtro, el índice (qué hay); con filtro, solo esas filas con el cargo por uso de la red de su distribuidora.
  {
    const fullBytes = JSON.stringify(buildAITariffContext(s().tariffMatrix)).length;
    const index = await run('get_tariffs', {});
    const indexData = index.data as { distributors: { distributor: string; tariffCodes: string[] }[]; next: string; schedules?: unknown };
    assert.equal(indexData.schedules, undefined, 'sin filtro no viaja el pliego entero');
    assert.deepEqual(indexData.distributors.map((d) => d.distributor), ['EDEESTE', 'EDESUR', 'EDENORTE', 'CEPM']);
    assert.ok(indexData.distributors.every((d) => d.tariffCodes.length > 0));
    assert.match(indexData.next, /distributor.*tariffCode/);
    assert.ok(JSON.stringify(index.data).length < 1_200 && fullBytes > 10_000, `índice de ${JSON.stringify(index.data).length} bytes frente a ${fullBytes} del pliego`);
    type Filtered = { schedules: { distributor: string; tariffs: { code: string }[] }[]; gridUseCharges: { distributor: string }[]; warnings: string[] };
    const one = (await run('get_tariffs', { distributor: 'EDESUR', tariffCode: 'bts-1' })).data as Filtered;
    assert.deepEqual(one.schedules.map((x) => [x.distributor, x.tariffs.map((t) => t.code)]), [['EDESUR', ['BTS1']]], 'BTS-1, «bts 1» y BTS1 son la misma fila');
    assert.deepEqual(one.gridUseCharges.map((g) => g.distributor), ['EDESUR']);
    assert.ok(one.warnings.length >= 2 && one.warnings.every((w) => !/\b(EDENORTE|EDEESTE|CEPM)\//.test(w)), 'los avisos generales y los suyos, no los de otras tarifas');
    assert.ok(JSON.stringify(one).length < 2_500, `una tarifa: ${JSON.stringify(one).length} bytes`);
    const byDistributor = (await run('get_tariffs', { distributor: 'EDENORTE' })).data as Filtered;
    assert.deepEqual(byDistributor.schedules.map((x) => x.distributor), ['EDENORTE']);
    assert.deepEqual(byDistributor.schedules[0].tariffs.map((t) => t.code), indexData.distributors.find((d) => d.distributor === 'EDENORTE')!.tariffCodes);
    const byCode = (await run('get_tariffs', { tariffCode: 'BTS2' })).data as Filtered;
    assert.ok(byCode.schedules.length >= 3 && byCode.schedules.every((x) => x.tariffs.length === 1), 'un código sin distribuidora: esa tarifa en cada una');
    const missing = await run('get_tariffs', { distributor: 'EDESUR', tariffCode: 'XYZ9' });
    assert.equal(missing.status, 'error');
    assert.match(missing.error!.message, /«XYZ9» no existe para EDESUR\. Códigos: EDESUR: .*BTS1/);
    assert.equal((await run('get_tariffs', { distributor: 'EDEMAR' })).error?.code, 'invalid_arguments');
  }
  const unknown = await run('propose_project_update', { id: base.id, edits: [] });
  assert.equal(unknown.status, 'error');
  assert.equal(unknown.error?.code, 'unknown_tool', 'fuera del conjunto declarado');
  // ── 9. Hallazgos de la revisión de F3a ──────────────────────────────────────────────────────────────────────────────────
  const patchProject = (id: string, patch: (p: ProjectSimulation) => ProjectSimulation) => store.setState({ projects: s().projects.map((p) => (p.id === id ? patch(p) : p)) });
  const errorAt = (result: AssistantToolResponse, path: string, pattern: RegExp) =>
    assert.ok(result.status === 'error' && result.error?.errors?.some((e) => e.path === path && pattern.test(e.message)), `${path}: ${JSON.stringify(result.error ?? result.status)}`);
  // 9a. Una confirmación tardía no aplica un cambio distinto del que el usuario vio: si la oferta o el consumo cambiaron, se rechaza.
  // (La cola sigue existiendo para el perfil «confirmar» y para los agentes externos: F3b.)
  reset();
  confirmPrices();
  const staleCtx = ctx('turn-stale', 'stale-1');
  const stalePending = await run('edit_proposal', { proposalId: base.id, title: 'Ponle baterías', ops: storageOps }, staleCtx);
  assert.equal(stalePending.status, 'pending_confirmation');
  store.setState({ equipmentCatalog: s().equipmentCatalog.map((e) => (e.id === battery.id ? { ...e, supplierPrices: [{ ...e.supplierPrices![0], priceUSD: 3900 }] } : e)) });
  const userEdit = s().commitProjectEdits(base.id, [{ path: 'monthlyConsumption', value: Array(12).fill(3000) }], { source: 'user' });
  assert.equal(userEdit.ok, true);
  const staleConfirm = s().confirmAgentAction(stalePending.actionId!);
  assert.equal(staleConfirm.success, false, 'los datos cambiaron: no se aplica');
  assert.match(staleConfirm.error ?? '', /cambiaron desde la propuesta del cambio/);
  assert.equal(projectOf(base.id).specs.hasBattery, false, 'nada aplicado');
  // El reintento dice el fallo real, con un solo punto final.
  const staleRetry = await run('edit_proposal', { proposalId: base.id, title: 'Ponle baterías', ops: storageOps }, staleCtx);
  assert.equal(staleRetry.error?.code, 'action_failed');
  assert.doesNotMatch(staleRetry.error?.message ?? '', /\.\.$/, staleRetry.error?.message);
  assert.match(staleRetry.error?.message ?? '', /\.$/);
  // Un cambio ajeno al lote (el nombre del cliente) no invalida la confirmación.
  reset();
  confirmPrices();
  const freshPending = await run('edit_proposal', { proposalId: base.id, title: 'Ponle baterías', ops: storageOps });
  s().commitProjectEdits(base.id, [{ path: 'client.name', value: 'Otro nombre' }], { source: 'user' });
  assert.equal(s().confirmAgentAction(freshPending.actionId!).success, true, 'un cambio ajeno no bloquea');
  assert.equal(projectOf(base.id).specs.batteries?.[0].unitPriceUSD, 2100);
  // 9b. Repetir una llamada ya rechazada devuelve el estado real de la acción, no otro «pendiente».
  reset();
  confirmPrices();
  const rejectCtx = ctx('turn-reject', '1');
  const toReject = await run('edit_proposal', { proposalId: base.id, ops: storageOps }, rejectCtx);
  assert.equal(toReject.status, 'pending_confirmation');
  s().rejectAgentAction(toReject.actionId!);
  const retried = await run('edit_proposal', { proposalId: base.id, ops: storageOps }, rejectCtx);
  assert.equal(retried.duplicate, true);
  assert.equal(retried.status, 'error', 'rechazada: no vuelve como pendiente');
  assert.equal(retried.error?.code, 'action_rejected');
  // 9c. «Ponle baterías» escribe una vez y sincroniza una vez.
  reset();
  allowAll();
  let autoSyncs = 0;
  const realAutoSync = s().triggerAutoSync;
  store.setState({ triggerAutoSync: () => { autoSyncs += 1; } });
  const oneSync = await run('edit_proposal', { proposalId: base.id, ops: storageOps });
  assert.equal(oneSync.status, 'applied', JSON.stringify(oneSync.error));
  assert.equal(autoSyncs, 1, 'un solo autosync');
  store.setState({ triggerAutoSync: realAutoSync });
  // 9d. Deshacer un cambio protegido (precios) o la creación de una propuesta pide confirmación con el perfil «confirmar».
  // Invertida en F3b solo para los precios: con la política por defecto (edición en vivo) el margen y su deshacer van en vivo;
  // mandar a la papelera lo creado sigue confirmándose en ambos perfiles (lo prueba también testAssistantLiveEditProfile).
  reset();
  const marginLive = await run('edit_proposal', { proposalId: base.id, ops: [{ op: 'set_margin_pct', pct: 10 }] });
  assert.equal(marginLive.status, 'applied', 'invertida en F3b: el margen se aplica en vivo');
  assert.equal((await run('undo_change', { proposalId: base.id })).status, 'applied', 'invertida en F3b: y su deshacer también');
  reset();
  confirmPrices();
  const marginPending = await run('edit_proposal', { proposalId: base.id, ops: [{ op: 'set_margin_pct', pct: 10 }] });
  assert.equal(marginPending.status, 'pending_confirmation');
  assert.equal(s().confirmAgentAction(marginPending.actionId!).success, true);
  const marginApplied = projectOf(base.id).specs.saleMarginMultiplier;
  const undoGuarded = await run('undo_change', { proposalId: base.id });
  assert.equal(undoGuarded.status, 'pending_confirmation', 'deshacer un precio confirmado también se confirma');
  assert.equal(projectOf(base.id).specs.saleMarginMultiplier, marginApplied, 'pendiente: nada revertido');
  const createdDraft = await run('create_proposal', { clientName: 'Para deshacer' });
  assert.equal(createdDraft.status, 'applied', JSON.stringify(createdDraft.error));
  const undoCreate = await run('undo_change', { proposalId: createdDraft.proposalId! });
  assert.equal(undoCreate.status, 'pending_confirmation', 'mandar a la papelera lo creado se confirma (como move_proposal_to_trash)');
  assert.equal(projectOf(createdDraft.proposalId!).isDeleted ?? false, false);
  // Un cambio que no toca precios se sigue deshaciendo sin confirmación.
  const coverage = await run('edit_proposal', { proposalId: other.id, ops: [{ op: 'set', path: 'rates.targetCoveragePct', valueJson: '85' }] });
  assert.equal(coverage.status, 'applied');
  assert.equal((await run('undo_change', { proposalId: other.id })).status, 'applied');
  // La descripción dice la verdad: se detiene si la propuesta cambió después, no solo «lo mismo».
  const undoDefinition = APP_ASSISTANT_OWN_TOOLS.find((d) => d.name === 'undo_change')!;
  assert.equal(/cambió lo mismo/.test(undoDefinition.description), false);
  assert.match(undoDefinition.description, /si la propuesta cambió después/);
  // 9e. Precio automático: el asistente no pasa a precio directo; un lote de precios deja la matriz de costos; los extras ocultos siguen ocultos.
  reset();
  allowAll();
  const toDirect = await run('edit_proposal', { proposalId: base.id, ops: [{ op: 'set', path: 'specs.pricingMode', valueJson: '"direct_watt"' }, { op: 'set', path: 'specs.pricePerWattUSD', valueJson: '1.1' }] });
  errorAt(toDirect, 'ops[0].path', /Simple/);
  assert.equal(projectOf(base.id).specs.pricingMode ?? 'cost_matrix', 'cost_matrix');
  patchProject(base.id, (p) => ({ ...p, specs: { ...p.specs, pricingMode: 'direct_watt', isDetailed: false } }));
  const backToMatrix = await run('edit_proposal', { proposalId: base.id, ops: [{ op: 'select_equipment', equipment: 'panel', catalogItemId: panel.id }] });
  assert.equal(backToMatrix.status, 'applied', JSON.stringify(backToMatrix.error));
  assert.equal(projectOf(base.id).specs.pricingMode, 'cost_matrix', 'AUTOMATED_PRICING en los lotes de precios');
  assert.ok(backToMatrix.changes.some((c) => c.path === 'specs.pricingMode'), 'y el cambio de modo se ve en el diff');
  patchProject(base.id, (p) => ({ ...p, financials: { ...p.financials, customItems: [{ id: 'h1', description: 'Oculto', quantity: 1, unitPriceUSD: 50, exonerateITBIS: true, hideInQuotation: true }] } }));
  const fullList = await run('edit_proposal', { proposalId: base.id, ops: [{ op: 'set', path: 'financials.customItems', valueJson: JSON.stringify([{ id: 'h1', description: 'Oculto', quantity: 1, unitPriceUSD: 60, exonerateITBIS: true }]) }] });
  assert.equal(fullList.status, 'applied', JSON.stringify(fullList.error));
  assert.equal(projectOf(base.id).financials.customItems?.[0].unitPriceUSD, 60);
  assert.equal(projectOf(base.id).financials.customItems?.[0].hideInQuotation, true, 'preserveHiddenInQuotation');
  const noDirectOp = await run('edit_proposal', { proposalId: base.id, ops: [{ op: 'suggest_direct_price' }] });
  assert.equal(noDirectOp.status, 'error', 'el precio directo no es una operación del asistente');
  // 9f. Lotes contradictorios de baterías: error por ruta, nunca lo contrario de la última instrucción.
  reset();
  allowAll();
  const onOff = await run('edit_proposal', { proposalId: base.id, ops: [{ op: 'set_storage', enabled: true }, { op: 'set_storage', enabled: false }] });
  errorAt(onOff, 'ops[1]', /contradice ops\[0\]/);
  const selectThenOff = await run('edit_proposal', { proposalId: base.id, ops: [{ op: 'select_equipment', equipment: 'battery', catalogItemId: battery.id }, { op: 'set_storage', enabled: false }] });
  errorAt(selectThenOff, 'ops[1]', /contradice ops\[0\]/);
  const offThenAdd = await run('edit_proposal', { proposalId: base.id, ops: [{ op: 'set_storage', enabled: false }, { op: 'add_equipment', equipment: 'battery', catalogItemId: battery.id }] });
  errorAt(offThenAdd, 'ops[1]', /contradice ops\[0\]/);
  assert.equal(projectOf(base.id).specs.hasBattery, false);
  // 9g. El código tarifario se valida contra la matriz de tarifas, con los válidos en el mensaje.
  reset();
  allowAll();
  const badTariff = await run('edit_proposal', { proposalId: base.id, ops: [{ op: 'set_tariff', tariffCode: 'ZZZ' }] });
  errorAt(badTariff, 'ops[0].tariffCode', /BTS1/);
  const badTariffPath = await run('edit_proposal', { proposalId: base.id, ops: [{ op: 'set', path: 'rates.tariffCode', valueJson: '"ZZZ"' }] });
  errorAt(badTariffPath, 'ops[0].valueJson', /no existe/);
  assert.equal(projectOf(base.id).rates.tariffCode, base.rates.tariffCode);
  const okTariff = await run('edit_proposal', { proposalId: base.id, ops: [{ op: 'set_tariff', distributor: 'EDESUR', tariffCode: 'bts 2' }] });
  assert.equal(okTariff.status, 'applied', JSON.stringify(okTariff.error));
  const badCreateTariff = await run('create_proposal', { distributor: 'EDESUR', tariffCode: 'ZZZ' });
  errorAt(badCreateTariff, 'tariffCode', /BTS1/);
  // 9h. Lo que las reglas no hacen no se presenta como «ya estaba así»; select_equipment no crea grupos.
  const onlyInverter = await run('edit_proposal', { proposalId: base.id, ops: [{ op: 'remove_equipment', equipment: 'inverter', index: 0 }] });
  errorAt(onlyInverter, 'ops[0].index', /único inversor/);
  const newGroup = await run('edit_proposal', { proposalId: base.id, ops: [{ op: 'select_equipment', equipment: 'panel', index: 1, catalogItemId: panel.id }] });
  errorAt(newGroup, 'ops[0].index', /add_equipment/);
  assert.equal(projectOf(base.id).specs.panels?.length, 1);
  // 9i. «Ponle baterías» con un consumo nuevo en el mismo lote dimensiona con ese consumo, en cualquier orden.
  for (const order of ['storage-first', 'consumption-first']) {
    reset();
    allowAll();
    const ops = [{ op: 'set_storage', enabled: true }, { op: 'set_consumption', averageMonthlyKWh: 3000 }];
    const sizedBatch = await run('edit_proposal', { proposalId: base.id, ops: order === 'storage-first' ? ops : [...ops].reverse() });
    assert.equal(sizedBatch.status, 'applied', JSON.stringify(sizedBatch.error));
    const want = recommendBatteryCount({ unit: { capacityKWh: battery.capacityKWh!, dodPct: battery.dodPct, efficiencyPct: battery.batteryEfficiencyPct }, monthlyConsumption: Array(12).fill(3000) }).count;
    assert.equal(projectOf(base.id).specs.batteries?.[0].count, want, `${order}: banco dimensionado con el consumo del lote`);
  }
  // 9j. La provincia: coincidencia exacta (o un nombre conocido entre paréntesis) o un prefijo único; si no, error con candidatas.
  reset();
  allowAll();
  errorAt(await run('create_proposal', { province: 'a' }), 'province', /provincia/);
  errorAt(await run('create_proposal', { province: 'San' }), 'province', /San Cristóbal/);
  const dn = await run('create_proposal', { province: 'Distrito Nacional' });
  assert.equal(projectOf(dn.proposalId!).client.province, 'Santo Domingo / Distrito Nacional');
  const bonao = await run('create_proposal', { province: 'bonao' });
  assert.equal(projectOf(bonao.proposalId!).client.province, 'Monseñor Nouel (Bonao)');
  const santiago = await run('create_proposal', { province: 'Santiago' });
  assert.equal(projectOf(santiago.proposalId!).client.province, 'Santiago', 'exacta antes que prefijo');
  // Municipios frecuentes (los alias de rdProvinces.ts), por coincidencia exacta normalizada; nunca por subcadena.
  for (const [municipality, expected] of [
    ['Santo Domingo Este', 'Santo Domingo / Distrito Nacional'], ['Boca Chica', 'Santo Domingo / Distrito Nacional'], ['Bávaro', 'La Altagracia (Punta Cana / Higüey)'],
    ['JARABACOA', 'La Vega'],
  ] as const) {
    const created = await run('create_proposal', { province: municipality });
    assert.equal(created.status, 'applied', `${municipality}: ${JSON.stringify(created.error)}`);
    assert.equal(projectOf(created.proposalId!).client.province, expected, municipality);
  }
  errorAt(await run('create_proposal', { province: 'Boca' }), 'province', /provincia/);
  errorAt(await run('create_proposal', { province: 'Jarabacoa Arriba' }), 'province', /provincia/);
  // 9k. Baterías en el catálogo pero sin oferta ni genérico: lo dice tal cual y elige un modelo del catálogo sin precio.
  reset({ catalog: structuredClone(DEFAULT_EQUIPMENT_CATALOG) });
  allowAll();
  const unpricedStorage = await run('edit_proposal', { proposalId: base.id, ops: storageOps });
  assert.equal(unpricedStorage.status, 'applied', JSON.stringify(unpricedStorage.error));
  assert.equal(unpricedStorage.warnings.some((w) => /Sin baterías en el catálogo/.test(w)), false, JSON.stringify(unpricedStorage.warnings));
  assert.ok(unpricedStorage.warnings.some((w) => /no tiene oferta de proveedor ni precio genérico/.test(w)), JSON.stringify(unpricedStorage.warnings));
  const chosenUnpriced = projectOf(base.id).specs.batteries?.[0];
  assert.ok(chosenUnpriced?.catalogItemId && DEFAULT_EQUIPMENT_CATALOG.some((e) => e.id === chosenUnpriced.catalogItemId && e.type === 'battery'), 'modelo del catálogo');
  assert.equal(unpricedStorage.results.after?.complete, false, 'sin precio: incompleta');
});

await section('AssistantToolFrictions', async () => {
  let seq = 0;
  function seed(): ProjectSimulation {
    const p = structuredClone(BENCHMARK_PROJECT);
    p.id = 'friction';
    p.syncStatus = 'local_only';
    p.customization = { ...p.customization, attachedPdfs: [] };
    resetEvalStore({ catalog: offerCatalog(), projects: [p], view: 'simulator' });
    store.setState({ activeProjectId: p.id });
    return p;
  }
  const current = () => store.getState().projects.find((p) => p.id === 'friction')!;
  const run = (name: string, args: Record<string, unknown>) =>
    executeAssistantToolset({ name, args }, { source: 'app-assistant', owner: assistantOwner(), turnId: 'friction', callId: `f-${++seq}` });
  const edit = (ops: Record<string, unknown>[]) => run('edit_proposal', { proposalId: 'friction', title: 'Hoja', ops });
  type Response = Awaited<ReturnType<typeof run>>;
  const warningsOf = (r: Response) => JSON.stringify(r);
  const why = (r: Response) => `${r.status}: ${r.error?.message ?? ''} ${JSON.stringify(r.error ?? '')}`;
  // Base: una batería del catálogo con su oferta (la que la hoja cambia por una fuera del catálogo).
  const withCatalogBattery = async () => {
    seed();
    const battery = offerCatalog().find((e) => e.type === 'battery')!;
    const r = await edit([{ op: 'set_storage', enabled: true, catalogItemId: battery.id, count: 2 }]);
    assert.equal(r.status, 'applied', why(r));
    assert.equal(current().specs.batteries?.[0].catalogItemId, battery.id);
    return battery;
  };
  // ── 1a. Soltar el catálogo con null: el grupo queda como modelo escrito a mano ───────────────────────────────────────────────
  await withCatalogBattery();
  let r = await edit([
    { op: 'set', path: 'specs.batteries[0].catalogItemId', valueJson: 'null' }, { op: 'set', path: 'specs.batteries[0].brandModel', valueJson: '"Batería WeCo 12.0 kWh"' },
    { op: 'set', path: 'specs.batteries[0].capacityKWh', valueJson: '12' }, { op: 'set', path: 'specs.batteries[0].unitPriceUSD', valueJson: '2600' },
  ]);
  assert.equal(r.status, 'applied', `null en catalogItemId suelta el catálogo (${why(r)})`);
  let battery = current().specs.batteries![0];
  assert.equal(battery.catalogItemId, undefined, 'sin equipo del catálogo');
  assert.equal(battery.manualModel, true, 'marcado como modelo escrito a mano (el resolvedor no lo vuelve a enlazar)');
  assert.deepEqual([battery.brandModel, battery.capacityKWh, battery.unitPriceUSD, battery.priceSource], ['Batería WeCo 12.0 kWh', 12, 2600, 'manual']);
  assert.equal(battery.selectedSupplierInfo, undefined, 'sin la oferta del modelo anterior');
  // Solo null sobre un grupo con precio de proveedor: ese precio quedaría sin procedencia, así que se confirma (como renombrarlo).
  await withCatalogBattery();
  r = await edit([{ op: 'set', path: 'specs.batteries[0].catalogItemId', valueJson: 'null' }]);
  assert.equal(r.status, 'pending_confirmation', `solo null sobre un grupo con precio (${why(r)})`);
  // Y renombrar sin escribir el costo de la fila, también (la regla de siempre).
  await withCatalogBattery();
  r = await edit([{ op: 'set', path: 'specs.batteries[0].brandModel', valueJson: '"Batería WeCo 12.0 kWh"' }]);
  assert.equal(r.status, 'pending_confirmation', `renombrar sin precio nuevo (${why(r)})`);
  // Lo mismo cuando el lote también toca la lista con operaciones de equipos (copia de trabajo): una fila añadida y renombrada
  // a mano no se queda enlazada al equipo del catálogo que le puso «+».
  await withCatalogBattery();
  r = await edit([
    { op: 'add_equipment', equipment: 'battery', count: 1 }, { op: 'set', path: 'specs.batteries[1].catalogItemId', valueJson: 'null' },
    { op: 'set', path: 'specs.batteries[1].brandModel', valueJson: '"Batería WeCo 12.0 kWh"' }, { op: 'set', path: 'specs.batteries[1].unitPriceUSD', valueJson: '2600' },
  ]);
  assert.equal(r.status, 'applied', `fila nueva fuera del catálogo (${why(r)})`);
  battery = current().specs.batteries![1];
  assert.deepEqual([battery.catalogItemId, battery.manualModel, battery.brandModel, battery.priceSource], [undefined, true, 'Batería WeCo 12.0 kWh', 'manual']);
  // Y solo con el nombre (sin null): renombrar a mano dentro de la copia de trabajo también suelta el catálogo, como en el dock.
  await withCatalogBattery();
  r = await edit([
    { op: 'add_equipment', equipment: 'battery', count: 1 }, { op: 'set', path: 'specs.batteries[1].brandModel', valueJson: '"Batería WeCo 12.0 kWh"' },
    { op: 'set', path: 'specs.batteries[1].unitPriceUSD', valueJson: '2600' },
  ]);
  assert.equal(r.status, 'applied', `renombrar a mano con su precio (${why(r)})`);
  battery = current().specs.batteries![1];
  assert.equal(battery.catalogItemId, undefined, 'renombrar a mano no deja la fila enlazada a otro equipo del catálogo');
  assert.equal(battery.brandModel, 'Batería WeCo 12.0 kWh');
  // El nombre sin comillas en valueJson (lo que mandó el modelo en una corrida real): en un campo de texto vale como ese texto.
  await withCatalogBattery();
  r = await edit([
    { op: 'set', path: 'specs.batteries[0].catalogItemId', valueJson: 'null' }, { op: 'set', path: 'specs.batteries[0].brandModel', valueJson: 'Batería WeCo 12.0 kWh' },
    { op: 'set', path: 'specs.batteries[0].unitPriceUSD', valueJson: '2600' },
  ]);
  assert.equal(r.status, 'applied', `texto sin comillas (${why(r)})`);
  assert.equal(current().specs.batteries![0].brandModel, 'Batería WeCo 12.0 kWh');
  // En un campo numérico sigue siendo un error (no se adivina un número).
  r = await edit([{ op: 'set', path: 'specs.batteries[0].unitPriceUSD', valueJson: 'dos mil' }]);
  assert.equal(r.status, 'error', 'un número que no es JSON sigue fallando');
  // ── 1b. Reemplazar la lista entera sin id por fila: se asigna uno y la batería conserva sus valores por defecto ────────────────
  await withCatalogBattery();
  const before = current().specs.batteries![0];
  r = await edit([{ op: 'set', path: 'specs.batteries', valueJson: JSON.stringify([{ brandModel: 'Batería WeCo 12.0 kWh', capacityKWh: 12, count: 3, unitPriceUSD: 2600 }]) }]);
  assert.equal(r.status, 'applied', `la lista sin id se acepta (${why(r)})`);
  battery = current().specs.batteries![0];
  assert.ok(typeof battery.id === 'string' && battery.id.length > 0, 'con id');
  assert.equal(battery.count, 3);
  assert.equal(typeof battery.dodPct, 'number', 'con profundidad de descarga');
  assert.equal(typeof battery.efficiencyPct, 'number', 'con eficiencia');
  assert.ok(battery.catalogItemId === undefined || battery.catalogItemId !== before.catalogItemId, 'no hereda el equipo del catálogo anterior');
  // La misma fila (mismo modelo) conserva su id y sus datos.
  await withCatalogBattery();
  const same = current().specs.batteries![0];
  r = await edit([{ op: 'set', path: 'specs.batteries', valueJson: JSON.stringify([{ brandModel: same.brandModel, capacityKWh: same.capacityKWh, count: 4 }]) }]);
  assert.equal(r.status, 'applied', why(r));
  battery = current().specs.batteries![0];
  assert.deepEqual([battery.id, battery.catalogItemId, battery.count, battery.dodPct], [same.id, same.catalogItemId, 4, same.dodPct], 'la misma fila conserva id y datos');
  // ── 2. Avisos del estado final: el precio de la hoja escrito después de elegir el modelo los retira ────────────────────────────
  seed();
  r = await edit([
    { op: 'select_equipment', equipment: 'inverter', catalogItemId: 'eq-inv-luxpower-10k', count: 1 }, { op: 'set', path: 'specs.inverters[0].unitPriceUSD', valueJson: '1650' },
  ]);
  assert.equal(r.status, 'applied', why(r));
  assert.doesNotMatch(warningsOf(r), /queda sin precio/, 'el inversor con el precio de la hoja no se avisa como sin precio');
  // Sin ese precio, el aviso sigue.
  seed();
  r = await edit([{ op: 'select_equipment', equipment: 'inverter', catalogItemId: 'eq-inv-luxpower-10k', count: 1 }]);
  assert.match(warningsOf(r), /queda sin precio/, 'sin precio, se avisa');
  // ── 3. Anexar lo adjuntado en el chat ────────────────────────────────────────────────────────────────────────────────────────
  const attachTool = listAssistantToolset().find((t) => t.name === 'attach_file_to_proposal')!;
  assert.match(attachTool.description ?? '', /imagen|PNG|JPEG/i, 'la declaración dice que también anexa imágenes');
  forgetChatFiles();
  seed();
  const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0));
  const invoice = registerChatFile('image.png', png.buffer as ArrayBuffer);
  assert.ok(invoice.id.length <= 12, `ids cortos, fáciles de copiar sin errores (${invoice.id})`);
  // Un id mal copiado: el error dice qué archivos hay y con qué id.
  r = await run('attach_file_to_proposal', { proposalId: 'friction', fileId: 'file-3f2a9c1e-0000', title: 'Factura' });
  assert.equal(r.status, 'error');
  assert.match(r.error?.message ?? '', new RegExp(`image\\.png.*${invoice.id}`), `el error lista los archivos del chat (${r.error?.message})`);
  // El nombre del archivo también vale como referencia (y espera confirmación en la app).
  r = await run('attach_file_to_proposal', { proposalId: 'friction', fileId: 'image.png', title: 'Factura eléctrica EDESUR' });
  assert.equal(r.status, 'pending_confirmation', `por nombre (${why(r)})`);
  assert.equal(useSimulationStore.getState().confirmAgentAction(r.actionId!).success, true);
  r = await run('attach_file_to_proposal', { proposalId: 'friction', fileId: invoice.id, title: 'Factura (copia)' });
  assert.equal(r.status, 'pending_confirmation', `por id (${why(r)})`);
  assert.equal(useSimulationStore.getState().confirmAgentAction(r.actionId!).success, true);
  assert.deepEqual((current().customization?.attachedPdfs ?? []).map((a) => a.title), ['Factura eléctrica EDESUR', 'Factura (copia)']);
  forgetChatFiles();
});

await section('AssistantCurrencyAndErrors', async () => {
  const { store, ID, seed, current, run, edit, why, errorAt } = toolBench('lote-c', 'lote-c', 'c');
  // ── C3. Moneda explícita: la app convierte con la tasa del lote ──────────────────────────────────────────────────────────────
  // (a) 23 pesos por kWh con la tasa 61,1 de la propuesta: 0,3764 US$/kWh, con la cuenta en el aviso.
  seed();
  let r = await edit([{ op: 'set', path: 'rates.energyCostPerKWh', valueJson: '23', currency: 'DOP' }]);
  assert.equal(r.status, 'applied', why(r));
  assert.equal(current().rates.energyCostPerKWh, 0.3764);
  assert.ok(r.warnings.some((w) => w.includes('RD$ 23.00 ÷ 61.1 = US$ 0.3764 por kWh')), `la cuenta en el aviso: ${JSON.stringify(r.warnings)}`);
  assert.deepEqual(r.proposal?.energyPrice, { usdPerKWh: 0.3764, dopPerKWh: 23, source: 'manual' }, 'y el resumen lo confirma en las dos monedas');
  // (b) Si el lote fija la tasa, se usa esa, vaya antes o después del monto.
  const rateOp = { op: 'set', path: 'specs.dopExchangeRate', valueJson: '60' };
  const priceOp = { op: 'set', path: 'rates.energyCostPerKWh', valueJson: '23', currency: 'DOP' };
  for (const ops of [[rateOp, priceOp], [priceOp, rateOp]]) {
    seed();
    r = await edit(ops);
    assert.equal(r.status, 'applied', why(r));
    assert.equal(current().rates.energyCostPerKWh, 0.3833, `tasa del lote, en cualquier orden (${ops[0].path} primero)`);
    assert.ok(r.warnings.some((w) => w.includes('RD$ 23.00 ÷ 60 = US$ 0.3833 por kWh')), JSON.stringify(r.warnings));
  }
  // (c) Sobre algo que no es dinero se rechaza, y nada se escribe.
  seed();
  r = await edit([{ op: 'set', path: 'rates.targetCoveragePct', valueJson: '90', currency: 'DOP' }]);
  errorAt(r, 'ops[0].currency', /solo convierte montos en US\$.*Cobertura objetivo.*%/);
  assert.equal(current().rates.targetCoveragePct, BENCHMARK_PROJECT.rates.targetCoveragePct);
  // La tasa no es dinero. Una lista con montos sí lo lleva: se convierte fila a fila y nunca pide quitar currency (obedecerlo
  // guardaba los pesos como dólares; `testAssistantCurrencyLists`).
  assert.doesNotMatch(JSON.stringify(await edit([{ op: 'set', path: 'financials.customItems', valueJson: '[]', currency: 'DOP' }])), /Quita currency|no es un monto/);
  errorAt(await edit([{ op: 'set', path: 'specs.dopExchangeRate', valueJson: '61.1', currency: 'DOP' }]), 'ops[0].currency', /no es un monto/);
  // Una moneda que no existe.
  assert.equal((await edit([{ op: 'set', path: 'rates.energyCostPerKWh', valueJson: '0.2', currency: 'EUR' }])).status, 'error');
  // Un descuento de 5.000 pesos nunca entra como US$ 5.000: la app lo convierte.
  r = await edit([{ op: 'upsert_discount', description: 'Cierre', discountType: 'fixed', value: 5000, currency: 'DOP' }]);
  assert.equal(r.status, 'applied', why(r));
  assert.deepEqual(current().financials.customDiscounts?.map((d) => d.value), [81.83]);
  // En una operación sin monto no hay nada que convertir.
  errorAt(await edit([{ op: 'set_margin_pct', pct: 30, currency: 'DOP' }]), 'ops[0].currency', /no aplica a set_margin_pct/);
  // USD explícito es lo que el campo ya espera: sin conversión ni aviso.
  seed();
  r = await edit([{ op: 'set', path: 'rates.energyCostPerKWh', valueJson: '0.25', currency: 'USD' }]);
  assert.equal(r.status, 'applied', why(r));
  assert.equal(current().rates.energyCostPerKWh, 0.25);
  assert.equal(r.warnings.some((w) => /÷/.test(w)), false);
  // Un campo que ya va en RD$ acepta DOP tal cual; USD se rechaza con el monto en pesos.
  seed((p) => { p.rates.netMeteringRegime = 'sie007_2026'; });
  r = await edit([{ op: 'set', path: 'rates.annualCreditSettlementDOPPerKWh', valueJson: '5', currency: 'DOP' }]);
  assert.equal(r.status, 'applied', why(r));
  assert.equal(current().rates.annualCreditSettlementDOPPerKWh, 5);
  errorAt(await edit([{ op: 'set', path: 'rates.annualCreditSettlementDOPPerKWh', valueJson: '0.1', currency: 'USD' }]), 'ops[0].currency', /va en RD\$\/kWh.*RD\$ 6\.11/);
  // Precios unitarios (extra, mano de obra por kWp, costo de un equipo): cuatro decimales, escritos con dos si no hacen falta más.
  seed();
  r = await edit([
    { op: 'upsert_item', description: 'Transporte', quantity: 1, unitPriceUSD: 12000, currency: 'DOP' },
    { op: 'set', path: 'specs.installationUnitPriceUSD', valueJson: '8554', currency: 'DOP' },
    { op: 'select_equipment', equipment: 'panel', catalogItemId: 'eq-mod-cs-620', count: 20 },
    { op: 'set', path: 'specs.panels[0].unitPriceUSD', valueJson: '6110', currency: 'DOP' },
  ]);
  assert.equal(r.status, 'applied', why(r));
  assert.equal(current().financials.customItems?.find((i) => i.description === 'Transporte')?.unitPriceUSD, 196.3993);
  assert.equal(current().specs.installationUnitPriceUSD, 140);
  assert.deepEqual([current().specs.panels?.[0].unitPriceUSD, current().specs.panels?.[0].priceSource], [100, 'manual'], 'el costo en pesos de una fila elegida en el mismo lote');
  assert.ok(r.warnings.some((w) => w.includes('«Transporte»: RD$ 12,000.00 ÷ 61.1 = US$ 196.3993')), JSON.stringify(r.warnings));
  assert.ok(r.warnings.some((w) => w.includes('RD$ 8,554.00 ÷ 61.1 = US$ 140.00 por kWp')), JSON.stringify(r.warnings));
  // Editar un extra existente sin tocar su precio ignora la moneda.
  const transportId = current().financials.customItems!.find((i) => i.description === 'Transporte')!.id;
  r = await edit([{ op: 'upsert_item', id: transportId, description: 'Transporte y grúa', currency: 'DOP' }]);
  assert.equal(r.status, 'applied', why(r));
  assert.equal(current().financials.customItems?.find((i) => i.id === transportId)?.unitPriceUSD, 196.3993);
  // La cuenta, sola: redondeo a 4 decimales en precios por unidad y a 2 en totales; la tasa del lote manda sobre la guardada.
  assert.deepEqual(dopToUsd(14.85, 61.1, 'US$/kWh'), { amountUSD: 0.243, account: 'RD$ 14.85 ÷ 61.1 = US$ 0.2430 por kWh' });
  assert.equal(dopToUsd(767_000, 61.1, 'US$').amountUSD, 12553.19);
  assert.equal(batchDopRate(current(), []), 61.1);
  assert.equal(batchDopRate(current(), [{ path: 'specs.dopExchangeRate', value: 58.5 }]), 58.5);
  // ── C2. Errores accionables ──────────────────────────────────────────────────────────────────────────────────────────────────
  // (d) El caso del registro: 14,85 (pesos) a un campo en US$ con tope 10, y la tasa 61,1 en el mismo lote (la propuesta tenía 60).
  seed((p) => { p.specs.dopExchangeRate = 60; });
  const before = JSON.stringify(current());
  r = await edit([
    { op: 'set', path: 'specs.dopExchangeRate', valueJson: '61.1' }, { op: 'set', path: 'rates.energyCostPerKWh', valueJson: '14.85' },
    { op: 'set', path: 'contactPhone', valueJson: '"829-877-7205"' },
  ]);
  assert.equal(r.status, 'error');
  errorAt(r, 'rates.energyCostPerKWh', /fuera de rango.*recibió 14\.85\. ¿Está en RD\$\? Con la tasa 61\.1 serían US\$ 0\.243: reenvía ese valor o usa currency "DOP"\./);
  assert.match(r.error!.message, /0\.243/, 'también en el mensaje que lee el modelo');
  // (e) La ruta que no existe sugiere la editable que se parece.
  errorAt(r, 'contactPhone', /no existe.*¿Quisiste decir client\.contactPhone\?/);
  assert.equal(JSON.stringify(current()), before, 'todo o nada');
  // Un resultado de error no repite el resumen de la propuesta (nada cambió), pero dice de cuál se trata.
  assert.equal(r.proposal, null);
  assert.equal(r.proposalId, ID);
  assert.ok(bytes(r) < 1_500, `un error ocupa ${bytes(r)} bytes`);
  // Un valor fuera de rango que tampoco cabe en pesos no lleva pista; un campo que no es dinero, tampoco.
  r = await edit([{ op: 'set', path: 'rates.energyCostPerKWh', valueJson: '900' }, { op: 'set', path: 'rates.targetCoveragePct', valueJson: '9999' }]);
  assert.equal(r.status, 'error');
  assert.doesNotMatch(r.error!.message, /RD\$/);
  // Sugerencias de ruta: por el nombre del campo, por parecido y con el índice que se pidió; nada si no se parece a nada.
  assert.deepEqual(suggestFieldPaths('contactPhone'), ['client.contactPhone']);
  assert.deepEqual(suggestFieldPaths('client.phone'), ['client.contactPhone']);
  assert.deepEqual(suggestFieldPaths('rates.energyCostPerKwh'), ['rates.energyCostPerKWh']);
  assert.deepEqual(suggestFieldPaths('specs.panels[1].price'), ['specs.panels[1].unitPriceUSD']);
  assert.deepEqual(suggestFieldPaths('specs.laborCost'), []);
  assert.ok(suggestFieldPaths('unitPriceUSD').length <= 3, 'acotado');
  assert.deepEqual(suggestFieldPaths('priceSource'), [], 'lo de solo lectura no se sugiere');
  // ── C5. Un extra nuevo sin exonerateITBIS avisa de cómo quedó ────────────────────────────────────────────────────────────────
  seed();
  r = await edit([{ op: 'upsert_item', description: 'Comisión', quantity: 1, unitPriceUSD: 3000 }]);
  assert.equal(r.status, 'applied', why(r));
  assert.equal(current().financials.customItems?.[0].exonerateITBIS, true, 'el valor por defecto no cambia');
  assert.ok(r.warnings.some((w) => /«Comisión» quedó exento de ITBIS.*exonerateITBIS false/.test(w)), JSON.stringify(r.warnings));
  assert.equal(r.proposal?.customItems[0].exonerateITBIS, true);
  // Dicho de forma expresa, o al editar uno que ya existe, no hay aviso.
  const commissionId = current().financials.customItems![0].id;
  r = await edit([{ op: 'upsert_item', description: 'Grúa', quantity: 1, unitPriceUSD: 200, exonerateITBIS: false }, { op: 'upsert_item', id: commissionId, unitPriceUSD: 3500 }]);
  assert.equal(r.status, 'applied', why(r));
  assert.equal(r.warnings.some((w) => /exento de ITBIS/.test(w)), false, JSON.stringify(r.warnings));
  assert.deepEqual(r.proposal?.customItems.map((i) => [i.description, i.exonerateITBIS]), [['Comisión', true], ['Grúa', false]]);
});

await section('AssistantCurrencyLists', async () => {
  const { store, ID, seed, current, run, edit, why } = toolBench('moneda-listas', 'moneda-listas', 'm', (p) => { p.financials.customItems = []; p.financials.customDiscounts = []; });
  type Response = ToolResponse;
  const errorAt = (r: Response, path: string, pattern: RegExp) =>
    assert.ok(r.status === 'error' && r.error?.errors?.some((e) => e.path === path && pattern.test(e.message)), `${path} ~ ${pattern}: ${why(r)}`);
  const neverDropCurrency = (r: Response) => assert.doesNotMatch(JSON.stringify(r.error ?? ''), /Quita currency/, 'un campo con dinero nunca dice «Quita currency»');
  const discounts = () => current().financials.customDiscounts ?? [];
  const items = () => current().financials.customItems ?? [];
  const fixed = { id: 'd-fijo', description: 'Cierre', type: 'fixed' as const, value: 50, target: 'general' as const };
  const percent = { id: 'd-pct', description: 'Cortesía', type: 'percentage' as const, value: 5, target: 'general' as const };
  // ── R1. Descuentos ───────────────────────────────────────────────────────────────────────────────────────────────────────────
  // (a) Un descuento nuevo de 5.000 pesos: la app lo convierte y deja la cuenta. Sin tipo, un descuento nuevo es de monto fijo.
  for (const extra of [{ discountType: 'fixed' }, {}]) {
    seed();
    const r = await edit([{ op: 'upsert_discount', description: 'Cierre', value: 5000, currency: 'DOP', ...extra }]);
    assert.equal(r.status, 'applied', why(r));
    assert.deepEqual(discounts().map((d) => [d.type, d.value]), [['fixed', 81.83]]);
    assert.ok(r.warnings.some((w) => w.includes('«Cierre»: RD$ 5,000.00 ÷ 61.1 = US$ 81.83')), JSON.stringify(r.warnings));
  }
  // (b) Editar el monto de uno guardado sin repetir el tipo: manda el tipo guardado.
  seed((p) => { p.financials.customDiscounts = [fixed, percent]; });
  let r = await edit([{ op: 'upsert_discount', id: 'd-fijo', value: 6110, currency: 'DOP' }]);
  assert.equal(r.status, 'applied', why(r));
  assert.equal(discounts()[0].value, 100);
  // (c) Un porcentaje no es dinero: se rechaza diciendo por qué, y nada cambia.
  r = await edit([{ op: 'upsert_discount', id: 'd-pct', value: 10, currency: 'DOP' }]);
  errorAt(r, 'ops[0].currency', /«Cortesía» es porcentual/);
  neverDropCurrency(r);
  r = await edit([{ op: 'upsert_discount', description: 'Promo', discountType: 'percentage', value: 10, currency: 'DOP' }]);
  errorAt(r, 'ops[0].currency', /porcentual/);
  assert.deepEqual(discounts().map((d) => d.value), [100, 5]);
  // Pasarlo a monto fijo en el mismo cambio sí es dinero.
  r = await edit([{ op: 'upsert_discount', id: 'd-pct', discountType: 'fixed', value: 6110, currency: 'DOP' }]);
  assert.equal(r.status, 'applied', why(r));
  assert.deepEqual([discounts()[1].type, discounts()[1].value], ['fixed', 100]);
  // (d) Lo mismo por ruta: `set` del valor de un descuento fijo se convierte; el de uno porcentual se rechaza.
  seed((p) => { p.financials.customDiscounts = [fixed, percent]; });
  r = await edit([{ op: 'set', path: 'financials.customDiscounts[0].value', valueJson: '6110', currency: 'DOP' }]);
  assert.equal(r.status, 'applied', why(r));
  assert.equal(discounts()[0].value, 100);
  assert.ok(r.warnings.some((w) => w.includes('RD$ 6,110.00 ÷ 61.1 = US$ 100.00')), JSON.stringify(r.warnings));
  r = await edit([{ op: 'set', path: 'financials.customDiscounts[1].value', valueJson: '10', currency: 'DOP' }]);
  errorAt(r, 'ops[0].currency', /«Cortesía» es porcentual/);
  neverDropCurrency(r);
  assert.equal(discounts()[1].value, 5);
  // El tipo que fija el propio lote manda sobre el guardado.
  r = await edit([
    { op: 'set', path: 'financials.customDiscounts[1].value', valueJson: '6110', currency: 'DOP' }, { op: 'set', path: 'financials.customDiscounts[1].type', valueJson: '"fixed"' },
  ]);
  assert.equal(r.status, 'applied', why(r));
  assert.deepEqual([discounts()[1].type, discounts()[1].value], ['fixed', 100]);
  // ── R1. Listas enteras ───────────────────────────────────────────────────────────────────────────────────────────────────────
  // (e) El caso de la revisión: la lista de extras con una grúa de RD$ 12.000. Antes: «no es un monto… Quita currency», y al
  // obedecer, US$ 12.000 más margen en el contrato.
  seed();
  r = await edit([{ op: 'set', path: 'financials.customItems', currency: 'DOP', valueJson: JSON.stringify([{ id: 'grua', description: 'Grúa', quantity: 1, unit: 'UD', unitPriceUSD: 12000, exonerateITBIS: true }]) }]);
  assert.equal(r.status, 'applied', why(r));
  assert.equal(items()[0].unitPriceUSD, 196.3993);
  assert.ok(r.warnings.some((w) => w.includes('«Grúa»: RD$ 12,000.00 ÷ 61.1 = US$ 196.3993')), JSON.stringify(r.warnings));
  // (f) Una fila que ya estaba guardada y vuelve con su mismo monto está en US$: no se divide otra vez. Solo lo que el lote
  // escribe (fila nueva o monto distinto) viene en la moneda indicada.
  r = await edit([{ op: 'set', path: 'financials.customItems', currency: 'DOP', valueJson: JSON.stringify([
    { id: 'grua', description: 'Grúa', quantity: 1, unit: 'UD', unitPriceUSD: 196.3993, exonerateITBIS: true },
    { id: 'andamios', description: 'Andamios', quantity: 2, unit: 'UD', unitPriceUSD: 3055, exonerateITBIS: true },
  ]) }]);
  assert.equal(r.status, 'applied', why(r));
  assert.deepEqual(items().map((i) => [i.description, i.unitPriceUSD]), [['Grúa', 196.3993], ['Andamios', 50]]);
  assert.equal(r.warnings.some((w) => /«Grúa»/.test(w)), false, 'la fila sin cambios no lleva cuenta');
  // (g) Lista de descuentos: los de monto fijo se convierten; los porcentuales se quedan como vienen.
  seed((p) => { p.financials.customDiscounts = [percent]; });
  r = await edit([{ op: 'set', path: 'financials.customDiscounts', currency: 'DOP', valueJson: JSON.stringify([percent, { id: 'd-cierre', description: 'Cierre', type: 'fixed', value: 6110, target: 'general' }]) }]);
  assert.equal(r.status, 'applied', why(r));
  assert.deepEqual(discounts().map((d) => [d.type, d.value]), [['percentage', 5], ['fixed', 100]]);
  // (h) Lista de equipos: el costo unitario de la fila que cambia.
  seed();
  const panels = structuredClone(current().specs.panels!);
  panels[0].unitPriceUSD = 6110.5;
  r = await edit([{ op: 'set', path: 'specs.panels', currency: 'DOP', valueJson: JSON.stringify(panels) }]);
  assert.equal(r.status, 'applied', why(r));
  assert.equal(current().specs.panels?.[0].unitPriceUSD, 100.0082);
  assert.equal(current().specs.panels?.[0].count, panels[0].count, 'lo que no es dinero no se toca');
  // (i) Lo que de verdad no lleva dinero sigue diciendo que se quite.
  errorAt(await edit([{ op: 'set', path: 'rates.targetCoveragePct', valueJson: '90', currency: 'DOP' }]), 'ops[0].currency', /no es un monto.*Quita currency/);
  errorAt(await edit([{ op: 'set_margin_pct', pct: 30, currency: 'DOP' }]), 'ops[0].currency', /currency/);
  // ── R2. Redondeo de precios unitarios ────────────────────────────────────────────────────────────────────────────────────────
  // 10.000 unidades a RD$ 0,25: antes US$ 0,00 cada una (el extra desaparecía del contrato).
  seed();
  r = await edit([{ op: 'upsert_item', description: 'Tornillos', quantity: 10000, unitPriceUSD: 0.25, currency: 'DOP' }]);
  assert.equal(r.status, 'applied', why(r));
  const screw = items()[0].unitPriceUSD;
  assert.ok(screw > 0 && Math.abs(screw * 10000 - (0.25 / 61.1) * 10000) < 0.05, `el total no se pierde en el redondeo: ${screw}`);
  assert.ok(r.warnings.some((w) => /«Tornillos»: RD\$ 0\.25 ÷ 61\.1 = US\$ 0\.004092/.test(w)), JSON.stringify(r.warnings));
  // Un precio unitario lleva 4 decimales (ida y vuelta a pesos exacta); un total, 2. Nunca 0 desde un monto positivo.
  assert.equal(dopToUsd(12000, 61.1, 'US$', true).amountUSD, 196.3993);
  assert.equal(dopToUsd(12000, 61.1, 'US$').amountUSD, 196.4);
  assert.ok(dopToUsd(0.001, 61.1, 'US$').amountUSD > 0);
  assert.ok(dopToUsd(0.001, 61.1, 'US$/kWh').amountUSD > 0);
  assert.equal(dopToUsd(0, 61.1, 'US$', true).amountUSD, 0);
  seed();
  r = await edit([{ op: 'set', path: 'specs.panels[0].unitPriceUSD', valueJson: '6110.5', currency: 'DOP' }]);
  assert.equal(r.status, 'applied', why(r));
  assert.equal(current().specs.panels?.[0].unitPriceUSD, 100.0082);
  // ── R6. Sin segunda conversión ───────────────────────────────────────────────────────────────────────────────────────────────
  // RD$ 700 por kWh ya convertidos dan US$ 11,46, fuera de rango: proponer «¿Está en RD$? serían US$ 0,19» dividiría dos veces.
  seed();
  r = await edit([{ op: 'set', path: 'rates.energyCostPerKWh', valueJson: '700', currency: 'DOP' }]);
  errorAt(r, 'rates.energyCostPerKWh', /fuera de rango/);
  assert.doesNotMatch(JSON.stringify(r.error), /¿Está en RD\$\?/);
  r = await edit([{ op: 'set', path: 'financials.customItems', currency: 'DOP', valueJson: JSON.stringify([{ id: 'sub', description: 'Subestación', quantity: 1, unitPriceUSD: 20_000_000_000, exonerateITBIS: true }]) }]);
  errorAt(r, 'financials.customItems[0].unitPriceUSD', /fuera de rango/);
  assert.doesNotMatch(JSON.stringify(r.error), /¿Está en RD\$\?/);
  // Sin currency la pista sigue: es el caso para el que existe.
  r = await edit([{ op: 'set', path: 'rates.energyCostPerKWh', valueJson: '14.85' }]);
  errorAt(r, 'rates.energyCostPerKWh', /¿Está en RD\$\? Con la tasa 61\.1 serían US\$ 0\.243/);
  // ── R7. set_net_metering y la moneda ─────────────────────────────────────────────────────────────────────────────────────────
  seed((p) => { p.rates.netMeteringRegime = 'sie007_2026'; p.rates.gridUseChargeDOPPerKWh = 2; });
  r = await edit([{ op: 'set_net_metering', gridUseChargeDOPPerKWh: 0.1, currency: 'USD' }]);
  errorAt(r, 'ops[0].currency', /va en RD\$\/kWh.*RD\$ 6\.11/);
  assert.equal(current().rates.gridUseChargeDOPPerKWh, 2, 'los dólares no entran como pesos');
  r = await edit([{ op: 'set_net_metering', gridUseChargeDOPPerKWh: 5, currency: 'DOP' }]);
  assert.equal(r.status, 'applied', why(r));
  assert.equal(current().rates.gridUseChargeDOPPerKWh, 5);
});

await section('AssistantEquipmentSearchTotals', async () => {
  const { store, ID, seed, current, run, edit, why, errorAt } = toolBench('lote-c', 'lote-c-search', 'c');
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
});

await section('AssistantErrorCardText', async () => {
  const project = structuredClone(BENCHMARK_PROJECT);
  project.id = 'tarjeta-error';
  project.syncStatus = 'local_only';
  project.specs.dopExchangeRate = 61.1;
  resetEvalStore({ catalog: offerCatalog(), projects: [project], view: 'simulator' });
  useSimulationStore.setState({ activeProjectId: project.id });
  const response = await executeAssistantToolset(
    { name: 'edit_proposal', args: { proposalId: project.id, ops: [{ op: 'set', path: 'rates.energyCostPerKWh', valueJson: '14.85' }, { op: 'set', path: 'contactPhone', valueJson: '"829-877-7205"' }] } },
    { source: 'app-assistant', owner: assistantOwner(), turnId: 'tarjeta-error', callId: 'e-1' },
  );
  assert.equal(response.status, 'error');
  // El modelo: la ruta, la conversión ya hecha y la ruta sugerida, sin el texto de la tarjeta (bytes que no necesita).
  const forModel = responseForModel(response);
  assert.match(forModel.error!.message, /rates\.energyCostPerKWh: .*fuera de rango.*¿Está en RD\$\? Con la tasa 61\.1 serían US\$ 0\.243: reenvía ese valor o usa currency "DOP"\./);
  assert.match(forModel.error!.message, /¿Quisiste decir client\.contactPhone\?/);
  assert.ok(forModel.error!.errors?.some((e) => e.path === 'rates.energyCostPerKWh' && /currency "DOP"/.test(e.message)));
  assert.equal('userMessage' in forModel.error!, false);
  // La tarjeta: el mensaje humano, sin rutas del registro, nombres de argumentos ni instrucciones de reenvío.
  const card = changeCardInputFromResponse(response, { title: 'Editar' })!;
  assert.equal(card.status, 'error');
  const shown = buildChangeCardView(card).error ?? '';
  assert.match(shown, /Precio kWh.*fuera de rango.*recibió 14\.85/);
  assert.doesNotMatch(shown, /currency|reenvía|rates\.energyCostPerKWh|¿Quisiste decir|client\.contactPhone|valueJson|ops\[/);
  // Un error sin lista (herramienta que falla de otro modo) se muestra como siempre.
  const missing = await executeAssistantToolset({ name: 'edit_proposal', args: { proposalId: 'no-existe', ops: [{ op: 'set_margin_pct', pct: 30 }] } }, { source: 'app-assistant', owner: assistantOwner(), turnId: 'tarjeta-error', callId: 'e-2' });
  assert.equal(missing.status, 'error');
  assert.equal(buildChangeCardView(changeCardInputFromResponse(missing, { title: 'Editar' })!).error, missing.error!.message);
});

await section('AssistantGenericPrice', async () => {
  // El asistente de la app expone el precio genérico (ADR 0006 §5) separado de las ofertas, igual que el MCP remoto.
  const server = 'https://generic.invalid';
  const user = { id: 'u-1', name: 'Editor', email: 'e@x.invalid', role: 'EDITOR', organizationId: 'org-a' } as const;
  const scope = featureScope(server, user.organizationId);
  const [priced, plain] = structuredClone(DEFAULT_EQUIPMENT_CATALOG).map((item) => ({ ...item, organizationId: user.organizationId, syncServerUrl: server }));
  const state = useSimulationStore;
  state.setState({
    appAssistantEnabled: true, workspaceScope: scope, projects: [], activeProjectId: undefined, equipmentCatalog: [priced, plain], deletedEquipmentIds: [],
    genericPrices: { [priced.id]: { priceUSD: 123.45, observedAt: '2026-11-01T12:00:00.000Z', observationId: 'po-00000000-0000-4000-8000-000000000001' } },
    pricePending: { observations: [], voids: [] },
    syncSettings: { ...state.getState().syncSettings, serverUrl: server, currentUser: user as never, authToken: 'synthetic', autoSyncEnabled: false },
  });
  const detail = executeAssistantTool({ name: 'get_equipment', args: { id: priced.id } }, assistantOwner()).data as Record<string, unknown>;
  assert.equal(detail.genericPriceUSD, 123.45, 'get_equipment incluye el precio genérico');
  assert.equal(detail.genericPriceObservedAt, '2026-11-01T12:00:00.000Z');
  const none = executeAssistantTool({ name: 'get_equipment', args: { id: plain.id } }, assistantOwner()).data as Record<string, unknown>;
  assert.equal(none.genericPriceUSD, null, 'sin genérico: null, nunca un valor inventado');
  const found = executeAssistantTool({ name: 'search_equipment', args: { query: '' } }, assistantOwner()).data as { equipment: { id: string; genericPriceUSD: number | null }[]; };
  assert.equal(found.equipment.find((e) => e.id === priced.id)?.genericPriceUSD, 123.45);
  assert.equal(found.equipment.find((e) => e.id === plain.id)?.genericPriceUSD, null);
});

await section('AssistantGenericPriceFromEdit', async () => {
  const server = 'https://staging-qa-synthetic.invalid';
  const user = { id: 'u-qa', name: 'QA Editor', email: 'qa@example.invalid', role: 'EDITOR', organizationId: 'org-qa' } as const;
  const baseCatalog = structuredClone(DEFAULT_EQUIPMENT_CATALOG).map((item) => ({
    ...item, organizationId: user.organizationId, syncServerUrl: server, supplierPrices: [] as NonNullable<typeof item.supplierPrices>, version: 3, baseVersion: 3,
  }));
  const p620 = baseCatalog.find((e) => e.type === 'panel')!;
  const h8k = baseCatalog.find((e) => e.type === 'inverter')!;
  p620.displayName = 'P620 QA Panel 620W';
  h8k.displayName = 'H8K QA Inverter 8kW';
  const baseProject: ProjectSimulation = {
    ...structuredClone(BENCHMARK_PROJECT),
    id: 'qa-prop-1',
    syncStatus: 'synced',
    organizationId: user.organizationId,
    syncServerUrl: server,
    specs: {
      ...structuredClone(BENCHMARK_PROJECT.specs), hasBattery: false, batteries: [],
      panels: [{ id: 'g-p620', catalogItemId: p620.id, brandModel: p620.displayName, powerW: 620, count: 9 }],
      inverters: [{ id: 'g-h8k', catalogItemId: h8k.id, brandModel: h8k.displayName, powerKW: 8, count: 1 }],
    } as ProjectSimulation['specs'],
  };
  const existingGeneric: GenericPriceInfo = { priceUSD: 92, observedAt: '2026-11-01T12:00:00.000Z', observationId: 'po-00000000-0000-4000-8000-000000000092' };
  const reset = (options: { session?: boolean; autoSync?: boolean; genericPrices?: Record<string, GenericPriceInfo> } = {}) => {
    const session = options.session ?? true;
    store.setState({
      appAssistantEnabled: true,
      workspaceScope: session ? featureScope(server, user.organizationId) : 'local',
      projects: [structuredClone(session ? baseProject : { ...baseProject, organizationId: undefined, syncServerUrl: undefined })],
      activeProjectId: '',
      activeView: 'dashboard',
      equipmentCatalog: structuredClone(session ? baseCatalog : baseCatalog.map((item) => ({ ...item, organizationId: undefined, syncServerUrl: undefined }))),
      equipmentChanges: {},
      equipmentDeletionQueue: [],
      deletedEquipmentIds: [],
      equipmentConflicts: {},
      sessionGeneration: 0,
      defaultSimulationSettings: DEFAULT_SIMULATION_SETTINGS,
      localFeatureSettings: { ...DEFAULT_FEATURE_SETTINGS },
      agentPolicy: DEFAULT_AGENT_POLICY,
      agentActivity: [],
      pendingAgentActions: [],
      undoHistory: EMPTY_UNDO_HISTORY,
      canUndo: false,
      canRedo: false,
      genericPrices: structuredClone(options.genericPrices ?? {}),
      pricePending: { observations: [], voids: [] },
      syncSettings: {
        ...s().syncSettings, serverUrl: server, currentUser: session ? (user as never) : null, authToken: session ? 'synthetic-token' : null,
        autoSyncEnabled: options.autoSync ?? false,
      },
    });
  };
  let call = 0;
  const edit = (ops: unknown[]) =>
    executeAssistantToolset(
      { name: 'edit_proposal', args: { proposalId: 'qa-prop-1', ops } }, { source: 'app-assistant', owner: assistantOwner(), turnId: 'turn-qa', callId: `c${call++}` },
    );
  const previousFetch = globalThis.fetch;
  const requests: { method: string; path: string; body: string | null }[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    requests.push({ method: (init?.method ?? 'GET').toUpperCase(), path: url.pathname, body: typeof init?.body === 'string' ? init.body : null });
    if (url.pathname === '/api/equipment-prices/generic') return Response.json({ success: true, prices: {} });
    if (url.pathname === '/api/equipment-prices/batch') return Response.json({ success: true, observations: [], voids: [] });
    if (url.pathname === '/api/equipment' && (init?.method ?? 'GET').toUpperCase() === 'GET') return Response.json({ success: true, items: [], deletedIds: [], serverTime: new Date().toISOString() });
    return Response.json({ success: true });
  }) as typeof fetch;
  try {
    // ── 1. Caso exacto QA CT150: P620 y H8K sin ofertas ni genérico → costos 100 USD y 850 USD solo en la propuesta ───
    reset({ session: true, autoSync: true });
    requests.length = 0;
    {
      const catalogBefore = structuredClone(s().equipmentCatalog);
      const result = await edit([{ op: 'set', path: 'specs.panels[0].unitPriceUSD', valueJson: '100' }, { op: 'set', path: 'specs.inverters[0].unitPriceUSD', valueJson: '850' }]);
      assert.equal(result.status, 'applied', JSON.stringify(result.error));
      // Propuesta actualizada con los costos explícitos y contrato recalculado exactamente por el motor.
      const prop = s().projects[0];
      assert.equal(prop.specs.panels?.[0].unitPriceUSD, 100);
      assert.equal(prop.specs.panels?.[0].priceSource, 'manual');
      assert.equal(prop.specs.inverters?.[0].unitPriceUSD, 850);
      assert.equal(prop.specs.inverters?.[0].priceSource, 'manual');
      assert.equal(result.results?.after?.complete, true, 'con costos explícitos, la propuesta queda completa');
      const expectedContract = calculateProjectFinancialSummary(prop, 'legacy').contractPriceUSD;
      assert.ok(result.results?.after?.complete && result.results.after.metrics.contractPriceUSD === expectedContract && expectedContract > 0, 'el motor recalcula el precio de contrato exacto');
      // Resultado limpio: sin avisos ni datos de guardado en el catálogo.
      assert.ok(!result.warnings.some((w) => /Precio genérico|catálogo/i.test(w)), `no debe avisar cambios al catálogo: ${result.warnings.join(' | ')}`);
      assert.equal((result.data as Record<string, unknown> | undefined)?.genericPricesSaved, undefined, 'no debe reportar genericPricesSaved');
      // Catálogo e historial de precios completamente intactos en memoria/UI.
      assert.equal(effectiveGenericPrice(s(), p620.id), null, 'P620 debe seguir sin precio genérico');
      assert.equal(effectiveGenericPrice(s(), h8k.id), null, 'H8K debe seguir sin precio genérico');
      assert.deepEqual(s().genericPrices, {});
      assert.deepEqual(s().pricePending, { observations: [], voids: [] }, 'no se encolan observaciones ni anulaciones');
      assert.deepEqual(s().equipmentChanges, {}, 'el catálogo no marca cambios locales');
      assert.deepEqual(s().equipmentCatalog, catalogBefore, 'el catálogo completo permanece idéntico');
      // Persistencia local y transporte sintético de sincronización: cero escrituras de precios o catálogo.
      const persisted = serializeSimulationStore(s());
      assert.deepEqual(persisted.genericPrices, {});
      assert.deepEqual(persisted.pricePending, { observations: [], voids: [] });
      assert.deepEqual(persisted.equipmentChanges, {});
      assert.deepEqual(persisted.equipmentCatalog, catalogBefore);
      await s().syncPriceObservations({ refresh: false });
      await s().syncEquipmentWithServer();
      const serverMutations = requests.filter((r) => r.method !== 'GET' && (r.path.startsWith('/api/equipment-prices') || r.path.startsWith('/api/equipment')));
      assert.deepEqual(serverMutations, [], `no debe haber escrituras al catálogo ni a precios en el servidor: ${JSON.stringify(serverMutations)}`);
      // Actividad sin metadatos cruzados de precios del catálogo.
      const activity = s().agentActivity.find((a) => a.id === result.activityId);
      assert.ok(activity?.undo);
      assert.equal(activity.undo.priceObservationIds, undefined);
      assert.equal((activity.undo as Record<string, unknown>).genericPrices, undefined);
      // Deshacer desde la tarjeta revierte la propuesta y deja catálogo/precios intactos.
      assert.equal(undoAssistantActivity(result.activityId!).success, true);
      assert.equal(s().projects[0].specs.panels?.[0].unitPriceUSD, undefined);
      assert.equal(s().projects[0].specs.inverters?.[0].unitPriceUSD, undefined);
      assert.equal(effectiveGenericPrice(s(), p620.id), null);
      assert.equal(effectiveGenericPrice(s(), h8k.id), null);
      assert.deepEqual(s().pricePending, { observations: [], voids: [] });
    }
    // ── 2. Un genérico previo del catálogo NO se sobrescribe ni se anula al editar la lista o los costos de la propuesta ─
    reset({ session: true, genericPrices: { [p620.id]: existingGeneric } });
    {
      const single = await edit([{ op: 'set', path: 'specs.panels[0].unitPriceUSD', valueJson: '100' }]);
      assert.equal(single.status, 'applied', JSON.stringify(single.error));
      assert.equal(effectiveGenericPrice(s(), p620.id)?.priceUSD, 92, 'el genérico previo de P620 permanece intacto');
      assert.deepEqual(s().pricePending, { observations: [], voids: [] });
      // También al reescribir la lista entera specs.panels con unitPriceUSD explícito.
      const row = s().projects[0].specs.panels![0];
      const whole = await edit([{ op: 'set', path: 'specs.panels', valueJson: JSON.stringify([{ ...row, unitPriceUSD: 115 }]) }]);
      assert.equal(whole.status, 'applied', JSON.stringify(whole.error));
      assert.equal(s().projects[0].specs.panels?.[0].unitPriceUSD, 115);
      assert.equal(effectiveGenericPrice(s(), p620.id)?.priceUSD, 92, 'reescribir specs.panels no altera el catálogo');
      assert.deepEqual(s().pricePending, { observations: [], voids: [] });
      // Deshacer por la ruta de actividad (`registry.ts` `undoEntry`, propuesta no abierta): incluso con metadatos heredados
      // de `priceObservationIds`, no anula el genérico preexistente del catálogo.
      store.setState({
        agentActivity: s().agentActivity.map((a) => a.id === whole.activityId && a.undo ? { ...a, undo: { ...a.undo, priceObservationIds: [existingGeneric.observationId] } } : a),
      });
      assert.equal(undoAssistantActivity(whole.activityId!).success, true);
      assert.equal(s().projects[0].specs.panels?.[0].unitPriceUSD, 100);
      assert.equal(effectiveGenericPrice(s(), p620.id)?.priceUSD, 92, 'undoEntry de propuesta nunca anula el genérico existente');
      assert.deepEqual(s().pricePending, { observations: [], voids: [] });
    }
    // ── 3. Deshacer y rehacer desde el diario del simulador (Ctrl+Z / botón): cero efectos cruzados ────────────────────
    reset({ session: true, genericPrices: { [p620.id]: existingGeneric } });
    {
      s().setActiveProject('qa-prop-1', 'simulator');
      const applied = await edit([{ op: 'set', path: 'specs.panels[0].unitPriceUSD', valueJson: '100' }, { op: 'set', path: 'specs.inverters[0].unitPriceUSD', valueJson: '850' }]);
      assert.equal(applied.status, 'applied', JSON.stringify(applied.error));
      assert.equal(s().canUndo, true);
      assert.equal(effectiveGenericPrice(s(), p620.id)?.priceUSD, 92);
      assert.equal(effectiveGenericPrice(s(), h8k.id), null);
      // Incluso si existiera una entrada heredada en agentActivity con metadatos viejos de precio, undo/redo de propuesta
      // no debe anular ni volver a crear precios genéricos en el catálogo.
      store.setState({
        agentActivity: s().agentActivity.map((a) =>
          a.id === applied.activityId && a.undo
            ? { ...a, undo: { ...a.undo, priceObservationIds: [existingGeneric.observationId], genericPrices: [{ equipmentId: h8k.id, priceUSD: 850 }] } as typeof a.undo }
            : a,
        ),
      });
      s().undo();
      assert.equal(s().projects[0].specs.panels?.[0].unitPriceUSD, undefined, 'undo revierte costo del panel en la propuesta');
      assert.equal(s().projects[0].specs.inverters?.[0].unitPriceUSD, undefined, 'undo revierte costo del inversor en la propuesta');
      assert.equal(effectiveGenericPrice(s(), p620.id)?.priceUSD, 92, 'undo no anula el genérico del catálogo');
      assert.equal(effectiveGenericPrice(s(), h8k.id), null, 'undo no modifica H8K');
      assert.deepEqual(s().pricePending, { observations: [], voids: [] });
      s().redo();
      assert.equal(s().projects[0].specs.panels?.[0].unitPriceUSD, 100, 'redo reaplica costo del panel en la propuesta');
      assert.equal(s().projects[0].specs.inverters?.[0].unitPriceUSD, 850, 'redo reaplica costo del inversor en la propuesta');
      assert.equal(effectiveGenericPrice(s(), p620.id)?.priceUSD, 92, 'redo mantiene el genérico previo intacto');
      assert.equal(effectiveGenericPrice(s(), h8k.id), null, 'redo nunca crea precios genéricos en el catálogo');
      assert.deepEqual(s().pricePending, { observations: [], voids: [] });
      // También al deshacer vía undoAssistantActivity con metadatos heredados: la propuesta revierte sin tocar catálogo.
      assert.equal(undoAssistantActivity(applied.activityId!).success, true);
      assert.equal(s().projects[0].specs.panels?.[0].unitPriceUSD, undefined);
      assert.equal(effectiveGenericPrice(s(), p620.id)?.priceUSD, 92, 'undoAssistantActivity no tiene efecto cruzado en el catálogo');
      assert.deepEqual(s().pricePending, { observations: [], voids: [] });
    }
    // ── 4. Modo local (sin sesión) y control positivo de herramientas explícitas de catálogo ──────────────────────────
    reset({ session: false });
    {
      const local = await edit([{ op: 'set', path: 'specs.panels[0].unitPriceUSD', valueJson: '100' }]);
      assert.equal(local.status, 'applied', JSON.stringify(local.error));
      assert.equal(s().projects[0].specs.panels?.[0].unitPriceUSD, 100);
      assert.deepEqual(s().pricePending, { observations: [], voids: [] });
    }
    reset({ session: true });
    {
      const conduct = appAssistantConductLayer();
      assert.doesNotMatch(conduct, /guarda además como precio genérico/i, 'la conducta ya no autoriza guardado implícito en el catálogo');
      assert.match(conduct, /cambia SOLO esa propuesta|nunca modifica el catálogo/i, 'la conducta declara aislamiento de costos de propuesta');
      const defs = appAssistantToolDefinitions();
      const catalogWrites = defs.filter((d) => d.category === 'catalog' && d.kind !== 'read');
      assert.ok(catalogWrites.length > 0, 'existe herramienta explícita de escritura de catálogo');
      for (const tool of catalogWrites) {
        assert.equal(tool.kind, 'guarded', `${tool.name} debe requerir confirmación`);
        assert.ok(ALWAYS_CONFIRM_TOOLS.has(tool.name), `${tool.name} siempre requiere confirmación`);
      }
      assert.equal(findAgentTool('update_supplier_price')?.kind, 'guarded');
      // Control positivo: una escritura explícita al catálogo (`update_supplier_price`) queda pendiente de confirmación y,
      // al confirmarse y luego deshacerse, SÍ anula sus propias observaciones de precio.
      store.setState({
        equipmentCatalog: s().equipmentCatalog.map((item) =>
          item.id === p620.id
            ? { ...item, supplierPrices: [{ id: 'sp-qa', supplierName: 'Proveedor QA', priceUSD: 95, stockStatus: 'in_stock' as const, updatedAt: '2026-11-01T00:00:00.000Z' }] }
            : item,
        ),
      });
      const queued = await executeAgentTool(
        { name: 'update_supplier_price', args: { equipmentId: p620.id, offerId: 'sp-qa', priceUSD: 98 } }, { source: 'mcp', clientLabel: 'QA', owner: assistantOwner() },
      );
      assert.equal(queued.status, 'pending_confirmation', JSON.stringify(queued));
      assert.ok(queued.actionId);
      const confirmed = s().confirmAgentAction(queued.actionId!);
      assert.equal(confirmed.success, true);
      assert.equal(s().pricePending.observations.length, 1, 'la acción explícita de catálogo registra su observación');
      const obsId = s().pricePending.observations[0].id;
      assert.equal(s().undoAgentActivity(confirmed.activityId!).success, true);
      assert.ok(s().pricePending.voids.some((v) => v.id === obsId), 'deshacer una herramienta explícita de catálogo anula su propia observación');
    }
  } finally {
    globalThis.fetch = previousFetch;
  }
});

await section('AssistantInverterRequired', async () => {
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
    const outcome = await executeAgentTool({ name: 'propose_project_update', args: { id: before.id, title: name, edits } }, { source: 'mcp', owner: assistantOwner() } as never);
    assert.equal(outcome.status, 'error', `${name}: debe rechazarse (fue ${outcome.status})`);
    assert.deepEqual(current().specs, before.specs, `${name}: nada cambió`);
    assert.equal(store.getState().pendingAgentActions.length, 0, `${name}: no queda nada pendiente de confirmar`);
  }
  // El modelo lo sabe: no ofrece una propuesta sin inversor.
  assert.match(buildSystemInstruction('app-assistant'), /sin inversor/i, 'la conducta dice que una propuesta sin inversor no es válida');
});

await section('AssistantModelView', async () => {
  const project = structuredClone(BENCHMARK_PROJECT);
  project.id = 'vista-modelo';
  project.syncStatus = 'local_only';
  resetEvalStore({ catalog: offerCatalog(), projects: [project], view: 'simulator' });
  useSimulationStore.setState({ activeProjectId: project.id });
  const call = (name: string, args: Record<string, unknown>, callId: string) =>
    executeAssistantToolset({ name, args }, { source: 'app-assistant', owner: assistantOwner(), turnId: 'vista-modelo', callId });
  // «El proveedor más barato» escribe precio, procedencia y proveedor en cada grupo.
  const response = await call('edit_proposal', { proposalId: project.id, ops: [{ op: 'best_supplier' }] }, 'c-1');
  assert.equal(response.status, 'applied', JSON.stringify(response.error ?? response.warnings));
  const before = structuredClone(response);
  const hidden = response.changes.filter((change) => isBookkeepingPath(change.path));
  assert.ok(
    hidden.some((change) => change.path.endsWith('.selectedSupplierInfo')) && hidden.some((change) => change.path.endsWith('.priceSource')), 'el lote escribe contabilidad interna',
  );
  const forModel = responseForModel(response);
  assert.equal('cards' in forModel, false, 'las tarjetas son de la interfaz');
  assert.deepEqual(forModel.changes, response.changes.filter((change) => !isBookkeepingPath(change.path)));
  assert.ok(forModel.changes.some((change) => change.path === 'specs.panels[0].unitPriceUSD'), 'el precio que cambió sí llega');
  // Nada se pierde: el resumen ya dice de dónde salió el precio y de qué proveedor.
  const panel = forModel.proposal?.equipment.panels[0];
  assert.equal(panel?.priceSource, 'supplier');
  assert.ok(panel?.supplierName && panel.unitPriceUSD !== undefined);
  const { cards: _cards, ...whole } = response;
  console.log(`edit_proposal (best_supplier): ${bytes(whole)} → ${bytes(forModel)} bytes para el modelo.`);
  assert.ok(bytes(forModel) < bytes(whole) - 800);
  // La respuesta original no se muta: la tarjeta de cambios conserva todas las filas.
  assert.deepEqual(response, before);
  assert.equal(changeCardInputFromResponse(response)?.changes.length, response.changes.length);
  // Solo esas cuatro hojas de un grupo; un precio, una cantidad o un campo de otro sitio no son contabilidad.
  for (const path of ['specs.panels[0].id', 'specs.inverters[2].priceSource', 'specs.batteries[0].genericPriceInfo', 'specs.panels[11].selectedSupplierInfo'])
    assert.ok(isBookkeepingPath(path), path);
  for (const path of ['specs.panels[0].unitPriceUSD', 'specs.panels[0].count', 'specs.panels', 'financials.customItems[0].id', 'specs.pricingMode'])
    assert.ok(!isBookkeepingPath(path), path);
  // Sin nada que quitar, la misma lista (sin copia).
  const plain = await call('get_proposal_state', { proposalId: project.id }, 'c-2');
  assert.equal(responseForModel(plain).changes, plain.changes);
  // En la sesión (C7 conectado): el modelo recibe la vista recortada y la tarjeta de cambios de la interfaz, la respuesta completa.
  {
    const fresh = structuredClone(BENCHMARK_PROJECT);
    fresh.id = 'vista-modelo-sesion';
    fresh.syncStatus = 'local_only';
    resetEvalStore({ catalog: offerCatalog(), projects: [fresh], view: 'simulator' });
    useSimulationStore.setState({ activeProjectId: fresh.id });
    const llm = new ScriptedLlm();
    const session = newEvalSession(llm);
    llm.push(
      { functionCalls: [{ id: 'm1', name: 'edit_proposal', args: { proposalId: fresh.id, ops: [{ op: 'best_supplier' }] } }] },
      (sent) => {
        const { response: seen } = frOf(sent);
        assert.equal(seen.status, 'applied', JSON.stringify(seen.error));
        assert.equal('cards' in seen, false, 'sin tarjetas');
        assert.ok(seen.changes.length > 0 && seen.changes.every((change: { path: string }) => !isBookkeepingPath(change.path)), 'sin contabilidad interna');
        assert.ok(seen.proposal?.equipment.panels[0].supplierName, 'con el resumen vivo');
        assert.ok(seen.appContext, 'y el contexto de la app');
        return { text: 'Listo.' };
      },
    );
    await session.send('Usa el proveedor más barato');
    llm.assertDone();
    const card = lastAssistant(session).changeCards?.[0]?.input;
    assert.ok(card?.changes.some((change) => isBookkeepingPath(change.path)), 'la tarjeta de la interfaz conserva todas las filas');
  }
});

await section('AssistantPanelKey', async () => {
  // 1. Forma de la clave: solo el espacio de trabajo y la sesión (invertido en F5b: antes llevaba la propuesta abierta).
  assert.equal(assistantPanelKey('local|0'), 'assistant|local|0');
  assert.equal(assistantPanelKey.length, 1, 'la clave ya no recibe la propuesta');
  assert.notEqual(assistantPanelKey('local|0'), assistantPanelKey('local|1'), 'otra sesión (sessionGeneration) remonta el panel');
  assert.notEqual(assistantPanelKey('local|0'), assistantPanelKey('https://x.invalid|org|0'), 'otro espacio de trabajo remonta el panel');
  // 2. Dónde aparece el panel y qué propuesta considera abierta. F5b: en TODAS las vistas de trabajo (antes solo en cuatro),
  // salvo las que la organización oculta (cotizaciones apagadas) y lo que no es una vista de la app.
  const WORK_VIEWS = ['dashboard', 'simulator', 'pdf-preview', 'project-hub', 'companies-hub', 'clients-hub', 'quotations-hub', 'quotation-editor', 'quotation-library'];
  for (const view of WORK_VIEWS) assert.equal(assistantVisibleIn(view), true, `${view}: el asistente está disponible`);
  for (const view of ['quotations-hub', 'quotation-editor', 'quotation-library']) assert.equal(assistantVisibleIn(view, { quotations: false }), false, `${view}: oculta por la organización, el asistente tampoco aparece ahí`);
  for (const view of ['simulator', 'clients-hub', 'dashboard']) assert.equal(assistantVisibleIn(view, { quotations: false }), true, `${view}: ocultar cotizaciones no quita el asistente del resto`);
  for (const view of ['settings', 'catalog', 'quotations']) assert.equal(assistantVisibleIn(view), false, `${view}: no es una vista de la app`);
  assert.equal(assistantProjectId('simulator', 'p-1'), 'p-1');
  assert.equal(assistantProjectId('project-hub', 'p-1'), 'p-1');
  assert.equal(assistantProjectId('pdf-preview', 'p-1'), 'p-1');
  assert.equal(assistantProjectId('dashboard', 'p-1'), undefined, 'en el panel general no hay propuesta abierta aunque exista una activa');
  assert.equal(assistantProjectId('simulator', ''), undefined);
  // 3. Con el store real: abrir o crear una propuesta desde el panel general NO cambia la clave (invertido en F5b: el panel no
  // se remonta; la conversación y el turno ya vivían en la sesión desde F4).
  const a = { ...structuredClone(BENCHMARK_PROJECT), id: 'key-a', syncStatus: 'local_only' as const };
  store.setState({ appAssistantEnabled: true, workspaceScope: 'local', projects: [a], activeProjectId: a.id, activeView: 'dashboard', sessionGeneration: 0,
    syncSettings: { ...store.getState().syncSettings, currentUser: null, authToken: null, autoSyncEnabled: false } });
  const keyNow = () => assistantPanelKey(assistantOwner());
  const onDashboard = keyNow();
  store.getState().setActiveProject(a.id, 'simulator');
  const onProposalA = keyNow();
  assert.equal(onProposalA, onDashboard, 'abrir una propuesta desde el panel general no remonta el panel');
  store.getState().setActiveView('project-hub');
  assert.equal(keyNow(), onProposalA, 'cambiar de vista dentro de la misma propuesta no lo remonta');
  store.getState().createNewProject('Propuesta nueva');
  assert.equal(keyNow(), onProposalA, 'crear una propuesta (que se activa) no remonta el panel');
  store.getState().setActiveView('clients-hub');
  assert.equal(keyNow(), onDashboard, 'ir a otra vista de trabajo tampoco');
  store.setState({ sessionGeneration: 1 });
  assert.notEqual(keyNow(), onDashboard, 'sessionGeneration forma parte del owner y de la clave');
  assert.match(keyNow(), /\|1$/);
});

await section('AssistantProactivePrices', async () => {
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
      { op: 'select_equipment', equipment: 'panel', catalogItemId: 'eq-mod-cs-620', count: 30 }, { op: 'set', path: 'specs.panels[0].unitPriceUSD', valueJson: '90' },
      { op: 'select_equipment', equipment: 'inverter', catalogItemId: 'eq-inv-luxpower-8k', count: 2 }, { op: 'set', path: 'specs.inverters[0].unitPriceUSD', valueJson: '1300' },
      { op: 'add_equipment', equipment: 'inverter', catalogItemId: 'eq-inv-luxpower-10k', count: 1 }, { op: 'set', path: 'specs.inverters[1].unitPriceUSD', valueJson: '1650' },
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
      { op: 'set', path: 'specs.inverters[0].count', valueJson: '2' }, { op: 'set', path: 'specs.inverters[0].unitPriceUSD', valueJson: '1300' },
      { op: 'add_equipment', equipment: 'inverter', catalogItemId: 'eq-inv-luxpower-10k', count: 1 }, { op: 'set', path: 'specs.inverters[1].unitPriceUSD', valueJson: '1650' },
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
    { name: 'duplicate_proposal', args: { id: 'proactive' } }, { source: 'app-assistant', owner: assistantOwner(), turnId: 'proactive', callId: `p-${++seq}` },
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
});

await section('AssistantProposalSummary', async () => {
  const { store, ID, seed, current, run, edit, why, errorAt } = toolBench('lote-c', 'lote-c-summary', 'c');
  // ── C1. El resumen dice lo que faltaba ───────────────────────────────────────────────────────────────────────────────────────
  const manual = (id: string, title: string, extra: Partial<AttachedPDFDocument> = {}): AttachedPDFDocument =>
    ({ id, fileName: `${id}.pdf`, fileSize: 1000, pageCount: 1, title, uploadedAt: '2026-12-01T00:00:00.000Z', enabled: true, addToTableOfContents: true, ...extra });
  const withExtras = seed((p) => {
    p.rates.energyCostPerKWh = 0.243;
    p.rates.energyRateSource = 'manual';
    p.financials.customItems = [
      { id: 'i1', description: 'Comisión', quantity: 1, unitPriceUSD: 3000, exonerateITBIS: true },
      { id: 'i2', description: 'Estructura', quantity: 2, unitPriceUSD: 450, exonerateITBIS: false, applyMargin: false, hideInQuotation: true },
    ];
    p.customization = { ...p.customization, attachedPdfs: [
      manual('a1', 'Factura WILDFIRE'), manual('a2', 'Ficha del panel', { origin: 'catalog', catalogItemId: 'eq-mod-cs-620' }), manual('a3', 'Plano de techo', { enabled: false }),
    ] };
  });
  const beforeBytes = 1_125; // El mismo proyecto con el resumen anterior (medido en a82dc3b1).
  let summary = proposalStateSummary(withExtras, { open: true });
  assert.deepEqual(summary.energyPrice, { usdPerKWh: 0.243, dopPerKWh: 14.85, source: 'manual' });
  assert.equal(summary.pricing.dopExchangeRate, 61.1);
  assert.deepEqual(summary.customItems, [
    { id: 'i1', description: 'Comisión', quantity: 1, unitPriceUSD: 3000, exonerateITBIS: true, applyMargin: true },
    { id: 'i2', description: 'Estructura', quantity: 2, unitPriceUSD: 450, exonerateITBIS: false, applyMargin: false, hideInQuotation: true },
  ]);
  assert.deepEqual(summary.manualAttachments, { count: 2, titles: ['Factura WILDFIRE', 'Plano de techo (desactivado)'] }, 'solo los manuales; las fichas del catálogo se anexan solas');
  assert.deepEqual([summary.tariffBillsDemand, summary.demandInSavings], [false, undefined], 'BTS-2 es de un solo precio');
  const kWp = (withExtras.specs.panels ?? []).reduce((sum, g) => sum + g.powerW * g.count, 0) / 1000;
  assert.equal(summary.pricing.laborUSDPerKWp, 170);
  assert.equal(summary.pricing.laborTotalUSD, Math.round(170 * kWp * 100) / 100, 'mano de obra: US$/kWp y su total');
  console.log(`Resumen de la propuesta de ejemplo: ${beforeBytes} → ${bytes(summary)} bytes.`);
  assert.ok(bytes(summary) - beforeBytes < 450, `el resumen crece ${bytes(summary) - beforeBytes} bytes con dos extras y dos anexos`);
  // Tarifa con potencia: se dice, y que el ahorro calculado no la cuenta. Procedencia del precio: la tarifa de la distribuidora.
  summary = proposalStateSummary({ ...withExtras, rates: { ...withExtras.rates, tariffCode: 'MTD1', energyRateSource: 'reference' } });
  assert.deepEqual([summary.tariffBillsDemand, summary.demandInSavings, summary.energyPrice.source], [true, false, 'distributor_tariff']);
  // Sin procedencia guardada (propuestas anteriores) no se inventa una; una tarifa sin clasificar no dice nada de potencia.
  summary = proposalStateSummary({ ...withExtras, rates: { ...withExtras.rates, tariffCode: 'XYZ', energyRateSource: undefined } });
  assert.equal('source' in summary.energyPrice, false);
  assert.equal('tariffBillsDemand' in summary, false);
  // Anexos acotados: cinco títulos de cuarenta caracteres como mucho, con la cuenta completa. Sin anexos manuales, un cero explícito.
  summary = proposalStateSummary({ ...withExtras, customization: { ...withExtras.customization, attachedPdfs: Array.from({ length: 9 }, (_, i) => manual(`m${i}`, `Anexo ${i} ${'x'.repeat(80)}`)) } });
  assert.equal(summary.manualAttachments.count, 9);
  assert.equal(summary.manualAttachments.titles?.length, 5);
  assert.ok(summary.manualAttachments.titles!.every((title) => title.length <= 40));
  assert.deepEqual(proposalStateSummary(seed()).manualAttachments, { count: 0 });
  // Y llega al modelo por la herramienta: «aplicar tarifa oficial» deja el precio como el de la distribuidora.
  seed();
  const r = await edit([{ op: 'apply_official_tariff' }]);
  assert.equal(r.status, 'applied', why(r));
  assert.equal(r.proposal?.energyPrice.source, 'distributor_tariff');
  // En RD$, el precio oficial de la fila guardada (13,43), no el US$ redondeado por la tasa (13,44).
  const stored = current().rates.billingTariff!;
  const monthly = current().monthlyConsumption.reduce((sum, v) => sum + v, 0) / 12;
  assert.equal(r.proposal?.energyPrice.dopPerKWh, Math.round(averageBlockEnergyRateDOP(stored.energyBlocks, monthly, stored.tariffCode)! * 100) / 100);
  // ── QA con modelo real (PR #318) ─────────────────────────────────────────────────────────────────────────────────────────────
  // Q4. Una propuesta sin baterías no las lista como equipo: el modelo veía «14 baterías» junto a hasBattery false y avisaba al
  // usuario de una contradicción que no existe (la fila guardada es solo la que se usaría al incluirlas).
  {
    const stored = seed((p) => { p.specs.hasBattery = false; p.specs.batteries = [{ id: 'b1', brandModel: 'WeCo 16K3', capacityKWh: 16, count: 14, unitPriceUSD: 3000, dodPct: 90, efficiencyPct: 95 }] as never; });
    assert.deepEqual([proposalStateSummary(stored).hasBattery, proposalStateSummary(stored).equipment.batteries], [false, []], 'sin baterías incluidas, ninguna en el resumen');
    const included = proposalStateSummary({ ...stored, specs: { ...stored.specs, hasBattery: true } });
    assert.deepEqual(included.equipment.batteries.map((g) => [g.brandModel, g.count]), [['WeCo 16K3', 14]], 'incluidas, se listan como siempre');
  }
  // Q6. Con la tarifa de la distribuidora, el precio en RD$ es el OFICIAL de la fila guardada, no el US$ guardado por la tasa de
  // hoy: al cambiar la tasa, RD$ 13,59 aparecía como 13,87 y el modelo lo citaba como tarifa oficial.
  {
    const billingTariff = { distributor: 'EDESUR', tariffCode: 'BTS2', energyBlocks: [{ fromKWh: 0, toKWh: null, rateDOP: 13.59 }], fixedChargeDOP: 0 };
    const official = seed((p) => {
      p.rates = { ...p.rates, distributor: 'EDESUR', tariffCode: 'BTS2', energyCostPerKWh: 0.2265, energyRateSource: 'reference', billingTariff } as never;
      p.specs.dopExchangeRate = 61.25;
    });
    assert.equal(Math.round(0.2265 * 61.25 * 100) / 100, 13.87, 'el caso: la cuenta con la tasa nueva da otra cifra');
    assert.deepEqual(proposalStateSummary(official).energyPrice, { usdPerKWh: 0.2265, dopPerKWh: 13.59, source: 'distributor_tariff' });
    // Por tramos: el precio medio oficial para el consumo de la propuesta.
    const blocks = { ...billingTariff, tariffCode: 'BTS1', energyBlocks: [{ fromKWh: 0, toKWh: 200, rateDOP: 6 }, { fromKWh: 201, toKWh: 700, rateDOP: 10 }, { fromKWh: 701, toKWh: null, rateDOP: 14 }] };
    const byBlocks = proposalStateSummary({ ...official, monthlyConsumption: Array(12).fill(400), rates: { ...official.rates, tariffCode: 'BTS1', billingTariff: blocks } as never });
    assert.equal(byBlocks.energyPrice.dopPerKWh, 8, '(200 × 6 + 200 × 10) / 400');
    // Sin la fila guardada, o con un precio que no es el de la tarifa, se queda la conversión con la tasa de la propuesta.
    assert.equal(proposalStateSummary({ ...official, rates: { ...official.rates, billingTariff: undefined } }).energyPrice.dopPerKWh, 13.87);
    assert.equal(proposalStateSummary({ ...official, rates: { ...official.rates, energyRateSource: 'manual' } }).energyPrice.dopPerKWh, 13.87);
  }
  // ── Unidades por ruta, desde el registro de campos ───────────────────────────────────────────────────────────────────────────
  assert.deepEqual(
    ['rates.energyCostPerKWh', 'rates.generatorCostPerKWh', 'specs.installationUnitPriceUSD', 'specs.panels[0].unitPriceUSD', 'financials.customItems[2].unitPriceUSD', 'specs.dopExchangeRate', 'rates.targetCoveragePct', 'rates.gridUseChargeDOPPerKWh', 'specs.panels[].powerW', 'monthlyConsumption[3]', 'client.name'].map(fieldUnit),
    ['US$/kWh', 'US$/kWh', 'US$/kWp', 'US$', 'US$', 'RD$/US$', '%', 'RD$/kWh', 'W', 'kWh', undefined],
  );
  assert.deepEqual(['rates.energyCostPerKWh', 'rates.gridUseChargeDOPPerKWh', 'specs.dopExchangeRate', 'rates.targetCoveragePct'].map(fieldCurrency), ['USD', 'DOP', undefined, undefined], 'la tasa no es un monto');
  // Ningún campo numérico editable queda sin unidad por olvido: los que no la llevan son cantidades, y el valor de un descuento
  // (US$ o % según su tipo).
  const UNITLESS = new Set(['specs.panels[].count', 'specs.inverters[].count', 'specs.batteries[].count', 'financials.customItems[].quantity', 'financials.customDiscounts[].value']);
  for (const def of PROJECT_FIELDS) {
    if (def.type !== 'number' && def.type !== 'numberList') continue;
    assert.equal(def.unit === undefined, UNITLESS.has(def.path), `${def.path}: unidad «${def.unit ?? ''}»`);
    if (/USD\b/.test(def.path) || /\(USD/.test(def.label)) assert.equal(fieldCurrency(def.path), 'USD', `${def.path} es un monto en US$`);
  }
  assert.equal(editableFieldPaths().find((p) => p.path === 'rates.energyCostPerKWh')?.unit, 'US$/kWh', 'también en las rutas que se piden con includeEditablePaths');
  // Sin opciones, el resumen de rutas va sin unidades; la declaración de edit_proposal lleva las de los montos (US$, RD$).
  assert.doesNotMatch(editablePathsDigest(), /\(/);
  assert.match(editablePathsDigest({ units: 'money' }), /energyCostPerKWh \(US\$\/kWh\).*installationUnitPriceUSD \(US\$\/kWp\)/);
  assert.doesNotMatch(editablePathsDigest({ units: 'money' }), /targetCoveragePct \(%\)/);
  assert.match(editablePathsDigest({ units: 'all' }), /targetCoveragePct \(%\)/);
  const editDeclaration = listAssistantToolset().find((d) => d.name === 'edit_proposal')!;
  assert.ok(JSON.stringify(editDeclaration).includes(editablePathsDigest({ units: 'money' })), 'la declaración lleva el resumen de rutas con la unidad de cada monto');
  console.log(`Resumen de rutas: ${editablePathsDigest().length} bytes; con unidades de dinero ${editablePathsDigest({ units: 'money' }).length}; con todas ${editablePathsDigest({ units: 'all' }).length}.`);
});

await section('AssistantSalesFixes', async () => {
  const s = () => useSimulationStore.getState();
  let seq = 0;
  const run = (name: string, args: Record<string, unknown>) => executeAssistantToolset({ name, args }, { source: 'app-assistant', owner: assistantOwner(), turnId: 'turn-sales', callId: `c${seq++}` });
  const metrics = (value: unknown) => (value as { complete: true; metrics: { contractPriceUSD: number } }).metrics;
  // ── 1. Vista previa: la cifra es la que sale al aplicar, y no queda rastro ──────────────────────────────────────────────
  const OPS: Record<string, unknown>[][] = [
    [{ op: 'set', path: 'specs.panels[0].count', valueJson: '20' }], [{ op: 'set_margin_pct', pct: 25 }], [{ op: 'set_storage', enabled: true, count: 2 }],
    [{ op: 'upsert_discount', description: 'Cierre', discountType: 'fixed', value: 400 }, { op: 'set', path: 'specs.panels[0].unitPriceUSD', valueJson: '80' }],
  ];
  for (const appAssistantProfile of ['live-edit', 'confirm', 'confirm-manual-prices'] as const) {
    for (const ops of OPS) {
      resetEvalStore({ patch: { agentPolicy: { ...DEFAULT_AGENT_POLICY, appAssistantProfile } } });
      const proposalId = await seedFreshProposal();
      const before = JSON.stringify(projectOf(proposalId));
      const activity = s().agentActivity.length;
      const undo = JSON.stringify(s().undoHistory);
      const preview = await run('edit_proposal', { proposalId, ops, previewOnly: true });
      assert.equal(preview.status, 'ok', preview.error?.message);
      assert.equal(JSON.stringify(projectOf(proposalId)), before, 'la propuesta no cambia');
      assert.equal(s().agentActivity.length, activity, 'sin actividad');
      assert.equal(s().pendingAgentActions.length, 0, 'sin nada por confirmar');
      assert.equal(JSON.stringify(s().undoHistory), undo, 'sin paso de deshacer');
      assert.ok(preview.changes.length > 0, 'con el diff');
      assert.deepEqual(preview.results.before, engineResults(projectOf(proposalId)), 'el antes es la propuesta');
      assert.equal((preview.data as { applied: boolean }).applied, false);
      assert.match((preview.data as { note: string }).note, /NO se escribió nada/);
      assert.equal(changeCardInputFromResponse(preview), null, 'sin tarjeta de «Cambios aplicados»');
      resetEvalStore();
      const twin = await seedFreshProposal();
      const done = await run('edit_proposal', { proposalId: twin, ops });
      assert.equal(done.status, 'applied', done.error?.message);
      assert.notEqual(metrics(done.results.after).contractPriceUSD, metrics(preview.results.before).contractPriceUSD);
      assert.deepEqual(preview.results.after, done.results.after, 'la vista previa es el resultado de aplicarlo');
    }
  }
  {
    // Los errores son los de siempre, y `previewOnly: false` escribe como siempre.
    resetEvalStore();
    const proposalId = await seedFreshProposal();
    assert.equal((await run('edit_proposal', { proposalId, previewOnly: true, ops: [{ op: 'set', path: 'rates.targetCoveragePct', valueJson: '9000' }] })).status, 'error');
    assert.equal((await run('edit_proposal', { proposalId, previewOnly: false, ops: OPS[1] })).status, 'applied');
  }
  {
    // Una vista previa incompleta no deja «falta…» en el resumen del turno: la propuesta real sigue completa.
    resetEvalStore();
    const proposalId = await seedFreshProposal();
    const llm = new ScriptedLlm([
      { functionCalls: [{ id: 'p', name: 'edit_proposal', args: { proposalId, previewOnly: true, ops: [{ op: 'select_equipment', equipment: 'panel', catalogItemId: 'eq-mod-cs-600' }] } }] },
      { text: 'Con ese panel faltaría su precio.' },
    ]);
    const session = newEvalSession(llm);
    await session.send('¿y si le pongo el de 600?');
    const last = session.getState().messages.at(-1)!;
    assert.ok(last.role === 'assistant');
    assert.deepEqual(last.turn.summary?.missing ?? [], [], 'nada pendiente por una pregunta');
    assert.equal(last.changeCards?.length ?? 0, 0);
  }
  // ── 2. La tasa efectiva de la propuesta va en su estado ─────────────────────────────────────────────────────────────────
  {
    resetEvalStore();
    const proposalId = await seedFreshProposal();
    const project = projectOf(proposalId);
    assert.equal(proposalStateSummary({ ...project, specs: { ...project.specs, dopExchangeRate: 62.35 } }).pricing.dopExchangeRate, 62.35);
    const state = await run('get_proposal_state', { proposalId });
    assert.equal(state.proposal!.pricing.dopExchangeRate, project.specs.dopExchangeRate);
  }
  // ── 3. LECTOR: puede preguntar, no puede escribir, y el motivo es el suyo ───────────────────────────────────────────────
  {
    resetEvalStore();
    const proposalId = await seedFreshProposal();
    enterSyntheticOrganization('LECTOR');
    const before = JSON.stringify(projectOf(proposalId));
    for (const call of [['edit_proposal', { proposalId, ops: OPS[1] }], ['undo_change', { proposalId }]] as const) {
      const denied = await run(call[0], call[1]);
      assert.equal(denied.status, 'error');
      assert.equal(denied.error!.code, 'module_forbidden');
      assert.match(denied.error!.message, /no tiene acceso de «Editar» en Propuestas/);
      assert.doesNotMatch(denied.error!.message, /papelera|conflicto/);
    }
    const asked = await run('edit_proposal', { proposalId, ops: OPS[1], previewOnly: true });
    assert.equal(asked.status, 'ok', asked.error?.message);
    assert.equal(JSON.stringify(projectOf(proposalId)), before);
    // Con rol de escritura, una propuesta en conflicto conserva su motivo.
    enterSyntheticOrganization('EDITOR');
    useSimulationStore.setState((state) => ({ projects: state.projects.map((p) => ({ ...p, syncStatus: 'conflict' as const })) }));
    assert.match((await run('edit_proposal', { proposalId, ops: OPS[1] })).error!.message, /conflictos pendientes/);
  }
  // ── 4. Un PDF que falla da su motivo; solo se habla de anexos si faltan ─────────────────────────────────────────────────
  {
    resetEvalStore();
    const proposalId = await seedFreshProposal();
    const deliver = async (renderProposalPdf: Parameters<typeof setAssistantToolPorts>[0]['renderProposalPdf']) => {
      setAssistantToolPorts({ renderProposalPdf });
      return (await run('get_proposal_deliverables', { proposalId, include: ['pdf'] })).data as { complete: boolean; pdf: { ready: boolean; reason?: string }; note: string };
    };
    const failed = await deliver(async () => { throw new Error('No se pudo rasterizar la página 3.'); });
    assert.deepEqual([failed.complete, failed.pdf.ready, failed.pdf.reason], [false, false, 'No se pudo rasterizar la página 3.']);
    assert.doesNotMatch(failed.note, /anexo/, 'no atribuye el fallo a unos anexos que no faltan');
    assert.match(failed.note, /no se generó/i);
    const meta = { bytes: new Uint8Array(8), fileName: 'p.pdf', pageCount: 6, annexCount: 0 };
    assert.match((await deliver(async () => ({ ...meta, missingAnnexes: ['Ficha.pdf'] }))).note, /faltan anexos/, 'si faltan, lo sigue diciendo');
    assert.match((await deliver(async () => ({ ...meta, missingAnnexes: [] }))).note, /se descarga desde su tarjeta/);
  }
});

await section('AssistantCatalogAlternative', async () => {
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
    appAssistantEnabled: true, workspaceScope: 'local', projects: [structuredClone(base)], activeProjectId: '', activeView: 'dashboard', equipmentCatalog: structuredClone(catalog),
    deletedEquipmentIds: [], equipmentConflicts: {}, sessionGeneration: 0, defaultSimulationSettings: DEFAULT_SIMULATION_SETTINGS,
    localFeatureSettings: { ...DEFAULT_FEATURE_SETTINGS }, agentPolicy: DEFAULT_AGENT_POLICY, agentActivity: [], pendingAgentActions: [], undoHistory: EMPTY_UNDO_HISTORY,
    canUndo: false, canRedo: false, geminiApiKey: 'synthetic-key', geminiModel: 'gemini-4-hydrogen',
    syncSettings: { ...s().syncSettings, currentUser: null, authToken: null, autoSyncEnabled: false }, ...patch,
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
      { functionCalls: [{ id: 'a', name: 'suggest_equipment_alternative', args: suggestion }] }, { text: 'Ese inversor no está en el catálogo; te propongo otro, confírmalo.' },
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
});

await section('CoverageAndRelativeEdits', async () => {
  let seq = 0;
  const call = async (name: string, args: Record<string, unknown>) =>
    await executeAssistantToolset({ name, args }, { source: 'app-assistant', owner: assistantOwner(), turnId: 't', callId: `c${++seq}` }) as any;
  const edit = (proposalId: string, ops: Record<string, unknown>[], extra: Record<string, unknown> = {}) => call('edit_proposal', { proposalId, ops, ...extra });
  const fresh = async (change: (p: ProjectSimulation) => ProjectSimulation = (p) => p) => {
    resetEvalStore();
    const id = await seedFreshProposal();
    store.setState((s) => ({ projects: s.projects.map((p) => (p.id === id ? change(structuredClone(p)) : p)) }));
    return id;
  };
  const withPanels = (count: number, auto = false) => (p: ProjectSimulation): ProjectSimulation => ({ ...p, specs: { ...p.specs, autoCalculatePanels: auto, panels: p.specs.panels!.map((g) => ({ ...g, count })) } });
  const real = (p: ProjectSimulation) => { const r = engineResults(p); assert.ok(r.complete); return Math.round(r.metrics.energyCoveragePct * 10) / 10; };
  const count = (id: string) => projectOf(id).specs.panels![0].count;
  // ── Paneles a mano: objetivo sí, paneles no, y la oferta exacta ─────────────────────────────────────────────────────────────
  for (const op of [{ op: 'set_coverage', pct: 90 }, { op: 'set', path: 'rates.targetCoveragePct', valueJson: '90' }]) {
    const id = await fresh(withPanels(7));
    const r = await edit(id, [op]);
    assert.equal(r.status, 'applied', JSON.stringify(r.error));
    assert.equal(projectOf(id).rates.targetCoveragePct, 90);
    assert.equal(count(id), 7, 'los paneles puestos a mano no se tocan');
    const c = r.data.coverage;
    assert.equal(c.targetCoveragePct, 90);
    assert.equal(c.realCoveragePct, real(projectOf(id)), 'la real es la del motor');
    assert.equal(c.panelsSetByHand, true);
    const offered = withPanels(c.ifPanelsResized.panelCount)(structuredClone(projectOf(id)));
    assert.equal(c.ifPanelsResized.realCoveragePct, real(offered), 'la cobertura ofrecida es la que daría el motor con esa cantidad');
    assert.match(c.question, new RegExp(`${c.ifPanelsResized.panelCount} paneles`));
    assert.equal((c.question.match(/\?/g) ?? []).length, 1, 'UNA pregunta');
    assert.doesNotMatch(c.question, /a mano/, 'una propuesta recién dimensionada por la app también nace con paneles fijos');
    assert.deepEqual([r.proposal.coverage.targetCoveragePct, r.proposal.coverage.realCoveragePct], [90, c.realCoveragePct], 'el resumen de la propuesta lleva las dos');
    // Aceptar la oferta da exactamente lo ofrecido.
    const yes = await edit(id, [{ op: 'set_coverage', pct: 90, resizePanels: true }]);
    assert.equal(count(id), c.ifPanelsResized.panelCount);
    assert.equal(yes.data.coverage.realCoveragePct, c.ifPanelsResized.realCoveragePct);
    assert.equal(yes.data.coverage.question, undefined, 'ya ajustado, no pregunta nada');
  }
  // Los resultados traen el crédito de la Ley 57-07 del motor: el monto, lo que toca cada año y en cuántos (QA con Claude, 2026-12-07).
  {
    const id = await fresh((p) => ({ ...p, financials: { ...p.financials, applyLey5707: true } }));
    const credit = calculateProjectFinancialSummary(projectOf(id), 'legacy').ley5707CreditUSD;
    assert.ok(credit > 0);
    const creditOf = (results: any) => results.metrics?.ley5707Credit;
    assert.deepEqual(creditOf(engineResults(projectOf(id))), { totalUSD: credit, perYearUSD: Math.round(credit / 3 * 100) / 100, years: 3 });
    // En una vista previa, el de antes y el de después: nunca el actual como si fuera el de «¿y si…?».
    const preview = await edit(id, [{ op: 'set', path: 'specs.panels[0].count', valueJson: '40' }], { previewOnly: true });
    const { before, after } = preview.results;
    assert.equal(creditOf(before).totalUSD, credit);
    assert.equal(creditOf(after).totalUSD, Math.round((after.metrics.contractPriceUSD - after.metrics.netInvestmentUSD) * 100) / 100);
    assert.ok(creditOf(after).totalUSD > credit);
    const off = { ...projectOf(id), financials: { ...projectOf(id).financials, applyLey5707: false } };
    assert.equal(creditOf(engineResults(off)), undefined, 'sin la ley, no hay crédito');
    const incomplete = { ...projectOf(id), specs: { ...projectOf(id).specs, panels: projectOf(id).specs.panels!.map((g) => ({ ...g, unitPriceUSD: undefined })) } };
    assert.equal(creditOf(engineResults(incomplete)), undefined, 'incompleta: ninguna cifra');
  }
  // Repetir el mismo objetivo tampoco toca los paneles y vuelve a dar las cifras (no un «sin cambios» mudo).
  {
    const id = await fresh(withPanels(7));
    await edit(id, [{ op: 'set_coverage', pct: 90 }]);
    const again = await edit(id, [{ op: 'set_coverage', pct: 90 }]);
    assert.equal(again.status, 'ok');
    assert.ok(again.data.coverage.ifPanelsResized && again.data.coverage.question);
    assert.equal(count(id), 7);
  }
  // Los paneles puestos a mano ya son los del objetivo: no hay nada que ajustar y el resultado lo dice (el modelo lo preguntaba).
  {
    const id = await fresh(withPanels(13));
    const r = await edit(id, [{ op: 'set_coverage', pct: 90 }]);
    assert.equal(r.data.coverage.ifPanelsResized, undefined);
    assert.equal(r.data.coverage.question, undefined);
    assert.match(r.data.coverage.note, /13 paneles ya son los .*no preguntes/);
  }
  // ── Cálculo automático: objetivo y paneles ──────────────────────────────────────────────────────────────────────────────────
  {
    const id = await fresh(withPanels(14, true));
    const r = await edit(id, [{ op: 'set_coverage', pct: 130 }]);
    assert.equal(projectOf(id).specs.autoCalculatePanels, true, 'sigue en automático');
    assert.notEqual(count(id), 14);
    assert.equal(r.data.coverage.panelsSetByHand, false);
    assert.equal(r.data.coverage.question, undefined);
    assert.equal(r.data.coverage.realCoveragePct, real(projectOf(id)));
  }
  // Una cantidad explícita en el mismo lote es la respuesta a la pregunta: no se pregunta; con «ajusta» a la vez, es contradictorio.
  {
    const id = await fresh(withPanels(7));
    const r = await edit(id, [{ op: 'set', path: 'specs.panels[0].count', valueJson: '9' }, { op: 'set_coverage', pct: 90 }]);
    assert.equal(count(id), 9);
    assert.equal(r.data.coverage.question, undefined);
    const both = await edit(id, [{ op: 'set', path: 'specs.panels[0].count', valueJson: '11' }, { op: 'set_coverage', pct: 90, resizePanels: true }]);
    assert.equal(both.status, 'error');
    assert.equal(count(id), 9, 'todo o nada');
  }
  // «Ajusta» dimensiona con el consumo y la provincia del propio lote, en cualquier orden.
  {
    const ops = [{ op: 'set_coverage', pct: 90, resizePanels: true }, { op: 'set_consumption', averageMonthlyKWh: 3000 }];
    const a = await fresh(withPanels(7)); await edit(a, ops); const counted = count(a);
    const b = await fresh(withPanels(7)); await edit(b, [...ops].reverse());
    assert.equal(counted, count(b));
    assert.ok(counted > 20, `dimensiona para 3.000 kWh (${counted})`);
  }
  // El inversor queda corto: el aviso cuenta TODOS los paneles (dos grupos) y es para el usuario, sin órdenes al modelo.
  {
    const id = await fresh((p) => { const q = withPanels(1)(p); return { ...q, specs: { ...q.specs, panels: [q.specs.panels![0], { ...q.specs.panels![0], count: 30 }] } }; });
    const r = await edit(id, [{ op: 'set_consumption', averageMonthlyKWh: 6000 }, { op: 'set_coverage', pct: 90, resizePanels: true }]);
    const total = projectOf(id).specs.panels!.reduce((sum, g) => sum + g.count, 0);
    const warning = r.warnings.find((w: string) => /queda corto/.test(w));
    assert.match(warning ?? '', new RegExp(`queda corto para ${total} paneles`), JSON.stringify(r.warnings));
    assert.doesNotMatch(warning, /dilo/);
  }
  // resizePanels sin que el usuario hable de los paneles ni conteste a esa pregunta no los toca (Haiku y Sonnet 5.5 lo ponían solos).
  {
    const ops = [{ op: 'set_coverage', pct: 90, resizePanels: true }, { op: 'set_storage', enabled: true }];
    const say = async (userText: string, previousReply = '', auto = false, extra: Record<string, unknown> = {}) => {
      const id = await fresh(withPanels(7, auto));
      const r = await executeAssistantToolset({ name: 'edit_proposal', args: { proposalId: id, ops, ...extra } }, { source: 'app-assistant', owner: assistantOwner(), turnId: 't', callId: `c${++seq}`, userText, previousReply }) as any;
      return { r, count: count(id), project: projectOf(id) };
    };
    const offer = 'Objetivo 90 %; siguen los 7 paneles y la cobertura real es 52 %. ¿Los ajusto a 13 paneles (cobertura real 97.1 %)?';
    for (const [text, reply] of [['sube la cobertura al 90 % y ponle baterías', ''], ['sí', 'Listo.'], ['sí', 'La propuesta tiene 7 paneles. ¿Le pongo baterías?'], ['ahora la cobertura al 90', offer], ['sí, pero la cobertura al 80', offer], ['sí, con cobertura de 120', offer], ['sí, sube más la cobertura', offer], ['si la cobertura no alcanza, avísame', offer]]) {
      const { r, count: panels, project } = await say(text, reply);
      assert.equal(r.status, 'applied', JSON.stringify(r.error));
      assert.deepEqual([panels, project.rates.targetCoveragePct, project.specs.hasBattery], [7, 90, true], `«${text}»: lo demás se aplica`);
      assert.match(r.data.coverage.question, /¿Los ajusto a/, 'y vuelve la pregunta');
    }
    for (const [text, reply] of [['ajústalos para cubrir el 90', ''], ['pon los PANELES que hagan falta para 90', ''], ['dimensiónalo al 90', ''], ['sí', offer], ['dale', offer], ['sí, para cubrir el 90 %', offer], ['Sí, con esa cobertura', offer], ['ok, con la cobertura de 97,1 %', offer]]) assert.ok((await say(text, reply)).count > 7, `«${text}» los ajusta`);
    assert.ok((await say('cobertura al 90', '', true)).count > 7, 'con el cálculo automático se recalculan siempre');
  }
  // Fuera de rango: error, nada escrito.
  {
    const id = await fresh(withPanels(7));
    const before = sectionsOf(projectOf(id));
    assert.equal((await edit(id, [{ op: 'set_coverage', pct: 900 }])).status, 'error');
    assert.equal((await edit(id, [{ op: 'set_coverage' }])).status, 'error');
    assert.equal(sectionsOf(projectOf(id)), before);
  }
  // size_system con una cobertura escribe también el objetivo, y dice que aplicarlo cambia los paneles puestos a mano.
  {
    const id = await fresh(withPanels(7));
    const sized = await call('size_system', { proposalId: id, coveragePct: 90 });
    assert.equal(count(id), 7);
    assert.equal(sized.data.coverage.targetCoveragePct, 90);
    assert.match(sized.data.next, /no se recalculan solos/);
    await edit(id, sized.data.ops);
    assert.equal(projectOf(id).rates.targetCoveragePct, 90);
    assert.equal(count(id), sized.data.panels.count);
    assert.equal(real(projectOf(id)), sized.data.coverage.realCoveragePct);
  }
  // get_proposal_state: las dos cifras, con su nombre. Incompleta: la real es null (nunca una cifra).
  {
    const id = await fresh(withPanels(9));
    const r = await call('get_proposal_state', { proposalId: id });
    assert.equal(r.proposal.coverage.realCoveragePct, real(projectOf(id)));
    assert.equal(r.proposal.coverage.targetCoveragePct, 95, 'la de Ajustes');
    store.setState((s) => ({ projects: s.projects.map((p) => ({ ...p, specs: { ...p.specs, panels: p.specs.panels!.map((g) => ({ ...g, unitPriceUSD: undefined, priceSource: undefined })) } as never })) }));
    assert.equal((await call('get_proposal_state', { proposalId: id })).proposal.coverage.realCoveragePct, null);
  }
  // Nacer con objetivo: la fábrica dimensiona para él; sin él, el de Ajustes.
  {
    const build = (targetCoveragePct?: number) => createNewProposal({
      source: 'assistant', defaults: DEFAULT_SIMULATION_SETTINGS, catalog: offerCatalog(), identity: { id: 'x', now: '2026-12-06T00:00:00.000Z', sequence: { projectId: 'P', quoteNumber: 'Q' } },
      monthlyConsumption: Array(12).fill(2000), ...(targetCoveragePct ? { targetCoveragePct } : {}),
    });
    assert.equal(build(60).rates.targetCoveragePct, 60);
    assert.ok(build(60).specs.panels![0].count < build().specs.panels![0].count);
    resetEvalStore();
    const created = await call('create_proposal', { averageMonthlyKWh: 2000, targetCoveragePct: 60 });
    assert.equal(projectOf(created.proposalId).specs.panels![0].count, build(60).specs.panels![0].count);
    assert.equal(created.data.coverage.targetCoveragePct, 60);
    assert.equal(created.data.coverage.realCoveragePct, real(projectOf(created.proposalId)));
  }
  // ── Cambios relativos ───────────────────────────────────────────────────────────────────────────────────────────────────────
  const MONTHS = [1310, 1290, 1420, 1500, 1610, 1740, 1820, 1850, 1700, 1560, 1400, 1330];
  const months = (p: ProjectSimulation): ProjectSimulation => ({ ...p, consumptionEstimate: undefined, monthlyConsumption: MONTHS });
  for (const [args, expected] of [
    [{ delta: -500 }, MONTHS.map((v) => v - 500)], [{ delta: 200 }, MONTHS.map((v) => v + 200)], [{ deltaPct: 10 }, MONTHS.map((v) => Math.round(v * 110) / 100)], [{ deltaPct: -15 }, MONTHS.map((v) => Math.round(v * 85) / 100)],
  ] as const) {
    const id = await fresh(months);
    const r = await edit(id, [{ op: 'adjust', what: 'consumption', ...args }]);
    assert.equal(r.status, 'applied', JSON.stringify(r.error));
    assert.deepEqual(projectOf(id).monthlyConsumption, expected);
  }
  {
    const id = await fresh((p) => withPanels(17)({ ...p, specs: { ...p.specs, saleMarginMultiplier: 1.37 } }));
    await edit(id, [{ op: 'adjust', what: 'margin', delta: -7 }, { op: 'adjust', what: 'panels', delta: 4 }]);
    assert.equal(projectOf(id).specs.saleMarginMultiplier, 1.3);
    assert.equal(count(id), 21);
    await edit(id, [{ op: 'adjust', what: 'panels', deltaPct: 10 }, { op: 'adjust', what: 'coverage', delta: -5 }]);
    assert.equal(count(id), 23, '21 + 10 % = 23,1 → 23 paneles enteros');
    assert.equal(projectOf(id).rates.targetCoveragePct, 90);
    // En orden dentro del lote: cada paso parte de lo que dejó el anterior.
    await edit(id, [{ op: 'set_margin_pct', pct: 30 }, { op: 'adjust', what: 'margin', delta: 5 }, { op: 'set_consumption', averageMonthlyKWh: 1000 }, { op: 'adjust', what: 'consumption', deltaPct: 10 }, { op: 'adjust', what: 'consumption', delta: 50 }]);
    assert.equal(projectOf(id).specs.saleMarginMultiplier, 1.35);
    assert.ok(projectOf(id).monthlyConsumption.every((v) => v === 1150), String(projectOf(id).monthlyConsumption[0]));
    await edit(id, [{ op: 'set', path: 'specs.panels[0].count', valueJson: '10' }, { op: 'adjust', what: 'panels', delta: 2 }]);
    assert.equal(count(id), 12);
  }
  // Lo imposible se rechaza entero y dice el valor actual; nunca se recorta a 0 ni se toma el número como absoluto.
  {
    const id = await fresh((p) => withPanels(5)(months(p)));
    const before = sectionsOf(projectOf(id));
    for (const [op, message] of [
      [{ what: 'consumption', delta: -1300 }, /1.?290/], [{ what: 'consumption', deltaPct: -100 }, /consumo/i], [{ what: 'panels', delta: -5 }, /5 paneles/], [{ what: 'margin', delta: -90 }, /40/],
      [{ what: 'margin', deltaPct: 10 }, /puntos/], [{ what: 'consumption' }, /delta/], [{ what: 'consumption', delta: 1, deltaPct: 1 }, /delta/], [{ delta: 5 }, /what/],
    ] as const) {
      const r = await edit(id, [{ op: 'adjust', ...op }]);
      assert.equal(r.status, 'error', JSON.stringify(op));
      assert.match(r.error.message, message);
    }
    assert.equal(sectionsOf(projectOf(id)), before);
  }
  // Sobre el consumo estimado de fábrica se calcula, pero se avisa de que la base no era un dato del cliente.
  {
    const id = await fresh();
    const r = await edit(id, [{ op: 'adjust', what: 'consumption', delta: -500 }]);
    assert.ok(projectOf(id).monthlyConsumption.every((v) => v === 500));
    assert.match(r.warnings.join(' '), /estimado/);
    // Sigue siendo una estimación en las consultas posteriores, también tras otro ajuste y al deshacer.
    assert.equal(isConsumptionEstimated(projectOf(id)), true);
    await edit(id, [{ op: 'adjust', what: 'consumption', deltaPct: 10 }]);
    const state = await call('get_proposal_state', { proposalId: id });
    assert.match(state.warnings.join(' '), /Consumo estimado: 550 kWh/);
    store.setState({ activeProjectId: id });
    store.getState().undo();
    assert.equal(isConsumptionEstimated(projectOf(id)), true);
    // Un consumo indicado deja de ser estimado, aunque el mismo lote lo ajuste después.
    await edit(id, [{ op: 'set_consumption', averageMonthlyKWh: 800 }]);
    assert.equal(isConsumptionEstimated(projectOf(id)), false);
    await edit(id, [{ op: 'adjust', what: 'consumption', delta: 50 }]);
    assert.equal(isConsumptionEstimated(projectOf(id)), false);
  }
  {
    const id = await fresh();
    await edit(id, [{ op: 'set_consumption', averageMonthlyKWh: 800 }, { op: 'adjust', what: 'consumption', delta: 50 }]);
    assert.deepEqual([projectOf(id).monthlyConsumption[0], isConsumptionEstimated(projectOf(id))], [850, false]);
  }
  // Auditoría de Sol (2026-12-06): un dato indicado no vuelve a ser estimado por coincidir con un ajuste anterior; deshacer recupera la
  // marca a cualquier profundidad del diario, y también desde la tarjeta del asistente.
  {
    const id = await fresh();
    store.setState({ activeProjectId: id });
    const estimated = () => [projectOf(id).monthlyConsumption[0], isConsumptionEstimated(projectOf(id))];
    await edit(id, [{ op: 'adjust', what: 'consumption', delta: 200 }]);
    assert.deepEqual(estimated(), [1200, true]);
    await edit(id, [{ op: 'set_consumption', averageMonthlyKWh: 1300 }]);
    await edit(id, [{ op: 'set_consumption', averageMonthlyKWh: 1200 }]);
    assert.deepEqual(estimated(), [1200, false], 'lo indicó el usuario');
    for (const expected of [[1300, false], [1200, true], [1000, true]]) { store.getState().undo(); assert.deepEqual(estimated(), expected); }
    for (const expected of [[1200, true], [1300, false], [1200, false]]) { store.getState().redo(); assert.deepEqual(estimated(), expected); }
    // Igual desde el dock.
    for (let i = 0; i < 3; i++) store.getState().undo();
    await edit(id, [{ op: 'adjust', what: 'consumption', delta: 200 }]);
    store.getState().updateAllMonthlyConsumption(1300);
    store.getState().updateAllMonthlyConsumption(1200);
    assert.deepEqual(estimated(), [1200, false]);
  }
  {
    const id = await fresh();
    store.setState({ activeProjectId: id });
    for (let i = 0; i < 21; i++) await edit(id, [{ op: 'adjust', what: 'consumption', delta: 10 }]);
    for (let i = 0; i < 20; i++) store.getState().undo();
    assert.deepEqual([projectOf(id).monthlyConsumption[0], isConsumptionEstimated(projectOf(id))], [1010, true]);
  }
  {
    const id = await fresh();
    await edit(id, [{ op: 'adjust', what: 'consumption', delta: 200 }]);
    await edit(id, [{ op: 'set_consumption', averageMonthlyKWh: 900 }]);
    const undone = store.getState().undoAgentActivity(store.getState().agentActivity[0].id);
    assert.equal(undone.success, true, undone.error);
    assert.deepEqual([projectOf(id).monthlyConsumption[0], isConsumptionEstimated(projectOf(id))], [1200, true], 'deshacer desde la tarjeta');
  }
  // Margen relativo es un lote de precios, como set_margin_pct; el consumo no.
  assert.equal(operationsTouchPricing([{ op: 'adjust', what: 'margin', delta: 5 }]), true);
  assert.equal(operationsTouchPricing([{ op: 'adjust', what: 'consumption', delta: 5 }]), false);
});

await section('AssistantModulePermissions', async () => {
  // P6 (ADR 0016): el conjunto se ofrece por módulo y nivel de la cuenta; al ejecutar se vuelve a comprobar, y sobre la
  // propuesta concreta decide `authorizeProposal` (papelera y bloqueo) con su código y su mensaje.
  let seq = 0;
  const run = (name: string, args: Record<string, unknown>) => executeAssistantToolset({ name, args }, { source: 'app-assistant', owner: assistantOwner(), turnId: 'turn-perm', callId: `perm-${++seq}` });
  const names = () => listAssistantToolset().map((d) => d.name);
  const kindOf = (name: string) => appAssistantToolDefinitions().find((d) => d.name === name)!.kind;
  const as = (role: string, permissions?: Partial<ModulePermissions>) => {
    enterSyntheticOrganization('EDITOR');
    store.setState((st) => ({ syncSettings: { ...st.syncSettings, currentUser: { ...st.syncSettings.currentUser!, role, ...(permissions ? { permissions: { ...ROLE_MODULE_DEFAULTS.EDITOR, ...permissions } } : {}) } as never } }));
  };
  // ── 0. Cobertura: cada herramienta del conjunto tiene requisito, del mapa compartido o del de cliente (sin solaparse) ─
  for (const name of APP_ASSISTANT_TOOLSET) assert.ok(assistantToolPermission(name), `${name} sin requisito de permisos`);
  for (const [name, entry] of Object.entries(APP_ASSISTANT_TOOL_PERMISSIONS)) {
    assert.equal(agentToolPermission(name), undefined, `${name} ya está en el mapa compartido`);
    assert.ok((APP_ASSISTANT_TOOLSET as readonly string[]).includes(name), `${name} no está en el conjunto`);
    // Lectura pide Ver; lo demás, Editar. Excepción: edit_proposal también es la vista previa de una cuenta que solo consulta.
    if (name !== 'edit_proposal') assert.equal(entry.level, kindOf(name) === 'read' ? 'view' : 'edit', `${name}: nivel según su tipo`);
  }
  // ── 1. Sin cuenta (modo local) y EDITOR/ADMIN: el conjunto entero, como antes ──────────────────────────────────────────
  resetEvalStore();
  assert.deepEqual(names(), [...APP_ASSISTANT_TOOLSET]);
  for (const role of ['EDITOR', 'ADMIN']) { as(role); assert.deepEqual(names(), [...APP_ASSISTANT_TOOLSET], role); }
  // ── 2. CATALOGO: solo catálogo y tarifas (y lo que no es de ningún módulo) ──────────────────────────────────────────────
  resetEvalStore();
  const proposalId = await seedFreshProposal();
  as('CATALOGO');
  const catalogOnly = names();
  for (const name of catalogOnly) assert.ok(['catalog', 'tariffs', null].includes(assistantToolPermission(name)!.module), `CATALOGO no ve ${name}`);
  for (const name of ['search_equipment', 'list_supplier_offers', 'get_tariffs', 'scan_document', 'apply_scan_draft']) assert.ok(catalogOnly.includes(name), `CATALOGO ve ${name}`);
  for (const name of ['search_projects', 'get_proposal_state', 'create_proposal', 'edit_proposal', 'search_clients', 'link_proposal_to_client', 'publish_proposal_link'])
    assert.ok(!catalogOnly.includes(name), `CATALOGO no ve ${name}`);
  const forbidden = await run('get_proposal_state', { proposalId });
  assert.equal(forbidden.status, 'error');
  assert.equal(forbidden.error?.code, 'module_forbidden');
  assert.match(forbidden.error!.message, /Propuestas/);
  assert.equal((await run('search_projects', {})).error?.code, 'module_forbidden');
  assert.equal((await run('get_tariffs', {})).status, 'ok', 'tarifas sí');
  // Navegar: solo vistas de sus módulos; la declaración ya no ofrece las demás.
  const navigation = listAssistantToolset().find((d) => d.name === 'navigate_app_view')!;
  const views = (navigation.inputSchema.properties!.view as { enum: string[] }).enum;
  assert.ok(!views.includes('dashboard') && !views.includes('quotations-hub') && !views.includes('clients-hub') && !views.includes('trash'), views.join(','));
  assert.ok(views.includes('settings'));
  const refused = await run('navigate_app_view', { view: 'dashboard' });
  assert.equal(refused.error?.code, 'module_forbidden');
  // ── 3. LECTOR: sin escritura (edit_proposal queda solo para la vista previa) ───────────────────────────────────────────
  as('LECTOR');
  for (const name of names()) assert.ok(kindOf(name) === 'read' || name === 'edit_proposal', `LECTOR no ve ${name}`);
  assert.ok(names().includes('search_projects') && names().includes('get_proposal_state'));
  assert.equal((await run('edit_proposal', { proposalId, ops: [{ op: 'set_margin_pct', pct: 30 }], previewOnly: true })).status, 'ok', 'vista previa');
  const write = await run('edit_proposal', { proposalId, ops: [{ op: 'set_margin_pct', pct: 30 }] });
  assert.equal(write.error?.code, 'module_forbidden');
  assert.match(write.error!.message, /no tiene acceso de «Editar» en Propuestas/);
  // ── 4. Excepciones por cuenta: Cotizaciones y Clientes en Sin acceso ocultan lo suyo ───────────────────────────────────
  as('EDITOR', { quotations: 'none' });
  const noQuotations = listAssistantToolset().find((d) => d.name === 'navigate_app_view')!;
  const quoteViews = (noQuotations.inputSchema.properties!.view as { enum: string[] }).enum;
  assert.ok(!quoteViews.some((v) => v.startsWith('quotation')), quoteViews.join(','));
  assert.equal((await run('navigate_app_view', { view: 'quotations-hub' })).error?.code, 'module_forbidden');
  assert.match(buildSystemInstruction('app-assistant', { tools: listAssistantToolset(), permissions: { ...ROLE_MODULE_DEFAULTS.EDITOR, quotations: 'none' } }), /Sin acceso: Cotizaciones/);
  as('EDITOR', { clients: 'none' });
  assert.ok(!names().includes('search_clients') && !names().includes('link_proposal_to_client'));
  assert.ok(names().includes('edit_proposal'));
  // Lo vivo no toca la capa 1 ni cambia nada sin restricciones.
  assert.equal(buildSystemInstruction('app-assistant', { permissions: ROLE_MODULE_DEFAULTS.EDITOR }), buildSystemInstruction('app-assistant'));
  assert.ok(buildSystemInstruction('app-assistant', { permissions: ROLE_MODULE_DEFAULTS.LECTOR }).startsWith(buildSystemInstruction('mcp')));
  // Navegación pura: sin `canView` todo como antes; con él, por módulo.
  const state = { isProposalVisible: () => true, isQuotationVisible: () => true, features: { quotations: true, clientsDirectory: true } };
  assert.ok(ASSISTANT_APP_VIEWS.every((view) => resolveNavigation({ view, proposalId: 'p', quotationId: 'q' }, state).ok));
  assert.equal(resolveNavigation({ view: 'clients-hub' }, { ...state, canView: (m) => m !== 'clients' }).ok, false);
  assert.equal(resolveNavigation({ view: 'settings', settingsTab: 'equipment' }, { ...state, canView: (m) => m !== 'catalog' }).ok, false);
  // ── 5. Re-chequeo al ejecutar y al confirmar ───────────────────────────────────────────────────────────────────────────
  as('EDITOR');
  assert.ok(names().includes('set_proposal_status'));
  const queued = await run('set_proposal_status', { id: proposalId, status: 'Final' });
  assert.equal(queued.status, 'pending_confirmation');
  as('EDITOR', { proposals: 'view' });
  assert.ok(!names().includes('set_proposal_status'), 'ya no se ofrece');
  assert.equal(s().confirmAgentAction(queued.actionId!).success, false, 'al confirmar manda el permiso de ahora');
  assert.notEqual(projectOf(proposalId).status, 'Final');
  assert.equal((await run('set_document_texts', { proposalId, texts: [{ key: 'cover.title', text: 'X' }] })).error?.code, 'module_forbidden');
  // ── 6. Papelera y bloqueo: el código y el mensaje de authorizeProposal ─────────────────────────────────────────────────
  as('EDITOR');
  store.setState((st) => ({ projects: st.projects.map((p) => (p.id === proposalId ? { ...p, isDeleted: true } : p)) }));
  const trashed = await run('edit_proposal', { proposalId, ops: [{ op: 'set_margin_pct', pct: 30 }] });
  assert.equal(trashed.error?.code, 'proposal_trashed');
  assert.match(trashed.error!.message, /papelera/);
  assert.equal((await run('move_proposal_to_trash', { id: proposalId })).error?.code, 'proposal_trashed');
  store.setState((st) => ({ projects: st.projects.map((p) => (p.id === proposalId ? { ...p, isDeleted: false, lock: { lockedAt: stamp, lockedById: 'u-admin', lockedByName: 'Admin' } } : p)) }));
  const locked = await run('edit_proposal', { proposalId, ops: [{ op: 'set_margin_pct', pct: 30 }] });
  assert.equal(locked.error?.code, 'proposal_locked');
  assert.match(locked.error!.message, /bloqueada por un administrador/);
  assert.equal((await run('set_commercial_status', { id: proposalId, status: 'approved' })).status, 'pending_confirmation', 'el seguimiento comercial sigue permitido');
  as('ADMIN');
  assert.notEqual((await run('edit_proposal', { proposalId, ops: [{ op: 'set_margin_pct', pct: 30 }] })).error?.code, 'proposal_locked', 'ADMIN edita una bloqueada');
});

finish();
