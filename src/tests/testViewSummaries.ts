import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { BENCHMARK_PROJECT } from '../engine/referenceCase';
import { calculateProjectFinancialSummary } from '../engine/financeEngine';
import { migrateLegacySpecs } from '../../shared/equipment';
import { resolveAssumptions } from '../../shared/assumptions';
import { gridConnectionFields } from '../../shared/gridConnection';
import { DEFAULT_RD_TARIFF_MATRIX } from '../data/rdTariffs';
import { proposalCompleteness } from '../domain/proposalCompleteness';
import { referenceRatesPatch } from '../components/simulator/params/sections/rates/ratesLogic';
import { UNVERIFIED_ESTIMATE_LABEL, buildBillBreakdown, unverifiedAssumptions } from '../components/simulator/params/sections/rates/tariffPresentation';
import {
  amountDOP, billSavingsPresentation, buildEnergySummary, buildPriceSummary, buildReturnStrip, buildSystemSummary, usd, wholeDOP,
} from '../components/simulator/tabs/summary/viewSummaries';
import { EnergyBillSummary, PriceSystemSummary, ReturnSummaryStrip } from '../components/simulator/tabs/summary/ViewSummaryPanels';
import type { LegacyProjectSpecs, ProjectSimulation, SystemSpecs, UtilityRates } from '../types';

/**
 * F2 del rediseño del dock: los resúmenes al pie de Energía, Cotización y Retorno muestran exactamente las cifras que
 * mostraba el dock (las del motor y de `tariffPresentation.ts`), con los mismos casos ocultos, y nunca entran al PDF.
 */

