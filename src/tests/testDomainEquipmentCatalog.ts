import assert from 'node:assert/strict';
import { writeFileSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { auditCatalog } from '../utils/catalogAudit';
import { BENCHMARK_PROJECT, BENCHMARK_LEGACY_SPECS } from '../engine/referenceCase';
import { SolarEquipmentItem, ExtractedEquipmentVariant, type EquipmentSupplierPrice } from '../types/equipment';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { parseDatasheetWithGemini, DATASHEET_RESPONSE_SCHEMA } from '../services/geminiDatasheetService';
import { normalizeDatasheetResponse, planDatasheetImport, datasheetTitle, estimateMaxPvPowerKW, refreshMaxPvEstimate } from '../utils/datasheetImport';
import type { GeminiTransport } from './support/restFixture';
import { clientFromTransport } from './support/clientFromTransport';
import { findCatalogMatchForVariant } from '../utils/equipmentMatchingUtils';
import { useSimulationStore, useSimulationStore as store } from '../store/useSimulationStore';
import { GeminiPriceCatalogService } from '../services/geminiPriceCatalogService';
import { saveDatasheetLocally, attachImportedDatasheet } from '../services/datasheetImportService';
import { featureScope } from '../../shared/applicationFeatures';
import { datasheetFileName } from '../utils/proposalDatasheets';
import { fetchEquipmentAsset, uploadEquipmentAsset, validateEquipmentAsset } from '../services/equipmentAssetService';
import { DEFAULT_EQUIPMENT_CATALOG } from '../data/defaultEquipmentCatalog';
import { type GenericPriceInfo, isObservationId, OBSERVATION_ID_PATTERN, currentGenericPrice, genericPriceDecision, offerObservations, priceHistoryStats, resolveAutoPrice, usableOffers, validateObservation, type EquipmentPriceObservation, type PricedItem } from '../../shared/equipmentPrices';
import { displayedEquipmentPrice, equipmentRowSummary, listNavigation } from '../utils/equipmentDisplay';
import { openPrices } from '../components/simulator/sidebar/EquipmentOptionRow';
import { SearchableEquipmentSelect } from '../components/simulator/sidebar/SearchableEquipmentSelect';
import { matchEquipment, fitEquipment, magnitudesMatch, type EquipmentFitKind, type EquipmentMatchKind } from '../../shared/equipmentMatch';
import { normalizeProposalDraft, requestedModelMatches } from '../../shared/aiProposal';
import { inferBrandFromText } from '../../shared/equipmentBrands';
import { createEquipmentPreviewCache, createMemoryPreviewStorage, PreviewUnavailableError, parsePreviewCacheKey, previewCacheKey, type PreviewStorage } from '../services/equipmentPreviewCache';
import { selectEquipmentPreviewSource, sniffAssetMimeType } from '../features/equipmentPreview/previewSource';
import { fetchAssetBlob, loadEquipmentAssetBlob, loadEquipmentThumbnail, seedEquipmentAssetBlob, sourceKey } from '../features/equipmentPreview/equipmentPreviewLoader';
import { SyncService } from '../services/syncService';
import { effectiveGenericPrice } from '../store/slices/equipmentPriceSlice';
import { serializeSimulationStore } from '../store/persistence/serializeSimulationStore';
import { hydrateSimulationStore } from '../store/persistence/hydrateSimulationStore';
import type { SimulationStore } from '../store/types';
import { projectDifferences } from '../store/sync/projectDifferences';
import { calculateFinancialSummary } from '../engine/financeEngine';
import { LEGACY_MIRROR_FIELDS, migrateLegacySpecs, readEquipment, type BatteryItemSpec as SharedBattery, type EquipmentSpecs, type InverterItemSpec as SharedInverter, type LegacyEquipmentFields, type LegacySystemSpecs, type PanelItemSpec as SharedPanel } from '../../shared/equipment';
import { createGroupActions } from '../components/simulator/params/sections/equipment/equipmentGroupModel';
import { buildCatalogSelectionUpdate } from '../components/simulator/params/logic/catalogSelection';
import type { ProjectSimulation, LegacyProjectSpecs, BatteryItemSpec, InverterItemSpec, PanelItemSpec, SystemSpecs } from '../types';
import { section, finish, resetEachSection, restoreEachSection } from './support/testKitA';

resetEachSection(useSimulationStore);
restoreEachSection(GeminiPriceCatalogService, SyncService);

const noop = () => {};
const serverUrl = 'https://prices.invalid';

await section('CatalogAudit', async () => {
  const now = new Date('2026-10-21T00:00:00.000Z');
  const offer = (priceUSD: number, updatedAt = '2026-10-01T00:00:00.000Z', stockStatus: 'in_stock' | 'out_of_stock' = 'in_stock') =>
    ({ id: `sp-${priceUSD}-${updatedAt}`, supplierName: 'QA', priceUSD, updatedAt, stockStatus });
  const panel = (id: string, powerW: number | undefined, prices: ReturnType<typeof offer>[], extra: Partial<SolarEquipmentItem> = {}): SolarEquipmentItem =>
    ({ id, type: 'panel', brand: 'QA', modelSeries: id, displayName: `Panel ${id}`, powerW, supplierPrices: prices, datasheetAssetId: 'ds', imageAssetIds: ['img'], ...extra } as SolarEquipmentItem);
  const catalog: SolarEquipmentItem[] = [
    panel('ok-a', 600, [offer(90)]), panel('ok-b', 600, [offer(96)]), panel('ok-c', 600, [offer(100)]), panel('noprice', 600, []),
    panel('stale', 600, [offer(95, '2026-01-01T00:00:00.000Z')]), panel('nodocs', 600, [offer(92)], { datasheetAssetId: undefined, imageAssetIds: [] }),
    panel('nopower', undefined, [offer(90)]), panel('dup', 600, [offer(97)], { displayName: 'Panel ok-a' }), panel('nostock', 600, [offer(94, undefined, 'out_of_stock')]),
    panel('outlier', 600, [offer(900)]),
  ];
  const project = { ...structuredClone(BENCHMARK_PROJECT), id: 'audit-p',
    specs: { ...structuredClone(BENCHMARK_PROJECT.specs), panels: [{ id: 'g1', brandModel: 'Panel fantasma', powerW: 600, count: 10 }, { id: 'g2', catalogItemId: 'ok-a', brandModel: 'Panel ok-a', powerW: 600, count: 5 }] } };
  const report = auditCatalog(catalog, [project], { now });
  const codes = (id: string) => report.findings.filter((f) => f.equipmentId === id).map((f) => f.code).sort();
  assert.deepEqual(codes('ok-b'), []);
  assert.deepEqual(codes('noprice'), ['missing_price']);
  assert.deepEqual(codes('stale'), ['stale_price']);
  assert.deepEqual(codes('nodocs'), ['missing_datasheet', 'missing_image']);
  assert.deepEqual(codes('nopower'), ['missing_nominal']);
  assert(codes('dup').includes('duplicate_model'));
  assert.deepEqual(codes('nostock'), ['no_stock']);
  assert.deepEqual(codes('outlier'), ['price_outlier']);
  // The benchmark's inverter (scalar mirror) is not in this synthetic catalog either, so only panels are asserted.
  const unmatched = report.findings.filter((f) => f.code === 'unmatched_proposal_equipment' && f.message.includes('Panel'));
  assert.equal(unmatched.length, 1, 'catalogItemId and exact names resolve; unknown models are reported');
  assert.equal(unmatched[0].projectId, 'audit-p');
  assert(unmatched[0].message.includes('Panel fantasma'));
  assert.equal(report.summary.total, report.findings.length);
  assert.equal(report.summary.byCode.missing_price, 1);
  assert(report.findings.every((f) => f.message.length > 0));
  assert.equal(auditCatalog([], [], { now }).findings.length, 0);
  // 2.6.0 proposals without group arrays are audited through the compatibility readers (and not migrated).
  const legacy = { ...structuredClone(BENCHMARK_PROJECT), id: 'legacy-p',
    specs: { ...structuredClone(BENCHMARK_PROJECT.specs), panels: undefined, inverters: undefined, batteries: undefined, panelBrandModel: 'Panel legado', panelCount: 8 } };
  const legacyReport = auditCatalog(catalog, [legacy], { now });
  assert(legacyReport.findings.some((f) => f.projectId === 'legacy-p' && f.message.includes('Panel legado')));
  assert.equal(legacy.specs.panels, undefined, 'audit never migrates stored proposals');
  // ADR 0006 §5: un equipo sin ofertas pero con precio genérico es informativo (`generic_only`), no `missing_price`.
  const genericReport = auditCatalog(catalog, [], { now, genericPrices: { noprice: { priceUSD: 90 } } });
  const genericCodes = genericReport.findings.filter((f) => f.equipmentId === 'noprice');
  assert.deepEqual(genericCodes.map((f) => f.code), ['generic_only']);
  assert.equal(genericCodes[0].severity, 'info');
  assert.match(genericCodes[0].message, /precio genérico/);
  assert.deepEqual(auditCatalog(catalog, [], { now, genericPrices: { 'ok-b': { priceUSD: 90 } } }).findings.filter((f) => f.equipmentId === 'ok-b'), [], 'items with offers are unaffected');
});

await section('CatalogEquipmentTable', async () => {
  // The catalog tab imports stylesheets; node only needs their absence.
  registerHooks({ load: (url, context, next) => url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : next(url, context) });
  const { useSimulationStore } = await import('../store/useSimulationStore');
  const { EquipmentManagerSettingsTab } = await import('../components/common/EquipmentManagerSettingsTab');
  const item = (id: string, type: SolarEquipmentItem['type'], displayName: string, extra: Partial<SolarEquipmentItem> = {}): SolarEquipmentItem => ({
    id, type, displayName, brand: 'QA', modelSeries: 'Serie QA', createdAt: '2026-10-21', updatedAt: '2026-10-21', ...extra,
  });
  const offer = (id: string, priceUSD: number, stockStatus: 'in_stock' | 'out_of_stock' = 'in_stock') => ({ id, supplierName: 'Dist QA', priceUSD, stockStatus, updatedAt: '2026-10-21' });
  useSimulationStore.setState({
    equipmentCatalog: [
      item('p', 'panel', 'QA Panel 600', { powerW: 600, efficiencyPct: 22.1, supplierPrices: [offer('o1', 95), offer('o2', 80, 'out_of_stock')], imageAssetIds: ['img-p'] }),
      item('i', 'inverter', 'QA Inversor 8K', { powerKW: 8, datasheetAssetId: 'ds-i', datasheetName: 'abc.pdf' }),
      item('b', 'battery', 'QA Batería 16', { capacityKWh: 16, dodPct: 90, supplierPrices: [offer('o3', 500)] }),
    ],
    equipmentConflicts: { b: { localItem: {} as SolarEquipmentItem, serverItem: {} as SolarEquipmentItem } } as any,
  });
  // Server rendering reads the store's initial snapshot; seed it with the live state.
  Object.assign(useSimulationStore.getInitialState(), useSimulationStore.getState());
  const html = renderToStaticMarkup(React.createElement(EquipmentManagerSettingsTab, { isDark: false }));
  const body = html.slice(html.indexOf('<tbody'), html.indexOf('</tbody>'));
  if (process.env.CATALOG_TABLE_SNAPSHOT) writeFileSync(process.env.CATALOG_TABLE_SNAPSHOT, body);
  const rows = body.split('<tr').slice(1);
  assert.equal(rows.length, 4, 'Three equipment rows plus the conflict row');
  assert.match(rows[0], /QA Panel 600/);
  assert.match(rows[0], /600 Wp/);
  assert.match(rows[0], /22.1% eficiencia/);
  assert.match(rows[0], /US\$\s?95\.00/, 'Lowest available offer; out-of-stock ignored');
  assert.match(rows[0], /Oferta · Dist QA · 2 ofertas/);
  assert.match(rows[1], /8 kW AC/);
  assert.match(rows[1], /MPPT sin dato/);
  assert.match(rows[1], /data-price-kind="none"[^>]*>Sin precio</);
  assert.match(rows[1], /Sin ofertas/);
  assert.match(rows[2], /16 kWh/);
  assert.match(rows[2], /90% DoD/);
  assert.match(rows[2], /Oferta · Dist QA · 1 oferta</, 'singular for one offer');
  assert.match(rows[3], /pendientes de resolver/);
  assert.match(rows[3], /Usar servidor/);
  assert.match(rows[3], /Guardar copia/);
  assert.ok(rows.slice(0, 3).every(row => /Editar/.test(row) && /aria-label="Eliminar /.test(row)));
  // Preview icon in the "Equipo / modelo" cell: opens the gallery only when the model has assets.
  assert.ok(rows.slice(0, 3).every(row => /data-preview-status=/.test(row)), 'Every model shows a preview icon');
  assert.match(rows[0], /aria-label="Ver imágenes y ficha técnica de QA Panel 600"/);
  assert.match(rows[1], /aria-label="Ver imágenes y ficha técnica de QA Inversor 8K"/);
  assert.doesNotMatch(rows[2], /Ver imágenes y ficha técnica/, 'Without assets the type icon is not a button');
  // Dropdowns that close on outside clicks must ignore the preview dialog, which lives in a body portal.
  const { isInsideEquipmentPreview, EQUIPMENT_PREVIEW_ATTRIBUTE } = await import('../components/common/equipment/EquipmentPreviewDialog');
  const node = (insideDialog: boolean) => ({ closest: (selector: string) => (insideDialog && selector === `[${EQUIPMENT_PREVIEW_ATTRIBUTE}]` ? {} : null) });
  assert.equal(isInsideEquipmentPreview(node(true) as unknown as EventTarget), true);
  assert.equal(isInsideEquipmentPreview(node(false) as unknown as EventTarget), false);
  assert.equal(isInsideEquipmentPreview(null), false);
  // ADR 0006 §5: con sesión, la fila sin ofertas muestra el genérico como precio (ámbar, ⓘ) y la que tiene oferta, «Genérico US$ X» debajo; el modal de ofertas lo muestra
  // en la cabecera con «Cambiar»/«Quitar» (también para equipos de referencia); sin sesión, nada.
  {
    const generic = { priceUSD: 88.5, observedAt: '2026-11-01T12:00:00.000Z', observationId: 'po-00000000-0000-4000-8000-000000000123' };
    const session = { ...useSimulationStore.getState().syncSettings, serverUrl: 'https://catalog.invalid', authToken: 'synthetic', currentUser: { id: 'qa', name: 'QA', email: 'qa@example.invalid', role: 'EDITOR' as const, organizationId: 'org-qa' } };
    const { REFERENCE_EQUIPMENT_IDS } = await import('../../shared/referenceEquipment');
    const reference = item(REFERENCE_EQUIPMENT_IDS[0], 'panel', 'QA Referencia', { powerW: 550, organizationId: 'org-electsun-default' });
    useSimulationStore.setState({
      syncSettings: session, genericPrices: { i: generic, b: generic, [reference.id]: generic }, pricePending: { observations: [], voids: [] }, equipmentConflicts: {},
      equipmentCatalog: [...useSimulationStore.getState().equipmentCatalog, reference],
    });
    Object.assign(useSimulationStore.getInitialState(), useSimulationStore.getState());
    const withGeneric = renderToStaticMarkup(React.createElement(EquipmentManagerSettingsTab, { isDark: false }));
    const genericRows = withGeneric.slice(withGeneric.indexOf('<tbody'), withGeneric.indexOf('</tbody>')).split('<tr').slice(1);
    assert.match(genericRows[1], /data-price-kind="generic"[^>]*>US\$\s?88[.,]50</, 'generic-only row shows its generic price as a price');
    assert.match(genericRows[1], /text-amber-700/, 'with its own colour');
    assert.match(genericRows[1], /Precio genérico, sin proveedor/);
    assert.match(genericRows[1], /aria-label="Sobre el precio genérico"/);
    assert.doesNotMatch(genericRows[1], /Sin precio<|Genérico US/);
    assert.match(genericRows[0], /data-price-kind="supplier"[^>]*>US\$\s?95[.,]00</);
    assert.doesNotMatch(genericRows[0], /Genérico|amber|sin proveedor/, 'offers keep the normal colour');
    assert.match(genericRows[1], /Genérico · sin ofertas/);
    assert.match(genericRows[2], /data-price-kind="supplier"[^>]*>US\$\s?500[.,]00</, 'offer wins over generic');
    assert.match(genericRows[2], /Oferta · Dist QA · 1 oferta/, 'the generic stays in the price window, not in the row');
    const { SupplierPricesDetailModal } = await import('../components/common/SupplierPricesDetailModal');
    useSimulationStore.setState({ supplierPriceModalEquipment: reference });
    Object.assign(useSimulationStore.getInitialState(), useSimulationStore.getState());
    const modal = renderToStaticMarkup(React.createElement(SupplierPricesDetailModal));
    assert.match(modal, /data-generic-card[^]*US\$\s?88[.,]50/, 'the price window shows the generic price');
    assert.match(modal, />Cambiar</);
    assert.match(modal, />Quitar</);
    // LECTOR: ve el genérico pero sin acciones.
    useSimulationStore.setState({ syncSettings: { ...session, currentUser: { ...session.currentUser, role: 'LECTOR' as const } } });
    Object.assign(useSimulationStore.getInitialState(), useSimulationStore.getState());
    const readerModal = renderToStaticMarkup(React.createElement(SupplierPricesDetailModal));
    assert.match(readerModal, /data-generic-card[^]*US\$\s?88[.,]50/, 'readers see the generic price');
    assert.doesNotMatch(readerModal, />(Cambiar|Asignar|Quitar)</, 'readers get no generic price actions');
    useSimulationStore.setState({ syncSettings: session });
    Object.assign(useSimulationStore.getInitialState(), useSimulationStore.getState());
    // Regla 1: línea compacta tras guardar, con el texto del ADR para asignar y para actualizar.
    const { GenericPriceSuggestion } = await import('../components/common/equipment/GenericPrice');
    const base = { equipmentId: 'i', observationId: 'po-00000000-0000-4000-8000-000000000124', priceUSD: 80, scope: 'x', userId: 'qa' };
    const assign = renderToStaticMarkup(React.createElement(GenericPriceSuggestion, { suggestion: { ...base, decision: 'assign' }, onDismiss: () => {} }));
    assert.match(assign, /Oferta guardada · Sin precio genérico/);
    assert.match(assign, /Usar US\$\s?80[.,]00 como genérico/);
    const change = renderToStaticMarkup(React.createElement(GenericPriceSuggestion, { suggestion: { ...base, currentUSD: 88.5, decision: 'update' }, onDismiss: () => {} }));
    assert.match(change, /Oferta guardada · Genérico US\$\s?88[.,]50/);
    assert.match(change, /Cambiar a US\$\s?80[.,]00/);
    assert.doesNotMatch(assign + change, /bg-(amber|red|yellow)-/, 'no coloured warning boxes');
    // Editor del equipo: el genérico vigente en su plegable (el detalle del editor, en testEquipmentEditor).
    const { EquipmentEditorModal } = await import('../components/common/EquipmentEditorModal');
    const noop = () => {};
    const editor = (genericPrice: typeof generic | null | undefined) => renderToStaticMarkup(React.createElement(EquipmentEditorModal, {
      isDark: false, canEdit: true, isNewItem: false, editingItem: useSimulationStore.getState().equipmentCatalog[1], setEditingItem: noop, setIsEditorOpen: noop,
      handleSaveEditor: noop, genericPrice, feedbackMessage: null, allUniqueBrands: [], equipmentCatalog: useSimulationStore.getState().equipmentCatalog,
      assetBusy: false, setAssetBusy: noop, editorRef: { current: null },
    } as any));
    assert.match(editor(generic), /data-generic-price.*Vigente: US\$\s?88[.,]50 · /s);
    assert.match(editor(null), /data-generic-price.*Sin precio genérico\./s);
    assert.doesNotMatch(editor(undefined), /data-generic-price/, 'hidden without a session or for a new equipment');
    // Sin sesión (modo local) la función está apagada.
    useSimulationStore.setState({ syncSettings: { ...session, authToken: null, currentUser: null } });
    Object.assign(useSimulationStore.getInitialState(), useSimulationStore.getState());
    assert.doesNotMatch(renderToStaticMarkup(React.createElement(SupplierPricesDetailModal)), /genérico/i, 'local mode shows nothing');
    assert.doesNotMatch(renderToStaticMarkup(React.createElement(EquipmentManagerSettingsTab, { isDark: false })), /Genérico US/);
  }
  { // Ids de equipos nuevos: el prefijo sigue al tipo elegido en el editor; los existentes nunca cambian
    const { newEquipmentItemId, savedEquipmentItemId } = await import('../utils/equipmentIds');
    const { readFileSync } = await import('node:fs');
    assert.equal(newEquipmentItemId('battery', 1700000000000, () => 0.5), 'eq-battery-1700000000000-i');
    assert.match(newEquipmentItemId('inverter'), /^eq-inverter-\d+-[a-z0-9]+$/);
    const draft = newEquipmentItemId('panel', 1700000000000, () => 0.123456);
    assert.equal(savedEquipmentItemId(draft, 'battery', true), draft.replace('eq-panel-', 'eq-battery-'), 'nuevo: abierto como panel y guardado como batería');
    assert.equal(savedEquipmentItemId(draft, 'inverter', true), draft.replace('eq-panel-', 'eq-inverter-'));
    assert.equal(savedEquipmentItemId(draft, 'panel', true), draft, 'mismo tipo: igual');
    assert.equal(savedEquipmentItemId('eq-panel-123-abcd', 'battery', false), 'eq-panel-123-abcd', 'existente: el id no cambia nunca');
    assert.equal(savedEquipmentItemId('eq-6f1c-uuid', 'battery', false), 'eq-6f1c-uuid');
    assert.match(savedEquipmentItemId('', 'battery', true), /^eq-battery-\d+-[a-z0-9]+$/, 'sin id: se genera con su tipo');
    const tab = readFileSync('src/components/common/EquipmentManagerSettingsTab.tsx', 'utf8');
    assert.match(tab, /id: newEquipmentItemId\(type\)/, 'el borrador usa el generador');
    assert.match(tab, /id: savedEquipmentItemId\(editingItem\.id, editingItem\.type \|\| "panel", isNewItem\)/, 'al guardar, el prefijo sigue al tipo final');
  }
});

await section('CatalogHeader', async () => {
  registerHooks({ load: (url, context, next) => (url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : next(url, context)) });
  const { useSimulationStore } = await import('../store/useSimulationStore');
  const { EquipmentManagerSettingsTab } = await import('../components/common/EquipmentManagerSettingsTab');
  const { AddEquipmentMenu } = await import('../components/common/equipment/AddEquipmentMenu');
  const item = (id: string, supplierName: string): SolarEquipmentItem => ({
    id, type: 'panel', displayName: `Panel ${id}`, brand: 'QA', modelSeries: 'S', powerW: 600, createdAt: '2026-10-01', updatedAt: '2026-10-01',
    supplierPrices: [{ id: `sp-${id}`, supplierName, priceUSD: 90, stockStatus: 'in_stock', updatedAt: '2026-10-01' }],
  });
  useSimulationStore.setState({ equipmentCatalog: [item('a', 'Dist A'), item('b', 'Dist B'), item('c', 'Dist A')], equipmentConflicts: {} });
  Object.assign(useSimulationStore.getInitialState(), useSimulationStore.getState());
  const html = renderToStaticMarkup(React.createElement(EquipmentManagerSettingsTab, { isDark: false }));
  const header = html.slice(0, html.indexOf('</header>'));
  assert.match(header, /aria-haspopup="menu"[^>]*>.*Agregar equipo/s);
  assert.match(header, />Importar lista de precios</);
  assert.doesNotMatch(header, /Importar ficha|Nuevo equipo/, 'the datasheet import lives in the add menu');
  assert.match(html, /role="tablist"[^>]*aria-label="Vista del catálogo"/);
  assert.match(html, /role="tab"[^>]*aria-selected="true"[^>]*>Equipos <span[^>]*>3<\/span>/);
  assert.match(html, /role="tab"[^>]*aria-selected="false"[^>]*>Proveedores <span[^>]*>2<\/span>/);
  assert.match(html, /<th[^>]*>Precio \(US\$\)<\/th>/);
  // Menú abierto: dos opciones con su explicación; Escape lo cierra (comportamiento del componente).
  const menu = renderToStaticMarkup(React.createElement(AddEquipmentMenu, { disabled: false, onManual: noop, onDatasheet: noop, initiallyOpen: true }));
  assert.match(menu, /aria-expanded="true"/);
  assert.match(menu, /role="menu"/);
  assert.match(menu, /role="menuitem"[^>]*>.*Manual.*Escribe los datos del equipo/s);
  assert.match(menu, /role="menuitem"[^>]*>.*Desde ficha técnica \(IA\).*Sube el PDF/s);
  const closed = renderToStaticMarkup(React.createElement(AddEquipmentMenu, { disabled: true, onManual: noop, onDatasheet: noop }));
  assert.match(closed, /aria-expanded="false"/);
  assert.match(closed, /disabled=""/);
  assert.doesNotMatch(closed, /role="menu"/);
});

await section('DatasheetFamilySpecs', async () => {
  // Fichas de familia con transporte sintético: cada variante recibe sus valores; los comunes se reparten.
  let reply = "{}";
  const bodies: any[] = [];
  const transport: GeminiTransport = async (_url, body) => {
    bodies.push(structuredClone(body));
    return { candidates: [{ finishReason: "STOP", content: { parts: [{ text: reply }] } }] };
  };
  const scan = (name: string) => parseDatasheetWithGemini("QQ==", "application/pdf", name, clientFromTransport(transport));
  // Esquema: valores comunes de la familia y razón FV/AC.
  const props = DATASHEET_RESPONSE_SCHEMA.properties as Record<string, any>;
  assert(props.familySpecs, "el esquema admite valores comunes de la familia");
  assert(props.variants.items.properties.maxPvPowerPct, "el esquema admite la razón FV/AC en %");
  for (const key of ["lengthMm", "widthMm", "heightMm", "batteryVoltageRange"])
    assert(props.variants.items.properties[key] && props.familySpecs.properties[key], key);
  // Jinko: familia de 6 variantes.
  const jinkoPowers = [625, 630, 635, 640, 645, 650];
  const jinkoIsc = [13.8, 13.86, 13.92, 13.98, 14.04, 14.1];
  const jinkoImp = [13.15, 13.2, 13.26, 13.32, 13.38, 13.45];
  const jinkoEff = [22.36, 22.54, 22.72, 22.89, 23.07, 23.25];
  reply = JSON.stringify({
    equipmentType: "panel",
    brand: "Jinko",
    modelSeries: "Tiger Neo JKM625-650N-78HL4-BDV",
    documentTitle: "JKM625-650N-78HL4-BDV-F9-EN",
    familySpecs: { tempCoeff: -0.29, annualDegradation: 0.4, dimensions: "2465×1134×30 mm" },
    variants: jinkoPowers.map((p, i) => ({
      modelCode: `JKM${p}N-78HL4-BDV`,
      displayName: `Módulos Jinko JKM${p}N-78HL4-BDV (${p}W)`,
      powerW: p,
      voc: 55 + i * 0.1,
      vmp: 46 + i * 0.1,
      isc: jinkoIsc[i],
      imp: jinkoImp[i],
      // una variante devuelve la eficiencia como fracción y otra un valor inválido
      efficiencyPct: i === 5 ? 0.2325 : jinkoEff[i],
      ...(i === 2 ? { isc: -3 } : {}),
    })),
  });
  const jinko = await scan("JKM625-650N-78HL4-BDV-F9-EN.pdf");
  assert.equal(jinko.variants.length, 6);
  jinko.variants.forEach((v, i) => {
    assert.equal(v.powerW, jinkoPowers[i]);
    assert.equal(v.imp, jinkoImp[i]);
    assert.equal(v.efficiencyPct, jinkoEff[i], "la eficiencia queda en % del catálogo");
    assert.equal(v.tempCoeff, -0.29, "coeficiente común repartido a cada variante");
    assert.equal(v.annualDegradation, 0.4);
    assert.equal(v.dimensions, "2465 x 1134 x 30 mm", "dimensiones en mm con el formato del catálogo");
    if (i !== 2) assert.equal(v.isc, jinkoIsc[i]);
  });
  assert.equal(jinko.variants[2].isc, undefined, "un valor inválido se descarta");
  assert(jinko.warnings?.some((w) => /isc/i.test(w) && /JKM635N/.test(w)), "el descarte deja aviso por campo");
  assert.equal(datasheetTitle(jinko), "Jinko Solar Tiger Neo JKM625-650N-78HL4-BDV", "el título es el producto, no el archivo");
  const jinkoPlan = planDatasheetImport({ ...jinko, variants: jinko.variants.map((v) => ({ ...v, action: "create_new" as const })) }, []);
  assert.equal(jinkoPlan.creates.length, 6);
  assert.equal(jinkoPlan.creates[5].item.efficiencyPct, 23.25);
  assert.equal(jinkoPlan.creates[5].item.dimensions, "2465 x 1134 x 30 mm");
  // Un valor propio de la variante prevalece sobre el común.
  const override = normalizeDatasheetResponse({
    equipmentType: "panel", brand: "QA", modelSeries: "S", familySpecs: { tempCoeff: -0.29, dimensions: "2000 x 1000 x 30 mm" },
    variants: [{ modelCode: "A", powerW: 500, tempCoeff: -0.3 }, { modelCode: "B", powerW: 510 }],
  });
  assert.equal(override.variants[0].tempCoeff, -0.3);
  assert.equal(override.variants[1].tempCoeff, -0.29);
  // Coeficiente en fracción o sin signo se lleva a %/°C negativo.
  const coeff = normalizeDatasheetResponse({
    equipmentType: "panel", brand: "QA", modelSeries: "S", variants: [{ modelCode: "A", powerW: 500, tempCoeff: -0.0029 }, { modelCode: "B", powerW: 510, tempCoeff: 0.29 }],
  });
  assert.equal(coeff.variants[0].tempCoeff, -0.29);
  assert.equal(coeff.variants[1].tempCoeff, -0.29);
  assert(coeff.warnings?.length, "la corrección de signo se avisa");
  // WeCo XTS: inversores 8K/10K/12K.
  reply = JSON.stringify({
    equipmentType: "inverter",
    brand: "WeCo",
    modelSeries: "XTS",
    documentTitle: "XTS_8K_10K_12K_datasheet_v3",
    familySpecs: { maxEfficiencyPct: 98.0, mpptCount: 3, lengthMm: 450, widthMm: 846, heightMm: 280 },
    variants: [
      { modelCode: "XTS 8K", displayName: "Inversor WeCo XTS 8K (8.0Kw)", powerKW: 8, maxAcPowerKW: 8.8, maxPvPowerPct: 200, voltageMPPT: "150-500V" },
      { modelCode: "XTS 10K", displayName: "Inversor WeCo XTS 10K (10.0Kw)", powerKW: 10, maxAcPowerKW: 11, maxPvPowerPct: 150 },
      { modelCode: "XTS 12K", displayName: "Inversor WeCo XTS 12K (12.0Kw)", powerKW: 12, maxAcPowerKW: 12, maxPvPowerPct: 150, maxPvPowerKW: 18 },
    ],
  });
  const weco = await scan("XTS_8K_10K_12K_datasheet_v3.pdf");
  assert.deepEqual(weco.variants.map((v) => v.maxAcPowerKW), [8.8, 11, 12]);
  assert.deepEqual(weco.variants.map((v) => v.maxPvPowerKW), [16, 15, 18], "200 % / 150 % de la potencia nominal pasan a kW");
  for (const v of weco.variants) {
    assert.equal(v.maxEfficiencyPct, 98);
    assert.equal(v.mpptCount, 3);
    assert.equal(v.dimensions, "450 x 846 x 280 mm");
  }
  assert.equal(datasheetTitle(weco), "WeCo XTS");
  assert(!weco.warnings?.some((w) => /descart|inválid/i.test(w)), "sin descartes no hay avisos de descarte");
  // El prompt le indica al modelo cómo repartir y convertir.
  const prompt = bodies.at(-1).systemInstruction.parts[0].text as string;
  for (const needle of ["familySpecs", "maxPvPowerPct", "lengthMm", "modelSeries"])
    assert(prompt.includes(needle), `el prompt menciona ${needle}`);
  // Título: nunca vacío ni el nombre del archivo.
  assert.equal(datasheetTitle({ brand: "A", modelSeries: "A Serie 1", documentTitle: "x" } as any), "A Serie 1");
  assert.equal(datasheetTitle({ brand: "A", modelSeries: "", documentTitle: "Ficha A" } as any), "A Ficha A");
  assert.equal(datasheetTitle({ brand: "", modelSeries: "", documentTitle: undefined } as any), "Ficha analizada");
  // Revisión: conversiones antes de la FV máxima, coma de miles, cadenas en blanco y precedencia de dimensiones.
  const wOnly = normalizeDatasheetResponse({
    equipmentType: "inverter", brand: "QA", modelSeries: "M", variants: [{ modelCode: "M800", powerW: 800, maxPvPowerPct: 150 }, { modelCode: "M0", powerKW: 5, maxPvPowerPct: 0 }],
  });
  assert.equal(wOnly.variants[0].powerKW, 0.8);
  assert.equal(wOnly.variants[0].maxPvPowerKW, 1.2, "FV máxima se calcula con la potencia convertida de W");
  assert.equal(wOnly.variants[1].maxPvPowerKW, undefined);
  assert(!wOnly.warnings?.some((w) => /falta la potencia AC/.test(w)), "sin aviso falso de potencia AC");
  assert(wOnly.warnings?.some((w) => /M0/.test(w) && /maxPvPowerPct/.test(w) && !/falta/.test(w)), "porcentaje no positivo: aviso propio");
  const thousands = normalizeDatasheetResponse({
    equipmentType: "panel", brand: "QA", modelSeries: "S",
    variants: [{ modelCode: "A", powerW: 500, dimensions: "2,465 x 1,134 x 30 MM" }, { modelCode: "B", powerW: 500, dimensions: "246,5 x 113,4 x 3 CM" }],
  });
  assert.equal(thousands.variants[0].dimensions, "2465 x 1134 x 30 mm", "coma de miles y unidad en mayúsculas");
  assert.equal(thousands.variants[1].dimensions, "2465 x 1134 x 30 mm", "coma decimal en cm");
  const blank = normalizeDatasheetResponse({
    equipmentType: "panel", brand: "QA", modelSeries: "S", familySpecs: { tempCoeff: "   " }, variants: [{ modelCode: "A", powerW: 500, isc: "  ", imp: " 13,5 " }],
  });
  assert.equal(blank.variants[0].isc, undefined, "una cadena en blanco no es 0");
  assert.equal(blank.variants[0].tempCoeff, undefined);
  assert.equal(blank.variants[0].imp, 13.5, "se recorta antes de leer");
  assert(!blank.warnings?.some((w) => /descart|inválid/i.test(w)));
  const dimPrecedence = normalizeDatasheetResponse({
    equipmentType: "panel", brand: "QA", modelSeries: "S", familySpecs: { dimensions: "2000 x 1000 x 30 mm" },
    variants: [{ modelCode: "A", powerW: 500, lengthMm: 2465, widthMm: 1134, heightMm: 30 }, { modelCode: "B", powerW: 510 }],
  });
  assert.equal(dimPrecedence.variants[0].dimensions, "2465 x 1134 x 30 mm", "las dimensiones propias de la variante prevalecen");
  assert.equal(dimPrecedence.variants[1].dimensions, "2000 x 1000 x 30 mm");
  // Respuestas CRUDAS reales de Gemini (fichas públicas Jinko Tiger Neo y WeCo XTS).
  const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8"));
  const realJinko = normalizeDatasheetResponse(fixture("datasheet-jinko.json"));
  assert.equal(realJinko.variants.length, 6);
  for (const v of realJinko.variants) {
    assert.equal(v.dimensions, "2465 x 1134 x 30 mm", "ancho de la variante + largo/alto de la familia");
    assert.equal(v.tempCoeff, -0.29);
    assert.equal(v.annualDegradation, 0.4);
    assert(v.voc && v.vmp);
  }
  const missingJinko = realJinko.warnings?.find((w) => /La IA no extrajo/.test(w));
  assert(missingJinko, "lo que el modelo no devolvió no se pierde en silencio");
  for (const label of ["Isc", "Imp", "eficiencia"])
    assert(missingJinko!.includes(label), label);
  assert(/complétalo a mano/.test(missingJinko!));
  assert(!/Voc|Vmp|dimensiones/i.test(missingJinko!), "solo lo ausente");
  assert.equal(realJinko.warnings?.some((w) => /incompletas/.test(w)), false);
  const realWeco = normalizeDatasheetResponse(fixture("datasheet-weco.json"));
  assert.equal(realWeco.variants.length, 3);
  for (const v of realWeco.variants) {
    assert.equal(v.dimensions, "450 x 846 x 280 mm", "medidas combinadas clave a clave con la familia");
    assert.equal(v.vmp, undefined, "la tensión de batería no es el Vmp de un inversor");
    assert.equal(v.voltageV, undefined);
    assert.equal(v.maxChargeCurrentA, undefined);
    assert.equal(v.batteryVoltageRange, "40-60V");
    assert.equal(v.maxEfficiencyPct, 98);
    assert.equal(v.mpptCount, 3);
    assert.equal(v.voltageMPPT, "70-540V");
  }
  assert.equal(realWeco.warnings?.some((w) => /incompletas/.test(w)), false, "sin aviso de dimensiones incompletas");
  const missingWeco = realWeco.warnings?.find((w) => /La IA no extrajo/.test(w));
  assert(missingWeco && /AC máxima/.test(missingWeco) && /FV máxima/.test(missingWeco));
  // Dimensiones: clave a clave; el texto de la familia completa lo que falta.
  const dims = normalizeDatasheetResponse({
    equipmentType: "panel", brand: "QA", modelSeries: "S", familySpecs: { dimensions: "2000 x 1000 x 30 mm", lengthMm: 2000, widthMm: 1000, heightMm: 30 },
    variants: [{ modelCode: "A", powerW: 500, lengthMm: 2100 }, { modelCode: "B", powerW: 500 }],
  });
  assert.equal(dims.variants[0].dimensions, "2100 x 1000 x 30 mm", "la medida de la variante prevalece individualmente");
  assert.equal(dims.variants[1].dimensions, "2000 x 1000 x 30 mm");
  const dimsPartial = normalizeDatasheetResponse({ equipmentType: "panel", brand: "QA", modelSeries: "S", variants: [{ modelCode: "A", powerW: 500, lengthMm: 2100 }] });
  assert(dimsPartial.warnings?.some((w) => /incompletas/.test(w)), "avisa solo si sigue incompleto");
  // El esquema nombra y describe los campos que el modelo tendía a omitir.
  const variantProps = (DATASHEET_RESPONSE_SCHEMA.properties as any).variants.items;
  for (const key of ["efficiencyPct", "isc", "imp", "maxAcPowerKW", "maxPvPowerKW", "maxPvPowerPct"]) {
    assert(variantProps.properties[key].description, `${key} tiene descripción`);
    assert(variantProps.required.includes(key), `${key} es obligatorio (null si no está)`);
    assert(variantProps.properties[key].type.includes("null"), `${key} admite null (JSON Schema: type [number, null])`);
  }
  assert(/Max\. AC Output Power|Max\. AC/i.test(variantProps.properties.maxAcPowerKW.description));
  // Estimación opcional de la FV máxima cuando la ficha no la publica (Solis S5-GC50K/60K).
  const solis = normalizeDatasheetResponse(fixture("datasheet-solis-s5-gc.json"));
  assert.equal(solis.variants[0].maxPvPowerKW, undefined, "nunca se aplica sola");
  assert.equal(solis.variants[0].maxPvPowerEstimateKW, 65, "min(5×32×600 = 96, 1.3×50 = 65)");
  assert.equal(solis.variants[1].maxPvPowerEstimateKW, 78, "min(6×32×600 = 115.2, 1.3×60 = 78)");
  assert.equal(solis.variants[0].maxAcPowerKW, 55);
  for (const v of solis.variants) {
    assert.equal(v.maxEfficiencyPct, 98.7);
    assert.equal(v.voltageMPPT, "180-1000V");
    assert.equal(v.dimensions, "691 x 578 x 338 mm");
    assert.equal(v.weightKg, 53.7);
  }
  assert(!solis.warnings?.some((w) => /FV máxima/.test(w)), "con estimación disponible no se pide el dato a mano");
  assert.equal(estimateMaxPvPowerKW({ powerKW: 50, mpptCount: 5, mpptMaxCurrentA: 32, dcRatedVoltageV: 600 }), 65);
  // Limitada por la corriente/tensión de entrada: 2×10 A×400 V = 8 kW < 1.3×10.
  assert.equal(estimateMaxPvPowerKW({ powerKW: 10, mpptCount: 2, mpptMaxCurrentA: 10, dcRatedVoltageV: 400 }), 8);
  for (const missing of ["powerKW", "mpptCount", "mpptMaxCurrentA", "dcRatedVoltageV"]) {
    const input: any = { powerKW: 50, mpptCount: 5, mpptMaxCurrentA: 32, dcRatedVoltageV: 600 };
    delete input[missing];
    assert.equal(estimateMaxPvPowerKW(input), undefined, `sin ${missing} no hay estimación`);
  }
  // Si la ficha publica la FV máxima (kW o %), se usa y no se ofrece estimación.
  const published = normalizeDatasheetResponse({
    equipmentType: "inverter", brand: "QA", modelSeries: "S",
    variants: [
      { modelCode: "KW", powerKW: 50, maxPvPowerKW: 75, mpptCount: 5, mpptMaxCurrentA: 32, dcRatedVoltageV: 600 },
      { modelCode: "PCT", powerKW: 50, maxPvPowerPct: 150, mpptCount: 5, mpptMaxCurrentA: 32, dcRatedVoltageV: 600 },
    ],
  });
  assert.equal(published.variants[0].maxPvPowerKW, 75);
  assert.equal(published.variants[1].maxPvPowerKW, 75);
  for (const v of published.variants) assert.equal(v.maxPvPowerEstimateKW, undefined);
  // Aceptar la estimación guarda el valor con su procedencia; un valor de la ficha la borra.
  const accepted = { ...solis.variants[0], maxPvPowerKW: 65, maxPvPowerSource: "estimated" as const, action: "create_new" as const };
  const estPlan = planDatasheetImport({ ...solis, variants: [accepted] }, []);
  assert.equal(estPlan.creates[0].item.maxPvPowerKW, 65);
  assert.equal(estPlan.creates[0].item.maxPvPowerSource, "estimated");
  assert.equal((estPlan.creates[0].item as any).maxPvPowerEstimateKW, undefined, "los datos auxiliares no llegan al catálogo");
  assert.equal((estPlan.creates[0].item as any).mpptMaxCurrentA, undefined);
  const rejected = planDatasheetImport({ ...solis, variants: [{ ...solis.variants[0], action: "create_new" as const }] }, []);
  assert.equal(rejected.creates[0].item.maxPvPowerKW, undefined);
  assert.equal(rejected.creates[0].item.maxPvPowerSource, undefined);
  const fromSheet = planDatasheetImport({ ...published, variants: [{ ...published.variants[0], action: "create_new" as const }] }, []);
  assert.equal(fromSheet.creates[0].item.maxPvPowerSource, undefined);
  // El esquema pide los datos de entrada DC.
  for (const key of ["mpptMaxCurrentA", "dcRatedVoltageV"])
    assert(variantProps.properties[key]?.description, key);
  // Revisión 3: la estimación se recalcula al editar en el diálogo.
  const base = solis.variants[0]; // 50 kW, 5 MPPT, 32 A, 600 V → 65 kW
  const asEstimated = { ...base, maxPvPowerKW: 65, maxPvPowerSource: "estimated" as const };
  const lowerAc = refreshMaxPvEstimate({ ...asEstimated, powerKW: 40 }, "inverter");
  assert.equal(lowerAc.maxPvPowerEstimateKW, 52, "1.3 × 40");
  assert.equal(lowerAc.maxPvPowerKW, 52, "una estimación aceptada sigue a la AC corregida");
  assert.equal(lowerAc.maxPvPowerSource, "estimated");
  const fewerMppt = refreshMaxPvEstimate({ ...asEstimated, mpptCount: 2 }, "inverter");
  assert.equal(fewerMppt.maxPvPowerKW, 38.4, "2×32×600");
  const cleared = refreshMaxPvEstimate({ ...asEstimated, mpptCount: undefined }, "inverter");
  assert.equal(cleared.maxPvPowerEstimateKW, undefined);
  assert.equal(cleared.maxPvPowerKW, undefined, "deja de poder estimarse: se limpia");
  assert.equal(cleared.maxPvPowerSource, undefined);
  const completed = refreshMaxPvEstimate({ ...base, mpptCount: undefined, maxPvPowerEstimateKW: undefined }, "inverter");
  assert.equal(completed.maxPvPowerEstimateKW, undefined);
  const filledIn = refreshMaxPvEstimate({ ...completed, mpptCount: 5 }, "inverter");
  assert.equal(filledIn.maxPvPowerEstimateKW, 65, "completar un dato que faltaba ofrece la estimación");
  assert.equal(filledIn.maxPvPowerKW, undefined, "ofrecida, nunca aplicada sola");
  const manual = refreshMaxPvEstimate({ ...base, powerKW: 40, maxPvPowerKW: 70 }, "inverter");
  assert.equal(manual.maxPvPowerKW, 70, "un valor manual no se toca");
  assert.equal(manual.maxPvPowerSource, undefined);
  const publishedAfter = refreshMaxPvEstimate({ ...published.variants[0], mpptCount: 4 }, "inverter");
  assert.equal(publishedAfter.maxPvPowerEstimateKW, undefined, "lo publicado en la ficha nunca ofrece estimación");
  assert.equal(publishedAfter.maxPvPowerKW, 75);
  assert.equal(refreshMaxPvEstimate({ ...base, powerKW: 40 }, "panel").maxPvPowerEstimateKW, base.maxPvPowerEstimateKW, "solo inversores");
  // Corriente y tensión DC editables en el diálogo.
  assert.equal(refreshMaxPvEstimate({ ...base, mpptMaxCurrentA: 16 }, "inverter").maxPvPowerEstimateKW, 48, "5×16×600");
  // Revisión 3: esquema anulable y obligatorio para las entradas DC.
  for (const key of ["mpptMaxCurrentA", "dcRatedVoltageV"]) {
    assert(variantProps.properties[key].type.includes("null"), `${key} anulable (type [number, null])`);
    assert(variantProps.required.includes(key));
  }
  // Revisión 3: dimensiones con 0 o parciales.
  const zeroDims = normalizeDatasheetResponse({
    equipmentType: "panel", brand: "QA", modelSeries: "S", variants: [{ modelCode: "Z", powerW: 500, dimensions: "0 x 1134 x 30 mm" }],
  });
  assert.equal(zeroDims.variants[0].dimensions, undefined, "una medida 0 no es válida");
  const partialDims = normalizeDatasheetResponse({
    equipmentType: "panel", brand: "QA", modelSeries: "S",
    familySpecs: { dimensions: "2000 x 1000 x 30 mm" },
    variants: [
      { modelCode: "P", powerW: 500, dimensions: "2465 x 1134 mm" }, { modelCode: "Q", powerW: 500, dimensions: "2465 x 1134 mm", lengthMm: 2465, widthMm: 1134, heightMm: 30 },
      { modelCode: "R", powerW: 500, dimensions: "n/d" },
    ],
  });
  assert.equal(partialDims.variants[0].dimensions, undefined, "no hereda en silencio las de la familia");
  assert(partialDims.warnings?.some((w) => /Dimensiones incompletas de P/.test(w)));
  assert.equal(partialDims.variants[1].dimensions, "2465 x 1134 x 30 mm", "las medidas propias completan el texto parcial");
  assert.equal(partialDims.variants[2].dimensions, "2000 x 1000 x 30 mm", "sin dígitos equivale a ausente");
});

await section('DatasheetImport', async () => {
  async function main() {
    const old: SolarEquipmentItem = {
      id: "stable-id", type: "panel", brand: "Canadian Solar", modelSeries: "CS-OLD", displayName: "Modelo antiguo", powerW: 600, efficiencyPct: 22, tempCoeff: -0.29,
      createdAt: "2025-01-01", updatedAt: "2025-01-01", preferredSupplierId: "offer-1",
      supplierPrices: [{ id: "offer-1", supplierName: "Supplier QA", priceUSD: 140, updatedAt: "2025-01-01" }], voc: 50,
    };
    const extracted = normalizeDatasheetResponse({
      equipmentType: "panel", brand: "Canadian", modelSeries: "CS6", variants: [{ modelCode: "CS-NEW", displayName: "Modelo actualizado", powerW: 615, tempCoeff: 0 }],
    });
    assert.equal(extracted.variants[0].efficiencyPct, undefined, "Unknown efficiency must remain unknown");
    assert.equal(extracted.variants[0].annualDegradation, undefined, "Unknown degradation must remain unknown");
    assert.equal(extracted.brand, "Canadian Solar");
    const data = { ...extracted, variants: [{ ...extracted.variants[0], action: "update" as const, matchedEquipmentId: old.id }] };
    const plan = planDatasheetImport(data, [old]);
    assert.equal(plan.updates[0].patch.displayName, "Modelo actualizado");
    assert.equal(plan.updates[0].patch.modelSeries, "CS-NEW");
    assert.equal(plan.updates[0].patch.tempCoeff, 0);
    assert.ok(!("efficiencyPct" in plan.updates[0].patch));
    useSimulationStore.setState({
      equipmentCatalog: [old], equipmentChanges: {}, equipmentDeletionQueue: [],
      syncSettings: { ...useSimulationStore.getState().syncSettings, authToken: null, currentUser: null, autoSyncEnabled: false },
    });
    useSimulationStore.getState().updateEquipmentItem(plan.updates[0].id, plan.updates[0].patch);
    const updated = useSimulationStore.getState().equipmentCatalog[0];
    assert.equal(updated.id, old.id);
    assert.equal(updated.displayName, "Modelo actualizado");
    assert.equal(updated.modelSeries, "CS-NEW");
    assert.equal(updated.efficiencyPct, 22);
    assert.equal(updated.voc, 50);
    assert.equal(updated.createdAt, old.createdAt);
    assert.equal(updated.preferredSupplierId, old.preferredSupplierId);
    assert.deepEqual(updated.supplierPrices, old.supplierPrices);
    assert.throws(() => planDatasheetImport({ ...data, variants: [...data.variants, { ...data.variants[0], id: "second", displayName: "Otra variante" }] }, [old]), /mismo equipo/);
    assert.throws(() => planDatasheetImport(data, []), /ya no/);
    assert.throws(() => planDatasheetImport({ ...data, variants: [{ ...data.variants[0], powerW: -1 }] }, [old]), /positiva/);
    assert.throws(() => normalizeDatasheetResponse({ equipmentType: "unexpected", variants: [{}] }), /tipo/);
    const discarded = normalizeDatasheetResponse({ equipmentType: "battery", variants: [{ modelCode: "B1", capacityKWh: 10, dodPct: 200 }] });
    assert.equal(discarded.variants[0].dodPct, undefined, "an invalid optional value is discarded");
    assert.equal(discarded.variants[0].capacityKWh, 10);
    assert(discarded.warnings?.some((w) => /dodPct/.test(w)));
    const empty = normalizeDatasheetResponse({ equipmentType: "battery", brand: "QA", variants: [{ modelCode: "No-data" }] });
    assert.equal(empty.variants[0].capacityKWh, undefined);
    assert.equal(empty.variants[0].voltageV, undefined);
    assert.throws(() => planDatasheetImport(empty, []), /positiva/);
    const battery = normalizeDatasheetResponse({ equipmentType: "battery", brand: "QA", variants: [{ modelCode: "B1", voltageV: 51.2, capacityAh: 100 }] });
    assert.equal(battery.variants[0].capacityKWh, 5.12);
    assert.equal(
      findCatalogMatchForVariant({ id: "scan", modelCode: "CS-OLD", displayName: "Different", powerW: 600 }, "panel", "JA Solar", [old]), null,
      "A shared model fragment cannot override a different known brand",
    );
    const create = planDatasheetImport({ ...data, variants: [{ ...data.variants[0], action: "create_new" }] }, [old]);
    assert.equal(create.creates.length, 1);
    assert.notEqual(create.creates[0].item.id, old.id);
    assert.equal(create.creates[0].item.displayName, "Modelo actualizado");
    assert.throws(() => planDatasheetImport({ ...data, variants: [{ ...data.variants[0], action: "create_new", displayName: old.displayName }] }, [old]), /ya existe/);
    // Transporte sintético inyectado: nunca se parchea fetch.
    let calls = 0;
    const transport: GeminiTransport = async (url, _body, headers) => {
      calls++;
      assert.ok(!url.includes("?key="));
      assert.equal(headers["x-goog-api-key"], "synthetic-key");
      return {
          candidates: [
            {
              finishReason: "STOP",
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      detectedSupplierName: "Supplier QA",
                      currencyDetected: "DOP",
                      matchedExistingSupplier: "invented supplier",
                      items: [
                        {
                          extractedModelName: "Modelo antiguo", brand: "Canadian Solar", equipmentType: "panel", priceUSD: 9999, originalCurrency: "DOP", originalPrice: 8400,
                          matchedEquipmentId: "invented-id", matchConfidence: 0.99,
                        },
                      ],
                    }),
                  },
                ],
              },
            },
          ],
      };
    };
    {
      const prices = await GeminiPriceCatalogService.scanAndMatchPriceCatalog({
        client: clientFromTransport(transport), fileBase64: "YQ==", mimeType: "application/pdf", fileName: "QA.pdf", currentCatalog: [old], dopExchangeRate: 60,
        existingSuppliers: [],
      });
      assert.equal(prices.items[0].priceUSD, 140, "Currency conversion must be deterministic, never trust model arithmetic");
      assert.equal(prices.items[0].matchedEquipmentId, old.id, "Only a real catalog ID or exact local name is accepted");
      assert.equal(prices.matchedExistingSupplier, null);
      assert.equal(calls, 1, "One request per valid response");
    }
  }
  await main();
});

