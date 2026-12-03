// Resultado de `get_price_history` (ADR 0006 §6), igual en la app y en el MCP remoto. TypeScript puro.
import { priceHistoryStats, type EquipmentPriceObservation, type GenericPriceInfo } from '../equipmentPrices.js';
import {
  PRICE_HISTORY_FILTER_LIMITS,
  PRICE_TYPES,
  dominicanDayStart,
  matchesPriceHistoryFilter,
  priceTypeOf,
  supplierKey,
  type PriceHistoryFilter,
  type PriceType,
} from '../priceHistoryFilter.js';

/** Página por llamada: 100 registros caben de sobra en los 64 KB de resultado. */
export const PRICE_HISTORY_TOOL_LIMITS = { defaultLimit: 50, maxLimit: 100 } as const;

/** Registro tal como lo leen la vista y los agentes: el del servidor o uno en cola local. */
export type PriceHistoryRecord = EquipmentPriceObservation & {
  /** Registro aún en la cola local (sin `seq`). */
  pendingSync?: boolean;
  /** Anulación en cola local: cuenta como anulado. */
  voidPending?: boolean;
};

/** Los registros con anulación en cola salen de las estadísticas igual que los anulados. */
export const statsInput = (rows: readonly PriceHistoryRecord[]): EquipmentPriceObservation[] =>
  rows.map((row) => (row.voidPending && !row.voidedAt ? { ...row, voidedAt: 'pending' } : row));

/**
 * Filtro de la herramienta: `from`/`to` como día `YYYY-MM-DD` (día completo en hora dominicana, ambos incluidos) o
 * instante ISO; `priceType` (generic, supplier, other); `suppliers`; `currency` (USD o DOP). Sin argumentos de
 * filtro, `{}` (la consulta de siempre). Un valor inválido es un error para el agente, nunca «todo».
 */
export function agentHistoryFilter(args: Record<string, unknown>): { ok: true; filter: PriceHistoryFilter } | { ok: false; error: string } {
  const filter: PriceHistoryFilter = {};
  const instant = (value: unknown, key: 'from' | 'to'): string | null | undefined => {
    if (value === undefined || value === null || value === '') return undefined;
    if (typeof value !== 'string') return null;
    const day = dominicanDayStart(value);
    if (day !== null) return new Date(key === 'from' ? day : day + 24 * 3600_000 - 1).toISOString();
    const time = /^\d{4}-\d{2}-\d{2}T/.test(value) ? Date.parse(value) : Number.NaN;
    return Number.isFinite(time) ? new Date(time).toISOString() : null;
  };
  for (const key of ['from', 'to'] as const) {
    const value = instant(args[key], key);
    if (value === null) return { ok: false, error: `${key} inválido: usa AAAA-MM-DD.` };
    if (value) filter[key] = value;
  }
  if (filter.from && filter.to && filter.from > filter.to) return { ok: false, error: 'from es posterior a to.' };
  if (args.priceType !== undefined) {
    if (!PRICE_TYPES.includes(args.priceType as PriceType)) return { ok: false, error: `priceType inválido (${PRICE_TYPES.join(', ')}).` };
    filter.types = [args.priceType as PriceType];
  }
  if (args.suppliers !== undefined) {
    if (!Array.isArray(args.suppliers) || args.suppliers.length > PRICE_HISTORY_FILTER_LIMITS.suppliers || args.suppliers.some((name) => typeof name !== 'string'))
      return { ok: false, error: 'suppliers inválido: lista de nombres de proveedor.' };
    const names = (args.suppliers as string[]).map((name) => name.trim()).filter(Boolean);
    if (names.length) filter.suppliers = names;
  }
  if (args.currency !== undefined) {
    if (args.currency !== 'USD' && args.currency !== 'DOP') return { ok: false, error: 'currency inválida (USD o DOP).' };
    filter.currency = args.currency;
  }
  return { ok: true, filter };
}

