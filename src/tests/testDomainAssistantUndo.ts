import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { useSimulationStore } from '../store/useSimulationStore';
import { BENCHMARK_PROJECT } from '../engine/referenceCase';
import { DEFAULT_EQUIPMENT_CATALOG } from '../data/defaultEquipmentCatalog';
import { DEFAULT_AGENT_POLICY } from '../store/slices/agentSlice';
import { executeAgentTool } from '../features/agentTools/registry';
import { applyDraftForTest } from './support/applyDraft';
import { assistantOwner } from '../features/assistant/tools';
import { normalizeProposalDraft } from '../../shared/aiProposal';
import { buildAITariffContext } from '../utils/aiTariffContext';
import { probeStore, settleUndoDebounce } from './support/storeProbe';
import { EMPTY_UNDO_HISTORY } from '../store/undo/projectUndoJournal';
import { EMPTY_HIGHLIGHTS, HIGHLIGHT_TTL_MS, activeMarks, addHighlights, dockHighlightView, nextExpiry, pruneExpired } from '../domain/dockHighlight';
import { dockHighlightStore } from '../store/dockHighlightStore';
import { assistantEditForQa } from '../features/assistantFeedback/devActions';
import { syncChangedMarks, presentInDock, collapsedInDock, type MarkRoot } from '../components/simulator/sidebar/dockHighlightDom';
import { anchorForPath, type DockSectionKey } from '../domain/fieldAnchors';
import { DEFAULT_SIMULATION_SETTINGS } from '../store/defaultSimulationSettings';
import { buildProjectFromDraft } from '../domain/proposalDraft';
import { readEquipment } from '../../shared/equipment';
import { resolveAssumptions } from '../../shared/assumptions';
import { calculateRecommendedPanelCount } from '../engine/solarEngine';
import { recommendPanelCount, annualSpecificYieldKWhPerKWp } from '../domain/sizing';
import { sizeDraftPanelsWithBasis } from '../utils/proposalDraftProject';
import type { ExtractedInvoiceData, ProjectSimulation } from '../types';
import { section, finish, resetEachSection } from './support/testKitA';

resetEachSection(useSimulationStore);

const applyTool = (call: Parameters<typeof executeAgentTool>[0], ctx: Parameters<typeof executeAgentTool>[1]) => executeAgentTool(call, ctx) as Promise<{ status: string; activityId?: string; data?: any }>;
const store = useSimulationStore;
const s = () => store.getState();

