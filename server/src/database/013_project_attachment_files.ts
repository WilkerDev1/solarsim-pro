import type { PoolClient } from "pg";
/**
 * Additive: links each manual annex of a proposal (`customization.attachedPdfs[].id`) to its PDF stored once in
 * `document_assets` (migration 009, uploaded with `POST /api/document-assets`). Routes in
 * `server/src/modules/projectAttachments.ts`.
 *
 * - Write once, immutable, never deleted (like 009): restored history versions and copies made by older clients keep
 *   resolving their annexes. A different file for the same annex is a 409, never an overwrite.
 * - Not part of the proposal document: `projects.version`, `updated_at` and `data_json` stay as they are, so no
 *   client sees a change or a false CAS conflict.
 * - No foreign key to `projects` (its rows can be hard-deleted from the trash; the link stays harmless). The asset
 *   foreign key keeps every link inside the organization that owns the bytes.
 * - Idempotent (`IF NOT EXISTS`): running it twice changes nothing.
 */
export async function projectAttachmentFiles(
  client: PoolClient,
): Promise<void> {
  await client.query(`
    CREATE TABLE IF NOT EXISTS project_attachment_files (
      organization_id VARCHAR(64) NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      project_id VARCHAR(128) NOT NULL,
      attachment_id VARCHAR(128) NOT NULL,
      sha256 CHAR(64) NOT NULL,
      file_name VARCHAR(255) NOT NULL,
      size_bytes INTEGER NOT NULL,
      page_count INTEGER,
      created_by_id VARCHAR(64),
      created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
      PRIMARY KEY (organization_id, project_id, attachment_id),
      FOREIGN KEY (organization_id, sha256) REFERENCES document_assets(organization_id, sha256)
    );
    CREATE INDEX IF NOT EXISTS project_attachment_files_att ON project_attachment_files (organization_id, attachment_id);
  `);
}
