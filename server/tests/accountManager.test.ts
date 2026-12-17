import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import { call as callApi, startApi, TEST_SECRET, type App, type RequestTarget, type TestApi } from "./helpers/api.js";
import jwt from "jsonwebtoken";
import { createApp } from "../src/app.js";
import { parseRefreshWindowDays, readConfig } from "../src/config.js";
import { ACCOUNT_ERROR_CODES, CLIENT_UPDATE_REQUIRED_BODY, validateAccountFields } from "../../shared/accounts.js";
import { createGrant, issueOAuthTokens, purgeExpired } from "../src/modules/agentAccess/tokens.js";
import { asClient } from "./helpers/clientHeader.js";
import {
  createAccount,
  login,
  provisionAccount,
  seedOrganization,
  TEST_PASSWORD,
  type SeededAccount,
} from "./helpers/accounts.js";

/**
 * Account manager of the single company (Solo Electsun): ADMIN-created accounts with a temporary password shown once,
 * CAS on `users.version`, the forced password change, `/api/me/profile`, `/api/bootstrap` and the reconnection codes.
 */
const secret = TEST_SECRET;
const mcpUrl = "https://mcp.example.test/mcp";
const electsun = "org-electsun-accounts-test";
const retired = "org-retired-accounts-test";
let api: TestApi;
let pool: pg.Pool;
let app: App;
let admin: { id: string; token: string };
let retiredAccount: SeededAccount;
const C = ACCOUNT_ERROR_CODES;

const call = (method: string, path: string, token?: string, body?: unknown, target: RequestTarget = app) =>
  callApi(target, method, path, token, body);
const row = async (id: string) =>
  (
    await pool.query(
      `SELECT version,auth_version,is_active,must_change_password,password_changed_at,last_seen_at,updated_at,
        role,name,email,phone,job_title FROM users WHERE id=$1`,
      [id],
    )
  ).rows[0];
let counter = 0;
const fresh = (role: string) =>
  provisionAccount(app, admin.token, { name: `Cuenta ${++counter}`, email: `cuenta-${counter}@electsun.test`, role });
