// Filtros del historial de precios (shared/priceHistoryFilter.ts): tipo de precio, proveedores, rango de tiempo y
// moneda, iguales en la API, la app y los agentes. Más el registro de ofertas por proveedor (offerObservations).
import assert from 'node:assert/strict';
import { offerObservations, type EquipmentPriceObservation, type PricedItem } from '../../shared/equipmentPrices';
import {
  PRICE_RANGE_PRESETS,
  matchesPriceHistoryFilter,
  parsePriceHistoryFilter,
  priceHistoryFilterParams,
  priceTypeOf,
  rangeForPreset,
  supplierKey,
  type PriceHistoryFilter,
} from '../../shared/priceHistoryFilter';

const id = (n: number) => `po-00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const row = (n: number, extra: Partial<EquipmentPriceObservation> = {}): EquipmentPriceObservation => ({
  id: id(n), seq: n, equipmentId: 'eq-f', kind: 'observation', priceUSD: 100, source: 'supplier_offer', supplierName: 'Dist A',
  originalCurrency: 'USD', originalPrice: 100, observedAt: '2026-06-15T12:00:00.000Z', ...extra,
});

// --- Registro por oferta de proveedor: cada cambio de precio, con proveedor, moneda y monto original. ------------------
const item = (offers: PricedItem['supplierPrices']): PricedItem => ({ id: 'eq-f', supplierPrices: offers });
const usd = { id: 'sp-a', supplierName: 'Dist A', priceUSD: 100, currency: 'USD' as const };
const dop = { id: 'sp-b', supplierName: 'Dist B', priceUSD: 100, currency: 'DOP' as const, priceDOP: 6000 };
assert.deepEqual(
  offerObservations(null, item([usd, dop])).map((c) => [c.supplierName, c.supplierOfferId, c.originalCurrency, c.originalPrice, c.priceUSD]),
  [['Dist A', 'sp-a', 'USD', 100, 100], ['Dist B', 'sp-b', 'DOP', 6000, 100]],
  'una oferta nueva por proveedor es un registro con su moneda y monto originales',
);
assert.deepEqual(offerObservations(item([usd, dop]), item([{ ...usd, priceUSD: 105 }, dop])).map((c) => c.supplierOfferId), ['sp-a'], 'solo el proveedor que cambió');
assert.deepEqual(
  offerObservations(item([usd, dop]), item([usd, { ...dop, priceDOP: 6300 }])).map((c) => [c.supplierOfferId, c.originalPrice]),
  [['sp-b', 6300]],
  'un cambio del monto en RD$ es un cambio de precio aunque el USD guardado no cambie',
);
assert.deepEqual(
  offerObservations(item([dop]), item([{ ...dop, currency: 'USD', priceDOP: undefined }])).map((c) => [c.originalCurrency, c.originalPrice]),
  [['USD', 100]],
  'cambiar la moneda cotizada también es un cambio de precio',
);
assert.deepEqual(offerObservations(item([usd, dop]), item([usd, { ...dop, priceDOP: 6000.001 }])), [], 'el ruido de redondeo en RD$ no es un cambio');

// --- Tipo de precio -------------------------------------------------------------------------------------------------
assert.equal(priceTypeOf(row(1)), 'supplier');
assert.equal(priceTypeOf(row(2, { source: 'ai_scan' })), 'supplier');
assert.equal(priceTypeOf(row(3, { source: 'agent' })), 'supplier', 'un agente que cambia una oferta sigue siendo de proveedor');
assert.equal(priceTypeOf(row(4, { kind: 'generic', source: 'manual', supplierName: undefined })), 'generic');
assert.equal(priceTypeOf(row(5, { kind: 'generic', source: 'supplier_offer' })), 'generic', 'un genérico derivado de una oferta es genérico');
assert.equal(priceTypeOf(row(6, { source: 'proposal', supplierName: undefined, projectId: 'p1' })), 'other');
assert.equal(priceTypeOf(row(7, { source: 'manual', supplierName: undefined })), 'other');

// --- Clave de proveedor: mismo proveedor con otra escritura ----------------------------------------------------------
assert.equal(supplierKey('  Dist   A '), supplierKey('dist a'));
assert.equal(supplierKey('Ｄｉｓｔ A'), supplierKey('Dist A'), 'NFKC');
assert.notEqual(supplierKey('Dist A'), supplierKey('Dist B'));

// --- Coincidencia ---------------------------------------------------------------------------------------------------
const rows = [
  row(1, { observedAt: '2026-01-10T12:00:00.000Z' }),
  row(2, { supplierName: 'Dist B', originalCurrency: 'DOP', originalPrice: 6000, observedAt: '2026-05-10T12:00:00.000Z' }),
  row(3, { kind: 'generic', source: 'manual', supplierName: undefined, originalCurrency: undefined, originalPrice: undefined, observedAt: '2026-06-01T12:00:00.000Z' }),
  row(4, { source: 'proposal', supplierName: undefined, projectId: 'p1', observedAt: '2026-06-20T12:00:00.000Z' }),
  row(5, { supplierName: 'dist  a', observedAt: '2026-07-01T12:00:00.000Z' }),
];
const pick = (filter: PriceHistoryFilter) => rows.filter((r) => matchesPriceHistoryFilter(r, filter)).map((r) => r.seq);
assert.deepEqual(pick({}), [1, 2, 3, 4, 5], 'sin filtro, todo');
assert.deepEqual(pick({ types: ['generic'] }), [3]);
assert.deepEqual(pick({ types: ['supplier'] }), [1, 2, 5]);
assert.deepEqual(pick({ types: ['supplier', 'generic'] }), [1, 2, 3, 5]);
assert.deepEqual(pick({ suppliers: ['Dist A'] }), [1, 3, 4, 5], 'los proveedores solo acotan los registros de proveedor; nombres normalizados');
assert.deepEqual(pick({ suppliers: ['Dist A'], types: ['supplier'] }), [1, 5]);
assert.deepEqual(pick({ from: '2026-05-01T00:00:00.000Z' }), [2, 3, 4, 5]);
assert.deepEqual(pick({ from: '2026-05-01T00:00:00.000Z', to: '2026-06-01T12:00:00.000Z' }), [2, 3], 'el límite superior es inclusivo');
assert.deepEqual(pick({ currency: 'DOP' }), [2]);
assert.deepEqual(pick({ currency: 'USD' }), [1, 3, 4, 5], 'sin moneda original cuenta como USD');

// --- Rangos ---------------------------------------------------------------------------------------------------------
const now = new Date('2026-12-03T15:00:00.000Z');
assert.deepEqual([...PRICE_RANGE_PRESETS], ['30d', '90d', '6m', '1y', 'all', 'custom']);
assert.deepEqual(rangeForPreset('30d', now), { from: '2026-11-03T15:00:00.000Z' });
assert.deepEqual(rangeForPreset('90d', now), { from: '2026-09-04T15:00:00.000Z' });
assert.deepEqual(rangeForPreset('6m', now), { from: '2026-06-03T15:00:00.000Z' });
assert.deepEqual(rangeForPreset('1y', now), { from: '2025-12-03T15:00:00.000Z' });
assert.deepEqual(rangeForPreset('all', now), {});
// Fin de mes: restar meses se acota al último día del mes destino (31 de agosto − 6 meses = 28 de febrero).
assert.deepEqual(rangeForPreset('6m', new Date('2026-08-31T15:00:00.000Z')), { from: '2026-02-28T15:00:00.000Z' });
assert.deepEqual(rangeForPreset('1y', new Date('2028-02-29T15:00:00.000Z')), { from: '2027-02-28T15:00:00.000Z' });
// Personalizado: días de calendario en hora de la República Dominicana (UTC−4), ambos incluidos.
assert.deepEqual(rangeForPreset('custom', now, { from: '2026-03-01', to: '2026-03-31' }), { from: '2026-03-01T04:00:00.000Z', to: '2026-04-01T03:59:59.999Z' });
assert.deepEqual(rangeForPreset('custom', now, { from: '2026-03-01' }), { from: '2026-03-01T04:00:00.000Z' });
assert.deepEqual(rangeForPreset('custom', now, { from: '2026-04-01', to: '2026-03-01' }), { from: '2026-03-01T04:00:00.000Z', to: '2026-04-02T03:59:59.999Z' }, 'un rango invertido se ordena');
assert.deepEqual(rangeForPreset('custom', now, { from: 'nope' }), {}, 'una fecha inválida no filtra');

// --- Parámetros de la consulta (API y servicio) ---------------------------------------------------------------------
const full: PriceHistoryFilter = { from: '2026-01-01T00:00:00.000Z', to: '2026-02-01T00:00:00.000Z', types: ['supplier', 'generic'], suppliers: ['Dist A', 'Dist B'], currency: 'DOP' };
const params = priceHistoryFilterParams(full);
assert.deepEqual(params, [['from', full.from], ['to', full.to], ['type', 'supplier,generic'], ['supplier', 'Dist A'], ['supplier', 'Dist B'], ['currency', 'DOP']]);
const back = parsePriceHistoryFilter({ from: [full.from as string], to: [full.to as string], type: ['supplier,generic'], supplier: ['Dist A', 'Dist B'], currency: ['DOP'] });
assert.deepEqual(back, { ok: true, value: full }, 'ida y vuelta');
assert.deepEqual(priceHistoryFilterParams({}), []);
assert.deepEqual(parsePriceHistoryFilter({}), { ok: true, value: {} }, 'sin parámetros, sin filtro (clientes antiguos)');
assert.deepEqual(parsePriceHistoryFilter({ type: ['supplier,supplier'] }), { ok: true, value: { types: ['supplier'] } });
for (const bad of [
  { from: ['ayer'] }, { to: ['2026-13-45'] }, { from: ['2019-01-01T00:00:00Z'] }, { type: ['cheap'] }, { currency: ['EUR'] },
  { supplier: ['x'.repeat(256)] }, { supplier: ['a\u0000b'] }, { supplier: Array.from({ length: 51 }, (_, i) => `S${i}`) }, { from: ['a', 'b'] },
]) assert.equal(parsePriceHistoryFilter(bad).ok, false, JSON.stringify(bad).slice(0, 60));
assert.deepEqual(parsePriceHistoryFilter({ supplier: ['  ', 'Dist A'] }), { ok: true, value: { suppliers: ['Dist A'] } }, 'un proveedor vacío se ignora');

console.log('testPriceHistoryFilter: ok');
