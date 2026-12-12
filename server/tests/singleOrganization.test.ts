import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import pg from "pg";
import jwt from "jsonwebtoken";
import { createApp } from "../src/app.js";
import { migrateDatabase } from "../src/database/migrations.js";
import {
  parseAllowUnconfiguredPrimary,
  parsePrimaryOrganizationId,
} from "../src/config.js";
import {
  adoptAccountIntoPrimary,
  assertPrimaryOrganization,
  markPrimaryOrganization,
  parsePrimaryCliArgs,
  REFERENCE_CATALOG_ORGANIZATION_ID,
  runPrimaryOrganizationCli,
} from "../src/operations/primaryOrganization.js";
import {
  parseBootstrapArgs,
  runBootstrapCli,
} from "../src/operations/bootstrap.js";
import { generateTemporaryPassword } from "../src/passwords.js";
import {
  ACCOUNT_ERROR_CODES,
  REGISTRATION_DISABLED_BODY,
} from "../../shared/accounts.js";
import { asClient } from "./helpers/clientHeader.js";
import {
  startEphemeralPostgres,
  type EphemeralPostgres,
} from "./helpers/ephemeralPostgres.js";
import {
  createAccount,
  login,
  seedOrganization,
  type SeededAccount,
} from "./helpers/accounts.js";

/**
 * Solo Electsun: only the organization marked primary signs in. These tests use the app without
 * `primaryFollowsRequest`: the database decides which organization is the primary one.
 */
const secret =
  "test-only-private-secret-never-used-outside-local-tests-0123456789";
let database: EphemeralPostgres;
let pool: pg.Pool;
let app: ReturnType<typeof createApp>;
const electsun = "org-electsun-real-test";
const retired = "org-retired-qa-test";
let admin: SeededAccount, editor: SeededAccount, stranger: SeededAccount;
/** A 2.17.1 session token of each account, signed before any organization is marked primary. */
let adminLegacyToken: string, strangerLegacyToken: string;