const versionOf = async (id: string) => (await row(id)).version as number;
async function grantFor(token: string) {
  const created = await call("POST", "/api/agent-access/grants", token, {
    name: "Agente",
    scope: "read",
    expiresInDays: 30,
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  return created.body as { token: string; grant: { id: string } };
}
const grantRevoked = async (grantId: string) =>
  (await pool.query("SELECT revoked_at FROM agent_grants WHERE id=$1", [grantId])).rows[0].revoked_at !== null;

before(
  async () => {
    api = await startApi("solarsim-accounts", {
      migrations: 1,
      primaryFollows: false,
      app: { agentAccess: { enabled: true, mcpUrl } },
    });
    ({ pool, app } = api);
    await seedOrganization(pool, { id: electsun, name: "Electsun S.R.L.", primary: true });
    await seedOrganization(pool, { id: retired, name: "QA retirada" });
    await createAccount(pool, {
      organizationId: electsun,
      email: "admin@electsun.test",
      name: "Admin Electsun",
      role: "ADMIN",
    });
    retiredAccount = await createAccount(pool, {
      organizationId: retired,
      email: "qa@retired.test",
      name: "QA",
      role: "ADMIN",
    });
    const session = await login(app, "admin@electsun.test");
    assert.equal(session.status, 200);
    admin = { ...session.body.user, token: session.body.token };
  },
  { timeout: 90_000 },
);
after(() => api?.database.stop());

test("validateAccountFields normalizes and rejects out-of-rule fields", () => {
  assert.deepEqual(
    validateAccountFields({ name: "  Ana  ", email: " Ana@Electsun.TEST ", phone: " 809 555 0101 ", jobTitle: "" }),
    { ok: true, value: { name: "Ana", email: "ana@electsun.test", phone: "809 555 0101", jobTitle: null } },
  );
  assert.equal(validateAccountFields({ name: " " }).ok, false);
  assert.equal(validateAccountFields({ email: "sin-arroba" }).ok, false);
  assert.equal(validateAccountFields({ phone: "1".repeat(65) }).ok, false);
  assert.equal(validateAccountFields({ jobTitle: 7 }).ok, false);
  assert.equal(validateAccountFields({ name: "a\u0000b" }).ok, false);
});

test("POST /api/users generates the temporary password once, never logs it and lists the new fields", async () => {
  const logged: string[] = [];
  const original = { log: console.log, error: console.error };
  console.log = (...args: unknown[]) => logged.push(args.join(" "));
  console.error = (...args: unknown[]) => logged.push(args.join(" "));
  let created;
  try {
    const loggingApp = asClient(createApp({ pool, jwtSecret: secret, logging: true }));
    created = await call(
      "POST",
      "/api/users",
      admin.token,
      { name: "Ana Pérez", email: "Ana@Electsun.test", role: "EDITOR", phone: "809-555-0101", jobTitle: "Ventas" },
      loggingApp,
    );
  } finally {
    Object.assign(console, original);
  }
  assert.equal(created.status, 200, JSON.stringify(created.body));
  assert.equal(created.headers.get("Cache-Control"), "no-store");
  const temporary = created.body.temporaryPassword;
  assert.match(temporary, /^[A-Za-z0-9]{4}(-[A-Za-z0-9]{4}){3}$/);
  assert.ok(
    logged.every((line) => !line.includes(temporary)),
    "the temporary password never reaches the logs",
  );
  assert.equal(created.body.user.email, "ana@electsun.test");
  assert.equal(created.body.user.mustChangePassword, true);
  assert.equal(created.body.user.version, 1);
  assert.equal(created.body.user.phone, "809-555-0101");
  assert.equal(created.body.user.jobTitle, "Ventas");

  const listed = await call("GET", "/api/users", admin.token);
  assert.equal(listed.status, 200);
  const ana = listed.body.users.find((u: any) => u.email === "ana@electsun.test");
  for (const key of [
    "version",
    "mustChangePassword",
    "lastLoginAt",
    "lastSeenAt",
    "phone",
    "jobTitle",
    "passwordChangedAt",
    "status",
  ])
    assert.ok(key in ana, key);
  assert.equal(ana.status, "pending_first_access");
  assert.equal(ana.passwordChangedAt, null);
  assert.equal(ana.mustChangePassword, true);
  assert.equal(ana.lastLoginAt, null);
  assert.equal(ana.is_active, true, "2.17.1 still reads is_active");
  assert.ok(!JSON.stringify(listed.body).includes(temporary), "never listed again");
  assert.equal((await login(app, "ana@electsun.test", temporary)).status, 200, "the temporary password signs in");
});

test("POST /api/users rejects 2.17.1 bodies, taken and retired emails and non-ADMIN callers", async () => {
  const old = await call("POST", "/api/users", admin.token, {
    name: "Old",
    email: "old@electsun.test",
    password: "chosen-by-admin",
    role: "EDITOR",
  });
  assert.equal(old.status, 400);
  assert.deepEqual(old.body, CLIENT_UPDATE_REQUIRED_BODY);
  const retiredEmail = await call("POST", "/api/users", admin.token, {
    name: "Copia",
    email: retiredAccount.email.toUpperCase(),
    role: "EDITOR",
  });
  assert.equal(retiredEmail.status, 409);
  assert.equal(retiredEmail.body.code, C.emailInRetiredOrganization);
  assert.ok(retiredEmail.body.error);
  const taken = await call("POST", "/api/users", admin.token, {
    name: "Otra",
    email: "admin@electsun.test",
    role: "EDITOR",
  });
  assert.equal(taken.status, 409);
  assert.equal(taken.body.code, C.emailTaken);
  const invalid = await call("POST", "/api/users", admin.token, {
    name: "Mala",
    email: "mala@electsun.test",
    role: "ROOT",
  });
  assert.equal(invalid.status, 400);
  assert.equal(invalid.body.code, C.invalidAccountFields);
  const editor = await fresh("EDITOR");
  assert.equal(
    (await call("POST", "/api/users", editor.token, { name: "X", email: "x@electsun.test", role: "ADMIN" })).status,
    403,
  );
  // Retired data stays intact.
  assert.equal(
    (await pool.query("SELECT organization_id FROM users WHERE email=$1", [retiredAccount.email])).rows[0]
      .organization_id,
    retired,
  );
});

test("a temporary password blocks everything but /me, /refresh and /password, also for agent tokens", async () => {
  const editor = await fresh("EDITOR");
  const { token: agentToken } = await grantFor(editor.token);
  assert.equal((await call("GET", "/api/projects", agentToken)).status, 200);
  // The flag alone (no auth_version change) already blocks the session and its agent tokens.
  await pool.query("UPDATE users SET must_change_password=TRUE WHERE id=$1", [editor.id]);
  for (const [method, path] of [
    ["GET", "/api/projects"],
    ["GET", "/api/me/profile"],
    ["GET", "/api/bootstrap"],
    ["POST", "/api/sync/pull"],
  ]) {
    const blocked = await call(method, path, editor.token, method === "GET" ? undefined : {});
    assert.equal(blocked.status, 403, path);
    assert.equal(blocked.body.code, C.passwordChangeRequired, path);
    assert.ok(blocked.body.error);
  }
  const agent = await call("GET", "/api/projects", agentToken);
  assert.equal(agent.status, 403);
  assert.equal(agent.body.code, C.passwordChangeRequired);
  const me = await call("GET", "/api/auth/me", editor.token);
  assert.equal(me.status, 200);
  assert.equal(me.body.user.mustChangePassword, true);
  assert.equal(me.body.code, C.passwordChangeRequired);
  const refreshed = await call("POST", "/api/auth/refresh", editor.token, {});
  assert.equal(refreshed.status, 200);
  assert.equal(refreshed.body.code, C.passwordChangeRequired);
});

test("POST /api/auth/password: rules, new token, flag cleared and old tokens revoked", async () => {
  const created = await call("POST", "/api/users", admin.token, {
    name: "Beto",
    email: "beto@electsun.test",
    role: "LECTOR",
  });
  const temporary = created.body.temporaryPassword;
  const session = await login(app, "beto@electsun.test", temporary);
  const token = session.body.token;
  assert.equal(session.body.user.mustChangePassword, true);
  assert.equal(session.body.code, C.passwordChangeRequired, "sign-in answers like /me and /refresh");
  const missing = await call("POST", "/api/auth/password", token, { newPassword: "a-brand-new-password" });
  assert.equal(missing.status, 400);
  assert.equal(missing.body.code, C.currentPasswordRequired);
  const short = await call("POST", "/api/auth/password", token, { currentPassword: temporary, newPassword: "1234567" });
  assert.equal(short.status, 400);
  assert.equal(short.body.code, C.passwordTooShort);
  const same = await call("POST", "/api/auth/password", token, { currentPassword: temporary, newPassword: temporary });
  assert.equal(same.status, 400);
  assert.equal(same.body.code, C.passwordUnchanged);
  const wrong = await call("POST", "/api/auth/password", token, {
    currentPassword: "not-the-password",
    newPassword: "a-brand-new-password",
  });
  assert.equal(wrong.status, 400);
  assert.equal(wrong.body.code, C.wrongCurrentPassword);
  const before = await row(created.body.user.id);
  const changed = await call("POST", "/api/auth/password", token, {
    currentPassword: temporary,
    newPassword: "a-brand-new-password",
  });
  assert.equal(changed.status, 200, JSON.stringify(changed.body));
  assert.equal(changed.headers.get("Cache-Control"), "no-store");
  assert.equal(changed.body.user.mustChangePassword, false);
  const after = await row(created.body.user.id);
  assert.equal(after.must_change_password, false);
  assert.ok(after.password_changed_at);
  assert.equal(after.auth_version, before.auth_version + 1);
  assert.equal(after.version, before.version + 1);
  const stale = await call("GET", "/api/auth/me", token);
  assert.equal(stale.status, 401);
  assert.equal(stale.body.code, C.credentialsChanged);
  assert.equal((await call("GET", "/api/projects", changed.body.token)).status, 200);
  const own = await login(app, "beto@electsun.test", "a-brand-new-password");
  assert.equal(own.status, 200);
  assert.equal(own.body.user.mustChangePassword, false);
  assert.ok(!("code" in own.body), "no code without a pending change");
  assert.equal((await login(app, "beto@electsun.test", temporary)).status, 401);
});

test("POST /api/auth/password shares the sign-in limiter", async () => {
  const account = await fresh("EDITOR");
  let last;
  for (let attempt = 0; attempt < 9; attempt++)
    last = await call("POST", "/api/auth/password", account.token, {
      currentPassword: `wrong-${attempt}`,
      newPassword: "another-password-123",
    });
  assert.equal(last!.status, 429);
  assert.equal(last!.body.code, C.rateLimited);
  assert.ok(last!.headers.get("Retry-After"));
  // The email is locked for sign-in too.
  assert.equal((await login(app, account.email)).status, 429);
});

test("PATCH /api/users/:id: CAS, 2.17.1 bodies, fields, suspension and the last ADMIN", async () => {
  const target = await fresh("EDITOR");
  const noBase = await call("PATCH", `/api/users/${target.id}`, admin.token, { name: "Sin versión" });
  assert.equal(noBase.status, 400);
  assert.deepEqual(noBase.body, CLIENT_UPDATE_REQUIRED_BODY);
  assert.match(noBase.body.error, /Actualiza SolarSim/);
  const version = await versionOf(target.id);
  const withPassword = await call("PATCH", `/api/users/${target.id}`, admin.token, {
    baseVersion: version,
    password: "chosen-by-admin",
  });
  assert.equal(withPassword.status, 400);
  assert.equal(withPassword.body.code, C.clientUpdateRequired);

  const edited = await call("PATCH", `/api/users/${target.id}`, admin.token, {
    baseVersion: version,
    name: "Nombre nuevo",
    role: "VIEWER",
    email: "Nuevo@Electsun.test",
    phone: "809 000 0000",
    jobTitle: "Instalador",
  });
  assert.equal(edited.status, 200, JSON.stringify(edited.body));
  assert.equal(edited.body.user.version, version + 1);
  assert.equal(edited.body.user.role, "LECTOR");
  assert.equal(edited.body.user.email, "nuevo@electsun.test");
  assert.equal(edited.body.user.jobTitle, "Instalador");
  const stored = await row(target.id);
  assert.equal(stored.auth_version, 1, "editing fields keeps the sessions");
  assert.equal(
    (await call("GET", "/api/auth/me", target.token)).status,
    200,
    "a role or email change keeps the session",
  );

  const conflict = await call("PATCH", `/api/users/${target.id}`, admin.token, { baseVersion: version, name: "Tarde" });
  assert.equal(conflict.status, 409);
  assert.equal(conflict.body.code, C.versionConflict);
  assert.equal(conflict.body.current.version, version + 1);
  assert.equal(conflict.body.current.name, "Nombre nuevo");

  const takenEmail = await call("PATCH", `/api/users/${target.id}`, admin.token, {
    baseVersion: version + 1,
    email: retiredAccount.email,
  });
  assert.equal(takenEmail.status, 409);
  assert.equal(takenEmail.body.code, C.emailInRetiredOrganization);

  const { grant } = await grantFor((await call("GET", "/api/auth/me", target.token)).body.token);
  const suspended = await call("PATCH", `/api/users/${target.id}`, admin.token, {
    baseVersion: version + 1,
    isActive: false,
  });
  assert.equal(suspended.status, 200);
  assert.equal(suspended.body.user.isActive, false);
  assert.equal((await row(target.id)).auth_version, 2);
  assert.equal(await grantRevoked(grant.id), true, "agent grants revoked");
  const disabled = await call("GET", "/api/auth/me", target.token);
  assert.equal(disabled.status, 403);
  assert.equal(disabled.body.code, C.accountDisabled);
  const disabledRefresh = await call("POST", "/api/auth/refresh", target.token, {});
  assert.equal(disabledRefresh.status, 403);
  assert.equal(disabledRefresh.body.code, C.accountDisabled);
  const reactivated = await call("PATCH", `/api/users/${target.id}`, admin.token, {
    baseVersion: version + 2,
    isActive: true,
  });
  assert.equal(reactivated.status, 200);
  const old = await call("GET", "/api/auth/me", target.token);
  assert.equal(old.status, 401, "suspension revoked the old token for good");
  assert.equal(old.body.code, C.credentialsChanged);

  const self = await call("PATCH", `/api/users/${admin.id}`, admin.token, {
    baseVersion: await versionOf(admin.id),
    isActive: false,
  });
  assert.equal(self.status, 400);
  assert.equal(self.body.code, C.selfSuspendForbidden);
  const lastAdmin = await call("PATCH", `/api/users/${admin.id}`, admin.token, {
    baseVersion: await versionOf(admin.id),
    role: "EDITOR",
  });
  assert.equal(lastAdmin.status, 409);
  assert.equal(lastAdmin.body.code, C.lastAdmin);
  assert.equal(
    (await call("PATCH", `/api/users/${retiredAccount.id}`, admin.token, { baseVersion: 1, name: "Ajena" })).status,
    404,
    "accounts of a retired organization are not editable",
  );
});

test("module permissions: CATALOGO, exceptions with CAS, invalid ones refused, a new role starts over", async () => {
  const overridesOf = async (id: string) =>
    (await pool.query("SELECT module_permissions FROM users WHERE id=$1", [id])).rows[0].module_permissions;
  // Created as CATALOGO with an exception: entries equal to the role's default are dropped.
  const created = await call("POST", "/api/users", admin.token, {
    name: "Catálogo",
    email: "catalogo@electsun.test",
    role: "CATALOGO",
    permissionOverrides: { catalog: "edit", tariffs: "view" },
  });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  assert.equal(created.body.user.role, "CATALOGO");
  assert.deepEqual(created.body.user.permissionOverrides, { tariffs: "view" });
  assert.deepEqual(created.body.user.permissions, {
    proposals: "none",
    quotations: "none",
    clients: "none",
    catalog: "edit",
    tariffs: "view",
  });
  assert.deepEqual(await overridesOf(created.body.user.id), { tariffs: "view" });
  const invalidCreate = await call("POST", "/api/users", admin.token, {
    name: "Mal",
    email: "mal@electsun.test",
    role: "EDITOR",
    permissionOverrides: { catalog: "none" },
  });
  assert.equal(invalidCreate.status, 400);
  assert.equal(invalidCreate.body.code, C.invalidAccountFields);
  assert.match(invalidCreate.body.error, /necesita al menos «Ver» en Catálogo/);

  const target = await fresh("EDITOR");
  const version = await versionOf(target.id);
  const authVersion = (await row(target.id)).auth_version;
  for (const [permissionOverrides, pattern] of [
    [{ proposals: "admin" }, /Nivel inválido para Propuestas/],
    [{ invoices: "view" }, /Módulo desconocido/],
    [["view"], /deben ser un objeto/],
    [{ tariffs: "none" }, /necesita al menos «Ver» en Tarifas/],
  ] as const) {
    const refused = await call("PATCH", `/api/users/${target.id}`, admin.token, {
      baseVersion: version,
      permissionOverrides,
    });
    assert.equal(refused.status, 400, JSON.stringify(permissionOverrides));
    assert.equal(refused.body.code, C.invalidAccountFields);
    assert.match(refused.body.error, pattern);
  }
  assert.equal(await versionOf(target.id), version, "a refused change writes nothing");
  const set = await call("PATCH", `/api/users/${target.id}`, admin.token, {
    baseVersion: version,
    permissionOverrides: { clients: "view", quotations: "none", proposals: "edit" },
  });
  assert.equal(set.status, 200, JSON.stringify(set.body));
  assert.equal(set.body.user.version, version + 1, "the exceptions raise users.version");
  assert.deepEqual(set.body.user.permissionOverrides, { clients: "view", quotations: "none" });
  assert.equal(set.body.user.permissions.quotations, "none");
  assert.equal((await row(target.id)).auth_version, authVersion, "no one is signed out for it");
  assert.equal((await call("GET", "/api/auth/me", target.token)).body.user.permissions.quotations, "none");
  // CAS: an edit from the old version is a conflict with the current account.
  const stale = await call("PATCH", `/api/users/${target.id}`, admin.token, {
    baseVersion: version,
    permissionOverrides: {},
  });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.code, C.versionConflict);
  assert.deepEqual(stale.body.current.permissionOverrides, { clients: "view", quotations: "none" });
  // Without the key they are kept, also when the same role is sent again.
  const kept = await call("PATCH", `/api/users/${target.id}`, admin.token, {
    baseVersion: version + 1,
    jobTitle: "Ventas",
    role: "EDITOR",
  });
  assert.equal(kept.status, 200, JSON.stringify(kept.body));
  assert.deepEqual(kept.body.user.permissionOverrides, { clients: "view", quotations: "none" });
  // A new role starts from its own defaults…
  const demoted = await call("PATCH", `/api/users/${target.id}`, admin.token, {
    baseVersion: version + 2,
    role: "LECTOR",
  });
  assert.equal(demoted.status, 200, JSON.stringify(demoted.body));
  assert.deepEqual(demoted.body.user.permissionOverrides, {});
  assert.deepEqual(await overridesOf(target.id), {});
  // …unless the same request sets them, validated against the new role.
  const promoted = await call("PATCH", `/api/users/${target.id}`, admin.token, {
    baseVersion: version + 3,
    role: "CATALOGO",
    permissionOverrides: { proposals: "view" },
  });
  assert.equal(promoted.status, 200, JSON.stringify(promoted.body));
  assert.equal(promoted.body.user.role, "CATALOGO");
  assert.deepEqual(promoted.body.user.permissionOverrides, { proposals: "view" });
  const adminExceptions = await call("PATCH", `/api/users/${target.id}`, admin.token, {
    baseVersion: version + 4,
    role: "ADMIN",
    permissionOverrides: { clients: "view" },
  });
  assert.equal(adminExceptions.status, 400);
  assert.match(adminExceptions.body.error, /administrador siempre tiene acceso completo/);
  // A non-ADMIN never sets them.
  const notAdmin = await call("PATCH", `/api/users/${target.id}`, target.token, {
    baseVersion: version + 4,
    permissionOverrides: {},
  });
  assert.equal(notAdmin.status, 403);
});

test("an ADMIN may demote themself only while another active ADMIN remains", async () => {
  const second = await fresh("ADMIN");
  const demoted = await call("PATCH", `/api/users/${second.id}`, second.token, {
    baseVersion: await versionOf(second.id),
    role: "EDITOR",
  });
  assert.equal(demoted.status, 200, JSON.stringify(demoted.body));
  assert.equal(demoted.body.user.role, "EDITOR");
  assert.equal((await call("GET", "/api/users", second.token)).status, 403, "permissions come from the database");
});

test("POST /api/users/:id/reset-password: CAS, temporary password once, sessions and agents revoked", async () => {
  const target = await fresh("EDITOR");
  const { grant } = await grantFor(target.token);
  const self = await call("POST", `/api/users/${admin.id}/reset-password`, admin.token, {
    baseVersion: await versionOf(admin.id),
  });
  assert.equal(self.status, 400);
  assert.equal(self.body.code, C.selfResetForbidden);
  const noBase = await call("POST", `/api/users/${target.id}/reset-password`, admin.token, {});
  assert.equal(noBase.status, 400);
  assert.equal(noBase.body.code, C.clientUpdateRequired);
  const version = await versionOf(target.id);
  const stale = await call("POST", `/api/users/${target.id}/reset-password`, admin.token, { baseVersion: version - 1 });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.code, C.versionConflict);
  assert.equal(stale.body.current.version, version);
  const before = await row(target.id);
  const reset = await call("POST", `/api/users/${target.id}/reset-password`, admin.token, { baseVersion: version });
  assert.equal(reset.status, 200, JSON.stringify(reset.body));
  assert.equal(reset.headers.get("Cache-Control"), "no-store");
  assert.equal(reset.body.user.mustChangePassword, true);
  assert.equal(reset.body.user.version, version + 1);
  const after = await row(target.id);
  assert.equal(after.auth_version, before.auth_version + 1);
  assert.equal(after.must_change_password, true);
  assert.equal(await grantRevoked(grant.id), true);
  const old = await call("GET", "/api/auth/me", target.token);
  assert.equal(old.status, 401);
  assert.equal(old.body.code, C.credentialsChanged);
  assert.equal((await login(app, target.email)).status, 401);
  const withTemporary = await login(app, target.email, reset.body.temporaryPassword);
  assert.equal(withTemporary.status, 200);
  assert.equal(withTemporary.body.user.mustChangePassword, true);
});

