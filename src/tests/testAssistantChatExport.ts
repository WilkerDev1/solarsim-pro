// Exportación del chat con su registro: la sesión anota cada turno (rondas, razonamiento, herramientas con argumentos,
// resultado y duración, reintentos, cierre) y `buildChatExport` lo escribe en Markdown con una sección por petición del
// usuario. Un fallo reintentado con éxito queda en el registro marcado como recuperado. Nunca sale la clave ni un adjunto.
import assert from 'node:assert/strict';
import { useSimulationStore } from '../store/useSimulationStore';
import { BENCHMARK_PROJECT } from '../engine/referenceCase';
import { DEFAULT_EQUIPMENT_CATALOG } from '../data/defaultEquipmentCatalog';
import { DEFAULT_SIMULATION_SETTINGS } from '../store/defaultSimulationSettings';
import { DEFAULT_AGENT_POLICY } from '../store/slices/agentSlice';
import { DEFAULT_FEATURE_SETTINGS } from '../../shared/applicationFeatures';
import { EMPTY_UNDO_HISTORY } from '../store/undo/projectUndoJournal';
import { ScriptedLlm } from './support/scriptedLlm';
import { resetAssistantToolPorts } from '../features/agentTools/appAssistant/ports';
import { createAssistantSession, type SessionAssistantMessage } from '../features/assistant/session/assistantSession';
import { appendThought, buildChatExport, chatExportFileName, finishToolEntry, logValue, type TurnLogEntry } from '../features/assistant/chatExport';
import { turnChangeCards } from '../features/assistant/panelState';
import type { ProjectSimulation } from '../types';

// ── 1. Piezas puras ────────────────────────────────────────────────────────────────────────────────────────────────────
assert.deepEqual(logValue({ a: 1, cards: [{ x: 1 }], nested: { inlineData: 'AAAA', keep: true } }), { a: 1, nested: { keep: true } }, 'sin tarjetas ni datos en línea');
const big = logValue({ text: 'x'.repeat(500) }, 100) as { truncated: boolean; chars: number; preview: string };
assert.equal(big.truncated, true);
assert.equal(big.preview.length, 100);
assert.deepEqual(appendThought(appendThought([], 1, 'Busco '), 2, 'el equipo.'), [{ at: 1, type: 'thought', text: 'Busco el equipo.' }], 'el razonamiento seguido se junta');
{
  const running: TurnLogEntry[] = [{ at: 100, type: 'tool', callId: 'c0', name: 'edit_proposal', args: {}, status: 'running' }];
  const done = finishToolEntry(running, 'c0', { at: 350, status: 'error', error: { code: 'x', message: 'y' }, response: { status: 'error', cards: [] } });
  assert.deepEqual(done, [{ at: 100, type: 'tool', callId: 'c0', name: 'edit_proposal', args: {}, status: 'error', ms: 250, error: { code: 'x', message: 'y' }, response: { status: 'error' } }]);
}
assert.equal(chatExportFileName(new Date(2026, 11, 3, 9, 5)), 'solarsim-chat-20261203-0905.md');

// ── 2. La sesión deja el registro y el Markdown lo cuenta por petición ─────────────────────────────────────────────────
const store = useSimulationStore;
const base: ProjectSimulation = { ...structuredClone(BENCHMARK_PROJECT), id: 'exp-base', syncStatus: 'local_only' };
store.setState({
  appAssistantEnabled: true, workspaceScope: 'local', projects: [structuredClone(base)], activeProjectId: 'exp-base', activeView: 'simulator',
  equipmentCatalog: structuredClone(DEFAULT_EQUIPMENT_CATALOG), deletedEquipmentIds: [], equipmentConflicts: {}, sessionGeneration: 0,
  defaultSimulationSettings: DEFAULT_SIMULATION_SETTINGS, localFeatureSettings: { ...DEFAULT_FEATURE_SETTINGS },
  agentPolicy: DEFAULT_AGENT_POLICY, agentActivity: [], pendingAgentActions: [], undoHistory: EMPTY_UNDO_HISTORY, canUndo: false, canRedo: false,
  geminiApiKey: 'CLAVE-SECRETA-DE-PRUEBA', geminiModel: 'gemini-4-hydrogen',
  syncSettings: { ...store.getState().syncSettings, currentUser: null, authToken: null, autoSyncEnabled: false },
});
resetAssistantToolPorts();
const llm = new ScriptedLlm([
  // Turno 1: una edición mal formada (falla) y su reintento correcto (se aplica).
  { thought: 'Subo el margen con una ruta.', functionCalls: [{ id: 'a', name: 'edit_proposal', args: { proposalId: 'exp-base', ops: [{ op: 'set', path: 'specs.noExiste', valueJson: '1' }] } }] },
  { functionCalls: [{ id: 'b', name: 'edit_proposal', args: { proposalId: 'exp-base', title: 'Margen al 30 %', ops: [{ op: 'set_margin_pct', pct: 30 }] } }] },
  { text: 'Listo: margen al 30 %.' },
  // Turno 2: solo texto.
  { text: 'De nada.' },
]);
let turn = 0;
const session = createAssistantSession({ createClient: () => llm, newTurnId: () => `turn-${++turn}`, sleep: async () => {} });
session.connectPorts();
await session.send('Sube el margen al 30 %');
await session.send('Gracias');
llm.assertDone();

