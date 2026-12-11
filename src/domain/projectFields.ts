/**
 * Registro de campos editables de una propuesta (F2a2; ADR 0004, «Registro de campos y transacción»). Dominio puro: sin
 * React ni Zustand. Una entrada por opción editable con ruta estable, etiqueta en español, tipo, rango o valores
 * permitidos, dependencias, ancla del dock (id del control, para el resaltado de F5a) y sección. De aquí salen la
 * validación de `applyProjectEdits` y las etiquetas de su diff; en F3 saldrán también el esquema de las herramientas.
 *
 * Rutas: `seccion.campo`, con índices entre corchetes para listas (`specs.panels[0].count`, `monthlyConsumption[3]`). El
 * registro guarda el patrón (`specs.panels[].count`). Los rangos son los del valor GUARDADO que el motor usa tal cual
 * (`ASSUMPTION_RULES`, `shared/netMetering`, `shared/offGridSupply`…): fuera de ellos el motor resolvería otro número y el
 * diff mentiría.
 */
import type { ProjectSimulation } from '../types';
import { ASSUMPTION_RULES } from '../../shared/assumptions';
import { MAX_GRID_USE_CHARGE_DOP_PER_KWH, NET_METERING_REGIMES, resolveNetMeteringRegime } from '../../shared/netMetering';
import { GRID_CONNECTION_MODES, resolveGridConnection } from '../../shared/gridConnection';
import { MAX_GENERATOR_COST_PER_KWH, SUPPLY_ALTERNATIVES, storedSupplyAlternative } from '../../shared/offGridSupply';
import { ENERGY_RATE_SOURCES, FIXED_CHARGE_TIER_BASES, MAX_SETTLEMENT_DOP_PER_KWH } from '../../shared/tariffBilling';
import { BATTERY_PCT_RANGE } from '../../shared/projectDefaults';
import { RD_PROVINCES } from '../data/rdProvinces';

/** Consumo diurno del perfil de carga (%): el rango del deslizador del dock. */
export const DAYTIME_MIN = 15;
export const DAYTIME_MAX = 95;

/** Sección del simulador donde vive el control: las del dock más la pestaña de energía y el documento. */
export type ProjectFieldSection = 'client' | 'rates' | 'equipment' | 'costs' | 'financials' | 'energy' | 'document';
export type ProjectFieldType = 'string' | 'number' | 'boolean' | 'enum' | 'date' | 'numberList' | 'list' | 'object';
/**
 * Cómo se escribe hoy el campo:
 * - `control`: tiene un control propio en el simulador;
 * - `action`: lo escribe una acción del simulador junto con otro campo («Aplicar tarifa oficial», «Mejor proveedor», «Obtener radiación»…);
 * - `hidden`: sin control en el simulador (asistente, agentes, factura, importación, texto del PDF);
 * - `derived`: solo lo escriben las reglas o la lista que lo contiene (de solo lectura por ruta).
 */
export type ProjectFieldOrigin = 'control' | 'action' | 'hidden' | 'derived';

export interface FieldRequirement {
  /** Ruta registrada de la que depende. */
  path: string;
  /** Valor (efectivo) que exige. */
  value: unknown;
  /** `activate`: la transacción lo fija como cambio derivado; `reject`: la edición se rechaza si no se cumple. */
  resolve: 'activate' | 'reject';
  /** Solo cuando el valor nuevo cumple esto (p. ej. una lista no vacía). */
  when?: (value: unknown) => boolean;
}

export interface ProjectFieldDefinition {
  /** Patrón de la ruta (`specs.panels[].count`). */
  path: string;
  label: string;
  section: ProjectFieldSection;
  type: ProjectFieldType;
  origin: ProjectFieldOrigin;
  /** Número: cotas inclusivas; `exclusiveMin`: el mínimo no vale (0 = «sin dato»). */
  min?: number;
  max?: number;
  exclusiveMin?: boolean;
  integer?: boolean;
  /**
   * Unidad del valor guardado (`US$/kWh`, `US$/kWp`, `US$`, `RD$/kWh`, `RD$/US$`, `%`, `kWh`…). Todo campo numérico la lleva,
   * salvo las cantidades. De ella sale la moneda del campo (`fieldCurrency`): lo que empieza por `US$` es un monto en dólares.
   */
  unit?: string;
  /** Enum: valores permitidos. */
  values?: readonly (string | boolean)[];
  /** Texto: largo máximo y mínimo. */
  maxLength?: number;
  minLength?: number;
  /** Lista de números: largo exacto. Lista de registros: tamaño. */
  length?: number;
  minItems?: number;
  maxItems?: number;
  /** Admite `undefined` (borrar el dato: «Hoy» en la fecha, sin costo de generador…). */
  optional?: boolean;
  requires?: readonly FieldRequirement[];
  /** Valor efectivo que leen las dependencias (régimen o conexión resueltos), cuando no es el guardado tal cual. */
  effective?: (project: ProjectSimulation) => unknown;
  /** Id del control en el DOM (`{i}` = índice del grupo). Sin él, `anchorNote` dice por qué. */
  anchor?: string;
  anchorNote?: string;
  /** Solo lectura por ruta: lo escriben las reglas o la lista que lo contiene. */
  readOnly?: boolean;
  /** El diff no entra dentro del valor (objetos de la tarifa, del proveedor…). */
  leaf?: boolean;
  /** Etiquetas de cada posición de una lista de números (meses). */
  itemLabels?: readonly string[];
  /** Valor válido de ejemplo cuando el tipo no lo deduce (prueba del registro). */
  sample?: unknown;
  note?: string;
}

