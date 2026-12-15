// Suite consolidada «Prices». Cada sección es una suite original (su nombre) con todas sus comprobaciones; el kit
// restaura store, fetch y localStorage entre secciones.
import { isolateStore, section, suite, table } from './support/testKitB';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { findAgentTool } from '../../shared/agentTools/definitions';
import { validateJsonSchema } from '../../shared/agentTools/jsonSchema';
import type { PriceHistoryRecord } from '../../shared/agentTools/priceHistory';
import { type EquipmentPriceObservation, offerObservations, type PricedItem } from '../../shared/equipmentPrices';
import { PRICE_RANGE_PRESETS, matchesPriceHistoryFilter, parsePriceHistoryFilter, priceHistoryFilterParams, priceTypeOf, rangeForPreset, supplierKey, type PriceHistoryFilter } from '../../shared/priceHistoryFilter';
import { executeAgentTool } from '../features/agentTools/registry';
import { assistantOwner } from '../features/assistant/tools';
import { buildOffer, draftFromOffer, offerUsdEquivalent, switchOfferCurrency, priceSummary, readOnlyReason, suggestedEquipmentName, validateOfferDraft } from '../features/equipmentPrices/offerForm';
import { DEFAULT_HISTORY_FILTER_STATE, GENERIC_SERIES_COLOR, buildPriceChart, filterHistoryRows, historyFilter, historySupplierOptions, seriesColor } from '../features/equipmentPrices/priceChart';
import { useSimulationStore } from '../store/useSimulationStore';
import type { ExtractedPriceCatalogItem, SolarEquipmentItem, EquipmentSupplierPrice } from '../types/equipment';
import { planPriceCatalogImport, isPriceCatalogPlanApplied } from '../utils/priceCatalogImport';

const done = suite('Prices');
isolateStore(useSimulationStore);

// Importar una lista de precios: el lote entero se valida antes de tocar el catálogo (nombres repetidos, ya existentes,
// filas duplicadas, permisos, otro ámbito), la oferta preferida conserva su id, una escritura rechazada no cuenta como
// aplicada, y la columna «Actualizar genérico» (ADR 0006 §4).
await section('PriceCatalogImport', async () => {
  const offer = (id: string, supplierName: string, priceUSD: number) => ({ id, supplierName, priceUSD, updatedAt: '2026-01-01' });
  const row: ExtractedPriceCatalogItem = { id: 'row-1', extractedModelName: 'New Model', brand: 'QA', equipmentType: 'panel', priceUSD: 150, matchConfidence: 0, action: 'create_new', selected: true };
  const existing: SolarEquipmentItem = {
    id: 'stable-id', type: 'panel', brand: 'QA', modelSeries: 'M1', displayName: 'Existing Model', powerW: 600, preferredSupplierId: 'stable-offer',
    supplierPrices: [offer('stable-offer', 'Supplier QA', 100), offer('other-offer', 'Other supplier', 200)], createdAt: '2026-01-01', updatedAt: '2026-01-01',
  };
  const catalog = () => JSON.stringify(useSimulationStore.getState().equipmentCatalog);
  useSimulationStore.setState({
    equipmentCatalog: [existing], equipmentChanges: {}, equipmentDeletionQueue: [],
    syncSettings: { ...useSimulationStore.getState().syncSettings, authToken: null, currentUser: null, autoSyncEnabled: false },
  });
  const before = catalog();
  const admin = { user: { role: 'ADMIN', organizationId: 'org-a' }, serverUrl: 'https://qa.invalid' } as const;
  const update = { ...row, action: 'update_price' as const, matchedEquipmentId: existing.id, extractedModelName: existing.displayName };
  assert.throws(() => planPriceCatalogImport([row, { ...row, id: 'row-2', extractedModelName: '  NEW   MODEL  ' }], [existing], 'Supplier QA'), /mismo nombre/);
  assert.equal(catalog(), before, 'Failed batch preflight must never mutate catalog or discard IDs/offers');
  assert.throws(() => planPriceCatalogImport([{ ...row, extractedModelName: ' EXISTING   MODEL ' }], [existing], 'Supplier QA'), /ya existe/);
  assert.throws(() => planPriceCatalogImport([update, { ...update, id: 'second' }], [existing], 'Supplier QA'), /Varias filas/);
  assert.throws(() => planPriceCatalogImport([row], [existing], 'Supplier QA', { user: { role: 'VIEWER', organizationId: 'org-a' } }), /solo puede/);
  assert.throws(() => planPriceCatalogImport([row, update], [{ ...existing, organizationId: 'org-b' }], 'Supplier QA', admin), /otro ámbito/);
  assert.throws(() => planPriceCatalogImport([update], [{ ...existing, syncServerUrl: 'https://other.invalid' }], 'Supplier QA', admin), /otro ámbito/);
  assert.equal(catalog(), before, 'Mixed valid/protected batch must remain untouched');
  const plan = planPriceCatalogImport([row, { ...update, originalCurrency: 'DOP', originalPrice: 9000 }], [existing], 'Supplier QA');
  assert.equal(plan.updates[0].supplierPrice.id, 'stable-offer', 'Updating an existing supplier must retain the preferred offer ID');
  assert.equal(plan.updates[0].supplierPrice.priceDOP, 9000);
  assert.equal(isPriceCatalogPlanApplied(plan, [existing]), false, 'A denied/rejected mutation cannot yield false success');
  for (const create of plan.creates) useSimulationStore.getState().addEquipmentItem(create);
  useSimulationStore.getState().batchUpdateSupplierPrices(plan.updates);
  const after = useSimulationStore.getState().equipmentCatalog;
  assert.equal(isPriceCatalogPlanApplied(plan, after), true);
  assert.equal(after.length, 2);
  const original = after.find((item) => item.id === existing.id)!;
  const price = (id: string) => original.supplierPrices?.find((o) => o.id === id)?.priceUSD;
  assert.deepEqual([original.preferredSupplierId, price('other-offer'), price('stable-offer')], ['stable-offer', 200, 150]);
  assert.ok(after.some((item) => item.id === plan.creates[0].id));
  // ADR 0006 §4: columna «Actualizar genérico» de la revisión (sin diálogo extra).
  const { genericImportChoice, genericUpdatesFromImport } = await import('../utils/priceCatalogImport');
  table(([generic, offered]: readonly [number | null | undefined, number]) => genericImportChoice(generic, offered), [
    [[undefined, 150], 'checked'], [[null, 150], 'checked'], [[120, 150], 'unchecked'], [[150, 150.004], 'hidden'], [[undefined, 0], 'hidden'],
  ], 'sin genérico: marcada; otro genérico: desmarcada; igual (tolerancia) o precio ≤ 0: oculta');
  const genericPlan = planPriceCatalogImport([row, { ...update, id: 'row-upd', priceUSD: 140 }], [existing], 'Supplier QA');
  assert.deepEqual(genericPlan.targets.map((target) => [target.rowId, target.priceUSD]), [['row-1', 150], ['row-upd', 140]], 'each selected row maps to its equipment and price');
  assert.equal(genericPlan.targets[0].equipmentId, genericPlan.creates[0].id, 'created rows map to the new equipment id');
  assert.equal(genericPlan.targets[1].equipmentId, existing.id);
  assert.deepEqual(genericUpdatesFromImport(genericPlan, new Set(['row-upd'])), [{ equipmentId: existing.id, priceUSD: 140 }]);
  assert.deepEqual(genericUpdatesFromImport(genericPlan, new Set()), [], 'created items get a generic price only when checked');
});

