// Contrato del adaptador LlmClient sobre @anthropic-ai/sdk: se mira lo que el SDK manda de verdad con un fetch falso
// (el fetch global lanza en las pruebas; nunca hay red ni clave real).
import assert from 'node:assert/strict';
import { AI_PROXY_REASONS, anthropicErrorBody } from '../../shared/organizationAi';
import { appAssistantToolDefinitions } from '../features/agentTools/appAssistant/definitions';
import { INVOICE_EXTRACTION_SCHEMA } from '../features/assistant/session/invoiceExtraction';
import { createAnthropicLlmClient, DEFAULT_ANTHROPIC_MAX_TOKENS, mapAnthropicStopReason, nativeOutputFormat, STRUCTURED_TOOL_NAME, type AnthropicLlmClientOptions } from '../services/llm/anthropicAdapter';
import { createGeminiLlmClient } from '../services/llm/geminiAdapter';
import { LlmError, llmErrorFromAnthropicHttp } from '../services/llm/errors';
import { listAvailableModels } from '../services/llm/listModels';
import {
  anthropicModelInfos, DEFAULT_ANTHROPIC_MODEL, DEFAULT_ANTHROPIC_MODELS, DEFAULT_GEMINI_MODEL, DEFAULT_POPULAR_MODELS, defaultModelForProvider,
  FALLBACK_ANTHROPIC_MODEL, FALLBACK_GEMINI_MODEL, fallbackModelForProvider, isAnthropicModelId, popularModelsForProvider,
} from '../services/llm/models';
import { requestStructured } from '../services/llm/structuredPolicy';
import type { LlmClient, LlmContent, LlmRequest, LlmStreamEvent, LlmStructuredRequest } from '../services/llm/types';
import { DATASHEET_RESPONSE_SCHEMA } from '../services/geminiDatasheetService';
import { PRICE_CATALOG_RESPONSE_SCHEMA, PRICE_CATALOG_SCAN_RESPONSE_SCHEMA } from '../services/geminiPriceCatalogService';
import { TARIFF_RESPONSE_SCHEMA } from '../services/geminiTariffService';
import { ScriptedLlm } from './support/scriptedLlm';
import { transportAsFetch, type RecordedRequest } from './support/transportAsFetch';

const KEY = 'sk-ant-synthetic-key-for-tests';
const MODEL = 'claude-sonnet-5-5';
const user = (text: string): LlmContent => ({ role: 'user', parts: [{ type: 'text', text }] });
const ask = (extra: Partial<LlmRequest> = {}): LlmRequest => ({ model: MODEL, contents: [user('x')], ...extra });
const textBlock = (text: string) => ({ type: 'text', text, citations: null });
const toolUse = (id: string, name: string, input: unknown) => ({ type: 'tool_use', id, name, input });
const message = (content: unknown[], stop_reason = 'end_turn', usage: Record<string, unknown> = { input_tokens: 1, output_tokens: 1 }) =>
  ({ id: 'msg_1', type: 'message', role: 'assistant', model: MODEL, content, stop_reason, stop_sequence: null, usage });