const MONTHS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'] as const;
const DISTRIBUTORS = ['EDEESTE', 'EDESUR', 'EDENORTE', 'CEPM'] as const;
const rule = (key: keyof typeof ASSUMPTION_RULES) => {
  const r = ASSUMPTION_RULES[key];
  return { min: 0, max: r.max, exclusiveMin: r.zeroIsMissing, integer: r.integer };
};
const nonEmpty = (value: unknown) => Array.isArray(value) && value.length > 0;
const isSet = (value: unknown) => value !== undefined;
const nonBlank = (value: unknown) => typeof value === 'string' && value.trim() !== '';
const NEEDS_BATTERY: FieldRequirement = { path: 'specs.hasBattery', value: true, resolve: 'activate' };
const NEEDS_DIRECT_PRICE: FieldRequirement = { path: 'specs.pricingMode', value: 'direct_watt', resolve: 'activate' };
const NEEDS_OFF_GRID: FieldRequirement = { path: 'rates.gridConnection', value: 'off_grid', resolve: 'reject' };
const NEEDS_SIE007: FieldRequirement = { path: 'rates.netMeteringRegime', value: 'sie007_2026', resolve: 'reject' };
const NEEDS_LEGACY: FieldRequirement = { path: 'rates.netMeteringRegime', value: 'legacy_retention', resolve: 'reject' };
/** Ids del catálogo de fábrica (`DEFAULT_EQUIPMENT_CATALOG`) con que la prueba del registro elige un modelo por ruta. */
const CATALOG_SAMPLE = { panels: 'eq-mod-cs-595', inverters: 'eq-inv-luxpower-10k', batteries: 'eq-bat-hinaess-16k' } as const;
const GROUP_IN_SECTION = 'Grupo de la lista: sin id estable por fila (el id del campo sale de React.useId); ancla de la sección.';

type Def = ProjectFieldDefinition;
const text = (path: string, label: string, section: Def['section'], origin: Def['origin'], extra: Partial<Def> = {}): Def =>
  ({ path, label, section, type: 'string', origin, maxLength: 200, ...extra });
const num = (path: string, label: string, section: Def['section'], origin: Def['origin'], extra: Partial<Def> = {}): Def =>
  ({ path, label, section, type: 'number', origin, ...extra });
const bool = (path: string, label: string, section: Def['section'], origin: Def['origin'], extra: Partial<Def> = {}): Def =>
  ({ path, label, section, type: 'boolean', origin, ...extra });
const choice = (path: string, label: string, section: Def['section'], origin: Def['origin'], values: readonly (string | boolean)[], extra: Partial<Def> = {}): Def =>
  ({ path, label, section, type: 'enum', origin, values, ...extra });
const derived = (path: string, label: string, section: Def['section'], type: Def['type'] = 'object', extra: Partial<Def> = {}): Def =>
  ({ path, label, section, type, origin: 'derived', readOnly: true, leaf: true, ...extra });

/** Campos internos de un grupo de equipos: los escribe la lista entera (selección del catálogo, proveedor, «+»). */
function groupInternals(list: 'panels' | 'inverters' | 'batteries', noun: string): Def[] {
  const at = (field: string) => `specs.${list}[].${field}`;
  const defs: Def[] = [
    derived(at('id'), `Identificador del grupo (${noun})`, 'equipment', 'string'),
    text(at('catalogItemId'), `Equipo del catálogo (${noun})`, 'equipment', 'action', {
      minLength: 1, maxLength: 120, optional: true, anchor: 'dock-equipment', anchorNote: 'Selector del catálogo de la fila (sin id estable por fila).',
      sample: CATALOG_SAMPLE[list],
      note: 'Elegir un modelo del catálogo por su id: el dominio escribe el grupo entero como el selector del dock (buildCatalogSelectionUpdate, editIntents).',
    }),
    derived(at('manualModel'), `Modelo escrito a mano (${noun})`, 'equipment', 'boolean'),
    derived(at('requestedModel'), `Modelo pedido (${noun})`, 'equipment', 'string'),
    derived(at('priceSource'), `Procedencia del precio (${noun})`, 'equipment', 'enum'),
    derived(at('genericPriceInfo'), `Precio genérico copiado (${noun})`, 'equipment'),
    derived(at('selectedSupplierInfo'), `Proveedor elegido (${noun})`, 'equipment'),
    derived(at('weightKilos'), `Peso (${noun})`, 'equipment', 'number', { unit: 'kg' }),
  ];
  if (list === 'panels') defs.push(
    derived(at('efficiencyPct'), 'Eficiencia del modelo de panel', 'equipment', 'number', { unit: '%' }),
    derived(at('tempCoeff'), 'Coef. de temperatura del modelo de panel', 'equipment', 'number', { unit: '%/°C' }),
    derived(at('annualDegradation'), 'Degradación del modelo de panel', 'equipment', 'number', { unit: '%' }),
  );
  if (list === 'inverters') defs.push(derived(at('efficiencyPct'), 'Eficiencia del modelo de inversor', 'equipment', 'number', { unit: '%' }));
  if (list === 'batteries') defs.push(
    derived(at('lifespanYears'), 'Vida útil del modelo de batería', 'equipment', 'number', { unit: 'años' }),
    derived(at('replacementCostUSD'), 'Reemplazo del modelo de batería', 'equipment', 'number', { unit: 'US$' }),
  );
  return defs;
}

