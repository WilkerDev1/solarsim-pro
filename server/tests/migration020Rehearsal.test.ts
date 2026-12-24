import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type pg from "pg";
import { startEphemeralPostgres, type EphemeralPostgres } from "./helpers/ephemeralPostgres.js";
import { migrateDatabase } from "../src/database/migrations.js";
import { assetRef } from "../../shared/documentAssets.js";
import {
  ELECTSUN_PROVISIONAL_SIGNATURE_BASE64,
  ELECTSUN_PROVISIONAL_STAMP_BASE64,
} from "../../shared/electsunStampAndSignature.js";
import { assetSha256 } from "../src/modules/documentAssets.js";

const ELECTSUN_ORG = "org-1788200140174-n0rgw";
const LEGACY_STAMP_REF = "asset:sha256:dfd4338bbd64779394af7951cc22620da7039878906961676dce7ea3dbd3e546";
const LEGACY_SIG_REF = "asset:sha256:bcdac01e720bd4753ffae9d0c34769a285e707884e72ecfb968d1784c44ec4b6";

let database: EphemeralPostgres;
let pool: pg.Pool;

before(
  async () => {
    database = await startEphemeralPostgres("solarsim-migration020-rehearsal");
    pool = database.pool;
    await migrateDatabase(pool);
  },
  { timeout: 120000 },
);

after(() => database?.stop());

test("migration 020 upgrades Electsun provisional stamp and signature defaults idempotently without touching other orgs", async () => {
  const newStampHash = assetSha256(ELECTSUN_PROVISIONAL_STAMP_BASE64);
  const newSigHash = assetSha256(ELECTSUN_PROVISIONAL_SIGNATURE_BASE64);

  // Rewind migration 20 and seed both Electsun primary org (with old provisional rows) and another org.
  await pool.query("DELETE FROM schema_migrations WHERE version >= 20");
  await pool.query(
    `INSERT INTO organizations (id, name, is_primary) VALUES ($1, 'Electsun S.R.L.', true), ('org-other', 'Otra SRL', false)`,
    [ELECTSUN_ORG],
  );
  await pool.query(
    `INSERT INTO quotation_signatures (organization_id, id, data_json, created_by_id, created_by_name, version)
     VALUES
       ($1, 'qsig-stamp-1', $2::jsonb, 'u1', 'Admin', 1),
       ($1, 'qsig-sig-1', $3::jsonb, 'u1', 'Admin', 1),
       ('org-other', 'qsig-other', $4::jsonb, 'u2', 'Other', 1)`,
    [
      ELECTSUN_ORG,
      JSON.stringify({
        kind: "stamp",
        name: "electsun-sello-provisional",
        role: "",
        image: LEGACY_STAMP_REF,
        isDefault: true,
      }),
      JSON.stringify({
        kind: "signature",
        name: "electsun-firma-provisional",
        role: "",
        image: LEGACY_SIG_REF,
        isDefault: true,
      }),
      JSON.stringify({
        kind: "stamp",
        name: "electsun-sello-provisional",
        role: "",
        image: LEGACY_STAMP_REF,
        isDefault: true,
      }),
    ],
  );

  await migrateDatabase(pool);

  const { rows: assets } = await pool.query<{ sha256: string; content: string }>(
    "SELECT sha256, content FROM document_assets WHERE organization_id = $1 ORDER BY sha256",
    [ELECTSUN_ORG],
  );
  assert.deepEqual(
    assets.map((row) => row.sha256),
    [newStampHash, newSigHash].sort(),
  );

  const { rows: sigs } = await pool.query<{ id: string; data_json: any; version: number }>(
    "SELECT id, data_json, version FROM quotation_signatures WHERE organization_id = $1 ORDER BY id",
    [ELECTSUN_ORG],
  );
  assert.equal(sigs.length, 2);
  const byId = Object.fromEntries(sigs.map((row) => [row.id, row]));
  assert.equal(byId["qsig-stamp-1"].version, 2);
  assert.deepEqual(byId["qsig-stamp-1"].data_json, {
    kind: "stamp",
    name: "Sello Electsun",
    role: "",
    image: assetRef(newStampHash),
    isDefault: true,
  });
  assert.equal(byId["qsig-sig-1"].version, 2);
  assert.deepEqual(byId["qsig-sig-1"].data_json, {
    kind: "signature",
    name: "Firma Electsun",
    role: "",
    image: assetRef(newSigHash),
    isDefault: true,
  });

  // Other organizations remain completely untouched.
  const { rows: otherRows } = await pool.query<{ data_json: any; version: number }>(
    "SELECT data_json, version FROM quotation_signatures WHERE organization_id = 'org-other'",
  );
  assert.equal(otherRows[0].version, 1);
  assert.equal(otherRows[0].data_json.image, LEGACY_STAMP_REF);

  // Idempotent on re-run.
  await migrateDatabase(pool);
  const { rows: afterRerun } = await pool.query<{ id: string; version: number }>(
    "SELECT id, version FROM quotation_signatures WHERE organization_id = $1 ORDER BY id",
    [ELECTSUN_ORG],
  );
  assert.deepEqual(
    afterRerun.map((r) => r.version),
    [2, 2],
  );
});
