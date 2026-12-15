import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync, mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { useSimulationStore as store, useSimulationStore } from '../store/useSimulationStore';
import { shouldShowAccessGate, accessGateStage, activeAccessScope, isQaFixtureContext, NO_ACCOUNT_TEXT } from '../features/session/accessGate';
import { CRITICAL_BOOTSTRAP_STEPS, bootstrapForSignIn, migrateAccessBootstrap, LOCK_LOST_TEXT, OFFLINE_FIRST_RUN_TEXT, type AccessBootstrap } from '../features/session/accessBootstrap';
import { featureScope, DEFAULT_FEATURE_SETTINGS, energyCalculationMode, netMeteringRegimeSelectorVisible, normalizeFeatureSettings } from '../../shared/applicationFeatures';
import { BENCHMARK_PROJECT } from '../engine/referenceCase';
import type { ProjectSimulation, SyncSettings, UserProfile, ProjectFolder } from '../types';
import React, { act, createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AccessGate, BootstrapStepsView, canRunBootstrapInTab, stepLabel, stepStatusText, updateLinkText } from '../features/session/components/AccessGate';
import { loadWebRuntimeConfig, qaFixturesAllowedInBuild, resetRuntimeConfigForTests, desktopApiOrigin } from '../platform/runtime';
import { validatesSessionAfterHydrate, hydrateSimulationStore, pinWebApiOrigin, serverUrlFingerprint } from '../store/persistence/hydrateSimulationStore';
import { withOnline } from './support/syntheticAccountsApi';
import type { AccessBootstrapRun, SimulationStore } from '../store/types';
import type { ClientRecord } from '../types/client';
import { changeSession, restoreAccountPending, splitAccountPending } from '../store/sync/accountHandover';
import { captureWorkspace, emptyWorkspace, type OrganizationWorkspace } from '../store/sync/organizationWorkspace';
import { createPersistedDocumentAssets } from '../store/persistence/persistedDocumentAssets';
import { DEFAULT_EQUIPMENT_CATALOG } from '../data/defaultEquipmentCatalog';
import './support/cssStub';
import { confirmAction, confirmQueue, confirmKeyAction, createConfirmQueue, initialConfirmFocus } from '../components/common/confirmAction';
import { fakeWindow, mountTree, textOf } from './support/mountedTree';
import { mustFinish } from './support/mustFinish';
import { createSyntheticTeam } from './support/syntheticTeamServer';
import { createRoot } from 'react-dom/client';
import { useWorkGuard, type TrackWork } from '../features/accounts/useWorkGuard';
import { confirmLeave, isLeaveGuarded, registerLeaveGuard, useLeaveButton, waitForSave } from '../features/shell/viewLeaveGuard';
import { serializeSimulationStore } from '../store/persistence/serializeSimulationStore';
import { SyncService, fetchWithSessionRetry, markTokenInvalid, clearInvalidToken, registerTokenRenewedListener, registerSessionInvalidatedListener, notifySessionInvalidated } from '../services/syncService';
import { FixedWindowLimiter } from '../../shared/fixedWindowLimiter';
import { ipInRange, normalizeIp, parseClientIpHeader, parseTrustedProxies, resolveClientIp, socketAddress } from '../../shared/clientIp';
import { matchAgentRoute, parseOAuthScope, safeAgentLabel } from '../../shared/agentAccess';
import type { SolarEquipmentItem } from '../types/equipment';
import type { ProjectSnapshot, ProjectConflictInfo } from '../types/versionHistory';
import { cloudAccess, networkErrorMessage, readOnlyMessage, reauthKey, restrictionText, sessionStatus, shouldAutoOpenReauth } from '../features/session/cloudAccess';
import { resetClientOutdated, reportClientOutdated, getClientOutdated, isServerBlocked, subscribeClientOutdated } from '../services/clientVersionGate';
import { CLIENT_HEADER, CLIENT_OUTDATED, DEFAULT_MIN_CLIENT_VERSION, clientOutdatedBody, compareSemver, formatClientHeader, isClientGateOpen, isClientOutdated, isStableSemver, parseClientHeader } from '../../shared/clientVersion';
import pkg from '../../package.json';
import { CLIENT_IDENTITY_VALUE, CLIENT_VERSION } from '../services/clientIdentity';
import { ClientOutdatedNoticeView } from '../components/common/ClientOutdatedNotice';
import './support/assetStub';
import { CompanyService } from '../services/companyService';
import { ConfirmDialog } from '../components/common/ConfirmDialog';
import { build } from 'esbuild';
import { UNLOAD_PROMPT } from '../../electron/window/unloadPrompt';
import { loadMcpConfig, mcpConfigPath, saveMcpConfig } from '../../electron/mcp/config';
import { MAIN_WINDOW_MIN_SIZE, MAIN_WINDOW_DEFAULT_SIZE } from '../../electron/window/windowLayout';
import { parameterSidebarCssWidth, draggedSidebarWidth, PARAMETER_SIDEBAR_MIN_PX } from '../components/simulator/sidebar/sidebarWidth';
import { isOpenableExternalUrl, isValidEmailAddress } from '../../shared/externalUrl';
import { openExternalUrl } from '../utils/openExternalUrl';
import { effectiveFeatureSettings } from '../features/application/featurePolicy';
import { requestFeaturePolicy } from '../services/featurePolicyService';
import { calculateMonthlySolarProduction } from '../engine/solarEngine';
import { calculateProjectFinancialSummary } from '../engine/financeEngine';
import { section, finish, resetEachSection, restoreEachSection } from './support/testKitA';

resetEachSection(useSimulationStore);
restoreEachSection(SyncService, CompanyService);

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

await section('AccessBootstrapScopes', async () => {
  const serverUrl = 'https://scopes.example.invalid';
  const ana = { id: 'u-ana', name: 'Ana', email: 'ana@example.invalid', role: 'ADMIN' as const, organizationId: 'org-a' };
  const beto = { id: 'u-beto', name: 'Beto', email: 'beto@example.invalid', role: 'ADMIN' as const, organizationId: 'org-b' };
  const scopeA = featureScope(serverUrl, 'org-a');
  const scopeB = featureScope(serverUrl, 'org-b');
  const CRITICAL_PATHS = ['/api/auth/me', '/api/organization/features', '/api/organization/profile', '/api/folders', '/api/clients', '/api/sync/pull', '/api/quotations', '/api/quotation-templates', '/api/quotation-signatures', '/api/equipment', '/api/tariffs'];
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const sha = (value: string) => createHash('sha256').update(value).digest('hex');
  let loginUser = ana;
  let userOrg = 'org-a';
  let meOrg: string | null = null;
  let assetDelay = 0;
  let images: Record<string, string> = {};
  const seen: string[] = [];
  let loggedOut = false;
  const requests: Array<{ path: string; auth: string | null; signal: AbortSignal | null; afterLogout: boolean }> = [];
  function pulled(id: string, cover: string, watermark: string): ProjectSimulation {
    const base = structuredClone(BENCHMARK_PROJECT) as ProjectSimulation;
    return { ...base, id, organizationId: userOrg, syncServerUrl: serverUrl, version: 1, baseVersion: 1, syncStatus: 'synced', updatedAt: '2026-12-01T00:00:00.000Z', customization: { ...base.customization, coverLogoBase64: `asset:sha256:${cover}`, watermarkLogoBase64: `asset:sha256:${watermark}` } } as ProjectSimulation;
  }
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input)).pathname;
    seen.push(path);
    requests.push({ path, auth: new Headers(init?.headers).get('Authorization'), signal: init?.signal ?? null, afterLogout: loggedOut });
    if (path === '/api/auth/login') return json({ success: true, token: `tok-${loginUser.id}`, user: { ...loginUser, organizationId: userOrg } });
    if (path === '/api/auth/me') { await sleep(5); return json({ success: true, user: { ...loginUser, organizationId: meOrg ?? userOrg } }); }
    if (path === '/api/organization/features') return json({ organizationId: userOrg, version: 1, settings: DEFAULT_FEATURE_SETTINGS });
    if (path === '/api/organization/profile') return json({ success: true, organizationId: userOrg, version: 1, profile: { name: 'Empresa' } });
    if (path === '/api/sync/pull') {
      const hashes = Object.keys(images);
      const [first, second] = hashes.length ? [hashes[0], hashes[1] ?? hashes[0]] : [null, null];
      const projects = first ? [pulled(`${userOrg}-p1`, first, second!), pulled(`${userOrg}-p2`, second!, first)] : [];
      return json({ success: true, projects, deletedIds: [], serverTimestamp: '2026-12-11T10:00:00.000Z', count: projects.length });
    }
    if (path.startsWith('/api/document-assets/')) {
      if (assetDelay) await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, assetDelay);
        init?.signal?.addEventListener('abort', () => { clearTimeout(timer); reject(new DOMException('Aborted', 'AbortError')); });
      });
      return json({ success: true, content: images[path.split('/').pop()!] });
    }
    if (path === '/api/equipment') return json({ success: true, items: [], deletedIds: [] });
    if (path === '/api/tariffs') return json({ success: true, matrix: null });
    return json({ success: true, clients: [], quotations: [], templates: [], signatures: [], deletedIds: [], folders: [], prices: {}, observations: [], serverTimestamp: '2026-12-11T10:00:00.000Z' });
  }) as typeof fetch;
  const initial = store.getState();
  function reset() {
    store.setState(initial, true);
    store.setState({ syncSettings: { serverUrl, authToken: null, currentUser: null, autoSyncEnabled: false, lastSyncTimestamp: null }, workspaceScope: 'local', organizationWorkspaces: {}, projects: [], accessBootstrap: null, accessBootstrapRun: null });
    seen.length = 0;
    requests.length = 0;
    loginUser = ana;
    userOrg = 'org-a';
    meOrg = null;
    assetDelay = 0;
    images = {};
    loggedOut = false;
  }
  /** El servidor movió la cuenta a otra organización: se entra de nuevo. */
  const enterOrg = async (organizationId: string) => {
    store.getState().logoutUser();
    userOrg = organizationId;
    return store.getState().loginUser(loginUser.email, 'x');
  };
  const gate = () => shouldShowAccessGate(store.getState().syncSettings, store.getState().accessBootstrap, { qaFixture: false });
  const critical = () => seen.filter((path) => CRITICAL_PATHS.includes(path));
  try {
    // ── 1. Puro: el marcador recuerda los espacios ya configurados.
    {
      const a = { scope: scopeA, status: 'done' as const, completedAt: '2026-12-11T00:00:00.000Z', completedSteps: [...CRITICAL_BOOTSTRAP_STEPS] };
      const b = bootstrapForSignIn(a, scopeB);
      assert.equal(b.status, 'pending', 'otro espacio empieza pendiente');
      assert.equal(bootstrapForSignIn(b, scopeA).status, 'done', 'volver a un espacio configurado no repite la descarga');
      // Marcador de esta rama (sin lista) con usuario en otro espacio: el espacio del marcador ya estaba configurado.
      const migrated = migrateAccessBootstrap(a, true, scopeB);
      assert.equal(migrated?.status, 'pending');
      assert.equal(migrated?.scope, scopeB);
      assert.equal(bootstrapForSignIn(migrated, scopeA).status, 'done', 'migración: el marcador completo de otro espacio se recuerda');
      assert.equal(bootstrapForSignIn(migrateAccessBootstrap(a, false, 'local'), scopeA).status, 'done', 'sin usuario se conserva');
    }
    // ── 1. Store: A configurada → B → volver a A no muestra la puerta ni repite las descargas críticas.
    {
      reset();
      assert.equal((await store.getState().loginUser(ana.email, 'x')).success, true);
      assert.deepEqual(await store.getState().runAccessBootstrap(), { status: 'done' });
      assert.equal((await enterOrg('org-b')).success, true);
      assert.equal(store.getState().accessBootstrap?.status, 'pending', 'B no está configurada');
      assert.equal(gate(), true);
      assert.deepEqual(await store.getState().runAccessBootstrap(), { status: 'done' });
      assert.equal((await enterOrg('org-a')).success, true);
      assert.equal(store.getState().accessBootstrap?.scope, scopeA);
      assert.equal(store.getState().accessBootstrap?.status, 'done', 'A ya estaba configurada');
      assert.equal(gate(), false, 'volver a A no muestra la puerta');
      seen.length = 0;
      assert.deepEqual(await store.getState().runAccessBootstrap(), { status: 'done' });
      assert.deepEqual(critical(), [], 'sin descargas críticas repetidas');
      // Sin conexión al volver a B (también configurada): abre igual, nada de «Sin conexión».
      assert.equal((await enterOrg('org-b')).success, true);
      const nav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
      Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { onLine: false } });
      try {
        assert.equal(gate(), false, 'B configurada: sin puerta');
        assert.deepEqual(await store.getState().runAccessBootstrap(), { status: 'done' }, 'sin conexión no queda failed/offline');
      } finally {
        if (nav) Object.defineProperty(globalThis, 'navigator', nav); else delete (globalThis as { navigator?: unknown }).navigator;
      }
    }
    // ── 1. Store: cerrar sesión → otra cuenta (otra organización) → volver a la primera.
    {
      reset();
      await store.getState().loginUser(ana.email, 'x');
      assert.deepEqual(await store.getState().runAccessBootstrap(), { status: 'done' });
      store.getState().logoutUser();
      loginUser = beto; userOrg = 'org-b';
      await store.getState().loginUser(beto.email, 'x');
      assert.equal(gate(), true, 'la cuenta de B configura su espacio');
      assert.deepEqual(await store.getState().runAccessBootstrap(), { status: 'done' });
      store.getState().logoutUser();
      loginUser = ana; userOrg = 'org-a';
      await store.getState().loginUser(ana.email, 'x');
      assert.equal(store.getState().accessBootstrap?.status, 'done', 'el espacio de A sigue configurado');
      assert.equal(gate(), false);
      // El guardado lleva la lista: tras reiniciar la app se recuerda igual.
      const { serializeSimulationStore } = await import('../store/persistence/serializeSimulationStore');
      const saved = serializeSimulationStore(store.getState()).accessBootstrap;
      assert.equal(bootstrapForSignIn(migrateAccessBootstrap(JSON.parse(JSON.stringify(saved)), true, scopeA), scopeB).status, 'done', 'persistido: B sigue configurada');
    }
    // ── 2. El `/me` del paso «Cuenta» trae la cuenta en otra organización: el arranque no queda «en curso».
    {
      reset();
      await store.getState().loginUser(ana.email, 'x');
      meOrg = 'org-movida';
      const outcome = await store.getState().runAccessBootstrap();
      const state = store.getState();
      assert.equal(state.syncSettings.currentUser?.organizationId, 'org-movida');
      assert.equal(state.accessBootstrap?.scope, featureScope(serverUrl, 'org-movida'));
      assert.notEqual(state.accessBootstrapRun?.running, true, `la puerta no queda «en curso» para siempre (resultado ${outcome.status})`);
      // La puerta relanza para el espacio nuevo y termina.
      userOrg = 'org-movida'; meOrg = null;
      assert.deepEqual(await store.getState().runAccessBootstrap(), { status: 'done' });
      assert.equal(store.getState().accessBootstrapRun, null);
      assert.equal(gate(), false);
    }
    // ── 3. «Cancelar y cerrar sesión» durante la resolución de imágenes: no sale ninguna petición más con el token anterior.
    {
      reset();
      const first = 'data:image/png;base64,' + 'C'.repeat(600);
      const second = 'data:image/png;base64,' + 'D'.repeat(600);
      images = { [sha(first)]: first, [sha(second)]: second };
      await store.getState().loginUser(ana.email, 'x');
      store.setState((s) => ({ accessBootstrap: { ...s.accessBootstrap!, completedSteps: ['account', 'policy', 'company'] } }));
      assetDelay = 60;
      const run = store.getState().runAccessBootstrap();
      for (let i = 0; i < 2000 && !seen.some((path) => path.startsWith('/api/document-assets/')); i++) await sleep(2);
      assert.ok(seen.some((path) => path.startsWith('/api/document-assets/')), 'la descarga de imágenes empezó');
      loggedOut = true;
      store.getState().logoutUser();
      const inFlight = requests.find((request) => request.path.startsWith('/api/document-assets/'));
      assert.equal(inFlight?.signal?.aborted, true, 'la imagen en vuelo se cancela');
      assert.equal((await run).status, 'stale');
      await sleep(150);
      const after = requests.filter((request) => request.path.startsWith('/api/document-assets/') && request.afterLogout);
      assert.deepEqual(after.map((request) => request.auth), [], 'ninguna imagen se pide con el token anterior tras cerrar sesión');
    }
  } finally {
    store.setState(initial, true);
  }
});

