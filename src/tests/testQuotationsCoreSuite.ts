// Cotizaciones, dominio puro: dinero y totales, validación, estados y numeración, resumen del hub, conversión desde una
// propuesta, edición, estado de campos, línea de catálogo, paginación A4, biblioteca, imágenes persistidas, pureza de
// shared/quotations y la hoja impresa.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ITBIS_RATE } from '../../shared/financialRules';
import {
  DEFAULT_QUOTATION_DESIGN, QUOTATION_LIBRARY_LIMITS, QUOTATION_LIMITS, QUOTATION_NUMBER_PREFIX, QUOTATION_STATUS_LABELS, addDaysIso, applyTemplateToNewContent,
  canTransitionQuotation, computeQuotationTotals, convertCents, defaultQuotationSignature, defaultQuotationTemplate, effectiveQuotationStatus, emptyQuotationContent,
  formatAmount, formatExchangeRate, formatMoney, formatQuotationNumber, fromCents, isQuotationContentLocked, parseQuotationNumber, quotationFromProposal,
  quotationNumberYear, templateFromQuotation, toCents, validateQuotationContent, validateQuotationSignature, validateQuotationTemplate, withoutLocalOnlyMissingIn,
  type ProposalQuotationSource, type QuotationContent, type QuotationDesign, type QuotationDiscount, type QuotationLine, type QuotationStatus, type QuotationTemplate,
} from '../../shared/quotations/index';
import { mulDivRound } from '../../shared/quotations/money';
import { QUOTATION_SHEET_TEXTS, formatQuantity, formatSheetDate } from '../../shared/quotations/sheetTexts';
import { assetRef } from '../../shared/documentAssets';
import { checkDocumentDataUrl, decodeBase64Head, normalizeDocumentDataUrl, parseDataUrl, sniffDocumentFileType } from '../../shared/fileSignatures';
import type { QuotationChange, QuotationDeletionCommand, QuotationRecord } from '../types/quotation';
import {
  QUOTATION_VIEWS, countQuotationsByView, filterQuotations, formatQuotationDate, pendingPublishCount, quotationStatusActions, quotationSyncIssue,
  quotationTeamMembers, quotationTotalDopCents, quotationValidityLabel, quotationViewOption, revealQuotation, summarizeQuotations, viewShowing,
} from '../utils/quotationSummary';
import {
  addDetailLine, addDiscount, addItemLine, appendLine, changeCurrency, contentPatch, duplicateLine, moveLine, parseDecimalInput,
  printedClientFromDirectory, removeDiscount, removeLine, setDocumentFields, setExchangeRate, setPrintedClient, updateDiscount, updateLine,
} from '../domain/quotationEdit';
import { fieldDraftReducer, initialFieldDraft, pendingCommit, type FieldDraftEvent, type FieldDraftState } from '../components/quotations/editor/fieldState';
import { CATALOG_PRICE_NOTICES, catalogItemDescription, catalogQuotationLine, catalogSalePrice, quotationCatalogContext } from '../features/quotations/catalogLine';
import { automatedSaleMarginMultiplier } from '../utils/saleMargin';
import { DEFAULT_TARGET_MARGIN_PCT } from '../store/defaultSimulationSettings';
import type { SolarEquipmentItem } from '../types/equipment';
import { SHEET_LAYOUT, estimateClosingHeight, estimateFirstHeader, estimateLineHeight, estimateTextParagraph, estimateTotalsHeight, fitToWidth, paginateQuotation, sheetFit, splitParagraph, textWidthEm, type SheetPage } from '../features/quotations/paginate';
import { createDeferredJSONStorage } from '../store/persistence/deferredStorage';
import { createPersistedDocumentAssets } from '../store/persistence/persistedDocumentAssets';
import { QuotationSheet } from '../components/quotations/sheet/QuotationSheet';
import { assert, eq, pick, section, suite, table } from './support/testKitB';

const done = suite('Quotations core');
let lineN = 0;
const line = (over: Partial<QuotationLine> = {}): QuotationLine => ({ id: over.id ?? `l${++lineN}`, kind: 'item', description: 'x', quantity: 1, unit: 'UD', unitPriceCents: 0, discountPct: 0, taxable: true, ...over });
const fixed = (id: string, cents: number): QuotationDiscount => ({ id, label: id, type: 'fixed', value: cents });
const pct = (id: string, value: number): QuotationDiscount => ({ id, label: id, type: 'percentage', value });
const totals = (items: QuotationLine[], discounts: QuotationDiscount[] = []) => computeQuotationTotals({ items, discounts });
const T = (t: ReturnType<typeof totals>) => pick(t, 'subtotalCents', 'discountCents', 'taxableBaseCents', 'exemptBaseCents', 'taxCents', 'totalCents');
const allocated = (t: ReturnType<typeof totals>) => t.lines.map((l) => l.allocatedDiscountCents);
const sum = (values: number[]) => values.reduce((s, v) => s + v, 0);
/** Invariantes de cualquier resultado de totales. */
const sane = (t: ReturnType<typeof totals>, label = '') => {
  const all = [...Object.values(T(t)), ...t.discounts.map((d) => d.appliedCents), ...t.lines.flatMap((l) => [l.grossCents, l.lineDiscountCents, l.netCents, l.allocatedDiscountCents, l.taxableBaseCents])];
  for (const n of all) assert(Number.isSafeInteger(n) && n >= 0, `${label}: valor no válido ${n}`);
  assert.equal(sum(t.discounts.map((d) => d.appliedCents)), t.discountCents, `${label}: Σ aplicado`);
  assert.equal(sum(allocated(t)), t.discountCents, `${label}: Σ asignado`);
  assert.equal(t.totalCents, t.subtotalCents - t.discountCents + t.taxCents, `${label}: total`);
};
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

await section('dinero y totales', () => {
  table(toCents, [[39.2, 3920], [1.005, 101], [0.1 + 0.2, 30], [0, 0], [35966.4, 3596640], [Number.NaN, 0]]);
  eq([fromCents(3596640), formatAmount(3596640), formatAmount(5)], [35966.4, '35,966.40', '0.05']);
  eq([formatMoney(3596640, 'DOP'), formatMoney(1845000, 'USD'), formatMoney(-1000, 'DOP'), formatMoney(0, 'USD'), formatMoney(123456789012, 'DOP')],
    ['RD$ 35,966.40', 'US$ 18,450.00', '-RD$ 10.00', 'US$ 0.00', 'RD$ 1,234,567,890.12']);
  eq([convertCents(6000, 'DOP', 'DOP', 60), convertCents(6000, 'DOP', 'USD', 60), convertCents(100, 'USD', 'DOP', 60), convertCents(100, 'DOP', 'USD', 60), convertCents(1845000, 'USD', 'DOP', 59.75)],
    [6000, 100, 6000, 2, 110_238_750], '1.00 DOP = 0.0167 USD → 2 centavos');
  for (const cents of [0, 1, 99, 12345, 1845000]) assert.equal(convertCents(convertCents(cents, 'USD', 'DOP', 62.5), 'DOP', 'USD', 62.5), cents, 'ida y vuelta USD→DOP→USD');

  // Caso real de referencia (plantilla de Electsun): seis líneas gravadas en DOP.
  const reference = [[250, 39.2], [1, 980], [1, 6000], [150, 12], [50, 68], [1, 8500]].map(([quantity, price], i) => line({ id: 'abcdef'[i], quantity, unitPriceCents: toCents(price) }));
  const ref = totals(reference);
  eq(T(ref), { subtotalCents: 3048000, discountCents: 0, taxableBaseCents: 3048000, exemptBaseCents: 0, taxCents: 548640, totalCents: 3596640 });
  eq(ref.lines.map((l) => l.netCents), [980000, 98000, 600000, 180000, 340000, 850000]);
  assert.equal(formatMoney(ref.totalCents, 'DOP'), 'RD$ 35,966.40');

  // Descuento de línea, con redondeo half-up (33 × 50 % = 16.5 → 17).
  const lineDiscount = totals([line({ quantity: 2, unitPriceCents: 10000, discountPct: 10 })]);
  eq(lineDiscount.lines[0], { id: lineDiscount.lines[0].id, grossCents: 20000, lineDiscountCents: 2000, netCents: 18000, allocatedDiscountCents: 0, taxableBaseCents: 18000 });
  eq([lineDiscount.subtotalCents, lineDiscount.taxCents, lineDiscount.totalCents], [18000, 3240, 21240]);
  eq(pick(totals([line({ quantity: 1, unitPriceCents: 33, discountPct: 50 })]).lines[0], 'lineDiscountCents', 'netCents'), { lineDiscountCents: 17, netCents: 16 });

  // Globales: porcentual y fijo sobre el subtotal, sin cascada (10 % + 10 % = 20 %), con tope en el subtotal.
  const both = totals([line({ id: 'a', quantity: 1, unitPriceCents: 100000 })], [pct('p', 10), fixed('f', 5000)]);
  eq(both.discounts, [{ id: 'p', appliedCents: 10000 }, { id: 'f', appliedCents: 5000 }]);
  eq(T(both), { subtotalCents: 100000, discountCents: 15000, taxableBaseCents: 85000, exemptBaseCents: 0, taxCents: 15300, totalCents: 100000 - 15000 + 15300 });
  assert.equal(both.lines[0].allocatedDiscountCents, 15000);
  eq(pick(totals([line({ quantity: 1, unitPriceCents: 100000, taxable: false })], [pct('a', 10), pct('b', 10)]), 'discountCents', 'totalCents'), { discountCents: 20000, totalCents: 80000 });
  const capped = totals([line({ quantity: 1, unitPriceCents: 10000 })], [fixed('a', 8000), fixed('b', 8000), pct('c', 50)]);
  eq(capped.discounts, [{ id: 'a', appliedCents: 8000 }, { id: 'b', appliedCents: 2000 }, { id: 'c', appliedCents: 0 }]);
  eq(pick(capped, 'discountCents', 'taxableBaseCents', 'taxCents', 'totalCents'), { discountCents: 10000, taxableBaseCents: 0, taxCents: 0, totalCents: 0 });

  // Prorrateo por mayor resto: centavos indivisibles (empates por orden de línea) y suma exacta.
  const cents = totals(['a', 'b', 'c'].map((id) => line({ id, unitPriceCents: 1 })), [fixed('d', 2)]);
  eq([cents.subtotalCents, cents.discountCents, allocated(cents), cents.taxableBaseCents], [3, 2, [1, 1, 0], 1], 'empates por orden de línea');
  const thirds = [line({ id: 'a', unitPriceCents: 3333 }), line({ id: 'b', unitPriceCents: 3333 }), line({ id: 'c', unitPriceCents: 3334 })];
  for (const d of [1, 2, 7, 99, 100, 1234, 9999, 10000]) {
    const t = totals(thirds, [fixed('d', d)]);
    assert.equal(sum(allocated(t)), d, `suma exacta con descuento ${d}`);
    for (const l of t.lines) assert(l.allocatedDiscountCents >= 0 && l.allocatedDiscountCents <= l.netCents);
    assert.equal(t.taxableBaseCents + t.exemptBaseCents, t.subtotalCents - t.discountCents);
  }
  eq(allocated(totals(thirds, [fixed('d', 100)])), [33, 33, 34]);

  // Gravado y exento: ITBIS sobre la base gravada ya descontada; el ITBIS es del documento, no por línea.
  const mixed = totals([line({ id: 'g', unitPriceCents: 60000 }), line({ id: 'e', unitPriceCents: 40000, taxable: false })], [fixed('d', 10000)]);
  eq([allocated(mixed), T(mixed)], [[6000, 4000], { subtotalCents: 100000, discountCents: 10000, taxableBaseCents: 54000, exemptBaseCents: 36000, taxCents: 9720, totalCents: 99720 }]);
  eq(pick(totals([5, 5, 5].map((p) => line({ unitPriceCents: p }))), 'taxableBaseCents', 'taxCents'), { taxableBaseCents: 15, taxCents: 3 }, '15 × 18 % = 2.7 → 3');
  assert.equal(totals([1, 1, 1, 1].map((p) => line({ unitPriceCents: p }))).taxCents, 1, '4 × 18 % = 0.72 → 1; por línea sería 0');

  // Líneas 'detail' no aportan.
  const detail = totals([line({ id: 'i', unitPriceCents: 1000 }), line({ id: 'd', kind: 'detail', quantity: 5, unitPriceCents: 999999, discountPct: 50 })]);
  eq([detail.subtotalCents, detail.totalCents, detail.lines[1]], [1000, 1180, { id: 'd', grossCents: 0, lineDiscountCents: 0, netCents: 0, allocatedDiscountCents: 0, taxableBaseCents: 0 }]);
  eq(pick(totals([line({ kind: 'detail', unitPriceCents: 500 })], [fixed('x', 100)]), 'totalCents', 'discountCents'), { totalCents: 0, discountCents: 0 });

  // Cantidades con hasta 3 decimales.
  table(([quantity, unitPriceCents]: number[]) => totals([line({ quantity, unitPriceCents })]).lines[0].grossCents, [[[2.5, 1000], 2500], [[0.333, 1000], 333], [[1.005, 1000], 1005], [[0.001, 500], 1]]);
  assert.equal(totals([line({ quantity: 1.5, unitPriceCents: 3, discountPct: 12.5 })]).lines[0].lineDiscountCents, 1, '4.5 → 5 bruto; 12.5 % = 0.625 → 1');

  // Entradas degeneradas: sin NaN ni excepciones; porcentajes acotados a [0, 100].
  const degenerate = totals([
    line({ id: 'neg', quantity: -3, unitPriceCents: 1000 }), line({ id: 'nan', quantity: Number.NaN, unitPriceCents: 1000 }), line({ id: 'inf', quantity: 1, unitPriceCents: Number.POSITIVE_INFINITY }),
    line({ id: 'price', quantity: 1, unitPriceCents: -500 }), line({ id: 'hi', quantity: 1, unitPriceCents: 1000, discountPct: 250 }), line({ id: 'lo', quantity: 1, unitPriceCents: 1000, discountPct: -20 }),
    line({ id: 'frac', quantity: 1, unitPriceCents: 10.6 }),
  ], [pct('p', 400), pct('q', -5), fixed('f', Number.NaN), fixed('g', -100)]);
  assert(!/null|NaN/.test(JSON.stringify(degenerate)), 'sin NaN ni null');
  eq([degenerate.lines.map((l) => l.netCents), degenerate.lines[4].lineDiscountCents, degenerate.lines[5].lineDiscountCents], [[0, 0, 0, 0, 0, 1000, 11], 1000, 0]);
  eq(pick(degenerate, 'subtotalCents', 'discountCents', 'totalCents'), { subtotalCents: 1011, discountCents: 1011, totalCents: 0 }, 'porcentaje global > 100 acotado y tope en el subtotal');
  for (const n of Object.values(T(degenerate))) assert(Number.isInteger(n) && n >= 0);

  eq(totals([]), { lines: [], subtotalCents: 0, discounts: [], discountCents: 0, taxableBaseCents: 0, exemptBaseCents: 0, taxCents: 0, totalCents: 0 });
  eq(pick(totals([], [fixed('d', 500)]), 'discountCents', 'discounts'), { discountCents: 0, discounts: [{ id: 'd', appliedCents: 0 }] });

  // Pureza: no muta la entrada y es determinista.
  const input = { items: structuredClone(reference), discounts: [pct('p', 3), fixed('f', 777)] };
  const before = structuredClone(input);
  const first = computeQuotationTotals(input);
  eq(input, before);
  eq(computeQuotationTotals(input), first);

  // mulDivRound exacto con BigInt y half-up (la mitad se aleja de cero).
  table(([a, b, c]: number[]) => mulDivRound(a, b, c), [
    [[1, 4_600_000_000_831_495, 1000], 4_600_000_000_831], [[1, 4_600_000_000_831_500, 1000], 4_600_000_000_832], [[1_000_000_000, 100_000_000_000, 1000], 1e17],
    [[9_007_199_254_740_991, 3, 7], Number((9_007_199_254_740_991n * 3n * 2n + 7n) / 14n)], [[5, 1, 2], 3], [[-5, 1, 2], -3], [[Number.NaN, 1, 2], 0], [[1, 1, 0], 0],
  ]);

  // Importes fuera de tope: se acotan en vez de perder precisión.
  assert.equal(totals([line({ unitPriceCents: 1e306, taxable: false })]).subtotalCents, QUOTATION_LIMITS.maxUnitPriceCents);
  assert.equal(totals([line({ unitPriceCents: 1_234_567_890_123_456, taxable: false })]).subtotalCents, QUOTATION_LIMITS.maxUnitPriceCents);
  assert.equal(totals([line({ quantity: 5e6, unitPriceCents: 1, taxable: false })]).subtotalCents, QUOTATION_LIMITS.maxQuantity, 'cantidad acotada');
  const huge = totals([line({ id: 'a', quantity: 1_000_000, unitPriceCents: 1e10 }), line({ id: 'b', quantity: 1_000_000, unitPriceCents: 1e10 })], [fixed('d', 3)]);
  sane(huge, 'tope');
  assert.equal(huge.discountCents, 3);
  assert(huge.subtotalCents <= QUOTATION_LIMITS.maxDocumentCents, 'el bruto del documento se acota al tope');
  assert.equal(totals([line({ unitPriceCents: 1000 })], [fixed('f', 1e300)]).discountCents, 1000);

  // Entradas hostiles: nunca lanza ni devuelve NaN/Infinity.
  const hostile: unknown[] = [
    ...Array.from({ length: 1100 }, (_, i) => line({ id: `h${i}`, quantity: 0.001, unitPriceCents: 1.7e308 })),
    line({ quantity: Number.NaN, unitPriceCents: Number.NaN, discountPct: Number.NaN }),
    line({ quantity: Number.POSITIVE_INFINITY, unitPriceCents: Number.POSITIVE_INFINITY, discountPct: Number.POSITIVE_INFINITY }),
    line({ quantity: 1e308, unitPriceCents: 1e308, discountPct: -1e308 }), line({ quantity: -1e308, unitPriceCents: -1e308 }),
    line({ quantity: '5' as any, unitPriceCents: '100' as any, discountPct: '10' as any, taxable: 'yes' as any, id: { x: 1 } as any }),
    null, undefined, 42, 'x', [], { kind: 'item' }, { kind: 'detail', id: 7 },
    ...Array.from({ length: 5000 }, (_, i) => line({ id: `m${i}`, quantity: 1e6, unitPriceCents: 1e11, discountPct: i % 101 })),
  ];
  const hostileDiscounts: unknown[] = [pct('p', Number.NaN), pct('q', 1e308), fixed('f', Number.POSITIVE_INFINITY), fixed('g', 1e308), fixed('h', -1e308),
    { id: 'z', type: 'percentage', value: '50' }, null, 'x', { type: 'fixed' }, fixed('k', 1.7e308)];
  for (const raw of [{ items: hostile, discounts: hostileDiscounts }, { items: hostile, discounts: 'x' }, { items: 'x', discounts: hostileDiscounts }, { items: null, discounts: null }, {}]) {
    const t = computeQuotationTotals(raw as any);
    sane(t, 'hostil');
    assert(t.subtotalCents <= QUOTATION_LIMITS.maxDocumentCents);
    assert(t.lines.every((l) => typeof l.id === 'string'));
  }
  assert.doesNotThrow(() => computeQuotationTotals(null as any));

  // Propiedades: documentos válidos aleatorios (generador determinista, semilla fija).
  let seed = 0x5eed1234;
  const rand = (): number => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (max: number) => Math.floor(rand() * (max + 1));
  const logInt = (max: number) => (rand() < 0.05 ? max : Math.floor(Math.pow(max + 1, rand()) - 1));
  const ITBIS_BASIS = BigInt(Math.round(ITBIS_RATE * 10000));
  const halfUpDiv = (num: bigint, den: bigint) => (num * 2n + den) / (den * 2n);
  let checked = 0;
  for (let doc = 0; doc < 2000; doc++) {
    const lineCount = rand() < 0.1 ? int(200) : int(12);
    let left = BigInt(rand() < 0.3 ? QUOTATION_LIMITS.maxDocumentCents : logInt(QUOTATION_LIMITS.maxDocumentCents)) * 1000n;
    const items: QuotationLine[] = [];
    for (let i = 0; i < lineCount; i++) {
      const kind = rand() < 0.15 ? 'detail' : 'item';
      const quantityMilli = rand() < 0.5 ? (1 + int(20)) * 1000 : 1 + logInt(QUOTATION_LIMITS.maxQuantity * 1000 - 1);
      let price = logInt(QUOTATION_LIMITS.maxUnitPriceCents);
      if (kind === 'item') { // cada bruto redondeado excede a lo sumo en media unidad a cantidad × precio
        const room = left > 500n ? (left - 500n) / BigInt(quantityMilli) : 0n;
        if (BigInt(price) > room) price = Number(room);
        left -= BigInt(quantityMilli) * BigInt(price) + 500n;
      }
      const discountPct = rand() < 0.6 ? 0 : int(10000) / 100;
      items.push(line({ id: `p${doc}-${i}`, kind, quantity: quantityMilli / 1000, unitPriceCents: price, discountPct, taxable: rand() < 0.7 }));
    }
    const discounts = Array.from({ length: int(4) }, (_, i) => rand() < 0.5 ? pct(`d${i}`, int(10000) / 100) : fixed(`d${i}`, logInt(QUOTATION_LIMITS.maxDocumentCents)));
    const validated = validateQuotationContent({ status: 'draft', issueDate: '2026-03-10', currency: 'DOP', exchangeRate: 60, items, discounts });
    if (!validated.ok) continue;
    const content = validated.value;
    const t = computeQuotationTotals(content);
    checked++;
    sane(t, `doc ${doc}`);
    assert.equal(t.taxableBaseCents + t.exemptBaseCents, t.subtotalCents - t.discountCents, `doc ${doc}: bases`);
    assert.equal(BigInt(t.taxCents), halfUpDiv(BigInt(t.taxableBaseCents) * ITBIS_BASIS, 10000n), `doc ${doc}: ITBIS exacto`);
    content.items.forEach((item, i) => {
      if (item.kind === 'item') assert.equal(BigInt(t.lines[i].grossCents), halfUpDiv(BigInt(Math.round(item.quantity * 1000)) * BigInt(item.unitPriceCents), 1000n), `doc ${doc}: bruto ${i}`);
    });
  }
  assert(checked >= 1500, `se comprobaron ${checked} documentos válidos`);
});

