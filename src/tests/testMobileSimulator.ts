// Simulador en el shell móvil: una vista a la vez con un solo scroll, tablas legibles y controles a la densidad del shell.
// Escritorio y Electron no cambian: todo se ramifica por `useShellMode() === 'mobile'` o por clases `sim-m-*`.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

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

console.log('Mobile simulator tests passed.');
