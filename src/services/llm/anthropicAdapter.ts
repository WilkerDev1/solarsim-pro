// Adaptador del puerto LlmClient sobre el SDK oficial @anthropic-ai/sdk (versión exacta en package.json). Es el único sitio de
// la app que importa ese SDK (ADR 0008; lo comprueba testLlmBoundary). Corre en el renderer, como el de Gemini.
//
// Valores de fábrica del SDK que este archivo fija a mano:
// - maxRetries: 0 (de fábrica reintenta 429 y 5xx dos veces): reintentos y modelo de reserva son de quien llama;
// - el plazo es el nuestro (`startAttempt`); el del SDK se pone por detrás, solo para que no actúe antes ni exija streaming;
// - logLevel 'off' y sin OpenTelemetry: ni la conversación ni sus errores salen por la consola;
// - nunca temperature, top_p ni top_k (la versión 2026-10-21 de la API los rechaza en todos los modelos).
//
// Lo que cambia de un modelo a otro (docs: thinking, structured-outputs, preserved-thinking/prefix-checks) está en `profileOf`.
import Anthropic from '@anthropic-ai/sdk';
import { jsonSchemaOutputFormat } from '@anthropic-ai/sdk/helpers/json-schema';
import { assembleResponse, attemptTimeout, DEFAULT_LLM_TIMEOUT_MS, MAX_MODEL_PAGES, parseJsonObject, startAttempt } from './adapterSupport';
import { LlmError, llmErrorFromAnthropicHttp, type LlmErrorDetails, type LlmErrorKind } from './errors';
import { ANTHROPIC_PART_TAG, isAnthropicPart } from './types';
import type {
  LlmCallOptions, LlmClient, LlmContent, LlmFetch, LlmFinishReason, LlmModel, LlmPart, LlmRequest, LlmResponse, LlmStreamEvent,
  LlmStructuredRequest, LlmStructuredResponse, LlmToolDeclaration, LlmUsage,
} from './types';

export const ANTHROPIC_BASE_URL = 'https://api.anthropic.com';
/** `max_tokens` es obligatorio en la API e incluye el razonamiento: sin límite de quien llama se deja sitio de sobra. */
export const DEFAULT_ANTHROPIC_MAX_TOKENS = 64_000;
/** Herramienta con la que Claude devuelve una salida cuyo esquema no admite `output_config.format`. */
export const STRUCTURED_TOOL_NAME = 'entregar_resultado';

export interface AnthropicLlmClientOptions {
  apiKey: string;
  /** fetch inyectable (pruebas, proxy de la organización); por defecto el global. */
  fetch?: LlmFetch;
  defaultTimeoutMs?: number;
  /** Otro servidor con las mismas rutas (el proxy de la organización); por defecto Anthropic. */
  baseUrl?: string;
  /** `generate` y `structured` también piden por streaming y devuelven la respuesta completa. */
  streamOnly?: boolean;
  /** Último paso de todo error, para concretar su texto según el camino. */
  mapError?: (error: LlmError) => LlmError;
  defaultHeaders?: Record<string, string>;
}

const fail = (kind: LlmErrorKind, details: LlmErrorDetails = {}) => new LlmError(kind, { provider: 'anthropic', ...details });

// ----- stop_reason: del SDK al conjunto propio. `satisfies` obliga a decidir cada valor que añada una versión nueva del SDK.
const STOP_REASONS = {
  end_turn: 'stop',
  stop_sequence: 'stop',
  // Como en Gemini: una respuesta con llamadas está completa; que las haya lo dice `functionCalls`.
  tool_use: 'stop',
  max_tokens: 'max_tokens',
  model_context_window_exceeded: 'max_tokens',
  refusal: 'safety',
  pause_turn: 'continuation',
} as const satisfies Record<Anthropic.StopReason, LlmFinishReason>;
export function mapAnthropicStopReason(value: string | null | undefined): LlmFinishReason {
  return value && Object.hasOwn(STOP_REASONS, value) ? STOP_REASONS[value as Anthropic.StopReason] : 'unknown';
}

