import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type pg from "pg";
import { call, startApi, type App, type TestApi } from "./helpers/api.js";
import { login, provisionRole, seedAdmin } from "./helpers/accounts.js";
import { Hono } from "hono";
import { orgRoutes, registeredRoutes } from "../src/http/orgRoute.js";
import { resolveMembership } from "../src/membership.js";
import type { AuthUser } from "../src/dependencies.js";
import { describeAccess } from "../src/http/access.js";
import { ROLE_MODULE_DEFAULTS } from "../../shared/permissions.js";

// Permisos por módulo (ADR 0016, migración 019): cada ruta de organización declara qué módulo y nivel exige, la API
// relee rol y excepciones en cada petición (sin volver a iniciar sesión) y un 403 de módulo lleva `module_forbidden`.

const MCP_URL = "https://mcp.example.test/mcp";
const AGENT = "mcp-remote/2.21.0";
let api: TestApi;
let pool: pg.Pool;
let app: App;
let admin: any, editor: any, reader: any, catalog: any;

const request = (method: string, path: string, token?: string, body?: unknown, headers?: Record<string, string>) =>
  call(app, method, path, token, body, headers);
const asAgent = (method: string, path: string, token: string, body?: unknown) =>
  request(method, path, token, body, { "X-SolarSim-Client": AGENT });
const proposal = (id: string) => ({
  id,
  status: "Draft",
  client: { name: "Hotel Caribe", projectId: `SP-${id}`, province: "Santo Domingo" },
  specs: { panels: [{ id: "g1", brandModel: "Jinko 580", powerW: 580, count: 20, unitPriceUSD: 95 }], inverters: [] },
  monthlyConsumption: Array(12).fill(1000),
});
const priceRecord = (source: string, equipmentId = "eq-perm-panel") => ({
  id: `po-${crypto.randomUUID()}`,
  equipmentId,
  kind: "observation",
  priceUSD: 90,
  source,
  observedAt: new Date().toISOString(),
});
/** Sets the stored exceptions of an account as an ADMIN does (`PATCH /api/users/:id`, CAS). */
async function setOverrides(user: { id: string }, permissionOverrides: unknown) {
  const { version } = (await pool.query("SELECT version FROM users WHERE id=$1", [user.id])).rows[0];
  const r = await request("PATCH", `/api/users/${user.id}`, admin.token, { baseVersion: version, permissionOverrides });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.user;
}
async function grant(user: { token: string }, scope: "read" | "write") {
  const r = await request("POST", "/api/agent-access/grants", user.token, { name: "Agente", scope, expiresInDays: 30 });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body.token as string;
}
const forbidden = (r: { status: number; body: any }, label: string) => {
  assert.equal(r.status, 403, `${label}: ${JSON.stringify(r.body)}`);
  assert.equal(r.body.code, "module_forbidden", label);
};

before(
  async () => {
    api = await startApi("solarsim-module-permissions", {
      migrations: 2,
      app: { agentAccess: { enabled: true, mcpUrl: MCP_URL } },
    });
    ({ pool, app } = api);
    admin = await seedAdmin(pool, app, "perm-admin");
    editor = await provisionRole(app, admin, "EDITOR", "perm-editor");
    reader = await provisionRole(app, admin, "LECTOR", "perm-reader");
    catalog = await provisionRole(app, admin, "CATALOGO", "perm-catalog");
    const pushed = await request("POST", "/api/sync/push", editor.token, { projects: [proposal("perm-p1")] });
    assert.equal(pushed.status, 200, JSON.stringify(pushed.body));
    const items = [{ id: "eq-perm-panel", type: "panel", brand: "Jinko", model: "580", powerW: 580 }];
    const equipment = await request("POST", "/api/equipment/batch", editor.token, { items });
    assert.equal(equipment.status, 200, JSON.stringify(equipment.body));
  },
  { timeout: 120000 },
);
after(() => api?.database.stop());

