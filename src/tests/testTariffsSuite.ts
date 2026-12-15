// Suite consolidada «Tariffs». Cada sección es una suite original (su nombre) con todas sus comprobaciones; el kit
// restaura store, fetch y localStorage entre secciones.
import { isolateStore, section, suite, table } from './support/testKitB';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { projectOf, resetEvalStore, seedFreshProposal } from '../../scripts/qa/assistantEvalHarness';
import { AGENT_TOOL_DEFINITIONS } from '../../shared/agentTools/definitions';
import { normalizeProposalDraft } from '../../shared/aiProposal';
import { type EnergyCalculationMode, APPLICATION_FEATURES, DEFAULT_FEATURE_SETTINGS, DEVICE_APPLICATION_FEATURES, isCompatibleFeatureSettings, isFeatureSettings, netMeteringRegimeSelectorVisible, normalizeFeatureSettings, featureScope } from '../../shared/applicationFeatures';
import { resolveAssumptions } from '../../shared/assumptions';
import { regulatoryNoteDefault, publishedDocumentTexts, resolveDocumentText, viewerText, docTextKey, FACTORY_TEXTS } from '../../shared/documentTexts';
import { createDocumentTextContext } from '../../shared/documentTexts/context';
import { migrateLegacySpecs } from '../../shared/equipment';
import { gridConnectionFields } from '../../shared/gridConnection';
import { FACTORY_GRID_USE_CHARGES, NEW_PROPOSAL_NET_METERING_REGIME, SAVED_PROPOSAL_NET_METERING_REGIME, gridUseChargeApplies, chargeRoundsToZero, parseGridUseChargeInput, resolveNetMetering, resolveNetMeteringRegime, FACTORY_LEGACY_FIRST_BLOCK, LEGACY_SETTLEMENT_SHARE, legacyAnnualSettlementApplies, legacySettlementDOPPerKWh, reconcileLegacySettlement, resolveLegacySettlementDOPPerKWh } from '../../shared/netMetering';
import { getTariffDisplayName } from '../../shared/proposalPresentation';
import { BLOCK_BILLING_RATE_SOURCES, FACTORY_ANNUAL_CREDIT_SETTLEMENT, calculateBillingYear, calculateMonthlyBill, energyChargeDOP, fixedChargeDOP, isValidBillingTariff, proposalBillingTariff, reconcileEnergyRateSource, resolveAnnualCreditSettlementDOPPerKWh, resolveEnergyValuationMethod, type BillingTariff, DEFAULT_FIXED_CHARGE_TIER_BASIS, ESTIMATED_ANNUAL_CREDIT_SETTLEMENT, resolveFixedChargeTierBasis } from '../../shared/tariffBilling';
import { averageBlockEnergyRateDOP, normalizeTariffCode, tariffChargeKind } from '../../shared/tariffRules';
import { connectionFlowDiagram } from '../components/pdf/pages/connectionFlowDiagram';
import { commitNumberDraft } from '../components/simulator/params/logic/commitNumberDraft';
import { RatesFields } from '../components/simulator/params/sections/rates/RatesFields';
import { isReferenceApplied, planApplyReference, planDistributorChange, planTariffChange, type ChangeContext, referenceRatesPatch } from '../components/simulator/params/sections/rates/ratesLogic';
import { UNVERIFIED_ESTIMATE_LABEL, buildBillBreakdown, describeValuationMethod, factoryChargeRows, formatDOP, unverifiedAssumptions, fixedChargeTierBasisOptions, settlementPriceOptions } from '../components/simulator/params/sections/rates/tariffPresentation';
import { fieldDisplayValue } from '../components/simulator/params/ui/Field';
import { RD_PROVINCES, getProvinceHSP } from '../data/rdProvinces';
import { DEFAULT_RD_TARIFF_MATRIX, getReferenceEnergyRateUSD, referenceBillingTariff } from '../data/rdTariffs';
import { LEGACY_REGIME_BADGE_LABEL, canOfferSie007Upgrade, isOpenProposal, planSie007Upgrade, showsLegacyRegimeBadge, sie007UpgradePatch } from '../domain/netMeteringUpgrade';
import { createNewProposal } from '../domain/newProposal';
import { applyProjectEdit } from '../domain/projectEdit';
import { distributorMismatch, distributorsForProvince, resolveDistributor } from '../domain/provinceDistributors';
import { calculateProjectFinancialSummary, flatSinglePriceTariff, calculateFinancialSummary, calculateIRR } from '../engine/financeEngine';
import { BENCHMARK_PROJECT } from '../engine/referenceCase';
import { calculateMonthlySolarProduction } from '../engine/solarEngine';
import { executeAssistantToolset } from '../features/agentTools/appAssistant/toolset';
import { effectiveFeatureSettings } from '../features/application/featurePolicy';
import { assistantOwner } from '../features/assistant/tools';
import { validateAssistantEdits } from '../features/assistant/validation';
import { GeminiTariffService } from '../services/geminiTariffService';
import { publishedSummary } from '../services/shareProposalService';
import { DEFAULT_SIMULATION_SETTINGS } from '../store/defaultSimulationSettings';
import { hydrateSimulationStore } from '../store/persistence/hydrateSimulationStore';
import { serializeSimulationStore } from '../store/persistence/serializeSimulationStore';
import { EMPTY_UNDO_HISTORY } from '../store/undo/projectUndoJournal';
import { useSimulationStore as store, useSimulationStore } from '../store/useSimulationStore';
import type { LegacyProjectSpecs, ProjectSimulation, UtilityRates, FinancialSummaryResult, FinancialParams, SystemSpecs } from '../types';
import { mapTariffCodeOnDistributorChange, getDistributorTariffOptions, type GlobalTariffMatrix, type UtilityDistributor } from '../types/tariffs';
import { buildAITariffContext, resolveAITariffSelection } from '../utils/aiTariffContext';
import { createAIProposalBase, prepareProposalDraftProject } from '../utils/proposalDraftProject';
import { normalizeStoredTariffMatrix, applyTariffScanReview, assertDominicanTariffOrigin, describeTariffSource, humanizeTariffNotes, PENDING_TARIFF_SOURCE, prepareTariffScanReview, summarizeTariffScan } from '../utils/tariffExtraction';
import { clientFromTransport } from './support/clientFromTransport';
import type { GeminiTransport } from './support/restFixture';

const done = suite('Tariffs');
isolateStore(useSimulationStore);

await section('TariffBilling', async () => {
  /**
   * Fase 3 del plan tarifario: en el régimen SIE-007-2026 el ahorro se valora como factura sin sistema − factura con
   * sistema (bloques con la regla de 701 kWh, cargo fijo por rango, neteo kWh contra kWh con arrastre del crédito,
   * cargo por uso de la red y liquidación anual del remanente). Solo cuando la propuesta tiene la fila de su tarifa y
   * el precio del kWh no se fijó a mano ni desde una factura. El régimen anterior no cambia (sección NetMeteringRegime).
   */
  const r2 = (n: number) => Math.round(n * 100) / 100;
  const close = (actual: number, expected: number, message: string, tolerance = 0.011) =>
    assert.ok(Math.abs(actual - expected) <= tolerance, `${message}: ${actual} ≠ ${expected}`);
  const edesurBts1 = referenceBillingTariff(DEFAULT_RD_TARIFF_MATRIX, 'EDESUR', 'BTS1') as BillingTariff;
  const edesurBtd = referenceBillingTariff(DEFAULT_RD_TARIFF_MATRIX, 'EDESUR', 'BTD') as BillingTariff;
  assert.ok(isValidBillingTariff(edesurBts1), 'fila BTS-1 de EDESUR');
  assert.ok(isValidBillingTariff(edesurBtd), 'fila BTD de EDESUR');
  assert.equal(edesurBts1.resolutionCode, 'SIE-121-2026-TF');
  assert.equal(referenceBillingTariff(DEFAULT_RD_TARIFF_MATRIX, 'EDESUR', 'BTS-1')?.tariffCode, 'BTS1', 'código normalizado');
  assert.equal(referenceBillingTariff(DEFAULT_RD_TARIFF_MATRIX, 'EDESUR', 'XYZ'), undefined, 'sin fila: sin facturación por bloques');
  assert.equal(referenceBillingTariff(DEFAULT_RD_TARIFF_MATRIX, 'CEPM', 'RMT-1'), undefined, 'tarifa en US$: sin bloques en RD$');
  assert.equal(referenceBillingTariff(DEFAULT_RD_TARIFF_MATRIX, 'CEPM', 'BTS1')?.tariffCode, 'RBT-1', 'alias de CEPM');
  for (const invalid of [undefined, null, {}, { ...edesurBts1, energyBlocks: [] }, { ...edesurBts1, fixedChargeDOP: -1 }, { ...edesurBts1, energyBlocks: [{ fromKWh: 0, toKWh: 200, rateDOP: 6 }] }]) {
    assert.equal(isValidBillingTariff(invalid), false, JSON.stringify(invalid));
  }
  // 1. Factura mensual por bloques, casos de mano (EDESUR BTS-1, SIE-121-2026-TF: 6.05 / 8.59 / 12.89 / 13.09;
  //    cargo fijo 42.10 de 0 a 100 kWh y 128.59 desde 101 kWh).
  const bill = (kWh: number) => calculateMonthlyBill({ tariff: edesurBts1, withdrawnKWh: kWh });
  close(bill(250).energyChargeDOP, 200 * 6.05 + 50 * 8.59, '250 kWh: escalonado');
  close(bill(250).totalDOP, 1639.5 + 128.59, '250 kWh: total');
  close(bill(700).energyChargeDOP, 200 * 6.05 + 100 * 8.59 + 400 * 12.89, '700 kWh: escalonado');
  close(bill(700).totalDOP, 7225 + 128.59, '700 kWh: total');
  close(bill(701).energyChargeDOP, 701 * 13.09, '701 kWh: todo al 4.º rango (art. 4.d)');
  close(bill(1000).energyChargeDOP, 13090, '1,000 kWh: todo a 13.09');
  close(bill(1000).totalDOP, 13218.59, '1,000 kWh: total');
  close(bill(100).fixedChargeDOP, 42.1, '100 kWh: cargo fijo del rango 0–100');
  close(bill(101).fixedChargeDOP, 128.59, '101 kWh: cargo fijo del rango ≥101');
  close(bill(0).totalDOP, 42.1, 'consumo nulo: solo el cargo fijo (art. 19.1.a)');
  close(energyChargeDOP(edesurBts1, 80), 484, 'energía 80 kWh');
  close(fixedChargeDOP(edesurBts1, 80), 42.1, 'cargo fijo 80 kWh');
  close(calculateMonthlyBill({ tariff: edesurBtd, withdrawnKWh: 3000 }).totalDOP, 3000 * 9.02 + 210.15, 'BTD: precio único + cargo fijo, sin potencia');
  // 2. Neteo kWh contra kWh dentro del mes (art. 19.1.b y definición de consumo neto, art. 6.10).
  const netted = calculateMonthlyBill({ tariff: edesurBts1, withdrawnKWh: 400, injectedKWh: 200, gridUseChargeDOPPerKWh: 3.78 });
  assert.equal(netted.netKWh, 200);
  close(netted.energyChargeDOP, 1210, 'neto 200 kWh al 1.er rango');
  close(netted.gridUseChargeDOP, 756, 'cargo por uso de la red: 200 kWh inyectados × 3.78');
  close(netted.totalDOP, 2094.59, 'factura con sistema del ejemplo de la auditoría (C.4)');
  const surplus = calculateMonthlyBill({ tariff: edesurBts1, withdrawnKWh: 100, injectedKWh: 300, creditInKWh: 50, gridUseChargeDOPPerKWh: 3.78 });
  assert.equal(surplus.netKWh, 0, 'balance a favor: sin cargo de energía');
  assert.equal(surplus.energyChargeDOP, 0);
  assert.equal(surplus.creditCarriedKWh, 250, 'el excedente (300 − 100) más el crédito anterior pasa al mes siguiente');
  assert.equal(surplus.creditAppliedKWh, 0, 'el crédito anterior no se usa en un mes con excedente');
  close(surplus.fixedChargeDOP, 42.1, 'cargo fijo siempre');
  close(surplus.gridUseChargeDOP, 300 * 3.78, 'cargo sobre todo lo inyectado');
  const usesCredit = calculateMonthlyBill({ tariff: edesurBts1, withdrawnKWh: 500, injectedKWh: 100, creditInKWh: 250 });
  assert.equal(usesCredit.netKWh, 150);
  assert.equal(usesCredit.creditAppliedKWh, 250);
  assert.equal(usesCredit.creditCarriedKWh, 0);
  const partialCredit = calculateMonthlyBill({ tariff: edesurBts1, withdrawnKWh: 300, injectedKWh: 100, creditInKWh: 500 });
  assert.deepEqual([partialCredit.netKWh, partialCredit.creditAppliedKWh, partialCredit.creditCarriedKWh], [0, 200, 300]);
  // 3. Doce meses: arrastre del crédito y liquidación anual del remanente (art. 19, E.2).
  const months = [
    { withdrawnKWh: 100, injectedKWh: 400 }, // +300
    { withdrawnKWh: 300, injectedKWh: 100 }, // usa 200 → quedan 100
    ...Array.from({ length: 9 }, () => ({ withdrawnKWh: 200, injectedKWh: 200 })), // neto 0, el crédito se conserva
    { withdrawnKWh: 50, injectedKWh: 250 }, // +200 → 300 al cierre
  ];
  const year = calculateBillingYear(edesurBts1, months, { gridUseChargeDOPPerKWh: 0, settlementDOPPerKWh: 5 });
  assert.deepEqual(year.months.map((m) => m.creditCarriedKWh), [300, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 300]);
  assert.deepEqual(year.months.map((m) => m.creditInKWh), [0, 300, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100], 'enero empieza sin crédito: el del año previo se pagó');
  assert.equal(year.settlement.creditKWh, 300);
  close(year.settlement.amountDOP, 1500, 'remanente × precio de liquidación');
  assert.equal(calculateBillingYear(edesurBts1, months, { gridUseChargeDOPPerKWh: 0 }).settlement.amountDOP, 0, 'sin precio: valor de fábrica');
  close(year.billsDOP, year.months.reduce((t, m) => t + m.totalDOP, 0), 'billsDOP: suma bruta de las doce facturas');
  close(year.netCostDOP, year.billsDOP - 1500, 'netCostDOP: facturas − liquidación');
  assert.throws(() => calculateBillingYear(edesurBts1, months.slice(0, 11)), RangeError, 'un año son doce meses');
  assert.throws(() => calculateBillingYear(edesurBts1, [...months, months[0]]), RangeError, 'el crédito no cruza de año');
  assert.equal(FACTORY_ANNUAL_CREDIT_SETTLEMENT.dopPerKWh, 0, 'precio CNE no confirmado: valor conservador');
  assert.equal(FACTORY_ANNUAL_CREDIT_SETTLEMENT.confirmed, false);
  assert.match(FACTORY_ANNUAL_CREDIT_SETTLEMENT.source, /art\. 19, E\.2/);
  assert.equal(resolveAnnualCreditSettlementDOPPerKWh({}), 0);
  assert.equal(resolveAnnualCreditSettlementDOPPerKWh({ annualCreditSettlementDOPPerKWh: 4.2 }), 4.2);
  assert.equal(resolveAnnualCreditSettlementDOPPerKWh({ annualCreditSettlementDOPPerKWh: -1 }), 0, 'no válido: fábrica');
  // 4. Regla de decisión: bloques solo en SIE-007, con la fila de la tarifa y precio de referencia.
  const blockRates = (overrides: Partial<UtilityRates> = {}): Partial<UtilityRates> => ({
    distributor: 'EDESUR', tariffCode: 'BTS1', netMeteringRegime: 'sie007_2026', energyRateSource: 'reference', billingTariff: edesurBts1, ...overrides,
  });
  assert.deepEqual([...BLOCK_BILLING_RATE_SOURCES], ['reference']);
  assert.equal(resolveEnergyValuationMethod(blockRates()), 'block_billing');
  assert.equal(resolveEnergyValuationMethod(blockRates({ tariffCode: 'BTS-1' })), 'block_billing', 'código con guion');
  assert.equal(resolveEnergyValuationMethod(blockRates({ netMeteringRegime: 'legacy_retention' })), 'flat_rate', 'régimen anterior');
  assert.equal(resolveEnergyValuationMethod(blockRates({ netMeteringRegime: undefined })), 'flat_rate', 'sin régimen = anterior');
  assert.equal(resolveEnergyValuationMethod(blockRates({ energyRateSource: 'manual' })), 'flat_rate', 'precio tecleado');
  assert.equal(resolveEnergyValuationMethod(blockRates({ energyRateSource: 'invoice' })), 'flat_rate', 'precio de factura');
  assert.equal(resolveEnergyValuationMethod(blockRates({ energyRateSource: undefined })), 'flat_rate', 'sin indicador: escalar (como hoy)');
  assert.equal(resolveEnergyValuationMethod(blockRates({ billingTariff: undefined })), 'flat_rate', 'sin fila guardada');
  assert.equal(resolveEnergyValuationMethod(blockRates({ tariffCode: 'BTS2' })), 'flat_rate', 'fila de otra tarifa');
  assert.equal(resolveEnergyValuationMethod(blockRates({ distributor: 'EDENORTE' })), 'flat_rate', 'fila de otra distribuidora');
  assert.equal(resolveEnergyValuationMethod(blockRates({ gridConnection: 'off_grid', isZeroExport: true })), 'flat_rate', 'aislado: su propia valoración');
  assert.equal(resolveEnergyValuationMethod(blockRates({ gridConnection: 'zero_export', isZeroExport: true })), 'block_billing', 'inyección cero: bloques');
  assert.equal(proposalBillingTariff(blockRates({ tariffCode: 'BTS2' })), undefined);
  assert.equal(resolveAssumptions({ rates: blockRates() }).energyValuationMethod, 'block_billing', 'expuesto en los supuestos efectivos');
  assert.equal(resolveAssumptions({}).energyValuationMethod, 'flat_rate');
  assert.equal(resolveAssumptions({}).annualCreditSettlementDOPPerKWh, 0);
  // 5. Motor.
  const specs = (overrides: Partial<LegacyProjectSpecs>) => migrateLegacySpecs({
    isDetailed: true, pricePerWattUSD: 1.13, panelPowerW: 600, panelCount: 10, autoCalculatePanels: false, panelBrandModel: 'Panel (600W)',
    inverterPowerKW: 5, inverterCount: 1, inverterBrandModel: 'Inversor (5 kW)', hasBattery: false, batteryCapacityKWh: 0, batteryCount: 0,
    dopExchangeRate: 60, saleMarginMultiplier: 1.25, panelUnitPriceUSD: 100, inverterUnitPriceUSD: 1500, batteryUnitPriceUSD: 2000,
    installationUnitPriceUSD: 170, systemLosses: 14, annualDegradation: 0.5, batteryDOD: 90, ...overrides,
  } as LegacyProjectSpecs);
  const project = (rates: Partial<UtilityRates>, monthlyKWh: number | number[] = 1000, specOverrides: Partial<LegacyProjectSpecs> = { panelCount: 9 }): ProjectSimulation => ({
    ...structuredClone(BENCHMARK_PROJECT),
    id: 'tariff-billing',
    client: { ...structuredClone(BENCHMARK_PROJECT.client), province: 'Santiago', distributor: 'EDESUR', tariffCode: 'BTS1' },
    specs: specs(specOverrides),
    rates: { energyCostPerKWh: 0.218, distributor: 'EDESUR', targetCoveragePct: 95, tariffCode: 'BTS1', currency: 'USD', usdExchangeRate: 60, gridExportFeePct: 25, annualEnergyInflationPct: 3.5, ...rates },
    financials: { ...structuredClone(BENCHMARK_PROJECT.financials), customITBISSavedUSD: 0 },
    monthlyConsumption: Array.isArray(monthlyKWh) ? monthlyKWh : Array(12).fill(monthlyKWh),
  });
  const MODES: EnergyCalculationMode[] = ['legacy', 'self_consumption'];
  for (const mode of MODES) {
    // 5a. Ahorro SIE-007 por bloques = factura sin sistema − factura con sistema, calculadas con la función compartida.
    const p = project(blockRates());
    const summary = calculateProjectFinancialSummary(p, mode);
    const flat = calculateProjectFinancialSummary(project(blockRates({ energyRateSource: 'manual' })), mode);
    const expectedYear = calculateBillingYear(edesurBts1, summary.monthlyBreakdown.map((m) => ({ withdrawnKWh: Math.max(0, m.consumptionKWh - m.solarSelfConsumedKWh), injectedKWh: m.gridExportedKWh })), { gridUseChargeDOPPerKWh: 3.78, settlementDOPPerKWh: 0 });
    summary.monthlyBreakdown.forEach((m, i) => {
      const flatMonth = flat.monthlyBreakdown[i];
      assert.equal(m.productionKWh, flatMonth.productionKWh, 'el modelo energético no cambia');
      assert.equal(m.solarSelfConsumedKWh, flatMonth.solarSelfConsumedKWh, 'autoconsumo legacy igual');
      assert.equal(m.gridExportedKWh, flatMonth.gridExportedKWh, 'inyección igual');
      assert.equal(m.retainedExportKWh, 0, 'SIE-007: sin retención');
      const without = calculateMonthlyBill({ tariff: edesurBts1, withdrawnKWh: m.consumptionKWh });
      assert.equal(m.originalBillUSD, r2(without.totalDOP / 60), `${mode} ${m.month}: factura sin sistema`);
      assert.equal(m.netBillUSD, r2(expectedYear.months[i].totalDOP / 60), `${mode} ${m.month}: factura con sistema`);
      assert.equal(m.savingsUSD, r2(m.originalBillUSD - m.netBillUSD), `${mode} ${m.month}: ahorro = diferencia de facturas`);
      assert.ok(m.tariffBill, 'desglose de la factura presente');
      assert.equal(m.tariffBill!.creditCarriedKWh, expectedYear.months[i].creditCarriedKWh);
      assert.equal(m.tariffBill!.netBilledKWh, expectedYear.months[i].netKWh);
      assert.equal(m.gridUseChargeUSD, r2(expectedYear.months[i].gridUseChargeDOP / 60));
      // Precio tecleado en SIE-007: misma facturación neta a precio único (sin cargo fijo), ver la sección RegimeConsistency.
      assert.equal(flatMonth.tariffBill?.fixedChargeUSD, 0, 'escalar SIE-007: precio único sin cargo fijo');
    });
    assert.equal(summary.year1SavingsUSD, r2(summary.monthlyBreakdown.reduce((total, m) => total + m.savingsUSD, 0)), 'año 1 = suma mensual');
    assert.equal(summary.cashFlow25Years[0].savingsUSD, summary.year1SavingsUSD, 'el flujo de caja sale de los ahorros nuevos');
    assert.equal(summary.annualCreditSettlementUSD, 0, 'liquidación con el precio de fábrica (0)');
    assert.notEqual(summary.year1SavingsUSD, flat.year1SavingsUSD, 'bloques ≠ escalar');
    assert.equal(flat.annualCreditSettlementUSD, 0, 'escalar SIE-007: remanente liquidado al precio de fábrica (0)');
    // 5b. Liquidación anual con precio: sistema sobredimensionado (remanente al cierre) suma remanente × precio en diciembre.
    const oversized = project(blockRates({ annualCreditSettlementDOPPerKWh: 4 }), 300, { panelCount: 9 });
    const over = calculateProjectFinancialSummary(oversized, mode);
    const dec = over.monthlyBreakdown[11];
    assert.ok(over.annualCreditSettlementKWh! > 0, 'hay remanente al cierre del año');
    assert.equal(over.annualCreditSettlementUSD, r2(over.annualCreditSettlementKWh! * 4 / 60));
    assert.equal(dec.savingsUSD, r2(dec.originalBillUSD - dec.netBillUSD + over.annualCreditSettlementUSD!), 'la liquidación entra en diciembre');
    assert.equal(dec.tariffBill!.creditSettlementUSD, over.annualCreditSettlementUSD);
    // 5c. Precio manual o de factura: se valora con el escalar (más el cargo por uso de la red), como en la fase 2.
    const withoutIndicator = calculateProjectFinancialSummary(project({ netMeteringRegime: 'sie007_2026' }), mode);
    assert.deepEqual(calculateProjectFinancialSummary(project(blockRates({ energyRateSource: 'manual' })), mode).monthlyBreakdown, withoutIndicator.monthlyBreakdown, 'manual ≡ fase 2');
    assert.deepEqual(calculateProjectFinancialSummary(project(blockRates({ energyRateSource: 'invoice' })), mode).monthlyBreakdown, withoutIndicator.monthlyBreakdown, 'factura ≡ fase 2');
    withoutIndicator.monthlyBreakdown.forEach((m) => {
      // Facturación neta a precio único (SIE-007): ahorro = diferencia de facturas; sin crédito arrastrado coincide con la
      // fórmula de la fase 2 (kWh evitados × precio − cargo) salvo el redondeo de cada factura a centavos.
      assert.equal(m.savingsUSD, r2(m.originalBillUSD! - m.netBillUSD!));
      if (!m.tariffBill?.creditInKWh && !m.tariffBill?.creditCarriedKWh) close(m.savingsUSD, r2(m.effectiveSavedKWh * 0.218) - m.gridUseChargeUSD!, 'sin crédito: como la fase 2', 0.011);
    });
    // 5d. BTD con precio de referencia: energía a su precio único, cargo de potencia fuera del ahorro, sin cargo por uso de red.
    const btdP = project({ ...blockRates(), tariffCode: 'BTD', billingTariff: edesurBtd, energyCostPerKWh: 0.15 }, 3000, { panelCount: 60, inverterPowerKW: 15, inverterCount: 2 });
    const btd = calculateProjectFinancialSummary(btdP, mode);
    const btdYear = calculateBillingYear(edesurBtd, btd.monthlyBreakdown.map((m) => ({ withdrawnKWh: Math.max(0, m.consumptionKWh - m.solarSelfConsumedKWh), injectedKWh: m.gridExportedKWh })), { gridUseChargeDOPPerKWh: 0 });
    btd.monthlyBreakdown.forEach((m, i) => {
      assert.equal(m.gridUseChargeUSD, 0, 'BTD: sin cargo por uso de red');
      assert.equal(m.originalBillUSD, r2((m.consumptionKWh * 9.02 + 210.15) / 60));
      assert.equal(m.netBillUSD, r2(btdYear.months[i].totalDOP / 60));
    });
    // 5e. Inyección cero: sin crédito ni cargo, pero sí bloques.
    const zero = calculateProjectFinancialSummary(project(blockRates({ gridConnection: 'zero_export', isZeroExport: true })), mode);
    zero.monthlyBreakdown.forEach((m) => {
      assert.equal(m.gridExportedKWh, 0);
      assert.equal(m.tariffBill!.creditCarriedKWh, 0);
      assert.equal(m.gridUseChargeUSD, 0);
      const withdrawn = Math.max(0, m.consumptionKWh - m.solarSelfConsumedKWh);
      assert.equal(m.netBillUSD, r2(calculateMonthlyBill({ tariff: edesurBts1, withdrawnKWh: withdrawn }).totalDOP / 60), 'bloques sobre lo retirado');
    });
    // 5f. Aislado: sin cambios (su valoración por alternativa de suministro).
    const islandFields = { gridConnection: 'off_grid' as const, isZeroExport: true };
    assert.deepEqual(calculateProjectFinancialSummary(project(blockRates(islandFields)), mode), calculateProjectFinancialSummary(project({ ...islandFields, netMeteringRegime: 'sie007_2026' }), mode), 'aislado no lee la tarifa por bloques');
    // 5g. Régimen anterior: los campos nuevos no cambian nada.
    const legacyFields = { energyRateSource: 'reference' as const, billingTariff: edesurBts1 };
    assert.deepEqual(calculateProjectFinancialSummary(project(legacyFields), mode), calculateProjectFinancialSummary(project({}), mode), 'legacy_retention sin cambios');
    // 5h. Serialización: la propuesta guardada (JSON) da las mismas cifras.
    const saved = JSON.parse(JSON.stringify(p)) as ProjectSimulation;
    assert.deepEqual(calculateProjectFinancialSummary(saved, mode), summary, 'JSON ida y vuelta');
    // 5i. La matriz de fábrica no entra en el cálculo de una propuesta guardada: manda su fila guardada.
    const original = structuredClone(DEFAULT_RD_TARIFF_MATRIX.schedules.EDESUR.tariffs.BTS1);
    DEFAULT_RD_TARIFF_MATRIX.schedules.EDESUR.tariffs.BTS1.blocks = original.blocks?.map((block) => ({ ...block, rateDOP: 999 }));
    try {
      assert.deepEqual(calculateProjectFinancialSummary(p, mode), summary, 'la matriz no entra en el cálculo');
    } finally {
      DEFAULT_RD_TARIFF_MATRIX.schedules.EDESUR.tariffs.BTS1 = original;
    }
  }
  // 6. Indicador del precio y fila guardada (ADR 0004: la regla vive en applyProjectEdit y en la planificación del dock).
  const ctx = (rates: Pick<UtilityRates, 'distributor' | 'tariffCode'>): ChangeContext => ({ matrix: DEFAULT_RD_TARIFF_MATRIX, avgMonthlyConsumption: 1000, dopExchangeRate: 60, rates, canWriteSpecs: false });
  const tariffPlan = planTariffChange(ctx({ distributor: 'EDESUR', tariffCode: 'BTS2' }), 'BTS1');
  assert.equal(tariffPlan.rates.energyRateSource, 'reference');
  assert.deepEqual(tariffPlan.rates.billingTariff, edesurBts1);
  assert.equal(tariffPlan.rates.energyCostPerKWh, getReferenceEnergyRateUSD(DEFAULT_RD_TARIFF_MATRIX, 'EDESUR', 'BTS1', 1000, 60));
  const distributorPlan = planDistributorChange(ctx({ distributor: 'EDESUR', tariffCode: 'BTS1' }), 'EDENORTE');
  assert.equal(distributorPlan.rates.billingTariff?.distributor, 'EDENORTE');
  assert.equal(distributorPlan.rates.energyRateSource, 'reference');
  const applyPlan = planApplyReference(ctx({ distributor: 'EDESUR', tariffCode: 'BTS1' }));
  assert.equal(applyPlan.energyRateSource, 'reference');
  assert.deepEqual(applyPlan.billingTariff, edesurBts1);
  assert.equal(planTariffChange(ctx({ distributor: 'EDESUR', tariffCode: 'BTS1' }), 'XYZ').rates.billingTariff, undefined, 'sin fila: sin bloques');
  const editCtx = { equipmentCatalog: [] };
  const reference = project(blockRates());
  const typed = applyProjectEdit(reference, { kind: 'rates', patch: { energyCostPerKWh: 0.25 } }, editCtx);
  assert.equal(typed.rates.energyRateSource, 'manual', 'precio tecleado: manual');
  assert.equal(resolveAssumptions(typed).energyValuationMethod, 'flat_rate');
  assert.equal(applyProjectEdit(reference, { kind: 'rates', patch: { energyCostPerKWh: reference.rates.energyCostPerKWh } }, editCtx).rates.energyRateSource, 'reference', 'mismo precio: sin cambio');
  assert.equal(applyProjectEdit(reference, { kind: 'rates', patch: { targetCoveragePct: 90 } }, editCtx).rates.energyRateSource, 'reference', 'otro campo: sin cambio');
  const reapplied = applyProjectEdit(typed, { kind: 'rates', patch: applyPlan }, editCtx);
  assert.equal(reapplied.rates.energyRateSource, 'reference', 'aplicar tarifa oficial: de nuevo referencia');
  assert.equal(resolveAssumptions(reapplied).energyValuationMethod, 'block_billing');
  // Cambio de tarifa sin fila en el parche (asistente, agentes): con precio de referencia se siembra la fila nueva
  // (la sección RegimeConsistency cubre el resto: precio tecleado, distribuidora, matriz activa).
  const retariffed = applyProjectEdit(reference, { kind: 'rates', patch: { tariffCode: 'BTS2' } }, editCtx);
  assert.equal(retariffed.rates.energyRateSource, 'reference');
  assert.equal(retariffed.rates.billingTariff?.tariffCode, 'BTS2', 'cambio de tarifa: fila de la tarifa nueva');
  assert.equal(resolveAssumptions(retariffed).energyValuationMethod, 'block_billing', 'cambio de tarifa: sigue por bloques');
  assert.deepEqual(reconcileEnergyRateSource({ energyCostPerKWh: 0.2 }, { energyCostPerKWh: 0.3, energyRateSource: 'invoice' }, { energyCostPerKWh: 0.3, energyRateSource: 'invoice' }), { energyCostPerKWh: 0.3, energyRateSource: 'invoice' }, 'el cambio explícito manda');
  assert.equal(reconcileEnergyRateSource({ energyCostPerKWh: 0.2 }, { energyCostPerKWh: 0.3, energyRateSource: 'nuevo' as never }, { energyRateSource: 'nuevo' as never }).energyRateSource, undefined, 'valor desconocido: no se guarda');
  // 7. Propuesta nueva: nace con el precio de referencia y la fila de su tarifa (bloques en SIE-007).
  store.setState({ projects: [], defaultSimulationSettings: { ...DEFAULT_SIMULATION_SETTINGS, defaultDistributor: 'EDESUR', defaultTariffCode: 'BTS1' } } as never);
  store.getState().createNewProject({ name: 'Bloques', distributor: 'EDESUR', tariffCode: 'BTS1' } as never);
  const created = store.getState().projects[0];
  assert.equal(created.rates.netMeteringRegime, 'sie007_2026');
  assert.equal(created.rates.energyRateSource, 'reference');
  assert.deepEqual(created.rates.billingTariff, referenceBillingTariff(store.getState().tariffMatrix, 'EDESUR', 'BTS1'));
  const createdAverage = created.monthlyConsumption.reduce((a, b) => a + b, 0) / 12;
  assert.equal(created.rates.energyCostPerKWh, getReferenceEnergyRateUSD(store.getState().tariffMatrix, 'EDESUR', 'BTS1', createdAverage, resolveAssumptions(created).dopExchangeRate));
  assert.equal(resolveAssumptions(created).energyValuationMethod, 'block_billing');
  // 8. Borrador de IA: referencia → fila guardada; precio de factura → escalar.
  const draftBase = createAIProposalBase(BENCHMARK_PROJECT, DEFAULT_SIMULATION_SETTINGS, 'Santiago');
  const rawDraft = { responseKind: 'proposal', assistantMessage: 'ok', clientName: 'Cliente', monthlyConsumptionKWh: Array(12).fill(1000), consumptionSource: 'invoice', distributor: 'EDESUR', tariffCode: 'BTS-1', dopExchangeRate: 60, confidenceScore: 90 };
  const refDraft = normalizeProposalDraft({ ...rawDraft, energyCostPerKWhDOP: null, energyRateSource: 'reference', panels: [], inverters: [], batteries: [] }, []);
  const aiReference = prepareProposalDraftProject(draftBase, refDraft, DEFAULT_RD_TARIFF_MATRIX, { isNew: true });
  assert.equal(aiReference.rates.energyRateSource, 'reference');
  assert.deepEqual(aiReference.rates.billingTariff, edesurBts1);
  assert.equal(resolveAssumptions(aiReference).energyValuationMethod, 'block_billing');
  const invoiceDraft = normalizeProposalDraft({ ...rawDraft, energyCostPerKWhDOP: 12.5, panels: [], inverters: [], batteries: [] }, []);
  const aiInvoice = prepareProposalDraftProject(draftBase, invoiceDraft, DEFAULT_RD_TARIFF_MATRIX, { isNew: true });
  assert.equal(aiInvoice.rates.energyRateSource, 'invoice');
  assert.equal(resolveAssumptions(aiInvoice).energyValuationMethod, 'flat_rate');
  // 10. Revisión (segunda tanda).
  // 10.1 Procedencia inválida o null junto con un precio nuevo: cuenta como ausente y el precio tecleado es manual.
  for (const bad of [null, 'nuevo', 7]) {
    const edited = reconcileEnergyRateSource({ energyCostPerKWh: 0.2, energyRateSource: 'reference' }, { energyCostPerKWh: 0.3, energyRateSource: bad as never }, { energyCostPerKWh: 0.3, energyRateSource: bad });
    assert.equal(edited.energyRateSource, 'manual', `procedencia ${String(bad)} con precio nuevo`);
    const untouched = reconcileEnergyRateSource({ energyCostPerKWh: 0.2, energyRateSource: 'reference' }, { energyCostPerKWh: 0.2, energyRateSource: bad as never }, { energyRateSource: bad });
    assert.equal(untouched.energyRateSource, 'reference', `procedencia ${String(bad)} sin precio: se conserva la anterior`);
  }
  // 10.3 Sin redondeo prematuro: umbrales de 701 kWh y del cargo fijo, y conservación del crédito.
  close(bill(700.96).energyChargeDOP, 7225 + 0.96 * 13.09, '700.96 kWh: escalonado (no llega a 701)');
  close(bill(700.4).energyChargeDOP, 7225 + 0.4 * 13.09, '700.4 kWh: escalonado');
  close(bill(701).energyChargeDOP, 701 * 13.09, '701 kWh: todo al 4.º rango');
  const netTier = (net: number) => calculateMonthlyBill({ tariff: edesurBts1, withdrawnKWh: net, fixedChargeTierBasis: 'net' }).fixedChargeDOP;
  close(netTier(100.04), 128.59, 'neto 100.04 kWh: rango ≥101 (pasa de 100)');
  close(netTier(100), 42.1, 'neto 100 kWh: rango 0–100');
  close(netTier(101), 128.59, 'neto 101 kWh: rango ≥101');
  close(calculateMonthlyBill({ tariff: edesurBts1, withdrawnKWh: 800.96, injectedKWh: 100 }).energyChargeDOP, 7225 + 0.96 * 13.09, 'neto 700.96 tras netear: escalonado');
  {
    const fractional = Array.from({ length: 12 }, (_, i) => ({ withdrawnKWh: 150.37 + i * 13.11, injectedKWh: i % 3 === 0 ? 240.29 : 101.07 }));
    const y = calculateBillingYear(edesurBts1, fractional);
    let credit = 0;
    y.months.forEach((m, i) => {
      assert.ok(Math.abs(m.creditInKWh - credit) < 1e-9, `mes ${i}: entra el crédito arrastrado sin redondear`);
      const surplus = Math.max(0, m.injectedKWh - m.withdrawnKWh);
      assert.ok(Math.abs(m.creditCarriedKWh - (m.creditInKWh - m.creditAppliedKWh + surplus)) < 1e-9, `mes ${i}: crédito conservado`);
      assert.ok(Math.abs(m.netKWh - Math.max(0, m.withdrawnKWh - m.injectedKWh - m.creditInKWh)) < 1e-9, `mes ${i}: neto sin redondear`);
      credit = m.creditCarriedKWh;
    });
    const totalIn = fractional.reduce((t, m) => t + m.injectedKWh, 0);
    const used = y.months.reduce((t, m) => t + Math.min(m.withdrawnKWh, m.injectedKWh) + m.creditAppliedKWh, 0);
    assert.ok(Math.abs(totalIn - used - y.settlement.creditKWh) < 1e-6, 'lo inyectado = lo neteado + el remanente liquidado');
  }
  // 10.4 Meses con ahorro negativo (consumo 0 o inyección alta): la suma anual y las métricas siguen siendo finitas.
  for (const mode of MODES) {
    const zeroMonths = calculateProjectFinancialSummary(project(blockRates(), [0, 0, 0, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000], { panelCount: 9 }), mode);
    assert.ok(zeroMonths.monthlyBreakdown.slice(0, 3).every((m) => m.savingsUSD < 0), `${mode}: sin consumo, el cargo fijo y el de red dan ahorro negativo`);
    assert.equal(zeroMonths.year1SavingsUSD, r2(zeroMonths.monthlyBreakdown.reduce((t, m) => t + m.savingsUSD, 0)), 'la suma anual incluye los meses negativos');
    for (const key of ['year1SavingsUSD', 'paybackYears', 'irrPct', 'npvUSD', 'roi25YrPct', 'total25YearSavingsUSD'] as const) assert.ok(Number.isFinite(zeroMonths[key]), `${mode} ${key} finito`);
    const idle = calculateProjectFinancialSummary(project(blockRates(), 0, { panelCount: 9 }), mode);
    assert.ok(idle.year1SavingsUSD <= 0, 'sin consumo en todo el año: ahorro ≤ 0');
    for (const key of ['year1SavingsUSD', 'paybackYears', 'irrPct', 'npvUSD', 'roi25YrPct'] as const) assert.ok(Number.isFinite(idle[key]), `${mode} sin consumo: ${key} finito`);
  }
  // 10.5 Distribuidora con el mismo criterio que el código; contigüidad impresa inclusiva; energía a precio 0 no es una fila válida.
  assert.equal(resolveEnergyValuationMethod(blockRates({ distributor: ' edesur ' as never })), 'block_billing', 'distribuidora en minúsculas o con espacios');
  // Tercera tanda: también límites compartidos (0–200, 200–…), que acepta el escáner de resoluciones y `averageBlockEnergyRateDOP`.
  const sharedLimits = { ...edesurBts1, energyBlocks: [{ fromKWh: 0, toKWh: 200, rateDOP: 6.05 }, { fromKWh: 200, toKWh: 300, rateDOP: 8.59 }, { fromKWh: 300, toKWh: 700, rateDOP: 12.89 }, { fromKWh: 700, toKWh: null, rateDOP: 13.09 }], fixedChargeTiers: [{ fromKWh: 0, toKWh: 100, chargeDOP: 42.1 }, { fromKWh: 100, toKWh: null, chargeDOP: 128.59 }] };
  assert.equal(isValidBillingTariff(sharedLimits), true, 'límites compartidos: fila válida, no cae al escalar');
  close(calculateMonthlyBill({ tariff: sharedLimits, withdrawnKWh: 250 }).totalDOP, 1639.5 + 128.59, 'límites compartidos: mismo importe que los impresos');
  close(fixedChargeDOP(sharedLimits, 100), 42.1, 'límites compartidos: 100 kWh en el primer rango');
  assert.equal(isValidBillingTariff({ ...edesurBts1, energyBlocks: [{ fromKWh: 0, toKWh: 200, rateDOP: 6 }, { fromKWh: 250, toKWh: null, rateDOP: 8 }] }), false, 'hueco entre tramos');
  assert.equal(isValidBillingTariff({ ...edesurBts1, energyBlocks: [{ fromKWh: 0, toKWh: null, rateDOP: 0 }] }), false, 'energía a 0 RD$: dato faltante, no una tarifa');
  assert.equal(isValidBillingTariff({ ...edesurBts1, fixedChargeTiers: [{ fromKWh: 0, toKWh: 100, chargeDOP: 0 }, { fromKWh: 101, toKWh: null, chargeDOP: 128.59 }] }), true, 'cargo fijo 0 en un rango: válido');
  // 10.6 Los supuestos tipados leen distribuidora, código y conexión solo desde rates.
  assert.equal(resolveAssumptions({ rates: { ...blockRates(), gridConnection: 'off_grid', isZeroExport: true } }).energyValuationMethod, 'flat_rate', 'aislado detectado desde rates');
  assert.equal(resolveAssumptions({ rates: { ...blockRates(), gridConnection: 'zero_export', isZeroExport: true } }).energyValuationMethod, 'block_billing');
  // 10.8 Borrador de IA: precio explícito manda con su procedencia; sin precio sobre una propuesta existente no toca nada salvo cambio de tarifa.
  {
    const templateManual = { ...draftBase, rates: { ...draftBase.rates, energyCostPerKWh: 0.5, energyRateSource: 'manual' as const } };
    const fresh = prepareProposalDraftProject(templateManual, refDraft, DEFAULT_RD_TARIFF_MATRIX, { isNew: true });
    assert.equal(fresh.rates.energyRateSource, 'reference', '(a) nuevo: no hereda ni compara con la plantilla');
    const freshNoPrice = prepareProposalDraftProject(templateManual, { ...refDraft, tariffCode: 'XYZ', energyRateSource: undefined }, DEFAULT_RD_TARIFF_MATRIX, { isNew: true });
    assert.equal(freshNoPrice.rates.energyRateSource, undefined, '(a) nuevo sin precio ni referencia: sin procedencia heredada');
    const mixedDraft = { ...refDraft, energyCostPerKWhDOP: 20 };
    const mixed = prepareProposalDraftProject(draftBase, mixedDraft, DEFAULT_RD_TARIFF_MATRIX, { isNew: true });
    assert.equal(mixed.rates.energyRateSource, 'reference', '(b) referencia');
    assert.equal(mixed.rates.energyCostPerKWh, getReferenceEnergyRateUSD(DEFAULT_RD_TARIFF_MATRIX, 'EDESUR', 'BTS1', 1000, 60), '(b) con referencia, el escalar es el de la referencia (coherente con la fila)');
    const existingManual = { ...project({ netMeteringRegime: 'sie007_2026', energyRateSource: 'manual', energyCostPerKWh: 0.31 }), monthlyConsumption: Array(12).fill(1000) };
    const noPriceDraft = { ...invoiceDraft, energyCostPerKWhDOP: undefined, energyCostPerKWhUSD: undefined, energyRateSource: undefined };
    const kept = prepareProposalDraftProject(existingManual, noPriceDraft, DEFAULT_RD_TARIFF_MATRIX, { isNew: false });
    assert.deepEqual([kept.rates.energyCostPerKWh, kept.rates.energyRateSource], [0.31, 'manual'], '(c) sin precio y misma tarifa: no se toca');
    const switched = prepareProposalDraftProject(existingManual, { ...noPriceDraft, tariffCode: 'BTS2' }, DEFAULT_RD_TARIFF_MATRIX, { isNew: false });
    assert.equal(switched.rates.energyRateSource, 'reference', '(c) sin precio con cambio de tarifa: referencia de la nueva');
    assert.equal(switched.rates.billingTariff?.tariffCode, 'BTS2');
    const usdDraft = { ...noPriceDraft, energyCostPerKWhUSD: 0.27 };
    assert.equal(prepareProposalDraftProject(existingManual, usdDraft, DEFAULT_RD_TARIFF_MATRIX, { isNew: false }).rates.energyRateSource, 'manual', 'precio en USD sin procedencia: manual');
    assert.equal(prepareProposalDraftProject(existingManual, invoiceDraft, DEFAULT_RD_TARIFF_MATRIX, { isNew: false }).rates.energyRateSource, 'invoice', 'precio de factura');
  }
  // 10.9 Propuesta nueva sin matriz cargada: respaldo de la matriz de fábrica.
  store.setState({ projects: [], tariffMatrix: undefined } as never);
  store.getState().createNewProject({ name: 'Sin matriz', distributor: 'EDENORTE', tariffCode: 'BTS1' } as never);
  assert.deepEqual(store.getState().projects[0].rates.billingTariff, referenceBillingTariff(DEFAULT_RD_TARIFF_MATRIX, 'EDENORTE', 'BTS1'), 'respaldo de fábrica');
  assert.equal(store.getState().projects[0].rates.energyRateSource, 'reference');
  store.setState({ tariffMatrix: DEFAULT_RD_TARIFF_MATRIX } as never);
  // 10.10 Dock: «Tarifa oficial aplicada» sale de la procedencia en SIE-007, no de la igualdad numérica.
  const refPrice = getReferenceEnergyRateUSD(DEFAULT_RD_TARIFF_MATRIX, 'EDESUR', 'BTS1', 1000, 60);
  assert.equal(isReferenceApplied({ ...blockRates(), energyCostPerKWh: 0.111 }, refPrice), true, 'referencia activa aunque cambie el consumo medio');
  assert.equal(isReferenceApplied({ ...blockRates({ energyRateSource: 'manual' }), energyCostPerKWh: refPrice }, refPrice), false, 'manual que coincide por casualidad: no aplicada');
  assert.equal(isReferenceApplied({ ...blockRates({ billingTariff: undefined }), energyCostPerKWh: refPrice }, refPrice), false, 'sin fila: no aplicada');
  assert.equal(isReferenceApplied({ distributor: 'EDESUR', tariffCode: 'BTS1', energyCostPerKWh: refPrice }, refPrice), true, 'régimen anterior: igualdad numérica, como antes');
  assert.equal(isReferenceApplied({ distributor: 'EDESUR', tariffCode: 'BTS1', energyCostPerKWh: 0.3 }, refPrice), false);
  // 10.11 Tasa no válida: nunca 1:1; se usa la tasa por defecto compartida.
  {
    const p = project(blockRates());
    const run = (dopPerUSD: number) => calculateMonthlySolarProduction(p.client.province, p.specs, p.monthlyConsumption, 0.218, 25, undefined, 'BTS1', 'grid_export', 'legacy', { usdPerKWh: 3.78 / 60 }, { tariff: edesurBts1, dopPerUSD, gridUseChargeDOPPerKWh: 3.78, settlementDOPPerKWh: 0 });
    assert.deepEqual(run(Number.NaN), run(60), 'tasa NaN → 60 (DEFAULT_DOP_RATE), no 1');
  }
  // 11. Revisión (tercera tanda).
  {
    const existing = (rates: Partial<UtilityRates>) => ({ ...project({ netMeteringRegime: 'sie007_2026', ...rates }), monthlyConsumption: Array(12).fill(1000) });
    const noPrice = { ...invoiceDraft, energyCostPerKWhDOP: undefined, energyCostPerKWhUSD: undefined, energyRateSource: undefined };
    // 11.1 Misma tarifa escrita de otra forma (distribuidora en minúsculas, código con guion): no se pisa el precio manual.
    const manual = existing({ energyRateSource: 'manual', energyCostPerKWh: 0.31 });
    const spelled = prepareProposalDraftProject(manual, { ...noPrice, distributor: 'edesur' as never, tariffCode: 'BTS-1' }, DEFAULT_RD_TARIFF_MATRIX, { isNew: false });
    assert.deepEqual([spelled.rates.energyCostPerKWh, spelled.rates.energyRateSource], [0.31, 'manual'], 'misma tarifa normalizada: sin cambio');
    const hyphen = prepareProposalDraftProject(manual, { ...noPrice, distributor: 'EDESUR', tariffCode: 'BTS-1' }, DEFAULT_RD_TARIFF_MATRIX, { isNew: false });
    assert.deepEqual([hyphen.rates.energyCostPerKWh, hyphen.rates.energyRateSource], [0.31, 'manual'], 'BTS-1 resuelto a BTS1: misma tarifa, sin cambio');
    // 11.2a De referencia a precio explícito: la fila se limpia.
    const referenced = existing(blockRates());
    const toInvoice = prepareProposalDraftProject(referenced, invoiceDraft, DEFAULT_RD_TARIFF_MATRIX, { isNew: false });
    assert.equal(toInvoice.rates.energyRateSource, 'invoice');
    assert.equal(toInvoice.rates.billingTariff, undefined, 'precio de factura: sin fila de referencia pegada');
    // 11.2b Cambio a una tarifa que no está en la matriz, sin precio: el escalar queda como dato sin procedencia ni fila.
    const unknown = prepareProposalDraftProject(referenced, { ...noPrice, tariffCode: 'XYZ' }, DEFAULT_RD_TARIFF_MATRIX, { isNew: false });
    assert.equal(unknown.rates.energyCostPerKWh, referenced.rates.energyCostPerKWh, 'el escalar se conserva');
    assert.equal(unknown.rates.energyRateSource, undefined, 'sin procedencia');
    assert.equal(unknown.rates.billingTariff, undefined, 'sin la fila de la tarifa anterior');
    assert.equal(resolveAssumptions(unknown).energyValuationMethod, 'flat_rate');
  }
  // 11.3 Matriz activa vacía (sin pliegos): respaldo de fábrica también.
  store.setState({ projects: [], tariffMatrix: {} } as never);
  store.getState().createNewProject({ name: 'Matriz vacía', distributor: 'EDESUR', tariffCode: 'BTS1' } as never);
  assert.deepEqual(store.getState().projects[0].rates.billingTariff, edesurBts1, 'matriz {}: respaldo de fábrica');
  store.setState({ projects: [], tariffMatrix: { ...DEFAULT_RD_TARIFF_MATRIX, schedules: {} } } as never);
  store.getState().createNewProject({ name: 'Sin pliegos', distributor: 'EDESUR', tariffCode: 'BTS1' } as never);
  assert.deepEqual(store.getState().projects[0].rates.billingTariff, edesurBts1, 'schedules vacío: respaldo de fábrica');
  store.setState({ tariffMatrix: DEFAULT_RD_TARIFF_MATRIX } as never);
  // 9. Ejemplo del informe: EDESUR BTS-1, 1,000 kWh/mes, sistema que cubre ~100 %.
  const coverage100 = (rates: Partial<UtilityRates>) => calculateProjectFinancialSummary(project(rates, 1000, { panelCount: 12 }), 'legacy');
  const legacyEx = coverage100({});
  const flatEx = coverage100({ netMeteringRegime: 'sie007_2026' });
  const blockEx = coverage100(blockRates());
  assert.ok(legacyEx.energyCoveragePct >= 95 && legacyEx.energyCoveragePct <= 110, `cobertura ${legacyEx.energyCoveragePct}`);
  console.log(JSON.stringify({
    coveragePct: legacyEx.energyCoveragePct,
    annualProductionKWh: legacyEx.annualProductionKWh,
    legacy_retention: { year1SavingsUSD: legacyEx.year1SavingsUSD, paybackYears: legacyEx.paybackYears, irrPct: legacyEx.irrPct, npvUSD: legacyEx.npvUSD },
    sie007_flat: { year1SavingsUSD: flatEx.year1SavingsUSD, paybackYears: flatEx.paybackYears, irrPct: flatEx.irrPct, npvUSD: flatEx.npvUSD },
    sie007_blocks: { year1SavingsUSD: blockEx.year1SavingsUSD, paybackYears: blockEx.paybackYears, irrPct: blockEx.irrPct, npvUSD: blockEx.npvUSD, january: blockEx.monthlyBreakdown[0], settlementKWh: blockEx.annualCreditSettlementKWh },
  }, null, 1));
});