// ----- Diferencias entre modelos.
interface ModelProfile {
  /** Razonamiento adaptativo y `effort` (4.6 en adelante); los anteriores usan `budget_tokens`, que los nuevos rechazan. */
  adaptive: boolean;
  /** Acepta `tool_choice` `any` o `tool`; Opus 5.5, Sonnet 5.5 y Fable/Mythos 5.1 y 5.2 responden 400. */
  forcedTools: boolean;
  maxOutputTokens: number;
}
function profileOf(model: string): ModelProfile {
  const match = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-|$)/.exec(model);
  if (!match) {
    // `claude-3-…` es de las antiguas; un nombre que no se reconoce se trata como los modelos nuevos.
    const old = /^claude-\d/.test(model);
    return { adaptive: !old, forcedTools: old, maxOutputTokens: old ? 8_192 : 128_000 };
  }
  const [, family, major, minor = '0'] = match;
  const version = Number(major) * 100 + Number(minor);
  const adaptive = version >= 406;
  return {
    adaptive,
    forcedTools: version <= 500 || (family === 'haiku' && version === 505),
    maxOutputTokens: adaptive ? 128_000 : version >= 405 || family === 'sonnet' ? 64_000 : 32_000,
  };
}

function modelId(model: string): string {
  const id = model?.trim().replace(/^models\//, '');
  if (!id || !/^[a-zA-Z0-9._-]+$/.test(id)) throw fail('bad_request', { message: 'El identificador del modelo Claude no es válido.' });
  return id;
}

// ----- Historial: del puerto a `messages`.
const IMAGE_TYPES: Readonly<Record<string, Anthropic.Base64ImageSource['media_type']>> = {
  'image/jpeg': 'image/jpeg', 'image/jpg': 'image/jpeg', 'image/png': 'image/png', 'image/gif': 'image/gif', 'image/webp': 'image/webp',
};
/** Límites de la API por imagen: 10 MiB ya en base64 (unos 7,5 MiB de archivo) y 8000 px por lado. */
const MAX_IMAGE_BASE64 = 10 * 1024 * 1024;
function inlineBlock(mimeType: string, data: string): Anthropic.ContentBlockParam {
  const mime = mimeType.split(';')[0].trim().toLowerCase();
  if (Object.hasOwn(IMAGE_TYPES, mime) && data.length > MAX_IMAGE_BASE64) throw fail('bad_request', { message: 'La imagen pesa demasiado para Anthropic Claude (máximo 7,5 MB). Usa una más ligera o un PDF.' });
  if (Object.hasOwn(IMAGE_TYPES, mime)) return { type: 'image', source: { type: 'base64', media_type: IMAGE_TYPES[mime], data } };
  if (mime === 'application/pdf') return { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data } };
  if (mime.startsWith('text/')) {
    const text = new TextDecoder().decode(Uint8Array.from(atob(data), (char) => char.charCodeAt(0)));
    return { type: 'document', source: { type: 'text', media_type: 'text/plain', data: text } };
  }
  throw fail('bad_request', {
    message: mime.startsWith('audio/')
      ? 'Anthropic Claude no admite archivos de audio directamente. Usa un modelo de Gemini para transcribirlo.'
      : `Anthropic Claude no admite archivos de tipo ${mime || 'desconocido'}. Usa PDF, PNG, JPEG, WebP, GIF o texto.`,
  });
}

/**
 * El razonamiento firmado solo vuelve dentro del turno en curso (desde el último mensaje del usuario). Ahí es obligatorio para
 * seguir tras una herramienta; en los turnos ya cerrados su firma está atada a `system`, `tools` y todo lo anterior, que la app
 * cambia entre turnos (recorta el historial, revisa permisos), y reenviarlo sería un 400. La API admite omitir los más antiguos.
 */
