import { readObjectBody } from "../request.js";
import type { Context, Hono } from "hono";
import type { PoolClient } from "pg";
import type { AuthUser, Dependencies } from "../dependencies.js";
import { normalizeRole, lockOrganizationAdmin } from "../membership.js";
import {
  generateTemporaryPassword,
  hashPassword,
  KEEP_OWN_PASSWORD_DATE,
} from "../passwords.js";
import { revokeUserGrants } from "./agentAccess/tokens.js";
import { canAdminister, isAdminRole } from "../../../shared/permissions.js";
import {
  ACCOUNT_ERROR_CODES,
  accountStatus,
  CLIENT_UPDATE_REQUIRED_BODY,
  parseAccountRole,
  validateAccountFields,
  type AccountRole,
  type TeamAccount,
} from "../../../shared/accounts.js";

/**
 * The team of the single company (Solo Electsun): accounts whose own organization is the primary one. Every mutation
 * runs in a transaction behind `lockOrganizationAdmin` (the caller's ADMIN role, read again from the database), takes
 * the account row `FOR UPDATE` and compares `users.version` with `baseVersion` (409 `version_conflict` with `current`).
 */
const ACCOUNT_COLUMNS = `u.id,u.name,u.email,u.organization_id,u.created_at,u.role,u.is_active,u.version,
  u.must_change_password,u.last_login_at,u.last_seen_at,u.phone,u.job_title,
  u.password_changed_at`;
const roster = `SELECT ${ACCOUNT_COLUMNS} FROM users u WHERE u.organization_id=$1`;

const iso = (value: Date | null) => (value ? value.toISOString() : null);
/** `GET /api/users` entry; `is_active`/`created_at` stay for the 2.17.1 client. */
export function teamAccount(row: any): TeamAccount & {
  is_active: boolean;
  created_at: string;
} {
  const passwordChangedAt = iso(row.password_changed_at);
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    role: normalizeRole(row.role),
    isActive: row.is_active,
    status: accountStatus({
      isActive: row.is_active,
      mustChangePassword: row.must_change_password,
      passwordChangedAt,
    }),
    organizationId: row.organization_id,
    createdAt: iso(row.created_at)!,
    canEditIdentity: true,
    version: row.version,
    mustChangePassword: row.must_change_password,
    passwordChangedAt,
    lastLoginAt: iso(row.last_login_at),
    lastSeenAt: iso(row.last_seen_at),
    phone: row.phone,
    jobTitle: row.job_title,
    is_active: row.is_active,
    created_at: iso(row.created_at)!,
  };
}

const forbidden = (c: Context, action: string) =>
  c.json({ error: `Solo ADMIN puede ${action}` }, 403);
const invalid = (c: Context, error: string) =>
  c.json({ error, code: ACCOUNT_ERROR_CODES.invalidAccountFields }, 400);
const isVersion = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 1;

/** Who already uses an email: 409 with a stable code, or null when it is free. */
async function emailConflict(
  db: PoolClient,
  email: string,
  organizationId: string,
  exceptId?: string,
) {
  const owner = (
    await db.query(
      "SELECT organization_id FROM users WHERE email=$1 AND id IS DISTINCT FROM $2",
      [email, exceptId ?? null],
    )
  ).rows[0];
  if (!owner) return null;
  return owner.organization_id === organizationId
    ? {
        error: "Ese correo ya pertenece a otra cuenta del equipo.",
        code: ACCOUNT_ERROR_CODES.emailTaken,
      }
    : {
        error:
          "Ese correo ya tiene una cuenta. Pide a quien opera el servidor que la traslade a Electsun.",
        code: ACCOUNT_ERROR_CODES.emailInRetiredOrganization,
      };
}

