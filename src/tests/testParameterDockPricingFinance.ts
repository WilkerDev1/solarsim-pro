import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { BENCHMARK_LEGACY_SPECS, BENCHMARK_PROJECT } from '../engine/referenceCase';
import { calculateFinancialSummary } from '../engine/financeEngine';
import type { CustomQuotationDiscount, CustomQuotationItem, FinancialParams, ProjectSimulation, LegacyProjectSpecs } from '../types';
import type { SolarEquipmentItem } from '../types/equipment';
import { PricingParamsSection } from '../components/simulator/sidebar/PricingParamsSection';
import { BestSupplierRow, buildGroupPrices, mainCatalogEquipment } from '../components/simulator/params/sections/pricing/groupPricing';
import { PriceSource } from '../components/simulator/params/sections/pricing/UnitPriceField';
import { FinancialsParamsSection } from '../components/simulator/sidebar/FinancialsParamsSection';
import { computeQuotationAdjustments } from '../components/simulator/params/logic/quotationAdjustments';
import { kwpPricePatch, wattPricePatch } from '../components/simulator/params/logic/pricingSync';
import {
  bestSupplierPricingPatch, displayedUnitPrice, manualUnitPricePatch,
} from '../components/simulator/params/sections/pricing/supplierPricing';
import {
  itbisPatch, itemItbisNote, itemWithMarginUSD, newCustomDiscount, newCustomItem, patchById, removeById,
} from '../components/simulator/params/sections/finance/quotationEdits';

const h = React.createElement;
const noop = () => {};
const render = (node: React.ReactElement) => renderToStaticMarkup(node);
const close = (actual: number, expected: number, message: string) =>
  assert(Math.abs(actual - expected) < 1e-6, `${message}: ${actual} !== ${expected}`);

// Propuesta heredada (solo espejo, sin grupos): el dock y el motor la leen por el módulo de equipos.
const base = { ...structuredClone(BENCHMARK_PROJECT), specs: { ...BENCHMARK_LEGACY_SPECS } };
const specsOf = (extra: Partial<LegacyProjectSpecs> = {}): LegacyProjectSpecs => ({ ...base.specs, ...extra });
const projectOf = (specs: Partial<LegacyProjectSpecs> = {}, financials: Partial<FinancialParams> = {}): ProjectSimulation =>
  ({ ...base, specs: specsOf(specs), financials: { ...base.financials, ...financials } });
const summaryOf = (p: ProjectSimulation) =>
  calculateFinancialSummary(p.client.province, p.specs, p.rates, p.financials, p.monthlyConsumption, p.client.customMonthlyHSP);

const sp = (id: string, supplierName: string, priceUSD: number) => ({ id, supplierName, priceUSD, updatedAt: '2026-10-01T00:00:00.000Z' });
const equipment = (type: 'panel' | 'inverter' | 'battery', displayName: string, supplierPrices: ReturnType<typeof sp>[]) =>
  ({ id: `cat-${type}`, type, displayName, brand: 'B', modelSeries: 'M', supplierPrices }) as unknown as SolarEquipmentItem;

// ── W ↔ kWp ────────────────────────────────────────────────────────────────────────────────
{
  const fromWatt = wattPricePatch(1.15);
  assert.equal(fromWatt.pricePerKWpUSD, 1150, '$/W escribe también $/kWp');
  const fromKwp = kwpPricePatch(1080);
  assert.equal(fromKwp.pricePerWattUSD, 1.08, '$/kWp escribe también $/W');
  const direct = projectOf({ pricingMode: 'direct_watt', ...fromWatt });
  const html = render(h(PricingParamsSection, { project: direct, summary: summaryOf(direct), updateSpecs: noop }));
  assert.match(html, /id="pd-price-w"[^>]*value="1.15"|value="1.15"[^>]*id="pd-price-w"/);
  assert.match(html, /id="pd-price-kwp"[^>]*value="1150"|value="1150"[^>]*id="pd-price-kwp"/);
  assert.match(html, /Destino del excedente/);
  assert.match(html, /aria-checked="true"[^>]*>Ganancia</, 'por defecto el excedente va a la ganancia');
  assert.doesNotMatch(html, /pd-dop-rate/, 'el modo Directo no muestra costos desglosados');
  const labor = projectOf({ pricingMode: 'direct_watt', directPriceSurplusTarget: 'labor', ...fromWatt });
  assert.match(render(h(PricingParamsSection, { project: labor, summary: summaryOf(labor), updateSpecs: noop })), /aria-checked="true"[^>]*>Mano de obra</);
}

