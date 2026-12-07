// Listado de modelos a través del puerto LlmClient (Ajustes → IA).
import assert from 'node:assert/strict';
import { DEFAULT_POPULAR_MODELS, geminiModelInfos } from '../services/llm/models';
import { listAvailableGeminiModels } from '../services/llm/listModels';
import { createGeminiLlmClient } from '../services/llm/geminiAdapter';
import { createAiClient } from '../features/ai/aiClient';
import { LlmError } from '../services/llm/errors';
import { ScriptedLlm } from './support/scriptedLlm';
import { transportAsFetch, type RecordedRequest } from './support/transportAsFetch';

const models = [
  { id: 'gemini-4-hydrogen', name: 'models/gemini-4-hydrogen', displayName: 'Gemini 4 Hydrogen', supportedActions: ['generateContent'] },
  { id: 'gemini-3.8-flash', name: 'models/gemini-3.8-flash', supportedActions: ['generateContent', 'countTokens'] },
  { id: 'gemini-tts', name: 'models/gemini-tts', supportedActions: ['generateContent'] },
  { id: 'gemini-embedding', name: 'models/gemini-embedding', supportedActions: ['embedContent'] },
  { id: 'imagen-4', name: 'models/imagen-4', supportedActions: ['predict'] },
];
// El filtro (solo texto, sin imagen ni voz) y el marcado de recomendados.
const infos = geminiModelInfos(models);
assert.deepEqual(infos.map((m) => m.id), ['gemini-4-hydrogen', 'gemini-3.8-flash']);
assert.equal(infos[0].name, 'Gemini 4 Hydrogen');
assert.equal(infos[1].name, 'gemini-3.8-flash', 'without displayName the id is the label');
assert(infos.every((m) => m.isRecommended), 'documented presets stay recommended');

// Éxito: el puerto devuelve los modelos de la cuenta.
{
  const llm = new ScriptedLlm([], { models });
  const result = await listAvailableGeminiModels(() => llm);
  assert.equal(result.success, true);
  assert.deepEqual(result.models.map((m) => m.id), ['gemini-4-hydrogen', 'gemini-3.8-flash']);
  assert.equal(llm.calls[0].method, 'listModels');
  assert.equal(llm.calls[0].options?.timeoutMs, 15000, 'Settings never waits more than 15 s');
}
// Si no se puede abrir el cliente no se consulta; con error se devuelven los presets y el mensaje del puerto.
{
  const closed = await listAvailableGeminiModels(async () => { throw new Error('Configura una clave.'); });
  assert.deepEqual(closed, { success: false, error: 'Configura una clave.', models: DEFAULT_POPULAR_MODELS });
  const denied = await listAvailableGeminiModels(() => new ScriptedLlm([], { models: new LlmError('invalid_key') }));
  assert.equal(denied.success, false);
  assert.match(denied.error!, /API Key/);
  assert.equal(denied.models, DEFAULT_POPULAR_MODELS);
}
// De extremo a extremo con el adaptador real y un fetch falso: GET v1beta con la clave en la cabecera.
{
  const requests: RecordedRequest[] = [];
  const fetch = transportAsFetch(async () => ({ models: [{ name: 'models/gemini-4-hydrogen', displayName: 'Gemini 4 Hydrogen', supportedGenerationMethods: ['generateContent'] }] }), requests);
  const result = await listAvailableGeminiModels(() => createGeminiLlmClient({ apiKey: 'synthetic-key', fetch }));
  assert.equal(result.success, true);
  assert.deepEqual(result.models.map((m) => m.id), ['gemini-4-hydrogen']);
  assert.equal(requests.length, 1);
  assert.match(requests[0].url, /\/v1beta\/models\?/);
  assert.equal(requests[0].headers['x-goog-api-key'], 'synthetic-key');
  assert(!requests[0].url.includes('synthetic-key'));
}

// Con una clave local, el acceso carga el adaptador bajo demanda y usa el fetch global (que en pruebas lanza: sin red).
{
  const result = await listAvailableGeminiModels(() => createAiClient({ provider: 'gemini', kind: 'local', apiKey: 'synthetic-key' }));
  assert.equal(result.success, false);
  assert.match(result.error!, /conectar/, 'the lazily loaded adapter maps the failed fetch to a network error');
  assert.equal(result.models, DEFAULT_POPULAR_MODELS);
}

console.log('Model listing through the LlmClient port (filters, presets, errors) passed.');
