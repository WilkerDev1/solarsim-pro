// Cliente del modelo REAL para las comprobaciones manuales (evalAssistant, checkToolDeclarations, checkScannerSchemas). El nombre del
// modelo decide el proveedor: `claude-…` usa ANTHROPIC_API_KEY y los demás GEMINI_API_KEY. La clave solo se lee del entorno y nunca se
// imprime ni se pasa como argumento (quedaría en el historial del shell).
import { isAnthropicModelId } from '../../src/services/llm/models';
import { LlmError } from '../../src/services/llm/errors';
import type { LlmClient } from '../../src/services/llm/types';

/** Únicos destinos de red de las comprobaciones. */
export const LIVE_LLM_HOSTS: readonly string[] = ['generativelanguage.googleapis.com', 'api.anthropic.com'];
export const liveKeyName = (model: string): string => (isAnthropicModelId(model) ? 'ANTHROPIC_API_KEY' : 'GEMINI_API_KEY');

type Env = Readonly<Record<string, string | undefined>>;
/** Variables que faltan para probar esos modelos. */
export const missingLiveKeys = (models: readonly string[], env: Env): string[] => [...new Set(models.map(liveKeyName))].filter((name) => !env[name]?.trim());
export const liveSecrets = (models: readonly string[], env: Env): string[] => [...new Set(models.map(liveKeyName))].flatMap((name) => env[name]?.trim() || []);

/** El mismo adaptador que usa la app. El SDK se carga aquí: quien llama puede preparar antes su entorno. */
export async function createLiveLlm(model: string, env: Env): Promise<LlmClient> {
  const name = liveKeyName(model);
  const apiKey = env[name]?.trim();
  if (!apiKey) throw new Error(`Falta ${name} en el entorno.`);
  if (isAnthropicModelId(model)) return (await import('../../src/services/llm/anthropicAdapter')).createAnthropicLlmClient({ apiKey });
  return (await import('../../src/services/llm/geminiAdapter')).createGeminiLlmClient({ apiKey });
}

/** Solo deja pasar peticiones a `models`: el respaldo de la app puede ser otro modelo más caro que nadie pidió probar. */
export function onlyModels(client: LlmClient, models: readonly string[]): LlmClient {
  const check = (model: string) => {
    if (!models.includes(model)) throw new LlmError('not_found', { provider: client.provider, message: `Sin respaldo en esta evaluación: no se llama a ${model}.` });
  };
  return {
    ...client,
    generate: async (request, options) => { check(request.model); return client.generate(request, options); },
    async *stream(request, options) { check(request.model); yield* client.stream(request, options); },
    structured: async (request, options) => { check(request.model); return client.structured(request, options); },
  };
}
