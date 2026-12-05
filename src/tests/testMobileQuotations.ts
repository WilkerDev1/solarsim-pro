// Cotizaciones en el shell móvil (web < 1024 px): píldoras de filtro en lugar de la columna lateral, tarjetas táctiles en
// lugar de la tabla, el detalle como pantalla modal y estilos móviles siempre bajo `[data-shell='mobile']` (nunca por
// ancho), de modo que la web de escritorio y Electron (también en pantalla dividida) quedan intactos.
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
import { QuotationsHub } from '../components/quotations/hub/QuotationsHub';
import { useSimulationStore } from '../store/useSimulationStore';
import { localIsoDate } from '../utils/localDate';
import { QUOTATION_VIEWS, type QuotationView } from '../utils/quotationSummary';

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

// ── 1. Píldoras de vistas y carpetas ─────────────────────────────────────────────────────────────────────────────────
const bar = renderToStaticMarkup(h(QuotationsFilterBar, { view: 'issued', counts, folders: [], folderCounts: new Map(), folderId: null, onView: noop, onFolder: noop }));
assert.equal((bar.match(/class="qh-pill"/g) ?? []).length, QUOTATION_VIEWS.length, 'una píldora por vista');
assert.equal((bar.match(/aria-current="true"/g) ?? []).length, 1, 'solo la vista activa');
assert.match(bar, /aria-label="Vistas por estado"/);
assert.doesNotMatch(bar, /Sin carpetas|Créalas desde Inicio/, 'sin la nota redundante cuando no hay carpetas');
assert.doesNotMatch(bar, /aria-label="Carpetas"/, 'sin carpetas no hay segunda fila');
const withFolders = renderToStaticMarkup(h(QuotationsFilterBar, { view: 'all', counts, folders: [folder], folderCounts: new Map([['f-1', 3]]), folderId: 'f-1', onView: noop, onFolder: noop }));
assert.match(withFolders, /aria-label="Carpetas"/);
assert.match(withFolders, /aria-pressed="true"[^>]*>.*Clientes VIP.*aria-label="3 cotizaciones">3</);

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
  bulkMessage: null, issueFor: () => null, onQuery: noop, onCurrency: noop, onSelect: noop, onOpen: noop, onToggle: noop, onToggleAll: noop, onBulkMove: noop, onBulkDelete: noop, onClearFilters: noop,
};
const mobileList = renderToStaticMarkup(h(QuotationsList, { ...listProps, mobile: true }));
assert.doesNotMatch(mobileList, /<table/, 'móvil: sin la tabla de 680 px');
assert.doesNotMatch(mobileList, /type="checkbox"/, 'móvil: sin selección en lote');
assert.match(mobileList, /class="qh-cards"/);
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

  // El catálogo renderizado en servidor es el de escritorio (useShellMode → 'desktop'): columna, notas y dock intactos.
  syncServerSnapshot();
  const hub = renderToStaticMarkup(h(QuotationsHub));
  assert.match(hub, /class="qh-nav"/);
  assert.match(hub, /Plantillas y firmas/);
  assert.match(hub, /class="qh-kpi-note"/);
  assert.match(hub, /Sin carpetas\. Créalas desde Inicio/);
  assert.doesNotMatch(hub, /qh-filterbar|qh-cards|qh-dock-sheet/);
} finally {
  useSimulationStore.setState(initial, true);
}

// ── 4. Fuentes: el modo sale de `useShellMode`, nunca del ancho ──────────────────────────────────────────────────────
const hubSource = read('../components/quotations/hub/QuotationsHub.tsx');
assert.match(hubSource, /const mobile = useShellMode\(\) === 'mobile';/);
assert.match(hubSource, /\{!mobile && <QuotationsSidebar/);
assert.match(hubSource, /\{!mobile && <p className="qh-kpi-note">/);
assert.match(read('../components/quotations/hub/NewQuotationMenu.tsx'), /data-sheet=\{mobile \? '' : undefined\}/);
const sections = read('../components/quotations/editor/ContentSections.tsx');
assert.match(sections, /hideLabel=\{!mobile\}/, 'rótulos visibles en la tarjeta de línea móvil');
assert.match(sections, /\{!mobile && <div className="qe-line-tax">/, 'el ITBIS pasa a «⋯» en móvil');
const editor = read('../components/quotations/editor/QuotationEditorView.tsx');
assert.match(editor, /mobile \? 'Plantilla' : 'Plantilla y firmas'/);
assert.match(editor, /mobile \? 'Emitir' : 'Emitir cotización'/);
for (const file of ['QuotationsHub', 'QuotationsList', 'QuotationsFilterBar', 'QuotationDetailDock', 'NewQuotationMenu']) {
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
// Escritorio intacto: tabla, columna de 212 px, menú de 300 px y lista de propuestas con su alto máximo.
assert.match(css.hub, /\.qh-table \{[^}]*min-width: 680px;/);
assert.match(css.hub, /\.qh-nav \{\s*width: 212px;/);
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