/** What each organization route requires. A new route must be added here with its module and level. */
const EXPECTED: Record<string, string> = {
  "POST /api/sync/pull": "proposals:view",
  "GET /api/projects": "proposals:view",
  "GET /api/projects/:id": "proposals:view",
  "GET /api/projects/:id/history": "proposals:view",
  "GET /api/projects/:id/attachments": "proposals:view",
  "GET /api/notifications": "proposals:view",
  "PATCH /api/notifications/mark-read": "proposals:edit",
  "POST /api/auth/share-history-authorization": "proposals:view",
  "POST /api/sync/push": "proposals:edit",
  "DELETE /api/projects/:id": "proposals:edit",
  "POST /api/projects/:id/restore": "proposals:edit",
  "DELETE /api/trash": "proposals:edit",
  "POST /api/projects/:id/history/:entryId/restore": "proposals:edit",
  "PUT /api/projects/:id/attachments/:attachmentId": "proposals:edit",
  "POST /api/auth/share-authorization": "proposals:edit",
  // Plus ADMIN, checked by the route (403 admin_only): proposalLock.test.ts.
  "PUT /api/projects/:id/lock": "proposals:edit",
  "PUT /api/projects/:id/client-link": "allOf(proposals:edit,clients:view)",
  "GET /api/clients": "clients:view",
  "PUT /api/clients/:id": "clients:edit",
  "DELETE /api/clients/:id": "clients:edit",
  "GET /api/quotations": "quotations:view",
  "PUT /api/quotations/:id": "quotations:edit",
  "DELETE /api/quotations/:id": "quotations:edit",
  "GET /api/quotation-templates": "quotations:view",
  "PUT /api/quotation-templates/:id": "quotations:edit",
  "DELETE /api/quotation-templates/:id": "quotations:edit",
  "GET /api/quotation-signatures": "quotations:view",
  "PUT /api/quotation-signatures/:id": "quotations:edit",
  "DELETE /api/quotation-signatures/:id": "quotations:edit",
  "GET /api/folders": "anyOf(proposals:view,quotations:view)",
  "PUT /api/folders/:id": "anyOf(proposals:edit,quotations:edit)",
  "DELETE /api/folders/:id": "anyOf(proposals:edit,quotations:edit)",
  "GET /api/equipment": "catalog:view",
  "POST /api/equipment/batch": "catalog:edit",
  "DELETE /api/equipment/:id": "catalog:edit",
  "GET /api/equipment-prices": "catalog:view",
  "GET /api/equipment-prices/generic": "catalog:view",
  "POST /api/equipment-prices/batch": "anyOf(catalog:edit,proposals:edit)",
  "POST /api/equipment-assets": "catalog:edit",
  "GET /api/equipment-assets/:id": "catalog:view",
  "GET /api/tariffs": "tariffs:view",
  "POST /api/tariffs/sync": "tariffs:edit",
  "GET /api/document-assets/:sha256": "anyOf(proposals:view,quotations:view,clients:view)",
  "GET /api/document-assets/:sha256/file": "anyOf(proposals:view,quotations:view,clients:view)",
  "POST /api/document-assets": "anyOf(proposals:edit,quotations:edit,clients:edit)",
};
/** Routes outside the modules: unchanged by migration 019 (session, profile, organization, users, AI, agents). */
const UNCHANGED = new Set([
  "GET /api/users",
  "POST /api/users",
  "PATCH /api/users/:id",
  "POST /api/users/:id/reset-password",
  "DELETE /api/users/:id",
  "GET /api/organizations",
  "POST /api/auth/switch-organization",
  "GET /api/organization/profile",
  "PATCH /api/organization/profile",
  "GET /api/organization/features",
  "PATCH /api/organization/features",
  "POST /api/auth/password",
  "GET /api/me/profile",
  "PATCH /api/me/profile",
  "GET /api/bootstrap",
  "GET /api/agent-access/status",
  "GET /api/agent-access/whoami",
  "GET /api/agent-access/grants",
  "POST /api/agent-access/grants",
  "DELETE /api/agent-access/grants/:id",
  "GET /api/agent-access/activity",
]);