test("the server computes the team status: first access, reset, active and suspended", async () => {
  const listed = async (id: string) =>
    (await call("GET", "/api/users", admin.token)).body.users.find((u: any) => u.id === id);
  const reset = async (id: string) => {
    const response = await call("POST", `/api/users/${id}/reset-password`, admin.token, {
      baseVersion: await versionOf(id),
    });
    assert.equal(response.status, 200, JSON.stringify(response.body));
    return response.body;
  };
  const created = await call("POST", "/api/users", admin.token, {
    name: "Estado",
    email: "estado@electsun.test",
    role: "EDITOR",
  });
  const id = created.body.user.id;
  assert.equal(created.body.user.status, "pending_first_access");
  // Signing in with the temporary password, or resetting it before any change, is still the first access.
  await login(app, "estado@electsun.test", created.body.temporaryPassword);
  assert.equal((await listed(id)).status, "pending_first_access");
  const again = await reset(id);
  assert.equal(again.user.status, "pending_first_access");
  assert.equal(again.user.passwordChangedAt, null);

  const session = await login(app, "estado@electsun.test", again.temporaryPassword);
  const changed = await call("POST", "/api/auth/password", session.body.token, {
    currentPassword: again.temporaryPassword,
    newPassword: "a-brand-new-password",
  });
  assert.equal(changed.status, 200);
  const active = await listed(id);
  assert.equal(active.status, "active");
  assert.ok(Date.parse(active.passwordChangedAt));

  const afterReset = await reset(id);
  assert.equal(afterReset.user.status, "password_reset_pending");
  assert.equal(
    afterReset.user.passwordChangedAt,
    active.passwordChangedAt,
    "a reset is not a change made by the person",
  );

  // An account older than migration 016 has no password_changed_at, but it already had its own password.
  const legacy = await createAccount(pool, {
    organizationId: electsun,
    email: "antigua@electsun.test",
    name: "Cuenta antigua",
    role: "LECTOR",
  });
  assert.equal((await listed(legacy.id)).status, "active");
  const legacyReset = await reset(legacy.id);
  assert.equal(legacyReset.user.status, "password_reset_pending");
  assert.equal(
    legacyReset.user.passwordChangedAt,
    legacyReset.user.createdAt,
    "known since the account was created, never the reset date",
  );
  assert.equal((await reset(legacy.id)).user.status, "password_reset_pending");

  // Removing access is suspending: still listed, and it can be reactivated with what was pending.
  const removed = await call(
    "DELETE",
    `/api/users/${legacy.id}?baseVersion=${await versionOf(legacy.id)}`,
    admin.token,
  );
  assert.equal(removed.status, 200);
  assert.equal((await listed(legacy.id)).status, "suspended");
  const reactivated = await call("PATCH", `/api/users/${legacy.id}`, admin.token, {
    baseVersion: await versionOf(legacy.id),
    isActive: true,
  });
  assert.equal(reactivated.status, 200);
  assert.equal(reactivated.body.user.status, "password_reset_pending");
});

