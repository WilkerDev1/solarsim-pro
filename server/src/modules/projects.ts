import { isProposalLink } from "../../../shared/proposalLinks.js";
import { commercialCopy, isProposalCommercial, reportContent } from "../../../shared/proposalCommercial.js";
import { migrateLegacySpecs } from "../../../shared/equipment/index.js";
import { resolveMembership } from "../membership.js";
import { readObjectBody } from "../request.js";
import { touchLastSeen } from "../security.js";
import type { Hono } from "hono";
import type { PoolClient } from "pg";
import type { AuthUser, Dependencies } from "../dependencies.js";
import {
  authorizeProposal,
  can,
  isAdministrator,
  PERMISSION_ERROR_CODES,
  PROPOSAL_LOCKED_MESSAGE,
} from "../../../shared/permissions.js";
import { edit, view } from "../http/access.js";
import { isVersion, orgRoutes, refuse, type OrgRequest } from "../http/orgRoute.js";
import { advisoryLock, many, one, syncCursor, type Row } from "../sql.js";
import {
  breaksLock,
  canonicalProject,
  hardDelete,
  isLegacyCommercialReport,
  lockOrganization,
  ProposalLockedError,
  saveProject,
  setProjectLock,
  type ProjectRow,
} from "./projectRepository.js";
import { compactDocumentAssets, projectJson } from "./documentAssets.js";
import { findHistoryEntry, listProjectHistory } from "./projectHistory.js";
import { PROJECT_HISTORY_LIMITS } from "../../../shared/projectHistory.js";
import { clientLinkIsValid, folderLinkIsValid } from "./links.js";

const validId = (id: unknown, max = 64): id is string => typeof id === "string" && id.length > 0 && id.length <= max;
/** `SELECT` of one proposal of the organization. */
const PROJECT = "SELECT * FROM projects WHERE id=$1 AND organization_id=$2";
/** Reading proposals (pull, search, one proposal, its history) and writing them (push, trash, restore). */
const READ = { access: view("proposals") };
const WRITE = { access: edit("proposals") };

type Conflict = { reason: string; row?: ProjectRow };

/** Commercial state: well formed, with a salesperson of the organization and a history that is only appended. */
async function commercialConflict(db: PoolClient, user: AuthUser, input: Row, existing?: ProjectRow) {
  const { commercial } = input;
  if (commercial === undefined) return null;
  if (!isProposalCommercial(commercial)) return "invalid_commercial";
  const saved = existing?.data_json.commercial;
  const isMember = async (id: string) => !!(await resolveMembership(db, id, user.organizationId));
  // A legacy proposal already attributes ownership to its stored author.
  // Preserve that identity on first migration, even after deactivation.
  const previousOwnerId = saved ? saved.ownerId : existing?.created_by_id;
  if (commercial.ownerId && commercial.ownerId !== previousOwnerId && !(await isMember(commercial.ownerId)))
    return "invalid_commercial_owner";
  if (!commercial.reports) return null;
  const prior: any[] = saved?.reports || [];
  const content = (report: any) => JSON.stringify(reportContent(report));
  const rewritten = commercial.reports.some(
    (report: any) =>
      report.projectId !== input.id || prior.some((old) => old.id === report.id && content(old) !== content(report)),
  );
  if (rewritten || new Set([...prior, ...commercial.reports].map((report: any) => report.id)).size > 500)
    return "invalid_commercial_report";
  for (const report of commercial.reports)
    if (
      report.ownerId &&
      !prior.some((old) => old.id === report.id) &&
      !isLegacyCommercialReport(report, existing) &&
      !(await isMember(report.ownerId))
    )
      return "invalid_commercial_owner";
  return null;
}

/** The parent chain must exist, be alive and never loop; an unchanged parent may have gone to the trash. */
async function parentIsValid(db: PoolClient, user: AuthUser, input: Row, existing?: ProjectRow): Promise<boolean> {
  if (!isProposalLink(input.proposalLink)) return false;
  let cursor = input.proposalLink.parentId;
  const unchanged = cursor === existing?.data_json.proposalLink?.parentId;
  const visited = new Set([input.id]);
  while (cursor) {
    if (visited.has(cursor) || visited.size > 50) return false;
    visited.add(cursor);
    const parent: ProjectRow | undefined = await one<ProjectRow>(db, PROJECT, [cursor, user.organizationId]);
    if (!parent || parent.is_deleted) return unchanged;
    cursor = parent.data_json.proposalLink?.parentId;
  }
  return true;
}

