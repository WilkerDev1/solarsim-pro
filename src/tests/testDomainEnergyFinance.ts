import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { calculateFinancialSummary, calculateFinancialSummary as calculateFinancialSummaryBase, calculateProjectFinancialSummary, calculateCostMatrixSummary } from '../engine/financeEngine';
import { BENCHMARK_PROJECT, BENCHMARK_LEGACY_SPECS } from '../engine/referenceCase';
import { ITBIS_RATE, LEY5707_CREDIT_RATE, appliesItemMargin, customItemsTaxBreakdown, isItemItbisExonerated } from '../../shared/financialRules';
import { LegacyProjectSpecs, UtilityRates, FinancialParams, type ProjectSimulation, type SystemSpecs, type InverterItemSpec, type PanelItemSpec } from '../types';
import { legacySpecs, legacyPatch } from './legacyFixtures';
import { calculateMonthlySolarProduction as calculateMonthlySolarProductionBase, calculateMonthlySolarProduction } from '../engine/solarEngine';
import { buildNewItem } from '../components/simulator/params/sections/equipment/equipmentGroupModel';
import { createAIProposalBase, prepareProposalDraftProject } from '../utils/proposalDraftProject';
import { DEFAULT_RD_TARIFF_MATRIX } from '../data/rdTariffs';
import { getProjectBatteries, calculateTotalBatteryCapacityKWh, calculateTotalDCCapacityKWp, calculateTotalInverterPowerKW, calculateTotalPanelCount, getProjectInverters, getProjectPanels } from '../utils/equipmentSpecsUtils';
import { buildCatalogSelectionUpdate } from '../components/simulator/params/logic/catalogSelection';
import { editEquipmentGroup, normalizeEquipmentEdit, selectCatalogEquipment } from '../utils/equipmentGroups';
import * as shared from '../../shared/projectDefaults';
import { batteryBank, readEquipment, batteryAutonomyHours, equipmentTotals, LEGACY_MIRROR_FIELDS, migrateLegacySpecs, DEFAULT_UNIT_PRICE_USD, describeEquipment, editEquipment, type EquipmentSpecs, applyLegacyEquipmentPatch } from '../../shared/equipment';
import type { SolarEquipmentItem } from '../types/equipment';
import { computeLoadProfilePreview } from '../components/simulator/params/logic/loadProfilePreview';
import { useSimulationStore as store } from '../store/useSimulationStore';
import { section, finish } from './support/testKitA';
import { restoreProjectContent } from '../store/sync/projectMutation';

const mirrorKeys = (specs: object) => LEGACY_MIRROR_FIELDS.filter((key) => key in specs);
const base = BENCHMARK_LEGACY_SPECS;

