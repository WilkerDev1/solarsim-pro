import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import pg from "pg";
import jwt from "jsonwebtoken";
import { createApp } from "../src/app.js";
import {
  makePrimary,
  primaryFollowsRequest,
} from "./helpers/primaryOrganization.js";
import { REGISTRATION_DISABLED_BODY } from "../../shared/accounts.js";
import { asClient } from "./helpers/clientHeader.js";
import { migrateDatabase } from "../src/database/migrations.js";
import { projectCreatedAtBackfill } from "../src/database/007_project_created_at.js";
import { readConfig } from "../src/config.js";
import {
  FEATURE_POLICY_V2_CLIENT_VERSION,
  FEATURE_POLICY_V3_CLIENT_VERSION,
} from "../../shared/clientVersion.js";
import {
  startEphemeralPostgres,
  type EphemeralPostgres,
} from "./helpers/ephemeralPostgres.js";
import { provisionAccount, seedAdmin } from "./helpers/accounts.js";
const secret =
  "test-only-private-secret-never-used-outside-local-tests-0123456789";
let database: EphemeralPostgres;
let pool: pg.Pool;
let app: ReturnType<typeof createApp>;
/** Without `primaryFollowsRequest`: for the single-company rules themselves. */
let raw: ReturnType<typeof createApp>;
let admin: any, other: any, editor: any, reader: any;
/** Cliente que ya entiende la política de tres claves (`quotations`). */
const NEW = {
  "X-SolarSim-Client": `desktop/${FEATURE_POLICY_V3_CLIENT_VERSION}`,
};
/** Cliente que entiende solo la política de dos claves (2.8.0 … 2.9.x). */
const V2 = {
  "X-SolarSim-Client": `desktop/${FEATURE_POLICY_V2_CLIENT_VERSION}`,
};
async function request(
  method: string,
  path: string,
  user?: any,
  body?: unknown,
  headers: Record<string, string> = {},
) {
  const response = await app.request(path, {
    method,
    headers: {
      ...(user ? { Authorization: `Bearer ${user.token}` } : {}),
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as any };
}
/** A new organization with its ADMIN, seeded in the database (public registration is not a fixture). */
const register = (name: string, organizationName?: string) =>
  seedAdmin(pool, app, name, { organizationName });
async function provision(role: string, name: string, owner = admin) {
  return provisionAccount(
    app,
    owner.token,
    { name, email: `${name}@example.test`, role },
    "isolated-password",
  );
}
/** CAS base of the account manager (`users.version`). */
const versionOf = async (id: string) =>
  (await pool.query("SELECT version FROM users WHERE id=$1", [id])).rows[0]
    .version as number;
const project = (id: string) => ({
  id,
  client: { name: "Prueba", projectId: "SP-TEST" },
  specs: { panelPowerW: 620, panelCount: 10 },
  monthlyConsumptionKWh: Array(12).fill(500),
});
const equipment = (id: string) => ({
  id,
  type: "panel",
  brand: "Canadian Solar",
  modelSeries: "TEST",
  displayName: "Panel prueba",
  powerW: 620,
  supplierPrices: [{ id: "offer", priceUSD: 100 }],
});
before(
  async () => {
    database = await startEphemeralPostgres("solarsim-integration");
    pool = database.pool;
    await migrateDatabase(pool);
    await migrateDatabase(pool); // idempotent upgrades preserve records
    raw = asClient(createApp({ pool, jwtSecret: secret, logging: false }));
    app = asClient(
      primaryFollowsRequest(
        createApp({ pool, jwtSecret: secret, logging: false }),
        pool,
      ),
    );
    admin = await register("admin");
    other = await register("other", "Otra empresa");
    editor = await provision("EDITOR", "editor");
    reader = await provision("VIEWER", "reader");
  },
  { timeout: 120000 },
);
after(async () => {
  await database?.stop();
});
test("startup rejects missing secrets and publicly exposed defaults", () => {
  assert.throws(() => readConfig({}), /JWT_SECRET/);
  assert.throws(
    () =>
      createApp({ pool, jwtSecret: "solarsim_enterprise_jwt_secret_key_2026" }),
    /public defaults/,
  );
  assert.throws(
    () =>
      readConfig({ JWT_SECRET: secret, DB_PASSWORD: "solarsim_secret_2026" }),
    /DB_PASSWORD/,
  );
});
test("public registration is closed: 403 registration_disabled and nothing is created", async () => {
  const before = (await pool.query("SELECT COUNT(*) FROM organizations"))
    .rows[0].count;
  const registered = await request("POST", "/api/auth/register", undefined, {
    name: "registrant",
    email: "registrant@example.test",
    password: "isolated-password",
  });
  assert.equal(registered.status, 403);
  assert.deepEqual(registered.body, REGISTRATION_DISABLED_BODY);
  assert.equal(
    (await pool.query("SELECT COUNT(*) FROM organizations")).rows[0].count,
    before,
  );
  assert.equal(
    (
      await pool.query("SELECT 1 FROM users WHERE email=$1", [
        "registrant@example.test",
      ])
    ).rows.length,
    0,
  );
});
test("signed stale role and disabled user cannot keep privileged access", async () => {
  await pool.query("UPDATE users SET role=$1 WHERE id=$2", [
    "LECTOR",
    editor.id,
  ]);
  assert.equal(
    (
      await request("PATCH", "/api/organization/features", editor, {
        settings: { selfConsumptionProjection: true },
        baseVersion: 1,
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await request("POST", "/api/sync/push", editor, {
        projects: [project("reader-blocked")],
      })
    ).status,
    403,
  );
  await pool.query("UPDATE users SET role=$1,is_active=FALSE WHERE id=$2", [
    "EDITOR",
    editor.id,
  ]);
  const disabled = await request("GET", "/api/auth/me", editor);
  assert.equal(disabled.status, 403);
  assert.equal(disabled.body.code, "account_disabled");
  await pool.query("UPDATE users SET is_active=TRUE WHERE id=$1", [editor.id]);
});
test("expired access never authorizes mutation; explicit refresh has a bounded 30-day lifetime", async () => {
  const fields = {
    id: admin.id,
    organizationId: admin.organizationId,
    role: "ADMIN",
    iat: Math.floor(Date.now() / 1000) - 8 * 86400,
  };
  const expired = { token: jwt.sign(fields, secret, { expiresIn: "7d" }) };
  assert.equal(
    (
      await request("PATCH", "/api/organization/features", expired, {
        settings: { selfConsumptionProjection: true },
        baseVersion: 1,
      })
    ).status,
    401,
  );
  assert.equal(
    (await request("POST", "/api/auth/refresh", expired)).status,
    200,
  );
  const ancient = {
    token: jwt.sign(
      { ...fields, iat: Math.floor(Date.now() / 1000) - 31 * 86400 },
      secret,
      { expiresIn: "7d" },
    ),
  };
  assert.equal(
    (await request("POST", "/api/auth/refresh", ancient)).status,
    401,
  );
});
test("feature policy defaults legacy, readers can view, ADMIN saves with CAS and tenant isolation", async () => {
  // Lectura según la versión del cliente: los anteriores a la política de dos claves (aquí el 2.7.1 de las suites)
  // reciben solo `selfConsumptionProjection`; 2.8.0 … 2.9.x, las dos que conocen; los nuevos, las tres (la fila
  // guardada con menos claves se completa con el default).
  const initial = await request("GET", "/api/organization/features", reader);
  assert.deepEqual(initial.body.settings, { selfConsumptionProjection: false });
  assert.deepEqual(
    (
      await request("GET", "/api/organization/features", reader, undefined, {
        "X-SolarSim-Client": "desktop/2.7.4",
      })
    ).body.settings,
    { selfConsumptionProjection: false },
    "2.7.4 valida exactamente una clave",
  );
  assert.deepEqual(
    (await request("GET", "/api/organization/features", reader, undefined, NEW))
      .body.settings,
    {
      selfConsumptionProjection: false,
      netMeteringRegimeSelector: true,
      quotations: true,
    },
  );
  assert.deepEqual(
    (await request("GET", "/api/organization/features", reader, undefined, V2))
      .body.settings,
    { selfConsumptionProjection: false, netMeteringRegimeSelector: true },
    "2.8.0 … 2.9.x validan exactamente dos claves",
  );
  // Un rol falso en el JWT no basta: el PATCH comprueba el rol actual en la base de datos.
  for (const role of ["ADMIN", "VIEWER"]) {
    const forged = {
      token: jwt.sign(
        {
          id: reader.id,
          organizationId: reader.organizationId,
          authVersion: reader.authVersion,
          role,
        },
        secret,
        { expiresIn: "1h" },
      ),
    };
    assert.equal(
      (
        await request(
          "PATCH",
          "/api/organization/features",
          forged,
          {
            settings: {
              selfConsumptionProjection: true,
              netMeteringRegimeSelector: false,
              quotations: true,
            },
            baseVersion: 1,
          },
          NEW,
        )
      ).status,
      403,
      `claim ${role} de un Lector`,
    );
  }
  assert.equal(
    (
      await request("PATCH", "/api/organization/features", editor, {
        settings: {
          selfConsumptionProjection: true,
          netMeteringRegimeSelector: false,
          quotations: true,
        },
        baseVersion: 1,
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await request("PATCH", "/api/organization/features", admin, {
        settings: {
          selfConsumptionProjection: "yes",
          netMeteringRegimeSelector: true,
          quotations: true,
        },
        baseVersion: 1,
      })
    ).status,
    400,
  );
  // Un cliente anterior a 2.8.0 (aquí 2.7.1, el de las suites) no guarda, con ninguna forma; tampoco una clave
  // desconocida o no booleana: 400 y sin cambios.
  for (const settings of [
    { selfConsumptionProjection: true },
    { selfConsumptionProjection: true, netMeteringRegimeSelector: false },
    {
      selfConsumptionProjection: true,
      netMeteringRegimeSelector: true,
      unknownFeature: true,
    },
    { selfConsumptionProjection: true, netMeteringRegimeSelector: "no" },
  ])
    assert.equal(
      (
        await request("PATCH", "/api/organization/features", admin, {
          settings,
          baseVersion: 1,
        })
      ).status,
      400,
    );
  assert.equal(
    (await request("GET", "/api/organization/features", reader)).body.version,
    1,
  );
  assert.equal(
    (
      await request("PATCH", "/api/organization/features", admin, {
        settings: {
          selfConsumptionProjection: true,
          netMeteringRegimeSelector: false,
          quotations: false,
        },
        baseVersion: 1,
      })
    ).status,
    400,
    "2.7.1 con la forma completa tampoco guarda",
  );
  // Un cliente 2.8.0 … 2.9.x (o una prerrelease anterior a V3) solo guarda sus dos claves: con tres, 400.
  for (const header of [
    V2,
    { "X-SolarSim-Client": "desktop/2.9.4" },
    { "X-SolarSim-Client": "desktop/2.10.0-beta.1" },
  ])
    assert.equal(
      (
        await request(
          "PATCH",
          "/api/organization/features",
          admin,
          {
            settings: {
              selfConsumptionProjection: true,
              netMeteringRegimeSelector: false,
              quotations: false,
            },
            baseVersion: 1,
          },
          header,
        )
      ).status,
      400,
      `${header["X-SolarSim-Client"]} no puede cambiar quotations`,
    );
  const saved = await request(
    "PATCH",
    "/api/organization/features",
    admin,
    {
      settings: {
        selfConsumptionProjection: true,
        netMeteringRegimeSelector: false,
        quotations: false,
      },
      baseVersion: 1,
    },
    NEW,
  );
  assert.equal(saved.body.version, 2);
  assert.deepEqual(saved.body.settings, {
    selfConsumptionProjection: true,
    netMeteringRegimeSelector: false,
    quotations: false,
  });
  assert.deepEqual(
    (await request("GET", "/api/organization/features", reader, undefined, NEW))
      .body.settings,
    {
      selfConsumptionProjection: true,
      netMeteringRegimeSelector: false,
      quotations: false,
    },
  );
  // Un cliente 2.9.x sigue viendo sus dos claves aunque la fila ya tenga tres.
  assert.deepEqual(
    (await request("GET", "/api/organization/features", reader, undefined, V2))
      .body.settings,
    { selfConsumptionProjection: true, netMeteringRegimeSelector: false },
  );
  // Un cliente anterior sigue viendo una sola clave aunque la fila ya tenga tres.
  assert.deepEqual(
    (await request("GET", "/api/organization/features", reader)).body.settings,
    { selfConsumptionProjection: true },
  );
  assert.equal(
    (
      await request(
        "PATCH",
        "/api/organization/features",
        admin,
        {
          settings: {
            selfConsumptionProjection: false,
            netMeteringRegimeSelector: true,
            quotations: true,
          },
          baseVersion: 1,
        },
        NEW,
      )
    ).status,
    409,
  );
  // Un cliente 2.9.x guarda sus dos claves y conserva `quotations` (no la conoce): la respuesta le trae sus dos.
  const fromV2 = await request(
    "PATCH",
    "/api/organization/features",
    admin,
    {
      settings: {
        selfConsumptionProjection: true,
        netMeteringRegimeSelector: true,
      },
      baseVersion: 2,
    },
    V2,
  );
  assert.equal(fromV2.status, 200);
  assert.deepEqual(fromV2.body, {
    organizationId: admin.organizationId,
    version: 3,
    settings: {
      selfConsumptionProjection: true,
      netMeteringRegimeSelector: true,
    },
  });
  assert.deepEqual(
    (await request("GET", "/api/organization/features", reader, undefined, NEW))
      .body.settings,
    {
      selfConsumptionProjection: true,
      netMeteringRegimeSelector: true,
      quotations: false,
    },
    "el false de quotations sigue guardado",
  );
  assert.equal(
    (await request("GET", "/api/organization/features", other)).body.settings
      .selfConsumptionProjection,
    false,
  );
  // Autorización de publicación (la pide el Worker): misma lectura por versión.
  const share = await request("POST", "/api/auth/share-authorization", admin);
  assert.deepEqual(share.body.featurePolicy, {
    version: 3,
    settings: { selfConsumptionProjection: true },
  });
  const shareNew = await request(
    "POST",
    "/api/auth/share-authorization",
    admin,
    undefined,
    { "X-SolarSim-Client": "share-viewer/2.8.0" },
  );
  assert.deepEqual(shareNew.body.featurePolicy, {
    version: 3,
    settings: {
      selfConsumptionProjection: true,
      netMeteringRegimeSelector: true,
    },
  });
  const shareV3 = await request(
    "POST",
    "/api/auth/share-authorization",
    admin,
    undefined,
    { "X-SolarSim-Client": `share-viewer/${FEATURE_POLICY_V3_CLIENT_VERSION}` },
  );
  assert.deepEqual(shareV3.body.featurePolicy, {
    version: 3,
    settings: {
      selfConsumptionProjection: true,
      netMeteringRegimeSelector: true,
      quotations: false,
    },
  });
  assert.equal(
    (await request("POST", "/api/auth/share-authorization", reader)).status,
    403,
  );
});
test("project updates require baseVersion; simultaneous edits cannot both commit", async () => {
  const created = (
    await request("POST", "/api/sync/push", editor, {
      projects: [project("occ-project")],
    })
  ).body.results[0];
  assert.equal(created.version, 1);
  const missing = (
    await request("POST", "/api/sync/push", editor, {
      projects: [project("occ-project")],
    })
  ).body.results[0];
  assert.equal(missing.reason, "base_version_required");
  const simultaneous = await Promise.all(
    ["A", "B"].map((name) =>
      request("POST", "/api/sync/push", editor, {
        projects: [
          {
            ...project("occ-project"),
            baseVersion: 1,
            client: { name, projectId: "SP-TEST" },
          },
        ],
      }),
    ),
  );
  assert.deepEqual(simultaneous.map((r) => r.body.results[0].status).sort(), [
    "conflict",
    "updated",
  ]);
  const row = (
    await pool.query("SELECT version FROM projects WHERE id=$1", [
      "occ-project",
    ])
  ).rows[0];
  assert.equal(row.version, 2);
  const history = await request(
    "GET",
    "/api/projects/occ-project/history",
    admin,
  );
  assert.equal(history.body.history.length, 1);
  assert.equal(history.body.history[0].version_number, 1);
  const stale = await request("POST", "/api/sync/push", editor, {
    projects: [
      { ...project("occ-project"), baseVersion: 1, forceOverwrite: true },
    ],
  });
  assert.equal(stale.body.results[0].status, "conflict");
});
test("foreign organization project claims and guessed identifiers never disclose or fork existing documents", async () => {
  const collision = (
    await request("POST", "/api/sync/push", other, {
      projects: [project("occ-project")],
    })
  ).body.results[0];
  assert.equal(collision.reason, "organization_mismatch");
  assert.equal(collision.serverProject, undefined);
  const foreign = (
    await request("POST", "/api/sync/push", other, {
      projects: [
        { ...project("foreign-upload"), organizationId: admin.organizationId },
      ],
    })
  ).body.results[0];
  assert.equal(foreign.reason, "organization_mismatch");
});
test("soft delete and restore increment versions; hard delete CAS and persistent tombstones prevent resurrection", async () => {
  await request("POST", "/api/sync/push", editor, {
    projects: [project("trash-project")],
  });
  const deleted = await request(
    "DELETE",
    "/api/projects/trash-project?baseVersion=1",
    editor,
  );
  assert.equal(deleted.body.version, 2);
  const restore = await request(
    "POST",
    "/api/projects/trash-project/restore?baseVersion=2",
    editor,
  );
  assert.equal(restore.body.version, 3);
  assert.equal(
    (
      await request(
        "DELETE",
        "/api/projects/trash-project?permanent=true&baseVersion=2",
        editor,
      )
    ).status,
    409,
  );
  assert.equal(
    (
      await request(
        "DELETE",
        "/api/projects/trash-project?permanent=true&baseVersion=3",
        editor,
      )
    ).status,
    409,
  );
  const again = await request(
    "DELETE",
    "/api/projects/trash-project?baseVersion=3",
    editor,
  );
  assert.equal(again.body.version, 4);
  assert.equal(
    (
      await request(
        "DELETE",
        "/api/projects/trash-project?permanent=true&baseVersion=4",
        editor,
      )
    ).status,
    200,
  );
  const resurrection = (
    await request("POST", "/api/sync/push", editor, {
      projects: [{ ...project("trash-project"), baseVersion: 4 }],
    })
  ).body.results[0];
  assert.equal(resurrection.reason, "deleted");
  assert.ok(
    (
      await request("POST", "/api/sync/pull", editor, {
        lastSyncTimestamp: "1970-01-01T00:00:00.000Z",
      })
    ).body.deletedIds.includes("trash-project"),
  );
});
test("soft delete and trash restore cannot bypass CAS by omitting the version", async () => {
  await request("POST", "/api/sync/push", editor, {
    projects: [project("required-cas")],
  });
  for (const suffix of [
    "",
    "?baseVersion=0",
    "?baseVersion=1.5",
    "?baseVersion=invalid",
  ]) {
    const rejected = await request(
      "DELETE",
      `/api/projects/required-cas${suffix}`,
      editor,
    );
    assert.equal(rejected.status, 409);
    assert.equal(rejected.body.serverVersion, 1);
  }
  const deleted = await request(
    "DELETE",
    "/api/projects/required-cas?baseVersion=1",
    editor,
  );
  assert.equal(deleted.body.version, 2);
  for (const suffix of ["", "?baseVersion=1", "?baseVersion=invalid"]) {
    const rejected = await request(
      "POST",
      `/api/projects/required-cas/restore${suffix}`,
      editor,
    );
    assert.equal(rejected.status, 409);
    assert.equal(rejected.body.serverProject.isDeleted, true);
    assert.equal(rejected.body.serverVersion, 2);
  }
  const restored = await request(
    "POST",
    "/api/projects/required-cas/restore?baseVersion=2",
    editor,
  );
  assert.equal(restored.body.version, 3);
  assert.equal(restored.body.project.isDeleted, false);
});
test("snapshot restoration uses current CAS and creates a new immutable version", async () => {
  const history = (
    await request("GET", "/api/projects/occ-project/history", admin)
  ).body.history;
  assert.equal(
    (
      await request(
        "POST",
        `/api/projects/occ-project/history/${history[0].id}/restore`,
        editor,
        { baseVersion: 1 },
      )
    ).status,
    409,
  );
  const restored = await request(
    "POST",
    `/api/projects/occ-project/history/${history[0].id}/restore`,
    editor,
    { baseVersion: 2 },
  );
  assert.equal(restored.body.version, 3);
  assert.equal(restored.body.project.client.name, "Prueba");
  assert.equal(
    (await request("GET", "/api/projects/occ-project/history", admin)).body
      .history.length,
    2,
  );
});
test("pull cursor preserves concurrent writes and zero consumption; purge emits tombstones", async () => {
  const start = (await request("POST", "/api/sync/pull", editor, {})).body
    .serverTimestamp;
  const p = {
    ...project("cursor-project"),
    monthlyConsumptionKWh: Array(12).fill(0),
  };
  const [pull] = await Promise.all([
    request("POST", "/api/sync/pull", editor, { lastSyncTimestamp: start }),
    request("POST", "/api/sync/push", editor, { projects: [p] }),
  ]);
  const later = await request("POST", "/api/sync/pull", editor, {
    lastSyncTimestamp: pull.body.serverTimestamp,
  });
  assert.ok(
    [...pull.body.projects, ...later.body.projects].some(
      (p) => p.id === "cursor-project" && p.monthlyConsumptionKWh[0] === 0,
    ),
  );
  await pool.query(
    "UPDATE projects SET is_deleted=TRUE,deleted_at=NOW()-INTERVAL '31 days' WHERE id='cursor-project'",
  );
  assert.ok(
    (
      await request("POST", "/api/sync/pull", editor, {})
    ).body.deletedIds.includes("cursor-project"),
  );
});
test("catalog ownership, CAS, supplier offers and tombstones survive races and foreign identifiers", async () => {
  const created = (
    await request("POST", "/api/equipment/batch", editor, {
      items: [equipment("occ-equipment")],
    })
  ).body.results[0];
  assert.equal(created.version, 1);
  const foreign = (
    await request("POST", "/api/equipment/batch", other, {
      items: [equipment("occ-equipment")],
    })
  ).body.results[0];
  assert.equal(foreign.reason, "organization_mismatch");
  const missing = (
    await request("POST", "/api/equipment/batch", editor, {
      items: [equipment("occ-equipment")],
    })
  ).body.results[0];
  assert.equal(missing.reason, "base_version_required");
  const parallel = await Promise.all(
    [110, 120].map((priceUSD) =>
      request("POST", "/api/equipment/batch", editor, {
        items: [
          {
            ...equipment("occ-equipment"),
            baseVersion: 1,
            supplierPrices: [{ id: "offer", priceUSD }],
          },
        ],
      }),
    ),
  );
  assert.deepEqual(parallel.map((r) => r.body.results[0].status).sort(), [
    "conflict",
    "updated",
  ]);
  assert.equal(
    (
      await request(
        "DELETE",
        "/api/equipment/occ-equipment?baseVersion=1",
        editor,
      )
    ).status,
    409,
  );
  assert.equal(
    (
      await request(
        "DELETE",
        "/api/equipment/occ-equipment?baseVersion=2",
        editor,
      )
    ).status,
    200,
  );
  assert.equal(
    (
      await request("POST", "/api/equipment/batch", editor, {
        items: [equipment("occ-equipment")],
      })
    ).body.results[0].reason,
    "deleted",
  );
  assert.ok(
    (await request("GET", "/api/equipment", editor)).body.deletedIds.includes(
      "occ-equipment",
    ),
  );
});
test("shared reference catalog prices stay private; hiding a shared model affects only requesting tenant", async () => {
  await pool.query(
    `INSERT INTO equipment_catalog(id,organization_id,type,brand,model_series,display_name,supplier_prices,details) VALUES('eq-mod-cs-620','org-electsun-default','panel','Canadian Solar','TEST','Shared','[{"priceUSD":123}]','{"supplierPrices":[{"priceUSD":123}],"preferredSupplierId":"private","datasheetAssetId":"tenant-private-file","imageAssetIds":["tenant-private-image"]}')`,
  );
  const item = (await request("GET", "/api/equipment", other)).body.items.find(
    (i) => i.id === "eq-mod-cs-620",
  );
  assert.deepEqual(item.supplierPrices, []);
  assert.equal(item.preferredSupplierId, undefined);
  assert.equal(item.datasheetAssetId, undefined);
  assert.equal(item.imageAssetIds, undefined);
  assert.equal(
    (await request("DELETE", "/api/equipment/eq-mod-cs-620", other)).status,
    200,
  );
  assert.equal(
    (await request("GET", "/api/equipment", other)).body.items.some(
      (i) => i.id === "eq-mod-cs-620",
    ),
    false,
  );
  assert.equal(
    (await request("GET", "/api/equipment", admin)).body.items.some(
      (i) => i.id === "eq-mod-cs-620",
    ),
    true,
  );
});

test("organization cannot lose its last active administrator", async () => {
  assert.equal(
    (
      await request("PATCH", `/api/users/${admin.id}`, admin, {
        baseVersion: await versionOf(admin.id),
        isActive: false,
      })
    ).body.code,
    "self_suspend_forbidden",
  );
  assert.equal(
    (
      await request("PATCH", `/api/users/${admin.id}`, admin, {
        baseVersion: await versionOf(admin.id),
        role: "EDITOR",
      })
    ).status,
    409,
  );
  assert.equal(
    (
      await request("POST", "/api/users", admin, {
        name: "bad",
        email: "bad@example.test",
        role: "ROOT",
      })
    ).status,
    400,
  );
});

async function waitForMembershipLocks(count: number) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const waiting = await pool.query(
      "SELECT count(*)::int AS count FROM pg_stat_activity WHERE datname=current_database() AND state='active' AND wait_event_type='Lock' AND query LIKE 'SELECT id FROM organizations WHERE id=%FOR UPDATE'",
    );
    if (waiting.rows[0].count >= count) return;
    await delay(10);
  }
  assert.fail(
    "Membership requests did not wait on the shared organization lock",
  );
}

test("simultaneous ADMIN deletions retain one active administrator", async () => {
  const first = await register("delete-race-first");
  const second = await provision("ADMIN", "delete-race-second", first);
  const blocker = await pool.connect();
  let pending: ReturnType<typeof request>[] = [];
  try {
    await blocker.query("BEGIN");
    await blocker.query("SELECT id FROM organizations WHERE id=$1 FOR UPDATE", [
      first.organizationId,
    ]);
    pending = [
      request(
        "DELETE",
        `/api/users/${second.id}?baseVersion=${await versionOf(second.id)}`,
        first,
      ),
      request(
        "DELETE",
        `/api/users/${first.id}?baseVersion=${await versionOf(first.id)}`,
        second,
      ),
    ];
    // Both actors authenticate before either can mutate membership.
    await waitForMembershipLocks(2);
  } finally {
    await blocker.query("ROLLBACK");
    blocker.release();
  }
  const results = await Promise.all(pending);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 401]);
  assert.equal(
    (
      await pool.query(
        "SELECT count(*)::int AS count FROM users WHERE organization_id=$1 AND is_active=TRUE AND role='ADMIN'",
        [first.organizationId],
      )
    ).rows[0].count,
    1,
  );
});

test("queued PATCH and DELETE revalidate a revoked ADMIN after the organization lock", async () => {
  for (const [method, change, expectedStatus] of [
    ["PATCH", "role='LECTOR'", 403],
    ["DELETE", "is_active=FALSE", 401],
  ] as const) {
    const owner = await register(`revoked-${method.toLowerCase()}`);
    const actor = await provision(
      "ADMIN",
      `actor-${method.toLowerCase()}`,
      owner,
    );
    const target = await provision(
      "EDITOR",
      `target-${method.toLowerCase()}`,
      owner,
    );
    const blocker = await pool.connect();
    let pending: ReturnType<typeof request> | undefined;
    try {
      await blocker.query("BEGIN");
      await blocker.query(
        "SELECT id FROM organizations WHERE id=$1 FOR UPDATE",
        [owner.organizationId],
      );
      const baseVersion = await versionOf(target.id);
      pending = request(
        method,
        method === "PATCH"
          ? `/api/users/${target.id}`
          : `/api/users/${target.id}?baseVersion=${baseVersion}`,
        actor,
        method === "PATCH"
          ? { baseVersion, name: "Unauthorized mutation" }
          : undefined,
      );
      await waitForMembershipLocks(1);
      // Emulate a preceding membership change while the request waits.
      await blocker.query(`UPDATE users SET ${change} WHERE id=$1`, [actor.id]);
      await blocker.query("COMMIT");
    } finally {
      await blocker.query("ROLLBACK");
      blocker.release();
    }
    assert.equal((await pending!).status, expectedStatus);
    assert.equal(
      (await pool.query("SELECT name FROM users WHERE id=$1", [target.id]))
        .rows[0].name,
      target.name,
    );
  }
});

test("malformed JSON object bodies are rejected before touching data", async () => {
  const rejected = await request(
    "PATCH",
    "/api/organization/features",
    admin,
    null,
  );
  assert.equal(rejected.status, 400);
  assert.equal(rejected.body.error, "Se requiere un objeto JSON");
  assert.equal(
    (await request("POST", "/api/equipment/batch", editor, [])).status,
    400,
  );
  assert.equal(
    (await request("POST", "/api/auth/login", undefined, 42)).status,
    400,
  );
});

test("retired organizations: their sessions end, their data stays intact and invisible, no new ones", async () => {
  const owner = await register("multi-owner", "Empresa inicial");
  const foreign = await register("multi-foreign", "Otra empresa");
  assert.equal(
    (
      await request("POST", "/api/sync/push", foreign, {
        projects: [project("multi-foreign-project")],
      })
    ).status,
    200,
  );
  // From here on the raw app: the database alone decides which organization is the primary one.
  await makePrimary(pool, owner.organizationId);
  const call = async (
    method: string,
    path: string,
    user?: any,
    body?: unknown,
  ) => {
    const response = await raw.request(path, {
      method,
      headers: {
        ...(user ? { Authorization: `Bearer ${user.token}` } : {}),
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, body: (await response.json()) as any };
  };
  assert.equal((await call("GET", "/api/auth/me", foreign)).status, 401);
  assert.equal((await call("POST", "/api/sync/pull", foreign, {})).status, 401);
  const signIn = await call("POST", "/api/auth/login", undefined, {
    email: foreign.email,
    password: "isolated-password",
  });
  assert.equal(signIn.status, 403);
  assert.equal(signIn.body.code, "organization_retired");
  const created = await call("POST", "/api/organizations", owner, {
    name: "Empresa independiente",
  });
  assert.equal(created.status, 410);
  assert.equal(created.body.code, "organizations_retired");
  assert.equal(
    (
      await call("POST", "/api/auth/switch-organization", owner, {
        organizationId: foreign.organizationId,
      })
    ).status,
    403,
  );
  const ownProjects = (await call("POST", "/api/sync/pull", owner, {})).body
    .projects;
  assert.ok(!ownProjects.some((p: any) => p.id === "multi-foreign-project"));
  assert.equal(
    (
      await pool.query("SELECT organization_id FROM projects WHERE id=$1", [
        "multi-foreign-project",
      ])
    ).rows[0].organization_id,
    foreign.organizationId,
  );
  const list = (await call("GET", "/api/organizations", owner)).body
    .organizations;
  assert.deepEqual(
    list.map((o: any) => o.id),
    [owner.organizationId],
  );
});
test("company profile uses CAS, preserves omitted RNC, and rejects foreign/editor writes", async () => {
  const owner = await register("profile-owner");
  const member = await provision("EDITOR", "profile-editor", owner);
  const profile = (await request("GET", "/api/organization/profile", owner))
    .body;
  const saved = await request("PATCH", "/api/organization/profile", owner, {
    baseVersion: profile.version,
    profile: {
      name: "Empresa fiscal",
      rncOrId: "TEST-123",
      phone: "8091234567",
    },
  });
  assert.equal(saved.status, 200);
  assert.equal(
    (
      await request("PATCH", "/api/organization/profile", owner, {
        baseVersion: profile.version,
        profile: { name: "Vieja" },
      })
    ).status,
    409,
  );
  const renamed = await request("PATCH", "/api/organization/profile", owner, {
    baseVersion: saved.body.version,
    profile: { name: "Nueva razón social" },
  });
  assert.equal(renamed.body.profile.rncOrId, "TEST-123");
  assert.equal(
    (
      await request("PATCH", "/api/organization/profile", member, {
        baseVersion: renamed.body.version,
        profile: { name: "Editor" },
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await request("PATCH", "/api/organization/profile", owner, {
        baseVersion: renamed.body.version,
        profile: { name: "Mal color", primaryColor: ["#123456"] },
      })
    ).status,
    400,
  );
  assert.notEqual(
    (await request("GET", "/api/organization/profile", other)).body.profile
      .name,
    "Nueva razón social",
  );
});

test("invitation routes are retired with an explicit 410; stored invitations are kept", async () => {
  const owner = await register("invite-owner");
  const invited = await register("invite-member");
  await pool.query(
    "INSERT INTO organization_invitations(id,organization_id,email,role,token_hash,created_by,expires_at) VALUES('inv-kept',$1,$2,'EDITOR',repeat('b',64),$3,clock_timestamp()+interval '7 days')",
    [owner.organizationId, invited.email, owner.id],
  );
  for (const [method, path, user, body] of [
    ["GET", "/api/organization/invitations", owner],
    [
      "POST",
      "/api/organization/invitations",
      owner,
      { email: invited.email, role: "EDITOR" },
    ],
    ["DELETE", "/api/organization/invitations/inv-kept", owner],
    ["POST", "/api/auth/accept-invitation", invited, { code: "b".repeat(64) }],
  ] as [string, string, any, unknown?][]) {
    const response = await request(method, path, user, body);
    assert.equal(response.status, 410, `${method} ${path}`);
    assert.equal(response.body.code, "invitations_retired");
    assert.ok(response.body.error);
  }
  const stored = (
    await pool.query(
      "SELECT accepted_at,revoked_at FROM organization_invitations WHERE id='inv-kept'",
    )
  ).rows[0];
  assert.deepEqual(stored, { accepted_at: null, revoked_at: null });
});
test("password reset invalidates previously issued access and refresh tokens", async () => {
  const owner = await register("reset-owner");
  const member = await provision("EDITOR", "reset-member", owner);
  const reset = await request(
    "POST",
    `/api/users/${member.id}/reset-password`,
    owner,
    { baseVersion: await versionOf(member.id) },
  );
  assert.equal(reset.status, 200);
  assert.equal((await request("GET", "/api/auth/me", member)).status, 401);
  assert.equal(
    (await request("POST", "/api/auth/refresh", member, {})).status,
    401,
  );
  assert.equal(
    (
      await request("POST", "/api/auth/login", undefined, {
        email: member.email,
        password: "isolated-password",
      })
    ).status,
    401,
  );
  assert.equal(
    (
      await request("POST", "/api/auth/login", undefined, {
        email: member.email,
        password: reset.body.temporaryPassword,
      })
    ).status,
    200,
  );
});

test("queued project push rechecks access after the member is removed", async () => {
  const owner = await register("queued-owner");
  const member = await provision("EDITOR", "queued-member", owner);
  const blocker = await pool.connect();
  let pending: Promise<any> | undefined;
  try {
    await blocker.query("BEGIN");
    await blocker.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
      `solarsim-projects:${owner.organizationId}`,
    ]);
    pending = request("POST", "/api/sync/push", member, {
      projects: [project("queued-revoked-project")],
    });
    let waiting = false;
    for (let i = 0; i < 100; i++) {
      const result = await pool.query(
        "SELECT 1 FROM pg_stat_activity WHERE wait_event_type='Lock' AND query LIKE 'SELECT pg_advisory_xact_lock%' AND pid<>pg_backend_pid()",
      );
      if (result.rows.length) {
        waiting = true;
        break;
      }
      await delay(10);
    }
    assert.ok(waiting, "Push reached its lock before the removal");
    assert.equal(
      (
        await request(
          "DELETE",
          `/api/users/${member.id}?baseVersion=${await versionOf(member.id)}`,
          owner,
        )
      ).status,
      200,
    );
  } finally {
    await blocker.query("ROLLBACK");
    blocker.release();
  }
  assert.equal((await pending!).status, 401);
  assert.equal(
    (
      await pool.query("SELECT id FROM projects WHERE id=$1", [
        "queued-revoked-project",
      ])
    ).rows.length,
    0,
  );
});

test("a secondary membership no longer grants access; the team lists only its own accounts", async () => {
  const owner = await register("secondary-owner");
  const outsider = await register("secondary-outsider");
  await pool.query(
    "INSERT INTO organization_memberships(organization_id,user_id,role,is_active) VALUES($1,$2,'EDITOR',TRUE)",
    [owner.organizationId, outsider.id],
  );
  await makePrimary(pool, owner.organizationId);
  const contextual = jwt.sign(
    {
      id: outsider.id,
      organizationId: owner.organizationId,
      role: "EDITOR",
      authVersion: 0,
    },
    secret,
    { expiresIn: "7d", algorithm: "HS256" },
  );
  const me = await raw.request("/api/auth/me", {
    headers: { Authorization: `Bearer ${contextual}` },
  });
  assert.equal(me.status, 401);
  const members = (await request("GET", "/api/users", owner)).body.users;
  assert.ok(!members.some((u: any) => u.id === outsider.id));
  assert.equal(
    (
      await request("PATCH", "/api/users/" + outsider.id, owner, {
        baseVersion: await versionOf(outsider.id),
        role: "LECTOR",
      })
    ).status,
    404,
  );
});
test("private custom Electsun equipment does not become a public reference", async () => {
  await pool.query(
    "INSERT INTO equipment_catalog(id,organization_id,type,brand,model_series,display_name) VALUES('private-electsun-model','org-electsun-default','panel','Private','Private','Private company model')",
  );
  const catalog = (await request("GET", "/api/equipment", other)).body.items;
  assert.ok(!catalog.some((item: any) => item.id === "private-electsun-model"));
});

test("removing a member preserves identity and attribution of past work", async () => {
  const owner = await register("retirement-owner");
  const member = await provision("EDITOR", "retirement-member", owner);
  await request("POST", "/api/sync/push", member, {
    projects: [project("retirement-attribution")],
  });
  assert.equal(
    (
      await request(
        "DELETE",
        `/api/users/${member.id}?baseVersion=${await versionOf(member.id)}`,
        owner,
      )
    ).status,
    200,
  );
  const account = (
    await pool.query("SELECT id,is_active FROM users WHERE id=$1", [member.id])
  ).rows[0];
  assert.equal(account.id, member.id);
  assert.equal(account.is_active, false);
  assert.equal((await request("GET", "/api/auth/me", member)).status, 403);
  const row = (
    await pool.query("SELECT created_by_id FROM projects WHERE id=$1", [
      "retirement-attribution",
    ])
  ).rows[0];
  assert.equal(row.created_by_id, member.id);
});
test("folders default to public, private folders belong to their creator and writes use CAS", async () => {
  const owner = await register("folders-owner");
  const member = await provision("EDITOR", "folders-member", owner);
  const view = await provision("LECTOR", "folders-reader", owner);
  const created = await request("PUT", "/api/folders/shared", owner, {
    name: "Compartida",
    baseVersion: 0,
  });
  assert.equal(created.status, 200);
  assert.equal(created.body.folder.visibility, "public");
  assert.equal(
    (await request("GET", "/api/folders", member)).body.folders[0].id,
    "shared",
  );
  assert.equal(
    (await request("GET", "/api/folders", other)).body.folders.some(
      (f: any) => f.organizationId === owner.organizationId,
    ),
    false,
  );
  assert.equal(
    (
      await request("PUT", "/api/folders/shared", member, {
        name: "Privada ajena",
        baseVersion: 1,
        visibility: "private",
      })
    ).status,
    403,
  );
  const races = await Promise.all(
    [owner, member].map((u) =>
      request("PUT", "/api/folders/shared", u, {
        name: "Editada",
        baseVersion: 1,
      }),
    ),
  );
  assert.deepEqual(races.map((r) => r.status).sort(), [200, 409]);
  assert.equal(
    (
      await request("PUT", "/api/folders/denied", view, {
        name: "Denegada",
        baseVersion: 0,
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await request("PUT", "/api/folders/personal", owner, {
        name: "Personal",
        baseVersion: 0,
        visibility: "private",
      })
    ).status,
    200,
  );
  assert.equal(
    (await request("GET", "/api/folders", member)).body.folders.some(
      (f: any) => f.id === "personal",
    ),
    false,
  );
  assert.equal(
    (
      await request("PUT", "/api/folders/personal", member, {
        name: "Invadida",
        baseVersion: 1,
      })
    ).status,
    404,
  );
  assert.equal(
    (await request("DELETE", "/api/folders/personal?baseVersion=1", member))
      .status,
    404,
  );
  assert.equal(
    (await request("DELETE", "/api/folders/shared?baseVersion=1", owner))
      .status,
    409,
  );
  assert.equal(
    (await request("DELETE", "/api/folders/shared?baseVersion=2", owner))
      .status,
    200,
  );
  assert.ok(
    (await request("GET", "/api/folders", member)).body.deletedIds.includes(
      "shared",
    ),
  );
  assert.equal(
    (
      await request("PUT", "/api/folders/shared", owner, {
        name: "Resucitada",
        baseVersion: 0,
      })
    ).status,
    409,
  );
});

async function uploadAsset(
  user: any,
  kind: string,
  content: Uint8Array,
  name = "document.pdf",
  mime = "application/pdf",
) {
  const data = new FormData();
  data.append("kind", kind);
  data.append("file", new Blob([content as BlobPart], { type: mime }), name);
  const response = await app.request("/api/equipment-assets", {
    method: "POST",
    headers: { Authorization: `Bearer ${user.token}` },
    body: data,
  });
  return { status: response.status, body: (await response.json()) as any };
}

test("equipment attachments deduplicate within tenant, preserve sharing across models, and reject foreign or wrong-kind references", async () => {
  const owner = await register("assets-owner");
  const member = await provision("EDITOR", "assets-member", owner);
  const view = await provision("LECTOR", "assets-reader", owner);
  const pdf = new TextEncoder().encode("%PDF-1.4\n test fixture");
  const uploads = await Promise.all(
    [owner, member].map((u) => uploadAsset(u, "datasheet", pdf)),
  );
  assert.equal(uploads[0].status, 200);
  const asset = uploads[0].body.asset;
  assert.equal(asset.id, uploads[1].body.asset.id);
  assert.equal(
    (
      await pool.query(
        "SELECT count(*)::int AS n FROM equipment_assets WHERE organization_id=$1",
        [owner.organizationId],
      )
    ).rows[0].n,
    1,
  );
  const foreign = await uploadAsset(other, "datasheet", pdf);
  assert.notEqual(foreign.body.asset.id, asset.id);
  assert.equal((await uploadAsset(view, "datasheet", pdf)).status, 403);
  assert.equal((await uploadAsset(owner, "image", pdf)).status, 400);
  assert.equal(
    (
      await uploadAsset(
        owner,
        "datasheet",
        new TextEncoder().encode("<script>bad</script>"),
      )
    ).status,
    400,
  );
  assert.equal(
    (await uploadAsset(owner, "image", new Uint8Array(8 * 1024 * 1024 + 1)))
      .status,
    400,
  );
  const downloaded = await app.request(`/api/equipment-assets/${asset.id}`, {
    headers: { Authorization: `Bearer ${view.token}` },
  });
  assert.equal(downloaded.status, 200);
  assert.equal(downloaded.headers.get("content-type"), "application/pdf");
  assert.equal(downloaded.headers.get("x-content-type-options"), "nosniff");
  assert.deepEqual(new Uint8Array(await downloaded.arrayBuffer()), pdf);
  assert.equal(
    (await request("GET", `/api/equipment-assets/${asset.id}`, other)).status,
    404,
  );
  const saved = await request("POST", "/api/equipment/batch", member, {
    items: ["asset-model-a", "asset-model-b"].map((id) => ({
      ...equipment(id),
      datasheetAssetId: asset.id,
    })),
  });
  assert.equal(saved.body.count, 2);
  for (const invalid of [
    { datasheetAssetId: foreign.body.asset.id },
    { imageAssetIds: [asset.id] },
    { imageAssetIds: ["", ""] },
    { datasheetAssetId: 15 },
  ]) {
    const rejected = await request("POST", "/api/equipment/batch", owner, {
      items: [{ ...equipment("asset-model-invalid"), ...invalid }],
    });
    assert.equal(rejected.body.results[0].reason, "invalid_assets");
  }
});

test("queued folder writes and asset uploads recheck revoked permissions", async () => {
  const owner = await register("resource-revoked-owner");
  const member = await provision("EDITOR", "resource-revoked-member", owner);
  const blocker = await pool.connect();
  let writes: Promise<any>[] = [];
  try {
    await blocker.query("BEGIN");
    await blocker.query("SELECT id FROM organizations WHERE id=$1 FOR UPDATE", [
      owner.organizationId,
    ]);
    writes = [
      request("PUT", "/api/folders/queued", member, {
        name: "Denegada",
        baseVersion: 0,
      }),
      uploadAsset(
        member,
        "datasheet",
        new TextEncoder().encode("%PDF-1.4\n queued"),
      ),
    ];
    await waitForMembershipLocks(2);
    await blocker.query("UPDATE users SET role='LECTOR' WHERE id=$1", [
      member.id,
    ]);
    await blocker.query("COMMIT");
  } finally {
    await blocker.query("ROLLBACK");
    blocker.release();
  }
  assert.deepEqual(
    (await Promise.all(writes)).map((r) => r.status),
    [403, 403],
  );
  assert.equal(
    (
      await pool.query(
        "SELECT count(*)::int AS n FROM equipment_assets WHERE organization_id=$1",
        [owner.organizationId],
      )
    ).rows[0].n,
    0,
  );
});

test("projects cannot revive deleted folders or newly assign private/foreign folders; legacy local assignments remain compatible", async () => {
  const owner = await register("project-folder-owner");
  const member = await provision("EDITOR", "project-folder-member", owner);
  await request("PUT", "/api/folders/project-private", owner, {
    name: "Personal",
    visibility: "private",
    baseVersion: 0,
  });
  await request("PUT", "/api/folders/project-shared", owner, {
    name: "Equipo",
    baseVersion: 0,
  });
  const push = async (
    id: string,
    user: any,
    folderId: string,
    baseVersion?: number,
  ) =>
    request("POST", "/api/sync/push", user, {
      projects: [{ ...project(id), folderId, baseVersion }],
    });
  assert.equal(
    (await push("folder-private-project", owner, "project-private")).body
      .results[0].status,
    "created",
  );
  assert.equal(
    (await push("folder-private-project", member, "project-private", 1)).body
      .results[0].status,
    "updated",
  );
  assert.equal(
    (await push("folder-invaded-project", member, "project-private")).body
      .results[0].reason,
    "invalid_folder",
  );
  assert.equal(
    (await push("folder-foreign-project", other, "project-shared")).body
      .results[0].reason,
    "invalid_folder",
  );
  assert.equal(
    (await push("folder-legacy-project", member, "old-offline-folder")).body
      .results[0].status,
    "created",
  );
  await push("folder-unlinked-project", member, "project-shared");
  assert.equal(
    (
      await request(
        "DELETE",
        "/api/folders/project-shared?baseVersion=1",
        owner,
      )
    ).status,
    200,
  );
  const row = (
    await pool.query("SELECT version,data_json FROM projects WHERE id=$1", [
      "folder-unlinked-project",
    ])
  ).rows[0];
  assert.equal(row.data_json.folderId, undefined);
  assert.equal(row.version, 2);
  assert.equal(
    (await push("folder-unlinked-project", member, "project-shared", 2)).body
      .results[0].reason,
    "invalid_folder",
  );
});

test("folder deletion waits for project lock before membership lock and emits coherent project deltas", async () => {
  const owner = await register("folder-lock-owner");
  await request("PUT", "/api/folders/lock-folder", owner, {
    name: "Coherente",
    baseVersion: 0,
  });
  await request("POST", "/api/sync/push", owner, {
    projects: [{ ...project("folder-lock-project"), folderId: "lock-folder" }],
  });
  const cursor = (await request("POST", "/api/sync/pull", owner, {})).body
    .serverTimestamp;
  const blocker = await pool.connect();
  let pending: Promise<any> | undefined;
  try {
    await blocker.query("BEGIN");
    await blocker.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
      `solarsim-projects:${owner.organizationId}`,
    ]);
    pending = request(
      "DELETE",
      "/api/folders/lock-folder?baseVersion=1",
      owner,
    );
    let waiting = false;
    for (let i = 0; i < 100; i++) {
      const r = await pool.query(
        "SELECT 1 FROM pg_stat_activity WHERE wait_event_type='Lock' AND query LIKE 'SELECT pg_advisory_xact_lock%' AND pid<>pg_backend_pid()",
      );
      if (r.rows.length) {
        waiting = true;
        break;
      }
      await delay(10);
    }
    assert.ok(waiting);
    // This can acquire organization row only when delete follows the canonical ordering.
    await blocker.query("SET LOCAL lock_timeout='1s'");
    await blocker.query("SELECT id FROM organizations WHERE id=$1 FOR UPDATE", [
      owner.organizationId,
    ]);
  } finally {
    await blocker.query("ROLLBACK");
    blocker.release();
  }
  assert.equal((await pending!).status, 200);
  const delta = (
    await request("POST", "/api/sync/pull", owner, {
      lastSyncTimestamp: cursor,
    })
  ).body.projects.find((p: any) => p.id === "folder-lock-project");
  assert.ok(delta);
  assert.equal(delta.folderId, undefined);
  assert.equal(delta.version, 2);
});

test("commercial follow-up survives sync, uses CAS and verified attribution, and legacy omissions cannot erase it", async () => {
  const owner = await register("commercial-owner", "Commercial isolation");
  const seller = await provision("EDITOR", "commercial-seller", owner);
  const viewer = await provision("LECTOR", "commercial-reader", owner);
  const initial = await request("POST", "/api/sync/push", owner, {
    projects: [
      {
        ...project("commercial-proposal"),
        baseVersion: 0,
        commercial: {
          status: "approved",
          note: "Cliente confirmó alcance",
          ownerId: seller.id,
          ownerName: "Forged name",
          updatedById: "forged",
          updatedByName: "forged",
        },
      },
    ],
  });
  assert.equal(initial.status, 200);
  const saved = initial.body.results[0].project;
  assert.equal(saved.commercial.ownerName, seller.name);
  assert.equal(saved.commercial.updatedById, owner.id);
  assert.equal(saved.commercial.note, "Cliente confirmó alcance");
  const pulls = await request("POST", "/api/sync/pull", seller, {});
  assert.equal(
    pulls.body.projects.find((p: any) => p.id === saved.id).commercial.status,
    "approved",
  );
  const legacy = { ...saved, baseVersion: 1 };
  delete legacy.commercial;
  const legacySave = await request("POST", "/api/sync/push", owner, {
    projects: [legacy],
  });
  assert.deepEqual(
    legacySave.body.results[0].project.commercial,
    saved.commercial,
  );
  const stale = await request("POST", "/api/sync/push", seller, {
    projects: [
      {
        ...saved,
        baseVersion: 1,
        commercial: { ...saved.commercial, status: "rejected" },
      },
    ],
  });
  assert.equal(stale.body.results[0].status, "conflict");
  assert.equal(
    stale.body.results[0].serverProject.commercial.status,
    "approved",
  );
  const invalid = await request("POST", "/api/sync/push", owner, {
    projects: [
      { ...saved, baseVersion: 2, commercial: { status: "invalid", note: "" } },
    ],
  });
  assert.equal(invalid.body.results[0].reason, "invalid_commercial");
  const foreign = await request("POST", "/api/sync/push", owner, {
    projects: [
      {
        ...saved,
        baseVersion: 2,
        commercial: { status: "pending", note: "", ownerId: other.id },
      },
    ],
  });
  assert.equal(foreign.body.results[0].reason, "invalid_commercial_owner");
  const readOnly = await request("POST", "/api/sync/push", viewer, {
    projects: [{ ...saved, baseVersion: 2 }],
  });
  assert.equal(readOnly.status, 403);
});

test("proposal families and immutable report histories survive legacy clients and remain organization isolated", async () => {
  const owner = await register("family-owner", "Family reports");
  const seller = await provision("EDITOR", "family-seller", owner);
  const report = {
    id: "report-1",
    projectId: "family-child",
    status: "pending",
    note: "Visita inicial",
    ownerId: seller.id,
    ownerName: "Forged",
    createdAt: "2026-10-15T10:00:00.000Z",
    createdById: "forged",
    createdByName: "forged",
  };
  const push = await request("POST", "/api/sync/push", owner, {
    projects: [
      {
        ...project("family-child"),
        proposalLink: { parentId: "family-root" },
        commercial: {
          status: "pending",
          note: "Visita inicial",
          reports: [report],
        },
      },
      {
        ...project("family-root"),
        proposalLink: { parentId: null, color: "#2563b8" },
      },
    ],
  });
  const child = push.body.results.find(
    (r: any) => r.id === "family-child",
  ).project;
  assert.ok(child, JSON.stringify(push.body));
  assert.equal(child.proposalLink.parentId, "family-root");
  assert.equal(child.commercial.reports[0].createdById, owner.id);
  assert.equal(child.commercial.reports[0].ownerName, seller.name);
  const legacy = {
    ...child,
    baseVersion: 1,
    commercial: { status: "approved", note: "Cliente aceptó" },
  };
  delete legacy.proposalLink;
  const saved = (
    await request("POST", "/api/sync/push", seller, { projects: [legacy] })
  ).body.results[0].project;
  assert.equal(saved.proposalLink.parentId, "family-root");
  assert.equal(saved.commercial.reports.length, 1);
  assert.equal(saved.commercial.reports[0].status, "pending");
  const add = (
    await request("POST", "/api/sync/push", seller, {
      projects: [
        {
          ...saved,
          baseVersion: 2,
          commercial: {
            ...saved.commercial,
            reports: [
              ...saved.commercial.reports,
              {
                ...report,
                id: "report-2",
                status: "approved",
                note: "Firma confirmada",
              },
            ],
          },
        },
      ],
    })
  ).body.results[0].project;
  assert.equal(add.commercial.reports.length, 2);
  assert.equal(add.commercial.reports[1].createdById, seller.id);
  const edit = await request("POST", "/api/sync/push", owner, {
    projects: [
      {
        ...add,
        baseVersion: 3,
        commercial: {
          ...add.commercial,
          reports: [
            { ...add.commercial.reports[0], note: "Borrado histórico" },
          ],
        },
      },
    ],
  });
  assert.equal(edit.body.results[0].reason, "invalid_commercial_report");
  const cycle = await request("POST", "/api/sync/push", owner, {
    projects: [
      {
        ...project("family-root"),
        baseVersion: 1,
        proposalLink: { parentId: "family-child" },
      },
    ],
  });
  assert.equal(cycle.body.results[0].reason, "invalid_proposal_link");
  const otherOrg = await register("family-other", "Different family");
  const foreign = await request("POST", "/api/sync/push", otherOrg, {
    projects: [
      {
        ...project("family-foreign"),
        proposalLink: { parentId: "family-root" },
      },
    ],
  });
  assert.equal(foreign.body.results[0].reason, "invalid_proposal_link");
  const pull = await request("POST", "/api/sync/pull", owner, {});
  const pulled = pull.body.projects.find((p: any) => p.id === child.id);
  assert.equal(pulled.commercial.reports.length, 2);
  const detach = await request("POST", "/api/sync/push", owner, {
    projects: [{ ...add, baseVersion: 3, proposalLink: { parentId: null } }],
  });
  assert.equal(detach.body.results[0].project.proposalLink.parentId, null);
});

test("family graph rejects batch and concurrent cycles while preserving children of deleted parents", async () => {
  const owner = await register("family-graph-owner", "Family graph safety");
  const initial = await request("POST", "/api/sync/push", owner, {
    projects: [project("graph-a"), project("graph-b")],
  });
  assert.equal(initial.body.syncedCount, 2);
  const concurrent = await Promise.all([
    request("POST", "/api/sync/push", owner, {
      projects: [
        {
          ...project("graph-a"),
          baseVersion: 1,
          proposalLink: { parentId: "graph-b" },
        },
      ],
    }),
    request("POST", "/api/sync/push", owner, {
      projects: [
        {
          ...project("graph-b"),
          baseVersion: 1,
          proposalLink: { parentId: "graph-a" },
        },
      ],
    }),
  ]);
  assert.equal(
    concurrent.filter((result) => result.body.results[0].status === "updated")
      .length,
    1,
  );
  assert.equal(
    concurrent.filter(
      (result) => result.body.results[0].reason === "invalid_proposal_link",
    ).length,
    1,
  );
  const freshCycle = await request("POST", "/api/sync/push", owner, {
    projects: [
      { ...project("new-cycle-a"), proposalLink: { parentId: "new-cycle-b" } },
      { ...project("new-cycle-b"), proposalLink: { parentId: "new-cycle-a" } },
    ],
  });
  assert.equal(freshCycle.body.syncedCount, 0);
  assert.ok(
    freshCycle.body.results.every(
      (result: any) => result.reason === "invalid_proposal_link",
    ),
  );
  const create = await request("POST", "/api/sync/push", owner, {
    projects: [
      {
        ...project("orphan-child"),
        proposalLink: { parentId: "orphan-parent" },
      },
      project("orphan-parent"),
    ],
  });
  const child = create.body.results.find(
    (result: any) => result.id === "orphan-child",
  ).project;
  const deleted = await request(
    "DELETE",
    "/api/projects/orphan-parent?baseVersion=1",
    owner,
  );
  assert.equal(deleted.status, 200);
  const saved = await request("POST", "/api/sync/push", owner, {
    projects: [
      {
        ...child,
        baseVersion: 1,
        client: { ...child.client, name: "Editar tras baja del padre" },
      },
    ],
  });
  assert.equal(saved.body.results[0].status, "updated");
  assert.equal(
    saved.body.results[0].project.proposalLink.parentId,
    "orphan-parent",
  );
  const invalidNewChild = await request("POST", "/api/sync/push", owner, {
    projects: [
      {
        ...project("invalid-new-child"),
        proposalLink: { parentId: "orphan-parent" },
      },
    ],
  });
  assert.equal(invalidNewChild.body.results[0].reason, "invalid_proposal_link");
});

test("commercial report history is append-only at its accumulated limit, including legacy omissions", async () => {
  const owner = await register("report-limit-owner", "Report boundary");
  const reports = Array.from({ length: 500 }, (_, index) => ({
    id: `report-limit-${index}`,
    projectId: "report-limit",
    status: "pending",
    note: `Nota ${index}`,
    createdAt: "2026-10-15T10:00:00.000Z",
  }));
  const initial = await request("POST", "/api/sync/push", owner, {
    projects: [
      {
        ...project("report-limit"),
        commercial: { status: "pending", note: "", reports },
      },
    ],
  });
  assert.equal(initial.body.results[0].status, "created");
  const saved = initial.body.results[0].project;
  const overflow = await request("POST", "/api/sync/push", owner, {
    projects: [
      {
        ...saved,
        baseVersion: 1,
        commercial: {
          ...saved.commercial,
          reports: [{ ...reports[0], id: "report-overflow" }],
        },
      },
    ],
  });
  assert.equal(overflow.body.results[0].reason, "invalid_commercial_report");
  const omission = await request("POST", "/api/sync/push", owner, {
    projects: [
      {
        ...saved,
        baseVersion: 1,
        commercial: { status: "approved", note: "Confirmada", reports: [] },
      },
    ],
  });
  assert.equal(omission.body.results[0].status, "updated");
  assert.equal(omission.body.results[0].project.commercial.reports.length, 500);
  assert.equal(omission.body.results[0].project.commercial.status, "approved");
});

test("technical restores preserve current relationships and reports; conflict copies start a separate decision", async () => {
  const owner = await register("family-restore-owner", "Restore family");
  const initial = await request("POST", "/api/sync/push", owner, {
    projects: [project("restore-family"), project("restore-family-parent")],
  });
  const old = initial.body.results.find(
    (result: any) => result.id === "restore-family",
  ).project;
  const report = {
    id: "restore-report",
    projectId: old.id,
    status: "approved",
    note: "Firma recibida",
    createdAt: "2026-10-15T10:00:00.000Z",
    createdById: "forged",
    createdByName: "forged",
    ownerName: "Unverified",
  };
  const saved = (
    await request("POST", "/api/sync/push", owner, {
      projects: [
        {
          ...old,
          baseVersion: 1,
          client: { ...old.client, name: "Contenido nuevo" },
          proposalLink: { parentId: "restore-family-parent", color: "#2563b8" },
          commercial: {
            status: "approved",
            note: "Firma recibida",
            reports: [report],
          },
        },
      ],
    })
  ).body.results[0].project;
  assert.equal(saved.commercial.reports[0].ownerName, undefined);
  const history = (
    await request("GET", `/api/projects/${old.id}/history`, owner)
  ).body.history;
  const restored = await request(
    "POST",
    `/api/projects/${old.id}/history/${history[0].id}/restore`,
    owner,
    { baseVersion: 2 },
  );
  assert.equal(restored.status, 200);
  assert.equal(restored.body.project.client.name, "Prueba");
  assert.deepEqual(restored.body.project.commercial, saved.commercial);
  assert.deepEqual(restored.body.project.proposalLink, saved.proposalLink);
  const copied = await request("POST", "/api/sync/push", owner, {
    projects: [{ ...restored.body.project, forceNewVersion: true }],
  });
  const fork = copied.body.results[0].project;
  assert.equal(copied.body.results[0].status, "forked");
  assert.equal(fork.commercial.status, "pending");
  assert.equal(fork.commercial.note, "");
  assert.equal(fork.commercial.reports.length, 0);
  assert.equal(fork.proposalLink.parentId, old.id);
});

test("migration of an exact legacy note preserves inactive historical attribution without allowing new inactive assignments", async () => {
  const owner = await register("legacy-report-owner", "Legacy reporting");
  const seller = await provision("EDITOR", "legacy-report-seller", owner);
  const old = (
    await request("POST", "/api/sync/push", seller, {
      projects: [
        {
          ...project("legacy-report"),
          commercial: {
            status: "pending",
            note: "Llamada previa",
            ownerId: seller.id,
          },
        },
      ],
    })
  ).body.results[0].project;
  await pool.query("UPDATE users SET is_active=FALSE WHERE id=$1", [seller.id]);
  const historical = {
    id: `legacy-${old.id}`,
    projectId: old.id,
    status: old.commercial.status,
    note: old.commercial.note,
    ownerId: seller.id,
    ownerName: seller.name,
    createdAt: old.commercial.updatedAt,
    createdById: "forged",
    createdByName: "Forged",
  };
  const report = {
    id: "new-after-legacy",
    projectId: old.id,
    status: "approved",
    note: "Se retomó contacto",
    ownerId: owner.id,
    createdAt: "2026-10-15T10:00:00.000Z",
  };
  const migration = await request("POST", "/api/sync/push", owner, {
    projects: [
      {
        ...old,
        baseVersion: 1,
        commercial: {
          ...old.commercial,
          status: "approved",
          ownerId: owner.id,
          note: report.note,
          reports: [historical, report],
        },
      },
    ],
  });
  const saved = migration.body.results[0].project;
  assert.equal(migration.body.results[0].status, "updated");
  assert.equal(saved.commercial.reports[0].createdById, seller.id);
  assert.equal(saved.commercial.reports[0].createdByName, seller.name);
  assert.equal(saved.commercial.reports[0].ownerName, seller.name);
  assert.equal(saved.commercial.reports[0].createdAt, old.commercial.updatedAt);
  assert.equal(saved.commercial.reports[1].createdById, owner.id);
  const forbidden = await request("POST", "/api/sync/push", owner, {
    projects: [
      {
        ...saved,
        baseVersion: 2,
        commercial: {
          ...saved.commercial,
          reports: [
            { ...report, id: "inactive-assignment", ownerId: seller.id },
          ],
        },
      },
    ],
  });
  assert.equal(forbidden.body.results[0].reason, "invalid_commercial_owner");
});

test("first commercial decision preserves an inactive legacy author without permitting new inactive assignments", async () => {
  const owner = await register(
    "legacy-owner-migration",
    "Legacy default owners",
  );
  const seller = await provision("EDITOR", "legacy-default-seller", owner);
  const inactive = await provision("EDITOR", "legacy-other-inactive", owner);
  const created = await request("POST", "/api/sync/push", seller, {
    projects: [
      project("legacy-default-owner"),
      {
        ...project("explicitly-unassigned-owner"),
        commercial: { status: "pending", note: "" },
      },
    ],
  });
  const legacy = created.body.results.find(
    (result: any) => result.id === "legacy-default-owner",
  ).project;
  const unassigned = created.body.results.find(
    (result: any) => result.id === "explicitly-unassigned-owner",
  ).project;
  assert.equal(legacy.commercial, undefined);
  await pool.query(
    "UPDATE users SET is_active=FALSE WHERE id=ANY($1::text[])",
    [[seller.id, inactive.id]],
  );
  const decision = {
    status: "approved",
    note: "",
    ownerId: seller.id,
    ownerName: "Forged historical owner",
  };
  const rejected = await request("POST", "/api/sync/push", owner, {
    projects: [
      {
        ...legacy,
        commercial: { ...decision, ownerId: inactive.id },
      },
      {
        ...unassigned,
        commercial: decision,
      },
      {
        ...project("new-with-forged-author"),
        authorId: seller.id,
        authorName: seller.name,
        commercial: decision,
      },
      {
        ...legacy,
        commercial: { ...decision, ownerId: other.id },
      },
    ],
  });
  assert.ok(
    rejected.body.results.every(
      (result: any) => result.reason === "invalid_commercial_owner",
    ),
    JSON.stringify(rejected.body),
  );
  // Keeping an old owner is distinct from assigning that inactive person to a new report.
  const report = await request("POST", "/api/sync/push", owner, {
    projects: [
      {
        ...legacy,
        commercial: {
          ...decision,
          reports: [
            {
              id: "inactive-owner-report",
              projectId: legacy.id,
              status: "approved",
              note: "New assignment",
              ownerId: seller.id,
              createdAt: new Date().toISOString(),
            },
          ],
        },
      },
    ],
  });
  assert.equal(report.body.results[0].reason, "invalid_commercial_owner");
  const migrated = await request("POST", "/api/sync/push", owner, {
    projects: [{ ...legacy, commercial: decision }],
  });
  assert.equal(migrated.body.results[0].status, "updated");
  const saved = migrated.body.results[0].project;
  assert.equal(saved.commercial.status, "approved");
  assert.equal(saved.commercial.ownerId, seller.id);
  assert.equal(saved.commercial.ownerName, legacy.authorName);
  assert.equal(saved.commercial.updatedById, owner.id);
  const changed = await request("POST", "/api/sync/push", owner, {
    projects: [
      {
        ...saved,
        commercial: {
          ...saved.commercial,
          ownerId: owner.id,
          ownerName: "Forged active owner",
        },
      },
    ],
  });
  assert.equal(changed.body.results[0].status, "updated");
  assert.equal(
    changed.body.results[0].project.commercial.ownerName,
    owner.name,
  );
  const reassignment = await request("POST", "/api/sync/push", owner, {
    projects: [{ ...changed.body.results[0].project, commercial: decision }],
  });
  assert.equal(reassignment.body.results[0].reason, "invalid_commercial_owner");
});

test("a project created offline keeps its client creation date; later edits and bad dates never move it", async () => {
  const offlineCreatedAt = "2026-03-14T10:00:00.000Z";
  const before = Date.now();
  const pushed = (
    await request("POST", "/api/sync/push", editor, {
      projects: [
        { ...project("created-at-offline"), createdAt: offlineCreatedAt },
      ],
    })
  ).body.results[0];
  assert.equal(pushed.status, "created");
  assert.equal(pushed.project.createdAt, offlineCreatedAt);
  assert.ok(
    Date.parse(pushed.project.updatedAt) >= before,
    "updatedAt is the sync time",
  );
  const pulled = (
    await request("POST", "/api/sync/pull", editor, {})
  ).body.projects.find((p: any) => p.id === "created-at-offline");
  assert.equal(pulled.createdAt, offlineCreatedAt);

  // An edit (even one that carries a different createdAt) keeps the stored creation date.
  const edited = (
    await request("POST", "/api/sync/push", editor, {
      projects: [
        {
          ...pushed.project,
          baseVersion: pushed.project.version,
          createdAt: "2026-06-01T00:00:00.000Z",
          client: { name: "Editada", projectId: "SP-TEST" },
        },
      ],
    })
  ).body.results[0];
  assert.equal(edited.status, "updated");
  assert.equal(edited.project.createdAt, offlineCreatedAt);
  assert.equal(
    (
      await pool.query(
        "SELECT data_json->>'createdAt' AS c FROM projects WHERE id=$1",
        ["created-at-offline"],
      )
    ).rows[0].c,
    offlineCreatedAt,
    "an update never stores a different createdAt in the document",
  );
  assert.ok(
    Date.parse(edited.project.updatedAt) > Date.parse(offlineCreatedAt),
  );

  // A fork is a new proposal: it is created now, not when the original was.
  const forkedBefore = Date.now();
  const forked = (
    await request("POST", "/api/sync/push", editor, {
      projects: [{ ...edited.project, forceNewVersion: true }],
    })
  ).body.results[0];
  assert.equal(forked.status, "forked");
  assert.ok(
    Date.parse(forked.project.createdAt) >= forkedBefore,
    `fork createdAt ${forked.project.createdAt}`,
  );

  // A date-only value (imported JSON) keeps its calendar day: stored at noon UTC.
  const dateOnly = (
    await request("POST", "/api/sync/push", editor, {
      projects: [
        { ...project("created-at-date-only"), createdAt: " 2026-03-14 " },
      ],
    })
  ).body.results[0];
  assert.equal(dateOnly.project.createdAt, "2026-03-14T12:00:00.000Z");

  // A creation date in the future is capped at the server clock.
  const future = (
    await request("POST", "/api/sync/push", editor, {
      projects: [
        {
          ...project("created-at-future"),
          createdAt: "2999-01-01T00:00:00.000Z",
        },
      ],
    })
  ).body.results[0];
  assert.ok(Date.parse(future.project.createdAt) <= Date.now());
  assert.ok(Date.parse(future.project.createdAt) >= before);

  // Missing, malformed or non-ISO values fall back to the server clock.
  const invalid = [
    undefined,
    null,
    "",
    "basura",
    12345,
    "2026",
    "2026-13-45T00:00:00Z",
    "2026-02-30T00:00:00Z",
    "2026-01-01T24:30:00Z",
    {},
  ];
  for (const [index, createdAt] of invalid.entries()) {
    const id = `created-at-invalid-${index}`;
    const result = (
      await request("POST", "/api/sync/push", editor, {
        projects: [{ ...project(id), createdAt }],
      })
    ).body.results[0];
    assert.equal(result.status, "created", id);
    const created = Date.parse(result.project.createdAt);
    assert.ok(
      created >= before && created <= Date.now(),
      `${id}: ${result.project.createdAt}`,
    );
  }
});

test("migration 007 backfills created_at from the client creation date of rows synced before it", async () => {
  const ids = ["backfill-earlier", "backfill-later", "backfill-invalid"];
  for (const id of ids)
    await request("POST", "/api/sync/push", editor, {
      projects: [project(id)],
    });
  const synced = new Date("2026-10-20T15:00:00.000Z");
  const set = (id: string, createdAt: unknown) =>
    pool.query(
      `UPDATE projects SET created_at=$2, data_json = jsonb_set(data_json, '{createdAt}', $3::jsonb) WHERE id=$1`,
      [id, synced, JSON.stringify(createdAt)],
    );
  await set("backfill-earlier", "2026-09-01T10:00:00.000Z");
  await set("backfill-later", "2026-10-25T10:00:00.000Z");
  await set("backfill-invalid", "2026-02-30T10:00:00Z");
  const before = await pool.query(
    "SELECT id, updated_at, version FROM projects WHERE id = ANY($1) ORDER BY id",
    [ids],
  );
  const client = await pool.connect();
  try {
    await projectCreatedAtBackfill(client);
  } finally {
    client.release();
  }
  const after = await pool.query(
    "SELECT id, created_at, updated_at, version FROM projects WHERE id = ANY($1) ORDER BY id",
    [ids],
  );
  const created = Object.fromEntries(
    after.rows.map((r) => [r.id, r.created_at.toISOString()]),
  );
  assert.equal(created["backfill-earlier"], "2026-09-01T10:00:00.000Z");
  assert.equal(created["backfill-later"], synced.toISOString(), "never later");
  assert.equal(created["backfill-invalid"], synced.toISOString());
  const prior = Object.fromEntries(before.rows.map((r) => [r.id, r]));
  for (const row of after.rows) {
    assert.equal(row.version, prior[row.id].version, `${row.id}: version kept`);
    const moved = row.updated_at.getTime() > prior[row.id].updated_at.getTime();
    assert.equal(
      moved,
      row.id === "backfill-earlier",
      `${row.id}: only corrected rows re-enter the pull delta`,
    );
  }
  assert.deepEqual(
    after.rows.map((r) => r.version),
    before.rows.map((r) => r.version),
    "no CAS conflicts",
  );
});