test("DELETE /api/users/:id deactivates with CAS and never the caller", async () => {
  const target = await fresh("EDITOR");
  const noBase = await call("DELETE", `/api/users/${target.id}`, admin.token);
  assert.equal(noBase.status, 400);
  assert.equal(noBase.body.code, C.clientUpdateRequired);
  const version = await versionOf(target.id);
  assert.equal((await call("DELETE", `/api/users/${target.id}?baseVersion=${version + 5}`, admin.token)).status, 409);
  const self = await call("DELETE", `/api/users/${admin.id}?baseVersion=${await versionOf(admin.id)}`, admin.token);
  assert.equal(self.status, 400);
  assert.equal(self.body.code, C.selfSuspendForbidden);
  const removed = await call("DELETE", `/api/users/${target.id}?baseVersion=${version}`, admin.token);
  assert.equal(removed.status, 200);
  assert.equal(removed.body.deletedId, target.id);
  const stored = await row(target.id);
  assert.equal(stored.is_active, false);
  assert.equal(stored.version, version + 1);
  assert.equal((await call("GET", "/api/auth/me", target.token)).body.code, C.accountDisabled);
});

test("GET/PATCH /api/me/profile edits only the caller's own fields with CAS", async () => {
  const reader = await fresh("LECTOR");
  const profile = await call("GET", "/api/me/profile", reader.token);
  assert.equal(profile.status, 200);
  assert.equal(profile.body.profile.id, reader.id);
  assert.equal(profile.body.profile.mustChangePassword, false);
  assert.ok(profile.body.profile.passwordChangedAt);
  const version = profile.body.profile.version;
  const noBase = await call("PATCH", "/api/me/profile", reader.token, { name: "Sin base" });
  assert.equal(noBase.status, 400);
  const patched = await call("PATCH", "/api/me/profile", reader.token, {
    baseVersion: version,
    name: "Lectora",
    phone: "809 111 2222",
    jobTitle: "Diseño",
    role: "ADMIN",
    email: "otro@electsun.test",
  });
  assert.equal(patched.status, 200, JSON.stringify(patched.body));
  assert.equal(patched.body.profile.version, version + 1);
  assert.equal(patched.body.profile.name, "Lectora");
  assert.equal(patched.body.profile.role, "LECTOR", "role is not editable here");
  assert.equal(patched.body.profile.email, reader.email);
  const conflict = await call("PATCH", "/api/me/profile", reader.token, { baseVersion: version, jobTitle: "Tarde" });
  assert.equal(conflict.status, 409);
  assert.equal(conflict.body.code, C.versionConflict);
  assert.equal(conflict.body.current.jobTitle, "Diseño");
  const invalid = await call("PATCH", "/api/me/profile", reader.token, { baseVersion: version + 1, name: " " });
  assert.equal(invalid.status, 400);
  assert.equal(invalid.body.code, C.invalidAccountFields);
});

