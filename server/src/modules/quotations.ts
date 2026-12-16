import type { Hono } from "hono";
import type { PoolClient } from "pg";
import { isDeepStrictEqual } from "node:util";
import { UNKNOWN_DOCUMENT_ASSET, isAssetRef } from "../../../shared/documentAssets.js";
import { LOCAL_ONLY_FIELDS, withoutLocalOnlyMissingIn } from "../../../shared/quotations/localOnlyFields.js";
import { formatQuotationNumber, quotationNumberYear } from "../../../shared/quotations/numbering.js";
import { canTransitionQuotation, isQuotationContentLocked } from "../../../shared/quotations/status.js";
import type { QuotationContent } from "../../../shared/quotations/types.js";
import { QUOTATION_LIMITS, validateQuotationContent } from "../../../shared/quotations/validation.js";
import type { Dependencies } from "../dependencies.js";
import { edit, view } from "../http/access.js";
import { registerCollection } from "../http/collection.js";
import { isVersion, refuse } from "../http/orgRoute.js";
import { isRecordId } from "../request.js";
import { advisoryLock, one, recordMeta, type Row } from "../sql.js";
import { missingAssets } from "./documentAssets.js";
import { clientLinkIsValid, folderLinkIsValid } from "./links.js";

/**
 * Quotation writes, the cascades that unlink them (client and folder deletion) and the delta read share this
 * per-organization transaction lock. Writers take it exclusively before their membership lock (after the projects
 * lock when both are needed); readers take it shared, so the returned cursor is a coherent cut.
 */
export const lockQuotations = (db: PoolClient, organizationId: string, shared = false) =>
  advisoryLock(db, `solarsim-quotations:${organizationId}`, shared);

/** Removes a deleted client's or folder's link from the live quotations of the organization (printed data is kept). */
export async function unlinkQuotations(
  db: PoolClient,
  organizationId: string,
  link: "clientId" | "folderId",
  id: string,
): Promise<void> {
  const column = link === "clientId" ? "client_id" : "folder_id";
  await db.query(
    `UPDATE quotations SET data_json=data_json-'${link}',${column}=NULL,version=version+1,updated_at=clock_timestamp() WHERE organization_id=$1 AND ${column}=$2 AND deleted_at IS NULL`,
    [organizationId, id],
  );
}

/** Images travel as `asset:sha256:` references only; the API never stores inline data URLs for quotations. */
const imageSlots = (value: QuotationContent) => [
  value.issuer.logo,
  value.client.logo,
  ...value.attachments.map((a) => a.thumbnailDataUrl),
  value.design.signature?.image,
  value.design.stampImage,
];
/**
 * References this route manages (`asset:sha256:` of images and of uploaded attachments). Other attachment keys (an
 * `equipment_assets` id of a catalog datasheet, or what a proposal annex carries) are not checked here.
 */
const managedAssetRefs = (value: QuotationContent) =>
  [...imageSlots(value), ...value.attachments.map((a) => a.assetId)].filter((ref): ref is string => isAssetRef(ref));

/** Saved content normalized by the current validator, so a validator change never locks an issued quotation. */
const storedContent = (row: Row): QuotationContent => {
  const stored = validateQuotationContent(row.data_json);
  return stored.ok ? stored.value : row.data_json;
};
const sameBesidesStatus = (a: Row, b: Row) =>
  isDeepStrictEqual({ ...a, status: undefined }, { ...b, status: undefined });

/**
 * The content to store over an existing quotation: its status may only follow the allowed transitions and, once it is
 * no longer a draft, nothing else changes.
 */
function checkSavedQuotation(existing: Row, value: QuotationContent): QuotationContent {
  const saved = existing.status as QuotationContent["status"];
  if (value.status !== saved && !canTransitionQuotation(saved, value.status))
    refuse(400, "Cambio de estado no permitido", { code: "invalid_transition" });
  const stored = storedContent(existing);
  if (!isQuotationContentLocked(saved) || sameBesidesStatus(stored, value)) return value;
  // An older client (2.10.0/2.10.1, …, 2.19.1) drops the fields it does not know (`dismissedSourceDocuments`, `alsoSeparate`,
  // `design.stampId`, the recipient's `client.role`/`client.logo`): if
  // that is the only difference, it is a pure status change and the stored content keeps them
  // (docs/DATABASE_AND_API_SPECIFICATION.md).
  if (!sameBesidesStatus(withoutLocalOnlyMissingIn(stored, value), value))
    refuse(400, "La cotización ya no es un borrador: reábrela para editar su contenido.", { code: "quotation_locked" });
  return { ...stored, status: value.status };
}

