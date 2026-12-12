import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import { createApp } from "../src/app.js";
import { migrateDatabase } from "../src/database/migrations.js";
import { LOGIN_RATE_LIMITS } from "../src/modules/auth.js";
import { asClient } from "./helpers/clientHeader.js";
import {
  createAccount,
  seedOrganization,
  type SeededAccount,
} from "./helpers/accounts.js";
import {
  startEphemeralPostgres,
  type EphemeralPostgres,
} from "./helpers/ephemeralPostgres.js";

const secret =
  "test-only-private-secret-never-used-outside-local-tests-0123456789";
let database: EphemeralPostgres;
let pool: pg.Pool;
let app: ReturnType<typeof createApp>;
let active: SeededAccount;
let suspended: SeededAccount;
let bystander: SeededAccount;

/** Socket address as the Node adapter exposes it (`c.env.incoming.socket`). */
const fromSocket = (remoteAddress: string) => ({
  incoming: { socket: { remoteAddress } },
});
async function signIn(
  email: string,
  password: string,
  socket = "198.51.100.1",
  headers: Record<string, string> = {},
  target = app,
) {
  const response = await target.request(
    "/api/auth/login",
    {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify({ email, password }),
    },
    fromSocket(socket),
  );
  return {
    status: response.status,
    retryAfter: response.headers.get("Retry-After"),
    body: (await response.json()) as any,
  };
}
const userRow = async (id: string) =>
  (
    await pool.query(
      "SELECT last_login_at, version, updated_at, auth_version FROM users WHERE id=$1",
      [id],
    )
  ).rows[0];

before(
  async () => {
    database = await startEphemeralPostgres("solarsim-auth-login");
    pool = database.pool;
    await migrateDatabase(pool);
    app = asClient(createApp({ pool, jwtSecret: secret, logging: false }));
    const organization = await seedOrganization(pool, {
      name: "Electsun",
      primary: true,
    });
    const account = (name: string, isActive = true) =>
      createAccount(pool, {
        organizationId: organization.id,
        email: `${name}@example.test`,
        name,
        role: "EDITOR",
        password: "right-password",
        isActive,
      });
    active = await account("login-active");
    suspended = await account("login-suspended", false);
    bystander = await account("login-bystander");
  },
  { timeout: 120000 },
);
after(async () => {
  await database?.stop();
});

test("a wrong password is the same 401 for an active, a suspended and an unknown account", async () => {
  const unknown = await signIn("nobody@example.test", "wrong-password");
  const wrongActive = await signIn(active.email, "wrong-password");
  const wrongSuspended = await signIn(suspended.email, "wrong-password");
  for (const outcome of [unknown, wrongActive, wrongSuspended]) {
    assert.equal(outcome.status, 401);
    assert.deepEqual(outcome.body, unknown.body);
  }
  assert.equal(unknown.body.code, "invalid_credentials");
  assert.equal(typeof unknown.body.error, "string");
});

test("only the right password on a suspended account says it is disabled", async () => {
  const outcome = await signIn(suspended.email, "right-password");
  assert.equal(outcome.status, 403);
  assert.equal(outcome.body.code, "account_disabled");
  // 2.17.1 clients show `error` as is.
  assert.match(outcome.body.error, /desactivada/);
  assert.equal(outcome.body.token, undefined);
  assert.equal((await userRow(suspended.id)).last_login_at, null);
});

test("a successful sign-in records last_login_at without touching version, updated_at or sessions", async () => {
  const before = await userRow(active.id);
  assert.equal(before.last_login_at, null);
  const started = Date.now();
  const outcome = await signIn(active.email, "right-password");
  assert.equal(outcome.status, 200);
  assert.equal(outcome.body.success, true);
  assert.equal(typeof outcome.body.token, "string");
  const afterLogin = await userRow(active.id);
  assert.ok(afterLogin.last_login_at instanceof Date);
  assert.ok(afterLogin.last_login_at.getTime() >= started - 5000);
  assert.equal(afterLogin.version, before.version);
  assert.equal(afterLogin.auth_version, before.auth_version);
  assert.equal(
    afterLogin.updated_at.getTime(),
    before.updated_at.getTime(),
    "updated_at is what clients read: signing in never changes it",
  );
});

test("failed sign-ins are limited per email, whatever the IP; other accounts are not affected", async () => {
  const victim = await createAccount(pool, {
    organizationId: active.organizationId,
    email: "login-victim@example.test",
    name: "Víctima",
    role: "EDITOR",
    password: "right-password",
  });
  for (let i = 0; i < LOGIN_RATE_LIMITS.perEmail.failures; i++)
    assert.equal(
      (await signIn(victim.email, "wrong-password", `203.0.113.${10 + i}`))
        .status,
      401,
    );
  // Even the right password waits: the attempt never reaches bcrypt.
  const limited = await signIn(victim.email, "right-password", "203.0.113.99");
  assert.equal(limited.status, 429);
  assert.equal(limited.body.code, "rate_limited");
  assert.equal(typeof limited.body.error, "string");
  const retryAfter = Number(limited.retryAfter);
  assert.ok(
    retryAfter >= 1 && retryAfter <= LOGIN_RATE_LIMITS.perEmail.windowMs / 1000,
  );
  assert.equal(
    (await signIn(bystander.email, "right-password", "203.0.113.10")).status,
    200,
  );
});

