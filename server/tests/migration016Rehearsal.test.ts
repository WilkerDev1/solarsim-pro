import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import {
  startEphemeralPostgres,
  type EphemeralPostgres,
} from "./helpers/ephemeralPostgres.js";
import { migrateDatabase } from "../src/database/migrations.js";
import { accountLifecycle } from "../src/database/016_account_lifecycle.js";
import { resolveMembership } from "../src/membership.js";
import { createApp } from "../src/app.js";
import { asClient } from "./helpers/clientHeader.js";
import { createAccount, login } from "./helpers/accounts.js";
import { makePrimary } from "./helpers/primaryOrganization.js";

let database: EphemeralPostgres;
let pool: pg.Pool;

/** Brings a fully migrated database back to what an API at migration 015 (2.17.1) left behind. */
async function rewindTo015() {
  await pool.query(`
    DROP INDEX IF EXISTS organizations_single_primary;
    ALTER TABLE organizations DROP COLUMN IF EXISTS is_primary;
    ALTER TABLE users
      DROP COLUMN IF EXISTS version,
      DROP COLUMN IF EXISTS must_change_password,
      DROP COLUMN IF EXISTS password_changed_at,
      DROP COLUMN IF EXISTS last_login_at,
      DROP COLUMN IF EXISTS last_seen_at,
      DROP COLUMN IF EXISTS phone,
      DROP COLUMN IF EXISTS job_title;
    DELETE FROM schema_migrations WHERE version >= 16;
  `);
}

/** Exactly what the 2.17.1 API writes when it creates organizations and users (none of the 016 columns). */
async function legacyInsertOrganization(id: string, name: string) {
  await pool.query(
    "INSERT INTO organizations (id, name, rnc, plan) VALUES ($1, $2, $3, $4)",
    [id, name, null, "enterprise"],
  );
}
async function legacyInsertUser(
  id: string,
  organizationId: string,
  email: string,
  isActive = true,
) {
  await pool.query(
    "INSERT INTO users(id,organization_id,name,email,password_hash,role,is_active) VALUES($1,$2,$3,$4,$5,$6,$7)",
    [id, organizationId, id, email, "hash", "EDITOR", isActive],
  );
}
async function membership(
  organizationId: string,
  userId: string,
  isActive: boolean,
) {
  await pool.query(
    "INSERT INTO organization_memberships(organization_id,user_id,role,is_active) VALUES($1,$2,'EDITOR',$3)",
    [organizationId, userId, isActive],
  );
}
const activeOf = async (id: string) =>
  (await pool.query("SELECT is_active FROM users WHERE id=$1", [id])).rows[0]
    .is_active;

before(
  async () => {
    database = await startEphemeralPostgres("solarsim-migration016-rehearsal");
    pool = database.pool;
    await migrateDatabase(pool);
    await rewindTo015();
    await legacyInsertOrganization("org-main", "Empresa principal");
    await legacyInsertOrganization("org-side", "Empresa secundaria");
    // Removed from its primary organization (users.ts writes an inactive primary membership): no access today.
    await legacyInsertUser("usr-removed", "org-main", "removed@example.test");
    await membership("org-main", "usr-removed", false);
    // Same, but still holding an active secondary membership.
    await legacyInsertUser("usr-removed-side", "org-main", "side@example.test");
    await membership("org-main", "usr-removed-side", false);
    await membership("org-side", "usr-removed-side", true);
    // Active primary membership row (what a role change writes).
    await legacyInsertUser("usr-member", "org-main", "member@example.test");
    await membership("org-main", "usr-member", true);
    // Only a revoked secondary membership: the primary account stays active.
    await legacyInsertUser(
      "usr-secondary-revoked",
      "org-main",
      "revoked@example.test",
    );
    await membership("org-side", "usr-secondary-revoked", false);
    // No membership rows at all (the usual production case).
    await legacyInsertUser("usr-plain", "org-main", "plain@example.test");
    // Already suspended.
    await legacyInsertUser(
      "usr-suspended",
      "org-main",
      "suspended@example.test",
      false,
    );
    await membership("org-main", "usr-suspended", false);
  },
  { timeout: 120000 },
);
after(async () => {
  await database?.stop();
});

