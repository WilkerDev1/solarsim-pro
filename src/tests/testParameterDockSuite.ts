// Suite consolidada «Parameter dock». Cada sección es una suite original (su nombre) con todas sus comprobaciones; el kit
// restaura store, fetch y localStorage entre secciones.
import { section, suite } from './support/testKitB';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { LEGACY_MIRROR_FIELDS } from '../../shared/equipment';
import type { GenericPriceInfo } from '../../shared/equipmentPrices';
import { buildCatalogSelectionUpdate, autoPriceFields } from '../components/simulator/params/logic/catalogSelection';
import { DOCK_SECTION_KEYS, allSections, allSectionsOpen, toggleAll, dockStorageKey, financialsBadge, loadOpenSections, saveOpenSections, toggleSection } from '../components/simulator/params/logic/dockSections';
import { computeLoadProfilePreview, detectLoadProfilePreset } from '../components/simulator/params/logic/loadProfilePreview';
import { kwpPricePatch, marginPctFromMultiplier, multiplierFromMarginInput, multiplierFromQuickMargin, pricePerKWpFromWatt, pricePerWattFromKWp, roundedWattPrice, wattPricePatch, wholeMarginPctFromMultiplier } from '../components/simulator/params/logic/pricingSync';
import { computeQuotationAdjustments, discountAmountUSD } from '../components/simulator/params/logic/quotationAdjustments';
import { AdvancedDisclosure } from '../components/simulator/params/sections/equipment/AdvancedDisclosure';
import { EquipmentGroupList } from '../components/simulator/params/sections/equipment/EquipmentGroupList';
import { buildNewItem, createGroupActions, formatDcAcRatio, formatKW, groupViews } from '../components/simulator/params/sections/equipment/equipmentGroupModel';
import { ChipGroup, EnergyLegend, Field, FieldAction, InfoTip, ItemCard, ParamRow, ParamSection, SelectField, SquareSwitch, StackedField, StatStrip, Stepper, SubHeader, SubHeaderIconButton, SubHeaderTextButton, ToggleGroup, WarnChip } from '../components/simulator/params/ui';
import { fieldDisplayValue } from '../components/simulator/params/ui/Field';
import { FieldMenu, fieldMenuKey } from '../components/simulator/params/ui/FieldMenu';
import { computeTipPosition, scrollMovesAnchor, scrollReaction, anchorVisible } from '../components/simulator/params/ui/infoTipPosition';
import { extendTypeAhead, findTypeAheadMatch, moveActiveIndex, normalizeSearchText, placePopover, resolveSelectKey } from '../components/simulator/params/ui/selectNavigation';
import { commitStepperDraft } from '../components/simulator/params/ui/Stepper';
import { nextRadioIndex } from '../components/simulator/params/ui/ToggleGroup';
import { EquipmentParamsSection } from '../components/simulator/sidebar/EquipmentParamsSection';
import { ParameterDockPanel } from '../components/simulator/sidebar/ParameterDockPanel';
import { SearchableEquipmentSelect } from '../components/simulator/sidebar/SearchableEquipmentSelect';
import { resolveAnnualDegradationPct } from '../engine/financeEngine';
import type { CustomQuotationDiscount, CustomQuotationItem, ProjectSimulation, LegacyProjectSpecs } from '../types';
import type { SolarEquipmentItem } from '../types/equipment';
import { catalogPanelGroupPatch } from '../utils/catalogGroupPatch';
import { normalizeEquipmentEdit, editEquipmentGroup, resolveGroupCatalogItem, selectCatalogEquipment, type EquipmentKind } from '../utils/equipmentGroups';
import { chipMagnitude } from '../utils/equipmentMatchingUtils';
import { unresolvedEquipmentIds } from '../utils/proposalAnnexes';

const done = suite('Parameter dock');

await section('ParameterDockCleanup', async () => {
  const walk = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      return statSync(path).isDirectory() ? walk(path) : /\.tsx?$/.test(name) ? [path] : [];
    });
  // --- El dock no recibe ni lee isDark: el modo oscuro vive en los tokens pd-* ---
  {
    const files = [...walk('src/components/simulator/sidebar'), ...walk('src/components/simulator/params')];
    for (const file of files) assert.doesNotMatch(readFileSync(file, 'utf8'), /isDark/, `${file} sin isDark`);
    const view = readFileSync('src/components/simulator/SimulatorView.tsx', 'utf8');
    assert.doesNotMatch(view, /isDark|sidebarTheme/, 'SimulatorView ya no calcula isDark para el dock');
  }
  // --- «Categorías de Configuración» usa los mismos nombres, orden e iconos que el dock ---
  {
    const panel = readFileSync('src/components/simulator/sidebar/ParameterDockPanel.tsx', 'utf8');
    const dock = [...panel.matchAll(/^\s+\w+: \{ title: '([^']+)', icon: <(\w+) /gm)].map((m) => [m[1], m[2]]);
    assert.equal(dock.length, 5, 'el dock declara 5 secciones');
    const prefs = readFileSync('src/components/settings/sections/SimulationPreferencesSection.tsx', 'utf8');
    const tariffs = readFileSync('src/components/settings/sections/TariffPreferencesPanel.tsx', 'utf8');
    // F1 (Dock A): el dock nombra «Equipos y precios» y «Margen y mano de obra»; Ajustes conserva sus categorías de valores
    // por defecto («Equipamiento», «Costos y margen») en el mismo orden y con los mismos iconos.
    const order = ['Proyecto y cliente', 'Tarifas', 'Equipos y precios', 'Margen y mano de obra', 'Finanzas'];
    const prefsOrder = ['Proyecto y cliente', 'Tarifas', 'Equipamiento', 'Costos y margen', 'Finanzas'];
    const icons: Record<string, string> = {
      'Proyecto y cliente': 'User',
      Tarifas: 'Receipt',
      'Equipos y precios': 'Sun',
      'Margen y mano de obra': 'DollarSign',
      Finanzas: 'Landmark',
    };
    const prefsIcons: Record<string, string> = Object.fromEntries(prefsOrder.map((title, i) => [title, icons[order[i]]]));
    assert.deepEqual(dock.map(([title]) => title), order, 'nombres y orden del dock');
    assert.deepEqual(Object.fromEntries(dock), icons, 'iconos del dock');
    // Tarifas vive en su propio panel; las otras cuatro, en la sección de preferencias.
    assert.match(tariffs, />Tarifas</, 'preferencias: Tarifas');
    assert.match(tariffs, /<Receipt className/, 'icono de preferencias: Tarifas');
    const positions = prefsOrder.map((t) => (t === 'Tarifas' ? prefs.indexOf('<TariffPreferencesPanel') : prefs.indexOf(`>${t}<`)));
    assert.ok(positions.every((p) => p >= 0), 'las 5 categorías existen en preferencias');
    assert.deepEqual([...positions].sort((a, b) => a - b), positions, 'mismo orden en las preferencias');
    for (const title of prefsOrder.filter((t) => t !== 'Tarifas')) {
      const at = prefs.indexOf(`>${title}<`);
      assert.match(prefs.slice(Math.max(0, at - 400), at), new RegExp(`<${prefsIcons[title]} className`), `icono de preferencias: ${title}`);
    }
  }
});