async function call(
  method: string,
  path: string,
  token?: string,
  body?: unknown,
) {
  const response = await app.request(path, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return {
    status: response.status,
    body: (text ? JSON.parse(text) : null) as any,
    headers: response.headers,
  };
}
/** What `POST /api/auth/login` of API 2.17.1 signed (`resolveMembership` row). */
const legacyToken = (account: SeededAccount, organizationName: string) =>
  jwt.sign(
    {
      id: account.id,
      name: account.name,
      email: account.email,
      role: account.role,
      organizationId: account.organizationId,
      organizationName,
      authVersion: 0,
    },
    secret,
    { expiresIn: "7d", algorithm: "HS256" },
  );
const capture = () => {
  const lines: string[] = [];
  return { lines, out: (line: string) => lines.push(line) };
};

before(
  async () => {
    database = await startEphemeralPostgres("solarsim-single-org");
    pool = database.pool;
    await migrateDatabase(pool);
    app = asClient(createApp({ pool, jwtSecret: secret, logging: false }));
    await seedOrganization(pool, { id: electsun, name: "Electsun S.R.L." });
    await seedOrganization(pool, { id: retired, name: "QA retirada" });
    admin = await createAccount(pool, {
      organizationId: electsun,
      email: "admin@electsun.test",
      name: "Admin Electsun",
      role: "ADMIN",
    });
    editor = await createAccount(pool, {
      organizationId: electsun,
      email: "editor@electsun.test",
      name: "Editor Electsun",
      role: "EDITOR",
    });
    stranger = await createAccount(pool, {
      organizationId: retired,
      email: "qa@retired.test",
      name: "QA",
      role: "ADMIN",
    });
    adminLegacyToken = legacyToken(admin, "Electsun S.R.L.");
    strangerLegacyToken = legacyToken(stranger, "QA retirada");
    await pool.query(
      "INSERT INTO projects (id,organization_id,created_by_id,created_by_name,last_modified_by_name,client_name,data_json) VALUES ('retired-project',$1,$2,'QA','QA','Cliente QA','{}'::jsonb)",
      [retired, stranger.id],
    );
  },
  { timeout: 120000 },
);
after(async () => {
  await database?.stop();
});

test("sin organización principal las rutas de autenticación responden 503 server_not_configured", async () => {
  const signIn = await login(app, admin.email);
  assert.equal(signIn.status, 503);
  assert.equal(signIn.body.code, ACCOUNT_ERROR_CODES.serverNotConfigured);
  for (const [method, path] of [
    ["GET", "/api/auth/me"],
    ["POST", "/api/auth/refresh"],
  ]) {
    const response = await call(method, path, adminLegacyToken);
    assert.equal(response.status, 503, path);
    assert.equal(response.body.code, ACCOUNT_ERROR_CODES.serverNotConfigured);
  }
  assert.equal(
    (await call("GET", "/api/organization/profile", adminLegacyToken)).status,
    401,
    "never guesses an organization",
  );
  // Startup: an unmarked server does not start unless explicitly allowed (staging, dev and tests keep the 503).
  await assert.rejects(
    assertPrimaryOrganization(pool, {}),
    /ALLOW_UNCONFIGURED_PRIMARY/,
  );
  await assertPrimaryOrganization(pool, { allowUnconfigured: true });
  await assert.rejects(
    assertPrimaryOrganization(pool, {
      expected: electsun,
      allowUnconfigured: true,
    }),
    /none is marked/,
    "the assertion still applies when allowed",
  );
  // Adopting needs a marked primary.
  const unmarked = capture();
  assert.equal(
    await runPrimaryOrganizationCli(
      pool,
      ["--adopt-email", stranger.email],
      unmarked.out,
    ),
    1,
  );
  assert.match(unmarked.lines[0], /no hay organización principal/i);
});

test("el registro público responde 403 registration_disabled y no crea nada", async () => {
  const before = (
    await pool.query(
      "SELECT (SELECT count(*) FROM organizations)::int AS o,(SELECT count(*) FROM users)::int AS u",
    )
  ).rows[0];
  const response = await call("POST", "/api/auth/register", undefined, {
    name: "Nueva",
    email: "nueva@example.test",
    password: "isolated-password",
    organizationName: "Empresa nueva",
  });
  assert.equal(response.status, 403);
  assert.deepEqual(response.body, REGISTRATION_DISABLED_BODY);
  // Also with a malformed body: the route is closed before it reads anything.
  assert.equal(
    (await call("POST", "/api/auth/register", undefined, 42)).status,
    403,
  );
  const afterwards = (
    await pool.query(
      "SELECT (SELECT count(*) FROM organizations)::int AS o,(SELECT count(*) FROM users)::int AS u",
    )
  ).rows[0];
  assert.deepEqual(afterwards, before);
});

test("CLI: argumentos, dry-run con inventario y la organización del catálogo nunca es principal", async () => {
  assert.throws(() => parsePrimaryCliArgs([]), /Uso/);
  assert.throws(() => parsePrimaryCliArgs(["--org"]), /Uso/);
  assert.throws(
    () => parsePrimaryCliArgs(["--org", "x", "--force"]),
    /--force/,
  );
  assert.deepEqual(parsePrimaryCliArgs(["--org=a", "--dry-run", "--adopt"]), {
    organizationId: "a",
    dryRun: true,
    adopt: true,
  });

  const reference = capture();
  assert.equal(
    await runPrimaryOrganizationCli(
      pool,
      ["--org", REFERENCE_CATALOG_ORGANIZATION_ID],
      reference.out,
    ),
    1,
  );
  assert.match(reference.lines[0], /catálogo de referencia/);
  await assert.rejects(
    markPrimaryOrganization(pool, {
      organizationId: REFERENCE_CATALOG_ORGANIZATION_ID,
    }),
    /catálogo de referencia/,
  );
  const unknown = capture();
  assert.equal(
    await runPrimaryOrganizationCli(pool, ["--org", "org-nope"], unknown.out),
    1,
  );
  assert.match(unknown.lines[0], /No existe/);

  await pool.query(
    "INSERT INTO organization_invitations(id,organization_id,email,role,token_hash,created_by,expires_at) VALUES('inv-pending',$1,'nuevo@electsun.test','EDITOR',repeat('a',64),$2,clock_timestamp()+interval '7 days')",
    [electsun, admin.id],
  );
  const dry = capture();
  assert.equal(
    await runPrimaryOrganizationCli(
      pool,
      ["--org", electsun, "--dry-run"],
      dry.out,
    ),
    0,
  );
  const inventory = JSON.parse(dry.lines.join("\n"));
  assert.equal(inventory.dryRun, true);
  assert.equal(inventory.current, null);
  assert.equal(inventory.target.id, electsun);
  const row = inventory.organizations.find((o: any) => o.id === electsun);
  assert.deepEqual(
    { users: row.users, activeUsers: row.activeUsers, projects: row.projects },
    { users: 2, activeUsers: 2, projects: 0 },
  );
  assert.equal(
    inventory.organizations.find((o: any) => o.id === retired).projects,
    1,
  );
  assert.ok(
    inventory.usersByOrganization.some(
      (u: any) => u.email === stranger.email && u.organizationId === retired,
    ),
  );
  assert.deepEqual(
    inventory.pendingInvitations.map((i: any) => i.id),
    ["inv-pending"],
  );
  assert.deepEqual(inventory.membershipsIntoTarget, []);
  assert.ok(Array.isArray(inventory.agentGrants));
  assert.equal(
    (
      await pool.query(
        "SELECT count(*)::int AS n FROM organizations WHERE is_primary",
      )
    ).rows[0].n,
    0,
    "a dry run writes nothing",
  );
});

test("CLI: marcar la principal limpia la anterior en la misma transacción", async () => {
  const first = capture();
  assert.equal(
    await runPrimaryOrganizationCli(pool, ["--org", retired], first.out),
    0,
  );
  assert.equal(JSON.parse(first.lines.join("\n")).primary.id, retired);
  const second = capture();
  assert.equal(
    await runPrimaryOrganizationCli(pool, ["--org", electsun], second.out),
    0,
  );
  const result = JSON.parse(second.lines.join("\n"));
  assert.equal(result.previous.id, retired);
  assert.equal(result.primary.id, electsun);
  assert.deepEqual(
    (await pool.query("SELECT id FROM organizations WHERE is_primary")).rows,
    [{ id: electsun }],
  );
  // Repeating is a no-op.
  assert.equal(
    await runPrimaryOrganizationCli(pool, ["--org", electsun], () => {}),
    0,
  );
});

test("PRIMARY_ORGANIZATION_ID solo afirma: el arranque falla si no coincide con la fila marcada", async () => {
  assert.equal(parsePrimaryOrganizationId(undefined), undefined);
  assert.equal(parsePrimaryOrganizationId(""), undefined);
  assert.throws(() => parsePrimaryOrganizationId("con espacios"));
  assert.equal(parseAllowUnconfiguredPrimary(undefined), false);
  assert.equal(parseAllowUnconfiguredPrimary("true"), true);
  assert.equal(parseAllowUnconfiguredPrimary("1"), true);
  assert.throws(() => parseAllowUnconfiguredPrimary("yes"));
  await assertPrimaryOrganization(pool, {});
  await assertPrimaryOrganization(pool, { expected: electsun });
  await assert.rejects(
    assertPrimaryOrganization(pool, { expected: retired }),
    /does not match/,
  );
});

test("los tokens de Electsun emitidos antes de marcar la principal siguen valiendo", async () => {
  const me = await call("GET", "/api/auth/me", adminLegacyToken);
  assert.equal(me.status, 200);
  assert.equal(me.body.user.organizationId, electsun);
  assert.equal(
    (await call("GET", "/api/organization/profile", adminLegacyToken)).status,
    200,
  );
  const signIn = await login(app, editor.email);
  assert.equal(signIn.status, 200);
  assert.equal(signIn.body.user.organizationId, electsun);
});

test("una organización retirada no entra ni ve datos; sus datos quedan intactos", async () => {
  const wrong = await login(app, stranger.email, "wrong-password");
  assert.equal(wrong.status, 401, "a wrong password reveals nothing");
  assert.equal(wrong.body.code, ACCOUNT_ERROR_CODES.invalidCredentials);
  const signIn = await login(app, stranger.email);
  assert.equal(signIn.status, 403);
  assert.equal(signIn.body.code, ACCOUNT_ERROR_CODES.organizationRetired);
  assert.equal(typeof signIn.body.error, "string");
  assert.equal(signIn.body.token, undefined);
  for (const [method, path] of [
    ["GET", "/api/auth/me"],
    ["POST", "/api/auth/refresh"],
    ["POST", "/api/sync/pull"],
    ["GET", "/api/organization/profile"],
  ]) {
    const response = await call(
      method,
      path,
      strangerLegacyToken,
      method === "POST" ? {} : undefined,
    );
    assert.equal(response.status, 401, path);
  }
  const switched = await call(
    "POST",
    "/api/auth/switch-organization",
    adminLegacyToken,
    { organizationId: retired },
  );
  assert.equal(switched.status, 403);
  // Electsun never sees the retired data either.
  const pulled = await call("POST", "/api/sync/pull", adminLegacyToken, {});
  assert.equal(pulled.status, 200);
  assert.ok(!pulled.body.projects.some((p: any) => p.id === "retired-project"));
  assert.equal(
    (
      await pool.query(
        "SELECT organization_id FROM projects WHERE id='retired-project'",
      )
    ).rows[0].organization_id,
    retired,
  );
  assert.equal(
    (await pool.query("SELECT is_active FROM users WHERE id=$1", [stranger.id]))
      .rows[0].is_active,
    true,
    "nothing destructive: the account is untouched",
  );
});

test("una membresía secundaria ya no da acceso a la principal", async () => {
  await pool.query(
    "INSERT INTO organization_memberships(organization_id,user_id,role,is_active) VALUES($1,$2,'EDITOR',TRUE)",
    [electsun, stranger.id],
  );
  const contextual = jwt.sign(
    {
      id: stranger.id,
      name: stranger.name,
      email: stranger.email,
      role: "EDITOR",
      organizationId: electsun,
      authVersion: 0,
    },
    secret,
    { expiresIn: "7d", algorithm: "HS256" },
  );
  assert.equal((await call("GET", "/api/auth/me", contextual)).status, 401);
  assert.equal(
    (await call("POST", "/api/sync/push", contextual, { projects: [] })).status,
    401,
  );
  const signIn = await login(app, stranger.email);
  assert.equal(signIn.status, 403);
  assert.equal(signIn.body.code, ACCOUNT_ERROR_CODES.organizationRetired);
  const users = (await call("GET", "/api/users", adminLegacyToken)).body.users;
  assert.ok(
    !users.some((u: any) => u.id === stranger.id),
    "the team lists only accounts of the organization",
  );
  // The membership row is kept (nothing destructive).
  assert.equal(
    (
      await pool.query(
        "SELECT count(*)::int AS n FROM organization_memberships WHERE user_id=$1",
        [stranger.id],
      )
    ).rows[0].n,
    1,
  );
});

test("CLI --adopt: la cuenta que solo entra por membresía secundaria se adopta o la operación se rechaza", async () => {
  // `stranger` has an active membership into Electsun (previous test). Marking Electsun again would strand it.
  const refused = capture();
  assert.equal(
    await runPrimaryOrganizationCli(pool, ["--org", electsun], refused.out),
    1,
  );
  assert.match(refused.lines[0], /--adopt/);
  assert.match(refused.lines[0], /qa@retired\.test/);
  const dry = capture();
  await runPrimaryOrganizationCli(
    pool,
    ["--org", electsun, "--dry-run"],
    dry.out,
  );
  const inventory = JSON.parse(dry.lines.join("\n"));
  assert.equal(inventory.blockedWithoutAdopt, true);
  assert.deepEqual(
    inventory.adoptable.map((a: any) => a.email),
    [stranger.email],
  );
  assert.equal(
    (
      await pool.query("SELECT organization_id FROM users WHERE id=$1", [
        stranger.id,
      ])
    ).rows[0].organization_id,
    retired,
    "refused: nothing written",
  );
  const adopted = capture();
  assert.equal(
    await runPrimaryOrganizationCli(
      pool,
      ["--org", electsun, "--adopt"],
      adopted.out,
    ),
    0,
  );
  assert.deepEqual(
    JSON.parse(adopted.lines.join("\n")).adopted.map((a: any) => a.email),
    [stranger.email],
  );
  const row = (
    await pool.query("SELECT organization_id,role FROM users WHERE id=$1", [
      stranger.id,
    ])
  ).rows[0];
  assert.deepEqual(row, { organization_id: electsun, role: "EDITOR" });
  const signIn = await login(app, stranger.email);
  assert.equal(signIn.status, 200);
  assert.equal(signIn.body.user.organizationId, electsun);
  assert.equal(signIn.body.user.role, "EDITOR");
  // Its old projects stay with the retired organization.
  assert.equal(
    (
      await pool.query(
        "SELECT organization_id FROM projects WHERE id='retired-project'",
      )
    ).rows[0].organization_id,
    retired,
  );
  // An inactive membership is not adoptable and does not block.
  await pool.query("UPDATE users SET organization_id=$1 WHERE id=$2", [
    retired,
    stranger.id,
  ]);
  await pool.query(
    "UPDATE organization_memberships SET is_active=FALSE WHERE user_id=$1",
    [stranger.id],
  );
  assert.equal(
    await runPrimaryOrganizationCli(pool, ["--org", electsun], () => {}),
    0,
  );
});

test("organizaciones: el listado da solo la principal, crear responde 410 y cambiar solo acepta la principal", async () => {
  const list = await call("GET", "/api/organizations", adminLegacyToken);
  assert.equal(list.status, 200);
  assert.deepEqual(
    list.body.organizations.map((o: any) => [o.id, o.role]),
    [[electsun, "ADMIN"]],
  );
  const created = await call("POST", "/api/organizations", adminLegacyToken, {
    name: "Otra empresa",
  });
  assert.equal(created.status, 410);
  assert.equal(created.body.code, ACCOUNT_ERROR_CODES.organizationsRetired);
  assert.equal(typeof created.body.error, "string");
  const same = await call(
    "POST",
    "/api/auth/switch-organization",
    adminLegacyToken,
    { organizationId: electsun },
  );
  assert.equal(same.status, 200);
  assert.equal(same.body.user.organizationId, electsun);
});

test("invitaciones: crear, aceptar, listar y revocar responden 410 invitations_retired y no borran nada", async () => {
  for (const [method, path, body] of [
    ["GET", "/api/organization/invitations"],
    [
      "POST",
      "/api/organization/invitations",
      { email: "x@electsun.test", role: "EDITOR" },
    ],
    ["DELETE", "/api/organization/invitations/inv-pending"],
    ["POST", "/api/auth/accept-invitation", { code: "a".repeat(64) }],
  ] as [string, string, unknown?][]) {
    const response = await call(method, path, adminLegacyToken, body);
    assert.equal(response.status, 410, `${method} ${path}`);
    assert.equal(response.body.code, ACCOUNT_ERROR_CODES.invitationsRetired);
    assert.equal(typeof response.body.error, "string");
  }
  assert.equal(
    (
      await pool.query(
        "SELECT revoked_at FROM organization_invitations WHERE id='inv-pending'",
      )
    ).rows[0].revoked_at,
    null,
  );
});

test("bootstrap: crea la principal y un ADMIN con contraseña temporal que debe cambiar", async () => {
  await assert.rejects(parseBootstrapArgs([]), /Uso/);
  await assert.rejects(parseBootstrapArgs(["--nope"]), /desconocido/);
  const password = generateTemporaryPassword();
  assert.match(password, /^[A-Za-z2-9]{4}(-[A-Za-z2-9]{4}){3}$/);
  assert.notEqual(password, generateTemporaryPassword());

  const refused = capture();
  assert.equal(
    await runBootstrapCli(
      pool,
      ["--org-name", "Otra", "--admin-name", "A", "--admin-email", "a@x.test"],
      refused.out,
    ),
    1,
    "a configured installation is never bootstrapped again",
  );
  assert.match(refused.lines[0], /ya tiene organización principal/);

  const fresh = await startEphemeralPostgres("solarsim-bootstrap");
  try {
    const out = capture();
    assert.equal(
      await runBootstrapCli(
        fresh.pool,
        [
          "--org-name",
          "Electsun Staging",
          "--org-id=org-staging",
          "--admin-name",
          "Admin Staging",
          "--admin-email",
          "Admin@Staging.Test",
        ],
        out.out,
      ),
      0,
    );
    const result = JSON.parse(out.lines.join("\n"));
    assert.equal(result.organizationId, "org-staging");
    assert.equal(result.adminEmail, "admin@staging.test");
    const row = (
      await fresh.pool.query(
        "SELECT u.role,u.must_change_password,o.is_primary FROM users u JOIN organizations o ON o.id=u.organization_id WHERE u.email=$1",
        ["admin@staging.test"],
      )
    ).rows[0];
    assert.deepEqual(row, {
      role: "ADMIN",
      must_change_password: true,
      is_primary: true,
    });
    const freshApp = asClient(
      createApp({ pool: fresh.pool, jwtSecret: secret, logging: false }),
    );
    const signIn = await login(
      freshApp,
      "admin@staging.test",
      result.temporaryPassword,
    );
    assert.equal(signIn.status, 200);
    assert.equal(signIn.body.user.organizationId, "org-staging");
    // Staging and smokes: a chosen password from the environment, not temporary and never printed.
    await fresh.pool.query("UPDATE organizations SET is_primary=FALSE");
    const chosen = capture();
    assert.equal(
      await runBootstrapCli(
        fresh.pool,
        [
          "--org-name",
          "Otra",
          "--admin-name",
          "A",
          "--admin-email",
          "b@staging.test",
          "--admin-password-stdin",
        ],
        chosen.out,
        async () => "chosen-password-0123\n",
      ),
      0,
    );
    assert.ok(!chosen.lines.join("").includes("chosen-password-0123"));
    assert.equal(JSON.parse(chosen.lines.join("\n")).temporaryPassword, null);
    assert.equal(
      (
        await fresh.pool.query(
          "SELECT must_change_password FROM users WHERE email='b@staging.test'",
        )
      ).rows[0].must_change_password,
      false,
    );
    await assert.rejects(
      parseBootstrapArgs(
        [
          "--org-name",
          "x",
          "--admin-name",
          "y",
          "--admin-email",
          "z@x.test",
          "--admin-password-stdin",
        ],
        async () => "",
      ),
      /entrada estándar/,
    );
    const chosenSignIn = await login(
      freshApp,
      "b@staging.test",
      "chosen-password-0123",
    );
    assert.equal(chosenSignIn.status, 200);
  } finally {
    await fresh.stop();
  }
});

test("POST /api/users con el correo de una cuenta retirada responde 409 con un código estable y un texto cierto", async () => {
  const signIn = await login(app, admin.email);
  assert.equal(signIn.status, 200);
  const taken = await call("POST", "/api/users", signIn.body.token, {
    name: "Duplicada",
    email: stranger.email.toUpperCase(),
    role: "EDITOR",
  });
  assert.equal(taken.status, 409);
  assert.equal(taken.body.code, ACCOUNT_ERROR_CODES.emailInRetiredOrganization);
  assert.equal(
    taken.body.error,
    "Ese correo ya tiene una cuenta. Pide a quien opera el servidor que la traslade a Electsun.",
  );
  assert.doesNotMatch(taken.body.error, /invitación/);
  const teammate = await call("POST", "/api/users", signIn.body.token, {
    name: "Duplicada",
    email: editor.email,
    role: "EDITOR",
  });
  assert.equal(teammate.status, 409);
  assert.equal(teammate.body.code, ACCOUNT_ERROR_CODES.emailTaken);
});

test("CLI --adopt-email: traslada una cuenta de una organización retirada a la principal, idempotente", async () => {
  assert.deepEqual(
    parsePrimaryCliArgs([
      "--adopt-email",
      "X@Y.test",
      "--role",
      "editor",
      "--require-password-change",
      "--dry-run",
    ]),
    {
      organizationId: undefined,
      adoptEmail: "x@y.test",
      role: "EDITOR",
      requirePasswordChange: true,
      reactivate: false,
      dryRun: true,
      adopt: false,
    },
  );
  assert.equal(
    parsePrimaryCliArgs(["--adopt-email", "x@y.test", "--reactivate"])
      .reactivate,
    true,
  );
  assert.throws(
    () => parsePrimaryCliArgs(["--org", "x", "--reactivate"]),
    /--reactivate/,
  );
  assert.throws(
    () => parsePrimaryCliArgs(["--adopt-email", "x@y.test", "--role", "OWNER"]),
    /--role/,
  );
  assert.throws(
    () => parsePrimaryCliArgs(["--adopt-email", "x@y.test", "--adopt"]),
    /--adopt-email/,
  );
  assert.throws(() => parsePrimaryCliArgs(["--role", "ADMIN"]), /Uso/);

  const pending = await createAccount(pool, {
    organizationId: retired,
    email: "pendiente@retired.test",
    name: "Invitada pendiente",
    role: "ADMIN",
  });
  await pool.query(
    "INSERT INTO agent_grants(id,organization_id,user_id,kind,name,scope,resource) VALUES('grant-retired',$1,$2,'token','QA','read','https://mcp.test/mcp')",
    [retired, pending.id],
  );
  const before = (
    await pool.query("SELECT auth_version,version FROM users WHERE id=$1", [
      pending.id,
    ])
  ).rows[0];
  const pendingToken = (await login(app, pending.email)).body;
  assert.equal(pendingToken.code, ACCOUNT_ERROR_CODES.organizationRetired);

  assert.equal(
    await runPrimaryOrganizationCli(
      pool,
      ["--adopt-email", "nadie@retired.test"],
      () => {},
    ),
    1,
    "unknown email",
  );
  assert.equal(
    await runPrimaryOrganizationCli(
      pool,
      ["--adopt-email", pending.email, "--org", retired],
      () => {},
    ),
    1,
    "--org must be the marked primary",
  );

  const dry = capture();
  assert.equal(
    await runPrimaryOrganizationCli(
      pool,
      ["--adopt-email", pending.email, "--dry-run"],
      dry.out,
    ),
    0,
  );
  const plan = JSON.parse(dry.lines.join("\n"));
  assert.equal(plan.dryRun, true);
  assert.deepEqual(
    {
      from: plan.account.fromOrganizationId,
      to: plan.account.toOrganizationId,
      role: plan.account.role,
      changed: plan.changed,
    },
    { from: retired, to: electsun, role: "LECTOR", changed: true },
    "least privilege unless --role says otherwise",
  );
  assert.equal(
    (
      await pool.query("SELECT organization_id FROM users WHERE id=$1", [
        pending.id,
      ])
    ).rows[0].organization_id,
    retired,
    "dry run writes nothing",
  );

  const moved = capture();
  assert.equal(
    await runPrimaryOrganizationCli(
      pool,
      [
        "--adopt-email",
        pending.email.toUpperCase(),
        "--role",
        "EDITOR",
        "--require-password-change",
      ],
      moved.out,
    ),
    0,
  );
  assert.equal(JSON.parse(moved.lines.join("\n")).changed, true);
  const row = (
    await pool.query(
      "SELECT organization_id,role,is_active,auth_version,version,must_change_password FROM users WHERE id=$1",
      [pending.id],
    )
  ).rows[0];
  assert.deepEqual(row, {
    organization_id: electsun,
    role: "EDITOR",
    is_active: true,
    auth_version: before.auth_version + 1,
    version: before.version + 1,
    must_change_password: true,
  });
  // Trace of the previous organization: an inactive membership with its old role.
  assert.deepEqual(
    (
      await pool.query(
        "SELECT organization_id,role,is_active FROM organization_memberships WHERE user_id=$1 ORDER BY organization_id",
        [pending.id],
      )
    ).rows,
    [{ organization_id: retired, role: "ADMIN", is_active: false }],
  );
  // The retired organization's data are untouched.
  assert.equal(
    (
      await pool.query(
        "SELECT organization_id FROM agent_grants WHERE id='grant-retired'",
      )
    ).rows[0].organization_id,
    retired,
  );
  assert.equal(
    (
      await pool.query(
        "SELECT organization_id FROM projects WHERE id='retired-project'",
      )
    ).rows[0].organization_id,
    retired,
  );
  const signIn = await login(app, pending.email);
  assert.equal(signIn.status, 200);
  assert.equal(signIn.body.code, ACCOUNT_ERROR_CODES.passwordChangeRequired);
  const team = await call("GET", "/api/users", adminLegacyToken);
  assert.equal(
    team.body.users.find((u: any) => u.id === pending.id).status,
    "password_reset_pending",
    "it already had its own password: not a first access",
  );
  assert.equal(signIn.body.user.organizationId, electsun);
  assert.equal(signIn.body.user.role, "EDITOR");

  // Idempotent: a second run changes nothing (no new auth_version).
  const again = capture();
  assert.equal(
    await runPrimaryOrganizationCli(
      pool,
      ["--adopt-email", pending.email, "--role", "EDITOR"],
      again.out,
    ),
    0,
  );
  assert.equal(JSON.parse(again.lines.join("\n")).changed, false);
  assert.equal(
    (
      await pool.query("SELECT auth_version FROM users WHERE id=$1", [
        pending.id,
      ])
    ).rows[0].auth_version,
    before.auth_version + 1,
  );
  // Without --require-password-change the flag is never set.
  const plain = await createAccount(pool, {
    organizationId: retired,
    email: "sin-cambio@retired.test",
    name: "Sin cambio",
    role: "EDITOR",
  });
  const result = await adoptAccountIntoPrimary(pool, { email: plain.email });
  assert.equal(result.changed, true);
  assert.equal(
    (
      await pool.query("SELECT must_change_password FROM users WHERE id=$1", [
        plain.id,
      ])
    ).rows[0].must_change_password,
    false,
  );
});

/** Runs `--adopt-email` through the CLI body and parses what it prints. */
async function adoptCli(...argv: string[]) {
  const output = capture();
  const code = await runPrimaryOrganizationCli(
    pool,
    ["--adopt-email", ...argv],
    output.out,
  );
  return { code, result: JSON.parse(output.lines.join("\n")) as any };
}
const accountRow = async (id: string) =>
  (
    await pool.query(
      "SELECT organization_id,role,is_active,auth_version,version,must_change_password FROM users WHERE id=$1",
      [id],
    )
  ).rows[0];

test("--adopt-email: una cuenta suspendida en la principal no recupera el acceso sin --reactivate", async () => {
  // What API 2.17.1 left when an ADMIN suspended a secondary member: the membership is inactive, the account is not.
  const account = await createAccount(pool, {
    organizationId: retired,
    email: "suspendida-principal@retired.test",
    name: "Suspendida en la principal",
    role: "ADMIN",
  });
  await pool.query(
    "INSERT INTO organization_memberships(organization_id,user_id,role,is_active) VALUES($1,$2,'EDITOR',FALSE)",
    [electsun, account.id],
  );
  const before = await accountRow(account.id);

  const plan = await adoptCli(account.email, "--role", "EDITOR", "--dry-run");
  assert.equal(plan.code, 1, "the dry run announces the refusal");
  assert.equal(plan.result.dryRun, true);
  assert.equal(plan.result.changed, false);
  assert.deepEqual(plan.result.account.suspendedIn, ["primary"]);
  assert.equal(plan.result.account.reactivated, false);
  assert.match(plan.result.error, /--reactivate/);
  const refused = await adoptCli(account.email, "--role", "EDITOR");
  assert.equal(refused.code, 1);
  assert.deepEqual(refused.result.account.suspendedIn, ["primary"]);
  assert.match(refused.result.error, /--reactivate/);
  assert.deepEqual(await accountRow(account.id), before, "nothing written");
  assert.equal(
    (
      await pool.query(
        "SELECT is_active FROM organization_memberships WHERE organization_id=$1 AND user_id=$2",
        [electsun, account.id],
      )
    ).rows[0].is_active,
    false,
  );
  assert.equal((await login(app, account.email)).status, 403);

  const allowed = await adoptCli(
    account.email,
    "--role",
    "EDITOR",
    "--reactivate",
  );
  assert.equal(allowed.code, 0);
  assert.equal(allowed.result.changed, true);
  assert.equal(allowed.result.error, undefined);
  assert.deepEqual(allowed.result.account.suspendedIn, ["primary"]);
  assert.equal(allowed.result.account.reactivated, true);
  assert.equal(allowed.result.account.isActive, true);
  assert.equal((await login(app, account.email)).status, 200);
});

test("--adopt-email: una cuenta desactivada en su organización no se reactiva sin --reactivate", async () => {
  const account = await createAccount(pool, {
    organizationId: retired,
    email: "suspendida-propia@retired.test",
    name: "Suspendida en la propia",
    role: "EDITOR",
    isActive: false,
  });
  const before = await accountRow(account.id);
  const plan = await adoptCli(account.email, "--dry-run");
  assert.equal(plan.code, 1);
  assert.deepEqual(plan.result.account.suspendedIn, ["own"]);
  assert.equal(plan.result.account.isActive, false);
  assert.equal(plan.result.account.reactivated, false);
  const refused = await adoptCli(account.email);
  assert.equal(refused.code, 1);
  assert.match(refused.result.error, /--reactivate/);
  assert.deepEqual(await accountRow(account.id), before, "nothing written");
  assert.notEqual((await login(app, account.email)).status, 200);

  const dry = await adoptCli(account.email, "--reactivate", "--dry-run");
  assert.equal(dry.code, 0);
  assert.equal(dry.result.account.reactivated, true);
  assert.deepEqual(await accountRow(account.id), before, "still a dry run");
  const allowed = await adoptCli(account.email, "--reactivate");
  assert.equal(allowed.code, 0);
  assert.equal(allowed.result.account.reactivated, true);
  assert.equal((await accountRow(account.id)).is_active, true);
});

test("--adopt-email sobre una cuenta que ya es de la principal: no ignora en silencio lo que se pide", async () => {
  const account = await createAccount(pool, {
    organizationId: electsun,
    email: "ya-principal@electsun.test",
    name: "Ya en la principal",
    role: "EDITOR",
  });
  const before = await accountRow(account.id);
  const same = await adoptCli(account.email);
  assert.equal(same.code, 0);
  assert.equal(same.result.changed, false);
  assert.equal(same.result.account.isActive, true);
  assert.deepEqual(same.result.account.suspendedIn, []);
  assert.equal((await adoptCli(account.email, "--role", "EDITOR")).code, 0);

  for (const [argv, option] of [
    [["--role", "ADMIN"], /--role/],
    [["--role", "LECTOR", "--dry-run"], /--role/],
    [["--require-password-change"], /--require-password-change/],
  ] as [string[], RegExp][]) {
    const different = await adoptCli(account.email, ...argv);
    assert.equal(different.code, 1, argv.join(" "));
    assert.equal(different.result.changed, false);
    assert.equal(different.result.account.role, "EDITOR");
    assert.match(different.result.error, option);
  }
  // Suspended by its ADMIN: the CLI says so and never gives the access back, not even with --reactivate.
  await pool.query("UPDATE users SET is_active=FALSE WHERE id=$1", [
    account.id,
  ]);
  const suspended = await adoptCli(account.email);
  assert.equal(suspended.code, 0);
  assert.equal(suspended.result.account.isActive, false);
  assert.deepEqual(suspended.result.account.suspendedIn, ["own"]);
  const reactivate = await adoptCli(account.email, "--reactivate");
  assert.equal(reactivate.code, 1);
  assert.match(reactivate.result.error, /--reactivate/);
  assert.deepEqual(await accountRow(account.id), {
    ...before,
    is_active: false,
  });
});

test("--adopt-email revoca los accesos de agente anteriores en la misma transacción", async () => {
  const mcpUrl = "https://mcp.example.test/mcp";
  const agentApp = asClient(
    createApp({
      pool,
      jwtSecret: secret,
      logging: false,
      agentAccess: { enabled: true, mcpUrl },
    }),
  );
  const account = await createAccount(pool, {
    organizationId: retired,
    email: "con-agente@retired.test",
    name: "Con agente",
    role: "EDITOR",
  });
  // A live connection from when a secondary membership gave it access to the primary, and another one to the retired.
  for (const [id, organizationId] of [
    ["grant-adopt-primary", electsun],
    ["grant-adopt-retired", retired],
  ]) {
    await pool.query(
      "INSERT INTO agent_grants(id,organization_id,user_id,kind,name,scope,resource) VALUES($1,$2,$3,'token','Agente','read',$4)",
      [id, organizationId, account.id, mcpUrl],
    );
    await pool.query(
      "INSERT INTO agent_tokens(token_hash,grant_id,kind,expires_at) VALUES($1,$2,'pat',clock_timestamp()+interval '30 days')",
      [createHash("sha256").update(id).digest("hex"), id],
    );
  }
  const dry = await adoptCli(account.email, "--role", "EDITOR", "--dry-run");
  assert.equal(dry.code, 0);
  const live = async () =>
    (
      await pool.query(
        "SELECT id FROM agent_grants WHERE user_id=$1 AND revoked_at IS NULL ORDER BY id",
        [account.id],
      )
    ).rows.map((row) => row.id);
  assert.equal((await live()).length, 2, "a dry run revokes nothing");
  assert.equal((await adoptCli(account.email, "--role", "EDITOR")).code, 0);

  const session = await login(agentApp, account.email);
  assert.equal(session.status, 200);
  const grants = await agentApp.request("/api/agent-access/grants", {
    headers: { Authorization: `Bearer ${session.body.token}` },
  });
  assert.equal(grants.status, 200);
  assert.deepEqual(
    ((await grants.json()) as any).grants,
    [],
    "the access list never shows a grant that no longer works",
  );
  assert.deepEqual(await live(), []);
  assert.equal(
    (
      await pool.query(
        "SELECT count(*)::int AS n FROM agent_tokens WHERE grant_id LIKE 'grant-adopt-%'",
      )
    ).rows[0].n,
    0,
  );
});

test("POST /api/users con un correo duplicado no pide una segunda conexión del pool", async () => {
  // One connection: asking for another while holding it would wait until the pool times out (500).
  const small = new pg.Pool({
    ...pool.options,
    password: "isolated-test-only",
    max: 1,
    connectionTimeoutMillis: 1500,
  });
  try {
    const smallApp = asClient(
      createApp({ pool: small, jwtSecret: secret, logging: false }),
    );
    const signIn = await login(smallApp, admin.email);
    assert.equal(signIn.status, 200);
    const response = await smallApp.request("/api/users", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${signIn.body.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: "Duplicada",
        email: editor.email,
        password: "isolated-password-2",
        role: "EDITOR",
      }),
    });
    assert.equal(response.status, 409);
    assert.equal(
      ((await response.json()) as any).code,
      ACCOUNT_ERROR_CODES.emailTaken,
    );
  } finally {
    await small.end();
  }
});
