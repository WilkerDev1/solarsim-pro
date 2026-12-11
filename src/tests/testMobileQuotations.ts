// Cotizaciones en el shell móvil (web < 1024 px): píldoras de carpetas en lugar del dock lateral, tarjetas táctiles en
// lugar de la tabla, el detalle como pantalla modal y estilos móviles siempre bajo `[data-shell='mobile']` (nunca por
// ancho), de modo que la web de escritorio y Electron (también en pantalla dividida) quedan intactos.
import './support/assetStub';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { emptyQuotationContent } from '../../shared/quotations';
import type { QuotationRecord } from '../types/quotation';
import type { ProjectFolder } from '../types/folder';
import { QuotationsFilterBar } from '../components/quotations/hub/QuotationsFilterBar';
import { QuotationCards, QuotationsList } from '../components/quotations/hub/QuotationsList';
import { QuotationDetailDock } from '../components/quotations/hub/QuotationDetailDock';
import { useSimulationStore } from '../store/useSimulationStore';
import { localIsoDate } from '../utils/localDate';
import { QUOTATION_VIEWS, type QuotationView } from '../utils/quotationSummary';

// Import dinámico: el dock lateral pinta la marca (`.png`), que `assetStub` resuelve una vez registrado.
const { QuotationsHub } = await import('../components/quotations/hub/QuotationsHub');
const read = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8');
const TODAY = localIsoDate();
const h = React.createElement;

const quotation: QuotationRecord = {
  ...emptyQuotationContent(TODAY),
  id: 'q-1',
  number: 'COT-2026-0201',
  version: 1,
  baseVersion: 1,
  createdById: '',
  createdBy: 'Local',
  createdAt: '2026-12-01T10:00:00.000Z',
  updatedAt: '2026-12-01T10:00:00.000Z',
  client: { name: 'Residencial Vista Sol', attention: '', taxId: '', phone: '', email: '', address: '' },
  items: [{ id: 'l1', kind: 'item', description: 'Inversor 10 kW', quantity: 2, unit: 'UD', unitPriceCents: 100_000, discountPct: 0, taxable: false }],
};
const draftNoNumber: QuotationRecord = { ...quotation, id: 'q-2', number: null, client: { ...quotation.client, name: '' } };

const counts = Object.fromEntries(QUOTATION_VIEWS.map((v, i) => [v.id, i])) as Record<QuotationView, number>;
const folder: ProjectFolder = { id: 'f-1', name: 'Clientes VIP', color: '#ff0000' } as ProjectFolder;
const noop = () => undefined;

// ── 1. Píldoras de carpetas (el estado va en el selector de la lista, como en escritorio) ────────────────────────────
const bar = renderToStaticMarkup(h(QuotationsFilterBar, { folders: [], folderCounts: new Map(), folderId: null, onFolder: noop }));
assert.equal(bar, '', 'sin carpetas no hay fila (ni una nota que lo explique)');
const withFolders = renderToStaticMarkup(h(QuotationsFilterBar, { folders: [folder], folderCounts: new Map([['f-1', 3]]), folderId: 'f-1', onFolder: noop }));
assert.match(withFolders, /aria-label="Carpetas"/);
assert.match(withFolders, /aria-pressed="true"[^>]*>.*Clientes VIP.*aria-label="3 cotizaciones">3</);
assert.doesNotMatch(withFolders, /Vistas por estado|qh-dot/, 'sin las píldoras de estado');
assert.equal((withFolders.match(/class="qh-pill"/g) ?? []).length, 1);
// El autor elegido en escritorio sigue filtrando al pasar a móvil: se ve como una píldora que lo quita.
const withAuthor = renderToStaticMarkup(h(QuotationsFilterBar, { folders: [], folderCounts: new Map(), folderId: null, onFolder: noop, author: 'Ana Pérez', onClearAuthor: noop }));
assert.match(withAuthor, /aria-label="Filtro de autor"/);
assert.match(withAuthor, /<button type="button" class="qh-pill" data-active="true" aria-label="Quitar el filtro de autor: Ana Pérez"[^>]*>.*Ana Pérez.*<\/button>/);
assert.match(renderToStaticMarkup(h(QuotationsFilterBar, { folders: [folder], folderCounts: new Map(), folderId: null, onFolder: noop, author: 'Ana Pérez', onClearAuthor: noop })), /aria-label="Filtro de autor".*aria-label="Carpetas"/, 'autor y carpetas a la vez');
assert.equal(renderToStaticMarkup(h(QuotationsFilterBar, { folders: [], folderCounts: new Map(), folderId: null, onFolder: noop, author: null, onClearAuthor: noop })), '');

