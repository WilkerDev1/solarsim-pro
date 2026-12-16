// Lo que comparten los adaptadores del puerto LlmClient (Gemini y Claude): el intento con su plazo y su cancelación, la
// lectura del objeto JSON y el montaje de la respuesta. Sin SDK: cada adaptador trae la traducción de sus errores.
import type { AiProvider } from '../../../shared/organizationAi';
import { LlmError } from './errors';
import type { LlmCallOptions, LlmFetch, LlmFinishReason, LlmFunctionCall, LlmPart, LlmResponse, LlmStreamEvent, LlmUsage } from './types';

export const DEFAULT_LLM_TIMEOUT_MS = 60000;

/** Opciones comunes de los adaptadores. */
export interface LlmAdapterOptions {
  apiKey: string;
  /** fetch inyectable (pruebas, proxy de la organización); por defecto el global. */
  fetch?: LlmFetch;
  defaultTimeoutMs?: number;
  /** Otro servidor con las mismas rutas (el proxy de la organización, `organizationProxy.ts`); por defecto el del proveedor. */
  baseUrl?: string;
  /** `generate` y `structured` también piden por streaming y devuelven la respuesta completa. */
  streamOnly?: boolean;
  /** Último paso de todo error, para concretar su texto según el camino. */
  mapError?: (error: LlmError) => LlmError;
}
/** Tope de páginas del listado de modelos: nunca un bucle sin fin ante un cursor repetido. */
export const MAX_MODEL_PAGES = 10;

/** Identificador del modelo sin el prefijo `models/`; `bad_request` si no es un identificador. */
export function modelId(model: string, provider: AiProvider): string {
  const id = model?.trim().replace(/^models\//, '');
  if (!id || !/^[a-zA-Z0-9._-]+$/.test(id)) throw new LlmError('bad_request', { provider, message: `El identificador del modelo ${provider === 'anthropic' ? 'Claude' : 'Gemini'} no es válido.` });
  return id;
}

/** Plazo del intento en ms: el de quien llama si es válido. */
export const attemptTimeout = (options: LlmCallOptions | undefined, defaultTimeoutMs: number) =>
  typeof options?.timeoutMs === 'number' && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : defaultTimeoutMs;

export interface Attempt { signal: AbortSignal; guard<T>(promise: Promise<T>): Promise<T>; translate(error: unknown): LlmError; dispose(): void }
export interface AttemptContext {
  provider: AiProvider;
  defaultTimeoutMs: number;
  /** Error del SDK → error del puerto. */
  translateSdkError(error: unknown): LlmError;
  mapError?: (error: LlmError) => LlmError;
}

/** Intento: AbortController propio, plazo propio, errores del SDK → LlmError. */
export function startAttempt(options: LlmCallOptions | undefined, context: AttemptContext): Attempt {
  const { provider, mapError = (error: LlmError) => error } = context;
  const caller = options?.signal;
  if (caller?.aborted) throw new LlmError('cancelled', { provider, reason: caller.reason });
  const controller = new AbortController();
  const onAbort = () => controller.abort(new LlmError('cancelled', { provider, reason: caller?.reason }));
  caller?.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => controller.abort(new LlmError('timeout', { provider })), attemptTimeout(options, context.defaultTimeoutMs));
  // Una promesa que falla con nuestro motivo en cuanto se aborta: ningún await del SDK puede colgar el intento.
  let rejectAbort!: (reason: unknown) => void;
  const aborted = new Promise<never>((_resolve, reject) => { rejectAbort = reject; });
  aborted.catch(() => {});
  controller.signal.addEventListener('abort', () => rejectAbort(controller.signal.reason), { once: true });
  const translate = (error: unknown): LlmError => (controller.signal.aborted ? controller.signal.reason as LlmError : error instanceof LlmError ? error : mapError(context.translateSdkError(error)));
  return {
    signal: controller.signal,
    guard: async <T>(promise: Promise<T>) => {
      try { return await Promise.race([promise, aborted]); } catch (error) { throw translate(error); }
    },
    translate,
    dispose: () => { clearTimeout(timer); caller?.removeEventListener('abort', onAbort); },
  };
}

/** Corre `run` dentro del intento: todo error sale traducido y el plazo se libera siempre. */
export async function withAttempt<T>(attempt: Attempt, run: () => Promise<T>): Promise<T> {
  try { return await run(); } catch (error) { throw attempt.translate(error); } finally { attempt.dispose(); }
}

/** La respuesta completa de un stream (el evento `done`); sin él, `malformed_response`. */
export async function streamedResponse(events: AsyncIterable<LlmStreamEvent>, provider: AiProvider): Promise<LlmResponse> {
  for await (const event of events) if (event.type === 'done') return event.response;
  throw new LlmError('malformed_response', { provider });
}

export function parseJsonObject(text: string, finishReason: LlmFinishReason, provider: AiProvider): Record<string, unknown> {
  const cleaned = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  // Sin texto visible (vacío o solo razonamiento) no hay nada que reintentar: se distingue del JSON inválido.
  if (!cleaned) throw new LlmError('malformed_response', { provider, finishReason, emptyOutput: true });
  try {
    const parsed = JSON.parse(cleaned);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
  } catch { /* abajo */ }
  throw new LlmError('malformed_response', { provider, finishReason });
}

export function assembleResponse(model: string, parts: LlmPart[], finishReason: LlmFinishReason, rawFinishReason: string | undefined, usage: LlmUsage | undefined): LlmResponse {
  return {
    model,
    content: { role: 'model', parts },
    text: parts.map((p) => (p.type === 'text' && !p.thought ? p.text : '')).join(''),
    functionCalls: parts.map((p) => (p.type === 'functionCall' ? p.call : undefined)).filter((c): c is LlmFunctionCall => !!c),
    finishReason,
    ...(rawFinishReason ? { rawFinishReason } : {}),
    ...(usage ? { usage } : {}),
  };
}