/** The directory client a proposal points to (`clientId`), none as null. */
const linkedClient = (project?: Row): unknown => project?.clientId ?? null;

/** A new copy (duplicate, `proposalLink.parentId`) keeps the client of its original in the same organization. */
async function inheritsClient(db: PoolClient, user: AuthUser, input: Row, existing?: ProjectRow): Promise<boolean> {
  if (existing || !isProposalLink(input.proposalLink) || linkedClient(input) === null) return false;
  const parent = await one<ProjectRow>(db, PROJECT, [input.proposalLink.parentId, user.organizationId]);
  return !!parent && linkedClient(parent.data_json) === linkedClient(input);
}

/**
 * Why a pushed proposal cannot be stored, whatever its version; `row` when the client should see the saved one. `user`
 * is the account as the transaction read it again (`tx`'s `currentUser`).
 */
async function findConflict(
  db: PoolClient,
  user: AuthUser,
  input: Row,
  existing?: ProjectRow,
): Promise<Conflict | null> {
  if (await one(db, "SELECT id FROM project_tombstones WHERE id=$1", [input.id])) return { reason: "deleted" };
  const foreign = (organizationId?: string) => !!organizationId && organizationId !== user.organizationId;
  if (foreign(input.organizationId) || (existing && foreign(existing.organization_id)))
    return { reason: "organization_mismatch" };
  const commercial = await commercialConflict(db, user, input, existing);
  if (commercial) return { reason: commercial, row: existing };
  if (input.proposalLink !== undefined && !(await parentIsValid(db, user, input, existing)))
    return { reason: "invalid_proposal_link", row: existing };
  if (input.folderId != null) {
    if (!validId(input.folderId)) return { reason: "invalid_folder" };
    const unchanged = existing?.data_json?.folderId === input.folderId && !input.forceNewVersion;
    if (!(await folderLinkIsValid(db, user, input.folderId, unchanged)))
      return { reason: "invalid_folder", row: existing };
  }
  if (input.clientId != null && !(validId(input.clientId) && (await clientLinkIsValid(db, user, input.clientId))))
    return { reason: "invalid_client", row: existing };
  // Linking, changing or removing the directory client needs Clientes ≥ Ver (as `PUT …/client-link`); keeping the
  // same one (an update, a fork, or a new copy inheriting its original's client) does not.
  if (
    linkedClient(input) !== linkedClient(existing?.data_json) &&
    !can(user, "clients", "view") &&
    !(await inheritsClient(db, user, input, existing))
  )
    return { reason: PERMISSION_ERROR_CODES.moduleForbidden, row: existing };
  if (!existing || input.forceNewVersion) return null;
  // Locked content (migration 019) before CAS: a newer base would not let the change through either.
  const { forceOverwrite: _overwrite, forceNewVersion: _fork, lock: _lock, ...content } = input;
  if (breaksLock(user, existing, { ...compactDocumentAssets(content), isDeleted: input.isDeleted === true }))
    return { reason: "proposal_locked", row: existing };
  if (!isVersion(input.baseVersion)) return { reason: "base_version_required", row: existing };
  // forceOverwrite never bypasses CAS; the conflict resolver must acknowledge the current server version first.
  return input.baseVersion !== existing.version ? { reason: "version_conflict", row: existing } : null;
}