/** Lista de grupos y sus campos editables (marca, magnitud, cantidad y precio unitario). */
function equipmentGroup(list: 'panels' | 'inverters' | 'batteries'): Def[] {
  const kind = { panels: 'panel', inverters: 'inverter', batteries: 'battery' }[list];
  const noun = { panels: 'panel', inverters: 'inversor', batteries: 'batería' }[list];
  const plural = { panels: 'Paneles', inverters: 'Inversores', batteries: 'Baterías' }[list];
  const requires = list === 'batteries' ? [NEEDS_BATTERY] : undefined;
  // Borrar un dato opcional de la batería (costo, profundidad, eficiencia) no la incluye: solo un valor escrito.
  const requiresWhenSet = list === 'batteries' ? [{ ...NEEDS_BATTERY, when: isSet }] : undefined;
  const at = (field: string) => `specs.${list}[].${field}`;
  const magnitude: Def = list === 'panels'
    ? num(at('powerW'), 'Potencia del panel (W)', 'equipment', 'control', { unit: 'W', min: 0, max: 2000, exclusiveMin: true, anchorNote: GROUP_IN_SECTION, anchor: 'dock-equipment' })
    : list === 'inverters'
      ? num(at('powerKW'), 'Potencia del inversor (kW)', 'equipment', 'control', { unit: 'kW', min: 0, max: 1000, exclusiveMin: true, anchorNote: GROUP_IN_SECTION, anchor: 'dock-equipment' })
      : num(at('capacityKWh'), 'Capacidad de la batería (kWh)', 'equipment', 'control', { unit: 'kWh', min: 0, max: 1000, exclusiveMin: true, requires, anchorNote: GROUP_IN_SECTION, anchor: 'dock-equipment' });
  const defs: Def[] = [
    {
      path: `specs.${list}`, label: plural, section: 'equipment', type: 'list', origin: 'control', minItems: 1, maxItems: 12,
      anchor: 'dock-equipment', anchorNote: 'Modelo, «+» y quitar de la lista; ancla de la sección.',
      ...(list === 'batteries' ? { requires: [{ ...NEEDS_BATTERY, when: nonEmpty }] } : {}),
    },
    text(at('brandModel'), `Marca y modelo del ${noun}`, 'equipment', 'control', { minLength: 1, requires, anchor: 'dock-equipment', anchorNote: GROUP_IN_SECTION }),
    magnitude,
    num(at('count'), `Cantidad de ${plural.toLowerCase()}`, 'equipment', 'control', { min: 1, max: 10000, integer: true, requires, anchor: 'dock-equipment', anchorNote: GROUP_IN_SECTION }),
    num(at('unitPriceUSD'), `Costo unitario del ${noun} (USD)`, 'equipment', 'control', { unit: 'US$', min: 0, max: 1_000_000, optional: true, requires: requiresWhenSet, anchor: `pd-cost-${kind}-{i}` }),
    ...groupInternals(list, noun),
  ];
  if (list === 'batteries') defs.push(
    num(at('dodPct'), 'Profundidad de descarga', 'equipment', 'control', { unit: '%', ...BATTERY_PCT_RANGE, optional: true, requires: requiresWhenSet, anchor: 'dock-battery-dod', note: 'El dock edita la del grupo principal.' }),
    num(at('efficiencyPct'), 'Eficiencia de carga', 'equipment', 'control', { unit: '%', ...BATTERY_PCT_RANGE, optional: true, requires: requiresWhenSet, anchor: 'dock-battery-efficiency', note: 'El dock edita la del grupo principal.' }),
  );
  return defs;
}

/** Ítems extra y descuentos de la cotización. */
const customItems: Def[] = [
  { path: 'financials.customItems', label: 'Ítems extra', section: 'financials', type: 'list', origin: 'control', minItems: 0, maxItems: 30, anchor: 'dock-financials', anchorNote: 'Agregar y quitar ítems; ancla de la sección.' },
  derived('financials.customItems[].id', 'Identificador del ítem', 'financials', 'string'),
  text('financials.customItems[].description', 'Descripción del ítem', 'financials', 'control', { anchor: 'dock-financials', anchorNote: 'Fila de la lista sin id estable.' }),
  num('financials.customItems[].quantity', 'Cantidad del ítem', 'financials', 'control', { min: 0, max: 1_000_000, anchor: 'dock-financials', anchorNote: 'Fila de la lista sin id estable.' }),
  text('financials.customItems[].unit', 'Unidad del ítem', 'financials', 'control', { maxLength: 10, optional: true, anchor: 'dock-financials', anchorNote: 'Fila de la lista sin id estable.' }),
  num('financials.customItems[].unitPriceUSD', 'Precio unitario del ítem (USD)', 'financials', 'control', { unit: 'US$', min: 0, max: 10_000_000, anchor: 'dock-financials', anchorNote: 'Fila de la lista sin id estable.' }),
  bool('financials.customItems[].exonerateITBIS', 'Ítem exento de ITBIS', 'financials', 'control', { anchor: 'dock-financials', anchorNote: 'Fila de la lista sin id estable.' }),
  bool('financials.customItems[].applyMargin', 'Ítem con margen', 'financials', 'control', { optional: true, anchor: 'dock-financials', anchorNote: 'Fila de la lista sin id estable.' }),
  bool('financials.customItems[].hideInQuotation', 'Ítem oculto en la cotización', 'financials', 'control', { optional: true, anchor: 'dock-financials', anchorNote: 'Fila de la lista sin id estable.' }),
  derived('financials.customItems[].applyITBIS', 'ITBIS del ítem (alias antiguo)', 'financials', 'boolean', { note: 'Lo escribe «ITBIS exento» junto con exonerateITBIS.' }),
  { path: 'financials.customDiscounts', label: 'Descuentos', section: 'financials', type: 'list', origin: 'control', minItems: 0, maxItems: 30, anchor: 'dock-financials', anchorNote: 'Agregar y quitar descuentos; ancla de la sección.' },
  derived('financials.customDiscounts[].id', 'Identificador del descuento', 'financials', 'string'),
  text('financials.customDiscounts[].description', 'Motivo del descuento', 'financials', 'control', { anchor: 'dock-financials', anchorNote: 'Fila de la lista sin id estable.' }),
  choice('financials.customDiscounts[].type', 'Tipo de descuento', 'financials', 'control', ['fixed', 'percentage'], { anchor: 'dock-financials', anchorNote: 'Fila de la lista sin id estable.' }),
  num('financials.customDiscounts[].value', 'Valor del descuento', 'financials', 'control', { min: 0, max: 10_000_000, anchor: 'dock-financials', anchorNote: 'Fila de la lista sin id estable.' }),
  choice('financials.customDiscounts[].target', 'Destino del descuento', 'financials', 'control', ['general', 'equipment'], { optional: true, anchor: 'dock-financials', anchorNote: 'Fila de la lista sin id estable.' }),
];

