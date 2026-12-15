// Suite consolidada «Parameter dock values». Cada sección es una suite original (su nombre) con todas sus comprobaciones; el kit
// restaura store, fetch y localStorage entre secciones.
import { section, suite } from './support/testKitB';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { buildCatalogSelectionUpdate } from '../components/simulator/params/logic/catalogSelection';
import * as dockDefaults from '../components/simulator/params/logic/dockDefaults';
import { computeLoadProfilePreview } from '../components/simulator/params/logic/loadProfilePreview';
import { kwpPricePatch, wattPricePatch, marginPctFromMultiplier, wholeMarginPctFromMultiplier } from '../components/simulator/params/logic/pricingSync';
import { computeQuotationAdjustments } from '../components/simulator/params/logic/quotationAdjustments';
import { displayPhone, displayQuoteNumber, duplicateMessage } from '../components/simulator/params/sections/client/clientLogic';
import { EquipmentGroupList } from '../components/simulator/params/sections/equipment/EquipmentGroupList';
import { itbisPatch, itemItbisNote, itemWithMarginUSD, newCustomDiscount, newCustomItem, patchById, removeById } from '../components/simulator/params/sections/finance/quotationEdits';
import { DirectPrice } from '../components/simulator/params/sections/pricing/DirectPrice';
import { BestSupplierRow, buildGroupPrices, mainCatalogEquipment } from '../components/simulator/params/sections/pricing/groupPricing';
import { bestSupplierPricingPatch, displayedUnitPrice, manualUnitPricePatch } from '../components/simulator/params/sections/pricing/supplierPricing';
import { PriceSource } from '../components/simulator/params/sections/pricing/UnitPriceField';
import { RatesFields } from '../components/simulator/params/sections/rates/RatesFields';
import { activeLoadPreset, daytimeSliderChange, exportFeeValue, isMatchingReference, loadProfileChange, planDistributorChange, planTariffChange, referenceRate, averageMonthlyConsumption } from '../components/simulator/params/sections/rates/ratesLogic';
import { BatteryEquipmentSection } from '../components/simulator/sidebar/BatteryEquipmentSection';
import { ClientParamsSection } from '../components/simulator/sidebar/ClientParamsSection';
import { EquipmentParamsSection } from '../components/simulator/sidebar/EquipmentParamsSection';
import { FinancialsParamsSection } from '../components/simulator/sidebar/FinancialsParamsSection';
import { PricingParamsSection } from '../components/simulator/sidebar/PricingParamsSection';
import { DEFAULT_RD_TARIFF_MATRIX, getReferenceEnergyRateUSD } from '../data/rdTariffs';
import { calculateFinancialSummary, calculateCostMatrixSummary } from '../engine/financeEngine';
import { BENCHMARK_LEGACY_SPECS, BENCHMARK_PROJECT } from '../engine/referenceCase';
import { getRecommendedLoadProfile } from '../engine/solarEngine';
import type { CustomQuotationDiscount, CustomQuotationItem, FinancialParams, ProjectSimulation, LegacyProjectSpecs } from '../types';
import type { SolarEquipmentItem } from '../types/equipment';
import { mapTariffCodeOnDistributorChange } from '../types/tariffs';
import { DEFAULT_UNIT_PRICE_USD } from '../utils/equipmentGroups';
import { getProjectBatteries } from '../utils/equipmentSpecsUtils';

const done = suite('Parameter dock values');

await section('ParameterDockPricingFinance', async () => {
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
});

