import type { PoolClient } from "pg";
/**
 * Additive: the change history of every proposal (`shared/projectHistory.ts`, routes in `modules/projects.ts`).
 *
 * - One row per write that changes the content of a proposal, written in the same transaction as the write
 *   (`modules/projectHistory.ts`): who, when, the kind (`created`, `edited`, `restored`, `trashed`, `untrashed`,
 *   `commercial`, `baseline`), the field-by-field diff and, while it is among the latest `PROJECT_HISTORY_LIMITS.snapshots`
 *   of its proposal, the stored document after the change (`snapshot`, with `asset:sha256:` references, never images
 *   inline) so the proposal can go back to it. Older rows keep their diff and lose the snapshot.
 * - Outside the proposal document and the sync pull: `projects.version`, `updated_at` and `data_json` stay as they are,
 *   no client downloads it with `/api/sync/pull`. It is read page by page with `GET /api/projects/:id/history`.
 * - A hard delete of the proposal (trash purge) deletes its history (`ON DELETE CASCADE`).
 * - It replaces `project_version_history` (baseline), which stored a full copy before every write and was never shown:
 *   that table is no longer written nor read and stays as it is (an immutable record; it may be dropped later).
 * - Nothing is backfilled: the first change of an existing proposal records its previous state as `baseline`.
 * - Idempotent (`IF NOT EXISTS`). Recorded as migration 018 (017 is reserved by another change); the runner numbers by
 *   position, so 017 must be listed before it.
 */
export async function projectHistory(client: PoolClient): Promise<void> {
  await client.query(`
    CREATE TABLE IF NOT EXISTS project_history (
      seq BIGSERIAL PRIMARY KEY,
      id VARCHAR(64) NOT NULL UNIQUE,
      organization_id VARCHAR(64) NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      project_id VARCHAR(128) NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      version INTEGER NOT NULL,
      kind VARCHAR(16) NOT NULL
        CHECK (kind IN ('baseline','created','edited','restored','trashed','untrashed','commercial')),
      source VARCHAR(16) NOT NULL DEFAULT 'app' CHECK (source IN ('app','agent')),
      author_id VARCHAR(64),
      author_name VARCHAR(255) NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
      changes JSONB NOT NULL DEFAULT '[]'::jsonb,
      change_count INTEGER NOT NULL DEFAULT 0,
      restored_from JSONB,
      snapshot JSONB
    );
    CREATE INDEX IF NOT EXISTS project_history_project ON project_history (project_id, seq DESC);
  `);
}
