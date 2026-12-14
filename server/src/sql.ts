import type { Pool, PoolClient, QueryResultRow } from "pg";

export type Db = Pool | PoolClient;
export type Row = Record<string, any>;
type Queryable = Pick<Pool, "query">;

export async function many<T extends QueryResultRow = Row>(db: Queryable, sql: string, params: unknown[] = []) {
  return (await db.query<T>(sql, params)).rows;
}
export async function one<T extends QueryResultRow = Row>(db: Queryable, sql: string, params: unknown[] = []) {
  return (await db.query<T>(sql, params)).rows[0] as T | undefined;
}

/** Thrown inside `transaction` to roll back and still return `value`. */
export class Rollback<T> {
  constructor(readonly value: T) {}
}

/** BEGIN … COMMIT on one connection; any throw rolls back. */
export async function transaction<T>(pool: Pool, run: (db: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await run(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    if (error instanceof Rollback) return error.value as T;
    throw error;
  } finally {
    client.release();
  }
}

/** Advisory lock held until the end of the transaction; `shared` lets readers in together. */
export async function advisoryLock(db: PoolClient, key: string, shared = false): Promise<void> {
  await db.query(`SELECT pg_advisory_xact_lock${shared ? "_shared" : ""}(hashtext($1))`, [key]);
}

/**
 * Server clock in microseconds (UTC): the cursor of a delta read. Taken under the collection's lock, every write that
 * held it committed before this instant, so the returned cut is coherent.
 */
export async function syncCursor(db: PoolClient): Promise<string> {
  const sql = `SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor`;
  return (await one(db, sql))!.cursor;
}

export const iso = (value: Date | null): string | null => value?.toISOString() ?? null;

/** Fields every synced record answers with, from the columns all those tables share. */
export const recordMeta = (r: Row) => ({
  id: r.id,
  organizationId: r.organization_id,
  version: r.version,
  baseVersion: r.version,
  createdById: r.created_by_id,
  createdBy: r.created_by_name,
  createdAt: r.created_at.toISOString(),
  updatedAt: r.updated_at.toISOString(),
});
