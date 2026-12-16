import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type pg from "pg";
import { call, startApi, type App, type TestApi } from "./helpers/api.js";
import { provisionRole, seedAdmin } from "./helpers/accounts.js";
import { PROJECT_HISTORY_LIMITS } from "../../shared/projectHistory.js";

// Historial de cambios de propuestas (migración 018): cada escritura que cambia el contenido deja una entrada con autor,
// tipo y diff; un PUT idéntico no sube la versión ni crea entrada; restaurar usa CAS y queda registrado.

const AGENT = "mcp-remote/2.7.4";
let api: TestApi;
let pool: pg.Pool;
let app: App;
let admin: any, editor: any, reader: any, other: any;

const request = (method: string, path: string, token?: string, body?: unknown, headers?: Record<string, string>) =>
  call(app, method, path, token, body, headers);
const proposal = (id: string, extra: Record<string, any> = {}) => ({
  id,
  status: "Draft",
  client: { name: "Hotel Caribe", projectId: `SP-${id}`, province: "Santo Domingo" },
  specs: { panels: [{ id: "g1", brandModel: "Jinko 580", powerW: 580, count: 20, unitPriceUSD: 95 }], inverters: [] },
  rates: { distributor: "EDESUR", tariffCode: "BTS1" },
  financials: { applyLey5707: true },
  monthlyConsumption: Array(12).fill(1000),
  customization: { texts: { "aboutUs.intro": "Somos Electsun" } },
  ...extra,
});
async function push(user: any, project: Record<string, any>) {
  const r = await request("POST", "/api/sync/push", user.token, { projects: [project] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const [result] = r.body.results;
  assert.notEqual(result.status, "conflict", JSON.stringify(result));
  return result;
}
const history = (user: any, id: string, query = "") =>
  request("GET", `/api/projects/${id}/history${query}`, user.token);
const entries = async (id: string) => (await history(admin, id)).body.entries as any[];
const row = async (id: string) =>
  (await pool.query("SELECT version, updated_at::text AS updated_at FROM projects WHERE id=$1", [id])).rows[0];
const notifications = async (id: string) =>
  Number((await pool.query("SELECT COUNT(*) FROM team_notifications WHERE project_id=$1", [id])).rows[0].count);
/** Moves every entry of a project back in time, so the next edit of the same author is not grouped with them. */
const age = (id: string) =>
  pool.query(
    "UPDATE project_history SET updated_at=updated_at - INTERVAL '1 hour', created_at=created_at - INTERVAL '1 hour' WHERE project_id=$1",
    [id],
  );

before(
  async () => {
    api = await startApi("solarsim-project-history", {
      migrations: 2,
      app: {
        agentAccess: {
          enabled: true,
          mcpUrl: "https://mcp.example.test/mcp",
          oauth: { issuer: "https://api.example.test" },
        },
      },
    });
    ({ pool, app } = api);
    admin = await seedAdmin(pool, app, "history-admin");
    other = await seedAdmin(pool, app, "history-other", { organizationName: "Otra empresa" });
    editor = await provisionRole(app, admin, "EDITOR", "history-editor");
    reader = await provisionRole(app, admin, "LECTOR", "history-reader");
  },
  { timeout: 120000 },
);
after(() => api?.database.stop());

test("crear deja una entrada «creada» con autor, versión e instantánea restaurable", async () => {
  await push(admin, { ...proposal("h-create"), baseVersion: 0 });
  const [entry, ...rest] = await entries("h-create");
  assert.equal(rest.length, 0);
  assert.equal(entry.kind, "created");
  assert.equal(entry.version, 1);
  assert.equal(entry.authorName, "history-admin");
  assert.equal(entry.authorId, admin.id);
  assert.equal(entry.source, "app");
  assert.equal(entry.restorable, true);
  assert.equal(entry.snapshot, undefined, "la lista nunca trae la instantánea");
});

test("un PUT sin cambios de contenido no sube la versión, no toca updated_at ni crea entrada", async () => {
  const created = await push(admin, { ...proposal("h-idem"), baseVersion: 0 });
  const before = await row("h-idem");
  const notified = await notifications("h-idem");
  // Same content, but every technical stamp a client may resend differs (and the keys come in another order).
  const { client, ...rest } = proposal("h-idem");
  const again = await push(editor, {
    ...rest,
    client: { province: client.province, projectId: client.projectId, name: client.name },
    baseVersion: 1,
    version: 7,
    updatedAt: "2030-01-01T00:00:00.000Z",
    lastModifiedAt: "2030-01-01T00:00:00.000Z",
    lastModifiedBy: "Otra persona",
    syncStatus: "pending",
    commercial: created.project.commercial,
  });
  assert.equal(again.status, "updated");
  assert.equal(again.version, 1, "misma versión");
  assert.deepEqual(await row("h-idem"), before, "ni versión ni updated_at");
  assert.equal(await notifications("h-idem"), notified, "sin aviso al equipo");
  assert.equal((await entries("h-idem")).length, 1, "sin entrada nueva");
  // A stale baseVersion is still a conflict, even without changes (CAS never relaxes).
  const stale = await request("POST", "/api/sync/push", admin.token, {
    projects: [{ ...proposal("h-idem"), baseVersion: 0 }],
  });
  assert.equal(stale.body.results[0].status, "conflict");
});

test("editar deja el diff antes → después; ediciones seguidas de la misma persona se agrupan", async () => {
  await push(admin, { ...proposal("h-edit"), baseVersion: 0 });
  await age("h-edit");
  const first = await push(editor, {
    ...proposal("h-edit", { client: { ...proposal("h-edit").client, name: "Hotel Caribe Sur" } }),
    baseVersion: 1,
  });
  assert.equal(first.version, 2);
  let list = await entries("h-edit");
  assert.deepEqual(
    list.map((e) => [e.kind, e.version, e.authorName]),
    [
      ["edited", 2, "history-editor"],
      ["created", 1, "history-admin"],
    ],
  );
  assert.deepEqual(list[0].changes, [
    { path: "client.name", section: "client", before: "Hotel Caribe", after: "Hotel Caribe Sur" },
  ]);
  // Same author, a moment later: grouped in the same entry, whose diff is computed against the previous point.
  const second = proposal("h-edit", { client: { ...proposal("h-edit").client, name: "Hotel Caribe Sur" } });
  second.specs.panels[0].count = 24;
  await push(editor, { ...second, baseVersion: 2 });
  list = await entries("h-edit");
  assert.equal(list.length, 2, "agrupada");
  assert.equal(list[0].version, 3);
  assert.deepEqual(
    list[0].changes.map((c: any) => [c.path, c.before, c.after]),
    [
      ["client.name", "Hotel Caribe", "Hotel Caribe Sur"],
      ["specs.panels[0].count", 20, 24],
    ],
  );
  assert.equal(list[0].changeCount, 2);
  // Another author starts a new entry.
  const third = structuredClone(second);
  third.customization.texts["aboutUs.intro"] = "Somos Electsun, energía solar";
  await push(admin, { ...third, baseVersion: 3 });
  list = await entries("h-edit");
  assert.deepEqual(
    list.map((e) => [e.kind, e.version, e.authorName]),
    [
      ["edited", 4, "history-admin"],
      ["edited", 3, "history-editor"],
      ["created", 1, "history-admin"],
    ],
  );
  assert.equal(list[0].changes[0].section, "document");
  // Undoing within the grouping window leaves no net change: the grouped entry disappears.
  await push(admin, { ...second, baseVersion: 4 });
  list = await entries("h-edit");
  assert.deepEqual(
    list.map((e) => e.version),
    [3, 1],
    "sin cambio neto no queda entrada vacía",
  );
});

test("LECTOR lee pero no restaura; otra organización no ve nada", async () => {
  await push(admin, { ...proposal("h-perm"), baseVersion: 0 });
  const [entry] = await entries("h-perm");
  const read = await history(reader, "h-perm");
  assert.equal(read.status, 200);
  assert.equal(read.body.entries.length, 1);
  const denied = await request("POST", `/api/projects/h-perm/history/${entry.id}/restore`, reader.token, {
    baseVersion: 1,
  });
  assert.equal(denied.status, 403);
  assert.equal((await history(other, "h-perm")).status, 404);
  const foreign = await request("POST", `/api/projects/h-perm/history/${entry.id}/restore`, other.token, {
    baseVersion: 1,
  });
  assert.equal(foreign.status, 404);
  // An entry of another proposal never restores this one.
  await push(admin, { ...proposal("h-perm-2"), baseVersion: 0 });
  const crossed = await request("POST", `/api/projects/h-perm-2/history/${entry.id}/restore`, admin.token, {
    baseVersion: 1,
  });
  assert.equal(crossed.status, 404);
});

test("restaurar: CAS con baseVersion, nueva versión y entrada «restaurada»; el seguimiento comercial se conserva", async () => {
  await push(admin, { ...proposal("h-restore"), baseVersion: 0 });
  await age("h-restore");
  const edited = proposal("h-restore");
  edited.specs.panels[0].count = 30;
  edited.client.name = "Hotel Caribe Norte";
  await push(editor, { ...edited, baseVersion: 1 });
  // The commercial follow-up moves on after the edit.
  await age("h-restore");
  await push(editor, { ...edited, baseVersion: 2, commercial: { status: "approved", note: "Firmó" } });
  const created = (await entries("h-restore")).find((e) => e.kind === "created");
  const stale = await request("POST", `/api/projects/h-restore/history/${created.id}/restore`, editor.token, {
    baseVersion: 1,
  });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.serverVersion, 3);
  const restored = await request("POST", `/api/projects/h-restore/history/${created.id}/restore`, editor.token, {
    baseVersion: 3,
  });
  assert.equal(restored.status, 200, JSON.stringify(restored.body));
  assert.equal(restored.body.version, 4);
  assert.equal(restored.body.project.client.name, "Hotel Caribe");
  assert.equal(restored.body.project.specs.panels[0].count, 20);
  assert.equal(restored.body.project.commercial.status, "approved", "el seguimiento comercial no vuelve atrás");
  const [entry] = await entries("h-restore");
  assert.equal(entry.kind, "restored");
  assert.equal(entry.version, 4);
  assert.equal(entry.authorName, "history-editor");
  assert.deepEqual(entry.restoredFrom, { entryId: created.id, version: 1, at: created.updatedAt });
  assert.deepEqual(
    entry.changes.map((c: any) => [c.path, c.before, c.after]),
    [
      ["client.name", "Hotel Caribe Norte", "Hotel Caribe"],
      ["specs.panels[0].count", 30, 20],
    ],
  );
  // Restoring the point the proposal is already at changes nothing.
  const again = await request("POST", `/api/projects/h-restore/history/${created.id}/restore`, editor.token, {
    baseVersion: 4,
  });
  assert.equal(again.status, 200);
  assert.equal(again.body.version, 4);
  assert.equal((await entries("h-restore")).length, 4);
  const missing = await request("POST", "/api/projects/h-restore/history/no-such/restore", editor.token, {
    baseVersion: 4,
  });
  assert.equal(missing.status, 404);
});

test("papelera: enviar y sacar son entradas; en la papelera no se restaura un punto", async () => {
  await push(admin, { ...proposal("h-trash"), baseVersion: 0 });
  const [created] = await entries("h-trash");
  assert.equal((await request("DELETE", "/api/projects/h-trash?baseVersion=1", admin.token)).status, 200);
  const blocked = await request("POST", `/api/projects/h-trash/history/${created.id}/restore`, admin.token, {
    baseVersion: 2,
  });
  assert.equal(blocked.status, 409);
  assert.equal((await request("POST", "/api/projects/h-trash/restore?baseVersion=2", admin.token)).status, 200);
  assert.deepEqual(
    (await entries("h-trash")).map((e) => [e.kind, e.version]),
    [
      ["untrashed", 3],
      ["trashed", 2],
      ["created", 1],
    ],
  );
});

test("paginación con cursor, del más reciente al más antiguo", async () => {
  await push(admin, { ...proposal("h-page"), baseVersion: 0 });
  for (let version = 1; version <= 4; version++) {
    await age("h-page");
    await push(version % 2 ? editor : admin, {
      ...proposal("h-page", { client: { ...proposal("h-page").client, name: `Cliente ${version}` } }),
      baseVersion: version,
    });
  }
  const first = await history(reader, "h-page", "?limit=2");
  assert.deepEqual(
    first.body.entries.map((e: any) => e.version),
    [5, 4],
  );
  assert.ok(first.body.nextCursor);
  const second = await history(reader, "h-page", `?limit=2&cursor=${first.body.nextCursor}`);
  assert.deepEqual(
    second.body.entries.map((e: any) => e.version),
    [3, 2],
  );
  const last = await history(reader, "h-page", `?limit=2&cursor=${second.body.nextCursor}`);
  assert.deepEqual(
    last.body.entries.map((e: any) => e.version),
    [1],
  );
  assert.equal(last.body.nextCursor, null);
  assert.equal((await history(reader, "h-page", "?cursor=abc")).status, 400);
});

test("una propuesta anterior al historial guarda su punto de partida en la primera edición", async () => {
  await push(admin, { ...proposal("h-legacy"), baseVersion: 0 });
  // As if the proposal had been saved before migration 018.
  await pool.query("DELETE FROM project_history WHERE project_id='h-legacy'");
  const edited = proposal("h-legacy");
  edited.rates.tariffCode = "BTS2";
  await push(editor, { ...edited, baseVersion: 1 });
  const list = await entries("h-legacy");
  assert.deepEqual(
    list.map((e) => [e.kind, e.version, e.authorName, e.restorable]),
    [
      ["edited", 2, "history-editor", true],
      ["baseline", 1, "history-admin", true],
    ],
  );
  assert.deepEqual(list[0].changes, [{ path: "rates.tariffCode", section: "tariff", before: "BTS1", after: "BTS2" }]);
});

test("retención: solo las últimas instantáneas son restaurables; las entradas viejas se siguen leyendo", async () => {
  await push(admin, { ...proposal("h-retain"), baseVersion: 0 });
  const total = PROJECT_HISTORY_LIMITS.snapshots + 2;
  for (let version = 1; version < total; version++)
    await push(version % 2 ? editor : admin, {
      ...proposal("h-retain", { client: { ...proposal("h-retain").client, name: `Cliente ${version}` } }),
      baseVersion: version,
    });
  const kept = await pool.query(
    "SELECT COUNT(*) FILTER (WHERE snapshot IS NOT NULL) AS restorable, COUNT(*) AS total FROM project_history WHERE project_id='h-retain'",
  );
  assert.equal(Number(kept.rows[0].total), total);
  assert.equal(Number(kept.rows[0].restorable), PROJECT_HISTORY_LIMITS.snapshots);
  const all: any[] = [];
  for (let cursor = ""; ;) {
    const page = (await history(admin, "h-retain", `?limit=50${cursor && `&cursor=${cursor}`}`)).body;
    all.push(...page.entries);
    if (!page.nextCursor) break;
    cursor = page.nextCursor;
  }
  assert.equal(all.length, total);
  assert.equal(all.filter((e) => e.restorable).length, PROJECT_HISTORY_LIMITS.snapshots);
  const oldest = all.at(-1);
  assert.equal(oldest.kind, "created");
  assert.equal(oldest.restorable, false);
  const refused = await request("POST", `/api/projects/h-retain/history/${oldest.id}/restore`, admin.token, {
    baseVersion: total,
  });
  assert.equal(refused.status, 410);
});

test("un agente remoto queda identificado; el historial no está en sus rutas", async () => {
  await push(admin, { ...proposal("h-agent"), baseVersion: 0 });
  await pool.query(
    "INSERT INTO clients (id, organization_id, name, created_by_id, created_by_name) VALUES ('h-client', $1, 'Cliente del directorio', $2, $3)",
    [admin.organizationId, admin.id, admin.name],
  );
  const grant = await request("POST", "/api/agent-access/grants", editor.token, {
    name: "Agente",
    scope: "write",
    expiresInDays: 30,
  });
  assert.equal(grant.status, 201, JSON.stringify(grant.body));
  const asAgent = (method: string, path: string, body?: unknown) =>
    request(method, path, grant.body.token, body, { "X-SolarSim-Client": AGENT });
  const linked = await asAgent("PUT", "/api/projects/h-agent/client-link", { clientId: "h-client", baseVersion: 1 });
  assert.equal(linked.status, 200, JSON.stringify(linked.body));
  const [entry] = await entries("h-agent");
  assert.deepEqual([entry.kind, entry.source, entry.authorName], ["edited", "agent", "history-editor"]);
  assert.deepEqual(entry.changes, [{ path: "clientId", section: "client", before: null, after: "h-client" }]);
  assert.equal((await asAgent("GET", "/api/projects/h-agent/history")).status, 403);
});
