// Gráfica del historial de precios de un equipo (catálogo): una línea por proveedor, «Propuestas y otros» y el precio
// genérico en ámbar, como en el selector y el catálogo. Puro: recibe filas ya fusionadas con lo pendiente.
import type { GenericPriceInfo, PriceCurrency, PriceOffer } from '../../../shared/equipmentPrices';
import type { PriceHistoryRecord } from '../../../shared/agentTools/priceHistory';
import { matchesPriceHistoryFilter, priceTypeOf, rangeForPreset, supplierKey, type PriceHistoryFilter, type PriceRangePreset, type PriceType } from '../../../shared/priceHistoryFilter';

/** Lo que elige la barra de filtros de la vista. */
export interface HistoryFilterState {
  preset: PriceRangePreset;
  /** `YYYY-MM-DD`, solo con «Personalizado». */
  customFrom: string;
  customTo: string;
  /** Todos (incluye propuestas y otros), solo de proveedor o solo el genérico. */
  type: 'all' | 'supplier' | 'generic';
  /** Vacío: todos los proveedores. */
  suppliers: string[];
  /** `all`: todo, normalizado a USD; `USD`/`DOP`: solo lo cotizado en esa moneda (RD$ en montos originales). */
  currency: 'all' | 'USD' | 'DOP';
}
export const DEFAULT_HISTORY_FILTER_STATE: HistoryFilterState = { preset: 'all', customFrom: '', customTo: '', type: 'all', suppliers: [], currency: 'all' };

/** Filtro compartido (API, cola local, gráfica) a partir de la barra; los rangos relativos cuentan desde `now`. */
export function historyFilter(state: HistoryFilterState, now: Date): PriceHistoryFilter {
  const filter: PriceHistoryFilter = { ...rangeForPreset(state.preset, now, { from: state.customFrom, to: state.customTo }) };
  if (state.type !== 'all') filter.types = [state.type];
  if (state.type !== 'generic' && state.suppliers.length) filter.suppliers = [...state.suppliers];
  if (state.currency !== 'all') filter.currency = state.currency;
  return filter;
}

export interface PriceChartSeries {
  key: string;
  label: string;
  type: PriceType;
  /** El genérico es un escalón: vale lo mismo hasta el siguiente registro. */
  step: boolean;
  /** Proveedores: posición estable en la paleta (no cambia al filtrar). */
  colorIndex?: number;
}
export type PriceChartPoint = { time: number } & Record<string, number>;
export interface PriceChart {
  /** Moneda de los valores: RD$ solo cuando se filtra lo cotizado en pesos (montos originales). */
  currency: PriceCurrency;
  series: PriceChartSeries[];
  points: PriceChartPoint[];
  /** Puntos de hoy que son la oferta vigente de un proveedor (no un registro). */
  currentOffers: number;
}

export const GENERIC_SERIES_KEY = 'generic';
export const OTHER_SERIES_KEY = 'other';
/** Ámbar del precio genérico (`text-amber-700` / `dark:text-amber-300`). */
export const GENERIC_SERIES_COLOR: [light: string, dark: string] = ['#b45309', '#fcd34d'];
const OTHER_SERIES_COLOR: [string, string] = ['#64748b', '#94a3b8'];
/** Proveedores: tonos distinguibles entre sí y lejos del ámbar. */
const SUPPLIER_COLORS: [string, string][] = [
  ['#047857', '#34d399'],
  ['#1d4ed8', '#93c5fd'],
  ['#7c3aed', '#c4b5fd'],
  ['#be123c', '#fda4af'],
  ['#0e7490', '#67e8f9'],
  ['#4d7c0f', '#bef264'],
  ['#a21caf', '#f0abfc'],
  ['#334155', '#cbd5e1'],
];

export function seriesColor(series: PriceChartSeries, index: number, dark: boolean): string {
  const position = series.colorIndex ?? index;
  const pair = series.type === 'generic' ? GENERIC_SERIES_COLOR : series.type === 'other' ? OTHER_SERIES_COLOR : SUPPLIER_COLORS[position % SUPPLIER_COLORS.length];
  return pair[dark ? 1 : 0];
}

const live = (row: PriceHistoryRecord) => !row.voidedAt && !row.voidPending && row.priceUSD > 0 && Number.isFinite(Date.parse(row.observedAt));

