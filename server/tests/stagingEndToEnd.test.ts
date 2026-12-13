import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import {
  startEphemeralPostgres,
  type EphemeralPostgres,
} from "./helpers/ephemeralPostgres.js";
import { createApp } from "../src/app.js";
import { primaryFollowsRequest } from "./helpers/primaryOrganization.js";
import { migrateDatabase } from "../src/database/migrations.js";
import { createShareViewer } from "../../workers/share-viewer/src/index.js";
import { BENCHMARK_PROJECT } from "../../src/engine/referenceCase.js";
import { calculateProjectFinancialSummary } from "../../src/engine/financeEngine.js";
import { ShareProposalService } from "../../src/services/shareProposalService.js";
import { useSimulationStore } from "../../src/store/useSimulationStore.js";
import {
  SyncService,
  fetchWithSessionRetry,
} from "../../src/services/syncService.js";
import { CompanyService } from "../../src/services/companyService.js";
import {
  CLIENT_IDENTITY_VALUE,
  CLIENT_VERSION,
} from "../../src/services/clientIdentity.js";
import { asClient } from "./helpers/clientHeader.js";
import { createAccount, login, seedOrganization } from "./helpers/accounts.js";
import { featureKeysForClient } from "../../shared/applicationFeatures.js";
import type { ProjectSimulation } from "../../src/types/index.js";

const jwtSecret = "staging-e2e-secret-key-32-chars-long-0123456789";

let database: EphemeralPostgres;
let pool: pg.Pool;
let apiApp: ReturnType<typeof createApp>;
let apiClient: ReturnType<typeof createApp>;
let workerApp: ReturnType<typeof createShareViewer>;
const kvStore = new Map<string, string>();

let anaToken: string;
let anaUser: any;
let veraToken: string;
let veraUser: any;

before(async () => {
  // 1. Launch ephemeral PostgreSQL container
  database = await startEphemeralPostgres("solarsim-staging-e2e");
  pool = database.pool;

  // 2. Apply all database migrations (001, 002, 003)
  await migrateDatabase(pool);

  // 3. Create API application instance
  // The suite runs the real client code: the API accepts the version the client itself reports (package.json).
  apiApp = primaryFollowsRequest(
    createApp({
      pool,
      jwtSecret,
      logging: false,
      minClientVersion: CLIENT_VERSION,
    }),
    pool,
  );
  apiClient = asClient(apiApp, CLIENT_IDENTITY_VALUE);

  // 4. Create Worker instance with fetch routed to the synthetic API instance
  const apiFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const response = await apiApp.request(url.pathname + url.search, init);
    return response;
  };
  workerApp = createShareViewer(apiFetch as typeof fetch);

  // 5. Seed the organization and its Admin user (Ana), then sign in
  const organization = await seedOrganization(pool, {
    name: "QA SolarSim Dominicana",
  });
  await createAccount(pool, {
    organizationId: organization.id,
    email: "ana@staging.example.invalid",
    name: "Ana Staging",
    role: "ADMIN",
    password: "password1234",
  });
  const anaLogin = await login(
    apiClient,
    "ana@staging.example.invalid",
    "password1234",
  );
  assert.equal(anaLogin.status, 200);
  anaToken = anaLogin.body.token;
  anaUser = anaLogin.body.user;

  // 6. Provision and register Reader user (Vera) in the same organization
  const veraProvision = await apiClient.request("/api/users", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${anaToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      name: "Vera Reader",
      email: "vera@staging.example.invalid",
      password: "password1234",
      role: "LECTOR",
    }),
  });
  assert.equal(veraProvision.status, 200);

  const veraLogin = await apiClient.request("/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      email: "vera@staging.example.invalid",
      password: "password1234",
    }),
  });
  assert.equal(veraLogin.status, 200);
  const veraData = (await veraLogin.json()) as any;
  veraToken = veraData.token;
  veraUser = veraData.user;
});

after(async () => {
  await database?.stop();
});