await section('DatasheetOfflineSave', async () => {
  async function main() {
    const originalFetch = globalThis.fetch;
    const server = 'https://datasheet-qa.example.invalid';
    const scope = featureScope(server, 'org-qa');
    const user = { id: 'user-qa', organizationId: 'org-qa', name: 'QA', email: 'qa@example.invalid', role: 'ADMIN' as const };
    store.setState({ equipmentCatalog: [], equipmentChanges: {}, equipmentDeletionQueue: [], equipmentConflicts: {}, projects: [], workspaceScope: scope,
      syncSettings: { ...store.getState().syncSettings, serverUrl: server, currentUser: user, authToken: 'synthetic-only', autoSyncEnabled: true } });
    let requests = 0;
    globalThis.fetch = async () => { requests++; throw new TypeError('Servidor apagado'); };
    const extracted = normalizeDatasheetResponse({ equipmentType: 'inverter', brand: 'Fronius', modelSeries: 'PRIMO',
      variants: [3, 3.5, 3.6, 4, 4.6, 5, 6, 8.2, 10].map(powerKW => ({ modelCode: `PRIMO ${powerKW}-1`, displayName: `Fronius PRIMO ${powerKW}-1`, powerKW })) });
    const file = new File(['%PDF-1.7 synthetic'], 'qa.pdf', { type: 'application/pdf' });
    const signal = new AbortController().signal;
    try {
      const receipt = saveDatasheetLocally(extracted);
      assert.equal(receipt.created, 9);
      assert.equal(store.getState().equipmentCatalog.length, 9, 'All models exist before optional upload');
      await assert.rejects(attachImportedDatasheet(receipt, file, signal), /apagado/);
      const sync = await store.getState().syncEquipmentWithServer();
      assert.equal(sync.success, false);
      assert.equal(store.getState().equipmentCatalog.length, 9);
      assert.equal(Object.keys(store.getState().equipmentChanges).length, 9);
      for (const id of receipt.ids) {
        assert.equal(store.getState().equipmentChanges[id].scope, scope);
        assert.equal(store.getState().equipmentChanges[id].baseVersion, 0);
      }
      await store.persist.rehydrate();
      for (const id of receipt.ids) {
        assert.ok(store.getState().equipmentCatalog.some(item => item.id === id), 'Model survives rehydration');
        assert.equal(store.getState().equipmentChanges[id].scope, scope, 'Sync intent survives rehydration');
      }
      store.setState({ syncSettings: { ...store.getState().syncSettings, autoSyncEnabled: false } });
      const sizeBeforeRetry = store.getState().equipmentCatalog.length;
      let uploads = 0;
      globalThis.fetch = async (_url, init) => {
        uploads++;
        assert.equal(init?.method, 'POST');
        return new Response(JSON.stringify({ asset: { id: 'shared-qa-file', name: 'qa.pdf' } }));
      };
      await attachImportedDatasheet(receipt, file, signal);
      assert.equal(uploads, 1, 'A single attachment is shared by nine variants');
      assert.equal(store.getState().equipmentCatalog.length, sizeBeforeRetry, 'Retry creates no duplicate models');
      receipt.ids.forEach(id => assert.equal(store.getState().equipmentCatalog.find(item => item.id === id)?.datasheetAssetId, 'shared-qa-file'));
      await assert.rejects(attachImportedDatasheet(receipt, file, signal), /adjunto cambió/, 'A stale receipt cannot overwrite another attachment');
      receipt.ids.forEach(id => {
        const item = store.getState().equipmentCatalog.find(item => item.id === id)!;
        assert.equal(item.datasheetName, datasheetFileName(item.displayName), 'Each model names the shared file after itself, not the server name');
      });
      // A photo scanned with AI is an equipment image, never a datasheet annex.
      const photoReceipt = saveDatasheetLocally(normalizeDatasheetResponse({ equipmentType: 'panel', brand: 'QA', modelSeries: 'Foto',
        variants: [{ modelCode: 'QA-FOTO-600', displayName: 'QA Foto 600 W', powerW: 600 }] }));
      let uploadedKind: unknown;
      globalThis.fetch = async (_url, init) => {
        uploadedKind = (init?.body as FormData).get('kind');
        return new Response(JSON.stringify({ asset: { id: 'photo-asset', name: 'IMG_0001.jpg' } }));
      };
      const photo = new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0])], 'IMG_0001.jpg', { type: 'image/jpeg' });
      await attachImportedDatasheet(photoReceipt, photo, signal);
      assert.equal(uploadedKind, 'image');
      const photographed = store.getState().equipmentCatalog.find(item => item.id === photoReceipt.ids[0])!;
      assert.deepEqual(photographed.imageAssetIds, ['photo-asset']);
      assert.deepEqual(photographed.imageNames, ['QA Foto 600 W']);
      assert.equal(photographed.datasheetAssetId, undefined, 'No PDF annex is invented from a photo');
      await attachImportedDatasheet(photoReceipt, photo, signal);
      assert.deepEqual(store.getState().equipmentCatalog.find(item => item.id === photoReceipt.ids[0])!.imageAssetIds, ['photo-asset'], 'Retrying does not duplicate the image');
      const full = ['a', 'b', 'c', 'd', 'e', 'f'];
      store.getState().updateEquipmentItem(photoReceipt.ids[0], { imageAssetIds: full, imageNames: full });
      globalThis.fetch = async () => new Response(JSON.stringify({ asset: { id: 'seventh-photo', name: 'IMG_0002.jpg' } }));
      await assert.rejects(attachImportedDatasheet(photoReceipt, photo, signal), /6 imágenes/, 'A full gallery reports the photo was not attached');
      assert.deepEqual(store.getState().equipmentCatalog.find(item => item.id === photoReceipt.ids[0])!.imageAssetIds, full);
      const beforeUpdate = store.getState().equipmentCatalog.find(item => item.id === receipt.ids[0])!;
      const offers = [{ id: 'offer', supplierName: 'QA', priceUSD: 120, updatedAt: '2026-10-13' }];
      store.getState().updateEquipmentItem(beforeUpdate.id, { supplierPrices: offers });
      const updateData = { ...extracted, variants: [{ ...extracted.variants[0], action: 'update' as const, matchedEquipmentId: beforeUpdate.id, displayName: 'Modelo corregido' }] };
      const updated = saveDatasheetLocally(updateData);
      globalThis.fetch = async () => { throw new TypeError('Servidor apagado'); };
      await assert.rejects(attachImportedDatasheet(updated, file, signal), /apagado/);
      const afterUpdate = store.getState().equipmentCatalog.find(item => item.id === beforeUpdate.id)!;
      assert.equal(afterUpdate.displayName, 'Modelo corregido');
      assert.deepEqual(afterUpdate.supplierPrices, offers);
      assert.equal(afterUpdate.datasheetAssetId, 'shared-qa-file', 'Offline update preserves existing attachment');
      globalThis.fetch = async () => {
        store.setState({ sessionGeneration: store.getState().sessionGeneration + 1 });
        return new Response(JSON.stringify({ asset: { id: 'stale-response', name: 'qa.pdf' } }));
      };
      await assert.rejects(attachImportedDatasheet(updated, file, signal), /sesión cambió/);
      assert.equal(store.getState().equipmentCatalog.find(item => item.id === beforeUpdate.id)?.datasheetAssetId, 'shared-qa-file');
      store.setState({ syncSettings: { ...store.getState().syncSettings, currentUser: { ...user, role: 'VIEWER' } } });
      assert.throws(() => saveDatasheetLocally(updateData), /solo puede consultar/);
      store.setState({ syncSettings: { ...store.getState().syncSettings, currentUser: user } });
      store.getState().equipmentCatalog.find(item => item.id === beforeUpdate.id)!.organizationId = 'other-org';
      assert.throws(() => saveDatasheetLocally(updateData), /otro ámbito/);
      store.setState({ syncSettings: { ...store.getState().syncSettings, currentUser: null, authToken: null }, equipmentCatalog: [] });
      const local = saveDatasheetLocally(extracted);
      assert.equal(local.created, 9);
      assert.equal(local.userId, undefined);
      assert.equal(store.getState().equipmentChanges[local.ids[0]].scope, 'local');
      await assert.rejects(attachImportedDatasheet(local, file, signal), /Inicia sesión/);
      assert.ok(requests > 0, 'Offline sync was exercised');
    } finally { globalThis.fetch = originalFetch; }
  }
  await main();
});

