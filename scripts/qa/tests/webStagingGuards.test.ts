// Guardas del staging web sin Docker: host del smoke, destino de la siembra, reglas de CSP y contratos estáticos de
// la composición, el Caddyfile y el Dockerfile. La prueba con contenedores reales es infra/tests/webStagingLocal.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  assertAllowedTarget,
  containsAnthropicKey,
  containsGoogleKey,
  cspProblems,
  extractJsAssets,
  parseCsp,
  securityHeaderProblems,
  STAGING_ACCOUNTS as SMOKE_ACCOUNTS,
} from '../../../infra/tests/webStagingSmoke.mjs';
import { assertSeedTarget, STAGING_ACCOUNTS as SEED_ACCOUNTS } from '../../../infra/staging/seed/seed.mjs';
import { REGISTRATION_DISABLED_BODY } from '../../../shared/accounts.ts';

const repo = (p: string) => readFile(new URL(`../../../${p}`, import.meta.url), 'utf8');
/** Resuelve `{$VAR:defecto}` como Caddy con la variable sin definir: queda el defecto (vacío si no lo hay). */
const resolveCaddyEnv = (text: string) => text.replace(/\{\$[A-Z0-9_]+:([^}]*)\}/g, '$1');
const GOOD_STAGING_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; worker-src 'self' blob:; connect-src 'self' https://generativelanguage.googleapis.com; object-src 'none'; base-uri 'self'; frame-ancestors 'none'";

test('Smoke: solo loopback, solarsim-web-staging o --allow-host', () => {
  for (const ok of ['http://127.0.0.1:18080', 'http://localhost:8080/', 'http://solarsim-web-staging:8080', 'http://[::1]:9000'])
    assert.doesNotThrow(() => assertAllowedTarget(ok), ok);
  for (const bad of ['http://example.com', 'http://203.0.113.5:8080', 'http://solarsim-api-staging:3000', 'ftp://127.0.0.1', 'http://u:p@127.0.0.1:1', 'http://127.0.0.1:1/ruta', 'nada'])
    assert.throws(() => assertAllowedTarget(bad), undefined, bad);
  assert.doesNotThrow(() => assertAllowedTarget('https://web-stg.example.test', { allowHosts: ['web-stg.example.test'] }));
});

test('Smoke: *.electsun.net se rechaza por defecto y solo se acepta explícito y en solo lectura', () => {
  for (const host of ['solarsimweb.electsun.net', 'solarsim.electsun.net', 'electsun.net', 'propuesta.electsun.net']) {
    assert.throws(() => assertAllowedTarget(`https://${host}`), /electsun/, host);
    assert.throws(() => assertAllowedTarget(`https://${host}`, { allowHosts: [host] }), /read-only/, host);
    assert.doesNotThrow(() => assertAllowedTarget(`https://${host}`, { allowHosts: [host], readOnly: true }), host);
  }
});

test('Siembra: exige SOLARSIM_ENV=staging, el host solarsim-api-staging y una contraseña larga', () => {
  const password = 'x'.repeat(24);
  assert.deepEqual(assertSeedTarget({ SOLARSIM_ENV: 'staging', STAGING_SEED_PASSWORD: password }), { apiBase: 'http://solarsim-api-staging:3000', password });
  assert.throws(() => assertSeedTarget({ STAGING_SEED_PASSWORD: password }), /SOLARSIM_ENV/);
  assert.throws(() => assertSeedTarget({ SOLARSIM_ENV: 'production', STAGING_SEED_PASSWORD: password }), /SOLARSIM_ENV/);
  assert.throws(() => assertSeedTarget({ SOLARSIM_ENV: 'staging', STAGING_SEED_PASSWORD: 'corta' }), /16/);
  for (const api of ['https://solarsim.electsun.net', 'http://localhost:3000', 'http://127.0.0.1:3000', 'https://solarsim-api-staging:3000', 'http://solarsim-api-staging.evil.test:3000', 'http://solarsim-api-staging:3000/api'])
    assert.throws(() => assertSeedTarget({ SOLARSIM_ENV: 'staging', STAGING_SEED_PASSWORD: password, SOLARSIM_SEED_API: api }), /solarsim-api-staging/, api);
});

