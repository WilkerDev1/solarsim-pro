import type { Context, Hono } from "hono";
import type { Pool, PoolClient } from "pg";
import type { AiKeyVault } from "../aiKeyVault.js";
import type { AuthUser, Dependencies } from "../dependencies.js";
import { lockOrganizationAdmin } from "../membership.js";
import { readObjectBody } from "../request.js";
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
 * Authenticated data of the ciphertext. Gemini keeps the one of 2.16.0 (the organization alone); the others add the
 * provider, so a value copied between providers or organizations does not open.
 */
const vaultContext = (organizationId: string, provider: AiProvider) =>
  provider === "gemini" ? organizationId : `${organizationId}:${provider}`;

export async function readOrganizationAiKey(
  db: Pool | PoolClient,
  vault: AiKeyVault,
  organizationId: string,
  provider: AiProvider = DEFAULT_AI_PROVIDER,
): Promise<StoredAiKey> {
  const { rows } =
    provider === "gemini"
      ? await db.query(
          "SELECT ciphertext, version FROM organization_ai_keys WHERE organization_id=$1",
          [organizationId],
        )
      : await db.query(
          "SELECT ciphertext, version FROM organization_provider_ai_keys WHERE organization_id=$1 AND provider=$2",
          [organizationId, provider],
        );
  const row = rows[0];
  const apiKey = row?.ciphertext
    ? vault.decrypt(vaultContext(organizationId, provider), row.ciphertext)
    : null;
  return {
    apiKey,
    version: row?.version ?? 0,
    needsReentry: !!row?.ciphertext && apiKey === null,
  };
}

/** Inside the CAS transaction of `write`. `null` removes the key and keeps the row. */
async function storeOrganizationAiKey(
  client: PoolClient,
  vault: AiKeyVault,
  user: AuthUser,
  provider: AiProvider,
  apiKey: string | null,
  version: number,
): Promise<void> {
  const values = [
    user.organizationId,
    apiKey &&
      vault.encrypt(vaultContext(user.organizationId, provider), apiKey),
    version,
    user.id,
  ];
  if (provider === "gemini")
    await client.query(
      `INSERT INTO organization_ai_keys (organization_id,ciphertext,version,updated_by_id) VALUES ($1,$2,$3,$4)
       ON CONFLICT (organization_id) DO UPDATE SET ciphertext=EXCLUDED.ciphertext, version=EXCLUDED.version,
         updated_by_id=EXCLUDED.updated_by_id, updated_at=clock_timestamp()`,
      values,
    );
  else
    await client.query(
      `INSERT INTO organization_provider_ai_keys (organization_id,ciphertext,version,updated_by_id,provider) VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (organization_id,provider) DO UPDATE SET ciphertext=EXCLUDED.ciphertext, version=EXCLUDED.version,
         updated_by_id=EXCLUDED.updated_by_id, updated_at=clock_timestamp()`,
      [...values, provider],
    );
}

/** What each role may know: members, whether there is a key; ADMIN, also its last 4 characters. */
function statusFor(user: AuthUser, stored: StoredAiKey, route: KeyRoute) {
  const status: OrganizationAiKeyStatus = {
    organizationId: user.organizationId,
    ...labelOf(route),
    configured: stored.apiKey !== null,
    version: stored.version,
  };
  if (isAdminRole(user.role)) {
    if (stored.apiKey) status.last4 = stored.apiKey.slice(-4);
    if (stored.needsReentry) status.needsReentry = true;
  }
  return status;
}

/** Status of every provider's key as `user` may see it (`GET /api/organization/ai-keys`, `/api/bootstrap`). */
export async function organizationAiKeysStatus(
  db: Pool | PoolClient,
  vault: AiKeyVault,
  user: AuthUser,
): Promise<OrganizationAiKeysStatus> {
  const entries = await Promise.all(
    AI_PROVIDERS.map(async (provider) => [
      provider,
      statusFor(
        user,
        await readOrganizationAiKey(db, vault, user.organizationId, provider),
        { provider },
      ),
    ]),
  );
  return {
    organizationId: user.organizationId,
    providers: Object.fromEntries(entries),
  };
}

/** `legacy`: the route of 2.16.0, always Gemini, whose responses do not name the provider. */
interface KeyRoute {
  provider: AiProvider;
  legacy?: boolean;
}
const labelOf = ({ provider, legacy }: KeyRoute) =>
  legacy ? {} : { provider };

