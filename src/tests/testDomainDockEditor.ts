import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { BENCHMARK_LEGACY_SPECS, BENCHMARK_PROJECT } from '../engine/referenceCase';
import { calculateCostMatrixSummary, calculateProjectFinancialSummary } from '../engine/financeEngine';
import { getProjectBatteries } from '../utils/equipmentSpecsUtils';
import { batteryBank, readEquipment } from '../../shared/equipment';
import type { ProjectSimulation, LegacyProjectSpecs, PanelItemSpec, SystemSpecs, UtilityRates } from '../types';
import { resolveBatteryDodPct } from '../../shared/projectDefaults';
import * as shared from '../../shared/projectDefaults';
import * as dockDefaults from '../components/simulator/params/logic/dockDefaults';
import { commitNumberDraft } from '../components/simulator/params/logic/commitNumberDraft';
import { computeLoadProfilePreview } from '../components/simulator/params/logic/loadProfilePreview';
import { PricingParamsSection } from '../components/simulator/sidebar/PricingParamsSection';
import { BatteryEquipmentSection } from '../components/simulator/sidebar/BatteryEquipmentSection';
import { DirectPrice } from '../components/simulator/params/sections/pricing/DirectPrice';
import { calculateRecommendedPanelCount, calculateMonthlySolarProduction } from '../engine/solarEngine';
import { resolveAssumptions, ASSUMPTION_RULES, DEFAULT_ANNUAL_DEGRADATION_PCT, DEFAULT_DETAILED_SYSTEM_LOSSES_PCT, DEFAULT_DISCOUNT_RATE_PCT, DEFAULT_ENERGY_INFLATION_PCT, DEFAULT_PROJECT_LIFESPAN_YEARS, DEFAULT_QUOTE_VALIDITY_DAYS, isValidAssumption, resolveAssumption, type AssumptionKey } from '../../shared/assumptions';
import { useSimulationStore as store, useSimulationStore } from '../store/useSimulationStore';
import { FinancialsParamsSection } from '../components/simulator/sidebar/FinancialsParamsSection';
import { EquipmentParamsSection } from '../components/simulator/sidebar/EquipmentParamsSection';
import { RatesFields, DistributorMismatchNotice } from '../components/simulator/params/sections/rates/RatesFields';
import { normalizeProposalDraft } from '../../shared/aiProposal';
import { prepareProposalDraftProject } from '../utils/proposalDraftProject';
import { DEFAULT_RD_TARIFF_MATRIX, getReferenceEnergyRateUSD } from '../data/rdTariffs';
import { applyProjectEdits, type ProjectFieldEdit } from '../domain/projectEditTransaction';
import { projectIntentEdits, type ProjectIntent } from '../domain/editIntents';
import { RD_PROVINCES } from '../data/rdProvinces';
import { DOCK_GESTURES, GESTURE_CATALOG, canonicalJson, genericFor, resetGestureStore, runDockGesture, sectionsOf } from './support/dockGestures';
import { PROJECT_FIELDS, concretePath, findProjectField } from '../domain/projectFields';
import { ANCHOR_EXEMPTIONS, DOCK_SECTION_KEYS, anchorForPath, sectionAnchorId } from '../domain/fieldAnchors';
import { ParamRow, ParamSection, StackedField, ItemCard } from '../components/simulator/params/ui';
import { UnitPriceField } from '../components/simulator/params/sections/pricing/UnitPriceField';
import { DOCK_SECTION_KEYS as DOCK_KEYS_OF_DOCK } from '../components/simulator/params/logic/dockSections';
import { DEFAULT_SIMULATION_SETTINGS } from '../store/defaultSimulationSettings';
import { newProposalUtility } from '../domain/newProposal';
import { planDistributorChange, exportFeeValue } from '../components/simulator/params/sections/rates/ratesLogic';
import { buildProjectFromDraft } from '../domain/proposalDraft';
import { proposalDatasheets } from '../utils/proposalDatasheets';
import { detachedCatalogIdentity, resolveGroupCatalogItem } from '../utils/equipmentGroups';
import { createGroupActions } from '../components/simulator/params/sections/equipment/equipmentGroupModel';
import type { SolarEquipmentItem } from '../types/equipment';
import { GRID_CONNECTION_MODES, gridConnectionFields, normalizeGridConnectionPatch, resolveGridConnection } from '../../shared/gridConnection';
import { applyProjectEdit } from '../domain/projectEdit';
import { createDocumentTextContext, FACTORY_TEXTS, regulatoryNoteDefault, resolveDocumentText } from '../../shared/documentTexts';
import { DEFAULT_AGENT_POLICY } from '../store/slices/agentSlice';
import { executeAgentTool } from '../features/agentTools/registry';
import { assistantOwner } from '../features/assistant/tools';
import { validateAssistantEdits } from '../features/assistant/validation';
import { projectType } from '../components/dashboard/projectPresentation';
import { classifyTariffMatrix, factoryTariffUpdateNotice, RETIRED_FACTORY_TARIFF_MATRICES, tariffMatrixFingerprint, upgradeRetiredFactoryTariffMatrix } from '../data/factoryTariffMatrixVersions';
import { mergeExtractedTariffs, normalizeStoredTariffMatrix } from '../utils/tariffExtraction';
import { hydrateSimulationStore } from '../store/persistence/hydrateSimulationStore';
import { serializeSimulationStore } from '../store/persistence/serializeSimulationStore';
import { createTariffSlice } from '../store/slices/tariffSlice';
import { SyncService } from '../services/syncService';
import type { GlobalTariffMatrix } from '../types/tariffs';
import { section, finish, resetEachSection, restoreEachSection } from './support/testKitA';

resetEachSection(useSimulationStore);
restoreEachSection(SyncService);

const h = React.createElement;
const noop = () => {};
const render = (node: React.ReactElement) => renderToStaticMarkup(node);
const valueOf = (html: string, id: string): string | undefined => new RegExp(`id="${id}"[^>]*value="([^"]*)"`).exec(html)?.[1];

await section('DockDefaultBugFixes', async () => {
  // Propuesta heredada (solo espejo, sin grupos): el dock y el motor siguen leyéndola por el módulo de equipos.
  const base = { ...structuredClone(BENCHMARK_PROJECT), specs: { ...BENCHMARK_LEGACY_SPECS } };
  const projectOf = (specs: Partial<LegacyProjectSpecs> = {}): ProjectSimulation => ({ ...base, specs: { ...base.specs, ...specs } });
  // ── Bug 1: borrador de DOD/eficiencia ───────────────────────────────────────────────────────
  {
    const range = { min: 1, max: 100 };
    assert.equal(commitNumberDraft('', 90, range), 90, 'vacío conserva el anterior');
    assert.equal(commitNumberDraft('   ', 90, range), 90);
    assert.equal(commitNumberDraft('abc', 90, range), 90, 'no numérico conserva el anterior');
    assert.equal(commitNumberDraft('0', 90, range), 1, '0 se limita al mínimo');
    assert.equal(commitNumberDraft('-5', 90, range), 1);
    assert.equal(commitNumberDraft('150', 90, range), 100);
    assert.equal(commitNumberDraft('85.5', 90, range), 85.5);
    assert.equal(commitNumberDraft('0', 60, { min: 0.01, belowMin: 'revert' }), 60, 'belowMin revert: el 0 no se confirma');
    assert.equal(commitNumberDraft('55', 60, { min: 0.01, belowMin: 'revert' }), 55);
  }
  // ── Bug 6: una sola eficiencia/DOD por defecto, en un módulo neutral ───────────────────────
  {
    assert.equal(shared.DEFAULT_BATTERY_EFFICIENCY_PCT, 90, 'valor del motor de energía');
    assert.equal(shared.DEFAULT_BATTERY_DOD_PCT, 90);
    assert.equal(dockDefaults.DEFAULT_BATTERY_EFFICIENCY_PCT, shared.DEFAULT_BATTERY_EFFICIENCY_PCT);
    assert.equal(dockDefaults.DEFAULT_BATTERY_DOD_PCT, shared.DEFAULT_BATTERY_DOD_PCT);
    const battery = (specs: object) => render(h(BatteryEquipmentSection, {
      project: projectOf({ hasBattery: true, batteryDOD: undefined, batteryEfficiencyPct: undefined, ...specs } as Partial<LegacyProjectSpecs>),
      isDetailed: true, updateSpecs: noop,
    }));
    assert.equal(valueOf(battery({}), 'dock-battery-efficiency'), '90', 'el campo muestra lo que usa el motor');
    assert.equal(valueOf(battery({ batteryDOD: 0, batteryEfficiencyPct: 0 }), 'dock-battery-dod'), '90');
    assert.equal(valueOf(battery({ batteryDOD: 0, batteryEfficiencyPct: 0 }), 'dock-battery-efficiency'), '90');
    assert.equal(valueOf(battery({ batteryDOD: 70, batteryEfficiencyPct: 88 }), 'dock-battery-efficiency'), '88');
    const withBattery = (specs: Partial<LegacyProjectSpecs>) => ({ ...base.specs, hasBattery: true, batteries: undefined, batteryCapacityKWh: 10, batteryCount: 1, ...specs } as LegacyProjectSpecs);
    const usable = (specs: Partial<LegacyProjectSpecs>) => calculateProjectFinancialSummary(projectOf(withBattery(specs))).batteryUsableKWh;
    const reference = usable({ batteryDOD: 90, batteryEfficiencyPct: 90 });
    assert.equal(usable({ batteryDOD: 90, batteryEfficiencyPct: undefined }), reference, 'financeEngine usa 90, no 92');
    assert.equal(usable({ batteryDOD: undefined, batteryEfficiencyPct: 90 }), reference, 'DOD ausente: 90, no 80');
    assert.equal(usable({ batteryDOD: 0, batteryEfficiencyPct: 0 }), reference);
    const unset = getProjectBatteries(withBattery({ batteryEfficiencyPct: undefined, batteryDOD: undefined }))[0];
    assert.equal(unset.efficiencyPct, undefined, 'el grupo puede guardar el dato vacío');
    assert.equal(unset.dodPct, undefined);
    assert.equal(batteryBank(readEquipment(withBattery({ batteryEfficiencyPct: undefined, batteryDOD: undefined }))).efficiencyPct, 90, 'el motor aplica el 90');
    assert.equal(batteryBank(readEquipment(withBattery({ batteryEfficiencyPct: undefined, batteryDOD: undefined }))).dodPct, 90);
    const preview = (specs: Partial<LegacyProjectSpecs>) => computeLoadProfilePreview(projectOf(withBattery(specs)), 'BTS2', 900);
    assert.deepEqual(preview({ batteryEfficiencyPct: undefined, batteryDOD: undefined }), preview({ batteryEfficiencyPct: 90, batteryDOD: 90 }));
  }
  // ── Bug 2: costo y venta por Wp reales ─────────────────────────────────────────────────────
  // F1 (Dock A): la franja de costo / ganancia / venta por Wp salió del dock (se ve en el visor). Ninguna cifra de relleno
  // (0.86, 1.08, 1,080) vuelve a aparecer en la sección, con o sin matriz.
  {
    const pricing = (summary: unknown) => render(h(PricingParamsSection, { project: projectOf({ pricingMode: 'cost_matrix' }), summary: summary as never, updateSpecs: noop }));
    for (const summary of [{}, { costMatrix: { costPerWattUSD: 0, salePricePerWattUSD: 0, precioKilosVentasUSD: 0 } }, { costMatrix: { costPerWattUSD: 0.9, salePricePerWattUSD: 1.2, precioKilosVentasUSD: 1200 } }]) {
      const html = pricing(summary);
      assert.doesNotMatch(html, /Costo \/Wp|Ganancia \/Wp|Venta \/Wp|Venta \/kWp|Total de venta/, 'sin vistas previas en el dock');
      assert.doesNotMatch(html, /0\.86|1\.08|1,080/, 'sin cifras de relleno');
    }
  }
  // ── Bug 3: precio directo coherente ─────────────────────────────────────────────────────────
  {
    const direct = (specs: object) => render(h(DirectPrice, {
      specs: { ...base.specs, pricingMode: 'direct_watt', pricePerWattUSD: undefined, pricePerKWpUSD: undefined, ...specs } as unknown as LegacyProjectSpecs,
      summary: { systemCapacityKWp: 10 } as never, updateSpecs: noop,
    }));
    for (const zero of [0, -1]) {
      const html = direct({ pricePerWattUSD: zero });
      assert.equal(valueOf(html, 'pd-price-w'), '1.13', '$/W ≤ 0 no es válido (el motor lo ignora): default del motor (1.13, antes 1.15 en la vista)');
      assert.equal(valueOf(html, 'pd-price-kwp'), '1130', '$/kWp sale del mismo valor');
    }
    assert.equal(valueOf(direct({ pricePerWattUSD: 0.5 }), 'pd-price-kwp'), '500');
    // Cadena única con el motor: specs > 0, luego financials > 0, luego el default.
    assert.equal(shared.resolvePricePerWattUSD({ pricePerWattUSD: 0 }, { pricePerWattUSD: 1.2 }), 1.2);
    assert.equal(shared.resolvePricePerWattUSD({ pricePerWattUSD: 0.9 }, { pricePerWattUSD: 1.2 }), 0.9);
    assert.equal(shared.resolvePricePerWattUSD({}, { pricePerWattUSD: -1 }), 1.13);
    assert.equal(shared.resolvePricePerWattUSD({ pricePerWattUSD: NaN }, undefined), 1.13);
    for (const specsPrice of [0, -1, undefined]) {
      const project = projectOf({ pricingMode: 'direct_watt', pricePerWattUSD: specsPrice, pricePerKWpUSD: undefined } as unknown as Partial<LegacyProjectSpecs>);
      const html = render(h(PricingParamsSection, { project: { ...project, financials: { ...project.financials, pricePerWattUSD: 1.2 } }, summary: {} as never, updateSpecs: noop }));
      assert.equal(valueOf(html, 'pd-price-w'), '1.2', 'la vista sigue la cadena del motor: financials.pricePerWattUSD');
      assert.equal(valueOf(html, 'pd-price-kwp'), '1200');
    }
    {
      // $/kWp guardado que ya no corresponde al $/W efectivo (obsoleto): se deriva del $/W.
      const project = projectOf({ pricingMode: 'direct_watt', pricePerWattUSD: 0, pricePerKWpUSD: 999 } as unknown as Partial<LegacyProjectSpecs>);
      const html = render(h(PricingParamsSection, { project: { ...project, financials: { ...project.financials, pricePerWattUSD: 1.2 } }, summary: {} as never, updateSpecs: noop }));
      assert.equal(valueOf(html, 'pd-price-kwp'), '1200', '$/kWp obsoleto no se muestra');
      const synced = projectOf({ pricingMode: 'direct_watt', pricePerWattUSD: 1.235, pricePerKWpUSD: 1234.56 } as unknown as Partial<LegacyProjectSpecs>);
      assert.equal(valueOf(render(h(PricingParamsSection, { project: synced, summary: {} as never, updateSpecs: noop })), 'pd-price-kwp'), '1234.56', 'un $/kWp sincronizado (redondeo de $/W a 3 decimales) se conserva');
    }
    const finance = readFileSync('src/engine/financeEngine.ts', 'utf8');
    assert(finance.includes('resolvePricePerWattUSD('), 'financeEngine usa el helper compartido');
    assert.equal(valueOf(direct({ pricePerWattUSD: 0.5, pricePerKWpUSD: 0 }), 'pd-price-kwp'), '500', '$/kWp 0 también cae al valor derivado');
    assert.equal(valueOf(direct({ pricePerWattUSD: 0.52, pricePerKWpUSD: 520 }), 'pd-price-kwp'), '520');
  }
  // ── Bugs 4 y 5: tasa y multiplicador con una sola regla ────────────────────────────────────
  {
    assert.equal(shared.resolveDopRate(undefined), 60);
    assert.equal(shared.resolveDopRate(0), 60);
    assert.equal(shared.resolveDopRate(-3), 60);
    assert.equal(shared.resolveDopRate(NaN), 60);
    assert.equal(shared.resolveDopRate(58.5), 58.5);
    assert.equal(shared.resolveSaleMarginMultiplier(undefined), 1.25);
    assert.equal(shared.resolveSaleMarginMultiplier(0), 1.25);
    assert.equal(shared.resolveSaleMarginMultiplier(-1), 1.25);
    assert.equal(shared.resolveSaleMarginMultiplier(1.3), 1.3);
    const pricing = (specs: object) => render(h(PricingParamsSection, { project: projectOf({ pricingMode: 'cost_matrix', ...specs } as Partial<LegacyProjectSpecs>), summary: {} as never, updateSpecs: noop }));
    for (const rate of [0, -5]) assert.equal(valueOf(pricing({ dopExchangeRate: rate }), 'pd-dop-rate'), '60', 'la vista usa la misma regla que el cálculo');
    assert.equal(valueOf(pricing({ dopExchangeRate: 58 }), 'pd-dop-rate'), '58');
    const matrix = (specs: Partial<LegacyProjectSpecs>) => calculateCostMatrixSummary({ ...base.specs, ...specs } as LegacyProjectSpecs, 5);
    assert.equal(matrix({ dopExchangeRate: -5 }).dopExchangeRate, 60, 'el motor ignora una tasa negativa');
    assert.equal(matrix({ saleMarginMultiplier: -1 }).saleMarginMultiplier, 1.25, 'el motor ignora un multiplicador negativo');
    assert.equal(matrix({ saleMarginMultiplier: 0 }).saleMarginMultiplier, 1.25);
  }
  // ── Bug 7: sin duplicados fuera del dock ───────────────────────────────────────────────────
  {
    const quotation = readFileSync('src/components/simulator/tabs/QuotationEquipmentsTab.tsx', 'utf8');
    for (const literal of ['C-0030', '555-0199', 'Lux Power LXP', 'Hinaess', 'TOPHIKU6', '|| 1.25']) assert(!quotation.includes(literal), `QuotationEquipmentsTab repite «${literal}»`);
    const finance = readFileSync('src/engine/financeEngine.ts', 'utf8');
    for (const literal of ['1.13', '60.0', '170.0', '|| 1.25', '|| 80', '|| 92']) assert(!finance.includes(literal), `financeEngine repite «${literal}»`);
    const utils = readFileSync('src/utils/equipmentSpecsUtils.ts', 'utf8');
    for (const literal of ['|| 90', '|| 95']) assert(!utils.includes(literal), `equipmentSpecsUtils repite «${literal}»`);
    for (const file of ['src/components/common/EquipmentEditorModal.tsx', 'src/components/common/EquipmentManagerSettingsTab.tsx']) {
      const text = readFileSync(file, 'utf8');
      assert(!/batteryEfficiencyPct(\s*\|\|\s*|\s*\?\s*)95|"battery" \? 95/.test(text) && !text.includes('batteryEfficiencyPct || 95') && !text.includes('"battery" ? 95'), `${file} repite la eficiencia 95`);
    }
    assert.match(quotation, /QUOTATION_PANEL_BRAND_FALLBACK/, 'la cotización conserva su marca de panel sin nombre (620 W), ahora con nombre');
    assert.equal(shared.QUOTATION_PANEL_BRAND_FALLBACK, 'Módulos CANADIAN SOLAR TOPHIKU6 CS6.1-72TD (620W)');
    assert.equal(dockDefaults.MANUAL_BRAND_PLACEHOLDER, shared.MANUAL_BRAND_PLACEHOLDER);
    assert.equal(dockDefaults.SAMPLE_QUOTE_NUMBER, shared.SAMPLE_QUOTE_NUMBER);
    assert.equal(shared.DEFAULT_PRICE_PER_WATT_USD, 1.13, 'valor del motor: el que determina los totales');
    assert.equal(dockDefaults.DEFAULT_PRICE_PER_WATT_USD, shared.DEFAULT_PRICE_PER_WATT_USD);
    assert.equal(dockDefaults.DEFAULT_DOP_RATE, shared.DEFAULT_DOP_RATE);
    assert.equal(dockDefaults.DEFAULT_INSTALLATION_USD_PER_KWP, shared.DEFAULT_INSTALLATION_USD_PER_KWP);
  }
});

