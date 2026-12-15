// Suite consolidada «Sizing and equipment». Cada sección es una suite original (su nombre) con todas sus comprobaciones; el kit
// restaura store, fetch y localStorage entre secciones.
import { isolateStore, section, suite } from './support/testKitB';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { normalizeCommercial, commercialMarkup } from '../../shared/aiProposalCommercial';
import { resolveSectionVisibility, savingsSectionsVisibility } from '../../shared/documentLayout';
import { createDocumentTextContext, regulatoryNoteDefault, resolveDocumentText } from '../../shared/documentTexts';
import { describePanelConfiguration, uniformPanelWatts, type Equipment } from '../../shared/equipment';
import { gridConnectionFields } from '../../shared/gridConnection';
import { gridUseChargeApplies, resolveNetMetering } from '../../shared/netMetering';
import { GENERATOR_COST_WARNING_PER_KWH, MAX_GENERATOR_COST_PER_KWH, SUPPLY_ALTERNATIVES, generatorCostIssue, generatorCostNotice, isUnusuallyHighGeneratorCost, normalizeSupplyAlternativePatch, publishedSupplyFields, resolveGeneratorCostPerKWh, resolveSavingsBasis, resolveSupplyAlternative, savingsValuationCostPerKWh, supplyPresentation } from '../../shared/offGridSupply';
import { executiveSummaryModel } from '../components/pdf/pages/executiveSummary/executiveSummaryModel';
import { PDFCoverPage } from '../components/pdf/pages/PDFCoverPage';
import { PDFExecutiveSummaryPage } from '../components/pdf/pages/PDFExecutiveSummaryPage';
import { PDFPage2Quotation } from '../components/pdf/pages/PDFPage2Quotation';
import { EquipmentGroupList } from '../components/simulator/params/sections/equipment/EquipmentGroupList';
import { buildGroupPrices } from '../components/simulator/params/sections/pricing/groupPricing';
import { createPriceCommitTracker, nextRowQuestion, rowQuestionFor, type RowQuestion } from '../components/simulator/params/sections/pricing/priceCommit';
import { RatesFields } from '../components/simulator/params/sections/rates/RatesFields';
import { EnergyAnalysisTab, energyTableLabels } from '../components/simulator/tabs/EnergyAnalysisTab';
import { FinancialReturnTab } from '../components/simulator/tabs/FinancialReturnTab';
import { PDF_COLOR_THEMES } from '../constants/pdfThemes';
import { applyProjectEdit } from '../domain/projectEdit';
import { applyProjectEdits } from '../domain/projectEditTransaction';
import { SIZING_ASSUMPTIONS, chooseCatalogEquipment, designConsumption, nightProfileBatteryRequirementKWh, recommendBatteryCount, recommendInverterCount, recommendPanelCount, resolveSizingBasis, suggestedGroupPanelCount, annualSpecificYieldKWhPerKWp } from '../domain/sizing';
import { calculateProjectFinancialSummary, calculateCostMatrixSummary, calculateFinancialSummary } from '../engine/financeEngine';
import { BENCHMARK_PROJECT, BENCHMARK_LEGACY_SPECS } from '../engine/referenceCase';
import { calculateRecommendedPanelCount, calculateMonthlySolarProduction } from '../engine/solarEngine';
import { executeAgentTool } from '../features/agentTools/registry';
import { assistantOwner } from '../features/assistant/tools';
import { validateAssistantEdits } from '../features/assistant/validation';
import { serializeSimulationStore } from '../store/persistence/serializeSimulationStore';
import { DEFAULT_AGENT_POLICY } from '../store/slices/agentSlice';
import { acceptProposalGenericQuestion, commitProposalPrice, type ProposalPriceCommitInput } from '../store/slices/equipmentPriceSlice';
import { captureWorkspace, emptyWorkspace } from '../store/sync/organizationWorkspace';
import { useSimulationStore, useSimulationStore as store } from '../store/useSimulationStore';
import { ProjectSimulation, type UtilityRates, LegacyProjectSpecs, type PanelItemSpec } from '../types';
import type { SolarEquipmentItem } from '../types/equipment';
import { buildDocumentTextContext } from '../utils/documentTextContext';
import { resolveProjectEquipment, supplierQuotesItem } from '../utils/equipmentMatchingUtils';
import { getProjectPanels, getProjectInverters, getProjectBatteries, calculateTotalDCCapacityKWp, calculateTotalPanelCount, calculateTotalInverterPowerKW, calculateTotalInverterCount, calculateTotalBatteryCapacityKWh, calculateTotalBatteryCount, formatInvertersSummary, formatPanelsSummary, formatBatteriesSummary } from '../utils/equipmentSpecsUtils';

const done = suite('Sizing and equipment');
isolateStore(store);

