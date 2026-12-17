import { authorizeProposal, can } from '../../../shared/permissions';
import { restrictionText } from '../../features/session/cloudAccess';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, Copy, FilePlus2, FileText, FolderInput, GitBranch, Lock, LockOpen, MoreHorizontal, Loader2, Share2, Trash2, UserRound } from 'lucide-react';
import { ProjectSimulation } from '../../types';
import { useSimulationStore } from '../../store/useSimulationStore';
import { useShallow } from 'zustand/react/shallow';
import { confirmAction } from '../common/confirmAction';
import { ClientLinkDialog } from '../clients/ProposalClientLink';
import { canEditCommercial, canLinkClient } from '../../features/proposals/commercial';
import { useQuotationsFeature } from '../../features/application/quotationsFeature';
import { proposalMenuQuotation } from '../../features/quotations/proposalMenu';
import { ConvertProposalDialog } from '../quotations/convert/ConvertProposalDialog';
import '../quotations/convert/convert-dialog.css';
import { useShellMode } from '../../features/shell/useShellMode';
import { requestProposalGroupDialog } from '../../features/proposals/ProposalGroupControls';
import { MoveToFolderSheet } from './MoveToFolderSheet';
import { useProposalLockToggle } from '../../features/proposals/useProposalLockToggle';

const READ_ONLY_TITLE = restrictionText('read_only').message;

