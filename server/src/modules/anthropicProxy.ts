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
  ANTHROPIC_MODEL_ID,
  ANTHROPIC_PROXY_BASE,
  anthropicErrorBody,
} from "../../../shared/organizationAi.js";

export type AnthropicProxyOptions = AiProxyOptions;

/** The one `@anthropic-ai/sdk` sends; only used when the caller sends none or a malformed one. */
const DEFAULT_VERSION = "2026-10-21";
const MAX_BETA_LENGTH = 256;
/** Longest run held back while it may still be a key; the keys the API stores are shorter. */
const MAX_HELD = 1024;
const MASK = "[clave]";

const failure = (
  status: number,
  type: string,
  message: string,
  ...reasons: string[]
): ProxyError => ({
  status,
  body: anthropicErrorBody(type, message, ...reasons),
});

/** Removes the key, and anything that looks like one, from text written by Anthropic. */
const scrub = (text: string, apiKey: string) =>
  text.replaceAll(apiKey, MASK).replace(/sk-ant-[A-Za-z0-9_-]{10,}/g, MASK);

/**
 * Anthropic's error → what the member receives: status, type, message and `error_code` (as a reason), never the raw body.
 * A problem with the key or its account becomes 424, whatever the original status: 401 is reserved for the session.
 */
function translateError(
  code: number,
  text: string,
  apiKey: string,
): ProxyError {
  let error: any;
  try {
    error = JSON.parse(text)?.error;
  } catch {
    /* Not Anthropic's JSON: nothing of it is forwarded. */
  }
  const word = (value: unknown) =>
    typeof value === "string" && /^[a-z_]{1,64}$/.test(value) ? value : "";
  const message = typeof error?.message === "string" ? error.message : "";
  const type = word(error?.type);
  const errorCode = word(error?.details?.error_code);
  if (
    code === 401 ||
    code === 402 ||
    type === "authentication_error" ||
    type === "billing_error" ||
    errorCode === "organization_on_hold" ||
    // A 403 may also be about the model or the region: that one keeps its status and its message.
    (code === 403 && /api[ _-]?key|credential|billing/i.test(message)) ||
    ((code === 400 || code === 403) &&
      /credit balance|organization has been disabled/i.test(message))
  )
    return failure(
      424,
      "organization_key_error",
      "Anthropic rechazó la clave de IA de la organización.",
      AI_PROXY_REASONS.keyRejected,
    );
  return failure(
    code >= 400 && code < 600 ? code : 502,
    type || "api_error",
    scrub(message, apiKey).slice(0, 600) || `Anthropic respondió HTTP ${code}.`,
    ...(errorCode ? [errorCode] : []),
  );
}

/**
 * Removes from the stream the key and anything that looks like one, also when it is split between chunks. It only holds
 * back a run that may still be growing into a key; one longer than any key is masked and the rest of it dropped.
 */
function keyFilter(apiKey: string): StreamFilter {
  let held = "";
  let dropping = false;
  const bytes = (text: string) => new Uint8Array(Buffer.from(text, "latin1"));
  return {
    push(chunk) {
      let text = held + Buffer.from(chunk).toString("latin1");
      held = "";
      if (dropping) {
        text = text.replace(/^[A-Za-z0-9._-]+/, "");
        if (!text) return bytes("");
        dropping = false;
      }
      const start = text.search(
        /(?:sk-ant-[A-Za-z0-9._-]*|sk-ant|sk-an|sk-a|sk-|sk|s)$/,
      );
      if (start < 0) return bytes(scrub(text, apiKey));
      const ready = scrub(text.slice(0, start), apiKey);
      if (text.length - start <= MAX_HELD) {
        held = text.slice(start);
        return bytes(ready);
      }
      dropping = true;
      return bytes(ready + MASK);
    },
    end: () => bytes(scrub(held, apiKey)),
  };
}

