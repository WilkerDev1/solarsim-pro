import React, { useEffect, useId, useRef } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { Loader2 } from 'lucide-react';
import { useSimulationStore } from '../../../store/useSimulationStore';
import { SyncService } from '../../../services/syncService';
import { isServerBlocked } from '../../../services/clientVersionGate';
import { cloudAccess } from '../cloudAccess';
import { pendingChanges, pendingChangesText, pendingCountText, type PendingChanges } from '../pendingChanges';
import { mutedText, primarySmallClass, secondaryClass, useOnline } from './gateUi';

/** Contenido del aviso (presentación pura; lo usan el diálogo y las pruebas). */
export const SignOutDialogView: React.FC<{
  pending: PendingChanges;
  canSync: boolean;
  /** Por qué ahora no se puede sincronizar. */
  reason: string | null;
  syncing: boolean;
  error: string | null;
  onSync: () => void;
  onKeep: () => void;
  onCancel: () => void;
  titleId?: string;
}> = ({ pending, canSync, reason, syncing, error, onSync, onKeep, onCancel, titleId }) => (
  <>
    <h2 id={titleId} className="m-0 text-base font-semibold">Tienes {pendingCountText(pending.total)}</h2>
    <p className={`m-0 mt-1.5 text-sm leading-relaxed ${mutedText}`}>
      {pendingChangesText(pending)}. Si sales sin sincronizar, {pending.total === 1 ? 'se conserva en este equipo y se sube' : 'se conservan en este equipo y se suben'} cuando vuelvas a entrar con esta misma cuenta.
    </p>
    {!canSync && reason && <p className={`m-0 mt-2 text-[13px] ${mutedText}`}>{reason}</p>}
    {error && <p role="alert" className="m-0 mt-3 text-[13px] text-[#b42335] dark:text-[#ff9aaa]">{error}</p>}
    <div className="mt-5 flex flex-col gap-2.5">
      {canSync && (
        <button type="button" onClick={onSync} disabled={syncing} className={primarySmallClass}>
          {syncing && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
          {syncing ? 'Sincronizando…' : 'Sincronizar y salir'}
        </button>
      )}
      <button type="button" onClick={onKeep} disabled={syncing} className={canSync ? `${secondaryClass} disabled:opacity-60` : primarySmallClass}>{pending.total === 1 ? 'Salir y conservarlo en este equipo' : 'Salir y conservarlos en este equipo'}</button>
      <button type="button" onClick={onCancel} className={`inline-flex min-h-[44px] items-center justify-center rounded-lg text-[13px] font-medium underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#087b58] sm:min-h-[38px] ${mutedText}`}>Cancelar</button>
    </div>
  </>
);

/** «Cerrar sesión» con cambios sin sincronizar (`requestSignOut`). Lo monta PlatformShell: sirve en la app y en la puerta. */
export const SignOutDialog: React.FC = () => {
  const open = useSimulationStore((s) => s.signOutPrompt.open && !!s.syncSettings.currentUser);
  return open ? <OpenSignOutDialog /> : null;
};

const OpenSignOutDialog: React.FC = () => {
  const state = useSimulationStore(useShallow((s) => ({
    prompt: s.signOutPrompt, sync: s.syncSettings, isDark: s.sidebarTheme === 'dark',
    cancelSignOut: s.cancelSignOut, syncAndSignOut: s.syncAndSignOut, keepAndSignOut: s.keepAndSignOut,
    // Referencias que cambian cuando cambia lo pendiente.
    projects: s.projects, projectDeletionQueue: s.projectDeletionQueue, clientChanges: s.clientChanges, clientDeletionQueue: s.clientDeletionQueue,
    quotationChanges: s.quotationChanges, quotationDeletionQueue: s.quotationDeletionQueue, quotationLibrary: s.quotationLibrary, folderChanges: s.folderChanges,
    folderDeletionQueue: s.folderDeletionQueue, equipmentChanges: s.equipmentChanges, equipmentDeletionQueue: s.equipmentDeletionQueue, pricePending: s.pricePending,
  })));
  const online = useOnline();
  const titleId = useId();
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = ref.current;
    if (element && !element.open) element.showModal?.();
    return () => { if (element?.open) element.close(); };
  }, []);
  // `write`: una cuenta que pasó a LECTOR no puede subir lo que dejó pendiente.
  const access = cloudAccess(state.sync, { online, write: true, outdated: isServerBlocked(SyncService.cleanUrl(state.sync.serverUrl)) });
  return (
    <dialog
      ref={ref}
      aria-modal="true"
      aria-labelledby={titleId}
      data-testid="sign-out-dialog"
      onCancel={(event) => { event.preventDefault(); state.cancelSignOut(); }}
      onKeyDown={(event) => event.stopPropagation()}
      className={`${state.isDark ? 'dark ' : ''}m-auto w-[calc(100%-2rem)] max-w-md rounded-xl border border-[#dce2e8] bg-white p-6 text-[#182230] shadow-2xl backdrop:bg-black/50 dark:border-[#363b43] dark:bg-[#1c1f23] dark:text-[#f1f3f5]`}
    >
      <SignOutDialogView
        titleId={titleId}
        pending={pendingChanges({ ...state, syncSettings: state.sync })}
        canSync={access.ok}
        reason={access.ok ? null : access.message}
        syncing={state.prompt.syncing}
        error={state.prompt.error}
        onSync={() => void state.syncAndSignOut()}
        onKeep={state.keepAndSignOut}
        onCancel={state.cancelSignOut}
      />
    </dialog>
  );
};
