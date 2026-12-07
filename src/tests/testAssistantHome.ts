// Portada del asistente (shell móvil): los accesos salen de `homeActions`, respetan la política de cotizaciones y la
// propuesta abierta, y la superficie móvil nunca se guarda.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NO_PROPOSAL_REASON, PROPOSAL_SUMMARY_ACTION, homeContextFor, homeModel, homeProposalStatus, homeQuickActions, homeViewActions, performHomeAction } from '../features/assistant/homeActions';
import { AssistantHomePrompts, AssistantHomeView } from '../features/assistant/components/AssistantHome';
import { serializeSimulationStore } from '../store/persistence/serializeSimulationStore';
import { proposalActionBlock } from '../domain/proposalCompleteness';
import { base, resetStore, s, store } from './support/shellFixture';

const ids = (actions: { id: string }[]) => actions.map((action) => action.id);
const byId = <T extends { id: string }>(actions: T[], id: string) => actions.find((action) => action.id === id)!;

// ── 1. Destinos: política de cotizaciones ────────────────────────────────────────────────────────────────────────────────
const open = { quotations: true, hasActiveProposal: true, proposalBlockedReason: null };
assert.deepEqual(ids(homeViewActions(open)), ['proposals', 'simulator', 'pdf-preview', 'quotations', 'clients', 'company', 'catalog', 'settings']);
assert.deepEqual(ids(homeViewActions({ ...open, quotations: false })), ['proposals', 'simulator', 'pdf-preview', 'clients', 'company', 'catalog', 'settings'], 'sin cotizaciones si la política las oculta');
assert.deepEqual(homeViewActions(open).map((action) => action.label), ['Propuestas', 'Simulador', 'Vista previa PDF', 'Cotizaciones', 'Clientes', 'Empresa', 'Catálogo', 'Ajustes']);
assert.ok(homeViewActions(open).every((action) => !action.disabledReason));

// ── 2. Propuesta abierta: sin ella, Simulador y Vista previa PDF dicen por qué no están ──────────────────────────────────
const closed = { quotations: true, hasActiveProposal: false };
assert.deepEqual(ids(homeViewActions(closed).filter((action) => action.disabledReason)), ['simulator', 'pdf-preview']);
assert.equal(byId(homeViewActions(closed), 'simulator').disabledReason, NO_PROPOSAL_REASON);
assert.deepEqual(ids(homeQuickActions(open)), ['new-proposal', 'scan-datasheet', 'scan-price-list', 'proposal-pdf', 'proposal-link']);
assert.deepEqual(ids(homeQuickActions(closed).filter((action) => action.disabledReason)), ['proposal-pdf', 'proposal-link']);
// Incompleta: el PDF y el enlace llevan el motivo de `proposalActionBlock`; crear y escanear siguen disponibles.
const blocked = homeQuickActions({ ...open, proposalBlockedReason: 'Completa la propuesta.' });
assert.equal(byId(blocked, 'proposal-pdf').disabledReason, 'Completa la propuesta.');
assert.equal(byId(blocked, 'proposal-link').disabledReason, 'Completa la propuesta.');
assert.ok(!byId(blocked, 'new-proposal').disabledReason && !byId(blocked, 'scan-datasheet').disabledReason);

// ── 3. Contexto desde el store: la propuesta en la papelera no cuenta como abierta ───────────────────────────────────────
resetStore();
assert.deepEqual(homeContextFor(s(), true), { quotations: true, hasActiveProposal: true, proposalBlockedReason: null });
assert.equal(homeContextFor({ projects: [{ ...structuredClone(base), isDeleted: true }], activeProjectId: base.id }, true).hasActiveProposal, false);
assert.equal(homeContextFor({ projects: [], activeProjectId: 'no-existe' }, false).hasActiveProposal, false);
const incomplete = { ...structuredClone(base), monthlyConsumption: Array(12).fill(0) };
assert.match(homeContextFor({ projects: [incomplete], activeProjectId: base.id }, true).proposalBlockedReason ?? '', /Falta el consumo/);
assert.equal(proposalActionBlock(incomplete).blocked, true);