function toMessages(contents: readonly LlmContent[]): Anthropic.MessageParam[] {
  const turnStart = contents.map((c) => c.role === 'user' && c.parts.some((p) => p.type !== 'functionResponse')).lastIndexOf(true);
  const messages: { role: 'user' | 'assistant'; content: Anthropic.ContentBlockParam[] }[] = [];
  /** Llamadas sin respuesta todavía: id original (puede faltar, o no valer en Anthropic) e id que se envía. */
  const open: { original?: string; name: string; id: string }[] = [];
  const used = new Set<string>();

  contents.forEach((content, contentIndex) => {
    const assistant = content.role === 'model';
    const blocks: Anthropic.ContentBlockParam[] = [];
    content.parts.forEach((part, partIndex) => {
      switch (part.type) {
        case 'text':
          if (part.thought) {
            if (assistant && contentIndex > turnStart && part.signature && isAnthropicPart(part)) blocks.push({ type: 'thinking', thinking: part.text, signature: part.signature });
          } else if (part.text.trim()) blocks.push({ type: 'text', text: part.text }); // La API rechaza bloques de texto en blanco.
          return;
        case 'functionCall': {
          const { id: original, name, args } = part.call;
          const id = original && /^[a-zA-Z0-9_-]+$/.test(original) && !used.has(original) ? original : `call_${contentIndex}_${partIndex}`;
          used.add(id);
          open.push({ original, name, id });
          blocks.push({ type: 'tool_use', id, name, input: args });
          return;
        }
        case 'functionResponse': {
          const index = open.findIndex((call) => call.original === part.id && (part.id !== undefined || call.name === part.name));
          if (index < 0) throw fail('bad_request', { message: `La respuesta de la herramienta ${part.name} no corresponde a ninguna llamada.` });
          const [{ id }] = open.splice(index, 1);
          blocks.push({ type: 'tool_result', tool_use_id: id, content: JSON.stringify(part.response) });
          return;
        }
        case 'inlineData':
          blocks.push(inlineBlock(part.mimeType, part.data));
          return;
        case 'opaque':
          // Bloques propios (redacted_thinking) tal cual; los de otro proveedor no significan nada aquí.
          if (assistant && contentIndex > turnStart && isAnthropicPart(part)) blocks.push({ ...part.part } as unknown as Anthropic.ContentBlockParam);
      }
    });
    if (!blocks.length) return;
    const role = assistant ? 'assistant' : 'user';
    const last = messages.at(-1);
    if (last?.role === role) last.content.push(...blocks);
    else messages.push({ role, content: blocks });
  });
  // Los resultados van al principio de su mensaje, aunque se haya unido con otro que lleva texto.
  for (const message of messages) {
    if (message.role !== 'user') continue;
    const isResult = (block: Anthropic.ContentBlockParam) => block.type === 'tool_result';
    message.content = [...message.content.filter(isResult), ...message.content.filter((block) => !isResult(block))];
  }
  return messages;
}

// ----- Petición.
type MessageParams = Omit<Anthropic.MessageCreateParamsNonStreaming, 'stream'>;
interface StructuredOutput { format?: Anthropic.JSONOutputFormat; singleCall?: boolean }

const toTool = (tool: LlmToolDeclaration): Anthropic.Tool => ({
  name: tool.name,
  description: tool.description,
  input_schema: { properties: {}, ...(tool.parameters as Record<string, unknown> | undefined), type: 'object' },
});

/** Presupuesto de razonamiento de los modelos anteriores a 4.6: entre 1024 y la mitad de la salida (siempre < `max_tokens`). */
const LEGACY_BUDGETS = { low: 2_048, medium: 8_192, high: 16_384 } as const;
function thinkingOf(request: LlmRequest, profile: ModelProfile, maxTokens: number, forced: boolean): Anthropic.ThinkingConfigParam | undefined {
  if (!request.thinkingLevel && !request.includeThoughts) return undefined;
  if (profile.adaptive) return { type: 'adaptive', display: request.includeThoughts ? 'summarized' : 'omitted' };
  // El razonamiento con presupuesto es incompatible con una herramienta obligada.
  const budget = Math.min(LEGACY_BUDGETS[request.thinkingLevel ?? 'medium'], Math.floor(maxTokens / 2));
  return forced || budget < 1_024 ? undefined : { type: 'enabled', budget_tokens: budget };
}