await section('TariffBlocks701', async () => {
  /** Fase 1 del plan tarifario. */
  const m = DEFAULT_RD_TARIFF_MATRIX;
  const aiContext = { province: 'Santiago', tariffReference: buildAITariffContext(DEFAULT_RD_TARIFF_MATRIX) };
  // ── 1c. Desde 701 kWh, en BTS-1 y BTS-2 todos los kWh van al 4.º rango (SIE-121, art. 4.d) ─────────
  const ref = (d: string, code: string, kWh: number) => getReferenceEnergyRateUSD(m, d, code, kWh, 60);
  const round3 = (n: number) => Math.round(n * 1000) / 1000;
  assert.equal(ref('EDESUR', 'BTS1', 150), round3(6.05 / 60));
  assert.equal(ref('EDESUR', 'BTS1', 250), round3(((200 * 6.05 + 50 * 8.59) / 250) / 60));
  assert.equal(ref('EDESUR', 'BTS1', 700), round3(((200 * 6.05 + 100 * 8.59 + 400 * 12.89) / 700) / 60), '700 kWh sigue escalonado');
  assert.equal(ref('EDESUR', 'BTS1', 701), round3(13.09 / 60), '701 kWh: todo al 4.º rango');
  assert.equal(ref('EDESUR', 'BTS1', 1000), round3(13.09 / 60));
  assert.equal(ref('EDENORTE', 'BTS1', 1000), round3(14.04 / 60));
  assert.equal(ref('EDENORTE', 'BTS2', 800), round3(14.38 / 60), 'BTS-2 también');
  assert.equal(ref('EDESUR', 'BTD', 3000), round3(9.02 / 60));
  const blocks = [{ fromKWh: 0, toKWh: 200, rateDOP: 6 }, { fromKWh: 201, toKWh: 300, rateDOP: 8 }, { fromKWh: 301, toKWh: 700, rateDOP: 12 }, { fromKWh: 701, toKWh: null, rateDOP: 13 }];
  assert.equal(averageBlockEnergyRateDOP(blocks, 1000, 'BTS1'), 13);
  assert.equal(averageBlockEnergyRateDOP(blocks, 1000, 'BTS-2'), 13);
  assert.equal(averageBlockEnergyRateDOP(blocks, 1000, 'VMT1'), (200 * 6 + 100 * 8 + 400 * 12 + 300 * 13) / 1000, 'Otras tarifas por bloques siguen escalonadas');
  assert.equal(averageBlockEnergyRateDOP(blocks, 0, 'BTS1'), undefined);
  // 701 kWh o mayor: el tramo 700–701 sigue escalonado y 701 exacto va todo al 4.º rango.
  assert.equal(averageBlockEnergyRateDOP(blocks, 700.4, 'BTS1'), (200 * 6 + 100 * 8 + 400 * 12 + 0.4 * 13) / 700.4, '700.4 kWh sigue escalonado');
  assert.equal(averageBlockEnergyRateDOP(blocks, 700, 'BTS1'), (200 * 6 + 100 * 8 + 400 * 12) / 700);
  assert.equal(averageBlockEnergyRateDOP(blocks, 701, 'BTS1'), 13, '701 kWh: todo al 4.º rango');
  assert.equal(averageBlockEnergyRateDOP(blocks, 701.2, 'BTS1'), 13);
  // Bloques malformados: nunca NaN.
  assert.equal(averageBlockEnergyRateDOP([{ fromKWh: 0, toKWh: undefined as never, rateDOP: 6 }], 100, 'BTS1'), undefined, 'toKWh indefinido');
  assert.equal(averageBlockEnergyRateDOP([{ fromKWh: 0, toKWh: Number.NaN, rateDOP: 6 }], 100, 'BTS1'), undefined, 'toKWh NaN');
  assert.equal(averageBlockEnergyRateDOP([{ fromKWh: Number.NaN, toKWh: null, rateDOP: 6 }], 100, 'BTS1'), undefined, 'fromKWh NaN');
  assert.equal(averageBlockEnergyRateDOP([{ fromKWh: undefined as never, toKWh: 200, rateDOP: 6 }, { fromKWh: 201, toKWh: null, rateDOP: 8 }], 100), undefined, 'fromKWh indefinido');
  assert.equal(averageBlockEnergyRateDOP([{ fromKWh: 0, toKWh: null, rateDOP: Number.NaN }], 100, 'BTS1'), undefined);
  const highDraft = normalizeProposalDraft({ clientName: 'Cliente', distributor: 'EDESUR', tariffCode: 'BTS1', monthlyConsumptionKWh: Array(12).fill(1000), panels: [], inverters: [] }, [], aiContext as never) as any;
  assert.equal(highDraft.energyCostPerKWhDOP, 13.09, 'El borrador de IA usa la misma regla');
});

await section('TariffCodeNormalization', async () => {
  /** Fase 1 del plan tarifario. */
  // ── 1a. Un solo normalizador de códigos de tarifa ────────────────────────────────────────────────
  for (const [raw, expected] of [
    ['BTS-1', 'BTS1'], ['BTS 1', 'BTS1'], ['bts1', 'BTS1'], [' bts_1 ', 'BTS1'], ['BTS–2', 'BTS2'], ['MTD-1', 'MTD1'], ['mtd 2', 'MTD2'], ['btd', 'BTD'],
    ['RBT1', 'RBT-1'], ['rbt 2', 'RBT-2'], ['ESTRBT2', 'ESTRBT-2'], ['RMT1', 'RMT-1'], ['RBT-1', 'RBT-1'], ['', ''],
  ] as const) assert.equal(normalizeTariffCode(raw), expected, `normalizeTariffCode(${JSON.stringify(raw)})`);
  assert.equal(normalizeTariffCode(undefined), '');
  // Tipo de cargo: un solo precio, con cargo de potencia o sin clasificar.
  for (const [d, code] of [['EDESUR', 'BTS1'], ['EDESUR', 'BTS-2'], ['CEPM', 'RBT-1'], ['CEPM', 'BTS1'], ['CEPM', 'BTS-2']] as const) assert.equal(tariffChargeKind(d, code), 'single_price', `${d}/${code}`);
  for (const [d, code] of [['EDESUR', 'BTD'], ['EDESUR', 'BTH'], ['EDESUR', 'MTD1'], ['EDESUR', 'MTH'], ['CEPM', 'RBT-2'], ['CEPM', 'BTD']] as const) assert.equal(tariffChargeKind(d, code), 'demand', `${d}/${code}`);
  assert.equal(tariffChargeKind('CEPM', 'RMT-1'), 'unknown');
  assert.equal(tariffChargeKind('EDESUR', ''), 'unknown');
  assert.equal(resolveAITariffSelection(DEFAULT_RD_TARIFF_MATRIX, 'EDENORTE', 'BTS-1')?.code, 'BTS1');
  assert.equal(resolveAITariffSelection(DEFAULT_RD_TARIFF_MATRIX, 'EDESUR', 'MTD-1')?.code, 'MTD1');
  assert.equal(resolveAITariffSelection(DEFAULT_RD_TARIFF_MATRIX, 'CEPM', 'RBT1')?.code, 'RBT-1');
  assert.equal(resolveAITariffSelection(DEFAULT_RD_TARIFF_MATRIX, 'CEPM', 'BTS-1')?.code, 'RBT-1');
  assert.equal(resolveAITariffSelection(DEFAULT_RD_TARIFF_MATRIX, 'EDESUR', 'XYZ'), null, 'Un código desconocido sigue sin resolverse');
  assert.equal(getReferenceEnergyRateUSD(DEFAULT_RD_TARIFF_MATRIX, 'EDENORTE', 'BTS-1', 250, 60), getReferenceEnergyRateUSD(DEFAULT_RD_TARIFF_MATRIX, 'EDENORTE', 'BTS1', 250, 60));
  assert.equal(getReferenceEnergyRateUSD(DEFAULT_RD_TARIFF_MATRIX, 'CEPM', 'rbt 2', 900, 60), getReferenceEnergyRateUSD(DEFAULT_RD_TARIFF_MATRIX, 'CEPM', 'RBT-2', 900, 60));
  assert.equal(getTariffDisplayName('EDENORTE', 'BTS-1'), getTariffDisplayName('EDENORTE', 'BTS1'));
  assert.equal(getTariffDisplayName('CEPM', 'RBT1'), 'RBT-1 (Baja Tensión Regular)');
  assert.equal(mapTariffCodeOnDistributorChange('EDESUR', 'CEPM', 'BTS-1'), 'RBT-1');
  assert.equal(validateAssistantEdits([{ section: 'rates', field: 'tariffCode', value: 'bts-1' }], 'project')[0].value, 'BTS1', 'El asistente guarda el código canónico');
  for (const bad of ['---', '   ', '', null, 123] as unknown[]) assert.throws(() => validateAssistantEdits([{ section: 'rates', field: 'tariffCode', value: bad as string }], 'project'), /código de tarifa|requiere texto/i, `tariffCode ${JSON.stringify(bad)} se rechaza`);
  assert.equal(mapTariffCodeOnDistributorChange('CEPM', 'EDESUR', 'RBT2'), 'BTD');
  // El aviso falso «La tarifa BTS-1 de EDENORTE no se pudo confirmar» desaparece y se usa la referencia por bloques.
  const aiContext = { province: 'Santiago', tariffReference: buildAITariffContext(DEFAULT_RD_TARIFF_MATRIX) };
  const draft = normalizeProposalDraft({ clientName: 'Cliente', distributor: 'edenorte', tariffCode: 'BTS-1', monthlyConsumptionKWh: Array(12).fill(250), panels: [], inverters: [] }, [], aiContext as never) as any;
  assert.equal(draft.tariffCode, 'BTS1');
  assert.ok(!draft.validationIssues.some((issue: any) => issue.code === 'unknown_tariff'), JSON.stringify(draft.validationIssues));
  assert.equal(draft.energyRateSource, 'reference');
  const [first, second] = DEFAULT_RD_TARIFF_MATRIX.schedules.EDENORTE.tariffs.BTS1.blocks!;
  assert.equal(Math.round(draft.energyCostPerKWhDOP * 1000) / 1000, Math.round(((200 * first.rateDOP + 50 * second.rateDOP) / 250) * 1000) / 1000);
  const cepmDraft = normalizeProposalDraft({ clientName: 'Cliente', distributor: 'CEPM', tariffCode: 'RBT1', monthlyConsumptionKWh: Array(12).fill(500), panels: [], inverters: [] }, [], aiContext as never) as any;
  assert.equal(cepmDraft.tariffCode, 'RBT-1');
  assert.ok(!cepmDraft.validationIssues.some((issue: any) => issue.code === 'unknown_tariff'));
  const unknownDraft = normalizeProposalDraft({ clientName: 'Cliente', distributor: 'EDESUR', tariffCode: 'XYZ', monthlyConsumptionKWh: Array(12).fill(500), panels: [], inverters: [] }, [], aiContext as never) as any;
  assert.ok(unknownDraft.validationIssues.some((issue: any) => issue.code === 'unknown_tariff'), 'Un código realmente desconocido sigue avisando');
});

