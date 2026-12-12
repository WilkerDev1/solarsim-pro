#!/usr/bin/env node
// Smoke test de la web empaquetada (Caddy + bundle + proxy de la API) contra un staging SINTÉTICO.
// Node 24 puro, sin dependencias. Nunca imprime tokens ni contraseñas.
//
//   node webStagingSmoke.mjs --base http://127.0.0.1:18080
//   node webStagingSmoke.mjs --base http://solarsim-web-staging:8080           (desde el contenedor tools)
//   node webStagingSmoke.mjs --base https://host.permitido --allow-host host.permitido --read-only --env production --api-mode none
//
// Guardia de host: loopback, `solarsim-web-staging` o un host explícito con --allow-host. Un host *.electsun.net
// solo se acepta con --allow-host y --read-only: contra producción nunca se inicia sesión ni se escribe.
// La contraseña de las cuentas sintéticas llega por STAGING_SEED_PASSWORD (solo modo completo).

import http from 'node:http';
import https from 'node:https';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

/** Cuentas sintéticas que siembra `infra/staging/seed/seed.mjs` (una prueba unitaria comprueba que coinciden). */
export const STAGING_ACCOUNTS = Object.freeze({
  admin: { email: 'admin@org-a.staging.invalid', role: 'ADMIN' },
  editor: { email: 'editor@org-a.staging.invalid', role: 'EDITOR' },
  lector: { email: 'lector@org-a.staging.invalid', role: 'LECTOR' },
  // Organización retirada (Solo Electsun): sembrada por SQL, nunca inicia sesión.
  otherAdmin: { email: 'otra-admin@org-b.staging.invalid', role: 'ADMIN', retired: true },
});
/** Propuesta, cliente y equipo de la organización retirada B (infra/staging/seed/retiredOrganization.sql). */
export const RETIRED_PROPOSAL_ID = 'stg-b-prop-retirada';
export const RETIRED_CLIENT_ID = 'stg-b-cliente-retirado';
export const RETIRED_EQUIPMENT_ID = 'stg-b-equipo-retirado';
/** Prefijos de los ids sintéticos por organización (propuestas, clientes y equipos). */
export const ORG_A_PREFIX = 'stg-a-';
export const ORG_B_PREFIX = 'stg-b-';

const DEFAULT_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1', 'solarsim-web-staging']);
const PRODUCTION_DOMAIN = /(^|\.)electsun\.net$/i;

/**
 * Valida la URL base del smoke. Devuelve la URL normalizada o lanza un error con el motivo.
 * @param {string} value
 * @param {{ allowHosts?: string[], readOnly?: boolean }} [options]
 */
