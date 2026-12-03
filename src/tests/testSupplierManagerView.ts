// Vista Proveedores del catálogo (rediseño A): cabecera con «Agregar oferta» e «Importar lista de precios», tabla
// Equipo · Disponibilidad · Precio · Actualizada, precio como texto-botón con edición rápida que conserva la moneda
// (RD$ se edita en RD$ con la tasa implícita), motivo de solo lectura en un ⓘ y las reglas del ADR 0006: la sugerencia
// de precio genérico solo tras guardar UNA oferta, nunca en lote.
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { registerHooks } from 'node:module';
import type { EquipmentSupplierPrice, SolarEquipmentItem } from '../types/equipment';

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
console.log('Supplier manager view: OK');
