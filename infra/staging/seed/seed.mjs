#!/usr/bin/env node
// Siembra idempotente del staging web SINTÉTICO. Node 24 puro, sin dependencias. Nunca imprime tokens ni contraseñas.
//
// Exige SOLARSIM_ENV=staging y que la API sea exactamente http://solarsim-api-staging:<puerto> (la red interna de la
// composición de staging): no puede apuntar a producción ni a otro host por error. Habla directamente con la API y
// envía `X-SolarSim-Client: web/<versión>`.
//
// Solo Electsun: el registro público está cerrado. Antes de la siembra, la organización principal A y su ADMIN los
// crea la CLI `bootstrap` de la imagen de la API (con `--admin-password-stdin` y la contraseña de la siembra), y la
// organización B, retirada, se siembra por SQL (retiredOrganization.sql): ver infra/tests/webStagingLocal.ts y
// docs/SOLARSIM_WEB_STAGING_AND_CUTOVER.md. Esta siembra entra como el ADMIN de A, da de alta EDITOR y LECTOR y
// añade clientes, catálogo y propuestas sintéticas de A (fixtures.json, generado por buildFixtures.ts). Volver a
// ejecutarla no duplica nada.
//
// Variables: SOLARSIM_ENV=staging, STAGING_SEED_PASSWORD (16+), SOLARSIM_SEED_API (por defecto
// http://solarsim-api-staging:3000), SOLARSIM_FIXTURES (por defecto ./fixtures.json junto al script).

import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

export const STAGING_API_HOST = 'solarsim-api-staging';
/** Debe coincidir con `STAGING_ACCOUNTS` de infra/tests/webStagingSmoke.mjs (lo comprueba una prueba unitaria). */
export const STAGING_ACCOUNTS = Object.freeze({
  admin: { email: 'admin@org-a.staging.invalid', role: 'ADMIN', name: 'Admin Sintética A', org: 'a' },
  editor: { email: 'editor@org-a.staging.invalid', role: 'EDITOR', name: 'Editor Sintético A', org: 'a' },
  lector: { email: 'lector@org-a.staging.invalid', role: 'LECTOR', name: 'Lector Sintético A', org: 'a' },
  // Organización retirada: la siembra por SQL (retiredOrganization.sql), nunca esta siembra; no puede iniciar sesión.
  otherAdmin: { email: 'otra-admin@org-b.staging.invalid', role: 'ADMIN', name: 'Otra Admin Sintética B', org: 'b', retired: true },
});

/**
 * Valida el destino y los secretos de la siembra; lanza un error con el motivo si algo no es staging.
 * @param {NodeJS.ProcessEnv} env
 */
export function assertSeedTarget(env = process.env) {
  if (env.SOLARSIM_ENV !== 'staging') throw new Error('La siembra exige SOLARSIM_ENV=staging');
  let url;
  try {
    url = new URL(env.SOLARSIM_SEED_API || `http://${STAGING_API_HOST}:3000`);
  } catch {
    throw new Error('SOLARSIM_SEED_API no es una URL válida');
  }
  if (url.protocol !== 'http:' || url.hostname !== STAGING_API_HOST || url.username || url.password || (url.pathname !== '/' && url.pathname !== '') || url.search || url.hash)
    throw new Error(`La siembra solo habla con http://${STAGING_API_HOST}:<puerto> (red interna del staging)`);
  const password = env.STAGING_SEED_PASSWORD;
  if (typeof password !== 'string' || password.length < 16) throw new Error('STAGING_SEED_PASSWORD debe tener al menos 16 caracteres');
  return { apiBase: url.origin, password };
}

/** Error HTTP sin cuerpo completo: nunca arrastra tokens. */
class SeedError extends Error {}