// Tarifas SIE por distribuidora y nomenclatura CEPM frente a las EDE: opciones, nombres, mapeo al cambiar de
// distribuidora, costo de referencia en USD y resolución vigente.
await section('TariffEngine', async () => {
  const values = (distributor: string) => getDistributorTariffOptions(distributor).map((o) => o.value);
  const cepm = values('CEPM'), ede = values('EDEESTE');
  assert.ok(cepm.length >= 4, 'CEPM tiene al menos 4 opciones');
  for (const code of ['RBT-1', 'RBT-2', 'ESTRBT-2', 'RMT-1']) assert.ok(cepm.includes(code), `CEPM incluye ${code}`);
  assert.ok(!cepm.includes('BTS1'), 'CEPM no lista BTS1');
  for (const code of ['BTS1', 'BTS2', 'BTD']) assert.ok(ede.includes(code), `EDEESTE incluye ${code}`);
  assert.ok(!ede.includes('RBT-1'), 'EDEESTE no lista RBT-1');
  // Nombres legibles: el BTS1 heredado de CEPM se muestra como RBT-1.
  for (const [distributor, code, shown] of [['CEPM', 'RBT-1', 'RBT-1'], ['CEPM', 'RBT-2', 'RBT-2'], ['CEPM', 'BTS1', 'RBT-1'], ['EDEESTE', 'BTS1', 'BTS1']]) {
    assert.ok(getTariffDisplayName(distributor, code).includes(shown), `${distributor} ${code} → ${shown}`);
  }
  table(([from, to, code]: readonly [string, string, string]) => mapTariffCodeOnDistributorChange(from, to, code), [
    [['EDEESTE', 'CEPM', 'BTS1'], 'RBT-1'], [['EDEESTE', 'CEPM', 'BTD'], 'RBT-2'], [['EDEESTE', 'CEPM', 'MTD1'], 'RMT-1'],
    [['CEPM', 'EDESUR', 'RBT-1'], 'BTS2'], [['CEPM', 'EDENORTE', 'RBT-2'], 'BTD'],
  ], 'mapeo al cambiar de distribuidora');
  // Costo de referencia a 60 DOP/USD: RBT-1 ≈ 22.90/60, RBT-2 ≈ 14.00/60 (SIE-147-2026-TF); el BTS1 heredado resuelve a RBT-1.
  const rate = (distributor: string, code: string) => getReferenceEnergyRateUSD(DEFAULT_RD_TARIFF_MATRIX, distributor, code, 900, 60.0);
  assert.ok(Math.abs(rate('CEPM', 'RBT-1') - 0.382) < 0.005);
  assert.ok(Math.abs(rate('CEPM', 'RBT-2') - 0.233) < 0.005);
  assert.ok(Math.abs(rate('CEPM', 'BTS1') - 0.382) < 0.005);
  // EDEESTE bajo la resolución SIE-121-2026-TF (octubre-diciembre 2026): BTS2 ≈ 0.220 USD/kWh.
  assert.equal(DEFAULT_RD_TARIFF_MATRIX.resolutionCode, 'SIE-121-2026-TF');
  const bts2 = rate('EDEESTE', 'BTS2');
  assert.ok(bts2 > 0.20 && bts2 < 0.25, `EDEESTE BTS2 ${bts2}`);
});

await section('TariffMatrixSIE121', async () => {
  /** Fase 1 del plan tarifario. */
  // ── 1b. Matriz de fábrica: SIE-121-2026-TF (EDE, oct-dic 2026, art. 2) y SIE-147-2026-TF (CEPM, sep 2026) ──
  const m = DEFAULT_RD_TARIFF_MATRIX;
  assert.equal(m.resolutionCode, 'SIE-121-2026-TF');
  assert.equal(m.effectiveDate, '2026-10-01');
  assert.ok(m.notes?.includes('octubre-diciembre 2026') && m.notes.includes('SIE-147-2026-TF'));
  type Row = { fixed: [number, number] | number; energy: number[] | number; demand?: number; hfp?: number; hp?: number };
  const SIE121: Record<string, Record<string, Row>> = {
    EDESUR: {
      BTS1: { fixed: [42.10, 128.59], energy: [6.05, 8.59, 12.89, 13.09] }, BTS2: { fixed: 128.96, energy: [8.62, 10.93, 13.26, 13.43] },
      BTD: { fixed: 210.15, energy: 9.02, demand: 1189.16 }, BTH: { fixed: 210.15, energy: 8.92, hfp: 357.24, hp: 1579.29 },
      MTD1: { fixed: 211.68, energy: 9.13, demand: 575.21 }, MTD2: { fixed: 211.68, energy: 8.75, demand: 448.41 }, MTH: { fixed: 211.68, energy: 8.64, hfp: 122.73, hp: 1025.25 },
    },
    EDENORTE: {
      BTS1: { fixed: [40.33, 126.81], energy: [5.97, 8.51, 13.83, 14.04] }, BTS2: { fixed: 127.18, energy: [9.57, 11.88, 14.22, 14.38] },
      BTD: { fixed: 207.14, energy: 9.83, demand: 1310.10 }, BTH: { fixed: 207.14, energy: 9.74, hfp: 393.45, hp: 1714.50 },
      MTD1: { fixed: 211.19, energy: 9.89, demand: 673.63 }, MTD2: { fixed: 211.19, energy: 9.52, demand: 546.82 }, MTH: { fixed: 211.19, energy: 9.42, hfp: 142.59, hp: 1131.61 },
    },
    EDEESTE: {
      BTS1: { fixed: [41.34, 127.83], energy: [6.17, 8.71, 13.04, 13.26] }, BTS2: { fixed: 128.20, energy: [8.79, 11.10, 13.43, 13.59] },
      BTD: { fixed: 208.78, energy: 9.07, demand: 1280.88 }, BTH: { fixed: 208.78, energy: 8.98, hfp: 376.09, hp: 1684.59 },
      MTD1: { fixed: 210.29, energy: 9.19, demand: 677.21 }, MTD2: { fixed: 210.29, energy: 8.81, demand: 550.40 }, MTH: { fixed: 210.29, energy: 8.70, hfp: 160.56, hp: 1142.36 },
    },
  };
  for (const [distributor, rows] of Object.entries(SIE121)) {
    const tariffs = m.schedules[distributor as 'EDESUR'].tariffs;
    assert.deepEqual(Object.keys(tariffs).sort(), Object.keys(rows).sort(), `${distributor}: mismas filas`);
    for (const [code, row] of Object.entries(rows)) {
      const t = tariffs[code];
      const label = `${distributor}/${code}`;
      assert.equal(t.code, code);
      assert.equal(t.currency, 'DOP');
      assert.equal(t.source, undefined, `${label}: la procedencia es la de la matriz (SIE-121)`);
      if (Array.isArray(row.fixed)) {
        assert.deepEqual(t.fixedChargeTiersDOP, [{ minKWh: 0, maxKWh: 100, chargeDOP: row.fixed[0] }, { minKWh: 101, maxKWh: null, chargeDOP: row.fixed[1] }], `${label}: cargo fijo por rango`);
        assert.equal(t.fixedChargeDOP, row.fixed[1], `${label}: cargo fijo escalar = rango ≥101 kWh`);
      } else {
        assert.equal(t.fixedChargeDOP, row.fixed, `${label}: cargo fijo`);
        assert.equal(t.fixedChargeTiersDOP, undefined);
      }
      if (Array.isArray(row.energy)) {
        assert.deepEqual(t.blocks, [
          { minKWh: 0, maxKWh: 200, rateDOP: row.energy[0] }, { minKWh: 201, maxKWh: 300, rateDOP: row.energy[1] },
          { minKWh: 301, maxKWh: 700, rateDOP: row.energy[2] }, { minKWh: 701, maxKWh: Infinity, rateDOP: row.energy[3] },
        ], `${label}: bloques`);
        assert.equal(t.baseEnergyRateDOP, row.energy[3], `${label}: tarifa plana = 4.º rango`);
      } else {
        assert.equal(t.baseEnergyRateDOP, row.energy, `${label}: energía`);
        assert.equal(t.blocks, undefined);
      }
      if (row.demand !== undefined) assert.equal(t.demandChargePerKWDOP, row.demand, `${label}: potencia`);
      if (row.hp !== undefined) {
        assert.equal(t.peakDemandChargePerKWDOP, row.hp, `${label}: potencia en punta`);
        assert.equal(t.offPeakDemandChargePerKWDOP, row.hfp, `${label}: potencia fuera de punta`);
        assert.equal(t.demandChargePerKWDOP, row.hp, `${label}: el escalar de potencia sigue siendo el de punta`);
      } else {
        assert.equal(t.peakDemandChargePerKWDOP, undefined);
      }
      assert.equal(t.peakEnergyRateDOP, undefined, `${label}: SIE-121 no publica energía en punta`);
      assert.equal(t.offPeakEnergyRateDOP, undefined);
      assert.equal(t.netMeteringRetentionPct, 25, `${label}: retención histórica intacta (fase 3)`);
    }
  }
  // CEPM: pliego reconocido de septiembre 2026 (SIE-147-2026-TF, art. 1). Cargos fijos y ESTRBT-2 no figuran: quedan marcados.
  const cepm = m.schedules.CEPM.tariffs;
  assert.equal(cepm['RBT-1'].baseEnergyRateDOP, 22.90);
  assert.equal(cepm['RBT-2'].baseEnergyRateDOP, 14.00);
  assert.equal(cepm['RBT-2'].demandChargePerKWDOP, 2251.45);
  assert.equal(cepm['RMT-1'].currency, 'USD');
  assert.equal(cepm['RMT-1'].baseEnergyRateUSD, 0.2789);
  assert.equal(cepm['RMT-1'].demandChargePerKWUSD, undefined, 'SIE-147 no publica potencia para media tensión');
  for (const code of ['RBT-1', 'RBT-2', 'RMT-1']) {
    const source = cepm[code].source!;
    assert.equal(source.resolutionCode, 'SIE-147-2026-TF', code);
    assert.equal(source.effectiveDate, '2026-09-01');
    assert.ok(source.fieldSources && Object.values(source.fieldSources).some((s) => s.resolutionCode !== 'SIE-147-2026-TF'), `${code}: cargos sin fuente marcados`);
  }
  assert.notEqual(cepm['ESTRBT-2'].source?.resolutionCode, 'SIE-147-2026-TF', 'ESTRBT-2 (CEB) no está en SIE-147');
  assert.equal(cepm.BTS1.baseEnergyRateDOP, 22.90);
  assert.equal(cepm.BTD.baseEnergyRateDOP, 14.00);
  assert.equal(cepm.BTD.demandChargePerKWDOP, 2251.45);
  // El contexto IA avisa del periodo y de los cargos sin fuente; no menciona el pliego anterior.
  const lateContext = buildAITariffContext(m, new Date('2027-01-15T00:00:00Z'));
  assert.ok(lateContext.warnings.some((w) => w.includes('SIE-121-2026-TF') && w.includes('octubre-diciembre 2026')), JSON.stringify(lateContext.warnings));
  assert.ok(lateContext.warnings.some((w) => w.includes('CEPM/RBT-1')));
  assert.ok(!buildAITariffContext(m, new Date('2026-11-16T00:00:00Z')).warnings.some((w) => w.includes('SIE-121-2026-TF')), 'Dentro del trimestre no avisa del periodo EDE');
  // La matriz que el usuario u organización ya tienen guardada no cambia: solo cambia la referencia de fábrica.
  const oldStored: GlobalTariffMatrix = JSON.parse(JSON.stringify({
    resolutionCode: 'SIE-176-2025-TF', effectiveDate: '2026-01-01', lastUpdatedAt: '2026-01-01T00:00:00.000Z', publishedBy: 'SIE',
    schedules: Object.fromEntries(Object.entries(m.schedules).map(([d, s]) => [d, { ...s, tariffs: { BTS1: { code: d === 'CEPM' ? 'RBT-1' : 'BTS1', name: 'BTS1', description: '', currency: 'DOP', baseEnergyRateDOP: 11.85, fixedChargeDOP: 127.83, blocks: [{ minKWh: 0, maxKWh: 200, rateDOP: 6.17 }, { minKWh: 201, maxKWh: Infinity, rateDOP: 13.26 }], netMeteringRetentionPct: 25 }, ...(d === 'CEPM' ? { 'RBT-1': { code: 'RBT-1', name: 'RBT-1', description: '', currency: 'DOP', baseEnergyRateDOP: 22.9, fixedChargeDOP: 250, netMeteringRetentionPct: 25 } } : {}) } }])),
  }));
  const restored = normalizeStoredTariffMatrix(oldStored);
  assert.equal(restored.resolutionCode, 'SIE-176-2025-TF');
  assert.equal(restored.schedules.EDESUR.tariffs.BTS1.baseEnergyRateDOP, 11.85);
  assert.equal(restored.schedules.EDESUR.tariffs.BTS1.blocks![1].rateDOP, 13.26);
  const durable: any = JSON.parse(JSON.stringify(serializeSimulationStore({ ...useSimulationStore.getState(), projects: [], tariffMatrix: oldStored })));
  hydrateSimulationStore(durable); // muta el estado recibido (no devuelve uno nuevo)
  assert.equal(durable.tariffMatrix.resolutionCode, 'SIE-176-2025-TF', 'Al abrir la app, la matriz guardada no se sustituye por la de fábrica');
  assert.equal(durable.tariffMatrix.schedules.EDENORTE.tariffs.BTS1.baseEnergyRateDOP, 11.85);
  // La matriz de fábrica sobrevive a JSON (tramos abiertos) sin perder los campos nuevos.
  const factoryRoundTrip = normalizeStoredTariffMatrix(JSON.parse(JSON.stringify(m)));
  assert.deepEqual(factoryRoundTrip.schedules.EDENORTE.tariffs.BTS1.fixedChargeTiersDOP, m.schedules.EDENORTE.tariffs.BTS1.fixedChargeTiersDOP);
  assert.equal(factoryRoundTrip.schedules.EDENORTE.tariffs.BTS1.blocks![3].maxKWh, Infinity);
  assert.equal(factoryRoundTrip.schedules.EDESUR.tariffs.MTH.offPeakDemandChargePerKWDOP, 122.73);
  assert.equal(factoryRoundTrip.schedules.CEPM.tariffs['RMT-1'].baseEnergyRateUSD, 0.2789);
});