await section('EquipmentAssets', async () => {
  const originalFetch = globalThis.fetch;
  let requests = 0;
  try {
    const pdf = new File(['%PDF-1.7 test'], 'fixture.pdf', { type: 'application/pdf' });
    assert.throws(() => validateEquipmentAsset(new File(['x'], 'unsafe.svg', { type: 'image/svg+xml' }), 'image'), /Formato/);
    assert.throws(() => validateEquipmentAsset(pdf, 'image'), /Formato/);
    assert.throws(() => validateEquipmentAsset(new File([], 'empty.pdf', { type: 'application/pdf' }), 'datasheet'), /contenido/);
    assert.throws(() => validateEquipmentAsset(new File([new Uint8Array(8 * 1024 * 1024 + 1)], 'large.pdf', { type: 'application/pdf' }), 'datasheet'), /8 MB/);
    await assert.rejects(uploadEquipmentAsset('https://qa.example.invalid', '', pdf, 'datasheet'), /sesión/);
    globalThis.fetch = async (url, init) => {
      requests++;
      assert.equal(String(url), 'https://qa.example.invalid/api/equipment-assets');
      assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer synthetic');
      assert.equal(new Headers(init?.headers).get('Content-Type'), null, 'Browser chooses multipart boundary');
      const form = init?.body as FormData;
      assert.equal(form.get('kind'), 'datasheet');
      assert.equal((form.get('file') as File).name, 'fixture.pdf');
      return new Response(JSON.stringify({ success: true, asset: { id: 'shared-fixture', name: 'fixture.pdf', kind: 'datasheet' } }));
    };
    const first = await uploadEquipmentAsset('https://qa.example.invalid/', 'synthetic', pdf, 'datasheet');
    assert.equal(first.id, 'shared-fixture');
    assert.equal(requests, 1);
    globalThis.fetch = async () => new Response(JSON.stringify({ error: 'Permisos insuficientes' }), { status: 403 });
    await assert.rejects(uploadEquipmentAsset('https://qa.example.invalid', 'synthetic', pdf, 'datasheet'), /Permisos insuficientes/);
    globalThis.fetch = async (url, init) => {
      assert.equal(String(url), 'https://qa.example.invalid/api/equipment-assets/asset%2Fencoded');
      assert.ok(!String(url).includes('synthetic'), 'Credentials never enter attachment URLs');
      assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer synthetic');
      return new Response('%PDF-private', { headers: { 'Content-Type': 'application/pdf' } });
    };
    const downloaded = await fetchEquipmentAsset('https://qa.example.invalid', 'synthetic', 'asset/encoded');
    assert.equal(await downloaded.text(), '%PDF-private');
    globalThis.fetch = async () => new Response('', { status: 404 });
    await assert.rejects(fetchEquipmentAsset('https://qa.example.invalid', 'synthetic', 'missing'), /HTTP 404/);
  } finally { globalThis.fetch = originalFetch; }
});

await section('EquipmentCatalog', async () => {
  // --- TEST 1: Verificar que DEFAULT_EQUIPMENT_CATALOG no contenga modelos HinaESS duplicados ---
  const hinaessBatteries = DEFAULT_EQUIPMENT_CATALOG.filter(
    (e) => e.type === 'battery' && (e.brand.toLowerCase().includes('hinaess') || e.displayName.toLowerCase().includes('hinaess'))
  );
  hinaessBatteries.forEach((b) => console.log(`  - [${b.id}] ${b.displayName} (${b.capacityKWh} kWh)`));
  if (hinaessBatteries.length !== 1) {
    throw new Error(`❌ Expected exactly 1 HinaESS battery in defaults, found ${hinaessBatteries.length}`);
  }
  assert.ok(!(DEFAULT_EQUIPMENT_CATALOG.some((e) => e.id === 'eq-bat-hinaess-powergem-max')), '❌ Redundant eq-bat-hinaess-powergem-max still found in DEFAULT_EQUIPMENT_CATALOG');
  // --- TEST 2: CRUD removeEquipmentItem & deletedEquipmentIds tombstoning ---
  const store = useSimulationStore.getState();
  // Crear un equipo de prueba
  const dummyItem: SolarEquipmentItem = {
    id: 'eq-test-dummy-123', type: 'battery', brand: 'TestBrand', modelSeries: 'TestSeries', displayName: 'Batería de Prueba 10kWh', capacityKWh: 10, isCustom: true,
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  };
  store.addEquipmentItem(dummyItem);
  let currentCatalog = useSimulationStore.getState().equipmentCatalog;
  assert.ok(currentCatalog.some((e) => e.id === dummyItem.id), '❌ Failed to add dummy item to catalog');
  // Eliminar el equipo
  store.removeEquipmentItem(dummyItem.id);
  const storeAfterDelete = useSimulationStore.getState();
  assert.ok(!(storeAfterDelete.equipmentCatalog.some((e) => e.id === dummyItem.id)), '❌ Item still present in equipmentCatalog after removeEquipmentItem');
  assert.ok(storeAfterDelete.deletedEquipmentIds?.includes(dummyItem.id), '❌ Item ID was not recorded in deletedEquipmentIds tombstone array');
  // --- TEST 3: Smart Match Detection for Datasheet Scanner ---
  // 3a. Batería similar a HinaESS 16kWh verificada
  const scannedHinaessVariant: ExtractedEquipmentVariant = {
    id: 'var-hinaess-scan', displayName: 'Batería HinaESS PowerGem Max (16.08kWh)', modelCode: 'PowerGem Max', capacityKWh: 16.08, capacityAh: 314, voltageV: 51.2, dodPct: 90,
    cycles: 8000, chemistry: 'LiFePO4',
  };
  const matchBattery = findCatalogMatchForVariant(scannedHinaessVariant, 'battery', 'HinaESS', DEFAULT_EQUIPMENT_CATALOG);
  console.log('Battery match result:', matchBattery ? {
    matchedId: matchBattery.matchedItem.id, matchedName: matchBattery.matchedItem.displayName, score: matchBattery.score, reason: matchBattery.reason,
  } : 'NO MATCH');
  assert.ok(!(!matchBattery || matchBattery.matchedItem.id !== 'eq-bat-hinaess-16k' || matchBattery.score < 0.85), '❌ Failed to match scanned HinaESS battery to existing catalog item');
  // 3b. Panel Canadian Solar 615W
  const scannedPanelVariant: ExtractedEquipmentVariant = {
    id: 'var-cs-615-scan', displayName: 'CS6.1-72TB-615 Bimax', modelCode: 'CS6.1-72TB-615', powerW: 615, efficiencyPct: 22.8, voc: 50.2, isc: 15.6,
  };
  const matchPanel = findCatalogMatchForVariant(scannedPanelVariant, 'panel', 'Canadian Solar', DEFAULT_EQUIPMENT_CATALOG);
  console.log('Panel match result:', matchPanel ? {
    matchedId: matchPanel.matchedItem.id, matchedName: matchPanel.matchedItem.displayName, score: matchPanel.score, reason: matchPanel.reason,
  } : 'NO MATCH');
  assert.ok(!(!matchPanel || matchPanel.matchedItem.id !== 'eq-mod-cs-615' || matchPanel.score < 0.85), '❌ Failed to match Canadian Solar 615W panel');
  // 3c. Batería claramente diferente (no debe coincidir falsamente)
  const differentBatteryVariant: ExtractedEquipmentVariant = {
    id: 'var-hinaess-mini', displayName: 'HinaESS PowerGem Mini 5.12kWh', modelCode: 'PowerGem Mini 5k', capacityKWh: 5.12, capacityAh: 100, voltageV: 51.2,
  };
  const matchDifferent = findCatalogMatchForVariant(differentBatteryVariant, 'battery', 'HinaESS', DEFAULT_EQUIPMENT_CATALOG);
  if (matchDifferent !== null) {
    throw new Error(`❌ False positive match: 5.12 kWh battery matched with ${matchDifferent.matchedItem.displayName}`);
  }
  // --- TEST 4: Action handling: Update existing vs Create independent new item ---
  // 4a. Update existing item
  const matchedItemOriginal = DEFAULT_EQUIPMENT_CATALOG.find((e) => e.id === 'eq-bat-hinaess-16k')!;
  const initialCycles = matchedItemOriginal.cycles || 6000;
  store.updateEquipmentItem('eq-bat-hinaess-16k', { cycles: 9999, updatedAt: new Date().toISOString() });
  const updatedItem = useSimulationStore.getState().equipmentCatalog.find((e) => e.id === 'eq-bat-hinaess-16k');
  assert.ok(!(updatedItem?.cycles !== 9999), `❌ Update failed: expected cycles to be 9999, got ${updatedItem?.cycles}`);
  // Restaurar ciclos originales
  store.updateEquipmentItem('eq-bat-hinaess-16k', { cycles: initialCycles });
  // 4b. Create independent new item even if matching
  const independentItem: SolarEquipmentItem = {
    id: 'eq-bat-hinaess-v2-distinct', type: 'battery', brand: 'HinaESS', modelSeries: 'PowerGem Max Gen 2', displayName: 'Batería HinaESS PowerGem Max Gen 2 (16.08kWh)',
    capacityKWh: 16.08, capacityAh: 314, voltageV: 51.2, isCustom: true, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  };
  store.addEquipmentItem(independentItem);
  const catalogWithBoth = useSimulationStore.getState().equipmentCatalog;
  const originalInCatalog = catalogWithBoth.find((e) => e.id === 'eq-bat-hinaess-16k');
  const newInCatalog = catalogWithBoth.find((e) => e.id === independentItem.id);
  assert.ok(!(!originalInCatalog || !newInCatalog), '❌ Both items should coexist when user selects "create_new"');
  // Limpiar el item independiente de prueba
  store.removeEquipmentItem(independentItem.id);
  // --- TEST 5: Apply Supplier Price to Project for Battery (Model & Feedback Sync) ---
  const hinaessItem = useSimulationStore.getState().equipmentCatalog.find((e) => e.id === 'eq-bat-hinaess-16k')!;
  const testSupplierPrice = {
    id: 'sp-test-yake-1990', supplierName: 'YAKE POWER', priceUSD: 1990.0, updatedAt: new Date().toISOString(), stockStatus: 'in_stock' as const, source: 'manual' as const,
  };
  // Agregar precio de proveedor al equipo
  store.addOrUpdateSupplierPrice(hinaessItem.id, testSupplierPrice);
  // Crear un proyecto activo de prueba para verificar la aplicación
  store.createNewProject({ name: 'Proyecto de Prueba Catálogo Batería' });
  // Simular que el proyecto activo tenía un nombre legado de batería
  store.updateSpecs({
    batteries: [{ id: 'legacy-battery', brandModel: 'Banco de Baterías de Litio HinaESS PowerGem Max 16.08kWh', capacityKWh: 16.08, count: 1 }], hasBattery: true,
  });
  // Aplicar el precio del proveedor al proyecto activo pasando el item
  store.applySupplierPriceToProject('battery', testSupplierPrice, hinaessItem);
  const activeProject = useSimulationStore.getState().getActiveProject();
  const batteryGroup = activeProject.specs.batteries?.[0];
  assert.ok(!(batteryGroup?.unitPriceUSD !== 1990), `❌ Expected battery unitPriceUSD to be 1990, got ${batteryGroup?.unitPriceUSD}`);
  if (batteryGroup?.brandModel !== hinaessItem.displayName) {
    throw new Error(`❌ Expected battery brandModel to be synchronized to "${hinaessItem.displayName}", got "${batteryGroup?.brandModel}"`);
  }
  assert.ok(!(batteryGroup?.selectedSupplierInfo?.supplierName !== 'YAKE POWER'), `❌ Expected the battery group supplier to be "YAKE POWER", got "${batteryGroup?.selectedSupplierInfo?.supplierName}"`);
  assert.ok(!(batteryGroup?.selectedSupplierInfo?.supplierPriceId !== 'sp-test-yake-1990'), `❌ Expected supplierPriceId to match "sp-test-yake-1990"`);
  assert.ok(!('batteryBrandModel' in activeProject.specs || 'selectedSupplierInfo' in activeProject.specs), '❌ Applying a supplier price must not write the legacy mirror');
  // Limpiar el precio de prueba y el proyecto
  store.removeSupplierPrice(hinaessItem.id, testSupplierPrice.id);
  store.deleteProject(activeProject.id);
  // --- TEST 6: Brand Field Support, Matching & Alias Resolution ---
  // 6a. Comparación de marcas con alias (Luxpower vs LuxpowerTek)
  const scannedLuxVariant: ExtractedEquipmentVariant = {
    id: 'var-lux-test', displayName: 'Inversor Luxpower LXP-LB-US 8K (8.0Kw)', modelCode: 'LXP-LB-US 8k', powerKW: 8.0, maxAcPowerKW: 8.0,
  };
  const matchLux = findCatalogMatchForVariant(
    scannedLuxVariant,
    'inverter',
    'Luxpower', // Alias sin el sufijo Tek
    DEFAULT_EQUIPMENT_CATALOG
  );
  assert.ok(!(!matchLux || matchLux.matchedItem.id !== 'eq-inv-luxpower-8k'), '❌ Failed to match Luxpower alias to LuxpowerTek catalog item');
  // 6b. Coincidencia e inferencia de marca cuando el item del catálogo tenía marca genérica o vacía
  const legacyItemWithoutBrand: SolarEquipmentItem = {
    id: 'eq-inv-weco-legacy',
    type: 'inverter',
    brand: 'Fabricante', // Marca genérica legacy
    modelSeries: 'XT-8K',
    displayName: 'Inversor WeCo XT-8K (8.0Kw)',
    powerKW: 8.0,
    maxAcPowerKW: 8.8,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  const scannedWecoVariant: ExtractedEquipmentVariant = { id: 'var-weco-8k', displayName: 'Inversor WeCo XT-8K (8.0Kw)', modelCode: 'XT-8K', powerKW: 8.0, maxAcPowerKW: 8.8 };
  const matchWeco = findCatalogMatchForVariant(scannedWecoVariant, 'inverter', 'WeCo', [...DEFAULT_EQUIPMENT_CATALOG, legacyItemWithoutBrand]);
  assert.ok(!(!matchWeco || matchWeco.matchedItem.id !== 'eq-inv-weco-legacy'), '❌ Failed to infer brand from displayName when catalog item had generic brand "Fabricante"');
  // 6c. Registro de nueva marca e indexación en catálogo
  const newBrandItem: SolarEquipmentItem = {
    id: 'eq-inv-solis-new-brand', type: 'inverter', brand: 'Solis', modelSeries: 'S6-GR1P5K', displayName: 'Inversor Solis S6-GR1P5K 5K (5.0Kw)', powerKW: 5.0,
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  };
  store.addEquipmentItem(newBrandItem);
  const catalogAfterNewBrand = useSimulationStore.getState().equipmentCatalog;
  const retrievedNewBrand = catalogAfterNewBrand.find((e) => e.brand === 'Solis');
  assert.ok(retrievedNewBrand, '❌ New brand "Solis" was not properly indexed in equipmentCatalog');
  // Limpiar item de prueba
  store.removeEquipmentItem(newBrandItem.id);
});

await section('EquipmentDisplay', async () => {
  const item = (over: Partial<SolarEquipmentItem> & Pick<SolarEquipmentItem, 'id' | 'type' | 'displayName'>): SolarEquipmentItem =>
    ({ brand: 'Marca', modelSeries: '', createdAt: '2026-01-01', updatedAt: '2026-01-01', ...over });
  const offer = (id: string, supplierName: string, priceUSD: number, extra: Partial<EquipmentSupplierPrice> = {}): EquipmentSupplierPrice =>
    ({ id, supplierName, priceUSD, updatedAt: '2026-01-01', ...extra });
  const generic: GenericPriceInfo = { priceUSD: 88.5, observedAt: '2026-11-01T12:00:00.000Z', observationId: 'po-00000000-0000-4000-8000-000000000201' };
  // --- Precio mostrado: proveedor antes que genérico, genérico antes que nada ---
  {
    const panel = item({ id: 'p', type: 'panel', displayName: 'P', powerW: 600, supplierPrices: [offer('a', 'Alfa', 96), offer('b', 'Beta', 90), offer('c', 'Gamma', 10, { stockStatus: 'out_of_stock' })] });
    assert.deepEqual(displayedEquipmentPrice(panel, generic), { kind: 'supplier', priceUSD: 90, perWpUSD: 0.15, supplierName: 'Beta', offers: 3 });
    const preferred = displayedEquipmentPrice({ ...panel, preferredSupplierId: 'a' }, generic);
    assert.equal(preferred.kind === 'supplier' && preferred.priceUSD, 96, 'la oferta preferida manda, igual que al cotizar');
    const onlyGeneric = item({ id: 'g', type: 'panel', displayName: 'G', powerW: 590 });
    assert.deepEqual(displayedEquipmentPrice(onlyGeneric, generic), { kind: 'generic', priceUSD: 88.5, perWpUSD: 0.15, offers: 0 });
    const soldOut = displayedEquipmentPrice({ ...onlyGeneric, supplierPrices: [offer('c', 'Gamma', 10, { stockStatus: 'out_of_stock' })] }, generic);
    assert.deepEqual([soldOut.kind, soldOut.offers], ['generic', 1], 'solo ofertas agotadas: precio genérico');
    assert.deepEqual(displayedEquipmentPrice(onlyGeneric, null), { kind: 'none', offers: 0 });
    const inverter = displayedEquipmentPrice(item({ id: 'i', type: 'inverter', displayName: 'I', powerKW: 8 }), generic);
    assert.equal(inverter.kind === 'generic' && inverter.perWpUSD, undefined, 'precio por Wp solo en módulos');
    const noPower = displayedEquipmentPrice(item({ id: 'n', type: 'panel', displayName: 'N' }), generic);
    assert.equal(noPower.kind === 'generic' && noPower.perWpUSD, undefined, 'sin potencia no hay precio por Wp');
  }
  // --- Resumen de la fila: nombre sin prefijo ni potencia repetida, potencia y tipo ---
  {
    const canadian = equipmentRowSummary(item({ id: 'c', type: 'panel', brand: 'Canadian Solar', displayName: 'Módulos Canadian Solar CS6.1-72TB-590 (590W)', powerW: 590, category: 'Bifacial N-Type TOPCon', efficiencyPct: 21.8, tempCoeff: -0.29 }));
    assert.deepEqual(canadian, { title: 'Canadian Solar CS6.1-72TB-590', power: '590 W', tags: ['Bifacial', 'TOPCon'], brand: undefined });
    const deye = equipmentRowSummary(item({ id: 'd', type: 'inverter', brand: 'Deye', displayName: 'Inversor Deye SUN-10K-SG05LP2-US-SM3 (10.0Kw)', powerKW: 10, category: 'Inversor Híbrido Split Phase', voltageMPPT: '150-425V' }));
    assert.deepEqual(deye, { title: 'Deye SUN-10K-SG05LP2-US-SM3', power: '10 kW', tags: ['Híbrido', 'Split-phase'], brand: undefined });
    const lux = equipmentRowSummary(item({ id: 'l', type: 'inverter', brand: 'LuxpowerTek', displayName: 'Inversor Lux Power LXP-LB-US 8K (8.0Kw)', powerKW: 8, category: 'Híbrido Split Phase 120/240V' }));
    assert.equal(lux.brand, undefined, '«Lux Power» ya nombra a LuxpowerTek');
    const nameless = equipmentRowSummary(item({ id: 'x', type: 'inverter', brand: 'Huawei', displayName: 'Inversor SUN2000-20KTL (20kW)', powerKW: 20, category: 'On-Grid Trifásico' }));
    assert.deepEqual(nameless, { title: 'SUN2000-20KTL', power: '20 kW', tags: ['On-grid', 'Trifásico'], brand: 'Huawei' });
    const mono = equipmentRowSummary(item({ id: 'm', type: 'inverter', displayName: 'Inversor de inyección monofásico X', powerKW: 5 }));
    assert.deepEqual(mono.tags, ['On-grid', 'Monofásico']);
    const battery = equipmentRowSummary(item({ id: 'b', type: 'battery', brand: 'HinaESS', displayName: 'Batería HinaESS PowerGem Max (16.08kWh)', capacityKWh: 16.08, category: 'Batería Litio LiFePO4', voltageV: 51.2, dodPct: 90 }));
    assert.deepEqual(battery, { title: 'HinaESS PowerGem Max', power: '16.08 kWh', tags: ['LFP', '51.2 V'], brand: undefined });
    const high = equipmentRowSummary(item({ id: 'h', type: 'battery', displayName: 'Batería Torre HV', capacityKWh: 20, chemistry: 'NMC', voltageV: 384 }));
    assert.deepEqual(high.tags, ['NMC', '384 V'], 'el voltaje distingue modelos de igual capacidad');
    assert.deepEqual(equipmentRowSummary(item({ id: 'hv', type: 'battery', displayName: 'Torre alto voltaje', capacityKWh: 20 })).tags, ['Alto voltaje'], 'sin cifra, la palabra');
    // Sin etiquetas falsas.
    const tags = (displayName: string, type: SolarEquipmentItem['type'] = 'inverter', extra: Partial<SolarEquipmentItem> = {}) =>
      equipmentRowSummary(item({ id: 't', type, displayName, ...extra })).tags;
    assert.deepEqual(tags('Inversor Microcare 5kW'), [], 'una marca con «micro» no es un microinversor');
    assert.deepEqual(tags('Microinversor X'), ['Microinversor']);
    assert.deepEqual(tags('Inversor Híbrido 8kW 2 MPPT strings'), ['Híbrido'], '«strings» de MPPT no es on-grid');
    assert.deepEqual(tags('Inversor string 20kW'), ['On-grid']);
    assert.deepEqual(tags('Panel Monofacial 450', 'panel', { bifacialityPct: 70 }), ['Monofacial']);
    // El prefijo no deja el título empezando por «de».
    assert.equal(equipmentRowSummary(item({ id: 'de', type: 'battery', displayName: 'Batería de Litio 5 kWh', capacityKWh: 5 })).title, 'Batería de Litio 5 kWh');
    // Una cifra entre paréntesis que no es la potencia del equipo se conserva.
    const other = equipmentRowSummary(item({ id: 'o', type: 'panel', displayName: 'Panel Kit (100W) Pro', powerW: 600 }));
    assert.equal(other.title, 'Kit (100W) Pro');
    const bare = equipmentRowSummary(item({ id: 'e', type: 'panel', displayName: 'Panel (600W)', powerW: 600 }));
    assert.ok(bare.title.length > 0, 'el título nunca queda vacío');
  }
  // --- Teclado de la lista: flechas, Inicio y Fin; subir desde la primera vuelve al buscador ---
  {
    assert.equal(listNavigation('ArrowDown', -1, 3), 0);
    assert.equal(listNavigation('ArrowDown', 0, 3), 1);
    assert.equal(listNavigation('ArrowDown', 2, 3), 2);
    assert.equal(listNavigation('ArrowUp', 2, 3), 1);
    assert.equal(listNavigation('ArrowUp', 0, 3), -1);
    assert.equal(listNavigation('Home', 2, 3), 0);
    assert.equal(listNavigation('End', 0, 3), 2);
    assert.equal(listNavigation('ArrowDown', -1, 0), null);
    assert.equal(listNavigation('a', 0, 3), null);
    assert.equal(listNavigation('Home', -1, 3), null, 'en el buscador Inicio/Fin mueven el cursor');
  }
  // --- El selector muestra el precio como botón; el genérico en ámbar con ⓘ; sin precio, «Agregar precio» ---
  {
    const items = [
      item({ id: 'p1', type: 'panel', brand: 'Alfa Solar', displayName: 'Módulos Alfa Solar A-600 (600W)', powerW: 600, efficiencyPct: 22.1, tempCoeff: -0.29, isCustom: true, supplierPrices: [offer('s1', 'Distribuidora Uno', 90)] }),
      item({ id: 'p2', type: 'panel', brand: 'Beta', displayName: 'Beta B-590', powerW: 590 }),
      item({ id: 'p3', type: 'panel', brand: 'Beta', displayName: 'Beta B-580', powerW: 580 }),
    ];
    const render = () => {
      Object.assign(useSimulationStore.getInitialState(), useSimulationStore.getState());
      return renderToStaticMarkup(React.createElement(SearchableEquipmentSelect, { type: 'panel', items, selectedValue: '', onSelect: () => {}, onOpenScanner: () => {}, label: 'Modelo', defaultOpen: true }));
    };
    const syncSettings = useSimulationStore.getState().syncSettings;
    useSimulationStore.setState({
      syncSettings: { ...syncSettings, serverUrl: 'https://catalog.invalid', authToken: 'synthetic', currentUser: { id: 'qa', name: 'QA', email: 'qa@example.invalid', role: 'EDITOR', organizationId: 'org-qa' } },
      genericPrices: { p2: generic }, pricePending: { observations: [], voids: [] },
    });
    const markup = render();
    const options = markup.slice(markup.indexOf('role="listbox"')).split('role="option"').slice(1);
    assert.equal(options.length, 3);
    const row = (name: string) => options.find((option) => option.includes(name))!;
    const supplied = row('Alfa Solar A-600');
    assert.match(supplied, /<button[^>]*data-price-kind="supplier"[^>]*>/);
    assert.match(supplied, /US\$\s?90[.,]00/);
    assert.match(supplied, /\$0[.,]150\/Wp/);
    assert.match(supplied, /aria-label="[^"]*Distribuidora Uno[^"]*"/);
    assert.doesNotMatch(supplied, /pd-warn-text|sin proveedor/, 'la oferta usa el color normal');
    assert.doesNotMatch(supplied, /22\.1|0\.29|>IA<|Módulos Alfa Solar A-600 \(600W\)</, 'sin descripción sobrante');
    assert.equal(supplied.match(/>[^<]*Alfa Solar[^<]*</g)!.length, 1, 'la marca se lee una vez');
    const referential = row('Beta B-590');
    assert.match(referential, /data-price-kind="generic"[^>]*class="[^"]*text-pd-warn-text/);
    assert.match(referential, /US\$\s?88[.,]50/);
    assert.match(referential, /Precio genérico, sin proveedor/);
    assert.match(referential, /aria-label="Sobre el precio genérico"/);
    // El ⓘ va en la línea del nombre para no quitarle sitio a potencia y tipo.
    assert.ok(referential.indexOf('Sobre el precio genérico') < referential.indexOf('590 W'));
    const unpriced = row('Beta B-580');
    assert.match(unpriced, /data-price-kind="none"/);
    assert.match(unpriced, />Agregar precio</);
    assert.doesNotMatch(markup, /\+ Prov\.|[0-9] prov\./);
    // Dos líneas: nombre y $/Wp arriba; potencia, tipo y precio abajo. Ninguna etiqueta se parte.
    assert.ok(supplied.indexOf('/Wp') < supplied.indexOf('600 W'), 'el precio por Wp va junto al nombre');
    assert.ok(supplied.indexOf('600 W') < supplied.indexOf('data-price-kind'), 'el precio va en la línea de potencia y tipo');
    assert.match(supplied, /<span class="whitespace-nowrap">600 W<\/span>/);
    // Chips de marca: se acomodan en varias líneas en vez de cortarse.
    const chips = markup.match(/<div[^>]*data-brand-filter[^>]*>/)?.[0] ?? '';
    assert.match(chips, /flex-wrap/);
    assert.doesNotMatch(chips, /overflow-x-auto/);
    useSimulationStore.setState({ syncSettings, genericPrices: {} });
  }
  // --- Al cerrar los proveedores el foco vuelve al precio, salvo que se abra el escáner de precios encima ---
  {
    let focused = 0;
    const button = { isConnected: true, focus: () => { focused += 1; } } as unknown as HTMLButtonElement;
    const target = item({ id: 'f', type: 'panel', displayName: 'F' });
    const settle = () => new Promise((resolve) => setTimeout(resolve, 5));
    openPrices(target, button);
    useSimulationStore.getState().closeSupplierPriceModal();
    await settle();
    assert.equal(focused, 1);
    openPrices(target, button);
    useSimulationStore.getState().openAIPriceCatalogModal();
    useSimulationStore.getState().closeSupplierPriceModal();
    await settle();
    assert.equal(focused, 1, 'el foco no queda detrás del escáner');
    useSimulationStore.getState().closeAIPriceCatalogModal();
  }
});