await section('validación del contenido', () => {
  const ok = (data: unknown, label = ''): QuotationContent => {
    const result = validateQuotationContent(data);
    assert(result.ok, result.ok ? '' : `${label} ${result.error}`.trim());
    return result.value;
  };
  const fail = (data: unknown, pattern: RegExp, label: string) => {
    const result = validateQuotationContent(data);
    assert.equal(result.ok, false, `debería rechazar: ${label}`);
    if (!result.ok) assert.match(result.error, pattern, label);
  };
  const itemLine = (over: Record<string, unknown> = {}) => ({ id: 'l1', kind: 'item', description: 'Panel solar', quantity: 2, unit: 'UD', unitPriceCents: 10000, discountPct: 0, taxable: true, ...over });
  const draft = (over: Record<string, unknown> = {}): Record<string, unknown> => ({ ...emptyQuotationContent('2026-03-10', { exchangeRate: 60 }), ...over });
  const issued = (over: Record<string, unknown> = {}) => draft({ status: 'issued', client: { name: 'Hotel Caribe SRL' }, items: [itemLine()], ...over });
  const items = (...over: Record<string, unknown>[]) => draft({ items: over.map(itemLine) });
  const discount = (over: Record<string, unknown>) => draft({ discounts: [{ id: 'd', label: 'x', type: 'fixed', value: 1, ...over }] });

  // Fábrica.
  const empty = emptyQuotationContent('2026-03-10', { exchangeRate: 58.5 });
  eq(pick(empty, 'status', 'currency', 'issueDate', 'validUntil', 'exchangeRate', 'design', 'items'), { status: 'draft', currency: 'DOP', issueDate: '2026-03-10', validUntil: null, exchangeRate: 58.5, design: DEFAULT_QUOTATION_DESIGN, items: [] });
  eq(DEFAULT_QUOTATION_DESIGN, { layout: 'clasica', accent: '#087b58', typography: 'sans', showSignature: true, showStamp: true });
  assert(emptyQuotationContent('2026-03-10').exchangeRate > 0, 'tasa por defecto utilizable');
  assert.equal(emptyQuotationContent('2026-03-10', { currency: 'USD', seller: 'Ana' }).currency, 'USD');
  emptyQuotationContent('2026-03-10', { exchangeRate: 60 }).items.push(itemLine() as never);
  assert.equal(emptyQuotationContent('2026-03-10', { exchangeRate: 60 }).items.length, 0, 'no comparte referencias entre llamadas');
  ok(empty);

  // Mínimo válido y normalización de ausentes.
  const minimal = ok({ status: 'draft', issueDate: '2026-03-10', currency: 'DOP', exchangeRate: 60 });
  eq(pick(minimal, 'validUntil', 'client', 'items', 'discounts', 'attachments', 'notes', 'paymentTerms', 'seller', 'projectLabel', 'design', 'issuer'), {
    validUntil: null, client: { name: '', attention: '', taxId: '', phone: '', email: '', address: '' }, items: [], discounts: [], attachments: [], notes: '', paymentTerms: '', seller: '',
    projectLabel: '', design: DEFAULT_QUOTATION_DESIGN, issuer: { name: '', taxId: '', address: '', phone: '', email: '', website: '', logo: '' },
  });
  for (const key of ['clientId', 'sourceProjectId', 'folderId']) assert.equal(key in minimal, false, key);

  // Contenido completo: sale normalizado.
  const full = ok({
    status: 'issued', issueDate: '2026-03-10', validUntil: '2026-04-10', currency: 'USD', exchangeRate: 59.75, clientId: ' cli-1 ', sourceProjectId: 'proj-1', folderId: 'fold-1',
    seller: '  Ana Pérez ', projectLabel: ' Hotel Caribe ',
    client: { name: ' Hotel Caribe SRL ', attention: ' Sr. Luis ', taxId: '1-31-12345-6', phone: ' 809-555-1234 ', email: ' compras@hotel.do ', address: ' Av. Mella 1 ' },
    items: [itemLine({ id: ' a ', description: ' Panel 550 W ', quantity: 12.3456, unitPriceCents: 10000.4, discountPct: 5, catalogItemId: ' eq-1 ' }),
      { id: 'b', kind: 'detail', description: ' Cable ', quantity: 100, unit: 'pies', unitPriceCents: 999, discountPct: 20, taxable: true }, { id: 'c', description: 'Sin tipo', quantity: 1, unitPriceCents: 500, taxable: false }],
    discounts: [{ id: 'd1', label: ' Pronto pago ', type: 'percentage', value: 5 }, { id: 'd2', label: '', type: 'fixed', value: 1500.7 }], notes: ' Notas ', paymentTerms: ' 50 % al ordenar ',
    design: { templateId: 't1', layout: 'banda', accent: '#AABBCC', typography: 'serif', signatureId: 's1', showSignature: false, showStamp: false },
    attachments: [{ id: 'att1', fileName: ' ficha.pdf ', fileSize: 1234, pageCount: 2, title: ' Ficha ', uploadedAt: '2026-03-10T12:00:00.000Z', mode: 'include', origin: 'catalog', assetId: 'asset:sha256:' + 'a'.repeat(64), catalogItemId: 'eq-1', thumbnailDataUrl: 'data:image/png;base64,AAAA' }],
    issuer: { name: ' Electsun ', taxId: '1-30-00000-1', address: 'Santo Domingo', phone: '809-000-0000', email: 'info@electsun.do', website: 'electsun.do', logo: 'asset:sha256:' + 'b'.repeat(64) },
  });
  eq([full.clientId, full.seller, full.projectLabel, full.notes, full.design.accent, full.design.showStamp, full.attachments[0].fileName, full.issuer.name], ['cli-1', 'Ana Pérez', 'Hotel Caribe', 'Notas', '#aabbcc', false, 'ficha.pdf', 'Electsun']);
  eq(full.client, { name: 'Hotel Caribe SRL', attention: 'Sr. Luis', taxId: '1-31-12345-6', phone: '809-555-1234', email: 'compras@hotel.do', address: 'Av. Mella 1' });
  eq(full.items[0], { id: 'a', kind: 'item', description: 'Panel 550 W', quantity: 12.346, unit: 'UD', unitPriceCents: 10000, discountPct: 5, taxable: true, catalogItemId: 'eq-1' });
  eq(full.items[1], { id: 'b', kind: 'detail', description: 'Cable', quantity: 100, unit: 'pies', unitPriceCents: 0, discountPct: 0, taxable: false });
  eq(pick(full.items[2], 'kind', 'unit', 'discountPct'), { kind: 'item', unit: '', discountPct: 0 }, 'kind ausente = item');
  eq(full.discounts, [{ id: 'd1', label: 'Pronto pago', type: 'percentage', value: 5 }, { id: 'd2', label: '', type: 'fixed', value: 1501 }]);
  eq(ok(draft({ design: { layout: 'minimal' } })).design, { ...DEFAULT_QUOTATION_DESIGN, layout: 'minimal' }, 'ausentes del diseño por defecto');

  // Rechazos: [entrada, patrón, etiqueta].
  const text = (n: number) => 'x'.repeat(n);
  const attachment = (over: Record<string, unknown> = {}) => ({ id: 'a1', fileName: 'ficha.pdf', fileSize: 10, pageCount: 1, title: 'Ficha', uploadedAt: '2026-03-10T12:00:00.000Z', mode: 'related', origin: 'manual', ...over });
  const L = QUOTATION_LIMITS;
  const rejected: Array<[unknown, RegExp, string]> = [
    [draft({ status: 'pendiente' }), /estado/i, 'estado desconocido'], [draft({ status: undefined }), /estado/i, 'estado ausente'], [draft({ currency: 'EUR' }), /moneda/i, 'moneda'],
    [draft({ design: { layout: 'barroco' } }), /dise/i, 'layout'], [draft({ design: { typography: 'cursiva' } }), /tipograf/i, 'tipografía'],
    ...['verde', '#abc', '#12345g'].map((accent): [unknown, RegExp, string] => [draft({ design: { accent } }), /acento|color/i, `accent ${accent}`]),
    [draft({ design: { showStamp: 'si' } }), /dise/i, 'showStamp no booleano'], [items({ kind: 'otro' }), /tipo de l[ií]nea|l[ií]nea/i, 'kind desconocido'],
    ...[null, undefined, 'x', 42, [], true].map((bad): [unknown, RegExp, string] => [bad, /cotizaci[oó]n/i, `entrada ${JSON.stringify(bad)}`]),
    ...['10/03/2026', '2026-02-30', '2026-13-01', undefined, '2026-3-1', '2025-02-29'].map((issueDate): [unknown, RegExp, string] => [draft({ issueDate }), /fecha de emisi[oó]n/i, `emisión ${issueDate}`]),
    [draft({ validUntil: '2026-02-30' }), /vigencia|v[aá]lida hasta/i, 'validUntil irreal'], [draft({ validUntil: '2026-03-09' }), /anterior/i, 'validUntil anterior a la emisión'],
    ...[0, -1, Number.NaN, Number.POSITIVE_INFINITY, '60', undefined].map((exchangeRate): [unknown, RegExp, string] => [draft({ exchangeRate }), /tasa/i, `tasa ${String(exchangeRate)}`]),
    ...[-1, Number.NaN, Number.POSITIVE_INFINITY, '2'].map((quantity): [unknown, RegExp, string] => [items({ quantity }), /cantidad/i, `cantidad ${String(quantity)}`]),
    ...[-1, Number.POSITIVE_INFINITY, Number.NaN].map((unitPriceCents): [unknown, RegExp, string] => [items({ unitPriceCents }), /precio/i, `precio ${unitPriceCents}`]),
    [items({ discountPct: 101 }), /descuento/i, 'descuento de línea > 100'], [items({ discountPct: -1 }), /descuento/i, 'descuento de línea < 0'],
    ...['', '   ', undefined].map((id): [unknown, RegExp, string] => [items({ id }), /id/i, `id de línea ${JSON.stringify(id)}`]),
    [items({ id: 'dup' }, { id: 'dup', kind: 'detail' }), /duplicad/i, 'ids de línea duplicados'], [items({ id: ' dup ' }, { id: 'dup' }), /duplicad/i, 'duplicados tras recortar'],
    [items({ taxable: 'si' }), /ITBIS|gravad/i, 'taxable no booleano'], [draft({ items: 'x' }), /l[ií]neas/i, 'items no es arreglo'], [draft({ items: [null] }), /l[ií]nea/i, 'línea nula'],
    [discount({ type: 'otro' }), /descuento/i, 'tipo de descuento'], [discount({ type: 'percentage', value: 101 }), /descuento/i, 'porcentaje > 100'],
    [discount({ type: 'percentage', value: -1 }), /descuento/i, 'porcentaje negativo'], [discount({ value: -1 }), /descuento/i, 'monto negativo'],
    [discount({ value: Number.NaN }), /descuento/i, 'monto NaN'], [discount({ id: '' }), /descuento/i, 'id vacío'],
    [draft({ discounts: [{ id: 'd', label: 'x', type: 'fixed', value: 1 }, { id: 'd', label: 'y', type: 'fixed', value: 2 }] }), /duplicad/i, 'ids de descuento duplicados'],
    [items({ id: text(L.id + 1) }), /id/i, 'id largo'], [items({ description: text(L.lineDescription + 1) }), /descripci[oó]n/i, 'descripción larga'],
    [items({ unit: text(L.unit + 1) }), /unidad/i, 'unidad larga'], [draft({ notes: text(L.notes + 1) }), /notas/i, 'notas'], [draft({ paymentTerms: text(L.paymentTerms + 1) }), /condiciones/i, 'condiciones'],
    [draft({ projectLabel: text(L.label + 1) }), /proyecto|etiqueta/i, 'etiqueta'], [draft({ seller: text(L.label + 1) }), /vendedor/i, 'vendedor'],
    [draft({ client: { name: text(L.label + 1) } }), /cliente/i, 'cliente largo'], [draft({ issuer: { name: text(L.label + 1) } }), /emisor/i, 'emisor largo'], [draft({ clientId: text(L.id + 1) }), /id/i, 'clientId largo'],
    [draft({ items: Array.from({ length: L.maxItems + 1 }, (_, i) => itemLine({ id: `l${i}` })) }), /l[ií]neas/i, 'demasiadas líneas'],
    [draft({ discounts: Array.from({ length: L.maxDiscounts + 1 }, (_, i) => ({ id: `d${i}`, label: 'x', type: 'fixed', value: 1 })) }), /descuentos/i, 'demasiados descuentos'],
    [draft({ attachments: Array.from({ length: L.maxAttachments + 1 }, (_, i) => attachment({ id: `a${i}` })) }), /anexos|adjuntos/i, 'demasiados adjuntos'],
    ...[{ mode: 'merge' }, { origin: 'otro' }, { fileSize: -1 }, { pageCount: 1.5 }, { id: '' }].map((over): [unknown, RegExp, string] => [draft({ attachments: [attachment(over)] }), /anexo|adjunto/i, `adjunto ${JSON.stringify(over)}`]),
    [draft({ attachments: [attachment(), attachment()] }), /duplicad/i, 'ids de adjunto duplicados'],
    [items({ quantity: 1, unitPriceCents: 1e306 }), /precio/i, 'precio 1e306'], [items({ quantity: 1, unitPriceCents: 1_234_567_890_123_456 }), /precio/i, 'precio que pierde precisión'],
    [items({ quantity: 1, unitPriceCents: L.maxUnitPriceCents + 1 }), /precio/i, 'precio sobre el tope'], [items({ quantity: 0.001, unitPriceCents: 4_600_000_000_831_495 }), /precio/i, 'precio enorme'],
    [discount({ value: 1e300 }), /descuento/i, 'descuento fijo 1e300'], [discount({ value: L.maxDocumentCents + 1 }), /descuento/i, 'descuento sobre el tope'],
    [items({ id: 'a', quantity: 1_000_000, unitPriceCents: 1e10 }, { id: 'b', quantity: 1_000_000, unitPriceCents: 1e10 }), /documento|importe/i, 'bruto 2e16'],
    [draft({ items: Array.from({ length: 11 }, (_, i) => itemLine({ id: `t${i}`, quantity: 1, unitPriceCents: L.maxUnitPriceCents })) }), /documento|importe/i, 'once líneas en el tope'],
    // el bruto comparado es el redondeado de cada línea: 0.001 × 500 = 0.5 → 1, un centavo sobre el tope
    [items({ id: 'a', quantity: 10, unitPriceCents: L.maxUnitPriceCents }, { id: 'b', quantity: 0.001, unitPriceCents: 500 }), /documento|importe/i, 'un centavo sobre el tope'],
    ...['0999-05-01', '1999-12-31', '2200-01-01'].map((issueDate): [unknown, RegExp, string] => [draft({ issueDate }), /2000.*2199/, `año ${issueDate}`]),
    [draft({ issueDate: '2199-12-01', validUntil: '2200-01-01' }), /vigencia.*2000.*2199/i, 'vigencia en 2200'],
    [draft({ exchangeRate: 0.5 }), /tasa.*\b1\b.*10[,.]?000/i, 'tasa < 1'], [draft({ exchangeRate: L.maxExchangeRate + 1 }), /tasa.*\b1\b.*10[,.]?000/i, 'tasa sobre el máximo'],
  ];
  for (const [data, pattern, label] of rejected) fail(data, pattern, label);
  // Texto: ni nulo ni sustitutos UTF-16 sueltos (jsonb los rechaza), en cualquier campo; los pares bien formados pasan.
  for (const value of ['a\u0000b', 'a\ud800b', 'a\udc00b', '\ud800', 'fin\udbff']) {
    for (const data of [draft({ notes: value }), draft({ client: { name: value } }), items({ description: value }), items({ id: value }), draft({ issuer: { name: value } }), draft({ clientId: value }), discount({ label: value })]) {
      fail(data, /caracteres no válidos/i, JSON.stringify(value));
    }
  }
  assert.equal(ok(draft({ notes: 'Gracias ☀️ 😀' })).notes, 'Gracias ☀️ 😀');

  // Aceptados.
  for (const data of [draft({ validUntil: '2026-03-10' }), draft({ issueDate: '2024-02-29', validUntil: '2024-02-29' }), draft({ client: { name: '' } }), draft({ items: [] }),
    items({ description: text(L.lineDescription) }), draft({ items: Array.from({ length: L.maxItems }, (_, i) => itemLine({ id: `l${i}` })) }), draft({ attachments: [attachment()] }),
    discount({ value: L.maxDocumentCents }), draft({ items: Array.from({ length: 10 }, (_, i) => itemLine({ id: `t${i}`, quantity: 1, unitPriceCents: L.maxUnitPriceCents })) }),
    items({ id: 'a', quantity: 10, unitPriceCents: L.maxUnitPriceCents }, { id: 'b', kind: 'detail', quantity: 1_000_000 }), draft({ issueDate: '2000-01-01' }),
    draft({ issueDate: '2199-12-31', validUntil: '2199-12-31' }), draft({ exchangeRate: 1 }), draft({ exchangeRate: L.maxExchangeRate })]) ok(data);
  assert.equal(ok(draft({ validUntil: undefined })).validUntil, null);
  assert.equal(ok(items({ discountPct: 100 }, { id: 'z', discountPct: 0 })).items.length, 2);
  eq([L.maxItems, L.maxDiscounts, L.maxAttachments, L.maxUnitPriceCents, L.maxDocumentCents, L.logoDataUrl, L.thumbnailDataUrl], [200, 20, 40, 100_000_000_000, 1_000_000_000_000, 500_000, 100_000]);
  assert.equal(ok(items({ quantity: 1, unitPriceCents: L.maxUnitPriceCents })).items[0].unitPriceCents, L.maxUnitPriceCents);

  // Cliente y una línea 'item' obligatorios solo en emitida y aceptada.
  for (const status of ['rejected', 'void']) { ok(issued({ status })); ok(draft({ status }), `${status} con borrador vacío`); ok(issued({ status, client: { name: '   ' }, items: [] })); }
  for (const status of ['issued', 'accepted']) {
    ok(issued({ status }));
    fail(issued({ status, client: { name: '   ' } }), /cliente/i, `${status} sin cliente`);
    fail(issued({ status, items: [] }), /l[ií]nea/i, `${status} sin líneas`);
    fail(issued({ status, items: [{ id: 'd', kind: 'detail', description: 'Solo descripción', quantity: 1 }] }), /l[ií]nea/i, `${status} solo descriptivas`);
  }
  ok(issued({ items: [{ id: 'd', kind: 'detail', description: 'x', quantity: 1 }, itemLine({ id: 'i' })] }));

  // Claves desconocidas se descartan, también anidadas; el número y la versión no son contenido.
  const extra = ok(issued({ surprise: 1, number: 'COT-2026-0001', version: 3, items: [itemLine({ extra: 'x', hideInQuotation: true })], client: { name: 'Hotel', creditLimit: 5 },
    design: { layout: 'banda', glow: true }, issuer: { name: 'E', fax: '1' }, discounts: [{ id: 'd', label: 'x', type: 'fixed', value: 1, note: 'y' }] }));
  for (const [object, key] of [[extra, 'surprise'], [extra, 'number'], [extra, 'version'], [extra.items[0], 'extra'], [extra.items[0], 'hideInQuotation'], [extra.client, 'creditLimit'],
    [extra.design, 'glow'], [extra.issuer, 'fax'], [extra.discounts[0], 'note']] as const) assert.equal(key in object, false, key);
  eq(Object.keys(extra).sort(), ['attachments', 'client', 'currency', 'design', 'discounts', 'exchangeRate', 'issueDate', 'issuer', 'items', 'notes', 'paymentTerms', 'projectLabel', 'seller', 'status', 'validUntil']);

  // No muta la entrada; idempotente.
  const input = issued({ items: [itemLine({ id: ' a ', description: ' x ' })] });
  const before = structuredClone(input);
  ok(input);
  eq(input, before);
  for (const data of [draft(), issued({ validUntil: '2026-04-01', currency: 'USD', design: { accent: '#ABCDEF' }, discounts: [{ id: 'd', label: ' L ', type: 'fixed', value: 10.6 }],
    items: [itemLine({ quantity: 1.23456, unitPriceCents: 99.5 }), { id: 'd', kind: 'detail', description: ' desc ', quantity: 2, unit: ' ft ', unitPriceCents: 5, discountPct: 3, taxable: true }] })]) {
    const once = ok(data);
    eq(ok(once), once);
  }

  // Imágenes: '', asset:sha256 o data URL png/jpeg/webp en base64, con topes de tamaño.
  assert.equal('dataUrl' in QUOTATION_LIMITS, false);
  const logo = (value: unknown) => draft({ issuer: { name: 'E', logo: value } });
  for (const good of ['', 'asset:sha256:' + 'a'.repeat(64), 'data:image/png;base64,AAAA', 'data:image/jpeg;base64,/9j/4A==', 'data:image/webp;base64,UklGRg==']) assert.equal(ok(logo(good)).issuer.logo, good);
  assert.equal(ok(logo(undefined)).issuer.logo, '');
  for (const bad of ['https://example.com/logo.png', 'data:image/svg+xml;base64,PHN2Zz4=', 'data:text/html;base64,AAAA', 'data:image/png,raw', 'data:image/png;base64,',
    'data:image/png;base64,AA AA', 'asset:sha256:XYZ', 'asset:sha256:' + 'A'.repeat(64), 'javascript:alert(1)']) fail(logo(bad), /logo/i, `logo ${bad.slice(0, 30)}`);
  const prefix = 'data:image/png;base64,';
  ok(logo(prefix + 'A'.repeat(L.logoDataUrl - prefix.length)));
  fail(logo(prefix + 'A'.repeat(L.logoDataUrl - prefix.length + 4)), /logo/i, 'logo demasiado grande');
  const thumb = (value: unknown) => draft({ attachments: [attachment({ thumbnailDataUrl: value })] });
  for (const good of ['data:image/jpeg;base64,AAAA', 'asset:sha256:' + 'f'.repeat(64)]) assert.equal(ok(thumb(good)).attachments[0].thumbnailDataUrl, good);
  assert.equal('thumbnailDataUrl' in ok(thumb('')).attachments[0], false);
  for (const bad of ['https://example.com/t.png', 'data:image/gif;base64,R0lG', 'hola']) fail(thumb(bad), /miniatura/i, `miniatura ${bad}`);
  ok(thumb(prefix + 'A'.repeat(L.thumbnailDataUrl - prefix.length)));
  fail(thumb(prefix + 'A'.repeat(L.thumbnailDataUrl - prefix.length + 4)), /miniatura/i, 'miniatura demasiado grande');
  const asset = (value: unknown) => draft({ attachments: [attachment({ assetId: value })] });
  for (const good of ['asset:sha256:' + 'a'.repeat(64), 'file_01-AB']) assert.equal(ok(asset(good)).attachments[0].assetId, good);
  for (const bad of ['a b', '../etc/passwd', 'https://x/y', 'id<script>', 'x'.repeat(L.assetId + 1)]) fail(asset(bad), /referencia/i, `assetId ${bad.slice(0, 20)}`);
  ok(asset('x'.repeat(L.assetId)));

  // Porcentajes redondeados a 2 decimales (half-up), igual que se calculan.
  const rounded = ok(draft({ items: [12.345, 12.344, 0.005, 99.999].map((discountPct, i) => itemLine({ id: 'abcd'[i], discountPct })),
    discounts: [{ id: 'p', label: 'x', type: 'percentage', value: 12.345 }, { id: 'q', label: 'y', type: 'percentage', value: 1.005 }] }));
  eq([rounded.items.map((i) => i.discountPct), rounded.discounts.map((d) => d.value)], [[12.35, 12.34, 0.01, 100], [12.35, 1.01]]);
  const single = ok(draft({ items: [itemLine({ quantity: 1, unitPriceCents: 100_000, taxable: false })], discounts: [{ id: 'p', label: 'x', type: 'percentage', value: 12.345 }] }));
  const t = computeQuotationTotals(single);
  eq([t.discountCents, Math.round(100_000 * single.discounts[0].value / 100)], [12_350, 12_350], 'lo guardado es exactamente lo que se calcula');
});