export function assertAllowedTarget(value, { allowHosts = [], readOnly = false } = {}) {
  let url;
  try {
    url = new URL(String(value));
  } catch {
    throw new Error('--base debe ser una URL absoluta');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('--base debe usar http o https');
  if (url.username || url.password) throw new Error('--base no puede llevar credenciales');
  if (url.search || url.hash || (url.pathname !== '/' && url.pathname !== '')) throw new Error('--base debe ser solo un origen, sin ruta');
  const host = url.hostname.toLowerCase();
  const explicit = allowHosts.map((h) => String(h).toLowerCase()).includes(host);
  if (PRODUCTION_DOMAIN.test(host)) {
    if (!explicit) throw new Error(`Host ${host} rechazado: *.electsun.net solo con --allow-host explícito`);
    if (!readOnly) throw new Error(`Host ${host} rechazado: contra *.electsun.net solo se permite --read-only`);
    return url;
  }
  if (!DEFAULT_HOSTS.has(host) && !explicit) throw new Error(`Host ${host} rechazado: solo loopback, solarsim-web-staging o --allow-host`);
  return url;
}

/** CSP → Map(directiva → fuentes). */
export function parseCsp(header) {
  const directives = new Map();
  for (const part of String(header ?? '').split(';')) {
    const tokens = part.trim().split(/\s+/).filter(Boolean);
    if (!tokens.length) continue;
    const name = tokens[0].toLowerCase();
    if (!directives.has(name)) directives.set(name, tokens.slice(1));
  }
  return directives;
}

/**
 * Problemas de la CSP según las reglas de la web. `env` = staging | production.
 * @returns {string[]}
 */
export function cspProblems(header, { env = 'staging' } = {}) {
  const problems = [];
  if (!header) return ['falta Content-Security-Policy'];
  const csp = parseCsp(header);
  const sources = (name) => csp.get(name) ?? csp.get('default-src') ?? [];
  const def = csp.get('default-src');
  if (!def || def.length !== 1 || def[0] !== "'self'") problems.push("default-src debe ser exactamente 'self'");
  const ancestors = csp.get('frame-ancestors');
  if (!ancestors || ancestors.length !== 1 || ancestors[0] !== "'none'") problems.push("frame-ancestors debe ser 'none'");
  const script = sources('script-src');
  for (const bad of ["'unsafe-inline'", "'unsafe-eval'", 'data:', '*', 'http:', 'https:'])
    if (script.includes(bad)) problems.push(`script-src no puede incluir ${bad}`);
  if (!csp.get('worker-src')?.includes('blob:')) problems.push('worker-src debe incluir blob:');
  if (!csp.get('img-src')?.includes('blob:')) problems.push('img-src debe incluir blob:');
  const objects = csp.get('object-src');
  if (!objects || objects.length !== 1 || objects[0] !== "'none'") problems.push("object-src debe ser 'none'");
  if (!csp.get('base-uri')) problems.push('falta base-uri');
  const connect = sources('connect-src');
  if (connect.includes('*') || connect.includes('https:') || connect.includes('http:')) problems.push('connect-src no puede ser comodín');
  if (env === 'staging' && connect.some((s) => /electsun\.net/i.test(s))) problems.push('connect-src de staging no puede apuntar a electsun.net');
  return problems;
}

/**
 * Problemas de las cabeceras de seguridad (objeto con claves en minúsculas).
 * @returns {string[]}
 */
export function securityHeaderProblems(headers, { env = 'staging' } = {}) {
  const get = (name) => {
    const value = headers[name.toLowerCase()];
    return Array.isArray(value) ? value.join(', ') : value;
  };
  const problems = [];
  if (get('x-content-type-options')?.toLowerCase() !== 'nosniff') problems.push('X-Content-Type-Options debe ser nosniff');
  if (get('x-frame-options')?.toUpperCase() !== 'DENY') problems.push('X-Frame-Options debe ser DENY');
  if (!get('referrer-policy')) problems.push('falta Referrer-Policy');
  const permissions = get('permissions-policy') ?? '';
  if (!/(^|,)\s*microphone=\(self\)/.test(permissions)) problems.push('Permissions-Policy debe incluir microphone=(self)');
  if (!/(^|,)\s*camera=\(\)/.test(permissions)) problems.push('Permissions-Policy debe bloquear camera');
  if (get('server') !== undefined) problems.push('no debe enviarse la cabecera Server');
  if (env === 'production' && !/max-age=\d{7,}/.test(get('strict-transport-security') ?? '')) problems.push('producción exige Strict-Transport-Security');
  problems.push(...cspProblems(get('content-security-policy'), { env }));
  return problems;
}

const GOOGLE_KEY = /AIza[0-9A-Za-z_-]{35}/;
const ANTHROPIC_KEY = /sk-ant-[0-9A-Za-z._-]{16,}/;
/** true si el texto contiene algo con forma de clave de API de Google. */
export const containsGoogleKey = (text) => GOOGLE_KEY.test(String(text));
/** true si el texto contiene algo con forma de clave de API de Anthropic. */
export const containsAnthropicKey = (text) => ANTHROPIC_KEY.test(String(text));

/**
 * Rutas de assets JS referenciadas por un HTML o por un chunk: `/assets/x.js`, `assets/x.js` y, dentro de un chunk de
 * /assets/, los imports relativos `./x.js` que emite Vite.
 */
export function extractJsAssets(text, from = '/') {
  const found = new Set();
  const source = String(text);
  for (const match of source.matchAll(/(?<![\w/.-])\/?(assets\/[\w.-]+\.js)\b/g)) found.add(`/${match[1]}`);
  if (from.startsWith('/assets/')) for (const match of source.matchAll(/["'`]\.\/([\w.-]+\.js)["'`]/g)) found.add(`/assets/${match[1]}`);
  return [...found];
}

function parseArgs(argv) {
  const options = { allowHosts: [], env: 'staging', apiMode: 'proxy', readOnly: false, base: undefined };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => {
      const value = argv[++i];
      if (value === undefined) throw new Error(`${arg} necesita un valor`);
      return value;
    };
    if (arg === '--base') options.base = next();
    else if (arg === '--allow-host') options.allowHosts.push(next());
    else if (arg === '--env') options.env = next();
    else if (arg === '--api-mode') options.apiMode = next();
    else if (arg === '--read-only') options.readOnly = true;
    else throw new Error(`Opción desconocida: ${arg}`);
  }
  if (!options.base) throw new Error('Falta --base');
  if (!['staging', 'production'].includes(options.env)) throw new Error('--env debe ser staging o production');
  if (!['proxy', 'none'].includes(options.apiMode)) throw new Error('--api-mode debe ser proxy o none');
  if (options.apiMode === 'none' && !options.readOnly) throw new Error('--api-mode none solo admite --read-only');
  return options;
}

function clientVersion() {
  if (process.env.SOLARSIM_CLIENT_VERSION) return process.env.SOLARSIM_CLIENT_VERSION;
  const here = path.dirname(fileURLToPath(import.meta.url));
  for (const candidate of [path.join(here, 'fixtures.json'), path.join(here, '..', '..', 'package.json')]) {
    try {
      const json = JSON.parse(readFileSync(candidate, 'utf8'));
      const version = json.meta?.clientVersion ?? json.version;
      if (typeof version === 'string') return version;
    } catch {
      /* siguiente candidato */
    }
  }
  throw new Error('No se pudo determinar la versión del cliente (SOLARSIM_CLIENT_VERSION)');
}

/** Petición HTTP sin descompresión automática ni redirecciones. */
function request(base, pathname, { method = 'GET', headers = {}, body } = {}) {
  const url = new URL(pathname, base);
  const transport = url.protocol === 'https:' ? https : http;
  const payload = body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = transport.request(
      url,
      {
        method,
        headers: {
          'Accept-Encoding': 'identity',
          ...(payload !== undefined ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
          ...headers,
        },
        timeout: 15000,
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const buffer = Buffer.concat(chunks);
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            buffer,
            text: () => buffer.toString('utf8'),
            json: () => JSON.parse(buffer.toString('utf8')),
          });
        });
      },
    );
    req.on('timeout', () => req.destroy(new Error(`Tiempo agotado: ${method} ${url.pathname}`)));
    req.on('error', reject);
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

export async function runSmoke(options) {
  const base = assertAllowedTarget(options.base, options);
  const env = options.env ?? 'staging';
  const apiMode = options.apiMode ?? 'proxy';
  const readOnly = Boolean(options.readOnly);
  const password = readOnly ? undefined : process.env.STAGING_SEED_PASSWORD;
  if (!readOnly && (!password || password.length < 16)) throw new Error('STAGING_SEED_PASSWORD (16+ caracteres) es obligatoria en modo completo');
  const client = { 'X-SolarSim-Client': `web/${clientVersion()}` };
  const get = (p, init) => request(base, p, init);
  const results = [];
  const check = async (name, fn) => {
    try {
      await fn();
      results.push({ name, ok: true });
      console.log(`  ok    ${name}`);
    } catch (error) {
      results.push({ name, ok: false });
      console.log(`  FALLO ${name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  const expect = (condition, message) => {
    if (!condition) throw new Error(message);
  };
  const header = (res, name) => {
    const value = res.headers[name.toLowerCase()];
    return Array.isArray(value) ? value.join(', ') : (value ?? '');
  };

  console.log(`Smoke de la web (${env}, API ${apiMode}${readOnly ? ', solo lectura' : ''}) en ${base.origin}`);

  await check('/healthz responde 200 "ok" sin caché', async () => {
    const res = await get('/healthz');
    expect(res.status === 200, `estado ${res.status}`);
    expect(res.text().trim() === 'ok', 'cuerpo distinto de "ok"');
    expect(/no-store/.test(header(res, 'cache-control')), `Cache-Control: ${header(res, 'cache-control')}`);
  });

  let indexHtml = '';
  await check('/ sirve el HTML de la app con no-cache', async () => {
    const res = await get('/');
    indexHtml = res.text();
    expect(res.status === 200, `estado ${res.status}`);
    expect(/text\/html/.test(header(res, 'content-type')), `Content-Type: ${header(res, 'content-type')}`);
    expect(indexHtml.includes('id="root"'), 'sin id="root"');
    expect(/no-cache/.test(header(res, 'cache-control')), `Cache-Control: ${header(res, 'cache-control')}`);
  });

  await check('cabeceras de seguridad y CSP', async () => {
    const res = await get('/');
    const problems = securityHeaderProblems(res.headers, { env });
    expect(!problems.length, problems.join('; '));
  });

  await check('las respuestas de error y de assets también llevan CSP y sin Server', async () => {
    for (const p of ['/assets/nope.js', '/healthz']) {
      const res = await get(p);
      expect(!!header(res, 'content-security-policy'), `${p} sin CSP`);
      expect(res.headers.server === undefined, `${p} envía Server`);
    }
  });

  await check('ruta profunda cae en el SPA (index.html)', async () => {
    const res = await get('/propuestas/qa-sintetica/detalle?tab=finanzas');
    expect(res.status === 200, `estado ${res.status}`);
    expect(/text\/html/.test(header(res, 'content-type')), 'no es HTML');
    expect(res.text().includes('id="root"'), 'sin id="root"');
  });

  await check('/assets/nope.js responde 404 y no HTML', async () => {
    const res = await get('/assets/nope.js');
    expect(res.status === 404, `estado ${res.status}`);
    expect(!/text\/html/.test(header(res, 'content-type')), `Content-Type: ${header(res, 'content-type')}`);
    expect(!res.text().includes('id="root"'), 'devuelve el SPA');
  });

  const entryAssets = extractJsAssets(indexHtml);
  await check('asset JS real: 200, MIME JS, immutable y comprimido', async () => {
    expect(entryAssets.length > 0, 'index.html no referencia ningún /assets/*.js');
    const asset = entryAssets[0];
    const res = await get(asset, { headers: { 'Accept-Encoding': 'zstd, gzip' } });
    expect(res.status === 200, `estado ${res.status}`);
    expect(/javascript/.test(header(res, 'content-type')), `Content-Type: ${header(res, 'content-type')}`);
    expect(/immutable/.test(header(res, 'cache-control')) && /max-age=31536000/.test(header(res, 'cache-control')), `Cache-Control: ${header(res, 'cache-control')}`);
    expect(/^(zstd|gzip)$/.test(header(res, 'content-encoding')), `Content-Encoding: ${header(res, 'content-encoding') || '(ninguna)'}`);
  });

  await check('ningún asset JS contiene una clave AIza… ni sk-ant-…', async () => {
    const queue = [...entryAssets];
    const seen = new Set(queue);
    let scanned = 0;
    while (queue.length) {
      const asset = queue.shift();
      const res = await get(asset);
      expect(res.status === 200, `${asset}: estado ${res.status}`);
      const text = res.text();
      expect(!containsGoogleKey(text), `${asset} contiene un patrón de clave de Google`);
      expect(!containsAnthropicKey(text), `${asset} contiene un patrón de clave de Anthropic`);
      scanned++;
      for (const next of extractJsAssets(text, asset))
        if (!seen.has(next) && seen.size < 2000) {
          seen.add(next);
          queue.push(next);
        }
    }
    expect(scanned > 0, 'no se analizó ningún asset');
    console.log(`        (${scanned} assets JS analizados)`);
  });

  await check('/runtime-config.json sin caché y con el origen de la API', async () => {
    const res = await get('/runtime-config.json');
    expect(res.status === 200, `estado ${res.status}`);
    expect(/application\/json/.test(header(res, 'content-type')), `Content-Type: ${header(res, 'content-type')}`);
    expect(/no-store/.test(header(res, 'cache-control')), `Cache-Control: ${header(res, 'cache-control')}`);
    const config = res.json();
    expect(config.environment === env, `environment ${config.environment}`);
    if (apiMode === 'proxy') {
      expect(config.apiOrigin === 'same-origin', `apiOrigin ${config.apiOrigin}`);
      expect(config.shareViewerOrigin === '', `shareViewerOrigin ${String(config.shareViewerOrigin)}`);
    } else expect(config.apiOrigin === 'none' || /^https:\/\/[^/"]+$/.test(config.apiOrigin), `apiOrigin ${config.apiOrigin}`);
  });

  if (apiMode === 'none') {
    await check('/api/* responde 404 JSON (sin API en este borde)', async () => {
      const res = await get('/api/health');
      expect(res.status === 404, `estado ${res.status}`);
      expect(/application\/json/.test(header(res, 'content-type')), `Content-Type: ${header(res, 'content-type')}`);
    });
    return summarize(results);
  }

  await check('/api/health vía proxy: 200 y base conectada', async () => {
    const res = await get('/api/health');
    expect(res.status === 200, `estado ${res.status}`);
    expect(res.json().database === 'connected', 'database distinto de connected');
  });

  await check('/api/auth/me sin token → 401', async () => {
    const res = await get('/api/auth/me', { headers: client });
    expect(res.status === 401, `estado ${res.status}`);
  });

  await check('/api/sync/pull sin X-SolarSim-Client → 426; con cabecera y sin token → 401', async () => {
    const outdated = await get('/api/sync/pull', { method: 'POST', body: {} });
    expect(outdated.status === 426, `sin cabecera: estado ${outdated.status}`);
    const anonymous = await get('/api/sync/pull', { method: 'POST', headers: client, body: {} });
    expect(anonymous.status === 401, `sin token: estado ${anonymous.status}`);
  });

  if (readOnly) return summarize(results);

  await check('POST /api/auth/register bloqueado en el borde web (403), también con variantes de ruta', async () => {
    const body = { name: 'Bloqueo QA', email: `bloqueo-${randomUUID()}@staging.invalid`, password: randomUUID(), organizationName: 'No debe existir' };
    const res = await get('/api/auth/register', { method: 'POST', headers: client, body });
    expect(res.status === 403, `estado ${res.status}`);
    expect(res.json()?.code === 'registration_disabled', `código ${res.json()?.code}`);
    for (const variant of ['/api/auth/register/', '/API/auth/register', '/api/auth/%72egister', '/api//auth/register', '/api/auth/./register']) {
      const other = await get(variant, { method: 'POST', headers: client, body });
      expect(other.status >= 400 && other.status !== 426, `${variant}: estado ${other.status}`);
    }
  });

  const tokens = {};
  for (const [key, account] of Object.entries(STAGING_ACCOUNTS)) {
    if (account.retired) continue;
    await check(`login sintético ${account.role} (${key})`, async () => {
      const res = await get('/api/auth/login', { method: 'POST', headers: client, body: { email: account.email, password } });
      expect(res.status === 200, `estado ${res.status}`);
      const data = res.json();
      expect(typeof data.token === 'string' && data.token.length > 20, 'sin token');
      expect(data.user?.role === account.role, `rol ${data.user?.role}`);
      tokens[key] = data.token;
    });
  }
  const auth = (key) => ({ ...client, Authorization: `Bearer ${tokens[key] ?? 'sin-token'}` });

  await check('RBAC: LECTOR recibe 403 al escribir', async () => {
    const item = { id: `stg-smoke-${randomUUID().slice(0, 18)}`, type: 'panel', brand: 'QA Sintético', modelSeries: 'Lector', displayName: 'No debe guardarse', powerW: 500 };
    const res = await get('/api/equipment/batch', { method: 'POST', headers: auth('lector'), body: { items: [item] } });
    expect(res.status === 403, `equipo: estado ${res.status}`);
    const push = await get('/api/sync/push', { method: 'POST', headers: auth('lector'), body: { projects: [{ id: `stg-smoke-${randomUUID()}`, client: {}, specs: {} }] } });
    expect(push.status === 403, `propuesta: estado ${push.status}`);
  });

  await check('RBAC: EDITOR escribe un equipo sintético (y lo borra)', async () => {
    const id = `stg-smoke-${randomUUID().slice(0, 18)}`;
    const item = { id, type: 'panel', brand: 'QA Sintético', modelSeries: 'Smoke', displayName: 'Panel sintético de smoke', powerW: 550 };
    const res = await get('/api/equipment/batch', { method: 'POST', headers: auth('editor'), body: { items: [item] } });
    expect(res.status === 200, `estado ${res.status}`);
    const saved = res.json().results?.[0];
    expect(saved?.status === 'created', `resultado ${saved?.status}`);
    // Borrado con CAS (baseVersion), como el escritorio: el staging no acumula equipos de smoke.
    const removed = await get(`/api/equipment/${encodeURIComponent(id)}?baseVersion=${saved.version}`, { method: 'DELETE', headers: auth('editor') });
    expect(removed.status === 200, `borrado: estado ${removed.status}`);
  });

  await check('RBAC: EDITOR recibe 403 en POST /api/users', async () => {
    const res = await get('/api/users', { method: 'POST', headers: auth('editor'), body: { name: 'No debe existir', email: `no-${randomUUID()}@staging.invalid`, password: randomUUID(), role: 'ADMIN' } });
    expect(res.status === 403, `estado ${res.status}`);
  });

  await check('RBAC: ADMIN lista exactamente los 3 usuarios sintéticos de su organización', async () => {
    const res = await get('/api/users', { headers: auth('admin') });
    expect(res.status === 200, `estado ${res.status}`);
    const emails = (res.json().users ?? []).map((u) => u.email).sort();
    const expected = [STAGING_ACCOUNTS.admin.email, STAGING_ACCOUNTS.editor.email, STAGING_ACCOUNTS.lector.email].sort();
    expect(JSON.stringify(emails) === JSON.stringify(expected), `${emails.length} usuarios, distintos de los sintéticos`);
  });

  await check('organización retirada: otra-admin no entra (403 organization_retired) y A no ve sus propuestas, clientes ni equipos', async () => {
    const retired = await get('/api/auth/login', { method: 'POST', headers: client, body: { email: STAGING_ACCOUNTS.otherAdmin.email, password } });
    expect(retired.status === 403, `login B: estado ${retired.status}`);
    expect(retired.json()?.code === 'organization_retired', `login B: código ${retired.json()?.code}`);
    expect(!retired.json()?.token, 'login B: no debe dar token');
    const wrong = await get('/api/auth/login', { method: 'POST', headers: client, body: { email: STAGING_ACCOUNTS.otherAdmin.email, password: `${password}-mal` } });
    expect(wrong.status === 401, `contraseña errónea de B: estado ${wrong.status} (no revela la cuenta)`);
    const own = await get('/api/sync/pull', { method: 'POST', headers: auth('admin'), body: {} });
    expect(own.status === 200, `pull A: estado ${own.status}`);
    const orgA = (own.json().projects ?? []).map((p) => p.id);
    expect(orgA.some((id) => id.startsWith(ORG_A_PREFIX)), 'la organización A no tiene propuestas sembradas');
    expect(!orgA.some((id) => id.startsWith(ORG_B_PREFIX)), 'A ve propuestas de la organización retirada');
    const direct = await get(`/api/projects/${encodeURIComponent(RETIRED_PROPOSAL_ID)}`, { headers: auth('admin') });
    expect(direct.status === 404, `lectura directa de la propuesta retirada: estado ${direct.status}`);
    const clients = await get('/api/clients', { headers: auth('admin') });
    expect(clients.status === 200, `clientes A: estado ${clients.status}`);
    const clientIds = [...(clients.json().clients ?? []).map((c) => c.id), ...(clients.json().deletedIds ?? [])];
    expect(!clientIds.includes(RETIRED_CLIENT_ID), 'A ve el cliente de la organización retirada');
    expect(!clientIds.some((id) => id.startsWith(ORG_B_PREFIX)), 'A ve clientes de la organización retirada');
    const equipment = await get('/api/equipment', { headers: auth('admin') });
    expect(equipment.status === 200, `equipos A: estado ${equipment.status}`);
    const equipmentIds = (equipment.json().items ?? []).map((item) => item.id);
    expect(!equipmentIds.includes(RETIRED_EQUIPMENT_ID), 'A ve el equipo de la organización retirada');
    expect(!equipmentIds.some((id) => id.startsWith(ORG_B_PREFIX)), 'A ve equipos de la organización retirada');
    const organizations = await get('/api/organizations', { headers: auth('admin') });
    expect(organizations.status === 200 && (organizations.json().organizations ?? []).length === 1, 'solo la organización principal');
  });

  return summarize(results);
}

function summarize(results) {
  const failed = results.filter((r) => !r.ok);
  console.log(failed.length ? `Smoke FALLÓ: ${failed.length} de ${results.length} comprobaciones.` : `Smoke OK: ${results.length} comprobaciones.`);
  return { total: results.length, failed: failed.length };
}

const invokedDirectly = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (invokedDirectly) {
  try {
    const { failed } = await runSmoke(parseArgs(process.argv.slice(2)));
    process.exitCode = failed ? 1 : 0;
  } catch (error) {
    console.error(`Smoke abortado: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 2;
  }
}
