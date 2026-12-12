import type { Context } from "hono";
import type { Pool } from "pg";
import type { SessionUser } from "../../shared/accounts.js";
/** The account behind a request: the session user of the client contract, plus the agent grant if there is one. */
export interface AuthUser extends SessionUser {
  /** Present only for remote agent tokens (docs/MCP_REMOTE.md); a `read` grant arrives with role LECTOR. */
  agent?: { grantId: string; scope: "read" | "write" };
}
export interface Dependencies {
  pool: Pool;
  jwtSecret: string;
  /** REFRESH_WINDOW_DAYS: how long after its issue time a session can still be renewed, expired or not. */
  refreshWindowDays: number;
  authenticate: (c: Context) => Promise<AuthUser | null>;
}
