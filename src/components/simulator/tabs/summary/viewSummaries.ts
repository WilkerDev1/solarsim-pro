/**
 * Resúmenes al pie de cada vista del simulador (Energía, Cotización y equipos, Retorno). Funciones puras: solo ordenan y
 * rotulan lo que ya calculan el motor (`FinancialSummaryResult`, su matriz de costos), `shared/` y la presentación tarifaria
 * del dock (`buildBillBreakdown`, `unverifiedAssumptions`). Las cifras son las mismas que mostraba el dock de parámetros;
 * aquí no hay fórmulas nuevas. Son ayuda de pantalla: nunca entran en el PDF ni en la propuesta compartida.
 */
import { resolveAssumptions } from '../../../../../shared/assumptions';
import { equipmentTotals, readEquipment } from '../../../../../shared/equipment';
import { resolveGridConnection } from '../../../../../shared/gridConnection';
import type { EnergyCalculationMode } from '../../../../../shared/applicationFeatures';
import { proposalBillingTariff } from '../../../../../shared/tariffBilling';
import { isValidDirectPrice, resolvePricePerWattUSD, resolveSaleMarginMultiplier } from '../../../../../shared/projectDefaults';
import { shownMetric, type ProposalCompleteness } from '../../../../domain/proposalCompleteness';
import { marginPctFromMultiplier, pricePerKWpFromWatt } from '../../../../domain/rules/pricingRules';
import { calculateTotalBatteryCapacityKWh, calculateTotalBatteryCount, calculateTotalDCCapacityKWp, calculateTotalInverterPowerKW, getProjectBatteries } from '../../../../utils/equipmentSpecsUtils';
import type { FinancialSummaryResult, ProjectSimulation } from '../../../../types';
import { formatDcAcRatio, formatKW } from '../../params/sections/equipment/equipmentGroupModel';
import { UNVERIFIED_ESTIMATE_LABEL, buildBillBreakdown, unverifiedAssumptions, type BillBreakdownLine } from '../../params/sections/rates/tariffPresentation';

/** Texto cuando una cifra no se puede calcular (como en el dock). */
export const NO_VALUE = '—';

// ── Formato ──

/** USD con separador de miles y 2 decimales, sin símbolo (mismo formato que el dock). */
export const usd = (value: number): string => value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** RD$ redondeado al peso, para las cifras grandes del resumen. */
export const wholeDOP = (value: number): string => `RD$${Math.round(value).toLocaleString('en-US')}`;
/** Importe de la tabla de la factura: 2 decimales, sin símbolo (la moneda va en el pie). */
export const amountDOP = (value: number): string => value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const cents = (value: number) => Math.round(value * 100) / 100;
const finiteOrNull = (value: number | undefined): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const dollars = (value: number | null) => (value === null ? NO_VALUE : `$${cents(value).toFixed(2)}`);
const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

export interface SummaryStat {
  id: string;
  label: string;
  value: string;
  /** Un solo acento por panel: la cifra principal. */
  tone?: 'accent';
  /** Dato secundario discreto bajo la cifra (gris), nunca sumado a ella. */
  note?: string;
}

// ── Energía: factura mensual estimada ──

export interface BillSummaryLine {
  id: BillBreakdownLine['id'];
  label: string;
  before: string;
  after: string;
}

export type BillSavingsKind = 'saves' | 'pays_more' | 'no_change';

export interface BillSavingsPresentation {
  /** «−95 %» si baja, «+70 %» si sube, «0 %» sin cambio; `null` sin factura sin sistema. */
  reductionChip: string | null;
  /** La factura baja: chip y total con sistema llevan el acento verde. */
  reduces: boolean;
  /** Ahorra, paga más o queda igual (al peso). */
  savingsKind: BillSavingsKind;
  /** Diferencia de factura al mes, sin signo (RD$ al peso; cuadra con el chip y con «antes → después»). */
  savings: string;
  /** «Ahorra RD$X al mes», «Paga RD$X más al mes» o «Sin cambio en la factura». */
  savingsText: string;
}

/**
 * Cómo se presenta la diferencia de factura (solo presentación): el ahorro es sin sistema − con sistema; si es negativo se
 * dice «Paga … más», nunca con signo menos, y sin el verde de acento; si al peso es 0, «Sin cambio en la factura».
 */
