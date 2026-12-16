import type { Hono } from "hono";
import type { PoolClient } from "pg";
import type { AuthUser, Dependencies } from "../dependencies.js";
import { many, one, syncCursor, transaction, type Row } from "../sql.js";
import type { RouteAccess } from "./access.js";
import { orgRoutes, refuse } from "./orgRoute.js";

const ISO_INSTANT = /^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.(\d{1,6}))?(Z|[+-]\d{2}:\d{2})$/;
const MAX_INSTANT = Date.UTC(9999, 11, 31, 23, 59, 59, 999);
/**
 * Parses `since`: the `serverTimestamp` format (microseconds, UTC) or any ISO instant with a real date from 1970 on.
 * Returns the instant in UTC keeping its microseconds (offsets are whole minutes), so PostgreSQL never sees an offset
 * or a year it cannot parse; `null` when it cannot be interpreted.
 */
function normalizeSince(value: string): string | null {
  const match = ISO_INSTANT.exec(value);
  if (!match) return null;
  const [year, month, day] = match.slice(1, 4).map(Number);
  const instant = Date.parse(value);
  const realDay = new Date(Date.UTC(year, month - 1, day)).toISOString().startsWith(value.slice(0, 10));
  if (year < 1970 || !realDay || !Number.isFinite(instant) || instant > MAX_INSTANT) return null;
  return `${new Date(instant).toISOString().slice(0, 19)}.${(match[5] ?? "").padEnd(6, "0")}Z`;
}

export interface CollectionWrite<V> {
  db: PoolClient;
  user: AuthUser;
  id: string;
  value: V;
  existing: Row | undefined;
}
/** A table of records shared by the organization, with `version`, `deleted_at` and `(organization_id, id)` as key. */
export interface CollectionSpec<V> {
  path: string;
  /** What reading (GET) and writing (PUT, DELETE) require. */
  access: { read: RouteAccess; write: RouteAccess };
  table: string;
  /** Key of the record in write responses and of the list in reads. */
  item: string;
  list: string;
  messages: { changed: string; changedBeforeDelete?: string; notFound: string };
  record: (row: Row) => object;
  /** Full list on every read. Without it, `?since=` answers what changed, with the cursor of the next read. */
  all?: { where?: string; orderBy?: string; params?: (user: AuthUser) => unknown[] };
  /** Extra fields of a delta read. */
  listExtra?: object;
  /** Lock of every write (before the membership lock) and, shared, of the delta read. */
  lock?: (db: PoolClient, organizationId: string, shared?: boolean) => Promise<void>;
  deleteLock?: (db: PoolClient, organizationId: string) => Promise<void>;
  /** Validated content, or a refusal; it also checks the id and `baseVersion`. */
  parse: (body: Row, id: string) => V;
  checkDeleteId?: (id: string) => void;
  /** Records of other members the caller cannot see: they answer 404. */
  visible?: (row: Row, user: AuthUser) => boolean;
  /** Refusals that come before the version conflict. */
  beforeVersion?: (write: CollectionWrite<V>) => Promise<void>;
  /** Rules against the saved record, already at the expected version; may replace the value to store. */
  afterVersion?: (write: CollectionWrite<V>, current: object | null) => Promise<V | void>;
  columns: (value: V) => Row;
  /** Columns only a new record gets. */
  created?: (write: CollectionWrite<V>) => Promise<Row>;
  /** Runs in the same transaction; what it returns is added to the response. */
  saved?: (write: CollectionWrite<V>) => Promise<object>;
  /** A refused DELETE answers with the record even when it was already deleted (older clients of folders). */
  deletedInConflict?: boolean;
  deleted?: (db: PoolClient, user: AuthUser, id: string) => Promise<void>;
}

/**
 * Read, CAS upsert and soft delete of an organization collection. `baseVersion` is the version the client edited (0 for
 * a new record): anything else is a 409 with the server's record. Deleted ids are never revived.
 */