await section('AssistantUndoCharacterization', async () => {
  /** Resultado de la herramienta tal como lo leen estas suites (la unión del registro se estrecha por `status`; aquí ya se comprueba `activityId`). */
  const catalog = structuredClone(DEFAULT_EQUIPMENT_CATALOG);
  const panel = catalog.find((e) => e.type === 'panel')!;
  const inverter = catalog.find((e) => e.type === 'inverter')!;
  panel.supplierPrices = [{ id: 'sp-p', supplierName: 'QA', priceUSD: 95, stockStatus: 'in_stock', updatedAt: '2026-10-01T00:00:00.000Z' }];
  inverter.supplierPrices = [{ id: 'sp-i', supplierName: 'QA', priceUSD: 1400, stockStatus: 'in_stock', updatedAt: '2026-10-01T00:00:00.000Z' }];
  const original = { ...structuredClone(BENCHMARK_PROJECT), id: 'undo-a', syncStatus: 'local_only' as const };
  const reset = () => store.setState({
    appAssistantEnabled: true, workspaceScope: 'local', projects: [structuredClone(original)], activeProjectId: '', activeView: 'simulator',
    equipmentCatalog: structuredClone(catalog), deletedEquipmentIds: [], equipmentConflicts: {}, sessionGeneration: 0,
    agentPolicy: DEFAULT_AGENT_POLICY, agentActivity: [], pendingAgentActions: [], undoHistory: EMPTY_UNDO_HISTORY, canUndo: false, canRedo: false,
    syncSettings: { ...store.getState().syncSettings, currentUser: null, authToken: null, autoSyncEnabled: false },
  });
  const coverageEdit = (value: number) => ({ name: 'propose_project_update', args: { id: original.id, title: `Cobertura ${value}`, edits: [{ section: 'rates', field: 'targetCoveragePct', valueJson: String(value) }] } });
  const ctx = () => ({ source: 'app-assistant' as const, owner: assistantOwner() });
  const coverageOf = (id: string) => s().projects.find((p) => p.id === id)!.rates.targetCoveragePct;
  const nameOf = (id: string) => s().projects.find((p) => p.id === id)!.client.name;
  /** Pasos de Ctrl+Z que tiene el diario de la propuesta (sin contar la base). */
  const undoSteps = (id: string) => s().undoHistory.journals[id]?.undo.length ?? 0;
  // ── (a) Deshacer la actividad del agente tras una edición manual intermedia ────────────────────────────────────────────────
  reset();
  s().setActiveProject(original.id, 'simulator');
  const agent = await applyTool(coverageEdit(90), ctx());
  assert(agent.activityId, 'el borrador del asistente se aplica en vivo y queda en la actividad');
  assert.equal(coverageOf(original.id), 90);
  await settleUndoDebounce();
  // El usuario edita a mano OTRA sección distinta de la que tocó el agente (cliente): la huella cubre las seis secciones.
  const personBefore = s().getActiveProject().client.contactPerson;
  s().updateClient({ contactPerson: 'Ing. Manual' });
  await settleUndoDebounce();
  const probe = probeStore(store, original.id);
  const refused = s().undoAgentActivity(agent.activityId!);
  assert.equal(refused.success, false);
  assert.match(refused.error || '', /cambió después; usa el historial de versiones/);
  assert.deepEqual(probe.writes, [], 'un deshacer rechazado no escribe nada');
  assert.equal(coverageOf(original.id), 90, 'la edición del agente sigue ahí');
  assert.equal(s().getActiveProject().client.contactPerson, 'Ing. Manual', 'y la manual también');
  assert.equal(s().agentActivity.find((e) => e.id === agent.activityId)?.status, 'applied', 'la entrada no pasa a «undone»: sigue pendiente de decidir');
  probe.stop();
  // Ctrl+Z revierte la edición manual (el diario tiene dos pasos sobre la base: el del agente y el manual) y entonces la huella vuelve a coincidir.
  assert.equal(undoSteps(original.id), 2);
  s().undo();
  assert.equal(s().getActiveProject().client.contactPerson, personBefore, 'la edición manual se revierte');
  assert.equal(coverageOf(original.id), 90, 'Ctrl+Z conserva la edición del agente');
  const accepted = s().undoAgentActivity(agent.activityId!);
  assert.equal(accepted.success, true, 'sin cambios intermedios la huella coincide y el agente se deshace');
  assert.notEqual(coverageOf(original.id), 90);
  assert.equal(s().agentActivity.find((e) => e.id === agent.activityId)?.status, 'undone');
  // La huella solo cubre client, specs, rates, financials, monthlyConsumption y customization: un cambio fuera de ellas (el estado
  // de la propuesta) no bloquea el deshacer del agente, y este tampoco lo revierte.
  reset();
  s().setActiveProject(original.id, 'simulator');
  const agent2 = await applyTool(coverageEdit(85), ctx());
  s().setProjectStatus(original.id, 'Final');
  assert.equal(s().undoAgentActivity(agent2.activityId!).success, true);
  assert.equal(s().projects.find((p) => p.id === original.id)?.status, 'Final', 'el estado manual sobrevive al deshacer del agente');
  await settleUndoDebounce();
  // ── (b) Deshacer entre propuestas: crear o duplicar y pulsar Ctrl+Z ───────────────────────────────────────────────────────
  /** La propuesta A abierta y con historial: base + dos ediciones manuales separadas (cobertura 80 y 70). */
  async function openWithHistory() {
    reset();
    s().setActiveProject(original.id, 'simulator');
    s().updateRates({ targetCoveragePct: 80 });
    await settleUndoDebounce();
    s().updateRates({ targetCoveragePct: 70 });
    await settleUndoDebounce();
    assert.equal(undoSteps(original.id), 2);
    assert.equal(coverageOf(original.id), 70);
  }
  // Control: abrir otra propuesta con `setActiveProject` activa SU diario (vacío) y Ctrl+Z no hace nada. Desde F2a1 crear y duplicar hacen lo mismo.
  await openWithHistory();
  const other = { ...structuredClone(BENCHMARK_PROJECT), id: 'undo-other', syncStatus: 'local_only' as const };
  store.setState({ projects: [...s().projects, other] });
  s().setActiveProject(other.id, 'simulator');
  assert.equal(s().canUndo, false);
  assert.equal(undoSteps(other.id), 0);
  s().undo();
  assert.equal(coverageOf(other.id), BENCHMARK_PROJECT.rates.targetCoveragePct, 'abrir otra propuesta: Ctrl+Z no escribe en ella');
  // (b1) «Nueva simulación» (createNewProject): activa la propuesta nueva y siembra su propia base.
  await openWithHistory();
  s().createNewProject({ name: 'Propuesta nueva' });
  const created = s().getActiveProject();
  assert.notEqual(created.id, original.id);
  assert.equal(created.rates.targetCoveragePct, 95, 'la nueva nace con la cobertura de fábrica');
  assert.equal(s().canUndo, false, 'invertida en F2a1: Ctrl+Z queda deshabilitado en la propuesta nueva');
  assert.equal(undoSteps(created.id), 0, 'invertida en F2a1: la nueva empieza con su propia base');
  assert.equal(undoSteps(original.id), 2, 'el diario de A se conserva aparte');
  const createdCode = created.client.projectId;
  s().undo();
  // Corregido en F2a1 (antes: Ctrl+Z reescribía la propuesta nueva con el contenido de A: cliente completo, tarifas y cobertura).
  assert.equal(s().activeProjectId, created.id, 'sigue activa la propuesta nueva');
  assert.equal(nameOf(created.id), 'Propuesta nueva', 'invertida en F2a1: sigue llamándose «Propuesta nueva»');
  assert.equal(s().projects.find((p) => p.id === created.id)!.client.projectId, createdCode, 'invertida en F2a1: conserva su código, no hereda SP-2024-089 de A');
  assert.notEqual(createdCode, BENCHMARK_PROJECT.client.projectId);
  assert.equal(coverageOf(created.id), 95, 'invertida en F2a1: conserva su cobertura (95), no recibe la anterior de A (80)');
  assert.equal(coverageOf(original.id), 70, 'A no se toca');
  // (b2) Duplicar: la copia queda activa y el primer Ctrl+Z la sustituye por un estado anterior del original.
  await openWithHistory();
  const copyId = s().duplicateProject(original.id)!;
  assert.equal(s().activeProjectId, copyId);
  assert.equal(nameOf(copyId), `${BENCHMARK_PROJECT.client.name} (Copia)`);
  assert.equal(coverageOf(copyId), 70, 'la copia nace con el contenido actual del original');
  assert.equal(s().canUndo, false, 'invertida en F2a1: Ctrl+Z deshabilitado en la copia recién creada');
  const copyCode = s().projects.find((p) => p.id === copyId)!.client.projectId;
  s().undo();
  assert.equal(nameOf(copyId), `${BENCHMARK_PROJECT.client.name} (Copia)`, 'invertida en F2a1: la copia conserva «(Copia)» y su nombre');
  assert.equal(s().projects.find((p) => p.id === copyId)!.client.projectId, copyCode, 'invertida en F2a1: conserva su código');
  assert.notEqual(copyCode, BENCHMARK_PROJECT.client.projectId, 'distinto del del original');
  assert.equal(coverageOf(copyId), 70, 'invertida en F2a1: no recibe un estado anterior del original');
  assert.equal(coverageOf(original.id), 70, 'el original no se toca');
  // (b3) Borrador de IA con propuesta nueva (`buildProjectFromDraft`, el pipeline de create_proposal; antes lo aplicaba el modal retirado en F6): desde F2a1 también siembra su base.
  await openWithHistory();
  const draft = normalizeProposalDraft({ clientName: 'Desde factura', province: 'Santiago', distributor: 'EDENORTE', tariffCode: 'BTS1', averageMonthlyKWh: 700,
    panels: [{ equipmentId: panel.id, quantity: 12 }], inverters: [{ equipmentId: inverter.id, quantity: 1 }], batteries: [], hasBattery: false,
    commercial: { priceBasis: 'purchase', markupPct: null, marginOnSalePct: null, installationUnitPriceUSD: null, installationTotalUSD: null, customItems: [], customDiscounts: [] } },
  catalog, { province: 'Santiago', annualSpecificYieldKWhPerKWp: 1500, tariffReference: buildAITariffContext(s().tariffMatrix) });
  applyDraftForTest(draft);
  const fromInvoice = s().getActiveProject();
  assert.equal(fromInvoice.client.name, 'Desde factura');
  assert.equal(s().canUndo, false, 'invertida en F2a1: Ctrl+Z deshabilitado');
  const invoiceCoverage = fromInvoice.rates.targetCoveragePct;
  s().undo();
  assert.equal(nameOf(fromInvoice.id), 'Desde factura', 'invertida en F2a1: la propuesta de la factura conserva su cliente');
  assert.equal(coverageOf(fromInvoice.id), invoiceCoverage, 'invertida en F2a1: y su cobertura');
  assert.notEqual(invoiceCoverage, 80);
  // (b4) El agente crea con `create_proposal` sin activar la propuesta (invariante «los agentes no navegan»): no hay Ctrl+Z cruzado.
  await openWithHistory();
  const made = await applyTool({ name: 'create_proposal', args: { clientName: 'Del agente', distributor: 'EDENORTE', tariffCode: 'BTS1', averageMonthlyKWh: 700,
    panels: [{ catalogItemId: panel.id, count: 12 }], inverters: [{ catalogItemId: inverter.id, count: 1 }] } }, ctx());
  const madeId = (made.data as { proposalId: string }).proposalId;
  assert.equal(s().activeProjectId, original.id, 'crear con el agente no cambia la propuesta abierta');
  s().undo();
  assert.equal(coverageOf(original.id), 80, 'Ctrl+Z sigue actuando sobre la propuesta abierta (A)');
  assert.equal(nameOf(madeId), 'Del agente', 'y la creada por el agente no se toca');
  // (b5) Deshacer la creación desde la actividad la manda a la papelera (op `trash`), no es una entrada de la pila.
  assert.equal(s().undoAgentActivity(made.activityId!).success, true);
  assert.equal(s().projects.find((p) => p.id === madeId)?.isDeleted, true);
});