export function billSavingsPresentation(totalBeforeDOP: number, totalAfterDOP: number): BillSavingsPresentation {
  const difference = totalBeforeDOP - totalAfterDOP;
  const rounded = Math.round(difference);
  const savingsKind: BillSavingsKind = rounded > 0 ? 'saves' : rounded < 0 ? 'pays_more' : 'no_change';
  const savings = wholeDOP(Math.abs(difference));
  const pct = totalBeforeDOP > 0 ? Math.round((1 - totalAfterDOP / totalBeforeDOP) * 100) : null;
  const reductionChip = pct === null ? null : pct > 0 ? `−${pct} %` : pct < 0 ? `+${-pct} %` : '0 %';
  const savingsText = savingsKind === 'saves' ? `Ahorra ${savings} al mes` : savingsKind === 'pays_more' ? `Paga ${savings} más al mes` : 'Sin cambio en la factura';
  return { reductionChip, reduces: savingsKind === 'saves' && pct !== null && pct > 0, savingsKind, savings, savingsText };
}

export interface EnergySummaryView extends BillSavingsPresentation {
  /** Factura promedio sin sistema (RD$ al peso; se muestra tachada). */
  before: string;
  /** Factura promedio con sistema (RD$ al peso; la cifra grande). */
  after: string;
  /** Ahorro mensual de factura con signo: sin sistema − con sistema (sin la liquidación). */
  savingsPerMonthDOP: number;
  /** Liquidación anual del crédito repartida por mes (RD$); se muestra aparte, nunca sumada al ahorro. */
  settlementPerMonthDOP: number;
  totalBeforeDOP: number;
  totalAfterDOP: number;
  lines: BillSummaryLine[];
  totalBefore: string;
  totalAfter: string;
  /** Crédito liquidado al cierre del año, por mes (RD$ con centavos); `null` si es 0 (el dock no muestra la fila). */
  settlement: string | null;
  /** Texto del ⓘ «Supuestos sin verificar» (el mismo del dock); `null` si no hay supuestos. */
  assumptionsTip: string | null;
  /** Explicación del bloque. */
  tip: string;
}

/**
 * La liquidación anual del crédito sobrante (verificado en `solarEngine.ts`: se suma al ahorro del mes de cierre). Solo
 * presentación: el resumen la muestra aparte y no la suma al ahorro mensual; el motor y el retorno no cambian.
 */
export const SETTLEMENT_TIP =
  'El crédito que sobra al cierre del año se liquida una vez al año, al precio de liquidación; se muestra aparte, repartido por mes, y el cálculo del retorno lo cuenta en el mes de cierre.';

/** Explicación del bloque de la factura (1–3 frases, verificada contra `buildBillBreakdown` y `calculateBillingYear`). */
function energyTip(project: ProjectSimulation, lines: BillBreakdownLine[]): string {
  const tariff = proposalBillingTariff(project.rates);
  const code = tariff?.tariffCode ?? 'la tarifa';
  const blocks = lines.find((line) => line.id === 'energy')?.label === 'Energía por bloques';
  return [
    `Promedio de los 12 meses con ${blocks ? 'los bloques' : 'el precio único de energía'} y el cargo fijo de ${code}, según el régimen de la propuesta.`,
    'Sin sistema se factura todo el consumo; con sistema, lo que se toma de la red neteado con lo inyectado, más el cargo por uso de la red si aplica.',
    'El ahorro es solo de factura (sin sistema menos con sistema). ' + SETTLEMENT_TIP,
  ].join(' ');
}

/**
 * Factura mensual estimada sin y con sistema, como la tabla que mostraba el dock (`TariffValuationPanel`). `null` cuando el
 * dock no la mostraba: sistema aislado, precio escalar (régimen anterior, precio tecleado o de factura, sin fila guardada)
 * o propuesta incompleta (sus cifras serían rellenos del motor).
 */