/** Shared document actions. Portal keeps menus outside scrolling tables/cards. */
export function ProjectActionsMenu({ project }: { project: ProjectSimulation }) {
  const { duplicateProject, deleteProject, setActiveProject, openShareModal, syncSettings, sidebarTheme, openProjectConflict, quotations, quotationDeletionQueue, openQuotation } = useSimulationStore(useShallow((s) => ({ duplicateProject: s.duplicateProject, deleteProject: s.deleteProject, setActiveProject: s.setActiveProject, openShareModal: s.openShareModal, syncSettings: s.syncSettings, sidebarTheme: s.sidebarTheme, openProjectConflict: s.openProjectConflict, quotations: s.quotations, quotationDeletionQueue: s.quotationDeletionQueue, openQuotation: s.openQuotation })));
  const quotationsEnabled = useQuotationsFeature();
  const [converting, setConverting] = useState(false);
  const [conflictError, setConflictError] = useState('');
  const [openingConflict, setOpeningConflict] = useState(false);
  const [linkingClient, setLinkingClient] = useState(false);
  // Móvil: camino táctil completo, sin arrastre ni clic derecho («Organizar grupo…» y «Mover a carpeta…»).
  const mobile = useShellMode() === 'mobile';
  const [movingToFolder, setMovingToFolder] = useState(false);
  const [position, setPosition] = useState<{ top: number; right: number } | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const readOnly = !can(syncSettings.currentUser, 'proposals', 'edit');
  // Bloqueo (ADR 0016): solo un ADMIN lo pone o lo quita; bloqueada, la papelera también es solo suya.
  const lock = useProposalLockToggle(project);
  const trash = authorizeProposal(syncSettings.currentUser, 'trash', { isDeleted: !!project.isDeleted, lock: project.lock });
  const trashTitle = readOnly ? READ_ONLY_TITLE : trash.ok ? undefined : trash.message;
  const close = () => { setPosition(null); triggerRef.current?.focus(); };
  // «Crear cotización» y la última cotización enlazada (solo se calcula con el menú abierto).
  const quotationActions = position
    ? proposalMenuQuotation(project, { enabled: quotationsEnabled, user: syncSettings.currentUser, quotations, deletionQueue: quotationDeletionQueue })
    : null;

  useEffect(() => {
    if (!position) return;
    menuRef.current?.querySelector<HTMLButtonElement>('button')?.focus();
    const onPointerDown = (event: MouseEvent) => {
      if (!menuRef.current?.contains(event.target as Node) && !triggerRef.current?.contains(event.target as Node)) setPosition(null);
    };
    const onScroll = () => setPosition(null);
    document.addEventListener('mousedown', onPointerDown);
    window.addEventListener('resize', onScroll);
    document.addEventListener('scroll', onScroll, true);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('resize', onScroll);
      document.removeEventListener('scroll', onScroll, true);
    };
  }, [position]);

  const actionClass = `flex ${mobile ? 'min-h-11' : 'min-h-10'} w-full items-center gap-3 rounded-md px-3 text-left text-sm text-slate-700 hover:bg-slate-100 dark:text-zinc-200 dark:hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-50`;
  return <>
    {openingConflict && <span role="status" className="text-xs text-slate-600 dark:text-zinc-400">Consultando conflicto…</span>}
    {conflictError && <p role="alert" className="text-xs text-rose-700 dark:text-rose-400">{conflictError}</p>}
    <button ref={triggerRef} type="button" aria-label={openingConflict ? `Consultando conflicto de ${project.client.name || 'la propuesta'}` : `Acciones de ${project.client.name || 'la propuesta'}`} aria-busy={openingConflict} disabled={openingConflict} aria-haspopup="menu" aria-expanded={!!position}
      onClick={(event) => {
        event.stopPropagation();
        const rect = event.currentTarget.getBoundingClientRect();
        // Alto aproximado del menú (40 px por acción) para que no se salga por abajo.
        const height = (mobile ? 360 : 200) + (project.syncStatus === 'conflict' ? 48 : 0) + (quotationsEnabled ? 88 : 0) + (lock.available ? 44 : 0);
        setPosition(position ? null : { top: Math.max(8, Math.min(rect.bottom + 4, window.innerHeight - height)), right: Math.max(8, window.innerWidth - rect.right) });
      }}
      className={`flex ${mobile ? 'h-11 w-11' : 'h-9 w-9'} shrink-0 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-white`}>
      {openingConflict ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden="true" /> : <MoreHorizontal className="h-4 w-4" aria-hidden="true" />}
    </button>
    {position && createPortal(
      <div className={sidebarTheme === 'dark' ? 'dark' : ''}>
        <div ref={menuRef} role="menu" aria-label="Acciones de propuesta" style={position} className="fixed z-[70] w-56 rounded-xl bg-white p-1.5 shadow-lg ring-1 ring-slate-200 dark:bg-zinc-900 dark:ring-zinc-700"
          onClick={(event) => event.stopPropagation()} onKeyDown={(event) => {
            if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); }
            if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
              event.preventDefault();
              const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));
              const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
              const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
              buttons[next]?.focus();
            }
            if (event.key === 'Tab') setPosition(null);
          }}>
          {project.syncStatus === 'conflict' && <button role="menuitem" type="button" disabled={openingConflict} className={actionClass} onClick={async () => {
            setOpeningConflict(true); setConflictError(''); close();
            const result = await openProjectConflict(project.id);
            setOpeningConflict(false);
            if (!result.success) setConflictError(result.error || 'No se pudo abrir el conflicto.');
          }}><AlertTriangle className="h-4 w-4 text-amber-600" />Resolver conflicto</button>}
          <button role="menuitem" type="button" disabled={readOnly} title={readOnly ? READ_ONLY_TITLE : undefined} className={actionClass} onClick={() => { close(); setActiveProject(project.id); openShareModal(); }}><Share2 className="h-4 w-4" />Compartir web</button>
          <button role="menuitem" type="button" disabled={!canLinkClient(project, syncSettings)} className={actionClass} onClick={() => { close(); setLinkingClient(true); }}><UserRound className="h-4 w-4" />{project.clientId ? 'Cambiar cliente' : 'Enlazar cliente'}</button>
          {quotationActions?.create && <button role="menuitem" type="button" disabled={!!quotationActions.create.disabledReason} title={quotationActions.create.disabledReason ?? undefined} className={actionClass} onClick={() => { close(); setConverting(true); }}><FilePlus2 className="h-4 w-4" />Crear cotización</button>}
          {quotationActions && quotationActions.linked.length > 0 && <button role="menuitem" type="button" className={actionClass}
            title={quotationActions.linked.length > 1 ? `${quotationActions.linked.length} cotizaciones creadas desde esta propuesta: se abre la más reciente. Todas están en su resumen.` : 'Cotización creada desde esta propuesta'}
            onClick={() => { setPosition(null); openQuotation(quotationActions.linked[0].id); }}>
            <FileText className="h-4 w-4" /><span className="min-w-0 truncate">Abrir {quotationActions.linked[0].label}</span>
            {quotationActions.linked.length > 1 && <span className="ml-auto shrink-0 rounded bg-slate-100 px-1.5 text-xs text-slate-600 dark:bg-zinc-800 dark:text-zinc-300" aria-label={`y ${quotationActions.linked.length - 1} más`}>+{quotationActions.linked.length - 1}</span>}
          </button>}
          {mobile && <button role="menuitem" type="button" disabled={!canEditCommercial(project, syncSettings)} className={actionClass} onClick={() => { setPosition(null); requestProposalGroupDialog(project.id); }}><GitBranch className="h-4 w-4" />Organizar grupo…</button>}
          {mobile && <button role="menuitem" type="button" disabled={readOnly} className={actionClass} onClick={() => { setPosition(null); setMovingToFolder(true); }}><FolderInput className="h-4 w-4" />Mover a carpeta…</button>}
          <button role="menuitem" type="button" disabled={readOnly} title={readOnly ? READ_ONLY_TITLE : undefined} className={actionClass} onClick={() => { close(); duplicateProject(project.id); }}><Copy className="h-4 w-4" />Duplicar</button>
          {lock.available && <button role="menuitem" type="button" data-proposal-lock-toggle disabled={lock.busy} className={actionClass} onClick={() => { close(); void lock.toggle(); }}>
            {lock.locked ? <LockOpen className="h-4 w-4" /> : <Lock className="h-4 w-4" />}{lock.label}
          </button>}
          <button role="menuitem" type="button" disabled={readOnly || !trash.ok} title={trashTitle} className={`${actionClass} !text-rose-700 dark:!text-rose-400`} onClick={async () => {
            close();
            if (await confirmAction({ title: 'Mover a papelera', message: `¿Mover a la papelera la propuesta «${project.client.name}»?`, confirmLabel: 'Mover a papelera', tone: 'danger' })) deleteProject(project.id);
          }}><Trash2 className="h-4 w-4" />Mover a papelera</button>
        </div>
      </div>, document.body)}
    {linkingClient && <ClientLinkDialog project={project} onClose={() => setLinkingClient(false)} />}
    {movingToFolder && <MoveToFolderSheet project={project} onClose={() => { setMovingToFolder(false); triggerRef.current?.focus(); }} />}
    {/* En un portal, como el menú: la fila del listado es arrastrable y no debe recibir los eventos del diálogo. */}
    {converting && createPortal(<ConvertProposalDialog initialProjectId={project.id} returnFocus={triggerRef} onClose={() => setConverting(false)} />, document.body)}
  </>;
}
