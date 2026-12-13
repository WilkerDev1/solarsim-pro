import type { Pool, PoolClient } from "pg";
import type { AuthUser } from "./dependencies.js";
import { isAdminRole, isReaderRole } from "../../shared/permissions.js";
export function normalizeRole(role?: string): AuthUser["role"] {
  const value = String(role ?? "")
    .trim()
    .toUpperCase();
  return value === "ADMIN" ? "ADMIN" : value === "EDITOR" ? "EDITOR" : "LECTOR";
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
  const result = await db.query(
    `SELECT u.id,u.name,u.email,u.auth_version,u.role,u.must_change_password,
    o.id AS organization_id,o.name AS org_name
    FROM users u JOIN organizations o ON o.id=u.organization_id
    WHERE u.id=$1 AND o.id=$2 AND o.is_primary AND u.is_active=TRUE`,
    [id, organizationId],
  );
  const row = result.rows[0];
  return row
    ? {
        id: row.id,
        name: row.name,
        email: row.email,
        role: normalizeRole(row.role),
        organizationId: row.organization_id,
        organizationName: row.org_name,
        authVersion: row.auth_version,
        mustChangePassword: row.must_change_password === true,
      }
    : null;
}
export async function lockOrganizationAdmin(
  client: PoolClient,
  user: AuthUser,
) {
  await client.query("SELECT id FROM organizations WHERE id=$1 FOR UPDATE", [
    user.organizationId,
  ]);
  const actor = await resolveMembership(client, user.id, user.organizationId);
  if (!actor || (actor.authVersion ?? 0) !== (user.authVersion ?? 0))
    return 401;
  return isAdminRole(actor.role) ? null : 403;
}

/** Revalidate after queues/locks, and hold identity/membership permissions until commit. */
export async function lockCurrentMembership(
  client: PoolClient,
  user: AuthUser,
  write = true,
) {
  await client.query("SELECT id FROM organizations WHERE id=$1 FOR UPDATE", [
    user.organizationId,
  ]);
  await client.query("SELECT id FROM users WHERE id=$1 FOR SHARE", [user.id]);
  const current = await resolveMembership(client, user.id, user.organizationId);
  if (!current || (current.authVersion ?? 0) !== (user.authVersion ?? 0))
    return 401;
  return write && isReaderRole(current.role) ? 403 : null;
}