await section('ParameterDockLogic', async () => {
  /** Characterization of the parameter dock logic: pins the behavior the sidebar sections had inline. */
  const close = (actual: number, expected: number, message?: string) =>
    assert(Math.abs(actual - expected) < 1e-9, `${message ?? 'value'}: ${actual} !== ${expected}`);
  const supplier = (id: string, name: string, priceUSD: number) => ({ id, supplierName: name, priceUSD, updatedAt: '2026-01-01' });
  const catalogItem = (extra: Partial<SolarEquipmentItem> & Pick<SolarEquipmentItem, 'id' | 'type' | 'displayName'>): SolarEquipmentItem =>
    ({ brand: 'B', modelSeries: 'M', ...extra }) as SolarEquipmentItem;
  // ── Catalog selection ──────────────────────────────────────────────────────────────────────
  const panel = catalogItem({
    id: 'p1', type: 'panel', displayName: 'Panel X 600W', powerW: 600, efficiencyPct: 23, tempCoeff: -0.3, annualDegradation: 0.35, weightKg: 30,
    supplierPrices: [supplier('s-hi', 'Alfa', 120), supplier('s-lo', 'Beta', 95)],
  });
  const baseSpecs = { panelBrandModel: 'Old', panelPowerW: 400, panelCount: 10, hasBattery: false } as LegacyProjectSpecs;
  { // auto pricing takes the cheapest supplier and writes the primary group (never the legacy mirror)
    const patch = buildCatalogSelectionUpdate({ ...baseSpecs, autoSupplierPricing: true }, 'panel', panel);
    assert.equal(patch.panels?.[0].brandModel, 'Panel X 600W');
    assert.equal(patch.panels?.[0].powerW, 600);
    assert.equal(LEGACY_MIRROR_FIELDS.some((field) => field in patch) || 'selectedSupplierInfo' in patch, false, 'sin espejo');
    assert.equal(patch.panelEfficiency, 23);
    assert.equal(patch.tempCoeff, -0.3);
    assert.equal(patch.annualDegradation, 0.35);
    assert.deepEqual(patch.panels?.[0].selectedSupplierInfo, { supplierName: 'Beta', priceUSD: 95, updatedAt: '2026-01-01', supplierPriceId: 's-lo' });
    assert.equal(patch.panels?.[0].catalogItemId, 'p1');
    assert.equal(patch.panels?.[0].unitPriceUSD, 95);
    assert.equal(patch.panels?.[0].weightKilos, 30);
    assert.equal(patch.panels?.[0].count, 10, 'the group keeps its count');
  }
  { // manual pricing keeps the chosen supplier when the new item still quotes it (by id or by name)
    const withSupplier = (supplierInfo: object) => ({ ...baseSpecs, autoSupplierPricing: false, panels: [{ id: 'primary-panel', brandModel: 'Old', powerW: 400, count: 10, unitPriceUSD: 103.32, selectedSupplierInfo: supplierInfo }] }) as LegacyProjectSpecs;
    const specs = withSupplier({ supplierName: 'old name', priceUSD: 1, supplierPriceId: 's-hi' });
    const patch = buildCatalogSelectionUpdate(specs, 'panel', panel);
    assert.equal(patch.panels?.[0].selectedSupplierInfo?.supplierPriceId, 's-hi');
    assert.equal(patch.panels?.[0].selectedSupplierInfo?.priceUSD, 120, 'price is refreshed from the matched supplier');
    assert.equal(patch.panels?.[0].unitPriceUSD, 103.32, 'manual mode keeps the engine default price, not the supplier price');
    const byName = buildCatalogSelectionUpdate(withSupplier({ supplierName: '  BETA ', priceUSD: 1 }), 'panel', panel);
    assert.equal(byName.panels?.[0].selectedSupplierInfo?.supplierPriceId, 's-lo');
  }
  { // a supplier the new item does not quote is dropped; other kinds' info survives
    const specs = { ...baseSpecs, panels: [{ id: 'p', brandModel: 'Old', powerW: 400, count: 10, selectedSupplierInfo: { supplierName: 'Gone', priceUSD: 1 } }], inverters: [{ id: 'i', brandModel: 'I', powerKW: 8, count: 1, selectedSupplierInfo: { supplierName: 'Keep', priceUSD: 2 } }] } as LegacyProjectSpecs;
    const patch = buildCatalogSelectionUpdate(specs, 'panel', panel);
    assert.notEqual(patch.panels?.[0].selectedSupplierInfo?.supplierName, 'Gone', 'el proveedor que no cotiza se suelta');
    assert.equal(patch.panels?.[0].selectedSupplierInfo?.supplierName, 'Beta', 'y el resolvedor único toma la oferta más barata del modelo nuevo (ADR 0006)');
    assert.equal(patch.panels?.[0].unitPriceUSD, 95);
    const bare = buildCatalogSelectionUpdate(specs, 'panel', catalogItem({ id: 'p9', type: 'panel', displayName: 'Sin ofertas' }));
    assert.equal(bare.panels?.[0].selectedSupplierInfo, undefined, 'sin ofertas no queda proveedor');
    assert.equal(patch.inverters, undefined, 'the inverter group is not part of the patch');
    assert.deepEqual(normalizeEquipmentEdit(specs, patch).inverters?.[0].selectedSupplierInfo, { supplierName: 'Keep', priceUSD: 2 });
  }
  { // auto pricing without supplier prices falls back to the manual branch
    const bare = catalogItem({ id: 'p2', type: 'panel', displayName: 'Bare' });
    const patch = buildCatalogSelectionUpdate({ ...baseSpecs, autoSupplierPricing: true }, 'panel', bare);
    assert.equal(patch.panels?.[0].powerW, 550, 'panel defaults');
    assert.equal(patch.panelEfficiency, 22);
    assert.equal(patch.tempCoeff, -0.29);
    assert.equal(patch.annualDegradation, 0.4);
    assert.equal(patch.panels?.[0].unitPriceUSD, undefined, 'sin oferta ni genérico: sin precio, nunca el del modelo anterior');
    assert.equal('unitPriceUSD' in patch.panels![0], true, 'el precio anterior se quita explícitamente');
  }
  { // ADR 0006 §5: oferta → genérico → sin precio; el genérico se copia en el grupo sin proveedor
    const bare = catalogItem({ id: 'p2', type: 'panel', displayName: 'Bare', powerW: 610 });
    const generic = { priceUSD: 88, observedAt: '2026-11-10T00:00:00.000Z', observationId: 'po-00000000-0000-4000-8000-000000000001' };
    const viaGeneric = buildCatalogSelectionUpdate({ ...baseSpecs, autoSupplierPricing: true }, 'panel', bare, generic);
    assert.equal(viaGeneric.panels?.[0].unitPriceUSD, 88);
    assert.equal(viaGeneric.panels?.[0].priceSource, 'generic');
    assert.deepEqual(viaGeneric.panels?.[0].genericPriceInfo, generic);
    assert.equal(viaGeneric.panels?.[0].selectedSupplierInfo, undefined, 'un genérico no tiene proveedor');
    const manualMode = buildCatalogSelectionUpdate({ ...baseSpecs, autoSupplierPricing: false }, 'panel', bare, generic);
    assert.equal(manualMode.panels?.[0].priceSource, 'generic', 'también en modo manual, sin proveedor que conservar');
    const offerWins = buildCatalogSelectionUpdate({ ...baseSpecs, autoSupplierPricing: true }, 'panel', panel, generic);
    assert.equal(offerWins.panels?.[0].unitPriceUSD, 95, 'la oferta gana sobre el genérico');
    assert.equal(offerWins.panels?.[0].priceSource, 'supplier');
    assert.equal(offerWins.panels?.[0].genericPriceInfo, undefined);
    // Un grupo genérico que pasa a un modelo sin oferta ni genérico no arrastra precio ni copia.
    const fromGeneric = normalizeEquipmentEdit({ ...baseSpecs, autoSupplierPricing: true }, viaGeneric);
    const other = catalogItem({ id: 'p3', type: 'panel', displayName: 'Other', powerW: 500 });
    const stale = buildCatalogSelectionUpdate(fromGeneric, 'panel', other);
    const next = normalizeEquipmentEdit(fromGeneric, stale).panels![0];
    assert.equal(next.unitPriceUSD, undefined, 'no arrastra el precio del modelo anterior');
    assert.equal(next.genericPriceInfo, undefined);
    assert.equal(next.priceSource, undefined);
    // Una oferta agotada o sin precio no cuenta (resolvedor único).
    const soldOut = catalogItem({ id: 'p4', type: 'panel', displayName: 'Agotado', powerW: 600, supplierPrices: [{ ...supplier('s-x', 'X', 70), stockStatus: 'out_of_stock' } as never] });
    assert.equal(buildCatalogSelectionUpdate({ ...baseSpecs, autoSupplierPricing: true }, 'panel', soldOut, generic).panels?.[0].priceSource, 'generic');
  }
  { // inverter and battery use their own mirror fields and defaults
    const inv = catalogItem({ id: 'i1', type: 'inverter', displayName: 'Inv 10K', powerKW: 10, supplierPrices: [supplier('i-1', 'Alfa', 2000)] });
    const invPatch = buildCatalogSelectionUpdate({ ...baseSpecs, autoSupplierPricing: true, inverterCount: 1 } as LegacyProjectSpecs, 'inverter', inv);
    assert.equal(invPatch.inverters?.[0].brandModel, 'Inv 10K');
    assert.equal(invPatch.inverters?.[0].powerKW, 10);
    assert.equal(invPatch.inverters?.[0].unitPriceUSD, 2000);
    assert.equal(invPatch.inverters?.[0].selectedSupplierInfo?.supplierName, 'Alfa');
    assert.equal(invPatch.inverters?.[0].catalogItemId, 'i1');
    const bareInv = buildCatalogSelectionUpdate(baseSpecs, 'inverter', catalogItem({ id: 'i2', type: 'inverter', displayName: 'Bare' }));
    assert.equal(bareInv.inverters?.[0].powerKW, 8);
    const bat = catalogItem({ id: 'b1', type: 'battery', displayName: 'Bat 10', capacityKWh: 10, dodPct: 80, batteryEfficiencyPct: 92, supplierPrices: [supplier('b-1', 'Beta', 1500)] });
    const batPatch = buildCatalogSelectionUpdate({ ...baseSpecs, autoSupplierPricing: true } as LegacyProjectSpecs, 'battery', bat);
    assert.equal(batPatch.batteries?.[0].brandModel, 'Bat 10');
    assert.equal(batPatch.batteries?.[0].capacityKWh, 10);
    assert.equal(batPatch.batteries?.[0].dodPct, 80);
    assert.equal(batPatch.batteries?.[0].efficiencyPct, 92);
    assert.equal(batPatch.batteries?.[0].unitPriceUSD, 1500);
    const bareBat = buildCatalogSelectionUpdate(baseSpecs, 'battery', catalogItem({ id: 'b2', type: 'battery', displayName: 'Bare' }));
    assert.equal(bareBat.batteries?.[0].capacityKWh, 16.08);
    assert.equal(bareBat.batteries?.[0].dodPct, 90);
    assert.equal(bareBat.batteries?.[0].efficiencyPct, 90, 'eficiencia por defecto única (antes 95 en el dock)');
  }
  { // The battery count in Manual mode goes through editEquipmentGroup like every other group edit, so
    // batteries[] is the only source (the legacy `batteryCount` mirror is not written).
    const specs = { hasBattery: true, batteryBrandModel: 'Bat', batteryCapacityKWh: 5, batteryCount: 2, batteries: [{ id: 'b', brandModel: 'Bat', capacityKWh: 5, count: 2 }] } as LegacyProjectSpecs;
    const manual = normalizeEquipmentEdit(specs, editEquipmentGroup(specs, 'battery', { type: 'update', index: 0, patch: { count: 7 } }));
    assert.equal(manual.batteries?.[0].count, 7, 'the group count follows the edit');
    assert.equal('batteryCount' in manual, false, 'the mirror is gone: the group is the only source');
  }
  // ── Load profile preview ───────────────────────────────────────────────────────────────────
  assert.equal(detectLoadProfilePreset(35), 'residential');
  assert.equal(detectLoadProfilePreset(75), 'commercial');
  assert.equal(detectLoadProfilePreset(90), 'industrial');
  assert.equal(detectLoadProfilePreset(50), 'custom');
  assert.equal(detectLoadProfilePreset(35.5), 'custom');
  const previewProject = (specs: Partial<LegacyProjectSpecs>) => ({
    client: { province: 'Santo Domingo', customMonthlyHSP: [5, 5, 5] },
    specs: { panelCount: 10, panelPowerW: 500, systemLosses: 20, hasBattery: false, ...specs },
  }) as unknown as ProjectSimulation;
  { // 5 kWp * 5 HSP * 0.8 = 20 kWh/d against 900 kWh/month = 30 kWh/d at 35% daytime
    const p = computeLoadProfilePreview(previewProject({ daytimeLoadRatio: 35 }), 'BTS2', 900);
    assert.equal(p.currentPreset, 'residential', 'preset is derived from the 35/75/90 ratio');
    close(p.avgDailyCons, 30);
    close(p.avgDailyProd, 20);
    close(p.solarDirectDaily, 10.5);
    close(p.gridImportDaily, 19.5);
    close(p.gridExportDaily, 9.5);
    close(p.bessDischargeDaily, 0);
    assert.equal(p.hasBattery, false);
    assert.equal(p.genDirectPct, 53);
    assert.equal(p.genBessPct, 0);
    assert.equal(p.genExportPct, 47);
    close(p.solarDirectPct, 35);
  }
  { // a 10 kWh battery at 90% DoD and 90% efficiency cycles 8.1 kWh/d of the 9.5 surplus
    const p = computeLoadProfilePreview(previewProject({ daytimeLoadRatio: 35, hasBattery: true, batteryCapacityKWh: 10, batteryCount: 1, batteryDOD: 90, batteryEfficiencyPct: 90 }), 'BTS2', 900);
    assert.equal(p.hasBattery, true);
    close(p.bessChargeDaily, 8.1);
    close(p.bessDischargeDaily, 8.1);
    close(p.totalSelfDaily, 18.6);
    close(p.gridImportDaily, 11.4);
    close(p.gridExportDaily, 1.4);
    assert.equal(p.genBessPct, 41);
    assert.equal(p.genExportPct, 6);
  }
  { // without a stored ratio the tariff recommendation applies; an explicit preset wins over detection
    const rec = computeLoadProfilePreview(previewProject({}), 'MTD1', 900);
    assert.equal(rec.currentDaytimeRatio, 90);
    assert.equal(rec.currentPreset, 'industrial');
    const explicit = computeLoadProfilePreview(previewProject({ daytimeLoadRatio: 35, loadProfilePreset: 'custom' }), 'BTS2', 900);
    assert.equal(explicit.currentPreset, 'custom');
    const fallback = computeLoadProfilePreview(previewProject({ daytimeLoadRatio: undefined, daytimeSelfConsumptionRatio: 75 }), 'BTS2', 900);
    assert.equal(fallback.currentDaytimeRatio, 75);
  }
  { // zero consumption never divides by zero
    const p = computeLoadProfilePreview(previewProject({ daytimeLoadRatio: 35 }), 'BTS2', 0);
    assert.equal(p.solarDirectPct, 0);
    assert.equal(p.gridImportPct, 0);
  }
  // ── Quotation adjustments ──────────────────────────────────────────────────────────────────
  const disc = (partial: Partial<CustomQuotationDiscount>): CustomQuotationDiscount => ({ id: 'd', description: '', type: 'fixed', value: 0, target: 'general', ...partial });
  close(discountAmountUSD(disc({ type: 'fixed', value: 250 }), 10000), 250);
  close(discountAmountUSD(disc({ type: 'fixed', value: -5 }), 10000), 0);
  close(discountAmountUSD(disc({ type: 'percentage', value: 12.5 }), 10000), 1250);
  close(discountAmountUSD(disc({ type: 'percentage', value: 150 }), 10000), 10000, 'percentage clamps to 100');
  close(discountAmountUSD(disc({ type: 'percentage', value: 3.333 }), 1000), 33.33, 'percentage rounds to cents');
  {
    const items = [
      { id: 'a', description: 'a', quantity: 2, unit: 'UD', unitPriceUSD: 100, exonerateITBIS: true },
      { id: 'b', description: 'b', quantity: 1, unit: 'UD', unitPriceUSD: 50, exonerateITBIS: false },
      { id: 'c', description: 'c', quantity: 3, unit: 'UD', unitPriceUSD: 10, applyITBIS: false },
    ] as CustomQuotationItem[];
    const r = computeQuotationAdjustments(items, [disc({ value: 500, target: 'equipment' }), disc({ type: 'percentage', value: 10 })], 10000);
    close(r.totalDiscountUSD, 1500);
    close(r.equipmentDiscountUSD, 500);
    close(r.itemsSubtotalUSD, 280);
    close(r.exoneratedITBISUSD, 200 * 0.18, 'exonerateITBIS wins; applyITBIS:false alone does not exonerate');
    close(r.chargedITBISUSD, 80 * 0.18);
    close(r.finalPriceUSD, 8500);
    close(computeQuotationAdjustments([], [disc({ value: 99999 })], 1000).finalPriceUSD, 0, 'final price never goes negative');
    const empty = computeQuotationAdjustments([], [], 0);
    assert.deepEqual([empty.totalDiscountUSD, empty.itemsSubtotalUSD, empty.finalPriceUSD], [0, 0, 0]);
  }
  // ── Pricing sync ───────────────────────────────────────────────────────────────────────────
  close(pricePerKWpFromWatt(1.15), 1150);
  close(pricePerKWpFromWatt(0.8765), 876.5);
  close(pricePerWattFromKWp(1234.5), 1.235);
  assert.deepEqual(wattPricePatch(1.08), { pricePerWattUSD: 1.08, pricePerKWpUSD: 1080 });
  assert.deepEqual(kwpPricePatch(950), { pricePerKWpUSD: 950, pricePerWattUSD: 0.95 });
  close(roundedWattPrice(undefined, 1.234), 1.23);
  close(roundedWattPrice(0, 1.15), 1.15);
  close(roundedWattPrice(1.056, 9), 1.06);
  close(roundedWattPrice(undefined), 0);
  close(marginPctFromMultiplier(1.25), 25);
  close(marginPctFromMultiplier(undefined), 25, 'default multiplier is 1.25');
  close(marginPctFromMultiplier(1.2349), 23.5);
  close(wholeMarginPctFromMultiplier(1.234), 23);
  close(multiplierFromMarginInput(25), 1.25);
  close(multiplierFromMarginInput(NaN), 1);
  close(multiplierFromMarginInput(-10), 1);
  close(multiplierFromMarginInput(12.3456), 1.123);
  close(multiplierFromQuickMargin(30), 1.3);
});

