// Cruzar 1024 px (en ambos sentidos) es solo un cambio de cromo: misma vista, misma propuesta, misma conversación y borrador,
// y el panel del asistente no se remonta (su clave y su sitio en el árbol no dependen del shell).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { shellChrome, shellMode } from '../features/shell/shellMode';
import { assistantPanelLayout } from '../features/assistant/panelLayout';
import { assistantPanelKey } from '../features/assistant/assistantScope';
import { assistantOwner } from '../features/assistant/tools';
import { AssistantPanel } from '../features/assistant/components/AppAssistant';
import { assistantSession } from '../features/assistant/session/assistantSession';
import { serializeSimulationStore } from '../store/persistence/serializeSimulationStore';
import { base, conversationSnapshot, resetStore, s, sessionWithConversation } from './support/shellFixture';

resetStore({ activeView: 'pdf-preview' });
const session = await sessionWithConversation('Sube el margen al 35 %');
const before = { view: s().activeView, project: s().activeProjectId, conversation: conversationSnapshot(session), key: assistantPanelKey(assistantOwner()), persisted: JSON.stringify(serializeSimulationStore(s())) };
assert.equal(before.conversation.messages.length, 2);
assert.equal(before.conversation.draft, 'Sube el margen al 35 %');

// Redimensionar la ventana del navegador en ambos sentidos, pasando justo por el umbral.
const modes: string[] = [];
for (const viewportWidth of [1280, 1024, 1023, 800, 390, 1023, 1024, 1920, 360, 1440]) {
  const shell = shellMode({ viewportWidth, isElectron: false });
  const layout = assistantPanelLayout({ view: s().activeView, viewportWidth, shell, parameterSidebarWidth: s().sidebarWidth });
  modes.push(`${viewportWidth}:${shell}:${layout.mode}`);
  assert.equal(shellChrome(shell).primaryDock, shell === 'desktop');
  assert.equal(layout.mode === 'fullscreen', shell === 'mobile');
  assert.equal(s().activeView, before.view, `vista activa a ${viewportWidth} px`);
  assert.equal(s().activeProjectId, before.project, `propuesta activa a ${viewportWidth} px`);
  assert.equal(s().activeProjectId, base.id);
  const now = conversationSnapshot(session);
  assert.equal(now.messages, before.conversation.messages, 'los mismos mensajes (misma referencia: nada se reinició)');
  assert.equal(now.draft, before.conversation.draft);
  assert.equal(now.owner, before.conversation.owner);
  assert.equal(assistantPanelKey(assistantOwner()), before.key, 'la clave del panel no depende del shell');
  assert.equal(JSON.stringify(serializeSimulationStore(s())), before.persisted, 'cambiar de shell no escribe nada que se guarde');
}
assert.deepEqual(modes.slice(0, 4), ['1280:desktop:floating', '1024:desktop:floating', '1023:mobile:fullscreen', '800:mobile:fullscreen']);

// La clave es solo el espacio de trabajo y la sesión.
assert.equal(assistantPanelKey('local'), 'assistant|local');
const read = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8');
const panel = read('../features/assistant/components/AppAssistant.tsx');
assert.match(panel, /key=\{assistantPanelKey\(assistantOwner\(\)\)\}/);
assert.equal((panel.match(/key=\{/g) ?? []).filter(Boolean).length, (panel.match(/key=\{(m\.id|assistantPanelKey)/g) ?? []).length, 'ninguna clave nueva en el panel');
// El panel ocupa el mismo sitio del árbol en ambos shells: App lo monta una vez, sin condición de shell, y el contenedor de
// vistas tampoco cambia de sitio (solo de clases).
const app = read('../App.tsx');
assert.equal((app.match(/<AppAssistant\b/g) ?? []).length, 1);
assert.match(app, /<Suspense fallback=\{null\}>\s*<AppAssistant \/>\s*<\/Suspense>\s*<AgentRuntimeHost/);
assert.ok(!/(mobile|chrome\.\w+|shell === '\w+') (\?|&&)[^\n]*<AppAssistant/.test(app), 'AppAssistant no depende del shell');
assert.ok(!/key=\{[^}]*(shell|mobile)/.test(app), 'ninguna clave de App depende del shell');
assert.equal((app.match(/<main className=/g) ?? []).length, 1, 'un solo contenedor de vistas');

// Montaje: acoplado, flotante o a pantalla completa es el mismo elemento raíz con otra clase, y la conversación se pinta igual.
resetStore({ activeView: 'project-hub' });
const live = assistantSession();
live.setPanelOpen(true);
live.setDraft('Borrador que sobrevive');
const render = (viewportWidth: number, view = 'project-hub') =>
  renderToStaticMarkup(createElement(AssistantPanel, { projectId: base.id, layout: assistantPanelLayout({ view, viewportWidth, shell: shellMode({ viewportWidth, isElectron: false }) }) }));
const shape = (html: string) => html.replace(/<[^>]*>/g, (tag) => tag.match(/^<\/?[a-z0-9]+/i)![0]).slice(0, 40);
const [docked, floating, fullscreen] = [render(1440), render(1280, 'dashboard'), render(390)];
assert.match(docked, /^<div class="assistant-widget assistant-docked"/);
assert.match(floating, /^<div class="assistant-widget"/);
assert.match(fullscreen, /^<div class="assistant-widget assistant-widget-fullscreen"/);
for (const html of [docked, floating, fullscreen]) {
  assert.ok(html.includes('<section class="assistant-widget-panel'), 'el mismo <section> del panel');
  assert.ok(html.includes('Borrador que sobrevive'), 'el borrador sigue en el compositor');
}
assert.equal(shape(floating), shape(fullscreen), 'misma estructura de elementos al cruzar el umbral');
assert.equal(live.getState().draft, 'Borrador que sobrevive');

console.log('testShellResize: OK');
