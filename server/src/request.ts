import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";

/** Reject null, arrays and primitives before route-specific validation. */
export async function readObjectBody(c: Context): Promise<Record<string, any>> {
  const body: unknown = await c.req.json();
  if (!body || typeof body !== "object" || Array.isArray(body))
    throw new HTTPException(400, { message: "Se requiere un objeto JSON" });
  return body;
}

/**
 * 1–`max` characters, no control characters or lone UTF-16 surrogates (PostgreSQL rejects `\u0000`, which `%00` in the
 * path decodes to: a 400, never a 500).
 */
export const isSafeText = (value: unknown, max: number): value is string =>
  typeof value === "string" &&
  value.length > 0 &&
  value.length <= max &&
  !/[\u0000-\u001f\u007f]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(value);

/** Id of a synced record (quotation, template, signature). */
export const isRecordId = (id: unknown): id is string => isSafeText(id, 64);
