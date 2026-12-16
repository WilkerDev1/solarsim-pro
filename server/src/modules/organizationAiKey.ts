import type { Context, Hono } from "hono";
import type { Pool, PoolClient } from "pg";
import type { AiKeyVault } from "../aiKeyVault.js";
import type { AuthUser, Dependencies } from "../dependencies.js";
import { isVersion, orgRoutes, refuse, type OrgRequest } from "../http/orgRoute.js";
import { one } from "../sql.js";
import { isAdminRole } from "../../../shared/permissions.js";
import {
  AI_PROVIDERS,
  DEFAULT_AI_PROVIDER,
  ORGANIZATION_AI_KEYS_PATH,
  ORGANIZATION_AI_KEY_PATH,
  isAiProvider,
  normalizeProviderAiKey,
  type AiProvider,
  type OrganizationAiKeyStatus,
  type OrganizationAiKeysStatus,
} from "../../../shared/organizationAi.js";

export interface StoredAiKey {
  /** `null`: never stored, removed or undecryptable. */
  apiKey: string | null;
  version: number;
  needsReentry: boolean;
}

/**
 * Where each provider's key lives: Gemini in the table of 2.16.0 (one row per organization), the others in
 * `organization_provider_ai_keys`. `context` is the authenticated data of the ciphertext: Gemini keeps the organization
 * alone; the others add the provider, so a value copied between providers or organizations does not open.
 */
const storageOf = (organizationId: string, provider: AiProvider) =>
  provider === "gemini"
    ? { table: "organization_ai_keys", keys: { organization_id: organizationId }, context: organizationId }
    : {
        table: "organization_provider_ai_keys",
        keys: { organization_id: organizationId, provider },
        context: `${organizationId}:${provider}`,
      };

export async function readOrganizationAiKey(
  db: Pool | PoolClient,
  vault: AiKeyVault,
  organizationId: string,
  provider: AiProvider = DEFAULT_AI_PROVIDER,
): Promise<StoredAiKey> {
  const { table, keys, context } = storageOf(organizationId, provider);
  const where = Object.keys(keys).map((name, i) => `${name}=$${i + 1}`);
  const sql = `SELECT ciphertext, version FROM ${table} WHERE ${where.join(" AND ")}`;
  const row = await one(db, sql, Object.values(keys));
  const apiKey = row?.ciphertext ? vault.decrypt(context, row.ciphertext) : null;
  return { apiKey, version: row?.version ?? 0, needsReentry: !!row?.ciphertext && apiKey === null };
}

/** Inside the CAS transaction of `write`. `null` removes the key and keeps the row. */
async function storeOrganizationAiKey(
  db: PoolClient,
  vault: AiKeyVault,
  user: AuthUser,
  provider: AiProvider,
  apiKey: string | null,
  version: number,
): Promise<void> {
  const { table, keys, context } = storageOf(user.organizationId, provider);
  const names = Object.keys(keys);
  await db.query(
    `INSERT INTO ${table} (ciphertext,version,updated_by_id,${names}) VALUES ($1,$2,$3,${names.map((_, i) => `$${i + 4}`)})
     ON CONFLICT (${names}) DO UPDATE SET ciphertext=EXCLUDED.ciphertext, version=EXCLUDED.version,
       updated_by_id=EXCLUDED.updated_by_id, updated_at=clock_timestamp()`,
    [apiKey && vault.encrypt(context, apiKey), version, user.id, ...Object.values(keys)],
  );
}

/** `legacy`: the route of 2.16.0, always Gemini, whose responses do not name the provider. */
interface KeyRoute {
  provider: AiProvider;
  legacy?: boolean;
}
const labelOf = ({ provider, legacy }: KeyRoute) => (legacy ? {} : { provider });

/** What each role may know: members, whether there is a key; ADMIN, also its last 4 characters. */
function statusFor(user: AuthUser, stored: StoredAiKey, route: KeyRoute): OrganizationAiKeyStatus {
  const admin = isAdminRole(user.role);
  return {
    organizationId: user.organizationId,
    ...labelOf(route),
    configured: stored.apiKey !== null,
    version: stored.version,
    ...(admin && stored.apiKey ? { last4: stored.apiKey.slice(-4) } : {}),
    ...(admin && stored.needsReentry ? { needsReentry: true } : {}),
  };
}