const messages = session.getState().messages;
const first = messages[1] as SessionAssistantMessage;
assert.equal(first.outcome, 'finished');
const kinds = first.log!.map((entry) => entry.type);
assert.deepEqual(kinds, ['round', 'thought', 'tool', 'round', 'tool', 'round', 'text', 'closed'], 'el registro sigue el orden real del turno');
const tools = first.log!.filter((entry): entry is Extract<TurnLogEntry, { type: 'tool' }> => entry.type === 'tool');
assert.equal(tools[0].status, 'error');
assert.ok(tools[0].error?.message, 'el fallo lleva su mensaje');
assert.deepEqual((tools[0].args as { ops: unknown[] }).ops, [{ op: 'set', path: 'specs.noExiste', valueJson: '1' }], 'con los argumentos exactos');
assert.equal(tools[1].status, 'applied');
assert.equal(typeof tools[1].ms, 'number');
assert.ok((tools[1].response as { changes: unknown[] }).changes.length > 0, 'y el resultado que recibió el modelo');
assert.equal((tools[1].response as { cards?: unknown }).cards, undefined);
// El fallo reintentado con éxito no es un fallo del turno (punto 1) pero sigue en el registro.
assert.deepEqual(first.turn.summary?.failedTools, []);
assert.deepEqual(turnChangeCards(first).map((card) => card.input.status), ['applied']);

const markdown = buildChatExport(messages, {
  exportedAt: '2026-12-03T12:00:00.000Z', appVersion: '9.9.9', model: 'gemini-4-hydrogen', permissionProfile: 'live-edit', view: 'simulator',
  systemInstruction: 'INSTRUCCIÓN DE PRUEBA con ``` dentro', tools: [{ name: 'edit_proposal', kind: 'draft', title: 'Editar propuesta' }],
});
assert.match(markdown, /^# Conversación con el asistente de SolarSim\n/);
assert.equal(markdown.match(/^## Petición \d+$/gm)?.length, 2, 'una sección por petición del usuario');
assert.match(markdown, /## Petición 1\n\n### Usuario — \d{4}-\d\d-\d\dT[^\n]*\n\n> Sube el margen al 30 %/);
assert.match(markdown, /### Asistente — turno `turn-1`/);
assert.match(markdown, /\*\*Razonamiento\*\*\n\n> Subo el margen con una ruta\./);
assert.match(markdown, /\*\*Herramienta `edit_proposal`\*\* \(`c0`\) → \*\*error\*\* en \d+ ms — `invalid_edits`/);
assert.match(markdown, /"path": "specs\.noExiste"/, 'los argumentos van en JSON');
assert.match(markdown, /\*\*Herramienta `edit_proposal`\*\* \(`c1`\) → \*\*applied\*\*/);
assert.match(markdown, /`edit_proposal` \(`c0`\): `invalid_edits` — [^\n]* — \*\*recuperado\*\*/, 'el fallo reintentado se marca recuperado');
assert.match(markdown, /#### Respuesta final\n\nListo: margen al 30 %\./);
assert.match(markdown, /## Petición 2\n\n### Usuario[^\n]*\n\n> Gracias/);
assert.match(markdown, /#### Errores\n\n_Ninguno\._/, 'el segundo turno no tuvo errores');
assert.match(markdown, /## Anexo: herramientas declaradas\n\n- `edit_proposal` \(draft\) — Editar propuesta/);
assert.match(markdown, /## Anexo: instrucción de sistema\n\n````text\nINSTRUCCIÓN DE PRUEBA con ``` dentro\n````/, 'la valla del bloque no se rompe');
assert.ok(!markdown.includes('CLAVE-SECRETA-DE-PRUEBA'), 'la clave nunca sale en la exportación');
assert.ok(markdown.indexOf('## Petición 1') < markdown.indexOf('## Petición 2'));

console.log('testAssistantChatExport: ok');