await section('estados, transiciones y numeración', () => {
  const STATUSES: QuotationStatus[] = ['draft', 'issued', 'accepted', 'rejected', 'void'];
  const ALLOWED = new Set(['draft>issued', 'draft>void', 'issued>accepted', 'issued>rejected', 'issued>void', 'issued>draft', 'accepted>void', 'rejected>draft']);
  eq(QUOTATION_STATUS_LABELS, { draft: 'Borrador', issued: 'Emitida', accepted: 'Aceptada', rejected: 'Rechazada', void: 'Anulada', expired: 'Vencida' });
  for (const from of STATUSES) for (const to of STATUSES) assert.equal(canTransitionQuotation(from, to), ALLOWED.has(`${from}>${to}`), `${from} → ${to}`);
  eq([canTransitionQuotation('void', 'draft'), canTransitionQuotation('bogus' as never, 'draft'), canTransitionQuotation('draft', 'expired' as never)], [false, false, false], 'anulada terminal; vencida derivada');
  for (const status of STATUSES) assert.equal(isQuotationContentLocked(status), status !== 'draft', status);
  // Vencida: solo emitidas, y el día límite aún es válido.
  table(([status, validUntil, today]: readonly [QuotationStatus, string | null, string]) => effectiveQuotationStatus({ status, validUntil }, today), [
    [['issued', '2026-03-10', '2026-03-09'], 'issued'], [['issued', '2026-03-10', '2026-03-10'], 'issued'], [['issued', '2026-03-10', '2026-03-11'], 'expired'],
    [['issued', '2025-12-31', '2026-01-01'], 'expired'], [['issued', null, '2099-01-01'], 'issued'], ...STATUSES.filter((s) => s !== 'issued').map((s) => [[s, '2020-01-01', '2026-03-11'], s] as const),
  ]);
  assert.equal(QUOTATION_NUMBER_PREFIX, 'COT');
  table(([year, n]: number[]) => formatQuotationNumber(year, n), [[[2026, 147], 'COT-2026-0147'], [[2026, 1], 'COT-2026-0001'], [[2026, 9999], 'COT-2026-9999'], [[2026, 12345], 'COT-2026-12345']]);
  for (const [year, n] of [[2026, 0], [2026, 1.5], [26, 1]]) assert.throws(() => formatQuotationNumber(year, n), RangeError);
  eq([parseQuotationNumber('COT-2026-0147'), parseQuotationNumber('COT-2026-12345')], [{ year: 2026, sequence: 147 }, { year: 2026, sequence: 12345 }]);
  for (const bad of ['', 'cot-2026-0147', 'COT-2026-147', 'COT-2026-00147', 'COT-26-0147', 'COT-2026-0000', 'COT-2026-0147 ', ' COT-2026-0147', 'COT-2026-01x7', 'FAC-2026-0147',
    'COT2026-0147', 'COT-2026-0147-1', undefined, 42]) assert.equal(parseQuotationNumber(bad as never), null, `rechaza ${JSON.stringify(bad)}`);
  for (const [year, sequence] of [[2026, 1], [2026, 9999], [2031, 10000], [1999, 42]]) eq(parseQuotationNumber(formatQuotationNumber(year, sequence)), { year, sequence }, 'ida y vuelta');
  eq([quotationNumberYear('2026-03-10'), quotationNumberYear('2025-12-31')], [2026, 2025]);
  assert.throws(() => quotationNumberYear('10/03/2026'), RangeError);
  // Toda fecha de emisión que la validación acepta produce un número sin lanzar.
  const dates = ['0000-01-01', '0999-05-01', '1000-01-01', '1999-12-31', '2000-01-01', '2026-03-10', '2199-12-31', '2200-01-01', '9999-12-31'];
  for (let year = 1990; year <= 2210; year += 7) dates.push(`${String(year).padStart(4, '0')}-06-15`);
  let accepted = 0;
  for (const issueDate of dates) {
    const result = validateQuotationContent({ status: 'draft', issueDate, currency: 'DOP', exchangeRate: 60 });
    if (!result.ok) continue;
    accepted++;
    assert.doesNotThrow(() => formatQuotationNumber(quotationNumberYear(result.value.issueDate), 1), `número para ${issueDate}`);
  }
  assert(accepted >= 3, 'se aceptan fechas del rango');
});

