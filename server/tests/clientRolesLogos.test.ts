import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type pg from "pg";
import { validateClientInput } from "../../shared/clients.js";
import { emptyQuotationContent, type QuotationContent } from "../../shared/quotations/types.js";
import { validateQuotationContent } from "../../shared/quotations/validation.js";
import { call, startApi, type App, type TestApi } from "./helpers/api.js";
import { provisionRole, seedAdmin } from "./helpers/accounts.js";

/** 1×1 PNG with a real signature: the asset route checks the bytes, not only the declared type. */
const PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const UNKNOWN = `asset:sha256:${"b".repeat(64)}`;
let api: TestApi;
let pool: pg.Pool;
let app: App;
let admin: any, editor: any, reader: any, other: any;
let logo: string;
const request = (method: string, path: string, user?: any, body?: unknown) => call(app, method, path, user, body);
const register = (name: string, organizationName?: string) => seedAdmin(pool, app, name, { organizationName });
const provision = (role: string, name: string, owner = admin) => provisionRole(app, owner, role, name);
const upload = async (user: any, content = PNG) => {
  const response = await request("POST", "/api/document-assets", user, { content });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  return response.body.ref as string;
};
const quotation = (client: Record<string, unknown>, status: QuotationContent["status"] = "draft") =>
  emptyQuotationContent("2026-12-16", {
    status,
    exchangeRate: 60,
    client: {
      name: "Distribuidora Solar del Caribe",
      attention: "",
      taxId: "",
      phone: "",
      email: "",
      address: "",
      ...client,
    },
    items: [
      {
        id: "line-1",
        kind: "item",
        description: "Inversor 10 kW",
        quantity: 1,
        unit: "UD",
        unitPriceCents: 9_500_000,
        discountPct: 0,
        taxable: true,
      },
    ],
  } as Partial<QuotationContent>);
const putQuotation = (user: any, id: string, baseVersion: number, content: unknown) =>
  request("PUT", `/api/quotations/${id}`, user, { baseVersion, content });

before(
  async () => {
    ({ pool, app } = api = await startApi("solarsim-client-roles"));
    admin = await register("roles-admin");
    other = await register("roles-other", "Otra empresa");
    editor = await provision("EDITOR", "roles-editor");
    reader = await provision("LECTOR", "roles-reader");
    logo = await upload(editor);
  },
  { timeout: 120000 },
);
after(() => api?.database.stop());

test("shared validation: role defaults to cliente; the logo is empty, a reference or a real PNG/JPEG/WebP", () => {
  const plain = validateClientInput({ name: "Ana" });
  assert.ok(plain.ok);
  assert.equal(plain.value.role, "cliente");
  assert.equal(plain.value.logo, "");
  for (const role of ["cliente", "proveedor", "ambos"]) {
    const result = validateClientInput({ name: "Ana", role });
    assert.ok(result.ok && result.value.role === role, role);
  }
  assert.ok(validateClientInput({ name: "Ana", logo: UNKNOWN }).ok);
  assert.ok(validateClientInput({ name: "Ana", logo: PNG }).ok);
  for (const invalid of [
    { name: "Ana", role: "socio" },
    { name: "Ana", role: "toString" },
    { name: "Ana", logo: 12 },
    { name: "Ana", logo: "https://example.test/logo.png" },
    // An SVG or an HTML page disguised as PNG never passes: the bytes decide.
    { name: "Ana", logo: "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=" },
    { name: "Ana", logo: "data:image/png;base64,PGh0bWw+PC9odG1sPg==" },
    { name: "Ana", logo: `${PNG.slice(0, -2)}${"A".repeat(700_000)}==` },
  ])
    assert.equal(validateClientInput(invalid).ok, false, JSON.stringify(invalid).slice(0, 80));
  // The printed recipient of a quotation: optional role and logo, same image rules as the issuer's logo.
  const printed = validateQuotationContent(quotation({ role: "proveedor", logo }));
  assert.ok(printed.ok);
  assert.equal(printed.value.client.role, "proveedor");
  assert.equal(printed.value.client.logo, logo);
  const legacy = validateQuotationContent(quotation({}));
  assert.ok(legacy.ok);
  assert.equal("role" in legacy.value.client, false, "a quotation without role keeps printing as before");
  assert.equal("logo" in legacy.value.client, false);
  assert.equal(validateQuotationContent(quotation({ role: "socio" })).ok, false);
  assert.equal(validateQuotationContent(quotation({ logo: "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=" })).ok, false);
});

