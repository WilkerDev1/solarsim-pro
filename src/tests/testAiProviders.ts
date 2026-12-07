// Proveedor de IA activo (Gemini o Claude) en el cliente: ajustes del store y lo que se guarda, el modelo con que se llama y el
// turno del asistente, que conserva proveedor y modelo aunque se cambien en Ajustes a mitad.
import assert from 'node:assert/strict';
import { useSimulationStore } from '../store/useSimulationStore';
import { serializeSimulationStore } from '../store/persistence/serializeSimulationStore';
import { hydrateSimulationStore } from '../store/persistence/hydrateSimulationStore';
import { activeAiModel, normalizeAiProviderSettings } from '../store/slices/aiSlice';
import { DEFAULT_ANTHROPIC_MODEL, DEFAULT_GEMINI_MODEL, FALLBACK_ANTHROPIC_MODEL } from '../services/llm/models';
import { LlmError } from '../services/llm/errors';
import type { LlmRequest } from '../services/llm/types';
import { resetAssistantToolPorts } from '../features/agentTools/appAssistant/ports';
import { createAssistantSession, thinkingFor } from '../features/assistant/session/assistantSession';
import type { AiAccess } from '../features/ai/aiAccess';
import { ScriptedLlm } from './support/scriptedLlm';

const store = useSimulationStore;
const s = () => store.getState();

// ── 1. Ajustes ───────────────────────────────────────────────────────────────────────────────────────────────────────────
assert.deepEqual([s().aiProvider, s().anthropicApiKey, s().anthropicModel, s().anthropicModelChosenByUser], ['gemini', '', DEFAULT_ANTHROPIC_MODEL, false]);
s().setAnthropicModel(' claude-opus-5-5 ');
assert.deepEqual([s().anthropicModel, s().anthropicModelChosenByUser], ['claude-opus-5-5', true]);
assert.equal(activeAiModel(s()), DEFAULT_GEMINI_MODEL, 'manda el proveedor activo');
s().setAiProvider('anthropic');
assert.equal(activeAiModel(s()), 'claude-opus-5-5');
for (const model of [DEFAULT_ANTHROPIC_MODEL, '  ']) {
  s().setAnthropicModel(model);
  assert.deepEqual([s().anthropicModel, s().anthropicModelChosenByUser], [DEFAULT_ANTHROPIC_MODEL, false], 'el de fábrica (o vacío) sigue al de fábrica');
}
assert.equal(activeAiModel({ aiProvider: 'anthropic', geminiModel: 'x', anthropicModel: ' ' }), DEFAULT_ANTHROPIC_MODEL);
assert.equal(activeAiModel({ aiProvider: 'gemini', geminiModel: ' gemini-3.8-flash ', anthropicModel: 'x' }), 'gemini-3.8-flash');

// ── 2. Guardado y lectura ────────────────────────────────────────────────────────────────────────────────────────────────
s().setAnthropicApiKey('sk-ant-synthetic-0001');
s().setAnthropicModel('claude-opus-5-5');
store.setState({ organizationAiKeys: { scope: 'x', state: 'ready' } });
const saved = JSON.parse(JSON.stringify(serializeSimulationStore(s())));
assert.deepEqual([saved.aiProvider, saved.anthropicApiKey, saved.anthropicModel, saved.anthropicModelChosenByUser], ['anthropic', 'sk-ant-synthetic-0001', 'claude-opus-5-5', true]);
assert(!('organizationAiKeys' in saved), 'el estado de la organización nunca se guarda');
const hydrated = (patch: Record<string, unknown>) => {
  const state = { ...s(), ...saved, ...patch } as ReturnType<typeof s>;
  hydrateSimulationStore(state);
  return [state.aiProvider, state.geminiApiKey, state.geminiModel, state.anthropicApiKey, state.anthropicModel, state.anthropicModelChosenByUser];
};
assert.deepEqual(hydrated({ geminiApiKey: 'g', geminiModel: 'gemini-2.5-pro' }), ['anthropic', 'g', 'gemini-2.5-pro', 'sk-ant-synthetic-0001', 'claude-opus-5-5', true]);
// Una instalación que nunca vio estos ajustes sigue con Gemini, su clave y su modelo.
const missing = { aiProvider: undefined, anthropicApiKey: undefined, anthropicModel: undefined, anthropicModelChosenByUser: undefined };
assert.deepEqual(hydrated({ ...missing, geminiApiKey: 'g', geminiModel: 'gemini-2.5-pro' }), ['gemini', 'g', 'gemini-2.5-pro', '', DEFAULT_ANTHROPIC_MODEL, false]);
assert.deepEqual(normalizeAiProviderSettings({ aiProvider: 'openai', anthropicApiKey: 7, anthropicModel: {}, anthropicModelChosenByUser: 'sí' }), { aiProvider: 'gemini', anthropicApiKey: '', anthropicModel: DEFAULT_ANTHROPIC_MODEL, anthropicModelChosenByUser: false });
assert.equal(normalizeAiProviderSettings({ anthropicModel: 'claude-modelo-anterior' }).anthropicModel, DEFAULT_ANTHROPIC_MODEL, 'un modelo que nadie eligió sigue al de fábrica');