// F2b: dimensionado como funciones puras del dominio (`src/domain/sizing.ts`), con los supuestos declarados en un solo sitio
// (`SIZING_ASSUMPTIONS`) y visibles en cada resultado. Casos numéricos hechos a mano.
await section('Sizing', async () => {
  const close = (actual: number, expected: number, label: string, tolerance = 1e-6) =>
    assert.ok(Math.abs(actual - expected) <= tolerance, `${label}: ${actual} ≠ ${expected}`);
  // ── 1. Supuestos declarados ─────────────────────────────────────────────────────────────────
  assert.equal(SIZING_ASSUMPTIONS.newProposalBasis, 'peak_month');
  assert.equal(SIZING_ASSUMPTIONS.targetDcAcRatio, 1.2);
  assert.equal(SIZING_ASSUMPTIONS.battery.activeRule, 'peak_daily_fraction');
  assert.equal(SIZING_ASSUMPTIONS.battery.peakDailyFraction, 0.75);
  assert.equal(SIZING_ASSUMPTIONS.battery.nightProfileMargin, 0.25);
  // ── 2. Base de dimensionado ─────────────────────────────────────────────────────────────────
  // Lo guardado sin el campo usa la base heredada (promedio real): abrir una propuesta guardada calcula lo mismo que antes.
  assert.equal(resolveSizingBasis({}), 'average');
  assert.equal(resolveSizingBasis({ sizingBasis: 'peak_month' }), 'peak_month');
  assert.equal(resolveSizingBasis({ sizingBasis: 'otra' as never }), 'average');
  const months = [1100, 1050, 1200, 1300, 1400, 1500, 1550, 1500, 1400, 1300, 1200, 1100]; // 15.600 kWh/año, pico en julio
  const average = designConsumption(months, 'average');
  assert.equal(average.annualKWh, 15600);
  assert.deepEqual(average.monthly, months);
  const peak = designConsumption(months, 'peak_month');
  assert.equal(peak.annualKWh, 18600, '12 × 1.550');
  assert.equal(peak.peakMonthIndex, 6);
  assert.equal(peak.peakMonthKWh, 1550);
  assert.deepEqual(peak.monthly, Array(12).fill(1550));
  // Paneles, a mano: HSP propio 5,0 todos los meses y pérdidas 14 % ⇒ rendimiento 5 × 365 × 0,86 = 1.569,5 kWh/kWp·año.
  // Mes pico: 18.600 × 0,95 = 17.670 kWh ⇒ 11,2584 kWp ⇒ 11.258,4 / 550 = 20,47 ⇒ 21 paneles.
  // Promedio: 15.600 × 0,95 = 14.820 kWh ⇒ 9,4426 kWp ⇒ 17,17 ⇒ 18 paneles.
  const hsp = Array(12).fill(5);
  const panelsPeak = recommendPanelCount({ province: 'Santo Domingo / Distrito Nacional', monthlyConsumption: months, panelPowerW: 550, coveragePct: 95, lossesPct: 14, customMonthlyHSP: hsp, basis: 'peak_month' });
  assert.equal(panelsPeak.count, 21);
  close(panelsPeak.annualSpecificYieldKWhPerKWp, 1569.5, 'rendimiento específico');
  assert.equal(panelsPeak.designAnnualKWh, 18600);
  assert.equal(panelsPeak.basis, 'peak_month');
  assert.ok(panelsPeak.assumptions.some((a) => a.key === 'sizingBasis' && a.value === 'peak_month'), 'el resultado dice qué base usó');
  const panelsAverage = recommendPanelCount({ province: 'Santo Domingo / Distrito Nacional', monthlyConsumption: months, panelPowerW: 550, coveragePct: 95, lossesPct: 14, customMonthlyHSP: hsp, basis: 'average' });
  assert.equal(panelsAverage.count, 18);
  // La base heredada no cambia lo que ya hacía el autodimensionado de una edición (invariante de las propuestas guardadas).
  {
    const p = structuredClone(BENCHMARK_PROJECT);
    p.id = 'sizing-legacy';
    p.specs = { ...p.specs, autoCalculatePanels: true };
    const before = calculateProjectFinancialSummary(p);
    const edited = applyProjectEdits(p, [{ path: 'rates.targetCoveragePct', value: 95 }, { path: 'monthlyConsumption', value: months }], { equipmentCatalog: [] });
    assert.ok(edited.ok);
    const legacyCount = recommendPanelCount({ province: p.client.province, monthlyConsumption: months, panelPowerW: 620, coveragePct: 95, lossesPct: 14, customMonthlyHSP: undefined, basis: 'average' }).count;
    assert.equal(edited.project.specs.panels?.[0].count, legacyCount, 'sin sizingBasis la edición dimensiona con el promedio, como antes');
    assert.ok(before.systemCapacityKWp > 0);
    // Con la base del mes pico, la misma edición dimensiona con 12 × pico.
    const peakProject = { ...p, specs: { ...p.specs, sizingBasis: 'peak_month' as const } };
    const peakEdited = applyProjectEdits(peakProject, [{ path: 'monthlyConsumption', value: months }], { equipmentCatalog: [] });
    assert.ok(peakEdited.ok);
    const peakCount = recommendPanelCount({ province: p.client.province, monthlyConsumption: months, panelPowerW: 620, coveragePct: 95, lossesPct: 14, customMonthlyHSP: undefined, basis: 'peak_month' }).count;
    assert.equal(peakEdited.project.specs.panels?.[0].count, peakCount);
    assert.ok(peakCount > legacyCount);
  }
  // ── 3. Inversor por relación DC/AC objetivo ─────────────────────────────────────────────────
  // 30 × 620 W = 18,6 kWp; con 1,20 la potencia AC objetivo es 15,5 kW ⇒ 15,5 / 8 = 1,94 ⇒ 2 inversores ⇒ DC/AC 18,6 / 16 = 1,1625.
  const inv = recommendInverterCount({ dcKWp: 18.6, unitPowerKW: 8 });
  assert.equal(inv.count, 2);
  close(inv.targetAcKW, 15.5, 'AC objetivo');
  assert.equal(inv.acKW, 16);
  close(inv.dcAcRatio, 1.1625, 'DC/AC resultante');
  assert.equal(inv.targetRatio, 1.2);
  assert.ok(inv.assumptions.some((a) => a.key === 'targetDcAcRatio' && a.value === 1.2));
  // 23,56 kWp con 10 kW ⇒ 19,63 kW ⇒ 2 inversores; 5,5 kWp con 8 kW ⇒ 4,58 kW ⇒ 1 (mínimo uno).
  assert.equal(recommendInverterCount({ dcKWp: 23.56, unitPowerKW: 10 }).count, 2);
  assert.equal(recommendInverterCount({ dcKWp: 5.5, unitPowerKW: 8 }).count, 1);
  // La relación se cambia por parámetro: con 1,30, 18,6 / 1,3 = 14,31 kW ⇒ 2 inversores de 8 kW; 24 kWp / 1,3 = 18,46 ⇒ 3.
  assert.equal(recommendInverterCount({ dcKWp: 24, unitPowerKW: 8, targetRatio: 1.3 }).count, 3);
  assert.equal(recommendInverterCount({ dcKWp: 24, unitPowerKW: 8 }).count, 3, '24 / 1,2 = 20 kW ⇒ 2,5 ⇒ 3');
  assert.equal(recommendInverterCount({ dcKWp: 0, unitPowerKW: 8 }).count, 0, 'sin paneles no hay inversor que dimensionar');
  assert.equal(recommendInverterCount({ dcKWp: 10, unitPowerKW: 0 }).count, 0, 'un inversor sin potencia no se dimensiona');
  // ── 4. Baterías: energía útil ≥ 75 % del consumo diario del mes pico ────────────────────────
  // Julio (31 días) con 1.550 kWh ⇒ 50 kWh/día ⇒ 37,5 kWh. Unidad de 10 kWh, DOD 90 %, eficiencia 95 % ⇒ 8,55 kWh útiles:
  // 4 unidades = 34,2 (no llega); 5 = 42,75 ⇒ 5.
  const unit = { capacityKWh: 10, dodPct: 90, efficiencyPct: 95 };
  const bat = recommendBatteryCount({ unit, monthlyConsumption: months });
  assert.equal(bat.rule, 'peak_daily_fraction');
  close(bat.requiredKWh, 37.5, 'energía útil exigida');
  assert.equal(bat.count, 5);
  close(bat.usableKWh, 42.75, 'energía útil del banco', 1e-9);
  assert.ok(bat.assumptions.some((a) => a.key === 'peakDailyFraction' && a.value === 0.75));
  // Pico en febrero (28 días): 1.400 / 28 = 50 kWh/día ⇒ también 37,5 kWh ⇒ 5 unidades. Los días son los del mes pico.
  const february = [1000, 1400, ...Array(10).fill(1000)];
  close(recommendBatteryCount({ unit, monthlyConsumption: february }).requiredKWh, 37.5, 'febrero');
  // Unidad de 16,08 kWh con DOD 90 y eficiencia 90 (las de fábrica): 13,0248 útiles ⇒ 37,5 / 13,0248 = 2,88 ⇒ 3.
  assert.equal(recommendBatteryCount({ unit: { capacityKWh: 16.08 }, monthlyConsumption: months }).count, 3);
  assert.equal(recommendBatteryCount({ unit, monthlyConsumption: Array(12).fill(0) }).count, 0, 'sin consumo no hay banco que dimensionar');
  assert.equal(recommendBatteryCount({ unit: { capacityKWh: 0 }, monthlyConsumption: months }).count, 0);
  // Alternativa preparada y sin activar: noche real según el perfil horario + 25 %. Consumo diario 50, diurno 40 % ⇒ noche 30 kWh × 1,25 = 37,5.
  close(nightProfileBatteryRequirementKWh({ monthlyConsumption: months, daytimeLoadRatioPct: 40 }), 37.5, 'noche + 25 %');
  const night = recommendBatteryCount({ unit, monthlyConsumption: months, rule: 'night_profile', daytimeLoadRatioPct: 75 });
  // 50 × 0,25 × 1,25 = 15,625 kWh ⇒ 2 unidades (17,1).
  assert.equal(night.rule, 'night_profile');
  close(night.requiredKWh, 15.625, 'regla de noche');
  assert.equal(night.count, 2);
  // ── 5. Elección de equipo y precio ──────────────────────────────────────────────────────────
  const offer = (id: string, priceUSD: number, stockStatus?: 'in_stock' | 'out_of_stock') => ({ id, supplierName: id, priceUSD, updatedAt: '2026-01-01', ...(stockStatus ? { stockStatus } : {}) });
  const item = (id: string, powerW: number, extra: Partial<SolarEquipmentItem> = {}): SolarEquipmentItem =>
    ({ id, type: 'panel', displayName: `Panel ${id}`, brand: 'B', modelSeries: 'M', powerW, createdAt: '2026-01-01', updatedAt: '2026-01-01', ...extra }) as SolarEquipmentItem;
  const catalog = [
    item('a', 550, { supplierPrices: [offer('a1', 100)] }), // 0,182 USD/W
    item('b', 600, { supplierPrices: [offer('b1', 90, 'out_of_stock'), offer('b2', 102)] }), // agotada ⇒ 102 ⇒ 0,170 USD/W
    item('c', 700, { preferredSupplierId: 'c2', supplierPrices: [offer('c1', 100), offer('c2', 140)] }), // preferida ⇒ 140
    item('d', 620, { supplierPrices: [] }),
  ];
  // El modelo pedido (ajustes) con precio: ese modelo y su oferta preferida.
  const chosenPreferred = chooseCatalogEquipment(catalog, 'panel', { preferredName: 'Panel c' });
  assert.equal(chosenPreferred.item?.id, 'c');
  assert.deepEqual([chosenPreferred.price.kind, chosenPreferred.price.priceUSD], ['supplier', 140], 'la oferta preferida del proveedor');
  // Sin modelo pedido: la oferta preferida si la hay…
  assert.equal(chooseCatalogEquipment(catalog, 'panel', {}).item?.id, 'c');
  // …y si no, la más barata en stock (por vatio), nunca una agotada.
  const noPreferred = catalog.filter((e) => e.id !== 'c');
  const cheapest = chooseCatalogEquipment(noPreferred, 'panel', {});
  assert.equal(cheapest.item?.id, 'b');
  assert.equal(cheapest.price.priceUSD, 102);
  // Sin ofertas: precio genérico del catálogo, señalado como tal.
  const genericOnly = chooseCatalogEquipment([item('d', 620)], 'panel', { genericFor: (id) => (id === 'd' ? { priceUSD: 88 } as never : null) });
  assert.deepEqual([genericOnly.item?.id, genericOnly.price.kind, genericOnly.price.priceUSD], ['d', 'generic', 88]);
  assert.match(genericOnly.price.label, /genérico/i);
  // Sin oferta ni genérico: sin precio (nunca inventado).
  const none = chooseCatalogEquipment([item('d', 620)], 'panel', { preferredName: 'Panel d' });
  assert.deepEqual([none.item?.id, none.price.kind, none.price.priceUSD], ['d', 'none', undefined]);
  assert.equal(chooseCatalogEquipment([], 'panel', {}).item, undefined);
  // Sin precio y sin el modelo pedido en el catálogo (QA de F2b): el del catálogo más cercano a la potencia de los ajustes, sin
  // precio, para que nombre, potencia del chip, kWp y ofertas del dock sean del mismo equipo (antes quedaba el nombre de los
  // ajustes y el dock emparejaba por potencia ±5 W otro modelo: 620 W cotizado, chip y ofertas de 615 W).
  const unpricedCatalog = [item('p590', 590), item('p615', 615), item('p620', 620, { displayName: 'Otro nombre 620' })];
  const nearest = chooseCatalogEquipment(unpricedCatalog, 'panel', { preferredName: 'Panel de ajustes (620W)', preferredMagnitude: 620 });
  assert.deepEqual([nearest.item?.id, nearest.price.kind, nearest.price.priceUSD], ['p620', 'none', undefined], 'la misma potencia, sin precio');
  assert.match(nearest.reason, /más cercano/);
  assert.equal(chooseCatalogEquipment(unpricedCatalog, 'panel', { preferredMagnitude: 600 }).item?.id, 'p590', '600 W: el más cercano (590, a 10 W; 615, a 15 W)');
  assert.equal(chooseCatalogEquipment(unpricedCatalog, 'panel', { preferredMagnitude: 602.5 }).item?.id, 'p590', 'a igual distancia, el primero del catálogo');
  assert.equal(chooseCatalogEquipment(unpricedCatalog, 'panel', { preferredName: 'Panel p615', preferredMagnitude: 620 }).item?.id, 'p615', 'el nombre pedido manda sobre la potencia');
  assert.equal(chooseCatalogEquipment(unpricedCatalog, 'panel', {}).item, undefined, 'sin nada pedido no se elige un modelo al azar');
  // ── 6. La cantidad sugerida de un grupo (antes en el JSX de la revisión del borrador) ─────────
  // Rendimiento 1.500 kWh/kWp, meta 15.000 kWh, otro grupo de 4 × 500 W (2 kWp = 3.000 kWh) ⇒ faltan 12.000 kWh ⇒ 8 kWp ⇒ 16 de 500 W.
  assert.equal(suggestedGroupPanelCount({ targetAnnualKWh: 15000, annualSpecificYieldKWhPerKWp: 1500, groups: [{ powerW: 500, count: 4 }, { powerW: 500, count: 1 }], index: 1 }), 16);
  assert.equal(suggestedGroupPanelCount({ targetAnnualKWh: 1000, annualSpecificYieldKWhPerKWp: 1500, groups: [{ powerW: 500, count: 4 }, { powerW: 500, count: 1 }], index: 1 }), 0, 'los demás grupos ya cubren la meta');
  // ── Revisión de F2b ─────────────────────────────────────────────────────────────────────────
  // Desempate del mes pico declarado como supuesto (hallazgo 5): con meses iguales manda el de mayor consumo DIARIO (menos
  // días), que con doce meses iguales es febrero. Por eso el consumo estimado de fábrica (12 × 1.000) pide la batería de
  // 1.000 / 28 × 0,75 = 26,79 kWh útiles y no la de enero (1.000 / 31 × 0,75 = 24,19 kWh).
  assert.equal(SIZING_ASSUMPTIONS.peakMonthTieBreak, 'highest_daily');
  const flat = designConsumption(Array(12).fill(1000), 'peak_month');
  assert.equal(flat.peakMonthIndex, 1, 'empate total: febrero (28 días)');
  assert.equal(designConsumption([900, 1000, 950, 1000, 0, 0, 0, 0, 0, 0, 0, 0], 'average').peakMonthIndex, 1, 'febrero y abril empatan en 1.000: gana febrero (1.000/28 > 1.000/30)');
  const tied = recommendBatteryCount({ unit: { capacityKWh: 16.08, dodPct: 90, efficiencyPct: 90 }, monthlyConsumption: Array(12).fill(1000) });
  close(tied.requiredKWh, 1000 / 28 * 0.75, 'requerido con el desempate declarado');
  assert.equal(tied.count, 3, '3 × 13,0248 = 39,07 kWh útiles ≥ 26,79 (con enero bastarían 2)');
  assert.ok(tied.assumptions.some((a) => a.key === 'peakMonthTieBreak'), 'el resultado cita el desempate');
  // El rendimiento específico (kWh/kWp·año) sale del dimensionado del dominio, no de una llamada suelta al motor.
  for (const [province, losses] of [['Santiago', 14], ['Santo Domingo / Distrito Nacional', undefined]] as const)
    assert.equal(annualSpecificYieldKWhPerKWp(province, losses), calculateRecommendedPanelCount(province, Array(12).fill(0), 620, 95, losses).annualSpecificYieldKWhPerKWp);
  assert.equal(annualSpecificYieldKWhPerKWp('Santiago', 14, Array(12).fill(5)), calculateRecommendedPanelCount('Santiago', Array(12).fill(0), 620, 95, 14, Array(12).fill(5)).annualSpecificYieldKWhPerKWp);
});

