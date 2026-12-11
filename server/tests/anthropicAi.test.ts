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
import { migrateDatabase } from "../src/database/migrations.js";
import { matchAgentRoute } from "../../shared/agentAccess.js";
import {
  AI_PROVIDERS,
  AI_PROXY_MAX_BODY_BYTES,
  AI_PROXY_REASONS,
  DEFAULT_AI_PROVIDER,
  anthropicErrorBody,
  isAiProvider,
  isOrganizationAiKeyStatus,
  normalizeAiKey,
  normalizeAnthropicAiKey,
  normalizeProviderAiKey,
  organizationAiKeyPath,
} from "../../shared/organizationAi.js";
import { asClient } from "./helpers/clientHeader.js";
import {
  startEphemeralPostgres,
  type EphemeralPostgres,
} from "./helpers/ephemeralPostgres.js";
import { seedAdmin } from "./helpers/accounts.js";

const secret =
  "test-only-private-secret-never-used-outside-local-tests-0123456789";
const GEMINI_KEY = "synthetic-organization-key-AAAA1111";
const KEY = "sk-ant-synthetic.organization_key-CCCC3333";
const KEY_2 = "sk-ant-synthetic-organization-key-DDDD4444";
const LEGACY = "/api/organization/ai-key";
const ALL = "/api/organization/ai-keys";
const STATUS = `${ALL}/anthropic`;
const BASE = "/api/ai/anthropic";
const MESSAGES = `${BASE}/v1/messages`;
const PROMPT = {
  model: "claude-opus-5-5",
  max_tokens: 1024,
  messages: [{ role: "user", content: "hola" }],
};
const STREAM = { ...PROMPT, stream: true };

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
const noGemini = (() => {
  throw new Error("unexpected call to Gemini");
}) as typeof fetch;