await section('EquipmentEditor', async () => {
  registerHooks({ load: (url, context, next) => (url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : next(url, context)) });
  const { useSimulationStore } = await import('../store/useSimulationStore');
  const { EquipmentEditorModal, patchEquipmentDraft, nameFollowsSuggestion, genericPriceUpdate } = await import('../components/common/EquipmentEditorModal');
  const { commitOfferDraft, resolvePendingOffer, formatOfferPrice } = await import('../components/common/equipment/EquipmentOffersEditor');
  const { assetsSummary } = await import('../components/common/equipment/EquipmentAssetsEditor');
  const { draftFromOffer } = await import('../features/equipmentPrices/offerForm');
  const { canPriceEquipment } = await import('../store/slices/equipmentPriceSlice');
  // --- Nombre en el selector: sigue la sugerencia mientras no se edite a mano. ----------------------------------------
  {
    let draft: Partial<SolarEquipmentItem> = { id: 'eq-panel-1', type: 'panel', brand: '', modelSeries: '', displayName: '', powerW: 600 };
    draft = patchEquipmentDraft(draft, { brand: 'Canadian Solar' });
    assert.equal(draft.displayName, 'Módulos Canadian Solar (600W)', 'se completa al escribir la marca');
    draft = patchEquipmentDraft(draft, { modelSeries: 'CS6.1-72TB' });
    assert.equal(draft.displayName, 'Módulos Canadian Solar CS6.1-72TB (600W)');
    draft = patchEquipmentDraft(draft, { powerW: 610 });
    assert.equal(draft.displayName, 'Módulos Canadian Solar CS6.1-72TB (610W)', 'y con la potencia');
    assert.equal(nameFollowsSuggestion(draft), true);
    draft = patchEquipmentDraft(draft, { displayName: 'Panel bifacial de la casa' });
    assert.equal(nameFollowsSuggestion(draft), false, 'editado a mano');
    draft = patchEquipmentDraft(draft, { powerW: 620, modelSeries: 'CS6.1-72TD' });
    assert.equal(draft.displayName, 'Panel bifacial de la casa', 'lo escrito a mano se respeta');
    draft = patchEquipmentDraft(draft, { displayName: '' });
    draft = patchEquipmentDraft(draft, { brand: 'Canadian Solar ' });
    assert.equal(draft.displayName, 'Módulos Canadian Solar CS6.1-72TD (620W)', 'vaciado, vuelve a seguir la sugerencia');
    draft = patchEquipmentDraft(draft, { type: 'inverter', powerKW: 8 });
    assert.equal(draft.displayName, 'Inversor Canadian Solar CS6.1-72TD (8 kW)', 'el tipo cambia el prefijo');
    const existing = patchEquipmentDraft({ type: 'battery', brand: 'Hina', displayName: 'Batería de siempre', capacityKWh: 16 }, { capacityKWh: 32 });
    assert.equal(existing.displayName, 'Batería de siempre', 'un nombre guardado distinto de la sugerencia no se toca');
  }
  // --- Ofertas: formulario único, RD$ conservados, duplicados bloqueados, borrador pendiente. ------------------------
  const usd: EquipmentSupplierPrice = { id: 'sp-a', supplierName: 'Dist A', priceUSD: 95, currency: 'USD', stockStatus: 'in_stock', updatedAt: '2026-11-01T00:00:00.000Z', source: 'manual' };
  const peso: EquipmentSupplierPrice = { id: 'sp-p', supplierName: 'Pesos SRL', priceUSD: 96.67, currency: 'DOP', priceDOP: 5800, stockStatus: 'on_order', sku: 'EP-1', updatedAt: '2026-11-01T00:00:00.000Z', source: 'ai_import' as EquipmentSupplierPrice['source'] };
  const offers = [usd, peso];
  const now = '2026-12-03T12:00:00.000Z';
  {
    assert.equal(formatOfferPrice(usd), 'US$ 95.00');
    assert.match(formatOfferPrice(peso), /^RD\$ 5,800\.00 ≈ US\$ 96\.67$/);
    // Editar la oferta en RD$ sin cambiar el importe: nada cambia (ni el US$ ni la fecha ni el origen).
    const same = commitOfferDraft(offers, { id: 'sp-p', draft: draftFromOffer(peso, 60) }, now);
    assert.ok(same.ok);
    assert.deepEqual(same.prices, offers, 'sin cambios, la lista queda igual');
    // Cambiar solo la disponibilidad: conserva RD$, el US$ guardado y el origen.
    const stock = commitOfferDraft(offers, { id: 'sp-p', draft: { ...draftFromOffer(peso, 60), stockStatus: 'in_stock' } }, now);
    assert.ok(stock.ok);
    const kept = stock.prices.find((offer) => offer.id === 'sp-p')!;
    assert.equal(kept.currency, 'DOP');
    assert.equal(kept.priceDOP, 5800);
    assert.equal(kept.priceUSD, 96.67, 'el US$ no se recalcula si el importe no cambió');
    assert.equal(kept.sku, 'EP-1');
    assert.equal(kept.stockStatus, 'in_stock');
    // Cambiar el importe en RD$: se convierte con la tasa del borrador.
    const repriced = commitOfferDraft(offers, { id: 'sp-p', draft: { ...draftFromOffer(peso, 60), amount: '6000' } }, now);
    assert.ok(repriced.ok);
    assert.equal(repriced.prices[1].priceDOP, 6000);
    assert.equal(repriced.prices[1].priceUSD, Math.round((6000 / 60) * 100) / 100);
    assert.equal(repriced.prices[1].source, 'manual');
    // Proveedor repetido: bloqueado, con el id de la oferta existente para «Editar su oferta».
    const duplicate = commitOfferDraft(offers, { draft: { ...draftFromOffer(undefined, 60), supplierName: ' dist a ', amount: '90' } }, now);
    assert.equal(duplicate.ok, false);
    assert.equal(!duplicate.ok && duplicate.error.existingId, 'sp-a');
    // Nueva oferta: id propio, al final.
    const added = commitOfferDraft(offers, { draft: { ...draftFromOffer(undefined, 60), supplierName: 'Nuevo', amount: '88' } }, now, () => 'sp-new');
    assert.ok(added.ok);
    assert.equal(added.prices.length, 3);
    assert.deepEqual({ id: added.prices[2].id, supplierName: added.prices[2].supplierName, priceUSD: added.prices[2].priceUSD, currency: added.prices[2].currency }, { id: 'sp-new', supplierName: 'Nuevo', priceUSD: 88, currency: 'USD' });
    // Al guardar el equipo con un borrador abierto: vacío se descarta; válido se incluye; inválido detiene el guardado.
    assert.deepEqual(resolvePendingOffer(offers, null, now), { ok: true, prices: offers });
    assert.deepEqual(resolvePendingOffer(offers, { draft: draftFromOffer(undefined, 60) }, now), { ok: true, prices: offers });
    const pending = resolvePendingOffer(offers, { draft: { ...draftFromOffer(undefined, 60), supplierName: 'Otro', amount: '70' } }, now, () => 'sp-x');
    assert.ok(pending.ok && pending.prices.length === 3 && pending.prices[2].id === 'sp-x');
    const broken = resolvePendingOffer(offers, { draft: { ...draftFromOffer(undefined, 60), supplierName: 'Otro', amount: '0' } }, now);
    assert.equal(broken.ok, false);
  }
  // --- Precio genérico opcional: solo con permiso, solo si cambió, > 0. ----------------------------------------------
  {
    const current: GenericPriceInfo = { priceUSD: 88.5, observedAt: '2026-11-01T12:00:00.000Z', observationId: 'po-00000000-0000-4000-8000-000000000001' };
    assert.deepEqual(genericPriceUpdate('95', current, false), { ok: true, priceUSD: null }, 'sin permiso nunca se fija');
    assert.deepEqual(genericPriceUpdate(null, current, true), { ok: true, priceUSD: null }, 'sin tocar el campo');
    assert.deepEqual(genericPriceUpdate('  ', current, true), { ok: true, priceUSD: null }, 'vacío no quita el vigente');
    assert.deepEqual(genericPriceUpdate('88.50', current, true), { ok: true, priceUSD: null }, 'igual al vigente');
    assert.deepEqual(genericPriceUpdate('95', current, true), { ok: true, priceUSD: 95 });
    assert.deepEqual(genericPriceUpdate('120.456', null, true), { ok: true, priceUSD: 120.46 });
    assert.equal(genericPriceUpdate('0', null, true).ok, false);
    assert.equal(genericPriceUpdate('abc', null, true).ok, false);
    // El guardado del catálogo lo fija con setGenericPrice(…, 'manual') después de verificar el equipo guardado.
    const tab = readFileSync('src/components/common/EquipmentManagerSettingsTab.tsx', 'utf8');
    const verified = tab.indexOf('stored.displayName !== itemToSave.displayName');
    const setter = tab.indexOf("setGenericPrice(itemToSave.id, overrides.genericPriceUSD, 'manual')");
    assert.ok(verified > 0 && setter > verified, 'el genérico se fija tras verificar el guardado');
    assert.match(tab, /canPriceEquipment\(/, 'el permiso sale de canPriceEquipment');
  }
  // --- Render: textos, secciones y selectores de archivo en español. ------------------------------------------------
  const editor = { id: 'ana', name: 'Ana', email: 'ana@example.invalid', role: 'EDITOR' as 'EDITOR' | 'LECTOR', organizationId: 'org-a' };
  useSimulationStore.setState({ syncSettings: { ...useSimulationStore.getState().syncSettings, serverUrl: 'https://editor.invalid', authToken: 'synthetic', currentUser: editor }, equipmentCatalog: [] });
  Object.assign(useSimulationStore.getInitialState(), useSimulationStore.getState());
  const render = (props: Record<string, unknown>) => renderToStaticMarkup(React.createElement(EquipmentEditorModal, {
    isDark: false, canEdit: true, isNewItem: true, setEditingItem: noop, setIsEditorOpen: noop, handleSaveEditor: noop, feedbackMessage: null, allUniqueBrands: [],
    equipmentCatalog: [], assetBusy: false, setAssetBusy: noop, editorRef: { current: null }, readOnlyReason: null,
    editingItem: { id: 'eq-panel-1', type: 'panel', brand: '', modelSeries: '', displayName: '', powerW: 600 }, ...props,
  } as never));
  {
    const html = render({ genericPrice: null, canPriceGeneric: true });
    assert.match(html, /<h2[^>]*>Agregar equipo<\/h2>/);
    assert.match(html, /Tipo y modelo/);
    assert.match(html, /Datos técnicos/);
    assert.match(html, /Nombre en el selector \*/);
    assert.match(html, /Marca \*/);
    assert.match(html, /Modelo o serie/);
    assert.match(html, /Potencia \(Wp\) \*/);
    assert.match(html, /<summary[^>]*>.*Precios \(opcional\).*Sin ofertas/s);
    assert.match(html, /<summary[^>]*>.*Precio genérico \(opcional\).*Sin precio genérico/s);
    assert.match(html, /<summary[^>]*>.*Ficha técnica e imágenes \(opcional\).*Sin archivos/s);
    assert.match(html, /Precio genérico \(US\$\)/, 'campo para fijar el genérico');
    assert.match(html, />Agregar equipo<\/button>|>Agregar equipo<\/span>/, 'botón final');
    assert.doesNotMatch(html, /Display Name|Agregar al Catálogo|Agregar Nuevo Equipo|Precios y proveedores|Se cambia desde las ofertas/);
    assert.doesNotMatch(html, /Usar nombre sugerido/, 'sin nombre propio no hay nada que restaurar');
    assert.match(html, /suppliers-workspace/);
    assert.match(html, /data-theme="light"/);
    // Selectores de archivo: botón propio en español y el nombre o «Ningún archivo»; el input nativo queda oculto.
    assert.equal((html.match(/Elegir archivo…/g) || []).length, 2);
    assert.match(html, /Ningún archivo/);
    for (const input of html.match(/<input[^>]*type="file"[^>]*>/g) || []) assert.match(input, /class="sr-only"/, 'input nativo oculto');
    assert.doesNotMatch(html, /bg-(amber|cyan|emerald)-50/, 'sin cuadros de color grandes');
    assert.match(renderToStaticMarkup(React.createElement(EquipmentEditorModal, {
      isDark: true, canEdit: true, isNewItem: true, setEditingItem: noop, setIsEditorOpen: noop, handleSaveEditor: noop, feedbackMessage: null,
      allUniqueBrands: [], equipmentCatalog: [], assetBusy: false, setAssetBusy: noop, editorRef: { current: null }, readOnlyReason: null,
      editingItem: { id: 'eq-panel-1', type: 'panel', displayName: '' },
    } as never)), /data-theme="dark"/);
  }
  {
    const item: SolarEquipmentItem = {
      id: 'eq-b', type: 'battery', brand: 'Hina', modelSeries: 'PowerGem', displayName: 'Batería de la casa', capacityKWh: 16, createdAt: '2026-01-01', updatedAt: '2026-01-01',
      supplierPrices: offers, datasheetAssetId: 'ds', datasheetName: 'Hina.pdf', imageAssetIds: ['a', 'b'], imageNames: ['Frente', 'Lado'],
    };
    const current: GenericPriceInfo = { priceUSD: 88.5, observedAt: '2026-11-01T12:00:00.000Z', observationId: 'po-00000000-0000-4000-8000-000000000001' };
    const html = render({ isNewItem: false, editingItem: item, genericPrice: current, canPriceGeneric: true });
    assert.match(html, /<h2[^>]*>Editar equipo<\/h2>/);
    assert.match(html, /Guardar cambios/);
    assert.match(html, /Capacidad \(kWh\) \*/);
    assert.match(html, /Usar nombre sugerido/, 'nombre propio: se puede volver al sugerido');
    assert.match(html, /2 ofertas · desde US\$ 95\.00/);
    assert.match(html, /RD\$ 5,800\.00 ≈ US\$ 96\.67/, 'la oferta en pesos se muestra en RD$');
    assert.match(html, /Bajo pedido/);
    assert.match(html, /aria-label="Eliminar oferta de Pesos SRL"/);
    assert.match(html, /US\$ 88\.50/, 'genérico vigente');
    assert.match(html, /value="88.5"/, 'editable ahí mismo');
    assert.match(html, /Ficha técnica · 2 imágenes/);
    assert.equal(assetsSummary({}), 'Sin archivos');
    assert.equal(assetsSummary({ imageAssetIds: ['x'] }), '1 imagen');
    // Sin permiso para el genérico: se ve el vigente, sin campo.
    const reader = render({ isNewItem: false, editingItem: item, genericPrice: current, canPriceGeneric: false });
    assert.match(reader, /US\$ 88\.50/);
    assert.doesNotMatch(reader, /Precio genérico \(US\$\)/);
    // Sin sesión: la sección no existe.
    assert.doesNotMatch(render({ isNewItem: false, editingItem: item, genericPrice: undefined }), /Precio genérico/);
    // Solo lectura: el motivo en un ⓘ junto al título y «Cerrar».
    const locked = render({ isNewItem: false, editingItem: item, canEdit: false, readOnlyReason: 'Tu rol es Lector: puedes consultar precios, no cambiarlos.' });
    assert.match(locked, /<h2[^>]*>Consultar equipo<\/h2>/);
    assert.match(locked, /aria-label="Solo lectura"/);
    assert.match(locked, /Tu rol es Lector/);
    assert.match(locked, />Cerrar</);
    assert.doesNotMatch(locked, /Guardar cambios|Agregar oferta/);
    // Equipo de referencia compartido: el catálogo es de solo lectura, pero el genérico se puede fijar aquí mismo.
    const reference = render({
      isNewItem: false, editingItem: item, genericPrice: current, canPriceGeneric: true,
      readOnlyReason: 'Equipo de referencia compartido: puedes fijar su precio genérico, no sus ofertas.',
    });
    assert.match(reference, /<h2[^>]*>Consultar equipo<\/h2>/);
    assert.match(reference, /Precio genérico \(US\$\)/, 'the generic field stays editable');
    assert.doesNotMatch(reference, /<input[^>]*disabled=""[^>]*aria-label="Precio genérico/);
    assert.match(reference, />Guardar precio genérico</);
    assert.doesNotMatch(reference, />Guardar cambios</);
  }
  // --- Permiso del genérico: canPriceEquipment (sesión de escritura). -----------------------------------------------
  {
    const draft = { id: 'eq-panel-9', type: 'panel', displayName: 'X', brand: 'X', createdAt: '', updatedAt: '' } as SolarEquipmentItem;
    assert.equal(canPriceEquipment(useSimulationStore.getState(), draft), true, 'EDITOR: un equipo nuevo propio');
    assert.equal(canPriceEquipment({ syncSettings: { ...useSimulationStore.getState().syncSettings, currentUser: { ...editor, role: 'LECTOR' } } }, draft), false);
    assert.equal(canPriceEquipment({ syncSettings: { ...useSimulationStore.getState().syncSettings, authToken: null, currentUser: null } }, draft), false, 'sin sesión');
  }
});

await section('EquipmentMatch', async () => {
  const row = (id: string, type: SolarEquipmentItem['type'], brand: string, displayName: string, modelSeries: string, extra: Partial<SolarEquipmentItem>): SolarEquipmentItem =>
    ({ id, type, brand, displayName, modelSeries, supplierPrices: [], createdAt: '', updatedAt: '', ...extra }) as SolarEquipmentItem;
  const weco = row('bat-weco', 'battery', 'WeCo', 'Batería WeCo 16K0-LV (16.06kWh)', '16K0-LV', { capacityKWh: 16.06, capacityAh: 314, voltageV: 51.2 });
  const wecoSmall = row('bat-weco-5', 'battery', 'WeCo', 'Batería WeCo 5K3-LV (5.12kWh)', '5K3-LV', { capacityKWh: 5.12 });
  const hina = row('bat-hina', 'battery', 'HinaESS', 'Batería HinaESS PowerGem Max (16.08kWh)', 'PowerGem Max', { capacityKWh: 16.08 });
  const inv5 = row('inv-5k', 'inverter', 'WeCo', 'Inversor Híbrido WeCo 5K', '5K', { powerKW: 5 });
  const inv5Pro = row('inv-5k-pro', 'inverter', 'WeCo', 'Inversor Híbrido WeCo 5K Pro', '5K Pro', { powerKW: 5 });
  const inv15 = row('inv-15k', 'inverter', 'WeCo', 'Inversor Híbrido WeCo 15K', '15K', { powerKW: 15 });
  const lux10 = row('inv-lux-10', 'inverter', 'LuxpowerTek', 'Inversor Híbrido LuxpowerTek SNA 10K', 'SNA 10K', { powerKW: 10 });
  const panel630 = row('p-ja-630', 'panel', 'JA Solar', 'JA Solar JAM66D45-630/LB', 'JAM66D45-630/LB', { powerW: 630 });
  const panel630b = row('p-ja-630-mb', 'panel', 'JA Solar', 'JA Solar JAM72D40-630/MB', 'JAM72D40-630/MB', { powerW: 630 });
  const catalog = [weco, wecoSmall, hina, inv5, inv5Pro, inv15, lux10, panel630, panel630b];
  // --- Caso WeCo: «Batería WeCo 16 kWh» es la WeCo 16K0-LV de 16.06 kWh (antes: falso «no coincide»). ---
  for (const text of ['Batería WeCo 16 kWh', 'Bateria Weco 16.0 kwh', 'batería weco 16kWh']) {
    const fit = fitEquipment({ type: 'battery', text }, weco);
    assert.equal(fit.fits, true, `${text}: ${fit.reason}`);
    assert.equal(fit.kind, 'spec', 'marca y capacidad coinciden; el código del modelo no se pidió');
    const result = matchEquipment({ type: 'battery', text }, catalog);
    assert.equal(result.kind, 'spec', `${text}: ${result.reason}`);
    assert.equal(result.item?.id, 'bat-weco');
    assert.match(result.reason, /16\.06 kWh/);
  }
  assert(requestedModelMatches('Bateria Weco 16.0 kwh', weco), 'el envoltorio heredado usa el mismo emparejador');
  assert.equal(matchEquipment({ type: 'battery', text: 'WeCo 16K0-LV' }, catalog).kind, 'exact');
  // Capacidad numérica del esquema (requestedCapacityKWh) con la misma tolerancia que el texto.
  assert(magnitudesMatch('battery', 16, 16.06));
  assert(!magnitudesMatch('battery', 15, 16.06));
  assert(!magnitudesMatch('panel', 620, 630), '620 W no es 630 W');
  assert(magnitudesMatch('panel', 630, 630.5));
  // Explicable: marca distinta, unidad equivocada o capacidad distinta dicen por qué.
  const otherBrand = fitEquipment({ type: 'battery', text: 'Batería HinaESS 16 kWh' }, weco);
  assert.equal(otherBrand.fits, false);
  assert.match(otherBrand.reason, /hinaess/i);
  const wrongUnit = fitEquipment({ type: 'battery', text: 'Batería WeCo 16 kW' }, weco);
  assert.equal(wrongUnit.fits, false);
  assert.match(wrongUnit.reason, /kW/);
  const wrongCapacity = fitEquipment({ type: 'battery', text: 'Batería WeCo 10 kWh' }, weco);
  assert.equal(wrongCapacity.fits, false);
  assert.match(wrongCapacity.reason, /10 kWh.*16\.06 kWh/);
  assert.equal(matchEquipment({ type: 'battery', text: 'Batería WeCo 10 kWh' }, catalog).kind, 'none');
  assert.equal(fitEquipment({ type: 'inverter', text: 'Batería WeCo 16 kWh' }, weco).fits, false, 'tipo distinto');
  // --- Ambigüedades reales. ---
  // «5K» frente a «5K Pro»: el nombre corto es exacto; el Pro tiene una palabra que no se pidió.
  const fiveK = matchEquipment({ type: 'inverter', text: 'Inversor WeCo 5K' }, catalog);
  assert.equal(fiveK.kind, 'exact', fiveK.reason);
  assert.equal(fiveK.item?.id, 'inv-5k');
  assert.equal(fitEquipment({ type: 'inverter', text: 'Inversor WeCo 5K' }, inv15).fits, false, '5K no está dentro de 15K');
  const fivePro = matchEquipment({ type: 'inverter', text: 'WeCo 5K Pro' }, catalog);
  assert.equal(fivePro.kind, 'exact');
  assert.equal(fivePro.item?.id, 'inv-5k-pro');
  assert.equal(fitEquipment({ type: 'inverter', text: 'WeCo 5K Pro' }, inv5).fits, false, 'Pro pedido explícitamente');
  // Dos modelos de la misma potencia y marca: ambiguo, con ambos candidatos.
  const fiveKW = matchEquipment({ type: 'inverter', text: 'inversor híbrido WeCo 5 kW' }, catalog);
  assert.equal(fiveKW.kind, 'ambiguous', fiveKW.reason);
  assert.deepEqual(fiveKW.candidates.map(c => c.item.id).sort(), ['inv-5k', 'inv-5k-pro']);
  assert.match(fiveKW.reason, /5K Pro/);
  const panels = matchEquipment({ type: 'panel', text: 'Panel JA Solar 630 W' }, catalog);
  assert.equal(panels.kind, 'ambiguous');
  assert.equal(matchEquipment({ type: 'panel', text: 'JA Solar JAM66D45-630/LB' }, catalog).item?.id, 'p-ja-630');
  // «inversor híbrido 10 kW» sin marca: un único 10 kW en el catálogo.
  const hybrid10 = matchEquipment({ type: 'inverter', text: 'inversor híbrido 10 kW' }, catalog);
  assert.equal(hybrid10.kind, 'spec');
  assert.equal(hybrid10.item?.id, 'inv-lux-10');
  assert.equal(matchEquipment({ type: 'inverter', text: 'Luxpower 10kW' }, catalog).item?.id, 'inv-lux-10', 'alias Luxpower → LuxpowerTek');
  assert.equal(matchEquipment({ type: 'inverter', text: 'Deye 5K' }, catalog).kind, 'none');
  assert.equal(matchEquipment({ type: 'battery', text: 'Batería 16 kWh' }, catalog).kind, 'ambiguous', 'WeCo y HinaESS de ~16 kWh');
  // --- Consumidor: el borrador de propuesta ya no marca la WeCo 16 kWh como desajuste. ---
  const draft = normalizeProposalDraft({
    clientName: 'Cliente', distributor: 'EDESUR', tariffCode: 'BTS1', monthlyConsumptionKWh: Array(12).fill(500), consumptionSource: 'observed',
    panels: [{ equipmentId: 'p-ja-630', quantity: 10 }], inverters: [{ equipmentId: 'inv-5k', quantity: 1, requestedModel: 'Inversor WeCo 5K' }],
    batteries: [{ equipmentId: 'bat-weco', quantity: 2, requestedModel: 'Bateria Weco 16.0 kwh', requestedCapacityKWh: 16 }], hasBattery: true,
  }, catalog, {});
  const codes = (draft.validationIssues || []).map(i => i.code);
  assert(!codes.includes('requested_battery_model_mismatch'), JSON.stringify(draft.validationIssues));
  assert(!codes.includes('requested_battery_mismatch'));
  assert(!codes.includes('requested_inverter_model_mismatch'));
  // Un pedido que casa con dos modelos queda «por confirmar», no bloquea.
  const ambiguous = normalizeProposalDraft({
    clientName: 'Cliente', distributor: 'EDESUR', tariffCode: 'BTS1', monthlyConsumptionKWh: Array(12).fill(500), consumptionSource: 'observed',
    panels: [{ equipmentId: 'p-ja-630', quantity: 10 }], inverters: [{ equipmentId: 'inv-5k-pro', quantity: 1, requestedModel: 'Inversor WeCo 5 kW' }], batteries: [],
  }, catalog, {});
  const ambiguity = ambiguous.validationIssues?.find(i => i.code === 'requested_inverter_model_ambiguous');
  assert.equal(ambiguity?.severity, 'warning');
  assert.match(ambiguity!.message, /WeCo 5K/);
  // Un modelo distinto sigue bloqueando.
  const wrong = normalizeProposalDraft({
    clientName: 'Cliente', distributor: 'EDESUR', tariffCode: 'BTS1', monthlyConsumptionKWh: Array(12).fill(500), consumptionSource: 'observed',
    panels: [{ equipmentId: 'p-ja-630', quantity: 10 }], inverters: [{ equipmentId: 'inv-5k', quantity: 1 }],
    batteries: [{ equipmentId: 'bat-hina', quantity: 1, requestedModel: 'Batería WeCo 16 kWh' }], hasBattery: true,
  }, catalog, {});
  const mismatch = wrong.validationIssues?.find(i => i.code === 'requested_battery_model_mismatch');
  assert.equal(mismatch?.severity, 'error');
  assert.match(mismatch!.message, /weco/i);
  // --- Consumidor: la ficha técnica usa el mismo emparejador (16.0 kWh escaneado frente a 16.06 del inventario). ---
  const scanned = findCatalogMatchForVariant({ id: 'v', modelCode: '16K0-LV', displayName: 'WeCo 16K0-LV', capacityKWh: 16.06 }, 'battery', 'WeCo', catalog);
  assert.equal(scanned?.matchedItem.id, 'bat-weco');
  assert(scanned!.score >= 0.95);
  const byCapacity = findCatalogMatchForVariant({ id: 'v', modelCode: '', displayName: 'WeCo 16 kWh', capacityKWh: 16 }, 'battery', 'WeCo', catalog);
  assert.equal(byCapacity?.matchedItem.id, 'bat-weco');
  assert(byCapacity!.score < 0.95, 'por especificación no se actualiza sin revisar');
  // --- Revisión: fronteras de código, unidades pegadas a códigos, coincidencias parciales, marcas y desempates. ---
  {
    // 1. Un código de modelo solo es exacto con fronteras alfanuméricas: «5K» no está en «15K» ni es «5K Pro».
    const scannedFive = { id: 'v', modelCode: '5K', displayName: 'Inversor WeCo 5K', powerKW: 5 };
    const onlyPro = findCatalogMatchForVariant(scannedFive, 'inverter', 'WeCo', [inv5Pro]);
    assert(!onlyPro || onlyPro.score < 0.95, `5K frente a 5K Pro no actualiza sin revisión (${onlyPro?.score})`);
    assert.equal(findCatalogMatchForVariant({ ...scannedFive, displayName: 'x' }, 'inverter', 'WeCo', [inv5Pro, inv5])?.matchedItem.id, 'inv-5k');
    assert.equal(findCatalogMatchForVariant({ id: 'v', modelCode: '5K Pro', displayName: 'x', powerKW: 5 }, 'inverter', 'WeCo', [inv5, inv5Pro])?.matchedItem.id, 'inv-5k-pro');
    assert.equal(fitEquipment({ type: 'inverter', brand: 'WeCo', model: '5K' }, inv15).modelMatch, undefined, '5K no está dentro de 15K');
    assert.equal(fitEquipment({ type: 'inverter', brand: 'WeCo', model: '15K' }, inv5).modelMatch, undefined, '15K no contiene 5K como modelo');
    assert.equal(fitEquipment({ type: 'inverter', brand: 'WeCo', model: '5K' }, inv5Pro).modelMatch, 'compatible');
    assert.equal(fitEquipment({ type: 'inverter', brand: 'WeCo', model: '5K' }, inv5).modelMatch, 'exact');
    assert.equal(fitEquipment({ type: 'inverter', text: 'WeCo SUN-15K' }, inv5).fits, false);
    // Un código del texto cuyo token está pegado a otro dígito no cubre el nombre del equipo.
    assert.notEqual(fitEquipment({ type: 'inverter', text: 'WeCo X15K-A' }, inv5).kind, 'exact');
    // 2. Unidades solo con frontera: «CS6W-550MB» es un código, no 6 W.
    const real = [
      row('cs6w', 'panel', 'Canadian Solar', 'Canadian Solar CS6W-550MB (550W)', 'CS6W-550MB', { powerW: 550 }),
      row('jam72', 'panel', 'JA Solar', 'Módulos JA Solar JAM72S30-550/MR (550W)', 'JAM72S30-550/MR', { powerW: 550 }),
      row('lr5', 'panel', 'LONGi', 'LONGi LR5-72HPH-550M', 'LR5-72HPH-550M', { powerW: 550 }),
      row('deye', 'inverter', 'Deye', 'Inversor Deye SUN-10K-SG04LP3', 'SUN-10K-SG04LP3', { powerKW: 10 }),
      row('pylon', 'battery', 'Pylontech', 'Batería Pylontech US5000 100AH', 'US5000-100AH', { capacityKWh: 4.8, capacityAh: 100 }),
    ];
    for (const [text, id] of [['Canadian Solar CS6W-550MB', 'cs6w'], ['JA Solar JAM72S30-550/MR', 'jam72'], ['LONGi LR5-72HPH-550M 550W', 'lr5'],
      ['Deye SUN-10K-SG04LP3', 'deye'], ['Pylontech US5000-100AH', 'pylon'], ['CS6W-550MB', 'cs6w']] as const) {
      const type = real.find(r => r.id === id)!.type;
      const result = matchEquipment({ type, text }, real);
      assert.equal(result.item?.id, id, `${text}: ${result.reason}`);
      assert.equal(result.kind, 'exact', `${text} es el modelo exacto: ${result.reason}`);
    }
    // Una unidad pegada a una palabra sí se lee («Solar630W», «HinaESS15kW»), pero no a un código.
    assert(fitEquipment({ type: 'panel', text: 'JA Solar630W' }, panel630).fits);
    assert(!fitEquipment({ type: 'battery', text: 'HinaESS15kW' }, hina).fits);
    // 3. Coincidencia parcial (sin especificación ni nombre completo) es un resultado propio, no «por especificación».
    const onlyProCatalog = [inv5Pro];
    const partial = matchEquipment({ type: 'inverter', text: 'WeCo 5K' }, onlyProCatalog);
    assert.equal(partial.kind, 'partial', partial.reason);
    const huawei = row('hw', 'inverter', 'Huawei', 'Huawei SUN2000-10KTL', 'SUN2000-10KTL', { powerKW: 10 });
    assert.equal(matchEquipment({ type: 'inverter', text: 'Huawei' }, [huawei]).kind, 'partial');
    const partialDraft = normalizeProposalDraft({
      clientName: 'Cliente', distributor: 'EDESUR', tariffCode: 'BTS1', monthlyConsumptionKWh: Array(12).fill(500), consumptionSource: 'observed',
      panels: [{ equipmentId: 'p-ja-630', quantity: 10 }], inverters: [{ equipmentId: 'inv-5k-pro', quantity: 1, requestedModel: 'WeCo 5K' }], batteries: [],
    }, [panel630, inv5Pro], {});
    const partialIssue = partialDraft.validationIssues?.find(i => i.code === 'requested_inverter_model_partial');
    assert.equal(partialIssue?.severity, 'warning', JSON.stringify(partialDraft.validationIssues));
    // 5. Marcas: genéricas no descartan, alias en ambos lados, inferencia sin adjetivos ni «China».
    const cs = real[0];
    assert(fitEquipment({ type: 'panel', brand: 'Fabricante', magnitude: 550 }, cs).fits, '«Fabricante» es marca desconocida');
    assert(fitEquipment({ type: 'panel', brand: 'Desconocido', magnitude: 550 }, cs).fits);
    assert(fitEquipment({ type: 'panel', text: 'CanadianSolar 550W' }, cs).fits);
    assert(fitEquipment({ type: 'panel', text: 'Canadian-Solar 550W' }, cs).fits);
    const victron = row('vic', 'inverter', 'Victron', 'Victron MultiPlus-II 5000', 'MultiPlus-II', { powerKW: 5 });
    assert(fitEquipment({ type: 'inverter', text: 'Victron Energy 5 kW' }, victron).fits, 'Victron ↔ Victron Energy');
    assert(fitEquipment({ type: 'inverter', brand: 'Victron Energy', magnitude: 5 }, victron).fits);
    assert(fitEquipment({ type: 'battery', text: 'Hina 16 kWh' }, hina).fits, 'Hina ↔ HinaESS');
    assert(fitEquipment({ type: 'inverter', text: 'Lux 10 kW' }, lux10).fits, 'Lux ↔ LuxpowerTek');
    assert(fitEquipment({ type: 'inverter', brand: 'Lux', magnitude: 10 }, lux10).fits);
    const inferred = (displayName: string) => inferBrandFromText(displayName, '');
    assert.equal(inferred('Inversor Fronius Primo 5.0'), 'Fronius');
    assert.equal(inferred('Inversor Híbrido Fronius Symo'), 'Fronius');
    assert.equal(inferred('Inversor SMA Sunny Boy 5.0'), 'SMA');
    assert.equal(inferred('Microinversor Hoymiles HM-800'), 'Hoymiles');
    assert.equal(inferred('Inversor GoodWe GW5K-DT'), 'GoodWe');
    assert.equal(inferred('Inversor SolarEdge SE5000H'), 'SolarEdge');
    assert.equal(inferred('Inversor Híbrido 10K'), 'General', 'un adjetivo no es una marca');
    assert.equal(inferred('Inversor Trifásico 20K'), 'General');
    assert.equal(inferred('Batería China 5kWh'), 'General', '«China» no es HinaESS');
    assert.equal(inferred('Batería Hina 5kWh'), 'HinaESS');
    // Un equipo con marca genérica y nombre sin marca no se empareja por una marca inventada.
    const generic = row('gen', 'inverter', 'Fabricante', 'Inversor Híbrido 10K', '10K', { powerKW: 10 });
    assert.equal(fitEquipment({ type: 'inverter', text: 'Híbrido 10 kW' }, generic).brandMatch, undefined);
    // 6. Mismo nivel de coincidencia: gana la potencia más cercana.
    const t622 = row('t622', 'panel', 'Trina Solar', 'Trina Vertex 622W', 'Vertex 622', { powerW: 622 });
    const t620 = row('t620', 'panel', 'Trina Solar', 'Trina Vertex 620W', 'Vertex 620', { powerW: 620 });
    assert.equal(findCatalogMatchForVariant({ id: 'v', modelCode: '', displayName: 'x', powerW: 620 }, 'panel', 'Trina', [t622, t620])?.matchedItem.id, 't620');
    assert.equal(findCatalogMatchForVariant({ id: 'v', modelCode: '', displayName: 'x', powerW: 621.5 }, 'panel', 'Trina', [t620, t622])?.matchedItem.id, 't622');
  }
});

await section('EquipmentMatchCases', async () => {
  /**
   * Tabla de casos reales del emparejador: catálogo sintético con nombres de equipos del mercado dominicano, con y
   * sin `modelSeries`. Fija a la vez aciertos y rechazos para no arreglar un lado rompiendo el otro.
   */
  let n = 0;
  const eq = (type: SolarEquipmentItem['type'], brand: string, displayName: string, modelSeries: string, spec: number, extra: Partial<SolarEquipmentItem> = {}): SolarEquipmentItem =>
    ({ id: `${type}-${++n}`, type, brand, displayName, modelSeries, supplierPrices: [], createdAt: '', updatedAt: '',
      ...(type === 'panel' ? { powerW: spec } : type === 'inverter' ? { powerKW: spec } : { capacityKWh: spec }), ...extra }) as SolarEquipmentItem;
  const C = {
    powerwall2: eq('battery', 'Tesla', 'Batería Tesla Powerwall 2', '', 13.5),
    powerwall3: eq('battery', 'Tesla', 'Batería Tesla Powerwall 3', '', 13.5),
    luna10: eq('battery', 'Huawei', 'Batería Huawei LUNA2000-10-S0', '', 10),
    luna15: eq('battery', 'Huawei', 'Batería Huawei LUNA2000-15-S0', '', 15),
    primo50: eq('inverter', 'Fronius', 'Inversor Fronius Primo 5.0-1', '', 5),
    primo82: eq('inverter', 'Fronius', 'Inversor Fronius Primo 8.2-1', '', 8.2),
    gw30: eq('inverter', 'GoodWe', 'Inversor GoodWe GW5000-MS-30', 'GW5000-MS-30', 5),
    gw20: eq('inverter', 'GoodWe', 'Inversor GoodWe GW5000-MS-20', 'GW5000-MS-20', 5),
    mp48: eq('inverter', 'Victron Energy', 'Inversor Victron MultiPlus 48/5000/70-50', 'MultiPlus 48/5000/70-50', 4),
    mp24: eq('inverter', 'Victron Energy', 'Inversor Victron MultiPlus 24/5000/120-50', 'MultiPlus 24/5000/120-50', 4),
    weco5: eq('inverter', 'WeCo', 'Inversor WeCo 5K', '5K', 5),
    weco5pro: eq('inverter', 'WeCo', 'Inversor WeCo 5K Pro', '5K', 5), // serie mal cargada: no contradice el «Pro» del nombre
    weco15: eq('inverter', 'WeCo', 'Inversor WeCo 15K', '', 15),
    deye8: eq('inverter', 'Deye', 'Inversor Híbrido Deye SUN-8K-SG04LP1', '', 8),
    lxp12: eq('inverter', 'LuxpowerTek', 'Inversor Luxpower LXP-12KW', '', 12),
    lux8: eq('inverter', 'LuxpowerTek', 'Inversor Lux Power LXP-LB-US 8K (8.0Kw)', 'LXP-LB-US 8k', 8),
    solark: eq('inverter', 'Sol-Ark', 'Inversor Sol-Ark 15K-2P', '', 15),
    jinko550: eq('panel', 'Jinko Solar', 'Panel Jinko 550W', '', 550),
    jinko580: eq('panel', 'JinkoSolar', 'Panel Jinko Solar JKM580N-72HL4-BDV 580W', '', 580),
    cs550: eq('panel', 'Canadian Solar', 'Canadian Solar CS6W-550MB (550W)', 'CS6W-550MB', 550),
    ja550: eq('panel', 'JA Solar', 'Módulos JA Solar JAM72S30-550/MR (550W)', 'JAM72S30-550/MR', 550),
    longi: eq('panel', 'LONGi', 'LONGi LR5-72HPH-550M', 'LR5-72HPH-550M', 550),
    wecoBat: eq('battery', 'WeCo', 'Batería WeCo 16kWh', '', 16),
    weco1606: eq('battery', 'WeCo', 'Batería WeCo 16K0-LV (16.06kWh)', '16K0-LV', 16.06),
    hina: eq('battery', 'HinaESS', 'Batería Hinaess 16 KwH-48 vdc.', 'PowerGem Max', 16.08),
    pylon: eq('battery', 'Pylontech', 'Batería Pylontech US5000 100AH', 'US5000-100AH', 4.8, { capacityAh: 100 }),
  };
  const catalog = Object.values(C);
  const key = (item?: SolarEquipmentItem) => Object.entries(C).find(([, v]) => v === item)?.[0];
  type Row = [type: SolarEquipmentItem['type'], text: string, kind: EquipmentMatchKind, expected?: keyof typeof C | (keyof typeof C)[]];
  const table: Row[] = [
    // Números cortos que distinguen variantes.
    ['battery', 'Tesla Powerwall 2', 'exact', 'powerwall2'],
    ['battery', 'Powerwall 3', 'exact', 'powerwall3'],
    ['battery', 'Tesla Powerwall', 'ambiguous', ['powerwall2', 'powerwall3']],
    ['battery', 'Huawei LUNA2000-10-S0', 'exact', 'luna10'],
    ['battery', 'LUNA2000-15-S0', 'exact', 'luna15'],
    ['battery', 'LUNA2000 S0', 'ambiguous', ['luna10', 'luna15']],
    ['inverter', 'Fronius Primo 5.0-1', 'exact', 'primo50'],
    ['inverter', 'Primo 8.2-1', 'exact', 'primo82'],
    ['inverter', 'Fronius Primo', 'ambiguous', ['primo50', 'primo82']],
    ['inverter', 'GoodWe GW5000-MS-30', 'exact', 'gw30'],
    ['inverter', 'GW5000-MS-20', 'exact', 'gw20'],
    ['inverter', 'Victron MultiPlus 48/5000/70-50', 'exact', 'mp48'],
    ['inverter', 'MultiPlus 24/5000/120-50', 'exact', 'mp24'],
    // «5K» frente a «5K Pro» y «15K».
    ['inverter', 'WeCo 5K', 'exact', 'weco5'],
    ['inverter', 'WeCo 5K Pro', 'exact', 'weco5pro'],
    ['inverter', 'WeCo 15K', 'exact', 'weco15'],
    // Con unidad: especificación.
    ['inverter', 'Deye SUN-8K 8kW', 'spec', 'deye8'],
    ['inverter', 'Deye SUN-8K-SG04LP1', 'exact', 'deye8'],
    // Búsquedas sin unidad.
    ['panel', 'Jinko 550', 'partial', 'jinko550'],
    ['inverter', 'LXP 12K', 'exact', 'lxp12'],
    ['battery', 'WeCo 16', 'partial', 'wecoBat'],
    ['inverter', 'Luxpower LXP-LB-US 8K', 'exact', 'lux8'],
    // Marcas compuestas.
    ['panel', 'JinkoSolar JKM580N-72HL4-BDV 580W', 'exact', 'jinko580'],
    ['panel', 'Jinko Solar JKM580N-72HL4-BDV', 'exact', 'jinko580'],
    ['inverter', 'SolArk 15K-2P', 'exact', 'solark'],
    ['inverter', 'Sol-Ark 15K-2P', 'exact', 'solark'],
    ['inverter', 'Lux Power LXP-12KW', 'exact', 'lxp12'],
    // Códigos con letras y cifras pegadas a la unidad.
    ['panel', 'Canadian Solar CS6W-550MB', 'exact', 'cs550'],
    ['panel', 'JA Solar JAM72S30-550/MR', 'exact', 'ja550'],
    ['panel', 'LONGi LR5-72HPH-550M 550W', 'exact', 'longi'],
    ['battery', 'Pylontech US5000-100AH', 'exact', 'pylon'],
    // Dos WeCo de ~16 kWh (16 y 16.06): por especificación es ambiguo, no se elige uno en silencio.
    ['battery', 'Batería WeCo 16 kWh', 'ambiguous', ['weco1606', 'wecoBat']],
    ['battery', 'Batería WeCo 16kWh', 'ambiguous', ['weco1606', 'wecoBat']],
    ['battery', 'WeCo 16K0-LV', 'exact', 'weco1606'],
    ['battery', 'HinaESS PowerGem Max', 'exact', 'hina'],
    // Rechazos.
    ['battery', 'Tesla Powerwall 4', 'none'],
    ['battery', 'LUNA2000-5-S0', 'none'],
    ['inverter', 'Fronius Primo 3.0-1', 'none'],
    ['inverter', 'GoodWe GW5000-MS-10', 'none'],
    ['inverter', 'MultiPlus 12/5000/70-50', 'none'],
    ['inverter', 'WeCo 25K', 'none'],
    ['inverter', 'Deye SUN-5K', 'none'],
    ['panel', 'Jinko 55', 'none'],
    ['panel', 'Jinko 5', 'none'],
    ['inverter', 'LXP 2K', 'none'],
    ['battery', 'WeCo 6', 'none'],
    ['inverter', 'Huawei SUN2000', 'none'],
  ];
  const failures: string[] = [];
  for (const [type, text, kind, expected] of table) {
    const result = matchEquipment({ type, text }, catalog);
    const got = result.kind === 'ambiguous' ? result.candidates.map(c => key(c.item)).sort() : key(result.item);
    const want = Array.isArray(expected) ? [...expected].sort() : expected;
    if (result.kind !== kind || JSON.stringify(got ?? null) !== JSON.stringify(want ?? null))
      failures.push(`${type} «${text}»: esperado ${kind} ${JSON.stringify(want ?? null)}, obtenido ${result.kind} ${JSON.stringify(got ?? null)} — ${result.reason}`);
  }
  // Por equipo (lo que mira el borrador): pedir la variante 2 nunca es «exacto» para la 3, y viceversa.
  const pairs: [string, keyof typeof C, EquipmentFitKind][] = [
    ['Tesla Powerwall 2', 'powerwall3', 'none'], ['LUNA2000-10-S0', 'luna15', 'none'], ['Primo 5.0-1', 'primo82', 'none'], ['GW5000-MS-30', 'gw20', 'none'],
    ['MultiPlus 48/5000/70-50', 'mp24', 'none'], ['WeCo 5K', 'weco5pro', 'partial'], ['WeCo 5K', 'weco15', 'none'], ['Tesla Powerwall', 'powerwall2', 'partial'],
  ];
  for (const [text, id, kind] of pairs) {
    const fit = fitEquipment({ type: C[id].type, text }, C[id]);
    if (fit.kind !== kind) failures.push(`fit «${text}» frente a ${id}: esperado ${kind}, obtenido ${fit.kind} — ${fit.reason}`);
  }
  // Ficha técnica (código de modelo aparte): la serie no basta si el nombre tiene una palabra distintiva más.
  const sheet = (modelCode: string, brand: string, spec: Partial<SolarEquipmentItem>, items: SolarEquipmentItem[]) =>
    findCatalogMatchForVariant({ id: 'v', modelCode, displayName: 'x', ...spec } as never, items[0].type, brand, items);
  const checks: [string, ReturnType<typeof sheet>, keyof typeof C | null, 'update' | 'review' | null][] = [
    ['5K vs 5K Pro (serie 5K)', sheet('5K', 'WeCo', { powerKW: 5 }, [C.weco5pro]), 'weco5pro', 'review'],
    ['5K vs 5K', sheet('5K', 'WeCo', { powerKW: 5 }, [C.weco5pro, C.weco5]), 'weco5', 'update'],
    ['LUNA2000-10-S0', sheet('LUNA2000-10-S0', 'Huawei', { capacityKWh: 10 }, [C.luna15, C.luna10]), 'luna10', 'update'],
    ['Powerwall 2 vs 3', sheet('Powerwall 2', 'Tesla', { capacityKWh: 13.5 }, [C.powerwall3]), 'powerwall3', 'review'],
    ['LXP-LB-US 8k', sheet('LXP-LB-US 8k', 'Luxpower', { powerKW: 8 }, [C.lux8]), 'lux8', 'update'],
    ['PowerGem Max', sheet('PowerGem Max', 'HinaESS', { capacityKWh: 16.08 }, [C.hina]), 'hina', 'update'],
  ];
  for (const [label, result, id, action] of checks) {
    const got = result ? [key(result.matchedItem), result.score >= 0.95 ? 'update' : 'review'] : [null, null];
    if (JSON.stringify(got) !== JSON.stringify([id, action])) failures.push(`ficha ${label}: esperado ${id}/${action}, obtenido ${got.join('/')} (${result?.score})`);
  }
  // Marca inferida: la primera palabra válida, aunque haya cifras o adjetivos antes.
  for (const [name, brand] of [
    ['Panel Bifacial 550W Astronergy', 'Astronergy'], ['Inversor Híbrido 10kW Sunsynk', 'Sunsynk'], ['Batería de Litio 15kWh Dyness', 'Dyness'],
    ['Inversor Híbrido 10K', 'General'], ['Batería China 5kWh', 'General'], ['Microinversor Hoymiles HM-800', 'Hoymiles'],
  ] as const) {
    const got = inferBrandFromText(name, '');
    if (got !== brand) failures.push(`marca de «${name}»: esperado ${brand}, obtenido ${got}`);
  }
  // --- Revisión final: marcas por subcadena, Ah, tensión, «watts», alias con guion, series de marketing, modelo pegado y desempate. ---
  const R = {
    orion: eq('inverter', 'Orion', 'Inversor Orion 5kW', '', 5), solis: eq('inverter', 'Solis', 'Inversor Solis S6-GR1P5K 5kW', 'S6-GR1P5K', 5),
    canadian: eq('panel', 'Canadian Solar', 'Canadian Solar CS6W-550MB 550W', 'CS6W-550MB', 550),
    generic: eq('battery', 'Fabricante', 'Batería Lithium Iron Phosphate 5kWh', '', 5), dyness50: eq('battery', 'Dyness', 'Batería Dyness B4850 50Ah 2.4kWh', '', 2.4),
    ah100: eq('battery', 'Pylontech', 'Batería Pylontech US2000C', 'US2000C', 2.4, { capacityAh: 100 }),
    weco16: eq('battery', 'WeCo', 'Batería WeCo 16K0-LV 16 kWh', '16K0-LV', 16), growatt: eq('inverter', 'Growatt', 'Inversor Growatt MIN 6000TL-X 6 kilowatts', '', 6),
    lux10: eq('inverter', 'LuxpowerTek', 'Inversor LuxpowerTek LXP 10kW', '', 10), weco5k3: eq('battery', 'WeCo', 'Batería WeCo 5K3 Pro 5.3 kWh', '', 5.3),
    fusion: eq('inverter', 'Huawei', 'Huawei SUN2000-10KTL-M1 10kW', 'FusionSolar', 10), jam: eq('panel', 'JA Solar', 'JA Solar JAM72S30-550/MR 550W', 'JAM72S30', 550),
    deepblue: eq('panel', 'JA Solar', 'JA Solar DeepBlue 3.0 550W', '', 550),
  };
  const rkey = (item?: SolarEquipmentItem) => Object.entries(R).find(([, v]) => v === item)?.[0];
  const review: [label: string, got: string, want: string][] = [];
  const expectMatch = (label: string, request: Parameters<typeof matchEquipment>[0], items: SolarEquipmentItem[], kind: EquipmentMatchKind, id?: keyof typeof R) => {
    const result = matchEquipment(request, items);
    review.push([label, `${result.kind} ${rkey(result.item) ?? '-'}`, `${kind} ${id ?? '-'}`]);
  };
  // 1. Marcas: subcadenas de 3+ letras no son la misma marca.
  expectMatch('marca Ion vs Orion', { type: 'inverter', brand: 'Ion', magnitude: 5 }, [R.orion], 'none');
  expectMatch('marca Sol vs Solis', { type: 'inverter', brand: 'Sol', magnitude: 5 }, [R.solis], 'none');
  expectMatch('marca Solar vs Canadian Solar', { type: 'panel', brand: 'Solar', magnitude: 550 }, [R.canadian], 'none');
  expectMatch('marca Solis vs Solis', { type: 'inverter', brand: 'SOLIS', magnitude: 5 }, [R.solis], 'spec', 'solis');
  expectMatch('marca Canadian vs Canadian Solar', { type: 'panel', brand: 'Canadian', magnitude: 550 }, [R.canadian], 'spec', 'canadian');
  // 2. Inferencia con palabra completa: «phosphate» no es Growatt (sph) ni «Lithium Iron» Ion Energy.
  review.push(['marca de «Lithium Iron Phosphate»', inferBrandFromText(R.generic.displayName, ''), 'General']);
  review.push(['marca de «Pylontech Force H2»', inferBrandFromText('Batería Force H2 7.1kWh', ''), 'Pylontech']);
  // 3. Amperios-hora: leídos del nombre si falta el campo; «100Ah» solo es especificación válida.
  expectMatch('Dyness 100Ah vs 50Ah', { type: 'battery', text: 'Dyness B4850 100Ah 2.4kWh' }, [R.dyness50], 'none');
  expectMatch('Dyness 50Ah', { type: 'battery', text: 'Dyness B4850 50Ah 2.4kWh' }, [R.dyness50], 'exact', 'dyness50');
  expectMatch('solo 100Ah', { type: 'battery', text: 'Batería 100Ah' }, [R.ah100], 'spec', 'ah100');
  expectMatch('solo 50Ah vs 100Ah', { type: 'battery', text: 'Batería 50Ah' }, [R.ah100], 'none');
  // 4. Tensión en el pedido (texto y modelo).
  expectMatch('WeCo 48V en el pedido', { type: 'battery', text: 'Batería WeCo 16K0-LV 48V 16 kWh' }, [R.weco16], 'exact', 'weco16');
  expectMatch('WeCo 48V en el modelo', { type: 'battery', brand: 'WeCo', model: '16K0-LV 48V', magnitude: 16 }, [R.weco16], 'exact', 'weco16');
  // 5. «kilowatts», «Growatt» y «Lux Power Tek».
  expectMatch('6 kilowatts', { type: 'inverter', text: 'Growatt MIN 6000TL-X 6 kilowatts' }, [R.growatt], 'exact', 'growatt');
  expectMatch('Growatt sin «grow»', { type: 'inverter', text: 'Growatt MIN 6000TL-X' }, [R.growatt], 'exact', 'growatt');
  expectMatch('Lux Power Tek', { type: 'inverter', text: 'Lux Power Tek LXP 10kW' }, [R.lux10], 'exact', 'lux10');
  // 6. Alias con guion.
  expectMatch('We-Co', { type: 'battery', text: 'We-Co 5K3 Pro 5.3 kWh' }, [R.weco5k3], 'exact', 'weco5k3');
  // 7. Serie de marketing que no está en el nombre.
  expectMatch('serie FusionSolar', { type: 'inverter', text: 'Huawei SUN2000-10KTL-M1 10kW' }, [R.fusion], 'exact', 'fusion');
  // 8. Modelo pegado en `model` igual que en `text`.
  expectMatch('model 5K3Pro', { type: 'battery', brand: 'WeCo', model: '5K3Pro', magnitude: 5.3 }, [R.weco5k3], 'exact', 'weco5k3');
  expectMatch('text 5K3Pro', { type: 'battery', text: 'WeCo 5K3Pro 5.3 kWh' }, [R.weco5k3], 'exact', 'weco5k3');
  // 9. Desempate por modelo compatible.
  // El código es la serie de JAM72S30-550/MR, no su nombre completo: gana como compatible (por especificación), no exacto.
  expectMatch('JAM72S30 550', { type: 'panel', brand: 'JA Solar', model: 'JAM72S30', magnitude: 550 }, [R.jam, R.deepblue], 'spec', 'jam');
  expectMatch('JAM72S30 sin magnitud', { type: 'panel', model: 'JAM72S30' }, [R.deepblue, R.jam], 'partial', 'jam');
  expectMatch('JAM72S30-550/MR', { type: 'panel', brand: 'JA Solar', model: 'JAM72S30-550/MR', magnitude: 550 }, [R.deepblue, R.jam], 'exact', 'jam');
  for (const [label, got, want] of review) if (got !== want) failures.push(`${label}: esperado ${want}, obtenido ${got}`);
  assert.equal(failures.length, 0, `\n${failures.join('\n')}`);
});

await section('EquipmentPreviewCache', async () => {
  const blob = (text: string, type = 'image/jpeg') => new Blob([text], { type });
  const scope = 'https://qa.example.invalid|qa-org';
  // Keys: scope|assetId|variant, every part encoded so a scope with "|" stays parseable.
  const key = previewCacheKey(scope, 'asset/1', 'thumb');
  assert.equal(key.split('|').length, 3);
  assert.deepEqual(parsePreviewCacheKey(key), { scope, assetId: 'asset/1', variant: 'thumb' });
  assert.throws(() => previewCacheKey(scope, '', 'thumb'), /assetId/);
  assert.throws(() => previewCacheKey('', 'a', 'thumb'), /scope/);
  assert.notEqual(previewCacheKey('local', 'a', 'thumb'), previewCacheKey(scope, 'a', 'thumb'), 'Workspaces never share previews');
  // In-flight dedup: concurrent loads of one key run the loader once.
  {
    let calls = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const cache = createEquipmentPreviewCache({ storage: createMemoryPreviewStorage() });
    const loader = async () => { calls++; await gate; return blob('thumb-a'); };
    const pending = [cache.load(key, loader), cache.load(key, loader), cache.load(key, loader)];
    release();
    const results = await Promise.all(pending);
    assert.equal(calls, 1, 'One request in flight per key');
    assert.ok(results.every((result) => result === results[0]));
    assert.equal(await cache.load(key, async () => { calls++; return blob('other'); }), results[0], 'Memory hit skips the loader');
    assert.equal(calls, 1);
    assert.equal(cache.peek(key), results[0], 'peek reads memory synchronously');
  }
  // clearScope bumps the scope generation: a load still in flight when the session ends is discarded (neither memoized nor
  // persisted), other scopes are untouched, and a new load after the purge starts fresh instead of joining the stale one.
  {
    const storage = createMemoryPreviewStorage();
    const cache = createEquipmentPreviewCache({ storage });
    const other = previewCacheKey('local', 'logo', 'thumb');
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let calls = 0;
    let started!: () => void;
    const loaderStarted = new Promise<void>((resolve) => { started = resolve; });
    const late = cache.load(key, async () => { calls++; started(); await gate; return blob('previous session'); });
    const untouched = cache.load(other, async () => { await gate; return blob('local logo'); });
    await loaderStarted; // the request is on the wire when the session ends
    await cache.clearScope(scope);
    const fresh = cache.load(key, async () => { calls++; return blob('new session'); });
    release();
    assert.equal(await late, null, 'the stale load resolves without a blob');
    assert.equal(await (await fresh)?.text(), 'new session', 'a load after clearScope runs its own loader');
    assert.equal(calls, 2);
    await cache.flush();
    assert.equal(await cache.peek(key)?.text(), 'new session', 'memory keeps only the new session blob');
    assert.equal(await (await storage.get(key))?.blob.text(), 'new session', 'storage keeps only the new session blob');
    assert.equal(await (await untouched)?.text(), 'local logo', 'other scopes are unaffected');
    // Stale with no newer load: nothing at all is left behind.
    let releaseOnly!: () => void;
    const gateOnly = new Promise<void>((resolve) => { releaseOnly = resolve; });
    const lone = previewCacheKey(scope, 'asset/lone', 'thumb');
    let loneStarted!: () => void;
    const loneOnWire = new Promise<void>((resolve) => { loneStarted = resolve; });
    const pendingLone = cache.load(lone, async () => { loneStarted(); await gateOnly; return blob('lone'); });
    await loneOnWire;
    await cache.clearScope(scope);
    releaseOnly();
    assert.equal(await pendingLone, null);
    await cache.flush();
    assert.equal(cache.peek(lone), null, 'not memoized');
    assert.equal(await storage.get(lone), null, 'not persisted');
  }
  // Persistence: a new cache over the same storage reads the stored blob without the network.
  {
    const storage = createMemoryPreviewStorage();
    await createEquipmentPreviewCache({ storage }).load(key, async () => blob('persisted'));
    const fresh = createEquipmentPreviewCache({ storage });
    assert.equal(fresh.peek(key), null);
    const restored = await fresh.load(key, async () => { throw new Error('network must not be used'); });
    assert.equal(await restored?.text(), 'persisted');
    assert.equal(await (await fresh.get(key))?.text(), 'persisted', 'get reads memory or storage, never the loader');
    assert.equal(await fresh.get(previewCacheKey(scope, 'unknown', 'thumb')), null);
  }
  // Short negative cache: failures are not retried until the TTL passes; aborts are never cached.
  {
    let now = 1_000;
    let calls = 0;
    const cache = createEquipmentPreviewCache({ storage: null, negativeTtlMs: 30_000, now: () => now });
    const failing = async () => { calls++; throw new Error('HTTP 500'); };
    assert.equal(await cache.load(key, failing), null);
    assert.equal(await cache.load(key, failing), null);
    assert.equal(calls, 1, 'Negative entry suppresses retries');
    now += 30_001;
    assert.equal(await cache.load(key, async () => { calls++; return null; }), null);
    assert.equal(calls, 2, 'Retry after the TTL; a null result is also negative');
    const abortKey = previewCacheKey(scope, 'aborted', 'thumb');
    await cache.load(abortKey, async () => { throw new DOMException('cancelado', 'AbortError'); });
    assert.equal(await (await cache.load(abortKey, async () => blob('ok')))?.text(), 'ok', 'An aborted load is retried at once');
    cache.put(previewCacheKey(scope, 'manual', 'source'), blob('%PDF', 'application/pdf'));
    assert.equal(await (await cache.get(previewCacheKey(scope, 'manual', 'source')))?.text(), '%PDF', 'put seeds the cache');
  }
  // Memory LRU by entries: the least recently used entry leaves memory but stays persisted.
  {
    const storage = createMemoryPreviewStorage();
    const cache = createEquipmentPreviewCache({ storage, memoryEntries: 2 });
    const k = (id: string) => previewCacheKey(scope, id, 'thumb');
    await cache.load(k('a'), async () => blob('a'));
    await cache.load(k('b'), async () => blob('b'));
    assert.ok(cache.peek(k('a')), 'Touch a so b becomes the oldest');
    await cache.load(k('c'), async () => blob('c'));
    assert.equal(cache.peek(k('b')), null, 'Oldest entry is evicted from memory');
    assert.ok(cache.peek(k('a')) && cache.peek(k('c')));
    assert.equal(await (await cache.get(k('b')))?.text(), 'b', 'Evicted entry is still in storage');
  }
  // Persistent pruning by bytes, least recently accessed first.
  {
    let now = 0;
    const storage = createMemoryPreviewStorage();
    const cache = createEquipmentPreviewCache({ storage, maxPersistentBytes: 10, now: () => ++now });
    const k = (id: string) => previewCacheKey(scope, id, 'source');
    await cache.load(k('old'), async () => blob('1234'));
    await cache.load(k('mid'), async () => blob('5678'));
    await cache.load(k('new'), async () => blob('9012'));
    await cache.flush();
    const keys = (await storage.list()).map((entry) => entry.key).sort();
    assert.deepEqual(keys, [k('mid'), k('new')].sort(), 'Oldest record is pruned once the budget is exceeded');
    assert.deepEqual(cache.stats(), { entries: 2, bytes: 8 }, 'Pruning a resident record also releases its memory bytes');
  }
  // Memory hits refresh the persistent access time (throttled), so hot previews outlive cold ones.
  {
    let now = 0;
    const storage = createMemoryPreviewStorage();
    const cache = createEquipmentPreviewCache({ storage, maxPersistentBytes: 8, touchIntervalMs: 0, now: () => ++now });
    const k = (id: string) => previewCacheKey(scope, id, 'source');
    await cache.load(k('hot'), async () => blob('1234'));
    await cache.load(k('cold'), async () => blob('5678'));
    assert.ok(cache.peek(k('hot')), 'Resident hit');
    await cache.flush();
    await cache.load(k('new'), async () => blob('9012'));
    await cache.flush();
    assert.deepEqual((await storage.list()).map((entry) => entry.key).sort(), [k('hot'), k('new')].sort(), 'The cold record is pruned, not the hot resident one');
    assert.ok(cache.peek(k('hot')), 'and the hot entry stays in memory');
    const writes: string[] = [];
    const counting = { ...createMemoryPreviewStorage(), touch: async (key: string) => { writes.push(key); } };
    const throttled = createEquipmentPreviewCache({ storage: counting, touchIntervalMs: 60_000, now: () => 1_000 });
    await throttled.load(k('x'), async () => blob('x'));
    throttled.peek(k('x')); throttled.peek(k('x'));
    await throttled.flush();
    assert.deepEqual(writes, [], 'Within the interval a hit writes nothing');
  }
  // A preview that cannot be fetched without credentials is not a failure: it loads as soon as a session exists.
  {
    const cache = createEquipmentPreviewCache({ storage: null });
    const k = previewCacheKey(scope, 'needs-session', 'thumb');
    assert.equal(await cache.load(k, async () => { throw new PreviewUnavailableError(); }), null);
    assert.equal(await (await cache.load(k, async () => blob('after login')))?.text(), 'after login', 'Not negatively cached');
    const session = { scope, serverUrl: 'https://qa.example.invalid', authToken: null };
    const thumbs = createEquipmentPreviewCache({ storage: null });
    assert.equal(await loadEquipmentThumbnail(session, { assetId: 'img', kind: 'image' }, 96, thumbs), null);
    const originalFetch = globalThis.fetch;
    try {
      globalThis.fetch = async () => new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
      assert.ok(await loadEquipmentThumbnail({ ...session, authToken: 'synthetic' }, { assetId: 'img', kind: 'image' }, 96, thumbs), 'Signing back in loads at once');
    } finally { globalThis.fetch = originalFetch; }
  }
  // Storage failures never break previews: memory keeps working.
  {
    const broken: PreviewStorage = {
      get: async () => { throw new Error('IndexedDB bloqueado'); },
      put: async () => { throw new Error('IndexedDB lleno'); },
      delete: async () => undefined,
      touch: async () => { throw new Error('IndexedDB bloqueado'); },
      list: async () => { throw new Error('IndexedDB bloqueado'); },
    };
    const cache = createEquipmentPreviewCache({ storage: broken });
    assert.equal(await (await cache.load(key, async () => blob('memory only')))?.text(), 'memory only');
    assert.equal(await (await cache.get(key))?.text(), 'memory only');
    await cache.flush();
  }
  // Preview source: first image, otherwise the datasheet (asset ids only, never external URLs).
  const item = (patch: Partial<SolarEquipmentItem>): SolarEquipmentItem => ({
    id: 'qa', type: 'panel', brand: 'QA', modelSeries: 'QA', displayName: 'QA 600 W', createdAt: '2026-10-21', updatedAt: '2026-10-21', ...patch,
  });
  assert.deepEqual(selectEquipmentPreviewSource(item({ imageAssetIds: ['img-1', 'img-2'], datasheetAssetId: 'ds' })), { assetId: 'img-1', kind: 'image' });
  assert.deepEqual(selectEquipmentPreviewSource(item({ datasheetAssetId: 'ds', datasheetName: 'Ficha.pdf' })), { assetId: 'ds', kind: 'datasheet' });
  assert.equal(selectEquipmentPreviewSource(item({ datasheetUrl: 'https://qa.example.invalid/ficha.pdf' })), null);
  assert.equal(selectEquipmentPreviewSource(item({ imageAssetIds: [] })), null);
  assert.equal(selectEquipmentPreviewSource(undefined), null);
  // Content sniffing decides how to render; server Content-Type is not trusted.
  const bytes = (...values: number[]) => new Uint8Array(values);
  assert.equal(sniffAssetMimeType(new TextEncoder().encode('%PDF-1.7')), 'application/pdf');
  assert.equal(sniffAssetMimeType(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)), 'image/png');
  assert.equal(sniffAssetMimeType(bytes(0xff, 0xd8, 0xff, 0xe0)), 'image/jpeg');
  assert.equal(sniffAssetMimeType(new TextEncoder().encode('RIFF\0\0\0\0WEBPVP8 ')), 'image/webp');
  assert.equal(sniffAssetMimeType(new TextEncoder().encode('<svg onload=alert(1)>')), null, 'SVG and unknown content are rejected');
  // The same server written differently: entries move to the canonical scope (offline use, logout purge) and only those.
  {
    const storage = createMemoryPreviewStorage();
    const before = createEquipmentPreviewCache({ storage });
    const keys = { moved: previewCacheKey('https://Host|org', 'ficha', 'source'), other: previewCacheKey('https://Host|org-2', 'ficha', 'source'), local: previewCacheKey('local', 'logo', 'source') };
    for (const key of Object.values(keys)) await before.put(key, new Blob([key]));
    const cache = createEquipmentPreviewCache({ storage });
    const rename = (name: string) => (name === 'https://Host|org' ? 'https://host|org' : name);
    await cache.rekeyScopes(rename);
    await cache.rekeyScopes(rename);
    const canonicalKey = previewCacheKey('https://host|org', 'ficha', 'source');
    assert.equal(await (await cache.get(canonicalKey))?.text(), keys.moved, 'Still available without network');
    assert.deepEqual((await storage.list()).map((record) => record.key).sort(), [canonicalKey, keys.other, keys.local].sort());
    await before.put(keys.moved, new Blob(['late']));
    await Promise.all([cache.rekeyScopes(rename), cache.clearScope('https://host|org')]);
    assert.deepEqual((await storage.list()).map((record) => record.key).sort(), [keys.other, keys.local].sort(), 'A logout during the move purges both names');
  }
  // Loader: content typing, sessions, and cache layering over the synthetic transport.
  {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2]);
    const session = { scope, serverUrl: 'https://qa.example.invalid', authToken: 'synthetic' };
    const asset = async (body: BodyInit, type = 'application/octet-stream') => new Blob([await new Response(body).arrayBuffer()], { type });
    assert.equal((await fetchAssetBlob(session, 'img', async () => asset(png)))?.type, 'image/png', 'Type comes from the bytes');
    assert.equal(await fetchAssetBlob(session, 'svg', async () => asset('<svg/>', 'image/png')), null, 'Mislabelled content is rejected');
    assert.equal(await fetchAssetBlob({ ...session, authToken: null }, 'img', async () => { throw new Error('no request without session'); }), null);
    const originalFetch = globalThis.fetch;
    let requests = 0;
    try {
      globalThis.fetch = async (url) => {
        requests++;
        assert.ok(String(url).startsWith('https://qa.example.invalid/api/equipment-assets/'));
        return String(url).endsWith('/pdf-as-image') ? new Response('%PDF-1.7') : new Response(png);
      };
      const cache = createEquipmentPreviewCache({ storage: createMemoryPreviewStorage() });
      const thumb = await loadEquipmentThumbnail(session, { assetId: 'img', kind: 'image' }, 96, cache);
      assert.equal(thumb?.type, 'image/png', 'Without a canvas the original image is the thumbnail');
      assert.equal(requests, 1);
      assert.ok(await cache.get(sourceKey(session, 'img')), 'Source bytes are cached for previews and annexes');
      await loadEquipmentThumbnail(session, { assetId: 'img', kind: 'image' }, 96, cache);
      assert.equal(requests, 1, 'Second thumbnail is served from cache');
      assert.equal(await loadEquipmentThumbnail(session, { assetId: 'pdf-as-image', kind: 'image' }, 96, cache), null, 'An image slot never renders a PDF');
      const offline = { ...session, authToken: null };
      assert.equal((await loadEquipmentAssetBlob(offline, 'img', cache))?.type, 'image/png', 'Cached bytes stay available offline');
      assert.equal(await loadEquipmentAssetBlob(offline, 'never-seen', cache), null);
      await seedEquipmentAssetBlob(session, 'uploaded', new Blob(['%PDF-1.7 local']), cache);
      assert.equal((await loadEquipmentAssetBlob(offline, 'uploaded', cache))?.type, 'application/pdf', 'Uploads seed the cache');
      assert.equal(requests, 2);
    } finally { globalThis.fetch = originalFetch; }
  }
});