/** True when the change leaves no other active ADMIN in the organization. */
async function losesLastAdmin(
  db: PoolClient,
  current: any,
  next: { isActive: boolean; role: AccountRole },
) {
  if (
    !current.is_active ||
    !isAdminRole(normalizeRole(current.role)) ||
    (next.isActive && isAdminRole(next.role))
  )
    return false;
  const others = (
    await db.query(roster + " AND u.id<>$2 AND u.is_active", [
      current.organization_id,
      current.id,
    ])
  ).rows.filter((r) => isAdminRole(normalizeRole(r.role)));
  return others.length === 0;
}
const LAST_ADMIN = {
  error: "La organización debe conservar un administrador activo",
  code: ACCOUNT_ERROR_CODES.lastAdmin,
};

type Outcome =
  | { status: 200; body: Record<string, unknown>; noStore?: boolean }
  | { status: 400 | 401 | 403 | 404 | 409; body: Record<string, unknown> };

/**
 * One account mutation: ADMIN lock, row lock, CAS and then `change`, all in one transaction. `change` may refuse with
 * an outcome (rolled back) or return the committed one.
 */
async function mutateAccount(
  pool: Dependencies["pool"],
  actor: AuthUser,
  accountId: string,
  baseVersion: number,
  change: (client: PoolClient, current: any) => Promise<Outcome>,
): Promise<Outcome> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const denied = await lockOrganizationAdmin(client, actor);
    if (denied) {
      await client.query("ROLLBACK");
      return {
        status: denied,
        body: { error: "La cuenta ya no tiene permisos ADMIN" },
      };
    }
    await client.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [
      accountId,
    ]);
    const current = (
      await client.query(roster + " AND u.id=$2", [
        actor.organizationId,
        accountId,
      ])
    ).rows[0];
    if (!current) {
      await client.query("ROLLBACK");
      return { status: 404, body: { error: "Miembro no encontrado" } };
    }
    if (current.version !== baseVersion) {
      await client.query("ROLLBACK");
      return {
        status: 409,
        body: {
          error:
            "La cuenta cambió mientras la editabas; revisa los datos actuales.",
          code: ACCOUNT_ERROR_CODES.versionConflict,
          current: teamAccount(current),
        },
      };
    }
    const outcome = await change(client, current);
    await client.query(outcome.status === 200 ? "COMMIT" : "ROLLBACK");
    return outcome;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
const respond = (c: Context, outcome: Outcome) => {
  if (outcome.status === 200 && outcome.noStore)
    c.header("Cache-Control", "no-store");
  return c.json(outcome.body, outcome.status);
};
const updated = async (client: PoolClient, id: string) =>
  teamAccount(
    (
      await client.query(
        `SELECT ${ACCOUNT_COLUMNS} FROM users u WHERE u.id=$1`,
        [id],
      )
    ).rows[0],
  );

