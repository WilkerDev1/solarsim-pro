import type { EnergyCalculationMode } from '../../shared/applicationFeatures';
import { resolveAnnualDegradation, resolveAssumptions, type ResolvedAssumptions } from '../../shared/assumptions';
import { DEFAULT_PRICE_PER_WATT_USD, resolvePricePerWattUSD, resolveSaleMarginMultiplier } from '../../shared/projectDefaults';
import { ITBIS_RATE, LEY5707_CREDIT_RATE, LEY5707_CREDIT_YEARS, appliesItemMargin, customItemsTaxBreakdown, isItemItbisExonerated } from '../../shared/financialRules';
import { SystemSpecs, UtilityRates, FinancialParams, FinancialSummaryResult, CashFlowYear, CostMatrixSummary, CostMatrixItem, CustomQuotationItem, CustomQuotationDiscount, ProjectSimulation } from '../types';
import { calculateDCCapacityKWp, calculateMonthlySolarProduction, type BlockBillingInput, type GridUseChargeInput } from './solarEngine';
import { proposalBillingTariff, type BillingTariff, type TariffBillingRatesInput } from '../../shared/tariffBilling';
import {
  getProjectPanels,
  getProjectInverters,
  getProjectBatteries,
  calculateTotalDCCapacityKWp,
} from '../utils/equipmentSpecsUtils';
import { batteryAutonomyHours, batteryBank, readEquipment } from '../../shared/equipment';
import { exportsToGrid, resolveGridConnection, type GridConnectionMode } from '../../shared/gridConnection';
import { hasSavingsComparison, resolveSavingsBasis, savingsValuationCostPerKWh } from '../../shared/offGridSupply';

/**
 * Calculates internal cost matrix, sale price multiplier, and net profit matching Excel spreadsheet.
 */