test('Siembra y smoke usan las mismas cuentas sintéticas en .invalid', () => {
  assert.deepEqual(
    Object.fromEntries(Object.entries(SEED_ACCOUNTS).map(([k, a]) => [k, { email: a.email, role: a.role, retired: Boolean((a as { retired?: boolean }).retired) }])),
    Object.fromEntries(Object.entries(SMOKE_ACCOUNTS).map(([k, a]) => [k, { email: a.email, role: a.role, retired: Boolean((a as { retired?: boolean }).retired) }])),
  );
  for (const account of Object.values(SEED_ACCOUNTS)) assert.match(account.email, /\.invalid$/);
});

test('CSP: reglas de la web', () => {
  assert.deepEqual(cspProblems(GOOD_STAGING_CSP), []);
  assert.deepEqual(parseCsp(GOOD_STAGING_CSP).get('frame-ancestors'), ["'none'"]);
  const broken = (from: string, to: string) => cspProblems(GOOD_STAGING_CSP.replace(from, to)).join(' | ');
  assert.match(broken("script-src 'self'", "script-src 'self' 'unsafe-inline'"), /unsafe-inline/);
  assert.match(broken("script-src 'self'", "script-src 'self' 'unsafe-eval'"), /unsafe-eval/);
  assert.match(broken("frame-ancestors 'none'", "frame-ancestors 'self'"), /frame-ancestors/);
  assert.match(broken("worker-src 'self' blob:", "worker-src 'self'"), /worker-src/);
  assert.match(broken("img-src 'self' data: blob:", "img-src 'self' data:"), /img-src/);
  assert.match(broken("default-src 'self'", 'default-src *'), /default-src/);
  assert.match(broken("connect-src 'self'", "connect-src 'self' https://solarsim.electsun.net"), /electsun/);
  assert.deepEqual(cspProblems(GOOD_STAGING_CSP.replace("connect-src 'self'", "connect-src 'self' https://solarsim.electsun.net"), { env: 'production' }), []);
  assert.deepEqual(cspProblems(''), ['falta Content-Security-Policy']);
});

test('Cabeceras: nosniff, DENY, micrófono propio, sin Server y HSTS en producción', () => {
  const headers: Record<string, string> = {
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
    'referrer-policy': 'strict-origin-when-cross-origin',
    'permissions-policy': 'camera=(), microphone=(self), geolocation=()',
    'content-security-policy': GOOD_STAGING_CSP,
  };
  assert.deepEqual(securityHeaderProblems(headers), []);
  assert.match(securityHeaderProblems({ ...headers, server: 'Caddy' }).join(), /Server/);
  assert.match(securityHeaderProblems({ ...headers, 'permissions-policy': 'microphone=()' }).join(), /microphone/);
  assert.match(securityHeaderProblems(headers, { env: 'production' }).join(), /Strict-Transport-Security/);
  assert.deepEqual(securityHeaderProblems({ ...headers, 'strict-transport-security': 'max-age=31536000; includeSubDomains' }, { env: 'production' }), []);
});

test('Assets: extracción de chunks y detección de claves de Google', () => {
  const html = '<script type="module" crossorigin src="/assets/index-AbC123.js"></script><link rel="modulepreload" href="/assets/vendor-x_y.js">';
  assert.deepEqual(extractJsAssets(html), ['/assets/index-AbC123.js', '/assets/vendor-x_y.js']);
  assert.deepEqual(extractJsAssets('const u="assets/pdf.worker.min-9.js";import("./lazy-1.js")', '/assets/index-1.js'), ['/assets/pdf.worker.min-9.js', '/assets/lazy-1.js']);
  assert.deepEqual(extractJsAssets('import("./lazy-1.js")'), [], 'un ./x.js fuera de /assets/ no cuenta');
  assert.equal(containsGoogleKey(`const k="AIza${'A'.repeat(35)}"`), true);
  assert.equal(containsGoogleKey('const k=""; // AIza corto'), false);
  assert.equal(containsAnthropicKey(`const k="sk-ant-api03-${'A'.repeat(20)}"`), true);
  assert.equal(containsAnthropicKey('const k="sk-ant-corto"'), false);
});