await section('FinancialEngineComprehensive', async () => {
  const defaultSpecs: LegacyProjectSpecs = {
    isDetailed: false, panelPowerW: 620, panelCount: 11 /* 6.82 kWp */, pricePerWattUSD: 1.13, inverterPowerKW: 8, inverterCount: 2, hasBattery: false, batteryCapacityKWh: 0,
    batteryCount: 0, batteryUnitPriceUSD: 1990, panelEfficiency: 21.8, tempCoeff: -0.35, systemLosses: 14.0, annualDegradation: 0.5, batteryDOD: 80,
  };
  const defaultRates: UtilityRates = { energyCostPerKWh: 0.22, distributor: 'EDEESTE', targetCoveragePct: 95, tariffCode: 'BTS1', currency: 'USD', usdExchangeRate: 60.0, gridExportFeePct: 25.0, annualEnergyInflationPct: 3.5 };
  const defaultFinancials: FinancialParams = { applyLey5707: true, applyITBISExemption: true, pricePerWattUSD: 1.13, discountRatePct: 10.0, projectLifespanYears: 25, co2FactorKgPerKWh: 0.481 };
  const monthlyConsumption = Array(12).fill(1000); // 12,000 kWh/year
  const calc = (specs: LegacyProjectSpecs, financials: FinancialParams = defaultFinancials) => calculateFinancialSummary('Santo Domingo / Distrito Nacional', specs, defaultRates, financials, monthlyConsumption);
  const near = (actual: number, expected: number, tolerance: number, message: string) => assert(Math.abs(actual - expected) < tolerance, message);
  // TEST 1: Solar Only (Simple Mode)
  const resSolarOnly = calc(defaultSpecs);
  assert(resSolarOnly.systemCapacityKWp === 6.82, 'Capacidad DC correcta (6.82 kWp)');
  near(resSolarOnly.grossInvestmentUSD, 6.82 * 1000 * 1.13, 0.1, 'Inversión Bruta Solar coincide');
  assert(resSolarOnly.batteryInvestmentUSD === 0, 'Inversión Baterías es 0');
  assert(resSolarOnly.itbisSavedUSD > 0, 'ITBIS Exonerado > 0 cuando applyITBISExemption es true');
  assert(resSolarOnly.ley5707CreditUSD > 0, 'Crédito Ley 57-07 > 0 cuando applyLey5707 es true');
  assert(resSolarOnly.netInvestmentUSD === Math.round((resSolarOnly.grossInvestmentUSD - resSolarOnly.ley5707CreditUSD) * 100) / 100, 'netInvestmentUSD = Gross - Ley5707');
  // TEST 2: Dynamic Storage Addition (3 Batteries)
  const specsWithBattery: LegacyProjectSpecs = { ...defaultSpecs, pricingMode: 'cost_matrix', hasBattery: true, batteryCount: 3, batteryCapacityKWh: 48, batteryUnitPriceUSD: 1990 };
  const financialsWithBattery: FinancialParams = { ...defaultFinancials, pricePerWattUSD: 2.59 };
  const resWithBattery = calc(specsWithBattery, financialsWithBattery);
  assert(resWithBattery.batteryInvestmentUSD > 0, 'Inversión Baterías > 0 en modo matriz de costos');
  assert(resWithBattery.grossInvestmentUSD > resSolarOnly.grossInvestmentUSD, 'Inversión con baterías en matriz de costos es mayor que sin baterías');
  // In direct_watt mode, the price per watt is all-inclusive (turnkey)
  const resDirectWatt = calc({ ...specsWithBattery, pricingMode: 'direct_watt', pricePerWattUSD: 1.38 }, financialsWithBattery);
  near(resDirectWatt.grossInvestmentUSD, 6.82 * 1000 * 1.38, 0.1, 'Inversión en modo Precio Directo es exactamente Capacidad * $/Wp (todo incluido sin sumar batería por fuera)');
  // TEST 3: ITBIS Exemption Toggle
  const resNoITBIS = calc(specsWithBattery, { ...financialsWithBattery, applyITBISExemption: false });
  assert(resNoITBIS.itbisSavedUSD === 0, 'itbisSavedUSD es 0 cuando applyITBISExemption es false');
  assert(resNoITBIS.netInvestmentUSD === Math.round((resWithBattery.netInvestmentUSD + resWithBattery.itbisSavedUSD) * 100) / 100, 'Precio neto final aumenta exactamente por el monto del ITBIS cuando se desactiva la exoneración');
  assert(resNoITBIS.paybackYears >= resWithBattery.paybackYears, 'Payback es más largo sin exoneración de ITBIS');
  // TEST 4: Ley 57-07 40% Tax Credit Toggle
  const resNoLey = calc(specsWithBattery, { ...financialsWithBattery, applyLey5707: false });
  assert(resNoLey.ley5707CreditUSD === 0, 'ley5707CreditUSD es 0 cuando applyLey5707 es false');
  assert(resNoLey.netInvestmentUSD === resWithBattery.grossInvestmentUSD, 'Inversión neta sin Ley 57-07 es igual a la inversión facturada de contrato');
  // TEST 5: Cash Flow Year 0 and Multi-Year Integrity
  assert(resWithBattery.cashFlow25Years.length === 25, '25 años de flujo de caja generados');
  near(resWithBattery.cashFlow25Years[0].taxCreditUSD, resWithBattery.ley5707CreditUSD / 3, 0.1, 'Crédito fiscal de Año 1 es exactamente 1/3 de la deducción total');
  assert(resWithBattery.cashFlow25Years[3].taxCreditUSD === 0, 'Crédito fiscal es 0 después del Año 3');
  // TEST 6: Battery Replacement Cost in Year 10
  const resWithReplacement = calc({ ...specsWithBattery, batteryLifespanYears: 10, batteryReplacementCostUSD: 3500 });
  near(resWithBattery.cashFlow25Years[9].netCashFlowUSD - resWithReplacement.cashFlow25Years[9].netCashFlowUSD, 3500, 0.1, 'Flujo de caja de Año 10 descuenta exactamente $3,500 de reemplazo de batería');
  // TEST 7: Detailed Cost Matrix Mode
  const resDetailed = calc({ ...specsWithBattery, isDetailed: true, panelUnitPriceUSD: 103.32, inverterUnitPriceUSD: 2300, batteryUnitPriceUSD: 1990, installationUnitPriceUSD: 170, saleMarginMultiplier: 1.25 });
  assert(resDetailed.costMatrix.items.length === 4, 'Matriz de costos contiene los 4 renglones');
  assert(resDetailed.costMatrix.porcentajeVentaUSD > 0, 'Precio de venta con margen calculado');
  assert(resDetailed.costMatrix.gananciaUSD > 0, 'Ganancia bruta calculada');
  assert(resDetailed.grossInvestmentUSD === Math.round(resDetailed.costMatrix.porcentajeVentaUSD * 100) / 100, 'Inversión bruta usa la matriz en modo detallado');
  // TEST 9: Custom Quotation Items with Exonerar ITBIS (Ley 57-07): $500 exonerado (ITBIS $90) + $300 no exonerado (se cobra ITBIS 18% = $54).
  const resCustom = calc(defaultSpecs, { ...defaultFinancials, customItems: [
    { id: 'custom_1', description: 'Estructura de Tejas de Barro', quantity: 1, unit: 'UD', unitPriceUSD: 500.0, exonerateITBIS: true, applyMargin: false }, // costo directo: solo el ITBIS
    { id: 'custom_2', description: 'Herrajes Generales No Renovables', quantity: 1, unit: 'GL', unitPriceUSD: 300.0, exonerateITBIS: false, applyMargin: false },
  ] });
  const baseRes = calc(defaultSpecs);
  // Base investment should increase by $500 (exonerated base) + $300 (non-exonerated base) + $54 (non-exonerated ITBIS charged to client) = $854.00
  near(resCustom.grossInvestmentUSD, baseRes.grossInvestmentUSD + 854.0, 0.01, `Inversión bruta incluye $800 de ítems + $54 de ITBIS no exonerado ($${resCustom.grossInvestmentUSD} vs $${baseRes.grossInvestmentUSD + 854.0})`);
  near(resCustom.itbisSavedUSD, baseRes.itbisSavedUSD + 90.0, 0.01, `ITBIS exonerado por Ley 57-07 incluye los $90 del ítem exonerado ($${resCustom.itbisSavedUSD} vs $${baseRes.itbisSavedUSD + 90})`);
  assert(resCustom.customItemsTotalUSD === 800.0, `customItemsTotalUSD reporta base de $800.00`);
  assert(resCustom.customItemsITBISUSD === 90.0, `customItemsITBISUSD reporta $90.00 de ITBIS exonerado`);
  assert(resCustom.customItemsNonExoneratedITBISUSD === 54.0, `customItemsNonExoneratedITBISUSD reporta $54.00 de ITBIS no exonerado`);
  // TEST 10: Commercial Pre-Tax Subtotal & Zero Wholesale Cost Leakage (limitador de $500 sin margen, $90 de ITBIS no exonerado)
  const resGiovanni = calc(
    { ...defaultSpecs, panelCount: 21, panelPowerW: 615, panelUnitPriceUSD: 80, inverterCount: 1, inverterUnitPriceUSD: 2300, hasBattery: true, batteryCount: 2, batteryCapacityKWh: 16.08, batteryUnitPriceUSD: 1990, installationUnitPriceUSD: 180, pricingMode: 'cost_matrix', saleMarginMultiplier: 1.40 },
    { ...defaultFinancials, applyITBISExemption: true, applyLey5707: true, customItems: [{ id: 'item-limiter', description: 'Limitador de potencia', quantity: 1, unit: 'UD', unitPriceUSD: 500, exonerateITBIS: false, applyMargin: false }] },
  );
  // 1. Costo mayorista interno (confidencial)
  const wholesaleCost = resGiovanni.costMatrix.precioNetoUSD;
  const baseWholesaleCost = resGiovanni.costMatrix.basePrecioNetoUSD;
  near(baseWholesaleCost!, 10284.70, 0.01, `Costo mayorista base (sin ítems extra) es exactamente $10,284.70 ($${baseWholesaleCost})`);
  near(wholesaleCost, 10784.70, 0.01, `Costo mayorista total (con ítem limitador de $500) es exactamente $10,784.70 ($${wholesaleCost})`);
  // 2. Subtotal comercial de venta antes de impuestos (lo que el cliente debe ver)
  const commercialSubtotal = resGiovanni.commercialPreTaxSubtotalUSD!;
  near(commercialSubtotal, 16487.36, 0.01, `Subtotal comercial antes de ITBIS es $16,487.36 ($${commercialSubtotal}), NO el costo mayorista ($10,284.70)`);
  // 3. Total General de Lista con ITBIS; 4. ITBIS a descontar por Ley 57-07 (matriz con margen 1.40x); 5. Total a pagar con Ley 57-07
  const totalGeneralConITBIS = resGiovanni.grossInvestmentUSD + resGiovanni.itbisSavedUSD;
  near(totalGeneralConITBIS, 18166.14, 0.01, `Total General con ITBIS es $18,166.14 ($${totalGeneralConITBIS})`);
  near(resGiovanni.itbisSavedUSD, 1588.78, 0.01, `ITBIS a descontar por Ley 57-07 es $1,588.78 ($${resGiovanni.itbisSavedUSD})`);
  near(resGiovanni.grossInvestmentUSD, 16577.36, 0.01, `Total a pagar final con Ley 57-07 es $16,577.36 ($${resGiovanni.grossInvestmentUSD})`);
  near(resGiovanni.costMatrix.porcentajeVentaUSD, 16577.36, 0.01, `Cost Matrix porcentajeVentaUSD coincide exactamente con grossInvestmentUSD ($${resGiovanni.costMatrix.porcentajeVentaUSD})`);
  // 6. La brecha Total General - Subtotal es estrictamente el ITBIS total ($1,678.78), NUNCA 7.4K
  const itbisGap = Math.round((totalGeneralConITBIS - commercialSubtotal) * 100) / 100;
  near(itbisGap, 1678.78, 0.01, `Brecha entre Total General y Subtotal es exactamente el ITBIS ($1,678.78 vs $${itbisGap}), NUNCA 7.4K`);
  // TEST 11: Dynamic Sale Price Per Watt & Per KWp Reactivity (María Teresa Benchmark, 6.765 kWp); el pricePerWattUSD heredado no congela los precios.
  const specsMariaTeresa: LegacyProjectSpecs = {
    ...defaultSpecs, panelPowerW: 615, panelCount: 11, pricingMode: 'cost_matrix', pricePerWattUSD: 1.13, panelUnitPriceUSD: 104, inverterUnitPriceUSD: 1700, inverterCount: 1,
    hasBattery: true, batteryCount: 1, batteryCapacityKWh: 14.3, batteryUnitPriceUSD: 1880, installationUnitPriceUSD: 160, saleMarginMultiplier: 1.40,
  };
  const resMT40 = calc(specsMariaTeresa);
  assert(resMT40.systemCapacityKWp === 6.77, `Capacidad DC correcta (6.77 kWp vs ${resMT40.systemCapacityKWp})`);
  near(resMT40.grossInvestmentUSD, 8875.48, 0.1, `Inversión bruta al 40% es $8,875.48 ($${resMT40.grossInvestmentUSD})`);
  near(resMT40.salePricePerWattUSD, 1.31, 0.02, `Precio de venta $/W al 40% es ~$1.31 ($${resMT40.salePricePerWattUSD})`);
  near(resMT40.salePricePerKWpUSD, 1311.97, 1.0, `Precio de venta $/kWp al 40% es ~$1,311.97 ($${resMT40.salePricePerKWpUSD})`);
  // 2. Updating margin to 32.5% (1.325x) - verify dynamic recalculation without manual sync
  const resMT325 = calc({ ...specsMariaTeresa, saleMarginMultiplier: 1.325 });
  near(resMT325.grossInvestmentUSD, 8400.01, 0.1, `Inversión bruta al 32.5% se actualiza a $8,400.01 ($${resMT325.grossInvestmentUSD})`);
  near(resMT325.salePricePerWattUSD, 1.24, 0.02, `Precio de venta $/W al 32.5% se actualiza a ~$1.24 ($${resMT325.salePricePerWattUSD}), NUNCA congelado en 1.13`);
  near(resMT325.salePricePerKWpUSD, 1241.69, 1.0, `Precio de venta $/kWp al 32.5% se actualiza a ~$1,241.69 ($${resMT325.salePricePerKWpUSD})`);
  // 3. Direct Watt mode verification
  const resDirect = calc({ ...specsMariaTeresa, pricingMode: 'direct_watt', pricePerWattUSD: 1.18 });
  assert(resDirect.salePricePerWattUSD === 1.18, `Modo Directo $/W respeta valor manual exacto ($${resDirect.salePricePerWattUSD})`);
  assert(resDirect.salePricePerKWpUSD === 1180, `Modo Directo $/kWp respeta 1,180.00 ($${resDirect.salePricePerKWpUSD})`);
  // TEST 12: Custom Items in Cost Matrix (Jenny Rodríguez Cáceres - Comisión Gilda Audit Case): ITBIS 18% = $216.00 cobrado al cliente.
  const jennySpecs: LegacyProjectSpecs = {
    ...defaultSpecs, panelCount: 13, panelPowerW: 630, panelUnitPriceUSD: 107.0, inverterCount: 1, inverterPowerKW: 8.0, inverterUnitPriceUSD: 1860.0, hasBattery: true, batteryCount: 2,
    batteryCapacityKWh: 5.12, batteryUnitPriceUSD: 860.0, installationUnitPriceUSD: 180.0, pricingMode: 'cost_matrix', saleMarginMultiplier: 1.40, dopExchangeRate: 60.0,
  };
  const jennyFinancials: FinancialParams = { ...defaultFinancials, applyITBISExemption: true, applyLey5707: true, customItems: [{ id: 'custom-comision-gilda', description: 'Comision Gilda', quantity: 1, unit: 'UD', unitPriceUSD: 1200.0, exonerateITBIS: false }] };
  const resJenny = calc(jennySpecs, jennyFinancials);
  // 1. El ítem adicional está en la tabla de la matriz de costos, y la potencia en kW de paneles
  const panelRow = resJenny.costMatrix.items[0];
  assert(panelRow?.kilos === 8.19, `Potencia de paneles en matriz es 8.19 kW (${panelRow?.kilos} kW)`);
  const customRow = resJenny.costMatrix.items.find((item) => item.name === 'Comision Gilda');
  assert(!!customRow, 'La fila "Comision Gilda" está presente en costMatrix.items');
  assert(customRow?.quantity === 1, 'Cantidad del ítem en matriz es 1');
  assert(customRow?.unitPriceUSD === 1200.0, 'Precio unitario USD del ítem en matriz es $1,200.00');
  assert(customRow?.totalPriceUSD === 1200.0, 'Precio total USD del ítem en matriz es $1,200.00');
  assert(customRow?.itbisUSD === 216.0, 'ITBIS USD no exonerado del ítem en matriz es $216.00');
  // 2. Totales de la matriz de costos coinciden al 100% con Excel (Imagen 2)
  const m = resJenny.costMatrix;
  near(m.precioNetoUSD, 7645.20, 0.01, `Precio Neto de la matriz incluye ítem extra: $7,645.20 ($${m.precioNetoUSD})`);
  near(m.itbisUSD, 790.96, 0.01, `ITBIS Total de la matriz incluye ITBIS del ítem: $790.96 ($${m.itbisUSD})`);
  near(m.totalNetoUSD, 8436.16, 0.01, `Total Neto (Costo Total) de la matriz es $8,436.16 ($${m.totalNetoUSD})`);
  near(m.porcentajeVentaUSD, 11810.62, 0.01, `Porcentaje venta (1.40x) de la matriz coincide exactamente con Excel: $11,810.62 ($${m.porcentajeVentaUSD})`);
  near(m.gananciaUSD, 3374.46, 0.01, `Ganancia Proyectada del proyecto coincide exactamente con Excel: $3,374.46 ($${m.gananciaUSD})`);
  near(m.precioKilosVentasUSD, 1442.08, 0.01, `Precio kilos ventas USD coincide con Excel: $1,442.08/kW ($${m.precioKilosVentasUSD})`);
  near(m.porcentajeVentaDOP, 708637.10, 0.1, `Porcentaje venta DOP coincide con Excel: RD$ 708,637.10 ($${m.porcentajeVentaDOP})`);
  near(m.gananciaDOP, 202467.74, 0.1, `Ganancia Proyectada DOP coincide con Excel: RD$ 202,467.74 ($${m.gananciaDOP})`);
  // 3. Cotización comercial con margen aplicado (Modo Con Margen)
  near(resJenny.grossInvestmentUSD, 11810.62, 0.01, `Total General Cotización coincide 100% con Hoja de Costos: $11,810.62 ($${resJenny.grossInvestmentUSD})`);
  // Margen activado por defecto: el ITBIS no exonerado del ítem se cobra sobre su precio con margen ($1,680 × 18% = $302.40).
  near(resJenny.commercialPreTaxSubtotalUSD!, 11508.22, 0.01, `Sub-total sin ITBIS en Cotización (con margen) es $11,508.22 ($${resJenny.commercialPreTaxSubtotalUSD})`);
  near(resJenny.customItemsNonExoneratedITBISUSD, 302.4, 0.01, `ITBIS no exonerado del ítem con margen es $302.40 ($${resJenny.customItemsNonExoneratedITBISUSD})`);
  // 4. Modo Pass-Through directo (sin margen)
  const resJennyPass = calc(jennySpecs, { ...jennyFinancials, customItems: [{ ...jennyFinancials.customItems![0], applyMargin: false }] });
  near(resJennyPass.commercialPreTaxSubtotalUSD!, 11028.22, 0.01, `Sub-total sin ITBIS en Cotización (pass-through) es $11,028.22 ($${resJennyPass.commercialPreTaxSubtotalUSD})`);
  near(resJennyPass.grossInvestmentUSD, 11244.22, 0.01, `Total General Cotización (pass-through) es $11,244.22 ($${resJennyPass.grossInvestmentUSD})`);
  near(resJennyPass.costMatrix.porcentajeVentaUSD, 11244.22, 0.01, `Hoja de Costos (pass-through) coincide 100% con Cotización: $11,244.22 ($${resJennyPass.costMatrix.porcentajeVentaUSD})`);
  // TEST 13: Initial Cash Outflow & Cash Flow Year 0 Integrity (Mildred Moquete Audit Case)
  assert(resJennyPass.contractPriceUSD === resJennyPass.grossInvestmentUSD, `contractPriceUSD coincide con grossInvestmentUSD ($${resJennyPass.contractPriceUSD} vs $${resJennyPass.grossInvestmentUSD}) cuando aplica Ley 57-07`);
  assert(resJennyPass.initialOutflowUSD === resJennyPass.contractPriceUSD, `initialOutflowUSD coincide con contractPriceUSD ($${resJennyPass.initialOutflowUSD} vs $${resJennyPass.contractPriceUSD})`);
  // El acumulado del Año 1 es exactamente -initialOutflowUSD + netCashFlowUSD
  const y1 = resJennyPass.cashFlow25Years[0];
  const expectedY1Cum = Math.round((-resJennyPass.initialOutflowUSD + y1.netCashFlowUSD) * 100) / 100;
  near(y1.cumulativeCashFlowUSD, expectedY1Cum, 0.01, `Año 1 acumulado (${y1.cumulativeCashFlowUSD}) es exactamente -initialOutflowUSD + netCashFlowUSD (${expectedY1Cum}), SIN doble descuento de ITBIS`);
  // TEST 14: Universal Project Duplication and Dynamic Equipment Recalculation. Project A: 23.56 kWp with 3 batteries.
  const projectASpecs: LegacyProjectSpecs = {
    ...defaultSpecs, panelCount: 38, panelPowerW: 620, panelUnitPriceUSD: 103.32, inverterPowerKW: 8, inverterCount: 2, inverterUnitPriceUSD: 2300, hasBattery: true, batteryCount: 3,
    batteryCapacityKWh: 16.08, batteryUnitPriceUSD: 1990, installationUnitPriceUSD: 170, pricingMode: 'cost_matrix', saleMarginMultiplier: 1.25,
  };
  const projectAFinancials: FinancialParams = { ...defaultFinancials, applyITBISExemption: true, applyLey5707: true };
  const resProjectA = calc(projectASpecs, projectAFinancials);
  // Project A dynamic ITBIS is calculated from equipment (not hardcoded)
  assert(resProjectA.itbisSavedUSD > 2000, `Project A ITBIS exonerado es dinámico ($${resProjectA.itbisSavedUSD} > 2000)`);
  assert(resProjectA.grossInvestmentUSD === resProjectA.costMatrix.porcentajeVentaUSD, 'Project A Cotización y Hoja de Costos coinciden');
  // Clone and modify equipment (no batteries, one 10 kW inverter, 9.44 kWp); cloned financials MUST NOT carry any ghost overrides.
  const clonedFinancials: FinancialParams = { ...projectAFinancials };
  for (const ghost of ['customITBISSavedUSD', 'customLey5707CreditUSD', 'customCostUSD']) delete (clonedFinancials as any)[ghost];
  const resCloned = calc({ ...projectASpecs, panelCount: 16, panelPowerW: 590, inverterCount: 1, inverterPowerKW: 10, inverterUnitPriceUSD: 1800, hasBattery: false, batteryCount: 0 }, clonedFinancials);
  assert(resCloned.systemCapacityKWp === 9.44, `Capacidad clonada es 9.44 kWp (${resCloned.systemCapacityKWp})`);
  assert(resCloned.batteryInvestmentUSD === 0, 'Inversión en baterías es 0 tras removerlas');
  assert(resCloned.itbisSavedUSD < resProjectA.itbisSavedUSD, `ITBIS exonerado se redujo proporcionalmente ($${resCloned.itbisSavedUSD} < $${resProjectA.itbisSavedUSD})`);
  assert(resCloned.itbisSavedUSD > 0, `ITBIS exonerado para 9.44 kWp es positivo ($${resCloned.itbisSavedUSD})`);
  // TEST 15: Commercial Discounts (Fixed vs Percentage, Profit Recalculation, Cash Flow Year 0 & DGII Ley 57-07); 9.92 kWp at 40% margin.
  const specsDiscountTest: LegacyProjectSpecs = {
    ...defaultSpecs, panelCount: 16, panelPowerW: 620, pricingMode: 'cost_matrix', panelUnitPriceUSD: 105, inverterUnitPriceUSD: 1650, inverterCount: 1, hasBattery: true, batteryCount: 1,
    batteryCapacityKWh: 16.08, batteryUnitPriceUSD: 2000, installationUnitPriceUSD: 160, saleMarginMultiplier: 1.40,
  };
  const discounted = (id: string, description: string, type: 'fixed' | 'percentage', value: number, target: 'general' | 'equipment') => calc(specsDiscountTest, { ...defaultFinancials, customDiscounts: [{ id, description, type, value, target }] });
  // 1. Base project without discounts
  const resBaseNoDiscount = calc(specsDiscountTest);
  const baseListPrice = resBaseNoDiscount.grossInvestmentUSD;
  const baseNetCost = resBaseNoDiscount.costMatrix.totalNetoUSD;
  const baseProfit = resBaseNoDiscount.costMatrix.gananciaUSD;
  const baseEquipPortion = resBaseNoDiscount.equipmentPortionUSD;
  const baseLeyCredit = resBaseNoDiscount.ley5707CreditUSD;
  assert(resBaseNoDiscount.totalDiscountUSD === 0, 'Sin descuentos, totalDiscountUSD es 0');
  assert(Math.abs(baseProfit - (baseListPrice - baseNetCost)) < 0.05, 'Ganancia base es listPrice - netCost');
  // 2. Commercial fixed discount of $2,500 USD targeted as "general" (Cortesía / Pronto pago)
  const resGenDiscount = discounted('disc-gen-1', 'Cortesía comercial por pronto pago', 'fixed', 2500, 'general');
  assert(resGenDiscount.totalDiscountUSD === 2500, 'Total descuento registrado es exactamente $2,500.00 USD');
  assert(resGenDiscount.equipmentDiscountUSD === 0, 'Descuento imputado a equipos es 0 en descuento general');
  near(resGenDiscount.grossInvestmentUSD, baseListPrice - 2500, 0.05, `Inversión final descontada es exactamente $${baseListPrice - 2500} ($${resGenDiscount.grossInvestmentUSD})`);
  // Wholesale cost remains identical; real profit drops by exactly $2,500; markup and margin are recalculated.
  near(resGenDiscount.costMatrix.totalNetoUSD, baseNetCost, 0.01, `Costo mayorista neto NO cambia con descuento ($${resGenDiscount.costMatrix.totalNetoUSD} == $${baseNetCost})`);
  near(resGenDiscount.costMatrix.gananciaUSD, baseProfit - 2500, 0.05, `Ganancia real disminuye en exactamente $2,500 ($${resGenDiscount.costMatrix.gananciaUSD} vs $${baseProfit - 2500})`);
  const expectedRealMarkup = ((baseProfit - 2500) / baseNetCost) * 100;
  near(resGenDiscount.costMatrix.markupOnCostPct || 0, expectedRealMarkup, 0.2, `Markup real se recalcula correctamente (${resGenDiscount.costMatrix.markupOnCostPct}% vs ${expectedRealMarkup.toFixed(2)}%)`);
  // DGII equipment base remains 100% intact under general discount
  near(resGenDiscount.equipmentPortionUSD, baseEquipPortion, 0.01, `Base de equipos Ley 57-07 se mantiene intacta ante descuento general ($${resGenDiscount.equipmentPortionUSD} == $${baseEquipPortion})`);
  near(resGenDiscount.ley5707CreditUSD, baseLeyCredit, 0.01, `Crédito fiscal Ley 57-07 se mantiene intacto ante descuento general ($${resGenDiscount.ley5707CreditUSD} == $${baseLeyCredit})`);
  // Cash flow Year 0 initial outflow reflects discounted price
  assert(resGenDiscount.initialOutflowUSD === resGenDiscount.contractPriceUSD && resGenDiscount.contractPriceUSD === resGenDiscount.grossInvestmentUSD, 'Flujo de caja Año 0 initialOutflowUSD coincide con monto pagable real con descuento');
  // 3. Commercial discount of $2,000 USD targeted at "equipment" (Descuento en Equipos)
  const resEquipDiscount = discounted('disc-eq-1', 'Descuento especial en equipos solares', 'fixed', 2000, 'equipment');
  assert(resEquipDiscount.equipmentDiscountUSD === 2000, 'equipmentDiscountUSD es $2,000.00 USD');
  near(resEquipDiscount.equipmentPortionUSD, baseEquipPortion - 2000, 0.05, `Base elegible de equipos Ley 57-07 se reduce en exactamente $2,000 ($${resEquipDiscount.equipmentPortionUSD} vs $${baseEquipPortion - 2000})`);
  const expectedReducedLeyCredit = Math.round((baseEquipPortion - 2000) * 0.40 * 100) / 100;
  near(resEquipDiscount.ley5707CreditUSD, expectedReducedLeyCredit, 0.05, `Crédito Ley 57-07 se reduce acorde a la nueva base elegible ($${resEquipDiscount.ley5707CreditUSD} vs $${expectedReducedLeyCredit})`);
  // 4. Percentage discount (10%)
  const resPctDiscount = discounted('disc-pct-1', 'Descuento de cierre 10%', 'percentage', 10, 'general');
  const expectedPctDiscountUSD = Math.round(baseListPrice * 0.10 * 100) / 100;
  near(resPctDiscount.totalDiscountUSD!, expectedPctDiscountUSD, 0.05, `Descuento del 10% calcula exactamente $${expectedPctDiscountUSD} ($${resPctDiscount.totalDiscountUSD})`);
  near(resPctDiscount.grossInvestmentUSD, baseListPrice - expectedPctDiscountUSD, 0.05, `Inversión final con 10% descuento es $${baseListPrice - expectedPctDiscountUSD} ($${resPctDiscount.grossInvestmentUSD})`);
  assert(resPctDiscount.grossInvestmentUSD === resPctDiscount.costMatrix.porcentajeVentaUSD, 'Inversión bruta coincide 100% con costMatrix.porcentajeVentaUSD');
  // TEST 16: Caso de referencia (BENCHMARK_PROJECT, Centro Médico Hispánico)
  const benchmark = calculateFinancialSummary(BENCHMARK_PROJECT.client.province, BENCHMARK_PROJECT.specs, BENCHMARK_PROJECT.rates, BENCHMARK_PROJECT.financials, BENCHMARK_PROJECT.monthlyConsumption);
  assert(Math.abs(benchmark.systemCapacityKWp - 23.56) <= 0.1, `Referencia: capacidad DC 23.56 kWp (${benchmark.systemCapacityKWp})`);
  assert(Math.abs(benchmark.grossInvestmentUSD - 25371.12) <= 1, `Referencia: inversión bruta $25,371.12 ($${benchmark.grossInvestmentUSD})`);
  assert(Math.abs(benchmark.ley5707CreditUSD - 7785.38) <= 1, `Referencia: crédito Ley 57-07 $7,785.38 ($${benchmark.ley5707CreditUSD})`);
  assert(Math.abs(benchmark.itbisSavedUSD - 1770.46) <= 1, `Referencia: ITBIS exonerado $1,770.46 ($${benchmark.itbisSavedUSD})`);
  assert(Math.abs(benchmark.paybackYears - 2.3) <= 0.8, `Referencia: payback ~2.3 años (${benchmark.paybackYears})`);
  // TEST 17: El margen de ítems extra está activado por defecto; solo applyMargin === false lo quita (ambos modos de precio).
  for (const pricingMode of ['cost_matrix', 'direct_watt'] as const) {
    const specs: LegacyProjectSpecs = { ...defaultSpecs, pricingMode, isDetailed: pricingMode === 'cost_matrix', panelUnitPriceUSD: 100, inverterUnitPriceUSD: 1500, installationUnitPriceUSD: 150, saleMarginMultiplier: 1.4 };
    const withItem = (applyMargin?: boolean) => calc(specs, { ...defaultFinancials, customItems: [{ id: 'm', description: 'Canaletas', quantity: 2, unit: 'UD', unitPriceUSD: 250, exonerateITBIS: true, applyMargin }] });
    const [unset, enabled, disabled] = [withItem(undefined), withItem(true), withItem(false)];
    assert.equal(unset.grossInvestmentUSD, enabled.grossInvestmentUSD, `${pricingMode}: applyMargin sin definir aplica el margen`);
    assert.equal(unset.costMatrix.porcentajeVentaUSD, enabled.costMatrix.porcentajeVentaUSD, `${pricingMode}: matriz igual con margen por defecto`);
    assert.ok(disabled.grossInvestmentUSD < enabled.grossInvestmentUSD, `${pricingMode}: applyMargin=false quita el margen`);
  }
  // TEST 18: Regla única de exoneración de ITBIS por ítem: exonerateITBIS manda; sin él, se usa el campo heredado applyITBIS (por defecto exonerado).
  assert.equal(isItemItbisExonerated({ exonerateITBIS: true, applyITBIS: false }), true);
  assert.equal(isItemItbisExonerated({ exonerateITBIS: false, applyITBIS: true }), false);
  assert.equal(isItemItbisExonerated({ applyITBIS: false }), false);
  assert.equal(isItemItbisExonerated({}), true);
  assert.equal(appliesItemMargin({}), true);
  assert.equal(appliesItemMargin({ applyMargin: false }), false);
  assert.equal(ITBIS_RATE, 0.18);
  assert.equal(LEY5707_CREDIT_RATE, 0.4);
  // TEST 19: Desglose de ITBIS de ítems extra compartido por motor y visor web.
  const breakdown = customItemsTaxBreakdown([
    { quantity: 2, unitPriceUSD: 100, exonerateITBIS: true },                    // 200 × 1.4 = 280 → ITBIS exonerado 50.40
    { quantity: 1, unitPriceUSD: 100, exonerateITBIS: false, applyMargin: false }, // 100 → ITBIS cobrado 18
    { quantity: 1, unitPriceUSD: 50, applyITBIS: false },                         // 50 × 1.4 = 70 → ITBIS cobrado 12.60
  ], 1.4);
  assert.deepEqual(breakdown, { saleTotalUSD: 450, exoneratedITBISUSD: 50.4, nonExoneratedITBISUSD: 30.6 });
  // TEST 20: Paneles e inversores (equipos renovables) nunca generan ITBIS, aunque se desactive la exoneración del proyecto.
  for (const applyITBISExemption of [true, false]) {
    const r = calc(legacySpecs({ ...defaultSpecs, pricingMode: 'cost_matrix', isDetailed: true, hasBattery: true, batteryCount: 1, batteryCapacityKWh: 16, batteryUnitPriceUSD: 1990, panelUnitPriceUSD: 100, inverterUnitPriceUSD: 1500, installationUnitPriceUSD: 150, saleMarginMultiplier: 1.3 }) as LegacyProjectSpecs, { ...defaultFinancials, applyITBISExemption });
    const [panelRow, inverterRow] = r.costMatrix.items;
    assert.equal(panelRow.itbisUSD, 0, `Paneles sin ITBIS (exoneración del proyecto ${applyITBISExemption})`);
    assert.equal(inverterRow.itbisUSD, 0, `Inversores sin ITBIS (exoneración del proyecto ${applyITBISExemption})`);
    assert.ok(r.costMatrix.items.slice(2).some((row) => row.itbisUSD > 0), 'Baterías y mano de obra sí calculan ITBIS');
  }
});

