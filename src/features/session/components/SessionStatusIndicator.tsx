import React from 'react';
import { useShallow } from 'zustand/react/shallow';
import { KeyRound } from 'lucide-react';
import { useSimulationStore } from '../../../store/useSimulationStore';
import { CLOUD_FEATURES_TEXT, sessionStatus } from '../cloudAccess';

/**
 * Indicador compacto y persistente de la barra lateral mientras la sesión requiere reautenticación (p. ej. tras
 * «Continuar sin conexión»). Reabre el diálogo; no aparece con sesión activa ni en modo local.
 */
export const SessionStatusIndicator: React.FC = () => {
  const { status, requestSignIn } = useSimulationStore(useShallow((s) => ({ status: sessionStatus(s.syncSettings), requestSignIn: s.requestSignIn })));
  if (status !== 'reauth_required') return null;
  const label = `Sesión expirada: sin ${CLOUD_FEATURES_TEXT}. Clic para iniciar sesión.`;
  return (
    <button
      type="button"
      onClick={requestSignIn}
      data-testid="session-status-indicator"
      aria-label={label}
      title={label}
      className="relative flex h-11 w-11 cursor-pointer items-center justify-center rounded-lg text-amber-300 transition-all hover:bg-[#283243] hover:text-amber-200"
    >
      <KeyRound className="h-5 w-5" aria-hidden="true" />
      <span className="absolute right-2 top-2 h-2 w-2 rounded-full bg-amber-400 ring-2 ring-[#1b222d]" aria-hidden="true" />
    </button>
  );
};
