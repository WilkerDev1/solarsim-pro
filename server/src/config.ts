import {
  parseClientIpHeader,
  parseTrustedProxies,
  type ClientIpConfig,
} from "../../shared/clientIp.js";
import {
  DEFAULT_MIN_CLIENT_VERSION,
  isStableSemver,
} from "../../shared/clientVersion.js";
/** Remote agent access (docs/MCP_REMOTE.md). Disabled unless MCP_REMOTE_ENABLED=true. */
export interface AgentAccessConfig {
  enabled: boolean;
  /** Canonical URL of the remote MCP endpoint (RFC 8707 resource): the audience of every agent token. */
  mcpUrl?: string;
  /** OAuth 2.1 authorization server on this API (MCP_OAUTH_ENABLED=true); `issuer` is API_PUBLIC_URL. */
  oauth?: { issuer: string };
}
const isLoopback = (host: string) =>
  host === "127.0.0.1" || host === "localhost" || host === "[::1]";
function publicUrl(name: string, value: unknown, originOnly: boolean): string {
  let url: URL;
  try {
    url = new URL(String(value ?? ""));
  } catch {
    throw new Error(`${name} must be an absolute URL.`);
  }
  if (
    !(
      url.protocol === "https:" ||
      (url.protocol === "http:" && isLoopback(url.hostname))
    ) ||
    url.search ||
    url.hash ||
    url.username ||
    url.password ||
    (originOnly && url.pathname !== "/")
  )
    throw new Error(
      `${name} must be an https URL${originOnly ? " without a path" : ""}, query or fragment (http only on loopback).`,
    );
  return originOnly
    ? url.origin
    : `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}
const flag = (value: unknown) => value === "true" || value === "1";
/** A misconfiguration fails at startup; disabled means no agent route, token or OAuth endpoint exists at all. */
export function parseAgentAccessConfig(
  env: NodeJS.ProcessEnv = process.env,
): AgentAccessConfig {
  if (!flag(env.MCP_REMOTE_ENABLED)) {
    if (flag(env.MCP_OAUTH_ENABLED))
      throw new Error("MCP_OAUTH_ENABLED requires MCP_REMOTE_ENABLED=true.");
    return { enabled: false };
  }
  const mcpUrl = publicUrl("MCP_REMOTE_URL", env.MCP_REMOTE_URL, false);
  return {
    enabled: true,
    mcpUrl,
    ...(flag(env.MCP_OAUTH_ENABLED)
      ? {
          oauth: {
            issuer: publicUrl("API_PUBLIC_URL", env.API_PUBLIC_URL, true),
          },
        }
      : {}),
  };
}
export interface ServerConfig {
  jwtSecret: string;
  /** Optional dedicated secret for the organization AI keys (ADR 0014); without it they derive from jwtSecret. */
  aiKeyEncryptionSecret?: string;
  minClientVersion: string;
  agentAccess: AgentAccessConfig;
  /** Client IP for rate limits: socket only unless TRUSTED_PROXIES and CLIENT_IP_HEADER are set. */
  clientIp: ClientIpConfig;
  /** Assertion only (PRIMARY_ORGANIZATION_ID): startup fails if the marked primary organization differs. */
  primaryOrganizationId?: string;
  /** Days after a token's issue time during which `/api/auth/refresh` still renews it (REFRESH_WINDOW_DAYS). */
  refreshWindowDays: number;
  /** ALLOW_UNCONFIGURED_PRIMARY=true: staging, development and tests may start with no primary marked (503 on sign-in). */
  allowUnconfiguredPrimary: boolean;
  port: number;
  database: {
    host: string;
    port: number;
    user: string;
    password: string;
    database: string;
  };
}
export function assertJwtSecret(secret: unknown): asserts secret is string {
  if (
    typeof secret !== "string" ||
    secret.length < 32 ||
    secret === "solarsim_enterprise_jwt_secret_key_2026"
  )
    throw new Error(
      "JWT_SECRET must be a private random secret of at least 32 characters; public defaults are rejected.",
    );
}
/** `AI_KEY_ENCRYPTION_SECRET` is optional (empty means absent); a short one fails at startup. */
export function parseAiKeyEncryptionSecret(value: unknown): string | undefined {
  if (value === undefined || value === "") return undefined;
  if (typeof value !== "string" || value.length < 32)
    throw new Error(
      "AI_KEY_ENCRYPTION_SECRET must be a private random secret of at least 32 characters.",
    );
  return value;
}
/** `MIN_CLIENT_VERSION` must be a stable semver (major.minor.patch); an empty value means the default. A typo fails at startup, never at runtime. */
export function parseMinClientVersion(value: unknown): string {
  if (value === undefined || value === "") return DEFAULT_MIN_CLIENT_VERSION;
  if (typeof value !== "string" || !isStableSemver(value))
    throw new Error(
      "MIN_CLIENT_VERSION must be a semver such as 2.7.1 (major.minor.patch).",
    );
  return value;
}
/** Database settings alone: what the operations CLIs (`src/cli/`) need, without JWT_SECRET. */
export function readDatabaseConfig(
  env: NodeJS.ProcessEnv = process.env,
): ServerConfig["database"] {
  if (!env.DB_PASSWORD || env.DB_PASSWORD === "solarsim_secret_2026")
    throw new Error("DB_PASSWORD is required; public defaults are rejected.");
  const dbPort = Number(env.DB_PORT ?? 5432);
  if (!Number.isInteger(dbPort) || dbPort <= 0 || dbPort > 65535)
    throw new Error("Invalid server or database port.");
  return {
    host: env.DB_HOST ?? "solarsim-db",
    port: dbPort,
    user: env.DB_USER ?? "solarsim_user",
    password: env.DB_PASSWORD,
    database: env.DB_NAME ?? "solarsim_prod",
  };
}
/**
 * `PRIMARY_ORGANIZATION_ID` is only an assertion: startup fails when it does not match the organization marked primary
 * in the database. It never chooses one. The API itself accepts it empty (staging, tests); the production compose file
 * requires it.
 */
export function parsePrimaryOrganizationId(value: unknown): string | undefined {
  if (value === undefined || value === "") return undefined;
  if (typeof value !== "string" || !/^[A-Za-z0-9._:-]{1,255}$/.test(value))
    throw new Error("PRIMARY_ORGANIZATION_ID must be an organization id.");
  return value;
}
/** Default of REFRESH_WINDOW_DAYS: how long an expired session can still be renewed. */
export const DEFAULT_REFRESH_WINDOW_DAYS = 30;
/** REFRESH_WINDOW_DAYS: whole days from 1 to 365; anything else stops startup instead of guessing. */
export function parseRefreshWindowDays(value: unknown): number {
  if (value === undefined || value === "") return DEFAULT_REFRESH_WINDOW_DAYS;
  const days =
    typeof value === "string" && /^\d+$/.test(value) ? Number(value) : NaN;
  if (!Number.isSafeInteger(days) || days < 1 || days > 365)
    throw new Error(
      "REFRESH_WINDOW_DAYS must be a whole number of days between 1 and 365.",
    );
  return days;
}
/**
 * `ALLOW_UNCONFIGURED_PRIMARY`: absent or empty is false (production: the API does not start without a marked primary
 * organization); only `true`/`1` allow it and `false`/`0` are explicit; anything else fails at startup.
 */
export function parseAllowUnconfiguredPrimary(value: unknown): boolean {
  if (value === undefined || value === "" || value === "false" || value === "0")
    return false;
  if (value === "true" || value === "1") return true;
  throw new Error("ALLOW_UNCONFIGURED_PRIMARY must be true or false.");
}
export function readConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  assertJwtSecret(env.JWT_SECRET);
  const database = readDatabaseConfig(env);
  const port = Number(env.PORT ?? 3000);
  if (!Number.isInteger(port) || port <= 0 || port > 65535)
    throw new Error("Invalid server or database port.");
  return {
    jwtSecret: env.JWT_SECRET,
    aiKeyEncryptionSecret: parseAiKeyEncryptionSecret(
      env.AI_KEY_ENCRYPTION_SECRET,
    ),
    minClientVersion: parseMinClientVersion(env.MIN_CLIENT_VERSION),
    agentAccess: parseAgentAccessConfig(env),
    clientIp: {
      trustedProxies: parseTrustedProxies(env.TRUSTED_PROXIES),
      header: parseClientIpHeader(env.CLIENT_IP_HEADER),
    },
    primaryOrganizationId: parsePrimaryOrganizationId(
      env.PRIMARY_ORGANIZATION_ID,
    ),
    refreshWindowDays: parseRefreshWindowDays(env.REFRESH_WINDOW_DAYS),
    allowUnconfiguredPrimary: parseAllowUnconfiguredPrimary(
      env.ALLOW_UNCONFIGURED_PRIMARY,
    ),
    port,
    database,
  };
}
