// Paridad de escritorio: la web con 1024 px o más y Electron comparten exactamente la interfaz de escritorio. El cromo móvil
// (AssistantHome, MobileTopBar, MobileNavDrawer) solo existe en el shell móvil, que a su vez no monta el dock principal.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { shellChrome, shellMode } from '../features/shell/shellMode';
import { assistantPanelLayout } from '../features/assistant/panelLayout';
import { AssistantPanel } from '../features/assistant/components/AppAssistant';
import { assistantSession } from '../features/assistant/session/assistantSession';
import { resetStore } from './support/shellFixture';

const read = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8');
const app = read('../App.tsx');

// ── 1. Qué monta cada shell ──────────────────────────────────────────────────────────────────────────────────────────────
const desktop = shellChrome('desktop');
assert.equal(desktop.assistantHome || desktop.mobileTopBar || desktop.mobileNavDrawer, false, 'escritorio: sin cromo móvil');
assert.equal(desktop.primaryDock, true);
assert.equal(shellChrome('mobile').primaryDock, false, 'móvil: sin dock principal');
// App.tsx monta cada pieza solo con su bandera de `shellChrome`, y el cromo móvil es diferido (el escritorio no lo descarga).
assert.match(app, /\{chrome\.primaryDock && <PrimaryIconDock \/>\}/);
assert.match(app, /\{chrome\.mobileTopBar && \(\s*<Suspense fallback=[^\n]*\n\s*<MobileTopBar /);
assert.match(app, /\{chrome\.mobileNavDrawer && \(\s*<Suspense fallback=[^\n]*\n\s*<MobileNavDrawer /);
assert.equal((app.match(/<PrimaryIconDock\b/g) ?? []).length, 1);
assert.equal((app.match(/<MobileTopBar\b/g) ?? []).length, 1);
assert.equal((app.match(/<MobileNavDrawer\b/g) ?? []).length, 1);
assert.match(app, /const MobileTopBar = lazy\(/);
assert.match(app, /const MobileNavDrawer = lazy\(/);
assert.match(app, /const shell = useShellMode\(\);\s*const chrome = shellChrome\(shell\);/);
assert.match(app, /data-shell=\{shell\}/);
// Escritorio conserva su raíz; el alto dinámico (100dvh) es solo del móvil.
assert.match(app, /mobile \? 'h-\[100dvh\] w-screen flex flex-col' : 'h-screen w-screen flex flex-row'/);
// AssistantHome solo se importa desde el panel del asistente: pantalla principal en móvil, portada compacta en el panel.
assert.ok(!/AssistantHome/.test(app));
const panelSource = read('../features/assistant/components/AppAssistant.tsx');
assert.match(panelSource, /!ai\.messages\.length && <AssistantHome variant=\{fullscreen \? 'screen' : 'panel'\} prompts=/);
assert.ok(!/ChatSuggestions|ChatThinking|m\.thinking/.test(panelSource), 'sin el estado vacío antiguo ni el razonamiento del modelo');

// ── 2. El panel del asistente: web ≥ 1024 px idéntico a Electron; `fullscreen` solo en móvil ─────────────────────────────
const views = ['dashboard', 'simulator', 'project-hub', 'pdf-preview', 'clients-hub', 'companies-hub', 'quotations-hub', 'quotation-editor'];
for (const view of views) {
  for (const viewportWidth of [1024, 1100, 1280, 1366, 1440, 1600, 1920, 2560]) {
    for (const panelWidth of [undefined, 280, 420, 900]) {
      for (const parameterSidebarWidth of [undefined, 380, 600]) {
        const input = { view, viewportWidth, panelWidth, parameterSidebarWidth };
        const electron = assistantPanelLayout({ ...input, shell: shellMode({ viewportWidth, isElectron: true }) });
        const web = assistantPanelLayout({ ...input, shell: shellMode({ viewportWidth, isElectron: false }) });
        assert.deepEqual(web, electron, `${view} a ${viewportWidth} px`);
        assert.deepEqual(web, assistantPanelLayout(input), 'sin shell, el resultado de siempre');
        assert.notEqual(web.mode, 'fullscreen');
      }
    }
  }
  for (const viewportWidth of [360, 390, 768, 1023]) {
    // Electron estrecho (pantalla dividida): acoplado o flotante como siempre; nunca la pantalla completa.
    const narrowElectron = assistantPanelLayout({ view, viewportWidth, shell: shellMode({ viewportWidth, isElectron: true }) });
    assert.deepEqual(narrowElectron, assistantPanelLayout({ view, viewportWidth }), `Electron ${view} a ${viewportWidth}`);
    assert.notEqual(narrowElectron.mode, 'fullscreen');
    assert.equal(assistantPanelLayout({ view, viewportWidth, shell: shellMode({ viewportWidth, isElectron: false }) }).mode, 'fullscreen', `web ${view} a ${viewportWidth}`);
  }
}

// ── 3. Montaje real del panel: en escritorio, la portada compacta del panel; en móvil, la pantalla principal ─────────────
resetStore({ activeView: 'dashboard' });
assistantSession().setPanelOpen(true);
const render = (viewportWidth: number, isElectron: boolean, surface: 'chat' | 'view' = 'chat') =>
  renderToStaticMarkup(createElement(AssistantPanel, { layout: assistantPanelLayout({ view: 'dashboard', viewportWidth, shell: shellMode({ viewportWidth, isElectron }) }), surface }));
const webDesktop = render(1280, false);
assert.equal(webDesktop, render(1280, true), 'web a 1280 px pinta lo mismo que Electron');
assert.ok(webDesktop.includes('data-variant="panel"') && !webDesktop.includes('assistant-fullscreen'), 'escritorio: portada compacta, sin pantalla completa');
assert.ok(!webDesktop.includes('aria-label="Vistas"'), 'escritorio: sin accesos a vistas (ya están en la barra lateral)');
assert.ok(webDesktop.includes('assistant-prompt-strip') && webDesktop.includes('Cerrar asistente') && webDesktop.includes('Ampliar chat'));
assert.equal(render(800, true), render(1280, true), 'Electron estrecho: el mismo panel flotante');
const mobile = render(390, false);
assert.ok(mobile.includes('assistant-fullscreen') && mobile.includes('assistant-widget-fullscreen') && mobile.includes('data-variant="screen"') && mobile.includes('assistant-home-pill'));
assert.ok(!mobile.includes('aria-label="Vistas"') && !mobile.includes('assistant-prompt-strip'), 'móvil: las vistas viven en el cajón y las sugerencias en «Ideas»');
assert.ok(!mobile.includes('Cerrar asistente') && !mobile.includes('assistant-fab'), 'móvil: sin botón flotante ni cierre');
assert.match(mobile, /enterKeyHint="send"|enterkeyhint="send"/);
assert.ok(!/enterkeyhint/i.test(webDesktop));
// Con la superficie en la vista, el panel queda montado y oculto (no desmontado).
assert.match(render(390, false, 'view'), /^<div class="assistant-widget assistant-widget-fullscreen"[^>]*hidden=""/);
// La superficie no existe en escritorio: el mismo marcado con `view`.
assert.equal(render(1280, false, 'view'), webDesktop);

console.log('testWebDesktopParity: OK');