await section('DockEffectiveAssumptions', async () => {
  /**
   * Revisión del PR #100: lo que el dock muestra como valor efectivo es el que usa el cálculo, y ambos salen de
   * `resolveAssumptions` sobre el proyecto completo (AGENTS.md, ADR 0003).
   */
  const clone = (): ProjectSimulation => structuredClone(BENCHMARK_PROJECT);
  const variant = (patch: (p: ProjectSimulation) => void): ProjectSimulation => { const p = clone(); patch(p); return p; };
  const without = <T extends object>(source: T, ...keys: string[]): T => { const copy = { ...source } as Record<string, unknown>; for (const k of keys) delete copy[k]; return copy as T; };
  const variants: Record<string, ProjectSimulation> = {
    complete: clone(),
    exchangeInRatesOnly: variant((p) => { p.specs = without(p.specs, 'dopExchangeRate'); p.rates.usdExchangeRate = 58; }),
    exchangeZeroInSpecs: variant((p) => { p.specs.dopExchangeRate = 0; p.rates.usdExchangeRate = 57; }),
    coverageZero: variant((p) => { p.rates.targetCoveragePct = 0; }),
    coverageOutOfRange: variant((p) => { p.rates.targetCoveragePct = 900; }),
    exportFeeInvalid: variant((p) => { p.rates.gridExportFeePct = -5; }),
    exportFeeZero: variant((p) => { p.rates.gridExportFeePct = 0; }),
    installationInvalid: variant((p) => { p.specs.installationUnitPriceUSD = Number.NaN; }),
    installationZero: variant((p) => { p.specs.installationUnitPriceUSD = 0; }),
    marginZero: variant((p) => { p.specs.saleMarginMultiplier = 0; }),
    discountMissing: variant((p) => { p.financials = without(p.financials, 'discountRatePct'); }),
    discountOutOfRange: variant((p) => { p.financials.discountRatePct = 400; }),
    lossesOutOfRange: variant((p) => { p.specs.systemLosses = 150; }),
    lifespanFractional: variant((p) => { p.financials.projectLifespanYears = 25.5; }),
    batteryYearFractional: variant((p) => { p.specs.hasBattery = true; p.specs.batteryReplacementCostUSD = 3500; p.specs.batteryLifespanYears = 7.5; }),
    degradationOutOfRange: variant((p) => { p.specs.annualDegradation = 12; }),
  };
  for (const [name, project] of Object.entries(variants)) {
    const used = resolveAssumptions(project);
    const summary = calculateProjectFinancialSummary(project);
    const label = (field: string) => `${name}: ${field}`;
    // Precios: tasa, margen y mano de obra del dock = los de la matriz de costos del motor.
    const pricing = render(h(PricingParamsSection, { project, summary, updateSpecs: noop }));
    const installation = summary.costMatrix.items[summary.costMatrix.items.length - 1];
    assert.equal(Number(valueOf(pricing, 'pd-dop-rate')), summary.costMatrix.dopExchangeRate, label('tasa DOP/USD mostrada = tasa de la matriz'));
    assert.equal(summary.costMatrix.dopExchangeRate, used.dopExchangeRate, label('la matriz usa la tasa resuelta'));
    assert.equal(Number(valueOf(pricing, 'pd-margin')), Math.round((summary.costMatrix.saleMarginMultiplier - 1) * 100 * 10) / 10, label('margen mostrado = margen de la matriz'));
    assert.equal(Number(valueOf(pricing, 'pd-cost-installation')), installation.unitPriceUSD, label('mano de obra mostrada = la de la matriz'));
    assert.equal(installation.unitPriceUSD, used.installationUsdPerKwp, label('la matriz usa la mano de obra resuelta'));
    // Años enteros: el flujo recorre la vida resuelta y la reposición de baterías cae en el año resuelto (una fracción no la pierde).
    assert.equal(summary.cashFlow25Years.length, used.projectLifespanYears, label('el flujo recorre la vida resuelta'));
    assert.ok(Number.isInteger(used.projectLifespanYears) && Number.isInteger(used.batteryReplacementYear), label('años enteros'));
    if (project.specs.hasBattery && project.specs.batteryReplacementCostUSD) {
      const plain = calculateProjectFinancialSummary({ ...project, specs: { ...project.specs, batteryReplacementCostUSD: 0 } });
      const row = (s: typeof summary) => s.cashFlow25Years[used.batteryReplacementYear - 1].netCashFlowUSD;
      assert.ok(Math.abs(row(plain) - row(summary) - project.specs.batteryReplacementCostUSD) < 0.01, label('la reposición cae en el año resuelto'));
    }
    // Finanzas: la tasa de descuento mostrada es la del VAN.
    const finHtml = render(h(FinancialsParamsSection, { project, updateFinancials: noop }));
    const shownDiscount = Number(valueOf(finHtml, 'pd-discount-rate'));
    assert.equal(shownDiscount, used.discountRatePct, label('descuento mostrado = resuelto'));
    const npv = summary.cashFlow25Years.reduce((sum, row, i) => sum + row.netCashFlowUSD / Math.pow(1 + shownDiscount / 100, i + 1), -summary.grossInvestmentUSD);
    assert.ok(Math.abs(npv - summary.npvUSD) < 0.5, label(`el VAN usa la tasa mostrada (${npv} vs ${summary.npvUSD})`));
    // Tarifas: cobertura y retención mostradas = las resueltas.
    const rates = render(h(RatesFields, { project, projectionEnabled: false, updateRates: noop, updateSpecs: noop } as never));
    assert.equal(Number(valueOf(rates, 'pd-rates-coverage')), used.targetCoveragePct, label('cobertura mostrada = resuelta'));
    assert.equal(Number(valueOf(rates, 'pd-rates-export')), used.gridExportFeePct, label('retención mostrada = resuelta'));
    assert.match(rates, new RegExp(`retención del ${used.gridExportFeePct}%`), label('texto de retención = resuelto'));
    // Equipamiento: pérdidas, cobertura del texto y (modo detallado) degradación.
    const equipment = render(h(EquipmentParamsSection, { project, summary, updateSpecs: noop } as never));
    assert.equal(Number(valueOf(equipment, 'dock-equipment-losses')), used.systemLossesPct, label('pérdidas mostradas = resueltas'));
    if (project.specs.autoCalculatePanels) assert.match(equipment, new RegExp(`cubrir el ${used.targetCoveragePct}% del consumo`), label('texto de cobertura = resuelto'));
    const detailed = { ...project, specs: { ...project.specs, isDetailed: true } };
    const manual = render(h(EquipmentParamsSection, { project: detailed, summary, updateSpecs: noop } as never));
    const shownDegradation = valueOf(manual, 'dock-panel-degradation');
    if (shownDegradation !== undefined) assert.equal(Number(shownDegradation), resolveAssumptions(detailed).annualDegradationPct, label('degradación mostrada = resuelta'));
  }
  // 1. Cobertura en la ruta de actualización: 0 o fuera de rango dimensiona con el valor resuelto (95 %), no con 1 %.
  {
    const original = store.getState();
    try {
      const auto = variant((p) => { p.specs.autoCalculatePanels = true; p.rates.targetCoveragePct = 95; });
      const expected = (coverage: number) => calculateRecommendedPanelCount(auto.client.province, auto.monthlyConsumption, readEquipment(auto.specs).panels[0].powerW, coverage, resolveAssumptions(auto).systemLossesPct, auto.client.customMonthlyHSP).recommendedPanelCount;
      const countAfter = (coverage: number) => {
        store.setState({ projects: [structuredClone(auto)], activeProjectId: auto.id });
        store.getState().updateRates({ targetCoveragePct: coverage });
        return readEquipment(store.getState().getActiveProject().specs).panels[0].count;
      };
      assert.equal(countAfter(95), expected(95));
      assert.notEqual(expected(95), expected(1), 'la prueba distingue 95 % de 1 %');
      assert.equal(countAfter(0), expected(95), 'cobertura 0 dimensiona con 95 %, no con 1 %');
      assert.equal(countAfter(900), expected(95), 'cobertura fuera de rango dimensiona con 95 %');
      assert.equal(countAfter(60), expected(60), 'una cobertura válida se respeta');
      // El mismo valor resuelto en las demás rutas que dimensionan (consumo mensual y cambio de provincia).
      store.setState({ projects: [{ ...structuredClone(auto), rates: { ...auto.rates, targetCoveragePct: 0 } }], activeProjectId: auto.id });
      store.getState().updateMonthlyConsumption(0, auto.monthlyConsumption[0]);
      const viaConsumption = readEquipment(store.getState().getActiveProject().specs).panels[0].count;
      const reference = (consumption: number[]) => calculateRecommendedPanelCount(auto.client.province, consumption, readEquipment(auto.specs).panels[0].powerW, 95, resolveAssumptions(auto).systemLossesPct, auto.client.customMonthlyHSP).recommendedPanelCount;
      assert.equal(viaConsumption, reference(store.getState().getActiveProject().monthlyConsumption), 'consumo con cobertura 0: dimensiona con 95 %');
    } finally {
      store.setState(original, true);
    }
  }
  // 2. Cobertura en los borradores de IA: la pantalla, el normalizador y el borrador usan la cobertura resuelta.
  {
    const draft = { province: 'Santiago', monthlyConsumptionKWh: Array(12).fill(1000), observedMonthlyConsumptionKWh: Array(12).fill(1000), targetCoveragePct: 0, panels: [{ id: 'a', brandModel: 'P', powerW: 550, count: 1 }] } as never;
    const target = (coverage: number) => { const s = calculateRecommendedPanelCount('Santiago', Array(12).fill(1000), 550, coverage, undefined, undefined); return (s.targetAnnualKWh / s.annualSpecificYieldKWhPerKWp).toFixed(2); };
    assert.notEqual(target(95), target(1), 'la prueba distingue 95 % de 1 %');
    const normalized = normalizeProposalDraft({ targetCoveragePct: 0, clientName: 'C', hasBattery: false, monthlyConsumptionKWh: Array(12).fill(1000) } as never, [], { province: 'Santiago' } as never);
    assert.equal(normalized.targetCoveragePct, 95, 'el normalizador no convierte 0 en 1 %');
    const base = variant((p) => { p.rates.targetCoveragePct = 0; });
    const prepared = prepareProposalDraftProject(base, { monthlyConsumptionKWh: Array(12).fill(1000), averageMonthlyKWh: 1000, province: 'Santiago', distributor: 'EDENORTE', tariffCode: 'BTS1', targetCoveragePct: 0, recommendedPanelCount: 12, selectedPanelWatts: 550 } as never, DEFAULT_RD_TARIFF_MATRIX as never, { isNew: true });
    assert.equal(prepared.rates.targetCoveragePct, 95, 'el borrador guarda la cobertura resuelta');
  }
  // 3. Tasa en el editor de precios: solo en rates, el editor muestra la que usa la matriz y escribir 60 la corrige.
  {
    const project = variants.exchangeInRatesOnly;
    const html = render(h(PricingParamsSection, { project, summary: calculateProjectFinancialSummary(project), updateSpecs: noop }));
    assert.equal(valueOf(html, 'pd-dop-rate'), '58', 'muestra 58, no 60');
    assert.equal(calculateProjectFinancialSummary(project).costMatrix.dopExchangeRate, 58);
  }
});