await section('AssistantEditCharacterization', async () => {
  /** Resultado de la herramienta tal como lo leen estas suites (la unión del registro se estrecha por `status`; aquí ya se comprueba `activityId`). */
  const INITIAL_UPDATED_AT = '2026-01-01T00:00:00.000Z';
  const project = { ...structuredClone(BENCHMARK_PROJECT), id: 'edit-char', syncStatus: 'local_only' as const, updatedAt: INITIAL_UPDATED_AT, createdAt: INITIAL_UPDATED_AT };
  const catalog = structuredClone(DEFAULT_EQUIPMENT_CATALOG);
  const panel = catalog.find((e) => e.type === 'panel')!;
  const inverter = catalog.find((e) => e.type === 'inverter')!;
  const reset = (policy = DEFAULT_AGENT_POLICY) => store.setState({
    appAssistantEnabled: true, workspaceScope: 'local', projects: [structuredClone(project)], activeProjectId: project.id, activeView: 'simulator',
    equipmentCatalog: structuredClone(catalog), deletedEquipmentIds: [], equipmentConflicts: {}, sessionGeneration: 0,
    agentPolicy: policy, agentActivity: [], pendingAgentActions: [], undoHistory: EMPTY_UNDO_HISTORY, canUndo: false, canRedo: false,
    syncSettings: { ...store.getState().syncSettings, currentUser: null, authToken: null, autoSyncEnabled: false },
  });
  /** Estado de partida realista: la propuesta está abierta (su base ya está en el historial de Ctrl+Z, como al abrirla en la app). */
  const open = (policy = DEFAULT_AGENT_POLICY) => { reset(policy); store.getState().setActiveProject(project.id, 'simulator'); };
  const ctx = () => ({ source: 'app-assistant' as const, owner: assistantOwner() });
  const active = () => store.getState().getActiveProject();
  /** Lo que el motor expone de forma estable para esta propuesta. */
  const engine = () => {
    const s = store.getState().getFinancialSummary();
    return {
      systemCapacityKWp: s.systemCapacityKWp, annualProductionKWh: Math.round(s.annualProductionKWh * 10) / 10, energyCoveragePct: s.energyCoveragePct,
      contractPriceUSD: s.contractPriceUSD, netInvestmentUSD: s.netInvestmentUSD, year1SavingsUSD: s.year1SavingsUSD, paybackYears: s.paybackYears,
    };
  };
  const edits = () => [
    { section: 'specs', field: 'panels', valueJson: JSON.stringify([{ id: panel.id, count: 10, unitPriceUSD: 100 }]) },
    { section: 'specs', field: 'inverters', valueJson: JSON.stringify([{ id: inverter.id, count: 1, unitPriceUSD: 1500 }]) },
    { section: 'client', field: 'distributor', valueJson: '"EDENORTE"' }, { section: 'client', field: 'tariffCode', valueJson: '"BTS1"' },
    { section: 'rates', field: 'distributor', valueJson: '"EDENORTE"' }, { section: 'rates', field: 'tariffCode', valueJson: '"BTS1"' },
  ];
  const call = (title: string, list: unknown[]) => ({ name: 'propose_project_update', args: { id: project.id, title, edits: list } });
  const BEFORE = { systemCapacityKWp: 23.56, annualProductionKWh: 39068, energyCoveragePct: 99.3, contractPriceUSD: 25371.12, netInvestmentUSD: 17585.74, year1SavingsUSD: 8418.19, paybackYears: 2.3 };
  const AFTER = { systemCapacityKWp: 5.9, annualProductionKWh: 9783.6, energyCoveragePct: 24.9, contractPriceUSD: 13410.18, netInvestmentUSD: 8637.88, year1SavingsUSD: 2108.17, paybackYears: 3.9 };
  // 1. Equipos + tarifa tocan el precio: el plan es `guarded`, queda en cola y NO escribe en la propuesta hasta que se confirma.
  open();
  const probe = probeStore(store, project.id);
  assert.deepEqual(engine(), BEFORE, 'punto de partida: caso de referencia con 38 paneles de 620 W');
  const planned = await executeAgentTool(call('Equipos y tarifa', edits()), ctx());
  assert.equal(planned.status, 'pending_confirmation');
  assert(planned.status === 'pending_confirmation' && planned.actionId, 'el panel muestra el plan con su botón «Aplicar» (la cola de confirmaciones)');
  assert.deepEqual(probe.writes, [['pendingAgentActions']], 'planificar solo encola: una escritura, ninguna a projects');
  assert.deepEqual(probe.syncCalls, []);
  assert.equal(active().updatedAt, INITIAL_UPDATED_AT, 'planificar no toca updatedAt');
  assert.deepEqual(engine(), BEFORE, 'ni cambia el resultado del motor');
  // 2. Confirmar aplica el plan: tres escrituras a `projects` (cliente, specs y tarifa, una por sección), cada una con su sincronización.
  probe.reset();
  const confirmed = store.getState().confirmAgentAction((planned as { actionId: string }).actionId);
  assert.equal(confirmed.success, true);
  // F2a1: el diario de deshacer se actualiza en la MISMA escritura que la edición (antes, un temporizador de 600 ms lo escribía
  // después); por eso cada escritura a projects lleva también `undoHistory` (y `canUndo` la primera). El número de escrituras no cambia.
  const PROJECT_WRITE = ['projects', 'undoHistory'];
  const FIRST_PROJECT_WRITE = ['projects', 'undoHistory', 'canUndo'];
  assert.deepEqual(probe.writes, [FIRST_PROJECT_WRITE, PROJECT_WRITE, PROJECT_WRITE, ['agentActivity'], ['pendingAgentActions']],
    'tres escrituras a projects (una por sección editada: client, specs y rates), luego el registro de actividad y el estado de la cola');
  assert.deepEqual(probe.syncCalls, [false, false, false], 'triggerAutoSync(false) tras cada escritura a projects; ninguna sincronización inmediata');
  assert.equal(probe.updatedAtStamps.length, 3);
  for (const stamp of probe.updatedAtStamps) assert(Date.parse(stamp) > Date.parse(INITIAL_UPDATED_AT), 'cada escritura estampa un updatedAt nuevo');
  assert.equal(active().updatedAt, probe.updatedAtStamps.at(-1));
  assert.equal(active().createdAt, INITIAL_UPDATED_AT);
  assert.deepEqual(engine(), AFTER, 'resultado del motor que commitProjectEdits debe igualar');
  const edited = active();
  assert.equal(edited.specs.panels?.length, 1);
  assert.equal(edited.specs.panels?.[0].id, panel.id);
  assert.equal(edited.specs.panels?.[0].count, 10);
  assert.equal(edited.specs.inverters?.[0].count, 1);
  assert.equal(edited.specs.autoCalculatePanels, false, 'editar paneles apaga el autodimensionado');
  assert.equal(edited.client.distributor, 'EDENORTE');
  assert.equal(edited.rates.tariffCode, 'BTS1');
  assert.equal(edited.specs.pricingMode, 'cost_matrix', 'una edición de precio deja la propuesta en modo catálogo (política automatizada)');
  assert.equal(edited.specs.isDetailed, false);
  const entry = store.getState().agentActivity[0];
  assert.equal(entry.id, confirmed.activityId);
  assert.equal(entry.source, 'app-assistant');
  assert.equal(entry.kind, 'guarded');
  assert.equal(entry.tool, 'propose_project_update');
  assert.deepEqual(entry.undo?.fields, ['client', 'specs', 'rates', 'financials', 'monthlyConsumption', 'consumptionEstimate', 'customization'], 'el deshacer guarda las secciones del proyecto, con la marca de consumo estimado');
  // F2a1: las tres escrituras se agrupan en el acto (misma clave y fuente dentro de la ventana de 600 ms) en un único paso de Ctrl+Z.
  const steps = store.getState().undoHistory.journals[project.id].undo;
  assert.equal(steps.length, 1, 'las tres escrituras son un único paso de Ctrl+Z');
  assert.deepEqual(steps[0].paths.map((p) => p.path).sort(), ['client', 'customization', 'financials', 'rates', 'specs'], 'con las secciones que cambiaron');
  probe.reset();
  await settleUndoDebounce();
  assert.deepEqual(probe.writes, [], 'pasada la ventana no queda ninguna escritura diferida');
  assert.equal(store.getState().undoHistory.journals[project.id].undo.length, 1);
  probe.stop();
  // 3. El mismo lote con el modo sin confirmación («guarded: allow») deja exactamente el mismo proyecto y el mismo resultado del motor.
  open({ ...DEFAULT_AGENT_POLICY, internal: { read: 'allow', draft: 'allow', guarded: 'allow' } });
  const bypassProbe = probeStore(store, project.id);
  const bypassed = await executeAgentTool(call('Equipos y tarifa', edits()), ctx());
  assert(bypassed.status === 'applied' && bypassed.activityId, 'se aplica en el acto y queda registrada');
  assert.deepEqual(bypassProbe.writes, [FIRST_PROJECT_WRITE, PROJECT_WRITE, PROJECT_WRITE, ['agentActivity']], 'sin cola: no hay escritura de estado pendiente');
  assert.deepEqual(bypassProbe.syncCalls, [false, false, false]);
  assert.deepEqual(engine(), AFTER);
  for (const section of ['client', 'specs', 'rates', 'financials', 'monthlyConsumption'] as const)
    assert.deepEqual(active()[section], edited[section], `${section} igual con y sin confirmación`);
  bypassProbe.stop();
  // 4. Una edición que no toca precios es `draft`: con la política por defecto se aplica sin pasar por la cola.
  open();
  const draftProbe = probeStore(store, project.id);
  const live = await applyTool(call('Solo tarifa', edits().filter((e) => e.section !== 'specs')), ctx());
  assert(live.activityId);
  assert.deepEqual(draftProbe.writes, [FIRST_PROJECT_WRITE, PROJECT_WRITE, ['agentActivity']], 'cliente y tarifa: dos escrituras a projects y el registro');
  assert.deepEqual(draftProbe.syncCalls, [false, false]);
  assert.equal(store.getState().pendingAgentActions.length, 0);
  draftProbe.stop();
});