await section('OffGridSupplyAlternative', async () => {
  /**
   * Alternativa de suministro de un sistema aislado (`rates.supplyAlternative`): tarifa de distribuidora (por defecto,
   * comportamiento anterior), generador (`rates.generatorCostPerKWh`) o sin comparación.
   */
  const p = BENCHMARK_PROJECT;
  const withRates = (rates: Partial<UtilityRates> & Record<string, unknown>): ProjectSimulation => ({ ...structuredClone(p), rates: { ...p.rates, ...rates } as UtilityRates });
  const island = (extra: Record<string, unknown> = {}) => withRates({ ...gridConnectionFields('off_grid'), ...extra });
  const summaryOf = (project: ProjectSimulation) => calculateProjectFinancialSummary(project);
  const served = (s: ReturnType<typeof summaryOf>) => s.monthlyBreakdown.map((m) => m.solarSelfConsumedKWh);
  // ── Lectura tolerante ───────────────────────────────────────────────────────────────────────
  assert.deepEqual(SUPPLY_ALTERNATIVES, ['utility_tariff', 'generator', 'no_comparison']);
  assert.equal(resolveSupplyAlternative(undefined), 'utility_tariff');
  assert.equal(resolveSupplyAlternative(island().rates), 'utility_tariff', 'aislado sin el campo = tarifa');
  assert.equal(resolveSupplyAlternative({ ...island().rates, supplyAlternative: 'planta' }), 'utility_tariff', 'desconocido = tarifa');
  assert.equal(resolveSupplyAlternative({ ...island().rates, supplyAlternative: 'generator' }), 'generator');
  assert.equal(resolveSupplyAlternative({ supplyAlternative: 'no_comparison' }), 'utility_tariff', 'con red se ignora');
  assert.equal(resolveSupplyAlternative({ supplyAlternative: 'no_comparison', ...gridConnectionFields('zero_export') }), 'utility_tariff');
  assert.equal(resolveGeneratorCostPerKWh({ generatorCostPerKWh: 0.42 }), 0.42);
  assert.equal(resolveGeneratorCostPerKWh({ generatorCostPerKWh: 25 }), 25, 'más de 10 USD/kWh es válido (solo advertencia)');
  for (const bad of [undefined, null, 0, -1, Number.NaN, Infinity, '0.4', MAX_GENERATOR_COST_PER_KWH + 1]) assert.equal(resolveGeneratorCostPerKWh({ generatorCostPerKWh: bad }), null, String(bad));
  assert.equal(resolveSavingsBasis(island({ supplyAlternative: 'generator' }).rates), 'generator_missing_cost', 'generador sin costo = incompleto');
  assert.equal(resolveSavingsBasis(island({ supplyAlternative: 'generator', generatorCostPerKWh: 0 }).rates), 'generator_missing_cost');
  assert.equal(resolveSavingsBasis(island({ supplyAlternative: 'generator', generatorCostPerKWh: 0.4 }).rates), 'generator');
  assert.equal(resolveSavingsBasis(island({ supplyAlternative: 'no_comparison' }).rates), 'no_comparison');
  assert.equal(savingsValuationCostPerKWh(island({ supplyAlternative: 'generator' }).rates), 0, 'incompleto: nunca cae a la tarifa');
  assert.equal(savingsValuationCostPerKWh(island().rates), p.rates.energyCostPerKWh);
  // Avisos del costo: falta, no positivo, fuera del tope técnico (errores) e inusualmente alto (advertencia).
  assert.equal(GENERATOR_COST_WARNING_PER_KWH, 10);
  assert.deepEqual([undefined, null, 0, -3, Number.NaN, 'x', 2000, 0.4, 25].map(generatorCostIssue), ['missing', 'missing', 'not_positive', 'not_positive', 'out_of_range', 'out_of_range', 'out_of_range', null, null]);
  assert.deepEqual([0.4, 10, 10.01, 25, 2000].map(isUnusuallyHighGeneratorCost), [false, false, true, true, false]);
  assert.equal(generatorCostNotice(0.4), null);
  assert.equal(generatorCostNotice(25)?.tone, 'warning');
  assert.ok(/inusualmente alto/i.test(generatorCostNotice(25)?.text ?? '') && /USD por kWh/.test(generatorCostNotice(25)?.text ?? ''));
  assert.ok(/Falta/.test(generatorCostNotice(undefined)?.text ?? '') && /mayor que 0/.test(generatorCostNotice(0)?.text ?? '') && /tope técnico/.test(generatorCostNotice(5000)?.text ?? ''));
  // Publicación: un costo inválido guardado se omite (el Worker usa el mismo predicado).
  assert.deepEqual(publishedSupplyFields({ supplyAlternative: 'generator', generatorCostPerKWh: 0 }), { supplyAlternative: 'generator' });
  assert.deepEqual(publishedSupplyFields({ supplyAlternative: 'generator', generatorCostPerKWh: 25 }), { supplyAlternative: 'generator', generatorCostPerKWh: 25 });
  // Una alternativa desconocida guardada (otra versión, importación) se omite: el Worker la rechazaría con 400.
  assert.deepEqual(publishedSupplyFields({ supplyAlternative: 'planta', generatorCostPerKWh: 0.4 }), { generatorCostPerKWh: 0.4 });
  // Presentación del suministro: la distribuidora solo se muestra con la tarifa (o con red).
  assert.deepEqual(supplyPresentation(island().rates), { kind: 'utility' });
  assert.deepEqual(supplyPresentation({ supplyAlternative: 'no_comparison' }), { kind: 'utility' }, 'con red no cambia');
  assert.deepEqual(supplyPresentation(island({ supplyAlternative: 'no_comparison' }).rates), { kind: 'no_grid' });
  assert.deepEqual(supplyPresentation(island({ supplyAlternative: 'generator', generatorCostPerKWh: 0.385 }).rates), { kind: 'generator', costPerKWh: 0.385 });
  assert.deepEqual(supplyPresentation(island({ supplyAlternative: 'generator' }).rates), { kind: 'generator', costPerKWh: null });
  // ── Motor: por defecto y sin campo = cifras de hoy ───────────────────────────────────────────
  const tariffIsland = summaryOf(island());
  assert.deepEqual(summaryOf(island({ supplyAlternative: 'utility_tariff' })), tariffIsland, 'explícito = sin campo');
  assert.deepEqual(summaryOf(island({ supplyAlternative: 'planta' })), tariffIsland, 'desconocido = sin campo');
  assert.deepEqual(summaryOf(island({ generatorCostPerKWh: 0.9 })), tariffIsland, 'un costo de generador sin la alternativa no cambia nada');
  for (const [i, m] of tariffIsland.monthlyBreakdown.entries()) {
    assert.equal(m.savingsUSD, Math.round(served(tariffIsland)[i] * p.rates.energyCostPerKWh * 100) / 100, 'tarifa: energía servida × precio kWh');
  }
  assert.ok(tariffIsland.year1SavingsUSD > 0 && tariffIsland.cashFlow25Years.length === 25 && tariffIsland.paybackYears > 0);
  // ── Con red, el campo se ignora por completo ─────────────────────────────────────────────────
  for (const mode of ['grid_export', 'zero_export'] as const) {
    const base = summaryOf(withRates(gridConnectionFields(mode)));
    for (const alternative of SUPPLY_ALTERNATIVES) {
      assert.deepEqual(summaryOf(withRates({ ...gridConnectionFields(mode), supplyAlternative: alternative, generatorCostPerKWh: 0.5 })), base, `${mode} + ${alternative}`);
    }
  }
  assert.deepEqual(summaryOf(withRates({ supplyAlternative: 'no_comparison' })), summaryOf(p), 'caso de referencia intacto');
  // ── Generador con costo X: ahorro con X ──────────────────────────────────────────────────────
  const X = 0.385;
  const generator = summaryOf(island({ supplyAlternative: 'generator', generatorCostPerKWh: X }));
  assert.deepEqual(served(generator), served(tariffIsland), 'no cambia la energía servida (dimensionado intacto)');
  assert.equal(generator.annualUnservedKWh, tariffIsland.annualUnservedKWh);
  assert.equal(generator.batteryBackupAutonomyHours, tariffIsland.batteryBackupAutonomyHours, 'autonomía intacta');
  assert.equal(generator.systemCapacityKWp, tariffIsland.systemCapacityKWp);
  assert.equal(generator.netInvestmentUSD, tariffIsland.netInvestmentUSD);
  for (const [i, m] of generator.monthlyBreakdown.entries()) {
    assert.equal(m.savingsUSD, Math.round(served(generator)[i] * X * 100) / 100, 'generador: energía servida × costo del generador');
  }
  const expectedYear1 = Math.round(generator.monthlyBreakdown.reduce((s, m) => s + m.savingsUSD, 0) * 100) / 100;
  assert.equal(generator.year1SavingsUSD, expectedYear1);
  assert.ok(generator.year1SavingsUSD > tariffIsland.year1SavingsUSD, 'una planta cara da más ahorro que la tarifa');
  assert.ok(generator.paybackYears < tariffIsland.paybackYears);
  assert.equal(generator.cashFlow25Years.length, 25);
  // Por encima del umbral de aviso el costo se usa tal cual (no es un límite).
  const expensive = summaryOf(island({ supplyAlternative: 'generator', generatorCostPerKWh: 25 }));
  assert.equal(expensive.monthlyBreakdown[0].savingsUSD, Math.round(served(expensive)[0] * 25 * 100) / 100);
  // ── Generador sin costo y sin comparación: sin cifras de ahorro ──────────────────────────────
  for (const [label, rates] of [
    ['generador sin costo', { supplyAlternative: 'generator' }],
    ['generador con costo 0', { supplyAlternative: 'generator', generatorCostPerKWh: 0 }],
    ['sin comparación', { supplyAlternative: 'no_comparison', generatorCostPerKWh: X }],
  ] as const) {
    const s = summaryOf(island(rates));
    assert.equal(s.year1SavingsUSD, 0, label);
    assert.equal(s.total25YearSavingsUSD, 0, label);
    assert.equal(s.paybackYears, 0, label);
    assert.equal(s.irrPct, 0, label);
    assert.equal(s.npvUSD, 0, label);
    assert.equal(s.roi25YrPct, 0, label);
    assert.deepEqual(s.cashFlow25Years, [], `${label}: sin flujo de caja`);
    assert.ok(s.monthlyBreakdown.every((m) => m.savingsUSD === 0 && m.originalBillUSD === 0 && m.netBillUSD === 0), `${label}: sin valores monetarios mensuales`);
    // Lo que sí se presenta: inversión, energía entregada, energía no servida y autonomía.
    assert.equal(s.netInvestmentUSD, tariffIsland.netInvestmentUSD, label);
    assert.equal(s.grossInvestmentUSD, tariffIsland.grossInvestmentUSD, label);
    assert.deepEqual(served(s), served(tariffIsland), label);
    assert.equal(s.annualUnservedKWh, tariffIsland.annualUnservedKWh, label);
    assert.equal(s.batteryBackupAutonomyHours, tariffIsland.batteryBackupAutonomyHours, label);
  }
  // ── Edición de proyecto (ADR 0004) y serialización ───────────────────────────────────────────
  const ctx = { equipmentCatalog: [] };
  const edited = applyProjectEdit(island(), { kind: 'rates', patch: { supplyAlternative: 'generator', generatorCostPerKWh: X } }, ctx);
  assert.deepEqual([edited.rates.supplyAlternative, edited.rates.generatorCostPerKWh], ['generator', X]);
  assert.equal(applyProjectEdit(edited, { kind: 'rates', patch: { generatorCostPerKWh: undefined } }, ctx).rates.generatorCostPerKWh, undefined, 'vaciar el campo');
  assert.equal(applyProjectEdit(edited, { kind: 'rates', patch: { supplyAlternative: 'planta' as never } }, ctx).rates.supplyAlternative, 'generator', 'un valor desconocido no se guarda');
  // Un número finito se guarda tal cual lo escribe el usuario (el dock no borra lo que se teclea: «0», «0.», 1500) y
  // el predicado decide al leer; lo que no es un número finito se guarda como «sin dato».
  for (const typed of [0, -2, MAX_GENERATOR_COST_PER_KWH + 500]) {
    const after = applyProjectEdit(edited, { kind: 'rates', patch: { generatorCostPerKWh: typed } }, ctx);
    assert.equal(after.rates.generatorCostPerKWh, typed, String(typed));
    assert.equal(resolveSavingsBasis(after.rates), 'generator_missing_cost', `${typed}: no cuenta como costo`);
    assert.deepEqual(summaryOf(after), summaryOf(island({ supplyAlternative: 'generator' })), `${typed}: mismas cifras que sin costo`);
  }
  for (const bad of [Number.NaN, Infinity, null, '0.4']) {
    const after = applyProjectEdit(edited, { kind: 'rates', patch: { generatorCostPerKWh: bad as number } }, ctx);
    assert.equal(after.rates.generatorCostPerKWh, undefined, String(bad));
  }
  assert.equal(applyProjectEdit(edited, { kind: 'rates', patch: { generatorCostPerKWh: 25 } }, ctx).rates.generatorCostPerKWh, 25, 'alto pero válido');
  assert.deepEqual(normalizeSupplyAlternativePatch({ supplyAlternative: 'x', generatorCostPerKWh: Number.NaN, energyCostPerKWh: 0.2 }), { generatorCostPerKWh: undefined, energyCostPerKWh: 0.2 });
  assert.deepEqual(normalizeSupplyAlternativePatch({ generatorCostPerKWh: 0 }), { generatorCostPerKWh: 0 });
  const unrelated = applyProjectEdit(island(), { kind: 'rates', patch: { energyCostPerKWh: 0.3 } }, ctx);
  assert.equal('supplyAlternative' in unrelated.rates, false, 'una edición ajena no escribe la alternativa (mirar no escribe)');
  // Volver a conectar a la red conserva la elección (se ignora mientras haya red) sin cambiar las cifras.
  const regrid = applyProjectEdit(edited, { kind: 'rates', patch: gridConnectionFields('grid_export') }, ctx);
  assert.equal(regrid.rates.supplyAlternative, 'generator');
  assert.deepEqual(summaryOf(regrid), summaryOf(withRates({ ...gridConnectionFields('grid_export') })));
  // Ida y vuelta: JSON e importación de `.json` conservan los campos y las cifras.
  const roundTrip = JSON.parse(JSON.stringify(edited)) as ProjectSimulation;
  assert.deepEqual([roundTrip.rates.supplyAlternative, roundTrip.rates.generatorCostPerKWh], ['generator', X]);
  assert.deepEqual(summaryOf(roundTrip), summaryOf(edited));
  // ── Textos del documento ─────────────────────────────────────────────────────────────────────
  const docCtx = (extra: Record<string, unknown> = {}) => createDocumentTextContext({ ...gridConnectionFields('off_grid'), hasBattery: true, hasBatteryStorage: true, ...extra });
  const tariffNote = regulatoryNoteDefault(docCtx());
  assert.equal(regulatoryNoteDefault(docCtx({ supplyAlternative: 'utility_tariff' })), tariffNote, 'tarifa explícita = texto de hoy');
  assert.ok(/costo de referencia por kWh/.test(tariffNote), 'texto de hoy');
  const generatorNote = regulatoryNoteDefault(docCtx({ supplyAlternative: 'generator', generatorCostPerKWh: X }));
  assert.notEqual(generatorNote, tariffNote);
  assert.ok(/costo de generación propia/i.test(generatorNote), generatorNote);
  assert.ok(/0\.385/.test(generatorNote), 'menciona el costo indicado');
  for (const extra of [{ supplyAlternative: 'no_comparison' }, { supplyAlternative: 'generator' }]) {
    const note = regulatoryNoteDefault(docCtx(extra));
    assert.ok(!/ahorr|retorno|payback/i.test(note), `${JSON.stringify(extra)}: ${note}`);
    assert.ok(/aislad|modo isla/i.test(note) && /respaldo/.test(note), note);
  }
  assert.equal(regulatoryNoteDefault(createDocumentTextContext({ supplyAlternative: 'no_comparison' })), regulatoryNoteDefault(createDocumentTextContext({})), 'con red se ignora');
  const heading = (extra: Record<string, unknown>) => resolveDocumentText('executiveSummary.heading', {}, docCtx(extra)).text;
  assert.equal(heading({}), 'Cuadro Resumen de Inversión y Retorno');
  assert.ok(!/retorno/i.test(heading({ supplyAlternative: 'no_comparison' })), heading({ supplyAlternative: 'no_comparison' }));
  // El contexto de la app lleva la alternativa del proyecto (con el resumen del mismo proyecto).
  const genProject = island({ supplyAlternative: 'generator', generatorCostPerKWh: X });
  const appCtx = buildDocumentTextContext(genProject, summaryOf(genProject), { currentDateStr: 'hoy' });
  assert.deepEqual([appCtx.supplyAlternative, appCtx.generatorCostPerKWh], ['generator', X]);
  assert.ok(/costo de generación propia/.test(regulatoryNoteDefault(appCtx)));
  // Con red, el contexto puede llevar la alternativa, pero los textos la ignoran.
  const gridProject = withRates({ supplyAlternative: 'no_comparison' });
  const gridCtx = buildDocumentTextContext(gridProject, summaryOf(gridProject), { currentDateStr: 'hoy' });
  const plainGrid = buildDocumentTextContext(p, summaryOf(p), { currentDateStr: 'hoy' });
  assert.equal(regulatoryNoteDefault(gridCtx), regulatoryNoteDefault(plainGrid));
  assert.equal(resolveDocumentText('executiveSummary.heading', {}, gridCtx).text, 'Cuadro Resumen de Inversión y Retorno');
  // Las dos variantes son de fábrica: una guardada sigue al modo actual (no queda congelada).
  for (const storedText of ['Cuadro Resumen de Inversión y Retorno', 'Cuadro Resumen de Inversión y Energía']) {
    const source = { customization: { texts: { 'executiveSummary.heading': storedText } } };
    assert.equal(resolveDocumentText('executiveSummary.heading', source, docCtx({ supplyAlternative: 'no_comparison' })).text, 'Cuadro Resumen de Inversión y Energía', storedText);
    assert.equal(resolveDocumentText('executiveSummary.heading', source, docCtx()).text, 'Cuadro Resumen de Inversión y Retorno', storedText);
    assert.equal(resolveDocumentText('executiveSummary.heading', source, docCtx()).isCustomized, false);
  }
  // ── Documento PDF: secciones de ahorro ocultas sin comparación ───────────────────────────────
  const visible = resolveSectionVisibility(undefined);
  assert.deepEqual(savingsSectionsVisibility(visible, 'utility_tariff'), visible);
  assert.deepEqual(savingsSectionsVisibility(visible, 'generator'), visible);
  for (const basis of ['no_comparison', 'generator_missing_cost'] as const) {
    const v = savingsSectionsVisibility(visible, basis);
    assert.deepEqual([v.roi, v.cashFlow], [false, false], basis);
    assert.deepEqual({ ...v, roi: true, cashFlow: true }, visible, `${basis}: el resto no cambia`);
  }
  const theme = PDF_COLOR_THEMES[0];
  const execHtml = (project: ProjectSimulation) => renderToStaticMarkup(React.createElement(PDFExecutiveSummaryPage, { project, summary: summaryOf(project), activeTheme: theme, showHeadersFooters: true, currentDateStr: 'hoy', pageNum: 3, totalPages: 9 }));
  {
    const html = execHtml(island({ supplyAlternative: 'no_comparison' }));
    assert.ok(!/RETORNO DE INVERSIÓN|meses\)|libre de costo/.test(html), 'sin fila de payback');
    assert.ok(/data-savings-basis="no_comparison"/.test(html), 'fila de energía y autonomía');
    assert.ok(/Energía entregada/.test(html) && /No servida/i.test(html) && /Autonomía/.test(html));
    assert.ok(/RETORNO DE INVERSIÓN/.test(execHtml(island())), 'tarifa: payback como hoy');
    // Generador sin costo: sin payback, fila de energía, y la fila 3 muestra el costo del generador (pendiente).
    const missing = execHtml(island({ supplyAlternative: 'generator' }));
    assert.ok(/data-savings-basis="generator_missing_cost"/.test(missing) && !/RETORNO DE INVERSIÓN|meses\)/.test(missing));
    assert.ok(/data-savings-reference="generator"[\s\S]*?Costo kWh Generador[\s\S]*?Sin dato/.test(missing), 'fila 3: costo del generador pendiente');
    // Generador con costo: la fila 3 muestra el costo del generador en RD$/kWh (sin subtítulo), no la tarifa.
    const gen = execHtml(island({ supplyAlternative: 'generator', generatorCostPerKWh: X }));
    assert.ok(/data-savings-reference="generator"[\s\S]*?Costo kWh Generador[\s\S]*?RD\$ 23\.10/.test(gen), 'fila 3: costo del generador');
    assert.ok(!/Precio kWh Tarifa/.test(gen) && /Precio kWh Tarifa/.test(execHtml(island())));
    // Sin comparación: ni distribuidora ni tarifa; «Sin conexión a la red».
    const noComparison = execHtml(island({ supplyAlternative: 'no_comparison' }));
    assert.ok(/data-savings-reference="no_grid"[\s\S]*?Sin conexión a la red/.test(noComparison), 'fila 3: sin red');
    assert.ok(!/Precio kWh Tarifa|Tarifa BTS2|RD\$ 13\.26/.test(noComparison), 'fila 3 sin tarifa');
    assert.ok(!/EDE(?:ESTE|SUR|NORTE)/.test(noComparison) && !/EDE(?:ESTE|SUR|NORTE)/.test(missing), 'el cuadro resumen no nombra la distribuidora');
    // Sin baterías: texto editable del registro.
    const noBattery = island({ supplyAlternative: 'no_comparison' });
    noBattery.specs = { ...noBattery.specs, hasBattery: false, batteries: [] };
    assert.ok(/Sin baterías/.test(execHtml(noBattery)));
  }
  // ── Cotización del PDF: suministro en vez de distribuidora/tarifa ───────────────────────────
  {
    const quotation = (project: ProjectSimulation) => renderToStaticMarkup(React.createElement(PDFPage2Quotation, { project, summary: summaryOf(project), activeTheme: theme, showHeadersFooters: true, currentDateStr: 'hoy', pageNum: 8, totalPages: 9 }));
    const tariff = quotation(island());
    assert.ok(/Distribuidor \/ Tarifa:/.test(tariff) && /EDE(?:ESTE|SUR|NORTE)/.test(tariff), `tarifa: igual que siempre ${tariff.slice(tariff.indexOf('data-supply') - 300, tariff.indexOf('data-supply') + 200)}`);
    for (const project of [island({ supplyAlternative: 'no_comparison' }), island({ supplyAlternative: 'generator' })]) {
      const html = quotation(project);
      assert.ok(!/EDE(?:ESTE|SUR|NORTE)|Distribuidor \/ Tarifa:/.test(html), `${project.rates.supplyAlternative}: sin distribuidora`);
      assert.ok(/Suministro:/.test(html));
    }
    assert.ok(/Sin conexión a la red/.test(quotation(island({ supplyAlternative: 'no_comparison' }))));
    assert.ok(/Generador[\s\S]{0,80}US\$ 0\.385\/kWh/.test(quotation(island({ supplyAlternative: 'generator', generatorCostPerKWh: X }))));
  }
  // ── App: indicadores de ahorro con estado «sin comparación» ──────────────────────────────────
  const financialHtml = (project: ProjectSimulation) => renderToStaticMarkup(React.createElement(FinancialReturnTab, { project, summary: summaryOf(project) }));
  {
    const html = financialHtml(island({ supplyAlternative: 'no_comparison' }));
    assert.ok(/data-savings-state="no_comparison"/.test(html) && /Sin comparación/.test(html), 'estado sin comparación');
    assert.ok(!/PAYBACK|\(TIR\)|AHORRO ACUMULADO|VALOR ACTUAL NETO|RETORNO DE INVERSIÓN \(ROI\)|Flujo de Caja|FLUJO DE CAJA|Beneficio Acumulado|Tasa de descuento/.test(html), 'sin tarjetas de ahorro, VAN ni flujo');
    assert.ok(/Inversión Neta/i.test(html), 'la inversión sigue');
    const missing = financialHtml(island({ supplyAlternative: 'generator' }));
    assert.ok(/data-savings-state="generator_missing_cost"/.test(missing) && /Falta el costo por kWh del generador/.test(missing));
    assert.ok(/PAYBACK/.test(financialHtml(island({ supplyAlternative: 'generator', generatorCostPerKWh: X }))));
  }
  // ── Dock: selector solo en aislado, costo del generador y aviso ──────────────────────────────
  const renderRates = (project: ProjectSimulation) => renderToStaticMarkup(React.createElement(RatesFields, { project, projectionEnabled: false, updateRates: () => {} }));
  {
    assert.doesNotMatch(renderRates(withRates({ supplyAlternative: 'no_comparison' })), /pd-rates-supply/, 'con red no hay selector');
    const tariff = renderRates(island());
    assert.match(tariff, /<label for="pd-rates-supply"[^>]*>Alternativa de suministro</);
    assert.match(tariff, /id="pd-rates-supply"[^>]*role="combobox"[\s\S]*?>Tarifa de distribuidora</);
    assert.doesNotMatch(tariff, /pd-rates-generator/);
    const gen = renderRates(island({ supplyAlternative: 'generator' }));
    assert.match(gen, /id="pd-rates-generator"[^>]*value=""/, 'sin valor por defecto');
    assert.match(gen, /role="alert"[^>]*>[\s\S]*Falta el costo por kWh del generador/);
    // Un 0 guardado (dato importado o de otra versión) se ve tal cual con su propio aviso.
    const zero = renderRates(island({ supplyAlternative: 'generator', generatorCostPerKWh: 0 }));
    assert.match(zero, /id="pd-rates-generator"[^>]*value="0"/);
    assert.match(zero, /role="alert"[^>]*>[\s\S]*debe ser mayor que 0/);
    assert.doesNotMatch(zero, /Falta el costo/);
    // Costo alto: advertencia no bloqueante, el valor se usa.
    const high = renderRates(island({ supplyAlternative: 'generator', generatorCostPerKWh: 25 }));
    assert.match(high, /role="status"[^>]*data-notice-tone="warning"[^>]*>[\s\S]*inusualmente alto/);
    assert.doesNotMatch(high, /role="alert"|aria-invalid/);
    const genOk = renderRates(island({ supplyAlternative: 'generator', generatorCostPerKWh: X }));
    assert.match(genOk, /id="pd-rates-generator"[^>]*value="0.385"/);
    assert.doesNotMatch(genOk, /role="alert"/);
    assert.match(renderRates(island({ supplyAlternative: 'no_comparison' })), /role="note"[^>]*>[\s\S]*Sin comparación/);
  }
  // ── Asistente y agentes externos (MCP): propose_project_update ───────────────────────────────
  assert.deepEqual(validateAssistantEdits([{ section: 'rates', field: 'supplyAlternative', value: 'generator' }], 'project'), [{ section: 'rates', field: 'supplyAlternative', value: 'generator' }]);
  assert.throws(() => validateAssistantEdits([{ section: 'rates', field: 'supplyAlternative', value: 'planta' }], 'project'));
  assert.throws(() => validateAssistantEdits([{ section: 'rates', field: 'generatorCostPerKWh', value: 0 }], 'project'), /mayor que 0/);
  assert.doesNotThrow(() => validateAssistantEdits([{ section: 'rates', field: 'generatorCostPerKWh', value: 50 }], 'project'), 'alto pero válido');
  assert.throws(() => validateAssistantEdits([{ section: 'rates', field: 'generatorCostPerKWh', value: MAX_GENERATOR_COST_PER_KWH + 1 }], 'project'), /tope técnico/);
  assert.deepEqual(validateAssistantEdits([{ section: 'rates', field: 'generatorCostPerKWh', value: null }], 'project'), [{ section: 'rates', field: 'generatorCostPerKWh', value: null }], 'null borra el costo');
  {
    const store = useSimulationStore;
    const project = { ...island(), id: 'supply-mcp', syncStatus: 'local_only' as const };
    store.setState({
      appAssistantEnabled: true, workspaceScope: 'local', projects: [project], activeProjectId: project.id, activeView: 'simulator',
      equipmentCatalog: [], deletedEquipmentIds: [], equipmentConflicts: {}, sessionGeneration: 0, agentPolicy: DEFAULT_AGENT_POLICY,
      agentActivity: [], pendingAgentActions: [],
      syncSettings: { ...store.getState().syncSettings, currentUser: null, authToken: null, autoSyncEnabled: false },
    });
    const mcp = { source: 'mcp' as const, owner: assistantOwner(), clientLabel: 'claude-code' };
    const set = (edits: [string, unknown][]) => executeAgentTool({ name: 'propose_project_update', args: { id: project.id, title: 'Suministro', edits: edits.map(([field, value]) => ({ section: 'rates', field, valueJson: JSON.stringify(value) })) } }, mcp);
    const rates = () => store.getState().projects.find((x) => x.id === project.id)!.rates;
    const ok = await set([['supplyAlternative', 'generator'], ['generatorCostPerKWh', X]]);
    assert.equal(ok.status, 'applied', JSON.stringify(ok));
    assert.deepEqual([rates().supplyAlternative, rates().generatorCostPerKWh], ['generator', X]);
    for (const bad of [[['supplyAlternative', 'planta']], [['supplyAlternative', 3]], [['generatorCostPerKWh', -1]], [['generatorCostPerKWh', 0]], [['generatorCostPerKWh', 'caro']]] as [string, unknown][][]) {
      const result = await set(bad);
      assert.equal(result.status, 'error', `${JSON.stringify(bad)} se rechaza`);
    }
    assert.deepEqual([rates().supplyAlternative, rates().generatorCostPerKWh], ['generator', X], 'un valor rechazado no escribe nada');
    // get_project: estado del ahorro explícito y sin ceros que parezcan cifras reales.
    const read = async () => (await executeAgentTool({ name: 'get_project', args: { id: project.id } }, mcp)) as { status: string; data?: any };
    const withCost = await read();
    assert.deepEqual([withCost.data?.savings?.basis, withCost.data?.savings?.comparable, withCost.data?.savings?.generatorCostPerKWh], ['generator', true, X], JSON.stringify(withCost).slice(0, 300));
    assert.ok(withCost.data.summary.year1SavingsUSD > 0);
    // Borrar el costo (null): queda «generador sin costo».
    assert.equal((await set([['generatorCostPerKWh', null]])).status, 'applied');
    assert.equal(rates().generatorCostPerKWh, undefined);
    const cleared = await read();
    assert.equal(cleared.data.savings.basis, 'generator_missing_cost');
    assert.equal(cleared.data.savings.comparable, false);
    assert.ok(/Falta el costo/.test(cleared.data.savings.note));
    for (const field of ['year1SavingsUSD', 'total25YearSavingsUSD', 'paybackYears', 'irrPct', 'npvUSD', 'roi25YrPct']) assert.equal(cleared.data.summary[field], null, field);
    assert.deepEqual(cleared.data.summary.cashFlow25Years, [], 'sin flujo de caja anual');
    assert.ok(cleared.data.summary.monthlyBreakdown.every((m: any) => m.originalBillUSD === null && m.netBillUSD === null), 'sin facturas');
    assert.ok(cleared.data.summary.netInvestmentUSD > 0, 'la inversión sigue');
    assert.ok(cleared.data.energy.every((m: any) => m.savingsUSD === null) && cleared.data.summary.monthlyBreakdown.every((m: any) => m.savingsUSD === null));
    // Fase 3: los campos en dinero de la facturación por bloques también se vacían (aunque el aislado no la use).
    assert.equal(cleared.data.summary.annualCreditSettlementUSD, null, 'sin liquidación anual');
    assert.ok([...cleared.data.energy, ...cleared.data.summary.monthlyBreakdown].every((m: any) => m.tariffBill === null && m.gridUseChargeUSD === null), 'sin desglose de factura ni cargo');
    assert.equal((await set([['generatorCostPerKWh', 25]])).status, 'applied', 'costo alto aceptado');
    assert.equal((await set([['supplyAlternative', 'no_comparison']])).status, 'applied');
    assert.equal(rates().supplyAlternative, 'no_comparison');
    assert.equal((await read()).data.savings.basis, 'no_comparison');
  }
  // ── Dock: lo que se teclea no se borra y el aviso dice el motivo real ───────────────────────
  {
    const dock = (cost: number) => renderToStaticMarkup(React.createElement(RatesFields, { project: applyProjectEdit(island({ supplyAlternative: 'generator' }), { kind: 'rates', patch: { generatorCostPerKWh: cost } }, ctx), projectionEnabled: false, updateRates: () => {} }));
    assert.match(dock(0), /id="pd-rates-generator"[^>]*value="0"/, '«0» sigue en el campo');
    assert.match(dock(0), /role="alert"[^>]*>[\s\S]*debe ser mayor que 0/);
    assert.match(dock(1500), /id="pd-rates-generator"[^>]*value="1500"/, '1500 sigue en el campo');
    assert.match(dock(1500), /role="alert"[^>]*>[\s\S]*tope técnico/);
    assert.match(dock(0.35), /value="0.35"/);
  }
  // ── Análisis energético con autoconsumo visible y sin comparación ───────────────────────────
  // (el render en servidor usa el estado inicial del store, sin la proyección: se prueban los rótulos puros y el render.)
  {
    for (const showSelf of [true, false]) {
      const labels = energyTableLabels(false, showSelf);
      assert.ok(!/AHORRO|Ahorro|Iny\. Neta/.test(JSON.stringify(labels)), `sin comparación (autoconsumo ${showSelf})`);
      assert.equal(labels.showMoney, false, 'sin montos mensuales ni total en USD');
      assert.equal(labels.savedColumnNote, null);
    }
    assert.deepEqual([energyTableLabels(true, true).savedColumn, energyTableLabels(true, true).showMoney, energyTableLabels(true, false).savedColumn], ['AHORRO FACTURABLE', true, 'AHORRO ENERG. (KWH)'], 'tarifa: igual que siempre');
    const energyHtml = (project: ProjectSimulation) => renderToStaticMarkup(React.createElement(EnergyAnalysisTab, { project, summary: summaryOf(project), updateMonthlyConsumption: () => {} }));
    const html = energyHtml(island({ supplyAlternative: 'no_comparison' }));
    assert.ok(/ENERGÍA SERVIDA \(KWH\)/.test(html) && /Resumen Mensual de Energía Entregada/.test(html));
    assert.ok(!/AHORRO|Ahorro|\$\d/.test(html), (html.match(/AHORRO|Ahorro|\$\d/) ?? [''])[0]);
  }
  // ── Aislado × régimen de medición neta (SIE-007-2026) ───────────────────────────────────────
  {
    const bts1 = { tariffCode: 'BTS1', distributor: 'EDESUR' as const };
    for (const alternative of [{}, { supplyAlternative: 'generator', generatorCostPerKWh: X }, { supplyAlternative: 'no_comparison' }]) {
      const legacyRates = island({ ...bts1, ...alternative, netMeteringRegime: 'legacy_retention' });
      const sieRates = island({ ...bts1, ...alternative, netMeteringRegime: 'sie007_2026', gridUseChargeDOPPerKWh: 3.78 });
      assert.equal(gridUseChargeApplies(sieRates.rates), false, 'sin inyección no hay cargo');
      assert.equal(resolveNetMetering(sieRates.rates).appliedGridUseChargeDOPPerKWh, 0);
      assert.deepEqual(summaryOf(sieRates), summaryOf(legacyRates), `${JSON.stringify(alternative)}: mismas cifras en ambos regímenes`);
      assert.ok(summaryOf(sieRates).monthlyBreakdown.every((m) => !('gridUseChargeUSD' in m)), 'sin cargo por uso de red en el aislado');
      const note = regulatoryNoteDefault(buildDocumentTextContext(sieRates, summaryOf(sieRates), { currentDateStr: 'hoy' }));
      assert.ok(/modo isla/.test(note) && !/uso de la red|Medición Neta|RD\$/.test(note), note);
      // Dock: en aislado no hay régimen, cargo por uso de red ni retención.
      const dock = renderToStaticMarkup(React.createElement(RatesFields, { project: sieRates, projectionEnabled: false, updateRates: () => {} }));
      assert.doesNotMatch(dock, /pd-rates-regime|pd-rates-grid-charge|pd-rates-export/);
    }
    // Con red, el cargo sigue aplicando en BTS1 (fase 2 intacta) y el dock lo muestra.
    const grid = withRates({ ...bts1, netMeteringRegime: 'sie007_2026', gridUseChargeDOPPerKWh: 3.78, supplyAlternative: 'no_comparison' });
    assert.equal(gridUseChargeApplies(grid.rates), true);
    assert.match(renderToStaticMarkup(React.createElement(RatesFields, { project: grid, projectionEnabled: false, updateRates: () => {} })), /pd-rates-regime/);
    assert.equal(gridUseChargeApplies(withRates({ ...bts1, ...gridConnectionFields('zero_export') }).rates), false, 'inyección cero');
  }
});

