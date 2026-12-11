import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import { createApp } from "../src/app.js";
import { primaryFollowsRequest } from "./helpers/primaryOrganization.js";
import { migrateDatabase } from "../src/database/migrations.js";
import { projectAttachmentFiles } from "../src/database/013_project_attachment_files.js";
import { assetSha256 } from "../src/modules/documentAssets.js";
import { asClient } from "./helpers/clientHeader.js";
import {
  startEphemeralPostgres,
  type EphemeralPostgres,
} from "./helpers/ephemeralPostgres.js";
import { seedAdmin } from "./helpers/accounts.js";

// Anexos manuales entre dispositivos (Alternativa A): los bytes viven en `document_assets` (POST
// /api/document-assets) y `project_attachment_files` vincula, una sola vez e inmutable, cada `attachment.id` de una
// propuesta con su sha256. Los vínculos no tocan `projects.version` ni `updated_at`, ni lo que descarga un cliente.

const secret =
  "test-only-private-secret-never-used-outside-local-tests-0123456789";
const AGENT = "mcp-remote/2.7.4";
let database: EphemeralPostgres;
let pool: pg.Pool;
let app: ReturnType<typeof createApp>;
let admin: any, editor: any, reader: any, other: any;
let pdfA: string, pdfB: string, pdfOther: string, png: string;

async function request(
  method: string,
  path: string,
  token?: string,
  body?: unknown,
  headers: Record<string, string> = {},
) {
  const response = await app.request(path, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: JSON.parse(text) as any, text };
}
/** A new organization with its ADMIN, seeded in the database (public registration is not a fixture). */
const register = (name: string, organizationName?: string) =>
  seedAdmin(pool, app, name, { organizationName });