function buildParams(model: string, request: LlmRequest, output: StructuredOutput = {}): MessageParams {
  const profile = profileOf(model);
  const maxTokens = Math.min(request.maxOutputTokens ?? DEFAULT_ANTHROPIC_MAX_TOKENS, profile.maxOutputTokens);
  const allowed = request.allowedFunctionNames;
  const tools = (request.tools ?? []).filter((tool) => !allowed?.length || allowed.includes(tool.name));
  const system = [request.systemInstruction];
  let choice: Anthropic.ToolChoice | undefined;
  if (tools.length) {
    const single = output.singleCall ? { disable_parallel_tool_use: true } : {};
    if (request.toolMode === 'none') choice = { type: 'none' };
    else if (request.toolMode !== 'any') choice = request.toolMode ? { type: 'auto', ...single } : undefined;
    else if (profile.forcedTools) choice = tools.length === 1 ? { type: 'tool', name: tools[0].name, ...single } : { type: 'any', ...single };
    else {
      choice = { type: 'auto', ...single };
      system.push(`Responde siempre llamando a ${tools.length === 1 ? 'la herramienta' : 'una de estas herramientas:'} ${tools.map((t) => t.name).join(', ')}; nunca solo con texto.`);
    }
  }
  const thinking = thinkingOf(request, profile, maxTokens, choice?.type === 'tool' || choice?.type === 'any');
  const effort = profile.adaptive ? request.thinkingLevel : undefined;
  const systemText = system.filter(Boolean).join('\n\n');
  return {
    model,
    max_tokens: maxTokens,
    messages: toMessages(request.contents),
    ...(systemText ? { system: systemText } : {}),
    ...(tools.length ? { tools: tools.map(toTool) } : {}),
    ...(choice ? { tool_choice: choice } : {}),
    ...(thinking ? { thinking } : {}),
    ...(!output.singleCall && (tools.length || request.contents.length > 1) ? { cache_control: { type: 'ephemeral' } } : {}),
    ...(effort || output.format ? { output_config: { ...(effort ? { effort } : {}), ...(output.format ? { format: output.format } : {}) } } : {}),
  };
}

// ----- Salida estructurada.
/** Palabras clave que `output_config.format` admite o que el SDK traslada a la descripción del campo. */
const FORMAT_KEYWORDS = new Set([
  'type', 'title', 'description', 'default', 'properties', 'required', 'additionalProperties', 'items', 'enum', 'const', 'format',
  'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf', 'minLength', 'maxLength', 'minItems', 'maxItems',
]);
/**
 * Límites de la gramática, por petición. El documentado es 24 opcionales, pero cada uno casi duplica la compilación: medido con
 * Haiku 5.5 el 2026-12-07, 9 tardan unos 6 s, 12 unos 30 s y con 14 (listas de precios) la API contesta «Schema is too complex».
 */
const FORMAT_LIMITS = { optional: 9, unions: 16 } as const;
const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

/**
 * El esquema como `output_config.format`, o `undefined` si la API no puede compilarlo (400): mapas de claves libres (pliegos
 * tarifarios), más de 9 campos opcionales (fichas técnicas y listas de precios), más de 16 uniones o una palabra clave que no se conoce.
 */
export function nativeOutputFormat(schema: unknown): Anthropic.JSONOutputFormat | undefined {
  let optional = 0;
  let unions = 0;
  const fits = (node: unknown): boolean => {
    if (!isRecord(node) || Object.keys(node).some((key) => !FORMAT_KEYWORDS.has(key))) return false;
    if (Array.isArray(node.type)) {
      unions += 1;
      // El SDK no entra en `["object", "null"]`: perdería sus propiedades.
      return !node.type.includes('object') && !node.type.includes('array');
    }
    if (node.type === 'object') {
      if (!isRecord(node.properties) || (node.additionalProperties !== undefined && node.additionalProperties !== false)) return false;
      const required = Array.isArray(node.required) ? node.required : [];
      optional += Object.keys(node.properties).filter((key) => !required.includes(key)).length;
      return Object.values(node.properties).every(fits);
    }
    if (node.type === 'array') return fits(node.items);
    return typeof node.type === 'string' || Array.isArray(node.enum) || node.const !== undefined;
  };
  if (!isRecord(schema) || schema.type !== 'object' || !fits(schema) || optional > FORMAT_LIMITS.optional || unions > FORMAT_LIMITS.unions) return undefined;
  return { type: 'json_schema', schema: jsonSchemaOutputFormat(schema as { type: 'object' }).schema };
}