// Multiequipo (grupos de inversores, paneles y baterías): capacidades, cantidades, resúmenes, matriz de costos, resumen
// financiero y compatibilidad con el proyecto de referencia (un grupo de cada tipo en los campos escalares).
await section('MultiEquipment', async () => {
  const inverters = [
    { id: 'inv-1', brandModel: 'Inversor Luxpower LXP 10K', powerKW: 10, count: 2, unitPriceUSD: 2400, weightKilos: 45 },
    { id: 'inv-2', brandModel: 'Inversor Luxpower LXP 5K', powerKW: 5, count: 2, unitPriceUSD: 1400, weightKilos: 25 },
  ];
  const panels = [
    { id: 'panel-1', brandModel: 'Módulos Canadian Solar 620W TOPCon', powerW: 620, count: 20, unitPriceUSD: 120, weightKilos: 32 },
    { id: 'panel-2', brandModel: 'Módulos JA Solar 550W Monocristalino', powerW: 550, count: 10, unitPriceUSD: 95, weightKilos: 28 },
  ];
  const cell = { dodPct: 90, efficiencyPct: 95, lifespanYears: 10 };
  const batteries = [
    { id: 'bat-1', brandModel: 'Batería HinaESS PowerGem Max 16.08kWh', capacityKWh: 16.08, count: 1, unitPriceUSD: 3800, weightKilos: 140, ...cell },
    { id: 'bat-2', brandModel: 'Batería HinaESS PowerGem Plus 5.12kWh', capacityKWh: 5.12, count: 2, unitPriceUSD: 1300, weightKilos: 50, ...cell },
  ];
  // 1. Inversores: 2 × 10 kW + 2 × 5 kW = 30 kW AC en 4 equipos.
  const inv: LegacyProjectSpecs = { ...BENCHMARK_LEGACY_SPECS, inverterCount: 2, inverterPowerKW: 10, inverterBrandModel: inverters[0].brandModel, inverters };
  assert.equal(getProjectInverters(inv).length, 2);
  assert.equal(calculateTotalInverterPowerKW(inv), 30);
  assert.equal(calculateTotalInverterCount(inv), 4);
  const invSummary = formatInvertersSummary(inv);
  for (const part of ['2 Inversores', '10K', '5K']) assert.ok(invSummary.includes(part), invSummary);
  // 2. Paneles: 20 × 620 W + 10 × 550 W = 17.9 kWp DC en 30 módulos; la generación usa la capacidad sumada.
  const pv: LegacyProjectSpecs = { ...inv, panelCount: 20, panelPowerW: 620, panelBrandModel: panels[0].brandModel, panels };
  assert.ok(Math.abs(calculateTotalDCCapacityKWp(pv) - (20 * 620 + 10 * 550) / 1000) <= 0.001);
  assert.equal(calculateTotalPanelCount(pv), 30);
  const pvSummary = formatPanelsSummary(pv);
  assert.ok(pvSummary.includes('20 Módulos') && pvSummary.includes('10 Módulos'), pvSummary);
  const annual = calculateMonthlySolarProduction('Distrito Nacional', pv, new Array(12).fill(3000), 11.5, 25).reduce((s, m) => s + m.productionKWh, 0);
  assert.ok(annual > 0 && annual >= 20000, `generación anual de 17.9 kWp: ${annual}`);
  // 3. Baterías: 16.08 + 2 × 5.12 = 26.32 kWh en 3 equipos.
  const bess: LegacyProjectSpecs = { ...pv, hasBattery: true, batteryCount: 1, batteryCapacityKWh: 16.08, batteryBrandModel: batteries[0].brandModel, batteries };
  assert.ok(Math.abs(calculateTotalBatteryCapacityKWh(bess) - (16.08 + 2 * 5.12)) <= 0.001);
  assert.equal(calculateTotalBatteryCount(bess), 3);
  const bessSummary = formatBatteriesSummary(bess);
  assert.ok(bessSummary.includes('1 Batería') && bessSummary.includes('2 Baterías'), bessSummary);
  // 4. Matriz de costos: 2 filas por tipo de equipo + instalación, con el total de cada grupo.
  const { items } = calculateCostMatrixSummary(bess, 17.9);
  assert.equal(items.length, 7, '2 paneles + 2 inversores + 2 baterías + mano de obra');
  const rows = (...words: string[]) => items.filter((i) => words.some((w) => i.name.toLowerCase().includes(w)));
  for (const [found, total] of [
    [rows('panel', 'módulo', 'canadian', 'ja solar'), 20 * 120 + 10 * 95],
    [rows('inversor', 'luxpower'), 2 * 2400 + 2 * 1400],
    [rows('batería', 'hinaess'), 1 * 3800 + 2 * 1300],
  ] as const) {
    assert.equal(found.length, 2);
    assert.equal(found.reduce((sum, r) => sum + r.totalPriceUSD, 0), total);
  }
  // 5. Resumen financiero. DOD y eficiencia de cada grupo, ponderados por capacidad (90 % y 95 % en ambos modelos):
  // 26.32 kWh × 0.90 × 0.95 = 22.5 kWh. Antes usaba solo los escalares del proyecto (DOD 80 %, eficiencia 92 %)
  // y daba 19.4 kWh; con el escalar de eficiencia unificado en 90 % habría dado 19.0 kWh.
  const summary = calculateFinancialSummary('Distrito Nacional', bess, BENCHMARK_PROJECT.rates, BENCHMARK_PROJECT.financials, BENCHMARK_PROJECT.monthlyConsumption);
  assert.equal(summary.systemCapacityKWp, 17.9);
  assert.equal(summary.batteryUsableKWh, 22.5);
  for (const key of ['batteryBackupAutonomyHours', 'grossInvestmentUSD', 'ley5707CreditUSD'] as const) assert.ok(summary[key] > 0, key);
  // 6. Compatibilidad estricta con BENCHMARK_PROJECT: los campos escalares dan un grupo de cada tipo y las mismas cifras.
  const legacy = BENCHMARK_LEGACY_SPECS;
  const [benchPanels, benchInverters, benchBatteries] = [getProjectPanels(legacy), getProjectInverters(legacy), getProjectBatteries(legacy)];
  assert.ok(benchPanels.length === 1 && benchPanels[0].count === legacy.panelCount, JSON.stringify(benchPanels));
  assert.ok(benchInverters.length === 1 && benchInverters[0].count === legacy.inverterCount, JSON.stringify(benchInverters));
  if (legacy.hasBattery) assert.ok(benchBatteries.length === 1 && benchBatteries[0].count === legacy.batteryCount, JSON.stringify(benchBatteries));
  const dc = (legacy.panelCount! * legacy.panelPowerW!) / 1000;
  assert.equal(calculateTotalDCCapacityKWp(legacy), dc);
  const p = BENCHMARK_PROJECT;
  assert.equal(calculateFinancialSummary(p.client.province || 'Distrito Nacional', p.specs, p.rates, p.financials, p.monthlyConsumption).systemCapacityKWp, dc);
});

