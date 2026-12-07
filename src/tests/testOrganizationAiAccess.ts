// Clave de IA de la organización en el cliente (ADR 0014): un solo resolvedor, el transporte hacia el proxy de la API, el
// estado por cuenta y lo que ve cada rol. API sintética en `globalThis.fetch`; ninguna clave real.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { useSimulationStore } from '../store/useSimulationStore';
import { serializeSimulationStore } from '../store/persistence/serializeSimulationStore';
import { aiKeyScope, aiReady, resolveAiAccess, shouldCheckOrganizationAiKey, type AiAccessInput, type OrganizationAiKeyState } from '../features/ai/aiAccess';
import { createAiClient, currentAiAccess, ensureAiAccess, openAiClient } from '../features/ai/aiClient';
import { AI_PROXY_REASONS, geminiErrorBody } from '../../shared/organizationAi';
import { LlmError } from '../services/llm/errors';
import { createAssistantSession } from '../features/assistant/session/assistantSession';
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
const status = (configured: boolean, version = 1, extra: object = {}) => ({ organizationId: 'org-a', configured, version, ...extra });

// ── 1. Precedencia del resolvedor ────────────────────────────────────────────────────────────────────────────────────────
{
  const editor = sync({ currentUser: user(), authToken: 't' });
  const scope = aiKeyScope(editor)!;
  const ready = (configured: boolean): OrganizationAiKeyState => ({ scope, state: 'ready', status: status(configured) });
  const input = (patch: Partial<AiAccessInput>): AiAccessInput => ({ syncSettings: editor, geminiApiKey: '', organizationAiKey: null, ...patch });
  const kind = (patch: Partial<AiAccessInput>) => { const a = resolveAiAccess(input(patch)); return a.kind === 'none' ? a.reason : a.kind; };
  assert.equal(kind({ organizationAiKey: ready(true), geminiApiKey: LOCAL_KEY }), 'organization', 'la de la organización manda sobre la local');
  assert.equal(kind({ organizationAiKey: ready(false), geminiApiKey: LOCAL_KEY }), 'local');
  assert.equal(kind({ organizationAiKey: { scope, state: 'unsupported' }, geminiApiKey: LOCAL_KEY }), 'local', 'API anterior');
  assert.equal(kind({ organizationAiKey: { scope, state: 'unsupported' } }), 'missing');
  assert.equal(kind({ organizationAiKey: { scope, state: 'error' }, geminiApiKey: LOCAL_KEY }), 'local');
  assert.equal(kind({ organizationAiKey: { scope, state: 'error' } }), 'unavailable');
  assert.equal(kind({ organizationAiKey: ready(false) }), 'missing');
  assert.equal(kind({}), 'checking');
  assert.equal(kind({ syncSettings: sync(), geminiApiKey: ` ${LOCAL_KEY} ` }), 'local', 'sin sesión, como siempre');
  assert.equal(kind({ syncSettings: sync() }), 'missing');
  const expired = sync({ currentUser: user() });
  assert.equal(kind({ syncSettings: expired, organizationAiKey: ready(true) }), 'reauth_required');
  assert.equal(kind({ syncSettings: expired, organizationAiKey: ready(true), geminiApiKey: LOCAL_KEY }), 'local');
  for (const other of [user({ organizationId: 'org-b' }), user({ id: 'u-otra' })])
    assert.equal(kind({ syncSettings: sync({ currentUser: other, authToken: 't' }), organizationAiKey: ready(true) }), 'checking', 'el estado de otra cuenta no cuenta');
  assert.equal(shouldCheckOrganizationAiKey(input({ geminiApiKey: LOCAL_KEY })), true, 'sin respuesta aún, la local espera');
  assert.equal(shouldCheckOrganizationAiKey(input({ geminiApiKey: LOCAL_KEY, organizationAiKey: ready(false) })), false);
  assert.equal(shouldCheckOrganizationAiKey(input({ organizationAiKey: ready(false) })), true, 'sin camino se vuelve a preguntar');
  assert.equal(shouldCheckOrganizationAiKey(input({ syncSettings: sync() })), false);
  assert.equal(aiReady(resolveAiAccess(input({}))), true);
  assert.equal(aiReady(resolveAiAccess(input({ organizationAiKey: ready(false) }))), false);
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
  store.setState({ syncSettings: sync({ currentUser, authToken: token }), geminiApiKey: '', organizationAiKey: null, ...patch } as never);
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
  handler = (c) => (c.url.endsWith('/api/organization/ai-key') ? Response.json(status(true)) : c.url.includes(':streamGenerateContent') ? sse(': ping\n\n', answer('Hola'), ': ping\n\n') : c.url.includes('/v1beta/models') ? Response.json({ models: [{ name: 'models/gemini-4-hydrogen', supportedGenerationMethods: ['generateContent'] }] }) : undefined);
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
  const known = { organizationAiKey: { scope: aiKeyScope(sync({ currentUser: user(), authToken: 'x' })), state: 'ready', status: status(true) } };
  const knownAdmin = { organizationAiKey: { ...known.organizationAiKey, scope: aiKeyScope(sync({ currentUser: admin, authToken: 'x' })) } };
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
  handler = (c) => (c.url.endsWith('/ai-key') ? Response.json(status(false, 2)) : proxyError(409, AI_PROXY_REASONS.keyMissing)());
  assert.equal((await failureOf(ask)).kind, 'organization_key');
  await s().loadOrganizationAiKey();
  assert.equal(resolveAiAccess(s()).kind, 'none');
  // API devuelta a una versión sin proxy (rollback): se redescubre y queda la clave local.
  signIn(user(), { ...known, geminiApiKey: LOCAL_KEY });
  handler = () => new Response('404 Not Found', { status: 404 });
  assert.equal((await failureOf(ask)).kind, 'organization_key');
  await s().loadOrganizationAiKey();
  assert.deepEqual(resolveAiAccess(s()), { kind: 'local', apiKey: LOCAL_KEY });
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

// ── 5. Estado: CAS, respuestas tardías, cierre de sesión y nada persistido ───────────────────────────────────────────────
{
  signIn(admin);
  handler = () => Response.json(status(false, 0));
  await s().loadOrganizationAiKey();
  // Guardar mientras una lectura anterior sigue en vuelo: la lectura no pisa el resultado.
  let release!: (r: Response) => void;
  handler = (c) => (c.method === 'PUT' ? Response.json(status(true, 1, { last4: '0001' })) : new Promise<Response>((r) => { release = r; }));
  const slow = s().loadOrganizationAiKey();
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(await s().saveOrganizationAiKey(ORG_KEY), { success: true });
  assert.deepEqual(JSON.parse(calls.at(-1)!.body), { apiKey: ORG_KEY, baseVersion: 0 });
  release(Response.json(status(false, 0)));
  await slow;
  assert.equal(s().organizationAiKey!.status!.version, 1);
  assert(!JSON.stringify(s()).includes(ORG_KEY), 'la clave guardada no pasa por el store');
  // Conflicto: se adopta el estado real y se avisa; no se reintenta a ciegas.
  handler = () => Response.json({ error: 'Otro administrador la cambió.', current: status(true, 4, { last4: '9999' }) }, { status: 409 });
  const conflict = await s().saveOrganizationAiKey(null);
  assert.deepEqual(conflict, { success: false, error: 'Otro administrador la cambió.' });
  assert.equal(s().organizationAiKey!.status!.version, 4);
  // Nada en el dispositivo.
  assert(!JSON.stringify(serializeSimulationStore(s() as never)).includes('organizationAiKey'));
  // La respuesta de otra organización no se aplica.
  signIn(user());
  handler = () => Response.json({ ...status(true), organizationId: 'org-b' });
  await s().loadOrganizationAiKey();
  assert.equal(s().organizationAiKey!.state, 'error');
  // Cerrar sesión con una lectura en vuelo.
  signIn(user());
  handler = () => new Promise<Response>((r) => { release = r; });
  const late = s().loadOrganizationAiKey();
  await new Promise((r) => setTimeout(r, 5));
  s().logoutUser();
  assert.equal(s().organizationAiKey, null);
  release(Response.json(status(true)));
  await late;
  assert.equal(s().organizationAiKey, null, 'una respuesta tardía no revive la sesión cerrada');
  // Iniciar sesión consulta el estado sin que nadie lo pida.
  handler = (c) => (c.url.endsWith('/api/auth/login') ? Response.json({ success: true, token: 'token-login', user: user() }) : c.url.endsWith('/ai-key') ? Response.json(status(true)) : undefined);
  const login = await s().loginUser('editora@empresa.invalid', 'synthetic-password');
  assert.equal(login.success, true);
  assert.equal((await ensureAiAccess()).kind, 'organization');
  s().setSyncSettings({ currentUser: user({ organizationId: 'org-b' }) });
  assert.equal(s().organizationAiKey, null, 'cambiar de organización descarta el estado');
}

// ── 5b. Un ADMIN la activa con otra persona dentro de la app: la siguiente llamada ya usa la de todos ─────────────────────
{
  const asks = () => calls.filter((c) => c.url.endsWith('/ai-key')).length;
  signIn(user(), { geminiApiKey: LOCAL_KEY });
  handler = (c) => (c.url.endsWith('/ai-key') ? Response.json(status(false)) : undefined);
  let before = asks();
  assert.equal((await ensureAiAccess()).kind, 'local');
  assert.equal(asks(), before + 1, 'una sola consulta: la primera comprobación ya contestó');
  // Activada después de saber que no había: ninguna llamada posterior sale con la del dispositivo, tampoco varias a la vez.
  handler = (c) => (c.url.endsWith('/ai-key') ? Response.json(status(true, 2)) : undefined);
  before = asks();
  assert.deepEqual((await Promise.all([ensureAiAccess(), ensureAiAccess()])).map((a) => a.kind), ['organization', 'organization']);
  assert.equal(asks(), before + 1, 'las simultáneas comparten la consulta');
  await ensureAiAccess();
  assert.equal(asks(), before + 1, 'con la de la organización no se vuelve a preguntar');
  // Servidor caído o lento: la clave del dispositivo sigue sirviendo, con una espera corta.
  const known = { geminiApiKey: LOCAL_KEY, organizationAiKey: { scope: aiKeyScope(sync({ currentUser: user() }))!, state: 'ready', status: status(false) } };
  signIn(user(), known);
  handler = () => { throw new TypeError('sin red'); };
  assert.equal((await ensureAiAccess()).kind, 'local');
  signIn(user(), known);
  let release!: (r: Response) => void;
  handler = (c) => (c.url.endsWith('/ai-key') ? new Promise<Response>((r) => { release = r; }) : undefined);
  assert.equal((await ensureAiAccess(20)).kind, 'local', 'no espera indefinidamente');
  release(Response.json(status(false)));
  // La cuenta cambia durante esa espera: lo que pidió una no sale con el acceso de otra.
  await new Promise((r) => setTimeout(r, 5));
  const switched = ensureAiAccess();
  await new Promise((r) => setTimeout(r, 5));
  s().setSyncSettings({ currentUser: user({ id: 'u-otra', organizationId: 'org-b' }) });
  release(Response.json(status(true, 2)));
  await assert.rejects(switched, /La sesión cambió/);
  // Una consulta que leyó «sin clave» sigue en vuelo cuando el ADMIN la activa (auditoría de Sol, 2026-12-06): la llamada posterior
  // hace la suya y no hereda aquella respuesta; la antigua, al llegar, tampoco la pisa. Con y sin estado previo.
  // Tampoco si la antigua era de la API anterior (404 durante el despliegue).
  const stale = [() => Response.json(status(false)), () => Response.json({ error: 'Not found' }, { status: 404 })];
  for (const patch of [known, { geminiApiKey: LOCAL_KEY }]) for (const answerLate of stale) {
    signIn(user(), patch);
    let late!: (r: Response) => void;
    handler = (c) => (c.url.endsWith('/ai-key') ? new Promise<Response>((r) => { late = r; }) : undefined);
    const old = s().loadOrganizationAiKey();
    await new Promise((r) => setTimeout(r, 5));
    const releaseOld = late;
    handler = (c) => (c.url.endsWith('/ai-key') ? Response.json(status(true, 2)) : undefined);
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
  handler = (c) => (c.url.endsWith('/ai-key') ? Response.json(status(true)) : c.url.includes(':streamGenerateContent') ? sse(answer('Listo, sin clave.')) : undefined);
  let session = start();
  await session.send('Hola');
  assert.equal(last(session).outcome, 'finished', JSON.stringify(last(session).error) ?? 'sin error');
  assert.equal(last(session).turn.text, 'Listo, sin clave.');

  // Sin ningún camino: el error dice qué falta y los adjuntos vuelven al compositor.
  handler = (c) => (c.url.endsWith('/ai-key') ? Response.json(status(false)) : undefined);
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
    if (c.url.endsWith('/ai-key')) return Response.json(status(true));
    if (!c.url.includes(':streamGenerateContent')) return undefined;
    opened();
    return new Promise<Response>((_, reject) => c.signal!.addEventListener('abort', () => reject(c.signal!.reason), { once: true }));
  };
  session = start();
  const turn = session.send('Resume mis propuestas');
  await streaming;
  const count = proxyCalls().length;
  store.setState({ syncSettings: sync({ currentUser: user({ id: 'u-b', organizationId: 'org-b' }), authToken: 'token-b' }), sessionGeneration: s().sessionGeneration + 1, organizationAiKey: null });
  session.syncOwner(); // en la app lo llama la suscripción de la sesión única
  await turn;
  assert.equal(proxyCalls().at(-1)!.signal!.aborted, true);
  assert.equal(proxyCalls().length, count, 'sin reintentos con la otra cuenta');
  assert.deepEqual(session.getState().messages, [], 'la conversación de la otra cuenta se descarta');

  // La cuenta cambia mientras se espera el estado de la IA: ni la nota de voz ni un escaneo (`openAiClient`) salen con la otra.
  const switchWhileChecking = async (start: () => Promise<unknown>) => {
    let answerStatus!: (r: Response) => void;
    handler = (c) => (c.url.endsWith('/ai-key') ? new Promise<Response>((r) => { answerStatus = r; }) : c.url.includes(':streamGenerateContent') ? sse(answer('texto ajeno')) : undefined);
    const before = proxyCalls().length;
    const pending = start().then((value) => ({ value }), (error: Error) => ({ error }));
    while (!answerStatus) await new Promise((r) => setTimeout(r, 1));
    const other = sync({ currentUser: user({ id: 'u-b', organizationId: 'org-b' }), authToken: 'token-b' });
    store.setState({ syncSettings: other, sessionGeneration: s().sessionGeneration + 1, organizationAiKey: { scope: aiKeyScope(other)!, state: 'ready', status: { ...status(true), organizationId: 'org-b' } } });
    answerStatus(Response.json(status(true)));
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
  handler = (c) => (c.url.endsWith('/ai-key') ? new Promise<Response>((r) => { free = r; }) : c.url.includes(':streamGenerateContent') ? sse(answer('tarde')) : undefined);
  session = start({ voiceInputEnabled: true });
  const sent = proxyCalls().length;
  const discarded = session.sendVoiceNote({ bytes: new Uint8Array(4096), mimeType: 'audio/wav', seconds: 2 });
  while (!free) await new Promise((r) => setTimeout(r, 1));
  session.reset();
  free(Response.json(status(true)));
  assert.equal(await discarded, null);
  assert.equal(proxyCalls().length, sent, 'la nota descartada no llega al modelo');
}

// ── 7. Nadie más decide con la clave local ───────────────────────────────────────────────────────────────────────────────
{
  const files = (dir: string): string[] => readdirSync(dir).flatMap((name) => { const full = path.join(dir, name); return statSync(full).isDirectory() ? (name === 'tests' ? [] : files(full)) : /\.tsx?$/.test(name) ? [full] : []; });
  const readers = files('src').filter((file) => /geminiApiKey/.test(readFileSync(file, 'utf8'))).sort();
  assert.deepEqual(readers, [
    'src/components/settings/sections/IntegrationsSection.tsx',
    'src/components/settings/sections/OrganizationAiKeyPanel.tsx',
    'src/features/ai/aiAccess.ts',
    'src/store/persistence/serializeSimulationStore.ts',
    'src/store/slices/aiSlice.ts',
    'src/store/types.ts',
  ], 'el acceso a la IA se pregunta a src/features/ai, no a `geminiApiKey`');
}

console.log('Organization AI key on the client: precedence, proxy transport, session changes, error mapping and state isolation passed.');
process.exit(0);