await section('EnergyBalanceTransparency', async () => {
  // These audited fixtures exercise the physical model explicitly; legacy is covered separately.
  const SD = 'Santo Domingo / Distrito Nacional';
  const monthly = (...args: Parameters<typeof calculateMonthlySolarProductionBase>) => { args[8] = 'self_consumption'; return calculateMonthlySolarProductionBase(...args); };
  const sum = (rows: ReturnType<typeof monthly>, key: 'productionKWh' | 'solarSelfConsumedKWh' | 'gridExportedKWh' | 'netExportCreditKWh' | 'retainedExportKWh' | 'effectiveSavedKWh' | 'savingsUSD' | 'batteryContributionKWh') =>
    rows.reduce((s, m) => s + (key === 'batteryContributionKWh' ? m[key] || 0 : m[key] as number), 0);
  // TEST 1: User's Exact Case (41.58 kWp, 60,130.3 kWh, $0.151/kWh, 25% SIE-007, 25% technical losses)
  const userSpecs: LegacyProjectSpecs = {
    isDetailed: false, panelPowerW: 630, panelCount: 66, panelEfficiency: 21.8, tempCoeff: -0.35, annualDegradation: 0.5, inverterPowerKW: 10, inverterCount: 2, hasBattery: false,
    batteryCapacityKWh: 0, batteryDOD: 90, systemLosses: 25.0, pricingMode: 'direct_watt', pricePerWattUSD: 1.13,
  };
  const userRates: UtilityRates = { distributor: 'EDEESTE', tariffCode: 'BTD', energyCostPerKWh: 0.151, gridExportFeePct: 25.0, targetCoveragePct: 100, currency: 'USD', usdExchangeRate: 60.0, annualEnergyInflationPct: 3.5 };
  const userFinancials: FinancialParams = { applyLey5707: true, applyITBISExemption: true, pricePerWattUSD: 1.13, discountRatePct: 10.0, projectLifespanYears: 25, co2FactorKgPerKWh: 0.481 };
  // Monthly consumption replicates production (approx 5,011 kWh/mo = 60,130 kWh/yr)
  const monthlyProdCons = [4746.7, 4610.4, 5462.1, 5342.0, 5375.0, 5313.9, 5404.0, 4969.0, 4780.7, 4978.7, 4565.5, 4582.3];
  const userMonthlyResults = monthly(SD, userSpecs, monthlyProdCons, userRates.energyCostPerKWh, userRates.gridExportFeePct);
  const totalSelf = sum(userMonthlyResults, 'solarSelfConsumedKWh');
  const totalExport = sum(userMonthlyResults, 'gridExportedKWh');
  const totalSavingsUSD = sum(userMonthlyResults, 'savingsUSD');
  for (const [key, expected, message] of [
    ['productionKWh', 60130.3, 'Producción total anual coincide con 60,130.3 kWh'], ['solarSelfConsumedKWh', 45097.7, 'Autoconsumo diurno al 75% coincide con 45,097.7 kWh'],
    ['gridExportedKWh', 15032.6, 'Excedente exportado a red coincide con 15,032.6 kWh'],
    ['netExportCreditKWh', 11274.5, 'Inyección neta reconocida (75% de exportación) coincide con 11,274.5 kWh'],
    ['effectiveSavedKWh', 56372.2, 'Total ahorro facturable reconocido coincide con 56,372.2 kWh'],
    ['savingsUSD', 8512.2, 'Ahorro monetario coincide exactamente con $8,512.20 USD'],
  ] as const) assert.ok(Math.abs(sum(userMonthlyResults, key) - expected) < 1.0, message);
  // Every month has exact mathematical identity: effectiveSavedKWh * 0.151 == savingsUSD
  assert.ok(userMonthlyResults.every((m) => Math.abs(m.savingsUSD - Math.round(m.effectiveSavedKWh * userRates.energyCostPerKWh * 100) / 100) < 0.02), 'Todos los 12 meses cumplen estrictamente: effectiveSavedKWh * tarifa == savingsUSD');
  // TEST 2: Zero-Export Mode (Antivertido)
  const zeroExportMonthly = monthly(SD, userSpecs, monthlyProdCons, userRates.energyCostPerKWh, userRates.gridExportFeePct, undefined, undefined, true);
  assert.ok(sum(zeroExportMonthly, 'gridExportedKWh') === 0, 'En Inyección Cero, la exportación a red es estrictamente 0 kWh');
  assert.ok(sum(zeroExportMonthly, 'netExportCreditKWh') === 0, 'En Inyección Cero, el crédito por exportación es 0 kWh');
  assert.ok(sum(zeroExportMonthly, 'retainedExportKWh') === 0, 'En Inyección Cero, no se cobra peaje ni retención de red');
  // TEST 3: Dynamic Battery Storage (BESS) Impact: 32.16 kWh storage bank
  const batteryMonthly = monthly(SD, { ...userSpecs, hasBattery: true, batteryCapacityKWh: 16.08, batteryCount: 2, batteryDOD: 90, batteryEfficiencyPct: 95 } as LegacyProjectSpecs, monthlyProdCons, userRates.energyCostPerKWh, userRates.gridExportFeePct);
  assert.ok(sum(batteryMonthly, 'solarSelfConsumedKWh') > totalSelf, 'El autoconsumo con baterías es significativamente mayor que sin baterías');
  assert.ok(sum(batteryMonthly, 'batteryContributionKWh') > 0, 'El aporte de la batería al consumo nocturno es positivo (> 0 kWh)');
  assert.ok(sum(batteryMonthly, 'gridExportedKWh') < totalExport, 'La inyección a red se reduce porque la batería absorbe el excedente diurno');
  assert.ok(sum(batteryMonthly, 'savingsUSD') > totalSavingsUSD, 'El ahorro monetario aumenta con batería al evitar el 25% de retención de red');
  // TEST 4: Configurable Daytime Self-Consumption Presets (residential 50%, commercial 75%, industrial 90%)
  const [resSelf, comSelf, indSelf] = [50, 75, 90].map((ratio) => sum(monthly(SD, { ...userSpecs, daytimeSelfConsumptionRatio: ratio }, monthlyProdCons, 0.151, 25), 'solarSelfConsumedKWh'));
  assert.ok(resSelf < comSelf && comSelf < indSelf, 'Los perfiles (50% < 75% < 90%) aumentan progresivamente el autoconsumo');
  // TEST 5: Financial Summary Integrity with New Metrics
  const summary = calculateFinancialSummaryBase(SD, userSpecs, userRates, userFinancials, monthlyProdCons, undefined, 'self_consumption');
  assert.ok(summary.monthlyBreakdown.length === 12, 'monthlyBreakdown contiene exactamente 12 meses');
  for (const key of ['netExportCreditKWh', 'retainedExportKWh', 'effectiveSavedKWh'] as const) assert.ok(summary.monthlyBreakdown[0][key] !== undefined, `monthlyBreakdown expone ${key}`);
  assert.ok(Math.abs(summary.year1SavingsUSD - totalSavingsUSD) < 1.0, 'year1SavingsUSD del resumen coincide con la suma mensual');
  // TEST 6: User's Audited Case (853 kWh/mo = 10,236 kWh/yr, 8.19 kWp, 1x 5.12 kWh BESS, Residential 35%)
  const auditedSpecs: LegacyProjectSpecs = {
    isDetailed: false, panelPowerW: 630, panelCount: 13, panelEfficiency: 21.8, tempCoeff: -0.35, annualDegradation: 0.5, inverterPowerKW: 8, inverterCount: 1, hasBattery: true,
    batteryCapacityKWh: 5.12, batteryCount: 1, batteryDOD: 90, batteryEfficiencyPct: 90, systemLosses: 25.0, pricingMode: 'direct_watt', pricePerWattUSD: 1.15,
  };
  const audited = monthly(SD, auditedSpecs, Array(12).fill(853), 0.22, 25.0, undefined, 'BTS2');
  const audSelf = sum(audited, 'solarSelfConsumedKWh');
  const audConsTotal = 853 * 12;
  const [avgSelfMonthly, avgBattMonthly, avgExportMonthly] = [audSelf, sum(audited, 'batteryContributionKWh'), sum(audited, 'gridExportedKWh')].map((total) => total / 12);
  const selfRatioPct = (audSelf / audConsTotal) * 100;
  assert.ok(avgSelfMonthly >= 415 && avgSelfMonthly <= 435, 'Autoconsumo promedio mensual está entre 415 y 435 kWh/mes (~423 kWh)');
  assert.ok(selfRatioPct >= 48 && selfRatioPct <= 52, 'Ratio de autoconsumo respecto al consumo está entre 48% y 52% (~49.6%)');
  assert.ok(avgBattMonthly >= 120 && avgBattMonthly <= 130, 'Aporte mensual de la batería BESS está entre 120 y 130 kWh/mes (~126 kWh)');
  assert.ok(avgExportMonthly >= 520 && avgExportMonthly <= 580, 'Inyección a red mensual está entre 520 y 580 kWh/mes (~564 kWh)');
  assert.ok(audSelf < audConsTotal, 'El autoconsumo físico NO satura al 100% (evita el error plano de 853 kWh)');
});

