import {
  PROJECT_HISTORY_LIMITS,
  historyContentEqual,
  projectHistoryChanges,
  projectHistoryKind,
  type ProjectHistoryEntry,
  type ProjectHistoryKind,
} from "../../../shared/projectHistory.js";
import { many, one, type Row } from "../sql.js";
import type { Pool, PoolClient } from "pg";
import type { AuthUser } from "../dependencies.js";

/**
 * Change history of proposals (migration 018, `shared/projectHistory.ts`). Written only by `saveProject`, inside the
 * transaction of the write it describes; read page by page by `GET /api/projects/:id/history`.
 */

export interface HistoryRow {
  seq: string;
  id: string;
  organization_id: string;
  project_id: string;
  version: number;
  kind: ProjectHistoryKind;
  source: "app" | "agent";
  author_id: string | null;
  author_name: string;
  created_at: Date;
  updated_at: Date;
  changes: ProjectHistoryEntry["changes"];
  change_count: number;
  restored_from: ProjectHistoryEntry["restoredFrom"];
  snapshot: Row | null;
}

/** The proposal as it was saved: its document plus the trash flag, which lives in its own column. */
export interface SavedState {
  data_json: Row;
  is_deleted: boolean;
  version: number;
  updated_at: Date;
  last_modified_by_name: string;
  last_modified_by_id?: string | null;
}
export const documentOf = (state: SavedState): Row => ({ ...state.data_json, isDeleted: state.is_deleted });

export interface HistoryOptions {
  kind?: "restored";
  restoredFrom?: { entryId: string; version: number; at: string };
}

const COLUMNS =
  "seq,id,organization_id,project_id,version,kind,source,author_id,author_name,created_at,updated_at,changes,change_count,restored_from";

async function insertEntry(db: PoolClient, columns: Row) {
  const names = Object.keys(columns);
  const values = Object.values(columns).map((value) =>
    value && typeof value === "object" && !(value instanceof Date) ? JSON.stringify(value) : value,
  );
  await db.query(`INSERT INTO project_history (${names}) VALUES (${names.map((_, i) => `$${i + 1}`)})`, values);
}
const entryId = () => `hist-${crypto.randomUUID()}`;

/**
 * Records the write `before` → `after` of a proposal (`before` absent: a creation). The caller has already decided the
 * content changed (`historyContentEqual`). Consecutive edits of the same author within
 * `PROJECT_HISTORY_LIMITS.coalesceMinutes` are grouped in one entry, whose diff is taken against the point before it; a
 * group that ends with no net change disappears.
 */
export async function recordProjectHistory(
  db: PoolClient,
  user: AuthUser,
  organizationId: string,
  projectId: string,
  before: SavedState | undefined,
  after: SavedState,
  options: HistoryOptions = {},
): Promise<void> {
  const source = user.agent ? "agent" : "app";
  const author = { author_id: user.id, author_name: user.name, source };
  const base = { organization_id: organizationId, project_id: projectId };
  const document = documentOf(after);
  if (!before) {
    await insertEntry(db, {
      id: entryId(),
      ...base,
      ...author,
      version: after.version,
      kind: "created",
      snapshot: document,
    });
    return;
  }
  const previous = documentOf(before);
  const latest = await one<HistoryRow>(
    db,
    `SELECT ${COLUMNS}, clock_timestamp() - updated_at < make_interval(mins => $2) AS recent FROM project_history WHERE project_id=$1 ORDER BY seq DESC LIMIT 1`,
    [projectId, PROJECT_HISTORY_LIMITS.coalesceMinutes],
  );
  if (!latest) await insertBaseline(db, base, before);
  const { changes, total } = projectHistoryChanges(previous, document);
  const kind: ProjectHistoryKind = options.kind ?? projectHistoryKind(previous, document, changes);
  const groups =
    kind === "edited" &&
    latest?.kind === "edited" &&
    (latest as HistoryRow & { recent: boolean }).recent &&
    latest.author_id === user.id &&
    latest.source === source;
  if (groups) {
    const point = await one<{ snapshot: Row | null }>(
      db,
      "SELECT snapshot FROM project_history WHERE project_id=$1 AND seq < $2 ORDER BY seq DESC LIMIT 1",
      [projectId, latest.seq],
    );
    if (point?.snapshot) {
      if (historyContentEqual(point.snapshot, document)) {
        await db.query("DELETE FROM project_history WHERE seq=$1", [latest.seq]);
        return;
      }
      const grouped = projectHistoryChanges(point.snapshot, document);
      await db.query(
        "UPDATE project_history SET version=$2, updated_at=clock_timestamp(), changes=$3, change_count=$4, snapshot=$5 WHERE seq=$1",
        [latest.seq, after.version, JSON.stringify(grouped.changes), grouped.total, JSON.stringify(document)],
      );
      return;
    }
  }
  await insertEntry(db, {
    id: entryId(),
    ...base,
    ...author,
    version: after.version,
    kind,
    changes,
    change_count: total,
    restored_from: options.restoredFrom ?? null,
    snapshot: document,
  });
  await prune(db, projectId);
}

