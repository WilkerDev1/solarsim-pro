import type { Context, Hono } from "hono";
import type { AiKeyVault } from "../aiKeyVault.js";
import type { Dependencies } from "../dependencies.js";
import { refuse } from "../http/orgRoute.js";
import { readOrganizationAiKey } from "./organizationAiKey.js";
import { FixedWindowLimiter } from "../../../shared/fixedWindowLimiter.js";
import type { AiProvider } from "../../../shared/organizationAi.js";

/**
 * What every AI proxy shares (ADR 0014): session, limits, organization key, cancellation, deadlines, heartbeats and key
 * scrubbing. Each provider (`geminiProxy.ts`, `anthropicProxy.ts`) adds its routes and its `AiProxyDialect`.
 */
const MAX_ERROR_BYTES = 64 * 1024;
const PING = new TextEncoder().encode(": ping\n\n");

export interface AiProxyOptions {
  /** Upstream transport (tests); the global `fetch` by default. */
  fetch?: typeof fetch;
  /** Requests per user and minute, of any kind. */
  ratePerMinute?: number;
  /** Calls in flight per user. */
  concurrentPerUser?: number;
  /** Streaming: how long to wait for the provider's status before committing a 200 with heartbeats. */
  firstByteGraceMs?: number;
  /** Streaming: silence that triggers a heartbeat (an SSE comment). */
  heartbeatMs?: number;
  /** Without streaming: deadline, below the ~100 s at which Cloudflare cuts a response without bytes (524). */
  unaryTimeoutMs?: number;
  /** Streaming: total deadline. The app gives up earlier (120 s per assistant request). */
  streamTimeoutMs?: number;
}

export type ProxyError = { status: number; body: object };

/** Byte filter over the stream: removes the key even when it is split between chunks. */
export interface StreamFilter {
  push(chunk: Uint8Array): Uint8Array;
  end(): Uint8Array;
}

/** How a provider authenticates and how it writes its errors. */
export interface AiProxyDialect {
  provider: AiProvider;
  /** Fixed origin (and version, if it goes in the path): nothing of it comes from the caller. */
  upstream: string;
  /** Every header sent upstream, except the content type of a POST. */
  headers(apiKey: string, c: Context): Record<string, string>;
  busy: ProxyError;
  keyMissing: ProxyError;
  timeout: ProxyError;
  unreachable: ProxyError;
  /** The stream broke between two events. Without it, the client only sees a broken connection. */
  interrupted?: ProxyError;
  /** Upstream error → what the member receives: never the raw body, never a 401 (reserved for the session). */
  translateError(status: number, text: string, apiKey: string): ProxyError;
  /** An error that arrives after the 200, as an event of the stream. */
  errorEvent(body: object): string;
  /** Removes the key, and anything that looks like one, from text written by the provider. */
  scrub(text: string, apiKey: string): string;
  streamFilter(apiKey: string): StreamFilter;
}

export interface ProxyTarget {
  path: string;
  method: "GET" | "POST";
  /** Whether the answer is SSE, or how to tell from the body (which may also be rejected). */
  stream?: boolean | ((body: ArrayBuffer) => boolean | ProxyError);
}

/** The provider's JSON error, or undefined when the body is something else: nothing of it is forwarded then. */
export function parseUpstreamError(text: string): any {
  try {
    const parsed = JSON.parse(text);
    return (Array.isArray(parsed) ? parsed[0] : parsed)?.error;
  } catch {
    return undefined;
  }
}
export const latin1 = {
  decode: (chunk: Uint8Array) => Buffer.from(chunk).toString("latin1"),
  encode: (text: string) => new Uint8Array(Buffer.from(text, "latin1")),
};

/** `GET models` (only the paging parameters listed, each with its format) and `GET models/:model`. */
export function registerModelRoutes(
  app: Hono,
  forward: AiForwarder,
  spec: { route: string; path: string; modelId: RegExp; paging: Record<string, RegExp> },
): void {
  app.get(spec.route, (c) => {
    const query = new URLSearchParams();
    for (const [name, format] of Object.entries(spec.paging)) {
      const value = c.req.query(name);
      if (value && !format.test(value)) refuse(400, "Paginación inválida");
      if (value) query.set(name, value);
    }
    return forward(c, { method: "GET", path: `${spec.path}${query.size ? `?${query}` : ""}` });
  });
  app.get(`${spec.route}/:model`, (c) => {
    const model = c.req.param("model");
    return spec.modelId.test(model) ? forward(c, { method: "GET", path: `${spec.path}/${model}` }) : unsupported();
  });
}
export const unsupported = () => refuse(404, "Operación de IA no admitida");

type AiForwarder = (c: Context, target: ProxyTarget) => Promise<Response>;

async function upstreamError(dialect: AiProxyDialect, response: Response, apiKey: string): Promise<ProxyError> {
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
  return dialect.translateError(response.status, text, apiKey);
}

/**
 * SSE passed through as it arrives. While the provider is silent (long reasoning) it sends comments between events, so
 * neither Cloudflare nor a proxy cuts the connection; an error that arrives after the 200 travels as an event.
 */
