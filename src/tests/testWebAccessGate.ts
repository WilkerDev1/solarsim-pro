import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { useSimulationStore } from '../store/useSimulationStore';
import { isQaFixtureContext, shouldShowWebAccessGate, WEB_REGISTER_NOTICE } from '../features/session/webAccessGate';
import { WebAccessGate } from '../features/session/components/WebAccessGate';
import { isWebRuntime, loadWebRuntimeConfig, resetRuntimeConfigForTests } from '../platform/runtime';
import type { ClientRecord } from '../types/client';
import type { ProjectSimulation } from '../types';

const serverUrl = 'https://web-gate.example.invalid';
const user = { id: 'gate-user', name: 'QA', email: 'qa@example.invalid', organizationId: 'gate-org', organizationName: 'Org QA', role: 'LECTOR' as const };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const g = globalThis as { window?: unknown };
const initial = useSimulationStore.getState();
const signedOut = { currentUser: null };
const web = { web: true, qaFixture: false };

try {
  // ── Solo en web sin usuario.
  assert.equal(shouldShowWebAccessGate(signedOut, web), true);
  assert.equal(shouldShowWebAccessGate({ currentUser: user }, web), false, 'con sesión no aparece');
  assert.equal(shouldShowWebAccessGate({ currentUser: user }, web), false, 'una sesión expirada (usuario sin token) la atiende ReauthDialog');
  assert.equal(shouldShowWebAccessGate(signedOut, { web: false, qaFixture: false }), false, 'nunca en Electron');
  assert.equal(shouldShowWebAccessGate(signedOut, { web: true, qaFixture: true }), false, 'nunca en las páginas de QA');
  assert.equal(isQaFixtureContext({ location: { pathname: '/scripts/qa/fixtures/runtimeFlow.html' } }), true);
  assert.equal(isQaFixtureContext({ location: { pathname: '/' }, __SOLARSIM_QA_FIXTURE__: true }), true);
  assert.equal(isQaFixtureContext({ location: { pathname: '/' } }), false);
  assert.equal(isQaFixtureContext(undefined), false);
  // Con el puente de Electron el runtime no es web, así que la puerta no se monta.
  g.window = { location: { origin: 'file://', pathname: '/index.html' }, electronAPI: {} };
  assert.equal(isWebRuntime(), false);
  assert.equal(shouldShowWebAccessGate(signedOut, { web: isWebRuntime(), qaFixture: isQaFixtureContext() }), false);
  g.window = { location: { origin: serverUrl, pathname: '/' } };
  assert.equal(shouldShowWebAccessGate(signedOut, { web: isWebRuntime(), qaFixture: isQaFixtureContext() }), true);
  // La puerta va en PlatformShell (src/main.tsx), no en App: las páginas de QA que montan App directamente no la ven.
  assert.ok(!readFileSync('src/App.tsx', 'utf8').includes('WebAccessGate'), 'App no monta la puerta');
  assert.ok(readFileSync('src/platform/PlatformShell.tsx', 'utf8').includes('<WebAccessGate />'));

  // ── Presentación: registro con el texto de AGENTS.md; oculto en staging.
  useSimulationStore.setState({ syncSettings: { serverUrl, authToken: null, currentUser: null, autoSyncEnabled: false, lastSyncTimestamp: null } });
  const production = renderToStaticMarkup(React.createElement(WebAccessGate));
  assert.ok(production.includes('Iniciar sesión'));
  assert.ok(production.includes('Crear una organización'), 'enlace secundario al registro');
  assert.match(production, /autocomplete="current-password"/i);
  assert.ok(WEB_REGISTER_NOTICE === 'Crea una organización nueva independiente; para unirte a una existente pide acceso a su administrador.');
  await loadWebRuntimeConfig({ fetchImpl: async () => json({ environment: 'staging', apiOrigin: 'same-origin', shareViewerOrigin: '' }) });
  const staging = renderToStaticMarkup(React.createElement(WebAccessGate));
  assert.ok(staging.includes('Entorno de pruebas'));
  assert.ok(!staging.includes('Crear una organización'), 'staging no ofrece registro público');
  assert.ok(staging.includes('Pide acceso al administrador'));
  delete g.window;
  resetRuntimeConfigForTests();

  // ── El login de la puerta (`loginUser`) no autoasigna proyectos ni clientes locales a la organización.
  const localProject = { ...structuredClone(initial.projects[0] ?? ({} as ProjectSimulation)), id: 'local-only-project', organizationId: undefined, syncServerUrl: undefined } as ProjectSimulation;
  const localClient = { id: 'local-only-client', name: 'Cliente local', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' } as unknown as ClientRecord;
  useSimulationStore.setState({
    syncSettings: { serverUrl, authToken: null, currentUser: null, autoSyncEnabled: false, lastSyncTimestamp: null },
    workspaceScope: 'local',
    organizationWorkspaces: {},
    projects: [localProject],
    clients: [localClient],
    loadOrganizationFeaturePolicy: async () => undefined,
    syncOrganizationCompanyProfile: async () => ({ success: true, message: 'QA' }),
    syncProjectsWithServer: async () => ({ success: true, message: 'QA' }),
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
  const after = useSimulationStore.getState();
  assert.equal(after.syncSettings.currentUser?.id, user.id);
  assert.equal(after.syncSettings.currentUser?.role, 'LECTOR', 'conserva el rol de la cuenta');
  assert.ok(!after.projects.some((p) => p.id === localProject.id), 'la propuesta local no entra en el espacio de la organización');
  assert.ok(!after.clients.some((c) => c.id === localClient.id), 'el cliente local no entra en el espacio de la organización');
  const archived = after.organizationWorkspaces.local;
  assert.ok(archived?.projects.some((p) => p.id === localProject.id && !p.organizationId), 'la propuesta local queda en su espacio, sin organización');
  assert.ok(archived?.clients?.some((c) => c.id === localClient.id), 'el cliente local queda en su espacio');
  assert.equal(shouldShowWebAccessGate(after.syncSettings, web), false, 'con sesión la puerta se retira');

  console.log('PASS: puerta web solo en web sin sesión, nunca en Electron ni QA; el login no autoasigna datos locales.');
} finally {
  delete g.window;
  resetRuntimeConfigForTests();
  useSimulationStore.setState(initial, true);
}
