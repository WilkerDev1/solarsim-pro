import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import bcrypt from "bcryptjs";
import type { Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { PoolClient } from "pg";
import {
  formatOAuthScope,
  OAUTH_SCOPES,
  parseOAuthScope,
  safeAgentLabel,
  type AgentScope,
} from "../../../../shared/agentAccess.js";
import { resolveClientIp, socketAddress, type ClientIpConfig } from "../../../../shared/clientIp.js";
import { FixedWindowLimiter } from "../../../../shared/fixedWindowLimiter.js";
import { isWriterRole } from "../../../../shared/permissions.js";
import type { AgentAccessConfig } from "../../config.js";
import type { Dependencies } from "../../dependencies.js";
import { refuse } from "../../http/orgRoute.js";
import { resolveMembership, sameSession } from "../../membership.js";
import { one, transaction, type Row } from "../../sql.js";
import {
  ACCESS_TOKEN_SECONDS,
  createGrant,
  hashSecret,
  issueOAuthTokens,
  purgeExpired,
  revokeGrant,
} from "./tokens.js";

/**
 * OAuth 2.1 authorization server for remote MCP clients (ChatGPT, Claude.ai…): RFC 8414 metadata, RFC 7591
 * dynamic registration of public clients, authorization code + PKCE S256 only, RFC 8707 audience binding to
 * MCP_REMOTE_URL, RFC 9207 `iss`, rotating refresh tokens with reuse detection and RFC 7009 revocation.
 * Sign-in uses the SolarSim account (email and password) on a page served by this API.
 */
const CODE_SECONDS = 120;
const MAX_REDIRECTS = 5;
/** OAuth bodies are tiny (forms, registration metadata): 16 KiB is generous. */
const MAX_OAUTH_BODY = 16 * 1024;
const CSRF_COOKIE = "solarsim_oauth_csrf";
const isLoopbackHost = (host: string) => host === "127.0.0.1" || host === "localhost" || host === "[::1]";
const HTML_ENTITIES: Record<string, string> = {
  ...{ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" },
};
const escapeHtml = (value: unknown) => String(value ?? "").replace(/[&<>"']/g, (ch) => HTML_ENTITIES[ch]);
const parseUrl = (value: string): URL | null => (URL.canParse(value) ? new URL(value) : null);
/** Absolute URL without fragment or credentials. */
const plainUrl = (value: string): URL | null => {
  const url = parseUrl(value);
  return url && !url.hash && !url.username && !url.password ? url : null;
};

/** Registration accepts https redirects and RFC 8252 loopback http redirects; nothing else (no custom schemes). */
export function validRedirectUri(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 512) return null;
  const url = plainUrl(value);
  return url?.protocol === "https:" || (url?.protocol === "http:" && isLoopbackHost(url.hostname)) ? value : null;
}

/** Exact match; loopback redirects match on any port (RFC 8252 §7.3; Claude Code uses an ephemeral port). */
export function redirectMatches(registered: string[], candidate: string): boolean {
  // Never a fragment or credentials, whatever was registered.
  const url = plainUrl(candidate);
  if (!url) return false;
  if (registered.includes(candidate)) return true;
  const withoutPort = (u: URL) => JSON.stringify([u.protocol, u.hostname, u.pathname, u.search]);
  const loopback = url.protocol === "http:" && isLoopbackHost(url.hostname);
  return loopback && registered.some((uri) => withoutPort(new URL(uri)) === withoutPort(url));
}

/** RFC 8707 resource: same origin (case-insensitive) and path, ignoring a trailing slash. */
export function sameResource(candidate: unknown, resource: string): boolean {
  const url = typeof candidate === "string" ? parseUrl(candidate) : null;
  const target = (u: URL) => u.origin + u.pathname.replace(/\/+$/, "");
  return !!url && target(url) === target(new URL(resource)) && !url.search && !url.hash;
}

const pkceOk = (verifier: unknown, challenge: string) =>
  typeof verifier === "string" &&
  /^[A-Za-z0-9\-._~]{43,128}$/.test(verifier) &&
  createHash("sha256").update(verifier).digest("base64url") === challenge;

/** Same-length constant-time comparison of two strings. */
function sameSecret(a: string, b: string): boolean {
  const [x, y] = [a, b].map((text) => Buffer.from(text, "utf8"));
  return x.length === y.length && x.length > 0 && timingSafeEqual(x, y);
}
const readCookie = (c: Context, name: string) =>
  (c.req.header("Cookie") ?? "")
    .split(";")
    .map((part) => part.trim().split("="))
    .find(([key]) => key === name)?.[1];

/** Only `application/x-www-form-urlencoded` and JSON; strings only (files and repeated fields are dropped). */
async function readForm(c: Context): Promise<Record<string, string>> {
  const type = (c.req.header("Content-Type") ?? "").toLowerCase();
  let body: Record<string, unknown> = {};
  try {
    if (type.startsWith("application/json")) body = (await c.req.json()) ?? {};
    else if (type.startsWith("application/x-www-form-urlencoded")) body = await c.req.parseBody({ all: true });
  } catch {
    body = {};
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) return {};
  return Object.fromEntries(Object.entries(body).filter(([, v]) => typeof v === "string")) as Record<string, string>;
}

interface AuthorizeParams {
  clientId: string;
  clientName: string;
  redirectUri: string;
  state?: string;
  codeChallenge: string;
  requested: AgentScope;
}

const PAGE_STYLE =
  "body{font-family:system-ui,sans-serif;background:#f8fafc;color:#0f172a;margin:0;padding:24px}main{max-width:440px;margin:40px auto;background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:24px}h1{font-size:20px;margin:0 0 12px}p{font-size:14px;line-height:1.5}label{display:block;font-size:14px;margin:12px 0 4px}input[type=email],input[type=password],select{width:100%;box-sizing:border-box;padding:8px;border:1px solid #cbd5e1;border-radius:8px;font-size:14px}.scope label{display:flex;gap:8px;align-items:flex-start;margin:6px 0}.warn{background:#fffbeb;border:1px solid #fcd34d;padding:8px;border-radius:8px}.err{background:#fef2f2;border:1px solid #fca5a5;padding:8px;border-radius:8px}.row{display:flex;gap:8px;margin-top:20px}button{flex:1;padding:10px;border-radius:8px;border:1px solid #cbd5e1;font-size:14px;cursor:pointer}button.primary{background:#059669;color:#fff;border-color:#059669}code{font-size:13px}";
const page = (body: string) =>
  `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>SolarSim Pro · Autorizar acceso</title>
<style>${PAGE_STYLE}</style></head><body><main>${body}</main></body></html>`;

/** Error body of the OAuth endpoints (RFC 6749 §5.2, RFC 7591 §3.2.2). */
const oauthError = (error: string, description?: string) => ({
  error,
  ...(description ? { error_description: description } : {}),
});

export function registerOAuthRoutes(
  app: Hono,
  { pool }: Dependencies,
  config: AgentAccessConfig,
  clientIpConfig: ClientIpConfig = { trustedProxies: [] },
): void {
  if (!config.enabled || !config.oauth || !config.mcpUrl) return;
  const clientIp = (c: Context) => resolveClientIp(socketAddress(c.env), (name) => c.req.header(name), clientIpConfig);
  for (const path of ["/oauth/*", "/.well-known/oauth-authorization-server"])
    app.use(path, async (c, next) => {
      await next();
      c.header("X-Content-Type-Options", "nosniff");
    });
  const tooLarge = oauthError("invalid_request", "Cuerpo demasiado grande");
  app.use("/oauth/*", bodyLimit({ maxSize: MAX_OAUTH_BODY, onError: (c) => c.json(tooLarge, 413) }));
  const issuer = config.oauth.issuer;
  const resource = config.mcpUrl;
  const registrations = new FixedWindowLimiter(20, 3600000);
  const signInsByIp = new FixedWindowLimiter(20, 600000);
  const signInsByEmail = new FixedWindowLimiter(8, 900000);
  const dummyHash = bcrypt.hashSync(randomUUID(), 10);

  app.get("/.well-known/oauth-authorization-server", (c) =>
    c.json({
      issuer,
      authorization_endpoint: `${issuer}/oauth/authorize`,
      token_endpoint: `${issuer}/oauth/token`,
      registration_endpoint: `${issuer}/oauth/register`,
      revocation_endpoint: `${issuer}/oauth/revoke`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
      revocation_endpoint_auth_methods_supported: ["none"],
      scopes_supported: [OAUTH_SCOPES.read, OAUTH_SCOPES.write],
      authorization_response_iss_parameter_supported: true,
      service_documentation: `${issuer}/api/health`,
    }),
  );

  app.post("/oauth/register", async (c) => {
    const ip = clientIp(c);
    if (!registrations.take(ip)) {
      c.header("Retry-After", String(registrations.retryAfter(ip)));
      refuse(429, oauthError("invalid_client_metadata", "Demasiados registros"));
    }
    const body: Row = await c.req.json().catch(() => refuse(400, oauthError("invalid_client_metadata")));
    const uris = Array.isArray(body?.redirect_uris) ? body.redirect_uris : [];
    const redirectUris = uris.map(validRedirectUri);
    if (!uris.length || uris.length > MAX_REDIRECTS || redirectUris.includes(null))
      refuse(400, oauthError("invalid_redirect_uri", "Se requieren de 1 a 5 redirect_uris https o de loopback http"));
    const grantTypes = ["authorization_code", "refresh_token"];
    const asked = body.grant_types ?? [];
    if (!Array.isArray(asked) || !asked.every((type) => grantTypes.includes(type)))
      refuse(400, oauthError("invalid_client_metadata"));
    const clientId = `mcpc-${randomUUID()}`;
    const name = safeAgentLabel(body.client_name) ?? "Cliente MCP";
    const sql = "INSERT INTO oauth_clients (client_id,client_name,redirect_uris) VALUES ($1,$2,$3)";
    await pool.query(sql, [clientId, name, JSON.stringify(redirectUris)]);
    // Public clients only: whatever auth method was requested, none is assigned (RFC 7591 §3.2.1 allows it).
    return c.json(
      {
        client_id: clientId,
        client_id_issued_at: Math.floor(Date.now() / 1000),
        client_name: name,
        redirect_uris: redirectUris,
        grant_types: grantTypes,
        response_types: ["code"],
        token_endpoint_auth_method: "none",
      },
      201,
    );
  });

  /** Return address of the application with the answer, its `state` and the issuer (RFC 9207). */
  const answerUrl = (redirectUri: string, state: string | undefined, answer: Record<string, string>) => {
    const url = new URL(redirectUri);
    for (const [key, value] of Object.entries(answer)) url.searchParams.set(key, value);
    if (state) url.searchParams.set("state", state);
    url.searchParams.set("iss", issuer);
    return url.toString();
  };

  /**
   * Validates the request, or answers it: errors before the redirect URI is trusted are shown, never redirected.
   * A page (this one or the form the caller renders) always carries the security headers.
   */
  async function readAuthorize(
    c: Context,
    params: Record<string, string | undefined>,
  ): Promise<AuthorizeParams | Response> {
    const shown = (error: string) => {
      securityHeaders(c);
      return c.html(page(`<h1>No se puede autorizar</h1><p class="err">${escapeHtml(error)}</p>`), 400);
    };
    const client = params.client_id
      ? await one(pool, "SELECT * FROM oauth_clients WHERE client_id=$1", [params.client_id])
      : undefined;
    if (!client) return shown("La aplicación no está registrada en SolarSim.");
    const redirectUri = params.redirect_uri ?? "";
    if (!redirectMatches(client.redirect_uris, redirectUri))
      return shown("La dirección de retorno no coincide con la registrada.");
    const { state, code_challenge: codeChallenge = "" } = params;
    const fail = (error: string, description: string) =>
      c.redirect(answerUrl(redirectUri, state, { error, error_description: description }), 302);
    if (params.response_type !== "code") return fail("unsupported_response_type", "Solo response_type=code");
    if (params.code_challenge_method !== "S256" || !/^[A-Za-z0-9\-_]{43,128}$/.test(codeChallenge))
      return fail("invalid_request", "PKCE S256 obligatorio");
    if (params.resource !== undefined && !sameResource(params.resource, resource))
      return fail("invalid_target", "Recurso desconocido");
    if ((state ?? "").length > 1024) return fail("invalid_request", "state demasiado largo");
    // No scope means read only (least privilege); unknown scopes are ignored.
    const requested = params.scope === undefined ? "read" : parseOAuthScope(params.scope);
    if (!requested) return fail("invalid_scope", "Ámbito no admitido");
    securityHeaders(c, redirectUri);
    const { client_id: clientId, client_name: clientName } = client;
    return { clientId, clientName, redirectUri, state, codeChallenge, requested };
  }

  /** New anti-CSRF token bound to this browser (cookie scoped to the authorization endpoint). */
  const issueCsrf = (c: Context) => {
    const token = randomBytes(32).toString("base64url");
    c.header(
      "Set-Cookie",
      `${CSRF_COOKIE}=${token}; Path=/oauth/authorize; HttpOnly; Secure; SameSite=Lax; Max-Age=1800`,
    );
    return token;
  };

  const securityHeaders = (c: Context, redirectUri?: string) => {
    const origin = redirectUri && parseUrl(redirectUri)?.origin;
    const target = origin ? ` ${origin}` : "";
    c.header(
      "Content-Security-Policy",
      `default-src 'none'; style-src 'unsafe-inline'; form-action 'self'${target}; frame-ancestors 'none'; base-uri 'none'`,
    );
    c.header("X-Frame-Options", "DENY");
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Referrer-Policy", "no-referrer");
    c.header("Cache-Control", "no-store");
  };

  function consentForm(
    p: AuthorizeParams,
    options: {
      /** Anti-CSRF token, also set in the browser's cookie. */
      csrf: string;
      error?: string;
      email?: string;
      /** Scope chosen in a previous step (kept across the organization picker). */
      scope?: AgentScope;
    },
  ) {
    const { host, hostname } = new URL(p.redirectUri);
    const hidden = Object.entries({
      client_id: p.clientId,
      redirect_uri: p.redirectUri,
      state: p.state,
      code_challenge: p.codeChallenge,
      code_challenge_method: "S256",
      response_type: "code",
      scope: formatOAuthScope(p.requested),
      resource,
      csrf: options.csrf,
    })
      .filter(([, v]) => v !== undefined)
      .map(([k, v]) => `<input type="hidden" name="${k}" value="${escapeHtml(v)}">`)
      .join("");
    const credentials = `<label for="email">Correo de SolarSim</label><input id="email" type="email" name="email" autocomplete="username" required value="${escapeHtml(options.email ?? "")}">
<label for="password">Contraseña</label><input id="password" type="password" name="password" autocomplete="current-password" required>`;
    const wantsWrite = p.requested === "write" && options.scope === "write";
    const write =
      p.requested === "write"
        ? `<label><input type="radio" name="grant_scope" value="write"${wantsWrite ? " checked" : ""}> Consultar y editar clientes y enlaces de propuestas (según tu rol)</label>`
        : "";
    return page(`<h1>Conectar «${escapeHtml(p.clientName)}» con SolarSim Pro</h1>
<p>La aplicación volverá a <strong>${escapeHtml(host)}</strong> al terminar.</p>
${isLoopbackHost(hostname) ? `<p class="warn">La dirección de retorno es de este equipo (loopback). Autoriza solo si acabas de iniciar la conexión desde un programa tuyo.</p>` : ""}
${options.error ? `<p class="err" role="alert">${escapeHtml(options.error)}</p>` : ""}
<form method="post" action="/oauth/authorize">${hidden}
<div class="scope"><p>Acceso que concedes:</p><label><input type="radio" name="grant_scope" value="read"${wantsWrite ? "" : " checked"}> Solo consultar propuestas, clientes, catálogo y tarifas</label>${write}</div>
${credentials}
<p>Las acciones que requieren confirmación en SolarSim (precios, estados, papelera, borrados) no están disponibles por esta vía. Puedes revocar el acceso en Ajustes → Agentes e IA.</p>
<div class="row"><button class="primary" type="submit" name="decision" value="allow">Autorizar</button><button type="submit" name="decision" value="deny" formnovalidate>Cancelar</button></div>
</form>`);
  }

  app.get("/oauth/authorize", async (c) => {
    const params = await readAuthorize(c, c.req.query());
    return params instanceof Response ? params : c.html(consentForm(params, { csrf: issueCsrf(c) }));
  });

  app.post("/oauth/authorize", async (c) => {
    const form: Record<string, string | undefined> = await readForm(c);
    const p = await readAuthorize(c, form);
    if (p instanceof Response) return p;
    // Login CSRF: the form must come from a page this browser loaded (cookie + hidden field), before anything
    // else, so nobody can make a victim connect an assistant to someone else's account.
    const csrf = readCookie(c, CSRF_COOKIE);
    const again = (status: 401 | 403 | 429, error: string, email?: string, token = csrf!) =>
      c.html(consentForm(p, { csrf: token, error, email }), status);
    if (!csrf || !sameSecret(csrf, form.csrf ?? "")) {
      const error = "El formulario caducó o no se abrió en este navegador. Revisa los datos y vuelve a autorizar.";
      return again(403, error, undefined, issueCsrf(c));
    }
    const back = (answer: Record<string, string>) => c.redirect(answerUrl(p.redirectUri, p.state, answer), 302);
    if (form.decision !== "allow") return back({ error: "access_denied", error_description: "La persona canceló" });
    const email = (form.email ?? "").trim().toLowerCase();
    const ip = clientIp(c);
    const attempts: [FixedWindowLimiter, string][] = [
      [signInsByIp, ip],
      [signInsByEmail, email],
    ];
    const limited = attempts.find(([limiter, key]) => !limiter.take(key));
    if (limited) {
      c.header("Retry-After", String(limited[0].retryAfter(limited[1])));
      return again(429, "Demasiados intentos. Espera unos minutos.", email);
    }
    const account = "SELECT id,password_hash,is_active,auth_version,organization_id FROM users WHERE email=$1";
    const row = email ? await one(pool, account, [email]) : undefined;
    // Same bcrypt cost whether or not the account exists: no account enumeration by timing.
    const valid = await bcrypt.compare(form.password ?? "", row?.password_hash ?? dummyHash);
    if (!row || !valid || !row.is_active) return again(401, "Credenciales inválidas.", email);
    signInsByEmail.reset(email);
    // Solo Electsun: the account's own organization while it is the primary one; never a picker.
    const user = await resolveMembership(pool, row.id, row.organization_id);
    if (!user || !sameSession(user, { authVersion: row.auth_version }))
      return again(403, "No tienes acceso activo a una organización.");
    // A temporary password is replaced in SolarSim first: no agent is connected to it.
    if (user.mustChangePassword)
      return again(403, "Cambia tu contraseña temporal en SolarSim antes de conectar un agente.");
    // The account's role caps the grant: a LECTOR can never authorize writes.
    const scope: AgentScope =
      form.grant_scope === "write" && p.requested === "write" && isWriterRole(user.role) ? "write" : "read";
    const code = randomBytes(32).toString("base64url");
    const { clientId, clientName: name } = p;
    await transaction(pool, async (db) => {
      const grantId = await createGrant(db, { user, kind: "oauth", name, scope, resource, clientId });
      await db.query(
        "INSERT INTO oauth_codes (code_hash,client_id,grant_id,redirect_uri,code_challenge,expires_at) VALUES ($1,$2,$3,$4,$5,clock_timestamp()+make_interval(secs=>$6))",
        [hashSecret(code), clientId, grantId, p.redirectUri, p.codeChallenge, CODE_SECONDS],
      );
      await purgeExpired(db);
    });
    return back({ code });
  });

  const invalidGrant = (description: string) => oauthError("invalid_grant", description);
  /** Live grant of an authorization code, spent here; a string is the error of a replay, already revoked. */
  async function redeemCode(db: PoolClient, form: Record<string, string>): Promise<Row | string | undefined> {
    const row = await one(db, "SELECT * FROM oauth_codes WHERE code_hash=$1 FOR UPDATE", [hashSecret(form.code ?? "")]);
    if (!row || row.client_id !== form.client_id) return refuse(400, invalidGrant("Código inválido"));
    if (row.used_at) {
      // A replayed code means it leaked: everything issued from it is revoked (OAuth 2.1 §4.1.3).
      await revokeGrant(db, row.grant_id);
      return "Código ya usado";
    }
    if (
      row.expires_at.getTime() < Date.now() ||
      row.redirect_uri !== form.redirect_uri ||
      !pkceOk(form.code_verifier, row.code_challenge)
    )
      refuse(400, invalidGrant("Código, redirect_uri o PKCE inválidos"));
    await db.query("UPDATE oauth_codes SET used_at=clock_timestamp() WHERE code_hash=$1", [row.code_hash]);
    return one(db, "SELECT * FROM agent_grants WHERE id=$1 FOR UPDATE", [row.grant_id]);
  }
  /** Same for a refresh token, which rotates on every use. */
  async function redeemRefresh(db: PoolClient, form: Record<string, string>): Promise<Row | string | undefined> {
    // The grant first and the token after it, like every revocation (`revokeGrant`, `revokeUserGrants`): the
    // opposite order deadlocked with suspending an account. The first read only finds the grant; the token is
    // read again under both locks, and is gone when a revocation won.
    const token = [hashSecret(form.refresh_token ?? "")];
    const grant = await one(
      db,
      `SELECT * FROM agent_grants WHERE id=(
         SELECT grant_id FROM agent_tokens WHERE token_hash=$1 AND kind='refresh') FOR UPDATE`,
      token,
    );
    const row = await one(db, "SELECT * FROM agent_tokens WHERE token_hash=$1 AND kind='refresh' FOR UPDATE", token);
    const invalid = invalidGrant("Token de renovación inválido");
    if (!row) return refuse(400, invalid);
    if (row.used_at) {
      // Refresh token reuse: the rotated token was stolen or replayed. Revoke the whole connection.
      await revokeGrant(db, row.grant_id);
      return "Token de renovación ya usado";
    }
    if (row.expires_at.getTime() < Date.now() || grant?.client_id !== form.client_id) refuse(400, invalid);
    await db.query("UPDATE agent_tokens SET used_at=clock_timestamp() WHERE token_hash=$1", token);
    return grant;
  }

  app.post("/oauth/token", async (c) => {
    c.header("Cache-Control", "no-store");
    const form = await readForm(c);
    const byCode = form.grant_type === "authorization_code";
    if (!byCode && form.grant_type !== "refresh_token")
      refuse(400, oauthError("unsupported_grant_type", "Solo authorization_code y refresh_token"));
    if (!form.client_id) refuse(401, oauthError("invalid_client", "client_id requerido"));
    if (form.resource !== undefined && !sameResource(form.resource, resource))
      refuse(400, oauthError("invalid_target", "Recurso desconocido"));
    const issued = await transaction(pool, async (db) => {
      const grant = await (byCode ? redeemCode : redeemRefresh)(db, form);
      // A replay: the revocation is committed before answering the error.
      if (typeof grant === "string") return grant;
      const live = grant && !grant.revoked_at;
      const member = live ? await resolveMembership(db, grant.user_id, grant.organization_id) : null;
      if (!grant || !member || !sameSession(member, { authVersion: grant.auth_version }))
        return refuse(400, invalidGrant("El acceso fue revocado o la cuenta cambió"));
      const tokens = await issueOAuthTokens(db, grant.id);
      await db.query("UPDATE oauth_clients SET last_used_at=clock_timestamp() WHERE client_id=$1", [grant.client_id]);
      return {
        access_token: tokens.access,
        token_type: "Bearer",
        expires_in: ACCESS_TOKEN_SECONDS,
        refresh_token: tokens.refresh,
        scope: formatOAuthScope(grant.scope),
      };
    });
    if (typeof issued === "string") return refuse(400, invalidGrant(issued));
    c.header("Pragma", "no-cache");
    return c.json(issued);
  });

  app.post("/oauth/revoke", async (c) => {
    const { token } = await readForm(c);
    const sql = "SELECT grant_id FROM agent_tokens WHERE token_hash=$1 AND kind IN ('access','refresh')";
    const row = token ? await one(pool, sql, [hashSecret(token)]) : undefined;
    // RFC 7009: unknown tokens also answer 200. Revoking either token ends the whole connection.
    if (row) await revokeGrant(pool, row.grant_id);
    return c.body(null, 200);
  });
}
