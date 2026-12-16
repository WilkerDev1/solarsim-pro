import type { Context, Hono } from "hono";
import type { PoolClient } from "pg";
import {
  AGENT_CLIENT_HEADER,
  AGENT_GRANT_LIMITS,
  AGENT_TOKEN_PREFIX,
  AGENT_TOOL_HEADER,
  isAgentBearerToken,
  matchAgentRoute,
  safeAgentLabel,
  scopeAllows,
  type AgentAccessStatus,
  type AgentActivityEntry,
  type AgentIdentity,
} from "../../../../shared/agentAccess.js";
import { resolveClientIp, socketAddress, type ClientIpConfig } from "../../../../shared/clientIp.js";
import { FixedWindowLimiter } from "../../../../shared/fixedWindowLimiter.js";
import { isAdminRole } from "../../../../shared/permissions.js";
import { EDIT_ANY_MODULE, mayGrantWrite } from "../../http/access.js";
import type { AgentAccessConfig } from "../../config.js";
import type { AuthUser, Dependencies } from "../../dependencies.js";
import { lockOrganizationAdmin } from "../../membership.js";
import { orgRoutes, refuse } from "../../http/orgRoute.js";
import { advisoryLock, many, one, type Row } from "../../sql.js";
import { PASSWORD_CHANGE_REQUIRED_BODY } from "../../../../shared/accounts.js";
import {
  authenticateAgentToken,
  createGrant,
  grantSummary,
  newSecret,
  purgeExpired,
  revokeGrant,
  storeToken,
} from "./tokens.js";

/** Agent identities resolved by the gate, read back by the route's `authenticate`. */
const agentUsers = new WeakMap<Request, AuthUser>();
export const agentUserFor = (c: Context): AuthUser | null => agentUsers.get(c.req.raw) ?? null;
export const isAgentBearer = (header: string | undefined) =>
  header?.startsWith(`Bearer ${AGENT_TOKEN_PREFIX}`) === true;

/**
 * Agent token gate for /api/*. Runs before every route: an `ssm_` bearer only reaches the routes listed in
 * shared/agentAccess.ts, with its scope, its own rate limit and an activity row per request. Session-issuing
 * routes (/api/auth/*) are never listed, so an agent token can never be exchanged for a desktop JWT.
 */
