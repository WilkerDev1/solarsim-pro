import type { Context, Hono } from "hono";
import type { Pool, PoolClient } from "pg";
import type { AiKeyVault } from "../aiKeyVault.js";
import type { AuthUser, Dependencies } from "../dependencies.js";
import { lockOrganizationAdmin } from "../membership.js";
import { readObjectBody } from "../request.js";
import { isAdminRole } from "../../../shared/permissions.js";
import {
  ORGANIZATION_AI_KEY_PATH,
  normalizeAiKey,
  type OrganizationAiKeyStatus,
} from "../../../shared/organizationAi.js";

export interface StoredAiKey {
  /** `null`: never stored, removed or undecryptable. */
  apiKey: string | null;
  version: number;
  needsReentry: boolean;
}
export async function readOrganizationAiKey(
  db: Pool | PoolClient,
  vault: AiKeyVault,
  organizationId: string,
): Promise<StoredAiKey> {
  const row = (
    await db.query(
      "SELECT ciphertext, version FROM organization_ai_keys WHERE organization_id=$1",
      [organizationId],
    )
  ).rows[0];
  const apiKey = row?.ciphertext
    ? vault.decrypt(organizationId, row.ciphertext)
    : null;
  return {
    apiKey,
    version: row?.version ?? 0,
    needsReentry: !!row?.ciphertext && apiKey === null,
  };
}

/** What each role may know: members, whether there is a key; ADMIN, also its last 4 characters. */
function statusFor(user: AuthUser, stored: StoredAiKey) {
  const status: OrganizationAiKeyStatus = {
    organizationId: user.organizationId,
    configured: stored.apiKey !== null,
    version: stored.version,
  };
  if (isAdminRole(user.role)) {
    if (stored.apiKey) status.last4 = stored.apiKey.slice(-4);
    if (stored.needsReentry) status.needsReentry = true;
  }
  return status;
}

/** AI key of the organization (ADR 0014): status for members; set, remove and reveal only for ADMIN. */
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
      );
      if (current.version !== baseVersion) {
        await client.query("ROLLBACK");
        return c.json(
          {
            error: "Otro administrador cambió la clave; revisa el estado",
            current: statusFor(user, current),
          },
          409,
        );
      }
      const version = current.version + 1;
      await client.query(
        `INSERT INTO organization_ai_keys (organization_id,ciphertext,version,updated_by_id) VALUES ($1,$2,$3,$4)
         ON CONFLICT (organization_id) DO UPDATE SET ciphertext=EXCLUDED.ciphertext, version=EXCLUDED.version,
           updated_by_id=EXCLUDED.updated_by_id, updated_at=clock_timestamp()`,
        [
          user.organizationId,
          apiKey && vault.encrypt(user.organizationId, apiKey),
          version,
          user.id,
        ],
      );
      await client.query("COMMIT");
      return c.json(statusFor(user, { apiKey, version, needsReentry: false }));
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  app.get(ORGANIZATION_AI_KEY_PATH, async (c) => {
    const user = await session(c);
    if (!user) return c.json({ error: "No autorizado" }, 401);
    return c.json(
      statusFor(
        user,
        await readOrganizationAiKey(pool, vault, user.organizationId),
      ),
    );
  });
  app.get(`${ORGANIZATION_AI_KEY_PATH}/reveal`, async (c) => {
    const user = await session(c);
    if (!user) return c.json({ error: "No autorizado" }, 401);
    if (!isAdminRole(user.role)) return denied(c);
    const { apiKey, version } = await readOrganizationAiKey(
      pool,
      vault,
      user.organizationId,
    );
    return apiKey
      ? c.json({ organizationId: user.organizationId, apiKey, version })
      : c.json({ error: "La organización no tiene una clave guardada" }, 404);
  });
  app.put(ORGANIZATION_AI_KEY_PATH, async (c) => {
    const user = await session(c);
    if (!user) return c.json({ error: "No autorizado" }, 401);
    if (!isAdminRole(user.role)) return denied(c);
    const body = await readObjectBody(c);
    const apiKey = normalizeAiKey(body.apiKey);
    if (!apiKey)
      return c.json({ error: "La clave no tiene un formato válido" }, 400);
    if (!Number.isSafeInteger(body.baseVersion) || body.baseVersion < 0)
      return c.json({ error: "baseVersion inválida" }, 400);
    return write(c, user, body.baseVersion, apiKey);
  });
  app.delete(ORGANIZATION_AI_KEY_PATH, async (c) => {
    const user = await session(c);
    if (!user) return c.json({ error: "No autorizado" }, 401);
    if (!isAdminRole(user.role)) return denied(c);
    const base = c.req.query("baseVersion") ?? "";
    if (!/^\d{1,9}$/.test(base))
      return c.json({ error: "baseVersion inválida" }, 400);
    return write(c, user, Number(base), null);
  });
}