/** Status of every provider's key as `user` may see it (`GET /api/organization/ai-keys`, `/api/bootstrap`). */
export async function organizationAiKeysStatus(
  db: Pool | PoolClient,
  vault: AiKeyVault,
  user: AuthUser,
): Promise<OrganizationAiKeysStatus> {
  const { organizationId } = user;
  const status = async (provider: AiProvider) =>
    statusFor(user, await readOrganizationAiKey(db, vault, organizationId, provider), { provider });
  const entries = await Promise.all(AI_PROVIDERS.map(async (provider) => [provider, await status(provider)]));
  return { organizationId, providers: Object.fromEntries(entries) };
}

/** AI keys of the organization (ADR 0014): status for members; set, remove and reveal only for ADMIN. */
export function registerOrganizationAiKeyRoutes(app: Hono, deps: Dependencies, vault: AiKeyVault): void {
  const api = orgRoutes(app, deps);
  const session = { access: "member", sessionOnly: true, noStore: true } as const;
  const requireAdmin = (user: AuthUser) =>
    isAdminRole(user.role) || refuse(403, "Solo un administrador gestiona la clave de IA");

  /** The four operations on one key; `resolve` says which one, `null` for an unknown provider. */
  function registerKey(path: string, resolve: (c: Context) => KeyRoute | null): void {
    const routeOf = (c: Context) => resolve(c) ?? refuse(404, "Proveedor de IA no admitido");
    /** CAS write under the organization lock, with the role read again from the database. `null` removes the key. */
    const write = ({ user, tx }: OrgRequest, route: KeyRoute, baseVersion: number, apiKey: string | null) =>
      tx(
        async (db) => {
          const current = await readOrganizationAiKey(db, vault, user.organizationId, route.provider);
          if (current.version !== baseVersion)
            refuse(409, "Otro administrador cambió la clave; revisa el estado", {
              current: statusFor(user, current, route),
            });
          const version = current.version + 1;
          await storeOrganizationAiKey(db, vault, user, route.provider, apiKey, version);
          return statusFor(user, { apiKey, version, needsReentry: false }, route);
        },
        { access: "admin" },
      );
    const read = (user: AuthUser, route: KeyRoute) =>
      readOrganizationAiKey(deps.pool, vault, user.organizationId, route.provider);

    api.get(path, session, async ({ c, user }) => {
      const route = routeOf(c);
      return statusFor(user, await read(user, route), route);
    });
    api.get(`${path}/reveal`, session, async ({ c, user }) => {
      const route = routeOf(c);
      requireAdmin(user);
      const { apiKey, version } = await read(user, route);
      if (!apiKey) refuse(404, "La organización no tiene una clave guardada");
      return { organizationId: user.organizationId, ...labelOf(route), apiKey, version };
    });
    api.put(path, session, async (request) => {
      const route = routeOf(request.c);
      requireAdmin(request.user);
      const body = await request.body();
      const apiKey = normalizeProviderAiKey(route.provider, body.apiKey);
      if (!apiKey) refuse(400, "La clave no tiene un formato válido");
      if (!isVersion(body.baseVersion, 0)) refuse(400, "baseVersion inválida");
      return write(request, route, body.baseVersion, apiKey);
    });
    api.delete(path, session, async (request) => {
      const route = routeOf(request.c);
      requireAdmin(request.user);
      const base = request.c.req.query("baseVersion") ?? "";
      if (!/^\d{1,9}$/.test(base)) refuse(400, "baseVersion inválida");
      return write(request, route, Number(base), null);
    });
  }

  registerKey(ORGANIZATION_AI_KEY_PATH, () => ({ provider: "gemini", legacy: true }));
  api.get(ORGANIZATION_AI_KEYS_PATH, session, ({ user }) => organizationAiKeysStatus(deps.pool, vault, user));
  registerKey(`${ORGANIZATION_AI_KEYS_PATH}/:provider`, (c) => {
    const provider = c.req.param("provider");
    return isAiProvider(provider) ? { provider } : null;
  });
}
