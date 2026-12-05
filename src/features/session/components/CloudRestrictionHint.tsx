import React from 'react';
import { Info } from 'lucide-react';
import { useSimulationStore } from '../../../store/useSimulationStore';
import { restrictionText, type CloudAccessReason } from '../cloudAccess';

interface Props {
  reason: CloudAccessReason;
  /** Qué se quiere hacer, en infinitivo («compartir la propuesta»): concreta el mensaje. */
  action?: string;
  className?: string;
}

/**
 * Pista gris de una línea para una acción bloqueada: el motivo y, si se puede resolver aquí, el enlace que lo resuelve
 * («Iniciar sesión», «Buscar actualización»…). Discreta a propósito: el diálogo de sesión es el único aviso grande.
 */
export const CloudRestrictionHint: React.FC<Props> = ({ reason, action, className = '' }) => {
  const requestSignIn = useSimulationStore((s) => s.requestSignIn);
  const openUpdateModal = useSimulationStore((s) => s.openUpdateModal);
  const openSettingsModal = useSimulationStore((s) => s.openSettingsModal);
  const text = restrictionText(reason, action);
  const resolve = text.action === 'sign_in' ? requestSignIn : text.action === 'update' ? openUpdateModal : text.action === 'ask_admin' ? () => openSettingsModal('account') : null;
  return (
    <p role="status" data-restriction={reason} className={`m-0 flex items-start gap-1.5 text-xs text-slate-500 dark:text-zinc-400 ${className}`}>
      <Info className="mt-px h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span>
        {text.message}
        {resolve && (
          <>
            {' '}
            <button type="button" onClick={resolve} className="mobile-touch font-semibold text-emerald-700 underline-offset-2 hover:underline dark:text-emerald-400">
              {text.actionLabel}
            </button>
          </>
        )}
      </span>
    </p>
  );
};
