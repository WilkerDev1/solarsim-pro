import jwt from "jsonwebtoken";
import type { Context } from "hono";
import type { Pool } from "pg";
import type { AuthUser } from "./dependencies.js";
import { resolveMembership } from "./membership.js";
import { agentUserFor, isAgentBearer } from "./modules/agentAccess/routes.js";
import { DEFAULT_REFRESH_WINDOW_DAYS } from "./config.js";
import {
  ACCOUNT_ERROR_CODES,
  LAST_SEEN_THROTTLE_MS,
  PASSWORD_CHANGE_ALLOWED_PATHS,
} from "../../shared/accounts.js";
export { normalizeRole } from "./membership.js";

/**
 * Thrown by `authenticate` for an account with a temporary password outside `PASSWORD_CHANGE_ALLOWED_PATHS`; the app's
 * error handler answers 403 `password_change_required`, whatever the route would do with a missing session.
 */
export class PasswordChangeRequiredError extends Error {
  constructor() {
    super("password_change_required");
    this.name = "PasswordChangeRequiredError";
  }
}

const REFRESH_PATH = "/api/auth/refresh";
/** Routes that answer a new token to a token alone: none renews a session issued before the window. */
const RENEWAL_PATHS = new Set<string>([
  "/api/auth/me",
  REFRESH_PATH,
  "/api/auth/switch-organization",
]);
const allowedWithTemporaryPassword = new Set<string>(
  PASSWORD_CHANGE_ALLOWED_PATHS,
);

/** Tolerated clock skew for a token whose signed `iat` is ahead of this server. */
const ISSUED_AT_SKEW_SECONDS = 300;

type SessionToken =
  | { payload: jwt.JwtPayload; reason?: undefined }
  /** `expired`: valid signature, issued before the renewal window. `invalid`: anything else. */
  | { payload: null; reason: "expired" | "invalid" };
const INVALID_TOKEN: SessionToken = { payload: null, reason: "invalid" };

/**
 * Signed session claims of a desktop bearer, or why there are none. Renewing (`RENEWAL_PATHS`) needs a token issued
 * within `refreshWindowDays`, whether or not it has expired: the window may be shorter than the token life. An expired
 * token only counts on `/api/auth/refresh`: expired access never authorizes anything else.
 */
function verifySessionToken(
  c: Context,
  secret: string,
  refreshWindowDays: number,
): SessionToken {
  const header = c.req.header("Authorization");
  if (!header?.startsWith("Bearer ") || isAgentBearer(header))
    return INVALID_TOKEN;
  const token = header.slice(7);
  let payload: string | jwt.JwtPayload;
  let expired = false;
  try {
    payload = jwt.verify(token, secret, { algorithms: ["HS256"] });
  } catch (error) {
    if (!(error instanceof jwt.TokenExpiredError)) return INVALID_TOKEN;
    try {
      payload = jwt.verify(token, secret, {
        algorithms: ["HS256"],
        ignoreExpiration: true,
      });
    } catch {
      return INVALID_TOKEN;
    }
    expired = true;
  }
  if (
    typeof payload === "string" ||
    typeof payload.id !== "string" ||
    typeof payload.organizationId !== "string"
  )
    return INVALID_TOKEN;
  if (expired || RENEWAL_PATHS.has(c.req.path)) {
    if (!payload.iat) return INVALID_TOKEN;
    const age = Date.now() / 1000 - payload.iat;
    // Issued in the future beyond clock skew (clock set back after issuing): it would stretch the window.
    if (age < -ISSUED_AT_SKEW_SECONDS) return INVALID_TOKEN;
    if (age > refreshWindowDays * 86400)
      return { payload: null, reason: "expired" };
  }
  // Still renewable, but only by the refresh route.
  if (expired && c.req.path !== REFRESH_PATH) return INVALID_TOKEN;
  return { payload };
}

export function createAuthenticator(
  pool: Pool,
  secret: string,
  refreshWindowDays: number = DEFAULT_REFRESH_WINDOW_DAYS,
) {
  return async function authenticate(c: Context): Promise<AuthUser | null> {
    const header = c.req.header("Authorization");
    if (!header?.startsWith("Bearer ")) return null;
    // Agent tokens were already resolved (route allowlist, scope, current membership) by the agent gate.
    if (isAgentBearer(header)) return agentUserFor(c);
    const { payload } = verifySessionToken(c, secret, refreshWindowDays);
    if (!payload) return null;
    const user = await resolveMembership(
      pool,
      payload.id,
      payload.organizationId,
    );
    if (!user || (payload.authVersion ?? 0) !== (user.authVersion ?? 0))
      return null;
    if (
      user.mustChangePassword &&
      !allowedWithTemporaryPassword.has(c.req.path)
    )
      throw new PasswordChangeRequiredError();
    return user;
  };
}

/**
 * Why `/api/auth/me` or `/api/auth/refresh` rejected a session, so a client knows how to reconnect: a suspended account
 * (403 `account_disabled`) or a token that a password change, reset or suspension invalidated (401
 * `credentials_changed`), or a signed token too old to renew (401 `session_expired`). Anything else (unsigned, expired
 * but still renewable on `/refresh`, a retired organization) stays a plain 401.
 */
export async function explainRejectedSession(
  pool: Pool,
  c: Context,
  secret: string,
  refreshWindowDays: number,
): Promise<{ status: 401 | 403; code?: string }> {
  const { payload, reason } = verifySessionToken(c, secret, refreshWindowDays);
  if (!payload)
    return reason === "expired"
      ? { status: 401, code: ACCOUNT_ERROR_CODES.sessionExpired }
      : { status: 401 };
  const row = (
    await pool.query(
      `SELECT u.is_active,u.auth_version,u.organization_id,o.is_primary
       FROM users u JOIN organizations o ON o.id=u.organization_id WHERE u.id=$1`,
      [payload.id],
    )
  ).rows[0];
  if (!row || row.organization_id !== payload.organizationId || !row.is_primary)
    return { status: 401 };
  if (!row.is_active)
    return { status: 403, code: ACCOUNT_ERROR_CODES.accountDisabled };
  if ((payload.authVersion ?? 0) !== (row.auth_version ?? 0))
    return { status: 401, code: ACCOUNT_ERROR_CODES.credentialsChanged };
  return { status: 401 };
}

/**
 * `users.last_seen_at`, at most once per `LAST_SEEN_THROTTLE_MS`. Never `version` nor `updated_at`: clients read those.
 * Best effort: a failure here never fails the request that reported the activity.
 */
export async function touchLastSeen(pool: Pick<Pool, "query">, userId: string) {
  try {
    await pool.query(
      `UPDATE users SET last_seen_at=clock_timestamp() WHERE id=$1
       AND (last_seen_at IS NULL OR last_seen_at < clock_timestamp() - make_interval(secs => $2))`,
      [userId, LAST_SEEN_THROTTLE_MS / 1000],
    );
  } catch (error) {
    console.error(
      "last_seen_at update failed:",
      error instanceof Error ? error.name : "UnknownError",
    );
  }
}