// ── Modo Desglosado: margen y tasa ─────────────────────────────────────────────────────────
{
  const p = projectOf({ pricingMode: 'cost_matrix', saleMarginMultiplier: 1.25, dopExchangeRate: 60 });
  const html = render(h(PricingParamsSection, { project: p, summary: summaryOf(p), updateSpecs: noop }));
  assert.match(html, /Desglosado/);
  assert.match(html, /id="pd-dop-rate"/);
  assert.match(html, /% · 1\.25×/);
  assert.match(html, /aria-pressed="true"[^>]*>25</, 'el chip del margen actual está activo');
  assert.equal((html.match(/aria-pressed="true"[^>]*>(10|15|20|30|35)</g) || []).length, 0);
  for (const pct of [10, 15, 20, 25, 30, 35]) assert.match(html, new RegExp(`>${pct}</button>`));
  // F1 (Dock A): las vistas previas (costo, ganancia y venta por Wp, venta por kWp, total) pasaron al visor.
  for (const preview of [/Venta \/Wp/, /Costo \/Wp/, /Ganancia \/Wp/, /Venta \/kWp/, /Total de venta/]) assert.doesNotMatch(html, preview, `${preview}: ya no está en el dock`);
  // Los precios por equipo viven en «Equipos y precios»: aquí quedan tasa, mano de obra, margen y chips.
  assert.doesNotMatch(html, /pd-cost-(panel|inverter|battery)-|Mejor proveedor/, 'sin precios por equipo en la sección de margen');
  assert.ok(html.indexOf('pd-dop-rate') < html.indexOf('pd-cost-installation') && html.indexOf('pd-cost-installation') < html.indexOf('pd-margin'), 'orden: tasa, mano de obra, margen');
  assert.match(html, /\/kWp/, 'mano de obra en $/kWp');
  assert.doesNotMatch(html, /emerald|amber|blue-|isDark/, 'sin colores sueltos de Tailwind');
  const direct = projectOf({ pricingMode: 'direct_watt', ...wattPricePatch(1.2) });
  assert.doesNotMatch(render(h(PricingParamsSection, { project: direct, summary: summaryOf(direct), updateSpecs: noop })), /Total de venta|pd-cost-installation/, 'Directo: sin total ni mano de obra desglosada');
}

