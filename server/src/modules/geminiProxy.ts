import type { Hono } from "hono";
import type { AiKeyVault } from "../aiKeyVault.js";
import type { Dependencies } from "../dependencies.js";
import {
  createAiForwarder,
  latin1,
  parseUpstreamError,
  registerModelRoutes,
  unsupported,
  type AiProxyDialect,
  type AiProxyOptions,
  type ProxyError,
  type StreamFilter,
} from "./aiProxy.js";
import {
  AI_PROXY_REASONS,
  GEMINI_MODEL_ID,
  GEMINI_PROXY_BASE,
  geminiErrorBody,
} from "../../../shared/organizationAi.js";

const failure = (code: number, status: string, message: string, reasons?: string[]): ProxyError => ({
  status: code,
  body: geminiErrorBody(code, status, message, reasons),
});

/** Removes the key, and anything that looks like one, from text written by Google. */
const scrub = (text: string, apiKey: string) =>
  text
    .replaceAll(apiKey, "[clave]")
    .replace(/api_key:[^\s'"]+/gi, "[clave]")
    .replace(/AIza[\w-]{10,}/g, "[clave]");

/**
 * Google's error → what the member receives: status, message and reasons, never the raw body. A rejected key becomes 424
 * (401 is reserved for the session and would start a token renewal in the client).
 */
function translateError(code: number, text: string, apiKey: string): ProxyError {
  const error = parseUpstreamError(text);
  const message = typeof error?.message === "string" ? error.message : "";
  const reasons: string[] = (Array.isArray(error?.details) ? error.details : [])
    .map((d: any) => d?.reason)
    .filter((r: unknown) => typeof r === "string" && /^[A-Z_]{1,64}$/.test(r));
  if (
    code === 401 ||
    ((code === 400 || code === 403) &&
      (reasons.some((r) => /^(API_KEY_|CONSUMER_|SERVICE_DISABLED$)/.test(r)) || /api[ _]key/i.test(message)))
  )
    return failure(424, "FAILED_PRECONDITION", "Google rechazó la clave de IA de la organización.", [
      AI_PROXY_REASONS.keyRejected,
    ]);
  const status = code >= 400 && code < 600 ? code : 502;
  return failure(
    status,
    /^[A-Z_]{1,64}$/.test(error?.status) ? error.status : "UNKNOWN",
    scrub(message, apiKey).slice(0, 600) || `Google Gemini respondió HTTP ${code}.`,
    reasons,
  );
}

/** Byte filter that replaces the key even when it is split between chunks; it only holds back a possible beginning. */
function keyFilter(apiKey: string): StreamFilter {
  let held = "";
  return {
    push(chunk) {
      const text = (held + latin1.decode(chunk)).replaceAll(apiKey, "[clave]");
      let keep = Math.min(apiKey.length - 1, text.length);
      while (keep > 0 && !apiKey.startsWith(text.slice(-keep))) keep--;
      held = keep ? text.slice(-keep) : "";
      return latin1.encode(keep ? text.slice(0, -keep) : text);
    },
    end: () => latin1.encode(held),
  };
}

const dialect: AiProxyDialect = {
  provider: "gemini",
  upstream: "https://generativelanguage.googleapis.com/v1beta",
  headers: (apiKey) => ({ "x-goog-api-key": apiKey }),
  busy: failure(429, "RESOURCE_EXHAUSTED", "Demasiadas solicitudes de IA a la vez. Espera un momento.", [
    AI_PROXY_REASONS.busy,
  ]),
  keyMissing: failure(409, "FAILED_PRECONDITION", "La organización no tiene una clave de IA configurada.", [
    AI_PROXY_REASONS.keyMissing,
  ]),
  timeout: failure(504, "DEADLINE_EXCEEDED", "Google Gemini tardó demasiado en responder."),
  unreachable: failure(502, "UNAVAILABLE", "El servidor no pudo conectar con Google Gemini."),
  translateError,
  errorEvent: (body) => `data: ${JSON.stringify(body)}\n\n`,
  scrub,
  streamFilter: keyFilter,
};

/**
 * Narrow Gemini proxy (ADR 0014): members call with their session and the API adds the key of their organization. Fixed
 * host and version; only generateContent, streamGenerateContent and models list/get. Nothing from the caller reaches
 * Google except the model id, the paging parameters and the JSON body, and nothing of it is logged.
 */
export function registerGeminiProxyRoutes(
  app: Hono,
  deps: Dependencies,
  vault: AiKeyVault,
  options: AiProxyOptions = {},
): void {
  const forward = createAiForwarder(deps, vault, dialect, options);
  const models = `${GEMINI_PROXY_BASE}/v1beta/models`;
  registerModelRoutes(app, forward, {
    route: models,
    path: "/models",
    modelId: GEMINI_MODEL_ID,
    paging: { pageSize: /^\d{1,4}$/, pageToken: /^[\w\-+/=.~]{1,1024}$/ },
  });
  app.post(`${models}/:call`, (c) => {
    const [model, action, ...rest] = c.req.param("call").split(":");
    const stream = action === "streamGenerateContent";
    if (rest.length || !GEMINI_MODEL_ID.test(model) || !(stream || action === "generateContent")) return unsupported();
    return forward(c, { method: "POST", path: `/models/${model}:${action}${stream ? "?alt=sse" : ""}`, stream });
  });
}