/** Organization quotations (docs/DATABASE_AND_API_SPECIFICATION.md#cotizaciones-migración-011): numbered by the API, CAS writes, soft delete, delta reads. */
export function registerQuotationRoutes(app: Hono, deps: Dependencies): void {
  registerCollection<{ content: QuotationContent; malformedClient: boolean }>(app, deps, {
    path: "/api/quotations",
    access: { read: view("quotations"), write: edit("quotations") },
    table: "quotations",
    item: "quotation",
    list: "quotations",
    messages: {
      changed: "La cotización cambió. Sincroniza antes de editar.",
      changedBeforeDelete: "La cotización cambió. Sincroniza antes de eliminar.",
      notFound: "Cotización no encontrada",
    },
    record: (row) => ({ ...row.data_json, status: row.status, number: row.number, ...recordMeta(row) }),
    // Fields older APIs dropped and this one stores: clients stop keeping their local copies of them.
    listExtra: { localOnlyFieldsStored: [...LOCAL_ONLY_FIELDS] },
    lock: lockQuotations,
    checkDeleteId: (id) => void (isRecordId(id) || refuse(400, "Cotización inválida")),
    parse(body, id) {
      if (!isRecordId(id) || !isVersion(body.baseVersion, 0)) refuse(400, "Cotización inválida");
      // A malformed client link is an `invalid_client` conflict, as in the proposal push, not a validation error.
      let raw = body.content;
      const link = raw && typeof raw === "object" && !Array.isArray(raw) ? raw.clientId : null;
      const malformedClient = link != null && (typeof link !== "string" || link.trim().length > QUOTATION_LIMITS.id);
      if (malformedClient) {
        const { clientId: _clientId, ...rest } = raw;
        raw = rest;
      }
      const input = validateQuotationContent(raw);
      if (!input.ok) return refuse(400, input.error);
      if (imageSlots(input.value).some((image) => !!image && !isAssetRef(image)))
        refuse(400, "Las imágenes de la cotización deben subirse como referencia de activo, no en línea.", {
          code: "inline_image_not_allowed",
        });
      return { content: input.value, malformedClient };
    },
    async beforeVersion({ db, user, value }) {
      // Every managed reference must be an asset of this organization: the client uploads it first and, on this
      // error, uploads it again and retries (it is never a permanent rejection).
      const missing = await missingAssets(db, user.organizationId, managedAssetRefs(value.content));
      if (missing.length)
        refuse(400, "La cotización usa un archivo que el servidor no tiene.", {
          code: UNKNOWN_DOCUMENT_ASSET,
          missing,
        });
    },
    async afterVersion({ db, user, value: { content, malformedClient }, existing }, quotation) {
      // A new quotation starts as a draft or already issued; nothing else spends a number.
      if (!existing && content.status !== "draft" && content.status !== "issued")
        refuse(400, "Una cotización nueva solo puede crearse como borrador o emitida", { code: "invalid_transition" });
      const value = existing ? checkSavedQuotation(existing, content) : content;
      const rejectLink = (error: string, reason: string) => refuse(409, error, { code: reason, reason, quotation });
      if (malformedClient || (value.clientId && !(await clientLinkIsValid(db, user, value.clientId))))
        rejectLink("El cliente enlazado no existe en esta organización.", "invalid_client");
      const unchanged = existing?.folder_id === value.folderId;
      if (value.folderId && !(await folderLinkIsValid(db, user, value.folderId, unchanged)))
        rejectLink("La carpeta no existe o no está disponible.", "invalid_folder");
      return { content: value, malformedClient };
    },
    columns: ({ content }) => ({
      status: content.status,
      client_id: content.clientId ?? null,
      source_project_id: content.sourceProjectId ?? null,
      folder_id: content.folderId ?? null,
      data_json: JSON.stringify(content),
    }),
    async created({ db, user, value: { content } }) {
      // The counter row is locked and incremented in this transaction: concurrent creations serialize on it, a rollback
      // releases the number and a deleted quotation never gives its number back.
      const year = quotationNumberYear(content.issueDate);
      const counter = await one(
        db,
        `INSERT INTO quotation_counters (organization_id,year,last_number) VALUES ($1,$2,1)
         ON CONFLICT (organization_id,year) DO UPDATE SET last_number=quotation_counters.last_number+1 RETURNING last_number`,
        [user.organizationId, year],
      );
      return { number: formatQuotationNumber(year, counter!.last_number) };
    },
  });
}