// Agregación del historial para la gráfica del catálogo (src/features/equipmentPrices/priceChart.ts): una línea por
// proveedor y otra para el genérico (ámbar), con los filtros aplicados, sin inventar puntos.
await section('PriceHistoryChart', async () => {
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
});

// Filtros del historial de precios (shared/priceHistoryFilter.ts): tipo de precio, proveedores, rango de tiempo y
// moneda, iguales en la API, la app y los agentes. Más el registro de ofertas por proveedor (offerObservations).
await section('PriceHistoryFilter', async () => {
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
});

// Vista «Historial» del modal de ofertas (ADR 0006 §6): fusión con lo pendiente, resumen mensual sin datos
// inventados, variación, «Propuesta eliminada», solo lectura para LECTOR y anulación del genérico vigente.
await section('PriceHistoryView', async () => {
  registerHooks({ load: (url, context, next) => (url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : next(url, context)) });
  const { useSimulationStore } = await import('../store/useSimulationStore');
  const { effectiveGenericPrice } = await import('../store/slices/equipmentPriceSlice');
  const { mergePriceHistory, previousGenericPrice, voidHistoryRecord, revertCandidates, PRICE_SOURCE_LABELS, settledRows, holdSettled, applyFirstPage, currentHistoryGenericId } = await import('../features/equipmentPrices/priceHistory');
  const { PriceHistoryContent, PriceHistoryFilters } = await import('../components/common/equipment/PriceHistory');
  const serverUrl = 'https://history.invalid';
  const editor = { id: 'ana', name: 'Ana', email: 'ana@example.invalid', role: 'EDITOR' as 'EDITOR' | 'LECTOR', organizationId: 'org-a' };
  const session = (user = editor) => ({ serverUrl, authToken: 'synthetic', currentUser: user, autoSyncEnabled: false });
  const panel: SolarEquipmentItem = {
    id: 'eq-h', type: 'panel', brand: 'QA', modelSeries: 'H', displayName: 'Panel Historial', powerW: 600,
    createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', organizationId: 'org-a', syncServerUrl: serverUrl,
  };
  const id = (n: number) => `po-00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const record = (n: number, extra: Partial<EquipmentPriceObservation>): EquipmentPriceObservation => ({
    id: id(n), seq: n, equipmentId: panel.id, kind: 'observation', priceUSD: 100, source: 'supplier_offer', observedAt: '2026-01-15T12:00:00.000Z', createdByName: 'Ana', ...extra,
  });
  // Enero 100; abril 110 (oferta, anulación en cola) y 90 (propuesta borrada); octubre 120 (propuesta viva); marzo vacío.
  const server: EquipmentPriceObservation[] = [
    record(7, { kind: 'generic', priceUSD: 115, source: 'manual', observedAt: '2026-10-20T12:00:00.000Z' }),
    record(6, { priceUSD: 120, source: 'proposal', projectId: 'p-live', projectName: 'Hotel Brisa', projectCode: 'SP-77', observedAt: '2026-10-10T12:00:00.000Z' }),
    record(5, { priceUSD: 90, source: 'proposal', projectId: 'p-gone', projectName: null, projectCode: null, observedAt: '2026-04-12T12:00:00.000Z' }),
    record(4, { priceUSD: 110, supplierName: 'Dist QA', originalCurrency: 'DOP', originalPrice: 6600, observedAt: '2026-04-05T12:00:00.000Z' }),
    record(3, { kind: 'generic', priceUSD: 105, source: 'supplier_offer', supplierName: 'Dist QA', observedAt: '2026-02-01T12:00:00.000Z' }),
    record(2, { priceUSD: 999, voidedAt: '2026-02-02T00:00:00.000Z', observedAt: '2026-02-01T12:00:00.000Z' }),
    record(1, { priceUSD: 100, supplierName: 'Dist QA', observedAt: '2026-01-15T12:00:00.000Z' }),
  ];
  // --- Fusión con la cola local: registros y anulaciones pendientes del usuario actual, solo de este equipo.
  useSimulationStore.getState().setSyncSettings(session());
  const scope = useSimulationStore.getState().workspaceScope;
  useSimulationStore.setState({
    equipmentCatalog: [panel], equipmentConflicts: {}, genericPrices: { [panel.id]: { priceUSD: 115, observedAt: '2026-10-20T12:00:00.000Z', observationId: id(7) } },
    pricePending: {
      observations: [
        { id: id(50), equipmentId: panel.id, kind: 'observation', priceUSD: 130, source: 'manual', observedAt: '2026-11-01T12:00:00.000Z', scope, userId: 'ana' },
        { id: id(51), equipmentId: 'otro', kind: 'observation', priceUSD: 1, source: 'manual', observedAt: '2026-11-01T12:00:00.000Z', scope, userId: 'ana' },
        { id: id(52), equipmentId: panel.id, kind: 'observation', priceUSD: 2, source: 'manual', observedAt: '2026-11-01T12:00:00.000Z', scope, userId: 'otra' },
      ],
      voids: [{ id: id(4), scope, userId: 'ana' }],
    },
  });
  const rows = mergePriceHistory(server, useSimulationStore.getState(), panel.id);
  assert.equal(rows[0].id, id(50), 'pending records go first');
  assert.equal(rows[0].pendingSync, true);
  assert.equal(rows[0].createdByName, 'Ana', 'a pending record is authored by the current user');
  assert.ok(!rows.some((row) => row.id === id(51) || row.id === id(52)), 'other equipment or other users never appear');
  assert.equal(rows.find((row) => row.id === id(4))?.voidPending, true, 'a queued void marks the server record');
  assert.equal(rows.length, server.length + 1);
  assert.equal(PRICE_SOURCE_LABELS.proposal, 'Propuesta');
  // --- Contenido: gráfico accesible, resumen mensual (meses vacíos vacíos), variación, inicio, tabla.
  Object.assign(useSimulationStore.getInitialState(), useSimulationStore.getState());
  type ContentProps = Parameters<typeof PriceHistoryContent>[0];
  const render = (canVoid: boolean, extra: Partial<ContentProps> = {}) =>
    renderToStaticMarkup(React.createElement(PriceHistoryContent, {
      rows, status: 'ready', hasMore: false, canVoid, onVoid: () => {}, onLoadMore: () => {}, now: new Date('2026-11-21T12:00:00.000Z'), ...extra,
    }));
  const html = render(true);
  assert.match(html, /role="img"/);
  assert.match(html, /aria-label="Precio en el tiempo:[^"]*registros/);
  assert.match(html, /El historial empieza el \d/);
  const monthsStart = html.indexOf('data-history-months');
  assert.ok(monthsStart > 0, 'monthly summary table');
  const monthly = html.slice(monthsStart, html.indexOf('</table>', monthsStart));
  const monthRow = (label: string) => monthly.split('<tr').find((row) => row.includes(`>${label}<`)) ?? '';
  assert.match(monthRow('Ene'), /US\$\s?100[.,]00/);
  assert.match(monthRow('Abr'), /US\$\s?90[.,]00/, 'a record with a queued void leaves the statistics');
  assert.doesNotMatch(monthRow('Mar'), /US\$/, 'a month without records stays empty');
  assert.match(monthRow('Mar'), /(<td><\/td>){4}/, 'empty cells, never filled');
  assert.match(html, /3 meses/);
  assert.match(html, /6 meses/);
  assert.match(html, /12 meses/);
  assert.match(html, /Propuesta eliminada/);
  assert.match(html, /SP-77 · Hotel Brisa/);
  assert.match(html, /pendiente de sincronizar/);
  assert.match(html, /DOP\s?6[.,]600/);
  assert.match(html, />Anular</);
  assert.match(html, /Anulado/);
  assert.match(html, /Oferta de proveedor/);
  assert.match(html, /Precio genérico/);
  assert.doesNotMatch(html, /bg-(amber|red|yellow)-/, 'no coloured warning boxes');
  // Variación con datos: julio → octubre (+20 %) a 3 meses.
  const change = renderToStaticMarkup(React.createElement(PriceHistoryContent, {
    rows: [record(20, { priceUSD: 100, observedAt: '2026-07-10T12:00:00.000Z' }), record(21, { priceUSD: 120, observedAt: '2026-10-10T12:00:00.000Z' })],
    status: 'ready', hasMore: false, canVoid: false, onVoid: () => {}, onLoadMore: () => {}, now: new Date('2026-11-21T12:00:00.000Z'),
  }));
  assert.match(change, /3 meses[^<]*<\/span>\s*<strong[^>]*>\+20[.,]0\s?%/);
  // LECTOR: solo lectura.
  assert.doesNotMatch(render(false), />Anular</, 'readers cannot void');
  // Estados sin servidor: una línea gris, y lo pendiente sigue visible.
  const offline = render(true, { status: 'offline', rows: rows.filter((row) => row.pendingSync) });
  assert.match(offline, /Sin conexión/);
  assert.match(offline, /pendiente de sincronizar/);
  assert.match(render(true, { status: 'unsupported', rows: [] }), /no está disponible/);
  assert.match(render(true, { status: 'ready', rows: [] }), /Aún no hay registros/);
  assert.match(render(true, { hasMore: true }), />Cargar más</);
  // --- Anular el genérico vigente devuelve en la cabecera el anterior (registro 3), no «sin genérico».
  useSimulationStore.setState({ pricePending: { observations: [], voids: [] } });
  const fresh = mergePriceHistory(server, useSimulationStore.getState(), panel.id);
  assert.equal(previousGenericPrice(fresh, id(7))?.observationId, id(3));
  assert.equal(effectiveGenericPrice(useSimulationStore.getState(), panel.id)?.priceUSD, 115);
  assert.equal(voidHistoryRecord(panel.id, id(7), fresh), true);
  assert.equal(effectiveGenericPrice(useSimulationStore.getState(), panel.id)?.priceUSD, 105, 'the previous generic comes back at once');
  assert.deepEqual(useSimulationStore.getState().pricePending.voids.map((entry) => entry.id), [id(7)]);
  // Anular un registro que no es el genérico vigente no toca el mapa.
  assert.equal(voidHistoryRecord(panel.id, id(1), fresh), true);
  assert.equal(effectiveGenericPrice(useSimulationStore.getState(), panel.id)?.priceUSD, 105);
  // Con un filtro activo las filas no bastan para saber cuál genérico vuelve (G1 USD, G2 RD$, G3 vigente: filtrando
  // USD faltaría G2): no se toca el mapa local y la siguiente descarga lo trae.
  assert.equal(revertCandidates(fresh, {}), fresh);
  assert.deepEqual(revertCandidates(fresh, { currency: 'USD' }), []);
  assert.equal(previousGenericPrice(revertCandidates(fresh, { currency: 'USD' }), id(7)), null);
  // LECTOR no anula.
  useSimulationStore.getState().setSyncSettings(session({ ...editor, role: 'LECTOR' }));
  assert.equal(voidHistoryRecord(panel.id, id(6), fresh), false);
  // --- Revisión: la cola se vacía con la vista abierta (anulación y registro aceptados por el servidor).
  useSimulationStore.getState().setSyncSettings(session());
  const queued = {
    observations: [{ id: id(60), equipmentId: panel.id, kind: 'observation' as const, priceUSD: 140, source: 'manual' as const, observedAt: '2026-11-20T12:00:00.000Z', scope, userId: 'ana' }],
    voids: [{ id: id(6), scope, userId: 'ana' }],
  };
  useSimulationStore.setState({ pricePending: queued });
  const before = mergePriceHistory(server, useSimulationStore.getState(), panel.id);
  assert.equal(before.find((row) => row.id === id(6))?.voidPending, true);
  useSimulationStore.setState({ pricePending: { observations: [], voids: [] } }); // the sync acknowledged both
  const after = mergePriceHistory(server, useSimulationStore.getState(), panel.id);
  const settled = settledRows(before, after);
  assert.deepEqual(settled.map((row) => row.id).sort(), [id(6), id(60)].sort(), 'rows that left the queue are detected');
  const held = holdSettled(after, settled);
  assert.equal(held.find((row) => row.id === id(6))?.voidPending, true, 'a void being confirmed never flips back to «Activo»');
  assert.equal(held.find((row) => row.id === id(60))?.pendingSync, true, 'an acknowledged pending record does not vanish');
  assert.doesNotMatch(
    renderToStaticMarkup(React.createElement(PriceHistoryContent, { rows: held, status: 'ready', hasMore: false, canVoid: true, onVoid: () => {}, onLoadMore: () => {} })),
    /aria-label="Anular registro de US\$\s?120/,
    'no «Anular» link on the void being confirmed',
  );
  // The view then refetches the first page: server truth replaces the snapshot rows, older pages stay.
  const older = record(0, { priceUSD: 80, observedAt: '2025-12-01T12:00:00.000Z' });
  const snapshot = [...server, older];
  const page = [record(60, { priceUSD: 140, source: 'manual', observedAt: '2026-11-20T12:00:00.000Z' }), ...server.map((row) => (row.id === id(6) ? { ...row, voidedAt: '2026-11-21T10:00:00.000Z' } : row))];
  const refreshed = applyFirstPage(snapshot, page);
  assert.equal(refreshed[0].id, id(60), 'the acknowledged record arrives from the server');
  assert.ok(refreshed.find((row) => row.id === id(6))?.voidedAt, 'the void is confirmed by the server');
  assert.equal(refreshed[refreshed.length - 1].id, older.id, 'older loaded pages are kept');
  assert.equal(new Set(refreshed.map((row) => row.id)).size, refreshed.length, 'no duplicates');
  assert.deepEqual(settledRows(after, after), [], 'nothing settles when the queue does not change');
  // --- Revisión: con dos genéricos pendientes, el vigente es el más reciente (como la cabecera).
  const twoPending = {
    observations: [
      { id: id(70), equipmentId: panel.id, kind: 'generic' as const, priceUSD: 150, source: 'manual' as const, observedAt: '2026-11-20T10:00:00.000Z', scope, userId: 'ana' },
      { id: id(71), equipmentId: panel.id, kind: 'generic' as const, priceUSD: 160, source: 'manual' as const, observedAt: '2026-11-20T11:00:00.000Z', scope, userId: 'ana' },
    ],
    voids: [],
  };
  useSimulationStore.setState({ pricePending: twoPending });
  const pendingRows = mergePriceHistory(server, useSimulationStore.getState(), panel.id);
  assert.equal(effectiveGenericPrice(useSimulationStore.getState(), panel.id)?.observationId, id(71));
  assert.equal(currentHistoryGenericId(pendingRows), id(71), 'the newest pending generic is the current one');
  const twoHtml = renderToStaticMarkup(React.createElement(PriceHistoryContent, {
    rows: pendingRows, status: 'ready', hasMore: false, canVoid: false, onVoid: () => {}, onLoadMore: () => {}, now: new Date('2026-11-21T12:00:00.000Z'),
  }));
  const statusOf = (price: string) => twoHtml.slice(twoHtml.indexOf('data-history-records')).split('<tr').find((row) => new RegExp(`US\\$\\s?${price}[.,]00`).test(row)) ?? '';
  assert.match(statusOf('160'), /Genérico vigente/);
  assert.doesNotMatch(statusOf('150'), /Genérico vigente/);
  assert.match(twoHtml, /precio genérico vigente US\$\s?160/, 'the chart summary uses the newest pending generic');
  // An explicit currentId (the view passes effectiveGenericPrice) wins.
  const explicit = renderToStaticMarkup(React.createElement(PriceHistoryContent, {
    rows: pendingRows, currentId: id(70), status: 'ready', hasMore: false, canVoid: false, onVoid: () => {}, onLoadMore: () => {}, now: new Date('2026-11-21T12:00:00.000Z'),
  }));
  assert.match(explicit, /precio genérico vigente US\$\s?150/);
  useSimulationStore.setState({ pricePending: { observations: [], voids: [] } });
  // --- Revisión: con páginas sin cargar no se afirma el inicio del historial.
  const partial = render(true, { hasMore: true });
  assert.doesNotMatch(partial, /El historial empieza/, 'no start date while older pages exist');
  assert.match(partial, /Registros cargados desde \d/);
  assert.match(partial, /Variación del promedio mensual \(registros cargados\)/);
  assert.match(partial, /<caption>[^<]*\(registros cargados\)<\/caption>/);
  assert.doesNotMatch(html, /registros cargados/, 'complete history: no partial captions');
  // --- Revisión: un fallo de «Cargar más» se muestra junto al botón, que sigue disponible para reintentar.
  const retry = render(true, { hasMore: true, loadMoreError: 'Tiempo agotado' });
  assert.match(retry, />Cargar más</);
  assert.match(retry, /No se pudieron cargar más registros: Tiempo agotado/);
  assert.doesNotMatch(retry, /No se pudo cargar el historial/, 'the loaded rows are not replaced by a page-level error');
  // --- Botón «Historial» en la cabecera del modal: con sesión (también LECTOR), nunca sin sesión.
  const { SupplierPricesDetailModal } = await import('../components/common/SupplierPricesDetailModal');
  useSimulationStore.setState({ supplierPriceModalEquipment: panel });
  Object.assign(useSimulationStore.getInitialState(), useSimulationStore.getState());
  assert.match(renderToStaticMarkup(React.createElement(SupplierPricesDetailModal)), />Historial</, 'readers can open the history');
  useSimulationStore.getState().setSyncSettings({ serverUrl, authToken: null, currentUser: null, autoSyncEnabled: false });
  Object.assign(useSimulationStore.getInitialState(), useSimulationStore.getState());
  assert.doesNotMatch(renderToStaticMarkup(React.createElement(SupplierPricesDetailModal)), /Historial/, 'hidden without a session');
  // El vigente conocido manda aunque el filtro deje fuera su fila: un genérico antiguo nunca pasa a «Genérico vigente».
  const oldOnly = renderToStaticMarkup(React.createElement(PriceHistoryContent, {
    rows: server.filter((row) => row.seq === 3), currentId: id(7), status: 'ready', hasMore: false, canVoid: false, onVoid: () => {}, onLoadMore: () => {}, now: new Date('2026-11-21T12:00:00.000Z'), filter: { to: '2026-03-01T00:00:00.000Z' },
  }));
  assert.doesNotMatch(oldOnly, /Genérico vigente/);
  // --- Filtros: la tabla, el resumen y la gráfica usan las mismas filas filtradas. -----------------------------------
  const onlyGeneric = render(false, { filter: { types: ['generic'] } });
  const recordRows = onlyGeneric.slice(onlyGeneric.indexOf('data-history-records')).split('<tr').slice(2);
  assert.ok(recordRows.length > 0 && recordRows.every((row) => /Precio genérico/.test(row)), 'solo registros del precio genérico');
  assert.match(onlyGeneric, /aria-label="Precio en el tiempo:[^"]*Precio genérico/);
  const noMatch = render(false, { filter: { types: ['supplier'], suppliers: ['Nadie'] } });
  assert.match(noMatch, /Ningún registro coincide con los filtros/);
  assert.doesNotMatch(noMatch, /data-history-records/);
  // Una línea por proveedor: la etiqueta accesible nombra las series.
  const bySupplier = render(false, { offers: [{ id: 'sp-1', supplierName: 'Dist QA', priceUSD: 112 }] });
  assert.match(bySupplier, /aria-label="Precio en el tiempo:[^"]*Dist QA/);
  // Barra de filtros: rango, tipo, proveedores y moneda, con lo elegido marcado.
  const bar = renderToStaticMarkup(React.createElement(PriceHistoryFilters, {
    value: { preset: 'custom', customFrom: '2026-03-01', customTo: '2026-03-31', type: 'supplier', suppliers: ['Dist QA'], currency: 'DOP' },
    supplierOptions: ['Dist QA', 'Otro SRL'], onChange: () => {},
  }));
  for (const label of ['30 días', '90 días', '6 meses', '1 año', 'Todo', 'Personalizado', 'Proveedor', 'Genérico', 'Todo en USD', 'Cotizado en RD$', 'Otro SRL'])
    assert.ok(bar.includes(label), label);
  assert.match(bar, /type="date"[^>]*value="2026-03-01"/);
  assert.match(bar, /<input[^>]*checked=""[^>]*value="Dist QA"|<input[^>]*value="Dist QA"[^>]*checked=""/);
  assert.doesNotMatch(bar, /<input[^>]*checked=""[^>]*value="Otro SRL"|<input[^>]*value="Otro SRL"[^>]*checked=""/);
  const barAll = renderToStaticMarkup(React.createElement(PriceHistoryFilters, {
    value: { preset: 'all', customFrom: '', customTo: '', type: 'generic', suppliers: [], currency: 'all' }, supplierOptions: ['Dist QA'], onChange: () => {},
  }));
  assert.doesNotMatch(barAll, /type="date"/, 'las fechas solo con «Personalizado»');
  assert.doesNotMatch(barAll, /value="Dist QA"/, 'con solo el genérico no se eligen proveedores');
});

// Herramienta de agente `get_price_history` (ADR 0006 §6) en la app: lectura por SyncService con transporte sintético,
// registros + resumen, lo pendiente local marcado, sin sesión apagada y equipos fuera del espacio rechazados.
await section('PriceHistoryAgentTool', async () => {
  const serverUrl = 'https://agent-history.invalid';
  const user = { id: 'ana', name: 'Ana', email: 'ana@example.invalid', role: 'LECTOR' as const, organizationId: 'org-a' };
  const panel: SolarEquipmentItem = {
    id: 'eq-a', type: 'panel', brand: 'QA', modelSeries: 'A', displayName: 'Panel A', powerW: 600,
    createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', organizationId: 'org-a', syncServerUrl: serverUrl,
  };
  const id = (n: number) => `po-00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const definition = findAgentTool('get_price_history');
  assert.ok(definition, 'declared in shared/agentTools/definitions.ts');
  assert.equal(definition.kind, 'read');
  assert.equal(definition.category, 'pricing');
  assert.deepEqual(definition.inputSchema.required, ['equipmentId']);
  assert.deepEqual(validateJsonSchema(definition.inputSchema, { equipmentId: 'eq-a', limit: 20 }), []);
  assert.ok(validateJsonSchema(definition.inputSchema, { equipmentId: 'eq-a', limit: 1000 }).length, 'limit is bounded');
  assert.ok(validateJsonSchema(definition.inputSchema, { equipmentId: 'eq-a', projectName: 'x' }).length, 'strict schema');
  const requests: string[] = [];
  let mode: 'ok' | 'missing' | 'down' = 'ok';
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    requests.push(url.pathname + url.search);
    if (mode === 'down') throw new TypeError('network down');
    if (mode === 'missing') return new Response('Not Found', { status: 404 });
    assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer synthetic');
    if (url.pathname === '/api/equipment-prices')
      return Response.json({
        success: true,
        nextBefore: 3,
        observations: [
          { id: id(5), seq: 5, equipmentId: 'eq-a', kind: 'generic', priceUSD: 110, source: 'manual', observedAt: '2026-10-20T12:00:00.000Z', createdByName: 'Ana', createdById: 'ana', voidedAt: null },
          { id: id(4), seq: 4, equipmentId: 'eq-a', kind: 'observation', priceUSD: 120, source: 'proposal', projectId: 'p1', projectName: 'Hotel Brisa', projectCode: 'SP-77', observedAt: '2026-10-10T12:00:00.000Z', createdByName: 'Ana', voidedAt: null },
          { id: id(3), seq: 3, equipmentId: 'eq-a', kind: 'observation', priceUSD: 100, source: 'supplier_offer', supplierName: 'Dist QA', originalCurrency: 'DOP', originalPrice: 6000, observedAt: '2026-07-10T12:00:00.000Z', createdByName: 'Luis', voidedAt: null },
        ],
      });
    return Response.json({ success: false }, { status: 500 });
  }) as typeof fetch;
  const ctx = () => ({ source: 'mcp' as const, owner: assistantOwner() });
  const call = (args: Record<string, unknown>) => executeAgentTool({ name: 'get_price_history', args }, ctx());
  // Sin sesión: la función está apagada.
  useSimulationStore.setState({ equipmentCatalog: [{ ...panel, organizationId: undefined, syncServerUrl: undefined }], deletedEquipmentIds: [], workspaceScope: 'local' });
  useSimulationStore.getState().setSyncSettings({ serverUrl, authToken: null, currentUser: null, autoSyncEnabled: false });
  const local = await call({ equipmentId: 'eq-a' });
  assert.equal(local.status, 'error');
  assert.match((local as { message: string }).message, /sesión/);
  assert.equal(requests.length, 0, 'no request without a session');
  // Con sesión (LECTOR también lee).
  useSimulationStore.getState().setSyncSettings({ serverUrl, authToken: 'synthetic', currentUser: user, autoSyncEnabled: false });
  const scope = useSimulationStore.getState().workspaceScope;
  useSimulationStore.setState({
    equipmentCatalog: [panel], deletedEquipmentIds: [], genericPrices: { 'eq-a': { priceUSD: 110, observedAt: '2026-10-20T12:00:00.000Z', observationId: id(5) } },
    pricePending: { observations: [{ id: id(9), equipmentId: 'eq-a', kind: 'observation', priceUSD: 130, source: 'manual', observedAt: '2026-10-25T12:00:00.000Z', scope, userId: 'ana' }], voids: [] },
  });
  const result = await call({ equipmentId: 'eq-a', limit: 20 });
  assert.equal(result.status, 'ok', JSON.stringify(result));
  assert.equal(requests.at(-1), '/api/equipment-prices?equipmentId=eq-a&limit=20');
  const data = (result as { data: any }).data;
  assert.equal(data.equipmentId, 'eq-a');
  assert.equal(data.equipmentName, 'Panel A');
  assert.deepEqual(data.genericPrice, { priceUSD: 110, observedAt: '2026-10-20T12:00:00.000Z' });
  assert.equal(data.records.length, 4);
  assert.equal(data.records[0].pendingSync, true, 'local pending records are marked');
  const proposal = data.records.find((r: any) => r.source === 'proposal');
  assert.equal(proposal.projectCode, 'SP-77');
  assert.equal(proposal.projectName, 'Hotel Brisa', 'same exposure as search_projects/get_project');
  assert.equal(proposal.createdById, undefined, 'no internal user ids');
  const offer = data.records.find((r: any) => r.source === 'supplier_offer');
  assert.equal(offer.originalCurrency, 'DOP');
  assert.equal(offer.originalPrice, 6000);
  assert.equal(data.stats.change.m3, 25, 'October (120 and the pending 130) against July (100)');
  assert.equal(data.stats.change.m12, null, 'no reference month, no invented change');
  assert.equal(data.stats.byCalendarMonth.length, 12);
  assert.equal(data.stats.byCalendarMonth[2].avg, null, 'empty months stay empty');
  assert.equal(data.stats.firstObservedAt, '2026-07-10T12:00:00.000Z');
  assert.equal(data.hasMore, true);
  // Resumen por proveedor: registros vivos con proveedor (no propuestas ni genéricos).
  assert.deepEqual(data.bySupplier, [{ supplierName: 'Dist QA', count: 1, minUSD: 100, maxUSD: 100, latestUSD: 100, latestObservedAt: '2026-07-10T12:00:00.000Z' }]);
  // Equipo fuera del espacio: rechazado sin consultar el servidor.
  const before = requests.length;
  const missing = await call({ equipmentId: 'otro' });
  assert.equal(missing.status, 'error');
  assert.equal(requests.length, before);
  // API sin la función o sin conexión: error claro, nunca datos inventados.
  mode = 'missing';
  const unsupported = await call({ equipmentId: 'eq-a' });
  assert.ok(unsupported.status === 'error' && /no está disponible/.test(unsupported.message));
  mode = 'down';
  assert.equal((await call({ equipmentId: 'eq-a' })).status, 'error');
});