async function pushProject(db: PoolClient, user: AuthUser, input: Row): Promise<Row> {
  const existing = await one<ProjectRow>(db, "SELECT * FROM projects WHERE id=$1 FOR UPDATE", [input.id]);
  const conflict = await findConflict(db, user, input, existing);
  if (conflict)
    return {
      ...{ id: input.id, originalId: input.id, status: "conflict", reason: conflict.reason },
      localVersion: input.baseVersion ?? null,
      ...(conflict.row && {
        ...serverState(conflict.row),
        lastModifiedByName: conflict.row.last_modified_by_name,
        lastModifiedAt: conflict.row.updated_at.toISOString(),
      }),
    };
  if (existing && input.forceNewVersion) {
    const id = `${input.id.slice(0, 80)}-fork-${crypto.randomUUID()}`;
    const project = await saveProject(db, user, {
      ...input,
      id,
      // A fork is a new proposal, so it takes the server clock rather than the original's creation date.
      createdAt: undefined,
      forceNewVersion: false,
      commercial: commercialCopy(input, user),
      proposalLink: { parentId: input.id },
    });
    return { id, originalId: input.id, status: "forked", version: 1, project };
  }
  const project = await saveProject(db, user, input, existing);
  const status = existing ? "updated" : "created";
  return { id: input.id, originalId: input.id, status, version: project.version, project };
}

/** Stable order across tenants (locks), then parents before their children. */
function publishingOrder(projects: Row[]): Row[] {
  const rank = (input: Row, seen = new Set<string>()): number => {
    if (seen.has(input.id)) return 0;
    seen.add(input.id);
    const parent = projects.find((p) => p.id === input.proposalLink?.parentId);
    return parent ? 1 + rank(parent, seen) : 0;
  };
  return [...projects].sort((a, b) => rank(a) - rank(b) || a.id.localeCompare(b.id));
}

const serverState = (row: ProjectRow) => ({ serverVersion: row.version, serverProject: canonicalProject(row) });
type Answer = { body: object; status?: 409 };
const saved = (project: Row): Answer => ({ body: { success: true, version: project.version, project } });
/** Returned before anything is written, so the commit that follows changes nothing. */
const stale = (row: ProjectRow, error: string): Answer => ({ status: 409, body: { error, ...serverState(row) } });
/** 409 `proposal_locked`: a non-ADMIN tried to change, trash, restore or delete a locked proposal. */
const locked = (row: ProjectRow): Answer => ({
  status: 409,
  body: { error: PROPOSAL_LOCKED_MESSAGE, code: "proposal_locked", ...serverState(row) },
});
/** A `ProposalLockedError` of `saveProject` as its answer (the transaction already rolled back). */
const lockedAnswer = (error: unknown): Answer => {
  if (error instanceof ProposalLockedError) return locked(error.row);
  throw error;
};

