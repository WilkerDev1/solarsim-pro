import type { Pool, PoolClient } from "pg";
import type { AuthUser } from "./dependencies.js";
import {
  effectivePermissions,
  isAdministrator,
  isWriterRole,
  parsePermissionRole,
  type ModuleOverrides,
} from "../../shared/permissions.js";
import type { AccountRole } from "../../shared/accounts.js";
import { allows, type RouteAccess } from "./http/access.js";
import { one } from "./sql.js";

/** Stored role as the API applies it: ADMIN, EDITOR, CATALOGO; anything else (VIEWER, unknown) is LECTOR. */
export function normalizeRole(role?: string): AccountRole {
  return parsePermissionRole(role) ?? "LECTOR";
}

/** `users.module_permissions` as stored (sparse overrides over the role's defaults, migration 019). */
export const storedOverrides = (value: unknown): ModuleOverrides =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as ModuleOverrides) : {};

/**
 * The account as it is now plus its stored overrides (agent tokens recompute their levels from them). Solo Electsun:
 * an account has access only through its own organization (`users.organization_id`), only while that organization is
 * the primary one (`organizations.is_primary`) and only while the account is active. Secondary memberships
 * (`organization_memberships`) no longer grant anything; their rows are kept.
 */
export async function readMembership(
  db: Pool | PoolClient,
  id: string,
  organizationId: string,
): Promise<{ user: AuthUser; overrides: ModuleOverrides } | null> {
  const row = await one(
    db,
    `SELECT u.id,u.name,u.email,u.auth_version,u.role,u.must_change_password,u.module_permissions,
       o.id AS organization_id,o.name AS org_name
     FROM users u JOIN organizations o ON o.id=u.organization_id
     WHERE u.id=$1 AND o.id=$2 AND o.is_primary AND u.is_active=TRUE`,
    [id, organizationId],
  );
  if (!row) return null;
  const role = normalizeRole(row.role);
  const overrides = storedOverrides(row.module_permissions);
  return {
    overrides,
    user: {
      id: row.id,
      name: row.name,
      email: row.email,
      role,
      organizationId: row.organization_id,
      organizationName: row.org_name,
      authVersion: row.auth_version,
      mustChangePassword: row.must_change_password === true,
      permissions: effectivePermissions({ role, overrides }),
    },
  };
}

/** The account as it is now (`readMembership`), with its effective module levels; null when it has no access. */
export async function resolveMembership(
  db: Pool | PoolClient,
  id: string,
  organizationId: string,
): Promise<AuthUser | null> {
  return (await readMembership(db, id, organizationId))?.user ?? null;
}

/** Whether nothing invalidated the session since (password change or reset, suspension). */
export const sameSession = (a: { authVersion?: number }, b: { authVersion?: number }) =>
  (a.authVersion ?? 0) === (b.authVersion ?? 0);

/**
 * The account as it is now, with its organization locked until commit; null when the session no longer counts. An
 * agent token keeps its grant: its levels are recomputed with the grant's scope (`read` turns every Editar into Ver).
 */
async function lockedMember(db: PoolClient, user: AuthUser, lockUser: boolean): Promise<AuthUser | null> {
  await db.query("SELECT id FROM organizations WHERE id=$1 FOR UPDATE", [user.organizationId]);
  if (lockUser) await db.query("SELECT id FROM users WHERE id=$1 FOR SHARE", [user.id]);
  const current = await readMembership(db, user.id, user.organizationId);
  if (!current || !sameSession(current.user, user)) return null;
  if (!user.agent) return current.user;
  return agentUser(current, user.agent);
}

/**
 * The account as an agent token acts: its levels with the grant's scope (`read` turns every Editar into Ver) and, for
 * a `read` grant of an ADMIN or EDITOR, the role LECTOR (older consumers read only the role). CATALOGO stays CATALOGO:
 * as LECTOR its role defaults would show proposals it cannot see.
 */
export function agentUser(
  { user, overrides }: { user: AuthUser; overrides: ModuleOverrides },
  agent: NonNullable<AuthUser["agent"]>,
): AuthUser {
  const permissions = effectivePermissions({ role: user.role, overrides, agentScope: agent.scope });
  const role = agent.scope === "read" && isWriterRole(user.role) ? "LECTOR" : user.role;
  return { ...user, role, permissions, agent };
}

/**
 * The account as it is now, read again and held until commit (`lockedMember`), when it still meets `access` (`admin`:
 * the organization's ADMIN); 401 when the session no longer counts, 403 when the account lost the access.
 */
export async function lockMember(
  db: PoolClient,
  user: AuthUser,
  access: RouteAccess = "member",
): Promise<AuthUser | 401 | 403> {
  // The ADMIN check holds the organization only (it already serializes every administrative change).
  const current = await lockedMember(db, user, access !== "admin");
  if (!current) return 401;
  return allows(current, access) ? current : 403;
}

export async function lockOrganizationAdmin(db: PoolClient, user: AuthUser): Promise<401 | 403 | null> {
  const current = await lockMember(db, user, "admin");
  return typeof current === "number" ? current : null;
}

/**
 * Revalidates after queues/locks that the session still counts and the account still meets `access` (read again from
 * the database, agent scope applied), and holds identity and membership until commit.
 */
export async function lockCurrentMembership(
  db: PoolClient,
  user: AuthUser,
  access: RouteAccess = "member",
): Promise<401 | 403 | null> {
  const current = await lockMember(db, user, access);
  return typeof current === "number" ? current : null;
}
