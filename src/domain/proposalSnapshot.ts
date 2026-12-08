/**
 * Estado compacto de una propuesta para las herramientas del asistente (F3a). Puro: sin store ni reloj. Es el «contexto
 * vivo» que viaja DENTRO de cada resultado de herramienta (functionResponse.response), nunca como texto aparte:
 * - `engineResults`: los resultados del motor, o los motivos de «incompleta» en su lugar (nunca ceros ni rellenos, ADR 0009);
 * - `proposalStateSummary`: cliente, tarifa (y si factura potencia), precio del kWh con su procedencia, consumo, equipos con su
 *   precio y procedencia, margen, mano de obra, extras con su ITBIS y su margen, descuentos, anexos manuales y completitud;
 * - `proposalWarnings`: avisos que el asistente debe repetir (consumo estimado, precio genérico, equipo sin precio);
 * - `editableFieldPaths`: las rutas editables, generadas del registro de campos (`projectFields.ts`).
 */
import type { ProjectSimulation } from '../types';
import type { EnergyCalculationMode } from '../../shared/applicationFeatures';
import { migrateLegacySpecs } from '../../shared/equipment';
import { resolveAssumptions } from '../../shared/assumptions';
import { appliesItemMargin, isItemItbisExonerated } from '../../shared/financialRules';
import { resolveGridConnection } from '../../shared/gridConnection';
import { resolveNetMeteringRegime } from '../../shared/netMetering';
import { averageBlockEnergyRateDOP, tariffChargeKind } from '../../shared/tariffRules';
import { proposalBillingTariff } from '../../shared/tariffBilling';
import { proposalCompleteness, type IncompleteReason, type ProposalCompleteness } from './proposalCompleteness';
import { projectEditMetrics, type ProjectEditMetrics } from './projectEditTransaction';
import { PROJECT_FIELDS, type ProjectFieldDefinition } from './projectFields';
import { isConsumptionEstimated } from './newProposal';
import { marginPctFromMultiplier } from './rules/pricingRules';

/** Resultados del motor de una propuesta completa, o los motivos de una incompleta (sin ninguna cifra). */
export type EngineResults =
  | { complete: true; metrics: ProjectEditMetrics }
  | { complete: false; reasons: IncompleteReason[] };

export function engineResults(project: ProjectSimulation, mode: EnergyCalculationMode = 'legacy'): EngineResults {
  const completeness = proposalCompleteness(project);
  return completeness.incomplete ? { complete: false, reasons: completeness.reasons } : { complete: true, metrics: projectEditMetrics(project, mode) };
}

export interface EquipmentGroupSummary {
  index: number;
  brandModel: string;
  count: number;
  /** W del panel, kW del inversor o kWh de la batería. */
  magnitude?: number;
  unitPriceUSD?: number;
  /** `supplier` (oferta), `generic` (precio genérico, sin proveedor), `manual` o sin procedencia. */
  priceSource?: string;
  supplierName?: string;
  catalogItemId?: string;
}