export const PROJECT_FIELDS: readonly ProjectFieldDefinition[] = [
  // ── Proyecto y cliente ──
  text('client.name', 'Nombre del cliente', 'client', 'control', { minLength: 1, anchor: 'pd-cli-name' }),
  text('client.location', 'Ubicación', 'client', 'control', { anchor: 'pd-cli-location' }),
  text('client.address', 'Dirección', 'client', 'control', { maxLength: 300, optional: true, anchor: 'pd-cli-address' }),
  text('client.contactPhone', 'Teléfono', 'client', 'control', { maxLength: 60, optional: true, anchor: 'pd-cli-phone', note: 'Espejo en customization.clientPhone.' }),
  text('client.contactPerson', 'Atención', 'client', 'control', { maxLength: 120, optional: true, anchor: 'pd-cli-contact', note: 'Espejo en customization.contactName.' }),
  choice('client.solarSourceMode', 'Radiación solar', 'client', 'control', ['province', 'gps'], { optional: true, anchor: 'pd-cli-source-label' }),
  choice('client.province', 'Provincia', 'client', 'control', RD_PROVINCES.map((province) => province.name), {
    anchor: 'pd-cli-province', note: 'Cambiar de provincia borra la radiación propia (customMonthlyHSP), por el dock o por ruta (editIntents, F2b).',
  }),
  text('client.coordinates', 'Coordenadas (latitud, longitud)', 'client', 'control', { maxLength: 60, optional: true, anchor: 'pd-cli-coords', requires: [{ path: 'client.solarSourceMode', value: 'gps', resolve: 'activate', when: nonBlank }] }),
  { path: 'client.customMonthlyHSP', label: 'Radiación mensual propia (HSP)', section: 'client', type: 'numberList', origin: 'action', unit: 'HSP', length: 12, min: 0, max: 12, optional: true, leaf: true, itemLabels: MONTHS, anchorNote: '«Obtener radiación» (consulta a NASA, botón sin id).' },
  text('client.projectId', 'ID proyecto', 'client', 'control', { minLength: 1, maxLength: 60, anchor: 'pd-cli-id' }),
  text('client.quoteNumber', 'Cotización', 'client', 'control', { maxLength: 60, optional: true, anchor: 'pd-cli-quote' }),
  { path: 'client.quoteDate', label: 'Fecha de emisión', section: 'client', type: 'date', origin: 'control', optional: true, anchor: 'pd-cli-date', note: '«Hoy» la borra (undefined).' },
  text('client.company', 'Empresa del cliente', 'client', 'hidden', { optional: true }),
  text('client.contactEmail', 'Correo del cliente', 'client', 'hidden', { optional: true, note: 'Se edita en el texto del PDF; espejo en customization.clientEmail.' }),
  num('client.quoteValidityDays', 'Vigencia de la cotización (días)', 'client', 'hidden', { unit: 'días', ...rule('quoteValidityDays'), optional: true }),
  text('client.rnc', 'RNC', 'client', 'hidden', { maxLength: 60, optional: true }),
  text('client.nic', 'NIC', 'client', 'hidden', { maxLength: 60, optional: true }),
  text('client.nis', 'NIS', 'client', 'hidden', { maxLength: 60, optional: true }),
  text('client.contractNumber', 'Número de contrato', 'client', 'hidden', { maxLength: 60, optional: true }),
  text('client.circuit', 'Circuito', 'client', 'hidden', { maxLength: 60, optional: true }),
  text('client.meterNumber', 'Número de medidor', 'client', 'hidden', { maxLength: 60, optional: true }),
  text('client.voltagePhase', 'Voltaje y fases', 'client', 'hidden', { maxLength: 60, optional: true }),
  choice('client.distributor', 'Distribuidora (copia del cliente)', 'client', 'hidden', DISTRIBUTORS, { optional: true, note: 'Duplicada con rates.distributor: el PDF y la cotización la leen primero (revisión, M8; F2b).' }),
  text('client.tariffCode', 'Tarifa (copia del cliente)', 'client', 'hidden', { maxLength: 20, optional: true, note: 'Duplicada con rates.tariffCode (revisión, M8; F2b).' }),

  // ── Tarifas ──
  choice('rates.distributor', 'Distribuidora', 'rates', 'control', DISTRIBUTORS, { anchor: 'pd-rates-distributor', note: 'Mapea el código de tarifa y pone el precio de referencia y el perfil de carga recomendado (planDistributorChange; por ruta, editIntents).' }),
  text('rates.tariffCode', 'Tarifa', 'rates', 'control', { minLength: 1, maxLength: 20, anchor: 'pd-rates-tariff', note: 'Pone el precio de referencia y el perfil recomendado (planTariffChange; por ruta, editIntents), salvo que el lote fije el precio o el perfil.' }),
  num('rates.energyCostPerKWh', 'Precio kWh (USD)', 'rates', 'control', { unit: 'US$/kWh', min: 0, max: 10, anchor: 'pd-rates-kwh' }),
  choice('rates.energyRateSource', 'Procedencia del precio kWh', 'rates', 'action', ENERGY_RATE_SOURCES, { optional: true, anchorNote: 'Lo escribe «Aplicar tarifa oficial» o la regla del precio (applyProjectEdit).' }),
  { path: 'rates.billingTariff', label: 'Fila de la tarifa (bloques y cargo fijo)', section: 'rates', type: 'object', origin: 'action', optional: true, leaf: true, anchorNote: 'Lo escribe «Aplicar tarifa oficial» o el cambio de tarifa.' },
  num('rates.targetCoveragePct', 'Cobertura objetivo', 'rates', 'control', { unit: '%', ...rule('targetCoveragePct'), anchor: 'pd-rates-coverage' }),
  choice('rates.gridConnection', 'Conexión a la red', 'rates', 'control', GRID_CONNECTION_MODES, { optional: true, anchor: 'pd-rates-connection', effective: (p) => resolveGridConnection(p.rates) }),
  bool('rates.isZeroExport', 'Inyección cero', 'rates', 'action', { optional: true, anchorNote: 'Se escribe con «Conexión a la red» (gridConnectionFields).' }),
  choice('rates.supplyAlternative', 'Alternativa de suministro', 'rates', 'control', SUPPLY_ALTERNATIVES, { optional: true, anchor: 'pd-rates-supply', requires: [NEEDS_OFF_GRID], effective: (p) => storedSupplyAlternative(p.rates) }),
  num('rates.generatorCostPerKWh', 'Costo generador kWh (USD)', 'rates', 'control', {
    unit: 'US$/kWh', min: 0, max: MAX_GENERATOR_COST_PER_KWH, exclusiveMin: true, optional: true, anchor: 'pd-rates-generator',
    requires: [NEEDS_OFF_GRID, { path: 'rates.supplyAlternative', value: 'generator', resolve: 'reject' }],
  }),
  choice('rates.netMeteringRegime', 'Régimen de medición neta', 'rates', 'control', NET_METERING_REGIMES, {
    optional: true, anchor: 'pd-rates-regime', effective: (p) => resolveNetMeteringRegime(p.rates.netMeteringRegime), note: 'La política de la organización puede ocultar el selector.',
  }),
  num('rates.gridUseChargeDOPPerKWh', 'Cargo uso de red (RD$/kWh)', 'rates', 'control', { unit: 'RD$/kWh', min: 0, max: MAX_GRID_USE_CHARGE_DOP_PER_KWH, optional: true, anchor: 'pd-rates-grid-charge', requires: [NEEDS_SIE007] }),
  num('rates.gridExportFeePct', 'Cargo exportación', 'rates', 'control', { unit: '%', ...rule('gridExportFeePct'), anchor: 'pd-rates-export', requires: [NEEDS_LEGACY] }),
  bool('rates.legacyAnnualSettlement', 'Liquidar excedente anual', 'rates', 'control', { optional: true, anchor: 'pd-rates-legacy-settlement', requires: [NEEDS_LEGACY] }),
  derived('rates.legacyAnnualSettlementDOPPerKWh', 'Precio de la liquidación del régimen anterior', 'rates', 'number', { unit: 'RD$/kWh', note: 'Lo siembra reconcileLegacySettlement al activar la liquidación.' }),
  num('rates.annualCreditSettlementDOPPerKWh', 'Liquidación anual (RD$/kWh)', 'rates', 'control', { unit: 'RD$/kWh', min: 0, max: MAX_SETTLEMENT_DOP_PER_KWH, optional: true, anchor: 'pd-rates-settlement' }),
  choice('rates.fixedChargeTierBasis', 'Rango cargo fijo', 'rates', 'control', FIXED_CHARGE_TIER_BASES, { optional: true, anchor: 'pd-rates-fixed-tier' }),
  num('rates.annualEnergyInflationPct', 'Inflación de la energía', 'rates', 'hidden', { unit: '%', ...rule('annualEnergyInflationPct') }),
  num('rates.usdExchangeRate', 'Tasa RD$/US$ de la tarifa', 'rates', 'hidden', { unit: 'RD$/US$', ...rule('dopExchangeRate'), note: 'La tasa efectiva es specs.dopExchangeRate.' }),
  choice('rates.currency', 'Moneda', 'rates', 'hidden', ['USD', 'DOP'], { note: 'Sin efecto en el cálculo.' }),
  choice('specs.loadProfilePreset', 'Perfil de carga', 'rates', 'control', ['residential', 'commercial', 'industrial', 'custom'], { optional: true, anchor: 'pd-rates-profile', note: 'Un perfil fija a la vez daytimeLoadRatio y daytimeSelfConsumptionRatio (loadProfileChange).' }),
  num('specs.daytimeLoadRatio', 'Consumo diurno', 'rates', 'control', { unit: '%', min: DAYTIME_MIN, max: DAYTIME_MAX, optional: true, anchor: 'pd-rates-daytime' }),
  num('specs.daytimeSelfConsumptionRatio', 'Consumo diurno (alias)', 'rates', 'action', { unit: '%', min: 0, max: 100, optional: true, anchorNote: 'Lo escribe el perfil de carga junto con daytimeLoadRatio.' }),
  bool('specs.showSelfConsumptionBreakdown', 'Autoconsumo en gráficos', 'rates', 'control', { optional: true, anchor: 'pd-rates-show-label', note: 'También en la pestaña Energía (Autoconsumo/Clásico).' }),

  // ── Equipamiento ──
  bool('specs.isDetailed', 'Modo de equipamiento manual', 'equipment', 'control', { anchor: 'dock-equipment-mode' }),
  num('specs.systemLosses', 'Pérdidas del sistema', 'equipment', 'control', { unit: '%', ...rule('systemLossesPct'), anchor: 'dock-equipment-losses' }),
  bool('specs.autoCalculatePanels', 'Auto-calcular paneles', 'equipment', 'control', { optional: true, anchor: 'dock-equipment', anchorNote: 'Interruptor sin id; ancla de la sección.' }),
  choice('specs.sizingBasis', 'Base de dimensionado de paneles', 'equipment', 'hidden', ['average', 'peak_month'], {
    optional: true, note: 'Sin el campo, el consumo real del año (lo guardado); las propuestas nuevas, el mes pico como promedio (domain/sizing, ADR 0009).',
  }),
  ...equipmentGroup('panels'),
  num('specs.panelEfficiency', 'Eficiencia del panel', 'equipment', 'control', { unit: '%', min: 0, max: 100, anchor: 'dock-panel-efficiency' }),
  num('specs.tempCoeff', 'Coef. de temperatura', 'equipment', 'control', { unit: '%/°C', min: -5, max: 5, anchor: 'dock-panel-temp-coeff' }),
  num('specs.annualDegradation', 'Degradación anual', 'equipment', 'control', { unit: '%', ...rule('annualDegradationPct'), anchor: 'dock-panel-degradation' }),
  ...equipmentGroup('inverters'),
  bool('specs.hasBattery', 'Incluir batería', 'equipment', 'control', { anchor: 'dock-battery-label' }),
  ...equipmentGroup('batteries'),
  num('specs.batteryReplacementCostUSD', 'Reemplazo año 10 (USD)', 'equipment', 'control', { unit: 'US$', min: 0, max: 10_000_000, optional: true, anchor: 'dock-battery-replacement', requires: [NEEDS_BATTERY] }),
  num('specs.batteryLifespanYears', 'Vida útil de la batería (años)', 'equipment', 'hidden', { unit: 'años', ...rule('batteryReplacementYear'), optional: true, requires: [NEEDS_BATTERY] }),
  num('specs.batteryNightLoadSharePct', 'Carga nocturna cubierta por batería', 'equipment', 'hidden', { unit: '%', min: 0, max: 100, optional: true, note: 'Sin lector en el motor.' }),
  num('specs.batteryCostUSD', 'Costo total de baterías (antiguo)', 'equipment', 'hidden', { unit: 'US$', min: 0, max: 10_000_000, optional: true, note: 'Sin efecto con grupos de baterías.' }),
  num('specs.inverterEfficiencyPct', 'Eficiencia del inversor (sistema)', 'equipment', 'hidden', { unit: '%', min: 0, max: 100, optional: true }),
  text('specs.installationServicesDesc', 'Descripción de la instalación', 'equipment', 'hidden', { maxLength: 2000, optional: true }),

  // ── Margen y mano de obra (la sección «costs» del dock) ──
  choice('specs.pricingMode', 'Fijación de precio', 'costs', 'control', ['cost_matrix', 'direct_watt'], { optional: true, anchor: 'pd-pricing-mode', note: 'Al pasar a Directo se escriben también $/W y $/kWp sugeridos de la matriz de costos (dock y ruta).' }),
  num('specs.dopExchangeRate', 'Tasa DOP/USD', 'costs', 'control', { unit: 'RD$/US$', ...rule('dopExchangeRate'), optional: true, anchor: 'pd-dop-rate' }),
  num('specs.saleMarginMultiplier', 'Factor de venta (margen)', 'costs', 'control', {
    unit: 'factor', ...rule('saleMarginMultiplier'), optional: true, anchor: 'pd-margin', note: 'Factor (1,25 = 25 %). El dock muestra y teclea el margen en %; la conversión vive en el dominio (rules/pricingRules, intención marginPct).',
  }),
  num('specs.installationUnitPriceUSD', 'Mano de obra y materiales (USD/kWp)', 'costs', 'control', { unit: 'US$/kWp', ...rule('installationUsdPerKwp'), optional: true, anchor: 'pd-cost-installation' }),
  bool('specs.autoSupplierPricing', 'Mejor proveedor', 'equipment', 'action', { optional: true, anchorNote: 'Botón «Mejor proveedor»: true escribe también precio y proveedor de cada grupo principal (dock y ruta).' }),
  num('specs.pricePerWattUSD', 'Precio por W (USD)', 'costs', 'control', { unit: 'US$/W', min: 0.1, max: ASSUMPTION_RULES.pricePerWattUSD.max, anchor: 'pd-price-w', requires: [NEEDS_DIRECT_PRICE], note: '$/kWp se escribe a la vez (wattPricePatch; por ruta, editIntents).' }),
  num('specs.pricePerKWpUSD', 'Precio por kWp (USD)', 'costs', 'control', { unit: 'US$/kWp', min: 100, max: ASSUMPTION_RULES.pricePerWattUSD.max * 1000, optional: true, anchor: 'pd-price-kwp', requires: [NEEDS_DIRECT_PRICE] }),
  choice('specs.directPriceSurplusTarget', 'Destino del excedente', 'costs', 'control', ['margin', 'labor'], { optional: true, anchor: 'pd-surplus-label', requires: [NEEDS_DIRECT_PRICE] }),

  // ── Finanzas ──
  bool('financials.applyLey5707', 'Ley 57-07 · ISR 40%', 'financials', 'control', { anchor: 'pd-ley5707' }),
  bool('financials.applyITBISExemption', 'ITBIS exento', 'financials', 'control', { anchor: 'pd-itbis' }),
  num('financials.discountRatePct', 'Tasa de descuento', 'financials', 'control', { unit: '%', ...rule('discountRatePct'), anchor: 'pd-discount-rate' }),
  ...customItems,
  num('financials.projectLifespanYears', 'Vida del proyecto (años)', 'financials', 'hidden', { unit: 'años', ...rule('projectLifespanYears') }),
  num('financials.co2FactorKgPerKWh', 'Factor de CO₂ (kg/kWh)', 'financials', 'hidden', { unit: 'kg/kWh', ...rule('co2FactorKgPerKWh') }),
  num('financials.pricePerWattUSD', 'Precio por W de las finanzas (USD)', 'financials', 'hidden', { unit: 'US$/W', ...rule('pricePerWattUSD') }),
  derived('financials.customCostUSD', 'Costo manual (caso auditado)', 'financials', 'number', { unit: 'US$' }),
  derived('financials.customLey5707CreditUSD', 'Crédito Ley 57-07 manual (caso auditado)', 'financials', 'number', { unit: 'US$' }),
  derived('financials.customITBISSavedUSD', 'ITBIS ahorrado manual (caso auditado)', 'financials', 'number', { unit: 'US$' }),

  // ── Energía (pestaña) ──
  { path: 'monthlyConsumption', label: 'Consumo mensual (kWh)', section: 'energy', type: 'numberList', origin: 'control', unit: 'kWh', length: 12, min: 0, max: 10_000_000, leaf: true, itemLabels: MONTHS, anchorNote: 'Tabla de la pestaña Energía, sin id por mes; «A todos» escribe los 12.' },
  num('monthlyConsumption[]', 'Consumo mensual (kWh)', 'energy', 'control', { unit: 'kWh', min: 0, max: 10_000_000, anchorNote: 'Celda de la tabla de la pestaña Energía, sin id.' }),

  // ── Espejos y procedencia (solo lectura) ──
  derived('customization.contactName', 'Atención (en el documento)', 'document', 'string'),
  derived('customization.clientPhone', 'Teléfono (en el documento)', 'document', 'string'),
  derived('customization.clientEmail', 'Correo (en el documento)', 'document', 'string'),
  derived('aiSource.consumptionSource', 'Procedencia del consumo', 'energy', 'string'),
];