/** Bloque YAML de un servicio de la composición (sangría de dos espacios bajo `services:`). */
function serviceBlock(compose: string, name: string): string {
  const services = compose.slice(compose.indexOf('\nservices:'));
  const start = services.search(new RegExp(`\\n  ${name}:\\n`));
  assert.ok(start >= 0, `servicio ${name}`);
  const rest = services.slice(start + 1);
  const end = rest.slice(1).search(/\n  [a-z][\w-]*:\n|\n[a-z]/);
  return end < 0 ? rest : rest.slice(0, end + 1);
}

test('Composición de staging: base y API sin puertos, web solo en 127.0.0.1, endurecida y túnel http2', async () => {
  const compose = await repo('infra/staging/docker-compose.staging.yml');
  for (const name of ['solarsim-db-staging', 'solarsim-api-staging']) assert.doesNotMatch(serviceBlock(compose, name), /\bports:/, name);
  const web = serviceBlock(compose, 'solarsim-web');
  const ports = [...web.matchAll(/^\s+- "?([^"\n]+)"?$/gm)].map((m) => m[1]).filter((p) => /:\d+$|:8080/.test(p));
  assert.ok(ports.length > 0 && ports.every((p) => p.startsWith('127.0.0.1:')), `puertos de la web: ${ports.join(', ')}`);
  assert.match(web, /solarsim-web-staging/, 'alias interno solarsim-web-staging');
  for (const name of ['solarsim-web', 'solarsim-api-staging', 'solarsim-db-staging', 'tools', 'cloudflared']) {
    const block = serviceBlock(compose, name);
    assert.match(block, /no-new-privileges:true/, `${name}: no-new-privileges`);
    assert.match(block, /cap_drop:\s*\[ALL\]/, `${name}: cap_drop ALL`);
  }
  for (const name of ['solarsim-web', 'solarsim-api-staging', 'solarsim-db-staging', 'tools']) assert.match(serviceBlock(compose, name), /read_only: true/, `${name}: read_only`);
  assert.match(serviceBlock(compose, 'tools'), /profiles: \[seed\]/);
  const tunnel = serviceBlock(compose, 'cloudflared');
  assert.match(tunnel, /profiles: \[tunnel\]/);
  assert.match(tunnel, /--protocol http2/);
  assert.match(compose, /solarsim_web_staging_net:\n\s+internal: true/);
  assert.match(serviceBlock(compose, 'solarsim-db-staging'), /postgres:16/);
  assert.doesNotMatch(compose, /electsun\.net/, 'el staging no conoce dominios de producción');
});

