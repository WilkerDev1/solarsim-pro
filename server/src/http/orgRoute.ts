import type { Context, Hono, MiddlewareHandler } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { PoolClient } from "pg";
import { PERMISSION_ERROR_CODES } from "../../../shared/permissions.js";
import type { AuthUser, Dependencies } from "../dependencies.js";
import { allows, type RouteAccess } from "./access.js";
import { lockMember } from "../membership.js";
import { readObjectBody } from "../request.js";
import { transaction, type Row } from "../sql.js";

/** An answer that stops the request: it rolls back the open transaction and `createApp` sends `body` with `status`. */
export class Refusal extends Error {
  constructor(
    readonly status: ContentfulStatusCode,
    readonly body: object,
  ) {
    super("refused");
  }
}
export function refuse(status: ContentfulStatusCode, error: string | object, extra: object = {}): never {
  throw new Refusal(status, typeof error === "string" ? { error, ...extra } : error);
}

/** A `baseVersion`: a whole number from `min` (0 when the record may not exist yet). */
export const isVersion = (value: unknown, min = 1): value is number =>
  Number.isSafeInteger(value) && (value as number) >= min;

/**
 * A refused module level: 403 `module_forbidden`. The text stays the one clients before 2.21.0 already classify as a
 * permanent refusal («Permisos insuficientes»); the session or permissions changing mid-request keeps its own text.
 */
const MODULE_FORBIDDEN = "Permisos insuficientes";
const forbidden = (access: RouteAccess) => (access === "admin" ? {} : { code: PERMISSION_ERROR_CODES.moduleForbidden });

interface RouteOptions {
  /** What the caller needs (`RouteAccess`); every route declares it and the transaction reads it again. */
  access: RouteAccess;
  /** 403 text when the caller does not meet `access`. */
  denied?: string;
  /** Desktop sessions only: an agent token is answered as if there were no session. */
  sessionOnly?: boolean;
  noStore?: boolean;
  use?: MiddlewareHandler;
}
interface TransactionOptions {
  /** Locks that go before the membership lock, in the order every other route takes them. */
  lock?: (db: PoolClient) => Promise<unknown>;
  /** What the caller must still meet (default: the route's `access`). */
  access?: RouteAccess;
  /** Text when the session or the role changed since the request was authenticated. */
  denied?: string | ((status: 401 | 403) => string | undefined);
}
export interface OrgRequest {
  c: Context;
  user: AuthUser;
  /** `:id` of the path. */
  id: string;
  /** JSON object of the request; anything else is a 400. */
  body(): Promise<Row>;
  /**
   * One transaction that revalidates the caller's session and role in the database and holds them until commit: the
   * only way an organization route writes. A `refuse` inside rolls it back. `run` receives the account as the
   * transaction read it again (role, overrides, agent scope): decide permissions inside the transaction with it, never
   * with `user` (read when the request started).
   */
  tx<T>(run: (db: PoolClient, currentUser: AuthUser) => Promise<T>, options?: TransactionOptions): Promise<T>;
}
type Handler = (request: OrgRequest) => Promise<Response | object>;

/** A route registered with `orgRoutes`, as `registeredRoutes` lists it. */
export interface RegisteredRoute {
  method: string;
  path: string;
  access: RouteAccess;
  sessionOnly: boolean;
}
const registry = new WeakMap<Hono, RegisteredRoute[]>();
/** Every organization route of an app with what it requires (the registry guard of `modulePermissions.test.ts`). */
export const registeredRoutes = (app: Hono): readonly RegisteredRoute[] => registry.get(app) ?? [];

/**
 * Registers the routes of signed-in members: session, access guard and transactions are the same for all of them.
 * Every route declares its `access`; the account's levels come from the database on each request (`authenticate`).
 */
export function orgRoutes(app: Hono, { pool, authenticate }: Pick<Dependencies, "pool" | "authenticate">) {
  const register = (method: string, path: string, options: RouteOptions, handler: Handler) => {
    if (!options.access) throw new Error(`${method} ${path}: falta declarar access`);
    const routes = registry.get(app) ?? [];
    routes.push({ method, path, access: options.access, sessionOnly: options.sessionOnly === true });
    registry.set(app, routes);
    const run = async (c: Context): Promise<Response> => {
      if (options.noStore) c.header("Cache-Control", "no-store");
      const user = await authenticate(c);
      if (!user || (options.sessionOnly && user.agent)) refuse(401, "No autorizado");
      if (!allows(user, options.access)) refuse(403, options.denied ?? MODULE_FORBIDDEN, forbidden(options.access));
      const result = await handler({
        c,
        user,
        id: c.req.param("id") ?? "",
        body: () => readObjectBody(c),
        tx: (work, { lock, access = options.access, denied } = {}) =>
          transaction(pool, async (db) => {
            await lock?.(db);
            const admin = access === "admin";
            const current = await lockMember(db, user, access);
            if (typeof current === "number") {
              const text = typeof denied === "function" ? denied(current) : denied;
              const extra = current === 403 ? forbidden(access) : {};
              refuse(current, text ?? (admin ? "Permisos cambiaron" : "La sesión o los permisos cambiaron"), extra);
            }
            return work(db, current);
          }),
      });
      return result instanceof Response ? result : c.json(result);
    };
    if (options.use) app.on(method, path, options.use, run);
    else app.on(method, path, run);
  };
  const verb = (method: string) => (path: string, options: RouteOptions, handler: Handler) =>
    register(method, path, options, handler);
  return {
    get: verb("GET"),
    post: verb("POST"),
    put: verb("PUT"),
    patch: verb("PATCH"),
    delete: verb("DELETE"),
  };
}