await section('TariffPresentation', async () => {
  /**
   * Fase 4 del plan tarifario: la interfaz solo presenta lo que ya calculan `shared/tariffBilling.ts`, `shared/netMetering.ts`
   * y el motor. Estas pruebas fijan la lógica de presentación (método vigente, desglose antes/después, supuestos no
   * verificados) y que el dock la muestre sin inventar reglas.
   */
  const h = React.createElement;
  const noop = () => {};
  const render = (node: React.ReactElement) => renderToStaticMarkup(node);
  const close = (actual: number, expected: number, message: string, tolerance = 0.011) =>
    assert.ok(Math.abs(actual - expected) <= tolerance, `${message}: ${actual} ≠ ${expected}`);
  const specs = migrateLegacySpecs({
    isDetailed: true, pricePerWattUSD: 1.13, panelPowerW: 600, panelCount: 4, autoCalculatePanels: false, panelBrandModel: 'Panel (600W)',
    inverterPowerKW: 5, inverterCount: 1, inverterBrandModel: 'Inversor (5 kW)', hasBattery: false, batteryCapacityKWh: 0, batteryCount: 0,
    dopExchangeRate: 60, saleMarginMultiplier: 1.25, panelUnitPriceUSD: 100, inverterUnitPriceUSD: 1500, batteryUnitPriceUSD: 2000,
    installationUnitPriceUSD: 170, systemLosses: 14, annualDegradation: 0.5, batteryDOD: 90,
  } as LegacyProjectSpecs);
  const referencePatch = referenceRatesPatch({ matrix: DEFAULT_RD_TARIFF_MATRIX, avgMonthlyConsumption: 250, dopExchangeRate: 60 }, 'EDESUR', 'BTS1');
  assert.equal(referencePatch.energyRateSource, 'reference');
  assert.ok(referencePatch.billingTariff, 'la matriz de fábrica trae la fila de EDESUR BTS-1');
  const project = (rates: Partial<UtilityRates> = {}): ProjectSimulation => ({
    ...structuredClone(BENCHMARK_PROJECT),
    id: 'tariff-presentation',
    client: { ...structuredClone(BENCHMARK_PROJECT.client), province: 'Santiago', distributor: 'EDESUR', tariffCode: 'BTS1' },
    specs,
    rates: {
      distributor: 'EDESUR', tariffCode: 'BTS1', targetCoveragePct: 95, currency: 'USD', usdExchangeRate: 60, gridExportFeePct: 25, annualEnergyInflationPct: 3.5,
      netMeteringRegime: 'sie007_2026', ...referencePatch, ...rates,
    } as UtilityRates,
    financials: { ...structuredClone(BENCHMARK_PROJECT.financials), customITBISSavedUSD: 0 },
    monthlyConsumption: Array(12).fill(250),
  });
  // 1. Método de valoración: bloques solo con régimen SIE-007, red, precio de referencia y fila guardada.
  {
    const block = describeValuationMethod(project().rates);
    assert.equal(block.method, 'block_billing');
    assert.equal(block.label, 'Factura por bloques de la tarifa');
    assert.match(block.detail, /BTS1/);
    assert.match(block.detail, /SIE-121-2026-TF/);
    const manual = describeValuationMethod(project({ energyRateSource: 'manual' }).rates);
    assert.equal(manual.method, 'flat_rate');
    assert.equal(manual.label, 'Precio por kWh de la propuesta');
    assert.match(manual.detail, /tecleado a mano/);
    assert.match(describeValuationMethod(project({ energyRateSource: 'invoice' }).rates).detail, /factura/);
    assert.match(describeValuationMethod(project({ netMeteringRegime: 'legacy_retention' }).rates).detail, /Régimen anterior/);
    assert.match(describeValuationMethod(project({ billingTariff: undefined }).rates).detail, /no guarda la fila/);
    assert.match(describeValuationMethod(project({ ...gridConnectionFields('off_grid') }).rates).detail, /aislado/);
    assert.match(describeValuationMethod(project({ energyRateSource: undefined }).rates).detail, /anterior/);
    // Tarifa de precio único con cargo de potencia: no se presenta como «bloques» y se avisa que la potencia queda fuera.
    const btdPatch = referenceRatesPatch({ matrix: DEFAULT_RD_TARIFF_MATRIX, avgMonthlyConsumption: 250, dopExchangeRate: 60 }, 'EDESUR', 'BTD');
    const btd = project({ ...btdPatch, distributor: 'EDESUR', tariffCode: 'BTD' });
    const btdMethod = describeValuationMethod(btd.rates);
    assert.equal(btdMethod.method, 'block_billing', 'BTD con fila guardada se valora por factura');
    assert.match(btdMethod.detail, /precio único/);
    assert.match(btdMethod.detail, /potencia no entra en el ahorro/);
    assert.doesNotMatch(btdMethod.detail, /con los bloques/);
    assert.equal(buildBillBreakdown(btd)?.lines.find((l) => l.id === 'energy')?.label, 'Energía (precio único)');
    assert.equal(buildBillBreakdown(project())?.lines.find((l) => l.id === 'energy')?.label, 'Energía por bloques');
  }
  // 2. Desglose: coincide con lo que valora el motor (misma energía y mismas funciones puras).
  for (const mode of ['legacy', 'self_consumption'] as const) {
    const p = project();
    const breakdown = buildBillBreakdown(p, mode);
    assert.ok(breakdown, `${mode}: hay desglose con facturación por bloques`);
    const summary = calculateProjectFinancialSummary(p, mode);
    const fx = resolveAssumptions(p).dopExchangeRate;
    const engineBefore = summary.monthlyBreakdown.reduce((sum, m) => sum + m.originalBillUSD, 0) / 12 * fx;
    const engineAfter = summary.monthlyBreakdown.reduce((sum, m) => sum + m.netBillUSD, 0) / 12 * fx;
    // El motor redondea cada mes a centavos de USD (≤ 0.005 × 60 = RD$0.30 por mes).
    close(breakdown.totalBeforeDOP, engineBefore, `${mode}: factura sin sistema = la del motor`, 0.4);
    close(breakdown.totalAfterDOP, engineAfter, `${mode}: factura con sistema = la del motor`, 0.4);
    const sum = (key: 'beforeDOP' | 'afterDOP') => breakdown.lines.reduce((total, line) => total + line[key], 0);
    close(sum('beforeDOP'), breakdown.totalBeforeDOP, `${mode}: las líneas suman el total sin sistema`, 1e-6);
    close(sum('afterDOP'), breakdown.totalAfterDOP, `${mode}: las líneas suman el total con sistema`, 1e-6);
    assert.deepEqual(breakdown.lines.map((line) => line.id), ['fixed', 'energy', 'gridUse']);
    assert.equal(breakdown.lines[2].beforeDOP, 0, 'sin sistema no se inyecta: sin cargo por uso de la red');
    assert.ok(breakdown.lines[0].afterDOP > 0, 'el cargo fijo se cobra siempre');
    assert.ok(breakdown.totalAfterDOP < breakdown.totalBeforeDOP, `${mode}: el sistema baja la factura`);
    // Con el precio de liquidación de fábrica (0) el remanente no suma; el ahorro es antes − después.
    assert.equal(breakdown.settlementPerMonthDOP, 0, 'precio de liquidación de fábrica: 0');
    close(breakdown.savingsPerMonthDOP, summary.year1SavingsUSD / 12 * fx, `${mode}: ahorro mensual = ahorro del año 1 / 12`, 0.4);
  }
  // 3. El cargo por uso de la red aparece solo con inyección y tarifa de un solo precio; cambia con el valor editado.
  {
    // Poco consumo frente a la producción: hay excedente inyectado.
    const exporting = { ...project({ gridUseChargeDOPPerKWh: 4 }), monthlyConsumption: Array(12).fill(150) } as ProjectSimulation;
    const withCharge = buildBillBreakdown(exporting);
    const free = buildBillBreakdown({ ...exporting, rates: { ...exporting.rates, gridUseChargeDOPPerKWh: 0 } });
    assert.ok(withCharge && free);
    assert.ok(withCharge.lines[2].afterDOP > 0, 'con excedente y cargo de RD$4/kWh hay cargo por uso de la red');
    assert.equal(free.lines[2].afterDOP, 0, 'cargo 0 explícito: sin cargo');
    assert.ok(withCharge.totalAfterDOP > free.totalAfterDOP, 'el cargo sube la factura con sistema');
    // Inyección cero: sin inyección no hay cargo, aunque el valor guardado sea alto.
    const zero = buildBillBreakdown({ ...exporting, rates: { ...exporting.rates, ...gridConnectionFields('zero_export') } });
    assert.ok(zero);
    assert.equal(zero.lines[2].afterDOP, 0, 'inyección cero: sin cargo');
  }
  // 4. Sin facturación por bloques no hay desglose.
  assert.equal(buildBillBreakdown(project({ energyRateSource: 'manual' })), null, 'precio tecleado: escalar');
  assert.equal(buildBillBreakdown(project({ netMeteringRegime: 'legacy_retention' })), null, 'régimen anterior: escalar');
  assert.equal(buildBillBreakdown(project({ ...gridConnectionFields('off_grid') })), null, 'aislado: sin factura');
  // 5. Supuestos no verificados: los dos que ninguna factura confirmó (la EDESUR NIC 2084605 confirmó bloques sobre el neto
  // y cargo sobre la inyección bruta), con su valor vigente y sin cambiar los de fábrica.
  {
    const items = unverifiedAssumptions(project().rates);
    assert.deepEqual(items.map((item) => item.id), ['annual_settlement_price', 'fixed_charge_tier_basis'], 'BTS-1 con red y bloques: liquidación y rango del cargo fijo');
    assert.equal(items[0].valueText, 'RD$0.00/kWh', 'precio de liquidación de fábrica = 0');
    assert.equal(items[0].editable, true);
    assert.equal(items.filter((item) => item.editable).length, 2, 'los dos tienen parámetro: el precio de liquidación y el rango del cargo fijo');
    assert.equal(DEFAULT_FIXED_CHARGE_TIER_BASIS, 'withdrawn', 'el supuesto de fábrica del rango del cargo fijo no cambia');
    assert.match(items[1].valueText, /retirada/);
    assert.equal(unverifiedAssumptions(project({ annualCreditSettlementDOPPerKWh: 7.5 }).rates)[0].valueText, 'RD$7.50/kWh', 'refleja el valor editado');
    // Solo se listan los que afectan a la propuesta.
    assert.deepEqual(unverifiedAssumptions(project({ energyRateSource: 'manual' }).rates).map((item) => item.id), ['annual_settlement_price'], 'precio único en SIE-007: también liquida el remanente, sin rango de cargo fijo');
    assert.deepEqual(unverifiedAssumptions(project({ netMeteringRegime: 'legacy_retention' }).rates), [], 'régimen anterior: ninguno');
    assert.deepEqual(unverifiedAssumptions(project({ ...gridConnectionFields('zero_export') }).rates).map((item) => item.id), [], 'inyección cero: nada se inyecta, ningún supuesto tiene efecto');
    assert.deepEqual(unverifiedAssumptions(project({ ...gridConnectionFields('off_grid') }).rates), [], 'aislado: ninguno');
    const singleRange: BillingTariff = { ...(project().rates.billingTariff as BillingTariff), fixedChargeTiers: undefined };
    assert.ok(!unverifiedAssumptions(project({ billingTariff: singleRange }).rates).some((item) => item.id === 'fixed_charge_tier_basis'), 'sin cargo fijo por rango, el supuesto del rango no aplica');
  }
  // 6. Campos numéricos con valor guardado distinto de 0 (liquidación, cargo): `Field` solo no deja vaciarlos; el borrador
  // de `CommitNumberField` sí (se confirma en blur/Enter; vacío o incompleto conserva el valor; el resto se acota).
  assert.equal(fieldDisplayValue('', 3.78, true), 3.78, 'Field solo repone el valor al vaciar: por eso no se usa en estos campos');
  assert.equal(fieldDisplayValue('', '', true), '', 'con el borrador como valor (CommitNumberField) el campo queda vacío');
  assert.equal(commitNumberDraft('', 3.78, { min: 0, max: 100 }), 3.78, 'vacío conserva el valor');
  assert.equal(commitNumberDraft('.', 3.78, { min: 0, max: 100 }), 3.78, 'incompleto conserva el valor');
  assert.equal(commitNumberDraft('4.5', 3.78, { min: 0, max: 100 }), 4.5);
  assert.equal(commitNumberDraft('-3', 3.78, { min: 0, max: 100 }), 0);
  assert.equal(commitNumberDraft('1000', 3.78, { min: 0, max: 100 }), 100);
  assert.equal(formatDOP(1234.5), 'RD$1,234.50');
  // 7. Cargos de fábrica para Ajustes: los mismos de `FACTORY_GRID_USE_CHARGES`.
  {
    const rows = factoryChargeRows();
    assert.deepEqual(rows.map((row) => [row.distributor, row.dopPerKWh]), Object.entries(FACTORY_GRID_USE_CHARGES).map(([key, value]) => [key, value.dopPerKWh]));
    assert.ok(rows.every((row) => row.resolutionCode && row.period));
  }
  // 8. Dock: el método y los supuestos se ven; la factura mensual estimada ya no (F1, Dock A: es una vista previa del visor);
  // con inyección cero o aislado no se muestra el cargo.
  {
    const html = render(h(RatesFields, { project: project(), projectionEnabled: false, updateRates: noop, updateSpecs: noop } as never));
    assert.match(html, /Factura por bloques de la tarifa/);
    assert.doesNotMatch(html, /data-tariff-bill-breakdown|Factura mensual estimada|Sin sistema|Con sistema/, 'sin la tabla de la factura en el dock');
    assert.match(html, /Cargo por uso de la red/);
    assert.match(html, /aria-label="Opciones de la liquidación anual/, 'la liquidación conserva su menú');
    assert.match(html, /id="pd-rates-settlement"/, 'el precio de liquidación es editable');
    assert.match(html, /data-tariff-unverified/, 'los supuestos van en una sola línea discreta con ⓘ');
    assert.doesNotMatch(html, /data-unverified-assumption|<ul[^>]*data-tariff-unverified/, 'ya no hay una tarjeta por supuesto');
    assert.doesNotMatch(html, /bg-pd-warn-bg/, 'sin recuadros ámbar de aviso en la sección Tarifas');
    assert.match(html, /Supuestos estimados, no verificados con facturas/, 'la línea discreta');
    assert.equal((html.match(/data-tariff-unverified/g) ?? []).length, 1, 'una sola línea');
    assert.ok(html.includes(UNVERIFIED_ESTIMATE_LABEL), 'el tooltip conserva «estimado, no verificado con facturas»');
    for (const title of ['Precio de liquidación anual del crédito', 'Rango del cargo fijo']) assert.match(html, new RegExp(title), `${title}: sigue en el tooltip`);
    // Confirmados por la factura EDESUR NIC 2084605: ya no se presentan como supuestos sin verificar.
    for (const title of ['Bloques sobre consumo neto', 'Cargo sobre inyección bruta']) assert.doesNotMatch(html, new RegExp(title), `${title}: confirmado, fuera del tooltip`);
    assert.match(html, /role="tooltip"/, 'los textos van en tooltips accesibles (InfoTip)');
    assert.match(html, /Cargo por uso de la red estimado, no verificado con facturas/, 'el aviso del cargo pasó al ⓘ del campo');
    const flat = render(h(RatesFields, { project: project({ energyRateSource: 'manual' }), projectionEnabled: false, updateRates: noop, updateSpecs: noop } as never));
    assert.match(flat, /Precio por kWh de la propuesta/);
    assert.doesNotMatch(flat, /data-tariff-bill-breakdown/, 'precio escalar: sin desglose');
    assert.match(flat, /pd-rates-settlement/, 'precio único en SIE-007: el remanente también se liquida, el campo se ve');
    assert.doesNotMatch(render(h(RatesFields, { project: project({ netMeteringRegime: 'legacy_retention' }), projectionEnabled: false, updateRates: noop, updateSpecs: noop } as never)), /pd-rates-settlement/, 'régimen anterior: sin liquidación');
    assert.doesNotMatch(render(h(RatesFields, { project: project({ ...gridConnectionFields('zero_export') }), projectionEnabled: false, updateRates: noop, updateSpecs: noop } as never)), /pd-rates-settlement|data-tariff-unverified/, 'inyección cero: sin liquidación ni supuestos');
    const zero = render(h(RatesFields, { project: project({ ...gridConnectionFields('zero_export') }), projectionEnabled: false, updateRates: noop, updateSpecs: noop } as never));
    assert.doesNotMatch(zero, /Cargo sobre inyección bruta/, 'inyección cero: sin cargo sobre inyección');
    assert.match(zero, /no se inyecta energía/, 'inyección cero: la nota explica que no hay cargo');
    assert.doesNotMatch(zero, /id="pd-rates-grid-charge"/, 'inyección cero: sin campo del cargo');
    const offGrid = render(h(RatesFields, { project: project({ ...gridConnectionFields('off_grid') }), projectionEnabled: false, updateRates: noop, updateSpecs: noop } as never));
    assert.doesNotMatch(offGrid, /data-tariff-bill-breakdown|Cargo sobre inyección bruta|pd-rates-grid-charge|pd-rates-settlement/, 'aislado: sin cargo ni desglose');
    const legacy = render(h(RatesFields, { project: project({ netMeteringRegime: 'legacy_retention' }), projectionEnabled: false, updateRates: noop, updateSpecs: noop } as never));
    assert.match(legacy, /id="pd-rates-export"/, 'régimen anterior: retención %');
    assert.doesNotMatch(legacy, /pd-rates-grid-charge|data-tariff-bill-breakdown/, 'régimen anterior: sin cargo en RD$/kWh ni desglose');
    const sie = render(h(RatesFields, { project: project(), projectionEnabled: false, updateRates: noop, updateSpecs: noop } as never));
    assert.match(sie, /id="pd-rates-grid-charge"/, 'SIE-007: cargo en RD$/kWh');
    assert.doesNotMatch(sie, /id="pd-rates-export"/, 'SIE-007: sin retención %');
  }
  // 9. Un solo origen del modo de cálculo: `buildBillBreakdown` (pura, la usa el visor) distingue el autoconsumo físico del legado;
  // el dock ya no dibuja el desglose en ninguno de los dos modos.
  {
    const p = project();
    const totalOf = (mode: 'legacy' | 'self_consumption') => formatDOP(buildBillBreakdown(p, mode)!.totalAfterDOP);
    assert.notEqual(totalOf('legacy'), totalOf('self_consumption'), 'la prueba distingue los dos modos');
    for (const projectionEnabled of [true, false]) {
      const markup = render(h(RatesFields, { project: p, projectionEnabled, updateRates: noop, updateSpecs: noop } as never));
      assert.ok(!markup.includes(totalOf('self_consumption')) && !markup.includes(totalOf('legacy')), `proyección ${projectionEnabled ? 'activa' : 'inactiva'}: sin desglose`);
    }
  }
});

await section('TariffScanReview', async () => {
  /**
   * Escáner de resoluciones: cuadros de la distribuidora sin resolución citada (revisión con procedencia pedida, nada se aplica
   * sin confirmación), comparación con la matriz vigente («sin cambios de precio»), tarifas no soportadas (se muestran y se
   * descartan) y rechazo por origen
   * de documentos de otro país aunque la distribuidora se llame igual. Transporte sintético; nunca red real.
   */
  const blocks = (rates: number[]) => [
    { minKWh: 0, maxKWh: 200, rateDOP: rates[0] }, { minKWh: 201, maxKWh: 300, rateDOP: rates[1] },
    { minKWh: 301, maxKWh: 700, rateDOP: rates[2] }, { minKWh: 701, maxKWh: null, rateDOP: rates[3] },
  ];
  // Cuadro oficial de EDESUR de noviembre 2026 («Dirección Comercial, aplicada al servicio público»): mismas cifras que la
  // matriz SIE-121-2026-TF, sin número de resolución, con una tarifa BTS-VE de recarga de vehículos eléctricos que la matriz no tiene.
  const edesurTariffs = {
    BTS1: { code: 'BTS1', currency: 'DOP', baseEnergyRateDOP: 13.09, fixedChargeDOP: 128.59, blocks: blocks([6.05, 8.59, 12.89, 13.09]),
      fixedChargeTiersDOP: [{ minKWh: 0, maxKWh: 100, chargeDOP: 42.1 }, { minKWh: 101, maxKWh: null, chargeDOP: 128.59 }] },
    BTS2: { code: 'BTS2', currency: 'DOP', baseEnergyRateDOP: 13.43, fixedChargeDOP: 128.96, blocks: blocks([8.62, 10.93, 13.26, 13.43]) },
    BTD: { code: 'BTD', currency: 'DOP', baseEnergyRateDOP: 9.02, fixedChargeDOP: 210.15, demandChargePerKWDOP: 1189.16 },
    MTD1: { code: 'MTD1', currency: 'DOP', baseEnergyRateDOP: 9.13, fixedChargeDOP: 211.68, demandChargePerKWDOP: 575.21 },
  };
  const bvte = { code: 'BTS-VE', name: 'BTS-VE (recarga de vehículos eléctricos)', currency: 'DOP', baseEnergyRateDOP: 11.5, fixedChargeDOP: 128.59 };
  const edesurCuadro = {
    country: 'DO', regulator: null, currency: 'DOP',
    resolutionCode: null, effectiveDate: '2026-11-01', publishedBy: 'EDESUR Dominicana, Dirección Comercial',
    notes: 'Cuadro tarifario aplicado al servicio público; el documento no cita resolución.',
    schedules: { EDESUR: { tariffs: { ...edesurTariffs, 'BTS-VE': bvte } } },
  };
  // 1. Sin resolución: la revisión pide procedencia, no lanza; prellenada con la resolución de la matriz cuyos valores coinciden.
  {
    const review = prepareTariffScanReview(edesurCuadro, DEFAULT_RD_TARIFF_MATRIX);
    assert.equal(review.provenanceRequired, true, 'un cuadro sin resolución pide procedencia en la revisión');
    assert.equal(review.document.resolutionCode, null);
    assert.equal(review.suggestion?.resolutionCode, 'SIE-121-2026-TF', 'los valores coinciden con la matriz vigente: se sugiere su resolución');
    assert.match(review.suggestion!.reason, /coinciden/);
    assert.deepEqual(review.defaultDecision, { kind: 'resolution', resolutionCode: 'SIE-121-2026-TF', effectiveDate: '2026-11-01' }, 'prellenado, pero solo se aplica al confirmar');
    // Valores iguales: «sin cambios de precio».
    assert.equal(review.priceChanges, false);
    assert.deepEqual(review.rows.filter((row) => row.status === 'unchanged').map((row) => row.code).sort(), ['BTD', 'BTS1', 'BTS2', 'MTD1']);
    const summary = summarizeTariffScan(review);
    assert.match(summary, /[Ss]in cambios de precio/);
    assert.match(summary, /SIE-121-2026-TF/);
    // Tarifa que SolarSim no soporta todavía: se muestra (informativa) y se descarta; nunca se incorpora.
    const unsupported = review.rows.filter((row) => row.status === 'unsupported');
    assert.deepEqual(unsupported.map((row) => `${row.distributor}/${row.code}`), ['EDESUR/BTS-VE']);
    assert.equal(unsupported[0].name, 'BTS-VE (recarga de vehículos eléctricos)');
    assert.match(summary, /BTS-VE/);
    assert.match(summary, /no soportada todavía por SolarSim/);
    assert.match(summary, /no se incorpora/);
    // Sin decidir procedencia (resolución vacía) no se aplica.
    assert.throws(() => applyTariffScanReview(review, { kind: 'resolution', resolutionCode: '  ', effectiveDate: '2026-11-01' }), /resolución/);
    assert.throws(() => applyTariffScanReview(review, { kind: 'resolution', resolutionCode: 'SIE-121-2026-TF', effectiveDate: '2026-11' }), /fecha/);
    assert.throws(() => applyTariffScanReview(review, { kind: 'distributor_table', period: '' }), /vigencia/);
    assert.throws(() => applyTariffScanReview(review, { kind: 'distributor_table', period: '2026-13' }), /vigencia/);
    // 2. Con resolución tecleada por el usuario: se aplica con esa procedencia; la tarifa no soportada queda fuera.
    const applied = applyTariffScanReview(review, { kind: 'resolution', resolutionCode: 'SIE-121-2026-TF', effectiveDate: '2026-11-01' });
    assert.equal(applied.resolutionCode, 'SIE-121-2026-TF');
    assert.equal(applied.effectiveDate, '2026-11-01');
    assert.equal(applied.publishedBy, 'EDESUR Dominicana, Dirección Comercial');
    assert.equal(applied.schedules.EDESUR.tariffs.BTS1.source?.resolutionCode, 'SIE-121-2026-TF');
    assert.equal(applied.schedules.EDESUR.tariffs.BTS1.source?.effectiveDate, '2026-11-01');
    assert.equal(applied.schedules.EDESUR.tariffs.BTS1.baseEnergyRateDOP, 13.09);
    assert.equal(applied.schedules.EDESUR.tariffs['BTS-VE'], undefined, 'la tarifa no soportada no se incorpora');
    assert.equal(applied.schedules.EDESUR.tariffs.BTSVE, undefined, 'tampoco con la clave normalizada');
    assert.equal(applyTariffScanReview.length, 2, 'no hay opción para activar tarifas no soportadas');
    assert.match(applied.notes ?? '', /indicada por el usuario/, 'la procedencia tecleada queda declarada en las notas');
    assert.equal(DEFAULT_RD_TARIFF_MATRIX.schedules.EDESUR.tariffs['BTS-VE'], undefined, 'no muta la matriz de fábrica');
    // 3. Marcado como cuadro de la distribuidora sin resolución citada, con vigencia mes/año obligatoria.
    const table = applyTariffScanReview(review, { kind: 'distributor_table', period: '2026-11' });
    assert.equal(table.effectiveDate, '2026-11-01');
    assert.match(table.resolutionCode, /sin resolución citada/);
    assert.match(table.resolutionCode, /EDESUR/);
    assert.match(table.resolutionCode, /2026-11/);
    assert.equal(table.schedules.EDESUR.tariffs.BTD.source?.resolutionCode, table.resolutionCode);
    assert.equal(table.schedules.EDENORTE.tariffs.BTS1.source?.resolutionCode, 'SIE-121-2026-TF', 'las filas no documentadas conservan su fuente');
  }
  // Nota del usuario con resolución: manda sobre la coincidencia de valores.
  {
    const review = prepareTariffScanReview(edesurCuadro, DEFAULT_RD_TARIFF_MATRIX, 'Cuadro de noviembre, corresponde a la SIE-121-2026-TF');
    assert.equal(review.suggestion?.resolutionCode, 'SIE-121-2026-TF');
    assert.match(review.suggestion!.reason, /nota/);
  }
  // Valores distintos: el resumen cuenta los cambios; sin fecha en el documento, la vigencia queda vacía y pedida.
  {
    const changed = { ...edesurCuadro, effectiveDate: null, schedules: { EDESUR: { tariffs: { ...edesurTariffs, BTD: { ...edesurTariffs.BTD, baseEnergyRateDOP: 9.5 } } } } };
    const review = prepareTariffScanReview(changed, DEFAULT_RD_TARIFF_MATRIX);
    assert.equal(review.priceChanges, true);
    const btd = review.rows.find((row) => row.code === 'BTD')!;
    assert.equal(btd.status, 'changed');
    assert.deepEqual(btd.changedFields, ['baseEnergyRateDOP']);
    assert.doesNotMatch(summarizeTariffScan(review), /[Ss]in cambios de precio/);
    assert.match(summarizeTariffScan(review), /1 tarifa con cambios/);
    assert.equal(review.suggestion, undefined, 'sin coincidencia, nota ni fecha no se sugiere resolución');
    assert.deepEqual(review.defaultDecision, { kind: 'distributor_table', period: '' });
    assert.throws(() => applyTariffScanReview(review, review.defaultDecision), /vigencia/, 'vigencia obligatoria');
  }
  // Fecha dentro del periodo de una resolución conocida de la matriz: se sugiere aunque cambien valores.
  {
    const changed = { ...edesurCuadro, schedules: { EDESUR: { tariffs: { BTD: { ...edesurTariffs.BTD, baseEnergyRateDOP: 9.5 } } } } };
    const review = prepareTariffScanReview(changed, DEFAULT_RD_TARIFF_MATRIX);
    assert.equal(review.suggestion?.resolutionCode, 'SIE-121-2026-TF');
    assert.match(review.suggestion!.reason, /periodo/);
  }
  // Solo tarifas no soportadas: nada que aplicar, con mensaje claro (no el genérico). Una fila no soportada mal formada no
  // bloquea la revisión: se descarta sin validarse.
  {
    const onlyUnsupported = { ...edesurCuadro, schedules: { EDESUR: { tariffs: { 'BTS-VE': bvte, 'BTS VE2': { code: 'BTS VE2', currency: 'DOP' } } } } };
    const review = prepareTariffScanReview(onlyUnsupported, DEFAULT_RD_TARIFF_MATRIX);
    assert.deepEqual(review.rows.map((row) => row.status), ['unsupported', 'unsupported']);
    assert.throws(() => applyTariffScanReview(review, { kind: 'distributor_table', period: '2026-11' }), /no soportadas todavía por SolarSim/);
    assert.match(summarizeTariffScan(review), /[Nn]ada que aplicar/);
  }
  // Códigos comparados siempre normalizados (BTS-1, «bts 2», CEPM RBT1): se casan con la fila existente, sin duplicados.
  {
    const hyphen = { ...edesurCuadro, schedules: { EDESUR: { tariffs: { 'BTS-1': { ...edesurTariffs.BTS1, code: 'BTS-1' }, 'bts 2': { ...edesurTariffs.BTS2, code: 'bts 2' } } } } };
    const review = prepareTariffScanReview(hyphen, DEFAULT_RD_TARIFF_MATRIX);
    assert.deepEqual(review.rows.map((row) => [row.code, row.status]), [['BTS1', 'unchanged'], ['BTS2', 'unchanged']]);
    const applied = applyTariffScanReview(review, review.defaultDecision);
    assert.equal(applied.schedules.EDESUR.tariffs['BTS-1'], undefined);
    assert.equal(applied.schedules.EDESUR.tariffs['bts 2'], undefined);
    const cepm = prepareTariffScanReview({ ...edesurCuadro, schedules: { CEPM: { tariffs: { RBT1: { code: 'RBT1', currency: 'DOP', baseEnergyRateDOP: 22.9, fixedChargeDOP: DEFAULT_RD_TARIFF_MATRIX.schedules.CEPM.tariffs['RBT-1'].fixedChargeDOP } } } } }, DEFAULT_RD_TARIFF_MATRIX);
    assert.deepEqual(cepm.rows.map((row) => [row.code, row.status]), [['RBT-1', 'unchanged']]);
  }
  // Sugerencia por coincidencia de valores: solo resoluciones reales, nunca marcadores internos de procedencia.
  {
    const firstTable = applyTariffScanReview(prepareTariffScanReview({ ...edesurCuadro, effectiveDate: '2026-10-01' }, DEFAULT_RD_TARIFF_MATRIX), { kind: 'distributor_table', period: '2026-10' });
    assert.match(firstTable.schedules.EDESUR.tariffs.BTS1.source!.resolutionCode, /sin resolución citada/);
    const again = prepareTariffScanReview({ ...edesurCuadro, effectiveDate: null }, firstTable);
    assert.equal(again.priceChanges, false);
    assert.equal(again.suggestion, undefined, 'no prellena «Cuadro de EDESUR sin resolución citada (2026-10)»');
    assert.deepEqual(again.defaultDecision, { kind: 'distributor_table', period: '' });
    const marked = structuredClone(DEFAULT_RD_TARIFF_MATRIX);
    for (const tariff of Object.values(marked.schedules.EDESUR.tariffs)) tariff.source = { resolutionCode: 'Catálogo anterior (no confirmado)', effectiveDate: '2026-01-01', publishedBy: 'X' };
    assert.equal(prepareTariffScanReview({ ...edesurCuadro, schedules: { EDESUR: { tariffs: edesurTariffs } } }, marked).suggestion, undefined, 'no prellena «Catálogo anterior (no confirmado)»');
  }
  // Documento con resolución y fecha: no pide procedencia y se aplica con la del documento.
  {
    const cited = { ...edesurCuadro, resolutionCode: 'SIE-130-2026-TF', publishedBy: 'Superintendencia de Electricidad (SIE)', regulator: 'SIE' };
    const review = prepareTariffScanReview(cited, DEFAULT_RD_TARIFF_MATRIX);
    assert.equal(review.provenanceRequired, false);
    assert.deepEqual(review.defaultDecision, { kind: 'resolution', resolutionCode: 'SIE-130-2026-TF', effectiveDate: '2026-11-01' });
    assert.equal(applyTariffScanReview(review, review.defaultDecision).schedules.EDESUR.tariffs.BTS1.source?.resolutionCode, 'SIE-130-2026-TF');
  }
  // Prueba real con Gemini: el cuadro de EDESUR «0-200, 201-300, 301-700, >701 kWh» daba un falso «Cambia: Energía (RD$)» en BTS1
  // y BTS2. La IA da como precio plano el primer tramo (o un redondeo) y escribe los límites de varias formas; con bloques, el precio
  // plano de la matriz es el del último tramo y los límites inclusivos/exclusivos o el tramo abierto (null/999999) no son un cambio.
  {
    const asPrinted = (rates: number[], style: 'inclusive' | 'exclusive') => style === 'inclusive'
      ? [{ minKWh: 0, maxKWh: 200, rateDOP: rates[0] }, { minKWh: 201, maxKWh: 300, rateDOP: rates[1] }, { minKWh: 301, maxKWh: 700, rateDOP: rates[2] }, { minKWh: 701, maxKWh: null, rateDOP: rates[3] }]
      : [{ minKWh: 0, maxKWh: 200, rateDOP: rates[0] }, { minKWh: 200, maxKWh: 300, rateDOP: rates[1] }, { minKWh: 300, maxKWh: 700, rateDOP: rates[2] }, { minKWh: 700, maxKWh: 999999, rateDOP: rates[3] }];
    const real = {
      country: 'DO', regulator: null, currency: 'DOP', resolutionCode: null, effectiveDate: '2026-11-01', publishedBy: 'EDESUR Dominicana, Dirección Comercial',
      notes: 'BTD: demandChargePerKWDOP leído de la columna de potencia; baseEnergyRateDOP de BTS1 es el primer tramo; fixedChargeTiersDOP 0-100 y >101.',
      schedules: { EDESUR: { tariffs: {
        'BTS-1': { code: 'BTS-1', currency: 'DOP', baseEnergyRateDOP: 6.05, fixedChargeDOP: 128.59, blocks: asPrinted([6.05, 8.59, 12.89, 13.09], 'inclusive'),
          fixedChargeTiersDOP: [{ minKWh: 0, maxKWh: 100, chargeDOP: 42.10 }, { minKWh: 101, maxKWh: null, chargeDOP: 128.59 }] },
        'BTS-2': { code: 'BTS-2', currency: 'DOP', baseEnergyRateDOP: 8.62, fixedChargeDOP: 128.96, blocks: asPrinted([8.62, 10.93, 13.26, 13.4300001], 'exclusive') },
        BTD: { code: 'BTD', currency: 'DOP', baseEnergyRateDOP: 9.02, fixedChargeDOP: 210.15, demandChargePerKWDOP: 1189.164 },
        'BTS-VE': bvte,
      } } },
    };
    const review = prepareTariffScanReview(real, DEFAULT_RD_TARIFF_MATRIX);
    assert.deepEqual(review.rows.map((row) => [row.code, row.status, row.changedFields]), [['BTS1', 'unchanged', []], ['BTS2', 'unchanged', []], ['BTD', 'unchanged', []], ['BTS-VE', 'unsupported', []]], 'bloques idénticos con otra convención de límites: sin cambios');
    assert.equal(review.priceChanges, false);
    assert.match(summarizeTariffScan(review), /^Sin cambios de precio: 3 tarifas coinciden/);
    // 2. Coincidencia total → resolución de la matriz prellenada y esa opción marcada por defecto.
    assert.equal(review.suggestion?.resolutionCode, 'SIE-121-2026-TF');
    assert.deepEqual(review.defaultDecision, { kind: 'resolution', resolutionCode: 'SIE-121-2026-TF', effectiveDate: '2026-11-01' });
    // Aplicado, el precio plano de una tarifa por bloques sigue siendo el del último tramo (convención de la matriz).
    const applied = applyTariffScanReview(review, review.defaultDecision);
    assert.equal(applied.schedules.EDESUR.tariffs.BTS1.baseEnergyRateDOP, 13.09);
    assert.equal(applied.schedules.EDESUR.tariffs.BTS2.baseEnergyRateDOP, 13.4300001);
    assert.equal(applied.schedules.EDESUR.tariffs.BTS2.blocks![3].maxKWh, Infinity);
    // Un cambio real de un tramo sí se detecta, y una diferencia de redondeo (±0.005) no.
    const moved = structuredClone(real);
    moved.schedules.EDESUR.tariffs['BTS-1'].blocks[3].rateDOP = 13.2;
    moved.schedules.EDESUR.tariffs['BTS-2'].blocks[1].rateDOP = 10.934;
    const movedReview = prepareTariffScanReview(moved, DEFAULT_RD_TARIFF_MATRIX);
    assert.deepEqual(movedReview.rows.slice(0, 2).map((row) => [row.code, row.status, row.changedFields]), [['BTS1', 'changed', ['baseEnergyRateDOP', 'blocks']], ['BTS2', 'unchanged', []]]);
    const bounds = structuredClone(real);
    bounds.schedules.EDESUR.tariffs['BTS-2'].blocks = asPrinted([8.62, 10.93, 13.26, 13.43], 'inclusive').map((block, index) => index === 2 ? { ...block, maxKWh: 650 } : index === 3 ? { ...block, minKWh: 651 } : block);
    assert.deepEqual(prepareTariffScanReview(bounds, DEFAULT_RD_TARIFF_MATRIX).rows[1].changedFields, ['blocks'], 'un límite de tramo distinto sí es un cambio');
    // 3. La vista previa no muestra la fecha centinela de la procedencia provisional.
    const pending = review.preview.schedules.EDESUR.tariffs.BTS1.source!;
    assert.equal(pending.resolutionCode, PENDING_TARIFF_SOURCE);
    assert.equal(describeTariffSource(pending), 'Procedencia pendiente de revisión');
    assert.doesNotMatch(describeTariffSource(pending), /2000/);
    assert.equal(describeTariffSource({ resolutionCode: 'SIE-121-2026-TF', effectiveDate: '2026-10-01' }), 'SIE-121-2026-TF · 2026-10-01');
    // 4. Las notas del documento usan etiquetas legibles, no nombres internos; también las que quedan en la matriz.
    assert.equal(humanizeTariffNotes('demandChargePerKWDOP y fixedChargeTiersDOP'), 'Demanda (RD$) y Cargo fijo por rango');
    for (const text of [review.notes ?? '', applied.notes ?? '']) {
      assert.doesNotMatch(text, /demandChargePerKWDOP|baseEnergyRateDOP|fixedChargeTiersDOP/);
      assert.match(text, /Demanda \(RD\$\)/);
    }
  }
  // 4. Rechazo por origen: EDESUR Argentina (edesur.com.ar, Resolución ENReGE 887/26, pesos argentinos, T1-R1…).
  const argentina = {
    country: 'AR', regulator: 'ENReGE', currency: 'ARS',
    resolutionCode: 'Resolución ENReGE 887/26', effectiveDate: '2026-11-01', publishedBy: 'EDESUR S.A. (edesur.com.ar)',
    schedules: { EDESUR: { tariffs: { 'T1-R1': { code: 'T1-R1', currency: 'ARS', baseEnergyRateDOP: 85.3, fixedChargeDOP: 1200 } } } },
  };
  const originError = /República Dominicana/;
  assert.throws(() => assertDominicanTariffOrigin(argentina), originError);
  assert.throws(() => prepareTariffScanReview(argentina, DEFAULT_RD_TARIFF_MATRIX), (error: Error) => {
    assert.match(error.message, originError);
    assert.match(error.message, /AR/);
    assert.doesNotMatch(error.message, /moneda válida/, 'el motivo es el origen, no la moneda de una fila');
    return true;
  });
  // Aunque la IA diga DOP en todo: país/regulador de otro lugar rechazan igual.
  const disguised = { ...argentina, currency: 'DOP', schedules: { EDESUR: { tariffs: { 'T1-R1': { code: 'T1-R1', currency: 'DOP', baseEnergyRateDOP: 85.3, fixedChargeDOP: 1200 } } } } };
  assert.throws(() => prepareTariffScanReview(disguised, DEFAULT_RD_TARIFF_MATRIX), originError, 'país AR con moneda DOP');
  assert.throws(() => prepareTariffScanReview({ ...disguised, country: null }, DEFAULT_RD_TARIFF_MATRIX), /ENReGE/, 'regulador ENReGE sin país');
  assert.throws(() => prepareTariffScanReview({ ...disguised, country: 'Argentina', regulator: 'ENRE' }, DEFAULT_RD_TARIFF_MATRIX), originError);
  // Sin país ni regulador, con DOP: los códigos que no casan con los dominicanos también rechazan.
  assert.throws(() => prepareTariffScanReview({ ...disguised, country: null, regulator: null }, DEFAULT_RD_TARIFF_MATRIX), /T1-R1/, 'códigos no dominicanos');
  // Moneda del documento de otro país.
  assert.throws(() => prepareTariffScanReview({ ...edesurCuadro, currency: 'ARS' }, DEFAULT_RD_TARIFF_MATRIX), /ARS/);
  // Una cadena observada larga no cuenta como «no observada»: falla el origen.
  assert.throws(() => assertDominicanTariffOrigin({ ...edesurCuadro, currency: `Pesos Argentinos (ARS)${' '.repeat(30)}según cuadro tarifario vigente` }), /Pesos Argentinos/);
  assert.throws(() => assertDominicanTariffOrigin({ ...edesurCuadro, country: `Argentina ${'x'.repeat(150)}` }), /Argentina/);
  assert.throws(() => assertDominicanTariffOrigin({ ...edesurCuadro, regulator: `Ente Nacional Regulador del Gas y la Electricidad (ENReGE) ${'x'.repeat(250)}` }), /ENReGE/);
  // Regulador claramente extranjero rechaza aunque falte el país o sea RD.
  for (const foreign of ['ENRE', 'ENReGE', 'CREG', 'CRE', 'Comisión Reguladora de Energía (CRE)', 'OSINERGMIN']) {
    assert.throws(() => assertDominicanTariffOrigin({ ...edesurCuadro, country: null, regulator: foreign }), originError, `regulador ${foreign}`);
  }
  assert.throws(() => assertDominicanTariffOrigin({ ...edesurCuadro, country: 'DO', regulator: 'ENRE' }), originError);
  // Lo dominicano pasa: país por nombre, regulador SIE o CNE, o sin declarar; y reguladores/emisores dominicanos distintos de SIE/CNE.
  for (const ok of [
    { country: 'República Dominicana', regulator: 'Superintendencia de Electricidad (SIE)' }, { country: 'DO', regulator: 'CNE' }, { country: null, regulator: null, currency: null },
    { country: 'DO', regulator: 'Ministerio de Energía y Minas' }, { country: null, regulator: 'EDESUR Dominicana' }, { country: 'República Dominicana', regulator: 'Dirección Comercial' },
    { currency: 'RD$' }, { currency: 'Pesos dominicanos (DOP)' },
  ]) {
    assert.doesNotThrow(() => assertDominicanTariffOrigin({ ...edesurCuadro, ...ok }), JSON.stringify(ok));
  }
  // Con país de otro lugar, cualquier regulador rechaza.
  assert.throws(() => assertDominicanTariffOrigin({ ...edesurCuadro, country: 'AR', regulator: 'Dirección Comercial' }), originError);
  // Por el servicio: el prompt pide país, regulador y moneda observados; la respuesta argentina se rechaza por origen y la
  // dominicana sin resolución vuelve como revisión (no lanza).
  {
    let prompt = '';
    const answer = (payload: unknown): GeminiTransport => async (_url, body) => {
      prompt = JSON.stringify(body);
      return { candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(payload) }] } }] };
    };
    const base = { fileBase64: 'QA==', mimeType: 'application/pdf', currentMatrix: DEFAULT_RD_TARIFF_MATRIX };
    await assert.rejects(GeminiTariffService.scanTariffDocument({ ...base, client: clientFromTransport(answer(argentina)) }), originError);
    assert.match(prompt, /country/);
    assert.match(prompt, /regulator/);
    assert.match(prompt, /currency/);
    const review = await GeminiTariffService.scanTariffDocument({ ...base, userPromptNotes: 'Cuadro EDESUR noviembre', client: clientFromTransport(answer(edesurCuadro)) });
    assert.equal(review.provenanceRequired, true);
    assert.equal(review.priceChanges, false);
    // La ruta estricta (sin revisión) sigue exigiendo la resolución del documento.
    await assert.rejects(GeminiTariffService.extractTariffMatrixFromDocument({ ...base, client: clientFromTransport(answer(edesurCuadro)) }), /resolución/);
    await assert.rejects(GeminiTariffService.extractTariffMatrixFromDocument({ ...base, client: clientFromTransport(answer(argentina)) }), originError);
    // …y el emisor: sin publishedBy rechaza como antes, aunque traiga resolución y fecha.
    const cited = { ...edesurCuadro, resolutionCode: 'SIE-130-2026-TF' };
    await assert.rejects(GeminiTariffService.extractTariffMatrixFromDocument({ ...base, client: clientFromTransport(answer({ ...cited, publishedBy: null })) }), /entidad emisora/);
    await assert.rejects(GeminiTariffService.extractTariffMatrixFromDocument({ ...base, client: clientFromTransport(answer({ ...cited, publishedBy: '   ' })) }), /entidad emisora/);
    const strict = await GeminiTariffService.extractTariffMatrixFromDocument({ ...base, client: clientFromTransport(answer(cited)) });
    assert.equal(strict.schedules.EDESUR.tariffs['BTS-VE'], undefined);
  }
});