/** Resumen por proveedor (nombre normalizado, con la escritura más reciente) de los registros vivos de la página. */
export function supplierSummary(records: readonly PriceHistoryRecord[]) {
  const groups = new Map<string, { supplierName: string; prices: number[]; latestUSD: number; latestObservedAt: string; latestTime: number }>();
  for (const row of records) {
    if (row.voidedAt || row.voidPending || !(row.priceUSD > 0) || priceTypeOf(row) !== 'supplier') continue;
    const key = supplierKey(row.supplierName);
    const time = Date.parse(row.observedAt);
    const group = groups.get(key);
    if (!group) groups.set(key, { supplierName: row.supplierName as string, prices: [row.priceUSD], latestUSD: row.priceUSD, latestObservedAt: row.observedAt, latestTime: time });
    else {
      group.prices.push(row.priceUSD);
      if (time > group.latestTime) Object.assign(group, { supplierName: row.supplierName as string, latestUSD: row.priceUSD, latestObservedAt: row.observedAt, latestTime: time });
    }
  }
  return [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b, 'es'))
    .map(([, group]) => ({
      supplierName: group.supplierName,
      count: group.prices.length,
      minUSD: Math.min(...group.prices),
      maxUSD: Math.max(...group.prices),
      latestUSD: group.latestUSD,
      latestObservedAt: group.latestObservedAt,
    }));
}

/**
 * Datos para agentes: registros sin ids internos de usuario y un resumen (meses del año, variación a 3/6/12 meses,
 * fecha del primer registro). La propuesta se identifica por código y nombre del cliente, como en `search_projects`.
 */
export function agentPriceHistory(input: {
  equipmentId: string;
  equipmentName?: string;
  records: readonly PriceHistoryRecord[];
  generic: GenericPriceInfo | null | undefined;
  hasMore: boolean;
  now?: Date;
  /** Filtro pedido: se aplica también aquí (una API anterior a los filtros los ignora) y se devuelve tal cual. */
  filter?: PriceHistoryFilter;
  /** Proveedores de todo el historial (primera página de la API). */
  suppliers?: readonly string[];
}) {
  const filter = input.filter ?? {};
  const filtered = Object.keys(filter).length > 0;
  const records = filtered ? input.records.filter((row) => matchesPriceHistoryFilter(row, filter)) : input.records;
  const stats = priceHistoryStats(statsInput(records), input.now ?? new Date());
  return {
    equipmentId: input.equipmentId,
    ...(input.equipmentName ? { equipmentName: input.equipmentName } : {}),
    genericPrice: input.generic ? { priceUSD: input.generic.priceUSD, observedAt: input.generic.observedAt } : null,
    ...(filtered ? { filter } : {}),
    ...(input.suppliers ? { suppliers: [...input.suppliers] } : {}),
    bySupplier: supplierSummary(records),
    records: records.map((row) => ({
      id: row.id,
      ...(row.seq !== undefined ? { seq: row.seq } : {}),
      kind: row.kind,
      priceUSD: row.priceUSD,
      ...(row.originalCurrency ? { originalCurrency: row.originalCurrency, originalPrice: row.originalPrice } : {}),
      source: row.source,
      ...(row.supplierName ? { supplierName: row.supplierName } : {}),
      ...(row.source === 'proposal'
        ? {
            projectId: row.projectId,
            projectCode: row.projectCode ?? null,
            projectName: row.projectName ?? null,
            ...(row.projectId && !row.projectName && !row.projectCode && !row.pendingSync ? { proposalDeleted: true } : {}),
          }
        : {}),
      observedAt: row.observedAt,
      author: row.createdByName ?? null,
      voided: !!row.voidedAt || !!row.voidPending,
      ...(row.voidedAt ? { voidedAt: row.voidedAt } : {}),
      ...(row.pendingSync ? { pendingSync: true } : {}),
      ...(row.voidPending ? { voidPending: true } : {}),
    })),
    stats: {
      byCalendarMonth: stats.byCalendarMonth,
      latestMonth: stats.latestMonth,
      change: stats.change,
      firstObservedAt: stats.firstObservedAt,
      basis: 'Registros observation no anulados con precio > 0 de esta página; meses sin registros quedan en null (sin interpolar).',
    },
    hasMore: input.hasMore,
  };
}
