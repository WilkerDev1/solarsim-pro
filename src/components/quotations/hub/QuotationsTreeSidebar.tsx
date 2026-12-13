import React, { useMemo, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { ChevronDown, ChevronRight, Edit2, EyeOff, FileText, Folder, FolderOpen, Lock, Plus, ReceiptText, User, Users } from 'lucide-react';
import { canAdminister } from '../../../../shared/permissions';
import { CreateFolderModal } from '../../dashboard/sidebar/CreateFolderModal';
import { ForeignFolderConflictTip } from '../../dashboard/sidebar/ForeignFolderConflictTip';
import { SIDEBAR_ASIDE_CLASS, SIDEBAR_SCROLL_CLASS, SidebarAccountFooter, SidebarBrandHeader, SidebarFolderSyncNotices, SidebarResizeHandle } from '../../dashboard/sidebar/SidebarChrome';
import { TREE, folderColor, treeItemClass } from '../../dashboard/sidebar/sidebarTree';
import { useResizableSidebar } from '../../dashboard/sidebar/useResizableSidebar';
import { useSimulationStore } from '../../../store/useSimulationStore';
import type { ProjectFolder } from '../../../types/folder';
import type { QuotationRecord } from '../../../types/quotation';
import { compareQuotationsByIssueDate, quotationTeamMembers } from '../../../utils/quotationSummary';
import { isForeignFolderConflict } from '../../../utils/folderConflicts';
import { isProjectInFolderView } from '../../../utils/folderVisibility';
import { hasQuotationDrag, readQuotationDrag, writeQuotationDrag } from './quotationDrag';

/** Destino de arrastre de la sección «Cotizaciones» (quita la carpeta). */
const GENERAL = '__general__';

interface QuotationsTreeSidebarProps {
  /** Todas las cotizaciones del espacio de trabajo. */
  quotations: readonly QuotationRecord[];
  folders: readonly ProjectFolder[];
  hiddenFolderIds: ReadonlySet<string>;
  folderId: string | null;
  author: string | null;
  /** La seleccionada en el catálogo (se marca en las sublistas). */
  selectedId: string | null;
  readOnly: boolean;
  /** «Cotizaciones»: quita los filtros de carpeta y de autor. */
  onShowAll: () => void;
  onFolder: (folderId: string | null) => void;
  onAuthor: (author: string | null) => void;
  onSelect: (id: string) => void;
  onOpen: (id: string) => void;
  onMove: (id: string, folderId: string | null) => void;
}

const itemLabel = (quotation: QuotationRecord) => `${quotation.number ?? 'Sin número'} · ${quotation.client.name || 'Sin cliente'}`;

/**
 * Dock lateral del catálogo de cotizaciones: la adaptación del dock de Inicio (`SolarCoreTreeSidebar`) con su mismo
 * cromo y clases. «Cotizaciones» es la vista general (sin carpetas ocultas) con su lista; «Equipo» filtra por autor;
 * «Carpetas» filtra, despliega sus cotizaciones y recibe las que se arrastran (desde aquí o desde la lista). Sin papelera:
 * eliminar una cotización es definitivo. Los filtros son del catálogo; aquí solo se piden (docs/QUOTATIONS.md#catálogo).
 */
export function QuotationsTreeSidebar(props: QuotationsTreeSidebarProps) {
  const { quotations, folders, hiddenFolderIds, folderId, author, selectedId, readOnly } = props;
  const { currentUser, localUserName, folderChanges } = useSimulationStore(useShallow((s) => ({ folderChanges: s.folderChanges, currentUser: s.syncSettings.currentUser, localUserName: s.localUserProfile?.name })));
  const isAdmin = canAdminister(currentUser);
  const { width, isResizing, startResizing } = useResizableSidebar();

  const [isGeneralOpen, setIsGeneralOpen] = useState(true);
  const [isTeamOpen, setIsTeamOpen] = useState(true);
  const [openFolderIds, setOpenFolderIds] = useState<Record<string, boolean>>({});
  const [isFolderModalOpen, setIsFolderModalOpen] = useState(false);
  const [folderToEdit, setFolderToEdit] = useState<ProjectFolder | null>(null);
  const [dragOver, setDragOver] = useState<string | null>(null);

  const sorted = useMemo(() => [...quotations].sort(compareQuotationsByIssueDate), [quotations]);
  const general = useMemo(() => sorted.filter((q) => isProjectInFolderView(q, hiddenFolderIds as Set<string>)), [sorted, hiddenFolderIds]);
  const members = useMemo(
    () => quotationTeamMembers(quotations, { hiddenFolderIds, currentUserName: currentUser?.name, fallbackName: localUserName || 'Consultor Local' }),
    [quotations, hiddenFolderIds, currentUser?.name, localUserName],
  );
  const generalSelected = folderId === null && !author;
  const authorKey = (author ?? '').trim().toLowerCase();

  const openFolderModal = (folder: ProjectFolder | null) => {
    setFolderToEdit(folder);
    setIsFolderModalOpen(true);
  };

  // Solo se aceptan cotizaciones (tipo MIME propio); una propuesta de Inicio arrastrada aquí no se marca ni se suelta.
  // Una carpeta borrada en el servidor (conflicto sin resolver) tampoco recibe.
  const dropTarget = (target: string | null) => (readOnly || (target && folderChanges[target]?.serverDeleted) ? {} : {
    onDragOver: (e: React.DragEvent) => {
      if (!hasQuotationDrag(e.dataTransfer)) return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = 'move';
      setDragOver(target ?? GENERAL);
    },
    onDragLeave: (e: React.DragEvent) => {
      if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
      setDragOver(null);
    },
    onDrop: (e: React.DragEvent) => {
      const id = readQuotationDrag(e.dataTransfer);
      if (!id) return;
      e.preventDefault();
      e.stopPropagation();
      setDragOver(null);
      props.onMove(id, target);
      if (target) setOpenFolderIds((prev) => ({ ...prev, [target]: true }));
    },
  });

  const renderItems = (items: readonly QuotationRecord[], empty: string, maxHeight: string) => (
    <div className={`${TREE.sublist} ${maxHeight} overflow-y-auto custom-scrollbar`}>
      {items.length === 0 ? (
        <span className={TREE.emptyNote}>{empty}</span>
      ) : (
        items.map((quotation) => {
          const selected = quotation.id === selectedId;
          return (
            <div
              key={quotation.id}
              role="button"
              tabIndex={0}
              draggable={!readOnly}
              onDragStart={readOnly ? undefined : (e) => writeQuotationDrag(e.dataTransfer, quotation.id)}
              onClick={() => props.onSelect(quotation.id)}
              onDoubleClick={() => props.onOpen(quotation.id)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') { e.preventDefault(); props.onOpen(quotation.id); }
                else if (e.key === ' ') { e.preventDefault(); props.onSelect(quotation.id); }
              }}
              aria-current={selected ? 'true' : undefined}
              className={`${treeItemClass(selected)}${readOnly ? ' !cursor-pointer' : ''}`}
              title={itemLabel(quotation)}
            >
              <FileText className="w-3.5 h-3.5 shrink-0 text-slate-400 group-hover:text-emerald-600 dark:group-hover:text-emerald-400" aria-hidden="true" />
              <span className="shrink-0 font-mono text-[11px]">{quotation.number ?? 'Sin número'}</span>
              <span className="truncate">{quotation.client.name || 'Sin cliente'}</span>
            </div>
          );
        })
      )}
    </div>
  );

  return (
    <aside style={{ width: `${width}px` }} className={SIDEBAR_ASIDE_CLASS} aria-label="Cotizaciones, equipo y carpetas">
      <SidebarResizeHandle isResizing={isResizing} onMouseDown={startResizing} />

      <div className={SIDEBAR_SCROLL_CLASS}>
        <SidebarBrandHeader />

        <div className={TREE.body}>
          {/* Cotizaciones: vista general (sin carpeta ni autor); soltar aquí quita la carpeta */}
          <div
            data-tree-section="quotations"
            {...dropTarget(null)}
            className={`flex flex-col gap-1 rounded-xl transition-colors ${dragOver === GENERAL ? TREE.dropGeneral : ''}`}
          >
            <div onClick={props.onShowAll} className={`${TREE.row} ${generalSelected ? TREE.rowGeneralSelected : TREE.rowIdle}`}>
              <div className="flex items-center gap-2.5 flex-1 min-w-0">
                <button
                  type="button"
                  onClick={(e) => { e.stopPropagation(); setIsGeneralOpen(!isGeneralOpen); }}
                  className={TREE.chevron}
                  aria-expanded={isGeneralOpen}
                  aria-label={isGeneralOpen ? 'Plegar la lista de cotizaciones' : 'Desplegar la lista de cotizaciones'}
                >
                  {isGeneralOpen ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                </button>
                <button type="button" aria-pressed={generalSelected} title="Todas las cotizaciones, sin filtro de carpeta ni de autor" className="flex flex-1 min-w-0 items-center justify-between gap-2 text-left cursor-pointer">
                  <span className="flex items-center gap-2.5 min-w-0">
                    <ReceiptText className="w-4 h-4 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                    <span className={TREE.sectionLabel}>Cotizaciones</span>
                  </span>
                  <span className={TREE.countPill}>{general.length}</span>
                </button>
              </div>
            </div>
            {isGeneralOpen && renderItems(general, 'Sin cotizaciones', 'max-h-72')}
          </div>

          {/* Equipo: filtro por autor (createdBy) */}
          <div data-tree-section="team" className="flex flex-col gap-1">
            <button type="button" onClick={() => setIsTeamOpen(!isTeamOpen)} aria-expanded={isTeamOpen} className={`${TREE.rowTeam} w-full`}>
              <span className="flex items-center gap-2.5">
                <span className="p-0.5 text-slate-400">
                  {isTeamOpen ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                </span>
                <Users className="w-4 h-4 text-slate-500 dark:text-zinc-400" aria-hidden="true" />
                <span className={TREE.sectionLabel}>Equipo</span>
              </span>
              <span className="text-[11px] text-slate-400 font-mono">{members.length}</span>
            </button>
            {isTeamOpen && (
              <div className={TREE.sublist}>
                {members.map((member) => {
                  const selected = authorKey !== '' && member.name.trim().toLowerCase() === authorKey;
                  return (
                    <button
                      key={member.name}
                      type="button"
                      aria-pressed={selected}
                      title={selected ? 'Quitar el filtro de autor' : `Solo las cotizaciones de ${member.name}`}
                      onClick={() => props.onAuthor(selected ? null : member.name)}
                      className={`${TREE.member} ${selected ? TREE.memberSelected : TREE.memberIdle}`}
                    >
                      <span className="flex items-center gap-2 truncate">
                        <User className="w-3.5 h-3.5 shrink-0 text-slate-400" aria-hidden="true" />
                        <span className="truncate">{member.name}</span>
                      </span>
                      {member.count > 0 && <span className="text-[10px] text-slate-400 font-mono ml-1">{member.count}</span>}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Carpetas: filtro, sus cotizaciones y destino de arrastre */}
          <div data-tree-section="folders" className="flex flex-col gap-1.5">
            <div className={TREE.foldersHeader}>
              <span className={TREE.foldersLabel}>Carpetas</span>
              {isAdmin && (
                <button type="button" onClick={() => openFolderModal(null)} className={TREE.foldersAdd} title="Crear Nueva Carpeta (Admin)" aria-label="Crear carpeta">
                  <Plus className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <div className="flex flex-col gap-1">
              <SidebarFolderSyncNotices />
              {folders.length === 0 ? (
                <div className={TREE.foldersEmpty}>
                  <p className={TREE.foldersEmptyText}>Sin carpetas creadas</p>
                  {isAdmin && (
                    <button type="button" onClick={() => openFolderModal(null)} className={TREE.foldersEmptyAction}>
                      + Crear primera carpeta
                    </button>
                  )}
                </div>
              ) : (
                folders.map((folder) => {
                  const selected = folderId === folder.id;
                  const isOpen = openFolderIds[folder.id] ?? selected;
                  const inFolder = sorted.filter((q) => q.folderId === folder.id);
                  const FolderIcon = isOpen ? FolderOpen : Folder;
                  return (
                    <div key={folder.id} {...dropTarget(folder.id)} className={`rounded-xl transition-all ${dragOver === folder.id ? TREE.dropTarget : ''}`}>
                      <div
                        onClick={() => {
                          props.onFolder(selected ? null : folder.id);
                          setOpenFolderIds((prev) => ({ ...prev, [folder.id]: true }));
                        }}
                        className={`${TREE.row} ${selected ? TREE.rowFolderSelected : TREE.rowIdle}`}
                      >
                        <div className="flex items-center gap-2 flex-1 min-w-0">
                          <button
                            type="button"
                            onClick={(e) => { e.stopPropagation(); setOpenFolderIds((prev) => ({ ...prev, [folder.id]: !isOpen })); }}
                            className={TREE.chevron}
                            aria-expanded={isOpen}
                            aria-label={isOpen ? `Plegar «${folder.name}»` : `Desplegar «${folder.name}»`}
                          >
                            {isOpen ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                          </button>
                          <button
                            type="button"
                            aria-pressed={selected}
                            title={selected ? 'Quitar el filtro de carpeta' : undefined}
                            className="flex flex-1 min-w-0 items-center justify-between gap-1.5 text-left cursor-pointer"
                          >
                            <span className="flex items-center gap-2 truncate">
                              <FolderIcon className="w-4 h-4 shrink-0" style={{ color: folderColor(folder.color) }} aria-hidden="true" />
                              <span className="font-semibold truncate text-xs">{folder.name}</span>
                              {folder.visibility === 'private' && <Lock className="w-3 h-3 shrink-0" aria-label="Carpeta privada" />}
                            </span>
                            <span className="flex items-center gap-1.5 shrink-0">
                              {folder.hideFromGeneral && (
                                <span title="Oculta de la vista general de cotizaciones">
                                  <EyeOff className="w-3.5 h-3.5 text-amber-500/90 dark:text-amber-400/90" aria-hidden="true" />
                                </span>
                              )}
                              <span className={`${TREE.folderCount} ${selected ? TREE.folderCountSelected : TREE.folderCountIdle}`}>{inFolder.length}</span>
                            </span>
                          </button>
                        </div>
                        {isForeignFolderConflict(folderChanges[folder.id], currentUser?.id) ? <ForeignFolderConflictTip folderId={folder.id} name={folder.name} /> : isAdmin && (
                          <button
                            type="button"
                            onClick={(e) => { e.stopPropagation(); openFolderModal(folder); }}
                            className={`${TREE.folderEdit} ml-1.5 shrink-0`}
                            title="Editar Carpeta"
                            aria-label={`Editar la carpeta «${folder.name}»`}
                          >
                            <Edit2 className="w-3 h-3" />
                          </button>
                        )}
                      </div>
                      {isOpen && renderItems(inFolder, readOnly ? 'Sin cotizaciones' : 'Arrastra cotizaciones aquí', 'max-h-60')}
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      </div>

      <SidebarAccountFooter />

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
}