export interface ProposalStateSummary {
  id: string;
  name: string;
  code?: string;
  status: string;
  /** Es la propuesta abierta en el simulador. */
  open: boolean;
  province: string;
  distributor?: string;
  tariffCode?: string;
  /**
   * La tarifa cobra potencia (demanda) además de energía; ausente si la tarifa no está clasificada. Con potencia,
   * `demandInSavings: false` dice que el ahorro calculado solo cuenta la energía (`shared/tariffBilling.ts`).
   */
  tariffBillsDemand?: boolean;
  demandInSavings?: false;
  /**
   * Precio del kWh con que se valora el ahorro: el guardado en US$, su equivalente en RD$ con la tasa de la propuesta y de dónde
   * salió (`distributor_tariff`: la tarifa de referencia de la distribuidora; `invoice`: una factura; `manual`: escrito a mano).
   * Sin `source`, la propuesta no lo guarda (anteriores al indicador). Con `distributor_tariff` y la fila de la tarifa guardada
   * (`rates.billingTariff`), `dopPerKWh` es el precio OFICIAL en RD$ de esa fila para el consumo medio de la propuesta, no el
   * US$ por la tasa de hoy: al mover la tasa, una tarifa de RD$ 13,59 no pasa a «13,87».
   */
  energyPrice: { usdPerKWh: number; dopPerKWh: number; source?: 'distributor_tariff' | 'invoice' | 'manual' };
  gridConnection: string;
  netMeteringRegime: string;
  consumption: { annualKWh: number; estimated: boolean };
  /** `targetCoveragePct`: lo que se pide al dimensionar. `realCoveragePct`: lo que cubre de verdad (motor); `null` si está incompleta. */
  coverage: { targetCoveragePct: number; realCoveragePct: number | null; panelsSetByHand: boolean };
  hasBattery: boolean;
  /** `batteries`: solo si la propuesta las incluye (`hasBattery`); la fila guardada de una propuesta sin baterías no es equipo suyo. */
  equipment: { panels: EquipmentGroupSummary[]; inverters: EquipmentGroupSummary[]; batteries: EquipmentGroupSummary[] };
  /**
   * `dopExchangeRate`: la tasa RD$/US$ efectiva, para contestar en pesos y pasar a dólares un monto dictado en pesos.
   * Mano de obra y materiales: `laborUSDPerKWp` es lo que se guarda (`specs.installationUnitPriceUSD`) y `laborTotalUSD` su total
   * con los kWp actuales (el costo, antes de margen), que es la cifra que trae una hoja de costos.
   */
  pricing: { mode: string; marginPct: number; laborUSDPerKWp: number; laborTotalUSD?: number; dopExchangeRate: number };
  /** `exonerateITBIS` y `applyMargin` con los nombres de `upsert_item`: exento o gravado, y si el margen se le aplica. */
  customItems: { id: string; description: string; quantity: number; unitPriceUSD: number; exonerateITBIS: boolean; applyMargin: boolean; hideInQuotation?: true }[];
  customDiscounts: { id: string; description: string; type: string; value: number }[];
  /** Anexos que alguien añadió a mano (salen al final del PDF y se conservan al duplicar); las fichas del catálogo no cuentan. */
  manualAttachments: { count: number; titles?: string[] };
  completeness: ProposalCompleteness;
}

const MAX_LIST = 12;
const MAX_ATTACHMENT_TITLES = 5;
const MAX_ATTACHMENT_TITLE = 40;
const round = (value: number, decimals: number) => Math.round((value + Number.EPSILON) * 10 ** decimals) / 10 ** decimals;
const RATE_SOURCES = { reference: 'distributor_tariff', invoice: 'invoice', manual: 'manual' } as const;
const shortTitle = (title: string) => (title.length > MAX_ATTACHMENT_TITLE ? `${title.slice(0, MAX_ATTACHMENT_TITLE - 1)}…` : title);
const groups = (list: readonly Record<string, unknown>[] | undefined, magnitude: string): EquipmentGroupSummary[] =>
  (list ?? []).slice(0, MAX_LIST).map((group, index) => {
    const supplier = group.selectedSupplierInfo as { supplierName?: string } | undefined;
    return {
      index,
      brandModel: String(group.brandModel ?? ''),
      count: Number(group.count ?? 0),
      ...(typeof group[magnitude] === 'number' ? { magnitude: group[magnitude] as number } : {}),
      ...(typeof group.unitPriceUSD === 'number' ? { unitPriceUSD: group.unitPriceUSD } : {}),
      ...(typeof group.priceSource === 'string' ? { priceSource: group.priceSource } : {}),
      ...(supplier?.supplierName ? { supplierName: supplier.supplierName } : {}),
      ...(typeof group.catalogItemId === 'string' ? { catalogItemId: group.catalogItemId } : {}),
    };
  });

