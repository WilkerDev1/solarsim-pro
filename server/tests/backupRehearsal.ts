/** Run only against an explicitly isolated socket, never a TCP database. */
import assert from "node:assert/strict";
import path from "node:path";
import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { createHash } from "node:crypto";
import { migrateDatabase } from "../src/database/migrations.js";
import { replaceAssetRefs } from "../../shared/documentAssets.js";
import {
  LEGACY_MIRROR_FIELDS,
  equipmentTotals,
  readEquipment,
} from "../../shared/equipment/index.js";
/** One numbered file per migration: the rehearsal follows the revision being deployed instead of a list kept by hand. */
const LATEST_MIGRATION = readdirSync(
  fileURLToPath(new URL("../src/database", import.meta.url)),
).filter((name) => /^\d{3}_.+\.ts$/.test(name)).length;
const socket = process.argv[2];
if (
  !socket ||
  !path.isAbsolute(socket) ||
  !socket.includes("solarsim-logical-qa-") ||
  !socket.endsWith("/socket")
)
  throw new Error(
    "Provide the private socket of the isolated restore rehearsal. TCP databases are forbidden.",
  );
const pool = new pg.Pool({
  host: socket,
  user: "solarsim_qa",
  database: "solarsim_qa",
  connectionTimeoutMillis: 2000,
});
const tables = [
  "organizations",
  "users",
  "projects",
  "equipment_catalog",
  "project_version_history",
  "team_notifications",
  "sync_audit_logs",
  "utility_tariffs",
];
try {
  const counts = async () =>
    Object.fromEntries(
      await Promise.all(
        tables.map(async (table) => [
          table,
          Number(
            (await pool.query(`SELECT count(*) AS count FROM ${table}`)).rows[0]
              .count,
          ),
        ]),
      ),
    );
  // Migration 009 moves document images into `document_assets`: compare documents with their references resolved
  // (what every reader receives), in a key-order independent form.
  const fingerprint = async () => {
    const assets = (
      await pool.query(
        "SELECT to_regclass('document_assets') IS NOT NULL AS present",
      )
    ).rows[0].present
      ? (
          await pool.query(
            "SELECT organization_id, sha256, content FROM document_assets",
          )
        ).rows
      : [];
    const contents = new Map(
      assets.map((row) => [
        `${row.organization_id}|${row.sha256}`,
        row.content,
      ]),
    );
    const rows = (
      await pool.query(
        "SELECT id, organization_id, data_json - 'specs' AS document FROM projects ORDER BY id",
      )
    ).rows;
    const stable = (value: unknown): unknown =>
      Array.isArray(value)
        ? value.map(stable)
        : value && typeof value === "object"
          ? Object.fromEntries(
              Object.keys(value)
                .sort()
                .map((key) => [key, stable((value as any)[key])]),
            )
          : value;
    return createHash("md5")
      .update(
        JSON.stringify(
          rows.map((row) =>
            stable(
              replaceAssetRefs(row.document, (hash) =>
                contents.get(`${row.organization_id}|${hash}`),
              ),
            ),
          ),
        ),
      )
      .digest("hex");
  };
  // Migration 006 rewrites only `specs`: the equipment totals of every restored project must be the same afterwards.
  const equipment = async () =>
    Object.fromEntries(
      (
        await pool.query(
          "SELECT id, data_json->'specs' AS specs FROM projects ORDER BY id",
        )
      ).rows.map((row) => [
        row.id,
        row.specs && typeof row.specs === "object"
          ? {
              totals: equipmentTotals(readEquipment(row.specs)),
              mirror: [...LEGACY_MIRROR_FIELDS, "selectedSupplierInfo"].filter(
                (field) => field in row.specs,
              ),
            }
          : null,
      ]),
    );
  // Migration 013 links manual annexes in `project_attachment_files` (write once, never deleted): a dump taken before
  // it has no table; one taken after keeps every link. Only `document_assets` of the same organization are referenced.
  const regclass = async (table: string) =>
    (await pool.query("SELECT to_regclass($1) IS NOT NULL AS present", [table]))
      .rows[0].present as boolean;
  const annexLinks = async () =>
    (await regclass("project_attachment_files"))
      ? (
          await pool.query(
            "SELECT organization_id || '|' || project_id || '|' || attachment_id || '|' || sha256 AS link FROM project_attachment_files ORDER BY 1",
          )
        ).rows.map((row) => row.link as string)
      : [];
  const before = await counts(),
    beforeContent = await fingerprint(),
    beforeEquipment = await equipment(),
    beforeAnnexLinks = await annexLinks();
  await migrateDatabase(pool);
  assert.ok(
    await regclass("project_attachment_files"),
    "Migration 013 creates project_attachment_files",
  );
  assert.deepEqual(
    await annexLinks(),
    beforeAnnexLinks,
    "Migrations keep every restored annex link",
  );
  assert.deepEqual(
    await counts(),
    before,
    "Migrations preserve restored business rows",
  );
  assert.equal(
    await fingerprint(),
    beforeContent,
    "Project document content (outside specs) is preserved",
  );
  const afterEquipment = await equipment();
  assert.deepEqual(
    Object.entries(afterEquipment).map(([id, item]) => [id, item?.totals]),
    Object.entries(beforeEquipment).map(([id, item]) => [id, item?.totals]),
    "Equipment totals are unchanged by migration 006",
  );
  assert.ok(
    Object.values(afterEquipment).every((item) => !item?.mirror.length),
    "No project keeps the legacy equipment mirror",
  );
  await migrateDatabase(pool);
  assert.deepEqual(await counts(), before, "Migration replay is idempotent");
  assert.deepEqual(await annexLinks(), beforeAnnexLinks);
  assert.equal(await fingerprint(), beforeContent);
  assert.deepEqual(await equipment(), afterEquipment);
  const appliedMigrations: number[] = (
    await pool.query("SELECT version FROM schema_migrations ORDER BY version")
  ).rows.map((row) => row.version);
  assert.deepEqual(
    appliedMigrations,
    Array.from({ length: LATEST_MIGRATION }, (_, index) => index + 1),
    `The restored backup reaches migration ${LATEST_MIGRATION} with none missing`,
  );
  assert.equal(
    Number(
      (
        await pool.query(
          "SELECT count(*) FROM projects p LEFT JOIN organizations o ON p.organization_id=o.id WHERE o.id IS NULL",
        )
      ).rows[0].count,
    ),
    0,
  );
  assert.equal(
    Number(
      (
        await pool.query(
          "SELECT count(*) FROM project_attachment_files f LEFT JOIN document_assets a ON a.organization_id=f.organization_id AND a.sha256=f.sha256 WHERE a.sha256 IS NULL",
        )
      ).rows[0].count,
    ),
    0,
    "Every annex link resolves its PDF in its own organization",
  );
  assert.equal(
    (await pool.query("SELECT pg_is_in_recovery() AS recovering")).rows[0]
      .recovering,
    false,
  );
  console.log(
    JSON.stringify({
      result: "pass",
      counts: before,
      projectContentPreserved: true,
      equipmentTotalsPreserved: true,
      annexLinks: beforeAnnexLinks.length,
      migrationReplay: "pass",
      migrations: appliedMigrations,
      orphanProjects: 0,
      recovering: false,
    }),
  );
} finally {
  await pool.end();
}
