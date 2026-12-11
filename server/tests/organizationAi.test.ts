import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingMessage } from "node:http";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { serve } from "@hono/node-server";
import pg from "pg";
import { createApp } from "../src/app.js";
import { primaryFollowsRequest } from "./helpers/primaryOrganization.js";
import { createAiKeyVault } from "../src/aiKeyVault.js";
import { parseAiKeyEncryptionSecret } from "../src/config.js";
import { migrateDatabase } from "../src/database/migrations.js";
import { matchAgentRoute } from "../../shared/agentAccess.js";
import {
  AI_PROXY_REASONS,
  GEMINI_PROXY_MAX_BODY_BYTES,
  normalizeAiKey,
} from "../../shared/organizationAi.js";
import { asClient } from "./helpers/clientHeader.js";
import {
  startEphemeralPostgres,
  type EphemeralPostgres,
} from "./helpers/ephemeralPostgres.js";
import { seedAdmin } from "./helpers/accounts.js";

const secret =
  "test-only-private-secret-never-used-outside-local-tests-0123456789";
const KEY = "synthetic-organization-key-AAAA1111";
const KEY_2 = "synthetic-organization-key-BBBB2222";
const STATUS = "/api/organization/ai-key";
const GENERATE = "/api/ai/gemini/v1beta/models/gemini-4-hydrogen";

let database: EphemeralPostgres;
let pool: pg.Pool;
let app: ReturnType<typeof createApp>;
let admin: any, editor: any, reader: any, other: any;

type Upstream = (url: string, init: RequestInit) => Promise<Response>;
const calls: { url: string; init: RequestInit }[] = [];
let upstream: Upstream;
const transport = ((input: any, init: any) => {
  calls.push({ url: String(input), init });
  return upstream(String(input), init);
}) as typeof fetch;

const makeApp = (extra: Record<string, unknown> = {}) =>
  asClient(
    primaryFollowsRequest(
      createApp({
        pool,
        jwtSecret: secret,
        logging: false,
        geminiProxy: { fetch: transport },
        ...extra,
      }),
      pool,
    ),
  );

