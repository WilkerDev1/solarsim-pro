import type { Context, Hono, MiddlewareHandler } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { PoolClient } from "pg";
import { isAdminRole, isWriterRole } from "../../../shared/permissions.js";
import type { AuthUser, Dependencies } from "../dependencies.js";
import { lockCurrentMembership, lockOrganizationAdmin } from "../membership.js";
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

type Role = "writer" | "admin";
interface RouteOptions {
  /** Role the caller needs; the transaction reads it again from the database. */
  role?: Role;
  /** 403 text for another role. */
  denied?: string;
  /** Desktop sessions only: an agent token is answered as if there were no session. */
  sessionOnly?: boolean;
  noStore?: boolean;
  use?: MiddlewareHandler;
}
interface TransactionOptions {
  /** Locks that go before the membership lock, in the order every other route takes them. */
  lock?: (db: PoolClient) => Promise<unknown>;
  /** Role the caller must still have (default: the route's). */
  role?: Role | "member";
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
   * only way an organization route writes. A `refuse` inside rolls it back.
   */
  tx<T>(run: (db: PoolClient) => Promise<T>, options?: TransactionOptions): Promise<T>;
}
type Handler = (request: OrgRequest) => Promise<Response | object>;

/** Registers the routes of signed-in members: session, role guard and transactions are the same for all of them. */
export function orgRoutes(app: Hono, { pool, authenticate }: Pick<Dependencies, "pool" | "authenticate">) {
  const register = (method: string, path: string, options: RouteOptions, handler: Handler) => {
    const run = async (c: Context): Promise<Response> => {
      if (options.noStore) c.header("Cache-Control", "no-store");
      const user = await authenticate(c);
      if (!user || (options.sessionOnly && user.agent)) refuse(401, "No autorizado");
      if (options.role && !(options.role === "admin" ? isAdminRole : isWriterRole)(user.role))
        refuse(403, options.denied ?? "Permisos insuficientes");
      const result = await handler({
        c,
        user,
        id: c.req.param("id") ?? "",
        body: () => readObjectBody(c),
        tx: (work, { lock, role = options.role, denied } = {}) =>
          transaction(pool, async (db) => {
            await lock?.(db);
            const admin = role === "admin";
            const status = await (admin
              ? lockOrganizationAdmin(db, user)
              : lockCurrentMembership(db, user, role === "writer"));
            if (status) {
              const text = typeof denied === "function" ? denied(status) : denied;
              refuse(status, text ?? (admin ? "Permisos cambiaron" : "La sesión o los permisos cambiaron"));
            }
            return work(db);
          }),
      });
      return result instanceof Response ? result : c.json(result);
    };
    if (options.use) app.on(method, path, options.use, run);
    else app.on(method, path, run);
  };
  const verb =
    (method: string) =>
    (path: string, ...rest: [Handler] | [RouteOptions, Handler]) =>
      rest.length === 1 ? register(method, path, {}, rest[0]) : register(method, path, ...rest);
  return {
    get: verb("GET"),
    post: verb("POST"),
    put: verb("PUT"),
    patch: verb("PATCH"),
    delete: verb("DELETE"),
  };
}
