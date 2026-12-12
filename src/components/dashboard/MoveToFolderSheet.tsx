import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Check, Folder, FolderMinus, X } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import type { ProjectSimulation } from '../../types';
import { useSimulationStore } from '../../store/useSimulationStore';
import { folderMoveTargets } from '../../utils/folderConflicts';
import './mobileDashboard.css';

/**
 * Shell móvil: elegir carpeta para una propuesta sin arrastrar (equivale a soltarla sobre la carpeta en el árbol).
 * Hoja inferior modal con un solo desplazamiento; Escape o ✕ la cierran.
 */
export function MoveToFolderSheet({ project, onClose }: { project: ProjectSimulation; onClose: () => void }) {
  const { folders, folderChanges, moveProjectToFolder, sidebarTheme } = useSimulationStore(useShallow((s) => ({ folders: s.folders, folderChanges: s.folderChanges, moveProjectToFolder: s.moveProjectToFolder, sidebarTheme: s.sidebarTheme })));
  const panel = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    panel.current?.querySelector<HTMLButtonElement>('[aria-current="true"], .mobile-picker-sheet-option')?.focus();
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.preventDefault(); onCloseRef.current(); } };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  const move = (folderId: string | null) => {
    if ((project.folderId || null) !== folderId) moveProjectToFolder(project.id, folderId);
    onClose();
  };
  const current = project.folderId || null;
  const options: { id: string | null; name: string; color?: string }[] = [{ id: null, name: 'Sin carpeta' }, ...folderMoveTargets(folders, folderChanges).map((folder) => ({ id: folder.id, name: folder.name, color: folder.color }))];

  return createPortal(
    <div className={sidebarTheme === 'dark' ? 'dark' : ''}>
      <div className="mobile-picker-sheet" onClick={(event) => event.stopPropagation()}>
        <div className="mobile-picker-sheet-backdrop" onClick={onClose} aria-hidden />
        <div ref={panel} role="dialog" aria-modal="true" aria-labelledby={`move-folder-${project.id}`} className="mobile-picker-sheet-panel">
          <header className="mobile-picker-sheet-head">
            <h2 id={`move-folder-${project.id}`}>Mover a carpeta</h2>
            <button type="button" className="mobile-picker-sheet-close" aria-label="Cerrar" onClick={onClose}><X size={20} aria-hidden /></button>
          </header>
          <ul className="mobile-picker-sheet-scroll" role="list">
            {options.map((option) => (
              <li key={option.id ?? 'none'}>
                <button type="button" className="mobile-picker-sheet-option" aria-current={current === option.id ? 'true' : undefined} onClick={() => move(option.id)}>
                  {option.id ? <Folder size={18} aria-hidden style={{ color: option.color || '#059669' }} /> : <FolderMinus size={18} aria-hidden />}
                  <span>{option.name}</span>
                  {current === option.id && <Check size={18} aria-hidden className="mobile-picker-sheet-check" />}
                </button>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </div>,
    document.body,
  );
}
