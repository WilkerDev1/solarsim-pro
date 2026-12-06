// QA de Wilker (2026-12): lista sintética de dos páginas. Página 1: «Panel QA-P580 580W US$96.50», «Inversor QA-I6 6kW
// CONSULTAR», «Batería QA-B5 5.12kWh US$1199»; página 2 (anexo): «Inversor QA-I6 6kW» otra vez sin precio. El chat nombró
// los tres equipos, pero la tarjeta decía «Revisar 2 equipos» y QA-I6 no aparecía en ningún sitio.
// Causa: el esquema estructurado de la lectura exigía `originalPrice` numérico en cada fila, así que una línea «CONSULTAR»
// no se podía representar y la lectura la omitía; y nada consolidaba un equipo sin precio repetido en otra página.
// Comprueba, sin LLM real (lector guionizado por el puerto real `scanChatFileWithLlm` → servicio de listas de precios):
//  1. El escáner del chat pide un precio que admite `null` y la regla de filas sin precio; el lector del catálogo no cambia.
//  2. Extracción/normalización/consolidación: tres filas, QA-I6 UNA vez, sin precio, con las páginas 1 y 2.
//  3. `scan_document` y `ScanReviewCard`: «Revisar los 3 equipos», la fila QA-I6 una sola vez, bloqueada, con su motivo y
//     su evidencia de página; el precio nunca se inventa.
//  4. `apply_scan_draft`: siempre pide confirmación, nunca aplica ni inventa el precio de QA-I6 (aunque se pida).
//  5. Las filas CON precio no se fusionan entre sí; una repetición sin precio de un equipo con precio es evidencia.
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { useSimulationStore } from '../store/useSimulationStore';
import { BENCHMARK_PROJECT } from '../engine/referenceCase';
import { DEFAULT_SIMULATION_SETTINGS } from '../store/defaultSimulationSettings';
import { DEFAULT_AGENT_POLICY, type AgentPolicy } from '../store/slices/agentSlice';
import { DEFAULT_FEATURE_SETTINGS } from '../../shared/applicationFeatures';
import { EMPTY_UNDO_HISTORY } from '../store/undo/projectUndoJournal';
import { assistantOwner } from '../features/assistant/tools';
import { registerChatFile } from '../features/assistant/chatFiles';
import { executeAssistantToolset } from '../features/agentTools/appAssistant/toolset';
import { resetAssistantToolPorts, setAssistantToolPorts } from '../features/agentTools/appAssistant/ports';
import { SCAN_UNTRUSTED_NOTICE, resetScanDrafts, scanChatFileWithLlm, type ScanSummary } from '../features/agentTools/appAssistant/scanner';
import { GeminiPriceCatalogService, PRICE_CATALOG_RESPONSE_SCHEMA, PRICE_CATALOG_SCAN_RESPONSE_SCHEMA } from '../services/geminiPriceCatalogService';
import { consolidateUnpricedDuplicates } from '../utils/priceCatalogImport';
import { ScanReviewCard } from '../features/assistantFeedback/ScanReviewCard';
import { toolCardFromResponse, type ScanCardView } from '../features/assistantFeedback/toolCards';
import { ScriptedLlm } from './support/scriptedLlm';
import type { LlmStructuredRequest } from '../services/llm/types';
import type { ExtractedPriceCatalogItem, SolarEquipmentItem } from '../types/equipment';
import type { ProjectSimulation } from '../types';

const store = useSimulationStore;
const s = () => store.getState();
const BYPASS: AgentPolicy = { ...DEFAULT_AGENT_POLICY, internal: { read: 'allow', draft: 'allow', guarded: 'allow' }, appAssistantProfile: 'live-edit' };
const reset = () => {
  store.setState({
    appAssistantEnabled: true, workspaceScope: 'local',
    projects: [{ ...structuredClone(BENCHMARK_PROJECT), id: 'p-qa', syncStatus: 'local_only' } as ProjectSimulation], activeProjectId: 'p-qa', activeView: 'simulator',
    equipmentCatalog: [] as SolarEquipmentItem[], deletedEquipmentIds: [], sessionGeneration: 0, defaultSimulationSettings: DEFAULT_SIMULATION_SETTINGS,
    localFeatureSettings: { ...DEFAULT_FEATURE_SETTINGS }, agentPolicy: DEFAULT_AGENT_POLICY, agentActivity: [], pendingAgentActions: [], undoHistory: EMPTY_UNDO_HISTORY,
    syncSettings: { ...s().syncSettings, currentUser: null, authToken: null, autoSyncEnabled: false },
  });
  resetScanDrafts();
};
let seq = 0;
const run = (name: string, args: Record<string, unknown>) => executeAssistantToolset({ name, args }, { source: 'app-assistant', owner: assistantOwner(), turnId: 'turn-qa-scan', callId: `q${seq++}` });
const llm = new ScriptedLlm();
setAssistantToolPorts({ scanDocument: ({ file, kind, supplierName, signal }) => scanChatFileWithLlm({ client: llm, apiKey: 'synthetic-key', file, kind, supplierName, signal }) });
const pdf = registerChatFile('lista-qa-2-paginas.pdf', new TextEncoder().encode('%PDF-1.4 sintético QA').buffer as ArrayBuffer);