await section('AccessGate', async () => {
  const serverUrl = 'https://access-gate.example.invalid';
  const user = { id: 'gate-user', name: 'Rafael QA', email: 'qa@example.invalid', organizationId: 'gate-org', organizationName: 'Org QA', role: 'LECTOR' as const };
  const g = globalThis as { window?: unknown };
  const initial = useSimulationStore.getState();
  const app = { qaFixture: false };
  const userScope = featureScope(serverUrl, user.organizationId);
  const done: AccessBootstrap = { scope: userScope, status: 'done', completedAt: '2026-12-11T00:00:00.000Z', completedSteps: [...CRITICAL_BOOTSTRAP_STEPS] };
  const pending: AccessBootstrap = { scope: userScope, status: 'pending', completedAt: null, completedSteps: ['account'] };
  try {
    // ── Cuándo: los dos runtimes por igual. Instalación nueva = sin usuario o con el arranque sin completar.
    assert.equal(shouldShowAccessGate({ serverUrl, currentUser: null }, null, app), true, 'sin sesión');
    assert.equal(shouldShowAccessGate({ serverUrl, currentUser: null }, done, app), true, 'tras cerrar sesión');
    assert.equal(shouldShowAccessGate({ serverUrl, currentUser: user }, pending, app), true, 'arranque a medias');
    assert.equal(shouldShowAccessGate({ serverUrl, currentUser: user }, null, app), true, 'usuario sin marcador (no migrado): se configura');
    assert.equal(shouldShowAccessGate({ serverUrl, currentUser: user }, done, app), false, 'con el arranque completo no aparece');
    assert.equal(shouldShowAccessGate({ serverUrl, currentUser: null }, null, { qaFixture: true }), false, 'nunca en las páginas de QA');
    // Sesión expirada (usuario sin token) con el arranque completo: la app abre sin conexión con ReauthDialog.
    assert.equal(shouldShowAccessGate({ serverUrl, currentUser: user }, done, app), false);
    // El marcador vale solo para su espacio (servidor + organización): uno de otra organización o servidor no abre la app.
    assert.equal(shouldShowAccessGate({ serverUrl, currentUser: { ...user, organizationId: 'otra-org' } }, done, app), true, 'marcador de otra organización');
    assert.equal(shouldShowAccessGate({ serverUrl: 'https://otro.example.invalid', currentUser: user }, done, app), true, 'marcador de otro servidor');
    assert.equal(activeAccessScope({ serverUrl, currentUser: null }), 'local');
    assert.equal(accessGateStage({ currentUser: null, authToken: null }), 'sign_in');
    assert.equal(accessGateStage({ currentUser: user, authToken: null }), 'sign_in', 'expirada a medias: vuelve a iniciar sesión');
    assert.equal(accessGateStage({ currentUser: user, authToken: 't' }), 'bootstrap');
    // Páginas de QA: solo en compilaciones de desarrollo/QA. En `build:web` de producción esa ruta recibe el SPA por el
    // fallback del servidor y en Electron empaquetado no hay fixtures: ahí la ruta nunca desactiva la puerta.
    const devBuild = qaFixturesAllowedInBuild({ DEV: true, MODE: 'development' });
    assert.equal(isQaFixtureContext({ location: { pathname: '/scripts/qa/fixtures/runtimeFlow.html' } }, devBuild), true);
    assert.equal(isQaFixtureContext({ location: { pathname: '/' }, __SOLARSIM_QA_FIXTURE__: true }, devBuild), true);
    assert.equal(isQaFixtureContext({ location: { pathname: '/' } }, devBuild), false);
    assert.equal(isQaFixtureContext(undefined, devBuild), false);
    for (const env of [{ DEV: false, MODE: 'web' }, { DEV: false, MODE: 'production' }, undefined]) {
      const allowed = qaFixturesAllowedInBuild(env);
      assert.equal(isQaFixtureContext({ location: { pathname: '/scripts/qa/fixtures/runtimeFlow.html' } }, allowed), false, `producción (${env?.MODE ?? 'sin Vite'})`);
      assert.equal(isQaFixtureContext({ location: { pathname: '/' }, __SOLARSIM_QA_FIXTURE__: true }, allowed), false);
    }
    assert.equal(isQaFixtureContext({ location: { pathname: '/scripts/qa/fixtures/x.html' } }), false, 'por defecto, la compilación actual (aquí, sin Vite)');
    // Tras hidratar, la validación de sesión (y su consulta de funciones) solo corre con el arranque completo de ESTE espacio.
    assert.equal(validatesSessionAfterHydrate({ syncSettings: { serverUrl, authToken: 't', currentUser: user }, accessBootstrap: done } as never), true);
    assert.equal(validatesSessionAfterHydrate({ syncSettings: { serverUrl, authToken: 't', currentUser: user }, accessBootstrap: pending } as never), false, 'la puerta lo hace');
    assert.equal(validatesSessionAfterHydrate({ syncSettings: { serverUrl, authToken: null, currentUser: user }, accessBootstrap: done } as never), false);
    // La puerta va en PlatformShell (src/main.tsx), no en App; ya no depende del runtime.
    const shell = readFileSync('src/platform/PlatformShell.tsx', 'utf8');
    assert.ok(!readFileSync('src/App.tsx', 'utf8').includes('AccessGate'), 'App no monta la puerta');
    assert.ok(shell.includes('<AccessGate />'));
    assert.match(shell, /shouldShowAccessGate\(s\.syncSettings, s\.accessBootstrap, \{ qaFixture \}\)/, 'sin condición de web');
    // Una pestaña web bloqueada (otra tiene el cerrojo) no descarga.
    assert.equal(canRunBootstrapInTab('owner'), true);
    assert.equal(canRunBootstrapInTab('unsupported'), true, 'Electron o sin Web Locks');
    for (const status of ['blocked', 'lost', 'pending'] as const) assert.equal(canRunBootstrapInTab(status), false, status);
    // En Electron la puerta mantiene el actualizador y el aviso 426.
    const gateSource = readFileSync('src/features/session/components/AccessGate.tsx', 'utf8');
    for (const piece of ['useAutoUpdateCheck()', '<UpdateModal />', '<ClientOutdatedNotice />']) assert.ok(gateSource.includes(piece), piece);
    assert.equal(updateLinkText({ state: 'available', version: '2.18.0' }), 'Versión 2.18.0 disponible');
    assert.equal(updateLinkText({ state: 'idle' }), 'Buscar actualizaciones');
    // ── Inicio de sesión: sin registro público; texto discreto para pedir cuenta o contraseña.
    useSimulationStore.setState({ syncSettings: { serverUrl, authToken: null, currentUser: null, autoSyncEnabled: false, lastSyncTimestamp: null }, accessBootstrap: null });
    const signIn = renderToStaticMarkup(React.createElement(AccessGate));
    assert.ok(signIn.includes('Inicia sesión con tu cuenta de Electsun'));
    assert.ok(signIn.includes('>Entrar<'));
    assert.match(signIn, /autocomplete="current-password"/i);
    assert.ok(signIn.includes(NO_ACCOUNT_TEXT));
    assert.equal(NO_ACCOUNT_TEXT, '¿No tienes cuenta u olvidaste la contraseña? Pídesela a un administrador de Electsun.');
    assert.ok(signIn.includes('El primer inicio de sesión necesita internet.'));
    for (const gone of ['Crear una organización', 'Crea una organización', 'registr']) assert.ok(!signIn.toLowerCase().includes(gone.toLowerCase()), `sin «${gone}»`);
    assert.ok(signIn.includes('data-testid="access-gate"'));
    assert.match(signIn, /<h1[^>]*tabindex="-1"/);
    assert.match(signIn, /class="[^"]*min-h-\[48px\][^"]*"[^>]*>Entrar</, '«Entrar» de 48 px en el móvil');
    assert.match(signIn, /<input[^>]*type="email"[^>]*class="[^"]*min-h-\[44px\]/);
    // Con la puerta en un equipo ya configurado, ni con red ni sin ella se habla de un «primer inicio».
    // Sin red: «primera configuración» solo si este equipo nunca se configuró; tras cerrar sesión, lo que falta es internet para entrar.
    const signInPage = (accessBootstrap: AccessBootstrap | null, online: boolean) => withOnline(online, () => {
      // El render estático lee el estado inicial del store.
      const first = useSimulationStore.getInitialState(), before = first.accessBootstrap;
      first.accessBootstrap = accessBootstrap;
      try { return renderToStaticMarkup(React.createElement(AccessGate)); } finally { first.accessBootstrap = before; }
    });
    const pendingElsewhere: AccessBootstrap = { ...pending, doneScopes: ['https://otro.example.invalid|org-configurada'] };
    for (const never of [null, pending]) assert.ok((await signInPage(never, false)).includes(OFFLINE_FIRST_RUN_TEXT), 'equipo sin configurar');
    for (const configured of [done, pendingElsewhere]) {
      const online = await signInPage(configured, true);
      assert.ok(online.includes('>Entrar<') && !/primer inicio|necesita internet/.test(online), 'con red no hace falta la pista');
      const html = await signInPage(configured, false);
      assert.ok(html.includes('Sin conexión: para iniciar sesión necesitas internet.'), 'equipo ya configurado');
      assert.ok(!html.includes('primera configuración'));
    }
    // Staging: insignia como siempre.
    g.window = { location: { origin: serverUrl, pathname: '/' } };
    await loadWebRuntimeConfig({ fetchImpl: async () => json({ environment: 'staging', apiOrigin: 'same-origin', shareViewerOrigin: '' }) });
    assert.ok(renderToStaticMarkup(React.createElement(AccessGate)).includes('Entorno de pruebas'));
    delete g.window;
    resetRuntimeConfigForTests();
    // El cliente ya no registra: ni acción del store, ni servicio, ni modo en Ajustes.
    assert.ok(!('registerUser' in useSimulationStore.getState()), 'sin registerUser');
    for (const file of ['src/services/syncService.ts', 'src/features/session/components/AccessGate.tsx', 'src/components/settings/sections/ProfileSection.tsx', 'src/platform/runtime.ts'])
      assert.ok(!/registerUser|\/api\/auth\/register'|static async register|isPublicRegistrationAllowedInRuntime|WEB_REGISTER_NOTICE|Crear Cuenta de Empresa/.test(readFileSync(file, 'utf8')), `${file} sin registro público`);
    // ── Pasos: «Propuestas 41 de 68», error por paso, reintentar y cerrar sesión.
    const steps = Object.fromEntries(CRITICAL_BOOTSTRAP_STEPS.map((step) => [step, { status: 'waiting' }])) as AccessBootstrapRun['steps'];
    const running: AccessBootstrapRun = { scope: 'x', running: true, failure: null, steps: { ...steps, account: { status: 'done' }, policy: { status: 'done' }, company: { status: 'done', detail: 'Versión 6' }, projects: { status: 'running', progress: { done: 41, total: 68 } } } };
    const view = (run: AccessBootstrapRun, web = false) => renderToStaticMarkup(React.createElement(BootstrapStepsView, { run, userName: user.name, roleLabel: 'Administrador', online: true, web, isDark: false, staging: false, onRetry: () => undefined, onSignOut: () => undefined, onUpdate: () => undefined }));
    const html = view(running);
    assert.ok(html.includes('Preparando SolarSim'));
    assert.ok(html.includes('Sesión iniciada como Rafael QA (Administrador).'));
    assert.ok(html.includes('Propuestas (68)') && html.includes('41 de 68'));
    assert.match(html, /role="progressbar"[^>]*aria-valuemax="68"[^>]*aria-valuenow="41"/);
    assert.ok(html.includes('Versión 6'), 'detalle de la empresa');
    assert.ok(html.includes('Cancelar y cerrar sesión'));
    assert.equal(stepStatusText('catalog', { status: 'waiting' }), 'En espera');
    assert.equal(stepStatusText('projects', { status: 'error', progress: { done: 41, total: 68 } }), 'Detenido en 41 de 68');
    assert.equal(stepLabel('projects', { status: 'done', detail: '68' }), 'Propuestas (68)');
    const offline: AccessBootstrapRun = { ...running, running: false, steps: { ...running.steps, projects: { status: 'error', progress: { done: 41, total: 68 } } }, failure: { step: 'projects', reason: 'offline', message: OFFLINE_FIRST_RUN_TEXT } };
    const failedHtml = view(offline);
    assert.ok(failedHtml.includes('No se pudo terminar la configuración'));
    assert.ok(failedHtml.includes(OFFLINE_FIRST_RUN_TEXT));
    assert.ok(failedHtml.includes('al reintentar sigue desde Propuestas'));
    assert.ok(failedHtml.includes('Reintentar') && failedHtml.includes('>Cerrar sesión<'));
    const outdated = view({ ...offline, failure: { step: 'policy', reason: 'client_outdated', message: 'Este servidor exige la versión 2.18.0 o superior.' } });
    assert.ok(outdated.includes('Actualiza SolarSim') && outdated.includes('Buscar actualización'));
    assert.ok(view({ ...offline, failure: { step: 'policy', reason: 'client_outdated', message: 'x' } }, true).includes('Recargar página'), 'web: recargar');
    const quota = view({ ...offline, failure: { step: 'save', reason: 'storage_full', message: 'No se pudo guardar en este equipo: el espacio reservado está lleno. Libera espacio y reintenta.' } });
    assert.ok(quota.includes('No se pudo guardar en este equipo'));
    // Otra pestaña tomó el control: se dice así (no «sin espacio») y no se ofrece reintentar desde esta.
    const lockLost = view({ ...offline, failure: { step: 'projects', reason: 'lock_lost', message: LOCK_LOST_TEXT } }, true);
    assert.ok(lockLost.includes('Otra pestaña tiene el control') && lockLost.includes(LOCK_LOST_TEXT));
    assert.ok(!lockLost.includes('No se pudo guardar en este equipo') && !lockLost.includes('Reintentar'));
    // Propuestas: primero «Descargando propuestas… X MB» mientras llega el cuerpo; después «N de M».
    assert.match(stepStatusText('projects', { status: 'running', bytes: { received: 3_400_000, total: null } }), /^Descargando propuestas… 3[.,]4 MB$/);
    assert.match(stepStatusText('projects', { status: 'running', bytes: { received: 3_400_000, total: 12_000_000 } }), /^Descargando propuestas… 3[.,]4 de 12[.,]0 MB$/);
    assert.equal(stepStatusText('projects', { status: 'running', bytes: { received: 12_000_000, total: 12_000_000 }, progress: { done: 5, total: 68 } }), '5 de 68');
    const byBytes = view({ ...running, steps: { ...running.steps, projects: { status: 'running', bytes: { received: 3_000_000, total: 12_000_000 } } } });
    assert.match(byBytes, /role="progressbar"[^>]*aria-valuenow="25"/, 'barra por bytes con Content-Length');
    const indeterminate = view({ ...running, steps: { ...running.steps, projects: { status: 'running', bytes: { received: 3_000_000, total: null } } } });
    assert.match(indeterminate, /role="progressbar"[^>]*aria-valuetext="Descargando propuestas… 3[.,]0 MB"/, 'sin Content-Length: indeterminada con el acumulado');
    assert.ok(!/role="progressbar"[^>]*aria-valuenow/.test(indeterminate));
    // Accesibilidad: título enfocable para mover el foco al cambiar de pantalla, avance y final anunciados con cortesía y
    // zonas táctiles de 44 px en el móvil (48 px «Entrar»).
    assert.match(html, /<h1[^>]*tabindex="-1"/);
    assert.match(html, /aria-live="polite"[^>]*>[^<]*Propuestas: 41 de 68/);
    assert.match(failedHtml, /aria-live="polite"[^>]*>[^<]*No se pudo terminar la configuración/);
    assert.match(html, /min-h-\[44px\][^"]*sm:min-h-\[38px\][^"]*"[^>]*>Cancelar y cerrar sesión/);
    // ── El login de la puerta (`loginUser`) no autoasigna proyectos ni clientes locales a la organización.
    const localProject = { ...structuredClone(initial.projects[0] ?? ({} as ProjectSimulation)), id: 'local-only-project', organizationId: undefined, syncServerUrl: undefined } as ProjectSimulation;
    const localClient = { id: 'local-only-client', name: 'Cliente local', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' } as unknown as ClientRecord;
    useSimulationStore.setState({
      syncSettings: { serverUrl, authToken: null, currentUser: null, autoSyncEnabled: false, lastSyncTimestamp: null }, workspaceScope: 'local', organizationWorkspaces: {},
      projects: [localProject], clients: [localClient], accessBootstrap: null,
    });
    const seen: { url: string; body: string }[] = [];
    globalThis.fetch = async (url, init) => {
      seen.push({ url: String(url), body: String(init?.body ?? '') });
      return json({ success: true, token: 'web-token', user });
    };
    const result = await useSimulationStore.getState().loginUser(user.email, 'contraseña sintética');
    assert.equal(result.success, true);
    assert.deepEqual(seen.map((s) => s.url), [`${serverUrl}/api/auth/login`]);
    assert.ok(!seen[0].body.includes('local-only'), 'el login no envía datos locales');
    let after = useSimulationStore.getState();
    assert.equal(after.syncSettings.currentUser?.role, 'LECTOR', 'conserva el rol de la cuenta');
    assert.ok(!after.projects.some((p) => p.id === localProject.id), 'la propuesta local no entra en el espacio de la organización');
    assert.ok(!after.clients.some((c) => c.id === localClient.id), 'el cliente local no entra en el espacio de la organización');
    assert.ok(after.organizationWorkspaces.local?.projects.some((p) => p.id === localProject.id && !p.organizationId), 'la propuesta local queda en su espacio');
    assert.ok(after.organizationWorkspaces.local?.clients?.some((c) => c.id === localClient.id), 'el cliente local queda en su espacio');
    assert.equal(after.accessBootstrap?.status, 'pending');
    assert.equal(shouldShowAccessGate(after.syncSettings, after.accessBootstrap, app), true, 'tras entrar, la puerta descarga');
    assert.equal(accessGateStage(after.syncSettings), 'bootstrap');
    // ── Cerrar sesión: vuelve a la puerta y el espacio de la organización queda archivado en este equipo.
    useSimulationStore.setState({ accessBootstrap: { ...after.accessBootstrap!, status: 'done' }, projects: [{ ...localProject, id: 'org-project', organizationId: user.organizationId, syncServerUrl: serverUrl }] });
    useSimulationStore.getState().logoutUser();
    after = useSimulationStore.getState();
    assert.equal(shouldShowAccessGate(after.syncSettings, after.accessBootstrap, app), true);
    assert.equal(accessGateStage(after.syncSettings), 'sign_in');
    assert.ok(Object.values(after.organizationWorkspaces).some((w) => w.projects.some((p) => p.id === 'org-project')), 'el espacio de la organización se conserva');
  } finally {
    delete g.window;
    resetRuntimeConfigForTests();
    useSimulationStore.setState(initial, true);
  }
});

await section('AccountHandover', async () => {
  const serverUrl = 'https://relevo.example.invalid';
  const scope = featureScope(serverUrl, 'org');
  const user = (id: string): UserProfile => ({ id, name: id, email: `${id}@example.invalid`, role: 'EDITOR', organizationId: 'org' });
  const session = (id: string | null): SyncSettings => ({ serverUrl, authToken: id ? `t-${id}` : null, currentUser: id ? user(id) : null, autoSyncEnabled: false, lastSyncTimestamp: null });
  const factory = DEFAULT_EQUIPMENT_CATALOG[0];
  const removed = DEFAULT_EQUIPMENT_CATALOG[1];
  const change = (ownerId?: string) => ({ revision: `r-${ownerId}`, ...(ownerId ? { ownerId } : {}), baseVersion: 1 });
  const workspace = (): OrganizationWorkspace => ({
    ...emptyWorkspace(),
    lastAccountId: 'ana',
    projectSyncCursor: { scope, serverTimestamp: '2026-12-01T00:00:00.000Z' },
    folders: [
      { id: 'f-sync', name: 'Compartida', baseVersion: 1 }, { id: 'f-ana', name: 'De Ana', baseVersion: 0 },
      { id: 'f-priv', name: 'Privada de Ana', baseVersion: 0, visibility: 'private', createdById: 'ana' },
    ] as never,
    folderChanges: { 'f-ana': change('ana'), 'f-priv': change('ana') },
    clients: [{ id: 'c1', name: 'Uno' }, { id: 'c2', name: 'Dos' }, { id: 'c3', name: 'Tres' }] as never,
    clientChanges: { c1: change('ana'), c3: change('tercera') },
    clientDeletionQueue: [{ id: 'c9', ownerId: 'ana', baseVersion: 2 }],
    equipmentCatalog: [{ ...factory, displayName: 'Editado por Ana' }, ...DEFAULT_EQUIPMENT_CATALOG.slice(2), { ...factory, id: 'eq-ana', displayName: 'Nuevo de Ana' }],
    equipmentChanges: { [factory.id]: { scope, ...change() }, 'eq-ana': { scope, ...change() } },
    equipmentDeletionQueue: [{ scope, id: removed.id, baseVersion: 1 }],
    deletedEquipmentIds: [removed.id, 'otro-borrado'],
  });
  const initial = { ...store.getState() };
  try {
    // Sin nada pendiente no se copia nada.
    const clean = { ...emptyWorkspace(), lastAccountId: 'ana' };
    const untouched = splitAccountPending(clean, 'ana');
    assert.equal(untouched.parcel, null);
    assert.equal(untouched.workspace, clean);
    const original = workspace();
    const snapshot = structuredClone(original);
    const { workspace: rest, parcel } = splitAccountPending(original, 'ana');
    assert.deepEqual(original, snapshot, 'pura: no muta el espacio');
    assert.deepEqual(rest.folders.map((f) => f.id), ['f-sync']);
    assert.deepEqual(rest.clients.map((c) => c.id), ['c2', 'c3'], 'lo de una tercera cuenta se queda con su dueño anotado');
    assert.deepEqual(Object.keys(rest.clientChanges), ['c3']);
    assert.deepEqual(rest.clientDeletionQueue, []);
    assert.equal(rest.equipmentCatalog.find((e) => e.id === factory.id)?.displayName, factory.displayName, 'vuelve el de fábrica');
    assert.ok(rest.equipmentCatalog.some((e) => e.id === removed.id));
    assert.ok(!rest.equipmentCatalog.some((e) => e.id === 'eq-ana'));
    assert.deepEqual(rest.deletedEquipmentIds, ['otro-borrado']);
    assert.equal(rest.projectSyncCursor, null, 'la siguiente descarga es completa');
    const back = restoreAccountPending(rest, parcel!, scope);
    assert.deepEqual(back.folders.map((f) => f.id).sort(), ['f-ana', 'f-priv', 'f-sync']);
    assert.deepEqual(Object.keys(back.clientChanges).sort(), ['c1', 'c3']);
    assert.deepEqual(back.clientDeletionQueue, original.clientDeletionQueue);
    assert.equal(back.equipmentCatalog.find((e) => e.id === factory.id)?.displayName, 'Editado por Ana');
    assert.ok(back.equipmentCatalog.some((e) => e.id === 'eq-ana'));
    assert.ok(!back.equipmentCatalog.some((e) => e.id === removed.id), 'su borrado pendiente sigue');
    assert.equal(back.equipmentDeletionQueue.length, 1);
    assert.equal(back.tariffMatrix, rest.tariffMatrix, 'los ajustes del espacio no cambian');
    // Un borrador sin firma elegida sigue usando la predeterminada de la organización: que la parcela solo lleve la firma sin
    // sincronizar no la convierte en la de ese borrador.
    const signature = (id: string, isDefault: boolean) => ({ id, kind: 'signature', name: id, isDefault, updatedAt: '2026-12-01T00:00:00.000Z', baseVersion: 1 });
    const signing: OrganizationWorkspace = {
      ...emptyWorkspace(), lastAccountId: 'ana', quotations: [{ id: 'q-ana', status: 'draft', design: { showSignature: true } }] as never,
      quotationChanges: { 'q-ana': change('ana') } as never,
      quotationLibrary: { templates: emptyWorkspace().quotationLibrary!.templates, signatures: { items: [signature('s-empresa', true), signature('s-ana', false)], changes: { 's-ana': change('ana') }, deletions: [], cursor: null } } as never,
    };
    const signed = splitAccountPending(signing, 'ana');
    const signedBack = restoreAccountPending(signed.workspace, signed.parcel!, scope);
    assert.equal(signedBack.quotations![0].design.signatureId, undefined, 'el relevo no cambia la firma de una cotización');
    assert.deepEqual(signedBack.quotationLibrary!.signatures.items.map((s) => s.id).sort(), ['s-ana', 's-empresa']);
    // Por la sesión: la carpeta privada pendiente de Ana no queda en ninguna copia del espacio de Beto.
    const ana = { ...initial, ...workspace(), syncSettings: session('ana'), workspaceScope: scope, organizationWorkspaces: { [scope]: workspace() }, accountPending: {} };
    const asBeto = { ...ana, ...changeSession(ana, session('beto')), syncSettings: session('beto') };
    assert.equal(asBeto.lastAccountId, 'beto');
    assert.deepEqual(Object.keys(asBeto.accountPending), [`${scope}|ana`]);
    assert.ok(!JSON.stringify([captureWorkspace(asBeto), asBeto.organizationWorkspaces]).includes('f-priv'));
    const asAna = { ...asBeto, ...changeSession(asBeto, session('ana')) };
    assert.deepEqual(asAna.accountPending, {});
    assert.ok(asAna.folders!.some((f) => f.id === 'f-priv') && asAna.clientChanges!.c1);
    // Sus precios en cola viajan con sus pendientes: la otra cuenta no los tiene, y vuelven iguales y con su registro vivo.
    const priceOf = (n: number, userId: string) => ({ id: `po-${n}`, equipmentId: 'eq-ana', kind: 'generic', priceUSD: n, source: 'manual', observedAt: '2026-12-01T00:00:00.000Z', scope, userId });
    const queued = { pricePending: { observations: [priceOf(1, 'ana'), priceOf(2, 'tercera')], voids: [{ id: 'po-9', scope, userId: 'ana' }] }, proposalPriceLive: { 'p|eq-ana': 'po-1', 'p|eq-x': 'po-servidor' } };
    const pricedAna = { ...ana, ...queued } as never as typeof ana;
    const pricedBeto = { ...pricedAna, ...changeSession(pricedAna, session('beto')), syncSettings: session('beto') };
    assert.deepEqual([pricedBeto.pricePending.observations.map((o) => o.id), pricedBeto.pricePending.voids, pricedBeto.proposalPriceLive], [['po-2'], [], { 'p|eq-x': 'po-servidor' }]);
    const pricedBack = changeSession(pricedBeto, session('ana'));
    assert.deepEqual(pricedBack.pricePending!.observations.map((o) => o.id).sort(), ['po-1', 'po-2']);
    assert.deepEqual([pricedBack.pricePending!.voids, pricedBack.proposalPriceLive], [queued.pricePending.voids, queued.proposalPriceLive]);
    // Renovar o verificar la misma sesión no toca nada.
    assert.equal(changeSession(ana, session('ana')).projectSyncCursor, ana.projectSyncCursor);
    // Un archivo de una versión anterior no dice de quién es: sigue como estaba.
    const legacy = { ...initial, syncSettings: session(null), workspaceScope: 'local', organizationWorkspaces: { [scope]: { ...workspace(), lastAccountId: undefined } }, accountPending: {} };
    const opened = changeSession(legacy, session('beto'));
    assert.deepEqual(Object.keys(opened.clientChanges!), ['c1', 'c3']);
    assert.deepEqual(opened.accountPending, {});
    // Lo apartado también guarda sus imágenes una sola vez y las recupera.
    const logo = `data:image/png;base64,${'QUJD'.repeat(3000)}`;
    const codec = createPersistedDocumentAssets();
    const state = { projects: [], accountPending: { [`${scope}|ana`]: { projects: [{ id: 'p', customization: { coverLogoBase64: logo, headerLogoBase64: logo } }] } } };
    const memory = new Map<string, string>();
    const storage = { getItem: (k: string) => memory.get(k) ?? null, setItem: (k: string, v: string) => void memory.set(k, v), removeItem: (k: string) => void memory.delete(k) };
    codec.encode('qa', state, storage);
    await codec.settled();
    const encoded = JSON.stringify(codec.encode('qa', state, storage));
    assert.ok(!encoded.includes(logo), 'lo apartado guarda referencias, no la imagen repetida');
    assert.deepEqual(createPersistedDocumentAssets().decode('qa', JSON.parse(encoded), storage), state);
  } finally {
    store.setState(initial, true);
  }
});

await section('AccountsRoleLoss', async () => {
  const finish = mustFinish('testAccountsRoleLoss');
  const SERVER = 'https://cuentas.invalid';
  const ORG = 'org-cuentas';
  const team = createSyntheticTeam(ORG, [
    { id: 'u-rafael', name: 'Rafael Almonte', email: 'rafael@example.invalid', role: 'ADMIN' },
    { id: 'u-luis', name: 'Luis Batista', email: 'luis@example.invalid', role: 'EDITOR' },
  ]);
  let identityDown = false;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    assert.equal(url.origin, SERVER, 'solo la API sintética');
    if (identityDown && url.pathname === '/api/auth/me') throw new TypeError('Failed to fetch');
    const reply = team.handle({ method: init?.method ?? 'GET', path: url.pathname, query: url.searchParams, body: init?.body ? JSON.parse(String(init.body)) : undefined, token: new Headers(init?.headers).get('Authorization')?.slice(7) });
    return Response.json(reply?.body ?? { success: true }, { status: reply?.status ?? 200, headers: reply?.headers });
  }) as typeof fetch;
  async function run() {
    fakeWindow();
    (globalThis as { document?: unknown }).document = { activeElement: null };
    const { AccountsPage } = await import('../components/companies/accounts/AccountsPage');
    const { CreateAccountDialog, EditAccountDialog } = await import('../components/companies/accounts/AccountFormDialogs');
    const { AccountActionsMenu } = await import('../components/companies/accounts/AccountActionsMenu');
    const { TemporaryPasswordDialog } = await import('../components/companies/accounts/TemporaryPasswordDialog');
    type Page = Awaited<ReturnType<typeof mountTree>>;
    const open = async (): Promise<Page> => {
      team.accounts.get('u-rafael')!.role = 'ADMIN';
      store.setState({ knownAccount: null });
      store.getState().setSyncSettings({ serverUrl: SERVER, authToken: team.issue('u-rafael'), autoSyncEnabled: false, currentUser: { id: 'u-rafael', name: 'Rafael Almonte', email: 'rafael@example.invalid', role: 'ADMIN', organizationId: ORG, organizationName: 'Electsun S.R.L.' } });
      const page = await mountTree(AccountsPage, { registerLeaveGuard: () => undefined });
      await settle(page);
      assert.ok(page.has('Luis Batista'));
      return page;
    };
    const settle = async (page: Page) => { for (let turn = 0; turn < 15; turn++) await page.fire(() => undefined); };
    const shows = (page: Page, type: unknown) => { try { page.find((node) => node.type === type, 'x'); return true; } catch { return false; } };
    const get = (page: Page, type: unknown) => page.find((node) => node.type === type, 'diálogo');
    const create = (page: Page) => page.fire(() => page.button('Crear cuenta').props.onClick({ currentTarget: null }));
    /** El rol nuevo llega por cualquier otra vía (una sincronización, otra ventana). */
    const demote = (page: Page) => { team.touch('u-rafael', { role: 'LECTOR' }); return page.fire(() => store.getState().setSyncSettings({ currentUser: { ...store.getState().syncSettings.currentUser!, role: 'LECTOR' } })); };
    const withoutTeam = (page: Page) => assert.deepEqual([page.has('Luis Batista'), page.has('Crear cuenta'), page.has('Cuentas del equipo')], [false, false, false]);
    // ── 1. Con un formulario administrativo abierto, la actualización del rol lo retira y lo dice.
    let page = await open();
    await create(page);
    assert.ok(shows(page, CreateAccountDialog));
    await demote(page);
    assert.ok(!shows(page, CreateAccountDialog), 'el formulario se retira');
    withoutTeam(page);
    assert.ok(page.has('Un administrador cambió tu rol: ahora eres Lector.'));
    await page.unmount();
    // ── 2. Una pregunta administrativa abierta también; «Mi cuenta» no pierde sus formularios.
    page = await open();
    let asked: boolean | undefined;
    await page.fire(() => { void confirmAction({ title: 'De otra parte', message: '' }).then((value) => { asked = value; }); });
    await demote(page);
    assert.equal(confirmQueue.current()?.title, 'De otra parte', 'una pregunta ajena no se responde');
    await page.fire(() => confirmQueue.resolve(false));
    assert.equal(asked, false);
    await page.unmount();
    page = await open();
    await page.fire(() => page.find((node) => !!node.props.onEdit, 'Mi cuenta').props.onEdit(null));
    assert.ok(shows(page, EditAccountDialog));
    await demote(page);
    assert.ok(shows(page, EditAccountDialog), 'los datos propios se siguen editando');
    await page.unmount();
    // ── 3. La creación en marcha se espera y su contraseña temporal se entrega aunque el rol ya no sea ADMIN.
    page = await open();
    await create(page);
    let end!: () => void;
    const form = get(page, CreateAccountDialog).props;
    await page.fire(() => form.track(() => new Promise<null>((resolve) => { end = () => { form.onResult({ status: 'temporary', account: team.view('u-luis'), temporaryPassword: 'Temporal-Sintetica-42' }); resolve(null); }; })));
    await demote(page);
    withoutTeam(page);
    assert.ok(shows(page, CreateAccountDialog), 'con el envío en marcha sigue: perderlo perdería la contraseña');
    await page.fire(() => end());
    assert.equal(get(page, TemporaryPasswordDialog).props.password, 'Temporal-Sintetica-42');
    await settle(page);
    assert.ok(shows(page, TemporaryPasswordDialog), 'y sigue a la vista hasta cerrarla');
    await page.fire(() => get(page, TemporaryPasswordDialog).props.onClose());
    assert.ok(!shows(page, TemporaryPasswordDialog));
    withoutTeam(page);
    await page.unmount();
    // ── 4. Un 403 administrativo comprueba la identidad; si no se puede, la gestión queda bloqueada hasta lograrlo.
    page = await open();
    team.touch('u-rafael', { role: 'EDITOR' });
    identityDown = true;
    await create(page);
    await page.fire(() => get(page, CreateAccountDialog).props.onError({ status: 'error', message: 'La cuenta ya no tiene permisos ADMIN', forbidden: true }));
    await settle(page);
    assert.ok(page.has('No se pudieron comprobar tus permisos'));
    assert.equal(page.button('Crear cuenta').props['aria-disabled'], true);
    assert.ok(get(page, CreateAccountDialog).props.blocked, 'el formulario abierto no puede enviarse');
    identityDown = false;
    await page.fire(() => page.button('Reintentar').props.onClick());
    await settle(page);
    withoutTeam(page);
    assert.ok(page.has('ahora eres Editor'));
    await page.unmount();
    // ── 5. Al recuperar el permiso (o si el 403 no era por el rol) la gestión vuelve sola.
    page = await open();
    await create(page);
    await page.fire(() => get(page, CreateAccountDialog).props.onError({ status: 'error', message: 'Permisos insuficientes', forbidden: true }));
    await settle(page);
    assert.equal(page.button('Crear cuenta').props['aria-disabled'], undefined);
    assert.ok(shows(page, CreateAccountDialog) && !get(page, CreateAccountDialog).props.blocked, 'lo escrito sigue ahí');
    await page.unmount();
    // ── 6. Pulsar «Crear cuenta» antes de que se repinte el cambio recién enviado no abre el formulario.
    const anchor = { getBoundingClientRect: () => ({}), focus() {}, contains: () => false };
    const menuOf = async (item: Page) => {
      await item.fire(() => item.find((node) => node.props['aria-label'] === 'Acciones para Luis Batista', 'Acciones').props.onClick({ currentTarget: anchor }));
      return get(item, AccountActionsMenu).props.onSelect as (action: string) => void;
    };
    page = await open();
    let select = await menuOf(page);
    const createNow = page.button('Crear cuenta').props.onClick;
    await page.fire(() => { select('reactivate'); createNow({ currentTarget: null }); });
    assert.ok(!shows(page, CreateAccountDialog), 'el envío ya está en marcha aunque no se haya repintado');
    await settle(page);
    assert.ok(page.has('La cuenta de Luis Batista está activa de nuevo.'));
    await page.unmount();
    // ── 7. Confirmar una acción mientras se comprueban los permisos no la aplica, y lo dice.
    page = await open();
    identityDown = true;
    select = await menuOf(page);
    await page.fire(() => select('suspend'));
    assert.equal(confirmQueue.current()?.title, 'Suspender cuenta');
    team.touch('u-rafael', { role: 'EDITOR' });
    await page.fire(() => store.getState().setSyncSettings({ authToken: null }));
    await page.fire(() => store.getState().setSyncSettings({ authToken: team.issue('u-rafael') }));
    await settle(page);
    assert.ok(page.has('No se pudieron comprobar tus permisos'));
    await page.fire(() => confirmQueue.resolve(true));
    await settle(page);
    assert.equal(team.accounts.get('u-luis')!.isActive, true);
    assert.ok(page.has('No se aplicó el cambio en la cuenta de Luis Batista'), 'no se descarta en silencio');
    identityDown = false;
    await page.unmount();
    finish();
  }
  await run();
});