export function calculateCostMatrixSummary(
  specs: SystemSpecs,
  dcCapacityKWp: number,
  customItems?: CustomQuotationItem[],
  customDiscounts?: CustomQuotationDiscount[],
  rates?: Pick<UtilityRates, 'usdExchangeRate'>
): CostMatrixSummary {
  // Cambio, margen y mano de obra salen de los supuestos efectivos (ADR 0003).
  const assumptions = resolveAssumptions({ specs, rates });
  const rate = assumptions.dopExchangeRate;
  const margin = assumptions.saleMarginMultiplier;

  const panels = getProjectPanels(specs);
  const inverters = getProjectInverters(specs);
  const batteries = getProjectBatteries(specs);

  const realDCKWp = dcCapacityKWp > 0 ? dcCapacityKWp : calculateTotalDCCapacityKWp(specs);

  // Row 1..N: Panels
  let panelTotalUSD = 0;
  let panelTotalDOP = 0;
  const panelItbisDOP = 0;
  const panelItbisUSD = 0;

  const panelItems: CostMatrixItem[] = panels.map((p) => {
    const qty = p.count || 0;
    const unitUSD = p.unitPriceUSD ?? 0; // un proyecto sin grupos ya trae el precio por defecto (readEquipment)
    const itemTotalUSD = qty * unitUSD;
    const itemTotalDOP = itemTotalUSD * rate;
    const itemKilos = Math.round((((p.powerW || 620) * qty) / 1000) * 1000) / 1000;
    panelTotalUSD += itemTotalUSD;
    panelTotalDOP += itemTotalDOP;

    return {
      name: p.brandModel || 'Panel JA Solar 620 watts.',
      kilos: itemKilos,
      quantity: qty,
      unitPriceUSD: unitUSD,
      unitPriceDOP: unitUSD * rate,
      totalPriceDOP: itemTotalDOP,
      totalPriceUSD: itemTotalUSD,
      itbisDOP: 0,
      itbisUSD: 0,
    };
  });

  // Row N+1..M: Inverters
  let inverterTotalUSD = 0;
  let inverterTotalDOP = 0;
  const inverterItbisDOP = 0;
  const inverterItbisUSD = 0;

  const inverterItems: CostMatrixItem[] = inverters.map((inv) => {
    const qty = inv.count !== undefined ? inv.count : 1;
    const unitUSD = inv.unitPriceUSD ?? 0;
    const itemTotalUSD = qty * unitUSD;
    const itemTotalDOP = itemTotalUSD * rate;
    const itemKilos = inv.powerKW || inv.weightKilos || 12;
    inverterTotalUSD += itemTotalUSD;
    inverterTotalDOP += itemTotalDOP;

    return {
      name: inv.brandModel || 'Inversor Lux Power de 12 kwp',
      kilos: itemKilos,
      quantity: qty,
      unitPriceUSD: unitUSD,
      unitPriceDOP: unitUSD * rate,
      totalPriceDOP: itemTotalDOP,
      totalPriceUSD: itemTotalUSD,
      itbisDOP: 0,
      itbisUSD: 0,
    };
  });

  // Row M+1..K: Batteries
  let batteryTotalUSD = 0;
  let batteryTotalDOP = 0;
  let batteryItbisDOP = 0;
  let batteryItbisUSD = 0;

  const batteryItems: CostMatrixItem[] = specs.hasBattery
    ? batteries.map((b) => {
        const qty = b.count !== undefined ? b.count : 1;
        const unitUSD = b.unitPriceUSD ?? 0;
        const itemTotalUSD = qty * unitUSD;
        const itemTotalDOP = itemTotalUSD * rate;
        const itemItbisDOP = itemTotalDOP * ITBIS_RATE; // 18% ITBIS
        const itemItbisUSD = itemItbisDOP / rate;
        const itemKilos = b.capacityKWh ? Math.round(b.capacityKWh * qty * 100) / 100 : (b.weightKilos || 32);

        batteryTotalUSD += itemTotalUSD;
        batteryTotalDOP += itemTotalDOP;
        batteryItbisDOP += itemItbisDOP;
        batteryItbisUSD += itemItbisUSD;

        return {
          name: b.brandModel || 'Bateria Hinaess 16.0 kwh',
          kilos: itemKilos,
          quantity: qty,
          unitPriceUSD: unitUSD,
          unitPriceDOP: unitUSD * rate,
          totalPriceDOP: itemTotalDOP,
          totalPriceUSD: itemTotalUSD,
          itbisDOP: itemItbisDOP,
          itbisUSD: itemItbisUSD,
        };
      })
    : [];

  // Row Final: Installation & Materials
  const installationKilos = 1;
  const installationQty = Math.round(realDCKWp * 1000) / 1000;
  const installationUnitUSD = assumptions.installationUsdPerKwp;

  const installTotalUSD = installationQty * installationUnitUSD;
  const installTotalDOP = installTotalUSD * rate;
  const installItbisDOP = installTotalDOP * ITBIS_RATE; // 18% ITBIS
  const installItbisUSD = installItbisDOP / rate;

  const installItem: CostMatrixItem = {
    name: 'Mano de obra y materiales',
    kilos: installationKilos,
    quantity: installationQty,
    unitPriceUSD: installationUnitUSD,
    unitPriceDOP: installationUnitUSD * rate,
    totalPriceDOP: installTotalDOP,
    totalPriceUSD: installTotalUSD,
    itbisDOP: installItbisDOP,
    itbisUSD: installItbisUSD,
  };

  // Row Additional: Custom Items & Materials (Otros ítems y materiales)
  let customItemsNetUSD = 0;
  let customItemsNetDOP = 0;
  let customItemsItbisUSD = 0;
  let customItemsItbisDOP = 0;

  const customMatrixItems: CostMatrixItem[] = (customItems || []).map((cItem, cIdx) => {
    const qty = cItem.quantity || 1;
    const unitUSD = cItem.unitPriceUSD || 0;
    const itemTotalUSD = qty * unitUSD;
    const itemTotalDOP = itemTotalUSD * rate;
    const isExonerated = isItemItbisExonerated(cItem);
    const itemItbisDOP = isExonerated ? 0 : itemTotalDOP * ITBIS_RATE;
    const itemItbisUSD = isExonerated ? 0 : itemTotalUSD * ITBIS_RATE;

    customItemsNetUSD += itemTotalUSD;
    customItemsNetDOP += itemTotalDOP;
    customItemsItbisUSD += itemItbisUSD;
    customItemsItbisDOP += itemItbisDOP;

    return {
      name: cItem.description || `Ítem Adicional #${cIdx + 1}`,
      kilos: 1,
      quantity: qty,
      unitPriceUSD: unitUSD,
      unitPriceDOP: unitUSD * rate,
      totalPriceDOP: itemTotalDOP,
      totalPriceUSD: itemTotalUSD,
      itbisDOP: itemItbisDOP,
      itbisUSD: itemItbisUSD,
    };
  });

  const items: CostMatrixItem[] = [
    ...panelItems,
    ...inverterItems,
    ...batteryItems,
    installItem,
    ...customMatrixItems,
  ];

  // Base Totals (Paneles, Inversores, Baterías, Instalación sin ítems adicionales)
  const basePrecioNetoDOP = panelTotalDOP + inverterTotalDOP + batteryTotalDOP + installTotalDOP;
  const basePrecioNetoUSD = basePrecioNetoDOP / rate;

  const baseItbisDOP = panelItbisDOP + inverterItbisDOP + batteryItbisDOP + installItbisDOP;
  const baseItbisUSD = baseItbisDOP / rate;

  const baseTotalNetoDOP = basePrecioNetoDOP + baseItbisDOP;
  const baseTotalNetoUSD = baseTotalNetoDOP / rate;

  const basePorcentajeVentaDOP = baseTotalNetoDOP * margin;
  const basePorcentajeVentaUSD = baseTotalNetoUSD * margin;

  const baseGananciaDOP = basePorcentajeVentaDOP - baseTotalNetoDOP;
  const baseGananciaUSD = basePorcentajeVentaUSD - baseTotalNetoUSD;

  // Combined Totals (Including Custom Items)
  const precioNetoDOP = basePrecioNetoDOP + customItemsNetDOP;
  const precioNetoUSD = precioNetoDOP / rate;

  const itbisDOP = baseItbisDOP + customItemsItbisDOP;
  const itbisUSD = itbisDOP / rate;

  const totalNetoDOP = precioNetoDOP + itbisDOP;
  const totalNetoUSD = totalNetoDOP / rate;

  // Calculate custom items contribution to projected sale price based on applyMargin
  let customItemsVentaUSD = 0;
  for (const cItem of customItems || []) {
    const qty = cItem.quantity || 1;
    const unitUSD = cItem.unitPriceUSD || 0;
    const itemTotalUSD = qty * unitUSD;
    const isExonerated = isItemItbisExonerated(cItem);
    const itemItbisUSD = isExonerated ? 0 : itemTotalUSD * ITBIS_RATE;
    const itemCostWithTaxUSD = itemTotalUSD + itemItbisUSD;
    const itemMultiplier = appliesItemMargin(cItem) ? margin : 1.0;
    customItemsVentaUSD += itemCostWithTaxUSD * itemMultiplier;
  }
  const customItemsVentaDOP = customItemsVentaUSD * rate;

  const listPorcentajeVentaUSD = Math.round((basePorcentajeVentaUSD + customItemsVentaUSD) * 100) / 100;
  const listPorcentajeVentaDOP = Math.round(listPorcentajeVentaUSD * rate * 100) / 100;

  // Process commercial discounts
  let totalDiscountUSD = 0;
  for (const disc of customDiscounts || []) {
    let amt = 0;
    if (disc.type === 'percentage') {
      const pct = Math.max(0, Math.min(100, disc.value || 0));
      amt = listPorcentajeVentaUSD * (pct / 100);
    } else {
      amt = Math.max(0, disc.value || 0);
    }
    totalDiscountUSD += amt;
  }
  totalDiscountUSD = Math.min(listPorcentajeVentaUSD, Math.round(totalDiscountUSD * 100) / 100);
  const totalDiscountDOP = Math.round(totalDiscountUSD * rate * 100) / 100;

  const porcentajeVentaUSD = Math.max(0, Math.round((listPorcentajeVentaUSD - totalDiscountUSD) * 100) / 100);
  const porcentajeVentaDOP = Math.round(porcentajeVentaUSD * rate * 100) / 100;

  // Solar Only Subtotal (Paneles + Inversores + Instalación sin Baterías)
  const solarOnlyNetDOP = panelTotalDOP + inverterTotalDOP + installTotalDOP;
  const solarOnlyItbisDOP = panelItbisDOP + inverterItbisDOP + installItbisDOP;
  const solarOnlyTotalNetDOP = solarOnlyNetDOP + solarOnlyItbisDOP;
  const solarOnlyTotalNetUSD = solarOnlyTotalNetDOP / rate;
  const solarOnlyVentaDOP = solarOnlyTotalNetDOP * margin;
  const solarOnlyVentaUSD = solarOnlyTotalNetUSD * margin;

  // «Precio kilos costo / ventas»: por kWp DC y por W, en USD y RD$, sobre la misma base. Sin potencia, 0 (no el total).
  // Antes el costo en RD$ dividía entre kWp × 800 (1000 / 1.25, el margen de fábrica fijo): no era por kWp ni por W.
  const perKWp = (amount: number) => (dcCapacityKWp > 0 ? amount / dcCapacityKWp : 0);
  const precioKilosCostoDOP = perKWp(totalNetoDOP);
  const precioKilosCostoUSD = perKWp(totalNetoUSD);

  const precioKilosVentasDOP = perKWp(porcentajeVentaDOP);
  const precioKilosVentasUSD = perKWp(porcentajeVentaUSD);

  // Ganancia neta del proyecto: Diferencia entre Porcentaje Venta Real y Costo Total Neto (fórmula de referencia Excel)
  const gananciaDOP = porcentajeVentaDOP - totalNetoDOP;
  const gananciaUSD = porcentajeVentaUSD - totalNetoUSD;

  const costPerWattUSD = precioKilosCostoUSD / 1000;
  const costPerWattDOP = precioKilosCostoDOP / 1000;
  const salePricePerWattUSD = precioKilosVentasUSD / 1000;
  const solarSalePricePerWattUSD = dcCapacityKWp > 0 ? Math.round((solarOnlyVentaUSD / (dcCapacityKWp * 1000)) * 100) / 100 : DEFAULT_PRICE_PER_WATT_USD;

  const marginOnSalePct = porcentajeVentaUSD > 0 ? Math.round((gananciaUSD / porcentajeVentaUSD) * 10000) / 100 : 0;
  const markupOnCostPct = totalNetoUSD > 0 ? Math.round((gananciaUSD / totalNetoUSD) * 10000) / 100 : 0;

  // Equipment vs Labor Breakdown for Ley 57-07
  const equipmentCostUSD = panelTotalUSD + inverterTotalUSD + batteryTotalUSD;
  const equipmentTotalUSD = (panelTotalDOP + inverterTotalDOP + batteryTotalDOP + batteryItbisDOP) / rate;
  const equipmentVentaUSD = equipmentTotalUSD * margin;

  const laborCostUSD = installTotalUSD;
  const laborTotalUSD = (installTotalDOP + installItbisDOP) / rate;
  const laborVentaUSD = laborTotalUSD * margin;

  return {
    dopExchangeRate: rate,
    saleMarginMultiplier: margin,
    items,
    precioNetoDOP,
    precioNetoUSD,
    itbisDOP,
    itbisUSD,
    totalNetoDOP,
    totalNetoUSD,
    listPorcentajeVentaUSD,
    listPorcentajeVentaDOP,
    totalDiscountUSD,
    totalDiscountDOP,
    porcentajeVentaDOP,
    porcentajeVentaUSD,
    solarOnlyVentaUSD,
    precioKilosCostoDOP,
    precioKilosCostoUSD,
    precioKilosVentasDOP,
    precioKilosVentasUSD,
    gananciaDOP,
    gananciaUSD,
    marginOnSalePct,
    markupOnCostPct,
    costPerWattUSD,
    costPerWattDOP,
    salePricePerWattUSD,
    salePerWattUSD: salePricePerWattUSD,
    salePerWattDOP: precioKilosVentasDOP / 1000,
    solarSalePricePerWattUSD,
    equipmentCostUSD,
    equipmentTotalUSD,
    equipmentVentaUSD,
    laborCostUSD,
    laborTotalUSD,
    laborVentaUSD,
    basePrecioNetoUSD,
    basePrecioNetoDOP,
    baseItbisUSD,
    baseItbisDOP,
    baseTotalNetoUSD,
    baseTotalNetoDOP,
    basePorcentajeVentaUSD,
    basePorcentajeVentaDOP,
    baseGananciaUSD,
    baseGananciaDOP,
    customItemsNetUSD,
    customItemsNetDOP,
    customItemsItbisUSD,
    customItemsItbisDOP,
  };
}

