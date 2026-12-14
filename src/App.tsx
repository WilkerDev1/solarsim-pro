import React, { useEffect, useRef, useState, lazy, Suspense } from 'react';
import { useSimulationStore } from './store/useSimulationStore';
import { useShallow } from 'zustand/react/shallow';
import { Header } from './components/common/Header';
import { PrimaryIconDock } from './components/layout/PrimaryIconDock';
import { SolarCoreTreeSidebar } from './components/dashboard/sidebar/SolarCoreTreeSidebar';
import { DashboardView } from './components/dashboard/DashboardView';
import { TrashView } from './components/dashboard/TrashView';
const loadSimulatorView = () => import('./components/simulator/SimulatorView');
const loadPDFProposalView = () => import('./components/pdf/PDFProposalView');
const loadProjectHubView = () => import('./components/hub/ProjectHubView');
const loadCompanyCenterView = () => import('./components/companies/CompanyCenterView');
const loadClientsHubView = () => import('./components/clients/ClientsHubView');
const loadQuotationsHubView = () => import('./components/quotations/QuotationsHubView');
const loadQuotationEditorView = () => import('./components/quotations/editor/QuotationEditorView');
const SimulatorView = lazy(() => loadSimulatorView().then((module) => ({ default: module.SimulatorView })));
const PDFProposalView = lazy(() => loadPDFProposalView().then((module) => ({ default: module.PDFProposalView })));
const ProjectHubView = lazy(() => loadProjectHubView().then((module) => ({ default: module.ProjectHubView })));
const CompanyCenterView = lazy(() => loadCompanyCenterView().then((module) => ({ default: module.CompanyCenterView })));
const ClientsHubView = lazy(() => loadClientsHubView().then((module) => ({ default: module.ClientsHubView })));
const QuotationsHubView = lazy(() => loadQuotationsHubView().then((module) => ({ default: module.QuotationsHubView })));
const QuotationEditorView = lazy(() => loadQuotationEditorView().then((module) => ({ default: module.QuotationEditorView })));
const loadQuotationLibraryView = () => import('./components/quotations/library/QuotationLibraryView');
const QuotationLibraryView = lazy(() => loadQuotationLibraryView().then((module) => ({ default: module.QuotationLibraryView })));
import { ConflictResolutionModal } from './components/common/ConflictResolutionModal';
import { NewProjectModal } from './components/common/NewProjectModal';
import { UpdateModal } from './components/common/UpdateModal';
import { ClientOutdatedNotice } from './components/common/ClientOutdatedNotice';
import { ReauthDialog } from './features/session/components/ReauthDialog';
import { useAutoUpdateCheck } from './components/common/useAutoUpdateCheck';
const AIDatasheetScannerModal = lazy(() => import('./components/common/AIDatasheetScannerModal').then((module) => ({ default: module.AIDatasheetScannerModal })));
import { ImportConflictModal } from './components/common/ImportConflictModal';
import { ShareProposalModal } from './components/common/ShareProposalModal';
import { SettingsModal } from './components/settings/SettingsModal';
import { ProposalPdfRenderHost } from './components/pdf/export/ProposalPdfRenderHost';
const AIPriceCatalogScannerModal = lazy(() => import('./components/common/AIPriceCatalogScannerModal').then((module) => ({ default: module.AIPriceCatalogScannerModal })));
import { SupplierPricesDetailModal } from './components/common/SupplierPricesDetailModal';
import { ConfirmDialog } from './components/common/ConfirmDialog';
import { SplashScreen } from './components/common/SplashScreen';
import { ErrorBoundary } from './components/common/ErrorBoundary';
const AppAssistant = lazy(() => Promise.all([import('./features/assistant/components/AppAssistant'), import('./features/assistant/assistantStyles')]).then(([module]) => ({ default: module.AppAssistant })));
import { AgentRuntimeHost } from './features/agentTools/AgentRuntimeHost';
import { isElectron } from './platform/runtime';
import { preloadInBackground } from './platform/preloadRecovery';
import { draftOwnerKey } from './utils/draftOwnerKey';
import { ReturnToQuotationPill } from './components/quotations/linked/ReturnToQuotationPill';
import { useShellMode } from './features/shell/useShellMode';
import { useGuardedView } from './features/shell/viewLeaveGuard';
import { restoreShownView } from './features/shell/restoreShownView';
import { useBrowserThemeColor } from './features/shell/useBrowserThemeColor';
import { effectiveMobileSurface, shellChrome } from './features/shell/shellMode';
import { useVisualViewportInset } from './features/shell/useVisualViewportInset';
import { assistantVisibleIn } from './features/assistant/assistantScope';
import { useQuotationsFeature } from './features/application/quotationsFeature';
import { MobileTreePanel } from './components/layout/MobileTreePanel';
// Cromo del shell móvil (web con menos de 1024 px): diferido, el escritorio nunca lo descarga ni lo monta.
const MobileTopBar = lazy(() => import('./components/layout/MobileTopBar').then((module) => ({ default: module.MobileTopBar })));
const MobileNavDrawer = lazy(() => import('./components/layout/MobileNavDrawer').then((module) => ({ default: module.MobileNavDrawer })));
const openChat = () => void import('./features/assistant/assistantEntry').then(({ openAssistant }) => openAssistant('dock-menu'));

