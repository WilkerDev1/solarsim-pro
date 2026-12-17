import type { Hono } from "hono";
import { SHA256_HEX, UNKNOWN_DOCUMENT_ASSET, assetRef } from "../../../shared/documentAssets.js";
import type { Dependencies } from "../dependencies.js";
import { isAdministrator, PERMISSION_ERROR_CODES, PROPOSAL_LOCKED_MESSAGE } from "../../../shared/permissions.js";
import { edit, view } from "../http/access.js";
import { isVersion, orgRoutes, refuse } from "../http/orgRoute.js";
import { isSafeText } from "../request.js";
import { many, one } from "../sql.js";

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
const isPositiveInt = (value: unknown): value is number => isVersion(value) && value <= 2 ** 31 - 1;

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
const attachedIds = (attached: unknown): string[] => {
  const annexes: any[] = Array.isArray(attached) ? attached : [];
  return [...new Set(annexes.filter((a) => a?.origin !== "catalog" && isSafeText(a?.id, MAX_ID)).map((a) => a.id))];
};
const ATTACHED_PDFS = "data_json->'customization'->'attachedPdfs'";

export function registerProjectAttachmentRoutes(app: Hono, deps: Dependencies): void {
  const { pool } = deps;
  const api = orgRoutes(app, deps);

  /**
   * Links of a proposal, Propuestas ≥ Ver in its organization (404 for another one). Annexes of the proposal without a link
   * of their own resolve the oldest link of the same `attachment_id` in another proposal of the same organization.
   */
  api.get("/api/projects/:id/attachments", { access: view("proposals") }, async ({ c, user, id: projectId }) => {
    if (user.agent) refuse(403, "Permisos insuficientes");
    const { organizationId } = user;
    const sql = `SELECT ${ATTACHED_PDFS} AS attached FROM projects WHERE id=$1 AND organization_id=$2`;
    const project = isSafeText(projectId, MAX_ID) && (await one(pool, sql, [projectId, organizationId]));
    if (!project) return refuse(404, "Proyecto no encontrado");
    const own = await many<AttachmentRow>(
      pool,
      "SELECT * FROM project_attachment_files WHERE organization_id=$1 AND project_id=$2",
      [organizationId, projectId],
    );
    const missing = attachedIds(project.attached).filter((id) => !own.some((row) => row.attachment_id === id));
    const inherited = missing.length
      ? await many<AttachmentRow>(
          pool,
          `SELECT DISTINCT ON (attachment_id) * FROM project_attachment_files
           WHERE organization_id=$1 AND attachment_id = ANY($2::varchar[]) AND project_id<>$3
           ORDER BY attachment_id, created_at ASC, project_id ASC`,
          [organizationId, missing, projectId],
        )
      : [];
    const attachments = [...own, ...inherited]
      .map((row) => attachmentJson(row, projectId))
      .sort((a, b) => (a.attachmentId < b.attachmentId ? -1 : 1));
    c.header("Cache-Control", "private, no-store");
    return { success: true, projectId, attachments };
  });

  /**
   * Links one annex to a PDF already stored for the organization. CAS against absence (`baseVersion: 0`): the first
   * link wins and is immutable; the same sha256 again is idempotent, another one is 409 `attachment_conflict`. Annexes
   * are locked content (ADR 0016): on a locked proposal only an ADMIN links (409 `proposal_locked` otherwise).
   */
  api.put("/api/projects/:id/attachments/:attachmentId", { access: edit("proposals") }, async (request) => {
    const { c, user, id: projectId, body, tx } = request;
    if (user.agent) refuse(403, "Permisos insuficientes");
    const attachmentId = c.req.param("attachmentId") ?? "";
    const { sha256, baseVersion, fileName, sizeBytes, pageCount = null } = await body();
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
      refuse(
        400,
        "Datos del anexo inválidos: sha256, baseVersion 0, fileName (1–255), sizeBytes y pageCount enteros positivos.",
        { code: "invalid_attachment" },
      );
    const { organizationId } = user;
    const { inserted, current } = await tx(async (db, currentUser) => {
      // Shared row lock: a concurrent push cannot remove the annex between this check and the insert.
      const project = await one(
        db,
        `SELECT is_deleted, locked_at, ${ATTACHED_PDFS} AS attached FROM projects WHERE id=$1 AND organization_id=$2 FOR SHARE`,
        [projectId, organizationId],
      );
      if (!project) return refuse(404, "Proyecto no encontrado");
      if (project.is_deleted) refuse(409, "La propuesta está en la papelera", { code: "project_deleted" });
      if (project.locked_at && !isAdministrator(currentUser))
        refuse(409, PROPOSAL_LOCKED_MESSAGE, { code: PERMISSION_ERROR_CODES.proposalLocked });
      if (!attachedIds(project.attached).includes(attachmentId))
        refuse(409, "La propuesta no tiene ese anexo. Sincroniza la propuesta antes de subir su archivo.", {
          code: "attachment_not_in_project",
        });
      const asset = await one(
        db,
        "SELECT (lower(left(content, $3)) = $4 AND substr(content, $3 + 1, $5) = $6) AS pdf FROM document_assets WHERE organization_id=$1 AND sha256=$2",
        [organizationId, sha256, PDF_MIME_PREFIX.length, PDF_MIME_PREFIX, PDF_MAGIC_B64.length, PDF_MAGIC_B64],
      );
      if (!asset)
        return refuse(400, "El servidor no tiene ese archivo. Súbelo antes de vincularlo.", {
          code: UNKNOWN_DOCUMENT_ASSET,
        });
      if (!asset.pdf)
        refuse(415, "Solo se pueden vincular archivos PDF como anexos.", { code: "unsupported_media_type" });
      const inserted = await one<AttachmentRow>(
        db,
        `INSERT INTO project_attachment_files
           (organization_id,project_id,attachment_id,sha256,file_name,size_bytes,page_count,created_by_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
         ON CONFLICT (organization_id,project_id,attachment_id) DO NOTHING RETURNING *`,
        [organizationId, projectId, attachmentId, sha256, fileName, sizeBytes, pageCount, currentUser.id],
      );
      const saved =
        "SELECT * FROM project_attachment_files WHERE organization_id=$1 AND project_id=$2 AND attachment_id=$3";
      const current = inserted ?? (await one<AttachmentRow>(db, saved, [organizationId, projectId, attachmentId]));
      return { inserted: !!inserted, current: current! };
    });
    const attachment = attachmentJson(current);
    if (inserted) return c.json({ success: true, status: "linked", attachment }, 201);
    if (current.sha256 !== sha256)
      refuse(
        409,
        "Este anexo ya tiene otro archivo en el servidor. Quítalo y vuelve a adjuntarlo para usar uno distinto.",
        { code: "attachment_conflict", attachment },
      );
    return { success: true, status: "unchanged", attachment };
  });
}
