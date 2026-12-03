// Ventana «Precios del equipo» y fila del catálogo (rediseño): precio automático con su origen, ofertas con preferida,
// precio genérico visible con botones reales, motivos de solo lectura y pestaña Historial.
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { registerHooks } from 'node:module';
import type { EquipmentSupplierPrice, SolarEquipmentItem } from '../types/equipment';

registerHooks({ load: (url, context, next) => (url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : next(url, context)) });
const { useSimulationStore } = await import('../store/useSimulationStore');
const { SupplierPricesDetailModal } = await import('../components/common/SupplierPricesDetailModal');
const { CatalogEquipmentRow } = await import('../components/common/equipment/CatalogEquipmentRow');
const { REFERENCE_EQUIPMENT_IDS } = await import('../../shared/referenceEquipment');

const serverUrl = 'https://prices.invalid';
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
    syncSettings: options.local ? { ...session(), authToken: null, currentUser: null } : session(options.role),
    equipmentCatalog: [item], equipmentConflicts: {}, supplierPriceModalEquipment: item,
    genericPrices: options.generic === null ? {} : { [item.id]: options.generic ?? generic }, pricePending: { observations: [], voids: [] },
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

console.log('testEquipmentPricesWindow: ok');
