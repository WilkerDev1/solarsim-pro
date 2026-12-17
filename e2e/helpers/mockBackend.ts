/**
 * Backend 100 % SINTÉTICO de la suite E2E web. `installMockBackend(page)` intercepta TODA la red de la página:
 *
 * - `/runtime-config.json` (staging sintético: API y visor en `.invalid`);
 * - la API Hono (`API_ORIGIN/api/**`): login con cuentas ADMIN/EDITOR/LECTOR/CATALOGO, permisos por módulo (ADR 0016: la sesión
 *   trae `permissions` y una ruta de un módulo sin acceso responde 403 `module_forbidden`), política, perfil, cuentas del equipo, carpetas, clientes,
 *   cotizaciones, sync pull/push, catálogo y precios, anexos manuales (migración 013) y activos de documento;
 * - el Worker del visor (`VIEWER_ORIGIN/api/share**`) y el de producción (`propuesta.electsun.net`), este último
 *   prohibido;
 * - Gemini (`generativelanguage.googleapis.com`): un guion local (`GeminiScript`) decide cada respuesta del modelo;
 *   nunca hay clave real ni llamada real;
 * - Claude (`api.anthropic.com` y el proxy de la API): igual, con `AnthropicScript`;
 * - fuentes de Google: CSS vacío.
 *
 * Cualquier otra petición fuera de loopback se ABORTA y queda en `unexpected` (las pruebas exigen que esté vacío).
 * Las peticiones a producción (`solarsim.electsun.net`, `propuesta.electsun.net`) se abortan y quedan en `production`.
 */
import type { Page, Request, Route } from '@playwright/test';
import {
  ACCOUNTS, API_ORIGIN, FEATURE_SETTINGS, ORG_ID, ORG_NAME, VIEWER_ORIGIN, syntheticAnnex, syntheticProposals,
} from './fixtures';
import type { ProjectSimulation } from '../../src/types';
import { createSyntheticTeam, type SeedAccount, type SyntheticTeam } from '../../src/tests/support/syntheticTeamServer';
import { PERMISSION_ERROR_CODES, authorizeProposal, can, effectivePermissions, isAdministrator, type ModuleOverrides, type ModulePermissions, type PermissionModule } from '../../shared/permissions';
import { changesLockedContent, type ProposalLock } from '../../shared/projectLock';
import { AI_PROVIDERS, ANTHROPIC_PROXY_BASE, GEMINI_PROXY_BASE, ORGANIZATION_AI_KEYS_PATH, anthropicErrorBody, organizationAiKeyPath, type AiProvider } from '../../shared/organizationAi';

const PRODUCTION_HOSTS = ['solarsim.electsun.net', 'propuesta.electsun.net'];
const GEMINI_HOST = 'generativelanguage.googleapis.com';
const ANTHROPIC_HOST = 'api.anthropic.com';

// ── Gemini guionizado ─────────────────────────────────────────────────────────────────────────────────────────────────
export interface GeminiPart {
  text?: string;
  thought?: boolean;
  functionCall?: { name: string; args?: Record<string, unknown>; id?: string };
  functionResponse?: { name: string; response?: Record<string, unknown>; id?: string };
  inlineData?: { mimeType: string; data: string };
}
export interface GeminiContent { role: 'user' | 'model'; parts: GeminiPart[] }
export interface GeminiRequestBody {
  contents: GeminiContent[];
  systemInstruction?: { parts?: GeminiPart[] };
  tools?: { functionDeclarations?: { name: string }[] }[];
  generationConfig?: Record<string, unknown>;
}
export interface GeminiCall {
  kind: 'stream' | 'generate';
  model: string;
  body: GeminiRequestBody;
}
/** Lo que responde el guion: partes del modelo (texto o llamadas a herramientas). */
export type GeminiScript = (call: GeminiCall) => GeminiPart[];

/** Último mensaje de texto del usuario (la pregunta del turno, sin el contexto JSON que añade la app). */
export function lastUserText(body: GeminiRequestBody): string {
  for (let i = body.contents.length - 1; i >= 0; i--) {
    const content = body.contents[i];
    if (content.role !== 'user') continue;
    const texts = content.parts.filter((p) => typeof p.text === 'string').map((p) => p.text!);
    if (texts.length) return texts.join('\n');
  }
  return '';
}
/** Respuestas de herramientas que la app acaba de devolver al modelo (las del final de la conversación). */
export function trailingToolResponses(body: GeminiRequestBody): { name: string; response: Record<string, unknown> }[] {
  const last = body.contents.at(-1);
  if (!last || last.role !== 'user') return [];
  return last.parts.filter((p) => p.functionResponse).map((p) => ({ name: p.functionResponse!.name, response: p.functionResponse!.response ?? {} }));
}
/** Todas las respuestas de herramientas del turno en curso (desde el último mensaje con texto del usuario). */
export function turnToolResponses(body: GeminiRequestBody): { name: string; response: Record<string, unknown> }[] {
  let start = 0;
  body.contents.forEach((content, index) => {
    if (content.role === 'user' && content.parts.some((p) => typeof p.text === 'string')) start = index;
  });
  return body.contents.slice(start).flatMap((content) => content.parts.filter((p) => p.functionResponse).map((p) => ({ name: p.functionResponse!.name, response: p.functionResponse!.response ?? {} })));
}

