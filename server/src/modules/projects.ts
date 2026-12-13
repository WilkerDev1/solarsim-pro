import { isProposalLink } from "../../../shared/proposalLinks.js";
import {
  commercialCopy,
  isProposalCommercial,
  reportContent,
} from "../../../shared/proposalCommercial.js";
import { migrateLegacySpecs } from "../../../shared/equipment/index.js";
import { isWriterRole } from "../../../shared/permissions.js";
import { resolveMembership } from "../membership.js";
import { lockCurrentMembership } from "../membership.js";
import { readObjectBody } from "../request.js";
import { touchLastSeen } from "../security.js";
import type { Hono } from "hono";
import type { Dependencies } from "../dependencies.js";
import {
  canonicalProject,
  checkpoint,
  hardDelete,
  isLegacyCommercialReport,
  lockOrganization,
  saveProject,
  type ProjectRow,
} from "./projectRepository.js";
import { projectJson } from "./documentAssets.js";
const validId = (id: unknown): id is string =>
  typeof id === "string" && id.length > 0 && id.length <= 128;
export function registerProjectsRoutes(app: Hono, deps: Dependencies): void {
  const { pool, authenticate } = deps;
  app.post("/api/sync/pull", async (c) => {
    const user = await authenticate(c);
    if (!user) return c.json({ error: "No autorizado" }, 401);
    const body = await readObjectBody(c).catch((): Record<string, any> => ({}));
    const since = body.lastSyncTimestamp ?? "1970-01-01T00:00:00.000Z";
    if (typeof since !== "string" || !Number.isFinite(Date.parse(since)))
      return c.json({ error: "Cursor inválido" }, 400);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await lockOrganization(client, user.organizationId);
      const denied = await lockCurrentMembership(client, user, false);
      if (denied) {
        await client.query("ROLLBACK");
        return c.json({ error: "La sesión o los permisos cambiaron" }, denied);
      }
      await hardDelete(client, user, "expired");
      const cursor = (
        await client.query(
          "SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"') as cursor",
        )
      ).rows[0].cursor;
      const rows = await client.query<ProjectRow>(
        "SELECT * FROM projects WHERE organization_id=$1 AND updated_at >= $2::timestamptz AND updated_at <= $3::timestamptz ORDER BY updated_at, id",
        [user.organizationId, since, cursor],
      );
      // Tombstones are permanent and returned in full: a machine offline for years still cannot resurrect a purged document.
      const tombstones = await client.query(
        "SELECT id FROM project_tombstones WHERE organization_id=$1",
        [user.organizationId],
      );
      await client.query("COMMIT");
      // Activity of the account (agents excluded): throttled, never `version` nor `updated_at`. On this same connection:
      // asking the pool for another one while holding this would exhaust it under concurrent pulls.
      if (!user.agent) await touchLastSeen(client, user.id);
      return projectJson(c, pool, user.organizationId, {
        success: true,
        serverTimestamp: cursor,
        projects: rows.rows.map(canonicalProject),
        deletedIds: tombstones.rows.map((r) => r.id),
        count: rows.rows.length,
      });
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  });
  app.post("/api/sync/push", async (c) => {
    const user = await authenticate(c);
    if (!user) return c.json({ error: "No autorizado" }, 401);
    if (user.role === "LECTOR")
      return c.json({ error: "Permisos insuficientes" }, 403);
    const { projects } = await readObjectBody(c);
    if (
      !Array.isArray(projects) ||
      projects.length > 200 ||
      projects.some((p) => !p || !validId(p.id) || !p.client || !p.specs)
    )
      return c.json({ error: "Lote de proyectos inválido (máximo 200)" }, 400);
    const client = await pool.connect();
    const results: Record<string, any>[] = [];
    try {
      await client.query("BEGIN");
      await lockOrganization(client, user.organizationId);
      const denied = await lockCurrentMembership(client, user, true);
      if (denied) {
        await client.query("ROLLBACK");
        return c.json({ error: "La sesión o los permisos cambiaron" }, denied);
      }
      // Lock IDs in a stable order across tenants, then publish parents before their children.
      const ordered = [...projects].sort((a, b) => a.id.localeCompare(b.id));
      for (const input of ordered)
        await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
          `solarsim-project-id:${input.id}`,
        ]);
      const rank = (input: any, seen = new Set<string>()): number => {
        if (seen.has(input.id)) return 0;
        seen.add(input.id);
        const parent = ordered.find(
          (p) => p.id === input.proposalLink?.parentId,
        );
        return parent ? 1 + rank(parent, seen) : 0;
      };
      ordered.sort((a, b) => rank(a) - rank(b) || a.id.localeCompare(b.id));
      for (const input of ordered) {
        const existing = (
          await client.query<ProjectRow>(
            "SELECT * FROM projects WHERE id=$1 FOR UPDATE",
            [input.id],
          )
        ).rows[0];
        const deleted =
          (
            await client.query(
              "SELECT id FROM project_tombstones WHERE id=$1",
              [input.id],
            )
          ).rows.length > 0;
        const conflict = (reason: string, row?: ProjectRow) =>
          results.push({
            id: input.id,
            originalId: input.id,
            status: "conflict",
            reason,
            localVersion: input.baseVersion ?? null,
            ...(row
              ? {
                  serverVersion: row.version,
                  serverProject: canonicalProject(row),
                  lastModifiedByName: row.last_modified_by_name,
                  lastModifiedAt: row.updated_at.toISOString(),
                }
              : {}),
          });
        if (deleted) {
          conflict("deleted");
          continue;
        }
        if (
          (input.organizationId &&
            input.organizationId !== user.organizationId) ||
          (existing && existing.organization_id !== user.organizationId)
        ) {
          conflict("organization_mismatch");
          continue;
        }
        if (input.commercial !== undefined) {
          if (!isProposalCommercial(input.commercial)) {
            conflict("invalid_commercial", existing);
            continue;
          }
          // A legacy proposal already attributes ownership to its stored author.
          // Preserve that identity on first migration, even after deactivation.
          const previousOwnerId = existing?.data_json.commercial
            ? existing.data_json.commercial.ownerId
            : existing?.created_by_id;
          if (
            input.commercial.ownerId &&
            input.commercial.ownerId !== previousOwnerId &&
            !(await resolveMembership(
              client,
              input.commercial.ownerId,
              user.organizationId,
            ))
          ) {
            conflict("invalid_commercial_owner", existing);
            continue;
          }
        }
        if (input.commercial?.reports) {
          const prior = existing?.data_json.commercial?.reports || [];
          const invalid = input.commercial.reports.some(
            (report: any) =>
              report.projectId !== input.id ||
              prior.some(
                (old: any) =>
                  old.id === report.id &&
                  JSON.stringify(reportContent(old)) !==
                    JSON.stringify(reportContent(report)),
              ),
          );
          if (
            invalid ||
            new Set(
              [...prior, ...input.commercial.reports].map(
                (report: any) => report.id,
              ),
            ).size > 500
          ) {
            conflict("invalid_commercial_report", existing);
            continue;
          }
          let invalidOwner = false;
          for (const report of input.commercial.reports)
            if (
              report.ownerId &&
              !prior.some((old: any) => old.id === report.id) &&
              !isLegacyCommercialReport(report, existing) &&
              !(await resolveMembership(
                client,
                report.ownerId,
                user.organizationId,
              ))
            )
              invalidOwner = true;
          if (invalidOwner) {
            conflict("invalid_commercial_owner", existing);
            continue;
          }
        }
        if (input.proposalLink !== undefined) {
          if (!isProposalLink(input.proposalLink)) {
            conflict("invalid_proposal_link", existing);
            continue;
          }
          let cursor = input.proposalLink.parentId;
          const visited = new Set([input.id]);
          let invalid = false;
          while (cursor) {
            if (visited.has(cursor) || visited.size > 50) {
              invalid = true;
              break;
            }
            visited.add(cursor);
            const parent = (
              await client.query<ProjectRow>(
                "SELECT * FROM projects WHERE id=$1 AND organization_id=$2",
                [cursor, user.organizationId],
              )
            ).rows[0];
            if (!parent || parent.is_deleted) {
              if (
                input.proposalLink.parentId ===
                existing?.data_json.proposalLink?.parentId
              )
                break;
              invalid = true;
              break;
            }
            cursor = parent.data_json.proposalLink?.parentId;
          }
          if (invalid) {
            conflict("invalid_proposal_link", existing);
            continue;
          }
        }
        // Unknown legacy local folders remain compatible until they are published.
        // Known server folders must belong to this tenant and remain accessible.
        if (input.folderId != null) {
          if (
            typeof input.folderId !== "string" ||
            !input.folderId ||
            input.folderId.length > 64
          ) {
            conflict("invalid_folder");
            continue;
          }
          const folders = (
            await client.query(
              "SELECT organization_id,visibility,created_by_id,deleted_at FROM project_folders WHERE id=$1",
              [input.folderId],
            )
          ).rows;
          const ownFolder = folders.find(
            (folder) => folder.organization_id === user.organizationId,
          );
          const unchanged =
            existing?.data_json?.folderId === input.folderId &&
            !input.forceNewVersion;
          if (
            (folders.length > 0 && !ownFolder) ||
            ownFolder?.deleted_at ||
            (ownFolder?.visibility === "private" &&
              ownFolder.created_by_id !== user.id &&
              !unchanged)
          ) {
            conflict("invalid_folder", existing);
            continue;
          }
        }
        // Clients created offline stay linkable until they are published.
        // Known clients must belong to this tenant and must not be deleted.
        if (input.clientId != null) {
          if (
            typeof input.clientId !== "string" ||
            !input.clientId ||
            input.clientId.length > 64
          ) {
            conflict("invalid_client", existing);
            continue;
          }
          const linked = (
            await client.query(
              "SELECT organization_id,deleted_at FROM clients WHERE id=$1",
              [input.clientId],
            )
          ).rows;
          const ownClient = linked.find(
            (row) => row.organization_id === user.organizationId,
          );
          if ((linked.length > 0 && !ownClient) || ownClient?.deleted_at) {
            conflict("invalid_client", existing);
            continue;
          }
        }
        if (existing && input.forceNewVersion) {
          const id = `${input.id.slice(0, 80)}-fork-${crypto.randomUUID()}`;
          const project = await saveProject(client, user, {
            ...input,
            id,
            // A fork is a new proposal, so it takes the server clock rather than the original's creation date.
            createdAt: undefined,
            forceNewVersion: false,
            commercial: commercialCopy(input, user),
            proposalLink: { parentId: input.id },
          });
          results.push({
            id,
            originalId: input.id,
            status: "forked",
            version: 1,
            project,
          });
          continue;
        }
        if (
          existing &&
          (!Number.isSafeInteger(input.baseVersion) || input.baseVersion < 1)
        ) {
          conflict("base_version_required", existing);
          continue;
        }
        // forceOverwrite never bypasses CAS; the conflict resolver must acknowledge the current server version first.
        if (existing && input.baseVersion !== existing.version) {
          conflict("version_conflict", existing);
          continue;
        }
        const project = await saveProject(client, user, input, existing);
        results.push({
          id: input.id,
          originalId: input.id,
          status: existing ? "updated" : "created",
          version: project.version,
          project,
        });
      }
      await client.query("COMMIT");
      return projectJson(c, pool, user.organizationId, {
        success: true,
        results,
        syncedCount: results.filter((r) => r.status !== "conflict").length,
      });
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  });
  app.delete("/api/projects/:id", async (c) => {
    const user = await authenticate(c);
    if (!user) return c.json({ error: "No autorizado" }, 401);
    if (user.role === "LECTOR")
      return c.json({ error: "Permisos insuficientes" }, 403);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await lockOrganization(client, user.organizationId);
      const denied = await lockCurrentMembership(client, user, true);
      if (denied) {
        await client.query("ROLLBACK");
        return c.json({ error: "La sesión o los permisos cambiaron" }, denied);
      }
      const row = (
        await client.query<ProjectRow>(
          "SELECT * FROM projects WHERE id=$1 AND organization_id=$2 FOR UPDATE",
          [c.req.param("id"), user.organizationId],
        )
      ).rows[0];
      if (!row) {
        const tombstoned =
          (
            await client.query(
              "SELECT id FROM project_tombstones WHERE id=$1 AND organization_id=$2",
              [c.req.param("id"), user.organizationId],
            )
          ).rows.length > 0;
        await client.query("ROLLBACK");
        return tombstoned
          ? c.json({ success: true, deletedIds: [c.req.param("id")] })
          : c.json({ error: "Proyecto no encontrado" }, 404);
      }
      const baseVersion = Number(c.req.query("baseVersion"));
      if (!Number.isSafeInteger(baseVersion) || baseVersion !== row.version) {
        await client.query("ROLLBACK");
        return projectJson(
          c,
          pool,
          user.organizationId,
          {
            error: "Actualiza antes de eliminar",
            serverVersion: row.version,
            serverProject: canonicalProject(row),
          },
          409,
        );
      }
      if (c.req.query("permanent") === "true") {
        if (!row.is_deleted) {
          await client.query("ROLLBACK");
          return projectJson(
            c,
            pool,
            user.organizationId,
            {
              error: "Solo se elimina permanentemente desde papelera",
              serverVersion: row.version,
              serverProject: canonicalProject(row),
            },
            409,
          );
        }
        const ids = await hardDelete(client, user, "id", row.id);
        await client.query("COMMIT");
        return c.json({ success: true, deletedIds: ids });
      }
      const project = row.is_deleted
        ? canonicalProject(row)
        : await saveProject(
            client,
            user,
            { ...row.data_json, id: row.id, isDeleted: true },
            row,
          );
      await client.query("COMMIT");
      return projectJson(c, pool, user.organizationId, {
        success: true,
        version: project.version,
        project,
      });
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  });
  app.post("/api/projects/:id/restore", async (c) => {
    const user = await authenticate(c);
    if (!user) return c.json({ error: "No autorizado" }, 401);
    if (user.role === "LECTOR")
      return c.json({ error: "Permisos insuficientes" }, 403);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await lockOrganization(client, user.organizationId);
      const denied = await lockCurrentMembership(client, user, true);
      if (denied) {
        await client.query("ROLLBACK");
        return c.json({ error: "La sesión o los permisos cambiaron" }, denied);
      }
      const row = (
        await client.query<ProjectRow>(
          "SELECT * FROM projects WHERE id=$1 AND organization_id=$2 FOR UPDATE",
          [c.req.param("id"), user.organizationId],
        )
      ).rows[0];
      if (!row) {
        await client.query("ROLLBACK");
        return c.json({ error: "Proyecto no encontrado" }, 404);
      }
      const baseVersion = Number(c.req.query("baseVersion"));
      if (!Number.isSafeInteger(baseVersion) || baseVersion !== row.version) {
        await client.query("ROLLBACK");
        return projectJson(
          c,
          pool,
          user.organizationId,
          {
            error: "Actualiza antes de restaurar",
            serverVersion: row.version,
            serverProject: canonicalProject(row),
          },
          409,
        );
      }
      const project = row.is_deleted
        ? await saveProject(
            client,
            user,
            { ...row.data_json, id: row.id, isDeleted: false },
            row,
          )
        : canonicalProject(row);
      await client.query("COMMIT");
      return projectJson(c, pool, user.organizationId, {
        success: true,
        version: project.version,
        project,
      });
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  });
  app.delete("/api/trash", async (c) => {
    const user = await authenticate(c);
    if (!user) return c.json({ error: "No autorizado" }, 401);
    if (user.role === "LECTOR")
      return c.json({ error: "Permisos insuficientes" }, 403);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await lockOrganization(client, user.organizationId);
      const denied = await lockCurrentMembership(client, user, true);
      if (denied) {
        await client.query("ROLLBACK");
        return c.json({ error: "La sesión o los permisos cambiaron" }, denied);
      }
      const deletedIds = await hardDelete(client, user, "trash");
      await client.query("COMMIT");
      return c.json({
        success: true,
        deletedCount: deletedIds.length,
        deletedIds,
      });
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  });
  /** Compact search without the full pull (agents and future lightweight clients). Trash is excluded. */
  app.get("/api/projects", async (c) => {
    const user = await authenticate(c);
    if (!user) return c.json({ error: "No autorizado" }, 401);
    const query = (c.req.query("query") ?? "").trim().slice(0, 200);
    const limit = Math.min(
      Math.max(Number.parseInt(c.req.query("limit") ?? "12", 10) || 12, 1),
      50,
    );
    const pattern = `%${query.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
    const clientId = (c.req.query("clientId") ?? "").slice(0, 64);
    const rows = await pool.query<ProjectRow>(
      `SELECT * FROM projects WHERE organization_id=$1 AND is_deleted=FALSE
       AND ($2='' OR client_name ILIKE $3 OR project_code ILIKE $3 OR COALESCE(data_json->'client'->>'province','') ILIKE $3)
       AND ($5='' OR data_json->>'clientId'=$5)
       ORDER BY updated_at DESC, id LIMIT $4`,
      [user.organizationId, query, pattern, limit, clientId],
    );
    return c.json({
      success: true,
      projects: rows.rows.map((r) => ({
        id: r.id,
        name: r.data_json.client?.name ?? "Cliente",
        code: r.data_json.client?.projectId ?? "",
        province: r.data_json.client?.province ?? "",
        status: r.data_json.status ?? null,
        decision: r.data_json.commercial?.status ?? null,
        clientId: r.data_json.clientId ?? null,
        version: r.version,
        updatedAt: r.updated_at.toISOString(),
      })),
      limit,
    });
  });
  app.get("/api/projects/:id", async (c) => {
    const user = await authenticate(c);
    if (!user) return c.json({ error: "No autorizado" }, 401);
    const row = (
      await pool.query<ProjectRow>(
        "SELECT * FROM projects WHERE id=$1 AND organization_id=$2",
        [c.req.param("id"), user.organizationId],
      )
    ).rows[0];
    // Agents see what the search lists: the trash is out of their reach. Desktop sessions still get it.
    if (!row || (user.agent && row.is_deleted))
      return c.json({ error: "Proyecto no encontrado" }, 404);
    return projectJson(c, pool, user.organizationId, {
      success: true,
      project: canonicalProject(row),
    });
  });
  /**
   * Links (clientId string) or unlinks (null) a directory client with CAS on `baseVersion`. Only the link
   * changes: the printed client data stays. Proposals in the trash are read-only. Unlike push, the client
   * must already exist on the server (offline-created clients are a desktop concern).
   */
  app.put("/api/projects/:id/client-link", async (c) => {
    const user = await authenticate(c);
    if (!user) return c.json({ error: "No autorizado" }, 401);
    if (!isWriterRole(user.role))
      return c.json({ error: "Permisos insuficientes" }, 403);
    const body = await readObjectBody(c);
    const clientId = body.clientId;
    if (
      (clientId !== null &&
        (typeof clientId !== "string" || !clientId || clientId.length > 64)) ||
      !Number.isSafeInteger(body.baseVersion) ||
      body.baseVersion < 1
    )
      return c.json({ error: "clientId o baseVersion inválidos" }, 400);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await lockOrganization(client, user.organizationId);
      const denied = await lockCurrentMembership(client, user, true);
      if (denied) {
        await client.query("ROLLBACK");
        return c.json({ error: "La sesión o los permisos cambiaron" }, denied);
      }
      const row = (
        await client.query<ProjectRow>(
          "SELECT * FROM projects WHERE id=$1 AND organization_id=$2 FOR UPDATE",
          [c.req.param("id"), user.organizationId],
        )
      ).rows[0];
      if (!row) {
        await client.query("ROLLBACK");
        return c.json({ error: "Proyecto no encontrado" }, 404);
      }
      if (row.is_deleted || body.baseVersion !== row.version) {
        await client.query("ROLLBACK");
        return c.json(
          {
            error: row.is_deleted
              ? "La propuesta está en la papelera"
              : "La propuesta cambió. Consulta la versión actual.",
            serverVersion: row.version,
          },
          409,
        );
      }
      if (clientId !== null) {
        const linked = (
          await client.query(
            "SELECT 1 FROM clients WHERE organization_id=$1 AND id=$2 AND deleted_at IS NULL",
            [user.organizationId, clientId],
          )
        ).rows[0];
        if (!linked) {
          await client.query("ROLLBACK");
          return c.json({ error: "Cliente no encontrado" }, 404);
        }
      }
      const data: Record<string, any> = { ...row.data_json, id: row.id };
      if (clientId === null) delete data.clientId;
      else data.clientId = clientId;
      const project = await saveProject(client, user, data, row);
      await client.query("COMMIT");
      return projectJson(c, pool, user.organizationId, {
        success: true,
        project,
        version: project.version,
      });
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  });
  app.get("/api/projects/:id/history", async (c) => {
    const user = await authenticate(c);
    if (!user) return c.json({ error: "No autorizado" }, 401);
    const result = await pool.query(
      "SELECT h.* FROM project_version_history h JOIN projects p ON p.id=h.project_id WHERE h.project_id=$1 AND p.organization_id=$2 ORDER BY h.version_number DESC",
      [c.req.param("id"), user.organizationId],
    );
    return projectJson(c, pool, user.organizationId, {
      success: true,
      history: result.rows,
    });
  });
  app.post("/api/projects/:id/history/:versionId/restore", async (c) => {
    const user = await authenticate(c);
    if (!user) return c.json({ error: "No autorizado" }, 401);
    if (user.role === "LECTOR")
      return c.json({ error: "Permisos insuficientes" }, 403);
    const body = await readObjectBody(c).catch((): Record<string, any> => ({}));
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await lockOrganization(client, user.organizationId);
      const denied = await lockCurrentMembership(client, user, true);
      if (denied) {
        await client.query("ROLLBACK");
        return c.json({ error: "La sesión o los permisos cambiaron" }, denied);
      }
      const row = (
        await client.query<ProjectRow>(
          "SELECT * FROM projects WHERE id=$1 AND organization_id=$2 FOR UPDATE",
          [c.req.param("id"), user.organizationId],
        )
      ).rows[0];
      if (!row) {
        await client.query("ROLLBACK");
        return c.json({ error: "Proyecto no encontrado" }, 404);
      }
      if (body.baseVersion !== row.version) {
        await client.query("ROLLBACK");
        return projectJson(
          c,
          pool,
          user.organizationId,
          {
            error: "Actualiza antes de restaurar",
            serverVersion: row.version,
            serverProject: canonicalProject(row),
          },
          409,
        );
      }
      const snapshot = (
        await client.query(
          "SELECT data_json FROM project_version_history WHERE id=$1 AND project_id=$2",
          [c.req.param("versionId"), row.id],
        )
      ).rows[0];
      if (!snapshot) {
        await client.query("ROLLBACK");
        return c.json({ error: "Versión no encontrada" }, 404);
      }
      const project = await saveProject(
        client,
        user,
        {
          ...snapshot.data_json,
          // The history is immutable and may predate 2.7.1 (it can carry the legacy mirror): what is restored is groups only.
          ...(snapshot.data_json?.specs &&
          typeof snapshot.data_json.specs === "object"
            ? { specs: migrateLegacySpecs(snapshot.data_json.specs) }
            : {}),
          commercial: row.data_json.commercial,
          proposalLink: row.data_json.proposalLink,
          // The client link is directory metadata, like the commercial state: history never revives a removed or deleted link.
          clientId: row.data_json.clientId,
          id: row.id,
          isDeleted: row.is_deleted,
        },
        row,
      );
      await client.query("COMMIT");
      return projectJson(c, pool, user.organizationId, {
        success: true,
        project,
        version: project.version,
      });
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  });
}