export function registerProjectsRoutes(app: Hono, deps: Dependencies): void {
  const { pool } = deps;
  const api = orgRoutes(app, deps);
  const json = ({ c, user }: OrgRequest, body: object, status?: number) =>
    projectJson(c, pool, user.organizationId, body, status);
  /**
   * Every project transaction takes the organization's project lock before the membership; `run` gets the account as
   * the transaction read it again, which is the one every permission and lock decision inside uses.
   */
  const projectTx = <T>({ user, tx }: OrgRequest, run: (db: PoolClient, currentUser: AuthUser) => Promise<T>) =>
    tx(run, { lock: (db) => lockOrganization(db, user.organizationId) });
  const notFound = () => refuse(404, "Proyecto no encontrado");

  /** A write over the proposal `:id` that the client edited at `baseVersion`; a 409 carries the server's one. */
  const changeProject = async (
    request: OrgRequest,
    options: { baseVersion: unknown; stale: string; missing?: (db: PoolClient) => Promise<Answer | null> },
    change: (db: PoolClient, row: ProjectRow, currentUser: AuthUser) => Promise<Answer>,
  ): Promise<Response> => {
    const answer = await projectTx(request, async (db, currentUser) => {
      const row = await one<ProjectRow>(db, `${PROJECT} FOR UPDATE`, [request.id, request.user.organizationId]);
      if (!row) return (await options.missing?.(db)) ?? notFound();
      return options.baseVersion === row.version ? change(db, row, currentUser) : stale(row, options.stale);
    }).catch(lockedAnswer);
    return json(request, answer.body, answer.status);
  };

  api.post("/api/sync/pull", READ, async (request) => {
    const { c, user } = request;
    const body = await readObjectBody(c).catch((): Row => ({}));
    const since = body.lastSyncTimestamp ?? "1970-01-01T00:00:00.000Z";
    if (typeof since !== "string" || !Number.isFinite(Date.parse(since))) refuse(400, "Cursor inválido");
    const pulled = await projectTx(request, async (db) => {
      await hardDelete(db, user, "expired");
      const cursor = await syncCursor(db);
      const rows = await many<ProjectRow>(
        db,
        "SELECT * FROM projects WHERE organization_id=$1 AND updated_at >= $2::timestamptz AND updated_at <= $3::timestamptz ORDER BY updated_at, id",
        [user.organizationId, since, cursor],
      );
      // Tombstones are permanent and returned in full: a machine offline for years still cannot resurrect a purged document.
      const tombstones = await many(db, "SELECT id FROM project_tombstones WHERE organization_id=$1", [
        user.organizationId,
      ]);
      return {
        success: true,
        serverTimestamp: cursor,
        projects: rows.map(canonicalProject),
        deletedIds: tombstones.map((r) => r.id),
        count: rows.length,
      };
    });
    // Activity of the account (agents excluded): throttled, never `version` nor `updated_at`. The pull's connection is
    // already back in the pool: asking for another one while holding it would exhaust the pool under concurrent pulls.
    if (!user.agent) await touchLastSeen(pool, user.id);
    return json(request, pulled);
  });

  api.post("/api/sync/push", WRITE, async (request) => {
    const { projects } = await request.body();
    if (
      !Array.isArray(projects) ||
      projects.length > 200 ||
      projects.some((p) => !p || !validId(p.id, 128) || !p.client || !p.specs)
    )
      refuse(400, "Lote de proyectos inválido (máximo 200)");
    const results = await projectTx(request, async (db, currentUser) => {
      for (const { id } of [...projects].sort((a, b) => a.id.localeCompare(b.id)))
        await advisoryLock(db, `solarsim-project-id:${id}`);
      const done: Row[] = [];
      for (const input of publishingOrder(projects)) done.push(await pushProject(db, currentUser, input));
      return done;
    });
    const syncedCount = results.filter((r) => r.status !== "conflict").length;
    return json(request, { success: true, results, syncedCount });
  });

  api.delete("/api/projects/:id", WRITE, (request) => {
    const { c, user, id } = request;
    const missing = async (db: PoolClient) => {
      const sql = "SELECT id FROM project_tombstones WHERE id=$1 AND organization_id=$2";
      return (await one(db, sql, [id, user.organizationId])) ? { body: { success: true, deletedIds: [id] } } : null;
    };
    const baseVersion = Number(c.req.query("baseVersion"));
    return changeProject(
      request,
      { baseVersion, stale: "Actualiza antes de eliminar", missing },
      async (db, row, currentUser) => {
        if (c.req.query("permanent") !== "true")
          return saved(
            row.is_deleted
              ? canonicalProject(row)
              : await saveProject(db, currentUser, { ...row.data_json, id, isDeleted: true }, row),
          );
        if (!row.is_deleted) return stale(row, "Solo se elimina permanentemente desde papelera");
        if (row.locked_at && !isAdministrator(currentUser)) return locked(row);
        return { body: { success: true, deletedIds: await hardDelete(db, currentUser, "id", id) } };
      },
    );
  });

  api.post("/api/projects/:id/restore", WRITE, (request) => {
    const baseVersion = Number(request.c.req.query("baseVersion"));
    return changeProject(
      request,
      { baseVersion, stale: "Actualiza antes de restaurar" },
      async (db, row, currentUser) =>
        saved(
          row.is_deleted
            ? await saveProject(db, currentUser, { ...row.data_json, id: row.id, isDeleted: false }, row)
            : canonicalProject(row),
        ),
    );
  });

  /** Empties the trash; a non-ADMIN keeps the locked proposals there (`lockedIds`). */
  api.delete("/api/trash", WRITE, async (request) => {
    const { user } = request;
    const { deletedIds, lockedIds } = await projectTx(request, async (db, currentUser) => {
      const deletedIds = await hardDelete(db, currentUser, "trash");
      const kept = isAdministrator(currentUser)
        ? []
        : await many(
            db,
            "SELECT id FROM projects WHERE organization_id=$1 AND is_deleted AND locked_at IS NOT NULL ORDER BY id",
            [user.organizationId],
          );
      return { deletedIds, lockedIds: kept.map((row) => row.id) };
    });
    return { success: true, deletedCount: deletedIds.length, deletedIds, lockedIds };
  });

  /**
   * Locks or unlocks a proposal (migration 019, ADR 0016): only an ADMIN (403 `admin_only`), CAS on `baseVersion` (409
   * with `serverProject`), never in the trash (409 `proposal_trashed`). A new version that clients pull, with a
   * `locked`/`unlocked` history entry; asking for the state it already has writes nothing. Not in `AGENT_ROUTES`.
   */
  api.put("/api/projects/:id/lock", WRITE, async (request) => {
    const { user } = request;
    const decision = authorizeProposal(user, "lock");
    if (!decision.ok) refuse(403, decision.message, { code: decision.code });
    const { locked: wanted, baseVersion } = await request.body();
    if (typeof wanted !== "boolean" || !isVersion(baseVersion))
      refuse(400, "locked (booleano) y baseVersion requeridos");
    const answer = await request.tx(
      async (db, currentUser): Promise<Answer> => {
        const row = await one<ProjectRow>(db, `${PROJECT} FOR UPDATE`, [request.id, user.organizationId]);
        if (!row) return notFound();
        if (baseVersion !== row.version) return stale(row, "La propuesta cambió. Consulta la versión actual.");
        if (row.is_deleted)
          return {
            status: 409,
            body: {
              error: "La propuesta está en la papelera: recupérala para bloquearla o desbloquearla.",
              code: "proposal_trashed",
              ...serverState(row),
            },
          };
        if (wanted === !!row.locked_at) return saved(canonicalProject(row));
        return saved(await setProjectLock(db, currentUser, row, wanted));
      },
      { lock: (db) => lockOrganization(db, user.organizationId), access: "admin" },
    );
    return json(request, answer.body, answer.status);
  });

  /** Compact search without the full pull (agents and future lightweight clients). Trash is excluded. */
  api.get("/api/projects", READ, async ({ c, user }) => {
    const query = (c.req.query("query") ?? "").trim().slice(0, 200);
    const limit = Math.min(Math.max(Number.parseInt(c.req.query("limit") ?? "12", 10) || 12, 1), 50);
    const pattern = `%${query.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
    const clientId = (c.req.query("clientId") ?? "").slice(0, 64);
    const rows = await many<ProjectRow>(
      pool,
      `SELECT * FROM projects WHERE organization_id=$1 AND is_deleted=FALSE
       AND ($2='' OR client_name ILIKE $3 OR project_code ILIKE $3 OR COALESCE(data_json->'client'->>'province','') ILIKE $3)
       AND ($5='' OR data_json->>'clientId'=$5)
       ORDER BY updated_at DESC, id LIMIT $4`,
      [user.organizationId, query, pattern, limit, clientId],
    );
    const projects = rows.map(({ id, data_json: data, version, updated_at }) => ({
      id,
      name: data.client?.name ?? "Cliente",
      code: data.client?.projectId ?? "",
      province: data.client?.province ?? "",
      status: data.status ?? null,
      decision: data.commercial?.status ?? null,
      clientId: data.clientId ?? null,
      version,
      updatedAt: updated_at.toISOString(),
    }));
    return { success: true, projects, limit };
  });

  api.get("/api/projects/:id", READ, async (request) => {
    const { user, id } = request;
    const row = await one<ProjectRow>(pool, PROJECT, [id, user.organizationId]);
    // Agents see what the search lists: the trash is out of their reach. Desktop sessions still get it.
    if (!row || (user.agent && row.is_deleted)) return notFound();
    return json(request, { success: true, project: canonicalProject(row) });
  });

  /**
   * Links (clientId string) or unlinks (null) a directory client with CAS on `baseVersion`. Only the link
   * changes: the printed client data stays. Proposals in the trash are read-only. Unlike push, the client
   * must already exist on the server (offline-created clients are a desktop concern). Needs Propuestas = Editar and
   * Clientes ≥ Ver.
   */
  const linkClient = { access: { allOf: [edit("proposals"), view("clients")] } };
  api.put("/api/projects/:id/client-link", linkClient, async (request) => {
    const { user, id } = request;
    const { clientId, baseVersion } = await request.body();
    if ((clientId !== null && !validId(clientId)) || !isVersion(baseVersion))
      refuse(400, "clientId o baseVersion inválidos");
    const project = await projectTx(request, async (db, currentUser) => {
      const row = await one<ProjectRow>(db, `${PROJECT} FOR UPDATE`, [id, user.organizationId]);
      if (!row) return notFound();
      const serverVersion = row.version;
      if (row.is_deleted) refuse(409, "La propuesta está en la papelera", { serverVersion });
      if (baseVersion !== row.version)
        refuse(409, "La propuesta cambió. Consulta la versión actual.", { serverVersion });
      const directory = "SELECT 1 FROM clients WHERE organization_id=$1 AND id=$2 AND deleted_at IS NULL";
      if (clientId !== null && !(await one(db, directory, [user.organizationId, clientId])))
        refuse(404, "Cliente no encontrado");
      const { clientId: _previous, ...data } = row.data_json;
      return saveProject(db, currentUser, { ...data, id, ...(clientId === null ? {} : { clientId }) }, row);
    });
    return json(request, saved(project).body);
  });

  /** Change history of a proposal, newest first and page by page (migration 018). Propuestas ≥ Ver. */
  api.get("/api/projects/:id/history", READ, async ({ c, user, id }) => {
    const cursor = c.req.query("cursor") || null;
    if (cursor !== null && !/^\d{1,18}$/.test(cursor)) refuse(400, "Cursor inválido");
    const { page, maxPage } = PROJECT_HISTORY_LIMITS;
    const limit = Math.min(Math.max(Number.parseInt(c.req.query("limit") ?? "", 10) || page, 1), maxPage);
    if (!(await one(pool, "SELECT 1 FROM projects WHERE id=$1 AND organization_id=$2", [id, user.organizationId])))
      return notFound();
    return { success: true, ...(await listProjectHistory(pool, user.organizationId, id, cursor, limit)) };
  });

  /**
   * Brings the proposal back to the content of a history entry, as a new version (CAS on `baseVersion`) recorded as
   * «restored». Organization metadata is not part of the restore: the commercial follow-up, the proposal group, the
   * directory client link and the folder stay as they are now. A proposal in the trash is read-only.
   */
  api.post("/api/projects/:id/history/:entryId/restore", WRITE, async (request) => {
    const { c, user } = request;
    const { baseVersion } = await readObjectBody(c).catch((): Row => ({}));
    return changeProject(
      request,
      { baseVersion, stale: "Actualiza antes de restaurar" },
      async (db, row, currentUser) => {
        const entry = await findHistoryEntry(db, user.organizationId, row.id, c.req.param("entryId") ?? "");
        if (!entry) return refuse(404, "Punto del historial no encontrado");
        if (!entry.snapshot) return refuse(410, "Este punto ya no se puede restaurar (fuera de la retención)");
        if (row.is_deleted) return stale(row, "La propuesta está en la papelera");
        const { snapshot } = entry;
        const restored = {
          ...snapshot,
          // A snapshot written before 2.7.1 could carry the legacy mirror: what is restored is groups only.
          ...(snapshot.specs && typeof snapshot.specs === "object"
            ? { specs: migrateLegacySpecs(snapshot.specs) }
            : {}),
          commercial: row.data_json.commercial,
          proposalLink: row.data_json.proposalLink,
          clientId: row.data_json.clientId,
          folderId: row.data_json.folderId,
          id: row.id,
          isDeleted: false,
        };
        const restoredFrom = { entryId: entry.id, version: entry.version, at: entry.updated_at.toISOString() };
        return saved(await saveProject(db, currentUser, restored, row, { kind: "restored", restoredFrom }));
      },
    );
  });
}
