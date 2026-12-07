// Modelos de Gemini y de Claude que usa la app y el catálogo de Ajustes → IA. Sin SDK: lo importan Ajustes, el almacén
// (migración del modelo guardado), el bucle del asistente y los escáneres, así que no puede importar los adaptadores.
import type { AiProvider } from '../../../shared/organizationAi';
import type { GeminiModelInfo } from '../../types/aiInvoice';

/** Modelo base (https://ai.google.dev/gemini-api/docs/models/gemini-4-hydrogen). */
export const DEFAULT_GEMINI_MODEL = 'gemini-4-hydrogen';
/** Un único respaldo ante fallos transitorios del modelo base: el Flash estable de la generación anterior. */
export const FALLBACK_GEMINI_MODEL = 'gemini-3.8-flash';
/** Predeterminados de fábrica anteriores; se guardaban con cada instalación aunque nadie los eligiera. */
export const INHERITED_DEFAULT_GEMINI_MODELS: readonly string[] = ['gemini-2.0-flash', 'gemini-3.5-flash-lite', 'gemini-3.7-flash', 'gemini-3.8-flash'];
import type { LlmModel } from './types';

// Presets are documented endpoints (https://ai.google.dev/gemini-api/docs/models); quotas depend on the account, not this list.
export const DEFAULT_POPULAR_MODELS: GeminiModelInfo[] = [
  { id: DEFAULT_GEMINI_MODEL, name: 'Gemini 4 Hydrogen', description: 'Modelo base: razonamiento ajustable, salida estructurada y PDF.', isRecommended: true },
  { id: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash', description: 'Flash estable de la generación anterior.', isRecommended: true },
  { id: 'gemini-3.6-flash', name: 'Gemini 3.6 Flash', isRecommended: true },
  { id: 'gemini-3.5-flash-lite', name: 'Gemini 3.5 Flash-Lite', description: 'Modelo de menor coste para extracción.', isRecommended: true },
];

/** Modelos de texto de la cuenta que la app puede usar (sin imagen, voz ni tiempo real), con los presets marcados. */
export function geminiModelInfos(models: readonly LlmModel[]): GeminiModelInfo[] {
  return models
    .filter((m) => m.supportedActions.includes('generateContent') && /^models\/gemini-/.test(m.name) && !/image|tts|audio|live/.test(m.name))
    .map((m) => ({
      id: m.id,
      name: m.displayName || m.id,
      description: m.description,
      isRecommended: DEFAULT_POPULAR_MODELS.some((p) => p.id === m.id && p.isRecommended),
    }));
}

// ----- Claude (https://platform.claude.com/docs/en/about-claude/models/overview).
export const DEFAULT_ANTHROPIC_MODEL = 'claude-sonnet-5-5';
/** Un único respaldo ante fallos transitorios del modelo base. */
export const FALLBACK_ANTHROPIC_MODEL = 'claude-haiku-5-5';
export const DEFAULT_ANTHROPIC_MODELS: GeminiModelInfo[] = [
  { id: DEFAULT_ANTHROPIC_MODEL, name: 'Claude Sonnet 5.5', description: 'Modelo base: equilibrio entre rapidez y calidad, con salida estructurada y PDF.', isRecommended: true },
  { id: 'claude-opus-5-5', name: 'Claude Opus 5.5', description: 'Más capaz en tareas largas y complejas; más caro que Sonnet.', isRecommended: true },
  { id: FALLBACK_ANTHROPIC_MODEL, name: 'Claude Haiku 5.5', description: 'El más rápido y económico, para extracción y consultas cortas.', isRecommended: true },
  { id: 'claude-fable-5-2', name: 'Claude Fable 5.2', description: 'El de mayor capacidad, para los casos más difíciles; el más caro y pausado.', isRecommended: true },
];

/** Modelos Claude de la cuenta, con nombre, descripción y marca de los presets. */
export function anthropicModelInfos(models: readonly LlmModel[]): GeminiModelInfo[] {
  return models
    .filter((m) => m.supportedActions.includes('generateContent') && isAnthropicModelId(m.id))
    .map((m) => {
      const preset = DEFAULT_ANTHROPIC_MODELS.find((p) => p.id === m.id);
      return { id: m.id, name: m.displayName || preset?.name || m.id, description: m.description ?? preset?.description, isRecommended: !!preset?.isRecommended };
    });
}

// ----- Según el proveedor.
export const isAnthropicModelId = (id: string): boolean => /^(?:models\/)?claude-/.test(id.trim());
export const defaultModelForProvider = (provider: AiProvider): string => (provider === 'anthropic' ? DEFAULT_ANTHROPIC_MODEL : DEFAULT_GEMINI_MODEL);
/** Modelo de reserva, siempre del mismo proveedor: el predeterminado, o su respaldo si el que falló es el predeterminado. */
export function fallbackModelForProvider(provider: AiProvider, requestedModel: string): string {
  const base = defaultModelForProvider(provider);
  if (requestedModel !== base) return base;
  return provider === 'anthropic' ? FALLBACK_ANTHROPIC_MODEL : FALLBACK_GEMINI_MODEL;
}
export const popularModelsForProvider = (provider: AiProvider): GeminiModelInfo[] => (provider === 'anthropic' ? DEFAULT_ANTHROPIC_MODELS : DEFAULT_POPULAR_MODELS);
export const modelInfosForProvider = (provider: AiProvider, models: readonly LlmModel[]): GeminiModelInfo[] =>
  (provider === 'anthropic' ? anthropicModelInfos(models) : geminiModelInfos(models));
