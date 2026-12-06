import React, { useEffect, useRef, useState } from 'react';
import { ProjectSimulation, FinancialSummaryResult, ClientInfo, SystemSpecs, UtilityRates, FinancialParams } from '../../../types';
import { useSimulationStore } from '../../../store/useSimulationStore';
import { ParameterDockPanel } from './ParameterDockPanel';
import {
  toggleAll, financialsBadge, loadOpenSections, saveOpenSections, toggleSection as toggleSectionState,
  type DockSectionKey, type OpenSections,
} from '../params/logic/dockSections';
import { ClientParamsSection } from './ClientParamsSection';
import { RatesParamsSection } from './RatesParamsSection';
import { EquipmentParamsSection } from './EquipmentParamsSection';
import { PricingParamsSection } from './PricingParamsSection';
import { FinancialsParamsSection } from './FinancialsParamsSection';
import { parameterSidebarCssWidth } from './sidebarWidth';
import { useDockHighlight } from './useDockHighlight';

interface ParameterSidebarProps {
  project: ProjectSimulation;
  projects: ProjectSimulation[];
  summary: FinancialSummaryResult;
  sidebarWidth: number;
  isDragging: boolean;
  onMouseDown: (e: React.MouseEvent) => void;
  isFetchingSolar: boolean;
  solarApiStatus: string | null;
  onFetchSolarApi: () => void;
  updateClient: (client: Partial<ClientInfo>) => void;
  updateSpecs: (specs: Partial<SystemSpecs>) => void;
  updateRates: (rates: Partial<UtilityRates>) => void;
  updateFinancials: (financials: Partial<FinancialParams>) => void;
  /** Tarifas y specs de una misma acción (distribuidora o tarifa con su perfil) en un solo lote de la transacción. */
  updateRatesAndSpecs?: (rates: Partial<UtilityRates>, specs?: Partial<SystemSpecs> | null) => void;
  /** Shell móvil: panel a todo el ancho con su único scroll, sin asa de redimensionado; oculto (montado) fuera de «Parámetros». */
  mobile?: boolean;
  hidden?: boolean;
}

export const ParameterSidebar: React.FC<ParameterSidebarProps> = ({
  project,
  projects,
  summary,
  sidebarWidth,
  isDragging,
  onMouseDown,
  isFetchingSolar,
  solarApiStatus,
  onFetchSolarApi,
  updateClient,
  updateSpecs,
  updateRates,
  updateFinancials,
  updateRatesAndSpecs,
  mobile = false,
  hidden = false,
}) => {
  const [isIdUnlocked, setIsIdUnlocked] = useState(false);

  const userId = useSimulationStore((st) => st.syncSettings.currentUser?.id);
  const [openSections, setOpenSections] = useState<OpenSections>(() => loadOpenSections(userId));

  // Recarga el estado recordado si cambia el usuario autenticado.
  const loadedFor = useRef(userId);
  useEffect(() => {
    if (loadedFor.current === userId) return;
    loadedFor.current = userId;
    setOpenSections(loadOpenSections(userId));
  }, [userId]);

  const updateOpen = (next: OpenSections) => {
    setOpenSections(next);
    saveOpenSections(next, userId);
  };
  const toggleSection = (key: DockSectionKey) => updateOpen(toggleSectionState(openSections, key));
  const toggleAllSections = () => updateOpen(toggleAll(openSections));
  const badge = financialsBadge(project.financials);
  // F5a: lo que cambia el asistente se destaca en su control (sin abrir secciones, desplazar ni mover el foco).
  const asideRef = useRef<HTMLElement>(null);
  const changeHints = useDockHighlight(project.id, openSections, asideRef);

  const renderBody = (key: DockSectionKey): React.ReactNode => {
    switch (key) {
      case 'client':
        return (
          <ClientParamsSection
            project={project}
            projects={projects}
            isIdUnlocked={isIdUnlocked}
            setIsIdUnlocked={setIsIdUnlocked}
            isFetchingSolar={isFetchingSolar}
            solarApiStatus={solarApiStatus}
            onFetchSolarApi={onFetchSolarApi}
            updateClient={updateClient}
          />
        );
      case 'rates':
        return <RatesParamsSection project={project} updateRates={updateRates} updateSpecs={updateSpecs} updateRatesAndSpecs={updateRatesAndSpecs} />;
      case 'equipment':
        return <EquipmentParamsSection project={project} summary={summary} updateSpecs={updateSpecs} />;
      case 'costs':
        return <PricingParamsSection project={project} summary={summary} updateSpecs={updateSpecs} />;
      case 'financials':
        return <FinancialsParamsSection project={project} updateFinancials={updateFinancials} />;
    }
  };

  return (
    <>
      {/* Mismo <aside> en móvil y escritorio para que cruzar 1024 px nunca desmonte borradores de CommitNumberField. */}
      <aside
        ref={asideRef}
        id={mobile ? 'sim-m-pane-parametros' : undefined}
        role={mobile ? 'tabpanel' : undefined}
        aria-labelledby={mobile ? 'sim-m-tab-parametros' : undefined}
        hidden={mobile ? hidden : undefined}
        data-sim-pane={mobile ? 'parametros' : undefined}
        style={mobile ? undefined : { width: parameterSidebarCssWidth(sidebarWidth) }}
        className={mobile
          ? 'sim-m-pane min-h-0 flex-1 overflow-y-auto overscroll-contain bg-pd-panel'
          : 'flex flex-col shrink-0 h-full overflow-y-auto z-10 bg-pd-panel border-r border-pd-border shadow-sm transition-[background-color,border-color,color] duration-200'}
      >
        <ParameterDockPanel
          open={openSections}
          onToggle={toggleSection}
          onToggleAll={toggleAllSections}
          financialsBadge={badge}
          changeHints={changeHints}
          renderBody={renderBody}
        />
      </aside>

      {/* Vertical Drag Handle for Sidebar Resizing */}
      {!mobile && (
        <div
          onMouseDown={onMouseDown}
          className={`w-1.5 hover:w-2 hover:bg-pd-accent cursor-col-resize shrink-0 transition-all z-20 relative group select-none ${
            isDragging ? 'bg-pd-accent w-2' : 'bg-pd-border'
          }`}
          title="Arrastra para cambiar el ancho de la barra de parámetros"
        >
          <div className="absolute inset-y-0 -left-1 -right-1 cursor-col-resize" />
        </div>
      )}
    </>
  );
};