await section('resumen del hub', () => {
  const TODAY = '2026-11-26';
  let n = 0;
  const quotation = (overrides: Partial<QuotationRecord> & { priceCents?: number } = {}): QuotationRecord => {
    const { priceCents = 10_000, ...rest } = overrides;
    n++;
    return { ...emptyQuotationContent('2026-11-20'), id: `q-${n}`, number: `COT-2026-${String(n).padStart(4, '0')}`, version: 1, baseVersion: 1, createdById: 'u-1', createdBy: 'QA',
      createdAt: '2026-11-20T10:00:00.000Z', updatedAt: '2026-11-20T10:00:00.000Z', client: { name: `Cliente ${n}`, attention: '', taxId: '', phone: '', email: '', address: '' },
      items: [{ id: 'l1', kind: 'item', description: 'Línea', quantity: 1, unit: 'UD', unitPriceCents: priceCents, discountPct: 0, taxable: false }], ...rest };
  };
  const ids = (list: QuotationRecord[]) => list.map((q) => q.id).sort();
  // Totales en RD$ con la tasa de cada cotización; el total sale de computeQuotationTotals (detalle, descuento global, ITBIS).
  eq([quotation({ currency: 'DOP', priceCents: 100_000 }), quotation({ currency: 'USD', exchangeRate: 60, priceCents: 1_000 }), quotation({ currency: 'USD', exchangeRate: 58.5, priceCents: 1_000 })].map(quotationTotalDopCents), [100_000, 60_000, 58_500]);
  assert.equal(quotationTotalDopCents(quotation({ currency: 'DOP', discounts: [{ id: 'd', label: 'Pronto pago', type: 'fixed', value: 10_000 }], items: [
    { id: 'a', kind: 'item', description: 'Gravada', quantity: 2, unit: 'UD', unitPriceCents: 50_000, discountPct: 10, taxable: true },
    { id: 'b', kind: 'detail', description: 'Incluye instalación', quantity: 1, unit: '', unitPriceCents: 0, discountPct: 0, taxable: false }] })), 94_400, '1,000 − 10 % − 100 + 18 % = 944.00');

  const draft = quotation({ status: 'draft', priceCents: 10_000 });
  const issued = quotation({ status: 'issued', validUntil: '2026-12-20', priceCents: 20_000, issueDate: '2026-11-21' });
  const issuedToday = quotation({ status: 'issued', validUntil: TODAY, priceCents: 5_000, issueDate: '2026-11-10' });
  const expired = quotation({ status: 'issued', validUntil: '2026-11-14', priceCents: 30_000, issueDate: '2026-10-30' });
  const accepted = quotation({ status: 'accepted', currency: 'USD', exchangeRate: 60, priceCents: 1_000, issueDate: '2026-11-19' });
  const all = [draft, issued, issuedToday, expired, accepted, quotation({ status: 'rejected', priceCents: 7_000 }), quotation({ status: 'void', priceCents: 9_000 })];
  eq(countQuotationsByView(all, TODAY), { all: 7, draft: 1, issued: 2, accepted: 1, expired: 1, rejected: 1, void: 1 });
  eq(countQuotationsByView([], TODAY), { all: 0, draft: 0, issued: 0, accepted: 0, expired: 0, rejected: 0, void: 0 });
  eq(QUOTATION_VIEWS.map((v) => v.label), ['Todas', 'Borradores', 'Emitidas', 'Aceptadas', 'Vencidas', 'Rechazadas', 'Anuladas']);
  const kpis = summarizeQuotations(all, TODAY);
  eq(kpis.map((k) => [k.id, k.count, k.amountDopCents, k.label]), [['draft', 1, 10_000, 'Borradores'], ['issued', 2, 25_000, 'Emitidas por responder'], ['accepted', 1, 60_000, 'Aceptadas'], ['expired', 1, 30_000, 'Vencidas']]);
  eq(summarizeQuotations([], TODAY).map((k) => [k.count, k.amountDopCents]), [[0, 0], [0, 0], [0, 0], [0, 0]]);

  // Filtro, búsqueda (sin acentos ni mayúsculas), moneda, carpetas y orden por emisión descendente.
  const base = { view: 'all' as const, folderId: null, hiddenFolderIds: new Set<string>(), query: '', currency: 'all' as const, today: TODAY };
  const ordered = filterQuotations(all, base).map((q) => q.issueDate);
  eq([ordered, filterQuotations(all, base)[0].id], [[...ordered].sort().reverse(), issued.id]);
  eq([ids(filterQuotations(all, { ...base, view: 'expired' })), ids(filterQuotations(all, { ...base, view: 'issued' })), ids(filterQuotations(all, { ...base, currency: 'USD' }))],
    [[expired.id], ids([issued, issuedToday]), [accepted.id]]);
  const labelled = quotation({ projectLabel: 'Alimentación de planta eléctrica', client: { name: 'Clínica Santa Ána', attention: '', taxId: '', phone: '', email: '', address: '' } });
  const list = [...all, labelled];
  for (const [query, expected] of [['santa ana', [labelled.id]], ['PLANTA', [labelled.id]], [expired.number!, [expired.id]], ['no existe', []]] as const) eq(ids(filterQuotations(list, { ...base, query })), expected, query);
  assert.equal(filterQuotations([quotation({ number: null })], { ...base, query: 'cot' }).length, 0);
  const inVisible = quotation({ folderId: 'f-visible' }), inHidden = quotation({ folderId: 'f-hidden' }), hidden = new Set(['f-hidden']);
  eq(ids(filterQuotations([draft, inVisible, inHidden], { ...base, hiddenFolderIds: hidden })), ids([draft, inVisible]), 'en «todas» se ocultan las carpetas ocultas');
  eq(ids(filterQuotations([draft, inVisible, inHidden], { ...base, hiddenFolderIds: hidden, folderId: 'f-hidden' })), [inHidden.id], 'con carpeta activa, solo esa');
  assert.equal(countQuotationsByView([draft, inVisible, inHidden], TODAY, { folderId: null, hiddenFolderIds: hidden }).all, 2);

  // Autor (filtro «Equipo»): `createdBy` sin mayúsculas ni espacios, junto con la carpeta.
  const ana = quotation({ createdBy: 'Ana Pérez', status: 'draft' }), anaIssued = quotation({ createdBy: ' ana pérez ', status: 'issued', validUntil: '2026-12-30', folderId: 'f-vip' });
  const luis = quotation({ createdBy: 'Luis', status: 'draft', folderId: 'f-vip' }), hiddenAna = quotation({ createdBy: 'Ana Pérez', folderId: 'f-hidden' });
  const team = [ana, anaIssued, luis, hiddenAna];
  eq(ids(filterQuotations(team, { ...base, author: 'ANA PÉREZ' })), ids([ana, anaIssued, hiddenAna]));
  eq(ids(filterQuotations(team, { ...base, author: 'Ana Pérez', hiddenFolderIds: hidden })), ids([ana, anaIssued]), 'respeta las carpetas ocultas');
  eq(ids(filterQuotations(team, { ...base, author: 'ana pérez', folderId: 'f-vip' })), [anaIssued.id], 'carpeta y autor a la vez');
  eq([filterQuotations(team, { ...base, author: null }).length, filterQuotations(team, { ...base, author: '' }).length], [4, 4], 'sin autor no filtra');
  const scope = { folderId: null, hiddenFolderIds: hidden, author: 'Ana Pérez' };
  eq(countQuotationsByView(team, TODAY, scope), { all: 2, draft: 1, issued: 1, accepted: 0, expired: 0, rejected: 0, void: 0 });
  eq(summarizeQuotations(team, TODAY, scope).map((k) => k.count), [1, 1, 0, 0]);
  eq(quotationTeamMembers(team, { hiddenFolderIds: hidden, currentUserName: 'Marta', fallbackName: 'Consultor Local' }), [{ name: 'Marta', count: 0 }, { name: 'Ana Pérez', count: 2 }, { name: 'Luis', count: 1 }]);
  eq(quotationTeamMembers([], { hiddenFolderIds: hidden, currentUserName: null, fallbackName: 'Consultor Local' }), [{ name: 'Consultor Local', count: 0 }]);
  eq(quotationTeamMembers([luis], { hiddenFolderIds: new Set(), currentUserName: 'luis', fallbackName: 'X' }), [{ name: 'luis', count: 1 }], 'sin duplicar por mayúsculas');
  const counts = countQuotationsByView(team, TODAY);
  eq(QUOTATION_VIEWS.map((v) => quotationViewOption(v.id, counts)), ['Todos los estados (4)', 'Borradores (3)', 'Emitidas (1)', 'Aceptadas (0)', 'Vencidas (0)', 'Rechazadas (0)', 'Anuladas (0)']);

  // Mostrar una cotización elegida en el dock: se quita solo lo que la esconde.
  const filter = { ...base, hiddenFolderIds: hidden, view: 'issued' as const, query: 'zzz', currency: 'USD' as const, author: 'Luis', folderId: 'f-vip' };
  const visible = { ...filter, query: '', currency: 'all' as const, author: null };
  eq(revealQuotation(anaIssued, visible), visible, 'ya visible: nada cambia');
  const shown = revealQuotation(ana, filter, 'all');
  eq(pick(shown, 'view', 'query', 'currency', 'author', 'folderId'), { view: 'all', query: '', currency: 'all', author: null, folderId: null });
  assert.equal(filterQuotations([ana], shown).length, 1);
  assert.equal(revealQuotation(hiddenAna, { ...base, hiddenFolderIds: hidden }, 'all').folderId, 'f-hidden', 'una carpeta oculta se abre');
  eq(pick(revealQuotation(ana, { ...base, view: 'issued', author: 'ana pérez' }, 'draft'), 'view', 'author'), { view: 'draft', author: 'ana pérez' }, 'la copia va a Borradores; un autor que no la esconde se conserva');

  // Fechas y vigencia.
  eq(['2026-11-23', '2026-01-05', 'no-fecha'].map(formatQuotationDate), ['23 nov 2026', '5 ene 2026', '—']);
  table(([status, validUntil]: readonly [QuotationStatus, string | null]) => quotationValidityLabel({ status, validUntil }, TODAY), [
    [['draft', null], 'Sin vigencia'], [['issued', '2026-12-21'], 'Vence 21 dic 2026'], [['issued', TODAY], 'Vence 26 nov 2026'], [['issued', '2026-11-14'], 'Venció 14 nov 2026'],
    [['draft', '2026-11-14'], 'Venció 14 nov 2026'], [['draft', '2026-12-01'], 'Vence 1 dic 2026'],
    ...(['accepted', 'rejected', 'void'] as const).flatMap((s) => [[[s, '2026-11-14'], 'Vigencia 14 nov 2026'], [[s, '2026-12-21'], 'Vigencia 21 dic 2026'], [[s, null], 'Sin vigencia']] as const),
  ]);
  // Transiciones ofrecidas = canTransitionQuotation.
  const statuses: QuotationStatus[] = ['draft', 'issued', 'accepted', 'rejected', 'void'];
  for (const from of statuses) eq(quotationStatusActions(from).map((a) => a.to).sort(), statuses.filter((to) => canTransitionQuotation(from, to)).sort(), `desde ${from}`);
  eq([quotationStatusActions('draft').map((a) => a.label), quotationStatusActions('issued').map((a) => a.label), quotationStatusActions('void')],
    [['Emitir', 'Anular'], ['Marcar aceptada', 'Marcar rechazada', 'Reabrir', 'Anular'], []]);

  // Marca de sincronización en la fila.
  const ctx = (changes: Record<string, QuotationChange>, deletionQueue: QuotationDeletionCommand[] = [], signedIn = true) => ({ changes, deletionQueue, userId: 'u-1', signedIn });
  const server = quotation({ id: 'srv' });
  const issue = (change: Partial<QuotationChange> | null, signedIn = true, deletions: QuotationDeletionCommand[] = []) => quotationSyncIssue('x', ctx(change ? { x: { revision: 'r', baseVersion: 1, ...change } } : {}, deletions, signedIn));
  eq([issue(null), issue({}, false)], [null, null], 'sin cuenta no hay nada que publicar');
  eq([issue({})?.kind, issue({ serverQuotation: server })?.kind, issue({ serverQuotation: server, deletionConflict: true })?.kind, issue({ serverDeleted: true })?.kind],
    ['pending', 'version_conflict', 'stale_deletion', 'server_deleted']);
  eq(pick(issue({ rejected: { revision: 'r', status: 409, code: 'quotation_locked', error: 'Bloqueada' } })!, 'kind', 'error'), { kind: 'rejected', error: 'Bloqueada' });
  eq(pick(issue(null, true, [{ id: 'x', ownerId: 'u-1', baseVersion: 2, rejected: { status: 403, error: 'Sin permiso' } }])!, 'kind', 'error'), { kind: 'deletion_rejected', error: 'Sin permiso' });
  eq(pick(issue({ ownerId: 'u-2', serverQuotation: server })!, 'kind', 'own'), { kind: 'version_conflict', own: false }, 'el cambio de otra cuenta no se resuelve aquí');
  eq(pick(issue({ revision: 'r2', rejected: { revision: 'r1', status: 400, error: 'Viejo' } })!, 'kind', 'error'), { kind: 'pending', error: undefined }, 'rechazo superado por una edición nueva');
  // Pendientes de publicar: propios (o sin dueño), borrados propios en cola, sin conflictos ni rechazos activos.
  const server2 = quotation({ id: 'srv2' });
  assert.equal(pendingPublishCount({
    a: { revision: 'r', baseVersion: 1, ownerId: 'u-1' }, b: { revision: 'r', baseVersion: 0 }, c: { revision: 'r', baseVersion: 1, ownerId: 'u-2' },
    d: { revision: 'r', baseVersion: 1, ownerId: 'u-1', serverQuotation: server2 }, e: { revision: 'r', baseVersion: 1, ownerId: 'u-1', serverDeleted: true },
    f: { revision: 'r', baseVersion: 1, ownerId: 'u-1', rejected: { revision: 'r', status: 400, error: 'x' } }, g: { revision: 'r2', baseVersion: 1, ownerId: 'u-1', rejected: { revision: 'r1', status: 400, error: 'x' } },
  }, [{ id: 'h', ownerId: 'u-1', baseVersion: 2 }, { id: 'i', ownerId: 'u-2', baseVersion: 2 }, { id: 'j', ownerId: 'u-1', baseVersion: 2, rejected: { status: 403, error: 'no' } }], 'u-1'), 4, 'a, b, g y el borrado h');
  assert.equal(pendingPublishCount({}, [], 'u-1'), 0);
  // Vista que muestra una copia recién duplicada.
  const copy = quotation({ status: 'draft', number: null });
  eq((['all', 'draft', 'accepted', 'expired'] as const).map((view) => viewShowing(copy, { ...base, view })), ['all', 'draft', 'draft', 'draft']);
});

await section('cotización desde una propuesta', () => {
  const issuer = { name: 'Electsun SRL', taxId: '130000001', address: 'Santo Domingo', phone: '809-000-0000', email: 'info@electsun.do', website: 'electsun.do', logo: 'asset:sha256:' + 'c'.repeat(64) };
  const source = (): ProposalQuotationSource => ({
    projectId: 'proj-77', clientId: 'cli-9', projectLabel: 'Sistema FV 25 kWp', currency: 'DOP', exchangeRate: 59.5, seller: 'Ana Pérez',
    client: { name: 'Hotel Caribe SRL', attention: 'Sr. Luis', taxId: '131123456', phone: '809-555-1234', email: 'compras@hotel.do', address: 'Av. Mella 1' },
    detailLines: [{ description: 'Panel solar 550 W', quantity: 46, unit: 'UD', catalogItemId: 'eq-panel' }, { description: 'Inversor 25 kW', quantity: 1, unit: 'UD', catalogItemId: 'eq-inv' }, { description: 'Cable solar 6 mm', quantity: 120.5, unit: 'pies' }],
    pricedLines: [{ description: 'Equipos fotovoltaicos', quantity: 1, unit: 'UD', unitPriceCents: 85_000_00, taxable: false }, { description: 'Instalación y puesta en marcha', quantity: 1, unit: 'UD', unitPriceCents: 12_500_50, taxable: true },
      { description: 'Estructura de montaje', quantity: 25, unit: 'UD', unitPriceCents: 640_00, taxable: true }],
    discounts: [{ label: 'Pronto pago', type: 'percentage', value: 3 }, { label: 'Cortesía', type: 'fixed', value: 5_000_00 }],
    paymentTerms: '50 % al ordenar, 50 % contra entrega', notes: 'Precios sujetos a variación.', validUntil: '2026-04-10',
    attachments: [{ id: 'att-1', fileName: 'ficha-panel.pdf', fileSize: 120_000, pageCount: 2, title: 'Ficha del panel', uploadedAt: '2026-03-01T10:00:00.000Z', assetId: 'asset:sha256:' + 'd'.repeat(64), catalogItemId: 'eq-panel', thumbnailDataUrl: 'data:image/png;base64,AAAA' },
      { id: 'att-2', fileName: 'ficha-inversor.pdf', fileSize: 90_000, pageCount: 3, title: 'Ficha del inversor', uploadedAt: '2026-03-01T10:00:00.000Z' }],
    issuer,
  });
  const counter = () => { let i = 0; return () => `id-${++i}`; };
  const convert = (src = source(), design?: QuotationDesign, today = '2026-03-10') => quotationFromProposal(src, { today, newId: counter(), ...(design ? { design } : {}) });
  const build = (src = source(), design?: QuotationDesign): QuotationContent => { const result = convert(src, design); assert(result.ok, result.ok ? '' : result.error); return result.value; };
  const stable = (value: QuotationContent) => { const again = validateQuotationContent(value); assert(again.ok, again.ok ? '' : again.error); eq(again.value, value, 'la validación no cambia el resultado'); };
  const q = build();
  eq(pick(q, 'status', 'issueDate', 'validUntil', 'sourceProjectId', 'clientId', 'currency', 'exchangeRate', 'seller', 'projectLabel', 'paymentTerms', 'notes', 'client', 'issuer', 'design'), {
    status: 'draft', issueDate: '2026-03-10', validUntil: '2026-04-10', sourceProjectId: 'proj-77', clientId: 'cli-9', currency: 'DOP', exchangeRate: 59.5, seller: 'Ana Pérez',
    projectLabel: 'Sistema FV 25 kWp', paymentTerms: '50 % al ordenar, 50 % contra entrega', notes: 'Precios sujetos a variación.', client: source().client, issuer, design: DEFAULT_QUOTATION_DESIGN,
  });
  // Primero las líneas con precio, después las descriptivas (sin precio ni descuento).
  eq(q.items.map((i) => [i.kind, i.description, i.taxable]), [['item', 'Equipos fotovoltaicos', false], ['item', 'Instalación y puesta en marcha', true], ['item', 'Estructura de montaje', true],
    ['detail', 'Panel solar 550 W', false], ['detail', 'Inversor 25 kW', false], ['detail', 'Cable solar 6 mm', false]]);
  eq(q.items.slice(3).map((i) => [i.unitPriceCents, i.discountPct]), [[0, 0], [0, 0], [0, 0]]);
  eq([q.items[3].catalogItemId, 'catalogItemId' in q.items[5], q.items[5].quantity, q.items[5].unit], ['eq-panel', false, 120.5, 'pies']);
  eq(q.discounts.map((d) => [d.label, d.type, d.value]), [['Pronto pago', 'percentage', 3], ['Cortesía', 'fixed', 500000]]);
  const ids = [...q.items.map((i) => i.id), ...q.discounts.map((d) => d.id)];
  assert(new Set(ids).size === ids.length && ids.every((id) => /^id-\d+$/.test(id)), 'ids únicos que salen de newId');
  // Adjuntos relacionados, con su origen y el id de la fuente.
  eq(q.attachments.map((a) => [a.id, a.mode, a.origin, a.sourceProjectId]), [['att-1', 'related', 'proposal', 'proj-77'], ['att-2', 'related', 'proposal', 'proj-77']]);
  eq([q.attachments[0].assetId, q.attachments[0].catalogItemId, q.attachments[0].thumbnailDataUrl, 'assetId' in q.attachments[1]], ['asset:sha256:' + 'd'.repeat(64), 'eq-panel', 'data:image/png;base64,AAAA', false]);
  const catalogSrc = source();
  catalogSrc.attachments = [{ ...catalogSrc.attachments[0], origin: 'catalog' }, { ...catalogSrc.attachments[1], origin: 'proposal' }, { ...catalogSrc.attachments[1], id: 'att-3' }];
  const fromCatalog = build(catalogSrc);
  eq(fromCatalog.attachments.map((a) => [a.id, a.origin, a.mode, a.sourceProjectId]), [['att-1', 'catalog', 'related', 'proj-77'], ['att-2', 'proposal', 'related', 'proj-77'], ['att-3', 'proposal', 'related', 'proj-77']]);
  assert.equal(fromCatalog.attachments[0].catalogItemId, 'eq-panel');
  assert.equal(build({ ...source(), attachments: [{ ...source().attachments[1], origin: 'manual' as unknown as 'proposal' }] }).attachments[0].origin, 'proposal', "'manual' no se acepta desde la conversión");
  stable(q);
  // Vigencia ya vencida: sin vigencia en vez de inválida; el mismo día se conserva.
  const lapsed = build({ ...source(), validUntil: '2026-03-01' });
  assert.equal(lapsed.validUntil, null);
  stable(lapsed);
  assert.equal(build({ ...source(), validUntil: '2026-03-10' }).validUntil, '2026-03-10');
  // El resultado sale normalizado.
  const messy = source();
  messy.seller = '  Ana Pérez ';
  messy.pricedLines[0] = { ...messy.pricedLines[0], description: ' Equipos ', quantity: 1.23456, unitPriceCents: 100.6 };
  messy.discounts = [{ label: ' Pronto pago ', type: 'percentage', value: 12.345 }];
  messy.issuer = { ...messy.issuer, name: ' Electsun ' };
  const normalized = build(messy);
  eq([normalized.seller, pick(normalized.items[0], 'description', 'quantity', 'unitPriceCents'), normalized.discounts.map((d) => [d.label, d.value]), normalized.issuer.name],
    ['Ana Pérez', { description: 'Equipos', quantity: 1.235, unitPriceCents: 101 }, [['Pronto pago', 12.35]], 'Electsun']);
  stable(normalized);
  // Fuente inválida: error tipado.
  const missing = convert({ ...source(), projectId: '' });
  assert(!missing.ok && /propuesta/i.test(missing.error));
  assert.equal(convert({ ...source(), projectId: '   ' }).ok, false);
  const tooExpensive = convert({ ...source(), pricedLines: [{ description: 'x', quantity: 1, unit: 'UD', unitPriceCents: 1e306, taxable: true }] });
  assert(!tooExpensive.ok && /precio/i.test(tooExpensive.error));
  assert.equal(convert(source(), undefined, '0999-01-01').ok, false, 'fecha de emisión fuera de rango');
  // Totales del borrador = los de las líneas con precio y los descuentos de la fuente.
  const src = source();
  const expected = computeQuotationTotals({ items: src.pricedLines.map((l, i) => ({ id: String(i), kind: 'item' as const, description: l.description, quantity: l.quantity, unit: l.unit, unitPriceCents: l.unitPriceCents, discountPct: 0, taxable: l.taxable })),
    discounts: src.discounts.map((d, i) => ({ id: String(i), label: d.label, type: d.type, value: d.value })) });
  const actual = computeQuotationTotals(q);
  eq([actual.subtotalCents, T(actual)], [11_350_050, T(expected)]);
  assert(actual.discountCents > 0 && actual.taxCents > 0);
  assert.equal(computeQuotationTotals({ items: q.items.filter((i) => i.kind === 'detail'), discounts: [] }).totalCents, 0, 'las filas descriptivas no aportan');
  // No muta la entrada ni comparte referencias.
  const pristine = source(), before = structuredClone(pristine);
  const design: QuotationDesign = { ...DEFAULT_QUOTATION_DESIGN, layout: 'banda', accent: '#112233' }, designBefore = structuredClone(design);
  const out = build(pristine, design);
  eq([pristine, design, out.design], [before, designBefore, designBefore]);
  out.client.name = 'otro'; out.issuer.name = 'otro'; out.attachments[0].title = 'otro'; out.design.accent = '#000000';
  eq([pristine, design], [before, designBefore]);
  // Fuente mínima.
  const minimal: ProposalQuotationSource = { ...source(), validUntil: null, detailLines: [], discounts: [], attachments: [], pricedLines: [source().pricedLines[0]] };
  delete minimal.clientId;
  const small = build(minimal);
  eq(['clientId' in small, small.validUntil, small.items.map((i) => i.kind), small.discounts, small.attachments], [false, null, ['item'], [], []]);
  stable(small);
  // USD y newId determinista.
  const usd = quotationFromProposal({ ...source(), currency: 'USD', validUntil: null }, { today: '2026-05-01', newId: counter() });
  assert(usd.ok);
  eq([usd.value.currency, usd.value.issueDate], ['USD', '2026-05-01']);
  eq(quotationFromProposal({ ...source(), currency: 'USD', validUntil: null }, { today: '2026-05-01', newId: counter() }), usd, 'misma entrada y generador, mismo resultado');
  // `note` pone una fila descriptiva justo debajo, sin cambiar los totales.
  const noted = source();
  noted.pricedLines[0] = { ...noted.pricedLines[0], note: 'Incluye descuento: Cierre (10 %) −RD$ 9,444.44' };
  const withNote = build(noted);
  eq(withNote.items.slice(0, 3).map((i) => [i.kind, i.description, i.quantity, i.unit, i.unitPriceCents]), [['item', 'Equipos fotovoltaicos', 1, 'UD', 85_000_00],
    ['detail', 'Incluye descuento: Cierre (10 %) −RD$ 9,444.44', 0, '', 0], ['item', 'Instalación y puesta en marcha', 1, 'UD', 12_500_50]]);
  eq(T(computeQuotationTotals(withNote)), T(computeQuotationTotals(build())), 'la fila no cambia los totales');
  // Una línea con precio puede enlazar un equipo del catálogo; sin él es un ítem libre (sin la clave).
  const linked = source();
  linked.pricedLines = [{ description: 'Panel solar 550 W', quantity: 46, unit: 'UD', unitPriceCents: 150_00, taxable: false, catalogItemId: 'eq-panel' }, { description: 'Inversor genérico', quantity: 1, unit: 'UD', unitPriceCents: 2_000_00, taxable: false }];
  linked.detailLines = [];
  const withLink = build(linked);
  eq(withLink.items.map((i) => [i.kind, i.description, i.quantity, i.unitPriceCents, i.catalogItemId ?? null]), [['item', 'Panel solar 550 W', 46, 150_00, 'eq-panel'], ['item', 'Inversor genérico', 1, 2_000_00, null]]);
  assert.equal('catalogItemId' in withLink.items[1], false);
  stable(withLink);
});

