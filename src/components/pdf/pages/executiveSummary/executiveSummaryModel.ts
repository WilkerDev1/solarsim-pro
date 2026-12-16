import type { FinancialSummaryResult, ProjectSimulation } from '../../../../types';
import { PAYBACK_NOT_REACHED_LABEL, isPaybackReached } from '../../../../../shared/returnIndicators';
import { resolveAssumptions } from '../../../../../shared/assumptions';
import { resolveGridConnection } from '../../../../../shared/gridConnection';
import { hasBatteryStorage } from '../../../../../shared/proposalSystemKind';
import { tariffPricePresentation } from '../../../../../shared/tariffBilling';
import { hasSavingsComparison, resolveGeneratorCostPerKWh, resolveSavingsBasis, supplyPresentation } from '../../../../../shared/offGridSupply';
import {
  getProjectPanels,
  getProjectInverters,
  getProjectBatteries,
  formatInvertersSummary,
  formatBatteriesSummary,
  calculateTotalInverterPowerKW,
  calculateTotalBatteryCapacityKWh,
} from '../../../../utils/equipmentSpecsUtils';

export /**
 * Truncates and formats equipment labels cleanly to fit small PDF summary boxes.
 * Removes redundant type names, trailing capacity repetitions, and safely limits
 * string length to avoid Chromium's print-to-pdf ellipsis clipping bug.
 */
function formatShortEquipmentLabel(model: string, count?: number, maxChars = 20): string {
  if (!model) return '';
  // 1. Remove prefixes like "Módulos", "Inversor(es)", "Batería(s)"
  let clean = model.replace(/^(?:m[oó]dulos?|inversor(?:es)?|bater[ií]as?)\s+/i, '').trim();

  // 2. Remove duplicate trailing specs in parentheses like "(630W)", "(8.0Kw)", "(16.08kWh)", "(16 KwH-48 Vdc)"
  clean = clean.replace(/\s*\([^)]*(?:w|kw|kwh|vdc|v)[^)]*\)\s*$/i, '').trim();

  // 3. Prepend count if provided
  const prefix = count && count > 0 ? `${count} ` : '';
  const full = `${prefix}${clean}`;

  if (full.length <= maxChars) { return full; }
  return `${full.slice(0, maxChars - 1).trim()}…`;
}

/**
 * Tipo de instalación según la conexión a la red y el almacenamiento: aislado, inyección cero, híbrido (red con
 * baterías) o interconectado (medición neta). Mismos datos que el tipo comercial del nombre del PDF
 * (`shared/proposalSystemKind.ts`), que en cambio llama «Híbrida» también a una inyección cero con baterías.
 */
export function installationTypeLabel(model: { isOffGrid: boolean; isZeroExport: boolean; hasBattery: boolean }): string {
  if (model.isOffGrid) return 'Aislado';
  if (model.isZeroExport) return 'Inyección Cero';
  return model.hasBattery ? 'Híbrido' : 'Interconectado';
}

