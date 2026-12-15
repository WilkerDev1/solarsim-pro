import type { Pool, PoolClient } from "pg";
import type { AuthUser } from "./dependencies.js";
import { isAdminRole, isReaderRole } from "../../shared/permissions.js";
import { one } from "./sql.js";

export function normalizeRole(role?: string): AuthUser["role"] {
  const value = String(role ?? "")
    .trim()
    .toUpperCase();
  return value === "ADMIN" || value === "EDITOR" ? value : "LECTOR";
}

/**
 * Solo Electsun: an account has access only through its own organization (`users.organization_id`), only while that
 * organization is the primary one (`organizations.is_primary`) and only while the account is active. Secondary
 * memberships (`organization_memberships`) no longer grant anything; their rows are kept.
 */
export async function resolveMembership(
  db: Pool | PoolClient,
  id: string,
  organizationId: string,
): Promise<AuthUser | null> {
  const row = await one(
    db,
    `SELECT u.id,u.name,u.email,u.auth_version,u.role,u.must_change_password,o.id AS organization_id,o.name AS org_name
     FROM users u JOIN organizations o ON o.id=u.organization_id
     WHERE u.id=$1 AND o.id=$2 AND o.is_primary AND u.is_active=TRUE`,
    [id, organizationId],
  );
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    role: normalizeRole(row.role),
    organizationId: row.organization_id,
    organizationName: row.org_name,
    authVersion: row.auth_version,
    mustChangePassword: row.must_change_password === true,
  };
}

/** Whether nothing invalidated the session since (password change or reset, suspension). */
export const sameSession = (a: { authVersion?: number }, b: { authVersion?: number }) =>
  (a.authVersion ?? 0) === (b.authVersion ?? 0);

/** The account as it is now, with its organization locked until commit; null when the session no longer counts. */
async function lockedMember(db: PoolClient, user: AuthUser, lockUser: boolean): Promise<AuthUser | null> {
  await db.query("SELECT id FROM organizations WHERE id=$1 FOR UPDATE", [user.organizationId]);
  if (lockUser) await db.query("SELECT id FROM users WHERE id=$1 FOR SHARE", [user.id]);
  const current = await resolveMembership(db, user.id, user.organizationId);
  return current && sameSession(current, user) ? current : null;
}

export async function lockOrganizationAdmin(db: PoolClient, user: AuthUser): Promise<401 | 403 | null> {
  const current = await lockedMember(db, user, false);
  return !current ? 401 : isAdminRole(current.role) ? null : 403;
}

/** Revalidate after queues/locks, and hold identity/membership permissions until commit. */
export async function lockCurrentMembership(db: PoolClient, user: AuthUser, write = true): Promise<401 | 403 | null> {
  const current = await lockedMember(db, user, true);
  return !current ? 401 : write && isReaderRole(current.role) ? 403 : null;
}