export function registerCollection<V>(app: Hono, deps: Dependencies, spec: CollectionSpec<V>): void {
  const { table, item, messages, record } = spec;
  const api = orgRoutes(app, deps);
  const current = (row: Row | undefined) => (row && !row.deleted_at ? record(row) : null);
  const visible = (row: Row | undefined, user: AuthUser) => !row || !spec.visible || spec.visible(row, user);
  const find = (db: PoolClient, user: AuthUser, id: string, lock = "FOR UPDATE") =>
    one(db, `SELECT * FROM ${table} WHERE organization_id=$1 AND id=$2 ${lock}`, [user.organizationId, id]);
  const listed = (rows: Row[]) => ({
    success: true,
    [spec.list]: rows.filter((r) => !r.deleted_at).map(record),
    deletedIds: rows.filter((r) => r.deleted_at).map((r) => r.id),
  });

  api.get(spec.path, { access: spec.access.read }, async ({ c, user }) => {
    const { all } = spec;
    if (all) {
      const { where = "", orderBy = "id", params = () => [] } = all;
      const sql = `SELECT * FROM ${table} WHERE organization_id=$1 ${where} ORDER BY ${orderBy}`;
      return listed(await many(deps.pool, sql, [user.organizationId, ...params(user)]));
    }
    const since = normalizeSince(c.req.query("since") ?? "1970-01-01T00:00:00.000000Z");
    if (since === null) refuse(400, "Cursor inválido");
    return transaction(deps.pool, async (db) => {
      await spec.lock?.(db, user.organizationId, true);
      const cursor = await syncCursor(db);
      const rows = await many(
        db,
        `SELECT * FROM ${table} WHERE organization_id=$1 AND updated_at >= $2::timestamptz AND updated_at <= $3::timestamptz ORDER BY updated_at, id`,
        [user.organizationId, since, cursor],
      );
      return { ...listed(rows), serverTimestamp: cursor, ...spec.listExtra };
    });
  });

  api.put(`${spec.path}/:id`, { access: spec.access.write }, async ({ user, id, body, tx }) => {
    const data = await body();
    const parsed = spec.parse(data, id);
    const { baseVersion } = data;
    const write = async (db: PoolClient) => {
      const existing = await find(db, user, id);
      if (!visible(existing, user)) refuse(404, messages.notFound);
      const entry: CollectionWrite<V> = { db, user, id, value: parsed, existing };
      await spec.beforeVersion?.(entry);
      const stale = (row: Row | undefined) => refuse(409, messages.changed, { [item]: current(row) });
      if (existing?.deleted_at || baseVersion !== (existing?.version ?? 0)) stale(existing);
      entry.value = (await spec.afterVersion?.(entry, current(existing))) ?? parsed;
      const columns = {
        ...spec.columns(entry.value),
        ...(existing ? {} : { created_by_id: user.id, created_by_name: user.name, ...(await spec.created?.(entry)) }),
      };
      const names = Object.keys(columns);
      const params = [user.organizationId, id, ...Object.values(columns)];
      const row = existing
        ? await one(
            db,
            `UPDATE ${table} SET ${names.map((n, i) => `${n}=$${i + 3}`)},version=version+1,updated_at=clock_timestamp()
             WHERE organization_id=$1 AND id=$2 AND version=$${params.length + 1} AND deleted_at IS NULL RETURNING *`,
            [...params, baseVersion],
          )
        : await one(
            db,
            `INSERT INTO ${table} (organization_id,id,${names}) VALUES (${params.map((_, i) => `$${i + 1}`)})
             ON CONFLICT (organization_id,id) DO NOTHING RETURNING *`,
            params,
          );
      // Defense in depth: the locks already serialize writers, but a write never lands on an unexpected version.
      if (!row) return stale(await find(db, user, id, ""));
      return { success: true, [item]: record(row), ...(await spec.saved?.(entry)) };
    };
    return tx(write, { lock: async (db) => spec.lock?.(db, user.organizationId) });
  });

  api.delete(`${spec.path}/:id`, { access: spec.access.write }, async ({ c, user, id, tx }) => {
    spec.checkDeleteId?.(id);
    const remove = async (db: PoolClient) => {
      const row = await find(db, user, id);
      if (!row || !visible(row, user)) return refuse(404, messages.notFound);
      if (Number(c.req.query("baseVersion")) !== row.version)
        refuse(409, messages.changedBeforeDelete ?? messages.changed, {
          [item]: spec.deletedInConflict ? record(row) : current(row),
        });
      if (!row.deleted_at) {
        await db.query(
          `UPDATE ${table} SET deleted_at=clock_timestamp(),version=version+1,updated_at=clock_timestamp() WHERE organization_id=$1 AND id=$2`,
          [user.organizationId, id],
        );
        await spec.deleted?.(db, user, id);
      }
      return { success: true };
    };
    return tx(remove, { lock: async (db) => (spec.deleteLock ?? spec.lock)?.(db, user.organizationId) });
  });
}