await section('AccountsWorkGuard', async () => {
  const finish = mustFinish('testAccountsWorkGuard');
  function fakeContainer(): HTMLElement {
    const node: Record<string, unknown> = { nodeType: 1, nodeName: 'DIV', tagName: 'DIV', namespaceURI: 'http://www.w3.org/1999/xhtml', addEventListener() {}, removeEventListener() {}, textContent: '' };
    node.ownerDocument = { nodeType: 9, nodeName: '#document', defaultView: globalThis.window, addEventListener() {}, removeEventListener() {}, activeElement: null };
    return node as unknown as HTMLElement;
  }
  async function run() {
    (globalThis as { window?: unknown }).window = { HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {} };
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    let question: string | null = null;
    let track!: TrackWork;
    let working = false;
    const Probe = () => { ({ track, working } = useWorkGuard(registerLeaveGuard, question ? { title: question, message: question } : null)); return null; };
    const root = createRoot(fakeContainer());
    const render = (next: string | null) => act(async () => { question = next; root.render(createElement(Probe)); });
    /** Envío cuyo final decide la prueba; `after` es lo que queda pintado con su resultado. */
    const send = async () => {
      let end!: (failure: string | null) => void;
      await act(async () => { void track(() => new Promise((resolve) => { end = resolve; })); });
      return (failure: string | null, after: string | null) => act(async () => { question = after; end(failure); });
    };
    const leave = async () => { let answer: boolean | undefined; await act(async () => { void confirmLeave().then((value) => { answer = value; }); }); return () => answer; };
    const asked = () => confirmQueue.current()?.title ?? null;
    const reply = (value: boolean) => act(async () => { confirmQueue.resolve(value); });
    // ── Sin nada a medias no hay guarda.
    await render(null);
    assert.equal(isLeaveGuarded(), false);
    // ── Termina bien: se esperó sin preguntar y se sale.
    await render('borrador');
    let end = await send();
    assert.deepEqual([working, isLeaveGuarded()], [true, true]);
    let answer = await leave();
    assert.deepEqual([asked(), answer()], [null, undefined], 'con el envío en marcha no se pregunta: se espera');
    await end(null, null);
    assert.deepEqual([asked(), answer(), working, isLeaveGuarded()], [null, true, false, false]);
    // ── La cuenta se creó: su contraseña temporal quedó a la vista y salir la perdería.
    await render('borrador');
    end = await send();
    answer = await leave();
    await end(null, 'contraseña temporal');
    assert.equal(asked(), 'contraseña temporal');
    await reply(false);
    assert.deepEqual([answer(), isLeaveGuarded()], [false, true]);
    // ── Falla: un formulario pregunta por su borrador; una acción directa, por el propio fallo.
    await render('borrador');
    end = await send();
    answer = await leave();
    await end('Sin conexión.', 'borrador');
    assert.equal(asked(), 'borrador');
    await reply(true);
    assert.equal(answer(), true);
    await render(null);
    end = await send();
    assert.equal(isLeaveGuarded(), true, 'una acción directa también protege mientras dura');
    answer = await leave();
    await end('Sin conexión.', null);
    assert.equal(asked(), 'El cambio no se completó');
    assert.match(confirmQueue.current()!.message, /^Sin conexión\./);
    await reply(false);
    assert.equal(answer(), false);
    assert.equal(isLeaveGuarded(), false, 'el fallo ya se vio');
    // ── Un segundo envío con otro en marcha no empieza: el primero sigue siendo el que se espera.
    await render(null);
    end = await send();
    let second: unknown;
    let started = false;
    await act(async () => { second = await track(async () => { started = true; return null; }); });
    assert.deepEqual([started, second, working], [false, false, true], 'el segundo se rechaza y lo dice');
    answer = await leave();
    assert.equal(answer(), undefined, 'salir sigue esperando al primero');
    await end(null, 'contraseña temporal');
    assert.equal(asked(), 'contraseña temporal');
    await reply(false);
    let third: unknown;
    await act(async () => { third = await track(async () => null); });
    assert.equal(third, true, 'terminado el primero, se puede enviar otro');
    await render(null);
    // ── La página se cierra por fuerza (otra cuenta) mientras se espera: nadie se queda colgado.
    end = await send();
    answer = await leave();
    await act(async () => { root.unmount(); });
    await act(async () => { end(null, null); });
    assert.deepEqual([asked(), answer(), isLeaveGuarded()], [null, true, false]);
    finish();
  }
  await run();
});

