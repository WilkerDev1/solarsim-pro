import React from 'react';
import { FOREIGN_FOLDER_CONFLICT_TEXT } from '../../../utils/folderConflicts';
import { InfoTip } from '../../simulator/params/ui/InfoTip';

/** En lugar de los controles de una carpeta con un conflicto de otra cuenta: un ⓘ con el motivo (sin activar la fila). */
export function ForeignFolderConflictTip({ name }: { name: string }) {
  return <span className="inline-flex shrink-0" onClick={(event) => event.stopPropagation()}><InfoTip label={`Conflicto de otra cuenta en «${name}»`} text={FOREIGN_FOLDER_CONFLICT_TEXT} /></span>;
}