test("migration 016 is recorded after 015", async () => {
  assert.equal(
    (
      await pool.query(
        "SELECT count(*)::int AS count FROM schema_migrations WHERE version=16",
      )
    ).rows[0].count,
    0,
  );
  const usersBefore = (
    await pool.query(
      "SELECT md5(string_agg(id||':'||email||':'||role||':'||auth_version::text||':'||updated_at::text, '|' ORDER BY id)) AS fp FROM users",
    )
  ).rows[0].fp;
  const membershipsBefore = (
    await pool.query(
      "SELECT md5(string_agg(organization_id||':'||user_id||':'||is_active::text, '|' ORDER BY organization_id,user_id)) AS fp FROM organization_memberships",
    )
  ).rows[0].fp;
  await migrateDatabase(pool);
  assert.deepEqual(
    (
      await pool.query(
        "SELECT version, name FROM schema_migrations WHERE version >= 15 ORDER BY version",
      )
    ).rows,
    [
      { version: 15, name: "organization_ai_keys_provider" },
      { version: 16, name: "account_lifecycle" },
    ],
  );
  // The fold only changes `is_active`: identities, roles, sessions, `updated_at` and memberships stay.
  assert.equal(
    (
      await pool.query(
        "SELECT md5(string_agg(id||':'||email||':'||role||':'||auth_version::text||':'||updated_at::text, '|' ORDER BY id)) AS fp FROM users",
      )
    ).rows[0].fp,
    usersBefore,
  );
  assert.equal(
    (
      await pool.query(
        "SELECT md5(string_agg(organization_id||':'||user_id||':'||is_active::text, '|' ORDER BY organization_id,user_id)) AS fp FROM organization_memberships",
      )
    ).rows[0].fp,
    membershipsBefore,
  );
});

test("an inactive membership in the primary organization folds into users.is_active", async () => {
  assert.equal(await activeOf("usr-removed"), false);
  assert.equal(await activeOf("usr-removed-side"), false);
  assert.equal(await activeOf("usr-member"), true);
  assert.equal(await activeOf("usr-secondary-revoked"), true);
  assert.equal(await activeOf("usr-plain"), true);
  assert.equal(await activeOf("usr-suspended"), false);
  // Nobody without access to the primary organization gained it; the others keep theirs (once org-main is marked).
  await makePrimary(pool, "org-main");
  try {
    assert.equal(
      await resolveMembership(pool, "usr-removed", "org-main"),
      null,
    );
    assert.ok(await resolveMembership(pool, "usr-member", "org-main"));
    assert.ok(await resolveMembership(pool, "usr-plain", "org-main"));
    assert.ok(
      await resolveMembership(pool, "usr-secondary-revoked", "org-main"),
    );
  } finally {
    await pool.query("UPDATE organizations SET is_primary=FALSE");
  }
});

test("new columns have safe defaults and the migration chooses no primary organization", async () => {
  for (const row of (
    await pool.query(
      "SELECT version, must_change_password, password_changed_at, last_login_at, last_seen_at, phone, job_title FROM users",
    )
  ).rows)
    assert.deepEqual(row, {
      version: 1,
      must_change_password: false,
      password_changed_at: null,
      last_login_at: null,
      last_seen_at: null,
      phone: null,
      job_title: null,
    });
  assert.equal(
    (
      await pool.query(
        "SELECT count(*)::int AS count FROM organizations WHERE is_primary",
      )
    ).rows[0].count,
    0,
  );
  assert.equal(
    (
      await pool.query(
        "SELECT count(*)::int AS count FROM organizations WHERE is_primary IS NULL",
      )
    ).rows[0].count,
    0,
  );
});

test("at most one organization can be primary", async () => {
  await pool.query("UPDATE organizations SET is_primary=TRUE WHERE id=$1", [
    "org-main",
  ]);
  await assert.rejects(
    pool.query("UPDATE organizations SET is_primary=TRUE WHERE id=$1", [
      "org-side",
    ]),
    (error: any) => error.code === "23505",
  );
  // Several non-primary rows are fine; moving the flag clears it first, in one transaction.
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      "UPDATE organizations SET is_primary=FALSE WHERE is_primary",
    );
    await client.query("UPDATE organizations SET is_primary=TRUE WHERE id=$1", [
      "org-side",
    ]);
    await client.query("COMMIT");
  } finally {
    client.release();
  }
  assert.deepEqual(
    (await pool.query("SELECT id FROM organizations WHERE is_primary")).rows,
    [{ id: "org-side" }],
  );
  await pool.query("UPDATE organizations SET is_primary=FALSE");
});