// ── «Mejor proveedor» ──────────────────────────────────────────────────────────────────────
{
  const specs = specsOf({ hasBattery: false, autoSupplierPricing: false, selectedSupplierInfo: undefined, panels: undefined, panelBrandModel: 'PANEL-T', panelPowerW: 600 });
  const panel = equipment('panel', 'P', [sp('p1', 'Caro', 110), sp('p2', 'Barato', 95), sp('p3', 'Empate', 95)]);
  const inverter = equipment('inverter', 'I', [sp('i1', 'Unico', 1400)]);
  const battery = equipment('battery', 'B', [sp('b1', 'Bat', 1800)]);
  const patch = bestSupplierPricingPatch(specs, { panel, inverter, battery });
  assert.equal(patch.autoSupplierPricing, true, 'activa el modo automático');
  assert.equal(patch.panels?.[0].unitPriceUSD, 95, 'elige el precio más bajo');
  assert.equal(patch.panels?.[0].selectedSupplierInfo?.supplierName, 'Barato', 'ante empate gana el primero');
  assert.equal(patch.panels?.[0].selectedSupplierInfo?.supplierPriceId, 'p2');
  assert.equal(patch.inverters?.[0].unitPriceUSD, 1400);
  assert.equal(patch.batteries, undefined, 'sin batería no se toca su grupo');
  assert.equal('selectedSupplierInfo' in patch, false, 'el proveedor vive en el grupo');

  const withBattery = bestSupplierPricingPatch({ ...specs, hasBattery: true }, { panel, inverter, battery });
  assert.equal(withBattery.batteries?.[0].unitPriceUSD, 1800);
  assert.equal(withBattery.batteries?.[0].selectedSupplierInfo?.supplierName, 'Bat');

  const keeps = bestSupplierPricingPatch(
    { ...specs, hasBattery: true, batteries: [{ id: 'b', brandModel: 'B', capacityKWh: 5, count: 1, selectedSupplierInfo: { supplierName: 'Previo', priceUSD: 1, supplierPriceId: 'x' } }] },
    { panel }
  );
  assert.equal(keeps.batteries, undefined, 'conserva el proveedor de lo que no se sincroniza');
  assert.equal(keeps.inverters, undefined);

  const none = bestSupplierPricingPatch(specs, { panel: equipment('panel', 'P', []) });
  assert.equal(none.panels, undefined, 'sin proveedores no cambia el precio');
  assert.equal(none.autoSupplierPricing, true);

  // El botón aparece solo si hay proveedores y refleja el modo automático.
  const catalog = [equipment('panel', 'PANEL-T', [sp('p1', 'A', 100), sp('p2', 'B', 90)])];
  const renderBest = (current: LegacyProjectSpecs, items: SolarEquipmentItem[]) =>
    render(h(BestSupplierRow, { specs: current, selected: mainCatalogEquipment(current, items), updateSpecs: noop }));
  assert.match(renderBest(specs, catalog), /aria-pressed="false"[^>]*>(<svg[^>]*>.*?<\/svg>)?Mejor proveedor/);
  assert.match(renderBest({ ...specs, autoSupplierPricing: true }, catalog), /aria-pressed="true"[^>]*>(<svg[^>]*>.*?<\/svg>)?Mejor proveedor/);
  assert.equal(renderBest(specs, []), '', 'sin proveedores no hay botón');
  const [panelPrice] = buildGroupPrices('panel', { specs, equipmentCatalog: catalog, openSupplierPriceModal: noop, updateSpecs: noop });
  assert.equal(panelPrice.suppliersLabel, '2 prov.');
  assert.match(render(h(PriceSource, panelPrice)), />2 prov\.</);
  assert.equal(buildGroupPrices('panel', { specs, equipmentCatalog: [equipment('panel', 'PANEL-T', [])], openSupplierPriceModal: noop, updateSpecs: noop })[0].suppliersLabel, '+ prov.', 'en el catálogo sin ofertas');
  assert.equal(buildGroupPrices('panel', { specs, equipmentCatalog: [], openSupplierPriceModal: noop, updateSpecs: noop })[0].suppliersLabel, undefined, 'fuera del catálogo: sin enlace de proveedores');
}

