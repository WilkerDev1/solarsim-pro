import type { Hono } from "hono";
import type { Pool, PoolClient } from "pg";
import {
  SHA256_HEX,
  UNKNOWN_DOCUMENT_ASSET,
  assetRef,
} from "../../../shared/documentAssets.js";
import { isWriterRole } from "../../../shared/permissions.js";
import type { Dependencies } from "../dependencies.js";
import { lockCurrentMembership } from "../membership.js";
import { readObjectBody } from "../request.js";

/**
 * Manual annexes across devices (migration 013): the PDF bytes are uploaded with `POST /api/document-assets` and
 * downloaded with `GET /api/document-assets/:sha256/file`; these routes only link an annex of a proposal
 * (`customization.attachedPdfs[].id`) to its sha256, once and for good. Links are not part of the proposal: they
 * never change `projects.version`, `updated_at` or what `/api/sync/pull` returns. Not in `AGENT_ROUTES`.
 */

/** Stored text of a PDF uploaded through `POST /api/document-assets` (`JVBERi0` is base64 of `%PDF-`). */
const PDF_MIME_PREFIX = "data:application/pdf;base64,";
const PDF_MAGIC_B64 = "JVBERi0";
const MAX_ID = 128;
const MAX_FILE_NAME = 255;

/** 1–`max` characters, no control characters or lone UTF-16 surrogates (PostgreSQL rejects `\u0000`). */
const isSafeText = (value: unknown, max: number): value is string =>
  typeof value === "string" &&
  value.length > 0 &&
  value.length <= max &&
  !/[\u0000-\u001f\u007f]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(
    value,
  );
const isPositiveInt = (value: unknown): value is number =>
  Number.isSafeInteger(value) &&
  (value as number) > 0 &&
  (value as number) <= 2 ** 31 - 1;

interface AttachmentRow {
  project_id: string;
  attachment_id: string;
  sha256: string;
  file_name: string;
  size_bytes: number;
  page_count: number | null;
  created_by_id: string | null;
  created_at: Date;
}

/**
 * Public shape of a link. `projectId` is the proposal asked about; `sourceProjectId` the one that owns the row
 * (another proposal of the same organization when `inherited`, e.g. a copy made by an older client).
 */
const attachmentJson = (row: AttachmentRow, projectId = row.project_id) => ({
  projectId,
  attachmentId: row.attachment_id,
  sha256: row.sha256,
  ref: assetRef(row.sha256),
  fileName: row.file_name,
  sizeBytes: row.size_bytes,
  pageCount: row.page_count,
  createdById: row.created_by_id,
  createdAt: row.created_at.toISOString(),
  inherited: row.project_id !== projectId,
  sourceProjectId: row.project_id,
});

/** Manual annex ids of `customization.attachedPdfs[]` (catalog annexes resolve via `equipment_assets`, never this table). */
function attachedIds(attached: unknown): string[] {
  if (!Array.isArray(attached)) return [];
  const ids = new Set<string>();
  for (const item of attached)
    if (
      item &&
      typeof item === "object" &&
      item.origin !== "catalog" &&
      isSafeText(item.id, MAX_ID)
    )
      ids.add(item.id);
  return [...ids];
}

const ATTACHED_PDFS = "data_json->'customization'->'attachedPdfs'";

async function selectLink(
  db: Pool | PoolClient,
  organizationId: string,
  projectId: string,
  attachmentId: string,
) {
  return (
    await db.query<AttachmentRow>(
      "SELECT * FROM project_attachment_files WHERE organization_id=$1 AND project_id=$2 AND attachment_id=$3",
      [organizationId, projectId, attachmentId],
    )
  ).rows[0];
}