// ----- Respuesta: de bloques a partes.
/** `undefined`: los argumentos de la herramienta no son un objeto JSON. */
function partOf(block: Anthropic.ContentBlock): LlmPart | undefined {
  switch (block.type) {
    case 'text': return { type: 'text', text: block.text };
    case 'thinking': return { type: 'text', text: block.thinking, thought: true, signature: block.signature, opaque: { ...ANTHROPIC_PART_TAG } };
    case 'tool_use': return isRecord(block.input) ? { type: 'functionCall', call: { id: block.id, name: block.name, args: block.input } } : undefined;
    default: return { type: 'opaque', part: { ...block } };
  }
}

/** Como en Gemini: la entrada incluye lo leído de caché y la salida no incluye el razonamiento, que va aparte. */
function usageOf(usage: Partial<Anthropic.MessageDeltaUsage> | undefined): LlmUsage | undefined {
  if (!usage) return undefined;
  const cached = usage.cache_read_input_tokens ?? 0;
  const input = (usage.input_tokens ?? 0) + cached + (usage.cache_creation_input_tokens ?? 0);
  const output = usage.output_tokens ?? 0;
  const thinking = usage.output_tokens_details?.thinking_tokens ?? 0;
  return { inputTokens: input, ...(cached ? { cachedTokens: cached } : {}), outputTokens: output - thinking, ...(thinking ? { thinkingTokens: thinking } : {}), totalTokens: input + output };
}

/** La última llamada de una respuesta cortada (límite o rechazo) puede estar a medias: nunca se entrega para ejecutarla. */
const cutShort = (finishReason: LlmFinishReason) => finishReason === 'max_tokens' || finishReason === 'safety';

function buildResponse(model: string, parts: (LlmPart | undefined)[], rawStopReason: string | null | undefined, usage: LlmUsage | undefined): LlmResponse {
  let finishReason = mapAnthropicStopReason(rawStopReason);
  if (cutShort(finishReason) && (!parts.at(-1) || parts.at(-1)?.type === 'functionCall')) parts = parts.slice(0, -1);
  const complete = parts.filter((part): part is LlmPart => !!part);
  if (complete.length < parts.length) finishReason = 'malformed_function_call';
  return assembleResponse(model, complete, finishReason, rawStopReason ?? undefined, usage);
}

function translateSdkError(error: unknown): LlmError {
  if (error instanceof LlmError) return error;
  if (error instanceof Anthropic.APIConnectionError || error instanceof Anthropic.APIUserAbortError) return fail('network', { cause: error });
  if (error instanceof Anthropic.APIError) {
    const translated = llmErrorFromAnthropicHttp(error.status, error.error, error);
    return translated.kind === 'bad_request' && /image dimensions exceed/i.test(translated.serverMessage ?? '')
      ? fail('bad_request', { status: translated.status, cause: error, message: 'La imagen es demasiado grande para Anthropic Claude (máximo 8000 píxeles por lado). Redúcela o usa un PDF.' })
      : translated;
  }
  if (error instanceof SyntaxError || error instanceof Anthropic.AnthropicError) return fail('malformed_response', { cause: error });
  return fail('network', { cause: error });
}

