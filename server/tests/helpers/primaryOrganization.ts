import jwt from "jsonwebtoken";
import type { Hono } from "hono";
import type { Pool, PoolClient } from "pg";
import { hashSecret } from "../../src/modules/agentAccess/tokens.js";

/**
 * Marks `organizationId` as the primary organization (`organizations.is_primary`), clearing the previous one in the
 * same transaction (the partial unique index is not deferrable). Serialized so concurrent callers never collide.
 */
export async function makePrimary(
  pool: Pool,
  organizationId: string,
): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtext('solarsim-tests-primary'))",
    );
    // A forged or unknown organization leaves the current primary in place.
    const exists = await client.query(
      "SELECT 1 FROM organizations WHERE id=$1",
      [organizationId],
    );
    if (!exists.rows.length) {
      await client.query("ROLLBACK");
      return;
    }
    await client.query(
      "UPDATE organizations SET is_primary=FALSE WHERE is_primary AND id<>$1",
      [organizationId],
    );
    await client.query(
      "UPDATE organizations SET is_primary=TRUE WHERE id=$1 AND NOT is_primary",
      [organizationId],
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Organization a request acts for: the JWT claim, the agent grant or, for a sign-in, the account. Lookups use a
 * connection of their own: suites that spy on `pool.query` count only the API's queries.
 */
async function requestOrganization(
  pool: Pool,
  path: string,
  init: RequestInit | undefined,
): Promise<string | undefined> {
  const client = await pool.connect();
  try {
    return await lookUpOrganization(client, path, init);
  } finally {
    client.release();
  }
}
async function lookUpOrganization(
  pool: PoolClient,
  path: string,
  init: RequestInit | undefined,
): Promise<string | undefined> {
  const authorization = new Headers(init?.headers).get("Authorization") ?? "";
  if (authorization.startsWith("Bearer ssm_")) {
    const row = (
      await pool.query(
        "SELECT g.organization_id FROM agent_tokens t JOIN agent_grants g ON g.id=t.grant_id WHERE t.token_hash=$1",
        [hashSecret(authorization.slice(7))],
      )
    ).rows[0];
    return row?.organization_id;
  }
  if (authorization.startsWith("Bearer ")) {
    const claims = jwt.decode(authorization.slice(7));
    return claims && typeof claims === "object"
      ? (claims.organizationId as string | undefined)
      : undefined;
  }
  if (path.startsWith("/api/auth/login") && typeof init?.body === "string") {
    try {
      const email = JSON.parse(init.body)?.email;
      if (typeof email !== "string") return undefined;
      const row = (
        await pool.query("SELECT organization_id FROM users WHERE email=$1", [
          email.trim().toLowerCase(),
        ])
      ).rows[0];
      return row?.organization_id;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/**
 * Only the primary organization signs in since the single-company API. The isolation suites still check that every
 * query is scoped to its organization (what keeps a retired organization's data invisible): with this wrapper each
 * request first makes its own organization the primary one, as if it were written while that organization was
 * active, and the other organization then reads as before. Tests of the single-company rules themselves use the app
 * without this wrapper.
 */
export function primaryFollowsRequest(app: Hono, pool: Pool): Hono {
  const wrapped = Object.create(app) as Hono;
  wrapped.request = (async (input: any, init?: RequestInit, ...rest: any[]) => {
    const path =
      typeof input === "string"
        ? new URL(input, "http://localhost").pathname
        : new URL(input instanceof Request ? input.url : String(input))
            .pathname;
    const organizationId = await requestOrganization(pool, path, init);
    if (organizationId) await makePrimary(pool, organizationId);
    return app.request(input, init, ...rest);
  }) as Hono["request"];
  return wrapped;
}
