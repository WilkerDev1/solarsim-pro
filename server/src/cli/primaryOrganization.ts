/**
 * Marks the primary organization (operations; docs/INFRASTRUCTURE_ARCHITECTURE.md):
 *   node dist/server/src/cli/primaryOrganization.js --org <id> [--dry-run] [--adopt]
 * Moves one existing account of a retired organization into the primary one:
 *   node dist/server/src/cli/primaryOrganization.js --adopt-email <correo> [--role ADMIN|EDITOR|LECTOR] [--require-password-change] [--reactivate] [--dry-run]
 * Reads DB_* like the API. Prints JSON; exit 1 on an operator error or a refused transfer, also with --dry-run (nothing written).
 */
import "dotenv/config";
import { readDatabaseConfig } from "../config.js";
import { createDatabase } from "../db.js";
import { runPrimaryOrganizationCli } from "../operations/primaryOrganization.js";

const pool = createDatabase(readDatabaseConfig());
try {
  process.exitCode = await runPrimaryOrganizationCli(
    pool,
    process.argv.slice(2),
    (line) => console.log(line),
  );
} catch (error) {
  console.error(
    "primaryOrganization failed:",
    error instanceof Error ? error.message : "Unknown error",
  );
  process.exitCode = 2;
} finally {
  await pool.end();
}
