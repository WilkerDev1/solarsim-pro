import { readObjectBody } from "../request.js";
import type { Context, Hono } from "hono";
import type { Dependencies } from "../dependencies.js";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { resolveMembership } from "../membership.js";
import { explainRejectedSession, touchLastSeen } from "../security.js";
import { hashPassword } from "../passwords.js";
import { revokeUserGrants } from "./agentAccess/tokens.js";
import { isWriterRole } from "../../../shared/permissions.js";
import { featureSettingsForClient } from "../../../shared/applicationFeatures.js";
import { CLIENT_HEADER } from "../../../shared/clientVersion.js";
import {
  resolveClientIp,
  socketAddress,
  type ClientIpConfig,
} from "../../../shared/clientIp.js";
import { FixedWindowLimiter } from "../../../shared/fixedWindowLimiter.js";
import { bodyLimit } from "hono/body-limit";
import {
  ACCOUNT_ERROR_CODES,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  REGISTRATION_DISABLED_BODY,
  type SessionResponse,
} from "../../../shared/accounts.js";
import type { AuthUser } from "../dependencies.js";
import { currentPrimaryOrganization } from "../operations/primaryOrganization.js";

/** No primary organization marked: the server never guesses one (503 on the auth routes). */
export const notConfigured = (c: Context) =>
  c.json(
    {
      error:
        "El servidor de SolarSim no está configurado todavía. Avisa al administrador.",
      code: ACCOUNT_ERROR_CODES.serverNotConfigured,
    },
    503,
  );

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
  ...(user.mustChangePassword
    ? { code: ACCOUNT_ERROR_CODES.passwordChangeRequired }
    : {}),
});

/** A sign-in is an email and a password: anything bigger is refused before it is read. */
const LOGIN_MAX_BODY_BYTES = 16 * 1024;
const MAX_EMAIL_LENGTH = 254;
let dummyHash: Promise<string> | undefined;

