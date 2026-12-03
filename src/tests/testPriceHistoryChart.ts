// Agregación del historial para la gráfica del catálogo (src/features/equipmentPrices/priceChart.ts): una línea por
// proveedor y otra para el genérico (ámbar), con los filtros aplicados, sin inventar puntos.
import assert from 'node:assert/strict';
import type { EquipmentPriceObservation } from '../../shared/equipmentPrices';
import type { PriceHistoryRecord } from '../../shared/agentTools/priceHistory';
import { DEFAULT_HISTORY_FILTER_STATE, GENERIC_SERIES_COLOR, buildPriceChart, filterHistoryRows, historyFilter, historySupplierOptions, seriesColor } from '../features/equipmentPrices/priceChart';

const id = (n: number) => `po-00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const row = (n: number, extra: Partial<PriceHistoryRecord> = {}): PriceHistoryRecord => ({
  id: id(n), seq: n, equipmentId: 'eq-c', kind: 'observation', priceUSD: 100, source: 'supplier_offer', supplierName: 'Dist A',
  originalCurrency: 'USD', originalPrice: 100, observedAt: '2026-06-15T12:00:00.000Z', ...extra,
});
const now = new Date('2026-12-03T15:00:00.000Z');
const t = (iso: string) => Date.parse(iso);
// Genérico vigente (lo que da effectiveGenericPrice): puede ser anterior al rango y no venir en las filas.
const G = { priceUSD: 108, observedAt: '2026-09-01T12:00:00.000Z', observationId: id(8) };

const rows: PriceHistoryRecord[] = [
  row(8, { kind: 'generic', source: 'manual', supplierName: undefined, priceUSD: 108, originalCurrency: undefined, originalPrice: undefined, observedAt: '2026-09-01T12:00:00.000Z' }),
  row(7, { source: 'proposal', supplierName: undefined, projectId: 'p1', priceUSD: 130, observedAt: '2026-08-01T12:00:00.000Z' }),
  row(6, { supplierName: 'Dist B', priceUSD: 98, originalCurrency: 'DOP', originalPrice: 5880, observedAt: '2026-07-01T12:00:00.000Z' }),
  row(5, { supplierName: 'dist a', priceUSD: 105, observedAt: '2026-06-01T12:00:00.000Z' }),
  row(4, { priceUSD: 999, voidedAt: '2026-05-02T00:00:00.000Z', observedAt: '2026-05-01T12:00:00.000Z' }),
  row(3, { priceUSD: 555, voidPending: true, observedAt: '2026-04-01T12:00:00.000Z' }),
  row(2, { supplierName: 'Dist B', priceUSD: 95, originalCurrency: 'DOP', originalPrice: 5700, observedAt: '2026-03-01T12:00:00.000Z' }),
  row(1, { priceUSD: 100, observedAt: '2026-01-15T12:00:00.000Z' }),
];
const offers = [
  { id: 'sp-a', supplierName: 'Dist A', priceUSD: 107, currency: 'USD' as const },
  { id: 'sp-b', supplierName: 'Dist B', priceUSD: 99, currency: 'DOP' as const, priceDOP: 5940 },
  { id: 'sp-c', supplierName: 'Dist C', priceUSD: 0 },
];

// --- Todo en USD: una línea por proveedor (nombres normalizados), «Propuestas y otros» y el genérico al final. ------
const all = buildPriceChart({ rows, offers, filter: {}, now, currentGeneric: G });
assert.equal(all.currency, 'USD');
assert.deepEqual(all.series.map((s) => [s.key, s.label, s.type, s.step]), [
  ['s:dist a', 'Dist A', 'supplier', false],
  ['s:dist b', 'Dist B', 'supplier', false],
  ['other', 'Propuestas y otros', 'other', false],
  ['generic', 'Precio genérico', 'generic', true],
]);
const at = (chart: typeof all, time: number) => chart.points.filter((p) => p.time === time);
assert.deepEqual(at(all, t('2026-01-15T12:00:00.000Z')), [{ time: t('2026-01-15T12:00:00.000Z'), 's:dist a': 100 }]);
assert.deepEqual(at(all, t('2026-06-01T12:00:00.000Z')), [{ time: t('2026-06-01T12:00:00.000Z'), 's:dist a': 105 }], 'mismo proveedor con otra escritura, misma línea');
assert.equal(all.points.some((p) => p['s:dist a'] === 999 || p['s:dist a'] === 555), false, 'anulados y anulaciones en cola no se dibujan');
// La oferta vigente de cada proveedor cierra su línea hoy (es su precio actual, no un dato inventado); una oferta sin
// precio no dibuja nada. El genérico vigente se extiende como escalón.
assert.deepEqual(at(all, now.getTime()), [{ time: now.getTime(), 's:dist a': 107, 's:dist b': 99, generic: 108 }]);
assert.ok(all.points.every((p, i, list) => i === 0 || list[i - 1].time <= p.time), 'orden cronológico');
assert.equal(all.currentOffers, 2, 'cuántos puntos son ofertas vigentes (lo dice el pie de la gráfica)');

// --- Proveedor sin registros: su oferta vigente aparece igual, como un punto de hoy. -----------------------------------
const onlyOffer = buildPriceChart({ rows: [], offers: [{ id: 'sp-n', supplierName: 'Nuevo', priceUSD: 80 }], filter: {}, now });
assert.deepEqual(onlyOffer.series.map((s) => s.key), ['s:nuevo']);
assert.deepEqual(onlyOffer.points, [{ time: now.getTime(), 's:nuevo': 80 }]);

// --- Tipo de precio -------------------------------------------------------------------------------------------------
const genericOnly = buildPriceChart({ rows, offers, filter: { types: ['generic'] }, now, currentGeneric: G });
assert.deepEqual(genericOnly.series.map((s) => s.key), ['generic']);
assert.deepEqual(genericOnly.points.map((p) => p.generic), [108, 108]);
const supplierOnly = buildPriceChart({ rows, offers, filter: { types: ['supplier'] }, now, currentGeneric: G });
assert.deepEqual(supplierOnly.series.map((s) => s.key), ['s:dist a', 's:dist b']);
assert.equal(supplierOnly.points.some((p) => 'generic' in p || 'other' in p), false);

// --- Proveedores ----------------------------------------------------------------------------------------------------
const onlyB = buildPriceChart({ rows, offers, filter: { suppliers: ['DIST B'] }, now, currentGeneric: G });
assert.deepEqual(onlyB.series.map((s) => s.key), ['s:dist b', 'other', 'generic']);

// --- Rango de tiempo: lo de fuera no se dibuja; si el rango termina antes de hoy, nada se extiende hasta hoy. --------
const range = buildPriceChart({ rows, offers, filter: { from: '2026-05-15T00:00:00.000Z', to: '2026-07-31T00:00:00.000Z' }, now, currentGeneric: G });
assert.deepEqual(range.points, [
  { time: t('2026-06-01T12:00:00.000Z'), 's:dist a': 105 },
  { time: t('2026-07-01T12:00:00.000Z'), 's:dist b': 98 },
]);
assert.equal(range.currentOffers, 0);
const recent = buildPriceChart({ rows, offers, filter: { from: '2026-10-01T00:00:00.000Z' }, now, currentGeneric: G });
// El genérico vigente se fijó antes del rango: el escalón empieza en el borde del rango con su valor (sigue vigente).
assert.deepEqual(recent.points, [
  { time: t('2026-10-01T00:00:00.000Z'), generic: 108 },
  { time: now.getTime(), 's:dist a': 107, 's:dist b': 99, generic: 108 },
]);

// Rango que termina antes de hoy con el genérico vigente fijado antes: el escalón cubre todo el rango (inicio y fin).
const past = buildPriceChart({ rows: [], offers, filter: { types: ['generic'], from: '2026-10-01T00:00:00.000Z', to: '2026-10-31T00:00:00.000Z' }, now, currentGeneric: G });
assert.deepEqual(past.points, [
  { time: t('2026-10-01T00:00:00.000Z'), generic: 108 },
  { time: t('2026-10-31T00:00:00.000Z'), generic: 108 },
]);
// Fijado dentro del rango (su registro está en las filas): el escalón sigue hasta el fin del rango, no hasta hoy.
const inside = buildPriceChart({ rows, offers, filter: { types: ['generic'], from: '2026-08-01T00:00:00.000Z', to: '2026-10-31T00:00:00.000Z' }, now, currentGeneric: G });
assert.deepEqual(inside.points.map((p) => [p.time, p.generic]), [[t('2026-09-01T12:00:00.000Z'), 108], [t('2026-10-31T00:00:00.000Z'), 108]]);
// Fijado después del rango: no estaba vigente en él.
assert.deepEqual(buildPriceChart({ rows: [], offers, filter: { types: ['generic'], from: '2026-07-01T00:00:00.000Z', to: '2026-07-31T00:00:00.000Z' }, now, currentGeneric: G }).points, []);

// Genérico histórico: fijado en septiembre y sustituido en noviembre; el periodo sep–oct lo muestra hasta su cierre.
const later = { priceUSD: 120, observedAt: '2026-11-10T12:00:00.000Z', observationId: id(41) };
const historic = [row(40, { kind: 'generic', source: 'manual', supplierName: undefined, priceUSD: 100, originalCurrency: undefined, originalPrice: undefined, observedAt: '2026-09-05T12:00:00.000Z' })];
assert.deepEqual(buildPriceChart({ rows: historic, offers: [], filter: { types: ['generic'], from: '2026-09-01T04:00:00.000Z', to: '2026-11-01T03:59:59.999Z' }, now, currentGeneric: later }).points, [
  { time: t('2026-09-05T12:00:00.000Z'), generic: 100 },
  { time: t('2026-11-01T03:59:59.999Z'), generic: 100 },
]);

// Con filtro de moneda no se sabe si un genérico en otra moneda lo sustituyó dentro del rango (G1 US$ sep, G2 RD$
// oct): el registro se dibuja, pero no se inventa su escalón hasta el cierre.
assert.deepEqual(buildPriceChart({ rows: historic, offers: [], filter: { types: ['generic'], currency: 'USD', from: '2026-09-01T04:00:00.000Z', to: '2026-11-01T03:59:59.999Z' }, now, currentGeneric: later }).points, [
  { time: t('2026-09-05T12:00:00.000Z'), generic: 100 },
]);

// Rango futuro (empieza después de hoy): ni ofertas vigentes ni genérico en hoy.
assert.deepEqual(buildPriceChart({ rows, offers, filter: { from: '2027-01-01T04:00:00.000Z', to: '2027-02-01T03:59:59.999Z' }, now, currentGeneric: G }).points, []);
// Genérico vigente cotizado en RD$ (p. ej. aceptado desde una oferta en pesos): con «Cotizado en RD$» se extiende con
// su importe en pesos; con «Cotizado en USD» no aparece. Sin filtro de moneda, en US$.
const pesoGeneric = { priceUSD: 97, observedAt: '2026-10-05T12:00:00.000Z', observationId: id(30) };
const pesoRows = [...rows, row(30, { kind: 'generic', source: 'supplier_offer', supplierName: 'Dist B', priceUSD: 97, originalCurrency: 'DOP', originalPrice: 5820, observedAt: '2026-10-05T12:00:00.000Z' })];
const pesoDop = buildPriceChart({ rows: pesoRows, offers: [], filter: { currency: 'DOP', types: ['generic'] }, now, currentGeneric: pesoGeneric });
assert.deepEqual(pesoDop.points.map((p) => p.generic), [5820, 5820]);
// (el registro genérico antiguo en US$ sí se dibuja: es un registro real que pasa el filtro; el vigente en RD$ no se extiende)
assert.deepEqual(buildPriceChart({ rows: pesoRows.filter((r) => r.originalCurrency !== 'DOP'), offers: [], filter: { currency: 'USD', types: ['generic'] }, now, currentGeneric: pesoGeneric }).points, [{ time: t('2026-09-01T12:00:00.000Z'), generic: 108 }]);
assert.deepEqual(buildPriceChart({ rows: pesoRows, offers: [], filter: { types: ['generic'] }, now, currentGeneric: pesoGeneric }).points.map((p) => p.generic), [108, 97, 97]);
// Con filtro de moneda y el registro del vigente fuera de las filas, su moneda no se conoce: no se inventa el escalón.
assert.deepEqual(buildPriceChart({ rows: [], offers: [], filter: { currency: 'USD', types: ['generic'] }, now, currentGeneric: G }).points, []);

// --- Moneda: RD$ dibuja los montos originales de lo cotizado en pesos; USD solo lo cotizado en dólares. --------------
const dop = buildPriceChart({ rows, offers, filter: { currency: 'DOP' }, now, currentGeneric: G });
assert.equal(dop.currency, 'DOP');
assert.deepEqual(dop.series.map((s) => s.key), ['s:dist b']);
assert.deepEqual(dop.points.map((p) => p['s:dist b']), [5700, 5880, 5940]);
const usd = buildPriceChart({ rows, offers, filter: { currency: 'USD' }, now, currentGeneric: G });
assert.deepEqual(usd.series.map((s) => s.key), ['s:dist a', 'other', 'generic']);

// --- Tabla y estadísticas: el mismo filtro, conservando anulados (la tabla los muestra tachados). -------------------
assert.deepEqual(filterHistoryRows(rows, { types: ['supplier'], suppliers: ['Dist A'] }).map((r) => r.seq), [5, 4, 3, 1]);
assert.deepEqual(filterHistoryRows(rows, {}).length, rows.length);

// --- Opciones del filtro de proveedores: los del servidor, los cargados y las ofertas vigentes, sin repetir. --------
assert.deepEqual(historySupplierOptions(['Dist B', 'Viejo SRL'], rows, offers), ['Dist A', 'Dist B', 'Dist C', 'Viejo SRL']);

// --- Colores: el genérico es ámbar, como en el selector y el catálogo; los proveedores nunca lo usan. ---------------
assert.deepEqual(GENERIC_SERIES_COLOR, ['#b45309', '#fcd34d']);
assert.equal(seriesColor(all.series[3], 0, false), '#b45309');
assert.equal(seriesColor(all.series[3], 0, true), '#fcd34d');
const supplierColors = Array.from({ length: 12 }, (_, i) => seriesColor({ key: `s:${i}`, label: '', type: 'supplier', step: false }, i, false));
assert.equal(supplierColors.includes('#b45309'), false);
assert.equal(new Set(supplierColors.slice(0, 8)).size, 8, 'ocho proveedores, ocho colores distintos');

// --- Estado de la barra de filtros → filtro -------------------------------------------------------------------------
assert.deepEqual(DEFAULT_HISTORY_FILTER_STATE, { preset: 'all', customFrom: '', customTo: '', type: 'all', suppliers: [], currency: 'all' });
assert.deepEqual(historyFilter(DEFAULT_HISTORY_FILTER_STATE, now), {}, 'por defecto, todo el historial en USD');
assert.deepEqual(
  historyFilter({ preset: '90d', customFrom: '', customTo: '', type: 'supplier', suppliers: ['Dist A'], currency: 'DOP' }, now),
  { from: '2026-09-04T15:00:00.000Z', types: ['supplier'], suppliers: ['Dist A'], currency: 'DOP' },
);
assert.deepEqual(historyFilter({ ...DEFAULT_HISTORY_FILTER_STATE, type: 'generic', currency: 'USD' }, now), { types: ['generic'], currency: 'USD' });
assert.deepEqual(historyFilter({ ...DEFAULT_HISTORY_FILTER_STATE, preset: 'custom', customFrom: '2026-03-01', customTo: '2026-03-31' }, now), { from: '2026-03-01T04:00:00.000Z', to: '2026-04-01T03:59:59.999Z' });
assert.deepEqual(historyFilter({ ...DEFAULT_HISTORY_FILTER_STATE, type: 'generic', suppliers: ['Dist A'] }, now), { types: ['generic'] }, 'con solo el genérico, los proveedores no aplican');

// --- Color estable por proveedor: filtrar no cambia el color de una línea (índice sobre todos los proveedores). -----
const palette = historySupplierOptions([], rows, offers);
const colorOf = (chart: ReturnType<typeof buildPriceChart>, key: string) => chart.series.find((s) => s.key === key)?.colorIndex;
const full = buildPriceChart({ rows, offers, filter: {}, now, palette });
const narrowed = buildPriceChart({ rows, offers, filter: { suppliers: ['Dist B'] }, now, palette });
assert.equal(colorOf(full, 's:dist b'), 1);
assert.equal(colorOf(narrowed, 's:dist b'), 1, 'Dist B keeps its color when Dist A is filtered out');
assert.equal(colorOf(full, 'generic'), undefined);
// Un proveedor que solo está en la lista del servidor (sin filas cargadas ni oferta) también ocupa su color.
const withServer = buildPriceChart({ rows, offers, filter: { suppliers: ['Dist B'] }, now, palette: historySupplierOptions(['Zeta SRL'], [], offers) });
assert.equal(colorOf(withServer, 's:dist b'), 1, 'Zeta SRL sorts after the Dist ones');
const withEarly = buildPriceChart({ rows, offers, filter: { suppliers: ['Dist B'] }, now, palette: historySupplierOptions(['Aaa Viejo'], [], offers) });
assert.equal(colorOf(withEarly, 's:dist b'), 2, 'a server-only supplier that sorts first shifts the others consistently');

// Tipado: un registro del servidor sirve tal cual.
const _serverRow: PriceHistoryRecord = {} as EquipmentPriceObservation;
void _serverRow;
console.log('testPriceHistoryChart: ok');
