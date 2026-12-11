import { readObjectBody } from "../request.js";
import type { Context, Hono } from "hono";
import type { Dependencies } from "../dependencies.js";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { resolveMembership } from "../membership.js";
import { featureSettingsForClient } from "../../../shared/applicationFeatures.js";
import { CLIENT_HEADER } from "../../../shared/clientVersion.js";
import {
  resolveClientIp,
  socketAddress,
  type ClientIpConfig,
} from "../../../shared/clientIp.js";
import { FixedWindowLimiter } from "../../../shared/fixedWindowLimiter.js";
import { bodyLimit } from "hono/body-limit";

/**
 * Failed sign-ins allowed per client IP and per email in each window (`POST /api/auth/login`). The IP comes from
 * `shared/clientIp.ts`: behind a proxy, without TRUSTED_PROXIES and CLIENT_IP_HEADER, every client shares one bucket.
 */
export const LOGIN_RATE_LIMITS = {
  perIp: { failures: 30, windowMs: 10 * 60_000 },
  perEmail: { failures: 8, windowMs: 15 * 60_000 },
} as const;

/** A sign-in is an email and a password: anything bigger is refused before it is read. */
const LOGIN_MAX_BODY_BYTES = 16 * 1024;
const MAX_EMAIL_LENGTH = 254;
let dummyHash: Promise<string> | undefined;

export function registerAuthRoutes(
  app: Hono,
  deps: Dependencies,
  clientIpConfig: ClientIpConfig = { trustedProxies: [] },
): void {
  const { pool, authenticate, jwtSecret: JWT_SECRET } = deps;
  app.post("/api/auth/register", async (c) => {
    const body = await readObjectBody(c);
    const { name, email, password, organizationName, organizationRnc } = body;
    if (
      ![name, email, password].every(
        (v) => typeof v === "string" && v.trim(),
      ) ||
      password.length < 8
    )
      return c.json(
        {
          error:
            "Nombre, correo y contraseña de al menos 8 caracteres requeridos",
        },
        400,
      );
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const orgId = `org-${crypto.randomUUID()}`,
        userId = `usr-${crypto.randomUUID()}`;
      // Public registration always creates a separate tenant. Joining an existing company requires ADMIN provisioning.
      await client.query(
        "INSERT INTO organizations (id, name, rnc, plan) VALUES ($1, $2, $3, $4)",
        [
          orgId,
          typeof organizationName === "string" && organizationName.trim()
            ? organizationName.trim()
            : `${name.trim()} — Organización`,
          organizationRnc || null,
          "enterprise",
        ],
      );
      await client.query(
        "INSERT INTO users (id, organization_id, name, email, password_hash, role, is_active) VALUES ($1,$2,$3,$4,$5,$6,TRUE)",
        [
          userId,
          orgId,
          name.trim(),
          email.toLowerCase().trim(),
          await bcrypt.hash(password, 12),
          "ADMIN",
        ],
      );
      await client.query("COMMIT");
      const user = {
        id: userId,
        name: name.trim(),
        email: email.toLowerCase().trim(),
        role: "ADMIN",
        organizationId: orgId,
      };
      return c.json({
        success: true,
        token: jwt.sign(user, JWT_SECRET, {
          expiresIn: "7d",
          algorithm: "HS256",
        }),
        user,
      });
    } catch (error: any) {
      await client.query("ROLLBACK");
      if (error.code === "23505")
        return c.json({ error: "Correo ya registrado" }, 409);
      throw error;
    } finally {
      client.release();
    }
  });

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

        let context = await resolveMembership(
          pool,
          user.id,
          user.organization_id,
        );
        if (
          !context ||
          (context.authVersion ?? 0) !== (user.auth_version ?? 0)
        ) {
          const candidates = await pool.query(
            "SELECT organization_id FROM organization_memberships WHERE user_id=$1 AND is_active=TRUE ORDER BY created_at",
            [user.id],
          );
          for (const candidate of candidates.rows) {
            context = await resolveMembership(
              pool,
              user.id,
              candidate.organization_id,
            );
            if (context) break;
          }
        }
        if (
          !context ||
          (context.authVersion ?? 0) !== (user.auth_version ?? 0)
        ) {
          failed = true;
          return c.json(
            { error: "No tienes acceso activo a una organización" },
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
        return c.json({ success: true, token, user: context });
      } finally {
        if (!failed) {
          failuresByIp.refund(ip);
          failuresByEmail.refund(email);
        }
      }
    },
  );

  app.get("/api/auth/me", async (c) => {
    const authUser = await authenticate(c);
    if (!authUser) {
      return c.json(
        { error: "No autorizado / Token inválido o expirado" },
        401,
      );
    }

    const freshToken = jwt.sign(authUser, JWT_SECRET, {
      expiresIn: "7d",
      algorithm: "HS256",
    });
    c.header("X-Renewed-Token", freshToken);
    return c.json({ success: true, token: freshToken, user: authUser });
  });

  app.post("/api/auth/refresh", async (c) => {
    const user = await authenticate(c);
    if (!user)
      return c.json(
        { error: "Token inválido, revocado o fuera del período de renovación" },
        401,
      );
    const token = jwt.sign(user, JWT_SECRET, {
      algorithm: "HS256",
      expiresIn: "7d",
    });
    c.header("X-Renewed-Token", token);
    return c.json({ success: true, token, user });
  });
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
    if (user.role === "LECTOR")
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