/**
 * Controles del simulador que hoy no son un campo del registro, con su motivo. Las acciones que solo combinan campos
 * registrados (perfil de carga, tarifa oficial, «Mejor proveedor»…) sí escriben por la transacción; aquí quedan las que no
 * escriben la propuesta o necesitan algo más que una ruta.
 */
export const UNREGISTERED_SIMULATOR_CONTROLS: readonly { control: string; reason: string }[] = [
  { control: '«Obtener radiación» (NASA)', reason: 'Es una consulta de red: escribe client.customMonthlyHSP y solarSourceMode, que sí están registrados.' },
  { control: '«Asignar siguiente código»', reason: 'Calcula el código libre con todas las propuestas (store); escribe client.projectId y quoteNumber, registrados.' },
  { control: 'Desbloquear identificadores (candado)', reason: 'Estado de la vista, no de la propuesta.' },
  { control: 'Selector del catálogo: buscar, «+ Prov.», «Escanear ficha», «Precios IA», «Catálogo»', reason: 'Abren modales o el catálogo; la elección del modelo escribe la lista de grupos, registrada.' },
  { control: 'Precio de un proveedor (modal «N prov.»)', reason: 'Edición `supplierPrice` de applyProjectEdit (busca el equipo y la oferta en el catálogo); sigue por applySupplierPriceToProject. F3 la llevará a la transacción.' },
  { control: '«¿Usar como precio genérico?»', reason: 'Escribe el catálogo de equipos (ADR 0006), no la propuesta.' },
  { control: '«Replicar a consumo» (pestaña Energía)', reason: 'Consumo con lockAutoPanels: sigue por setMonthlyConsumption (la pestaña Energía no es el dock).' },
  { control: 'Moneda de la pestaña Cotización, pestañas, secciones y ancho del dock, Deshacer/Rehacer', reason: 'Estado de la interfaz, no de la propuesta.' },
  { control: 'Papelera: restaurar, eliminar, volver', reason: 'Ciclo de vida de la propuesta (store), no un campo.' },
  { control: 'Textos, diseño, orden de secciones, marca de agua y logos del PDF', reason: 'Viven en customization y tienen sus herramientas (documentTexts, set_document_layout); fuera de esta transacción.' },
];