test("migration 017 adds role and logo to clients with defaults for existing rows", async () => {
  const migration = (await pool.query("SELECT name FROM schema_migrations WHERE version=17")).rows[0];
  assert.equal(migration?.name, "client_role_and_logo");
  const columns = (
    await pool.query(
      "SELECT column_name, column_default, is_nullable FROM information_schema.columns WHERE table_name='clients' AND column_name IN ('role','logo') ORDER BY column_name",
    )
  ).rows;
  assert.deepEqual(
    columns.map((c) => [c.column_name, c.is_nullable]),
    [
      ["logo", "NO"],
      ["role", "NO"],
    ],
  );
  await assert.rejects(
    pool.query(
      "INSERT INTO clients (organization_id,id,name,role,created_by_id,created_by_name) VALUES ($1,'bad-role','X','socio',$2,'x')",
      [admin.organizationId, admin.id],
    ),
  );
});

test("suppliers and logos are written with CAS; readers and other tenants cannot write", async () => {
  const created = await request("PUT", "/api/clients/supplier-1", editor, {
    kind: "empresa",
    role: "proveedor",
    name: "Distribuidora Solar del Caribe",
    taxId: "1-01-55555-1",
    logo,
    baseVersion: 0,
  });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  assert.equal(created.body.client.role, "proveedor");
  assert.equal(created.body.client.logo, logo);
  const listed = (await request("GET", "/api/clients", reader)).body.clients.find((c: any) => c.id === "supplier-1");
  assert.equal(listed.role, "proveedor");
  assert.equal(listed.logo, logo, "the list carries the reference, never the image");
  assert.equal(
    (await request("PUT", "/api/clients/supplier-1", reader, { name: "Lector", role: "cliente", baseVersion: 1 }))
      .status,
    403,
  );
  assert.equal(
    (await request("PUT", "/api/clients/supplier-reader", reader, { name: "Lector", baseVersion: 0 })).status,
    403,
  );
  const stale = await request("PUT", "/api/clients/supplier-1", admin, { name: "X", role: "cliente", baseVersion: 7 });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.client.role, "proveedor");
  // Other tenants: the same id is another record, and this organization's asset is unknown to them.
  const foreign = await request("PUT", "/api/clients/supplier-1", other, { name: "Ajeno", logo, baseVersion: 0 });
  assert.equal(foreign.status, 400);
  assert.equal(foreign.body.code, "unknown_document_asset");
  const removed = await request("PUT", "/api/clients/supplier-1", admin, {
    kind: "empresa",
    role: "ambos",
    name: "Distribuidora Solar del Caribe",
    logo: "",
    baseVersion: 1,
  });
  assert.equal(removed.status, 200);
  assert.equal(removed.body.client.role, "ambos");
  assert.equal(removed.body.client.logo, "");
  assert.equal(removed.body.client.version, 2);
});

test("logos travel as asset references: inline images and unknown assets are refused", async () => {
  const inline = await request("PUT", "/api/clients/logo-inline", editor, {
    name: "Inline",
    logo: PNG,
    baseVersion: 0,
  });
  assert.equal(inline.status, 400);
  assert.equal(inline.body.code, "inline_image_not_allowed");
  const unknown = await request("PUT", "/api/clients/logo-unknown", editor, {
    name: "Desconocido",
    logo: UNKNOWN,
    baseVersion: 0,
  });
  assert.equal(unknown.status, 400);
  assert.equal(unknown.body.code, "unknown_document_asset");
  assert.deepEqual(unknown.body.missing, ["b".repeat(64)]);
  assert.equal(
    (await pool.query("SELECT count(*)::int AS n FROM clients WHERE id IN ('logo-inline','logo-unknown')")).rows[0].n,
    0,
  );
});