async function seed({ apiBase, password }, fixtures) {
  const client = { 'X-SolarSim-Client': `web/${fixtures.meta.clientVersion}` };
  const call = async (method, pathname, { token, body } = {}) => {
    const res = await fetch(new URL(pathname, apiBase), {
      method,
      headers: { ...client, ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(20000),
    });
    let data = null;
    try {
      data = await res.json();
    } catch {
      /* cuerpo vacío o no JSON */
    }
    return { status: res.status, data };
  };
  const fail = (what, res) => {
    throw new SeedError(`${what}: estado ${res.status}${res.data?.error ? ` (${String(res.data.error).slice(0, 120)})` : ''}`);
  };
  const login = async (account) => {
    const res = await call('POST', '/api/auth/login', { body: { email: account.email, password } });
    if (res.status === 200) {
      if (res.data?.user?.role !== account.role) throw new SeedError(`${account.email} existe con otro rol (${res.data?.user?.role})`);
      return res.data.token;
    }
    if (res.status === 401) return null;
    if (res.status === 503 && res.data?.code === 'server_not_configured')
      throw new SeedError('la API no tiene organización principal: ejecuta antes la CLI bootstrap de la imagen de la API');
    fail(`login ${account.email}`, res);
  };

  const health = await call('GET', '/api/health');
  if (health.status !== 200 || health.data?.database !== 'connected') fail('salud de la API', health);

  const summary = { orgs: 0, users: { created: 0, existing: 0 }, clients: { created: 0, existing: 0 }, equipment: { created: 0, existing: 0 }, proposals: { created: 0, existing: 0 } };
  const tokens = {};
  const active = Object.entries(STAGING_ACCOUNTS).filter(([, account]) => !account.retired);
  for (const [key, account] of active) {
    if (account.role !== 'ADMIN') continue;
    const token = await login(account);
    if (!token) throw new SeedError(`${account.email} no inicia sesión: créalo con la CLI bootstrap (--admin-password-stdin con STAGING_SEED_PASSWORD)`);
    summary.users.existing++;
    tokens[key] = token;
    summary.orgs++;
  }
  for (const [, account] of active) {
    if (account.role === 'ADMIN') continue;
    if (await login(account)) {
      summary.users.existing++;
      continue;
    }
    const admin = active.find(([, a]) => a.role === 'ADMIN' && a.org === account.org)[0];
    // La API elige una contraseña temporal (se muestra una vez); la cuenta la cambia por la de la siembra al entrar.
    const res = await call('POST', '/api/users', { token: tokens[admin], body: { name: account.name, email: account.email, role: account.role } });
    if (res.status === 409) throw new SeedError(`${account.email} ya existe con otra contraseña: recrea el staging (volumen de la base) o usa la contraseña original`);
    if (res.status !== 200 || typeof res.data?.temporaryPassword !== 'string') fail(`alta de ${account.email}`, res);
    const temporary = res.data.temporaryPassword;
    const first = await call('POST', '/api/auth/login', { body: { email: account.email, password: temporary } });
    if (first.status !== 200) fail(`primer inicio de ${account.email}`, first);
    const changed = await call('POST', '/api/auth/password', { token: first.data.token, body: { currentPassword: temporary, newPassword: password } });
    if (changed.status !== 200) fail(`cambio de contraseña de ${account.email}`, changed);
    if (!(await login(account))) throw new SeedError(`${account.email} no puede iniciar sesión tras crearse`);
    summary.users.created++;
  }

  for (const org of fixtures.orgs) {
    const adminEntry = active.find(([, a]) => a.role === 'ADMIN' && a.org === org.key);
    // Solo las organizaciones activas: la retirada B no inicia sesión (la siembra el SQL).
    if (!adminEntry) continue;
    const adminKey = adminEntry[0];
    const token = tokens[adminKey];

    const clients = await call('GET', '/api/clients', { token });
    if (clients.status !== 200) fail('lista de clientes', clients);
    const knownClients = new Set([...(clients.data.clients ?? []).map((c) => c.id), ...(clients.data.deletedIds ?? [])]);
    for (const record of org.clients) {
      if (knownClients.has(record.id)) {
        summary.clients.existing++;
        continue;
      }
      const { id, ...content } = record;
      const res = await call('PUT', `/api/clients/${encodeURIComponent(id)}`, { token, body: { ...content, baseVersion: 0 } });
      if (res.status !== 200) fail(`cliente ${id}`, res);
      summary.clients.created++;
    }

    const catalog = await call('GET', '/api/equipment', { token });
    if (catalog.status !== 200) fail('catálogo', catalog);
    // Los ids borrados (lápidas) no se pueden recrear: cuentan como ya sembrados.
    const knownEquipment = new Set([...(catalog.data.items ?? []).map((item) => item.id), ...(catalog.data.deletedIds ?? [])]);
    const newEquipment = org.equipment.filter((item) => !knownEquipment.has(item.id));
    summary.equipment.existing += org.equipment.length - newEquipment.length;
    if (newEquipment.length) {
      const res = await call('POST', '/api/equipment/batch', { token, body: { items: newEquipment } });
      if (res.status !== 200) fail('lote de equipos', res);
      const conflicts = (res.data.results ?? []).filter((r) => r.status === 'conflict');
      if (conflicts.length) throw new SeedError(`equipos en conflicto: ${conflicts.map((c) => `${c.id}:${c.reason}`).join(', ')}`);
      summary.equipment.created += newEquipment.length;
    }

    const pulled = await call('POST', '/api/sync/pull', { token, body: {} });
    if (pulled.status !== 200) fail('descarga de propuestas', pulled);
    const knownProposals = new Set([...(pulled.data.projects ?? []).map((p) => p.id), ...(pulled.data.deletedIds ?? [])]);
    const newProposals = org.proposals.filter((p) => !knownProposals.has(p.id));
    summary.proposals.existing += org.proposals.length - newProposals.length;
    if (newProposals.length) {
      const res = await call('POST', '/api/sync/push', { token, body: { projects: newProposals } });
      if (res.status !== 200) fail('envío de propuestas', res);
      const conflicts = (res.data.results ?? []).filter((r) => r.status === 'conflict');
      if (conflicts.length) throw new SeedError(`propuestas en conflicto: ${conflicts.map((c) => `${c.id}:${c.reason}`).join(', ')}`);
      summary.proposals.created += newProposals.length;
    }
  }
  return summary;
}

const invokedDirectly = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (invokedDirectly) {
  try {
    const target = assertSeedTarget(process.env);
    const fixturesPath = process.env.SOLARSIM_FIXTURES || path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures.json');
    const fixtures = JSON.parse(readFileSync(fixturesPath, 'utf8'));
    if (fixtures?.meta?.synthetic !== true) throw new Error('fixtures.json no está marcado como sintético');
    const summary = await seed(target, fixtures);
    console.log(
      `Siembra sintética OK: ${summary.orgs} organizaciones; usuarios ${summary.users.created} nuevos/${summary.users.existing} existentes; ` +
        `clientes ${summary.clients.created}/${summary.clients.existing}; equipos ${summary.equipment.created}/${summary.equipment.existing}; ` +
        `propuestas ${summary.proposals.created}/${summary.proposals.existing}.`,
    );
  } catch (error) {
    console.error(`Siembra abortada: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
