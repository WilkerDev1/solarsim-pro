import type { PoolClient } from "pg";
/**
 * Additive: the AI keys of providers other than Gemini, one row per organization and provider. Routes in
 * `server/src/modules/organizationAiKey.ts`.
 *
 * - Gemini stays in `organization_ai_keys` (014), untouched: an API rolled back to 2.16.0 keeps reading and writing it.
 * - Same rules as 014: encrypted, and removing a key keeps the row with `ciphertext` NULL and a higher `version`.
 * - Idempotent (`IF NOT EXISTS`); an API older than 015 ignores the table.
 */
export async function organizationProviderAiKeys(
  client: PoolClient,
): Promise<void> {
  await client.query(`
    CREATE TABLE IF NOT EXISTS organization_provider_ai_keys (
      organization_id VARCHAR(64) NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      provider VARCHAR(32) NOT NULL,
      ciphertext TEXT,
      version INTEGER NOT NULL DEFAULT 1,
      updated_by_id VARCHAR(64),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
      PRIMARY KEY (organization_id, provider)
    );
  `);
}