export function buildEnergySummary(project: ProjectSimulation, calculationMode: EnergyCalculationMode, completeness?: ProposalCompleteness): EnergySummaryView | null {
  if (completeness?.incomplete) return null;
  if (resolveGridConnection(project.rates) === 'off_grid') return null;
  const breakdown = buildBillBreakdown(project, calculationMode);
  if (!breakdown) return null;
  const { totalBeforeDOP, totalAfterDOP, settlementPerMonthDOP } = breakdown;
  // Solo presentación: el ahorro del resumen es el de la factura; la liquidación anual va aparte (`settlement`).
  const savingsPerMonthDOP = totalBeforeDOP - totalAfterDOP;
  // El cargo por uso de la red solo existe con sistema: sin sistema es «—». Sin cargo en ninguno de los dos (régimen sin
  // cargo, inyección cero o cargo 0) la fila no aporta nada y se omite.
  const lines = breakdown.lines
    .filter((line) => line.id !== 'gridUse' || line.beforeDOP !== 0 || line.afterDOP !== 0)
    .map((line) => ({
      id: line.id,
      label: line.label,
      before: line.id === 'gridUse' && line.beforeDOP === 0 ? NO_VALUE : amountDOP(line.beforeDOP),
      after: amountDOP(line.afterDOP),
    }));
  const assumptions = unverifiedAssumptions(project.rates);
  return {
    before: wholeDOP(totalBeforeDOP),
    after: wholeDOP(totalAfterDOP),
    ...billSavingsPresentation(totalBeforeDOP, totalAfterDOP),
    savingsPerMonthDOP,
    settlementPerMonthDOP,
    totalBeforeDOP,
    totalAfterDOP,
    lines,
    totalBefore: amountDOP(totalBeforeDOP),
    totalAfter: amountDOP(totalAfterDOP),
    settlement: settlementPerMonthDOP > 0 ? `RD$${amountDOP(settlementPerMonthDOP)}` : null,
    assumptionsTip: assumptions.length
      ? [`${UNVERIFIED_ESTIMATE_LABEL}:`, ...assumptions.map((item) => `• ${item.title}: ${item.valueText}. ${item.note}`)].join('\n')
      : null,
    tip: energyTip(project, breakdown.lines),
  };
}

// ── Cotización y equipos: sistema y precio ──

export interface SystemSummaryView {
  /** «10 paneles · 1 inversor · 2 baterías». */
  caption: string;
  stats: SummaryStat[];
  tip: string;
}

export const SYSTEM_TIP =
  'Potencia DC: suma de los Wp de todos los paneles. Potencia AC: suma de los kW de los inversores. Relación DC/AC = kWp de paneles entre kW de inversores.';
export const BATTERY_TIP =
  ' Energía útil: capacidad nominal de las baterías ajustada por la profundidad de descarga y la eficiencia de cada modelo. Autonomía: horas que esa energía cubre el consumo promedio por hora del cliente (consumo anual / 365 / 24).';

/** Las cifras de las franjas de «Equipos y precios» del dock (DC, AC, DC/AC y, con batería, energía útil y autonomía). */
export function buildSystemSummary(project: ProjectSimulation, summary: FinancialSummaryResult, completeness: ProposalCompleteness): SystemSummaryView {
  const specs = project.specs;
  const totals = equipmentTotals(readEquipment(specs));
  const dcKWp = calculateTotalDCCapacityKWp(specs);
  const acKW = calculateTotalInverterPowerKW(specs);
  const hasBattery = !!specs.hasBattery;
  const stats: SummaryStat[] = [
    { id: 'dc', label: 'Potencia DC', value: `${dcKWp.toFixed(2)} kWp` },
    { id: 'ac', label: 'Potencia AC', value: `${formatKW(acKW)} kW` },
    { id: 'dcac', label: 'Relación DC/AC', value: formatDcAcRatio(dcKWp, acKW) },
  ];
  if (hasBattery) {
    stats.push({ id: 'usable', label: 'Energía útil', value: shownMetric(completeness, `${summary.batteryUsableKWh} kWh`) });
    if (getProjectBatteries(specs).length > 1) {
      stats.push({ id: 'capacity', label: 'Capacidad total', value: `${calculateTotalBatteryCapacityKWh(specs).toFixed(1)} kWh · ${calculateTotalBatteryCount(specs)} un.` });
    }
    stats.push({ id: 'autonomy', label: 'Autonomía', value: shownMetric(completeness, `~${summary.batteryBackupAutonomyHours} h`) });
  }
  const caption = [
    plural(totals.panelCount, 'panel', 'paneles'),
    plural(totals.inverterCount, 'inversor', 'inversores'),
    ...(hasBattery ? [plural(totals.batteryCount, 'batería', 'baterías')] : []),
  ].join(' · ');
  return { caption, stats, tip: hasBattery ? SYSTEM_TIP + BATTERY_TIP : SYSTEM_TIP };
}