// Formulario único de oferta, resumen del precio automático, motivos de solo lectura y nombre sugerido
// (src/features/equipmentPrices/offerForm.ts): la lógica que comparten el modal de precios, la vista Proveedores y el
// editor del equipo.
await section('OfferForm', async () => {
  const offer = (patch: Partial<EquipmentSupplierPrice> = {}): EquipmentSupplierPrice => ({
    id: 'sp-a', supplierName: 'Dist A', priceUSD: 100, currency: 'USD', stockStatus: 'in_stock', updatedAt: '2026-11-01T00:00:00.000Z', source: 'manual', ...patch,
  });
  const peso = offer({ id: 'sp-p', supplierName: 'Pesos SRL', priceUSD: 96.67, currency: 'DOP', priceDOP: 5800, sku: 'EP-1', notes: 'Pallet' });
  // --- Borrador desde una oferta: los RD$ se editan en RD$ con la tasa implícita de la oferta. -----------------------
  assert.deepEqual(draftFromOffer(undefined, 60.5), { supplierName: '', currency: 'USD', amount: '', rate: '60.5', stockStatus: 'in_stock', sku: '', notes: '' });
  assert.deepEqual(draftFromOffer(peso, 62), { supplierName: 'Pesos SRL', currency: 'DOP', amount: '5800', rate: '60', stockStatus: 'in_stock', sku: 'EP-1', notes: 'Pallet' });
  assert.equal(draftFromOffer(offer({ stockStatus: undefined }), 60).stockStatus, 'consult', 'una oferta sin disponibilidad se lee como Consultar');
  // --- Validación: proveedor, precio > 0, tasa > 0 en RD$, proveedor repetido. ---------------------------------------
  const others = [offer(), peso];
  const check = (patch: Partial<ReturnType<typeof draftFromOffer>>, editingId?: string) =>
    validateOfferDraft({ ...draftFromOffer(undefined, 60), supplierName: 'Nuevo', amount: '10', ...patch }, others, editingId);
  assert.deepEqual(check({ supplierName: '  ' }), { ok: false, field: 'supplierName', error: 'Escribe el nombre del proveedor.' });
  assert.deepEqual(check({ amount: '0' }), { ok: false, field: 'amount', error: 'Escribe un precio mayor que cero.' });
  assert.deepEqual(check({ amount: 'abc' }), { ok: false, field: 'amount', error: 'Escribe un precio mayor que cero.' });
  assert.deepEqual(check({ currency: 'DOP', rate: '0' }), { ok: false, field: 'rate', error: 'Escribe la tasa RD$ por US$ (mayor que cero).' });
  assert.deepEqual(check({ supplierName: ' dist  A ' }), { ok: false, field: 'supplierName', error: 'Dist A ya tiene una oferta para este equipo.', existingId: 'sp-a' });
  assert.equal(check({ supplierName: 'Dist A' }, 'sp-a').ok, true, 'editar la propia oferta no es duplicado');
  assert.equal(check({}).ok, true);
  // --- Construir la oferta: USD directo; RD$ convertido con la tasa; nunca pierde los RD$ al editar. ------------------
  const now = '2026-12-03T12:00:00.000Z';
  assert.deepEqual(buildOffer({ ...draftFromOffer(undefined, 60), supplierName: ' Nuevo ', amount: '12.5', sku: ' X1 ' }, undefined, now), {
    supplierName: 'Nuevo', priceUSD: 12.5, currency: 'USD', stockStatus: 'in_stock', sku: 'X1', updatedAt: now, source: 'manual',
  });
  assert.deepEqual(buildOffer({ ...draftFromOffer(undefined, 60), supplierName: 'P', currency: 'DOP', amount: '6000', rate: '60' }, undefined, now), {
    supplierName: 'P', priceUSD: 100, currency: 'DOP', priceDOP: 6000, stockStatus: 'in_stock', updatedAt: now, source: 'manual',
  });
  // Editar solo las notas de una oferta en RD$: mismo precio y mismos RD$ (sin registro de precio falso).
  const notesOnly = buildOffer({ ...draftFromOffer(peso, 60), notes: 'Otra nota' }, peso, now);
  assert.equal(notesOnly.priceUSD, 96.67, 'mismo importe y tasa: el USD guardado no se recalcula');
  assert.equal(notesOnly.priceDOP, 5800);
  assert.equal(notesOnly.currency, 'DOP');
  assert.equal(notesOnly.id, 'sp-p');
  assert.deepEqual(offerObservations({ id: 'eq', supplierPrices: [peso] }, { id: 'eq', supplierPrices: [notesOnly] }), [], 'no price record for a notes-only edit');
  // Cambiar el importe en RD$ sí cambia el precio (y genera registro).
  const repriced = buildOffer({ ...draftFromOffer(peso, 60), amount: '6000' }, peso, now);
  assert.equal(repriced.priceDOP, 6000);
  assert.equal(repriced.priceUSD, 100);
  assert.equal(offerObservations({ id: 'eq', supplierPrices: [peso] }, { id: 'eq', supplierPrices: [repriced] }).length, 1);
  // Pasar de RD$ a USD quita los RD$.
  const toUsd = buildOffer({ ...draftFromOffer(peso, 60), currency: 'USD', amount: '97' }, peso, now);
  assert.equal(toUsd.priceDOP, undefined);
  assert.equal(toUsd.currency, 'USD');
  // Una oferta de la IA editada a mano pasa a «manual» solo si cambió el precio.
  const scanned = offer({ source: 'ai_scan' });
  assert.equal(buildOffer({ ...draftFromOffer(scanned, 60), notes: 'n' }, scanned, now).source, 'ai_scan');
  assert.equal(buildOffer({ ...draftFromOffer(scanned, 60), amount: '101' }, scanned, now).source, 'manual');
  assert.equal(offerUsdEquivalent({ ...draftFromOffer(undefined, 60), currency: 'DOP', amount: '5800', rate: '60' }), 96.67);
  assert.equal(offerUsdEquivalent({ ...draftFromOffer(undefined, 60), currency: 'DOP', amount: '', rate: '60' }), null);
  // --- Cambiar de moneda convierte el importe escrito con la tasa (no reinterpreta el número). --------------------------
  const usdDraft = { ...draftFromOffer(undefined, 60), amount: '2300' };
  assert.equal(switchOfferCurrency(usdDraft, 'DOP').amount, '138000');
  assert.equal(switchOfferCurrency(switchOfferCurrency(usdDraft, 'DOP'), 'USD').amount, '2300');
  assert.equal(switchOfferCurrency({ ...usdDraft, amount: '' }, 'DOP').amount, '', 'sin importe no hay nada que convertir');
  assert.equal(switchOfferCurrency({ ...usdDraft, currency: 'DOP', amount: '5800', rate: '0' }, 'USD').amount, '5800', 'sin tasa válida no convierte');
  assert.equal(switchOfferCurrency(usdDraft, 'USD'), usdDraft, 'misma moneda: el mismo borrador');
  assert.equal(switchOfferCurrency({ ...usdDraft, currency: 'DOP', amount: '100', rate: '61' }, 'USD').amount, '1.64');
  // --- Resumen del precio automático (el mismo resolvedor que las propuestas). -----------------------------------------
  const item = (offers: EquipmentSupplierPrice[], preferredSupplierId?: string) => ({ id: 'eq', supplierPrices: offers, preferredSupplierId });
  const generic = { priceUSD: 95, observedAt: '2026-08-30T12:00:00.000Z', observationId: 'po-00000000-0000-4000-8000-000000000001' };
  assert.deepEqual(priceSummary(item([offer(), offer({ id: 'sp-b', supplierName: 'Dist B', priceUSD: 90 })]), generic), {
    kind: 'cheapest', priceUSD: 90, supplierName: 'Dist B', offerId: 'sp-b', label: 'Oferta disponible más económica', unusable: 0,
  });
  assert.deepEqual(priceSummary(item([offer(), offer({ id: 'sp-b', supplierName: 'Dist B', priceUSD: 90 })], 'sp-a'), null), {
    kind: 'preferred', priceUSD: 100, supplierName: 'Dist A', offerId: 'sp-a', label: 'Oferta preferida', unusable: 0,
  });
  assert.deepEqual(priceSummary(item([offer({ stockStatus: 'out_of_stock' }), offer({ id: 'sp-b', supplierName: 'Dist B', priceUSD: 90 })], 'sp-a'), null), {
    kind: 'cheapest', priceUSD: 90, supplierName: 'Dist B', offerId: 'sp-b', label: 'Oferta disponible más económica', unusable: 1,
    note: 'La oferta preferida (Dist A) está agotada o sin precio: se usa la más económica disponible.',
  });
  assert.deepEqual(priceSummary(item([offer({ stockStatus: 'out_of_stock' })]), generic), {
    kind: 'generic', priceUSD: 95, label: 'Precio genérico (sin proveedor)', unusable: 1,
  });
  assert.deepEqual(priceSummary(item([]), null), { kind: 'none', label: 'Sin precio', unusable: 0 });
  // --- Motivo de solo lectura: siempre el concreto. -------------------------------------------------------------------
  const serverUrl = 'https://srv.invalid';
  const state = (role: string, extra: Record<string, unknown> = {}) => ({
    syncSettings: { serverUrl, currentUser: { id: 'u', name: 'U', email: 'u@x.invalid', role, organizationId: 'org-a' } }, equipmentConflicts: {}, ...extra,
  }) as never;
  const own = { id: 'eq-own', organizationId: 'org-a', syncServerUrl: serverUrl } as SolarEquipmentItem;
  assert.equal(readOnlyReason(state('EDITOR'), own), null);
  assert.equal(readOnlyReason({ syncSettings: { serverUrl: '', currentUser: null }, equipmentConflicts: {} } as never, { id: 'eq' } as SolarEquipmentItem), null, 'modo local: editable');
  assert.equal(readOnlyReason(state('LECTOR'), own), 'Tu rol es Lector: puedes consultar precios, no cambiarlos.');
  assert.equal(readOnlyReason(state('EDITOR'), { ...own, organizationId: 'org-b' }), 'Este equipo es de otra organización: solo lectura.');
  assert.equal(readOnlyReason(state('EDITOR'), { ...own, syncServerUrl: 'https://otro.invalid' }), 'Este equipo es de otro servidor: solo lectura.');
  assert.equal(
    readOnlyReason(state('EDITOR'), { id: 'eq-mod-cs-590', organizationId: 'org-electsun-default' } as SolarEquipmentItem),
    'Equipo de referencia compartido: puedes fijar su precio genérico, no sus ofertas.',
  );
  assert.equal(readOnlyReason(state('EDITOR', { equipmentConflicts: { 'eq-own': {} } }), own), 'Hay un conflicto de sincronización pendiente en este equipo: resuélvelo en el catálogo para editar sus ofertas.');
  // --- Nombre sugerido (formato del catálogo). ------------------------------------------------------------------------
  assert.equal(suggestedEquipmentName({ type: 'panel', brand: 'Canadian Solar', modelSeries: 'CS6.1-72TB-590', powerW: 590 }), 'Módulos Canadian Solar CS6.1-72TB-590 (590W)');
  assert.equal(suggestedEquipmentName({ type: 'inverter', brand: 'Deye', modelSeries: 'SUN-8K', powerKW: 8 }), 'Inversor Deye SUN-8K (8 kW)');
  assert.equal(suggestedEquipmentName({ type: 'battery', brand: 'Pylontech', modelSeries: 'US5000', capacityKWh: 4.8 }), 'Batería Pylontech US5000 (4.8 kWh)');
  assert.equal(suggestedEquipmentName({ type: 'panel', brand: '  ', modelSeries: '', powerW: undefined }), '');
  assert.equal(suggestedEquipmentName({ type: 'panel', brand: 'JA', modelSeries: '', powerW: 605 }), 'Módulos JA (605W)');
});

done();