await section('ResolvedAssumptions', async () => {
  /**
   * Caracterización del ADR 0003 (supuestos resueltos). Fija los resultados del motor financiero y del resumen
   * ejecutivo del PDF antes de centralizar los defaults en `shared/assumptions.ts`. Tras el refactor todo queda igual
   * salvo los cambios decididos, cada uno anotado con «ADR 0003 (x)».
   */
  const clone = (): ProjectSimulation => structuredClone(BENCHMARK_PROJECT);
  const hash = (value: unknown) => createHash('sha1').update(JSON.stringify(value)).digest('hex').slice(0, 12);
  function snapshot(project: ProjectSimulation) {
    const summary = calculateProjectFinancialSummary(project);
    const pdf = executiveSummaryModel(project, summary);
    return {
      gross: summary.grossInvestmentUSD,
      production: summary.annualProductionKWh,
      payback: summary.paybackYears,
      npv: summary.npvUSD,
      irr: summary.irrPct,
      roi: summary.roi25YrPct,
      savings25: summary.total25YearSavingsUSD,
      years: summary.cashFlow25Years.length,
      cashFlow: hash(summary.cashFlow25Years),
      costRate: summary.costMatrix.dopExchangeRate,
      costMargin: summary.costMatrix.saleMarginMultiplier,
      pdfLosses: pdf.lossesPercent,
      pdfRatio: pdf.performanceRatio,
      pdfRate: pdf.exchangeRate,
      pdfTariffDOP: pdf.tariffDOP,
    };
  }
  const withoutKeys = <T extends object>(source: T, keys: string[]): T => {
    const copy = { ...source } as Record<string, unknown>;
    for (const key of keys) delete copy[key];
    return copy as T;
  };
  const cases: Record<string, ProjectSimulation> = {};
  cases.complete = clone();
  {
    // Como los proyectos antiguos de producción: sin inflación, retención, cobertura ni vigencia.
    const p = clone();
    p.rates = withoutKeys(p.rates, ['annualEnergyInflationPct', 'gridExportFeePct', 'targetCoveragePct']) as never;
    p.client = withoutKeys(p.client, ['quoteValidityDays']);
    cases.legacyMissing = p;
  }
  {
    const p = clone();
    p.financials = withoutKeys(p.financials, ['discountRatePct', 'projectLifespanYears']) as never;
    cases.missingDiscountAndLifespan = p;
  }
  {
    const p = clone();
    p.specs = withoutKeys(p.specs, ['systemLosses']) as never; // BENCHMARK es modo detallado
    cases.detailedWithoutLosses = p;
  }
  {
    const p = clone();
    p.specs = { ...withoutKeys(p.specs, ['systemLosses']), isDetailed: false } as never;
    cases.simpleWithoutLosses = p;
  }
  {
    const p = clone();
    p.specs = withoutKeys(p.specs, ['dopExchangeRate']) as never;
    p.rates = { ...p.rates, usdExchangeRate: 58 };
    cases.exchangeInRatesOnly = p;
  }
  {
    const p = clone();
    p.specs = { ...p.specs, systemLosses: 0, annualDegradation: 0, installationUnitPriceUSD: 0, panels: p.specs.panels!.map((g) => ({ ...g, annualDegradation: 0 })) };
    p.rates = { ...p.rates, annualEnergyInflationPct: 0 };
    p.financials = { ...p.financials, discountRatePct: 0 };
    cases.explicitZeros = p;
  }
  {
    // El 0 vale «sin dato» para tasa de cambio, margen, vida del proyecto, cobertura y $/W.
    const p = clone();
    p.specs = { ...p.specs, dopExchangeRate: 0, saleMarginMultiplier: 0, pricePerWattUSD: 0 };
    p.rates = { ...p.rates, usdExchangeRate: 0, targetCoveragePct: 0 };
    p.financials = { ...p.financials, projectLifespanYears: 0, pricePerWattUSD: 0 };
    p.client = { ...p.client, quoteValidityDays: 0 };
    cases.zerosAsMissing = p;
  }
  /** Resultados medidos sobre `beta` antes del refactor (8455ece). */
  const EXPECTED: Record<string, ReturnType<typeof snapshot>> = {
    complete: { gross: 25371.12, production: 39067.99999999999, payback: 2.3, npv: 77958.87, irr: 42.37, roi: 1137.64, savings25: 306216.79, years: 25, cashFlow: "7ae04a9daeda", costRate: 60, costMargin: 1.25, pdfLosses: 14, pdfRatio: 86, pdfRate: 60, pdfTariffDOP: 13.26 },
    legacyMissing: { gross: 25371.12, production: 39067.99999999999, payback: 2.3, npv: 77958.87, irr: 42.37, roi: 1137.64, savings25: 306216.79, years: 25, cashFlow: "7ae04a9daeda", costRate: 60, costMargin: 1.25, pdfLosses: 14, pdfRatio: 86, pdfRate: 60, pdfTariffDOP: 13.26 },
    missingDiscountAndLifespan: { gross: 25371.12, production: 39067.99999999999, payback: 25, npv: -25371.12, irr: 15, roi: -100, savings25: 0, years: 0, cashFlow: "97d170e1550e", costRate: 60, costMargin: 1.25, pdfLosses: 14, pdfRatio: 86, pdfRate: 60, pdfTariffDOP: 13.26 },
    detailedWithoutLosses: { gross: 25371.12, production: 39067.99999999999, payback: 2.3, npv: 77958.87, irr: 42.37, roi: 1137.64, savings25: 306216.79, years: 25, cashFlow: "7ae04a9daeda", costRate: 60, costMargin: 1.25, pdfLosses: 25, pdfRatio: 75, pdfRate: 60, pdfTariffDOP: 13.26 },
    simpleWithoutLosses: { gross: 26739.92, production: 34070.9, payback: 2.6, npv: 64547.07, irr: 36.07, roi: 929.38, savings25: 267050.07, years: 25, cashFlow: "72d302de4254", costRate: 60, costMargin: 1.3174, pdfLosses: 25, pdfRatio: 75, pdfRate: 60, pdfTariffDOP: 13.26 },
    exchangeInRatesOnly: { gross: 25371.12, production: 39067.99999999999, payback: 2.3, npv: 77958.87, irr: 42.37, roi: 1137.64, savings25: 306216.79, years: 25, cashFlow: "7ae04a9daeda", costRate: 60, costMargin: 1.25, pdfLosses: 14, pdfRatio: 86, pdfRate: 58, pdfTariffDOP: 12.818 },
    explicitZeros: { gross: 19463.45, production: 45427.899999999994, payback: 1.6, npv: 365068.31, irr: 62.87, roi: 1875.66, savings25: 376746.37, years: 25, cashFlow: "b8f447506424", costRate: 60, costMargin: 1.25, pdfLosses: 0, pdfRatio: 100, pdfRate: 60, pdfTariffDOP: 13.26 },
    zerosAsMissing: { gross: 25371.12, production: 39067.99999999999, payback: 25, npv: -25371.12, irr: 15, roi: -100, savings25: 0, years: 0, cashFlow: "97d170e1550e", costRate: 60, costMargin: 1.25, pdfLosses: 14, pdfRatio: 86, pdfRate: 60, pdfTariffDOP: 13.26 },
  };
  /**
   * Cambios decididos en el ADR 0003; el resto de las expectativas de arriba queda idéntico.
   */
  const INTENDED: Record<string, ReturnType<typeof snapshot>> = {
    // (c) Sin vida del proyecto ni tasa de descuento, el flujo ya no queda vacío (0 años, VAN = -inversión): usa 25 años y 12 %.
    missingDiscountAndLifespan: { ...EXPECTED.missingDiscountAndLifespan, payback: 2.3, npv: 62766.86, irr: 42.37, roi: 1137.64, savings25: 306216.79, years: 25, cashFlow: EXPECTED.complete.cashFlow },
    // (e) Modo detallado sin pérdidas: el PDF muestra 14 % (el que usa el motor), no 25 %.
    detailedWithoutLosses: { ...EXPECTED.detailedWithoutLosses, pdfLosses: 14, pdfRatio: 86 },
    // (e) Cambio solo en rates: el motor de costos lo usa igual que el PDF (rates.usdExchangeRate cuando falta specs.dopExchangeRate).
    exchangeInRatesOnly: { ...EXPECTED.exchangeInRatesOnly, costRate: 58 },
    // (b) Inflación 0 explícita se respeta (antes pasaba a 3.5 %); el resto de ceros explícitos ya se respetaba.
    explicitZeros: { ...EXPECTED.explicitZeros, npv: 230136.94, irr: 59.76, roi: 1182.41, savings25: 241815, cashFlow: "7466b7fbfc7b" },
    // (b) Vida del proyecto 0 = sin dato: 25 años en vez de un flujo vacío; los demás ceros equivalen a «sin dato» como antes.
    zerosAsMissing: { ...EXPECTED.zerosAsMissing, payback: 2.3, npv: 77958.87, irr: 42.37, roi: 1137.64, savings25: 306216.79, years: 25, cashFlow: EXPECTED.complete.cashFlow },
  };
  if (process.env.ASSUMPTIONS_PROBE) {
    const actual = Object.fromEntries(Object.entries(cases).map(([name, project]) => [name, snapshot(project)]));
    console.log(JSON.stringify(actual, null, 2));
  } else {
    for (const [name, project] of Object.entries(cases)) assert.deepEqual(snapshot(project), INTENDED[name] ?? EXPECTED[name], `caso «${name}»`);
  }
});

