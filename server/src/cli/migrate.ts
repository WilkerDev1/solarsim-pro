/**
 * Applies the pending migrations without starting the API (operations; docs/INFRASTRUCTURE_ARCHITECTURE.md):
 *   node dist/server/src/cli/migrate.js
 * Same additive, locked migrations the API runs at startup. Reads DB_*; prints `{"migrations":[…]}`.
 */
import "dotenv/config";
import { readDatabaseConfig } from "../config.js";
import { createDatabase, initDatabase } from "../db.js";

const pool = createDatabase(readDatabaseConfig());
try {
  await initDatabase(pool);
  const { rows } = await pool.query<{ version: number }>(
    "SELECT version FROM schema_migrations ORDER BY version",
  );
  console.log(JSON.stringify({ migrations: rows.map((row) => row.version) }));
} catch (error) {
  console.error(
    "migrate failed:",
    error instanceof Error ? error.message : "Unknown error",
  );
  process.exitCode = 1;
} finally {
  await pool.end();
}
