// Suite consolidada «Platform and shell». Cada sección es una suite original (su nombre) con todas sus comprobaciones; el kit
// restaura store, fetch y localStorage entre secciones.
import { isolateStore, onReset, section, suite } from './support/testKitB';
import './support/cssStub';
import './support/assetStub';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import React, { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { UNLOAD_PROMPT, keepWindowOpenWithUnsavedChanges } from '../../electron/window/unloadPrompt';
import pkg from '../../package.json';
import type { AgentGrantSummary } from '../../shared/agentAccess';
import type { ElectronMcpApi, McpInvokeMessage, McpRendererSnapshot, McpServerStatus } from '../../shared/agentTools/bridge';
import type { AgentToolOutcome } from '../../shared/agentTools/types';
import { featureScope } from '../../shared/applicationFeatures';
import { UpdateModal } from '../components/common/UpdateModal';
import { shouldAutoCheckForUpdates, UPDATE_CHECK_INTERVAL_MS } from '../components/common/useAutoUpdateCheck';
import { UpdateAvailableBanner, UpdateBannerView, updateBannerModel } from '../components/dashboard/sidebar/UpdateAvailableBanner';
import { McpConnectionPanelView } from '../components/settings/sections/agents/McpConnectionPanel';
import { RemoteMcpPanelView, canIssueWriteScope, tokenReach, type RemoteMcpPanelViewProps } from '../components/settings/sections/agents/RemoteMcpPanel';
import { ROLE_MODULE_DEFAULTS } from '../../shared/permissions';
import { settingsEscapeCloses } from '../components/settings/settingsEscape';
import { BENCHMARK_PROJECT } from '../engine/referenceCase';
import { connectMcpBridge } from '../features/agentTools/mcpBridge';
import { buildMcpSnippets, MCP_TOKEN_PLACEHOLDER } from '../features/agentTools/mcpSnippets';
import { buildRemoteMcpSnippets, REMOTE_TOKEN_PLACEHOLDER } from '../features/agentTools/remoteMcpSnippets';
import { bootstrapForSignIn } from '../features/session/accessBootstrap';
import { shouldShowAccessGate } from '../features/session/accessGate';
import { sessionStatus } from '../features/session/cloudAccess';
import { LocalBackupLinkView } from '../features/session/components/AccessGate';
import { localBackupFileName, localBackupPayload, localWorkspaceBackup } from '../features/session/localWorkspaceBackup';
import { restoreShownView } from '../features/shell/restoreShownView';
import { confirmLeave, installerFailed, isLeaveGuarded, leaveToInstall, registerLeaveGuard, shownView, useGuardedView } from '../features/shell/viewLeaveGuard';
import { ReleaseNotes, releaseNotesMarkdown } from '../features/updates/releaseNotes';
import { STORAGE_QUOTA_TEXT, StorageQuotaNoticeView, WriterLockNoticeView } from '../platform/PlatformShell';
import { PRELOAD_RELOAD_WINDOW_MS, shouldReloadAfterPreloadError, PRELOAD_RELOAD_KEY, installPreloadErrorRecovery, preloadInBackground } from '../platform/preloadRecovery';
import { PRODUCTION_API_ORIGIN, SHARE_DISABLED_IN_RUNTIME_TEXT, getRuntimeConfig, getWebDefaultApiOrigin, isElectron, isRuntimeConfigFailed, isSharePublishingAllowedInRuntime, isWebRuntime, loadWebRuntimeConfig, pinnedApiOrigin, desktopApiOrigin, qaFixturesAllowedInBuild, resetRuntimeConfigForTests, resolveWebRuntimeConfig } from '../platform/runtime';
import { CLAIM_WRITER_KEY, WEB_WRITER_LOCK, acquireWebWriterLock, claimWriterInThisTab, getStorageHealth, getWriterLockStatus, isPersistenceSuspended, isQuotaExceededError, requestPersistentStorage, resetStorageGuardForTests, startWebWriterLock, subscribeStorageHealth, type LockManagerLike } from '../platform/webStorageGuard';
import { AgentAccessService } from '../services/agentAccessService';
import { CLIENT_IDENTITY_VALUE, resolveClientName } from '../services/clientIdentity';
import { ShareProposalService, DEFAULT_WORKER_URL } from '../services/shareProposalService';
import { SyncService, fetchWithSessionRetry } from '../services/syncService';
import { createDeferredJSONStorage, type TextStorage } from '../store/persistence/deferredStorage';
import { hydrateSimulationStore } from '../store/persistence/hydrateSimulationStore';
import { createPersistedDocumentAssets, persistedAssetsKey } from '../store/persistence/persistedDocumentAssets';
import { DEFAULT_AGENT_POLICY } from '../store/slices/agentSlice';
import type { AppView } from '../store/types';
import { useSimulationStore, flushSimulationStorePersistence } from '../store/useSimulationStore';
import type { ProjectSimulation, SyncSettings } from '../types';
import type { ProjectFolder } from '../types/folder';
import { assertGolden } from './support/golden';
import { fakeContainer, fakeWindow } from './support/mountedTree';
import { mustFinish } from './support/mustFinish';

const done = suite('Platform and shell');
isolateStore(useSimulationStore);
// La guarda de salida es estado de módulo: una sección no deja la vista protegida ni una instalación en curso.
onReset(() => { registerLeaveGuard(null); installerFailed(); });

// Dock principal de Inicio (`SolarCoreTreeSidebar`): prueba de caracterización. El cromo que comparte con el dock de
// Cotizaciones (marca, pie de cuenta, asa de ancho y clases del árbol) vive en piezas comunes; el marcado del dock
// principal debe quedar idéntico al de antes de extraerlas (copias doradas en `src/tests/golden/`).
// Regenerar a propósito:  UPDATE_GOLDEN=1 npm test -- SidebarChrome   y revisar el diff de git.
await section('SidebarChrome', async () => {
  // Import dinámico: el gancho de `assetStub` tiene que estar registrado antes de cargar el `.png` de la marca.
  const { SolarCoreTreeSidebar } = await import('../components/dashboard/sidebar/SolarCoreTreeSidebar');
  const { FoldersResumeGrid } = await import('../components/dashboard/FoldersResumeGrid');
  const folders: ProjectFolder[] = [
    { id: 'f-vip', name: 'Clientes VIP', color: '#3b82f6', createdAt: '2026-11-01T00:00:00.000Z' },
    { id: 'f-hidden', name: 'Archivo', hideFromGeneral: true, visibility: 'private', createdAt: '2026-11-02T00:00:00.000Z' },
  ];
  const project = (id: string, name: string, extra: Record<string, unknown> = {}) => ({ id, client: { name }, authorName: 'Ana Pérez', ...extra });
  const projects = [
    project('p-1', 'Residencial Vista Sol'),
    project('p-2', 'Clínica Santa Ana', { folderId: 'f-vip', authorName: 'Luis Gómez' }),
    project('p-3', 'Bodega oculta', { folderId: 'f-hidden' }),
    project('p-4', 'Propuesta borrada', { isDeleted: true }),
  ];
  const initial = { ...useSimulationStore.getState() };
  const syncServerSnapshot = () => Object.assign(useSimulationStore.getInitialState(), useSimulationStore.getState());
  const render = () => { syncServerSnapshot(); return `${renderToStaticMarkup(React.createElement(SolarCoreTreeSidebar))}\n`; };
  try {
    // Sin cuenta solo se monta detrás de la puerta: pie sin empresa ni acceso a la nube.
    useSimulationStore.setState({
      projects: projects as never, folders, folderChanges: {}, folderSyncFeedback: null, activeFolderId: null, activeTeamMemberFilter: null, isTrashActive: false,
      syncSettings: { ...initial.syncSettings, currentUser: null, authToken: null },
    });
    const local = render();
    assertGolden('solar-core-tree-sidebar-local.html', local, 'El dock principal en modo local');
    // Con sesión de ADMIN, una carpeta activa y un filtro de autor: botones de administrador, perfil y selección.
    useSimulationStore.setState({
      activeFolderId: 'f-vip', activeTeamMemberFilter: 'Luis Gómez',
      syncSettings: { ...initial.syncSettings, serverUrl: 'https://qa.example.invalid', authToken: 'synthetic', currentUser: { id: 'u-1', name: 'Ana Pérez', email: 'ana@example.invalid', role: 'ADMIN', organizationId: 'org' } },
    });
    const admin = render();
    assertGolden('solar-core-tree-sidebar-admin.html', admin, 'El dock principal con sesión de ADMIN');
    // Aviso de sincronización de carpetas y un conflicto con el servidor: aviso discreto y las dos resoluciones.
    useSimulationStore.setState({
      folderSyncFeedback: 'No se pudieron sincronizar las carpetas.',
      folderChanges: { 'f-vip': { baseVersion: 1, serverFolder: { ...folders[0], name: 'Clientes VIP (servidor)', version: 2 } } } as never,
    });
    assertGolden('solar-core-tree-sidebar-folder-sync.html', render(), 'El dock principal con avisos de carpetas');
    // Carpeta editada aquí y borrada en el servidor: se puede descartar o conservar como nueva; la de otra cuenta no se ofrece.
    useSimulationStore.setState({ folderChanges: { 'f-vip': { revision: 'r', ownerId: 'u-1', baseVersion: 1, serverDeleted: true } } });
    const deletedNotice = render();
    assert.match(deletedNotice, /La carpeta «[^»]+» se eliminó en el servidor y aquí tiene cambios sin enviar\./);
    assert.match(deletedNotice, />Descartar mi copia<.*>Conservar como carpeta nueva</);
    useSimulationStore.setState({ folderChanges: { 'f-vip': { revision: 'r', ownerId: 'otra', baseVersion: 1, serverDeleted: true } } });
    assert.doesNotMatch(render(), /se eliminó en el servidor/);
    // Conflicto de otra cuenta (borrada o cambiada en el servidor): ni el dock ni la cuadrícula de carpetas ofrecen editarla o
    // eliminarla; un ⓘ dice por qué. Las demás carpetas conservan sus controles.
    const grid = () => { syncServerSnapshot(); return renderToStaticMarkup(React.createElement(FoldersResumeGrid)); };
    const edits = (html: string) => (html.match(/title="Editar Carpeta"/g) ?? []).length;
    useSimulationStore.setState({ folderSyncFeedback: null, folderChanges: {} });
    assert.equal(edits(render()), 2);
    assert.match(grid(), /Editar carpeta Clientes VIP.*Eliminar carpeta Clientes VIP/);
    for (const conflict of [{ serverDeleted: true }, { serverFolder: { ...folders[0], version: 2 } }]) {
      useSimulationStore.setState({ folderChanges: { 'f-vip': { revision: 'r', ownerId: 'otra', baseVersion: 1, ...conflict } } });
      const [dock, cards] = [render(), grid()];
      assert.equal(edits(dock), 1, 'solo la otra carpeta se puede editar');
      assert.doesNotMatch(dock, /cambió en el servidor|Usar versión del servidor/, 'ni se ofrece resolver lo ajeno');
      assert.doesNotMatch(cards, /(Editar|Eliminar) carpeta Clientes VIP/);
      assert.match(cards, /Editar carpeta Archivo.*Eliminar carpeta Archivo/);
      for (const html of [dock, cards]) assert.match(html, /aria-label="Conflicto de otra cuenta en «Clientes VIP»".*Otra cuenta tiene cambios sin resolver en esta carpeta/);
      // Solo un ADMIN tiene la salida para la cuenta que no vuelve; el ⓘ se la menciona.
      for (const html of [dock, cards]) assert.match(html, /aria-label="Descartar los cambios de otra cuenta en «Clientes VIP»"/);
      for (const html of [dock, cards]) assert.match(html, /Como administrador puedes descartar sus cambios/);
      const admin = useSimulationStore.getState().syncSettings;
      useSimulationStore.setState({ syncSettings: { ...admin, currentUser: { ...admin.currentUser!, role: 'EDITOR' } } });
      for (const html of [render(), grid()]) {
        assert.match(html, /Conflicto de otra cuenta en «Clientes VIP»/);
        assert.doesNotMatch(html, /Descartar los cambios de otra cuenta|Como administrador/);
      }
      useSimulationStore.setState({ syncSettings: admin });
      useSimulationStore.setState({ folderChanges: { 'f-vip': { revision: 'r', ownerId: 'u-1', baseVersion: 1, ...conflict } } });
      assert.equal(edits(render()), 2, 'su dueño conserva los controles');
    }
    useSimulationStore.setState({ folderSyncFeedback: null, folderChanges: {} });
    // Propuestas que no suben por la carpeta de otra cuenta: el dock lo dice (la sincronización automática no muestra su
    // mensaje). Ni lo propio, que sale en la pasada siguiente, ni lo ya sincronizado, ni una cuenta de solo lectura.
    const held = /1 propuesta\(s\) sin subir:.*otra cuenta.*mueve la propuesta a otra carpeta/;
    const session = useSimulationStore.getState().syncSettings;
    for (const [ownerId, syncStatus, role, shown] of [['otra', 'pending', 'ADMIN', true], ['u-1', 'pending', 'ADMIN', false], ['otra', 'synced', 'ADMIN', false], ['otra', 'pending', 'LECTOR', false]] as const) {
      useSimulationStore.setState({
        projects: projects.map((p) => (p.id === 'p-2' ? { ...p, organizationId: 'org', syncStatus } : p)) as never,
        folderChanges: { 'f-vip': { revision: 'r', ownerId, baseVersion: 0 } },
        syncSettings: { ...session, currentUser: { ...session.currentUser!, role } },
      });
      assert.equal(held.test(render()), shown, `${ownerId}, ${syncStatus}, ${role}`);
    }
    useSimulationStore.setState({ projects: projects as never, folderChanges: {}, syncSettings: session });
    // Sin carpetas: estado vacío.
    useSimulationStore.setState({ folders: [], activeFolderId: null, activeTeamMemberFilter: null });
    assertGolden('solar-core-tree-sidebar-empty.html', render(), 'El dock principal sin carpetas');
    // Lo que el dock de Cotizaciones reutiliza debe salir de las piezas comunes, no de copias.
    const source = readFileSync(new URL('../components/dashboard/sidebar/SolarCoreTreeSidebar.tsx', import.meta.url), 'utf8');
    for (const piece of ['SidebarBrandHeader', 'SidebarAccountFooter', 'useResizableSidebar', 'SidebarResizeHandle', 'SidebarFolderSyncNotices'])
      assert.match(source, new RegExp(`<?${piece}\\b`), `SolarCoreTreeSidebar usa ${piece}`);
    assert.doesNotMatch(source, /electsunEmblem|Empresa y cuentas|Usar versión del servidor/, 'la marca, el pie y los avisos de carpetas no se duplican en el dock principal');
  } finally {
    useSimulationStore.setState(initial, true);
    syncServerSnapshot();
  }
});

await section('SettingsEscape', async () => {
  // «Esc = Volver a SolarSim» vive en la ventana: un Escape que nace dentro de un modal abierto (el <dialog> de ofertas,
  // la confirmación, un aria-modal) es de ese modal y no debe cerrar también Ajustes.
  const target = (insideModal: boolean) => ({ closest: (selector: string) => (insideModal && /dialog\[open\]/.test(selector) && /aria-modal/.test(selector) ? {} : null) });
  assert.equal(settingsEscapeCloses({ key: 'Escape', defaultPrevented: false, target: target(false) }), true, 'Escape en Ajustes vuelve a SolarSim');
  assert.equal(settingsEscapeCloses({ key: 'Escape', defaultPrevented: false, target: target(true) }), false, 'Escape escribiendo en «Agregar oferta» se queda en el diálogo');
  assert.equal(settingsEscapeCloses({ key: 'Escape', defaultPrevented: true, target: target(false) }), false, 'un control que ya atendió Escape (preventDefault) manda');
  assert.equal(settingsEscapeCloses({ key: 'Enter', defaultPrevented: false, target: target(false) }), false, 'otras teclas no cierran');
  assert.equal(settingsEscapeCloses({ key: 'Escape', defaultPrevented: false, target: null }), true, 'sin destino (ventana) cierra');
  assert.equal(settingsEscapeCloses({ key: 'Escape', defaultPrevented: false, target: {} }), true, 'destino sin closest (documento) cierra');
  const source = readFileSync('src/components/settings/SettingsWorkspace.tsx', 'utf8');
  assert.match(source, /if \(!settingsEscapeCloses\(event\)\) return;\s*if \(settingsEscapeAction\(\{ mobile, level \}\) === 'back'\) backRef\.current\(\);\s*else onClose\(\);/, 'Ajustes usa la regla general (en el móvil, Escape en una sección vuelve al índice)');
});

// Guarda común al salir de una vista con cambios sin guardar: cualquier escritura de `activeView` pasa por ella.
await section('ViewLeaveGuard', async () => {
  const finish = mustFinish('testViewLeaveGuard');
  const read = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8');
  /** Pregunta cuya respuesta da la prueba: `answer` falla si nadie preguntó. */
  function question() {
    let resolve: ((value: boolean) => void) | null = null;
    const state = {
      asked: 0,
      guard: () => { state.asked++; return new Promise<boolean>((done) => { resolve = done; }); },
      answer: (value: boolean) => { assert.ok(resolve, 'nadie preguntó'); resolve(value); resolve = null; },
    };
    return state;
  }
  async function run() {
    const listeners = fakeWindow();
    // ── 1. Sin guarda se navega como siempre ───────────────────────────────────────────────────────────────────────────
    assert.equal(isLeaveGuarded(), false);
    assert.equal(shownView('companies-hub', 'clients-hub'), 'clients-hub');
    assert.equal(await confirmLeave(), true);
    // ── 2. Con guarda: la vista se queda hasta que se responda; dos salidas seguidas comparten una sola pregunta ────────
    const draft = question();
    registerLeaveGuard(draft.guard);
    assert.equal(shownView('companies-hub', 'clients-hub'), 'companies-hub');
    const first = confirmLeave(), second = confirmLeave();
    assert.equal(draft.asked, 1);
    draft.answer(false);
    assert.deepEqual([await first, await second], [false, false]);
    const again = confirmLeave();
    assert.equal(draft.asked, 2, 'ya respondida, la siguiente salida vuelve a preguntar');
    draft.answer(true);
    assert.equal(await again, true);
    // Recargar o cerrar la pestaña avisa solo mientras haya cambios.
    assert.equal(listeners.length, 1);
    let prevented = 0;
    listeners[0]({ preventDefault: () => { prevented++; } });
    assert.equal(prevented, 1);
    registerLeaveGuard(null);
    assert.equal(listeners.length, 0);
    assert.equal(shownView('companies-hub', 'clients-hub'), 'clients-hub');
    // ── 3. El hook real: retiene la vista, la restaura al cancelar y suelta la guarda al salir ───────────────────────────
    const restored: AppView[] = [];
    let painted: AppView | undefined;
    const Probe = ({ requested }: { requested: AppView }) => { painted = useGuardedView(requested, (view) => { restored.push(view); }); return null; };
    const reactRoot = createRoot(fakeContainer());
    const request = (requested: AppView) => act(async () => { reactRoot.render(createElement(Probe, { requested })); });
    await request('companies-hub');
    const page = question();
    registerLeaveGuard(page.guard);
    await request('clients-hub');
    assert.deepEqual([painted, page.asked, restored], ['companies-hub', 1, []]);
    await act(async () => { page.answer(false); });
    assert.deepEqual([painted, restored, isLeaveGuarded()], ['companies-hub', ['companies-hub'], true], 'quedarse restaura la vista y sigue protegida');
    await request('companies-hub');
    await request('clients-hub');
    assert.equal(page.asked, 2);
    await act(async () => { page.answer(true); });
    assert.deepEqual([painted, restored.length, isLeaveGuarded()], ['clients-hub', 1, false], 'salir suelta la guarda y pinta la vista pedida');
    await act(async () => { reactRoot.unmount(); });
    // Lo que hace `App` al quedarse: la papelera es otra bandera y también vuelve a su sitio.
    useSimulationStore.setState({ activeView: 'dashboard', isTrashActive: true });
    restoreShownView('companies-hub');
    assert.deepEqual([useSimulationStore.getState().activeView, useSimulationStore.getState().isTrashActive], ['companies-hub', false]);
    const app = read('../App.tsx');
    assert.match(app, /const view = useGuardedView\(activeView, restoreShownView\)/);
    assert.ok(!/\{\(?activeView === /.test(app), 'ninguna vista se monta por `activeView` sin pasar por la guarda');
    // ── 4. Instalar una actualización pregunta ANTES de lanzar el instalador, y una sola vez ─────────────────────────────
    const order: string[] = [];
    const pending = question();
    const guard = () => { order.push('pregunta'); return pending.guard(); };
    const install = (result?: { success: boolean }) => async () => { order.push(`instala:${isLeaveGuarded() && listeners.length === 1 ? 'protegido' : 'sin proteger'}`); return result; };
    registerLeaveGuard(guard);
    const cancelled = leaveToInstall(install());
    assert.deepEqual(order, ['pregunta'], 'nada se instala antes de responder');
    pending.answer(false);
    await cancelled;
    assert.deepEqual([order, isLeaveGuarded(), listeners.length], [['pregunta'], true, 1], 'cancelar no instala y todo sigue protegido');
    // Si la instalación falla la app sigue abierta: el borrador vuelve a estar protegido, o no si ya no lo hay.
    const failing = async (during: () => void, outcome: () => Promise<{ success: boolean }>) => {
      const attempt = leaveToInstall(async () => { during(); return outcome(); });
      if (isLeaveGuarded()) pending.answer(true);
      await attempt.catch(() => undefined);
    };
    await failing(() => {}, async () => ({ success: false }));
    assert.deepEqual([isLeaveGuarded(), listeners.length], [true, 1]);
    await failing(() => {}, async () => { throw new Error('IPC'); });
    assert.deepEqual([isLeaveGuarded(), listeners.length], [true, 1]);
    await failing(() => registerLeaveGuard(null), async () => ({ success: false }));
    assert.deepEqual([isLeaveGuarded(), listeners.length], [false, 0], 'no resucita la guarda de una página cerrada');
    // En Linux `install()` dura lo que la descarga y la contraseña de Polkit, con la app abierta: la guarda no se suelta. Vale
    // para el borrador que ya había y para uno creado DESPUÉS de aceptar.
    for (const when of ['antes', 'después'] as const) {
      registerLeaveGuard(when === 'antes' ? guard : null);
      let finishInstall!: (result: { success: boolean }) => void;
      const slow = leaveToInstall(() => new Promise((resolve) => { finishInstall = resolve; }));
      if (when === 'antes') pending.answer(true);
      await new Promise((done) => setTimeout(done, 0));
      assert.ok(finishInstall, 'la instalación está en marcha');
      if (when === 'después') registerLeaveGuard(guard);
      assert.deepEqual([isLeaveGuarded(), listeners.length, shownView('companies-hub', 'clients-hub')], [true, 1, 'companies-hub'], `borrador de ${when}: la X y la navegación siguen protegidas`);
      const asked = pending.asked;
      const leaving = confirmLeave();
      assert.equal(pending.asked, asked + 1, `borrador de ${when}: salir pregunta`);
      pending.answer(false);
      assert.equal(await leaving, false);
      // Otro clic en instalar ni pregunta ni instala dos veces.
      await leaveToInstall(async () => { assert.fail('segunda instalación'); });
      assert.equal(pending.asked, asked + 1);
      // Polkit cancelado: nada se perdió y se puede volver a intentar.
      finishInstall({ success: false });
      await slow;
      assert.deepEqual([isLeaveGuarded(), listeners.length], [true, 1]);
    }
    // Dos clics seguidos: una pregunta y una instalación. El aviso del renderer sigue puesto: quien no pregunta al cerrar para
    // instalar es el proceso principal (testElectronQuitLifecycle).
    registerLeaveGuard(guard);
    order.length = 0;
    const twice = [leaveToInstall(install({ success: true })), leaveToInstall(install({ success: true }))];
    pending.answer(true);
    await Promise.all(twice);
    assert.deepEqual(order, ['pregunta', 'instala:protegido']);
    await leaveToInstall(install({ success: true }));
    assert.equal(order.length, 2, 'con el cierre en marcha no se instala otra vez');
    assert.deepEqual([isLeaveGuarded(), listeners.length], [true, 1]);
    // Windows: el instalador se lanzó (`success: true`) pero no llegó a cerrar la app (falta el archivo descargado) y el
    // actualizador emite «error» después: el botón de instalar tiene que volver a responder y el borrador seguir protegido.
    installerFailed();
    order.length = 0;
    const retry = leaveToInstall(install({ success: true }));
    pending.answer(true);
    await retry;
    assert.deepEqual(order, ['pregunta', 'instala:protegido'], 'tras el error del actualizador se puede volver a instalar');
    assert.deepEqual([isLeaveGuarded(), listeners.length], [true, 1], 'y el borrador sigue protegido');
    installerFailed();
    // Todos los disparadores de instalación pasan por ahí.
    const modal = read('../components/common/UpdateModal.tsx');
    for (const call of ['quitAndInstall', 'installLinuxPackage'])
      assert.deepEqual(modal.match(new RegExp(`.*electronAPI\\.${call}\\(`, 'g'))?.map((line) => /leaveToInstall\(\(\) =>/.test(line)), [true], call);
    // ── 5. Electron no pregunta por su cuenta (cancelaría el cierre en silencio): lo hace el proceso principal ───────────
    // El orden completo, con el proceso principal real, en testElectronQuitLifecycle.
    let handler!: (event: { preventDefault(): void }) => void;
    let choice = 0;
    const shown: unknown[] = [];
    keepWindowOpenWithUnsavedChanges({ on: (event, listener) => { assert.equal(event, 'will-prevent-unload'); handler = listener; } }, (options) => { shown.push(options); return choice; });
    let left = 0;
    handler({ preventDefault: () => { left++; } });
    assert.equal(left, 0, 'Cancelar deja la ventana abierta');
    choice = 1;
    handler({ preventDefault: () => { left++; } });
    assert.equal(left, 1, 'Salir sin guardar la cierra');
    assert.deepEqual(shown[0], UNLOAD_PROMPT);
    assert.deepEqual([UNLOAD_PROMPT.defaultId, UNLOAD_PROMPT.cancelId], [0, 0]);
    finish();
  }
  await run();
});

await section('UpdateAvailableBanner', async () => {
  // Sin actualización no hay aviso.
  for (const state of ['idle', 'checking', 'not-available', 'error'] as const) {
    assert.equal(updateBannerModel({ state, version: '2.7.4' }, null), null, `sin aviso en ${state}`);
  }
  const available = updateBannerModel({ state: 'available', version: '2.7.4' }, null);
  assert.equal(available?.kind, 'available');
  assert.match(available!.detail, /v2\.7\.4/);
  assert.equal(available!.dismissible, true);
  assert.equal(updateBannerModel({ state: 'available', version: '2.7.4' }, '2.7.4'), null, 'ocultado para esa versión');
  assert.equal(updateBannerModel({ state: 'available', version: '2.7.5' }, '2.7.4')?.kind, 'available', 'una versión nueva vuelve a avisar');
  assert.equal(updateBannerModel({ state: 'available' }, null)?.dismissible, false, 'sin versión no se ofrece ocultar');
  const downloading = updateBannerModel({ state: 'downloading', version: '2.7.4', progressPct: 42.6 }, '2.7.4');
  assert.equal(downloading?.kind, 'downloading', 'la descarga se ve aunque se ocultara el aviso');
  assert.equal(downloading!.progressPct, 43);
  assert.equal(downloading!.dismissible, false);
  assert.equal(updateBannerModel({ state: 'downloading', progressPct: 140 }, null)!.progressPct, 100);
  assert.equal(updateBannerModel({ state: 'downloaded', version: '2.7.4' }, null)?.kind, 'ready');
  assert.equal(updateBannerModel({ state: 'installing', version: '2.7.4' }, null)?.kind, 'ready');
  // La comprobación automática no pisa una actualización ya encontrada o en curso.
  for (const state of ['idle', 'not-available', 'error'] as const) assert.equal(shouldAutoCheckForUpdates(state), true, state);
  for (const state of ['checking', 'available', 'downloading', 'downloaded', 'installing'] as const) assert.equal(shouldAutoCheckForUpdates(state), false, state);
  assert.equal(UPDATE_CHECK_INTERVAL_MS, 6 * 60 * 60 * 1000);
  // Render: el aviso abre el modal (botón con nombre accesible) y solo «disponible» se puede ocultar.
  const noop = () => {};
  const html = renderToStaticMarkup(React.createElement(UpdateBannerView, { model: available!, onOpen: noop, onDismiss: noop }));
  assert.match(html, /aria-label="Actualización disponible: v2\.7\.4 lista para descargar\. Ver novedades"/);
  assert.match(html, /aria-label="Ocultar el aviso hasta la próxima versión"/);
  assert.match(html, /motion-safe:animate-ping/, 'pulso llamativo en el icono, sin animación con movimiento reducido');
  assert.doesNotMatch(html, /blur-\[6px\][^"]*animate-pulse/, 'el halo con desenfoque no se anima de forma continua');
  const progress = renderToStaticMarkup(React.createElement(UpdateBannerView, { model: downloading!, onOpen: noop, onDismiss: noop }));
  assert.match(progress, /width:43%/, 'barra de progreso');
  assert.doesNotMatch(progress, /Ocultar el aviso/, 'la descarga no se puede ocultar');
  useSimulationStore.setState({ updateInfo: { state: 'not-available' } });
  assert.equal(renderToStaticMarkup(React.createElement(UpdateAvailableBanner)), '', 'sin actualización no se pinta nada');
  useSimulationStore.setState({ updateInfo: { state: 'idle' } });
  // El proceso principal no deja que una búsqueda pise una descarga en curso.
  const handler = readFileSync('electron/updater/autoUpdaterHandler.ts', 'utf8');
  assert.match(handler, /ipcMain\.handle\('check-for-updates', async \(\) => \{(\s*\/\/[^\n]*\n)+\s*if \(BUSY_UPDATE_STATES\.has\(lastUpdateStatus\.state\)\)/, 'la guarda va antes de emitir «checking»');
  assert.match(handler, /Error downloading update[\s\S]{0,300}sendUpdateStatus\(\{ state: 'error'/, 'una descarga fallida libera la guarda');
});

// Las notas de la versión se pintan con formato (títulos, listas, negritas), vengan en Markdown o en HTML, y nunca como HTML crudo.
await section('ReleaseNotes', async () => {
  const markdown = '# SolarSim Pro 2.13.0\n\nHistorial **por proveedor**.\n\n## Historial de precios\n\n- Una **gráfica** nueva.\n- **Filtros**:\n  - periodo;\n  - moneda.\n';
  assert.equal(releaseNotesMarkdown(markdown), markdown.trim(), 'el Markdown pasa tal cual');
  const html = renderToStaticMarkup(React.createElement(ReleaseNotes, { notes: markdown, version: '2.13.0' }));
  assert.doesNotMatch(html, /SolarSim Pro 2\.13\.0/, 'el título con la versión no se repite');
  assert.doesNotMatch(html, /\*\*|## |^- /m, 'sin marcas de Markdown en bruto');
  assert.match(html, /<h5[^>]*>Historial de precios<\/h5>/);
  assert.match(html, /<p>Historial <strong[^>]*>por proveedor<\/strong>\.<\/p>/);
  assert.equal(html.match(/<li>/g)?.length, 4, 'cada viñeta (también las anidadas) es un elemento de lista');
  assert.match(renderToStaticMarkup(React.createElement(ReleaseNotes, { notes: markdown })), /SolarSim Pro 2\.13\.0/, 'sin versión, el título se conserva');
  // HTML de electron-updater: a Markdown, y lo demás (scripts, enlaces, atributos) se descarta.
  const fromHtml = releaseNotesMarkdown('<h2>Novedades</h2>\n<p>Precio <strong>genérico</strong> &amp; ofertas.<br>Otra línea</p><ul><li>Uno <code>x</code></li><li><a href="https://x.invalid" onclick="evil()">Dos</a></li></ul><script>alert(1)</script>');
  assert.equal(fromHtml, '## Novedades\n\nPrecio **genérico** & ofertas.\nOtra línea\n\n- Uno `x`\n- Dos');
  const rendered = renderToStaticMarkup(React.createElement(ReleaseNotes, { notes: '<p>Hola <img src=x onerror="evil()"> <b>mundo</b></p>' }));
  assert.doesNotMatch(rendered, /<img|onerror|<script/, 'nunca HTML de las notas');
  assert.match(rendered, /Hola\s+<strong[^>]*>mundo<\/strong>/);
  assert.equal(releaseNotesMarkdown('Texto con a < b y c > d'), 'Texto con a < b y c > d', 'un texto con < no es HTML');
  // Referencias numéricas fuera de Unicode (nota remota mal formada): nunca una excepción al pintar, sino el texto neutro.
  assert.equal(releaseNotesMarkdown('<p>Ca&#241;a &#xF1; &#128640;</p>'), 'Caña ñ 🚀', 'las válidas se decodifican');
  const modal = (releaseNotes: string) => {
    Object.assign(useSimulationStore.getInitialState(), { isUpdateModalOpen: true, updateInfo: { state: 'available', version: '9.9.9', releaseNotes } });
    return renderToStaticMarkup(React.createElement(UpdateModal));
  };
  assert.match(modal('<p>Nota buena</p>'), /Novedades de la versión.*Nota buena/s);
  for (const bad of ['<p>&#1114112;</p>', '<p>Hola &#x110000;</p>', '<p>&#99999999999999999999;</p>', '<p>&#xD800;</p>', '<p>&#0;</p>']) {
    assert.equal(releaseNotesMarkdown(bad), '', bad);
    const shown = modal(bad);
    assert.match(shown, /Hay una versión nueva de SolarSim Pro\./, bad);
    assert.doesNotMatch(shown, /Novedades de la versión/, bad);
  }
});

await section('PlatformRuntime', async () => {
  const STAGING = 'https://staging.example.invalid';
  const user = { id: 'web-user', name: 'QA', email: 'qa@example.invalid', organizationId: 'web-org', role: 'EDITOR' as const };
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const g = globalThis as { window?: unknown };
  const setWindow = (value: unknown) => { if (value === undefined) delete g.window; else g.window = value; };
  const initial = useSimulationStore.getState();
  try {
    // ── Node (scripts, tsx): ni Electron ni navegador. La identidad sigue siendo la del escritorio.
    assert.equal(isElectron(), false);
    assert.equal(isWebRuntime(), false);
    assert.equal(CLIENT_IDENTITY_VALUE, `desktop/${pkg.version}`);
    assert.equal(resolveClientName({ electron: true, viteClient: undefined, browser: true }), 'desktop', 'Electron es desktop');
    assert.equal(resolveClientName({ electron: true, viteClient: 'web', browser: true }), 'desktop', 'el puente de Electron manda');
    assert.equal(resolveClientName({ electron: false, viteClient: 'web', browser: false }), 'web', 'compilación web');
    assert.equal(resolveClientName({ electron: false, viteClient: undefined, browser: true }), 'web', 'navegador sin Electron');
    assert.equal(resolveClientName({ electron: false, viteClient: undefined, browser: false }), 'desktop', 'scripts de Node');
    // Sin archivo ni navegador no se consulta nada y vale producción.
    let calls = 0;
    assert.equal((await loadWebRuntimeConfig({ fetchImpl: async () => { calls++; return json({}); } })).apiOrigin, null);
    assert.equal(calls, 0);
    assert.equal(getWebDefaultApiOrigin(), PRODUCTION_API_ORIGIN);
    assert.equal(SyncService.cleanUrl(''), PRODUCTION_API_ORIGIN);
    // ── Interpretación pura de /runtime-config.json.
    assert.deepEqual(resolveWebRuntimeConfig({ schema: 1, environment: 'staging', apiOrigin: 'same-origin', shareViewerOrigin: '' }, STAGING), { environment: 'staging', apiOrigin: STAGING, shareViewerOrigin: '' });
    assert.deepEqual(resolveWebRuntimeConfig({ schema: 1, environment: 'production', apiOrigin: 'none' }, STAGING), { environment: 'production', apiOrigin: null, shareViewerOrigin: null });
    assert.deepEqual(resolveWebRuntimeConfig({ environment: 'production', apiOrigin: 'https://api.example.invalid/', shareViewerOrigin: 'https://viewer.example.invalid//' }, STAGING), { environment: 'production', apiOrigin: 'https://api.example.invalid', shareViewerOrigin: 'https://viewer.example.invalid' });
    assert.equal(resolveWebRuntimeConfig({ apiOrigin: 'http://api.example.invalid' }, STAGING).apiOrigin, null, 'http fuera de loopback se ignora');
    assert.equal(resolveWebRuntimeConfig({ apiOrigin: 'http://127.0.0.1:8787' }, STAGING).apiOrigin, 'http://127.0.0.1:8787');
    assert.equal(resolveWebRuntimeConfig({ apiOrigin: 'https://user:pw@api.example.invalid' }, STAGING).apiOrigin, null, 'sin credenciales');
    assert.equal(resolveWebRuntimeConfig({ apiOrigin: 'https://api.example.invalid/?x=1' }, STAGING).apiOrigin, null, 'sin consulta');
    assert.deepEqual(resolveWebRuntimeConfig({ environment: 'qa', apiOrigin: 42, shareViewerOrigin: 'javascript:alert(1)' }, STAGING), { environment: null, apiOrigin: null, shareViewerOrigin: null });
    assert.deepEqual(resolveWebRuntimeConfig(['nope'], STAGING), { environment: null, apiOrigin: null, shareViewerOrigin: null });
    // ── Navegador: staging con API en el mismo origen y el visor deshabilitado.
    setWindow({ location: { origin: STAGING } });
    assert.equal(isWebRuntime(), true);
    const requested: string[] = [];
    const staging = await loadWebRuntimeConfig({ fetchImpl: async (url) => { requested.push(String(url)); return json({ environment: 'staging', apiOrigin: 'same-origin', shareViewerOrigin: '' }); } });
    assert.deepEqual(requested, ['/runtime-config.json']);
    assert.deepEqual(staging, { kind: 'web', environment: 'staging', apiOrigin: STAGING, shareViewerOrigin: '', source: 'file' });
    assert.equal(pinnedApiOrigin(), STAGING);
    assert.equal(getWebDefaultApiOrigin(), STAGING);
    assert.equal(SyncService.cleanUrl(''), STAGING, 'sin URL, el origen fijado y nunca producción');
    assert.equal(isSharePublishingAllowedInRuntime(), false);
    const shared = await ShareProposalService.shareProposal({} as never, {} as never);
    assert.deepEqual(shared, { success: false, error: SHARE_DISABLED_IN_RUNTIME_TEXT });
    // Hidratación: lo guardado de producción con sesión pasa a staging y suelta la sesión ajena.
    const stored = () => ({ ...useSimulationStore.getState(), workspaceScope: '', validateSession: async () => ({ valid: false }) }) as ReturnType<typeof useSimulationStore.getState>;
    const fromProduction = { ...stored(), syncSettings: { serverUrl: PRODUCTION_API_ORIGIN, authToken: 'prod-token', currentUser: user, autoSyncEnabled: true, lastSyncTimestamp: 'x' } };
    hydrateSimulationStore(fromProduction);
    assert.equal(fromProduction.syncSettings.serverUrl, STAGING);
    assert.equal(fromProduction.syncSettings.authToken, null);
    assert.equal(fromProduction.syncSettings.currentUser, null);
    assert.equal(fromProduction.workspaceScope, 'local');
    assert.equal(fromProduction.accessBootstrap, null, 'sesión ajena soltada: vuelve a la puerta de acceso');
    // Lo guardado ya en staging conserva la sesión; una URL vacía o retirada va a staging, no a producción.
    const fromStaging = { ...stored(), syncSettings: { serverUrl: `${STAGING}/`, authToken: 'stg-token', currentUser: user, autoSyncEnabled: true, lastSyncTimestamp: null } };
    hydrateSimulationStore(fromStaging);
    assert.equal(fromStaging.syncSettings.serverUrl, STAGING);
    assert.equal(fromStaging.syncSettings.authToken, 'stg-token');
    assert.equal(fromStaging.syncSettings.currentUser?.id, user.id);
    for (const legacy of ['', 'https://api.electsun.com']) {
      const state = { ...stored(), syncSettings: { serverUrl: legacy, authToken: 'legacy-prod-token', currentUser: user, autoSyncEnabled: true, lastSyncTimestamp: 'x' } };
      hydrateSimulationStore(state);
      assert.equal(state.syncSettings.serverUrl, STAGING, `URL retirada «${legacy}»`);
      assert.equal(state.syncSettings.authToken, null, `URL retirada «${legacy}» debe soltar token de producción`);
      assert.equal(state.syncSettings.currentUser, null, `URL retirada «${legacy}» debe soltar usuario de producción`);
      assert.equal(state.workspaceScope, 'local', `URL retirada «${legacy}» debe cambiar espacio`);
    }
    // Ajustes no desvía la sesión a otro servidor.
    useSimulationStore.setState({ syncSettings: { serverUrl: STAGING, authToken: null, currentUser: null, autoSyncEnabled: false, lastSyncTimestamp: null } });
    useSimulationStore.getState().setSyncSettings({ serverUrl: PRODUCTION_API_ORIGIN });
    assert.equal(useSimulationStore.getState().syncSettings.serverUrl, STAGING);
    // Las llamadas a la API del mismo origen llevan la identidad del cliente.
    const headers: (string | null)[] = [];
    globalThis.fetch = async (_url, init) => { headers.push(new Headers(init?.headers).get('X-SolarSim-Client')); return json({ success: true }); };
    await fetchWithSessionRetry(`${STAGING}/api/sync/pull`, { method: 'POST', headers: { Authorization: 'Bearer stg' } });
    await SyncService.login('', user.email, 'secreto-sintetico');
    assert.deepEqual(headers, [CLIENT_IDENTITY_VALUE, CLIENT_IDENTITY_VALUE]);
    // ── Origen explícito y visor propio.
    await loadWebRuntimeConfig({ fetchImpl: async () => json({ environment: 'production', apiOrigin: 'https://api.example.invalid/', shareViewerOrigin: 'https://viewer.example.invalid' }) });
    assert.equal(pinnedApiOrigin(), 'https://api.example.invalid');
    assert.equal(isSharePublishingAllowedInRuntime(), true);
    assert.equal(ShareProposalService.getWorkerUrl(), 'https://viewer.example.invalid');
    // ── Fallback seguro: sin archivo (404), HTML del servidor de desarrollo, JSON roto o red caída.
    for (const [label, fetchImpl] of [
      ['404', async () => new Response('no', { status: 404 })],
      ['html', async () => new Response('<!doctype html><html></html>', { status: 200, headers: { 'Content-Type': 'text/html' } })],
      ['json roto', async () => new Response('{', { status: 200 })],
      ['red', async () => { throw new TypeError('offline'); }],
    ] as const) {
      const config = await loadWebRuntimeConfig({ fetchImpl: fetchImpl as typeof fetch });
      assert.equal(config.source, 'fallback', label);
      assert.equal(config.apiOrigin, null, label);
      assert.equal(getWebDefaultApiOrigin(), PRODUCTION_API_ORIGIN, label);
      assert.equal(isSharePublishingAllowedInRuntime(), true, label);
      assert.equal(ShareProposalService.getWorkerUrl(), DEFAULT_WORKER_URL, label);
    }
    // Un archivo que no responde a tiempo en modo desarrollo no detiene el arranque.
    const slow = await loadWebRuntimeConfig({ timeoutMs: 20, strict: false, fetchImpl: (async (_url: string, init?: RequestInit) => new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('timeout'))))) as typeof fetch });
    assert.equal(slow.source, 'fallback');
    assert.equal(isRuntimeConfigFailed(), false);
    // En compilación web estricta (`strict: true`), un fallo de `/runtime-config.json` cierra el arranque: nunca cae a producción ni habilita el visor.
    const strictFailed = await loadWebRuntimeConfig({ strict: true, fetchImpl: async () => new Response('boom', { status: 503 }) });
    assert.equal(strictFailed.source, 'failed');
    assert.equal(isRuntimeConfigFailed(), true);
    assert.equal(isSharePublishingAllowedInRuntime(), false, 'fallo cerrado: no habilita publicar al visor');
    const strictTimeout = await loadWebRuntimeConfig({ strict: true, timeoutMs: 20, fetchImpl: (async (_url: string, init?: RequestInit) => new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('timeout'))))) as typeof fetch });
    assert.equal(strictTimeout.source, 'failed');
    assert.equal(isRuntimeConfigFailed(), true);
    // ── Electron: nunca consulta /runtime-config.json; el servidor queda fijado en producción (como la web con apiOrigin).
    setWindow({ location: { origin: 'file://' }, electronAPI: { checkForUpdates: async () => ({ success: true }) } });
    assert.equal(isElectron(), true);
    assert.equal(isWebRuntime(), false);
    calls = 0;
    const electron = await loadWebRuntimeConfig({ fetchImpl: async () => { calls++; return json({ apiOrigin: 'same-origin', shareViewerOrigin: '' }); } });
    assert.equal(calls, 0);
    assert.equal(electron.kind, 'electron');
    assert.equal(pinnedApiOrigin(), PRODUCTION_API_ORIGIN, 'Electron fija producción: el usuario no puede cambiar el servidor');
    assert.equal(getWebDefaultApiOrigin(), PRODUCTION_API_ORIGIN);
    // Override solo de desarrollo/QA (variable de compilación); en una compilación de producción se ignora.
    assert.equal(desktopApiOrigin({ DEV: true, MODE: 'development', VITE_SOLARSIM_DESKTOP_API_ORIGIN: 'http://localhost:8787/' }), 'http://localhost:8787');
    assert.equal(desktopApiOrigin({ DEV: false, MODE: 'qa', VITE_SOLARSIM_DESKTOP_API_ORIGIN: 'https://qa.example.invalid' }), 'https://qa.example.invalid');
    assert.equal(desktopApiOrigin({ DEV: false, MODE: 'production', VITE_SOLARSIM_DESKTOP_API_ORIGIN: 'https://otro.example.invalid' }), PRODUCTION_API_ORIGIN, 'npm run build ignora el override');
    assert.equal(desktopApiOrigin({ DEV: true, VITE_SOLARSIM_DESKTOP_API_ORIGIN: 'http://10.0.0.5:3000' }), PRODUCTION_API_ORIGIN, 'http fuera de loopback no vale');
    assert.equal(desktopApiOrigin(undefined), PRODUCTION_API_ORIGIN);
    assert.equal(qaFixturesAllowedInBuild({ DEV: true, MODE: 'development' }), true);
    assert.equal(qaFixturesAllowedInBuild({ DEV: false, MODE: 'qa' }), true);
    assert.equal(qaFixturesAllowedInBuild({ DEV: false, MODE: 'production' }), false, 'npm run build');
    assert.equal(qaFixturesAllowedInBuild({ DEV: false, MODE: 'web' }), false, 'npm run build:web');
    assert.equal(qaFixturesAllowedInBuild(undefined), false);
    // `vite build` lanzado con NODE_ENV=development deja DEV=true pero MODE='production'/'web': sigue siendo producción.
    assert.equal(qaFixturesAllowedInBuild({ DEV: true, MODE: 'production' }), false, 'NODE_ENV=development npm run build');
    assert.equal(qaFixturesAllowedInBuild({ DEV: true, MODE: 'web' }), false, 'NODE_ENV=development npm run build:web');
    assert.equal(desktopApiOrigin({ DEV: true, MODE: 'production', VITE_SOLARSIM_DESKTOP_API_ORIGIN: 'http://localhost:8787' }), PRODUCTION_API_ORIGIN, 'NODE_ENV=development npm run build ignora el override');
    assert.equal(isSharePublishingAllowedInRuntime(), true);
    assert.equal(getRuntimeConfig().kind, 'electron');
    // ── Recarga tras un despliegue web: una vez, con guardia anti-bucle.
    const now = 1_000_000;
    assert.equal(shouldReloadAfterPreloadError(now, null), true);
    assert.equal(shouldReloadAfterPreloadError(now, 'basura'), true);
    assert.equal(shouldReloadAfterPreloadError(now, String(now - 1000)), false, 'recargó hace poco: no hay bucle');
    assert.equal(shouldReloadAfterPreloadError(now, String(now - PRELOAD_RELOAD_WINDOW_MS)), true);
    // ── Guarda: el renderer pregunta a src/platform/runtime.ts y no lee el puente de Electron por su cuenta.
    const walk = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
      const file = path.join(dir, name);
      return statSync(file).isDirectory() ? walk(file) : /\.tsx?$/.test(name) ? [file] : [];
    });
    const offenders = walk('src').filter((file) => !file.startsWith(path.join('src', 'tests')) && file !== path.join('src', 'platform', 'runtime.ts'))
      .filter((file) => /window\??\.electronAPI\b/.test(readFileSync(file, 'utf8').replace(/^\s*(\/\*|\*|\/\/).*$/gm, '')));
    assert.deepEqual(offenders, [], 'usar getElectronBridge()/isElectron() de src/platform/runtime.ts');
  } finally {
    setWindow(undefined);
    resetRuntimeConfigForTests();
    useSimulationStore.setState(initial, true);
  }
});

/**
 * Recarga tras un despliegue (`vite:preloadError`): solo si el servidor responde con la aplicación y no hay nada que perder.
 * Sin red, por un fallo de la precarga de fondo o con cambios sin guardar, recargar cambiaría la página por un error del
 * navegador y borraría lo escrito. Ventana sintética, sin red.
 */
await section('PreloadRecovery', async () => {
  type Served = Response | Error | (() => Response | Promise<Response>);
  const page = (body = '<!doctype html><div id="root"></div>', init: ResponseInit = {}) => new Response(body, { status: 200, headers: { 'Content-Type': 'text/html' }, ...init });
  function browser(served: Served = page()) {
    const target = new EventTarget() as EventTarget & Record<string, unknown>;
    const stored = new Map<string, string>();
    const seen: { reloads: number; requests: Array<[string, RequestInit | undefined]>; stored: typeof stored } = { reloads: 0, requests: [], stored };
    Object.assign(target, {
      navigator: { onLine: true },
      document: { baseURI: 'https://web.example.invalid/' },
      location: { reload: () => { seen.reloads++; } },
      sessionStorage: { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => void stored.set(key, value) },
      fetch: async (url: string, init?: RequestInit) => { seen.requests.push([String(url), init]); if (served instanceof Error) throw served; return typeof served === 'function' ? served() : served; },
    });
    installPreloadErrorRecovery(target as never);
    /** Como Vite: avisa y, si nadie lo evita, el error sigue hasta quien pidió el chunk. */
    const chunkFails = () => {
      const error = new TypeError('Failed to fetch dynamically imported module');
      const event = Object.assign(new Event('vite:preloadError', { cancelable: true }), { payload: error });
      target.dispatchEvent(event);
      return event.defaultPrevented ? Promise.resolve(undefined) : Promise.reject(error);
    };
    return { target, seen, chunkFails };
  }
  const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
  /** Lo que hace una vista diferida: el error llega a su límite (ErrorBoundary). */
  const open = async (app: ReturnType<typeof browser>) => { const failed = await app.chunkFails().then(() => false, () => true); await settle(); return failed; };
  try {
    // Despliegue de verdad: abrir una vista cuyo chunk ya no existe recarga una vez, tras comprobar que hay aplicación.
    const deployed = browser();
    await open(deployed);
    assert.equal(deployed.seen.reloads, 1);
    assert.equal(deployed.seen.requests.length, 1);
    assert.equal(deployed.seen.requests[0][0], 'https://web.example.invalid/index.html');
    assert.equal(deployed.seen.requests[0][1]?.cache, 'no-store', 'la copia en caché no prueba que haya red');
    await open(deployed);
    assert.equal(deployed.seen.reloads, 1, 'sin bucle: una sola vez por minuto');
    // La precarga de fondo no la pidió nadie: si falla, nadie pierde la página.
    const background = browser();
    await preloadInBackground(background.chunkFails);
    await settle();
    assert.deepEqual([background.seen.reloads, background.seen.requests.length, background.seen.stored.size], [0, 0, 0]);
    await open(background);
    assert.equal(background.seen.reloads, 1, 'al abrirla de verdad sí');
    // Sin red, avise el navegador o no.
    const offline = browser();
    offline.target.navigator = { onLine: false };
    assert.equal(await open(offline), true, 'el error llega a su límite en vez de perderse');
    assert.deepEqual([offline.seen.reloads, offline.seen.requests.length, offline.seen.stored.get(PRELOAD_RELOAD_KEY)], [0, 0, undefined]);
    const dead = browser(new TypeError('Failed to fetch'));
    await open(dead);
    assert.deepEqual([dead.seen.reloads, dead.seen.stored.size], [0, 0], 'onLine miente a menudo: manda la petición, y no gasta el intento');
    for (const [served, why] of [[page('', { status: 503 }), 'un servidor caído no es un despliegue'], [page('{}', { headers: { 'Content-Type': 'application/json' } }), 'ni una respuesta que no es la aplicación']] as const) {
      const down = browser(served);
      await open(down);
      assert.equal(down.seen.reloads, 0, why);
    }
    // Con cambios sin guardar manda la guarda de salida, también si se escribió mientras se comprobaba.
    const guarded = browser();
    registerLeaveGuard(async () => true);
    await open(guarded);
    assert.deepEqual([guarded.seen.reloads, guarded.seen.requests.length], [0, 0]);
    registerLeaveGuard(null);
    let answer: (response: Response) => void = () => {};
    const typing = browser(() => new Promise<Response>((resolve) => { answer = resolve; }));
    await open(typing);
    registerLeaveGuard(async () => true);
    answer(page());
    await settle();
    assert.equal(typing.seen.reloads, 0);
    registerLeaveGuard(null);
    // Varios chunks a la vez: una comprobación y una recarga.
    const several = browser();
    await Promise.allSettled([several.chunkFails(), several.chunkFails(), several.chunkFails()]);
    await settle();
    assert.deepEqual([several.seen.requests.length, several.seen.reloads], [1, 1]);
    // Sin sessionStorage no hay guardia contra bucles: no se recarga.
    const blocked = browser();
    blocked.target.sessionStorage = { getItem: () => { throw new Error('bloqueado'); }, setItem: () => { throw new Error('bloqueado'); } };
    await open(blocked);
    assert.equal(blocked.seen.reloads, 0);
  } finally {
    registerLeaveGuard(null);
  }
});

await section('PersistQuotaFallback', async () => {
  /**
   * Cerca del límite de almacenamiento, la primera escritura colapsada no puede guardar antes la clave de imágenes
   * (el blob anterior en línea sigue ocupando su espacio). Esa falla nunca puede impedir guardar el estado: se escribe
   * en línea (lo que había) y la siguiente reescritura vuelve a intentar colapsar cuando el blob principal ya libera
   * espacio. Sin esto, cada edición posterior a la actualización se perdía al reiniciar.
   */
  const NAME = 'qa-quota-storage';
  const sha = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
  const logo = (seed: number) => `data:image/png;base64,${`Q${seed}`.repeat(75_000)}`; // ~150 KB
  const logos = [0, 1, 2].map(logo);
  const projects = (name0: string) => Array.from({ length: 4 }, (_, i) => ({
    id: `p${i}`, client: { name: i === 0 ? name0 : `P${i}` },
    customization: { coverLogoBase64: logos[i % 3], headerLogoBase64: logos[(i + 1) % 3] },
  }));
  function quotaStorage(limit: number) {
    const map = new Map<string, string>();
    const used = () => [...map.values()].reduce((sum, v) => sum + v.length, 0);
    return {
      map,
      storage: {
        getItem: (k: string) => map.get(k) ?? null,
        setItem: (k: string, v: string) => {
          if (used() - (map.get(k)?.length ?? 0) + v.length > limit) { const e = new Error('quota'); e.name = 'QuotaExceededError'; throw e; }
          map.set(k, v);
        },
        removeItem: (k: string) => { map.delete(k); },
      },
    };
  }
  async function run() {
    // Blob antiguo en línea (formato anterior) que ocupa casi todo el espacio disponible.
    const backing = quotaStorage(1_500_000); // cabe el blob (~1.2 M), no el blob más la clave de imágenes (~0.45 M)
    backing.map.set(NAME, JSON.stringify({ state: { projects: projects('P0') }, version: 0 }));
    assert.ok(backing.map.get(NAME)!.length > 600_000, 'blob antiguo grande');
    const assets = createPersistedDocumentAssets({ hash: async (text) => sha(text) });
    const storage = createDeferredJSONStorage<any>(() => backing.storage, 5, assets);
    const hydrated = storage.getItem(NAME) as any;
    await assets.settled();
    // Edición del usuario: debe guardarse aunque la clave de imágenes no quepa todavía.
    storage.setItem(NAME, { state: { ...hydrated.state, projects: projects('P0 EDITADO') }, version: 0 });
    assert.doesNotThrow(() => storage.flush(), 'la escritura no falla por la clave de imágenes');
    const saved = JSON.parse(backing.map.get(NAME)!).state;
    assert.equal(saved.projects[0].client.name, 'P0 EDITADO', 'la edición queda guardada');
    assert.equal(saved.projects[0].customization.coverLogoBase64, logos[0], 'sin imágenes guardadas, siguen en línea (nunca una referencia sin activo)');
    // Otro arranque: todo idéntico.
    const again = createDeferredJSONStorage<any>(() => backing.storage, 5, createPersistedDocumentAssets({ hash: async (text) => sha(text) }));
    assert.deepEqual((again.getItem(NAME) as any).state.projects, projects('P0 EDITADO'));
    // Con espacio suficiente, la reescritura siguiente colapsa y libera espacio.
    const roomy = quotaStorage(10_000_000);
    roomy.map.set(NAME, backing.map.get(NAME)!);
    const assets2 = createPersistedDocumentAssets({ hash: async (text) => sha(text) });
    const storage2 = createDeferredJSONStorage<any>(() => roomy.storage, 5, assets2);
    const h2 = storage2.getItem(NAME) as any;
    await assets2.settled();
    storage2.rewrite(NAME, { state: h2.state, version: 0 });
    storage2.flush();
    assert.ok(roomy.map.has(persistedAssetsKey(NAME)), 'con espacio: clave de imágenes escrita');
    assert.ok(roomy.map.get(NAME)!.length < 10_000, 'con espacio: blob principal colapsado');
  }
  await run();
});

await section('WebStorageSafety', async () => {
  const quotaError = () => Object.assign(new Error('The quota has been exceeded.'), { name: 'QuotaExceededError', code: 22 });
  const memory = () => {
    const data = new Map<string, string>();
    let failWith: (() => Error) | null = null;
    const storage: TextStorage & { data: Map<string, string>; fail: (make: (() => Error) | null) => void } = {
      data,
      fail: (make) => { failWith = make; },
      getItem: (key) => data.get(key) ?? null,
      setItem: (key, value) => { if (failWith) throw failWith(); data.set(key, value); },
      removeItem: (key) => { data.delete(key); },
    };
    return storage;
  };
  const value = (n: number) => ({ state: { n }, version: 1 });
  /** Web Locks simulado: un cerrojo exclusivo que otra «pestaña» puede tener o robar. */
  function fakeLocks() {
    let holder: { reject: (error: Error) => void } | null = null;
    const requests: { name: string; options: Record<string, unknown> }[] = [];
    const manager: LockManagerLike & { heldByOtherTab: () => void; stealFromThisTab: () => void; requests: typeof requests } = {
      requests,
      heldByOtherTab: () => { holder = { reject: () => undefined }; },
      stealFromThisTab: () => {
        const current = holder;
        holder = { reject: () => undefined };
        current?.reject(Object.assign(new Error('Lock broken by another request with the "steal" option.'), { name: 'AbortError' }));
      },
      request: (name, options, callback) => {
        requests.push({ name, options });
        if (holder && options.ifAvailable) return Promise.resolve(callback(null));
        if (holder && options.steal) holder.reject(Object.assign(new Error('stolen'), { name: 'AbortError' }));
        return new Promise((_resolve, reject) => {
          holder = { reject };
          void callback({ name });
        });
      },
    };
    return manager;
  }
  const originalError = console.error;
  console.error = () => undefined;
  try {
    // ── Detección de cuota llena en los navegadores.
    assert.equal(isQuotaExceededError(quotaError()), true);
    assert.equal(isQuotaExceededError({ name: 'NS_ERROR_DOM_QUOTA_REACHED' }), true, 'Firefox');
    assert.equal(isQuotaExceededError({ code: 1014 }), true, 'Firefox por código');
    assert.equal(isQuotaExceededError(new TypeError('otra cosa')), false);
    assert.equal(isQuotaExceededError(null), false);
    // ── QuotaExceededError: nunca en silencio. El estado reactivo avisa y la próxima escritura reintenta.
    resetStorageGuardForTests();
    const storage = memory();
    const persisted = createDeferredJSONStorage<{ n: number }>(() => storage, 10);
    let notified = 0;
    const unsubscribe = subscribeStorageHealth(() => notified++);
    storage.fail(quotaError);
    persisted.setItem('solarsim-pro-storage', value(1));
    assert.doesNotThrow(() => persisted.flush(), 'la cuota llena no rompe el temporizador de persistencia');
    const health = getStorageHealth();
    assert.equal(health.status, 'quota_exceeded');
    assert.equal(health.status === 'quota_exceeded' && health.key, 'solarsim-pro-storage');
    assert.equal(notified, 1);
    assert.equal(storage.data.size, 0);
    assert.match(renderToStaticMarkup(React.createElement(StorageQuotaNoticeView, { health })), /role="alert"/);
    assert.ok(renderToStaticMarkup(React.createElement(StorageQuotaNoticeView, { health })).includes(STORAGE_QUOTA_TEXT.slice(0, 40)));
    // El mismo estado no se da por escrito: al liberar espacio la siguiente escritura lo guarda y el aviso se va.
    storage.fail(null);
    persisted.setItem('solarsim-pro-storage', value(1));
    persisted.flush();
    assert.equal(storage.data.get('solarsim-pro-storage'), JSON.stringify(value(1)));
    assert.deepEqual(getStorageHealth(), { status: 'ok' });
    assert.equal(notified, 2);
    assert.equal(renderToStaticMarkup(React.createElement(StorageQuotaNoticeView, { health: getStorageHealth() })), '');
    // Otros errores siguen siendo errores (no se tapan como cuota).
    storage.fail(() => new TypeError('disco roto'));
    persisted.setItem('solarsim-pro-storage', value(2));
    assert.throws(() => persisted.flush(), /disco roto/);
    storage.fail(null);
    unsubscribe();
    // ── Pestaña única con Web Locks: otra pestaña lo tiene → bloqueada y sin escribir.
    resetStorageGuardForTests();
    const locks = fakeLocks();
    locks.heldByOtherTab();
    assert.equal(await acquireWebWriterLock({ locks }), 'blocked');
    assert.deepEqual(locks.requests[0], { name: WEB_WRITER_LOCK, options: { ifAvailable: true } });
    assert.equal(isPersistenceSuspended(), true);
    const tabStorage = memory();
    const tabPersisted = createDeferredJSONStorage<{ n: number }>(() => tabStorage, 10);
    tabPersisted.setItem('solarsim-pro-storage', value(3));
    tabPersisted.flush();
    assert.equal(tabStorage.data.size, 0, 'una pestaña bloqueada no pisa lo que guarda la otra');
    const blockedMarkup = renderToStaticMarkup(React.createElement(WriterLockNoticeView, { status: 'blocked', onClaim: () => undefined }));
    assert.ok(blockedMarkup.includes('SolarSim está abierto en otra pestaña'));
    assert.ok(blockedMarkup.includes('Usar en esta pestaña'));
    // «Usar en esta pestaña»: marca una sola vez y recarga; al arrancar roba el cerrojo.
    const session = new Map<string, string>();
    const sessionStore = { getItem: (k: string) => session.get(k) ?? null, setItem: (k: string, v: string) => { session.set(k, v); }, removeItem: (k: string) => { session.delete(k); } };
    let reloads = 0;
    claimWriterInThisTab(sessionStore, () => reloads++);
    assert.equal(reloads, 1);
    assert.equal(session.get(CLAIM_WRITER_KEY), '1');
    const navigatorLocks = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { locks } });
    assert.equal(await startWebWriterLock(sessionStore), 'owner');
    assert.deepEqual(locks.requests.at(-1)?.options, { steal: true });
    assert.equal(session.has(CLAIM_WRITER_KEY), false, 'la marca vale para una sola recarga');
    assert.equal(isPersistenceSuspended(), false);
    tabPersisted.setItem('solarsim-pro-storage', value(4));
    tabPersisted.flush();
    assert.equal(tabStorage.data.get('solarsim-pro-storage'), JSON.stringify(value(4)));
    // Otra pestaña lo toma después: esta deja de escribir.
    locks.stealFromThisTab();
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(getWriterLockStatus(), 'lost');
    assert.equal(isPersistenceSuspended(), true);
    assert.ok(renderToStaticMarkup(React.createElement(WriterLockNoticeView, { status: 'lost', onClaim: () => undefined })).includes('dejó de guardar'));
    if (navigatorLocks) Object.defineProperty(globalThis, 'navigator', navigatorLocks);
    else delete (globalThis as { navigator?: unknown }).navigator;
    // Libre: esta pestaña es la dueña. Una segunda llamada (React StrictMode) es idempotente y no bloquea la misma pestaña.
    resetStorageGuardForTests();
    const strictLocks = fakeLocks();
    assert.equal(await acquireWebWriterLock({ locks: strictLocks }), 'owner');
    assert.equal(await acquireWebWriterLock({ locks: strictLocks }), 'owner', 'StrictMode: no debe bloquearse a sí misma');
    assert.equal(strictLocks.requests.length, 1, 'no vuelve a pedir el cerrojo no reentrante');
    assert.equal(await acquireWebWriterLock({ locks: null }), 'unsupported');
    assert.equal(isPersistenceSuspended(), false);
    assert.equal(renderToStaticMarkup(React.createElement(WriterLockNoticeView, { status: 'owner', onClaim: () => undefined })), '');
    // Mientras la petición del cerrojo está pendiente, la persistencia permanece suspendida.
    resetStorageGuardForTests();
    let releasePending!: () => void;
    const pendingLockManager: LockManagerLike = {
      request: (_name, _options, callback) => new Promise((_resolve) => {
        releasePending = () => { void callback({ name: WEB_WRITER_LOCK }); };
      }),
    };
    const pendingFirst = acquireWebWriterLock({ locks: pendingLockManager });
    const pendingSecond = acquireWebWriterLock({ locks: pendingLockManager });
    assert.equal(getWriterLockStatus(), 'pending');
    assert.equal(isPersistenceSuspended(), true, 'pendiente no debe persistir antes de tomar el cerrojo');
    releasePending();
    assert.deepEqual(await Promise.all([pendingFirst, pendingSecond]), ['owner', 'owner']);
    assert.equal(isPersistenceSuspended(), false);
    // ── Almacenamiento persistente: best-effort, nunca lanza.
    assert.equal(await requestPersistentStorage({ persist: async () => true }), true);
    assert.equal(await requestPersistentStorage({ persist: async () => { throw new Error('denegado'); } }), false);
    assert.equal(await requestPersistentStorage(undefined), false);
    assert.equal(await requestPersistentStorage({}), false);
  } finally {
    console.error = originalError;
    resetStorageGuardForTests();
  }
});

/**
 * Caracterización: datos guardados por la 2.17.1 (`solarsim-pro-storage`) siguen hidratando sin perder nada.
 *
 * Cinco instalaciones reales: (a) con sesión válida, (b) sin sesión y con propuestas en el espacio local,
 * (c) sesión expirada (`currentUser` sin token), (d) con archivos de otra organización en `organizationWorkspaces`,
 * (e) con una URL de servidor propia (Electron la fija en producción y archiva su espacio). (a) se repite en Electron, también
 * con la URL de producción escrita de forma equivalente (mayúsculas, `:443`, barra final). Se escriben en el almacenamiento tal como los dejó la 2.17.1 (sin `accessBootstrap`)
 * y se hidratan con el `persist` real del store. Fija el espacio activo, lo archivado, la sesión y qué ve el usuario:
 * quien ya tenía sesión no vuelve a la puerta ni inicia sesión otra vez; quien no la tenía ve la puerta y sus propuestas
 * locales siguen en su espacio.
 */
await section('UpgradeFrom2171', async () => {
  const STORAGE_KEY = 'solarsim-pro-storage';
  const PRODUCTION = 'https://solarsim.electsun.net';
  const OWN_SERVER = 'https://solarsim.mi-empresa.example.invalid';
  const ORG = 'org-1788200140174-qa';
  const OTHER_ORG = 'org-otra-qa';
  const user = (organizationId = ORG) => ({ id: 'u-qa', name: 'Rafael QA', email: 'rafael@example.invalid', role: 'ADMIN' as const, organizationId, organizationName: 'Electsun QA' });
  const stamp = '2026-12-01T12:00:00.000Z';
  function project(id: string, organizationId?: string, serverUrl?: string): ProjectSimulation {
    const base = structuredClone(BENCHMARK_PROJECT) as ProjectSimulation;
    return { ...base, id, createdAt: stamp, updatedAt: stamp, lastModifiedAt: stamp, syncStatus: organizationId ? 'synced' : 'local', isDeleted: false, ...(organizationId ? { organizationId, syncServerUrl: serverUrl ?? PRODUCTION, version: 3, baseVersion: 3 } : {}) } as ProjectSimulation;
  }
  function sync(partial: Partial<SyncSettings>): SyncSettings {
    return { serverUrl: PRODUCTION, autoSyncEnabled: true, lastSyncTimestamp: null, authToken: null, currentUser: null, ...partial };
  }
  /** Blob con la forma que escribe la 2.17.1: sin `accessBootstrap`. */
  function blob2171(state: Record<string, unknown>): string {
    return JSON.stringify({ state: { sidebarTheme: 'light', activeView: 'dashboard', ...state }, version: 0 });
  }
  const initial = useSimulationStore.getState();
  async function hydrateFrom(state: Record<string, unknown>) {
    useSimulationStore.setState(initial, true);
    // La escritura diferida del estado anterior sale antes: si no, `getItem` devolvería lo encolado.
    flushSimulationStorePersistence();
    localStorage.setItem(STORAGE_KEY, blob2171(state));
    await useSimulationStore.persist.rehydrate();
    return useSimulationStore.getState();
  }
  const gateFor = (state: ReturnType<typeof useSimulationStore.getState>) => shouldShowAccessGate(state.syncSettings, state.accessBootstrap, { qaFixture: false });
  /** Hidrata como Electron empaquetado (puente del preload presente): el servidor queda fijado en producción. */
  async function hydrateInElectron(state: Record<string, unknown>) {
    const g = globalThis as { window?: unknown };
    g.window = { location: { origin: 'file://', pathname: '/index.html' }, electronAPI: { checkForUpdates: async () => ({ success: true }) } };
    try {
      assert.equal(pinnedApiOrigin(), PRODUCTION, 'Electron empaquetado: producción');
      return await hydrateFrom(state);
    } finally {
      delete g.window;
    }
  }
  try {
    // (a) Sesión válida en la organización: el espacio activo es el de la organización y no hay puerta.
    {
      const scope = featureScope(PRODUCTION, ORG);
      const state = await hydrateFrom({
        syncSettings: sync({ authToken: 'token-sintetico-a', currentUser: user(), lastSyncTimestamp: stamp }),
        workspaceScope: scope,
        organizationWorkspaces: {},
        projects: [project('a-org-1', ORG), project('a-org-2', ORG)],
        activeProjectId: 'a-org-2',
        projectSyncCursor: { scope, serverTimestamp: stamp },
      });
      assert.equal(state.workspaceScope, scope);
      assert.deepEqual(state.projects.map((p) => p.id), ['a-org-1', 'a-org-2']);
      assert.equal(state.activeProjectId, 'a-org-2');
      assert.equal(state.syncSettings.authToken, 'token-sintetico-a');
      assert.equal(state.syncSettings.currentUser?.id, 'u-qa');
      assert.equal(state.syncSettings.lastSyncTimestamp, stamp);
      assert.deepEqual(state.projectSyncCursor, { scope, serverTimestamp: stamp }, 'el cursor de descarga se conserva: la próxima es incremental');
      assert.equal(sessionStatus(state.syncSettings), 'active');
      assert.equal(state.accessBootstrap?.status, 'done', 'con sesión en la 2.17.1 el arranque cuenta como completo');
      assert.equal(state.accessBootstrap?.scope, scope);
      assert.equal(gateFor(state), false, 'quien ya tenía sesión no ve la puerta');
    }
    // (a') Lo mismo en Electron (servidor fijado en producción), también con la URL de producción escrita de otra forma
    // equivalente (mayúsculas, puerto 443 explícito, barra final, espacios): conserva token, espacio y propuestas, sin puerta,
    // y todo queda con el espacio canónico de producción.
    for (const stored of [PRODUCTION, `${PRODUCTION}/`, ` ${PRODUCTION} `, 'https://SolarSim.electsun.net', 'https://solarsim.electsun.net:443', 'HTTPS://SOLARSIM.ELECTSUN.NET:443/']) {
      const storedScope = featureScope(stored, ORG);
      const scope = featureScope(PRODUCTION, ORG);
      const otherStoredScope = featureScope(stored, OTHER_ORG);
      const state = await hydrateInElectron({
        syncSettings: sync({ serverUrl: stored, authToken: 'token-sintetico-a', currentUser: user(), lastSyncTimestamp: stamp }),
        workspaceScope: storedScope,
        organizationWorkspaces: { [otherStoredScope]: { projects: [project('a-otra', OTHER_ORG, stored.trim().replace(/\/+$/, ''))], activeProjectId: 'a-otra', folders: [] } },
        projects: [project('a-org-1', ORG, stored.trim().replace(/\/+$/, '')), { ...project('a-org-2', ORG, stored.trim().replace(/\/+$/, '')), syncStatus: 'pending' }],
        activeProjectId: 'a-org-2',
        projectSyncCursor: { scope: storedScope, serverTimestamp: stamp },
        projectDeletionQueue: [{ scope: storedScope, id: 'a-borrada', baseVersion: 2 }],
      });
      const label = JSON.stringify(stored);
      assert.equal(state.syncSettings.serverUrl, PRODUCTION, label);
      assert.equal(state.syncSettings.authToken, 'token-sintetico-a', `${label}: conserva el token`);
      assert.equal(state.syncSettings.currentUser?.id, 'u-qa', label);
      assert.equal(state.workspaceScope, scope, `${label}: espacio canónico`);
      assert.deepEqual(state.projects.map((p) => p.id), ['a-org-1', 'a-org-2'], `${label}: propuestas en el espacio activo`);
      assert.equal(state.projects.find((p) => p.id === 'a-org-2')?.syncStatus, 'pending', `${label}: el cambio pendiente se conserva`);
      assert.ok(state.projects.every((p) => p.syncServerUrl === PRODUCTION), `${label}: propuestas del servidor canónico`);
      assert.deepEqual(state.projectSyncCursor, { scope, serverTimestamp: stamp }, label);
      assert.deepEqual(state.projectDeletionQueue.map((item) => item.scope), [scope], label);
      assert.deepEqual(Object.keys(state.organizationWorkspaces), [featureScope(PRODUCTION, OTHER_ORG)], `${label}: el archivo de la otra organización con su espacio canónico`);
      assert.equal(state.accessBootstrap?.status, 'done', label);
      assert.equal(state.accessBootstrap?.scope, scope, label);
      assert.equal(gateFor(state), false, `${label}: sin puerta`);
    }
    // (b) Sin sesión y con propuestas locales: siguen en el espacio local (nada se pierde ni se asigna) y se ve la puerta.
    {
      const state = await hydrateFrom({
        syncSettings: sync({}),
        workspaceScope: 'local',
        organizationWorkspaces: {},
        projects: [project('b-local-1'), project('b-local-2')],
        clients: [{ id: 'b-client', name: 'Cliente sin cuenta', createdAt: stamp, updatedAt: stamp }],
        activeProjectId: 'b-local-1',
      });
      assert.equal(state.workspaceScope, 'local');
      assert.deepEqual(state.projects.map((p) => p.id), ['b-local-1', 'b-local-2']);
      assert.ok(state.projects.every((p) => !p.organizationId), 'ninguna propuesta local se asigna a una organización');
      assert.equal(state.activeProjectId, 'b-local-1');
      assert.equal(sessionStatus(state.syncSettings), 'signed_out');
      assert.equal(state.accessBootstrap, null, 'sin sesión no hay arranque que migrar');
      assert.equal(gateFor(state), true, 'sin sesión: puerta de acceso (Electron y web)');
      // Salida mínima: la puerta ofrece exportar una copia .json (formato de respaldo existente) sin asignarlas ni borrarlas.
      const backup = localWorkspaceBackup(state);
      const notice = renderToStaticMarkup(React.createElement(LocalBackupLinkView, { count: backup.projects.length, onExport: () => undefined }));
      assert.ok(notice.includes('Tienes 2 propuestas guardadas en este equipo sin cuenta'), 'aviso discreto en la puerta');
      assert.ok(notice.includes('Exportar copia (.json)'));
      assert.equal(renderToStaticMarkup(React.createElement(LocalBackupLinkView, { count: 0, onExport: () => undefined })), '', 'sin propuestas, nada');
      assert.match(readFileSync('src/features/session/components/AccessGate.tsx', 'utf8'), /\{NO_ACCOUNT_TEXT\}<\/p>\s*<LocalBackupLink \/>/, 'en la tarjeta de inicio de sesión');
      assert.deepEqual(backup.projects.map((p) => p.id), ['b-local-1', 'b-local-2']);
      const payload = localBackupPayload(backup, '2026-12-11T00:00:00.000Z');
      assert.equal(payload.type, 'projects_backup', 'mismo formato que «Exportar todo»');
      assert.equal(payload.totalProjects, 2);
      assert.deepEqual(payload.clients.map((c) => c.id), ['b-client']);
      assert.match(localBackupFileName('2026-12-11T00:00:00.000Z'), /\.json$/);
      // Con sesión siguen conservadas en el archivo `local` y se pueden exportar igual.
      useSimulationStore.getState().setSyncSettings({ authToken: 'token-sintetico-b', currentUser: user() });
      const signedIn = useSimulationStore.getState();
      assert.notEqual(signedIn.workspaceScope, 'local');
      assert.deepEqual(signedIn.organizationWorkspaces.local?.projects.map((p) => p.id), ['b-local-1', 'b-local-2'], 'archivadas, no asignadas');
      assert.deepEqual(localWorkspaceBackup(signedIn).projects.map((p) => p.id), ['b-local-1', 'b-local-2']);
      assert.ok(localWorkspaceBackup(signedIn).projects.every((p) => !p.organizationId));
      // El archivo se importa con el importador de siempre.
      useSimulationStore.getState().logoutUser();
      useSimulationStore.setState({ projects: [], organizationWorkspaces: {} });
      const imported = useSimulationStore.getState().importProjectsFromJSON(JSON.parse(JSON.stringify(payload)));
      assert.equal(imported.success, true);
      assert.equal(imported.count, 2);
    }
    // (c) Sesión expirada (usuario sin token): mismo espacio de la organización, ReauthDialog como hoy, sin puerta.
    {
      const scope = featureScope(PRODUCTION, ORG);
      const state = await hydrateFrom({
        syncSettings: sync({ authToken: null, currentUser: user() }),
        workspaceScope: scope,
        organizationWorkspaces: { local: { projects: [project('c-local')], activeProjectId: 'c-local' } },
        projects: [project('c-org', ORG)],
        activeProjectId: 'c-org',
      });
      assert.equal(state.workspaceScope, scope);
      assert.deepEqual(state.projects.map((p) => p.id), ['c-org']);
      assert.deepEqual(state.organizationWorkspaces.local?.projects.map((p) => p.id), ['c-local'], 'el espacio local archivado se conserva');
      assert.equal(sessionStatus(state.syncSettings), 'reauth_required');
      assert.equal(state.accessBootstrap?.status, 'done');
      assert.equal(gateFor(state), false, 'sesión expirada con arranque completo: abre sin conexión con ReauthDialog');
    }
    // (d) Archivos de otra organización: se conservan tal cual al hidratar.
    {
      const scope = featureScope(PRODUCTION, ORG);
      const otherScope = featureScope(PRODUCTION, OTHER_ORG);
      const state = await hydrateFrom({
        syncSettings: sync({ authToken: 'token-sintetico-d', currentUser: user() }),
        workspaceScope: scope,
        organizationWorkspaces: {
          [otherScope]: { projectSyncCursor: { scope: otherScope, serverTimestamp: stamp }, projects: [project('d-other', OTHER_ORG)], activeProjectId: 'd-other', folders: [], clients: [{ id: 'd-client', name: 'Cliente de la otra' }] },
          local: { projects: [project('d-local')], activeProjectId: 'd-local', folders: [] },
        },
        projects: [project('d-org', ORG)],
        activeProjectId: 'd-org',
      });
      assert.deepEqual(state.projects.map((p) => p.id), ['d-org']);
      assert.deepEqual(state.organizationWorkspaces[otherScope]?.projects.map((p) => p.id), ['d-other']);
      assert.deepEqual(state.organizationWorkspaces[otherScope]?.clients?.map((c) => c.id), ['d-client']);
      assert.deepEqual(state.organizationWorkspaces.local?.projects.map((p) => p.id), ['d-local']);
      assert.equal(state.accessBootstrap?.status, 'done');
      assert.equal(gateFor(state), false);
      // La otra organización ya tenía sus datos en el equipo: volver a ella no repite la primera configuración.
      assert.equal(bootstrapForSignIn(state.accessBootstrap, otherScope).status, 'done', 'el espacio archivado cuenta como configurado');
    }
    // (d bis) Archivo cuya descarga nunca terminó (sin cursor, o con el de otro espacio): se conserva, pero no cuenta como configurado.
    {
      const scope = featureScope(PRODUCTION, ORG);
      const otherScope = featureScope(PRODUCTION, OTHER_ORG);
      for (const projectSyncCursor of [undefined, null, { scope, serverTimestamp: stamp }]) {
        const state = await hydrateFrom({
          syncSettings: sync({ authToken: 'token-sintetico-d', currentUser: user() }),
          workspaceScope: scope,
          organizationWorkspaces: { [otherScope]: { projectSyncCursor, projects: [project('d-parcial', OTHER_ORG)], activeProjectId: 'd-parcial', folders: [], clients: [] } },
          projects: [project('d-org', ORG)],
          activeProjectId: 'd-org',
        });
        assert.deepEqual(state.organizationWorkspaces[otherScope]?.projects.map((p) => p.id), ['d-parcial']);
        assert.equal(state.accessBootstrap?.status, 'done', 'el espacio activo sigue configurado');
        assert.equal(bootstrapForSignIn(state.accessBootstrap, otherScope).status, 'pending', 'un archivo a medias pasa por la primera configuración');
      }
    }
    // (e) Servidor propio: Electron fija producción. La URL antigua no bloquea la puerta: su espacio se archiva sin perder
    // nada, su sesión se suelta y la puerta pide entrar en producción (Ajustes la muestra en solo lectura).
    {
      const ownScope = featureScope(OWN_SERVER, ORG);
      const g = globalThis as { window?: unknown };
      g.window = { location: { origin: 'file://', pathname: '/index.html' }, electronAPI: { checkForUpdates: async () => ({ success: true }) } };
      let state;
      try {
        assert.equal(pinnedApiOrigin(), PRODUCTION, 'Electron empaquetado: producción');
        state = await hydrateFrom({
          syncSettings: sync({ serverUrl: OWN_SERVER, authToken: 'token-sintetico-e', currentUser: user() }),
          workspaceScope: ownScope,
          organizationWorkspaces: {},
          projects: [project('e-org', ORG, OWN_SERVER)],
          activeProjectId: 'e-org',
        });
      } finally {
        delete g.window;
      }
      assert.equal(state.syncSettings.serverUrl, PRODUCTION);
      assert.equal(state.syncSettings.authToken, null);
      assert.equal(state.syncSettings.currentUser, null);
      assert.equal(state.workspaceScope, 'local');
      assert.deepEqual(state.organizationWorkspaces[ownScope]?.projects.map((p) => p.id), ['e-org'], 'el espacio del servidor propio queda archivado');
      assert.equal(state.accessBootstrap, null);
      assert.equal(gateFor(state), true, 'la puerta pide entrar en producción');
    }
    // Lo migrado se guarda: el arranque completo queda en el mismo blob y una segunda hidratación no cambia nada.
    {
      const scope = featureScope(PRODUCTION, ORG);
      await hydrateFrom({ syncSettings: sync({ authToken: 't', currentUser: user() }), workspaceScope: scope, organizationWorkspaces: {}, projects: [project('f-org', ORG)] });
      const { serializeSimulationStore } = await import('../store/persistence/serializeSimulationStore');
      const saved = serializeSimulationStore(useSimulationStore.getState());
      assert.equal(saved.accessBootstrap?.status, 'done');
      assert.equal(saved.accessBootstrap?.scope, scope);
    }
  } finally {
    useSimulationStore.setState(initial, true);
    localStorage.removeItem(STORAGE_KEY);
  }
});

await section('McpBridgeHost', async () => {
  const store = useSimulationStore;
  const project = { ...structuredClone(BENCHMARK_PROJECT), id: 'mcp-host', syncStatus: 'local_only' as const };
  store.setState({
    workspaceScope: 'local', projects: [structuredClone(project)], activeProjectId: project.id, agentPolicy: DEFAULT_AGENT_POLICY, agentActivity: [], pendingAgentActions: [],
    syncSettings: { ...store.getState().syncSettings, currentUser: null, authToken: null, autoSyncEnabled: false },
  });
  // Fake preload API: records what the renderer announces and answers.
  let invoke: (message: McpInvokeMessage) => void = () => {};
  let unsubscribed = 0;
  let notReady = 0;
  const ready: McpRendererSnapshot[] = [];
  const responses: { requestId: string; outcome: AgentToolOutcome }[] = [];
  const api: ElectronMcpApi = {
    getStatus: async () => { throw new Error('unused'); },
    setEnabled: async () => { throw new Error('unused'); },
    regenerateToken: async () => { throw new Error('unused'); },
    copyToken: async () => true,
    onInvoke: (callback) => { invoke = callback; return () => { unsubscribed++; }; },
    respond: (requestId, outcome) => { responses.push({ requestId, outcome }); },
    ready: (snapshot) => { ready.push(snapshot); },
    notReady: () => { notReady++; },
  };
  const settle = () => new Promise((r) => setTimeout(r, 10));
  const dispose = connectMcpBridge(api);
  // Announces exactly the tools the device policy exposes to external agents.
  assert.equal(ready.length, 1);
  const names = ready[0].tools.map((t) => t.name);
  assert(names.includes('search_projects') && names.includes('create_proposal'));
  assert(ready[0].tools.every((t) => t.surfaces.includes('mcp')));
  // Calls run through executeAgentTool as source "mcp", keep the client label and answer by request id.
  invoke({ requestId: 'r1', call: { name: 'search_projects', args: {} }, clientLabel: 'claude-code' });
  await settle();
  assert.equal(responses[0].requestId, 'r1');
  assert.equal(responses[0].outcome.status, 'ok');
  const coverage = { name: 'propose_project_update', args: { id: project.id, title: 'Cobertura', edits: [{ section: 'rates', field: 'targetCoveragePct', valueJson: '88' }] } };
  invoke({ requestId: 'r2', call: coverage, clientLabel: 'codex' });
  await settle();
  assert.equal(responses[1].outcome.status, 'applied');
  assert.equal(store.getState().agentActivity[0].source, 'mcp');
  assert.equal(store.getState().agentActivity[0].clientLabel, 'codex');
  // Guarded changes answer immediately with a pending action; policy denial and bad arguments are plain errors.
  const panel = store.getState().equipmentCatalog.find((e) => e.type === 'panel')!;
  invoke({ requestId: 'r3', call: { name: 'propose_equipment_update', args: { id: panel.id, edits: [{ section: 'equipment', field: 'displayName', valueJson: '"X"' }] } } });
  await settle();
  assert.equal(responses[2].outcome.status, 'pending_confirmation');
  // The MCP Apps view needs a pending-action card; native plans return none, so the bridge builds it from the queued action.
  const pendingOutcome = responses[2].outcome as Extract<AgentToolOutcome, { status: 'pending_confirmation' }>;
  const pendingCard = pendingOutcome.cards?.find((c) => c.type === 'pending-action') as { actionId: string; title: string; changes: { label: string; after: string }[] } | undefined;
  assert(pendingCard, 'pending outcome carries a pending-action card');
  assert.equal(pendingCard.actionId, pendingOutcome.actionId);
  assert.equal(pendingCard.title, pendingOutcome.summary);
  assert(pendingCard.changes.length > 0 && pendingCard.changes.every((c) => c.label && typeof c.after === 'string'));
  assert.deepEqual(pendingCard.changes.map((c) => c.label), store.getState().pendingAgentActions.find((a) => a.id === pendingOutcome.actionId)!.changes.map((c) => c.label));
  // Same for planners of the general assistant when the draft policy asks for confirmation.
  store.getState().setAgentPolicy({ external: { read: 'allow', draft: 'confirm', guarded: 'confirm' } });
  invoke({ requestId: 'r3b', call: { ...coverage, args: { ...coverage.args, edits: [{ section: 'rates', field: 'targetCoveragePct', valueJson: '70' }] } } });
  await settle();
  const planned = responses[responses.length - 1].outcome as Extract<AgentToolOutcome, { status: 'pending_confirmation' }>;
  assert.equal(planned.status, 'pending_confirmation');
  assert(planned.cards?.some((c) => c.type === 'pending-action' && c.actionId === planned.actionId && c.changes.length > 0));
  store.getState().setAgentPolicy({ external: { read: 'allow', draft: 'allow', guarded: 'confirm' } });
  responses.pop();
  invoke({ requestId: 'r4', call: { name: 'search_projects', args: { limit: 'many' } } });
  await settle();
  assert(responses[3].outcome.status === 'error' && responses[3].outcome.code === 'invalid_arguments');
  // A policy change republishes the tool list; unrelated updates do not.
  const before = ready.length;
  store.setState({ activeView: 'dashboard' });
  await settle();
  assert.equal(ready.length, before);
  store.getState().setAgentPolicy({ external: { read: 'allow', draft: 'deny', guarded: 'confirm' } });
  await settle();
  assert.equal(ready.length, before + 1);
  assert(!ready[ready.length - 1].tools.some((t) => t.kind === 'draft'));
  store.getState().setAgentPolicy({ external: { read: 'allow', draft: 'allow', guarded: 'confirm' } });
  await settle();
  assert.equal(ready.length, before + 2);
  // Everything that crosses IPC must be structured-cloneable plain data.
  for (const { outcome } of responses) assert.doesNotThrow(() => structuredClone(outcome));
  // Sesión caducada (cuenta recordada sin token): un error claro, nunca una lista vacía que parezca «no hay propuestas».
  {
    const before = { syncSettings: store.getState().syncSettings, workspaceScope: store.getState().workspaceScope, projects: store.getState().projects };
    const account = { id: 'u-mcp', name: 'Ana', email: 'ana@example.invalid', organizationId: 'org-mcp', organizationName: 'Org', role: 'EDITOR' as const };
    const serverUrl = 'https://mcp-caducada.example.invalid';
    const ask = async (requestId: string, name = 'search_projects', args: Record<string, unknown> = {}) => {
      invoke({ requestId, call: { name, args } });
      await settle();
      const answer = responses.pop()!;
      assert.equal(answer.requestId, requestId);
      return answer.outcome;
    };
    store.setState({
      syncSettings: { ...before.syncSettings, serverUrl, currentUser: account, authToken: 't', autoSyncEnabled: false },
      workspaceScope: featureScope(serverUrl, account.organizationId),
      projects: [{ ...structuredClone(project), organizationId: account.organizationId, syncServerUrl: serverUrl, syncStatus: 'synced' }],
    });
    const found = await ask('s1');
    assert(found.status === 'ok' && JSON.stringify(found.data).includes(project.id), 'con sesión la propuesta se ve');
    store.setState((s) => ({ syncSettings: { ...s.syncSettings, authToken: null } }));
    for (const [name, args] of [['search_projects', {}], ['get_project', { id: project.id }], ['search_equipment', {}], [coverage.name, coverage.args]] as const) {
      const expired = await ask('s2', name, args);
      assert(expired.status === 'error' && expired.code === 'reauth_required', `${name}: ${JSON.stringify(expired)}`);
      assert.match(expired.message, /sesión expiró.*iniciar sesión/i);
    }
    store.setState((s) => ({ syncSettings: { ...s.syncSettings, authToken: 't2' } }));
    assert.equal((await ask('s3')).status, 'ok', 'al volver a entrar sigue sin reconectar');
    store.setState(before);
  }
  dispose();
  assert.equal(unsubscribed, 1);
  // Al desmontar App (cerrar sesión → puerta) el renderer deja de atender: main responde `renderer_not_ready` al instante
  // en lugar de esperar al tiempo límite.
  assert.equal(notReady, 1, 'anuncia que ya no atiende');
  const after = ready.length;
  store.getState().setAgentPolicy({ external: { read: 'allow', draft: 'deny', guarded: 'confirm' } });
  await settle();
  assert.equal(ready.length, after, 'disposed bridge stops announcing');
  // Device feature contract: registered, device-scoped (not part of the one-key organization settings) and off by default.
  {
    const { DEVICE_APPLICATION_FEATURES, isDeviceFeatureAvailable, DEFAULT_FEATURE_SETTINGS, isFeatureSettings } = await import('../../shared/applicationFeatures');
    const feature = DEVICE_APPLICATION_FEATURES.find((f) => f.id === 'localMcpServer');
    assert(feature, 'local MCP is registered');
    assert.equal(feature.scope, 'device');
    assert.equal(feature.defaultEnabled, false);
    assert.equal(isDeviceFeatureAvailable('localMcpServer'), true);
    assert.equal(isDeviceFeatureAvailable('nope' as never), false);
    assert.equal(isFeatureSettings({ ...DEFAULT_FEATURE_SETTINGS, localMcpServer: true }), false, '2.6.x validation keeps exactly one organization key');
    // When the capability is unavailable the bridge announces no tools and refuses forwarded calls.
    const quiet: McpRendererSnapshot[] = [];
    const answers: AgentToolOutcome[] = [];
    let push: (m: McpInvokeMessage) => void = () => {};
    const off = connectMcpBridge({ ...api, onInvoke: (cb) => { push = cb; return () => {}; }, ready: (s) => { quiet.push(s); }, respond: (_id, o) => { answers.push(o); } }, { available: () => false });
    assert.deepEqual(quiet[0].tools, []);
    push({ requestId: 'u1', call: { name: 'search_projects', args: {} } });
    await settle();
    assert(answers[0].status === 'error' && answers[0].code === 'unavailable');
    off();
  }
});

await section('McpConnectionPanel', async () => {
  const url = 'http://127.0.0.1:47321/mcp';
  // Snippets are copy-ready, never contain a real token and always point at the status URL.
  const snippets = buildMcpSnippets(url);
  assert.equal(
    snippets.claudeCode,
    `claude mcp add --transport http solarsim ${url} --header "Authorization: Bearer ${MCP_TOKEN_PLACEHOLDER}"`,
  );
  assert.equal(snippets.codex, `[mcp_servers.solarsim]\nurl = "${url}"\nbearer_token_env_var = "SOLARSIM_MCP_TOKEN"`);
  assert.match(snippets.codexEnv, /SOLARSIM_MCP_TOKEN/);
  // Claude Desktop only speaks stdio: the config launches the app itself with --mcp-stdio (valid JSON, path escaped).
  assert.deepEqual(JSON.parse(buildMcpSnippets(url, 'C:\\Program Files\\SolarSim Pro\\SolarSim Pro.exe').claudeDesktop), {
    mcpServers: { solarsim: { command: 'C:\\Program Files\\SolarSim Pro\\SolarSim Pro.exe', args: ['--mcp-stdio'] } },
  });
  assert.deepEqual(JSON.parse(snippets.claudeDesktop).mcpServers.solarsim.args, ['--mcp-stdio']);
  assert.match(snippets.claudeDesktop, /<ruta de SolarSim Pro>/, 'development builds have no packaged executable to point at');
  assert.equal(buildMcpSnippets('http://127.0.0.1:50000/mcp').claudeCode.includes(':50000/mcp'), true);
  const base: McpServerStatus = { enabled: true, running: true, port: 47321, url, clients: [{ name: 'claude-code', lastSeenAt: '2026-10-21T12:00:00.000Z' }] };
  const noop = () => {};
  const html = (status: McpServerStatus | null, extra: Partial<React.ComponentProps<typeof McpConnectionPanelView>> = {}) =>
    renderToStaticMarkup(React.createElement(McpConnectionPanelView, { status, busy: false, onToggle: noop, onCopyToken: noop, onRegenerate: noop, onCopy: noop, ...extra }));
  // Running: URL, client, snippets and token actions.
  const running = html(base);
  assert(running.includes(url));
  assert(running.includes('claude-code'));
  assert(running.includes('Escuchando'));
  assert(running.includes('claude mcp add --transport http solarsim'));
  assert(running.includes('bearer_token_env_var'));
  assert(running.includes('Claude Desktop'));
  assert(running.includes('--mcp-stdio'));
  // The TOML block and the shell export are copied separately: pasting the TOML must never include shell syntax.
  const copied: string[] = [];
  const copyButtons = renderToStaticMarkup(React.createElement(McpConnectionPanelView, { status: base, busy: false, onToggle: noop, onCopyToken: noop, onRegenerate: noop, onCopy: (t: string) => copied.push(t) }));
  assert(copyButtons.includes('config.toml'));
  assert.equal((running.match(/<pre/g) || []).length, 4, 'Claude Code, Codex TOML, Codex shell and Claude Desktop blocks');
  assert(!/<pre[^>]*>[^<]*\[mcp_servers\.solarsim\][^<]*export /.test(running), 'no export line inside the TOML block');
  assert(html({ ...base, executablePath: '/opt/SolarSim Pro/solarsim-pro' }).includes('/opt/SolarSim Pro/solarsim-pro'));
  assert(running.includes('Copiar token'));
  assert(running.includes('Regenerar token'));
  assert(running.includes('aria-checked="true"'));
  // Off: no snippets to copy, and the switch says so.
  const off = html({ ...base, enabled: false, running: false, clients: [] });
  assert(off.includes('aria-checked="false"'));
  assert(off.includes('Desactivado'));
  assert(!off.includes('claude mcp add'));
  // Errors from main (port in use) are shown as alerts.
  const failed = html({ ...base, running: false, error: 'El puerto 47321 está en uso por otra aplicación.' });
  assert(failed.includes('role="alert"'));
  assert(failed.includes('en uso'));
  // Web build (no Electron bridge) and first load.
  assert(html(null, { unavailable: true }).includes('aplicación de escritorio'));
  assert(html(null).includes('Cargando'));
});

await section('RemoteMcpPanel', async () => {
  const url = 'https://mcp.example.test/mcp';
  // Snippets never embed a real token.
  const snippets = buildRemoteMcpSnippets(url);
  assert.equal(snippets.claudeCode, `claude mcp add --transport http solarsim-remoto ${url} --header "Authorization: Bearer ${REMOTE_TOKEN_PLACEHOLDER}"`);
  assert.match(snippets.codex, /bearer_token_env_var = "SOLARSIM_REMOTE_MCP_TOKEN"/);
  assert.deepEqual(JSON.parse(snippets.geminiCli).mcpServers['solarsim-remoto'], { httpUrl: url, headers: { Authorization: `Bearer ${REMOTE_TOKEN_PLACEHOLDER}` } });
  const grant: AgentGrantSummary = { id: 'agr-1', kind: 'token', name: 'Claude Code portátil', scope: 'write', tokenPrefix: 'ssm_pat_AbCdEf', createdAt: '2026-11-01T12:00:00.000Z', expiresAt: '2027-01-30T12:00:00.000Z', lastUsedAt: null };
  const noop = () => {};
  const base: RemoteMcpPanelViewProps = {
    signedIn: true, permissions: ROLE_MODULE_DEFAULTS.EDITOR, status: { enabled: true, oauthEnabled: true, mcpUrl: url }, grants: [grant],
    activity: [{ id: '1', userName: 'Ana', grantName: 'ChatGPT', tool: 'create_client', clientLabel: 'chatgpt', method: 'PUT', route: '/api/clients/:id', status: 200, createdAt: '2026-11-02T12:00:00.000Z' }],
    busy: false, onCreate: noop, onRevoke: noop, onDismissToken: noop, onCopy: noop,
  };
  const html = (extra: Partial<RemoteMcpPanelViewProps> = {}) => renderToStaticMarkup(React.createElement(RemoteMcpPanelView, { ...base, ...extra }));
  // Signed out, disabled server, enabled server.
  assert.match(html({ signedIn: false }), /Inicia sesión en la nube/);
  const disabled = html({ status: { enabled: false, oauthEnabled: false } });
  assert.match(disabled, /no tiene habilitado el MCP remoto/);
  assert.ok(!disabled.includes('Crear token personal'));
  const enabled = html();
  assert.ok(enabled.includes(url));
  assert.match(enabled, /ChatGPT y Claude\.ai/);
  assert.ok(enabled.includes('Claude Code portátil'));
  assert.ok(enabled.includes('ssm_pat_AbCdEf'));
  assert.ok(enabled.includes('create_client'));
  assert.ok(enabled.includes('Lectura y borradores'));
  assert.equal((enabled.match(/<pre/g) || []).length, 4);
  assert.match(html({ status: { enabled: true, oauthEnabled: false, mcpUrl: url } }), /solo acepta tokens personales/);
  // A reader cannot even pick the write scope; the write scope needs Editar in some module (ADR 0016).
  assert.ok(!html({ permissions: ROLE_MODULE_DEFAULTS.LECTOR }).includes('value="write"'));
  assert.ok(html({ permissions: ROLE_MODULE_DEFAULTS.CATALOGO }).includes('value="write"'));
  assert.ok(!html({ permissions: { ...ROLE_MODULE_DEFAULTS.EDITOR, proposals: 'view', quotations: 'view', clients: 'view', catalog: 'view', tariffs: 'view' } }).includes('value="write"'));
  // What the token will reach: the account's modules, with `read` turning Editar into Ver.
  const catalogOnly = html({ permissions: ROLE_MODULE_DEFAULTS.CATALOGO });
  assert.match(catalogOnly, /Este acceso alcanzará: Catálogo y proveedores: Ver · Tarifas: Ver\./);
  assert.match(catalogOnly, /Sin acceso: Propuestas, Cotizaciones, Clientes y proveedores\./);
  assert.deepEqual(tokenReach(ROLE_MODULE_DEFAULTS.CATALOGO, 'write'), ROLE_MODULE_DEFAULTS.CATALOGO);
  assert.deepEqual(tokenReach(ROLE_MODULE_DEFAULTS.EDITOR, 'read'), ROLE_MODULE_DEFAULTS.LECTOR);
  assert.equal(canIssueWriteScope(ROLE_MODULE_DEFAULTS.LECTOR), false);
  // The new token is shown once with a warning, and the form is hidden meanwhile.
  const created = html({ newToken: 'ssm_pat_SECRET' });
  assert.match(created, /no se volverá a mostrar/);
  assert.ok(created.includes('ssm_pat_SECRET'));
  assert.ok(!created.includes('Crear token personal'));
  // Service over a synthetic transport (no network).
  const calls: { path: string; init?: RequestInit }[] = [];
  const transport = async (path: string, init?: RequestInit) => {
    calls.push({ path, init });
    if (path === '/status') return Response.json({ success: true, enabled: true, oauthEnabled: false, mcpUrl: url });
    if (path === '/grants' && init?.method === 'POST') return Response.json({ success: true, grant, token: 'ssm_pat_x' }, { status: 201 });
    if (path === '/grants') return Response.json({ success: true, grants: [grant] });
    if (path.startsWith('/grants/') && init?.method === 'DELETE') return Response.json({ success: true });
    if (path.startsWith('/activity')) return Response.json({ success: true, activity: [] });
    return Response.json({ error: 'nope' }, { status: 404 });
  };
  const status = await AgentAccessService.status(transport);
  assert.deepEqual(status, { enabled: true, oauthEnabled: false, mcpUrl: url });
  assert.deepEqual(await AgentAccessService.status(async () => new Response('', { status: 404 })), { enabled: false, oauthEnabled: false }, 'an older API means disabled');
  assert.equal((await AgentAccessService.create(transport, { name: 'x', scope: 'read', expiresInDays: 30 })).token, 'ssm_pat_x');
  assert.deepEqual(JSON.parse(String(calls.at(-1)!.init!.body)), { name: 'x', scope: 'read', expiresInDays: 30 });
  await AgentAccessService.revoke(transport, 'agr 1');
  assert.equal(calls.at(-1)!.path, '/grants/agr%201');
  await AgentAccessService.activity(transport, true);
  assert.equal(calls.at(-1)!.path, '/activity?scope=organization');
  await assert.rejects(AgentAccessService.create(async () => Response.json({ error: 'Tu rol solo permite tokens de solo lectura' }, { status: 403 }), { name: 'x', scope: 'write', expiresInDays: 30 }), /solo lectura/);
});

done();