/**
 * Internal Rate of Return (IRR / TIR): la tasa con VAN = 0 más cercana a 0 %, buscada desde 0 % hacia arriba (VAN(0) > 0)
 * o hacia abajo (VAN(0) < 0) en pasos de 1 punto hasta 1000 % / −99 %, y refinada por bisección. Empezar en 0 % (y no
 * en un extremo) evita que un flujo final negativo, p. ej. el reemplazo de baterías, domine el VAN cerca de −99 %.
 * Sin cambio de signo en el rango (un sistema cuyo ahorro es negativo) la TIR no existe: `undefined`, nunca el valor sin
 * converger de un método iterativo (antes salían 12 206 % o 60 223 %).
 */
export function calculateIRR(initialInvestment: number, cashFlows: number[]): number | undefined {
  if (!(initialInvestment > 0) && cashFlows.every((cf) => cf === 0)) return undefined;
  const npvAt = (rate: number) => cashFlows.reduce((npv, cf, t) => npv + cf / Math.pow(1 + rate, t + 1), -initialInvestment);
  const npv0 = npvAt(0);
  if (!Number.isFinite(npv0)) return undefined;
  if (npv0 === 0) return 0;
  const step = npv0 > 0 ? 0.01 : -0.01;
  const limit = npv0 > 0 ? 10 : -0.99;
  let low = 0;
  let npvLow = npv0;
  for (let rate = step; npv0 > 0 ? rate <= limit + 1e-12 : rate >= limit - 1e-12; rate += step) {
    const bounded = npv0 > 0 ? Math.min(rate, limit) : Math.max(rate, limit);
    const npv = npvAt(bounded);
    if (!Number.isFinite(npv)) return undefined;
    if (npv === 0) return Math.round(bounded * 10000) / 100;
    if (Math.sign(npv) !== Math.sign(npvLow)) {
      let a = low, b = bounded, fa = npvLow;
      for (let iter = 0; iter < 200 && Math.abs(b - a) > 1e-12; iter++) {
        const mid = (a + b) / 2;
        const fm = npvAt(mid);
        if (fm === 0) { a = b = mid; break; }
        if (Math.sign(fm) === Math.sign(fa)) { a = mid; fa = fm; } else { b = mid; }
      }
      return Math.round(((a + b) / 2) * 10000) / 100;
    }
    low = bounded;
    npvLow = npv;
  }
  return undefined;
}

