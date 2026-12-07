// Clave de IA de la organización en el cliente (ADR 0014): un solo resolvedor, el transporte hacia el proxy de la API, el
// estado por cuenta y lo que ve cada rol. API sintética en `globalThis.fetch`; ninguna clave real.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { useSimulationStore } from '../store/useSimulationStore';
import { serializeSimulationStore } from '../store/persistence/serializeSimulationStore';
import { aiKeyScope, aiReady, currentOrganizationAiKey, resolveAiAccess, shouldCheckOrganizationAiKey, type AiAccessInput, type OrganizationAiKeysState } from '../features/ai/aiAccess';
import { createAiClient, currentAiAccess, ensureAiAccess, openAiClient } from '../features/ai/aiClient';
import { AI_PROXY_REASONS, anthropicErrorBody, geminiErrorBody, type AiProvider } from '../../shared/organizationAi';
import { LlmError } from '../services/llm/errors';
import { anthropicOrganizationProxyFetch } from '../services/llm/organizationProxy';
import { OrganizationAiKeyService } from '../services/organizationAiKeyService';
import { VOICE_NEEDS_GEMINI_MESSAGE, createAssistantSession } from '../features/assistant/session/assistantSession';
import { resetAssistantToolPorts } from '../features/agentTools/appAssistant/ports';
import { assistantErrorGuide } from '../features/assistant/chatUi';
import { ChatMessage } from '../features/assistant/components/ChatMessage';
import type { SyncSettings, UserProfile } from '../types';

const ORG_KEY = 'synthetic-organization-key-0001';
const LOCAL_KEY = 'synthetic-device-key-0002';
const serverUrl = 'https://ai-access.solarsim.invalid';
const user = (patch: Partial<UserProfile> = {}): UserProfile => ({ id: 'u-editor', name: 'Editora', email: 'editora@empresa.invalid', role: 'EDITOR', organizationId: 'org-a', organizationName: 'A', ...patch } as UserProfile);
const admin = user({ id: 'u-admin', role: 'ADMIN' });
const sync = (patch: Partial<SyncSettings> = {}): SyncSettings => ({ serverUrl, autoSyncEnabled: false, lastSyncTimestamp: null, authToken: null, currentUser: null, ...patch });
const store = useSimulationStore;
const s = () => store.getState();
const status = (configured: boolean, version = 1, extra: object = {}, provider: AiProvider = 'gemini') => ({ organizationId: 'org-a', provider, configured, version, ...extra });
/** Estado de los dos proveedores; por defecto Claude nunca se configuró. */
const statuses = (gemini: ReturnType<typeof status>, anthropic = status(false, 0, {}, 'anthropic')) => ({ gemini, anthropic });
const keys = (gemini: ReturnType<typeof status>, anthropic?: ReturnType<typeof status>) => Response.json({ organizationId: 'org-a', providers: statuses(gemini, anthropic) });

// ── 1. Precedencia del resolvedor ────────────────────────────────────────────────────────────────────────────────────────
{
  const editor = sync({ currentUser: user(), authToken: 't' });
  const scope = aiKeyScope(editor)!;
  const ready = (configured: boolean, anthropic = false): OrganizationAiKeysState => ({ scope, state: 'ready', statuses: statuses(status(configured), status(anthropic, 1, {}, 'anthropic')) });
  const input = (patch: Partial<AiAccessInput>): AiAccessInput => ({ syncSettings: editor, aiProvider: 'gemini', geminiApiKey: '', anthropicApiKey: '', organizationAiKeys: null, ...patch });
  const kind = (patch: Partial<AiAccessInput>) => { const a = resolveAiAccess(input(patch)); return a.kind === 'none' ? a.reason : a.kind; };
  assert.equal(kind({ organizationAiKeys: ready(true), geminiApiKey: LOCAL_KEY }), 'organization', 'la de la organización manda sobre la local');
  assert.equal(kind({ organizationAiKeys: ready(false), geminiApiKey: LOCAL_KEY }), 'local');
  assert.equal(kind({ organizationAiKeys: { scope, state: 'unsupported' }, geminiApiKey: LOCAL_KEY }), 'local', 'API anterior');
  assert.equal(kind({ organizationAiKeys: { scope, state: 'unsupported' } }), 'missing');
  assert.equal(kind({ organizationAiKeys: { scope, state: 'error' }, geminiApiKey: LOCAL_KEY }), 'local');
  assert.equal(kind({ organizationAiKeys: { scope, state: 'error' } }), 'unavailable');
  assert.equal(kind({ organizationAiKeys: ready(false) }), 'missing');
  assert.equal(kind({}), 'checking');
  assert.equal(kind({ syncSettings: sync(), geminiApiKey: ` ${LOCAL_KEY} ` }), 'local', 'sin sesión, como siempre');
  assert.equal(kind({ syncSettings: sync() }), 'missing');
  const expired = sync({ currentUser: user() });
  assert.equal(kind({ syncSettings: expired, organizationAiKeys: ready(true) }), 'reauth_required');
  assert.equal(kind({ syncSettings: expired, organizationAiKeys: ready(true), geminiApiKey: LOCAL_KEY }), 'local');
  for (const other of [user({ organizationId: 'org-b' }), user({ id: 'u-otra' })])
    assert.equal(kind({ syncSettings: sync({ currentUser: other, authToken: 't' }), organizationAiKeys: ready(true) }), 'checking', 'el estado de otra cuenta no cuenta');
  assert.equal(shouldCheckOrganizationAiKey(input({ geminiApiKey: LOCAL_KEY })), true, 'sin respuesta aún, la local espera');
  assert.equal(shouldCheckOrganizationAiKey(input({ geminiApiKey: LOCAL_KEY, organizationAiKeys: ready(false) })), false);
  assert.equal(shouldCheckOrganizationAiKey(input({ organizationAiKeys: ready(false) })), true, 'sin camino se vuelve a preguntar');
  assert.equal(shouldCheckOrganizationAiKey(input({ syncSettings: sync() })), false);
  assert.equal(aiReady(resolveAiAccess(input({}))), true);
  assert.equal(aiReady(resolveAiAccess(input({ organizationAiKeys: ready(false) }))), false);

  // Cada proveedor por su lado: la clave de uno (de la organización o local) nunca sirve para el otro.
  const CLAUDE_LOCAL = 'sk-ant-synthetic-device-0003';
  const claude = (patch: Partial<AiAccessInput>) => kind({ aiProvider: 'anthropic', ...patch });
  assert.equal(claude({ organizationAiKeys: ready(false, true), anthropicApiKey: CLAUDE_LOCAL }), 'organization');
  assert.equal(claude({ organizationAiKeys: ready(true, false), anthropicApiKey: CLAUDE_LOCAL }), 'local');
  assert.equal(claude({ organizationAiKeys: ready(true, false), geminiApiKey: LOCAL_KEY }), 'missing');
  assert.equal(kind({ organizationAiKeys: ready(false, true), anthropicApiKey: CLAUDE_LOCAL }), 'missing');
  assert.equal(claude({}), 'checking');
  assert.equal(claude({ organizationAiKeys: { scope, state: 'error' } }), 'unavailable');
  assert.equal(claude({ syncSettings: expired, organizationAiKeys: ready(true, true) }), 'reauth_required');
  const both = input({ aiProvider: 'anthropic', organizationAiKeys: ready(false, true), geminiApiKey: LOCAL_KEY });
  assert.deepEqual(resolveAiAccess(both), { provider: 'anthropic', kind: 'organization', scope, admin: false });
  assert.deepEqual(resolveAiAccess(both, 'gemini'), { provider: 'gemini', kind: 'local', apiKey: LOCAL_KEY }, 'pedido expreso, sea cual sea el activo');
  const none = (provider: AiProvider) => resolveAiAccess(input({ syncSettings: sync() }), provider);
  assert.deepEqual(none('gemini'), { provider: 'gemini', kind: 'none', reason: 'missing', message: 'Configura una API Key de Google Gemini en Ajustes → IA.' });
  assert.deepEqual(none('anthropic'), { provider: 'anthropic', kind: 'none', reason: 'missing', message: 'Configura una API Key de Anthropic Claude en Ajustes → IA.' });
  assert.equal(shouldCheckOrganizationAiKey(both, 'gemini'), false);
  assert.equal(shouldCheckOrganizationAiKey(input({ organizationAiKeys: ready(true, false) }), 'anthropic'), true, 'sin camino para ese proveedor se vuelve a preguntar');
}