async function raw(
  method: string,
  path: string,
  user?: any,
  body?: unknown,
  target = app,
  init: RequestInit = {},
) {
  return target.request(path, {
    method,
    ...init,
    headers: {
      ...(user ? { Authorization: `Bearer ${user.token}` } : {}),
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(init.headers as Record<string, string>),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}
async function request(
  method: string,
  path: string,
  user?: any,
  body?: unknown,
  target = app,
) {
  const response = await raw(method, path, user, body, target);
  const text = await response.text();
  let parsed: any;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = text;
  }
  return {
    status: response.status,
    body: parsed,
    text,
    headers: response.headers,
  };
}
/** A new organization with its ADMIN, seeded in the database (public registration is not a fixture). */
const register = (name: string, organizationName?: string) =>
  seedAdmin(pool, app, name, { organizationName });
async function provision(role: string, name: string) {
  const created = await request("POST", "/api/users", admin, {
    name,
    email: `${name}@example.test`,
    password: "isolated-password",
    role,
  });
  assert.equal(created.status, 200);
  const login = await request("POST", "/api/auth/login", undefined, {
    email: `${name}@example.test`,
    password: "isolated-password",
  });
  return { ...login.body.user, token: login.body.token };
}
/** Leaves the organization of `admin` with `key` stored, whatever the previous test did. */
async function setKey(key = KEY, user = admin) {
  const { body } = await request("GET", STATUS, user);
  const saved = await request("PUT", STATUS, user, {
    apiKey: key,
    baseVersion: body.version,
  });
  assert.equal(saved.status, 200);
  return saved.body.version as number;
}
async function clearKey(user = admin) {
  const { body } = await request("GET", STATUS, user);
  const gone = await request(
    "DELETE",
    `${STATUS}?baseVersion=${body.version}`,
    user,
  );
  assert.equal(gone.status, 200);
}
const okJson = (text = "hola") =>
  Response.json({
    candidates: [{ content: { parts: [{ text }] }, finishReason: "STOP" }],
  });
const sse = (...events: string[]) =>
  new Response(events.map((e) => `data: ${e}\r\n\r\n`).join(""), {
    headers: { "Content-Type": "text/event-stream" },
  });
const reasonOf = (body: any) => body?.error?.details?.[0]?.reason;
const CONTENTS = { contents: [{ role: "user", parts: [{ text: "hola" }] }] };

before(
  async () => {
    database = await startEphemeralPostgres("solarsim-org-ai");
    pool = database.pool;
    await migrateDatabase(pool);
    await migrateDatabase(pool);
    app = makeApp();
    admin = await register("ai-admin");
    other = await register("ai-other", "Otra empresa");
    editor = await provision("EDITOR", "ai-editor");
    reader = await provision("LECTOR", "ai-reader");
  },
  { timeout: 120000 },
);
after(async () => {
  await database?.stop();
});
beforeEach(() => {
  calls.length = 0;
  upstream = async () => okJson();
  // A fresh app: rate limits never leak between tests.
  app = makeApp();
});

test("vault: random IV, organization bound, tampering and foreign secrets read as null", () => {
  const vault = createAiKeyVault({ jwtSecret: secret });
  const a = vault.encrypt("org-a", KEY);
  assert.notEqual(a, vault.encrypt("org-a", KEY));
  assert.ok(!a.includes(KEY));
  assert.equal(vault.decrypt("org-a", a), KEY);
  assert.equal(vault.decrypt("org-b", a), null);
  const [v, iv, tag, data] = a.split(".");
  const flip = (s: string) => (s[0] === "A" ? "B" : "A") + s.slice(1);
  for (const bad of [
    [v, flip(iv), tag, data],
    [v, iv, flip(tag), data],
    [v, iv, tag, flip(data)],
    // A truncated tag must not weaken authentication.
    [v, iv, tag.slice(0, 6), data],
    ["v9", iv, tag, data],
    [v, iv, tag],
    [""],
  ])
    assert.equal(vault.decrypt("org-a", bad.join(".")), null);
  const rotated = createAiKeyVault({ jwtSecret: `${secret}-rotated` });
  assert.equal(rotated.decrypt("org-a", a), null);
  // Adding the dedicated secret later keeps reading what JWT_SECRET encrypted; new values no longer depend on it.
  const dedicated = createAiKeyVault({
    jwtSecret: secret,
    encryptionSecret: "d".repeat(40),
  });
  assert.equal(dedicated.decrypt("org-a", a), KEY);
  const b = dedicated.encrypt("org-a", KEY);
  assert.equal(vault.decrypt("org-a", b), null);
  assert.equal(
    createAiKeyVault({
      jwtSecret: `${secret}-rotated`,
      encryptionSecret: "d".repeat(40),
    }).decrypt("org-a", b),
    KEY,
  );
});

test("config: the dedicated secret is optional and a weak one fails at startup", () => {
  assert.equal(parseAiKeyEncryptionSecret(undefined), undefined);
  assert.equal(parseAiKeyEncryptionSecret(""), undefined);
  assert.equal(parseAiKeyEncryptionSecret("x".repeat(32)), "x".repeat(32));
  assert.throws(() => parseAiKeyEncryptionSecret("short"));
});

test("key format: header-safe alphabet only", () => {
  assert.equal(normalizeAiKey(`  ${KEY}\n`), KEY);
  for (const bad of ["", "short", `${KEY}\r\nX: 1`, `${KEY} x`, 5, null])
    assert.equal(normalizeAiKey(bad), null);
});

test("migration 014 is recorded and stores no plaintext", async () => {
  const row = (
    await pool.query("SELECT name FROM schema_migrations WHERE version=14")
  ).rows[0];
  assert.equal(row?.name, "organization_ai_keys");
  await setKey();
  const stored = JSON.stringify(
    (await pool.query("SELECT * FROM organization_ai_keys")).rows,
  );
  assert.ok(!stored.includes(KEY));
  assert.ok(!stored.includes(KEY.slice(0, 12)));
});

test("status: every role reads it, only ADMIN sees the last 4 and nobody else's organization", async () => {
  await setKey();
  const asAdmin = await request("GET", STATUS, admin);
  assert.equal(asAdmin.body.configured, true);
  assert.equal(asAdmin.body.last4, "1111");
  assert.equal(asAdmin.headers.get("cache-control"), "no-store");
  for (const user of [editor, reader]) {
    const result = await request("GET", STATUS, user);
    assert.equal(result.status, 200);
    assert.deepEqual(Object.keys(result.body).sort(), [
      "configured",
      "organizationId",
      "version",
    ]);
    assert.ok(!result.text.includes("1111"));
  }
  const foreign = await request("GET", STATUS, other);
  assert.deepEqual(foreign.body, {
    organizationId: other.organizationId,
    configured: false,
    version: 0,
  });
  assert.equal((await request("GET", STATUS)).status, 401);
});

test("only ADMIN sets, removes and reveals; responses to a mutation never carry the key", async () => {
  const version = await setKey();
  for (const user of [editor, reader]) {
    for (const [method, path, body] of [
      ["PUT", STATUS, { apiKey: KEY_2, baseVersion: version }],
      ["DELETE", `${STATUS}?baseVersion=${version}`, undefined],
      ["GET", `${STATUS}/reveal`, undefined],
    ] as const) {
      const denied = await request(method, path, user, body);
      assert.equal(denied.status, 403, `${user.role} ${method} ${path}`);
      assert.ok(!denied.text.includes(KEY));
    }
  }
  const revealed = await request("GET", `${STATUS}/reveal`, admin);
  assert.equal(revealed.body.apiKey, KEY);
  assert.match(revealed.headers.get("cache-control") ?? "", /no-store/);
  const saved = await request("PUT", STATUS, admin, {
    apiKey: KEY_2,
    baseVersion: version,
  });
  assert.equal(saved.status, 200);
  assert.ok(!saved.text.includes(KEY_2));
  assert.equal(saved.body.version, version + 1);
  // The other organization's ADMIN acts only on their own.
  assert.equal((await request("GET", `${STATUS}/reveal`, other)).status, 404);
});

test("CAS: a stale baseVersion is a 409 with the current status; versions survive a removal", async () => {
  const version = await setKey();
  for (const body of [
    { apiKey: KEY_2, baseVersion: version - 1 },
    { apiKey: KEY_2, baseVersion: version + 1 },
  ]) {
    const conflict = await request("PUT", STATUS, admin, body);
    assert.equal(conflict.status, 409);
    assert.equal(conflict.body.current.version, version);
  }
  for (const body of [
    { apiKey: KEY_2 },
    { apiKey: KEY_2, baseVersion: "1" },
    { apiKey: "corta", baseVersion: version },
    { baseVersion: version },
  ])
    assert.equal((await request("PUT", STATUS, admin, body)).status, 400);
  assert.equal((await request("DELETE", STATUS, admin)).status, 400);
  assert.equal(
    (await request("DELETE", `${STATUS}?baseVersion=${version - 1}`, admin))
      .status,
    409,
  );
  const gone = await request(
    "DELETE",
    `${STATUS}?baseVersion=${version}`,
    admin,
  );
  assert.deepEqual(
    [gone.body.configured, gone.body.version],
    [false, version + 1],
  );
  // A writer that still holds the version before the removal cannot resurrect the key.
  assert.equal(
    (
      await request("PUT", STATUS, admin, {
        apiKey: KEY,
        baseVersion: version,
      })
    ).status,
    409,
  );
  const race = await Promise.all(
    [KEY, KEY_2].map((apiKey) =>
      request("PUT", STATUS, admin, { apiKey, baseVersion: version + 1 }),
    ),
  );
  assert.deepEqual(race.map((r) => r.status).sort(), [200, 409]);
});

test("a demoted ADMIN with the old JWT can no longer see, change or reveal the key", async () => {
  const version = await setKey();
  const second = await provision("ADMIN", `ai-second-${Date.now()}`);
  assert.equal((await request("GET", `${STATUS}/reveal`, second)).status, 200);
  await pool.query("UPDATE users SET role='EDITOR' WHERE id=$1", [second.id]);
  const status = await request("GET", STATUS, second);
  assert.equal(status.body.last4, undefined);
  assert.equal((await request("GET", `${STATUS}/reveal`, second)).status, 403);
  assert.equal(
    (
      await request("PUT", STATUS, second, {
        apiKey: KEY_2,
        baseVersion: version,
      })
    ).status,
    403,
  );
  // Still an active member: may use the AI. Deactivated: nothing at all, without reaching Google.
  assert.equal(
    (await request("POST", `${GENERATE}:generateContent`, second, CONTENTS))
      .status,
    200,
  );
  calls.length = 0;
  await pool.query("UPDATE users SET is_active=FALSE WHERE id=$1", [second.id]);
  for (const [method, path] of [
    ["GET", STATUS],
    ["GET", `${STATUS}/reveal`],
    ["GET", "/api/ai/gemini/v1beta/models"],
  ])
    assert.equal((await request(method, path, second)).status, 401);
  assert.equal(calls.length, 0);
});

test("role is rechecked under the lock: a demotion between authentication and write is a 403", async () => {
  const version = await setKey();
  const racer = await provision("ADMIN", `ai-racer-${Date.now()}`);
  const blocker = await pool.connect();
  try {
    await blocker.query("BEGIN");
    await blocker.query("SELECT id FROM organizations WHERE id=$1 FOR UPDATE", [
      admin.organizationId,
    ]);
    const pending = request("PUT", STATUS, racer, {
      apiKey: KEY_2,
      baseVersion: version,
    });
    // Wait until the request is blocked on the organization row, already authenticated as ADMIN.
    for (let i = 0; i < 200; i++) {
      const waiting = await pool.query(
        "SELECT 1 FROM pg_stat_activity WHERE wait_event_type='Lock' AND query LIKE '%organizations%FOR UPDATE%'",
      );
      if (waiting.rowCount) break;
      await new Promise((r) => setTimeout(r, 20));
    }
    await blocker.query("UPDATE users SET role='EDITOR' WHERE id=$1", [
      racer.id,
    ]);
    await blocker.query("COMMIT");
    assert.equal((await pending).status, 403);
  } finally {
    blocker.release();
  }
  assert.equal((await request("GET", STATUS, admin)).body.version, version);
});

test("tampered or undecryptable value: not configured, re-enter it, never a crash", async () => {
  const version = await setKey();
  await pool.query(
    "UPDATE organization_ai_keys SET ciphertext='v1.AAAA.AAAA.AAAA' WHERE organization_id=$1",
    [admin.organizationId],
  );
  const asAdmin = await request("GET", STATUS, admin);
  assert.equal(asAdmin.status, 200);
  assert.equal(asAdmin.body.configured, false);
  assert.equal(asAdmin.body.needsReentry, true);
  assert.equal(asAdmin.body.last4, undefined);
  assert.equal(
    (await request("GET", STATUS, editor)).body.needsReentry,
    undefined,
  );
  assert.equal((await request("GET", `${STATUS}/reveal`, admin)).status, 404);
  const proxied = await request(
    "POST",
    `${GENERATE}:generateContent`,
    editor,
    CONTENTS,
  );
  assert.equal(proxied.status, 409);
  assert.equal(reasonOf(proxied.body), AI_PROXY_REASONS.keyMissing);
  assert.equal(calls.length, 0);
  // A ciphertext moved from another organization does not open either.
  await setKey(KEY_2, other);
  await pool.query(
    `UPDATE organization_ai_keys SET ciphertext=(SELECT ciphertext FROM organization_ai_keys WHERE organization_id=$2) WHERE organization_id=$1`,
    [admin.organizationId, other.organizationId],
  );
  assert.equal((await request("GET", STATUS, admin)).body.configured, false);
  const again = await request("PUT", STATUS, admin, {
    apiKey: KEY,
    baseVersion: version,
  });
  assert.equal(again.body.configured, true);
  assert.equal(again.body.needsReentry, undefined);
  await clearKey(other);
});

test("agent tokens reach neither the key nor the proxy", async () => {
  await setKey();
  const agentApp = makeApp({
    agentAccess: { enabled: true, mcpUrl: "https://mcp.example.test/mcp" },
  });
  const grant = await request(
    "POST",
    "/api/agent-access/grants",
    admin,
    { name: "agente", scope: "write", expiresInDays: 30 },
    agentApp,
  );
  const token = grant.body.token as string;
  assert.match(token, /^ssm_/);
  for (const target of [agentApp, app])
    for (const [method, path] of [
      ["GET", STATUS],
      ["PUT", STATUS],
      ["DELETE", STATUS],
      ["GET", `${STATUS}/reveal`],
      ["GET", "/api/ai/gemini/v1beta/models"],
      ["GET", "/api/ai/gemini/v1beta/models/gemini-4-hydrogen"],
      ["POST", `${GENERATE}:generateContent`],
      ["POST", `${GENERATE}:streamGenerateContent`],
    ]) {
      assert.equal(matchAgentRoute(method, path), undefined);
      const denied = await request(
        method,
        path,
        { token },
        method === "POST" ? CONTENTS : undefined,
        target,
      );
      assert.equal(denied.status, target === agentApp ? 403 : 401);
    }
  assert.equal(calls.length, 0);
});

test("proxy: every active role calls Google with the organization key and nothing of the session", async () => {
  await setKey();
  for (const user of [admin, editor, reader]) {
    calls.length = 0;
    const response = await raw(
      "POST",
      `${GENERATE}:generateContent?key=attacker&alt=media&$userProject=x`,
      user,
      CONTENTS,
      app,
      {
        headers: {
          "x-goog-api-key": "attacker",
          "x-goog-user-project": "attacker",
          Cookie: "a=b",
        },
      },
    );
    assert.equal(response.status, 200);
    const text = await response.text();
    assert.ok(text.includes("hola") && !text.includes(KEY));
    const [{ url, init }] = calls;
    assert.equal(
      url,
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-4-hydrogen:generateContent",
    );
    const headers = new Headers(init.headers);
    assert.deepEqual([...headers.keys()].sort(), [
      "content-type",
      "x-goog-api-key",
    ]);
    assert.equal(headers.get("x-goog-api-key"), KEY);
    assert.equal(init.redirect, "error");
    assert.deepEqual(
      JSON.parse(Buffer.from(init.body as ArrayBuffer).toString()),
      CONTENTS,
    );
  }
  // Another organization does not spend this key.
  calls.length = 0;
  const foreign = await request(
    "POST",
    `${GENERATE}:generateContent`,
    other,
    CONTENTS,
  );
  assert.equal(foreign.status, 409);
  assert.equal(
    (await request("POST", `${GENERATE}:generateContent`, undefined, CONTENTS))
      .status,
    401,
  );
  assert.equal(calls.length, 0);
});

test("proxy: models list and get, only paging parameters", async () => {
  await setKey();
  upstream = async () => Response.json({ models: [] });
  await request(
    "GET",
    "/api/ai/gemini/v1beta/models?pageSize=1000&pageToken=abc_-%3D&key=x&filter=y",
    reader,
  );
  assert.equal(
    calls[0].url,
    "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000&pageToken=abc_-%3D",
  );
  await request(
    "GET",
    "/api/ai/gemini/v1beta/models/gemini-4-hydrogen?key=x",
    reader,
  );
  assert.equal(
    calls[1].url,
    "https://generativelanguage.googleapis.com/v1beta/models/gemini-4-hydrogen",
  );
  assert.equal(
    (
      await request(
        "GET",
        "/api/ai/gemini/v1beta/models?pageSize=99999999",
        reader,
      )
    ).status,
    400,
  );
});

test("proxy allowlist: other methods, versions, resources and traversal never reach Google", async () => {
  await setKey();
  const base = "/api/ai/gemini";
  for (const [method, path] of [
    ["POST", `${GENERATE}:countTokens`],
    ["POST", `${GENERATE}:batchGenerateContent`],
    ["POST", `${GENERATE}:embedContent`],
    ["POST", `${GENERATE}:generateContent:generateContent`],
    ["POST", `${GENERATE}`],
    ["PUT", `${GENERATE}:generateContent`],
    ["DELETE", `${GENERATE}`],
    ["PATCH", `${GENERATE}`],
    ["GET", `${GENERATE}:generateContent`],
    ["GET", `${base}/v1beta/files`],
    ["POST", `${base}/v1beta/cachedContents`],
    ["POST", `${base}/upload/v1beta/files`],
    ["GET", `${base}/v1beta/tunedModels`],
    ["POST", `${base}/v1/models/gemini-4-hydrogen:generateContent`],
    ["POST", `${base}/v1beta/models/..%2F..%2Ffiles:generateContent`],
    ["POST", `${base}/v1beta/models/%2e%2e%2ffiles:generateContent`],
    ["POST", `${base}/v1beta/models/a%2Fb:generateContent`],
    ["POST", `${base}/v1beta/models/a..b:generateContent`],
    ["POST", `${base}/v1beta/models/%2e%2e:generateContent`],
    ["POST", `${base}/v1beta/models/a%3Fkey=1:generateContent`],
    ["POST", `${base}/v1beta/models/a%23b:generateContent`],
    ["POST", `${base}/v1beta/models/a%0d%0ab:generateContent`],
    ["POST", `${base}/v1beta/models/${"a".repeat(200)}:generateContent`],
    ["POST", `${base}/v1beta/models/x/../../files:generateContent`],
    ["POST", `${base}//evil.test/v1beta/models/a:generateContent`],
    ["GET", `${base}/v1beta/models/..%2ffiles`],
    ["GET", `${base}/v1beta/models/%2e%2e%2ffiles`],
  ]) {
    const result = await request(
      method,
      path,
      editor,
      method === "GET" ? undefined : CONTENTS,
    );
    assert.ok(
      [400, 404].includes(result.status),
      `${method} ${path} → ${result.status}`,
    );
  }
  assert.equal(
    (
      await raw("POST", `${GENERATE}:generateContent`, editor, CONTENTS, app, {
        headers: { "Content-Type": "text/plain" },
      })
    ).status,
    415,
  );
  assert.equal(calls.length, 0);
});

test("body limits: the proxy takes a 20 MiB document in base64; other routes keep 20 MiB", async () => {
  await setKey();
  const data = "A".repeat(Math.ceil((20 * 1024 * 1024) / 3) * 4);
  const body = JSON.stringify({ contents: [{ parts: [{ data }] }] });
  const send = (path: string, payload: string) =>
    app.request(path, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${editor.token}`,
        "Content-Type": "application/json",
        "Content-Length": String(payload.length),
      },
      body: payload,
    });
  assert.equal((await send(`${GENERATE}:generateContent`, body)).status, 200);
  assert.equal(
    (calls[0].init.body as ArrayBuffer).byteLength,
    Buffer.byteLength(body),
  );
  assert.equal((await send("/api/sync/push", body)).status, 413);
  assert.equal(
    (
      await send(
        `${GENERATE}:generateContent`,
        " ".repeat(GEMINI_PROXY_MAX_BODY_BYTES + 1),
      )
    ).status,
    413,
  );
});

test("errors: a rejected key is never a 401 and neither key nor upstream body leaks", async () => {
  await setKey();
  const google = (status: number, error: Record<string, unknown>) => async () =>
    Response.json({ error: { code: status, ...error } }, { status });
  const rejected = [
    google(400, {
      status: "INVALID_ARGUMENT",
      message: "API key not valid. Please pass a valid API key.",
      details: [{ reason: "API_KEY_INVALID" }],
    }),
    google(401, { status: "UNAUTHENTICATED", message: "no" }),
    google(403, {
      status: "PERMISSION_DENIED",
      message: `Permission denied: Consumer 'api_key:${KEY}' has been suspended.`,
      details: [{ reason: "CONSUMER_SUSPENDED" }],
    }),
    google(403, {
      status: "PERMISSION_DENIED",
      message: "Your API key was reported as leaked.",
    }),
  ];
  for (const path of [
    `${GENERATE}:generateContent`,
    `${GENERATE}:streamGenerateContent?alt=sse`,
  ]) {
    for (const answer of rejected) {
      upstream = answer;
      const result = await request("POST", path, editor, CONTENTS);
      assert.equal(result.status, 424);
      assert.equal(reasonOf(result.body), AI_PROXY_REASONS.keyRejected);
      assert.ok(!result.text.includes(KEY) && !result.text.includes("api_key"));
    }
    // The rest keeps Google's status so the client policy (fallback model, quota) is the same as with a local key.
    for (const status of [400, 403, 404, 429, 500, 503]) {
      upstream = google(status, {
        status: "X_STATUS",
        message: `detalle ${KEY} fin`,
        secretExtra: "cuerpo-interno",
      });
      const result = await request("POST", path, editor, CONTENTS);
      assert.equal(result.status, status);
      assert.match(result.body.error.message, /^detalle .* fin$/);
      assert.ok(!result.text.includes(KEY));
      assert.ok(!result.text.includes("cuerpo-interno"));
    }
    upstream = async () => new Response(`<html>${KEY}</html>`, { status: 502 });
    const html = await request("POST", path, editor, CONTENTS);
    assert.equal(html.status, 502);
    assert.ok(!html.text.includes(KEY) && !html.text.includes("html"));
    upstream = async () => {
      throw new TypeError(`fetch failed ${KEY}`);
    };
    const network = await request("POST", path, editor, CONTENTS);
    assert.equal(network.status, 502);
    assert.ok(!network.text.includes(KEY));
  }
});

test("nothing sensitive is logged, with the request logger on", async () => {
  const lines: string[] = [];
  const original = {
    log: console.log,
    error: console.error,
    warn: console.warn,
  };
  for (const name of ["log", "error", "warn"] as const)
    console[name] = (...args: unknown[]) =>
      void lines.push(args.map(String).join(" "));
  try {
    const logged = makeApp({ logging: true });
    const { body } = await request("GET", STATUS, admin, undefined, logged);
    await request(
      "PUT",
      STATUS,
      admin,
      { apiKey: KEY, baseVersion: body.version },
      logged,
    );
    await request("GET", `${STATUS}/reveal`, admin, undefined, logged);
    const prompt = { contents: [{ parts: [{ text: "texto-privado" }] }] };
    await request(
      "POST",
      `${GENERATE}:generateContent`,
      editor,
      prompt,
      logged,
    );
    upstream = async () => {
      throw new TypeError(`boom ${KEY} texto-privado`);
    };
    await request(
      "POST",
      `${GENERATE}:generateContent`,
      editor,
      prompt,
      logged,
    );
  } finally {
    Object.assign(console, original);
  }
  const all = lines.join("\n");
  assert.ok(lines.length > 0);
  assert.ok(!all.includes(KEY) && !all.includes("texto-privado"), all);
});

test("limits: per user rate and concurrency, released when a call ends", async () => {
  await setKey();
  const limited = makeApp({
    geminiProxy: { fetch: transport, ratePerMinute: 4, concurrentPerUser: 1 },
  });
  let release!: () => void;
  upstream = () =>
    new Promise((resolve) => (release = () => resolve(okJson())));
  const path = `${GENERATE}:generateContent`;
  const first = request("POST", path, editor, CONTENTS, limited);
  while (!calls.length) await new Promise((r) => setTimeout(r, 5));
  const second = await request("POST", path, editor, CONTENTS, limited);
  assert.equal(second.status, 429);
  assert.equal(reasonOf(second.body), AI_PROXY_REASONS.busy);
  release();
  assert.equal((await first).status, 200);
  upstream = async () => okJson();
  assert.equal(
    (await request("POST", path, editor, CONTENTS, limited)).status,
    200,
  );
  assert.equal(
    (await request("POST", path, editor, CONTENTS, limited)).status,
    200,
  );
  const over = await request("POST", path, editor, CONTENTS, limited);
  assert.equal(over.status, 429);
  assert.ok(Number(over.headers.get("retry-after")) > 0);
  // Someone else is not affected.
  assert.equal(
    (await request("POST", path, reader, CONTENTS, limited)).status,
    200,
  );
});

test("CORS and client version: the web preflight passes and an unidentified client gets 426", async () => {
  const preflight = await app.request(`${GENERATE}:streamGenerateContent`, {
    method: "OPTIONS",
    headers: {
      Origin: "https://web.example.test",
      "Access-Control-Request-Method": "POST",
      "Access-Control-Request-Headers":
        "authorization,content-type,x-solarsim-client",
    },
  });
  assert.equal(preflight.status, 204);
  const allowed = preflight.headers
    .get("access-control-allow-headers")!
    .toLowerCase();
  for (const name of ["authorization", "content-type", "x-solarsim-client"])
    assert.ok(allowed.includes(name));
  const bare = primaryFollowsRequest(
    createApp({
      pool,
      jwtSecret: secret,
      logging: false,
      geminiProxy: { fetch: transport },
    }),
    pool,
  );
  for (const path of [STATUS, "/api/ai/gemini/v1beta/models"])
    assert.equal(
      (
        await bare.request(path, {
          headers: { Authorization: `Bearer ${editor.token}` },
        })
      ).status,
      426,
    );
  assert.equal(calls.length, 0);
});

test("stream: events arrive as they are produced, with the key scrubbed even across chunks", async () => {
  await setKey();
  const encoder = new TextEncoder();
  let push!: (text: string) => void, end!: () => void;
  upstream = async () =>
    new Response(
      new ReadableStream({
        start(controller) {
          push = (text) => controller.enqueue(encoder.encode(text));
          end = () => controller.close();
        },
      }),
      { headers: { "Content-Type": "text/event-stream", "X-Upstream": "1" } },
    );
  const response = await raw(
    "POST",
    `${GENERATE}:streamGenerateContent?alt=json`,
    editor,
    CONTENTS,
  );
  // SSE always, whatever the caller asked.
  assert.ok(calls[0].url.endsWith(":streamGenerateContent?alt=sse"));
  assert.match(response.headers.get("content-type")!, /^text\/event-stream/);
  // `no-transform` keeps Caddy's `encode` from buffering the events.
  assert.match(
    response.headers.get("cache-control")!,
    /no-store.*no-transform/,
  );
  assert.equal(response.headers.get("x-upstream"), null);
  const reader_ = response.body!.getReader();
  const decoder = new TextDecoder();
  const next = async () =>
    decoder.decode((await reader_.read()).value, { stream: true });
  push('data: {"n":1,"t":"ñ"}\r\n\r\n');
  assert.equal(await next(), 'data: {"n":1,"t":"ñ"}\r\n\r\n');
  push('data: {"n":2}\r\n\r\n');
  assert.equal(await next(), 'data: {"n":2}\r\n\r\n');
  push(`data: {"error":"api_key:${KEY.slice(0, 10)}`);
  push(`${KEY.slice(10)}"}\r\n\r\n`);
  end();
  let rest = "";
  for (;;) {
    const { done, value } = await reader_.read();
    if (done) break;
    rest += decoder.decode(value, { stream: true });
  }
  assert.ok(rest.endsWith('"}\r\n\r\n'));
  assert.ok(!rest.includes(KEY) && !rest.includes(KEY.slice(0, 10)));
});

test("slow first byte: the response is committed with heartbeats and a late error travels in the stream", async () => {
  await setKey();
  const patient = makeApp({
    geminiProxy: { fetch: transport, firstByteGraceMs: 30, heartbeatMs: 20 },
  });
  const path = `${GENERATE}:streamGenerateContent?alt=sse`;
  const after_ = (ms: number, answer: () => Response) => () =>
    new Promise<Response>((resolve) => setTimeout(() => resolve(answer()), ms));
  upstream = after_(150, () => sse('{"ok":true}'));
  const ok = await request("POST", path, editor, CONTENTS, patient);
  assert.equal(ok.status, 200);
  assert.match(ok.text, /^(: ping\n\n)+data: \{"ok":true\}\r\n\r\n$/);
  upstream = after_(150, () =>
    Response.json(
      { error: { code: 400, message: `API key not valid ${KEY}` } },
      { status: 400 },
    ),
  );
  const late = await request("POST", path, editor, CONTENTS, patient);
  assert.equal(late.status, 200);
  const event = JSON.parse(late.text.split("data: ")[1]);
  assert.equal(event.error.code, 424);
  assert.equal(reasonOf(event), AI_PROXY_REASONS.keyRejected);
  assert.ok(!late.text.includes(KEY));
  // Without streaming there is no way to keep the tunnel alive: it answers on its own before Cloudflare's cut.
  const impatient = makeApp({
    geminiProxy: { fetch: transport, unaryTimeoutMs: 40 },
  });
  upstream = (_url, init) =>
    new Promise((_resolve, reject) =>
      init.signal!.addEventListener("abort", () => reject(init.signal!.reason)),
    );
  const timeout = await request(
    "POST",
    `${GENERATE}:generateContent`,
    editor,
    CONTENTS,
    impatient,
  );
  assert.equal(timeout.status, 504);
  assert.equal(calls.at(-1)!.init.signal!.aborted, true);
});

test("heartbeats never split an event that is half sent", async () => {
  await setKey();
  const patient = makeApp({
    geminiProxy: { fetch: transport, heartbeatMs: 15 },
  });
  upstream = async () =>
    new Response(
      new ReadableStream({
        async start(controller) {
          const encoder = new TextEncoder();
          controller.enqueue(encoder.encode('data: {"a":'));
          await new Promise((r) => setTimeout(r, 80));
          controller.enqueue(encoder.encode("1}\n\n"));
          await new Promise((r) => setTimeout(r, 80));
          controller.enqueue(encoder.encode('data: {"b":2}\n\n'));
          controller.close();
        },
      }),
    );
  const result = await request(
    "POST",
    `${GENERATE}:streamGenerateContent`,
    editor,
    CONTENTS,
    patient,
  );
  assert.match(
    result.text,
    /^data: \{"a":1\}\n\n(: ping\n\n)+data: \{"b":2\}\n\n$/,
  );
});

test("abort over real HTTP: closing the client cancels Google before and during the stream", async () => {
  await setKey();
  const seen: { closed: Promise<unknown> }[] = [];
  let streaming = false;
  const google = createServer((req: IncomingMessage, res) => {
    req.resume();
    seen.push({ closed: once(res, "close") });
    if (!streaming) return; // never answers: the client leaves while waiting for the first byte
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.write('data: {"n":1}\n\n');
  }).listen(0, "127.0.0.1");
  await once(google, "listening");
  const port = (google.address() as AddressInfo).port;
  const live = primaryFollowsRequest(
    createApp({
      pool,
      jwtSecret: secret,
      logging: false,
      geminiProxy: {
        concurrentPerUser: 1,
        fetch: ((url: string, init: RequestInit) =>
          fetch(
            url.replace(
              "https://generativelanguage.googleapis.com",
              `http://127.0.0.1:${port}`,
            ),
            init,
          )) as typeof fetch,
      },
    }),
    pool,
  );
  const server = serve({ fetch: live.fetch, port: 0, hostname: "127.0.0.1" });
  await once(server, "listening");
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = (signal: AbortSignal) =>
    fetch(`${origin}${GENERATE}:streamGenerateContent?alt=sse`, {
      method: "POST",
      signal,
      headers: {
        Authorization: `Bearer ${editor.token}`,
        "Content-Type": "application/json",
        "X-SolarSim-Client": "web/2.15.0",
      },
      body: JSON.stringify(CONTENTS),
    });
  const within = <T>(promise: Promise<T>) =>
    Promise.race([
      promise,
      new Promise<never>((_r, reject) =>
        setTimeout(() => reject(new Error("upstream was not cancelled")), 5000),
      ),
    ]);
  try {
    const waiting = new AbortController();
    const pending = call(waiting.signal).catch((e) => e);
    while (!seen.length) await new Promise((r) => setTimeout(r, 5));
    waiting.abort();
    await pending;
    await within(seen[0].closed);
    streaming = true;
    const midway = new AbortController();
    let response: Response;
    // The slot (1 per user) frees itself once the cancelled call is over.
    do {
      response = await call(midway.signal);
    } while (response.status === 429);
    assert.equal(response.status, 200);
    const body = response.body!.getReader();
    assert.match(new TextDecoder().decode((await body.read()).value), /"n":1/);
    midway.abort();
    await within(seen.at(-1)!.closed);
  } finally {
    server.close();
    google.closeAllConnections();
    google.close();
  }
});