test("guarda del registro: toda ruta de organización declara su acceso y la tabla de módulos se cumple", () => {
  const routes = registeredRoutes(api.bare);
  assert.ok(routes.length > 50, "el registro lista las rutas");
  const seen = new Map(routes.map((route) => [`${route.method} ${route.path}`, describeAccess(route.access)]));
  for (const [key, access] of seen) {
    if (key.includes("/ai-key")) {
      assert.ok(access === "member" || access === "admin", key);
      continue;
    }
    if (UNCHANGED.has(key)) {
      assert.ok(access === "member" || access === "admin", `${key} no es de un módulo`);
      continue;
    }
    assert.ok(key in EXPECTED, `${key} no está en la tabla de permisos por módulo (exige ${access})`);
    assert.equal(access, EXPECTED[key], key);
  }
  for (const key of Object.keys(EXPECTED)) assert.ok(seen.has(key), `${key} ya no está registrada`);
  for (const key of ["POST /api/users", "PATCH /api/users/:id", "PATCH /api/organization/profile"])
    assert.equal(seen.get(key), "admin", key);
});

test("la sesión lleva los permisos efectivos: login, /me, /refresh, /bootstrap y la lista de cuentas", async () => {
  const signed = await login(app, "perm-catalog@example.test");
  assert.equal(signed.status, 200);
  assert.equal(signed.body.user.role, "CATALOGO");
  assert.deepEqual(signed.body.user.permissions, ROLE_MODULE_DEFAULTS.CATALOGO);
  for (const [method, path] of [
    ["GET", "/api/auth/me"],
    ["POST", "/api/auth/refresh"],
  ]) {
    const r = await request(method, path, catalog.token);
    assert.equal(r.status, 200, path);
    assert.deepEqual(r.body.user.permissions, ROLE_MODULE_DEFAULTS.CATALOGO, path);
  }
  const boot = await request("GET", "/api/bootstrap", catalog.token);
  assert.equal(boot.status, 200);
  assert.deepEqual(boot.body.user.permissions, ROLE_MODULE_DEFAULTS.CATALOGO);
  assert.equal(boot.body.account.role, "CATALOGO");
  const list = await request("GET", "/api/users", admin.token);
  const entry = list.body.users.find((u: any) => u.id === catalog.id);
  assert.equal(entry.role, "CATALOGO");
  assert.deepEqual(entry.permissions, ROLE_MODULE_DEFAULTS.CATALOGO);
  assert.deepEqual(entry.permissionOverrides, {});
  const editorEntry = list.body.users.find((u: any) => u.id === editor.id);
  assert.deepEqual(editorEntry.permissions, ROLE_MODULE_DEFAULTS.EDITOR);
});

test("CATALOGO: 403 module_forbidden en propuestas, clientes, cotizaciones, notificaciones y publicación", async () => {
  const t = catalog.token;
  forbidden(await request("POST", "/api/sync/pull", t, {}), "pull");
  forbidden(await request("GET", "/api/projects", t), "búsqueda");
  forbidden(await request("GET", "/api/projects/perm-p1", t), "propuesta");
  forbidden(await request("GET", "/api/projects/perm-p1/history", t), "historial");
  forbidden(await request("GET", "/api/projects/perm-p1/attachments", t), "anexos");
  forbidden(await request("POST", "/api/sync/push", t, { projects: [proposal("perm-catalog-push")] }), "push");
  forbidden(await request("DELETE", "/api/projects/perm-p1?baseVersion=1", t), "papelera");
  forbidden(await request("GET", "/api/clients", t), "clientes");
  forbidden(await request("PUT", "/api/clients/perm-c1", t, { name: "X", baseVersion: 0 }), "cliente");
  forbidden(await request("GET", "/api/quotations", t), "cotizaciones");
  forbidden(await request("GET", "/api/quotation-templates", t), "plantillas");
  forbidden(await request("GET", "/api/folders", t), "carpetas");
  forbidden(await request("GET", "/api/notifications", t), "notificaciones");
  forbidden(await request("PATCH", "/api/notifications/mark-read", t), "marcar leídas");
  forbidden(await request("POST", "/api/auth/share-authorization", t), "publicar");
  forbidden(await request("POST", "/api/auth/share-history-authorization", t), "historial de enlaces");
  // Nothing of the proposal leaked through the refused pull.
  const unread = await pool.query("SELECT count(*)::int AS n FROM team_notifications WHERE read");
  assert.equal(unread.rows[0].n, 0, "marcar leídas no escribió");
});