const makeApp = (
  anthropicProxy: Record<string, unknown> = {},
  extra: Record<string, unknown> = {},
) =>
  asClient(
    primaryFollowsRequest(
      createApp({
        pool,
        jwtSecret: secret,
        logging: false,
        geminiProxy: { fetch: noGemini },
        anthropicProxy: { fetch: transport, ...anthropicProxy },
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
  headers: Record<string, string> = {},
) {
  return target.request(path, {
    method,
    headers: {
      ...(user ? { Authorization: `Bearer ${user.token}` } : {}),
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...headers,
    },
    body:
      body === undefined
        ? undefined
        : typeof body === "string"
          ? body
          : JSON.stringify(body),
  });
}
async function request(
  method: string,
  path: string,
  user?: any,
  body?: unknown,
  target = app,
  headers?: Record<string, string>,
) {
  const response = await raw(method, path, user, body, target, headers);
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
async function setKey(apiKey = KEY, user = admin, path = STATUS) {
  const { body } = await request("GET", path, user);
  const saved = await request("PUT", path, user, {
    apiKey,
    baseVersion: body.version,
  });
  assert.equal(saved.status, 200);
  return saved.body.version as number;
}
async function clearKey(user = admin, path = STATUS) {
  const { body } = await request("GET", path, user);
  const gone = await request(
    "DELETE",
    `${path}?baseVersion=${body.version}`,
    user,
  );
  assert.equal(gone.status, 200);
}
const okJson = (text = "hola") =>
  Response.json({
    type: "message",
    role: "assistant",
    content: [{ type: "text", text }],
    stop_reason: "end_turn",
  });
const event = (type: string, data: Record<string, unknown> = {}) =>
  `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
/** Chunks exactly as given, each in its own read. */
const chunked = (...chunks: (string | Error)[]) => {
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream({
      pull(controller) {
        const next = chunks.shift();
        if (next === undefined) controller.close();
        else if (next instanceof Error) controller.error(next);
        else controller.enqueue(encoder.encode(next));
      },
    }),
    { headers: { "Content-Type": "text/event-stream", "X-Upstream": "1" } },
  );
};
const anthropicError =
  (status: number, type: string, message: string, details?: object) =>
  async () =>
    Response.json(
      {
        type: "error",
        error: { type, message, ...(details ? { details } : {}) },
        request_id: "cuerpo-interno",
      },
      { status },
    );
const later = (ms: number, answer: () => Promise<Response> | Response) => () =>
  new Promise<Response>((resolve) => setTimeout(() => resolve(answer()), ms));
const reasonOf = (body: any) => body?.error?.details?.[0]?.reason;

before(
  async () => {
    database = await startEphemeralPostgres("solarsim-anthropic-ai");
    pool = database.pool;
    await migrateDatabase(pool);
    await migrateDatabase(pool);
    app = makeApp();
    admin = await register("claude-admin");
    other = await register("claude-other", "Otra empresa");
    editor = await provision("EDITOR", "claude-editor");
    reader = await provision("LECTOR", "claude-reader");
  },
  { timeout: 120000 },
);
after(async () => {
  await database?.stop();
});
beforeEach(() => {
  calls.length = 0;
  upstream = async () => okJson();
  app = makeApp();
});

test("shared contract: providers, paths, key formats, status guard and error body", () => {
  assert.deepEqual([...AI_PROVIDERS], ["gemini", "anthropic"]);
  assert.equal(DEFAULT_AI_PROVIDER, "gemini");
  for (const bad of ["openai", "Gemini", "constructor", "", null, undefined])
    assert.equal(isAiProvider(bad), false);
  assert.equal(organizationAiKeyPath("anthropic"), STATUS);

  assert.equal(normalizeAnthropicAiKey(`  ${KEY}\n`), KEY);
  for (const bad of [
    "",
    "sk-ant-corta",
    GEMINI_KEY,
    `x${KEY}`,
    `${KEY}\r\nX: 1`,
    `${KEY} x`,
    `sk-ant-${"a".repeat(251)}`,
    5,
    null,
  ])
    assert.equal(normalizeAnthropicAiKey(bad), null);
  assert.equal(normalizeProviderAiKey("anthropic", GEMINI_KEY), null);
  assert.equal(normalizeProviderAiKey("gemini", ` ${KEY} `), null);
  assert.equal(
    normalizeProviderAiKey("gemini", GEMINI_KEY),
    normalizeAiKey(GEMINI_KEY),
  );

  const status = { organizationId: "o", configured: true, version: 1 };
  assert.ok(isOrganizationAiKeyStatus(status));
  assert.ok(isOrganizationAiKeyStatus({ ...status, provider: "anthropic" }));
  assert.ok(!isOrganizationAiKeyStatus({ ...status, provider: "openai" }));

  assert.deepEqual(anthropicErrorBody("api_error", "m", undefined), {
    type: "error",
    error: { type: "api_error", message: "m" },
  });
  assert.deepEqual(anthropicErrorBody("t", "m", AI_PROXY_REASONS.busy), {
    type: "error",
    error: {
      type: "t",
      message: "m",
      details: [{ reason: AI_PROXY_REASONS.busy }],
    },
  });
});

test("migration 015 is additive: recorded, no plaintext, and 2.16.0 keeps its table and its statements", async () => {
  assert.equal(
    (await pool.query("SELECT name FROM schema_migrations WHERE version=15"))
      .rows[0]?.name,
    "organization_ai_keys_provider",
  );
  const primaryKey = async (table: string) =>
    (
      await pool.query(
        `SELECT a.attname FROM pg_index i JOIN pg_attribute a ON a.attrelid=i.indrelid AND a.attnum=ANY(i.indkey)
         WHERE i.indrelid=$1::regclass AND i.indisprimary ORDER BY a.attname`,
        [table],
      )
    ).rows.map((row) => row.attname);
  assert.deepEqual(await primaryKey("organization_ai_keys"), [
    "organization_id",
  ]);
  assert.deepEqual(await primaryKey("organization_provider_ai_keys"), [
    "organization_id",
    "provider",
  ]);
  await setKey();
  const stored = JSON.stringify(
    (await pool.query("SELECT * FROM organization_provider_ai_keys")).rows,
  );
  assert.ok(!stored.includes(KEY) && !stored.includes(KEY.slice(0, 12)));

  // What 2.16.0 wrote (statement and authenticated data of that release) is read by this API, and the other way round.
  const vault = createAiKeyVault({ jwtSecret: secret });
  const id = other.organizationId;
  await pool.query(
    `INSERT INTO organization_ai_keys (organization_id,ciphertext,version,updated_by_id) VALUES ($1,$2,$3,$4)
     ON CONFLICT (organization_id) DO UPDATE SET ciphertext=EXCLUDED.ciphertext, version=EXCLUDED.version`,
    [id, vault.encrypt(id, GEMINI_KEY), 7, other.id],
  );
  for (const path of [LEGACY, `${ALL}/gemini`]) {
    const revealed = await request("GET", `${path}/reveal`, other);
    assert.equal(revealed.body.apiKey, GEMINI_KEY);
    assert.equal(revealed.body.version, 7);
  }
  await setKey(`${GEMINI_KEY}-2`, other, `${ALL}/gemini`);
  const row = (
    await pool.query(
      "SELECT ciphertext, version FROM organization_ai_keys WHERE organization_id=$1",
      [id],
    )
  ).rows[0];
  assert.equal(row.version, 8);
  assert.equal(vault.decrypt(id, row.ciphertext), `${GEMINI_KEY}-2`);
  await clearKey(other, LEGACY);
});

test("the 2.16.0 route is Gemini only, never names a provider and ignores the Anthropic key", async () => {
  await clearKey(admin, LEGACY);
  await setKey();
  const empty = await request("GET", LEGACY, admin);
  assert.deepEqual(Object.keys(empty.body).sort(), [
    "configured",
    "organizationId",
    "version",
  ]);
  assert.equal(empty.body.configured, false);
  const anthropic = (await request("GET", STATUS, admin)).body;
  const saved = await request("PUT", LEGACY, admin, {
    apiKey: GEMINI_KEY,
    baseVersion: empty.body.version,
  });
  assert.deepEqual(saved.body, {
    organizationId: admin.organizationId,
    configured: true,
    version: empty.body.version + 1,
    last4: "1111",
  });
  const revealed = await request("GET", `${LEGACY}/reveal`, admin);
  assert.deepEqual(Object.keys(revealed.body).sort(), [
    "apiKey",
    "organizationId",
    "version",
  ]);
  const conflict = await request("PUT", LEGACY, admin, {
    apiKey: GEMINI_KEY,
    baseVersion: 0,
  });
  assert.equal(conflict.status, 409);
  assert.equal(conflict.body.current.provider, undefined);
  // Each provider has its own version: writing one never moves the other.
  assert.deepEqual((await request("GET", STATUS, admin)).body, anthropic);
});

test("status of all providers: every role, last 4 only for ADMIN, no other organization, no-store", async () => {
  await setKey();
  await setKey(GEMINI_KEY, admin, LEGACY);
  const all = await request("GET", ALL, admin);
  assert.equal(all.status, 200);
  assert.equal(all.headers.get("cache-control"), "no-store");
  assert.equal(all.body.organizationId, admin.organizationId);
  assert.deepEqual(Object.keys(all.body.providers).sort(), [
    "anthropic",
    "gemini",
  ]);
  assert.equal(all.body.providers.gemini.last4, "1111");
  assert.equal(all.body.providers.anthropic.last4, "3333");
  for (const provider of AI_PROVIDERS) {
    const one = await request("GET", `${ALL}/${provider}`, admin);
    assert.deepEqual(one.body, all.body.providers[provider]);
    assert.equal(one.body.provider, provider);
    assert.ok(isOrganizationAiKeyStatus(one.body));
    assert.equal(one.headers.get("cache-control"), "no-store");
  }
  for (const user of [editor, reader]) {
    const result = await request("GET", ALL, user);
    assert.equal(result.body.providers.anthropic.configured, true);
    assert.deepEqual(Object.keys(result.body.providers.anthropic).sort(), [
      "configured",
      "organizationId",
      "provider",
      "version",
    ]);
    assert.ok(!/1111|3333/.test(result.text));
  }
  assert.deepEqual((await request("GET", STATUS, other)).body, {
    organizationId: other.organizationId,
    provider: "anthropic",
    configured: false,
    version: 0,
  });
  for (const path of [ALL, STATUS, `${STATUS}/reveal`])
    assert.equal((await request("GET", path)).status, 401);
});

test("only ADMIN sets, removes and reveals; an unknown provider is a 404", async () => {
  const version = await setKey();
  for (const user of [editor, reader])
    for (const [method, path, body] of [
      ["PUT", STATUS, { apiKey: KEY_2, baseVersion: version }],
      ["DELETE", `${STATUS}?baseVersion=${version}`, undefined],
      ["GET", `${STATUS}/reveal`, undefined],
    ] as const) {
      const denied = await request(method, path, user, body);
      assert.equal(denied.status, 403, `${user.role} ${method} ${path}`);
      assert.ok(!denied.text.includes(KEY));
    }
  const revealed = await request("GET", `${STATUS}/reveal`, admin);
  assert.deepEqual(revealed.body, {
    organizationId: admin.organizationId,
    provider: "anthropic",
    apiKey: KEY,
    version,
  });
  assert.equal(revealed.headers.get("cache-control"), "no-store");
  assert.equal((await request("GET", `${STATUS}/reveal`, other)).status, 404);
  for (const provider of ["openai", "Anthropic", "constructor", "%00"])
    for (const [method, path] of [
      ["GET", `${ALL}/${provider}`],
      ["GET", `${ALL}/${provider}/reveal`],
      ["PUT", `${ALL}/${provider}`],
      ["DELETE", `${ALL}/${provider}?baseVersion=0`],
    ])
      assert.equal(
        (
          await request(
            method,
            path,
            admin,
            method === "PUT" ? { apiKey: KEY, baseVersion: 0 } : undefined,
          )
        ).status,
        404,
        `${method} ${path}`,
      );
});

test("CAS per provider: stale versions are a 409, a removal keeps the version and one of two writers wins", async () => {
  const version = await setKey();
  for (const baseVersion of [version - 1, version + 1]) {
    const conflict = await request("PUT", STATUS, admin, {
      apiKey: KEY_2,
      baseVersion,
    });
    assert.equal(conflict.status, 409);
    assert.equal(conflict.body.current.version, version);
    assert.equal(conflict.body.current.provider, "anthropic");
  }
  for (const body of [
    { apiKey: KEY_2 },
    { apiKey: KEY_2, baseVersion: "1" },
    { apiKey: GEMINI_KEY, baseVersion: version },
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
  assert.deepEqual(gone.body, {
    organizationId: admin.organizationId,
    provider: "anthropic",
    configured: false,
    version: version + 1,
  });
  const row = (
    await pool.query(
      "SELECT ciphertext, version FROM organization_provider_ai_keys WHERE organization_id=$1",
      [admin.organizationId],
    )
  ).rows[0];
  assert.deepEqual(row, { ciphertext: null, version: version + 1 });
  assert.equal(
    (await request("PUT", STATUS, admin, { apiKey: KEY, baseVersion: version }))
      .status,
    409,
  );
  const race = await Promise.all(
    [KEY, KEY_2].map((apiKey) =>
      request("PUT", STATUS, admin, { apiKey, baseVersion: version + 1 }),
    ),
  );
  assert.deepEqual(race.map((r) => r.status).sort(), [200, 409]);
});

test("role is read again under the lock: a demotion between authentication and write is a 403", async () => {
  const version = await setKey();
  const racer = await provision("ADMIN", "claude-racer");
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

test("a ciphertext copied between providers or organizations does not open", async () => {
  await setKey();
  await setKey(GEMINI_KEY, admin, LEGACY);
  await setKey(KEY_2, other);
  const unusable = async (path: string) => {
    const status = await request("GET", path, admin);
    assert.equal(status.body.configured, false);
    assert.equal(status.body.needsReentry, true);
    assert.equal(status.body.last4, undefined);
    assert.equal((await request("GET", `${path}/reveal`, admin)).status, 404);
  };
  const id = admin.organizationId;
  const anthropicCiphertext = (
    await pool.query(
      "SELECT ciphertext FROM organization_provider_ai_keys WHERE organization_id=$1 AND provider='anthropic'",
      [id],
    )
  ).rows[0].ciphertext;
  await pool.query(
    `UPDATE organization_provider_ai_keys SET ciphertext=(SELECT ciphertext FROM organization_ai_keys WHERE organization_id=$1)
     WHERE organization_id=$1`,
    [id],
  );
  await unusable(STATUS);
  assert.equal(
    (await request("GET", STATUS, editor)).body.needsReentry,
    undefined,
  );
  const proxied = await request("POST", MESSAGES, editor, PROMPT);
  assert.equal(proxied.status, 409);
  assert.equal(reasonOf(proxied.body), AI_PROXY_REASONS.keyMissing);
  await pool.query(
    "UPDATE organization_ai_keys SET ciphertext=$2 WHERE organization_id=$1",
    [id, anthropicCiphertext],
  );
  await unusable(LEGACY);
  await pool.query(
    `UPDATE organization_provider_ai_keys SET ciphertext=(SELECT ciphertext FROM organization_provider_ai_keys WHERE organization_id=$2)
     WHERE organization_id=$1`,
    [id, other.organizationId],
  );
  await unusable(STATUS);
  assert.equal(calls.length, 0);
  await setKey();
  await clearKey(admin, LEGACY);
  await clearKey(other);
});

test("agent tokens reach neither the keys nor the proxy", async () => {
  await setKey();
  const agentApp = makeApp(
    {},
    { agentAccess: { enabled: true, mcpUrl: "https://mcp.example.test/mcp" } },
  );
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
      ["GET", ALL],
      ["GET", STATUS],
      ["PUT", STATUS],
      ["DELETE", STATUS],
      ["GET", `${STATUS}/reveal`],
      ["GET", `${BASE}/v1/models`],
      ["GET", `${BASE}/v1/models/claude-opus-5-5`],
      ["POST", MESSAGES],
    ]) {
      assert.equal(matchAgentRoute(method, path), undefined);
      const denied = await request(
        method,
        path,
        { token },
        method === "POST" ? PROMPT : undefined,
        target,
      );
      assert.equal(denied.status, target === agentApp ? 403 : 401);
    }
  assert.equal(calls.length, 0);
});

test("proxy: every active role calls Anthropic with the organization key and nothing of the session", async () => {
  await setKey();
  for (const user of [admin, editor, reader]) {
    calls.length = 0;
    // Byte by byte: not parsed and written again.
    const body = `  ${JSON.stringify({ ...PROMPT, extra: "ñ" })}\n`;
    const result = await request(
      "POST",
      `${MESSAGES}?beta=true&key=x`,
      user,
      body,
      app,
      {
        "x-api-key": "attacker",
        Cookie: "a=b",
        Host: "evil.test",
        "anthropic-workspace-id": "wrkspc_attacker",
        "anthropic-dangerous-direct-browser-access": "true",
        "X-Stainless-Lang": "js",
      },
    );
    assert.equal(result.status, 200);
    assert.ok(result.text.includes("hola") && !result.text.includes(KEY));
    assert.match(result.headers.get("cache-control")!, /no-store/);
    const [{ url, init }] = calls;
    assert.equal(url, "https://api.anthropic.com/v1/messages");
    assert.equal(init.method, "POST");
    assert.equal(init.redirect, "error");
    assert.deepEqual(Object.fromEntries(new Headers(init.headers)), {
      "anthropic-version": "2026-10-21",
      authorization: `Bearer ${KEY}`,
      "content-type": "application/json",
    });
    assert.equal(Buffer.from(init.body as ArrayBuffer).toString(), body);
  }
  calls.length = 0;
  const foreign = await request("POST", MESSAGES, other, PROMPT);
  assert.equal(foreign.status, 409);
  assert.equal(foreign.body.type, "error");
  assert.equal(reasonOf(foreign.body), AI_PROXY_REASONS.keyMissing);
  assert.equal(
    (await request("POST", MESSAGES, undefined, PROMPT)).status,
    401,
  );
  assert.equal(calls.length, 0);
});

test("proxy headers: only a well-formed anthropic-version and anthropic-beta are forwarded", async () => {
  await setKey();
  const sent = async (headers: Record<string, string>) => {
    calls.length = 0;
    const result = await request(
      "POST",
      MESSAGES,
      editor,
      PROMPT,
      app,
      headers,
    );
    assert.equal(result.status, 200);
    const out = new Headers(calls[0].init.headers);
    return [out.get("anthropic-version"), out.get("anthropic-beta")];
  };
  assert.deepEqual(
    await sent({
      // Not the default: proves that the one of the caller is forwarded.
      "anthropic-version": "2023-06-01",
      "anthropic-beta": "compact-2026-09-04, task-budgets-2026-03-13",
    }),
    ["2023-06-01", "compact-2026-09-04,task-budgets-2026-03-13"],
  );
  for (const version of ["latest", "2023-06-01x", "2023-06-01, 2026-10-21"])
    assert.deepEqual(await sent({ "anthropic-version": version }), [
      "2026-10-21",
      null,
    ]);
  for (const beta of [
    "",
    "ok-2026-01-01,",
    "ok-2026-01-01,MAL",
    "a b",
    "x: y",
    "a".repeat(65),
    Array(20).fill("compact-2026-09-04").join(","),
  ])
    assert.equal((await sent({ "anthropic-beta": beta }))[1], null, beta);
});

test("proxy: models list and get, only paging parameters", async () => {
  await setKey();
  upstream = async () => Response.json({ data: [], has_more: false });
  const models = `${BASE}/v1/models`;
  await request(
    "GET",
    `${models}?limit=1000&after_id=claude-opus-5-5&key=x&lifecycle=retired`,
    reader,
  );
  await request("GET", `${models}?before_id=claude-haiku-5-5`, reader);
  await request("GET", `${models}/claude-opus-5-5?key=x`, reader);
  assert.deepEqual(
    calls.map((call) => call.url),
    [
      "https://api.anthropic.com/v1/models?limit=1000&after_id=claude-opus-5-5",
      "https://api.anthropic.com/v1/models?before_id=claude-haiku-5-5",
      "https://api.anthropic.com/v1/models/claude-opus-5-5",
    ],
  );
  assert.deepEqual([...new Headers(calls[0].init.headers).keys()].sort(), [
    "anthropic-version",
    "authorization",
  ]);
  for (const query of [
    "limit=99999",
    "limit=-1",
    "after_id=a%2Fb",
    "before_id=a%0d%0ab",
  ])
    assert.equal(
      (await request("GET", `${models}?${query}`, reader)).status,
      400,
      query,
    );
  assert.equal(calls.length, 3);
});

test("proxy allowlist: other methods, resources and traversal never reach Anthropic", async () => {
  await setKey();
  for (const [method, path] of [
    ["GET", MESSAGES],
    ["PUT", MESSAGES],
    ["DELETE", MESSAGES],
    ["POST", `${MESSAGES}/count_tokens`],
    ["POST", `${MESSAGES}/batches`],
    ["GET", `${MESSAGES}/batches`],
    ["POST", `${BASE}/v1/complete`],
    ["POST", `${BASE}/v1/files`],
    ["GET", `${BASE}/v1/files`],
    ["GET", `${BASE}/v1/organizations/api_keys`],
    ["POST", `${BASE}/v1/agents`],
    ["POST", `${BASE}/v2/messages`],
    ["POST", `${BASE}/messages`],
    ["GET", BASE],
    ["POST", `${BASE}//evil.test/v1/messages`],
    ["POST", `${BASE}/v1/models`],
    ["DELETE", `${BASE}/v1/models/claude-opus-5-5`],
    ["GET", `${BASE}/v1/models/..%2Ffiles`],
    ["GET", `${BASE}/v1/models/%2e%2e%2ffiles`],
    ["GET", `${BASE}/v1/models/a%2Fb`],
    ["GET", `${BASE}/v1/models/a..b`],
    ["GET", `${BASE}/v1/models/a%3Fkey=1`],
    ["GET", `${BASE}/v1/models/a%23b`],
    ["GET", `${BASE}/v1/models/a%0d%0ab`],
    ["GET", `${BASE}/v1/models/${"a".repeat(200)}`],
    ["GET", `${BASE}/v1/models/claude-opus-5-5/x`],
  ]) {
    const result = await request(
      method,
      path,
      editor,
      method === "GET" ? undefined : PROMPT,
    );
    assert.equal(result.status, 404, `${method} ${path}`);
  }
  assert.equal(
    (
      await request("POST", MESSAGES, editor, PROMPT, app, {
        "Content-Type": "text/plain",
      })
    ).status,
    415,
  );
  for (const body of ['{"texto-privado', "[]", "null", '"x"']) {
    const invalid = await request("POST", MESSAGES, editor, body);
    assert.equal(invalid.status, 400);
    assert.equal(invalid.body.error.type, "invalid_request_error");
    assert.ok(!invalid.text.includes("texto-privado"));
  }
  assert.equal(calls.length, 0);
});