/**
 * Calculates complete financial and regulatory proposal model.
 */
/**
 * Annual production degradation (%) used by the 25-year cash flow. La regla vive en `shared/assumptions.ts`
 * (modo detallado: la configurada; modo simple: la ponderada de los grupos de paneles, luego la configurada, luego el default).
 */
export const resolveAnnualDegradationPct = (specs: SystemSpecs): number => resolveAnnualDegradation(specs);

/**
 * Regla única del precio directo ($/W): el modo explícito, o una propuesta Simple sin `pricingMode` (lo heredado: un .json
 * importado, una pasada a «Catálogo» antes de que se escribiera el modo, un borrador de IA antiguo). En ese modo el precio
 * base no depende del costo de los equipos. La usan el motor y `proposalCompleteness`.
 */
export const isDirectWattPricing = (specs: Pick<SystemSpecs, 'pricingMode' | 'isDetailed'>): boolean =>
  specs.pricingMode === 'direct_watt' || (!specs.isDetailed && specs.pricingMode !== 'cost_matrix');

export function calculateFinancialSummary(
  provinceName: string,
  specs: SystemSpecs,
  rates: UtilityRates,
  financials: FinancialParams,
  monthlyConsumptionKWh: number[],
  customMonthlyHSP?: number[],
  calculationMode: EnergyCalculationMode = 'legacy'
): FinancialSummaryResult {
  const dcCapacityKWp = calculateTotalDCCapacityKWp(specs);
  const assumptions = resolveAssumptions({ specs, rates, financials }); // supuestos efectivos (ADR 0003)

  // Custom Quotation Items calculation (Additional Equipment, Materials, and Services)
  const customItems = financials.customItems || [];
  const customDiscounts = financials.customDiscounts || [];

  // Calculate cost matrix summary including custom quotation items and discounts
  const costMatrix = calculateCostMatrixSummary(specs, dcCapacityKWp, customItems, customDiscounts, rates);

  // Pricing Mode: 'cost_matrix' (default) vs 'direct_watt' (manual $/W or $/kW base price)
  const isDirectWatt = isDirectWattPricing(specs);
  const effectivePricePerWatt = resolvePricePerWattUSD(specs, financials);

  const customItemsTotalUSD = Math.round(customItems.reduce((sum, item) => sum + ((item.quantity || 0) * (item.unitPriceUSD || 0)), 0) * 100) / 100;
  
  // ITBIS differentiation: Exonerated by Ley 57-07 vs Charged to Client
  const customItemsTaxes = customItemsTaxBreakdown(customItems, resolveSaleMarginMultiplier(costMatrix.saleMarginMultiplier > 0 ? costMatrix.saleMarginMultiplier : specs.saleMarginMultiplier));
  const customItemsSaleTotalUSD = customItemsTaxes.saleTotalUSD;
  const nonExoneratedCustomITBISUSD = customItemsTaxes.nonExoneratedITBISUSD;
  const customItemsITBISUSD = customItemsTaxes.exoneratedITBISUSD;

  // Base Gross Investment:
  // 1. If explicit custom override is set, use it.
  // 2. If direct_watt mode: Total turnkey sale price is directly (dcCapacityKWp * 1000 * effectivePricePerWatt) - all inclusive.
  // 3. If cost_matrix mode: Turnkey total sale price of base system.
  const baseGrossInvestmentUSD = financials.customCostUSD && financials.customCostUSD > 0
    ? financials.customCostUSD
    : (isDirectWatt
        ? Math.round(dcCapacityKWp * 1000 * effectivePricePerWatt * 100) / 100
        : Math.round((costMatrix.basePorcentajeVentaUSD || costMatrix.listPorcentajeVentaUSD || costMatrix.porcentajeVentaUSD || 0) * 100) / 100);

  // List Gross Investment before commercial discounts
  const listGrossInvestmentUSD = financials.customCostUSD && financials.customCostUSD > 0
    ? financials.customCostUSD
    : (isDirectWatt
        ? Math.round((baseGrossInvestmentUSD + customItemsSaleTotalUSD + nonExoneratedCustomITBISUSD) * 100) / 100
        : Math.round((costMatrix.listPorcentajeVentaUSD || costMatrix.porcentajeVentaUSD || 0) * 100) / 100);

  // Process Commercial Discounts
  let totalDiscountUSD = 0;
  let equipmentDiscountUSD = 0;
  for (const disc of customDiscounts) {
    let amt = 0;
    if (disc.type === 'percentage') {
      const pct = Math.max(0, Math.min(100, disc.value || 0));
      amt = listGrossInvestmentUSD * (pct / 100);
    } else {
      amt = Math.max(0, disc.value || 0);
    }
    amt = Math.round(amt * 100) / 100;
    totalDiscountUSD += amt;
    if (disc.target === 'equipment') {
      equipmentDiscountUSD += amt;
    }
  }
  totalDiscountUSD = Math.min(listGrossInvestmentUSD, Math.round(totalDiscountUSD * 100) / 100);
  equipmentDiscountUSD = Math.min(totalDiscountUSD, Math.round(equipmentDiscountUSD * 100) / 100);

  // If item is not exonerated, ITBIS is charged to the client in the final gross price
  const grossInvestmentUSD = financials.customCostUSD && financials.customCostUSD > 0
    ? financials.customCostUSD
    : (isDirectWatt
        ? Math.max(0, Math.round((listGrossInvestmentUSD - totalDiscountUSD) * 100) / 100)
        : Math.round(costMatrix.porcentajeVentaUSD * 100) / 100);

  const commercialPreTaxSubtotalUSD = Math.round((grossInvestmentUSD - nonExoneratedCustomITBISUSD) * 100) / 100;

  // Synchronize Cost Matrix with Direct Price in direct_watt mode
  if (isDirectWatt) {
    const soldCostUSD = Math.round((costMatrix.totalNetoUSD - (costMatrix.customItemsItbisUSD || 0)) * 100) / 100;
    costMatrix.listPorcentajeVentaUSD = listGrossInvestmentUSD;
    costMatrix.listPorcentajeVentaDOP = Math.round(listGrossInvestmentUSD * costMatrix.dopExchangeRate * 100) / 100;
    costMatrix.totalDiscountUSD = totalDiscountUSD;
    costMatrix.totalDiscountDOP = Math.round(totalDiscountUSD * costMatrix.dopExchangeRate * 100) / 100;

    if (specs.directPriceSurplusTarget === 'labor') {
      // Equipment portion stays with base margin multiplier
      const baseEquipmentVenta = Math.round((costMatrix.equipmentVentaUSD || 0) * 100) / 100;
      const surplusLaborVenta = Math.max(0, Math.round((baseGrossInvestmentUSD - baseEquipmentVenta) * 100) / 100);

      costMatrix.porcentajeVentaUSD = commercialPreTaxSubtotalUSD;
      costMatrix.porcentajeVentaDOP = Math.round(commercialPreTaxSubtotalUSD * costMatrix.dopExchangeRate * 100) / 100;
      // Ganancia sobre el costo de todo lo vendido (sistema base e ítems adicionales). La venta es antes de ITBIS (el de
      // los extras no exonerados se cobra aparte al cliente), así que el costo tampoco lleva el ITBIS de esos extras.
      costMatrix.gananciaUSD = Math.round((commercialPreTaxSubtotalUSD - soldCostUSD) * 100) / 100;
      costMatrix.gananciaDOP = Math.round(costMatrix.gananciaUSD * costMatrix.dopExchangeRate * 100) / 100;
      costMatrix.marginOnSalePct = commercialPreTaxSubtotalUSD > 0 ? Math.round((costMatrix.gananciaUSD / commercialPreTaxSubtotalUSD) * 10000) / 100 : 0;
      costMatrix.markupOnCostPct = soldCostUSD > 0 ? Math.round((costMatrix.gananciaUSD / soldCostUSD) * 10000) / 100 : 0;
      costMatrix.precioKilosVentasUSD = dcCapacityKWp > 0 ? Math.round((commercialPreTaxSubtotalUSD / dcCapacityKWp) * 100) / 100 : 0;
      costMatrix.precioKilosVentasDOP = Math.round(costMatrix.precioKilosVentasUSD * costMatrix.dopExchangeRate * 100) / 100;
      costMatrix.salePricePerWattUSD = dcCapacityKWp > 0 ? Math.round((grossInvestmentUSD / (dcCapacityKWp * 1000)) * 10000) / 10000 : effectivePricePerWatt;
      // Filas de la matriz: la venta por W es la misma venta que la de kWp (subtotal comercial antes de ITBIS).
      costMatrix.salePerWattUSD = costMatrix.precioKilosVentasUSD / 1000;
      costMatrix.salePerWattDOP = costMatrix.precioKilosVentasDOP / 1000;
      costMatrix.laborVentaUSD = surplusLaborVenta;
      costMatrix.equipmentVentaUSD = Math.min(baseGrossInvestmentUSD, baseEquipmentVenta);
    } else {
      // Default: 'margin' -> Implied margin multiplier across the board
      const baseNetCost = costMatrix.baseTotalNetoUSD || costMatrix.totalNetoUSD;
      const impliedMargin = baseNetCost > 0 ? Math.round((baseGrossInvestmentUSD / baseNetCost) * 10000) / 10000 : costMatrix.saleMarginMultiplier;
      costMatrix.saleMarginMultiplier = impliedMargin;
      costMatrix.porcentajeVentaUSD = commercialPreTaxSubtotalUSD;
      costMatrix.porcentajeVentaDOP = Math.round(commercialPreTaxSubtotalUSD * costMatrix.dopExchangeRate * 100) / 100;
      // Ganancia sobre el costo de todo lo vendido (sistema base e ítems adicionales). La venta es antes de ITBIS (el de
      // los extras no exonerados se cobra aparte al cliente), así que el costo tampoco lleva el ITBIS de esos extras.
      costMatrix.gananciaUSD = Math.round((commercialPreTaxSubtotalUSD - soldCostUSD) * 100) / 100;
      costMatrix.gananciaDOP = Math.round(costMatrix.gananciaUSD * costMatrix.dopExchangeRate * 100) / 100;
      costMatrix.marginOnSalePct = commercialPreTaxSubtotalUSD > 0 ? Math.round((costMatrix.gananciaUSD / commercialPreTaxSubtotalUSD) * 10000) / 100 : 0;
      costMatrix.markupOnCostPct = soldCostUSD > 0 ? Math.round((costMatrix.gananciaUSD / soldCostUSD) * 10000) / 100 : 0;
      costMatrix.precioKilosVentasUSD = dcCapacityKWp > 0 ? Math.round((commercialPreTaxSubtotalUSD / dcCapacityKWp) * 100) / 100 : 0;
      costMatrix.precioKilosVentasDOP = Math.round(costMatrix.precioKilosVentasUSD * costMatrix.dopExchangeRate * 100) / 100;
      costMatrix.salePricePerWattUSD = dcCapacityKWp > 0 ? Math.round((grossInvestmentUSD / (dcCapacityKWp * 1000)) * 10000) / 10000 : effectivePricePerWatt;
      // Filas de la matriz: la venta por W es la misma venta que la de kWp (subtotal comercial antes de ITBIS).
      costMatrix.salePerWattUSD = costMatrix.precioKilosVentasUSD / 1000;
      costMatrix.salePerWattDOP = costMatrix.precioKilosVentasDOP / 1000;
      costMatrix.equipmentVentaUSD = Math.round((costMatrix.equipmentTotalUSD || 0) * impliedMargin * 100) / 100;
      costMatrix.laborVentaUSD = Math.round((costMatrix.laborTotalUSD || 0) * impliedMargin * 100) / 100;
    }
  }

  // Labor Portion (Mano de obra y materiales con margen e ITBIS)
  const laborPortionUSD = Math.round(((costMatrix.laborVentaUSD || 0) + customItemsTotalUSD) * 100) / 100;

  // Equipment Portion (Paneles, Inversores y Baterías con margen) - Base estricta para Ley 57-07 (excluye mano de obra y custom items)
  const rawEquipmentPortionUSD = Math.round((costMatrix.equipmentVentaUSD || (baseGrossInvestmentUSD - (costMatrix.laborVentaUSD || 0))) * 100) / 100;
  // Si el descuento fue imputado a equipos (target: 'equipment'), reduce la base elegible ante la DGII
  const equipmentPortionUSD = Math.max(0, Math.round((rawEquipmentPortionUSD - equipmentDiscountUSD) * 100) / 100);

  // Solar and Battery investment components breakdown
  const batteryInvestmentUSD = specs.hasBattery
    ? (isDirectWatt
        ? 0
        : Math.max(0, Math.round((costMatrix.porcentajeVentaUSD - (costMatrix.solarOnlyVentaUSD || costMatrix.porcentajeVentaUSD)) * 100) / 100))
    : 0;

  const solarInvestmentUSD = isDirectWatt
    ? baseGrossInvestmentUSD
    : Math.round((costMatrix.solarOnlyVentaUSD || baseGrossInvestmentUSD) * 100) / 100;

  // ITBIS exoneration calculation (allows explicit custom override e.g. 1866.11 or dynamic calculation from cost matrix)
  const matrixITBISUSD = costMatrix.baseItbisUSD !== undefined ? costMatrix.baseItbisUSD : (costMatrix.itbisUSD || 0);
  const commercialITBISUSD = Math.round(matrixITBISUSD * (resolveSaleMarginMultiplier(costMatrix.saleMarginMultiplier > 0 ? costMatrix.saleMarginMultiplier : specs.saleMarginMultiplier)) * 100) / 100;

  const baseITBISSaved = (financials.customITBISSavedUSD !== undefined && financials.customITBISSavedUSD > 0)
    ? financials.customITBISSavedUSD
    : commercialITBISUSD;

  const itbisSavedUSD = financials.applyITBISExemption
    ? Math.round((baseITBISSaved + customItemsITBISUSD) * 100) / 100
    : 0;

  // Ley 57-07 40% ISR tax credit: APPLIES STRICTLY TO RENEWABLE EQUIPMENT (Panels, Inverters, Batteries) - EXCLUDES LABOR
  const ley5707CreditUSD = financials.applyLey5707
    ? (financials.customLey5707CreditUSD !== undefined
        ? financials.customLey5707CreditUSD
        : Math.round(equipmentPortionUSD * LEY5707_CREDIT_RATE * 100) / 100)
    : 0;

  // Total Contract Price Payable by Client at Year 0:
  // If ITBIS is exempt under Ley 57-07, client pays grossInvestmentUSD.
  // If ITBIS exemption is toggled off, client pays the non-exempt ITBIS (baseITBISSaved).
  const contractPriceUSD = financials.applyITBISExemption
    ? grossInvestmentUSD
    : Math.round((grossInvestmentUSD + baseITBISSaved) * 100) / 100;

  // Total Net Investment after 3 years of DGII ISR tax credit deduction:
  const netInvestmentUSD = Math.round((contractPriceUSD - ley5707CreditUSD) * 100) / 100;

  // Monthly energy balance calculation dynamically based on location-specific solar radiation (HSP)
  const gridConnection = resolveGridConnection(rates);
  // Sistema aislado: el ahorro se valora contra la alternativa de suministro (tarifa, generador o sin comparación).
  // Con red, o sin el campo, es exactamente la tarifa del proyecto (`shared/offGridSupply.ts`).
  const savingsBasis = resolveSavingsBasis(rates);
  const comparable = hasSavingsComparison(savingsBasis);
  const monthlyResults = calculateMonthlySolarProduction(
    provinceName,
    specs,
    monthlyConsumptionKWh,
    savingsValuationCostPerKWh(rates),
    assumptions.gridExportFeePct,
    customMonthlyHSP,
    rates.tariffCode,
    gridConnection,
    calculationMode,
    engineGridUseCharge(assumptions, gridConnection),
    engineBlockBilling(assumptions, rates, savingsValuationCostPerKWh(rates))
  );

  const annualConsumptionKWh = monthlyResults.reduce((sum, m) => sum + m.consumptionKWh, 0);
  const annualProductionKWh = monthlyResults.reduce((sum, m) => sum + m.productionKWh, 0);
  const year1SavingsUSD = monthlyResults.reduce((sum, m) => sum + m.savingsUSD, 0);
  // Facturación por bloques: el crédito que sobra al cierre del año (ya sumado en diciembre).
  const closingBill = monthlyResults[monthlyResults.length - 1]?.tariffBill;
  const settlementFields = closingBill
    ? { annualCreditSettlementKWh: closingBill.creditSettlementKWh ?? 0, annualCreditSettlementUSD: closingBill.creditSettlementUSD ?? 0 }
    : {};
  const energyCoveragePct = annualConsumptionKWh > 0
    ? Math.round((annualProductionKWh / annualConsumptionKWh) * 1000) / 10
    : 0;

  // Battery Usable Capacity & Backup Autonomy calculation
  const bank = batteryBank(readEquipment(specs));
  const batteryUsableKWh = Math.round(bank.usableKWh * 10) / 10;
  const avgDailyConsumptionKWh = annualConsumptionKWh > 0 ? annualConsumptionKWh / 365 : 100;
  const batteryBackupAutonomyHours = batteryAutonomyHours(bank, avgDailyConsumptionKWh);

  // 25-Year Cash Flow Projection
  const annualDegradationPct = assumptions.annualDegradationPct;
  const annualInflationPct = assumptions.annualEnergyInflationPct;
  const annualTaxCredit = financials.applyLey5707 ? ley5707CreditUSD / LEY5707_CREDIT_YEARS : 0;

  // Initial cash outflow for the client at Year 0:
  // contractPriceUSD is the actual turnkey amount agreed and payable by the client under the proposal.
  const initialOutflowUSD = contractPriceUSD;

  const cashFlow25Years: CashFlowYear[] = [];
  const annualNetCashFlows: number[] = [];
  let cumulativeCashFlow = -initialOutflowUSD;
  let paybackYears = 25.0;
  let paybackFound = false;

  // Sin comparación (o generador sin costo) no hay gasto actual: ni ahorro, ni flujo, ni payback/TIR/VAN/ROI.
  for (let year = 1; comparable && year <= assumptions.projectLifespanYears; year++) {
    const degradationFactor = Math.pow(1 - (annualDegradationPct / 100), year - 1);
    const inflationFactor = Math.pow(1 + (annualInflationPct / 100), year - 1);

    const yearProd = Math.round(annualProductionKWh * degradationFactor);
    const yearSavings = Math.round(year1SavingsUSD * degradationFactor * inflationFactor * 100) / 100;
    const yearTaxCredit = year <= LEY5707_CREDIT_YEARS ? Math.round(annualTaxCredit * 100) / 100 : 0;

    let yearReplacementCost = 0;
    if (specs.hasBattery && specs.batteryReplacementCostUSD && specs.batteryReplacementCostUSD > 0) {
      const replacementYear = assumptions.batteryReplacementYear;
      if (year === replacementYear) {
        yearReplacementCost = specs.batteryReplacementCostUSD;
      }
    }

    const netCashFlow = Math.round((yearSavings + yearTaxCredit - yearReplacementCost) * 100) / 100;
    annualNetCashFlows.push(netCashFlow);

    const prevCumulative = cumulativeCashFlow;
    cumulativeCashFlow = Math.round((cumulativeCashFlow + netCashFlow) * 100) / 100;

    if (!paybackFound && cumulativeCashFlow >= 0) {
      paybackFound = true;
      const fraction = netCashFlow > 0 ? Math.abs(prevCumulative) / netCashFlow : 0;
      paybackYears = Math.round(((year - 1) + fraction) * 10) / 10;
    }

    cashFlow25Years.push({
      year,
      productionKWh: yearProd,
      savingsUSD: yearSavings,
      taxCreditUSD: yearTaxCredit,
      netCashFlowUSD: netCashFlow,
      cumulativeCashFlowUSD: cumulativeCashFlow,
    });
  }

  const total25YearSavingsUSD = Math.round(cashFlow25Years.reduce((sum, cf) => sum + cf.savingsUSD, 0) * 100) / 100;

  // NPV (VAN) Calculation
  const discountRate = assumptions.discountRatePct / 100;
  let npvUSD = -initialOutflowUSD;
  for (let t = 0; t < annualNetCashFlows.length; t++) {
    npvUSD += annualNetCashFlows[t] / Math.pow(1 + discountRate, t + 1);
  }
  npvUSD = Math.round(npvUSD * 100) / 100;

  // IRR (TIR) Calculation
  const irr = comparable ? calculateIRR(initialOutflowUSD, annualNetCashFlows) : undefined;
  const irrDefined = irr !== undefined;
  const irrPct = irr ?? 0;
  // Sin recuperar la inversión en la vida útil no hay payback: se publica como «no se recupera», no como 25 años.
  const paybackReached = comparable && paybackFound;

  // 25-Year ROI % Calculation
  const totalNetReturns = annualNetCashFlows.reduce((sum, cf) => sum + cf, 0);
  const roi25YrPct = comparable && initialOutflowUSD > 0
    ? Math.round(((totalNetReturns - initialOutflowUSD) / initialOutflowUSD) * 10000) / 100
    : 0;
  if (!comparable) {
    paybackYears = 0;
    npvUSD = 0;
  }

  // CO2 avoided calculation (tons/year)
  const co2AvoidedTonsPerYear = Math.round((annualProductionKWh * assumptions.co2FactorKgPerKWh / 1000) * 10) / 10;

  // Effective sale price per Watt and per kWp (dynamic across both cost matrix and direct watt modes):
  const salePricePerWattUSD = dcCapacityKWp > 0
    ? Math.round((grossInvestmentUSD / (dcCapacityKWp * 1000)) * 10000) / 10000
    // Sin potencia: en Directo $/W el precio tecleado; en la matriz no hay precio por W (0, nunca uno inventado).
    : (isDirectWatt ? (effectivePricePerWatt || DEFAULT_PRICE_PER_WATT_USD) : 0);

  const salePricePerKWpUSD = dcCapacityKWp > 0
    ? Math.round((grossInvestmentUSD / dcCapacityKWp) * 100) / 100
    : (costMatrix.precioKilosVentasUSD || Math.round(salePricePerWattUSD * 1000 * 100) / 100);

  return {
    systemCapacityKWp: Math.round(dcCapacityKWp * 100) / 100,
    annualConsumptionKWh,
    annualProductionKWh,
    energyCoveragePct,
    grossInvestmentUSD,
    contractPriceUSD,
    initialOutflowUSD,
    salePricePerWattUSD,
    salePricePerKWpUSD,
    solarInvestmentUSD,
    batteryInvestmentUSD,
    equipmentPortionUSD,
    laborPortionUSD,
    itbisSavedUSD,
    ley5707CreditUSD,
    netInvestmentUSD,
    year1SavingsUSD: Math.round(year1SavingsUSD * 100) / 100,
    ...settlementFields,
    total25YearSavingsUSD,
    paybackYears,
    paybackReached,
    irrPct,
    irrDefined,
    npvUSD,
    roi25YrPct,
    co2AvoidedTonsPerYear,
    ...(gridConnection === 'off_grid'
      ? { annualUnservedKWh: Math.round(monthlyResults.reduce((sum, m) => sum + (m.unservedKWh ?? 0), 0) * 10) / 10 }
      : {}),
    monthlyBreakdown: monthlyResults,
    cashFlow25Years,
    costMatrix,
    batteryUsableKWh,
    batteryBackupAutonomyHours,
    customItemsTotalUSD,
    customItemsITBISUSD,
    customItemsNonExoneratedITBISUSD: nonExoneratedCustomITBISUSD,
    commercialPreTaxSubtotalUSD,
    customItemsList: customItems,
    listGrossInvestmentUSD,
    totalDiscountUSD,
    equipmentDiscountUSD,
    customDiscountsList: customDiscounts,
  };
}