async function provision(role: string, name: string) {
  const created = await request("POST", "/api/users", admin.token, {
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
const pdf = (seed: string) =>
  `data:application/pdf;base64,${Buffer.from(`%PDF-1.4\n% ${seed}\n%%EOF\n`).toString("base64")}`;
async function upload(user: any, content: string) {
  const r = await request("POST", "/api/document-assets", user.token, {
    content,
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.sha256 as string;
}
const proposal = (id: string, attachmentIds: string[]) => ({
  id,
  baseVersion: 0,
  client: { name: `Cliente ${id}`, projectId: `SP-${id}` },
  specs: { panels: [{ id: "p", powerW: 600, count: 10 }] },
  customization: {
    companyName: "Empresa",
    attachedPdfs: attachmentIds.map((attachmentId) => ({
      id: attachmentId,
      fileName: `${attachmentId}.pdf`,
      fileSize: 120,
      pageCount: 1,
      title: attachmentId,
      uploadedAt: "2026-12-01T00:00:00.000Z",
      enabled: true,
      addToTableOfContents: true,
      origin: "manual",
    })),
  },
});
async function push(user: any, ...projects: unknown[]) {
  const r = await request("POST", "/api/sync/push", user.token, { projects });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  for (const result of r.body.results)
    assert.ok(
      ["created", "updated"].includes(result.status),
      JSON.stringify(result),
    );
}
const link = (
  user: any,
  projectId: string,
  attachmentId: string,
  sha256: string,
  extra: Record<string, unknown> = {},
) =>
  request(
    "PUT",
    `/api/projects/${projectId}/attachments/${attachmentId}`,
    user.token,
    {
      sha256,
      baseVersion: 0,
      fileName: `${attachmentId}.pdf`,
      sizeBytes: 120,
      pageCount: 1,
      ...extra,
    },
  );
const list = (user: any, projectId: string) =>
  request("GET", `/api/projects/${projectId}/attachments`, user.token);
const projectRow = async (id: string) =>
  (
    await pool.query(
      "SELECT version, updated_at::text AS updated_at, data_json FROM projects WHERE id=$1",
      [id],
    )
  ).rows[0];

before(
  async () => {
    database = await startEphemeralPostgres("solarsim-project-attachments");
    pool = database.pool;
    await migrateDatabase(pool);
    app = asClient(
      primaryFollowsRequest(
        createApp({
          pool,
          jwtSecret: secret,
          logging: false,
          agentAccess: {
            enabled: true,
            mcpUrl: "https://mcp.example.test/mcp",
            oauth: { issuer: "https://api.example.test" },
          },
        }),
        pool,
      ),
    );
    admin = await register("annex-admin");
    other = await register("annex-other", "Otra empresa");
    editor = await provision("EDITOR", "annex-editor");
    reader = await provision("LECTOR", "annex-reader");
    pdfA = await upload(admin, pdf("anexo-a"));
    pdfB = await upload(admin, pdf("anexo-b"));
    pdfOther = await upload(other, pdf("anexo-otra-org"));
    // A stored image (older proposal thumbnails live in the same table): it must never be linked as an annex.
    const pngContent = `data:image/png;base64,${Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]).toString("base64")}`;
    png = assetSha256(pngContent);
    await pool.query(
      "INSERT INTO document_assets (organization_id,sha256,content,size_bytes) VALUES ($1,$2,$3,$4)",
      [admin.organizationId, png, pngContent, pngContent.length],
    );
    await push(
      admin,
      proposal("annex-p1", ["att-1", "att-2", "att-3"]),
      proposal("annex-trash", ["att-t"]),
      proposal("annex-orig", ["att-shared", "att-solo"]),
      proposal("annex-orig-later", ["att-shared"]),
      proposal("annex-copy", ["att-shared", "att-solo", "att-own"]),
    );
    await push(other, proposal("annex-foreign", ["att-shared", "att-f"]));
  },
  { timeout: 120000 },
);
after(async () => {
  await database?.stop();
});

test("ADMIN and EDITOR link; LECTOR only reads; agent tokens are refused", async () => {
  const created = await link(admin, "annex-p1", "att-1", pdfA);
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.equal(created.body.status, "linked");
  assert.equal(created.body.attachment.attachmentId, "att-1");
  assert.equal(created.body.attachment.projectId, "annex-p1");
  assert.equal(created.body.attachment.sha256, pdfA);
  assert.equal(created.body.attachment.ref, `asset:sha256:${pdfA}`);
  assert.equal(created.body.attachment.fileName, "att-1.pdf");
  assert.equal(created.body.attachment.sizeBytes, 120);
  assert.equal(created.body.attachment.pageCount, 1);
  assert.equal(created.body.attachment.createdById, admin.id);
  assert.equal(created.body.attachment.inherited, false);

  const byEditor = await link(editor, "annex-p1", "att-2", pdfB, {
    pageCount: undefined,
  });
  assert.equal(byEditor.status, 201);
  assert.equal(byEditor.body.attachment.pageCount, null);

  const denied = await link(reader, "annex-p1", "att-3", pdfA);
  assert.equal(denied.status, 403);
  const read = await list(reader, "annex-p1");
  assert.equal(read.status, 200);
  assert.deepEqual(
    read.body.attachments.map((a: any) => [a.attachmentId, a.sha256]),
    [
      ["att-1", pdfA],
      ["att-2", pdfB],
    ],
  );

  const grant = await request("POST", "/api/agent-access/grants", admin.token, {
    name: "Anexos",
    scope: "write",
    expiresInDays: 30,
  });
  assert.equal(grant.status, 201, JSON.stringify(grant.body));
  for (const [method, path, body] of [
    [
      "PUT",
      "/api/projects/annex-p1/attachments/att-3",
      { sha256: pdfA, baseVersion: 0, fileName: "x.pdf", sizeBytes: 1 },
    ],
    ["GET", "/api/projects/annex-p1/attachments", undefined],
  ] as const) {
    const r = await request(method, path, grant.body.token, body, {
      "X-SolarSim-Client": AGENT,
      "X-SolarSim-Agent-Client": "claude-ai",
    });
    assert.equal(r.status, 403, `${method} ${path}`);
    assert.equal(r.body.code, "agent_route_forbidden");
  }
  assert.equal(
    (await request("GET", "/api/projects/annex-p1/attachments")).status,
    401,
  );
});

test("the body is validated and baseVersion must be 0 (write once)", async () => {
  const bad: Record<string, unknown>[] = [
    { sha256: "nope" },
    { sha256: pdfA.toUpperCase() },
    { baseVersion: 1 },
    { baseVersion: undefined },
    { fileName: "" },
    { fileName: "x".repeat(256) },
    { fileName: 7 },
    { sizeBytes: 0 },
    { sizeBytes: 1.5 },
    { sizeBytes: "120" },
    { pageCount: 0 },
    { pageCount: 2.5 },
    { pageCount: "3" },
  ];
  for (const extra of bad) {
    const r = await link(admin, "annex-p1", "att-3", pdfA, extra);
    assert.equal(r.status, 400, JSON.stringify(extra));
  }
  const longId = await link(admin, "annex-p1", "a".repeat(129), pdfA);
  assert.equal(longId.status, 400);
  const nothing = await pool.query(
    "SELECT 1 FROM project_attachment_files WHERE project_id='annex-p1' AND attachment_id='att-3'",
  );
  assert.equal(nothing.rowCount, 0);
});

test("organizations are isolated: foreign proposals 404, foreign files 400", async () => {
  const foreignProject = await link(admin, "annex-foreign", "att-f", pdfA);
  assert.equal(foreignProject.status, 404);
  assert.equal((await list(admin, "annex-foreign")).status, 404);
  assert.equal((await list(admin, "annex-missing")).status, 404);
  assert.equal((await link(admin, "annex-missing", "att-1", pdfA)).status, 404);
  const foreignFile = await link(admin, "annex-p1", "att-3", pdfOther);
  assert.equal(foreignFile.status, 400);
  assert.equal(foreignFile.body.code, "unknown_document_asset");
  const ownFileElsewhere = await link(other, "annex-foreign", "att-f", pdfA);
  assert.equal(ownFileElsewhere.status, 400);
  assert.equal(ownFileElsewhere.body.code, "unknown_document_asset");
});

test("repeating the same link is idempotent; another file conflicts", async () => {
  const first = await link(admin, "annex-p1", "att-1", pdfA);
  assert.equal(first.status, 200);
  assert.equal(first.body.status, "unchanged");
  assert.equal(first.body.attachment.sha256, pdfA);
  // Editors repeat it too (another device of the team uploading the same bytes).
  assert.equal((await link(editor, "annex-p1", "att-1", pdfA)).status, 200);

  const conflict = await link(admin, "annex-p1", "att-1", pdfB);
  assert.equal(conflict.status, 409);
  assert.equal(conflict.body.code, "attachment_conflict");
  assert.equal(conflict.body.attachment.sha256, pdfA, "the current link");
  assert.equal(typeof conflict.body.error, "string");
  const stored = await pool.query(
    "SELECT sha256 FROM project_attachment_files WHERE organization_id=$1 AND project_id='annex-p1' AND attachment_id='att-1'",
    [admin.organizationId],
  );
  assert.deepEqual(stored.rows, [{ sha256: pdfA }]);
});

test("trash, unknown attachment ids and non-PDF files are refused", async () => {
  const deleted = await request(
    "DELETE",
    "/api/projects/annex-trash?baseVersion=1",
    admin.token,
  );
  assert.equal(deleted.status, 200, JSON.stringify(deleted.body));
  const trashed = await link(admin, "annex-trash", "att-t", pdfA);
  assert.equal(trashed.status, 409);
  assert.equal(trashed.body.code, "project_deleted");

  const absent = await link(admin, "annex-p1", "att-not-there", pdfA);
  assert.equal(absent.status, 409);
  assert.equal(absent.body.code, "attachment_not_in_project");

  const image = await link(admin, "annex-p1", "att-3", png);
  assert.equal(image.status, 415);
  assert.equal(image.body.code, "unsupported_media_type");
  const rows = await pool.query(
    "SELECT attachment_id FROM project_attachment_files WHERE project_id IN ('annex-trash','annex-p1') ORDER BY attachment_id",
  );
  assert.deepEqual(
    rows.rows.map((r) => r.attachment_id),
    ["att-1", "att-2"],
  );
});

test("a copy made by an older client resolves the original's link, only inside its organization", async () => {
  assert.equal(
    (await link(admin, "annex-orig", "att-shared", pdfA)).status,
    201,
  );
  assert.equal((await link(admin, "annex-orig", "att-solo", pdfB)).status, 201);
  // A later proposal of the same organization links the same id to other bytes: the oldest link wins.
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(
    (await link(admin, "annex-orig-later", "att-shared", pdfB)).status,
    201,
  );
  // Another organization links the same attachment id: never visible to this one.
  assert.equal(
    (await link(other, "annex-foreign", "att-shared", pdfOther)).status,
    201,
  );

  const copy = await list(admin, "annex-copy");
  assert.equal(copy.status, 200);
  assert.deepEqual(
    copy.body.attachments.map((a: any) => ({
      attachmentId: a.attachmentId,
      projectId: a.projectId,
      sha256: a.sha256,
      inherited: a.inherited,
      sourceProjectId: a.sourceProjectId,
    })),
    [
      {
        attachmentId: "att-shared",
        projectId: "annex-copy",
        sha256: pdfA,
        inherited: true,
        sourceProjectId: "annex-orig",
      },
      {
        attachmentId: "att-solo",
        projectId: "annex-copy",
        sha256: pdfB,
        inherited: true,
        sourceProjectId: "annex-orig",
      },
    ],
    "att-own has no link anywhere and is not listed",
  );

  // Its own link takes precedence over the inherited one once the copy links it.
  assert.equal(
    (await link(editor, "annex-copy", "att-solo", pdfA)).status,
    201,
  );
  const after = await list(reader, "annex-copy");
  const solo = after.body.attachments.find(
    (a: any) => a.attachmentId === "att-solo",
  );
  assert.equal(solo.sha256, pdfA);
  assert.equal(solo.inherited, false);
  assert.equal(solo.sourceProjectId, "annex-copy");

  const foreign = await list(other, "annex-foreign");
  assert.deepEqual(
    foreign.body.attachments.map((a: any) => [a.attachmentId, a.sha256]),
    [["att-shared", pdfOther]],
    "att-f is unlinked in its organization and never borrows from another",
  );
});

test("linking leaves projects.version, updated_at and every downloaded document untouched", async () => {
  await push(admin, proposal("annex-stable", ["att-s1", "att-s2"]));
  const pull = async () => {
    const r = await request("POST", "/api/sync/pull", admin.token, {});
    assert.equal(r.status, 200);
    return r.body.projects;
  };
  const getOne = async () =>
    (await request("GET", "/api/projects/annex-stable", admin.token)).text;
  const before = await projectRow("annex-stable");
  const pulledBefore = await pull();
  const oneBefore = await getOne();

  assert.equal((await link(admin, "annex-stable", "att-s1", pdfA)).status, 201);
  assert.equal((await link(admin, "annex-stable", "att-s1", pdfA)).status, 200);
  assert.equal((await link(admin, "annex-stable", "att-s1", pdfB)).status, 409);
  assert.equal(
    (await link(editor, "annex-stable", "att-s2", pdfB)).status,
    201,
  );

  assert.deepEqual(await projectRow("annex-stable"), before);
  assert.deepEqual(
    await pull(),
    pulledBefore,
    "an older client downloads exactly the same projects",
  );
  assert.equal(await getOne(), oneBefore);
  assert.ok(
    !JSON.stringify(pulledBefore).includes("JVBERi0"),
    "PDFs are never inlined in project documents",
  );
});

test("catalog annexes are excluded from manual links and concurrent PUTs yield one 201 and one 409", async () => {
  const projWithCatalog = proposal("annex-cat", ["att-race"]);
  projWithCatalog.customization.attachedPdfs.push({
    id: "att-catalog-panel-1",
    name: "Ficha.pdf",
    origin: "catalog",
    enabled: true,
    pageCount: 2,
    sizeBytes: 1024,
  } as any);
  await push(admin, projWithCatalog);

  const catPut = await link(admin, "annex-cat", "att-catalog-panel-1", pdfA);
  assert.equal(catPut.status, 409);
  assert.equal(catPut.body.code, "attachment_not_in_project");

  const [r1, r2] = await Promise.all([
    link(admin, "annex-cat", "att-race", pdfA),
    link(editor, "annex-cat", "att-race", pdfB),
  ]);
  const statuses = [r1.status, r2.status].sort((a, b) => a - b);
  assert.deepEqual(statuses, [201, 409]);
  const conflict = r1.status === 409 ? r1 : r2;
  assert.equal(conflict.body.code, "attachment_conflict");
});

test("migration 013 is idempotent and keeps existing links", async () => {
  const count = async () =>
    Number(
      (await pool.query("SELECT count(*) FROM project_attachment_files"))
        .rows[0].count,
    );
  const before = await count();
  assert.ok(before > 0);
  await migrateDatabase(pool);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await projectAttachmentFiles(client);
    await projectAttachmentFiles(client);
    await client.query("COMMIT");
  } finally {
    client.release();
  }
  assert.equal(await count(), before);
  const versions = (
    await pool.query("SELECT version FROM schema_migrations ORDER BY version")
  ).rows.map((r) => r.version);
  assert.equal(versions.filter((v) => v === 13).length, 1);
});
