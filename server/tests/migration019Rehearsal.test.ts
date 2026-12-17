import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type pg from "pg";
import { startEphemeralPostgres, type EphemeralPostgres } from "./helpers/ephemeralPostgres.js";
import { migrateDatabase } from "../src/database/migrations.js";
import { resolveMembership } from "../src/membership.js";
import { ROLE_MODULE_DEFAULTS } from "../../shared/permissions.js";

// Ensayo de la migración 019 sobre lo que deja una API en la 018 (2.20.0): las cuentas y las propuestas no cambian
// (versión, `updated_at`, documento), los permisos por módulo arrancan vacíos y el bloqueo, sin poner.

let database: EphemeralPostgres;
let pool: pg.Pool;

/** Brings a fully migrated database back to what an API at migration 018 (2.20.0) left behind. */
async function rewindTo018() {
  await pool.query(`
    ALTER TABLE users DROP CONSTRAINT IF EXISTS users_module_permissions_object;
    ALTER TABLE users DROP COLUMN IF EXISTS module_permissions;
    ALTER TABLE projects DROP CONSTRAINT IF EXISTS projects_lock_pair;
    ALTER TABLE projects DROP COLUMN IF EXISTS locked_at, DROP COLUMN IF EXISTS locked_by_id,
      DROP COLUMN IF EXISTS locked_by_name;
    ALTER TABLE project_history DROP CONSTRAINT IF EXISTS project_history_kind_check;
    ALTER TABLE project_history ADD CONSTRAINT project_history_kind_check
      CHECK (kind IN ('baseline','created','edited','restored','trashed','untrashed','commercial'));
    DELETE FROM schema_migrations WHERE version >= 19;
  `);
}

const projectState = (id: string) =>
  pool
    .query("SELECT version, updated_at::text AS updated_at, data_json, is_deleted FROM projects WHERE id=$1", [id])
    .then((r) => r.rows[0]);
const userState = (id: string) =>
  pool
    .query("SELECT version, auth_version, updated_at::text AS updated_at, role FROM users WHERE id=$1", [id])
    .then((r) => r.rows[0]);

before(
  async () => {
    database = await startEphemeralPostgres("solarsim-migration019-rehearsal");
    pool = database.pool;
    await migrateDatabase(pool);
    await rewindTo018();
    // What 2.20.0 writes: organizations, users (any stored role text) and proposals with their history.
    await pool.query(
      "INSERT INTO organizations (id,name,plan,is_primary) VALUES ('org-019','Electsun','enterprise',TRUE)",
    );
    for (const [id, role] of [
      ["usr-019-admin", "ADMIN"],
      ["usr-019-editor", "EDITOR"],
      ["usr-019-viewer", "VIEWER"],
      ["usr-019-odd", "OWNER"],
    ])
      await pool.query(
        "INSERT INTO users (id,organization_id,name,email,password_hash,role,is_active) VALUES ($1,'org-019',$1,$2,'hash',$3,TRUE)",
        [id, `${id}@example.test`, role],
      );
    for (const [id, deleted] of [
      ["p-019-live", false],
      ["p-019-trash", true],
    ] as const) {
      await pool.query(
        `INSERT INTO projects (id,organization_id,created_by_id,created_by_name,last_modified_by_name,client_name,
           project_code,version,data_json,is_deleted,deleted_at)
         VALUES ($1,'org-019','usr-019-editor','Editor','Editor','Cliente','SP-1',3,$2,$3,$4)`,
        [
          id,
          JSON.stringify({ id, client: { name: "Cliente" }, specs: {}, status: "Draft" }),
          deleted,
          deleted ? new Date() : null,
        ],
      );
      await pool.query(
        `INSERT INTO project_history (id,organization_id,project_id,version,kind,author_name)
         VALUES ($1,'org-019',$2,3,'edited','Editor')`,
        [`hist-${id}`, id],
      );
    }
  },
  { timeout: 120000 },
);
after(() => database?.stop());

