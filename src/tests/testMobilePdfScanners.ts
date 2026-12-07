// Shell móvil: vista previa del PDF (hoja modal de controles, reordenar sin arrastre, barra del editor y avisos) y escáneres de
// IA / precios del equipo a pantalla completa. Fija lo esencial del contrato; el escritorio y Electron conservan su marcado.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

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

console.log('✓ testMobilePdfScanners');
