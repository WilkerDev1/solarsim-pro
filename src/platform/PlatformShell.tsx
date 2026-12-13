import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { AlertTriangle, Copy } from 'lucide-react';
import { useSimulationStore } from '../store/useSimulationStore';
import { isWebRuntime } from './runtime';
import {
  claimWriterInThisTab,
  getStorageHealth,
  getWriterLockStatus,
  requestPersistentStorage,
  startWebWriterLock,
  subscribeStorageHealth,
  subscribeWriterLock,
  type StorageHealth,
  type WriterLockStatus,
} from './webStorageGuard';
import { isQaFixtureContext, passwordChangePending, shouldShowAccessGate } from '../features/session/accessGate';
import { isBootstrapDoneFor } from '../features/session/accessBootstrap';
import { activeAccessScope } from '../features/session/accessGate';
import { AccessGate } from '../features/session/components/AccessGate';
import { LocalImportDialog } from '../features/session/components/LocalImportDialog';
import { SignOutDialog } from '../features/session/components/SignOutDialog';

/**
 * Envoltorio de plataforma alrededor de App (src/main.tsx). En los dos runtimes: la puerta de acceso (sin usuario o con
 * la primera configuración sin completar) y el aviso de cuota; en web, además, el cerrojo de pestaña única y la petición
 * de almacenamiento persistente al iniciar sesión. En PC la interfaz de escritorio queda igual. Las páginas de QA que
 * montan App directamente no pasan por aquí.
 */
export const PlatformShell: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const web = isWebRuntime();
  const [qaFixture] = useState(() => isQaFixtureContext());
  const { currentUserId, showGate, onlyPassword, isDark } = useSimulationStore(useShallow((s) => ({
    currentUserId: s.syncSettings.currentUser?.id ?? null,
    showGate: shouldShowAccessGate(s.syncSettings, s.accessBootstrap, { qaFixture }),
    onlyPassword: passwordChangePending(s.syncSettings) && isBootstrapDoneFor(s.accessBootstrap, activeAccessScope(s.syncSettings)),
    isDark: s.sidebarTheme === 'dark',
  })));
  // Contraseña restablecida con la app abierta: el paso va encima y App sigue montada, con sus borradores. Si la app no se
  // había abierto todavía, la puerta normal: nada se monta detrás.
  const appOpen = useRef(false);
  const passwordOverlay = showGate && onlyPassword && appOpen.current;
  useEffect(() => { appOpen.current = !showGate || passwordOverlay; });
  const writer = useSyncExternalStore(subscribeWriterLock, getWriterLockStatus, getWriterLockStatus);

  useEffect(() => {
    if (web && !qaFixture) void startWebWriterLock();
  }, [web, qaFixture]);

  // Con la puerta, App (que sincroniza html.dark) no está montada: los avisos siguen el tema igual.
  useEffect(() => {
    if (showGate) document.documentElement.classList.toggle('dark', isDark);
  }, [showGate, isDark]);

  // Best-effort: con sesión, que el navegador no borre el trabajo local bajo presión de espacio.
  useEffect(() => {
    if (web && currentUserId) void requestPersistentStorage();
  }, [web, currentUserId]);

  return (
    <>
      {showGate && !passwordOverlay ? <AccessGate /> : children}
      {passwordOverlay && <PasswordOverlay />}
      {!showGate && !qaFixture && <LocalImportDialog />}
      <SignOutDialog />
      {web && <WriterLockNotice status={writer} />}
      <StorageQuotaNotice />
    </>
  );
};