/**
 * Cargo por uso de la red que recibe el motor de energía: solo en el régimen SIE-007-2026, convertido a USD con la
 * tasa efectiva de la propuesta. En el régimen anterior no hay cargo (rige la retención %).
 */
export function engineGridUseCharge(
  assumptions: Pick<ResolvedAssumptions, 'netMeteringRegime' | 'appliedGridUseChargeDOPPerKWh' | 'dopExchangeRate'>,
  /** Sistema aislado: sin red no hay inyección, retención ni cargo; el régimen no cambia nada (cifras iguales). */
  gridConnection?: GridConnectionMode,
): GridUseChargeInput | undefined {
  return assumptions.netMeteringRegime === 'sie007_2026' && gridConnection !== 'off_grid'
    ? { usdPerKWh: assumptions.appliedGridUseChargeDOPPerKWh / assumptions.dopExchangeRate }
    : undefined;
}

/**
 * Facturación neta que recibe el motor de energía:
 * - SIE-007-2026 con red y la fila de la tarifa y precio de referencia (`energyValuationMethod === 'block_billing'`):
 *   los bloques oficiales;
 * - SIE-007-2026 con red sin fila válida (precio tecleado, de factura o fila de otra tarifa): una tarifa de precio único
 *   al precio escalar, sin cargo fijo. Así el neteo kWh contra kWh, el arrastre del crédito, el cargo por uso de la red y
 *   la liquidación anual del remanente son los mismos: el excedente solo anula consumo, nunca se paga al precio de venta;
 * - régimen anterior con la liquidación anual activada (`legacyAnnualSettlementDOPPerKWh`): la misma tarifa de precio
 *   único sobre el crédito reconocido tras la retención, sin cargo por uso de la red, y el remanente al 75 % del primer
 *   bloque BTS-1.
 * Régimen anterior sin liquidación, sistema aislado o inyección cero con precio escalar: `undefined` (el ahorro se
 * valora con el escalar).
 */