await section('ActiveWorkspaceNotArchived', async () => {
  // El espacio activo vive en el store; archivarlo además en organizationWorkspaces duplicaba media persistencia
  // (y validateSession lo hacía en cada arranque). Solo se archivan los espacios de otras organizaciones.
  const serverUrl = "https://active-archive.invalid";
  const user = (organizationId: string, id = "owner") => ({ id, name: id, email: `${id}@example.test`, role: "ADMIN" as const, organizationId });
  const session = (organizationId: string, id = "owner"): SyncSettings => ({
    serverUrl, authToken: "synthetic-token", autoSyncEnabled: false, lastSyncTimestamp: null, currentUser: user(organizationId, id),
  });
  const scopeA = featureScope(serverUrl, "org-a");
  const scopeB = featureScope(serverUrl, "org-b");
  async function run() {
    const original = SyncService.getSessionIdentity;
    try {
      store.getState().setSyncSettings(session("org-a"));
      assert.equal(store.getState().workspaceScope, scopeA);
      assert.ok(!(scopeA in store.getState().organizationWorkspaces), "El espacio activo no se archiva al entrar");
      store.getState().createNewProject({ name: "Cliente A" });
      const projectA = store.getState().activeProjectId;
      // validateSession en cada arranque: mismo alcance, sin archivo duplicado.
      SyncService.getSessionIdentity = async () => ({ success: true, user: user("org-a") });
      assert.equal((await store.getState().validateSession()).valid, true);
      assert.ok(!(scopeA in store.getState().organizationWorkspaces), "validateSession no archiva el espacio activo");
      assert.ok(!(scopeA in serializeSimulationStore(store.getState()).organizationWorkspaces), "Ni se persiste");
      store.getState().setSyncSettings({ autoSyncEnabled: false });
      assert.ok(!(scopeA in store.getState().organizationWorkspaces), "Un cambio de ajustes en el mismo alcance tampoco");
      // Cambiar de organización archiva el espacio que se deja y restaura el del regreso.
      store.getState().setSyncSettings(session("org-b"));
      assert.equal(store.getState().workspaceScope, scopeB);
      assert.ok(store.getState().organizationWorkspaces[scopeA].projects.some((p) => p.id === projectA));
      assert.ok(!(scopeB in store.getState().organizationWorkspaces));
      store.getState().createNewProject({ name: "Cliente B" });
      const projectB = store.getState().activeProjectId;
      store.getState().setSyncSettings(session("org-a"));
      assert.ok(store.getState().projects.some((p) => p.id === projectA), "Regresar restaura los proyectos de A");
      assert.ok(!store.getState().projects.some((p) => p.id === projectB));
      assert.equal(store.getState().activeProjectId, projectA);
      assert.ok(!(scopeA in store.getState().organizationWorkspaces), "Al volver, A deja de estar archivado");
      assert.ok(store.getState().organizationWorkspaces[scopeB].projects.some((p) => p.id === projectB));
      // Una carpeta privada de otro usuario del mismo alcance se conserva oculta (único motivo para archivar el activo).
      const privateFolder = store.getState().createFolder("Privada", "#10b981", "", false, "private")!;
      store.getState().setSyncSettings(session("org-a", "member"));
      assert.ok(!store.getState().folders.some((f) => f.id === privateFolder.id));
      store.getState().setSyncSettings(session("org-a", "owner"));
      assert.ok(store.getState().folders.some((f) => f.id === privateFolder.id), "La carpeta privada vuelve con su dueño");
      assert.ok(!(scopeA in store.getState().organizationWorkspaces), "Sin carpetas ocultas no queda archivo del activo");
      // Datos guardados por 2.8.2 (con el duplicado del espacio activo): al hidratar se descarta.
      const legacy = {
        ...store.getState(), organizationWorkspaces: { ...store.getState().organizationWorkspaces, [scopeA]: captureWorkspace(store.getState()) },
        syncSettings: { ...store.getState().syncSettings },
      } as SimulationStore;
      hydrateSimulationStore(legacy);
      assert.ok(!(scopeA in legacy.organizationWorkspaces), "El duplicado heredado se descarta al hidratar");
      assert.ok(legacy.organizationWorkspaces[scopeB], "Los archivos de otras organizaciones se conservan");
      assert.ok(legacy.projects.some((p) => p.id === projectA));
      // Si el archivo heredado guarda carpetas privadas de otro usuario, se conserva.
      const withHidden = {
        ...legacy,
        organizationWorkspaces: {
          ...legacy.organizationWorkspaces,
          [scopeA]: { ...captureWorkspace(legacy), folders: [{ id: "ajena", name: "Ajena", visibility: "private" as const, createdById: "member", createdAt: "2026-01-01" }] },
        },
      } as SimulationStore;
      hydrateSimulationStore(withHidden);
      assert.ok(withHidden.organizationWorkspaces[scopeA]?.folders.some((f) => f.id === "ajena"), "Las carpetas ocultas no se pierden");
    } finally {
      SyncService.getSessionIdentity = original;
    }
  }
  await run();
});

await section('AgentAccessShared', async () => {
  // Limiter: per key, window reset, and a full map evicts the oldest key instead of blocking everyone.
  let now = 0;
  const limiter = new FixedWindowLimiter(2, 1000, 3, () => now);
  assert.equal(limiter.take('a'), true);
  assert.equal(limiter.take('a'), true);
  assert.equal(limiter.take('a'), false);
  assert.equal(limiter.retryAfter('a'), 1);
  for (const key of ['x1', 'x2', 'x3', 'x4', 'x5']) limiter.take(key);
  assert.equal(limiter.size, 3, 'bounded');
  assert.equal(limiter.take('legit'), true, 'a flood of new keys never locks out a new legitimate key');
  now = 1000;
  assert.equal(limiter.take('a'), true, 'new window');
  const failures = new FixedWindowLimiter(2, 1000, 10, () => now);
  assert.equal(failures.exceeded('ip'), false);
  failures.take('ip');
  failures.take('ip');
  assert.equal(failures.exceeded('ip'), true, 'exceeded() counts nothing itself');
  const reserved = new FixedWindowLimiter(2, 1000, 10, () => now);
  assert.equal(reserved.take('ip'), true);
  reserved.refund('ip');
  assert.equal(reserved.take('ip'), true);
  assert.equal(reserved.take('ip'), true, 'a refunded attempt gives its place back');
  assert.equal(reserved.take('ip'), false);
  reserved.refund('unknown-key');
  assert.equal(reserved.size, 1, 'refunding a key without a window creates nothing');
  now = 2000;
  reserved.refund('ip');
  assert.equal(reserved.take('ip'), true, 'refunding an expired window changes nothing');
  // Client IP: only the socket by default; proxy headers only from configured trusted proxies.
  assert.equal(normalizeIp('::ffff:10.0.0.5'), '10.0.0.5');
  assert.equal(normalizeIp('[2001:db8::1]'), '2001:db8::1');
  assert.equal(normalizeIp('not-an-ip'), null);
  assert.equal(normalizeIp('1.2.3'), null);
  assert.ok(ipInRange('172.18.0.4', '172.18.0.0/16'));
  assert.ok(!ipInRange('172.19.0.4', '172.18.0.0/16'));
  assert.ok(ipInRange('2001:db8::5', '2001:db8::/32'));
  assert.ok(!ipInRange('10.0.0.1', '2001:db8::/32'));
  assert.ok(ipInRange('::ffff:127.0.0.1', '127.0.0.1'));
  assert.ok(ipInRange('::ffff:0102:0304', '::ffff:0102:0300/120'), 'IPv6 with hex groups');
  assert.throws(() => parseTrustedProxies('10.0.0.0/33'));
  assert.throws(() => parseTrustedProxies('caddy'));
  assert.deepEqual(parseTrustedProxies(' 172.18.0.0/16 , ::1 '), ['172.18.0.0/16', '::1']);
  assert.throws(() => parseClientIpHeader('x-real-ip'));
  const headers = (values: Record<string, string>) => (name: string) => values[name];
  const forged = headers({ 'cf-connecting-ip': '9.9.9.9', 'x-forwarded-for': '8.8.8.8' });
  assert.equal(resolveClientIp('203.0.113.7', forged, { trustedProxies: [] }), '203.0.113.7', 'no trusted proxy: headers ignored');
  assert.equal(resolveClientIp('203.0.113.7', forged, { trustedProxies: ['172.18.0.0/16'], header: 'cf-connecting-ip' }), '203.0.113.7', 'untrusted peer cannot spoof');
  assert.equal(resolveClientIp('172.18.0.3', forged, { trustedProxies: ['172.18.0.0/16'], header: 'cf-connecting-ip' }), '9.9.9.9');
  assert.equal(resolveClientIp('172.18.0.3', headers({ 'x-forwarded-for': '6.6.6.6, 5.5.5.5, 172.18.0.9' }), { trustedProxies: ['172.18.0.0/16'], header: 'x-forwarded-for' }), '5.5.5.5', 'right-most untrusted hop, a client-supplied prefix is ignored');
  assert.equal(resolveClientIp('172.18.0.3', headers({ 'cf-connecting-ip': 'garbage' }), { trustedProxies: ['172.18.0.0/16'], header: 'cf-connecting-ip' }), '172.18.0.3');
  assert.equal(resolveClientIp(undefined, forged, { trustedProxies: ['0.0.0.0/0'], header: 'cf-connecting-ip' }), 'unknown');
  assert.equal(socketAddress({ incoming: { socket: { remoteAddress: '::1' } } }), '::1');
  assert.equal(socketAddress(undefined), undefined);
  // Agent route allowlist and scopes.
  assert.equal(matchAgentRoute('GET', '/api/projects/p1')?.scope, 'read');
  assert.equal(matchAgentRoute('PUT', '/api/projects/p1/client-link')?.scope, 'write');
  assert.equal(matchAgentRoute('GET', '/api/auth/me'), undefined);
  assert.equal(matchAgentRoute('GET', '/api/projects//'), undefined);
  assert.equal(parseOAuthScope('solarsim:read solarsim:write'), 'write');
  assert.equal(parseOAuthScope('openid'), null);
  assert.equal(safeAgentLabel('claude<script>'), 'claudescript');
});

await section('AuthInvalidationLoop', async () => {
  async function runAuthInvalidationTests() {
    const serverUrl = 'https://auth-test.solarsim.invalid';
    const orgAId = 'org-electsun';
    const orgBId = 'org-competitor';
    const scopeA = featureScope(serverUrl, orgAId);
    const scopeB = featureScope(serverUrl, orgBId);
    const tokenA = 'token-org-a-initial';
    const userA = { id: 'usr-wilker', name: 'Wilker', email: 'wilker@electsun.invalid', role: 'ADMIN' as const, organizationId: orgAId, organizationName: 'Electsun SRL' };
    const userB = {
      id: 'usr-external', name: 'Consultor Externo', email: 'consultor@competitor.invalid', role: 'EDITOR' as const, organizationId: orgBId, organizationName: 'Competitor Solar',
    };
    // --- ESTADO SINTÉTICO COMPLETO PARA ORG A ---
    const projectAConfirmed: ProjectSimulation = {
      ...structuredClone(BENCHMARK_PROJECT), id: 'proj-a-confirmed', organizationId: orgAId, syncServerUrl: serverUrl, syncStatus: 'synced',
      client: { ...BENCHMARK_PROJECT.client, name: 'Proyecto Confirmado Org A', projectId: 'PA-01' }, folderId: 'folder-licitaciones',
    };
    const projectAPending: ProjectSimulation = {
      ...structuredClone(BENCHMARK_PROJECT), id: 'proj-a-pending', organizationId: orgAId, syncServerUrl: serverUrl, syncStatus: 'pending',
      client: { ...BENCHMARK_PROJECT.client, name: 'Borrador Abierto Org A', projectId: 'PA-02' },
    };
    const folderA: ProjectFolder = { id: 'folder-licitaciones', name: 'Licitaciones 2026', color: '#3b82f6', createdAt: '2026-03-01T00:00:00.000Z' };
    const snapshotA: ProjectSnapshot = {
      id: 'snap-1', projectId: 'proj-a-confirmed', versionNumber: 1, label: 'Versión Inicial', type: 'manual', authorName: 'Ing. Wilker', createdAt: '2026-03-01T12:00:00.000Z',
      systemCapacityKWp: 12.0, netInvestmentUSD: 10000, panelCount: 20, data: projectAConfirmed,
    };
    const conflictA: ProjectConflictInfo = {
      scope: scopeA, projectId: 'proj-a-confirmed', localVersion: 1, serverVersion: 2, localProject: projectAConfirmed,
      serverProject: { ...projectAConfirmed, client: { ...projectAConfirmed.client, name: 'Servidor Org A' } }, reason: 'modified_concurrently', lastModifiedByName: 'Admin Remoto',
      lastModifiedAt: '2026-03-02T00:00:00.000Z', diffs: [],
    };
    const projectDeletionCmd = { id: 'del-proj-old', scope: scopeA, queuedAt: '2026-03-02T00:00:00.000Z', project: { id: 'del-proj-old', client: { name: 'Por Borrar' } } };
    const customEquipmentA: SolarEquipmentItem = {
      id: 'eq-custom-panel-a', type: 'panel', brand: 'Electsun Custom', modelSeries: 'ESC-700W', displayName: 'Electsun Custom ESC-700W Bifacial', powerW: 700,
      organizationId: orgAId, createdAt: '2026-03-01T00:00:00.000Z', updatedAt: '2026-03-01T00:00:00.000Z',
      supplierPrices: [{ id: 'sp-1', supplierName: 'Distribuidor Solar', priceUSD: 110, updatedAt: '2026-03-01' }],
    };
    const equipmentDeletionCmd = { id: 'eq-del-old', scope: scopeA, queuedAt: '2026-03-02T00:00:00.000Z' };
    const equipmentConflictA = {
      scope: scopeA, id: 'eq-conflict-1', localItem: customEquipmentA, serverItem: { ...customEquipmentA, powerW: 710 }, reason: 'version_conflict' as const,
    };
    // --- ESTADO SINTÉTICO PARA ORG B (OTRO TENANT EN organizationWorkspaces) ---
    const projectB: ProjectSimulation = {
      ...structuredClone(BENCHMARK_PROJECT), id: 'proj-b-private', organizationId: orgBId, syncServerUrl: serverUrl, syncStatus: 'synced',
      client: { ...BENCHMARK_PROJECT.client, name: 'Proyecto Privado Org B', projectId: 'PB-01' },
    };
    const originalFetch = globalThis.fetch;
    try {
      useSimulationStore.setState({
        sessionGeneration: 10,
        workspaceScope: scopeA,
        syncSettings: { serverUrl, authToken: tokenA, currentUser: userA, autoSyncEnabled: true, lastSyncTimestamp: '2026-03-01T00:00:00.000Z' },
        projects: [projectAConfirmed, projectAPending],
        activeProjectId: projectAPending.id,
        folders: [folderA],
        snapshotsByProject: { 'proj-a-confirmed': [snapshotA] },
        projectConflicts: { [`${scopeA}|proj-a-confirmed`]: conflictA },
        projectDeletionQueue: [projectDeletionCmd as any],
        equipmentCatalog: [customEquipmentA],
        equipmentChanges: { 'eq-custom-panel-a': { id: 'eq-custom-panel-a', scope: scopeA, updatedAt: '2026-03-01' } as any },
        equipmentDeletionQueue: [equipmentDeletionCmd as any],
        equipmentConflicts: { 'eq-conflict-1': equipmentConflictA as any },
        deletedEquipmentIds: ['eq-deleted-1'],
        organizationWorkspaces: {
          [scopeB]: {
            projects: [projectB], activeProjectId: projectB.id, folders: [], folderChanges: {}, folderDeletionQueue: [], clients: [], clientChanges: {}, clientDeletionQueue: [],
            equipmentCatalog: [], deletedEquipmentIds: [], equipmentChanges: {}, equipmentDeletionQueue: [], equipmentConflicts: {}, snapshotsByProject: {},
            projectDeletionQueue: [], projectConflicts: {}, tariffMatrix: {} as any, defaultSimulationSettings: {} as any, defaultDocumentCustomization: {} as any,
            documentTemplatesByCompany: {}, companies: [], activeCompanyId: '', localUserProfile: {} as any,
          },
        },
        isSyncing: false,
        syncFeedbackMessage: null,
      });
      const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
      const s = () => useSimulationStore.getState();
      const genBefore = s().sessionGeneration;
      const durable = ['projects', 'folders', 'snapshotsByProject', 'projectConflicts', 'equipmentCatalog', 'organizationWorkspaces'] as const;
      const before = Object.fromEntries(durable.map((key) => [key, JSON.stringify(s()[key])]));
      // Simular que el servidor responde 401 definitivo (secreto rotado en API)
      globalThis.fetch = async (input: RequestInfo | URL): Promise<Response> => {
        const url = String(input);
        if (url.includes('/api/auth/refresh')) return reply({ error: 'Token inválido o firma rechazada' }, 401);
        if (url.includes('/api/sync/pull')) return reply({ error: 'No autorizado' }, 401);
        return reply({ status: 'ok' });
      };
      // Disparar sincronización: debe detectar 401, intentar refresh, recibir 401 y disparar invalidación
      assert.equal((await s().syncProjectsWithServer(true)).success, false);
      const stateAfter = s();
      // 1. Token invalidado y generación incrementada
      assert.equal(stateAfter.syncSettings.authToken, null, 'authToken debe quedar en null');
      assert.ok(stateAfter.sessionGeneration > genBefore, 'sessionGeneration DEBE incrementarse');
      assert.equal(stateAfter.isSyncing, false, 'isSyncing debe ser false');
      assert.ok(stateAfter.syncFeedbackMessage?.includes('expiró'), 'Feedback debe advertir expiración');
      // 2. Identidad recordada preservada (no borrada para permitir reconexión)
      assert.equal(stateAfter.syncSettings.currentUser?.id, userA.id, 'currentUser recordado debe preservarse');
      assert.equal(stateAfter.syncSettings.currentUser?.organizationId, orgAId);
      // 3. Workspace scope NO cambia destructivamente a local
      assert.equal(stateAfter.workspaceScope, scopeA, 'workspaceScope debe preservarse en el tenant actual');
      // 4. Preservación del 100% de los datos durables (proyectos, carpetas, snapshots, conflictos, catálogo con ofertas, workspaces de otras orgs)
      for (const key of durable) assert.equal(JSON.stringify(stateAfter[key]), before[key], `${key} debe quedar 100% idéntico`);
      assert.equal(stateAfter.activeProjectId, projectAPending.id, 'El borrador actualmente activo debe seguir seleccionado');
      // 5. Verificación de serialización y rehidratación (simulando guardado y reinicio)
      const parsed = JSON.parse(JSON.stringify({
        workspaceScope: stateAfter.workspaceScope, projects: stateAfter.projects, folders: stateAfter.folders, equipmentCatalog: stateAfter.equipmentCatalog,
        organizationWorkspaces: stateAfter.organizationWorkspaces,
      }));
      assert.equal(parsed.projects.length, 2);
      assert.equal(parsed.folders.length, 1);
      assert.equal(parsed.organizationWorkspaces[scopeB].projects[0].id, 'proj-b-private');
      // El usuario estaba en Sesión A (token rezagado) y cambia a Sesión B: un 401 tardío con el token de A NO invalida Sesión B.
      const tokenB = 'token-org-b-fresh';
      useSimulationStore.setState({ syncSettings: { serverUrl, authToken: tokenB, currentUser: userB, autoSyncEnabled: true, lastSyncTimestamp: null } });
      let staleRefreshTriggered = false;
      globalThis.fetch = async (input: RequestInfo | URL): Promise<Response> => {
        if (String(input).includes('/api/auth/refresh')) { staleRefreshTriggered = true; return reply({ error: 'Stale token rejected' }, 401); }
        return reply({ error: '401 on old token' }, 401);
      };
      const staleResponse = await fetchWithSessionRetry(`${serverUrl}/api/sync/pull`, { headers: { Authorization: 'Bearer token-stale-A-in-flight' } });
      assert.equal(staleResponse.status, 401);
      assert.equal(staleRefreshTriggered, true);
      assert.equal(s().syncSettings.authToken, tokenB, '401 de sesión A NO debe invalidar sesión B');
      assert.equal(s().syncSettings.currentUser?.id, userB.id);
      // Múltiples solicitudes simultáneas con 401 deben compartir una única llamada a /api/auth/refresh
      let refreshCalls = 0;
      const concurrentToken = 'token-concurrency-test';
      globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        if (String(input).includes('/api/auth/refresh')) { refreshCalls++; await new Promise((r) => setTimeout(r, 50)); return reply({ success: true, token: 'renewed-token-shared-123' }); }
        if (new Headers(init?.headers).get('Authorization') === `Bearer ${concurrentToken}`) return reply({ error: 'Token expired' }, 401);
        return reply({ success: true, data: 'ok' }); // peticiones con token renovado
      };
      const concurrent = await Promise.all(['/api/sync/pull', '/api/equipment', '/api/users', '/api/organization/features'].map((path) => fetchWithSessionRetry(`${serverUrl}${path}`, { headers: { Authorization: `Bearer ${concurrentToken}` } })));
      assert.equal(refreshCalls, 1, 'Debe haber exactamente 1 llamada a refresh compartida entre todas las solicitudes');
      for (const response of concurrent) assert.equal(response.status, 200);
      // HTTP 500 y fallo de red (TypeError) no remueven el authToken
      const resilientToken = 'resilient-token-5xx';
      useSimulationStore.setState({ syncSettings: { serverUrl, authToken: resilientToken, currentUser: userA, autoSyncEnabled: true, lastSyncTimestamp: null } });
      globalThis.fetch = async (input: RequestInfo | URL): Promise<Response> => String(input).includes('/api/sync/pull') ? new Response(JSON.stringify({ error: 'Internal Server Error' }), { status: 500 }) : new Response(JSON.stringify({ ok: true }), { status: 200 });
      assert.equal((await s().syncProjectsWithServer(true)).success, false);
      assert.equal(s().syncSettings.authToken, resilientToken, 'HTTP 500 no debe remover authToken');
      globalThis.fetch = async () => { throw new TypeError('Network connection reset'); };
      assert.equal((await s().syncProjectsWithServer(true)).success, false);
      assert.equal(s().syncSettings.authToken, resilientToken, 'TypeError de red no debe remover authToken');
      // El usuario se loguea en Org A y luego como Consultor de Org B
      const loginServer = (token: string, user: typeof userA | typeof userB) => async (input: RequestInfo | URL): Promise<Response> => {
        const url = String(input);
        if (url.includes('/api/auth/login')) return reply({ success: true, token, user });
        if (url.includes('/api/organization/features')) return reply({ settings: { selfConsumptionProjection: false }, version: 1 });
        if (url.includes('/api/sync/pull')) return reply({ success: true, projects: [], serverTimestamp: '2026-03-02T12:00:00Z' });
        if (url.includes('/api/equipment')) return reply({ success: true, items: [] });
        return reply({ status: 'ok' });
      };
      globalThis.fetch = loginServer('new-valid-token-org-a', userA);
      assert.equal((await s().loginUser('wilker@electsun.invalid', 'valid-password')).success, true);
      assert.equal(s().syncSettings.authToken, 'new-valid-token-org-a');
      assert.equal(s().workspaceScope, scopeA);
      assert.equal(s().projects.some((p) => p.id === 'proj-a-confirmed'), true);
      globalThis.fetch = loginServer('new-valid-token-org-b', userB);
      assert.equal((await s().loginUser('consultor@competitor.invalid', 'valid-password')).success, true);
      assert.equal(s().syncSettings.authToken, 'new-valid-token-org-b');
      assert.equal(s().workspaceScope, scopeB, 'El workspace debe haber cambiado a Org B');
      // En Org B NO se muestran los proyectos ni datos privados de Org A
      assert.equal(s().projects.some((p) => p.id === 'proj-a-confirmed'), false, 'Proyectos de Org A no deben ser visibles en el workspace de Org B');
      assert.equal(s().projects.some((p) => p.id === 'proj-b-private'), true, 'Proyectos de Org B deben estar presentes en su propio workspace');
    } finally {
      globalThis.fetch = originalFetch;
    }
  }
  await runAuthInvalidationTests();
});