test("failed sign-ins are limited per IP; successful ones do not use the allowance", async () => {
  const ip = "192.0.2.20";
  const allowance = LOGIN_RATE_LIMITS.perIp.failures;
  for (let i = 0; i < allowance - 1; i++)
    assert.equal(
      (await signIn(`unknown-${i}@example.test`, "wrong-password", ip)).status,
      401,
    );
  for (let i = 0; i < 3; i++)
    assert.equal(
      (await signIn(bystander.email, "right-password", ip)).status,
      200,
    );
  assert.equal(
    (await signIn("unknown-last@example.test", "wrong-password", ip)).status,
    401,
  );
  const limited = await signIn(bystander.email, "right-password", ip);
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.retryAfter) >= 1);
  // Another address is not affected.
  assert.equal(
    (await signIn(bystander.email, "right-password", "192.0.2.21")).status,
    200,
  );
});

test("behind a trusted proxy the limit follows the client IP header; elsewhere the header is ignored", async () => {
  const proxied = asClient(
    createApp({
      pool,
      jwtSecret: secret,
      logging: false,
      clientIp: { trustedProxies: ["10.0.0.0/8"], header: "cf-connecting-ip" },
    }),
  );
  const via = (client: string, socket = "10.0.0.2") =>
    signIn(
      "missing@example.test",
      "wrong-password",
      socket,
      { "cf-connecting-ip": client },
      proxied,
    );
  for (let i = 0; i < LOGIN_RATE_LIMITS.perIp.failures; i++) {
    // Distinct emails so that only the per-IP allowance runs out.
    const outcome = await signIn(
      `proxied-${i}@example.test`,
      "wrong-password",
      "10.0.0.2",
      { "cf-connecting-ip": "203.0.113.7" },
      proxied,
    );
    assert.equal(outcome.status, 401);
  }
  assert.equal((await via("203.0.113.7")).status, 429);
  // Another client behind the same proxy has its own allowance.
  assert.equal((await via("203.0.113.8")).status, 401);
  // A socket that is not a trusted proxy cannot borrow someone else's address.
  assert.equal((await via("203.0.113.7", "192.0.2.50")).status, 401);
});

test("a concurrent burst of right passwords never leaves the IP or the email blocked", async () => {
  const burst = await createAccount(pool, {
    organizationId: active.organizationId,
    email: "login-burst@example.test",
    name: "Ráfaga",
    role: "EDITOR",
    password: "right-password",
  });
  const ip = "192.0.2.88";
  const outcomes = await Promise.all(
    Array.from({ length: 38 }, () => signIn(burst.email, "right-password", ip)),
  );
  assert.ok(outcomes.some((o) => o.status === 200));
  assert.ok(outcomes.every((o) => o.status === 200 || o.status === 429));
  // Afterwards nothing is held: neither this account nor another one from the same address waits.
  assert.equal((await signIn(burst.email, "right-password", ip)).status, 200);
  assert.equal(
    (await signIn(bystander.email, "right-password", ip)).status,
    200,
  );
});

test("rejected requests and server errors never use the allowance; oversized input is refused first", async () => {
  let broken = false;
  // Same pool, but the login lookup can fail as if the database were down.
  const flakyPool = Object.create(pool) as pg.Pool;
  (flakyPool as any).query = (...args: any[]) => {
    if (broken && String(args[0]).includes("FROM users WHERE email"))
      return Promise.reject(new Error("database unavailable"));
    return (pool.query as any)(...args);
  };
  const flaky = asClient(
    createApp({ pool: flakyPool, jwtSecret: secret, logging: false }),
  );
  const ip = "192.0.2.77";
  const attempt = (email: string, password: string, socket = ip) =>
    signIn(email, password, socket, {}, flaky);
  const target = await createAccount(pool, {
    organizationId: active.organizationId,
    email: "login-flaky@example.test",
    name: "Inestable",
    role: "EDITOR",
    password: "right-password",
  });

  // (1) An email locked elsewhere is refused before the IP allowance is touched.
  for (let i = 0; i < LOGIN_RATE_LIMITS.perEmail.failures; i++)
    assert.equal(
      (await attempt("login-locked@example.test", "x", `198.51.100.${50 + i}`))
        .status,
      401,
    );
  for (let i = 0; i < 40; i++)
    assert.equal((await attempt("login-locked@example.test", "x")).status, 429);
  // (2) A database failure is not a failed sign-in, for the IP nor for the email.
  broken = true;
  for (let i = 0; i < 40; i++)
    assert.equal((await attempt(target.email, "right-password")).status, 500);
  broken = false;
  // (3) An email longer than 254 characters is a 400 before any allowance is reserved.
  const long = `${"a".repeat(255 - "@example.test".length)}@example.test`;
  assert.equal(long.length, 255);
  for (let i = 0; i < 40; i++)
    assert.equal((await attempt(long, "x")).status, 400);
  // (4) The body of a sign-in is small.
  const huge = await flaky.request(
    "/api/auth/login",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: target.email,
        password: "p".repeat(20000),
      }),
    },
    fromSocket(ip),
  );
  assert.equal(huge.status, 413);

  // The email allowance of the target is whole...
  for (let i = 0; i < LOGIN_RATE_LIMITS.perEmail.failures; i++)
    assert.equal((await attempt(target.email, "wrong")).status, 401);
  assert.equal(
    (await attempt(target.email, "wrong", "198.51.100.99")).status,
    429,
  );
  // ...and so is the IP allowance: exactly its failures remain.
  const remaining =
    LOGIN_RATE_LIMITS.perIp.failures - LOGIN_RATE_LIMITS.perEmail.failures;
  for (let i = 0; i < remaining; i++)
    assert.equal(
      (await attempt(`flaky-unknown-${i}@example.test`, "x")).status,
      401,
    );
  assert.equal((await attempt("flaky-last@example.test", "x")).status, 429);
});