test("CATALOGO: 200 en catálogo, precios de proveedor, fichas y tarifas", async () => {
  const t = catalog.token;
  assert.equal((await request("GET", "/api/equipment", t)).status, 200);
  const items = [{ id: "eq-perm-cat", type: "inverter", brand: "Huawei", model: "SUN", powerW: 10000 }];
  const batch = await request("POST", "/api/equipment/batch", t, { items });
  assert.equal(batch.status, 200, JSON.stringify(batch.body));
  assert.equal((await request("GET", "/api/equipment-prices/generic", t)).status, 200);
  assert.equal((await request("GET", "/api/equipment-prices?equipmentId=eq-perm-panel", t)).status, 200);
  assert.equal((await request("GET", "/api/tariffs", t)).status, 200);
  const sync = await request("POST", "/api/tariffs/sync", t, {
    matrix: { resolutionCode: "SIE-PERM", effectiveDate: "2026-01-01", tariffs: {} },
  });
  assert.equal(sync.status, 200, JSON.stringify(sync.body));
});

test("LECTOR puede consultar las notificaciones pero no marcarlas para todo el equipo", async () => {
  assert.equal((await request("GET", "/api/notifications", reader.token)).status, 200);
  forbidden(await request("PATCH", "/api/notifications/mark-read", reader.token), "lector");
});

test("CATALOGO no gestiona activos de documentos aunque conozca su referencia", async () => {
  const t = catalog.token;
  const png =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
  const upload = await request("POST", "/api/document-assets", admin.token, { content: png });
  assert.equal(upload.status, 200, JSON.stringify(upload.body));
  const path = `/api/document-assets/${upload.body.sha256}`;
  forbidden(await request("GET", path, t), "imagen");
  forbidden(await request("GET", path + "/file", t), "archivo");
  forbidden(await request("POST", "/api/document-assets", t, { content: png }), "subida");
  assert.equal((await request("GET", path, reader.token)).status, 200);
  // The organization's own data stays open to every member.
  assert.equal((await request("GET", "/api/organization/profile", t)).status, 200);
  assert.equal((await request("GET", "/api/me/profile", t)).status, 200);
});

test("precios: un registro de propuesta pide Propuestas = Editar y el de catálogo, Catálogo = Editar", async () => {
  const fromCatalog = priceRecord("manual");
  const fromProposal = { ...priceRecord("proposal"), projectId: "perm-p1" };
  const byCatalog = await request("POST", "/api/equipment-prices/batch", catalog.token, {
    observations: [fromCatalog, fromProposal],
    voids: [],
  });
  assert.equal(byCatalog.status, 200, JSON.stringify(byCatalog.body));
  assert.equal(byCatalog.body.observations[0].status, "created");
  assert.deepEqual(byCatalog.body.observations[1], {
    id: fromProposal.id,
    status: "rejected",
    reason: "module_forbidden",
  });
  // An editor whose catalog is only Ver still records the prices of its proposals, not the catalog's.
  await setOverrides(editor, { catalog: "view" });
  const asProposal = { ...priceRecord("proposal"), projectId: "perm-p1" };
  // A generic price is the organization's shared price: Catálogo = Editar even when it claims a proposal origin.
  const genericAsProposal = { ...priceRecord("proposal"), kind: "generic", projectId: "perm-p1" };
  const byEditor = await request("POST", "/api/equipment-prices/batch", editor.token, {
    observations: [asProposal, priceRecord("manual"), genericAsProposal],
    voids: [{ id: fromCatalog.id }],
  });
  assert.equal(byEditor.status, 200, JSON.stringify(byEditor.body));
  assert.equal(byEditor.body.observations[0].status, "created");
  assert.equal(byEditor.body.observations[1].reason, "module_forbidden");
  assert.equal(byEditor.body.observations[2].reason, "module_forbidden", "un genérico con origen de propuesta");
  assert.equal(byEditor.body.voids[0].reason, "module_forbidden");
  const stored = await pool.query("SELECT 1 FROM equipment_price_observations WHERE id=$1", [genericAsProposal.id]);
  assert.equal(stored.rowCount, 0, "el genérico no se guarda");
  await setOverrides(editor, {});
  forbidden(
    await request("POST", "/api/equipment-prices/batch", reader.token, { observations: [], voids: [] }),
    "lector",
  );
  // The proposal a price came from is proposal data: a catalog-only account does not see it.
  const history = await request("GET", "/api/equipment-prices?equipmentId=eq-perm-panel", catalog.token);
  const seen = history.body.observations.find((o: any) => o.id === asProposal.id);
  assert.ok(seen, JSON.stringify(history.body));
  assert.equal(seen.projectId, undefined);
  assert.equal(seen.projectName, null);
  const full = await request("GET", "/api/equipment-prices?equipmentId=eq-perm-panel", editor.token);
  assert.equal(full.body.observations.find((o: any) => o.id === asProposal.id).projectId, "perm-p1");
});

