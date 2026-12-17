import { useState } from 'react';
import { authorizeProposal } from '../../../shared/permissions';
import type { ProjectSimulation } from '../../types';
import { useSimulationStore } from '../../store/useSimulationStore';
import { notify } from '../../store/notify';
import { ownsProject } from '../../store/sync/projectReconciliation';
import { proposalLockOf } from './proposalLock';

/**
 * Bloquear o desbloquear una propuesta desde el resumen o desde «⋯» (ADR 0016). Solo se ofrece a un ADMIN con sesión,
 * sobre una propuesta de su organización que ya está en la nube y fuera de la papelera. El resultado va a la barra de
 * estado: «Propuesta bloqueada», o el motivo del rechazo.
 */
export function useProposalLockToggle(project: ProjectSimulation) {
  const syncSettings = useSimulationStore((s) => s.syncSettings);
  const setProposalLock = useSimulationStore((s) => s.setProposalLock);
  const [busy, setBusy] = useState(false);
  const user = syncSettings.currentUser;
  const locked = !!proposalLockOf(project);
  const available = !!user && !!syncSettings.authToken && ownsProject(project, syncSettings.serverUrl, user.organizationId)
    && (project.baseVersion ?? 0) > 0 && authorizeProposal(user, 'lock', { isDeleted: !!project.isDeleted }).ok;
  const toggle = async () => {
    if (busy) return;
    setBusy(true);
    const result = await setProposalLock(project.id, !locked);
    setBusy(false);
    const set = useSimulationStore.setState;
    if (result.success) notify(set, locked ? 'Propuesta desbloqueada: el equipo puede volver a editarla.' : 'Propuesta bloqueada: solo un administrador cambia su contenido.', 3500);
    else notify(set, result.error || 'No se pudo cambiar el bloqueo.', 5000);
  };
  return { available, locked, busy, toggle, label: locked ? 'Desbloquear' : 'Bloquear' };
}
