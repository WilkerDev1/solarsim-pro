// Navegación del shell móvil: «Chat» vuelve a la conversación desde cualquier vista (también la vista previa del PDF) sin
// cambiar la vista ni la propuesta activas y sin reiniciar la conversación; abrir una vista desde el chat tampoco la toca.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openAssistant } from '../features/assistant/assistantEntry';
import { homeViewActions, performHomeAction } from '../features/assistant/homeActions';
import { effectiveMobileSurface } from '../features/shell/shellMode';
import { assistantVisibleIn } from '../features/assistant/assistantScope';
import { assistantBadge } from '../features/assistant/panelState';
import { base, conversationSnapshot, resetStore, s, sessionWithConversation, store } from './support/shellFixture';

const session = await sessionWithConversation('Borrador a medias');
const conversation = conversationSnapshot(session);
const same = (label: string) => {
  const now = conversationSnapshot(session);
  assert.equal(now.messages, conversation.messages, `${label}: los mismos mensajes`);
  assert.equal(now.draft, 'Borrador a medias', `${label}: el borrador`);
};

// ── 1. Volver al Chat desde cada vista ───────────────────────────────────────────────────────────────────────────────────
for (const view of ['pdf-preview', 'simulator', 'project-hub', 'dashboard', 'clients-hub', 'companies-hub', 'quotations-hub'] as const) {
  resetStore({ activeView: view, mobileSurface: 'view' });
  session.setPanelOpen(false);
  openAssistant('dock-menu', { session });
  assert.equal(s().mobileSurface, 'chat', `${view}: se ve la conversación`);
  assert.equal(s().activeView, view, `${view}: la vista activa no cambia`);
  assert.equal(s().activeProjectId, base.id, `${view}: la propuesta activa no cambia`);
  assert.equal(session.getState().panelOpen, true);
  same(view);
}

// ── 2. Del chat a una vista y de vuelta ──────────────────────────────────────────────────────────────────────────────────
resetStore({ activeView: 'dashboard', mobileSurface: 'chat' });
const views = homeViewActions({ quotations: true, hasActiveProposal: true });
performHomeAction(views.find((action) => action.id === 'pdf-preview')!, s());
assert.deepEqual([s().activeView, s().mobileSurface, s().activeProjectId], ['pdf-preview', 'view', base.id]);
same('abrir la vista previa');
openAssistant('dock-menu', { session });
assert.deepEqual([s().activeView, s().mobileSurface, s().activeProjectId], ['pdf-preview', 'chat', base.id]);
same('volver al chat');

// ── 3. Desde la papelera o con el asistente apagado: pedir el chat lo trae sin cambiar de propuesta ──────────────────────
resetStore({ activeView: 'dashboard', isTrashActive: true, mobileSurface: 'view', appAssistantEnabled: false });
const available = () => s().appAssistantEnabled && !s().isTrashActive && assistantVisibleIn(s().activeView, { quotations: true });
assert.equal(effectiveMobileSurface({ surface: 'chat', assistantAvailable: available() }), 'view', 'sin asistente, solo la vista');
openAssistant('dock-menu', { session });
assert.deepEqual([s().mobileSurface, s().isTrashActive, s().appAssistantEnabled, s().activeProjectId], ['chat', false, true, base.id]);
assert.equal(effectiveMobileSurface({ surface: s().mobileSurface, assistantAvailable: available() }), 'chat');
same('desde la papelera');

// ── 4. La insignia del botón «Chat» es la del asistente ──────────────────────────────────────────────────────────────────
assert.deepEqual(assistantBadge({ busy: true, unseen: false, queued: null }), { kind: 'working', label: 'trabajando' });
assert.equal(assistantBadge({ busy: false, unseen: true, queued: null }).kind, 'unseen');
assert.equal(assistantBadge({ busy: false, unseen: false, queued: null }).kind, null);

