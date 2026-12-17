import {
  commercialContent,
  reportContent,
  type ProposalCommercial,
  type ProposalCommercialReport,
} from "../../../shared/proposalCommercial.js";
import { canonicalProposalDate } from "../../../shared/proposalDates.js";
import { equipmentTotals, migrateLegacySpecs, readEquipment } from "../../../shared/equipment/index.js";
import { resolveMembership } from "../membership.js";
import { advisoryLock, many, one, type Row } from "../sql.js";
import { storeDocumentAssets } from "./documentAssets.js";
import { documentOf, recordLockChange, recordProjectHistory, type HistoryOptions } from "./projectHistory.js";
import { historyContentEqual } from "../../../shared/projectHistory.js";
import { changesLockedContent, type ProposalLock } from "../../../shared/projectLock.js";
import { isAdministrator } from "../../../shared/permissions.js";
import type { PoolClient } from "pg";
import type { AuthUser } from "../dependencies.js";

export interface ProjectRow {
  id: string;
  organization_id: string;
  version: number;
  data_json: Row;
  created_by_id: string;
  created_by_name: string;
  created_by_email: string;
  last_modified_by_id: string | null;
  last_modified_by_name: string;
  updated_at: Date;
  created_at: Date;
  is_deleted: boolean;
  deleted_at: Date | null;
  deleted_by: string | null;
  system_capacity_kwp: number;
  /** Migration 019: who locked the proposal (all three or none). */
  locked_at: Date | null;
  locked_by_id: string | null;
  locked_by_name: string | null;
}

/** The lock of a proposal, from its columns (never from the document), or undefined. */
export const proposalLock = (row: ProjectRow): ProposalLock | undefined =>
  row.locked_at
    ? { lockedAt: row.locked_at.toISOString(), lockedById: row.locked_by_id!, lockedByName: row.locked_by_name! }
    : undefined;

/**
 * A write that would change what a lock protects (`changesLockedContent`) on a locked proposal, by someone who is not
 * an ADMIN. Routes answer 409 `proposal_locked` with the saved proposal; the push reports it as a conflict.
 */
export class ProposalLockedError extends Error {
  constructor(readonly row: ProjectRow) {
    super("proposal_locked");
    this.name = "ProposalLockedError";
  }
}

/**
 * Would `user` storing `document` (stored form: image references, `isDeleted` included) change the locked content of
 * `existing`? Only a non-ADMIN on a locked proposal can; commercial follow-up, client, folder and group are exempt.
 */
export const breaksLock = (user: AuthUser, existing: ProjectRow | undefined, document: Row): boolean =>
  !!existing?.locked_at && !isAdministrator(user) && changesLockedContent(documentOf(existing), document);

export function canonicalProject(row: ProjectRow) {
  // A `lock` inside the document is never authoritative: only the columns are (migration 019).
  const { lock: _stored, ...data } = row.data_json;
  const lock = proposalLock(row);
  return {
    ...data,
    id: row.id,
    organizationId: row.organization_id,
    version: row.version,
    baseVersion: row.version,
    authorId: row.created_by_id,
    authorName: row.created_by_name,
    authorEmail: row.created_by_email,
    lastModifiedBy: row.last_modified_by_name,
    lastModifiedAt: row.updated_at.toISOString(),
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    syncStatus: "synced",
    isDeleted: row.is_deleted,
    deletedAt: row.deleted_at?.toISOString() ?? null,
    deletedBy: row.deleted_by,
    ...(lock ? { lock } : {}),
  };
}

/** All project mutations and pull use this transaction lock, giving the returned delta cursor a coherent cut. */
export const lockOrganization = (db: PoolClient, organizationId: string) =>
  advisoryLock(db, `solarsim-projects:${organizationId}`);

const insert = (db: PoolClient, table: string, columns: Row) => {
  const names = Object.keys(columns);
  const sql = `INSERT INTO ${table} (${names}) VALUES (${names.map((_, i) => `$${i + 1}`)})`;
  return db.query(sql, Object.values(columns));
};

async function notify(db: PoolClient, user: AuthUser, project: Row, action: string) {
  await insert(db, "team_notifications", {
    id: `notif-${crypto.randomUUID()}`,
    organization_id: user.organizationId,
    user_id: user.id,
    project_id: project.id,
    project_code: project.client?.projectId ?? "",
    client_name: project.client?.name ?? "Cliente",
    author_name: user.name,
    action,
    message: `${user.name}: ${action.toLowerCase()} de propuesta ${project.client?.name ?? project.id}`,
  });
}

