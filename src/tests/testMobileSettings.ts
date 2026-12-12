// Ajustes en el móvil, en dos niveles (índice → sección), sin tocar el escritorio: la web ≥ 1024 px y Electron pintan
// exactamente el espacio de trabajo de siempre con la barra lateral (caracterizado contra el marcado anterior).
import './support/cssStub';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createElement, type ComponentType } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { SettingsWorkspace } from '../components/settings/SettingsWorkspace';
import { resolveSettingsSection, settingsSections, type SettingsSectionId } from '../components/settings/settingsNavigation';
import { initialSettingsMobileLevel, settingsEscapeAction, settingsIndexStatus, settingsScrollKey } from '../components/settings/settingsMobileNav';
import { settingsEscapeCloses } from '../components/settings/settingsEscape';
import type { SettingsTab } from '../store/types';

const read = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8');
const sections = Object.fromEntries(settingsSections.map(({ id }) => [id, () => createElement('p', null, `contenido ${id}`)])) as unknown as Record<SettingsSectionId, ComponentType>;
const render = (props: { tab: SettingsTab; mobile: boolean; isDark?: boolean; indexStatus?: ReturnType<typeof settingsIndexStatus>; accountLabel?: string }) =>
  renderToStaticMarkup(createElement(SettingsWorkspace, { open: true, isDark: false, onClose: () => {}, onToggleTheme: () => {}, sections, ...props }));

// ── 1. Escritorio: el mismo marcado que antes del rediseño móvil, en claro y oscuro ──────────────────────────────────────
for (const theme of ['light', 'dark'] as const) {
  const golden = read(`./golden/settings-desktop-shell-${theme}.html`).trimEnd();
  assert.equal(render({ tab: 'account', mobile: false, isDark: theme === 'dark' }), golden, `escritorio ${theme}: SettingsSidebar intacta`);
}
const desktop = render({ tab: 'account', mobile: false });
assert.ok(desktop.includes('Categorías de configuración') && desktop.includes('Volver a SolarSim'), 'barra lateral de escritorio');
assert.ok(!/settings-m-|Volver a Ajustes|Cerrar ajustes/.test(desktop), 'escritorio sin cromo móvil');
assert.equal(render({ tab: 'home', mobile: false }), desktop, 'escritorio: «home» es Cuenta');
assert.equal(render({ tab: 'account', mobile: false, indexStatus: { cuenta: { text: 'Sesión expirada', tone: 'warn' } } }), desktop, 'el estado del índice no existe en escritorio');
assert.equal(render({ tab: 'closed' as SettingsTab, mobile: false }).length > 0, true);
assert.equal(renderToStaticMarkup(createElement(SettingsWorkspace, { open: false, tab: 'account', mobile: true, isDark: false, onClose: () => {}, onToggleTheme: () => {}, sections })), '', 'cerrado no pinta nada');

// ── 2. Navegación pura: alias, nivel inicial, Escape y desplazamiento ───────────────────────────────────────────────────
assert.equal(resolveSettingsSection('home'), 'cuenta');
for (const [tab, id] of [['ai', 'integraciones'], ['sync', 'integraciones'], ['cloudflare', 'cloudflare'], ['equipment', 'catalogo'], ['account', 'cuenta'], ['agents', 'agentes'], ['features', 'funciones']] as const) {
  assert.equal(resolveSettingsSection(tab), id, tab);
  assert.equal(initialSettingsMobileLevel(tab), 'section', `${tab}: el enlace directo entra en la sección`);
}
assert.equal(initialSettingsMobileLevel('home'), 'index', 'el cajón abre el índice');
assert.equal(settingsEscapeAction({ mobile: true, level: 'section' }), 'back', 'Escape en una sección vuelve al índice');
assert.equal(settingsEscapeAction({ mobile: true, level: 'index' }), 'close', 'Escape en el índice cierra');
assert.equal(settingsEscapeAction({ mobile: false, level: 'section' }), 'close', 'Escape en escritorio cierra, como siempre');
assert.equal(settingsScrollKey('index', 'catalogo'), 'index');
assert.equal(settingsScrollKey('section', 'catalogo'), 'catalogo', 'cada sección guarda su desplazamiento');
// Un Escape dentro de un modal hijo (aria-modal o <dialog open>) no llega a Ajustes, tampoco en el móvil.
const insideModal = { closest: (selector: string) => (/aria-modal/.test(selector) ? {} : null) };
assert.equal(settingsEscapeCloses({ key: 'Escape', defaultPrevented: false, target: insideModal }), false);
assert.deepEqual(settingsIndexStatus({ sessionStatus: 'reauth_required', hasAiKey: false }), { cuenta: { text: 'Sesión expirada', tone: 'warn' }, integraciones: { text: 'Sin clave', tone: 'muted' } });
assert.deepEqual(settingsIndexStatus({ sessionStatus: 'active', hasAiKey: true }), {}, 'sin estado cuando no aporta');