await section('ParameterDockSelectNavigation', async () => {
  // --- Normalización: sin acentos ni mayúsculas ---
  assert.equal(normalizeSearchText('  Peravia '), 'peravia');
  assert.equal(normalizeSearchText('María Trinidad Sánchez'), 'maria trinidad sanchez');
  assert.equal(normalizeSearchText('ÁÉÍÓÚ'), 'aeiou');
  // --- Teclas con el listbox cerrado ---
  for (const key of ['Enter', ' ', 'ArrowDown', 'ArrowUp']) assert.equal(resolveSelectKey(false, key), 'open', `abre con ${JSON.stringify(key)}`);
  assert.equal(resolveSelectKey(false, 'Escape'), null);
  assert.equal(resolveSelectKey(false, 'Tab'), null);
  assert.equal(resolveSelectKey(false, 'a'), 'typeahead', 'escribir abre y busca');
  // --- Teclas con el listbox abierto ---
  assert.equal(resolveSelectKey(true, 'Enter'), 'select');
  assert.equal(resolveSelectKey(true, ' '), 'select', 'espacio sin búsqueda en curso selecciona');
  assert.equal(resolveSelectKey(true, ' ', { typing: true }), 'typeahead', 'espacio durante una búsqueda es texto');
  assert.equal(resolveSelectKey(true, 'Escape'), 'close');
  assert.equal(resolveSelectKey(true, 'Tab'), 'close-tab');
  for (const key of ['ArrowDown', 'ArrowUp', 'Home', 'End', 'PageDown', 'PageUp']) assert.equal(resolveSelectKey(true, key), 'move', key);
  assert.equal(resolveSelectKey(true, 'q'), 'typeahead');
  assert.equal(resolveSelectKey(true, 'F5'), null);
  assert.equal(resolveSelectKey(true, 'a', { ctrl: true }), null, 'ctrl/meta no son búsqueda');
  assert.equal(resolveSelectKey(true, 'ArrowUp', { alt: true }), 'select', 'alt+flecha arriba confirma y cierra');
  assert.equal(resolveSelectKey(false, 'ArrowDown', { alt: true }), 'open');
  // --- Movimiento del índice activo ---
  assert.equal(moveActiveIndex(2, 'ArrowDown', 5), 3);
  assert.equal(moveActiveIndex(4, 'ArrowDown', 5), 4, 'sin vuelta al final');
  assert.equal(moveActiveIndex(0, 'ArrowUp', 5), 0, 'sin vuelta al inicio');
  assert.equal(moveActiveIndex(2, 'Home', 5), 0);
  assert.equal(moveActiveIndex(2, 'End', 5), 4);
  assert.equal(moveActiveIndex(1, 'PageDown', 32), 11);
  assert.equal(moveActiveIndex(30, 'PageDown', 32), 31);
  assert.equal(moveActiveIndex(3, 'PageUp', 32), 0);
  assert.equal(moveActiveIndex(-1, 'ArrowDown', 5), 0, 'sin activo, abajo va al primero');
  assert.equal(moveActiveIndex(-1, 'ArrowUp', 5), 4, 'sin activo, arriba va al último');
  assert.equal(moveActiveIndex(0, 'ArrowDown', 0), -1, 'lista vacía');
  assert.equal(moveActiveIndex(1, 'x', 5), 1, 'tecla ajena no mueve');
  // --- Type-ahead ---
  const provinces = ['Azua', 'Bahoruco', 'Barahona', 'Santiago', 'Santo Domingo', 'San Cristóbal', 'María Trinidad Sánchez', 'Sánchez Ramírez'];
  assert.equal(findTypeAheadMatch(provinces, 'b', 0), 1, 'primera que empieza por b');
  assert.equal(findTypeAheadMatch(provinces, 'bar', 0), 2, 'prefijo acumulado');
  assert.equal(findTypeAheadMatch(provinces, 'maria', 0), 6, 'sin acentos');
  assert.equal(findTypeAheadMatch(provinces, 'san c', 0), 5, 'prefijo con espacio');
  assert.equal(findTypeAheadMatch(provinces, 'santo', 0), 4);
  assert.equal(findTypeAheadMatch(provinces, 'zz', 0), -1, 'sin coincidencia');
  assert.equal(findTypeAheadMatch(provinces, '', 0), -1, 'búsqueda vacía');
  assert.equal(findTypeAheadMatch(provinces, 'sa', 3), 3, 'prefijo largo conserva la activa si coincide');
  assert.equal(findTypeAheadMatch(provinces, 's', 3), 4, 'una sola letra avanza a la siguiente coincidencia');
  assert.equal(findTypeAheadMatch(provinces, 's', 7), 3, 'y da la vuelta');
  assert.equal(findTypeAheadMatch(provinces, 'ss', 3), 4, 'misma letra repetida cicla');
  assert.equal(findTypeAheadMatch(provinces, 'sánchez', 0), 7, 'normaliza el buffer');
  // --- Buffer del type-ahead: expira a los 700 ms ---
  {
    const first = extendTypeAhead({ buffer: '', at: 0 }, 'b', 1000);
    assert.deepEqual(first, { buffer: 'b', at: 1000 });
    const second = extendTypeAhead(first, 'a', 1500);
    assert.equal(second.buffer, 'ba', 'dentro de la ventana acumula');
    const stale = extendTypeAhead(second, 's', 1500 + 701);
    assert.equal(stale.buffer, 's', 'fuera de la ventana reinicia');
    assert.equal(extendTypeAhead({ buffer: 'B', at: 0 }, 'A', 10).buffer, 'ba', 'en minúsculas');
  }
  // --- Posición del popover: debajo si cabe, arriba si no, siempre dentro de la ventana ---
  {
    const viewport = { width: 800, height: 700 };
    const below = placePopover({ top: 100, bottom: 132, left: 40, width: 220 }, viewport, 280);
    assert.equal(below.placement, 'bottom');
    assert.equal(below.top, 136, 'a 4 px del disparador');
    assert.equal(below.left, 40);
    assert.equal(below.minWidth, 220, 'al menos el ancho del disparador');
    assert.equal(below.maxHeight, 280);
    const flipped = placePopover({ top: 600, bottom: 632, left: 40, width: 220 }, viewport, 280);
    assert.equal(flipped.placement, 'top', 'sin espacio abajo se abre hacia arriba');
    assert.equal(flipped.bottom, 700 - 600 + 4, 'anclado por su borde inferior');
    assert.equal(flipped.maxHeight, 280);
    const tight = placePopover({ top: 150, bottom: 182, left: 40, width: 220 }, { width: 800, height: 400 }, 280);
    assert.equal(tight.placement, 'bottom', 'si abajo cabe más que arriba, abajo');
    assert.ok(tight.maxHeight <= 400 - 186 - 8, 'el máximo respeta el borde de la ventana');
    assert.ok(tight.maxHeight >= 96, 'altura mínima usable');
    const right = placePopover({ top: 100, bottom: 132, left: 700, width: 220 }, viewport, 280);
    assert.ok(right.left + 220 <= 800 - 8, 'no se sale por la derecha');
    const leftEdge = placePopover({ top: 100, bottom: 132, left: -20, width: 220 }, viewport, 280);
    assert.equal(leftEdge.left, 8, 'no se sale por la izquierda');
  }
});