export function createAnthropicLlmClient(options: AnthropicLlmClientOptions): LlmClient {
  const apiKey = options.apiKey?.trim();
  if (!apiKey) throw new Error('Configura una API Key de Anthropic Claude en Ajustes.');
  const client = new Anthropic({
    apiKey,
    baseURL: options.baseUrl ?? ANTHROPIC_BASE_URL,
    maxRetries: 0,
    // El renderer usa la clave que escribió su dueño en este equipo, como con Gemini.
    dangerouslyAllowBrowser: true,
    logLevel: 'off',
    openTelemetry: false,
    ...(options.fetch ? { fetch: options.fetch } : {}),
    ...(options.defaultHeaders ? { defaultHeaders: options.defaultHeaders } : {}),
  });
  const defaultTimeoutMs = options.defaultTimeoutMs ?? DEFAULT_LLM_TIMEOUT_MS;
  const start = (callOptions: LlmCallOptions | undefined) => startAttempt(callOptions, { provider: 'anthropic', defaultTimeoutMs, translateSdkError, mapError: options.mapError });
  const sdkOptions = (signal: AbortSignal, callOptions: LlmCallOptions | undefined) => ({ signal, timeout: Math.ceil(attemptTimeout(callOptions, defaultTimeoutMs)) + 10_000 });

  async function generate(request: LlmRequest, callOptions?: LlmCallOptions, output?: StructuredOutput): Promise<LlmResponse> {
    if (options.streamOnly) {
      for await (const event of stream(request, callOptions, output)) if (event.type === 'done') return event.response;
      throw fail('malformed_response');
    }
    const model = modelId(request.model);
    const attempt = start(callOptions);
    try {
      const message = await attempt.guard(client.messages.create({ ...buildParams(model, request, output), stream: false }, sdkOptions(attempt.signal, callOptions)));
      // Un 200 que no es de la API (la página de un proxy) llega como texto.
      if (!Array.isArray(message?.content)) throw fail('malformed_response');
      return buildResponse(model, message.content.map(partOf), message.stop_reason, usageOf(message.usage));
    } catch (error) {
      throw attempt.translate(error);
    } finally { attempt.dispose(); }
  }

  async function* stream(request: LlmRequest, callOptions?: LlmCallOptions, output?: StructuredOutput): AsyncGenerator<LlmStreamEvent> {
    const model = modelId(request.model);
    const attempt = start(callOptions);
    let iterator: AsyncIterator<Anthropic.RawMessageStreamEvent> | undefined;
    try {
      const events = await attempt.guard(client.messages.create({ ...buildParams(model, request, output), stream: true }, sdkOptions(attempt.signal, callOptions)));
      iterator = events[Symbol.asyncIterator]();
      const parts: (LlmPart | undefined)[] = [];
      let block: Anthropic.ContentBlock | undefined;
      let json = '';
      let usage: Partial<Anthropic.MessageDeltaUsage> | undefined;
      let stopReason: string | null | undefined;
      let stopped = false;
      // Una llamada se anuncia cuando se sabe que está entera: al empezar otro bloque o al terminar sin corte.
      let announced = 0;
      const readyCalls = (end: number): LlmStreamEvent[] => {
        const ready = parts.slice(announced, end).flatMap((part): LlmStreamEvent[] => (part?.type === 'functionCall' ? [{ type: 'functionCall', call: part.call }] : []));
        announced = Math.max(announced, end);
        return ready;
      };
      while (true) {
        const next = await attempt.guard(iterator.next());
        if (next.done) break;
        const event = next.value;
        switch (event.type) {
          case 'message_start':
            usage = { ...event.message.usage };
            break;
          case 'content_block_start':
            yield* readyCalls(parts.length);
            block = { ...event.content_block };
            json = '';
            if (block.type === 'text' && block.text) yield { type: 'text', text: block.text };
            if (block.type === 'thinking' && block.thinking) yield { type: 'thought', text: block.thinking };
            break;
          case 'content_block_delta': {
            const { delta } = event;
            if (delta.type === 'text_delta' && block?.type === 'text') {
              block.text += delta.text;
              if (delta.text) yield { type: 'text', text: delta.text };
            } else if (delta.type === 'thinking_delta' && block?.type === 'thinking') {
              block.thinking += delta.thinking;
              if (delta.thinking) yield { type: 'thought', text: delta.thinking };
            } else if (delta.type === 'signature_delta' && block?.type === 'thinking') block.signature = delta.signature;
            else if (delta.type === 'input_json_delta') json += delta.partial_json;
            break;
          }
          case 'content_block_stop':
            if (block?.type === 'tool_use' && json) {
              try { block.input = JSON.parse(json); } catch { block.input = undefined; }
            }
            if (block) parts.push(partOf(block));
            block = undefined;
            break;
          case 'message_delta':
            stopReason = event.delta.stop_reason ?? stopReason;
            // El recuento es acumulado; lo que este evento no trae (null) se queda con lo de `message_start`.
            usage = { ...usage, ...Object.fromEntries(Object.entries(event.usage ?? {}).filter(([, value]) => value !== null)) };
            break;
          case 'message_stop':
            stopped = true;
        }
        if (attempt.signal.aborted) throw attempt.signal.reason;
      }
      if (attempt.signal.aborted) throw attempt.signal.reason;
      if (!usage) throw fail('malformed_response');
      // Sin `message_stop` la conexión se cortó: lo recibido nunca pasa por una respuesta completa.
      if (!stopped) throw fail('network', { message: 'La conexión con Anthropic Claude se cortó antes de terminar la respuesta. Reintenta la solicitud.' });
      const response = buildResponse(model, parts, stopReason, usageOf(usage));
      yield* readyCalls(cutShort(response.finishReason) ? parts.length - 1 : parts.length);
      if (response.usage) yield { type: 'usage', usage: response.usage };
      if (attempt.signal.aborted) throw attempt.signal.reason;
      yield { type: 'done', response };
    } catch (error) {
      throw attempt.translate(error);
    } finally {
      attempt.dispose();
      // Libera el lector del cuerpo si se salió a mitad (cancelación, error o `break` de quien consume).
      iterator?.return?.(undefined)?.catch?.(() => {});
    }
  }

  return {
    provider: 'anthropic',
    generate: (request, callOptions) => generate(request, callOptions),
    stream: (request, callOptions) => stream(request, callOptions),
    async structured<T = Record<string, unknown>>(request: LlmStructuredRequest, callOptions?: LlmCallOptions): Promise<LlmStructuredResponse<T>> {
      const { schema, ...rest } = request;
      const format = nativeOutputFormat(schema);
      const response = format
        ? await generate(rest, callOptions, { format })
        : await generate({
          ...rest,
          tools: [{ name: STRUCTURED_TOOL_NAME, description: 'Entrega el resultado completo de la tarea. Llámala una sola vez, con todos los datos en sus argumentos.', parameters: schema }],
          toolMode: 'any',
        }, callOptions, { singleCall: true });
      if (response.finishReason === 'safety') throw fail('blocked', { finishReason: 'safety', blockReason: response.rawFinishReason });
      // Argumentos ilegibles son JSON inválido de una respuesta completa: quien llama puede reintentar.
      const finishReason = response.finishReason === 'malformed_function_call' ? 'stop' : response.finishReason;
      if (response.finishReason !== 'stop') throw fail('malformed_response', { finishReason });
      const call = format ? undefined : response.functionCalls.find((c) => c.name === STRUCTURED_TOOL_NAME);
      // Donde la herramienta no se puede obligar, Claude puede contestar con el JSON como texto: vale igual.
      return { data: (call?.args ?? parseJsonObject(response.text, finishReason, 'anthropic')) as T, response };
    },
    async listModels(callOptions?: LlmCallOptions): Promise<LlmModel[]> {
      const attempt = start(callOptions);
      try {
        let page = await attempt.guard(client.models.list({ limit: 100 }, sdkOptions(attempt.signal, callOptions)));
        const models = [...page.getPaginatedItems()];
        for (let n = 1; n < MAX_MODEL_PAGES && page.hasNextPage(); n++) {
          page = await attempt.guard(page.getNextPage());
          models.push(...page.getPaginatedItems());
        }
        return models.filter((m) => typeof m.id === 'string' && m.id && m.lifecycle !== 'retired').map(toLlmModel);
      } catch (error) {
        throw attempt.translate(error);
      } finally { attempt.dispose(); }
    },
  };
}

function toLlmModel(model: Anthropic.ModelInfo): LlmModel {
  return {
    id: model.id,
    name: model.id,
    ...(model.display_name ? { displayName: model.display_name } : {}),
    // La acción con que el puerto nombra «genera texto»: todos los modelos de esta API lo hacen.
    supportedActions: ['generateContent'],
    ...(model.max_input_tokens ? { inputTokenLimit: model.max_input_tokens } : {}),
    ...(model.max_tokens ? { outputTokenLimit: model.max_tokens } : {}),
  };
}
