/**
 * La app real con datos locales sintéticos, sin sesión ni red: para revisar el shell móvil (web con menos de 1024 px) y la
 * paridad de escritorio redimensionando la ventana. `?empty` arranca sin propuestas; `?light` en tema claro.
 */
import React from 'react';
import { createRoot } from 'react-dom/client';
import App from '../../../src/App';
import { useSimulationStore } from '../../../src/store/useSimulationStore';
import { BENCHMARK_PROJECT } from '../../../src/engine/referenceCase';
import { DEFAULT_EQUIPMENT_CATALOG } from '../../../src/data/defaultEquipmentCatalog';
import { DEFAULT_LOCAL_COMPANY } from '../../../src/types';
import '../../../src/index.css';

const query = new URLSearchParams(location.search);
const project = { ...structuredClone(BENCHMARK_PROJECT), id: 'qa-mobile-shell', syncStatus: 'local_only' as const };
useSimulationStore.setState({
  workspaceScope: 'local', organizationWorkspaces: {}, projects: query.has('empty') ? [] : [project], activeProjectId: query.has('empty') ? '' : project.id,
  folders: [], snapshotsByProject: {}, projectConflicts: {}, projectDeletionQueue: [], companies: [DEFAULT_LOCAL_COMPANY], activeCompanyId: DEFAULT_LOCAL_COMPANY.id,
  equipmentCatalog: structuredClone(DEFAULT_EQUIPMENT_CATALOG), sidebarTheme: query.has('light') ? 'light' : 'dark', activeView: 'dashboard', mobileSurface: 'chat',
  appAssistantEnabled: true, isSettingsModalOpen: false, isTrashActive: false, sessionGeneration: 1,
  syncSettings: { ...useSimulationStore.getState().syncSettings, authToken: null, currentUser: null, autoSyncEnabled: false, lastSyncTimestamp: null },
});
createRoot(document.getElementById('root')!).render(<App />);