// ── Claude guionizado ─────────────────────────────────────────────────────────────────────────────────────────────────
export interface AnthropicCall {
  model: string;
  body: { model: string; stream?: boolean; messages: { role: 'user' | 'assistant'; content: unknown }[]; tools?: { name: string }[] };
}
/** Texto con que responde Claude. */
export type AnthropicScript = (call: AnthropicCall) => string;

// ── Estado del backend ────────────────────────────────────────────────────────────────────────────────────────────────
export interface RecordedRequest { method: string; url: string; path: string; body?: unknown }

export interface MockBackend {
  /** Peticiones de la app a la API sintética. */
  api: RecordedRequest[];
  /** Con `true`, el envío de propuestas responde 503 (los cambios se quedan pendientes). */
  pushDown: boolean;
  /** La API no contesta (servidor caído o red a medias): ninguna petición llega. */
  apiDown: boolean;
  /** Peticiones al Worker sintético del visor. */
  worker: RecordedRequest[];
  gemini: GeminiCall[];
  anthropic: AnthropicCall[];
  /** Fuera de loopback y sin simular: abortadas. */
  unexpected: string[];
  /** Hacia producción: abortadas (nunca deben ocurrir). */
  production: string[];
  projects: Map<string, ProjectSimulation>;
  equipment: Map<string, Record<string, unknown> & { id: string; version: number }>;
  equipmentBatches: Record<string, unknown>[][];
  priceBatches: { observations: Record<string, unknown>[]; voids: { id: string }[] }[];
  /** Publicaciones del visor (KV sintético). */
  shares: { id: string; projectId: string; createdAt: string; expiresAt: string; validityDays: number }[];
  setGeminiScript(script: GeminiScript | undefined): void;
  /** Claves de IA de la organización en el servidor sintético (`null` = sin configurar). */
  organizationAiKeys: Record<AiProvider, { key: string | null; version: number }>;
  /** Perfil de la empresa en el servidor sintético; cambiarlo desde la prueba simula que otro ADMIN guardó. */
  organizationProfile: { version: number; profile: Record<string, string> };
  /** Cuentas y sesiones con las reglas del servidor; sus métodos simulan lo que hace otro ADMIN o el paso del tiempo. */
  team: SyntheticTeam;
  /** Retiene una respuesta de cuentas ya calculada (el servidor ya aplicó el cambio) hasta que se resuelva. */
  beforeAccountReply: ((method: string, path: string) => Promise<void> | undefined) | null;
  /** Cambia los niveles por módulo de una cuenta (como si un ADMIN los editara); la próxima petición ya los aplica. */
  setModuleOverrides(accountId: string, overrides: ModuleOverrides): void;
  /** Niveles efectivos que el servidor sintético aplica a una cuenta. */
  permissionsOf(accountId: string): ModulePermissions;
  /**
   * Bloquea (o, con `null`, desbloquea) una propuesta como si lo hiciera otro ADMIN (ADR 0016): sube la versión y la fecha,
   * así la próxima descarga lo trae. `silent`: sin tocarlas (el cliente no se entera hasta que envíe algo).
   */
  setProjectLock(projectId: string, lock: ProposalLock | null, options?: { silent?: boolean }): void;
  /** Mensaje de diagnóstico si hubo red inesperada. */
  networkReport(): string;
}

export interface MockBackendOptions {
  gemini?: GeminiScript;
  anthropic?: AnthropicScript;
  /** Sin registro público en staging: por defecto `staging`. */
  environment?: 'staging' | 'production';
  /** Semillas opcionales 100 % sintéticas para probar vistas pobladas en E2E. */
  clients?: Record<string, unknown>[];
  quotations?: Record<string, unknown>[];
  equipment?: (Record<string, unknown> & { id: string; version: number })[];
  extraProjects?: ProjectSimulation[];
  /** Claves de IA (sintéticas) que la organización ya tiene; por defecto ninguna, y cada dispositivo usa la suya. */
  organizationAiKeys?: Partial<Record<AiProvider, string>>;
  /** Perfil de la empresa que envía el servidor (lo que falte lo pone la marca de fábrica). */
  organizationProfile?: { version: number; profile: Record<string, string> };
  /** Cuentas del equipo; las de `ACCOUNTS` están siempre y una semilla con su mismo `id` las sustituye. */
  team?: SeedAccount[];
  /** Ajustes por módulo de cada cuenta (id → niveles), como `permission_overrides` en la API. */
  moduleOverrides?: Record<string, ModuleOverrides>;
}