await section('ParameterDockContainer', async () => {
  const h = React.createElement;
  const noop = () => {};
  const memory = () => {
    const data = new Map<string, string>();
    return { data, getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
  };
  const broken = {
    getItem: (): string | null => { throw new Error('bloqueado'); },
    setItem: (): void => { throw new Error('cuota'); },
  };
  // Abrir y cerrar
  {
    let s = allSections(false);
    assert.equal(allSectionsOpen(s), false);
    s = toggleSection(s, 'rates');
    assert.equal(s.rates, true);
    assert.equal(s.client, false);
    assert.equal(allSectionsOpen(s), false, 'parcial no cuenta como todo abierto');
    assert.deepEqual(toggleAll(s), allSections(true), 'parcial: «todo» expande');
    assert.deepEqual(toggleAll(allSections(true)), allSections(false), 'todo abierto: colapsa');
    assert.deepEqual(toggleAll(allSections(false)), allSections(true));
    s = toggleSection(s, 'rates');
    assert.equal(s.rates, false);
    assert.deepEqual([...DOCK_SECTION_KEYS], ['client', 'rates', 'equipment', 'costs', 'financials']);
  }
  // Persistencia por usuario
  {
    const storage = memory();
    assert.deepEqual(loadOpenSections('u1', storage), allSections(false), 'sin dato guardado: todo cerrado');
    assert.equal(saveOpenSections({ ...allSections(false), costs: true }, 'u1', storage), true);
    assert.equal(loadOpenSections('u1', storage).costs, true);
    assert.equal(loadOpenSections('u2', storage).costs, false, 'cada usuario tiene su estado');
    assert.notEqual(dockStorageKey('u1'), dockStorageKey('u2'));
    assert.equal(dockStorageKey(undefined), dockStorageKey(null));
    storage.data.set(dockStorageKey('u3'), '{no es json');
    assert.deepEqual(loadOpenSections('u3', storage), allSections(false), 'JSON corrupto ignorado');
    storage.data.set(dockStorageKey('u4'), '[1,2]');
    assert.deepEqual(loadOpenSections('u4', storage), allSections(false), 'forma inválida ignorada');
    storage.data.set(dockStorageKey('u5'), JSON.stringify({ client: true, rates: 'sí', extra: true }));
    assert.deepEqual(loadOpenSections('u5', storage), { ...allSections(false), client: true }, 'solo true de claves conocidas');
  }
  // localStorage falla: no lanza
  {
    assert.deepEqual(loadOpenSections('u1', broken), allSections(false));
    assert.equal(saveOpenSections(allSections(true), 'u1', broken), false);
    assert.deepEqual(loadOpenSections('u1', null), allSections(false));
    assert.equal(saveOpenSections(allSections(true), 'u1', null), false);
    assert.doesNotThrow(() => loadOpenSections('u1'), 'sin localStorage global tampoco lanza');
  }
  // Contadores de Finanzas
  {
    assert.deepEqual(financialsBadge({}), { items: 0, discounts: 0, label: '' });
    assert.equal(financialsBadge({ customItems: [1], customDiscounts: [] }).label, '1 ítem personalizado');
    assert.equal(financialsBadge({ customItems: [1, 2], customDiscounts: [1] }).label, '2 ítems personalizados, 1 descuento');
  }
  // Panel
  {
    const panel = (open: ReturnType<typeof allSections>, badge = financialsBadge({ customItems: [1, 2], customDiscounts: [1] })) =>
      renderToStaticMarkup(h(ParameterDockPanel, {
        open,
        onToggle: noop,
        onToggleAll: noop,
        financialsBadge: badge,
        renderBody: (key: string) => h('p', { 'data-body': key }, key),
      }));
    const closed = panel(allSections(false));
    assert.match(closed, /PARÁMETROS/);
    for (const k of DOCK_SECTION_KEYS) {
      assert.match(closed, new RegExp(`id="dock-${k}-body"[^>]*hidden[^>]*><p data-body="${k}"`), `${k}: cuerpo montado pero oculto al colapsar`);
    }
    assert.equal((closed.match(/aria-expanded="false"/g) ?? []).length, 5);
    assert.doesNotMatch(closed, /aria-expanded="true"/);
    for (const t of ['Proyecto y cliente', 'Tarifas', 'Equipos y precios', 'Margen y mano de obra', 'Finanzas']) assert.ok(closed.includes(t), t);
    assert.ok(closed.indexOf('Proyecto y cliente') < closed.indexOf('Tarifas') && closed.indexOf('Tarifas') < closed.indexOf('Equipos y precios')
      && closed.indexOf('Equipos y precios') < closed.indexOf('Margen y mano de obra') && closed.indexOf('Margen y mano de obra') < closed.indexOf('Finanzas'), 'orden actual');
    assert.match(closed, /2 ítems personalizados, 1 descuento/, 'badge de Finanzas');
    assert.match(closed, /Expandir todo/);
    const opened = panel({ ...allSections(false), rates: true });
    assert.equal((opened.match(/aria-expanded="true"/g) ?? []).length, 1);
    assert.match(opened, /Expandir todo/, 'parcialmente abierto sigue ofreciendo expandir');
    assert.doesNotMatch(opened, /Colapsar todo/);
    assert.match(panel(allSections(true)), /Colapsar todo/);
    assert.doesNotMatch(panel(allSections(true), financialsBadge({})), /personalizado/);
  }
  // Contratos del contenedor
  {
    const sidebar = readFileSync('src/components/simulator/sidebar/ParameterSidebar.tsx', 'utf8');
    // El piso de 380 px y la cesión en ventanas estrechas viven en sidebarWidth.ts (testDesktopMultitasking).
    assert.match(sidebar, /width: parameterSidebarCssWidth\(sidebarWidth\)/);
    assert.match(sidebar, /onMouseDown/);
    for (const f of ['Client', 'Rates', 'Equipment', 'Pricing', 'Financials']) {
      const src = readFileSync(`src/components/simulator/sidebar/${f}ParamsSection.tsx`, 'utf8');
      assert.doesNotMatch(src, /isOpen|onToggle/, `${f}: sin prop isOpen/onToggle`);
    }
  }
});

await section('ParameterDockUi', async () => {
  const h = React.createElement;
  const noop = () => {};
  const render = (node: React.ReactElement) => renderToStaticMarkup(node);
  // --- Tokens: every --pd-* variable exists for light and dark and is registered in Tailwind ---
  {
    const css = readFileSync('src/index.css', 'utf8');
    const light = css.match(/:root\s*\{([^}]*--pd-[^}]*)\}/)?.[1] ?? '';
    const dark = css.match(/\.dark\s*\{([^}]*--pd-[^}]*)\}/)?.[1] ?? '';
    const names = (block: string) => [...block.matchAll(/(--pd-[a-z-]+)\s*:/g)].map(m => m[1]).sort();
    assert.ok(names(light).length >= 20, 'tokens claros definidos');
    assert.deepEqual(names(dark), names(light), 'cada token claro tiene su par oscuro');
    assert.match(light, /--pd-accent:\s*#047857/);
    assert.match(light, /--pd-on-accent:\s*#ffffff/);
    assert.match(dark, /--pd-accent:\s*#10b981/);
    assert.match(dark, /--pd-on-accent:\s*#052e1c/);
    assert.match(dark, /--pd-panel:\s*#18181b/);
    const config = readFileSync('tailwind.config.js', 'utf8');
    for (const name of names(light)) {
      assert.ok(config.includes(`var(${name})`), `${name} registrado en tailwind.config.js`);
    }
  }
  // --- SelectField: la animación del panel no usa opacity (si no corre, el panel debe seguir visible) ---
  {
    const css = readFileSync('src/index.css', 'utf8');
    const keyframes = css.match(/@keyframes pd-select-in\s*\{([\s\S]*?\n\})/)?.[1] ?? '';
    assert.ok(keyframes.includes('transform'), 'keyframes pd-select-in definidos');
    assert.doesNotMatch(keyframes, /opacity/, 'pd-select-in no toca opacity');
  }
  // --- ParamSection: header button with aria-expanded / aria-controls, collapsible body, optional badge ---
  {
    const open = render(h(ParamSection, { id: 'cli', title: 'Proyecto y cliente', icon: h('svg', { 'data-icon': 'user' }), open: true, onToggle: noop }, h('p', null, 'cuerpo')));
    assert.match(open, /<button[^>]*aria-expanded="true"[^>]*aria-controls="cli-body"/);
    assert.match(open, /id="cli-body"/);
    assert.match(open, /Proyecto y cliente/);
    assert.match(open, /cuerpo/);
    assert.match(open, /h-12/, 'encabezado de 48 px');
    assert.match(open, /h-7 w-7/, 'cuadro de ícono de 28 px');
    assert.match(open, /dark:border-pd-icon-tile-border/);
    assert.doesNotMatch(open.match(/<h2.*<\/h2>/)![0], /<p[ >]/, 'sin subtítulo en el encabezado');
    const closed = render(h(ParamSection, { id: 'cli', title: 'Proyecto y cliente', icon: null, open: false, onToggle: noop }, h('p', null, 'cuerpo')));
    assert.match(closed, /aria-expanded="false"/);
    assert.match(closed, /id="cli-body"[^>]*hidden/, 'cuerpo oculto con hidden pero presente para aria-controls');
    assert.doesNotMatch(open, /aria-label="[^"]*elementos"/, 'sin badge por defecto');
    const badged = render(h(ParamSection, { id: 'fin', title: 'Finanzas', icon: null, open: true, onToggle: noop, badge: '3 · 1', badgeLabel: '3 ítems y 1 descuento' }, null));
    assert.match(badged, /aria-label="3 ítems y 1 descuento"/);
    assert.match(badged, />3 · 1</);
  }
  // --- ParamRow / StackedField: label bound with htmlFor, 172px control column ---
  {
    const row = render(h(ParamRow, { label: 'Precio kWh', htmlFor: 'kwh' }, h('input', { id: 'kwh' })));
    assert.match(row, /<label[^>]*for="kwh"[^>]*>Precio kWh<\/label>/);
    assert.match(row, /172px/);
    assert.match(row, /text-pd-muted/);
    const groupRow = render(h(ParamRow, { label: 'Inyección cero', labelId: 'iz' }, h('div', null)));
    assert.match(groupRow, /<span[^>]*id="iz"[^>]*>Inyección cero<\/span>/, 'sin htmlFor la etiqueta es un span referenciable');
    const stacked = render(h(StackedField, { label: 'Dirección', htmlFor: 'dir' }, h('input', { id: 'dir' })));
    assert.match(stacked, /<label[^>]*for="dir"[^>]*>Dirección<\/label>/);
    assert.match(stacked, /mb-1\.5/);
  }
  // --- Field: affixes, locked (dashed), disabled readable text, right slot ---
  {
    const plain = render(h(Field, { id: 'a', value: '25', onChange: noop, suffix: '%' }));
    assert.match(plain, /<input[^>]*id="a"[^>]*value="25"/);
    assert.match(plain, />%</);
    assert.match(plain, /bg-pd-field/);
    assert.match(plain, /border-pd-field-border/);
    assert.match(plain, /h-8/);
    assert.doesNotMatch(plain, /border-dashed/);
    const prefixed = render(h(Field, { id: 'b', value: '0.220', onChange: noop, prefix: '$', mono: true }));
    assert.match(prefixed, />\$</);
    assert.match(prefixed, /font-mono/);
    const locked = render(h(Field, { id: 'c', value: 'SP-2026-143', onChange: noop, locked: true, mono: true }));
    assert.match(locked, /border-dashed/);
    assert.match(locked, /bg-pd-field-ro/);
    assert.match(locked, /<input[^>]*\sdisabled=""/);
    assert.match(locked, /disabled:\[-webkit-text-fill-color:var\(--pd-strong\)\]/, 'texto deshabilitado legible');
    const disabled = render(h(Field, { id: 'd', value: '0', onChange: noop, disabled: true }));
    assert.match(disabled, /<input[^>]*\sdisabled=""/);
    assert.doesNotMatch(disabled, /border-dashed/);
    const slot = render(h(Field, { id: 'e', value: '0.220', onChange: noop, right: h(WarnChip, { title: 'Aplicar tarifa oficial $0.217', onClick: noop }, '0.217') }));
    assert.match(slot, /<button[^>]*title="Aplicar tarifa oficial \$0.217"[^>]*>0.217<\/button>/);
    assert.match(slot, /bg-pd-warn-bg/);
    assert.match(slot, /text-pd-warn-text/);
    assert.equal(fieldDisplayValue(null, 0.22, true), 0.22, 'sin teclear se ve el valor guardado');
    assert.equal(fieldDisplayValue('', 0, true), '', 'borrar no reinserta el 0');
    assert.equal(fieldDisplayValue('0.', 0, true), '0.', 'el punto decimal a medio escribir se conserva');
    assert.equal(fieldDisplayValue('0.185', 0.185, true), '0.185');
    assert.equal(fieldDisplayValue('0.185', 0.22, true), 0.22, 'deshacer o el chip con el foco puesto muestran el valor nuevo');
    assert.equal(fieldDisplayValue('0.10', 0.1, true), '0.10', 'un cero decimal a medio escribir se conserva');
    assert.equal(fieldDisplayValue('05', 5, true), 5, 'un número ya confirmado se ve normalizado');
    assert.equal(fieldDisplayValue('8095551234', '809-555-1234', false), '809-555-1234', 'el formato en vivo del padre sigue mandando');
    const action = render(h(Field, { id: 'f', value: '22/10/2026', onChange: noop, right: h(FieldAction, { onClick: noop }, 'Hoy') }));
    assert.match(action, /text-pd-accent/);
    assert.match(action, />Hoy</);
  }
  // --- SelectField: listbox propio (combobox select-only), flecha dentro del botón, insignia ---
  {
    const html = render(h(SelectField, {
      id: 'prov', value: 'sd', onChange: noop, badge: '5.28',
      options: [{ value: 'sd', label: 'Santo Domingo' }, { value: 'st', label: 'Santiago' }],
    }));
    assert.doesNotMatch(html, /<select|<option/, 'ya no es el select nativo');
    const trigger = html.match(/<button[^>]*>/)?.[0] ?? '';
    assert.match(trigger, /id="prov"/, 'el label externo apunta al disparador');
    assert.match(trigger, /type="button"/);
    assert.match(trigger, /role="combobox"/);
    assert.match(trigger, /aria-haspopup="listbox"/);
    assert.match(trigger, /aria-expanded="false"/);
    assert.match(html, /<button[^>]*>[\s\S]*Santo Domingo[\s\S]*5\.28[\s\S]*<svg[^>]*aria-hidden="true"[\s\S]*<\/button>/, 'texto, insignia y flecha dentro del botón');
    assert.doesNotMatch(html, /role="listbox"/, 'cerrado: sin panel');
    assert.match(html, /font-mono/);
    const labelled = render(h(SelectField, { value: 'a', onChange: noop, ariaLabel: 'Perfil de carga', options: [{ value: 'a', label: 'Residencial' }] }));
    assert.match(labelled, /aria-label="Perfil de carga"/);
    const off = render(h(SelectField, { value: 'a', onChange: noop, ariaLabel: 'x', disabled: true, options: [{ value: 'a', label: 'A' }] }));
    assert.match(off.match(/<button[^>]*>/)?.[0] ?? '', /\sdisabled=""/);
    const unknown = render(h(SelectField, { value: 'zz', onChange: noop, ariaLabel: 'x', options: [{ value: 'a', label: 'A' }] }));
    assert.match(unknown, /<button/, 'valor fuera de la lista no rompe el render');
    const hinted = render(h(SelectField, { value: 'a', onChange: noop, ariaLabel: 'x', defaultOpen: true, options: [{ value: 'a', label: 'A', hint: '5.1' }, { value: 'b', label: 'B', hint: '4.9' }] }));
    assert.match(hinted, /aria-expanded="true"/);
  }
  // --- ToggleGroup: radiogroup, exactly one radio checked, accent fill on the active one ---
  {
    const html = render(h(ToggleGroup, {
      ariaLabel: 'Inyección cero', value: false, onChange: noop,
      options: [{ value: true, label: 'Sí' }, { value: false, label: 'No' }],
    }));
    assert.match(html, /role="radiogroup"[^>]*aria-label="Inyección cero"/);
    assert.equal((html.match(/role="radio"/g) ?? []).length, 2);
    assert.equal((html.match(/aria-checked="true"/g) ?? []).length, 1);
    assert.match(html, /aria-checked="true"[^>]*class="[^"]*bg-pd-accent[^"]*text-pd-on-accent[^"]*"[^>]*>No</);
    assert.match(html, /aria-checked="false"[^>]*class="[^"]*bg-pd-field[^"]*text-pd-muted[^"]*"[^>]*>Sí</);
    assert.match(html, /grid-cols-2/);
    const three = render(h(ToggleGroup, { ariaLabel: 'Perfil', value: 'b', onChange: noop, options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }, { value: 'c', label: 'C' }] }));
    assert.match(three, /grid-cols-3/);
    const off = render(h(ToggleGroup, { ariaLabel: 'x', value: 'a', onChange: noop, disabled: true, options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }] }));
    assert.equal((off.match(/disabled=""/g) ?? []).length, 2, 'todos los botones deshabilitados');
    assert.match(off, /disabled:opacity-50/);
  }
  // --- Teclado: borrador del Stepper y navegación por flechas del radiogroup ---
  {
    assert.equal(commitStepperDraft('25', 10, 10, 50), 25);
    assert.equal(commitStepperDraft('', 12, 10, 50), 12, 'vacío vuelve al valor actual');
    assert.equal(commitStepperDraft('abc', 12, 10, 50), 12);
    assert.equal(commitStepperDraft('2', 12, 10, 50), 10, 'se limita solo al confirmar');
    assert.equal(commitStepperDraft('99', 12, 10, 50), 50);
    assert.deepEqual(fieldMenuKey(false, 'ArrowDown', -1, 2), { type: 'open', focus: 0 });
    assert.deepEqual(fieldMenuKey(false, 'ArrowUp', -1, 2), { type: 'open', focus: 1 }, 'flecha arriba abre en el último');
    assert.equal(fieldMenuKey(false, 'Enter', -1, 2), null, 'Enter y Espacio los resuelve el botón nativo');
    assert.deepEqual(fieldMenuKey(true, 'ArrowDown', 0, 2), { type: 'focus', index: 1 });
    assert.deepEqual(fieldMenuKey(true, 'End', 0, 3), { type: 'focus', index: 2 });
    assert.deepEqual(fieldMenuKey(true, 'Escape', 0, 2), { type: 'close' });
    assert.equal(fieldMenuKey(true, ' ', 0, 2), null);
    assert.equal(fieldMenuKey(false, 'ArrowUp', -1, 0), null, 'sin ítems no se abre un panel vacío');
    const menu = render(h(FieldMenu, { ariaLabel: 'Opciones', attention: true, items: [{ label: 'Aplicar', onSelect: noop }] }));
    assert.match(menu, /<button[^>]*aria-haspopup="menu"[^>]*aria-expanded="false"[^>]*aria-label="Opciones"/);
    assert.doesNotMatch(menu, /aria-activedescendant/, 'el foco entra en los ítems: sin activedescendant en un botón');
    assert.match(menu, /bg-pd-warn-text/, 'punto ámbar con atención');
    assert.doesNotMatch(render(h(FieldMenu, { ariaLabel: 'Opciones', items: [] })), /bg-pd-warn-text/);
    assert.equal(nextRadioIndex(0, 'ArrowRight', 3), 1);
    assert.equal(nextRadioIndex(2, 'ArrowDown', 3), 0, 'da la vuelta');
    assert.equal(nextRadioIndex(0, 'ArrowLeft', 3), 2);
    assert.equal(nextRadioIndex(1, 'Home', 3), 0);
    assert.equal(nextRadioIndex(1, 'End', 3), 2);
    assert.equal(nextRadioIndex(1, 'a', 3), null);
    const group = render(h(ToggleGroup, { ariaLabel: 'x', value: 'b', onChange: noop, options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }] }));
    assert.match(group, /tabindex="-1"[^>]*>A</);
    assert.match(group, /tabindex="0"[^>]*>B</);
    const none = render(h(ToggleGroup, { ariaLabel: 'x', value: 'z', onChange: noop, options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }] }));
    assert.match(none, /tabindex="0"[^>]*>A</, 'sin selección el primero es la parada de tabulador');
  }
  // --- SquareSwitch: role=switch, 34x20, 5px corners, 3px knob ---
  {
    const on = render(h(SquareSwitch, { checked: true, onChange: noop, ariaLabel: 'Auto-calcular paneles' }));
    assert.match(on, /role="switch"/);
    assert.match(on, /aria-checked="true"/);
    assert.match(on, /aria-label="Auto-calcular paneles"/);
    assert.match(on, /w-\[34px\]/);
    assert.match(on, /h-5/);
    assert.match(on, /rounded-\[5px\]/);
    assert.match(on, /rounded-\[3px\]/);
    assert.match(on, /bg-pd-accent/);
    assert.match(on, /justify-end/);
    assert.match(on, /bg-pd-on-accent/);
    assert.match(on, /dark:shadow-/);
    const off = render(h(SquareSwitch, { checked: false, onChange: noop, ariaLabel: 'x', disabled: true }));
    assert.match(off, /aria-checked="false"/);
    assert.match(off, /bg-pd-switch-off/);
    assert.match(off, /bg-pd-knob/);
    assert.doesNotMatch(off, /justify-end/);
    assert.match(off, /<button[^>]*\sdisabled=""/);
  }
  // --- Stepper: group + label, bounds disable the buttons, disabled disables everything ---
  {
    const mid = render(h(Stepper, { value: 5, onChange: noop, ariaLabel: 'Cantidad de paneles', min: 1, max: 10 }));
    assert.match(mid, /role="group"[^>]*aria-label="Cantidad de paneles"/);
    assert.match(mid, /aria-label="Menos"/);
    assert.match(mid, /aria-label="Más"/);
    assert.match(mid, /<input[^>]*aria-label="Cantidad"[^>]*value="5"/);
    assert.match(mid, /font-mono/);
    assert.doesNotMatch(mid, /disabled=""/);
    const atMin = render(h(Stepper, { value: 1, onChange: noop, ariaLabel: 'c', min: 1, max: 10 }));
    assert.match(atMin, /aria-label="Menos"[^>]*\sdisabled=""/);
    assert.doesNotMatch(atMin, /aria-label="Más"[^>]*\sdisabled=""/);
    const atMax = render(h(Stepper, { value: 10, onChange: noop, ariaLabel: 'c', min: 1, max: 10 }));
    assert.match(atMax, /aria-label="Más"[^>]*\sdisabled=""/);
    const off = render(h(Stepper, { value: 14, onChange: noop, ariaLabel: 'c', disabled: true }));
    assert.equal((off.match(/disabled=""/g) ?? []).length, 3, 'menos, entrada y más deshabilitados');
    assert.match(off, /disabled:\[-webkit-text-fill-color:var\(--pd-text\)\]/);
  }
  // --- ChipGroup: buttons with aria-pressed, accent fill on the selected value ---
  {
    const html = render(h(ChipGroup, {
      ariaLabel: 'Márgenes sugeridos', value: 25, onChange: noop,
      options: [10, 15, 20, 25, 30, 35].map(v => ({ value: v, label: String(v) })),
    }));
    assert.match(html, /role="group"[^>]*aria-label="Márgenes sugeridos"/);
    assert.equal((html.match(/aria-pressed="true"/g) ?? []).length, 1);
    assert.equal((html.match(/aria-pressed="false"/g) ?? []).length, 5);
    assert.match(html, /aria-pressed="true"[^>]*class="[^"]*bg-pd-accent[^"]*"[^>]*>25</);
    assert.match(html, /repeat\(6,/);
    const none = render(h(ChipGroup, { ariaLabel: 'x', value: 99, onChange: noop, options: [{ value: 1, label: '1' }] }));
    assert.doesNotMatch(none, /aria-pressed="true"/);
  }
  // --- SubHeader: uppercase 11px heading, accessible icon/text actions ---
  {
    const html = render(h(SubHeader, { title: 'Paneles', action: h(SubHeaderIconButton, { label: 'Agregar modelo de panel', onClick: noop, icon: h('svg', null) }) }));
    assert.match(html, /<h3[^>]*>Paneles<\/h3>/);
    assert.match(html, /uppercase/);
    assert.match(html, /tracking-\[0\.08em\]/);
    assert.match(html, /text-\[11px\]/);
    assert.match(html, /<button[^>]*aria-label="Agregar modelo de panel"/);
    const text = render(h(SubHeader, { title: 'Identificadores', action: h(SubHeaderTextButton, { onClick: noop, pressed: true }, 'Bloqueado') }));
    assert.match(text, /aria-pressed="true"/);
    assert.match(text, />Bloqueado</);
    assert.match(text, /border-pd-outline/);
    const bare = render(h(SubHeader, { title: 'Batería (BESS)' }));
    assert.doesNotMatch(bare, /<button/);
  }
  // --- ItemCard: editable title, trash with aria-label, optional trailing, no header when bare ---
  {
    const html = render(h(ItemCard, {
      title: 'Cierre especial', onTitleChange: noop, titleLabel: 'Motivo', onRemove: noop, removeLabel: 'Eliminar descuento',
      trailing: h('span', null, '−$250.00'),
    }, h('div', null, 'detalle')));
    assert.match(html, /<input[^>]*aria-label="Motivo"[^>]*value="Cierre especial"/);
    assert.match(html, /<button[^>]*aria-label="Eliminar descuento"/);
    assert.match(html, /text-pd-negative|hover:text-pd-negative/);
    assert.match(html, /−\$250\.00/);
    assert.match(html, /detalle/);
    assert.match(html, /bg-pd-item/);
    assert.match(html, /border-pd-border/);
    const readOnlyTitle = render(h(ItemCard, { title: 'Modelo 2', onRemove: noop, removeLabel: 'Eliminar modelo' }, null));
    assert.doesNotMatch(readOnlyTitle, /<input/);
    assert.match(readOnlyTitle, /Modelo 2/);
    const bare = render(h(ItemCard, null, h('div', null, 'solo cuerpo')));
    assert.doesNotMatch(bare, /<button|<input/);
    assert.match(bare, /solo cuerpo/);
  }
  // --- StatStrip: 2 or 3 mono values, accent tone only when asked ---
  {
    const three = render(h(StatStrip, { items: [{ label: 'DC', value: '8.82 kWp' }, { label: 'AC', value: '8.0 kW' }, { label: 'DC/AC', value: '1.10' }] }));
    assert.match(three, /grid-cols-3/);
    assert.match(three, /<dt[^>]*>DC<\/dt>/);
    assert.match(three, /<dd[^>]*font-mono[^>]*>8\.82 kWp<\/dd>/);
    assert.doesNotMatch(three, /text-pd-accent/);
    const two = render(h(StatStrip, { items: [{ label: 'Venta /Wp', value: '$1.08', tone: 'accent' }, { label: 'Costo /Wp', value: '$0.86' }] }));
    assert.match(two, /grid-cols-2/);
    assert.match(two, /text-pd-accent[^"]*"[^>]*>\$1\.08/);
    assert.match(two, /bg-pd-item/);
  }
  // --- EnergyLegend: solar / battery / grid with their own tokens, kWh/day on the right ---
  {
    const html = render(h(EnergyLegend, {
      segments: [{ kind: 'solar', label: 'Solar', percent: 35 }, { kind: 'bess', label: 'Batería', percent: 10 }, { kind: 'grid', label: 'Red', percent: 55 }],
      total: '29.6 kWh/d',
    }));
    assert.match(html, /bg-pd-solar/);
    assert.match(html, /bg-pd-bess/);
    assert.match(html, /bg-pd-grid/);
    assert.match(html, /Solar <b[^>]*font-mono[^>]*>35%<\/b>/);
    assert.match(html, /Red <b[^>]*>55%<\/b>/);
    assert.match(html, /29\.6 kWh\/d/);
    assert.match(html, /aria-hidden="true"/, 'las muestras de color son decorativas');
    const noBess = render(h(EnergyLegend, { segments: [{ kind: 'solar', label: 'Solar', percent: 35 }, { kind: 'grid', label: 'Red', percent: 65 }] }));
    assert.doesNotMatch(noBess, /bg-pd-bess/);
  }
  // --- InfoTip: icon button with a short aria-label, tooltip (full text) described by it ---
  {
    const html = render(h(InfoTip, { text: 'Ley 57-07: crédito del 40% sobre equipos en 3 cuotas.' }));
    assert.match(html, /<button[^>]*aria-label="Más información"/, 'nombre accesible corto');
    assert.doesNotMatch(html, /aria-label="[^"]*Ley 57-07/, 'el texto largo no se repite en el aria-label');
    assert.match(render(h(InfoTip, { text: 'x', label: 'Más información: Cargo' })), /aria-label="Más información: Cargo"/, 'etiqueta contextual opcional');
    assert.match(render(h(ParamRow, { label: 'Cargo', htmlFor: 'c', hint: h(InfoTip, { text: 'x' }) }, h('input', { id: 'c' }))), /<label[^>]*>Cargo<\/label>.*role="tooltip"/, 'el ⓘ de ParamRow va junto a la etiqueta, fuera del control');
    assert.match(html, /aria-describedby="([^"]+)"/);
    const id = html.match(/aria-describedby="([^"]+)"/)![1];
    assert.match(html, new RegExp(`role="tooltip"[^>]*id="${id.replace(/[:]/g, '\\$&')}"|id="${id.replace(/[:]/g, '\\$&')}"[^>]*role="tooltip"`));
    assert.match(html, /\bfixed\b/, 'posición fija: no lo recorta el overflow del dock');
    assert.match(html, /invisible/, 'cerrado por defecto');
    assert.match(html, /Ley 57-07: crédito del 40% sobre equipos en 3 cuotas\.<\/span>/);
  }
  // --- InfoTip: el tooltip va en un portal a body, por encima de la barra lateral (z-40) y de los menús (z-[1100]) ---
  {
    const source = readFileSync('src/components/simulator/params/ui/InfoTip.tsx', 'utf8');
    assert.match(source, /closest\('dialog'\) \?\? document\.body[\s\S]*createPortal\(tooltip, host\)/, 'portal a body, o al diálogo modal que lo contiene');
    assert.match(source, /z-\[1200\]/, 'por encima de menús y barra lateral');
    assert.match(source, /document\.addEventListener\('keydown'[\s\S]*document\.removeEventListener\('keydown'/, 'Escape a nivel de documento mientras está abierto, con limpieza');
    assert.match(source, /addEventListener\('scroll', onScroll, true\)[\s\S]*removeEventListener\('scroll', onScroll, true\)/, 'scroll en captura de cualquier ancestro');
    assert.match(source, /movesAnchor = scrollMovesAnchor\(event\.target, button\)[\s\S]*focused = document\.activeElement === button[\s\S]*scrollReaction\(\{ movesAnchor, focused/, 'la reacción al scroll depende de si mueve el ⓘ y de si el ⓘ tiene el foco');
    assert.match(source, /reaction === 'follow'\) place\(\)[\s\S]*reaction === 'close'\) setDismissed\(true\)/, 'con foco sigue al ⓘ; abierto con puntero se cierra');
    assert.match(source, /addEventListener\('resize', onResize\)[\s\S]*removeEventListener\('resize', onResize\)/, 'redimensionar la ventana también lo cierra');
    assert.match(source, /aria-describedby=\{id\}/, 'el botón sigue describiéndose con el tooltip');
  }
  // --- InfoTip: ¿el scroll mueve el ⓘ? (ventana, documento o un ancestro sí; un contenedor ajeno no) ---
  {
    const anchor = { name: 'ⓘ' };
    const node = (...inside: object[]) => ({ contains: (other: unknown) => inside.includes(other as object) });
    assert.equal(scrollMovesAnchor(node(anchor), anchor), true, 'scroll del dock (ancestro del ⓘ): se cierra');
    assert.equal(scrollMovesAnchor({}, anchor), true, 'scroll de la ventana (sin contains): se cierra');
    assert.equal(scrollMovesAnchor(null, anchor), true, 'sin destino conocido: se cierra por seguridad');
    assert.equal(scrollMovesAnchor(node(), anchor), false, 'un contenedor que no contiene el ⓘ (otra lista) no lo cierra');
    assert.equal(scrollMovesAnchor(node(anchor), null), false, 'sin ⓘ montado no hay nada que cerrar');
  }
  // --- InfoTip: reacción al scroll (puntero: se cierra; foco de teclado: sigue al ⓘ mientras esté a la vista) ---
  {
    assert.equal(scrollReaction({ movesAnchor: false, focused: false, anchorInView: true }), 'ignore', 'scroll ajeno: nada');
    assert.equal(scrollReaction({ movesAnchor: false, focused: true, anchorInView: false }), 'ignore', 'scroll ajeno con foco: nada');
    assert.equal(scrollReaction({ movesAnchor: true, focused: false, anchorInView: true }), 'close', 'abierto con puntero: se cierra');
    assert.equal(scrollReaction({ movesAnchor: true, focused: true, anchorInView: true }), 'follow', 'Tab hasta un ⓘ fuera de vista: el auto-scroll no cierra el tooltip, lo recoloca');
    assert.equal(scrollReaction({ movesAnchor: true, focused: true, anchorInView: false }), 'close', 'con foco pero el ⓘ salió de la vista: se cierra');
    const vp = { width: 1000, height: 800 };
    const r = (left: number, top: number, right: number, bottom: number) => ({ left, top, right, bottom });
    assert.equal(anchorVisible(r(10, 10, 30, 30), [], vp), true, 'dentro de la ventana');
    assert.equal(anchorVisible(r(10, 810, 30, 830), [], vp), false, 'debajo de la ventana');
    assert.equal(anchorVisible(r(10, 500, 30, 520), [r(0, 0, 400, 400)], vp), false, 'recortado por el dock (fuera de su área visible)');
    assert.equal(anchorVisible(r(10, 300, 30, 320), [r(0, 0, 400, 400)], vp), true, 'visible dentro del dock');
  }
  // --- InfoTip: posición pura, acotada a la ventana y volteable ---
  {
    const vp = { width: 1280, height: 800 };
    const tip = { width: 256, height: 80 };
    const at = (left: number, top: number) => ({ left, top, right: left + 20, bottom: top + 20 });
    const mid = computeTipPosition(at(600, 400), tip, vp);
    assert.deepEqual([mid.left, mid.top, mid.placement], [364, 314, 'top'], 'alineado a la derecha del icono, arriba');
    assert.equal(computeTipPosition(at(70, 400), tip, vp).left, 8, 'cerca del borde izquierdo: acotado a 8 px');
    const nearRight = computeTipPosition(at(1270, 400), tip, vp);
    assert.ok(nearRight.left + tip.width <= vp.width - 8, 'cerca del borde derecho: dentro de la ventana');
    const nearTop = computeTipPosition(at(600, 20), tip, vp);
    assert.equal(nearTop.placement, 'bottom', 'sin sitio arriba: se voltea');
    assert.equal(nearTop.top, 46, 'debajo del icono con 6 px de separación');
    assert.deepEqual(computeTipPosition(at(600, 400), tip, vp, 'below-start'), { left: at(600, 400).left, top: at(600, 400).bottom + 6, placement: 'bottom' }, 'debajo y hacia la derecha del icono: no tapa el título');
    assert.equal(computeTipPosition(at(10, 10), tip, { width: 200, height: 800 }).left, 8, 'ventana más estrecha que el tooltip');
  }
  // --- Dark mode lives in the tokens: no component hardcodes a palette color or reads isDark ---
  {
    for (const file of ['ParamSection', 'ParamRow', 'StackedField', 'Field', 'SelectField', 'ToggleGroup', 'SquareSwitch', 'Stepper', 'ChipGroup', 'SubHeader', 'ItemCard', 'StatStrip', 'EnergyLegend', 'InfoTip']) {
      const source = readFileSync(`src/components/simulator/params/ui/${file}.tsx`, 'utf8');
      assert.doesNotMatch(source, /isDark/, `${file} no recibe isDark`);
      assert.doesNotMatch(source, /(?:bg|text|border)-(?:zinc|slate|gray|emerald|neutral|stone)-\d/, `${file} usa solo tokens pd-*`);
    }
  }
});