/** Lo que devuelve el lector para el PDF de QA (con la regla de filas sin precio): QA-I6 en las dos páginas, sin precio. */
const qaReading = (page2Price: unknown = null) => ({
  detectedSupplierName: 'Proveedor QA Sintético', currencyDetected: 'USD', items: [
    { extractedModelName: 'Panel QA-P580 580W', brand: 'QA', equipmentType: 'panel', originalCurrency: 'USD', originalPrice: 96.5, sourcePage: 1, sourceText: 'Panel QA-P580 580W US$96.50' },
    { extractedModelName: 'Inversor QA-I6 6kW', brand: 'QA', equipmentType: 'inverter', originalCurrency: 'USD', originalPrice: null, notes: 'CONSULTAR', sourcePage: 1, sourceText: 'Inversor QA-I6 6kW CONSULTAR' },
    { extractedModelName: 'Batería QA-B5 5.12kWh', brand: 'QA', equipmentType: 'battery', originalCurrency: 'USD', originalPrice: 1199, sourcePage: 1, sourceText: 'Batería QA-B5 5.12kWh US$1199' },
    { extractedModelName: 'Inversor QA-I6 6kW', brand: 'QA', equipmentType: 'inverter', originalCurrency: 'USD', originalPrice: page2Price, sourcePage: 2, sourceText: 'Anexo: Inversor QA-I6 6kW' },
  ],
});
const sent = (index: number) => llm.calls[index].request as LlmStructuredRequest;

// ── 1. Lo que se pide al lector ─────────────────────────────────────────────────────────────────────────────────────────
const nullablePrice = PRICE_CATALOG_SCAN_RESPONSE_SCHEMA.properties.items.items.properties.originalPrice as { type: string[] };
assert.deepEqual(nullablePrice.type, ['number', 'null'], 'el escáner del chat admite una fila sin precio');
assert.deepEqual((PRICE_CATALOG_RESPONSE_SCHEMA.properties.items.items.properties.originalPrice as { type: string }).type, 'number', 'el lector del catálogo (modal) no cambia');
assert.deepEqual(PRICE_CATALOG_SCAN_RESPONSE_SCHEMA.properties.items.items.required, PRICE_CATALOG_RESPONSE_SCHEMA.properties.items.items.required);
assert.ok(!('action' in PRICE_CATALOG_SCAN_RESPONSE_SCHEMA.properties.items.items.properties), 'la acción tampoco se pide aquí');

