import React from 'react';
import { useSimulationStore } from '../../store/useSimulationStore';
import { useShellMode } from '../../features/shell/useShellMode';
import { useShallow } from 'zustand/react/shallow';
import { SettingsSectionId } from './settingsNavigation';
import { settingsIndexStatus } from './settingsMobileNav';
import { aiReady } from '../../features/ai/aiAccess';
import { useAiAccess } from '../../features/ai/aiClient';
import { sessionStatus } from '../../features/session/cloudAccess';
import { SettingsWorkspace } from './SettingsWorkspace';
import { ProfileSection } from './sections/ProfileSection';
import { SimulationPreferencesSection } from './sections/SimulationPreferencesSection';
import { IntegrationsSection } from './sections/IntegrationsSection';
import { EquipmentSection } from './sections/EquipmentSection';
import { CloudflareProposalsSection } from './sections/CloudflareProposalsSection';
import { OrganizationSection } from './sections/OrganizationSection';
import { ApplicationFeaturesSection } from './sections/ApplicationFeaturesSection';
import { BackupSection } from './sections/BackupSection';
import { AgentsSection } from './sections/AgentsSection';

const sectionComponents: Record<SettingsSectionId, React.ComponentType> = {
  funciones: ApplicationFeaturesSection, cuenta: ProfileSection, preferencias: SimulationPreferencesSection, integraciones: IntegrationsSection,
  catalogo: EquipmentSection, cloudflare: CloudflareProposalsSection, organizacion: OrganizationSection, respaldo: BackupSection, agentes: AgentsSection,
};

export const SettingsModal: React.FC = () => {
  const { isSettingsModalOpen, closeSettingsModal, sidebarTheme, toggleSidebarTheme, settingsActiveTab, session, user } = useSimulationStore(useShallow((s) => ({
    isSettingsModalOpen: s.isSettingsModalOpen, closeSettingsModal: s.closeSettingsModal, sidebarTheme: s.sidebarTheme, toggleSidebarTheme: s.toggleSidebarTheme, settingsActiveTab: s.settingsActiveTab,
    session: sessionStatus(s.syncSettings), user: s.syncSettings.currentUser,
  })));
  const ai = useAiAccess();
  const mobile = useShellMode() === 'mobile';
  return (
    <SettingsWorkspace
      open={isSettingsModalOpen}
      tab={settingsActiveTab}
      mobile={mobile}
      isDark={sidebarTheme === 'dark'}
      onClose={closeSettingsModal}
      onToggleTheme={toggleSidebarTheme}
      sections={sectionComponents}
      indexStatus={mobile ? settingsIndexStatus({ sessionStatus: session, hasAiKey: aiReady(ai) }) : undefined}
      accountLabel={user ? user.name || user.email : undefined}
    />
  );
};
