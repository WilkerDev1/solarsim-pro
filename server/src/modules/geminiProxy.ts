import type { Context, Hono } from "hono";
import type { AiKeyVault } from "../aiKeyVault.js";
import type { Dependencies } from "../dependencies.js";
import { readOrganizationAiKey } from "./organizationAiKey.js";
import { FixedWindowLimiter } from "../../../shared/fixedWindowLimiter.js";
import {
  AI_PROXY_REASONS,
  GEMINI_MODEL_ID,
  GEMINI_PROXY_BASE,
  geminiErrorBody,
  type GeminiErrorBody,
} from "../../../shared/organizationAi.js";

const UPSTREAM = "https://generativelanguage.googleapis.com/v1beta";
const MAX_ERROR_BYTES = 64 * 1024;
const PING = new TextEncoder().encode(": ping\n\n");

export interface GeminiProxyOptions {
  /** Upstream transport (tests); the global `fetch` by default. */
  fetch?: typeof fetch;
  /** Requests per user and minute, of any kind. */
  ratePerMinute?: number;
  /** Calls in flight per user. */
  concurrentPerUser?: number;
  /** Streaming: how long to wait for Google's status before committing a 200 with heartbeats. */
  firstByteGraceMs?: number;
  /** Streaming: silence that triggers a heartbeat (an SSE comment). */
  heartbeatMs?: number;
  /** Without streaming: deadline, below the ~100 s at which Cloudflare cuts a response without bytes (524). */
  unaryTimeoutMs?: number;
  /** Streaming: total deadline. The app gives up earlier (120 s per assistant request). */
  streamTimeoutMs?: number;
}

type ProxyError = { status: number; body: GeminiErrorBody };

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
async function upstreamError(
  response: Response,
  apiKey: string,
): Promise<ProxyError> {
  let text = "";
  try {
    const reader = response.body?.getReader();
    const decoder = new TextDecoder();
    while (reader && text.length < MAX_ERROR_BYTES) {
      const { done, value } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
    }
    await reader?.cancel();
  } catch {
    /* An unreadable error body still has a status. */
  }
  let error: any;
  try {
    const parsed = JSON.parse(text);
    error = (Array.isArray(parsed) ? parsed[0] : parsed)?.error;
  } catch {
    /* Not Google's JSON: nothing of it is forwarded. */
  }
  const code = response.status;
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
    return {
      status: 424,
      body: geminiErrorBody(
        424,
        "FAILED_PRECONDITION",
        "Google rechazó la clave de IA de la organización.",
        [AI_PROXY_REASONS.keyRejected],
      ),
    };
  const status = code >= 400 && code < 600 ? code : 502;
  return {
    status,
    body: geminiErrorBody(
      status,
      /^[A-Z_]{1,64}$/.test(error?.status) ? error.status : "UNKNOWN",
      scrub(message, apiKey).slice(0, 600) ||
        `Google Gemini respondió HTTP ${code}.`,
      reasons,
    ),
  };
}

const unreachable = (): ProxyError => ({
  status: 502,
  body: geminiErrorBody(
    502,
    "UNAVAILABLE",
    "El servidor no pudo conectar con Google Gemini.",
  ),
});