await section('EquipmentPriceSlice', async () => {
  const user = (id: string, organizationId: string, role: 'ADMIN' | 'EDITOR' | 'LECTOR' = 'EDITOR') => ({ id, name: id, email: `${id}@example.invalid`, role, organizationId });
  const session = (u = user('ana', 'org-a'), autoSyncEnabled = false) => ({ serverUrl, authToken: `token-${u.id}`, currentUser: u, autoSyncEnabled });
  const panel = (id: string, organizationId = 'org-a'): SolarEquipmentItem => ({
    id, type: 'panel', brand: 'QA', modelSeries: id, displayName: `Panel ${id}`, powerW: 600, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
    organizationId, syncServerUrl: serverUrl, version: 1, baseVersion: 1,
  });
  type Batch = { observations: { id: string; kind: string; equipmentId: string; priceUSD: number; observedAt: string }[]; voids: { id: string }[] };
  interface FakeServer {
    batches: Batch[];
    genericCalls: number;
    prices: Record<string, GenericPriceInfo>;
    mode: 'ok' | 'missing' | 'down';
    /** Estados forzados por id (p. ej. `not_found` para una anulación). */
    forced: Record<string, string>;
    /** Se llama mientras la solicitud está "en vuelo" (antes de responder). */
    during?: () => void;
    history: unknown[];
    /** Genérico anterior por equipo: vuelve a ser el vigente cuando se anula el actual. */
    previous: Record<string, GenericPriceInfo>;
  }
  function install(): FakeServer {
    const server: FakeServer = { batches: [], genericCalls: 0, prices: {}, mode: 'ok', forced: {}, history: [], previous: {} };
    let seq = 100;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      if (!url.pathname.startsWith('/api/equipment-prices')) return Response.json({ success: false, error: 'unexpected' }, { status: 500 });
      if (server.mode === 'down') throw new TypeError('network down');
      if (server.mode === 'missing') return new Response('Not Found', { status: 404 });
      const headers = new Headers(init?.headers);
      assert.ok(headers.get('Authorization')?.startsWith('Bearer '), 'authenticated');
      assert.ok(headers.get('X-SolarSim-Client'), 'client identity header');
      if (url.pathname === '/api/equipment-prices/generic') {
        server.genericCalls++;
        return Response.json({ success: true, prices: server.prices });
      }
      if (url.pathname === '/api/equipment-prices/batch' && init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as Batch;
        server.batches.push(body);
        server.during?.();
        const observations = body.observations.map((o) => {
          const status = server.forced[o.id] ?? 'created';
          if (status === 'created' && o.kind === 'generic') server.prices[o.equipmentId] = { priceUSD: o.priceUSD, observedAt: o.observedAt, observationId: o.id };
          return { id: o.id, status, ...(status === 'created' ? { observation: { ...o, seq: ++seq } } : {}) };
        });
        const voids = body.voids.map((v) => {
          const status = server.forced[v.id] ?? 'voided';
          if (status === 'voided') for (const [key, info] of Object.entries(server.prices)) if (info.observationId === v.id) {
            delete server.prices[key];
            if (server.previous[key]) server.prices[key] = server.previous[key];
          }
          return { id: v.id, status };
        });
        return Response.json({ success: true, observations, voids });
      }
      if (url.pathname === '/api/equipment-prices' && (init?.method ?? 'GET') === 'GET') {
        server.history.push(Object.fromEntries(url.searchParams));
        return Response.json({ success: true, observations: [{ id: 'po-00000000-0000-4000-8000-000000000001', seq: 5, equipmentId: url.searchParams.get('equipmentId'), kind: 'observation', priceUSD: 90, source: 'manual', observedAt: '2026-11-01T00:00:00.000Z' }], nextBefore: null });
      }
      return Response.json({ success: false }, { status: 500 });
    }) as typeof fetch;
    return server;
  }
  function reset(settings: ReturnType<typeof session> | null, catalog: SolarEquipmentItem[] = [panel('eq-1'), panel('eq-2')]) {
    if (settings) store.getState().setSyncSettings(settings); else store.getState().setSyncSettings({ serverUrl, authToken: null, currentUser: null, autoSyncEnabled: false });
    store.setState({ equipmentCatalog: catalog, equipmentChanges: {}, equipmentDeletionQueue: [], equipmentConflicts: {}, deletedEquipmentIds: [], genericPrices: {}, pricePending: { observations: [], voids: [] } });
  }
  const pending = () => store.getState().pricePending;
  async function run() {
    const originalFetch = globalThis.fetch;
    const initial = store.getState();
    try {
      // --- SyncService: contrato HTTP, 404 = función no disponible.
      const server = install();
      const ok = await SyncService.fetchGenericPrices(serverUrl, 'token');
      assert.deepEqual(ok, { status: 'ok', prices: {} });
      const history = await SyncService.fetchPriceHistory(serverUrl, 'token', 'eq-1', { limit: 50, before: 99 });
      assert.equal(history.status, 'ok');
      assert.deepEqual(server.history.at(-1), { equipmentId: 'eq-1', limit: '50', before: '99' });
      server.mode = 'missing';
      assert.deepEqual(await SyncService.fetchGenericPrices(serverUrl, 'token'), { status: 'unsupported' });
      assert.deepEqual(await SyncService.pushPriceObservations(serverUrl, 'token', { observations: [], voids: [] }), { status: 'unsupported' });
      assert.deepEqual((await SyncService.fetchPriceHistory(serverUrl, 'token', 'eq-1', {})).status, 'unsupported');
      server.mode = 'down';
      assert.equal((await SyncService.fetchGenericPrices(serverUrl, 'token')).status, 'error');
      server.mode = 'ok';
      // --- Modo local: la función está apagada (sin registros ni preguntas).
      reset(null);
      assert.deepEqual(store.getState().recordPriceObservations([{ equipmentId: 'eq-1', kind: 'observation', priceUSD: 10, source: 'manual' }]), []);
      assert.equal(store.getState().setGenericPrice('eq-1', 10, 'manual'), null);
      assert.equal(pending().observations.length, 0, 'local mode records nothing');
      assert.equal((await store.getState().syncPriceObservations()).status, 'skipped');
      // --- LECTOR: puede leer, no registra ni envía.
      reset(session(user('lia', 'org-a', 'LECTOR')));
      server.prices = { 'eq-1': { priceUSD: 50, observedAt: '2026-11-01T00:00:00.000Z', observationId: 'po-00000000-0000-4000-8000-0000000000aa' } };
      assert.equal(store.getState().setGenericPrice('eq-1', 10, 'manual'), null);
      assert.deepEqual(store.getState().recordPriceObservations([{ equipmentId: 'eq-1', kind: 'observation', priceUSD: 10, source: 'manual' }]), []);
      store.setState({ pricePending: { observations: [{ id: 'po-00000000-0000-4000-8000-0000000000bb', equipmentId: 'eq-1', kind: 'observation', priceUSD: 1, source: 'manual', observedAt: '2026-11-01T00:00:00.000Z', scope: store.getState().workspaceScope, userId: 'lia' }], voids: [] } });
      const batchesBefore = server.batches.length;
      await store.getState().syncPriceObservations();
      assert.equal(server.batches.length, batchesBefore, 'readers never send');
      assert.equal(store.getState().genericPrices['eq-1']?.priceUSD, 50, 'readers refresh the generic map');
      assert.equal(effectiveGenericPrice(store.getState(), 'eq-1')?.priceUSD, 50);
      // --- Registro y precio genérico efectivo.
      reset(session());
      const [obsId] = store.getState().recordPriceObservations([{ equipmentId: 'eq-1', kind: 'observation', priceUSD: 120, source: 'supplier_offer', supplierName: 'Prov', supplierOfferId: 'sp-1', originalCurrency: 'USD', originalPrice: 120 }]);
      assert.ok(isObservationId(obsId));
      const entry = pending().observations[0];
      assert.equal(entry.scope, store.getState().workspaceScope);
      assert.equal(entry.userId, 'ana');
      assert.ok(Number.isFinite(Date.parse(entry.observedAt)));
      assert.equal(effectiveGenericPrice(store.getState(), 'eq-1'), null, 'an observation is not a generic price');
      store.setState({ genericPrices: { 'eq-1': { priceUSD: 100, observedAt: '2026-10-01T00:00:00.000Z', observationId: 'po-00000000-0000-4000-8000-000000000100' } } });
      assert.equal(effectiveGenericPrice(store.getState(), 'eq-1')?.priceUSD, 100);
      const g1 = store.getState().setGenericPrice('eq-1', 110, 'manual')!;
      const g2 = store.getState().setGenericPrice('eq-1', 115, 'supplier_offer', { derivedFromId: obsId })!;
      assert.ok(g1 && g2);
      assert.equal(pending().observations.find((o) => o.id === g2)?.derivedFromId, obsId);
      assert.equal(effectiveGenericPrice(store.getState(), 'eq-1')?.priceUSD, 115, 'newest pending generic wins');
      assert.equal(effectiveGenericPrice(store.getState(), 'eq-1')?.observationId, g2);
      assert.equal(store.getState().voidPriceObservation(g2), true);
      assert.equal(effectiveGenericPrice(store.getState(), 'eq-1')?.priceUSD, 110, 'voiding the pending generic falls back to the previous pending one');
      store.getState().voidPriceObservation(g1);
      assert.equal(effectiveGenericPrice(store.getState(), 'eq-1')?.priceUSD, 100);
      store.getState().voidPriceObservation('po-00000000-0000-4000-8000-000000000100');
      assert.equal(effectiveGenericPrice(store.getState(), 'eq-1'), null, 'a pending void of the server generic removes it until the next download');
      assert.equal(store.getState().setGenericPrice('eq-1', 0, 'manual'), null, 'generic must be > 0');
      assert.equal(store.getState().setGenericPrice('missing', 5, 'manual'), null, 'unknown equipment');
      assert.equal(store.getState().setGenericPrice('eq-foreign', 5, 'manual'), null);
      // Equipo de referencia (de otra organización, compartido): admite precio genérico.
      const referenceIds = (await import('../../shared/referenceEquipment')).REFERENCE_EQUIPMENT_IDS;
      store.setState({ equipmentCatalog: [...store.getState().equipmentCatalog, panel(referenceIds[0], 'org-electsun-default'), panel('eq-foreign', 'org-b')] });
      assert.ok(store.getState().setGenericPrice(referenceIds[0], 33, 'manual'), 'reference equipment accepts a generic price');
      assert.equal(store.getState().setGenericPrice('eq-foreign', 5, 'manual'), null, 'another organization\'s private equipment is refused');
      // --- Persistencia: solo genericPrices y pricePending; nunca historial.
      const saved = JSON.parse(JSON.stringify(serializeSimulationStore(store.getState())));
      assert.ok(saved.genericPrices && saved.pricePending, 'persisted');
      assert.equal(saved.pricePending.observations.length, pending().observations.length);
      assert.equal('priceHistory' in saved, false);
      const hydrated = { ...saved, pricePending: 'corrupt', genericPrices: null } as unknown as SimulationStore;
      hydrateSimulationStore(hydrated);
      assert.deepEqual(hydrated.pricePending, { observations: [], voids: [] }, 'corrupt queue is reset on hydrate');
      assert.deepEqual(hydrated.genericPrices, {});
      // --- Sincronización: lotes de 200 + 200, quita por id lo confirmado, conserva not_found y lo nuevo.
      reset(session());
      server.prices = {};
      server.batches = [];
      server.forced = {};
      const many = store.getState().recordPriceObservations(Array.from({ length: 250 }, (_, i) => ({ equipmentId: 'eq-2', kind: 'observation' as const, priceUSD: 10 + i, source: 'manual' as const })));
      assert.equal(many.length, 250);
      const generic = store.getState().setGenericPrice('eq-1', 77, 'manual')!;
      const lostVoid = 'po-00000000-0000-4000-8000-0000000000cc';
      store.getState().voidPriceObservation(lostVoid);
      server.forced[lostVoid] = 'not_found';
      server.forced[many[3]] = 'conflict';
      server.forced[many[4]] = 'rejected';
      server.forced[many[5]] = 'duplicate';
      let lateId = '';
      server.during = () => { if (!lateId) [lateId] = store.getState().recordPriceObservations([{ equipmentId: 'eq-1', kind: 'observation', priceUSD: 5, source: 'manual' }]); };
      const result = await store.getState().syncPriceObservations();
      server.during = undefined;
      assert.equal(result.status, 'ok');
      assert.ok(server.batches.length >= 2, 'more than 200 records go in several requests');
      assert.ok(server.batches.every((b) => b.observations.length <= 200 && b.voids.length <= 200));
      assert.deepEqual(pending().observations.map((o) => o.id), [lateId], 'acknowledged ids leave the queue; one added during the request stays');
      assert.deepEqual(pending().voids.map((v) => v.id), [lostVoid], 'not_found voids are retried');
      assert.equal(store.getState().genericPrices['eq-1']?.observationId, generic, 'generic map refreshed after sending');
      assert.ok(server.genericCalls > 0);
      // --- 404: API sin la función → sin mensaje, cola intacta.
      server.mode = 'missing';
      const queued = structuredClone(pending());
      const missing = await store.getState().syncPriceObservations();
      assert.equal(missing.status, 'unsupported');
      assert.equal(missing.message, undefined, 'no message for an API without the feature');
      assert.deepEqual(pending(), queued, 'queue kept');
      // Red caída: se conserva todo.
      server.mode = 'down';
      assert.equal((await store.getState().syncPriceObservations()).status, 'error');
      assert.deepEqual(pending(), queued);
      server.mode = 'ok';
      // --- Otro usuario de la misma organización: no envía la cola ajena.
      reset(session(user('ana', 'org-a')));
      store.getState().recordPriceObservations([{ equipmentId: 'eq-1', kind: 'observation', priceUSD: 9, source: 'manual' }]);
      const anasQueue = structuredClone(pending());
      store.getState().logoutUser();
      assert.equal(store.getState().workspaceScope, 'local');
      assert.equal(pending().observations.length, 0, 'local workspace has its own (empty) queue');
      store.getState().setSyncSettings(session(user('beto', 'org-a')));
      server.batches = [];
      await store.getState().syncPriceObservations();
      assert.equal(server.batches.reduce((n, b) => n + b.observations.length, 0), 0, 'another member never sends someone else\'s queue');
      assert.deepEqual(pending().observations.map((o) => o.id), anasQueue.observations.map((o) => o.id), 'and never drops it');
      assert.equal(effectiveGenericPrice(store.getState(), 'eq-1')?.priceUSD ?? null, store.getState().genericPrices['eq-1']?.priceUSD ?? null, 'pending entries of another member are not applied');
      // --- Cambio de organización: colas y mapas aislados.
      reset(session(user('ana', 'org-a')));
      store.setState({ genericPrices: { 'eq-1': { priceUSD: 1, observedAt: '2026-11-01T00:00:00.000Z', observationId: 'po-00000000-0000-4000-8000-0000000000dd' } } });
      store.getState().recordPriceObservations([{ equipmentId: 'eq-1', kind: 'observation', priceUSD: 11, source: 'manual' }]);
      store.getState().setSyncSettings(session(user('ana', 'org-b')));
      assert.deepEqual(store.getState().genericPrices, {}, 'org B starts without org A\'s generic prices');
      assert.equal(pending().observations.length, 0, 'org B starts without org A\'s queue');
      store.getState().setSyncSettings(session(user('ana', 'org-a')));
      assert.equal(store.getState().genericPrices['eq-1']?.priceUSD, 1, 'org A restored');
      assert.equal(pending().observations.length, 1);
      // --- Guarda de sesión: un cambio durante el envío no aplica la respuesta a otro espacio.
      reset(session(user('ana', 'org-a')));
      store.getState().recordPriceObservations([{ equipmentId: 'eq-1', kind: 'observation', priceUSD: 12, source: 'manual' }]);
      server.during = () => store.getState().setSyncSettings(session(user('ana', 'org-b')));
      const raced = await store.getState().syncPriceObservations();
      server.during = undefined;
      assert.equal(raced.status, 'error');
      assert.equal(pending().observations.length, 0, 'org B queue untouched');
      store.getState().setSyncSettings(session(user('ana', 'org-a')));
      assert.equal(pending().observations.length, 1, 'org A keeps its entry for the next sync (server answers duplicate)');
      // --- Descargar, hidratar o resolver conflictos nunca registran.
      reset(session());
      const remote = { ...panel('eq-1'), version: 2, supplierPrices: [{ id: 'sp-x', supplierName: 'X', priceUSD: 300, updatedAt: '2026-11-01' }] };
      const originalPull = SyncService.pullEquipment;
      const originalPush = SyncService.pushEquipmentBatch;
      SyncService.pullEquipment = async () => ({ success: true, items: [remote], deletedIds: [] });
      SyncService.pushEquipmentBatch = async () => ({ success: true, results: [] });
      try {
        await store.getState().syncEquipmentWithServer();
        assert.equal(store.getState().equipmentCatalog.find((e) => e.id === 'eq-1')?.supplierPrices?.[0].priceUSD, 300);
        assert.equal(pending().observations.length, 0, 'pulling offers records nothing');
        store.setState({ equipmentConflicts: { 'eq-1': { reason: 'version_conflict', serverItem: { ...remote, supplierPrices: [{ ...remote.supplierPrices[0], priceUSD: 999 }] }, serverVersion: 3 } } });
        store.getState().resolveEquipmentConflict('eq-1', 'accept_server');
        assert.equal(pending().observations.length, 0, 'conflict resolution records nothing');
        store.getState().resetEquipmentCatalogToDefaults();
        assert.equal(pending().observations.length, 0, 'reset records nothing');
      } finally {
        SyncService.pullEquipment = originalPull;
        SyncService.pushEquipmentBatch = originalPush;
      }
      const persisted = serializeSimulationStore(store.getState()) as unknown as SimulationStore;
      hydrateSimulationStore(structuredClone(persisted));
      assert.equal(pending().observations.length, 0, 'hydrate records nothing');
      // --- Envío inmediato durante otra sincronización: lo encolado tras la captura sale en una pasada más.
      reset(session());
      server.batches = [];
      server.forced = {};
      server.prices = {};
      store.getState().recordPriceObservations([{ equipmentId: 'eq-1', kind: 'observation', priceUSD: 21, source: 'manual' }]);
      let lateSend: Promise<unknown> | null = null;
      let lateGeneric = '';
      server.during = () => {
        if (lateSend) return;
        lateGeneric = store.getState().setGenericPrice('eq-2', 44, 'manual')!;
        lateSend = store.getState().syncPriceObservations({ refresh: false });
      };
      await store.getState().syncPriceObservations();
      server.during = undefined;
      await lateSend;
      assert.ok(server.batches.some((b) => b.observations.some((o) => o.id === lateGeneric)), 'a send-only call made during another run is sent once that run settles');
      assert.equal(pending().observations.length, 0, 'nothing left in the queue');
      assert.equal(store.getState().genericPrices['eq-2']?.observationId, lateGeneric);
      // --- `duplicate` de un genérico (respuesta perdida): el mapa se vuelve a descargar aunque sea solo envío.
      reset(session());
      server.forced = {};
      const old = { priceUSD: 50, observedAt: '2026-10-01T00:00:00.000Z', observationId: 'po-00000000-0000-4000-8000-0000000000e1' };
      store.setState({ genericPrices: { 'eq-1': old } });
      const committed = store.getState().setGenericPrice('eq-1', 66, 'manual')!;
      server.prices = { 'eq-1': { priceUSD: 66, observedAt: pending().observations[0].observedAt, observationId: committed } };
      server.forced[committed] = 'duplicate';
      const callsBeforeDuplicate = server.genericCalls;
      assert.equal((await store.getState().syncPriceObservations({ refresh: false })).status, 'ok');
      assert.equal(pending().observations.length, 0);
      assert.ok(server.genericCalls > callsBeforeDuplicate, 'a non-created generic triggers a download');
      assert.equal(effectiveGenericPrice(store.getState(), 'eq-1')?.observationId, committed, 'the committed generic is current, not the stale one');
      server.forced = {};
      // --- Anular el genérico vigente: vuelve el anterior sin esperar a la sincronización completa.
      reset(session());
      const current = { priceUSD: 70, observedAt: '2026-11-01T00:00:00.000Z', observationId: 'po-00000000-0000-4000-8000-0000000000e2' };
      const before = { priceUSD: 60, observedAt: '2026-10-01T00:00:00.000Z', observationId: 'po-00000000-0000-4000-8000-0000000000e3' };
      server.prices = { 'eq-1': current };
      server.previous = { 'eq-1': before };
      store.setState({ genericPrices: { 'eq-1': current } });
      store.getState().voidPriceObservation(current.observationId);
      assert.equal((await store.getState().syncPriceObservations({ refresh: false })).status, 'ok');
      assert.equal(effectiveGenericPrice(store.getState(), 'eq-1')?.observationId, before.observationId, 'the previous generic comes back');
      server.previous = {};
      // Una anulación que no toca el mapa (registro normal) no descarga nada.
      reset(session());
      const [plain] = store.getState().recordPriceObservations([{ equipmentId: 'eq-1', kind: 'observation', priceUSD: 5, source: 'manual' }]);
      await store.getState().syncPriceObservations({ refresh: false });
      store.getState().voidPriceObservation(plain);
      const callsBeforePlain = server.genericCalls;
      await store.getState().syncPriceObservations({ refresh: false });
      assert.equal(server.genericCalls, callsBeforePlain, 'voiding a plain observation does not download the map');
      // --- syncAll: el paso de precios va después del catálogo y nunca hace fallar la sincronización.
      reset(session());
      store.getState().recordPriceObservations([{ equipmentId: 'eq-1', kind: 'observation', priceUSD: 13, source: 'manual' }]);
      const order: string[] = [];
      const saved2 = { pullProjects: SyncService.pullProjects, pullEquipment: SyncService.pullEquipment, push: SyncService.pushPriceObservations, folders: store.getState().syncFoldersWithServer, clients: store.getState().syncClientsWithServer, company: store.getState().syncOrganizationCompanyProfile };
      SyncService.pullProjects = async () => ({ success: true, projects: [], deletedIds: [], serverTimestamp: '2026-11-21T00:00:00.000Z' });
      SyncService.pullEquipment = async () => { order.push('equipment'); return { success: true, items: [], deletedIds: [] }; };
      SyncService.pushPriceObservations = async () => { order.push('prices'); throw new Error('boom'); };
      store.setState({ syncFoldersWithServer: async () => ({ success: true, message: '' }), syncClientsWithServer: async () => ({ success: true, message: '' }), syncOrganizationCompanyProfile: async () => ({ success: true }) });
      try {
        const all = await store.getState().syncProjectsWithServer(true);
        assert.deepEqual(order, ['equipment', 'prices'], 'prices run after the catalog');
        assert.equal(all.success, true, JSON.stringify(all));
        assert.equal(pending().observations.length, 1, 'a failing price step keeps its queue');
      } finally {
        SyncService.pullProjects = saved2.pullProjects;
        SyncService.pullEquipment = saved2.pullEquipment;
        SyncService.pushPriceObservations = saved2.push;
        store.setState({ syncFoldersWithServer: saved2.folders, syncClientsWithServer: saved2.clients, syncOrganizationCompanyProfile: saved2.company });
      }
    } finally {
      globalThis.fetch = originalFetch;
      store.setState(initial, true);
    }
  }
  await run();
});