test("body limit: a 20 MiB document in base64 fits, more than 32 MiB does not", async () => {
  await setKey();
  const data = "A".repeat(Math.ceil((20 * 1024 * 1024) / 3) * 4);
  const send = (payload: string) =>
    raw("POST", MESSAGES, editor, payload, app, {
      "Content-Length": String(payload.length),
    });
  const body = JSON.stringify({ ...PROMPT, data });
  assert.equal((await send(body)).status, 200);
  assert.equal(
    (calls[0].init.body as ArrayBuffer).byteLength,
    Buffer.byteLength(body),
  );
  assert.equal(
    (await send(" ".repeat(AI_PROXY_MAX_BODY_BYTES + 1))).status,
    413,
  );
});

test("errors: a rejected key is a 424, never a 401, and neither key nor upstream body leaks", async () => {
  await setKey();
  const rejected = [
    anthropicError(401, "authentication_error", `invalid x-api-key ${KEY}`),
    async () => new Response("no", { status: 401 }),
    anthropicError(402, "billing_error", "payment"),
    anthropicError(403, "permission_error", "Your API key cannot use this."),
    anthropicError(403, "billing_error", "x"),
    anthropicError(403, "permission_error", "x", {
      error_code: "organization_on_hold",
    }),
    anthropicError(
      400,
      "invalid_request_error",
      "Your credit balance is too low to access the Anthropic API.",
    ),
  ];
  for (const body of [PROMPT, STREAM]) {
    for (const answer of rejected) {
      upstream = answer;
      const result = await request("POST", MESSAGES, editor, body);
      assert.equal(result.status, 424);
      assert.deepEqual(
        result.body,
        anthropicErrorBody(
          "organization_key_error",
          "Anthropic rechazó la clave de IA de la organización.",
          AI_PROXY_REASONS.keyRejected,
        ),
      );
    }
    // The rest keeps status and type, so the client policy is the same as with a local key.
    for (const [status, type] of [
      [400, "invalid_request_error"],
      [403, "permission_error"],
      [404, "not_found_error"],
      [413, "request_too_large"],
      [429, "rate_limit_error"],
      [500, "api_error"],
      [529, "overloaded_error"],
    ] as const) {
      upstream = anthropicError(
        status,
        type,
        `detalle ${KEY} y sk-ant-otra-clave-0123456789 fin`,
        { error_code: "some_code", secret: "cuerpo-interno" },
      );
      const result = await request("POST", MESSAGES, editor, body);
      assert.equal(result.status, status);
      assert.deepEqual(
        result.body,
        anthropicErrorBody(type, "detalle [clave] y [clave] fin", "some_code"),
      );
    }
    upstream = async () => new Response(`<html>${KEY}</html>`, { status: 502 });
    const html = await request("POST", MESSAGES, editor, body);
    assert.equal(html.status, 502);
    assert.equal(html.body.error.type, "api_error");
    assert.ok(!html.text.includes(KEY) && !html.text.includes("html"));
    // Also what `redirect: "error"` throws.
    upstream = async () => {
      throw new TypeError(`fetch failed ${KEY}`);
    };
    const network = await request("POST", MESSAGES, editor, body);
    assert.equal(network.status, 502);
    assert.equal(network.body.type, "error");
    assert.ok(!network.text.includes(KEY));
  }
  upstream = async () => okJson(`${KEY} sk-ant-otra-clave-0123456789`);
  const echoed = await request("POST", MESSAGES, editor, PROMPT);
  assert.equal(echoed.body.content[0].text, "[clave] [clave]");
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
    const logged = makeApp({}, { logging: true });
    const { body } = await request("GET", STATUS, admin, undefined, logged);
    await request(
      "PUT",
      STATUS,
      admin,
      { apiKey: KEY, baseVersion: body.version },
      logged,
    );
    await request("GET", `${STATUS}/reveal`, admin, undefined, logged);
    const prompt = { ...PROMPT, system: "texto-privado" };
    await request("POST", MESSAGES, editor, prompt, logged);
    await request("POST", MESSAGES, editor, '{"texto-privado', logged);
    upstream = async () => {
      throw new TypeError(`boom ${KEY} texto-privado`);
    };
    await request("POST", MESSAGES, editor, prompt, logged);
  } finally {
    Object.assign(console, original);
  }
  const all = lines.join("\n");
  assert.ok(lines.length > 0);
  assert.ok(!all.includes(KEY) && !all.includes("texto-privado"), all);
});