await section('BatteryBankDefaults', async () => {
  const base = structuredClone(BENCHMARK_PROJECT);
  const group = (id: string, capacityKWh: number, count: number, extra: object = {}) => ({ id, brandModel: id, capacityKWh, count, ...extra });
  const bank = (second: object, firstExtra: object = { dodPct: 90, efficiencyPct: 95 }, scalar: object = {}): LegacyProjectSpecs => ({
    ...base.specs, hasBattery: true, dodPct: 90, efficiencyPct: undefined, ...scalar, batteries: [group('A', 16, 2, firstExtra), group('B', 15, 1, second)],
  } as unknown as LegacyProjectSpecs);
  const bankOf = (specs: object) => batteryBank(readEquipment(specs as never));
  const close = (a: number, b: number, msg: string) => assert(Math.abs(a - b) < 1e-9, `${msg}: ${a} vs ${b}`);
  // ── Helper compartido ──────────────────────────────────────────────────────────────────────
  close(bankOf(bank({ dodPct: 90 })).efficiencyPct, (32 * 95 + 15 * 90) / 47, 'banco mixto: 2×16 kWh al 95 % + 1×15 kWh sin dato');
  assert.equal(Math.round(bankOf(bank({})).efficiencyPct * 10) / 10, 93.4);
  for (const invalid of [undefined, 0, '', NaN, -5, null]) {
    close(bankOf(bank({ efficiencyPct: invalid })).efficiencyPct, (32 * 95 + 15 * 90) / 47, `grupo con eficiencia ${String(invalid)} usa 90`);
  }
  close(bankOf(bank({ efficiencyPct: 80 })).efficiencyPct, (32 * 95 + 15 * 80) / 47, 'cada grupo pesa por capacidad × cantidad');
  close(bankOf(bank({ dodPct: 70 }, { dodPct: 90 })).dodPct, (32 * 90 + 15 * 70) / 47, 'DOD ponderado');
  close(bankOf(bank({}, { dodPct: 80 })).dodPct, (32 * 80 + 15 * 90) / 47, 'DOD sin dato: 90');
  // Un solo modelo: su eficiencia.
  const single = { ...base.specs, hasBattery: true, batteries: [group('A', 10, 1, { efficiencyPct: 93 })], efficiencyPct: 93 } as unknown as LegacyProjectSpecs;
  assert.equal(bankOf(single).efficiencyPct, 93);
  // Sin capacidad (banco vacío, grupo de 0 kWh) el banco informa el DOD y la eficiencia del primer grupo, o los defaults.
  const noCapacity = (groups: object[]) => bankOf({ ...base.specs, hasBattery: true, batteries: groups });
  assert.equal(noCapacity([group('A', 0, 0, { efficiencyPct: 87 })]).efficiencyPct, 87, 'capacidad total 0: la del primer grupo');
  assert.equal(noCapacity([group('A', 0, 0, { dodPct: 70 })]).dodPct, 70, 'capacidad total 0: el DOD del primer grupo');
  assert.equal(noCapacity([group('A', 0, 0)]).efficiencyPct, 90, 'capacidad total 0 sin dato: 90');
  assert.equal(noCapacity([group('A', 0, 0, { dodPct: 0 })]).dodPct, 90, 'capacidad total 0 con dato inválido: 90');
  assert.equal(bankOf({ ...base.specs, hasBattery: false, batteries: [group('A', 10, 1, { efficiencyPct: 80 })] }).efficiencyPct, 90, 'sin batería: defaults');
  assert.equal(bankOf({ ...base.specs, hasBattery: false, batteries: [group('A', 10, 1)] }).hasStorage, false, 'sin batería: no almacena');
  // Los grupos son la fuente: un grupo sin dato (también el primero) usa 90 aunque el escalar guarde un valor viejo.
  close(bankOf(bank({}, {}, { efficiencyPct: 80 })).efficiencyPct, (32 * 90 + 15 * 90) / 47, 'primer grupo sin dato: 90, no el escalar obsoleto');
  close(bankOf(bank({}, {}, { dodPct: 80 })).dodPct, 90, 'DOD del primer grupo sin dato: 90');
  assert.equal(shared.resolveBatteryEfficiencyPct(0.5), 90, 'por debajo del mínimo (1 %) no es válido');
  // ── Motor: financeEngine, solarEngine y equipmentSpecsUtils ────────────────────────────────
  const project = (specs: LegacyProjectSpecs): ProjectSimulation => ({ ...base, specs });
  const usable = (specs: LegacyProjectSpecs) => calculateProjectFinancialSummary(project(specs)).batteryUsableKWh;
  const dispatch = (specs: LegacyProjectSpecs) => JSON.stringify(calculateMonthlySolarProduction('Distrito Nacional', specs, base.monthlyConsumption, 0.2, 25, undefined, 'BTS2', false, 'self_consumption'));
  const referenceBank = bank({ dodPct: 90, efficiencyPct: 90 });
  for (const missing of [undefined, 0, '', NaN]) {
    const candidate = bank({ dodPct: 90, efficiencyPct: missing });
    assert.equal(usable(candidate), usable(referenceBank), `financeEngine: modelo #2 con eficiencia ${String(missing)} se calcula con 90`);
    assert.equal(dispatch(candidate), dispatch(referenceBank), `solarEngine: modelo #2 con eficiencia ${String(missing)} se calcula con 90`);
    // Como principal (banco de un solo modelo con grupo sin dato).
    const primary = { ...base.specs, hasBattery: true, batteryDOD: 90, batteryEfficiencyPct: undefined, batteries: [group('P', 10, 1, { dodPct: 90, efficiencyPct: missing })] } as unknown as LegacyProjectSpecs;
    const primaryRef = { ...primary, batteries: [group('P', 10, 1, { dodPct: 90, efficiencyPct: 90 })] } as unknown as LegacyProjectSpecs;
    assert.equal(usable(primary), usable(primaryRef), `financeEngine: principal con eficiencia ${String(missing)}`);
    assert.equal(dispatch(primary), dispatch(primaryRef), `solarEngine: principal con eficiencia ${String(missing)}`);
    assert.equal(getProjectBatteries(primary).length, 1);
  }
  // El banco mixto pondera de verdad: ya no se usa la eficiencia del primero para todos.
  const mixed = bank({ dodPct: 90, efficiencyPct: 70 });
  const expectedUsable = Math.round(47 * 0.9 * (((32 * 95 + 15 * 70) / 47) / 100) * 10) / 10;
  assert.equal(usable(mixed), expectedUsable, 'energía útil con eficiencia ponderada');
  assert.notEqual(dispatch(mixed), dispatch(bank({ dodPct: 90, efficiencyPct: 95 })), 'solarEngine ve la eficiencia del segundo modelo');
  // DOD ponderado en el motor.
  assert.equal(usable(bank({ dodPct: 60, efficiencyPct: 95 })), Math.round(47 * (((32 * 90 + 15 * 60) / 47) / 100) * 0.95 * 10) / 10);
  // Un solo modelo da lo de siempre.
  assert.equal(usable({ ...base.specs, hasBattery: true, batteries: undefined, batteryCapacityKWh: 10, batteryCount: 1, batteryDOD: 80, batteryEfficiencyPct: 92 } as LegacyProjectSpecs), 7.4);
  // ── Catálogo: batería sin eficiencia ───────────────────────────────────────────────────────
  const item = (extra: object = {}) => ({ id: 'n', type: 'battery', displayName: 'Nueva', brand: 'B', capacityKWh: 15, ...extra }) as SolarEquipmentItem;
  for (const missing of [undefined, 0, '', NaN]) {
    const catalogItem = item({ batteryEfficiencyPct: missing, dodPct: missing });
    const primary = buildCatalogSelectionUpdate({ ...base.specs } as LegacyProjectSpecs, 'battery', catalogItem);
    const primaryGroup = { ...base.specs, ...primary }.batteries![0];
    assert.equal(primaryGroup.efficiencyPct, 90, `principal desde catálogo con eficiencia ${String(missing)}: 90, no 0 ni 95`);
    assert.equal(primaryGroup.dodPct, 90);
    assert.equal('batteryEfficiencyPct' in primary, false, 'la selección no escribe el espejo');
    const specs = bank({ dodPct: 90 });
    const edit = selectCatalogEquipment(specs, 'battery', 1, catalogItem, { efficiencyPct: undefined, dodPct: undefined });
    const next = { ...specs, ...edit } as LegacyProjectSpecs;
    assert.equal(bankOf(next).efficiencyPct, bankOf(bank({ efficiencyPct: 90 })).efficiencyPct, 'modelo #2 sin eficiencia en el banco: 90 en el motor');
  }
  // ── Dock: el campo de la batería principal edita el grupo 1 ────────────────────
  {
    const specs = bank({ dodPct: 90, efficiencyPct: 90 });
    const patch = editEquipmentGroup(specs, 'battery', { type: 'update', index: 0, patch: { efficiencyPct: 80 } });
    assert.equal(patch.batteries![0].efficiencyPct, 80, 'DOD y eficiencia viven solo en el grupo');
    assert.equal('batteryEfficiencyPct' in patch, false, 'sin espejo escalar');
    const next = { ...specs, ...patch } as LegacyProjectSpecs;
    close(bankOf(next).efficiencyPct, (32 * 80 + 15 * 90) / 47, 'el motor ve el cambio del dock con varios modelos');
    assert.equal(getProjectBatteries(next as never)[0].efficiencyPct, 80, 'el dock edita el primer grupo');
  }
  for (const file of ['src/components/common/AIDatasheetScannerModal.tsx', 'src/components/common/EquipmentEditorModal.tsx', 'src/components/common/EquipmentManagerSettingsTab.tsx']) {
    const text = readFileSync(file, 'utf8');
    assert(!/batteryEfficiencyPct[^\n]{0,40}\b95\b/.test(text) && !text.includes('"battery" ? 95'), `${file} no fuerza 95`);
  }
  const draftBaseFor = () => createAIProposalBase(BENCHMARK_PROJECT, { defaultBatteryDOD: 90 } as never, 'Santiago');
  // ── Borrador de IA: los escalares reflejan el primer grupo, no un promedio del banco ───────
  {
    const draftBase = createAIProposalBase(BENCHMARK_PROJECT, { defaultBatteryDOD: 90 } as never, 'Santiago');
    const data = {
      monthlyConsumptionKWh: Array(12).fill(1000), averageMonthlyKWh: 1000, province: 'Santiago', distributor: 'EDENORTE', tariffCode: 'BTS1',
      panels: [{ id: 'p', brandModel: 'P', powerW: 600, count: 10 }], inverters: [{ id: 'i', brandModel: 'I', powerKW: 5, count: 1 }],
      batteries: [group('G1', 10, 1), group('G2', 10, 1, { dodPct: 80, efficiencyPct: 80 })],
    };
    const prepared = prepareProposalDraftProject(draftBase, data as never, DEFAULT_RD_TARIFF_MATRIX as never, { isNew: true });
    close(bankOf(prepared.specs).dodPct, 85, 'DOD del banco = (90 + 80) / 2, sin promediar dos veces');
    close(bankOf(prepared.specs).usableKWh, 10 * 0.9 * 0.9 + 10 * 0.8 * 0.8, 'energía útil del banco = Σ(C·DOD·η) = 14.5 kWh');
    assert.equal(prepared.specs.batteries![0].dodPct, 90, 'el DOD del primer grupo es el default');
  }
  // ── Catálogo → proyecto con grupos: el precio de proveedor sincroniza la eficiencia del grupo principal ──
  {
    const { useSimulationStore } = await import('../store/useSimulationStore');
    const store = () => useSimulationStore.getState();
    store().createNewProject({ name: 'Banco', province: 'Santiago', distributor: 'EDENORTE', tariffCode: 'BTS2' });
    store().updateSpecs({ hasBattery: true, batteries: [group('A', 10, 1, { dodPct: 90, efficiencyPct: 95 }), group('B', 10, 1, { dodPct: 90, efficiencyPct: 90 })] } as Partial<LegacyProjectSpecs>);
    const offer = { id: 'sp', supplierName: 'Dist', priceUSD: 1500, updatedAt: '2026-10-21' };
    const entry = { id: 'cat-x', displayName: 'Nueva 10', type: 'battery', brand: 'QA', modelSeries: 'QA', createdAt: 'x', updatedAt: 'x', capacityKWh: 10, dodPct: 90, batteryEfficiencyPct: 85, supplierPrices: [offer] } as unknown as SolarEquipmentItem;
    store().applySupplierPriceToProject('battery', offer, entry);
    const specs = store().getActiveProject().specs;
    assert.equal(specs.batteries![0].efficiencyPct, 85, 'el grupo principal toma la eficiencia del catálogo');
    assert.equal('batteryEfficiencyPct' in specs, false, 'el precio de proveedor no escribe el espejo');
    close(bankOf(specs).efficiencyPct, 87.5, 'el motor ve el cambio');
  }
  // ── Edición escalar (asistente, importaciones) con varios modelos: va al grupo principal ────
  {
    const specs = bank({ dodPct: 90, efficiencyPct: 90 }, { dodPct: 90, efficiencyPct: 95 });
    const next = normalizeEquipmentEdit(specs, legacyPatch({ batteryEfficiencyPct: 80, batteryDOD: 70 }));
    assert.equal(next.batteries![0].efficiencyPct, 80, 'la eficiencia escalar llega al primer grupo');
    assert.equal(next.batteries![0].dodPct, 70);
    assert.equal(next.batteries![1].efficiencyPct, 90, 'los demás grupos no cambian');
    assert.equal('batteryEfficiencyPct' in next, false, 'DOD y eficiencia solo por grupo');
    close(bankOf(next).efficiencyPct, (32 * 0.7 * 80 + 15 * 0.9 * 90) / (32 * 0.7 + 15 * 0.9), 'el motor usa el valor editado');
  }
  // ── «+» con un modelo del catálogo: el grupo nuevo lleva sus DOD y eficiencia ───────────────
  {
    const cat = [item({ id: 'c1', displayName: 'Otra', batteryEfficiencyPct: 95, dodPct: 85 })];
    const added = buildNewItem('battery', { ...base.specs, hasBattery: true } as LegacyProjectSpecs, cat);
    assert.equal(added.efficiencyPct, 95);
    assert.equal(added.dodPct, 85);
    const bare = buildNewItem('battery', { ...base.specs, hasBattery: true } as LegacyProjectSpecs, [item({ id: 'c2', displayName: 'Sin dato', batteryEfficiencyPct: 0 })]);
    assert.equal(bare.efficiencyPct, 90, 'catálogo sin eficiencia: 90');
  }
  // El escalar de un proyecto existente solo es el valor del grupo principal.
  {
    const existingBase = draftBaseFor();
    // F2b: la base de IA (fábrica única) ya no hereda las baterías del caso de referencia; la propuesta existente trae la suya.
    const existing = { ...existingBase, specs: { ...existingBase.specs, hasBattery: true, batteries: [{ ...group('B0', 16, 3), dodPct: 80, efficiencyPct: 85 }] } };
    const data = {
      monthlyConsumptionKWh: Array(12).fill(1000), averageMonthlyKWh: 1000, province: 'Santiago', distributor: 'EDENORTE', tariffCode: 'BTS1',
      panels: [{ id: 'p', brandModel: 'P', powerW: 600, count: 10 }], inverters: [{ id: 'i', brandModel: 'I', powerKW: 5, count: 1 }],
      batteries: [group('G1', 10, 1), group('G2', 10, 1)],
    };
    const prepared = prepareProposalDraftProject(existing, data as never, DEFAULT_RD_TARIFF_MATRIX as never, { isNew: false });
    assert.equal(prepared.specs.batteries![0].dodPct, 80);
    assert.equal(prepared.specs.batteries![1].dodPct, 90, 'el segundo grupo sin dato usa 90, no el escalar del principal');
    assert.equal(prepared.specs.batteries![1].efficiencyPct, 90);
  }
  // ── Reordenar o reemplazar la lista no cambia el resultado ─────────────────────────────────
  {
    const A = group('A', 10, 1, { dodPct: 70, efficiencyPct: 80 });
    const B = group('B', 10, 1);
    const start = { ...base.specs, hasBattery: true, batteries: [A, B], batteryDOD: 70, batteryEfficiencyPct: 80 } as unknown as LegacyProjectSpecs;
    const ab = normalizeEquipmentEdit(start, { batteries: [A, B] } as Partial<LegacyProjectSpecs>);
    const ba = normalizeEquipmentEdit(start, { batteries: [B, A] } as Partial<LegacyProjectSpecs>);
    close(bankOf(ab).dodPct, bankOf(ba).dodPct, 'DOD igual con [A, B] y [B, A]');
    close(bankOf(ab).efficiencyPct, bankOf(ba).efficiencyPct, 'eficiencia igual con [A, B] y [B, A]');
    assert.equal(usable(ab), usable(ba), 'energía útil igual con [A, B] y [B, A]');
    close(bankOf(ba).usableKWh, 10 * 0.7 * 0.8 + 10 * 0.9 * 0.9, 'B usa 90/90: 13.7 kWh');
    assert.equal('batteryDOD' in ba || 'batteryEfficiencyPct' in ba, false, 'sin espejo escalar');
  }
  // ── Porcentajes > 100 no son válidos ──────────────────────────────────────────────────────
  {
    assert.equal(shared.resolveBatteryEfficiencyPct(150), 90);
    assert.equal(shared.resolveBatteryDodPct(101), 90);
    assert.equal(shared.resolveBatteryEfficiencyPct(100), 100);
    close(bankOf(bank({ efficiencyPct: 150 })).efficiencyPct, (32 * 95 + 15 * 90) / 47, 'un grupo con eficiencia > 100 usa 90');
    assert(usable(bank({ dodPct: 500, efficiencyPct: 500 })) <= 47, 'la energía útil nunca supera la capacidad nominal');
  }
});

