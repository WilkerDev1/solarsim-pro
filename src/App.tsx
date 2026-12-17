import React, { useEffect, useRef, useState, lazy, Suspense } from 'react';
import { useSimulationStore } from './store/useSimulationStore';
import { useShallow } from 'zustand/react/shallow';
import { Header } from './components/common/Header';
import { PrimaryIconDock } from './components/layout/PrimaryIconDock';
import { SolarCoreTreeSidebar } from './components/dashboard/sidebar/SolarCoreTreeSidebar';
import { DashboardView } from './components/dashboard/DashboardView';
import { TrashView } from './components/dashboard/TrashView';
import { ClientOutdatedNotice } from './components/common/ClientOutdatedNotice';
import { useAutoUpdateCheck } from './components/common/useAutoUpdateCheck';
import { ConfirmDialog } from './components/common/ConfirmDialog';
import { SplashScreen } from './components/common/SplashScreen';
import { ErrorBoundary } from './components/common/ErrorBoundary';
import { AgentRuntimeHost } from './features/agentTools/AgentRuntimeHost';
import { ProposalPdfRenderHost } from './components/pdf/export/ProposalPdfRenderHost';
import { isElectron } from './platform/runtime';
import { preloadInBackground } from './platform/preloadRecovery';
import { draftOwnerKey } from './utils/draftOwnerKey';
import { ReturnToQuotationPill } from './components/quotations/linked/ReturnToQuotationPill';
import { useShellMode } from './features/shell/useShellMode';
import { useGuardedView } from './features/shell/viewLeaveGuard';
import { enforceViewAccess, restoreShownView } from './features/shell/restoreShownView';
import { allowedView, showsModuleLanding } from './features/session/viewAccess';
import { ModuleLanding } from './features/session/components/ModuleLanding';
import { useBrowserThemeColor } from './features/shell/useBrowserThemeColor';
import { effectiveMobileSurface, shellChrome } from './features/shell/shellMode';
import { useVisualViewportInset } from './features/shell/useVisualViewportInset';
import { assistantVisibleIn } from './features/assistant/assistantScope';
import { useQuotationsFeature } from './features/application/quotationsFeature';
import { MobileTreePanel } from './components/layout/MobileTreePanel';

const lazyNamed = <T extends Record<string, React.ComponentType<any>>, K extends keyof T>(loader: () => Promise<T>, key: K) =>
  lazy(() => loader().then((m) => ({ default: m[key] })));

const loadSimulatorView = () => import('./components/simulator/SimulatorView');
const loadPDFProposalView = () => import('./components/pdf/PDFProposalView');
const loadProjectHubView = () => import('./components/hub/ProjectHubView');
const loadCompanyCenterView = () => import('./components/companies/CompanyCenterView');
const loadClientsHubView = () => import('./components/clients/ClientsHubView');
const loadQuotationsHubView = () => import('./components/quotations/QuotationsHubView');
const loadQuotationEditorView = () => import('./components/quotations/editor/QuotationEditorView');
const loadQuotationLibraryView = () => import('./components/quotations/library/QuotationLibraryView');

const SimulatorView = lazyNamed(loadSimulatorView, 'SimulatorView');
const PDFProposalView = lazyNamed(loadPDFProposalView, 'PDFProposalView');
const ProjectHubView = lazyNamed(loadProjectHubView, 'ProjectHubView');
const CompanyCenterView = lazyNamed(loadCompanyCenterView, 'CompanyCenterView');
const ClientsHubView = lazyNamed(loadClientsHubView, 'ClientsHubView');
const QuotationsHubView = lazyNamed(loadQuotationsHubView, 'QuotationsHubView');
const QuotationEditorView = lazyNamed(loadQuotationEditorView, 'QuotationEditorView');
const QuotationLibraryView = lazyNamed(loadQuotationLibraryView, 'QuotationLibraryView');