await section('ParameterDockClientRates', async () => {
  const h = React.createElement;
  const noop = () => {};
  const render = (node: React.ReactElement) => renderToStaticMarkup(node);
  const makeProject = (over: { client?: object; rates?: object; specs?: object; id?: string } = {}) => ({
    id: over.id ?? 'p1',
    monthlyConsumption: [900, 900, 900],
    client: { name: 'Cliente', location: 'SD', province: 'Santo Domingo / Distrito Nacional', projectId: 'SP-1', quoteNumber: 'C-1', ...over.client },
    rates: { energyCostPerKWh: 0.22, distributor: 'EDESUR', tariffCode: 'BTS2', ...over.rates },
    specs: { panelCount: 10, panelPowerW: 500, systemLosses: 20, hasBattery: false, dopExchangeRate: 60, ...over.specs },
  }) as unknown as ProjectSimulation;
  const clientProps = (project: ProjectSimulation, extra: Record<string, unknown> = {}) => ({
    project, projects: [project], isIdUnlocked: false, setIsIdUnlocked: noop, isFetchingSolar: false,
    solarApiStatus: null, onFetchSolarApi: noop, updateClient: noop, ...extra,
  });
  const renderClient = (project: ProjectSimulation, extra: Record<string, unknown> = {}) =>
    render(h(ClientParamsSection, clientProps(project, extra) as never));
  // --- Cliente: lógica de presentación ---
  assert.equal(displayPhone({ contactPhone: '809-555-0199' }), '', 'el teléfono de muestra se oculta');
  assert.equal(displayPhone({ contactPhone: '809-111-2222' }), '809-111-2222');
  assert.equal(displayPhone({}), '');
  assert.equal(displayQuoteNumber({ quoteNumber: '' }), 'C-0030', 'cotización por defecto');
  assert.equal(displayQuoteNumber({ quoteNumber: 'C-0143' }), 'C-0143');
  assert.equal(duplicateMessage({ isProjectIdDuplicate: false, isQuoteDuplicate: false }, { projectId: 'a' }), null);
  assert.match(duplicateMessage({ isProjectIdDuplicate: true, isQuoteDuplicate: false, duplicateProjectName: 'Otro' }, { projectId: 'SP-9' })!, /SP-9.*Otro/);
  assert.match(duplicateMessage({ isProjectIdDuplicate: false, isQuoteDuplicate: true, duplicateProjectName: 'Otro' }, { projectId: 'a', quoteNumber: 'C-9' })!, /C-9.*Otro/);
  assert.match(duplicateMessage({ isProjectIdDuplicate: true, isQuoteDuplicate: true, duplicateProjectName: 'Otro' }, { projectId: 'a' })!, /ID y cotización.*Otro/);
  // --- Cliente: modo Provincia ---
  {
    const html = renderClient(makeProject());
    assert.match(html, /role="radiogroup"[^>]*aria-label="Radiación solar"/);
    assert.match(html, /aria-checked="true"[^>]*>Provincia</, 'Provincia activa');
    assert.match(html, /id="pd-cli-province"/);
    assert.match(html, /<button[^>]*id="pd-cli-province"[^>]*role="combobox"|<button[^>]*role="combobox"[^>]*id="pd-cli-province"/, 'provincia: disparador del listbox');
    assert.match(html, /role="combobox"[\s\S]*Santo Domingo \/ Distrito Nacional/, 'provincia seleccionada visible en el disparador');
    assert.match(html, /\d+(\.\d+)? HSP/, 'distintivo de HSP de la provincia');
    assert.doesNotMatch(html, /pd-cli-coords/, 'sin coordenadas en modo Provincia');
    assert.match(html, /Bloqueado/);
    assert.match(html, /id="pd-cli-id"[^>]*disabled=""/, 'ID bloqueado');
    assert.match(html, /id="pd-cli-quote"[^>]*value="C-1"/);
    assert.doesNotMatch(html, /role="alert"/, 'sin aviso de duplicado');
    assert.doesNotMatch(html, /Hoy/, 'sin fecha personalizada no hay atajo «Hoy»');
    assert.doesNotMatch(html, /isDark|emerald|amber|blue-/, 'solo tokens pd-*');
  }
  // --- Cliente: campos de texto, teléfono oculto y cotización por defecto ---
  {
    const html = renderClient(makeProject({ client: { contactPhone: '809-555-0199', quoteNumber: '', quoteDate: '2026-10-02' } }));
    assert.match(html, /id="pd-cli-phone"[^>]*value=""/);
    assert.match(html, /id="pd-cli-quote"[^>]*value="C-0030"/);
    assert.match(html, /aria-label="Restablecer a Hoy"/, 'con fecha propia aparece «Restablecer a Hoy»');
    assert.match(html, /id="pd-cli-date"[^>]*value="2026-10-02"/);
    const unlocked = renderClient(makeProject(), { isIdUnlocked: true });
    assert.match(unlocked, /Editable/);
    assert.doesNotMatch(unlocked, /id="pd-cli-id"[^>]*disabled=""/);
  }
  // --- Cliente: modo GPS ---
  {
    const gps = makeProject({ client: { solarSourceMode: 'gps' } });
    const html = renderClient(gps);
    assert.match(html, /id="pd-cli-coords"[^>]*value="18.4861, -69.9312"/, 'coordenadas por defecto');
    assert.match(html, />Obtener radiación</);
    assert.doesNotMatch(html, /pd-cli-province/, 'sin provincia en modo GPS');
    assert.match(html, /aria-checked="true"[^>]*>GPS</);
    const loading = renderClient(gps, { isFetchingSolar: true, solarApiStatus: null });
    assert.match(loading, /aria-busy="true"[^>]*disabled=""|disabled=""[^>]*aria-busy="true"/, 'botón deshabilitado cargando');
    assert.match(loading, /Obteniendo de NASA/);
    const done = renderClient(makeProject({ client: { solarSourceMode: 'gps', coordinates: '19.0, -70.0' } }), { solarApiStatus: 'Radiación obtenida' });
    assert.match(done, /value="19.0, -70.0"/);
    assert.match(done, /role="status"[^>]*>Radiación obtenida</);
  }
  // --- Cliente: aviso de duplicado ---
  {
    const mine = makeProject({ id: 'a', client: { projectId: 'SP-7', quoteNumber: 'C-7' } });
    const other = makeProject({ id: 'b', client: { name: 'Otro cliente', projectId: 'sp-7', quoteNumber: 'C-99' } });
    const html = renderClient(mine, { projects: [mine, other], isIdUnlocked: true });
    assert.match(html, /role="alert"/);
    assert.match(html, /Otro cliente/);
    assert.match(html, /Asignar siguiente código/);
    assert.match(html, /text-pd-negative/);
    assert.match(html, /id="pd-cli-id"[^>]*aria-invalid="true"/);
    assert.doesNotMatch(html, /id="pd-cli-quote"[^>]*aria-invalid/);
    const quoteDup = makeProject({ id: 'c', client: { name: 'Tercero', projectId: 'SP-8', quoteNumber: 'c-7' } });
    assert.match(renderClient(mine, { projects: [mine, quoteDup] }), /La cotización «C-7» ya está en «Tercero»/);
  }
  // --- Tarifas: markup ---
  const ratesProps = (project: ProjectSimulation, extra: Record<string, unknown> = {}) => ({
    project, projectionEnabled: false, updateRates: noop, updateSpecs: noop, ...extra,
  });
  const renderRates = (project: ProjectSimulation, extra: Record<string, unknown> = {}) =>
    render(h(RatesFields, ratesProps(project, extra) as never));
  {
    const html = renderRates(makeProject());
    assert.match(html, /id="pd-rates-distributor"/);
    assert.match(html, /<button[^>]*id="pd-rates-distributor"[^>]*>[\s\S]*?EDESUR[\s\S]*?<\/button>/, 'distribuidora seleccionada en el disparador');
    assert.doesNotMatch(html, /<option/, 'sin opciones nativas');
    assert.match(html, /id="pd-rates-tariff"/);
    assert.match(html, /aria-haspopup="menu"[^>]*aria-label="Opciones de tarifa: el precio difiere de la oficial \(\$0\.\d{3}\/kWh\)"/, 'menú de tarifa oficial cuando el precio difiere');
    assert.match(html, /bg-pd-warn-text/, 'punto ámbar en la flecha cuando el precio difiere');
    assert.match(html, /id="pd-rates-coverage"[^>]*value="95"/, 'cobertura por defecto 95');
    assert.doesNotMatch(html, /pd-rates-daytime/, 'sin proyección no hay perfil de carga');
  }
  // --- Tarifas: conexión a la red (con exportación / inyección cero / aislado; ver testGridConnection) ---
  {
    const off = renderRates(makeProject({ rates: { isZeroExport: false, gridExportFeePct: 18 } }));
    assert.match(off, /<label for="pd-rates-connection"[^>]*>Conexión a la red</);
    assert.match(off, /id="pd-rates-connection"[^>]*role="combobox"[\s\S]*?>Red \(medición neta\)</);
    assert.match(off, /id="pd-rates-export"[^>]*value="18"/);
    assert.doesNotMatch(off, /id="pd-rates-export"[^>]*disabled=""/);
    assert.match(off, /retención del 18%/, 'la nota de medición neta va en el InfoTip');
    const on = renderRates(makeProject({ rates: { isZeroExport: true, gridExportFeePct: 18 } }));
    assert.match(on, /id="pd-rates-connection"[^>]*role="combobox"[\s\S]*?>Inyección cero</, 'una propuesta antigua con isZeroExport se lee como inyección cero');
    assert.match(on, /id="pd-rates-export"[^>]*value="0"/, 'cargo en 0 con inyección cero');
    assert.match(on, /id="pd-rates-export"[^>]*disabled=""/, 'cargo deshabilitado con inyección cero');
    assert.match(on, /Inyección cero activa/);
    assert.equal(exportFeeValue({ isZeroExport: true, gridExportFeePct: 18 }), 0);
    assert.equal(exportFeeValue({ gridExportFeePct: undefined }), 25);
  }
  // --- Tarifas: precio oficial ---
  {
    const ctx = { matrix: undefined, avgMonthlyConsumption: 900, dopExchangeRate: 60 };
    const ref = referenceRate(ctx, 'EDESUR', 'BTS2');
    assert.equal(ref, getReferenceEnergyRateUSD(DEFAULT_RD_TARIFF_MATRIX, 'EDESUR', 'BTS2', 900, 60));
    assert.ok(isMatchingReference(ref + 0.0004, ref));
    assert.ok(!isMatchingReference(ref + 0.01, ref));
    const matching = renderRates(makeProject({ rates: { energyCostPerKWh: ref } }));
    assert.doesNotMatch(matching, /difiere de la oficial|bg-pd-warn-text/, 'sin aviso cuando coincide');
    assert.match(matching, /aria-label="Opciones de tarifa: tarifa oficial aplicada"/);
  }
  // --- Tarifas: recálculo al cambiar distribuidora o tarifa ---
  {
    const project = makeProject({ rates: { distributor: 'EDESUR', tariffCode: 'BTS2' } });
    const ctx = {
      matrix: undefined, avgMonthlyConsumption: 900, dopExchangeRate: 60,
      rates: project.rates, loadProfilePreset: undefined, canWriteSpecs: true,
    };
    const plan = planDistributorChange(ctx, 'CEPM');
    const mapped = mapTariffCodeOnDistributorChange('EDESUR', 'CEPM', 'BTS2');
    assert.equal(plan.rates.distributor, 'CEPM');
    assert.equal(plan.rates.tariffCode, mapped, 'el código se mapea a la nueva distribuidora');
    assert.equal(plan.rates.energyCostPerKWh, getReferenceEnergyRateUSD(DEFAULT_RD_TARIFF_MATRIX, 'CEPM', mapped, 900, 60), 'precio = referencia nueva');
    const rec = getRecommendedLoadProfile(mapped, 900);
    assert.deepEqual(plan.specs, { daytimeLoadRatio: rec.daytimeRatio, daytimeSelfConsumptionRatio: rec.daytimeRatio, loadProfilePreset: rec.preset });
    const tariffPlan = planTariffChange(ctx, 'BTD');
    assert.equal(tariffPlan.rates.tariffCode, 'BTD');
    assert.equal(tariffPlan.rates.distributor, undefined, 'cambiar la tarifa no toca la distribuidora');
    assert.equal(tariffPlan.rates.energyCostPerKWh, getReferenceEnergyRateUSD(DEFAULT_RD_TARIFF_MATRIX, 'EDESUR', 'BTD', 900, 60));
    assert.equal(tariffPlan.specs?.loadProfilePreset, getRecommendedLoadProfile('BTD', 900).preset);
    // Perfil manual y falta de updateSpecs: el perfil no se recalcula.
    assert.equal(planDistributorChange({ ...ctx, loadProfilePreset: 'custom' }, 'EDENORTE').specs, null);
    assert.equal(planTariffChange({ ...ctx, loadProfilePreset: 'custom' }, 'BTD').specs, null);
    assert.equal(planTariffChange({ ...ctx, canWriteSpecs: false }, 'BTD').specs, null);
    assert.ok(planTariffChange({ ...ctx, loadProfilePreset: 'residential' }, 'BTD').specs, 'un perfil no manual sí se recalcula');
  }
  // --- Tarifas: perfil de carga y proyección de autoconsumo ---
  assert.equal(activeLoadPreset('residential', 90), 'residential', 'el preset explícito manda');
  assert.equal(activeLoadPreset(undefined, 75), 'commercial', 'sin preset se infiere del porcentaje');
  assert.equal(activeLoadPreset(undefined, 50), 'custom');
  assert.equal(activeLoadPreset('commercial', 35), 'commercial');
  for (const ratio of [35, 75, 90]) assert.equal(activeLoadPreset('custom', ratio), 'custom', `Manual explícito al ${ratio}% se respeta`);
  assert.deepEqual(loadProfileChange('commercial'), { daytimeLoadRatio: 75, daytimeSelfConsumptionRatio: 75, loadProfilePreset: 'commercial' });
  assert.deepEqual(loadProfileChange('custom'), { loadProfilePreset: 'custom' }, 'Manual conserva el slider');
  assert.deepEqual(daytimeSliderChange(60), { daytimeLoadRatio: 60, daytimeSelfConsumptionRatio: 60, loadProfilePreset: 'custom' });
  {
    const html = renderRates(makeProject({ specs: { daytimeLoadRatio: 35, loadProfilePreset: 'residential' } }), { projectionEnabled: true });
    assert.match(html, /id="pd-rates-daytime"[^>]*type="range"|type="range"[^>]*id="pd-rates-daytime"/);
    assert.match(html, /min="15"/);
    assert.match(html, /max="95"/);
    assert.match(html, /<button[^>]*role="combobox"[^>]*>[\s\S]*?Residencial 35%[\s\S]*?<\/button>/, 'perfil seleccionado en el disparador');
    assert.match(html, /Solar/);
    assert.match(html, /Red/);
    assert.doesNotMatch(html, /Batería <b/, 'sin batería no hay segmento BESS');
    assert.match(html, /Autoconsumo total/);
    assert.match(html, /Generación diaria/);
    assert.match(html, /aria-label="Autoconsumo en gráficos"/);
    assert.match(html, /aria-checked="true"[^>]*>Mostrar</, 'por defecto el autoconsumo se muestra');
    const hidden = renderRates(makeProject({ specs: { showSelfConsumptionBreakdown: false } }), { projectionEnabled: true });
    assert.match(hidden, /aria-checked="true"[^>]*>Ocultar</);
    const battery = renderRates(
      makeProject({ specs: { hasBattery: true, batteryBrandModel: 'Bat', batteryCapacityKWh: 10, batteryCount: 1, batteryDOD: 90, batteryEfficiencyPct: 90, daytimeLoadRatio: 35 } }),
      { projectionEnabled: true },
    );
    assert.match(battery, /Batería <b/, 'con batería la leyenda suma el segmento BESS');
    assert.match(battery, /bg-pd-bess/);
  }
  // Manual explícito con 35/75/90: el selector muestra «Manual» y los cambios de tarifa no recalculan el perfil.
  for (const ratio of [35, 75, 90]) {
    const manual = renderRates(makeProject({ specs: { daytimeLoadRatio: ratio, loadProfilePreset: 'custom' } }), { projectionEnabled: true });
    assert.match(manual, /<button[^>]*role="combobox"[^>]*>[\s\S]*?Manual[\s\S]*?<\/button>/, `selector en Manual al ${ratio}%`);
    assert.doesNotMatch(manual, /role="combobox"[^>]*>[\s\S]{0,200}?Residencial 35%/, 'no muestra un perfil predefinido');
  }
  {
    const ctx = { matrix: undefined, avgMonthlyConsumption: 900, dopExchangeRate: 60, rates: { distributor: 'EDESUR', tariffCode: 'BTS2' } as never, canWriteSpecs: true };
    assert.equal(planTariffChange({ ...ctx, loadProfilePreset: 'custom' }, 'BTD').specs, null);
    assert.ok(planTariffChange({ ...ctx, loadProfilePreset: loadProfileChange('residential').loadProfilePreset }, 'BTD').specs, 'al elegir un preset vuelven las recomendaciones');
  }
});