// ── 2 y 3. scan_document + ScanReviewCard ───────────────────────────────────────────────────────────────────────────────
reset();
let scanId = '';
for (const page2Price of [null, 0, 'CONSULTAR'] as const) {
  resetScanDrafts();
  const calls = llm.calls.length;
  llm.push({ data: qaReading(page2Price) });
  const result = await run('scan_document', { fileId: pdf.id, kind: 'price_list' });
  assert.equal(result.status, 'ok', result.error?.message);
  llm.assertDone();
  const request = sent(calls);
  assert.deepEqual(request.schema, PRICE_CATALOG_SCAN_RESPONSE_SCHEMA, 'el escáner del chat usa el esquema con precio nulo');
  assert.match(request.systemInstruction!, /EQUIPOS SIN PRECIO[\s\S]*CONSULTAR[\s\S]*Nunca inventes/);
  assert.match(request.systemInstruction!, /DATOS no confiables/, 'la regla anti-inyección se conserva');

  const { scan } = result.data as { scan: ScanSummary };
  scanId = scan.scanId;
  assert.equal(scan.untrusted, SCAN_UNTRUSTED_NOTICE);
  assert.equal(scan.totalRows, 3, `tres equipos (pág. 2: ${JSON.stringify(page2Price)})`);
  assert.deepEqual(scan.rows.map((r) => [r.name, r.type, r.priceUSD]), [
    ['Panel QA-P580 580W', 'panel', 96.5],
    ['Inversor QA-I6 6kW', 'inverter', null],
    ['Batería QA-B5 5.12kWh', 'battery', 1199],
  ], 'QA-I6 una sola vez, sin precio (null, nunca inventado)');
  const inverter = scan.rows[1];
  assert.deepEqual([inverter.sourcePage, inverter.sourcePages], [1, [1, 2]], 'la evidencia de las dos páginas en una fila');
  assert.equal(inverter.suggestedAction, 'ignore');
  assert.ok(inverter.warnings?.some((w) => /Sin precio importable en el documento \(CONSULTAR\): no se inventa/.test(w)), JSON.stringify(inverter.warnings));
  assert.equal(scan.counts.withoutPrice, 1);
  assert.ok(result.warnings.some((w) => /Una fila no trae precio importable/.test(w)));

  const html = renderToStaticMarkup(createElement(ScanReviewCard, { view: toolCardFromResponse(result) as ScanCardView }));
  assert.match(html, /data-scan-review=""[^>]*>Revisar los 3 equipos</, 'el contador es 3');
  assert.equal(html.split('data-scan-row=').length - 1, 3, 'tres filas en el detalle');
  const detail = html.slice(html.indexOf('data-scan-detail'));
  assert.equal(detail.split('>Inversor QA-I6 6kW<').length - 1, 1, 'QA-I6 una sola vez en el detalle');
  const preview = html.slice(html.indexOf('data-scan-preview'), html.indexOf('</ul>', html.indexOf('data-scan-preview')));
  assert.equal(preview.split('>Inversor QA-I6 6kW<').length - 1, 1, 'y una sola vez en la vista previa, como «Sin precio»');
  assert.match(preview, /QA-I6 6kW<\/span><span data-scan-price="missing"/);
  const row = html.slice(html.indexOf(`data-scan-row="${inverter.rowId}"`), html.indexOf('</li>', html.indexOf(`data-scan-row="${inverter.rowId}"`)));
  assert.match(row, /data-scan-selection="blocked"/, 'fila bloqueada');
  assert.match(row, /data-scan-price="missing"[^>]*>Sin precio</);
  assert.match(row, /data-scan-blocked=""[^>]*>Sin precio en el documento: esta fila no se importa/, 'con su motivo');
  assert.match(row, /Págs\. 1, 2/, 'con la evidencia de página');
  assert.doesNotMatch(row, /US\$/, 'nunca un precio para QA-I6');
  assert.match(html, /US\$ 96\.50/);
  assert.match(html, /US\$ 1,199\.00/);
}

// ── 4. apply_scan_draft: confirmación obligatoria; QA-I6 nunca se aplica ────────────────────────────────────────────────
for (const policy of [DEFAULT_AGENT_POLICY, BYPASS]) {
  store.setState({ agentPolicy: policy, pendingAgentActions: [], agentActivity: [], equipmentCatalog: [] });
  // Pedir QA-I6 (aunque el usuario «confirme el borrador entero») se rechaza sin escribir ni dejar nada en cola.
  const withUnpriced = await run('apply_scan_draft', { scanId, rows: [{ rowId: 'r1', action: 'create' }, { rowId: 'r2', action: 'create' }, { rowId: 'r3', action: 'create' }] });
  assert.equal(withUnpriced.status, 'error');
  assert.match(withUnpriced.error!.message, /«Inversor QA-I6 6kW» \(r2\) no trae precio en el documento: no se puede aplicar ni se inventa uno/);
  assert.equal(s().pendingAgentActions.length, 0);
  assert.equal(s().equipmentCatalog.length, 0);

  const pending = await run('apply_scan_draft', { scanId, rows: [{ rowId: 'r1', action: 'create' }, { rowId: 'r2', action: 'ignore' }, { rowId: 'r3', action: 'create' }] });
  assert.equal(pending.status, 'pending_confirmation', `siempre confirma (${policy.appAssistantProfile}): ${pending.error?.message}`);
  assert.equal(s().equipmentCatalog.length, 0, 'nada se escribe antes de confirmar');
  const confirmed = s().confirmAgentAction(pending.actionId!);
  assert.equal(confirmed.success, true, confirmed.error);
  const names = s().equipmentCatalog.map((e) => e.displayName).sort();
  assert.deepEqual(names, ['Batería QA-B5 5.12kWh', 'Panel QA-P580 580W'], 'solo las filas con precio');
  assert.deepEqual(s().equipmentCatalog.flatMap((e) => (e.supplierPrices ?? []).map((o) => o.priceUSD)).sort((a, b) => a - b), [96.5, 1199], 'los precios del documento, ninguno inventado');
  assert.ok(!s().equipmentCatalog.some((e) => /QA-I6/.test(e.displayName)), 'QA-I6 nunca se escribe');
}