await section('BatteryBankModule', async () => {
  const base = structuredClone(BENCHMARK_PROJECT);
  const g = (capacityKWh: number, count: number, extra: object = {}) => ({ id: `g-${capacityKWh}-${count}`, brandModel: 'B', capacityKWh, count, ...extra });
  const withBank = (specs: object): LegacyProjectSpecs => ({ ...base.specs, hasBattery: true, batteries: undefined, ...specs } as unknown as LegacyProjectSpecs);
  interface Observation {
    usableKWh: number;
    autonomyHours: number;
    legacyBattery: number;
    legacyExport: number;
    physicalBattery: number;
    physicalExport: number;
    previewDischarge: number;
    previewHasBattery: boolean;
  }
  const sum = (rows: object[], key: string) => Math.round(rows.reduce((total, row) => total + (Number((row as Record<string, unknown>)[key]) || 0), 0) * 1e6) / 1e6;
  function observe(specs: LegacyProjectSpecs): Observation {
    const project = { ...base, specs } as unknown as ProjectSimulation;
    const finance = calculateProjectFinancialSummary(project);
    const run = (mode: 'legacy' | 'self_consumption') => calculateMonthlySolarProduction('Distrito Nacional', specs as never, base.monthlyConsumption, 0.2, 25, undefined, 'BTS2', false, mode);
    const legacy = run('legacy');
    const physical = run('self_consumption');
    const preview = computeLoadProfilePreview(project, 'BTS2', 3279);
    return {
      usableKWh: finance.batteryUsableKWh, autonomyHours: finance.batteryBackupAutonomyHours, legacyBattery: sum(legacy, 'batteryContributionKWh'),
      legacyExport: sum(legacy, 'gridExportedKWh'), physicalBattery: sum(physical, 'batteryContributionKWh'), physicalExport: sum(physical, 'gridExportedKWh'),
      previewDischarge: Math.round(preview.bessDischargeDaily * 1e6) / 1e6, previewHasBattery: preview.hasBattery,
    };
  }
  const CASES: Record<string, LegacyProjectSpecs> = {
    'un grupo 90/90': withBank({ batteries: [g(16, 2, { dodPct: 90, efficiencyPct: 90 })] }),
    'un grupo 80/95': withBank({ batteries: [g(10, 3, { dodPct: 80, efficiencyPct: 95 })] }),
    'grupos mixtos con DOD y eficiencia distintos': withBank({ batteries: [g(10, 1, { dodPct: 90, efficiencyPct: 90 }), g(10, 1, { dodPct: 80, efficiencyPct: 80 })] }),
    'tres grupos desiguales': withBank({ batteries: [g(16, 2, { dodPct: 95, efficiencyPct: 96 }), g(15, 1, { dodPct: 70, efficiencyPct: 85 }), g(5.12, 3, { dodPct: 60, efficiencyPct: 99 })] }),
    'DOD y eficiencia ausentes: 90/90': withBank({ batteries: [g(10, 2)] }),
    'DOD y eficiencia inválidos: 90/90': withBank({ batteries: [g(10, 2, { dodPct: 0, efficiencyPct: 150 }), g(8, 1, { dodPct: -3, efficiencyPct: NaN })] }),
    'un grupo con dato y otro sin él': withBank({ batteries: [g(16, 2, { dodPct: 70, efficiencyPct: 80 }), g(15, 1)] }),
    'capacidades fraccionarias (redondeo a 2 decimales)': withBank({ batteries: [g(5.123, 3, { dodPct: 85, efficiencyPct: 92 }), g(2.0049, 7, { dodPct: 75, efficiencyPct: 88 })] }),
    'sin batería con grupos guardados': { ...withBank({ batteries: [g(16, 2, { dodPct: 80, efficiencyPct: 80 })] }), hasBattery: false } as LegacyProjectSpecs,
    'sin batería ni grupos': { ...withBank({}), hasBattery: false } as LegacyProjectSpecs,
    'espejo heredado sin grupos': withBank({ batteryCapacityKWh: 12, batteryCount: 2, batteryDOD: 80, batteryEfficiencyPct: 92 }),
    'espejo heredado sin DOD ni eficiencia': withBank({ batteryCapacityKWh: 12, batteryCount: 1 }),
    'espejo heredado con cantidad 0 y sin grupos': withBank({ batteryCapacityKWh: 12, batteryCount: 0, batteryDOD: 80, batteryEfficiencyPct: 80 }),
    'respaldo del espejo: grupo guardado sin capacidad': withBank({ batteries: [g(0, 2, { dodPct: 90, efficiencyPct: 90 })], batteryCapacityKWh: 10, batteryDOD: 80, batteryEfficiencyPct: 85 }),
    'respaldo del espejo: grupo sin cantidad': withBank({ batteries: [g(0, 0)], batteryCapacityKWh: 10, batteryDOD: 70, batteryEfficiencyPct: 95 }),
    // Decisión (b), ADR 0002: «Sí batería» con un banco de 0 kWh es «sin almacenamiento» en todas partes.
    // Antes de 0002 el motor financiero usaba la capacidad del primer grupo (10 kWh × 0,8 × 0,8 = 6,4 kWh).
    'Sí batería con banco de 0 kWh (cantidad 0)': withBank({ batteries: [g(10, 0, { dodPct: 80, efficiencyPct: 80 })] }),
    'Sí batería con banco de 0 kWh (capacidad 0)': withBank({ batteries: [g(0, 3, { dodPct: 80, efficiencyPct: 80 })] }),
  };
  /**
   * Valores fijados con el código anterior al refactor. Única diferencia (decisión (b), ADR 0002): los bancos de 0 kWh
   * con «Sí batería» (cantidad 0) daban 7.7, 6.7 y 6.4 kWh de energía útil (1.7, 1.5 y 1.4 h) porque el motor financiero
   * recurría a la capacidad del primer grupo; ahora es 0 kWh y 0 h, como ya ocurría en el motor solar y en la vista previa.
   */
  const EXPECTED: Record<string, Observation> = {
    "un grupo 90/90": { usableKWh: 25.9, autonomyHours: 5.8, legacyBattery: 0, legacyExport: 3906.7, physicalBattery: 9460.7, physicalExport: 15835, previewDischarge: 25.92, previewHasBattery: true },
    "un grupo 80/95": { usableKWh: 22.8, autonomyHours: 5.1, legacyBattery: 0, legacyExport: 3906.7, physicalBattery: 8322, physicalExport: 16973.7, previewDischarge: 22.8, previewHasBattery: true },
    "grupos mixtos con DOD y eficiencia distintos": { usableKWh: 14.5, autonomyHours: 3.2, legacyBattery: 0, legacyExport: 3906.7, physicalBattery: 5292.5, physicalExport: 20003.6, previewDischarge: 14.5, previewHasBattery: true },
    "tres grupos desiguales": { usableKWh: 47.2, autonomyHours: 10.5, legacyBattery: 0, legacyExport: 3906.7, physicalBattery: 17239.9, physicalExport: 8056.1, previewDischarge: 47.23284, previewHasBattery: true },
    "DOD y eficiencia ausentes: 90/90": { usableKWh: 16.2, autonomyHours: 3.6, legacyBattery: 0, legacyExport: 3906.7, physicalBattery: 5913, physicalExport: 19382.9, previewDischarge: 16.2, previewHasBattery: true },
    "DOD y eficiencia inválidos: 90/90": { usableKWh: 22.7, autonomyHours: 5.1, legacyBattery: 0, legacyExport: 3906.7, physicalBattery: 8278.3, physicalExport: 17018, previewDischarge: 22.68, previewHasBattery: true },
    "un grupo con dato y otro sin él": { usableKWh: 30.1, autonomyHours: 6.7, legacyBattery: 0, legacyExport: 3906.7, physicalBattery: 10975.8, physicalExport: 14321, previewDischarge: 30.07, previewHasBattery: true },
    "capacidades fraccionarias (redondeo a 2 decimales)": { usableKWh: 21.3, autonomyHours: 4.7, legacyBattery: 0, legacyExport: 3906.7, physicalBattery: 7766.6, physicalExport: 17529.4, previewDischarge: 21.278808, previewHasBattery: true },
    "sin batería con grupos guardados": { usableKWh: 0, autonomyHours: 0, legacyBattery: 0, legacyExport: 9767, physicalBattery: 0, physicalExport: 25296.1, previewDischarge: 0, previewHasBattery: false },
    "sin batería ni grupos": { usableKWh: 0, autonomyHours: 0, legacyBattery: 0, legacyExport: 9767, physicalBattery: 0, physicalExport: 25296.1, previewDischarge: 0, previewHasBattery: false },
    "espejo heredado sin grupos": { usableKWh: 17.7, autonomyHours: 3.9, legacyBattery: 0, legacyExport: 3906.7, physicalBattery: 6447.4, physicalExport: 18849, previewDischarge: 17.664, previewHasBattery: true },
    "espejo heredado sin DOD ni eficiencia": { usableKWh: 9.7, autonomyHours: 2.2, legacyBattery: 0, legacyExport: 3906.7, physicalBattery: 3547.7, physicalExport: 21748.4, previewDischarge: 9.72, previewHasBattery: true },
    "espejo heredado con cantidad 0 y sin grupos": { usableKWh: 0, autonomyHours: 0, legacyBattery: 0, legacyExport: 3906.7, physicalBattery: 0, physicalExport: 25296.1, previewDischarge: 0, previewHasBattery: false },
    "respaldo del espejo: grupo guardado sin capacidad": { usableKWh: 6.8, autonomyHours: 1.5, legacyBattery: 0, legacyExport: 3906.7, physicalBattery: 2482, physicalExport: 22814.1, previewDischarge: 6.8, previewHasBattery: true },
    "respaldo del espejo: grupo sin cantidad": { usableKWh: 0, autonomyHours: 0, legacyBattery: 0, legacyExport: 3906.7, physicalBattery: 0, physicalExport: 25296.1, previewDischarge: 0, previewHasBattery: false },
    "Sí batería con banco de 0 kWh (cantidad 0)": { usableKWh: 0, autonomyHours: 0, legacyBattery: 0, legacyExport: 3906.7, physicalBattery: 0, physicalExport: 25296.1, previewDischarge: 0, previewHasBattery: false },
    "Sí batería con banco de 0 kWh (capacidad 0)": { usableKWh: 0, autonomyHours: 0, legacyBattery: 0, legacyExport: 3906.7, physicalBattery: 0, physicalExport: 25296.1, previewDischarge: 0, previewHasBattery: false },
  };
  if (process.env.PRINT_OBSERVATIONS) {
    console.log(JSON.stringify(Object.fromEntries(Object.entries(CASES).map(([name, specs]) => [name, observe(specs)])), null, 2));
  } else {
    for (const [name, specs] of Object.entries(CASES)) {
      assert.deepEqual(observe(specs), EXPECTED[name], name);
    }
    // ── El módulo directamente ──
    const close = (a: number, b: number, msg: string) => assert(Math.abs(a - b) < 1e-9, `${msg}: ${a} vs ${b}`);
    for (const [name, specs] of Object.entries(CASES)) {
      const equipment = readEquipment(specs);
      const bank = batteryBank(equipment);
      assert.equal(bank.nominalKWh, equipmentTotals(equipment).batteryNominalKWh, `${name}: la capacidad nominal es la de equipmentTotals (2 decimales)`);
      assert.equal(bank.hasStorage, bank.nominalKWh > 0, `${name}: almacena si hay capacidad`);
      if (!bank.hasStorage) assert.equal(bank.usableKWh, 0, `${name}: sin almacenamiento no hay energía útil`);
    }
    const mixed = batteryBank(readEquipment(CASES['grupos mixtos con DOD y eficiencia distintos']));
    close(mixed.dodPct, 85, 'DOD ponderado por capacidad');
    close(mixed.usableKWh, 10 * 0.9 * 0.9 + 10 * 0.8 * 0.8, 'energía útil = Σ(Cᵢ·DODᵢ·ηᵢ)');
    const fractional = batteryBank(readEquipment(CASES['capacidades fraccionarias (redondeo a 2 decimales)']));
    assert.equal(fractional.nominalKWh, 29.4, '5.123×3 + 2.0049×7 = 29.4003 → 29.4');
    const emptyBank = batteryBank(readEquipment(CASES['sin batería con grupos guardados']));
    assert.deepEqual(emptyBank, { hasStorage: false, nominalKWh: 0, dodPct: 90, efficiencyPct: 90, usableKWh: 0 }, 'hasBattery falso: banco vacío con los defaults');
    assert.equal(batteryBank(readEquipment(CASES['Sí batería con banco de 0 kWh (cantidad 0)'])).dodPct, 80, 'banco sin capacidad: DOD del primer grupo');
    // Autonomía: usa la energía útil a 0,1 kWh (como el resumen financiero) y 0 sin almacenamiento o sin carga.
    const bank = batteryBank(readEquipment(CASES['un grupo 90/90']));
    assert.equal(batteryAutonomyHours(bank, 100), Math.round((25.9 / (100 / 24)) * 10) / 10);
    assert.equal(batteryAutonomyHours(bank, 0), 0);
    assert.equal(batteryAutonomyHours(emptyBank, 100), 0);
  }
});

await section('EquipmentEngineGroupsOnly', async () => {
  /**
   * Oleada 2 del plan EquipmentModel: el motor lee los equipos solo de los grupos. Con specs que traen ÚNICAMENTE
   * grupos (sin espejo heredado) los resultados deben ser idénticos a los del mismo proyecto con el espejo.
   */
  const ref = BENCHMARK_PROJECT;
  const noMirror = (specs: SystemSpecs): SystemSpecs => {
    const copy: Record<string, unknown> = { ...specs };
    for (const key of LEGACY_MIRROR_FIELDS) delete copy[key];
    delete copy.selectedSupplierInfo;
    return copy as unknown as SystemSpecs;
  };
  const multiGroups: Partial<SystemSpecs> = {
    panels: [
      { id: 'pa', brandModel: 'Panel A 620', powerW: 620, count: 20, unitPriceUSD: 100, weightKilos: 28, annualDegradation: 0.4 },
      { id: 'pb', brandModel: 'Panel B 550', powerW: 550, count: 10, unitPriceUSD: 90 },
    ],
    inverters: [
      { id: 'ia', brandModel: 'Inversor 8', powerKW: 8, count: 1, unitPriceUSD: 2300 }, { id: 'ib', brandModel: 'Inversor 5', powerKW: 5, unitPriceUSD: 1500 },
    ] as SystemSpecs['inverters'],
    batteries: [
      { id: 'ba', brandModel: 'Bat 10', capacityKWh: 10, count: 2, unitPriceUSD: 1800, dodPct: 90, efficiencyPct: 96 },
      { id: 'bb', brandModel: 'Bat 5', capacityKWh: 5, count: 1, unitPriceUSD: 900, dodPct: 70, efficiencyPct: 90 },
    ],
    hasBattery: true,
  };
  // Lo que la app escribía antes: grupos + espejo del primer grupo.
  const multiWithMirror: LegacyProjectSpecs = {
    ...ref.specs, ...multiGroups, panelBrandModel: 'Panel A 620', panelPowerW: 620, panelCount: 20, panelUnitPriceUSD: 100, panelWeightKilos: 28, inverterBrandModel: 'Inversor 8',
    inverterPowerKW: 8, inverterCount: 1, inverterUnitPriceUSD: 2300, batteryBrandModel: 'Bat 10', batteryCapacityKWh: 10, batteryCount: 2, batteryUnitPriceUSD: 1800,
    batteryDOD: 90, batteryEfficiencyPct: 96,
  };
  // Banco con cantidad 0: el motor financiero recurría al escalar de capacidad del espejo.
  const zeroCountWithMirror: LegacyProjectSpecs = {
    ...ref.specs, hasBattery: true, batteries: [{ id: 'bz', brandModel: 'Bat 10', capacityKWh: 10, count: 0, unitPriceUSD: 1800, dodPct: 85, efficiencyPct: 93 }],
    batteryBrandModel: 'Bat 10', batteryCapacityKWh: 10, batteryCount: 0, batteryUnitPriceUSD: 1800, batteryDOD: 85, batteryEfficiencyPct: 93,
  };
  const sparseLegacy = { ...ref.specs, panelUnitPriceUSD: undefined, inverterUnitPriceUSD: undefined, batteryUnitPriceUSD: undefined, batteryDOD: undefined, inverterCount: undefined, batteryCount: undefined } as unknown as SystemSpecs;
  const fixtures: Record<string, { withMirror: SystemSpecs; groupsOnly: SystemSpecs }> = {
    referenceCase: { withMirror: ref.specs, groupsOnly: migrateLegacySpecs(ref.specs) }, sparseLegacy: { withMirror: sparseLegacy, groupsOnly: migrateLegacySpecs(sparseLegacy) },
    multiGroup: { withMirror: multiWithMirror, groupsOnly: noMirror(multiWithMirror) },
    zeroCountBank: { withMirror: zeroCountWithMirror, groupsOnly: migrateLegacySpecs(zeroCountWithMirror) },
    noBattery: { withMirror: { ...ref.specs, hasBattery: false }, groupsOnly: migrateLegacySpecs({ ...ref.specs, hasBattery: false }) },
  };
  const compute = (specs: SystemSpecs) => {
    const kWp = calculateTotalDCCapacityKWp(specs);
    const project: ProjectSimulation = { ...ref, specs };
    return {
      totals: [kWp, calculateTotalPanelCount(specs), calculateTotalInverterPowerKW(specs), calculateTotalBatteryCapacityKWh(specs)],
      production: (['legacy', 'self_consumption'] as const).map((mode) =>
        calculateMonthlySolarProduction(ref.client.province, specs, ref.monthlyConsumption, ref.rates.energyCostPerKWh, ref.rates.gridExportFeePct ?? 25, undefined, ref.rates.tariffCode, false, mode)),
      costMatrix: calculateCostMatrixSummary(specs, kWp),
      financial: (['legacy', 'self_consumption'] as const).map((mode) =>
        calculateFinancialSummary(ref.client.province, specs, ref.rates, ref.financials, ref.monthlyConsumption, undefined, mode)),
      projectSummary: calculateProjectFinancialSummary(project),
    };
  };
  for (const [name, { withMirror, groupsOnly }] of Object.entries(fixtures)) {
    assert.deepEqual(mirrorKeys(groupsOnly), [], `${name}: la fixture de solo grupos no trae espejo`);
    assert.ok(groupsOnly.panels?.length && groupsOnly.inverters?.length, `${name}: trae grupos`);
    const expected = compute(withMirror);
    const actual = compute(groupsOnly);
    assert.deepEqual(actual.totals, expected.totals, `${name}: totales de equipos`);
    assert.deepEqual(actual.production, expected.production, `${name}: producción mensual`);
    assert.deepEqual(actual.costMatrix, expected.costMatrix, `${name}: matriz de costos`);
    assert.deepEqual(actual.financial, expected.financial, `${name}: resumen financiero`);
    assert.deepEqual(actual.projectSummary, expected.projectSummary, `${name}: resumen del proyecto`);
    const usable = actual.financial[0].batteryUsableKWh;
    assert.ok(Number.isFinite(usable), `${name}: la energía útil del banco es un número (${usable})`);
  }
  // El caso de referencia conserva sus cifras auditadas con y sin espejo.
  {
    const summary = calculateFinancialSummary(ref.client.province, fixtures.referenceCase.groupsOnly, ref.rates, ref.financials, ref.monthlyConsumption);
    assert.equal(summary.systemCapacityKWp, 23.56);
    assert.deepEqual(summary, calculateFinancialSummary(ref.client.province, ref.specs, ref.rates, ref.financials, ref.monthlyConsumption));
  }
  // Multi-grupo: la matriz lista ambos modelos de cada tipo; un inversor sin cantidad cuenta 1.
  {
    const items = calculateCostMatrixSummary(fixtures.multiGroup.groupsOnly, 0).items;
    const byName = (name: string) => items.find((item) => item.name === name);
    assert.equal(byName('Panel B 550')?.quantity, 10);
    assert.equal(byName('Inversor 5')?.quantity, 1);
    assert.equal(byName('Bat 5')?.unitPriceUSD, 900);
  }
});