await section('edición pura', () => {
  let counter = 0;
  const newId = () => `id-${++counter}`;
  const valid = (content: QuotationContent, label: string) => { const result = validateQuotationContent(content); assert.ok(result.ok, `${label}: ${result.ok ? '' : result.error}`); return content; };
  const frozen = <V,>(value: V): V => {
    const deep = (v: unknown) => { if (v && typeof v === 'object') { Object.freeze(v); for (const k of Object.keys(v)) deep((v as Record<string, unknown>)[k]); } };
    deep(value);
    return value;
  };
  const base = frozen(emptyQuotationContent('2026-11-26', { exchangeRate: 60 }));
  const one = valid(addItemLine(base, newId), 'añadir ítem');
  eq([one.items, base.items.length], [[{ id: 'id-1', kind: 'item', description: '', quantity: 1, unit: 'UD', unitPriceCents: 0, discountPct: 0, taxable: true }], 0], 'no muta la entrada');
  eq(pick(valid(addItemLine(base, newId, { description: 'Breaker 63 A', unitPriceCents: 98000 }), 'con datos').items[0], 'description', 'unitPriceCents'), { description: 'Breaker 63 A', unitPriceCents: 98000 });
  const detail = valid(addDetailLine(one, newId, 'Incluye canalización'), 'descriptiva');
  eq(pick(detail.items[1], 'kind', 'unitPriceCents', 'taxable', 'description'), { kind: 'detail', unitPriceCents: 0, taxable: false, description: 'Incluye canalización' });
  const edited = valid(updateLine(detail, 'id-1', { description: 'Pies alambre 10 mm²', quantity: 250, unit: 'pies', unitPriceCents: 3920, discountPct: 5, taxable: false }), 'editar');
  eq({ ...edited.items[0] }, { id: 'id-1', kind: 'item', description: 'Pies alambre 10 mm²', quantity: 250, unit: 'pies', unitPriceCents: 3920, discountPct: 5, taxable: false });
  eq(pick(updateLine(edited, detail.items[1].id, { unitPriceCents: 500, taxable: true, discountPct: 3 }).items[1], 'unitPriceCents', 'taxable', 'discountPct'), { unitPriceCents: 0, taxable: false, discountPct: 0 }, 'una descriptiva nunca toma precio');
  assert.equal(updateLine(edited, 'missing', { quantity: 3 }), edited, 'id desconocido: sin cambios');
  assert.equal(updateLine(edited, 'id-1', { id: 'otro' } as never).items[0].id, 'id-1', 'el id nunca cambia');
  const dup = valid(duplicateLine(edited, 'id-1', newId), 'duplicar');
  eq([dup.items.length, dup.items[1].description, dup.items[1].id !== 'id-1', dup.items[2].kind], [3, 'Pies alambre 10 mm²', true, 'detail'], 'la copia va justo después');
  const lineIds = (c: QuotationContent) => c.items.map((l) => l.id);
  const moved = moveLine(dup, dup.items[2].id, -1);
  eq(lineIds(moved), [dup.items[0].id, dup.items[2].id, dup.items[1].id]);
  assert.equal(moveLine(dup, dup.items[0].id, -1), dup, 'el primero no sube');
  assert.equal(moveLine(dup, dup.items[2].id, 1), dup, 'el último no baja');
  eq(lineIds(moveLine(moved, dup.items[0].id, 1)), [dup.items[2].id, dup.items[0].id, dup.items[1].id]);
  const removed = valid(removeLine(dup, 'id-1'), 'quitar');
  assert(removed.items.length === 2 && !removed.items.some((l) => l.id === 'id-1'));
  assert.equal(valid(appendLine(base, { id: 'cat-1', kind: 'item', description: 'Panel 600 W', quantity: 1, unit: 'UD', unitPriceCents: 1000, discountPct: 0, taxable: false, catalogItemId: 'eq-1' }), 'append').items[0].catalogItemId, 'eq-1');
  // Descuentos globales; cambiar el tipo reinicia el valor (10 % no son 10 centavos).
  const withDiscount = valid(addDiscount(edited, newId), 'descuento');
  eq(withDiscount.discounts.map((d) => [d.type, d.value]), [['percentage', 0]]);
  const fixedDiscount = valid(addDiscount(withDiscount, newId, 'fixed'), 'fijo');
  assert.equal(fixedDiscount.discounts[1].type, 'fixed');
  const discountId = fixedDiscount.discounts[0].id;
  const updated = valid(updateDiscount(fixedDiscount, discountId, { label: 'Pronto pago', value: 10 }), 'editar descuento');
  eq(pick(updated.discounts[0], 'label', 'value'), { label: 'Pronto pago', value: 10 });
  eq(pick(updateDiscount(updated, discountId, { type: 'fixed' }).discounts[0], 'type', 'value'), { type: 'fixed', value: 0 });
  assert.equal(valid(removeDiscount(updated, discountId), 'quitar descuento').discounts.length, 1);
  // Datos del documento y cliente impreso (fijarlo no enlaza).
  eq(pick(valid(setDocumentFields(base, { issueDate: '2026-11-20', validUntil: '2026-12-20', seller: 'Mayler Capellán', projectLabel: 'Planta', notes: 'Nota', paymentTerms: '70/30' }), 'documento'), 'validUntil', 'seller', 'paymentTerms'),
    { validUntil: '2026-12-20', seller: 'Mayler Capellán', paymentTerms: '70/30' });
  assert.equal((setDocumentFields(base, { status: 'issued' } as never) as QuotationContent).status, 'draft', 'el estado no se fija por aquí');
  const printed = valid(setPrintedClient(base, { name: 'Sr. Miguel Bona', attention: 'Sr. Miguel Bona', phone: '829-696-9863' }), 'cliente impreso');
  eq([printed.client.name, printed.client.email, printed.clientId], ['Sr. Miguel Bona', '', undefined]);
  eq(printedClientFromDirectory({ name: 'Hotel Brisa', taxId: '131123456', phone: '809', email: 'a@b.do', address: 'Calle 1' }), { name: 'Hotel Brisa', attention: '', taxId: '131123456', phone: '809', email: 'a@b.do', address: 'Calle 1', role: 'cliente' });
  // Cambio de moneda: precios y descuentos fijos se convierten; porcentajes intactos; USD→DOP→USD exacto con tasa ≥ 1.
  const priced: QuotationContent = frozen({ ...base, items: [
    { id: 'a', kind: 'item', description: 'A', quantity: 250, unit: 'pies', unitPriceCents: 3920, discountPct: 0, taxable: true }, { id: 'b', kind: 'detail', description: 'B', quantity: 0, unit: '', unitPriceCents: 0, discountPct: 0, taxable: false },
    { id: 'c', kind: 'item', description: 'C', quantity: 1, unit: 'UD', unitPriceCents: 600000, discountPct: 10, taxable: true }],
  discounts: [{ id: 'd1', label: 'Fijo', type: 'fixed', value: 120000 }, { id: 'd2', label: 'Pct', type: 'percentage', value: 5 }] });
  const usd = valid(changeCurrency(priced, 'USD'), 'a USD');
  eq([usd.currency, usd.exchangeRate, usd.items.map((l) => l.unitPriceCents), usd.items[2].discountPct, usd.discounts.map((d) => d.value)], ['USD', 60, [65, 0, 10000], 10, [2000, 5]]);
  assert.equal(changeCurrency(priced, 'DOP'), priced, 'misma moneda: sin cambios');
  const back = valid(changeCurrency(usd, 'DOP'), 'de vuelta');
  eq(back.items.map((l) => l.unitPriceCents), [3900, 0, 600000], 'DOP→USD→DOP pierde lo que no cabe en centavos de dólar');
  for (const [i, l] of back.items.entries()) assert.ok(Math.abs(l.unitPriceCents - priced.items[i].unitPriceCents) <= 30, 'error acotado a media tasa');
  const usdBase: QuotationContent = { ...priced, currency: 'USD', exchangeRate: 58.75, items: priced.items.map((l) => ({ ...l, unitPriceCents: l.kind === 'item' ? 6533 + l.quantity : 0 })) };
  eq(changeCurrency(changeCurrency(usdBase, 'DOP'), 'USD').items, usdBase.items, 'USD→DOP→USD exacto');
  const rate = valid(setExchangeRate(priced, 62.5), 'tasa');
  eq([rate.exchangeRate, rate.items, rate.discounts], [62.5, priced.items, priced.discounts], 'la tasa no toca importes');
  assert.ok(!validateQuotationContent(setExchangeRate(priced, 0.5)).ok);
  eq([Object.keys(contentPatch(priced, rate)), Object.keys(contentPatch(priced, usd)).sort(), contentPatch(priced, priced)], [['exchangeRate'], ['currency', 'discounts', 'items'], {}]);
  table(parseDecimalInput, [['39.20', 39.2], [' 6,000.00 ', 6000], ['RD$ 1,234.5', 1234.5], ['-5', -5], ['', null], ['abc', null], ['1.2.3', null], ['12,5', null]], 'decimal');
});

await section('estado de los campos del editor', () => {
  const run = (state: FieldDraftState, ...events: FieldDraftEvent[]) => events.reduce(fieldDraftReducer, state);
  // Emitida → clic en «Precio unit.» → «Reabrir» → cambio a USD → Tab: nada se confirma sin modificar.
  let s = run(initialFieldDraft(formatAmount(98000), true), { type: 'focus' }, { type: 'input', text: '1' }, { type: 'blur' });
  eq([s.draft, pendingCommit(s)], ['980.00', null], 'en solo lectura no se edita ni confirma');
  s = run(s, { type: 'focus' }, { type: 'stored', display: '980.00', readOnly: false }, { type: 'stored', display: formatAmount(1633), readOnly: false });
  assert.equal(s.draft, '16.33', 'el campo muestra lo guardado');
  s = run(s, { type: 'blur' }, { type: 'focus' });
  assert.equal(pendingCommit(s), null, 'pasar con Tab no escribe');
  eq(pick(run(s, { type: 'blur' }), 'focused', 'draft'), { focused: false, draft: '16.33' });
  const t = run(initialFieldDraft('980.00', false), { type: 'focus' }, { type: 'stored', display: '16.33', readOnly: false });
  eq([t.draft, pendingCommit(t)], ['16.33', null], 'lo guardado cambia con foco y sin edición');
  let u = run(initialFieldDraft('980.00', false), { type: 'focus' }, { type: 'input', text: '12' }, { type: 'stored', display: '16.33', readOnly: false });
  eq([u.draft, pendingCommit(u)], ['12', '12'], 'con edición se conserva lo tecleado');
  u = run(u, { type: 'stored', display: '16.33', readOnly: true });
  eq([u.draft, pendingCommit(u)], ['16.33', null], 'salvo que pase a solo lectura');
  const rate = formatExchangeRate(58.123456);
  assert.equal(rate, '58.1235');
  assert.equal(pendingCommit(run(initialFieldDraft(rate, false), { type: 'focus' }, { type: 'blur' })), null, 'mirar no reescribe la tasa');
  assert.equal(pendingCommit(run(initialFieldDraft(rate, false), { type: 'focus' }, { type: 'input', text: '58.12' }, { type: 'input', text: '58.1235' })), null, 'teclear lo mismo no escribe');
  let v = run(initialFieldDraft('1', false), { type: 'focus' }, { type: 'input', text: '-3' }, { type: 'blur' }, { type: 'result', error: 'La cantidad es inválida' });
  eq(pick(v, 'draft', 'error'), { draft: '-3', error: 'La cantidad es inválida' });
  v = run(v, { type: 'stored', display: '2', readOnly: false });
  assert.equal(v.draft, '-3', 'lo rechazado sigue a la vista');
  eq(pick(run(v, { type: 'escape' }), 'draft', 'error'), { draft: '2', error: null });
  eq(pick(run(initialFieldDraft('1', false), { type: 'input', text: '5' }, { type: 'result', error: null }, { type: 'stored', display: '5', readOnly: false }), 'draft', 'dirty'), { draft: '5', dirty: false });
});