await section('ParameterDockEquipment', async () => {
  const h = React.createElement;
  const noop = () => {};
  const catalogItem = (over: Partial<SolarEquipmentItem> & Pick<SolarEquipmentItem, 'id' | 'type' | 'displayName'>): SolarEquipmentItem =>
    ({ brand: 'Marca', ...over } as SolarEquipmentItem);
  const catalog: SolarEquipmentItem[] = [
    catalogItem({ id: 'p1', type: 'panel', displayName: 'Panel A 550', powerW: 550, supplierPrices: [{ id: 's1', supplierName: 'Alfa', priceUSD: 90, updatedAt: '2026-01-01' }] as SolarEquipmentItem['supplierPrices'] }),
    catalogItem({ id: 'p2', type: 'panel', displayName: 'Panel B 600', powerW: 600 }),
    catalogItem({ id: 'i1', type: 'inverter', displayName: 'Inversor 8', powerKW: 8 }),
    catalogItem({ id: 'i2', type: 'inverter', displayName: 'Inversor 5', powerKW: 5 }),
    catalogItem({ id: 'b1', type: 'battery', displayName: 'Bat 10', capacityKWh: 10, dodPct: 80 }),
    catalogItem({ id: 'b2', type: 'battery', displayName: 'Bat 5', capacityKWh: 5 }),
  ];
  /** updateSpecs como el store: aplica el parche con la normalización de equipos y registra cada llamada. */
  function harness(initial: Partial<LegacyProjectSpecs>, genericFor?: (id: string) => GenericPriceInfo | null) {
    const state = { specs: { panelCount: 10, panelPowerW: 500, ...initial } as LegacyProjectSpecs, calls: [] as Array<Partial<LegacyProjectSpecs>> };
    const updateSpecs = (patch: Partial<LegacyProjectSpecs>) => {
      state.calls.push(patch);
      state.specs = normalizeEquipmentEdit(state.specs, patch);
    };
    const actions = <K extends EquipmentKind>(kind: K) => createGroupActions(kind, state.specs, catalog, updateSpecs, genericFor);
    return { state, actions };
  }
  const multi = (): Partial<LegacyProjectSpecs> => ({
    hasBattery: true,
    panelBrandModel: 'Panel A 550', panelPowerW: 550, panelCount: 10,
    panels: [
      { id: 'pa', brandModel: 'Panel A 550', powerW: 550, count: 10 },
      { id: 'pb', brandModel: 'Panel B 600', powerW: 600, count: 4 },
    ],
    inverterBrandModel: 'Inversor 8', inverterPowerKW: 8, inverterCount: 1,
    inverters: [{ id: 'ia', brandModel: 'Inversor 8', powerKW: 8, count: 1 }],
    batteryBrandModel: 'Bat 10', batteryCapacityKWh: 10, batteryCount: 2,
    batteries: [{ id: 'ba', brandModel: 'Bat 10', capacityKWh: 10, count: 2 }],
  });
  // --- Agregar un modelo: siempre editEquipmentGroup, con los efectos de panel y batería ---
  {
    const { state, actions } = harness(multi());
    const before = state.specs;
    actions('panel').add();
    assert.equal(state.calls.length, 1);
    const call = state.calls[0];
    assert.equal(call.panels?.length, 3);
    assert.equal(call.autoCalculatePanels, false, 'varios modelos desactivan el auto-cálculo');
    assert.deepEqual(call.panels, editEquipmentGroup(before, 'panel', { type: 'add', item: call.panels![2] }).panels, 'la lista sale de editEquipmentGroup');
    assert.equal(call.panels![2].catalogItemId, 'p2', 'toma el primer equipo del catálogo distinto del principal');
    assert.equal(call.panels![2].count, 10);
    actions('inverter').add();
    assert.equal(state.specs.inverters?.length, 2);
    assert.equal(state.specs.inverters?.[1].catalogItemId, 'i2');
    assert.equal(state.specs.inverters?.[1].count, 1);
    actions('battery').add();
    assert.equal(state.specs.batteries?.length, 2);
    assert.equal(state.specs.hasBattery, true);
    assert.equal(state.specs.batteries?.[1].capacityKWh, 5);
    const empty = buildNewItem('battery', { hasBattery: true, batteryBrandModel: 'x' } as LegacyProjectSpecs, [], 7);
    assert.deepEqual([empty.id, empty.brandModel, empty.capacityKWh, empty.unitPriceUSD], ['battery-7', 'Batería Dyness A48100 (5.12 kWh)', 5.12, 850], 'sin catálogo usa el modelo por defecto');
  }
  // --- Quitar un modelo: editEquipmentGroup; el último nunca se quita ---
  {
    const { state, actions } = harness(multi());
    const before = state.specs;
    actions('panel').remove(1);
    assert.deepEqual(state.calls[0], editEquipmentGroup(before, 'panel', { type: 'remove', index: 1 }));
    assert.equal(state.specs.panels?.length, 1);
    actions('panel').remove(0);
    assert.equal(state.calls.length, 1, 'quitar el último modelo no escribe nada');
  }
  // --- Editar cantidad, nombre y potencia (modo Manual): siempre por editEquipmentGroup, lista y espejo juntos ---
  for (const kind of ['panel', 'inverter', 'battery'] as const) {
    const { state, actions } = harness(multi());
    const before = state.specs;
    actions(kind).setCount(0, 7);
    assert.deepEqual(state.calls[0], editEquipmentGroup(before, kind, { type: 'update', index: 0, patch: { count: 7 } }), `${kind}: cantidad por editEquipmentGroup`);
    const list = state.specs[kind === 'panel' ? 'panels' : kind === 'inverter' ? 'inverters' : 'batteries']!;
    assert.equal(list[0].count, 7);
    const listKey = kind === 'panel' ? 'panels' : kind === 'inverter' ? 'inverters' : 'batteries';
    assert.equal(LEGACY_MIRROR_FIELDS.some((field) => field in state.specs), false, `${kind}: la edición no deja espejo`);
    actions(kind).setBrand(0, 'Otro');
    assert.equal(state.specs[listKey]![0].brandModel, 'Otro');
    actions(kind).setMagnitude(0, 12.5);
    const magnitude = { panel: 'powerW', inverter: 'powerKW', battery: 'capacityKWh' }[kind] as 'powerW';
    assert.equal((state.specs[listKey]![0] as unknown as Record<string, number>)[magnitude], 12.5);
  }
  // --- Regresión: cantidad de baterías en modo Manual ya no deja la lista vieja ---
  {
    const { state, actions } = harness(multi());
    actions('battery').setCount(0, 9);
    assert.equal(state.specs.batteries?.[0].count, 9, 'batteries[0].count se actualiza');
    assert.equal('batteryCount' in state.specs, false);
    assert.ok(state.calls[0].batteries !== undefined, 'el parche lleva la lista');
    // Proyecto heredado sin lista: también migra por editEquipmentGroup
    const legacy = harness({ hasBattery: true, batteryBrandModel: 'Bat', batteryCapacityKWh: 5, batteryCount: 2 });
    legacy.actions('battery').setCount(0, 3);
    assert.equal('batteryCount' in legacy.state.specs, false);
    assert.equal(legacy.state.specs.batteries?.[0].count, 3);
    assert.deepEqual(legacy.state.calls[0].batteries?.map(b => b.count), [3]);
  }
  // --- Elegir del catálogo: el principal conserva la lógica de proveedor; los demás usan selectCatalogEquipment ---
  {
    const { state, actions } = harness({ ...multi(), autoSupplierPricing: true });
    const before = state.specs;
    actions('panel').select(0, catalog[0]);
    assert.deepEqual(state.calls[0], buildCatalogSelectionUpdate(before, 'panel', catalog[0]), 'principal: buildCatalogSelectionUpdate');
    assert.equal(state.calls[0].panels?.[0].selectedSupplierInfo?.supplierName, 'Alfa', 'conserva la info de proveedor');
    const second = harness(multi());
    const base = second.state.specs;
    second.actions('panel').select(1, catalog[0]);
    const expected = selectCatalogEquipment(base, 'panel', 1, catalog[0], { ...catalogPanelGroupPatch(catalog[0]), ...autoPriceFields(catalog[0], undefined).fields });
    assert.deepEqual(second.state.calls[0].panels, expected.panels, 'secundario: selectCatalogEquipment');
    assert.equal(second.state.specs.panels?.[1].brandModel, 'Panel A 550');
    assert.equal(second.state.specs.panels?.[1].unitPriceUSD, 90);
    assert.equal(second.state.specs.panels?.[0].brandModel, 'Panel A 550', 'el principal no cambia');
    second.actions('inverter').select(0, catalog[3]);
    assert.equal(second.state.specs.inverters?.[0].brandModel, 'Inversor 5');
    assert.equal(second.state.specs.inverters?.[0].powerKW, 5);
  }
  // --- Precio genérico (ADR 0006 §5): secundarios y «+» usan el resolvedor; nada arrastra el precio anterior ---
  {
    const generic = (priceUSD: number): GenericPriceInfo => ({ priceUSD, observedAt: '2026-11-10T00:00:00.000Z', observationId: 'po-00000000-0000-4000-8000-000000000001' });
    const lookup = (id: string) => (id === 'p2' ? generic(111) : id === 'p1' ? generic(50) : id === 'i2' ? generic(900) : null);
    // Secundario sin oferta ni genérico: sin precio (antes conservaba el del modelo anterior).
    const plain = harness({ ...multi(), panels: [{ id: 'pa', brandModel: 'Panel A 550', powerW: 550, count: 10 }, { id: 'pb', brandModel: 'Otro', powerW: 600, count: 4, unitPriceUSD: 140 }] });
    plain.actions('panel').select(1, catalog[1]);
    assert.equal(plain.state.specs.panels?.[1].unitPriceUSD, undefined, 'secundario sin oferta ni genérico: sin precio arrastrado');
    // Con genérico: copia sin proveedor; la oferta gana sobre el genérico.
    const g = harness({ ...multi(), panels: [{ id: 'pa', brandModel: 'Panel A 550', powerW: 550, count: 10 }, { id: 'pb', brandModel: 'Otro', powerW: 600, count: 4, unitPriceUSD: 140 }] }, lookup);
    g.actions('panel').select(1, catalog[1]);
    const second = g.state.specs.panels![1];
    assert.deepEqual([second.unitPriceUSD, second.priceSource, second.genericPriceInfo?.priceUSD, second.selectedSupplierInfo], [111, 'generic', 111, undefined]);
    g.actions('panel').select(1, catalog[0]);
    assert.deepEqual([g.state.specs.panels![1].unitPriceUSD, g.state.specs.panels![1].priceSource, g.state.specs.panels![1].genericPriceInfo], [90, 'supplier', undefined], 'la oferta gana');
    // Principal: el genérico llega a buildCatalogSelectionUpdate.
    g.actions('inverter').select(0, catalog[3]);
    assert.equal(g.state.specs.inverters?.[0].unitPriceUSD, 900);
    assert.equal(g.state.specs.inverters?.[0].priceSource, 'generic');
    // «+»: genérico antes que la estimación por W/kW/kWh.
    const added = buildNewItem('panel', multi() as LegacyProjectSpecs, catalog, 3, lookup);
    assert.deepEqual([added.catalogItemId, added.unitPriceUSD, added.priceSource, added.genericPriceInfo?.priceUSD], ['p2', 111, 'generic', 111]);
    const estimated = buildNewItem('panel', multi() as LegacyProjectSpecs, catalog, 3);
    assert.equal(estimated.unitPriceUSD, 102, 'sin genérico (o sin sesión) sigue la estimación por W (600 W × 0,17)');
    // Chip del selector (QA de F2b): la potencia del grupo, no la del modelo emparejado por potencia ±5 W.
    assert.equal(chipMagnitude(620, 615), 620, 'el chip dice lo que se cotiza');
    assert.equal(chipMagnitude(undefined, 615), 615, 'sin potencia en el grupo, la del modelo');
    assert.equal(chipMagnitude(0, 16.08), 16.08);
    assert.equal(chipMagnitude(undefined, undefined), undefined);
    assert.ok(readFileSync('src/components/simulator/sidebar/SearchableEquipmentSelect.tsx', 'utf8').includes('chipMagnitude(selectedPower'), 'el selector usa chipMagnitude');
    // A centavos (QA de F2b): 590 W × 0,17 daba 100.30000000000001 en el campo de precio.
    const odd = buildNewItem('panel', multi() as LegacyProjectSpecs, [{ ...catalog[1], powerW: 590 }], 3);
    assert.equal(odd.unitPriceUSD, 100.3, 'estimación por W a centavos');
    const oddInverter = buildNewItem('inverter', multi() as LegacyProjectSpecs, [{ ...catalog[3], id: 'i9', displayName: 'Inv 3.3', powerKW: 3.3, supplierPrices: [] }], 3);
    assert.equal(oddInverter.unitPriceUSD, 726, 'estimación por kW a centavos (3,3 kW × 220)');
    const oddBattery = buildNewItem('battery', multi() as LegacyProjectSpecs, [{ ...catalog[3], id: 'b9', type: 'battery', displayName: 'Bat 5.12', capacityKWh: 5.12, supplierPrices: [] }], 3);
    assert.equal(oddBattery.unitPriceUSD, 819.2, 'estimación por kWh a centavos (5,12 kWh × 160)');
    assert.equal(estimated.priceSource, undefined);
    const offered = buildNewItem('panel', { ...multi(), panels: [{ id: 'pb', brandModel: 'Panel B 600', powerW: 600, count: 4 }] } as LegacyProjectSpecs, catalog, 3, lookup);
    assert.deepEqual([offered.catalogItemId, offered.unitPriceUSD, offered.priceSource, offered.selectedSupplierInfo?.supplierName], ['p1', 90, 'supplier', 'Alfa'], 'la oferta gana en «+»');
    const inv = buildNewItem('inverter', multi() as LegacyProjectSpecs, catalog, 3, lookup);
    assert.deepEqual([inv.catalogItemId, inv.unitPriceUSD, inv.priceSource], ['i2', 900, 'generic']);
  }
  // --- Vista del grupo y formatos ---
  {
    const views = groupViews(multi() as LegacyProjectSpecs, 'panel');
    assert.deepEqual(views.map(v => [v.brandModel, v.magnitude, v.count]), [['Panel A 550', 550, 10], ['Panel B 600', 600, 4]]);
    const legacy = groupViews({ panelPowerW: 500, panelCount: 3 } as LegacyProjectSpecs, 'panel');
    assert.equal(legacy[0].brandModel, 'Módulo Canadian Solar TOPBiHiKu6 620W', 'sin nombre heredado: el nombre de reserva de la matriz de costos');
    assert.equal(legacy[0].count, 3);
    assert.deepEqual(groupViews({ hasBattery: false } as LegacyProjectSpecs, 'battery'), []);
    assert.equal(formatKW(8), '8.0');
    assert.equal(formatKW(7.68), '7.68');
    assert.equal(formatDcAcRatio(8.82, 8), '1.10');
    assert.equal(formatDcAcRatio(5, 0), '—');
  }
  // --- Marcado ---
  const render = (node: React.ReactElement) => renderToStaticMarkup(node);
  const listProps = (kind: EquipmentKind, mode: 'catalog' | 'manual', specs: Partial<LegacyProjectSpecs>) => ({
    kind, mode, specs: specs as LegacyProjectSpecs, catalog, updateSpecs: noop, onOpenScanner: noop,
  });
  {
    const panelsCatalog = render(h(EquipmentGroupList, { ...listProps('panel', 'catalog', multi()), autoCalculate: { checked: true, onChange: noop, info: 'Calculando para cubrir el 95%' } }));
    assert.match(panelsCatalog, /Paneles/);
    assert.match(panelsCatalog, /aria-label="Agregar modelo de panel"/, 'el «+» del subencabezado');
    assert.match(panelsCatalog, /role="switch"[^>]*aria-checked="true"[^>]*aria-label="Auto-calcular paneles"|aria-label="Auto-calcular paneles"[^>]*role="switch"|role="switch"[^>]*aria-label="Auto-calcular paneles"/);
    assert.match(panelsCatalog, /role="group"[^>]*aria-label="Cantidad de paneles"|aria-label="Cantidad de paneles"[^>]*role="group"/);
    assert.match(panelsCatalog, /role="tooltip"[^>]*>Calculando para cubrir el 95%/, 'la explicación va en un InfoTip');
    assert.match(panelsCatalog, /aria-label="Eliminar panel #2"/, 'el modelo #2 lleva papelera');
    assert.ok(!/aria-label="Eliminar panel #1"/.test(panelsCatalog), 'el principal no se elimina');
    assert.match(panelsCatalog, /Modelo #2/);
    assert.match(panelsCatalog, /Panel A 550/);
    assert.match(panelsCatalog, /550 W/, 'potencia en mono dentro del selector');
    assert.ok(/<button[^>]*disabled=""[^>]*aria-label="Más"|aria-label="Más"[^>]*disabled=""/.test(panelsCatalog), 'auto-calcular deshabilita el contador del principal');
    const invertersCatalog = render(h(EquipmentGroupList, listProps('inverter', 'catalog', multi())));
    assert.match(invertersCatalog, /aria-label="Agregar modelo de inversor"/);
    assert.ok(!/role="switch"/.test(invertersCatalog), 'los inversores no tienen auto-calcular');
    assert.match(invertersCatalog, /aria-label="Cantidad de inversores"/);
    const panelsManual = render(h(EquipmentGroupList, listProps('panel', 'manual', multi())));
    assert.match(panelsManual, /Marca y modelo/);
    assert.match(panelsManual, /Potencia \(W\)/);
    assert.match(panelsManual, /value="Panel B 600"/);
    assert.match(panelsManual, /aria-label="Eliminar panel #2"/);
    const batteryOff = render(h(EquipmentGroupList, { ...listProps('battery', 'catalog', { hasBattery: false }), enabled: false }));
    assert.ok(!/Agregar modelo de batería/.test(batteryOff), 'sin batería no hay «+» ni lista');
    const batteryOn = render(h(EquipmentGroupList, listProps('battery', 'catalog', multi())));
    assert.match(batteryOn, /aria-label="Agregar modelo de batería"/);
    assert.match(batteryOn, /aria-label="Cantidad de baterías"/);
  }
  // --- Sección completa «Equipos y precios»: modo, pérdidas, grupos con su precio, batería con interruptor, sin franjas ---
  {
    const base = multi();
    const priced = <T extends { unitPriceUSD?: number }>(groups?: T[]) => groups?.map((g) => ({ ...g, unitPriceUSD: 100 }));
    const project = { id: 'pr-eq', specs: { ...base, panels: priced(base.panels), inverters: priced(base.inverters), batteries: priced(base.batteries), isDetailed: false, autoCalculatePanels: false, systemLosses: 25 },
      rates: { targetCoveragePct: 95, energyCostPerKWh: 0.2 }, monthlyConsumption: Array(12).fill(1000) } as never;
    const section = (p: unknown) => render(h(EquipmentParamsSection, { project: p as never, updateSpecs: noop }));
    const withSpecs = (specs: object) => ({ ...(project as object), specs: { ...(project as { specs: object }).specs, ...specs } });
    const catalogMarkup = section(project);
    assert.match(catalogMarkup, /role="radiogroup"[^>]*aria-label="Modo de equipamiento"/);
    assert.match(catalogMarkup, /Catálogo/);
    assert.match(catalogMarkup, /Pérdidas del sistema/);
    assert.match(catalogMarkup, /Paneles/);
    assert.match(catalogMarkup, /Inversores/);
    assert.match(catalogMarkup, /Baterías/);
    // «Incluir batería»: interruptor cuadrado en el subencabezado «Baterías», junto al «+», con su ancla.
    assert.match(catalogMarkup, /role="switch"[^>]*aria-checked="true"[^>]*aria-label="Incluir batería"/);
    assert.ok(!/role="radiogroup"[^>]*aria-label="Incluir batería"/.test(catalogMarkup), 'ya no es una fila Sí/No');
    assert.match(catalogMarkup, /<label[^>]*data-dock-anchor="dock-battery-label"[^>]*>Incluir<button[^>]*id="dock-battery-label"/);
    const batteryHeader = catalogMarkup.slice(catalogMarkup.indexOf('>Baterías<'));
    assert.ok(batteryHeader.indexOf('aria-label="Incluir batería"') < batteryHeader.indexOf('aria-label="Agregar modelo de batería"'), 'el interruptor va junto al «+»');
    // Precio en cada tarjeta: un campo por grupo, con id y ancla `pd-cost-<tipo>-<índice>`, «c/u».
    for (const id of ['pd-cost-panel-0', 'pd-cost-panel-1', 'pd-cost-inverter-0', 'pd-cost-battery-0']) {
      assert.match(catalogMarkup, new RegExp(`data-dock-anchor="${id}"`), `${id}: ancla`);
      assert.match(catalogMarkup, new RegExp(`<input[^>]*id="${id}"[^>]*value="100"`), `${id}: precio del grupo`);
    }
    assert.match(catalogMarkup, /aria-label="Precio por panel en dólares"/);
    assert.match(catalogMarkup, /aria-label="Precio por panel en dólares \(modelo #2\)"/);
    assert.match(catalogMarkup, /c\/u/);
    // Cada precio va dentro de la tarjeta de su grupo (misma relación grupo ↔ precio que tenían las filas de costo).
    const card = (anchor: string) => {
      const start = catalogMarkup.indexOf(`data-dock-anchor="${anchor}"`);
      const next = catalogMarkup.indexOf('data-dock-anchor="dock-equipment-', start + 1);
      return catalogMarkup.slice(start, next < 0 ? undefined : next);
    };
    assert.match(card('dock-equipment-panel-0'), /id="pd-cost-panel-0"/);
    assert.match(card('dock-equipment-panel-1'), /id="pd-cost-panel-1"/);
    assert.match(card('dock-equipment-inverter-0'), /id="pd-cost-inverter-0"/);
    assert.match(card('dock-equipment-battery-0'), /id="pd-cost-battery-0"/);
    // Vistas previas fuera del dock (se ven en el visor).
    for (const preview of [/Energía útil/, /Autonomía/, /Capacidad total/, /DC\/AC/, /7\.90 kWp/, />DC</, />AC</]) assert.doesNotMatch(catalogMarkup, preview, `${preview}: fuera del dock`);
    assert.match(catalogMarkup, /aria-expanded="false"[^>]*aria-controls="[^"]*"[^>]*>(?:<svg[^>]*>.*?<\/svg>)Avanzado/, 'Avanzado empieza plegado');
    assert.ok(!/Eficiencia del panel/.test(catalogMarkup), 'los parámetros del panel son solo del modo Manual');
    // Modo Manual: los mismos precios por grupo, en la tarjeta de cada modelo escrito a mano.
    const manualMarkup = section(withSpecs({ isDetailed: true }));
    assert.match(manualMarkup, /Marca y modelo/);
    assert.match(manualMarkup, /Eficiencia del panel/);
    assert.match(manualMarkup, /Coef\. de temperatura/);
    assert.match(manualMarkup, /Degradación anual/);
    for (const id of ['pd-cost-panel-0', 'pd-cost-panel-1', 'pd-cost-inverter-0', 'pd-cost-battery-0']) assert.match(manualMarkup, new RegExp(`id="${id}"`), `Manual: ${id}`);
    // Directo $/W: los precios por equipo no aplican y no se muestran (como antes los costos unitarios).
    const directMarkup = section(withSpecs({ pricingMode: 'direct_watt' }));
    assert.doesNotMatch(directMarkup, /pd-cost-|c\/u|Mejor proveedor/, 'Directo: sin precios por equipo');
    assert.match(directMarkup, /aria-label="Cantidad de paneles"/, 'Directo: las cantidades siguen');
    const noBattery = section(withSpecs({ hasBattery: false }));
    assert.match(noBattery, /role="switch"[^>]*aria-checked="false"[^>]*aria-label="Incluir batería"/, 'apagado, el interruptor sigue en el subencabezado');
    assert.ok(!/Agregar modelo de batería/.test(noBattery));
    assert.ok(!/pd-cost-battery-/.test(noBattery), 'sin batería no hay precio de batería');
  }
  // --- Precio en la tarjeta: «Auto-calcular» a la izquierda y el proveedor (o «Genérico ⓘ») con «N prov.» a la derecha ---
  {
    const supplierCatalog = [catalogItem({ id: 'p1', type: 'panel', displayName: 'Panel A 550', powerW: 550, supplierPrices: [{ id: 's1', supplierName: 'Alfa', priceUSD: 90, updatedAt: '2026-01-01' }, { id: 's2', supplierName: 'Beta', priceUSD: 95, updatedAt: '2026-01-01' }] as SolarEquipmentItem['supplierPrices'] })];
    const specs = { panels: [{ id: 'pa', brandModel: 'Panel A 550', powerW: 550, count: 10, unitPriceUSD: 90, selectedSupplierInfo: { supplierName: 'Alfa', priceUSD: 90, supplierPriceId: 's1' } }] } as LegacyProjectSpecs;
    const opened: string[] = [];
    const prices = [{ value: 90, onChange: noop, suppliersLabel: '2 prov.', onOpenSuppliers: () => opened.push('p1'), supplierName: 'Alfa', supplierTitle: 'Proveedor: Alfa ($90 USD)' }];
    const markup = render(h(EquipmentGroupList, { kind: 'panel', mode: 'catalog', specs, catalog: supplierCatalog, updateSpecs: noop, onOpenScanner: noop, prices,
      autoCalculate: { checked: false, onChange: noop, info: 'Cubre el 95 %' } }));
    const stepperAt = markup.indexOf('aria-label="Cantidad de paneles"');
    const priceAt = markup.indexOf('id="pd-cost-panel-0"');
    const autoAt = markup.indexOf('aria-label="Auto-calcular paneles"');
    const supplierAt = markup.indexOf('>Alfa<');
    const linkAt = markup.indexOf('>2 prov.<');
    assert.ok(stepperAt > 0 && stepperAt < priceAt, 'fila 2: cantidad × precio');
    assert.ok(priceAt < autoAt && autoAt < supplierAt && supplierAt < linkAt, 'fila 3: auto-calcular, proveedor y enlace');
    assert.match(markup, /×/);
    const generic = render(h(EquipmentGroupList, { kind: 'panel', mode: 'catalog', specs, catalog: supplierCatalog, updateSpecs: noop, onOpenScanner: noop,
      prices: [{ value: 88, onChange: noop, genericLabel: { tip: 'Precio genérico del catálogo' }, suppliersLabel: '+ prov.', onOpenSuppliers: noop }] }));
    assert.match(generic, />Genérico</);
    assert.match(generic, /aria-label="Sobre el precio genérico"/);
    assert.match(generic, />\+ prov\.</);
    const unpriced = render(h(EquipmentGroupList, { kind: 'inverter', mode: 'catalog', specs: multi() as LegacyProjectSpecs, catalog, updateSpecs: noop, onOpenScanner: noop,
      prices: [{ value: undefined, onChange: noop }] }));
    assert.match(unpriced, /<input[^>]*id="pd-cost-inverter-0"[^>]*placeholder="Sin precio"|placeholder="Sin precio"[^>]*id="pd-cost-inverter-0"/, '«Sin precio» como marcador');
  }
  // --- Avanzado plegado: `hidden` no puede convivir con `flex` (Tailwind le gana a [hidden]) ---
  {
    const closed = render(h(AdvancedDisclosure, null, h('p', null, 'cuerpo')));
    const body = closed.match(/<div[^>]*id="[^"]*"[^>]*>/)?.[0] ?? '';
    assert.match(body, /hidden=""/);
    assert.ok(!/\bflex\b/.test(body), 'plegado no lleva flex');
    const open = render(h(AdvancedDisclosure, { defaultOpen: true }, h('p', null, 'cuerpo')));
    const openBody = open.match(/<div[^>]*id="[^"]*"[^>]*>/)?.[0] ?? '';
    assert.ok(!/hidden=""/.test(openBody) && /\bflex\b/.test(openBody), 'abierto es flex y visible');
  }
  // --- Cantidades enteras: 1.5 o 0 nunca llegan a la lista ---
  for (const kind of ['panel', 'inverter', 'battery'] as const) {
    const { state, actions } = harness(multi());
    actions(kind).setCount(0, 1.5);
    const list = state.specs[kind === 'panel' ? 'panels' : kind === 'inverter' ? 'inverters' : 'batteries']!;
    assert.equal(list[0].count, 1, `${kind}: 1.5 se guarda como entero`);
    actions(kind).setCount(0, 4.9);
    assert.equal((state.specs[kind === 'panel' ? 'panels' : kind === 'inverter' ? 'inverters' : 'batteries']!)[0].count, 4);
    actions(kind).setCount(0, 0);
    assert.equal((state.specs[kind === 'panel' ? 'panels' : kind === 'inverter' ? 'inverters' : 'batteries']!)[0].count, 1, 'mínimo 1');
  }
  // --- Menú abierto del selector: ocupa todo el ancho de la tarjeta, no el del disparador junto al contador ---
  {
    const open = render(h(EquipmentGroupList, listProps('inverter', 'catalog', multi()))) ;
    assert.match(open, /aria-label="Cantidad de inversores"/);
    const markup = render(h(SearchableEquipmentSelect, {
      type: 'inverter', items: catalog, selectedValue: 'Inversor 8', selectedPower: 8, onSelect: noop, onOpenScanner: noop, label: 'Modelo', defaultOpen: true,
      trailing: h('span', { 'data-trailing': '' }, '+'),
    } as never));
    const trailingAt = markup.indexOf('data-trailing');
    const menuAt = markup.indexOf('role="listbox"');
    assert.ok(trailingAt > 0 && menuAt > trailingAt, 'el contador va junto al disparador y el menú después');
    assert.ok(/data-trailing[^>]*>\+<\/span><\/div><div class="mt-1\.5 w-full/.test(markup), 'el menú queda fuera de la fila del disparador');
  }
  // --- «+» en un panel copia también los campos propios del modelo (degradación), como la selección del catálogo ---
  {
    const degradingCatalog: SolarEquipmentItem[] = [
      catalogItem({ id: 'dp1', type: 'panel', displayName: 'Panel Lento', powerW: 550, annualDegradation: 0.3, efficiencyPct: 21.5, tempCoeff: -0.29, weightKg: 28 }),
      catalogItem({ id: 'dp2', type: 'panel', displayName: 'Panel Rapido', powerW: 600, annualDegradation: 0.8, efficiencyPct: 20.1, tempCoeff: -0.35, weightKg: 31 }),
    ];
    const state = { specs: { panelCount: 10, panelPowerW: 550, panelBrandModel: 'Panel Lento', panels: [{ id: 'pa', catalogItemId: 'dp1', brandModel: 'Panel Lento', powerW: 550, count: 10, annualDegradation: 0.3 }] } as unknown as LegacyProjectSpecs };
    const updateSpecs = (patch: Partial<LegacyProjectSpecs>) => { state.specs = normalizeEquipmentEdit(state.specs, patch); };
    createGroupActions('panel', state.specs, degradingCatalog, updateSpecs).add();
    const added = state.specs.panels![1];
    assert.equal(added.catalogItemId, 'dp2');
    assert.equal(added.annualDegradation, 0.8, '«+» conserva la degradación del modelo agregado');
    assert.deepEqual(
      [added.efficiencyPct, added.tempCoeff, added.weightKilos],
      [20.1, -0.35, 31],
      'eficiencia, coeficiente térmico y peso también salen del catálogo'
    );
    assert.ok(Math.abs(resolveAnnualDegradationPct(state.specs) - (0.3 * 5500 + 0.8 * 6000) / 11500) < 1e-9, 'la proyección a 25 años pondera por potencia DC, no queda toda en 0.3');
  }
  // --- Editar a mano la marca/modelo de un grupo del catálogo rompe el vínculo con la ficha técnica ---
  {
    const linkedCatalog: SolarEquipmentItem[] = [
      catalogItem({ id: 'k1', type: 'panel', displayName: 'Panel K 550', powerW: 550 }),
      catalogItem({ id: 'k2', type: 'panel', displayName: 'Panel K 600', powerW: 600 }),
      catalogItem({ id: 'ki', type: 'inverter', displayName: 'Inversor K 8', powerKW: 8 }),
    ];
    const run = (kind: EquipmentKind, group: Record<string, unknown>, name: string) => {
      const key = kind === 'panel' ? 'panels' : kind === 'inverter' ? 'inverters' : 'batteries';
      const state = { specs: { [key]: [group] } as unknown as LegacyProjectSpecs };
      createGroupActions(kind, state.specs, linkedCatalog, patch => { state.specs = normalizeEquipmentEdit(state.specs, patch); }).setBrand(0, name);
      return (state.specs[key] as Array<{ id: string; catalogItemId?: string; brandModel: string }>)[0];
    };
    const linked = { id: 'panel-k1', catalogItemId: 'k1', brandModel: 'Panel K 550', powerW: 550, count: 4 };
    const other = run('panel', linked, 'Panel K 600');
    assert.equal(other.catalogItemId, 'k2', 'el nombre exacto de otro modelo del catálogo lo vincula a ese modelo');
    assert.equal(resolveGroupCatalogItem(other, 'panel', linkedCatalog)?.id, 'k2', 'resuelve por el nombre nuevo, no por el id anterior');
    assert.equal(resolveGroupCatalogItem(run('panel', linked, 'Panel Propio X'), 'panel', linkedCatalog), null, 'un modelo a mano no adjunta ninguna ficha');
    const idIsCatalogId = run('panel', { ...linked, id: 'k1' }, 'Panel Propio X');
    assert.equal(idIsCatalogId.id, 'k1', 'el id no cambia: es la clave de la fila y cambiarlo quita el foco al escribir');
    assert.equal(resolveGroupCatalogItem(idIsCatalogId, 'panel', linkedCatalog), null);
    assert.equal(run('inverter', { id: 'ki', catalogItemId: 'ki', brandModel: 'Inversor K 8', powerKW: 8, count: 1 }, 'Inversor Z').catalogItemId, undefined, 'inversores igual');
    // Catálogo aún sin sincronizar: el id igual al catalogItemId (propuestas de IA) también es identidad de catálogo.
    {
      const offline = (name: string) => {
        const state = { specs: { panels: [{ id: 'k1', catalogItemId: 'k1', brandModel: 'Panel K 550', powerW: 550, count: 4 }] } as unknown as LegacyProjectSpecs };
        createGroupActions('panel', state.specs, [], patch => { state.specs = normalizeEquipmentEdit(state.specs, patch); }).setBrand(0, name);
        return state.specs.panels![0];
      };
      const edited = offline('Panel Propio X');
      assert.equal(edited.id, 'k1', 'el id se conserva (clave estable de la fila)');
      assert.deepEqual(groupViews({ panels: [edited] } as unknown as LegacyProjectSpecs, 'panel').map(view => view.key), ['k1'], 'la clave de la fila no cambia al escribir el primer carácter');
      assert.equal(edited.catalogItemId, undefined);
      assert.equal(resolveGroupCatalogItem(edited, 'panel', linkedCatalog), null, 'al sincronizar el catálogo no reaparece el modelo anterior');
      assert.equal(offline('panel k 550').id, 'k1', 'mismo modelo: no se toca');
    }
    // Desvincular a propósito se marca como modelo manual; elegir del catálogo lo quita.
    {
      const detached = run('panel', linked, 'Panel Propio X') as { manualModel?: boolean };
      assert.equal(detached.manualModel, true);
      assert.equal(run('panel', linked, 'panel k 550').hasOwnProperty('manualModel'), false, 'mismo modelo: sin marca');
      const specs = { panels: [{ ...detached, id: 'x', brandModel: 'Panel Propio X', powerW: 1, count: 1 }] } as unknown as LegacyProjectSpecs;
      const picked = normalizeEquipmentEdit(specs, selectCatalogEquipment(specs, 'panel', 0, linkedCatalog[1]));
      assert.equal(picked.panels![0].manualModel, undefined, 'seleccionar del catálogo vuelve a vincular');
    }
    // Ediciones sucesivas: modelo A → nombre exacto de B (revincula) → nombre propio. Los anexos solo se retiran sin grupos pendientes.
    {
      const setup = (withUnresolved: boolean) => {
        const state = { specs: { panels: [
          { id: 'g1', catalogItemId: 'k1', brandModel: 'Panel K 550', powerW: 550, count: 4 },
          ...(withUnresolved ? [{ id: 'g2', catalogItemId: 'zz', brandModel: 'Sin sincronizar', powerW: 400, count: 2 }] : []),
        ], inverters: [{ id: 'i0', brandModel: 'Sin uso', powerKW: 1, count: 0 }], batteries: [{ id: 'b0', brandModel: 'Sin uso', capacityKWh: 1, count: 0 }] } as unknown as LegacyProjectSpecs };
        const edit = (name: string) => createGroupActions('panel', state.specs, linkedCatalog, patch => { state.specs = normalizeEquipmentEdit(state.specs, patch); }).setBrand(0, name);
        const annex = (id: string) => ({ id: `att-${id}`, origin: 'catalog', catalogItemId: id });
        const pending = () => unresolvedEquipmentIds({ specs: state.specs, customization: { attachedPdfs: [annex('k1'), annex('k2'), annex('zz')] } } as unknown as ProjectSimulation, linkedCatalog);
        return { state, edit, pending };
      };
      const lone = setup(false);
      lone.edit('Panel K 600');
      const relinked = lone.state.specs.panels![0] as { catalogItemId?: string; manualModel?: boolean; count: number };
      assert.equal(relinked.catalogItemId, 'k2', 'escribir el nombre exacto de B deja el grupo vinculado a B');
      assert.equal(relinked.manualModel, undefined, 'revincular quita manualModel');
      assert.equal(relinked.count, 4, 'solo cambian los campos de vínculo');
      lone.edit('Panel Propio X');
      assert.equal((lone.state.specs.panels![0] as { manualModel?: boolean }).manualModel, true);
      assert.equal(lone.pending().size, 0, '(1) un grupo manual sin otros pendientes no protege ningún anexo: el plan retira la ficha anterior');
      // (5) Volver a escribir el nombre exacto revincula un grupo manual.
      lone.edit('Panel K 550');
      assert.equal((lone.state.specs.panels![0] as { catalogItemId?: string; manualModel?: boolean }).catalogItemId, 'k1');
      assert.equal((lone.state.specs.panels![0] as { manualModel?: boolean }).manualModel, undefined);
      const partial = setup(true);
      partial.edit('Panel K 600');
      partial.edit('Panel Propio X');
      assert.deepEqual([...partial.pending()].sort(), ['zz'], '(2) con el catálogo cargado solo se conserva el anexo del grupo sin resolver; el del modelo desvinculado se retira');
    }
    // Mayúsculas y espacios no cambian de modelo: se conserva el vínculo.
    for (const same of ['  Panel K 550 ', 'panel k 550', 'Panel  K   550']) {
      assert.equal(run('panel', linked, same).catalogItemId, 'k1', `«${same}» sigue siendo el mismo modelo`);
    }
    // Un cambio de un carácter puede ser otro modelo (550 → 560): el vínculo se rompe.
    assert.equal(run('panel', linked, 'Panel K 560').catalogItemId, undefined);
    // Un grupo escrito a mano (sin catálogo) no se toca.
    assert.equal(run('panel', { id: 'm', brandModel: 'Mio', powerW: 400, count: 2 }, 'Mio 2').id, 'm');
  }
  // --- Las secciones usan solo tokens pd-*, sin isDark ni colores sueltos, y la cantidad de batería no salta editEquipmentGroup ---
  {
    const files = [
      'src/components/simulator/sidebar/EquipmentParamsSection.tsx',
      'src/components/simulator/sidebar/BatteryEquipmentSection.tsx',
      'src/components/simulator/sidebar/SearchableEquipmentSelect.tsx',
      'src/components/simulator/params/sections/equipment/EquipmentGroupList.tsx',
      'src/components/simulator/params/sections/equipment/equipmentGroupModel.ts',
    ];
    for (const file of files) {
      const source = readFileSync(file, 'utf8');
      assert.ok(source.split('\n').length <= 1000, `${file} dentro del presupuesto`);
      assert.ok(!/\b(emerald|amber|cyan|purple|indigo|slate|zinc|rose)-\d/.test(source), `${file} sin colores sueltos de Tailwind`);
      assert.ok(!/isDark\s*(\?(?!:)|&&|\|\|)/.test(source), `${file} sin ramas isDark`);
      assert.ok(!/manualBatteryCountPatch|updateSpecs\(\{\s*(batteryCount|panelCount|inverterCount)/.test(source), `${file} no escribe cantidades por fuera de editEquipmentGroup`);
    }
  }
});

done();