// ── 3. Móvil, nivel 1: índice agrupado con filas táctiles, sin subtítulos ───────────────────────────────────────────────
const index = render({ tab: 'home', mobile: true, indexStatus: { cuenta: { text: 'Sesión expirada', tone: 'warn' } }, accountLabel: 'Ana' });
assert.match(index, /data-settings-shell="mobile"/);
assert.match(index, /data-settings-level="index"/);
assert.ok(!index.includes('SettingsSidebar') && !index.includes('Categorías de configuración') && !index.includes('Tu espacio de trabajo'), 'sin la barra lateral ni su bajada');
assert.match(index, /<h2 tabindex="-1">Ajustes<\/h2>/);
for (const group of ['Personal', 'Aplicación', 'Administración']) assert.ok(index.includes(`>${group}</h3>`), group);
for (const { id, label } of settingsSections) assert.match(index, new RegExp(`data-section="${id}"[^>]*>.*?${label}`), `${id} en el índice`);
assert.equal((index.match(/class="settings-m-row"/g) ?? []).length, settingsSections.length + 2, 'filas de secciones, tema y cuenta');
assert.match(index, /aria-label="Cerrar ajustes"/);
assert.match(index, /role="switch" aria-checked="false"/, 'interruptor de tema en el pie');
assert.match(index, /data-tone="warn">Sesión expirada/);
assert.ok(index.includes('>Ana<'), 'cuenta en el pie');
assert.ok(!/contenido /.test(index), 'el índice no monta ninguna sección');
assert.ok(!/<p[^>]*>(?!contenido)[^<]{40,}<\/p>/.test(index), 'sin párrafos explicativos');

// ── 4. Móvil, nivel 2: sección con ← y ✕ de 44 px y un único cuerpo desplazable ─────────────────────────────────────────
const section = render({ tab: 'ai', mobile: true });
assert.match(section, /data-settings-level="section"/);
assert.match(section, /aria-label="Volver a Ajustes"/);
assert.match(section, /<h2 tabindex="-1">IA e integraciones<\/h2>/);
assert.match(section, /aria-label="Cerrar ajustes"/);
assert.match(section, /<main aria-label="IA e integraciones" class="settings-m-scroll settings-m-section">/);
const index2 = section.indexOf('data-settings-level');
assert.ok(index2 > 0 && section.includes('<div class="hidden" hidden="">'), 'el índice queda montado y oculto (sin .flex que pise [hidden])');