export function registerUsersRoutes(
  app: Hono,
  { pool, authenticate }: Dependencies,
): void {
  const admin = async (c: Context) => {
    const actor = await authenticate(c);
    return { actor, allowed: !!actor && canAdminister(actor) };
  };

  app.get("/api/users", async (c) => {
    const { actor, allowed } = await admin(c);
    if (!actor) return c.json({ error: "No autorizado" }, 401);
    if (!allowed) return forbidden(c, "consultar los miembros");
    const result = await pool.query(roster + " ORDER BY u.created_at", [
      actor.organizationId,
    ]);
    return c.json({ success: true, users: result.rows.map(teamAccount) });
  });

  /** The server picks the temporary password and returns it once (`no-store`); the account must replace it. */
  app.post("/api/users", async (c) => {
    const { actor, allowed } = await admin(c);
    if (!actor) return c.json({ error: "No autorizado" }, 401);
    if (!allowed) return forbidden(c, "crear usuarios");
    const body = await readObjectBody(c);
    // 2.17.1 sends a password chosen by the ADMIN: it never learns the temporary one, so it must update first.
    if (body.password !== undefined)
      return c.json(CLIENT_UPDATE_REQUIRED_BODY, 400);
    if (body.name === undefined || body.email === undefined)
      return invalid(c, "Nombre y correo requeridos.");
    const fields = validateAccountFields({
      name: body.name,
      email: body.email,
      phone: body.phone,
      jobTitle: body.jobTitle,
    });
    if (!fields.ok) return invalid(c, fields.error);
    const role = parseAccountRole(body.role ?? "EDITOR");
    if (!role) return invalid(c, "Rol inválido.");
    const temporaryPassword = generateTemporaryPassword();
    const passwordHash = await hashPassword(temporaryPassword);
    const id = "usr-" + crypto.randomUUID();
    const { name, email, phone = null, jobTitle = null } = fields.value;
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const denied = await lockOrganizationAdmin(client, actor);
      if (denied) {
        await client.query("ROLLBACK");
        return c.json(
          { error: "La cuenta ya no tiene permisos ADMIN" },
          denied,
        );
      }
      const conflict = await emailConflict(
        client,
        email!,
        actor.organizationId,
      );
      if (conflict) {
        await client.query("ROLLBACK");
        return c.json(conflict, 409);
      }
      await client.query(
        `INSERT INTO users(id,organization_id,name,email,password_hash,role,is_active,must_change_password,phone,job_title)
         VALUES($1,$2,$3,$4,$5,$6,TRUE,TRUE,$7,$8)`,
        [
          id,
          actor.organizationId,
          name,
          email,
          passwordHash,
          role,
          phone,
          jobTitle,
        ],
      );
      const user = await updated(client, id);
      await client.query("COMMIT");
      c.header("Cache-Control", "no-store");
      return c.json({ success: true, user, temporaryPassword });
    } catch (error: any) {
      await client.query("ROLLBACK");
      // A concurrent creation took the email between the check and the insert.
      if (error.code === "23505") {
        return c.json(
          (await emailConflict(client, email!, actor.organizationId)) ?? {
            error: "Ese correo ya pertenece a otra cuenta del equipo.",
            code: ACCOUNT_ERROR_CODES.emailTaken,
          },
          409,
        );
      }
      throw error;
    } finally {
      client.release();
    }
  });

  app.patch("/api/users/:id", async (c) => {
    const { actor, allowed } = await admin(c);
    if (!actor) return c.json({ error: "No autorizado" }, 401);
    if (!allowed) return forbidden(c, "editar miembros");
    const body = await readObjectBody(c);
    // 2.17.1 sends neither `baseVersion` nor a server-made password: refuse it with a readable message.
    if (!isVersion(body.baseVersion) || body.password !== undefined)
      return c.json(CLIENT_UPDATE_REQUIRED_BODY, 400);
    const fields = validateAccountFields({
      name: body.name,
      email: body.email,
      phone: body.phone,
      jobTitle: body.jobTitle,
    });
    if (!fields.ok) return invalid(c, fields.error);
    const role =
      body.role === undefined ? undefined : parseAccountRole(body.role);
    if (role === null) return invalid(c, "Rol inválido.");
    if (body.isActive !== undefined && typeof body.isActive !== "boolean")
      return invalid(c, "Estado inválido.");
    const accountId = c.req.param("id");
    if (accountId === actor.id && body.isActive === false)
      return c.json(
        {
          error: "No puedes suspender tu propia cuenta.",
          code: ACCOUNT_ERROR_CODES.selfSuspendForbidden,
        },
        400,
      );
    const outcome = await mutateAccount(
      pool,
      actor,
      accountId,
      body.baseVersion,
      async (client, current) => {
        const next = {
          name: fields.value.name ?? current.name,
          email: fields.value.email ?? current.email,
          phone:
            fields.value.phone === undefined
              ? current.phone
              : fields.value.phone,
          jobTitle:
            fields.value.jobTitle === undefined
              ? current.job_title
              : fields.value.jobTitle,
          role: role ?? normalizeRole(current.role),
          isActive: (body.isActive as boolean | undefined) ?? current.is_active,
        };
        if (await losesLastAdmin(client, current, next))
          return { status: 409, body: LAST_ADMIN };
        if (next.email !== current.email) {
          const conflict = await emailConflict(
            client,
            next.email,
            actor.organizationId,
            current.id,
          );
          if (conflict) return { status: 409, body: conflict };
        }
        // Suspending stops every session and agent of the account at once; reactivating needs a new sign-in.
        const suspends = current.is_active && !next.isActive;
        await client.query(
          `UPDATE users SET name=$1,email=$2,phone=$3,job_title=$4,role=$5,is_active=$6,
           auth_version=auth_version+$7,version=version+1,updated_at=clock_timestamp() WHERE id=$8`,
          [
            next.name,
            next.email,
            next.phone,
            next.jobTitle,
            next.role,
            next.isActive,
            suspends ? 1 : 0,
            current.id,
          ],
        );
        if (suspends) await revokeUserGrants(client, current.id);
        return {
          status: 200,
          body: { success: true, user: await updated(client, current.id) },
        };
      },
    );
    return respond(c, outcome);
  });

  /** A new temporary password, shown once (`no-store`): every session and agent of the account stops. */
  app.post("/api/users/:id/reset-password", async (c) => {
    const { actor, allowed } = await admin(c);
    if (!actor) return c.json({ error: "No autorizado" }, 401);
    if (!allowed) return forbidden(c, "restablecer contraseñas");
    const body = await readObjectBody(c);
    if (!isVersion(body.baseVersion))
      return c.json(CLIENT_UPDATE_REQUIRED_BODY, 400);
    const accountId = c.req.param("id");
    if (accountId === actor.id)
      return c.json(
        {
          error: "Para cambiar tu propia contraseña usa «Mi cuenta».",
          code: ACCOUNT_ERROR_CODES.selfResetForbidden,
        },
        400,
      );
    const temporaryPassword = generateTemporaryPassword();
    const passwordHash = await hashPassword(temporaryPassword);
    const outcome = await mutateAccount(
      pool,
      actor,
      accountId,
      body.baseVersion,
      async (client, current) => {
        // `password_changed_at` stays NULL only while the initial temporary password was never replaced
        // (`accountStatus`): an account older than migration 016 already had its own password.
        await client.query(
          `UPDATE users SET password_hash=$1,${KEEP_OWN_PASSWORD_DATE},must_change_password=TRUE,auth_version=auth_version+1,
           version=version+1,updated_at=clock_timestamp() WHERE id=$2`,
          [passwordHash, current.id],
        );
        await revokeUserGrants(client, current.id);
        return {
          status: 200,
          noStore: true,
          body: {
            success: true,
            user: await updated(client, current.id),
            temporaryPassword,
          },
        };
      },
    );
    return respond(c, outcome);
  });

  /**
   * Removing access is suspending: the account is deactivated (identity and attribution stay), it stays in the list as
   * `suspended` and `PATCH isActive:true` reactivates it; `?baseVersion=` CAS.
   */
  app.delete("/api/users/:id", async (c) => {
    const { actor, allowed } = await admin(c);
    if (!actor) return c.json({ error: "No autorizado" }, 401);
    if (!allowed) return forbidden(c, "retirar miembros");
    const baseVersion = Number(c.req.query("baseVersion"));
    if (!c.req.query("baseVersion") || !isVersion(baseVersion))
      return c.json(CLIENT_UPDATE_REQUIRED_BODY, 400);
    const accountId = c.req.param("id");
    if (accountId === actor.id)
      return c.json(
        {
          error: "No puedes retirar tu propio acceso",
          code: ACCOUNT_ERROR_CODES.selfSuspendForbidden,
        },
        400,
      );
    const outcome = await mutateAccount(
      pool,
      actor,
      accountId,
      baseVersion,
      async (client, current) => {
        if (
          await losesLastAdmin(client, current, {
            isActive: false,
            role: normalizeRole(current.role),
          })
        )
          return { status: 409, body: LAST_ADMIN };
        await client.query(
          `UPDATE users SET is_active=FALSE,auth_version=auth_version+$1,version=version+1,
           updated_at=clock_timestamp() WHERE id=$2`,
          [current.is_active ? 1 : 0, current.id],
        );
        await revokeUserGrants(client, current.id);
        return {
          status: 200,
          body: {
            success: true,
            deletedId: current.id,
            user: await updated(client, current.id),
          },
        };
      },
    );
    return respond(c, outcome);
  });
}