// ── 2. Tarjetas táctiles en lugar de la tabla ────────────────────────────────────────────────────────────────────────
const cards = renderToStaticMarkup(h(QuotationCards, { quotations: [quotation, draftNoNumber], today: TODAY, selectedId: null, issueFor: () => null, onSelect: noop }));
assert.equal((cards.match(/class="qh-card"/g) ?? []).length, 2);
assert.match(cards, /aria-haspopup="dialog"/, 'tocar una tarjeta abre su detalle');
assert.match(cards, /COT-2026-0201/);
assert.match(cards, /Residencial Vista Sol/);
assert.match(cards, /US\$|RD\$/);
assert.match(cards, /data-empty="true"[^>]*>Sin número/);
assert.match(cards, /Sin cliente/);
const listProps = {
  quotations: [quotation], totalCount: 1, today: TODAY, readOnly: false, selectedId: null, checked: new Set<string>(), folders: [], query: '', currency: 'all' as const,
  view: 'issued' as QuotationView, counts, onView: noop,
  bulkMessage: null, issueFor: () => null, onQuery: noop, onCurrency: noop, onSelect: noop, onOpen: noop, onToggle: noop, onToggleAll: noop, onBulkMove: noop, onBulkDelete: noop, onClearFilters: noop,
};
const mobileList = renderToStaticMarkup(h(QuotationsList, { ...listProps, mobile: true }));
assert.doesNotMatch(mobileList, /<table/, 'móvil: sin la tabla de 680 px');
assert.doesNotMatch(mobileList, /type="checkbox"/, 'móvil: sin selección en lote');
assert.match(mobileList, /class="qh-cards"/);
assert.doesNotMatch(mobileList, /draggable/, 'móvil: las tarjetas no se arrastran');
// El selector de estado también en móvil, con la vista activa y los recuentos.
assert.match(mobileList, /<select class="qh-select qh-status-select" aria-label="Estado">/);
assert.match(mobileList, /<option value="issued" selected="">Emitidas \(2\)<\/option>/);
const statusSelect = /aria-label="Estado">(.*?)<\/select>/.exec(mobileList)?.[1] ?? '';
assert.equal((statusSelect.match(/<option /g) ?? []).length, QUOTATION_VIEWS.length, 'una opción por vista');
const desktopList = renderToStaticMarkup(h(QuotationsList, listProps));
assert.match(desktopList, /<table class="qh-table"/, 'escritorio: la tabla de siempre');
assert.doesNotMatch(desktopList, /qh-cards/);

// ── 3. Detalle: pantalla modal en móvil, dock en escritorio ──────────────────────────────────────────────────────────
const initial = { ...useSimulationStore.getState() };
const syncServerSnapshot = () => Object.assign(useSimulationStore.getInitialState(), useSimulationStore.getState());
try {
  useSimulationStore.setState({ quotations: [quotation], quotationChanges: {}, quotationDeletionQueue: [], folders: [], syncSettings: { ...initial.syncSettings, currentUser: null, authToken: null } });
  syncServerSnapshot();
  const sheet = renderToStaticMarkup(h(QuotationDetailDock, { quotation, today: TODAY, readOnly: false, onClose: noop }));
  assert.match(sheet, /class="qh-panel qh-dock qh-dock-sheet"/);
  assert.match(sheet, /role="dialog"/);
  assert.match(sheet, /aria-modal="true"/);
  assert.match(sheet, /class="qh-sheet-back"[^>]*>.*Cotizaciones<\/button>/);
  assert.doesNotMatch(sheet, /<h2>Detalle<\/h2>/, 'sin el título repetido');
  const dock = renderToStaticMarkup(h(QuotationDetailDock, { quotation, today: TODAY, readOnly: false }));
  assert.match(dock, /<h2>Detalle<\/h2>/);
  assert.doesNotMatch(dock, /role="dialog"|qh-dock-sheet|qh-sheet-back/);

  // El catálogo renderizado en servidor es el de escritorio (useShellMode → 'desktop'): dock lateral, notas y detalle.
  syncServerSnapshot();
  const hub = renderToStaticMarkup(h(QuotationsHub));
  assert.match(hub, /aria-label="Cotizaciones, equipo y carpetas"/);
  assert.match(hub, /Plantillas y firmas/);
  assert.match(hub, /class="qh-kpi-note"/);
  assert.match(hub, /Sin carpetas creadas/);
  assert.doesNotMatch(hub, /qh-filterbar|qh-cards|qh-dock-sheet|class="qh-nav"/);
} finally {
  useSimulationStore.setState(initial, true);
}