/** A proposal saved before the history existed: its state before the first change becomes the starting point. */
async function insertBaseline(db: PoolClient, base: Row, before: SavedState) {
  await insertEntry(db, {
    id: entryId(),
    ...base,
    author_id: before.last_modified_by_id ?? null,
    author_name: before.last_modified_by_name || "—",
    source: "app",
    version: before.version,
    kind: "baseline",
    created_at: before.updated_at,
    updated_at: before.updated_at,
    snapshot: documentOf(before),
  });
}

/**
 * Records that an ADMIN locked or unlocked a proposal (migration 019): its own entry, without changes nor snapshot (the
 * content did not change, so there is nothing to restore). A proposal without history gets its `baseline` first.
 */
export async function recordLockChange(
  db: PoolClient,
  user: AuthUser,
  organizationId: string,
  projectId: string,
  before: SavedState,
  after: SavedState,
  kind: "locked" | "unlocked",
): Promise<void> {
  const base = { organization_id: organizationId, project_id: projectId };
  if (!(await one(db, "SELECT 1 FROM project_history WHERE project_id=$1 LIMIT 1", [projectId])))
    await insertBaseline(db, base, before);
  await insertEntry(db, {
    id: entryId(),
    ...base,
    author_id: user.id,
    author_name: user.name,
    source: user.agent ? "agent" : "app",
    version: after.version,
    kind,
  });
  await prune(db, projectId);
}

/** Retention: the latest `snapshots` entries stay restorable, at most `entries` are kept. */
async function prune(db: PoolClient, projectId: string) {
  const { snapshots, entries } = PROJECT_HISTORY_LIMITS;
  await db.query(
    `UPDATE project_history SET snapshot=NULL WHERE project_id=$1 AND snapshot IS NOT NULL AND seq <
       (SELECT seq FROM project_history WHERE project_id=$1 AND snapshot IS NOT NULL ORDER BY seq DESC OFFSET $2 LIMIT 1)`,
    [projectId, snapshots - 1],
  );
  await db.query(
    `DELETE FROM project_history WHERE project_id=$1 AND seq <
       (SELECT seq FROM project_history WHERE project_id=$1 ORDER BY seq DESC OFFSET $2 LIMIT 1)`,
    [projectId, entries - 1],
  );
}

export function historyEntry(row: HistoryRow & { restorable?: boolean }): ProjectHistoryEntry {
  return {
    id: row.id,
    projectId: row.project_id,
    version: row.version,
    kind: row.kind,
    source: row.source,
    authorId: row.author_id,
    authorName: row.author_name,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    changes: row.changes,
    changeCount: row.change_count,
    restorable: row.restorable ?? row.snapshot != null,
    restoredFrom: row.restored_from ?? null,
  };
}

/** One page, newest first; `cursor` is the opaque `nextCursor` of the previous page. */
export async function listProjectHistory(
  pool: Pool,
  organizationId: string,
  projectId: string,
  cursor: string | null,
  limit: number,
) {
  const rows = await many<HistoryRow & { restorable: boolean }>(
    pool,
    `SELECT ${COLUMNS}, snapshot IS NOT NULL AS restorable FROM project_history
     WHERE project_id=$1 AND organization_id=$2 AND ($3::bigint IS NULL OR seq < $3::bigint)
     ORDER BY seq DESC LIMIT $4`,
    [projectId, organizationId, cursor, limit + 1],
  );
  const page = rows.slice(0, limit);
  return {
    entries: page.map(historyEntry),
    nextCursor: rows.length > limit ? String(page.at(-1)!.seq) : null,
  };
}

/** The entry `entryId` of the proposal, with its snapshot (null once pruned). */
export const findHistoryEntry = (db: PoolClient, organizationId: string, projectId: string, id: string) =>
  one<HistoryRow>(
    db,
    `SELECT ${COLUMNS}, snapshot FROM project_history WHERE id=$1 AND project_id=$2 AND organization_id=$3`,
    [id, projectId, organizationId],
  );