test("las excepciones surten efecto en la siguiente petición, sin volver a iniciar sesión", async () => {
  const t = editor.token;
  assert.equal((await request("GET", "/api/clients", t)).status, 200);
  const changed = await setOverrides(editor, { clients: "none" });
  assert.deepEqual(changed.permissionOverrides, { clients: "none" });
  assert.equal(changed.permissions.clients, "none");
  forbidden(await request("GET", "/api/clients", t), "clientes sin acceso");
  const link = await request("PUT", "/api/projects/perm-p1/client-link", t, { clientId: null, baseVersion: 1 });
  forbidden(link, "enlazar cliente necesita Clientes ≥ Ver");
  const me = await request("GET", "/api/auth/me", t);
  assert.equal(me.body.user.permissions.clients, "none", "/me trae los permisos nuevos con el mismo token");
  await setOverrides(editor, { proposals: "view" });
  assert.equal((await request("GET", "/api/clients", t)).status, 200, "otra excepción reemplaza la anterior");
  assert.equal((await request("POST", "/api/sync/pull", t, {})).status, 200);
  forbidden(await request("POST", "/api/sync/push", t, { projects: [proposal("perm-p1")] }), "push con Ver");
  await setOverrides(editor, {});
  assert.equal((await request("POST", "/api/sync/push", t, { projects: [] })).status, 200);
});

test("un ADMIN ignora las excepciones guardadas: siempre puede todo", async () => {
  await pool.query(`UPDATE users SET module_permissions='{"proposals":"none","clients":"none"}' WHERE id=$1`, [
    admin.id,
  ]);
  assert.equal((await request("POST", "/api/sync/pull", admin.token, {})).status, 200);
  assert.equal((await request("GET", "/api/clients", admin.token)).status, 200);
  const me = await request("GET", "/api/auth/me", admin.token);
  assert.deepEqual(me.body.user.permissions, ROLE_MODULE_DEFAULTS.ADMIN);
  await pool.query(`UPDATE users SET module_permissions='{}' WHERE id=$1`, [admin.id]);
});