// ── 5. Las piezas: barra superior, cajón y vistas ────────────────────────────────────────────────────────────────────────
const read = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8');
const bar = read('../components/layout/MobileTopBar.tsx');
assert.match(bar, /data-pdf-chrome=""/, 'la barra nunca se imprime ni se exporta');
assert.match(bar, /onClick=\{\(\) => openAssistant\('dock-menu'\)\}/, '«Chat» usa la entrada del asistente');
assert.match(bar, /assistantBadge\(ai\)/);
assert.ok(!/setActiveView|setActiveProject\b/.test(bar), 'la barra no cambia de vista ni de propuesta por su cuenta');
assert.match(bar, /aria-haspopup="dialog"/);
const drawer = read('../components/layout/MobileNavDrawer.tsx');
assert.match(drawer, /role="dialog"/);
assert.match(drawer, /aria-modal="true"/);
assert.match(drawer, /e\.key === 'Escape'[\s\S]{0,120}onClose\(\)/, 'Escape cierra el cajón');
assert.match(drawer, /e\.key !== 'Tab'/, 'trampa de foco');
assert.match(drawer, /setAttribute\('inert', ''\)/, 'el fondo queda inerte');
assert.match(drawer, /target\?\.focus\(\)/, 'devuelve el foco');
// F5b: Escape nunca detiene el turno; el cajón no conoce la sesión ni su cancelación.
assert.ok(!/assistantSession|session\.cancel|\.cancel\(/.test(drawer), 'el cajón no puede detener el turno del asistente');
for (const piece of ['Papelera', 'Tema oscuro', "openSettingsModal('home')", 'toggleSidebarTheme', 'homeViewActions']) assert.ok(drawer.includes(piece), piece);
assert.match(drawer, /state\.session === 'reauth_required'[\s\S]{0,80}Sesión expirada/, 'la fila de cuenta avisa de la sesión expirada');
const header = read('../components/common/Header.tsx');
assert.match(header, /useShellMode\(\) === 'mobile'/);
for (const tab of ['Resumen', 'Simulador', 'Documento']) assert.ok(header.includes(tab), tab);
const pdf = read('../components/pdf/PDFProposalView.tsx');
assert.match(pdf, /transform: `scale\(\$\{scale\}\)`/, 'la escala va en el contenedor del lienzo');
assert.ok(!/pdf-page[^\n]*scale|scale[^\n]*\.pdf-page'/.test(pdf.replace(/^\s*(\/\*|\*|\/\/).*$/gm, '')), 'nunca en .pdf-page');
assert.match(pdf, /className="pdf-mobile-sheet"[^\n]*data-pdf-chrome=""/);
assert.match(pdf, /aria-expanded=\{controlsOpen\}/);
const exporter = read('../components/pdf/export/exportProposalPdf.ts');
assert.match(exporter, /transform: 'none'/, 'la hoja clonada para exportar no hereda la escala');
const css = read('../index.css') + read('../features/assistant/chat.css') + read('../features/assistant/agentPanels.css') + read('../features/assistant/mobileAgent.css');
assert.match(css, /--mobile-topbar-h: 56px/);
assert.match(css, /\[data-shell='mobile'\] \.assistant-fullscreen \{[^}]*padding-top: env\(safe-area-inset-top\);[^}]*padding-bottom: max\(env\(safe-area-inset-bottom\), var\(--kb-inset, 0px\)\)/);
assert.match(css, /\[data-shell='mobile'\] \.assistant-fullscreen \.chat-composer textarea \{[^}]*font-size: 16px/);
// Objetivos táctiles de 44 px como mínimo en lo que se toca en el shell móvil.
for (const selector of ['.mobile-topbar-button', '.mobile-topbar-chat', '.mobile-topbar-context', '.mobile-drawer-list button', '.mobile-tree-toggle, .pdf-mobile-sheet-toggle', "[data-shell='mobile'] .assistant-home-views button", "[data-shell='mobile'] .assistant-home-card", "[data-shell='mobile'] .assistant-prompt-strip button", "[data-shell='mobile'] .voice-sheet-stop", "[data-shell='mobile'] .voice-sheet-close"]) {
  const rule = css.slice(css.indexOf(`\n${selector} {`)).split('}')[0];
  const size = Number(rule.match(/min-height: (\d+)px/)?.[1] ?? rule.match(/\bheight: (\d+)px/)?.[1]);
  assert.ok(size >= 44, `${selector}: ${size} px`);
}
assert.match(css, /\.assistant-fullscreen \.chat-composer \.chat-send \{ width: 44px; height: 44px;/);
assert.match(css, /\.assistant-fullscreen \.chat-msg-action \{ width: 44px; height: 44px;/);
// Capas y foco en móvil (hallazgos B1 y menores): Ajustes y ClientOutdatedNotice quedan sobre el chat (z-50) y con left-0,
// AppAssistant se oculta con Ajustes abierto, el cajón no roba foco a un modal recién abierto y PDFProposalView solo lee ancho en ScaledDocumentCanvas.
const settingsModal = read('../components/settings/SettingsModal.tsx');
const settingsWorkspace = read('../components/settings/SettingsWorkspace.tsx');
assert.match(settingsModal, /<SettingsWorkspace/);
assert.match(settingsWorkspace, /left-0 z-50/, 'Ajustes móvil ocupa todo el ancho y queda por encima del chat (z-45) y barra (z-46)');
assert.match(settingsWorkspace, /aria-label="Cerrar ajustes"/, 'Ajustes móvil incluye botón táctil de cierre');
const appAssistant = read('../features/assistant/components/AppAssistant.tsx');
assert.match(appAssistant, /!state\.isTrashActive && !state\.isSettingsModalOpen/, 'el chat fullscreen se oculta cuando Ajustes está abierto');
const outdatedNotice = read('../components/common/ClientOutdatedNotice.tsx');
assert.doesNotMatch(outdatedNotice, /\bz-40\b/, 'ClientOutdatedNotice no queda detrás del chat móvil (z-45)');
assert.match(drawer, /root\.contains\(active\)/, 'el cajón solo devuelve foco si no se movió a un modal');
store.setState({ mobileSurface: 'chat' });

console.log('testMobileNavigation: OK');