await section('SimulatorEquipmentTransitions', async () => {
  const project = { ...structuredClone(BENCHMARK_PROJECT), specs: { ...BENCHMARK_LEGACY_SPECS } }; // propuesta heredada
  project.id = 'qa-battery-transition';
  project.specs = { ...project.specs, hasBattery: false, batteryCount: 0, batteryUnitPriceUSD: 1685, batteries: undefined };
  store.setState({ projects: [project], activeProjectId: project.id,
    syncSettings: { ...store.getState().syncSettings, currentUser: null, authToken: null, autoSyncEnabled: false } });
  store.getState().updateSpecs({ hasBattery: true });
  let specs = store.getState().projects[0].specs;
  assert.equal(specs.batteries![0].count, 1);
  assert.equal('batteryCount' in specs, false, 'activar la batería no escribe el espejo');
  assert.equal(getProjectBatteries(specs)[0].count, 1);
  const enabled = calculateCostMatrixSummary(specs, 8.19);
  const disabled = calculateCostMatrixSummary({ ...specs, hasBattery: false }, 8.19);
  assert.ok(enabled.totalNetoUSD > disabled.totalNetoUSD, 'Enabling one battery increases actual cost');
  store.getState().updateSpecs({ batteries: [{ ...store.getState().projects[0].specs.batteries![0], count: 3 }] });
  store.getState().updateSpecs({ hasBattery: false });
  store.getState().updateSpecs({ hasBattery: true });
  assert.equal(store.getState().projects[0].specs.batteries![0].count, 3, 'Toggle preserves an existing bank');
  store.getState().updateSpecs({ batteries: [{ id: 'primary', brandModel: 'QA battery', capacityKWh: 15, count: 0, unitPriceUSD: 1 }], hasBattery: true });
  store.setState({ projects: store.getState().projects.map(p => ({ ...p, financials: { ...p.financials, customCostUSD: 100, customITBISSavedUSD: 10, customLey5707CreditUSD: 40 } })) });
  const offer = { id: 'qa-price', supplierName: 'QA', priceUSD: 1685, updatedAt: '2026-10-14' };
  store.getState().applySupplierPriceToProject('battery', offer, { id: 'qa-model', type: 'battery', brand: 'QA', modelSeries: 'QA', displayName: 'QA battery 16', capacityKWh: 16.08, dodPct: 80, createdAt: '2026-10-14', updatedAt: '2026-10-14' });
  specs = store.getState().projects[0].specs;
  assert.equal(store.getState().projects[0].financials.customCostUSD, undefined, 'Supplier edits invalidate stale total overrides just like sidebar edits');
  assert.equal(store.getState().projects[0].financials.customITBISSavedUSD, undefined);
  assert.equal(specs.batteries![0].count, 1);
  assert.equal(specs.batteries![0].unitPriceUSD, 1685);
  assert.equal(specs.batteries![0].capacityKWh, 16.08);
  assert.equal(specs.batteries![0].dodPct, 80);
  const issues: string[] = [];
  const margin = normalizeCommercial({ marginOnSalePct: 40 }, { markupPct: 25 }, code => issues.push(code));
  assert.equal(margin.markupPct, undefined);
  assert.ok(Math.abs(commercialMarkup(margin)! - 2 / 3) < 1e-10, '40% margin on sale is not a 40% markup');
  const markup = normalizeCommercial({ markupPct: 0 }, margin, code => issues.push(code));
  assert.equal(commercialMarkup(markup), 0, 'Explicit zero markup survives AI revisions');
  assert.deepEqual(issues, []);
});