const ConflictResolutionModal = lazyNamed(() => import('./components/common/ConflictResolutionModal'), 'ConflictResolutionModal');
const NewProjectModal = lazyNamed(() => import('./components/common/NewProjectModal'), 'NewProjectModal');
const UpdateModal = lazyNamed(() => import('./components/common/UpdateModal'), 'UpdateModal');
const ReauthDialog = lazyNamed(() => import('./features/session/components/ReauthDialog'), 'ReauthDialog');
const AIDatasheetScannerModal = lazyNamed(() => import('./components/common/AIDatasheetScannerModal'), 'AIDatasheetScannerModal');
const ImportConflictModal = lazyNamed(() => import('./components/common/ImportConflictModal'), 'ImportConflictModal');
const ShareProposalModal = lazyNamed(() => import('./components/common/ShareProposalModal'), 'ShareProposalModal');
const SettingsModal = lazyNamed(() => import('./components/settings/SettingsModal'), 'SettingsModal');
const AIPriceCatalogScannerModal = lazyNamed(() => import('./components/common/AIPriceCatalogScannerModal'), 'AIPriceCatalogScannerModal');
const SupplierPricesDetailModal = lazyNamed(() => import('./components/common/SupplierPricesDetailModal'), 'SupplierPricesDetailModal');
const AppAssistant = lazy(() => Promise.all([import('./features/assistant/components/AppAssistant'), import('./features/assistant/assistantStyles')]).then(([m]) => ({ default: m.AppAssistant })));

// Cromo del shell móvil (web con menos de 1024 px): diferido, el escritorio nunca lo descarga ni lo monta.
const MobileTopBar = lazy(() => import('./components/layout/MobileTopBar').then((m) => ({ default: m.MobileTopBar })));
const MobileNavDrawer = lazy(() => import('./components/layout/MobileNavDrawer').then((m) => ({ default: m.MobileNavDrawer })));
const openChat = () => void import('./features/assistant/assistantEntry').then(({ openAssistant }) => openAssistant('dock-menu'));

