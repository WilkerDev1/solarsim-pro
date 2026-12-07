import React, { useState, useRef, useEffect } from "react";
import { useSimulationStore } from "../../store/useSimulationStore";
import { activeAiModel } from "../../store/slices/aiSlice";
import { LLM_PROVIDER_NAMES } from "../../services/llm/errors";
import { useShallow } from 'zustand/react/shallow';
import {
  Sun,
  Moon,
  FileText,
  Sparkles,
  Cpu,
  Tag,
  Plus,
  RefreshCw,
  Settings,
  Trash2,
  X,
  Building2,
  Users,
  ReceiptText,
} from "lucide-react";

import { aiMenuStackClass } from "./aiMenuStack";
import { SessionStatusIndicator } from "../../features/session/components/SessionStatusIndicator";
import { enforceQuotationsFeature, isQuotationsView, useQuotationsFeature } from "../../features/application/quotationsFeature";
import { isElectron } from "../../platform/runtime";

interface PrimaryIconDockProps {
  beforeNavigate?: () => void;
  assistantActive?: boolean;
}

export const PrimaryIconDock: React.FC<PrimaryIconDockProps> = ({
  beforeNavigate,
  assistantActive = false,
}) => {
  const {
    activeView,
    setActiveView,
    sidebarTheme,
    toggleSidebarTheme,
    openNewProjectModal,
    openAIDatasheetModal,
    openAIPriceCatalogModal,
    openUpdateModal,
    openSettingsModal,
    isSettingsModalOpen,
    closeSettingsModal,
    updateInfo,
    setActiveFolderId,
    setActiveTeamMemberFilter,
    isTrashActive,
    setIsTrashActive,
    projects,
    aiProvider,
    activeModel,
  } = useSimulationStore(useShallow((s) => ({ activeView: s.activeView, setActiveView: s.setActiveView, sidebarTheme: s.sidebarTheme, toggleSidebarTheme: s.toggleSidebarTheme, openNewProjectModal: s.openNewProjectModal, openAIDatasheetModal: s.openAIDatasheetModal, openAIPriceCatalogModal: s.openAIPriceCatalogModal, openUpdateModal: s.openUpdateModal, openSettingsModal: s.openSettingsModal, isSettingsModalOpen: s.isSettingsModalOpen, closeSettingsModal: s.closeSettingsModal, updateInfo: s.updateInfo, setActiveFolderId: s.setActiveFolderId, setActiveTeamMemberFilter: s.setActiveTeamMemberFilter, isTrashActive: s.isTrashActive, setIsTrashActive: s.setIsTrashActive, projects: s.projects, aiProvider: s.aiProvider, activeModel: activeAiModel(s) })));

  const [isAIMenuOpen, setIsAIMenuOpen] = useState(false);
  const aiMenuRef = useRef<HTMLDivElement>(null);
  const quotationsEnabled = useQuotationsFeature();
  const quotationsActive = !assistantActive && !isSettingsModalOpen && isQuotationsView(activeView);

  // Apagar la función estando en cotizaciones vuelve a Inicio (solo cambia la vista).
  useEffect(() => {
    enforceQuotationsFeature();
  }, [quotationsEnabled, activeView]);

  const isDark = sidebarTheme === "dark";
  const hasUpdate =
    updateInfo.state === "downloaded" || updateInfo.state === "downloading";
  const trashedCount = React.useMemo(
    () => projects.filter((p) => p.isDeleted).length,
    [projects],
  );

  // Close AI flyout when clicking outside or pressing Escape
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (
        aiMenuRef.current &&
        !aiMenuRef.current.contains(event.target as Node)
      ) {
        setIsAIMenuOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setIsAIMenuOpen(false);
      }
    };
    if (isAIMenuOpen) {
      document.addEventListener("mousedown", handleClickOutside);
      document.addEventListener("keydown", handleKeyDown, true);
    }
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [isAIMenuOpen]);

  return (
    <aside
      className={`w-16 h-full bg-slate-900 border-r border-slate-800 flex flex-col items-center justify-between gap-2 py-4 [@media(max-height:600px)]:py-2 overflow-y-auto overflow-x-hidden [scrollbar-width:none] shrink-0 ${aiMenuStackClass(isAIMenuOpen)} select-none relative`}
      aria-label="Barra de Navegación Principal"
      onKeyDown={(event) => {
        if (event.key === "Escape" && isAIMenuOpen) {
          event.preventDefault();
          event.stopPropagation();
          setIsAIMenuOpen(false);
        }
      }}
    >
      {/* Zona Superior: Theme Toggle & Navegación */}
      <div className="flex flex-col items-center gap-5 [@media(max-height:600px)]:gap-2 w-full">
        {/* Toggle de Tema (Sol/Luna) */}
        <button
          onClick={toggleSidebarTheme}
          className="w-10 h-10 rounded-lg bg-[#2e3748] hover:bg-[#384358] text-amber-400 border border-[#3e4b62] flex items-center justify-center transition-all cursor-pointer group"
          title={`Cambiar a ${isDark ? "Modo Claro" : "Modo Oscuro"}`}
        >
          {isDark ? (
            <Sun className="w-5 h-5 group-hover:rotate-45 transition-transform" />
          ) : (
            <Moon className="w-5 h-5 group-hover:-rotate-12 transition-transform" />
          )}
        </button>

        {/* Separador sutil */}
        <div className="w-8 h-[1px] bg-[#2a3444]" />

        {/* Iconos de Acción Principal */}
        <nav className="flex flex-col items-center gap-3 [@media(max-height:600px)]:gap-1 w-full px-2">
          {/* 1. Proyectos / Dashboard */}
          <button
            onClick={() => {
              beforeNavigate?.();
              if (isSettingsModalOpen) closeSettingsModal();
              setActiveView("dashboard");
              setIsTrashActive(false);
              setActiveFolderId(null);
              setActiveTeamMemberFilter(null);
              setIsAIMenuOpen(false);
            }}
            className={`w-11 h-11 rounded-lg flex items-center justify-center transition-all cursor-pointer relative ${
              !assistantActive &&
              !isSettingsModalOpen &&
              activeView === "dashboard" &&
              !isTrashActive
                ? "bg-emerald-900/60 text-emerald-300"
                : "text-slate-400 hover:text-white hover:bg-[#283243]"
            }`}
            aria-current={
              !assistantActive &&
              !isSettingsModalOpen &&
              activeView === "dashboard" &&
              !isTrashActive
                ? "page"
                : undefined
            }
            title="Catálogo de Proyectos (Home)"
          >
            <FileText className="w-5 h-5" />
            {!assistantActive &&
              !isSettingsModalOpen &&
              activeView === "dashboard" &&
              !isTrashActive && (
                <span className="absolute -left-2 top-1/2 -translate-y-1/2 w-1.5 h-6 bg-emerald-400 rounded-r-full" />
              )}
          </button>

          {/* 2. Centro de Empresas & Perfiles (Logos, Membretes y Firmas) */}
          <button
            onClick={() => {
              beforeNavigate?.();
              if (isSettingsModalOpen) closeSettingsModal();
              setActiveView("companies-hub");
              setIsTrashActive(false);
              setIsAIMenuOpen(false);
            }}
            className={`w-11 h-11 rounded-lg flex items-center justify-center transition-all cursor-pointer relative ${
              !assistantActive &&
              !isSettingsModalOpen &&
              activeView === "companies-hub"
                ? "bg-emerald-900/60 text-emerald-300"
                : "text-slate-400 hover:text-white hover:bg-[#283243]"
            }`}
            title="Centro de Empresas & Perfiles (Logos, Membretes y Firmas)"
          >
            <Building2 className="w-5 h-5" />
            {!assistantActive &&
              !isSettingsModalOpen &&
              activeView === "companies-hub" && (
                <span className="absolute -left-2 top-1/2 -translate-y-1/2 w-1.5 h-6 bg-emerald-400 rounded-r-full" />
              )}
          </button>

          {/* Directorio de clientes */}
          <button
            onClick={() => {
              beforeNavigate?.();
              if (isSettingsModalOpen) closeSettingsModal();
              setActiveView("clients-hub");
              setIsTrashActive(false);
              setIsAIMenuOpen(false);
            }}
            className={`w-11 h-11 rounded-lg flex items-center justify-center transition-all cursor-pointer relative ${
              !assistantActive &&
              !isSettingsModalOpen &&
              activeView === "clients-hub"
                ? "bg-emerald-900/60 text-emerald-300"
                : "text-slate-400 hover:text-white hover:bg-[#283243]"
            }`}
            aria-current={
              !assistantActive &&
              !isSettingsModalOpen &&
              activeView === "clients-hub"
                ? "page"
                : undefined
            }
            aria-label="Clientes"
            title="Clientes: directorio y propuestas enlazadas"
          >
            <Users className="w-5 h-5" />
            {!assistantActive &&
              !isSettingsModalOpen &&
              activeView === "clients-hub" && (
                <span className="absolute -left-2 top-1/2 -translate-y-1/2 w-1.5 h-6 bg-emerald-400 rounded-r-full" />
              )}
          </button>

          {/* Cotizaciones: catálogo y editor (función registrada `quotations`) */}
          {quotationsEnabled && (
            <button
              onClick={() => {
                beforeNavigate?.();
                if (isSettingsModalOpen) closeSettingsModal();
                setActiveView("quotations-hub");
                setIsTrashActive(false);
                setIsAIMenuOpen(false);
              }}
              className={`w-11 h-11 rounded-lg flex items-center justify-center transition-all cursor-pointer relative ${
                quotationsActive
                  ? "bg-emerald-900/60 text-emerald-300"
                  : "text-slate-400 hover:text-white hover:bg-[#283243]"
              }`}
              aria-current={quotationsActive ? "page" : undefined}
              aria-label="Cotizaciones"
              title="Cotizaciones: catálogo y editor"
            >
              <ReceiptText className="w-5 h-5" aria-hidden="true" />
              {quotationsActive && (
                <span className="absolute -left-2 top-1/2 -translate-y-1/2 w-1.5 h-6 bg-emerald-400 rounded-r-full" />
              )}
            </button>
          )}

          {/* 3. Botón Unificado de IA con Menú Selector */}
          <div className="relative">
            <button
              aria-expanded={isAIMenuOpen}
              aria-current={assistantActive ? "page" : undefined}
              onClick={() => setIsAIMenuOpen(!isAIMenuOpen)}
              className={`w-11 h-11 rounded-lg flex items-center justify-center transition-all cursor-pointer group relative ${
                isAIMenuOpen || assistantActive
                  ? "bg-purple-500/25 text-purple-300 border border-purple-500/50 shadow-md shadow-purple-950/50 font-bold"
                  : "text-slate-400 hover:text-purple-300 hover:bg-[#283243]"
              }`}
              title="Herramientas de Inteligencia Artificial (Facturas, Datasheets y Precios)"
            >
              <Sparkles className="w-5 h-5 transition-colors" />
              {(isAIMenuOpen || assistantActive) && (
                <span className="absolute -left-2 top-1/2 -translate-y-1/2 w-1.5 h-6 bg-purple-400 rounded-r-full" />
              )}
            </button>

            {/* Menú Desplegable / Selector Flotante de IA */}
            {isAIMenuOpen && (
              <div
                ref={aiMenuRef}
                className="fixed left-[4.5rem] top-28 w-80 max-h-[calc(100vh-8rem)] overflow-y-auto bg-[#161b24]/95 border border-[#2d3748] rounded-2xl shadow-2xl p-2.5 flex flex-col gap-1.5 z-50 backdrop-blur-xl animate-in fade-in zoom-in-95 duration-150"
              >
                {/* Cabecera del Menú */}
                <div className="flex items-center justify-between px-3 py-2 border-b border-[#242c3b] mb-1">
                  <div className="flex items-center gap-2">
                    <div className="w-6 h-6 rounded-lg bg-purple-500/20 text-purple-400 flex items-center justify-center">
                      <Sparkles className="w-3.5 h-3.5" />
                    </div>
                    <div>
                      <h4 className="text-xs font-bold text-white tracking-wide">
                        Herramientas de IA
                      </h4>
                      <p className="text-[10px] text-slate-400">
                        {LLM_PROVIDER_NAMES[aiProvider]}
                      </p>
                    </div>
                  </div>
                  <button
                    onClick={() => setIsAIMenuOpen(false)}
                    className="p-1 rounded-lg hover:bg-[#242c3b] text-slate-400 hover:text-white transition-colors cursor-pointer"
                    title="Cerrar"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>

                {/* Opción 1: el asistente único */}
                <button
                  onClick={() => {
                    beforeNavigate?.();
                    if (isSettingsModalOpen) closeSettingsModal();
                    setIsAIMenuOpen(false);
                    void import("../../features/assistant/assistantEntry").then(({ openAssistant }) => openAssistant('dock-menu'));
                  }}
                  className="w-full p-2.5 rounded-lg hover:bg-[#202734] transition-all flex items-center gap-3 text-left group cursor-pointer border border-transparent hover:border-purple-500/30"
                >
                  <div className="w-9 h-9 rounded-lg bg-purple-500/15 group-hover:bg-purple-500/25 text-purple-400 flex items-center justify-center shrink-0 transition-colors">
                    <FileText className="w-4.5 h-4.5 group-hover:scale-105 transition-transform" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="text-xs font-bold text-white group-hover:text-purple-300 flex items-center justify-between">
                      <span>Asistente</span>
                    </div>
                    <p className="text-[11px] text-slate-400 line-clamp-2 mt-0.5 leading-snug">
                      Crea propuestas, lee facturas y edita la propuesta
                      abierta, con deshacer.
                    </p>
                  </div>
                </button>

                {/* Opción 2: Fichas Técnicas (Datasheets) */}
                <button
                  onClick={() => {
                    beforeNavigate?.();
                    if (isSettingsModalOpen) closeSettingsModal();
                    setIsAIMenuOpen(false);
                    openAIDatasheetModal();
                  }}
                  className="w-full p-2.5 rounded-lg hover:bg-[#202734] transition-all flex items-center gap-3 text-left group cursor-pointer border border-transparent hover:border-cyan-500/30"
                >
                  <div className="w-9 h-9 rounded-lg bg-cyan-500/15 group-hover:bg-cyan-500/25 text-cyan-400 flex items-center justify-center shrink-0 transition-colors">
                    <Cpu className="w-4.5 h-4.5 group-hover:scale-105 transition-transform" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="text-xs font-bold text-white group-hover:text-cyan-300 flex items-center justify-between">
                      <span>Escanear Ficha Técnica</span>
                      <span className="text-[9px] px-1.5 py-0.5 rounded-md bg-cyan-500/20 text-cyan-300 font-mono">
                        Datasheet
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-400 line-clamp-2 mt-0.5 leading-snug">
                      Extrae parámetros de paneles, inversores y baterías BESS.
                    </p>
                  </div>
                </button>

                {/* Opción 3: Listas de Precios de Proveedores */}
                <button
                  onClick={() => {
                    beforeNavigate?.();
                    if (isSettingsModalOpen) closeSettingsModal();
                    setIsAIMenuOpen(false);
                    openAIPriceCatalogModal();
                  }}
                  className="w-full p-2.5 rounded-lg hover:bg-[#202734] transition-all flex items-center gap-3 text-left group cursor-pointer border border-transparent hover:border-emerald-500/30"
                >
                  <div className="w-9 h-9 rounded-lg bg-emerald-500/15 group-hover:bg-emerald-500/25 text-emerald-400 flex items-center justify-center shrink-0 transition-colors">
                    <Tag className="w-4.5 h-4.5 group-hover:scale-105 transition-transform" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="text-xs font-bold text-white group-hover:text-emerald-300 flex items-center justify-between">
                      <span>Escanear Lista de Precios</span>
                      <span className="text-[9px] px-1.5 py-0.5 rounded-md bg-emerald-500/20 text-emerald-300 font-mono">
                        Precios
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-400 line-clamp-2 mt-0.5 leading-snug">
                      Procesa cotizaciones y listas de distribuidores con
                      coincidencia inteligente.
                    </p>
                  </div>
                </button>

                {/* Pie de Menú: Configuración de IA */}
                <div className="pt-2 mt-1 border-t border-[#242c3b] flex items-center justify-between px-2.5">
                  <span className="text-[10px] text-slate-400 truncate max-w-[170px]">
                    Modelo:{" "}
                    <span className="text-zinc-300 font-mono">
                      {activeModel}
                    </span>
                  </span>
                  <button
                    onClick={() => {
                      beforeNavigate?.();
                      setIsAIMenuOpen(false);
                      openSettingsModal("ai");
                    }}
                    className="text-[10px] font-semibold text-purple-400 hover:text-purple-300 transition-colors flex items-center gap-1 cursor-pointer"
                  >
                    <Settings className="w-3 h-3" />
                    <span>Ajustes IA</span>
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* 3. Acción Rápida: Crear Nueva Simulación */}
          <button
            onClick={() => {
              beforeNavigate?.();
              if (isSettingsModalOpen) closeSettingsModal();
              setIsAIMenuOpen(false);
              openNewProjectModal();
            }}
            className="w-11 h-11 rounded-lg flex items-center justify-center text-slate-400 hover:text-emerald-300 hover:bg-[#283243] transition-all cursor-pointer group"
            title="Crear Nueva Simulación (+)"
          >
            <Plus className="w-5 h-5 transition-colors" />
          </button>
        </nav>
      </div>

      {/* Zona Inferior: Actualizaciones & Ajustes */}
      <div className="flex flex-col items-center gap-3 [@media(max-height:600px)]:gap-1 w-full px-2">
        {/* Papelera de Reciclaje */}
        <button
          onClick={() => {
            beforeNavigate?.();
            if (isSettingsModalOpen) closeSettingsModal();
            setActiveView("dashboard");
            setIsTrashActive(true);
            setActiveFolderId(null);
            setActiveTeamMemberFilter(null);
          }}
          className={`w-11 h-11 rounded-lg flex items-center justify-center transition-all cursor-pointer relative group ${
            !assistantActive &&
            !isSettingsModalOpen &&
            activeView === "dashboard" &&
            isTrashActive
              ? "bg-rose-500/20 text-rose-400 border border-rose-500/40 shadow-xs font-bold"
              : "text-slate-400 hover:text-rose-400 hover:bg-[#283243]"
          }`}
          title={`Papelera de Reciclaje (${trashedCount} propuesta${trashedCount === 1 ? "" : "s"})`}
        >
          <Trash2 className="w-5 h-5 group-hover:scale-105 transition-transform" />
          {trashedCount > 0 && (
            <span className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-rose-500 text-white text-[10px] font-bold flex items-center justify-center shadow-xs">
              {trashedCount > 99 ? "99+" : trashedCount}
            </span>
          )}
          {!assistantActive &&
            !isSettingsModalOpen &&
            activeView === "dashboard" &&
            isTrashActive && (
              <span className="absolute -left-2 top-1/2 -translate-y-1/2 w-1.5 h-6 bg-rose-400 rounded-r-full" />
            )}
        </button>

        {/* Sesión expirada: indicador persistente que reabre el diálogo de reautenticación */}
        <SessionStatusIndicator />

        {/* Botón de Actualizaciones: solo escritorio (en web se recarga la página) */}
        {isElectron() && (
        <button
          onClick={() => {
            beforeNavigate?.();
            if (isSettingsModalOpen) closeSettingsModal();
            openUpdateModal();
          }}
          className="w-11 h-11 rounded-lg flex items-center justify-center text-slate-400 hover:text-emerald-300 hover:bg-[#283243] transition-all cursor-pointer group relative"
          title="Buscar Actualizaciones de Software"
        >
          <RefreshCw
            className={`w-5 h-5 transition-colors ${
              hasUpdate ? "text-emerald-400" : "text-slate-400"
            }`}
          />
          {hasUpdate && (
            <span className="absolute top-2 right-2 w-2 h-2 rounded-full bg-emerald-400 ring-2 ring-[#1b222d] animate-pulse" />
          )}
        </button>
        )}

        {/* Centro de Ajustes y Configuración */}
        <button
          onClick={() => {
            beforeNavigate?.();
            if (isSettingsModalOpen) {
              closeSettingsModal();
            } else {
              openSettingsModal("account");
            }
          }}
          className={`w-11 h-11 rounded-lg flex items-center justify-center transition-all cursor-pointer group relative ${
            isSettingsModalOpen
              ? "bg-emerald-900/60 text-emerald-300"
              : "text-slate-400 hover:text-white hover:bg-[#283243]"
          }`}
          aria-current={isSettingsModalOpen ? "page" : undefined}
          title={
            isSettingsModalOpen
              ? "Cerrar Configuración (Esc)"
              : "Centro de Configuración"
          }
        >
          <Settings
            className={`w-5 h-5 transition-transform duration-300 ${
              isSettingsModalOpen ? "text-emerald-300" : ""
            }`}
          />
          {isSettingsModalOpen && (
            <span className="absolute -left-2 top-1/2 -translate-y-1/2 w-1.5 h-6 bg-emerald-400 rounded-r-full" />
          )}
        </button>
      </div>
    </aside>
  );
};