await section('ProjectEquipmentResolution', async () => {
  const item = (id: string, type: SolarEquipmentItem['type'], displayName: string, extra: Partial<SolarEquipmentItem> = {}) =>
    ({ id, type, displayName, brand: displayName.split(' ')[0], supplierPrices: [], ...extra }) as SolarEquipmentItem;
  const catalog = [
    item('p1', 'panel', 'Canadian Solar 615W', { powerW: 615, supplierPrices: [{ id: 'sp-a', supplierName: 'Solar Dist', priceUSD: 90 } as any] }),
    item('p2', 'panel', 'Jinko Tiger 590W', { powerW: 590 }),
    item('i1', 'inverter', 'Luxpower LXP 8K', { powerKW: 8 }),
    item('b1', 'battery', 'Weco 5.12kWh', { capacityKWh: 5.12 }),
    item('b2', 'battery', 'HinaESS PowerGem Max', { capacityKWh: 16.08 }),
  ];
  // Resolution cascade: exact name → assigned supplier offer → normalized name → HinaESS alias → spec tolerance → first of type.
  assert.equal(resolveProjectEquipment(catalog, 'panel', 'Jinko Tiger 590W')?.id, 'p2');
  assert.equal(resolveProjectEquipment(catalog, 'panel', 'Modelo desconocido', undefined, 'sp-a')?.id, 'p1');
  assert.equal(resolveProjectEquipment(catalog, 'panel', 'jinko-tiger 590w')?.id, 'p2');
  assert.equal(resolveProjectEquipment(catalog, 'battery', 'Batería Hina 16 KwH')?.id, 'b2');
  assert.equal(resolveProjectEquipment(catalog, 'battery', 'Otra', 5.3)?.id, 'b1');
  assert.equal(resolveProjectEquipment(catalog, 'panel', 'Otra', 612)?.id, 'p1');
  assert.equal(resolveProjectEquipment(catalog, 'inverter', 'Otro', 20)?.id, 'i1', 'Falls back to the first item of the type');
  assert.equal(resolveProjectEquipment([], 'panel', 'x'), undefined);
  // A selected supplier quotes an item by offer id or by case/space-insensitive supplier name.
  assert.equal(supplierQuotesItem(catalog[0], { supplierPriceId: 'sp-a', supplierName: 'Otro' }), true);
  assert.equal(supplierQuotesItem(catalog[0], { supplierName: '  solar dist ' }), true);
  assert.equal(supplierQuotesItem(catalog[0], { supplierName: 'Nadie' }), false);
  assert.equal(supplierQuotesItem(catalog[0], undefined), false);
  assert.equal(supplierQuotesItem(undefined, { supplierName: 'Solar Dist' }), false);
});

