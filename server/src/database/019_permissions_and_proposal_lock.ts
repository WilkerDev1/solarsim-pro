import type { PoolClient } from "pg";
/**
 * Additive: module permissions per account and the proposal lock (ADR 0016, `shared/permissions.ts`,
 * `shared/projectLock.ts`).
 *
 * - `users.module_permissions`: the ADMIN's exceptions over the role's defaults (`ModuleOverrides`), sparse; `{}` = the
 *   role as it is. Always a JSON object (CHECK). The API validates it (`validateModuleOverrides`) and reads it with the
 *   role on every request (`resolveMembership`). No role constraint: the API normalizes unknown roles to LECTOR.
 * - `projects.locked_at`, `locked_by_id`, `locked_by_name`: who locked a proposal and when (only an ADMIN). Columns,
 *   not the document: the server is the only authority, a copy or a fork never inherits it and restoring the history
 *   does not touch it. The three are set or cleared together (CHECK).
 * - `project_history.kind` also accepts `locked` and `unlocked` (the lock writes its own entries).
 * - Nothing is backfilled and no proposal changes: `version`, `updated_at` and `data_json` stay as they are (an API
 *   older than 019 ignores the new columns and writes `{}`/NULL through their defaults).
 * - Idempotent (`IF NOT EXISTS`, constraints dropped and added again).
 */
export async function permissionsAndProposalLock(
  client: PoolClient,
): Promise<void> {
  await client.query(`
    ALTER TABLE users ADD COLUMN IF NOT EXISTS module_permissions JSONB NOT NULL DEFAULT '{}'::jsonb;
    ALTER TABLE users DROP CONSTRAINT IF EXISTS users_module_permissions_object;
    ALTER TABLE users ADD CONSTRAINT users_module_permissions_object
      CHECK (jsonb_typeof(module_permissions) = 'object');

    ALTER TABLE projects ADD COLUMN IF NOT EXISTS locked_at TIMESTAMPTZ;
    ALTER TABLE projects ADD COLUMN IF NOT EXISTS locked_by_id VARCHAR(64);
    ALTER TABLE projects ADD COLUMN IF NOT EXISTS locked_by_name VARCHAR(255);
    ALTER TABLE projects DROP CONSTRAINT IF EXISTS projects_lock_pair;
    ALTER TABLE projects ADD CONSTRAINT projects_lock_pair
      CHECK ((locked_at IS NULL) = (locked_by_id IS NULL) AND (locked_at IS NULL) = (locked_by_name IS NULL));

    ALTER TABLE project_history DROP CONSTRAINT IF EXISTS project_history_kind_check;
    ALTER TABLE project_history ADD CONSTRAINT project_history_kind_check
      CHECK (kind IN ('baseline','created','edited','restored','trashed','untrashed','commercial','locked','unlocked'));
  `);
}