await section('AuthTransportBoundaries', async () => {
  const serverUrl = 'https://auth-boundaries.example.invalid';
  const user = { id: 'qa-user', name: 'QA', email: 'qa@example.invalid', organizationId: 'qa-org', role: 'ADMIN' as const };
  const originalFetch = globalThis.fetch;
  const originalLogin = SyncService.login;
  const originalState = useSimulationStore.getState();
  const reset = (token: string) => useSimulationStore.setState({
    syncSettings: { serverUrl, authToken: token, currentUser: user, autoSyncEnabled: false, lastSyncTimestamp: null }, workspaceScope: featureScope(serverUrl, user.organizationId),
    loadOrganizationFeaturePolicy: async () => undefined, loadOrganizationAiKey: async () => undefined,
    syncOrganizationCompanyProfile: async () => ({ success: true, message: "QA profile only" }), syncProjectsWithServer: async () => ({ success: true, message: 'QA only' }),
  });
  try {
    for (const scenario of ['network', '500', 'malformed', 'refresh-outage'] as const) {
      reset(`transient-${scenario}`);
      let calls = 0;
      globalThis.fetch = async () => {
        calls++;
        if (scenario === 'network') throw new TypeError('Synthetic network outage');
        if (scenario === '500') return reply(500, {});
        if (scenario === 'malformed') return reply(200, { success: true, user: {} });
        return reply(calls === 1 ? 401 : 503, {});
      };
      const before = useSimulationStore.getState();
      const result = await before.validateSession();
      assert.equal(result.valid, false);
      const after = useSimulationStore.getState();
      assert.equal(after.syncSettings.authToken, before.syncSettings.authToken, scenario);
      assert.equal(after.workspaceScope, before.workspaceScope);
      assert.equal(after.sessionGeneration, before.sessionGeneration);
      assert.equal(calls, scenario === 'refresh-outage' ? 2 : 1);
    }
    reset('valid-lector');
    globalThis.fetch = async () => reply(200, { success: true, user: { ...user, role: 'LECTOR' } });
    assert.equal((await useSimulationStore.getState().validateSession()).valid, true);
    // These distinct strings collided in the former FNV32 registry.
    const first = 'synthetic.jwt.19t9wk2.ba1ufd.1uo2yhg.1ulugdf.ly6ova.';
    const second = 'synthetic.jwt.ik6f4r.1had2ny.9d5f5x.1k5pr4w.ad81a7.';
    await markTokenInvalid(serverUrl, first);
    let calls = 0;
    globalThis.fetch = async () => { calls++; return reply(200, { success: true }); };
    assert.equal((await fetchWithSessionRetry(`${serverUrl}/api/sync/pull`, { headers: { Authorization: `Bearer ${second}` } })).status, 200);
    assert.equal(calls, 1);
    assert.equal((await fetchWithSessionRetry(`${serverUrl}/api/sync/pull`, { headers: { Authorization: `Bearer ${first}` } })).status, 401);
    assert.equal(calls, 1);
    await clearInvalidToken(serverUrl, first);
    reset('before-login');
    let resolveLogin!: (value: Awaited<ReturnType<typeof SyncService.login>>) => void;
    SyncService.login = async () => new Promise(resolve => { resolveLogin = resolve; });
    const login = useSimulationStore.getState().loginUser(user.email, 'literal password ');
    notifySessionInvalidated({ serverUrl, token: 'before-login' });
    resolveLogin({ success: true, token: 'after-login', user });
    assert.equal((await login).success, true, 'Previous token rejection must not cancel a newer login');
    assert.equal(useSimulationStore.getState().syncSettings.authToken, 'after-login');
    reset('retry-start');
    calls = 0;
    let invalidations = 0;
    const unsubscribe = registerSessionInvalidatedListener(origin => {
      if (origin.token === 'retry-renewed') invalidations++;
    });
    globalThis.fetch = async () => {
      calls++;
      return calls === 2 ? reply(200, { success: true, token: 'retry-renewed' }) : reply(401, {});
    };
    assert.equal((await fetchWithSessionRetry(`${serverUrl}/api/auth/me`, { headers: { Authorization: 'Bearer retry-start' } })).status, 401);
    assert.equal(calls, 3);
    assert.equal(invalidations, 1);
    assert.equal(useSimulationStore.getState().syncSettings.authToken, null);
    await fetchWithSessionRetry(`${serverUrl}/api/auth/me`, { headers: { Authorization: 'Bearer retry-renewed' } });
    assert.equal(calls, 3, 'Terminal token rejection must stop future refresh loops');
    unsubscribe();
  } finally {
    globalThis.fetch = originalFetch;
    SyncService.login = originalLogin;
    useSimulationStore.setState(originalState, true);
  }
});

await section('CloudAccess', async () => {
  const serverUrl = 'https://cloud-access.solarsim.invalid';
  const user: UserProfile = { id: 'usr-1', name: 'Jefe', email: 'jefe@empresa.invalid', role: 'ADMIN', organizationId: 'org-1', organizationName: 'Empresa' } as UserProfile;
  const reader: UserProfile = { ...user, id: 'usr-2', role: 'LECTOR' } as UserProfile;
  const settings = (patch: Partial<SyncSettings>): SyncSettings => ({ serverUrl, autoSyncEnabled: true, lastSyncTimestamp: null, authToken: null, currentUser: null, ...patch });
  // --- Estado de la sesión (derivado de lo persistido) ---
  assert.equal(sessionStatus(settings({})), 'signed_out');
  assert.equal(sessionStatus(settings({ currentUser: user })), 'reauth_required', 'usuario recordado sin token = la sesión expiró');
  assert.equal(sessionStatus(settings({ currentUser: user, authToken: 't' })), 'active');
  // --- Motivo tipado de cada restricción, en orden de prioridad ---
  const signedOut = cloudAccess(settings({}));
  assert.equal(signedOut.ok, false);
  assert.equal(!signedOut.ok && signedOut.reason, 'signed_out');
  const expired = cloudAccess(settings({ currentUser: user }), { online: false, outdated: true });
  assert.equal(!expired.ok && expired.reason, 'reauth_required', 'la sesión expirada se explica antes que la conexión');
  const outdated = cloudAccess(settings({ currentUser: user, authToken: 't' }), { outdated: true, online: false });
  assert.equal(!outdated.ok && outdated.reason, 'client_outdated');
  const offline = cloudAccess(settings({ currentUser: user, authToken: 't' }), { online: false });
  assert.equal(!offline.ok && offline.reason, 'offline');
  const readOnly = cloudAccess(settings({ currentUser: reader, authToken: 't' }), { write: true });
  assert.equal(!readOnly.ok && readOnly.reason, 'read_only');
  assert.equal(cloudAccess(settings({ currentUser: reader, authToken: 't' })).ok, true, 'LECTOR puede leer');
  const allowed = cloudAccess(settings({ currentUser: user, authToken: 't' }), { write: true, online: true });
  assert.ok(allowed.ok && allowed.token === 't' && allowed.user.id === user.id && allowed.serverUrl === serverUrl);
  // --- Textos: causa y qué hacer, sin errores genéricos ---
  for (const reason of ['signed_out', 'reauth_required', 'client_outdated', 'offline', 'read_only'] as const) {
    const text = restrictionText(reason, 'compartir la propuesta');
    assert.ok(text.title.length > 0 && text.detail.length > 0, reason);
    assert.ok(!/error/i.test(text.title), `${reason}: el título no habla de «error»`);
  }
  assert.match(restrictionText('reauth_required').title, /sesión expiró/i);
  assert.match(restrictionText('reauth_required', 'compartir la propuesta').message, /compartir la propuesta/);
  assert.match(restrictionText('reauth_required').detail, /local/i, 'aclara que el trabajo local se conserva');
  assert.equal(restrictionText('reauth_required').action, 'sign_in');
  assert.equal(restrictionText('signed_out').action, 'sign_in');
  assert.equal(restrictionText('client_outdated').action, 'update');
  assert.equal(!expired.ok && expired.message, restrictionText('reauth_required').message);
  // --- El asistente no confunde sesión expirada con rol de solo lectura ---
  assert.match(readOnlyMessage(settings({ currentUser: user })), /sesión expiró/i);
  assert.equal(readOnlyMessage(settings({ currentUser: reader, authToken: 't' })), 'Tu cuenta solo puede consultar.');
  // --- Fallos de red en español, nunca «Failed to fetch» ---
  assert.match(networkErrorMessage(new TypeError('Failed to fetch'), 'x'), /conexión/i);
  assert.match(networkErrorMessage(Object.assign(new Error('signal timed out'), { name: 'TimeoutError' }), 'x'), /tard/i);
  assert.match(networkErrorMessage(Object.assign(new Error('aborted'), { name: 'AbortError' }), 'x'), /tard/i);
  assert.equal(networkErrorMessage(new Error('El servidor dijo algo concreto'), 'x'), 'El servidor dijo algo concreto');
  assert.equal(networkErrorMessage(null, 'Mensaje de respaldo'), 'Mensaje de respaldo');
  const badUrl = "Failed to execute 'fetch' on 'Window': Failed to parse URL from htp:/mal";
  assert.equal(networkErrorMessage(new TypeError(badUrl), 'x'), badUrl, 'una URL mal escrita no se disfraza de «sin conexión»');
  assert.match(networkErrorMessage(new TypeError('fetch failed'), 'x'), /conexión/i);
  assert.match(networkErrorMessage(new TypeError('Load failed'), 'x'), /conexión/i);
  assert.doesNotMatch(networkErrorMessage(new TypeError('NetworkError when attempting to fetch resource.'), 'x'), /NetworkError/);
  // --- Apertura automática del diálogo: una vez por sesión expirada ---
  const key = reauthKey(settings({ currentUser: user }));
  assert.equal(shouldAutoOpenReauth('reauth_required', key, null), true);
  assert.equal(shouldAutoOpenReauth('reauth_required', key, key), false, 'descartado para esta sesión: no reaparece');
  assert.equal(shouldAutoOpenReauth('active', key, null), false);
  assert.equal(shouldAutoOpenReauth('signed_out', key, null), false);
  async function storeSuite() {
    const store = useSimulationStore;
    const token = 'token-expira';
    store.setState({ syncSettings: settings({ currentUser: user, authToken: token, autoSyncEnabled: false }) });
    assert.equal(store.getState().reauthPrompt.open, false);
    // Invalidación definitiva: estado global de reauth y diálogo abierto.
    notifySessionInvalidated({ serverUrl, token });
    assert.equal(sessionStatus(store.getState().syncSettings), 'reauth_required');
    assert.equal(store.getState().syncSettings.currentUser?.id, user.id, 'se recuerda la cuenta para reanudar');
    assert.equal(store.getState().reauthPrompt.open, true);
    // «Continuar sin conexión»: se cierra y no vuelve en bucle.
    store.getState().dismissReauthPrompt();
    assert.equal(store.getState().reauthPrompt.open, false);
    notifySessionInvalidated({ serverUrl, token });
    store.getState().ensureReauthPrompt();
    store.getState().ensureReauthPrompt();
    assert.equal(store.getState().reauthPrompt.open, false, 'ni invalidaciones repetidas ni el arranque reabren el diálogo descartado');
    // El indicador lo reabre a petición.
    store.getState().requestSignIn();
    assert.equal(store.getState().reauthPrompt.open, true);
    store.getState().dismissReauthPrompt();
    // Acciones bloqueadas: motivo tipado, sin red.
    globalThis.fetch = async () => { throw new Error('no debe salir a la red'); };
    const sync = await store.getState().syncProjectsWithServer(false);
    assert.equal(sync.success, false);
    assert.equal(sync.reason, 'reauth_required');
    assert.match(sync.message, /sesión expiró/i);
    // Reanudar: sesión activa, diálogo cerrado y el descarte se olvida.
    globalThis.fetch = async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/auth/login')) return Response.json({ success: true, token: 'token-nuevo', user });
      if (url.includes('/api/sync/pull')) return Response.json({ success: true, projects: [], serverTimestamp: '2026-11-30T00:00:00Z' });
      if (url.includes('/api/organization/features')) return Response.json({ settings: {}, version: 1 });
      return Response.json({ success: true, items: [], clients: [], folders: [], quotations: [] });
    };
    store.getState().requestSignIn();
    const login = await store.getState().loginUser(user.email, 'clave');
    assert.equal(login.success, true);
    assert.equal(sessionStatus(store.getState().syncSettings), 'active');
    assert.equal(store.getState().reauthPrompt.open, false);
    assert.equal(store.getState().reauthPrompt.dismissedKey, null);
    // Una nueva expiración tras reanudar sí avisa otra vez.
    notifySessionInvalidated({ serverUrl, token: 'token-nuevo' });
    assert.equal(store.getState().reauthPrompt.open, true);
    // Cerrar sesión: sin cuenta, sin diálogo; «Iniciar sesión» lleva a Ajustes › Cuenta.
    store.getState().logoutUser();
    assert.equal(sessionStatus(store.getState().syncSettings), 'signed_out');
    assert.equal(store.getState().reauthPrompt.open, false);
    const signedOutSync = await store.getState().syncProjectsWithServer(false);
    assert.equal(signedOutSync.reason, 'signed_out');
    store.getState().requestSignIn();
    assert.equal(store.getState().reauthPrompt.open, false);
    assert.equal(store.getState().isSettingsModalOpen, true);
    // Cliente desactualizado: motivo propio.
    store.setState({ syncSettings: settings({ currentUser: user, authToken: 't2', autoSyncEnabled: false }) });
    reportClientOutdated(serverUrl, '9.0.0');
    const outdatedSync = await store.getState().syncProjectsWithServer(false);
    assert.equal(outdatedSync.reason, 'client_outdated');
    assert.match(outdatedSync.message, /9\.0\.0/, 'nombra la versión mínima que exige el servidor');
    resetClientOutdated();
  }
  await storeSuite();
});

await section('ClientVersion', async () => {
  assert.equal(CLIENT_HEADER, 'X-SolarSim-Client');
  assert.equal(CLIENT_OUTDATED, 'client_outdated');
  assert.equal(DEFAULT_MIN_CLIENT_VERSION, '2.7.1');
  assert.equal(formatClientHeader('desktop', '2.7.1'), 'desktop/2.7.1');
  // Formato del encabezado: nombre/versión, nada más.
  assert.deepEqual(parseClientHeader('desktop/2.7.1'), { name: 'desktop', version: '2.7.1' });
  assert.deepEqual(parseClientHeader('  share-viewer/2.8.0-beta.1+build.5 '), { name: 'share-viewer', version: '2.8.0-beta.1+build.5' });
  const malformed = [undefined, null, '', 'desktop', '/2.7.1', 'desktop/', 'desktop/2.7', 'desktop/v2.7.1', 'desktop/2.7.1/extra', 'desk top/2.7.1', 'desktop/02.7.1', 'desktop/2.7.1-', 'desktop/2.7.1-01', 'a'.repeat(200) + '/2.7.1'];
  for (const bad of malformed) assert.equal(parseClientHeader(bad as string | null | undefined), null, String(bad));
  // Comparación semver (precedencia de SemVer 2.0.0).
  const order = ['1.0.0-alpha', '1.0.0-alpha.1', '1.0.0-alpha.beta', '1.0.0-beta', '1.0.0-beta.2', '1.0.0-beta.11', '1.0.0-rc.1', '1.0.0', '2.7.0', '2.7.1-beta.1', '2.7.1', '2.7.2', '2.10.0', '10.0.0'];
  for (let i = 0; i < order.length; i++) for (let j = 0; j < order.length; j++) {
    assert.equal(Math.sign(compareSemver(order[i], order[j])!), Math.sign(i - j), `${order[i]} vs ${order[j]}`);
  }
  assert.equal(compareSemver('2.7.1+a', '2.7.1+b'), 0, 'los metadatos de compilación no cuentan');
  assert.equal(compareSemver('999999999999999999999.0.0', '2.7.1')! > 0, true, 'sin desbordar enteros');
  assert.equal(compareSemver('2.7', '2.7.1'), null);
  assert.equal(compareSemver('x', '2.7.1'), null);
  // Cliente obsoleto: sin encabezado, versión menor, malformado o prelanzamiento del mínimo.
  assert.equal(isClientOutdated(undefined, '2.7.1'), true, 'sin encabezado');
  assert.equal(isClientOutdated(null, '2.7.1'), true);
  assert.equal(isClientOutdated('desktop/2.7.0', '2.7.1'), true, 'anterior');
  assert.equal(isClientOutdated('desktop/2.6.0', '2.7.1'), true);
  assert.equal(isClientOutdated('desktop/2.7.1', '2.7.1'), false, 'igual');
  assert.equal(isClientOutdated('desktop/2.7.2', '2.7.1'), false, 'posterior');
  assert.equal(isClientOutdated('mcp/2.10.0', '2.7.1'), false, 'comparación numérica, no de texto');
  assert.equal(isClientOutdated('desktop/2.7.1-beta.1', '2.7.1'), true, 'un prelanzamiento es anterior a su versión final');
  assert.equal(isClientOutdated('desktop/2.8.0-beta.1', '2.7.1'), false);
  assert.equal(isClientOutdated('desktop/latest', '2.7.1'), true, 'malformado');
  assert.equal(isClientOutdated('2.7.1', '2.7.1'), true, 'sin nombre');
  assert.equal(isClientOutdated('desktop/2.7.1', 'no-es-semver'), true, 'un mínimo inválido nunca deja pasar a nadie');
  assert.deepEqual(['2.7.1', '0.0.0', '10.20.30'].map(isStableSemver), [true, true, true]);
  assert.deepEqual(['2.7.1-beta.1', '2.7.1+build', '2.7', 'v2.7.1', ''].map(isStableSemver), [false, false, false, false, false], 'el mínimo configurado es major.minor.patch');
  assert.deepEqual(clientOutdatedBody('2.7.1'), {
    error: 'client_outdated', minVersion: '2.7.1', message: 'Actualiza SolarSim a la versión 2.7.1 o superior para seguir sincronizando.',
  });
  // Rutas abiertas: salud, inicio de sesión, renovación, identidad de sesión y preflight CORS.
  for (const path of ['/api/health', '/api/auth/login', '/api/auth/refresh', '/api/auth/me']) assert.equal(isClientGateOpen('GET', path), true, path);
  assert.equal(isClientGateOpen('OPTIONS', '/api/sync/push'), true);
  for (const path of ['/api/sync/pull', '/api/sync/push', '/api/projects/x', '/api/auth/register', '/api/auth/share-authorization', '/api/auth/me/extra', '/api/health/', '/api/clients', '/api/equipment', '/api/users']) assert.equal(isClientGateOpen('POST', path), false, path);
});