/** La puerta a pantalla completa sobre la app abierta. Modal nativo: lo de detrás queda inerte pero montado. */
const PasswordOverlay: React.FC = () => {
  const ref = useRef<HTMLDialogElement>(null);
  const signedIn = useSimulationStore((s) => !!s.syncSettings.authToken);
  useEffect(() => {
    const element = ref.current;
    if (element && !element.open) element.showModal?.();
    return () => { if (element?.open) element.close(); };
  }, []);
  // Los atajos de App siguen registrados detrás, varios en captura sobre `document`. Se frenan antes (captura en `window`):
  // lo pulsado sin foco en ningún diálogo abierto, y siempre Escape y Tab (cierran ventanas de App y mueven su foco). Solo
  // se corta la propagación: escribir, recorrer el paso con Tab y el Escape nativo del diálogo siguen igual.
  useEffect(() => {
    const shield = (event: KeyboardEvent) => {
      const inDialog = event.target instanceof Element && !!event.target.closest('dialog[open]');
      if (!inDialog || event.key === 'Escape' || event.key === 'Tab') event.stopPropagation();
    };
    window.addEventListener('keydown', shield, true);
    return () => window.removeEventListener('keydown', shield, true);
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label={signedIn ? 'Cambio de contraseña' : 'Inicio de sesión'}
      data-testid="password-overlay"
      data-key-shield=""
      // Escape no lo cierra (algunos navegadores cierran igual al segundo intento: se vuelve a abrir).
      onCancel={(event) => event.preventDefault()}
      onClose={() => { if (ref.current?.isConnected && !ref.current.open) ref.current.showModal?.(); }}
      // Lo escrito en el paso tampoco llega a los atajos de App (deshacer, guardar…).
      onKeyDown={(event) => event.stopPropagation()}
      className="m-0 h-[100dvh] max-h-none w-full max-w-none overflow-y-auto border-0 bg-transparent p-0"
    >
      <AccessGate overlay />
    </dialog>
  );
};

/** Otra pestaña tiene el cerrojo (o lo tomó después): esta no guarda nada hasta «Usar en esta pestaña». */
export const WriterLockNoticeView: React.FC<{ status: WriterLockStatus; onClaim: () => void }> = ({ status, onClaim }) => {
  if (status !== 'blocked' && status !== 'lost') return null;
  return (
    <div className="fixed inset-0 z-[10000] flex items-end justify-center bg-black/50 p-4 sm:items-center" style={{ paddingBottom: 'max(1rem, env(safe-area-inset-bottom))' }}>
      <div role="alertdialog" aria-modal="true" aria-labelledby="writer-lock-title" aria-describedby="writer-lock-detail" className="w-full max-w-md rounded-xl border border-[#dce2e8] bg-white p-6 text-[#182230] shadow-2xl dark:border-[#363b43] dark:bg-[#1c1f23] dark:text-[#f1f3f5]">
        <div className="flex items-start gap-3">
          <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300" aria-hidden="true">
            <Copy className="h-4 w-4" />
          </span>
          <div className="min-w-0">
            <h2 id="writer-lock-title" className="m-0 text-base font-semibold">SolarSim está abierto en otra pestaña</h2>
            <p id="writer-lock-detail" className="m-0 mt-1.5 text-sm text-[#536174] dark:text-[#abb4c0]">
              {status === 'lost'
                ? 'Lo empezaste a usar en otra pestaña. Esta dejó de guardar para no pisar esos cambios.'
                : 'Para no pisar las ediciones, solo una pestaña guarda a la vez. Esta no guardará cambios.'}
            </p>
          </div>
        </div>
        <div className="mt-5 flex justify-end">
          <button type="button" autoFocus onClick={onClaim} className="rounded-lg bg-[#087b58] px-4 py-2 text-sm font-semibold text-white hover:bg-[#066344] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#087b58] focus-visible:ring-offset-2 dark:focus-visible:ring-[#6be0b5] dark:focus-visible:ring-offset-[#1c1f23]">
            Usar en esta pestaña
          </button>
        </div>
      </div>
    </div>
  );
};

const WriterLockNotice: React.FC<{ status: WriterLockStatus }> = ({ status }) => <WriterLockNoticeView status={status} onClaim={() => claimWriterInThisTab()} />;

export const STORAGE_QUOTA_TEXT = 'Se llenó el espacio que el navegador reserva para este sitio (no es el disco de tu equipo) y los últimos cambios no quedaron guardados aquí. No cierres ni recargues esta pestaña hasta que se sincronicen con la nube. Vaciar la papelera libera espacio.';

/** Cuota llena: aviso visible hasta que una escritura vuelva a salir bien. */
export const StorageQuotaNoticeView: React.FC<{ health: StorageHealth }> = ({ health }) => {
  if (health.status !== 'quota_exceeded') return null;
  return (
    <div role="alert" className="fixed left-1/2 top-4 z-[9999] flex w-[min(34rem,calc(100vw-2rem))] -translate-x-1/2 items-start gap-3 rounded-lg border border-rose-300 bg-rose-50 p-4 text-sm text-rose-900 shadow-lg dark:border-rose-700/60 dark:bg-rose-950/85 dark:text-rose-100" style={{ marginTop: 'env(safe-area-inset-top)' }}>
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <p className="m-0 font-semibold">No se pudo guardar en este equipo</p>
        <p className="m-0 mt-1">{STORAGE_QUOTA_TEXT}</p>
      </div>
    </div>
  );
};

const StorageQuotaNotice: React.FC = () => {
  const health = useSyncExternalStore(subscribeStorageHealth, getStorageHealth, getStorageHealth);
  return <StorageQuotaNoticeView health={health} />;
};
