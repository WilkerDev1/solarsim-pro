import { Lock } from 'lucide-react';
import type { ProjectSimulation } from '../../types';
import { useSimulationStore } from '../../store/useSimulationStore';
import { InfoTip } from '../../components/simulator/params/ui/InfoTip';
import { proposalLockNotice } from './proposalLock';

/**
 * Distintivo discreto de una propuesta bloqueada por un ADMIN (ADR 0016): candado y «Bloqueada»; quién, cuándo y qué
 * sigue permitido van en un ⓘ (nunca en una caja grande). Sin bloqueo no pinta nada.
 */
export function ProposalLockBadge({ project, className = '' }: { project: ProjectSimulation; className?: string }) {
  const user = useSimulationStore((s) => s.syncSettings.currentUser);
  const notice = proposalLockNotice(project, user);
  if (!notice) return null;
  return (
    <span data-proposal-lock className={`inline-flex w-fit items-center gap-1 rounded-full border border-slate-300 bg-slate-50 px-2 py-0.5 text-[11px] font-medium text-slate-700 dark:border-zinc-600 dark:bg-zinc-800 dark:text-zinc-200 ${className}`}>
      <Lock className="h-3 w-3 shrink-0" aria-hidden="true" />
      <span>Bloqueada</span>
      <InfoTip label="Sobre el bloqueo" text={`${notice.title}. ${notice.detail}`} />
    </span>
  );
}
