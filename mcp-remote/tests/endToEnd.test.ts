import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createAccount, provisionRole, seedOrganization } from "../../server/tests/helpers/accounts.js";
import { call, startApi, type App, type TestApi } from "../../server/tests/helpers/api.js";
import { asClient } from "../../server/tests/helpers/clientHeader.js";
import { createMcpApp } from "../src/app.js";
import { testConfig } from "./helpers.js";

/**
 * Real API (throwaway PostgreSQL in Docker) + real MCP service + the official MCP SDK client.
 * No network: both apps are wired through in-memory fetch.
 */
const MCP_URL = "https://mcp.example.test/mcp";
const ISSUER = "https://api.example.test";
let harness: TestApi;
let api: App;
let mcp: ReturnType<typeof createMcpApp>;
let editor: any;
let reader: any;
let catalog: any;

const apiFetch = ((input: any, init?: RequestInit) => api.request(String(input), init)) as typeof fetch;
const mcpFetch = ((input: any, init?: RequestInit) => mcp.request(String(input), init)) as typeof fetch;
const desktop = { "X-SolarSim-Client": "desktop/2.7.4", "Content-Type": "application/json" };
const apiCall = (method: string, path: string, token?: string, body?: unknown) =>
  call(api, method, path, token, body, desktop);
