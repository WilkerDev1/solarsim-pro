import { canAdminister } from '../../../../shared/permissions';
import React, { useState } from 'react';
import { useSimulationStore } from '../../../store/useSimulationStore';
import { useShallow } from 'zustand/react/shallow';
import {
  Folder,
  FolderOpen,
  FileText,
  Users,
  User,
  ChevronDown,
  ChevronRight,
  Plus,
  Edit2,
  Trash2,
  EyeOff,
  Lock,
  RefreshCw,
} from 'lucide-react';
import { CreateFolderModal } from './CreateFolderModal';
import { SIDEBAR_ASIDE_CLASS, SIDEBAR_SCROLL_CLASS, SidebarAccountFooter, SidebarBrandHeader, SidebarResizeHandle } from './SidebarChrome';
import { TREE, folderColor } from './sidebarTree';
import { useResizableSidebar } from './useResizableSidebar';
import { ProjectFolder } from '../../../types';
import { hiddenFolderIdSet, isProjectInFolderView } from '../../../utils/folderVisibility';
import { useShellMode } from '../../../features/shell/useShellMode';

export const SolarCoreTreeSidebar: React.FC = () => {
  const {
    projects,
    folders,
    folderSyncFeedback,
    folderChanges,
    resolveFolderConflict,
    syncFoldersWithServer,
    activeFolderId,
    setActiveFolderId,
    activeTeamMemberFilter,
    setActiveTeamMemberFilter,
    setActiveProject,
    syncSettings,
    moveProjectToFolder,
    isTrashActive,
    setIsTrashActive,
    moveToTrash,
    localUserProfile,
  } = useSimulationStore(useShallow((s) => ({ projects: s.projects, folders: s.folders, folderSyncFeedback: s.folderSyncFeedback, folderChanges: s.folderChanges, resolveFolderConflict: s.resolveFolderConflict, syncFoldersWithServer: s.syncFoldersWithServer, activeFolderId: s.activeFolderId, setActiveFolderId: s.setActiveFolderId, activeTeamMemberFilter: s.activeTeamMemberFilter, setActiveTeamMemberFilter: s.setActiveTeamMemberFilter, setActiveProject: s.setActiveProject, syncSettings: s.syncSettings, moveProjectToFolder: s.moveProjectToFolder, isTrashActive: s.isTrashActive, setIsTrashActive: s.setIsTrashActive, moveToTrash: s.moveToTrash, localUserProfile: s.localUserProfile })));
  // Shell móvil: el árbol va en una hoja (`MobileTreePanel`); sin marca ni pie de cuenta (ya están en el cajón).
  const mobile = useShellMode() === 'mobile';

  const currentUser = syncSettings.currentUser;
  const isAdmin = canAdminister(currentUser); // Default full admin capabilities in standalone mode

  // Tree collapsible section states
  const [isProjectsOpen, setIsProjectsOpen] = useState(true);
  const [isTeamOpen, setIsTeamOpen] = useState(true);
  const [openFolderIds, setOpenFolderIds] = useState<Record<string, boolean>>({});
  const [isTrashOpen, setIsTrashOpen] = useState(false);

  // Modal for folder creation / editing
  const [isFolderModalOpen, setIsFolderModalOpen] = useState(false);
  const [folderToEdit, setFolderToEdit] = useState<ProjectFolder | null>(null);

  // Drag over tracking
  const [dragOverFolderId, setDragOverFolderId] = useState<string | null>(null);

  const toggleFolder = (folderId: string) => {
    setOpenFolderIds((prev) => ({ ...prev, [folderId]: !prev[folderId] }));
  };

  // Filter active (non-deleted) projects
  const activeProjects = React.useMemo(() => projects.filter((p) => !p.isDeleted), [projects]);

  // Trashed projects
  const trashedProjects = React.useMemo(() => projects.filter((p) => p.isDeleted), [projects]);

  // Set of folder IDs that should be hidden from general views
  const hiddenFolderIds = React.useMemo(() => hiddenFolderIdSet(folders), [folders]);

  // General projects: active projects that are NOT in a hidden folder
  const generalProjects = React.useMemo(() => {
    return activeProjects.filter((p) => isProjectInFolderView(p, hiddenFolderIds));
  }, [activeProjects, hiddenFolderIds]);

  // Distinct team members based strictly on real registered account or project authors
  const teamMembers = React.useMemo(() => {
    const memberSet = new Set<string>();
    if (currentUser?.name) {
      memberSet.add(currentUser.name);
    }
    activeProjects.forEach((p) => {
      if (p.authorName && p.authorName.trim()) {
        memberSet.add(p.authorName.trim());
      }
    });
    if (memberSet.size === 0) {
      memberSet.add(localUserProfile?.name || 'Consultor Local');
    }
    return Array.from(memberSet);
  }, [activeProjects, currentUser, localUserProfile]);

  // Ancho redimensionable con el ratón (común con el dock de Cotizaciones)
  const { width: sidebarWidth, isResizing, startResizing } = useResizableSidebar();

  const handleDragOver = (e: React.DragEvent, folderId: string | null) => {
    e.preventDefault();
    e.stopPropagation();
    setDragOverFolderId(folderId);
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    setDragOverFolderId(null);
  };

  const handleDropOnFolder = (e: React.DragEvent, folderId: string | null) => {
    e.preventDefault();
    e.stopPropagation();
    setDragOverFolderId(null);
    const projectId = e.dataTransfer.getData('text/plain');
    if (projectId) {
      if (folderId === 'trash') {
        moveToTrash(projectId);
        setIsTrashOpen(true);
      } else {
        moveProjectToFolder(projectId, folderId);
        if (folderId) {
          setOpenFolderIds((prev) => ({ ...prev, [folderId]: true }));
        }
      }
    }
  };

  return (
    <aside style={{ width: `${sidebarWidth}px` }} className={SIDEBAR_ASIDE_CLASS}>
      {/* ↔️ Borde lateral interactivo para redimensionar arrastrando con el mouse */}
      <SidebarResizeHandle isResizing={isResizing} onMouseDown={startResizing} />

      {/* ☀️ Header: SolarSim Pro Brand con Logo Electsun */}
      <div className={SIDEBAR_SCROLL_CLASS}>
        <SidebarBrandHeader hidden={mobile} />

        {/* 🌳 Árbol de Navegación */}
        <div className={TREE.body}>
          {/* ========================================================================= */}
          {/* SECCIÓN 1: 📁 PROJECTS (General / Todos) */}
          {/* ========================================================================= */}
          <div
            onDragOver={(e) => handleDragOver(e, null)}
            onDragLeave={handleDragLeave}
            onDrop={(e) => handleDropOnFolder(e, null)}
            className={`flex flex-col gap-1 rounded-xl transition-colors ${
              dragOverFolderId === null ? TREE.dropGeneral : ''
            }`}
          >
            <div
              onClick={() => {
                setIsTrashActive(false);
                setActiveFolderId(null);
                setActiveTeamMemberFilter(null);
              }}
              className={`${TREE.row} ${
                activeFolderId === null && activeTeamMemberFilter === null && !isTrashActive ? TREE.rowGeneralSelected : TREE.rowIdle
              }`}
            >
              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setIsProjectsOpen(!isProjectsOpen);
                  }}
                  className={TREE.chevron}
                >
                  {isProjectsOpen ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                </button>
                <Folder className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                <span className={TREE.sectionLabel}>Propuestas</span>
              </div>
              <span className={TREE.countPill}>
                {generalProjects.length}
              </span>
            </div>

            {/* Sub-lista de proyectos generales con scroll */}
            {isProjectsOpen && (
              <div className={`${TREE.sublist} max-h-72 overflow-y-auto custom-scrollbar`}>
                {generalProjects.map((proj) => (
                  <div
                    key={proj.id}
                    draggable={true}
                    onDragStart={(e) => {
                      e.dataTransfer.setData('text/plain', proj.id);
                      e.dataTransfer.effectAllowed = 'move';
                    }}
                    onClick={() => setActiveProject(proj.id)}
                    className={TREE.item}
                    title={proj.client.name}
                  >
                    <FileText className="w-3.5 h-3.5 shrink-0 text-slate-400 group-hover:text-emerald-600 dark:group-hover:text-emerald-400" />
                    <span className="truncate">{proj.client.name}</span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* ========================================================================= */}
          {/* SECCIÓN 2: 👥 TEAM (Miembros y Colaboradores) */}
          {/* ========================================================================= */}
          <div className="flex flex-col gap-1">
            <div
              onClick={() => setIsTeamOpen(!isTeamOpen)}
              className={TREE.rowTeam}
            >
              <div className="flex items-center gap-2.5">
                <span className="p-0.5 text-slate-400">
                  {isTeamOpen ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                </span>
                <Users className="w-4 h-4 text-slate-500 dark:text-zinc-400" />
                <span className={TREE.sectionLabel}>Equipo</span>
              </div>
              <span className="text-[11px] text-slate-400 font-mono">{teamMembers.length}</span>
            </div>

            {isTeamOpen && (
              <div className={TREE.sublist}>
                {teamMembers.map((member) => {
                  const isSelected = activeTeamMemberFilter === member;
                  const memberProjectsCount = activeProjects.filter(
                    (p) => (p.authorName || '').toLowerCase() === member.toLowerCase()
                  ).length;

                  return (
                    <button
                      key={member}
                      onClick={() => {
                        setIsTrashActive(false);
                        setActiveTeamMemberFilter(isSelected ? null : member);
                      }}
                      className={`${TREE.member} ${isSelected ? TREE.memberSelected : TREE.memberIdle}`}
                    >
                      <div className="flex items-center gap-2 truncate">
                        <User className="w-3.5 h-3.5 shrink-0 text-slate-400" />
                        <span className="truncate">{member}</span>
                      </div>
                      {memberProjectsCount > 0 && (
                        <span className="text-[10px] text-slate-400 font-mono ml-1">{memberProjectsCount}</span>
                      )}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* ========================================================================= */}
          {/* SECCIÓN 3: 🗂️ FOLDERS (Carpetas Personalizadas con Drag & Drop) */}
          {/* ========================================================================= */}
          <div className="flex flex-col gap-1.5">
            <div className={TREE.foldersHeader}>
              <span className={TREE.foldersLabel}>
                Carpetas
              </span>
              {isAdmin && (
                <button
                  type="button"
                  onClick={() => {
                    setFolderToEdit(null);
                    setIsFolderModalOpen(true);
                  }}
                  className={TREE.foldersAdd}
                  title="Crear Nueva Carpeta (Admin)"
                >
                  <Plus className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            {/* Listado de Carpetas */}
            <div className="flex flex-col gap-1">
              {folderSyncFeedback && <div role="status" className="px-3 py-2 text-xs text-amber-700 dark:text-amber-200">
                <p>{folderSyncFeedback}</p>
                <button type="button" onClick={() => void syncFoldersWithServer()} className="mt-2 flex gap-2 items-center underline"><RefreshCw size={12} /> Sincronizar carpetas</button>
              </div>}
              {Object.entries(folderChanges).filter(([,change]) => change.serverFolder).map(([id,change]) => <div key={id} role="alert" className="px-3 py-2 text-xs text-amber-700 dark:text-amber-200">
                <p>La carpeta «{change.serverFolder!.name}» cambió en el servidor.</p>
                <div className="flex flex-wrap gap-3 mt-2">
                  <button type="button" className="underline" onClick={() => resolveFolderConflict(id,'accept_server')}>Usar versión del servidor</button>
                  <button type="button" className="underline" onClick={() => resolveFolderConflict(id,'keep_local')}>Guardar mis cambios</button>
                </div>
              </div>)}
              {folders.length === 0 ? (
                <div className={TREE.foldersEmpty}>
                  <p className={TREE.foldersEmptyText}>Sin carpetas creadas</p>
                  {isAdmin && (
                    <button
                      type="button"
                      onClick={() => {
                        setFolderToEdit(null);
                        setIsFolderModalOpen(true);
                      }}
                      className={TREE.foldersEmptyAction}
                    >
                      + Crear primera carpeta
                    </button>
                  )}
                </div>
              ) : (
                folders.map((folder) => {
                  const isSelected = activeFolderId === folder.id && !isTrashActive;
                  const isOpen = !!openFolderIds[folder.id];
                  const folderProjects = activeProjects.filter((p) => p.folderId === folder.id);
                  const isDragOver = dragOverFolderId === folder.id;

                  return (
                    <div
                      key={folder.id}
                      onDragOver={(e) => handleDragOver(e, folder.id)}
                      onDragLeave={handleDragLeave}
                      onDrop={(e) => handleDropOnFolder(e, folder.id)}
                      className={`rounded-xl transition-all ${
                        isDragOver ? TREE.dropTarget : ''
                      }`}
                    >
                      {/* Item de Carpeta */}
                      <div
                        onClick={() => {
                          setIsTrashActive(false);
                          toggleFolder(folder.id);
                          setActiveFolderId(isSelected ? null : folder.id);
                        }}
                        className={`${TREE.row} ${isSelected ? TREE.rowFolderSelected : TREE.rowIdle}`}
                      >
                        <div className="flex items-center gap-2 truncate">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              toggleFolder(folder.id);
                            }}
                            className={TREE.chevron}
                          >
                            {isOpen ? (
                              <ChevronDown className="w-3.5 h-3.5" />
                            ) : (
                              <ChevronRight className="w-3.5 h-3.5" />
                            )}
                          </button>
                          {isOpen ? (
                            <FolderOpen
                              className="w-4 h-4 shrink-0"
                              style={{ color: folderColor(folder.color) }}
                            />
                          ) : (
                            <Folder
                              className="w-4 h-4 shrink-0"
                              style={{ color: folderColor(folder.color) }}
                            />
                          )}
                          <span className="font-semibold truncate text-xs">{folder.name}</span>
                          {folder.visibility === 'private' && <Lock className="w-3 h-3 shrink-0" aria-label="Carpeta privada" />}
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          {folder.hideFromGeneral && (
                            <span title="Oculta del menú principal y proyectos generales">
                              <EyeOff className="w-3.5 h-3.5 text-amber-500/90 dark:text-amber-400/90" />
                            </span>
                          )}
                          <span
                            className={`${TREE.folderCount} ${isSelected ? TREE.folderCountSelected : TREE.folderCountIdle}`}
                          >
                            {folderProjects.length}
                          </span>
                          {isAdmin && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setFolderToEdit(folder);
                                setIsFolderModalOpen(true);
                              }}
                              className={TREE.folderEdit}
                              title="Editar Carpeta"
                            >
                              <Edit2 className="w-3 h-3" />
                            </button>
                          )}
                        </div>
                      </div>

                      {/* Proyectos dentro de esta Carpeta */}
                      {isOpen && (
                        <div className={`${TREE.sublist} max-h-60 overflow-y-auto custom-scrollbar`}>
                          {folderProjects.length === 0 ? (
                            <span className={TREE.emptyNote}>
                              {mobile ? 'Sin propuestas' : 'Arrastra proyectos aquí'}
                            </span>
                          ) : (
                            folderProjects.map((proj) => (
                              <div
                                key={proj.id}
                                draggable={true}
                                onDragStart={(e) => {
                                  e.dataTransfer.setData('text/plain', proj.id);
                                  e.dataTransfer.effectAllowed = 'move';
                                }}
                                onClick={() => setActiveProject(proj.id)}
                                className={TREE.item}
                                title={proj.client.name}
                              >
                                <FileText className="w-3.5 h-3.5 shrink-0 text-slate-400 group-hover:text-emerald-500" />
                                <span className="truncate">{proj.client.name}</span>
                              </div>
                            ))
                          )}
                        </div>
                      )}
                    </div>
                  );
                })
              )}

              {/* 🗑️ Papelera (Carpeta Integrada de Sistema con Drop & Despliegue) */}
              <div
                onDragOver={(e) => handleDragOver(e, 'trash')}
                onDragLeave={handleDragLeave}
                onDrop={(e) => handleDropOnFolder(e, 'trash')}
                className={`rounded-xl transition-all ${
                  dragOverFolderId === 'trash'
                    ? 'ring-2 ring-rose-500 bg-rose-50/50 dark:bg-rose-950/40 shadow-sm'
                    : ''
                }`}
              >
                {/* Item de Carpeta Papelera */}
                <div
                  onClick={() => {
                    setIsTrashActive(true);
                    setActiveFolderId(null);
                    setActiveTeamMemberFilter(null);
                  }}
                  className={`flex items-center justify-between px-3 py-2 rounded-xl cursor-pointer transition-all ${
                    isTrashActive
                      ? 'bg-rose-50 text-rose-900 border border-rose-200 dark:bg-rose-950/40 dark:text-rose-300 dark:border-rose-800/60 font-bold shadow-2xs'
                      : 'text-slate-700 dark:text-zinc-300 hover:bg-slate-100/80 dark:hover:bg-[#202634] group'
                  }`}
                  title="Papelera de Reciclaje — Arrastra propuestas aquí para moverlas a la papelera"
                >
                  <div className="flex items-center gap-2 truncate">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setIsTrashOpen((prev) => !prev);
                      }}
                      className="p-0.5 text-slate-400 hover:text-slate-600 dark:hover:text-white cursor-pointer"
                      title={isTrashOpen ? 'Colapsar papelera' : 'Desplegar proyectos en papelera'}
                    >
                      {isTrashOpen ? (
                        <ChevronDown className="w-3.5 h-3.5" />
                      ) : (
                        <ChevronRight className="w-3.5 h-3.5" />
                      )}
                    </button>
                    <Trash2
                      className={`w-4 h-4 shrink-0 transition-colors ${
                        isTrashActive
                          ? 'text-rose-600 dark:text-rose-400'
                          : 'text-slate-400 group-hover:text-rose-500 dark:group-hover:text-rose-400'
                      }`}
                    />
                    <span className="font-semibold truncate text-xs">Papelera</span>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <span
                      className={`w-5 h-5 rounded-full flex items-center justify-center text-[10px] font-bold ${
                        trashedProjects.length > 0
                          ? isTrashActive
                            ? 'bg-rose-200 text-rose-900 dark:bg-rose-800 dark:text-rose-100'
                            : 'bg-rose-100 dark:bg-rose-950/80 text-rose-600 dark:text-rose-400'
                          : isTrashActive
                          ? 'bg-rose-200 text-rose-900 dark:bg-rose-800 dark:text-rose-100'
                          : 'bg-slate-100 dark:bg-[#242b3b] text-slate-600 dark:text-zinc-400'
                      }`}
                    >
                      {trashedProjects.length}
                    </span>
                  </div>
                </div>

                {/* Proyectos dentro de la Papelera */}
                {isTrashOpen && (
                  <div className="pl-6 pr-1 flex flex-col gap-1 mt-1 border-l-2 border-rose-100 dark:border-rose-950/70 ml-4 max-h-60 overflow-y-auto custom-scrollbar">
                    {trashedProjects.length === 0 ? (
                      <span className="text-[10px] text-slate-400 italic py-1 pl-2">
                        La papelera está vacía
                      </span>
                    ) : (
                      trashedProjects.map((proj) => (
                        <div
                          key={proj.id}
                          onClick={() => setActiveProject(proj.id)}
                          className="w-full text-left px-2.5 py-1.5 rounded-lg text-xs text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-white hover:bg-rose-50/60 dark:hover:bg-rose-950/30 flex items-center justify-between gap-2 transition-all truncate cursor-pointer group shrink-0"
                          title={`${proj.client.name} (Modo Solo Lectura)`}
                        >
                          <div className="flex items-center gap-2 truncate">
                            <FileText className="w-3.5 h-3.5 shrink-0 text-rose-400 group-hover:text-rose-500" />
                            <span className="truncate">{proj.client.name}</span>
                          </div>
                          <span className="text-[9px] px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-600 dark:text-amber-400 font-mono shrink-0 font-medium">
                            Solo Lectura
                          </span>
                        </div>
                      ))
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* 👤 Área Inferior: Invitar Miembros & Perfil de Usuario / Modo Offline */}
      <SidebarAccountFooter hidden={mobile} />

      {/* Modal de Creación / Edición de Carpeta */}
      <CreateFolderModal
        isOpen={isFolderModalOpen}
        onClose={() => {
          setIsFolderModalOpen(false);
          setFolderToEdit(null);
        }}
        folderToEdit={folderToEdit}
      />
    </aside>
  );
};