// ── Edición a mano desactiva el modo automático ────────────────────────────────────────────
{
  const specs = specsOf({ autoSupplierPricing: true, panels: undefined, inverters: undefined, hasBattery: false });
  const panel = manualUnitPricePatch(specs, 'panel', 0, 99);
  assert.equal(panel.autoSupplierPricing, false);
  assert.equal(panel.panels?.[0].unitPriceUSD, 99, 'el precio se escribe en el grupo');
  assert.equal('panelUnitPriceUSD' in panel, false, 'sin precio plano (espejo)');
  const inverter = manualUnitPricePatch(specs, 'inverter', 0, 1500);
  assert.equal(inverter.autoSupplierPricing, false);
  assert.equal(inverter.inverters?.[0].unitPriceUSD, 1500);

  const multi = specsOf({
    panels: [
      { id: 'a', brandModel: 'A', powerW: 500, count: 4, unitPriceUSD: 100 },
      { id: 'b', brandModel: 'B', powerW: 600, count: 2, unitPriceUSD: 120 },
    ],
  });
  const second = manualUnitPricePatch(multi, 'panel', 1, 130);
  assert.equal(second.panels?.[1].unitPriceUSD, 130);
  assert.equal(second.panels?.[0].unitPriceUSD, 100);
  assert.equal(second.autoSupplierPricing, false);

  const bat = manualUnitPricePatch(specsOf({ hasBattery: true, batteries: undefined }), 'battery', 0, 2100);
  assert.equal(bat.batteries?.[0].unitPriceUSD, 2100);
  assert.equal(bat.autoSupplierPricing, false);

  assert.equal(displayedUnitPrice(50), 50);
  assert.equal(displayedUnitPrice(undefined), undefined, 'un grupo sin precio no muestra uno de referencia');

  const html = render(h(PricingParamsSection, { project: projectOf({ pricingMode: 'cost_matrix', installationUnitPriceUSD: 185 }), summary: summaryOf(projectOf()), updateSpecs: noop }));
  assert.match(html, /id="pd-cost-installation"[^>]*value="185"|value="185"[^>]*id="pd-cost-installation"/);
  assert.match(html, /data-dock-anchor="pd-cost-installation"/, 'la mano de obra conserva su ancla');
}

// ── Precio genérico (ADR 0006 §5): etiqueta «Genérico» y edición a mano que lo vuelve manual ──
{
  const generic = { priceUSD: 88, observedAt: '2026-11-10T12:00:00.000Z', observationId: 'po-00000000-0000-4000-8000-000000000001' };
  const genericSpecs = (extra: Record<string, unknown> = {}) => specsOf({ hasBattery: false, panels: [{ id: 'g', brandModel: 'PANEL-G', powerW: 600, count: 10, unitPriceUSD: 88, priceSource: 'generic', genericPriceInfo: generic, ...extra }] as never });
  const costs = (specs: LegacyProjectSpecs, showGenericLabel = true) =>
    buildGroupPrices('panel', { specs, equipmentCatalog: [], openSupplierPriceModal: noop, updateSpecs: noop, showGenericLabel })
      .map((price) => render(h(PriceSource, price))).join('');
  const labeled = costs(genericSpecs());
  assert.match(labeled, />Genérico</, 'la fila muestra «Genérico»');
  assert.match(labeled, /no cambia el precio de esta propuesta/, 'el ⓘ explica que la copia no se reprecia');
  assert.doesNotMatch(costs(genericSpecs({ unitPriceUSD: 90 })), />Genérico</, 'con otro precio deja de ser genérico');
  assert.doesNotMatch(costs(genericSpecs({ selectedSupplierInfo: { supplierName: 'Alfa', priceUSD: 88 } })), />Genérico</, 'con proveedor asignado no se etiqueta');
  assert.doesNotMatch(costs(genericSpecs(), false), />Genérico</, 'sin sesión no hay etiqueta');

  const edited = manualUnitPricePatch(genericSpecs(), 'panel', 0, 91);
  assert.equal(edited.panels?.[0].unitPriceUSD, 91);
  assert.equal(edited.panels?.[0].priceSource, 'manual', 'editar a mano vuelve el precio manual');
  assert.equal(edited.panels?.[0].genericPriceInfo, undefined, 'y suelta la copia del genérico');
  const keystroke = manualUnitPricePatch(genericSpecs(), 'panel', 0, 9);
  assert.equal(keystroke.panels?.[0].unitPriceUSD, 9, 'cada tecla sigue escribiendo el precio (onValue)');

  const best = bestSupplierPricingPatch(genericSpecs(), { panel: equipment('panel', 'PANEL-G', [sp('x', 'Alfa', 80)]) });
  assert.equal(best.panels?.[0].priceSource, 'supplier', '«Mejor proveedor» marca la fuente');
  assert.equal(best.panels?.[0].genericPriceInfo, undefined);
}