export function proposalStateSummary(project: ProjectSimulation, options: { open?: boolean; mode?: EnergyCalculationMode } = {}): ProposalStateSummary {
  const results = engineResults(project, options.mode);
  const specs = migrateLegacySpecs(project.specs);
  const assumptions = resolveAssumptions(project);
  const annualKWh = (project.monthlyConsumption ?? []).reduce((sum, value) => sum + (Number.isFinite(value) ? value : 0), 0);
  const chargeKind = tariffChargeKind(project.rates?.distributor, project.rates?.tariffCode);
  const usdPerKWh = Number.isFinite(project.rates?.energyCostPerKWh) ? project.rates.energyCostPerKWh : 0;
  const rateSource = RATE_SOURCES[project.rates?.energyRateSource as keyof typeof RATE_SOURCES];
  // El precio oficial en RD$ de la tarifa de referencia: el de su fila guardada, al consumo medio de la propuesta.
  const referenceTariff = rateSource === 'distributor_tariff' ? proposalBillingTariff(project.rates) : undefined;
  const officialDOP = referenceTariff ? averageBlockEnergyRateDOP(referenceTariff.energyBlocks, annualKWh / 12, referenceTariff.tariffCode) : undefined;
  const capacityKWp = (specs.panels ?? []).reduce((sum, group) => sum + (group.powerW || 0) * (group.count || 0), 0) / 1000;
  const manual = (project.customization?.attachedPdfs ?? []).filter((attachment) => attachment.origin !== 'catalog');
  return {
    id: project.id,
    name: project.client?.name ?? '',
    ...(project.client?.projectId ? { code: project.client.projectId } : {}),
    status: project.status,
    open: !!options.open,
    province: project.client?.province ?? '',
    distributor: project.rates?.distributor,
    tariffCode: project.rates?.tariffCode,
    ...(chargeKind === 'unknown' ? {} : chargeKind === 'demand' ? { tariffBillsDemand: true, demandInSavings: false as const } : { tariffBillsDemand: false }),
    energyPrice: { usdPerKWh: round(usdPerKWh, 4), dopPerKWh: round(officialDOP ?? usdPerKWh * assumptions.dopExchangeRate, 2), ...(rateSource ? { source: rateSource } : {}) },
    gridConnection: resolveGridConnection(project.rates ?? {}),
    netMeteringRegime: resolveNetMeteringRegime(project.rates?.netMeteringRegime),
    consumption: { annualKWh, estimated: isConsumptionEstimated(project) },
    coverage: {
      targetCoveragePct: assumptions.targetCoveragePct, realCoveragePct: results.complete ? Math.round(results.metrics.energyCoveragePct * 10) / 10 : null,
      panelsSetByHand: !specs.autoCalculatePanels,
    },
    hasBattery: !!specs.hasBattery,
    equipment: {
      panels: groups(specs.panels as never, 'powerW'),
      inverters: groups(specs.inverters as never, 'powerKW'),
      batteries: specs.hasBattery ? groups(specs.batteries as never, 'capacityKWh') : [],
    },
    pricing: {
      mode: specs.pricingMode ?? 'cost_matrix',
      marginPct: marginPctFromMultiplier(specs.saleMarginMultiplier),
      laborUSDPerKWp: assumptions.installationUsdPerKwp,
      ...(capacityKWp > 0 ? { laborTotalUSD: round(assumptions.installationUsdPerKwp * round(capacityKWp, 3), 2) } : {}),
      dopExchangeRate: assumptions.dopExchangeRate,
    },
    customItems: (project.financials?.customItems ?? []).slice(0, MAX_LIST).map((item) => ({
      id: item.id, description: item.description, quantity: item.quantity, unitPriceUSD: item.unitPriceUSD,
      exonerateITBIS: isItemItbisExonerated(item), applyMargin: appliesItemMargin(item), ...(item.hideInQuotation ? { hideInQuotation: true as const } : {}),
    })),
    customDiscounts: (project.financials?.customDiscounts ?? []).slice(0, MAX_LIST).map((d) => ({ id: d.id, description: d.description, type: d.type, value: d.value })),
    manualAttachments: {
      count: manual.length,
      ...(manual.length ? { titles: manual.slice(0, MAX_ATTACHMENT_TITLES).map((attachment) => shortTitle(`${attachment.title || attachment.fileName}${attachment.enabled === false ? ' (desactivado)' : ''}`)) } : {}),
    },
    completeness: proposalCompleteness(project),
  };
}