test("la 019 no cambia propuestas ni cuentas, deja los permisos vacíos y el bloqueo sin poner", async () => {
  const projects = { live: await projectState("p-019-live"), trash: await projectState("p-019-trash") };
  const users = { admin: await userState("usr-019-admin"), editor: await userState("usr-019-editor") };
  await migrateDatabase(pool);
  assert.deepEqual(await projectState("p-019-live"), projects.live);
  assert.deepEqual(await projectState("p-019-trash"), projects.trash);
  assert.deepEqual(await userState("usr-019-admin"), users.admin);
  assert.deepEqual(await userState("usr-019-editor"), users.editor);
  const locks = await pool.query("SELECT locked_at, locked_by_id, locked_by_name FROM projects");
  assert.ok(locks.rows.every((r) => r.locked_at === null && r.locked_by_id === null && r.locked_by_name === null));
  const overrides = await pool.query("SELECT DISTINCT module_permissions FROM users");
  assert.deepEqual(
    overrides.rows.map((r) => r.module_permissions),
    [{}],
  );
  const recorded = await pool.query("SELECT name FROM schema_migrations WHERE version=19");
  assert.equal(recorded.rows[0].name, "permissions_and_proposal_lock");
  // Idempotent: running it again changes nothing either.
  await migrateDatabase(pool);
  assert.deepEqual(await projectState("p-019-live"), projects.live);
});

test("después de la 019: roles como antes, VIEWER y desconocidos como LECTOR, permisos por defecto del rol", async () => {
  const member = (id: string) => resolveMembership(pool, id, "org-019");
  assert.deepEqual((await member("usr-019-admin"))!.permissions, ROLE_MODULE_DEFAULTS.ADMIN);
  assert.deepEqual((await member("usr-019-editor"))!.permissions, ROLE_MODULE_DEFAULTS.EDITOR);
  for (const id of ["usr-019-viewer", "usr-019-odd"]) {
    const user = (await member(id))!;
    assert.equal(user.role, "LECTOR", id);
    assert.deepEqual(user.permissions, ROLE_MODULE_DEFAULTS.LECTOR, id);
  }
});

test("las restricciones nuevas: permisos siempre objeto, bloqueo completo o vacío, historial locked/unlocked", async () => {
  await assert.rejects(
    pool.query(`UPDATE users SET module_permissions='[]' WHERE id='usr-019-editor'`),
    /users_module_permissions_object/,
  );
  await assert.rejects(
    pool.query("UPDATE users SET module_permissions=NULL WHERE id='usr-019-editor'"),
    /null value|not-null/,
  );
  await assert.rejects(
    pool.query("UPDATE projects SET locked_at=clock_timestamp() WHERE id='p-019-live'"),
    /projects_lock_pair/,
  );
  await assert.rejects(
    pool.query("UPDATE projects SET locked_at=clock_timestamp(), locked_by_id='usr-019-admin' WHERE id='p-019-live'"),
    /projects_lock_pair/,
  );
  await pool.query(
    "UPDATE projects SET locked_at=clock_timestamp(), locked_by_id='usr-019-admin', locked_by_name='Admin' WHERE id='p-019-live'",
  );
  for (const kind of ["locked", "unlocked"])
    await pool.query(
      `INSERT INTO project_history (id,organization_id,project_id,version,kind,author_name)
       VALUES ($1,'org-019','p-019-live',4,$2,'Admin')`,
      [`hist-${kind}`, kind],
    );
  await assert.rejects(
    pool.query(
      `INSERT INTO project_history (id,organization_id,project_id,version,kind,author_name)
       VALUES ('hist-bad','org-019','p-019-live',4,'frozen','Admin')`,
    ),
    /project_history_kind_check/,
  );
  // An API older than 019 keeps inserting accounts and proposals without the new columns.
  await pool.query(
    "INSERT INTO users (id,organization_id,name,email,password_hash,role,is_active) VALUES ('usr-019-new','org-019','N','new@example.test','hash','EDITOR',TRUE)",
  );
  const fresh = await pool.query("SELECT module_permissions FROM users WHERE id='usr-019-new'");
  assert.deepEqual(fresh.rows[0].module_permissions, {});
});