// ── Cableado: precio de cada grupo (buildGroupPrices), «Mejor proveedor» (BestSupplierRow) y mano de obra ──
{
  const findProps = (node: unknown, pred: (props: Record<string, any>) => boolean, out: Record<string, any>[] = []): Record<string, any>[] => {
    if (Array.isArray(node)) node.forEach((n) => findProps(n, pred, out));
    else if (node && typeof node === 'object' && 'props' in node) {
      const props = (node as { props: Record<string, any> }).props;
      if (pred(props)) out.push(props);
      findProps(props.children, pred, out);
      findProps(props.hint, pred, out);
    }
    return out;
  };
  const calls: Partial<LegacyProjectSpecs>[] = [];
  const panel = equipment('panel', 'PANEL-T', [sp('p1', 'A', 100), sp('p2', 'B', 90)]);
  const specs = specsOf({ hasBattery: false, autoSupplierPricing: true, panels: undefined, panelBrandModel: 'PANEL-T', panelPowerW: 600 });
  const [row] = buildGroupPrices('panel', { specs, equipmentCatalog: [panel], openSupplierPriceModal: (item) => calls.push({ panelBrandModel: item.displayName }), updateSpecs: (p) => calls.push(p) });
  row.onChange(99);
  assert.equal(calls[0].autoSupplierPricing, false, 'editar a mano apaga el modo automático');
  assert.equal(calls[0].panels?.[0].unitPriceUSD, 99);
  assert.equal(row.suppliersLabel, '2 prov.');
  row.onOpenSuppliers!();
  assert.equal(calls[1].panelBrandModel, 'PANEL-T', 'N prov. abre el modal del equipo');
  const best = BestSupplierRow({ specs, selected: { panel }, updateSpecs: (p) => calls.push(p) });
  findProps(best, (props) => props.pressed !== undefined)[0].onClick();
  assert.equal(calls[2].panels?.[0].unitPriceUSD, 90, '«Mejor proveedor» aplica el precio más bajo');
  assert.equal(calls[2].autoSupplierPricing, true);
  const pricing = PricingParamsSection({ project: projectOf({ pricingMode: 'cost_matrix' }), summary: summaryOf(projectOf()), updateSpecs: (p) => calls.push(p) });
  findProps(pricing, (props) => props.id === 'pd-cost-installation')[0].onValue(185);
  assert.deepEqual(calls[3], { installationUnitPriceUSD: 185 }, 'mano de obra no toca el modo automático');
  // Sin batería incluida, las baterías no tienen precio (la tarjeta tampoco se dibuja).
  assert.deepEqual(buildGroupPrices('battery', { specs, equipmentCatalog: [], openSupplierPriceModal: noop, updateSpecs: noop }), []);
}