// ── 5. Las piezas en el código y el CSS ──────────────────────────────────────────────────────────────────────────────────
const workspace = read('../components/settings/SettingsWorkspace.tsx');
assert.match(workspace, /hidden=\{activeSection !== item\.id\}/, 'las secciones visitadas siguen montadas (borradores)');
assert.match(workspace, /scrollPositions\.current\.set\(/, 'guarda el desplazamiento de cada nivel');
assert.match(workspace, /scrollPositions\.current\.get\(/, 'y lo recupera');
assert.match(workspace, /settingsEscapeAction\(\{ mobile, level \}\) === 'back'/);
assert.match(workspace, /if \(!settingsEscapeCloses\(event\)\) return;/, 'los modales hijos se quedan su Escape');
assert.match(workspace, /querySelectorAll<HTMLElement>\('\.mobile-topbar'\)[\s\S]{0,200}setAttribute\('inert', ''\)/, 'la barra superior queda inerte');
assert.ok(!/aria-modal/.test(workspace), 'Ajustes no es aria-modal: si lo fuera, su propio Escape quedaría bloqueado');
const app = read('../App.tsx');
assert.match(app, /aria-hidden=\{isSettingsModalOpen \|\| viewCovered \|\| undefined\} \{\.\.\.\(isSettingsModalOpen \? \{ inert: '' \} : \{\}\)\}/, 'la vista queda inerte detrás de Ajustes');
const drawer = read('../components/layout/MobileNavDrawer.tsx');
assert.match(drawer, /openSettingsModal\('home'\)/, 'el cajón abre el índice de Ajustes');
const css = read('../index.css');
for (const rule of ['.settings-m-icon {', '.settings-m-row {']) {
  const body = css.slice(css.indexOf(`\n${rule}`)).split('}')[0];
  const size = Number(body.match(/min-height: (\d+)px/)?.[1] ?? body.match(/\bheight: (\d+)px/)?.[1]);
  assert.ok(size >= (44), `${rule} ${size}px`);
}
assert.match(css, /\[data-settings-shell='mobile'\] \[data-settings-section-head\] \{ display: none; \}/, 'sin cabeceras duplicadas en móvil');
assert.match(css, /\.settings-m-section \{ padding: 12px 12px calc\(20px \+ max\(env\(safe-area-inset-bottom\), var\(--kb-inset, 0px\)\)\); \}/);
assert.match(css, /html\[data-mobile-shell\] :is\(input:not\(\[type='checkbox'\], \[type='radio'\], \[type='range'\], \[type='color'\]\), select, textarea\) \{ font-size: 16px; \}/, 'sin zoom de iOS');
for (const piece of ['.mobile-sheet {', 'height: 100dvh;', '.mobile-sheet-body { flex: 1; min-height: 0; max-height: none; overflow-y: auto; overscroll-behavior: contain;', 'max(12px, env(safe-area-inset-bottom), var(--kb-inset, 0px))']) assert.ok(css.includes(piece), piece);
// Ajustes › Cuenta ya no registra organizaciones (Solo Electsun): solo inicio de sesión y el texto para pedir cuenta.
const profileSection = read('../components/settings/sections/ProfileSection.tsx');
assert.ok(!/registerUser|Crear Cuenta de Empresa|authMode/.test(profileSection), 'sin pestaña de registro');
assert.match(profileSection, /\{NO_ACCOUNT_TEXT\}/);
// Cada sección marca su cabecera para ocultarla en móvil.
for (const file of ['ProfileSection', 'SimulationPreferencesSection', 'ApplicationFeaturesSection', 'EquipmentSection', 'IntegrationsSection', 'CloudflareProposalsSection', 'BackupSection'])
  assert.match(read(`../components/settings/sections/${file}.tsx`), /data-settings-section-head/, `${file}: cabecera marcada`);

// ── 6. ImportConflictModal por encima de Ajustes (z-50) en el móvil ──────────────────────────────────────────────────────
const conflict = read('../components/common/ImportConflictModal.tsx');
assert.match(conflict, /z-\[60\]/, 'ImportConflictModal queda sobre Ajustes');
assert.ok(!/className="[^"]*\bz-50\b/.test(conflict), 'sin la capa z-50 de antes');
assert.match(conflict, /mobile-sheet/);

// ── 7. Secciones de Ajustes: tarifas en tarjetas, modales accesibles y «Ver historial web» que navega de verdad ───────────
const tariffs = read('../components/settings/sections/TariffPreferencesPanel.tsx');
assert.match(tariffs, /mobile && \([\s\S]{0,500}data-tariff-cards=""/, 'tarifas como tarjetas en el móvil');
assert.match(tariffs, /!mobile && \(\s*<div className="border border-slate-200\/80[^"]*rounded-2xl overflow-hidden/, 'la tabla de escritorio sigue igual');
assert.match(tariffs, /grid grid-cols-2 gap-3/, 'cuatro campos en dos columnas');
const aiTariff = read('../components/settings/sections/AITariffResolutionModal.tsx');
assert.match(aiTariff, /role="dialog"\s+aria-modal="true"/, 'AITariffResolutionModal es aria-modal (su Escape no cierra Ajustes)');
assert.match(aiTariff, /mobile-sheet /);
assert.match(aiTariff, /mobile-sticky-foot/, 'acciones de aplicar fijas sobre el área segura');
const cloudflare = read('../components/settings/sections/CloudflareProposalsSection.tsx');
assert.equal((cloudflare.match(/aria-modal="true"/g) ?? []).length, 2, 'las confirmaciones son aria-modal');
assert.match(cloudflare, /\) : mobile \? \(\s*<CloudflareHistoryCards/, 'historial en tarjetas en el móvil');
assert.match(read('../components/settings/sections/CloudflareHistoryCards.tsx'), /<ul aria-label="Historial de propuestas web"[\s\S]*grid h-11 w-11/, 'tarjetas con acciones de 44 px');
const qr = read('../components/settings/sections/ShareQrDialog.tsx');
assert.match(qr, /role="dialog" aria-modal="true"/, 'el QR es aria-modal');
assert.match(qr, /mobile-sheet /, 'el QR es una hoja en el móvil');
assert.match(cloudflare, /mobile-toast/);
const integrations = read('../components/settings/sections/IntegrationsSection.tsx');
assert.match(integrations, /onClick=\{\(\) => openSettingsSection\('cloudflare'\)\}/, '«Ver historial web» navega a Propuestas web');
assert.ok(!/scrollIntoView/.test(integrations), 'sin scrollIntoView sobre una sección oculta');
assert.match(read('../components/settings/settingsNavigationContext.ts'), /createContext<\(id: SettingsSectionId\) => void>/);
const equipment = read('../components/common/EquipmentManagerSettingsTab.tsx');
assert.match(equipment, /\{mobile \? \([\s\S]{0,800}layout="card"/, 'catálogo en tarjetas en el móvil');
assert.match(equipment, /min-w-\[690px\]/, 'la tabla de escritorio se conserva');
assert.match(read('../components/common/equipment/CatalogEquipmentRow.tsx'), /if \(layout === "card"\)[\s\S]{0,2000}min-h-\[44px\]/);
const editor = read('../components/common/EquipmentEditorModal.tsx');
for (const piece of ['mobile-sheet suppliers-workspace', 'mobile-sheet-head', 'mobile-sheet-body', 'mobile-sheet-foot']) assert.ok(editor.includes(piece), `EquipmentEditorModal: ${piece}`);
assert.match(read('../components/settings/sections/OrganizationSection.tsx'), /cc-table-cards[\s\S]*data-label="Acciones"/, 'miembros e invitaciones en tarjetas');
assert.match(read('../components/settings/sections/OrganizationSection.tsx'), /<p data-settings-subtitle="">/, 'sin la explicación de roles en móvil');

// ── 8. Clientes, Empresa y Papelera ──────────────────────────────────────────────────────────────────────────────────────
const clientsHub = read('../components/clients/ClientsHubView.tsx');
assert.match(clientsHub, /const mobileLevel = creating \|\| active \? 'detail' : 'list';/, 'Clientes: lista → detalle');
assert.match(clientsHub, /className="cl-back"[\s\S]{0,120}Clientes/, '← Clientes');
const clientsCss = read('../components/clients/clients-hub.css');
assert.match(clientsCss, /\[data-shell='mobile'\] \.clients-hub\[data-mobile-level='list'\] main,\n\[data-shell='mobile'\] \.clients-hub\[data-mobile-level='detail'\] aside \{ display: none; \}/);
assert.match(clientsCss, /\.cl-table-cards thead \{ display: none; \}/, 'propuestas del cliente en tarjetas');
const company = read('../components/companies/CompanyProfileHubView.tsx');
assert.match(company, /useState<"sections" \| "list" \| "detail">\("sections"\)/, 'Empresa: secciones → membretes → editor');
assert.match(company, /label: "Membretes"/, '← Membretes');
assert.match(company, /data-save-bar=\{dirty \? "" : undefined\}/, 'barra de guardar con cambios');
const companyCss = read('../components/companies/company-center.css');
assert.match(companyCss, /\.cc-actions\[data-save-bar\] \{[^}]*position: sticky;[^}]*max\(12px, env\(safe-area-inset-bottom\), var\(--kb-inset, 0px\)\)/);
const trash = read('../components/dashboard/TrashView.tsx');
assert.match(trash, /if \(mobile\) \{[\s\S]{0,600}<h1[^>]*>Papelera<\/h1>/, 'Papelera: cabecera compacta');
assert.match(trash, /confirmAction\(\{/, 'vaciar confirma con el diálogo común (aria-modal, Escape)');
assert.match(app, /mobile \? !isTrashActive && <MobileTreePanel>/, 'sin explorador sobre la papelera');

// ── 9. Diálogos transversales ────────────────────────────────────────────────────────────────────────────────────────────
assert.match(read('../components/common/ConfirmDialog.tsx'), /mobile-dialog[\s\S]*mobile-actions/);
assert.match(read('../features/session/components/ReauthDialog.tsx'), /mobile-dialog[\s\S]*mobile-actions/);
const share = read('../components/common/ShareProposalModal.tsx');
assert.match(share, /grid grid-cols-4 gap-2 \[\[data-mobile-shell\]_&\]:grid-cols-2/, 'vigencia en 2 × 2');
assert.match(share, /event\.key === 'Escape'[\s\S]{0,80}onClose\(\)/, 'Escape cierra Compartir');
const newProject = read('../components/common/NewProjectModal.tsx');
assert.match(newProject, /role="dialog"\s+aria-modal="true"/);
assert.match(newProject, /mobile-sticky-foot/);
assert.match(read('../components/common/ClientOutdatedNotice.tsx'), /mobile-bottom-notice/);
assert.match(css, /\.mobile-bottom-notice \{ bottom: calc\(16px \+ max\(env\(safe-area-inset-bottom\), var\(--kb-inset, 0px\)\)\); \}/);
assert.match(read('../features/session/components/CloudRestrictionHint.tsx'), /mobile-touch/);
assert.match(css, /html\[data-mobile-shell\] \.mobile-touch \{ min-height: var\(--ms-control-h\); \}/);

console.log('testMobileSettings: OK');