/** Only the exact pre-report note can retain its historical salesperson and attribution. */
export function isLegacyCommercialReport(report: ProposalCommercialReport, existing?: ProjectRow): boolean {
  const prior = existing?.data_json.commercial as ProposalCommercial | undefined;
  if (!existing || !prior?.note.trim() || prior.reports?.length) return false;
  const { status, note, ownerId, ownerName } = prior;
  const { id } = existing;
  const legacy = { id: `legacy-${id}`, projectId: id, status, note, ownerId, ownerName, createdAt: "" };
  return JSON.stringify(reportContent(report)) === JSON.stringify(reportContent(legacy));
}

/**
 * Commercial state to store: reports are only appended and every new one is attributed to who saves it; the state
 * itself is stamped only when its content changed. Attribution never comes from the client.
 */
async function nextCommercial(
  db: PoolClient,
  user: AuthUser,
  supplied: ProposalCommercial | undefined,
  existing?: ProjectRow,
): Promise<ProposalCommercial | undefined> {
  const prior = existing?.data_json.commercial as ProposalCommercial | undefined;
  if (!supplied) return prior;
  const member = async (id?: string) => (id ? await resolveMembership(db, id, user.organizationId) : null);
  const reports: ProposalCommercialReport[] = [...(prior?.reports || [])];
  for (const report of supplied.reports || []) {
    if (reports.some((old) => old.id === report.id)) continue;
    if (isLegacyCommercialReport(report, existing)) {
      const createdAt = prior!.updatedAt || existing!.updated_at.toISOString();
      reports.push({ ...report, createdAt, createdById: prior!.updatedById, createdByName: prior!.updatedByName });
      continue;
    }
    const owner = await member(report.ownerId);
    reports.push({
      ...report,
      ...{ ownerId: owner?.id, ownerName: owner?.name, createdById: user.id, createdByName: user.name },
    });
  }
  if (reports.length > 500) throw new Error("commercial_report_limit");
  const content = (commercial: ProposalCommercial) => JSON.stringify(commercialContent(commercial));
  if (prior && content({ ...supplied, reports }) === content(prior)) return prior;
  const { ownerId } = supplied;
  const keptName =
    ownerId === prior?.ownerId
      ? prior?.ownerName
      : !prior && ownerId === existing?.created_by_id
        ? existing?.created_by_name
        : undefined;
  return {
    ...supplied,
    reports,
    ownerId: ownerId || undefined,
    ownerName: (await member(ownerId))?.name || keptName,
    updatedAt: new Date().toISOString(),
    updatedById: user.id,
    updatedByName: user.name,
  };
}

/**
 * Stores a proposal and records the change in its history (migration 018). A write that leaves the content as it is
 * (`historyContentEqual`: only stamps, versions or key order differ) stores nothing: same version, same `updated_at`, no
 * history entry nor team notification; the saved proposal is returned as it was.
 *
 * The lock (migration 019) is applied here, the only write path of proposals: a `lock` sent by a client is dropped, and
 * a non-ADMIN change of locked content throws `ProposalLockedError` before anything is written.
 */
