import type { Context, Hono } from "hono";
import type { Pool, PoolClient } from "pg";
import type { AiKeyVault } from "../aiKeyVault.js";
import type { Dependencies } from "../dependencies.js";
import { lockCurrentMembership, normalizeRole } from "../membership.js";
import { readObjectBody } from "../request.js";
import { organizationAiKeysStatus } from "./organizationAiKey.js";
import { featureSettingsForClient } from "../../../shared/applicationFeatures.js";
import { CLIENT_HEADER } from "../../../shared/clientVersion.js";
import {
  ACCOUNT_ERROR_CODES,
  validateAccountFields,
  type AccountProfile,
  type BootstrapResponse,
} from "../../../shared/accounts.js";

const iso = (value: Date | null) => (value ? value.toISOString() : null);
async function readProfile(
  db: Pool | PoolClient,
  userId: string,
  lock = false,
): Promise<AccountProfile | null> {
  const row = (
    await db.query(
      `SELECT id,name,email,role,version,phone,job_title,must_change_password,password_changed_at,last_login_at
       FROM users WHERE id=$1${lock ? " FOR UPDATE" : ""}`,
      [userId],
    )
  ).rows[0];
  return row
    ? {
        id: row.id,
        name: row.name,
        email: row.email,
        role: normalizeRole(row.role),
        version: row.version,
        phone: row.phone,
        jobTitle: row.job_title,
        mustChangePassword: row.must_change_password,
        passwordChangedAt: iso(row.password_changed_at),
        lastLoginAt: iso(row.last_login_at),
      }
    : null;
}

/**
 * The signed-in account's own data («Mi cuenta», `/api/me/profile`) and the first download of a new installation
 * (`/api/bootstrap`). Desktop sessions only: neither route is in `AGENT_ROUTES`, and a temporary password answers 403.
 */
export function registerAccountRoutes(
  app: Hono,
  { pool, authenticate }: Dependencies,
  options: { vault: AiKeyVault; minClientVersion: string; apiVersion: string },
): void {
  const session = async (c: Context) => {
    c.header("Cache-Control", "no-store");
    const user = await authenticate(c);
    return user && !user.agent ? user : null;
  };

  app.get("/api/me/profile", async (c) => {
    const user = await session(c);
    if (!user) return c.json({ error: "No autorizado" }, 401);
    return c.json({ success: true, profile: await readProfile(pool, user.id) });
  });

  /** Name, phone and job title only: email and role are the ADMIN's (`PATCH /api/users/:id`). CAS on `users.version`. */
  app.patch("/api/me/profile", async (c) => {
    const user = await session(c);
    if (!user) return c.json({ error: "No autorizado" }, 401);
    const body = await readObjectBody(c);
    if (!Number.isSafeInteger(body.baseVersion) || body.baseVersion < 1)
      return c.json({ error: "baseVersion requerido" }, 400);
    const fields = validateAccountFields({
      name: body.name,
      phone: body.phone,
      jobTitle: body.jobTitle,
    });
    if (!fields.ok)
      return c.json(
        { error: fields.error, code: ACCOUNT_ERROR_CODES.invalidAccountFields },
        400,
      );
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const denied = await lockCurrentMembership(client, user, false);
      if (denied) {
        await client.query("ROLLBACK");
        return c.json({ error: "La sesión o los permisos cambiaron" }, denied);
      }
      const current = (await readProfile(client, user.id, true))!;
      if (current.version !== body.baseVersion) {
        await client.query("ROLLBACK");
        return c.json(
          {
            error: "Tu cuenta cambió en otro lugar; revisa los datos actuales.",
            code: ACCOUNT_ERROR_CODES.versionConflict,
            current,
          },
          409,
        );
      }
      const { name, phone, jobTitle } = fields.value;
      await client.query(
        `UPDATE users SET name=$1,phone=$2,job_title=$3,version=version+1,updated_at=clock_timestamp() WHERE id=$4`,
        [
          name ?? current.name,
          phone === undefined ? current.phone : phone,
          jobTitle === undefined ? current.jobTitle : jobTitle,
          user.id,
        ],
      );
      const profile = await readProfile(client, user.id);
      await client.query("COMMIT");
      return c.json({ success: true, profile });
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  });

  /** What a new installation downloads right after its mandatory first sign-in, in one request. */
  app.get("/api/bootstrap", async (c) => {
    const user = await session(c);
    if (!user) return c.json({ error: "No autorizado" }, 401);
    const organization = (
      await pool.query(
        `SELECT id,name,rnc,company_profile,profile_version,feature_settings,feature_policy_version
         FROM organizations WHERE id=$1`,
        [user.organizationId],
      )
    ).rows[0];
    const response: BootstrapResponse = {
      success: true,
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
        organizationId: user.organizationId,
        organizationName: user.organizationName,
        mustChangePassword: user.mustChangePassword,
      },
      organization: { id: organization.id, name: organization.name },
      account: (await readProfile(pool, user.id))!,
      // `version` and `profile` as `GET /api/organization/profile` returns them.
      companyProfile: {
        version: organization.profile_version,
        profile: {
          ...organization.company_profile,
          name: organization.name,
          rncOrId: organization.rnc || "",
        },
      },
      featurePolicy: {
        version: organization.feature_policy_version,
        settings: featureSettingsForClient(
          organization.feature_settings,
          c.req.header(CLIENT_HEADER),
        ),
      },
      aiKeys: {
        status: await organizationAiKeysStatus(pool, options.vault, user),
      },
      minClientVersion: options.minClientVersion,
      apiVersion: options.apiVersion,
      serverTime: new Date().toISOString(),
    };
    return c.json(response);
  });
}