function eventStream(
  dialect: AiProxyDialect,
  upstream: Promise<Response>,
  options: { apiKey: string; heartbeatMs: number; abort: () => void; done: () => void },
): ReadableStream<Uint8Array> {
  const filter = dialect.streamFilter(options.apiKey);
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let timer: ReturnType<typeof setInterval>;
  // A comment only fits between events: never inside one that is half sent.
  let tail = "\n\n";
  let lastWrite = Date.now();
  let cancelled = false;
  const between = () => tail.endsWith("\n\n") || tail.endsWith("\r\n\r\n");
  const finish = () => {
    clearInterval(timer);
    options.done();
  };
  return new ReadableStream<Uint8Array>({
    start(controller) {
      timer = setInterval(() => {
        if (between() && Date.now() - lastWrite >= options.heartbeatMs) {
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
        tail = (tail + Buffer.from(chunk.slice(-4)).toString("latin1")).slice(-4);
        return true;
      };
      const closeWith = ({ body }: ProxyError) => {
        send(new TextEncoder().encode(dialect.errorEvent(body)));
        finish();
        controller.close();
      };
      try {
        if (!reader) {
          const response = await upstream.catch(() => null);
          if (!response?.ok || !response.body)
            return closeWith(response ? await upstreamError(dialect, response, options.apiKey) : dialect.unreachable);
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
        // Cut halfway: the client sees an error or a broken connection, never a stream that looks complete.
        if (dialect.interrupted && !cancelled && between()) return closeWith(dialect.interrupted);
        finish();
        controller.error(new Error("upstream stream failed"));
      }
    },
    cancel() {
      cancelled = true;
      options.abort();
      finish();
    },
  });
}

/** Forwards one allowed operation with the key of the caller's organization. Nothing of the body is logged. */
export function createAiForwarder(
  deps: Dependencies,
  vault: AiKeyVault,
  dialect: AiProxyDialect,
  options: AiProxyOptions = {},
): AiForwarder {
  const { fetch: send = fetch, ratePerMinute = 90, concurrentPerUser = 6, firstByteGraceMs = 20_000 } = options;
  const { heartbeatMs = 15_000, unaryTimeoutMs = 90_000, streamTimeoutMs = 300_000 } = options;
  const rate = new FixedWindowLimiter(ratePerMinute, 60_000);
  const inFlight = new Map<string, number>();

  const fail = (c: Context, { status, body }: ProxyError) => c.json(body, status as 400);
  const busy = (c: Context, retryAfter: number) => {
    c.header("Retry-After", String(retryAfter));
    return fail(c, dialect.busy);
  };

  return async function forward(c, target) {
    const user = await deps.authenticate(c);
    if (!user) return refuse(401, "No autorizado");
    if (user.agent) refuse(403, "Esta ruta no admite tokens de agente");
    c.header("Cache-Control", "no-store, no-transform");
    if (target.method === "POST" && !/^application\/json\b/i.test(c.req.header("Content-Type") ?? ""))
      refuse(415, "Se requiere application/json");
    if (!rate.take(user.id)) return busy(c, rate.retryAfter(user.id));
    const running = inFlight.get(user.id) ?? 0;
    if (running >= concurrentPerUser) return busy(c, 5);
    inFlight.set(user.id, running + 1);

    const controller = new AbortController();
    const abort = () => controller.abort();
    const client = c.req.raw.signal;
    client.addEventListener("abort", abort, { once: true });
    let timer = setTimeout(abort, target.stream ? streamTimeoutMs : unaryTimeoutMs);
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
      const { apiKey } = await readOrganizationAiKey(deps.pool, vault, user.organizationId, dialect.provider);
      if (!apiKey) return fail(c, dialect.keyMissing);
      const body = target.method === "POST" ? await c.req.arrayBuffer() : undefined;
      let stream = target.stream === true;
      if (typeof target.stream === "function") {
        const answer = target.stream(body!);
        if (typeof answer === "object") return fail(c, answer);
        stream = answer;
        if (!stream) {
          clearTimeout(timer);
          timer = setTimeout(abort, unaryTimeoutMs);
        }
      }
      if (client.aborted) abort();
      const upstream = send(`${dialect.upstream}${target.path}`, {
        method: target.method,
        headers: { ...dialect.headers(apiKey, c), ...(body && { "Content-Type": "application/json" }) },
        ...(body && { body }),
        // A redirect would carry the key to another address.
        redirect: "error",
        signal: controller.signal,
      });
      if (stream) {
        upstream.catch(() => {});
        let grace: ReturnType<typeof setTimeout>;
        const silence = new Promise<null>((resolve) => (grace = setTimeout(() => resolve(null), firstByteGraceMs)));
        const early = await Promise.race([upstream, silence]).finally(() => clearTimeout(grace));
        if (early && !early.ok) return fail(c, await upstreamError(dialect, early, apiKey));
        streaming = true;
        c.header("Content-Type", "text/event-stream; charset=utf-8");
        c.header("X-Accel-Buffering", "no");
        return c.body(eventStream(dialect, upstream, { apiKey, heartbeatMs, abort, done: release }));
      }
      const response = await upstream;
      if (!response.ok) return fail(c, await upstreamError(dialect, response, apiKey));
      const text = await response.text();
      c.header("Content-Type", "application/json; charset=utf-8");
      return c.body(dialect.scrub(text, apiKey));
    } catch (error) {
      if (!controller.signal.aborted && !(error instanceof TypeError)) throw error;
      // The message may quote the request: it is neither logged nor returned.
      return fail(c, controller.signal.aborted ? dialect.timeout : dialect.unreachable);
    } finally {
      if (!streaming) release();
    }
  };
}