/** Filas de la tabla y de las estadísticas con el filtro aplicado; los anulados se quedan (la tabla los marca). */
export function filterHistoryRows(rows: readonly PriceHistoryRecord[], filter: PriceHistoryFilter): PriceHistoryRecord[] {
  return rows.filter((row) => matchesPriceHistoryFilter(row, filter));
}

/** Proveedores para el filtro: ofertas vigentes, los del servidor (historial completo) y los cargados, sin repetir. */
export function historySupplierOptions(server: readonly string[], rows: readonly PriceHistoryRecord[], offers: readonly Pick<PriceOffer, 'supplierName'>[]): string[] {
  const names = new Map<string, string>();
  const add = (name: string | undefined) => {
    const key = supplierKey(name);
    if (key && !names.has(key)) names.set(key, (name as string).trim());
  };
  offers.forEach((offer) => add(offer.supplierName));
  server.forEach(add);
  rows.filter((row) => priceTypeOf(row) === 'supplier').forEach((row) => add(row.supplierName));
  return [...names.entries()].sort(([a], [b]) => a.localeCompare(b, 'es')).map(([, name]) => name);
}

/** Valor de un registro en la moneda de la gráfica. */
const valueOf = (row: PriceHistoryRecord, currency: PriceCurrency): number | null =>
  currency === 'DOP' ? (row.originalCurrency === 'DOP' && row.originalPrice !== undefined && row.originalPrice > 0 ? row.originalPrice : null) : row.priceUSD;

