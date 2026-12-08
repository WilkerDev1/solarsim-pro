// Lote C del análisis de los registros reales del asistente (7 y 8 de diciembre de 2026): el modelo falló o dio falsas alarmas
// por información que faltaba en los resultados de sus herramientas, no por falta de reglas.
//  C1. El resumen de la propuesta trae el precio del kWh (US$, RD$ y procedencia), si la tarifa factura potencia, el ITBIS y el
//      margen de cada extra, los anexos manuales y el total de mano de obra.
//  Y la unidad de cada ruta editable sale del registro de campos (para pintarla en la declaración).
import assert from 'node:assert/strict';
import { useSimulationStore } from '../store/useSimulationStore';
import { BENCHMARK_PROJECT } from '../engine/referenceCase';
import { assistantOwner } from '../features/assistant/tools';
import { executeAssistantToolset, listAssistantToolset } from '../features/agentTools/appAssistant/toolset';
import { editableFieldPaths, editablePathsDigest, proposalStateSummary } from '../domain/proposalSnapshot';
import { PROJECT_FIELDS, fieldCurrency, fieldUnit } from '../domain/projectFields';
import type { AttachedPDFDocument, ProjectSimulation } from '../types';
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
    manual('a1', 'Factura WILDFIRE'),
    manual('a2', 'Ficha del panel', { origin: 'catalog', catalogItemId: 'eq-mod-cs-620' }),
    manual('a3', 'Plano de techo', { enabled: false }),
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
assert.equal(r.proposal?.energyPrice.dopPerKWh, Math.round(current().rates.energyCostPerKWh * 61.1 * 100) / 100);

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


console.log('PASS: resumen de la propuesta con precio del kWh, potencia de la tarifa, ITBIS y margen de extras, anexos manuales y mano de obra; unidades por ruta.');
