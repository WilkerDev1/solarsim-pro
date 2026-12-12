import { Folder, User, X } from 'lucide-react';
import type { ProjectFolder } from '../../../types/folder';

const countLabel = (count: number) => (count === 1 ? '1 cotización' : `${count} cotizaciones`);

export interface QuotationsFilterBarProps {
  folders: readonly ProjectFolder[];
  folderCounts: ReadonlyMap<string, number>;
  folderId: string | null;
  onFolder: (folderId: string | null) => void;
  /** Autor elegido en el dock de escritorio: en móvil no hay dock, así que se ve aquí y se puede quitar. */
  author?: string | null;
  onClearAuthor?: () => void;
}

/**
 * Shell móvil: sin el dock lateral, las carpetas son píldoras a todo el ancho que se desplazan en horizontal (el estado
 * va en el selector de la lista, como en escritorio). Un filtro de autor que venga de escritorio se ve como una píldora
 * que lo quita. Sin carpetas ni autor no se pinta nada (ni una nota que lo explique).
 */
export function QuotationsFilterBar({ folders, folderCounts, folderId, onFolder, author = null, onClearAuthor }: QuotationsFilterBarProps) {
  if (!folders.length && !author) return null;
  return (
    <div className="qh-filterbar">
      {author && (
        <div className="qh-pills" role="group" aria-label="Filtro de autor">
          <button type="button" className="qh-pill" data-active="true" aria-label={`Quitar el filtro de autor: ${author}`} onClick={onClearAuthor}>
            <User className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{author}</span>
            <X className="h-4 w-4 shrink-0" aria-hidden="true" />
          </button>
        </div>
      )}
      {folders.length > 0 && <nav aria-label="Carpetas">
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
      </nav>}
    </div>
  );
}
