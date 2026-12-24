import type { PoolClient } from "pg";
import { assetRef } from "../../../shared/documentAssets.js";
import {
  ELECTSUN_PROVISIONAL_SIGNATURE_BASE64,
  ELECTSUN_PROVISIONAL_STAMP_BASE64,
} from "../../../shared/electsunStampAndSignature.js";
import { assetSha256 } from "../modules/documentAssets.js";

/** Primary Electsun organization id in production (docs/INFRASTRUCTURE_ARCHITECTURE.md). */
const ELECTSUN_PRIMARY_ORG_ID = "org-1788200140174-n0rgw";

/** Previous placeholder provisional refs replaced by the digitized Electsun SVG→PNG stamp & signature. */
const LEGACY_PROVISIONAL_REFS = {
  stamp:
    "asset:sha256:dfd4338bbd64779394af7951cc22620da7039878906961676dce7ea3dbd3e546",
  signature:
    "asset:sha256:bcdac01e720bd4753ffae9d0c34769a285e707884e72ecfb968d1784c44ec4b6",
} as const;

const LEGACY_PROVISIONAL_NAMES = {
  stamp: "electsun-sello-provisional",
  signature: "electsun-firma-provisional",
} as const;

const OFFICIAL_DEFAULTS = [
  {
    kind: "stamp" as const,
    id: "qsignature-electsun-default-stamp",
    name: "Sello Electsun",
    content: ELECTSUN_PROVISIONAL_STAMP_BASE64,
    legacyRef: LEGACY_PROVISIONAL_REFS.stamp,
    legacyName: LEGACY_PROVISIONAL_NAMES.stamp,
  },
  {
    kind: "signature" as const,
    id: "qsignature-electsun-default-signature",
    name: "Firma Electsun",
    content: ELECTSUN_PROVISIONAL_SIGNATURE_BASE64,
    legacyRef: LEGACY_PROVISIONAL_REFS.signature,
    legacyName: LEGACY_PROVISIONAL_NAMES.signature,
  },
] as const;

/**
 * Additive data migration: stores the official digitized Electsun stamp and signature PNG assets (rendered from
 * `src/assets/electsun-stamp.svg` and `src/assets/electsun-signature.svg`) in `document_assets` for Electsun's
 * primary organization and updates any active provisional `quotation_signatures` defaults in-place (bumping
 * `version` and `updated_at` so clients pull them via `?since=`). Synthetic/staging organizations are untouched.
 */
export async function electsunOfficialStampSignature(
  client: PoolClient,
): Promise<void> {
  const { rows: orgs } = await client.query<{ id: string }>(
    "SELECT id FROM organizations WHERE id = $1",
    [ELECTSUN_PRIMARY_ORG_ID],
  );
  if (!orgs.length) return;

  for (const item of OFFICIAL_DEFAULTS) {
    const hash = assetSha256(item.content);
    const ref = assetRef(hash);
    await client.query(
      `INSERT INTO document_assets (organization_id, sha256, content, size_bytes)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (organization_id, sha256) DO NOTHING`,
      [
        ELECTSUN_PRIMARY_ORG_ID,
        hash,
        item.content,
        Buffer.byteLength(item.content, "utf8"),
      ],
    );

    // Replace existing active provisional row(s) in-place so clients see the update cleanly on next sync.
    await client.query(
      `UPDATE quotation_signatures
       SET data_json = jsonb_set(jsonb_set(data_json, '{image}', to_jsonb($2::text)), '{name}', to_jsonb($3::text)),
           version = version + 1,
           updated_at = clock_timestamp()
       WHERE organization_id = $1
         AND deleted_at IS NULL
         AND data_json->>'kind' = $4
         AND (data_json->>'image' = $5 OR data_json->>'name' = $6)
         AND (data_json->>'image' IS DISTINCT FROM $2 OR data_json->>'name' IS DISTINCT FROM $3)`,
      [
        ELECTSUN_PRIMARY_ORG_ID,
        ref,
        item.name,
        item.kind,
        item.legacyRef,
        item.legacyName,
      ],
    );

    // Ensure Electsun has an active default of this kind if none exists yet.
    const { rows: defaults } = await client.query<{ id: string }>(
      `SELECT id FROM quotation_signatures
       WHERE organization_id = $1
         AND deleted_at IS NULL
         AND data_json->>'kind' = $2
         AND (data_json->>'isDefault') = 'true'
       LIMIT 1`,
      [ELECTSUN_PRIMARY_ORG_ID, item.kind],
    );
    if (!defaults.length) {
      const payload = {
        kind: item.kind,
        name: item.name,
        role: "",
        image: ref,
        isDefault: true,
      };
      await client.query(
        `INSERT INTO quotation_signatures (organization_id, id, data_json, created_by_id, created_by_name, version)
         VALUES ($1, $2, $3::jsonb, 'system', 'Electsun', 1)
         ON CONFLICT (organization_id, id) DO UPDATE
           SET data_json = EXCLUDED.data_json,
               deleted_at = NULL,
               version = quotation_signatures.version + 1,
               updated_at = clock_timestamp()`,
        [ELECTSUN_PRIMARY_ORG_ID, item.id, JSON.stringify(payload)],
      );
    }
  }
}