export function registerAuthRoutes(
  app: Hono,
  deps: Dependencies,
  clientIpConfig: ClientIpConfig = { trustedProxies: [] },
): void {
  const { pool, authenticate, jwtSecret: JWT_SECRET, refreshWindowDays } = deps;
  // Solo Electsun: accounts are created by an ADMIN. Closed before the body is read; same body as the web edge.
  app.post("/api/auth/register", (c) =>
    c.json(REGISTRATION_DISABLED_BODY, 403),
  );

  const clientIp = (c: Context) =>
    resolveClientIp(
      socketAddress(c.env),
      (name) => c.req.header(name),
      clientIpConfig,
    );
  const failuresByIp = new FixedWindowLimiter(
    LOGIN_RATE_LIMITS.perIp.failures,
    LOGIN_RATE_LIMITS.perIp.windowMs,
  );
  const failuresByEmail = new FixedWindowLimiter(
    LOGIN_RATE_LIMITS.perEmail.failures,
    LOGIN_RATE_LIMITS.perEmail.windowMs,
  );
  // Compared when the email is unknown: same bcrypt cost as a real account, so timing reveals nothing. Computed once
  // per process while the routes register, so the first unknown email does not pay for it.
  dummyHash ??= bcrypt.hash(crypto.randomUUID(), 12);
  const invalidCredentials = (c: Context) =>
    c.json(
      { error: "Credenciales inválidas", code: "invalid_credentials" },
      401,
    );
  const tooMany = (c: Context, limiter: FixedWindowLimiter, key: string) => {
    c.header("Retry-After", String(limiter.retryAfter(key)));
    return c.json(
      {
        error:
          "Demasiados intentos de inicio de sesión. Espera unos minutos e inténtalo de nuevo.",
        code: "rate_limited",
      },
      429,
    );
  };

  app.post(
    "/api/auth/login",
    bodyLimit({
      maxSize: LOGIN_MAX_BODY_BYTES,
      onError: (c) => c.json({ error: "Solicitud demasiado grande" }, 413),
    }),
    async (c) => {
      const body = await readObjectBody(c);
      const email =
        typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
      const password = typeof body?.password === "string" ? body.password : "";
      if (!email || !password) {
        return c.json({ error: "Correo y contraseña requeridos" }, 400);
      }
      // Limiter keys stay small: longer is not an address (RFC 5321).
      if (email.length > MAX_EMAIL_LENGTH)
        return c.json({ error: "Correo inválido" }, 400);

      if (!(await currentPrimaryOrganization(pool))) return notConfigured(c);
      // Rejected requests count nothing: a locked email never spends the IP allowance. Checking and reserving
      // happen without an await in between, so a concurrent burst cannot reserve past the limits.
      const ip = clientIp(c);
      if (failuresByEmail.exceeded(email))
        return tooMany(c, failuresByEmail, email);
      if (failuresByIp.exceeded(ip)) return tooMany(c, failuresByIp, ip);
      failuresByIp.take(ip);
      failuresByEmail.take(email);
      // Only a failed sign-in keeps its reservation; success and server errors give it back.
      let failed = false;
      try {
        const user = (
          await pool.query(
            "SELECT id, organization_id, password_hash, auth_version, is_active FROM users WHERE email = $1",
            [email],
          )
        ).rows[0];
        // The password is checked first: a wrong one says the same for unknown, active and disabled accounts.
        const isValid = await bcrypt.compare(
          password,
          user?.password_hash ?? (await dummyHash!),
        );
        if (!user || !isValid) {
          failed = true;
          return invalidCredentials(c);
        }
        if (!user.is_active) {
          failed = true;
          return c.json(
            {
              error: "Esta cuenta ha sido desactivada por el administrador",
              code: "account_disabled",
            },
            403,
          );
        }

        // Only the account's own organization, and only while it is the primary one: never another membership.
        const context = await resolveMembership(
          pool,
          user.id,
          user.organization_id,
        );
        if (
          !context ||
          (context.authVersion ?? 0) !== (user.auth_version ?? 0)
        ) {
          failed = true;
          if (!(await currentPrimaryOrganization(pool)))
            return notConfigured(c);
          return c.json(
            {
              error:
                "Tu organización ya no tiene acceso a SolarSim. Pide una cuenta al administrador de Electsun.",
              code: ACCOUNT_ERROR_CODES.organizationRetired,
            },
            403,
          );
        }
        // Only last_login_at: never users.version nor updated_at, which clients read.
        await pool.query(
          "UPDATE users SET last_login_at=clock_timestamp() WHERE id=$1",
          [user.id],
        );
        failuresByEmail.reset(email);
        const token = jwt.sign(context, JWT_SECRET, {
          expiresIn: "7d",
          algorithm: "HS256",
        });
        return c.json(sessionBody(token, context));
      } finally {
        if (!failed) {
          failuresByIp.refund(ip);
          failuresByEmail.refund(email);
        }
      }
    },
  );

  /**
   * `/me` and `/refresh` explain a rejected session (`explainRejectedSession`) so a client knows how to reconnect, and
   * answer an account with a temporary password with the flag and `code: password_change_required`.
   */
  const rejectedSession = async (c: Context, fallback: string) => {
    if (!(await currentPrimaryOrganization(pool))) return notConfigured(c);
    const { status, code } = await explainRejectedSession(
      pool,
      c,
      JWT_SECRET,
      refreshWindowDays,
    );
    const error =
      code === ACCOUNT_ERROR_CODES.accountDisabled
        ? "Esta cuenta ha sido desactivada por el administrador"
        : code === ACCOUNT_ERROR_CODES.credentialsChanged
          ? "Tu contraseña o tu acceso cambiaron: vuelve a iniciar sesión."
          : code === ACCOUNT_ERROR_CODES.sessionExpired
            ? "Tu sesión caducó: vuelve a iniciar sesión."
            : fallback;
    return c.json(code ? { error, code } : { error }, status);
  };
  const renewedSession = async (c: Context, user: AuthUser) => {
    await touchLastSeen(pool, user.id);
    const token = jwt.sign(user, JWT_SECRET, {
      expiresIn: "7d",
      algorithm: "HS256",
    });
    c.header("X-Renewed-Token", token);
    return c.json(sessionBody(token, user));
  };

  app.get("/api/auth/me", async (c) => {
    const authUser = await authenticate(c);
    if (!authUser)
      return rejectedSession(c, "No autorizado / Token inválido o expirado");
    return renewedSession(c, authUser);
  });

  app.post("/api/auth/refresh", async (c) => {
    const user = await authenticate(c);
    if (!user)
      return rejectedSession(
        c,
        "Token inválido, revocado o fuera del período de renovación",
      );
    return renewedSession(c, user);
  });

  /**
   * The account's own password change (also with a temporary password). Same limiter as the sign-in: a wrong current
   * password counts as a failed sign-in of that email and IP. Raises `auth_version` (every other token and agent grant
   * of the account stops), clears `must_change_password` and returns the new session token.
   */
  app.post(
    "/api/auth/password",
    bodyLimit({
      maxSize: LOGIN_MAX_BODY_BYTES,
      onError: (c) => c.json({ error: "Solicitud demasiado grande" }, 413),
    }),
    async (c) => {
      const user = await authenticate(c);
      if (!user || user.agent) return c.json({ error: "No autorizado" }, 401);
      const body = await readObjectBody(c);
      const currentPassword =
        typeof body?.currentPassword === "string" ? body.currentPassword : "";
      const newPassword =
        typeof body?.newPassword === "string" ? body.newPassword : "";
      if (!currentPassword)
        return c.json(
          {
            error: "Escribe tu contraseña actual.",
            code: ACCOUNT_ERROR_CODES.currentPasswordRequired,
          },
          400,
        );
      if (
        newPassword.length < PASSWORD_MIN_LENGTH ||
        newPassword.length > PASSWORD_MAX_LENGTH
      )
        return c.json(
          {
            error: `La contraseña nueva debe tener entre ${PASSWORD_MIN_LENGTH} y ${PASSWORD_MAX_LENGTH} caracteres.`,
            code: ACCOUNT_ERROR_CODES.passwordTooShort,
          },
          400,
        );
      const ip = clientIp(c);
      const email = user.email.toLowerCase();
      if (failuresByEmail.exceeded(email))
        return tooMany(c, failuresByEmail, email);
      if (failuresByIp.exceeded(ip)) return tooMany(c, failuresByIp, ip);
      failuresByIp.take(ip);
      failuresByEmail.take(email);
      let failed = false;
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const row = (
          await client.query(
            "SELECT password_hash FROM users WHERE id=$1 FOR UPDATE",
            [user.id],
          )
        ).rows[0];
        // Revalidated under the row lock: a reset or suspension that landed meanwhile wins.
        const current = await resolveMembership(
          client,
          user.id,
          user.organizationId,
        );
        if (
          !row ||
          !current ||
          (current.authVersion ?? 0) !== (user.authVersion ?? 0)
        ) {
          await client.query("ROLLBACK");
          return c.json(
            {
              error:
                "Tu contraseña o tu acceso cambiaron: vuelve a iniciar sesión.",
              code: ACCOUNT_ERROR_CODES.credentialsChanged,
            },
            401,
          );
        }
        if (!(await bcrypt.compare(currentPassword, row.password_hash))) {
          failed = true;
          await client.query("ROLLBACK");
          return c.json(
            {
              error: "La contraseña actual no es correcta.",
              code: ACCOUNT_ERROR_CODES.wrongCurrentPassword,
            },
            400,
          );
        }
        if (await bcrypt.compare(newPassword, row.password_hash)) {
          await client.query("ROLLBACK");
          return c.json(
            {
              error: "La contraseña nueva debe ser distinta de la actual.",
              code: ACCOUNT_ERROR_CODES.passwordUnchanged,
            },
            400,
          );
        }
        await client.query(
          `UPDATE users SET password_hash=$1,must_change_password=FALSE,password_changed_at=clock_timestamp(),
           auth_version=auth_version+1,version=version+1,updated_at=clock_timestamp() WHERE id=$2`,
          [await hashPassword(newPassword), user.id],
        );
        await revokeUserGrants(client, user.id);
        const renewed = await resolveMembership(
          client,
          user.id,
          user.organizationId,
        );
        await client.query("COMMIT");
        const token = jwt.sign(renewed!, JWT_SECRET, {
          expiresIn: "7d",
          algorithm: "HS256",
        });
        c.header("Cache-Control", "no-store");
        c.header("X-Renewed-Token", token);
        return c.json(sessionBody(token, renewed!));
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
        if (!failed) {
          failuresByIp.refund(ip);
          failuresByEmail.refund(email);
        }
      }
    },
  );
  app.post("/api/auth/share-history-authorization", async (c) => {
    const user = await authenticate(c);
    if (!user) return c.json({ error: "No autorizado" }, 401);
    const policy = (
      await pool.query(
        "SELECT feature_policy_version,feature_settings FROM organizations WHERE id=$1",
        [user.organizationId],
      )
    ).rows[0];
    if (!policy) return c.json({ error: "Organización no disponible" }, 403);
    const authors = (
      await pool.query(
        `SELECT u.id,u.name FROM users u WHERE u.organization_id=$1 OR EXISTS(SELECT 1 FROM organization_memberships m WHERE m.organization_id=$1 AND m.user_id=u.id)`,
        [user.organizationId],
      )
    ).rows;
    return c.json({
      success: true,
      userId: user.id,
      userName: user.name,
      organizationId: user.organizationId,
      authors,
      featurePolicy: {
        version: policy.feature_policy_version,
        settings: featureSettingsForClient(
          policy.feature_settings,
          c.req.header(CLIENT_HEADER),
        ),
      },
    });
  });
  app.post("/api/auth/share-authorization", async (c) => {
    const user = await authenticate(c);
    if (!user) return c.json({ error: "No autorizado" }, 401);
    if (!isWriterRole(user.role))
      return c.json(
        { error: "El rol Lector no puede publicar propuestas" },
        403,
      );
    const policy = (
      await pool.query(
        "SELECT feature_policy_version, feature_settings FROM organizations WHERE id=$1",
        [user.organizationId],
      )
    ).rows[0];
    return c.json({
      success: true,
      userId: user.id,
      userName: user.name,
      organizationId: user.organizationId,
      featurePolicy: {
        version: policy.feature_policy_version,
        settings: featureSettingsForClient(
          policy.feature_settings,
          c.req.header(CLIENT_HEADER),
        ),
      },
    });
  });
}