export function engineBlockBilling(
  assumptions: Pick<ResolvedAssumptions, 'energyValuationMethod' | 'netMeteringRegime' | 'appliedGridUseChargeDOPPerKWh' | 'dopExchangeRate' | 'annualCreditSettlementDOPPerKWh' | 'fixedChargeTierBasis' | 'legacyAnnualSettlementDOPPerKWh'>,
  rates: TariffBillingRatesInput,
  /** Precio escalar con que se valora el ahorro (USD/kWh), el mismo que recibe el motor de energía. */
  flatEnergyCostUSDPerKWh?: number,
): BlockBillingInput | undefined {
  const common = {
    dopPerUSD: assumptions.dopExchangeRate,
    gridUseChargeDOPPerKWh: assumptions.appliedGridUseChargeDOPPerKWh,
    settlementDOPPerKWh: assumptions.annualCreditSettlementDOPPerKWh,
    fixedChargeTierBasis: assumptions.fixedChargeTierBasis,
  };
  const tariff = assumptions.energyValuationMethod === 'block_billing' ? proposalBillingTariff(rates) : undefined;
  if (tariff) return { tariff, ...common };
  if (!exportsToGrid(resolveGridConnection(rates))) return undefined;
  const validFlat = typeof flatEnergyCostUSDPerKWh === 'number' && Number.isFinite(flatEnergyCostUSDPerKWh) && flatEnergyCostUSDPerKWh > 0;
  if (!validFlat) return undefined;
  const flat = flatSinglePriceTariff(rates, flatEnergyCostUSDPerKWh * assumptions.dopExchangeRate);
  if (assumptions.netMeteringRegime === 'sie007_2026') return { tariff: flat, ...common };
  const legacyPrice = assumptions.legacyAnnualSettlementDOPPerKWh;
  if (legacyPrice === null || !Number.isFinite(legacyPrice)) return undefined;
  return { ...common, tariff: flat, gridUseChargeDOPPerKWh: 0, settlementDOPPerKWh: legacyPrice, creditBasis: 'net_credit' };
}