/** Byte filter that replaces the key even when it is split between chunks; it only holds back a possible beginning. */
function keyFilter(apiKey: string) {
  let held = "";
  const bytes = (text: string) => new Uint8Array(Buffer.from(text, "latin1"));
  return {
    push(chunk: Uint8Array): Uint8Array {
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

/**
 * SSE passed through as it arrives. While Google is silent (long reasoning) it sends comments between events, so neither
 * Cloudflare nor a proxy cuts the connection; an error that arrives after the 200 travels as an event.
 */
function eventStream(
  upstream: Promise<Response>,
  options: {
    apiKey: string;
    heartbeatMs: number;
    abort: () => void;
    done: () => void;
  },
): ReadableStream<Uint8Array> {
  const filter = keyFilter(options.apiKey);
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let timer: ReturnType<typeof setInterval>;
  // A comment only fits between events: never inside one that is half sent.
  let tail = "\n\n";
  let lastWrite = Date.now();
  const finish = () => {
    clearInterval(timer);
    options.done();
  };
  return new ReadableStream<Uint8Array>({
    start(controller) {
      timer = setInterval(() => {
        const between = tail.endsWith("\n\n") || tail.endsWith("\r\n\r\n");
        if (between && Date.now() - lastWrite >= options.heartbeatMs) {
          controller.enqueue(PING);
          lastWrite = Date.now();
        }
      }, options.heartbeatMs);
    },
    async pull(controller) {
      const send = (chunk: Uint8Array) => {
        if (!chunk.length) return false;
        controller.enqueue(chunk);
        lastWrite = Date.now();
        tail = (tail + Buffer.from(chunk.slice(-4)).toString("latin1")).slice(
          -4,
        );
        return true;
      };
      try {
        if (!reader) {
          const response = await upstream.catch(() => null);
          if (!response?.ok || !response.body) {
            const { body } = response
              ? await upstreamError(response, options.apiKey)
              : unreachable();
            send(new TextEncoder().encode(`data: ${JSON.stringify(body)}\n\n`));
            finish();
            return controller.close();
          }
          reader = response.body.getReader();
        }
        for (;;) {
          const { done, value } = await reader.read();
          if (done) {
            send(filter.end());
            finish();
            return controller.close();
          }
          if (send(filter.push(value))) return;
        }
      } catch {
        // Cut halfway: the client sees a broken connection, never a stream that looks complete.
        finish();
        controller.error(new Error("upstream stream failed"));
      }
    },
    cancel() {
      options.abort();
      finish();
    },
  });
}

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
  const send = options.fetch ?? fetch;
  const concurrent = options.concurrentPerUser ?? 6;
  const firstByteGraceMs = options.firstByteGraceMs ?? 20_000;
  const heartbeatMs = options.heartbeatMs ?? 15_000;
  const unaryTimeoutMs = options.unaryTimeoutMs ?? 90_000;
  const streamTimeoutMs = options.streamTimeoutMs ?? 300_000;
  const rate = new FixedWindowLimiter(options.ratePerMinute ?? 90, 60_000);
  const inFlight = new Map<string, number>();

  const fail = (c: Context, { status, body }: ProxyError) =>
    c.json(body, status as 400);
  const busy = (c: Context, retryAfter: number) => {
    c.header("Retry-After", String(retryAfter));
    return fail(c, {
      status: 429,
      body: geminiErrorBody(
        429,
        "RESOURCE_EXHAUSTED",
        "Demasiadas solicitudes de IA a la vez. Espera un momento.",
        [AI_PROXY_REASONS.busy],
      ),
    });
  };

  async function forward(
    c: Context,
    target: { path: string; method: "GET" | "POST"; stream?: boolean },
  ): Promise<Response> {
    const user = await deps.authenticate(c);
    if (!user) return c.json({ error: "No autorizado" }, 401);
    if (user.agent)
      return c.json({ error: "Esta ruta no admite tokens de agente" }, 403);
    c.header("Cache-Control", "no-store, no-transform");
    if (
      target.method === "POST" &&
      !/^application\/json\b/i.test(c.req.header("Content-Type") ?? "")
    )
      return c.json({ error: "Se requiere application/json" }, 415);
    if (!rate.take(user.id)) return busy(c, rate.retryAfter(user.id));
    const running = inFlight.get(user.id) ?? 0;
    if (running >= concurrent) return busy(c, 5);
    inFlight.set(user.id, running + 1);

    const controller = new AbortController();
    const abort = () => controller.abort();
    const client = c.req.raw.signal;
    client.addEventListener("abort", abort, { once: true });
    const timer = setTimeout(
      abort,
      target.stream ? streamTimeoutMs : unaryTimeoutMs,
    );
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      clearTimeout(timer);
      client.removeEventListener("abort", abort);
      const left = (inFlight.get(user.id) ?? 1) - 1;
      if (left > 0) inFlight.set(user.id, left);
      else inFlight.delete(user.id);
    };

    let streaming = false;
    try {
      const { apiKey } = await readOrganizationAiKey(
        deps.pool,
        vault,
        user.organizationId,
      );
      if (!apiKey)
        return fail(c, {
          status: 409,
          body: geminiErrorBody(
            409,
            "FAILED_PRECONDITION",
            "La organización no tiene una clave de IA configurada.",
            [AI_PROXY_REASONS.keyMissing],
          ),
        });
      const body =
        target.method === "POST" ? await c.req.arrayBuffer() : undefined;
      if (client.aborted) abort();
      const upstream = send(`${UPSTREAM}${target.path}`, {
        method: target.method,
        headers: {
          "x-goog-api-key": apiKey,
          ...(body ? { "Content-Type": "application/json" } : {}),
        },
        ...(body ? { body } : {}),
        // A redirect would carry the key to another address.
        redirect: "error",
        signal: controller.signal,
      });
      if (target.stream) {
        upstream.catch(() => {});
        let grace: ReturnType<typeof setTimeout>;
        const early = await Promise.race([
          upstream,
          new Promise<null>((resolve) => {
            grace = setTimeout(() => resolve(null), firstByteGraceMs);
          }),
        ]).finally(() => clearTimeout(grace));
        if (early && !early.ok)
          return fail(c, await upstreamError(early, apiKey));
        streaming = true;
        c.header("Content-Type", "text/event-stream; charset=utf-8");
        c.header("X-Accel-Buffering", "no");
        return c.body(
          eventStream(upstream, { apiKey, heartbeatMs, abort, done: release }),
        );
      }
      const response = await upstream;
      if (!response.ok) return fail(c, await upstreamError(response, apiKey));
      const text = await response.text();
      c.header("Content-Type", "application/json; charset=utf-8");
      return c.body(scrub(text, apiKey));
    } catch (error) {
      if (!controller.signal.aborted && !(error instanceof TypeError))
        throw error;
      // The message may quote the request: it is neither logged nor returned.
      return fail(
        c,
        controller.signal.aborted
          ? {
              status: 504,
              body: geminiErrorBody(
                504,
                "DEADLINE_EXCEEDED",
                "Google Gemini tardó demasiado en responder.",
              ),
            }
          : unreachable(),
      );
    } finally {
      if (!streaming) release();
    }
  }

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