await section('ClientVersionGate', async () => {
  const serverUrl = 'https://gate.example.invalid';
  const workerUrl = 'https://worker.example.invalid';
  const original = { fetch: globalThis.fetch };
  const initial = useSimulationStore.getState();
  const outdated = () => reply(426, { error: 'client_outdated', minVersion: '9.9.9', message: 'Actualiza SolarSim a la versión 9.9.9 o superior para seguir sincronizando.' });
  const headerOf = (init: RequestInit | undefined) => new Headers(init?.headers).get('X-SolarSim-Client');
  try {
    // El encabezado sale de package.json: desktop/<versión>.
    assert.equal(CLIENT_VERSION, pkg.version);
    assert.equal(CLIENT_IDENTITY_VALUE, `desktop/${pkg.version}`);
    // Toda solicitud a la API lleva la identidad del cliente, incluidas las de sesión y la reintentada tras renovar.
    const seen: { url: string; client: string | null }[] = [];
    globalThis.fetch = async (url, init) => { seen.push({ url: String(url), client: headerOf(init) }); return reply(200, { success: true }); };
    await fetchWithSessionRetry(`${serverUrl}/api/sync/pull`, { method: 'POST', headers: { Authorization: 'Bearer a' } });
    await fetchWithSessionRetry(`${serverUrl}/api/health`);
    assert.deepEqual(seen.map(s => s.client), [CLIENT_IDENTITY_VALUE, CLIENT_IDENTITY_VALUE]);
    seen.length = 0;
    let calls = 0;
    globalThis.fetch = async (url, init) => {
      seen.push({ url: String(url), client: headerOf(init) });
      return ++calls === 2 ? reply(200, { success: true, token: 'renewed' }) : calls === 1 ? reply(401, {}) : reply(200, { success: true });
    };
    assert.equal((await fetchWithSessionRetry(`${serverUrl}/api/sync/pull`, { headers: { Authorization: 'Bearer old' } })).status, 200);
    assert.equal(seen.length, 3);
    assert.ok(seen.every(s => s.client === CLIENT_IDENTITY_VALUE), 'solicitud, renovación y reintento');
    // Las solicitudes al Worker (otro origen que la API de sesión) no llevan el encabezado ni se bloquean.
    seen.length = 0;
    await fetchWithSessionRetry(`${workerUrl}/api/share/history`, { headers: { Authorization: 'Bearer a' } }, serverUrl);
    assert.equal(seen[0].client, null);
    // Un 426 client_outdated deja el aviso, conserva el mensaje en español y detiene los reintentos de datos.
    resetClientOutdated();
    let notified = 0;
    const unsubscribe = subscribeClientOutdated(() => notified++);
    calls = 0;
    globalThis.fetch = async () => { calls++; return outdated(); };
    const first = await fetchWithSessionRetry(`${serverUrl}/api/sync/pull`, { method: 'POST', headers: { Authorization: 'Bearer a' } });
    assert.equal(first.status, 426);
    const firstBody = await first.json();
    assert.equal(firstBody.success, false);
    assert.equal(firstBody.error, 'Actualiza SolarSim a la versión 9.9.9 o superior para seguir sincronizando.');
    assert.equal(firstBody.minVersion, '9.9.9');
    assert.deepEqual(getClientOutdated(), { serverUrl, minVersion: '9.9.9' });
    assert.equal(notified, 1);
    assert.equal(isServerBlocked(serverUrl), true);
    assert.equal(calls, 1);
    for (const path of ['/api/sync/pull', '/api/sync/push', '/api/folders', '/api/clients', '/api/equipment']) {
      const blocked = await fetchWithSessionRetry(`${serverUrl}${path}`, { method: 'POST', headers: { Authorization: 'Bearer a' } });
      assert.equal(blocked.status, 426, path);
      assert.equal((await blocked.json()).minVersion, '9.9.9');
    }
    assert.equal(calls, 1, 'tras el 426 no se vuelve a llamar a la red para datos');
    // Sesión y salud siguen abiertas; otro servidor y el Worker no se bloquean.
    globalThis.fetch = async () => { calls++; return reply(200, { success: true, status: 'ok' }); };
    for (const path of ['/api/health', '/api/auth/me', '/api/auth/login', '/api/auth/refresh']) assert.equal((await fetchWithSessionRetry(`${serverUrl}${path}`, { method: 'POST', headers: { Authorization: 'Bearer a' } })).status, 200, path);
    assert.equal((await fetchWithSessionRetry('https://otro.example.invalid/api/sync/pull', { headers: { Authorization: 'Bearer a' } })).status, 200);
    assert.equal((await fetchWithSessionRetry(`${workerUrl}/api/share/history`, { headers: { Authorization: 'Bearer a' } }, serverUrl)).status, 200);
    assert.equal(calls, 7);
    // Un 426 que no es de versión (proxy) no activa el aviso.
    resetClientOutdated();
    globalThis.fetch = async () => reply(426, { error: 'otra cosa' });
    assert.equal((await fetchWithSessionRetry(`${serverUrl}/api/sync/pull`, { headers: { Authorization: 'Bearer a' } })).status, 426);
    assert.equal(getClientOutdated(), null);
    unsubscribe();
    // El servicio informa el mensaje de actualización y no el código técnico.
    resetClientOutdated();
    globalThis.fetch = async () => outdated();
    const pull = await SyncService.pullProjects(serverUrl, 'token');
    assert.equal(pull.success, false);
    assert.match(pull.error ?? '', /^Actualiza SolarSim a la versión 9\.9\.9/);
    // De punta a punta: la sincronización falla una vez, no vuelve a salir a la red y el trabajo local sigue pendiente.
    resetClientOutdated();
    const user = { id: 'qa-editor', name: 'QA', email: 'qa@example.invalid', role: 'EDITOR' as const, organizationId: 'qa-org' };
    const pending = { ...structuredClone(BENCHMARK_PROJECT), id: 'qa-pending', organizationId: user.organizationId, syncServerUrl: serverUrl, version: 1, baseVersion: 1, syncStatus: 'pending' as const };
    useSimulationStore.setState({
      syncSettings: { serverUrl, currentUser: user, authToken: 'synthetic', autoSyncEnabled: true, lastSyncTimestamp: null },
      projects: [pending], folders: [], folderChanges: {}, folderDeletionQueue: [], clients: [], clientChanges: {}, clientDeletionQueue: [], projectDeletionQueue: [], projectConflicts: {}, isSyncing: false,
    });
    calls = 0;
    globalThis.fetch = async () => { calls++; return outdated(); };
    const store = useSimulationStore.getState();
    const result = await store.syncProjectsWithServer(true);
    assert.equal(result.success, false);
    assert.equal(getClientOutdated()?.minVersion, '9.9.9');
    const afterFirst = calls;
    assert.ok(afterFirst >= 1 && afterFirst <= 3, `se detiene en la primera respuesta 426 (${afterFirst} llamadas)`);
    for (let attempt = 0; attempt < 3; attempt++) assert.equal((await store.syncProjectsWithServer(true)).success, false);
    assert.equal(calls, afterFirst, 'los reintentos posteriores no tocan la red');
    assert.equal(useSimulationStore.getState().projects.find(project => project.id === 'qa-pending')?.syncStatus, 'pending', 'el trabajo local sigue pendiente y guardado');
    assert.equal(useSimulationStore.getState().isSyncing, false);
    // Aviso fijo: mensaje, versión mínima y botón del actualizador.
    const notice = renderToStaticMarkup(React.createElement(ClientOutdatedNoticeView, { minVersion: '9.9.9', onUpdate: () => {} }));
    assert.match(notice, /Actualiza SolarSim para seguir sincronizando/);
    assert.match(notice, /9\.9\.9/);
    assert.match(notice, /role="alert"/);
    assert.match(notice, /Buscar actualización/);
    assert.match(notice, /se guarda en este equipo/);
    // Flota sobre el contenido: fondo opaco en los dos temas (el texto de las tarjetas no se lee a través).
    for (const web of [false, true]) {
      const card = renderToStaticMarkup(React.createElement(ClientOutdatedNoticeView, { minVersion: '9.9.9', onUpdate: () => {}, web })).match(/role="alert" class="([^"]*)"/)![1].split(' ');
      for (const prefix of ['bg-', 'dark:bg-']) assert.ok(card.some((name) => name.startsWith(prefix) && !name.includes('/')), `${prefix} opaco`);
    }
    assert.doesNotMatch(renderToStaticMarkup(React.createElement(ClientOutdatedNoticeView, { minVersion: null, onUpdate: () => {} })), /undefined|null/);
  } finally {
    resetClientOutdated();
    globalThis.fetch = original.fetch;
    useSimulationStore.setState(initial, true);
  }
});

await section('LegacyServerUrl', async () => {
  /** URL del servidor tras hidratar un estado guardado con `serverUrl`. */
  function hydratedServerUrl(serverUrl: string | undefined): string | undefined {
    const base = serializeSimulationStore({ ...useSimulationStore.getState(), projects: [] });
    const durable = JSON.parse(JSON.stringify({ ...base, syncSettings: { ...base.syncSettings, serverUrl } }));
    hydrateSimulationStore(durable);
    return durable.syncSettings.serverUrl;
  }
  const OFFICIAL = 'https://solarsim.electsun.net';
  // La huella es FNV-1a de 32 bits (vectores conocidos), así que la URL retirada se reconoce sin escribirla.
  assert.equal(serverUrlFingerprint(''), '811c9dc5');
  assert.equal(serverUrlFingerprint('a'), 'e40c292c');
  assert.equal(serverUrlFingerprint('foobar'), 'bf9cf968');
  // El dominio anterior y la URL vacía pasan al dominio oficial.
  for (const legacy of ['https://api.electsun.com', '', undefined]) {
    assert.equal(hydratedServerUrl(legacy), OFFICIAL, `migra ${String(legacy)}`);
  }
  // Sin servidor fijado (web de desarrollo sin `apiOrigin`), un servidor propio, también en la LAN 10.x sin TLS, se conserva:
  // solo migra la URL exacta del servidor retirado.
  for (const kept of [OFFICIAL, 'http://10.20.30.40', 'http://10.20.30.40:3000', 'https://10.20.30.40', 'http://localhost:3000', 'http://127.0.0.1:3000', 'http://192.168.1.5:3000', 'https://staging.example.test']) {
    assert.equal(hydratedServerUrl(kept), kept, `conserva ${kept}`);
  }
  // Electron fija el servidor en producción (como la web con `apiOrigin`): un servidor propio se archiva con su espacio, sin
  // perder nada, y su sesión se suelta; el de producción no cambia.
  {
    const OWN = 'http://10.20.30.40:3000';
    const user = { id: 'u-lan', name: 'LAN QA', email: 'lan@example.invalid', role: 'ADMIN' as const, organizationId: 'org-lan', organizationName: 'LAN' };
    const base = serializeSimulationStore({ ...useSimulationStore.getState(), projects: [] });
    const ownScope = `${OWN}|org-lan`;
    const project = { ...structuredClone(useSimulationStore.getState().projects[0] ?? {}), id: 'lan-1', organizationId: 'org-lan', syncServerUrl: OWN } as never;
    const state = JSON.parse(JSON.stringify({ ...base, syncSettings: { ...base.syncSettings, serverUrl: OWN, authToken: 'token-lan', currentUser: user }, workspaceScope: ownScope, organizationWorkspaces: {}, projects: [project], activeProjectId: 'lan-1' }));
    const purged: unknown[] = [];
    pinWebApiOrigin(state, { pinned: desktopApiOrigin({ DEV: false, MODE: 'production' }), purge: (options) => purged.push(options) });
    assert.equal(state.syncSettings.serverUrl, OFFICIAL);
    assert.equal(state.syncSettings.authToken, null, 'la sesión del otro servidor se suelta');
    assert.equal(state.syncSettings.currentUser, null);
    assert.equal(state.workspaceScope, 'local');
    assert.deepEqual(state.organizationWorkspaces[ownScope]?.projects.map((p: { id: string }) => p.id), ['lan-1'], 'el espacio del otro servidor queda archivado');
    assert.deepEqual(purged, [{ previousScope: ownScope }]);
    const kept = JSON.parse(JSON.stringify({ ...base, syncSettings: { ...base.syncSettings, serverUrl: `${OFFICIAL}/`, authToken: 't', currentUser: user } }));
    pinWebApiOrigin(kept, { pinned: OFFICIAL, purge: () => assert.fail('producción no purga') });
    assert.equal(kept.syncSettings.serverUrl, OFFICIAL);
    assert.equal(kept.syncSettings.authToken, 't');
    // Override solo de desarrollo/QA: un `npm run build` lo ignora.
    assert.equal(desktopApiOrigin({ DEV: false, MODE: 'production', VITE_SOLARSIM_DESKTOP_API_ORIGIN: 'http://localhost:8787' }), OFFICIAL);
    assert.equal(desktopApiOrigin({ DEV: true, MODE: 'development', VITE_SOLARSIM_DESKTOP_API_ORIGIN: 'http://localhost:8787' }), 'http://localhost:8787');
  }
});