// ── API sintética ────────────────────────────────────────────────────────────────────────────────────────────────────────
interface Call { url: string; method: string; headers: Headers; body: string; signal?: AbortSignal | null }
const calls: Call[] = [];
type Handler = (call: Call) => Response | Promise<Response> | undefined;
let handler: Handler = () => undefined;
globalThis.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
  const call: Call = { url: String(input instanceof Request ? input.url : input), method: init.method ?? 'GET', headers: new Headers(init.headers), body: typeof init.body === 'string' ? init.body : '', signal: init.signal };
  calls.push(call);
  return (await handler(call)) ?? Response.json({ error: 'sin ruta sintética' }, { status: 503 });
}) as typeof fetch;
const sse = (...events: unknown[]) => new Response(events.map((e) => (typeof e === 'string' ? e : `data: ${JSON.stringify(e)}\n\n`)).join(''), { headers: { 'content-type': 'text/event-stream' } });
const answer = (text: string) => ({ candidates: [{ index: 0, finishReason: 'STOP', content: { role: 'model', parts: [{ text }] } }] });
const signIn = (currentUser: UserProfile, patch: Record<string, unknown> = {}, token = 'token-1') =>
  store.setState({ syncSettings: sync({ currentUser, authToken: token }), aiProvider: 'gemini', geminiApiKey: '', anthropicApiKey: '', organizationAiKeys: null, ...patch } as never);
const proxyCalls = () => calls.filter((c) => c.url.includes('/api/ai/gemini/'));
const ask = async () => {
  const client = await openAiClient();
  let text = '';
  for await (const event of client.stream({ model: 'gemini-4-hydrogen', contents: [{ role: 'user', parts: [{ type: 'text', text: 'hola' }] }] })) if (event.type === 'text') text += event.text;
  return text;
};
const failureOf = async (run: () => Promise<unknown>): Promise<LlmError> => {
  try { await run(); } catch (error) { assert(error instanceof LlmError, String(error)); return error; }
  throw new Error('se esperaba un error');
};

// ── 2. Cliente por el proxy: ruta, sesión y ninguna clave ────────────────────────────────────────────────────────────────
{
  signIn(user(), { geminiApiKey: LOCAL_KEY });
  handler = (c) => (c.url.endsWith('/api/organization/ai-keys') ? keys(status(true)) : c.url.includes(':streamGenerateContent') ? sse(': ping\n\n', answer('Hola'), ': ping\n\n') : c.url.includes('/v1beta/models') ? Response.json({ models: [{ name: 'models/gemini-4-hydrogen', supportedGenerationMethods: ['generateContent'] }] }) : undefined);
  assert.equal(await ask(), 'Hola', 'espera el estado y usa el proxy aunque haya clave local');
  const [call] = proxyCalls();
  assert.equal(call.url, `${serverUrl}/api/ai/gemini/v1beta/models/gemini-4-hydrogen:streamGenerateContent?alt=sse`);
  assert.equal(call.headers.get('authorization'), 'Bearer token-1');
  assert(call.headers.get('x-solarsim-client'), 'la versión del cliente viaja como en el resto de la API');
  assert.deepEqual([...call.headers.keys()].filter((h) => h.startsWith('x-goog') || h === 'user-agent'), []);
  // Todo lo generado va en streaming (latidos contra el corte del túnel), también las salidas estructuradas.
  handler = (c) => (c.url.includes(':streamGenerateContent') ? sse(answer('{"ok":true}')) : undefined);
  const client = await openAiClient();
  const structured = await client.structured({ model: 'gemini-4-hydrogen', contents: [{ role: 'user', parts: [{ type: 'text', text: 'json' }] }], schema: { type: 'object', properties: { ok: { type: 'boolean' } } } } as never);
  assert.deepEqual(structured.data, { ok: true });
  handler = (c) => (c.url.includes('/v1beta/models') ? Response.json({ models: [{ name: 'models/gemini-4-hydrogen', supportedGenerationMethods: ['generateContent'] }] }) : undefined);
  assert.equal((await client.listModels())[0].id, 'gemini-4-hydrogen');
  for (const c of calls) assert(!`${c.url}${c.body}${JSON.stringify([...c.headers])}`.includes(LOCAL_KEY), 'la clave del dispositivo no sale');
}