await section('línea desde el catálogo de equipos', () => {
  const item = (extra: Partial<SolarEquipmentItem>): SolarEquipmentItem => ({ id: 'eq-bat', type: 'battery', brand: 'QA', modelSeries: 'B16', displayName: 'Batería QA 16 kWh', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', ...extra });
  const offer = (id: string, priceUSD: number, extra = {}) => ({ id, supplierName: `Proveedor ${id}`, priceUSD, updatedAt: '2026-01-01T00:00:00Z', ...extra });
  const generic = { priceUSD: 80, observedAt: '2026-10-01T00:00:00.000Z', observationId: 'po-00000000-0000-4000-8000-000000000001' };
  const dop = { currency: 'DOP' as const, exchangeRate: 60, saleMarginMultiplier: 1.25 };
  const newId = () => 'line-1';
  const cents = (it: SolarEquipmentItem, ctx: Parameters<typeof catalogQuotationLine>[1] = dop) => catalogQuotationLine(it, ctx, newId).line.unitPriceCents;
  // Oferta utilizable más barata, con margen y a pesos con la tasa del documento.
  const supplied = catalogQuotationLine(item({ supplierPrices: [offer('a', 120), offer('b', 100)] }), { ...dop, genericPrice: generic }, newId);
  eq(pick(supplied, 'priceSource', 'supplierName', 'notice'), { priceSource: 'supplier', supplierName: 'Proveedor b', notice: null });
  eq({ ...supplied.line }, { id: 'line-1', kind: 'item', description: 'Batería QA 16 kWh', quantity: 1, unit: 'UD', unitPriceCents: 750000, discountPct: 0, taxable: true, catalogItemId: 'eq-bat' }, '100 × 1.25 × 60');
  assert.equal(cents(item({ supplierPrices: [offer('a', 120), offer('b', 100)], preferredSupplierId: 'a' })), 900000, 'la preferida gana');
  // Una agotada no cuenta: precio genérico con el mismo margen, señalado; sin ninguno, 0 y se indica.
  const soldOut = catalogQuotationLine(item({ supplierPrices: [offer('a', 50, { stockStatus: 'out_of_stock' })] }), { ...dop, genericPrice: generic }, newId);
  eq([soldOut.priceSource, soldOut.line.unitPriceCents, soldOut.notice, CATALOG_PRICE_NOTICES.generic], ['generic', 600000, CATALOG_PRICE_NOTICES.generic, 'precio genérico, sin proveedor']);
  const none = catalogQuotationLine(item({}), dop, newId);
  eq([none.priceSource, none.line.unitPriceCents, none.notice], ['none', 0, CATALOG_PRICE_NOTICES.none]);
  eq([cents(item({ supplierPrices: [offer('a', 100)] }), { ...dop, currency: 'USD' }), cents(item({ supplierPrices: [offer('a', 100)] }), { ...dop, exchangeRate: 58.5 })], [12500, 731250], 'USD sin conversión; otra tasa');
  eq((['panel', 'inverter', 'battery'] as const).map((type) => catalogQuotationLine(item({ type }), dop, newId).line.taxable), [false, false, true], 'paneles e inversores sin ITBIS');
  eq([catalogItemDescription(item({ displayName: '  Módulos JAM 550 W ' })), catalogItemDescription(item({ displayName: '' })), catalogItemDescription(item({ displayName: 'x'.repeat(600) })).length],
    ['Módulos JAM 550 W', 'QA B16', 500]);
  assert.ok(validateQuotationContent(emptyQuotationContent('2026-11-26', { exchangeRate: 60, items: [supplied.line, { ...none.line, id: 'line-2' }] })).ok);
  // Un solo redondeo desde el precio de origen.
  assert.equal(catalogSalePrice(item({ supplierPrices: [offer('a', 1234.567)] }), { currency: 'DOP', exchangeRate: 62.35, saleMarginMultiplier: 1.25 }).cents, Math.round(1234.567 * 1.25 * 62.35 * 100));
  // El margen es el de las propuestas automáticas con los ajustes del usuario.
  const doc = { currency: 'DOP' as const, exchangeRate: 60 };
  eq([automatedSaleMarginMultiplier({ defaultTargetMarginPct: 40 }), automatedSaleMarginMultiplier(undefined)], [1.4, 1 + DEFAULT_TARGET_MARGIN_PCT / 100]);
  const hundred = item({ supplierPrices: [offer('a', 100)] });
  eq([cents(hundred, quotationCatalogContext(doc, { defaultTargetMarginPct: 40 })), cents(hundred, quotationCatalogContext(doc, { defaultTargetMarginPct: 10 }))], [840000, 660000]);
  assert.equal(quotationCatalogContext(doc, { defaultTargetMarginPct: 40 }, generic).genericPrice, generic);
});

await section('paginación A4', () => {
  const sheetLine = (n: number, description = `Ítem ${n}`, extra: Partial<QuotationLine> = {}): QuotationLine => ({ id: `l-${n}`, kind: 'item', description, quantity: 1, unit: 'UD', unitPriceCents: 1000, discountPct: 0, taxable: true, ...extra });
  const lines = (count: number, make = (i: number) => sheetLine(i + 1)) => Array.from({ length: count }, (_, i) => make(i));
  const doc = (items: QuotationLine[], extra: Partial<QuotationContent> = {}) => emptyQuotationContent('2026-11-26', { items, ...extra });
  const check = (pages: SheetPage[], items: QuotationLine[], label: string) => {
    assert.ok(pages.length >= 1, `${label}: al menos una página`);
    eq(pages.flatMap((p) => p.rows.map((r) => r.line.id)), items.map((l) => l.id), `${label}: todas las líneas, en orden y una vez`);
    eq(pages.map((p) => p.closing), pages.map((_, i) => i === pages.length - 1), `${label}: totales y firmas solo en la última`);
    for (const [i, page] of pages.entries()) assert.ok(page.estimatedHeight <= page.capacity, `${label}: la página ${i + 1} cabe`);
    assert.ok(pages[0].capacity < SHEET_LAYOUT.usableHeight, `${label}: la primera página tiene menos capacidad`);
    return pages;
  };
  for (const count of [0, 1, 6]) assert.equal(check(paginateQuotation(doc(lines(count))), lines(count), `${count} líneas`).length, 1);
  const forty = lines(40), fortyPages = check(paginateQuotation(doc(forty)), forty, '40 líneas');
  assert.ok(fortyPages.length >= 2 && fortyPages[0].rows.length < fortyPages[1].rows.length, 'primera página de menor capacidad');
  const twoHundred = lines(200), twoHundredPages = check(paginateQuotation(doc(twoHundred)), twoHundred, '200 líneas');
  assert.ok(twoHundredPages.length > fortyPages.length);
  // Solo las líneas con precio llevan número, correlativo entre páginas.
  eq(paginateQuotation(doc([sheetLine(1), sheetLine(2, 'Detalle', { kind: 'detail', unitPriceCents: 0, taxable: false }), sheetLine(3)]))[0].rows.map((r) => r.number), [1, null, 2]);
  eq(twoHundredPages.flatMap((p) => p.rows.map((r) => r.number)), twoHundred.map((_, i) => i + 1));
  const long = 'Suministro e instalación de canalización EMT de 3/4 con accesorios, soportería y cableado THHN '.repeat(5).slice(0, 500);
  assert.ok(estimateLineHeight(sheetLine(1, long)) > estimateLineHeight(sheetLine(1)) * 3);
  assert.ok(estimateLineHeight(sheetLine(1, 'a\nb\nc')) > estimateLineHeight(sheetLine(1)), 'los saltos de línea cuentan');
  const longItems = lines(40, (i) => sheetLine(i + 1, long));
  assert.ok(check(paginateQuotation(doc(longItems)), longItems, '40 largas').length > fortyPages.length);
  // Si las últimas filas llenan la página, totales y firmas pasan a una nueva.
  let fill = 1;
  while (paginateQuotation(doc(lines(fill))).length === 1) fill++;
  assert.equal(check(paginateQuotation(doc(lines(fill))), lines(fill), 'desborde de cierre').length, 2);
  // Notas y condiciones extensas fluyen por párrafos.
  const notes = Array.from({ length: 120 }, (_, i) => `Nota ${i + 1}: condición de garantía y alcance del suministro.`).join('\n');
  const verbose = check(paginateQuotation(doc(forty, { notes, paymentTerms: 'Pago del 70% con la orden y 30% al concluir. '.repeat(40).slice(0, 2000), projectLabel: 'Planta' })), forty, 'notas largas');
  assert.equal(verbose.flatMap((p) => p.texts.filter((t) => t.section === 'notes').map((t) => t.text)).join('\n'), notes, 'las notas se reparten sin perder texto');
  assert.ok(verbose.some((p) => p.texts.some((t) => t.section === 'notes' && t.continued)) && verbose[0].termsBeside === false, 'continúan; condiciones largas no van junto a los totales');
  const short = paginateQuotation(doc(forty, { paymentTerms: 'Pago del 70% con la orden y 30% al concluir.', projectLabel: 'Planta' }));
  assert.ok(short.at(-1)!.termsBeside && short.every((p) => p.texts.every((t) => t.section === 'notes')), 'condiciones cortas junto a los totales');
  const bigClient = check(paginateQuotation(doc(forty, { client: { name: 'Cliente', attention: '', taxId: '', phone: '', email: '', address: 'Dirección extensa '.repeat(27) } })), forty, 'cliente largo');
  assert.ok(bigClient[0].capacity < fortyPages[0].capacity);
  // Cada fila mide lo que su celda más alta (26 px de relleno + 19 por renglón).
  const metrosLine = (n: number) => sheetLine(n, 'Cable', { unit: 'METROS', quantity: 1250.5 });
  eq([estimateLineHeight(sheetLine(1, 'Cable')), estimateLineHeight(metrosLine(1)), estimateLineHeight(sheetLine(1, 'Equipo', { unitPriceCents: 99999999999, quantity: 9 })), estimateLineHeight(sheetLine(1, 'Cable', { discountPct: 5 }))],
    [45, 64, 64, 45 + 17], 'un renglón; «1,250.5 METROS» e importes largos en dos; «Desc. N%» suma uno');
  const metros = lines(40, (i) => metrosLine(i + 1));
  eq(check(paginateQuotation(doc(metros)), metros, '40 METROS').map((p) => p.rows.length), [12, 15, 13, 0]);
  // Descuentos globales: un renglón por etiqueta (acortada con «…»), 29 px por fila.
  assert.equal(estimateTotalsHeight(doc([sheetLine(1)])), 2 * 29 + 26 + 27);
  const longLabel = 'Descuento por pronto pago y volumen '.repeat(8).slice(0, 255);
  const twenty = doc([sheetLine(1)], { discounts: Array.from({ length: 20 }, (_, i) => ({ id: `d${i}`, label: longLabel, type: 'fixed' as const, value: 1 })) });
  assert.equal(estimateTotalsHeight(twenty), 22 * 29 + 26 + 27);
  assert.equal(check(paginateQuotation(twenty), twenty.items, '20 descuentos').length, 2);
  const shortened = sheetFit.discount(longLabel, '-0.01');
  assert.ok(shortened.endsWith('…') && shortened.length < longLabel.length);
  const longName = 'Ingeniería y Soluciones Fotovoltaicas Integrales del Caribe '.repeat(5).slice(0, 255);
  for (const [label, content] of [
    ['vendedor largo', doc(forty, { seller: longName })], ['emisor largo sin logo', doc(forty, { issuer: { name: longName, taxId: '', address: '', phone: '', email: '', website: 'w'.repeat(255), logo: '' } })],
    ['De/Para enormes', doc(forty, { client: { name: longName, attention: longName, taxId: '', phone: '', email: 'e'.repeat(255), address: 'CALLE PRINCIPAL '.repeat(40).slice(0, 500) } })],
    ['descripciones sin espacios', doc(lines(12, (i) => sheetLine(i + 1, 'W'.repeat(500))))], ['notas sin espacios', doc([sheetLine(1)], { notes: 'W'.repeat(4000), paymentTerms: 'X'.repeat(2000) })],
  ] as const) check(paginateQuotation(content), content.items, label);
  assert.ok(sheetFit.meta(longName).endsWith('…'), 'el vendedor se acorta a dos renglones');
  assert.equal(fitToWidth('Electsun SRL', 40), 'Electsun SRL');
  const cut = fitToWidth('x'.repeat(300), 20);
  assert.ok(cut.endsWith('…') && textWidthEm(cut) <= 20);
  assert.ok(textWidthEm(sheetFit.footer(`${longName} · ${'w'.repeat(255)}`, 'COT-2026-0001 · Página 1 de 1')) * 10.5 < SHEET_LAYOUT.contentWidth, 'el pie cabe en un renglón');
  const pieces = splitParagraph('palabra '.repeat(3000).trim(), 10, 57);
  assert.ok(pieces.length > 1 && pieces.join(' ') === 'palabra '.repeat(3000).trim());
  // Notas compactas: un renglón vacío es una separación corta, no un renglón entero.
  eq([estimateTextParagraph(''), estimateTextParagraph('   '), estimateTextParagraph('Garantías:')], [SHEET_LAYOUT.textGap, SHEET_LAYOUT.textGap, SHEET_LAYOUT.textLine]);
  assert.ok(SHEET_LAYOUT.textGap < SHEET_LAYOUT.textLine);
  // Caso real (COT-2026-0006, 2.21.0): 4 ítems, notas de garantías y servicios, condiciones y proyecto junto a los
  // totales, firma con sello. Antes salía en dos páginas con un tercio de la primera en blanco; cabe en una con
  // cualquier disposición, con o sin firma impresa.
  const realLine = (n: number, description: string, quantity: number, unitPriceCents: number): QuotationLine => ({ id: `r-${n}`, kind: 'item', description, quantity, unit: 'UD', unitPriceCents, discountPct: 0, taxable: false });
  const cot6 = doc([
    realLine(1, 'Módulos JinkoSolar Tiger Neo 78HL4-BDV (635W)', 10, 13770), realLine(2, 'Inversor LuxpowerTek SNA 12K (12.0Kw)', 1, 243000), realLine(3, 'Batería HinaESS Hi-5 (5.12kWh)', 2, 127440),
    realLine(4, 'Instalación y Accesorios (Estructura de montaje, cableado, fusibles, registros, protecciones, conexión AC-DC, desconectivo, etc.).', 1, 171964),
  ], {
    currency: 'USD', seller: 'Mayler Capellan',
    notes: 'Garantías:\n• Paneles Solares: 25 Años de Producción Lineal\n• Inversor: 3 Años de Fábrica\n• Batería: 5 Años de Fábrica\n• Mano de Obra y Soporte: 1 Año en Instalación y Soporte Técnico\n\nServicios incluidos: Permisos y Tramitación ante CNE y Distribuidora, Medición Neta, Planos Eléctricos, Instalación Certificada y Puesta en Marcha.\n\nEquipos exonerados de ITBIS según la Ley 57-07.',
    paymentTerms: 'Precios sujetos a disponibilidad de inventario. Cotización válida por 7 días laborables.', projectLabel: 'Sistema fotovoltaico 6.35 kWp con 10.24 kWh de baterías',
    issuer: { name: 'Electsun S.R.L.', taxId: '', address: 'Calle Ercilla Pepín #1, Plaza Toledo | Local 307 | Arroyo Manzano | Santo Domingo, RD', phone: '+1 (809) 378-6590', email: 'info@electsun.com.do', website: 'electsun.net', logo: 'data:image/png;base64,AAAA' },
    client: { name: 'Constructora Cedano Melo', attention: 'Kery Cedano.', taxId: '', phone: '829-721-5645', email: '', address: 'Residencial La Antigua, Residencial MC I, Calle 4ª' },
  });
  for (const layout of ['clasica', 'banda', 'minimal'] as const) for (const signature of [null, { name: 'Mayler Capellan', role: 'Ventas' }]) {
    const pages = check(paginateQuotation({ ...cot6, design: { ...cot6.design, layout }, signature }), cot6.items, `COT-2026-0006 ${layout}`);
    eq([pages.length, pages[0].texts.map((t) => t.section), pages[0].termsBeside], [1, ['notes'], true], `COT-2026-0006 ${layout}${signature ? ' con firma' : ''}: una sola página`);
  }
  // Con muchas más notas pasa a dos páginas, pero solo porque el cierre ya no cabía: la primera queda llena.
  const longer = { ...cot6, notes: `${cot6.notes}\n${Array.from({ length: 12 }, (_, i) => `• Condición adicional ${i + 1} del suministro y la instalación.`).join('\n')}` };
  const twoPages = check(paginateQuotation(longer), longer.items, 'COT-2026-0006 con más notas');
  assert.equal(twoPages.length, 2);
  assert.ok(twoPages[0].capacity - twoPages[0].estimatedHeight < estimateClosingHeight(longer, twoPages[1].termsBeside), 'el cierre pasa a la segunda solo si no cabía en la primera');
  // Sin disposición conocida se estima la cabecera más alta.
  assert.ok(estimateFirstHeader({ ...cot6, design: undefined }) >= Math.max(...(['clasica', 'banda', 'minimal'] as const).map((layout) => estimateFirstHeader({ ...cot6, design: { layout } }))));
});

await section('biblioteca: firmas de archivo, plantillas, firmas y sellos', () => {
  const SVG_AS_PNG = `data:image/png;base64,${Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>').toString('base64')}`;
  const HTML_AS_JPEG = `data:image/jpeg;base64,${Buffer.from('<!doctype html><html><body>hola</body></html>').toString('base64')}`;
  const PDF_AS_PNG = `data:image/png;base64,${Buffer.from('%PDF-1.7\n%âãÏÓ\n').toString('base64')}`;
  const SVG = 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=';
  const REF = `asset:sha256:${'c'.repeat(64)}`;
  table(sniffDocumentFileType, [[Buffer.from('%PDF-1.4'), 'application/pdf'], [Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]), 'image/png'], [Buffer.from([0xff, 0xd8, 0xff, 0xe0]), 'image/jpeg'],
    [Buffer.from('RIFF\0\0\0\0WEBPVP8 '), 'image/webp'], [Buffer.from('RIFF\0\0\0\0WAVEfmt '), null], [Buffer.from('<svg'), null], [Buffer.from('<!doctype html>'), null], [[] as never, null]]);
  eq([decodeBase64Head(Buffer.from('hola mundo').toString('base64'), 4), decodeBase64Head('**')], [[...Buffer.from('hola')], []]);
  eq([parseDataUrl('data:image/png;base64,abc')?.base64, parseDataUrl('data:image/png,iVBORw0K'), parseDataUrl(PNG)?.actual, parseDataUrl(PNG)?.byteLength],
    [undefined, null, 'image/png', Buffer.from(PNG.split(',')[1], 'base64').length], 'longitud inválida; sin base64');
  assert.equal(checkDocumentDataUrl(PNG, { maxBytes: 1000 }).ok, true);
  for (const disguised of [SVG_AS_PNG, HTML_AS_JPEG, PDF_AS_PNG, SVG]) eq(checkDocumentDataUrl(disguised, { maxBytes: 1e6 }), { ok: false, reason: 'type' });
  eq([checkDocumentDataUrl(PNG, { maxBytes: 10 }), checkDocumentDataUrl('texto', { maxBytes: 10 })], [{ ok: false, reason: 'size' }, { ok: false, reason: 'format' }]);
  const pdfUrl = `data:application/pdf;base64,${Buffer.from('%PDF-1.7 contenido').toString('base64')}`;
  eq([checkDocumentDataUrl(pdfUrl, { maxBytes: 1e6 }).ok, checkDocumentDataUrl(pdfUrl, { maxBytes: 1e6, allowed: ['image/png'] })], [true, { ok: false, reason: 'type' }]);
  // Normalizar al tipo real: un JPEG declarado PNG pasa a image/jpeg; lo que no es una imagen admitida, null.
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]).toString('base64');
  eq([normalizeDocumentDataUrl(`data:image/png;base64,${jpeg}`), normalizeDocumentDataUrl(PNG), normalizeDocumentDataUrl(SVG_AS_PNG), normalizeDocumentDataUrl(PDF_AS_PNG),
    normalizeDocumentDataUrl(PDF_AS_PNG, ['application/pdf']), normalizeDocumentDataUrl('texto')], [`data:image/jpeg;base64,${jpeg}`, PNG, null, null, PDF_AS_PNG.replace('image/png', 'application/pdf'), null]);

  const template = validateQuotationTemplate({ name: '  Electsun clásica ', description: 'Barra verde', design: { layout: 'banda', accent: '#1F3FB4', typography: 'serif', showSignature: false, showStamp: true, templateId: 'x' },
    notes: ' Precios sujetos a cambio. ', paymentTerms: '50% de avance', validityDays: 15, isDefault: true, extra: 'descartada' });
  assert.ok(template.ok);
  eq(template.value, { name: 'Electsun clásica', description: 'Barra verde', design: { layout: 'banda', accent: '#1f3fb4', typography: 'serif', showSignature: false, showStamp: true },
    notes: 'Precios sujetos a cambio.', paymentTerms: '50% de avance', validityDays: 15, isDefault: true });
  eq(validateQuotationTemplate(template.value), template, 'idempotente');
  const minimal = validateQuotationTemplate({ name: 'Mínima' });
  assert.ok(minimal.ok);
  eq(pick(minimal.value, 'design', 'validityDays', 'isDefault'), { design: { layout: 'clasica', accent: '#087b58', typography: 'sans', showSignature: true, showStamp: true }, validityDays: null, isDefault: false });
  const rejects = (validate: (raw: unknown) => { ok: boolean; error?: string }, rows: Array<[unknown, RegExp]>) => {
    for (const [raw, pattern] of rows) { const result = validate(raw); assert.equal(result.ok, false, JSON.stringify(raw).slice(0, 80)); assert.match(result.error!, pattern); }
  };
  rejects(validateQuotationTemplate as never, [[null, /Plantilla inválida/], [[], /Plantilla inválida/], [{ name: '   ' }, /nombre/], [{ name: 'x'.repeat(QUOTATION_LIBRARY_LIMITS.name + 1) }, /120/],
    [{ name: 'A', description: 'x'.repeat(256) }, /255/], [{ name: 'A', notes: 'x'.repeat(QUOTATION_LIMITS.notes + 1) }, /notas/], [{ name: 'A', paymentTerms: 'x'.repeat(QUOTATION_LIMITS.paymentTerms + 1) }, /condiciones/],
    [{ name: 'A', design: { layout: 'moderna' } }, /disposición/], [{ name: 'A', design: { accent: 'red' } }, /#rrggbb/], [{ name: 'A', validityDays: 0 }, /vigencia/], [{ name: 'A', validityDays: 366 }, /vigencia/],
    [{ name: 'A', validityDays: 1.5 }, /vigencia/], [{ name: 'A', isDefault: 'sí' }, /predeterminada/], [{ name: 'A\u0000' }, /texto válido/]]);
  eq(validateQuotationSignature({ kind: 'signature', name: ' Idali Candelario ', role: ' Ventas ', image: PNG, isDefault: true, extra: 1 }), { ok: true, value: { kind: 'signature', name: 'Idali Candelario', role: 'Ventas', image: PNG, isDefault: true } });
  eq(validateQuotationSignature({ kind: 'stamp', name: 'Sello Electsun', image: REF }), { ok: true, value: { kind: 'stamp', name: 'Sello Electsun', role: '', image: REF, isDefault: false } });
  const big = `data:image/png;base64,${Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(QUOTATION_LIBRARY_LIMITS.signatureImageBytes)]).toString('base64')}`;
  const sig = (over: Record<string, unknown>) => ({ kind: 'signature', name: 'A', image: PNG, ...over });
  rejects(validateQuotationSignature as never, [[sig({ kind: 'firma' }), /Tipo/], [sig({ name: '' }), /nombre/], [sig({ kind: 'stamp', name: '' }), /sello necesita un nombre/], [sig({ role: 'x'.repeat(121) }), /cargo/],
    [sig({ image: '' }), /necesitan una imagen/], [sig({ image: SVG }), /no es una imagen PNG/], [sig({ image: SVG_AS_PNG }), /no coincide/], [sig({ image: HTML_AS_JPEG }), /no coincide/],
    [sig({ image: PDF_AS_PNG }), /no coincide/], [sig({ image: 'https://example.invalid/firma.png' }), /PNG, JPEG o WebP/], [sig({ image: big }), /512 KB/]]);
  // Predeterminadas: la más reciente marcada; a igual fecha, por id.
  const meta = (id: string, updatedAt: string) => ({ id, version: 1, baseVersion: 1, createdById: '', createdBy: '', createdAt: updatedAt, updatedAt });
  const templates: QuotationTemplate[] = [{ ...minimal.value, ...meta('t-a', '2026-11-01T00:00:00Z'), isDefault: true }, { ...minimal.value, ...meta('t-b', '2026-11-03T00:00:00Z'), isDefault: true },
    { ...minimal.value, ...meta('t-c', '2026-11-05T00:00:00Z'), isDefault: false }];
  eq([defaultQuotationTemplate(templates)?.id, defaultQuotationTemplate([])], ['t-b', undefined]);
  const sigs = [{ kind: 'signature' as const, name: 'A', role: '', image: PNG, isDefault: true, ...meta('s-a', '2026-11-01T00:00:00Z') },
    { kind: 'stamp' as const, name: 'S', role: '', image: PNG, isDefault: true, ...meta('s-b', '2026-11-01T00:00:00Z') }, { kind: 'stamp' as const, name: 'S2', role: '', image: PNG, isDefault: true, ...meta('s-c', '2026-11-01T00:00:00Z') }];
  eq([defaultQuotationSignature(sigs, 'signature')?.id, defaultQuotationSignature(sigs, 'stamp')?.id], ['s-a', 's-b']);
  table(([date, days]: [string, number]) => addDaysIso(date, days), [[['2026-11-26', 15], '2026-12-11'], [['2026-12-31', 1], '2027-01-01'], [['2028-02-28', 1], '2028-02-29'], [['no-fecha', 3], 'no-fecha']]);
  // Aplicar a una cotización nueva: lo que ya trae el contenido gana sobre los textos de la plantilla.
  const chosen: QuotationTemplate = { ...template.value, ...meta('t-elect', '2026-11-01T00:00:00Z') };
  const fresh = applyTemplateToNewContent(emptyQuotationContent('2026-11-26'), chosen);
  eq(pick(fresh, 'design', 'notes', 'paymentTerms', 'validUntil'), { design: { layout: 'banda', accent: '#1f3fb4', typography: 'serif', showSignature: false, showStamp: true, templateId: 't-elect' },
    notes: 'Precios sujetos a cambio.', paymentTerms: '50% de avance', validUntil: '2026-12-11' });
  eq(pick(applyTemplateToNewContent(emptyQuotationContent('2026-11-26', { notes: 'Propias', validUntil: '2026-11-30' }), { ...chosen, validityDays: null }), 'notes', 'validUntil'), { notes: 'Propias', validUntil: '2026-11-30' });
  assert.equal(applyTemplateToNewContent(emptyQuotationContent('2026-11-26'), { ...chosen, validityDays: null }).validUntil, null);
  // «Guardar como plantilla»: diseño sin enlace, textos y vigencia en días (cero días no es vigencia).
  const saved = templateFromQuotation({ ...fresh }, 'Desde la cotización');
  eq(saved, { name: 'Desde la cotización', description: '', design: { layout: 'banda', accent: '#1f3fb4', typography: 'serif', showSignature: false, showStamp: true },
    notes: 'Precios sujetos a cambio.', paymentTerms: '50% de avance', validityDays: 15, isDefault: false });
  eq([templateFromQuotation({ ...fresh, validUntil: null }, 'x').validityDays, templateFromQuotation({ ...fresh, validUntil: '2026-11-26' }, 'x').validityDays], [null, null]);
  assert.ok(validateQuotationTemplate(saved).ok);
});