await section('Sie007GridUseCharge', async () => {
  /**
   * Fase 2 del plan tarifario: régimen de medición neta como dato de la propuesta (`rates.netMeteringRegime`)
   * y cargo por uso de la red SIE-007-2026 = kWh inyectados × RD$/kWh, solo en tarifas de un solo precio.
   * Las cifras del régimen anterior las fija la sección NetMeteringRegime (sin cambios).
   */
  const specs = (overrides: Partial<LegacyProjectSpecs>) => migrateLegacySpecs({
    isDetailed: true, pricePerWattUSD: 1.13, panelPowerW: 600, panelCount: 10, autoCalculatePanels: false, panelBrandModel: 'Panel (600W)',
    inverterPowerKW: 5, inverterCount: 1, inverterBrandModel: 'Inversor (5 kW)', hasBattery: false, batteryCapacityKWh: 0, batteryCount: 0,
    dopExchangeRate: 60, saleMarginMultiplier: 1.25, panelUnitPriceUSD: 100, inverterUnitPriceUSD: 1500, batteryUnitPriceUSD: 2000,
    installationUnitPriceUSD: 170, systemLosses: 14, annualDegradation: 0.5, batteryDOD: 90, ...overrides,
  } as LegacyProjectSpecs);
  const project = (rates: Partial<UtilityRates>, monthlyKWh = 250, specOverrides: Partial<LegacyProjectSpecs> = { panelCount: 4 }): ProjectSimulation => ({
    ...structuredClone(BENCHMARK_PROJECT),
    id: 'sie007',
    client: { ...structuredClone(BENCHMARK_PROJECT.client), province: 'Santiago', distributor: rates.distributor ?? 'EDENORTE', tariffCode: rates.tariffCode ?? 'BTS1' },
    specs: specs(specOverrides),
    rates: { energyCostPerKWh: 0.111, distributor: 'EDENORTE', targetCoveragePct: 95, tariffCode: 'BTS1', currency: 'USD', usdExchangeRate: 60, gridExportFeePct: 25, annualEnergyInflationPct: 3.5, ...rates },
    financials: { ...structuredClone(BENCHMARK_PROJECT.financials), customITBISSavedUSD: 0 },
    monthlyConsumption: Array(12).fill(monthlyKWh),
  });
  const MODES: EnergyCalculationMode[] = ['legacy', 'self_consumption'];
  const r2 = (n: number) => Math.round(n * 100) / 100;
  /** Ahorro mensual esperado con precio escalar en SIE-007: la misma facturación neta que el motor (`engineBlockBilling`). */
  function assertFlatNetBilling(summary: ReturnType<typeof calculateProjectFinancialSummary>, distributor: string, priceUSD: number, chargeDOP: number, fx: number, label: string) {
    const tariff = flatSinglePriceTariff({ distributor }, priceUSD * fx);
    const months = summary.monthlyBreakdown;
    const year = calculateBillingYear(tariff, months.map((m) => ({ withdrawnKWh: Math.max(0, Math.round((m.consumptionKWh - m.solarSelfConsumedKWh) * 1e9) / 1e9), injectedKWh: m.gridExportedKWh })), { gridUseChargeDOPPerKWh: chargeDOP, settlementDOPPerKWh: 0 });
    months.forEach((m, i) => {
      const before = r2(calculateMonthlyBill({ tariff, withdrawnKWh: m.consumptionKWh }).totalDOP / fx);
      const after = r2(year.months[i].totalDOP / fx);
      assert.equal(m.savingsUSD, r2(before - after), `${label} ${m.month}: factura sin − con sistema a precio único`);
    });
  }
  // 1. Resolución del régimen: lo que falta o es desconocido es el régimen anterior; las nuevas nacen en SIE-007.
  assert.equal(SAVED_PROPOSAL_NET_METERING_REGIME, 'legacy_retention');
  assert.equal(NEW_PROPOSAL_NET_METERING_REGIME, 'sie007_2026');
  for (const missing of [undefined, null, '', 'sie007', 42]) assert.equal(resolveNetMeteringRegime(missing), 'legacy_retention', String(missing));
  assert.equal(resolveAssumptions({}).netMeteringRegime, 'legacy_retention', 'resolveAssumptions: sin dato, régimen anterior');
  assert.equal(resolveAssumptions({ rates: { netMeteringRegime: 'sie007_2026', distributor: 'EDESUR' } }).gridUseChargeDOPPerKWh, 3.78);
  // 2. Valores de fábrica (SIE-121-2026-TF art. 9 y SIE-147-2026-TF art. 2).
  assert.deepEqual(Object.fromEntries(Object.entries(FACTORY_GRID_USE_CHARGES).map(([k, v]) => [k, v.dopPerKWh])), { EDESUR: 3.78, EDENORTE: 4.02, EDEESTE: 3.88, CEPM: 5.73 });
  assert.equal(FACTORY_GRID_USE_CHARGES.EDESUR.resolutionCode, 'SIE-121-2026-TF');
  assert.equal(FACTORY_GRID_USE_CHARGES.CEPM.resolutionCode, 'SIE-147-2026-TF');
  // 3. A quién aplica: tarifas de un precio sí; con potencia e inyección cero no; sin clasificar sí (conservador).
  assert.equal(gridUseChargeApplies({ distributor: 'EDESUR', tariffCode: 'BTS-1' }), true);
  assert.equal(gridUseChargeApplies({ distributor: 'EDESUR', tariffCode: 'BTS2' }), true);
  assert.equal(gridUseChargeApplies({ distributor: 'CEPM', tariffCode: 'RBT-1' }), true);
  assert.equal(gridUseChargeApplies({ distributor: 'EDESUR', tariffCode: 'BTD' }), false);
  assert.equal(gridUseChargeApplies({ distributor: 'EDESUR', tariffCode: 'MTD1' }), false);
  assert.equal(gridUseChargeApplies({ distributor: 'EDESUR', tariffCode: 'BTS1', isZeroExport: true }), false);
  assert.equal(gridUseChargeApplies({ distributor: 'EDESUR', tariffCode: 'XYZ' }), true, 'sin clasificar: se cobra (estimación conservadora)');
  assert.equal(resolveNetMetering({ distributor: 'EDESUR', tariffCode: 'BTS1' }).appliedGridUseChargeDOPPerKWh, 0, 'régimen anterior: sin cargo por kWh');
  // 4. Motor: BTS-1 por distribuidora. Crédito del 100 % de lo inyectado y cargo = kWh inyectados × RD$/kWh ÷ tasa.
  for (const [distributor, charge] of [['EDESUR', 3.78], ['EDENORTE', 4.02], ['EDEESTE', 3.88]] as const) {
    for (const mode of MODES) {
      const legacy = calculateProjectFinancialSummary(project({ distributor }), mode);
      const sie = calculateProjectFinancialSummary(project({ distributor, netMeteringRegime: 'sie007_2026' }), mode);
      sie.monthlyBreakdown.forEach((m, i) => {
        const before = legacy.monthlyBreakdown[i];
        assert.equal(m.gridExportedKWh, before.gridExportedKWh, 'la energía inyectada no depende del régimen');
        assert.equal(m.solarSelfConsumedKWh, before.solarSelfConsumedKWh);
        assert.equal(m.netExportCreditKWh, m.gridExportedKWh, `${distributor} ${mode}: se acredita todo lo inyectado`);
        assert.equal(m.retainedExportKWh, 0);
        const chargeUSD = r2(m.gridExportedKWh * charge / 60);
        assert.equal(m.gridUseChargeUSD, chargeUSD, `${distributor} ${mode} ${m.month}: cargo por kWh inyectado`);
      });
      // Precio escalar en SIE-007: factura sin sistema − factura con sistema a precio único, con neteo, arrastre del
      // crédito y liquidación anual del remanente (de fábrica 0): el excedente no se paga al precio de venta.
      assertFlatNetBilling(sie, distributor, 0.111, charge, 60, `${distributor} ${mode}`);
      assert.ok(sie.monthlyBreakdown.some((m) => m.gridExportedKWh > 0), 'el caso exporta');
    }
  }
  // Cifra a mano: EDENORTE, enero (legacy): 4 × 600 W en Santiago.
  const january = calculateProjectFinancialSummary(project({ netMeteringRegime: 'sie007_2026' }), 'legacy').monthlyBreakdown[0];
  assert.equal(january.gridUseChargeUSD, r2(january.gridExportedKWh * 4.02 / 60));
  // La tasa de cambio de la propuesta convierte el cargo.
  const fx58 = calculateProjectFinancialSummary({ ...project({ netMeteringRegime: 'sie007_2026', usdExchangeRate: 58 }), specs: { ...project({}).specs, dopExchangeRate: 58 } }, 'legacy').monthlyBreakdown[0];
  assert.equal(fx58.gridUseChargeUSD, r2(fx58.gridExportedKWh * 4.02 / 58));
  // 5. Tarifa con potencia (BTD) e inyección cero: cargo 0 en SIE-007; con BTD el ahorro sube frente a la retención.
  for (const mode of MODES) {
    const btdRates = { distributor: 'EDESUR' as const, tariffCode: 'BTD', energyCostPerKWh: 0.15 };
    const btd = calculateProjectFinancialSummary(project({ ...btdRates, netMeteringRegime: 'sie007_2026' }, 3000, { panelCount: 60, inverterPowerKW: 15, inverterCount: 2 }), mode);
    const btdLegacy = calculateProjectFinancialSummary(project(btdRates, 3000, { panelCount: 60, inverterPowerKW: 15, inverterCount: 2 }), mode);
    for (const m of btd.monthlyBreakdown) {
      assert.equal(m.gridUseChargeUSD, 0, `BTD ${mode}: sin cargo`);
      assert.equal(m.retainedExportKWh, 0);
    }
    assertFlatNetBilling(btd, 'EDESUR', 0.15, 0, 60, `BTD ${mode}`);
    // Sin excedente anual (sistema menor que el consumo) la ausencia de retención favorece a SIE-007.
    const btdFit = calculateProjectFinancialSummary(project({ ...btdRates, netMeteringRegime: 'sie007_2026' }, 3000, { panelCount: 30, inverterPowerKW: 15, inverterCount: 1 }), mode);
    const btdFitLegacy = calculateProjectFinancialSummary(project(btdRates, 3000, { panelCount: 30, inverterPowerKW: 15, inverterCount: 1 }), mode);
    assert.ok(btdFit.year1SavingsUSD > btdFitLegacy.year1SavingsUSD, 'BTD: sin retención del 25 %');
    // Con excedente anual, el remanente se liquida (0 de fábrica): no supera la factura sin sistema.
    assert.ok(btd.year1SavingsUSD <= 3000 * 12 * 0.15 + 0.01, 'BTD sobredimensionado: ahorro ≤ factura sin sistema');
    const zero = calculateProjectFinancialSummary(project({ distributor: 'EDEESTE', tariffCode: 'BTS2', isZeroExport: true, netMeteringRegime: 'sie007_2026' }, 800, { panelCount: 10 }), mode);
    const zeroLegacy = calculateProjectFinancialSummary(project({ distributor: 'EDEESTE', tariffCode: 'BTS2', isZeroExport: true }, 800, { panelCount: 10 }), mode);
    for (const m of zero.monthlyBreakdown) { assert.equal(m.gridExportedKWh, 0); assert.equal(m.gridUseChargeUSD, 0); }
    assert.equal(zero.year1SavingsUSD, zeroLegacy.year1SavingsUSD, 'inyección cero: mismas cifras en ambos regímenes');
  }
  // 6. Valor editado por propuesta (incluido 0 explícito).
  const edited = calculateProjectFinancialSummary(project({ netMeteringRegime: 'sie007_2026', gridUseChargeDOPPerKWh: 5 }), 'legacy').monthlyBreakdown[0];
  assert.equal(edited.gridUseChargeUSD, r2(edited.gridExportedKWh * 5 / 60));
  const free = calculateProjectFinancialSummary(project({ netMeteringRegime: 'sie007_2026', gridUseChargeDOPPerKWh: 0 }), 'legacy').monthlyBreakdown[0];
  assert.equal(free.gridUseChargeUSD, 0, '0 explícito se respeta');
  const invalid = calculateProjectFinancialSummary(project({ netMeteringRegime: 'sie007_2026', gridUseChargeDOPPerKWh: -3 }), 'legacy').monthlyBreakdown[0];
  assert.equal(invalid.gridUseChargeUSD, r2(invalid.gridExportedKWh * 4.02 / 60), 'un valor no válido usa el de fábrica');
  // 7. El régimen anterior no cambia: mismo resultado con el campo explícito o ausente, y sin `gridUseChargeUSD`.
  for (const mode of MODES) {
    const absent = calculateProjectFinancialSummary(project({}), mode);
    assert.deepEqual(calculateProjectFinancialSummary(project({ netMeteringRegime: 'legacy_retention', gridUseChargeDOPPerKWh: 9 }), mode), absent);
    assert.ok(absent.monthlyBreakdown.every((m) => !('gridUseChargeUSD' in m)), 'el desglose anterior no gana campos');
  }
  // 8. Serialización ida y vuelta: el régimen y el cargo sobreviven a JSON y dan las mismas cifras.
  const sieProject = project({ distributor: 'EDESUR', netMeteringRegime: 'sie007_2026', gridUseChargeDOPPerKWh: 3.5 });
  const roundTrip = JSON.parse(JSON.stringify(sieProject)) as ProjectSimulation;
  assert.equal(roundTrip.rates.netMeteringRegime, 'sie007_2026');
  assert.equal(roundTrip.rates.gridUseChargeDOPPerKWh, 3.5);
  assert.deepEqual(calculateProjectFinancialSummary(roundTrip, 'legacy'), calculateProjectFinancialSummary(sieProject, 'legacy'));
  // 9. Edición (ADR 0004): cambiar de distribuidora vuelve a sembrar el cargo de fábrica salvo que se editara a mano.
  const ctx = { equipmentCatalog: [] };
  const seeded = project({ distributor: 'EDESUR', netMeteringRegime: 'sie007_2026', gridUseChargeDOPPerKWh: 3.78 });
  assert.equal(applyProjectEdit(seeded, { kind: 'rates', patch: { distributor: 'EDENORTE' } }, ctx).rates.gridUseChargeDOPPerKWh, 4.02);
  assert.equal(applyProjectEdit({ ...seeded, rates: { ...seeded.rates, gridUseChargeDOPPerKWh: 3 } }, { kind: 'rates', patch: { distributor: 'EDENORTE' } }, ctx).rates.gridUseChargeDOPPerKWh, 3, 'valor manual se conserva');
  const legacyProject = project({ distributor: 'EDESUR' });
  const legacyEdited = applyProjectEdit(legacyProject, { kind: 'rates', patch: { distributor: 'EDENORTE' } }, ctx);
  assert.equal(legacyEdited.rates.gridUseChargeDOPPerKWh, undefined, 'el régimen anterior no gana el campo');
  assert.equal(legacyEdited.rates.netMeteringRegime, undefined);
  const switched = applyProjectEdit(legacyProject, { kind: 'rates', patch: { netMeteringRegime: 'sie007_2026' } }, ctx);
  assert.equal(switched.rates.gridUseChargeDOPPerKWh, 3.78, 'pasar a SIE-007 siembra el cargo de fábrica de la distribuidora');
  // 10. Propuestas nuevas nacen en SIE-007; importadas sin el campo quedan en el régimen anterior.
  const original = store.getState();
  try {
    store.setState({ projects: [], activeProjectId: '', defaultSimulationSettings: { ...DEFAULT_SIMULATION_SETTINGS } });
    store.getState().createNewProject({ name: 'Nueva', company: 'Cliente', province: 'Santiago', distributor: 'EDESUR', tariffCode: 'BTS1' });
    const created = store.getState().projects[0];
    assert.equal(created.rates.netMeteringRegime, 'sie007_2026', 'propuesta nueva: régimen SIE-007');
    assert.equal(created.rates.gridUseChargeDOPPerKWh, 3.78, 'propuesta nueva: cargo de fábrica de su distribuidora');
    store.setState({ projects: [] });
    assert.equal(store.getState().importProjectsFromJSON({ client: { name: 'Antigua' }, specs: {}, rates: { distributor: 'EDESUR' } }).success, true);
    const imported = store.getState().projects[0];
    assert.equal(resolveAssumptions(imported).netMeteringRegime, 'legacy_retention', 'importada sin campo: régimen anterior');
    store.setState({ projects: [] });
    store.getState().importProjectsFromJSON({ client: { name: 'Con régimen' }, specs: {}, rates: { distributor: 'EDESUR', netMeteringRegime: 'sie007_2026', gridUseChargeDOPPerKWh: 3.1 } });
    assert.equal(store.getState().projects[0].rates.netMeteringRegime, 'sie007_2026', 'importada con campo: lo conserva');
    assert.equal(store.getState().projects[0].rates.gridUseChargeDOPPerKWh, 3.1);
  } finally {
    store.setState(original, true);
  }
  // 11. Borrador de IA: el nuevo nace en SIE-007; el campo del esquema se valida.
  const draftBase = createAIProposalBase(BENCHMARK_PROJECT, DEFAULT_SIMULATION_SETTINGS, 'Santiago');
  const draft = normalizeProposalDraft({ clientName: 'IA', distributor: 'EDENORTE', tariffCode: 'BTS-1', monthlyConsumptionKWh: Array(12).fill(300), consumptionSource: 'observed', panels: [], inverters: [], batteries: [] }, []);
  const aiNew = prepareProposalDraftProject(draftBase, draft, DEFAULT_RD_TARIFF_MATRIX, { isNew: true });
  assert.equal(aiNew.rates.netMeteringRegime, 'sie007_2026');
  assert.equal(aiNew.rates.gridUseChargeDOPPerKWh, 4.02);
  const aiExisting = prepareProposalDraftProject(project({ distributor: 'EDENORTE' }), draft, DEFAULT_RD_TARIFF_MATRIX, { isNew: false });
  assert.equal(aiExisting.rates.netMeteringRegime, undefined, 'un borrador sobre una propuesta existente no cambia su régimen');
  const explicitDraft = normalizeProposalDraft({ clientName: 'IA', distributor: 'EDESUR', tariffCode: 'BTS1', monthlyConsumptionKWh: Array(12).fill(300), consumptionSource: 'observed', netMeteringRegime: 'legacy_retention', gridUseChargeDOPPerKWh: 3.5, panels: [], inverters: [], batteries: [] }, []);
  assert.equal(explicitDraft.netMeteringRegime, 'legacy_retention');
  assert.equal(explicitDraft.gridUseChargeDOPPerKWh, 3.5);
  const badDraft = normalizeProposalDraft({ clientName: 'IA', distributor: 'EDESUR', tariffCode: 'BTS1', monthlyConsumptionKWh: Array(12).fill(300), consumptionSource: 'observed', netMeteringRegime: 'nuevo', gridUseChargeDOPPerKWh: -1, panels: [], inverters: [], batteries: [] }, []);
  assert.equal(badDraft.netMeteringRegime, undefined);
  assert.equal(badDraft.gridUseChargeDOPPerKWh, undefined);
  assert.ok(badDraft.validationIssues?.some((i) => i.code === 'invalid_net_metering_regime'));
  assert.ok(badDraft.validationIssues?.some((i) => i.code === 'invalid_grid_use_charge'));
  // 12. Herramientas de agentes: el campo existe y se valida.
  assert.deepEqual(validateAssistantEdits([{ section: 'rates', field: 'netMeteringRegime', value: 'sie007_2026' }], 'project'), [{ section: 'rates', field: 'netMeteringRegime', value: 'sie007_2026' }]);
  assert.throws(() => validateAssistantEdits([{ section: 'rates', field: 'netMeteringRegime', value: 'sie007' }], 'project'));
  assert.deepEqual(validateAssistantEdits([{ section: 'rates', field: 'gridUseChargeDOPPerKWh', value: 4.5 }], 'project'), [{ section: 'rates', field: 'gridUseChargeDOPPerKWh', value: 4.5 }]);
  assert.throws(() => validateAssistantEdits([{ section: 'rates', field: 'gridUseChargeDOPPerKWh', value: 500 }], 'project'));
  const createTool = AGENT_TOOL_DEFINITIONS.find((t) => t.name === 'create_proposal');
  assert.deepEqual((createTool?.inputSchema as any).properties.netMeteringRegime.enum, ['legacy_retention', 'sie007_2026']);
  // 13. Nota regulatoria: en SIE-007 describe el cargo por kWh inyectado con su valor; el régimen anterior no cambia.
  const sieNote = regulatoryNoteDefault(createDocumentTextContext({ distributor: 'EDESUR', tariffCode: 'BTS1', gridExportFeePct: 25, netMeteringRegime: 'sie007_2026', gridUseChargeDOPPerKWh: 3.78 }));
  const p4 = sieNote.split('\n\n')[3];
  assert.ok(p4.includes('RD$3.78 por kWh inyectado'), p4);
  assert.ok(p4.includes('SIE-007-2026-REG'));
  assert.ok(!p4.includes('25%'), p4);
  assert.ok(sieNote.includes('estimado'), 'la nota advierte que el cargo es estimado');
  const btdSieNote = regulatoryNoteDefault(createDocumentTextContext({ distributor: 'EDESUR', tariffCode: 'BTD', gridExportFeePct: 25, netMeteringRegime: 'sie007_2026', gridUseChargeDOPPerKWh: 3.78 })).split('\n\n')[3];
  assert.ok(btdSieNote.includes('no aplica el cargo por derecho de uso de la red') && !btdSieNote.includes('descuenta un 25%'), btdSieNote);
  const legacyNote = regulatoryNoteDefault(createDocumentTextContext({ distributor: 'EDESUR', tariffCode: 'BTS1', gridExportFeePct: 25 }));
  assert.ok(legacyNote.includes('equivalente al 25% del valor de la energía excedente exportada'));
  // 14. Selector de régimen: política de la organización (local sin sesión), visible por defecto; ya no es del equipo.
  const selector = APPLICATION_FEATURES.find((f) => f.id === 'netMeteringRegimeSelector');
  assert.ok(selector && selector.defaultEnabled === true && selector.available && selector.stage === 'beta');
  assert.ok(!DEVICE_APPLICATION_FEATURES.some((f) => (f.id as string) === 'netMeteringRegimeSelector'));
  assert.deepEqual(DEFAULT_FEATURE_SETTINGS, { selfConsumptionProjection: false, netMeteringRegimeSelector: true, quotations: true });
  // Política de una sola clave (API o cliente anteriores): se lee y el selector queda visible.
  assert.deepEqual(normalizeFeatureSettings({ selfConsumptionProjection: true }), { selfConsumptionProjection: true, netMeteringRegimeSelector: true, quotations: true });
  assert.equal(isCompatibleFeatureSettings({ selfConsumptionProjection: false }), true);
  assert.equal(isCompatibleFeatureSettings({ selfConsumptionProjection: false, netMeteringRegimeSelector: false }), true);
  assert.equal(isCompatibleFeatureSettings({ selfConsumptionProjection: false, other: true }), false);
  // Al guardar solo vale la forma completa (hoy tres claves, con `quotations`): un cliente anterior no puede sobrescribir las claves nuevas.
  assert.equal(isFeatureSettings({ selfConsumptionProjection: true }), false);
  assert.equal(isFeatureSettings({ selfConsumptionProjection: true, netMeteringRegimeSelector: false }), false);
  assert.equal(isFeatureSettings({ selfConsumptionProjection: true, netMeteringRegimeSelector: false, quotations: true }), true);
  assert.equal(netMeteringRegimeSelectorVisible(DEFAULT_FEATURE_SETTINGS), true);
  assert.equal(netMeteringRegimeSelectorVisible({ selfConsumptionProjection: false, netMeteringRegimeSelector: false, quotations: true }), false);
  {
    const snapshot = store.getState();
    try {
      // Sin sesión: preferencia local (por defecto visible).
      store.setState({ syncSettings: { ...snapshot.syncSettings, currentUser: null, authToken: null }, localFeatureSettings: { ...DEFAULT_FEATURE_SETTINGS } });
      assert.equal(netMeteringRegimeSelectorVisible(effectiveFeatureSettings(store.getState())), true);
      // Con sesión y sin política consultada: valor por defecto (visible).
      const user = { id: 'u', name: 'QA', email: 'qa@example.invalid', role: 'ADMIN' as const, organizationId: 'org-x' };
      store.setState({ syncSettings: { ...snapshot.syncSettings, serverUrl: 'https://qa.example.invalid', authToken: 't', currentUser: user }, organizationFeaturePolicies: {} });
      assert.equal(netMeteringRegimeSelectorVisible(effectiveFeatureSettings(store.getState())), true);
      // La política de la organización manda.
      store.setState({ organizationFeaturePolicies: { [featureScope('https://qa.example.invalid', 'org-x')]: { organizationId: 'org-x', version: 3, settings: { selfConsumptionProjection: false, netMeteringRegimeSelector: false, quotations: true } } } });
      assert.equal(netMeteringRegimeSelectorVisible(effectiveFeatureSettings(store.getState())), false);
    } finally {
      store.setState(snapshot, true);
    }
  }
  // 15. (B) Borrador de IA: un nuevo en `legacy_retention` no gana cargo; sobre una propuesta SIE-007 existente, cambiar
  // de distribuidora lleva el cargo de fábrica al de la nueva (misma regla que la edición).
  const legacyDraft = normalizeProposalDraft({ clientName: 'IA', distributor: 'EDENORTE', tariffCode: 'BTS1', monthlyConsumptionKWh: Array(12).fill(300), consumptionSource: 'observed', netMeteringRegime: 'legacy_retention', panels: [], inverters: [], batteries: [] }, []);
  const aiLegacyNew = prepareProposalDraftProject(draftBase, legacyDraft, DEFAULT_RD_TARIFF_MATRIX, { isNew: true });
  assert.equal(aiLegacyNew.rates.netMeteringRegime, 'legacy_retention');
  assert.equal(aiLegacyNew.rates.gridUseChargeDOPPerKWh, undefined, 'régimen anterior explícito: sin cargo sembrado');
  const sieExisting = project({ distributor: 'EDESUR', netMeteringRegime: 'sie007_2026', gridUseChargeDOPPerKWh: 3.78 });
  assert.equal(prepareProposalDraftProject(sieExisting, draft, DEFAULT_RD_TARIFF_MATRIX, { isNew: false }).rates.gridUseChargeDOPPerKWh, 4.02, 'EDESUR → EDENORTE: cargo de fábrica de la nueva');
  assert.equal(prepareProposalDraftProject({ ...sieExisting, rates: { ...sieExisting.rates, gridUseChargeDOPPerKWh: 3.3 } }, draft, DEFAULT_RD_TARIFF_MATRIX, { isNew: false }).rates.gridUseChargeDOPPerKWh, 3.3, 'cargo editado se conserva');
  // 16. (C, F) Edición: un cargo no numérico se descarta; fuera de rango se acota a 0–100.
  const sieEdit = project({ distributor: 'EDESUR', netMeteringRegime: 'sie007_2026', gridUseChargeDOPPerKWh: 3.5 });
  assert.equal(applyProjectEdit(sieEdit, { kind: 'rates', patch: { gridUseChargeDOPPerKWh: -2 } }, ctx).rates.gridUseChargeDOPPerKWh, 0);
  assert.equal(applyProjectEdit(sieEdit, { kind: 'rates', patch: { gridUseChargeDOPPerKWh: 500 } }, ctx).rates.gridUseChargeDOPPerKWh, 100);
  assert.equal(applyProjectEdit(sieEdit, { kind: 'rates', patch: { gridUseChargeDOPPerKWh: NaN } }, ctx).rates.gridUseChargeDOPPerKWh, 3.5, 'NaN se descarta');
  assert.equal(applyProjectEdit(sieEdit, { kind: 'rates', patch: { gridUseChargeDOPPerKWh: '4' as never } }, ctx).rates.gridUseChargeDOPPerKWh, 3.5, 'texto se descarta');
  // SIE-007 (EDESUR, fábrica) → anterior → cambio a EDENORTE → SIE-007: el cargo es el de EDENORTE, no el de EDESUR.
  let chain = applyProjectEdit(project({ distributor: 'EDESUR', netMeteringRegime: 'sie007_2026', gridUseChargeDOPPerKWh: 3.78 }), { kind: 'rates', patch: { netMeteringRegime: 'legacy_retention' } }, ctx);
  chain = applyProjectEdit(chain, { kind: 'rates', patch: { distributor: 'EDENORTE' } }, ctx);
  chain = applyProjectEdit(chain, { kind: 'rates', patch: { netMeteringRegime: 'sie007_2026' } }, ctx);
  assert.equal(chain.rates.gridUseChargeDOPPerKWh, 4.02);
  // Cambiar la distribuidora impresa del cliente (client.distributor) no toca el cargo: el cálculo lee rates.distributor.
  assert.equal(applyProjectEdit(sieEdit, { kind: 'client', patch: { distributor: 'EDENORTE' } }, ctx).rates.gridUseChargeDOPPerKWh, 3.5);
  // 16b. El régimen anterior no gana el campo (ni con un cargo en el mismo cambio) salvo que ya existiera.
  const legacyNoField = applyProjectEdit(project({ distributor: 'EDESUR' }), { kind: 'rates', patch: { netMeteringRegime: 'legacy_retention', gridUseChargeDOPPerKWh: 5 } }, ctx);
  assert.equal('gridUseChargeDOPPerKWh' in legacyNoField.rates && legacyNoField.rates.gridUseChargeDOPPerKWh !== undefined, false, 'régimen anterior sin campo: no lo gana');
  assert.equal(applyProjectEdit(project({ distributor: 'EDESUR', gridUseChargeDOPPerKWh: 3 }), { kind: 'rates', patch: { gridUseChargeDOPPerKWh: 5 } }, ctx).rates.gridUseChargeDOPPerKWh, 5, 'régimen anterior con campo existente: se edita');
  // Un borrador nuevo en el régimen anterior no hereda el cargo de la plantilla base.
  const baseWithCharge = { ...draftBase, rates: { ...draftBase.rates, gridUseChargeDOPPerKWh: 3.3 } };
  assert.equal(prepareProposalDraftProject(baseWithCharge, legacyDraft, DEFAULT_RD_TARIFF_MATRIX, { isNew: true }).rates.gridUseChargeDOPPerKWh, undefined, 'borrador nuevo anterior: sin cargo heredado');
  assert.equal(prepareProposalDraftProject(baseWithCharge, draft, DEFAULT_RD_TARIFF_MATRIX, { isNew: true }).rates.gridUseChargeDOPPerKWh, 4.02, 'borrador nuevo SIE-007: cargo de fábrica, no el de la plantilla');
  // 16c. Un `gridUseChargeDOPPerKWh: undefined` explícito es «sin cambio»: no borra un cargo manual ni lo resiembra.
  const manual = project({ distributor: 'EDESUR', netMeteringRegime: 'sie007_2026', gridUseChargeDOPPerKWh: 3.3 });
  assert.equal(applyProjectEdit(manual, { kind: 'rates', patch: { distributor: 'EDENORTE', gridUseChargeDOPPerKWh: undefined } }, ctx).rates.gridUseChargeDOPPerKWh, 3.3);
  assert.equal(applyProjectEdit(manual, { kind: 'rates', patch: { targetCoveragePct: 90, gridUseChargeDOPPerKWh: undefined } }, ctx).rates.gridUseChargeDOPPerKWh, 3.3);
  // 17. (E) Nota SIE-007 con inyección cero o con cargo 0: sin «RD$0.00 por kWh… estimado».
  const zeroExportNote = regulatoryNoteDefault(createDocumentTextContext({ distributor: 'EDESUR', tariffCode: 'BTS1', isZeroExport: true, netMeteringRegime: 'sie007_2026', gridUseChargeDOPPerKWh: 3.78 })).split('\n\n')[3];
  assert.ok(/antivertido/.test(zeroExportNote) && /autoconsumo/.test(zeroExportNote) && !zeroExportNote.includes('por kWh inyectado'), zeroExportNote);
  const zeroChargeNote = regulatoryNoteDefault(createDocumentTextContext({ distributor: 'EDESUR', tariffCode: 'BTS1', netMeteringRegime: 'sie007_2026', gridUseChargeDOPPerKWh: 0 })).split('\n\n')[3];
  assert.ok(!zeroChargeNote.includes('RD$0.00') && !zeroChargeNote.includes('estimado'), zeroChargeNote);
  assert.ok(zeroChargeNote.includes('no considera'), zeroChargeNote);
  // 17b. Un cargo positivo que redondea a 0.00 se trata como 0 (mismo umbral en la nota y en el dock).
  const tinyNote = regulatoryNoteDefault(createDocumentTextContext({ distributor: 'EDESUR', tariffCode: 'BTS1', netMeteringRegime: 'sie007_2026', gridUseChargeDOPPerKWh: 0.004 })).split('\n\n')[3];
  assert.ok(!tinyNote.includes('RD$0.00') && tinyNote.includes('no considera'), tinyNote);
  assert.equal(chargeRoundsToZero(0.004), true);
  assert.equal(chargeRoundsToZero(0.005), false);
  assert.equal(chargeRoundsToZero(0), true);
  // (9) Texto del campo del dock: vacío o a medio escribir no se guarda (no se convierte en 0 en silencio).
  for (const text of ['', ' ', '.', '-', 'abc']) assert.equal(parseGridUseChargeInput(text), undefined, JSON.stringify(text));
  assert.equal(parseGridUseChargeInput('3.'), 3);
  assert.equal(parseGridUseChargeInput('0'), 0);
  assert.equal(parseGridUseChargeInput('-4'), 0);
  assert.equal(parseGridUseChargeInput('250'), 100);
  // 18. (K) Las herramientas de catálogo no pueden editar el régimen ni el cargo.
  assert.throws(() => validateAssistantEdits([{ section: 'equipment', field: 'netMeteringRegime', value: 'sie007_2026' }], 'equipment'));
  assert.throws(() => validateAssistantEdits([{ section: 'equipment', field: 'gridUseChargeDOPPerKWh', value: 3 }], 'equipment'));
  assert.throws(() => validateAssistantEdits([{ section: 'rates', field: 'netMeteringRegime', value: 'sie007_2026' }], 'equipment'));
  assert.throws(() => validateAssistantEdits([{ section: 'client', field: 'netMeteringRegime', value: 'sie007_2026' }], 'project'));
});