// ── 3. Token renovado a mitad, y cambio de cuenta con el cliente abierto ─────────────────────────────────────────────────
{
  const client = await createAiClient(currentAiAccess());
  const models = () => client.listModels();
  store.setState({ syncSettings: { ...s().syncSettings, authToken: 'token-2' } });
  await models();
  assert.equal(calls.at(-1)!.headers.get('authorization'), 'Bearer token-2', 'el token vigente en cada petición');
  store.setState({ syncSettings: sync({ currentUser: user({ id: 'u-b', organizationId: 'org-b' }), authToken: 'token-b' }) });
  const before = calls.length;
  assert.equal((await failureOf(models)).kind, 'session_expired');
  assert.equal(calls.length, before, 'un cliente abierto por una cuenta nunca gasta la clave de otra');
}

// ── 4. Errores: sesión ≠ clave de la organización, según el rol ──────────────────────────────────────────────────────────
{
  const known = { organizationAiKeys: { scope: aiKeyScope(sync({ currentUser: user(), authToken: 'x' })), state: 'ready', statuses: statuses(status(true)) } };
  const knownAdmin = { organizationAiKeys: { ...known.organizationAiKeys, scope: aiKeyScope(sync({ currentUser: admin, authToken: 'x' })) } };
  const proxyError = (code: number, reason: string, message = 'detalle') => () => Response.json(geminiErrorBody(code, 'X', message, [reason]), { status: code });
  signIn(user(), known);
  handler = proxyError(424, AI_PROXY_REASONS.keyRejected);
  let error = await failureOf(ask);
  assert.equal(error.kind, 'organization_key');
  assert.match(error.message, /Pide a un administrador/);
  assert.equal(assistantErrorGuide({ code: error.kind, message: error.message }, false)!.action, undefined);
  signIn(admin, knownAdmin);
  error = await failureOf(ask);
  assert.match(error.message, /Ajustes → IA/);
  const guide = assistantErrorGuide({ code: error.kind, message: error.message }, true)!;
  assert.equal(guide.action, 'settings');
  const html = renderToStaticMarkup(createElement(ChatMessage, { role: 'assistant', variant: 'error', text: error.message, guide, onOpenSettings() {}, onRetry() {} }));
  assert.match(html, /Abrir ajustes de IA/);
  // La organización se quedó sin clave: el aviso, y el estado se vuelve a consultar.
  signIn(user(), known);
  handler = (c) => (c.url.endsWith('/ai-keys') ? keys(status(false, 2)) : proxyError(409, AI_PROXY_REASONS.keyMissing)());
  assert.equal((await failureOf(ask)).kind, 'organization_key');
  await s().loadOrganizationAiKey();
  assert.equal(resolveAiAccess(s()).kind, 'none');
  // API devuelta a una versión sin proxy (rollback): se redescubre y queda la clave local.
  signIn(user(), { ...known, geminiApiKey: LOCAL_KEY });
  handler = () => new Response('404 Not Found', { status: 404 });
  assert.equal((await failureOf(ask)).kind, 'organization_key');
  await s().loadOrganizationAiKey();
  assert.deepEqual(resolveAiAccess(s()), { provider: 'gemini', kind: 'local', apiKey: LOCAL_KEY });
  // Límite por usuario y modelo inexistente conservan su significado.
  signIn(user(), known);
  handler = proxyError(429, AI_PROXY_REASONS.busy, 'Espera un momento.');
  error = await failureOf(ask);
  assert.deepEqual([error.kind, error.message], ['rate_limited', 'Espera un momento.']);
  handler = proxyError(404, 'OTRO', 'models/x is not found');
  assert.equal((await failureOf(ask)).kind, 'not_found');
  // Un fallo tardío llega dentro del flujo ya abierto.
  handler = () => sse(': ping\n\n', geminiErrorBody(424, 'FAILED_PRECONDITION', 'x', [AI_PROXY_REASONS.keyRejected]));
  assert.equal((await failureOf(ask)).kind, 'organization_key');
  // Sesión: renovación caída = red; renovación rechazada = sesión expirada (y el token queda invalidado).
  signIn(user(), known, 'token-caido');
  handler = (c) => (c.url.endsWith('/api/auth/refresh') ? Response.json({}, { status: 503 }) : Response.json({ error: 'Sesión no válida' }, { status: 401 }));
  assert.equal((await failureOf(ask)).kind, 'network');
  signIn(user(), known, 'token-muerto');
  handler = () => Response.json({ error: 'Sesión no válida' }, { status: 401 });
  error = await failureOf(ask);
  assert.equal(error.kind, 'session_expired');
  assert.equal(assistantErrorGuide({ code: error.kind, message: error.message }, false)!.action, 'sign_in');
}