test("last_seen_at is written at most every 5 minutes and never touches version or updated_at", async () => {
  const account = await fresh("EDITOR");
  await pool.query("UPDATE users SET last_seen_at=NULL WHERE id=$1", [account.id]);
  const before = await row(account.id);
  assert.equal((await call("GET", "/api/auth/me", account.token)).status, 200);
  const first = await row(account.id);
  assert.ok(first.last_seen_at);
  assert.equal(first.version, before.version);
  assert.deepEqual(first.updated_at, before.updated_at);
  await call("GET", "/api/auth/me", account.token);
  await call("POST", "/api/auth/refresh", account.token, {});
  assert.deepEqual((await row(account.id)).last_seen_at, first.last_seen_at);
  for (const touch of [
    () => call("POST", "/api/auth/refresh", account.token, {}),
    () => call("POST", "/api/sync/pull", account.token, {}),
  ]) {
    await pool.query("UPDATE users SET last_seen_at=clock_timestamp()-interval '6 minutes' WHERE id=$1", [account.id]);
    const stale = (await row(account.id)).last_seen_at;
    assert.equal((await touch()).status, 200);
    const now = await row(account.id);
    assert.ok(now.last_seen_at > stale);
    assert.equal(now.version, before.version);
    assert.deepEqual(now.updated_at, before.updated_at);
  }
});

