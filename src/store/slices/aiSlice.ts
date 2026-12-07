// Ajustes de IA de este dispositivo: proveedor activo y, de cada uno, clave y modelo. El borrador de IA vive en `src/domain/proposalDraft.ts`.
import { SimulationSlice, AISlice } from '../types';
import { DEFAULT_AI_PROVIDER, isAiProvider, type AiProvider } from '../../../shared/organizationAi';
import { DEFAULT_ANTHROPIC_MODEL, DEFAULT_GEMINI_MODEL, INHERITED_DEFAULT_GEMINI_MODELS, defaultModelForProvider } from '../../services/llm/models';
import { DEFAULT_VOICE_SETTINGS, normalizeVoiceSettings } from '../../services/llm/transcription';

/**
 * Each install saved the factory default as if it were a choice, so a stored former default only survives when the user
 * picked it explicitly (`geminiModelChosenByUser`); otherwise it follows the current default. Any other stored model was
 * never a factory default, so it is an explicit choice and is marked as such.
 */
export function migrateStoredGeminiModel(model:string|undefined,chosenByUser:boolean|undefined):{geminiModel:string;geminiModelChosenByUser:boolean} {
  const stored=model?.trim() || '';
  if(!stored || stored===DEFAULT_GEMINI_MODEL || (!chosenByUser && INHERITED_DEFAULT_GEMINI_MODELS.includes(stored)))
    return {geminiModel:DEFAULT_GEMINI_MODEL,geminiModelChosenByUser:false};
  return {geminiModel:stored,geminiModelChosenByUser:true};
}

/** Modelo con que se llama ahora: el elegido para el proveedor activo, o el de fábrica de ese proveedor. */
export function activeAiModel(state: { aiProvider: AiProvider; geminiModel: string; anthropicModel: string }): string {
  return (state.aiProvider === 'anthropic' ? state.anthropicModel : state.geminiModel)?.trim() || defaultModelForProvider(state.aiProvider);
}

/** Proveedor y ajustes de Claude guardados → válidos. Un modelo que nadie eligió sigue al de fábrica, también si este cambia. */
export function normalizeAiProviderSettings(stored: Partial<Record<'aiProvider' | 'anthropicApiKey' | 'anthropicModel' | 'anthropicModelChosenByUser', unknown>>): Pick<AISlice, 'aiProvider' | 'anthropicApiKey' | 'anthropicModel' | 'anthropicModelChosenByUser'> {
  const model = typeof stored.anthropicModel === 'string' ? stored.anthropicModel.trim() : '';
  const chosen = stored.anthropicModelChosenByUser === true && !!model && model !== DEFAULT_ANTHROPIC_MODEL;
  return {
    aiProvider: isAiProvider(stored.aiProvider) ? stored.aiProvider : DEFAULT_AI_PROVIDER,
    anthropicApiKey: typeof stored.anthropicApiKey === 'string' ? stored.anthropicApiKey : '',
    anthropicModel: chosen ? model : DEFAULT_ANTHROPIC_MODEL,
    anthropicModelChosenByUser: chosen,
  };
}

export const createAISlice: SimulationSlice<AISlice> = (set, get) => ({
  aiProvider: DEFAULT_AI_PROVIDER,
  anthropicApiKey: '', anthropicModel: DEFAULT_ANTHROPIC_MODEL, anthropicModelChosenByUser: false,
  setAiProvider: aiProvider => set({ aiProvider }),
  setAnthropicApiKey: anthropicApiKey => set({ anthropicApiKey }),
  setAnthropicModel: model => { const anthropicModel = model?.trim() || DEFAULT_ANTHROPIC_MODEL; set({ anthropicModel, anthropicModelChosenByUser: anthropicModel !== DEFAULT_ANTHROPIC_MODEL }); },
  geminiApiKey: '', geminiModel: DEFAULT_GEMINI_MODEL, geminiModelChosenByUser: false,
  ...DEFAULT_VOICE_SETTINGS,
  // Un modelo vacío vuelve al de fábrica; lo demás se valida igual que al hidratar.
  setVoiceSettings: patch=>{const s=get();set(normalizeVoiceSettings({voiceInputEnabled:s.voiceInputEnabled,transcriptionModel:s.transcriptionModel,transcriptionLanguage:s.transcriptionLanguage,voiceAutoSend:s.voiceAutoSend,...patch}));},
  setGeminiApiKey: key=>set({geminiApiKey:key}),
  // Choosing the default means "follow the default": a later default change applies to this install too.
  setGeminiModel: model=>{const geminiModel=model?.trim() || DEFAULT_GEMINI_MODEL;set({geminiModel,geminiModelChosenByUser:geminiModel!==DEFAULT_GEMINI_MODEL});},
});