// ── 4b. Claude por el proxy: ruta, sesión en vez de la clave ficticia, versión de la API y errores que nombran a Anthropic ──
const claudeSse = (...events: { type: string }[]) => sse(...events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`));
/** Respuesta completa de Claude con esos bloques, en los eventos de su API. */
const claudeAnswer = (...blocks: ({ text: string } | { thinking: string; signature: string } | { tool: string; id: string; input: object })[]) => claudeSse(
  { type: 'message_start', message: { id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-sonnet-5-5', content: [], stop_reason: null, usage: { input_tokens: 5, output_tokens: 1 } } } as never,
  ...blocks.flatMap((block, index) => {
    const [content, deltas] = 'text' in block ? [{ type: 'text', text: '' }, [{ type: 'text_delta', text: block.text }]]
      : 'thinking' in block ? [{ type: 'thinking', thinking: '', signature: '' }, [{ type: 'thinking_delta', thinking: block.thinking }, { type: 'signature_delta', signature: block.signature }]]
        : [{ type: 'tool_use', id: block.id, name: block.tool, input: {} }, [{ type: 'input_json_delta', partial_json: JSON.stringify(block.input) }]];
    return [{ type: 'content_block_start', index, content_block: content }, ...deltas.map((delta) => ({ type: 'content_block_delta', index, delta })), { type: 'content_block_stop', index }];
  }),
  { type: 'message_delta', delta: { stop_reason: blocks.some((b) => 'tool' in b) ? 'tool_use' : 'end_turn' }, usage: { output_tokens: 3 } } as never,
  { type: 'message_stop' },
);
const CLAUDE_KEY = 'sk-ant-synthetic-device-0003';
const claudeStatus = (configured: boolean, version = 1, extra: object = {}) => status(configured, version, extra, 'anthropic');
const claudeCalls = () => calls.filter((c) => c.url.includes('/api/ai/anthropic/'));
{
  const request = { model: 'claude-sonnet-5-5', contents: [{ role: 'user' as const, parts: [{ type: 'text' as const, text: 'hola' }] }] };
  const askClaude = async () => {
    const client = await openAiClient();
    let text = '';
    for await (const event of client.stream(request)) if (event.type === 'text') text += event.text;
    return text;
  };
  signIn(user(), { aiProvider: 'anthropic', anthropicApiKey: CLAUDE_KEY, geminiApiKey: LOCAL_KEY }, 'token-claude');
  handler = (c) => (c.url.endsWith('/ai-keys') ? keys(status(false), claudeStatus(true)) : c.url.endsWith('/v1/messages') ? claudeAnswer({ text: 'Hola desde Claude' }) : undefined);
  const from = calls.length;
  assert.equal(await askClaude(), 'Hola desde Claude', 'la clave de la organización manda sobre la local');
  const [call] = claudeCalls();
  assert.equal(call.url, `${serverUrl}/api/ai/anthropic/v1/messages`);
  assert.equal(call.method, 'POST');
  assert.equal(call.headers.get('authorization'), 'Bearer token-claude', 'la sesión sustituye al portador ficticio del SDK');
  assert.equal(call.headers.get('anthropic-version'), '2026-10-21', 'la versión que habla el SDK, no la de reserva del servidor');
  assert.deepEqual([...call.headers.keys()].sort(), ['anthropic-version', 'authorization', 'content-type', 'x-solarsim-client'], 'ninguna otra cabecera del SDK');
  // Todo lo generado pide streaming; el listado de modelos va por GET.
  const client = await openAiClient();
  assert.equal((await client.generate(request)).text, 'Hola desde Claude');
  assert(claudeCalls().every((c) => JSON.parse(c.body).stream === true));
  handler = (c) => (c.url.includes('/v1/models') ? Response.json({ data: [{ type: 'model', id: 'claude-sonnet-5-5', display_name: 'Claude Sonnet 5.5' }], has_more: false, first_id: null, last_id: null }) : undefined);
  assert.equal((await client.listModels())[0].id, 'claude-sonnet-5-5');
  assert.equal(calls.at(-1)!.headers.get('content-type'), null);
  for (const c of calls.slice(from)) assert(!new RegExp(`${CLAUDE_KEY}|${LOCAL_KEY}|organization-proxy`).test(`${c.url}${c.body}${JSON.stringify([...c.headers])}`), 'ni claves del dispositivo ni la ficticia');
  // `anthropic-beta` pasa; lo demás, aunque llegue como objeto Headers, no.
  handler = () => Response.json({});
  const raw = anthropicOrganizationProxyFetch({ serverUrl, admin: false, token: () => 'token-claude', onKeyUnavailable() {} });
  await raw(`${serverUrl}/api/ai/anthropic/v1/messages`, { method: 'POST', body: '{}', headers: new Headers({ Authorization: 'Bearer organization-proxy', 'X-Api-Key': 'organization-proxy', 'Anthropic-Version': '2026-10-21', 'Anthropic-Beta': 'uno-2026,dos-2026', 'anthropic-dangerous-direct-browser-access': 'true', 'x-stainless-lang': 'js' }) });
  assert.deepEqual(Object.fromEntries([...calls.at(-1)!.headers].filter(([name]) => name !== 'x-solarsim-client')), { authorization: 'Bearer token-claude', 'content-type': 'application/json', 'anthropic-version': '2026-10-21', 'anthropic-beta': 'uno-2026,dos-2026' });

  // Errores: los del proxy, los de la API fuera de él y el que llega dentro del flujo.
  const knownFor = (currentUser: UserProfile) => ({ aiProvider: 'anthropic', organizationAiKeys: { scope: aiKeyScope(sync({ currentUser })), state: 'ready', statuses: statuses(status(true), claudeStatus(true)) } });
  const proxyError = (code: number, type: string, message: string, ...reasons: string[]) => () => Response.json(anthropicErrorBody(type, message, ...reasons), { status: code });
  const claudeFailure = async () => {
    const error = await failureOf(askClaude);
    assert.equal(error.provider, 'anthropic', 'el error conserva su proveedor');
    assert.doesNotMatch(error.message, /Google|Gemini/);
    return error;
  };
  signIn(user(), knownFor(user()), 'token-claude');
  handler = proxyError(424, 'organization_key_error', 'x', AI_PROXY_REASONS.keyRejected);
  let error = await claudeFailure();
  assert.deepEqual([error.kind, error.message], ['organization_key', 'Anthropic rechazó la clave de IA de la organización. Pide a un administrador que la revise.']);
  signIn(admin, knownFor(admin), 'token-claude-admin');
  error = await claudeFailure();
  assert.equal(error.message, 'Anthropic rechazó la clave de IA de la organización. Revísala en Ajustes → IA.');
  signIn(user(), knownFor(user()), 'token-claude');
  handler = () => claudeSse(anthropicErrorBody('organization_key_error', 'x', AI_PROXY_REASONS.keyRejected));
  assert.match((await claudeFailure()).message, /^Anthropic rechazó la clave/, 'dentro del flujo ya abierto');
  handler = proxyError(429, 'rate_limit_error', 'Espera un momento.', AI_PROXY_REASONS.busy);
  error = await claudeFailure();
  assert.deepEqual([error.kind, error.message], ['rate_limited', 'Espera un momento.']);
  handler = proxyError(529, 'overloaded_error', 'Overloaded');
  assert.equal((await claudeFailure()).kind, 'server');
  handler = () => new Response('<html>502</html>', { status: 502 });
  assert.equal((await claudeFailure()).kind, 'server', 'la página del túnel');
  handler = () => { throw new TypeError('sin red'); };
  error = await claudeFailure();
  assert.deepEqual([error.kind, error.message], ['network', 'No hay conexión con el servidor de la organización. Revisa tu conexión a internet.']);
  // Sin clave: el aviso nombra al proveedor y el estado se vuelve a consultar; la de Gemini sigue en pie.
  handler = (c) => (c.url.endsWith('/ai-keys') ? keys(status(true), claudeStatus(false, 2)) : proxyError(409, 'organization_key_error', 'x', AI_PROXY_REASONS.keyMissing)());
  error = await claudeFailure();
  assert.deepEqual([error.kind, error.message], ['organization_key', 'La organización no tiene una clave de IA de Anthropic disponible. Pide a un administrador que la configure.']);
  await s().loadOrganizationAiKey();
  assert.deepEqual([resolveAiAccess(s()).kind, resolveAiAccess(s(), 'gemini').kind], ['none', 'organization']);
  // API sin este proxy, y sesión: renovación caída = red; rechazada = sesión expirada.
  signIn(user(), knownFor(user()), 'token-claude');
  handler = () => new Response('404 Not Found', { status: 404 });
  assert.equal((await claudeFailure()).kind, 'organization_key');
  await s().loadOrganizationAiKey();
  signIn(user(), knownFor(user()), 'token-claude-caido');
  handler = (c) => (c.url.endsWith('/api/auth/refresh') ? Response.json({}, { status: 503 }) : Response.json({ error: 'Sesión no válida' }, { status: 401 }));
  assert.equal((await claudeFailure()).kind, 'network');
  signIn(user(), knownFor(user()), 'token-claude-muerto');
  handler = () => Response.json({ error: 'Sesión no válida' }, { status: 401 });
  assert.equal((await claudeFailure()).kind, 'session_expired');
}

// ── 5. Estado: CAS, respuestas tardías, cierre de sesión y nada persistido ───────────────────────────────────────────────
{
  signIn(admin);
  handler = () => keys(status(false, 0));
  await s().loadOrganizationAiKey();
  // Guardar mientras una lectura anterior sigue en vuelo: la lectura no pisa el resultado.
  let release!: (r: Response) => void;
  handler = (c) => (c.method === 'PUT' ? Response.json(status(true, 1, { last4: '0001' })) : new Promise<Response>((r) => { release = r; }));
  const slow = s().loadOrganizationAiKey();
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(await s().saveOrganizationAiKey(ORG_KEY), { success: true });
  assert.deepEqual(JSON.parse(calls.at(-1)!.body), { apiKey: ORG_KEY, baseVersion: 0 });
  release(keys(status(false, 0)));
  await slow;
  assert.equal(s().organizationAiKeys!.statuses!.gemini.version, 1);
  assert(!JSON.stringify(s()).includes(ORG_KEY), 'la clave guardada no pasa por el store');
  assert(calls.at(-1)!.url.endsWith('/api/organization/ai-keys/gemini'), 'sin decir cuál, la de Gemini');
  // La de Claude va a su ruta y con su propia versión; la de Gemini no cambia.
  handler = (c) => (c.method === 'GET' ? Response.json({ organizationId: 'org-a', provider: 'anthropic', apiKey: CLAUDE_KEY, version: 1 }) : Response.json(claudeStatus(c.method === 'PUT', c.method === 'PUT' ? 1 : 2)));
  assert.deepEqual(await s().saveOrganizationAiKey(CLAUDE_KEY, 'anthropic'), { success: true });
  assert.deepEqual([calls.at(-1)!.url, JSON.parse(calls.at(-1)!.body)], [`${serverUrl}/api/organization/ai-keys/anthropic`, { apiKey: CLAUDE_KEY, baseVersion: 0 }]);
  assert.deepEqual([currentOrganizationAiKey(s(), 'gemini')!.status!.last4, currentOrganizationAiKey(s(), 'anthropic')!.status!.configured], ['0001', true]);
  assert(!JSON.stringify(s()).includes(CLAUDE_KEY));
  assert.equal(await OrganizationAiKeyService.reveal({ serverUrl, token: 'token-1', organizationId: 'org-a' }, 'anthropic'), CLAUDE_KEY);
  assert(calls.at(-1)!.url.endsWith('/api/organization/ai-keys/anthropic/reveal'));
  assert.deepEqual(await s().saveOrganizationAiKey(null, 'anthropic'), { success: true });
  assert.equal(calls.at(-1)!.url, `${serverUrl}/api/organization/ai-keys/anthropic?baseVersion=1`);
  // Una respuesta del otro proveedor no se aplica.
  handler = () => Response.json(status(true, 9));
  assert.equal((await s().saveOrganizationAiKey(CLAUDE_KEY, 'anthropic')).success, false);
  assert.equal(currentOrganizationAiKey(s(), 'anthropic')!.status!.version, 2);
  // Conflicto: se adopta el estado real y se avisa; no se reintenta a ciegas.
  handler = () => Response.json({ error: 'Otro administrador la cambió.', current: status(true, 4, { last4: '9999' }) }, { status: 409 });
  const conflict = await s().saveOrganizationAiKey(null);
  assert.deepEqual(conflict, { success: false, error: 'Otro administrador la cambió.' });
  assert.equal(s().organizationAiKeys!.statuses!.gemini.version, 4);
  // Nada en el dispositivo.
  assert(!JSON.stringify(serializeSimulationStore(s() as never)).includes('organizationAiKey'));
  // La respuesta de otra organización no se aplica.
  signIn(user());
  handler = () => Response.json({ organizationId: 'org-b', providers: statuses({ ...status(true), organizationId: 'org-b' }) });
  await s().loadOrganizationAiKey();
  assert.equal(s().organizationAiKeys!.state, 'error');
  // Cerrar sesión con una lectura en vuelo.
  signIn(user());
  handler = () => new Promise<Response>((r) => { release = r; });
  const late = s().loadOrganizationAiKey();
  await new Promise((r) => setTimeout(r, 5));
  s().logoutUser();
  assert.equal(s().organizationAiKeys, null);
  release(keys(status(true)));
  await late;
  assert.equal(s().organizationAiKeys, null, 'una respuesta tardía no revive la sesión cerrada');
  // Iniciar sesión consulta el estado sin que nadie lo pida.
  handler = (c) => (c.url.endsWith('/api/auth/login') ? Response.json({ success: true, token: 'token-login', user: user() }) : c.url.endsWith('/ai-keys') ? keys(status(true)) : undefined);
  const login = await s().loginUser('editora@empresa.invalid', 'synthetic-password');
  assert.equal(login.success, true);
  assert.equal((await ensureAiAccess()).kind, 'organization');
  s().setSyncSettings({ currentUser: user({ organizationId: 'org-b' }) });
  assert.equal(s().organizationAiKeys, null, 'cambiar de organización descarta el estado');
}

// ── 5b. Un ADMIN la activa con otra persona dentro de la app: la siguiente llamada ya usa la de todos ─────────────────────
{
  const asks = () => calls.filter((c) => c.url.endsWith('/ai-keys')).length;
  signIn(user(), { geminiApiKey: LOCAL_KEY });
  handler = (c) => (c.url.endsWith('/ai-keys') ? keys(status(false)) : undefined);
  let before = asks();
  assert.equal((await ensureAiAccess()).kind, 'local');
  assert.equal(asks(), before + 1, 'una sola consulta: la primera comprobación ya contestó');
  // Activada después de saber que no había: ninguna llamada posterior sale con la del dispositivo, tampoco varias a la vez.
  handler = (c) => (c.url.endsWith('/ai-keys') ? keys(status(true, 2)) : undefined);
  before = asks();
  assert.deepEqual((await Promise.all([ensureAiAccess(), ensureAiAccess()])).map((a) => a.kind), ['organization', 'organization']);
  assert.equal(asks(), before + 1, 'las simultáneas comparten la consulta');
  await ensureAiAccess();
  assert.equal(asks(), before + 1, 'con la de la organización no se vuelve a preguntar');
  // Servidor caído o lento: la clave del dispositivo sigue sirviendo, con una espera corta.
  const known = { geminiApiKey: LOCAL_KEY, organizationAiKeys: { scope: aiKeyScope(sync({ currentUser: user() }))!, state: 'ready', statuses: statuses(status(false)) } };
  signIn(user(), known);
  handler = () => { throw new TypeError('sin red'); };
  assert.equal((await ensureAiAccess()).kind, 'local');
  signIn(user(), known);
  let release!: (r: Response) => void;
  handler = (c) => (c.url.endsWith('/ai-keys') ? new Promise<Response>((r) => { release = r; }) : undefined);
  assert.equal((await ensureAiAccess(20)).kind, 'local', 'no espera indefinidamente');
  release(keys(status(false)));
  // La cuenta cambia durante esa espera: lo que pidió una no sale con el acceso de otra.
  await new Promise((r) => setTimeout(r, 5));
  const switched = ensureAiAccess();
  await new Promise((r) => setTimeout(r, 5));
  s().setSyncSettings({ currentUser: user({ id: 'u-otra', organizationId: 'org-b' }) });
  release(keys(status(true, 2)));
  await assert.rejects(switched, /La sesión cambió/);
  // Una consulta que leyó «sin clave» sigue en vuelo cuando el ADMIN la activa (auditoría de Sol, 2026-12-06): la llamada posterior
  // hace la suya y no hereda aquella respuesta; la antigua, al llegar, tampoco la pisa. Con y sin estado previo.
  // Tampoco si la antigua era de la API anterior (404 durante el despliegue).
  const stale = [() => keys(status(false)), () => Response.json({ error: 'Not found' }, { status: 404 })];
  for (const patch of [known, { geminiApiKey: LOCAL_KEY }]) for (const answerLate of stale) {
    signIn(user(), patch);
    let late!: (r: Response) => void;
    handler = (c) => (c.url.endsWith('/ai-keys') ? new Promise<Response>((r) => { late = r; }) : undefined);
    const old = s().loadOrganizationAiKey();
    await new Promise((r) => setTimeout(r, 5));
    const releaseOld = late;
    handler = (c) => (c.url.endsWith('/ai-keys') ? keys(status(true, 2)) : undefined);
    setTimeout(() => releaseOld(answerLate()), 20);
    assert.equal((await ensureAiAccess()).kind, 'organization');
    await old;
    assert.equal(currentAiAccess().kind, 'organization', 'la respuesta antigua no la pisa');
  }
}

// ── 6. Asistente: editora en un dispositivo nuevo, y sesión cambiada a mitad del turno ───────────────────────────────────
{
  const start = (patch: Record<string, unknown> = {}) => {
    signIn(user(), { appAssistantEnabled: true, geminiModel: 'gemini-4-hydrogen', ...patch });
    resetAssistantToolPorts();
    const session = createAssistantSession({ sleep: async () => {} });
    session.connectPorts();
    return session;
  };
  const last = (session: ReturnType<typeof start>) => session.getState().messages.at(-1) as any;
  handler = (c) => (c.url.endsWith('/ai-keys') ? keys(status(true)) : c.url.includes(':streamGenerateContent') ? sse(answer('Listo, sin clave.')) : undefined);
  let session = start();
  await session.send('Hola');
  assert.equal(last(session).outcome, 'finished', JSON.stringify(last(session).error) ?? 'sin error');
  assert.equal(last(session).turn.text, 'Listo, sin clave.');

  // Sin ningún camino: el error dice qué falta y los adjuntos vuelven al compositor.
  handler = (c) => (c.url.endsWith('/ai-keys') ? keys(status(false)) : undefined);
  session = start();
  await session.addFiles([{ name: 'factura.pdf', arrayBuffer: async () => new TextEncoder().encode('%PDF-1.4 sintética').buffer as ArrayBuffer }] as never);
  await session.send('Lee esto');
  assert.equal(last(session).error.code, 'missing_key');
  assert.equal(session.getState().busy, false);
  assert.deepEqual(session.getState().files.map((f) => f.name), ['factura.pdf']);

  // La cuenta cambia mientras el modelo responde: la petición se corta y nada llega a la otra cuenta.
  let opened!: () => void;
  const streaming = new Promise<void>((r) => { opened = r; });
  handler = (c) => {
    if (c.url.endsWith('/ai-keys')) return keys(status(true));
    if (!c.url.includes(':streamGenerateContent')) return undefined;
    opened();
    return new Promise<Response>((_, reject) => c.signal!.addEventListener('abort', () => reject(c.signal!.reason), { once: true }));
  };
  session = start();
  const turn = session.send('Resume mis propuestas');
  await streaming;
  const count = proxyCalls().length;
  store.setState({ syncSettings: sync({ currentUser: user({ id: 'u-b', organizationId: 'org-b' }), authToken: 'token-b' }), sessionGeneration: s().sessionGeneration + 1, organizationAiKeys: null });
  session.syncOwner(); // en la app lo llama la suscripción de la sesión única
  await turn;
  assert.equal(proxyCalls().at(-1)!.signal!.aborted, true);
  assert.equal(proxyCalls().length, count, 'sin reintentos con la otra cuenta');
  assert.deepEqual(session.getState().messages, [], 'la conversación de la otra cuenta se descarta');

  // La cuenta cambia mientras se espera el estado de la IA: ni la nota de voz ni un escaneo (`openAiClient`) salen con la otra.
  const switchWhileChecking = async (start: () => Promise<unknown>) => {
    let answerStatus!: (r: Response) => void;
    handler = (c) => (c.url.endsWith('/ai-keys') ? new Promise<Response>((r) => { answerStatus = r; }) : c.url.includes(':streamGenerateContent') ? sse(answer('texto ajeno')) : undefined);
    const before = proxyCalls().length;
    const pending = start().then((value) => ({ value }), (error: Error) => ({ error }));
    while (!answerStatus) await new Promise((r) => setTimeout(r, 1));
    const other = sync({ currentUser: user({ id: 'u-b', organizationId: 'org-b' }), authToken: 'token-b' });
    store.setState({ syncSettings: other, sessionGeneration: s().sessionGeneration + 1, organizationAiKeys: { scope: aiKeyScope(other)!, state: 'ready', statuses: statuses({ ...status(true), organizationId: 'org-b' }) } });
    answerStatus(keys(status(true)));
    const result = await pending;
    assert.equal(proxyCalls().length, before, 'nada de la cuenta anterior sale con la nueva');
    return result;
  };
  session = start({ voiceInputEnabled: true });
  assert.deepEqual(await switchWhileChecking(() => {
    const note = session.sendVoiceNote({ bytes: new Uint8Array(4096), mimeType: 'audio/wav', seconds: 2 });
    return note.finally(() => session.syncOwner());
  }), { value: null });
  assert.equal(session.getState().draft, '');
  signIn(user(), { geminiApiKey: LOCAL_KEY });
  const scan = await switchWhileChecking(ask);
  assert('error' in scan && /sesión cambió/.test(scan.error.message), JSON.stringify(scan));

  // Una conversación nueva durante la espera también descarta la nota antes de enviarla.
  let free!: (r: Response) => void;
  handler = (c) => (c.url.endsWith('/ai-keys') ? new Promise<Response>((r) => { free = r; }) : c.url.includes(':streamGenerateContent') ? sse(answer('tarde')) : undefined);
  session = start({ voiceInputEnabled: true });
  const sent = proxyCalls().length;
  const discarded = session.sendVoiceNote({ bytes: new Uint8Array(4096), mimeType: 'audio/wav', seconds: 2 });
  while (!free) await new Promise((r) => setTimeout(r, 1));
  session.reset();
  free(keys(status(true)));
  assert.equal(await discarded, null);
  assert.equal(proxyCalls().length, sent, 'la nota descartada no llega al modelo');
}

// ── 6b. Cambiar de proveedor entre turnos de la misma conversación, y notas de voz con Claude activo ─────────────────────
{
  const geminiParts = (...parts: object[]) => sse({ candidates: [{ index: 0, finishReason: 'STOP', content: { role: 'model', parts } }] });
  signIn(user(), { appAssistantEnabled: true, geminiModel: 'gemini-4-hydrogen', anthropicModel: 'claude-sonnet-5-5', voiceInputEnabled: true, voiceAutoSend: false }, 'token-mixto');
  resetAssistantToolPorts();
  const session = createAssistantSession({ sleep: async () => {} });
  session.connectPorts();
  const last = () => session.getState().messages.at(-1) as any;
  /** Un turno con una herramienta: la primera ronda la pide y la segunda responde. */
  const turn = async (provider: AiProvider, text: string) => {
    s().setAiProvider(provider);
    const from = calls.length;
    let round = 0;
    handler = (c) => {
      if (c.url.endsWith('/ai-keys')) return keys(status(true), claudeStatus(true));
      if (!/\/api\/ai\//.test(c.url)) return undefined;
      round++;
      if (provider === 'anthropic') return round === 1
        ? claudeAnswer({ thinking: 'Pienso en Claude', signature: 'firma-claude' }, { tool: 'search_projects', id: 'toolu_1', input: { query: 'x' } })
        : claudeAnswer({ thinking: 'Cierro', signature: 'firma-claude-2' }, { text });
      return round === 1
        ? geminiParts({ text: 'Pienso en Gemini', thought: true, thoughtSignature: 'ZmlybWEtZ2VtaW5p' }, { functionCall: { name: 'search_projects', args: { query: 'x' } }, thoughtSignature: 'ZmlybWEtZ2VtaW5p' })
        : geminiParts({ text });
    };
    await session.send(`Pregunta a ${provider}`);
    assert.equal(last().outcome, 'finished', JSON.stringify(last().error));
    assert.equal(last().turn.text, text);
    const sent = calls.slice(from).filter((c) => /\/api\/ai\//.test(c.url));
    assert.deepEqual(sent.map((c) => c.url.includes(`/api/ai/${provider}/`)), [true, true]);
    return sent.map((c) => c.body);
  };
  await turn('gemini', 'Uno, con Gemini.');
  const claudeBodies = await turn('anthropic', 'Dos, con Claude.');
  for (const body of claudeBodies) {
    assert.match(body, /Uno, con Gemini\./, 'la conversación sigue');
    assert.doesNotMatch(body, /ZmlybWEtZ2VtaW5p|Pienso en Gemini/, 'sin el razonamiento de Gemini');
    assert.equal(JSON.parse(body).model, 'claude-sonnet-5-5');
    assert.deepEqual([JSON.parse(body).thinking, JSON.parse(body).output_config], [{ type: 'adaptive', display: 'summarized' }, { effort: 'medium' }]);
  }
  assert.match(claudeBodies[1], /firma-claude/, 'el suyo sí vuelve dentro del turno');
  for (const body of await turn('gemini', 'Tres, otra vez con Gemini.')) {
    assert.match(body, /Dos, con Claude\./);
    assert.doesNotMatch(body, /firma-claude|Pienso en Claude/, 'sin el razonamiento de Claude');
  }
  await turn('anthropic', 'Cuatro, y de vuelta.');

  // Notas de voz: siempre por Gemini, también con Claude activo.
  const note = { bytes: new Uint8Array(4096), mimeType: 'audio/wav', seconds: 2 };
  let from = calls.length;
  handler = (c) => (c.url.includes('/api/ai/gemini/') ? sse(answer('Ponle baterías')) : undefined);
  assert.equal(await session.sendVoiceNote(note), 'Ponle baterías');
  assert.equal(s().aiProvider, 'anthropic');
  assert.deepEqual(calls.slice(from).map((c) => /\/api\/ai\/(\w+)\//.exec(c.url)?.[1]), ['gemini']);
  // Solo Claude (en la organización o en este equipo): se explica, y el audio no sale.
  from = calls.length;
  handler = (c) => (c.url.endsWith('/ai-keys') ? keys(status(false, 2), claudeStatus(true)) : undefined);
  signIn(user(), {}, 'token-mixto');
  s().setAiProvider('anthropic');
  assert.equal(await session.sendVoiceNote(note), null);
  assert.equal(session.getState().composerError, VOICE_NEEDS_GEMINI_MESSAGE);
  assert.equal(session.getState().transcribing, false);
  assert.deepEqual(calls.slice(from).filter((c) => !c.url.endsWith('/ai-keys')), []);
  store.setState({ syncSettings: sync(), organizationAiKeys: null, anthropicApiKey: CLAUDE_KEY });
  from = calls.length;
  const local = createAssistantSession({ sleep: async () => {} });
  assert.equal(await local.sendVoiceNote(note), null);
  assert.equal(local.getState().composerError, VOICE_NEEDS_GEMINI_MESSAGE);
  assert.equal(calls.length, from);
  // Sin ninguna clave de Claude, el chat dice cuál falta y lleva a Ajustes.
  store.setState({ anthropicApiKey: '' });
  await local.send('Hola');
  const missing = (local.getState().messages.at(-1) as any).error;
  assert.deepEqual(missing, { code: 'missing_key', message: 'Configura una API Key de Anthropic Claude en Ajustes → IA.' });
  assert.deepEqual(assistantErrorGuide(missing, false), { title: 'Falta la clave de Claude.', text: 'Configúrala en Ajustes de IA y vuelve a intentarlo.', action: 'settings' });
  assert.equal(assistantErrorGuide({ code: 'missing_key', message: 'Configura una API Key de Google Gemini en Ajustes → IA.' }, false), undefined, 'la de Gemini, como siempre');
}

// ── 7. Nadie más decide con la clave local ───────────────────────────────────────────────────────────────────────────────
{
  const files = (dir: string): string[] => readdirSync(dir).flatMap((name) => { const full = path.join(dir, name); return statSync(full).isDirectory() ? (name === 'tests' ? [] : files(full)) : /\.tsx?$/.test(name) ? [full] : []; });
  const readers = files('src').filter((file) => /geminiApiKey|anthropicApiKey/.test(readFileSync(file, 'utf8'))).sort();
  assert.deepEqual(readers, [
    'src/components/settings/sections/IntegrationsSection.tsx',
    'src/components/settings/sections/OrganizationAiKeyPanel.tsx',
    'src/features/ai/aiAccess.ts',
    'src/store/persistence/serializeSimulationStore.ts',
    'src/store/slices/aiSlice.ts',
    'src/store/types.ts',
  ], 'el acceso a la IA se pregunta a src/features/ai, no a `geminiApiKey` ni a `anthropicApiKey`');
}

console.log('Organization AI key on the client: precedence, proxy transport, session changes, error mapping and state isolation passed.');
process.exit(0);