/** The only two headers of the caller that count, and only if they are well formed. */
function callerHeaders(c: Context): Record<string, string> {
  const version = c.req.header("anthropic-version") ?? "";
  const beta = c.req.header("anthropic-beta") ?? "";
  const tokens = beta.split(",").map((token) => token.trim());
  return {
    "anthropic-version": /^\d{4}-\d{2}-\d{2}$/.test(version)
      ? version
      : DEFAULT_VERSION,
    ...(beta.length <= MAX_BETA_LENGTH &&
    tokens.every((token) => /^[a-z0-9-]{2,64}$/.test(token))
      ? { "anthropic-beta": tokens.join(",") }
      : {}),
  };
}

const dialect: AiProxyDialect = {
  provider: "anthropic",
  upstream: "https://api.anthropic.com",
  headers: (apiKey, c) => ({
    Authorization: `Bearer ${apiKey}`,
    ...callerHeaders(c),
  }),
  busy: failure(
    429,
    "rate_limit_error",
    "Demasiadas solicitudes de IA a la vez. Espera un momento.",
    AI_PROXY_REASONS.busy,
  ),
  keyMissing: failure(
    409,
    "organization_key_error",
    "La organización no tiene una clave de IA de Anthropic configurada.",
    AI_PROXY_REASONS.keyMissing,
  ),
  timeout: failure(
    504,
    "timeout_error",
    "Anthropic tardó demasiado en responder.",
  ),
  unreachable: failure(
    502,
    "api_error",
    "El servidor no pudo conectar con Anthropic.",
  ),
  interrupted: failure(
    502,
    "api_error",
    "La respuesta de Anthropic se interrumpió.",
  ),
  translateError,
  errorEvent: (body) => `event: error\ndata: ${JSON.stringify(body)}\n\n`,
  scrub,
  streamFilter: keyFilter,
};

/** Streaming is a field of the body, not a route. Only that field is read; the body is forwarded byte by byte. */
function wantsStream(body: ArrayBuffer): boolean | ProxyError {
  try {
    const parsed = JSON.parse(new TextDecoder().decode(body));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed))
      return parsed.stream === true;
  } catch {
    /* The message of the SyntaxError quotes the body. */
  }
  return failure(400, "invalid_request_error", "Se requiere un objeto JSON.");
}

/**
 * Narrow Anthropic proxy (ADR 0014): members call with their session and the API adds the key of their organization.
 * Fixed host; only create a message and list or get models. Nothing from the caller reaches Anthropic except the model
 * id, the paging parameters, the two `anthropic-*` headers above and the JSON body, and nothing of it is logged.
 */
export function registerAnthropicProxyRoutes(
  app: Hono,
  deps: Dependencies,
  vault: AiKeyVault,
  options: AnthropicProxyOptions = {},
): void {
  const forward = createAiForwarder(deps, vault, dialect, options);
  const models = `${ANTHROPIC_PROXY_BASE}/v1/models`;
  app.post(`${ANTHROPIC_PROXY_BASE}/v1/messages`, (c) =>
    forward(c, { method: "POST", path: "/v1/messages", stream: wantsStream }),
  );
  app.get(models, (c) => {
    const query = new URLSearchParams();
    for (const [name, format] of [
      ["limit", /^\d{1,4}$/],
      ["after_id", /^[\w.:-]{1,256}$/],
      ["before_id", /^[\w.:-]{1,256}$/],
    ] as const) {
      const value = c.req.query(name);
      if (!value) continue;
      if (!format.test(value))
        return c.json({ error: "Paginación inválida" }, 400);
      query.set(name, value);
    }
    return forward(c, {
      method: "GET",
      path: `/v1/models${query.size ? `?${query}` : ""}`,
    });
  });
  app.get(`${models}/:model`, (c) => {
    const model = c.req.param("model");
    return ANTHROPIC_MODEL_ID.test(model)
      ? forward(c, { method: "GET", path: `/v1/models/${model}` })
      : c.json({ error: "Operación de IA no admitida" }, 404);
  });
}