const h = React.createElement;
const close = (actual: number, expected: number, message: string, tolerance = 1e-9) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${message}: ${actual} ≠ ${expected}`);
const stat = (stats: { id: string; value: string }[], id: string) => stats.find((item) => item.id === id)?.value;

const legacySpecs = (extra: Partial<LegacyProjectSpecs> = {}): SystemSpecs => migrateLegacySpecs({
  isDetailed: true, pricePerWattUSD: 1.13, panelPowerW: 600, panelCount: 8, autoCalculatePanels: false, panelBrandModel: 'Panel (600W)',
  inverterPowerKW: 5, inverterCount: 1, inverterBrandModel: 'Inversor (5 kW)', hasBattery: false, batteryCapacityKWh: 0, batteryCount: 0,
  dopExchangeRate: 60, saleMarginMultiplier: 1.25, panelUnitPriceUSD: 100, inverterUnitPriceUSD: 1500, batteryUnitPriceUSD: 2000,
  installationUnitPriceUSD: 170, systemLosses: 14, annualDegradation: 0.5, batteryDOD: 90, ...extra,
} as LegacyProjectSpecs);

const referencePatch = referenceRatesPatch({ matrix: DEFAULT_RD_TARIFF_MATRIX, avgMonthlyConsumption: 400, dopExchangeRate: 60 }, 'EDESUR', 'BTS1');

const project = (rates: Partial<UtilityRates> = {}, specs: SystemSpecs = legacySpecs(), monthly = 400): ProjectSimulation => ({
  ...structuredClone(BENCHMARK_PROJECT),
  id: 'view-summaries',
  client: { ...structuredClone(BENCHMARK_PROJECT.client), province: 'Santiago', distributor: 'EDESUR', tariffCode: 'BTS1' },
  specs,
  rates: {
    distributor: 'EDESUR', tariffCode: 'BTS1', targetCoveragePct: 95, currency: 'USD', usdExchangeRate: 60, gridExportFeePct: 25, annualEnergyInflationPct: 3.5,
    netMeteringRegime: 'sie007_2026', ...referencePatch, ...rates,
  } as UtilityRates,
  financials: { ...structuredClone(BENCHMARK_PROJECT.financials), customITBISSavedUSD: 0 },
  monthlyConsumption: Array(12).fill(monthly),
});

const complete = (p: ProjectSimulation) => {
  const completeness = proposalCompleteness(p);
  assert.equal(completeness.incomplete, false, 'la propuesta de prueba está completa');
  return completeness;
};

// 1. Energía: la factura del resumen es la de `buildBillBreakdown` (la tabla del dock), en ambos modos de cálculo.
for (const mode of ['legacy', 'self_consumption'] as const) {
  const p = project();
  const breakdown = buildBillBreakdown(p, mode)!;
  const view = buildEnergySummary(p, mode, complete(p))!;
  assert.ok(view, `${mode}: hay resumen con factura por bloques`);
  close(view.totalBeforeDOP, breakdown.totalBeforeDOP, `${mode}: total sin sistema`);
  close(view.totalAfterDOP, breakdown.totalAfterDOP, `${mode}: total con sistema`);
  // Solo presentación: el ahorro del resumen es el de la factura (sin − con), sin la liquidación anual, que va aparte.
  close(view.savingsPerMonthDOP, breakdown.totalBeforeDOP - breakdown.totalAfterDOP, `${mode}: ahorro al mes = factura sin − con sistema`);
  assert.equal(view.savings, wholeDOP(breakdown.totalBeforeDOP - breakdown.totalAfterDOP));
  assert.doesNotMatch(view.tip, /El ahorro suma/);
  assert.match(view.tip, /una vez al año/);
  assert.equal(view.before, wholeDOP(breakdown.totalBeforeDOP));
  assert.equal(view.after, wholeDOP(breakdown.totalAfterDOP));
  assert.equal(view.totalBefore, amountDOP(breakdown.totalBeforeDOP));
  assert.equal(view.totalAfter, amountDOP(breakdown.totalAfterDOP));
  assert.equal(view.reductionChip, `−${Math.round((1 - breakdown.totalAfterDOP / breakdown.totalBeforeDOP) * 100)} %`);
  assert.ok(view.reduces);
  for (const line of view.lines) {
    const source = breakdown.lines.find((item) => item.id === line.id)!;
    assert.equal(line.label, source.label, 'mismo rótulo que el dock');
    assert.equal(line.after, amountDOP(source.afterDOP));
  }
  assert.equal(view.settlement, null, 'precio de liquidación de fábrica (0): sin línea de liquidación, como el dock');
  // Mismo texto que el ⓘ de supuestos del dock.
  const items = unverifiedAssumptions(p.rates);
  assert.equal(view.assumptionsTip, [`${UNVERIFIED_ESTIMATE_LABEL}:`, ...items.map((item) => `• ${item.title}: ${item.valueText}. ${item.note}`)].join('\n'));
  assert.match(view.tip, /12 meses/);
  assert.match(view.tip, /BTS1/);
}

// 2. Liquidación anual y cargo por uso de la red con excedente inyectado.
{
  const exporting = project({ annualCreditSettlementDOPPerKWh: 5, gridUseChargeDOPPerKWh: 4 }, legacySpecs(), 150);
  const breakdown = buildBillBreakdown(exporting)!;
  const view = buildEnergySummary(exporting, 'legacy', complete(exporting))!;
  assert.ok(breakdown.settlementPerMonthDOP > 0, 'hay remanente liquidado');
  assert.equal(view.settlement, `RD$${amountDOP(breakdown.settlementPerMonthDOP)}`);
  close(view.settlementPerMonthDOP, breakdown.settlementPerMonthDOP, 'liquidación por mes');
  close(view.savingsPerMonthDOP, breakdown.totalBeforeDOP - breakdown.totalAfterDOP, 'con liquidación, el ahorro sigue siendo solo de factura');
  assert.ok(view.savingsPerMonthDOP < breakdown.savingsPerMonthDOP, 'la liquidación no se suma al ahorro');
  // Retorno: la liquidación como dato secundario, no sumado.
  const exportingSummary = calculateProjectFinancialSummary(exporting);
  const exportingStrip = buildReturnStrip(exportingSummary, complete(exporting), view);
  // Con poco consumo y cargo por uso de la red, la factura con sistema sube: la franja lo dice sin signo menos.
  assert.equal(view.savingsKind, 'pays_more');
  assert.equal(stat(exportingStrip.stats, 'savings'), `Paga ${view.savings} más`);
  assert.equal(exportingStrip.stats.find((item) => item.id === 'savings')?.note, `Más ${view.settlement}/mes por liquidación anual (aparte)`);
  assert.match(exportingStrip.tip, /una vez al año/);
  const exportingHtml = renderToStaticMarkup(h(EnergyBillSummary, { view }));
  assert.ok(exportingHtml.includes(`Más <span class="font-mono font-semibold text-slate-900">${view.settlement}</span>/mes por liquidación anual del crédito (estimado)`), 'línea gris de la liquidación');
  assert.ok(renderToStaticMarkup(h(ReturnSummaryStrip, { view: exportingStrip })).includes('por liquidación anual (aparte)'));
  const gridUse = view.lines.find((line) => line.id === 'gridUse');
  assert.ok(gridUse, 'con cargo, la fila de uso de la red se muestra');
  assert.equal(gridUse.before, '—', 'sin sistema no hay cargo por uso de la red');
  assert.equal(gridUse.after, amountDOP(breakdown.lines[2].afterDOP));
}

// 2b. La factura con sistema sube (o no cambia): «Paga RD$X más al mes» sin signo menos, chip «+N %» sin verde; 0 → «Sin cambio».
{
  const p = project();
  const base = buildEnergySummary(p, 'legacy', complete(p))!;
  const total = (before: number, after: number) => ({ ...base, totalBeforeDOP: before, totalAfterDOP: after });
  const describe = (before: number, after: number) => {
    const savings = before - after;
    return { savingsPerMonthDOP: savings, ...billSavingsPresentation(before, after) };
  };
  const up = describe(6270, 10665);
  assert.equal(up.savingsKind, 'pays_more');
  assert.equal(up.savingsText, 'Paga RD$4,395 más al mes');
  assert.equal(up.reductionChip, '+70 %');
  assert.equal(up.reduces, false);
  assert.doesNotMatch(up.savingsText, /-|−/, 'sin signo menos');
  const same = describe(5000, 5000.2);
  assert.equal(same.savingsKind, 'no_change');
  assert.equal(same.savingsText, 'Sin cambio en la factura');
  assert.equal(same.reductionChip, '0 %');
  const down = describe(10528, 499);
  assert.equal(down.savingsKind, 'saves');
  assert.equal(down.savingsText, 'Ahorra RD$10,029 al mes');
  assert.equal(down.reductionChip, '−95 %');
  // Panel y franja de Retorno con la factura al alza.
  const upView = { ...total(6270, 10665), ...billSavingsPresentation(6270, 10665), savingsPerMonthDOP: -4395, settlement: null };
  const upHtml = renderToStaticMarkup(h(EnergyBillSummary, { view: upView }));
  assert.ok(upHtml.replace(/<[^>]+>/g, '').includes('Paga RD$4,395 más al mes'), 'el panel dice «Paga … más al mes»');
  assert.match(upHtml, /bg-rose-50[^"]*">\+70 %/, 'chip al alza en tono negativo');
  assert.doesNotMatch(upHtml, /Ahorra/);
  assert.doesNotMatch(upHtml, /RD\$-/);
  assert.doesNotMatch(upHtml, /bg-emerald-700/, 'chip sin verde');
  assert.doesNotMatch(upHtml, /text-emerald-700/, 'total con sistema sin acento');
  const summary = calculateProjectFinancialSummary(p);
  const upStrip = buildReturnStrip(summary, complete(p), upView);
  assert.equal(stat(upStrip.stats, 'savings'), 'Paga RD$4,395 más');
  assert.equal(upStrip.stats.find((item) => item.id === 'savings')?.label, 'Diferencia al mes');
  const sameView = { ...total(5000, 5000.2), ...billSavingsPresentation(5000, 5000.2), savingsPerMonthDOP: -0.2, settlement: null };
  assert.match(renderToStaticMarkup(h(EnergyBillSummary, { view: sameView })), /Sin cambio en la factura/);
  assert.equal(stat(buildReturnStrip(summary, complete(p), sameView).stats, 'savings'), 'Sin cambio');
  assert.equal(stat(buildReturnStrip(summary, complete(p), base).stats, 'savings'), base.savings);
}

// 3. Sin medición neta (inyección cero): misma factura del dock, sin fila de uso de la red (vale 0 en los dos lados).
{
  const zero = project({ ...gridConnectionFields('zero_export') });
  const breakdown = buildBillBreakdown(zero)!;
  const view = buildEnergySummary(zero, 'legacy', complete(zero))!;
  assert.ok(view, 'inyección cero: el dock mostraba la tabla');
  close(view.totalAfterDOP, breakdown.totalAfterDOP, 'inyección cero: total con sistema');
  assert.deepEqual(view.lines.map((line) => line.id), ['fixed', 'energy']);
  assert.equal(view.assumptionsTip, null, 'sin inyección no hay supuestos sin verificar');
}

// 4. Casos que el dock no mostraba: precio escalar, régimen anterior, aislado y propuesta incompleta.
{
  assert.equal(buildEnergySummary(project({ energyRateSource: 'manual' }), 'legacy'), null, 'precio tecleado');
  assert.equal(buildEnergySummary(project({ netMeteringRegime: 'legacy_retention' }), 'legacy'), null, 'régimen anterior');
  assert.equal(buildEnergySummary(project({ ...gridConnectionFields('off_grid') }), 'legacy'), null, 'aislado');
  const incomplete = { ...project(), monthlyConsumption: Array(12).fill(0) };
  assert.equal(buildEnergySummary(incomplete, 'legacy', proposalCompleteness(incomplete)), null, 'incompleta: sin cifras');
}

// 5. Sistema y precio, desglosado sin batería: cifras de las franjas del dock.
{
  const p = project();
  const summary = calculateProjectFinancialSummary(p);
  const completeness = complete(p);
  const system = buildSystemSummary(p, summary, completeness);
  assert.deepEqual(system.stats.map((item) => item.id), ['dc', 'ac', 'dcac']);
  assert.equal(stat(system.stats, 'dc'), '4.80 kWp');
  assert.equal(stat(system.stats, 'ac'), '5.0 kW');
  assert.equal(stat(system.stats, 'dcac'), '0.96');
  assert.equal(system.caption, '8 paneles · 1 inversor');

  const price = buildPriceSummary(p, summary, completeness);
  const matrix = summary.costMatrix;
  const cents = (value: number) => Math.round(value * 100) / 100;
  assert.equal(price.mode, 'cost_matrix');
  assert.deepEqual(price.stats.map((item) => item.label), ['Costo /Wp', 'Ganancia /Wp', 'Venta /Wp', 'Venta /kWp', 'Total de venta']);
  assert.equal(stat(price.stats, 'costWp'), `$${cents(matrix.costPerWattUSD).toFixed(2)}`);
  assert.equal(stat(price.stats, 'saleWp'), `$${cents(matrix.salePricePerWattUSD).toFixed(2)}`);
  {
    const diff = cents(cents(matrix.salePricePerWattUSD) - cents(matrix.costPerWattUSD));
    assert.equal(stat(price.stats, 'profitWp'), `${diff < 0 ? '−' : '+'}$${Math.abs(diff).toFixed(2)}`);
  }
  assert.equal(stat(price.stats, 'saleKWp'), `$${usd(matrix.precioKilosVentasUSD)}`);
  assert.equal(stat(price.stats, 'total'), `$${usd(summary.grossInvestmentUSD)}`);
  assert.equal(price.stats.filter((item) => item.tone === 'accent').length, 1, 'un solo acento: el total');
  const assumptions = resolveAssumptions(p);
  assert.equal(price.caption, `Margen 25 % · ${assumptions.saleMarginMultiplier.toFixed(2)}× · tasa RD$${assumptions.dopExchangeRate}`);
}

// 6. Con batería (uno y dos modelos): energía útil y autonomía del motor; capacidad total solo con varios modelos.
{
  const specs = legacySpecs({ hasBattery: true, batteryCapacityKWh: 5, batteryCount: 2 });
  const p = project({}, specs);
  const summary = calculateProjectFinancialSummary(p);
  const system = buildSystemSummary(p, summary, complete(p));
  assert.deepEqual(system.stats.map((item) => item.id), ['dc', 'ac', 'dcac', 'usable', 'autonomy']);
  assert.equal(stat(system.stats, 'usable'), `${summary.batteryUsableKWh} kWh`);
  assert.equal(stat(system.stats, 'autonomy'), `~${summary.batteryBackupAutonomyHours} h`);
  assert.equal(system.caption, '8 paneles · 1 inversor · 2 baterías');
  assert.match(system.tip, /Autonomía/);

  const two = { ...specs, batteries: [...specs.batteries!, { ...specs.batteries![0], id: 'b2', capacityKWh: 10, count: 1 }] };
  const p2 = project({}, two);
  const summary2 = calculateProjectFinancialSummary(p2);
  const system2 = buildSystemSummary(p2, summary2, complete(p2));
  assert.deepEqual(system2.stats.map((item) => item.id), ['dc', 'ac', 'dcac', 'usable', 'capacity', 'autonomy']);
  assert.equal(stat(system2.stats, 'capacity'), '20.0 kWh · 3 un.');
  assert.equal(stat(system2.stats, 'usable'), `${summary2.batteryUsableKWh} kWh`);
}

// 7. Directo $/W: lo que mostraba su franja (precio por W y kWp, margen implícito, ganancia) y el total; sin desglose por Wp.
{
  const specs = { ...legacySpecs(), pricingMode: 'direct_watt' as const, pricePerWattUSD: 1.4, pricePerKWpUSD: 1400 };
  const p = project({}, specs);
  const summary = calculateProjectFinancialSummary(p);
  const price = buildPriceSummary(p, summary, complete(p));
  assert.equal(price.mode, 'direct_watt');
  assert.deepEqual(price.stats.map((item) => item.label), ['Precio /Wp', 'Precio /kWp', 'Margen', 'Ganancia neta', 'Total de venta']);
  assert.equal(stat(price.stats, 'priceWp'), '$1.40');
  assert.equal(stat(price.stats, 'priceKWp'), '$1,400.00');
  assert.equal(stat(price.stats, 'margin'), `${summary.costMatrix.saleMarginMultiplier.toFixed(2)}× · +${(summary.costMatrix.markupOnCostPct || 0).toFixed(1)}%`);
  assert.equal(stat(price.stats, 'profit'), `+$${usd(summary.costMatrix.gananciaUSD)}`);
  assert.equal(stat(price.stats, 'total'), `$${usd(summary.grossInvestmentUSD)}`);
  close(summary.grossInvestmentUSD, 4.8 * 1000 * 1.4, 'total directo = Wp × $/W', 0.01);
  assert.match(price.tip, /precio por W/);
}

// 8. Franja de Retorno: inversión y venta por Wp siempre; factura y ahorro solo con el resumen de Energía.
{
  const p = project();
  const summary = calculateProjectFinancialSummary(p);
  const completeness = complete(p);
  const energy = buildEnergySummary(p, 'legacy', completeness);
  const strip = buildReturnStrip(summary, completeness, energy);
  assert.deepEqual(strip.stats.map((item) => item.label), ['Inversión del cliente', 'Venta /Wp', 'Factura al mes', 'Ahorro al mes']);
  assert.equal(stat(strip.stats, 'investment'), `$${usd(summary.grossInvestmentUSD)}`);
  assert.equal(stat(strip.stats, 'saleWp'), stat(buildPriceSummary(p, summary, completeness).stats, 'saleWp'), 'la misma venta /Wp que Cotización');
  assert.equal(stat(strip.stats, 'bill'), `${energy!.before} → ${Math.round(energy!.totalAfterDOP).toLocaleString('en-US')}`);
  assert.equal(stat(strip.stats, 'savings'), energy!.savings);
  assert.equal(strip.stats.find((item) => item.id === 'savings')?.note, undefined, 'sin liquidación: sin nota');
  const scalar = buildReturnStrip(summary, completeness, null);
  assert.deepEqual(scalar.stats.map((item) => item.id), ['investment', 'saleWp']);
  assert.doesNotMatch(scalar.tip, /Factura/);

  // Con inversión sobrescrita (`customCostUSD`) la venta /Wp es la efectiva: la inversión mostrada entre los Wp de paneles.
  const custom = project();
  custom.financials.customCostUSD = Math.round(summary.grossInvestmentUSD * 1.5);
  const customSummary = calculateProjectFinancialSummary(custom);
  const customStrip = buildReturnStrip(customSummary, complete(custom), null);
  assert.equal(stat(customStrip.stats, 'investment'), `$${usd(custom.financials.customCostUSD)}`);
  const effectiveWp = customSummary.grossInvestmentUSD / (customSummary.systemCapacityKWp * 1000);
  assert.equal(stat(customStrip.stats, 'saleWp'), `$${effectiveWp.toFixed(2)}`, 'venta /Wp efectiva, no la de la matriz');
  assert.notEqual(stat(customStrip.stats, 'saleWp'), stat(strip.stats, 'saleWp'));
  // Cotización muestra la misma venta efectiva y la ganancia respecto de ella (pérdida si la sobrescritura queda bajo el costo).
  const customPrice = buildPriceSummary(custom, customSummary, complete(custom));
  assert.equal(stat(customPrice.stats, 'saleWp'), stat(customStrip.stats, 'saleWp'));
  assert.equal(stat(customPrice.stats, 'saleKWp'), `$${usd(customSummary.salePricePerKWpUSD)}`);
  const below = project();
  below.financials.customCostUSD = Math.round(summary.costMatrix.costPerWattUSD * summary.systemCapacityKWp * 1000 * 0.5);
  const belowSummary = calculateProjectFinancialSummary(below);
  assert.match(stat(buildPriceSummary(below, belowSummary, complete(below)).stats, 'profitWp') ?? '', /^−\$/, 'sobrescritura bajo el costo: pérdida visible');
}

// 9. Componentes: un ⓘ por bloque, nunca en el PDF ni la impresión.
{
  const p = project({}, legacySpecs({ hasBattery: true, batteryCapacityKWh: 5, batteryCount: 2 }));
  const summary = calculateProjectFinancialSummary(p);
  const completeness = complete(p);
  const energy = buildEnergySummary(p, 'legacy', completeness)!;
  const energyHtml = renderToStaticMarkup(h(EnergyBillSummary, { view: energy }));
  const priceHtml = renderToStaticMarkup(h(PriceSystemSummary, { system: buildSystemSummary(p, summary, completeness), price: buildPriceSummary(p, summary, completeness) }));
  const returnHtml = renderToStaticMarkup(h(ReturnSummaryStrip, { view: buildReturnStrip(summary, completeness, energy) }));
  for (const [name, html, tips] of [['energía', energyHtml, 2], ['cotización', priceHtml, 2], ['retorno', returnHtml, 1]] as const) {
    assert.match(html, /data-pdf-chrome/, `${name}: fuera del PDF`);
    assert.match(html, /print:hidden/, `${name}: fuera de la impresión`);
    assert.equal((html.match(/role="tooltip"/g) ?? []).length, tips, `${name}: ${tips} ⓘ`);
  }
  assert.match(energyHtml, /Factura mensual estimada/);
  assert.match(energyHtml, /Promedio del año/);
  assert.match(energyHtml, /Total al mes \(RD\$\)/);
  assert.match(energyHtml, /Supuestos sin verificar/);
  assert.ok(energyHtml.includes(energy.after) && energyHtml.includes(energy.savings));
  for (const label of ['Sistema', 'Precio', 'Potencia DC', 'Energía útil', 'Autonomía', 'Total de venta']) assert.ok(priceHtml.includes(label), label);
}

// 10. Las pestañas montan cada resumen al final, fuera del documento de la cotización.
{
  const read = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8');
  const quote = read('../components/simulator/tabs/QuotationEquipmentsTab.tsx');
  assert.ok(quote.lastIndexOf('<PriceSystemSummary') > quote.indexOf('<CostMatrixTable'), 'cotización: al final, tras la matriz y fuera de la hoja');
  assert.match(read('../components/simulator/tabs/EnergyAnalysisTab.tsx'), /<EnergyBillSummary/);
  assert.match(read('../components/simulator/tabs/FinancialReturnTab.tsx'), /<ReturnSummaryStrip/);
}

console.log('testViewSummaries: OK');
