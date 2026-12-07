// Listado de modelos de Ajustes → IA a través del puerto LlmClient (un solo sitio, todas las páginas).
import type { AiProvider } from '../../../shared/organizationAi';
import type { GeminiModelInfo } from '../../types/aiInvoice';
import { modelInfosForProvider, popularModelsForProvider } from './models';
import type { LlmClient } from './types';

export const MODEL_LIST_TIMEOUT_MS = 15000;

export interface ModelListResult { success: boolean; error?: string; models: GeminiModelInfo[] }
type OpenClient = () => LlmClient | Promise<LlmClient>;

/** `open` abre el cliente (clave de la organización, local o la que se está probando); su fallo es un error legible. */
export async function listAvailableModels(provider: AiProvider, open: OpenClient): Promise<ModelListResult> {
  try {
    const client = await open();
    return { success: true, models: modelInfosForProvider(provider, await client.listModels({ timeoutMs: MODEL_LIST_TIMEOUT_MS })) };
  } catch (error: any) {
    return { success: false, error: error?.message || `No se pudo consultar ${provider === 'anthropic' ? 'Claude' : 'Gemini'}.`, models: popularModelsForProvider(provider) };
  }
}

export const listAvailableGeminiModels = (open: OpenClient): Promise<ModelListResult> => listAvailableModels('gemini', open);
