import { createHash, randomUUID } from "node:crypto";
import type { Hono } from "hono";
import { sniffDocumentFileType } from "../../../shared/fileSignatures.js";
import type { Dependencies } from "../dependencies.js";
import { edit, view } from "../http/access.js";
import { orgRoutes, refuse } from "../http/orgRoute.js";
import { one } from "../sql.js";

const MAX_BYTES = 8 * 1024 * 1024;

/** Datasheets and photos of catalog models, stored once per organization, kind and content. */
export function registerEquipmentAssetRoutes(app: Hono, deps: Dependencies): void {
  const api = orgRoutes(app, deps);

  api.post("/api/equipment-assets", { access: edit("catalog") }, async ({ c, user, tx }) => {
    const { file, kind } = await c.req.parseBody();
    if (
      !(file instanceof File) ||
      !["datasheet", "image"].includes(String(kind)) ||
      file.size < 1 ||
      file.size > MAX_BYTES
    )
      return refuse(400, "Adjunta un PDF o una imagen de hasta 8 MB");
    const bytes = Buffer.from(await file.arrayBuffer());
    const mime = sniffDocumentFileType(bytes);
    if (!mime || (kind === "image" && mime === "application/pdf"))
      refuse(400, "Formato no admitido. Usa PDF, PNG, JPEG o WebP.");
    const name = file.name.replace(/[\r\n\x00-\x1f/\\]/g, "_").slice(0, 255) || "adjunto";
    const digest = createHash("sha256").update(bytes).digest("hex");
    const asset = await tx((db) =>
      one(
        db,
        `INSERT INTO equipment_assets (id,organization_id,kind,sha256,name,mime_type,size_bytes,content,created_by_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT(organization_id,kind,sha256) DO UPDATE SET sha256=EXCLUDED.sha256
         RETURNING id,name,mime_type AS "mimeType",size_bytes AS "sizeBytes",sha256,kind`,
        [randomUUID(), user.organizationId, kind, digest, name, mime, file.size, bytes, user.id],
      ),
    );
    return { success: true, asset };
  });

  api.get("/api/equipment-assets/:id", { access: view("catalog") }, async ({ c, user, id }) => {
    const sql = "SELECT * FROM equipment_assets WHERE id=$1 AND organization_id=$2";
    const row = await one(deps.pool, sql, [id, user.organizationId]);
    if (!row) return refuse(404, "Adjunto no encontrado");
    return c.body(new Uint8Array(row.content), 200, {
      "Content-Type": row.mime_type,
      "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(row.name)}`,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-store",
    });
  });
}