test("Staging E2E: completo ciclo de confirmación de política, publicación web, snapshot y permisos", async () => {
  const localStore = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", {
    value: {
      getItem: (key: string) => localStore.get(key) ?? null,
      setItem: (key: string, value: string) =>
        localStore.set(key, String(value)),
      removeItem: (key: string) => localStore.delete(key),
      clear: () => localStore.clear(),
      get length() {
        return localStore.size;
      },
      key: (i: number) => Array.from(localStore.keys())[i] ?? null,
    },
    configurable: true,
  });

  const env = {
    AUTH_API_URL: "https://solarsim.electsun.net",
    PROPOSALS_KV: {
      get: async (key: string) => kvStore.get(key) ?? null,
      put: async (key: string, value: string) => {
        kvStore.set(key, value);
      },
    },
  };

  // Mock global fetch to route to synthetic apps
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> => {
    const url = new URL(String(input));
    if (url.origin === "https://solarsim.electsun.net") {
      return apiApp.request(url.pathname + url.search, init);
    }
    if (
      url.origin === "https://propuesta.electsun.net" ||
      url.hostname === "localhost" ||
      url.hostname === "127.0.0.1"
    ) {
      return workerApp.request(
        "https://propuesta.electsun.net" + url.pathname + url.search,
        init,
        env as never,
      );
    }
    return originalFetch(input, init);
  };

  try {
    // A. Verify Vera (LECTOR) is rejected from publishing
    useSimulationStore.setState({
      syncSettings: {
        serverUrl: "https://solarsim.electsun.net",
        authToken: veraToken,
        currentUser: veraUser,
        autoSyncEnabled: false,
        lastSyncTimestamp: null,
      },
    });

    const testProject = structuredClone(BENCHMARK_PROJECT);
    testProject.client.name = "Cliente Sintético Staging";

    const readerResult = await ShareProposalService.shareProposal(
      testProject,
      calculateProjectFinancialSummary(testProject, "legacy"),
      7,
      "https://propuesta.electsun.net",
    );

    assert.equal(readerResult.success, false);
    assert.match(
      readerResult.error || "",
      /no tiene permiso para publicar propuestas/i,
    );

    // B. Switch to Ana (ADMIN) and publish with legacy snapshot
    useSimulationStore.setState({
      syncSettings: {
        serverUrl: "https://solarsim.electsun.net",
        authToken: anaToken,
        currentUser: anaUser,
        autoSyncEnabled: false,
        lastSyncTimestamp: null,
      },
      organizationFeaturePolicies: {},
    });

    // Share proposal as Admin
    const legacyResult = await ShareProposalService.shareProposal(
      testProject,
      calculateProjectFinancialSummary(testProject, "legacy"),
      7,
      "https://propuesta.electsun.net",
    );

    assert.equal(
      legacyResult.success,
      true,
      `Publication should succeed: ${legacyResult.error}`,
    );
    assert.ok(legacyResult.shareUrl);
    assert.ok(legacyResult.id);

    // C. Read the published proposal from the Worker
    const viewResponse = await fetch(legacyResult.shareUrl!);
    assert.equal(viewResponse.status, 200);
    const html = await viewResponse.text();
    assert.match(html, /Cliente Sintético Staging/);
    assert.match(html, /Propuesta/i);

    // Check JSON metadata endpoint
    const metaResponse = await fetch(
      `https://propuesta.electsun.net/api/share/${legacyResult.id}`,
    );
    assert.equal(metaResponse.status, 200);
    const metaJson = (await metaResponse.json()) as any;
    assert.equal(metaJson.success, true);
    assert.equal(metaJson.calculationSnapshot.mode, "legacy");
    assert.equal(
      metaJson.calculationSnapshot.organizationId,
      anaUser.organizationId,
    );

    // D. Update organization feature policy to physical projection (with CAS baseVersion)
    const policyGet = await apiClient.request("/api/organization/features", {
      headers: { Authorization: `Bearer ${anaToken}` },
    });
    const currentPolicy = (await policyGet.json()) as any;
    assert.equal(currentPolicy.version, 1);

    const policyPatch = await apiClient.request("/api/organization/features", {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${anaToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        baseVersion: currentPolicy.version,
        // La forma que gestiona la versión con la que se identifica este cliente (2 o 3 claves).
        settings: Object.fromEntries(
          featureKeysForClient(CLIENT_IDENTITY_VALUE).map((key) => [key, true]),
        ),
      }),
    });
    assert.equal(policyPatch.status, 200);
    const updatedPolicy = (await policyPatch.json()) as any;
    assert.equal(updatedPolicy.version, 2);
    assert.equal(updatedPolicy.settings.selfConsumptionProjection, true);

    // E. Share second proposal with physical projection mode
    const physicalResult = await ShareProposalService.shareProposal(
      testProject,
      calculateProjectFinancialSummary(testProject, "self_consumption"),
      15,
      "https://propuesta.electsun.net",
    );

    assert.equal(physicalResult.success, true);
    assert.ok(physicalResult.shareUrl);

    // Read the second proposal metadata
    const physicalMeta = await fetch(
      `https://propuesta.electsun.net/api/share/${physicalResult.id}`,
    );
    assert.equal(physicalMeta.status, 200);
    const physicalJson = (await physicalMeta.json()) as any;
    assert.equal(physicalJson.calculationSnapshot.mode, "self_consumption");
    assert.equal(physicalJson.calculationSnapshot.policyVersion, 2);

    // F. Verify the legacy proposal remains intact in KV (immutable publication)
    const legacyMetaRecheck = await fetch(
      `https://propuesta.electsun.net/api/share/${legacyResult.id}`,
    );
    const legacyJsonRecheck = (await legacyMetaRecheck.json()) as any;
    assert.equal(legacyJsonRecheck.calculationSnapshot.mode, "legacy");
    assert.equal(legacyJsonRecheck.calculationSnapshot.policyVersion, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Staging E2E: Demostración rigurosa del recorrido autenticado de 10 pasos", async () => {
  const localStore = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", {
    value: {
      getItem: (key: string) => localStore.get(key) ?? null,
      setItem: (key: string, value: string) =>
        localStore.set(key, String(value)),
      removeItem: (key: string) => localStore.delete(key),
      clear: () => localStore.clear(),
      get length() {
        return localStore.size;
      },
      key: (i: number) => Array.from(localStore.keys())[i] ?? null,
    },
    configurable: true,
  });

  const env = {
    AUTH_API_URL: "https://solarsim.electsun.net",
    PROPOSALS_KV: {
      get: async (key: string) => kvStore.get(key) ?? null,
      put: async (key: string, value: string) => {
        kvStore.set(key, value);
      },
    },
  };

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> => {
    const url = new URL(String(input));
    if (url.origin === "https://solarsim.electsun.net") {
      return apiApp.request(url.pathname + url.search, init);
    }
    if (
      url.origin === "https://propuesta.electsun.net" ||
      url.hostname === "localhost" ||
      url.hostname === "127.0.0.1"
    ) {
      return workerApp.request(
        "https://propuesta.electsun.net" + url.pathname + url.search,
        init,
        env as never,
      );
    }
    return originalFetch(input, init);
  };

  try {
    const serverUrl = "https://solarsim.electsun.net";

    // PASO 1: Token anterior rechazado definitivamente (401 terminal tras refresh fallido)
    const staleToken = "expired-stale-token-12345";
    useSimulationStore.setState({
      syncSettings: {
        serverUrl,
        authToken: staleToken,
        currentUser: anaUser,
        autoSyncEnabled: true,
        lastSyncTimestamp: null,
      },
      sessionGeneration: 1,
    });

    const staleReq = await fetchWithSessionRetry(`${serverUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${staleToken}` },
    });
    assert.equal(
      staleReq.status,
      401,
      "Paso 1: Token anterior debe ser rechazado con 401",
    );

    // PASO 2: Aviso de reautenticación, sin bucles de sincronización
    const stateAfterInvalidation = useSimulationStore.getState();
    assert.equal(
      stateAfterInvalidation.syncSettings.authToken,
      null,
      "Paso 2: authToken debe ser null tras invalidación",
    );
    assert.equal(
      stateAfterInvalidation.isSyncing,
      false,
      "Paso 2: isSyncing debe detenerse",
    );
    assert.match(
      stateAfterInvalidation.syncFeedbackMessage || "",
      /sesión expiró por seguridad/i,
      "Paso 2: Debe mostrar mensaje claro de reautenticación",
    );
    assert.equal(
      stateAfterInvalidation.reauthPrompt.open,
      true,
      "Paso 2: Debe abrir el diálogo de reautenticación",
    );
    assert.ok(
      stateAfterInvalidation.sessionGeneration > 1,
      "Paso 2: sessionGeneration debe haberse incrementado",
    );

    // PASO 3: Inicio de sesión nuevo con credenciales válidas
    const loginResult = await SyncService.login(
      serverUrl,
      "ana@staging.example.invalid",
      "password1234",
    );
    assert.equal(loginResult.success, true, "Paso 3: Login debe ser exitoso");
    assert.ok(loginResult.token, "Paso 3: Debe retornar nuevo token");
    const freshToken = loginResult.token!;
    useSimulationStore.setState({
      syncSettings: {
        serverUrl,
        authToken: freshToken,
        currentUser: loginResult.user!,
        autoSyncEnabled: true,
        lastSyncTimestamp: null,
      },
    });

    // PASO 4: /api/auth/me confirma cuenta, organización y rol
    const meResult = await SyncService.getMe(serverUrl, freshToken);
    assert.ok(meResult, "Paso 4: /api/auth/me debe retornar datos del usuario");
    assert.equal(meResult?.email, "ana@staging.example.invalid");
    assert.equal(meResult?.role, "ADMIN");
    assert.equal(meResult?.organizationId, anaUser.organizationId);

    // PASO 5: Ajustes → Organización y equipo carga miembros; las invitaciones ya no existen (una sola empresa) y la
    // 2.17.1 muestra el motivo que da la API (410), no un aviso de servidor anticuado.
    const teamResult = await SyncService.getCompanyUsers(serverUrl, freshToken);
    assert.equal(
      teamResult.success,
      true,
      "Paso 5: Carga de miembros debe tener éxito",
    );
    assert.ok(
      teamResult.users.length >= 2,
      "Paso 5: Debe cargar al menos Ana y Vera",
    );
    const invitationsResult = await CompanyService.invitations(
      serverUrl,
      freshToken,
    );
    assert.equal(invitationsResult.success, false);
    assert.equal(invitationsResult.status, 410);
    assert.match(
      invitationsResult.error ?? "",
      /invitaciones ya no existen/,
      "Paso 5: el cliente muestra el motivo de la API",
    );

    // PASO 6: Centro empresarial → Organizaciones y equipo funciona
    const orgsResult = await CompanyService.list(serverUrl, freshToken);
    assert.equal(
      orgsResult.success,
      true,
      "Paso 6: Centro empresarial lista organizaciones",
    );
    assert.ok(orgsResult.organizations && orgsResult.organizations.length > 0);
    assert.equal(orgsResult.organizations![0].id, anaUser.organizationId);

    // PASO 7: Sincronización se completa (push y pull hacia base de datos real PostgreSQL)
    const syncProject: ProjectSimulation = {
      ...structuredClone(BENCHMARK_PROJECT),
      id: "proj-staging-e2e-1",
      organizationId: anaUser.organizationId,
      syncServerUrl: serverUrl,
      client: {
        ...BENCHMARK_PROJECT.client,
        name: "Empresa Solar Santo Domingo",
        projectId: "ESD-001",
      },
      version: 1,
    };
    const pushResult = await SyncService.pushProjects(serverUrl, freshToken, [
      syncProject,
    ]);
    assert.equal(
      pushResult.success,
      true,
      "Paso 7: Push de proyecto debe confirmarse en PostgreSQL",
    );
    assert.ok(pushResult.results && pushResult.results.length === 1);
    assert.equal(pushResult.results[0].status, "created");
    assert.equal(pushResult.results[0].version, 1);

    const pullResult = await SyncService.pullProjects(
      serverUrl,
      freshToken,
      null,
    );
    assert.equal(
      pullResult.success,
      true,
      "Paso 7: Pull debe traer los proyectos sincronizados",
    );
    assert.ok(
      Array.isArray(pullResult.projects) &&
        pullResult.projects.some((p) => p.id === "proj-staging-e2e-1"),
      "Paso 7: Proyecto debe estar presente en pull",
    );

    // PASO 8: Publicación genera un enlace y QR
    const summary = calculateProjectFinancialSummary(
      syncProject,
      "self_consumption",
    );
    const shareResult = await ShareProposalService.shareProposal(
      syncProject,
      summary,
      7,
      "https://propuesta.electsun.net",
    );
    assert.equal(
      shareResult.success,
      true,
      "Paso 8: Publicación debe generar propuesta",
    );
    assert.ok(shareResult.shareUrl, "Paso 8: Debe generar enlace");
    assert.ok(shareResult.id, "Paso 8: Debe generar id");
    assert.match(
      shareResult.shareUrl!,
      /^https:\/\/propuesta\.electsun\.net\/p\//,
      "Paso 8: URL debe apuntar al Worker",
    );

    // PASO 9: El enlace abre y contiene el snapshot esperado
    const proposalPageResp = await fetch(shareResult.shareUrl!);
    assert.equal(
      proposalPageResp.status,
      200,
      "Paso 9: El enlace debe abrir con 200 OK",
    );
    const proposalHtml = await proposalPageResp.text();
    assert.match(
      proposalHtml,
      /Empresa Solar Santo Domingo/,
      "Paso 9: Debe contener nombre del cliente",
    );
    assert.match(
      proposalHtml,
      /Propuesta Solar/i,
      "Paso 9: Debe contener encabezado de propuesta",
    );

    const proposalMetaResp = await fetch(
      `https://propuesta.electsun.net/api/share/${shareResult.id}`,
    );
    assert.equal(
      proposalMetaResp.status,
      200,
      "Paso 9: Endpoint de snapshot debe retornar 200",
    );
    const proposalMeta = (await proposalMetaResp.json()) as any;
    assert.equal(proposalMeta.success, true);
    assert.equal(proposalMeta.calculationSnapshot.mode, "self_consumption");
    assert.equal(
      proposalMeta.calculationSnapshot.organizationId,
      anaUser.organizationId,
    );

    // PASO 10: Una propuesta existente sigue siendo legible sin modificarla
    const recheckResp = await fetch(
      `https://propuesta.electsun.net/api/share/${shareResult.id}`,
    );
    assert.equal(
      recheckResp.status,
      200,
      "Paso 10: Propuesta debe seguir siendo legible",
    );
    const recheckMeta = (await recheckResp.json()) as any;
    assert.equal(recheckMeta.calculationSnapshot.mode, "self_consumption");
    assert.equal(recheckMeta.id, shareResult.id);
    assert.equal(
      recheckMeta.calculationSnapshot.systemCapacityKWp,
      proposalMeta.calculationSnapshot.systemCapacityKWp,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});