await section('DockRulesInDomain', async () => {
  const otherProvince = RD_PROVINCES.find((province) => province.name !== BENCHMARK_PROJECT.client.province && province.avgHSP !== RD_PROVINCES[0].avgHSP)!.name;
  const NOW = 1767225600000;
  type Batch = ProjectFieldEdit[] | { intent: ProjectIntent };
  const path = (p: string, value: unknown): ProjectFieldEdit[] => [{ path: p, value }];
  const intent = (value: ProjectIntent): Batch => ({ intent: value });
  /** El lote mínimo de cada gesto: lo que diría el asistente o un agente. */
  const BATCHES: Record<string, Batch> = {
    'distribuidora EDENORTE': path('rates.distributor', 'EDENORTE'), 'distribuidora CEPM': path('rates.distributor', 'CEPM'),
    'distribuidora con precio a mano': path('rates.distributor', 'EDEESTE'), 'distribuidora con perfil manual': path('rates.distributor', 'EDESUR'),
    'tarifa BTD': path('rates.tariffCode', 'BTD'), 'tarifa BTS1': path('rates.tariffCode', 'BTS1'), 'tarifa con perfil manual': path('rates.tariffCode', 'BTS2'),
    'tarifa oficial': path('rates.energyRateSource', 'reference'), 'perfil residencial': path('specs.loadProfilePreset', 'residential'),
    'perfil comercial': path('specs.loadProfilePreset', 'commercial'), 'perfil industrial': path('specs.loadProfilePreset', 'industrial'),
    'perfil manual': path('specs.loadProfilePreset', 'custom'), 'consumo diurno 60': path('specs.daytimeLoadRatio', 60), provincia: path('client.province', otherProvince),
    'margen 30 %': intent({ kind: 'marginPct', pct: 30 }), 'margen 27,35 %': intent({ kind: 'marginPct', pct: 27.35 }),
    'margen rápido 35 %': intent({ kind: 'marginPct', pct: 35, quick: true }), 'margen negativo': intent({ kind: 'marginPct', pct: -5 }),
    'modo directo': path('specs.pricingMode', 'direct_watt'), 'modo matriz': path('specs.pricingMode', 'cost_matrix'), '$/W 1,25': path('specs.pricePerWattUSD', 1.25),
    '$/kWp 1330': path('specs.pricePerKWpUSD', 1330), 'sugerir de costos': intent({ kind: 'suggestDirectPrice' }), 'mejor proveedor': path('specs.autoSupplierPricing', true),
    'mejor proveedor con batería': path('specs.autoSupplierPricing', true), 'precio a mano panel': path('specs.panels[0].unitPriceUSD', 120),
    'precio a mano inversor': path('specs.inverters[0].unitPriceUSD', 2100), 'catálogo: panel B': path('specs.panels[0].catalogItemId', 'p-b'),
    'catálogo: panel C (agotado)': path('specs.panels[0].catalogItemId', 'p-c'), 'catálogo: inversor B (genérico)': path('specs.inverters[0].catalogItemId', 'i-b'),
    'catálogo: batería A': path('specs.batteries[0].catalogItemId', 'b-a'), 'catálogo: batería B (genérico)': path('specs.batteries[0].catalogItemId', 'b-b'),
    'catálogo: panel secundario': path('specs.panels[1].catalogItemId', 'p-a'), 'añadir panel': intent({ kind: 'addGroup', equipment: 'panel', now: NOW }),
    'añadir batería': intent({ kind: 'addGroup', equipment: 'battery', now: NOW }), 'quitar grupo': intent({ kind: 'removeGroup', equipment: 'panel', index: 1 }),
    'cantidad de paneles': path('specs.panels[0].count', 40), 'marca a mano': path('specs.panels[0].brandModel', 'Mi panel 600W'),
    'marca del catálogo a mano': path('specs.panels[0].brandModel', 'Panel B 700W'), 'potencia a mano': path('specs.panels[0].powerW', 600),
    'incluir batería': path('specs.hasBattery', true),
  };
  assert.deepEqual(Object.keys(BATCHES).sort(), DOCK_GESTURES.map((g) => g.label).sort(), 'cada gesto del dock tiene su lote equivalente');
  const context = () => ({ equipmentCatalog: GESTURE_CATALOG, tariffMatrix: store.getState().tariffMatrix, genericPriceFor: genericFor, calculationMode: 'legacy' as const });
  const editsOf = (project: ProjectSimulation, batch: Batch): ProjectFieldEdit[] => (Array.isArray(batch) ? batch : projectIntentEdits(project, batch.intent, context()));
  let compared = 0;
  for (const gesture of DOCK_GESTURES) {
    const viaDock = sectionsOf(runDockGesture(gesture));
    const base = gesture.base();
    const edits = editsOf(base, BATCHES[gesture.label]);
    const result = applyProjectEdits(base, edits, context(), { validation: 'strict' });
    assert.ok(result.ok, `${gesture.label}: el lote ${JSON.stringify(edits)} se rechazó: ${JSON.stringify(!result.ok && result.errors)}`);
    const viaPath = sectionsOf(result.project);
    for (const section of Object.keys(viaDock)) {
      assert.equal(canonicalJson(viaPath[section]), canonicalJson(viaDock[section]), `${gesture.label}: «${section}» por ruta = gesto del dock\nlote: ${JSON.stringify(edits)}`);
    }
    compared++;
  }
  // El mismo lote por el store (commitProjectEdits, fuente asistente): una escritura con el mismo resultado. Sin sesión no hay
  // precio genérico, así que aquí van los gestos que no lo usan.
  for (const label of ['distribuidora EDENORTE', 'tarifa BTD', 'perfil residencial', 'provincia', 'modo directo', 'mejor proveedor', 'catálogo: panel B', 'precio a mano panel']) {
    const gesture = DOCK_GESTURES.find((g) => g.label === label)!;
    const viaDock = canonicalJson(sectionsOf(runDockGesture(gesture)));
    const base = gesture.base();
    resetGestureStore(base);
    const committed = store.getState().commitProjectEdits(base.id, editsOf(base, BATCHES[label]), { source: 'assistant' });
    assert.ok(committed.ok, `${label}: ${JSON.stringify(!committed.ok && committed.errors)}`);
    assert.equal(canonicalJson(sectionsOf(store.getState().getActiveProject())), viaDock, `${label}: commitProjectEdits = gesto del dock`);
  }
  // Lo que el lote ya trae manda: una tarifa con su precio a mano no se reescribe con la de referencia.
  {
    const base = gestureBase();
    const result = applyProjectEdits(base, [{ path: 'rates.tariffCode', value: 'BTS1' }, { path: 'rates.energyCostPerKWh', value: 0.3 }], context());
    assert.ok(result.ok);
    assert.equal(result.project.rates.energyCostPerKWh, 0.3);
    assert.equal(result.project.rates.billingTariff, undefined, 'la fila de la tarifa anterior se suelta');
    // Elegir el equipo del catálogo y otro campo del mismo grupo a la vez es ambiguo: se pide en dos lotes.
    const mixed = applyProjectEdits(base, [{ path: 'specs.panels[0].catalogItemId', value: 'p-b' }, { path: 'specs.panels[0].count', value: 20 }], context());
    assert.equal(mixed.ok, false);
    const unknown = applyProjectEdits(base, [{ path: 'specs.panels[0].catalogItemId', value: 'no-existe' }], context());
    assert.equal(unknown.ok, false, 'un equipo que no está en el catálogo se rechaza');
    const wrongKind = applyProjectEdits(base, [{ path: 'specs.panels[0].catalogItemId', value: 'i-a' }], context());
    assert.equal(wrongKind.ok, false, 'un inversor no se elige como panel');
  }
  function gestureBase(): ProjectSimulation {
    return DOCK_GESTURES[0].base();
  }
});

