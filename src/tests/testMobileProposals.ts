// Propuestas en el shell móvil: pestañas sin recorte (campana en el menú ⋯ y avisos a ancho seguro), camino táctil
// completo sin arrastre ni clic derecho, lista apilada, filtros en hoja y orden del resumen. Escritorio y Electron
// conservan su marcado: todo cuelga de `useShellMode() === 'mobile'` o de `[data-shell='mobile']`.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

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

console.log('testMobileProposals: OK');
