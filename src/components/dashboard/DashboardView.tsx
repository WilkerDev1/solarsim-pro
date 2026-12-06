import { orderProposalFamilies } from '../../features/proposals/proposalGroups';
import { useProposalUnlinkZone } from '../../features/proposals/ProposalGroupControls';
import { PROPOSAL_DECISIONS, commercialState } from '../../../shared/proposalCommercial';
import { ProposalDecisionFilter, ProposalResultsLine, useSalesPerformance } from '../../features/proposals/ProposalSalesSummary';
import React, { useState, useMemo, useRef, useEffect } from 'react';
import { useSimulationStore } from '../../store/useSimulationStore';
import { useShallow } from 'zustand/react/shallow';
import {
  Search,
  Plus,
  Filter,
  Folder,
  FolderPlus,
  X,
  FileText,
  Zap,
  ArrowDownUp,
  User,
  RotateCcw,
  EyeOff,
  LayoutGrid,
  List,
} from 'lucide-react';
import { ProposalFamilyCards } from '../../features/proposals/ProposalFamilyCards';
import { ProjectDocumentList } from './ProjectDocumentList';
import { FoldersResumeGrid } from './FoldersResumeGrid';
import { CreateFolderModal } from './sidebar/CreateFolderModal';
import { calculateTotalDCCapacityKWp } from '../../utils/equipmentSpecsUtils';
import { hiddenFolderIdSet, isProjectInFolderView } from '../../utils/folderVisibility';
import { resolveGridConnection } from '../../../shared/gridConnection';
import { useShellMode } from '../../features/shell/useShellMode';
import './mobileDashboard.css';

