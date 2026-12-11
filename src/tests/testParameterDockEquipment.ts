import { LEGACY_MIRROR_FIELDS } from '../../shared/equipment';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { LegacyProjectSpecs } from '../types';
import type { SolarEquipmentItem } from '../types/equipment';
import { editEquipmentGroup, normalizeEquipmentEdit, resolveGroupCatalogItem, selectCatalogEquipment, type EquipmentKind } from '../utils/equipmentGroups';
import type { ProjectSimulation } from '../types';
import type { GenericPriceInfo } from '../../shared/equipmentPrices';
import { unresolvedEquipmentIds } from '../utils/proposalAnnexes';
import { chipMagnitude } from '../utils/equipmentMatchingUtils';
import { resolveAnnualDegradationPct } from '../engine/financeEngine';
import { catalogPanelGroupPatch } from '../utils/catalogGroupPatch';
import { autoPriceFields, buildCatalogSelectionUpdate } from '../components/simulator/params/logic/catalogSelection';
import {
  buildNewItem, createGroupActions, formatDcAcRatio, formatKW, groupViews,
} from '../components/simulator/params/sections/equipment/equipmentGroupModel';
import { EquipmentParamsSection } from '../components/simulator/sidebar/EquipmentParamsSection';
import { SearchableEquipmentSelect } from '../components/simulator/sidebar/SearchableEquipmentSelect';
import { AdvancedDisclosure } from '../components/simulator/params/sections/equipment/AdvancedDisclosure';
import { EquipmentGroupList } from '../components/simulator/params/sections/equipment/EquipmentGroupList';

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

console.log('testParameterDockEquipment: OK');