export function registerProjectAttachmentRoutes(
  app: Hono,
  { pool, authenticate }: Dependencies,
): void {
  /**
   * Links of a proposal, any role of its organization (404 for another one). Annexes of the proposal without a link
   * of their own resolve the oldest link of the same `attachment_id` in another proposal of the same organization.
   */
  app.get("/api/projects/:id/attachments", async (c) => {
    const user = await authenticate(c);
    if (!user) return c.json({ error: "No autorizado" }, 401);
    if (user.agent) return c.json({ error: "Permisos insuficientes" }, 403);
    const projectId = c.req.param("id");
    if (!isSafeText(projectId, MAX_ID))
      return c.json({ error: "Proyecto no encontrado" }, 404);
    const project = (
      await pool.query<{ attached: unknown }>(
        `SELECT ${ATTACHED_PDFS} AS attached FROM projects WHERE id=$1 AND organization_id=$2`,
        [projectId, user.organizationId],
      )
    ).rows[0];
    if (!project) return c.json({ error: "Proyecto no encontrado" }, 404);
    const own = (
      await pool.query<AttachmentRow>(
        "SELECT * FROM project_attachment_files WHERE organization_id=$1 AND project_id=$2 ORDER BY attachment_id",
        [user.organizationId, projectId],
      )
    ).rows;
    const linked = new Set(own.map((row) => row.attachment_id));
    const missing = attachedIds(project.attached).filter(
      (id) => !linked.has(id),
    );
    const inherited = missing.length
      ? (
          await pool.query<AttachmentRow>(
            `SELECT DISTINCT ON (attachment_id) * FROM project_attachment_files
             WHERE organization_id=$1 AND attachment_id = ANY($2::varchar[]) AND project_id<>$3
             ORDER BY attachment_id, created_at ASC, project_id ASC`,
            [user.organizationId, missing, projectId],
          )
        ).rows
      : [];
    const attachments = [...own, ...inherited]
      .map((row) => attachmentJson(row, projectId))
      .sort((a, b) =>
        a.attachmentId < b.attachmentId
          ? -1
          : a.attachmentId > b.attachmentId
            ? 1
            : 0,
      );
    c.header("Cache-Control", "private, no-store");
    return c.json({ success: true, projectId, attachments });
  });

  /**
   * Links one annex to a PDF already stored for the organization. CAS against absence (`baseVersion: 0`): the first
   * link wins and is immutable; the same sha256 again is idempotent, another one is 409 `attachment_conflict`.
   */
  app.put("/api/projects/:id/attachments/:attachmentId", async (c) => {
    const user = await authenticate(c);
    if (!user) return c.json({ error: "No autorizado" }, 401);
    if (user.agent || !isWriterRole(user.role))
      return c.json({ error: "Permisos insuficientes" }, 403);
    const projectId = c.req.param("id");
    const attachmentId = c.req.param("attachmentId");
    const body = await readObjectBody(c);
    const { sha256, baseVersion, fileName, sizeBytes } = body;
    const pageCount = body.pageCount ?? null;
    if (
      !isSafeText(projectId, MAX_ID) ||
      !isSafeText(attachmentId, MAX_ID) ||
      typeof sha256 !== "string" ||
      !SHA256_HEX.test(sha256) ||
      baseVersion !== 0 ||
      !isSafeText(fileName, MAX_FILE_NAME) ||
      !isPositiveInt(sizeBytes) ||
      (pageCount !== null && !isPositiveInt(pageCount))
    )
      return c.json(
        {
          error:
            "Datos del anexo inválidos: sha256, baseVersion 0, fileName (1–255), sizeBytes y pageCount enteros positivos.",
          code: "invalid_attachment",
        },
        400,
      );
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const denied = await lockCurrentMembership(client, user, true);
      if (denied) {
        await client.query("ROLLBACK");
        return c.json({ error: "La sesión o los permisos cambiaron" }, denied);
      }
      // Shared row lock: a concurrent push cannot remove the annex between this check and the insert.
      const project = (
        await client.query<{ is_deleted: boolean; attached: unknown }>(
          `SELECT is_deleted, ${ATTACHED_PDFS} AS attached FROM projects WHERE id=$1 AND organization_id=$2 FOR SHARE`,
          [projectId, user.organizationId],
        )
      ).rows[0];
      const refuse = async (status: 400 | 404 | 409 | 415, payload: object) => {
        await client.query("ROLLBACK");
        return c.json(payload, status);
      };
      if (!project) return refuse(404, { error: "Proyecto no encontrado" });
      if (project.is_deleted)
        return refuse(409, {
          error: "La propuesta está en la papelera",
          code: "project_deleted",
        });
      if (!attachedIds(project.attached).includes(attachmentId))
        return refuse(409, {
          error:
            "La propuesta no tiene ese anexo. Sincroniza la propuesta antes de subir su archivo.",
          code: "attachment_not_in_project",
        });
      const asset = (
        await client.query<{ pdf: boolean }>(
          "SELECT (lower(left(content, $3)) = $4 AND substr(content, $3 + 1, $5) = $6) AS pdf FROM document_assets WHERE organization_id=$1 AND sha256=$2",
          [
            user.organizationId,
            sha256,
            PDF_MIME_PREFIX.length,
            PDF_MIME_PREFIX,
            PDF_MAGIC_B64.length,
            PDF_MAGIC_B64,
          ],
        )
      ).rows[0];
      if (!asset)
        return refuse(400, {
          error:
            "El servidor no tiene ese archivo. Súbelo antes de vincularlo.",
          code: UNKNOWN_DOCUMENT_ASSET,
        });
      if (!asset.pdf)
        return refuse(415, {
          error: "Solo se pueden vincular archivos PDF como anexos.",
          code: "unsupported_media_type",
        });
      const inserted = (
        await client.query<AttachmentRow>(
          `INSERT INTO project_attachment_files
             (organization_id,project_id,attachment_id,sha256,file_name,size_bytes,page_count,created_by_id)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
           ON CONFLICT (organization_id,project_id,attachment_id) DO NOTHING RETURNING *`,
          [
            user.organizationId,
            projectId,
            attachmentId,
            sha256,
            fileName,
            sizeBytes,
            pageCount,
            user.id,
          ],
        )
      ).rows[0];
      const current =
        inserted ??
        (await selectLink(
          client,
          user.organizationId,
          projectId,
          attachmentId,
        ));
      await client.query("COMMIT");
      if (inserted)
        return c.json(
          {
            success: true,
            status: "linked",
            attachment: attachmentJson(inserted),
          },
          201,
        );
      if (current.sha256 === sha256)
        return c.json({
          success: true,
          status: "unchanged",
          attachment: attachmentJson(current),
        });
      return c.json(
        {
          error:
            "Este anexo ya tiene otro archivo en el servidor. Quítalo y vuelve a adjuntarlo para usar uno distinto.",
          code: "attachment_conflict",
          attachment: attachmentJson(current),
        },
        409,
      );
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  });
}
