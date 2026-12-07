import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { FEATURE_POLICY_V3_CLIENT_VERSION } from "../../shared/clientVersion.js";

// Explicit image smoke test, isolated from production and cleaned in finally.
const suffix = randomUUID();
const network = `solarsim-qa-${suffix}`;
const database = `solarsim-qa-pg-${suffix}`;
const api = `solarsim-qa-api-${suffix}`;
const docker = (...args: string[]) =>
  execFileSync("docker", args, {
    encoding: "utf8",
    timeout: 30000,
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
// The image enforces the default minimum client version (2.7.1) on every data route.
const client = { "X-SolarSim-Client": "desktop/2.7.1" };
const pause = () => new Promise((resolve) => setTimeout(resolve, 300));
try {
  const password = randomUUID();
  docker("network", "create", network);
  docker(
    "run",
    "-d",
    "--name",
    database,
    "--network",
    network,
    "-e",
    "POSTGRES_USER=qa_user",
    "-e",
    "POSTGRES_DB=qa_db",
    "-e",
    `POSTGRES_PASSWORD=${password}`,
    "postgres:16-alpine",
  );
  let ready = false;
  for (let attempt = 0; attempt < 60; attempt++) {
    try {
      docker(
        "exec",
        database,
        "pg_isready",
        "-h",
        "127.0.0.1",
        "-U",
        "qa_user",
        "-d",
        "qa_db",
      );
      ready = true;
      break;
    } catch {
      await pause();
    }
  }
  assert.ok(ready, "Isolated PostgreSQL TCP listener must become ready");
  docker(
    "run",
    "-d",
    "--name",
    api,
    "--network",
    network,
    "-p",
    "127.0.0.1::3000",
    "-e",
    `DB_HOST=${database}`,
    "-e",
    "DB_USER=qa_user",
    "-e",
    "DB_NAME=qa_db",
    "-e",
    `DB_PASSWORD=${password}`,
    "-e",
    `JWT_SECRET=${randomUUID()}${randomUUID()}`,
    "solarsim-api:qa-modular",
  );
  const base = `http://${docker("port", api, "3000").split("\n")[0]}`;
  ready = false;
  for (let attempt = 0; attempt < 60; attempt++) {
    try {
      const response = await fetch(`${base}/api/health`, {
        signal: AbortSignal.timeout(1000),
      });
      if (response.ok) {
        ready = true;
        break;
      }
    } catch {
      /* Startup wait, never touch another container. */
    }
    await pause();
  }
  if (!ready) console.error(docker("logs", "--tail", "10", api));
  assert.ok(ready, "Built Node24 image must start and connect to PostgreSQL");
  assert.notEqual(docker("exec", api, "id", "-u"), "0");
  const loginPassword = randomUUID();
  const loginEmail = `${suffix}@example.invalid`;
  const registration = await fetch(`${base}/api/auth/register`, {
    method: "POST",
    headers: { ...client, "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "Synthetic QA",
      email: loginEmail,
      password: loginPassword,
      organizationName: "Isolated QA",
    }),
  });
  assert.equal(registration.status, 200);
  const auth = (await registration.json()) as { token: string };
  const headers = {
    ...client,
    Authorization: `Bearer ${auth.token}`,
    "Content-Type": "application/json",
  };
  const policy = (await (
    await fetch(`${base}/api/organization/features`, { headers })
  ).json()) as {
    settings: { selfConsumptionProjection: boolean };
    version: number;
  };
  assert.equal(policy.settings.selfConsumptionProjection, false);
  // Guardar la política exige la forma completa de un cliente que la gestiona entera (FEATURE_POLICY_V3_CLIENT_VERSION).
  const changed = await fetch(`${base}/api/organization/features`, {
    method: "PATCH",
    headers: {
      ...headers,
      "X-SolarSim-Client": `desktop/${FEATURE_POLICY_V3_CLIENT_VERSION}`,
    },
    body: JSON.stringify({
      baseVersion: policy.version,
      settings: {
        selfConsumptionProjection: true,
        netMeteringRegimeSelector: true,
        quotations: true,
      },
    }),
  });
  assert.equal(changed.status, 200);
  assert.equal(
    ((await changed.json()) as typeof policy).settings
      .selfConsumptionProjection,
    true,
  );
  // Clave de IA de la organización (ADR 0014) en la imagen real: guardar, revelar y ningún proxy sin sesión.
  const aiKey = `synthetic-${suffix}`;
  const aiKeyRoute = `${base}/api/organization/ai-key`;
  const savedKey = await fetch(aiKeyRoute, {
    method: "PUT",
    headers,
    body: JSON.stringify({ apiKey: aiKey, baseVersion: 0 }),
  });
  assert.equal(savedKey.status, 200);
  assert.ok(!(await savedKey.text()).includes(aiKey));
  const revealedKey = (await (
    await fetch(`${aiKeyRoute}/reveal`, { headers })
  ).json()) as { apiKey: string };
  assert.equal(revealedKey.apiKey, aiKey);
  assert.equal(
    (await fetch(`${base}/api/ai/gemini/v1beta/models`, { headers: client }))
      .status,
    401,
  );
  // Migración 015: la clave de Anthropic va aparte y la de Gemini sigue igual.
  const anthropicKey = `sk-ant-synthetic-${suffix}-0000000000`;
  const anthropicRoute = `${base}/api/organization/ai-keys/anthropic`;
  const savedAnthropic = await fetch(anthropicRoute, {
    method: "PUT",
    headers,
    body: JSON.stringify({ apiKey: anthropicKey, baseVersion: 0 }),
  });
  assert.equal(savedAnthropic.status, 200);
  for (const [route, expected] of [
    [anthropicRoute, anthropicKey],
    [aiKeyRoute, aiKey],
  ]) {
    const revealed = (await (
      await fetch(`${route}/reveal`, { headers })
    ).json()) as { apiKey: string };
    assert.equal(revealed.apiKey, expected);
  }
  assert.equal(
    (await fetch(`${base}/api/ai/anthropic/v1/models`, { headers: client }))
      .status,
    401,
  );
  // Rehearse coordinated DB/JWT rotation on this disposable database and API only.
  const nextPassword = randomUUID();
  const nextSecret = randomUUID() + randomUUID();
  docker(
    "exec",
    database,
    "psql",
    "-U",
    "qa_user",
    "-d",
    "qa_db",
    "-c",
    `ALTER ROLE qa_user PASSWORD '${nextPassword}'`,
  );
  assert.equal(
    docker(
      "exec",
      api,
      "node",
      "--input-type=module",
      "-e",
      "import pg from 'pg'; const client=new pg.Client({host:process.env.DB_HOST,user:process.env.DB_USER,password:process.env.DB_PASSWORD,database:process.env.DB_NAME});try {await client.connect(); process.exitCode=1;} catch {console.log('previous_database_credential_rejected');}finally{await client.end();}",
    ),
    "previous_database_credential_rejected",
  );
  docker("rm", "-f", api);
  docker(
    "run",
    "-d",
    "--name",
    api,
    "--network",
    network,
    "-p",
    "127.0.0.1::3000",
    "-e",
    `DB_HOST=${database}`,
    "-e",
    "DB_USER=qa_user",
    "-e",
    "DB_NAME=qa_db",
    "-e",
    `DB_PASSWORD=${nextPassword}`,
    "-e",
    `JWT_SECRET=${nextSecret}`,
    "solarsim-api:qa-modular",
  );
  const rotatedBase = `http://${docker("port", api, "3000").split("\n")[0]}`;
  ready = false;
  for (let attempt = 0; attempt < 60; attempt++) {
    try {
      if (
        (
          await fetch(rotatedBase + "/api/health", {
            signal: AbortSignal.timeout(1000),
          })
        ).ok
      ) {
        ready = true;
        break;
      }
    } catch {}
    await pause();
  }
  assert.ok(ready, "Rotated image reconnects using new database credential");
  assert.equal(
    (await fetch(rotatedBase + "/api/organization/features", { headers }))
      .status,
    401,
    "Old JWT is revoked",
  );
  assert.equal(
    (
      await fetch(rotatedBase + "/api/auth/refresh", {
        method: "POST",
        headers,
      })
    ).status,
    401,
    "Old JWT cannot refresh after rotation",
  );
  const loggedIn = await fetch(rotatedBase + "/api/auth/login", {
    method: "POST",
    headers: { ...client, "Content-Type": "application/json" },
    body: JSON.stringify({ email: loginEmail, password: loginPassword }),
  });
  assert.equal(loggedIn.status, 200);
  const renewed = (await loggedIn.json()) as { token: string };
  const retained = await fetch(rotatedBase + "/api/organization/features", {
    headers: { ...client, Authorization: `Bearer ${renewed.token}` },
  });
  assert.equal(retained.status, 200);
  assert.equal(
    ((await retained.json()) as typeof policy).settings
      .selfConsumptionProjection,
    true,
    "Rotation preserves business data",
  );
  const unreadable = (await (
    await fetch(`${rotatedBase}/api/organization/ai-key`, {
      headers: { ...client, Authorization: `Bearer ${renewed.token}` },
    })
  ).json()) as { configured: boolean; needsReentry?: boolean };
  assert.deepEqual(
    [unreadable.configured, unreadable.needsReentry],
    [false, true],
    "A rotated JWT_SECRET leaves the AI key to be re-entered, never a crash",
  );
  console.log(
    "Built image smoke passed: Node24 ESM contracts, non-root, PostgreSQL health, registration, feature CAS and DB/JWT rotation.",
  );
} finally {
  for (const name of [api, database]) {
    try {
      // These UUID-named containers belong to this smoke; remove their anonymous volumes too.
      docker("rm", "-f", "-v", name);
    } catch {
      /* Nothing created. */
    }
  }
  try {
    docker("network", "rm", network);
  } catch {
    /* Nothing created. */
  }
}