/** Cifras del cuadro resumen ejecutivo, calculadas una vez para todas sus filas. */
export function executiveSummaryModel(project: ProjectSimulation, summary: FinancialSummaryResult) {
  // --- 1. Datos Generador FV ---
  const panels = getProjectPanels(project.specs);
  const primaryPanel = panels[0] || { powerW: 620, brandModel: 'Módulo Tier-1' };
  const totalPanels = panels.reduce((sum, p) => sum + (p.count || 0), 0);
  const systemCapacityKWp = summary.systemCapacityKWp || 0;
  // ADR 0003 (e): pérdidas y cambio salen de los supuestos efectivos, los mismos que usa el motor.
  const assumptions = resolveAssumptions(project);
  const lossesPercent = assumptions.systemLossesPct;
  const performanceRatio = Math.max(10, Math.round(100 - lossesPercent));

  // --- 2. Datos Conversión AC ---
  const inverters = getProjectInverters(project.specs);
  const totalInverterPowerKW = calculateTotalInverterPowerKW(project.specs);
  const invertersSummary = formatInvertersSummary(project.specs);
  const gridConnection = resolveGridConnection(project.rates);
  const isZeroExport = gridConnection !== 'grid_export';
  const isOffGrid = gridConnection === 'off_grid';
  const hasBattery = hasBatteryStorage(project.specs);
  const batteries = getProjectBatteries(project.specs);
  const totalBatteryKWh = calculateTotalBatteryCapacityKWh(project.specs);
  const batteriesSummary = formatBatteriesSummary(project.specs);

  // --- 3. Datos Comerciales & Divisas ---
  const grossInvestmentUSD = summary.grossInvestmentUSD || 0;
  const totalBeforeLeyUSD = grossInvestmentUSD + (project.financials.applyITBISExemption ? summary.itbisSavedUSD || 0 : 0);
  const costPerWattUSD = systemCapacityKWp > 0 ? grossInvestmentUSD / (systemCapacityKWp * 1000) : project.specs.pricePerWattUSD || 0;
  const exchangeRate = assumptions.dopExchangeRate;
  const tariffUSD = project.rates.energyCostPerKWh || 0.18;
  const tariffDOP = tariffUSD * exchangeRate;
  const tariffCode = project.rates.tariffCode || 'BTS2';
  // Con facturación por bloques el precio de la energía es el medio de la factura, no el escalar (regla en shared/tariffBilling).
  const tariffPrice = tariffPricePresentation(project.rates, summary.monthlyBreakdown.map((m) => m.consumptionKWh));

  // --- 4. Datos Ley 57-07 ---
  const isLeyEligible = project.financials.applyLey5707 !== false;
  const leyCreditUSD = isLeyEligible ? summary.ley5707CreditUSD || 0 : 0;
  // Base de equipos computables (Ley 57-07) calculada por el motor
  const equipmentPct = grossInvestmentUSD > 0 ? Math.min(100, Math.max(10, Math.round((summary.equipmentPortionUSD / grossInvestmentUSD) * 100))) : 40;

  // --- 5. Inversión Neta Final ---
  const netInvestmentUSD = summary.netInvestmentUSD || grossInvestmentUSD - leyCreditUSD;

  // --- 6. Retorno de Inversión (Payback) ---
  const paybackYearsRaw = summary.paybackYears || 0;
  const totalPaybackMonths = Math.max(1, Math.round(paybackYearsRaw * 12));
  const paybackYearsInt = Math.floor(totalPaybackMonths / 12);
  const paybackMonthsInt = totalPaybackMonths % 12;
  // Sin retorno en la vida útil: «No se recupera», nunca «25 Años» (`shared/returnIndicators.ts`).
  const paybackReached = isPaybackReached(summary);
  const paybackText = !paybackReached ? PAYBACK_NOT_REACHED_LABEL : `${paybackYearsInt} ${paybackYearsInt === 1 ? 'Año' : 'Años'}${
    paybackMonthsInt > 0 ? ` y ${paybackMonthsInt} ${paybackMonthsInt === 1 ? 'Mes' : 'Meses'}` : '' }`;

  // Amortización sobre 25 años de vida útil
  const paybackPct = !paybackReached ? 100 : Math.min(100, Math.max(2, Math.round((paybackYearsRaw / 25) * 100)));
  const freePct = Math.max(0, 100 - paybackPct);
  const freeYears = !paybackReached ? 0 : Math.max(0, Math.round(25 - paybackYearsRaw));

  // Sistema aislado sin comparación de ahorro: la fila 6 presenta energía entregada, no servida y autonomía.
  const savingsBasis = resolveSavingsBasis(project.rates);
  const hasComparison = hasSavingsComparison(savingsBasis);
  const annualServedKWh = Math.round(summary.monthlyBreakdown.reduce((sum, m) => sum + m.solarSelfConsumedKWh, 0));
  const annualUnservedKWh = Math.round(summary.annualUnservedKWh ?? 0);
  const autonomyHours = summary.batteryBackupAutonomyHours;
  // Generador: la fila 3 muestra el costo de generación propia (la base del ahorro), no la tarifa de la distribuidora.
  // Sin comparación: «Sin conexión a la red», sin distribuidora ni tarifa.
  const supplyKind = supplyPresentation(project.rates).kind;
  const showsGeneratorCost = supplyKind === 'generator';
  const generatorCostUSD = resolveGeneratorCostPerKWh(project.rates);
  const generatorCostDOP = generatorCostUSD === null ? null : generatorCostUSD * exchangeRate;

  return { savingsBasis, hasComparison, supplyKind, showsGeneratorCost, generatorCostUSD, generatorCostDOP, annualServedKWh, annualUnservedKWh, autonomyHours, panels, primaryPanel, totalPanels, systemCapacityKWp, lossesPercent, performanceRatio, inverters, totalInverterPowerKW, invertersSummary, isZeroExport, isOffGrid, hasBattery, batteries, totalBatteryKWh, batteriesSummary, grossInvestmentUSD, totalBeforeLeyUSD, costPerWattUSD, exchangeRate, tariffUSD, tariffDOP, tariffCode, tariffPrice, isLeyEligible, leyCreditUSD, equipmentPct, netInvestmentUSD, paybackYearsRaw, paybackReached, totalPaybackMonths, paybackYearsInt, paybackMonthsInt, paybackText, paybackPct, freePct, freeYears };
}

export type ExecutiveSummaryModel = ReturnType<typeof executiveSummaryModel>;