export interface PriceSummaryView {
  mode: 'cost_matrix' | 'direct_watt';
  /** «Margen 25 % · 1.25× · tasa RD$60.50» o, en directo, el destino del excedente. */
  caption: string;
  stats: SummaryStat[];
  tip: string;
}

export const MATRIX_PRICE_TIP =
  'Total de venta = costo de equipos y mano de obra (con su ITBIS donde aplica) por el multiplicador del margen, más los ítems adicionales (con margen si lo llevan) y menos los descuentos. Costo /Wp y Venta /Wp dividen el costo total y la venta entre los Wp de paneles; la ganancia es venta menos costo.';
export const DIRECT_PRICE_TIP =
  'Precio directo: Total de venta = Wp de paneles por el precio por W, más los ítems adicionales y menos los descuentos. El margen y la ganancia salen de comparar esa venta con el costo de la matriz.';

/**
 * Las cifras de «Margen y mano de obra» del dock. Desglosado: costo, ganancia y venta por Wp, venta por kWp y total. Directo $/W:
 * lo que mostraba su franja (precio por W y kWp, margen implícito y ganancia neta) y el total; el desglose por Wp de la
 * matriz no se muestra porque el dock tampoco lo hacía.
 */
export function buildPriceSummary(project: ProjectSimulation, summary: FinancialSummaryResult, completeness: ProposalCompleteness): PriceSummaryView {
  const specs = project.specs;
  const matrix = summary?.costMatrix;
  const total: SummaryStat = { id: 'total', label: 'Total de venta', value: shownMetric(completeness, `$${usd(summary?.grossInvestmentUSD || 0)}`), tone: 'accent' };
  // Misma condición que el dock (`PricingParamsSection`): el modo guardado, no la regla del motor para las Simple sin modo.
  if (specs.pricingMode === 'direct_watt') {
    const wattPrice = resolvePricePerWattUSD(specs, { pricePerWattUSD: project.financials?.pricePerWattUSD });
    const kwpPrice = isValidDirectPrice(specs.pricePerKWpUSD) && Math.abs(specs.pricePerKWpUSD / 1000 - wattPrice) <= 0.00051 ? specs.pricePerKWpUSD : pricePerKWpFromWatt(wattPrice);
    return {
      mode: 'direct_watt',
      caption: `Precio directo · excedente a ${specs.directPriceSurplusTarget === 'labor' ? 'mano de obra' : 'ganancia'}`,
      stats: [
        { id: 'priceWp', label: 'Precio /Wp', value: `$${wattPrice.toFixed(2)}` },
        { id: 'priceKWp', label: 'Precio /kWp', value: `$${usd(kwpPrice)}` },
        { id: 'margin', label: 'Margen', value: shownMetric(completeness, `${resolveSaleMarginMultiplier(matrix?.saleMarginMultiplier).toFixed(2)}× · +${(matrix?.markupOnCostPct || 0).toFixed(1)}%`) },
        { id: 'profit', label: 'Ganancia neta', value: shownMetric(completeness, `${(matrix?.gananciaUSD || 0) < 0 ? '−' : '+'}$${usd(Math.abs(matrix?.gananciaUSD || 0))}`) },
        total,
      ],
      tip: DIRECT_PRICE_TIP,
    };
  }
  const assumptions = resolveAssumptions(project);
  const costWp = finiteOrNull(matrix?.costPerWattUSD);
  // Con la inversión sobrescrita (`customCostUSD`) la matriz conserva su venta original: manda la efectiva del motor,
  // la misma que respalda el «Total de venta» de este panel y la franja de Retorno.
  const overridden = (project.financials?.customCostUSD ?? 0) > 0;
  const saleWp = (overridden ? finiteOrNull(summary?.salePricePerWattUSD) : null) ?? finiteOrNull(matrix?.salePricePerWattUSD);
  const saleKWp = (overridden ? finiteOrNull(summary?.salePricePerKWpUSD) : null)
    ?? finiteOrNull(matrix?.precioKilosVentasUSD) ?? (saleWp === null ? null : saleWp * 1000);
  // Con signo: un descuento puede dejar la venta bajo el costo y la pérdida no se esconde.
  const profitWp = costWp === null || saleWp === null ? null : cents(cents(saleWp) - cents(costWp));
  return {
    mode: 'cost_matrix',
    caption: `Margen ${marginPctFromMultiplier(specs.saleMarginMultiplier)} % · ${assumptions.saleMarginMultiplier.toFixed(2)}× · tasa RD$${assumptions.dopExchangeRate}`,
    stats: [
      { id: 'costWp', label: 'Costo /Wp', value: shownMetric(completeness, dollars(costWp)) },
      { id: 'profitWp', label: 'Ganancia /Wp', value: shownMetric(completeness, profitWp === null ? NO_VALUE : `${profitWp < 0 ? '−' : '+'}$${Math.abs(profitWp).toFixed(2)}`) },
      { id: 'saleWp', label: 'Venta /Wp', value: shownMetric(completeness, dollars(saleWp)) },
      { id: 'saleKWp', label: 'Venta /kWp', value: shownMetric(completeness, saleKWp === null ? NO_VALUE : `$${usd(saleKWp)}`) },
      total,
    ],
    tip: MATRIX_PRICE_TIP,
  };
}