await section('Sie007Upgrade', async () => {
  /**
   * Fase 7 del plan tarifario: propuestas existentes en el régimen anterior (`legacy_retention`).
   * EDESUR comunicó que desde el 1/11/2026 aplica SIE-007-2026 también a los clientes en medición neta anteriores a
   * octubre de 2021. Postura: conservadora y provisional; nada migra solo, la actualización es una acción explícita con
   * deshacer y el régimen anterior sigue disponible.
   */
  // Las tarjetas del listado importan hojas de estilo; node solo necesita que no existan.
  registerHooks({ load: (url, context, next) => url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : next(url, context) });
  const { useSimulationStore: store } = await import('../store/useSimulationStore');
  const { RatesFields } = await import('../components/simulator/params/sections/rates/RatesFields');
  const { LegacyRegimeBadge } = await import('../features/proposals/LegacyRegimeBadge');
  const { ProjectDocumentList } = await import('../components/dashboard/ProjectDocumentList');
  const h = React.createElement;
  const noop = () => {};
  const specs = migrateLegacySpecs({
    isDetailed: true, pricePerWattUSD: 1.13, panelPowerW: 600, panelCount: 4, autoCalculatePanels: false, panelBrandModel: 'Panel (600W)',
    inverterPowerKW: 5, inverterCount: 1, inverterBrandModel: 'Inversor (5 kW)', hasBattery: false, batteryCapacityKWh: 0, batteryCount: 0,
    dopExchangeRate: 60, saleMarginMultiplier: 1.25, panelUnitPriceUSD: 100, inverterUnitPriceUSD: 1500, batteryUnitPriceUSD: 2000,
    installationUnitPriceUSD: 170, systemLosses: 14, annualDegradation: 0.5, batteryDOD: 90,
  } as LegacyProjectSpecs);
  /** Propuesta guardada antes de la fase 2: sin `netMeteringRegime` ni `gridUseChargeDOPPerKWh`. */
  const legacyRates = (overrides: Partial<UtilityRates> = {}): UtilityRates => {
    const rates: UtilityRates = {
      energyCostPerKWh: 0.21, distributor: 'EDESUR', targetCoveragePct: 95, tariffCode: 'BTS1', currency: 'USD', usdExchangeRate: 60,
      gridExportFeePct: 25, annualEnergyInflationPct: 3.5, ...overrides,
    };
    for (const key of Object.keys(rates) as (keyof UtilityRates)[]) if (rates[key] === undefined) delete rates[key];
    return rates;
  };
  const project = (rates: Partial<UtilityRates> = {}, extra: Partial<ProjectSimulation> = {}): ProjectSimulation => ({
    ...structuredClone(BENCHMARK_PROJECT),
    id: 'fase7',
    status: 'Draft',
    client: { ...structuredClone(BENCHMARK_PROJECT.client), name: 'Cliente fase 7', projectId: 'SP-F7', distributor: rates.distributor ?? 'EDESUR', tariffCode: rates.tariffCode ?? 'BTS1' },
    specs: structuredClone(specs),
    rates: legacyRates(rates),
    financials: { ...structuredClone(BENCHMARK_PROJECT.financials), customITBISSavedUSD: 0 },
    monthlyConsumption: Array(12).fill(350),
    ...extra,
  });
  // ── 1. ¿Se ofrece? Régimen, conexión y tarifa ────────────────────────────────────────────────
  assert.equal(canOfferSie007Upgrade(legacyRates()), true, 'sin campo de régimen (lo guardado) e inyección a red: se ofrece');
  assert.equal(canOfferSie007Upgrade(legacyRates({ netMeteringRegime: 'legacy_retention' })), true, 'régimen anterior explícito: se ofrece');
  assert.equal(canOfferSie007Upgrade(legacyRates({ netMeteringRegime: 'desconocido' as never })), true, 'régimen desconocido = anterior');
  assert.equal(canOfferSie007Upgrade(legacyRates({ gridConnection: 'grid_export', isZeroExport: false })), true, 'conexión a red explícita');
  assert.equal(canOfferSie007Upgrade(legacyRates({ netMeteringRegime: 'sie007_2026' })), false, 'ya en SIE-007-2026: no');
  assert.equal(canOfferSie007Upgrade(legacyRates({ isZeroExport: true })), false, 'inyección cero (campo heredado): no');
  assert.equal(canOfferSie007Upgrade(legacyRates({ gridConnection: 'zero_export', isZeroExport: true })), false, 'inyección cero: no');
  assert.equal(canOfferSie007Upgrade(legacyRates({ gridConnection: 'off_grid', isZeroExport: true })), false, 'aislado: no');
  for (const code of ['BTD', 'BTH', 'MTD1', 'MTD2', 'MTH']) {
    assert.equal(canOfferSie007Upgrade(legacyRates({ tariffCode: code })), false, `tarifa con cargo de potencia ${code}: no`);
  }
  assert.equal(canOfferSie007Upgrade(legacyRates({ distributor: 'CEPM', tariffCode: 'RBT-2' })), false, 'CEPM RBT-2 (potencia): no');
  assert.equal(canOfferSie007Upgrade(legacyRates({ distributor: 'CEPM', tariffCode: 'RBT-1' })), true, 'CEPM RBT-1 (un solo precio): sí');
  assert.equal(canOfferSie007Upgrade(legacyRates({ tariffCode: 'BTS2' })), true, 'BTS-2: sí');
  assert.equal(canOfferSie007Upgrade(legacyRates({ tariffCode: 'XYZ' })), true, 'tarifa sin clasificar: sí (mismo criterio conservador que el cargo)');
  assert.equal(canOfferSie007Upgrade(null), false, 'sin tarifas: no');
  assert.equal(planSie007Upgrade(legacyRates({ netMeteringRegime: 'sie007_2026' })), null, 'sin oferta no hay plan');
  // ── 2. El parche: régimen y cargo de fábrica por distribuidora; respeta un cargo válido guardado ──
  const FACTORY = { EDESUR: 3.78, EDENORTE: 4.02, EDEESTE: 3.88, CEPM: 5.73 } as const;
  for (const [distributor, charge] of Object.entries(FACTORY) as [keyof typeof FACTORY, number][]) {
    const tariffCode = distributor === 'CEPM' ? 'RBT-1' : 'BTS1';
    const rates = legacyRates({ distributor, tariffCode });
    assert.deepEqual(sie007UpgradePatch(rates), { netMeteringRegime: 'sie007_2026', gridUseChargeDOPPerKWh: charge }, `${distributor}: siembra el cargo de fábrica`);
    const edited = applyProjectEdit(project({ distributor, tariffCode }), { kind: 'rates', patch: sie007UpgradePatch(rates) }, { equipmentCatalog: [] });
    assert.equal(edited.rates.netMeteringRegime, 'sie007_2026', `${distributor}: régimen nuevo`);
    assert.equal(edited.rates.gridUseChargeDOPPerKWh, charge, `${distributor}: cargo de fábrica tras applyProjectEdit`);
  }
  assert.deepEqual(sie007UpgradePatch(legacyRates({ gridUseChargeDOPPerKWh: 2.5 })), { netMeteringRegime: 'sie007_2026' }, 'un cargo válido guardado no se pisa');
  assert.deepEqual(sie007UpgradePatch(legacyRates({ gridUseChargeDOPPerKWh: 0 })), { netMeteringRegime: 'sie007_2026' }, 'un 0 explícito es válido y se respeta');
  assert.deepEqual(sie007UpgradePatch(legacyRates({ gridUseChargeDOPPerKWh: 150 })), { netMeteringRegime: 'sie007_2026', gridUseChargeDOPPerKWh: 3.78 }, 'un cargo fuera de rango se sustituye por el de fábrica');
  assert.deepEqual(sie007UpgradePatch(legacyRates({ gridUseChargeDOPPerKWh: Number.NaN })), { netMeteringRegime: 'sie007_2026', gridUseChargeDOPPerKWh: 3.78 }, 'un cargo no numérico, también');
  {
    const before = project({ gridUseChargeDOPPerKWh: 2.5 });
    const edited = applyProjectEdit(before, { kind: 'rates', patch: sie007UpgradePatch(before.rates) }, { equipmentCatalog: [] });
    assert.equal(edited.rates.gridUseChargeDOPPerKWh, 2.5, 'applyProjectEdit conserva el cargo guardado');
  }
  { // El precio de la energía y su procedencia no cambian: «Aplicar tarifa oficial» sigue siendo una acción aparte.
    const before = project({ energyCostPerKWh: 0.177, energyRateSource: 'manual' });
    const edited = applyProjectEdit(before, { kind: 'rates', patch: sie007UpgradePatch(before.rates) }, { equipmentCatalog: [] });
    assert.equal(edited.rates.energyCostPerKWh, 0.177, 'el precio no cambia');
    assert.equal(edited.rates.energyRateSource, 'manual', 'ni su procedencia');
    assert.equal(edited.rates.billingTariff, undefined, 'ni se guarda una fila de facturación');
    assert.equal(edited.rates.gridExportFeePct, 25, 'la retención guardada queda intacta (volver al régimen anterior la recupera)');
  }
  // ── 3. El plan: cargo resultante y mención de «Aplicar tarifa oficial» ──────────────────────────
  const officialRow = referenceBillingTariff(DEFAULT_RD_TARIFF_MATRIX, 'EDESUR', 'BTS1');
  assert.ok(officialRow, 'la matriz de fábrica tiene la fila EDESUR BTS-1');
  const referencePatch: Partial<UtilityRates> = { energyCostPerKWh: 0.2, energyRateSource: 'reference', billingTariff: officialRow };
  {
    const plan = planSie007Upgrade(legacyRates({ energyRateSource: 'manual' }), referencePatch)!;
    assert.ok(plan);
    assert.deepEqual(plan.patch, { netMeteringRegime: 'sie007_2026', gridUseChargeDOPPerKWh: 3.78 });
    assert.equal(plan.chargeDOPPerKWh, 3.78);
    assert.equal(plan.seedsFactoryCharge, true);
    assert.equal(plan.factory.resolutionCode, 'SIE-121-2026-TF');
    assert.equal(plan.valuesByBlocks, false, 'precio tecleado: tras actualizar se sigue valorando con el escalar');
    assert.equal(plan.suggestOfficialTariff, true, 'la tarifa oficial permitiría bloques: se menciona, sin aplicarla');
  }
  {
    const plan = planSie007Upgrade(legacyRates({ gridUseChargeDOPPerKWh: 2.5 }), referencePatch)!;
    assert.equal(plan.seedsFactoryCharge, false);
    assert.equal(plan.chargeDOPPerKWh, 2.5, 'cargo guardado');
  }
  {
    const plan = planSie007Upgrade(legacyRates({ energyRateSource: 'reference', billingTariff: officialRow }), referencePatch)!;
    assert.equal(plan.valuesByBlocks, true, 'con la tarifa oficial ya guardada, la energía pasa a valorarse por bloques');
    assert.equal(plan.suggestOfficialTariff, false, 'y no hace falta mencionar «Aplicar tarifa oficial»');
  }
  {
    assert.equal(planSie007Upgrade(legacyRates({ energyRateSource: 'manual' }))!.suggestOfficialTariff, false, 'sin parche de referencia no se menciona');
    const noRow = planSie007Upgrade(legacyRates({ tariffCode: 'XYZ' }), { energyCostPerKWh: 0.2, energyRateSource: 'reference', billingTariff: undefined })!;
    assert.equal(noRow.suggestOfficialTariff, false, 'sin fila oficial exacta no hay bloques que sugerir');
  }
  // ── 4. Insignia «Régimen anterior» en el listado: solo propuestas abiertas ─────────────────────
  assert.equal(isOpenProposal(project()), true, 'borrador en espera: abierta');
  assert.equal(isOpenProposal(project({}, { status: 'Final' })), true, 'Final sin decisión: abierta');
  assert.equal(isOpenProposal(project({}, { commercial: { status: 'test', note: '' } })), true, 'de prueba: abierta');
  assert.equal(isOpenProposal(project({}, { status: 'Archived' })), false, 'archivada: cerrada');
  assert.equal(isOpenProposal(project({}, { commercial: { status: 'approved', note: '' } })), false, 'aprobada: cerrada');
  assert.equal(isOpenProposal(project({}, { commercial: { status: 'rejected', note: '' } })), false, 'rechazada: cerrada');
  assert.equal(isOpenProposal(project({}, { isDeleted: true })), false, 'en papelera: no');
  assert.equal(showsLegacyRegimeBadge(project()), true, 'abierta, régimen anterior e inyección a red');
  assert.equal(showsLegacyRegimeBadge(project({ netMeteringRegime: 'sie007_2026' })), false, 'SIE-007-2026: sin insignia');
  assert.equal(showsLegacyRegimeBadge(project({ gridConnection: 'zero_export', isZeroExport: true })), false, 'inyección cero: sin insignia');
  assert.equal(showsLegacyRegimeBadge(project({ gridConnection: 'off_grid', isZeroExport: true })), false, 'aislado: sin insignia');
  assert.equal(showsLegacyRegimeBadge(project({ tariffCode: 'BTD' })), false, 'tarifa con potencia: sin insignia');
  assert.equal(showsLegacyRegimeBadge(project({}, { commercial: { status: 'approved', note: '' } })), false, 'aprobada: sin insignia');
  {
    const html = renderToStaticMarkup(h(LegacyRegimeBadge, { project: project() }));
    assert.match(html, /data-legacy-regime-badge/);
    assert.ok(html.includes(LEGACY_REGIME_BADGE_LABEL), 'texto «Régimen anterior»');
    assert.equal(LEGACY_REGIME_BADGE_LABEL, 'Régimen anterior');
    assert.match(html, /title="[^"]*SIE-007-2026[^"]*"/, 'tooltip explicativo');
    assert.match(html, /title="[^"]*no cambian[^"]*"/, 'el tooltip dice que lo guardado no cambia solo');
    assert.equal(renderToStaticMarkup(h(LegacyRegimeBadge, { project: project({ netMeteringRegime: 'sie007_2026' }) })), '', 'sin insignia no se pinta nada');
  }
  { // El listado la muestra y mostrarla no escribe nada.
    const legacy = project();
    const current = { ...project({ netMeteringRegime: 'sie007_2026', gridUseChargeDOPPerKWh: 3.78 }), id: 'fase7-b', client: { ...legacy.client, name: 'Cliente vigente' } };
    const before = store.getState().projects;
    const html = renderToStaticMarkup(h(ProjectDocumentList, { projects: [legacy, current] }));
    assert.equal((html.match(/data-legacy-regime-badge/g) ?? []).length, 1, 'una sola insignia: la propuesta del régimen anterior');
    assert.equal(store.getState().projects, before, 'pintar el listado no escribe en el store');
    assert.equal('netMeteringRegime' in legacy.rates, false, 'ni toca la propuesta');
  }
  // ── 5. El aviso del dock ────────────────────────────────────────────────────────────────────
  const renderRates = (p: ProjectSimulation, showRegimeSelector = true) =>
    renderToStaticMarkup(h(RatesFields, { project: p, projectionEnabled: false, updateRates: noop, updateSpecs: noop, showRegimeSelector } as never));
  {
    const html = renderRates(project({ energyRateSource: 'manual' }));
    assert.match(html, /data-sie007-upgrade/, 'régimen anterior con red: aviso visible');
    assert.match(html, /Actualizar a SIE-007-2026/, 'con el botón');
    assert.match(html, /RD\$3\.78/, 'menciona el cargo de fábrica que se sembrará');
    assert.match(html, /Aplicar tarifa oficial/, 'menciona que «Aplicar tarifa oficial» existe');
    assert.match(html, /EDESUR/, 'cita el comunicado de EDESUR (en el tooltip)');
    assert.match(html, /data-sie007-upgrade[^>]*>.{0,400}Actualizar a SIE-007-2026/s, 'botón en una línea compacta');
    assert.doesNotMatch(html, /data-sie007-upgrade[^>]*(border|rounded-md border|space-y)/, 'sin recuadro grande');
  }
  assert.doesNotMatch(renderRates(project({ netMeteringRegime: 'sie007_2026', gridUseChargeDOPPerKWh: 3.78 })), /data-sie007-upgrade/, 'SIE-007-2026: sin aviso');
  assert.doesNotMatch(renderRates(project({ gridConnection: 'zero_export', isZeroExport: true })), /data-sie007-upgrade/, 'inyección cero: sin aviso');
  assert.doesNotMatch(renderRates(project({ gridConnection: 'off_grid', isZeroExport: true })), /data-sie007-upgrade/, 'aislado: sin aviso');
  assert.doesNotMatch(renderRates(project({ tariffCode: 'BTD' })), /data-sie007-upgrade/, 'tarifa con potencia: sin aviso');
  assert.doesNotMatch(renderRates(project(), false), /data-sie007-upgrade/, 'la organización oculta el selector de régimen: sin aviso');
  // ── 6. Pulsar «Actualizar» pasa por el store (applyProjectEdit) y deshacer devuelve el estado previo exacto ──
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const UNDO_DEBOUNCE_MS = 700; // el diario agrupa las ediciones seguidas en una ventana de 600 ms
  {
    const original = store.getState();
    const saved = project({ energyRateSource: 'manual' }, { id: 'fase7-undo' });
    const savedRates = structuredClone(saved.rates);
    try {
      store.setState({ projects: [structuredClone(saved)], activeProjectId: saved.id, equipmentCatalog: [], undoHistory: EMPTY_UNDO_HISTORY, canUndo: false, canRedo: false, triggerAutoSync: noop });
      store.getState().setActiveProject(saved.id, 'simulator');
      const plan = planSie007Upgrade(store.getState().projects[0].rates)!;
      store.getState().updateRates(plan.patch);
      await wait(UNDO_DEBOUNCE_MS);
      const upgraded = store.getState().projects[0];
      assert.equal(upgraded.rates.netMeteringRegime, 'sie007_2026');
      assert.equal(upgraded.rates.gridUseChargeDOPPerKWh, 3.78);
      assert.equal(store.getState().canUndo, true, 'la actualización deja una entrada de deshacer');
      store.getState().undo();
      const restored = store.getState().projects[0];
      assert.deepEqual(restored.rates, savedRates, 'deshacer devuelve las tarifas exactas');
      assert.equal('netMeteringRegime' in restored.rates, false, 'sin el campo de régimen');
      assert.equal('gridUseChargeDOPPerKWh' in restored.rates, false, 'ni el cargo');
      // Deshacer solo restaura las rutas del paso (aquí, las tarifas): el resto queda tal cual estaba, sin pasar por JSON.
      const asJson = <T>(value: T): T => JSON.parse(JSON.stringify(value));
      assert.deepEqual(asJson(restored.specs), asJson(saved.specs), 'specs intactas');
      assert.deepEqual(restored.specs, upgraded.specs, 'deshacer no toca las specs');
      assert.deepEqual(asJson(restored.financials), asJson(saved.financials), 'finanzas intactas');
      assert.deepEqual(restored.financials, upgraded.financials, 'ni las finanzas');
      assert.deepEqual(restored.monthlyConsumption, saved.monthlyConsumption, 'consumo intacto');
    } finally {
      store.setState(original, true);
    }
  }
});

await section('NetMeteringRegime', async () => {
  /**
   * Caracterización del régimen de medición neta ACTUAL (fase 0 del plan tarifario).
   *
   * Fija ahorro, exportación, retención y factura neta del motor para los casos que las fases siguientes
   * van a tocar (BTS-1 bajo y sobre 700 kWh, BTD, inyección cero y batería), en modo legacy y en la proyección
   * física de autoconsumo. Es la red de seguridad: una propuesta guardada debe dar exactamente estas cifras
   * aunque cambien la matriz de fábrica, la tarifa de referencia o el texto regulatorio.
   *
   * Para volver a capturar las cifras (solo si el cambio de motor es intencional): `CAPTURE=1 npx tsx --import ./scripts/testEnvironment.ts src/tests/testTariffsSuite.ts` (sección NetMeteringRegime).
   */
  const legacySpecs = (overrides: Partial<LegacyProjectSpecs>): LegacyProjectSpecs => ({
    isDetailed: true,
    pricePerWattUSD: 1.13,
    panelPowerW: 600,
    panelCount: 10,
    autoCalculatePanels: false,
    panelBrandModel: 'Panel Caracterización (600W)',
    inverterPowerKW: 5,
    inverterCount: 1,
    inverterBrandModel: 'Inversor Caracterización (5 kW)',
    hasBattery: false,
    batteryCapacityKWh: 0,
    batteryCount: 0,
    dopExchangeRate: 60,
    saleMarginMultiplier: 1.25,
    panelUnitPriceUSD: 100,
    inverterUnitPriceUSD: 1500,
    batteryUnitPriceUSD: 2000,
    installationUnitPriceUSD: 170,
    systemLosses: 14,
    annualDegradation: 0.5,
    batteryDOD: 90,
    ...overrides,
  }) as LegacyProjectSpecs;
  const project = (id: string, specs: Partial<LegacyProjectSpecs>, rates: Partial<UtilityRates>, monthlyKWh: number): ProjectSimulation => ({
    ...structuredClone(BENCHMARK_PROJECT),
    id,
    client: { ...structuredClone(BENCHMARK_PROJECT.client), province: 'Santiago', distributor: rates.distributor ?? 'EDESUR', tariffCode: rates.tariffCode ?? 'BTS1' },
    specs: migrateLegacySpecs(legacySpecs(specs)),
    rates: {
      energyCostPerKWh: 0.2,
      distributor: 'EDESUR',
      targetCoveragePct: 95,
      tariffCode: 'BTS1',
      currency: 'USD',
      usdExchangeRate: 60,
      gridExportFeePct: 25,
      annualEnergyInflationPct: 3.5,
      ...rates,
    },
    financials: { ...structuredClone(BENCHMARK_PROJECT.financials), customITBISSavedUSD: 0 },
    monthlyConsumption: Array(12).fill(monthlyKWh),
  });
  /** Cinco suministros típicos; tarifas escalares guardadas en la propuesta (USD/kWh), como hoy. */
  const CASES: Record<string, ProjectSimulation> = {
    // EDENORTE BTS-1 de poco consumo: 6.68 RD$/kWh ≈ 0.111 USD; exporta buena parte de lo que produce.
    bts1Low: project('bts1-low', { panelCount: 4 }, { distributor: 'EDENORTE', tariffCode: 'BTS1', energyCostPerKWh: 0.111 }, 250),
    // EDESUR BTS-1 por encima de 700 kWh.
    bts1High: project('bts1-high', { panelCount: 9 }, { distributor: 'EDESUR', tariffCode: 'BTS1', energyCostPerKWh: 0.188 }, 1000),
    // EDESUR BTD (tarifa con potencia), excedente grande.
    btd: project('btd', { panelCount: 60, inverterPowerKW: 15, inverterCount: 2 }, { distributor: 'EDESUR', tariffCode: 'BTD', energyCostPerKWh: 0.15 }, 3000),
    // EDEESTE BTS-2 con inyección cero.
    zeroExport: project('zero-export', { panelCount: 10 }, { distributor: 'EDEESTE', tariffCode: 'BTS2', energyCostPerKWh: 0.22, isZeroExport: true }, 800),
    // EDEESTE BTS-1 con banco de baterías.
    battery: project('battery', { panelCount: 14, hasBattery: true, batteryCapacityKWh: 20, batteryCount: 2 }, { distributor: 'EDEESTE', tariffCode: 'BTS1', energyCostPerKWh: 0.2 }, 1200),
  };
  const MODES: EnergyCalculationMode[] = ['legacy', 'self_consumption'];
  const r2 = (n: number) => Math.round(n * 100) / 100;
  interface Fingerprint {
    year1SavingsUSD: number;
    exportedKWh: number;
    retainedKWh: number;
    netCreditKWh: number;
    selfConsumedKWh: number;
    originalBillUSD: number;
    netBillUSD: number;
    januarySavingsUSD: number;
    paybackYears: number;
  }
  function fingerprint(summary: FinancialSummaryResult): Fingerprint {
    const months = summary.monthlyBreakdown;
    const sum = (pick: (m: (typeof months)[number]) => number) => r2(months.reduce((total, m) => total + pick(m), 0));
    return {
      year1SavingsUSD: r2(summary.year1SavingsUSD),
      exportedKWh: sum((m) => m.gridExportedKWh),
      retainedKWh: sum((m) => m.retainedExportKWh),
      netCreditKWh: sum((m) => m.netExportCreditKWh),
      selfConsumedKWh: sum((m) => m.solarSelfConsumedKWh),
      originalBillUSD: sum((m) => m.originalBillUSD),
      netBillUSD: sum((m) => m.netBillUSD),
      januarySavingsUSD: r2(months[0].savingsUSD),
      paybackYears: r2(summary.paybackYears),
    };
  }
  // Cifras del motor actual, capturadas antes de introducir el régimen regulatorio.
  const EXPECTED: Record<string, Record<EnergyCalculationMode, Fingerprint>> = {
    bts1Low: {
      legacy: { year1SavingsUSD: 424.05, exportedKWh: 1191.7, retainedKWh: 298.1, netCreditKWh: 893.6, selfConsumedKWh: 2926.7, originalBillUSD: 333, netBillUSD: 0, januarySavingsUSD: 33.95, paybackYears: 4.5 },
      self_consumption: { year1SavingsUSD: 372.01, exportedKWh: 3068.4, retainedKWh: 767, netCreditKWh: 2301.4, selfConsumedKWh: 1050, originalBillUSD: 333, netBillUSD: 0.58, januarySavingsUSD: 29.59, paybackYears: 5.1 },
    },
    bts1High: {
      legacy: { year1SavingsUSD: 1633.24, exportedKWh: 2316.4, retainedKWh: 579.2, netCreditKWh: 1737.2, selfConsumedKWh: 6950.2, originalBillUSD: 2256, netBillUSD: 622.76, januarySavingsUSD: 129.4, paybackYears: 2.1 },
      self_consumption: { year1SavingsUSD: 1504.01, exportedKWh: 5066.6, retainedKWh: 1266.5, netCreditKWh: 3800.1, selfConsumedKWh: 4200, originalBillUSD: 2256, netBillUSD: 751.99, januarySavingsUSD: 119.98, paybackYears: 2.3 },
    },
    btd: {
      legacy: { year1SavingsUSD: 8300.02, exportedKWh: 25777.5, retainedKWh: 6444.1, netCreditKWh: 19333.4, selfConsumedKWh: 36000, originalBillUSD: 5400, netBillUSD: 0, januarySavingsUSD: 663.17, paybackYears: 2 },
      self_consumption: { year1SavingsUSD: 7962.54, exportedKWh: 34777.5, retainedKWh: 8694.1, netCreditKWh: 26083.4, selfConsumedKWh: 27000, originalBillUSD: 5400, netBillUSD: 0, januarySavingsUSD: 635.04, paybackYears: 2.1 },
    },
    zeroExport: {
      legacy: { year1SavingsUSD: 1698.85, exportedKWh: 0, retainedKWh: 0, netCreditKWh: 0, selfConsumedKWh: 7721.9, originalBillUSD: 2112, netBillUSD: 413.15, januarySavingsUSD: 134.6, paybackYears: 2.2 },
      self_consumption: { year1SavingsUSD: 739.2, exportedKWh: 0, retainedKWh: 0, netCreditKWh: 0, selfConsumedKWh: 3360, originalBillUSD: 2112, netBillUSD: 1372.8, januarySavingsUSD: 61.6, paybackYears: 4.3 },
    },
    battery: {
      legacy: { year1SavingsUSD: 2810.94, exportedKWh: 1441.3, retainedKWh: 360.2, netCreditKWh: 1081.1, selfConsumedKWh: 12973.6, originalBillUSD: 2880, netBillUSD: 140.88, januarySavingsUSD: 222.72, paybackYears: 2.8 },
      self_consumption: { year1SavingsUSD: 2855.36, exportedKWh: 552.9, retainedKWh: 138.1, netCreditKWh: 414.8, selfConsumedKWh: 13862, originalBillUSD: 2880, netBillUSD: 107.6, januarySavingsUSD: 228.42, paybackYears: 2.8 },
    },
  };
  const actual: Record<string, Record<string, Fingerprint>> = {};
  for (const [name, p] of Object.entries(CASES)) {
    actual[name] = {};
    for (const mode of MODES) actual[name][mode] = fingerprint(calculateProjectFinancialSummary(p, mode));
  }
  if (process.env.CAPTURE) {
    console.log(JSON.stringify(actual, null, 2));
    return;
  }
  // 1. Cifras fijas por caso y modo.
  for (const [name, byMode] of Object.entries(EXPECTED)) {
    for (const mode of MODES) assert.deepEqual(actual[name][mode], byMode[mode], `${name} (${mode})`);
  }
  assert.deepEqual(Object.keys(EXPECTED).sort(), Object.keys(CASES).sort(), 'Todos los casos están fijados');
  // 2. Invariantes del régimen actual que las fases siguientes cambiarán solo para propuestas nuevas.
  for (const mode of MODES) {
    // Retención uniforme del 25 % sobre lo exportado, también en BTD (tarifa con potencia).
    for (const name of ['bts1Low', 'bts1High', 'btd', 'battery']) {
      for (const m of calculateProjectFinancialSummary(CASES[name], mode).monthlyBreakdown) {
        assert.ok(Math.abs(m.retainedExportKWh - m.gridExportedKWh * 0.25) <= 0.11, `${name} ${mode} ${m.month}: retención 25 % de lo exportado`);
        // Ahorro = (autoconsumo + crédito neto) × tarifa plana guardada en la propuesta.
        assert.equal(m.savingsUSD, Math.round(m.effectiveSavedKWh * CASES[name].rates.energyCostPerKWh * 100) / 100);
      }
    }
    // Inyección cero: sin exportación ni retención.
    for (const m of calculateProjectFinancialSummary(CASES.zeroExport, mode).monthlyBreakdown) {
      assert.equal(m.gridExportedKWh, 0);
      assert.equal(m.retainedExportKWh, 0);
    }
  }
  // 3. Una propuesta guardada (JSON, sin campos nuevos) produce exactamente las mismas cifras.
  for (const [name, p] of Object.entries(CASES)) {
    const saved = JSON.parse(JSON.stringify(p)) as ProjectSimulation;
    const rehydrated = { ...saved, specs: migrateLegacySpecs(saved.specs) };
    for (const mode of MODES) {
      assert.deepEqual(calculateProjectFinancialSummary(saved, mode), calculateProjectFinancialSummary(p, mode), `${name} guardada (${mode})`);
      assert.deepEqual(calculateProjectFinancialSummary(rehydrated, mode), calculateProjectFinancialSummary(p, mode), `${name} rehidratada (${mode})`);
    }
  }
  // 4. Las cifras de una propuesta guardada no dependen de la matriz de tarifas de fábrica.
  const original = structuredClone(DEFAULT_RD_TARIFF_MATRIX);
  const before = Object.fromEntries(Object.entries(CASES).map(([name, p]) => [name, calculateProjectFinancialSummary(p, 'legacy')]));
  for (const schedule of Object.values(DEFAULT_RD_TARIFF_MATRIX.schedules)) {
    for (const tariff of Object.values(schedule.tariffs)) {
      tariff.baseEnergyRateDOP = 999;
      tariff.fixedChargeDOP = 999;
      tariff.netMeteringRetentionPct = 99;
      tariff.blocks = tariff.blocks?.map((block) => ({ ...block, rateDOP: 999 }));
    }
  }
  try {
    for (const [name, p] of Object.entries(CASES)) assert.deepEqual(calculateProjectFinancialSummary(p, 'legacy'), before[name], `${name}: la matriz no entra en el cálculo`);
  } finally {
    Object.assign(DEFAULT_RD_TARIFF_MATRIX, original);
  }
  // 5. Benchmark: el caso de referencia sigue intacto.
  const benchmark = calculateProjectFinancialSummary(BENCHMARK_PROJECT, 'legacy');
  assert.ok(Math.abs(benchmark.grossInvestmentUSD - 25371.12) <= 1);
  assert.ok(Math.abs(benchmark.ley5707CreditUSD - 7785.38) <= 1);
  // 6. Nota regulatoria de fábrica (texto que muestra hoy el PDF cuando no se personalizó).
  const note = (distributor: string, tariffCode: string, extra: Record<string, unknown> = {}) =>
    regulatoryNoteDefault(createDocumentTextContext({ distributor, tariffCode, gridExportFeePct: 25, isZeroExport: false, hasBattery: false, ...extra }));
  const bts1Note = note('EDENORTE', 'BTS1');
  const chargeParagraph = (tariffName: string) => `Para la tarifa ${tariffName}, el análisis económico considera el cargo por derecho de uso de la red, equivalente al 25% del valor de la energía excedente exportada, conforme al régimen de Medición Neta y la normativa vigente (Resolución SIE-007-2026-REG). Por esta razón, el sistema se diseña para maximizar el autoconsumo y optimizar la inyección de energía, obteniendo así el mayor retorno de inversión posible. Cuando resulte conveniente, se recomendará la incorporación de baterías de litio para incrementar el aprovechamiento directo de la energía generada.`;
  assert.equal(bts1Note.split('\n\n')[3], chargeParagraph('BTS1 (Residencial Monómica)'));
  assert.ok(bts1Note.startsWith('La energía generada mensualmente se descontará del consumo tomado de la red de la distribuidora eléctrica (EDES).'));
  // Fase 1d: en tarifas con cargo de potencia (BTD) la nota ya no atribuye el cargo por uso de red; la edición
  // `legacy` (enlaces publicados antes) conserva la frase anterior.
  const btdNote = note('EDESUR', 'BTD');
  assert.equal(btdNote.split('\n\n').length, 4);
  assert.ok(!btdNote.includes('equivalente al 25% del valor de la energía excedente exportada'), btdNote);
  assert.ok(note('EDESUR', 'BTD', { regulatoryNoteEdition: 'legacy' }).split('\n\n')[3].includes('equivalente al 25% del valor de la energía excedente exportada'));
  const zeroNote = note('EDEESTE', 'BTS2', { isZeroExport: true, hasBattery: true });
  // Inyección cero: autoconsumo, sin cargos por uso de la red; los enlaces publicados antes conservan la frase anterior.
  assert.ok(/autoconsumo/.test(zeroNote.split('\n\n')[3]) && /no aplican cargos por uso de la red/.test(zeroNote.split('\n\n')[3]), zeroNote);
  assert.equal(note('EDEESTE', 'BTS2', { isZeroExport: true, hasBattery: true, regulatoryNoteEdition: 'legacy' }).split('\n\n')[3], 'Al operar con limitador antivertido (inyección cero) y almacenamiento en baterías de litio, la totalidad de la energía solar se aprovecha internamente, por lo que el proyecto no genera cargos por derecho de uso de la red bajo la normativa vigente.');
  // Fase 1b: EDESUR y EDENORTE con sus propios valores (SIE-121-2026-TF); EDEESTE no cambia; CEPM RBT-2 según SIE-147-2026-TF.
  const REFERENCE_RATES = {
    edesurBts1_150: 0.101,
    edesurBts1_250: 0.109,
    edesurBts1_1000: 0.218, // 1c: desde 701 kWh, todo a 13.09 (art. 4.d)
    edenorteBts1_1000: 0.234, // 1c: todo a 14.04
    edeesteBts2_900: 0.227, // 1c: BTS-2 también, todo a 13.59
    edesurBtd: 0.15,
    cepmRbt1: 0.382,
    cepmRbt2: 0.233,
  };
  // 7. Tarifa de referencia de fábrica que se propone al crear o escanear (USD/kWh a 60 RD$/USD).
  // No entra en propuestas guardadas; la fase 1 la corrige (pliego vigente y regla de 701 kWh).
  const reference = (distributor: string, code: string, kWh: number) => getReferenceEnergyRateUSD(DEFAULT_RD_TARIFF_MATRIX, distributor, code, kWh, 60);
  assert.deepEqual({
    edesurBts1_150: reference('EDESUR', 'BTS1', 150),
    edesurBts1_250: reference('EDESUR', 'BTS1', 250),
    edesurBts1_1000: reference('EDESUR', 'BTS1', 1000),
    edenorteBts1_1000: reference('EDENORTE', 'BTS1', 1000),
    edeesteBts2_900: reference('EDEESTE', 'BTS2', 900),
    edesurBtd: reference('EDESUR', 'BTD', 3000),
    cepmRbt1: reference('CEPM', 'RBT-1', 900),
    cepmRbt2: reference('CEPM', 'RBT-2', 900),
  }, REFERENCE_RATES);
});

