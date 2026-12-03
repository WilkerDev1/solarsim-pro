// Editor «Agregar / editar equipo» (rediseño v2, sección B): nombre sugerido en vivo hasta que se edite a mano, ofertas
// con el formulario único (RD$ conservados, proveedor repetido bloqueado, borrador pendiente al guardar), precio
// genérico opcional (solo con sesión y permiso, solo si cambió), adjuntos con selector de archivo en español y solo
// lectura con su motivo. Sin DOM: lógica pura exportada por los componentes + render estático.
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import type { EquipmentSupplierPrice, SolarEquipmentItem } from '../types/equipment';
import type { GenericPriceInfo } from '../../shared/equipmentPrices';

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
const noop = () => {};
const render = (props: Record<string, unknown>) => renderToStaticMarkup(React.createElement(EquipmentEditorModal, {
  isDark: false, canEdit: true, isNewItem: true, setEditingItem: noop, setIsEditorOpen: noop, handleSaveEditor: noop, feedbackMessage: null,
  allUniqueBrands: [], equipmentCatalog: [], assetBusy: false, setAssetBusy: noop, editorRef: { current: null }, readOnlyReason: null,
  editingItem: { id: 'eq-panel-1', type: 'panel', brand: '', modelSeries: '', displayName: '', powerW: 600 },
  ...props,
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

console.log('testEquipmentEditor: ok');