// ── Retorno de inversión: franja ──

export interface ReturnStripView {
  stats: SummaryStat[];
  tip: string;
}

/**
 * Franja de Retorno: lo que paga el cliente (el «Total de venta» del dock), su venta por Wp y, cuando hay factura por bloques,
 * la factura y el ahorro al mes del resumen de Energía. Sin factura (precio escalar o aislado) esas dos se omiten.
 */
export function buildReturnStrip(summary: FinancialSummaryResult, completeness: ProposalCompleteness, energy: EnergySummaryView | null): ReturnStripView {
  // El precio efectivo del motor (la inversión mostrada entre los Wp): con `customCostUSD` difiere del de la matriz.
  const saleWp = finiteOrNull(summary?.salePricePerWattUSD) ?? finiteOrNull(summary?.costMatrix?.salePricePerWattUSD);
  const stats: SummaryStat[] = [
    { id: 'investment', label: 'Inversión del cliente', value: shownMetric(completeness, `$${usd(summary?.grossInvestmentUSD || 0)}`), tone: 'accent' },
    { id: 'saleWp', label: 'Venta /Wp', value: shownMetric(completeness, dollars(saleWp)) },
  ];
  if (energy) {
    stats.push(
      { id: 'bill', label: 'Factura al mes', value: `${energy.before} → ${Math.round(energy.totalAfterDOP).toLocaleString('en-US')}` },
      {
        id: 'savings',
        // Igual que en Energía: con la factura al alza «Paga … más» (sin signo menos); sin diferencia, «Sin cambio».
        label: energy.savingsKind === 'saves' ? 'Ahorro al mes' : 'Diferencia al mes',
        value: energy.savingsKind === 'saves' ? energy.savings : energy.savingsKind === 'pays_more' ? `Paga ${energy.savings} más` : 'Sin cambio',
        ...(energy.settlement ? { note: `Más ${energy.settlement}/mes por liquidación anual (aparte)` } : {}),
      },
    );
  }
  const tip = [
    'Inversión del cliente: el total de venta de la cotización, antes del crédito fiscal de la Ley 57-07. Venta /Wp: ese total entre los Wp de paneles.',
    energy ? 'Factura y ahorro: promedio de los 12 meses del resumen de Energía, con la tarifa y el régimen elegidos; el ahorro es solo de factura (sin sistema menos con sistema).' : '',
    energy?.settlement ? SETTLEMENT_TIP : '',
  ].filter(Boolean).join(' ');
  return { stats, tip };
}