/** The real API over the migrated database, signed in as an ADMIN of `org-main` (marked primary). */
async function apiAsMainAdmin() {
  await makePrimary(pool, "org-main");
  const app = asClient(
    createApp({
      pool,
      jwtSecret:
        "test-only-private-secret-never-used-outside-local-tests-0123456789",
      logging: false,
    }),
  );
  const admin = await createAccount(pool, {
    organizationId: "org-main",
    email: `admin-${crypto.randomUUID()}@example.test`,
    name: "Admin principal",
    role: "ADMIN",
  });
  const session = await login(app, admin.email);
  assert.equal(session.status, 200);
  const call = async (method: string, path: string, body?: unknown) => {
    const response = await app.request(path, {
      method,
      headers: {
        Authorization: `Bearer ${session.body.token}`,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, body: (await response.json()) as any };
  };
  return call;
}

test("member PATCH and DELETE on a database at 016 use users.version as CAS", async () => {
  const call = await apiAsMainAdmin();
  // An account written by the 2.17.1 API: version 1 (the column default).
  await legacyInsertUser("usr-after", "org-main", "after@example.test");
  const chosenPassword = await call("PATCH", "/api/users/usr-after", {
    baseVersion: 1,
    password: "replacement-password",
  });
  assert.equal(chosenPassword.status, 400);
  assert.equal(chosenPassword.body.code, "client_update_required");
  const patched = await call("PATCH", "/api/users/usr-after", {
    baseVersion: 1,
    name: "Renombrado",
    role: "ADMIN",
  });
  assert.equal(patched.status, 200);
  assert.deepEqual(
    (
      await pool.query(
        "SELECT name, role, is_active, version, must_change_password, last_login_at FROM users WHERE id=$1",
        ["usr-after"],
      )
    ).rows[0],
    {
      name: "Renombrado",
      role: "ADMIN",
      is_active: true,
      version: 2,
      must_change_password: false,
      last_login_at: null,
    },
  );
  assert.equal(
    (await call("DELETE", "/api/users/usr-after?baseVersion=2")).status,
    200,
  );
  assert.equal(await activeOf("usr-after"), false);
});

test("suspending or removing a member in their primary organization always sets users.is_active", async () => {
  const call = await apiAsMainAdmin();
  // Primary organization org-main plus an active secondary membership, which no longer grants anything: the
  // account belongs to org-main alone and its identity is editable there.
  await legacyInsertUser("usr-multi", "org-main", "multi@example.test");
  await membership("org-side", "usr-multi", true);
  const listed = (await call("GET", "/api/users")).body.users.find(
    (u: any) => u.id === "usr-multi",
  );
  assert.equal(listed.canEditIdentity, true);

  assert.equal(
    (
      await call("PATCH", "/api/users/usr-multi", {
        baseVersion: 1,
        isActive: false,
      })
    ).status,
    200,
  );
  // Never the state that 016 folds: inactive primary membership with users.is_active TRUE.
  assert.equal(await activeOf("usr-multi"), false);
  assert.equal(await resolveMembership(pool, "usr-multi", "org-side"), null);

  assert.equal(
    (
      await call("PATCH", "/api/users/usr-multi", {
        baseVersion: 2,
        isActive: true,
      })
    ).status,
    200,
  );
  assert.equal(await activeOf("usr-multi"), true);
  assert.ok(await resolveMembership(pool, "usr-multi", "org-main"));

  assert.equal(
    (await call("DELETE", "/api/users/usr-multi?baseVersion=3")).status,
    200,
  );
  assert.equal(await activeOf("usr-multi"), false);
  assert.equal(await resolveMembership(pool, "usr-multi", "org-main"), null);
  // Nothing left for the 016 fold to find.
  assert.equal(
    (
      await pool.query(
        `SELECT count(*)::int AS count FROM users u JOIN organization_memberships m
         ON m.user_id=u.id AND m.organization_id=u.organization_id
         WHERE u.is_active AND NOT m.is_active`,
      )
    ).rows[0].count,
    0,
  );
});

test("migration 016 is idempotent", async () => {
  const snapshot = async () =>
    (
      await pool.query(
        "SELECT md5(string_agg(u.id||':'||u.is_active::text||':'||u.version::text||':'||u.must_change_password::text, '|' ORDER BY u.id)) AS fp FROM users u",
      )
    ).rows[0].fp;
  const before = await snapshot();
  const client = await pool.connect();
  try {
    await accountLifecycle(client);
    await accountLifecycle(client);
  } finally {
    client.release();
  }
  await migrateDatabase(pool);
  assert.equal(await snapshot(), before);
});