// ── 4. Fuentes: el modo sale de `useShellMode`, nunca del ancho ──────────────────────────────────────────────────────
const hubSource = read('../components/quotations/hub/QuotationsHub.tsx');
assert.match(hubSource, /const mobile = useShellMode\(\) === 'mobile';/);
assert.match(hubSource, /\{!mobile && \(\s*<QuotationsTreeSidebar/);
assert.match(hubSource, /<QuotationsFilterBar\b[\s\S]{0,400}?author=\{author\}[\s\S]{0,120}?onClearAuthor=/, 'la barra móvil recibe el autor activo');
assert.match(hubSource, /\{!mobile && <p className="qh-kpi-note">/);
assert.match(read('../components/quotations/hub/NewQuotationMenu.tsx'), /data-sheet=\{mobile \? '' : undefined\}/);
const sections = read('../components/quotations/editor/ContentSections.tsx');
assert.match(sections, /hideLabel=\{!mobile\}/, 'rótulos visibles en la tarjeta de línea móvil');
assert.match(sections, /\{!mobile && <div className="qe-line-tax">/, 'el ITBIS pasa a «⋯» en móvil');
const editor = read('../components/quotations/editor/QuotationEditorView.tsx');
assert.match(editor, /mobile \? 'Plantilla' : 'Plantilla y firmas'/);
assert.match(editor, /mobile \? 'Emitir' : 'Emitir cotización'/);
for (const file of ['QuotationsHub', 'QuotationsList', 'QuotationsFilterBar', 'QuotationDetailDock', 'NewQuotationMenu', 'QuotationsTreeSidebar']) {
  assert.doesNotMatch(read(`../components/quotations/hub/${file}.tsx`), /innerWidth|matchMedia/, `${file}: sin leer el ancho`);
}

// ── 5. CSS: cada regla móvil está bajo `[data-shell='mobile']` (o es de una pieza que solo existe en móvil) ──────────
const MOBILE_ONLY = /^\.(qh-filterbar|qh-pills?|qh-pill-count|qh-cards?|qh-card-[a-z]+|qh-sheet-back|qh-new-scrim|qh-new-menu\[data-sheet\]|qe-line-tax-toggle)(?![\w-])/;
/** Separa una lista de selectores por las comas de primer nivel (no las de `:is(…)` o `:not(…)`). */
const splitSelectorList = (list: string) => {
  const parts: string[] = [];
  let depth = 0;
  let current = '';
  for (const char of list) {
    if (char === '(') depth += 1;
    if (char === ')') depth -= 1;
    if (char === ',' && depth === 0) { parts.push(current.trim()); current = ''; } else current += char;
  }
  return [...parts, current.trim()].filter(Boolean);
};
const css = {
  hub: read('../components/quotations/hub/quotations-hub.css'),
  menu: read('../components/quotations/hub/new-quotation-menu.css'),
  editor: read('../components/quotations/editor/quotation-editor.css'),
  library: read('../components/quotations/library/quotation-library.css'),
  convert: read('../components/quotations/convert/convert-dialog.css'),
};
for (const [name, source] of Object.entries(css)) {
  const start = source.search(/Shell móvil/);
  assert.ok(start > 0, `${name}: sección del shell móvil`);
  const mobile = source.slice(source.lastIndexOf('/*', start)).replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(mobile, /@media/, `${name}: sin media queries por ancho en la sección móvil`);
  const selectors = [...mobile.matchAll(/([^{}]+)\{[^{}]*\}/g)]
    .map((m) => m[1].trim())
    .filter((s) => s && !s.startsWith('@'))
    .flatMap(splitSelectorList);
  assert.ok(selectors.length > 0);
  for (const selector of selectors) {
    assert.ok(selector.startsWith("[data-shell='mobile']") || MOBILE_ONLY.test(selector), `${name}: «${selector}» debe ir bajo [data-shell='mobile']`);
  }
}
// Escritorio intacto: tabla, menú de 300 px y lista de propuestas con su alto máximo. El dock de detalle pasa a la
// derecha según el ancho real del área (consulta de contenedor: el dock lateral se redimensiona y el asistente se acopla).
assert.match(css.hub, /\.qh-table \{[^}]*min-width: 680px;/);
assert.doesNotMatch(css.hub, /\.qh-nav\b/, 'sin la columna anterior');
assert.match(css.hub, /\.qh-workspace \{[^}]*container: qh-workspace \/ inline-size;/);
assert.match(css.hub, /@container qh-workspace \(min-width: 1018px\) \{\s*\.qh-workspace-grid \{\s*grid-template-columns: minmax\(682px, 1fr\) minmax\(320px, 400px\);/);
// La búsqueda se acorta solo si la barra de la lista no cabe en una fila (no por el ancho de la ventana ni del área).
assert.match(css.hub, /\.qh-list \{[^}]*container: qh-list \/ inline-size;/);
assert.match(css.hub, /@container qh-list \(max-width: 720px\) \{\s*\.qh-search input \{\s*width: 160px;/);
assert.doesNotMatch(/@container qh-workspace[^{]*\{([\s\S]*?)\n\}/.exec(css.hub)?.[1] ?? '', /qh-search/, 'el área ancha no encoge la búsqueda');
// Detalle estrecho (< 380 px): cada ítem en dos filas, sin la cabecera de columnas partida.
assert.match(css.hub, /\.qh-dock:not\(\.qh-dock-sheet\) \{\s*container: qh-dock \/ inline-size;/);
const narrowDock = /@container qh-dock \(max-width: 379px\) \{([\s\S]*?)\n\}/.exec(css.hub)?.[1] ?? '';
assert.match(narrowDock, /\.qh-items thead \{[^}]*clip: rect\(0, 0, 0, 0\)/, 'cabecera solo para lectores de pantalla');
assert.match(narrowDock, /\.qh-items tr \{[^}]*display: grid;/);
assert.match(narrowDock, /\.qh-items td:first-child \{[^}]*grid-column: 1 \/ -1;/, 'descripción a todo el ancho');
assert.match(narrowDock, /\.qh-items tr\[data-kind="item"\] td:nth-child\(3\)::after \{[^}]*content: " ×"/, '«cant. × precio»');
// Columna Estado con sitio para el chip más largo («Rechazada»).
assert.match(css.hub, /\.qh-col-status \{ width: 112px; \}/);
// El reinicio tipográfico del catálogo no alcanza al dock lateral (debe verse idéntico al de Inicio).
assert.doesNotMatch(css.hub, /\.quotations-hub :is\(button, input, select\)|\.quotations-hub :focus-visible/);
assert.doesNotMatch(/\.quotations-hub \{[^}]*\}/.exec(css.hub)?.[0] ?? '', /font-family|font-size|\bcolor:/, 'tipografía y color solo en el área del catálogo');
assert.match(css.hub, /:is\(\.qh-main, \.qh-dock-sheet\) :is\(button, input, select\) \{\s*font: inherit;/);
assert.match(css.menu, /\.qh-new-menu \{[^}]*width: 300px;/);
assert.match(css.convert, /\.qconv-list \{\s*max-height: 248px;/);
// Correcciones pedidas.
assert.match(css.library, /minmax\(min\(300px, 100%\), 1fr\)/, 'plantillas: sin desplazamiento horizontal a 320 px');
assert.doesNotMatch(css.library, /minmax\(300px, 1fr\)/);
assert.match(css.convert, /\[data-shell='mobile'\] \.qconv \{[^}]*height: 100dvh;/);
assert.match(css.convert, /\[data-shell='mobile'\] \.qconv-list \{[^}]*max-height: none;/);
assert.match(css.convert, /\[data-shell='mobile'\] \.qconv-foot \{[^}]*env\(safe-area-inset-bottom\)/);
assert.match(css.menu, /\.qh-new-menu\[data-sheet\] \{[^}]*left: 12px;[^}]*right: 12px;[^}]*bottom: calc\(12px \+ env\(safe-area-inset-bottom\)\)/);
assert.match(css.editor, /\[data-shell='mobile'\] \.quotation-editor \.qe-form \{[^}]*var\(--kb-inset, 0px\)/);
assert.match(css.editor, /\[data-shell='mobile'\] \.quotation-editor \.qe-lines-head \{\s*display: none;/);
assert.match(css.editor, /\[data-shell='mobile'\] \.quotation-editor \.qe-icon-btn \{\s*width: 44px;\s*height: 44px;/);
assert.match(css.hub, /\[data-shell='mobile'\] \.qh-kpis \{\s*grid-template-columns: repeat\(2, minmax\(0, 1fr\)\);/);
assert.match(css.hub, /\[data-shell='mobile'\] \.qh-dock-sheet \{[^}]*position: fixed;/);

console.log('testMobileQuotations: OK');