/** AI keys of the organization (ADR 0014): status for members; set, remove and reveal only for ADMIN. */
export function registerOrganizationAiKeyRoutes(
  app: Hono,
  deps: Dependencies,
  vault: AiKeyVault,
): void {
  const { pool, authenticate } = deps;
  const denied = (c: Context) =>
    c.json(
      { error: "Solo un administrador gestiona la clave de IA" },
      403 as const,
    );
  const session = async (c: Context) => {
    c.header("Cache-Control", "no-store");
    const user = await authenticate(c);
    return user && !user.agent ? user : null;
  };

  /** CAS write under the organization lock, with the role read again from the database. `null` removes the key. */
  async function write(
    c: Context,
    user: AuthUser,
    route: KeyRoute,
    baseVersion: number,
    apiKey: string | null,
  ) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const refused = await lockOrganizationAdmin(client, user);
      if (refused) {
        await client.query("ROLLBACK");
        return c.json({ error: "Permisos cambiaron" }, refused);
      }
      const current = await readOrganizationAiKey(
        client,
        vault,
        user.organizationId,
        route.provider,
      );
      if (current.version !== baseVersion) {
        await client.query("ROLLBACK");
        return c.json(
          {
            error: "Otro administrador cambió la clave; revisa el estado",
            current: statusFor(user, current, route),
          },
          409,
        );
      }
      const version = current.version + 1;
      await storeOrganizationAiKey(
        client,
        vault,
        user,
        route.provider,
        apiKey,
        version,
      );
      await client.query("COMMIT");
      return c.json(
        statusFor(user, { apiKey, version, needsReentry: false }, route),
      );
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  /** The four operations on one key; `resolve` says which one, `null` for an unknown provider. */
  function registerKey(
    path: string,
    resolve: (c: Context) => KeyRoute | null,
  ): void {
    const handle =
      (
        adminOnly: boolean,
        run: (c: Context, user: AuthUser, route: KeyRoute) => Promise<Response>,
      ) =>
      async (c: Context) => {
        const user = await session(c);
        if (!user) return c.json({ error: "No autorizado" }, 401);
        const route = resolve(c);
        if (!route)
          return c.json({ error: "Proveedor de IA no admitido" }, 404);
        if (adminOnly && !isAdminRole(user.role)) return denied(c);
        return run(c, user, route);
      };
    const read = (user: AuthUser, route: KeyRoute) =>
      readOrganizationAiKey(pool, vault, user.organizationId, route.provider);

    app.get(
      path,
      handle(false, async (c, user, route) =>
        c.json(statusFor(user, await read(user, route), route)),
      ),
    );
    app.get(
      `${path}/reveal`,
      handle(true, async (c, user, route) => {
        const { apiKey, version } = await read(user, route);
        return apiKey
          ? c.json({
              organizationId: user.organizationId,
              ...labelOf(route),
              apiKey,
              version,
            })
          : c.json(
              { error: "La organización no tiene una clave guardada" },
              404,
            );
      }),
    );
    app.put(
      path,
      handle(true, async (c, user, route) => {
        const body = await readObjectBody(c);
        const apiKey = normalizeProviderAiKey(route.provider, body.apiKey);
        if (!apiKey)
          return c.json({ error: "La clave no tiene un formato válido" }, 400);
        if (!Number.isSafeInteger(body.baseVersion) || body.baseVersion < 0)
          return c.json({ error: "baseVersion inválida" }, 400);
        return write(c, user, route, body.baseVersion, apiKey);
      }),
    );
    app.delete(
      path,
      handle(true, async (c, user, route) => {
        const base = c.req.query("baseVersion") ?? "";
        if (!/^\d{1,9}$/.test(base))
          return c.json({ error: "baseVersion inválida" }, 400);
        return write(c, user, route, Number(base), null);
      }),
    );
  }

  registerKey(ORGANIZATION_AI_KEY_PATH, () => ({
    provider: "gemini",
    legacy: true,
  }));
  app.get(ORGANIZATION_AI_KEYS_PATH, async (c) => {
    const user = await session(c);
    if (!user) return c.json({ error: "No autorizado" }, 401);
    return c.json(await organizationAiKeysStatus(pool, vault, user));
  });
  registerKey(`${ORGANIZATION_AI_KEYS_PATH}/:provider`, (c) => {
    const provider = c.req.param("provider");
    return isAiProvider(provider) ? { provider } : null;
  });
}
