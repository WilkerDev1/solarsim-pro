import "dotenv/config";
import { serve } from "@hono/node-server";
import { createApp } from "./app.js";
import { readConfig } from "./config.js";
import { createDatabase, initDatabase } from "./db.js";
import { assertPrimaryOrganization } from "./operations/primaryOrganization.js";
const config = readConfig();
const pool = createDatabase(config.database);
try {
  await initDatabase(pool);
  // No primary marked (unless explicitly allowed) or a mismatch stops the API instead of serving nobody or another one.
  await assertPrimaryOrganization(pool, {
    expected: config.primaryOrganizationId,
    allowUnconfigured: config.allowUnconfiguredPrimary,
  });
  const server = serve({
    fetch: createApp({
      pool,
      jwtSecret: config.jwtSecret,
      aiKeyEncryptionSecret: config.aiKeyEncryptionSecret,
      minClientVersion: config.minClientVersion,
      agentAccess: config.agentAccess,
      clientIp: config.clientIp,
      refreshWindowDays: config.refreshWindowDays,
    }).fetch,
    port: config.port,
    hostname: "0.0.0.0",
  });
  const shutdown = () =>
    server.close(() => {
      void pool.end().finally(() => process.exit(0));
    });
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
} catch (error) {
  console.error(
    "Sync API startup failed:",
    error instanceof Error ? error.message : "Unknown error",
  );
  await pool.end();
  process.exitCode = 1;
}