/** Ids del dock que no son el control de un campo. */
export const DOCK_NON_FIELD_ANCHORS: Readonly<Record<string, string>> = {
  'pd-rates-generator-notice': 'Aviso del costo del generador (texto), no un control.',
};

// ── Rutas ───────────────────────────────────────────────────────────────────────────────────
export type PathToken = string | number;

/** `specs.panels[0].count` → ['specs', 'panels', 0, 'count']; `null` si la ruta está mal formada. */
export function parseFieldPath(path: string): PathToken[] | null {
  if (typeof path !== 'string' || !/^[A-Za-z][A-Za-z0-9]*(\[\d+\])*(\.[A-Za-z][A-Za-z0-9]*(\[\d+\])*)*$/.test(path)) return null;
  const tokens: PathToken[] = [];
  for (const part of path.split('.')) {
    const [name, ...indexes] = part.split('[');
    tokens.push(name);
    for (const index of indexes) tokens.push(Number(index.slice(0, -1)));
  }
  return tokens;
}

/** Ruta concreta → patrón del registro (`[3]` → `[]`). */
export const fieldPattern = (path: string): string => path.replace(/\[\d+\]/g, '[]');
/** Patrón → ruta concreta del primer elemento (`[]` → `[0]`). */
export const concretePath = (pattern: string): string => pattern.replace(/\[\]/g, '[0]');
/** Tokens → ruta. */
export const formatFieldPath = (tokens: readonly PathToken[]): string =>
  tokens.reduce<string>((path, token) => (typeof token === 'number' ? `${path}[${token}]` : path ? `${path}.${token}` : token), '');

