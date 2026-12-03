/**
 * Filtros del historial de precios de un equipo (ADR 0006 §6): rango de tiempo, tipo de precio, proveedores y moneda.
 * TypeScript puro: la API los traduce a SQL con la misma semántica, la app los aplica a lo pendiente y los agentes los
 * envían como parámetros de `GET /api/equipment-prices`. Sin parámetros no hay filtro (clientes antiguos).
 */
import { MIN_OBSERVED_AT, PRICE_OBSERVATION_LIMITS, hasNulCharacter, normalizeSupplierName, type EquipmentPriceObservation, type PriceCurrency } from './equipmentPrices.js';

/**
 * Tipo de precio de un registro:
 * - `generic`: fija el precio genérico;
 * - `supplier`: precio visto de una oferta de proveedor (lleva proveedor y no viene de una propuesta);
 * - `other`: precios vistos sin proveedor (propuestas, manuales).
 */
export const PRICE_TYPES = ['generic', 'supplier', 'other'] as const;
export type PriceType = (typeof PRICE_TYPES)[number];

export interface PriceHistoryFilter {
  /** ISO; inclusivo. */
  from?: string;
  /** ISO; inclusivo. */
  to?: string;
  /** Vacío o ausente: todos los tipos. */
  types?: PriceType[];
  /** Nombres de proveedor (se comparan normalizados). Solo acotan los registros de tipo `supplier`. */
  suppliers?: string[];
  /** Moneda en que se cotizó (`originalCurrency`; sin moneda cuenta como USD). Ausente: todas, en USD. */
  currency?: PriceCurrency;
}

export const PRICE_HISTORY_FILTER_LIMITS = { suppliers: 50 } as const;

type Typed = Pick<EquipmentPriceObservation, 'kind' | 'source' | 'supplierName'>;
export function priceTypeOf(row: Typed): PriceType {
  if (row.kind === 'generic') return 'generic';
  return row.supplierName && row.source !== 'proposal' ? 'supplier' : 'other';
}

/** Clave estable de un proveedor: mismo nombre con otra escritura (espacios, mayúsculas, NFKC) = mismo proveedor. */
export const supplierKey = (name: unknown) => normalizeSupplierName(name);

export function matchesPriceHistoryFilter(
  row: Typed & Pick<EquipmentPriceObservation, 'observedAt' | 'originalCurrency'>,
  filter: PriceHistoryFilter,
): boolean {
  const type = priceTypeOf(row);
  if (filter.types?.length && !filter.types.includes(type)) return false;
  if (type === 'supplier' && filter.suppliers?.length) {
    const key = supplierKey(row.supplierName);
    if (!filter.suppliers.some((name) => supplierKey(name) === key)) return false;
  }
  const time = Date.parse(row.observedAt);
  if (filter.from && !(time >= Date.parse(filter.from))) return false;
  if (filter.to && !(time <= Date.parse(filter.to))) return false;
  if (filter.currency && (row.originalCurrency ?? 'USD') !== filter.currency) return false;
  return true;
}

export const PRICE_RANGE_PRESETS = ['30d', '90d', '6m', '1y', 'all', 'custom'] as const;
export type PriceRangePreset = (typeof PRICE_RANGE_PRESETS)[number];
export const PRICE_RANGE_LABELS: Record<PriceRangePreset, string> = {
  '30d': '30 días',
  '90d': '90 días',
  '6m': '6 meses',
  '1y': '1 año',
  all: 'Todo',
  custom: 'Personalizado',
};

/** Hora de la República Dominicana (UTC−4, sin horario de verano): define los días de un rango personalizado. */
const DR_OFFSET_HOURS = 4;
const DAY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Inicio (UTC) de un día de calendario `YYYY-MM-DD` en la República Dominicana; `null` si no es una fecha real. */
export function dominicanDayStart(day: string): number | null {
  const match = DAY_PATTERN.exec(day);
  if (!match) return null;
  const [year, month, date] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const time = Date.UTC(year, month - 1, date, DR_OFFSET_HOURS);
  const check = new Date(time - DR_OFFSET_HOURS * 3600_000);
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== date) return null;
  return time;
}

/**
 * Rango de un preset. Los relativos cuentan hacia atrás desde `now` (meses de calendario para 6 meses y 1 año); el
 * personalizado toma días `YYYY-MM-DD` completos, ambos incluidos, y ordena un rango invertido.
 */
