import type { Hono } from "hono";
import type { Pool, PoolClient } from "pg";
import type { AiKeyVault } from "../aiKeyVault.js";
import type { Dependencies } from "../dependencies.js";
import { isVersion, orgRoutes, refuse } from "../http/orgRoute.js";
import { normalizeRole } from "../membership.js";
import { iso, one } from "../sql.js";
import { companyProfile, featurePolicy } from "./organization.js";
import { organizationAiKeysStatus } from "./organizationAiKey.js";
import {
  ACCOUNT_ERROR_CODES,
  validateAccountFields,
  type AccountProfile,
  type BootstrapResponse,
} from "../../../shared/accounts.js";

async function readProfile(db: Pool | PoolClient, userId: string, lock = ""): Promise<AccountProfile> {
  const row = (await one(db, `SELECT * FROM users WHERE id=$1 ${lock}`, [userId]))!;
  return {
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
  };
}

/**
 * The signed-in account's own data («Mi cuenta», `/api/me/profile`) and the first download of a new installation
 * (`/api/bootstrap`). Desktop sessions only: neither route is in `AGENT_ROUTES`, and a temporary password answers 403.
 */
export function registerAccountRoutes(
  app: Hono,
  deps: Dependencies,
  options: { vault: AiKeyVault; minClientVersion: string; apiVersion: string },
): void {
  const { pool } = deps;
  const api = orgRoutes(app, deps);
  const session = { access: "member", sessionOnly: true, noStore: true } as const;

  api.get("/api/me/profile", session, async ({ user }) => ({
    success: true,
    profile: await readProfile(pool, user.id),
  }));

  /** Name, phone and job title only: email and role are the ADMIN's (`PATCH /api/users/:id`). CAS on `users.version`. */
  api.patch("/api/me/profile", session, async ({ user, body, tx }) => {
    const { baseVersion, name, phone, jobTitle } = await body();
    if (!isVersion(baseVersion)) refuse(400, "baseVersion requerido");
    const fields = validateAccountFields({ name, phone, jobTitle });
    if (!fields.ok) return refuse(400, fields.error, { code: ACCOUNT_ERROR_CODES.invalidAccountFields });
    const profile = await tx(async (db) => {
      const current = await readProfile(db, user.id, "FOR UPDATE");
      if (current.version !== baseVersion)
        refuse(409, "Tu cuenta cambió en otro lugar; revisa los datos actuales.", {
          code: ACCOUNT_ERROR_CODES.versionConflict,
          current,
        });
      const next = { ...current, ...definedFields(fields.value) };
      await db.query(
        "UPDATE users SET name=$1,phone=$2,job_title=$3,version=version+1,updated_at=clock_timestamp() WHERE id=$4",
        [next.name, next.phone, next.jobTitle, user.id],
      );
      return readProfile(db, user.id);
    });
    return { success: true, profile };
  });

  /** What a new installation downloads right after its mandatory first sign-in, in one request. */
  api.get("/api/bootstrap", session, async ({ c, user }): Promise<BootstrapResponse> => {
    const organization = (await one(pool, "SELECT * FROM organizations WHERE id=$1", [user.organizationId]))!;
    const { id, name, email, role, organizationId, organizationName, mustChangePassword, permissions } = user;
    return {
      success: true,
      user: { id, name, email, role, organizationId, organizationName, mustChangePassword, permissions },
      organization: { id: organization.id, name: organization.name },
      account: await readProfile(pool, user.id),
      // `version` and `profile` as `GET /api/organization/profile` returns them.
      companyProfile: companyProfile(organization),
      featurePolicy: featurePolicy(c, organization),
      aiKeys: { status: await organizationAiKeysStatus(pool, options.vault, user) },
      minClientVersion: options.minClientVersion,
      apiVersion: options.apiVersion,
      serverTime: new Date().toISOString(),
    };
  });
}

/** Only what the request asked to change: an absent field keeps its value, `null` clears it. */
export const definedFields = <T extends object>(fields: T) =>
  Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) as Partial<T>;