const BY_PATTERN = new Map(PROJECT_FIELDS.map((def) => [def.path, def]));
/** Definición de una ruta concreta o de un patrón; `undefined` si no está registrada. */
export const findProjectField = (path: string): ProjectFieldDefinition | undefined => BY_PATTERN.get(fieldPattern(path));

/** Unidad del valor guardado en una ruta concreta o un patrón (`US$/kWh`, `US$/kWp`, `%`, `RD$/US$`…); `undefined` si no tiene. */
export const fieldUnit = (path: string): string | undefined => findProjectField(path)?.unit;

/** Unidad de la tasa de cambio: lleva las dos monedas y no es un monto en ninguna. */
const EXCHANGE_RATE_UNIT = 'RD$/US$';
/** Moneda en que se guarda un monto: `USD` (precios, costos, extras) o `DOP` (cargos de la tarifa); `undefined` si no es dinero. */
export function fieldCurrency(path: string): 'USD' | 'DOP' | undefined {
  const unit = fieldUnit(path);
  if (!unit || unit === EXCHANGE_RATE_UNIT) return undefined;
  return unit.startsWith('US$') ? 'USD' : unit.startsWith('RD$') ? 'DOP' : undefined;
}

/** Distancia de edición entre dos textos cortos (nombres de campo). */
function editDistance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length];
}