test("an older client that does not send role or logo keeps the stored ones", async () => {
  const created = await request("PUT", "/api/clients/supplier-old", admin, {
    kind: "empresa",
    role: "proveedor",
    name: "Paneles del Cibao",
    logo,
    baseVersion: 0,
  });
  assert.equal(created.status, 200);
  // 2.19.x sends exactly these keys.
  const older = await request("PUT", "/api/clients/supplier-old", editor, {
    kind: "empresa",
    name: "Paneles del Cibao SRL",
    taxId: "",
    phone: "809-555-0110",
    email: "",
    address: "",
    province: "Santiago",
    notes: "",
    baseVersion: 1,
  });
  assert.equal(older.status, 200, JSON.stringify(older.body));
  assert.equal(older.body.client.name, "Paneles del Cibao SRL");
  assert.equal(older.body.client.role, "proveedor");
  assert.equal(older.body.client.logo, logo);
  // A new record from an older client (or an agent) is a client without logo.
  const plain = await request("PUT", "/api/clients/plain-old", editor, { name: "Cliente antiguo", baseVersion: 0 });
  assert.equal(plain.body.client.role, "cliente");
  assert.equal(plain.body.client.logo, "");
});

test("quotations print the recipient's logo as an asset reference; older clients keep it when changing status", async () => {
  const inline = await putQuotation(editor, "q-recipient-inline", 0, quotation({ role: "proveedor", logo: PNG }));
  assert.equal(inline.status, 400);
  assert.equal(inline.body.code, "inline_image_not_allowed");
  const unknown = await putQuotation(editor, "q-recipient-unknown", 0, quotation({ logo: UNKNOWN }));
  assert.equal(unknown.status, 400);
  assert.equal(unknown.body.code, "unknown_document_asset");
  const draft = await putQuotation(
    editor,
    "q-recipient",
    0,
    quotation({ role: "proveedor", logo, name: "Distribuidora Solar del Caribe" }),
  );
  assert.equal(draft.status, 200, JSON.stringify(draft.body));
  assert.equal(draft.body.quotation.client.role, "proveedor");
  assert.equal(draft.body.quotation.client.logo, logo);
  const issued = await putQuotation(
    editor,
    "q-recipient",
    1,
    quotation({ role: "proveedor", logo, name: "Distribuidora Solar del Caribe" }, "issued"),
  );
  assert.equal(issued.status, 200, JSON.stringify(issued.body));
  // A 2.19.x client rebuilds `client` with the keys it knows: accepting is a pure status change that keeps them.
  const older = await putQuotation(
    editor,
    "q-recipient",
    2,
    quotation({ name: "Distribuidora Solar del Caribe" }, "accepted"),
  );
  assert.equal(older.status, 200, JSON.stringify(older.body));
  assert.equal(older.body.quotation.status, "accepted");
  assert.equal(older.body.quotation.client.role, "proveedor");
  assert.equal(older.body.quotation.client.logo, logo);
  // Any other change of the printed recipient is still an edit of a locked quotation.
  const edited = await putQuotation(
    editor,
    "q-recipient",
    3,
    quotation({ name: "Otro nombre", role: "proveedor", logo }, "void"),
  );
  assert.equal(edited.status, 400);
  assert.equal(edited.body.code, "quotation_locked");
  // LECTOR never writes.
  assert.equal(
    (await putQuotation(reader, "q-recipient-reader", 0, quotation({ role: "proveedor", logo }))).status,
    403,
  );
});
