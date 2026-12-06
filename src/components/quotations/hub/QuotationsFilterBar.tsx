import { Folder } from 'lucide-react';
import type { ProjectFolder } from '../../../types/folder';
import { QUOTATION_VIEWS, type QuotationView } from '../../../utils/quotationSummary';

const countLabel = (count: number) => (count === 1 ? '1 cotización' : `${count} cotizaciones`);

export interface QuotationsFilterBarProps {
  view: QuotationView;
  counts: Record<QuotationView, number>;
  folders: readonly ProjectFolder[];
  folderCounts: ReadonlyMap<string, number>;
  folderId: string | null;
  onView: (view: QuotationView) => void;
  onFolder: (folderId: string | null) => void;
}

/**
 * Shell móvil: sustituye a la columna `QuotationsSidebar` por píldoras a todo el ancho que se desplazan en horizontal.
 * Mismas vistas, recuentos y carpetas; sin carpetas no se muestra la segunda fila (ni una nota que lo explique).
 */
export function QuotationsFilterBar({ view, counts, folders, folderCounts, folderId, onView, onFolder }: QuotationsFilterBarProps) {
  return (
    <div className="qh-filterbar">
      <nav aria-label="Vistas por estado">
        <ul className="qh-pills">
          {QUOTATION_VIEWS.map((item) => (
            <li key={item.id}>
              <button type="button" className="qh-pill" aria-current={view === item.id ? 'true' : undefined} onClick={() => onView(item.id)}>
                <span className="qh-dot" data-view={item.id} aria-hidden="true" />
                <span>{item.label}</span>
                <span className="qh-pill-count" aria-label={countLabel(counts[item.id])}>{counts[item.id]}</span>
              </button>
            </li>
          ))}
        </ul>
      </nav>
      {folders.length > 0 && (
        <nav aria-label="Carpetas">
          <ul className="qh-pills">
            {folders.map((folder) => {
              const active = folderId === folder.id;
              const count = folderCounts.get(folder.id) ?? 0;
              return (
                <li key={folder.id}>
                  <button type="button" className="qh-pill" aria-pressed={active} onClick={() => onFolder(active ? null : folder.id)}>
                    <Folder className="h-4 w-4 shrink-0" aria-hidden="true" style={folder.color?.startsWith('#') ? { color: folder.color } : undefined} />
                    <span>{folder.name}</span>
                    <span className="qh-pill-count" aria-label={countLabel(count)}>{count}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </nav>
      )}
    </div>
  );
}
