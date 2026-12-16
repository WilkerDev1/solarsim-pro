import type { Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import bcrypt from "bcryptjs";
import type { AuthUser, Dependencies } from "../dependencies.js";
import { edit, view } from "../http/access.js";
import { orgRoutes, refuse } from "../http/orgRoute.js";
import { resolveMembership, sameSession } from "../membership.js";
import { currentPrimaryOrganization } from "../operations/primaryOrganization.js";
import { hashPassword } from "../passwords.js";
import { readObjectBody } from "../request.js";
import { explainRejectedSession, signSession, touchLastSeen } from "../security.js";
import { many, one, transaction, type Row } from "../sql.js";
import { revokeUserGrants } from "./agentAccess/tokens.js";
import { featurePolicy } from "./organization.js";
import { resolveClientIp, socketAddress, type ClientIpConfig } from "../../../shared/clientIp.js";
import { FixedWindowLimiter } from "../../../shared/fixedWindowLimiter.js";
import {
  ACCOUNT_ERROR_CODES,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  REGISTRATION_DISABLED_BODY,
  type SessionResponse,
} from "../../../shared/accounts.js";

/**
 * Failed sign-ins allowed per client IP and per email in each window (`POST /api/auth/login`). The IP comes from
 * `shared/clientIp.ts`: behind a proxy, without TRUSTED_PROXIES and CLIENT_IP_HEADER, every client shares one bucket.
 */
export const LOGIN_RATE_LIMITS = {
  perIp: { failures: 30, windowMs: 10 * 60_000 },
  perEmail: { failures: 8, windowMs: 15 * 60_000 },
} as const;

/** Every session answer: with a temporary password it carries the flag and `code: password_change_required`. */
const sessionBody = (token: string, user: AuthUser): SessionResponse => ({
  success: true,
  token,
  user,
  ...(user.mustChangePassword ? { code: ACCOUNT_ERROR_CODES.passwordChangeRequired } : {}),
});

const CREDENTIALS_CHANGED = "Tu contraseña o tu acceso cambiaron: vuelve a iniciar sesión.";
const ACCOUNT_DISABLED = "Esta cuenta ha sido desactivada por el administrador";
/** What `/me` and `/refresh` say for each reason of `explainRejectedSession`. */
const REJECTED_SESSION: Record<string, string> = {
  [ACCOUNT_ERROR_CODES.accountDisabled]: ACCOUNT_DISABLED,
  [ACCOUNT_ERROR_CODES.credentialsChanged]: CREDENTIALS_CHANGED,
  [ACCOUNT_ERROR_CODES.sessionExpired]: "Tu sesión caducó: vuelve a iniciar sesión.",
};

const MAX_EMAIL_LENGTH = 254;
/** A sign-in is an email and a password: anything bigger is refused before it is read. */
const credentialsBody = bodyLimit({
  maxSize: 16 * 1024,
  onError: (c) => c.json({ error: "Solicitud demasiado grande" }, 413),
});
const text = (value: unknown) => (typeof value === "string" ? value : "");
let dummyHash: Promise<string> | undefined;

export function registerAuthRoutes(
  app: Hono,
  deps: Dependencies,
  clientIpConfig: ClientIpConfig = { trustedProxies: [] },
): void {
  const { pool, authenticate, jwtSecret, refreshWindowDays } = deps;
  const api = orgRoutes(app, deps);
  // Solo Electsun: accounts are created by an ADMIN. Closed before the body is read; same body as the web edge.
  app.post("/api/auth/register", (c) => c.json(REGISTRATION_DISABLED_BODY, 403));

  const { perIp, perEmail } = LOGIN_RATE_LIMITS;
  const failuresByIp = new FixedWindowLimiter(perIp.failures, perIp.windowMs);
  const failuresByEmail = new FixedWindowLimiter(perEmail.failures, perEmail.windowMs);
  // Compared when the email is unknown: same bcrypt cost as a real account, so timing reveals nothing. Computed once
  // per process while the routes register, so the first unknown email does not pay for it.
  dummyHash ??= bcrypt.hash(crypto.randomUUID(), 12);

  /** No primary organization marked: the server never guesses one (503 on the auth routes). */
  const requirePrimaryOrganization = async () => {
    if (!(await currentPrimaryOrganization(pool)))
      refuse(503, "El servidor de SolarSim no está configurado todavía. Avisa al administrador.", {
        code: ACCOUNT_ERROR_CODES.serverNotConfigured,
      });
  };

  /**
   * Runs one password check within the limits of its email and IP. Only a wrong credential (`fail`) keeps its
   * reservation; success and server errors give it back.
   */
  const limited = async <T>(c: Context, email: string, check: (fail: () => void) => Promise<T>): Promise<T> => {
    // Rejected requests count nothing: a locked email never spends the IP allowance. Checking and reserving
    // happen without an await in between, so a concurrent burst cannot reserve past the limits.
    const ip = resolveClientIp(socketAddress(c.env), (name) => c.req.header(name), clientIpConfig);
    const reservations = [
      { limiter: failuresByEmail, key: email },
      { limiter: failuresByIp, key: ip },
    ];
    const exceeded = reservations.find(({ limiter, key }) => limiter.exceeded(key));
    if (exceeded) {
      c.header("Retry-After", String(exceeded.limiter.retryAfter(exceeded.key)));
      refuse(429, "Demasiados intentos de inicio de sesión. Espera unos minutos e inténtalo de nuevo.", {
        code: "rate_limited",
      });
    }
    for (const { limiter, key } of reservations) limiter.take(key);
    let failed = false;
    try {
      return await check(() => void (failed = true));
    } finally {
      if (!failed) for (const { limiter, key } of reservations) limiter.refund(key);
    }
  };

  app.post("/api/auth/login", credentialsBody, async (c) => {
    const body = await readObjectBody(c);
    const email = text(body.email).trim().toLowerCase();
    const password = text(body.password);
    if (!email || !password) refuse(400, "Correo y contraseña requeridos");
    // Limiter keys stay small: longer is not an address (RFC 5321).
    if (email.length > MAX_EMAIL_LENGTH) refuse(400, "Correo inválido");
    await requirePrimaryOrganization();
    return limited(c, email, async (fail) => {
      const sql = "SELECT id, organization_id, password_hash, auth_version, is_active FROM users WHERE email = $1";
      const user = await one(pool, sql, [email]);
      // The password is checked first: a wrong one says the same for unknown, active and disabled accounts.
      const isValid = await bcrypt.compare(password, user?.password_hash ?? (await dummyHash!));
      if (!user || !isValid) {
        fail();
        return refuse(401, "Credenciales inválidas", { code: "invalid_credentials" });
      }
      if (!user.is_active) {
        fail();
        refuse(403, ACCOUNT_DISABLED, { code: "account_disabled" });
      }
      // Only the account's own organization, and only while it is the primary one: never another membership.
      const context = await resolveMembership(pool, user.id, user.organization_id);
      if (!context || !sameSession(context, { authVersion: user.auth_version ?? 0 })) {
        fail();
        await requirePrimaryOrganization();
        return refuse(
          403,
          "Tu organización ya no tiene acceso a SolarSim. Pide una cuenta al administrador de Electsun.",
          { code: ACCOUNT_ERROR_CODES.organizationRetired },
        );
      }
      // Only last_login_at: never users.version nor updated_at, which clients read.
      await pool.query("UPDATE users SET last_login_at=clock_timestamp() WHERE id=$1", [user.id]);
      failuresByEmail.reset(email);
      return c.json(sessionBody(signSession(context, jwtSecret), context));
    });
  });

  /**
   * `/me` and `/refresh` explain a rejected session (`explainRejectedSession`) so a client knows how to reconnect, and
   * answer an account with a temporary password with the flag and `code: password_change_required`.
   */
  const renewSession = (rejected: string) => async (c: Context) => {
    const user = await authenticate(c);
    if (!user) {
      await requirePrimaryOrganization();
      const { status, code } = await explainRejectedSession(pool, c, jwtSecret, refreshWindowDays);
      return refuse(status, (code && REJECTED_SESSION[code]) || rejected, code ? { code } : {});
    }
    await touchLastSeen(pool, user.id);
    const token = signSession(user, jwtSecret);
    c.header("X-Renewed-Token", token);
    return c.json(sessionBody(token, user));
  };
  app.get("/api/auth/me", renewSession("No autorizado / Token inválido o expirado"));
  app.post("/api/auth/refresh", renewSession("Token inválido, revocado o fuera del período de renovación"));

  /**
   * The account's own password change (also with a temporary password). Same limiter as the sign-in: a wrong current
   * password counts as a failed sign-in of that email and IP. Raises `auth_version` (every other token and agent grant
   * of the account stops), clears `must_change_password` and returns the new session token.
   */
  api.post(
    "/api/auth/password",
    { access: "member", sessionOnly: true, use: credentialsBody },
    async ({ c, user, body }) => {
      const data = await body();
      const currentPassword = text(data.currentPassword);
      const newPassword = text(data.newPassword);
      if (!currentPassword)
        refuse(400, "Escribe tu contraseña actual.", { code: ACCOUNT_ERROR_CODES.currentPasswordRequired });
      if (newPassword.length < PASSWORD_MIN_LENGTH || newPassword.length > PASSWORD_MAX_LENGTH)
        refuse(
          400,
          `La contraseña nueva debe tener entre ${PASSWORD_MIN_LENGTH} y ${PASSWORD_MAX_LENGTH} caracteres.`,
          {
            code: ACCOUNT_ERROR_CODES.passwordTooShort,
          },
        );
      const renewed = await limited(c, user.email.toLowerCase(), (fail) =>
        transaction(pool, async (db) => {
          const row = await one(db, "SELECT password_hash FROM users WHERE id=$1 FOR UPDATE", [user.id]);
          // Revalidated under the row lock: a reset or suspension that landed meanwhile wins.
          const current = await resolveMembership(db, user.id, user.organizationId);
          if (!row || !current || !sameSession(current, user))
            return refuse(401, CREDENTIALS_CHANGED, { code: ACCOUNT_ERROR_CODES.credentialsChanged });
          if (!(await bcrypt.compare(currentPassword, row.password_hash))) {
            fail();
            refuse(400, "La contraseña actual no es correcta.", { code: ACCOUNT_ERROR_CODES.wrongCurrentPassword });
          }
          if (await bcrypt.compare(newPassword, row.password_hash))
            refuse(400, "La contraseña nueva debe ser distinta de la actual.", {
              code: ACCOUNT_ERROR_CODES.passwordUnchanged,
            });
          await db.query(
            `UPDATE users SET password_hash=$1,must_change_password=FALSE,password_changed_at=clock_timestamp(),
           auth_version=auth_version+1,version=version+1,updated_at=clock_timestamp() WHERE id=$2`,
            [await hashPassword(newPassword), user.id],
          );
          await revokeUserGrants(db, user.id);
          return (await resolveMembership(db, user.id, user.organizationId))!;
        }),
      );
      const token = signSession(renewed, jwtSecret);
      c.header("Cache-Control", "no-store");
      c.header("X-Renewed-Token", token);
      return sessionBody(token, renewed);
    },
  );

  /** What the proposal viewer (Worker) needs to know about who publishes or reads the share history. */
  const authorization = (c: Context, user: AuthUser, policy: Row, extra: object = {}) => ({
    ...{ success: true, userId: user.id, userName: user.name, organizationId: user.organizationId, ...extra },
    featurePolicy: featurePolicy(c, policy),
  });
  const policySql = "SELECT feature_policy_version,feature_settings FROM organizations WHERE id=$1";
  api.post("/api/auth/share-history-authorization", { access: view("proposals") }, async ({ c, user }) => {
    const policy = await one(pool, policySql, [user.organizationId]);
    if (!policy) return refuse(403, "Organización no disponible");
    const authors = await many(
      pool,
      `SELECT u.id,u.name FROM users u WHERE u.organization_id=$1 OR EXISTS(SELECT 1 FROM organization_memberships m WHERE m.organization_id=$1 AND m.user_id=u.id)`,
      [user.organizationId],
    );
    return authorization(c, user, policy, { authors });
  });
  api.post("/api/auth/share-authorization", { access: edit("proposals") }, async ({ c, user }) =>
    authorization(c, user, (await one(pool, policySql, [user.organizationId]))!),
  );
}