await section('LeaveGuardWiring', async () => {
  const finish = mustFinish('testLeaveGuardWiring');
  const ORG = 'org-electsun-qa', SERVER = 'https://wiring.invalid', OTHER = 'https://otro.invalid';
  const WAITING = 'Esperando a que termine el guardado…';
  const signIn = (authToken: string | null = 'token') => store.getState().setSyncSettings({
    serverUrl: SERVER, authToken, autoSyncEnabled: false, currentUser: { id: 'u', name: 'Persona QA', email: 'qa@example.test', role: 'ADMIN', organizationId: ORG },
  });
  const user = () => store.getState().syncSettings.currentUser?.id;
  async function run() {
    const installs: string[] = [];
    let installed: (result: { success: boolean }) => void = () => {};
    let updateStatus: (info: { state: string; error?: string; version?: string }) => void = () => {};
    const bridge = {
      getAppVersion: async () => '1.0.0', getPlatformInfo: async () => ({ platform: 'linux', isAppImage: false, isArchLinux: false, isDebian: true }),
      onUpdateStatus: (listener: typeof updateStatus) => { updateStatus = listener; return () => {}; },
      quitAndInstall: async () => { installs.push('windows'); return { success: true }; },
      installLinuxPackage: (type: string) => { installs.push(type); return new Promise((resolve) => { installed = resolve as never; }); },
    };
    fakeWindow();
    const { ProfileSection } = await import('../components/settings/sections/ProfileSection');
    const { IntegrationsSection } = await import('../components/settings/sections/IntegrationsSection');
    const { CompanyBrandPage } = await import('../components/companies/CompanyBrandPage');
    const update = await import('../components/common/UpdateModal');
    // Con el puente de Electron el servidor queda fijado en producción y no se cambia: solo lo ve la ventana de actualización.
    const UpdateModal: typeof update.UpdateModal = (props) => {
      Object.assign(globalThis.window, { electronAPI: bridge });
      try { return update.UpdateModal(props); } finally { delete globalThis.window.electronAPI; }
    };
    // ── 1. «Cerrar Sesión» e «Iniciar con otra cuenta» preguntan antes ───────────────────────────────────────────────────
    for (const [label, token] of [['Cerrar Sesión', 'token'], ['Iniciar con otra cuenta', null]] as const) {
      signIn(token);
      let asked = 0, answer!: (leave: boolean) => void;
      registerLeaveGuard(() => { asked++; return new Promise((resolve) => { answer = resolve; }); });
      const settings = await mountTree(ProfileSection, {});
      await settings.fire(() => settings.button(label).props.onClick());
      assert.deepEqual([asked, user()], [1, 'u'], `${label}: pregunta con la sesión todavía abierta`);
      await settings.fire(() => answer(false));
      assert.equal(user(), 'u', `${label}: cancelar conserva la sesión`);
      await settings.fire(() => settings.button(label).props.onClick());
      await settings.fire(() => answer(true));
      assert.equal(user(), undefined, `${label}: aceptar la cierra`);
      await settings.unmount();
      registerLeaveGuard(null);
    }
    // ── 2. Cambiar de servidor cierra la sesión: pregunta antes de aplicarlo ─────────────────────────────────────────────
    const testConnection = SyncService.testConnection;
    try {
      SyncService.testConnection = async () => ({ online: true, latencyMs: 1 });
      signIn();
      let asked = 0, answer!: (leave: boolean) => void;
      registerLeaveGuard(() => { asked++; return new Promise((resolve) => { answer = resolve; }); });
      const settings = await mountTree(IntegrationsSection, {});
      const url = () => settings.find((node) => node.type === 'input' && node.props.placeholder === 'https://solarsim.electsun.net', 'dirección del servidor').props;
      const ping = () => settings.fire(() => settings.button('Ping').props.onClick());
      await ping();
      assert.deepEqual([asked, user()], [0, 'u'], 'probar el mismo servidor no pregunta');
      await settings.fire(() => url().onChange({ target: { value: `${OTHER}/` } }));
      await ping();
      assert.deepEqual([asked, store.getState().syncSettings.serverUrl, user()], [1, SERVER, 'u'], 'pregunta antes de aplicar la dirección nueva');
      await settings.fire(() => answer(false));
      assert.deepEqual([store.getState().syncSettings.serverUrl, user(), url().value], [SERVER, 'u', SERVER], 'cancelar deja el servidor, la sesión y el campo como estaban');
      assert.ok(!settings.has('Servidor en línea'), 'sin dar por conectado un servidor que no se usa');
      await settings.fire(() => url().onChange({ target: { value: OTHER } }));
      await ping();
      await settings.fire(() => answer(true));
      assert.deepEqual([store.getState().syncSettings.serverUrl, user()], [OTHER, undefined], 'aceptar lo cambia');
      assert.ok(settings.has('Servidor en línea'));
      // Un servidor que no responde no se aplica: nada que preguntar.
      SyncService.testConnection = async () => ({ online: false, latencyMs: 1 });
      await settings.fire(() => signIn());
      await settings.fire(() => url().onChange({ target: { value: OTHER } }));
      await ping();
      assert.deepEqual([asked, user()], [2, 'u']);
      await settings.unmount();
    } finally { SyncService.testConnection = testConnection; registerLeaveGuard(null); }
    // ── 2b. El botón que sale: un clic repetido no repite la salida, y un guardado que falla no deja pegada la espera ──────────
    {
      let leaves = 0, release!: () => void;
      let press!: ReturnType<typeof useLeaveButton>['press'];
      const Exit = () => {
        const button = useLeaveButton();
        press = button.press;
        return createElement('button', { onClick: () => button.press(() => { leaves++; return new Promise<void>((done) => { release = done; }); }) }, button.waiting ? WAITING : 'Salir');
      };
      const exit = await mountTree(Exit, {});
      await exit.fire(() => exit.button('Salir').props.onClick());
      await exit.fire(() => exit.button('Salir').props.onClick());
      await exit.fire(() => press(async () => { leaves++; }));
      assert.equal(leaves, 1, 'mientras la salida sigue en marcha, otro clic no la repite');
      await exit.fire(() => release());
      await exit.fire(() => exit.button('Salir').props.onClick());
      assert.equal(leaves, 2, 'terminada la salida, se puede volver a pulsar');
      // Un guardado que lanza una excepción también tiene que soltar la espera.
      await exit.fire(() => exit.button('Salir').props.onClick());
      let fail!: (error: Error) => void, crashing!: Promise<string>;
      await exit.fire(() => { crashing = waitForSave(new Promise<never>((_, reject) => { fail = reject; })).catch((error: Error) => error.message); });
      assert.equal(exit.has(WAITING), true, 'pulsado y con un guardado en vuelo, se espera');
      await exit.fire(() => fail(new Error('Excepción QA')));
      assert.equal(await crashing, 'Excepción QA');
      assert.equal(exit.has(WAITING), false, 'el guardado terminó con una excepción: el botón recupera su texto');
      await exit.fire(() => release());
      await exit.unmount();
    }
    // ── 3. Con el guardado en vuelo se espera su resultado, y el botón pulsado lo dice ───────────────────────────────────
    const originals = { profile: CompanyService.profile, saveProfile: CompanyService.saveProfile };
    const server = { version: 6, profile: { name: 'Electsun S.R.L.' } };
    let respond!: (ok: boolean) => void;
    CompanyService.profile = async () => ({ success: true, organizationId: ORG, version: server.version, profile: { ...server.profile } });
    CompanyService.saveProfile = async (_server, _token, profile) => {
      if (!(await new Promise<boolean>((resolve) => { respond = resolve; }))) return { success: false, status: 500, error: 'Fallo QA' };
      server.version++;
      Object.assign(server.profile, profile);
      return { success: true, organizationId: ORG, version: server.version, profile: { ...server.profile } };
    };
    try {
      signIn();
      await store.getState().syncOrganizationCompanyProfile();
      const page = await mountTree(CompanyBrandPage, { registerLeaveGuard });
      let phone = 0;
      const startSaving = async () => {
        await page.fire(() => page.find((node) => node.props.id === 'cb-phone', 'Teléfono').props.onChange({ target: { value: `809-111-000${++phone}` } }));
        await page.fire(() => page.find((node) => node.type === 'form', 'formulario').props.onSubmit({ preventDefault() {} }));
        assert.ok(isLeaveGuarded() && page.has('Guardando…'), 'el PATCH está en camino');
      };
      await startSaving();
      let left: boolean | undefined;
      await page.fire(() => confirmLeave().then((leave) => { left = leave; }));
      assert.deepEqual([confirmQueue.current(), left], [null, undefined], 'con el PATCH en camino ni se pregunta ni se sale');
      await page.fire(() => respond(true));
      assert.deepEqual([confirmQueue.current(), left], [null, true], 'guardado: se sale sin preguntar');
      await startSaving();
      left = undefined;
      await page.fire(() => confirmLeave().then((leave) => { left = leave; }));
      await page.fire(() => respond(false));
      assert.equal(confirmQueue.current()?.title, 'Descartar cambios', 'si falla, entonces sí se pregunta');
      await page.fire(() => confirmQueue.resolve(false));
      assert.equal(left, false);
      const settings = await mountTree(ProfileSection, {});
      const integrations = await mountTree(IntegrationsSection, {});
      store.setState({ isUpdateModalOpen: true, updateInfo: { state: 'downloaded', version: '9.9.9' } });
      const modal = await mountTree(UpdateModal, {});
      const waitingIn = () => [settings, integrations, modal].map((view) => view.has(WAITING));
      SyncService.testConnection = async () => ({ online: true, latencyMs: 1 });
      await integrations.fire(() => integrations.find((node) => node.type === 'input' && node.props.placeholder === 'https://solarsim.electsun.net', 'dirección').props.onChange({ target: { value: OTHER } }));
      const pressed = [() => settings.button('Cerrar Sesión'), () => integrations.button('Ping'), () => modal.button('Reiniciar e Instalar Ahora')];
      for (const [at, button] of pressed.entries()) {
        await startSaving();
        assert.deepEqual(waitingIn(), [false, false, false], 'guardar, sin más, no cambia esos botones');
        const props = button().props;
        await page.fire(() => props.onClick());
        assert.deepEqual(waitingIn(), [0, 1, 2].map((view) => view === at), 'solo el botón pulsado dice a qué espera');
        const waiting = [settings, integrations, modal][at].button(WAITING);
        assert.equal(waiting.props['aria-busy'], true);
        assert.ok(textOf(waiting.props.children).includes(WAITING));
        // Otro clic mientras espera no repite la salida.
        await page.fire(() => waiting.props.onClick());
        await page.fire(() => respond(false));
        assert.deepEqual([waitingIn(), !!confirmQueue.current()], [[false, false, false], true], 'sin guardado que esperar, vuelve su texto y se pregunta');
        await page.fire(() => confirmQueue.resolve(false));
        assert.equal(confirmQueue.current(), null, 'una sola pregunta');
        assert.deepEqual([user(), store.getState().syncSettings.serverUrl, installs], ['u', SERVER, []], 'cancelar no sale por ningún camino');
        await page.fire(() => page.button('Descartar').props.onClick());
      }
      // ── 4. Linux: mientras se descarga e instala, el borrador sigue protegido y el botón no dice que espere un guardado ──
      await modal.fire(() => store.setState({ updateInfo: { state: 'available', version: '9.9.9' } }));
      await modal.fire(() => modal.button('Actualizar con 1 Clic (.deb)').props.onClick());
      assert.deepEqual(installs, ['deb'], 'sin cambios, instala sin preguntar');
      await page.fire(() => page.find((node) => node.props.id === 'cb-phone', 'Teléfono').props.onChange({ target: { value: '809-999-9999' } }));
      assert.equal(isLeaveGuarded(), true, 'lo escrito después de aceptar también se protege');
      await settings.fire(() => settings.button('Cerrar Sesión').props.onClick());
      assert.equal(confirmQueue.current()?.title, 'Descartar cambios');
      await settings.fire(() => confirmQueue.resolve(false));
      assert.equal(user(), 'u');
      // Otra salida que espera un guardado: solo su botón lo dice, no el de instalar, que ya pasó la guarda.
      await page.fire(() => page.find((node) => node.type === 'form', 'formulario').props.onSubmit({ preventDefault() {} }));
      assert.ok(page.has('Guardando…'), 'el PATCH está en camino');
      await settings.fire(() => settings.button('Cerrar Sesión').props.onClick());
      assert.deepEqual([settings.has(WAITING), modal.has(WAITING)], [true, false], 'solo el botón cuya salida espera al guardado lo dice');
      await page.fire(() => respond(true));
      await settings.fire(() => settings.has(WAITING));
      assert.equal(confirmQueue.current(), null, 'guardado: la salida sigue sin preguntar');
      await settings.fire(() => undefined);
      await modal.fire(() => installed({ success: false }));
      assert.ok(isLeaveGuarded() && page.has('1 cambio sin guardar'), 'Polkit cancelado: el borrador sigue ahí');
      // ── 5. Windows: el instalador «arrancó» (success) pero el actualizador emite «error» y la app sigue abierta ───────────
      const installNow = async () => {
        await modal.fire(() => store.setState({ updateInfo: { state: 'downloaded', version: '9.9.9' } }));
        await modal.fire(() => modal.button('Reiniciar e Instalar Ahora').props.onClick());
        await modal.fire(() => confirmQueue.resolve(true));
      };
      await installNow();
      assert.deepEqual(installs, ['deb', 'windows']);
      await installNow();
      assert.deepEqual(installs, ['deb', 'windows'], 'con el instalador en marcha, otro clic no lo lanza otra vez');
      await modal.fire(() => updateStatus({ state: 'error', error: 'Sin instalador' }));
      assert.ok(isLeaveGuarded() && page.has('1 cambio sin guardar'), 'el error no suelta la guarda del borrador');
      await installNow();
      assert.deepEqual(installs, ['deb', 'windows', 'windows'], 'tras el error, «Reiniciar e Instalar Ahora» vuelve a responder');
      for (const view of [settings, integrations, modal, page]) await view.unmount();
    } finally { Object.assign(CompanyService, originals); SyncService.testConnection = testConnection; }
    finish();
  }
  await run();
});

await section('ConfirmDialog', async () => {
  // Resolution: confirm → true, cancel → false, and the dialog closes.
  {
    const queue = createConfirmQueue();
    const accepted = queue.request({ title: 'Eliminar', message: '¿Seguro?' });
    assert.equal(queue.current()?.title, 'Eliminar');
    queue.resolve(true);
    assert.equal(await accepted, true);
    assert.equal(queue.current(), null);
    const rejected = queue.request({ title: 'Eliminar', message: '¿Seguro?' });
    queue.resolve(false);
    assert.equal(await rejected, false);
  }
  // Two simultaneous confirmations queue: the second waits until the first is answered.
  {
    const queue = createConfirmQueue();
    const seen: (string | undefined)[] = [];
    queue.subscribe(() => seen.push(queue.current()?.title));
    const first = queue.request({ title: 'Primera', message: 'a' });
    const second = queue.request({ title: 'Segunda', message: 'b' });
    assert.equal(queue.current()?.title, 'Primera');
    queue.resolve(false);
    assert.equal(await first, false);
    assert.equal(queue.current()?.title, 'Segunda', 'la segunda confirmación aparece al responder la primera');
    queue.resolve(true);
    assert.equal(await second, true);
    assert.equal(queue.current(), null);
    assert.deepEqual(seen, ['Primera', 'Segunda', undefined]);
    queue.resolve(true); // answering with nothing pending is a no-op
    assert.equal(queue.current(), null);
  }
  // Focus returns to the control that opened each confirmation once it is answered (cancel or confirm).
  {
    const focused: string[] = [];
    const control = (name: string) => ({ focus: () => { focused.push(name); active = control(name); } });
    let active: { focus(): void } | null = control('borrar');
    const queue = createConfirmQueue({ activeElement: () => active });
    const first = queue.request({ title: 'A', message: 'a' });
    active = control('botón del diálogo');
    const second = queue.request({ title: 'B', message: 'b' });
    queue.resolve(false);
    assert.deepEqual(focused, ['borrar'], 'cancelar devuelve el foco al control que abrió la confirmación');
    active = control('botón del diálogo');
    queue.resolve(true);
    assert.deepEqual(focused, ['borrar', 'borrar'], 'la confirmación encolada también devuelve el foco a su origen');
    await Promise.all([first, second]);
  }
  // Keyboard: Escape cancels, Enter confirms (except on the focused Cancel button, which cancels natively), Tab stays inside.
  assert.equal(confirmKeyAction({ key: 'Escape', shiftKey: false, focused: 'confirm' }), 'cancel');
  assert.equal(confirmKeyAction({ key: 'Escape', shiftKey: false, focused: 'cancel' }), 'cancel');
  assert.equal(confirmKeyAction({ key: 'Enter', shiftKey: false, focused: 'confirm' }), 'confirm');
  assert.equal(confirmKeyAction({ key: 'Enter', shiftKey: false, focused: null }), 'confirm');
  assert.equal(confirmKeyAction({ key: 'Enter', shiftKey: false, focused: 'cancel' }), null);
  assert.equal(confirmKeyAction({ key: 'Tab', shiftKey: false, focused: 'cancel' }), 'focus-confirm');
  assert.equal(confirmKeyAction({ key: 'Tab', shiftKey: false, focused: 'confirm' }), 'focus-cancel');
  assert.equal(confirmKeyAction({ key: 'Tab', shiftKey: true, focused: 'cancel' }), 'focus-confirm');
  assert.equal(confirmKeyAction({ key: 'a', shiftKey: false, focused: 'cancel' }), null);
  // Destructive actions start on Cancel; the rest start on the confirm button.
  assert.equal(initialConfirmFocus('danger'), 'cancel');
  assert.equal(initialConfirmFocus('default'), 'confirm');
  assert.equal(initialConfirmFocus(undefined), 'confirm');
  // Rendering: nothing without a request; an accessible alertdialog themed with dark: classes otherwise.
  assert.equal(renderToStaticMarkup(React.createElement(ConfirmDialog)), '');
  const pending = confirmAction({ title: 'Eliminar propuesta', message: 'Línea 1\n\nLínea 2', confirmLabel: 'Eliminar', tone: 'danger' });
  const html = renderToStaticMarkup(React.createElement(ConfirmDialog));
  assert.match(html, /role="alertdialog"/);
  assert.match(html, /aria-modal="true"/);
  const labelledBy = html.match(/aria-labelledby="([^"]+)"/)?.[1];
  const describedBy = html.match(/aria-describedby="([^"]+)"/)?.[1];
  assert.ok(labelledBy && html.includes(`id="${labelledBy}"`), 'el título etiqueta el diálogo');
  assert.ok(describedBy && html.includes(`id="${describedBy}"`), 'el mensaje describe el diálogo');
  assert.match(html, />Eliminar propuesta</);
  assert.match(html, /Línea 1\n\nLínea 2/);
  assert.match(html, /whitespace-pre-line/, 'los saltos de línea del mensaje se conservan');
  assert.match(html, />Cancelar</);
  assert.match(html, />Eliminar</);
  assert.match(html, /data-tone="danger"/);
  assert.match(html, /dark:/, 'el tema oscuro usa clases dark:');
  confirmQueue.resolve(false);
  assert.equal(await pending, false);
  const plain = confirmAction({ title: 'Restablecer', message: 'x' });
  assert.match(renderToStaticMarkup(React.createElement(ConfirmDialog)), />Confirmar</, 'etiqueta por defecto');
  confirmQueue.resolve(true);
  assert.equal(await plain, true);
  // Guard: no native confirm() in app code.
  const srcRoot = path.resolve(import.meta.dirname, '..');
  const offenders: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      const full = path.join(dir, entry);
      if (statSync(full).isDirectory()) { if (full !== path.join(srcRoot, 'tests')) walk(full); continue; }
      if (!/\.(tsx?|jsx?)$/.test(entry)) continue;
      readFileSync(full, 'utf8').split('\n').forEach((line, index) => {
        if (/(^|[^\w.$])confirm\s*\(|\b(window|globalThis|self)\s*\.\s*confirm\s*\(/.test(line)) offenders.push(`${path.relative(srcRoot, full)}:${index + 1}`);
      });
    }
  };
  walk(srcRoot);
  assert.deepEqual(offenders, [], `confirm() nativo encontrado; usa confirmAction():\n${offenders.join('\n')}`);
});

await section('ElectronQuitLifecycle', async () => {
  const finish = mustFinish('testElectronQuitLifecycle');
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const tick = () => new Promise((resolve) => setTimeout(resolve, 20));
  const freePort = () => new Promise<number>((resolve) => {
    const probe = net.createServer().listen(0, '127.0.0.1', () => { const { port } = probe.address() as net.AddressInfo; probe.close(() => resolve(port)); });
  });
  const listening = (port: number) => new Promise<boolean>((resolve) => {
    const socket = net.connect(port, '127.0.0.1');
    socket.on('connect', () => { socket.destroy(); resolve(true); }).on('error', () => resolve(false));
  });
  async function until(check: () => Promise<boolean>, message: string): Promise<void> {
    for (let i = 0; i < 100; i++) { if (await check()) return; await tick(); }
    assert.fail(message);
  }
  const bundle = (await build({
    entryPoints: [path.join(root, 'electron/main.ts')], bundle: true, write: false, platform: 'node', target: 'node22', format: 'cjs', logLevel: 'silent',
    external: ['electron', 'electron-updater'],
    // La descarga verificada (red y GPG) tiene su propia suite: aquí solo importa qué pasa después.
    plugins: [{ name: 'linux-package', setup: (b) => {
      b.onResolve({ filter: /linuxPackageUpdater$/ }, () => ({ path: 'linuxPackageUpdater', namespace: 'double' }));
      b.onLoad({ filter: /.*/, namespace: 'double' }, () => ({ contents: 'exports.installVerifiedLinuxPackage = async (...args) => globalThis.__installLinux(...args);', loader: 'js' }));
    } }],
  })).outputFiles[0].text;
  async function start(platform: 'win32' | 'linux') {
    const log: string[] = [];
    const userData = mkdtempSync(path.join(os.tmpdir(), 'solarsim-quit-'));
    const port = await freePort();
    const file = mcpConfigPath(userData);
    saveMcpConfig(file, { ...loadMcpConfig(file), enabled: true, port });
    const state = { /** La página tiene cambios sin guardar. */ dirty: true, /** Botón del diálogo nativo. */ choice: 0, asked: 0, installerReady: true, /** El instalador falla DESPUÉS de lanzarse (spawn asíncrono). */ failsLater: false, /** Descarga y contraseña de Polkit. */ installing: Promise.resolve() as Promise<void> };
    const windows: FakeWindow[] = [];
    class FakeWindow extends EventEmitter {
      static getAllWindows = () => windows;
      webContents = Object.assign(new EventEmitter(), { isDestroyed: () => false, send: (channel: string, payload: { state?: string }) => { if (channel === 'update-status') log.push(`status:${payload.state}`); } });
      constructor() { super(); windows.push(this); }
      loadFile() { return Promise.resolve(); }
      loadURL() { return Promise.resolve(); }
      isDestroyed() { return !windows.includes(this); }
      close(): boolean {
        if (state.dirty) {
          let allowed = false;
          this.webContents.emit('will-prevent-unload', { preventDefault: () => { allowed = true; } });
          if (!allowed) { log.push('cancelled'); return false; }
        }
        windows.splice(windows.indexOf(this), 1);
        log.push('closed');
        this.emit('closed');
        return true;
      }
    }
    const app = Object.assign(new EventEmitter(), {
      isPackaged: true, commandLine: { appendSwitch() {} }, requestSingleInstanceLock: () => true, whenReady: () => Promise.resolve(),
      getVersion: () => '1.0.0', getPath: () => userData, relaunch: () => { log.push('relaunch'); },
      quit: () => {
        log.push('before-quit');
        app.emit('before-quit', { preventDefault() {} });
        for (const window of [...windows]) if (!window.close()) return;
        log.push('will-quit');
        app.emit('will-quit', { preventDefault() {} });
      },
    });
    const handlers = new Map<string, (...args: unknown[]) => Promise<unknown>>();
    const nativeUpdater = new EventEmitter();
    const electron = {
      app, BrowserWindow: FakeWindow, autoUpdater: nativeUpdater,
      ipcMain: { handle: (channel: string, handler: never) => { handlers.set(channel, handler); }, on() {} },
      dialog: { showMessageBoxSync: (_window: unknown, options: unknown) => { assert.deepEqual(options, UNLOAD_PROMPT); state.asked++; log.push('native-dialog'); return state.choice; } },
      Menu: { buildFromTemplate: () => ({}), setApplicationMenu() {} }, shell: {}, clipboard: {}, nativeImage: {},
    };
    // Como BaseUpdater de electron-updater: lanza el instalador y DESPUÉS pide cerrar; si no puede, emite «error» y no cierra.
    const autoUpdater = Object.assign(new EventEmitter(), {
      quitAndInstall: (...args: unknown[]) => {
        if (!state.installerReady) { autoUpdater.emit('error', new Error('Sin instalador')); return; }
        if (state.failsLater) { setImmediate(() => autoUpdater.emit('error', new Error('Instalador ausente'))); return; }
        log.push(`installer:${args.join()}`);
        setImmediate(() => { nativeUpdater.emit('before-quit-for-update'); app.quit(); });
      },
    });
    (globalThis as { __installLinux?: unknown }).__installLinux = async () => { await state.installing; log.push('package-installed'); };
    const real = createRequire(import.meta.url);
    const platformBefore = Object.getOwnPropertyDescriptor(process, 'platform')!;
    const resources = Object.getOwnPropertyDescriptor(process, 'resourcesPath');
    Object.defineProperty(process, 'platform', { ...platformBefore, value: platform });
    Object.defineProperty(process, 'resourcesPath', { configurable: true, value: userData });
    const module = { exports: {} };
    new Function('require', 'module', 'exports', '__dirname', bundle)((id: string) => (id === 'electron' ? electron : id === 'electron-updater' ? { autoUpdater } : real(id)), module, module.exports, path.join(root, 'dist-electron'));
    await until(() => listening(port), 'el servidor MCP local arranca con la app');
    return {
      log, state, app, windows, mcpUp: () => listening(port),
      mcpDown: () => until(async () => !(await listening(port)), 'el servidor MCP local se detiene al salir'),
      invoke: (channel: string, ...args: unknown[]) => handlers.get(channel)!({}, ...args),
      dispose: () => {
        Object.defineProperty(process, 'platform', platformBefore);
        if (resources) Object.defineProperty(process, 'resourcesPath', resources); else delete (process as { resourcesPath?: string }).resourcesPath;
        rmSync(userData, { recursive: true, force: true });
      },
    };
  }
  // ── 1. Cancelar el cierre no deja nada a medias ──────────────────────────────────────────────────────────────────────────
  {
    const main = await start('win32');
    main.app.quit();
    await tick();
    assert.deepEqual(main.log, ['before-quit', 'native-dialog', 'cancelled']);
    assert.equal(main.windows.length, 1, 'la ventana sigue abierta');
    assert.equal(await main.mcpUp(), true, 'cancelar el cierre deja encendido el servidor MCP local');
    // Cerrar la ventana y cancelar, igual; y al salir de verdad sí se detiene.
    main.windows[0].close();
    await tick();
    assert.equal(await main.mcpUp(), true);
    main.state.choice = 1;
    main.app.quit();
    assert.equal(main.state.asked, 3);
    assert.ok(main.log.includes('will-quit'));
    await main.mcpDown();
    main.dispose();
  }
  // ── 2. Windows: la pregunta la hizo la interfaz antes; el cierre para instalar no la repite ──────────────────────────────
  {
    const main = await start('win32');
    // Sin instalador que lanzar, la app sigue: lo dice y conserva la pregunta de siempre al cerrar.
    main.state.installerReady = false;
    assert.deepEqual(await main.invoke('quit-and-install'), { success: false, error: 'Sin instalador' });
    main.app.quit();
    assert.equal(main.state.asked, 1, 'una instalación fallida no desactiva el aviso de cierre');
    // Si falla después de lanzarse, el IPC ya devolvió `success: true`: la interfaz se entera por el estado «error», que
    // llega al renderer y le devuelve el botón (UpdateModal → installerFailed; testLeaveGuardWiring), y la app sigue abierta.
    main.state.installerReady = true;
    main.state.failsLater = true;
    main.log.length = 0;
    assert.deepEqual(await main.invoke('quit-and-install'), { success: true });
    await tick();
    assert.deepEqual(main.log, ['status:error'], 'el error asíncrono del instalador llega a la interfaz');
    assert.equal(main.windows.length, 1, 'y la app sigue abierta');
    main.state.failsLater = false;
    main.log.length = 0;
    assert.deepEqual(await main.invoke('quit-and-install'), { success: true });
    await tick();
    assert.deepEqual(main.log.filter((entry) => !entry.startsWith('status')), ['installer:true,true', 'before-quit', 'closed', 'will-quit']);
    assert.equal(main.state.asked, 1, 'sin diálogo nativo con el instalador ya en marcha');
    await main.mcpDown();
    main.dispose();
  }
  // ── 3. Linux: `relaunch` queda registrado, así que el cierre tampoco puede cancelarse ────────────────────────────────────
  if (process.arch === 'x64') {
    const main = await start('linux');
    // Hasta que el paquete está instalado la app sigue en uso: cerrarla con cambios pregunta, y cancelar la autorización no
    // deja desactivada la pregunta.
    for (const outcome of ['cancelada', 'instalada'] as const) {
      let settle!: () => void;
      main.state.installing = new Promise((resolve, reject) => { settle = outcome === 'instalada' ? resolve : () => reject(new Error('Autorización cancelada')); });
      const install = main.invoke('install-linux-package', 'deb', '1.0.1');
      await tick();
      const asked = main.state.asked;
      main.windows[0].close();
      assert.deepEqual([main.state.asked, main.windows.length], [asked + 1, 1], 'la X pregunta mientras se instala');
      if (outcome === 'cancelada') {
        settle();
        assert.equal((await install as { success: boolean }).success, false);
        main.windows[0].close();
        assert.equal(main.state.asked, asked + 2, 'y después de cancelar la autorización');
      } else {
        main.log.length = 0;
        main.state.asked = 0;
        settle();
        await install;
      }
    }
    await tick();
    assert.deepEqual(main.log.filter((entry) => !entry.startsWith('status')), ['package-installed', 'relaunch', 'before-quit', 'closed', 'will-quit']);
    assert.equal(main.state.asked, 0);
    await main.mcpDown();
    main.dispose();
  }
  finish();
});

