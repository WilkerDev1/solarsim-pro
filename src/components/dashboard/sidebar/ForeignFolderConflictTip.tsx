import React from 'react';
import { Undo2 } from 'lucide-react';
import { canAdminister } from '../../../../shared/permissions';
import { useShellMode } from '../../../features/shell/useShellMode';
import { useSimulationStore } from '../../../store/useSimulationStore';
import { FOREIGN_FOLDER_CONFLICT_ADMIN_TEXT, FOREIGN_FOLDER_CONFLICT_TEXT } from '../../../utils/folderConflicts';
import { confirmAction } from '../../common/confirmAction';
import { InfoTip } from '../../simulator/params/ui/InfoTip';

/**
 * En lugar de los controles de una carpeta con un conflicto de otra cuenta: un ⓘ con el motivo (sin activar la fila) y, solo
 * para un ADMIN, descartar lo pendiente de esa cuenta: es la salida si su dueña ya no vuelve.
 */
export function ForeignFolderConflictTip({ folderId, name }: { folderId: string; name: string }) {
  const isAdmin = useSimulationStore((s) => !!s.syncSettings.currentUser && canAdminister(s.syncSettings.currentUser));
  const deleted = useSimulationStore((s) => !!s.folderChanges[folderId]?.serverDeleted);
  const resolveFolderConflict = useSimulationStore((s) => s.resolveFolderConflict);
  const touch = useShellMode() === 'mobile';
  const discard = async () => {
    const confirmed = await confirmAction({
      title: 'Descartar los cambios de otra cuenta',
      message: `La edición pendiente que otra cuenta hizo en la carpeta «${name}» se perderá y no se puede recuperar. ${deleted
        ? 'La carpeta ya se eliminó en el servidor: también saldrá de este equipo.'
        : 'Quedará la versión del servidor.'} Las propuestas se conservan.`,
      confirmLabel: 'Descartar cambios',
      tone: 'danger',
    });
    if (confirmed) resolveFolderConflict(folderId, 'discard_foreign');
  };
  return (
    <span className={`inline-flex shrink-0 items-center ${touch ? 'gap-6' : 'gap-1'}`} onClick={(event) => event.stopPropagation()}>
      <InfoTip label={`Conflicto de otra cuenta en «${name}»`} text={isAdmin ? FOREIGN_FOLDER_CONFLICT_ADMIN_TEXT : FOREIGN_FOLDER_CONFLICT_TEXT} />
      {isAdmin && (
        <button
          type="button"
          onClick={() => void discard()}
          aria-label={`Descartar los cambios de otra cuenta en «${name}»`}
          title="Descartar los cambios de otra cuenta"
          className={`relative inline-flex h-5 w-5 cursor-pointer items-center justify-center rounded-md text-pd-muted hover:text-pd-text focus-visible:text-pd-text ${touch ? "before:absolute before:-inset-3 before:content-['']" : ''}`}
        >
          <Undo2 size={14} strokeWidth={2} aria-hidden="true" />
        </button>
      )}
    </span>
  );
}