/** Tarifa de precio único (sin cargo fijo ni regla de 701 kWh) para facturar con medición neta al precio escalar. */
export function flatSinglePriceTariff(rates: TariffBillingRatesInput, rateDOP: number): BillingTariff {
  return {
    distributor: typeof rates.distributor === 'string' ? rates.distributor : '',
    tariffCode: FLAT_SINGLE_PRICE_TARIFF_CODE,
    energyBlocks: [{ fromKWh: 0, toKWh: null, rateDOP }],
    fixedChargeDOP: 0,
  };
}

/** Código neutro de la tarifa de precio único: no coincide con ninguna fila de la matriz ni activa la regla de 701 kWh. */
export const FLAT_SINGLE_PRICE_TARIFF_CODE = 'PRECIO-UNICO';

/**
 * Convenience helper to calculate complete financial summary directly from a ProjectSimulation object.
 */
export function calculateProjectFinancialSummary(p: ProjectSimulation, calculationMode: EnergyCalculationMode = 'legacy'): FinancialSummaryResult {
  return calculateFinancialSummary(
    p.client?.province || 'Santo Domingo / Distrito Nacional',
    p.specs,
    p.rates,
    p.financials,
    p.monthlyConsumption,
    p.client?.customMonthlyHSP,
    calculationMode
  );
}

