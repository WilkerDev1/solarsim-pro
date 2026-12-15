// Suite consolidada «Suppliers». Cada sección es una suite original (su nombre) con todas sus comprobaciones; el kit
// restaura store, fetch y localStorage entre secciones.
import { isolateStore, section, suite } from './support/testKitB';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { DEFAULT_EQUIPMENT_CATALOG } from '../data/defaultEquipmentCatalog';
import { executeAgentTool } from '../features/agentTools/registry';
import { assistantOwner } from '../features/assistant/tools';
import { serializeSimulationStore } from '../store/persistence/serializeSimulationStore';
import { DEFAULT_AGENT_POLICY } from '../store/slices/agentSlice';
import { acceptGenericSuggestion, genericSuggestionFor } from '../store/slices/equipmentPriceSlice';
import { useSimulationStore as store } from '../store/useSimulationStore';
import type { EquipmentSupplierPrice, SolarEquipmentItem } from '../types/equipment';
import { planSupplierOfferUpdates } from '../utils/supplierOfferUpdates';

const done = suite('Suppliers');
isolateStore(store);

// Vista Proveedores del catálogo (rediseño A): cabecera con «Agregar oferta» e «Importar lista de precios», tabla
// Equipo · Disponibilidad · Precio · Actualizada, precio como texto-botón con edición rápida que conserva la moneda
// (RD$ se edita en RD$ con la tasa implícita), motivo de solo lectura en un ⓘ y las reglas del ADR 0006: la sugerencia
// de precio genérico solo tras guardar UNA oferta, nunca en lote.
await section('SupplierManagerView', async () => {
  registerHooks({ load: (url, context, next) => (url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : next(url, context)) });
  const { useSimulationStore: store } = await import('../store/useSimulationStore');
  const { DEFAULT_AGENT_POLICY } = await import('../store/slices/agentSlice');
  const { draftFromOffer } = await import('../features/equipmentPrices/offerForm');
  const { formatOfferPrice, quickPriceResult } = await import('../components/common/suppliers/SupplierOfferRow');
  const { SupplierManagerSection, supplierRemovalText, commitOfferEdit, applyOfferStock, addSupplierOffer, offerLockReason } = await import('../components/common/SupplierManagerSection');
  const serverUrl = 'https://suppliers-view.invalid';
  const ana = { id: 'ana', name: 'Ana', email: 'ana@example.invalid', role: 'EDITOR' as 'EDITOR' | 'LECTOR', organizationId: 'org-a' };
  const offer = (id: string, supplierName: string, priceUSD: number, extra: Partial<EquipmentSupplierPrice> = {}): EquipmentSupplierPrice =>
    ({ id, supplierName, priceUSD, currency: 'USD', stockStatus: 'in_stock', updatedAt: '2026-10-01T00:00:00.000Z', source: 'manual', ...extra });
  const equipment = (id: string, type: SolarEquipmentItem['type'], displayName: string, supplierPrices: EquipmentSupplierPrice[], organizationId = 'org-a'): SolarEquipmentItem => ({
    id, type, brand: 'QA', modelSeries: id, displayName, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
    organizationId, syncServerUrl: serverUrl, version: 1, baseVersion: 1, supplierPrices,
  });
  const peso = offer('sp-peso', 'Dist QA', 96.67, { currency: 'DOP', priceDOP: 5800, stockStatus: 'on_order', sku: 'EP-1', notes: 'Pallet', source: 'ai_scan' });
  const catalog = () => [
    equipment('eq-panel', 'panel', 'Panel QA 600', [offer('sp-panel', 'Dist QA', 520), offer('sp-otro', 'Otro proveedor', 500)]),
    equipment('eq-bat', 'battery', 'Batería QA 16', [peso]),
    equipment('eq-ajeno', 'inverter', 'Inversor ajeno', [offer('sp-ajeno', 'Dist QA', 900, { stockStatus: 'consult' })], 'org-b'),
    equipment('eq-libre', 'inverter', 'Inversor libre', []),
  ];
  function reset(role: 'EDITOR' | 'LECTOR' = 'EDITOR') {
    store.getState().setSyncSettings({ serverUrl, authToken: 'synthetic', currentUser: { ...ana, role }, autoSyncEnabled: false });
    store.setState({ equipmentCatalog: catalog(), equipmentChanges: {}, equipmentDeletionQueue: [], equipmentConflicts: {}, deletedEquipmentIds: [], genericPrices: {}, pricePending: { observations: [], voids: [] }, agentActivity: [], pendingAgentActions: [], agentPolicy: DEFAULT_AGENT_POLICY });
  }
  const render = (isDark = false) => {
    // Server rendering reads the store's initial snapshot; seed it with the live state.
    Object.assign(store.getInitialState(), store.getState());
    return renderToStaticMarkup(React.createElement(SupplierManagerSection, { isDark }));
  };
  const latest = (equipmentId: string, offerId: string) =>
    store.getState().equipmentCatalog.find((item) => item.id === equipmentId)?.supplierPrices?.find((price) => price.id === offerId);
  const rate = 60.5;
  // --- Formato del precio (el mismo en todas las pantallas): US$ con dos decimales; RD$ con su equivalente. -----------------
  assert.equal(formatOfferPrice(offer('a', 'X', 520)), 'US$ 520.00');
  assert.equal(formatOfferPrice(offer('a', 'X', 96.5)), 'US$ 96.50');
  assert.equal(formatOfferPrice(offer('a', 'X', 1450)), 'US$ 1,450.00');
  assert.equal(formatOfferPrice(peso), 'RD$ 5,800.00 ≈ US$ 96.67');
  // --- Edición rápida: Enter guarda en la moneda de la oferta; sin cambio no hay guardado; precio inválido no pasa. ---
  const now = '2026-12-03T12:00:00.000Z';
  assert.deepEqual(quickPriceResult(offer('a', 'X', 520), '520', rate, now), { ok: true, changed: false });
  assert.deepEqual(quickPriceResult(offer('a', 'X', 520), ' 520.00 ', rate, now), { ok: true, changed: false }, 'mismo importe, aunque se escriba distinto');
  for (const bad of ['', '0', '-3', 'abc'])
    assert.deepEqual(quickPriceResult(offer('a', 'X', 520), bad, rate, now), { ok: false, error: 'Escribe un precio mayor que cero.' }, bad);
  const usdEdit = quickPriceResult(offer('a', 'X', 520, { sku: 'S', source: 'ai_scan' }), '530', rate, now);
  assert.ok(usdEdit.ok && usdEdit.changed);
  assert.equal(usdEdit.offer.priceUSD, 530);
  assert.equal(usdEdit.offer.currency, 'USD');
  assert.equal(usdEdit.offer.sku, 'S', 'conserva lo que no se edita');
  assert.equal(usdEdit.offer.source, 'manual', 'un precio cambiado a mano pasa a manual');
  assert.equal(usdEdit.offer.updatedAt, now);
  assert.equal(draftFromOffer(peso, rate).amount, '5800', 'una oferta en RD$ se abre en RD$');
  const dopEdit = quickPriceResult(peso, '6000', rate, now);
  assert.ok(dopEdit.ok && dopEdit.changed);
  assert.equal(dopEdit.offer.currency, 'DOP', 'la oferta en RD$ sigue en RD$');
  assert.equal(dopEdit.offer.priceDOP, 6000);
  assert.equal(dopEdit.offer.priceUSD, Math.round((6000 / 60) * 100) / 100, 'usa la tasa implícita (5800 / 96.67 ≈ 60), no la de Ajustes');
  assert.equal(dopEdit.offer.notes, 'Pallet');
  assert.deepEqual(quickPriceResult(peso, '5800', rate, now), { ok: true, changed: false }, 'RD$ sin cambio no recalcula el US$');
  const withSeparator = quickPriceResult(peso, '6,000', rate, now);
  assert.ok(withSeparator.ok && withSeparator.changed && withSeparator.offer.priceDOP === 6000, 'acepta el separador de miles');
  // --- Texto del diálogo de eliminar proveedor: cuántas ofertas y equipos. ------------------------------------------
  assert.equal(supplierRemovalText(1, 1), 'Se eliminará 1 oferta de 1 equipo.');
  assert.equal(supplierRemovalText(3, 3), 'Se eliminarán 3 ofertas de 3 equipos.');
  const originalFetch = globalThis.fetch;
  const initial = store.getState();
  globalThis.fetch = async () => { throw new Error('Real network forbidden'); };
  try {
    // --- Vista con permiso de escritura. ----------------------------------------------------------------------------
    reset();
    const html = render();
    assert.match(html, /class="suppliers-workspace" data-theme="light"/);
    assert.match(html, /<h5[^>]*>Dist QA<\/h5>/, 'el primer proveedor por orden alfabético está activo');
    assert.match(html, /3 equipos · 1 en stock/);
    assert.match(html, />Agregar oferta</);
    assert.ok(!/Añadir oferta/.test(html), 'verbo único: Agregar');
    assert.match(html, />Importar lista de precios</);
    assert.match(html, />Renombrar</);
    assert.match(html, />Eliminar proveedor</);
    assert.match(html, />Nuevo proveedor</);
    const head = html.slice(html.indexOf('<thead'), html.indexOf('</thead>'));
    for (const label of ['Equipo', 'Disponibilidad', 'Precio', 'Actualizada']) assert.match(head, new RegExp(`>${label}<`), label);
    assert.ok(!/Precio \/ ud\. \(USD\)/.test(head));
    const body = html.slice(html.indexOf('<tbody'), html.indexOf('</tbody>'));
    assert.match(body, /<button[^>]*aria-label="Editar precio de Panel QA 600[^"]*"[^>]*>US\$ 520\.00</, 'el precio es un texto-botón');
    assert.match(body, />RD\$ 5,800\.00 ≈ US\$ 96\.67</);
    assert.ok(!/type="number"/.test(body), 'sin inputs de precio siempre visibles');
    assert.ok(!/Guardar oferta de|Descartar cambios de/.test(body), 'sin ✓/✕ diminutos por fila');
    assert.match(body, />Editar</);
    assert.match(body, /aria-label="Eliminar oferta de Panel QA 600"/);
    assert.match(body, /aria-label="Disponibilidad de Batería QA 16"/);
    // La fila de otra organización: deshabilitada y con el motivo concreto en un ⓘ.
    const foreign = body.slice(body.indexOf('Inversor ajeno'));
    assert.match(foreign, /Este equipo es de otra organización: solo lectura\./);
    assert.match(foreign, /aria-label="Solo lectura: Inversor ajeno"/);
    assert.match(render(true), /class="suppliers-workspace" data-theme="dark"/);
    // --- LECTOR: botones deshabilitados y el motivo en un ⓘ, sin caja de color. -------------------------------------
    reset('LECTOR');
    const reader = render();
    assert.match(reader, /<button[^>]*disabled=""[^>]*>(<svg[\s\S]*?<\/svg>)?Agregar oferta</);
    assert.match(reader, /Tu rol es Lector: puedes consultar precios, no cambiarlos\./);
    assert.ok(!/class="supplier-feedback/.test(reader));
    assert.equal(offerLockReason(store.getState(), store.getState().equipmentCatalog[0]), 'Tu rol es Lector: puedes consultar precios, no cambiarlos.');
    assert.throws(() => commitOfferEdit({ equipmentId: 'eq-panel', offerId: 'sp-panel' }, latest('eq-panel', 'sp-panel')!, { ...latest('eq-panel', 'sp-panel')!, priceUSD: 1 }), /Lector/);
    assert.equal(latest('eq-panel', 'sp-panel')!.priceUSD, 520, 'un lector no guarda');
    // --- Guardar UNA oferta (edición rápida): conserva RD$ y ofrece el precio genérico (Regla 1). --------------------
    reset();
    assert.equal(offerLockReason(store.getState(), store.getState().equipmentCatalog[0]), null);
    const baseline = latest('eq-bat', 'sp-peso')!;
    const edited = quickPriceResult(baseline, '6000', rate, new Date().toISOString());
    assert.ok(edited.ok && edited.changed);
    const suggestion = commitOfferEdit({ equipmentId: 'eq-bat', offerId: 'sp-peso' }, baseline, edited.offer);
    const saved = latest('eq-bat', 'sp-peso')!;
    assert.equal(saved.currency, 'DOP');
    assert.equal(saved.priceDOP, 6000);
    assert.equal(saved.priceUSD, 100);
    assert.equal(store.getState().pricePending.observations.length, 1, 'el precio cambiado queda registrado');
    assert.ok(suggestion, 'una oferta guardada sugiere el precio genérico');
    assert.equal(suggestion!.equipmentId, 'eq-bat');
    assert.equal(suggestion!.priceUSD, 100);
    // Conflicto: la oferta cambió desde que se abrió la edición.
    assert.throws(() => commitOfferEdit({ equipmentId: 'eq-bat', offerId: 'sp-peso' }, baseline, edited.offer), /cambió mientras la editabas/);
    // Otra organización: no se guarda.
    const ajeno = latest('eq-ajeno', 'sp-ajeno')!;
    assert.throws(() => commitOfferEdit({ equipmentId: 'eq-ajeno', offerId: 'sp-ajeno' }, ajeno, { ...ajeno, priceUSD: 1 }), /otra organización/);
    // --- Disponibilidad en lote: planSupplierOfferUpdates, conserva RD$ y no registra precio ni sugiere. ------------
    reset();
    applyOfferStock([{ equipmentId: 'eq-panel', offerId: 'sp-panel' }, { equipmentId: 'eq-bat', offerId: 'sp-peso' }], 'out_of_stock');
    assert.equal(latest('eq-panel', 'sp-panel')!.stockStatus, 'out_of_stock');
    assert.equal(latest('eq-bat', 'sp-peso')!.stockStatus, 'out_of_stock');
    assert.equal(latest('eq-bat', 'sp-peso')!.priceDOP, 5800, 'cambiar disponibilidad no toca la moneda');
    assert.equal(store.getState().pricePending.observations.length, 0);
    assert.throws(() => applyOfferStock([{ equipmentId: 'eq-ajeno', offerId: 'sp-ajeno' }], 'in_stock'), /otra organización/);
    assert.throws(() => applyOfferStock([], 'in_stock'));
    // --- Agregar oferta: el proveedor es el del panel; en RD$ guarda RD$ y US$; proveedor repetido no. ---------------
    reset();
    const draft = { ...draftFromOffer(undefined, rate), supplierName: 'Dist QA', currency: 'DOP' as const, amount: '12100', rate: '60.5', sku: ' INV-9 ' };
    const added = addSupplierOffer('eq-libre', draft);
    const created = store.getState().equipmentCatalog.find((item) => item.id === 'eq-libre')!.supplierPrices![0];
    assert.equal(created.supplierName, 'Dist QA');
    assert.equal(created.currency, 'DOP');
    assert.equal(created.priceDOP, 12100);
    assert.equal(created.priceUSD, 200);
    assert.equal(created.sku, 'INV-9');
    assert.equal(created.source, 'manual');
    assert.match(created.id, /^sp-/);
    assert.ok(added, 'una oferta nueva sugiere el precio genérico');
    assert.throws(() => addSupplierOffer('eq-panel', { ...draft, supplierName: 'dist qa' }), /ya tiene una oferta/);
    assert.throws(() => addSupplierOffer('', draft), /Elige el equipo/);
    assert.throws(() => addSupplierOffer('eq-libre', { ...draft, amount: '0', supplierName: 'Nuevo' }), /precio mayor que cero/);
  } finally {
    globalThis.fetch = originalFetch;
    store.setState(initial, true);
  }
});

// Regla 1 del ADR 0006 §4: las acciones explícitas del catálogo registran solo las ofertas nuevas o con precio
// distinto que de verdad quedaron guardadas; la herramienta de agente registra con fuente `agent` y su deshacer anula.
await section('SupplierOfferObservations', async () => {
  const serverUrl = 'https://offers.invalid';
  const ana = { id: 'ana', name: 'Ana', email: 'ana@example.invalid', role: 'EDITOR' as const, organizationId: 'org-a' };
  const offer = (id: string, supplierName: string, priceUSD: number, extra: Partial<EquipmentSupplierPrice> = {}): EquipmentSupplierPrice =>
    ({ id, supplierName, priceUSD, stockStatus: 'in_stock', updatedAt: '2026-10-01T00:00:00.000Z', ...extra });
  const panel = (id: string, supplierPrices: EquipmentSupplierPrice[] = [], organizationId = 'org-a'): SolarEquipmentItem => ({
    id, type: 'panel', brand: 'QA', modelSeries: id, displayName: `Panel ${id}`, powerW: 600, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
    organizationId, syncServerUrl: serverUrl, version: 1, baseVersion: 1, supplierPrices,
  });
  function reset(catalog: SolarEquipmentItem[], role: 'EDITOR' | 'LECTOR' = 'EDITOR') {
    store.getState().setSyncSettings({ serverUrl, authToken: 'synthetic', currentUser: { ...ana, role }, autoSyncEnabled: false });
    store.setState({ equipmentCatalog: catalog, equipmentChanges: {}, equipmentDeletionQueue: [], equipmentConflicts: {}, deletedEquipmentIds: [], genericPrices: {}, pricePending: { observations: [], voids: [] }, agentActivity: [], pendingAgentActions: [], agentPolicy: DEFAULT_AGENT_POLICY });
  }
  const observations = () => store.getState().pricePending.observations;
  const summary = () => observations().map((o) => `${o.equipmentId}:${o.supplierOfferId}:${o.priceUSD}:${o.source}`).sort();
  const originalFetch = globalThis.fetch;
  const initial = store.getState();
  globalThis.fetch = async () => { throw new Error('Real network forbidden'); };
  try {
    // addOrUpdateSupplierPrice: oferta nueva y precio cambiado registran; stock solo no.
    reset([panel('eq-1', [offer('sp-a', 'Prov A', 100)])]);
    const created = store.getState().addOrUpdateSupplierPrice('eq-1', { id: 'sp-b', supplierName: 'Prov B', priceUSD: 90, source: 'manual' });
    assert.deepEqual(summary(), ['eq-1:sp-b:90:supplier_offer']);
    assert.deepEqual(created, [observations()[0].id], 'returns the recorded observation ids');
    store.getState().addOrUpdateSupplierPrice('eq-1', { ...offer('sp-a', 'Prov A', 100), stockStatus: 'out_of_stock' });
    assert.equal(observations().length, 1, 'stock-only edits record nothing');
    store.getState().addOrUpdateSupplierPrice('eq-1', { ...offer('sp-a', 'Prov A', 105), currency: 'DOP', priceDOP: 6300 });
    const dop = observations().find((o) => o.supplierOfferId === 'sp-a')!;
    assert.equal(dop.priceUSD, 105);
    assert.equal(dop.originalCurrency, 'DOP');
    assert.equal(dop.originalPrice, 6300);
    assert.equal(dop.supplierName, 'Prov A');
    // batchUpdateSupplierPrices: exactamente las ofertas cambiadas.
    reset([panel('eq-1', [offer('sp-a', 'Prov A', 100)]), panel('eq-2', [offer('sp-c', 'Prov A', 50)])]);
    const ids = store.getState().batchUpdateSupplierPrices([
      { equipmentId: 'eq-1', supplierPrice: offer('sp-a', 'Prov A', 100, { stockStatus: 'consult' }) },
      { equipmentId: 'eq-2', supplierPrice: offer('sp-c', 'Prov A', 55, { source: 'ai_scan' }) },
    ]);
    assert.deepEqual(summary(), ['eq-2:sp-c:55:ai_scan']);
    assert.equal(ids.length, 1);
    // Renombrar o borrar un proveedor no registra nada.
    store.getState().renameSupplier('Prov A', 'Proveedor A');
    store.getState().deleteSupplier('Proveedor A');
    assert.equal(observations().length, 1, 'rename/delete record nothing');
    // updateEquipmentItem: solo ofertas con precio distinto; renombrar el equipo, nada.
    reset([panel('eq-1', [offer('sp-a', 'Prov A', 100), offer('sp-b', 'Prov B', 80)])]);
    store.getState().updateEquipmentItem('eq-1', { displayName: 'Nuevo nombre' });
    assert.equal(observations().length, 0, 'renaming the equipment records nothing');
    const editorIds = store.getState().updateEquipmentItem('eq-1', { supplierPrices: [offer('sp-a', 'Prov A', 100), offer('sp-b', 'Prov B', 70), offer('sp-n', 'Prov N', 75)] });
    assert.deepEqual(summary(), ['eq-1:sp-b:70:supplier_offer', 'eq-1:sp-n:75:supplier_offer']);
    assert.equal(editorIds.length, 2);
    // Rule 1 (editor): una sola sugerencia, la oferta más baja de las cambiadas.
    const suggestion = genericSuggestionFor(store.getState(), editorIds)!;
    assert.equal(suggestion.priceUSD, 70);
    assert.equal(suggestion.decision, 'assign');
    assert.equal(suggestion.equipmentId, 'eq-1');
    store.setState({ genericPrices: { 'eq-1': { priceUSD: 70, observedAt: '2026-10-01T00:00:00.000Z', observationId: 'po-00000000-0000-4000-8000-000000000001' } } });
    assert.equal(genericSuggestionFor(store.getState(), editorIds), null, 'same price as the generic: nothing to offer');
    store.setState({ genericPrices: { 'eq-1': { priceUSD: 60, observedAt: '2026-10-01T00:00:00.000Z', observationId: 'po-00000000-0000-4000-8000-000000000001' } } });
    const updating = genericSuggestionFor(store.getState(), editorIds)!;
    assert.deepEqual({ equipmentId: updating.equipmentId, priceUSD: updating.priceUSD, currentUSD: updating.currentUSD, decision: updating.decision }, { equipmentId: 'eq-1', priceUSD: 70, currentUSD: 60, decision: 'update' });
    // Restaurar sin registrar (deshacer de agente).
    store.getState().updateEquipmentItem('eq-1', { supplierPrices: [offer('sp-a', 'Prov A', 1)] }, { recordPrices: false });
    assert.equal(observations().length, 2, 'recordPrices: false records nothing');
    // Regla 1, aceptar: la procedencia se captura al guardar, así que aceptar después de que la cola se envió conserva el proveedor.
    reset([panel('eq-1', [offer('sp-a', 'Prov A', 100)])]);
    store.setState({ genericPrices: { 'eq-1': { priceUSD: 60, observedAt: '2026-10-01T00:00:00.000Z', observationId: 'po-00000000-0000-4000-8000-000000000001' } } });
    const acceptIds = store.getState().updateEquipmentItem('eq-1', { supplierPrices: [offer('sp-a', 'Prov A', 100), offer('sp-b', 'Prov B', 70, { currency: 'DOP', priceDOP: 4200 })] });
    const update = genericSuggestionFor(store.getState(), acceptIds)!;
    assert.equal(update.supplierName, 'Prov B');
    assert.equal(update.supplierOfferId, 'sp-b');
    store.setState({ pricePending: { observations: [], voids: [] } });
    const acceptedId = acceptGenericSuggestion(store.getState(), update)!;
    assert.ok(acceptedId, 'accepting queues a generic');
    const accepted = observations().find((o) => o.id === acceptedId)!;
    assert.equal(accepted.kind, 'generic');
    assert.equal(accepted.priceUSD, 70);
    assert.equal(accepted.source, 'supplier_offer');
    assert.equal(accepted.derivedFromId, update.observationId);
    assert.equal(accepted.supplierName, 'Prov B');
    assert.equal(accepted.supplierOfferId, 'sp-b');
    assert.equal(accepted.originalCurrency, 'DOP');
    assert.equal(accepted.originalPrice, 4200);
    // Una sugerencia de otro espacio de trabajo nunca se aplica en el actual.
    store.getState().setSyncSettings({ serverUrl, authToken: 'synthetic', currentUser: { ...ana, organizationId: 'org-b' }, autoSyncEnabled: false });
    store.setState({ equipmentCatalog: [panel('eq-1', [], 'org-b')] });
    assert.equal(acceptGenericSuggestion(store.getState(), update), null, 'a suggestion from another workspace is refused');
    assert.equal(observations().length, 0, 'and records nothing there');
    // addEquipmentItem / addEquipmentBatch: un equipo nuevo registra sus ofertas con precio > 0.
    reset([]);
    store.getState().addEquipmentItem(panel('eq-new', [offer('sp-1', 'P1', 10), offer('sp-0', 'P0', 0)]));
    assert.deepEqual(summary(), ['eq-new:sp-1:10:supplier_offer']);
    store.getState().addEquipmentBatch([panel('eq-b1', [offer('sp-2', 'P2', 20)]), panel('eq-b2')]);
    assert.deepEqual(summary(), ['eq-b1:sp-2:20:supplier_offer', 'eq-new:sp-1:10:supplier_offer']);
    // Escritura rechazada (equipo de otra organización): no registra nada.
    reset([panel('eq-foreign', [offer('sp-f', 'Prov F', 100)], 'org-b')]);
    store.getState().addOrUpdateSupplierPrice('eq-foreign', { id: 'sp-f', supplierName: 'Prov F', priceUSD: 1 });
    assert.equal(store.getState().equipmentCatalog[0].supplierPrices?.[0].priceUSD, 100, 'write rejected');
    assert.equal(observations().length, 0, 'a rejected write records nothing');
    store.getState().updateEquipmentItem('eq-foreign', { supplierPrices: [offer('sp-f', 'Prov F', 2)] });
    assert.equal(observations().length, 0);
    // LECTOR: el catálogo rechaza y no hay registro.
    reset([panel('eq-1', [offer('sp-a', 'Prov A', 100)])], 'LECTOR');
    store.getState().addOrUpdateSupplierPrice('eq-1', { id: 'sp-a', supplierName: 'Prov A', priceUSD: 1 });
    assert.equal(observations().length, 0);
    // Modo local: el catálogo cambia pero la función está apagada.
    store.getState().setSyncSettings({ serverUrl, authToken: null, currentUser: null, autoSyncEnabled: false });
    store.setState({ equipmentCatalog: [panel('eq-l', [offer('sp-l', 'L', 10)], undefined as unknown as string)], pricePending: { observations: [], voids: [] } });
    store.getState().addOrUpdateSupplierPrice('eq-l', { id: 'sp-l', supplierName: 'L', priceUSD: 12 });
    assert.equal(store.getState().equipmentCatalog[0].supplierPrices?.[0].priceUSD, 12);
    assert.equal(observations().length, 0, 'local mode records nothing');
    // Agente: update_supplier_price registra con fuente `agent`, avisa si difiere del genérico y su deshacer anula.
    reset([panel('eq-1', [offer('sp-a', 'Prov A', 100)])]);
    store.setState({ genericPrices: { 'eq-1': { priceUSD: 95, observedAt: '2026-10-01T00:00:00.000Z', observationId: 'po-00000000-0000-4000-8000-000000000002' } } });
    const ctx = { source: 'mcp' as const, owner: assistantOwner(), clientLabel: 'qa' };
    const queued = await executeAgentTool({ name: 'update_supplier_price', args: { equipmentId: 'eq-1', offerId: 'sp-a', priceUSD: 91 } }, ctx);
    assert.equal(queued.status, 'pending_confirmation');
    assert.equal(observations().length, 0, 'nothing recorded before confirmation');
    const confirmed = store.getState().confirmAgentAction(queued.actionId);
    assert.equal(confirmed.success, true);
    assert.deepEqual(summary(), ['eq-1:sp-a:91:agent']);
    const agentObservation = observations()[0].id;
    const entry = store.getState().agentActivity.find((a) => a.id === confirmed.activityId)!;
    assert.deepEqual(entry.undo?.priceObservationIds, [agentObservation]);
    // Bypass: aplica directo y el resultado dice que difiere del genérico.
    store.setState({ agentPolicy: { ...DEFAULT_AGENT_POLICY, external: { ...DEFAULT_AGENT_POLICY.external, guarded: 'allow' } } });
    const direct = await executeAgentTool({ name: 'update_supplier_price', args: { equipmentId: 'eq-1', offerId: 'sp-a', priceUSD: 93 } }, ctx);
    assert.equal(direct.status, 'applied', JSON.stringify(direct));
    assert.match(String((direct.data as { genericPrice?: string }).genericPrice), /difiere del precio genérico/);
    const stockOnly = await executeAgentTool({ name: 'update_supplier_price', args: { equipmentId: 'eq-1', offerId: 'sp-a', stockStatus: 'on_order' } }, ctx);
    assert.equal(stockOnly.status, 'applied');
    assert.equal(observations().length, 2, 'stock-only agent edit records nothing');
    assert.equal((stockOnly.data as { genericPrice?: string }).genericPrice, undefined);
    // Deshacer la última de precio: restaura la oferta sin registrar y anula su registro.
    const undoStock = store.getState().undoAgentActivity(stockOnly.activityId!);
    assert.equal(undoStock.success, true);
    const undo = store.getState().undoAgentActivity(direct.activityId!);
    assert.equal(undo.success, true, JSON.stringify(undo));
    assert.equal(store.getState().equipmentCatalog[0].supplierPrices?.[0].priceUSD, 91);
    assert.equal(observations().length, 2, 'undo does not record the restored price');
    const directObservation = observations().find((o) => o.priceUSD === 93)!.id;
    assert.ok(store.getState().pricePending.voids.some((v) => v.id === directObservation), 'undo voids the agent observation');
  } finally {
    globalThis.fetch = originalFetch;
    store.setState(initial, true);
  }
});

// Cambios en bloque de ofertas de proveedor: conservan las demás ofertas, el precio y su origen en DOP, CAS e intención
// sin conexión duradera; validan entradas y el permiso de lector.
await section('SupplierOfferUpdates', async () => {
  const offer = {
    id: 'offer-a', supplierName: 'Proveedor A', priceUSD: 100, currency: 'DOP' as const, priceDOP: 6000, sku: 'SKU-1', notes: 'Entrega local',
    source: 'ai_scan' as const, stockStatus: 'in_stock' as const, updatedAt: '2026-10-01',
  };
  const catalog = [0, 1, 2].map((index) => ({
    ...structuredClone(DEFAULT_EQUIPMENT_CATALOG[0]), id: `eq-${index}`, organizationId: 'qa-org', syncServerUrl: 'https://suppliers.invalid', version: 3, baseVersion: 3,
    supplierPrices: [{ ...offer, id: `offer-${index}` }, { ...offer, id: `other-${index}`, supplierName: 'Otro proveedor' }],
  }));
  const refs = [0, 1].map((index) => ({ equipmentId: `eq-${index}`, offerId: `offer-${index}` }));
  const updates = planSupplierOfferUpdates(catalog, refs, { stockStatus: 'out_of_stock' }, '2026-10-15');
  assert.equal(updates.length, 2);
  for (const { supplierPrice } of updates) {
    assert.deepEqual(
      [supplierPrice.stockStatus, supplierPrice.priceUSD, supplierPrice.priceDOP, supplierPrice.currency, supplierPrice.sku, supplierPrice.notes, supplierPrice.source],
      ['out_of_stock', 100, 6000, 'DOP', offer.sku, offer.notes, offer.source],
    );
  }
  assert.equal(catalog[0].supplierPrices[0].stockStatus, 'in_stock', 'Planning is immutable');
  assert.throws(() => planSupplierOfferUpdates(catalog, [...refs, { equipmentId: 'missing', offerId: 'x' }], { stockStatus: 'consult' }));
  assert.throws(() => planSupplierOfferUpdates(catalog, [...refs, refs[0]], { stockStatus: 'consult' }));
  for (const priceUSD of [-1, NaN, Infinity]) assert.throws(() => planSupplierOfferUpdates(catalog, refs, { priceUSD }));
  const usd = planSupplierOfferUpdates(catalog, refs, { priceUSD: 0 })[0].supplierPrice;
  assert.deepEqual([usd.priceUSD, usd.currency, usd.priceDOP], [0, 'USD', undefined]);
  const latest = structuredClone(catalog);
  latest[0].supplierPrices[0].priceUSD = 125;
  assert.equal(planSupplierOfferUpdates(latest, refs, { stockStatus: 'consult' })[0].supplierPrice.priceUSD, 125, 'A bulk stock change uses current prices');
  store.getState().setSyncSettings({
    serverUrl: 'https://suppliers.invalid', authToken: 'synthetic', autoSyncEnabled: false,
    currentUser: { id: 'qa', name: 'QA', email: 'qa@example.invalid', role: 'ADMIN', organizationId: 'qa-org' },
  });
  store.setState({ equipmentCatalog: catalog, equipmentChanges: {}, equipmentDeletionQueue: [], projects: [] });
  store.getState().batchUpdateSupplierPrices(updates);
  const state = store.getState();
  const find = (index: number, id: string) => state.equipmentCatalog[index].supplierPrices!.find((price) => price.id === id);
  assert.equal(state.equipmentCatalog[0].supplierPrices![0].supplierName, 'Otro proveedor');
  assert.equal(find(0, 'offer-0')!.stockStatus, 'out_of_stock');
  assert.equal(find(1, 'offer-1')!.stockStatus, 'out_of_stock');
  assert.deepEqual(state.equipmentCatalog[2].supplierPrices, catalog[2].supplierPrices, 'Unselected equipment remains untouched');
  assert.deepEqual(find(0, 'other-0'), catalog[0].supplierPrices[1], 'Other supplier remains untouched');
  assert.deepEqual(Object.keys(state.equipmentChanges).sort(), ['eq-0', 'eq-1']);
  assert.equal(state.equipmentChanges['eq-0'].baseVersion, 3);
  const saved = JSON.parse(JSON.stringify(serializeSimulationStore(state)));
  assert.equal(saved.equipmentChanges['eq-0'].baseVersion, 3);
  assert.equal(saved.equipmentCatalog[0].supplierPrices.find((p: any) => p.id === 'offer-0').stockStatus, 'out_of_stock');
  store.setState({ syncSettings: { ...state.syncSettings, currentUser: { ...state.syncSettings.currentUser!, role: 'VIEWER' } } });
  store.getState().batchUpdateSupplierPrices(planSupplierOfferUpdates(state.equipmentCatalog, refs, { stockStatus: 'consult' }));
  assert.equal(store.getState().equipmentCatalog, state.equipmentCatalog, 'Readers cannot mutate offers');
});

done();
