import type { Hono } from "hono";
import type { PoolClient } from "pg";
import type { Dependencies } from "../dependencies.js";
import { isVersion, orgRoutes, refuse, type OrgRequest } from "../http/orgRoute.js";
import { normalizeRole, storedOverrides } from "../membership.js";
import { generateTemporaryPassword, hashPassword, KEEP_OWN_PASSWORD_DATE } from "../passwords.js";
import { iso, many, one, type Db, type Row } from "../sql.js";
import { definedFields } from "./account.js";
import { revokeUserGrants } from "./agentAccess/tokens.js";
import {
  effectivePermissions,
  isAdminRole,
  validateModuleOverrides,
  type ModuleOverrides,
} from "../../../shared/permissions.js";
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
 *
 * Module permissions (migration 019): `users.module_permissions` holds the ADMIN's exceptions over the role's defaults,
 * sparse. Changing the role or the exceptions raises `users.version` but not `auth_version`: every request reads both
 * from the database again (sessions and agent tokens follow at once), so nobody is signed out for it.
 */
const roster = "SELECT u.* FROM users u WHERE u.organization_id=$1";

/** `GET /api/users` entry; `is_active`/`created_at` stay for the 2.17.1 client. */
export function teamAccount(row: Row): TeamAccount & { is_active: boolean; created_at: string } {
  const { is_active: isActive, must_change_password: mustChangePassword } = row;
  const passwordChangedAt = iso(row.password_changed_at);
  const createdAt = iso(row.created_at)!;
  const role = normalizeRole(row.role);
  const permissionOverrides = storedOverrides(row.module_permissions);
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    role,
    permissions: effectivePermissions({ role, overrides: permissionOverrides }),
    permissionOverrides,
    isActive,
    status: accountStatus({ isActive, mustChangePassword, passwordChangedAt }),
    organizationId: row.organization_id,
    createdAt,
    canEditIdentity: true,
    version: row.version,
    mustChangePassword,
    passwordChangedAt,
    lastLoginAt: iso(row.last_login_at),
    lastSeenAt: iso(row.last_seen_at),
    phone: row.phone,
    jobTitle: row.job_title,
    is_active: isActive,
    created_at: createdAt,
  };
}

const invalid = (error: string): never => refuse(400, error, { code: ACCOUNT_ERROR_CODES.invalidAccountFields });
const accountFields = ({ name, email, phone, jobTitle }: Row) => {
  const fields = validateAccountFields({ name, email, phone, jobTitle });
  return fields.ok ? fields.value : invalid(fields.error);
};

/**
 * The exceptions to store for an account of `role`: `permissionOverrides` of the body when sent (validated, entries equal
 * to the role dropped), else `kept` (the stored ones; `{}` when the role changes). 400 with the reason when invalid.
 */
function moduleOverrides(role: AccountRole, sent: unknown, kept: ModuleOverrides): ModuleOverrides {
  if (sent === undefined) return kept;
  const checked = validateModuleOverrides(role, sent);
  return checked.ok ? checked.value : invalid(checked.error);
}

const emailTaken = (): never =>
  refuse(409, "Ese correo ya pertenece a otra cuenta del equipo.", { code: ACCOUNT_ERROR_CODES.emailTaken });
/** 409 with a stable code when another account already uses the email. */
async function requireFreeEmail(db: Db, email: string, organizationId: string, exceptId: string | null = null) {
  const sql = "SELECT organization_id FROM users WHERE email=$1 AND id IS DISTINCT FROM $2";
  const owner = await one(db, sql, [email, exceptId]);
  if (!owner) return;
  if (owner.organization_id === organizationId) emailTaken();
  refuse(409, "Ese correo ya tiene una cuenta. Pide a quien opera el servidor que la traslade a Electsun.", {
    code: ACCOUNT_ERROR_CODES.emailInRetiredOrganization,
  });
}

/** The organization always keeps another active ADMIN. */
async function requireAnotherAdmin(db: PoolClient, current: Row, next: { isActive: boolean; role: AccountRole }) {
  const wasAdmin = current.is_active && isAdminRole(normalizeRole(current.role));
  if (!wasAdmin || (next.isActive && isAdminRole(next.role))) return;
  const others = await many(db, `${roster} AND u.id<>$2 AND u.is_active`, [current.organization_id, current.id]);
  if (!others.some((r) => isAdminRole(normalizeRole(r.role))))
    refuse(409, "La organización debe conservar un administrador activo", { code: ACCOUNT_ERROR_CODES.lastAdmin });
}