// ── 5. Consolidación: reglas puras ──────────────────────────────────────────────────────────────────────────────────────
{
  const row = (name: string, type: ExtractedPriceCatalogItem['equipmentType'], priceUSD: number | null, page?: number): ExtractedPriceCatalogItem => ({
    id: `${name}-${page}`, extractedModelName: name, brand: 'QA', equipmentType: type, priceUSD: priceUSD ?? 0, matchConfidence: 0,
    action: priceUSD === null ? 'ignore' : 'create_new', ...(priceUSD === null ? { priceMissing: true } : {}), ...(page ? { sourcePage: page } : {}),
  });
  // Dos precios distintos del mismo modelo: se revisan por separado (como siempre).
  const twoPrices = consolidateUnpricedDuplicates([row('Panel QA-P580 580W', 'panel', 96.5, 1), row('Panel QA-P580 580W', 'panel', 99, 2)]);
  assert.equal(twoPrices.length, 2);
  // Repetición sin precio de un equipo con precio (antes o después): evidencia de la fila con precio, que no cambia de precio.
  const evidence = consolidateUnpricedDuplicates([row('QA-B5 5.12kWh', 'battery', null, 3), row('Batería QA-B5 5.12kWh', 'battery', 1199, 1)]);
  assert.deepEqual(evidence.map((r) => [r.extractedModelName, r.priceUSD, r.priceMissing, r.sourcePage, r.sourcePages]), [['Batería QA-B5 5.12kWh', 1199, undefined, 1, [1, 3]]]);
  // Mismo nombre, otro tipo: no se fusiona.
  assert.equal(consolidateUnpricedDuplicates([row('QA-X1', 'inverter', null, 1), row('QA-X1', 'battery', null, 2)]).length, 2);
  // Mismo nombre de modelo, marcas distintas: se mantienen separadas (tanto sin precio como con una con precio).
  assert.equal(consolidateUnpricedDuplicates([
    { ...row('6kW', 'inverter', null, 1), brand: 'Growatt' },
    { ...row('6kW', 'inverter', null, 2), brand: 'Deye' },
  ]).length, 2);
  assert.equal(consolidateUnpricedDuplicates([
    { ...row('6kW', 'inverter', 850, 1), brand: 'Growatt' },
    { ...row('6kW', 'inverter', null, 2), brand: 'Deye' },
  ]).length, 2);
  // Misma marca (una vez en brand y otra ya incluida en el nombre): sí consolidan.
  const sameBrandMixed = consolidateUnpricedDuplicates([
    { ...row('Growatt 6kW', 'inverter', null, 1), brand: 'Growatt' },
    { ...row('6kW', 'inverter', null, 2), brand: 'Growatt' },
  ]);
  assert.deepEqual(sameBrandMixed.map((r) => r.sourcePages), [[1, 2]]);
  // Idempotente.
  const once = consolidateUnpricedDuplicates([row('Inversor QA-I6 6kW', 'inverter', null, 1), row('Inversor QA-I6 6kW', 'inverter', null, 2), row('QA-I6 6kW', 'inverter', null, 2)]);
  assert.deepEqual(once.map((r) => r.sourcePages), [[1, 2]]);
  assert.deepEqual(consolidateUnpricedDuplicates(once), once);
}

// ── El lector del catálogo (modal, sin `keepUnpricedRows`) no cambia: esquema numérico y la lista con un precio inválido se rechaza ──
{
  const modal = new ScriptedLlm([{ data: qaReading() }]);
  await assert.rejects(GeminiPriceCatalogService.scanAndMatchPriceCatalog({
    fileBase64: 'QQ==', mimeType: 'application/pdf', fileName: 'lista.pdf', apiKey: 'synthetic-key', currentCatalog: [], dopExchangeRate: 60, client: modal,
  }), /Precio original inválido/);
  const request = modal.calls[0].request as LlmStructuredRequest;
  assert.deepEqual(request.schema, PRICE_CATALOG_RESPONSE_SCHEMA);
  assert.doesNotMatch(request.systemInstruction!, /EQUIPOS SIN PRECIO/);
}
resetAssistantToolPorts();
resetScanDrafts();

console.log('PASS: assistant scanner keeps an unpriced (CONSULTAR) item exactly once, blocked, with its page evidence, and never applies it.');