await section('EquipmentPrices', async () => {
  // Type-level guard (checked by `npm run lint`): the app's real catalog item must be usable with the shared helpers.
  const _catalogItemIsPriced: PricedItem = {} as SolarEquipmentItem;
  void _catalogItemIsPriced;
  const ID = (n: number) => `po-00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  // --- Ids ---------------------------------------------------------------------------------------------------------
  assert.ok(isObservationId(ID(1)));
  assert.ok(OBSERVATION_ID_PATTERN.test("po-3f2a9c1e-5b7d-4e8f-9a0b-1c2d3e4f5a6b"));
  for (const bad of ["", "po-", "po-XYZ", "obs-00000000-0000-4000-8000-000000000001", `${ID(1)}0`, 7, null])
    assert.equal(isObservationId(bad), false, String(bad));
  // --- Validation --------------------------------------------------------------------------------------------------
  const base = {
    id: ID(1), equipmentId: "eq-1", kind: "observation", priceUSD: 120.5, source: "supplier_offer", supplierName: "  Proveedor   A ", supplierOfferId: "offer-a",
    originalCurrency: "DOP", originalPrice: 7200, observedAt: "2026-03-10T12:00:00.000Z",
  };
  const ok = validateObservation(base);
  assert.ok(ok.ok);
  if (ok.ok) {
    assert.equal(ok.value.supplierName, "Proveedor A", "names are trimmed and collapsed");
    assert.equal(ok.value.observedAt, "2026-03-10T12:00:00.000Z");
    assert.equal(ok.value.kind, "observation");
    assert.equal("seq" in ok.value, false, "seq is never accepted from a client");
    assert.equal("voidedAt" in ok.value, false, "voids are set by the server");
  }
  const generic = validateObservation({ ...base, id: ID(2), kind: "generic", source: "manual", derivedFromId: ID(1) });
  assert.ok(generic.ok);
  const proposal = validateObservation({ ...base, id: ID(3), source: "proposal", projectId: "proj-1", supplierName: undefined, supplierOfferId: undefined });
  assert.ok(proposal.ok);
  for (const [label, invalid] of [
    ["not an object", null],
    ["array", []],
    ["bad id", { ...base, id: "x" }],
    ["missing equipment", { ...base, equipmentId: "" }],
    ["long equipment", { ...base, equipmentId: "e".repeat(65) }],
    ["kind", { ...base, kind: "estimate" }],
    ["negative price", { ...base, priceUSD: -1 }],
    ["NaN price", { ...base, priceUSD: Number.NaN }],
    ["string price", { ...base, priceUSD: "10" }],
    ["generic zero", { ...base, kind: "generic", priceUSD: 0 }],
    ["source", { ...base, source: "web" }],
    ["currency", { ...base, originalCurrency: "EUR" }],
    ["original price", { ...base, originalPrice: -5 }],
    ["date", { ...base, observedAt: "ayer" }],
    ["missing date", { ...base, observedAt: undefined }],
    ["before 2020", { ...base, observedAt: "2019-12-31T23:59:59.000Z" }],
    ["project on non-proposal", { ...base, projectId: "proj-1" }],
    ["derived on observation", { ...base, derivedFromId: ID(9) }],
    ["bad derived id", { ...base, kind: "generic", derivedFromId: "x" }],
    ["long supplier", { ...base, supplierName: "s".repeat(256) }],
    // PostgreSQL text cannot store U+0000: these must be rejected per item, never reach the database.
    ["NUL equipment", { ...base, equipmentId: "eq\u0000x" }],
    ["NUL supplier", { ...base, supplierName: "Prov\u0000eedor" }],
    ["NUL offer id", { ...base, supplierOfferId: "offer\u0000" }],
    ["NUL project", { ...base, source: "proposal", projectId: "proj\u00001", supplierName: undefined, supplierOfferId: undefined }],
  ] as const)
    assert.equal(validateObservation(invalid).ok, false, label);
  assert.ok(validateObservation({ ...base, priceUSD: 0 }).ok, "an observation may record a zero price");
  // --- Current generic price ---------------------------------------------------------------------------------------
  const obs = (n: number, patch: Partial<EquipmentPriceObservation> = {}): EquipmentPriceObservation => ({
    id: ID(n), equipmentId: "eq-1", kind: "generic", priceUSD: 100 + n, source: "manual", observedAt: "2026-01-01T00:00:00.000Z", ...patch,
  });
  assert.equal(currentGenericPrice([]), undefined);
  assert.equal(currentGenericPrice([obs(1, { kind: "observation", seq: 9 })]), undefined, "observations never set the generic price");
  assert.equal(currentGenericPrice([obs(1, { seq: 5 }), obs(2, { seq: 3 })])?.id, ID(1), "highest seq wins, not array order");
  assert.equal(
    currentGenericPrice([obs(1, { seq: 5, observedAt: "2020-02-01T00:00:00.000Z" }), obs(2, { seq: 3, observedAt: "2026-09-01T00:00:00.000Z" })])?.id, ID(1),
    "the client clock (observedAt) never orders",
  );
  assert.equal(currentGenericPrice([obs(1, { seq: 5, voidedAt: "2026-02-01T00:00:00.000Z" }), obs(2, { seq: 3 })])?.id, ID(2), "a void reverts to the previous one");
  assert.equal(currentGenericPrice([obs(1, { seq: 5, voidedAt: "2026-02-01T00:00:00.000Z" })]), undefined);
  assert.equal(currentGenericPrice([obs(1, { seq: 50 }), obs(2), obs(3)])?.id, ID(3), "pending ones rank above server ones, last inserted wins");
  assert.equal(currentGenericPrice([obs(2), obs(1, { seq: 50 })])?.id, ID(2));
  assert.equal(currentGenericPrice([obs(2), obs(3, { voidedAt: "2026-02-01T00:00:00.000Z" })])?.id, ID(2));
  // --- Generic price decision --------------------------------------------------------------------------------------
  assert.equal(genericPriceDecision(undefined, 100), "assign");
  assert.equal(genericPriceDecision(null, 100), "assign");
  assert.equal(genericPriceDecision(0, 100), "assign");
  assert.equal(genericPriceDecision(100, 100.004), "none");
  assert.equal(genericPriceDecision(100, 100.005), "none", "±0.005 tolerance");
  assert.equal(genericPriceDecision(100, 99.995), "none");
  assert.equal(genericPriceDecision(100, 100.01), "update");
  assert.equal(genericPriceDecision(100, 0), "none", "≤ 0 never");
  assert.equal(genericPriceDecision(undefined, -3), "none");
  assert.equal(genericPriceDecision(undefined, Number.NaN), "none");
  // --- Offer observations ------------------------------------------------------------------------------------------
  const offer = (patch: Record<string, unknown> = {}) => ({
    id: "offer-a", supplierName: "Proveedor A", priceUSD: 100, currency: "USD" as const, sku: "SKU-1", notes: "Nota", stockStatus: "in_stock" as const, updatedAt: "2026-10-01",
    ...patch,
  });
  const item = (offers: ReturnType<typeof offer>[], patch: Partial<PricedItem> = {}): PricedItem => ({ id: "eq-1", supplierPrices: offers, ...patch });
  assert.deepEqual(offerObservations(item([offer()]), item([offer({ stockStatus: "out_of_stock", sku: "SKU-2", notes: "Otra" })])), [], "stock, sku and notes produce nothing");
  assert.deepEqual(offerObservations(item([offer()]), item([offer({ supplierName: "Proveedor A2" })])), [], "a rename produces nothing");
  assert.deepEqual(offerObservations(item([offer()]), item([])), [], "a delete produces nothing");
  assert.deepEqual(offerObservations(item([offer()]), item([offer({ priceUSD: 100.004 })])), [], "float noise is not a change");
  assert.deepEqual(offerObservations(item([offer()]), item([offer({ id: "offer-new", supplierName: "  proveedor  a " })])), [], "matched by normalized supplier name");
  assert.deepEqual(offerObservations(item([offer()]), item([offer({ priceUSD: 0 })])), [], "a zero price is not a candidate");
  const changed = offerObservations(item([offer()]), item([offer({ priceUSD: 110, currency: "DOP", priceDOP: 6600, source: "ai_scan" })]));
  assert.deepEqual(changed, [
    {
      equipmentId: "eq-1", kind: "observation", priceUSD: 110, source: "ai_scan", supplierName: "Proveedor A", supplierOfferId: "offer-a", originalCurrency: "DOP",
      originalPrice: 6600,
    },
  ]);
  const fresh = offerObservations(item([offer()]), item([offer(), offer({ id: "offer-b", supplierName: "Proveedor B", priceUSD: 90, source: "manual" })]));
  assert.deepEqual(fresh, [
    {
      equipmentId: "eq-1", kind: "observation", priceUSD: 90, source: "supplier_offer", supplierName: "Proveedor B", supplierOfferId: "offer-b", originalCurrency: "USD",
      originalPrice: 90,
    },
  ]);
  assert.equal(offerObservations(undefined, item([offer()])).length, 1, "a new equipment's offers are new");
  assert.equal(offerObservations(item([offer()]), item([offer({ priceUSD: 95 }), offer({ id: "offer-c", supplierName: "C", priceUSD: 80 })])).length, 2);
  // --- Auto price --------------------------------------------------------------------------------------------------
  const genericInfo = { priceUSD: 150, observedAt: "2026-05-01T00:00:00.000Z", observationId: ID(4) };
  const offers = [
    offer({ id: "o1", supplierName: "Uno", priceUSD: 120 }), offer({ id: "o2", supplierName: "Dos", priceUSD: 90, stockStatus: "out_of_stock" }),
    offer({ id: "o3", supplierName: "Tres", priceUSD: 100 }), offer({ id: "o4", supplierName: "Cuatro", priceUSD: 100 }), offer({ id: "o5", supplierName: "Cinco", priceUSD: 0 }),
  ];
  assert.deepEqual(usableOffers(item(offers)).map((o) => o.id), ["o1", "o3", "o4"]);
  const cheapest = resolveAutoPrice(item(offers), genericInfo);
  assert.equal(cheapest?.kind, "supplier");
  assert.equal(cheapest?.priceUSD, 100);
  assert.equal(cheapest?.kind === "supplier" && cheapest.offer.id, "o3", "first wins on a tie");
  const preferred = resolveAutoPrice(item(offers, { preferredSupplierId: "o1" }), genericInfo);
  assert.equal(preferred?.kind === "supplier" && preferred.offer.id, "o1");
  const unusablePreferred = resolveAutoPrice(item(offers, { preferredSupplierId: "o2" }), genericInfo);
  assert.equal(unusablePreferred?.kind === "supplier" && unusablePreferred.offer.id, "o3", "an out-of-stock preferred offer falls back to the cheapest");
  const viaGeneric = resolveAutoPrice(item([offers[1], offers[4]]), genericInfo);
  assert.deepEqual(viaGeneric, { priceUSD: 150, kind: "generic", generic: genericInfo });
  assert.equal(resolveAutoPrice(item([]), undefined), undefined);
  assert.equal(resolveAutoPrice(item([]), { ...genericInfo, priceUSD: 0 }), undefined);
  assert.equal(resolveAutoPrice({ supplierPrices: undefined }, null), undefined);
  // --- History statistics ------------------------------------------------------------------------------------------
  const row = (n: number, observedAt: string, priceUSD: number, patch: Partial<EquipmentPriceObservation> = {}): EquipmentPriceObservation => ({
    id: ID(n), seq: n, equipmentId: "eq-1", kind: "observation", priceUSD, source: "supplier_offer", observedAt, ...patch,
  });
  const history = [
    row(1, "2025-03-15T15:00:00.000Z", 100),
    row(2, "2025-03-20T15:00:00.000Z", 110),
    row(3, "2025-09-10T15:00:00.000Z", 120),
    row(4, "2026-03-05T15:00:00.000Z", 130),
    row(5, "2026-03-25T15:00:00.000Z", 150),
    row(6, "2026-06-10T15:00:00.000Z", 999, { voidedAt: "2026-06-11T00:00:00.000Z" }),
    row(7, "2026-06-12T15:00:00.000Z", 0),
    row(8, "2026-06-14T15:00:00.000Z", 500, { kind: "generic" }),
    row(9, "2026-06-01T02:00:00.000Z", 160), // May 31 in the Dominican Republic (UTC−4)
    row(0, "2024-11-30T15:00:00.000Z", 50, { voidedAt: "2024-12-01T00:00:00.000Z" }),
  ];
  const stats = priceHistoryStats(history, new Date("2026-06-20T00:00:00.000Z"));
  assert.equal(stats.byCalendarMonth.length, 12);
  const march = stats.byCalendarMonth[2];
  assert.deepEqual(march, { month: 3, avg: 122.5, min: 100, max: 150, count: 4 });
  assert.deepEqual(stats.byCalendarMonth[5], { month: 6, avg: null, min: null, max: null, count: 0 }, "void, zero and generic rows never count");
  assert.deepEqual(stats.byCalendarMonth[4], { month: 5, avg: 160, min: 160, max: 160, count: 1 }, "months follow the Dominican calendar");
  assert.deepEqual(stats.byCalendarMonth[0], { month: 1, avg: null, min: null, max: null, count: 0 }, "empty months stay empty");
  assert.deepEqual(stats.series.map((s) => [s.month, s.avg, s.count]), [["2025-03", 105, 2], ["2025-09", 120, 1], ["2026-03", 140, 2], ["2026-05", 160, 1]]);
  assert.equal(stats.latestMonth, "2026-05");
  assert.equal(stats.change.m3, null, "no data exactly 3 months before the latest month");
  assert.equal(stats.change.m6, null);
  assert.equal(stats.change.m12, null);
  const stats2 = priceHistoryStats(history.filter((r) => r.id !== ID(9)), new Date("2026-06-20T00:00:00.000Z"));
  assert.equal(stats2.latestMonth, "2026-03");
  assert.ok(Math.abs((stats2.change.m6 ?? Number.NaN) - ((140 - 120) / 120) * 100) < 1e-9);
  assert.ok(Math.abs((stats2.change.m12 ?? Number.NaN) - ((140 - 105) / 105) * 100) < 1e-9);
  assert.equal(stats2.change.m3, null);
  assert.equal(stats.firstObservedAt, "2025-03-15T15:00:00.000Z", "voided rows do not start the history");
  const future = priceHistoryStats([row(1, "2026-09-01T15:00:00.000Z", 100)], new Date("2026-06-20T00:00:00.000Z"));
  assert.equal(future.series.length, 0, "rows after now are ignored");
  const empty = priceHistoryStats([], new Date());
  assert.equal(empty.firstObservedAt, null);
  assert.equal(empty.latestMonth, null);
  assert.deepEqual(empty.change, { m3: null, m6: null, m12: null });
  assert.ok(empty.byCalendarMonth.every((m) => m.count === 0 && m.avg === null));
});

await section('EquipmentPricesWindow', async () => {
  registerHooks({ load: (url, context, next) => (url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : next(url, context)) });
  const { useSimulationStore } = await import('../store/useSimulationStore');
  const { SupplierPricesDetailModal } = await import('../components/common/SupplierPricesDetailModal');
  const { CatalogEquipmentRow } = await import('../components/common/equipment/CatalogEquipmentRow');
  const { REFERENCE_EQUIPMENT_IDS } = await import('../../shared/referenceEquipment');
  const user = (role: 'EDITOR' | 'LECTOR') => ({ id: 'qa', name: 'QA', email: 'qa@example.invalid', role, organizationId: 'org-qa' });
  const session = (role: 'EDITOR' | 'LECTOR' = 'EDITOR') => ({ ...useSimulationStore.getState().syncSettings, serverUrl, authToken: 'synthetic', currentUser: user(role), autoSyncEnabled: false });
  const offer = (patch: Partial<EquipmentSupplierPrice>): EquipmentSupplierPrice => ({ id: 'sp-a', supplierName: 'Dist A', priceUSD: 100, currency: 'USD', stockStatus: 'in_stock', updatedAt: '2026-11-20T12:00:00.000Z', ...patch });
  const panel = (patch: Partial<SolarEquipmentItem> = {}): SolarEquipmentItem => ({
    id: 'eq-p', type: 'panel', displayName: 'QA Panel 600', brand: 'QA', modelSeries: 'S', powerW: 600, createdAt: '2026-10-01', updatedAt: '2026-10-01',
    organizationId: 'org-qa', syncServerUrl: serverUrl, ...patch,
  });
  const generic = { priceUSD: 88.5, observedAt: '2026-11-01T12:00:00.000Z', observationId: 'po-00000000-0000-4000-8000-000000000123' };
  function render(item: SolarEquipmentItem, options: { role?: 'EDITOR' | 'LECTOR'; local?: boolean; generic?: typeof generic | null } = {}) {
    useSimulationStore.setState({
      syncSettings: options.local ? { ...session(), authToken: null, currentUser: null } : session(options.role), equipmentCatalog: [item], equipmentConflicts: {},
      supplierPriceModalEquipment: item, genericPrices: options.generic === null ? {} : { [item.id]: options.generic ?? generic }, pricePending: { observations: [], voids: [] },
    });
    Object.assign(useSimulationStore.getInitialState(), useSimulationStore.getState());
    return renderToStaticMarkup(React.createElement(SupplierPricesDetailModal));
  }
  const section = (html: string, attribute: string) => {
    const start = html.indexOf(attribute);
    assert.ok(start >= 0, `${attribute} present`);
    return html.slice(start, start + 2500);
  };
  // --- Con ofertas: el precio automático es la oferta disponible más económica, con su proveedor. -------------------
  const two = panel({ supplierPrices: [offer({}), offer({ id: 'sp-b', supplierName: 'Dist B', priceUSD: 90 })] });
  const html = render(two);
  assert.match(html, /<h2[^>]*>Precios del equipo</);
  assert.match(html, /role="tablist"/);
  assert.match(html, /role="tab"[^>]*aria-selected="true"[^>]*>Precios</);
  assert.match(html, /role="tab"[^>]*>Historial</);
  const auto = section(html, 'data-auto-price');
  assert.match(auto, /Precio automático/);
  assert.match(auto, /US\$\s?90[.,]00/);
  assert.match(auto, /Oferta disponible más económica · Dist B/);
  assert.match(auto, /aria-label="Cómo se elige el precio automático"/, 'the rule lives in an ⓘ');
  assert.match(html, /Ofertas de proveedores \(2\)/);
  assert.match(html, />Agregar oferta</);
  assert.match(html, /aria-pressed="false"[^>]*aria-label="Marcar Dist A como preferida"|aria-label="Marcar Dist A como preferida"[^>]*aria-pressed="false"/);
  assert.match(html, /aria-label="Editar oferta de Dist A"/);
  assert.match(html, /aria-label="Eliminar oferta de Dist A"/);
  // El genérico está a la vista, con botones reales, y no se destaca cuando no es el precio activo.
  const card = section(html, 'data-generic-card');
  assert.match(card, /data-active="false"/);
  assert.match(card, /Precio genérico/);
  assert.match(card, /US\$\s?88[.,]50/);
  assert.match(card, /class="supplier-button[^"]*"[^>]*>Cambiar</);
  assert.match(card, /class="supplier-button[^"]*"[^>]*>Quitar</);
  assert.match(html, />Importar lista de precios</);
  // --- Preferida: la elige el usuario y gana a la más económica. -----------------------------------------------------
  const preferred = render({ ...two, preferredSupplierId: 'sp-a' });
  assert.match(section(preferred, 'data-auto-price'), /Oferta preferida · Dist A/);
  assert.match(preferred, /aria-pressed="true"[^>]*aria-label="Dist A es la oferta preferida|aria-label="Dist A es la oferta preferida[^"]*"[^>]*aria-pressed="true"/);
  // Preferida agotada: se dice qué se usa y por qué.
  const fallback = render({ ...two, preferredSupplierId: 'sp-a', supplierPrices: [offer({ stockStatus: 'out_of_stock' }), offer({ id: 'sp-b', supplierName: 'Dist B', priceUSD: 90 })] });
  assert.match(section(fallback, 'data-auto-price'), /La oferta preferida \(Dist A\) está agotada o sin precio/);
  // --- Sin ofertas utilizables: el genérico es el precio activo y se destaca en ámbar. -------------------------------
  const genericOnly = render(panel({ supplierPrices: [offer({ stockStatus: 'out_of_stock' })] }));
  assert.match(section(genericOnly, 'data-auto-price'), /Precio genérico \(sin proveedor\)/);
  assert.match(section(genericOnly, 'data-generic-card'), /data-active="true"/);
  assert.match(section(genericOnly, 'data-auto-price'), /amber/);
  // --- Nada: lo dice y ofrece las dos salidas. -------------------------------------------------------------------------
  const empty = render(panel(), { generic: null });
  assert.match(section(empty, 'data-auto-price'), /Sin precio/);
  assert.match(empty, /Este equipo aún no tiene ofertas/);
  assert.match(section(empty, 'data-generic-card'), />Asignar precio genérico</);
  assert.doesNotMatch(empty, />Quitar</);
  // --- RD$: se ve el importe cotizado y su equivalente. ---------------------------------------------------------------
  const peso = render(panel({ supplierPrices: [offer({ id: 'sp-p', supplierName: 'Pesos SRL', priceUSD: 96.67, currency: 'DOP', priceDOP: 5800 })] }));
  assert.match(peso, /RD\$\s?5,800[.,]00/);
  assert.match(peso, /≈ US\$\s?96[.,]67/);
  // --- LECTOR: ve todo, no cambia nada, y sabe por qué. ---------------------------------------------------------------
  const reader = render(two, { role: 'LECTOR' });
  assert.match(reader, /US\$\s?88[.,]50/);
  assert.doesNotMatch(reader, />(Cambiar|Asignar precio genérico|Quitar|Agregar oferta|Importar lista de precios)</);
  assert.doesNotMatch(reader, /Marcar Dist A como preferida|Editar oferta de|Eliminar oferta de/);
  assert.match(reader, /Solo lectura/);
  assert.match(reader, /Tu rol es Lector/);
  // --- Equipo de referencia: genérico sí, ofertas no. ------------------------------------------------------------------
  const reference = render(panel({ id: REFERENCE_EQUIPMENT_IDS[0], organizationId: 'org-electsun-default', syncServerUrl: undefined }));
  assert.match(section(reference, 'data-generic-card'), />Cambiar</);
  assert.doesNotMatch(reference, />Agregar oferta</);
  assert.match(reference, /Equipo de referencia compartido/);
  // --- Modo local: sin genérico ni historial. -------------------------------------------------------------------------
  const local = render(two, { local: true });
  assert.doesNotMatch(local, /genérico/i);
  assert.doesNotMatch(local, />Historial</);
  assert.match(local, />Agregar oferta</);
  // --- Fila del catálogo: el importe abre los precios; una línea con origen y ofertas; botón «Precios». --------------
  const row = (item: SolarEquipmentItem, genericPrice: typeof generic | null) =>
    renderToStaticMarkup(React.createElement('table', null, React.createElement('tbody', null, React.createElement(CatalogEquipmentRow, {
      item, genericPrice, canEdit: true, button: 'btn', handleOpenEdit: () => {}, openSupplierPriceModal: () => {}, setItemToDelete: () => {}, resolveEquipmentConflict: () => {},
    }))));
  const rowOffers = row(two, generic);
  assert.match(rowOffers, /aria-label="Ver precios de QA Panel 600"/);
  assert.match(rowOffers, /data-price-kind="supplier"[^>]*>US\$\s?90[.,]00</);
  assert.match(rowOffers, /Oferta · Dist B · 2 ofertas/);
  assert.match(rowOffers, />Precios</);
  const rowGeneric = row(panel(), generic);
  assert.match(rowGeneric, /data-price-kind="generic"[^>]*>US\$\s?88[.,]50</);
  assert.match(rowGeneric, /text-amber-700/);
  assert.match(rowGeneric, /Genérico · sin ofertas/);
  const rowNone = row(panel({ supplierPrices: [offer({ stockStatus: 'out_of_stock' })] }), null);
  assert.match(rowNone, /data-price-kind="none"[^>]*>Sin precio</);
  assert.match(rowNone, /1 oferta · 1 agotada/);
  // Una oferta sin precio (heredada) no es «agotada».
  assert.match(row(panel({ supplierPrices: [offer({ priceUSD: 0, stockStatus: 'in_stock' })] }), null), /1 oferta · 1 sin precio/);
  assert.match(row(panel({ supplierPrices: [offer({ priceUSD: 0 }), offer({ id: 'x', supplierName: 'X', stockStatus: 'out_of_stock' })] }), null), /2 ofertas · 1 agotada · 1 sin precio/);
  assert.match(row(panel(), null), /Sin ofertas/);
});

await section('EquipmentStoreNoMirror', async () => {
  /**
   * Oleada 2: ningún camino del store escribe el espejo heredado (panelBrandModel, panelCount, inverter*, battery*…
   * ni `selectedSupplierInfo` por tipo). Edición del dock, selección de catálogo, precio de proveedor, importación,
   * restauración de versiones y rehidratación local dejan las specs solo con grupos.
   */
  const mirror = (specs: object) => [...LEGACY_MIRROR_FIELDS, 'selectedSupplierInfo'].filter((key) => key in specs);
  const legacyProject = (id: string, specs: Partial<LegacyProjectSpecs> = {}): ProjectSimulation => {
    const project = structuredClone(BENCHMARK_PROJECT);
    project.id = id;
    project.status = 'Draft';
    delete project.financials.customITBISSavedUSD; // solo el caso de referencia conserva sobrescrituras manuales
    project.specs = { ...BENCHMARK_LEGACY_SPECS, ...specs }; // formato heredado: solo espejo, sin grupos
    return project;
  };
  const offline = { ...store.getState().syncSettings, currentUser: null, authToken: null, autoSyncEnabled: false };
  const load = (...projects: ProjectSimulation[]) => store.setState({ projects, activeProjectId: projects[0].id, syncSettings: offline });
  const active = () => store.getState().projects.find((p) => p.id === store.getState().activeProjectId)!;
  const specsOf = () => active().specs;
  const updateSpecs = (patch: Partial<LegacyProjectSpecs>) => store.getState().updateSpecs(patch);
  const item = (over: Partial<SolarEquipmentItem> & Pick<SolarEquipmentItem, 'id' | 'type' | 'displayName'>): SolarEquipmentItem => ({ brand: 'Marca', modelSeries: 'S', createdAt: '2026-01-01', updatedAt: '2026-01-01', ...over } as SolarEquipmentItem);
  const sp = (id: string, name: string, priceUSD: number) => ({ id, supplierName: name, priceUSD, updatedAt: '2026-10-01' });
  const panelCatalog = item({ id: 'p-600', type: 'panel', displayName: 'Panel 600 W', powerW: 600, efficiencyPct: 22, supplierPrices: [sp('s1', 'Alfa', 88), sp('s2', 'Beta', 80)] });
  const inverterCatalog = item({ id: 'i-5', type: 'inverter', displayName: 'Inversor 5 kW', powerKW: 5, supplierPrices: [sp('s3', 'Alfa', 1400)] });
  const batteryCatalog = item({ id: 'b-10', type: 'battery', displayName: 'Batería 10', capacityKWh: 10, dodPct: 90, batteryEfficiencyPct: 96, supplierPrices: [sp('s4', 'Alfa', 1700)] });
  const catalog = [panelCatalog, inverterCatalog, batteryCatalog];
  // 1. Parches heredados (asistente, importaciones) llegan al grupo y no reescriben el espejo.
  {
    load(legacyProject('legacy-patch'));
    updateSpecs({ panelCount: 44, panelBrandModel: 'Canadian 615', batteryDOD: 75 });
    const specs = specsOf();
    assert.deepEqual(mirror(specs), [], 'un parche con campos heredados no deja espejo');
    assert.equal(specs.panels![0].count, 44);
    assert.equal(specs.panels![0].brandModel, 'Canadian 615');
    assert.equal(specs.batteries![0].dodPct, 75, 'DOD de batería solo por grupo');
    assert.equal(specs.inverters![0].count, 2, 'los demás tipos se migran con sus valores');
    assert.equal(specs.autoCalculatePanels, false, 'cambiar la cantidad apaga el cálculo automático');
  }
  // 2. Dock: acciones de grupo (cantidad, selección del catálogo, precio) no dejan espejo y apagan el cálculo automático.
  {
    load(legacyProject('dock-actions', { autoCalculatePanels: true }));
    const actions = () => createGroupActions('panel', specsOf(), catalog, updateSpecs);
    actions().setCount(0, 52);
    assert.deepEqual(mirror(specsOf()), []);
    assert.equal(readEquipment(specsOf()).panels[0].count, 52);
    assert.equal(specsOf().autoCalculatePanels, false, 'editar la cantidad de paneles desde el dock apaga el cálculo automático');
    // El catálogo del store es el de la selección: con otro catálogo el proveedor elegido quedaría huérfano y se soltaría.
    const savedCatalog = store.getState().equipmentCatalog;
    store.setState({ equipmentCatalog: catalog });
    updateSpecs(buildCatalogSelectionUpdate(specsOf(), 'panel', panelCatalog));
    let panel = specsOf().panels![0];
    assert.deepEqual(mirror(specsOf()), [], 'seleccionar del catálogo no escribe el espejo');
    assert.equal(panel.brandModel, 'Panel 600 W');
    assert.equal(panel.powerW, 600);
    assert.equal(panel.catalogItemId, 'p-600');
    assert.equal(specsOf().panelEfficiency, 22, 'parámetros de sistema se conservan');
    updateSpecs({ ...buildCatalogSelectionUpdate({ ...specsOf(), autoSupplierPricing: true }, 'panel', panelCatalog), autoSupplierPricing: true });
    panel = specsOf().panels![0];
    assert.equal(panel.unitPriceUSD, 80, 'precio automático: el proveedor más barato');
    assert.equal(panel.selectedSupplierInfo?.supplierName, 'Beta');
    assert.deepEqual(mirror(specsOf()), []);
    createGroupActions('battery', specsOf(), catalog, updateSpecs).select(0, batteryCatalog);
    assert.deepEqual(mirror(specsOf()), []);
    assert.equal(specsOf().batteries![0].dodPct, 90);
    assert.equal(specsOf().batteries![0].efficiencyPct, 96);
    store.setState({ equipmentCatalog: savedCatalog });
  }
  // 3. Precio de proveedor aplicado al proyecto.
  {
    load(legacyProject('supplier-price'));
    store.getState().applySupplierPriceToProject('panel', sp('s2', 'Beta', 80), panelCatalog);
    let specs = specsOf();
    assert.deepEqual(mirror(specs), [], 'precio de proveedor de panel');
    assert.equal(specs.panels![0].unitPriceUSD, 80);
    assert.equal(specs.panels![0].selectedSupplierInfo?.supplierPriceId, 's2');
    assert.equal(specs.panels![0].brandModel, 'Panel 600 W');
    assert.equal(specs.panels![0].powerW, 600);
    store.getState().applySupplierPriceToProject('inverter', sp('s3', 'Alfa', 1400), inverterCatalog);
    store.getState().applySupplierPriceToProject('battery', sp('s4', 'Alfa', 1700), batteryCatalog);
    specs = specsOf();
    assert.deepEqual(mirror(specs), []);
    assert.equal(specs.inverters![0].unitPriceUSD, 1400);
    assert.equal(specs.inverters![0].powerKW, 5);
    assert.equal(specs.batteries![0].unitPriceUSD, 1700);
    assert.equal(specs.batteries![0].capacityKWh, 10);
    assert.equal(specs.batteries![0].dodPct, 90);
    assert.equal(specs.hasBattery, true);
    // Sin equipo del catálogo: solo precio y proveedor del primer grupo.
    load(legacyProject('supplier-price-bare'));
    store.getState().applySupplierPriceToProject('inverter', sp('sx', 'Zeta', 2100));
    assert.deepEqual(mirror(specsOf()), []);
    assert.equal(specsOf().inverters![0].unitPriceUSD, 2100);
    assert.equal(specsOf().inverters![0].selectedSupplierInfo?.supplierName, 'Zeta');
    assert.equal(specsOf().inverters![0].powerKW, 8, 'sin catálogo no se toca la potencia');
  }
  // 4. Cambiar el modelo principal a mano suelta al proveedor que no lo cotiza (sobre el grupo).
  {
    load(legacyProject('supplier-cleanup'));
    store.getState().applySupplierPriceToProject('panel', sp('s2', 'Beta', 80), panelCatalog);
    store.setState({ equipmentCatalog: catalog });
    const index = 0;
    updateSpecs({ panels: specsOf().panels!.map((group, i) => (i === index ? { ...group, brandModel: 'Otro modelo' } : group)) });
    assert.equal(specsOf().panels![0].selectedSupplierInfo, undefined, 'el proveedor que no cotiza el nuevo modelo se quita del grupo');
    assert.deepEqual(mirror(specsOf()), []);
  }
  // 5. Activar la batería de un proyecto heredado crea el grupo y no deja espejo.
  {
    load(legacyProject('battery-toggle', { hasBattery: false, batteryCount: 0, batteryUnitPriceUSD: 1685 }));
    updateSpecs({ hasBattery: true });
    assert.deepEqual(mirror(specsOf()), []);
    assert.equal(specsOf().batteries![0].count, 1, 'una batería activa lleva al menos una unidad');
    assert.equal(specsOf().batteries![0].unitPriceUSD, 1685);
  }
  // 6. Proyecto nuevo.
  {
    load(legacyProject('base'));
    store.getState().createNewProject({ name: 'Nuevo sin espejo' });
    const created = store.getState().projects.find((p) => p.client.name === 'Nuevo sin espejo')!;
    assert.deepEqual(mirror(created.specs), [], 'un proyecto nuevo nace solo con grupos');
    assert.ok(created.specs.panels?.length && created.specs.inverters?.length);
  }
  // 7. Importación: un archivo heredado (con espejo) y uno nuevo quedan solo con grupos, con los mismos números.
  {
    const legacyFile = legacyProject('import-legacy');
    const modernFile = { ...legacyProject('import-modern'), specs: { ...migrateLegacySpecs(legacyProject('x').specs), panelCount: 99 } as LegacyProjectSpecs };
    load(legacyProject('base'));
    const result = store.getState().importProjectsFromJSON({ projects: [legacyFile, modernFile] });
    assert.equal(result.success, true);
    for (const id of ['import-legacy', 'import-modern']) {
      const imported = store.getState().projects.find((p) => p.id === id);
      assert.ok(imported, `${id}: importado`);
      assert.deepEqual(mirror(imported!.specs), [], `${id}: sin espejo`);
      assert.ok(imported!.specs.panels?.length);
    }
    const imported = store.getState().projects.find((p) => p.id === 'import-legacy')!;
    const run = (specs: LegacyProjectSpecs) => calculateFinancialSummary(imported.client.province, specs, imported.rates, imported.financials, imported.monthlyConsumption);
    assert.equal(run(imported.specs).systemCapacityKWp, 23.56, 'importar no cambia los kWp del caso de referencia');
  }
  // 8. Restaurar una versión (y deshacer) migra los datos heredados de la versión.
  {
    load(legacyProject('restore'));
    const base = active();
    store.getState().createSnapshot('restore', 'Heredada', '', 'manual');
    const snapshot = store.getState().snapshotsByProject['restore'][0];
    assert.ok(mirror(snapshot.data.specs).length > 0, 'la versión guardada antes de migrar trae espejo');
    assert.equal(snapshot.panelCount, 38, 'el resumen de la versión cuenta los paneles de los grupos');
    updateSpecs({ panels: [{ id: 'solo', brandModel: 'Otro', powerW: 500, count: 3, unitPriceUSD: 10 }] });
    assert.equal(store.getState().restoreSnapshot('restore', snapshot.id), true);
    const restored = specsOf();
    assert.deepEqual(mirror(restored), [], 'restaurar una versión deja solo grupos');
    assert.equal(readEquipment(restored).panels[0].count, 38);
    assert.deepEqual(restored, migrateLegacySpecs(base.specs), 'lo restaurado equivale a la propuesta migrada');
  }
  // 9. Rehidratación local: migra una vez, es idempotente y no cambia los resultados.
  {
    const projects = [legacyProject('hydrate-a'), legacyProject('hydrate-b', { hasBattery: false })];
    const before = projects.map((p) => calculateFinancialSummary(p.client.province, p.specs, p.rates, p.financials, p.monthlyConsumption));
    const persisted = { ...store.getState(), projects: projects.map((p) => structuredClone(p)) };
    hydrateSimulationStore(persisted);
    persisted.projects.forEach((p, i) => {
      assert.deepEqual(mirror(p.specs), [], `${p.id}: hidratación sin espejo`);
      assert.deepEqual(calculateFinancialSummary(p.client.province, p.specs, p.rates, p.financials, p.monthlyConsumption), before[i], `${p.id}: mismos resultados`);
    });
    const first = persisted.projects.map((p) => p.specs);
    hydrateSimulationStore(persisted);
    persisted.projects.forEach((p, i) => assert.equal(p.specs, first[i], `${p.id}: idempotente (misma referencia)`));
    assert.equal(persisted.projects[1].specs.hasBattery, false);
    assert.ok(persisted.projects[1].specs.batteries?.length, 'la batería apagada conserva sus datos en un grupo oculto');
  }
  // 10. Sincronización y conflictos: se comparan los equipos por el módulo.
  {
    const legacy = legacyProject('diff');
    const migrated = { ...legacy, specs: migrateLegacySpecs(legacy.specs) };
    assert.deepEqual(projectDifferences(legacy, migrated), [], 'espejo y grupos equivalentes no son un conflicto');
    const edited = { ...migrated, specs: { ...migrated.specs, panels: [{ ...migrated.specs.panels![0], count: 40 }] } };
    const diffs = projectDifferences(legacy, edited);
    assert.equal(diffs.length, 1);
    assert.equal(diffs[0].section, 'Equipos');
    assert.match(diffs[0].field, /módulos/i, 'la etiqueta describe el grupo, no un campo suelto');
    assert.equal(diffs[0].oldValue, 38);
    assert.equal(diffs[0].newValue, 40);
  }
  // 11. Historial de versiones: la comparación muestra cambios de grupos.
  {
    const legacy = legacyProject('history');
    const migrated = { ...legacy, specs: migrateLegacySpecs(legacy.specs) };
    const snap = (data: ProjectSimulation, n: number) => ({ id: `s${n}`, projectId: 'history', versionNumber: n, label: `v${n}`, type: 'manual' as const, authorName: 'x', createdAt: '', systemCapacityKWp: 0, netInvestmentUSD: 0, panelCount: 0, data });
    const second = { ...migrated, specs: { ...migrated.specs, panels: [...migrated.specs.panels!, { id: 'p2', brandModel: 'Panel extra', powerW: 700, count: 5, unitPriceUSD: 120 }] } };
    assert.deepEqual(store.getState().compareSnapshots(snap(legacy, 1), snap(migrated, 2)), [], 'migrar no es un cambio');
    const diffs = store.getState().compareSnapshots(snap(migrated, 2), snap(second, 3));
    const fields = diffs.map((d) => d.field);
    assert.ok(fields.includes('Cantidad de Paneles'), 'cantidad total de paneles');
    assert.ok(fields.includes('Potencia de Panel'), 'potencia DC');
    const count = diffs.find((d) => d.field === 'Cantidad de Paneles')!;
    assert.equal(count.oldValue, 38);
    assert.equal(count.newValue, 43);
  }
});

await section('EquipmentTypeParity', async () => {
  // `shared/equipment` declara sus propios tipos para que la API (NodeNext) lo compile sin importar el renderer.
  // Estas comprobaciones son de tipos: si los dos lados divergen, `npm run lint` deja de compilar.
  type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
  const parity = {
    panel: true as Same<PanelItemSpec, SharedPanel>,
    inverter: true as Same<InverterItemSpec, SharedInverter>,
    battery: true as Same<BatteryItemSpec, SharedBattery>,
    // El renderer pasa sus SystemSpecs completas y recibe el mismo tipo.
    specs: true as SystemSpecs extends EquipmentSpecs ? true : false,
    // Los datos viejos (con espejo) también son propuestas válidas para leer y migrar.
    legacySpecs: true as LegacyProjectSpecs extends LegacySystemSpecs ? true : false,
    // Oleada 5: `SystemSpecs` ya no declara ningún campo del espejo heredado; si alguien lo vuelve a añadir, `npm run lint` falla aquí.
    noMirrorInSystemSpecs: true as [Extract<keyof SystemSpecs, keyof LegacyEquipmentFields>] extends [never] ? true : false,
  };
  const mirror = { isDetailed: false } as SystemSpecs;
  const migrated: SystemSpecs = migrateLegacySpecs(mirror);
  assert.deepEqual(Object.values(parity), [true, true, true, true, true, true]);
  assert.equal(migrated.isDetailed, false, 'el genérico conserva el tipo de entrada');
});

await section('ProposalDeviceMedia', async () => {
  // Resumen de la propuesta: cada equipo muestra su miniatura del catálogo y, con ficha, un acceso a ella.
  registerHooks({ load: (url, context, next) => url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : next(url, context) });
  const { proposalDeviceMedia, proposalDevices } = await import('../components/hub/proposalSummaryData');
  const item = (id: string, type: SolarEquipmentItem['type'], displayName: string, extra: Partial<SolarEquipmentItem> = {}): SolarEquipmentItem => ({
    id, type, displayName, brand: 'QA', modelSeries: 'Serie QA', createdAt: '2026-10-21', updatedAt: '2026-10-21', ...extra,
  });
  const catalog: SolarEquipmentItem[] = [
    item('cat-panel', 'panel', 'JA Solar 610 W', { powerW: 610, imageAssetIds: ['img-panel', 'img-panel-2'], imageNames: ['frente.png', 'perfil.png'], datasheetAssetId: 'ds-panel', datasheetName: 'ja.pdf' }),
    item('cat-inv', 'inverter', 'Deye 12K', { powerKW: 12, datasheetAssetId: 'ds-inv' }),
    item('cat-bat', 'battery', 'Dyness 5 kWh', { capacityKWh: 5, imageAssetIds: ['', 'img-bat'] }),
    item('cat-plain', 'battery', 'Pylontech 3.5', { capacityKWh: 3.5, datasheetUrl: 'https://example.com/ficha.pdf' }),
  ];
  // Imagen y ficha: miniatura de la foto y acceso a la ficha.
  const panel = proposalDeviceMedia({ id: 'g1', catalogItemId: 'cat-panel', brandModel: 'JA Solar 610 W' }, 'panel', catalog);
  assert.equal(panel.thumbnail, 'image');
  assert.equal(panel.datasheet, true);
  assert.equal(panel.item.displayName, 'JA Solar 610 W');
  assert.deepEqual(panel.item.imageAssetIds, ['img-panel', 'img-panel-2']);
  // Solo ficha: la miniatura es su primera página (como en el catálogo) y hay acceso a la ficha.
  const inverter = proposalDeviceMedia({ id: 'g2', catalogItemId: 'cat-inv', brandModel: 'Deye 12K' }, 'inverter', catalog);
  assert.deepEqual([inverter.thumbnail, inverter.datasheet], ['datasheet', true]);
  // Solo imágenes (la primera vacía se salta): miniatura sin ficha.
  const battery = proposalDeviceMedia({ id: 'g3', catalogItemId: 'cat-bat', brandModel: 'Dyness 5 kWh' }, 'battery', catalog);
  assert.deepEqual([battery.thumbnail, battery.datasheet], ['image', false]);
  // Sin archivos del servidor (un enlace externo no se descarga para una miniatura): icono del tipo y sin ficha.
  assert.deepEqual((({ thumbnail, datasheet }) => [thumbnail, datasheet])(proposalDeviceMedia({ id: 'g4', catalogItemId: 'cat-plain' }, 'battery', catalog)), ['icon', false]);
  // Por nombre exacto único (resolveGroupCatalogItem) también se resuelve; un modelo reescrito a mano no.
  assert.equal(proposalDeviceMedia({ id: 'x', brandModel: 'Deye 12K' }, 'inverter', catalog).thumbnail, 'datasheet');
  const manual = proposalDeviceMedia({ id: 'x', catalogItemId: 'cat-inv', manualModel: true, brandModel: 'Deye 12K modificado' }, 'inverter', catalog);
  assert.deepEqual([manual.thumbnail, manual.datasheet, manual.item.displayName, manual.item.type], ['icon', false, 'Deye 12K modificado', 'inverter']);
  // Catálogo sin cargar (vacío) o tipo distinto: icono neutro del tipo, nunca un error.
  const unloaded = proposalDeviceMedia({ id: 'g1', catalogItemId: 'cat-panel', brandModel: 'JA Solar 610 W' }, 'panel', []);
  assert.deepEqual([unloaded.thumbnail, unloaded.datasheet, unloaded.item.imageAssetIds, unloaded.item.datasheetAssetId], ['icon', false, undefined, undefined]);
  assert.equal(proposalDeviceMedia({ id: 'g1', catalogItemId: 'cat-panel' }, 'battery', catalog).thumbnail, 'icon');

  // proposalDevices lleva la media de cada grupo en uso; sin catálogo (visor de cotización) todo es icono.
  const specs = migrateLegacySpecs(BENCHMARK_PROJECT.specs);
  const project = { ...BENCHMARK_PROJECT, specs: { ...specs,
    panels: [{ ...specs.panels![0], catalogItemId: 'cat-panel', brandModel: 'JA Solar 610 W' }],
    inverters: [{ ...specs.inverters![0], catalogItemId: 'cat-inv', brandModel: 'Deye 12K' }],
    hasBattery: true, batteries: [{ id: 'b1', brandModel: 'Batería sin catálogo', count: 2, capacityKWh: 16 }] } } as ProjectSimulation;
  const devices = proposalDevices(project, catalog);
  assert.deepEqual(devices.map((d) => [d.kind, d.media.thumbnail, d.media.datasheet]), [['Panel', 'image', true], ['Inversor', 'datasheet', true], ['Batería', 'icon', false]]);
  assert.ok(proposalDevices(project).every((d) => d.media.thumbnail === 'icon' && !d.media.datasheet));

  // Celda «Equipo / modelo»: miniatura a la izquierda del nombre, acceso «Ficha» solo con ficha, sin romper sin catálogo.
  const { ProposalDeviceCell } = await import('../components/hub/components/ProposalDeviceCell');
  const cell = (index: number) => renderToStaticMarkup(React.createElement('table', null, React.createElement('tbody', null, React.createElement('tr', null,
    React.createElement(ProposalDeviceCell, { device: devices[index] })))));
  const panelCell = cell(0);
  assert.match(panelCell, /class="summary-device"/);
  assert.match(panelCell, /data-preview-status=[\s\S]*JA Solar 610 W/, 'miniatura antes del nombre');
  assert.match(panelCell, /aria-label="Ver imágenes y ficha técnica de JA Solar 610 W"/);
  assert.match(panelCell, /aria-label="Abrir la ficha técnica de JA Solar 610 W"[^>]*>[\s\S]*Ficha/);
  assert.match(panelCell, /data-device-media="image"/);
  const batteryCell = cell(2);
  assert.match(batteryCell, /data-device-media="icon"/);
  assert.match(batteryCell, /data-preview-status="none"/);
  assert.doesNotMatch(batteryCell, /Ver imágenes y ficha técnica|Abrir la ficha técnica/, 'sin multimedia: icono neutro, sin botones');
  assert.match(batteryCell, /Batería sin catálogo/);
  // La regla `.project-summary td span` (texto secundario en bloque) no puede deformar la miniatura.
  const summaryCss = readFileSync(new URL('../components/hub/project-summary.css', import.meta.url), 'utf8');
  assert.match(summaryCss, /\.project-summary td \.summary-device-thumb \{[^}]*display: flex;[^}]*margin-top: 0;/);
  // El resumen pasa el catálogo del store y usa la celda.
  const hub = readFileSync(new URL('../components/hub/ProjectHubView.tsx', import.meta.url), 'utf8');
  assert.match(hub, /proposalDevices\(project, equipmentCatalog\)/);
  assert.match(hub, /<ProposalDeviceCell device=\{device\} \/>/);
});

finish();