/** Módulo de una ruta de datos de la API (ADR 0016); `folders` vale para Propuestas o Cotizaciones. */
function routeModules(path: string): readonly PermissionModule[] | null {
  if (path === '/api/folders' || path.startsWith('/api/folders/')) return ['proposals', 'quotations'];
  if (/^\/api\/(sync|projects|notifications)(\/|$)/.test(path)) return ['proposals'];
  if (/^\/api\/clients(\/|$)/.test(path)) return ['clients'];
  if (/^\/api\/(quotations|quotation-templates|quotation-signatures)(\/|$)/.test(path)) return ['quotations'];
  if (/^\/api\/(equipment|equipment-prices|equipment-assets)(\/|$)/.test(path)) return ['catalog'];
  if (/^\/api\/tariffs(\/|$)/.test(path)) return ['tariffs'];
  return null;
}

/** Como la API: solo `X-Renewed-Token` se puede leer desde otro origen (`Retry-After` no). */
const json = (route: Route, status: number, body: unknown, headers: Record<string, string> = {}) =>
  route.fulfill({ status, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Expose-Headers': 'X-Renewed-Token', ...headers }, body: JSON.stringify(body) });

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': '*',
  'Access-Control-Expose-Headers': '*',
};

const tokenOf = (request: Request) => (request.headers()['authorization'] ?? '').replace(/^Bearer\s+/i, '');

function parseBody(request: Request): any {
  const raw = request.postData();
  if (!raw) return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

const nowIso = () => new Date().toISOString();
const randomId = (prefix: string) => `${prefix}${Math.random().toString(36).slice(2, 12)}`;

export async function installMockBackend(page: Page, options: MockBackendOptions = {}): Promise<MockBackend> {
  const annex = await syntheticAnnex();
  let geminiScript = options.gemini;
  const storedKey = (provider: AiProvider) => ({ key: options.organizationAiKeys?.[provider] ?? null, version: options.organizationAiKeys?.[provider] ? 1 : 0 });
  const base: SeedAccount[] = Object.values(ACCOUNTS);
  const team = createSyntheticTeam(ORG_ID, [...base.map((account) => ({ ...account, ...options.team?.find((seed) => seed.id === account.id) })), ...(options.team ?? []).filter((seed) => !base.some((account) => account.id === seed.id))], {
    organizationName: ORG_NAME,
    bootstrap: () => ({ companyProfile: state.organizationProfile, featurePolicy: { version: 1, settings: FEATURE_SETTINGS } }),
  });
  const moduleOverrides = new Map<string, ModuleOverrides>(Object.entries(options.moduleOverrides ?? {}));
  const state: MockBackend = {
    team,
    beforeAccountReply: null,
    pushDown: false,
    apiDown: false,
    api: [], worker: [], gemini: [], anthropic: [], unexpected: [], production: [],
    projects: new Map([...(await syntheticProposals()), ...(options.extraProjects ?? [])].map((project) => [project.id, project])),
    equipment: new Map((options.equipment ?? []).map((item) => [item.id, item])),
    equipmentBatches: [], priceBatches: [], shares: [],
    organizationAiKeys: { gemini: storedKey('gemini'), anthropic: storedKey('anthropic') },
    organizationProfile: options.organizationProfile ?? { version: 1, profile: { name: ORG_NAME, rncOrId: '', phone: '000-000-0000', email: 'contacto@e2e-solarsim.invalid' } },
    setGeminiScript(script) { geminiScript = script; },
    setModuleOverrides(accountId, overrides) { moduleOverrides.set(accountId, { ...overrides }); },
    setProjectLock(projectId, lock, options = {}) {
      const current = state.projects.get(projectId);
      if (!current) throw new Error(`Propuesta sintética inexistente: ${projectId}`);
      const { lock: _old, ...rest } = current;
      const version = options.silent ? current.version! : current.version! + 1;
      state.projects.set(projectId, { ...rest, ...(lock ? { lock } : {}), version, baseVersion: version, ...(options.silent ? {} : { updatedAt: nowIso() }) } as ProjectSimulation);
    },
    permissionsOf(accountId) {
      let role: string | undefined;
      try { role = team.view(accountId).role; } catch { role = undefined; }
      return effectivePermissions({ role, overrides: moduleOverrides.get(accountId) });
    },
    networkReport() {
      return [...state.production.map((u) => `PRODUCCIÓN: ${u}`), ...state.unexpected.map((u) => `INESPERADA: ${u}`)].join('\n');
    },
  };
  const clients = new Map<string, Record<string, unknown>>((options.clients ?? []).map((c) => [String(c.id), c]));
  const quotations = new Map<string, Record<string, unknown>>((options.quotations ?? []).map((q) => [String(q.id), q]));
  let quotationSeq = quotations.size + 1;
  // Enlaces de anexos manuales por propuesta (solo el anexo A existe; el «perdido» no tiene archivo).
  const attachmentLinks = new Map<string, string[]>([[annex.attachment.id, [...state.projects.keys()]]]);

  const handleApi = async (route: Route, request: Request, url: URL) => {
    const method = request.method();
    const path = url.pathname;
    if (state.apiDown) return route.abort('connectionrefused');
    if (method === 'OPTIONS') return route.fulfill({ status: 204, headers: corsHeaders });
    const body = parseBody(request);
    state.api.push({ method, url: request.url(), path, body });

    if (path === '/api/health') return json(route, 200, { status: 'ok', service: 'solarsim-api-e2e', version: 'e2e', database: 'sintética' });
    // Cuentas y rechazos de sesión, con las reglas del servidor; `null` es una sesión válida en una ruta de datos.
    const reply = team.handle({ method, path, query: url.searchParams, body, token: tokenOf(request) });
    if (reply) {
      await state.beforeAccountReply?.(method, path);
      // Como la API (ADR 0016): la sesión trae los niveles efectivos por módulo.
      const user = reply.body.user as { id?: string } | undefined;
      const body = user?.id ? { ...reply.body, user: { ...user, permissions: state.permissionsOf(user.id) } } : reply.body;
      return json(route, reply.status, body, reply.headers);
    }

    const account = team.sessionOf(tokenOf(request))!;
    const subject = { role: account.role, permissions: state.permissionsOf(account.id) };
    const modules = routeModules(path);
    if (modules && !modules.some((module) => can(subject, module)))
      return json(route, 403, { error: 'Tu cuenta no tiene acceso a este módulo.', code: PERMISSION_ERROR_CODES.moduleForbidden });
    const writer = modules ? modules.some((module) => can(subject, module, 'edit')) : can(subject, 'proposals', 'edit');
    const denied = () => json(route, 403, { error: 'Permisos insuficientes', ...(modules ? { code: PERMISSION_ERROR_CODES.moduleForbidden } : {}) });

    if (path === '/api/organization/features' && method === 'GET') return json(route, 200, { organizationId: ORG_ID, version: 1, settings: FEATURE_SETTINGS });
    // Claves de IA de la organización (ADR 0014), una por proveedor: estado para todos, clave solo para ADMIN, y los proxies.
    if (path.startsWith(ORGANIZATION_AI_KEYS_PATH)) {
      const admin = isAdministrator(account);
      const status = (provider: AiProvider) => {
        const { key, version } = state.organizationAiKeys[provider];
        return { organizationId: ORG_ID, provider, configured: !!key, version, ...(admin && key ? { last4: key.slice(-4) } : {}) };
      };
      const noStore = { 'Cache-Control': 'no-store' };
      if (method === 'GET' && path === ORGANIZATION_AI_KEYS_PATH)
        return json(route, 200, { organizationId: ORG_ID, providers: { gemini: status('gemini'), anthropic: status('anthropic') } }, noStore);
      const provider = AI_PROVIDERS.find((item) => path === organizationAiKeyPath(item) || path === `${organizationAiKeyPath(item)}/reveal`);
      if (!provider) return json(route, 404, { error: 'Proveedor de IA no admitido' });
      const stored = state.organizationAiKeys[provider];
      if (method === 'GET' && path === organizationAiKeyPath(provider)) return json(route, 200, status(provider), noStore);
      if (!admin) return denied();
      if (method === 'GET')
        return stored.key ? json(route, 200, { organizationId: ORG_ID, provider, version: stored.version, apiKey: stored.key }, noStore) : json(route, 404, { error: 'Sin clave' });
      if (Number(method === 'PUT' ? body?.baseVersion : url.searchParams.get('baseVersion')) !== stored.version) return json(route, 409, { error: 'Otro administrador la cambió.', current: status(provider) });
      stored.key = method === 'PUT' ? String(body.apiKey) : null;
      stored.version++;
      return json(route, 200, status(provider));
    }
    if (path.startsWith(`${GEMINI_PROXY_BASE}/`)) {
      if (!state.organizationAiKeys.gemini.key) return json(route, 409, { error: { code: 409, status: 'FAILED_PRECONDITION', message: 'Sin clave', details: [{ reason: 'ORGANIZATION_KEY_MISSING' }] } });
      return handleGemini(route, request, url);
    }
    if (path.startsWith(`${ANTHROPIC_PROXY_BASE}/`)) {
      if (!state.organizationAiKeys.anthropic.key) return json(route, 409, anthropicErrorBody('organization_key_error', 'Sin clave', 'ORGANIZATION_KEY_MISSING'));
      return handleAnthropic(route, request, url.pathname.slice(ANTHROPIC_PROXY_BASE.length));
    }
    if (path === '/api/organization/profile') {
      const stored = state.organizationProfile;
      if (method === 'PATCH') {
        if (!isAdministrator(account)) return json(route, 403, { error: 'Solo ADMIN puede editar la empresa' });
        if (body?.baseVersion !== stored.version) return json(route, 409, { error: 'Otra persona modificó la empresa. Recarga y revisa antes de guardar.' });
        Object.assign(stored.profile, body.profile);
        stored.version++;
      }
      return json(route, 200, { success: true, organizationId: ORG_ID, version: stored.version, profile: stored.profile });
    }
    if (path === '/api/folders' && method === 'GET') return json(route, 200, { success: true, folders: [], deletedIds: [] });
    if (path === '/api/clients' && method === 'GET') return json(route, 200, { success: true, clients: [...clients.values()], deletedIds: [] });
    if (path === '/api/clients' && method === 'POST') {
      if (!writer) return denied();
      const id = String(body?.id || randomId('cli-e2e-'));
      const saved = { ...body, id, organizationId: ORG_ID, version: 1, baseVersion: 1, createdAt: nowIso(), updatedAt: nowIso() };
      clients.set(id, saved);
      return json(route, 201, { success: true, client: saved });
    }
    const clientMatch = path.match(/^\/api\/clients\/([^/]+)$/);
    if (clientMatch && method === 'PUT') {
      if (!writer) return denied();
      const id = decodeURIComponent(clientMatch[1]);
      const version = Number(clients.get(id)?.version ?? 0) + 1;
      const saved = { ...body, id, organizationId: ORG_ID, version, baseVersion: version, updatedAt: nowIso() };
      clients.set(id, saved);
      return json(route, version === 1 ? 201 : 200, { success: true, client: saved });
    }
    if (path === '/api/quotations' && method === 'GET') return json(route, 200, { success: true, quotations: [...quotations.values()], deletedIds: [], serverTimestamp: nowIso(), localOnlyFieldsStored: [] });
    if (path === '/api/quotations' && method === 'POST') {
      if (!writer) return denied();
      const id = String(body?.id || randomId('cot-e2e-'));
      const number = `COT-2026-${String(quotationSeq++).padStart(4, '0')}`;
      const saved = { ...body, id, number, organizationId: ORG_ID, version: 1, baseVersion: 1, createdById: account.id, createdBy: account.name, createdAt: nowIso(), updatedAt: nowIso() };
      quotations.set(id, saved);
      return json(route, 201, { success: true, quotation: saved, localOnlyFieldsStored: [] });
    }
    const quotationMatch = path.match(/^\/api\/quotations\/([^/]+)$/);
    if (quotationMatch && (method === 'PATCH' || method === 'PUT')) {
      if (!writer) return denied();
      const id = decodeURIComponent(quotationMatch[1]);
      const current = quotations.get(id);
      const version = Number(current?.version ?? 0) + 1;
      const number = (current?.number as string | undefined) ?? `COT-2026-${String(quotationSeq++).padStart(4, '0')}`;
      const payload = body?.content && typeof body.content === 'object' ? body.content : body;
      const saved = { ...(current ?? {}), ...payload, id, number, organizationId: ORG_ID, version, baseVersion: version, createdById: account.id, createdBy: account.name, createdAt: current?.createdAt ?? nowIso(), updatedAt: nowIso() };
      quotations.set(id, saved);
      return json(route, 200, { success: true, quotation: saved, localOnlyFieldsStored: [] });
    }
    if (quotationMatch && method === 'DELETE') {
      if (!writer) return denied();
      const id = decodeURIComponent(quotationMatch[1]);
      quotations.delete(id);
      return json(route, 200, { success: true, id });
    }
    if (path === '/api/agent-tokens' && method === 'GET') return json(route, 200, { success: true, tokens: [] });
    if (path === '/api/quotation-templates' && method === 'GET') return json(route, 200, { success: true, templates: [], deletedIds: [], serverTimestamp: nowIso() });
    if (path === '/api/quotation-signatures' && method === 'GET') return json(route, 200, { success: true, signatures: [], deletedIds: [], serverTimestamp: nowIso() });
    if (path === '/api/tariffs' && method === 'GET') return json(route, 200, { success: true, tariffs: [] });
    if (path === '/api/notifications' && method === 'GET') return json(route, 200, { success: true, notifications: [] });

    if (path === '/api/sync/pull' && method === 'POST') {
      const since = Date.parse(body?.lastSyncTimestamp ?? '1970-01-01T00:00:00.000Z');
      const projects = [...state.projects.values()].filter((project) => Date.parse(project.updatedAt) >= since);
      return json(route, 200, { success: true, serverTimestamp: nowIso(), projects, deletedIds: [], count: projects.length });
    }
    if (path === '/api/sync/push' && method === 'POST') {
      if (!writer) return denied();
      if (state.pushDown) return json(route, 503, { success: false, error: 'El servidor no respondió.' });
      const results = (body?.projects ?? []).map((received: ProjectSimulation) => {
        // Como la API (migración 019): el `lock` que envía un cliente se descarta; manda el del servidor.
        const { lock: _ignored, ...incoming } = received;
        const current = state.projects.get(incoming.id);
        const { lock, ...stored } = current ?? ({} as ProjectSimulation);
        // Bloqueada: un no ADMIN solo cambia lo exento (comercial, cliente, carpeta, grupo); si no, conflicto antes del CAS.
        if (current && lock && !isAdministrator(account) && changesLockedContent(stored, { ...incoming, isDeleted: incoming.isDeleted === true }))
          return { id: incoming.id, status: 'conflict', reason: 'proposal_locked', serverVersion: current.version, serverProject: current };
        const version = (current?.version ?? 0) + 1;
        const saved = { ...incoming, ...(lock ? { lock } : {}), organizationId: ORG_ID, version, baseVersion: version, updatedAt: nowIso(), syncStatus: 'synced' } as ProjectSimulation;
        state.projects.set(saved.id, saved);
        return { id: saved.id, status: current ? 'updated' : 'created', version, project: saved };
      });
      return json(route, 200, { success: true, serverTimestamp: nowIso(), results });
    }
    // Bloquear / desbloquear (ADR 0016): solo ADMIN, CAS sobre `baseVersion`, nunca en la papelera.
    const lockMatch = path.match(/^\/api\/projects\/([^/]+)\/lock$/);
    if (lockMatch && method === 'PUT') {
      const decision = authorizeProposal(subject, 'lock');
      if (!decision.ok) return json(route, 403, { error: decision.message, code: decision.code });
      const id = decodeURIComponent(lockMatch[1]);
      const current = state.projects.get(id);
      if (!current) return json(route, 404, { error: 'Proyecto no encontrado' });
      if (body?.baseVersion !== current.version) return json(route, 409, { error: 'La propuesta cambió. Consulta la versión actual.', serverVersion: current.version, serverProject: current });
      if (current.isDeleted) return json(route, 409, { error: 'La propuesta está en la papelera: recupérala para bloquearla o desbloquearla.', code: PERMISSION_ERROR_CODES.proposalTrashed, serverVersion: current.version, serverProject: current });
      if (!!body?.locked !== !!current.lock) state.setProjectLock(id, body?.locked ? { lockedAt: nowIso(), lockedById: account.id, lockedByName: account.name } : null);
      const saved = state.projects.get(id)!;
      return json(route, 200, { success: true, version: saved.version, project: saved });
    }
    const projectMatch = path.match(/^\/api\/projects\/([^/]+)$/);
    if (projectMatch && method === 'GET') {
      const project = state.projects.get(decodeURIComponent(projectMatch[1]));
      return project ? json(route, 200, { success: true, project }) : json(route, 404, { success: false, error: 'Proyecto no encontrado' });
    }

    // Anexos manuales (migración 013) y sus bytes (activos de documento).
    const attachmentsMatch = path.match(/^\/api\/projects\/([^/]+)\/attachments$/);
    if (attachmentsMatch && method === 'GET') {
      const projectId = decodeURIComponent(attachmentsMatch[1]);
      if (!state.projects.has(projectId)) return json(route, 404, { error: 'Proyecto no encontrado' });
      const attachments = [...attachmentLinks.entries()].filter(([, projects]) => projects.includes(projectId)).map(([attachmentId]) => ({
        projectId, attachmentId, sha256: annex.sha256, ref: `asset:sha256:${annex.sha256}`, fileName: annex.attachment.fileName,
        sizeBytes: annex.bytes.byteLength, pageCount: annex.attachment.pageCount, createdById: ACCOUNTS.EDITOR.id,
        createdAt: '2026-11-30T12:00:00.000Z', inherited: false, sourceProjectId: projectId,
      }));
      return json(route, 200, { success: true, projectId, attachments }, { 'Cache-Control': 'private, no-store' });
    }
    if (/^\/api\/projects\/[^/]+\/attachments\/[^/]+$/.test(path) && method === 'PUT') return writer ? json(route, 200, { success: true }) : denied();
    const assetFile = path.match(/^\/api\/document-assets\/([0-9a-f]{64})\/file$/);
    if (assetFile && method === 'GET') {
      if (assetFile[1] !== annex.sha256) return json(route, 404, { error: 'Archivo no encontrado' });
      return route.fulfill({ status: 200, contentType: 'application/pdf', headers: { 'Access-Control-Allow-Origin': '*' }, body: Buffer.from(annex.bytes) });
    }
    if (/^\/api\/document-assets\/[0-9a-f]{64}$/.test(path) && method === 'GET') return json(route, 404, { error: 'Archivo no encontrado' });
    if (path === '/api/document-assets' && method === 'POST') return writer ? json(route, 400, { error: 'Subidas deshabilitadas en el entorno sintético' }) : denied();

    // Catálogo compartido de la organización.
    if (path === '/api/equipment' && method === 'GET') return json(route, 200, { success: true, items: [...state.equipment.values()], deletedIds: [] });
    if (path === '/api/equipment/batch' && method === 'POST') {
      if (!writer) return denied();
      const items = (body?.items ?? []) as (Record<string, unknown> & { id: string })[];
      state.equipmentBatches.push(items);
      const results = items.map((item) => {
        const current = state.equipment.get(item.id);
        const version = (current?.version ?? 0) + 1;
        const saved = { ...item, organizationId: ORG_ID, version, baseVersion: version };
        state.equipment.set(item.id, saved);
        return { id: item.id, status: current ? 'updated' : 'created', version, item: saved };
      });
      return json(route, 200, { success: true, count: results.length, results });
    }
    const equipmentDelete = path.match(/^\/api\/equipment\/([^/]+)$/);
    if (equipmentDelete && method === 'DELETE') {
      if (!writer) return denied();
      const id = decodeURIComponent(equipmentDelete[1]);
      state.equipment.delete(id);
      return json(route, 200, { success: true, id, deletedIds: [id] });
    }
    if (path === '/api/equipment-prices/generic' && method === 'GET') return json(route, 200, { success: true, prices: {} });
    if (path === '/api/equipment-prices/batch' && method === 'POST') {
      if (!writer) return denied();
      const batch = { observations: body?.observations ?? [], voids: body?.voids ?? [] };
      state.priceBatches.push(batch);
      let seq = state.priceBatches.length * 100;
      return json(route, 200, {
        success: true,
        observations: batch.observations.map((observation: Record<string, unknown>) => ({ id: observation.id, status: 'created', observation: { ...observation, seq: ++seq, observedAt: nowIso() } })),
        voids: batch.voids.map((item: { id: string }) => ({ id: item.id, status: 'voided' })),
      });
    }
    if (path.startsWith('/api/equipment-prices/')) return json(route, 200, { success: true, observations: [], prices: {} });
    if (path === '/api/equipment-assets' || path.startsWith('/api/equipment-assets/')) return json(route, 404, { error: 'Activo no encontrado' });

    // Ajustes → Agentes e IA consulta el acceso del MCP remoto: en la organización sintética está apagado.
    if (path === '/api/agent-access/status' && method === 'GET') return json(route, 200, { enabled: false, oauthEnabled: false });

    state.unexpected.push(`${method} ${request.url()} (API sin simular)`);
    return json(route, 404, { error: `Ruta sin simular en E2E: ${method} ${path}` });
  };

  const handleWorker = async (route: Route, request: Request, url: URL) => {
    const method = request.method();
    if (method === 'OPTIONS') return route.fulfill({ status: 204, headers: corsHeaders });
    const body = parseBody(request);
    state.worker.push({ method, url: request.url(), path: url.pathname, body });
    const session = team.sessionOf(tokenOf(request));
    const account = session?.mustChangePassword ? null : session;
    if (url.pathname === '/api/health') return json(route, 200, { status: 'ok', service: 'share-viewer-e2e' });
    if (url.pathname === '/api/share' && method === 'POST') {
      if (!account) return json(route, 401, { success: false, error: 'No autorizado' });
      if (!can({ role: account.role, permissions: state.permissionsOf(account.id) }, 'proposals', 'edit')) return json(route, 403, { success: false, error: 'Permisos insuficientes' });
      const validityDays = Number(body?.validityDays ?? 15);
      const id = randomId('e2e');
      const createdAt = nowIso();
      const expiresAt = new Date(Date.now() + validityDays * 86_400_000).toISOString();
      state.shares.push({ id, projectId: body?.project?.id, createdAt, expiresAt, validityDays });
      return json(route, 200, { success: true, id, shareUrl: `${VIEWER_ORIGIN}/p/${id}`, expiresAt });
    }
    if (url.pathname === '/api/share/history' || url.pathname === '/api/share/history-recover') {
      if (!account) return json(route, 401, { success: false, error: 'No autorizado' });
      return json(route, 200, {
        success: true, cursor: null,
        proposals: state.shares.map((share) => ({
          id: share.id, projectId: share.projectId, organizationId: ORG_ID, createdAt: share.createdAt, expiresAt: share.expiresAt,
          validityDays: share.validityDays, clientName: state.projects.get(share.projectId)?.client.name ?? '', createdBy: account.name,
        })),
      });
    }
    if (url.pathname === '/api/share/hydrate') return json(route, 200, { success: true, proposals: [] });
    state.unexpected.push(`${method} ${request.url()} (Worker sin simular)`);
    return json(route, 404, { success: false, error: 'Ruta del visor sin simular en E2E' });
  };

  const handleGemini = async (route: Route, request: Request, url: URL) => {
    const method = request.method();
    if (method === 'OPTIONS') return route.fulfill({ status: 204, headers: corsHeaders });
    if (method === 'GET' && /\/models\/?$/.test(url.pathname))
      return json(route, 200, { models: ['gemini-4-hydrogen', 'gemini-3.8-flash'].map((name) => ({ name: `models/${name}`, displayName: name, supportedGenerationMethods: ['generateContent', 'streamGenerateContent'], inputTokenLimit: 1_000_000, outputTokenLimit: 65_536 })) });
    const match = url.pathname.match(/\/models\/([^/:]+):(streamGenerateContent|generateContent)$/);
    if (!match || method !== 'POST') {
      state.unexpected.push(`${method} ${request.url()} (Gemini sin simular)`);
      return json(route, 404, { error: { code: 404, message: 'Sin simular en E2E', status: 'NOT_FOUND' } });
    }
    const call: GeminiCall = { kind: match[2] === 'streamGenerateContent' ? 'stream' : 'generate', model: match[1], body: parseBody(request) };
    state.gemini.push(call);
    if (!geminiScript) return json(route, 500, { error: { code: 500, message: 'Guion de Gemini no definido en la prueba', status: 'INTERNAL' } });
    let parts: GeminiPart[];
    try {
      parts = geminiScript(call);
    } catch (error) {
      return json(route, 500, { error: { code: 500, message: `Guion E2E: ${error instanceof Error ? error.message : String(error)}`, status: 'INTERNAL' } });
    }
    const response = {
      candidates: [{ content: { role: 'model', parts }, finishReason: 'STOP', index: 0 }],
      usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 20, totalTokenCount: 120 },
      modelVersion: call.model,
    };
    if (call.kind === 'generate') return json(route, 200, response);
    return route.fulfill({ status: 200, headers: { 'Content-Type': 'text/event-stream', 'Access-Control-Allow-Origin': '*' }, body: `data: ${JSON.stringify(response)}\r\n\r\n` });
  };

  /** `path`: la ruta de la API de Anthropic, venga directa o por el proxy. */
  const handleAnthropic = async (route: Route, request: Request, path: string) => {
    const method = request.method();
    if (method === 'OPTIONS') return route.fulfill({ status: 204, headers: corsHeaders });
    if (method === 'GET' && path === '/v1/models') {
      const data = [['claude-sonnet-5-5', 'Claude Sonnet 5.5'], ['claude-opus-5-5', 'Claude Opus 5.5']].map(([id, display_name]) => ({ type: 'model', id, display_name, created_at: '2026-01-01T00:00:00Z' }));
      return json(route, 200, { data, has_more: false, first_id: data[0].id, last_id: data.at(-1)!.id });
    }
    const body = parseBody(request);
    // La app siempre conversa en streaming; lo demás no está simulado.
    if (method !== 'POST' || path !== '/v1/messages' || !body?.stream) {
      state.unexpected.push(`${method} ${request.url()} (Claude sin simular)`);
      return json(route, 404, anthropicErrorBody('not_found_error', 'Sin simular en E2E'));
    }
    const call: AnthropicCall = { model: body.model, body };
    state.anthropic.push(call);
    if (!options.anthropic) return json(route, 500, anthropicErrorBody('api_error', 'Guion de Claude no definido en la prueba'));
    const events = [
      { type: 'message_start', message: { id: randomId('msg_'), type: 'message', role: 'assistant', model: call.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 100, output_tokens: 1 } } },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: options.anthropic(call) } },
      { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 20 } },
      { type: 'message_stop' },
    ];
    return route.fulfill({ status: 200, headers: { 'Content-Type': 'text/event-stream', 'Access-Control-Allow-Origin': '*' }, body: events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('') });
  };

  await page.route('**/*', async (route) => {
    const request = route.request();
    let url: URL;
    try {
      url = new URL(request.url());
    } catch {
      return route.continue();
    }
    if (url.protocol === 'data:' || url.protocol === 'blob:') return route.continue();
    const loopback = url.hostname === '127.0.0.1' || url.hostname === 'localhost';
    if (loopback) {
      if (url.pathname === '/runtime-config.json')
        return json(route, 200, { schema: 1, environment: options.environment ?? 'staging', apiOrigin: API_ORIGIN, shareViewerOrigin: VIEWER_ORIGIN }, { 'Cache-Control': 'no-store' });
      return route.continue();
    }
    if (PRODUCTION_HOSTS.includes(url.hostname)) {
      state.production.push(`${request.method()} ${request.url()}`);
      return route.abort('blockedbyclient');
    }
    if (url.origin === API_ORIGIN) return handleApi(route, request, url);
    if (url.origin === VIEWER_ORIGIN) return handleWorker(route, request, url);
    if (url.hostname === GEMINI_HOST) return handleGemini(route, request, url);
    if (url.hostname === ANTHROPIC_HOST) return handleAnthropic(route, request, url.pathname);
    if (url.hostname === 'fonts.googleapis.com') return route.fulfill({ status: 200, contentType: 'text/css', body: '/* fuentes deshabilitadas en E2E */' });
    if (url.hostname === 'fonts.gstatic.com') return route.fulfill({ status: 404, body: '' });
    state.unexpected.push(`${request.method()} ${request.url()}`);
    return route.abort('blockedbyclient');
  });
  return state;
}
