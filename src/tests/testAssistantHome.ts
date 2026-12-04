// Portada del asistente (shell móvil): los accesos salen de `homeActions`, respetan la política de cotizaciones y la
// propuesta abierta, y la superficie móvil nunca se guarda.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NO_PROPOSAL_REASON, PROPOSAL_SUMMARY_ACTION, homeAgentStatus, homeContextFor, homeModel, homeProposalStatus, homeQuickActions, homeViewActions, performHomeAction } from '../features/assistant/homeActions';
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

// ── 6. Portada: saludo, estado real del agente, propuesta, tira de acciones rápidas y accesos; sin emojis ──────────────────
const user = { name: 'Wilker Capellán', organizationName: 'Electsun' };
const model = homeModel({ projects: [structuredClone(base)], activeProjectId: base.id, currentUser: user }, true);
assert.equal(model.greeting, 'Hola, Wilker');
assert.equal(model.subtitle, 'Electsun');
assert.deepEqual([model.proposal?.name, model.proposal?.code, model.proposal?.completeness, model.gateNote], [base.client.name, base.client.projectId, 'Completa', '']);
assert.match(model.proposal!.capacity, /^[\d.]+ kWp$/);
const status = homeProposalStatus(incomplete);
assert.deepEqual([status.incomplete, status.completeness], [true, 'Incompleta: falta 1 dato']);
assert.equal(homeProposalStatus({ ...structuredClone(base), specs: { ...base.specs, panels: [] } }).capacity, '', 'sin paneles no se inventa una potencia');
const empty = homeModel({ projects: [], activeProjectId: '', currentUser: null }, false);
assert.deepEqual([empty.greeting, empty.subtitle, empty.proposal], ['Hola', 'Espacio local', null]);
assert.equal(empty.gateNote, 'Simulador y Vista previa PDF: abre una propuesta para usarlos.');

// Cápsula de estado: solo estados reales (conexión, IA configurada, propuesta abierta).
const online = homeAgentStatus({ aiReady: true, online: true, proposal: model.proposal });
assert.deepEqual([online.state, online.label, online.detail], ['online', 'SolarSim IA en línea', `${base.client.projectId} · ${model.proposal!.capacity}`]);
assert.deepEqual(homeAgentStatus({ aiReady: true, online: true, proposal: null }), { state: 'online', label: 'SolarSim IA en línea', detail: 'Listo para empezar' });
assert.equal(homeAgentStatus({ aiReady: false, online: true, proposal: null }).label, 'IA sin configurar');
assert.equal(homeAgentStatus({ aiReady: true, online: false, proposal: null }).state, 'offline', 'sin conexión manda sobre la IA configurada');
assert.equal(homeAgentStatus({ aiReady: true, online: true, proposal: { ...model.proposal!, code: '', capacity: '' } }).detail, base.client.name);
assert.deepEqual(homeQuickActions(open).map((action) => action.title ?? action.label), ['Nueva propuesta', 'Escanear ficha', 'Lista de precios', 'PDF', 'Enlace web']);
assert.ok(homeQuickActions(open).every((action) => action.tag), 'cada tarjeta lleva su categoría');

const html = (m: typeof model, agent = online) => renderToStaticMarkup(createElement(AssistantHomeView, { model: m, status: agent, onRun() {}, onOpenProposal() {} }));
const withProposal = html(model);
assert.ok(withProposal.includes('Hola, Wilker') && withProposal.includes('Electsun'));
assert.ok(withProposal.includes(base.client.name) && withProposal.includes(base.client.projectId!) && withProposal.includes(model.proposal!.capacity));
assert.ok(withProposal.includes('Completa') && !withProposal.includes('aria-disabled'));
assert.ok(withProposal.includes('SolarSim IA en línea') && withProposal.includes('data-state="online"'));
assert.ok(withProposal.includes('¿Qué preparamos <span>hoy?</span>'), 'titular a dos tonos');
for (const label of ['Propuestas', 'Simulador', 'Vista previa PDF', 'Cotizaciones', 'Clientes', 'Empresa', 'Catálogo', 'Ajustes', 'Nueva propuesta', 'Escanear ficha técnica', 'Escanear lista de precios', 'PDF de la propuesta', 'Enlace de la propuesta'])
  assert.ok(withProposal.includes(label), label);
const noProposal = html(empty, homeAgentStatus({ aiReady: false, online: true, proposal: null }));
assert.ok(noProposal.includes('Ninguna propuesta abierta') && noProposal.includes('Listo para empezar') && noProposal.includes('IA sin configurar') && !noProposal.includes('Cotizaciones'));
assert.equal((noProposal.match(/aria-disabled="true"/g) ?? []).length, 4, 'Simulador, Vista previa PDF, PDF y Enlace');
assert.ok(noProposal.includes(`PDF de la propuesta. ${NO_PROPOSAL_REASON}`), 'la tarjeta deshabilitada dice por qué');
assert.ok(noProposal.includes(empty.gateNote));
assert.ok(html(homeModel({ projects: [incomplete], activeProjectId: base.id }, true)).includes('data-state="incomplete"'));
assert.ok(!/\p{Extended_Pictographic}/u.test(withProposal + noProposal), 'sin emojis: los iconos son de lucide-react');
assert.ok((withProposal.match(/<svg/g) ?? []).length >= 14);

// Sugerencias flotantes sobre el compositor.
const prompts = (hasProposal: boolean) => renderToStaticMarkup(createElement(AssistantHomePrompts, { suggestions: ['Crea una propuesta'], hasProposal, onPick() {}, onAttach() {} }));
assert.ok(prompts(true).includes('Adjuntar una factura') && prompts(true).includes('Crea una propuesta'));
assert.ok(prompts(false).includes('Crear desde una factura'));

// Acciones rápidas en una tira horizontal (no una rejilla de tarjetas iguales); sin degradados de texto ni bordes gruesos.
const css = readFileSync(new URL('../features/assistant/agentPanels.css', import.meta.url), 'utf8');
const homeCss = css.slice(css.indexOf('.assistant-home {'), css.indexOf('/* ── Detalles del turno'));
assert.ok(!/grid-template-columns: repeat/.test(homeCss), 'sin rejilla de tarjetas iguales');
assert.ok(!/background-clip: text|border-left: [3-9]px/.test(homeCss), 'sin degradados de texto ni bordes izquierdos gruesos');
assert.match(homeCss, /\.assistant-home-quick \{[^}]*display: flex;[^}]*overflow-x: auto/);
assert.match(readFileSync(new URL('../features/assistant/mobileAgent.css', import.meta.url), 'utf8'), /\[data-shell='mobile'\] \.assistant-prompt-strip button \{ min-height: 44px/);
assert.match(homeCss, /font-variant-numeric: tabular-nums/);
assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{[^@]*\.assistant-orb-halo/, 'orbe estático con movimiento reducido');

console.log('testAssistantHome: OK');