export function buildPriceChart(input: {
  rows: readonly PriceHistoryRecord[];
  /** Ofertas vigentes del equipo: cierran la línea de su proveedor hoy. */
  offers?: readonly PriceOffer[];
  filter: PriceHistoryFilter;
  now: Date;
  /** Genérico vigente (como la cabecera): sigue hasta hoy aunque se haya fijado antes del rango. */
  currentGeneric?: GenericPriceInfo | null;
  /** Todos los proveedores del equipo (sin filtrar): fijan el color de cada uno. */
  palette?: readonly string[];
}): PriceChart {
  const { filter, now } = input;
  const currency: PriceCurrency = filter.currency === 'DOP' ? 'DOP' : 'USD';
  const nowTime = now.getTime();
  const fromTime = filter.from ? Date.parse(filter.from) : null;
  const reachesToday = !filter.to || Date.parse(filter.to) >= nowTime;
  const allows = (type: PriceType) => !filter.types?.length || filter.types.includes(type);
  const supplierAllowed = (name: string) => !filter.suppliers?.length || filter.suppliers.some((wanted) => supplierKey(wanted) === supplierKey(name));

  const series = new Map<string, PriceChartSeries & { latest: number }>();
  const points: PriceChartPoint[] = [];
  const touch = (key: string, label: string, type: PriceType, time: number) => {
    const known = series.get(key);
    if (!known) series.set(key, { key, label, type, step: type === 'generic', latest: time });
    else if (time >= known.latest) {
      known.latest = time;
      if (type === 'supplier') known.label = label;
    }
  };
  for (const row of input.rows) {
    if (!live(row) || !matchesPriceHistoryFilter(row, filter)) continue;
    const value = valueOf(row, currency);
    if (value === null) continue;
    const type = priceTypeOf(row);
    const time = Date.parse(row.observedAt);
    const key = type === 'supplier' ? `s:${supplierKey(row.supplierName)}` : type === 'generic' ? GENERIC_SERIES_KEY : OTHER_SERIES_KEY;
    touch(key, type === 'supplier' ? (row.supplierName as string) : type === 'generic' ? 'Precio genérico' : 'Propuestas y otros', type, time);
    points.push({ time, [key]: value });
  }

  // Hoy: la oferta vigente de cada proveedor y el genérico vigente (valores actuales, no datos inventados).
  const today: PriceChartPoint = { time: nowTime };
  let currentOffers = 0;
  if (reachesToday && (fromTime === null || nowTime >= fromTime) && allows('supplier')) {
    for (const offer of input.offers ?? []) {
      if (!(offer.priceUSD > 0) || !supplierKey(offer.supplierName) || !supplierAllowed(offer.supplierName)) continue;
      const quoted: PriceCurrency = offer.currency === 'DOP' && offer.priceDOP !== undefined && offer.priceDOP > 0 ? 'DOP' : 'USD';
      if (filter.currency && filter.currency !== quoted) continue;
      const key = `s:${supplierKey(offer.supplierName)}`;
      if (key in today) continue;
      touch(key, offer.supplierName.trim(), 'supplier', nowTime);
      today[key] = currency === 'DOP' ? (offer.priceDOP as number) : offer.priceUSD;
      currentOffers++;
    }
  }
  const generic = input.currentGeneric;
  // The current generic keeps the currency it was quoted in: with a currency filter its record must be among the rows
  // (they already passed the filter); without one it is drawn in US$.
  const genericRow = generic ? input.rows.find((row) => row.id === generic.observationId && live(row)) : undefined;
  const genericValue = !generic ? null : !filter.currency ? generic.priceUSD : genericRow && (genericRow.originalCurrency ?? 'USD') === filter.currency ? valueOf(genericRow, currency) : null;
  if (generic && genericValue !== null && genericValue > 0 && allows('generic')) {
    const since = Date.parse(generic.observedAt);
    // Set before the range: the step starts at the range edge with the value still in force.
    if (fromTime !== null && since < fromTime && fromTime <= nowTime && (!filter.to || fromTime <= Date.parse(filter.to))) {
      touch(GENERIC_SERIES_KEY, 'Precio genérico', 'generic', fromTime);
      points.push({ time: fromTime, [GENERIC_SERIES_KEY]: genericValue });
    }
    if (reachesToday && (fromTime === null || nowTime >= fromTime)) {
      touch(GENERIC_SERIES_KEY, 'Precio genérico', 'generic', nowTime);
      today[GENERIC_SERIES_KEY] = genericValue;
    } else if (!reachesToday && filter.to) {
      // A range that ends before today: the step reaches the end of the range if the price was already in force.
      const toTime = Date.parse(filter.to);
      if (since <= toTime && (fromTime === null || toTime >= fromTime)) {
        touch(GENERIC_SERIES_KEY, 'Precio genérico', 'generic', toTime);
        points.push({ time: toTime, [GENERIC_SERIES_KEY]: genericValue });
      }
    }
  }
  // A range that ends before today and before the current generic was set: the generic in force at its end is the
  // last generic record inside the range (it was replaced later), so its step reaches the end of the range too.
  // Only without a currency filter: otherwise a generic quoted in another currency may have replaced it in the range.
  if (filter.to && !reachesToday && allows('generic') && !filter.currency) {
    const toTime = Date.parse(filter.to);
    const currentSince = generic ? Date.parse(generic.observedAt) : Number.POSITIVE_INFINITY;
    if (currentSince > toTime) {
      let last: PriceHistoryRecord | undefined;
      for (const row of input.rows) {
        if (row.kind !== 'generic' || !live(row) || !matchesPriceHistoryFilter(row, filter)) continue;
        if (!last || Date.parse(row.observedAt) > Date.parse(last.observedAt)) last = row;
      }
      const value = last ? valueOf(last, currency) : null;
      if (last && value !== null && Date.parse(last.observedAt) < toTime) {
        touch(GENERIC_SERIES_KEY, 'Precio genérico', 'generic', toTime);
        points.push({ time: toTime, [GENERIC_SERIES_KEY]: value });
      }
    }
  }
  if (Object.keys(today).length > 1) points.push(today);
  points.sort((a, b) => a.time - b.time);

  const rank = (entry: PriceChartSeries) => (entry.type === 'supplier' ? 0 : entry.type === 'other' ? 1 : 2);
  const paletteKeys = [...new Set([...(input.palette ?? []).map((name) => `s:${supplierKey(name)}`), ...[...series.keys()].filter((key) => key.startsWith('s:'))])].sort((a, b) =>
    a.localeCompare(b, 'es'),
  );
  const ordered = [...series.values()]
    .sort((a, b) => rank(a) - rank(b) || a.key.localeCompare(b.key, 'es'))
    .map(({ latest: _latest, ...entry }) => (entry.type === 'supplier' ? { ...entry, colorIndex: paletteKeys.indexOf(entry.key) } : entry));
  return { currency, series: ordered, points, currentOffers };
}