await section('EquipmentModel', async () => {
  // Fixture heredada (solo espejo): el módulo sigue leyéndola y migrándola.
  const noMirror = (specs: LegacyProjectSpecs): LegacyProjectSpecs => {
    const copy: Record<string, unknown> = { ...specs };
    for (const key of LEGACY_MIRROR_FIELDS) delete copy[key];
    return copy as unknown as LegacyProjectSpecs;
  };
  const panel = (id: string, powerW: number, count: number, extra: Partial<PanelItemSpec> = {}): PanelItemSpec => ({ id, brandModel: `Panel ${id}`, powerW, count, unitPriceUSD: 100, ...extra });
  const inverter = (id: string, powerKW: number, count: number): InverterItemSpec => ({ id, brandModel: `Inv ${id}`, powerKW, count, unitPriceUSD: 1000 });
  // 1. readEquipment: legacy only, groups only, mixed, multi-group, battery gating.
  {
    const legacy = readEquipment(base);
    assert.equal(legacy.panels.length, 1, 'legacy: one derived panel group');
    assert.deepEqual(legacy.panels[0], getProjectPanels(base)[0], 'legacy: panel group equals the historical derivation');
    assert.deepEqual(legacy.inverters, getProjectInverters(base));
    assert.deepEqual(legacy.batteries, getProjectBatteries(base));
    assert.equal(legacy.panels[0].count, 38);
    assert.equal(legacy.panels[0].unitPriceUSD, 103.32);
    const sparse = { ...base, panelUnitPriceUSD: undefined, inverterUnitPriceUSD: undefined, batteryUnitPriceUSD: undefined } as unknown as LegacyProjectSpecs;
    const defaults = readEquipment(sparse);
    assert.equal(defaults.panels[0].unitPriceUSD, DEFAULT_UNIT_PRICE_USD.panel, 'legacy without price uses the cost-matrix default');
    assert.equal(defaults.inverters[0].unitPriceUSD, DEFAULT_UNIT_PRICE_USD.inverter);
    assert.equal(defaults.batteries[0].unitPriceUSD, DEFAULT_UNIT_PRICE_USD.battery);
    const groups = { ...noMirror(base), panels: [panel('a', 600, 10), panel('b', 700, 5)], inverters: [inverter('i', 10, 2)], batteries: [{ id: 'b1', brandModel: 'Bat', capacityKWh: 10, count: 2 }] } as LegacyProjectSpecs;
    const fromGroups = readEquipment(groups);
    assert.equal(fromGroups.panels, groups.panels, 'groups only: returned as saved');
    assert.equal(fromGroups.panels.length, 2);
    assert.equal(fromGroups.batteries.length, 1);
    const mixed = { ...base, panels: [panel('a', 600, 10)] } as LegacyProjectSpecs;
    const m = readEquipment(mixed);
    assert.equal(m.panels[0].id, 'a', 'mixed: saved groups win over mirror fields');
    assert.equal(m.panels[0].count, 10);
    assert.equal(m.inverters[0].count, 2, 'mixed: kinds without groups derive from the mirror');
    const noBattery = readEquipment({ ...base, hasBattery: false } as LegacyProjectSpecs);
    assert.deepEqual(noBattery.batteries, [], 'hasBattery false: no batteries even with leftover battery fields');
    const noBatteryGroups = readEquipment({ ...groups, hasBattery: false });
    assert.deepEqual(noBatteryGroups.batteries, [], 'hasBattery false hides saved battery groups, like the engine');
  }
  // 2. migrateLegacySpecs: groups built, mirror removed, idempotent, no data loss.
  {
    const fixtures: Record<string, LegacyProjectSpecs> = {
      benchmark: base, noBattery: { ...base, hasBattery: false, batteryCount: 0 },
      sparse: { ...base, panelUnitPriceUSD: undefined, inverterUnitPriceUSD: undefined, batteryUnitPriceUSD: undefined } as unknown as LegacyProjectSpecs,
      supplier: { ...base, selectedSupplierInfo: { panel: { supplierName: 'Dist', priceUSD: 95, supplierPriceId: 'sp1' }, battery: { supplierName: 'Dist B', priceUSD: 1800 } } },
      multi: { ...base, panels: [panel('a', 600, 10), panel('b', 700, 5)] },
      groupsOnly: { ...noMirror(base), panels: [panel('a', 600, 10)], inverters: [inverter('i', 10, 1)] } as LegacyProjectSpecs,
    };
    for (const [name, specs] of Object.entries(fixtures)) {
      const once = migrateLegacySpecs(specs);
      assert.deepEqual(mirrorKeys(once), [], `${name}: no mirror field survives`);
      assert.ok(!('selectedSupplierInfo' in once), `${name}: supplier mirror removed`);
      assert.deepEqual(migrateLegacySpecs(once), once, `${name}: idempotent`);
      assert.deepEqual(readEquipment(once), readEquipment(specs), `${name}: reading is unchanged by migrating`);
      assert.equal(once.hasBattery, specs.hasBattery, `${name}: system parameters stay`);
      assert.equal(once.panelEfficiency, specs.panelEfficiency);
      assert.equal(once.annualDegradation, specs.annualDegradation);
    }
    const noBattery = migrateLegacySpecs(fixtures.noBattery);
    assert.equal(noBattery.batteries?.length, 1, 'hasBattery false: leftover battery data is kept in a group');
    assert.deepEqual(readEquipment(noBattery).batteries, [], 'and stays hidden while hasBattery is false');
    assert.equal(migrateLegacySpecs({ ...noMirror(base), hasBattery: false } as LegacyProjectSpecs).batteries, undefined, 'no battery data, no battery group');
    const dormant = migrateLegacySpecs({ ...noMirror(base), hasBattery: false, batteryDOD: 70, batteryEfficiencyPct: 88 } as LegacyProjectSpecs);
    assert.deepEqual([dormant.batteries?.[0].dodPct, dormant.batteries?.[0].efficiencyPct], [70, 88], 'hasBattery false: a customized DOD/efficiency alone keeps the battery group');
    // Migración invariante: con grupos guardados el espejo solo se borra; nada se traslada a los grupos.
    const unpriced = migrateLegacySpecs({
      ...base, panels: [panel('a', 600, 10, { unitPriceUSD: undefined }), panel('b', 700, 5, { unitPriceUSD: undefined })],
      selectedSupplierInfo: { panel: { supplierName: 'Dist', priceUSD: 95, supplierPriceId: 'sp1' } },
    });
    assert.equal(unpriced.panels![0].unitPriceUSD, undefined, 'a group without price stays without price (the engine counts it as 0)');
    assert.equal(unpriced.panels![0].weightKilos, undefined, 'weight is not carried');
    assert.equal(unpriced.panels![0].selectedSupplierInfo, undefined, 'supplier is not carried');
    assert.equal(unpriced.panels![0].count, 10, 'group quantity wins over the mirror');
    const dod = migrateLegacySpecs<EquipmentSpecs>({ ...base, batteries: [{ id: 'b', brandModel: 'B', capacityKWh: 10, count: 1 }] });
    assert.equal(dod.batteries![0].dodPct, undefined, 'a stale scalar DOD is not inherited by the group (the engine ignores it)');
    const already = migrateLegacySpecs(fixtures.groupsOnly);
    assert.equal(migrateLegacySpecs(already), already, 'nothing to migrate returns the same object');
  }
  // 3. editEquipment: add / update / remove, never writes the mirror and clears it.
  {
    let specs = editEquipment(base, 'panel', { type: 'update', index: 0, patch: { count: 30, unitPriceUSD: 99 } });
    assert.equal(specs.panels![0].count, 30);
    assert.equal(specs.panels![0].unitPriceUSD, 99);
    assert.deepEqual(mirrorKeys(specs), [], 'update: no mirror');
    assert.equal(specs.inverters![0].count, 2, 'update: untouched kinds are materialized, not lost');
    assert.equal(specs.batteries![0].count, 3);
    specs = editEquipment(specs, 'panel', { type: 'add', item: panel('p2', 630, 10) });
    assert.deepEqual(specs.panels!.map((p) => p.id), ['primary-panel', 'p2']);
    assert.deepEqual(mirrorKeys(specs), [], 'add: no mirror');
    specs = editEquipment(specs, 'panel', { type: 'remove', index: 0 });
    assert.deepEqual(specs.panels!.map((p) => p.id), ['p2'], 'remove promotes the next group');
    assert.deepEqual(mirrorKeys(specs), [], 'remove: no mirror');
    assert.equal(editEquipment(specs, 'panel', { type: 'remove', index: 0 }), specs, 'the last group is never removed');
    assert.equal(editEquipment(specs, 'panel', { type: 'update', index: 5, patch: { count: 1 } }), specs, 'out-of-range update is a no-op');
    assert.equal(editEquipment(specs, 'panel', { type: 'remove', index: 5 }), specs);
    const supplier = editEquipment(base, 'battery', { type: 'update', index: 0, patch: { dodPct: 85, selectedSupplierInfo: { supplierName: 'S', priceUSD: 1 } } });
    assert.equal(supplier.batteries![0].dodPct, 85);
    assert.ok(!('selectedSupplierInfo' in supplier), 'supplier lives in the group only');
    assert.equal(supplier.batteries![0].selectedSupplierInfo?.supplierName, 'S');
    const addBattery = editEquipment({ ...noMirror(base), hasBattery: true } as LegacyProjectSpecs, 'battery', { type: 'add', item: { id: 'x', brandModel: 'X', capacityKWh: 5, count: 1 } });
    assert.equal(addBattery.batteries!.length, 2, 'a project without battery groups gets the default one materialized before the add');
    const original = JSON.stringify(base);
    editEquipment(base, 'panel', { type: 'update', index: 0, patch: { count: 1 } });
    assert.equal(JSON.stringify(base), original, 'inputs are never mutated');
  }
  // 4. describeEquipment.
  {
    const eq = (panels: PanelItemSpec[]) => ({ panels, inverters: [] as InverterItemSpec[], batteries: [] });
    assert.equal(describeEquipment(eq([panel('a', 600, 10)]), 'panel'), 'Panel a');
    assert.equal(describeEquipment(eq([panel('a', 600, 10), panel('b', 700, 20)]), 'panel'), 'Panel b y 1 modelo más', 'main = most total power');
    assert.equal(describeEquipment(eq([panel('a', 600, 10), panel('b', 700, 20), panel('c', 100, 1)]), 'panel'), 'Panel b y 2 modelos más');
    assert.equal(describeEquipment(eq([panel('a', 600, 10), panel('b', 300, 20)]), 'panel'), 'Panel a y 1 modelo más', 'tie: the first one');
    assert.equal(describeEquipment(eq([panel('a', 600, 10), panel('b', 600, 10, { brandModel: ' PANEL a ' })]), 'panel'), 'Panel a', 'same model twice is one model');
    assert.equal(describeEquipment(eq([panel('a', 600, 10, { brandModel: '' })]), 'panel'), 'Módulos Monocristalinos Tier-1 TOPCon');
    assert.equal(describeEquipment({ panels: [], inverters: [{ ...inverter('i', 5, 1), brandModel: '  ' }], batteries: [] }, 'inverter'), 'Inversor Solar On-Grid / Híbrido');
    assert.equal(describeEquipment({ panels: [], inverters: [], batteries: [{ id: 'b', brandModel: '', capacityKWh: 5, count: 1 }] }, 'battery'), 'Banco de Baterías de Litio LiFePO4');
    assert.equal(describeEquipment({ panels: [], inverters: [], batteries: [] }, 'battery'), '', 'no groups, no text');
    assert.equal(describeEquipment(eq([panel('a', 600, 10, { brandModel: '' })]), 'panel', { fallback: 'Módulos' }), 'Módulos');
    const bat = { panels: [], inverters: [], batteries: [{ id: 'a', brandModel: 'A', capacityKWh: 5, count: 4 }, { id: 'b', brandModel: 'B', capacityKWh: 16, count: 1 }] };
    assert.equal(describeEquipment(bat, 'battery'), 'A y 1 modelo más', 'batteries weigh count × capacity');
  }
  // 5. equipmentTotals against what the engine computes today.
  {
    const t = equipmentTotals(readEquipment(base));
    assert.equal(t.panelCount, calculateTotalPanelCount(base));
    assert.equal(t.capacityKWp, calculateTotalDCCapacityKWp(base));
    assert.equal(t.capacityKWp, 23.56);
    assert.equal(t.inverterKW, calculateTotalInverterPowerKW(base));
    assert.equal(t.batteryNominalKWh, calculateTotalBatteryCapacityKWh(base));
    const matrix = calculateCostMatrixSummary(base, t.capacityKWp);
    assert.equal(t.equipmentCostUSD, matrix.equipmentCostUSD, 'cost equals the cost matrix equipment cost');
    assert.equal(calculateCostMatrixSummary(migrateLegacySpecs(base), t.capacityKWp).equipmentCostUSD, t.equipmentCostUSD, 'migrating keeps the cost');
    const multi = { ...base, panels: [panel('a', 600, 10), panel('b', 700, 5)], inverters: [inverter('i', 10, 2), inverter('j', 5, 1)] } as LegacyProjectSpecs;
    const mt = equipmentTotals(readEquipment(multi));
    assert.equal(mt.panelCount, 15);
    assert.equal(mt.capacityKWp, calculateTotalDCCapacityKWp(multi));
    assert.equal(mt.inverterKW, 25);
    assert.equal(mt.inverterCount, 3);
    assert.deepEqual(mt.modelCount, { panel: 2, inverter: 2, battery: 1 });
    assert.equal(mt.equipmentCostUSD, calculateCostMatrixSummary(multi, mt.capacityKWp).equipmentCostUSD);
    const none = equipmentTotals(readEquipment({ ...base, hasBattery: false } as LegacyProjectSpecs));
    assert.equal(none.batteryNominalKWh, 0);
    assert.equal(none.batteryCount, 0);
  }
  // 6. Migración invariante: ningún resultado visible cambia (matriz de costos, motor financiero y energía).
  {
    const fixtures: Record<string, LegacyProjectSpecs> = {
      reference: base,
      legacyOnly: { ...base, panelUnitPriceUSD: undefined, inverterUnitPriceUSD: undefined, batteryUnitPriceUSD: undefined, panelWeightKilos: undefined } as unknown as LegacyProjectSpecs,
      groupsOnly: { ...noMirror(base), panels: [panel('a', 600, 10), panel('b', 700, 5)], inverters: [inverter('i', 10, 2)], batteries: [{ id: 'b1', brandModel: 'Bat', capacityKWh: 10, count: 2, unitPriceUSD: 900 }] } as LegacyProjectSpecs,
      mixedGroupWithoutPrice: { ...base, panels: [panel('a', 600, 10, { unitPriceUSD: undefined })], selectedSupplierInfo: { panel: { supplierName: 'Dist', priceUSD: 95 } } },
      multiGroup: { ...base, panels: [panel('a', 600, 10), panel('b', 700, 5)], inverters: [inverter('i', 10, 2), inverter('j', 5, 1)], batteries: [{ id: 'b1', brandModel: 'Bat', capacityKWh: 5, count: 4, dodPct: 80 }, { id: 'b2', brandModel: 'Bat2', capacityKWh: 16, count: 1, efficiencyPct: 95 }] },
      batteryOffWithLeftovers: { ...base, hasBattery: false, batteryCount: 2, batteryDOD: 70 },
      batteryOffWithGroups: { ...base, hasBattery: false, batteries: [{ id: 'b1', brandModel: 'Bat', capacityKWh: 10, count: 2, unitPriceUSD: 900 }] },
    };
    const modes = ['legacy', 'self_consumption'] as const;
    for (const [name, specs] of Object.entries(fixtures)) {
      const migrated = migrateLegacySpecs(specs);
      assert.deepEqual(mirrorKeys(migrated), [], `${name}: mirror removed`);
      assert.deepEqual(readEquipment(migrated), readEquipment(specs), `${name}: readEquipment before == after`);
      const kwp = calculateTotalDCCapacityKWp(specs);
      assert.deepEqual(equipmentTotals(readEquipment(migrated)), equipmentTotals(readEquipment(specs)), `${name}: totals`);
      assert.deepEqual(calculateCostMatrixSummary(migrated, kwp), calculateCostMatrixSummary(specs, kwp), `${name}: cost matrix`);
      assert.equal(calculateTotalDCCapacityKWp(migrated), kwp, `${name}: kWp`);
      for (const mode of modes) {
        const run = (s: LegacyProjectSpecs) => calculateFinancialSummary(BENCHMARK_PROJECT.client.province, s, BENCHMARK_PROJECT.rates, BENCHMARK_PROJECT.financials, BENCHMARK_PROJECT.monthlyConsumption, undefined, mode);
        assert.deepEqual(run(migrated), run(specs), `${name}/${mode}: financial summary (price, cost, energy, indicators)`);
      }
      const produce = (s: LegacyProjectSpecs) => calculateMonthlySolarProduction(BENCHMARK_PROJECT.client.province, s, BENCHMARK_PROJECT.monthlyConsumption, BENCHMARK_PROJECT.rates.energyCostPerKWh, BENCHMARK_PROJECT.rates.gridExportFeePct);
      assert.deepEqual(produce(migrated), produce(specs), `${name}: monthly production`);
    }
  }
  // 7. Migración invariante con respaldo del espejo: hasta 2.7.0, con grupos de batería de capacidad total 0 el motor financiero
  // calculaba la energía útil y la autonomía con `batteryCapacityKWh`, `batteryDOD` y `batteryEfficiencyPct` del espejo (los del
  // grupo se ignoraban). Como el espejo se borra, esos valores pasan al primer grupo.
  // Fuente de los valores esperados: el motor de la etiqueta v2.7.0 (extraído del repositorio) ejecutado sobre estas mismas
  // fixtures (caso de referencia, modo legacy, mismas tarifas y consumo). Comprobación a mano: 16 kWh × 80 % × 90 % = 11,52 ⇒ 11,5;
  // 20 × 70 % × 85 % = 11,9; 16 × 90 % × 90 % = 12,96 ⇒ 13; 10 × 2 × 90 % × 90 % = 16,2.
  // Excepción (ADR 0002, decisión (b)): los tres casos con cantidad 0 esperan 0 kWh y 0 h. 2.7.0 daba 11,5 kWh y 2,6 h porque
  // con un banco de 0 kWh el motor financiero recurría a la capacidad del primer grupo; ahora «Sí batería» con 0 kWh es sin almacenamiento.
  {
    const bat = (extra: Record<string, unknown> = {}) => ({ id: 'b', brandModel: 'Bat', capacityKWh: 10, count: 1, unitPriceUSD: 900, ...extra });
    const cases: { name: string; patch: Record<string, unknown>; usable: number; autonomy: number; first?: Record<string, unknown> }[] = [
      { name: 'capacidad 0 + espejo 16 kWh al 80 %', patch: { batteryCapacityKWh: 16, batteryCount: 1, batteryDOD: 80, batteries: [bat({ capacityKWh: 0 })] }, usable: 11.5, autonomy: 2.6, first: { capacityKWh: 16, dodPct: 80, efficiencyPct: undefined } },
      { name: 'grupo sin DOD ni eficiencia + espejo con valores', patch: { batteryCapacityKWh: 20, batteryDOD: 70, batteryEfficiencyPct: 85, batteries: [bat({ capacityKWh: 0 })] }, usable: 11.9, autonomy: 2.6, first: { capacityKWh: 20, dodPct: 70, efficiencyPct: 85 } },
      { name: 'DOD y eficiencia propios del grupo se ignoraban con capacidad 0', patch: { batteryCapacityKWh: 16, batteryDOD: 80, batteries: [bat({ capacityKWh: 0, dodPct: 60, efficiencyPct: 70 })] }, usable: 11.5, autonomy: 2.6, first: { capacityKWh: 16, dodPct: 80, efficiencyPct: 90 } },
      { name: 'espejo sin DOD: default 90 % aunque el grupo traiga 60 %', patch: { batteryCapacityKWh: 16, batteryDOD: undefined, batteries: [bat({ capacityKWh: 0, dodPct: 60 })] }, usable: 13, autonomy: 2.9, first: { capacityKWh: 16, dodPct: 90 } },
      { name: 'capacidad 0 con 2 unidades: capacidad × cantidad sigue siendo la del espejo', patch: { batteryCapacityKWh: 16, batteryDOD: 80, batteries: [bat({ capacityKWh: 0, count: 2 })] }, usable: 11.5, autonomy: 2.6, first: { capacityKWh: 8, count: 2 } },
      { name: 'cantidad 0 con otra capacidad: manda la del espejo', patch: { batteryCapacityKWh: 16, batteryDOD: 80, batteries: [bat({ capacityKWh: 10, count: 0 })] }, usable: 0, autonomy: 0, first: { capacityKWh: 16, count: 0 } },
      { name: 'capacidad 0 y cantidad 0', patch: { batteryCapacityKWh: 16, batteryDOD: 80, batteries: [bat({ capacityKWh: 0, count: 0 })] }, usable: 0, autonomy: 0, first: { capacityKWh: 16, count: 0 } },
      { name: 'varios grupos en 0: solo el primero', patch: { batteryCapacityKWh: 16, batteryDOD: 80, batteries: [bat({ capacityKWh: 0 }), bat({ id: 'b2', capacityKWh: 0, count: 2 })] }, usable: 11.5, autonomy: 2.6, first: { capacityKWh: 16 } },
      { name: 'lista de grupos vacía y cantidad 0: se deriva del espejo', patch: { batteryCapacityKWh: 16, batteryCount: 0, batteryDOD: 80, batteries: [] }, usable: 0, autonomy: 0, first: { capacityKWh: 16, count: 0, dodPct: 80 } },
      { name: 'control: capacidad total > 0, el espejo no se leía', patch: { batteryCapacityKWh: 16, batteryDOD: 70, batteryEfficiencyPct: 80, batteries: [bat({ capacityKWh: 10, count: 2 })] }, usable: 16.2, autonomy: 3.6, first: { capacityKWh: 10, count: 2, dodPct: undefined, efficiencyPct: undefined } },
      { name: 'batería apagada', patch: { hasBattery: false, batteryCapacityKWh: 16, batteryDOD: 80, batteries: [bat({ capacityKWh: 0 })] }, usable: 0, autonomy: 0 },
    ];
    const summary = (s: LegacyProjectSpecs, mode: 'legacy' | 'self_consumption' = 'legacy') => calculateFinancialSummary(BENCHMARK_PROJECT.client.province, s, BENCHMARK_PROJECT.rates, BENCHMARK_PROJECT.financials, BENCHMARK_PROJECT.monthlyConsumption, undefined, mode);
    for (const { name, patch, usable, autonomy, first } of cases) {
      const specs = { ...base, ...patch } as LegacyProjectSpecs;
      const migrated = migrateLegacySpecs(specs);
      assert.deepEqual(mirrorKeys(migrated), [], `${name}: mirror removed`);
      assert.deepEqual(migrateLegacySpecs(migrated), migrated, `${name}: idempotent`);
      assert.deepEqual(readEquipment(migrated), readEquipment(specs), `${name}: readEquipment before == after migrating`);
      for (const [label, s] of [['before', specs], ['after', migrated]] as const) {
        const result = summary(s);
        assert.equal(result.batteryUsableKWh, usable, `${name}: usable kWh ${label} migrating equals v2.7.0`);
        assert.equal(result.batteryBackupAutonomyHours, autonomy, `${name}: autonomy ${label} migrating equals v2.7.0`);
      }
      if (first) {
        const group = migrated.batteries![0] as unknown as Record<string, unknown>;
        for (const [key, value] of Object.entries(first)) assert.equal(group[key], value, `${name}: first group ${key}`);
      }
      // Lo demás no se traslada: cantidad y precio quedan como estaban en el grupo, y el costo y la inversión no cambian.
      const untouched = migrateLegacySpecs({ ...specs, batteryCapacityKWh: undefined }); // mismo resto, sin respaldo que trasladar
      const kwp = calculateTotalDCCapacityKWp(specs);
      assert.equal(calculateCostMatrixSummary(migrated, kwp).equipmentCostUSD, calculateCostMatrixSummary(untouched, kwp).equipmentCostUSD, `${name}: equipment cost unchanged`);
      if (specs.batteries?.length) assert.deepEqual(migrated.batteries!.map((b) => [b.count, b.unitPriceUSD]), specs.batteries.map((b) => [b.count, b.unitPriceUSD]).map(([count, price], i) => [i === 0 && first?.count !== undefined ? first.count : count, price]), `${name}: counts and prices untouched`);
      assert.equal(summary(migrated).contractPriceUSD, summary(untouched).contractPriceUSD, `${name}: price unchanged`);
    }
    // Sin capacidad de respaldo en el espejo no hay nada que trasladar: el grupo queda tal cual.
    for (const mirrorKWh of [undefined, 0, -4]) {
      const groups = [bat({ capacityKWh: 0 })];
      const migrated = migrateLegacySpecs({ ...base, batteryCapacityKWh: mirrorKWh, batteries: groups } as LegacyProjectSpecs);
      assert.deepEqual(migrated.batteries, groups, `mirror capacity ${String(mirrorKWh)}: nothing to carry`);
    }
    const positive = { ...base, batteryCapacityKWh: 16, batteries: [bat({ capacityKWh: 10, count: 2 })] } as LegacyProjectSpecs;
    assert.equal(migrateLegacySpecs(positive).batteries, positive.batteries, 'positive group capacity: the same array, the mirror was never read');
    // Batería apagada con el respaldo guardado: sigue oculta, y al reactivarla da lo que daba 2.7.0 (11,5 kWh útiles).
    const dormant = migrateLegacySpecs({ ...base, hasBattery: false, batteryCapacityKWh: 16, batteryDOD: 80, batteries: [bat({ capacityKWh: 0 })] } as LegacyProjectSpecs);
    assert.deepEqual(readEquipment(dormant).batteries, [], 'hasBattery false: still hidden');
    assert.equal(summary({ ...dormant, hasBattery: true }).batteryUsableKWh, 11.5, 'reactivating the battery gives what 2.7.0 gave');
    // Editar otra cosa también migra con el respaldo.
    const edited = editEquipment({ ...base, batteryCapacityKWh: 16, batteryDOD: 80, batteries: [bat({ capacityKWh: 0 })] } as LegacyProjectSpecs, 'panel', { type: 'update', index: 0, patch: { count: 30 } });
    assert.equal(summary(edited).batteryUsableKWh, 11.5, 'editEquipment keeps the usable energy');
    // Efecto conocido (ADR 0001): con la capacidad trasladada el banco ya no vale 0 en la proyección física (opcional, desactivada por defecto).
    const physical = (s: LegacyProjectSpecs) => calculateMonthlySolarProduction(BENCHMARK_PROJECT.client.province, s, BENCHMARK_PROJECT.monthlyConsumption, BENCHMARK_PROJECT.rates.energyCostPerKWh, BENCHMARK_PROJECT.rates.gridExportFeePct, undefined, undefined, undefined, 'self_consumption');
    const carried = { ...base, batteryCapacityKWh: 16, batteryDOD: 80, batteries: [bat({ capacityKWh: 0 })] } as LegacyProjectSpecs;
    assert.ok(physical(migrateLegacySpecs(carried)).some((m) => (m.batteryContributionKWh ?? 0) > 0), 'physical mode: the carried capacity now dispatches');
    assert.deepEqual(physical(migrateLegacySpecs(carried)).map((m) => m.productionKWh), physical(migrateLegacySpecs({ ...carried, batteryCapacityKWh: undefined })).map((m) => m.productionKWh), 'production is unchanged');
  }
});