await section('FieldAnchors', async () => {
  // ── 1. Cada ruta de control tiene ancla o una exención con motivo ──────────────────────────────────────────────────
  const exempt = new Map(ANCHOR_EXEMPTIONS.map((entry) => [entry.path, entry.reason]));
  const controls = PROJECT_FIELDS.filter((def) => def.origin === 'control');
  assert.ok(controls.length >= 50, 'el recorrido cubre los controles del registro');
  const missing = controls.filter((def) => !anchorForPath(concretePath(def.path)) && !exempt.has(def.path)).map((def) => def.path);
  assert.deepEqual(missing, [], `rutas de control sin ancla ni exención (añade el ancla o la exención con su motivo):\n${missing.join('\n')}`);
  for (const [pattern, reason] of exempt) {
    assert.ok(reason.trim().length > 15, `${pattern}: la exención dice por qué`);
    assert.equal(findProjectField(pattern)?.origin, 'control', `${pattern}: solo se exime una ruta de control`);
    assert.equal(anchorForPath(concretePath(pattern)), undefined, `${pattern}: una ruta con ancla no necesita exención`);
  }
  for (const def of PROJECT_FIELDS.filter((d) => d.origin === 'derived')) assert.equal(anchorForPath(concretePath(def.path)), undefined, `${def.path}: lo derivado de solo lectura no tiene ancla propia`);
  assert.equal(anchorForPath('specs.noExiste'), undefined, 'una ruta que no es del registro no tiene ancla');
  assert.equal(anchorForPath('customization.contactName'), undefined, 'el documento no es del simulador');
  // ── 2. La precisión de cada ancla ───────────────────────────────────────────────────────────────────────────────────
  const at = (p: string) => anchorForPath(p)!;
  assert.deepEqual([at('rates.targetCoveragePct').place, at('rates.targetCoveragePct').target, at('rates.targetCoveragePct').precision], [{ surface: 'dock', section: 'rates' }, 'pd-rates-coverage', 'control']);
  assert.equal(at('client.name').target, 'pd-cli-name');
  assert.equal(at('specs.saleMarginMultiplier').target, 'pd-margin');
  assert.deepEqual(at('rates.fixedChargeTierBasis').target, 'pd-rates-fixed-tier', 'el rango del cargo fijo ya tiene ancla (pendiente de F5a)');
  assert.equal(at('rates.fixedChargeTierBasis').precision, 'control');
  // Costo unitario: el índice del grupo entra en el id.
  assert.equal(at('specs.panels[0].unitPriceUSD').target, 'pd-cost-panel-0');
  assert.equal(at('specs.inverters[1].unitPriceUSD').target, 'pd-cost-inverter-1');
  assert.equal(at('specs.batteries[2].unitPriceUSD').target, 'pd-cost-battery-2');
  // F1 (Dock A): el precio de cada grupo vive en su tarjeta, en «Equipos y precios»: el resaltado señala esa sección.
  assert.deepEqual(at('specs.batteries[2].unitPriceUSD').place, { surface: 'dock', section: 'equipment' });
  assert.deepEqual(at('specs.panels[0].unitPriceUSD').place, { surface: 'dock', section: 'equipment' });
  assert.deepEqual(at('specs.autoSupplierPricing').place, { surface: 'dock', section: 'equipment' }, '«Mejor proveedor» está en «Equipos y precios»');
  assert.deepEqual(at('specs.installationUnitPriceUSD').place, { surface: 'dock', section: 'costs' }, 'la mano de obra sigue en «Margen y mano de obra»');
  assert.equal(at('specs.installationUnitPriceUSD').target, 'pd-cost-installation');
  assert.deepEqual([at('specs.hasBattery').target, at('specs.hasBattery').place], ['dock-battery-label', { surface: 'dock', section: 'equipment' }]);
  // Filas de las listas de equipos: la fila del grupo (no hay id por campo).
  assert.deepEqual([at('specs.panels[1].count').target, at('specs.panels[1].count').precision], ['dock-equipment-panel-1', 'row']);
  assert.equal(at('specs.inverters[0].powerKW').target, 'dock-equipment-inverter-0');
  assert.equal(at('specs.batteries[1].capacityKWh').target, 'dock-equipment-battery-1');
  assert.equal(at('specs.panels[3]').target, 'dock-equipment-panel-3', 'un grupo añadido o quitado entero cae en su fila');
  // La lista entera (añadir/quitar) y lo que no tiene fila: la sección.
  assert.deepEqual([at('specs.panels').target, at('specs.panels').precision, at('specs.panels').place], [undefined, 'section', { surface: 'dock', section: 'equipment' }]);
  assert.equal(at('specs.autoCalculatePanels').precision, 'section', 'el interruptor sin id cae en la sección');
  // La profundidad y la eficiencia de la batería: el control del grupo principal; otro grupo, su fila.
  assert.equal(at('specs.batteries[0].dodPct').target, 'dock-battery-dod');
  assert.equal(at('specs.batteries[1].dodPct').target, 'dock-equipment-battery-1');
  // Ítems y descuentos: la tarjeta del ítem.
  assert.deepEqual([at('financials.customItems[2].unitPriceUSD').target, at('financials.customItems[2].unitPriceUSD').precision], ['dock-financials-item-2', 'row']);
  assert.equal(at('financials.customDiscounts[0].value').target, 'dock-financials-discount-0');
  assert.deepEqual([at('financials.customItems').target, at('financials.customItems').precision], [undefined, 'section']);
  // Consumo mensual: la pestaña Energía, no el dock.
  assert.deepEqual(at('monthlyConsumption').place, { surface: 'tab', tab: 'energia' });
  assert.deepEqual(at('monthlyConsumption[3]').place, { surface: 'tab', tab: 'energia' });
  assert.equal(at('monthlyConsumption[3]').target, undefined);
  // Acciones que escriben junto con otro control: el control con el que se escriben.
  assert.equal(at('rates.isZeroExport').target, 'pd-rates-connection');
  assert.equal(at('specs.daytimeSelfConsumptionRatio').target, 'pd-rates-daytime');
  assert.equal(at('rates.energyRateSource').target, 'pd-rates-kwh');
  assert.equal(at('client.customMonthlyHSP').target, 'pd-cli-source-label');
  assert.equal(at('specs.autoSupplierPricing').precision, 'section');
  // Lo que no tiene control (factura, RNC…): la sección, y lo dice.
  assert.deepEqual([at('client.rnc').precision, at('client.rnc').place], ['section', { surface: 'dock', section: 'client' }]);
  assert.match(at('client.rnc').note ?? '', /sin control/i);
  // Una ruta concreta y su patrón dan la misma ancla de sección.
  assert.equal(sectionAnchorId('rates'), 'dock-rates');
  assert.deepEqual([...DOCK_SECTION_KEYS], [...DOCK_KEYS_OF_DOCK], 'el dominio y el dock comparten las secciones');
  // ── 3. Los ids existen de verdad en el dock ─────────────────────────────────────────────────────────────────────────
  const root = process.cwd();
  function walk(dir: string, out: string[] = []): string[] {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) walk(full, out); else if (/\.tsx$/.test(name)) out.push(full);
    }
    return out;
  }
  const sources = [...walk(path.join(root, 'src/components/simulator/sidebar')), ...walk(path.join(root, 'src/components/simulator/params'))].map((file) => readFileSync(file, 'utf8')).join('\n');
  const present = new Set<string>();
  for (const match of sources.matchAll(/\b(?:htmlFor|labelId)=["']((?:pd|dock)-[a-z0-9-]+)["']/g)) present.add(match[1]);
  // `id=` a secas NO basta (un `<input id>` suelto no genera `data-dock-anchor`): solo el precio de la tarjeta (UnitPriceField),
  // que lo expone él mismo con la plantilla `pd-cost-${kind}-${index}`.
  assert.ok(/<UnitPriceField\s+id=\{`pd-cost-\$\{kind\}-\$\{index\}`\}/.test(sources), 'EquipmentGroupList: el precio de cada grupo lleva su ancla');
  for (const kind of ['panel', 'inverter', 'battery']) present.add(`pd-cost-${kind}-0`);
  const ROW_PREFIXES = ['dock-equipment-panel-', 'dock-equipment-inverter-', 'dock-equipment-battery-', 'dock-financials-item-', 'dock-financials-discount-'];
  for (const def of PROJECT_FIELDS) {
    if (def.origin === 'derived') continue;
    const anchor = anchorForPath(concretePath(def.path));
    if (!anchor?.target) continue;
    const target = anchor.target.replace(/-\d+$/, '-0');
    if (anchor.precision === 'row') assert.ok(ROW_PREFIXES.some((prefix) => anchor.target!.startsWith(prefix)), `${def.path}: ${anchor.target} es la fila de una lista`);
    else assert.ok(present.has(target), `${def.path}: ${anchor.target} no existe en el dock`);
  }
  // Las tarjetas de fila declaran el mismo id que calcula el dominio (la plantilla del dock, con el índice).
  assert.ok(sources.includes('anchor={`dock-equipment-${kind}-${index}`}'), 'EquipmentGroupList: la tarjeta de cada grupo lleva su ancla');
  assert.ok(sources.includes('anchor={`dock-financials-item-${index}`}'), 'ItemsList: la tarjeta de cada ítem lleva su ancla');
  assert.ok(sources.includes('anchor={`dock-financials-discount-${index}`}'), 'DiscountsList: la tarjeta de cada descuento lleva su ancla');
  assert.ok(sources.includes('labelId="pd-rates-fixed-tier"'), 'el rango del cargo fijo expone su ancla');
  // ── 4. Los componentes del dock exponen el ancla con un atributo de datos estable ─────────────────────────────────
  const html = (node: React.ReactElement) => renderToStaticMarkup(node);
  assert.match(html(React.createElement(ParamRow, { label: 'Cobertura', htmlFor: 'pd-rates-coverage' })), /data-dock-anchor="pd-rates-coverage"/, 'ParamRow: el id del control');
  assert.match(html(React.createElement(ParamRow, { label: 'Modo', labelId: 'dock-equipment-mode' })), /data-dock-anchor="dock-equipment-mode"/, 'ParamRow de grupo de botones: el id de la etiqueta');
  assert.doesNotMatch(html(React.createElement(ParamRow, { label: 'Sin id' })), /data-dock-anchor/, 'una fila sin id no inventa ancla');
  assert.match(html(React.createElement(StackedField, { label: 'Nombre', htmlFor: 'pd-cli-name' })), /data-dock-anchor="pd-cli-name"/, 'StackedField');
  assert.match(html(React.createElement(UnitPriceField, { id: 'pd-cost-panel-0', ariaLabel: 'Precio por panel en dólares', value: 100, onChange: () => undefined })), /data-dock-anchor="pd-cost-panel-0"/, 'UnitPriceField');
  assert.match(html(React.createElement(ItemCard, { anchor: 'dock-equipment-panel-1' })), /data-dock-anchor="dock-equipment-panel-1"/, 'ItemCard con ancla de fila');
  assert.doesNotMatch(html(React.createElement(ItemCard, {})), /data-dock-anchor/, 'ItemCard sin ancla');
  assert.match(html(React.createElement(ParamSection, { id: 'dock-rates', title: 'Tarifas', icon: null, open: false, onToggle: () => undefined })), /<section[^>]*data-dock-anchor="dock-rates"/, 'ParamSection: la sección es su ancla');
});

await section('CoverageDistributorUi', async () => {
  const project = (province: string, distributor: string) => ({
    id: 'p', monthlyConsumption: Array(12).fill(900), client: { name: 'C', province }, specs: { panelCount: 10, panelPowerW: 500, systemLosses: 20, hasBattery: false, dopExchangeRate: 60 },
    rates: { energyCostPerKWh: 0.22, distributor, tariffCode: 'BTS2', targetCoveragePct: 90 },
  }) as unknown as ProjectSimulation;
  const dock = (p: ProjectSimulation, realCoveragePct?: number) => renderToStaticMarkup(React.createElement(RatesFields, { project: p, projectionEnabled: false, updateRates: noop, updateSpecs: noop, realCoveragePct } as never));
  // ── Dock: objetivo con la real al lado ───────────────────────────────────────────────────────────────────────────────────────
  const ok = dock(project('Santiago', 'EDENORTE'), 92.44);
  assert.match(ok, /Cobertura objetivo/);
  assert.match(ok, /data-real-coverage[^>]*>[^<]*<span[^>]*>Real: 92\.4 %/);
  assert.doesNotMatch(dock(project('Santiago', 'EDENORTE')), /data-real-coverage/, 'incompleta: sin cifra');
  // ── Dock: la distribuidora no sirve en la provincia → una línea y un botón; nunca se cambia sola ─────────────────────────────
  assert.doesNotMatch(ok, /data-distributor-mismatch/);
  const bad = dock(project('Santiago', 'EDEESTE'));
  assert.match(bad, /data-distributor-mismatch/);
  assert.match(bad, /EDEESTE no sirve en esta provincia/);
  assert.match(bad, />Cambiar a EDENORTE</);
  assert.doesNotMatch(dock(project('Escrita a mano', 'EDEESTE')), /data-distributor-mismatch/);
  let changed = '';
  const notice = DistributorMismatchNotice({ province: 'Santiago', distributor: 'EDEESTE', onChange: (d) => { changed = d; } })!;
  const button = React.Children.toArray((notice.props as { children: React.ReactNode }).children).find((c) => React.isValidElement(c) && c.type === 'button') as React.ReactElement<{ onClick: () => void }>;
  button.props.onClick();
  assert.equal(changed, 'EDENORTE');
  assert.equal(typeof planDistributorChange, 'function', 'el botón usa el mismo plan que el selector (tarifa y precio a la vez)');
  // ── «Nueva simulación»: misma resolución que la fábrica ──────────────────────────────────────────────────────────────────────
  const settings = DEFAULT_SIMULATION_SETTINGS;
  assert.deepEqual(newProposalUtility(settings, 'Santiago').distributor, 'EDENORTE');
  const altagracia = 'La Altagracia (Punta Cana / Higüey)';
  assert.deepEqual([newProposalUtility(settings, altagracia).distributor, newProposalUtility({ ...settings, defaultDistributor: 'CEPM', defaultTariffCode: 'RBT-1' }, altagracia).distributor], ['EDEESTE', 'CEPM']);
  assert.match(newProposalUtility(settings, altagracia).assumption!, /CEPM/);
  assert.equal(newProposalUtility(settings, 'Santiago').assumption, null);
  assert.deepEqual([newProposalUtility(settings).distributor, newProposalUtility(settings).tariffCode], [settings.defaultDistributor, settings.defaultTariffCode]);
  assert.equal(newProposalUtility({ ...settings, defaultDistributor: 'CEPM', defaultTariffCode: 'RBT-1' }, 'Santiago').tariffCode, 'BTS2', 'la tarifa sigue a la distribuidora');
  const source = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
  const modal = source('components/common/NewProjectModal.tsx');
  assert.match(modal, /newProposalUtility/);
  assert.doesNotMatch(modal, /includes\('/, 'sin una segunda tabla de provincias en el modal');
  // ── Lo que calcula el motor se llama «Cobertura real» en todas las pantallas (los textos del documento no cambian) ───────────
  for (const [path, label] of [
    ['components/simulator/tabs/EnergyAnalysisTab.tsx', /Cobertura real/], ['components/hub/components/ProposalEnergyOverview.tsx', /<dt>Cobertura real<\/dt>/],
    ['components/quotations/editor/ProposalViewer.tsx', /'Cobertura real'/], ['features/assistantFeedback/changeCardModel.ts', /energyCoveragePct', label: 'Cobertura real'/],
  ] as const) {
    assert.match(source(path), label, path);
    assert.doesNotMatch(source(path), /Cobertura (energética|Solar|de energía)|<dt>Cobertura<\/dt>/, path);
  }
  assert.match(source('../shared/documentTexts/pageTexts.ts'), /"Cobertura Solar"/, 'el documento conserva su texto');
});

await section('AssumptionsFactory', async () => {
  /** ADR 0003: tabla de rangos, precedencia (los ajustes del usuario solo siembran proyectos nuevos) y «nuevo ≡ importado vacío». */
  const original = store.getState();
  try {
    // 1. La tabla: ausente, no finito, negativo o fuera de rango ⇒ default, para todos los campos.
    for (const [key, rule] of Object.entries(ASSUMPTION_RULES) as [AssumptionKey, (typeof ASSUMPTION_RULES)[AssumptionKey]][]) {
      for (const bad of [undefined, null, NaN, Infinity, -Infinity, -1, rule.max + 1]) {
        assert.equal(resolveAssumption(key, bad), rule.default, `${key}: ${String(bad)} cae al default`);
      }
      // El 0 solo es dato donde la tabla lo permite (decisión (b)).
      assert.equal(resolveAssumption(key, 0), rule.zeroIsMissing ? rule.default : 0, `${key}: tratamiento del 0`);
      assert.equal(isValidAssumption(key, rule.max), true, `${key}: el máximo es válido`);
      assert.equal(resolveAssumption(key, undefined, rule.max), rule.max, `${key}: el primer candidato válido gana`);
    }
    // Conteos de años y días: un entero. Una fracción no es válida y cae al default.
    const counts: AssumptionKey[] = ['projectLifespanYears', 'batteryReplacementYear', 'quoteValidityDays'];
    for (const key of counts) {
      assert.equal(ASSUMPTION_RULES[key].integer, true, `${key}: es un conteo entero`);
      assert.equal(resolveAssumption(key, 7.5), ASSUMPTION_RULES[key].default, `${key}: 7.5 cae al default`);
      assert.equal(resolveAssumption(key, 7.5, 8), 8, `${key}: el siguiente candidato entero gana`);
      assert.equal(resolveAssumption(key, 7), 7);
    }
    assert.equal(resolveAssumption('discountRatePct', 7.5), 7.5, 'los porcentajes admiten decimales');
    assert.equal(resolveAssumptions({ financials: { projectLifespanYears: 25.5 }, specs: { batteryLifespanYears: 7.5 }, client: { quoteValidityDays: 7.5 } }).projectLifespanYears, DEFAULT_PROJECT_LIFESPAN_YEARS);
    const zerosKept: AssumptionKey[] = ['annualEnergyInflationPct', 'discountRatePct', 'systemLossesPct', 'annualDegradationPct', 'installationUsdPerKwp'];
    const zerosMissing: AssumptionKey[] = ['dopExchangeRate', 'projectLifespanYears', 'quoteValidityDays', 'targetCoveragePct', 'pricePerWattUSD', 'saleMarginMultiplier'];
    for (const key of zerosKept) assert.equal(ASSUMPTION_RULES[key].zeroIsMissing, false, `${key}: 0 explícito se respeta`);
    for (const key of zerosMissing) assert.equal(ASSUMPTION_RULES[key].zeroIsMissing, true, `${key}: 0 cuenta como falta`);
    // 2. Un proyecto vacío resuelve a las constantes; los ajustes del usuario no entran (decisión (c)).
    store.setState({ defaultSimulationSettings: { ...DEFAULT_SIMULATION_SETTINGS, annualEnergyTariffEscalationPct: 9, discountRatePct: 30, lifespanYears: 10, defaultQuoteValidityDays: 30, defaultTargetCoveragePct: 70, defaultSystemLosses: 10 } });
    const empty = resolveAssumptions({});
    assert.deepEqual(empty, {
      dopExchangeRate: 60, systemLossesPct: 25, annualEnergyInflationPct: DEFAULT_ENERGY_INFLATION_PCT, discountRatePct: DEFAULT_DISCOUNT_RATE_PCT,
      projectLifespanYears: DEFAULT_PROJECT_LIFESPAN_YEARS, targetCoveragePct: 95, gridExportFeePct: 25, quoteValidityDays: DEFAULT_QUOTE_VALIDITY_DAYS,
      annualDegradationPct: DEFAULT_ANNUAL_DEGRADATION_PCT, batteryReplacementYear: 10, pricePerWattUSD: 1.13, saleMarginMultiplier: 1.25, installationUsdPerKwp: 170, co2FactorKgPerKWh: 0.481,
      // Sin dato: régimen anterior; el cargo de fábrica de una distribuidora desconocida es el mayor de las EDE (no se aplica).
      netMeteringRegime: 'legacy_retention', gridUseChargeDOPPerKWh: 4.02, appliedGridUseChargeDOPPerKWh: 0,
      // Fase 3: sin régimen SIE-007 ni precio de referencia, valoración escalar; liquidación anual con el precio de fábrica (no confirmado).
      energyValuationMethod: 'flat_rate', annualCreditSettlementDOPPerKWh: 0, fixedChargeTierBasis: 'withdrawn', legacyAnnualSettlementDOPPerKWh: null,
    });
    assert.equal(resolveAssumptions({ specs: { isDetailed: true } }).systemLossesPct, DEFAULT_DETAILED_SYSTEM_LOSSES_PCT, 'modo detallado sin pérdidas: 14');
    assert.equal(resolveAssumptions({ specs: { isDetailed: true, systemLosses: 0 } }).systemLossesPct, 0, 'pérdidas 0 explícitas se respetan');
    assert.equal(resolveAssumptions({ specs: {}, rates: { usdExchangeRate: 58 } }).dopExchangeRate, 58, 'cambio: specs, luego rates, luego default');
    assert.equal(resolveAssumptions({ specs: { dopExchangeRate: 61 }, rates: { usdExchangeRate: 58 } }).dopExchangeRate, 61);
    assert.equal(resolveAssumptions({ specs: { pricePerWattUSD: 0 }, financials: { pricePerWattUSD: 1.5 } }).pricePerWattUSD, 1.5, '$/W: specs, luego finanzas, luego default');
    assert.equal(resolveAssumptions({ rates: { annualEnergyInflationPct: 0 } }).annualEnergyInflationPct, 0, 'inflación 0 explícita se respeta');
    // Degradación: modo simple pondera los grupos; modo detallado usa la configurada.
    const groups = [{ powerW: 500, count: 10, annualDegradation: 0.2 }, { powerW: 500, count: 10, annualDegradation: 0.6 }];
    assert.ok(Math.abs(resolveAssumptions({ specs: { isDetailed: false, annualDegradation: 0.5, panels: groups } }).annualDegradationPct - 0.4) < 1e-9);
    assert.equal(resolveAssumptions({ specs: { isDetailed: true, annualDegradation: 0.5, panels: groups } }).annualDegradationPct, 0.5);
    // 3. Fábrica: proyecto nuevo con los ajustes de fábrica ≡ proyecto importado vacío, campo por campo.
    store.setState({ projects: [], activeProjectId: '', defaultSimulationSettings: { ...DEFAULT_SIMULATION_SETTINGS } });
    store.getState().createNewProject({ name: 'Nuevo de fábrica' });
    const created = store.getState().projects[0];
    const imported = importMinimal({ client: { name: 'Importado vacío' }, specs: {}, rates: {} });
    // Excepción deliberada (fases 2 y 3 tarifarias): el régimen de medición neta y, con él, la valoración por bloques. Lo
    // nuevo nace en SIE-007-2026 con el precio de referencia; lo importado sin el campo es del régimen anterior (escalar).
    // Todo lo demás coincide campo por campo.
    // Segunda excepción (F2b, ADR 0009): el factor de venta de una propuesta nueva es el «Margen bruto objetivo» de Ajustes (40 %
    // de fábrica, factor 1,40) por todos los caminos; lo importado sin el campo sigue con la constante compartida (1,25).
    const withoutRegime = ({ netMeteringRegime, gridUseChargeDOPPerKWh, appliedGridUseChargeDOPPerKWh, energyValuationMethod, saleMarginMultiplier, ...rest }: ReturnType<typeof resolveAssumptions>) => rest;
    assert.equal(resolveAssumptions(created).saleMarginMultiplier, 1.4, 'nuevo: el margen objetivo de Ajustes');
    assert.equal(resolveAssumptions(imported).saleMarginMultiplier, 1.25, 'importado sin el campo: la constante compartida');
    assert.equal(resolveAssumptions(created).netMeteringRegime, 'sie007_2026', 'nuevo: régimen SIE-007-2026');
    assert.equal(resolveAssumptions(created).energyValuationMethod, 'block_billing', 'nuevo: factura por bloques');
    assert.equal(resolveAssumptions(imported).energyValuationMethod, 'flat_rate', 'importado sin el campo: precio escalar');
    assert.equal(resolveAssumptions(imported).netMeteringRegime, 'legacy_retention', 'importado sin el campo: régimen anterior');
    assert.deepEqual(withoutRegime(resolveAssumptions(imported)), withoutRegime(resolveAssumptions(created)), 'nuevo ≡ importado vacío (salvo el régimen)');
    assert.deepEqual(withoutRegime(resolveAssumptions(created)), withoutRegime({ ...empty, annualEnergyInflationPct: 3.5 }), 'y ambos son las constantes compartidas');
    // También sin objetos anidados vacíos: el archivo más pequeño que acepta la importación.
    assert.deepEqual(withoutRegime(resolveAssumptions(importMinimal({ client: { name: 'Mínimo' }, specs: { isDetailed: false }, rates: { distributor: 'EDESUR' }, financials: {} }))), withoutRegime(resolveAssumptions(created)));
    // 4. Un archivo guardado conserva lo suyo: 0 explícitos se respetan, el resto de lo que falta toma la constante (no los ajustes).
    store.setState({ projects: [], defaultSimulationSettings: { ...DEFAULT_SIMULATION_SETTINGS, discountRatePct: 30, annualEnergyTariffEscalationPct: 9 } });
    const kept = importMinimal({ client: { name: 'Con ceros' }, specs: { isDetailed: true, systemLosses: 0 }, rates: { annualEnergyInflationPct: 0 }, financials: { discountRatePct: 0 } });
    const keptAssumptions = resolveAssumptions(kept);
    assert.equal(keptAssumptions.annualEnergyInflationPct, 0);
    assert.equal(keptAssumptions.discountRatePct, 0);
    assert.equal(keptAssumptions.systemLossesPct, 0);
    assert.equal(keptAssumptions.projectLifespanYears, DEFAULT_PROJECT_LIFESPAN_YEARS);
    const legacy = importMinimal({ client: { name: 'Sin datos' }, specs: { isDetailed: true }, rates: {}, financials: {} });
    assert.equal(resolveAssumptions(legacy).discountRatePct, DEFAULT_DISCOUNT_RATE_PCT, 'los ajustes del usuario (30 %) no entran en una propuesta importada');
    assert.equal(resolveAssumptions(legacy).systemLossesPct, DEFAULT_DETAILED_SYSTEM_LOSSES_PCT);
    // 5. Los ajustes del usuario siembran los proyectos NUEVOS.
    store.setState({ projects: [], defaultSimulationSettings: { ...DEFAULT_SIMULATION_SETTINGS, discountRatePct: 30, annualEnergyTariffEscalationPct: 9, defaultQuoteValidityDays: 15, defaultSystemLosses: 18, defaultTargetCoveragePct: 80, defaultApplySieRetention: false } });
    store.getState().createNewProject({ name: 'Con ajustes' });
    const seeded = resolveAssumptions(store.getState().projects[0]);
    assert.deepEqual([seeded.discountRatePct, seeded.annualEnergyInflationPct, seeded.quoteValidityDays, seeded.systemLossesPct, seeded.targetCoveragePct, seeded.gridExportFeePct], [30, 9, 15, 18, 80, 0]);
    assert.equal(resolveBatteryDodPct(undefined), 90, 'DOD de batería: sin cambios (fuera de este ADR)');
  } finally {
    store.setState(original, true);
  }
  function importMinimal(file: object): ProjectSimulation {
    store.setState({ projects: [] });
    const result = store.getState().importProjectsFromJSON(file);
    assert.equal(result.success, true);
    return store.getState().projects[0];
  }
});

await section('DraftScalarCatalogIdentity', async () => {
  /**
   * Release 2.7.1: un borrador de IA con selección escalar que reemplaza el modelo de un grupo vinculado al catálogo
   * no puede dejar la identidad del equipo anterior (`catalogItemId`, id del grupo): `resolveGroupCatalogItem` la
   * prioriza sobre el nombre y la propuesta seguiría anexando la ficha técnica del equipo viejo.
   * Regla (la del dock, `equipmentGroupModel`): nombre exacto y único del catálogo ⇒ se vincula a ese equipo; si no,
   * el grupo queda `manualModel` sin `catalogItemId`.
   */
  const tariff = DEFAULT_RD_TARIFF_MATRIX as never;
  const item = (id: string, displayName: string, type: SolarEquipmentItem['type'], asset: string): SolarEquipmentItem =>
    ({ id, displayName, type, brand: 'QA', modelSeries: 'QA', datasheetAssetId: asset, datasheetName: `${asset}.pdf`, createdAt: '2026-10-14', updatedAt: '2026-10-14' });
  const catalog = [
    item('panel-a', 'Panel A 600W', 'panel', 'ds-panel-a'), item('panel-b', 'Panel B 620W', 'panel', 'ds-panel-b'), item('inv-a', 'Inversor A', 'inverter', 'ds-inv-a'),
    item('inv-b', 'Inversor B', 'inverter', 'ds-inv-b'), item('dup-1', 'Panel Doble', 'panel', 'ds-dup-1'), item('dup-2', 'Panel Doble', 'panel', 'ds-dup-2'),
  ];
  const draft = { monthlyConsumptionKWh: Array(12).fill(1000), averageMonthlyKWh: 1000, province: 'Santiago', distributor: 'EDENORTE', tariffCode: 'BTS1', recommendedPanelCount: 12, selectedPanelWatts: 600 };
  const linkedProject = (groupId = 'g1'): ProjectSimulation => {
    const project = structuredClone(BENCHMARK_PROJECT);
    project.id = 'linked';
    project.specs = { ...project.specs, isDetailed: false,
      panels: [{ id: groupId, catalogItemId: 'panel-a', brandModel: 'Panel A 600W', powerW: 600, count: 12, unitPriceUSD: 100 }],
      inverters: [{ id: 'gi', catalogItemId: 'inv-a', brandModel: 'Inversor A', powerKW: 8, count: 1, unitPriceUSD: 2000 }] };
    return project;
  };
  const keys = (project: ProjectSimulation) => proposalDatasheets(project, catalog).map((sheet) => sheet.key).sort();
  const apply = (project: ProjectSimulation, extra: object, options: object = { catalog }) =>
    prepareProposalDraftProject(project, { ...draft, ...extra } as never, tariff, { isNew: false, ...options });
  // 0. Punto de partida: las fichas son las del equipo vinculado.
  assert.deepEqual(keys(linkedProject()), ['ds-inv-a', 'ds-panel-a']);
  // 1. Modelo del catálogo (nombre exacto y único): el grupo se vincula al equipo nuevo y la ficha es la suya.
  {
    const next = apply(linkedProject(), { selectedPanelModel: 'Panel B 620W', selectedInverterModel: 'Inversor B' });
    assert.equal(next.specs.panels![0].catalogItemId, 'panel-b');
    assert.notEqual(next.specs.panels![0].manualModel, true);
    assert.equal(resolveGroupCatalogItem(next.specs.panels![0], 'panel', catalog)?.id, 'panel-b');
    assert.equal(next.specs.inverters![0].catalogItemId, 'inv-b');
    assert.deepEqual(keys(next), ['ds-inv-b', 'ds-panel-b'], 'la ficha del equipo anterior ya no se anexa');
    assert.equal(next.specs.panels![0].count, 12, 'la cantidad del grupo se conserva');
  }
  // 2. Modelo que no está en el catálogo: el grupo queda manual y sin la ficha del equipo anterior.
  {
    const next = apply(linkedProject(), { selectedPanelModel: 'Panel C Desconocido', selectedInverterModel: 'Inversor C' });
    assert.equal(next.specs.panels![0].manualModel, true);
    assert.equal(next.specs.panels![0].catalogItemId, undefined);
    assert.equal(next.specs.panels![0].brandModel, 'Panel C Desconocido');
    assert.equal(resolveGroupCatalogItem(next.specs.panels![0], 'panel', catalog), null);
    assert.equal(next.specs.inverters![0].manualModel, true);
    assert.deepEqual(keys(next), [], 'sin vínculo no se anexa ninguna ficha');
  }
  // 3. El id del grupo es el del equipo del catálogo (propuestas de IA): tampoco sobrevive al reemplazo.
  {
    const withCatalogId = linkedProject('panel-a');
    const unknown = apply(withCatalogId, { selectedPanelModel: 'Panel C Desconocido' });
    assert.equal(resolveGroupCatalogItem(unknown.specs.panels![0], 'panel', catalog), null);
    assert.deepEqual(keys(unknown), ['ds-inv-a'], 'solo queda la ficha del inversor sin cambios');
    const named = apply(withCatalogId, { selectedPanelModel: 'Panel B 620W' });
    assert.equal(resolveGroupCatalogItem(named.specs.panels![0], 'panel', catalog)?.id, 'panel-b');
  }
  // 4. Nombre ambiguo en el catálogo: nunca se adivina; queda manual.
  {
    const next = apply(linkedProject(), { selectedPanelModel: 'Panel Doble' });
    assert.equal(next.specs.panels![0].manualModel, true);
    assert.equal(resolveGroupCatalogItem(next.specs.panels![0], 'panel', catalog), null);
  }
  // 5. Sin catálogo disponible: el reemplazo también desvincula (no hay forma de saber a qué equipo apunta el nombre).
  {
    const next = apply(linkedProject(), { selectedPanelModel: 'Panel B 620W' }, {});
    assert.equal(next.specs.panels![0].catalogItemId, undefined);
    assert.equal(next.specs.panels![0].manualModel, true);
  }
  // 5b. Vínculo solo por id del grupo y catálogo sin cargar: al cargar, el id viejo no puede resolver el modelo ya cambiado.
  {
    const next = apply({ ...linkedProject('panel-a'), specs: { ...linkedProject('panel-a').specs, panels: [{ id: 'panel-a', brandModel: 'Panel A 600W', powerW: 600, count: 12, unitPriceUSD: 100 }] } },
      { selectedPanelModel: 'Panel C Desconocido' }, {});
    assert.equal(next.specs.panels![0].manualModel, true);
    assert.equal(resolveGroupCatalogItem(next.specs.panels![0], 'panel', catalog), null, 'con el catálogo ya cargado no se adjunta la ficha anterior');
    assert.deepEqual(keys(next), ['ds-inv-a']);
  }
  // 6. Mismo modelo (o solo cambian mayúsculas): el vínculo se conserva.
  {
    const same = apply(linkedProject(), { selectedPanelModel: 'Panel A 600W' });
    assert.equal(same.specs.panels![0].catalogItemId, 'panel-a');
    assert.notEqual(same.specs.panels![0].manualModel, true);
    assert.deepEqual(keys(same), ['ds-inv-a', 'ds-panel-a']);
    const cased = apply(linkedProject(), { selectedPanelModel: 'panel a 600w' });
    assert.equal(cased.specs.panels![0].catalogItemId, 'panel-a');
  }
  // 7. Aplicación real (agente/asistente): el catálogo del almacén decide el vínculo.
  {
    const original = store.getState();
    try {
      store.setState({ projects: [linkedProject()], activeProjectId: 'linked', equipmentCatalog: catalog,
        syncSettings: { ...store.getState().syncSettings, currentUser: null, authToken: null, autoSyncEnabled: false } });
      const built = buildProjectFromDraft(store.getState(), { ...draft, selectedPanelModel: 'Panel B 620W' } as never, false);
      assert.ok('project' in built, 'error' in built ? built.error : '');
      assert.equal(built.project.specs.panels![0].catalogItemId, 'panel-b');
      assert.deepEqual(keys(built.project), ['ds-inv-a', 'ds-panel-b']);
      const manual = buildProjectFromDraft(store.getState(), { ...draft, selectedPanelModel: 'Panel C Desconocido' } as never, false);
      assert.ok('project' in manual);
      assert.deepEqual(keys(manual.project), ['ds-inv-a'], 'la ficha del panel anterior no sobrevive');
    } finally {
      store.setState(original, true);
    }
  }
  // 8. Dock: renombrar a mano un grupo cuyo id es el de un equipo del catálogo, con el catálogo aún vacío, también lo desvincula.
  {
    const project = linkedProject('panel-a');
    const group: PanelItemSpec = { id: 'panel-a', brandModel: 'Panel A 600W', powerW: 600, count: 12, unitPriceUSD: 100 };
    const specs: SystemSpecs = { ...project.specs, panels: [group] };
    const patches: Partial<SystemSpecs>[] = [];
    createGroupActions('panel', specs, [], (patch) => patches.push(patch)).setBrand(0, 'Panel C Desconocido');
    const renamed = patches[0].panels![0];
    assert.equal(renamed.manualModel, true, 'sin catálogo cargado el id del grupo se trata como posible identidad de catálogo');
    assert.equal(resolveGroupCatalogItem(renamed, 'panel', catalog), null, 'tras la sincronización el id viejo no resuelve el modelo anterior');
    // Con el catálogo cargado, un id que no es de catálogo sigue siendo un id cualquiera (no se marca manual por renombrar).
    const plain: SystemSpecs = { ...specs, panels: [{ ...group, id: 'primary-panel', brandModel: 'Modelo propio' }] };
    patches.length = 0;
    createGroupActions('panel', plain, catalog, (patch) => patches.push(patch)).setBrand(0, 'Otro nombre');
    assert.notEqual(patches[0].panels![0].manualModel, true);
    // Un llamador que no sabe si el catálogo cargó recibe el trato conservador (no cargado).
    assert.equal(detachedCatalogIdentity('panel', { id: 'panel-a', brandModel: 'Panel A 600W' }, 'Panel C Desconocido', []).manualModel, true);
  }
});

await section('GridConnection', async () => {
  /**
   * Tipo de conexión con la red: conectado con exportación, inyección cero o aislado («modo isla»).
   * Compatibilidad: las propuestas, importaciones, historial y enlaces anteriores solo traen `isZeroExport`.
   */
  // ── Resolución y compatibilidad ─────────────────────────────────────────────────────────────
  assert.deepEqual(GRID_CONNECTION_MODES, ['grid_export', 'zero_export', 'off_grid']);
  assert.equal(resolveGridConnection(undefined), 'grid_export');
  assert.equal(resolveGridConnection({}), 'grid_export', 'sin datos: conectado a red, como hasta ahora');
  assert.equal(resolveGridConnection({ isZeroExport: false }), 'grid_export');
  assert.equal(resolveGridConnection({ isZeroExport: true }), 'zero_export', 'propuesta 2.7.x con inyección cero');
  assert.equal(resolveGridConnection({ gridConnection: 'off_grid', isZeroExport: true }), 'off_grid');
  assert.equal(resolveGridConnection({ gridConnection: 'zero_export', isZeroExport: true }), 'zero_export');
  assert.equal(resolveGridConnection({ gridConnection: 'grid_export', isZeroExport: false }), 'grid_export');
  // Una versión anterior que solo cambia `isZeroExport` deja `gridConnection` desfasado: manda `isZeroExport`.
  assert.equal(resolveGridConnection({ gridConnection: 'off_grid', isZeroExport: false }), 'grid_export');
  assert.equal(resolveGridConnection({ gridConnection: 'grid_export', isZeroExport: true }), 'zero_export');
  assert.equal(resolveGridConnection({ gridConnection: 'isla', isZeroExport: true }), 'zero_export', 'valor desconocido');
  assert.equal(resolveGridConnection({ gridConnection: 'off_grid' }), 'grid_export', 'aislado sin isZeroExport es incoherente');
  assert.deepEqual(gridConnectionFields('off_grid'), { gridConnection: 'off_grid', isZeroExport: true });
  assert.deepEqual(gridConnectionFields('grid_export'), { gridConnection: 'grid_export', isZeroExport: false });
  assert.deepEqual(normalizeGridConnectionPatch({}, { gridConnection: 'off_grid' }), { gridConnection: 'off_grid', isZeroExport: true });
  assert.deepEqual(normalizeGridConnectionPatch({ gridConnection: 'off_grid', isZeroExport: true }, { isZeroExport: true }), { gridConnection: 'off_grid', isZeroExport: true }, 'aislado se conserva');
  assert.deepEqual(normalizeGridConnectionPatch({ gridConnection: 'off_grid', isZeroExport: true }, { isZeroExport: false }), { gridConnection: 'grid_export', isZeroExport: false });
  assert.deepEqual(normalizeGridConnectionPatch({}, { isZeroExport: true }), { gridConnection: 'zero_export', isZeroExport: true });
  assert.deepEqual(normalizeGridConnectionPatch({}, { energyCostPerKWh: 0.2 } as Partial<UtilityRates>), { energyCostPerKWh: 0.2 }, 'un parche ajeno no escribe el tipo');
  assert.deepEqual(normalizeGridConnectionPatch({}, { gridConnection: 'otro' as never, isZeroExport: true }), { gridConnection: 'zero_export', isZeroExport: true });
  // ── Motor solar ─────────────────────────────────────────────────────────────────────────────
  const p = BENCHMARK_PROJECT;
  const energy = (connection: Parameters<typeof calculateMonthlySolarProduction>[7], mode: 'legacy' | 'self_consumption' = 'legacy', specs = p.specs, consumption = p.monthlyConsumption) =>
    calculateMonthlySolarProduction(p.client.province, specs, consumption, p.rates.energyCostPerKWh, p.rates.gridExportFeePct, p.client.customMonthlyHSP, p.rates.tariffCode, connection, mode);
  for (const mode of ['legacy', 'self_consumption'] as const) {
    // Caracterización: el booleano heredado y el modo equivalente dan exactamente lo mismo, sin campos nuevos.
    assert.deepEqual(energy('grid_export', mode), energy(false, mode), `${mode}: conectado = isZeroExport false`);
    assert.deepEqual(energy('zero_export', mode), energy(true, mode), `${mode}: inyección cero = isZeroExport true`);
    assert.deepEqual(energy(undefined, mode), energy(false, mode));
    for (const m of energy(true, mode)) assert.equal('unservedKWh' in m, false, 'los modos con red no informan energía no servida');
    const island = energy('off_grid', mode);
    const zero = energy('zero_export', mode);
    for (const [i, m] of island.entries()) {
      assert.equal(m.gridExportedKWh, 0, `${mode}: un sistema aislado nunca exporta`);
      assert.equal(m.netExportCreditKWh, 0);
      assert.equal(m.retainedExportKWh, 0, `${mode}: sin retención de exportación`);
      assert.ok(m.solarSelfConsumedKWh <= zero[i].solarSelfConsumedKWh + 1e-9, `${mode}: aislado nunca sirve más que inyección cero`);
      assert.equal(m.unservedKWh, Math.max(0, Math.round((m.consumptionKWh - m.solarSelfConsumedKWh) * 10) / 10), `${mode}: déficit = energía no servida`);
      assert.ok(m.solarSelfConsumedKWh + (m.unservedKWh ?? 0) >= m.consumptionKWh - 0.11, 'servida + no servida = consumo');
      assert.equal(m.savingsUSD, Math.round(m.solarSelfConsumedKWh * p.rates.energyCostPerKWh * 100) / 100, 'solo la energía servida se valora');
    }
  }
  // Una cadena desconocida no es «inyección cero»: cae como en resolveGridConnection (sin dato = conectado a red).
  assert.deepEqual(energy('isla' as never), energy('grid_export'));
  assert.deepEqual(energy('isla' as never, 'self_consumption'), energy(false, 'self_consumption'));
  // En el modelo físico, aislado y con inyección cero sirven lo mismo; la diferencia es que el déficit no se importa.
  assert.deepEqual(energy('off_grid', 'self_consumption').map((m) => m.solarSelfConsumedKWh), energy('zero_export', 'self_consumption').map((m) => m.solarSelfConsumedKWh));
  // Clásico sin batería: el factor 0.75 supone red; aislado sin batería no puede cubrir la noche (se toma el menor).
  {
    const noBattery = { ...p.specs, hasBattery: false, batteries: [] };
    const big = p.monthlyConsumption.map(() => 400); // consumo pequeño frente a la producción
    const legacyZero = energy('zero_export', 'legacy', noBattery, big);
    const legacyIsland = energy('off_grid', 'legacy', noBattery, big);
    const physicalIsland = energy('off_grid', 'self_consumption', noBattery, big);
    assert.ok(legacyZero.every((m) => m.solarSelfConsumedKWh === m.consumptionKWh), 'inyección cero clásico: todo cubierto (la red absorbe la noche)');
    assert.deepEqual(legacyIsland.map((m) => m.solarSelfConsumedKWh), physicalIsland.map((m) => m.solarSelfConsumedKWh), 'aislado clásico sin batería: solo la carga diurna');
    assert.ok(legacyIsland.every((m) => (m.unservedKWh ?? 0) > 0), 'la carga nocturna sin batería queda sin servir');
  }
  // ── Resumen financiero ─────────────────────────────────────────────────────────────────────
  const withRates = (rates: Partial<UtilityRates>): ProjectSimulation => ({ ...p, rates: { ...p.rates, ...rates } });
  const legacyZeroSummary = calculateProjectFinancialSummary(withRates({ isZeroExport: true }));
  assert.deepEqual(calculateProjectFinancialSummary(withRates({ isZeroExport: true, gridConnection: 'zero_export' })), legacyZeroSummary, 'inyección cero explícita = heredada');
  assert.equal('annualUnservedKWh' in legacyZeroSummary, false);
  assert.equal('annualUnservedKWh' in calculateProjectFinancialSummary(p), false, 'el caso de referencia no cambia');
  const islandSummary = calculateProjectFinancialSummary(withRates(gridConnectionFields('off_grid')));
  assert.equal(islandSummary.annualUnservedKWh, Math.round(islandSummary.monthlyBreakdown.reduce((s, m) => s + (m.unservedKWh ?? 0), 0) * 10) / 10);
  assert.ok(islandSummary.year1SavingsUSD <= legacyZeroSummary.year1SavingsUSD + 1e-6, 'el ahorro aislado nunca supera al de inyección cero');
  // Una versión anterior que dejó `gridConnection` desfasado se lee como su `isZeroExport`.
  assert.deepEqual(calculateProjectFinancialSummary(withRates({ gridConnection: 'off_grid', isZeroExport: false })), calculateProjectFinancialSummary(withRates({ isZeroExport: false })));
  // ── Edición de proyecto (ADR 0004) ─────────────────────────────────────────────────────────
  const ctx = { equipmentCatalog: [] };
  const base = withRates({ isZeroExport: false, gridConnection: undefined });
  const isl = applyProjectEdit(base, { kind: 'rates', patch: { gridConnection: 'off_grid' } }, ctx);
  assert.equal(isl.rates.gridConnection, 'off_grid');
  assert.equal(isl.rates.isZeroExport, true, 'aislado se guarda también como «no exporta» para versiones anteriores');
  assert.equal(applyProjectEdit(isl, { kind: 'rates', patch: { isZeroExport: true } }, ctx).rates.gridConnection, 'off_grid');
  const back = applyProjectEdit(isl, { kind: 'rates', patch: { isZeroExport: false } }, ctx);
  assert.deepEqual([back.rates.gridConnection, back.rates.isZeroExport], ['grid_export', false]);
  const unrelated = applyProjectEdit(base, { kind: 'rates', patch: { energyCostPerKWh: 0.3 } }, ctx);
  assert.equal('gridConnection' in unrelated.rates && unrelated.rates.gridConnection !== undefined, false, 'una edición ajena no escribe el tipo de conexión');
  // Datos contradictorios (una versión anterior cambió solo `isZeroExport`): la siguiente edición de tarifas los deja
  // coherentes con lo que ya se leía (manda `isZeroExport`), sin cambiar el resultado. Mirar no escribe (ADR 0004).
  for (const [stale, expected] of [
    [{ gridConnection: 'off_grid', isZeroExport: false }, 'grid_export'], [{ gridConnection: 'grid_export', isZeroExport: true }, 'zero_export'],
    [{ gridConnection: 'isla', isZeroExport: true }, 'zero_export'],
  ] as const) {
    const before = withRates(stale as Partial<UtilityRates>);
    const edited = applyProjectEdit(before, { kind: 'rates', patch: { energyCostPerKWh: before.rates.energyCostPerKWh } }, ctx);
    assert.deepEqual([edited.rates.gridConnection, edited.rates.isZeroExport], [expected, expected !== 'grid_export'], JSON.stringify(stale));
    assert.equal(resolveGridConnection(edited.rates), resolveGridConnection(before.rates), 'misma lectura antes y después');
    assert.deepEqual(calculateProjectFinancialSummary(edited), calculateProjectFinancialSummary(before), 'mismo resultado');
  }
  // ── Documento: un sistema aislado no promete medición neta ni inyección ─────────────────────
  const docCtx = createDocumentTextContext({ gridConnection: 'off_grid', isZeroExport: true, hasBattery: true });
  const note = regulatoryNoteDefault(docCtx);
  assert.ok(/aislad|modo isla/i.test(note), note);
  assert.ok(!/medición neta|inyecci|factura eléctrica|derecho de uso de la red|excedente se acreditar/i.test(note), note);
  assert.ok(/respaldo/i.test(note), 'menciona el respaldo para el déficit');
  assert.ok(/Medición Neta/.test(regulatoryNoteDefault(createDocumentTextContext({}))), 'conectado a red sin cambios');
  assert.ok(/Inyección Cero/.test(regulatoryNoteDefault(createDocumentTextContext({ isZeroExport: true }))), 'inyección cero sin cambios');
  // Un contexto antiguo (solo isZeroExport) nunca se lee como aislado.
  assert.ok(!/aislad/i.test(regulatoryNoteDefault(createDocumentTextContext({ isZeroExport: true }))));
  for (const key of ['quotation.servicesIncluded', 'executiveSummary.footnoteRight']) {
    const islandText = resolveDocumentText(key, {}, docCtx).text;
    const gridText = resolveDocumentText(key, {}, createDocumentTextContext({})).text;
    assert.ok(!/medición neta/i.test(islandText), `${key}: ${islandText}`);
    assert.ok(/medición neta/i.test(gridText), `${key} conectado conserva el texto de siempre`);
  }
  // Una propuesta que guardó el texto de fábrica anterior («…Medición Neta…») no cuenta como personalizada.
  for (const source of [
    { customization: { servicesIncludedText: FACTORY_TEXTS.servicesIncludedText } },
    { customization: { texts: { 'executiveSummary.footnoteRight': 'Régimen de Medición Neta • Certificación CNE / SIE' } } },
  ]) {
    const key = 'servicesIncludedText' in source.customization ? 'quotation.servicesIncluded' : 'executiveSummary.footnoteRight';
    const resolved = resolveDocumentText(key, source, docCtx);
    assert.equal(resolved.source, 'default', key);
    assert.equal(resolved.isCustomized, false, key);
    assert.ok(!/medición neta/i.test(resolved.text), `${key}: ${resolved.text}`);
  }
  // ── Asistente y herramientas de agente ─────────────────────────────────────────────────────
  assert.deepEqual(validateAssistantEdits([{ section: 'rates', field: 'gridConnection', value: 'off_grid' }], 'project'), [{ section: 'rates', field: 'gridConnection', value: 'off_grid' }]);
  assert.throws(() => validateAssistantEdits([{ section: 'rates', field: 'gridConnection', value: 'isla' }], 'project'));
  // ── Dock de parámetros ─────────────────────────────────────────────────────────────────────
  const renderRates = (rates: Partial<UtilityRates>) => renderToStaticMarkup(React.createElement(RatesFields, {
    project: { ...p, rates: { ...p.rates, ...rates } } as ProjectSimulation, projectionEnabled: false, updateRates: () => {},
  }));
  {
    const html = renderRates({ isZeroExport: false, gridConnection: undefined, gridExportFeePct: 18 });
    assert.match(html, /<button[^>]*id="pd-rates-connection"[^>]*role="combobox"|<button[^>]*role="combobox"[^>]*id="pd-rates-connection"/);
    assert.match(html, /Red \(medición neta\)/);
    assert.match(html, />Precio kWh</);
    assert.doesNotMatch(html, /id="pd-rates-export"[^>]*disabled=""/);
    const zero = renderRates({ isZeroExport: true, gridConnection: undefined, gridExportFeePct: 18 });
    assert.match(zero, /Inyección cero/);
    assert.match(zero, /id="pd-rates-export"[^>]*disabled=""/);
    // Con inyección cero el régimen de liquidación no aplica (no se inyecta): el selector queda desactivado, con su ⓘ (QA de F2b).
    const regimeButton = /<button[^>]*(id="pd-rates-regime"[^>]*disabled=""|disabled=""[^>]*id="pd-rates-regime")/;
    assert.match(zero, regimeButton, 'inyección cero: régimen desactivado');
    assert.match(zero, /Inyección cero: no se inyecta energía a la red, así que el régimen de medición neta no aplica/);
    assert.doesNotMatch(html, regimeButton, 'con inyección a la red el régimen se elige');
    assert.match(html, /id="pd-rates-regime"/);
    const island = renderRates({ ...gridConnectionFields('off_grid'), gridExportFeePct: 18 });
    assert.match(island, /Aislado \(modo isla\)/);
    assert.match(island, />Costo evitado kWh</, 'sin red, el precio es el costo que el sistema evita');
    // Sin red no hay retención, régimen ni cargo por uso de red: los campos no se muestran (la nota lo explica).
    assert.doesNotMatch(island, /pd-rates-export|pd-rates-regime|pd-rates-grid-charge/);
    assert.match(island, /energía no servida/, 'la nota explica el sistema aislado');
    assert.equal(exportFeeValue({ gridConnection: 'off_grid', isZeroExport: true, gridExportFeePct: 18 }), 0);
  }
  const typed = (hasBattery: boolean, rates: Partial<UtilityRates>) => projectType({ ...p, specs: { ...p.specs, hasBattery }, rates: { ...p.rates, ...rates } } as ProjectSimulation);
  assert.equal(typed(true, gridConnectionFields('off_grid')), 'Híbrido aislado');
  assert.equal(typed(false, gridConnectionFields('off_grid')), 'Aislado');
  assert.equal(typed(false, { isZeroExport: true, gridConnection: undefined }), 'Inyección cero');
  assert.equal(typed(true, { isZeroExport: false, gridConnection: undefined }), 'Híbrido');
  // ── Agentes externos (MCP): propose_project_update vía executeAgentTool ───────────────────
  {
    const store = useSimulationStore;
    const project = { ...structuredClone(BENCHMARK_PROJECT), id: 'grid-mcp', syncStatus: 'local_only' as const, rates: { ...BENCHMARK_PROJECT.rates, isZeroExport: false } };
    store.setState({
      appAssistantEnabled: true, workspaceScope: 'local', projects: [project], activeProjectId: project.id, activeView: 'simulator', equipmentCatalog: [], deletedEquipmentIds: [],
      equipmentConflicts: {}, sessionGeneration: 0, agentPolicy: DEFAULT_AGENT_POLICY, agentActivity: [], pendingAgentActions: [],
      syncSettings: { ...store.getState().syncSettings, currentUser: null, authToken: null, autoSyncEnabled: false },
    });
    const mcp = { source: 'mcp' as const, owner: assistantOwner(), clientLabel: 'claude-code' };
    const set = (value: unknown) => executeAgentTool({ name: 'propose_project_update', args: { id: project.id, title: 'Conexión', edits: [{ section: 'rates', field: 'gridConnection', valueJson: JSON.stringify(value) }] } }, mcp);
    const rates = () => store.getState().projects.find((x) => x.id === project.id)!.rates;
    for (const mode of ['off_grid', 'zero_export', 'grid_export'] as const) {
      const result = await set(mode);
      assert.equal(result.status, 'applied', JSON.stringify(result));
      // `isZeroExport` coherente solo lo escribe applyProjectEdit (normalizeGridConnectionPatch).
      assert.deepEqual([rates().gridConnection, rates().isZeroExport], [mode, mode !== 'grid_export'], mode);
    }
    for (const bad of ['isla', 'OFF_GRID', true, 3]) {
      const result = await set(bad);
      assert.equal(result.status, 'error', `${JSON.stringify(bad)} se rechaza`);
    }
    assert.equal(rates().gridConnection, 'grid_export', 'un valor rechazado no escribe nada');
  }
});

await section('FactoryTariffMatrixUpgrade', async () => {
  /**
   * Una instalación anterior guarda la matriz de fábrica de v2.0.0–v2.7.4 (SIE-176-2025-TF). Si nadie la tocó, al
   * hidratar pasa a la vigente; una personalizada se conserva con un aviso; las propuestas guardadas no cambian.
   */
  // La matriz de fábrica de v2.7.4 tal como queda en disco (JSON: el tramo abierto es null).
  const v274Raw = readFileSync(path.join(process.cwd(), 'src/tests/fixtures/factoryTariffMatrix-SIE-176-2025-TF.json'), 'utf8');
  const v274 = (): GlobalTariffMatrix => JSON.parse(v274Raw);
  assert.equal(v274().resolutionCode, 'SIE-176-2025-TF');
  assert.equal(v274().schedules.EDENORTE.tariffs.BTS1.baseEnergyRateDOP, 11.85, 'fixture: la de v2.7.4 copiaba EDEESTE en EDENORTE');
  // ── Criterio: huella de todos los valores salvo lastUpdatedAt ──
  const retired = RETIRED_FACTORY_TARIFF_MATRICES.find((m) => m.resolutionCode === 'SIE-176-2025-TF');
  assert.ok(retired, 'la matriz de v2.7.4 está registrada como fábrica anterior');
  assert.equal(retired.fingerprint, tariffMatrixFingerprint(v274()), 'la huella registrada es la de la matriz de v2.7.4');
  assert.equal(classifyTariffMatrix(v274()), 'retired_factory');
  assert.equal(classifyTariffMatrix(normalizeStoredTariffMatrix(v274())), 'retired_factory', 'también tras normalizar (Infinity restaurado)');
  assert.equal(classifyTariffMatrix({ ...v274(), lastUpdatedAt: '2026-11-01T10:00:00.000Z' }), 'retired_factory', 'subirla o descargarla solo cambia lastUpdatedAt');
  assert.equal(classifyTariffMatrix(DEFAULT_RD_TARIFF_MATRIX), 'current_factory');
  // Guarda: si cambia la matriz de fábrica, la huella de la anterior (esta) se añade a RETIRED_FACTORY_TARIFF_MATRICES,
  // su JSON a src/tests/fixtures/ y se actualiza este valor. Si no, las instalaciones existentes se quedarían con ella.
  assert.equal(tariffMatrixFingerprint(DEFAULT_RD_TARIFF_MATRIX), 'da32999072b2f16a', 'cambió la matriz de fábrica: registra la anterior como retirada');
  assert.ok(RETIRED_FACTORY_TARIFF_MATRICES.every((m) => m.fingerprint !== 'da32999072b2f16a'));
  assert.equal(classifyTariffMatrix(normalizeStoredTariffMatrix(JSON.parse(JSON.stringify(DEFAULT_RD_TARIFF_MATRIX)))), 'current_factory');
  assert.equal(upgradeRetiredFactoryTariffMatrix(v274()), DEFAULT_RD_TARIFF_MATRIX);
  // Personalizadas: una fila editada, la cabecera editada o una procedencia del escáner ya no son de fábrica.
  const editedRow = v274();
  editedRow.schedules.EDENORTE.tariffs.BTS1.fixedChargeDOP = 130;
  const editedHeader = { ...v274(), notes: 'Revisado por la organización' };
  const scannedOld = mergeExtractedTariffs({
    resolutionCode: 'SIE-176-2025-TF', effectiveDate: '2026-01-01', publishedBy: 'Superintendencia de Electricidad (SIE)',
    schedules: { CEPM: { tariffs: { 'RBT-1': { currency: 'DOP', baseEnergyRateDOP: 22.9, fixedChargeDOP: 250 } } } },
  }, normalizeStoredTariffMatrix(v274()));
  const scannedNew = mergeExtractedTariffs({
    resolutionCode: 'SIE-150-2027-TF', effectiveDate: '2027-01-01', publishedBy: 'Superintendencia de Electricidad (SIE)',
    schedules: { EDESUR: { tariffs: { BTD: { currency: 'DOP', baseEnergyRateDOP: 9.5, fixedChargeDOP: 215 } } } },
  }, DEFAULT_RD_TARIFF_MATRIX);
  for (const [label, matrix] of [['fila editada', editedRow], ['cabecera editada', editedHeader], ['escaneada', scannedOld], ['escaneada nueva', scannedNew]] as const) {
    assert.equal(classifyTariffMatrix(matrix), 'custom', label);
    assert.equal(upgradeRetiredFactoryTariffMatrix(matrix), matrix, `${label}: se devuelve intacta`);
  }
  // Aviso: personalizada con vigencia anterior a la de fábrica; no con la de fábrica ni con una resolución más nueva.
  assert.deepEqual(factoryTariffUpdateNotice(editedRow), {
    savedResolutionCode: 'SIE-176-2025-TF', savedEffectiveDate: '2026-01-01', factoryResolutionCode: 'SIE-121-2026-TF', factoryEffectiveDate: '2026-10-01',
  });
  assert.ok(factoryTariffUpdateNotice(scannedOld), 'escaneada de una resolución anterior: aviso');
  assert.equal(factoryTariffUpdateNotice(scannedNew), null, 'escaneada de una resolución más nueva: sin aviso');
  assert.equal(factoryTariffUpdateNotice(DEFAULT_RD_TARIFF_MATRIX), null);
  assert.equal(factoryTariffUpdateNotice(v274()), null, 'la de fábrica anterior no avisa: se actualiza sola');
  // ── Hidratación ──
  const durableState = (overrides: Record<string, unknown>) => JSON.parse(JSON.stringify(serializeSimulationStore({ ...useSimulationStore.getState(), ...overrides } as any)));
  // Propuesta guardada: sus cifras y sus tarifas no dependen de la matriz.
  const project = { ...structuredClone(BENCHMARK_PROJECT), id: 'proj-saved-before-upgrade' }; // el id de referencia se purga al hidratar
  const beforeRates = structuredClone(project.rates);
  const fromV274: any = durableState({ projects: [project], activeProjectId: project.id, tariffMatrix: v274() });
  fromV274.organizationWorkspaces = {
    'org:a': { ...fromV274.organizationWorkspaces?.local, projects: [], tariffMatrix: v274() }, 'org:b': { projects: [], tariffMatrix: editedRow },
  };
  hydrateSimulationStore(fromV274);
  assert.equal(fromV274.tariffMatrix.resolutionCode, 'SIE-121-2026-TF', 'la matriz de fábrica anterior sin tocar pasa a la vigente');
  assert.equal(fromV274.tariffMatrix.schedules.EDENORTE.tariffs.BTS1.blocks[3].maxKWh, Infinity);
  assert.equal(getReferenceEnergyRateUSD(fromV274.tariffMatrix, 'EDENORTE', 'BTS-1', 1200, 1), 14.04, 'EDENORTE BTS-1 a 1,200 kWh: 14.04 RD$/kWh');
  assert.equal(fromV274.tariffSyncStatus === 'error', false);
  assert.equal(fromV274.organizationWorkspaces['org:a'].tariffMatrix.resolutionCode, 'SIE-121-2026-TF', 'también en los espacios de otras organizaciones');
  assert.equal(fromV274.organizationWorkspaces['org:b'].tariffMatrix.schedules.EDENORTE.tariffs.BTS1.fixedChargeDOP, 130, 'el espacio con matriz personalizada se conserva');
  const hydratedProject = fromV274.projects.find((p: any) => p.id === project.id);
  assert.deepEqual(hydratedProject.rates, beforeRates, 'las tarifas guardadas en la propuesta no cambian');
  const custom: any = durableState({ projects: [project], activeProjectId: project.id, tariffMatrix: editedRow });
  hydrateSimulationStore(custom);
  // Misma propuesta hidratada con una matriz que no se sustituye: el proyecto y sus cifras son idénticos.
  const keptProject = custom.projects.find((p: any) => p.id === project.id);
  assert.deepEqual(hydratedProject, keptProject, 'actualizar la matriz no toca ninguna propuesta guardada');
  assert.equal(JSON.stringify(calculateProjectFinancialSummary(hydratedProject)), JSON.stringify(calculateProjectFinancialSummary(keptProject)), 'las cifras de la propuesta no cambian');
  assert.equal(custom.tariffMatrix.resolutionCode, 'SIE-176-2025-TF', 'la personalizada se conserva');
  assert.equal(custom.tariffMatrix.schedules.EDENORTE.tariffs.BTS1.fixedChargeDOP, 130);
  assert.ok(factoryTariffUpdateNotice(custom.tariffMatrix), 'y el aviso aparece');
  const scanned: any = durableState({ projects: [], tariffMatrix: scannedOld });
  hydrateSimulationStore(scanned);
  assert.equal(scanned.tariffMatrix.schedules.CEPM.tariffs['RBT-1'].source.resolutionCode, 'SIE-176-2025-TF', 'la escaneada conserva su procedencia');
  assert.equal(scanned.tariffMatrix.schedules.EDENORTE.tariffs.BTS1.baseEnergyRateDOP, 11.85);
  assert.ok(factoryTariffUpdateNotice(scanned.tariffMatrix));
  const empty: any = durableState({ projects: [] });
  delete empty.tariffMatrix;
  hydrateSimulationStore(empty);
  assert.equal(empty.tariffMatrix.resolutionCode, 'SIE-121-2026-TF', 'sin matriz: la de fábrica');
  assert.equal(factoryTariffUpdateNotice(empty.tariffMatrix), null);
  // ── Matriz de la organización (servidor) ──
  let state: any = { sessionGeneration: 1, tariffMatrix: DEFAULT_RD_TARIFF_MATRIX, syncSettings: { authToken: 'synthetic-token', serverUrl: 'https://example.invalid', currentUser: { organizationId: 'qa', role: 'ADMIN' } } };
  const set = (update: any) => { state = { ...state, ...(typeof update === 'function' ? update(state) : update) }; };
  Object.assign(state, createTariffSlice(set, () => state, {} as any));
  const originalFetch = SyncService.fetchTariffMatrix;
  const originalSync = SyncService.syncTariffMatrix;
  const uploads: GlobalTariffMatrix[] = [];
  try {
    SyncService.syncTariffMatrix = async (_url, _token, matrix) => { uploads.push(matrix); return { success: true }; };
    // La organización guarda la de fábrica anterior: el cliente calcula con la vigente y no escribe en el servidor.
    SyncService.fetchTariffMatrix = async () => ({ success: true, matrix: { ...v274(), lastUpdatedAt: '2026-05-01T00:00:00.000Z' } });
    const outdated = await state.fetchTariffsFromServer();
    assert.equal(outdated.success, true);
    assert.equal(state.tariffMatrix, DEFAULT_RD_TARIFF_MATRIX, 'se calcula con la de fábrica vigente');
    assert.deepEqual(state.organizationTariffOutdated, { resolutionCode: 'SIE-176-2025-TF', effectiveDate: '2026-01-01' });
    assert.match(outdated.message, /SIE-176-2025-TF/);
    assert.equal(uploads.length, 0, 'sin acción explícita no se escribe en el servidor');
    // Acción explícita (Ajustes): subir la vigente a la organización.
    const upgraded = await state.syncTariffsWithServer();
    assert.equal(upgraded.success, true);
    assert.equal(uploads.length, 1);
    assert.equal(classifyTariffMatrix(uploads[0]), 'current_factory');
    assert.equal(state.organizationTariffOutdated, null, 'tras subirla el aviso de la organización desaparece');
    // Una matriz de la organización personalizada se usa tal cual.
    SyncService.fetchTariffMatrix = async () => ({ success: true, matrix: editedRow });
    await state.fetchTariffsFromServer();
    assert.equal(state.tariffMatrix.schedules.EDENORTE.tariffs.BTS1.fixedChargeDOP, 130);
    assert.equal(state.organizationTariffOutdated, null);
  } finally {
    SyncService.fetchTariffMatrix = originalFetch;
    SyncService.syncTariffMatrix = originalSync;
  }
});

finish();
