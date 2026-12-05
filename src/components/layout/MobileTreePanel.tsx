import React, { useEffect, useId, useRef, useState } from 'react';
import { ChevronDown, FolderTree, X } from 'lucide-react';
import { useSimulationStore } from '../../store/useSimulationStore';
import '../dashboard/mobileDashboard.css';

/**
 * Explorador de carpetas en el shell móvil: un botón sobre la lista de propuestas que abre una hoja a pantalla completa
 * con cierre (✕ o Escape) y un único desplazamiento (sin doble scroll sobre la lista). Elegir carpeta, autor o la
 * papelera la cierra. El árbol queda montado (oculto) para conservar las carpetas abiertas.
 */
export function MobileTreePanel({ children }: { children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const toggle = useRef<HTMLButtonElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const selection = useSimulationStore((s) => `${s.activeFolderId ?? ''}|${s.activeTeamMemberFilter ?? ''}|${s.isTrashActive ? 1 : 0}`);
  const lastSelection = useRef(selection);

  useEffect(() => {
    if (lastSelection.current === selection) return;
    lastSelection.current = selection;
    setOpen(false);
  }, [selection]);

  useEffect(() => {
    if (!open) return;
    closeButton.current?.focus();
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);

  const close = () => { setOpen(false); toggle.current?.focus(); };
  return (
    <div className="mobile-tree" data-open={open || undefined}>
      <button ref={toggle} type="button" className="mobile-tree-toggle" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
        <FolderTree size={18} aria-hidden />
        Carpetas y filtros
        <ChevronDown size={18} aria-hidden className="mobile-tree-chevron" />
      </button>
      <div id={id} className="mobile-tree-body mobile-tree-sheet" role="dialog" aria-modal="true" aria-label="Carpetas y filtros" hidden={!open}>
        <header className="mobile-tree-sheet-head">
          <h2>Carpetas y filtros</h2>
          <button ref={closeButton} type="button" className="mobile-picker-sheet-close" aria-label="Cerrar carpetas y filtros" onClick={close}><X size={20} aria-hidden /></button>
        </header>
        <div className="mobile-tree-sheet-body">{children}</div>
      </div>
    </div>
  );
}