await section('EquipmentGroups', async () => {
  // 1. Migrating legacy single-model specs into groups never changes engine results (the mirror is dropped).
  const mirrorKeys = (specs: object) => [...LEGACY_MIRROR_FIELDS, 'selectedSupplierInfo'].filter((key) => key in specs);
  const fixtures: Record<string, LegacyProjectSpecs> = {
    benchmark: base, noBattery: { ...base, hasBattery: false, batteryCount: 0 },
    sparse: { ...base, panelUnitPriceUSD: undefined, inverterUnitPriceUSD: undefined, batteryUnitPriceUSD: undefined, batteryDOD: undefined, panelWeightKilos: undefined, inverterCount: undefined, batteryCount: undefined } as unknown as LegacyProjectSpecs,
    directWatt: { ...base, pricingMode: 'direct_watt', isDetailed: false },
    supplier: { ...base, selectedSupplierInfo: { panel: { supplierName: 'Dist', priceUSD: 95, supplierPriceId: 'sp1' }, battery: { supplierName: 'Dist B', priceUSD: 1800 } } },
  };
  for (const [name, specs] of Object.entries(fixtures)) {
    for (const mode of ['legacy', 'self_consumption'] as const) {
      const run = (s: LegacyProjectSpecs) => calculateFinancialSummary(BENCHMARK_PROJECT.client.province, s, BENCHMARK_PROJECT.rates, BENCHMARK_PROJECT.financials, BENCHMARK_PROJECT.monthlyConsumption, undefined, mode);
      const migrated = migrateLegacySpecs(specs);
      assert.ok(migrated.panels?.length && migrated.inverters?.length, `${name}: groups materialized`);
      assert.deepEqual(mirrorKeys(migrated), [], `${name}: no mirror after migrating`);
      assert.deepEqual(run(migrated), run(specs), `${name}/${mode}: migration keeps engine results`);
      assert.equal(migrateLegacySpecs(migrated), migrated, `${name}: migration is idempotent`);
    }
  }
  // 2. Group edits are lists only: no mirror fields are written, and the edited specs carry none.
  const single = migrateLegacySpecs(base);
  let next = normalizeEquipmentEdit(single, editEquipmentGroup(single, 'panel', { type: 'update', index: 0, patch: { count: 30, unitPriceUSD: 99 } }));
  assert.equal(next.panels![0].count, 30);
  assert.equal(next.panels![0].unitPriceUSD, 99);
  assert.deepEqual(Object.keys(editEquipmentGroup(single, 'panel', { type: 'update', index: 0, patch: { count: 30 } })), ['panels'], 'a group edit patches only its list');
  assert.deepEqual(mirrorKeys(next), []);
  next = normalizeEquipmentEdit(next, editEquipmentGroup(next, 'panel', { type: 'add', item: { id: 'p2', brandModel: 'JA 630', powerW: 630, count: 10, unitPriceUSD: 105 } }));
  assert.equal(next.panels!.length, 2);
  next = normalizeEquipmentEdit(next, editEquipmentGroup(next, 'panel', { type: 'remove', index: 0 }));
  assert.deepEqual(next.panels!.map(p => p.id), ['p2'], 'Removing the first group promotes the next one');
  assert.deepEqual(editEquipmentGroup(next, 'panel', { type: 'remove', index: 0 }), {}, 'The last group cannot be removed');
  assert.deepEqual(mirrorKeys(next), []);
  const batteryEdit = editEquipmentGroup(single, 'battery', { type: 'update', index: 0, patch: { capacityKWh: 5.12, count: 4 } });
  assert.equal(batteryEdit.batteries![0].capacityKWh, 5.12);
  assert.equal(batteryEdit.batteries![0].count, 4);
  assert.equal(batteryEdit.batteries![0].dodPct, single.batteries![0].dodPct, 'DOD y eficiencia son del grupo');
  // 3. Legacy-field patches (assistant, imports) reach the single group and never rewrite the mirror.
  const merged = normalizeEquipmentEdit(single, legacyPatch({ panelCount: 44, panelBrandModel: 'Canadian 615' }));
  assert.equal(merged.panels![0].count, 44);
  assert.equal(merged.panels![0].brandModel, 'Canadian 615');
  assert.deepEqual(mirrorKeys(merged), []);
  const legacyMerged = normalizeEquipmentEdit(base, legacyPatch({ panelCount: 44 }));
  assert.equal(legacyMerged.panels![0].count, 44);
  assert.equal(legacyMerged.inverters![0].count, 2, 'an unmigrated project migrates on its first equipment edit');
  assert.deepEqual(mirrorKeys(legacyMerged), []);
  const multi = normalizeEquipmentEdit(single, editEquipmentGroup(single, 'inverter', { type: 'add', item: { id: 'i2', brandModel: 'Lux 5K', powerKW: 5, count: 1 } }));
  const ignored = normalizeEquipmentEdit(multi, legacyPatch({ inverterCount: 9 }));
  assert.equal(ignored.inverters![0].count, multi.inverters![0].count, 'With several groups the engine reads the groups, so a legacy edit cannot silently rewrite one');
  assert.deepEqual(mirrorKeys(ignored), []);
  const untouched = normalizeEquipmentEdit(single, { pricePerWattUSD: 1.2 });
  assert.equal(untouched.panels, single.panels, 'Edits that do not touch equipment leave the groups alone');
  // 4. Store: equipment edits migrate the active project; auto-sizing keeps working on the migrated group.
  const { useSimulationStore } = await import('../store/useSimulationStore');
  const store = () => useSimulationStore.getState();
  store().createNewProject({ name: 'Grupos', province: 'Santiago', distributor: 'EDENORTE', tariffCode: 'BTS2' });
  assert.ok(store().getActiveProject().specs.panels?.length, 'A new project is born with groups and no mirror');
  assert.deepEqual(mirrorKeys(store().getActiveProject().specs), []);
  store().updateSpecs(legacyPatch({ panelBrandModel: 'Canadian 615', panelPowerW: 615 }));
  let specs = store().getActiveProject().specs;
  assert.equal(specs.panels?.length, 1);
  assert.equal(specs.panels![0].brandModel, 'Canadian 615');
  assert.equal(specs.panels![0].powerW, 615);
  store().updateSpecs({ autoCalculatePanels: true });
  store().updateAllMonthlyConsumption(2500);
  specs = store().getActiveProject().specs;
  assert.deepEqual(mirrorKeys(specs), [], 'Auto-sizing writes the group only');
  const summary = store().getFinancialSummary();
  assert.equal(summary.systemCapacityKWp, Math.round(specs.panels![0].count * 615 / 10) / 100, 'The engine sizes the system from the auto-sized group');
  // 5. Loading migrates legacy projects once: groups only, same results, idempotent.
  const { hydrateSimulationStore } = await import('../store/persistence/hydrateSimulationStore');
  const legacyProject = { ...structuredClone(BENCHMARK_PROJECT), specs: { ...BENCHMARK_LEGACY_SPECS }, id: 'legacy-synced', version: 7, baseVersion: 7, syncStatus: 'synced' as const };
  delete legacyProject.financials.customITBISSavedUSD; // hydration already strips stale overrides; this case isolates equipment
  const persisted: any = { ...store(), projects: [structuredClone(legacyProject)] };
  hydrateSimulationStore(persisted);
  assert.deepEqual(persisted.projects[0].specs, migrateLegacySpecs(legacyProject.specs), 'Hydration migrates the equipment to groups');
  assert.deepEqual(mirrorKeys(persisted.projects[0].specs), []);
  assert.equal(persisted.projects[0].version, 7, 'Hydration does not touch sync metadata');
  const hydrated = persisted.projects[0];
  hydrateSimulationStore(persisted);
  assert.equal(persisted.projects[0], hydrated, 'A second hydration changes nothing');
  // 6. Regressions reported in review (PR #16).
  const { calculateRecommendedPanelCount } = await import('../engine/solarEngine');
  const fresh = (name: string) => {
    store().createNewProject({ name, province: 'Santiago', distributor: 'EDENORTE', tariffCode: 'BTS2' });
    store().updateSpecs({ autoCalculatePanels: true });
    store().updateAllMonthlyConsumption(2500);
    return store().getActiveProject();
  };
  const recommendedFor = (powerW: number) => {
    const p = store().getActiveProject();
    return calculateRecommendedPanelCount(p.client.province, p.monthlyConsumption, powerW, p.rates.targetCoveragePct ?? 95, p.specs.systemLosses ?? 25, p.client.customMonthlyHSP).recommendedPanelCount;
  };
  // 6a. Changing the panel model on a legacy auto-sized project keeps the recommendation.
  fresh('Auto legado');
  store().updateSpecs(legacyPatch({ panelBrandModel: 'Panel 400', panelPowerW: 400 }));
  specs = store().getActiveProject().specs;
  assert.equal(specs.autoCalculatePanels, true);
  assert.equal(specs.panels![0].count, recommendedFor(400), 'Legacy auto-sizing recomputes for the new wattage');
  // 6b. Editing the primary group's wattage is not a manual quantity override.
  store().updateSpecs(editEquipmentGroup(store().getActiveProject().specs, 'panel', { type: 'update', index: 0, patch: { powerW: 600 } }));
  specs = store().getActiveProject().specs;
  assert.equal(specs.autoCalculatePanels, true, 'A wattage edit keeps automatic sizing on');
  assert.equal(specs.panels![0].count, recommendedFor(600));
  assert.deepEqual(Object.keys(editEquipmentGroup(specs, 'panel', { type: 'update', index: 0, patch: { brandModel: 'Otro' } })).sort(), ['panels'], 'Only the list is patched');
  // 6c. A new supplier selection reaches the group; clearing it also clears the group.
  store().updateSpecs(legacyPatch({ panelUnitPriceUSD: 100, selectedSupplierInfo: { panel: { supplierName: 'Viejo', priceUSD: 100, supplierPriceId: 'old' } } }));
  store().updateSpecs(legacyPatch({ panelUnitPriceUSD: 80, selectedSupplierInfo: { panel: { supplierName: 'Nuevo', priceUSD: 80, supplierPriceId: 'new' } } }));
  specs = store().getActiveProject().specs;
  assert.equal('selectedSupplierInfo' in specs, false, 'The supplier lives in the group');
  assert.equal(specs.panels![0].selectedSupplierInfo?.supplierPriceId, 'new');
  assert.equal(specs.panels![0].unitPriceUSD, 80);
  store().updateSpecs(legacyPatch({ selectedSupplierInfo: {} }));
  specs = store().getActiveProject().specs;
  assert.equal(specs.panels![0].selectedSupplierInfo, undefined, 'A cleared supplier is cleared in the group');
  // 7. Catalog identity: groups remember the catalog item they came from (datasheets, previews, audits).
  {
    const { resolveGroupCatalogItem, selectCatalogEquipment } = await import('../utils/equipmentGroups');
    const entry = (id: string, displayName: string, type: 'panel' | 'inverter' | 'battery' = 'panel', extra: Record<string, unknown> = {}) =>
      ({ id, displayName, type, brand: 'QA', modelSeries: 'QA', createdAt: '2026-10-21', updatedAt: '2026-10-21', ...extra }) as any;
    const catalog = [entry('cat-a', 'QA 600', 'panel', { powerW: 600 }), entry('cat-b', 'QA 620', 'panel', { powerW: 620 }), entry('cat-b2', 'QA 620', 'panel'),
      entry('cat-i', 'QA 8K', 'inverter', { powerKW: 8 }), entry('cat-bat', 'QA 16 kWh', 'battery', { capacityKWh: 16 })];
    assert.equal(resolveGroupCatalogItem({ id: 'g', catalogItemId: 'cat-a', brandModel: 'Nombre editado' }, 'panel', catalog)?.id, 'cat-a', 'catalogItemId wins over the name');
    assert.equal(resolveGroupCatalogItem({ id: 'cat-i', brandModel: 'Otro nombre' }, 'inverter', catalog)?.id, 'cat-i', 'AI proposals use the catalog id as group id');
    assert.equal(resolveGroupCatalogItem({ id: 'g', brandModel: 'QA 600' }, 'panel', catalog)?.id, 'cat-a', 'Unique exact name');
    assert.equal(resolveGroupCatalogItem({ id: 'g', brandModel: 'QA 620' }, 'panel', catalog), null, 'Ambiguous names are never guessed');
    assert.equal(resolveGroupCatalogItem({ id: 'g', brandModel: 'QA 8K' }, 'panel', catalog), null, 'Type must match');
    assert.equal(resolveGroupCatalogItem({ id: 'g', catalogItemId: 'cat-i', brandModel: 'QA 600' }, 'panel', catalog)?.id, 'cat-a', 'A catalog id of another type is ignored');
    assert.equal(resolveGroupCatalogItem({ id: 'g', catalogItemId: 'deleted', brandModel: 'QA 600' }, 'panel', catalog)?.id, 'cat-a', 'A removed catalog item falls back to the name');
    // Selecting on an unmigrated project migrates it (first edit) and records the catalog id.
    const legacy = structuredClone(BENCHMARK_LEGACY_SPECS);
    const patch = selectCatalogEquipment(legacy, 'panel', 0, catalog[0], { unitPriceUSD: 91 });
    assert.equal(patch.panels?.[0].catalogItemId, 'cat-a');
    assert.equal(patch.panels?.[0].brandModel, 'QA 600');
    assert.equal(patch.panels?.[0].powerW, 600);
    assert.equal(patch.panels?.[0].count, BENCHMARK_LEGACY_SPECS.panelCount, 'Quantity is kept');
    assert.equal(patch.panels?.[0].unitPriceUSD, 91, 'Extra fields go to the group');
    assert.deepEqual(mirrorKeys(patch), [], 'A selection never writes the mirror');
    const grouped = migrateLegacySpecs(legacy);
    const second = normalizeEquipmentEdit(grouped, editEquipmentGroup(grouped, 'inverter', { type: 'add', item: { id: 'i2', brandModel: 'Viejo', powerKW: 3, count: 1 } }));
    const detailed = selectCatalogEquipment(second, 'inverter', 1, catalog[3]);
    assert.equal(detailed.inverters?.[1].catalogItemId, 'cat-i');
    assert.equal(detailed.inverters?.[1].powerKW, 8);
    assert.deepEqual(mirrorKeys(detailed), [], 'A secondary group never touches the mirror');
    const noBattery = { ...grouped, hasBattery: false, batteries: [] };
    const battery = selectCatalogEquipment(noBattery, 'battery', 0, catalog[4], { count: 1 });
    assert.equal(battery.batteries?.length, 1, 'Selecting into an empty battery list adds the group');
    assert.equal(battery.batteries?.[0].catalogItemId, 'cat-bat');
    assert.equal(battery.batteries?.[0].capacityKWh, 16);
    const missing = selectCatalogEquipment(legacy, 'panel', 0, entry('cat-z', 'Sin potencia'));
    assert.equal(missing.panels?.[0].powerW, grouped.panels![0].powerW, 'A catalog item without magnitude keeps the current one');
    // Store: a model change on an auto-sized project is still not a manual quantity override.
    fresh('Catálogo auto');
    store().updateSpecs(selectCatalogEquipment(store().getActiveProject().specs, 'panel', 0, entry('cat-400', 'Panel 400', 'panel', { powerW: 400 })));
    specs = store().getActiveProject().specs;
    assert.equal(specs.autoCalculatePanels, true);
    assert.equal(specs.panels![0].catalogItemId, 'cat-400');
    assert.equal(specs.panels![0].count, recommendedFor(400));
    // Supplier price application records the catalog item on the primary group.
    fresh('Precio proveedor');
    const offer = { id: 'sp-a', supplierName: 'Dist QA', priceUSD: 88, updatedAt: '2026-10-21' };
    store().applySupplierPriceToProject('panel', offer, entry('cat-sp', 'QA Proveedor 610', 'panel', { powerW: 610, supplierPrices: [offer] }));
    specs = store().getActiveProject().specs;
    assert.equal(specs.panels?.[0].catalogItemId, 'cat-sp', 'Unmigrated projects migrate on this first equipment edit');
    assert.equal(specs.panels?.[0].brandModel, 'QA Proveedor 610');
    assert.equal(specs.panels?.[0].unitPriceUSD, 88);
    assert.deepEqual(mirrorKeys(specs), []);
    assert.equal(specs.panels?.[0].selectedSupplierInfo?.supplierPriceId, 'sp-a');
  }
});