// ── Totales de descuentos e ITBIS ──────────────────────────────────────────────────────────
{
  const items: CustomQuotationItem[] = [
    { id: 'a', description: 'Exento', quantity: 2, unitPriceUSD: 100, exonerateITBIS: true },
    { id: 'b', description: 'Cobrado', quantity: 1, unitPriceUSD: 50, exonerateITBIS: false, applyMargin: false },
  ];
  const discounts: CustomQuotationDiscount[] = [
    { id: 'd1', description: 'Fijo', type: 'fixed', value: 250, target: 'general' },
    { id: 'd2', description: 'Porcentaje', type: 'percentage', value: 10, target: 'equipment' },
  ];
  const t = computeQuotationAdjustments(items, discounts, 5000);
  close(t.itemsSubtotalUSD, 250, 'subtotal de ítems');
  close(t.exoneratedITBISUSD, 36, 'ITBIS exonerado (200 × 18%)');
  close(t.chargedITBISUSD, 9, 'ITBIS cobrado (50 × 18%)');
  close(t.totalDiscountUSD, 750, 'descuentos: 250 fijo + 10% de 5000');
  close(t.equipmentDiscountUSD, 500, 'solo el de equipos reduce la base 57-07');
  close(t.finalPriceUSD, 4250, 'Lista → Final');
  close(computeQuotationAdjustments([], [{ ...discounts[0], value: 9999 }], 5000).finalPriceUSD, 0, 'el final nunca baja de cero');

  assert.deepEqual(itemItbisNote(items[0]), { exonerated: true, amountUSD: 36 });
  assert.equal(itemItbisNote(items[1]).exonerated, false);
  assert.deepEqual(itemWithMarginUSD(items[0], 1.25), { withMargin: true, amountUSD: 250 });
  assert.deepEqual(itemWithMarginUSD(items[1], 1.25), { withMargin: false, amountUSD: 50 });
  assert.deepEqual(itbisPatch(false), { exonerateITBIS: false, applyITBIS: false });

  const fresh = newCustomItem();
  assert.equal(fresh.quantity, 1);
  assert.equal(fresh.unit, 'UD');
  assert.equal(fresh.exonerateITBIS, true);
  assert.equal(fresh.applyMargin, true);
  assert.deepEqual({ ...newCustomDiscount(), id: '' }, { id: '', description: '', type: 'fixed', value: 0, target: 'general' });
  assert.notEqual(newCustomItem().id, newCustomItem().id);
  assert.deepEqual(patchById(items, 'a', { quantity: 5 }).map((i) => i.quantity), [5, 1]);
  assert.deepEqual(removeById(items, 'a').map((i) => i.id), ['b']);
}

// ── Finanzas: markup ───────────────────────────────────────────────────────────────────────
{
  const items: CustomQuotationItem[] = [
    { id: 'a', description: 'Estructura techo', quantity: 2, unitPriceUSD: 350, exonerateITBIS: true },
    { id: 'b', description: 'Permisología', quantity: 1, unitPriceUSD: 100, exonerateITBIS: false, applyMargin: false },
  ];
  const discounts: CustomQuotationDiscount[] = [
    { id: 'd1', description: 'Cierre', type: 'fixed', value: 250, target: 'general' },
    { id: 'd2', description: 'Equipos', type: 'percentage', value: 5, target: 'equipment' },
  ];
  const p = projectOf({}, { applyLey5707: true, applyITBISExemption: false, discountRatePct: 10, customItems: items, customDiscounts: discounts });
  const html = render(h(FinancialsParamsSection, { project: p, updateFinancials: noop }));
  assert.match(html, /aria-label="Aplicar Ley 57-07[^"]*"/);
  assert.match(html, /role="radio" aria-checked="true"[^>]*>Sí</);
  assert.match(html, /id="pd-discount-rate"/);
  assert.match(html, /value="Estructura techo"/);
  assert.match(html, /aria-label="Eliminar ítem 1"/);
  assert.match(html, /aria-pressed="true"[^>]*>(<svg.*?<\/svg>)?ITBIS exento/);
  assert.match(html, /aria-pressed="false"[^>]*>Con margen/);
  assert.match(html, /ITBIS cobrado al cliente/);
  assert.match(html, /ITBIS exonerado \(Ley 57-07\)/);
  assert.match(html, /aria-label="Agregar ítem"/);
  assert.match(html, /aria-label="Agregar descuento"/);
  assert.match(html, /Equipos \(DGII\)/);
  assert.match(html, /Lista <span[^>]*>\$/);
  assert.match(html, /Final <span/);
  assert.match(html, /role="tooltip"[^>]*>Reduce la base elegible del 40% ISR Ley 57-07/, 'el aviso de DGII va en un InfoTip');
  assert.doesNotMatch(html, /⚠️|✓|emerald|rose-|amber|isDark/, 'sin emojis ni colores sueltos');

  const empty = render(h(FinancialsParamsSection, { project: projectOf({}, { customItems: [], customDiscounts: [] }), updateFinancials: noop }));
  assert.match(empty, /Sin ítems extra\./);
  assert.match(empty, /Sin descuentos\./);
}

console.log('Parameter dock pricing and finance tests passed');