export const App: React.FC = () => {
  const { sessionGeneration, workspaceScope, activeView, setActiveView, sidebarTheme, syncSettings, syncProjectsWithServer, isTrashActive, isSettingsModalOpen, activeConflict, loadOrganizationFeaturePolicy, loadOrganizationAiKey, confirmKnownAccount } = useSimulationStore(useShallow((s) => ({ sessionGeneration: s.sessionGeneration, workspaceScope: s.workspaceScope, activeView: s.activeView, setActiveView: s.setActiveView, sidebarTheme: s.sidebarTheme, syncSettings: s.syncSettings, syncProjectsWithServer: s.syncProjectsWithServer, isTrashActive: s.isTrashActive, isSettingsModalOpen: s.isSettingsModalOpen, activeConflict: s.activeConflict, loadOrganizationFeaturePolicy: s.loadOrganizationFeaturePolicy, loadOrganizationAiKey: s.loadOrganizationAiKey, confirmKnownAccount: s.confirmKnownAccount })));
  const settingsOwner = draftOwnerKey(workspaceScope, syncSettings, true);
  const isDark = sidebarTheme === 'dark';
  // Con cambios sin guardar, la vista abierta se queda hasta que el usuario responda (`viewLeaveGuard.ts`).
  const view = useGuardedView(activeView, restoreShownView);
  useAutoUpdateCheck();

  // Shell: en web con menos de 1024 px el asistente es la pantalla principal y la navegación va en la barra superior y el
  // cajón; en escritorio (y siempre en Electron) la interfaz es la de siempre. Cambiar de shell no remonta nada de abajo:
  // `AppAssistant` y el contenedor de vistas ocupan el mismo sitio del árbol en ambos.
  const shell = useShellMode();
  const chrome = shellChrome(shell);
  const mobile = shell === 'mobile';
  useVisualViewportInset(mobile);
  const { mobileSurface, appAssistantEnabled } = useSimulationStore(useShallow((s) => ({ mobileSurface: s.mobileSurface, appAssistantEnabled: s.appAssistantEnabled })));
  const quotationsEnabled = useQuotationsFeature();
  const surface = effectiveMobileSurface({
    surface: mobileSurface,
    assistantAvailable: appAssistantEnabled && !isTrashActive && assistantVisibleIn(activeView, { quotations: quotationsEnabled }),
  });
  // En móvil, con la conversación delante, la vista sigue montada (conserva su estado) pero no se ve ni se enfoca.
  const viewCovered = mobile && surface === 'chat';
  const [navOpen, setNavOpen] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (!mobile) setNavOpen(false); }, [mobile]);

  // 🔄 Ciclo de Vida Global de Sincronización Automática en Segundo Plano (Heartbeat & Focus)
  useEffect(() => {
    if (syncSettings.authToken && syncSettings.autoSyncEnabled) {
      syncProjectsWithServer(true);
    }

    const interval = setInterval(() => {
      const state = useSimulationStore.getState();
      if (state.syncSettings.authToken && state.syncSettings.autoSyncEnabled && !state.isSyncing) {
        state.syncProjectsWithServer(true);
      }
    }, 15000);

    const handleFocus = () => {
      const state = useSimulationStore.getState();
      if (state.syncSettings.authToken && state.syncSettings.autoSyncEnabled && !state.isSyncing) {
        state.syncProjectsWithServer(true);
      }
    };

    window.addEventListener('focus', handleFocus);
    window.addEventListener('online', handleFocus);
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') handleFocus();
    };
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      clearInterval(interval);
      window.removeEventListener('focus', handleFocus);
      window.removeEventListener('online', handleFocus);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [syncSettings.authToken, syncSettings.autoSyncEnabled]);

  useEffect(() => {
    if (syncSettings.currentUser && syncSettings.authToken) void loadOrganizationFeaturePolicy();
  }, [syncSettings.currentUser?.id, syncSettings.currentUser?.organizationId, syncSettings.serverUrl]);

  // ¿La organización tiene clave de IA? Al arrancar, al reanudar la sesión y al volver a la ventana (pudo cambiarla un ADMIN).
  useEffect(() => {
    if (!syncSettings.currentUser || !syncSettings.authToken) return;
    const refresh = () => void loadOrganizationAiKey();
    // Con la sincronización automática apagada, aquí se confirma la cuenta de una app que se abrió sin red.
    const resume = () => { refresh(); void confirmKnownAccount(); };
    refresh();
    window.addEventListener('focus', resume);
    window.addEventListener('online', resume);
    return () => { window.removeEventListener('focus', resume); window.removeEventListener('online', resume); };
  }, [syncSettings.currentUser?.id, syncSettings.currentUser?.organizationId, syncSettings.serverUrl, !!syncSettings.authToken]);

  // Precarga las vistas diferidas tras el arranque para que navegar no muestre pantallas de carga.
  useEffect(() => {
    // En serie: el chunk del PDF es grande y no debe competir con el arranque.
    const preload = async () => { for (const load of [loadProjectHubView, loadSimulatorView, loadClientsHubView, loadCompanyCenterView, loadPDFProposalView]) await preloadInBackground(load); };
    const handle = setTimeout(() => void preload(), 3000);
    return () => clearTimeout(handle);
  }, []);

  // Shell móvil: la ventana no se desplaza (la conversación y las vistas desplazan su propio contenedor).
  useEffect(() => {
    document.documentElement.toggleAttribute('data-mobile-shell', mobile);
    return () => document.documentElement.removeAttribute('data-mobile-shell');
  }, [mobile]);

  // 🌓 Sincronización del Modo Oscuro con Tailwind (html.dark)
  useEffect(() => {
    if (isDark) {
      document.documentElement.classList.add('dark');
    } else {
      document.documentElement.classList.remove('dark');
    }
  }, [isDark]);
  useBrowserThemeColor(shell, isDark);

  return (
    <div aria-hidden={!!activeConflict || undefined} {...(activeConflict ? { inert: '' } : {})}
      data-shell={shell}
      // `relative` + `clip`: lo posicionado dentro (textos `sr-only` de una lista larga) no alarga el documento, y la raíz tampoco se desplaza.
      className={`relative ${mobile ? 'h-[100dvh] w-screen flex flex-col' : 'h-screen w-screen flex flex-row'} overflow-clip transition-colors duration-200 ${
        isDark ? `dark text-zinc-100 ${mobile ? '' : 'bg-[#10141d]'}` : `text-slate-900 ${mobile ? '' : 'bg-[#f4f6fa]'}`
      }`}
    >
      {/* App Launch Splash Screen */}
      <SplashScreen />

      {/* 🧭 1. Dock Vertical Oscuro Estrecho (~64px) */}
      {chrome.primaryDock && <PrimaryIconDock />}
      {chrome.mobileTopBar && (
        <Suspense fallback={<div className="mobile-topbar" data-pdf-chrome="" />}>
          <MobileTopBar surface={surface} menuOpen={navOpen} onOpenMenu={() => setNavOpen(true)} menuButtonRef={menuButton} />
        </Suspense>
      )}
      {chrome.mobileNavDrawer && (
        <Suspense fallback={null}>
          <MobileNavDrawer open={navOpen} onClose={() => setNavOpen(false)} onOpenChat={openChat} returnFocusTo={menuButton} />
        </Suspense>
      )}

      {/* 🖼️ 2. Contenedor Principal con Header Adaptativo y Vistas */}
      <div className={`flex-1 flex-col overflow-hidden min-w-0 ${mobile ? 'min-h-0 w-full mobile-view-surface' : 'h-full'} ${viewCovered ? 'hidden' : 'flex'}`} aria-hidden={isSettingsModalOpen || viewCovered || undefined} {...(isSettingsModalOpen ? { inert: '' } : {})}>
        {(view === 'project-hub' || view === 'simulator' || view === 'pdf-preview') && <Header />}

        <main className="flex-1 flex overflow-hidden min-h-0 w-full">
          <ErrorBoundary onReset={() => setActiveView('dashboard')}>
            {view === 'dashboard' && (
              <div className={`flex-1 flex h-full overflow-hidden w-full${mobile ? ' flex-col' : ''}`}>
                {/* 🌳 Pestaña Clara / Intermedia (Solar Core Tree Explorer); en móvil, plegable sobre la lista */}
                {mobile ? !isTrashActive && <MobileTreePanel><SolarCoreTreeSidebar /></MobileTreePanel> : <SolarCoreTreeSidebar />}
                {/* 🎴 Lienzo Principal de Proyectos o Papelera */}
                {isTrashActive ? <TrashView /> : <DashboardView />}
              </div>
            )}
            <Suspense fallback={<div role="status" className="flex flex-1 items-center justify-center text-sm text-slate-500 dark:text-zinc-400">Cargando…</div>}>
              {view === 'project-hub' && <ProjectHubView />}
              {view === 'companies-hub' && <CompanyCenterView />}
              {view === 'clients-hub' && <ClientsHubView />}
              {view === 'quotations-hub' && <QuotationsHubView />}
              {view === 'quotation-editor' && <QuotationEditorView />}
              {view === 'quotation-library' && <QuotationLibraryView />}
              {view === 'simulator' && <SimulatorView />}
              {view === 'pdf-preview' && <PDFProposalView />}
            </Suspense>
          </ErrorBoundary>
        </main>
        <ReturnToQuotationPill />
      </div>

      <Suspense fallback={null}>
        <AppAssistant />
      </Suspense>
      <AgentRuntimeHost key={`agent-runtime-${sessionGeneration}`} />
      {/* PDF fusionado del asistente: páginas reales fuera de pantalla, solo mientras se genera. */}
      <ProposalPdfRenderHost />

      {/* Global Modals Mounted at Root Level */}
      <ConflictResolutionModal key={`conflict-resolution-${sessionGeneration}`} />
      <NewProjectModal key={`new-project-${sessionGeneration}`} />
      {/* El actualizador es del escritorio; en web una versión nueva llega recargando la página. */}
      {isElectron() && <UpdateModal />}
      <ClientOutdatedNotice />
      <Suspense fallback={null}><AIDatasheetScannerModal key={`ai-datasheet-${sessionGeneration}`} /></Suspense>
      <ImportConflictModal key={`import-conflict-${sessionGeneration}`} />
      <ShareProposalModal key={`share-proposal-${sessionGeneration}`} />
      <SettingsModal key={`settings-modal-${settingsOwner}`} />
      <Suspense fallback={null}><AIPriceCatalogScannerModal key={`ai-catalog-${sessionGeneration}`} /></Suspense>
      <SupplierPricesDetailModal key={`supplier-prices-${sessionGeneration}`} />
      <ConfirmDialog />
      <ReauthDialog />
    </div>
  );
};

export default App;