await section('LegacyMirrorBoundaries', async () => {
  /**
   * Release 2.7.1 (AGENTS.md: el espejo heredado nunca se escribe): una instantánea anterior a 2.7.1 (historial local
   * o del servidor) puede traer el espejo. Ninguna ruta posterior lo conserva ni lo devuelve a la API: ni una edición
   * que solo toca un parámetro de sistema, ni lo que baja del servidor, ni lo que sube.
   */
  const mirror = (specs: object) => [...LEGACY_MIRROR_FIELDS, 'selectedSupplierInfo'].filter((key) => key in specs);
  const serverUrl = 'https://legacy-mirror.invalid';
  const user = { id: 'owner', name: 'QA', email: 'qa@example.invalid', role: 'ADMIN' as const, organizationId: 'qa-org' };
  const withMirror = (id: string, extra: Partial<LegacyProjectSpecs> = {}): ProjectSimulation => {
    const project = structuredClone(BENCHMARK_PROJECT);
    project.id = id;
    project.status = 'Draft';
    project.organizationId = user.organizationId;
    project.syncServerUrl = serverUrl;
    project.version = 1;
    project.baseVersion = 1;
    project.syncStatus = 'synced';
    // Lo que escribía 2.7.0: grupos Y espejo del primero (o solo el espejo, como 2.6.x).
    project.specs = { ...project.specs, ...BENCHMARK_LEGACY_SPECS, ...extra };
    return project;
  };
  const original = store.getState();
  const originalFetch = globalThis.fetch;
  const active = () => store.getState().projects.find((p) => p.id === store.getState().activeProjectId)!;
  const json = (value: unknown, status = 200) => Response.json(value, { status });
  const offline = () => ({ ...store.getState().syncSettings, currentUser: null, authToken: null, autoSyncEnabled: false });
  try {
    // 1. applyLegacyEquipmentPatch: un parche sin campos de equipo también normaliza lo que ya traía la propuesta.
    {
      const current = withMirror('patch').specs;
      assert.ok(mirror(current).length > 0, 'la prueba parte de specs con espejo');
      const next = applyLegacyEquipmentPatch(current, { annualDegradation: 0.4 });
      assert.deepEqual(mirror(next), [], 'editar un parámetro de sistema no conserva el espejo');
      assert.equal(next.annualDegradation, 0.4);
      assert.equal(readEquipment(next).panels[0].count, readEquipment(current).panels[0].count, 'migrar no cambia los equipos');
    }
    // 2. Restaurar una versión con espejo y editar un parámetro de sistema (el escenario del hallazgo).
    {
      const project = withMirror('restore-then-edit');
      const saved = withMirror('restore-then-edit');
      assert.ok(mirror(saved.specs).length > 0, 'la versión guardada trae espejo');
      const restored = restoreProjectContent({ ...project, specs: { ...project.specs, annualDegradation: 0.9 } }, saved, offline());
      store.setState({ projects: [restored], activeProjectId: project.id, syncSettings: offline() });
      store.getState().updateSpecs({ annualDegradation: 0.4 });
      assert.deepEqual(mirror(active().specs), [], 'restaurar y editar un parámetro no deja espejo');
    }
    // 3. Un proyecto que ya está en el almacén con espejo (p. ej. bajado antes de migrar) se limpia con la primera edición.
    {
      const project = withMirror('in-store');
      store.setState({ projects: [project], activeProjectId: project.id, syncSettings: offline() });
      store.getState().updateSpecs({ systemLosses: 12 });
      assert.deepEqual(mirror(active().specs), []);
      assert.equal(active().specs.systemLosses, 12);
    }
    // 4. Sincronización: lo que baja del servidor (p. ej. tras restaurar una versión anterior a 2.7.1 en el historial del servidor)
    // y lo que sube nunca llevan espejo.
    {
      let remote = withMirror('server-restored');
      const pushed: ProjectSimulation[] = [];
      globalThis.fetch = async (input, init) => {
        const url = String(input);
        assert.ok(url.startsWith(serverUrl), 'Only synthetic transport');
        if (url.endsWith('/api/folders')) return json({ success: true, folders: [], deletedIds: [] });
        if (url.includes('/api/clients')) return json({ success: true, clients: [], deletedIds: [] });
        if (new URL(url).pathname.endsWith('/api/sync/pull')) return json({ success: true, projects: [remote], deletedIds: [] });
        if (new URL(url).pathname.endsWith('/api/sync/push')) {
          const submitted = JSON.parse(String(init?.body)).projects[0] as ProjectSimulation;
          pushed.push(submitted);
          remote = { ...submitted, version: remote.version! + 1, baseVersion: remote.version! + 1, syncStatus: 'synced' };
          return json({ success: true, results: [{ id: remote.id, status: 'updated', version: remote.version, project: remote }] });
        }
        throw new Error(`Unexpected request: ${url}`);
      };
      store.setState({ projects: [], folders: [], folderChanges: {}, folderDeletionQueue: [], projectConflicts: {}, activeProjectId: '',
        syncEquipmentWithServer: async () => ({ success: true, message: 'Synthetic' }), syncOrganizationCompanyProfile: async () => ({ success: true }) });
      store.getState().setSyncSettings({ serverUrl, currentUser: user, authToken: 'synthetic', autoSyncEnabled: false, lastSyncTimestamp: null });
      assert.equal((await store.getState().syncProjectsWithServer()).success, true);
      const downloaded = store.getState().projects.find((p) => p.id === 'server-restored')!;
      assert.deepEqual(mirror(downloaded.specs), [], 'lo que baja del servidor entra al almacén sin espejo');
      assert.equal(readEquipment(downloaded.specs).panels[0].count, 38, 'migrar no cambia los equipos');
      // El usuario edita un parámetro de sistema y sube: el cuerpo de la petición no lleva espejo.
      store.setState({ activeProjectId: 'server-restored' });
      store.getState().updateSpecs({ annualDegradation: 0.4 });
      assert.equal((await store.getState().syncProjectsWithServer()).success, true);
      assert.equal(pushed.length, 1, 'la edición se subió');
      assert.deepEqual(mirror(pushed[0].specs), [], 'el cuerpo de la subida no lleva espejo');
      assert.equal(pushed[0].specs.annualDegradation, 0.4);
      // Capa final: aunque el almacén tuviera espejo, la serialización de la subida lo migra antes de enviarlo.
      const dirty = { ...withMirror('dirty-store'), syncStatus: 'pending' as const };
      store.setState({ projects: [...store.getState().projects, dirty] });
      remote = { ...withMirror('other-remote'), syncStatus: 'synced' }; // el servidor aún no conoce el proyecto pendiente
      assert.equal((await store.getState().syncProjectsWithServer()).success, true);
      const body = pushed.find((p) => p.id === 'dirty-store')!;
      assert.ok(body, 'el proyecto pendiente se subió');
      assert.deepEqual(mirror(body.specs), [], 'la subida nunca envía el espejo');
      assert.equal(readEquipment(body.specs).panels[0].count, 38);
    }
  } finally {
    globalThis.fetch = originalFetch;
    store.setState(original, true);
  }
});

finish();