test('Caddy: bloqueo del registro, límite de cuerpo, modos proxy/none y CSP de staging que cumple el smoke', async () => {
  const caddyfile = await repo('infra/services/solarsim-web/Caddyfile');
  assert.match(caddyfile, /admin off/);
  assert.match(caddyfile, /:8080/);
  assert.match(caddyfile, /import snippets\/api-\{\$SOLARSIM_API_MODE\}\.caddy/);
  assert.match(caddyfile, /import snippets\/env-\{\$SOLARSIM_ENV\}\.caddy/);
  assert.match(caddyfile, /-Server/);
  const proxy = await repo('infra/services/solarsim-web/snippets/api-proxy.caddy');
  assert.match(proxy, /\/api\/auth\/register[\s\S]*?403/);
  assert.match(proxy, /max_size 21MB/);
  assert.match(proxy, /"apiOrigin":"same-origin"/);
  assert.match(proxy, /"shareViewerOrigin":"\{\$SOLARSIM_SHARE_VIEWER_ORIGIN:\}"/, 'el origen del visor sale de la variable, vacío por defecto');
  const runtimeConfig = /respond `(\{"schema":1[^`]*\})`/.exec(proxy);
  assert.ok(runtimeConfig, 'runtime-config declarado');
  const unsetConfig = JSON.parse(resolveCaddyEnv(runtimeConfig[1].replace('{$SOLARSIM_ENV}', 'staging')));
  assert.equal(unsetConfig.shareViewerOrigin, '', 'sin la variable, el staging no publica en ningún visor (lo exige el smoke)');
  assert.equal(unsetConfig.apiOrigin, 'same-origin');
  assert.ok(proxy.indexOf('/api/auth/register') < proxy.indexOf('reverse_proxy'), 'el bloqueo va antes del proxy');
  const none = await repo('infra/services/solarsim-web/snippets/api-none.caddy');
  assert.match(none, /\/api\/\*[\s\S]*?404/);
  assert.doesNotMatch(none, /reverse_proxy/);
  const csp = (snippet: string) => {
    const match = /Content-Security-Policy\s+"([^"]+)"/.exec(snippet);
    assert.ok(match, 'CSP declarada');
    return match[1];
  };
  const staging = await repo('infra/services/solarsim-web/snippets/env-staging.caddy');
  assert.deepEqual(cspProblems(csp(staging), { env: 'staging' }), []);
  assert.deepEqual(cspProblems(resolveCaddyEnv(csp(staging)), { env: 'staging' }), [], 'CSP con la variable sin definir');
  assert.doesNotMatch(resolveCaddyEnv(csp(staging)), /\{\$|electsun/, 'sin la variable no queda ningún origen extra');
  assert.doesNotMatch(staging, /Strict-Transport-Security/);
  const production = await repo('infra/services/solarsim-web/snippets/env-production.caddy');
  assert.deepEqual(cspProblems(csp(production), { env: 'production' }), []);
  assert.match(production, /Strict-Transport-Security\s+"max-age=\d{7,}/);
});

test('Dockerfile de la web: etapas, bundle sin mapas ni claves y runtime sin privilegios', async () => {
  const dockerfile = await repo('infra/services/solarsim-web/Dockerfile');
  const stages = [...dockerfile.matchAll(/^FROM\s+\S+\s+AS\s+(\S+)/gim)].map((m) => m[1]);
  for (const stage of ['builder', 'fixtures', 'tools', 'runtime']) assert.ok(stages.includes(stage), stage);
  assert.equal(stages.at(-1), 'runtime', 'runtime es la última etapa (por defecto)');
  assert.match(dockerfile, /ELECTRON_SKIP_BINARY_DOWNLOAD=1/);
  assert.match(dockerfile, /VITE_GEMINI_API_KEY=""/);
  assert.match(dockerfile, /RUN npm run build:web/);
  const vite = await repo('vite.config.ts');
  assert.match(vite, /outDir: 'dist-web', sourcemap: false/);
  assert.match(vite, /base: web \? '\/'/);
  assert.match(dockerfile, /\.map/);
  assert.match(dockerfile, /AIza/);
  const runtime = dockerfile.slice(dockerfile.search(/^FROM\s+\S+\s+AS\s+runtime/im));
  assert.match(runtime, /caddy:2[\w.-]*alpine/);
  assert.match(runtime, /setcap -r \/usr\/bin\/caddy/);
  assert.match(runtime, /10001/);
  assert.match(runtime, /^USER web/m);
  assert.match(runtime, /XDG_DATA_HOME=\/var\/lib\/solarsim-web/);
  assert.match(runtime, /XDG_CONFIG_HOME=\/var\/lib\/solarsim-web/);
  assert.match(runtime, /^EXPOSE 8080/m);
  assert.match(runtime, /HEALTHCHECK[\s\S]*\/healthz/);
  const ignore = await repo('infra/services/solarsim-web/Dockerfile.dockerignore');
  for (const entry of ['.git', 'node_modules', '.env', 'docs/private', '*.dump']) assert.ok(ignore.split('\n').some((l) => l.trim().replace(/^\*\*\//, '').startsWith(entry)), entry);
});

test('Producción de referencia: solo web + cloudflared http2, sin base ni API', async () => {
  const compose = await repo('infra/services/solarsim-web/docker-compose.yml');
  assert.doesNotMatch(compose, /postgres|solarsim-api|DB_PASSWORD|JWT_SECRET/);
  assert.match(compose, /--protocol http2/);
  assert.match(compose, /SOLARSIM_ENV: production/);
  assert.match(compose, /read_only: true/);
});

test('Secretos del staging: init-env.sh con umask 077, sin imprimir y sin sobrescribir; ejemplo sin valores', async () => {
  const init = await repo('infra/staging/init-env.sh');
  assert.match(init, /umask 077/);
  assert.match(init, /-e "\$target"|\[ -e/);
  assert.doesNotMatch(init, /\becho\s+"?\$\{?(JWT_SECRET|DB_PASSWORD|POSTGRES_PASSWORD|STAGING_SEED_PASSWORD)/);
  const example = await repo('infra/staging/.env.staging.example');
  for (const line of example.split('\n').filter((l) => /(PASSWORD|SECRET|TOKEN)=/.test(l))) assert.match(line, /=$/, line);
  assert.match(await repo('.gitignore'), /infra\/staging\/\.env\.staging/);
});

test('Solo Electsun: la siembra no usa el registro público y la organización retirada sale de SQL sin secretos', async () => {
  const seed = await repo('infra/staging/seed/seed.mjs');
  assert.doesNotMatch(seed, /\/api\/auth\/register/);
  const sql = await repo('infra/staging/seed/retiredOrganization.sql');
  assert.match(sql, /:'password_hash'/, 'la contraseña llega solo como hash bcrypt');
  assert.doesNotMatch(sql, /is_primary/, 'la organización retirada nunca se marca principal');
  for (const email of sql.match(/[\w.+-]+@[\w.-]+/g) ?? []) assert.match(email, /\.invalid$/, email);
  const local = await repo('infra/tests/webStagingLocal.ts');
  assert.match(local, /'--admin-password-stdin'/);
  assert.match(local, /input: seedPassword/, 'la contraseña entra por stdin, nunca en argv');
});

test('Caddy y API devuelven el mismo cuerpo al registro público', async () => {
  const proxy = await repo('infra/services/solarsim-web/snippets/api-proxy.caddy');
  const body = /handle @register \{[\s\S]*?respond `([^`]*)` 403/.exec(proxy);
  assert.ok(body, 'respuesta del registro en Caddy');
  assert.deepEqual(JSON.parse(body[1]), REGISTRATION_DISABLED_BODY);
});

test('Smoke: --read-only sale antes de POST /api/auth/register para nunca crear cuentas', async () => {
  const smoke = await repo('infra/tests/webStagingSmoke.mjs');
  const readOnlyIdx = smoke.indexOf('if (readOnly) return summarize(results);');
  const registerIdx = smoke.indexOf("POST /api/auth/register");
  assert.ok(readOnlyIdx > 0 && registerIdx > 0, 'ambos bloques existen');
  assert.ok(readOnlyIdx < registerIdx, '--read-only debe retornar antes de probar POST /api/auth/register');
});

test('Organización principal: producción exige PRIMARY_ORGANIZATION_ID y solo el staging arranca sin principal', async () => {
  const production = await repo('infra/services/solarsim-api/docker-compose.yml');
  assert.match(production, /PRIMARY_ORGANIZATION_ID: \$\{PRIMARY_ORGANIZATION_ID:\?[^}]+\}/);
  assert.doesNotMatch(production, /^\s*ALLOW_UNCONFIGURED_PRIMARY:/m);
  const staging = await repo('infra/staging/docker-compose.staging.yml');
  assert.match(staging, /ALLOW_UNCONFIGURED_PRIMARY: "true"/);
});
