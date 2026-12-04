import React, { useId, useState } from 'react';
import { ChevronDown, FolderTree } from 'lucide-react';

/**
 * Explorador de carpetas en el shell móvil: plegado por defecto para no comprimir la lista de propuestas; al abrirlo ocupa
 * todo el ancho, con su propio desplazamiento, encima de la lista.
 */
export function MobileTreePanel({ children }: { children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div className="mobile-tree" data-open={open || undefined}>
      <button type="button" className="mobile-tree-toggle" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
        <FolderTree size={18} aria-hidden />
        Carpetas y filtros
        <ChevronDown size={18} aria-hidden className="mobile-tree-chevron" />
      </button>
      <div id={id} className="mobile-tree-body" hidden={!open}>{children}</div>
    </div>
  );
}