const readAccount = async (db: PoolClient, id: string) =>
  teamAccount((await one(db, "SELECT * FROM users WHERE id=$1", [id]))!);

export function registerUsersRoutes(app: Hono, deps: Dependencies): void {
  const api = orgRoutes(app, deps);
  const adminTo = (action: string) => ({ access: "admin" as const, denied: `Solo ADMIN puede ${action}` });
  const lostAdmin = { denied: "La cuenta ya no tiene permisos ADMIN" };

  /** One account mutation: ADMIN lock, row lock, CAS and then `change`, all in one transaction. */
  const changeAccount = <T>(
    { user, id, tx }: OrgRequest,
    baseVersion: number,
    change: (db: PoolClient, current: Row) => Promise<T>,
  ) =>
    tx(async (db) => {
      const current = await one(db, `${roster} AND u.id=$2 FOR UPDATE`, [user.organizationId, id]);
      if (!current) return refuse(404, "Miembro no encontrado");
      if (current.version !== baseVersion)
        refuse(409, "La cuenta cambió mientras la editabas; revisa los datos actuales.", {
          code: ACCOUNT_ERROR_CODES.versionConflict,
          current: teamAccount(current),
        });
      await change(db, current);
      return readAccount(db, id);
    }, lostAdmin);

  api.get("/api/users", adminTo("consultar los miembros"), async ({ user }) => {
    const rows = await many(deps.pool, `${roster} ORDER BY u.created_at`, [user.organizationId]);
    return { success: true, users: rows.map(teamAccount) };
  });

  /** The server picks the temporary password and returns it once (`no-store`); the account must replace it. */
  api.post("/api/users", adminTo("crear usuarios"), async ({ c, user: actor, body, tx }) => {
    const data = await body();
    // 2.17.1 sends a password chosen by the ADMIN: it never learns the temporary one, so it must update first.
    if (data.password !== undefined) refuse(400, CLIENT_UPDATE_REQUIRED_BODY);
    if (data.name === undefined || data.email === undefined) invalid("Nombre y correo requeridos.");
    const { name, email, phone = null, jobTitle = null } = accountFields(data);
    const role = parseAccountRole(data.role ?? "EDITOR");
    if (!role) return invalid("Rol inválido.");
    const overrides = moduleOverrides(role, data.permissionOverrides, {});
    const temporaryPassword = generateTemporaryPassword();
    const passwordHash = await hashPassword(temporaryPassword);
    const id = "usr-" + crypto.randomUUID();
    const user = await tx(async (db) => {
      await requireFreeEmail(db, email!, actor.organizationId);
      await db.query(
        `INSERT INTO users(id,organization_id,name,email,password_hash,role,is_active,must_change_password,phone,job_title,
           module_permissions)
         VALUES($1,$2,$3,$4,$5,$6,TRUE,TRUE,$7,$8,$9)`,
        [id, actor.organizationId, name, email, passwordHash, role, phone, jobTitle, JSON.stringify(overrides)],
      );
      return readAccount(db, id);
    }, lostAdmin).catch(async (error: any) => {
      if (error.code !== "23505") throw error;
      // A concurrent creation took the email between the check and the insert.
      await requireFreeEmail(deps.pool, email!, actor.organizationId);
      return emailTaken();
    });
    c.header("Cache-Control", "no-store");
    return { success: true, user, temporaryPassword };
  });

  api.patch("/api/users/:id", adminTo("editar miembros"), async (request) => {
    const { user: actor, id } = request;
    const data = await request.body();
    // 2.17.1 sends neither `baseVersion` nor a server-made password: refuse it with a readable message.
    if (!isVersion(data.baseVersion) || data.password !== undefined) refuse(400, CLIENT_UPDATE_REQUIRED_BODY);
    const fields = accountFields(data);
    const parsedRole = data.role === undefined ? undefined : parseAccountRole(data.role);
    const role = parsedRole === null ? invalid("Rol inválido.") : parsedRole;
    if (data.isActive !== undefined && typeof data.isActive !== "boolean") invalid("Estado inválido.");
    if (id === actor.id && data.isActive === false)
      refuse(400, "No puedes suspender tu propia cuenta.", { code: ACCOUNT_ERROR_CODES.selfSuspendForbidden });
    const user = await changeAccount(request, data.baseVersion, async (db, current) => {
      const saved = teamAccount(current);
      const next = { ...saved, ...definedFields({ ...fields, role, isActive: data.isActive }) };
      // A new role starts from its own defaults unless the same request sets the exceptions.
      const kept = next.role === saved.role ? saved.permissionOverrides! : {};
      const overrides = moduleOverrides(next.role, data.permissionOverrides, kept);
      await requireAnotherAdmin(db, current, next as TeamAccount);
      if (next.email !== current.email) await requireFreeEmail(db, next.email!, actor.organizationId, id);
      // Suspending stops every session and agent of the account at once; reactivating needs a new sign-in.
      const suspends = current.is_active && !next.isActive;
      await db.query(
        `UPDATE users SET name=$1,email=$2,phone=$3,job_title=$4,role=$5,is_active=$6,
         auth_version=auth_version+$7,module_permissions=$9,version=version+1,updated_at=clock_timestamp() WHERE id=$8`,
        [
          ...[next.name, next.email, next.phone, next.jobTitle, next.role, next.isActive, suspends ? 1 : 0, id],
          JSON.stringify(overrides),
        ],
      );
      if (suspends) await revokeUserGrants(db, id);
    });
    return { success: true, user };
  });

  /** A new temporary password, shown once (`no-store`): every session and agent of the account stops. */
  api.post("/api/users/:id/reset-password", adminTo("restablecer contraseñas"), async (request) => {
    const { c, user: actor, id } = request;
    const { baseVersion } = await request.body();
    if (!isVersion(baseVersion)) refuse(400, CLIENT_UPDATE_REQUIRED_BODY);
    if (id === actor.id)
      refuse(400, "Para cambiar tu propia contraseña usa «Mi cuenta».", {
        code: ACCOUNT_ERROR_CODES.selfResetForbidden,
      });
    const temporaryPassword = generateTemporaryPassword();
    const passwordHash = await hashPassword(temporaryPassword);
    const user = await changeAccount(request, baseVersion, async (db) => {
      // `password_changed_at` stays NULL only while the initial temporary password was never replaced
      // (`accountStatus`): an account older than migration 016 already had its own password.
      await db.query(
        `UPDATE users SET password_hash=$1,${KEEP_OWN_PASSWORD_DATE},must_change_password=TRUE,auth_version=auth_version+1,
         version=version+1,updated_at=clock_timestamp() WHERE id=$2`,
        [passwordHash, id],
      );
      await revokeUserGrants(db, id);
    });
    c.header("Cache-Control", "no-store");
    return { success: true, user, temporaryPassword };
  });

  /**
   * Removing access is suspending: the account is deactivated (identity and attribution stay), it stays in the list as
   * `suspended` and `PATCH isActive:true` reactivates it; `?baseVersion=` CAS.
   */
  api.delete("/api/users/:id", adminTo("retirar miembros"), async (request) => {
    const { c, user: actor, id } = request;
    const baseVersion = Number(c.req.query("baseVersion"));
    if (!isVersion(baseVersion)) refuse(400, CLIENT_UPDATE_REQUIRED_BODY);
    if (id === actor.id)
      refuse(400, "No puedes retirar tu propio acceso", { code: ACCOUNT_ERROR_CODES.selfSuspendForbidden });
    const user = await changeAccount(request, baseVersion, async (db, current) => {
      await requireAnotherAdmin(db, current, { isActive: false, role: normalizeRole(current.role) });
      await db.query(
        "UPDATE users SET is_active=FALSE,auth_version=auth_version+$1,version=version+1,updated_at=clock_timestamp() WHERE id=$2",
        [current.is_active ? 1 : 0, id],
      );
      await revokeUserGrants(db, id);
    });
    return { success: true, deletedId: id, user };
  });
}