async function connect(token: string) {
  const client = new Client({ name: "e2e-agent", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(MCP_URL), {
    fetch: mcpFetch,
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  await client.connect(transport);
  return client;
}
const structured = (result: any) => result.structuredContent as any;

before(
  async () => {
    harness = await startApi("solarsim-mcp-e2e", {
      migrations: 1,
      primaryFollows: false,
      app: { agentAccess: { enabled: true, mcpUrl: MCP_URL, oauth: { issuer: ISSUER } } },
    });
    api = harness.bare;
    const config = testConfig({ maxBodyBytes: 256 * 1024 });
    mcp = createMcpApp({ config, fetch: apiFetch, identityTtlMs: 0 });
    // Public registration is closed: the primary organization and its ADMIN are seeded in the database.
    const organization = await seedOrganization(harness.pool, { name: "e2e — Organización", primary: true });
    const seeded = await createAccount(harness.pool, {
      organizationId: organization.id,
      email: "e2e-admin@example.test",
      name: "e2e-admin",
      role: "ADMIN",
      password: "isolated-password",
    });
    const signIn = await apiCall("POST", "/api/auth/login", undefined, {
      email: seeded.email,
      password: "isolated-password",
    });
    assert.equal(signIn.status, 200);
    const admin = { ...signIn.body.user, token: signIn.body.token };
    // The ADMIN creates each account; its owner replaces the temporary password on first sign-in.
    const desktopApi = asClient(api, desktop["X-SolarSim-Client"]);
    editor = await provisionRole(desktopApi, admin, "EDITOR", "e2e-editor");
    reader = await provisionRole(desktopApi, admin, "LECTOR", "e2e-reader");
    catalog = await provisionRole(desktopApi, admin, "CATALOGO", "e2e-catalog");
    const pushed = await apiCall("POST", "/api/sync/push", editor.token, {
      projects: [
        {
          id: "e2e-p1",
          client: { name: "Hotel Brisa", projectId: "SP-77", province: "Puerto Plata" },
          specs: { panels: [] },
          status: "Draft",
        },
      ],
    });
    assert.equal(pushed.status, 200);
  },
  { timeout: 120000 },
);
after(() => harness?.database.stop());

test("SDK oficial: token personal de escritura, herramientas y efectos en la API", async () => {
  const created = await apiCall("POST", "/api/agent-access/grants", editor.token, {
    name: "e2e",
    scope: "write",
    expiresInDays: 30,
  });
  const client = await connect(created.body.token);
  assert.equal(client.getServerVersion()?.name, "solarsim-remote");
  assert.match(client.getInstructions() ?? "", /MCP remoto/);
  const { tools } = await client.listTools();
  assert.ok(tools.some((t) => t.name === "create_client"));
  assert.ok(!tools.some((t) => t.name === "move_proposal_to_trash"));

  const search = await client.callTool({ name: "search_projects", arguments: { query: "brisa" } });
  assert.equal(structured(search).data.projects[0].id, "e2e-p1");
  const project = structured(await client.callTool({ name: "get_project", arguments: { id: "e2e-p1" } })).data;
  assert.equal(project.client.name, "Hotel Brisa");
  assert.ok(project.equipment.panels);

  const made = await client.callTool({
    name: "create_client",
    arguments: { name: "Hotel Brisa SRL", taxId: "1-31-12345-6" },
  });
  assert.equal(structured(made).status, "applied");
  const clientId = structured(made).data.clientId;
  const linked = await client.callTool({
    name: "link_proposal_to_client",
    arguments: { proposalId: "e2e-p1", clientId },
  });
  assert.equal(structured(linked).status, "applied");
  const detail = structured(await client.callTool({ name: "get_client", arguments: { id: clientId } })).data;
  assert.equal(detail.summary.total, 1);
  assert.equal(detail.proposals[0].printedName, "Hotel Brisa");
  const found = structured(await client.callTool({ name: "search_clients", arguments: { query: "131123456" } })).data;
  assert.equal(found.clients[0].id, clientId);
  const updated = await client.callTool({ name: "update_client", arguments: { id: clientId, phone: "809-555-0101" } });
  assert.equal(structured(updated).data.client.phone, "809-555-0101");

  // The desktop sees the same data through its normal pull, with the version bumped by the API.
  const pull = await apiCall("POST", "/api/sync/pull", editor.token, {});
  assert.equal(pull.body.projects.find((p: any) => p.id === "e2e-p1").clientId, clientId);
  const guarded = await client.callTool({ name: "delete_client", arguments: { id: clientId } });
  assert.equal(structured(guarded).code, "confirmation_required");
  const activity = await apiCall("GET", "/api/agent-access/activity", editor.token);
  const tools_ = activity.body.activity.map((a: any) => a.tool);
  for (const tool of ["create_client", "link_proposal_to_client", "update_client", "search_projects"])
    assert.ok(tools_.includes(tool), tool);
  assert.equal(activity.body.activity[0].clientLabel, "e2e-agent");
  await client.close();
});

test("SDK oficial: un lector solo consulta aunque pida escribir", async () => {
  const created = await apiCall("POST", "/api/agent-access/grants", reader.token, {
    name: "e2e-r",
    scope: "read",
    expiresInDays: 30,
  });
  const client = await connect(created.body.token);
  const { tools } = await client.listTools();
  assert.ok(tools.length > 0 && tools.every((t) => t.annotations?.readOnlyHint === true));
  const denied = await client.callTool({ name: "create_client", arguments: { name: "No" } });
  assert.equal(denied.isError, true);

  // ADR 0006: the editor records prices from the desktop; the reader's agent reads history and generic price.
  const saved = await apiCall("POST", "/api/equipment/batch", editor.token, {
    items: [
      {
        id: "e2e-eq-1",
        type: "panel",
        brand: "Marca",
        modelSeries: "Serie",
        displayName: "Panel e2e",
        powerW: 600,
        supplierPrices: [],
      },
    ],
  });
  assert.equal(saved.status, 200);
  const priced = await apiCall("POST", "/api/equipment-prices/batch", editor.token, {
    observations: [
      {
        id: "po-00000000-0000-4000-8000-0000000e2e01",
        equipmentId: "e2e-eq-1",
        kind: "observation",
        priceUSD: 100,
        source: "supplier_offer",
        supplierName: "Proveedor A",
        observedAt: "2026-03-10T12:00:00.000Z",
      },
      {
        id: "po-00000000-0000-4000-8000-0000000e2e02",
        equipmentId: "e2e-eq-1",
        kind: "generic",
        priceUSD: 98,
        source: "manual",
        observedAt: "2026-03-11T12:00:00.000Z",
      },
    ],
    voids: [],
  });
  assert.equal(priced.status, 200);
  const history = structured(
    await client.callTool({ name: "get_price_history", arguments: { equipmentId: "e2e-eq-1" } }),
  );
  assert.equal(history.status, "ok");
  assert.equal(history.data.records.length, 2);
  assert.equal(history.data.genericPrice.priceUSD, 98);
  assert.equal(history.data.records[1].author, "e2e-editor");
  assert.equal(history.data.stats.byCalendarMonth[2].avg, 100);
  const detail = structured(await client.callTool({ name: "get_equipment", arguments: { id: "e2e-eq-1" } }));
  assert.equal(detail.data.genericPriceUSD, 98);
  await client.close();
  await apiCall("DELETE", `/api/agent-access/grants/${created.body.grant.id}`, reader.token);
  await assert.rejects(connect(created.body.token), "a revoked token cannot even initialize");
});

test("SDK oficial: una cuenta CATALOGO solo ve catálogo y tarifas", async () => {
  const created = await apiCall("POST", "/api/agent-access/grants", catalog.token, {
    name: "e2e-c",
    scope: "write",
    expiresInDays: 30,
  });
  assert.equal(created.status, 201);
  const client = await connect(created.body.token);
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((t) => t.name).sort(), [
    "get_equipment",
    "get_price_history",
    "get_tariffs",
    "list_supplier_offers",
    "search_equipment",
  ]);
  for (const [name, args] of [
    ["search_projects", { query: "brisa" }],
    ["get_project", { id: "e2e-p1" }],
    ["search_clients", { query: "" }],
    ["create_client", { name: "No" }],
  ] as const) {
    const denied = await client.callTool({ name, arguments: args });
    assert.equal(denied.isError, true, name);
    assert.equal(structured(denied).code, "module_forbidden", name);
  }
  const equipment = structured(await client.callTool({ name: "search_equipment", arguments: { query: "" } }));
  assert.equal(equipment.status, "ok");
  const tariffs = structured(await client.callTool({ name: "get_tariffs", arguments: {} }));
  assert.equal(tariffs.status, "ok");
  // Nada de lo denegado llegó a la API: el registro de actividad solo tiene herramientas de catálogo y tarifas.
  const activity = await apiCall("GET", "/api/agent-access/activity", catalog.token);
  const used = new Set(activity.body.activity.map((a: any) => a.tool));
  assert.ok(used.has("search_equipment") && used.has("get_tariffs"));
  for (const tool of ["search_projects", "get_project", "search_clients", "create_client"])
    assert.ok(!used.has(tool), tool);
  await client.close();
});

test("OAuth de extremo a extremo: descubrimiento, registro, consentimiento y uso del token", async () => {
  // 1. Unauthenticated request → 401 pointing at the protected resource metadata.
  const first = await mcp.request(MCP_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "chatgpt", version: "1" } },
    }),
  });
  assert.equal(first.status, 401);
  const metadataUrl = /resource_metadata="([^"]+)"/.exec(first.headers.get("WWW-Authenticate")!)![1];
  const prm: any = await (await mcp.request(metadataUrl)).json();
  assert.equal(prm.resource, MCP_URL);
  // 2. Authorization server metadata on the API.
  const as: any = await (
    await api.request(`${prm.authorization_servers[0]}/.well-known/oauth-authorization-server`)
  ).json();
  // 3. Dynamic registration, consent, code, token.
  const reg: any = await (
    await api.request(as.registration_endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_name: "ChatGPT",
        redirect_uris: ["https://chatgpt.com/connector_platform_oauth_redirect"],
      }),
    })
  ).json();
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const query = {
    client_id: reg.client_id,
    redirect_uri: reg.redirect_uris[0],
    response_type: "code",
    code_challenge: challenge,
    code_challenge_method: "S256",
    state: "xyz",
    scope: "solarsim:read solarsim:write",
    resource: MCP_URL,
  };
  // The browser loads the consent page (anti-CSRF cookie + hidden field), then submits it.
  const page = await api.request(`${as.authorization_endpoint}?${new URLSearchParams(query)}`);
  const csrf = /name="csrf" value="([^"]+)"/.exec(await page.text())![1];
  const cookie = page.headers.get("set-cookie")!.split(";")[0];
  const form = new URLSearchParams({
    ...query,
    csrf,
    decision: "allow",
    email: "e2e-editor@example.test",
    password: "isolated-password",
    grant_scope: "write",
  });
  const consent = await api.request(as.authorization_endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Cookie: cookie },
    body: form.toString(),
  });
  const code = new URL(consent.headers.get("location")!).searchParams.get("code")!;
  const tokens: any = await (
    await api.request(as.token_endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        client_id: reg.client_id,
        redirect_uri: reg.redirect_uris[0],
        code_verifier: verifier,
        resource: MCP_URL,
      }).toString(),
    })
  ).json();
  // 4. The access token works through the MCP service.
  const client = await connect(tokens.access_token);
  const result = await client.callTool({ name: "search_projects", arguments: { query: "" } });
  assert.equal(structured(result).status, "ok");
  await client.close();
});
