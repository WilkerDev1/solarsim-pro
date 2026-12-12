/**
 * Cierre de sesión con cambios sin sincronizar: aviso con el recuento y sus tres salidas, vuelta a la puerta, y segunda
 * cuenta en el mismo equipo (los pendientes de la anterior se apartan por cuenta y vuelven con su autor). Transporte
 * sintético.
 */
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { useSimulationStore as store, flushSimulationStorePersistence } from '../store/useSimulationStore';
import { shouldShowAccessGate } from '../features/session/accessGate';
import { pendingChanges, pendingChangesText } from '../features/session/pendingChanges';
import { SignOutDialog, SignOutDialogView } from '../features/session/components/SignOutDialog';
import { registerPersistFlush } from '../store/persistence/persistFlush';
import { serializeSimulationStore } from '../store/persistence/serializeSimulationStore';
import { BENCHMARK_PROJECT } from '../engine/referenceCase';
import { featureScope } from '../../shared/applicationFeatures';
import type { ProjectSimulation } from '../types';
import { installSyntheticAccountsApi, sleep, until, withOnline } from './support/syntheticAccountsApi';

const serverUrl = 'https://cierre.example.invalid';
const org = 'org-cierre';
const scope = featureScope(serverUrl, org);
const api = installSyntheticAccountsApi(serverUrl, org, [
  { id: 'u-ana', name: 'Ana', email: 'ana@example.invalid', password: 'clave-ana-1', role: 'EDITOR' },
  { id: 'u-beto', name: 'Beto', email: 'beto@example.invalid', password: 'clave-beto-1', role: 'EDITOR' },
]);
const initial = { ...store.getState() };
/** React lee el estado inicial al renderizar en el servidor. */
const markup = (element: React.ReactElement) => { Object.assign(store.getInitialState(), store.getState()); return renderToStaticMarkup(element); };
const gate = () => shouldShowAccessGate(store.getState().syncSettings, store.getState().accessBootstrap, { qaFixture: false });
const project = (id: string, extra: Partial<ProjectSimulation> = {}) => ({ ...structuredClone(BENCHMARK_PROJECT), id, client: { ...BENCHMARK_PROJECT.client, name: id }, organizationId: org, syncServerUrl: serverUrl, version: 1, baseVersion: 1, syncStatus: 'synced', updatedAt: '2026-12-01T00:00:00.000Z', ...extra }) as ProjectSimulation;
const login = async (id: string) => {
  const u = api.user(id);
  assert.equal((await store.getState().loginUser(u.email, u.password)).success, true);
  if (store.getState().accessBootstrap?.status !== 'done') assert.deepEqual(await store.getState().runAccessBootstrap(), { status: 'done' });
  await until(() => !store.getState().isSyncing, 'sincronización tras entrar');
  await sleep(10);
};
const fresh = async () => {
  store.setState(initial, true);
  store.setState({ syncSettings: { serverUrl, authToken: null, currentUser: null, autoSyncEnabled: false, lastSyncTimestamp: null }, workspaceScope: 'local', organizationWorkspaces: {}, projects: [], activeProjectId: '', accessBootstrap: null, accessBootstrapRun: null, accessBlock: null, knownAccount: null, accountPending: {} });
  api.projects.clear(); api.pushes.length = 0; api.failPush = false; api.online = true;
  api.projects.set('compartida', project('compartida'));
  await login('u-ana');
  assert.deepEqual(store.getState().projects.map((p) => p.id), ['compartida']);
};
/** Ana edita la compartida y crea una propuesta y un cliente, sin sincronizar. */
const editAsAna = () => store.setState((s) => ({
  projects: [...s.projects.map((p) => (p.id === 'compartida' ? { ...p, client: { ...p.client, name: 'nota de Ana' }, syncStatus: 'pending' as const } : p)), project('nueva-ana', { syncStatus: 'pending', baseVersion: 0, version: undefined })],
  snapshotsByProject: { 'nueva-ana': [{ id: 's1', projectId: 'nueva-ana', versionNumber: 1, label: 'v1', type: 'manual', authorName: 'Ana', createdAt: '2026-12-01T00:00:00.000Z', systemCapacityKWp: 1, netInvestmentUSD: 1, panelCount: 1, data: project('nueva-ana') }] },
}));
const visible = () => store.getState().projects.map((p) => p.id).sort();