/** Avisos que el asistente debe repetir al usuario: nunca se presentan como cifras firmes. */
export function proposalWarnings(project: ProjectSimulation): string[] {
  const warnings: string[] = [];
  if (isConsumptionEstimated(project)) {
    warnings.push(`Consumo estimado: ${project.monthlyConsumption[0].toLocaleString('es-DO')} kWh/mes los doce meses (no se indicó consumo). Pide la factura o los consumos reales.`);
  }
  const specs = migrateLegacySpecs(project.specs);
  const inUse = [...(specs.panels ?? []), ...(specs.inverters ?? []), ...(specs.hasBattery ? specs.batteries ?? [] : [])].filter((g) => (g.count ?? 0) > 0);
  const generic = inUse.filter((g) => g.priceSource === 'generic' && typeof g.unitPriceUSD === 'number');
  if (generic.length) {
    warnings.push(`Precio genérico, sin proveedor: ${generic.map((g) => `${g.brandModel} (US$ ${g.unitPriceUSD!.toFixed(2)})`).join(', ')}. Confírmalo con una oferta de proveedor antes de enviar la propuesta.`);
  }
  for (const reason of proposalCompleteness(project).reasons) warnings.push(`Incompleta: ${reason.message}`);
  return warnings;
}

export interface EditableFieldPath {
  /** Patrón de la ruta: `[n]` es el índice de un elemento de la lista. */
  path: string;
  label: string;
  type: ProjectFieldDefinition['type'];
  min?: number;
  max?: number;
  /** Unidad del valor (`US$/kWh`, `US$/kWp`, `%`, `RD$/US$`…), del registro de campos. */
  unit?: string;
  values?: readonly (string | boolean)[];
  optional?: boolean;
  note?: string;
}

/** Rutas que admite `edit_proposal` con `set`, generadas del registro (lo de solo lectura queda fuera). */
export function editableFieldPaths(): EditableFieldPath[] {
  return PROJECT_FIELDS.filter((def) => !def.readOnly).map((def) => ({
    path: def.path.replace(/\[\]/g, '[n]'),
    label: def.label,
    type: def.type,
    ...(def.min !== undefined ? { min: def.min } : {}),
    ...(def.max !== undefined ? { max: def.max } : {}),
    ...(def.unit ? { unit: def.unit } : {}),
    ...(def.values ? { values: def.values } : {}),
    ...(def.optional ? { optional: true } : {}),
  }));
}

/**
 * Las rutas editables en una línea por sección («specs.panels[n]: brandModel, powerW…»), para la descripción del esquema.
 * Con `units`, cada campo lleva su unidad entre paréntesis («energyCostPerKWh (US$/kWh)»): `money` solo donde hay una moneda
 * (montos en US$ o RD$ y la tasa), `all` en todos los que tienen unidad. Sin la opción, el texto de siempre.
 */
export function editablePathsDigest(options: { units?: 'money' | 'all' } = {}): string {
  const bySection = new Map<string, string[]>();
  for (const { path, unit } of editableFieldPaths()) {
    const at = path.lastIndexOf('.');
    const [section, name] = at < 0 ? [path, ''] : [path.slice(0, at), path.slice(at + 1)];
    const shown = unit && (options.units === 'all' || (options.units === 'money' && unit.includes('$')));
    const field = name && shown ? `${name} (${unit})` : name;
    const list = bySection.get(section) ?? [];
    if (field) list.push(field);
    bySection.set(section, list);
  }
  return [...bySection.entries()].map(([section, fields]) => (fields.length ? `${section}: ${fields.join(', ')}` : section)).join('; ');
}