await section('RegimeConsistency', async () => {
  /**
   * Coherencia de los dos regímenes de medición neta y de los datos de tarifa de una propuesta.
   *
   * 1. Factura real de EDESUR (NIC 2084605, 08-oct → 07-nov-2026, BTS-1) con su anexo del cargo por uso de la red: confirma
   *    que los bloques se aplican al consumo NETO (retirado − inyectado) y que el cargo es 25 % de la tarifa de referencia
   *    (RD$ 15.12) sobre la energía inyectada BRUTA.
   * 2. SIE-007-2026 sin fila de bloques (precio tecleado, de factura o fila de otra tarifa) se valora con el mismo neteo,
   *    arrastre del crédito y liquidación anual que con bloques: el excedente no se paga al precio de venta.
   * 3. Cambiar la tarifa o la distribuidora por cualquier camino (dock, asistente, agentes) no deja la fila ni el precio de
   *    la tarifa anterior.
   * 4. Un sistema que nunca recupera la inversión no publica una TIR absurda ni un payback de 25 años.
   */
  const close = (actual: number, expected: number, message: string, tolerance = 0.011) =>
    assert.ok(Math.abs(actual - expected) <= tolerance, `${message}: ${actual} ≠ ${expected}`);
  // ── 1. Factura EDESUR NIC 2084605 ──
  const edesurBts1 = referenceBillingTariff(DEFAULT_RD_TARIFF_MATRIX, 'EDESUR', 'BTS1') as BillingTariff;
  const invoice = calculateMonthlyBill({ tariff: edesurBts1, withdrawnKWh: 1089, injectedKWh: 692, creditInKWh: 0, gridUseChargeDOPPerKWh: 0.25 * 15.12 });
  assert.equal(invoice.netKWh, 397, 'energía para facturar = retirada − inyectada');
  close(invoice.energyChargeDOP, 1210 + 859 + 1250.33, 'energía: 200 × 6.05 + 100 × 8.59 + 97 × 12.89');
  close(invoice.fixedChargeDOP, 128.59, 'cargo fijo');
  close(invoice.gridUseChargeDOP, 2615.76, 'cargo por uso de la red: 25 % × 15.12 × 692 kWh inyectados');
  close(invoice.totalDOP, 6063.68, 'importe total de la factura');
  assert.equal(invoice.creditCarriedKWh, 0, 'sin crédito sobrante');
  // ── Propuesta real sobredimensionada (SP-2026-149-V2): 63 × 635 W, 2 × 16 kW, 6 × 16.06 kWh, EDEESTE BTS1 ──
  const romeroSpecs = {
    isDetailed: false, pricingMode: 'cost_matrix', hasBattery: true, pricePerWattUSD: 1.05,
    dopExchangeRate: 61, saleMarginMultiplier: 1.4, installationUnitPriceUSD: 180,
    panelEfficiency: 22.72, tempCoeff: -0.29, systemLosses: undefined, annualDegradation: 0.4,
    panels: [{ id: 'p', count: 63, powerW: 635, tempCoeff: -0.29, brandModel: 'JinkoSolar 635W', unitPriceUSD: 102, efficiencyPct: 22.72, annualDegradation: 0.4, weightKilos: 34 }],
    inverters: [{ id: 'i', count: 2, powerKW: 16, brandModel: 'WECO XT-16K', unitPriceUSD: 2350, efficiencyPct: 97.2, weightKilos: 41 }],
    batteries: [{ id: 'b', count: 6, dodPct: 90, capacityKWh: 16.06, brandModel: 'WeCo 16K0-LV', unitPriceUSD: 2350, efficiencyPct: 90, weightKilos: 130 }],
  } as unknown as SystemSpecs;
  const edeesteBts1 = referenceBillingTariff(DEFAULT_RD_TARIFF_MATRIX, 'EDEESTE', 'BTS1') as BillingTariff;
  const edeesteBts2 = referenceBillingTariff(DEFAULT_RD_TARIFF_MATRIX, 'EDEESTE', 'BTS2') as BillingTariff;
  const romeroRates = (overrides: Partial<UtilityRates> = {}): UtilityRates => ({
    currency: 'USD', tariffCode: 'BTS1', distributor: 'EDEESTE', isZeroExport: false, usdExchangeRate: 61, energyCostPerKWh: 0.223,
    energyRateSource: 'reference', billingTariff: edeesteBts1, gridExportFeePct: 25, targetCoveragePct: 95, gridUseChargeDOPPerKWh: 3.88,
    annualEnergyInflationPct: 3.5, netMeteringRegime: 'sie007_2026', ...overrides,
  });
  const romeroFinancials: FinancialParams = {
    customItems: [{ id: 'w', unit: 'unidad', quantity: 1, applyMargin: true, description: 'Wifi Stick', unitPriceUSD: 40, exonerateITBIS: false, hideInQuotation: false }],
    applyLey5707: true, customDiscounts: [], discountRatePct: 12, pricePerWattUSD: 1.05, co2FactorKgPerKWh: 0.481, applyITBISExemption: true, projectLifespanYears: 25,
  };
  const romero = (rates: UtilityRates, monthlyKWh = 2885) =>
    calculateFinancialSummary('Santo Domingo / Distrito Nacional', romeroSpecs, rates, romeroFinancials, Array(12).fill(monthlyKWh));
  // La propuesta publicada (régimen anterior) sigue dando exactamente lo mismo.
  const legacy = romero(romeroRates({ netMeteringRegime: 'legacy_retention', billingTariff: edeesteBts2 }));
  close(legacy.year1SavingsUSD, 11605.94, 'régimen anterior: ahorro año 1 de la propuesta publicada');
  assert.equal(legacy.paybackYears, 3, 'régimen anterior: payback publicado');
  assert.equal(legacy.paybackReached, true);
  assert.equal(legacy.irrDefined, true);
  // ── 2. SIE-007 sin fila válida ──
  const blocks = romero(romeroRates());
  assert.equal(resolveAssumptions({ rates: romeroRates() }).energyValuationMethod, 'block_billing');
  const annualBillWithout = blocks.monthlyBreakdown.reduce((sum, m) => sum + (m.originalBillUSD ?? 0), 0);
  assert.ok(blocks.year1SavingsUSD <= annualBillWithout + 0.01, 'bloques: el ahorro no supera la factura sin sistema (liquidación 0)');
  const sieWithoutRow: Array<[string, Partial<UtilityRates>]> = [
    ['fila de otra tarifa (copia BTS2 → BTS1)', { billingTariff: edeesteBts2 }],
    ['precio tecleado', { energyRateSource: 'manual' }],
    ['precio de factura', { energyRateSource: 'invoice', energyCostPerKWh: 13.26 / 61 }],
    ['sin fila', { billingTariff: undefined }],
  ];
  for (const [label, overrides] of sieWithoutRow) {
    const rates = romeroRates(overrides);
    const summary = romero(rates);
    assert.equal(resolveAssumptions({ rates }).energyValuationMethod, 'flat_rate', `${label}: precio escalar`);
    const fx = 61;
    const price = rates.energyCostPerKWh;
    // Sin sistema la factura escalar es consumo × precio; con el sistema el excedente solo anula consumo y paga el cargo.
    const ceiling = 2885 * 12 * price;
    assert.ok(summary.year1SavingsUSD <= ceiling + 0.01, `${label}: ahorro ${summary.year1SavingsUSD} ≤ factura sin sistema ${ceiling.toFixed(2)}`);
    assert.ok(summary.year1SavingsUSD < legacy.year1SavingsUSD, `${label}: SIE-007 sobredimensionado ahorra menos que el régimen anterior`);
    const exported = summary.monthlyBreakdown.reduce((sum, m) => sum + m.gridExportedKWh, 0);
    assert.ok(exported > 20000, `${label}: el caso exporta mucho excedente`);
    close(summary.monthlyBreakdown.reduce((sum, m) => sum + (m.gridUseChargeUSD ?? 0), 0), (exported * 3.88) / fx, `${label}: cargo sobre lo inyectado`, 1);
    assert.equal(summary.annualCreditSettlementUSD, 0, `${label}: el remanente se liquida al precio de fábrica (0)`);
  }
  // Con un sistema que no llega a cubrir el consumo, el precio escalar valora igual que antes (sin excedente que liquidar).
  {
    const small = { ...romeroSpecs, panels: [{ ...(romeroSpecs.panels as object[])[0], count: 10 }], batteries: [], hasBattery: false } as unknown as SystemSpecs;
    const rates = romeroRates({ energyRateSource: 'manual' });
    const summary = calculateFinancialSummary('Santo Domingo / Distrito Nacional', small, rates, romeroFinancials, Array(12).fill(2885));
    const valued = summary.monthlyBreakdown.reduce((sum, m) => sum + (m.solarSelfConsumedKWh + m.gridExportedKWh) * rates.energyCostPerKWh - m.gridExportedKWh * (3.88 / 61), 0);
    close(summary.year1SavingsUSD, valued, 'sin excedente: producción × precio − cargo', 0.5);
  }
  // ── 3. Cambio de tarifa por cualquier camino ──
  const editCtx = { equipmentCatalog: [] };
  const base = (rates: Partial<UtilityRates>): ProjectSimulation => ({
    ...structuredClone(BENCHMARK_PROJECT),
    id: 'regime-consistency',
    client: { ...structuredClone(BENCHMARK_PROJECT.client), distributor: 'EDEESTE', tariffCode: 'BTS2' },
    rates: { ...structuredClone(BENCHMARK_PROJECT.rates), ...romeroRates({ tariffCode: 'BTS2', billingTariff: edeesteBts2, energyCostPerKWh: 13.59 / 61 }), ...rates },
    monthlyConsumption: Array(12).fill(2885),
  });
  const fxOf = (p: ProjectSimulation) => resolveAssumptions(p).dopExchangeRate;
  {
    const copy = base({});
    const changed = applyProjectEdit(copy, { kind: 'rates', patch: { tariffCode: 'BTS1' } }, editCtx);
    assert.equal(changed.rates.tariffCode, 'BTS1');
    assert.equal(changed.rates.energyRateSource, 'reference', 'referencia: sigue siendo referencia');
    assert.deepEqual(changed.rates.billingTariff, edeesteBts1, 'referencia: fila de la tarifa nueva');
    close(changed.rates.energyCostPerKWh, getReferenceEnergyRateUSD(DEFAULT_RD_TARIFF_MATRIX, 'EDEESTE', 'BTS1', 2885, fxOf(copy)), 'referencia: precio de la tarifa nueva', 1e-9);
    assert.equal(resolveAssumptions(changed).energyValuationMethod, 'block_billing', 'vuelve a facturarse por bloques');
    // La matriz activa del store manda sobre la de fábrica.
    const matrix = structuredClone(DEFAULT_RD_TARIFF_MATRIX);
    matrix.schedules.EDEESTE.tariffs.BTS1 = { ...matrix.schedules.EDEESTE.tariffs.BTS1, fixedChargeDOP: 999 } as never;
    const withMatrix = applyProjectEdit(copy, { kind: 'rates', patch: { tariffCode: 'BTS1' } }, { ...editCtx, tariffMatrix: matrix });
    assert.deepEqual(withMatrix.rates.billingTariff, referenceBillingTariff(matrix, 'EDEESTE', 'BTS1'), 'fila de la matriz activa');
    const otherDistributor = applyProjectEdit(copy, { kind: 'rates', patch: { distributor: 'EDESUR' } }, editCtx);
    assert.equal(otherDistributor.rates.billingTariff?.distributor, 'EDESUR', 'cambio de distribuidora: fila nueva');
    assert.equal(otherDistributor.rates.energyRateSource, 'reference');
    // Un parche que ya trae su fila (el dock) se respeta tal cual.
    const explicit = applyProjectEdit(copy, { kind: 'rates', patch: { tariffCode: 'BTS1', energyCostPerKWh: 0.2, energyRateSource: 'reference', billingTariff: edeesteBts1 } }, editCtx);
    assert.equal(explicit.rates.energyCostPerKWh, 0.2, 'el parche explícito manda');
    // Otro campo no toca precio ni fila.
    const other = applyProjectEdit(copy, { kind: 'rates', patch: { targetCoveragePct: 90 } }, editCtx);
    assert.deepEqual(other.rates.billingTariff, edeesteBts2);
    assert.equal(other.rates.energyCostPerKWh, copy.rates.energyCostPerKWh);
    // La misma tarifa escrita distinto (BTS-2) no es un cambio.
    const same = applyProjectEdit(copy, { kind: 'rates', patch: { tariffCode: 'BTS-2' } }, editCtx);
    assert.deepEqual(same.rates.billingTariff, edeesteBts2, 'misma tarifa normalizada: sin cambio');
    assert.equal(same.rates.energyCostPerKWh, copy.rates.energyCostPerKWh);
  }
  for (const source of ['manual', 'invoice'] as const) {
    const copy = base({ energyRateSource: source, energyCostPerKWh: 0.25 });
    const changed = applyProjectEdit(copy, { kind: 'rates', patch: { tariffCode: 'BTS1' } }, editCtx);
    assert.equal(changed.rates.energyCostPerKWh, 0.25, `${source}: el precio se conserva`);
    assert.equal(changed.rates.energyRateSource, source, `${source}: procedencia intacta`);
    assert.equal(changed.rates.billingTariff, undefined, `${source}: la fila de la tarifa anterior se suelta`);
  }
  {
    // Tarifa sin fila en la matriz: ni fila vieja ni precio de otra tarifa con procedencia de referencia.
    const copy = base({});
    const changed = applyProjectEdit(copy, { kind: 'rates', patch: { tariffCode: 'XYZ' } }, editCtx);
    assert.equal(changed.rates.billingTariff, undefined, 'sin fila nueva: la vieja no se queda');
    assert.equal(changed.rates.energyRateSource, undefined, 'sin fila: el precio no se marca como referencia');
    assert.equal(changed.rates.energyCostPerKWh, copy.rates.energyCostPerKWh, 'sin fila: no se pone el precio de otra tarifa');
    assert.equal(resolveAssumptions(changed).energyValuationMethod, 'flat_rate');
    // Tarifa en US$ de la matriz (CEPM RMT-1): precio oficial de referencia, sin fila en RD$.
    const cepm = applyProjectEdit(copy, { kind: 'rates', patch: { distributor: 'CEPM', tariffCode: 'RMT-1' } }, editCtx);
    assert.equal(cepm.rates.energyRateSource, 'reference', 'RMT-1: sigue siendo referencia');
    assert.equal(cepm.rates.billingTariff, undefined, 'RMT-1: sin fila en RD$');
    close(cepm.rates.energyCostPerKWh, getReferenceEnergyRateUSD(DEFAULT_RD_TARIFF_MATRIX, 'CEPM', 'RMT-1', 2885, fxOf(copy)), 'RMT-1: su precio oficial, no el de la tarifa anterior', 1e-9);
    // Distribuidora escrita en minúsculas: misma fila que en mayúsculas.
    const lower = applyProjectEdit(copy, { kind: 'rates', patch: { distributor: 'edenorte' as never } }, editCtx);
    assert.deepEqual(lower.rates.billingTariff, referenceBillingTariff(DEFAULT_RD_TARIFF_MATRIX, 'EDENORTE', 'BTS2'), 'distribuidora normalizada');
    close(lower.rates.energyCostPerKWh, getReferenceEnergyRateUSD(DEFAULT_RD_TARIFF_MATRIX, 'EDENORTE', 'BTS2', 2885, fxOf(copy)), 'precio de EDENORTE, no del respaldo', 1e-9);
  }
  // ── 4. Sistema que nunca recupera la inversión ──
  {
    const never = romero(romeroRates(), 385);
    assert.ok(never.year1SavingsUSD < 0, 'consumo real 385 kWh/mes: el cargo supera el ahorro');
    assert.equal(never.paybackReached, false, 'no se recupera');
    assert.equal(never.irrDefined, false, 'TIR no aplica');
    assert.ok(Number.isFinite(never.irrPct) && Math.abs(never.irrPct) <= 1000, `TIR acotada (${never.irrPct})`);
  }
  {
    // Caso normal: la TIR anula el VAN de los flujos y el payback se alcanza.
    const ok = calculateProjectFinancialSummary(BENCHMARK_PROJECT);
    assert.equal(ok.paybackReached, true);
    assert.equal(ok.irrDefined, true);
    const rate = ok.irrPct / 100;
    const npv = ok.cashFlow25Years.reduce((sum, cf) => sum + cf.netCashFlowUSD / Math.pow(1 + rate, cf.year), -ok.initialOutflowUSD);
    assert.ok(Math.abs(npv) < ok.initialOutflowUSD * 0.001, `VAN a la TIR ≈ 0 (${npv})`);
  }
  // TIR con un flujo final negativo (reemplazo de baterías en el último año): sigue existiendo y anula el VAN.
  {
    const flows = [5000, 5000, 5000, 4000, 4000, 4000, 4000, 4000, 4000, -2000];
    const irr = calculateIRR(15000, flows);
    assert.ok(irr !== undefined, 'flujo final negativo: hay TIR');
    const npv = flows.reduce((sum, cf, t) => sum + cf / Math.pow(1 + irr! / 100, t + 1), -15000);
    assert.ok(Math.abs(npv) < 15, `VAN a la TIR ≈ 0, salvo el redondeo a 0.01 % (${npv})`);
    assert.ok(irr! > 20 && irr! < 30, `TIR ≈ 26 % (${irr})`);
    assert.equal(calculateIRR(0, Array(25).fill(0)), undefined, 'sin inversión ni flujos: no hay TIR');
    const negative = calculateIRR(10000, Array(25).fill(300));
    assert.ok(negative !== undefined && negative < 0, `recupera menos de lo invertido: TIR negativa (${negative})`);
  }
  // Resumen publicado: las marcas solo viajan si son false y hay comparación de ahorro (un visor 2.8.1 rechaza booleanos).
  {
    const never = romero(romeroRates(), 385);
    const published = publishedSummary(never, romeroRates()) as unknown as Record<string, unknown>;
    assert.equal(published.paybackReached, false);
    assert.equal(published.irrDefined, false);
    const ok = publishedSummary(legacy, romeroRates({ netMeteringRegime: 'legacy_retention' })) as unknown as Record<string, unknown>;
    assert.ok(!('paybackReached' in ok) && !('irrDefined' in ok), 'se recupera: mismo resumen que 2.8.1');
    const offGrid = romeroRates({ gridConnection: 'off_grid', isZeroExport: true, supplyAlternative: 'no_comparison' } as Partial<UtilityRates>);
    const noComparison = publishedSummary(calculateFinancialSummary('Santo Domingo / Distrito Nacional', romeroSpecs, offGrid, romeroFinancials, Array(12).fill(385)), offGrid) as unknown as Record<string, unknown>;
    assert.ok(!('paybackReached' in noComparison) && !('irrDefined' in noComparison), 'aislado sin comparación: sin marcas');
  }
});

await section('SettlementOptions', async () => {
  /**
   * Tres opciones de la medición neta que ninguna factura ni publicación confirmó todavía:
   * 1. Estimación del precio CNE de la liquidación anual SIE-007 (~RD$5/kWh), a un clic y sin cambiar el de fábrica (0).
   * 2. Régimen anterior: liquidación anual del crédito sobrante al 75 % del primer bloque BTS-1 (Reglamento de Medición
   *    Neta, art. 11.3.c.i), opcional; sin activarla, las cifras guardadas no cambian.
   * 3. Rango del cargo fijo según la energía retirada (de fábrica, conservador) o el consumo neto facturado.
   */
  const h = React.createElement;
  const noop = () => {};
  const render = (node: React.ReactElement) => renderToStaticMarkup(node);
  const close = (actual: number, expected: number, message: string, tolerance = 0.011) =>
    assert.ok(Math.abs(actual - expected) <= tolerance, `${message}: ${actual} ≠ ${expected}`);
  const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
  const specsFor = (panelCount: number) => migrateLegacySpecs({
    isDetailed: true, pricePerWattUSD: 1.13, panelPowerW: 600, panelCount, autoCalculatePanels: false, panelBrandModel: 'Panel (600W)',
    inverterPowerKW: 5, inverterCount: 1, inverterBrandModel: 'Inversor (5 kW)', hasBattery: false, batteryCapacityKWh: 0, batteryCount: 0,
    dopExchangeRate: 60, saleMarginMultiplier: 1.25, panelUnitPriceUSD: 100, inverterUnitPriceUSD: 1500, batteryUnitPriceUSD: 2000,
    installationUnitPriceUSD: 170, systemLosses: 14, annualDegradation: 0.5, batteryDOD: 90,
  } as LegacyProjectSpecs);
  const referencePatch = referenceRatesPatch({ matrix: DEFAULT_RD_TARIFF_MATRIX, avgMonthlyConsumption: 400, dopExchangeRate: 60 }, 'EDESUR', 'BTS1');
  const project = (rates: Partial<UtilityRates> = {}, options: { panels?: number; consumption?: number } = {}): ProjectSimulation => ({
    ...structuredClone(BENCHMARK_PROJECT),
    id: 'settlement-options',
    client: { ...structuredClone(BENCHMARK_PROJECT.client), province: 'Santiago', distributor: 'EDESUR', tariffCode: 'BTS1' },
    specs: specsFor(options.panels ?? 4),
    rates: {
      distributor: 'EDESUR', tariffCode: 'BTS1', targetCoveragePct: 95, currency: 'USD', usdExchangeRate: 60, gridExportFeePct: 25, annualEnergyInflationPct: 3.5,
      netMeteringRegime: 'sie007_2026', ...referencePatch, ...rates,
    } as UtilityRates,
    financials: { ...structuredClone(BENCHMARK_PROJECT.financials), customITBISSavedUSD: 0 },
    monthlyConsumption: Array(12).fill(options.consumption ?? 400),
  });
  const legacy = (rates: Partial<UtilityRates> = {}, options: { panels?: number; consumption?: number } = {}) =>
    project({ netMeteringRegime: 'legacy_retention', energyRateSource: 'manual', billingTariff: undefined, ...rates }, options);
  // ── 1. Estimación del precio de liquidación SIE-007 ──
  {
    assert.equal(FACTORY_ANNUAL_CREDIT_SETTLEMENT.dopPerKWh, 0, 'el de fábrica sigue en 0: la estimación no lo cambia');
    assert.equal(ESTIMATED_ANNUAL_CREDIT_SETTLEMENT.dopPerKWh, 5);
    assert.equal(ESTIMATED_ANNUAL_CREDIT_SETTLEMENT.lowDOPPerKWh, 4);
    assert.equal(ESTIMATED_ANNUAL_CREDIT_SETTLEMENT.highDOPPerKWh, 6);
    assert.equal(ESTIMATED_ANNUAL_CREDIT_SETTLEMENT.confirmed, false);
    assert.equal(resolveAnnualCreditSettlementDOPPerKWh({}), 0, 'sin dato: el de fábrica, no la estimación');
    const atFactory = settlementPriceOptions(0);
    assert.deepEqual(atFactory.map((o) => o.dopPerKWh), [0, 5]);
    assert.deepEqual(atFactory.map((o) => o.checked), [true, false]);
    assert.match(atFactory[1].label, /estimad/i);
    assert.match(atFactory[1].hint, /RD\$5\.00/);
    assert.deepEqual(settlementPriceOptions(5).map((o) => o.checked), [false, true]);
    assert.deepEqual(settlementPriceOptions(4.2).map((o) => o.checked), [false, false], 'un precio tecleado no marca ninguna opción');
    // Lo que el menú pasa a `updateRates`, aplicado por la misma regla de edición que el dock.
    const ctx = { equipmentCatalog: [], tariffMatrix: DEFAULT_RD_TARIFF_MATRIX } as never;
    const withEstimate = applyProjectEdit(project(), { kind: 'rates', patch: settlementPriceOptions(0)[1].patch }, ctx);
    assert.equal(withEstimate.rates.annualCreditSettlementDOPPerKWh, 5, 'el menú aplica el estimado');
    assert.equal(resolveAssumptions(withEstimate).annualCreditSettlementDOPPerKWh, 5);
    const settlementDock = render(h(RatesFields, { project: project(), projectionEnabled: false, updateRates: noop, updateSpecs: noop } as never));
    assert.match(settlementDock, /aria-label="Opciones de la liquidación anual: Valor de fábrica aplicado"/, 'el campo tiene el menú del estimado');
    const note = unverifiedAssumptions(project().rates).find((item) => item.id === 'annual_settlement_price');
    assert.ok(note, 'SIE-007 con red: el supuesto de liquidación se lista');
    assert.match(note.note, /RD\$4\.00–6\.00/, 'la nota da el rango estimado');
    assert.match(note.note, /RD\$5\.00/, 'y la estimación central');
    // Con la estimación, el remanente anual suma ahorro (sistema sobredimensionado: sobra crédito al cierre).
    const big = { panels: 10, consumption: 250 };
    const base = calculateProjectFinancialSummary(project({}, big));
    const estimated = calculateProjectFinancialSummary(project({ annualCreditSettlementDOPPerKWh: ESTIMATED_ANNUAL_CREDIT_SETTLEMENT.dopPerKWh }, big));
    assert.ok((base.annualCreditSettlementKWh ?? 0) > 0, 'sobra crédito al cierre del año');
    assert.equal(base.annualCreditSettlementUSD, 0, 'de fábrica el remanente no suma');
    close(estimated.annualCreditSettlementUSD ?? 0, ((estimated.annualCreditSettlementKWh ?? 0) * 5) / 60, 'remanente × RD$5 / tasa', 0.06);
    close(estimated.year1SavingsUSD - base.year1SavingsUSD, estimated.annualCreditSettlementUSD ?? 0, 'el ahorro del año 1 sube exactamente la liquidación', 0.02);
  }
  // ── 2. Régimen anterior: liquidación del 75 % al primer bloque BTS-1 ──
  {
    assert.equal(LEGACY_SETTLEMENT_SHARE, 0.75);
    // El primer bloque de fábrica es el de BTS-1 de la matriz de cada EDE (misma resolución).
    for (const distributor of ['EDESUR', 'EDENORTE', 'EDEESTE'] as const) {
      const firstBlock = DEFAULT_RD_TARIFF_MATRIX.schedules[distributor].tariffs.BTS1.blocks?.[0]?.rateDOP;
      assert.equal(FACTORY_LEGACY_FIRST_BLOCK[distributor].dopPerKWh, firstBlock, `${distributor}: primer bloque BTS-1 igual a la matriz`);
      close(legacySettlementDOPPerKWh(distributor), 0.75 * (firstBlock as number), `${distributor}: 75 % del primer bloque`, 1e-9);
    }
    const lowest = Math.min(...Object.values(FACTORY_LEGACY_FIRST_BLOCK).map((row) => row.dopPerKWh));
    close(legacySettlementDOPPerKWh('CEPM'), 0.75 * lowest, 'distribuidora sin BTS-1 de fábrica: el menor (a la baja)', 1e-9);
    close(legacySettlementDOPPerKWh(undefined), 0.75 * lowest, 'sin distribuidora: el menor', 1e-9);
    close(legacySettlementDOPPerKWh(' edesur '), 0.75 * 6.05, 'normaliza la distribuidora', 1e-9);
    // Cuándo aplica: solo activada, en el régimen anterior y con inyección a la red.
    assert.equal(legacyAnnualSettlementApplies(legacy().rates), false, 'sin el campo: no (lo guardado no cambia)');
    assert.equal(legacyAnnualSettlementApplies(legacy({ legacyAnnualSettlement: true }).rates), true);
    assert.equal(legacyAnnualSettlementApplies(project({ legacyAnnualSettlement: true }).rates), false, 'SIE-007 tiene su propia liquidación');
    assert.equal(legacyAnnualSettlementApplies(legacy({ legacyAnnualSettlement: true, ...gridConnectionFields('zero_export') }).rates), false, 'inyección cero: no hay crédito');
    assert.equal(legacyAnnualSettlementApplies(legacy({ legacyAnnualSettlement: true, ...gridConnectionFields('off_grid') }).rates), false, 'aislado: no hay crédito');
    assert.equal(legacyAnnualSettlementApplies(legacy({ legacyAnnualSettlement: 'yes' as never }).rates), false, 'solo true activa');
    assert.equal(resolveAssumptions(legacy()).legacyAnnualSettlementDOPPerKWh, null);
    close(resolveAssumptions(legacy({ legacyAnnualSettlement: true })).legacyAnnualSettlementDOPPerKWh as number, 0.75 * 6.05, 'supuesto resuelto', 1e-9);
    // El precio se guarda en la propuesta al activarla: un cambio futuro de los bloques de fábrica no la cambia.
    const ctx = { equipmentCatalog: [], tariffMatrix: DEFAULT_RD_TARIFF_MATRIX } as never;
    const activated = applyProjectEdit(legacy(), { kind: 'rates', patch: { legacyAnnualSettlement: true } }, ctx);
    close(activated.rates.legacyAnnualSettlementDOPPerKWh as number, 0.75 * 6.05, 'al activarla se siembra el de fábrica de EDESUR', 1e-9);
    const moved = applyProjectEdit(activated, { kind: 'rates', patch: { distributor: 'EDENORTE' } }, ctx);
    close(moved.rates.legacyAnnualSettlementDOPPerKWh as number, 0.75 * 5.97, 'cambiar de distribuidora con el de fábrica: pasa al de la nueva', 1e-9);
    const custom = reconcileLegacySettlement({ ...activated.rates, legacyAnnualSettlementDOPPerKWh: 4 }, { ...activated.rates, legacyAnnualSettlementDOPPerKWh: 4, distributor: 'EDENORTE' }, { distributor: 'EDENORTE' });
    assert.equal(custom.legacyAnnualSettlementDOPPerKWh, 4, 'un precio distinto del de fábrica se conserva');
    const switchedOff = applyProjectEdit(activated, { kind: 'rates', patch: { legacyAnnualSettlement: false } }, ctx);
    assert.equal(switchedOff.rates.legacyAnnualSettlementDOPPerKWh, activated.rates.legacyAnnualSettlementDOPPerKWh, 'apagarla no borra el precio');
    assert.equal(resolveLegacySettlementDOPPerKWh({ distributor: 'EDESUR', legacyAnnualSettlementDOPPerKWh: 4 }), 4, 'el guardado manda sobre el de fábrica');
    assert.equal(resolveAssumptions(legacy({ legacyAnnualSettlement: true, legacyAnnualSettlementDOPPerKWh: 4 })).legacyAnnualSettlementDOPPerKWh, 4);
    // Sistema sobredimensionado: produce más de lo que consume, sobra crédito al cierre.
    const big = { panels: 10, consumption: 250 };
    const stored = calculateProjectFinancialSummary(legacy({ legacyAnnualSettlement: true, legacyAnnualSettlementDOPPerKWh: 4 }, big));
    close(stored.annualCreditSettlementUSD ?? 0, ((stored.annualCreditSettlementKWh ?? 0) * 4) / 60, 'el motor usa el precio guardado', 0.06);
    const off = calculateProjectFinancialSummary(legacy({}, big));
    const offExplicit = calculateProjectFinancialSummary(legacy({ legacyAnnualSettlement: false }, big));
    assert.deepEqual(offExplicit.monthlyBreakdown, off.monthlyBreakdown, 'false explícito = sin el campo');
    assert.equal(off.annualCreditSettlementKWh, undefined, 'sin activar: sin liquidación (como antes)');
    assert.ok(off.monthlyBreakdown.every((m) => m.tariffBill === undefined), 'sin activar: sin factura neta');
    const on = calculateProjectFinancialSummary(legacy({ legacyAnnualSettlement: true }, big));
    const price = 0.75 * 6.05;
    const fx = 60;
    const rateUSD = legacy().rates.energyCostPerKWh;
    // Neteo kWh contra kWh del crédito reconocido (75 % de lo exportado, la retención del régimen se conserva), con arrastre.
    let carried = 0;
    let expectedSavedKWh = 0;
    on.monthlyBreakdown.forEach((m) => {
      const withdrawn = Math.max(0, m.consumptionKWh - m.solarSelfConsumedKWh);
      const available = carried + m.netExportCreditKWh;
      const applied = Math.min(available, withdrawn);
      carried = available - applied;
      expectedSavedKWh += m.solarSelfConsumedKWh + applied;
    });
    assert.ok(carried > 0, 'sobra crédito al cierre del año');
    close(on.annualCreditSettlementKWh ?? 0, carried, 'remanente = crédito que no se consumió', 0.11);
    close(on.annualCreditSettlementUSD ?? 0, (carried * price) / fx, 'remanente × 75 % del primer bloque / tasa', 0.06);
    close(on.year1SavingsUSD, expectedSavedKWh * rateUSD + (carried * price) / fx, 'ahorro = (autoconsumo + crédito aplicado) × precio + liquidación', 0.3);
    assert.ok(on.year1SavingsUSD < off.year1SavingsUSD, 'el excedente ya no se valora a la tarifa completa');
    assert.deepEqual(on.monthlyBreakdown.map((m) => m.gridExportedKWh), off.monthlyBreakdown.map((m) => m.gridExportedKWh), 'la energía no cambia');
    assert.deepEqual(on.monthlyBreakdown.map((m) => m.netExportCreditKWh), off.monthlyBreakdown.map((m) => m.netExportCreditKWh), 'la retención no cambia');
    assert.ok(on.monthlyBreakdown.every((m) => (m.gridUseChargeUSD ?? 0) === 0), 'el régimen anterior no cobra cargo por uso de la red');
    // Sistema que nunca cubre el consumo del mes: todo el crédito se consume, la opción no cambia el ahorro.
    const small = { panels: 4, consumption: 900 };
    const smallOff = calculateProjectFinancialSummary(legacy({}, small));
    const smallOn = calculateProjectFinancialSummary(legacy({ legacyAnnualSettlement: true }, small));
    assert.equal(smallOn.annualCreditSettlementKWh, 0, 'no sobra crédito');
    close(smallOn.year1SavingsUSD, smallOff.year1SavingsUSD, 'sin remanente el ahorro es el mismo', 0.3);
    // Inyección cero o SIE-007: el campo se ignora.
    const zeroOff = calculateProjectFinancialSummary(legacy({ ...gridConnectionFields('zero_export') }, big));
    const zeroOn = calculateProjectFinancialSummary(legacy({ ...gridConnectionFields('zero_export'), legacyAnnualSettlement: true }, big));
    assert.deepEqual(zeroOn.monthlyBreakdown, zeroOff.monthlyBreakdown, 'inyección cero: sin efecto');
    const sieOff = calculateProjectFinancialSummary(project({}, big));
    const sieOn = calculateProjectFinancialSummary(project({ legacyAnnualSettlement: true }, big));
    assert.deepEqual(sieOn.monthlyBreakdown, sieOff.monthlyBreakdown, 'SIE-007: sin efecto');
    // Dock: el interruptor solo en el régimen anterior con red.
    const dock = (p: ProjectSimulation) => render(h(RatesFields, { project: p, projectionEnabled: false, updateRates: noop, updateSpecs: noop } as never));
    assert.match(dock(legacy()), /id="pd-rates-legacy-settlement"[^>]*aria-checked="false"|aria-checked="false"[^>]*id="pd-rates-legacy-settlement"/, 'régimen anterior: interruptor apagado');
    assert.match(dock(legacy({ legacyAnnualSettlement: true })), /aria-checked="true"[^>]*id="pd-rates-legacy-settlement"|id="pd-rates-legacy-settlement"[^>]*aria-checked="true"/, 'activada: encendido');
    assert.doesNotMatch(dock(project()), /pd-rates-legacy-settlement/, 'SIE-007: sin interruptor');
    assert.doesNotMatch(dock(legacy({ ...gridConnectionFields('zero_export') })), /pd-rates-legacy-settlement/, 'inyección cero: sin interruptor');
    assert.match(dock(legacy({ distributor: 'CEPM' })), /se usa el menor de las EDE/, 'CEPM: el tip dice que el bloque es un sustituto');
    // El método de valoración describe la opción cuando aplica.
    assert.match(describeValuationMethod(legacy({ legacyAnnualSettlement: true }).rates).detail, /liquidación anual.*RD\$4\.54\/kWh/);
    assert.doesNotMatch(describeValuationMethod(legacy().rates).detail, /liquidación/, 'sin activarla, la descripción de siempre');
  }
  // ── 3. Rango del cargo fijo: energía retirada o consumo neto ──
  {
    assert.equal(resolveFixedChargeTierBasis({}), 'withdrawn', 'de fábrica: la energía retirada (conservador)');
    assert.equal(resolveFixedChargeTierBasis({ fixedChargeTierBasis: 'net' }), 'net');
    assert.equal(resolveFixedChargeTierBasis({ fixedChargeTierBasis: 'gross' as never }), 'withdrawn', 'valor desconocido: el de fábrica');
    assert.equal(resolveAssumptions(project()).fixedChargeTierBasis, 'withdrawn');
    assert.equal(resolveAssumptions(project({ fixedChargeTierBasis: 'net' })).fixedChargeTierBasis, 'net');
    // 400 kWh/mes y 2.4 kWp: se retiran más de 100 kWh, pero el neto facturado queda en 100 o menos algunos meses.
    const withdrawn = calculateProjectFinancialSummary(project());
    const net = calculateProjectFinancialSummary(project({ fixedChargeTierBasis: 'net' }));
    const tariff = proposalBillingTariff(project().rates);
    assert.ok(tariff?.fixedChargeTiers?.length, 'EDESUR BTS-1 tiene cargo fijo por rango');
    const usd = (dop: number) => Math.round((dop / 60) * 100) / 100;
    let differs = 0;
    withdrawn.monthlyBreakdown.forEach((m, i) => {
      const bill = m.tariffBill!;
      const netBill = net.monthlyBreakdown[i].tariffBill!;
      assert.equal(bill.fixedChargeUSD, usd(fixedChargeDOP(tariff!, bill.withdrawnKWh)), `${m.month}: rango por energía retirada`);
      assert.equal(netBill.fixedChargeUSD, usd(fixedChargeDOP(tariff!, netBill.netBilledKWh)), `${m.month}: rango por consumo neto`);
      if (netBill.fixedChargeUSD !== bill.fixedChargeUSD) differs++;
    });
    assert.ok(differs > 0, 'el caso de prueba cruza el límite de 100 kWh en algún mes');
    assert.ok(net.year1SavingsUSD > withdrawn.year1SavingsUSD, 'por consumo neto la factura con sistema es menor');
    close(net.year1SavingsUSD - withdrawn.year1SavingsUSD, sum(withdrawn.monthlyBreakdown.map((m, i) => m.tariffBill!.fixedChargeUSD - net.monthlyBreakdown[i].tariffBill!.fixedChargeUSD)), 'la diferencia es solo el cargo fijo', 0.02);
    // El desglose del dock usa el mismo criterio que el motor.
    const breakdownWithdrawn = buildBillBreakdown(project())!;
    const breakdownNet = buildBillBreakdown(project({ fixedChargeTierBasis: 'net' }))!;
    const fixedLine = (b: typeof breakdownNet) => b.lines.find((line) => line.id === 'fixed')!;
    assert.ok(fixedLine(breakdownNet).afterDOP < fixedLine(breakdownWithdrawn).afterDOP, 'desglose: cargo fijo con sistema menor por consumo neto');
    assert.equal(fixedLine(breakdownNet).beforeDOP, fixedLine(breakdownWithdrawn).beforeDOP, 'sin sistema no cambia (retirado = neto)');
    // Supuesto editable con su valor vigente; el dock muestra el selector.
    const item = (rates: UtilityRates) => unverifiedAssumptions(rates).find((a) => a.id === 'fixed_charge_tier_basis')!;
    assert.equal(item(project().rates).editable, true);
    assert.match(item(project().rates).valueText, /retirada/);
    assert.match(item(project({ fixedChargeTierBasis: 'net' }).rates).valueText, /neto/);
    const dock = render(h(RatesFields, { project: project(), projectionEnabled: false, updateRates: noop, updateSpecs: noop } as never));
    assert.match(dock, /data-fixed-charge-tier-basis="withdrawn"/, 'el dock muestra el criterio vigente');
    assert.match(dock, />Retirada</, 'opción corta: cabe en el control de 172 px');
    assert.match(dock, />Neto</);
    const options = fixedChargeTierBasisOptions();
    assert.deepEqual(options.map((o) => o.patch), [{ fixedChargeTierBasis: 'withdrawn' }, { fixedChargeTierBasis: 'net' }]);
    const ctx = { equipmentCatalog: [], tariffMatrix: DEFAULT_RD_TARIFF_MATRIX } as never;
    const toggled = applyProjectEdit(project(), { kind: 'rates', patch: options[1].patch }, ctx);
    assert.equal(resolveAssumptions(toggled).fixedChargeTierBasis, 'net', 'el selector aplica el criterio por la regla de edición');
    const flatDock = render(h(RatesFields, { project: project({ energyRateSource: 'manual' }), projectionEnabled: false, updateRates: noop, updateSpecs: noop } as never));
    assert.doesNotMatch(flatDock, /data-fixed-charge-tier-basis/, 'precio único sin cargo por rango: sin selector');
  }
});

