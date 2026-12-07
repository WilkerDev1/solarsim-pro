import type { Context, Hono } from "hono";
import type { AiKeyVault } from "../aiKeyVault.js";
import type { Dependencies } from "../dependencies.js";
import {
  createAiForwarder,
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

export type GeminiProxyOptions = AiProxyOptions;

const failure = (
  code: number,
  status: string,
  message: string,
  reasons?: string[],
): ProxyError => ({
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
function translateError(
  code: number,
  text: string,
  apiKey: string,
): ProxyError {
  let error: any;
  try {
    const parsed = JSON.parse(text);
    error = (Array.isArray(parsed) ? parsed[0] : parsed)?.error;
  } catch {
    /* Not Google's JSON: nothing of it is forwarded. */
  }
  const message = typeof error?.message === "string" ? error.message : "";
  const reasons: string[] = (Array.isArray(error?.details) ? error.details : [])
    .map((d: any) => d?.reason)
    .filter((r: unknown) => typeof r === "string" && /^[A-Z_]{1,64}$/.test(r));
  if (
    code === 401 ||
    ((code === 400 || code === 403) &&
      (reasons.some((r) => /^(API_KEY_|CONSUMER_|SERVICE_DISABLED$)/.test(r)) ||
        /api[ _]key/i.test(message)))
  )
    return failure(
      424,
      "FAILED_PRECONDITION",
      "Google rechazó la clave de IA de la organización.",
      [AI_PROXY_REASONS.keyRejected],
    );
  const status = code >= 400 && code < 600 ? code : 502;
  return failure(
    status,
    /^[A-Z_]{1,64}$/.test(error?.status) ? error.status : "UNKNOWN",
    scrub(message, apiKey).slice(0, 600) ||
      `Google Gemini respondió HTTP ${code}.`,
    reasons,
  );
}

/** Byte filter that replaces the key even when it is split between chunks; it only holds back a possible beginning. */
function keyFilter(apiKey: string): StreamFilter {
  let held = "";
  const bytes = (text: string) => new Uint8Array(Buffer.from(text, "latin1"));
  return {
    push(chunk) {
      const text = (held + Buffer.from(chunk).toString("latin1")).replaceAll(
        apiKey,
        "[clave]",
      );
      let keep = Math.min(apiKey.length - 1, text.length);
      while (keep > 0 && !apiKey.startsWith(text.slice(-keep))) keep--;
      held = keep ? text.slice(-keep) : "";
      return bytes(keep ? text.slice(0, -keep) : text);
    },
    end: () => bytes(held),
  };
}

const dialect: AiProxyDialect = {
  provider: "gemini",
  upstream: "https://generativelanguage.googleapis.com/v1beta",
  headers: (apiKey) => ({ "x-goog-api-key": apiKey }),
  busy: failure(
    429,
    "RESOURCE_EXHAUSTED",
    "Demasiadas solicitudes de IA a la vez. Espera un momento.",
    [AI_PROXY_REASONS.busy],
  ),
  keyMissing: failure(
    409,
    "FAILED_PRECONDITION",
    "La organización no tiene una clave de IA configurada.",
    [AI_PROXY_REASONS.keyMissing],
  ),
  timeout: failure(
    504,
    "DEADLINE_EXCEEDED",
    "Google Gemini tardó demasiado en responder.",
  ),
  unreachable: failure(
    502,
    "UNAVAILABLE",
    "El servidor no pudo conectar con Google Gemini.",
  ),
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
  options: GeminiProxyOptions = {},
): void {
  const forward = createAiForwarder(deps, vault, dialect, options);
  const models = `${GEMINI_PROXY_BASE}/v1beta/models`;
  const invalid = (c: Context) =>
    c.json({ error: "Operación de IA no admitida" }, 404);
  app.get(models, (c) => {
    const query = new URLSearchParams();
    const pageSize = c.req.query("pageSize");
    const pageToken = c.req.query("pageToken");
    if (
      (pageSize && !/^\d{1,4}$/.test(pageSize)) ||
      (pageToken && !/^[\w\-+/=.~]{1,1024}$/.test(pageToken))
    )
      return c.json({ error: "Paginación inválida" }, 400);
    if (pageSize) query.set("pageSize", pageSize);
    if (pageToken) query.set("pageToken", pageToken);
    return forward(c, {
      method: "GET",
      path: `/models${query.size ? `?${query}` : ""}`,
    });
  });
  app.get(`${models}/:model`, (c) => {
    const model = c.req.param("model");
    return GEMINI_MODEL_ID.test(model)
      ? forward(c, { method: "GET", path: `/models/${model}` })
      : invalid(c);
  });
  app.post(`${models}/:call`, (c) => {
    const [model, action, ...rest] = c.req.param("call").split(":");
    if (rest.length || !GEMINI_MODEL_ID.test(model)) return invalid(c);
    if (action === "generateContent")
      return forward(c, {
        method: "POST",
        path: `/models/${model}:generateContent`,
      });
    if (action === "streamGenerateContent")
      return forward(c, {
        method: "POST",
        path: `/models/${model}:streamGenerateContent?alt=sse`,
        stream: true,
      });
    return invalid(c);
  });
}
