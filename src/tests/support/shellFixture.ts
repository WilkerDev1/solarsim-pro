// Soporte de las suites del shell móvil: store real con una propuesta y una sesión del asistente con modelo guionizado.
import { useSimulationStore } from '../../store/useSimulationStore';
import { BENCHMARK_PROJECT } from '../../engine/referenceCase';
import { DEFAULT_EQUIPMENT_CATALOG } from '../../data/defaultEquipmentCatalog';
import { DEFAULT_SIMULATION_SETTINGS } from '../../store/defaultSimulationSettings';
import { DEFAULT_AGENT_POLICY } from '../../store/slices/agentSlice';
import { DEFAULT_FEATURE_SETTINGS } from '../../../shared/applicationFeatures';
import { EMPTY_UNDO_HISTORY } from '../../store/undo/projectUndoJournal';
import { resetAssistantToolPorts } from '../../features/agentTools/appAssistant/ports';
import { createAssistantSession, type AssistantSession } from '../../features/assistant/session/assistantSession';
import { ScriptedLlm } from './scriptedLlm';
import type { ProjectSimulation } from '../../types';

export const store = useSimulationStore;
export const s = () => store.getState();
export const base: ProjectSimulation = { ...structuredClone(BENCHMARK_PROJECT), id: 'shell-base', syncStatus: 'local_only' };

export const resetStore = (patch: Record<string, unknown> = {}) => store.setState({
  appAssistantEnabled: true, workspaceScope: 'local', projects: [structuredClone(base)], activeProjectId: base.id, activeView: 'simulator',
  equipmentCatalog: structuredClone(DEFAULT_EQUIPMENT_CATALOG), deletedEquipmentIds: [], equipmentConflicts: {}, sessionGeneration: 0,
  defaultSimulationSettings: DEFAULT_SIMULATION_SETTINGS, localFeatureSettings: { ...DEFAULT_FEATURE_SETTINGS },
  agentPolicy: DEFAULT_AGENT_POLICY, agentActivity: [], pendingAgentActions: [], undoHistory: EMPTY_UNDO_HISTORY, canUndo: false, canRedo: false,
  geminiApiKey: 'synthetic-key', geminiModel: 'gemini-4-hydrogen', isNewProjectModalOpen: false, isSettingsModalOpen: false, isTrashActive: false,
  isAIDatasheetModalOpen: false, isAIPriceCatalogModalOpen: false, isShareModalOpen: false, mobileSurface: 'chat',
  syncSettings: { ...s().syncSettings, currentUser: null, authToken: null, autoSyncEnabled: false },
  ...patch,
});

let turnSeq = 0;
/** Sesión con una conversación ya cerrada (un mensaje y su respuesta) y un borrador a medio escribir. */
export async function sessionWithConversation(draft = 'Ponle baterías'): Promise<AssistantSession> {
  resetAssistantToolPorts();
  const llm = new ScriptedLlm();
  const session = createAssistantSession({ createClient: () => llm, newTurnId: () => `shell-turn-${++turnSeq}`, sleep: async () => {} });
  session.connectPorts();
  session.setPanelOpen(true);
  llm.push({ text: 'La propuesta tiene 10 paneles.' });
  session.setDraft('Resume esta propuesta');
  await session.send();
  session.setDraft(draft);
  return session;
}

/** Lo que cruzar de shell o cambiar de superficie nunca debe tocar. */
export const conversationSnapshot = (session: AssistantSession) => {
  const state = session.getState();
  return { messages: state.messages, draft: state.draft, owner: state.owner, busy: state.busy };
};