export function rangeForPreset(preset: PriceRangePreset, now: Date, custom: { from?: string; to?: string } = {}): { from?: string; to?: string } {
  const end = now.getTime();
  // Calendar months back, clamped to the last day of the target month (Aug 31 − 6 months = Feb 28, never Mar 3).
  const months = (count: number) => {
    const date = new Date(end);
    const target = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() - count, 1));
    const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
    target.setUTCDate(Math.min(date.getUTCDate(), lastDay));
    target.setUTCHours(date.getUTCHours(), date.getUTCMinutes(), date.getUTCSeconds(), date.getUTCMilliseconds());
    return { from: target.toISOString() };
  };
  switch (preset) {
    case '30d': return { from: new Date(end - 30 * DAY_MS).toISOString() };
    case '90d': return { from: new Date(end - 90 * DAY_MS).toISOString() };
    case '6m': return months(6);
    case '1y': return months(12);
    case 'all': return {};
    case 'custom': {
      let start = custom.from ? dominicanDayStart(custom.from) : null;
      let last = custom.to ? dominicanDayStart(custom.to) : null;
      if (start !== null && last !== null && last < start) [start, last] = [last, start];
      return {
        ...(start !== null ? { from: new Date(start).toISOString() } : {}),
        ...(last !== null ? { to: new Date(last + DAY_MS - 1).toISOString() } : {}),
      };
    }
  }
}

/** Parámetros de `GET /api/equipment-prices` para un filtro (en este orden; sin filtro, ninguno). */
export function priceHistoryFilterParams(filter: PriceHistoryFilter): [string, string][] {
  const out: [string, string][] = [];
  if (filter.from) out.push(['from', filter.from]);
  if (filter.to) out.push(['to', filter.to]);
  if (filter.types?.length) out.push(['type', filter.types.join(',')]);
  for (const name of filter.suppliers ?? []) out.push(['supplier', name]);
  if (filter.currency) out.push(['currency', filter.currency]);
  return out;
}

export type PriceHistoryFilterParse = { ok: true; value: PriceHistoryFilter } | { ok: false; error: string };

function instant(values: readonly string[] | undefined, key: string): { value?: string; error?: string } {
  if (!values?.length) return {};
  if (values.length > 1) return { error: `${key} repetido` };
  const time = Date.parse(values[0]);
  if (!/^\d{4}-\d{2}-\d{2}/.test(values[0]) || !Number.isFinite(time)) return { error: `${key} inválido (fecha ISO)` };
  if (time < Date.parse(MIN_OBSERVED_AT)) return { error: `${key} anterior a 2020` };
  return { value: new Date(time).toISOString() };
}

/** Lee los parámetros de la consulta (cada clave con todos sus valores). Un filtro inválido es un error, nunca «todo». */
export function parsePriceHistoryFilter(query: Record<string, readonly string[] | undefined>): PriceHistoryFilterParse {
  const value: PriceHistoryFilter = {};
  const from = instant(query.from, 'from');
  const to = instant(query.to, 'to');
  const dateError = from.error ?? to.error;
  if (dateError) return { ok: false, error: dateError };
  if (from.value) value.from = from.value;
  if (to.value) value.to = to.value;
  if (query.type?.length) {
    const types: PriceType[] = [];
    for (const part of query.type.join(',').split(',')) {
      const type = part.trim();
      if (!type) continue;
      if (!PRICE_TYPES.includes(type as PriceType)) return { ok: false, error: `type inválido (${PRICE_TYPES.join(', ')})` };
      if (!types.includes(type as PriceType)) types.push(type as PriceType);
    }
    if (types.length) value.types = types;
  }
  if (query.supplier?.length) {
    if (query.supplier.length > PRICE_HISTORY_FILTER_LIMITS.suppliers) return { ok: false, error: `Máximo ${PRICE_HISTORY_FILTER_LIMITS.suppliers} proveedores` };
    const suppliers: string[] = [];
    for (const raw of query.supplier) {
      if (hasNulCharacter(raw) || raw.length > PRICE_OBSERVATION_LIMITS.supplierName) return { ok: false, error: 'supplier inválido' };
      const name = raw.trim();
      if (name) suppliers.push(name);
    }
    if (suppliers.length) value.suppliers = suppliers;
  }
  if (query.currency?.length) {
    if (query.currency.length > 1 || (query.currency[0] !== 'USD' && query.currency[0] !== 'DOP')) return { ok: false, error: 'currency inválida (USD o DOP)' };
    value.currency = query.currency[0];
  }
  return { ok: true, value };
}