await section('RegulatoryNoteByTariff', async () => {
  /** Fase 1 del plan tarifario. */
  // ── 1d. Nota regulatoria según el tipo de tarifa ──────────────────────────────────────────────────
  assert.equal(tariffChargeKind('EDESUR', 'BTS-1'), 'single_price');
  assert.equal(tariffChargeKind('EDESUR', 'BTS2'), 'single_price');
  assert.equal(tariffChargeKind('CEPM', 'RBT-1'), 'single_price');
  assert.equal(tariffChargeKind('CEPM', 'BTS1'), 'single_price');
  for (const code of ['BTD', 'BTH', 'MTD1', 'MTD-2', 'MTH']) assert.equal(tariffChargeKind('EDENORTE', code), 'demand', code);
  assert.equal(tariffChargeKind('CEPM', 'RBT-2'), 'demand');
  assert.equal(tariffChargeKind('EDESUR', 'VMT1'), 'unknown');
  const ctx = (distributor: string, tariffCode: string, extra: Record<string, unknown> = {}) => createDocumentTextContext({ distributor, tariffCode, gridExportFeePct: 25, isZeroExport: false, hasBattery: false, ...extra });
  const chargeSentence = 'equivalente al 25% del valor de la energía excedente exportada';
  assert.ok(regulatoryNoteDefault(ctx('EDENORTE', 'BTS1')).includes(chargeSentence), 'BTS-1 conserva el cargo');
  assert.ok(regulatoryNoteDefault(ctx('CEPM', 'RBT-1')).includes(chargeSentence), 'RBT-1 conserva el cargo');
  for (const [d, code] of [['EDESUR', 'BTD'], ['EDENORTE', 'MTD1'], ['EDEESTE', 'BTH'], ['CEPM', 'RBT-2']]) {
    const note = regulatoryNoteDefault(ctx(d, code));
    assert.ok(!note.includes(chargeSentence), `${d}/${code}: sin cargo por uso de red`);
    assert.ok(note.includes('no aplica el cargo por derecho de uso de la red'), note);
    assert.ok(note.includes('un 25% de la energía excedente exportada'), `${d}/${code}: declara el criterio del cálculo actual`);
    assert.equal(note.split('\n\n').length, 4);
  }
  assert.ok(!regulatoryNoteDefault(ctx('EDESUR', 'BTD', { gridExportFeePct: 0 })).includes('% de la energía excedente'), 'Sin retención no menciona porcentaje');
  // Inyección cero y tarifas no clasificadas no cambian.
  assert.ok(regulatoryNoteDefault(ctx('EDESUR', 'VMT1')).includes(chargeSentence));
  assert.ok(regulatoryNoteDefault(ctx('EDESUR', 'BTD', { isZeroExport: true })).includes('no aplican cargos por uso de la red'));
  assert.ok(regulatoryNoteDefault(ctx('EDESUR', 'BTD', { isZeroExport: true, regulatoryNoteEdition: 'legacy' })).includes('no genera cargos por derecho de uso de la red'), 'enlaces anteriores: frase anterior');
  // Edición «legacy» (enlaces publicados antes del cambio): texto anterior para cualquier tarifa.
  assert.ok(regulatoryNoteDefault(ctx('EDESUR', 'BTD', { regulatoryNoteEdition: 'legacy' })).includes(chargeSentence));
  // Un texto personalizado nunca se toca.
  const customNote = 'Nota propia del instalador.';
  assert.equal(resolveDocumentText('projectDescription.regulatoryNote', { customization: { regulatoryNote: customNote } as never }, ctx('EDESUR', 'BTD')).text, customNote);
  // Publicación: la nota vigente viaja siempre en el enlace nuevo, así el visor no la recalcula.
  const published = publishedDocumentTexts({ customization: {} }, ctx('EDESUR', 'BTD'));
  assert.equal(published[docTextKey('projectDescription.regulatoryNote')], regulatoryNoteDefault(ctx('EDESUR', 'BTD')));
  assert.deepEqual(Object.keys(published), [docTextKey('projectDescription.regulatoryNote')], 'Ningún otro texto por defecto se publica');
  // Visor: enlace nuevo → nota publicada; enlace antiguo (sin doc:) → edición legacy.
  assert.equal(viewerText('projectDescription.regulatoryNote', published, {}, ctx('EDESUR', 'BTD')), published[docTextKey('projectDescription.regulatoryNote')]);
  assert.ok(viewerText('projectDescription.regulatoryNote', {}, {}, ctx('EDESUR', 'BTD', { regulatoryNoteEdition: 'legacy' })).includes(chargeSentence));
});

await section('ZeroExportTexts', async () => {
  /**
   * Inyección cero: el sistema se diseña para el autoconsumo y una mayor independencia de la red. Ningún texto del
   * documento puede presentarlo como un sistema de medición neta, de exportación o de crédito de excedentes.
   * Conectado a red y aislado conservan sus textos.
   */
  const EXPORT_WORDING = /medici[oó]n neta|net metering|excedente se acreditar|cr[eé]dito|derecho de uso de la red|bidireccional|exportaci[oó]n de excedentes|optimizar la inyecci/i;
  // Contexto nuevo y heredado (solo `isZeroExport`, como las propuestas anteriores a `gridConnection`).
  const zeroContexts = [
    createDocumentTextContext({ gridConnection: 'zero_export', isZeroExport: true, hasBattery: false }),
    createDocumentTextContext({ isZeroExport: true, hasBattery: true }),
  ];
  const grid = createDocumentTextContext({});
  const island = createDocumentTextContext({ gridConnection: 'off_grid', isZeroExport: true, hasBattery: true });
  const text = (key: string, ctx = zeroContexts[0], source: object = {}) => resolveDocumentText(key, source, ctx).text;
  for (const ctx of zeroContexts) {
    // Nota regulatoria: autoconsumo e independencia, sin medición neta ni cita de la norma de generación distribuida.
    const note = regulatoryNoteDefault(ctx);
    assert.ok(!EXPORT_WORDING.test(note), note);
    assert.ok(/autoconsumo/i.test(note), `nota: autoconsumo\n${note}`);
    assert.ok(/independencia/i.test(note), `nota: independencia de la red\n${note}`);
    assert.ok(/antivertido/i.test(note), 'nota: limitador antivertido');
    assert.ok(!/SIE-007/.test(note), `nota: la Res. SIE-007 regula la medición neta, no la inyección cero\n${note}`);
    for (const key of [
      'quotation.servicesIncluded', 'executiveSummary.footnoteRight', 'executiveSummary.footnote', 'aboutUs.pillar3.text',
      'executiveSummary.row2.injection', 'quotation.installTypeValue', 'toc.projectDescription.subtitle',
    ]) {
      const value = text(key, ctx);
      assert.ok(!EXPORT_WORDING.test(value), `${key}: ${value}`);
      assert.ok(!/SIE-007/.test(value), `${key} no cita la SIE-007: ${value}`);
    }
    assert.ok(/antivertido/i.test(text('quotation.servicesIncluded', ctx)), 'servicios: limitador antivertido');
    assert.ok(/autoconsumo/i.test(text('executiveSummary.footnoteRight', ctx)));
    assert.equal(text('executiveSummary.row2.injection', ctx), 'Tipo de Instalación');
    assert.ok(/autoconsumo/i.test(text('quotation.installTypeValue', ctx)));
  }
  // Los servicios se parten en viñetas por comas y punto y coma: cada servicio debe quedar entero.
  assert.ok(!/[;]/.test(text('quotation.servicesIncluded')));
  for (const item of text('quotation.servicesIncluded').replace(/\.$/, '').split(',')) assert.ok(item.trim().length > 3, item);
  // Conectado a red: los textos de siempre.
  assert.ok(/Medición Neta/.test(regulatoryNoteDefault(grid)));
  assert.equal(text('quotation.servicesIncluded', grid), FACTORY_TEXTS.servicesIncludedText);
  assert.equal(text('executiveSummary.footnoteRight', grid), 'Régimen de Medición Neta • Certificación CNE / SIE');
  assert.equal(text('executiveSummary.footnote', grid), '* Estimación calculada conforme al marco regulatorio dominicano, Resolución SIE-007 y Ley 57-07.');
  assert.equal(text('executiveSummary.row2.injection', grid), 'Tipo de Instalación');
  assert.equal(text('quotation.installTypeValue', grid), 'Fotovoltaica');
  assert.ok(/medición neta/i.test(text('aboutUs.pillar3.text', grid)));
  assert.equal(text('toc.projectDescription.subtitle', grid), 'Criterios de Dimensionamiento y Resolución SIE-007');
  // Aislado: sus textos no cambian (sin variante propia toma la de red, como antes), y nunca hablan de inyección cero.
  assert.equal(text('executiveSummary.footnoteRight', island), 'Sistema aislado (modo isla) • Sin conexión a la red');
  assert.ok(!/medición neta/i.test(text('quotation.servicesIncluded', island)));
  for (const key of ['quotation.installTypeValue', 'executiveSummary.row2.injection', 'executiveSummary.footnote', 'toc.projectDescription.subtitle']) {
    assert.equal(text(key, island), text(key, grid), `${key}: aislado conserva su texto`);
  }
  assert.ok(!/medición neta|interconexi/i.test(text('aboutUs.pillar3.text', island)), 'aislado: sin medición neta ni interconexión');
  for (const key of ['quotation.installTypeValue', 'aboutUs.pillar3.text', 'executiveSummary.footnote']) assert.ok(!/inyecci[oó]n cero/i.test(text(key, island)), `${key}: aislado no es inyección cero`);
  // Un texto de fábrica guardado (de cualquier modo) sigue al modo actual; uno editado por el usuario se respeta.
  for (const [key, source] of ([
    ['quotation.servicesIncluded', { customization: { servicesIncludedText: FACTORY_TEXTS.servicesIncludedText } }],
    ['executiveSummary.footnoteRight', { customization: { texts: { 'executiveSummary.footnoteRight': 'Régimen de Medición Neta • Certificación CNE / SIE' } } }],
    ['executiveSummary.footnote', { customization: { texts: { 'executiveSummary.footnote': '* Estimación calculada conforme al marco regulatorio dominicano, Resolución SIE-007 y Ley 57-07.' } } }],
    ['executiveSummary.row2.injection', { customization: { texts: { 'executiveSummary.row2.injection': 'Régimen de Inyección' } } }],
    ['quotation.installTypeValue', { customization: { texts: { 'quotation.installTypeValue': 'Fotovoltaica' } } }],
  ] as Array<[string, any]>)) {
    const resolved = resolveDocumentText(key, source, zeroContexts[0]);
    assert.ok(!EXPORT_WORDING.test(resolved.text) && !/SIE-007/.test(resolved.text), `${key} guardado de fábrica sigue al modo: ${resolved.text}`);
    // `quotation.servicesIncluded` se guarda en su campo heredado; el resto, en `texts`.
    const saved: any = key === 'quotation.servicesIncluded' ? { customization: { servicesIncludedText: resolved.text } } : { customization: { texts: { [key]: resolved.text } } };
    const back = resolveDocumentText(key, saved, grid).text;
    assert.equal(back, resolveDocumentText(key, {}, grid).text, `${key}: la variante de inyección cero guardada vuelve a la de red al cambiar de modo`);
  }
  const custom = 'Trámites con la distribuidora a cargo del cliente.';
  assert.equal(resolveDocumentText('quotation.servicesIncluded', { customization: { servicesIncludedText: custom } } as any, zeroContexts[0]).text, custom, 'personalizado: intacto');
  // Diagrama de flujo técnico: el de red muestra medición bidireccional; el de inyección cero, autoconsumo sin exportación.
  const gridDiagram = connectionFlowDiagram('grid_export');
  const zeroDiagram = connectionFlowDiagram('zero_export');
  assert.notEqual(gridDiagram.src, zeroDiagram.src);
  assert.ok(/^data:image\/svg\+xml/.test(zeroDiagram.src), 'diagrama de inyección cero en SVG');
  const svg = decodeURIComponent(zeroDiagram.src.replace(/^data:image\/svg\+xml;charset=utf-8,/, ''));
  assert.ok(/ANTIVERTIDO/.test(svg) && /AUTOCONSUMO/.test(svg), 'el diagrama nombra el limitador y el autoconsumo');
  assert.ok(!/EXPORTACI|NET METERING|BIDIRECCIONAL/i.test(svg), 'el diagrama de inyección cero no muestra exportación');
  assert.ok(/autoconsumo/i.test(zeroDiagram.alt));
  const noBattery = decodeURIComponent(connectionFlowDiagram('zero_export', { hasBattery: false }).src.replace(/^data:image\/svg\+xml;charset=utf-8,/, ''));
  assert.ok(/ALMACENAMIENTO/.test(svg) && !/ALMACENAMIENTO/.test(noBattery), 'sin baterías no se dibuja el almacenamiento');
  assert.ok(/ANTIVERTIDO/.test(noBattery) && /AUTOCONSUMO/.test(noBattery));
});

// Distribuidora por provincia: una tabla pura en el dominio y la misma precedencia en la fábrica única, «Nueva simulación», el
// asistente y los agentes. Nunca reescribe lo guardado: si la provincia cambia, se avisa y se ofrece.
await section('ProvinceDistributor', async () => {
  const named = (prefix: string) => RD_PROVINCES.find((p) => p.name.startsWith(prefix))!.name;
  const SD = named('Santo Domingo'), STI = named('Santiago'), ALT = named('La Altagracia'), BAR = named('Barahona');
  // ── La tabla ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────
  const EXPECTED: Record<string, string[]> = {
    EDENORTE: ['Santiago', 'La Vega', 'Duarte', 'Puerto Plata', 'Espaillat', 'María Trinidad Sánchez', 'Monseñor Nouel', 'Sánchez Ramírez', 'Valverde', 'Santiago Rodríguez', 'Monte Cristi', 'Samaná', 'Hermanas Mirabal', 'Dajabón'],
    EDESUR: ['San Cristóbal', 'San José de Ocoa', 'Azua', 'San Juan', 'Elías Piña', 'Baoruco', 'Independencia', 'Barahona', 'Pedernales', 'Peravia'],
    EDEESTE: ['Monte Plata', 'Hato Mayor', 'San Pedro de Macorís', 'El Seibo', 'La Romana'],
  };
  let checked = 0;
  for (const [distributor, provinces] of Object.entries(EXPECTED)) for (const province of provinces) {
    const matches = RD_PROVINCES.filter((p) => p.name === province || p.name.startsWith(`${province} (`));
    assert.equal(matches.length, 1, `${province} está en RD_PROVINCES`);
    assert.deepEqual(distributorsForProvince(matches[0].name), [distributor], province);
    checked++;
  }
  assert.deepEqual(distributorsForProvince(SD), ['EDEESTE', 'EDESUR']);
  assert.deepEqual(distributorsForProvince(ALT), ['EDEESTE', 'CEPM']);
  assert.equal(checked + 2, RD_PROVINCES.length, 'todas las provincias tienen distribuidora');
  assert.deepEqual(distributorsForProvince('Provincia escrita a mano'), [], 'lo desconocido no se adivina');
  // ── Precedencia ──────────────────────────────────────────────────────────────────────────────────────────────────────────────
  const pick = (province: string | undefined, settings: UtilityDistributor, requested?: UtilityDistributor) => {
    const r = resolveDistributor({ requested, province, settings });
    return [r.distributor, r.reason, r.alternatives.join()];
  };
  assert.deepEqual(pick(STI, 'EDEESTE'), ['EDENORTE', 'province', '']);
  assert.deepEqual(pick(STI, 'EDEESTE', 'EDESUR'), ['EDESUR', 'requested', ''], 'lo que dice el usuario o la factura manda');
  assert.deepEqual(pick(SD, 'EDESUR'), ['EDESUR', 'settings', 'EDEESTE'], 'Ajustes, si sirve en la provincia');
  assert.deepEqual(pick(SD, 'EDENORTE'), ['EDEESTE', 'province', 'EDESUR']);
  assert.deepEqual(pick(ALT, 'CEPM'), ['CEPM', 'settings', 'EDEESTE']);
  assert.deepEqual(pick(undefined, 'EDENORTE'), ['EDENORTE', 'settings', ''], 'sin provincia indicada, la distribuidora de Ajustes');
  // ── Fábrica única: distribuidora, tarifa, precio y régimen a la vez ──────────────────────────────────────────────────────────
  const build = (client: Parameters<typeof createNewProposal>[0]['client'], source: 'menu' | 'assistant' | 'agent' = 'menu') => createNewProposal({
    source, defaults: DEFAULT_SIMULATION_SETTINGS, tariffMatrix: DEFAULT_RD_TARIFF_MATRIX, client, identity: { id: 'x', now: '2026-12-06T00:00:00.000Z', sequence: { projectId: 'P', quoteNumber: 'Q' } },
  });
  for (const source of ['menu', 'assistant', 'agent'] as const) {
    const p = build({ province: STI }, source);
    assert.deepEqual([p.rates.distributor, p.client.distributor], ['EDENORTE', 'EDENORTE'], source);
    const explicit = build({ province: STI, distributor: 'EDENORTE' }, source);
    assert.deepEqual(p.rates, explicit.rates, 'tarifa, precio, fila y cargo son los de pedirla expresamente');
  }
  assert.equal(build({ province: ALT, distributor: 'CEPM' }).rates.distributor, 'CEPM');
  assert.equal(build({}).rates.distributor, DEFAULT_SIMULATION_SETTINGS.defaultDistributor);
  // ── Menú y asistente coinciden ───────────────────────────────────────────────────────────────────────────────────────────────
  const store = useSimulationStore;
  let seq = 0;
  const call = async (name: string, args: Record<string, unknown>) =>
    await executeAssistantToolset({ name, args }, { source: 'app-assistant', owner: assistantOwner(), turnId: 't', callId: `c${++seq}` }) as any;
  resetEvalStore();
  store.getState().createNewProject({ name: 'Menú', province: BAR });
  const menu = projectOf(store.getState().activeProjectId);
  const made = await call('create_proposal', { clientName: 'Asistente', province: 'Barahona' });
  assert.deepEqual([menu.rates.distributor, menu.rates.tariffCode], ['EDESUR', projectOf(made.proposalId).rates.tariffCode]);
  assert.equal(projectOf(made.proposalId).rates.distributor, 'EDESUR');
  assert.equal(made.warnings.some((w: string) => /asumi/i.test(w)), false, 'una sola distribuidora posible: nada que avisar');
  // Donde sirven varias, el resultado dice cuál se asumió y cuál es la otra.
  const capital = await call('create_proposal', { clientName: 'Capital', province: 'Santo Domingo' });
  assert.match(capital.warnings.join(' '), /EDEESTE.*EDESUR/);
  assert.doesNotMatch((await call('create_proposal', { province: 'Santo Domingo', distributor: 'EDESUR' })).warnings.join(' '), /asumi/i);
  // El código tarifario se valida con la distribuidora resuelta, no con la de Ajustes.
  store.setState({ tariffMatrix: DEFAULT_RD_TARIFF_MATRIX, defaultSimulationSettings: { ...DEFAULT_SIMULATION_SETTINGS, defaultDistributor: 'CEPM', defaultTariffCode: 'RBT-1' } });
  assert.equal((await call('create_proposal', { province: 'Santiago', tariffCode: 'BTS1' })).status, 'applied');
  // ── Cambiar la provincia después: avisa y ofrece, no cambia sola ─────────────────────────────────────────────────────────────
  resetEvalStore();
  const id = await seedFreshProposal();
  assert.equal(distributorMismatch({ province: SD, distributor: 'EDEESTE' }), null);
  assert.deepEqual(distributorMismatch({ province: STI, distributor: 'EDEESTE' })?.suggested, 'EDENORTE');
  assert.equal(distributorMismatch({ province: 'A mano', distributor: 'EDEESTE' }), null);
  const moved = await call('edit_proposal', { proposalId: id, ops: [{ op: 'set', path: 'client.province', valueJson: JSON.stringify(STI) }] });
  assert.equal(projectOf(id).rates.distributor, 'EDEESTE', 'no se cambia en silencio');
  assert.match(moved.warnings.join(' '), /EDEESTE.*Santiago.*EDENORTE/);
  assert.doesNotMatch(moved.warnings.join(' '), /[a-z]+_[a-z]+|dilo|pregunta si/, 'el aviso sale en la tarjeta: sin herramientas ni órdenes al modelo');
  const both = await call('edit_proposal', { proposalId: id, ops: [{ op: 'set_tariff', distributor: 'EDENORTE' }] });
  assert.equal(projectOf(id).rates.distributor, 'EDENORTE');
  assert.doesNotMatch(both.warnings.join(' '), /no da servicio/);
  // Un cambio que no toca ni provincia ni distribuidora no repite el aviso.
  await call('edit_proposal', { proposalId: id, ops: [{ op: 'set_tariff', distributor: 'EDESUR' }] });
  assert.doesNotMatch((await call('edit_proposal', { proposalId: id, ops: [{ op: 'set_margin_pct', pct: 33 }] })).warnings.join(' '), /no da servicio/);
});

await section('ProvinceHSPLookup', async () => {
  // Issue #264: la coincidencia exacta del nombre gana sobre una parcial que aparece antes en la tabla.
  const cases: Array<[string, string]> = [
    ['Santiago Rodríguez', 'SRO'],
    ['Santiago Rodriguez', 'SRO'],
    ['  santiago rodríguez ', 'SRO'],
    ['Santiago', 'ST'],
  ];
  for (const [input, code] of cases) assert.equal(getProvinceHSP(input).code, code, `${input} → ${code}`);
  // Cada provincia, por su propio nombre (con y sin tildes), se resuelve a sí misma.
  const plain = (text: string) => text.normalize('NFD').replace(/[̀-ͯ]/g, '');
  for (const province of RD_PROVINCES) {
    assert.equal(getProvinceHSP(province.name).code, province.code, `${province.name} se resuelve a sí misma`);
    assert.equal(getProvinceHSP(plain(province.name)).code, province.code, `${plain(province.name)} (sin tildes)`);
  }
  // Sin coincidencia exacta se mantienen la búsqueda parcial, los alias y el valor por defecto.
  assert.equal(getProvinceHSP('Provincia Santiago de los Caballeros').code, 'ST', 'parcial');
  assert.equal(getProvinceHSP('Jarabacoa').code, getProvinceHSP('La Vega').code, 'alias');
  assert.equal(getProvinceHSP('').code, RD_PROVINCES[0].code, 'vacío: por defecto');
  assert.equal(getProvinceHSP('Ciudad inexistente').code, RD_PROVINCES[0].code, 'sin coincidencia: por defecto');
});

done();