/** `initialStatusFilter` solo fija la decisión comercial inicial (pruebas y fixtures); por defecto, todas. */
export const DashboardView: React.FC<{ initialStatusFilter?: string }> = ({ initialStatusFilter = 'All' }) => {
  const {
    projects,
    searchQuery,
    setSearchQuery,
    openNewProjectModal,
    activeFolderId,
    setActiveFolderId,
    activeTeamMemberFilter,
    setActiveTeamMemberFilter,
    folders,
    syncSettings,
    dashboardViewMode,
    setDashboardViewMode,
  } = useSimulationStore(useShallow((s) => ({ projects: s.projects, searchQuery: s.searchQuery, setSearchQuery: s.setSearchQuery, openNewProjectModal: s.openNewProjectModal, activeFolderId: s.activeFolderId, setActiveFolderId: s.setActiveFolderId, activeTeamMemberFilter: s.activeTeamMemberFilter, setActiveTeamMemberFilter: s.setActiveTeamMemberFilter, folders: s.folders, syncSettings: s.syncSettings, dashboardViewMode: s.dashboardViewMode, setDashboardViewMode: s.setDashboardViewMode })));

  const [showFiltersModal, setShowFiltersModal] = useState(false);
  const [isFolderModalOpen, setIsFolderModalOpen] = useState(false);
  const filtersRef = useRef<HTMLDivElement>(null);
  // Shell móvil: margen de 16 px, controles de 44 px y filtros en hoja a todo el ancho.
  const mobile = useShellMode() === 'mobile';

  // Filter States
  const [sortBy, setSortBy] = useState<'newest' | 'oldest' | 'power_desc' | 'power_asc'>('newest');
  const [distributorFilter, setDistributorFilter] = useState<string>('All');
  const [projectTypeFilter, setProjectTypeFilter] = useState<'All' | 'hybrid' | 'injection' | 'zero_export' | 'off_grid'>('All');
  const [memberFilter, setMemberFilter] = useState<string>('All');
  const [statusFilter, setStatusFilter] = useState<string>(initialStatusFilter);

  // Close filter popover when clicking outside
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (filtersRef.current && !filtersRef.current.contains(event.target as Node)) {
        setShowFiltersModal(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setShowFiltersModal(false);
    };
    if (showFiltersModal) {
      document.addEventListener('mousedown', handleClickOutside);
      if (mobile) document.addEventListener('keydown', handleKeyDown);
    }
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [showFiltersModal, mobile]);

  // List of real registered accounts / authors
  const availableMembers = useMemo(() => {
    const memberSet = new Set<string>();
    if (syncSettings.currentUser?.name) {
      memberSet.add(syncSettings.currentUser.name);
    }
    projects.forEach((p) => {
      if (!p.isDeleted && p.authorName && p.authorName.trim()) {
        memberSet.add(p.authorName.trim());
      }
    });
    return Array.from(memberSet);
  }, [projects, syncSettings.currentUser]);

  // Filtros activos dentro del popover «Filtros» (la decisión comercial tiene su propio selector en la barra)
  const activeFiltersCount =
    (distributorFilter !== 'All' ? 1 : 0) +
    (projectTypeFilter !== 'All' ? 1 : 0) +
    (memberFilter !== 'All' ? 1 : 0) +
    (sortBy !== 'newest' ? 1 : 0);

  const resetAllFilters = () => {
    setSortBy('newest');
    setDistributorFilter('All');
    setProjectTypeFilter('All');
    setMemberFilter('All');
    setStatusFilter('All');
    setActiveFolderId(null);
    setActiveTeamMemberFilter(null);
    setSearchQuery('');
  };

  // Conjunto de IDs de carpetas configuradas para ocultarse de la vista general
  const hiddenFolderIds = useMemo(() => hiddenFolderIdSet(folders), [folders]);

  // Filter and Sort Projects
  const { projects: filteredAndSortedProjects, commercialPool } = useMemo(() => {
    const list = projects.filter((project) => {
      if (project.isDeleted) return false;

      // 1. Search Query Filter
      const query = searchQuery.toLowerCase().trim();
      const client = project.client || ({} as any);
      const name = (client.name || '').toLowerCase();
      const company = (client.company || '').toLowerCase();
      const province = (client.province || '').toLowerCase();
      const projectId = (client.projectId || '').toLowerCase();
      const quoteNumber = (client.quoteNumber || '').toLowerCase();
      const matchesSearch =
        !query ||
        name.includes(query) ||
        company.includes(query) ||
        province.includes(query) ||
        projectId.includes(query) ||
        quoteNumber.includes(query);

      // 2. Folder Filter
      const matchesFolder = isProjectInFolderView(project, hiddenFolderIds, activeFolderId);

      // 3. Team Member Filter (from tree sidebar or filter popover)
      const effectiveMember = memberFilter !== 'All' ? memberFilter : activeTeamMemberFilter;
      const matchesTeam = effectiveMember
        ? (project.authorName || '').toLowerCase() === effectiveMember.toLowerCase()
        : true;

      // 5. Distributor Filter
      const matchesDistributor =
        distributorFilter === 'All' ? true : project.rates.distributor === distributorFilter;

      // 6. Project Type Filter
      let matchesType = true;
      if (projectTypeFilter === 'hybrid') {
        matchesType = !!project.specs.hasBattery;
      } else if (projectTypeFilter === 'zero_export') {
        matchesType = resolveGridConnection(project.rates) === 'zero_export';
      } else if (projectTypeFilter === 'off_grid') {
        matchesType = resolveGridConnection(project.rates) === 'off_grid';
      } else if (projectTypeFilter === 'injection') {
        matchesType = !project.specs.hasBattery && resolveGridConnection(project.rates) === 'grid_export';
      }

      return matchesSearch && matchesFolder && matchesTeam && matchesDistributor && matchesType;
    });

    const filtered = list.filter(project => statusFilter === 'All' || commercialState(project).status === statusFilter);
    // Sorting
    filtered.sort((a, b) => {
      if (sortBy === 'oldest') {
        return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
      }
      if (sortBy === 'power_desc') {
        const pA = calculateTotalDCCapacityKWp(a.specs);
        const pB = calculateTotalDCCapacityKWp(b.specs);
        return pB - pA;
      }
      if (sortBy === 'power_asc') {
        const pA = calculateTotalDCCapacityKWp(a.specs);
        const pB = calculateTotalDCCapacityKWp(b.specs);
        return pA - pB;
      }
      // default: newest (prioriza la fecha más reciente entre updatedAt o createdAt)
      const timeB = Math.max(
        b.updatedAt ? new Date(b.updatedAt).getTime() : 0,
        b.createdAt ? new Date(b.createdAt).getTime() : 0
      );
      const timeA = Math.max(
        a.updatedAt ? new Date(a.updatedAt).getTime() : 0,
        a.createdAt ? new Date(a.createdAt).getTime() : 0
      );
      return timeB - timeA;
    });

    return { projects: orderProposalFamilies(filtered, projects), commercialPool: list };
  }, [
    projects,
    searchQuery,
    activeFolderId,
    activeTeamMemberFilter,
    memberFilter,
    statusFilter,
    distributorFilter,
    projectTypeFilter,
    sortBy,
    hiddenFolderIds,
  ]);

  const { counts: commercialCounts, sellers } = useSalesPerformance(commercialPool);

  const activeFolder = activeFolderId ? folders.find((f) => f.id === activeFolderId) : null;
  const activeFolderName = activeFolder?.name || null;

  const unlinkZone = useProposalUnlinkZone();
  return (
    <div
      {...unlinkZone.events}
      className={`flex-1 overflow-y-auto w-full h-full ${mobile ? 'dashboard-mobile p-4' : 'p-6 lg:p-8'} font-sans transition-colors duration-200 bg-slate-50 text-slate-900 dark:bg-zinc-950 dark:text-zinc-100`}
    >
      <div className="max-w-[1500px] mx-auto w-full flex flex-col gap-5 pb-12">
        {/* ========================================================================= */}
        {/* 🔝 HEADER SUPERIOR: PROJECTS, BUSCADOR Y ACCIONES */}
        {/* ========================================================================= */}
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-white">Propuestas</h1>
            {activeFolderName && (
              <div className="flex items-center gap-2">
                <span className="text-slate-400 dark:text-zinc-600 font-black text-2xl select-none">/</span>
                <span className="text-sm font-extrabold text-emerald-700 dark:text-emerald-300 uppercase tracking-tight flex items-center gap-1.5 bg-emerald-50 dark:bg-emerald-950/50 px-3 py-1.5 rounded-xl border border-emerald-200 dark:border-emerald-800 shadow-2xs">
                  <Folder className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                  <span>{activeFolderName}</span>
                  {activeFolder?.hideFromGeneral && (
                    <span title="Oculta del menú principal" className="flex items-center text-amber-500 dark:text-amber-400 ml-0.5">
                      <EyeOff className="w-3.5 h-3.5" />
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => setActiveFolderId(null)}
                    className="ml-1 text-emerald-600 hover:text-emerald-900 dark:hover:text-white cursor-pointer p-0.5 rounded-full hover:bg-emerald-100 dark:hover:bg-emerald-900 transition-colors"
                    title="Quitar filtro de carpeta y ver todos los proyectos"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </span>
              </div>
            )}
          </div>

          <div className={`flex flex-wrap items-center gap-3 md:flex-1 md:justify-end${mobile ? ' dashboard-toolbar' : ''}`}>
            {/* Buscador Integrado */}
            <div className="relative w-full sm:w-auto sm:min-w-48 sm:max-w-72 sm:flex-1">
              <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-slate-400">
                <Search className="w-4 h-4" />
              </div>
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Buscar propuestas…"
                title="Busca por cliente, empresa, código, cotización o provincia"
                aria-label="Buscar propuestas"
                className="placeholder:text-slate-500 dark:placeholder:text-zinc-400 w-full pl-10 pr-4 py-2.5 rounded-lg text-xs border border-slate-200/90 dark:border-[#272f3e] bg-white dark:bg-[#181d27] text-slate-900 dark:text-zinc-100 shadow-2xs focus:outline-hidden focus:border-emerald-500"
              />
              {searchQuery && (
                <button
                  onClick={() => setSearchQuery('')}
                  aria-label="Limpiar búsqueda"
                  className="absolute inset-y-0 right-0 pr-3 flex items-center text-slate-400 hover:text-slate-600 dark:hover:text-white cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            {/* Decisión comercial: conteos sobre la vista actual, sin aplicar este mismo filtro */}
            <ProposalDecisionFilter counts={commercialCounts} value={statusFilter} onChange={setStatusFilter} />

            {/* Botón Filters con Popover Desplegable */}
            <div className="relative" ref={filtersRef}>
              <button
                type="button"
                aria-expanded={showFiltersModal}
                aria-controls="project-filters"
                onClick={() => setShowFiltersModal(!showFiltersModal)}
                className={`px-4 py-2.5 rounded-lg text-xs font-bold border flex items-center gap-2 transition-all cursor-pointer shadow-2xs ${
                  activeFiltersCount > 0
                    ? 'bg-emerald-50 text-emerald-800 border-emerald-300 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-700'
                    : 'border-slate-200/90 dark:border-[#272f3e] bg-white dark:bg-[#181d27] text-slate-700 dark:text-zinc-300 hover:bg-slate-50 dark:hover:bg-[#202734]'
                }`}
              >
                <Filter className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                <span>Filtros</span>
                {activeFiltersCount > 0 && (
                  <span className="w-5 h-5 rounded-full bg-emerald-600 text-white text-[10px] font-bold flex items-center justify-center">
                    {activeFiltersCount}
                  </span>
                )}
              </button>

              {/* 🗂️ Popover Flotante de Filtros Avanzados */}
              {showFiltersModal && mobile && <div className="dashboard-filters-backdrop" aria-hidden onClick={() => setShowFiltersModal(false)} />}
              {showFiltersModal && (
                <div id="project-filters" role={mobile ? 'dialog' : undefined} aria-modal={mobile || undefined} aria-label={mobile ? 'Filtros' : undefined} className={`${mobile ? 'dashboard-filters-sheet' : 'absolute right-0 mt-3 w-80 md:w-96 rounded-3xl'} bg-white dark:bg-[#181d27] border border-slate-200 dark:border-[#272f3e] shadow-2xl p-5 z-50 flex flex-col gap-5 text-xs ${mobile ? '' : 'animate-in fade-in zoom-in-95 duration-150'}`}>
                  <div className="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-[#272f3e]">
                    <div className="flex items-center gap-2">
                      <Filter className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                      <span className="font-extrabold text-sm text-slate-900 dark:text-white">
                        {mobile ? 'Filtros' : 'Filtros Avanzados'}
                      </span>
                    </div>
                    {activeFiltersCount > 0 && (
                      <button
                        onClick={resetAllFilters}
                        className="text-[11px] font-bold text-emerald-600 dark:text-emerald-400 hover:underline flex items-center gap-1 cursor-pointer"
                      >
                        <RotateCcw className="w-3 h-3" />
                        <span>Restablecer</span>
                      </button>
                    )}
                  </div>

                  {/* 1. Orden Cronológico / Potencia */}
                  <div>
                    <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-400 dark:text-zinc-500 mb-2 flex items-center gap-1.5">
                      <ArrowDownUp className="w-3.5 h-3.5" />
                      <span>Ordenar Propuestas</span>
                    </label>
                    <div className="grid grid-cols-2 gap-1.5">
                      {[
                        { id: 'newest', label: 'Más recientes' },
                        { id: 'oldest', label: 'Más antiguos' },
                        { id: 'power_desc', label: 'Mayor Potencia' },
                        { id: 'power_asc', label: 'Menor Potencia' },
                      ].map((item) => (
                        <button
                          key={item.id}
                          onClick={() => setSortBy(item.id as any)}
                          className={`px-3 py-2 rounded-xl text-xs font-semibold transition-all text-left truncate cursor-pointer ${
                            sortBy === item.id
                              ? 'bg-emerald-600 text-white shadow-2xs'
                              : 'bg-slate-50 dark:bg-[#1f2532] text-slate-700 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-[#252c3c]'
                          }`}
                        >
                          {item.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* 2. Distribuidora Eléctrica */}
                  <div>
                    <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-400 dark:text-zinc-500 mb-2 flex items-center gap-1.5">
                      <Zap className="w-3.5 h-3.5 text-amber-500" />
                      <span>Distribuidora (EDE / CEPM)</span>
                    </label>
                    <div className="grid grid-cols-3 gap-1.5">
                      {['All', 'EDEESTE', 'EDESUR', 'EDENORTE', 'CEPM'].map((dist) => (
                        <button
                          key={dist}
                          onClick={() => setDistributorFilter(dist)}
                          className={`px-2.5 py-1.5 rounded-xl text-xs font-semibold transition-all text-center truncate cursor-pointer ${
                            distributorFilter === dist
                              ? 'bg-emerald-600 text-white shadow-2xs'
                              : 'bg-slate-50 dark:bg-[#1f2532] text-slate-700 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-[#252c3c]'
                          }`}
                        >
                          {dist === 'All' ? 'Todas' : dist}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* 3. Tipo de Proyecto */}
                  <div>
                    <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-400 dark:text-zinc-500 mb-2">
                      Tipo de Proyecto
                    </label>
                    <div className="grid grid-cols-2 gap-1.5">
                      {[
                        { id: 'All', label: 'Todos los Tipos' },
                        { id: 'hybrid', label: 'Híbrido (Batería)' },
                        { id: 'injection', label: 'Inyección a Red' },
                        { id: 'zero_export', label: 'Inyección Cero' },
                        { id: 'off_grid', label: 'Aislado (modo isla)' },
                      ].map((type) => (
                        <button
                          key={type.id}
                          onClick={() => setProjectTypeFilter(type.id as any)}
                          className={`px-3 py-2 rounded-xl text-xs font-semibold transition-all text-left truncate cursor-pointer ${
                            projectTypeFilter === type.id
                              ? 'bg-emerald-600 text-white shadow-2xs'
                              : 'bg-slate-50 dark:bg-[#1f2532] text-slate-700 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-[#252c3c]'
                          }`}
                        >
                          {type.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* 4. Miembro del Equipo / Autor */}
                  <div>
                    <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-400 dark:text-zinc-500 mb-2 flex items-center gap-1.5">
                      <User className="w-3.5 h-3.5 text-blue-500" />
                      <span>Filtrar por Miembro</span>
                    </label>
                    <select
                      value={memberFilter}
                      onChange={(e) => setMemberFilter(e.target.value)}
                      className="w-full px-3.5 py-2 rounded-xl text-xs border border-slate-200 dark:border-[#272f3e] bg-slate-50 dark:bg-[#1f2532] text-slate-900 dark:text-white focus:outline-hidden focus:border-emerald-500"
                    >
                      <option value="All">Todos los Miembros del Equipo</option>
                      {availableMembers.map((member) => (
                        <option key={member} value={member}>
                          {member}
                        </option>
                      ))}
                    </select>
                  </div>

                  {/* Footer del Popover */}
                  <div className="pt-2 border-t border-slate-100 dark:border-[#272f3e] flex items-center justify-between">
                    <span className="text-[11px] text-slate-400 font-mono">
                      {filteredAndSortedProjects.length} propuestas
                    </span>
                    <button
                      onClick={() => setShowFiltersModal(false)}
                      className="px-4 py-2 rounded-xl text-xs font-bold bg-slate-900 hover:bg-slate-800 dark:bg-emerald-600 dark:hover:bg-emerald-500 text-white transition-all cursor-pointer shadow-xs"
                    >
                      Listo
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Botón Folder */}
            <button
              type="button"
              onClick={() => setIsFolderModalOpen(true)}
              className="px-4 py-2.5 rounded-lg text-xs font-bold border border-slate-200/90 dark:border-[#272f3e] bg-white dark:bg-[#181d27] text-slate-700 dark:text-zinc-300 hover:bg-slate-50 dark:hover:bg-[#202734] transition-all flex items-center gap-2 cursor-pointer shadow-2xs"
            >
              <FolderPlus className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
              <span>Carpeta</span>
            </button>

            {/* Botón Principal: New Simulation */}
            <button
              type="button"
              onClick={openNewProjectModal}
              className="px-5 py-2.5 rounded-lg text-xs font-bold bg-emerald-700 hover:bg-emerald-800 text-white transition-all flex items-center gap-2 shadow-xs cursor-pointer active:scale-95"
            >
              <Plus className="w-4 h-4" />
              <span>Nueva simulación</span>
            </button>
          </div>
        </div>

        <div className="relative flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-4 dark:border-zinc-800">
          <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1">
            <p className="text-xs text-slate-600 dark:text-zinc-400" aria-live="polite">{filteredAndSortedProjects.length} {filteredAndSortedProjects.length === 1 ? 'propuesta' : 'propuestas'}{activeTeamMemberFilter ? ` · ${activeTeamMemberFilter}` : ''}</p>
            <ProposalResultsLine counts={commercialCounts} sellers={sellers} />
          </div>
          <div role="group" aria-label="Vista de propuestas" className="flex items-center gap-1 rounded-lg border border-slate-200 bg-white p-1 dark:border-zinc-700 dark:bg-zinc-900">
            {([{ mode: 'cards', label: 'Tarjetas', Icon: LayoutGrid }, { mode: 'list', label: 'Lista', Icon: List }] as const).map(({ mode, label, Icon }) => (
              <button key={mode} type="button" aria-pressed={dashboardViewMode === mode} onClick={() => setDashboardViewMode(mode)} className={`flex ${mobile ? 'min-h-11' : 'min-h-8'} items-center gap-2 rounded-md px-3 text-xs font-medium transition-colors ${dashboardViewMode === mode ? 'bg-slate-100 text-slate-900 dark:bg-zinc-700 dark:text-white' : 'text-slate-600 hover:bg-slate-50 dark:text-zinc-400 dark:hover:bg-zinc-800'}`}><Icon className="h-3.5 w-3.5" />{label}</button>
            ))}
          </div>
        </div>

        {!mobile && <p className="-mt-2 text-xs leading-relaxed text-slate-500 dark:text-zinc-400">Para enlazar, mantén una propuesta sobre otra y suéltala al resaltarse. Para sacarla de su grupo, suéltala sin esperar sobre otra propuesta o en un hueco. Clic derecho para organizar el grupo.</p>}

        {/* 📌 Banner de Filtro Activo (si se seleccionó una carpeta, distribuidora, autor o estado) */}
        {(activeFolderName ||
          activeTeamMemberFilter ||
          memberFilter !== 'All' ||
          distributorFilter !== 'All' ||
          projectTypeFilter !== 'All' ||
          statusFilter !== 'All') && (
          <div className="p-3.5 rounded-2xl bg-emerald-50/80 border border-emerald-200/80 dark:bg-emerald-950/30 dark:border-emerald-800/40 flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-semibold text-emerald-900 dark:text-emerald-300">
                Filtros activos:
              </span>
              {activeFolderName && (
                <span className="px-2.5 py-1 rounded-lg bg-white dark:bg-[#181d27] border border-emerald-300 dark:border-emerald-700 font-bold text-emerald-800 dark:text-emerald-300 flex items-center gap-1.5">
                  <Folder className="w-3 h-3" />
                  <span>Carpeta: {activeFolderName}</span>
                  {activeFolder?.hideFromGeneral && (
                    <span title="Oculta del menú principal" className="flex items-center text-amber-500 dark:text-amber-400">
                      <EyeOff className="w-3 h-3" />
                    </span>
                  )}
                </span>
              )}
              {(activeTeamMemberFilter || memberFilter !== 'All') && (
                <span className="px-2.5 py-1 rounded-lg bg-white dark:bg-[#181d27] border border-blue-300 dark:border-blue-700 font-bold text-blue-800 dark:text-blue-300 flex items-center gap-1">
                  <User className="w-3 h-3" />
                  <span>Autor: {memberFilter !== 'All' ? memberFilter : activeTeamMemberFilter}</span>
                </span>
              )}
              {distributorFilter !== 'All' && (
                <span className="px-2.5 py-1 rounded-lg bg-white dark:bg-[#181d27] border border-amber-300 dark:border-amber-700 font-bold text-amber-800 dark:text-amber-300 flex items-center gap-1">
                  <Zap className="w-3 h-3" />
                  <span>{distributorFilter}</span>
                </span>
              )}
              {projectTypeFilter !== 'All' && (
                <span className="px-2.5 py-1 rounded-lg bg-white dark:bg-[#181d27] border border-purple-300 dark:border-purple-700 font-bold text-purple-800 dark:text-purple-300">
                  Tipo:{' '}
                  {projectTypeFilter === 'hybrid'
                    ? 'Híbrido'
                    : projectTypeFilter === 'zero_export'
                    ? 'Inyección Cero'
                    : projectTypeFilter === 'off_grid'
                    ? 'Aislado'
                    : 'Inyección'}
                </span>
              )}
              {statusFilter !== 'All' && (
                <span className="px-2.5 py-1 rounded-lg bg-white dark:bg-[#181d27] border border-slate-300 dark:border-zinc-700 font-bold text-slate-700 dark:text-zinc-300">
                  Estado: {PROPOSAL_DECISIONS[statusFilter as keyof typeof PROPOSAL_DECISIONS] || statusFilter}
                </span>
              )}
            </div>

            <button
              onClick={resetAllFilters}
              className="font-bold text-emerald-700 dark:text-emerald-400 hover:underline cursor-pointer flex items-center gap-1"
            >
              <X className="w-3.5 h-3.5" />
              <span>Limpiar Todos los Filtros</span>
            </button>
          </div>
        )}

        {/* ========================================================================= */}
        {/* 🎴 GRID DE TARJETAS DE PROYECTOS */}
        {/* ========================================================================= */}
        {filteredAndSortedProjects.length === 0 ? (
          <div className="py-20 text-center flex flex-col items-center justify-center gap-4 bg-white dark:bg-[#181d27] border border-slate-200/80 dark:border-[#272f3e] rounded-3xl p-8">
            <div className="w-16 h-16 rounded-2xl bg-emerald-50 text-emerald-600 dark:bg-emerald-950/40 dark:text-emerald-400 flex items-center justify-center">
              <FileText className="w-8 h-8" />
            </div>
            <div>
              <h3 className="text-lg font-bold text-slate-900 dark:text-white">
                No se encontraron propuestas
              </h3>
              <p className="text-xs text-slate-500 dark:text-zinc-400 mt-1 max-w-sm">
                No hay proyectos que coincidan con los filtros seleccionados o el término de búsqueda.
              </p>
            </div>
            <div className="flex items-center gap-3">
              {(activeFiltersCount > 0 || statusFilter !== 'All' || searchQuery || activeFolderId || activeTeamMemberFilter) && (
                <button
                  onClick={resetAllFilters}
                  className="px-4 py-2 rounded-xl text-xs font-semibold text-slate-700 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-[#202634] transition-all cursor-pointer"
                >
                  Limpiar Filtros
                </button>
              )}
              <button
                onClick={openNewProjectModal}
                className="px-5 py-2.5 rounded-xl text-xs font-bold bg-emerald-600 hover:bg-emerald-500 text-white transition-all shadow-xs cursor-pointer"
              >
                Crear Nueva Propuesta
              </button>
            </div>
          </div>
        ) : dashboardViewMode === 'list' ? (
          <ProjectDocumentList projects={filteredAndSortedProjects} stacked={mobile} />
        ) : (
          <ProposalFamilyCards projects={filteredAndSortedProjects} allProjects={projects} />
        )}

        {/* ========================================================================= */}
        {/* 📁 RESUMEN DE CARPETAS (FOLDERS RESUME) */}
        {/* ========================================================================= */}
        <FoldersResumeGrid />
      </div>

      {(unlinkZone.active || unlinkZone.feedback) && (
        <p role="status" className="proposal-unlink-hint" data-active={unlinkZone.active ? true : undefined}>
          {unlinkZone.active ? `Soltar para desenlazar «${unlinkZone.active}»` : unlinkZone.feedback}
        </p>
      )}

      <CreateFolderModal
        isOpen={isFolderModalOpen}
        onClose={() => setIsFolderModalOpen(false)}
      />
    </div>
  );
};
