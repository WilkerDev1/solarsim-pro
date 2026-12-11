import type { Context } from "hono";
import type { Pool } from "pg";
export interface AuthUser {
  id: string;
  name: string;
  email: string;
  role: "ADMIN" | "EDITOR" | "LECTOR";
  organizationId: string;
  organizationName?: string;
  authVersion?: number;
  /** Temporary password pending (`users.must_change_password`): only `PASSWORD_CHANGE_ALLOWED_PATHS` answer. */
  mustChangePassword?: boolean;
  /** Present only for remote agent tokens (docs/MCP_REMOTE.md); a `read` grant arrives with role LECTOR. */
  agent?: { grantId: string; scope: "read" | "write" };
}
export interface Dependencies {
  pool: Pool;
  jwtSecret: string;
  /** REFRESH_WINDOW_DAYS: how long after its issue time an expired session can still be renewed. */
  refreshWindowDays: number;
  authenticate: (c: Context) => Promise<AuthUser | null>;
}
