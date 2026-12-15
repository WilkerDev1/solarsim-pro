// Suite consolidada «Mobile». Cada sección es una suite original (su nombre) con todas sus comprobaciones; el kit
// restaura store, fetch y localStorage entre secciones.
import { isolateStore, section, suite } from './support/testKitB';
import './support/assetStub';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { emptyQuotationContent } from '../../shared/quotations';
import { QuotationDetailDock } from '../components/quotations/hub/QuotationDetailDock';
import { QuotationsFilterBar } from '../components/quotations/hub/QuotationsFilterBar';
import { QuotationCards, QuotationsList } from '../components/quotations/hub/QuotationsList';
import { useSimulationStore } from '../store/useSimulationStore';
import type { ProjectFolder } from '../types/folder';
import type { QuotationRecord } from '../types/quotation';
import { localIsoDate } from '../utils/localDate';
import { QUOTATION_VIEWS, type QuotationView } from '../utils/quotationSummary';

const done = suite('Mobile');
isolateStore(useSimulationStore);

// Shell móvil: vista previa del PDF (hoja modal de controles, reordenar sin arrastre, barra del editor y avisos) y escáneres de
// IA / precios del equipo a pantalla completa. Fija lo esencial del contrato; el escritorio y Electron conservan su marcado.
await section('MobilePdfScanners', async () => {
  const read = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8');
  const view = read('../components/pdf/PDFProposalView.tsx');
  const sidebar = read('../components/pdf/controls/PDFSidebarControls.tsx');
  const toggles = read('../components/pdf/controls/PDFSectionToggles.tsx');
  const annex = read('../components/pdf/annexes/AnnexCard.tsx');
  const attachments = read('../components/pdf/controls/PDFAttachmentsSection.tsx');
  const toolbar = read('../components/pdf/editor/DocumentEditorToolbar.tsx');
  const pdfCss = read('../components/pdf/mobilePdf.css');
  const datasheet = read('../components/common/AIDatasheetScannerModal.tsx');
  const priceScanner = read('../components/common/AIPriceCatalogScannerModal.tsx');
  // Cabecera y pie de la hoja móvil de precios (archivo propio: el modal no supera el presupuesto de 1000 líneas).
  const priceSheetChrome = read('../components/common/PriceCatalogSheetChrome.tsx');
  const uploadStep = read('../components/common/PriceCatalogUploadStep.tsx');
  const offersCss = read('../components/common/suppliers/equipment-offers.css');
  // 1. Hoja modal «Secciones, diseño y exportación»: superpuesta (no aplasta el lienzo), Escape y ✕, un solo scroll.
  assert.match(view, /import '\.\/mobilePdf\.css';/);
  assert.match(view, /role="dialog" aria-modal="true"/, 'la hoja es un diálogo modal');
  assert.match(view, /e\.key === 'Escape'[\s\S]{0,80}onClose\(\)/, 'Escape cierra la hoja');
  assert.match(view, /className="pdf-sheet-modal-close" aria-label="Cerrar"/, 'cierre ✕ accesible');
  assert.match(view, /className="pdf-sheet-modal" data-pdf-chrome=""/, 'la hoja es cromo: nunca se imprime ni se exporta');
  assert.match(view, /\{controlsOpen && <MobileControlsSheet/, 'solo se monta abierta');
  assert.match(view, /inert: ''/, 'el lienzo queda inerte detrás de la hoja');
  assert.match(view, /variant=\{mobile \? 'sheet' : 'dock'\}/);
  assert.match(pdfCss, /\.pdf-sheet-modal \{ position: fixed; inset: 0;/, 'superpuesta: fuera del flujo del lienzo');
  assert.match(pdfCss, /\.pdf-sheet-modal-panel \{[^}]*max-height: 85dvh;/);
  assert.match(pdfCss, /\.pdf-sheet-modal-close \{[^}]*width: 44px; height: 44px;/);
  assert.match(pdfCss, /\.pdf-sheet-modal-scroll \{[^}]*overflow-y: auto;/, 'un solo desplazamiento interno');
  assert.match(pdfCss, /\.pdf-sheet-modal-actions \{[^}]*padding: 10px 16px calc\(10px \+ env\(safe-area-inset-bottom\)\);/);
  assert.match(pdfCss, /\.pdf-sheet-action \{[^}]*min-height: 44px;/);
  for (const rule of pdfCss.replace(/\/\*[\s\S]*?\*\//g, '').split('}').map((r) => r.trim()).filter((r) => r.includes('{'))) {
    assert.ok(/^(\[data-shell='mobile'\]|@|from\b|to\b)/.test(rule), `regla solo móvil: ${rule.slice(0, 60)}`);
  }
  // Variante «sheet»: Exportar / Compartir / Imprimir fijos abajo y sin «Actualizar Vista Previa».
  const sheetBranch = sidebar.slice(sidebar.indexOf("if (variant === 'sheet')"), sidebar.indexOf('return (\n    <aside'));
  assert.ok(sheetBranch.length > 0, 'existe la variante de hoja');
  for (const label of ['Exportar', 'Compartir', 'Imprimir']) assert.ok(sheetBranch.includes(label), label);
  assert.ok(!sheetBranch.includes('onRefresh') && !sheetBranch.includes('RefreshCw') && !sheetBranch.includes('Actualizar Vista Previa'), 'sin botón «Refrescar» en móvil');
  assert.match(sheetBranch, /className="pdf-sheet-modal-scroll"/);
  assert.match(sheetBranch, /className="pdf-sheet-modal-actions"/);
  assert.ok(sidebar.includes('Actualizar Vista Previa'), 'el dock de escritorio conserva su botón');
  assert.match(view, /onOpenShareModal=\{mobile \? \(\) => \{ setControlsOpen\(false\); openShareModal\(\); \}/, 'Compartir cierra la hoja antes de abrir su modal');
  // 2. Avisos encima del documento: a todo el ancho en móvil, 850 px en escritorio.
  assert.equal((view.match(/\$\{mobile \? 'w-full' : 'w-\[850px\]'\}/g) ?? []).length, 3, 'papelera, sin ahorro y pendiente');
  assert.ok(!/className="w-\[850px\]/.test(view), 'ningún aviso fijo a 850 px');
  assert.match(toolbar, /\$\{mobile \? 'w-full' : 'w-\[850px\]'\}/, 'aviso de solo lectura a todo el ancho');
  // 3. Reordenar sin arrastre: ↑ / ↓ de 40 px en secciones y anexos; «Añadir PDF» sin «Arrastra…».
  for (const [name, source] of [['PDFSectionToggles', toggles], ['AnnexCard', annex]] as const) {
    assert.match(source, /useShellMode\(\) === 'mobile'/, name);
    assert.match(source, /className="pdf-touch-move"[\s\S]{0,200}aria-label=\{`Subir /, `${name}: subir`);
    assert.match(source, /className="pdf-touch-move"[\s\S]{0,200}aria-label=\{`Bajar /, `${name}: bajar`);
    assert.match(source, /<ArrowUp /);
    assert.match(source, /<ArrowDown /);
  }
  assert.match(toggles, /\{!mobile && \(\s*<span[^>]*>\s*Arrastra con ⋮⋮/, 'sin ayuda de arrastre en móvil');
  assert.match(annex, /const dragProps[^=]*= mobile \? \{\} : \{\s*draggable: true,/, 'las tarjetas no se arrastran en móvil');
  assert.match(annex, /\{!mobile && <div\s+className="p-1 cursor-grab/, 'sin manecilla en móvil');
  assert.match(attachments, /total=\{attachedPdfs\.length\}/);
  assert.match(attachments, /\{mobile \? \(\s*<button[\s\S]{0,300}className="pdf-touch-add"[\s\S]{0,200}'Añadir PDF'/);
  assert.match(pdfCss, /\.pdf-touch-move,\s*\[data-shell='mobile'\] \.pdf-touch-icon \{[^}]*width: 40px;\s*height: 40px;/);
  assert.match(pdfCss, /\.pdf-touch-add \{[^}]*min-height: var\(--ms-control-h\);/);
  // 4. Barra del editor: una fila desplazable con controles de 40 × 36 px y sin «Haz clic en un texto…».
  assert.match(toolbar, /const button = mobile \? 'pdf-editor-tool'/);
  assert.match(toolbar, /'pdf-editor-toolbar-mobile sticky/);
  assert.match(toolbar, /\{mobile \? \(\s*resolved\?\.isCustomized/, 'en móvil no se pinta la ayuda «Haz clic…»');
  assert.match(pdfCss, /\.pdf-mobile > main > \.pdf-editor-toolbar-mobile\.sticky \{[^}]*flex-wrap: nowrap;\s*overflow-x: auto;/);
  assert.match(pdfCss, /\.pdf-editor-tool \{[^}]*min-width: 40px;\s*height: var\(--ms-control-h\);/);
  // 5. Escáneres: hojas a 100dvh, cabecera limpia (sin subtítulo ni modelo de IA), un solo scroll y pie fijo.
  for (const [name, source] of [['ficha técnica', datasheet], ['lista de precios', priceScanner + priceSheetChrome]] as const) {
    assert.match(source, /const mobile = useShellMode\(\) === "mobile";/, name);
    assert.match(source, /import "\.\/suppliers\/equipment-offers\.css";/, name);
    assert.match(source, /mobile \? "scanner-sheet-backdrop/, name);
    assert.match(source, /"scanner-sheet"/, name);
    assert.match(source, /scanner-sheet-foot/, name);
    assert.match(source, /scanner-sheet-primary/, name);
    assert.match(source, /scanner-sheet-check/, `${name}: selección de 44 px`);
  }
  assert.match(datasheet, /\{!mobile && <p[\s\S]{0,120}Extrae modelos, revisa sus datos/, 'ficha: sin subtítulo en móvil');
  assert.match(datasheet, /mobile \? "Elige una ficha" : "Elige una ficha o arrástrala aquí"/);
  assert.match(priceScanner, /\{mobile \? \(\s*<PriceCatalogSheetHeader /, 'precios: cabecera móvil propia');
  const mobileHeader = priceSheetChrome.slice(priceSheetChrome.indexOf('export const PriceCatalogSheetHeader'), priceSheetChrome.indexOf('interface PriceCatalogSheetFooterProps'));
  assert.ok(mobileHeader.length > 0 && !mobileHeader.includes('activeModel') && !mobileHeader.includes('<p'), 'precios: cabecera móvil sin modelo ni subtítulo');
  assert.match(priceScanner, /\$\{mobile \? "" : " max-h-\[380px\] overflow-y-auto"\}/, 'precios: sin scroll anidado en móvil');
  assert.match(uploadStep, /mobile \? \(\s*<p className="font-bold text-sm">Elige un PDF o una imagen<\/p>/);
  assert.match(uploadStep, /\{!mobile && <div className="flex justify-end pt-2">/, 'analizar va en el pie fijo');
  assert.match(offersCss, /html\[data-mobile-shell\] \.scanner-sheet \{[^}]*height: 100dvh;\s*max-height: 100dvh;/);
  assert.match(offersCss, /html\[data-mobile-shell\] \.scanner-sheet-foot \{[^}]*padding: 10px 16px calc\(10px \+ env\(safe-area-inset-bottom\)\);/);
  assert.match(offersCss, /\.scanner-sheet-foot \.scanner-sheet-primary \{ order: -1; width: 100%; min-height: var\(--ms-control-h\);/, 'principal primero y a todo el ancho');
  assert.match(offersCss, /html\[data-mobile-shell\] \.scanner-sheet-check \{[^}]*width: 44px;\s*height: 44px;/);
  assert.match(offersCss, /html\[data-mobile-shell\] \.equipment-offers \{[^}]*height: 100dvh;/, 'precios del equipo a pantalla completa');
  assert.match(offersCss, /html\[data-mobile-shell\] \.offers-footer \{ padding: 10px 16px calc\(10px \+ env\(safe-area-inset-bottom\)\);/);
});

// Propuestas en el shell móvil: pestañas sin recorte (campana en el menú ⋯ y avisos a ancho seguro), camino táctil
// completo sin arrastre ni clic derecho, lista apilada, filtros en hoja y orden del resumen. Escritorio y Electron
// conservan su marcado: todo cuelga de `useShellMode() === 'mobile'` o de `[data-shell='mobile']`.
await section('MobileProposals', async () => {
  const read = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8');
  // ── 1. Cabecera de la propuesta ─────────────────────────────────────────────────────────────────────────────────────
  const header = read('../components/common/Header.tsx');
  assert.match(header, /useShellMode\(\) === 'mobile'/);
  assert.match(header, /mobile \? <NotificationDropdown controlled=\{\{ open: noticesOpen, onClose: \(\) => setNoticesOpen\(false\) \}\} \/> : <NotificationDropdown \/>/, 'móvil: la campana sale de la barra; escritorio sin cambios');
  assert.match(header, /\{mobile && \(\s*<button[\s\S]{0,200}setNoticesOpen\(true\)[\s\S]{0,900}Avisos del equipo/, 'los avisos se abren desde el menú ⋯');
  for (const tab of ['Resumen', 'Simulador', 'Documento']) assert.ok(header.includes(tab), tab);
  assert.match(header, /min-h-\[30px\][^']*mobile-hit/, 'pestañas compactas con área táctil ampliada');
  const notices = read('../components/common/NotificationDropdown.tsx');
  assert.match(notices, /w-\[calc\(100vw-16px\)\]/, 'avisos a ancho seguro: nunca se salen por la izquierda a 320/360 px');
  assert.match(notices, /\{!sheet && <button/, 'sin campana propia cuando la abre el menú ⋯');
  assert.match(notices, /aria-label="Cerrar avisos"[^>]*w-11 h-11/, 'cierre táctil de 44 px');
  // ── 2. Inicio: filtros, vista, ayuda de arrastre ────────────────────────────────────────────────────────────────────
  const dashboard = read('../components/dashboard/DashboardView.tsx');
  assert.match(dashboard, /useShellMode\(\) === 'mobile'/);
  assert.match(dashboard, /mobile \? 'dashboard-mobile p-4' : 'p-6 lg:p-8'/, 'margen de 16 px en móvil');
  assert.match(dashboard, /mobile \? 'dashboard-filters-sheet' : 'absolute right-0 mt-3 w-80 md:w-96 rounded-3xl'/, 'filtros en hoja a todo el ancho');
  assert.match(dashboard, /mobile \? 'min-h-11' : 'min-h-8'/, 'Tarjetas/Lista de 44 px');
  assert.match(dashboard, /\{!mobile && <p[^>]*>Para enlazar,[\s\S]*?Clic derecho para organizar el grupo\.<\/p>\}/, 'sin ayuda de arrastre ni clic derecho en móvil');
  assert.match(dashboard, /<ProjectDocumentList projects=\{filteredAndSortedProjects\} stacked=\{mobile\} \/>/);
  const css = read('../components/dashboard/mobileDashboard.css');
  assert.match(css, /\[data-shell='mobile'\] \.dashboard-filters-sheet \{[^}]*position: fixed;[^}]*width: 100%;[^}]*max-height: 100dvh;/);
  assert.doesNotMatch(css, /@media[^{]*width/, 'sin media queries por ancho (Electron en pantalla dividida)');
  assert.match(css, /\[data-shell='mobile'\] \.mobile-tree-body\.mobile-tree-sheet \{[^}]*position: fixed;[^}]*height: 100dvh;/, 'carpetas en hoja a pantalla completa');
  assert.match(css, /\.mobile-tree-sheet-body \.custom-scrollbar \{ max-height: none; overflow: visible; \}/, 'un solo desplazamiento en el árbol');
  assert.match(css, /html\[data-mobile-shell\] \.mobile-picker-sheet-close \{[^}]*width: 44px; height: 44px;/);
  assert.doesNotMatch(css, /(^|\n)\s*\.mobile-sheet\b/, 'sin selectores .mobile-sheet sin ámbito que colisionen con modales comunes');
  // ── 3. Camino táctil: organizar grupo y mover a carpeta desde ⋯; chip del grupo al tocar ───────────────────────────
  const actions = read('../components/dashboard/ProjectActionsMenu.tsx');
  assert.match(actions, /\{mobile && <button role="menuitem"[^\n]*requestProposalGroupDialog\(project\.id\)[^\n]*Organizar grupo…<\/button>\}/);
  assert.match(actions, /\{mobile && <button role="menuitem"[^\n]*setMovingToFolder\(true\)[^\n]*Mover a carpeta…<\/button>\}/);
  assert.match(actions, /mobile \? 'h-11 w-11' : 'h-9 w-9'/, 'menú ⋯ de 44 px');
  const moveSheet = read('../components/dashboard/MoveToFolderSheet.tsx');
  assert.match(moveSheet, /moveProjectToFolder\(project\.id, folderId\)/, 'reutiliza la acción del árbol (soltar sobre carpeta)');
  assert.match(moveSheet, /role="dialog" aria-modal="true"/);
  assert.match(moveSheet, /event\.key === 'Escape'/);
  const groups = read('../features/proposals/ProposalGroupControls.tsx');
  assert.match(groups, /export function requestProposalGroupDialog\(id:string\)/);
  assert.match(groups, /\{mobile \? \(\s*<button type="button" className="proposal-group-trigger"[^\n]*\n\s*onClick=\{[^\n]*requestProposalGroupMenu/, 'el chip abre su menú al tocar');
  assert.match(groups, /title="Clic derecho o Shift\+F10 para organizar enlaces"/, 'escritorio conserva el chip con su ayuda');
  const sidebar = read('../components/dashboard/sidebar/SolarCoreTreeSidebar.tsx');
  assert.match(sidebar, /\{mobile \? 'Sin propuestas' : 'Arrastra proyectos aquí'\}/);
  const tree = read('../components/layout/MobileTreePanel.tsx');
  assert.match(tree, /role="dialog" aria-modal="true"/);
  assert.match(tree, /aria-label="Cerrar carpetas y filtros"/);
  assert.match(tree, /event\.key === 'Escape'/);
  // ── 4. Lista apilada ────────────────────────────────────────────────────────────────────────────────────────────────
  const list = read('../components/dashboard/ProjectDocumentList.tsx');
  assert.match(list, /if \(stacked\)\s*return \(\s*<ul aria-label="Propuestas" className="mobile-proposal-list/, 'móvil: filas apiladas, sin la tabla min-w-[760px]');
  assert.match(list, /function ProjectDocumentStackedRow[\s\S]*kWp[\s\S]*summaryMoney\(price\)[\s\S]*<ProposalDecisionField project=\{project\} \/>/, 'nombre, kWp/precio y estado');
  assert.match(list, /min-w-\[760px\]/, 'escritorio conserva la tabla');
  // ── 5. Resumen de la propuesta ──────────────────────────────────────────────────────────────────────────────────────
  const hub = read('../components/hub/ProjectHubView.tsx');
  assert.match(hub, /\["history", mobile \? "Historial" : "Historial y versiones"\]/, 'pestaña corta en móvil');
  assert.match(hub, /<table className="summary-stack-table">/);
  const summaryCss = read('../components/hub/project-summary.css');
  assert.match(summaryCss, /\[data-shell='mobile'\] \.summary-side \{ grid-row: auto; \}/, 'el contenido de la pestaña va antes del panel lateral');
  assert.match(summaryCss, /\[data-shell='mobile'\] \.summary-identity > \.summary-actions > \.summary-primary \{ order: -1; grid-column: 1 \/ -1; \}/, 'acción principal primero a todo el ancho');
  assert.match(summaryCss, /\[data-shell='mobile'\] \.summary-tabs \{ display: grid; grid-template-columns: repeat\(3, minmax\(0, 1fr\)\);/);
  assert.match(summaryCss, /\[data-shell='mobile'\] \.summary-stack-table thead \{ display: none; \}/);
  assert.match(summaryCss, /@media \(max-width: 1000px\) \{\s*\.summary-columns \{\s*grid-template-columns: 1fr;\s*\}\s*\.summary-side \{\s*grid-row: 1;/, 'escritorio estrecho / Electron conserva su orden');
  const snapshot = read('../components/hub/components/CreateSnapshotModal.tsx');
  assert.match(snapshot, /\{mobile \? \(\s*<h3[^>]*>Crear punto de restauración<\/h3>/, 'móvil: sin «(Hito Git)» ni subtítulo');
  assert.match(snapshot, /Crear Punto de Restauración \(Hito Git\)/, 'escritorio sin cambios');
  assert.match(snapshot, /mobile \? 'w-11 h-11/, 'cierre de 44 px');
});

// Cotizaciones en el shell móvil (web < 1024 px): píldoras de carpetas en lugar del dock lateral, tarjetas táctiles en
// lugar de la tabla, el detalle como pantalla modal y estilos móviles siempre bajo `[data-shell='mobile']` (nunca por
// ancho), de modo que la web de escritorio y Electron (también en pantalla dividida) quedan intactos.
await section('MobileQuotations', async () => {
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
});

// Simulador en el shell móvil: una vista a la vez con un solo scroll, tablas legibles y controles a la densidad del shell.
// Escritorio y Electron no cambian: todo se ramifica por `useShellMode() === 'mobile'` o por clases `sim-m-*`.
await section('MobileSimulator', async () => {
  const read = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8');
  const view = read('../components/simulator/SimulatorView.tsx');
  const sidebar = read('../components/simulator/sidebar/ParameterSidebar.tsx');
  const css = read('../components/simulator/mobileViews.css');
  const quote = read('../components/simulator/tabs/QuotationEquipmentsTab.tsx');
  const matrix = read('../components/simulator/tabs/CostMatrixTable.tsx');
  const energy = read('../components/simulator/tabs/EnergyAnalysisTab.tsx');
  const finance = read('../components/simulator/tabs/FinancialReturnTab.tsx');
  const paramRow = read('../components/simulator/params/ui/ParamRow.tsx');
  const infoTip = read('../components/simulator/params/ui/InfoTip.tsx');
  const select = read('../components/simulator/sidebar/SearchableEquipmentSelect.tsx');
  // --- P0: selector segmentado de 4 modos y un único scroll vertical ---
  assert.match(view, /const mobile = useShellMode\(\) === 'mobile'/);
  for (const label of ['Parámetros', 'Energía', 'Cotización', 'Retorno']) assert.ok(view.includes(`label: '${label}'`), label);
  assert.match(view, /role="tablist" aria-label="Vista del simulador"/);
  assert.match(view, /<ParameterSidebar \{\.\.\.sidebarProps\} mobile=\{mobile\} hidden=\{mobile && mobilePane !== 'parametros'\} \/>/, 'los parámetros quedan montados en la misma posición del árbol al cruzar 1024 px y ocultos fuera de su modo');
  assert.match(view, /hidden=\{mobile && mobilePane === 'parametros'\}[\s\S]{0,120}data-sim-results=\{mobile \? '' : undefined\}/, 'resultados ocultos mientras se editan parámetros en móvil');
  assert.match(view, /aria-label="Deshacer"[^\n]*sim-m-icon-button/);
  assert.match(view, /aria-label="Rehacer"[^\n]*sim-m-icon-button/);
  assert.match(css, /\.sim-m-icon-button \{[^}]*width: var\(--ms-control-h\);[^}]*height: var\(--ms-control-h\);/);
  assert.match(css, /\.sim-m-segment \{[^}]*min-height: 32px;/);
  assert.match(css, /\[data-simulator-root\]\[data-sim-mobile\] > aside \{[^}]*max-height: none;/, 'anula los 44dvh de la pantalla partida');
  assert.match(css, /\.sim-m-pane\[hidden\] \{ display: none !important; \}/);
  assert.match(css, /\.sim-m-pane \{[^}]*overflow-y: auto;/);
  assert.doesNotMatch(css, /@media[^{]*width/, 'sin media queries por ancho (Electron en pantalla dividida)');
  // Un único árbol para ambos shells: conserva las clases de escritorio y el panel redimensionable sin desmontar el panel al cruzar 1024 px.
  assert.match(view, /className=\{mobile \? 'sim-m-root' : 'flex-1 flex overflow-hidden min-h-0 bg-slate-100'\}/);
  assert.match(sidebar, /role=\{mobile \? 'tabpanel' : undefined\}[\s\S]*style=\{mobile \? undefined : \{ width: parameterSidebarCssWidth\(sidebarWidth\) \}\}/);
  assert.match(sidebar, /title="Arrastra para cambiar el ancho de la barra de parámetros"/, 'el asa de escritorio sigue igual');
  // --- Tema oscuro coherente en los resultados móviles ---
  assert.match(css, /\[data-shell='mobile'\]\.dark \[data-sim-results\] \{ background: var\(--ms-bg\)/);
  assert.match(css, /\[data-shell='mobile'\]\.dark \[data-sim-results\] :is\(\.bg-white/);
  // --- P0: desglose de la cotización sin recortes ---
  assert.doesNotMatch(quote, /"w-\[380px\]/, 'sin ancho fijo de 380 px');
  assert.match(quote, /w-full max-w-\[380px\]/);
  assert.match(quote, /mobile \? 'p-3 sim-m-quote' : 'p-8'/);
  assert.match(quote, /mobile \? 'grid-cols-1 gap-2 px-1' : 'grid-cols-2 gap-4 px-2'/);
  assert.match(css, /\.sim-m-breakdown > div > :last-child \{[^}]*white-space: nowrap;/);
  // --- Matriz de costos: una moneda en 3 columnas, selector de 44 px ---
  assert.match(matrix, /mobile && requestedCurrency === 'ALL' \? 'USD' : requestedCurrency/);
  assert.match(matrix, /<th className="py-2\.5 px-2">Producto<\/th>[\s\S]*Cant\.[\s\S]*Total \{currency === 'USD'/);
  assert.match(matrix, /min-h-\[44px\] rounded-lg text-sm font-extrabold/);
  // --- Energía: lista mensual editable, sin tabla horizontal ---
  assert.match(energy, /mobile \? \(\s*<div className="sim-m-months">/);
  assert.match(energy, /inputMode="decimal"[\s\S]{0,300}w-full min-h-\[44px\][^"]*text-base/);
  // --- Retorno: columna «Año» fija ---
  assert.match(finance, /sim-m-sticky-table sim-m-cashflow/);
  assert.match(css, /\.sim-m-sticky-table :is\(th, td\):first-child \{[^}]*position: sticky;[^}]*left: 0;/);
  // --- ParamRow, InfoTip y selector de equipos ---
  assert.match(paramRow, /mobile \? 'grid grid-cols-1 gap-1\.5' : 'grid grid-cols-\[minmax\(0,1fr\)_172px\] items-center gap-2\.5'/);
  assert.match(infoTip, /onClick=\{touch \? \(\) => setPinned\(\(value\) => !value\) : undefined\}/, 'tocar abre y cierra');
  assert.match(infoTip, /before:-inset-3/, 'área táctil de 44 px');
  assert.match(infoTip, /touch && window\.innerWidth === lastWidth/, 'un resize de solo altura (barra del navegador) no lo cierra');
  assert.match(select, /sim-m-select fixed inset-0 z-\[70\] flex h-\[100dvh\] flex-col/);
  assert.match(select, /createPortal\(menu, document\.body\)/);
  assert.match(select, /aria-label="Cerrar" onClick=\{closeToTrigger\} className="flex h-11 w-11/);
  assert.match(select, /min-h-\[44px\] text-base/, 'buscador a 16 px');
  // --- Sin textos de arrastre ni subtítulos en la vista móvil del simulador ---
  const mobileBranch = view.slice(view.indexOf('if (mobile) {'), view.indexOf('\n  return (\n    <div key={activeProjectId} data-simulator-root="" className='));
  assert.doesNotMatch(mobileBranch, /Arrastra|clic derecho/i);
});

done();