// ── 4. Ejecutar: abrir una vista pasa a la superficie `view`; un modal no la cambia; nada toca la propuesta activa ───────
resetStore({ activeView: 'dashboard', mobileSurface: 'chat', isTrashActive: true });
assert.equal(performHomeAction(byId(homeViewActions(open), 'simulator'), s()), true);
assert.deepEqual([s().activeView, s().mobileSurface, s().activeProjectId, s().isTrashActive], ['simulator', 'view', base.id, false]);
store.setState({ mobileSurface: 'chat' });
assert.equal(performHomeAction(byId(homeViewActions(open), 'catalog'), s()), true);
assert.deepEqual([s().isSettingsModalOpen, s().settingsActiveTab, s().mobileSurface, s().activeView], [true, 'equipment', 'chat', 'simulator']);
store.setState({ isSettingsModalOpen: false });
performHomeAction(byId(homeQuickActions(open), 'new-proposal'), s());
performHomeAction(byId(homeQuickActions(open), 'scan-datasheet'), s());
performHomeAction(byId(homeQuickActions(open), 'scan-price-list'), s());
performHomeAction(byId(homeQuickActions(open), 'proposal-link'), s());
assert.deepEqual([s().isNewProjectModalOpen, s().isAIDatasheetModalOpen, s().isAIPriceCatalogModalOpen, s().isShareModalOpen, s().mobileSurface], [true, true, true, true, 'chat']);
performHomeAction(byId(homeQuickActions(open), 'proposal-pdf'), s());
assert.deepEqual([s().activeView, s().mobileSurface], ['pdf-preview', 'view']);
performHomeAction(PROPOSAL_SUMMARY_ACTION, s());
assert.deepEqual([s().activeView, s().activeProjectId], ['project-hub', base.id]);
// Deshabilitado: no hace nada.
resetStore({ activeView: 'dashboard' });
assert.equal(performHomeAction(byId(homeViewActions(closed), 'simulator'), s()), false);
assert.deepEqual([s().activeView, s().mobileSurface], ['dashboard', 'chat']);

// ── 5. `mobileSurface` no se persiste ────────────────────────────────────────────────────────────────────────────────────
assert.equal(s().mobileSurface, 'chat');
s().setMobileSurface('view');
assert.equal(s().mobileSurface, 'view');
const persisted = serializeSimulationStore(s());
assert.ok(!('mobileSurface' in persisted), 'la superficie móvil no entra en lo guardado');
assert.ok(!JSON.stringify(Object.keys(persisted)).includes('mobileSurface'));
assert.ok(!/mobileSurface/.test(readFileSync(new URL('../store/persistence/serializeSimulationStore.ts', import.meta.url), 'utf8')));
assert.equal(persisted.activeView, 'dashboard', 'la vista activa sí');

// ── 6. Portada: saludo, orbe estático, propuesta, tira de acciones rápidas y accesos; sin emojis ──────────────────
const user = { name: 'Wilker Capellán', organizationName: 'Electsun' };
const model = homeModel({ projects: [structuredClone(base)], activeProjectId: base.id, currentUser: user }, true);
assert.equal(model.greeting, 'Hola, Wilker');
assert.ok(!('subtitle' in model), 'sin subtítulo de organización sobre el saludo');
assert.deepEqual([model.proposal?.name, model.proposal?.code, model.proposal?.completeness], [base.client.name, base.client.projectId, 'Completa']);
assert.match(model.proposal!.capacity, /^[\d.]+ kWp$/);
const status = homeProposalStatus(incomplete);
assert.deepEqual([status.incomplete, status.completeness], [true, 'Incompleta: falta 1 dato']);
assert.equal(homeProposalStatus({ ...structuredClone(base), specs: { ...base.specs, panels: [] } }).capacity, '', 'sin paneles no se inventa una potencia');
const empty = homeModel({ projects: [], activeProjectId: '', currentUser: null }, false);
assert.deepEqual([empty.greeting, empty.proposal], ['Hola', null]);

// Tarjetas de acción rápida: solo icono y título corto; sin descripciones ni etiquetas decorativas.
assert.deepEqual(homeQuickActions(open).map((action) => action.title ?? action.label), ['Nueva propuesta', 'Escanear ficha', 'Escanear precios', 'PDF de la propuesta', 'Enlace de la propuesta']);
assert.ok(homeQuickActions(open).every((action) => !('hint' in action) && !('tag' in action)), 'sin descripción ni categoría');

