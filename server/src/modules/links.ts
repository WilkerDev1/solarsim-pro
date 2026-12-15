import type { PoolClient } from "pg";
import type { AuthUser } from "../dependencies.js";
import { many } from "../sql.js";

/**
 * Links of proposals and quotations to the client directory and the folders. An id the server does not know was created
 * offline and stays linkable until it is published; a known one must belong to the organization and be alive.
 */
export async function clientLinkIsValid(db: PoolClient, user: AuthUser, id: string): Promise<boolean> {
  const known = await many(db, "SELECT organization_id,deleted_at FROM clients WHERE id=$1", [id]);
  const own = known.find((row) => row.organization_id === user.organizationId);
  return !known.length || (!!own && !own.deleted_at);
}

/** Someone else's private folder is only accepted for a document that already sits in it (`unchanged`). */
export async function folderLinkIsValid(
  db: PoolClient,
  user: AuthUser,
  id: string,
  unchanged: boolean,
): Promise<boolean> {
  const sql = "SELECT organization_id,visibility,created_by_id,deleted_at FROM project_folders WHERE id=$1";
  const known = await many(db, sql, [id]);
  const own = known.find((row) => row.organization_id === user.organizationId);
  if (!known.length) return true;
  return !!own && !own.deleted_at && (own.visibility !== "private" || own.created_by_id === user.id || unchanged);
}