await section('DesktopMultitasking', async () => {
  // Multitarea de escritorio: Windows Snap (Win+←/→, Win+↑/↓ en cuadrantes) y el tiling de GNOME/KDE
  // (Super+←/→) solo acomodan la ventana si su tamaño mínimo cabe en la mitad / el cuadrante del área de trabajo.
  // Áreas de trabajo típicas: ancho de pantalla y alto menos barra de tareas/panel (~48 px).
  const workAreas = [
    { name: '1280×720', width: 1280, height: 720 - 48 }, { name: '1366×768', width: 1366, height: 768 - 48 }, { name: '1920×1080', width: 1920, height: 1080 - 48 },
  ];
  for (const area of workAreas) {
    assert.ok(MAIN_WINDOW_MIN_SIZE.width <= Math.floor(area.width / 2), `${area.name}: la mitad de la pantalla debe admitir el ancho mínimo`);
  }
  // Cuadrantes (Win+↑/↓ tras acoplar a un lado) en 1080p.
  assert.ok(MAIN_WINDOW_MIN_SIZE.height <= Math.floor((1080 - 48) / 2), '1920×1080: un cuadrante debe admitir el alto mínimo');
  // Pero no tan pequeña que la app deje de ser usable.
  assert.ok(MAIN_WINDOW_MIN_SIZE.width >= 600, 'el ancho mínimo sigue dejando espacio al dock y al contenido');
  assert.ok(MAIN_WINDOW_MIN_SIZE.height >= 450, 'el alto mínimo sigue dejando ver cabecera y contenido');
  // El tamaño inicial no cambia respecto a 2.8.0.
  assert.deepEqual(MAIN_WINDOW_DEFAULT_SIZE, { width: 1440, height: 900 });
  // Panel de parámetros: conserva el ancho elegido en ventanas amplias y cede espacio en ventanas estrechas.
  assert.equal(parameterSidebarCssWidth(380), `min(380px, max(${PARAMETER_SIDEBAR_MIN_PX}px, 40vw))`);
  assert.equal(parameterSidebarCssWidth(520), `min(520px, max(${PARAMETER_SIDEBAR_MIN_PX}px, 40vw))`);
  // Valores ausentes o por debajo del piso histórico vuelven a 380 px (comportamiento de 2.8.0 en pantalla completa).
  assert.equal(parameterSidebarCssWidth(0), `min(380px, max(${PARAMETER_SIDEBAR_MIN_PX}px, 40vw))`);
  assert.equal(parameterSidebarCssWidth(200), `min(380px, max(${PARAMETER_SIDEBAR_MIN_PX}px, 40vw))`);
  assert.equal(parameterSidebarCssWidth(Number.NaN), `min(380px, max(${PARAMETER_SIDEBAR_MIN_PX}px, 40vw))`);
  // Con la ventana al mínimo el contenido del simulador conserva al menos 280 px (dock de 64 px).
  assert.ok(MAIN_WINDOW_MIN_SIZE.width - 64 - PARAMETER_SIDEBAR_MIN_PX >= 280, 'el contenido del simulador conserva espacio con la ventana al mínimo');
  // Arrastre del borde: el ancho guardado es la distancia al borde izquierdo del panel (no a la ventana)
  // y nunca supera lo que se dibuja (40 % de la ventana, máx. 600 px), así el borde sigue al cursor.
  assert.equal(draggedSidebarWidth(64 + 450, 64, 1440), 450, 'descuenta el dock de iconos');
  assert.equal(draggedSidebarWidth(64 + 900, 64, 1920), 600, 'tope absoluto de 600 px');
  assert.equal(draggedSidebarWidth(64 + 700, 64, 1280), 512, 'tope del 40 % de la ventana');
  assert.equal(draggedSidebarWidth(64 + 100, 64, 1440), PARAMETER_SIDEBAR_MIN_PX, 'piso de 280 px');
  assert.equal(draggedSidebarWidth(64 + 500, 64, 640), PARAMETER_SIDEBAR_MIN_PX, 'ventana mínima: el panel no baja de 280 px');
});

await section('ExternalUrl', async () => {
  // Lo que ya abría la app sigue pasando: compartir propuesta, actualizador (GitHub) y Cloudflare.
  for (const good of [
    'https://solarsim-share.example.workers.dev/p/abc123?t=XYZ',
    'https://github.com/WilkerDev1/solarsim/releases/tag/v2.9.4',
    'https://github.com/WilkerDev1/solarsim/releases/download/v2.9.4/SolarSim-Pro-2.9.4.AppImage',
    'http://localhost:8787/p/abc',
    'https://dash.cloudflare.com/',
    'mailto:',
    'mailto:miguel@example.com',
    'mailto:miguel@example.com?subject=Cotizaci%C3%B3n&body=Hola%3A%0D%0A%0D%0AL%C3%ADnea',
    'mailto:?subject=s&body=b',
    'mailto:a%2Bb@example.com?body=x',
  ]) assert.equal(isOpenableExternalUrl(good), true, `debe aceptar ${good}`);
  for (const bad of [
    'mailto:?attach=/etc/passwd',
    'mailto:a@b.com?subject=x&attachment=file:///home',
    'mailto:a@b.com?cc=x@y.com',
    'mailto:a@b.com?bcc=x@y.com',
    'mailto:a@b.com?to=x@y.com',
    'mailto:a@b.com?cc=x@y.com&bcc=z@y.com&attachment=file:///home',
    'mailto:%0D%0ABcc:x@y.com',
    'mailto:a@b.com%0D%0ABcc:x@y.com',
    'mailto:a@b.com,c@d.com',
    'mailto:a@b.com%2Cc@d.com',
    'mailto:a@b.com;c@d.com',
    'mailto:no-es-correo',
    'mailto:a@b.com?subject=x%0D%0ABcc:%20y@z.com',
    'mailto:a@b.com?subject=a&subject=b',
    'mailto:a@b.com?body=a&body=b',
    'mailto:a@b.com?Subject=x',
    'mailto:a@b.com?subject=%E0%A4%A',
    'mailto:a@b.com?body=%00',
    'mailto:a@b.com#frag',
    'https://\\\\evil\\share',
    'https://\\evil\\share',
    'https:///nohost',
    'https://user:pass@example.com/',
    'file:///etc/passwd',
    'javascript:alert(1)',
    'smb://evil/share',
    'ms-msdt:/id PCWDiagnostic',
    'vscode://file/etc/passwd',
    'ftp://example.com',
    'data:text/html,<script>',
    'mailto:a@b.com\r\nX: y',
    'https://example.com/a b',
    '',
    42,
    null,
  ]) assert.equal(isOpenableExternalUrl(bad), false, `debe rechazar ${String(bad)}`);
  assert.equal(isValidEmailAddress('miguel@example.com'), true);
  assert.equal(isValidEmailAddress('a@b'), false);
  // openExternalUrl: http(s) en el navegador abre ventana nueva; mailto: con location; el puente decide en Electron.
  const calls: string[] = [];
  const web = { assign: (u: string) => calls.push(`assign:${u}`), openWindow: (u: string) => calls.push(`window:${u}`) };
  assert.equal(await openExternalUrl('https://example.com/x', web), true);
  assert.equal(await openExternalUrl('mailto:a@b.com', web), true);
  assert.deepEqual(calls, ['window:https://example.com/x', 'assign:mailto:a@b.com']);
  assert.equal(await openExternalUrl('mailto:?attach=/etc/passwd', web), false, 'el renderer tampoco abre lo no permitido');
  assert.equal(await openExternalUrl('https://example.com', { electron: { openExternalUrl: async () => true } }), true);
  assert.equal(await openExternalUrl('https://example.com', { electron: { openExternalUrl: async () => false } }), false, 'el puente rechaza');
  assert.equal(await openExternalUrl('https://example.com', { electron: { openExternalUrl: async () => { throw new Error('ipc'); } } }), false, 'el puente falla');
  assert.equal(await openExternalUrl('https://example.com', {}), false, 'sin mecanismo');
});

await section('FeaturePolicyCompatibility', async () => {
  /**
   * Política de funciones de una sola clave (estado guardado por 2.7.4 y API anterior o lectura para clientes
   * anteriores): se conserva `selfConsumptionProjection` y el selector de régimen toma su valor por defecto (visible).
   */
  const initial = useSimulationStore.getState();
  const originalFetch = globalThis.fetch;
  const serverUrl = 'https://qa.example.invalid';
  const user = { id: 'u-274', name: 'QA', email: 'qa@example.invalid', role: 'ADMIN' as const, organizationId: 'org-274' };
  const scope = featureScope(serverUrl, user.organizationId);
  try {
    // 1. Hidratación real de un estado persistido por 2.7.4 (una clave en local y en la política de la organización).
    const persisted = {
      ...initial, projects: [], equipmentCatalog: [],
      localFeatureSettings: { selfConsumptionProjection: true },
      organizationFeaturePolicies: { [scope]: { organizationId: user.organizationId, version: 3, settings: { selfConsumptionProjection: true } } },
      // Preferencia que solo existió en una rama de desarrollo: se ignora.
      netMeteringRegimeSelectorEnabled: false,
    } as unknown as SimulationStore;
    hydrateSimulationStore(persisted);
    useSimulationStore.setState({
      localFeatureSettings: persisted.localFeatureSettings, organizationFeaturePolicies: persisted.organizationFeaturePolicies,
      syncSettings: { ...initial.syncSettings, currentUser: null, authToken: null },
    });
    let settings = effectiveFeatureSettings(useSimulationStore.getState());
    assert.equal(energyCalculationMode(settings), 'self_consumption', 'sin conexión: la proyección guardada se conserva');
    assert.equal(netMeteringRegimeSelectorVisible(settings), true);
    useSimulationStore.setState({ syncSettings: { ...initial.syncSettings, serverUrl, authToken: 'synthetic', currentUser: user } });
    settings = effectiveFeatureSettings(useSimulationStore.getState());
    assert.equal(energyCalculationMode(settings), 'self_consumption', 'política de la organización de una clave: se conserva');
    assert.equal(netMeteringRegimeSelectorVisible(settings), true);
    // 2. Respuesta HTTP sintética de una clave (API anterior o lectura para cliente anterior): aceptada y completada.
    globalThis.fetch = (async () => Response.json({ organizationId: user.organizationId, version: 4, settings: { selfConsumptionProjection: true } })) as typeof fetch;
    const policy = await requestFeaturePolicy(serverUrl, 'synthetic', user.organizationId);
    assert.deepEqual(policy.settings, { selfConsumptionProjection: true, netMeteringRegimeSelector: true, quotations: true });
    globalThis.fetch = (async () => Response.json({ organizationId: user.organizationId, version: 5, settings: { selfConsumptionProjection: false, netMeteringRegimeSelector: false } })) as typeof fetch;
    assert.deepEqual((await requestFeaturePolicy(serverUrl, 'synthetic', user.organizationId)).settings, { selfConsumptionProjection: false, netMeteringRegimeSelector: false, quotations: true });
    globalThis.fetch = (async () => Response.json({ organizationId: user.organizationId, version: 5, settings: { selfConsumptionProjection: false, unknown: true } })) as typeof fetch;
    await assert.rejects(() => requestFeaturePolicy(serverUrl, 'synthetic', user.organizationId), /inválida/);
  } finally {
    globalThis.fetch = originalFetch;
    useSimulationStore.setState(initial, true);
  }
});

await section('ApplicationFeatures', async () => {
  const project = structuredClone(BENCHMARK_PROJECT);
  project.specs.hasBattery = false;
  project.specs.daytimeLoadRatio = 15;
  project.monthlyConsumption = Array(12).fill(5000);
  const legacy = calculateProjectFinancialSummary(project);
  const physical = calculateProjectFinancialSummary(project, 'self_consumption');
  for (const month of legacy.monthlyBreakdown) {
    assert.equal(month.solarSelfConsumedKWh, Math.round(month.productionKWh * 0.75 * 10) / 10);
    assert.equal(month.batteryContributionKWh, 0);
    assert.ok(Math.abs(month.solarSelfConsumedKWh + month.gridExportedKWh - month.productionKWh) < 0.11);
    assert.equal(month.netExportCreditKWh, Math.round(month.gridExportedKWh * 0.75 * 10) / 10);
  }
  assert.notEqual(legacy.year1SavingsUSD, physical.year1SavingsUSD);
  assert.notEqual(legacy.npvUSD, physical.npvUSD);
  project.specs.daytimeLoadRatio = 95;
  assert.equal(calculateProjectFinancialSummary(project).year1SavingsUSD, legacy.year1SavingsUSD);
  project.specs.hasBattery = true;
  for (const month of calculateProjectFinancialSummary(project).monthlyBreakdown) {
    assert.equal(month.solarSelfConsumedKWh, Math.round(month.productionKWh * 0.90 * 10) / 10);
  }
  project.rates.isZeroExport = true;
  for (const month of calculateProjectFinancialSummary(project).monthlyBreakdown) assert.equal(month.gridExportedKWh, 0);
  for (const mode of ['legacy', 'self_consumption'] as const) {
    const zero = calculateMonthlySolarProduction(project.client.province, project.specs, Array(12).fill(0), 0.2, 25, undefined, 'BTS2', false, mode);
    assert.ok(zero.every((month) => month.consumptionKWh === 0 && month.solarSelfConsumedKWh === 0));
  }
  assert.equal(energyCalculationMode(DEFAULT_FEATURE_SETTINGS), 'legacy');
  assert.deepEqual(normalizeFeatureSettings({ selfConsumptionProjection: 'true' }), DEFAULT_FEATURE_SETTINGS);
  assert.deepEqual(normalizeFeatureSettings(undefined), DEFAULT_FEATURE_SETTINGS);
  const initial = useSimulationStore.getState();
  const originalFetch = globalThis.fetch;
  try {
    useSimulationStore.setState({ syncSettings: { ...initial.syncSettings, currentUser: null, authToken: null }, localFeatureSettings: DEFAULT_FEATURE_SETTINGS });
    initial.setLocalFeatureSettings({ selfConsumptionProjection: true, netMeteringRegimeSelector: true, quotations: true });
    assert.equal(energyCalculationMode(effectiveFeatureSettings(useSimulationStore.getState())), 'self_consumption');
    const user = { id: 'test-user', name: 'Synthetic reviewer', email: 'qa@example.invalid', role: 'EDITOR' as const, organizationId: 'organization-a' };
    const serverUrl = 'https://qa.example.invalid';
    const scope = featureScope(serverUrl, user.organizationId);
    useSimulationStore.setState({ syncSettings: { ...initial.syncSettings, serverUrl, authToken: 'synthetic', currentUser: user }, organizationFeaturePolicies: {
      [scope]: { organizationId: user.organizationId, version: 2, settings: { selfConsumptionProjection: false, netMeteringRegimeSelector: true, quotations: true } },
    } });
    assert.equal(energyCalculationMode(effectiveFeatureSettings(useSimulationStore.getState())), 'legacy');
    initial.setLocalFeatureSettings({ selfConsumptionProjection: false, netMeteringRegimeSelector: true, quotations: true });
    assert.equal(useSimulationStore.getState().localFeatureSettings.selfConsumptionProjection, true, 'Logged-in user cannot change a local preference used by another context');
    globalThis.fetch = async () => { throw new Error('Unexpected transport use'); };
    await initial.saveOrganizationFeaturePolicy({ selfConsumptionProjection: true, netMeteringRegimeSelector: true, quotations: true });
    assert.equal(useSimulationStore.getState().organizationFeaturePolicies[scope].settings.selfConsumptionProjection, false);
    assert.equal(useSimulationStore.getState().featurePolicyRequest?.status, 'error');
    useSimulationStore.setState({ syncSettings: { ...useSimulationStore.getState().syncSettings, currentUser: { ...user, organizationId: 'organization-b' } } });
    assert.equal(energyCalculationMode(effectiveFeatureSettings(useSimulationStore.getState())), 'legacy', 'No policy reuse across organizations');
    const durable = serializeSimulationStore(useSimulationStore.getState());
    assert.equal(durable.localFeatureSettings.selfConsumptionProjection, true);
    assert.deepEqual(durable.companies, initial.companies);
    assert.deepEqual(durable.localUserProfile, initial.localUserProfile);
    assert.deepEqual(durable.snapshotsByProject, initial.snapshotsByProject);
    assert.ok(!('featurePolicyRequest' in durable));
    const hydrated = { ...initial, projects: [], equipmentCatalog: [], deletedEquipmentIds: DEFAULT_EQUIPMENT_CATALOG.map((equipment) => equipment.id), syncSettings: { ...initial.syncSettings, authToken: null } };
    hydrateSimulationStore(hydrated);
    assert.equal(hydrated.equipmentCatalog.length, 0, 'Removing the last equipment must not resurrect defaults');
  } finally { globalThis.fetch = originalFetch; useSimulationStore.setState(initial, true); }
});

finish();
