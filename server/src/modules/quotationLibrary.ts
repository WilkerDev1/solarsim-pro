import type { Hono } from "hono";
import type { PoolClient } from "pg";
import { UNKNOWN_DOCUMENT_ASSET, assetRefHash, isAssetRef } from "../../../shared/documentAssets.js";
import { DOCUMENT_IMAGE_TYPES, parseDataUrl } from "../../../shared/fileSignatures.js";
import {
  QUOTATION_LIBRARY_LIMITS,
  validateQuotationSignature,
  validateQuotationTemplate,
  type LibraryValidation,
} from "../../../shared/quotations/library.js";
import type { Dependencies } from "../dependencies.js";
import { edit, view } from "../http/access.js";
import { registerCollection, type CollectionSpec } from "../http/collection.js";
import { isVersion, refuse } from "../http/orgRoute.js";
import { isRecordId } from "../request.js";
import { advisoryLock, many, recordMeta, type Row } from "../sql.js";
import { missingAssets } from "./documentAssets.js";

/**
 * A quotation template or signature/stamp (docs/DATABASE_AND_API_SPECIFICATION.md#plantillas-y-firmas-de-cotización-migración-012):
 * same contract as the quotation routes. Marking one as default clears the flag of the others in the same transaction
 * (bumping their version).
 */
const librarySpec = (options: {
  item: "template" | "signature";
  validate: (raw: unknown) => LibraryValidation<Row>;
  /** Only one default: for signatures, one per kind. */
  defaultScope: (value: Row) => string | null;
  image: (value: Row) => string | undefined;
  invalid: string;
  messages: CollectionSpec<Row>["messages"];
}): CollectionSpec<Row> => {
  const table = `quotation_${options.item}s`;
  const imagesOf = (value: Row) => [options.image(value)].filter((image): image is string => !!image);
  return {
    path: `/api/quotation-${options.item}s`,
    access: { read: view("quotations"), write: edit("quotations") },
    table,
    item: options.item,
    list: `${options.item}s`,
    messages: options.messages,
    record: (row) => ({ ...row.data_json, ...recordMeta(row) }),
    lock: (db, organizationId, shared) => advisoryLock(db, `solarsim-${table}:${organizationId}`, shared),
    checkDeleteId: (id) => void (isRecordId(id) || refuse(400, options.invalid)),
    parse(body, id) {
      if (!isRecordId(id) || !isVersion(body.baseVersion, 0)) refuse(400, options.invalid);
      const input = options.validate(body.content);
      if (!input.ok) return refuse(400, input.error);
      if (!imagesOf(input.value).every(isAssetRef))
        refuse(400, "Las imágenes deben subirse como referencia de activo, no en línea.", {
          code: "inline_image_not_allowed",
        });
      return input.value;
    },
    beforeVersion: ({ db, user, value }) => checkImages(db, user.organizationId, imagesOf(value)),
    columns: (value) => ({ data_json: JSON.stringify(value) }),
    async saved({ db, user, id, value }) {
      if (!value.isDefault) return { cleared: [] };
      // One default (per kind for signatures): the others lose the flag and reach every device with the pull.
      // Their new versions go back too, so the writer rebases its own copies without a spurious 409.
      const cleared = await many<{ id: string; version: number }>(
        db,
        `UPDATE ${table} SET data_json=jsonb_set(data_json,'{isDefault}','false'::jsonb),version=version+1,updated_at=clock_timestamp()
         WHERE organization_id=$1 AND id<>$2 AND deleted_at IS NULL AND (data_json->>'isDefault')='true'
           AND ($3::text IS NULL OR data_json->>'kind'=$3) RETURNING id,version`,
        [user.organizationId, id, options.defaultScope(value)],
      );
      return { cleared };
    },
  };
};

async function checkImages(db: PoolClient, organizationId: string, images: string[]): Promise<void> {
  if (!images.length) return;
  // An image reference must name an asset of this organization (another organization's hash is unknown here).
  const missing = await missingAssets(db, organizationId, images);
  if (missing.length)
    refuse(400, "La imagen no está en el servidor. Vuelve a subirla.", { code: UNKNOWN_DOCUMENT_ASSET, missing });
  // The stored asset must itself be an allowed image within the signature limit (an asset reference can name a PDF
  // attachment or an old SVG logo of the organization).
  const stored = await many<{ content: string }>(
    db,
    "SELECT content FROM document_assets WHERE organization_id=$1 AND sha256 = ANY($2::char(64)[])",
    [organizationId, images.map(assetRefHash)],
  );
  const limit = QUOTATION_LIBRARY_LIMITS.signatureImageBytes;
  const allowed = stored.every(({ content }) => {
    const parsed = parseDataUrl(content);
    const declared = !!parsed?.actual && parsed.actual === parsed.declared;
    return declared && DOCUMENT_IMAGE_TYPES.includes(parsed.actual as never) && parsed.byteLength <= limit;
  });
  if (!allowed)
    refuse(400, `La imagen debe ser PNG, JPEG o WebP de hasta ${limit / 1024} KB.`, {
      code: "invalid_signature_image",
    });
}

export function registerQuotationLibraryRoutes(app: Hono, deps: Dependencies): void {
  registerCollection(
    app,
    deps,
    librarySpec({
      item: "template",
      validate: validateQuotationTemplate,
      defaultScope: () => null,
      image: () => undefined,
      invalid: "Plantilla inválida",
      messages: {
        changed: "La plantilla cambió. Sincroniza antes de editar.",
        notFound: "Plantilla no encontrada",
      },
    }),
  );
  registerCollection(
    app,
    deps,
    librarySpec({
      item: "signature",
      validate: validateQuotationSignature,
      defaultScope: (value) => value.kind,
      image: (value) => value.image,
      invalid: "Firma inválida",
      messages: { changed: "La firma cambió. Sincroniza antes de editar.", notFound: "Firma no encontrada" },
    }),
  );
}
