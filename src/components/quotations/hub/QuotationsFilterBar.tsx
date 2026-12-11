import { Folder } from 'lucide-react';
import type { ProjectFolder } from '../../../types/folder';

const countLabel = (count: number) => (count === 1 ? '1 cotización' : `${count} cotizaciones`);

export interface QuotationsFilterBarProps {
  folders: readonly ProjectFolder[];
  folderCounts: ReadonlyMap<string, number>;
  folderId: string | null;
  onFolder: (folderId: string | null) => void;
}

/**
 * Shell móvil: sin el dock lateral, las carpetas son píldoras a todo el ancho que se desplazan en horizontal (el estado
 * va en el selector de la lista, como en escritorio). Sin carpetas no se pinta nada (ni una nota que lo explique).
 */
export function QuotationsFilterBar({ folders, folderCounts, folderId, onFolder }: QuotationsFilterBarProps) {
  if (!folders.length) return null;
  return (
    <div className="qh-filterbar">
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
    </div>
  );
}