const prompted = { suggestions: ['Crea una propuesta'], hasProposal: true, onPick() {}, onAttach() {} };
const html = (m: typeof model, variant: 'screen' | 'panel') => renderToStaticMarkup(createElement(AssistantHomeView, { model: m, variant, onRun() {}, onOpenProposal() {}, ...(variant === 'screen' ? { prompts: prompted } : {}) }));
const QUICK = ['Nueva propuesta', 'Escanear ficha técnica', 'Escanear lista de precios', 'PDF de la propuesta', 'Enlace de la propuesta'];
// Panel de escritorio y Electron: saludo, titular, propuesta abierta y fichas (sin accesos a vistas: están en el dock).
const panel = html(model, 'panel');
assert.ok(panel.includes('Hola, Wilker') && !panel.includes('Electsun') && !panel.includes('Espacio local'));
assert.ok(panel.includes(base.client.name) && panel.includes(base.client.projectId!) && panel.includes(model.proposal!.capacity));
assert.ok(panel.includes('Completa') && !panel.includes('aria-disabled'));
assert.ok(panel.includes('¿Qué preparamos <span>hoy?</span>'), 'titular a dos tonos');
assert.ok(panel.includes('Acciones rápidas') && !panel.includes('Ideas') && !panel.includes('Simulador'));
const panelEmpty = html(empty, 'panel');
assert.ok(panelEmpty.includes('Ninguna propuesta abierta') && !panelEmpty.includes('IA sin configurar'));
assert.ok(html(homeModel({ projects: [incomplete], activeProjectId: base.id }, true), 'panel').includes('data-state="incomplete"'));
// Pantalla principal móvil: una frase y píldoras. Sin repetir la propuesta (barra superior) ni los destinos (cajón).
const screen = html(model, 'screen');
assert.ok(screen.includes('<h3 class="assistant-home-headline">Hola, Wilker. <span>¿Qué preparamos hoy?</span></h3>'));
for (const gone of [base.client.name, base.client.projectId!, 'assistant-home-proposal', 'Ninguna propuesta abierta', 'Simulador', 'Clientes', 'Ajustes']) assert.ok(!screen.includes(gone), `la portada móvil no repite «${gone}»`);
for (const label of ['Adjuntar factura', 'Ideas']) assert.ok(screen.includes(label), label);
assert.ok(!screen.includes('Crea una propuesta'), 'las sugerencias, plegadas bajo «Ideas»');
const barSource = readFileSync(new URL('../components/layout/MobileTopBar.tsx', import.meta.url), 'utf8');
assert.ok(barSource.includes('PROPOSAL_SUMMARY_ACTION') && /project\.incomplete &&[^\n]*Incompleta/.test(barSource), 'la barra abre el resumen y avisa de lo incompleto');
const screenEmpty = html(empty, 'screen');
for (const out of [panel, screen, panelEmpty, screenEmpty]) {
  for (const label of QUICK) assert.ok(out.includes(`aria-label="${label}`), label);
  for (const gone of ['SolarSim IA en línea', 'Listo para empezar', 'assistant-home-capsule', 'assistant-home-lede', 'Propuestas FV y BESS', 'assistant-home-card-tag', 'assistant-orb-halo', '<small'])
    assert.ok(!out.includes(gone), `sin «${gone}» en la portada`);
  assert.ok(!/\p{Extended_Pictographic}/u.test(out), 'sin emojis: los iconos son de lucide-react');
}
for (const out of [panelEmpty, screenEmpty]) {
  assert.equal((out.match(/aria-disabled="true"/g) ?? []).length, 2, 'PDF y Enlace');
  assert.ok(out.includes(`aria-label="PDF de la propuesta. ${NO_PROPOSAL_REASON}"`), 'la acción deshabilitada dice por qué (solo en aria-label)');
  assert.equal(out.split(NO_PROPOSAL_REASON).length - 1, 2, 'el motivo no se pinta como texto visible');
}

// Sugerencias flotantes sobre el compositor.
const prompts = (hasProposal: boolean) => renderToStaticMarkup(createElement(AssistantHomePrompts, { suggestions: ['Crea una propuesta'], hasProposal, onPick() {}, onAttach() {} }));
assert.ok(prompts(true).includes('Adjuntar una factura') && prompts(true).includes('Crea una propuesta'));
assert.ok(prompts(false).includes('Crear desde una factura'));

// Acciones rápidas: fichas compactas que fluyen en filas (todas a la vista, sin desplazamiento horizontal ni rejilla de
// tarjetas iguales); sin degradados de texto ni bordes gruesos; orbe completamente estático.
const css = readFileSync(new URL('../features/assistant/agentPanels.css', import.meta.url), 'utf8');
const homeCss = css.slice(css.indexOf('.assistant-home {'), css.indexOf('/* ── Detalles del turno'));
assert.ok(!/grid-template-columns: repeat/.test(homeCss), 'sin rejilla de tarjetas iguales');
assert.ok(!/background-clip: text|border-left: [3-9]px/.test(homeCss), 'sin degradados de texto ni bordes izquierdos gruesos');
assert.match(homeCss, /\.assistant-home-quick \{[^}]*display: flex;[^}]*flex-wrap: wrap/);
assert.ok(!/\.assistant-home-quick \{[^}]*overflow-x: auto/.test(homeCss), 'sin tira que esconda tarjetas fuera de la pantalla');
assert.match(homeCss, /font-variant-numeric: tabular-nums/);
const allCss = css + readFileSync(new URL('../features/assistant/mobileAgent.css', import.meta.url), 'utf8');
assert.ok(!/assistant-orb[^{]*\{[^}]*animation/.test(allCss) && !/@keyframes assistant-orb/.test(allCss), 'orbe estático: sin animaciones');
assert.ok(!/assistant-home-capsule|assistant-home-lede|assistant-home-card-tag|assistant-orb-halo/.test(allCss), 'sin estilos de piezas eliminadas');

console.log('testAssistantHome: OK');
