/**
 * New installation (staging, development, smokes): primary organization and first ADMIN with a temporary password.
 *   node dist/server/src/cli/bootstrap.js --org-name <n> --admin-name <n> --admin-email <e> [--org-id <id>]
 *     [--admin-password-stdin]
 * Reads DB_* like the API, applies the migrations and prints JSON with the temporary password (shown once). With
 * --admin-password-stdin (staging, smokes) the password comes from standard input and is never printed.
 */
import "dotenv/config";
import { readDatabaseConfig } from "../config.js";
import { createDatabase } from "../db.js";
import { runBootstrapCli } from "../operations/bootstrap.js";

const pool = createDatabase(readDatabaseConfig());
try {
  process.exitCode = await runBootstrapCli(
    pool,
    process.argv.slice(2),
    (line) => console.log(line),
    async () => {
      const chunks: Buffer[] = [];
      for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
      return Buffer.concat(chunks).toString("utf8");
    },
  );
} catch (error) {
  console.error(
    "bootstrap failed:",
    error instanceof Error ? error.message : "Unknown error",
  );
  process.exitCode = 2;
} finally {
  await pool.end();
}