test("the pull reports activity on its own connection: a pool with a single connection still records last_seen_at", async () => {
  const account = await fresh("EDITOR");
  await pool.query("UPDATE users SET last_seen_at=NULL WHERE id=$1", [account.id]);
  // One connection only: asking the pool for a second one while the pull still holds its own would wait until it times out.
  const single = new pg.Pool({
    ...pool.options,
    // `options` never carries the password of the throwaway container.
    password: "isolated-test-only",
    max: 1,
    connectionTimeoutMillis: 1500,
  });
  const original = console.error;
  console.error = () => {};
  try {
    const narrow = asClient(createApp({ pool: single, jwtSecret: secret, logging: false }));
    const pulled = await call("POST", "/api/sync/pull", account.token, {}, narrow);
    assert.equal(pulled.status, 200, JSON.stringify(pulled.body));
    assert.ok((await row(account.id)).last_seen_at);
  } finally {
    console.error = original;
    await single.end();
  }
});

test("GET /api/bootstrap returns everything a new installation needs, never to agents", async () => {
  const editor = await fresh("EDITOR");
  const boot = await call("GET", "/api/bootstrap", editor.token);
  assert.equal(boot.status, 200, JSON.stringify(boot.body));
  assert.equal(boot.body.user.id, editor.id);
  assert.equal(boot.body.user.mustChangePassword, false);
  assert.deepEqual(boot.body.organization, { id: electsun, name: "Electsun S.R.L." });
  const company = await call("GET", "/api/organization/profile", editor.token);
  assert.deepEqual(
    boot.body.companyProfile,
    { version: company.body.version, profile: company.body.profile },
    "same shape as GET /api/organization/profile",
  );
  assert.equal(boot.body.companyProfile.profile.name, "Electsun S.R.L.");
  assert.ok(!("profile" in boot.body));
  const own = await call("GET", "/api/me/profile", editor.token);
  assert.deepEqual(boot.body.account, own.body.profile);
  assert.equal(typeof boot.body.account.version, "number");
  assert.equal(typeof boot.body.featurePolicy.version, "number");
  assert.equal(typeof boot.body.featurePolicy.settings, "object");
  assert.equal(boot.body.aiKeys.status.organizationId, electsun);
  assert.equal(boot.body.aiKeys.status.providers.gemini.configured, false);
  assert.equal(boot.body.minClientVersion, "2.7.1");
  assert.match(boot.body.apiVersion, /^\d+\.\d+\.\d+/);
  assert.ok(Math.abs(Date.parse(boot.body.serverTime) - Date.now()) < 60_000);
  assert.equal(boot.headers.get("Cache-Control"), "no-store");
  const { token: agentToken } = await grantFor(editor.token);
  const agent = await call("GET", "/api/bootstrap", agentToken);
  assert.equal(agent.status, 403);
  assert.equal(agent.body.code, "agent_route_forbidden");
  assert.equal((await call("GET", "/api/bootstrap")).status, 401);
});

