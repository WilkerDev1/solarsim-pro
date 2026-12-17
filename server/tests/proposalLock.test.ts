import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import type pg from "pg";
import { call, startApi, type App, type TestApi } from "./helpers/api.js";
import { provisionRole, seedAdmin } from "./helpers/accounts.js";
import { assetRef } from "../../shared/documentAssets.js";

// Bloqueo de propuestas (ADR 0016, plan §4): solo un ADMIN bloquea y desbloquea (`PUT /api/projects/:id/lock`, CAS); con
// la propuesta bloqueada nadie más cambia su contenido, la manda a la papelera, la recupera, la borra ni restaura su
// historial, y el seguimiento comercial, el cliente, la carpeta y el grupo siguen abiertos. Se aplica en `saveProject`.

const MCP_URL = "https://mcp.example.test/mcp";
const AGENT = "mcp-remote/2.21.0";
let api: TestApi;
let pool: pg.Pool;
let app: App;
let admin: any, editor: any, reader: any;

const request = (method: string, path: string, token?: string, body?: unknown, headers?: Record<string, string>) =>
  call(app, method, path, token, body, headers);
const logo = `data:image/png;base64,${Buffer.from("lock-logo".repeat(120)).toString("base64")}`;
const proposal = (id: string, extra: Record<string, any> = {}) => ({
  id,
  status: "Draft",
  client: { name: "Hotel Caribe", projectId: `SP-${id}`, province: "Santo Domingo" },
  specs: { panels: [{ id: "g1", brandModel: "Jinko 580", powerW: 580, count: 20, unitPriceUSD: 95 }], inverters: [] },
  rates: { distributor: "EDESUR", tariffCode: "BTS1" },
  monthlyConsumption: Array(12).fill(1000),
  customization: { coverLogoBase64: logo, texts: { "aboutUs.intro": "Somos Electsun" } },
  ...extra,
});
async function push(user: any, project: Record<string, any>) {
  const r = await request("POST", "/api/sync/push", user.token, { projects: [project] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.results[0];
}
/** The proposal as the server stores it (`?assetRefs=1`: references, as a 2.8.2+ client keeps it). */
const current = async (id: string) =>
  (await request("GET", `/api/projects/${id}?assetRefs=1`, admin.token)).body.project;
const stored = async (id: string) =>
  (
    await pool.query("SELECT version, updated_at::text, locked_at, locked_by_id, data_json FROM projects WHERE id=$1", [
      id,
    ])
  ).rows[0];
const lock = (user: any, id: string, locked: boolean, baseVersion: number) =>
  request("PUT", `/api/projects/${id}/lock`, user.token, { locked, baseVersion });
/** A new proposal pushed by the editor and locked by the ADMIN; returns it as the server serves it. */
async function lockedProposal(id: string, extra: Record<string, any> = {}) {
  await push(editor, { ...proposal(id, extra), baseVersion: 0 });
  const locked = await lock(admin, id, true, 1);
  assert.equal(locked.status, 200, JSON.stringify(locked.body));
  return current(id);
}
const historyKinds = async (id: string) =>
  ((await request("GET", `/api/projects/${id}/history`, admin.token)).body.entries as any[]).map((e) => e.kind);
const lockedRefusal = (r: { status: number; body: any }, label: string) => {
  assert.equal(r.status, 409, `${label}: ${JSON.stringify(r.body)}`);
  assert.equal(r.body.code, "proposal_locked", label);
  assert.ok(r.body.serverProject?.lock, `${label}: lleva la propuesta del servidor con su bloqueo`);
};

before(
  async () => {
    api = await startApi("solarsim-proposal-lock", {
      migrations: 2,
      app: { agentAccess: { enabled: true, mcpUrl: MCP_URL } },
    });
    ({ pool, app } = api);
    admin = await seedAdmin(pool, app, "lock-admin");
    editor = await provisionRole(app, admin, "EDITOR", "lock-editor");
    reader = await provisionRole(app, admin, "LECTOR", "lock-reader");
    for (const id of ["lock-c1", "lock-c2"]) {
      const r = await request("PUT", `/api/clients/${id}`, admin.token, { name: `Cliente ${id}`, baseVersion: 0 });
      assert.equal(r.status, 200, JSON.stringify(r.body));
    }
    const folder = await request("PUT", "/api/folders/lock-f1", admin.token, { name: "Carpeta", baseVersion: 0 });
    assert.equal(folder.status, 200, JSON.stringify(folder.body));
  },
  { timeout: 120000 },
);
after(() => api?.database.stop());

test("bloquear: solo ADMIN, con CAS, sube versión y updated_at, deja entrada locked y se ve en el pull", async () => {
  await push(editor, { ...proposal("lock-a"), baseVersion: 0 });
  const before = await stored("lock-a");
  const byEditor = await lock(editor, "lock-a", true, 1);
  assert.equal(byEditor.status, 403);
  assert.equal(byEditor.body.code, "admin_only");
  const byReader = await lock(reader, "lock-a", true, 1);
  assert.equal(byReader.status, 403);
  assert.equal(byReader.body.code, "module_forbidden");
  for (const body of [{ locked: "yes", baseVersion: 1 }, { locked: true }, { locked: true, baseVersion: 0 }]) {
    const invalid = await request("PUT", "/api/projects/lock-a/lock", admin.token, body);
    assert.equal(invalid.status, 400, JSON.stringify(body));
  }
  assert.equal((await lock(admin, "lock-missing", true, 1)).status, 404);
  const stale = await lock(admin, "lock-a", true, 7);
  assert.equal(stale.status, 409);
  assert.equal(stale.body.serverVersion, 1);
  assert.equal(stale.body.serverProject.lock, undefined);

  const locked = await lock(admin, "lock-a", true, 1);
  assert.equal(locked.status, 200, JSON.stringify(locked.body));
  assert.equal(locked.body.version, 2);
  const { lock: info } = locked.body.project;
  assert.equal(info.lockedById, admin.id);
  assert.equal(info.lockedByName, "lock-admin");
  assert.ok(Date.parse(info.lockedAt) > 0);
  const after = await stored("lock-a");
  assert.equal(after.version, 2);
  assert.notEqual(after.updated_at, before.updated_at);
  assert.equal(after.data_json.lock, undefined, "el bloqueo vive en columnas, no en el documento");
  const pulled = await request("POST", "/api/sync/pull", editor.token, { lastSyncTimestamp: before.updated_at });
  const seen = pulled.body.projects.find((p: any) => p.id === "lock-a");
  assert.equal(seen.version, 2);
  assert.deepEqual(seen.lock, info);
  assert.deepEqual((await historyKinds("lock-a")).slice(0, 2), ["locked", "created"]);
  // Asking for the state it already has writes nothing.
  const again = await lock(admin, "lock-a", true, 2);
  assert.equal(again.status, 200);
  assert.equal(again.body.version, 2);
  assert.equal((await stored("lock-a")).version, 2);
  // A read-only agent of the ADMIN never reaches the route.
  const grant = await request("POST", "/api/agent-access/grants", admin.token, {
    name: "Lectura",
    scope: "read",
    expiresInDays: 30,
  });
  const byAgent = await request(
    "PUT",
    "/api/projects/lock-a/lock",
    grant.body.token,
    { locked: false, baseVersion: 2 },
    { "X-SolarSim-Client": AGENT },
  );
  assert.equal(byAgent.status, 403);
});

test("push de un no ADMIN: el contenido bloqueado es un conflicto proposal_locked antes del CAS", async () => {
  const server = await lockedProposal("lock-push");
  const edits: Record<string, any> = {
    equipos: { specs: { ...server.specs, panels: [{ ...server.specs.panels[0], count: 30 }] } },
    precio: { specs: { ...server.specs, panels: [{ ...server.specs.panels[0], unitPriceUSD: 80 }] } },
    consumo: { monthlyConsumption: Array(12).fill(1500) },
    textos: { customization: { ...server.customization, texts: { "aboutUs.intro": "Otro texto" } } },
    estado: { status: "Approved" },
    tarifa: { rates: { distributor: "EDENORTE", tariffCode: "BTS1" } },
  };
  for (const [label, change] of Object.entries(edits)) {
    for (const baseVersion of [server.version, 1]) {
      const result = await push(editor, { ...server, ...change, baseVersion });
      assert.equal(result.status, "conflict", label);
      assert.equal(result.reason, "proposal_locked", `${label} con baseVersion ${baseVersion}`);
      assert.equal(result.serverVersion, server.version);
      assert.deepEqual(result.serverProject.lock, server.lock);
    }
  }
  assert.equal((await stored("lock-push")).version, server.version, "nada se escribió");
  // The ADMIN edits it and the lock stays.
  const byAdmin = await push(admin, { ...server, ...edits.consumo, baseVersion: server.version });
  assert.equal(byAdmin.status, "updated");
  assert.deepEqual(byAdmin.project.lock, server.lock);
  assert.equal((await stored("lock-push")).locked_by_id, admin.id);
});

test("push de un no ADMIN: seguimiento comercial, cliente, carpeta y grupo siguen abiertos", async () => {
  const server = await lockedProposal("lock-meta");
  const commercial = {
    status: "approved",
    note: "Firmó",
    reports: [
      { id: "r1", projectId: "lock-meta", status: "approved", note: "Firmó", createdAt: new Date().toISOString() },
    ],
  };
  const result = await push(editor, {
    ...server,
    commercial,
    clientId: "lock-c1",
    folderId: "lock-f1",
    baseVersion: server.version,
  });
  assert.equal(result.status, "updated", JSON.stringify(result));
  assert.equal(result.project.clientId, "lock-c1");
  assert.equal(result.project.folderId, "lock-f1");
  assert.equal(result.project.commercial.status, "approved");
  assert.deepEqual(result.project.lock, server.lock);
  assert.equal((await historyKinds("lock-meta")).length, 3, "creada, bloqueada y el cambio permitido");
});

test("la imagen en línea de un cliente anterior frente a su referencia no es un cambio bloqueado", async () => {
  const server = await lockedProposal("lock-image");
  const ref = assetRef(createHash("sha256").update(logo, "utf8").digest("hex"));
  assert.equal(server.customization.coverLogoBase64, ref, "el servidor guarda la referencia");
  // An older client sends the image inline (it never asks for references) together with an allowed change.
  const inline = { ...server, customization: { ...server.customization, coverLogoBase64: logo } };
  const first = await push(editor, { ...inline, folderId: "lock-f1", baseVersion: server.version });
  assert.equal(first.status, "updated", JSON.stringify(first));
  const second = await push(editor, { ...server, clientId: "lock-c2", baseVersion: first.version });
  assert.equal(second.status, "updated", JSON.stringify(second));
  // Another image is a change of the document.
  const otherLogo = `data:image/png;base64,${Buffer.from("other-logo".repeat(120)).toString("base64")}`;
  const changed = await push(editor, {
    ...server,
    customization: { ...server.customization, coverLogoBase64: otherLogo },
    baseVersion: second.version,
  });
  assert.equal(changed.reason, "proposal_locked");
});

test("el lock que envía un cliente se descarta: ni bloquea ni desbloquea", async () => {
  const forged = { lockedAt: new Date().toISOString(), lockedById: editor.id, lockedByName: "lock-editor" };
  const created = await push(editor, { ...proposal("lock-forged"), lock: forged, baseVersion: 0 });
  assert.equal(created.status, "created");
  assert.equal(created.project.lock, undefined);
  const row = await stored("lock-forged");
  assert.equal(row.locked_at, null);
  assert.equal(row.data_json.lock, undefined);
  const server = await lockedProposal("lock-keep");
  const cleared = await push(admin, { ...server, lock: null, folderId: "lock-f1", baseVersion: server.version });
  assert.equal(cleared.status, "updated");
  assert.deepEqual(cleared.project.lock, server.lock, "un push nunca quita el bloqueo, tampoco de un ADMIN");
  const sameContent = await push(editor, {
    ...server,
    folderId: "lock-f1",
    lock: undefined,
    baseVersion: cleared.version,
  });
  assert.equal(sameContent.status, "updated", "sin el campo no es un cambio");
  assert.equal(sameContent.version, cleared.version, "y no sube la versión");
});

test("papelera, recuperar y borrar: 409 proposal_locked para un no ADMIN; la purga respeta el bloqueo", async () => {
  const server = await lockedProposal("lock-trash");
  lockedRefusal(
    await request("DELETE", `/api/projects/lock-trash?baseVersion=${server.version}`, editor.token),
    "papelera",
  );
  assert.equal((await stored("lock-trash")).version, server.version);
  // The ADMIN sends it to the trash; it stays locked there.
  const trashed = await request("DELETE", `/api/projects/lock-trash?baseVersion=${server.version}`, admin.token);
  assert.equal(trashed.status, 200, JSON.stringify(trashed.body));
  assert.equal(trashed.body.project.isDeleted, true);
  assert.deepEqual(trashed.body.project.lock, server.lock);
  const version = trashed.body.version;
  lockedRefusal(
    await request("POST", `/api/projects/lock-trash/restore?baseVersion=${version}`, editor.token),
    "recuperar",
  );
  lockedRefusal(
    await request("DELETE", `/api/projects/lock-trash?baseVersion=${version}&permanent=true`, editor.token),
    "borrar",
  );
  // Locking or unlocking a trashed proposal is refused: take it out first.
  const inTrash = await lock(admin, "lock-trash", false, version);
  assert.equal(inTrash.status, 409);
  assert.equal(inTrash.body.code, "proposal_trashed");
  // Emptying the trash as an editor keeps the locked proposal (and deletes the rest).
  await push(editor, { ...proposal("lock-trash-free"), baseVersion: 0 });
  await request("DELETE", "/api/projects/lock-trash-free?baseVersion=1", editor.token);
  const emptied = await request("DELETE", "/api/trash", editor.token);
  assert.equal(emptied.status, 200);
  assert.deepEqual(emptied.body.deletedIds, ["lock-trash-free"]);
  assert.deepEqual(emptied.body.lockedIds, ["lock-trash"]);
  assert.ok(await stored("lock-trash"));
  // The 30-day purge still runs on locked proposals.
  await pool.query("UPDATE projects SET deleted_at = clock_timestamp() - INTERVAL '31 days' WHERE id='lock-trash'");
  await request("POST", "/api/sync/pull", editor.token, {});
  assert.equal(await stored("lock-trash"), undefined);
});

test("un ADMIN recupera y borra una bloqueada; el bloqueo sigue al recuperarla", async () => {
  const server = await lockedProposal("lock-admin-trash");
  const trashed = await request("DELETE", `/api/projects/lock-admin-trash?baseVersion=${server.version}`, admin.token);
  const restored = await request(
    "POST",
    `/api/projects/lock-admin-trash/restore?baseVersion=${trashed.body.version}`,
    admin.token,
  );
  assert.equal(restored.status, 200, JSON.stringify(restored.body));
  assert.equal(restored.body.project.isDeleted, false);
  assert.deepEqual(restored.body.project.lock, server.lock);
  const again = await request(
    "DELETE",
    `/api/projects/lock-admin-trash?baseVersion=${restored.body.version}`,
    admin.token,
  );
  const purged = await request(
    "DELETE",
    `/api/projects/lock-admin-trash?baseVersion=${again.body.version}&permanent=true`,
    admin.token,
  );
  assert.equal(purged.status, 200, JSON.stringify(purged.body));
  assert.deepEqual(purged.body.deletedIds, ["lock-admin-trash"]);
});

test("restaurar el historial: 409 proposal_locked para un no ADMIN; el ADMIN puede y el bloqueo queda", async () => {
  await push(editor, { ...proposal("lock-history"), baseVersion: 0 });
  const created = await current("lock-history");
  await pool.query(
    "UPDATE project_history SET updated_at=updated_at - INTERVAL '1 hour' WHERE project_id='lock-history'",
  );
  const edited = await push(editor, { ...created, monthlyConsumption: Array(12).fill(2000), baseVersion: 1 });
  assert.equal(edited.status, "updated");
  const locked = await lock(admin, "lock-history", true, edited.version);
  assert.equal(locked.status, 200);
  const entries = (await request("GET", "/api/projects/lock-history/history", admin.token)).body.entries;
  const point = entries.find((e: any) => e.kind === "created");
  const path = `/api/projects/lock-history/history/${point.id}/restore`;
  lockedRefusal(await request("POST", path, editor.token, { baseVersion: locked.body.version }), "restaurar");
  const byAdmin = await request("POST", path, admin.token, { baseVersion: locked.body.version });
  assert.equal(byAdmin.status, 200, JSON.stringify(byAdmin.body));
  assert.deepEqual(byAdmin.body.project.monthlyConsumption, Array(12).fill(1000));
  assert.deepEqual(byAdmin.body.project.lock, locked.body.project.lock);
});

test("enlazar un cliente sigue abierto en una bloqueada, también para un token de agente", async () => {
  const server = await lockedProposal("lock-link");
  const linked = await request("PUT", "/api/projects/lock-link/client-link", editor.token, {
    clientId: "lock-c1",
    baseVersion: server.version,
  });
  assert.equal(linked.status, 200, JSON.stringify(linked.body));
  assert.equal(linked.body.project.clientId, "lock-c1");
  assert.deepEqual(linked.body.project.lock, server.lock);
  const grant = await request("POST", "/api/agent-access/grants", editor.token, {
    name: "Agente",
    scope: "write",
    expiresInDays: 30,
  });
  assert.equal(grant.status, 201, JSON.stringify(grant.body));
  const byAgent = await request(
    "PUT",
    "/api/projects/lock-link/client-link",
    grant.body.token,
    { clientId: "lock-c2", baseVersion: linked.body.version },
    { "X-SolarSim-Client": AGENT },
  );
  assert.equal(byAgent.status, 200, JSON.stringify(byAgent.body));
  assert.equal(byAgent.body.project.clientId, "lock-c2");
  assert.deepEqual(byAgent.body.project.lock, server.lock);
});

test("bifurcar una bloqueada crea una propuesta nueva sin bloqueo", async () => {
  const server = await lockedProposal("lock-fork");
  const forked = await push(editor, {
    ...server,
    monthlyConsumption: Array(12).fill(3000),
    forceNewVersion: true,
    baseVersion: server.version,
  });
  assert.equal(forked.status, "forked", JSON.stringify(forked));
  assert.equal(forked.project.lock, undefined);
  assert.equal((await stored(forked.id)).locked_at, null);
  assert.equal((await stored("lock-fork")).version, server.version, "la original no cambia");
});

test("desbloquear: solo ADMIN, entrada unlocked y el contenido vuelve a ser editable", async () => {
  const server = await lockedProposal("lock-open");
  const byEditor = await lock(editor, "lock-open", false, server.version);
  assert.equal(byEditor.body.code, "admin_only");
  const unlocked = await lock(admin, "lock-open", false, server.version);
  assert.equal(unlocked.status, 200, JSON.stringify(unlocked.body));
  assert.equal(unlocked.body.version, server.version + 1);
  assert.equal(unlocked.body.project.lock, undefined);
  assert.equal((await stored("lock-open")).locked_at, null);
  assert.equal((await historyKinds("lock-open"))[0], "unlocked");
  const edited = await push(editor, {
    ...unlocked.body.project,
    monthlyConsumption: Array(12).fill(1234),
    baseVersion: unlocked.body.version,
  });
  assert.equal(edited.status, "updated", JSON.stringify(edited));
});

test("un campo exento no arrastra campos del espejo heredado: se guarda la carpeta, no panelCount", async () => {
  const server = await lockedProposal("lock-mirror");
  const result = await push(editor, {
    ...server,
    folderId: "lock-f1",
    specs: { ...server.specs, panelCount: 999 },
    baseVersion: server.version,
  });
  assert.equal(result.status, "updated", JSON.stringify(result));
  const saved = (await stored("lock-mirror")).data_json;
  assert.equal(saved.folderId, "lock-f1");
  assert.equal(saved.specs.panelCount, undefined, "el espejo heredado nunca se guarda");
  assert.equal(saved.specs.panels[0].count, 20, "los grupos siguen como estaban");
});

test("vincular el PDF de un anexo: 409 proposal_locked para un no ADMIN en una bloqueada; el ADMIN puede", async () => {
  const annex = {
    id: "annex-1",
    fileName: "ficha.pdf",
    fileSize: 120,
    pageCount: 1,
    title: "Ficha",
    uploadedAt: "2026-12-01T00:00:00.000Z",
    enabled: true,
    addToTableOfContents: true,
    origin: "manual",
  };
  const base = proposal("lock-annex");
  await lockedProposal("lock-annex", { customization: { ...base.customization, attachedPdfs: [annex] } });
  const content = `data:application/pdf;base64,${Buffer.from("%PDF-1.4\n% lock\n%%EOF\n").toString("base64")}`;
  const uploaded = await request("POST", "/api/document-assets", editor.token, { content });
  assert.equal(uploaded.status, 200, JSON.stringify(uploaded.body));
  const link = (user: any) =>
    request("PUT", "/api/projects/lock-annex/attachments/annex-1", user.token, {
      sha256: uploaded.body.sha256,
      baseVersion: 0,
      fileName: "ficha.pdf",
      sizeBytes: 120,
      pageCount: 1,
    });
  const byEditor = await link(editor);
  assert.equal(byEditor.status, 409, JSON.stringify(byEditor.body));
  assert.equal(byEditor.body.code, "proposal_locked");
  const rows = await pool.query("SELECT 1 FROM project_attachment_files WHERE project_id='lock-annex'");
  assert.equal(rows.rowCount, 0, "no se vincula nada");
  const byAdmin = await link(admin);
  assert.equal(byAdmin.status, 201, JSON.stringify(byAdmin.body));
});