await section('DockHighlight', async () => {
  /** Resultado de la herramienta tal como lo leen estas suites (la unión del registro se estrecha por `status`; aquí ya se comprueba `activityId`). */
  const ALL_OPEN: Record<DockSectionKey, boolean> = { client: true, rates: true, equipment: true, costs: true, financials: true };
  const T0 = 1_000_000;
  // ── 1. Lógica pura ──────────────────────────────────────────────────────────────────────────────────────────────────────
  const batch = [
    { path: 'rates.targetCoveragePct', label: 'Cobertura objetivo' },
    { path: 'specs.panels[1].count', label: 'Cantidad de paneles (#2)' },
    { path: 'specs.panels[1].priceSource', label: 'Procedencia del precio (panel)' }, // derivada sin ancla: no destaca nada
    { path: 'financials.customItems[0].unitPriceUSD', label: 'Precio unitario del ítem (#1)' },
    { path: 'monthlyConsumption[3]', label: 'Consumo de abril (kWh)' },
    { path: 'client.rnc', label: 'RNC' },
    { path: 'rates.gridUseChargeDOPPerKWh', label: 'Cargo uso de red (RD$/kWh)' },
    { path: 'noExiste.campo', label: 'Un campo inexistente' },
  ];
  let state = addHighlights(EMPTY_HIGHLIGHTS, { projectId: 'p1', changes: batch, now: T0 });
  assert.equal(state.projectId, 'p1');
  assert.deepEqual(activeMarks(state, T0).map((mark) => mark.key).sort(),
    ['dock-equipment-panel-1', 'dock-financials-item-0', 'dock:client', 'pd-rates-coverage', 'pd-rates-grid-charge', 'tab:energia'],
    'una marca por ancla: controles, filas, la sección de lo que no tiene control y la pestaña; lo derivado y lo desconocido no destacan');
  assert.equal(addHighlights(EMPTY_HIGHLIGHTS, { projectId: 'p1', changes: [], now: T0 }), EMPTY_HIGHLIGHTS, 'un lote sin anclas no cambia nada');
  const present = new Set(['pd-rates-coverage', 'dock-equipment-panel-1', 'dock-financials-item-0']); // el cargo de uso de red no está en pantalla
  const view = (open = ALL_OPEN, now = T0, projectId = 'p1', activeTab: 'energia' | 'cotizacion' = 'cotizacion') =>
    dockHighlightView(state, now, { projectId, open, isPresent: (target) => present.has(target), activeTab });
  let shown = view();
  assert.deepEqual(shown.controls.sort(), ['dock-equipment-panel-1', 'dock-financials-item-0', 'pd-rates-coverage'], 'los controles que sí están: se destacan ellos');
  assert.deepEqual(Object.keys(shown.sections).sort(), ['client', 'rates'], 'solo las secciones con algo que no se ve en un control llevan indicador');
  assert.match(shown.sections.client!, /^Cambió aquí: RNC\b/, 'lo que ningún control edita: la sección lo dice');
  assert.match(shown.sections.rates!, /Cargo uso de red/, 'el control que no está en pantalla cae en su sección');
  assert.match(shown.sections.rates!, /sin control visible/i, 'y dice por qué: lo oculta la organización o el modo');
  assert.doesNotMatch(shown.sections.rates!, /Cobertura/, 'con la sección abierta, lo que sí se ve no se repite en el indicador');
  assert.match(shown.tabs.energia!, /Consumo de abril/, 'la pestaña no visible lleva su indicador');
  assert.deepEqual(view(ALL_OPEN, T0, 'p1', 'energia').tabs, {}, 'la pestaña a la vista no necesita indicador');
  // Sección plegada: el indicador es lo único que se ve; lista todo lo que cambió en ella.
  shown = view({ ...ALL_OPEN, rates: false, equipment: false });
  assert.match(shown.sections.rates!, /Cobertura objetivo/);
  assert.match(shown.sections.rates!, /Cargo uso de red/);
  assert.match(shown.sections.equipment!, /Cantidad de paneles \(#2\)/);
  assert.deepEqual(shown.sections.financials, undefined, 'una sección abierta con su control a la vista no lleva indicador');
  // Control dentro de «Avanzado» plegado: está en el DOM pero no se ve; la sección abierta lleva el indicador, con la nota.
  const adv = addHighlights(EMPTY_HIGHLIGHTS, { projectId: 'p1', now: T0, changes: [{ path: 'specs.batteries[0].dodPct', label: 'Profundidad de descarga' }] });
  const advTarget = adv.marks[0].target!;
  const advView = dockHighlightView(adv, T0, { projectId: 'p1', open: ALL_OPEN, isPresent: () => false, isCollapsed: (t) => t === advTarget, activeTab: 'cotizacion' });
  assert.deepEqual(advView.controls, [], 'un control plegado no se marca');
  assert.match(advView.sections.equipment ?? '', /Profundidad de descarga.*Avanzado/, 'la sección abierta indica que cambió dentro de Avanzado');
  assert.doesNotMatch(advView.sections.equipment ?? '', /organización/, 'y no culpa a la organización');
  // Caso mixto: la nota va con cada etiqueta, no con todo el indicador, y «oculto por la organización» no tapa «Avanzado».
  const mixed = addHighlights(EMPTY_HIGHLIGHTS, { projectId: 'p1', now: T0, changes: [
    { path: 'specs.panels[0].count', label: 'Cantidad de paneles' }, { path: 'specs.batteries[0].dodPct', label: 'Profundidad de descarga' },
  ] });
  const mixedView = dockHighlightView(mixed, T0, { projectId: 'p1', open: { ...ALL_OPEN, equipment: false }, isPresent: (t) => t !== advTarget, isCollapsed: (t) => t === advTarget, activeTab: 'cotizacion' });
  assert.match(mixedView.sections.equipment ?? '', /Cantidad de paneles(?! \()/, 'la cantidad de paneles no se atribuye a Avanzado');
  assert.match(mixedView.sections.equipment ?? '', /Profundidad de descarga \(en Avanzado, plegado\)/, 'cada etiqueta lleva su nota');
  const mixedHidden = dockHighlightView(mixed, T0, { projectId: 'p1', open: ALL_OPEN, isPresent: () => false, isCollapsed: (t) => t === advTarget, activeTab: 'cotizacion' });
  assert.match(mixedHidden.sections.equipment ?? '', /Profundidad de descarga \(en Avanzado, plegado\)/, 'lo oculto no tapa la nota de Avanzado');
  assert.match(mixedHidden.sections.equipment ?? '', /Cantidad de paneles \(sin control visible/, 'lo oculto lleva su propia nota');
  // Un indicador largo se acorta con «y N más».
  const many = addHighlights(EMPTY_HIGHLIGHTS, { projectId: 'p1', now: T0, changes: ['client.name', 'client.location', 'client.address', 'client.contactPhone', 'client.contactPerson'].map((path) => ({ path, label: `Campo ${path}` })) });
  const folded = dockHighlightView(many, T0, { projectId: 'p1', open: { ...ALL_OPEN, client: false }, isPresent: () => true, activeTab: 'cotizacion' });
  assert.match(folded.sections.client!, /y 2 más/, 'más de tres etiquetas: «y N más»');
  // Otra propuesta: nada.
  assert.deepEqual(view(ALL_OPEN, T0, 'otra'), { controls: [], sections: {}, tabs: {} }, 'solo se destaca en la propuesta del lote');
  // Caducidad: las marcas duran un tiempo y luego se van; un lote nuevo las renueva sin duplicar.
  assert.equal(activeMarks(state, T0 + HIGHLIGHT_TTL_MS - 1).length, 6);
  assert.equal(activeMarks(state, T0 + HIGHLIGHT_TTL_MS).length, 0, 'caduca al cumplirse el plazo');
  assert.equal(nextExpiry(state, T0), T0 + HIGHLIGHT_TTL_MS);
  assert.equal(nextExpiry(state, T0 + HIGHLIGHT_TTL_MS), null, 'sin marcas vivas no hay nada que esperar');
  assert.deepEqual(view(ALL_OPEN, T0 + HIGHLIGHT_TTL_MS), { controls: [], sections: {}, tabs: {} });
  const later = addHighlights(state, { projectId: 'p1', now: T0 + 4000, changes: [{ path: 'rates.targetCoveragePct', label: 'Cobertura objetivo' }, { path: 'client.name', label: 'Nombre del cliente' }] });
  assert.equal(activeMarks(later, T0 + 4000).filter((mark) => mark.target === 'pd-rates-coverage').length, 1, 'la misma ancla no se duplica');
  assert.equal(activeMarks(later, T0 + 4000 + HIGHLIGHT_TTL_MS - 1).filter((mark) => mark.target === 'pd-rates-coverage').length, 1, 'se renueva');
  assert.equal(activeMarks(later, T0 + HIGHLIGHT_TTL_MS + 1).length, 2, 'las que no se renovaron caducaron: queda la renovada y la nueva');
  assert.equal(pruneExpired(later, T0 + HIGHLIGHT_TTL_MS + 1).marks.length, 2, 'pruneExpired las quita del estado');
  assert.equal(pruneExpired(EMPTY_HIGHLIGHTS, T0), EMPTY_HIGHLIGHTS);
  // Cambiar de propuesta empieza de cero; no arrastra las marcas de la anterior.
  const other = addHighlights(later, { projectId: 'p2', now: T0 + 4000, changes: [{ path: 'client.name', label: 'Nombre del cliente' }] });
  assert.equal(other.projectId, 'p2');
  assert.deepEqual(activeMarks(other, T0 + 4000).map((mark) => mark.target), ['pd-cli-name']);
  // ── 2. Marcas en el DOM, sin DOM simulado: la raíz es un objeto de tres métodos ─────────────────────────────────────────
  interface FakeEl { anchor: string; attrs: Map<string, string>; getAttribute(n: string): string | null; setAttribute(n: string, v: string): void; removeAttribute(n: string): void }
  const el = (anchor: string): FakeEl => {
    const attrs = new Map<string, string>([['data-dock-anchor', anchor]]);
    return { anchor, attrs, getAttribute: (n) => attrs.get(n) ?? null, setAttribute: (n, v) => void attrs.set(n, v), removeAttribute: (n) => void attrs.delete(n) };
  };
  const els = ['pd-rates-coverage', 'pd-rates-kwh', 'dock-equipment-panel-1', 'dock-rates'].map(el);
  /** Un selector de atributo `[nombre]` o `[nombre="valor"]`: lo único que usa el dock. */
  const matches = (e: FakeEl, selector: string) => {
    const parsed = /^\[([a-z-]+)(?:="([^"]*)")?\]$/.exec(selector);
    assert.ok(parsed, `selector no soportado por la raíz de prueba: ${selector}`);
    const value = e.attrs.get(parsed[1]);
    return parsed[2] === undefined ? value !== undefined : value === parsed[2];
  };
  const root: MarkRoot = {
    querySelectorAll: (selector) => els.filter((e) => matches(e, selector)),
    // Selector descendiente de «Avanzado» plegado: ningún elemento de esta raíz lo está.
    querySelector: (selector) => selector.startsWith('[data-dock-collapsed') ? null : els.find((e) => matches(e, selector)) ?? null,
  };
  assert.equal(presentInDock(root, 'pd-rates-kwh'), true);
  assert.equal(presentInDock(root, 'pd-no-esta'), false);
  // «Avanzado» plegado: la raíz de prueba sabe de los ancestros marcados (`data-dock-collapsed`).
  const hiddenRoot: MarkRoot = {
    querySelectorAll: () => [],
    querySelector: (selector) => selector.startsWith('[data-dock-collapsed="true"] ') ? (selector.includes('"pd-folded"') ? {} : null) : (selector.includes('"pd-folded"') || selector.includes('"pd-open"') ? {} : null),
  };
  assert.equal(collapsedInDock(hiddenRoot, 'pd-folded'), true);
  assert.equal(presentInDock(hiddenRoot, 'pd-folded'), false, 'en el DOM pero plegado: no se ve');
  assert.equal(presentInDock(hiddenRoot, 'pd-open'), true);
  syncChangedMarks(root, ['pd-rates-coverage', 'dock-equipment-panel-1']);
  assert.deepEqual(els.map((e) => e.attrs.get('data-assistant-changed') ?? null), ['control', null, 'control', null], 'destaca los controles pedidos y nada más');
  syncChangedMarks(root, ['pd-rates-kwh']);
  assert.deepEqual(els.map((e) => e.attrs.get('data-assistant-changed') ?? null), [null, 'control', null, null], 'al caducar o cambiar, quita las marcas que ya no tocan');
  syncChangedMarks(root, []);
  assert.ok(els.every((e) => !e.attrs.has('data-assistant-changed')), 'sin marcas vivas no queda ninguna');
  // ── 3. El store fuera de React, enganchado a commitProjectEdits ────────────────────────────────────────────────────────
  const project = { ...structuredClone(BENCHMARK_PROJECT), id: 'hl-1', syncStatus: 'local_only' as const };
  const open = () => {
    dockHighlightStore.clear();
    store.setState({
      appAssistantEnabled: true, workspaceScope: 'local', projects: [structuredClone(project)], activeProjectId: project.id, activeView: 'simulator',
      equipmentCatalog: structuredClone(DEFAULT_EQUIPMENT_CATALOG), deletedEquipmentIds: [], equipmentConflicts: {}, sessionGeneration: 0,
      agentPolicy: DEFAULT_AGENT_POLICY, agentActivity: [], pendingAgentActions: [], undoHistory: EMPTY_UNDO_HISTORY, canUndo: false, canRedo: false,
      syncSettings: { ...store.getState().syncSettings, currentUser: null, authToken: null, autoSyncEnabled: false },
    });
    store.getState().setActiveProject(project.id, 'simulator');
  };
  const live = () => activeMarks(dockHighlightStore.getState(), Date.now()).map((mark) => mark.target).filter(Boolean).sort();
  const commit = (source: 'assistant' | 'dock' | 'user' | 'external_agent' | 'system', edits: { path: string; value: unknown }[], extra: object = {}) =>
    store.getState().commitProjectEdits(project.id, edits, { source, coalesceKey: `hl-${source}`, ...extra });
  open();
  let notified = 0;
  const unsubscribe = dockHighlightStore.subscribe(() => { notified += 1; });
  const asked = commit('assistant', [{ path: 'rates.targetCoveragePct', value: 82 }, { path: 'financials.discountRatePct', value: 11 }], { turnId: 'turno-1' });
  assert.ok(asked.ok && asked.written, JSON.stringify(asked));
  assert.deepEqual(live(), ['pd-discount-rate', 'pd-rates-coverage'], 'un lote del asistente destaca los controles que tocó');
  assert.equal(dockHighlightStore.getState().projectId, project.id);
  assert.equal(notified, 1, 'un lote, una notificación');
  // Lo derivado por una regla también se destaca: el cambio de distribuidora trae su tarifa, su precio y su perfil.
  open();
  const tariff = commit('assistant', [{ path: 'rates.distributor', value: 'EDENORTE' }]);
  assert.ok(tariff.ok && tariff.written && tariff.changes.some((change) => change.derived), 'el cambio de distribuidora deja cambios derivados');
  const expectedTargets = tariff.ok ? [...new Set(tariff.changes.flatMap((change) => anchorForPath(change.path)?.target ?? []))].sort() : [];
  assert.ok(expectedTargets.length >= 2 && expectedTargets.includes('pd-rates-distributor'), `el pedido y lo derivado tienen control: ${expectedTargets.join(', ')}`);
  assert.deepEqual(live(), expectedTargets, 'las anclas destacadas son exactamente las de los cambios de la transacción, derivados incluidos');
  // Nada de esto destaca un lote que no es del asistente.
  for (const source of ['dock', 'user', 'external_agent', 'system'] as const) {
    open();
    const result = commit(source, [{ path: 'rates.targetCoveragePct', value: 77 }]);
    assert.ok(result.ok && result.written, `${source}: se escribió`);
    assert.deepEqual(live(), [], `un lote de origen «${source}» no destaca nada`);
  }
  // Ni lo repetido (idempotencia), ni lo que no cambia, ni lo rechazado.
  open();
  const first = commit('assistant', [{ path: 'rates.targetCoveragePct', value: 83 }], { idempotencyKey: 'k1' });
  assert.ok(first.ok && first.written);
  dockHighlightStore.clear();
  const repeated = commit('assistant', [{ path: 'rates.targetCoveragePct', value: 83 }], { idempotencyKey: 'k1' });
  assert.ok(repeated.ok && repeated.duplicate, 'el reintento no se aplica de nuevo');
  assert.deepEqual(live(), [], 'un reintento idempotente no vuelve a destacar');
  const same = commit('assistant', [{ path: 'rates.targetCoveragePct', value: 83 }]);
  assert.ok(same.ok && !same.written, 'sin cambios');
  assert.deepEqual(live(), [], 'un lote sin cambios no destaca');
  const rejected = commit('assistant', [{ path: 'rates.targetCoveragePct', value: 'mucho' }]);
  assert.equal(rejected.ok, false);
  assert.deepEqual(live(), [], 'un lote rechazado no destaca');
  unsubscribe();
  // Camino actual: el asistente flotante (propose_project_update confirmado) escribe con origen «asistente»; un agente externo no.
  open();
  const ctxApp = { source: 'app-assistant' as const, owner: assistantOwner() };
  const coverage = (value: number) => ({ name: 'propose_project_update', args: { id: project.id, title: `Cobertura ${value}`, edits: [{ section: 'rates', field: 'targetCoveragePct', valueJson: String(value) }] } });
  const viaApp = await applyTool(coverage(85), ctxApp);
  assert.ok(viaApp.activityId, 'el borrador del asistente se aplica en vivo');
  assert.deepEqual(live(), ['pd-rates-coverage'], 'por el camino actual del asistente flotante también se destaca');
  assert.equal(store.getState().undoHistory.journals[project.id].undo.at(-1)?.source, 'assistant', 'y el paso de deshacer queda con origen «asistente»');
  // Cuando la fachada se queda en el camino antiguo (la tarifa por ruta traería otro precio y perfil), también se destaca.
  open();
  const tariffEdits = [{ section: 'rates', field: 'distributor', valueJson: '"EDENORTE"' }, { section: 'rates', field: 'tariffCode', valueJson: '"BTS1"' }];
  const viaLegacy = await applyTool({ name: 'propose_project_update', args: { id: project.id, title: 'Tarifa', edits: tariffEdits } }, ctxApp);
  assert.ok(viaLegacy.activityId);
  assert.equal(store.getState().getActiveProject().rates.energyCostPerKWh, project.rates.energyCostPerKWh, 'camino antiguo: conserva el precio de energía (no pasó por la transacción)');
  assert.deepEqual(live(), ['pd-rates-distributor', 'pd-rates-tariff'], 'el camino antiguo del asistente también destaca lo que cambió');
  open();
  const viaMcp = await executeAgentTool(coverage(86), { source: 'mcp', owner: assistantOwner(), clientLabel: 'Claude Code' });
  assert.equal(viaMcp.status, 'applied', JSON.stringify(viaMcp));
  assert.deepEqual(live(), [], 'un agente externo no mueve el dock del usuario');
  assert.equal(store.getState().undoHistory.journals[project.id].undo.at(-1)?.source, 'user', 'su paso de deshacer sigue como siempre');
  // Gancho de prueba manual (docs/QA.md): aplica un lote con origen asistente por la transacción real y arma la tarjeta.
  open();
  const qa = assistantEditForQa([{ path: 'rates.targetCoveragePct', value: 81 }], 'Prueba');
  assert.ok(qa.result.ok && qa.result.written);
  assert.deepEqual(live(), ['pd-rates-coverage'], 'el gancho destaca por el camino real');
  assert.equal(qa.input?.status, 'applied');
  assert.equal(qa.input?.results?.before?.complete, true);
  assert.equal(qa.input?.results?.after?.complete, true);
  assert.deepEqual(qa.input?.changes.map((c) => c.path), ['rates.targetCoveragePct']);
  assert.equal(store.getState().undoHistory.journals[project.id].undo.at(-1)?.source, 'assistant');
  const qaBad = assistantEditForQa([{ path: 'rates.targetCoveragePct', value: 'mucho' }]);
  assert.equal(qaBad.input?.status, 'error', 'un lote rechazado da una tarjeta de error, sin destacar');
  assert.equal(assistantEditForQa([{ path: 'rates.targetCoveragePct', value: 81 }]).input, null, 'sin cambios no hay tarjeta');
  const mainSource = readFileSync('src/main.tsx', 'utf8');
  // Por el modo, no por `DEV`: un `vite build` con NODE_ENV=development deja DEV=true en un bundle de producción.
  assert.match(mainSource, /import\.meta\.env\.MODE === 'development'[\s\S]{0,200}assistantFeedback\/devHook/, 'el gancho solo se instala en desarrollo');
  assert.match(mainSource, /import\.meta\.env\.MODE === 'development'[\s\S]{0,200}session\/devHook/, 'el gancho de sesión solo se instala en desarrollo');
  assert.ok(!/import\.meta\.env\.DEV/.test(mainSource), 'ningún gancho depende de DEV');
  // ── 4. Contrato con la interfaz ─────────────────────────────────────────────────────────────────────────────────────────
  const css = readFileSync('src/index.css', 'utf8');
  const controlRule = /\[data-assistant-changed='control'\]\s*\{[^}]*\}/.exec(css);
  assert.ok(controlRule, 'el estilo del control destacado');
  assert.match(controlRule[0], /outline:/, 'el contorno queda fijo mientras dura el destacado');
  assert.doesNotMatch(controlRule[0], /animation/, 'la regla base no se anima');
  assert.match(css, /\[data-assistant-changed='section'\] > h2 > button\s*\{/, 'el estilo del indicador de sección');
  // El pulso de entrada solo corre con movimiento permitido: con prefers-reduced-motion queda el contorno fijo.
  assert.match(css, /@media \(prefers-reduced-motion: no-preference\) \{\s*\[data-assistant-changed='control'\] \{ animation: assistant-changed-in/, 'la animación solo bajo prefers-reduced-motion: no-preference');
  assert.equal((css.match(/assistant-changed-in/g) ?? []).length, 2, 'una definición del pulso y un único uso, dentro de la consulta de movimiento');
  const hook = readFileSync('src/components/simulator/sidebar/useDockHighlight.ts', 'utf8');
  assert.doesNotMatch(hook, /\.focus\(|scrollIntoView|scrollTo|setActiveView|setActiveProject/, 'el resaltado no roba el foco, no desplaza y no navega');
  assert.match(hook, /dockHighlightStore/, 'se alimenta del store, no del panel del asistente');
  assert.match(readFileSync('src/components/simulator/sidebar/ParameterSidebar.tsx', 'utf8'), /useDockHighlight\(/, 'el dock lo usa');
  assert.match(readFileSync('src/components/simulator/SimulatorView.tsx', 'utf8'), /data-assistant-changed/, 'la pestaña de Energía lleva su indicador');
  assert.match(hook, /MutationObserver[\s\S]*COLLAPSED_ATTR|COLLAPSED_ATTR[\s\S]*MutationObserver/, 'recalcula al plegar o desplegar Avanzado');
});

await section('DraftSizingBasis', async () => {
  const catalog = structuredClone(DEFAULT_EQUIPMENT_CATALOG);
  const panel = catalog.find((e) => e.type === 'panel')!;
  const inverter = catalog.find((e) => e.type === 'inverter')!;
  panel.supplierPrices = [{ id: 'sp-p', supplierName: 'QA', priceUSD: 95, stockStatus: 'in_stock', updatedAt: '2026-10-01T00:00:00.000Z' }];
  inverter.supplierPrices = [{ id: 'sp-i', supplierName: 'QA', priceUSD: 1400, stockStatus: 'in_stock', updatedAt: '2026-10-01T00:00:00.000Z' }];
  const original: ProjectSimulation = { ...structuredClone(BENCHMARK_PROJECT), id: 'draft-basis-original', syncStatus: 'local_only' };
  const reset = () => store.setState({
    appAssistantEnabled: true, workspaceScope: 'local', projects: [structuredClone(original)], activeProjectId: original.id, activeView: 'dashboard',
    equipmentCatalog: structuredClone(catalog), deletedEquipmentIds: [], equipmentConflicts: {}, sessionGeneration: 0, defaultSimulationSettings: DEFAULT_SIMULATION_SETTINGS,
    agentPolicy: DEFAULT_AGENT_POLICY, agentActivity: [], pendingAgentActions: [],
    syncSettings: { ...store.getState().syncSettings, currentUser: null, authToken: null, autoSyncEnabled: false },
  });
  const months = [600, 650, 700, 800, 900, 1100, 1300, 1250, 1000, 850, 700, 650]; // pico en julio: 1.300
  const panelCount = (p: ProjectSimulation) => readEquipment(p.specs).panels.reduce((sum, g) => sum + g.count, 0);
  /** Lo que daría activar el autodimensionado: la cantidad con la base guardada, por la transacción. */
  const autoSized = (p: ProjectSimulation) => {
    store.setState({ projects: [p], activeProjectId: p.id });
    s().commitProjectEdits(p.id, [{ path: 'specs.autoCalculatePanels', value: true }], { source: 'user' });
    return panelCount(s().projects.find((x) => x.id === p.id)!);
  };
  // 1. Borrador sin grupos (selección única; camino heredado del asistente): nace con la base que guarda.
  reset();
  const single = buildProjectFromDraft(s(), { selectedPanelModel: panel.displayName, selectedPanelWatts: 590, monthlyConsumptionKWh: months, province: 'Santiago', distributor: 'EDENORTE', tariffCode: 'BTS1' } as unknown as ExtractedInvoiceData, true);
  if ('error' in single) throw new Error(single.error);
  assert.equal(single.project.specs.sizingBasis, 'peak_month');
  const singleCount = panelCount(single.project);
  assert.equal(singleCount, autoSized(structuredClone(single.project)), 'la cantidad con que nace es la que da el autodimensionado con su base');
  assert.ok(singleCount > calculateRecommendedPanelCount('Santiago', months, 590, 95, resolveAssumptions(single.project).systemLossesPct).recommendedPanelCount, 'con el mes pico hay más paneles que con el promedio');
  // 2. Borrador con grupos que pide dimensionar (un modelo con cantidad 0): lo que llega a `buildProjectFromDraft` desde el
  // borrador del modal (apply_proposal_draft). `create_proposal` exige cantidad ≥ 1 (sus definiciones viven en shared/).
  reset();
  const groundedDraft = (quantity: number) => ({ clientName: 'Base', province: 'Santiago', distributor: 'EDENORTE', tariffCode: 'BTS1', monthlyConsumptionKWh: months, consumptionSource: 'observed',
    panels: [{ equipmentId: panel.id, quantity }], inverters: [{ equipmentId: inverter.id, quantity: 1 }], batteries: [], hasBattery: false,
    commercial: { priceBasis: 'purchase', markupPct: null, marginOnSalePct: null, installationUnitPriceUSD: null, installationTotalUSD: null, customItems: [], customDiscounts: [] } }) as unknown as ExtractedInvoiceData;
  const grounded = buildProjectFromDraft(s(), groundedDraft(0), true);
  if ('error' in grounded) throw new Error(grounded.error);
  assert.equal(grounded.project.specs.sizingBasis, 'peak_month');
  assert.equal(panelCount(grounded.project), autoSized(structuredClone(grounded.project)), 'un borrador con cantidad 0 dimensiona con la base que guarda');
  // Con una cantidad explícita no se dimensiona: manda la del borrador.
  reset();
  const explicit = buildProjectFromDraft(s(), groundedDraft(7), true);
  if ('error' in explicit) throw new Error(explicit.error);
  assert.equal(panelCount(explicit.project), 7);
  reset();
  const created = await executeAgentTool({ name: 'create_proposal', args: { clientName: 'Explícita', province: 'Santiago', distributor: 'EDENORTE', tariffCode: 'BTS1', monthlyConsumptionKWh: months,
    panels: [{ catalogItemId: panel.id, count: 7 }], inverters: [{ catalogItemId: inverter.id, count: 1 }] } }, { source: 'app-assistant', owner: assistantOwner() });
  assert.equal(created.status, 'applied', JSON.stringify(created));
  assert.equal(panelCount(s().projects.find((p) => p.id === ((created as { data: { proposalId: string } }).data).proposalId)!), 7, 'create_proposal: la cantidad del agente');
  // 3. La función pura que comparten la vista previa del modal y la aplicación.
  const raw = { province: 'Santiago', monthlyConsumptionKWh: months, consumptionSource: 'observed', panels: [{ equipmentId: panel.id, quantity: 0 }], inverters: [], batteries: [] };
  const ctx = { province: 'Santiago', systemLosses: 14, annualSpecificYieldKWhPerKWp: annualSpecificYieldKWhPerKWp('Santiago', 14) };
  const normalized = normalizeProposalDraft(raw, catalog, ctx);
  const peakCount = recommendPanelCount({ province: 'Santiago', monthlyConsumption: months, panelPowerW: panel.powerW!, coveragePct: 95, lossesPct: 14, basis: 'peak_month' }).count;
  const peaked = sizeDraftPanelsWithBasis(raw, normalized, { province: 'Santiago', lossesPct: 14, basis: 'peak_month' });
  assert.equal(peaked.panels?.[0].count, peakCount);
  assert.equal(peaked.recommendedPanelCount, peakCount);
  assert.deepEqual(sizeDraftPanelsWithBasis(raw, normalized, { province: 'Santiago', lossesPct: 14, basis: 'average' }), normalized, 'con la base heredada, el borrador tal cual');
  const withCount = { ...raw, panels: [{ equipmentId: panel.id, quantity: 9 }] };
  const normalizedCount = normalizeProposalDraft(withCount, catalog, ctx);
  assert.deepEqual(sizeDraftPanelsWithBasis(withCount, normalizedCount, { province: 'Santiago', lossesPct: 14, basis: 'peak_month' }), normalizedCount, 'una cantidad pedida no se toca');
  // 4. Una propuesta guardada sin base (todo lo anterior a F2b) dimensiona un borrador exactamente como antes.
  reset();
  const legacy = { ...structuredClone(original), specs: { ...structuredClone(original.specs), sizingBasis: undefined } };
  store.setState({ projects: [legacy], activeProjectId: legacy.id });
  const updated = buildProjectFromDraft(s(), { selectedPanelModel: panel.displayName, selectedPanelWatts: 590, monthlyConsumptionKWh: months, province: 'Santiago', distributor: 'EDENORTE', tariffCode: 'BTS1' } as unknown as ExtractedInvoiceData, false);
  if ('error' in updated) throw new Error(updated.error);
  assert.equal(panelCount(updated.project), calculateRecommendedPanelCount('Santiago', months, 590, resolveAssumptions(legacy).targetCoveragePct, resolveAssumptions(legacy).systemLossesPct, legacy.client.customMonthlyHSP).recommendedPanelCount);
});

finish();
