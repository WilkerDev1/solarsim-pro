import type { PoolClient } from "pg";
/**
 * Additive: the AI key of each organization, encrypted (`server/src/aiKeyVault.ts`, ADR 0014). Routes in
 * `server/src/modules/organizationAiKey.ts`.
 *
 * - A table of its own, not a column of `organizations`: nothing that reads the organization can return it by accident.
 * - Removing the key keeps the row with `ciphertext` NULL and a higher `version`: CAS stays monotonic and a client with
 *   the previous version cannot bring the key back.
 * - Idempotent (`IF NOT EXISTS`); an API older than 014 ignores the table.
 */
export async function organizationAiKeys(client: PoolClient): Promise<void> {
  await client.query(`
    CREATE TABLE IF NOT EXISTS organization_ai_keys (
      organization_id VARCHAR(64) PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
      ciphertext TEXT,
      version INTEGER NOT NULL DEFAULT 1,
      updated_by_id VARCHAR(64),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
    );
  `);
}