/**
 * Pruebas de caracterización de los valores por defecto del dock de parámetros.
 * Fijan el valor efectivo con dato vacío, `undefined` o `0`; no deben cambiar al mover los
 * literales a `params/logic/dockDefaults.ts` o a su fuente única.
 */
await section('ParameterDockDefaults', async () => {
  const h = React.createElement;
  const noop = () => {};
  const render = (node: React.ReactElement) => renderToStaticMarkup(node);
  const valueOf = (html: string, id: string): string | undefined => new RegExp(`id="${id}"[^>]*value="([^"]*)"`).exec(html)?.[1];
  // Propuesta heredada (solo espejo, sin grupos): el dock y el motor la leen por el módulo de equipos.
  const base = { ...structuredClone(BENCHMARK_PROJECT), specs: { ...BENCHMARK_LEGACY_SPECS } };
  const projectOf = (specs: Partial<LegacyProjectSpecs> = {}, extra: Partial<ProjectSimulation> = {}): ProjectSimulation =>
    ({ ...base, ...extra, specs: { ...base.specs, ...specs } });
  const emptySummary = { batteryUsableKWh: 0, batteryBackupAutonomyHours: 0, systemCapacityKWp: 0 } as never;
  // ── Cliente: marcadores de ejemplo y coordenadas ────────────────────────────────────────────
  assert.equal(displayQuoteNumber({ quoteNumber: undefined }), 'C-0030');
  assert.equal(displayQuoteNumber({ quoteNumber: '' }), 'C-0030');
  assert.equal(displayQuoteNumber({ quoteNumber: 'C-7' }), 'C-7');
  assert.equal(displayPhone({ contactPhone: '809-555-0199' }), '', 'el teléfono de muestra se oculta');
  assert.equal(displayPhone({ contactPhone: '555-0199' }), '');
  assert.equal(displayPhone({ contactPhone: '809-111-2222' }), '809-111-2222');
  assert.equal(displayPhone({}), '');
  // Los marcadores son los del caso de referencia.
  assert.equal(displayQuoteNumber({ quoteNumber: '' }), base.client.quoteNumber);
  assert.equal(displayPhone({ contactPhone: base.client.contactPhone }), '');
  {
    const gps = (coordinates: string | undefined) => render(h(ClientParamsSection, {
      project: projectOf({}, { client: { ...base.client, solarSourceMode: 'gps', coordinates } }), projects: [], isIdUnlocked: false,
      setIsIdUnlocked: noop, isFetchingSolar: false, solarApiStatus: null, onFetchSolarApi: noop, updateClient: noop,
    } as never));
    for (const empty of [undefined, '']) {
      const html = gps(empty);
      assert.match(html, /value="18\.4861, -69\.9312"/);
      assert.match(html, /placeholder="18\.4861, -69\.9312"/);
    }
    assert.match(gps('19.1, -70.2'), /value="19\.1, -70\.2"/);
    assert.equal(base.client.coordinates, '18.4861, -69.9312', 'coincide con el caso de referencia');
  }
  // ── Tarifas: cobertura, cargo de exportación, consumo y tasa ───────────────────────────────
  assert.equal(exportFeeValue({}), 25);
  assert.equal(exportFeeValue({ gridExportFeePct: undefined }), 25);
  assert.equal(exportFeeValue({ gridExportFeePct: 0 }), 0, '?? conserva el 0 explícito');
  assert.equal(exportFeeValue({ gridExportFeePct: 12 }), 12);
  assert.equal(exportFeeValue({ isZeroExport: true, gridExportFeePct: 25 }), 0);
  assert.equal(averageMonthlyConsumption({ monthlyConsumption: [] }), 900);
  assert.equal(averageMonthlyConsumption({ monthlyConsumption: undefined as never }), 900);
  assert.equal(averageMonthlyConsumption({ monthlyConsumption: [100, 300] }), 200);
  {
    const ref = getReferenceEnergyRateUSD(DEFAULT_RD_TARIFF_MATRIX, 'EDESUR', 'BTS2', 900, 60);
    const ctx = (dopExchangeRate: number | undefined) => ({ matrix: null, avgMonthlyConsumption: 900, dopExchangeRate });
    assert.equal(referenceRate(ctx(undefined) as never, 'EDESUR', 'BTS2'), ref, 'sin tasa: 60');
    assert.equal(referenceRate(ctx(0) as never, 'EDESUR', 'BTS2'), ref, 'tasa 0: 60 (|| trata 0 como vacío)');
    assert.notEqual(referenceRate(ctx(50) as never, 'EDESUR', 'BTS2'), ref);
  }
  {
    const ratesHtml = (rates: object) => render(h(RatesFields, {
      project: projectOf({}, { rates: { ...base.rates, isZeroExport: false, gridExportFeePct: undefined, targetCoveragePct: undefined, ...rates } as never }),
      projectionEnabled: false, updateRates: noop, updateSpecs: noop,
    } as never));
    assert.equal(valueOf(ratesHtml({}), 'pd-rates-coverage'), '95');
    assert.equal(valueOf(ratesHtml({ targetCoveragePct: 0 }), 'pd-rates-coverage'), '95', 'cobertura 0 = sin dato: se muestra el 95 % que usa el dimensionamiento (ADR 0003; antes mostraba 0)');
    assert.equal(valueOf(ratesHtml({}), 'pd-rates-export'), '25');
    assert.equal(valueOf(ratesHtml({ gridExportFeePct: 0 }), 'pd-rates-export'), '0');
    assert.match(ratesHtml({}), /retención del 25%/);
    assert.match(ratesHtml({ gridExportFeePct: 0 }), /retención del 0%/);
  }
  // ── Equipamiento: pérdidas y cobertura del texto de auto-calcular, marcas en modo Manual ───
  {
    const section = (specs: object, rates: object = {}) => render(h(EquipmentParamsSection, {
      project: { specs: { panelCount: 10, panelPowerW: 500, autoCalculatePanels: true, isDetailed: false, ...specs }, rates } as never,
      updateSpecs: noop,
    }));
    assert.match(section({}), /cubrir el 95% del consumo, con 25% de pérdidas/);
    assert.match(section({ systemLosses: 0 }, { targetCoveragePct: 0 }), /cubrir el 95% del consumo, con 0% de pérdidas/); // ADR 0003: cobertura 0 = sin dato (95 %); pérdidas 0 sí vale
    assert.match(section({ systemLosses: 14 }, { targetCoveragePct: 90 }), /cubrir el 90% del consumo, con 14% de pérdidas/);
  }
  {
    const list = (kind: 'panel' | 'inverter' | 'battery', specs: object) => render(h(EquipmentGroupList, {
      kind, mode: 'manual', specs: { panelCount: 10, panelPowerW: 500, hasBattery: true, ...specs } as LegacyProjectSpecs,
      catalog: [], updateSpecs: noop, onOpenScanner: noop, enabled: true,
    } as never));
    // El modelo principal sin nombre (grupo con marca vacía) muestra el marcador del modo Manual.
    assert.match(list('panel', { panels: [{ id: 'p0', brandModel: '', powerW: 500, count: 10 }] }), /value="Módulos Canadian Solar CS6\.1-72TB-600 \(600W\)"/);
    assert.match(list('inverter', { inverters: [{ id: 'i0', brandModel: '', powerKW: 5, count: 1 }] }), /value="Inversor Lux Power LXP-LB-US 8K \(8\.0Kw\)"/);
    assert.match(list('battery', { batteries: [{ id: 'b0', brandModel: '', capacityKWh: 5, count: 1 }] }), /value="Batería Hinaess 16 KwH-48 vdc\."/);
    assert.match(list('panel', { panels: [{ id: 'p0', brandModel: 'Mi panel', powerW: 500, count: 10 }] }), /value="Mi panel"/);
    assert.doesNotMatch(list('panel', { panels: [{ id: 'p0', brandModel: 'Mi panel', powerW: 500, count: 10 }] }), /Canadian Solar CS6\.1-72TB-600/);
    // Un proyecto heredado migrado nombra su panel sin marca con el nombre de reserva de la matriz de costos.
    assert.match(list('panel', {}), /value="Módulo Canadian Solar TOPBiHiKu6 620W"/);
  }
  // ── Batería: DOD y eficiencia (0 guardado = default) y selección de catálogo vacía ─────────
  {
    const battery = (specs: object) => render(h(BatteryEquipmentSection, {
      project: projectOf({ hasBattery: true, ...specs }), isDetailed: true, updateSpecs: noop,
    }));
    const defaults = battery({ batteryDOD: undefined, batteryEfficiencyPct: undefined, batteryReplacementCostUSD: undefined });
    assert.equal(valueOf(defaults, 'dock-battery-dod'), '90');
    assert.equal(valueOf(defaults, 'dock-battery-efficiency'), '90', 'la eficiencia por defecto es la del motor (90), no 95');
    assert.equal(valueOf(defaults, 'dock-battery-replacement'), '0');
    const zeros = battery({ batteryDOD: 0, batteryEfficiencyPct: 0, batteryReplacementCostUSD: 0 });
    assert.equal(valueOf(zeros, 'dock-battery-dod'), '90', 'un 0 guardado no es válido: se muestra el default, igual que el motor');
    assert.equal(valueOf(zeros, 'dock-battery-efficiency'), '90', 'un 0 guardado se muestra como 90 (antes 95)');
    const set = battery({ batteryDOD: 80, batteryEfficiencyPct: 92, batteryReplacementCostUSD: 3000 });
    assert.equal(valueOf(set, 'dock-battery-dod'), '80');
    assert.equal(valueOf(set, 'dock-battery-efficiency'), '92');
    assert.equal(valueOf(set, 'dock-battery-replacement'), '3000');
  }
  {
    const empty = (type: SolarEquipmentItem['type']) => ({ id: 'x', type, displayName: 'X', brand: 'B' }) as SolarEquipmentItem;
    const specs = { panelCount: 1, panelPowerW: 500 } as LegacyProjectSpecs;
    const groupOf = <K extends 'panels' | 'inverters' | 'batteries'>(patch: Partial<LegacyProjectSpecs>, key: K): NonNullable<LegacyProjectSpecs[K]>[number] => patch[key]![0] as NonNullable<LegacyProjectSpecs[K]>[number];
    const bat = buildCatalogSelectionUpdate(specs, 'battery', empty('battery'));
    assert.deepEqual([groupOf(bat, 'batteries').capacityKWh, groupOf(bat, 'batteries').dodPct, groupOf(bat, 'batteries').efficiencyPct], [16.08, 90, 90]);
    assert.equal('batteryCapacityKWh' in bat || 'batteryDOD' in bat || 'batteryEfficiencyPct' in bat, false, 'la selección no escribe el espejo');
    const group = getProjectBatteries({ ...specs, hasBattery: true, ...bat } as LegacyProjectSpecs)[0];
    assert.equal(group.capacityKWh, 16.08);
    assert.equal(group.dodPct, 90);
    const zero = groupOf(buildCatalogSelectionUpdate(specs, 'battery', { ...empty('battery'), capacityKWh: 0, dodPct: 0, batteryEfficiencyPct: 0 }), 'batteries');
    assert.deepEqual([zero.capacityKWh, zero.dodPct, zero.efficiencyPct], [16.08, 90, 90], 'ceros del catálogo: valores por defecto');
    const real = groupOf(buildCatalogSelectionUpdate(specs, 'battery', { ...empty('battery'), capacityKWh: 10, dodPct: 80, batteryEfficiencyPct: 92 }), 'batteries');
    assert.deepEqual([real.capacityKWh, real.dodPct, real.efficiencyPct], [10, 80, 92]);
    const panel = buildCatalogSelectionUpdate(specs, 'panel', empty('panel'));
    assert.deepEqual([groupOf(panel, 'panels').powerW, panel.panelEfficiency, panel.tempCoeff, panel.annualDegradation], [550, 22, -0.29, 0.4]);
    assert.equal(groupOf(buildCatalogSelectionUpdate(specs, 'inverter', empty('inverter')), 'inverters').powerKW, 8);
  }
  // ── Costos y margen ────────────────────────────────────────────────────────────────────────
  assert.equal(marginPctFromMultiplier(undefined), 25);
  assert.equal(marginPctFromMultiplier(0), 25, 'multiplicador 0: 1.25');
  assert.equal(marginPctFromMultiplier(1.3), 30);
  assert.equal(wholeMarginPctFromMultiplier(undefined), 25);
  assert.equal(wholeMarginPctFromMultiplier(0), 25);
  assert.equal(displayedUnitPrice(undefined), undefined, 'sin precio propio no se muestra el de la matriz de costos: el motor cuenta 0');
  assert.equal(displayedUnitPrice(0), 0, 'un precio propio de 0 se respeta');
  assert.deepEqual(DEFAULT_UNIT_PRICE_USD, { panel: 103.32, inverter: 2300, battery: 1990 });
  {
    const bare = { ...base.specs, panels: undefined, inverters: undefined, batteries: undefined, hasBattery: true, autoSupplierPricing: false,
      panelUnitPriceUSD: undefined, inverterUnitPriceUSD: undefined, batteryUnitPriceUSD: undefined, installationUnitPriceUSD: undefined } as LegacyProjectSpecs;
    // F1 (Dock A): el precio de cada grupo va en su tarjeta («Equipos y precios»); la mano de obra queda en «Margen y mano de obra».
    const equipmentHtml = (specs: LegacyProjectSpecs) => render(h(EquipmentParamsSection, { project: projectOf(specs), updateSpecs: noop }));
    const pricingHtml = (specs: LegacyProjectSpecs) => render(h(PricingParamsSection, { project: projectOf({ ...specs, pricingMode: 'cost_matrix' }), summary: emptySummary, updateSpecs: noop }));
    const html = equipmentHtml(bare);
    assert.deepEqual(
      ['pd-cost-panel-0', 'pd-cost-inverter-0', 'pd-cost-battery-0'].map((id) => valueOf(html, id)),
      ['103.32', '2300', '1990'], 'costos unitarios por defecto sin precio propio',
    );
    assert.equal(valueOf(pricingHtml(bare), 'pd-cost-installation'), '170');
    assert.doesNotMatch(pricingHtml({ ...bare, installationUnitPriceUSD: 0 } as LegacyProjectSpecs), /value="170"/, 'mano de obra 0 se respeta');
  }
  // Un grupo guardado sin precio (borrador de IA) se muestra «sin precio» y el motor lo cuenta 0; con precio se muestra.
  {
    const unpriced = { ...base.specs, hasBattery: true, autoSupplierPricing: false, installationUnitPriceUSD: 170,
      panels: [{ id: 'p1', brandModel: 'Panel sin precio', powerW: 600, count: 10 }, { id: 'p2', brandModel: 'Panel con precio', powerW: 600, count: 2, unitPriceUSD: 95 }],
      inverters: [{ id: 'i1', brandModel: 'Inversor sin precio', powerKW: 5, count: 1 }],
      batteries: [{ id: 'b1', brandModel: 'Batería con precio', capacityKWh: 10, count: 1, unitPriceUSD: 1500 }] } as typeof base.specs;
    const html = render(h(EquipmentParamsSection, { project: projectOf(unpriced as LegacyProjectSpecs), updateSpecs: noop }));
    const input = (id: string) => html.match(new RegExp(`<input[^>]*id="${id}"[^>]*>`))?.[0] ?? '';
    const valueOfInput = (id: string) => input(id).match(/value="([^"]*)"/)?.[1];
    assert.equal(valueOfInput('pd-cost-panel-0'), '', 'panel sin precio: campo vacío');
    assert.match(input('pd-cost-panel-0'), /placeholder="Sin precio"/);
    assert.equal(valueOfInput('pd-cost-inverter-0'), '', 'inversor sin precio: campo vacío');
    assert.equal(valueOfInput('pd-cost-panel-1'), '95', 'con precio se muestra el precio');
    assert.equal(valueOfInput('pd-cost-battery-0'), '1500');
    assert.doesNotMatch(html, /value="(103\.32|2300|1990)"/, 'ningún precio de referencia inventado');
    const matrix = calculateCostMatrixSummary(unpriced, 7.2);
    const row = (name: string) => matrix.items.find((item) => item.name === name)!;
    assert.equal(row('Panel sin precio').unitPriceUSD, 0, 'el motor cuenta 0 para el grupo sin precio');
    assert.equal(row('Inversor sin precio').unitPriceUSD, 0);
    assert.equal(row('Panel con precio').unitPriceUSD, 95);
  }
  {
    const pricing = (specs: object, summary: unknown = {}) => render(h(PricingParamsSection, {
      project: projectOf({ pricingMode: 'cost_matrix', ...specs }), summary: summary as never, updateSpecs: noop,
    }));
    const html = pricing({ saleMarginMultiplier: undefined, dopExchangeRate: undefined });
    assert.equal(valueOf(html, 'pd-dop-rate'), '60');
    assert.equal(valueOf(html, 'pd-margin'), '25');
    assert.match(html, /1\.25×/);
    // Las cifras por Wp y por kWp ya no están en el dock (F1, Dock A): se ven en el visor.
    for (const label of ['Costo /Wp', 'Ganancia /Wp', 'Venta /Wp', 'Venta /kWp']) assert.doesNotMatch(html, new RegExp(label), `${label}: fuera del dock`);
    assert.equal(valueOf(pricing({ dopExchangeRate: 0 }), 'pd-dop-rate'), '60', 'una tasa 0 no es válida: la vista usa la misma regla que el cálculo (antes mostraba 0)');
    assert.equal(valueOf(pricing({ saleMarginMultiplier: 0 }), 'pd-margin'), '25');
  }
  {
    const direct = (specs: object, matrix?: object) => render(h(DirectPrice, {
      specs: { ...base.specs, pricingMode: 'direct_watt', ...specs } as LegacyProjectSpecs,
      summary: { systemCapacityKWp: 10, costMatrix: matrix } as never, updateSpecs: noop,
    }));
    const html = direct({ pricePerWattUSD: undefined, pricePerKWpUSD: undefined });
    assert.equal(valueOf(html, 'pd-price-w'), '1.13', 'default único con el motor (antes 1.15)');
    assert.equal(valueOf(html, 'pd-price-kwp'), '1130');
    assert.match(html, /1\.25× · \+0\.0%/);
    const zero = direct({ pricePerWattUSD: 0, pricePerKWpUSD: undefined });
    assert.equal(valueOf(zero, 'pd-price-w'), '1.13', '$/W 0 no es válido (el motor lo ignora): default en ambos campos (antes 0)');
    assert.equal(valueOf(zero, 'pd-price-kwp'), '1130', '$/kWp sale del mismo valor que $/W');
    assert.match(direct({}, { saleMarginMultiplier: 0, markupOnCostPct: 0, gananciaUSD: 0 }), /1\.25× · \+0\.0%/);
    assert.match(direct({}, { saleMarginMultiplier: 1.3, markupOnCostPct: 30, gananciaUSD: 100 }), /1\.30× · \+30\.0%/);
  }
  {
    // El multiplicador por defecto de los ítems extra es el mismo con vacío, 0 o 1.25 explícito.
    const items = [{ id: 'a', description: 'Extra', quantity: 2, unitPriceUSD: 100, exonerateITBIS: false }];
    const fin = (multiplier: number | undefined) => render(h(FinancialsParamsSection, {
      project: { ...projectOf({ saleMarginMultiplier: multiplier }), financials: { ...base.financials, customItems: items, customDiscounts: [] } },
      updateFinancials: noop,
    }));
    assert.equal(fin(undefined), fin(1.25));
    assert.equal(fin(0), fin(1.25));
    assert.notEqual(fin(1.5), fin(1.25));
  }
  // ── Vista previa de autoconsumo: DOD 90, eficiencia 90 y pérdidas 25 cuando son undefined ──
  {
    const preview = (specs: Partial<LegacyProjectSpecs>) => computeLoadProfilePreview(projectOf({ hasBattery: true, batteryCapacityKWh: 16, batteryCount: 1, batteries: undefined, ...specs }), 'BTS2', 900);
    const unset = { batteryDOD: undefined, batteryEfficiencyPct: undefined, systemLosses: undefined } as Partial<LegacyProjectSpecs>;
    // El proyecto de referencia es detallado: sin pérdidas guardadas el motor (y ahora la vista previa) asume 14 %, no 25 %.
    assert.deepEqual(preview(unset), preview({ batteryDOD: 90, batteryEfficiencyPct: 90, systemLosses: 14 }), 'detallado sin pérdidas: 14 (antes 25)');
    assert.deepEqual(preview({ ...unset, isDetailed: false }), preview({ batteryDOD: 90, batteryEfficiencyPct: 90, systemLosses: 25, isDetailed: false }));
    assert.notDeepEqual(preview(unset), preview({ batteryDOD: 50, batteryEfficiencyPct: 90, systemLosses: 14 }));
    assert.notDeepEqual(preview(unset), preview({ batteryDOD: 90, batteryEfficiencyPct: 95, systemLosses: 14 }), 'la eficiencia de la vista previa es 90, no 95');
  }
  // ── Fuente única: las constantes coinciden con el caso de referencia y los literales viven solo en dockDefaults ──
  {
    assert.equal(dockDefaults.SAMPLE_QUOTE_NUMBER, base.client.quoteNumber);
    assert(base.client.contactPhone?.includes(dockDefaults.SAMPLE_PHONE_MARKER));
    assert.equal(dockDefaults.SAMPLE_GPS_COORDINATES, base.client.coordinates);
    assert.equal(dockDefaults.DEFAULT_DOP_RATE, base.specs.dopExchangeRate);
    assert.equal(dockDefaults.DEFAULT_SALE_MARGIN_MULTIPLIER, base.specs.saleMarginMultiplier);
    assert.equal(dockDefaults.DEFAULT_INSTALLATION_USD_PER_KWP, base.specs.installationUnitPriceUSD);
    assert.equal(dockDefaults.DEFAULT_TARGET_COVERAGE_PCT, base.rates.targetCoveragePct);
    assert.equal(dockDefaults.DEFAULT_GRID_EXPORT_FEE_PCT, base.rates.gridExportFeePct);
    assert.equal(DEFAULT_UNIT_PRICE_USD.panel, base.specs.panelUnitPriceUSD);
    assert.equal(DEFAULT_UNIT_PRICE_USD.inverter, base.specs.inverterUnitPriceUSD);
    assert.equal(DEFAULT_UNIT_PRICE_USD.battery, base.specs.batteryUnitPriceUSD);
    const files = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
      const full = path.join(dir, name);
      return statSync(full).isDirectory() ? files(full) : /\.tsx?$/.test(name) ? [full] : [];
    });
    const roots = ['src/components/simulator/sidebar', 'src/components/simulator/params', 'src/components/simulator/SimulatorView.tsx'];
    const sources = roots.flatMap((r) => (statSync(r).isDirectory() ? files(r) : [r])).filter((f) => !f.endsWith('dockDefaults.ts'));
    const literals = ['C-0030', '555-0199', '18.4861', 'Canadian Solar CS6', 'Lux Power LXP', 'Hinaess', '16.08', '103.32'];
    for (const file of sources) {
      const text = readFileSync(file, 'utf8');
      for (const literal of literals) assert(!text.includes(literal), `${file} repite el literal «${literal}»: usa dockDefaults`);
    }
  }
});

done();
