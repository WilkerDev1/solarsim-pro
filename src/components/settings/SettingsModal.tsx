import React, { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { useSimulationStore } from '../../store/useSimulationStore';
import { useShellMode } from '../../features/shell/useShellMode';
import { useShallow } from 'zustand/react/shallow';
import { SettingsSidebar } from './SettingsSidebar';
import { settingsSections, resolveSettingsSection, SettingsSectionId } from './settingsNavigation';
import { settingsEscapeCloses } from './settingsEscape';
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
  const { isSettingsModalOpen, closeSettingsModal, sidebarTheme, toggleSidebarTheme, settingsActiveTab } = useSimulationStore(useShallow((s) => ({ isSettingsModalOpen: s.isSettingsModalOpen, closeSettingsModal: s.closeSettingsModal, sidebarTheme: s.sidebarTheme, toggleSidebarTheme: s.toggleSidebarTheme, settingsActiveTab: s.settingsActiveTab })));
  const [activeSection, setActiveSection] = useState<SettingsSectionId>('cuenta');
  const [visitedSections, setVisitedSections] = useState<Set<SettingsSectionId>>(new Set());
  const scrollRef = useRef<HTMLElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const isDark = sidebarTheme === 'dark';

  useEffect(() => {
    if (!isSettingsModalOpen) return;
    const section = resolveSettingsSection(settingsActiveTab);
    setActiveSection(section);
    // Reauthentication can navigate to Account while the workspace is open.
    // Keep other visited forms mounted until their owner actually changes.
    setVisitedSections((previous) => new Set([...previous, section]));
  }, [isSettingsModalOpen, settingsActiveTab]);
  useEffect(() => {
    if (!isSettingsModalOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      // Un Escape que nace dentro de un modal abierto (ofertas, confirmación) es de ese modal, no de Ajustes.
      if (settingsEscapeCloses(event)) closeSettingsModal();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isSettingsModalOpen, closeSettingsModal]);
  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
    if (isSettingsModalOpen) headingRef.current?.focus();
  }, [activeSection, isSettingsModalOpen]);

  const mobile = useShellMode() === 'mobile';
  if (!isSettingsModalOpen) return null;
  const section = settingsSections.find((item) => item.id === activeSection)!;
  return (
    <div
      data-settings-shell={mobile ? 'mobile' : 'desktop'}
      className={`settings-workspace fixed inset-y-0 right-0 flex overflow-hidden ${mobile ? 'left-0 z-50 flex-col sm:flex-row' : 'left-16 z-40 border-l border-slate-200 dark:border-zinc-800'} ${isDark ? 'dark bg-zinc-950 text-zinc-100' : 'bg-slate-50 text-slate-900'}`}
      style={mobile ? { paddingTop: 'env(safe-area-inset-top)', paddingBottom: 'env(safe-area-inset-bottom)' } : undefined}
    >
      <SettingsSidebar activeSection={activeSection} onSelectSection={(id) => {
        setActiveSection(id);
        // Keep visited forms mounted so navigating does not discard local edits.
        setVisitedSections((previous) => new Set([...previous, id]));
      }} onClose={closeSettingsModal} isDark={isDark} onToggleTheme={toggleSidebarTheme} />
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex min-h-16 items-center justify-between gap-3 border-b border-slate-200 bg-white px-4 sm:px-6 dark:border-zinc-800 dark:bg-zinc-900">
          <h2 ref={headingRef} tabIndex={-1} className="text-sm font-semibold text-slate-800 dark:text-zinc-100 focus:outline-none">Configuración <span className="mx-3 font-normal text-slate-400" aria-hidden="true">/</span> {section.label}</h2>
          {mobile && (
            <button type="button" onClick={closeSettingsModal} aria-label="Cerrar configuración" className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-100 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800">
              <X size={18} aria-hidden="true" />
            </button>
          )}
        </header>
        <main ref={scrollRef} aria-label={section.label} className="min-h-0 flex-1 overflow-y-auto px-6 py-8 lg:px-10">
          <div className="mx-auto w-full max-w-5xl pb-12">
            {settingsSections.filter((item) => visitedSections.has(item.id)).map((item) => {
              const Component = sectionComponents[item.id];
              return <div key={item.id} hidden={activeSection !== item.id}><Component /></div>;
            })}
          </div>
        </main>
      </div>
    </div>
  );
};