export const App: React.FC = () => {
  const {
    sessionGeneration, workspaceScope, activeView, setActiveView, sidebarTheme, syncSettings, syncProjectsWithServer,
    isTrashActive, isSettingsModalOpen, activeConflict, isNewProjectModalOpen, isAIDatasheetModalOpen,
    pendingImportConflict, isShareModalOpen, isAIPriceCatalogModalOpen, supplierPriceModalEquipment,
    loadOrganizationFeaturePolicy, loadOrganizationAiKey, confirmKnownAccount, mobileSurface, appAssistantEnabled,
  } = useSimulationStore(useShallow((s) => ({
    sessionGeneration: s.sessionGeneration, workspaceScope: s.workspaceScope, activeView: s.activeView, setActiveView: s.setActiveView,
    sidebarTheme: s.sidebarTheme, syncSettings: s.syncSettings, syncProjectsWithServer: s.syncProjectsWithServer,
    isTrashActive: s.isTrashActive, isSettingsModalOpen: s.isSettingsModalOpen, activeConflict: s.activeConflict,
    isNewProjectModalOpen: s.isNewProjectModalOpen, isAIDatasheetModalOpen: s.isAIDatasheetModalOpen,
    pendingImportConflict: s.pendingImportConflict, isShareModalOpen: s.isShareModalOpen,
    isAIPriceCatalogModalOpen: s.isAIPriceCatalogModalOpen, supplierPriceModalEquipment: s.supplierPriceModalEquipment,
    loadOrganizationFeaturePolicy: s.loadOrganizationFeaturePolicy, loadOrganizationAiKey: s.loadOrganizationAiKey,
    confirmKnownAccount: s.confirmKnownAccount, mobileSurface: s.mobileSurface, appAssistantEnabled: s.appAssistantEnabled,
  })));
  const [settingsMounted, setSettingsMounted] = useState(false);
  useEffect(() => { if (isSettingsModalOpen) setSettingsMounted(true); }, [isSettingsModalOpen]);
  const settingsOwner = draftOwnerKey(workspaceScope, syncSettings, true);
  const isDark = sidebarTheme === 'dark';
  // Permisos por módulo (ADR 0016): nunca se pinta la vista de un módulo sin acceso; el store vuelve a Inicio.
  const view = useGuardedView(activeView, restoreShownView);
  const page = allowedView(view, syncSettings.currentUser);
  const landing = showsModuleLanding(syncSettings.currentUser);
  useEffect(() => { enforceViewAccess(); }, [activeView, isTrashActive, syncSettings.currentUser]);
  useAutoUpdateCheck();

  const shell = useShellMode();
  const chrome = shellChrome(shell);
  const mobile = shell === 'mobile';
  useVisualViewportInset(mobile);
  const quotationsEnabled = useQuotationsFeature();
  const surface = effectiveMobileSurface({
    surface: mobileSurface,
    assistantAvailable: appAssistantEnabled && !isTrashActive && assistantVisibleIn(activeView, { quotations: quotationsEnabled }),
  });
  const viewCovered = mobile && surface === 'chat';
  const [navOpen, setNavOpen] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (!mobile) setNavOpen(false); }, [mobile]);

  // Sincronización automática en segundo plano (omitida con pestaña oculta o sin red).
  useEffect(() => {
    const trySync = () => {
      if (document.visibilityState === 'hidden' || (typeof navigator !== 'undefined' && navigator.onLine === false)) return;
      const state = useSimulationStore.getState();
      if (state.syncSettings.authToken && state.syncSettings.autoSyncEnabled && !state.isSyncing) state.syncProjectsWithServer(true);
    };
    if (syncSettings.authToken && syncSettings.autoSyncEnabled) syncProjectsWithServer(true);
    const interval = setInterval(trySync, 15000);
    const onVisibility = () => { if (document.visibilityState === 'visible') trySync(); };
    window.addEventListener('focus', trySync);
    window.addEventListener('online', trySync);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      clearInterval(interval);
      window.removeEventListener('focus', trySync);
      window.removeEventListener('online', trySync);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [syncSettings.authToken, syncSettings.autoSyncEnabled]);

  useEffect(() => {
    if (syncSettings.currentUser && syncSettings.authToken) void loadOrganizationFeaturePolicy();
  }, [syncSettings.currentUser?.id, syncSettings.currentUser?.organizationId, syncSettings.serverUrl]);

  useEffect(() => {
    if (!syncSettings.currentUser || !syncSettings.authToken) return;
    const refresh = () => void loadOrganizationAiKey();
    const resume = () => { refresh(); void confirmKnownAccount(); };
    refresh();
    window.addEventListener('focus', resume);
    window.addEventListener('online', resume);
    return () => { window.removeEventListener('focus', resume); window.removeEventListener('online', resume); };
  }, [syncSettings.currentUser?.id, syncSettings.currentUser?.organizationId, syncSettings.serverUrl, !!syncSettings.authToken]);

  useEffect(() => {
    const preload = async () => {
      for (const load of [loadProjectHubView, loadSimulatorView, loadClientsHubView, loadCompanyCenterView, loadPDFProposalView]) {
        await preloadInBackground(load);
      }
    };
    const handle = setTimeout(() => void preload(), 3000);
    return () => clearTimeout(handle);
  }, []);

  useEffect(() => {
    document.documentElement.toggleAttribute('data-mobile-shell', mobile);
    return () => document.documentElement.removeAttribute('data-mobile-shell');
  }, [mobile]);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', isDark);
  }, [isDark]);
  useBrowserThemeColor(shell, isDark);

  return (
    <div aria-hidden={!!activeConflict || undefined} {...(activeConflict ? { inert: '' } : {})}
      data-shell={shell}
      className={`relative ${mobile ? 'h-[100dvh] w-screen flex flex-col' : 'h-screen w-screen flex flex-row'} overflow-clip transition-colors duration-200 ${
        isDark ? `dark text-zinc-100 ${mobile ? '' : 'bg-[#10141d]'}` : `text-slate-900 ${mobile ? '' : 'bg-[#f4f6fa]'}`
      }`}
    >
      <SplashScreen />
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

      <div className={`flex-1 flex-col overflow-hidden min-w-0 ${mobile ? 'min-h-0 w-full mobile-view-surface' : 'h-full'} ${viewCovered ? 'hidden' : 'flex'}`} aria-hidden={isSettingsModalOpen || viewCovered || undefined} {...(isSettingsModalOpen ? { inert: '' } : {})}>
        {(page === 'project-hub' || page === 'simulator' || page === 'pdf-preview') && <Header />}
        <main className="flex-1 flex overflow-hidden min-h-0 w-full">
          <ErrorBoundary onReset={() => setActiveView('dashboard')}>
            {page === 'dashboard' && landing && <ModuleLanding />}
            {page === 'dashboard' && !landing && (
              <div className={`flex-1 flex h-full overflow-hidden w-full${mobile ? ' flex-col' : ''}`}>
                {mobile ? !isTrashActive && <MobileTreePanel><SolarCoreTreeSidebar /></MobileTreePanel> : <SolarCoreTreeSidebar />}
                {isTrashActive ? <TrashView /> : <DashboardView />}
              </div>
            )}
            <Suspense fallback={<div role="status" className="flex flex-1 items-center justify-center text-sm text-slate-500 dark:text-zinc-400">Cargando…</div>}>
              {page === 'project-hub' && <ProjectHubView />}
              {page === 'companies-hub' && <CompanyCenterView />}
              {page === 'clients-hub' && <ClientsHubView />}
              {page === 'quotations-hub' && <QuotationsHubView />}
              {page === 'quotation-editor' && <QuotationEditorView />}
              {page === 'quotation-library' && <QuotationLibraryView />}
              {page === 'simulator' && <SimulatorView />}
              {page === 'pdf-preview' && <PDFProposalView />}
            </Suspense>
          </ErrorBoundary>
        </main>
        <ReturnToQuotationPill />
      </div>

      <Suspense fallback={null}>
        <AppAssistant />
      </Suspense>
      <AgentRuntimeHost key={`agent-runtime-${sessionGeneration}`} />
      <ProposalPdfRenderHost />
      {activeConflict && <Suspense fallback={null}><ConflictResolutionModal key={`conflict-resolution-${sessionGeneration}`} /></Suspense>}
      {isNewProjectModalOpen && <Suspense fallback={null}><NewProjectModal key={`new-project-${sessionGeneration}`} /></Suspense>}
      {isElectron() && <Suspense fallback={null}><UpdateModal /></Suspense>}
      {isAIDatasheetModalOpen && <Suspense fallback={null}><AIDatasheetScannerModal key={`ai-datasheet-${sessionGeneration}`} /></Suspense>}
      {pendingImportConflict && <Suspense fallback={null}><ImportConflictModal key={`import-conflict-${sessionGeneration}`} /></Suspense>}
      {isShareModalOpen && <Suspense fallback={null}><ShareProposalModal key={`share-proposal-${sessionGeneration}`} /></Suspense>}
      {(settingsMounted || isSettingsModalOpen) && <Suspense fallback={null}><SettingsModal key={`settings-modal-${settingsOwner}`} /></Suspense>}
      {isAIPriceCatalogModalOpen && <Suspense fallback={null}><AIPriceCatalogScannerModal key={`ai-catalog-${sessionGeneration}`} /></Suspense>}
      {supplierPriceModalEquipment && <Suspense fallback={null}><SupplierPricesDetailModal key={`supplier-prices-${sessionGeneration}`} /></Suspense>}
      <Suspense fallback={null}><ReauthDialog /></Suspense>
      <ClientOutdatedNotice />
      <ConfirmDialog />
    </div>
  );
};

export default App;
