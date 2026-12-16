import { registerFolderRoutes } from "./modules/folders.js";
import { registerClientRoutes } from "./modules/clients.js";
import { registerQuotationRoutes } from "./modules/quotations.js";
import { registerQuotationLibraryRoutes } from "./modules/quotationLibrary.js";
import { registerEquipmentAssetRoutes } from "./modules/equipmentAssets.js";
import { UnknownDocumentAssetError, registerDocumentAssetRoutes } from "./modules/documentAssets.js";
import { UNKNOWN_DOCUMENT_ASSET } from "../../shared/documentAssets.js";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { logger } from "hono/logger";
import { bodyLimit } from "hono/body-limit";
import { HTTPException } from "hono/http-exception";
import type { Pool } from "pg";
import { CLIENT_HEADER } from "../../shared/clientVersion.js";
import {
  assertJwtSecret,
  DEFAULT_REFRESH_WINDOW_DAYS,
  parseMinClientVersion,
  type AgentAccessConfig,
} from "./config.js";
import { registerAgentAccessRoutes, registerAgentGate } from "./modules/agentAccess/routes.js";
import { registerOAuthRoutes } from "./modules/agentAccess/oauth.js";
import type { ClientIpConfig } from "../../shared/clientIp.js";
import { Refusal } from "./http/orgRoute.js";
import { registerClientVersionGate } from "./clientVersionGate.js";
import { createAuthenticator, PasswordChangeRequiredError } from "./security.js";
import { PASSWORD_CHANGE_REQUIRED_BODY } from "../../shared/accounts.js";
import { registerAccountRoutes } from "./modules/account.js";
import { registerAuthRoutes } from "./modules/auth.js";
import { registerUsersRoutes } from "./modules/users.js";
import { registerProjectsRoutes } from "./modules/projects.js";
import { ProposalLockedError } from "./modules/projectRepository.js";
import { PROPOSAL_LOCKED_MESSAGE } from "../../shared/permissions.js";
import { registerProjectAttachmentRoutes } from "./modules/projectAttachments.js";
import { registerEquipmentRoutes } from "./modules/equipment.js";
import { registerEquipmentPriceRoutes } from "./modules/equipmentPrices.js";
import { registerTariffsRoutes } from "./modules/tariffs.js";
import { registerNotificationsRoutes } from "./modules/notifications.js";
import { registerOrganizationRoutes } from "./modules/organization.js";
import { registerCompanyRoutes } from "./modules/companies.js";
import { createAiKeyVault } from "./aiKeyVault.js";
import { registerOrganizationAiKeyRoutes } from "./modules/organizationAiKey.js";
import type { AiProxyOptions } from "./modules/aiProxy.js";
import { registerGeminiProxyRoutes } from "./modules/geminiProxy.js";
import { registerAnthropicProxyRoutes } from "./modules/anthropicProxy.js";
import { AI_PROXY_MAX_BODY_BYTES, ANTHROPIC_PROXY_BASE, GEMINI_PROXY_BASE } from "../../shared/organizationAi.js";
/** Version of this API (`/api/health`, `/api/bootstrap`); `scripts/release.ts` rewrites the first `version:` here. */
export const API_INFO = { version: "2.20.0" } as const;
/** Import-safe composition root: tests inject an isolated pool; only index.ts starts HTTP. */
export function createApp(options: {
  pool: Pool;
  jwtSecret: string;
  logging?: boolean;
  /** Lowest accepted client (MIN_CLIENT_VERSION); defaults to the shared 2.7.1 floor. */
  minClientVersion?: string;
  /** Remote agent access (docs/MCP_REMOTE.md); disabled by default. */
  agentAccess?: AgentAccessConfig;
  /** Client IP for rate limits; by default only the socket address counts. */
  clientIp?: ClientIpConfig;
  /** Encrypts the organization AI keys; derived from jwtSecret when absent (ADR 0014). */
  aiKeyEncryptionSecret?: string;
  /** Gemini proxy: upstream transport and limits, injectable in tests. */
  geminiProxy?: AiProxyOptions;
  /** Anthropic proxy: same options. */
  anthropicProxy?: AiProxyOptions;
  /** REFRESH_WINDOW_DAYS (validated by `readConfig`); 30 days by default. */
  refreshWindowDays?: number;
}) {
  assertJwtSecret(options.jwtSecret);
  const minClientVersion = parseMinClientVersion(options.minClientVersion);
  const agentAccess = options.agentAccess ?? { enabled: false };
  const clientIp = options.clientIp ?? { trustedProxies: [] };
  const app = new Hono();
  const refreshWindowDays = options.refreshWindowDays ?? DEFAULT_REFRESH_WINDOW_DAYS;
  const deps = {
    ...options,
    refreshWindowDays,
    authenticate: createAuthenticator(options.pool, options.jwtSecret, refreshWindowDays),
  };
  if (options.logging !== false) app.use("*", logger());
  app.use(
    "*",
    cors({
      origin: "*",
      allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
      allowHeaders: [
        "Content-Type",
        "Authorization",
        CLIENT_HEADER,
        // Read only by the Anthropic proxy.
        "anthropic-version",
        "anthropic-beta",
      ],
      exposeHeaders: ["X-Renewed-Token"],
      maxAge: 600,
    }),
  );
  registerClientVersionGate(app, minClientVersion);
  const limitBody = (mebibytes: number) =>
    bodyLimit({
      maxSize: mebibytes * 1024 * 1024,
      onError: (c) => c.json({ error: `La solicitud excede ${mebibytes} MiB` }, 413),
    });
  const standardBody = limitBody(20);
  // Scanner documents travel inline in base64 (a third larger than the file).
  const proxyBody = limitBody(AI_PROXY_MAX_BODY_BYTES / (1024 * 1024));
  const proxyBases = [`${GEMINI_PROXY_BASE}/`, `${ANTHROPIC_PROXY_BASE}/`];
  app.use("*", (c, next) =>
    (proxyBases.some((base) => c.req.path.startsWith(base)) ? proxyBody : standardBody)(c, next),
  );
  registerAgentGate(app, options.pool, agentAccess, clientIp);
  app.onError((error, c) => {
    if (error instanceof Refusal) return c.json(error.body, error.status);
    if (error instanceof PasswordChangeRequiredError) return c.json(PASSWORD_CHANGE_REQUIRED_BODY, 403);
    if (error instanceof HTTPException) return c.json({ error: error.message }, error.status);
    if (error instanceof SyntaxError) return c.json({ error: "JSON inválido" }, 400);
    // A locked proposal (migration 019) the route did not answer itself: the transaction was rolled back.
    if (error instanceof ProposalLockedError)
      return c.json({ error: PROPOSAL_LOCKED_MESSAGE, code: "proposal_locked", serverVersion: error.row.version }, 409);
    // The transaction was rolled back: nothing of the batch was written. The client retries with the images.
    if (error instanceof UnknownDocumentAssetError)
      return c.json(
        {
          error: "La propuesta usa una imagen que el servidor no tiene.",
          code: UNKNOWN_DOCUMENT_ASSET,
          missing: error.missing,
        },
        400,
      );
    console.error("API request failed:", error instanceof Error ? error.name : "UnknownError");
    return c.json({ error: "Error interno del servidor" }, 500);
  });
  app.get("/api/health", async (c) => {
    try {
      await options.pool.query("SELECT 1");
      return c.json({
        status: "ok",
        service: "SolarSim Pro Sync API",
        version: API_INFO.version,
        database: "connected",
      });
    } catch {
      return c.json({ status: "error", database: "disconnected" }, 503);
    }
  });
  registerAuthRoutes(app, deps, clientIp);
  registerCompanyRoutes(app, deps);
  registerUsersRoutes(app, deps);
  registerProjectsRoutes(app, deps);
  registerProjectAttachmentRoutes(app, deps);
  registerEquipmentRoutes(app, deps);
  registerEquipmentPriceRoutes(app, deps);
  registerFolderRoutes(app, deps);
  registerClientRoutes(app, deps);
  registerQuotationRoutes(app, deps);
  registerQuotationLibraryRoutes(app, deps);
  registerEquipmentAssetRoutes(app, deps);
  registerDocumentAssetRoutes(app, deps);
  registerTariffsRoutes(app, deps);
  registerNotificationsRoutes(app, deps);
  registerOrganizationRoutes(app, deps);
  const aiKeyVault = createAiKeyVault({
    jwtSecret: options.jwtSecret,
    encryptionSecret: options.aiKeyEncryptionSecret,
  });
  registerOrganizationAiKeyRoutes(app, deps, aiKeyVault);
  registerAccountRoutes(app, deps, {
    vault: aiKeyVault,
    minClientVersion,
    apiVersion: API_INFO.version,
  });
  registerGeminiProxyRoutes(app, deps, aiKeyVault, options.geminiProxy);
  registerAnthropicProxyRoutes(app, deps, aiKeyVault, options.anthropicProxy);
  registerAgentAccessRoutes(app, deps, agentAccess);
  registerOAuthRoutes(app, deps, agentAccess, clientIp);
  return app;
}
