import { createHash } from "node:crypto";
import type { Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import {
  ASSET_REFS_QUERY,
  MAX_ASSET_LENGTH,
  SHA256_HEX,
  UNKNOWN_DOCUMENT_ASSET,
  assetRef,
  collectAssetRefs,
  isAssetCandidate,
  mapDocumentAssetFields,
  replaceAssetRefs,
} from "../../../shared/documentAssets.js";
import {
  checkDocumentDataUrl,
  parseDataUrl,
  sniffDocumentFileType,
  type DocumentFileType,
} from "../../../shared/fileSignatures.js";
import { QUOTATION_LIBRARY_LIMITS } from "../../../shared/quotations/library.js";
import type { Dependencies } from "../dependencies.js";
import { edit, view } from "../http/access.js";
import { orgRoutes, refuse, type OrgRequest } from "../http/orgRoute.js";
import { many, one, type Db } from "../sql.js";

export const assetSha256 = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");

/** A document references an image this organization does not have. */
export class UnknownDocumentAssetError extends Error {
  constructor(readonly missing: string[]) {
    super(UNKNOWN_DOCUMENT_ASSET);
  }
}

/** Hashes referenced by `value` that the organization does not store. */
export async function missingAssets(db: Db, organizationId: string, value: unknown): Promise<string[]> {
  const wanted = [...collectAssetRefs(value)];
  if (!wanted.length) return [];
  const sql = "SELECT sha256 FROM document_assets WHERE organization_id=$1 AND sha256 = ANY($2::char(64)[])";
  const known = new Set((await many(db, sql, [organizationId, wanted])).map((row) => row.sha256));
  return wanted.filter((hash) => !known.has(hash));
}

const insertAsset = (db: Db, organizationId: string, hash: string, content: string) =>
  db.query(
    "INSERT INTO document_assets (organization_id,sha256,content,size_bytes) VALUES ($1,$2,$3,$4) ON CONFLICT (organization_id,sha256) DO NOTHING",
    [organizationId, hash, content, Buffer.byteLength(content, "utf8")],
  );

/**
 * `document` with every inline image replaced by its reference, as it would be stored (no database): the images go in
 * `inline`, by sha256, when a map is given.
 */
export function compactDocumentAssets<T>(document: T, inline?: Map<string, string>): T {
  return mapDocumentAssetFields(document, (value) => {
    if (!isAssetCandidate(value) || value.length > MAX_ASSET_LENGTH) return value;
    const hash = assetSha256(value);
    inline?.set(hash, value);
    return assetRef(hash);
  });
}

/**
 * Moves every inline image of `document` into `document_assets` (once per organization) and returns the document
 * with references. Existing references must belong to the organization.
 */
export async function storeDocumentAssets<T>(
  db: Db,
  organizationId: string,
  document: T,
  { requireKnown = true }: { requireKnown?: boolean } = {},
): Promise<T> {
  const inline = new Map<string, string>();
  const compact = compactDocumentAssets(document, inline);
  for (const [hash, content] of inline) await insertAsset(db, organizationId, hash, content);
  const missing = requireKnown ? await missingAssets(db, organizationId, compact) : [];
  if (missing.length) throw new UnknownDocumentAssetError(missing);
  return compact;
}

/** Replaces every reference in a response body with the organization's stored content. */
async function inlineDocumentAssets<T>(db: Db, organizationId: string, body: T): Promise<T> {
  const wanted = [...collectAssetRefs(body)];
  if (!wanted.length) return body;
  const sql = "SELECT sha256, content FROM document_assets WHERE organization_id=$1 AND sha256 = ANY($2::char(64)[])";
  const rows = await many<{ sha256: string; content: string }>(db, sql, [organizationId, wanted]);
  const contents = new Map(rows.map((row) => [row.sha256, row.content]));
  return replaceAssetRefs(body, (hash) => contents.get(hash));
}

/**
 * JSON response for routes that return proposals: references only for clients that announce them, the stored
 * content for everyone else (older desktops, agents).
 */
export async function projectJson(c: Context, db: Db, organizationId: string, body: object, status = 200) {
  const asReferences = c.req.query(ASSET_REFS_QUERY) === "1";
  return c.json(asReferences ? body : await inlineDocumentAssets(db, organizationId, body), status as 200);
}

const EXTENSIONS: Record<DocumentFileType, string> = {
  ...{ "application/pdf": ".pdf", "image/png": ".png", "image/jpeg": ".jpg", "image/webp": ".webp" },
};
const MAX_BYTES = QUOTATION_LIBRARY_LIMITS.attachmentBytes;
const TOO_LARGE = {
  error: `El archivo debe tener contenido y no superar ${MAX_BYTES / 1024 / 1024} MB.`,
  code: "asset_too_large",
};

export function registerDocumentAssetRoutes(app: Hono, deps: Dependencies): void {
  const api = orgRoutes(app, deps);
  // Equipment files use /api/equipment-assets, independently of document permissions.
  const readDocuments = { anyOf: [view("proposals"), view("quotations"), view("clients")] };
  const writeDocuments = { anyOf: [edit("proposals"), edit("quotations"), edit("clients")] };
  /** One stored file, only inside its organization (any role: readers render the same documents). */
  const findAsset = async ({ c, user }: OrgRequest, notFound: string) => {
    const hash = c.req.param("sha256") ?? "";
    if (!SHA256_HEX.test(hash)) refuse(400, "Identificador inválido");
    const sql = "SELECT content FROM document_assets WHERE organization_id=$1 AND sha256=$2";
    const row = await one<{ content: string }>(deps.pool, sql, [user.organizationId, hash]);
    return { hash, content: row ? row.content : refuse(404, notFound) };
  };

  api.get("/api/document-assets/:sha256", { access: readDocuments }, async (request) => {
    const { hash, content } = await findAsset(request, "Imagen no encontrada");
    request.c.header("Cache-Control", "private, max-age=31536000, immutable");
    return { success: true, sha256: hash, content };
  });

  /**
   * Uploads one loose file (quotation logo, signature, stamp or attachment) that belongs to no proposal. The body is
   * `{ content: "data:<type>;base64,…" }`: the same text the reference hashes, so `asset:sha256:` stays the sha256 of
   * the exact content, as in migration 009. Only PDF, PNG, JPEG and WebP whose real signature matches the declared
   * type, up to `QUOTATION_LIBRARY_LIMITS.attachmentBytes`; never SVG or HTML.
   */
  // 8 MiB of bytes are ~10.7 MiB of base64 plus the JSON wrapper: anything larger is refused before parsing.
  const use = bodyLimit({ maxSize: Math.round(11.5 * 1024 * 1024), onError: (c) => c.json(TOO_LARGE, 413) });
  api.post("/api/document-assets", { access: writeDocuments, use }, async ({ user, body, tx }) => {
    const data = await body();
    const content = typeof data.content === "string" ? data.content : "";
    const checked = checkDocumentDataUrl(content, { maxBytes: MAX_BYTES });
    if (!checked.ok)
      return checked.reason === "size"
        ? refuse(413, TOO_LARGE)
        : refuse(415, "Formato no admitido: usa PDF, PNG, JPEG o WebP (el contenido debe coincidir con su tipo).", {
            code: "unsupported_asset_type",
          });
    // The head was checked; the whole body must decode to exactly that many bytes with the same signature.
    const bytes = Buffer.from(content.slice(content.indexOf(",") + 1), "base64");
    if (bytes.length !== checked.byteLength || sniffDocumentFileType(bytes) !== checked.type)
      refuse(415, "El archivo está dañado.", { code: "unsupported_asset_type" });
    const hash = assetSha256(content);
    await tx((db) => insertAsset(db, user.organizationId, hash, content));
    return { success: true, sha256: hash, ref: assetRef(hash), mimeType: checked.type, sizeBytes: bytes.length };
  });

  /**
   * The bytes of one stored file as a download, only inside its organization. The stored text is checked again (older
   * proposal images may hold any data URL): only the allowed types are served, always as an attachment with `nosniff`
   * and a sandboxing CSP, so nothing is ever rendered as a page of the API's origin.
   */
  api.get("/api/document-assets/:sha256/file", { access: readDocuments }, async (request) => {
    const { hash, content } = await findAsset(request, "Archivo no encontrado");
    const { c } = request;
    const parsed = parseDataUrl(content);
    const bytes = Buffer.from(parsed?.base64 ?? "", "base64");
    if (!parsed?.actual || parsed.actual !== parsed.declared || sniffDocumentFileType(bytes) !== parsed.actual)
      return refuse(415, "Este archivo no se puede descargar.");
    const extension = EXTENSIONS[parsed.actual];
    const requested = (c.req.query("name") ?? "")
      .replace(/[\u0000-\u001f\u007f"\\/:*?<>|]/g, "_")
      .trim()
      .slice(0, 120);
    const base = requested.replace(/\.[A-Za-z0-9]{1,5}$/, "") || `documento-${hash.slice(0, 8)}`;
    return c.body(new Uint8Array(bytes), 200, {
      "Content-Type": parsed.actual,
      "Content-Disposition": `attachment; filename="${base.replace(/[^\x20-\x7e]/g, "_")}${extension}"; filename*=UTF-8''${encodeURIComponent(base + extension)}`,
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
      "Cache-Control": "private, no-store",
    });
  });
}
