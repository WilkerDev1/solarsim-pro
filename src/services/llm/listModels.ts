// Listado de modelos de Ajustes → IA a través del puerto LlmClient (un solo sitio, todas las páginas).
import type { GeminiModelInfo } from '../../types/aiInvoice';
import { DEFAULT_POPULAR_MODELS, geminiModelInfos } from './models';
import type { LlmClient } from './types';

export const MODEL_LIST_TIMEOUT_MS = 15000;

/** `open` abre el cliente (clave de la organización, local o la que se está probando); su fallo es un error legible. */
export async function listAvailableGeminiModels(open: () => LlmClient | Promise<LlmClient>): Promise<{ success: boolean; error?: string; models: GeminiModelInfo[] }> {
  try {
    const client = await open();
    return { success: true, models: geminiModelInfos(await client.listModels({ timeoutMs: MODEL_LIST_TIMEOUT_MS })) };
  } catch (error: any) {
    return { success: false, error: error?.message || 'No se pudo consultar Gemini.', models: DEFAULT_POPULAR_MODELS };
  }
}