test("REFRESH_WINDOW_DAYS bounds /api/auth/refresh and an invalid value stops startup", async () => {
  assert.equal(parseRefreshWindowDays(undefined), 30);
  assert.equal(parseRefreshWindowDays("7"), 7);
  for (const bad of ["0", "-1", "1.5", "abc", "366"])
    assert.throws(() => parseRefreshWindowDays(bad), /REFRESH_WINDOW_DAYS/);
  assert.throws(
    () => readConfig({ JWT_SECRET: secret, DB_PASSWORD: "isolated-test-only", REFRESH_WINDOW_DAYS: "nope" }),
    /REFRESH_WINDOW_DAYS/,
  );
  assert.equal(readConfig({ JWT_SECRET: secret, DB_PASSWORD: "isolated-test-only" }).refreshWindowDays, 30);
  const account = await fresh("EDITOR");
  const context = (await call("GET", "/api/auth/me", account.token)).body.user;
  const now = Math.floor(Date.now() / 1000);
  const expired = jwt.sign({ ...context, iat: now - 10 * 86400, exp: now - 3 * 86400 }, secret, { algorithm: "HS256" });
  const shortWindow = asClient(createApp({ pool, jwtSecret: secret, logging: false, refreshWindowDays: 7 }));
  for (const [method, path] of [
    ["POST", "/api/auth/refresh"],
    ["GET", "/api/auth/me"],
  ]) {
    const late = await call(method, path, expired, method === "POST" ? {} : undefined, shortWindow);
    assert.equal(late.status, 401, path);
    assert.equal(late.body.code, C.sessionExpired, path);
  }
  const renewable = await call("GET", "/api/auth/me", expired);
  assert.equal(renewable.status, 401);
  assert.equal(renewable.body.code, undefined, "within the window the client can still refresh");
  const forged = jwt.sign({ ...context, iat: now - 10 * 86400, exp: now - 3 * 86400 }, `${secret}-other`, {
    algorithm: "HS256",
  });
  const unsigned = await call("POST", "/api/auth/refresh", forged, {}, shortWindow);
  assert.equal(unsigned.status, 401);
  assert.equal(unsigned.body.code, undefined, "only a valid signature expires");
  assert.equal((await call("POST", "/api/auth/refresh", expired, {})).status, 200, "the default window is 30 days");
});

test("REFRESH_WINDOW_DAYS shorter than the token life: an old but unexpired session is not renewed", async () => {
  const account = await fresh("EDITOR");
  const context = (await call("GET", "/api/auth/me", account.token)).body.user;
  const now = Math.floor(Date.now() / 1000);
  const signedAt = (daysAgo: number) =>
    jwt.sign({ ...context, iat: now - daysAgo * 86400, exp: now + (7 - daysAgo) * 86400 }, secret, {
      algorithm: "HS256",
    });
  const oneDay = asClient(createApp({ pool, jwtSecret: secret, logging: false, refreshWindowDays: 1 }));
  const renewals: [string, string, unknown?][] = [
    ["GET", "/api/auth/me"],
    ["POST", "/api/auth/refresh", {}],
    // Also issues a new token (2.17.1): it must not be a way around the window.
    ["POST", "/api/auth/switch-organization", { organizationId: context.organizationId }],
  ];
  for (const [method, path, body] of renewals) {
    // Issued in the future (server clock set back after issuing): beyond a small skew it renews nothing.
    for (const target of [oneDay, app]) {
      const future = await call(method, path, signedAt(-3), body, target);
      assert.equal(future.status, 401, `${path}: iat in the future`);
      assert.equal(future.body.token, undefined, path);
    }
    const skewed = jwt.sign({ ...context, iat: now + 30, exp: now + 3600 }, secret, { algorithm: "HS256" });
    assert.equal(
      (await call(method, path, skewed, body, oneDay)).status,
      200,
      `${path}: a few seconds of clock skew are tolerated`,
    );
    const late = await call(method, path, signedAt(2), body, oneDay);
    assert.equal(late.status, 401, path);
    assert.equal(late.body.token, undefined, path);
    assert.equal(late.headers.get("X-Renewed-Token"), null, path);
    if (!path.endsWith("switch-organization")) assert.equal(late.body.code, C.sessionExpired, path);
    // Within the window, and with the default one (30 days, longer than any token), nothing changes.
    for (const [token, target] of [
      [signedAt(0.5), oneDay],
      [signedAt(6.5), app],
    ] as const) {
      const renewed = await call(method, path, token, body, target);
      assert.equal(renewed.status, 200, path);
      assert.equal(typeof renewed.body.token, "string", path);
    }
  }
  assert.equal(
    (await call("GET", "/api/organization/profile", signedAt(2), undefined, oneDay)).status,
    200,
    "the window only limits renewing: access lasts what the token says",
  );
});