try {
  // ── Recuento puro.
  await fresh();
  assert.equal(pendingChanges(store.getState()).total, 0);
  store.setState((s) => ({
    projects: [...s.projects, project('a', { syncStatus: 'pending' }), project('b', { syncStatus: 'conflict' }), project('ajena', { organizationId: 'otra', syncStatus: 'pending' })],
    projectDeletionQueue: [{ scope, id: 'c', baseVersion: 1 }, { scope: 'otro', id: 'd', baseVersion: 1 }],
    clientChanges: { c1: { revision: 'r', ownerId: 'u-ana', baseVersion: 0 }, c2: { revision: 'r', ownerId: 'u-beto', baseVersion: 0 } },
    pricePending: { observations: [{ scope, userId: 'u-ana', id: 'o1' }, { scope, userId: 'u-beto', id: 'o2' }] as never, voids: [] },
  }));
  const count = pendingChanges(store.getState());
  assert.equal(count.total, 5);
  assert.deepEqual([count.projects, count.clients, count.prices], [3, 1, 1], 'solo lo propio de este espacio');
  assert.equal(pendingChangesText(count), '3 propuestas, 1 cliente y 1 precio');
  assert.equal(pendingChangesText({ ...count, projects: 1, clients: 0, prices: 0, total: 1 }), '1 propuesta');

  // ── Sin pendientes: cierra directo y vuelve a la puerta.
  await fresh();
  store.setState({ isSettingsModalOpen: true, activeView: 'clients-hub' });
  store.getState().requestSignOut();
  assert.equal(store.getState().signOutPrompt.open, false);
  assert.equal(store.getState().syncSettings.currentUser, null);
  assert.equal(gate(), true, 'a la puerta, no a una app local sin sesión');
  assert.equal(store.getState().isSettingsModalOpen, false, 'quien entre después no aterriza en la Configuración de la cuenta anterior');
  assert.equal(store.getState().activeView, 'dashboard');

  // ── Cancelar: no cambia nada.
  await fresh();
  editAsAna();
  store.getState().requestSignOut();
  assert.equal(store.getState().signOutPrompt.open, true);
  assert.ok(store.getState().syncSettings.currentUser, 'no cierra sin preguntar');
  store.getState().cancelSignOut();
  assert.equal(store.getState().signOutPrompt.open, false);
  assert.deepEqual(visible(), ['compartida', 'nueva-ana']);

  // ── Sincronizar y salir: sube todo y entonces cierra; si algo falla se queda dentro y lo dice.
  store.getState().requestSignOut();
  api.failPush = true;
  await store.getState().syncAndSignOut();
  assert.equal(store.getState().signOutPrompt.open, true);
  assert.ok(store.getState().syncSettings.currentUser);
  assert.match(store.getState().signOutPrompt.error ?? '', /2 cambios sin sincronizar/);
  api.failPush = false;
  await store.getState().syncAndSignOut();
  assert.equal(store.getState().syncSettings.currentUser, null);
  assert.equal(store.getState().signOutPrompt.open, false);
  assert.equal(api.projects.get('compartida')!.client.name, 'nota de Ana');
  assert.ok(api.projects.has('nueva-ana'));
  assert.equal(gate(), true);

  // Cancelar mientras sincroniza: termina de subir pero no cierra.
  await fresh();
  editAsAna();
  store.getState().requestSignOut();
  const running = store.getState().syncAndSignOut();
  assert.equal(store.getState().signOutPrompt.syncing, true);
  store.getState().cancelSignOut();
  await running;
  assert.ok(store.getState().syncSettings.currentUser, 'cancelar gana');

  // ── Salir y conservarlos: archivados en el equipo; con la misma cuenta vuelven y se suben.
  await fresh();
  editAsAna();
  store.getState().requestSignOut();
  store.getState().keepAndSignOut();
  assert.equal(store.getState().syncSettings.currentUser, null);
  assert.ok(store.getState().organizationWorkspaces[scope].projects.some((p) => p.id === 'nueva-ana'));
  assert.equal(api.pushes.length, 0);
  await login('u-ana');
  await until(() => api.projects.has('nueva-ana'), 'se suben al volver a entrar');
  assert.deepEqual(api.pushes.map((p) => p.userId), ['u-ana']);

  // Si el equipo no puede guardar, no se cierra: se avisa.
  await fresh();
  editAsAna();
  store.getState().requestSignOut();
  registerPersistFlush(() => false);
  store.getState().keepAndSignOut();
  assert.ok(store.getState().syncSettings.currentUser);
  assert.match(store.getState().signOutPrompt.error ?? '', /No se pudo guardar/);
  registerPersistFlush(flushSimulationStorePersistence);
  store.getState().cancelSignOut();

  // ── Segunda cuenta en el mismo equipo: no ve ni sube lo de Ana.
  await fresh();
  editAsAna();
  store.getState().requestSignOut();
  store.getState().keepAndSignOut();
  api.pushes.length = 0;
  await login('u-beto');
  assert.deepEqual(visible(), ['compartida'], 'sin la propuesta nueva de Ana');
  assert.equal(store.getState().projects[0].client.name, 'compartida', 'la compartida, como está en el servidor');
  assert.equal(store.getState().projects[0].syncStatus, 'synced');
  assert.equal(store.getState().snapshotsByProject['nueva-ana'], undefined);
  assert.equal(pendingChanges(store.getState()).total, 0);
  assert.equal(api.pushes.length, 0, 'Beto no firma cambios de Ana');
  assert.equal(Object.keys(store.getState().accountPending).length, 1, 'apartados en este equipo');
  assert.equal(Object.keys(serializeSimulationStore(store.getState()).accountPending).length, 1, 'también en disco');
  // Beto deja algo suyo y vuelve Ana: cada cual lo suyo.
  store.setState((s) => ({ projects: [...s.projects, project('nueva-beto', { syncStatus: 'pending', baseVersion: 0 })] }));
  store.getState().requestSignOut();
  store.getState().keepAndSignOut();
  await login('u-ana');
  await until(() => api.projects.has('nueva-ana'), 'Ana recupera y sube lo suyo');
  assert.ok(!visible().includes('nueva-beto'));
  assert.deepEqual([...new Set(api.pushes.map((p) => p.userId))], ['u-ana']);
  assert.equal(api.projects.get('compartida')!.client.name, 'nota de Ana');
  assert.equal(store.getState().snapshotsByProject['nueva-ana']?.length, 1, 'con su historial');
  store.getState().logoutUser();
  await login('u-beto');
  await until(() => api.projects.has('nueva-beto'), 'y Beto lo suyo');
  assert.equal(api.pushes.at(-1)!.userId, 'u-beto');
  assert.deepEqual(store.getState().accountPending, {}, 'nada queda apartado');

  // Directo desde la sesión caducada de Ana (sin cerrar sesión): igual.
  await fresh();
  editAsAna();
  store.setState((s) => ({ syncSettings: { ...s.syncSettings, authToken: null } }));
  api.pushes.length = 0;
  await login('u-beto');
  assert.deepEqual(visible(), ['compartida']);
  assert.equal(api.pushes.length, 0);

  // ── Diálogo.
  const base = { pending: count, canSync: true, reason: null, syncing: false, error: null, onSync() {}, onKeep() {}, onCancel() {} };
  const html = markup(React.createElement(SignOutDialogView, base));
  for (const text of ['Tienes 5 cambios sin sincronizar', '3 propuestas, 1 cliente y 1 precio', 'Sincronizar y salir', 'Salir y conservarlos en este equipo', 'Cancelar']) assert.ok(html.includes(text), text);
  const offline = markup(React.createElement(SignOutDialogView, { ...base, canSync: false, reason: 'Sin conexión: ahora no se pueden subir.' }));
  assert.ok(!offline.includes('Sincronizar y salir') && offline.includes('Sin conexión: ahora no se pueden subir.'));
  // Cuenta que pasó a LECTOR con cambios de cuando editaba: no puede subirlos, así que no se le ofrece.
  await fresh();
  editAsAna();
  const asReader = store.getState().syncSettings;
  store.setState({ syncSettings: { ...asReader, currentUser: { ...asReader.currentUser!, role: 'LECTOR' } }, signOutPrompt: { open: true, syncing: false, error: null } });
  const reader = await withOnline(true, () => markup(React.createElement(SignOutDialog)));
  assert.ok(reader.includes('Salir y conservarlos en este equipo'));
  assert.ok(!reader.includes('Sincronizar y salir') && reader.includes('Tu rol es Lector'), 'dice por qué');
  console.log('OK testSignOutPending');
} finally {
  store.setState(initial, true);
}
process.exit(0);