// Imágenes en línea de cotizaciones y biblioteca: se guardan una vez (`quotation-asset:sha256:`); una referencia del
// servidor nunca se expande al hidratar; la hidratación devuelve exactamente lo que había.
const sha = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
const image = (prefix: string, seed: number, size: number) => {
  const unit = `${prefix}${seed}${prefix === 'QT' ? 'y' : 'x'}`.padEnd(16, String.fromCharCode(70 + seed));
  return `data:image/png;base64,${unit.repeat(Math.ceil(size / unit.length)).slice(0, size)}`;
};
const occurrences = (text: string, needle: string) => text.split(needle).length - 1;
const persisted = (name: string) => {
  const backing = new Map<string, string>();
  const storage = { getItem: (k: string) => backing.get(k) ?? null, setItem: (k: string, v: string) => { backing.set(k, v); }, removeItem: (k: string) => { backing.delete(k); } };
  const setup = () => { const assets = createPersistedDocumentAssets({ hash: async (text) => sha(text) }); return { assets, storage: createDeferredJSONStorage<any>(() => storage, 5, assets) }; };
  return {
    backing, storage, setup,
    /** Escribe en línea, espera al hash y reescribe colapsado; devuelve el tamaño en línea, el blob y todo lo guardado. */
    async collapse(state: unknown) {
      const first = setup();
      first.storage.setItem(name, { state, version: 0 });
      first.storage.flush();
      const inline = backing.get(name)!;
      await first.assets.settled();
      first.storage.rewrite(name, { state, version: 0 });
      first.storage.flush();
      const blob = backing.get(name)!;
      return { inline, blob, everything: blob + (backing.get(`${name}-assets`) ?? ''), parsed: JSON.parse(blob).state };
    },
  };
};

await section('imágenes persistidas de cotizaciones', async () => {
  const LOGO = image('QT', 1, 60_000), THUMB = image('QT', 2, 60_000), serverRef = assetRef(sha(LOGO));
  const quotation = (id: string, logo = LOGO, thumb = THUMB) => ({ id, number: null, status: 'draft', notes: `Cotización ${id}`, issuer: { name: 'Emisor', taxId: '', address: '', phone: '', email: '', website: '', logo },
    attachments: [{ id: `${id}-a`, fileName: 'ficha.pdf', mode: 'related', origin: 'manual', thumbnailDataUrl: thumb }, { id: `${id}-b`, fileName: 'sin-miniatura.pdf', mode: 'related', origin: 'manual' }] });
  const quotations = [...Array.from({ length: 20 }, (_, i) => quotation(`q${i}`)), quotation('q-server', serverRef)];
  const state = { sidebarTheme: 'dark', quotations,
    quotationChanges: { q0: { revision: 'r', baseVersion: 1, base: { issuer: { logo: serverRef } }, serverQuotation: quotation('q0', serverRef, serverRef) } },
    quotationDeletionQueue: [{ id: 'q-gone', baseVersion: 1, quotation: quotation('q-gone') }], organizationWorkspaces: { 'https://otra.invalid|org': { quotations: quotations.slice(0, 5), quotationDeletionQueue: [] } } };
  const p = persisted('qa-quotation-assets');
  const { inline, blob, everything, parsed } = await p.collapse(state);
  assert.ok(occurrences(inline, LOGO) > 20, 'antes del hash las imágenes van en línea');
  eq([occurrences(blob, LOGO), occurrences(blob, THUMB), occurrences(everything, LOGO), occurrences(everything, THUMB)], [0, 0, 1, 1], 'cada imagen una sola vez, fuera del blob principal');
  const local = (img: string) => `quotation-asset:sha256:${sha(img)}`;
  eq([parsed.quotations[0].issuer.logo, parsed.quotations[20].issuer.logo, parsed.quotationDeletionQueue[0].quotation.attachments[0].thumbnailDataUrl,
    parsed.organizationWorkspaces['https://otra.invalid|org'].quotations[4].issuer.logo, state.quotations[0].issuer.logo], [local(LOGO), serverRef, local(THUMB), local(LOGO), LOGO], 'copias de borrado, espacios archivados; memoria intacta');
  const hydrated = p.setup().storage.getItem('qa-quotation-assets') as any;
  eq(hydrated.state, state, 'la hidratación devuelve las imágenes en línea y conserva las referencias');
  eq([hydrated.state.quotations[20].issuer.logo, hydrated.state.quotationChanges.q0.base.issuer.logo], [serverRef, serverRef]);
  // Una clave lateral que perdió una entrada no da imagen (nunca un valor inválido).
  p.storage.setItem('qa-quotation-assets-assets', JSON.stringify({ version: 1, assets: {} }));
  const damaged = p.setup().storage.getItem('qa-quotation-assets') as any;
  eq([damaged.state.quotations[0].issuer.logo, damaged.state.quotations[20].issuer.logo], ['', serverRef]);
});

await section('imágenes persistidas de la biblioteca y copias fijadas', async () => {
  const SIGNATURE = image('SG', 1, 300_000), STAMP = image('SG', 2, 300_000), serverRef = assetRef(sha(SIGNATURE));
  const signature = (id: string, img = SIGNATURE, kind = 'signature') => ({ id, kind, name: id, role: '', image: img, isDefault: false, version: 1, baseVersion: 1 });
  const library = { templates: { items: [{ id: 't1', name: 'Clásica' }], changes: {}, deletions: [], cursor: null },
    signatures: { items: [...Array.from({ length: 12 }, (_, i) => signature(`s${i}`)), signature('stamp', STAMP, 'stamp'), signature('from-server', serverRef)],
      changes: { s0: { revision: 'r', baseVersion: 1, server: signature('s0', serverRef) } }, deletions: [{ id: 'gone', baseVersion: 1, record: signature('gone') }], cursor: null } };
  const issued = { id: 'q1', status: 'issued', issuer: { name: 'E', taxId: '', address: '', phone: '', email: '', website: '', logo: '' }, attachments: [],
    design: { layout: 'clasica', accent: '#087b58', typography: 'sans', showSignature: true, showStamp: true, signature: { name: 'Idali', role: 'Ventas', image: SIGNATURE }, stampImage: STAMP } };
  const state = { sidebarTheme: 'dark', quotations: Array.from({ length: 10 }, (_, i) => ({ ...issued, id: `q${i}` })), quotationLibrary: library, organizationWorkspaces: { 'https://otra.invalid|org': { quotationLibrary: library } } };
  const p = persisted('qa-library-assets');
  const { inline, blob, everything, parsed } = await p.collapse(state);
  eq([occurrences(blob, SIGNATURE), occurrences(everything, SIGNATURE), occurrences(everything, STAMP)], [0, 1, 1], 'firma y sello una sola vez');
  assert.ok(everything.length < 2 * SIGNATURE.length + 200_000, `tamaño colapsado ${everything.length}`);
  assert.ok(inline.length > 20 * SIGNATURE.length, 'antes del hash todo iba en línea');
  const local = (img: string) => `quotation-asset:sha256:${sha(img)}`;
  const sigs = parsed.quotationLibrary.signatures;
  eq([sigs.items[0].image, sigs.items[13].image, sigs.deletions[0].record.image, parsed.quotations[0].design.signature.image, parsed.quotations[0].design.stampImage,
    parsed.organizationWorkspaces['https://otra.invalid|org'].quotationLibrary.signatures.items[1].image, state.quotationLibrary.signatures.items[0].image],
  [local(SIGNATURE), serverRef, local(SIGNATURE), local(SIGNATURE), local(STAMP), local(SIGNATURE), SIGNATURE]);
  const hydrated = p.setup().storage.getItem('qa-library-assets') as any;
  eq(hydrated.state, state, 'la hidratación devuelve exactamente las imágenes');
  eq([hydrated.state.quotationLibrary.signatures.items[13].image, hydrated.state.quotationLibrary.signatures.changes.s0.server.image], [serverRef, serverRef], 'ni la copia del conflicto se expande');
});

