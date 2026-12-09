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
import { averageBlockEnergyRateDOP } from '../../shared/tariffRules';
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


console.log('PASS: resumen de la propuesta con precio del kWh, potencia de la tarifa, ITBIS y margen de extras, anexos manuales y mano de obra; unidades por ruta.');
