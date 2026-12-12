import type { PoolClient } from "pg";
/**
 * Additive: account lifecycle for a single company (team accounts managed by an ADMIN).
 *
 * - `users`: `version` (CAS of account edits), `must_change_password`, `password_changed_at`, `last_login_at`,
 *   `last_seen_at`, `phone`, `job_title`. Signing in writes only `last_login_at`: never `version` nor `updated_at`.
 * - `organizations.is_primary` with a partial unique index: at most one primary organization. The migration chooses
 *   none (an explicit operation does).
 * - Fold: a user whose primary organization (`users.organization_id`) holds an INACTIVE membership row already has no
 *   access there (`resolveMembership`); `users.is_active` becomes FALSE so that code which stops reading memberships
 *   never reactivates them. Only `is_active` changes: no `updated_at`, `auth_version` or membership row is touched.
 * - Idempotent (`IF NOT EXISTS`, the fold only matches active users); an API older than 016 ignores the new columns.
 */
export async function accountLifecycle(client: PoolClient): Promise<void> {
  await client.query(`
    ALTER TABLE users ADD COLUMN IF NOT EXISTS version INTEGER NOT NULL DEFAULT 1;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN NOT NULL DEFAULT FALSE;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS password_changed_at TIMESTAMPTZ;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS last_login_at TIMESTAMPTZ;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS phone VARCHAR(64);
    ALTER TABLE users ADD COLUMN IF NOT EXISTS job_title VARCHAR(255);
    ALTER TABLE organizations ADD COLUMN IF NOT EXISTS is_primary BOOLEAN NOT NULL DEFAULT FALSE;
    CREATE UNIQUE INDEX IF NOT EXISTS organizations_single_primary ON organizations ((is_primary)) WHERE is_primary;
    UPDATE users u SET is_active=FALSE
      WHERE u.is_active IS TRUE
        AND EXISTS (
          SELECT 1 FROM organization_memberships m
          WHERE m.user_id=u.id AND m.organization_id=u.organization_id AND m.is_active=FALSE
        );
  `);
}