await section('shared/quotations es TypeScript puro', () => {
  const dir = path.join(process.cwd(), 'shared/quotations');
  const files = readdirSync(dir, { recursive: true, withFileTypes: false }).map(String).filter((file) => file.endsWith('.ts')).sort();
  assert(files.length >= 8, `se esperaban los módulos de cotizaciones, hay ${files.length}`);
  const importSpecifiers = (source: string): string[] => [/\b(?:import|export)\b[^'"`;]*?\bfrom\s*['"]([^'"]+)['"]/g, /\bimport\s*['"]([^'"]+)['"]/g, /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
    /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g].flatMap((pattern) => [...source.matchAll(pattern)].map((match) => match[1]));
  // `new Date(` solo se rechaza sin argumentos: `new Date(Date.UTC(...))` es determinista.
  const CLOCK_OR_RANDOM = /\bDate\.now\s*\(|\bnew\s+Date\s*\(\s*\)|\bcrypto\.|\bMath\.random\s*\(/;
  for (const file of files) {
    const source = readFileSync(path.join(dir, file), 'utf8');
    for (const specifier of importSpecifiers(source)) {
      assert(specifier.startsWith('./') || specifier.startsWith('../'), `${file}: importa un módulo ajeno a shared/ ("${specifier}")`);
      assert(specifier.endsWith('.js'), `${file}: el import relativo "${specifier}" debe terminar en .js`);
      const target = path.posix.normalize(path.posix.join('shared/quotations', path.posix.dirname(file.split(path.sep).join('/')), specifier));
      assert(target.startsWith('shared/'), `${file}: "${specifier}" sale de shared/ (${target})`);
    }
    assert(!source.includes('0.18'), `${file}: el literal 0.18 no va aquí; la tasa sale de ITBIS_RATE`);
    assert(!CLOCK_OR_RANDOM.test(source), `${file}: shared/quotations no lee relojes ni genera ids`);
  }
  assert(files.includes('sheetTexts.ts'), 'falta shared/quotations/sheetTexts.ts');
  const sheetTexts = readFileSync(path.join(dir, 'sheetTexts.ts'), 'utf8');
  assert(!/(?<![\d.])18(?![\d])/.test(sheetTexts) && sheetTexts.includes('ITBIS_RATE'), 'sheetTexts.ts deriva el porcentaje de ITBIS_RATE, no de un 18 escrito a mano');
  // Los detectores funcionan.
  eq(importSpecifiers(`import { a } from '../x.js';\nexport * from "./y.js";\nimport type { T } from 'node:fs';\nimport('z')`), ['../x.js', './y.js', 'node:fs', 'z']);
  for (const bad of ['const a = new Date();', 'return new Date()', 'x = new Date( );', 'Date.now()', 'const t = Date.now ();', 'Math.random()', 'crypto.randomUUID()']) assert(CLOCK_OR_RANDOM.test(bad), `debería detectar: ${bad}`);
  for (const allowed of ['const date = new Date(Date.UTC(year, month - 1, day));', 'new Date(value)', 'const randomize = 1;', 'nowDate']) assert(!CLOCK_OR_RANDOM.test(allowed), `no debería detectar: ${allowed}`);
});

await section('hoja A4 impresa', () => {
  const SEAL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const sheetLine = (n: number, description: string, quantity: number, unit: string, unitPriceCents: number): QuotationLine => ({ id: `l-${n}`, kind: 'item', description, quantity, unit, unitPriceCents, discountPct: 0, taxable: true });
  const reference: QuotationContent = emptyQuotationContent('2026-11-23', {
    exchangeRate: 60, validUntil: '2026-11-30', seller: 'Mayler Capellán', projectLabel: 'Alimentación de planta eléctrica', paymentTerms: 'Pago del 70% con la orden y 30% al concluir.',
    client: { name: 'Sr. Miguel Bona', attention: 'Sr. Miguel Bona', taxId: '', phone: '829-696-9863', email: '', address: '' },
    issuer: { name: 'M&A Electsun SRL', taxId: '1-32-04088-2', address: 'Calle Ercilia Pepín No. 1, Plaza Toledo', phone: '809-378-6590', email: 'info@electsun.com.do', website: 'electsun.com.do', logo: PNG },
    items: [sheetLine(1, 'Pies alambre 10.0 mm² negro para alimentación de planta', 250, 'pies', 3920), sheetLine(2, 'Breaker europeo 63 A / 2P', 1, 'UD', 98000), sheetLine(3, 'Breaker doble tiro de 100 A / 6P', 1, 'UD', 600000),
      sheetLine(4, 'Pies cable UTP cat. 5 blindado', 150, 'pies', 1200), sheetLine(5, 'Pies tubería LQT de 3/4 y accesorios', 50, 'pies', 6800), sheetLine(6, 'Mano de obra y gastos operativos', 1, 'UD', 850000)],
  });
  const render = (content: QuotationContent, number: string | null = 'COT-2026-0147', stampImage?: string) => renderToStaticMarkup(React.createElement(QuotationSheet, { quotation: { ...content, number }, stampImage }));
  const X = QUOTATION_SHEET_TEXTS;
  for (const layout of ['clasica', 'banda', 'minimal'] as const) for (const typography of ['sans', 'serif'] as const) for (const withLogo of [true, false]) for (const withStamp of [true, false]) {
    const label = `${layout}/${typography}/${withLogo ? 'logo' : 'sin logo'}/${withStamp ? 'sello' : 'sin sello'}`;
    const html = render({ ...reference, design: { ...reference.design, layout, typography }, issuer: { ...reference.issuer, logo: withLogo ? PNG : '' } }, 'COT-2026-0147', withStamp ? SEAL : undefined);
    for (const text of ['30,480.00', '5,486.40', '35,966.40', '9,800.00', '39.20', 'COT-2026-0147', X.title, X.itbis, 'Página 1 de 1', 'data-quotation-page="1"', 'Mayler Capellán', X.quotedBy, X.receivedBy,
      'Sr. Miguel Bona', 'M&amp;A Electsun SRL', 'Alimentación de planta eléctrica', 'Pago del 70% con la orden', 'width:850px', 'height:1202px']) assert.ok(html.includes(text), `${label}: contiene ${text}`);
    eq([html.includes(PNG), html.includes(SEAL)], [withLogo, withStamp], `${label}: logo y sello`);
    if (!withLogo) assert.ok(!html.includes('<img alt="Logo'), `${label}: sin imagen de logo`);
    if (typography === 'serif') assert.ok(html.includes('Georgia'), `${label}: títulos con serif`);
  }
  assert.ok(render({ ...reference, design: { ...reference.design, layout: 'banda', accent: '#1f3fb4' } }).includes('background:#1f3fb4'), 'banda pinta la cabecera con el acento');
  const unresolved = render({ ...reference, issuer: { ...reference.issuer, logo: `asset:sha256:${'a'.repeat(64)}` } });
  assert.ok(!unresolved.includes('asset:sha256:') && unresolved.includes('35,966.40'), 'una referencia sin resolver se omite sin romper el diseño');
  assert.ok(!render({ ...reference, design: { ...reference.design, showStamp: false } }, 'COT-2026-0147', SEAL).includes(SEAL), 'sin sello pedido no se pinta');
  assert.ok(render(reference, null).includes(X.draftNumber), 'sin número: «Borrador»');
  const withDetail = render({ ...reference, items: [...reference.items, { id: 'd', kind: 'detail', description: 'Incluye canalización y pruebas', quantity: 0, unit: '', unitPriceCents: 0, discountPct: 0, taxable: false }],
    discounts: [{ id: 'g', label: 'Pronto pago', type: 'fixed', value: 48000 }] });
  assert.ok(['Incluye canalización y pruebas', 'Pronto pago', '-480.00'].every((text) => withDetail.includes(text)));
  assert.ok(render({ ...reference, currency: 'USD' }).includes('US$'));
  const many = render({ ...reference, items: Array.from({ length: 60 }, (_, i) => sheetLine(i + 1, `Ítem ${i + 1}`, 1, 'UD', 1000)) });
  const pageCount = (many.match(/data-quotation-page="/g) ?? []).length;
  assert.ok(pageCount >= 2 && many.includes(`Página ${pageCount} de ${pageCount}`));
  eq([X.itbis, formatSheetDate('2026-11-23'), formatSheetDate(null), formatQuantity(250), formatQuantity(1234.5), formatQuantity(0.125)], ['ITBIS 18%', '23 nov 2026', X.noValidity, '250', '1,234.5', '0.125']);
  // Guarda html2canvas: nada de recortes de texto ni la tasa de ITBIS escrita a mano en la hoja.
  const sheetDir = path.join(process.cwd(), 'src/components/quotations/sheet');
  const files = readdirSync(sheetDir, { recursive: true }).map(String).filter((f) => /\.(ts|tsx|css)$/.test(f));
  assert.ok(files.length >= 1);
  const FORBIDDEN = [/\btruncate\b/, /overflow-hidden/, /line-clamp/, /overflow\s*:\s*['"]?hidden/, /text-overflow/, /0\.18/];
  for (const file of files) { const source = readFileSync(path.join(sheetDir, file), 'utf8'); for (const pattern of FORBIDDEN) assert.ok(!pattern.test(source), `${file}: ${pattern} no se admite en la hoja`); }
  for (const bad of ['className="truncate"', 'className="overflow-hidden"', 'line-clamp-2', "style={{ overflow: 'hidden' }}", 'rate = 0.18']) assert.ok(FORBIDDEN.some((p) => p.test(bad)), `debería detectar: ${bad}`);
  // Sello generado: sin sello importado, con RNC o logo del emisor; nunca con sello importado, interruptor apagado o sin RNC ni logo.
  const stamped = { ...reference, issuer: { ...reference.issuer, taxId: '1-32-04088-2', phone: '809-378-6590', logo: '' } };
  const generated = render(stamped);
  assert.ok(generated.includes('data-quotation-stamp="generated"') && generated.split('1-32-04088-2').length >= 3 && generated.split('809-378-6590').length >= 3, 'el sello repite RNC y teléfono');
  eq([render(stamped, 'COT-2026-0147', SEAL), render({ ...stamped, design: { ...stamped.design, showStamp: false } }), render({ ...stamped, issuer: { ...stamped.issuer, taxId: '', logo: '' } }),
    render({ ...stamped, issuer: { ...stamped.issuer, taxId: '', logo: PNG } })].map((html) => html.includes('data-quotation-stamp')), [false, false, false, true]);
  // Firmas en dos columnas: el sello (importado o generado) va en la de «Cotizado por», nunca entre las dos.
  for (const html of [render(reference, 'COT-2026-0147', SEAL), generated]) {
    const seal = html.indexOf('data-quotation-seal=""');
    assert.ok(seal > html.indexOf('data-quotation-signatures') && seal < html.indexOf(X.quotedBy) && html.indexOf(X.quotedBy) < html.indexOf(X.receivedBy), 'sello en la columna del emisor');
    assert.ok(html.includes('grid-template-columns:repeat(2, minmax(0, 1fr))'), 'dos columnas iguales');
  }
  assert.ok(!render({ ...reference, design: { ...reference.design, showStamp: false } }).includes('data-quotation-seal'), 'sin sello no queda hueco');
  // Los renglones del sello generado caben enteros en el aro: RNC con su etiqueta y un teléfono internacional.
  eq([sheetFit.stampLine('RNC 1-32-04088-2'), sheetFit.stampLine('+1 (809) 378-6590')], ['RNC 1-32-04088-2', '+1 (809) 378-6590']);
  assert.ok(sheetFit.stampLine(`RNC ${'9'.repeat(40)}`).endsWith('…'));
  // Notas: cada renglón vacío es una separación corta y el texto va en 11.5 px.
  const notesHtml = render({ ...reference, notes: 'Garantías:\n• Paneles\n\nLey 57-07' });
  const notesBlock = notesHtml.slice(notesHtml.indexOf('data-quotation-text="notes"'));
  assert.ok(notesBlock.includes('font-size:11.5px') && notesBlock.includes(`height:${SHEET_LAYOUT.textGap}px`) && ['Garantías:', '• Paneles', 'Ley 57-07'].every((t) => notesBlock.includes(`>${t}<`)));
});


await section('precio oculto por línea y «Total general»', () => {
  // Validación: `hidePrice` solo existe como `true` en las líneas con precio; nunca en las descriptivas.
  const raw = (items: unknown[]) => validateQuotationContent({ ...emptyQuotationContent('2026-12-16'), items });
  const valid = raw([line({ id: 'a', unitPriceCents: 1000, hidePrice: true }), line({ id: 'b', hidePrice: false } as never), { ...line({ id: 'c', kind: 'detail' }), hidePrice: true }, line({ id: 'd' })]);
  assert.ok(valid.ok);
  if (valid.ok) eq(valid.value.items.map((l) => ['hidePrice' in l, l.hidePrice]), [[true, true], [false, undefined], [false, undefined], [false, undefined]], 'true se guarda; false, ausente y detalle no llevan la clave');
  for (const bad of ['sí', 1, 'true', 0, {}]) assert.equal(raw([{ ...line({ id: 'x' }), hidePrice: bad }]).ok, false, `hidePrice ${JSON.stringify(bad)} se rechaza`);
  assert.equal(raw([{ ...line({ id: 'x' }), hidePrice: null }]).ok, true, 'null es ausente');
  // Ocultar no es quitar: los totales no cambian.
  const items = [line({ id: 'p1', unitPriceCents: 150_000, quantity: 4 }), line({ id: 'p2', unitPriceCents: 80_000, discountPct: 10 }), line({ id: 'p3', unitPriceCents: 25_000, taxable: false })];
  const discounts = [fixed('g', 5_000)];
  eq(T(totals(items.map((l) => ({ ...l, hidePrice: true })), discounts)), T(totals(items, discounts)), 'los totales ignoran hidePrice');
  // Edición pura: apagar quita la clave y una descriptiva nunca la lleva.
  const doc = emptyQuotationContent('2026-12-16', { items: [line({ id: 'e1', unitPriceCents: 100 })] });
  const hidden = updateLine(doc, 'e1', { hidePrice: true });
  eq([hidden.items[0].hidePrice, 'hidePrice' in updateLine(hidden, 'e1', { hidePrice: undefined }).items[0], 'hidePrice' in updateLine(hidden, 'e1', { hidePrice: false as never }).items[0],
    'hidePrice' in updateLine(hidden, 'e1', { kind: 'detail' }).items[0], duplicateLine(hidden, 'e1', () => 'e2').items[1].hidePrice], [true, false, false, false, true]);
  // Un cliente anterior (2.19.1) no conoce el campo: su cambio de estado sobre una bloqueada no lo pide como edición.
  const stored = { ...hidden, status: 'issued' as const };
  const older = { ...stored, items: stored.items.map(({ hidePrice: _unknown, ...rest }) => rest) };
  eq(withoutLocalOnlyMissingIn(stored, older).items, older.items, 'un cliente sin el campo solo cambia el estado');
  assert.equal(withoutLocalOnlyMissingIn(stored, stored), stored, 'sin campos que falten, lo mismo');
  eq(withoutLocalOnlyMissingIn(older, stored), older, 'añadirlo no es un campo que falte');
  // Paginación: una línea con precio oculto no imprime «Desc. N%».
  eq([estimateLineHeight(line({ description: 'Cable', discountPct: 5, hidePrice: true })), estimateLineHeight(line({ description: 'Cable', discountPct: 5 }))], [45, 45 + 17]);
  // Hoja: la línea oculta no imprime precio ni importe (dice «Incluido»), pero suma; al final, «Total general» destacado.
  const sheetItems: QuotationLine[] = [
    line({ id: 's1', description: 'Panel solar 620 W bifacial', quantity: 10, unitPriceCents: 1_234_500 }),
    line({ id: 's2', description: 'Inversor híbrido 10 kW', quantity: 1, unitPriceCents: 9_876_500, taxable: false }),
    line({ id: 's3', description: 'Estructura de aluminio y anclajes', quantity: 1, unitPriceCents: 4_321_700, discountPct: 10, hidePrice: true }),
    line({ id: 's4', description: 'Mano de obra e instalación', quantity: 1, unitPriceCents: 3_500_000 }),
  ];
  const sheet = emptyQuotationContent('2026-12-16', { items: sheetItems, discounts: [{ id: 'g', label: 'Pronto pago', type: 'fixed', value: 500_000 }] });
  const html = renderToStaticMarkup(React.createElement(QuotationSheet, { quotation: { ...sheet, number: 'COT-2026-0200' } }));
  const t = totals(sheetItems, sheet.discounts);
  const hiddenNet = t.lines[2].netCents;
  for (const secret of [formatAmount(4_321_700), formatAmount(hiddenNet)]) assert.ok(!html.includes(secret), `no imprime ${secret}`);
  assert.ok(!html.includes(`${QUOTATION_SHEET_TEXTS.lineDiscount} 10%`), 'ni su descuento de línea');
  assert.equal(html.split('data-price-hidden="true"').length - 1, 1, 'una sola fila oculta');
  assert.ok(html.includes(QUOTATION_SHEET_TEXTS.priceIncluded) && html.includes('Estructura de aluminio y anclajes'), 'la línea sigue con su descripción y «Incluido»');
  for (const shown of [formatAmount(1_234_500), formatAmount(t.subtotalCents), formatAmount(t.taxCents), formatAmount(t.totalCents), '-5,000.00']) assert.ok(html.includes(shown), `imprime ${shown}`);
  assert.equal(QUOTATION_SHEET_TEXTS.total, 'Total general');
  const grand = html.indexOf('data-quotation-grand-total');
  assert.ok(grand > html.indexOf(QUOTATION_SHEET_TEXTS.itbis) && html.indexOf(`${QUOTATION_SHEET_TEXTS.total} RD$`, grand) > grand && html.indexOf(formatAmount(t.totalCents), grand) > grand, '«Total general» va al final del desglose, con el total');
  // Totales: 29 px por fila y el total general en su banda (26 px de relleno y borde + 27 del importe).
  assert.equal(estimateTotalsHeight(emptyQuotationContent('2026-12-16', { items: [line()] })), 2 * 29 + 26 + 27);
});

done();