export function registerAgentGate(
  app: Hono,
  pool: Dependencies["pool"],
  config: AgentAccessConfig,
  clientIp: ClientIpConfig,
) {
  // Per grant, counted only after the token is authenticated (random tokens cannot fill it).
  const perGrant = new FixedWindowLimiter(240, 60000);
  // Failed `ssm_` bearers per client IP: checked before any database lookup.
  const failures = new FixedWindowLimiter(30, 600000);
  const tooMany = (c: Context, limiter: FixedWindowLimiter, key: string) => {
    c.header("Retry-After", String(limiter.retryAfter(key)));
    return refuse(429, "Demasiadas solicitudes del agente", { code: "rate_limited" });
  };
  app.use("/api/*", async (c, next) => {
    const header = c.req.header("Authorization");
    if (!isAgentBearer(header)) return next();
    if (!config.enabled || !config.mcpUrl) return refuse(401, "No autorizado");
    const route = matchAgentRoute(c.req.method, c.req.path);
    if (!route) return refuse(403, "Esta ruta no admite tokens de agente", { code: "agent_route_forbidden" });
    const ip = resolveClientIp(socketAddress(c.env), (name) => c.req.header(name), clientIp);
    if (failures.exceeded(ip)) return tooMany(c, failures, ip);
    const secret = header!.slice(7);
    // Malformed tokens never reach the database.
    const user = isAgentBearerToken(secret) ? await authenticateAgentToken(pool, secret, config.mcpUrl) : null;
    if (!user?.agent) {
      failures.take(ip);
      return refuse(401, "Token de agente inválido o revocado");
    }
    // A temporary password stops the account's agents too, until its owner replaces it.
    if (user.mustChangePassword) return c.json(PASSWORD_CHANGE_REQUIRED_BODY, 403);
    if (!perGrant.take(user.agent.grantId)) return tooMany(c, perGrant, user.agent.grantId);
    if (!scopeAllows(user.agent.scope, route.scope))
      return refuse(403, "El acceso concedido es de solo lectura", { code: "insufficient_scope" });
    agentUsers.set(c.req.raw, user);
    await next();
    try {
      await pool.query(
        `INSERT INTO agent_activity (organization_id,user_id,grant_id,tool,client_label,method,route,status) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [
          user.organizationId,
          user.id,
          user.agent.grantId,
          safeAgentLabel(c.req.header(AGENT_TOOL_HEADER)),
          safeAgentLabel(c.req.header(AGENT_CLIENT_HEADER)),
          route.method,
          route.path,
          c.res.status,
        ],
      );
    } catch (error) {
      console.error("Agent activity log failed:", error instanceof Error ? error.name : "UnknownError");
    }
  });
}

const DISABLED = {
  error: "El acceso remoto de agentes no está habilitado en este servidor",
  code: "agent_access_disabled",
};
const READ_ONLY_ROLE = "Tu rol solo permite tokens de solo lectura";
const LIVE_GRANT = "revoked_at IS NULL AND (expires_at IS NULL OR expires_at>clock_timestamp())";

/** Desktop management of agent access: personal tokens, OAuth connections and activity (JWT sessions only). */
export function registerAgentAccessRoutes(app: Hono, deps: Dependencies, config: AgentAccessConfig) {
  const { pool } = deps;
  const api = orgRoutes(app, deps);
  const session = { access: "member", sessionOnly: true } as const;
  const requireEnabled = () => config.enabled || refuse(404, DISABLED);

  api.get("/api/agent-access/status", session, async () => {
    const status: AgentAccessStatus = {
      enabled: config.enabled,
      oauthEnabled: Boolean(config.enabled && config.oauth),
      ...(config.enabled ? { mcpUrl: config.mcpUrl } : {}),
    };
    return { success: true, ...status };
  });
  /** Only for agent tokens: lets the MCP service validate a bearer and pick the tools it may list. */
  api.get("/api/agent-access/whoami", { access: "member" }, async ({ user }) => {
    const { agent, role, name: userName, organizationName, permissions } = user;
    if (!agent) return refuse(401, "No autorizado");
    const identity: AgentIdentity = { scope: agent.scope, role, userName, organizationName, permissions };
    return { success: true, ...identity };
  });
  api.get("/api/agent-access/grants", session, async ({ user }) => {
    requireEnabled();
    const sql = `SELECT * FROM agent_grants WHERE organization_id=$1 AND user_id=$2 AND ${LIVE_GRANT} ORDER BY created_at DESC`;
    return { success: true, grants: (await many(pool, sql, [user.organizationId, user.id])).map(grantSummary) };
  });
  api.post("/api/agent-access/grants", session, async ({ c, user, body, tx }) => {
    if (!config.enabled || !config.mcpUrl) return refuse(404, DISABLED);
    const { mcpUrl: resource } = config;
    const { name: label, scope, expiresInDays: days } = await body();
    const name = typeof label === "string" ? label.trim() : "";
    if (
      !name ||
      name.length > AGENT_GRANT_LIMITS.name ||
      (scope !== "read" && scope !== "write") ||
      !(AGENT_GRANT_LIMITS.expiresInDays as readonly number[]).includes(days)
    )
      return refuse(400, "Nombre, alcance (read/write) y vigencia (30, 90 o 365 días) requeridos");
    if (scope === "write" && !mayGrantWrite(user)) refuse(403, READ_ONLY_ROLE);
    const create = async (db: PoolClient) => {
      // Serializes creations per user so the active-token cap cannot be raced.
      await advisoryLock(db, `solarsim-agent-grants:${user.id}`);
      const sql = `SELECT count(*)::int AS n FROM agent_grants WHERE user_id=$1 AND ${LIVE_GRANT}`;
      if ((await one(db, sql, [user.id]))!.n >= AGENT_GRANT_LIMITS.perUser)
        refuse(409, "Límite de accesos activos alcanzado; revoca alguno");
      const token = newSecret("pat");
      const expiresAt = new Date(Date.now() + days * 86400000);
      const tokenPrefix = token.slice(0, 14);
      const grantId = await createGrant(db, { user, kind: "token", name, scope, resource, expiresAt, tokenPrefix });
      await storeToken(db, grantId, "pat", token, expiresAt);
      const row = (await one(db, "SELECT * FROM agent_grants WHERE id=$1", [grantId]))!;
      await purgeExpired(db);
      return { grant: grantSummary(row), token };
    };
    // The secret is returned once and never again: only its hash is stored.
    const created = await tx(create, {
      access: scope === "write" ? EDIT_ANY_MODULE : "member",
      denied: (status) => (status === 403 ? READ_ONLY_ROLE : undefined),
    });
    return c.json({ success: true, ...created }, 201);
  });
  api.delete("/api/agent-access/grants/:id", session, async ({ user, id, tx }) => {
    requireEnabled();
    // Revocation is terminal and idempotent, so it needs no baseVersion: no concurrent edit can be lost.
    // Revalidate current membership inside the transaction; revoking another member's grant also revalidates ADMIN.
    return tx(
      async (db) => {
        const sql =
          "SELECT id,user_id FROM agent_grants WHERE id=$1 AND organization_id=$2 AND revoked_at IS NULL FOR UPDATE";
        const row = await one(db, sql, [id, user.organizationId]);
        if (!row) return refuse(404, "Acceso no encontrado");
        if (row.user_id !== user.id) {
          if (!isAdminRole(user.role)) return refuse(404, "Acceso no encontrado");
          const denied = await lockOrganizationAdmin(db, user);
          if (denied) return refuse(denied, "Permisos cambiaron");
        }
        await revokeGrant(db, row.id);
        return { success: true };
      },
      { access: "member" },
    );
  });
  api.get("/api/agent-access/activity", session, async ({ c, user }) => {
    requireEnabled();
    // Members see their own agents; administrators audit the whole organization.
    const all = isAdminRole(user.role) && c.req.query("scope") === "organization";
    const rows = await many(
      pool,
      `SELECT a.*,u.name AS user_name,g.name AS grant_name FROM agent_activity a
       LEFT JOIN users u ON u.id=a.user_id LEFT JOIN agent_grants g ON g.id=a.grant_id
       WHERE a.organization_id=$1 AND ($2::boolean OR a.user_id=$3) ORDER BY a.id DESC LIMIT 200`,
      [user.organizationId, all, user.id],
    );
    const entry = (r: Row): AgentActivityEntry => ({
      id: String(r.id),
      userName: r.user_name ?? "",
      grantName: r.grant_name,
      tool: r.tool,
      clientLabel: r.client_label,
      method: r.method,
      route: r.route,
      status: r.status,
      createdAt: r.created_at.toISOString(),
    });
    return { success: true, activity: rows.map(entry) };
  });
}