test("tokens de agente: whoami con permisos, recorte de lectura y excepciones releídas en cada petición", async () => {
  const read = await grant(editor, "read");
  const whoRead = await asAgent("GET", "/api/agent-access/whoami", read);
  assert.equal(whoRead.status, 200);
  assert.equal(whoRead.body.role, "LECTOR");
  assert.deepEqual(whoRead.body.permissions, ROLE_MODULE_DEFAULTS.LECTOR);
  assert.equal((await asAgent("GET", "/api/projects", read)).status, 200);
  const write = await grant(editor, "write");
  const whoWrite = await asAgent("GET", "/api/agent-access/whoami", write);
  assert.equal(whoWrite.body.role, "EDITOR");
  assert.deepEqual(whoWrite.body.permissions, ROLE_MODULE_DEFAULTS.EDITOR);
  const client = { name: "Cliente agente", kind: "empresa", baseVersion: 0 };
  assert.equal((await asAgent("PUT", "/api/clients/perm-agent-c1", write, client)).status, 200);
  await setOverrides(editor, { clients: "view" });
  forbidden(await asAgent("PUT", "/api/clients/perm-agent-c2", write, client), "agente sin Editar clientes");
  assert.equal((await asAgent("GET", "/api/agent-access/whoami", write)).body.permissions.clients, "view");
  await setOverrides(editor, {});
  // A catalog-only account: its agents see the catalog and the tariffs, never proposals or clients.
  const catalogWrite = await grant(catalog, "write");
  const whoCatalog = await asAgent("GET", "/api/agent-access/whoami", catalogWrite);
  assert.equal(whoCatalog.body.role, "CATALOGO");
  assert.deepEqual(whoCatalog.body.permissions, ROLE_MODULE_DEFAULTS.CATALOGO);
  forbidden(await asAgent("GET", "/api/projects", catalogWrite), "agente catálogo en propuestas");
  forbidden(await asAgent("GET", "/api/clients", catalogWrite), "agente catálogo en clientes");
  assert.equal((await asAgent("GET", "/api/equipment", catalogWrite)).status, 200);
  const catalogRead = await grant(catalog, "read");
  const whoCatalogRead = await asAgent("GET", "/api/agent-access/whoami", catalogRead);
  assert.equal(whoCatalogRead.body.role, "CATALOGO", "un token read de CATALOGO no pasa a LECTOR");
  assert.deepEqual(whoCatalogRead.body.permissions, {
    proposals: "none",
    quotations: "none",
    clients: "none",
    catalog: "view",
    tariffs: "view",
  });
  forbidden(await asAgent("GET", "/api/projects", catalogRead), "token read de catálogo");
});

test("emitir un acceso de escritura exige Editar en algún módulo", async () => {
  const denied = await request("POST", "/api/agent-access/grants", reader.token, {
    name: "Agente",
    scope: "write",
    expiresInDays: 30,
  });
  assert.equal(denied.status, 403);
  assert.equal((await grant(reader, "read")).startsWith("ssm_pat_"), true);
  // CATALOGO edits the catalog: it may connect a writing agent (granted above in the agent test too).
  assert.ok((await grant(catalog, "write")).startsWith("ssm_pat_"));
  // An editor left with Ver everywhere can no longer.
  await setOverrides(editor, {
    proposals: "view",
    quotations: "view",
    clients: "view",
    catalog: "view",
    tariffs: "view",
  });
  const viewOnly = await request("POST", "/api/agent-access/grants", editor.token, {
    name: "Agente",
    scope: "write",
    expiresInDays: 30,
  });
  assert.equal(viewOnly.status, 403);
  await setOverrides(editor, {});
});

