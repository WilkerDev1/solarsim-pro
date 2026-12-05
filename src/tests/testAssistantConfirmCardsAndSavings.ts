// De extremo a extremo (sintético, sin red), con las herramientas reales del asistente de la app:
//  · una acción pendiente sin diff de propuesta (`apply_scan_draft`, `set_commercial_status`) dice en su tarjeta QUÉ se va a
//    hacer (la tarjeta `pending-action` de la respuesta), no «una fila» ni un «Precio de contrato — → $X» que no cambia;
//  · `get_proposal_state` devuelve el ahorro anual en kWh con la misma suma que el Simulador y el PDF.
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { useSimulationStore } from '../store/useSimulationStore';
import { BENCHMARK_PROJECT } from '../engine/referenceCase';
import { calculateProjectFinancialSummary } from '../engine/financeEngine';
import { DEFAULT_SIMULATION_SETTINGS } from '../store/defaultSimulationSettings';
import { DEFAULT_AGENT_POLICY } from '../store/slices/agentSlice';
import { DEFAULT_FEATURE_SETTINGS, energyCalculationMode } from '../../shared/applicationFeatures';
import { effectiveFeatureSettings } from '../features/application/featurePolicy';
import { EMPTY_UNDO_HISTORY } from '../store/undo/projectUndoJournal';
import { assistantOwner } from '../features/assistant/tools';
import { registerChatFile } from '../features/assistant/chatFiles';
import { turnChangeCards } from '../features/assistant/panelState';
import { executeAssistantToolset, type AssistantToolResponse } from '../features/agentTools/appAssistant/toolset';
import { resetAssistantToolPorts, setAssistantToolPorts } from '../features/agentTools/appAssistant/ports';
import { resetScanDrafts, scanChatFileWithLlm, type ScanSummary } from '../features/agentTools/appAssistant/scanner';
import { buildChangeCardView, changeCardInputFromResponse, type ChangeCardInput } from '../features/assistantFeedback/changeCardModel';
import { ChangeCard } from '../features/assistantFeedback/ChangeCard';
import { gridConnectionFields } from '../../shared/gridConnection';
import { ScriptedLlm } from './support/scriptedLlm';
import type { SolarEquipmentItem } from '../types/equipment';
import type { ProjectSimulation } from '../types';

const store = useSimulationStore;
const s = () => store.getState();
const project = (id: string, rates: Partial<ProjectSimulation['rates']> = {}): ProjectSimulation => {
  const p = { ...structuredClone(BENCHMARK_PROJECT), id, syncStatus: 'local_only' } as ProjectSimulation;
  p.rates = { ...p.rates, ...rates };
  return p;
};
const reset = (projects: ProjectSimulation[]) => store.setState({
  appAssistantEnabled: true, workspaceScope: 'local', projects, activeProjectId: projects[0].id, activeView: 'simulator',
  equipmentCatalog: [] as SolarEquipmentItem[], deletedEquipmentIds: [], sessionGeneration: 0, defaultSimulationSettings: DEFAULT_SIMULATION_SETTINGS,
  localFeatureSettings: { ...DEFAULT_FEATURE_SETTINGS }, agentPolicy: DEFAULT_AGENT_POLICY, agentActivity: [], pendingAgentActions: [], undoHistory: EMPTY_UNDO_HISTORY,
  syncSettings: { ...s().syncSettings, currentUser: null, authToken: null, autoSyncEnabled: false },
});
let seq = 0;
const run = (name: string, args: Record<string, unknown>) =>
  executeAssistantToolset({ name, args }, { source: 'app-assistant', owner: assistantOwner(), turnId: 'turn-cards', callId: `c${seq++}` });
const html = (input: ChangeCardInput) =>
  renderToStaticMarkup(createElement(ChangeCard, { input, onConfirm: () => undefined, onReject: () => undefined }));
/** La tarjeta tal como la arma la sesión: título pedido (o el de la herramienta) y, si lo hay, el aviso de la confirmación. */
const cardOf = (response: AssistantToolResponse, title: string) => {
  const notice = (response.data as { confirmNotice?: string } | undefined)?.confirmNotice;
  return changeCardInputFromResponse(response, { title, ...(notice ? { notice } : {}) })!;
};
const turnOf = (input: ChangeCardInput, resolutions: Record<string, string>) =>
  turnChangeCards({ changeCards: [{ callId: 'c', input }], resolutions })[0].input;