/** Waits until `count` backends of this database are blocked on a lock. */
async function waitForBlocked(count: number) {
  const deadline = Date.now() + 15_000;
  for (;;) {
    const blocked = (
      await pool.query(
        "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname=current_database() AND cardinality(pg_blocking_pids(pid))>0",
      )
    ).rows[0].n;
    if (blocked >= count) return;
    assert.ok(Date.now() < deadline, `${blocked} of ${count} blocked`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

test("revoking an account while its agent renews its token never deadlocks and always wins", async () => {
  const resource = mcpUrl;
  const oauthApp = asClient(
    createApp({
      pool,
      jwtSecret: secret,
      logging: false,
      agentAccess: { enabled: true, mcpUrl, oauth: { issuer: "https://api.example.test" } },
    }),
  );
  const clientId = "client-deadlock-test";
  await pool.query("INSERT INTO oauth_clients(client_id,client_name,redirect_uris) VALUES($1,'Agente','[]'::jsonb)", [
    clientId,
  ]);
  const actions: {
    name: string;
    suspends: boolean;
    run: (account: any, version: number) => ReturnType<typeof call>;
  }[] = [
    {
      name: "suspend",
      suspends: true,
      run: (account, baseVersion) =>
        call("PATCH", `/api/users/${account.id}`, admin.token, { baseVersion, isActive: false }, oauthApp),
    },
    {
      name: "remove",
      suspends: true,
      run: (account, baseVersion) =>
        call("DELETE", `/api/users/${account.id}?baseVersion=${baseVersion}`, admin.token, undefined, oauthApp),
    },
    {
      name: "reset",
      suspends: false,
      run: (account, baseVersion) =>
        call("POST", `/api/users/${account.id}/reset-password`, admin.token, { baseVersion }, oauthApp),
    },
    {
      name: "own password",
      suspends: false,
      run: (account) =>
        call(
          "POST",
          "/api/auth/password",
          account.token,
          { currentPassword: TEST_PASSWORD, newPassword: `${TEST_PASSWORD}-nueva` },
          oauthApp,
        ),
    },
  ];
  for (const action of actions)
    for (const revocationFirst of [true, false]) {
      const label = `${action.name}, ${revocationFirst ? "revocation" : "renewal"} first`;
      const account = await fresh("EDITOR");
      const before = await row(account.id);
      const grantId = await createGrant(pool, {
        user: { ...account, authVersion: before.auth_version },
        kind: "oauth",
        name: "Agente",
        scope: "read",
        resource,
        clientId,
      });
      const tokens = await issueOAuthTokens(pool, grantId);
      const renew = async () => {
        const response = await oauthApp.request("/oauth/token", {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            grant_type: "refresh_token",
            refresh_token: tokens.refresh,
            client_id: clientId,
          }).toString(),
        });
        return { status: response.status, body: (await response.json()) as any };
      };
      const revoke = () => action.run(account, before.version);
      // Both requests queue behind this lock in a known order: the interleaving that deadlocked is not left to luck.
      const blocker = await pool.connect();
      let revoked!: Awaited<ReturnType<typeof revoke>>;
      let renewed!: Awaited<ReturnType<typeof renew>>;
      const pending: Promise<unknown>[] = [];
      try {
        await blocker.query("BEGIN");
        await blocker.query("SELECT 1 FROM agent_grants WHERE id=$1 FOR UPDATE", [grantId]);
        const first = revocationFirst ? revoke() : renew();
        pending.push(first);
        await waitForBlocked(1);
        const second = revocationFirst ? renew() : revoke();
        pending.push(second);
        await waitForBlocked(2);
        await blocker.query("COMMIT");
        const [a, b] = await Promise.all([first, second]);
        [revoked, renewed] = (revocationFirst ? [a, b] : [b, a]) as [typeof revoked, typeof renewed];
      } catch (error) {
        // Never hand the pool a connection with the lock still held: release it and let both requests settle.
        await blocker.query("ROLLBACK").catch(() => {});
        await Promise.allSettled(pending);
        throw error;
      } finally {
        blocker.release();
      }
      assert.equal(revoked.status, 200, label);
      assert.equal(renewed.status, revocationFirst ? 400 : 200, label);
      if (revocationFirst) assert.equal(renewed.body.error, "invalid_grant", label);
      const after = await row(account.id);
      assert.equal(after.is_active, !action.suspends, label);
      assert.equal(after.auth_version, before.auth_version + 1, label);
      assert.equal(await grantRevoked(grantId), true, label);
      assert.equal(
        (await pool.query("SELECT count(*)::int AS n FROM agent_tokens WHERE grant_id=$1", [grantId])).rows[0].n,
        0,
        `${label}: no token survives, not even the one just renewed`,
      );
    }
});

test("purging expired tokens never waits for rows another transaction holds", async () => {
  const account = await fresh("EDITOR");
  const { grant } = await grantFor(account.token);
  for (const hash of ["a", "b"])
    await pool.query(
      "INSERT INTO agent_tokens(token_hash,grant_id,kind,expires_at) VALUES(repeat($1,64),$2,'access',clock_timestamp()-interval '3 days')",
      [hash, grant.id],
    );
  const holder = await pool.connect();
  const purger = await pool.connect();
  try {
    await holder.query("BEGIN");
    await holder.query("SELECT 1 FROM agent_tokens WHERE token_hash=repeat('a',64) FOR UPDATE");
    await purger.query("SET lock_timeout='1s'");
    await purgeExpired(purger);
    assert.deepEqual(
      (
        await pool.query("SELECT left(token_hash,1) AS h FROM agent_tokens WHERE grant_id=$1 AND kind='access'", [
          grant.id,
        ])
      ).rows,
      [{ h: "a" }],
      "the held one waits for the next purge",
    );
  } finally {
    await holder.query("ROLLBACK");
    holder.release();
    await purger.query("RESET lock_timeout");
    purger.release();
  }
  await purgeExpired(pool);
  assert.equal(
    (await pool.query("SELECT count(*)::int AS n FROM agent_tokens WHERE token_hash=repeat('a',64)")).rows[0].n,
    0,
  );
});

test("concurrent edits of one account: exactly one wins the CAS", async () => {
  const target = await fresh("EDITOR");
  const version = await versionOf(target.id);
  const results = await Promise.all(
    ["Primero", "Segundo"].map((name) =>
      call("PATCH", `/api/users/${target.id}`, admin.token, { baseVersion: version, name }),
    ),
  );
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
  assert.equal(await versionOf(target.id), version + 1);
  assert.equal(TEST_PASSWORD.length >= 8, true);
});