await section('PanelConfigurationLabel', async () => {
  /** Etiqueta de configuración de paneles: nunca atribuye la potencia del modelo principal a todos los módulos. */
  const panel = (id: string, powerW: number, count: number): PanelItemSpec => ({ id, brandModel: `P${id}`, powerW, count, unitPriceUSD: 1 });
  const eq = (...panels: PanelItemSpec[]): Equipment => ({ panels, inverters: [], batteries: [] });
  assert.equal(describePanelConfiguration(eq(panel('a', 600, 14))), '14 × 600W', 'un modelo');
  assert.equal(uniformPanelWatts(eq(panel('a', 600, 14))), 600);
  assert.equal(describePanelConfiguration(eq(panel('a', 600, 10), panel('b', 600, 4))), '14 × 600W', 'varios grupos con la misma potencia');
  assert.equal(uniformPanelWatts(eq(panel('a', 600, 10), panel('b', 600, 4))), 600);
  assert.equal(describePanelConfiguration(eq(panel('a', 600, 10), panel('b', 500, 4))), '10 × 600W + 4 × 500W', 'potencias distintas: todas');
  assert.equal(uniformPanelWatts(eq(panel('a', 600, 10), panel('b', 500, 4))), undefined);
  assert.equal(describePanelConfiguration(eq(panel('a', 600, 10), panel('b', 500, 4), panel('c', 550, 2), panel('d', 400, 1))), '17 módulos · 9.5 kWp', 'más de 3 grupos distintos: resumen');
  assert.equal(describePanelConfiguration(eq()), '0 × 0W');
  // Documento y pestaña: con potencias mixtas se ve la configuración real (8 kWp), no «14 × 600W».
  const project = structuredClone(BENCHMARK_PROJECT);
  project.specs = { ...project.specs, panels: [panel('a', 600, 10), panel('b', 500, 4)] };
  const summary = calculateProjectFinancialSummary(project);
  assert.equal(summary.systemCapacityKWp, 8);
  const theme = { id: 't', name: 'T', primary: '#123456', secondary: '#345678', accent: '#123456', accentDark: '#123456', accentLightBg: '#fff', accentBorder: '#123456', barColor: '#123456' };
  const strip = (html: string) => html.replace(/data:[^"]*/g, '');
  const cover = strip(renderToStaticMarkup(React.createElement(PDFCoverPage, { project, summary, activeTheme: theme as never, currentDateStr: '7 octubre 2026' })));
  assert.match(cover, /10 × 600W \+ 4 × 500W/);
  assert.doesNotMatch(cover, /14 Módulos Tier-1 \(600W\)/);
  const energy = strip(renderToStaticMarkup(React.createElement(EnergyAnalysisTab, { project, summary, updateMonthlyConsumption: () => {} })));
  assert.match(energy, /10 × 600W \+ 4 × 500W/);
  assert.doesNotMatch(energy, /14 módulos × 600W/);
});

// Regla 2 del ADR 0006 §4: el precio escrito a mano en la tarjeta del equipo («Equipos y precios») se registra al confirmarlo (Enter o salir
// del campo con la ventana enfocada), solo si cambió y cumple las condiciones; un registro vivo por (propuesta, equipo) y una
// pregunta compacta solo si el equipo no tiene precio genérico. Sin red: el envío automático está apagado.
await section('UnitCostCommit', async () => {
  // ── Confirmación: nada por tecla; Enter o blur con la ventana enfocada, y solo si cambió ──
  {
    const t = createPriceCommitTracker();
    t.focus(100);
    assert.equal(t.commit(101, 'blur', true) === null, false);
    t.focus(100);
    assert.equal(t.commit(100, 'blur', true), null, 'sin cambio no se confirma');
    t.focus(100);
    assert.deepEqual(t.commit(120, 'enter', true), { previousUSD: 100, priceUSD: 120 });
    assert.equal(t.commit(120, 'blur', true), null, 'tras Enter, salir sin otro cambio no repite');
    t.focus(120);
    assert.equal(t.commit(130, 'blur', false), null, 'salir porque la ventana perdió el foco no confirma');
    t.focus(130); // la ventana vuelve y el campo recupera el foco: la base sigue siendo la de antes
    assert.deepEqual(t.commit(130, 'blur', true), { previousUSD: 120, priceUSD: 130 });
    assert.equal(t.commit(140, 'enter', true), null, 'sin foco no hay nada que confirmar');
    const unset = createPriceCommitTracker();
    unset.focus(undefined);
    assert.deepEqual(unset.commit(50, 'enter', true), { previousUSD: undefined, priceUSD: 50 });
  }
  // ── Escenario de store ──
  const serverUrl = 'https://prices.invalid';
  const user = (role: 'EDITOR' | 'LECTOR' = 'EDITOR') => ({ id: 'ana', name: 'Ana', email: 'ana@example.invalid', role, organizationId: 'org-a' });
  const panel = (id: string): SolarEquipmentItem => ({ id, type: 'panel', brand: 'QA', modelSeries: id, displayName: `Panel ${id}`, powerW: 600,
    createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', organizationId: 'org-a', syncServerUrl: serverUrl, version: 1, baseVersion: 1 } as SolarEquipmentItem);
  const project = (id: string, extra: Partial<ProjectSimulation> = {}): ProjectSimulation =>
    ({ ...structuredClone(BENCHMARK_PROJECT), id, organizationId: 'org-a', syncServerUrl: serverUrl, ...extra });
  function reset(session: 'writer' | 'reader' | 'none' = 'writer') {
    store.getState().setSyncSettings(session === 'none'
      ? { serverUrl, authToken: null, currentUser: null, autoSyncEnabled: false }
      : { serverUrl, authToken: 'token', currentUser: user(session === 'reader' ? 'LECTOR' : 'EDITOR'), autoSyncEnabled: false });
    store.setState({
      equipmentCatalog: [panel('eq-1'), panel('eq-2')], projects: [project('pr-1'), project('pr-local', { organizationId: undefined, syncServerUrl: undefined }), project('pr-other', { organizationId: 'org-b' }), project('pr-trash', { isDeleted: true, deletedAt: '2026-11-01T00:00:00Z' })],
      genericPrices: {}, pricePending: { observations: [], voids: [] }, proposalPriceLive: {}, genericQuestionDismissed: {},
    });
  }
  const input = (over: Partial<ProposalPriceCommitInput> = {}): ProposalPriceCommitInput => ({ projectId: 'pr-1', equipmentId: 'eq-1', previousUSD: 100, priceUSD: 120, ...over });
  const commit = (over: Partial<ProposalPriceCommitInput> = {}) => commitProposalPrice(store.getState(), input(over));
  const queued = () => store.getState().pricePending;
  const generic = (priceUSD: number) => ({ priceUSD, observedAt: '2026-11-10T00:00:00.000Z', observationId: 'po-00000000-0000-4000-8000-0000000000aa' });
  { // registra una observación `proposal` con la propuesta y pregunta solo sin genérico
    reset();
    const result = commit();
    assert.ok(result.observationId);
    const [entry] = queued().observations;
    assert.deepEqual([entry.kind, entry.source, entry.projectId, entry.equipmentId, entry.priceUSD], ['observation', 'proposal', 'pr-1', 'eq-1', 120]);
    assert.ok(result.question, 'sin genérico: pregunta');
    assert.deepEqual([result.question!.projectId, result.question!.equipmentId, result.question!.priceUSD, result.question!.observationId], ['pr-1', 'eq-1', 120, result.observationId]);
  }
  { // sin cambio, precio 0 o igual al proveedor/genérico: nada
    reset();
    assert.equal(commit({ priceUSD: 100 }).observationId, null, 'sin cambio');
    assert.equal(commit({ priceUSD: 0 }).observationId, null, 'precio 0');
    assert.equal(commit({ supplierPriceUSD: 120 }).observationId, null, 'igual al proveedor asignado');
    store.setState({ genericPrices: { 'eq-1': generic(120) } });
    assert.equal(commit().observationId, null, 'igual al genérico vigente');
    assert.equal(queued().observations.length, 0);
  }
  { // propuesta local, de otra organización, en papelera, equipo sin resolver, sin sesión o LECTOR: nada
    reset();
    for (const projectId of ['pr-local', 'pr-other', 'pr-trash', 'pr-missing']) assert.equal(commit({ projectId }).observationId, null, projectId);
    assert.equal(commit({ equipmentId: 'eq-unknown' }).observationId, null, 'equipo no resuelto');
    assert.equal(commit({ equipmentId: undefined as unknown as string }).observationId, null);
    reset('none');
    assert.equal(commit().observationId, null, 'modo local apagado');
    reset('reader');
    assert.equal(commit().observationId, null, 'LECTOR no registra');
    assert.equal(queued().observations.length, 0);
  }
  { // un registro vivo por (propuesta, equipo): el anterior se anula
    reset();
    const first = commit().observationId!;
    const second = commit({ previousUSD: 120, priceUSD: 130 }).observationId!;
    assert.notEqual(first, second);
    assert.deepEqual(queued().voids.map((v) => v.id), [first], 'se anula el registro anterior del par');
    assert.equal(store.getState().proposalPriceLive['pr-1|eq-1'], second);
    const other = commit({ equipmentId: 'eq-2' }).observationId!;
    assert.deepEqual(queued().voids.map((v) => v.id), [first], 'otro equipo es otro par');
    assert.equal(store.getState().proposalPriceLive['pr-1|eq-2'], other);
    // persistido y por espacio de trabajo
    assert.equal(serializeSimulationStore(store.getState()).proposalPriceLive?.['pr-1|eq-1'], second);
    assert.equal(captureWorkspace(store.getState()).proposalPriceLive?.['pr-1|eq-1'], second);
    assert.deepEqual(emptyWorkspace().proposalPriceLive, {});
  }
  { // con genérico no se pregunta; «No» suprime la pregunta para ese equipo en la sesión; «Usar» fija el genérico derivado
    reset();
    store.setState({ genericPrices: { 'eq-2': generic(90) } });
    const withGeneric = commit({ equipmentId: 'eq-2' });
    assert.ok(withGeneric.observationId, 'se registra igual');
    assert.equal(withGeneric.question, null, 'con genérico no se pregunta');
    const asked = commit();
    store.getState().dismissGenericQuestion('eq-1');
    assert.equal(commit({ previousUSD: 120, priceUSD: 125 }).question, null, 'tras «No» ya no se pregunta por ese equipo');
    assert.equal(JSON.stringify(serializeSimulationStore(store.getState())).includes('genericQuestionDismissed'), false, 'la supresión vive solo en memoria');
    const id = acceptProposalGenericQuestion(store.getState(), asked.question!);
    assert.ok(id);
    const created = queued().observations.find((entry) => entry.id === id)!;
    assert.deepEqual([created.kind, created.source, created.priceUSD, created.derivedFromId, created.equipmentId], ['generic', 'proposal', 120, asked.observationId, 'eq-1'],
      'usa los datos capturados al confirmar, no el precio actual');
    assert.deepEqual([created.originalCurrency, created.originalPrice], ['USD', 120], 'el genérico desde propuesta guarda moneda y precio original, como los de ofertas');
    const observed = queued().observations.find((entry) => entry.id === asked.observationId)!;
    assert.deepEqual([observed.originalCurrency, observed.originalPrice], ['USD', 120], 'la observación de la propuesta también');
    store.getState().setSyncSettings({ serverUrl, authToken: 'token', currentUser: { ...user(), id: 'otro' }, autoSyncEnabled: false });
    assert.equal(acceptProposalGenericQuestion(store.getState(), asked.question!), null, 'otra sesión no acepta la pregunta');
  }
  // ── Cableado del precio de cada grupo: resuelve el equipo estricto y pasa la confirmación; dibuja la pregunta bajo su tarjeta ──
  {
    const item = panel('eq-1');
    const specs = { ...structuredClone(BENCHMARK_PROJECT).specs, hasBattery: false, panels: [{ id: 'g-1', catalogItemId: 'eq-1', brandModel: 'Nombre cambiado', powerW: 600, count: 4, unitPriceUSD: 100, selectedSupplierInfo: { supplierName: 'Alfa', priceUSD: 95 } }] } as LegacyProjectSpecs;
    const commits: unknown[] = [];
    const asked: unknown[] = [];
    const options = { specs, equipmentCatalog: [item], openSupplierPriceModal: () => {}, updateSpecs: () => {},
      onPriceCommit: (target: object, previousUSD: number | undefined, priceUSD: number) => commits.push({ ...target, previousUSD, priceUSD }),
      priceQuestionFor: (kind: string, index: number, equipmentId: string | undefined) => { asked.push({ kind, index, equipmentId }); return kind === 'panel' && index === 0 ? React.createElement('span', { id: 'q' }, '¿Usar como precio genérico?') : null; } };
    const [row] = buildGroupPrices('panel', options);
    row.onCommit!(100, 110);
    assert.deepEqual(commits[0], { kind: 'panel', index: 0, equipmentId: 'eq-1', supplierPriceUSD: 95, previousUSD: 100, priceUSD: 110 }, 'resuelve con resolveGroupCatalogItem (catalogItemId)');
    assert.ok(row.footer, 'la pregunta va bajo el precio de su grupo');
    assert.deepEqual(asked[0], { kind: 'panel', index: 0, equipmentId: 'eq-1' }, 'el grupo pasa su equipo resuelto para casar la pregunta');
    const [inverterRow] = buildGroupPrices('inverter', options);
    inverterRow.onCommit!(1, 2);
    assert.equal((commits[1] as { equipmentId?: string }).equipmentId, undefined, 'un modelo sin resolver no tiene equipo');
    // En la tarjeta: el campo del precio con su id y su ancla, el proveedor y la pregunta debajo, dentro de la misma tarjeta.
    const card = renderToStaticMarkup(React.createElement(EquipmentGroupList, { kind: 'panel', mode: 'catalog', specs, catalog: [item], updateSpecs: () => {}, onOpenScanner: () => {}, prices: buildGroupPrices('panel', options) }));
    assert.match(card, /<input[^>]*id="pd-cost-panel-0"/);
    assert.match(card, /data-dock-anchor="pd-cost-panel-0"/);
    assert.ok(card.indexOf('pd-cost-panel-0') < card.indexOf('>Alfa<') && card.indexOf('>Alfa<') < card.indexOf('id="q"'), 'precio, proveedor y pregunta, en ese orden');
  }
  // ── Estado de la pregunta en el dock: se casa por fila y equipo, y un confirmado rechazado en la misma fila la quita ──
  {
    const q = (over: Partial<RowQuestion> = {}): RowQuestion => ({ projectId: 'pr-1', equipmentId: 'eq-1', priceUSD: 120, observationId: 'po-1', scope: 's', userId: 'ana', kind: 'panel', index: 0, ...over });
    const panel0 = { kind: 'panel' as const, index: 0 };
    const none = { observationId: null, question: null };
    // 120 creó la pregunta; luego 100 (igual al proveedor) se rechaza en la misma fila: la pregunta de 120 ya no vale
    assert.equal(nextRowQuestion(q(), panel0, none), null, 'un confirmado rechazado en la misma fila quita la pregunta');
    assert.deepEqual(nextRowQuestion(q(), { kind: 'inverter', index: 0 }, none), q(), 'un rechazo en otra fila no la toca');
    assert.equal(nextRowQuestion(q(), { kind: 'inverter', index: 0 }, { observationId: 'po-2', question: null }), null, 'un registro nuevo sin pregunta la reemplaza');
    const { kind: _k, index: _i, ...plain } = q({ priceUSD: 130, observationId: 'po-3' });
    assert.deepEqual(nextRowQuestion(q(), panel0, { observationId: 'po-3', question: plain }), q({ priceUSD: 130, observationId: 'po-3' }));
    // casado por propuesta, fila y equipo
    assert.deepEqual(rowQuestionFor(q(), 'pr-1', 'panel', 0, 'eq-1'), q());
    assert.equal(rowQuestionFor(q(), 'pr-1', 'panel', 0, 'eq-2'), null, 'la fila ahora tiene otro modelo');
    assert.equal(rowQuestionFor(q(), 'pr-1', 'panel', 0, undefined), null, 'la fila ya no resuelve el equipo');
    assert.equal(rowQuestionFor(q(), 'pr-1', 'panel', 1, 'eq-1'), null);
    assert.equal(rowQuestionFor(q(), 'pr-2', 'panel', 0, 'eq-1'), null);
    assert.equal(rowQuestionFor(null, 'pr-1', 'panel', 0, 'eq-1'), null);
  }
});

done();