test("limits: per user rate and concurrency with Retry-After, released when a call ends", async () => {
  await setKey();
  const limited = makeApp({ ratePerMinute: 4, concurrentPerUser: 1 });
  let release!: () => void;
  upstream = () =>
    new Promise((resolve) => (release = () => resolve(okJson())));
  const call = (user = editor) =>
    request("POST", MESSAGES, user, PROMPT, limited);
  const first = call();
  while (!calls.length) await new Promise((r) => setTimeout(r, 5));
  const second = await call();
  assert.equal(second.status, 429);
  assert.equal(second.body.error.type, "rate_limit_error");
  assert.equal(reasonOf(second.body), AI_PROXY_REASONS.busy);
  assert.ok(Number(second.headers.get("retry-after")) > 0);
  release();
  assert.equal((await first).status, 200);
  upstream = async () => okJson();
  assert.equal((await call()).status, 200);
  // A rejected body also frees its slot.
  assert.equal(
    (await request("POST", MESSAGES, editor, "[]", limited)).status,
    400,
  );
  const over = await call();
  assert.equal(over.status, 429);
  assert.ok(Number(over.headers.get("retry-after")) > 0);
  assert.equal((await call(reader)).status, 200);
});

test("CORS and client version: the web preflight allows the two headers and an unidentified client gets 426", async () => {
  const preflight = await app.request(MESSAGES, {
    method: "OPTIONS",
    headers: {
      Origin: "https://web.example.test",
      "Access-Control-Request-Method": "POST",
    },
  });
  assert.equal(preflight.status, 204);
  assert.deepEqual(
    preflight.headers
      .get("access-control-allow-headers")!
      .toLowerCase()
      .split(",")
      .sort(),
    [
      "anthropic-beta",
      "anthropic-version",
      "authorization",
      "content-type",
      "x-solarsim-client",
    ],
  );
  const bare = primaryFollowsRequest(
    createApp({
      pool,
      jwtSecret: secret,
      logging: false,
      anthropicProxy: { fetch: transport },
    }),
    pool,
  );
  for (const path of [ALL, STATUS, `${BASE}/v1/models`])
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

test("stream: decided by the body, and events arrive as they are produced", async () => {
  await setKey();
  let push!: (text: string) => void, end!: () => void;
  upstream = async () =>
    new Response(
      new ReadableStream({
        start(controller) {
          push = (text) => controller.enqueue(new TextEncoder().encode(text));
          end = () => controller.close();
        },
      }),
      { headers: { "X-Upstream": "1" } },
    );
  const response = await raw("POST", MESSAGES, editor, STREAM);
  assert.match(response.headers.get("content-type")!, /^text\/event-stream/);
  assert.match(
    response.headers.get("cache-control")!,
    /no-store.*no-transform/,
  );
  assert.equal(response.headers.get("x-accel-buffering"), "no");
  assert.equal(response.headers.get("x-upstream"), null);
  const body = response.body!.getReader();
  const decoder = new TextDecoder();
  for (const text of [
    event("message_start", { t: "ñ" }),
    event("content_block_delta", { n: 1 }),
  ]) {
    push(text);
    assert.equal(decoder.decode((await body.read()).value), text);
  }
  end();
  assert.equal((await body.read()).done, true);
  for (const stream of [false, "true", 1, undefined]) {
    upstream = async () => okJson();
    const unary = await request("POST", MESSAGES, editor, {
      ...PROMPT,
      stream,
    });
    assert.match(unary.headers.get("content-type")!, /^application\/json/);
  }
});

test("stream: the key, and anything like one, is scrubbed at every chunk boundary", async () => {
  await setKey();
  const patient = makeApp({ ratePerMinute: 10_000 });
  const stranger = "sk-ant-otra-clave-0123456789";
  const source = `data: {"a":"tasks ${KEY}","b":"${stranger}","c":"sk-ant-x"}\n\n`;
  const clean = `data: {"a":"tasks [clave]","b":"[clave]","c":"sk-ant-x"}\n\n`;
  const through = async (...chunks: string[]) => {
    upstream = async () => chunked(...chunks);
    return (await request("POST", MESSAGES, editor, STREAM, patient)).text;
  };
  for (let cut = 1; cut < source.length; cut++)
    assert.equal(
      await through(source.slice(0, cut), source.slice(cut)),
      clean,
      `cut at ${cut}`,
    );
  assert.equal(await through(...source), clean);
  // A key at the very end, and a run longer than any key: masked without holding it all in memory.
  assert.equal(
    await through("x ", KEY.slice(0, 20), KEY.slice(20)),
    "x [clave]",
  );
  assert.equal(
    await through("x sk-ant-", "a".repeat(2000), "b".repeat(2000), "b! fin"),
    "x [clave]! fin",
  );
  assert.equal(await through("compras", " y más"), "compras y más");
});

test("slow first byte: heartbeats, and a late error travels as an Anthropic error event", async () => {
  await setKey();
  const patient = makeApp({ firstByteGraceMs: 30, heartbeatMs: 20 });
  const call = () => request("POST", MESSAGES, editor, STREAM, patient);
  upstream = later(150, () => chunked(event("message_stop")));
  const ok = await call();
  assert.equal(ok.status, 200);
  assert.match(
    ok.text,
    /^(: ping\n\n)+event: message_stop\ndata: \{"type":"message_stop"\}\n\n$/,
  );
  const lateEvent = async (answer: Upstream) => {
    upstream = answer;
    const late = await call();
    assert.equal(late.status, 200);
    assert.ok(!late.text.includes(KEY));
    const match = late.text.match(
      /^(?:: ping\n\n)+event: error\ndata: (.+)\n\n$/,
    );
    assert.ok(match, late.text);
    return JSON.parse(match[1]);
  };
  const rejected = await lateEvent(
    later(150, anthropicError(401, "authentication_error", KEY)),
  );
  assert.equal(rejected.type, "error");
  assert.equal(rejected.error.type, "organization_key_error");
  assert.equal(reasonOf(rejected), AI_PROXY_REASONS.keyRejected);
  const overloaded = await lateEvent(
    later(150, anthropicError(529, "overloaded_error", "Overloaded")),
  );
  assert.deepEqual(
    overloaded,
    anthropicErrorBody("overloaded_error", "Overloaded"),
  );
  const network = await lateEvent(
    later(150, () => Promise.reject(new TypeError(`boom ${KEY}`))),
  );
  assert.equal(network.error.type, "api_error");
});

test("a stream that breaks: an error event between events, a broken connection inside one", async () => {
  await setKey();
  const first = event("message_start");
  upstream = async () => chunked(first, new Error(`boom ${KEY}`));
  const broken = await request("POST", MESSAGES, editor, STREAM);
  assert.ok(broken.text.startsWith(`${first}event: error\ndata: {`));
  assert.ok(broken.text.endsWith("}\n\n") && !broken.text.includes(KEY));
  upstream = async () => chunked(first, "event: mess", new Error("boom"));
  await assert.rejects(request("POST", MESSAGES, editor, STREAM));
  // Both released their slot.
  const single = makeApp({ concurrentPerUser: 1 });
  for (let i = 0; i < 3; i++)
    await assert.rejects(request("POST", MESSAGES, editor, STREAM, single));
});

test("deadlines: a call without streaming answers 504 and cancels Anthropic; a stream has its own", async () => {
  await setKey();
  const impatient = makeApp({ unaryTimeoutMs: 40, streamTimeoutMs: 400 });
  upstream = (_url, init) =>
    new Promise((_resolve, reject) =>
      init.signal!.addEventListener("abort", () => reject(init.signal!.reason)),
    );
  const timeout = await request("POST", MESSAGES, editor, PROMPT, impatient);
  assert.equal(timeout.status, 504);
  assert.equal(timeout.body.error.type, "timeout_error");
  assert.equal(calls.at(-1)!.init.signal!.aborted, true);
  const started = Date.now();
  const stream = await request("POST", MESSAGES, editor, STREAM, impatient);
  assert.equal(stream.status, 504);
  assert.ok(Date.now() - started >= 300);
});

test("heartbeats never split an event that is half sent", async () => {
  await setKey();
  const patient = makeApp({ heartbeatMs: 15 });
  upstream = async () =>
    new Response(
      new ReadableStream({
        async start(controller) {
          const send = (text: string) =>
            controller.enqueue(new TextEncoder().encode(text));
          const wait = () => new Promise((r) => setTimeout(r, 80));
          send('event: a\ndata: {"a":');
          await wait();
          send("1}\n\n");
          await wait();
          send('event: b\ndata: {"b":2}\n\n');
          controller.close();
        },
      }),
    );
  const result = await request("POST", MESSAGES, editor, STREAM, patient);
  assert.match(
    result.text,
    /^event: a\ndata: \{"a":1\}\n\n(: ping\n\n)+event: b\ndata: \{"b":2\}\n\n$/,
  );
});

test("abort over real HTTP: closing the client cancels Anthropic before and during the stream", async () => {
  await setKey();
  const seen: { closed: Promise<unknown> }[] = [];
  let streaming = false;
  const anthropic = createServer((req: IncomingMessage, res) => {
    req.resume();
    seen.push({ closed: once(res, "close") });
    if (!streaming) return; // never answers: the client leaves while waiting for the first byte
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.write(event("message_start"));
  }).listen(0, "127.0.0.1");
  await once(anthropic, "listening");
  const port = (anthropic.address() as AddressInfo).port;
  const live = primaryFollowsRequest(
    createApp({
      pool,
      jwtSecret: secret,
      logging: false,
      anthropicProxy: {
        concurrentPerUser: 1,
        fetch: ((url: string, init: RequestInit) =>
          fetch(
            url.replace(
              "https://api.anthropic.com",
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
    fetch(`${origin}${MESSAGES}`, {
      method: "POST",
      signal,
      headers: {
        Authorization: `Bearer ${editor.token}`,
        "Content-Type": "application/json",
        "X-SolarSim-Client": "web/2.16.0",
      },
      body: JSON.stringify(STREAM),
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
    assert.match(
      new TextDecoder().decode((await body.read()).value),
      /message_start/,
    );
    midway.abort();
    await within(seen.at(-1)!.closed);
  } finally {
    server.close();
    anthropic.closeAllConnections();
    anthropic.close();
  }
});