export async function saveProject(
  db: PoolClient,
  user: AuthUser,
  input: Row,
  existing?: ProjectRow,
  history: HistoryOptions = {},
) {
  const prior = existing?.data_json;
  const { forceOverwrite: _overwrite, forceNewVersion: _fork, lock: _lock, ...content } = input;
  // Capacity comes from the groups clients save (`specs.panels`); old documents derive them from the legacy mirror.
  // Specs are stored as groups only: the lock check, the history comparison and the stored JSON all see that same
  // form, so a legacy mirror field (`panelCount`…) can never ride along an exempt change.
  const { specs } = input;
  const hasSpecs = specs && typeof specs === "object" && !Array.isArray(specs);
  if (hasSpecs) content.specs = migrateLegacySpecs(specs);
  const version = existing ? existing.version + 1 : 1;
  // Server-controlled attribution cannot be supplied by a client and foreign company documents cannot be uploaded accidentally.
  const data = {
    ...content,
    commercial: await nextCommercial(db, user, input.commercial ?? prior?.commercial, existing),
    proposalLink: input.proposalLink ?? prior?.proposalLink,
    // The creation date is fixed at INSERT; an update never stores another one in the document.
    ...(existing?.created_at ? { createdAt: existing.created_at.toISOString() } : {}),
    id: input.id,
    organizationId: user.organizationId,
    version,
    baseVersion: version,
    authorId: existing?.created_by_id ?? user.id,
    authorName: existing?.created_by_name ?? user.name,
    authorEmail: existing?.created_by_email ?? user.email,
    lastModifiedBy: user.name,
    syncStatus: "synced",
  };
  // Images of the document are stored once per organization; the proposal keeps references (shared/documentAssets.ts).
  const document = await storeDocumentAssets(db, user.organizationId, data);
  const deleted = input.isDeleted === true;
  if (breaksLock(user, existing, { ...document, isDeleted: deleted })) throw new ProposalLockedError(existing!);
  if (existing && historyContentEqual(documentOf(existing), { ...document, isDeleted: deleted }))
    return canonicalProject(existing);
  const params = [
    input.id,
    user.organizationId,
    user.id,
    user.name,
    input.client?.name ?? "Cliente",
    input.client?.projectId ?? "",
    hasSpecs ? equipmentTotals(readEquipment(content.specs)).capacityKWp : 0,
    version,
    JSON.stringify(document),
    deleted,
    deleted ? (existing?.deleted_at ?? new Date()) : null,
    deleted ? user.name : null,
  ];
  const row = existing
    ? await one<ProjectRow>(
        db,
        `UPDATE projects SET last_modified_by_id=$3,last_modified_by_name=$4,client_name=$5,project_code=$6,system_capacity_kwp=$7,version=$8,data_json=$9,is_deleted=$10,deleted_at=$11,deleted_by=$12,updated_at=clock_timestamp() WHERE id=$1 AND organization_id=$2 AND version=$13 RETURNING *`,
        [...params, existing.version],
      )
    : await one<ProjectRow>(
        db,
        // Creation only: updates never touch created_at. A proposal drafted offline reports its own date (same rule the
        // app uses to display it, shared/proposalDates.ts), capped at the server clock; LEAST ignores NULL, so no valid
        // value means the server clock.
        `INSERT INTO projects (id,organization_id,created_by_id,created_by_name,last_modified_by_id,last_modified_by_name,client_name,project_code,system_capacity_kwp,version,data_json,is_deleted,deleted_at,deleted_by,created_by_email,created_at,updated_at) VALUES ($1,$2,$3,$4,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,LEAST($14::timestamptz,clock_timestamp()),clock_timestamp()) RETURNING *`,
        [...params, user.email, canonicalProposalDate(input.createdAt)],
      );
  if (!row) throw new Error("Concurrent project change rejected");
  await recordProjectHistory(db, user, user.organizationId, row.id, existing, row, history);
  const project = canonicalProject(row);
  await notify(db, user, project, existing ? "UPDATE" : "CREATE");
  return project;
}

/** The 30-day purge runs on locked proposals too; emptying the trash keeps them unless an ADMIN does it. */
/**
 * Locks (`user`, now) or unlocks a proposal at `existing.version` (the caller checked CAS, trash and ADMIN): a new
 * version and `updated_at` (clients pull it), the document untouched but for its version stamps, and a `locked` or
 * `unlocked` history entry.
 */
export async function setProjectLock(db: PoolClient, user: AuthUser, existing: ProjectRow, locked: boolean) {
  const version = existing.version + 1;
  const row = await one<ProjectRow>(
    db,
    `UPDATE projects SET locked_at=CASE WHEN $3 THEN clock_timestamp() END,
       locked_by_id=CASE WHEN $3 THEN $4 END, locked_by_name=CASE WHEN $3 THEN $5 END,
       version=$6, data_json=data_json || jsonb_build_object('version',$6::int,'baseVersion',$6::int),
       updated_at=clock_timestamp()
     WHERE id=$1 AND organization_id=$2 AND version=$7 RETURNING *`,
    [existing.id, user.organizationId, locked, user.id, user.name, version, existing.version],
  );
  if (!row) throw new Error("Concurrent project change rejected");
  const kind = locked ? "locked" : "unlocked";
  await recordLockChange(db, user, user.organizationId, row.id, existing, row, kind);
  return canonicalProject(row);
}

const HARD_DELETE = {
  expired: "is_deleted = TRUE AND deleted_at < clock_timestamp() - INTERVAL '30 days'",
  trash: "is_deleted = TRUE AND (locked_at IS NULL OR $2::boolean)",
  id: "id = $2",
};
export async function hardDelete(
  db: PoolClient,
  user: AuthUser,
  filter: keyof typeof HARD_DELETE,
  id?: string,
): Promise<string[]> {
  const deleted = await many<{ id: string }>(
    db,
    `WITH removed AS (DELETE FROM projects WHERE organization_id=$1 AND ${HARD_DELETE[filter]} RETURNING id,organization_id) INSERT INTO project_tombstones (id,organization_id,deleted_at) SELECT id,organization_id,clock_timestamp() FROM removed ON CONFLICT(id) DO UPDATE SET deleted_at=EXCLUDED.deleted_at RETURNING id`,
    [user.organizationId, ...(filter === "id" ? [id] : filter === "trash" ? [isAdministrator(user)] : [])],
  );
  return deleted.map((r) => r.id);
}
