import type pg from "pg";
import { createApp } from "../../src/app.js";
import { migrateDatabase } from "../../src/database/migrations.js";
import { asClient } from "./clientHeader.js";
import { primaryFollowsRequest } from "./primaryOrganization.js";
import { startEphemeralPostgres, type EphemeralPostgres } from "./ephemeralPostgres.js";

/** Shared harness of the integration suites: one throwaway database and app per suite, and one JSON request helper. */

/** JWT secret of every in-memory app. Never used outside local tests. */
export const TEST_SECRET = "test-only-private-secret-never-used-outside-local-tests-0123456789";

export type App = ReturnType<typeof createApp>;
export type AppOptions = Parameters<typeof createApp>[0];
/** Anything that answers like `app.request` (a Hono app, `asClient(app)`, a wrapped app). */
export interface RequestTarget {
  request: (input: string, init?: RequestInit) => Response | Promise<Response>;
}
/** A bearer token, an account that carries one (`{ token }`) or nothing. */
export type Auth = string | { token: string } | null | undefined;
export interface JsonReply {
  status: number;
  /** Parsed JSON; a reply that is not JSON stays text, an empty one is `null`. */
  body: any;
  text: string;
  headers: Headers;
  bytes: number;
}

/**
 * `method path` with an optional bearer. A body is sent as JSON, except a string, which is sent as is (malformed-body
 * tests). `headers` and `init` are merged last.
 */
export function send(
  target: RequestTarget,
  method: string,
  path: string,
  auth?: Auth,
  body?: unknown,
  headers: Record<string, string> = {},
  init: RequestInit = {},
): Promise<Response> {
  const token = auth ? (typeof auth === "string" ? auth : auth.token) : undefined;
  return Promise.resolve(
    target.request(path, {
      method,
      ...init,
      headers: {
        ...(auth ? { Authorization: `Bearer ${token}` } : {}),
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...headers,
        ...(init.headers as Record<string, string> | undefined),
      },
      body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
    }),
  );
}

/** `send`, read back as `{ status, body, text, headers, bytes }`. */
export async function call(
  target: RequestTarget,
  method: string,
  path: string,
  auth?: Auth,
  body?: unknown,
  headers?: Record<string, string>,
  init?: RequestInit,
): Promise<JsonReply> {
  const response = await send(target, method, path, auth, body, headers, init);
  const text = await response.text();
  let parsed: any = null;
  if (text)
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
    }
  return { status: response.status, body: parsed, text, headers: response.headers, bytes: text.length };
}

export interface TestApi {
  database: EphemeralPostgres;
  pool: pg.Pool;
  /** The app as built (no client header, primary organization untouched). */
  bare: App;
  /** `bare` with the primary organization following each request (see `primaryFollowsRequest`), when asked. */
  raw: App;
  /** `raw` presenting the test desktop client (`asClient`). */
  app: App;
  /** `createApp` with the suite's options over the same pool (another configuration, same data). */
  build: (extra?: Partial<AppOptions>) => App;
}

/**
 * A migrated throwaway PostgreSQL (`migrations` passes: a second one proves they are idempotent) and the API over it.
 * `primaryFollows` keeps the cross-organization isolation suites working under the single-company API.
 */
export async function startApi(
  name: string,
  options: { app?: Partial<AppOptions>; migrations?: number; primaryFollows?: boolean } = {},
): Promise<TestApi> {
  const database = await startEphemeralPostgres(name);
  const pool = database.pool;
  for (let pass = 0; pass < (options.migrations ?? 2); pass++) await migrateDatabase(pool);
  const build = (extra: Partial<AppOptions> = {}) =>
    createApp({ pool, jwtSecret: TEST_SECRET, logging: false, ...options.app, ...extra } as AppOptions);
  const bare = build();
  const raw = options.primaryFollows === false ? bare : primaryFollowsRequest(bare, pool);
  return { database, pool, bare, raw, app: asClient(raw), build };
}