/**
 * Rutas editables que se parecen a una que no existe (`contactPhone` → `client.contactPhone`), para el «¿quisiste decir…?» de
 * un error. Solo las mejores (el mismo nombre de campo, uno que lo contiene o casi igual; antes las de su misma sección), con
 * el índice que traía la ruta o `[n]`. Vacío si nada se parece: no se adivina.
 */
export function suggestFieldPaths(path: string, limit = 3): string[] {
  const asked = String(path ?? '').trim().replace(/\[\d*\]/g, '[]').toLowerCase();
  if (!asked) return [];
  const index = /\[(\d+)\]/.exec(String(path))?.[1] ?? 'n';
  const split = (pattern: string) => {
    const at = pattern.lastIndexOf('.');
    return { parent: at < 0 ? '' : pattern.slice(0, at), leaf: pattern.slice(at + 1).replace(/\[\]$/, '') };
  };
  const want = split(asked);
  const scored: { pattern: string; score: number }[] = [];
  for (const def of PROJECT_FIELDS) {
    if (def.readOnly) continue;
    const pattern = def.path.toLowerCase();
    const have = split(pattern);
    let score: number;
    if (pattern === asked) score = 0;
    else if (have.leaf === want.leaf) score = 1;
    else if ((want.leaf.length >= 4 && have.leaf.includes(want.leaf)) || (have.leaf.length >= 6 && want.leaf.includes(have.leaf))) score = 2;
    else {
      const distance = editDistance(have.leaf, want.leaf);
      if (distance > (Math.min(have.leaf.length, want.leaf.length) >= 6 ? 2 : 1)) continue;
      score = 2 + distance;
    }
    // Entre candidatos igual de parecidos, primero el de la misma lista o sección que se pidió.
    if (want.parent) score -= have.parent === want.parent ? 0.5 : have.parent.split('.')[0] === want.parent.split('.')[0] ? 0.25 : 0;
    scored.push({ pattern: def.path, score });
  }
  if (!scored.length) return [];
  const best = Math.min(...scored.map((candidate) => candidate.score));
  return scored.filter((candidate) => candidate.score === best).slice(0, limit).map((candidate) => candidate.pattern.replace(/\[\]/g, `[${index}]`));
}

/** Valor en una ruta (sin reglas: el guardado). */
export function readPath(value: unknown, tokens: readonly PathToken[]): unknown {
  let current = value;
  for (const token of tokens) {
    if (current === null || current === undefined || typeof current !== 'object') return undefined;
    current = (current as Record<string | number, unknown>)[token];
  }
  return current;
}
export const readProjectField = (project: ProjectSimulation, path: string): unknown => readPath(project, parseFieldPath(path) ?? []);

/** Etiqueta legible de una ruta concreta: la del registro, con el número del grupo o el mes. */
export function fieldLabel(path: string): string {
  const def = findProjectField(path);
  if (!def) {
    // Un elemento entero de una lista de registros (grupo añadido o quitado, `specs.panels[1]`): la etiqueta de la lista
    // con el número del elemento («Paneles (#2)»).
    const element = /^(.*)\[(\d+)\]$/.exec(path);
    const list = element ? findProjectField(element[1]) : undefined;
    return list?.type === 'list' ? `${list.label} (#${Number(element![2]) + 1})` : path;
  }
  const indexes = [...path.matchAll(/\[(\d+)\]/g)].map((match) => Number(match[1]));
  if (!indexes.length) return def.label;
  if (def.path === 'monthlyConsumption[]') return `Consumo de ${MONTHS[indexes[0]] ?? `mes ${indexes[0] + 1}`} (kWh)`;
  return `${def.label} (#${indexes[0] + 1})`;
}