test("push: enlazar, cambiar o quitar clientId exige Clientes ≥ Ver; lo demás se guarda si el cliente no cambia", async () => {
  const linker = await provisionRole(app, admin, "EDITOR", "perm-linker");
  for (const id of ["perm-c1", "perm-c2"]) {
    const r = await request("PUT", `/api/clients/${id}`, admin.token, { name: `Cliente ${id}`, baseVersion: 0 });
    assert.equal(r.status, 200, JSON.stringify(r.body));
  }
  const pushAs = async (project: Record<string, unknown>) => {
    const r = await request("POST", "/api/sync/push", linker.token, { projects: [project] });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body.results[0];
  };
  const created = await pushAs({ ...proposal("perm-link"), clientId: "perm-c1", baseVersion: 0 });
  assert.equal(created.status, "created", JSON.stringify(created));
  await setOverrides(linker, { clients: "none" });
  const refused = (result: any, label: string) => {
    assert.equal(result.status, "conflict", `${label}: ${JSON.stringify(result)}`);
    assert.equal(result.reason, "module_forbidden", label);
  };
  refused(await pushAs({ ...proposal("perm-link-new"), clientId: "perm-c1", baseVersion: 0 }), "propuesta nueva");
  const fresh = await pool.query("SELECT 1 FROM projects WHERE id='perm-link-new'");
  assert.equal(fresh.rowCount, 0, "la propuesta nueva con cliente no se guarda");
  const changed = await pushAs({ ...proposal("perm-link"), clientId: "perm-c2", baseVersion: 1 });
  refused(changed, "cambiar el cliente");
  assert.equal(changed.serverProject.clientId, "perm-c1", "el conflicto lleva la versión del servidor");
  refused(await pushAs({ ...proposal("perm-link"), clientId: null, baseVersion: 1 }), "quitar el cliente");
  refused(await pushAs({ ...proposal("perm-link"), baseVersion: 1 }), "omitir el cliente lo quita");
  const kept = await pushAs({
    ...proposal("perm-link"),
    clientId: "perm-c1",
    monthlyConsumption: Array(12).fill(1500),
    baseVersion: 1,
  });
  assert.equal(kept.status, "updated", JSON.stringify(kept));
  assert.equal(kept.project.clientId, "perm-c1");
  assert.equal(kept.project.monthlyConsumption[0], 1500);
  const fork = await pushAs({ ...proposal("perm-link"), clientId: "perm-c1", forceNewVersion: true, baseVersion: 1 });
  assert.equal(fork.status, "forked", JSON.stringify(fork));
  // Duplicar (copia nueva con `proposalLink`) hereda el cliente de su original sin Clientes ≥ Ver; otro cliente no.
  const copy = await pushAs({
    ...proposal("perm-link-copy"),
    clientId: "perm-c1",
    proposalLink: { parentId: "perm-link" },
    baseVersion: 0,
  });
  assert.equal(copy.status, "created", `la copia hereda el cliente: ${JSON.stringify(copy)}`);
  assert.equal(copy.project.clientId, "perm-c1");
  refused(
    await pushAs({
      ...proposal("perm-link-copy2"),
      clientId: "perm-c2",
      proposalLink: { parentId: "perm-link" },
      baseVersion: 0,
    }),
    "una copia con otro cliente",
  );
  const orphanCopy = await pushAs({
    ...proposal("perm-link-copy3"),
    clientId: "perm-c1",
    proposalLink: { parentId: "perm-missing" },
    baseVersion: 0,
  });
  assert.equal(orphanCopy.status, "conflict", `una copia de una original desconocida: ${JSON.stringify(orphanCopy)}`);
  const noClient = await pushAs({ ...proposal("perm-link-plain"), baseVersion: 0 });
  assert.equal(noClient.status, "created", "sin cliente no hace falta Clientes");
  const stored = await pool.query("SELECT data_json->>'clientId' AS client FROM projects WHERE id='perm-link'");
  assert.equal(stored.rows[0].client, "perm-c1");
  await setOverrides(linker, {});
});

test("la transacción de una ruta entrega la cuenta releída de la base, no la del inicio de la petición", async () => {
  const subject = await provisionRole(app, admin, "EDITOR", "perm-tx");
  const atStart = (await resolveMembership(pool, subject.id, admin.organizationId))!;
  assert.ok(atStart, "la cuenta existe");
  assert.equal(atStart.permissions?.clients, "edit");
  const probe = new Hono();
  let seen: AuthUser | undefined;
  orgRoutes(probe, { pool, authenticate: async () => atStart }).get("/probe", { access: "member" }, async ({ tx }) => {
    // Between authentication and the transaction an ADMIN takes Clientes away.
    await setOverrides(subject, { clients: "none" });
    return tx(async (_db, current) => {
      seen = current;
      return { ok: true };
    });
  });
  const r = await probe.request("/probe");
  assert.equal(r.status, 200, await r.text());
  assert.equal(seen?.id, subject.id);
  assert.equal(seen?.permissions?.clients, "none", "los permisos dentro de tx son los releídos");
  assert.equal(atStart.permissions?.clients, "edit", "la cuenta del inicio no cambia");
});