/** Eventos con que la API emite un mensaje: cada bloque, troceado en deltas. */
function eventsOf(source: ReturnType<typeof message>): any[] {
  const halves = (text: string) => [text.slice(0, Math.ceil(text.length / 2)), text.slice(Math.ceil(text.length / 2))];
  const { output_tokens, output_tokens_details, ...input } = source.usage as any;
  return [
    { type: 'message_start', message: { ...source, content: [], stop_reason: null, usage: { ...input, output_tokens: 1 } } },
    ...(source.content as any[]).flatMap((block, index) => {
      const delta = (value: object) => ({ type: 'content_block_delta', index, delta: value });
      const [start, deltas] = block.type === 'text' ? [{ ...block, text: '' }, halves(block.text).map((text) => delta({ type: 'text_delta', text }))]
        : block.type === 'thinking' ? [{ ...block, thinking: '', signature: '' }, [...(block.thinking ? halves(block.thinking).map((thinking) => delta({ type: 'thinking_delta', thinking })) : []), delta({ type: 'signature_delta', signature: block.signature })]]
          : block.type === 'tool_use' ? [{ ...block, input: {} }, halves(typeof block.input === 'string' ? block.input : JSON.stringify(block.input)).map((partial_json) => delta({ type: 'input_json_delta', partial_json }))]
            : [block, []];
      return [{ type: 'content_block_start', index, content_block: start }, ...deltas, { type: 'content_block_stop', index }];
    }),
    { type: 'message_delta', delta: { stop_reason: source.stop_reason, stop_sequence: null }, usage: { output_tokens, output_tokens_details: output_tokens_details ?? null, input_tokens: null, cache_read_input_tokens: null } },
    { type: 'message_stop' },
  ];
}
/** SSE como el de la API (`event:` y `data:`), con los `ping` y los comentarios de latido del proxy por medio. */
function sse(events: Iterable<any> | AsyncIterable<any>, signal?: AbortSignal): Response {
  const encoder = new TextEncoder();
  return new Response(new ReadableStream<Uint8Array>({
    async start(controller) {
      signal?.addEventListener('abort', () => { try { controller.error(signal.reason); } catch { /* ya cerrado */ } }, { once: true });
      try {
        controller.enqueue(encoder.encode(': ping\n\nevent: ping\ndata: {"type":"ping"}\n\n'));
        for await (const event of events) controller.enqueue(encoder.encode(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n: ping\n\n`));
        controller.close();
      } catch (error) { try { controller.error(error); } catch { /* ya cerrado */ } }
    },
  }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
}
type Reply = ReturnType<typeof message> | Response | object;
/** Cliente con un servidor falso: un `message` se sirve como JSON o como SSE según `stream` de la petición. */
function client(reply: (body: any, n: number, signal?: AbortSignal, url?: string) => Reply | Promise<Reply>, options: Partial<AnthropicLlmClientOptions> = {}) {
  const requests: RecordedRequest[] = [];
  const fetch = transportAsFetch(async (url, body: any, _headers, _timeout, signal) => {
    const result: any = await reply(body, requests.length, signal, url);
    return body?.stream && result?.type === 'message' ? sse(eventsOf(result), signal) : result;
  }, requests);
  return { requests, llm: createAnthropicLlmClient({ apiKey: KEY, fetch, ...options }) };
}
const httpError = (status: number, type: string, text: string, ...reasons: string[]) => Response.json(anthropicErrorBody(type, text, ...reasons), { status });
const collect = async (llm: LlmClient, request: LlmRequest, options?: Parameters<LlmClient['stream']>[1]) => {
  const events: LlmStreamEvent[] = [];
  for await (const event of llm.stream(request, options)) events.push(event);
  return events;
};
const isKind = (kind: string, check: (e: LlmError) => void = () => {}) => (error: unknown) => {
  assert(error instanceof LlmError, String(error));
  assert.equal(error.kind, kind, error.message);
  assert.equal(error.provider, 'anthropic');
  assert(!/Gemini|Google/.test(error.message) || kind === 'bad_request', error.message);
  check(error);
  return true;
};

// --- generate: URL, cabeceras, cuerpo sin muestreo, herramientas, razonamiento y uso.
{
  const { llm, requests } = client(() => message([textBlock('Hola'), toolUse('toolu_1', 'search_projects', { query: 'x' })], 'tool_use',
    { input_tokens: 10, cache_read_input_tokens: 4, cache_creation_input_tokens: 2, output_tokens: 8, output_tokens_details: { thinking_tokens: 3 } }));
  const schema = { type: 'object', properties: { query: { type: 'string', maxLength: 200 } }, required: ['query'], additionalProperties: false };
  const response = await llm.generate({
    model: `models/${MODEL}`, systemInstruction: 'Eres un asistente.', contents: [user('Busca')],
    tools: [{ name: 'search_projects', description: 'Busca', parameters: schema }, { name: 'list_all', description: 'Sin argumentos' }],
    toolMode: 'validated', maxOutputTokens: 20_000, thinkingLevel: 'medium', includeThoughts: true,
    // Campos de muestreo colados por un llamador sin tipos: el adaptador no los reenvía.
    ...({ temperature: 0.2, topP: 0.9, top_k: 40 } as object),
  });
  const [req] = requests;
  assert.equal(requests.length, 1);
  assert.equal(req.url, 'https://api.anthropic.com/v1/messages');
  assert.equal(req.method, 'POST');
  assert.equal(req.headers.authorization, `Bearer ${KEY}`, 'SDK 1.17.0 sends the API key as a bearer token');
  assert.equal(req.headers['x-api-key'], undefined);
  assert.equal(req.headers['anthropic-version'], '2026-10-21', 'the API version that the pinned SDK speaks');
  assert.equal(req.headers['anthropic-dangerous-direct-browser-access'], 'true');
  assert(!JSON.stringify(req.body).includes(KEY) && !req.url.includes(KEY));
  assert.deepEqual(req.body, {
    model: MODEL, max_tokens: 20_000, system: 'Eres un asistente.', stream: false,
    messages: [{ role: 'user', content: [{ type: 'text', text: 'Busca' }] }],
    tools: [{ name: 'search_projects', description: 'Busca', input_schema: schema }, { name: 'list_all', description: 'Sin argumentos', input_schema: { type: 'object', properties: {} } }],
    tool_choice: { type: 'auto' }, thinking: { type: 'adaptive', display: 'summarized' }, cache_control: { type: 'ephemeral' }, output_config: { effort: 'medium' },
  }, 'nothing else travels: no temperature, top_p, top_k');
  assert.equal(response.text, 'Hola');
  assert.equal(response.model, MODEL);
  assert.equal(response.finishReason, 'stop', 'a complete answer with calls is stop, as in Gemini');
  assert.equal(response.rawFinishReason, 'tool_use');
  assert.deepEqual(response.functionCalls, [{ id: 'toolu_1', name: 'search_projects', args: { query: 'x' } }]);
  assert.deepEqual(response.usage, { inputTokens: 16, cachedTokens: 4, outputTokens: 5, thinkingTokens: 3, totalTokens: 24 }, 'same meaning as in Gemini: input includes cache, output excludes thinking');
}

// --- Otro servidor, cabeceras propias y límite de salida de fábrica (no exige streaming al SDK).
{
  const { llm, requests } = client(() => message([textBlock('ok')]), { baseUrl: 'https://api.example.test/api/ai/anthropic', defaultHeaders: { 'x-extra': '1' } });
  await llm.generate(ask());
  assert.equal(requests[0].url, 'https://api.example.test/api/ai/anthropic/v1/messages');
  assert.equal(requests[0].headers['x-extra'], '1');
  assert.deepEqual(requests[0].body, { model: MODEL, max_tokens: DEFAULT_ANTHROPIC_MAX_TOKENS, messages: [{ role: 'user', content: [{ type: 'text', text: 'x' }] }], stream: false });
}

// --- Lo que cambia según el modelo: razonamiento, herramienta obligada y tope de salida.
{
  const tools = [{ name: 'a', description: 'A' }, { name: 'b', description: 'B' }];
  const { llm, requests } = client(() => message([textBlock('ok')]));
  const sent = async (extra: Partial<LlmRequest>) => { await llm.generate(ask(extra)); return requests.at(-1)!.body; };

  // Opus 5.5, Sonnet 5.5 y Fable 5.2 (y un modelo futuro) responden 400 a tool_choice any/tool: se pide por instrucción.
  for (const model of ['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-fable-5-2', 'claude-fable-5-1', 'claude-sonnet-6']) {
    const body = await sent({ model, tools, toolMode: 'any', allowedFunctionNames: ['b'], systemInstruction: 'S' });
    assert.deepEqual(body.tool_choice, { type: 'auto' }, model);
    assert.deepEqual(body.tools.map((t: any) => t.name), ['b'], 'only the allowed tools are declared');
    assert.match(body.system, /^S\n\nResponde siempre llamando a la herramienta b;/);
  }
  for (const model of ['claude-haiku-5-5', 'claude-opus-5', 'claude-opus-4-8', 'claude-haiku-4-5-20251001']) {
    assert.deepEqual((await sent({ model, tools, toolMode: 'any', allowedFunctionNames: ['b'] })).tool_choice, { type: 'tool', name: 'b' }, model);
    const any = await sent({ model, tools, toolMode: 'any' });
    assert.deepEqual(any.tool_choice, { type: 'any' });
    assert.equal(any.system, undefined);
  }
  assert.deepEqual((await sent({ tools, toolMode: 'auto' })).tool_choice, { type: 'auto' });
  assert.deepEqual((await sent({ tools, toolMode: 'none' })).tool_choice, { type: 'none' });
  assert.equal((await sent({ toolMode: 'any' })).tool_choice, undefined, 'tool_choice without tools is a 400');

  // Razonamiento: adaptativo con effort desde 4.6; con presupuesto (siempre < max_tokens) antes; nunca con herramienta obligada.
  assert.deepEqual((await sent({ thinkingLevel: 'low' })).thinking, { type: 'adaptive', display: 'omitted' });
  assert.equal((await sent({ includeThoughts: false })).thinking, undefined);
  const old = { model: 'claude-haiku-4-5' };
  const budget = await sent({ ...old, thinkingLevel: 'high', maxOutputTokens: 10_000 });
  assert.deepEqual(budget.thinking, { type: 'enabled', budget_tokens: 5_000 });
  assert.equal(budget.output_config, undefined, 'effort is an error before 4.6');
  assert.equal((await sent({ ...old, thinkingLevel: 'low', maxOutputTokens: 1_500 })).thinking, undefined, 'a budget below 1024 is a 400');
  assert.equal((await sent({ ...old, thinkingLevel: 'low', tools, toolMode: 'any' })).thinking, undefined, 'budget thinking is incompatible with a forced tool');
  assert.equal((await sent({ ...old, maxOutputTokens: 65_536 })).max_tokens, 64_000, 'never above what the model accepts');
  assert.equal((await sent({ maxOutputTokens: 65_536 })).max_tokens, 65_536);
  for (const request of requests) for (const field of ['temperature', 'top_p', 'top_k']) assert(!(field in request.body));
}

// --- Streaming: eventos tipados, firma, llamada troceada, redacted_thinking, uso y el turno completo.
const THINKING_TURN = [
  { type: 'thinking', thinking: 'Reviso el proyecto', signature: 'sig-1' },
  { type: 'redacted_thinking', data: 'cifrado' },
  textBlock('Hola, mundo.'),
  toolUse('toolu_a', 'get_project', { projectId: 'p', nested: { n: [1, 2] } }),
  toolUse('toolu_b', 'list_all', {}),
];
const TOOL_RESULTS: LlmContent = { role: 'user', parts: [
  { type: 'functionResponse', id: 'toolu_a', name: 'get_project', response: { status: 'ok' } },
  { type: 'functionResponse', id: 'toolu_b', name: 'list_all', response: { items: [] } },
] };
{
  const turn = message(THINKING_TURN, 'tool_use', { input_tokens: 7, cache_read_input_tokens: 5, output_tokens: 9 });
  const { llm, requests } = client((_body, n) => (n === 1 || n === 3 ? turn : message([textBlock('Listo.')])));
  const events = await collect(llm, ask({ includeThoughts: true }));
  assert.equal(requests[0].body.stream, true);
  assert.deepEqual(events.slice(0, -1), [
    { type: 'thought', text: 'Reviso el' }, { type: 'thought', text: ' proyecto' },
    { type: 'text', text: 'Hola, ' }, { type: 'text', text: 'mundo.' },
    { type: 'functionCall', call: { id: 'toolu_a', name: 'get_project', args: { projectId: 'p', nested: { n: [1, 2] } } } },
    { type: 'functionCall', call: { id: 'toolu_b', name: 'list_all', args: {} } },
    { type: 'usage', usage: { inputTokens: 12, cachedTokens: 5, outputTokens: 9, totalTokens: 21 } },
  ]);
  const done = events.at(-1);
  assert(done?.type === 'done');
  assert.equal(done.response.text, 'Hola, mundo.');
  assert.equal(done.response.finishReason, 'stop');
  assert.deepEqual(done.response.functionCalls.map((c) => c.id), ['toolu_a', 'toolu_b']);

  // El turno vuelve intacto (firma, bloque cifrado e ids) junto a sus resultados.
  await llm.generate(ask({ contents: [user('Hazlo'), done.response.content, TOOL_RESULTS] }));
  const replayed = THINKING_TURN.map((b: any) => (b.type === 'text' ? { type: 'text', text: b.text } : b));
  assert.deepEqual(requests[1].body.messages, [
    { role: 'user', content: [{ type: 'text', text: 'Hazlo' }] },
    { role: 'assistant', content: replayed },
    { role: 'user', content: [
      { type: 'tool_result', tool_use_id: 'toolu_a', content: '{"status":"ok"}' },
      { type: 'tool_result', tool_use_id: 'toolu_b', content: '{"items":[]}' },
    ] },
  ]);
  // generate sin streaming da el mismo turno.
  const unary = await llm.generate(ask());
  assert.deepEqual(unary, done.response);

  // En un turno posterior el razonamiento ya cerrado no viaja: su firma ata `system`, `tools` y lo anterior, que la app cambia.
  await llm.generate(ask({ contents: [user('Hazlo'), done.response.content, TOOL_RESULTS, { role: 'model', parts: [{ type: 'text', text: 'Listo.' }] }, user('¿Y ahora?')] }));
  const later = requests.at(-1)!.body.messages;
  assert.deepEqual(later.map((m: any) => m.role), ['user', 'assistant', 'user', 'assistant', 'user']);
  assert.deepEqual(later[1].content, replayed.filter((b: any) => !/thinking/.test(b.type)));
}

// --- Razonamiento omitido (texto vacío, solo firma): se conserva y vuelve; es el valor de fábrica de los modelos actuales.
{
  const { llm, requests } = client((_b, n) => (n === 1 ? message([{ type: 'thinking', thinking: '', signature: 'sig-empty' }, toolUse('toolu_1', 'f', {})], 'tool_use') : message([textBlock('ok')])));
  const events = await collect(llm, ask());
  assert(!events.some((e) => e.type === 'thought'));
  const done = events.at(-1) as Extract<LlmStreamEvent, { type: 'done' }>;
  await llm.generate(ask({ contents: [user('x'), done.response.content, { role: 'user', parts: [{ type: 'functionResponse', id: 'toolu_1', name: 'f', response: {} }] }] }));
  assert.deepEqual(requests[1].body.messages[1].content[0], { type: 'thinking', thinking: '', signature: 'sig-empty' });
}

// --- Cambio de proveedor a mitad de conversación: ninguno recibe las firmas ni los bloques del otro.
{
  const geminiTurn: LlmContent = { role: 'model', parts: [
    { type: 'text', text: 'pensando', thought: true, signature: 'firma-de-gemini' },
    { type: 'opaque', part: { executableCode: { code: '1' } } },
    { type: 'text', text: '', signature: 'solo-firma' },
    { type: 'functionCall', call: { name: 'f', args: { a: 1 } }, signature: 'firma-de-gemini' },
    { type: 'functionCall', call: { id: 'id con espacios', name: 'f', args: { a: 2 } } },
  ] };
  const results: LlmContent = { role: 'user', parts: [
    { type: 'functionResponse', name: 'f', response: { r: 1 } },
    { type: 'functionResponse', id: 'id con espacios', name: 'f', response: { r: 2 } },
  ] };
  const { llm, requests } = client(() => message([textBlock('ok')]));
  // Contents seguidos del mismo papel se unen y los resultados van primero.
  await llm.generate(ask({ contents: [user('uno'), geminiTurn, user('a la vez'), results, user('dos')] }));
  assert.deepEqual(requests[0].body.messages, [
    { role: 'user', content: [{ type: 'text', text: 'uno' }] },
    { role: 'assistant', content: [{ type: 'tool_use', id: 'call_1_3', name: 'f', input: { a: 1 } }, { type: 'tool_use', id: 'call_1_4', name: 'f', input: { a: 2 } }] },
    { role: 'user', content: [
      { type: 'tool_result', tool_use_id: 'call_1_3', content: '{"r":1}' }, { type: 'tool_result', tool_use_id: 'call_1_4', content: '{"r":2}' },
      { type: 'text', text: 'a la vez' }, { type: 'text', text: 'dos' },
    ] },
  ]);
  await llm.generate(ask({ contents: [user('uno'), { role: 'model', parts: [geminiTurn.parts[0], geminiTurn.parts[1]] }] }));
  assert.deepEqual(requests[1].body.messages.length, 1, 'a foreign turn with nothing for Claude leaves no empty message');
  await assert.rejects(() => llm.generate(ask({ contents: [user('x'), { role: 'user', parts: [{ type: 'functionResponse', id: 'nada', name: 'f', response: {} }] }] })), isKind('bad_request'));
  assert.equal(requests.length, 2);

  const claude = await client(() => message(THINKING_TURN, 'tool_use')).llm.generate(ask());
  const google: RecordedRequest[] = [];
  const gemini = createGeminiLlmClient({ apiKey: 'g', fetch: transportAsFetch(async () => ({ candidates: [{ finishReason: 'STOP', content: { role: 'model', parts: [{ text: 'ok' }] } }] }), google) });
  await gemini.generate({ model: DEFAULT_GEMINI_MODEL, contents: [user('x'), claude.content, TOOL_RESULTS] });
  assert.deepEqual(google[0].body.contents[1].parts.map((p: any) => Object.keys(p)), [['text'], ['functionCall'], ['functionCall']]);
  assert(!JSON.stringify(google[0].body).includes('sig-1'));
}

// --- Adjuntos: PDF, imágenes y texto; audio y formatos desconocidos, un error claro antes de facturar.
{
  const { llm, requests } = client(() => message([textBlock('ok')]));
  const inline = (mimeType: string, data = 'QUJD') => ({ type: 'inlineData' as const, mimeType, data });
  await llm.generate(ask({ contents: [{ role: 'user', parts: [inline('application/pdf'), inline('image/png'), inline('image/jpg'), inline('text/csv; charset=utf-8', Buffer.from('año,kWh').toString('base64')), { type: 'text', text: 'Lee' }] }] }));
  assert.deepEqual(requests[0].body.messages[0].content, [
    { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: 'QUJD' } },
    { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'QUJD' } },
    { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'QUJD' } },
    { type: 'document', source: { type: 'text', media_type: 'text/plain', data: 'año,kWh' } },
    { type: 'text', text: 'Lee' },
  ]);
  for (const mime of ['audio/wav', 'image/heic', 'application/zip']) {
    await assert.rejects(() => llm.generate(ask({ contents: [{ role: 'user', parts: [inline(mime)] }] })), isKind('bad_request', (e) => assert.match(e.message, mime.startsWith('audio') ? /no admite archivos de audio/ : /no admite archivos de tipo/)));
  }
  // Límite por imagen (10 MiB en base64): se avisa sin subirla. El de 8000 px lo dice la API, en inglés.
  const limit = 10 * 1024 * 1024;
  await assert.rejects(() => llm.generate(ask({ contents: [{ role: 'user', parts: [inline('image/png', 'A'.repeat(limit + 4))] }] })), isKind('bad_request', (e) => assert.match(e.message, /imagen pesa demasiado.*PDF/)));
  assert.equal(requests.length, 1);
  for (const mime of ['image/png', 'application/pdf']) await llm.generate(ask({ contents: [{ role: 'user', parts: [inline(mime, 'A'.repeat(mime === 'image/png' ? limit : limit + 4))] }] }));
  requests.length = 1;
  const wide = client(() => new Response(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'messages.0.content.1.image.source.base64.data: At least one of the image dimensions exceed max allowed size: 8000 pixels' } }), { status: 400, headers: { 'Content-Type': 'application/json' } }));
  await assert.rejects(() => wide.llm.generate(ask({ contents: [{ role: 'user', parts: [inline('image/png')] }] })), isKind('bad_request', (e) => { assert.match(e.message, /8000 píxeles/); assert.doesNotMatch(e.message, /messages\.0/); }));
  assert.equal(requests.length, 1);
  await assert.rejects(() => llm.generate(ask({ model: 'claude/../x' })), isKind('bad_request'));
  assert.equal(requests.length, 1, 'invalid model ids never reach the wire');
}

// --- stop_reason: conjunto propio y cerrado.
for (const [raw, expected] of Object.entries({ end_turn: 'stop', tool_use: 'stop', stop_sequence: 'stop', max_tokens: 'max_tokens', model_context_window_exceeded: 'max_tokens', refusal: 'safety', pause_turn: 'continuation', a_reason_added_next_year: 'unknown', toString: 'unknown' }))
  assert.equal(mapAnthropicStopReason(raw), expected, raw);
assert.equal(mapAnthropicStopReason(null), 'unknown');

// --- Una llamada que pudo quedar a medias nunca llega a ejecutarse; una ilegible pide repetir la ronda.
for (const streamOnly of [false, true]) {
  for (const reason of ['max_tokens', 'model_context_window_exceeded', 'refusal']) {
    const { llm } = client(() => message([textBlock('Voy'), toolUse('toolu_1', 'entera', { a: 1 }), toolUse('toolu_2', 'borrar', {})], reason), { streamOnly });
    const response = await llm.generate(ask());
    assert.deepEqual(response.functionCalls.map((c) => c.name), ['entera'], `${reason}: the last call is dropped`);
    assert.equal(response.finishReason, reason === 'refusal' ? 'safety' : 'max_tokens');
    const calls = (await collect(llm, ask())).filter((e) => e.type === 'functionCall');
    assert.deepEqual(calls.map((e: any) => e.call.name), ['entera'], 'and never announced');
  }
}
{
  const cut = client(() => message([toolUse('toolu_1', 'f', '{"a": 1, "b')], 'max_tokens'));
  const events = await collect(cut.llm, ask());
  assert.deepEqual(events.map((e) => e.type), ['usage', 'done']);
  assert.equal((events.at(-1) as any).response.finishReason, 'max_tokens');
  const broken = client(() => message([toolUse('toolu_1', 'f', '{"a": ')], 'tool_use'));
  const last = (await collect(broken.llm, ask())).at(-1) as any;
  assert.equal(last.response.finishReason, 'malformed_function_call');
  assert.deepEqual(last.response.functionCalls, []);
}

// --- Stream cortado: sin message_stop no hay respuesta, aunque el cuerpo termine sin error.
{
  const events = eventsOf(message([textBlock('a medias')]));
  for (const cut of [events.slice(0, -1), events.slice(0, 3)]) await assert.rejects(() => collect(client((_b, _n, signal) => sse(cut, signal)).llm, ask()), isKind('network', (e) => assert.match(e.message, /se cortó/)));
  const html = () => new Response('<html>proxy</html>', { status: 200, headers: { 'content-type': 'text/html' } });
  await assert.rejects(() => collect(client(html).llm, ask()), isKind('malformed_response'));
  await assert.rejects(() => client(html).llm.generate(ask()), isKind('malformed_response'));
}

// --- Errores HTTP: una sola petición (cero reintentos del SDK), con y sin streaming.
for (const [status, type, kind] of [
  [400, 'invalid_request_error', 'bad_request'], [401, 'authentication_error', 'invalid_key'], [402, 'billing_error', 'bad_request'], [403, 'permission_error', 'bad_request'],
  [404, 'not_found_error', 'not_found'], [408, 'timeout_error', 'server'], [413, 'request_too_large', 'bad_request'], [429, 'rate_limit_error', 'rate_limited'],
  [500, 'api_error', 'server'], [502, 'api_error', 'server'], [503, 'api_error', 'server'], [504, 'timeout_error', 'server'], [529, 'overloaded_error', 'server'],
] as const) {
  for (const streaming of [false, true]) {
    const { llm, requests } = client(() => httpError(status, type, `fallo ${status}`));
    await assert.rejects(() => (streaming ? collect(llm, ask()) : llm.generate(ask())), isKind(kind, (e) => {
      assert.equal(e.status, status);
      assert.equal(e.serverMessage, `fallo ${status}`);
      assert.match(e.message, /Claude/);
      if (kind === 'bad_request') assert.match(e.message, /fallo/, 'the server message reaches the user');
    }));
    assert.equal(requests.length, 1, `${status}: exactly one billed request, no SDK retry`);
  }
}
// Error a mitad de stream: llega como evento, sin estado HTTP; lo da su tipo.
for (const [type, kind, status] of [['overloaded_error', 'server', 529], ['rate_limit_error', 'rate_limited', 429], ['a_new_error', 'server', 500]] as const) {
  const { llm, requests } = client((_b, _n, signal) => sse([...eventsOf(message([textBlock('hola')])).slice(0, 3), { ...anthropicErrorBody(type, 'm') }], signal));
  await assert.rejects(() => collect(llm, ask()), isKind(kind, (e) => assert.equal(e.status, status)));
  assert.equal(requests.length, 1);
}
{
  const offline = client(() => { throw new TypeError('fetch failed'); });
  await assert.rejects(() => offline.llm.generate(ask()), isKind('network'));
  assert.equal(offline.requests.length, 1);
  await assert.rejects(() => client((_b, n) => (n ? new Response('no es json', { status: 500 }) : {})).llm.generate(ask()), isKind('server'));
}

// --- Proxy de la organización: motivos en error.details[].reason (o solarsim_reason) y mapError como último paso.
{
  const proxied = (status: number, reason: string) => client(() => httpError(status, 'organization_key_error', 'm', reason));
  await assert.rejects(() => proxied(401, AI_PROXY_REASONS.sessionExpired).llm.generate(ask()), isKind('session_expired'));
  await assert.rejects(() => proxied(424, AI_PROXY_REASONS.keyRejected).llm.generate(ask()), isKind('organization_key', (e) => assert.deepEqual(e.reasons, [AI_PROXY_REASONS.keyRejected])));
  await assert.rejects(() => proxied(409, AI_PROXY_REASONS.keyMissing).llm.generate(ask()), isKind('organization_key'));
  assert.equal(llmErrorFromAnthropicHttp(401, { error: { type: 'x', message: 'm', solarsim_reason: AI_PROXY_REASONS.sessionExpired } }).kind, 'session_expired');
  // Motivo en un evento del stream, después del 200.
  const late = client((_b, _n, signal) => sse([anthropicErrorBody('organization_key_error', 'm', AI_PROXY_REASONS.keyRejected)], signal), { streamOnly: true });
  await assert.rejects(() => late.llm.generate(ask()), isKind('organization_key'));
  const seen: LlmError[] = [];
  const mapped = client(() => httpError(424, 'organization_key_error', 'm', AI_PROXY_REASONS.keyRejected), { mapError: (error) => { seen.push(error); return new LlmError('organization_key', { provider: 'anthropic', message: 'Texto propio' }); } });
  for (const run of [() => mapped.llm.generate(ask()), () => collect(mapped.llm, ask()), () => mapped.llm.listModels()]) await assert.rejects(run, isKind('organization_key', (e) => assert.equal(e.message, 'Texto propio')));
  assert.equal(seen.length, 3);
  assert(seen.every((e) => e.reasons.includes(AI_PROXY_REASONS.keyRejected)));
}

// --- Cancelación con el motivo de quien llama, y plazo propio; ni un fetch sordo cuelga el intento.
{
  const reason = new Error('El usuario pulsó Detener.');
  const before = new AbortController();
  before.abort(reason);
  const idle = client(() => message([textBlock('no')]));
  const cancelled = isKind('cancelled', (e) => assert.equal(e.reason, reason));
  await assert.rejects(() => idle.llm.generate(ask(), { signal: before.signal }), cancelled);
  await assert.rejects(() => collect(idle.llm, ask(), { signal: before.signal }), cancelled);
  await assert.rejects(() => idle.llm.listModels({ signal: before.signal }), cancelled);
  assert.equal(idle.requests.length, 0, 'an aborted signal sends nothing');

  const hanging = (signal?: AbortSignal) => new Promise<never>((_resolve, reject) => signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true }));
  const during = new AbortController();
  const waiting = client((_b, _n, signal) => { setTimeout(() => during.abort(reason), 5); return hanging(signal); });
  await assert.rejects(() => waiting.llm.generate(ask(), { signal: during.signal }), cancelled);
  assert(waiting.requests[0].signal?.aborted, 'the request signal reaching fetch is aborted');

  const slow = async function* () { yield* eventsOf(message([textBlock('primer trozo')])).slice(0, 3); await new Promise(() => {}); };
  const mid = new AbortController();
  const streaming = client((_b, _n, signal) => sse(slow(), signal));
  const seen: string[] = [];
  await assert.rejects(async () => {
    for await (const event of streaming.llm.stream(ask(), { signal: mid.signal })) if (event.type === 'text') { seen.push(event.text); mid.abort(reason); }
  }, cancelled);
  assert.deepEqual(seen, ['primer']);
  await assert.rejects(() => collect(client((_b, _n, signal) => sse(slow(), signal)).llm, ask(), { timeoutMs: 30 }), isKind('timeout', (e) => assert.match(e.message, /Claude tardó/)));

  const deaf = createAnthropicLlmClient({ apiKey: KEY, fetch: () => new Promise<Response>(() => {}), defaultTimeoutMs: 20 });
  await assert.rejects(() => deaf.generate(ask()), isKind('timeout'));
  const stop = new AbortController();
  setTimeout(() => stop.abort(reason), 5);
  await assert.rejects(() => deaf.generate(ask(), { signal: stop.signal, timeoutMs: 5000 }), cancelled);

  // Quien deja de leer a mitad libera la conexión.
  const left = client((_b, _n, signal) => sse(slow(), signal));
  for await (const event of left.llm.stream(ask())) if (event.type === 'text') break;
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert(left.requests[0].signal?.aborted, 'breaking out aborts the request');
}

// --- Salida estructurada con los esquemas reales de los escáneres.
const SCANNERS = {
  invoice: [INVOICE_EXTRACTION_SCHEMA, 'native', { issues: [], clientName: 'Ana' }],
  priceCatalog: [PRICE_CATALOG_RESPONSE_SCHEMA, 'tool', { detectedSupplierName: 'S', currencyDetected: 'USD', items: [] }],
  priceCatalogChat: [PRICE_CATALOG_SCAN_RESPONSE_SCHEMA, 'tool', { detectedSupplierName: 'S', currencyDetected: 'USD', items: [{ originalPrice: null }] }],
  datasheet: [DATASHEET_RESPONSE_SCHEMA, 'tool', { equipmentType: 'panel', brand: 'B', variants: [{ modelCode: 'M' }] }],
  tariffs: [TARIFF_RESPONSE_SCHEMA, 'tool', { schedules: { EDESUR: { tariffs: { 'BTS1': { code: 'BTS1', currency: 'DOP' } } } } }],
} as const;
/** Reglas documentadas de `output_config.format`; incumplir una es un 400. */
function assertCompilable(schema: any, name: string) {
  let optional = 0; let unions = 0;
  const visit = (node: any, path: string) => {
    for (const key of Object.keys(node)) assert(['type', 'title', 'description', 'properties', 'required', 'additionalProperties', 'items', 'enum', 'const', 'format'].includes(key), `${path}: ${key} is not supported`);
    if (Array.isArray(node.type)) unions += 1;
    if (node.type === 'object') {
      assert.equal(node.additionalProperties, false, path);
      for (const [key, child] of Object.entries(node.properties)) { if (!(node.required ?? []).includes(key)) optional += 1; visit(child, `${path}.${key}`); }
    }
    if (node.type === 'array') visit(node.items, `${path}[]`);
  };
  visit(schema, name);
  assert(optional <= 9 && unions <= 16, `${name}: ${optional} optional, ${unions} unions`);
}
const structured = (schema: unknown, extra: Partial<LlmStructuredRequest> = {}): LlmStructuredRequest => ({ model: MODEL, systemInstruction: 'Lee el documento.', contents: [user('x')], schema, thinkingLevel: 'low', ...extra });
/** Respuesta de un modelo que cumple: texto JSON o llamada a la herramienta, según lo pedido. */
const obey = (body: any, data: unknown, stop?: string) => (body.output_config?.format
  ? message([{ type: 'thinking', thinking: '', signature: 's' }, textBlock(JSON.stringify(data))], stop)
  : message([{ type: 'thinking', thinking: '', signature: 's' }, toolUse('toolu_1', STRUCTURED_TOOL_NAME, data)], stop ?? 'tool_use'));
for (const [name, [schema, path, data]] of Object.entries(SCANNERS)) {
  const original = JSON.stringify(schema);
  for (const streamOnly of [false, true]) for (const model of ['claude-sonnet-5-5', 'claude-haiku-5-5']) {
    const { llm, requests } = client((body) => obey(body, data), { streamOnly });
    const result = await llm.structured(structured(schema, { model }));
    assert.deepEqual(result.data, data, `${name} (${model}, streamOnly=${streamOnly})`);
    const { body } = requests[0];
    assert.equal(requests.length, 1);
    assert.equal(body.stream, streamOnly, 'streamOnly routes structured through streaming');
    assert.equal(body.output_config.effort, 'low');
    if (path === 'native') {
      assertCompilable(body.output_config.format.schema, name);
      assert.equal(body.output_config.format.type, 'json_schema');
      assert.equal(body.tools, undefined);
      assert.equal(body.system, 'Lee el documento.');
    } else {
      assert.equal(body.output_config.format, undefined, `${name} cannot be compiled by the API`);
      assert.deepEqual(body.tools[0].input_schema, JSON.parse(original), 'the tool carries the whole schema, free-key maps included');
      assert.equal(body.tools[0].strict, undefined);
      assert.deepEqual(body.tool_choice, model === 'claude-haiku-5-5' ? { type: 'tool', name: STRUCTURED_TOOL_NAME, disable_parallel_tool_use: true } : { type: 'auto', disable_parallel_tool_use: true });
    }
  }
  assert.equal(JSON.stringify(schema), original, 'the schema is never modified');
}
// Lo que el formato nativo no impone (rangos, longitudes) llega al modelo en la descripción.
assert.match((nativeOutputFormat(INVOICE_EXTRACTION_SCHEMA)!.schema as any).properties.clientName.description, /Titular.*maxLength: 200/s);
// Nada que la API no pueda compilar toma el camino nativo.
{
  const object = (properties: object, extra: object = {}) => ({ type: 'object', properties, ...extra });
  const many = (n: number, schema: object) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`p${i}`, schema]));
  const string = { type: 'string' };
  assert(nativeOutputFormat(object(many(9, string))));
  assert.equal(nativeOutputFormat(object(many(10, string))), undefined);
  const nullable = { type: ['string', 'null'] };
  const required = (n: number) => ({ required: Object.keys(many(n, string)) });
  assert(nativeOutputFormat(object(many(16, nullable), required(16))));
  assert.equal(nativeOutputFormat(object(many(17, nullable), required(17))), undefined);
  for (const bad of [object({}, { additionalProperties: string }), object({ a: { type: 'object' } }), object({ a: { $ref: '#/x' } }), object({ a: { oneOf: [string] } }), object({ a: { type: ['object', 'null'], properties: {} } }), object({ a: {} }), object({ a: { type: 'array' } }), string, null])
    assert.equal(nativeOutputFormat(bad), undefined, JSON.stringify(bad));
}
// Respuestas que no sirven: nunca datos parciales, con lo que la política necesita para decidir.
for (const schema of [INVOICE_EXTRACTION_SCHEMA, DATASHEET_RESPONSE_SCHEMA]) {
  const reject = (content: unknown[], stop: string, kind: string, check: (e: LlmError) => void) => assert.rejects(() => client(() => message(content, stop)).llm.structured(structured(schema)), isKind(kind, check));
  await reject([textBlock('{"a": 1')], 'end_turn', 'malformed_response', (e) => { assert.equal(e.finishReason, 'stop'); assert(!e.emptyOutput); });
  await reject([textBlock('[1]')], 'end_turn', 'malformed_response', (e) => assert.equal(e.finishReason, 'stop'));
  await reject([{ type: 'thinking', thinking: 'solo pienso', signature: 's' }], 'end_turn', 'malformed_response', (e) => assert.equal(e.emptyOutput, true));
  await reject([textBlock('{"a": 1}')], 'max_tokens', 'malformed_response', (e) => assert.equal(e.finishReason, 'max_tokens'));
  await reject([textBlock('No puedo.')], 'refusal', 'blocked', (e) => assert.equal(e.blockReason, 'refusal'));
}
{
  const cut = client(() => message([toolUse('t', STRUCTURED_TOOL_NAME, '{"brand": "B", "var')], 'max_tokens'), { streamOnly: true });
  await assert.rejects(() => cut.llm.structured(structured(DATASHEET_RESPONSE_SCHEMA)), isKind('malformed_response', (e) => assert.equal(e.finishReason, 'max_tokens')));
  const broken = client(() => message([toolUse('t', STRUCTURED_TOOL_NAME, '{"brand": ')], 'tool_use'), { streamOnly: true });
  await assert.rejects(() => broken.llm.structured(structured(DATASHEET_RESPONSE_SCHEMA)), isKind('malformed_response', (e) => assert.equal(e.finishReason, 'stop', 'retryable as invalid JSON')));
  // Donde la herramienta no se puede obligar, el JSON como texto también vale.
  const prose = client(() => message([textBlock('```json\n{"brand": "B"}\n```')]));
  assert.deepEqual((await prose.llm.structured(structured(DATASHEET_RESPONSE_SCHEMA))).data, { brand: 'B' });
}

// --- Las herramientas del asistente cumplen lo que la API exige de una declaración.
{
  const { llm, requests } = client(() => message([textBlock('ok')]));
  const definitions = appAssistantToolDefinitions();
  assert(definitions.length >= 10);
  await llm.generate(ask({ tools: definitions.map((d) => ({ name: d.name, description: d.description, parameters: d.inputSchema })) }));
  for (const tool of requests[0].body.tools) {
    assert.match(tool.name, /^[a-zA-Z0-9_-]{1,128}$/);
    assert.equal(tool.input_schema.type, 'object');
    for (const key of ['oneOf', 'anyOf', 'allOf']) assert(!(key in tool.input_schema), `${tool.name}: ${key} at the top level is a 400`);
  }
}

// --- streamOnly: generate pide por streaming y devuelve la respuesta completa.
{
  const { llm, requests } = client(() => message([textBlock('Hola, mundo.')]), { streamOnly: true });
  assert.equal((await llm.generate(ask())).text, 'Hola, mundo.');
  assert.equal(requests[0].body.stream, true);
}

// --- Listado de modelos: todas las páginas hasta el tope, sin los retirados.
{
  const info = (id: string, extra: object = {}) => ({ type: 'model', id, display_name: `N ${id}`, lifecycle: 'active', ...extra });
  const { llm, requests } = client((_b, n) => (n === 1
    ? { data: [info('claude-sonnet-5-5', { max_input_tokens: 1_000_000, max_tokens: 128_000 }), info('claude-viejo', { lifecycle: 'retired' })], has_more: true, first_id: 'a', last_id: 'claude-viejo' }
    : { data: [info('claude-haiku-5-5')], has_more: false, first_id: 'b', last_id: 'b' }));
  assert.deepEqual(await llm.listModels(), [
    { id: 'claude-sonnet-5-5', name: 'claude-sonnet-5-5', displayName: 'N claude-sonnet-5-5', supportedActions: ['generateContent'], inputTokenLimit: 1_000_000, outputTokenLimit: 128_000 },
    { id: 'claude-haiku-5-5', name: 'claude-haiku-5-5', displayName: 'N claude-haiku-5-5', supportedActions: ['generateContent'] },
  ]);
  assert.deepEqual(requests.map((r) => [r.method, r.url]), [
    ['GET', 'https://api.anthropic.com/v1/models?limit=100'], ['GET', 'https://api.anthropic.com/v1/models?limit=100&after_id=claude-viejo'],
  ]);
  const endless = client(() => ({ data: [info('claude-x')], has_more: true, first_id: 'x', last_id: 'x' }));
  assert.equal((await endless.llm.listModels()).length, 10);
  assert.equal(endless.requests.length, 10, 'page cap');
  const denied = client(() => httpError(401, 'authentication_error', 'invalid x-api-key'));
  await assert.rejects(() => denied.llm.listModels(), isKind('invalid_key'));
  assert.equal(denied.requests.length, 1);

  const listed = await listAvailableModels('anthropic', () => client(() => ({ data: [info('claude-opus-5-5', { display_name: '' }), info('claude-opus-4-8'), info('otro')], has_more: false, first_id: null, last_id: null })).llm);
  assert.equal(listed.success, true);
  assert.deepEqual(listed.models.map((m) => [m.id, m.name, m.isRecommended, !!m.description]), [['claude-opus-5-5', 'Claude Opus 5.5', true, true], ['claude-opus-4-8', 'N claude-opus-4-8', false, false]]);
  const failed = await listAvailableModels('anthropic', () => denied.llm);
  assert.equal(failed.models, DEFAULT_ANTHROPIC_MODELS);
  assert.match(failed.error!, /Claude rechazó la API Key/);
}

// --- Modelos según el proveedor.
assert.deepEqual(DEFAULT_ANTHROPIC_MODELS.map((m) => m.id), ['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-haiku-5-5', 'claude-fable-5-2']);
assert(DEFAULT_ANTHROPIC_MODELS.every((m) => m.description && m.isRecommended && m.rateLimitNote === undefined));
assert.deepEqual(anthropicModelInfos([{ id: 'gemini-4-hydrogen', name: 'models/gemini-4-hydrogen', supportedActions: ['generateContent'] }]), []);
assert(isAnthropicModelId('claude-opus-5-5') && isAnthropicModelId(' models/claude-x') && !isAnthropicModelId('gemini-4-hydrogen') && !isAnthropicModelId(''));
assert.deepEqual([defaultModelForProvider('gemini'), defaultModelForProvider('anthropic')], [DEFAULT_GEMINI_MODEL, DEFAULT_ANTHROPIC_MODEL]);
assert.deepEqual([fallbackModelForProvider('anthropic', DEFAULT_ANTHROPIC_MODEL), fallbackModelForProvider('anthropic', 'claude-opus-5-5')], [FALLBACK_ANTHROPIC_MODEL, DEFAULT_ANTHROPIC_MODEL]);
assert.deepEqual([fallbackModelForProvider('gemini', DEFAULT_GEMINI_MODEL), fallbackModelForProvider('gemini', 'gemini-2.5-pro')], [FALLBACK_GEMINI_MODEL, DEFAULT_GEMINI_MODEL]);
assert.equal(popularModelsForProvider('gemini'), DEFAULT_POPULAR_MODELS);
assert.equal(popularModelsForProvider('anthropic'), DEFAULT_ANTHROPIC_MODELS);

// --- requestStructured con Claude: la reserva es siempre de Claude, nunca de Gemini.
{
  const run = (llm: LlmClient, request: { model?: string; provider?: 'anthropic' | 'gemini'; maxOutputTokens?: number } = {}) =>
    requestStructured({ client: llm, invalidMessage: 'INVÁLIDO', request: { contents: [user('x')], schema: INVOICE_EXTRACTION_SCHEMA, model: MODEL, ...request } });
  const data = { issues: [] };
  for (const status of [500, 503, 529]) {
    const { llm, requests } = client((body, n) => (n === 1 ? httpError(status, 'overloaded_error', 'm') : obey(body, data)));
    const result = await run(llm);
    assert.deepEqual(requests.map((r) => r.body.model), [DEFAULT_ANTHROPIC_MODEL, FALLBACK_ANTHROPIC_MODEL], `${status}`);
    assert.equal(result.modelUsed, 'claude-haiku-5-5');
    assert.match(result.modelWarning!, /claude-sonnet-5-5 no respondió temporalmente\. Se utilizó claude-haiku-5-5/);
    assert.equal(requests[0].body.output_config.effort, 'low');
  }
  const gone = client((body, n) => (n === 1 ? httpError(404, 'not_found_error', 'm') : obey(body, data)));
  assert.match((await run(gone.llm, { model: 'claude-retirado' })).modelWarning!, /^Anthropic ya no ofrece el modelo claude-retirado\. Se utilizó claude-sonnet-5-5/);
  const limited = client(() => httpError(429, 'rate_limit_error', 'm'));
  await assert.rejects(() => run(limited.llm), isKind('rate_limited'));
  assert.equal(limited.requests.length, 1, '429 never chains billed requests');

  // Un modelo escrito a mano sin prefijo `claude-` sigue cayendo en Claude gracias a `client.provider`.
  const customGone = client((body, n) => (n === 1 ? httpError(404, 'not_found_error', 'm') : obey(body, data)));
  const customRes = await run(customGone.llm, { model: 'sonnet-5-5' });
  assert.deepEqual(customGone.requests.map((r) => r.body.model), ['sonnet-5-5', DEFAULT_ANTHROPIC_MODEL]);
  assert.equal(customRes.modelUsed, DEFAULT_ANTHROPIC_MODEL);
  assert.match(customRes.modelWarning!, /^Anthropic ya no ofrece el modelo sonnet-5-5\. Se utilizó claude-sonnet-5-5/);

  // Prompt caching automático solo en llamadas con herramientas o historial (no en escáneres de un solo disparo).
  const singleShot = client(() => message([textBlock('ok')]));
  await singleShot.llm.generate(ask());
  assert.equal(singleShot.requests[0].body.cache_control, undefined);
  const withTools = client(() => message([textBlock('ok')]));
  await withTools.llm.generate({ ...ask(), tools: [{ name: 'buscar', description: 'b' }] });
  assert.deepEqual(withTools.requests[0].body.cache_control, { type: 'ephemeral' });
  const multiTurn = client(() => message([textBlock('ok')]));
  await multiTurn.llm.generate({ model: MODEL, contents: [user('uno'), { role: 'model', parts: [{ type: 'text', text: 'dos' }] }, user('tres')] });
  assert.deepEqual(multiTurn.requests[0].body.cache_control, { type: 'ephemeral' });

  // Sin modelo, el proveedor explícito decide; 529 solo es transitorio en Claude.
  const byProvider = new ScriptedLlm([{ data }]);
  assert.equal((await run(byProvider, { model: undefined, provider: 'anthropic' })).modelUsed, DEFAULT_ANTHROPIC_MODEL);
  await assert.rejects(() => run(new ScriptedLlm([{ error: new LlmError('server', { status: 529 }) }]), { model: DEFAULT_GEMINI_MODEL }), LlmError);

  // Truncado: se recupera una vez, hasta 65 536.
  const truncated = client((body, n) => obey(body, data, n === 1 ? 'max_tokens' : undefined));
  await run(truncated.llm, { maxOutputTokens: 40_000 });
  assert.deepEqual(truncated.requests.map((r) => r.body.max_tokens), [40_000, 65_536]);
  await assert.rejects(() => run(client((body) => obey(body, data, 'max_tokens')).llm), /^Error: Claude agotó el límite de respuesta/);
  await assert.rejects(() => run(client(() => message([])).llm), /^Error: Claude no devolvió datos/);
  await assert.rejects(() => run(client(() => message([], 'pause_turn')).llm), /^Error: Claude no completó la respuesta \(CONTINUATION\)/);
  await assert.rejects(() => run(client(() => message([])).llm, { model: 'claude x' , provider: 'anthropic' }), /modelo Claude no es válido/);
  const invalid = client(() => message([textBlock('{')]));
  await assert.rejects(() => run(invalid.llm), /INVÁLIDO/);
  assert.equal(invalid.requests.length, 2, 'one bounded retry');
}

// --- Sin clave no hay petición.
assert.throws(() => createAnthropicLlmClient({ apiKey: '  ' }), /API Key de Anthropic/);

console.log('Anthropic adapter contract (headers, no SDK retries, streaming, signatures, per-model tools/thinking, scanner schemas, abort/timeout, errors, Claude-only fallback) passed.');
