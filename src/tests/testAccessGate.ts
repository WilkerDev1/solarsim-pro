/**
 * Puerta de acceso unificada (Electron y web): cuándo aparece, qué muestra (inicio de sesión sin registro público o la
 * lista de pasos), que el login no autoasigna datos locales y que cerrar sesión vuelve a ella sin perder el espacio de la
 * organización.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { useSimulationStore } from '../store/useSimulationStore';
import { accessGateStage, activeAccessScope, isQaFixtureContext, NO_ACCOUNT_TEXT, shouldShowAccessGate } from '../features/session/accessGate';
import { AccessGate, BootstrapStepsView, canRunBootstrapInTab, stepLabel, stepStatusText, updateLinkText } from '../features/session/components/AccessGate';
import { CRITICAL_BOOTSTRAP_STEPS, LOCK_LOST_TEXT, OFFLINE_FIRST_RUN_TEXT, type AccessBootstrap } from '../features/session/accessBootstrap';
import { loadWebRuntimeConfig, qaFixturesAllowedInBuild, resetRuntimeConfigForTests } from '../platform/runtime';
import { featureScope } from '../../shared/applicationFeatures';
import { validatesSessionAfterHydrate } from '../store/persistence/hydrateSimulationStore';
import { withOnline } from './support/syntheticAccountsApi';
import type { AccessBootstrapRun } from '../store/types';
import type { ClientRecord } from '../types/client';
import type { ProjectSimulation } from '../types';

const serverUrl = 'https://access-gate.example.invalid';
const user = { id: 'gate-user', name: 'Rafael QA', email: 'qa@example.invalid', organizationId: 'gate-org', organizationName: 'Org QA', role: 'LECTOR' as const };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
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
    syncSettings: { serverUrl, authToken: null, currentUser: null, autoSyncEnabled: false, lastSyncTimestamp: null },
    workspaceScope: 'local',
    organizationWorkspaces: {},
    projects: [localProject],
    clients: [localClient],
    accessBootstrap: null,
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

  console.log('PASS: puerta unificada (Electron y web), sin registro público, pasos visibles; el login no autoasigna datos locales.');
} finally {
  delete g.window;
  resetRuntimeConfigForTests();
  useSimulationStore.setState(initial, true);
}
