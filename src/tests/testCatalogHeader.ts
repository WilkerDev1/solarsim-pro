// Cabecera del catálogo (rediseño): un solo «Agregar equipo» con menú (manual o desde ficha técnica con IA),
// «Importar precios» aparte, pestañas con contadores y la columna «Precio».
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { registerHooks } from 'node:module';
import type { SolarEquipmentItem } from '../types/equipment';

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
const noop = () => {};
const menu = renderToStaticMarkup(React.createElement(AddEquipmentMenu, { disabled: false, onManual: noop, onDatasheet: noop, initiallyOpen: true }));
assert.match(menu, /aria-expanded="true"/);
assert.match(menu, /role="menu"/);
assert.match(menu, /role="menuitem"[^>]*>.*Manual.*Escribe los datos del equipo/s);
assert.match(menu, /role="menuitem"[^>]*>.*Desde ficha técnica \(IA\).*Sube el PDF/s);
const closed = renderToStaticMarkup(React.createElement(AddEquipmentMenu, { disabled: true, onManual: noop, onDatasheet: noop }));
assert.match(closed, /aria-expanded="false"/);
assert.match(closed, /disabled=""/);
assert.doesNotMatch(closed, /role="menu"/);

console.log('testCatalogHeader: ok');