// ── 1. apply_scan_draft: la tarjeta pendiente nombra el equipo y el monto ──────────────────────────────────────────────
{
  reset([project('p-scan')]);
  resetScanDrafts();
  const llm = new ScriptedLlm([{ data: {
    detectedSupplierName: 'Proveedor QA', currencyDetected: 'USD',
    items: [{ extractedModelName: 'QA-P580', brand: 'QA', equipmentType: 'panel', originalCurrency: 'USD', originalPrice: 96.5, sourcePage: 1 }],
  } }]);
  setAssistantToolPorts({
    scanDocument: ({ file, kind, supplierName, signal }) => scanChatFileWithLlm({ client: llm, apiKey: 'synthetic-key', file, kind, supplierName, signal }),
  });
  const file = registerChatFile('lista.pdf', new TextEncoder().encode('%PDF-1.4 sintético').buffer as ArrayBuffer);
  const scanned = await run('scan_document', { fileId: file.id, kind: 'price_list' });
  assert.equal(scanned.status, 'ok', scanned.error?.message);
  const { scanId } = (scanned.data as { scan: ScanSummary }).scan;
  const pending = await run('apply_scan_draft', { scanId, rows: [{ rowId: 'r1', action: 'create' }] });
  assert.equal(pending.status, 'pending_confirmation', pending.error?.message);

  for (const input of [changeCardInputFromResponse(pending)!, cardOf(pending, 'Guardar escaneo')]) {
    const view = buildChangeCardView(input);
    assert.equal(view.results.kind, 'none');
    assert.deepEqual(view.planned, [{ label: 'QA-P580', value: 'equipo nuevo · US$ 96.50' }]);
    const markup = html(input);
    assert.match(markup, /QA-P580/);
    assert.match(markup, /US\$ 96\.50/);
    assert.match(markup, />Confirmar</);
    assert.doesNotMatch(markup, /Precio de contrato|<del/);
    assert.equal(markup.split('Importar un precio de Proveedor QA').length - 1, 1, 'el título de la acción se dice una sola vez (título informativo o aviso)');
  }
  // Confirmada o rechazada, la tarjeta del turno sigue diciendo qué era.
  const input = cardOf(pending, 'Guardar escaneo');
  for (const resolution of ['applied', 'rejected']) {
    const after = turnOf(input, { [pending.actionId!]: resolution });
    assert.equal(after.status, resolution);
    assert.deepEqual(after.planned, input.planned);
    assert.equal(after.plannedTitle, input.plannedTitle);
    assert.match(html(after), /US\$ 96\.50/);
  }
  llm.assertDone();
  resetAssistantToolPorts();
  resetScanDrafts();
}

// ── 2. set_commercial_status: la decisión antes → después, nunca el precio de contrato ─────────────────────────────────
{
  reset([project('p-commercial')]);
  const pending = await run('set_commercial_status', { id: 'p-commercial', status: 'approved' });
  assert.equal(pending.status, 'pending_confirmation', pending.error?.message);
  const input = cardOf(pending, 'Decisión comercial');
  const view = buildChangeCardView(input);
  assert.equal(view.results.kind, 'none');
  assert.deepEqual(view.planned, [{ label: 'Decisión comercial', value: 'En espera de aprobación → Aprobada' }]);
  assert.match(view.plannedTitle!, /decisión Aprobada$/);
  const markup = html(input);
  assert.match(markup, /En espera de aprobación → Aprobada/);
  assert.match(markup, /decisión Aprobada/);
  assert.doesNotMatch(markup, /Precio de contrato|Inversión neta|<del/);
  assert.match(html(turnOf(input, { [pending.actionId!]: 'rejected' })), /En espera de aprobación → Aprobada/);
}

// ── 3. get_proposal_state: ahorro anual en kWh, como el Simulador ──────────────────────────────────────────────────────
{
  const noPanels = project('p-incomplete');
  noPanels.specs = { ...noPanels.specs, panels: [] };
  reset([
    project('p-net', gridConnectionFields('grid_export')),
    project('p-zero', gridConnectionFields('zero_export')),
    project('p-isla', { ...gridConnectionFields('off_grid'), supplyAlternative: 'no_comparison' }),
    noPanels,
  ]);
  const mode = energyCalculationMode(effectiveFeatureSettings(s()));
  const state = async (proposalId: string) => {
    const response = await run('get_proposal_state', { proposalId });
    assert.equal(response.status, 'ok', response.error?.message);
    const size = JSON.stringify(response).length;
    assert.ok(size < 6_000, `get_proposal_state(${proposalId}) ocupa ${size} bytes`);
    return response.results.after!;
  };
  const values: number[] = [];
  for (const id of ['p-net', 'p-zero']) {
    const after = await state(id);
    assert.ok(after.complete, id);
    const months = calculateProjectFinancialSummary(s().projects.find((p) => p.id === id)!, mode).monthlyBreakdown;
    const expected = Math.round(months.reduce((sum, m) => sum + (m.effectiveSavedKWh || (m.solarSelfConsumedKWh + (m.netExportCreditKWh || 0))), 0) * 10) / 10;
    assert.ok(expected > 0);
    assert.equal(after.complete && after.metrics.annualSavingsKWh, expected, id);
    values.push(expected);
  }
  assert.notEqual(values[0], values[1], 'inyección cero y medición neta ahorran distinto');
  const island = await state('p-isla');
  assert.ok(island.complete);
  assert.equal(island.complete && 'annualSavingsKWh' in island.metrics, false, 'aislado sin comparación: sin ahorro');
  const incomplete = await state('p-incomplete');
  assert.equal(incomplete.complete, false);
  assert.doesNotMatch(JSON.stringify(incomplete), /annualSavingsKWh/);
}

console.log('PASS: confirmaciones informativas (escáner y decisión comercial) y ahorro anual en kWh en get_proposal_state.');