// ── 3. El turno ──────────────────────────────────────────────────────────────────────────────────────────────────────────
assert.deepEqual(thinkingFor('claude-sonnet-5-5'), { includeThoughts: true, thinkingLevel: 'medium' });
assert.deepEqual([thinkingFor(DEFAULT_GEMINI_MODEL), thinkingFor('gemini-2.5-pro')], [{ includeThoughts: true }, {}]);
const request = (llm: ScriptedLlm, index: number) => llm.calls[index].request as LlmRequest;
const start = (llm: ScriptedLlm, patch: Record<string, unknown>) => {
  store.setState({ appAssistantEnabled: true, geminiApiKey: 'synthetic-key', anthropicApiKey: 'sk-ant-synthetic-0001', geminiModel: 'gemini-2.5-pro', anthropicModel: DEFAULT_ANTHROPIC_MODEL, organizationAiKeys: null, ...patch });
  resetAssistantToolPorts();
  const opened: AiAccess[] = [];
  const session = createAssistantSession({ createClient: (access) => { opened.push(access); return llm; }, sleep: async () => {} });
  session.connectPorts();
  return { session, opened };
};
const last = (session: ReturnType<typeof start>['session']) => session.getState().messages.at(-1) as any;
const pdf = { name: 'documento.pdf', arrayBuffer: async () => new TextEncoder().encode('%PDF-1.4 sintético').buffer as ArrayBuffer };
{
  // El modelo de respaldo es del mismo proveedor.
  const llm = new ScriptedLlm([{ error: new LlmError('server', { provider: 'anthropic', status: 529 }) }, { text: 'Listo.' }]);
  const { session, opened } = start(llm, { aiProvider: 'anthropic' });
  await session.send('Hola');
  assert.equal(last(session).outcome, 'finished');
  assert.deepEqual(opened, [{ provider: 'anthropic', kind: 'local', apiKey: 'sk-ant-synthetic-0001' }]);
  assert.deepEqual([request(llm, 0).model, request(llm, 1).model], [DEFAULT_ANTHROPIC_MODEL, FALLBACK_ANTHROPIC_MODEL]);
}
for (const tool of ['extract_invoice', 'scan_document']) {
  // El proveedor cambia en Ajustes con el turno en marcha: sus rondas y la lectura del documento siguen con los del turno.
  const llm = new ScriptedLlm();
  const { session, opened } = start(llm, { aiProvider: 'gemini' });
  await session.addFiles([pdf] as never);
  const fileId = session.getState().files[0].id;
  llm.push(
    () => {
      s().setAiProvider('anthropic');
      return { functionCalls: [{ id: 'c', name: tool, args: { fileId, ...(tool === 'scan_document' ? { kind: 'datasheet' } : {}) } }] };
    },
    { error: new LlmError('rate_limited') },
    { text: 'No pude leerlo.' },
  );
  await session.send('Lee esto');
  assert.deepEqual(llm.calls.map((c) => c.method), ['stream', 'structured', 'stream'], tool);
  assert.deepEqual([0, 1, 2].map((i) => request(llm, i).model), Array(3).fill('gemini-2.5-pro'), `${tool}: un solo proveedor por turno`);
  assert.equal(opened.length, 1);
  // El siguiente ya usa el nuevo.
  llm.push({ text: 'Con Claude.' });
  await session.send('¿Y ahora?');
  assert.deepEqual([opened.at(-1)!.provider, request(llm, 3).model], ['anthropic', DEFAULT_ANTHROPIC_MODEL]);
}

console.log('AI provider settings, persistence and one provider per assistant turn passed.');
process.exit(0);
