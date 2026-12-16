import type { PoolClient } from "pg";
/**
 * Additive: suppliers share the clients directory (docs/CLIENTS.md).
 *
 * - `clients.role`: `cliente` (every existing row), `proveedor` or `ambos`.
 * - `clients.logo`: '' or an `asset:sha256:` reference to `document_assets` (migration 009); the API never stores the
 *   image inline here.
 *
 * Neither column changes `version` nor `updated_at`: what an older client reads is unchanged. An API older than 017
 * ignores them; an older client's PUT (without the keys) keeps them (`server/src/modules/clients.ts`).
 */
export async function clientRoleAndLogo(client: PoolClient): Promise<void> {
  await client.query(`
    ALTER TABLE clients ADD COLUMN IF NOT EXISTS role VARCHAR(16) NOT NULL DEFAULT 'cliente';
    ALTER TABLE clients ADD COLUMN IF NOT EXISTS logo TEXT NOT NULL DEFAULT '';
    ALTER TABLE clients DROP CONSTRAINT IF EXISTS clients_role_check;
    ALTER TABLE clients ADD CONSTRAINT clients_role_check CHECK (role IN ('cliente','proveedor','ambos'));
  `);
}
