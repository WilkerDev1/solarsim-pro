import React, { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { Download, Loader2, RotateCw, Wifi } from 'lucide-react';
import { useSimulationStore } from '../../../store/useSimulationStore';
import { getRuntimeConfig, desktopUpdater, isElectron } from '../../../platform/runtime';
import { getWriterLockStatus, subscribeWriterLock, type WriterLockStatus } from '../../../platform/webStorageGuard';
import { accessGateStage, canRunBootstrapInTab, NO_ACCOUNT_TEXT } from '../accessGate';
import { BOOTSTRAP_STEP_LABELS, CRITICAL_BOOTSTRAP_STEPS, OFFLINE_FIRST_RUN_TEXT, configuredScopes, type CriticalBootstrapStep } from '../accessBootstrap';
import { SIGN_IN_OFFLINE_TEXT } from '../passwordChange';
import { normalizeRole } from '../../../../shared/permissions';
import { downloadLocalBackup, localBackupNotice, localWorkspaceBackup } from '../localWorkspaceBackup';
import { CLIENT_VERSION } from '../../../services/clientIdentity';
import { InfoTip } from '../../../components/simulator/params/ui/InfoTip';
import { UpdateModal } from '../../../components/common/UpdateModal';
import { ClientOutdatedNotice, WEB_OUTDATED_TEXT } from '../../../components/common/ClientOutdatedNotice';
import { useAutoUpdateCheck } from '../../../components/common/useAutoUpdateCheck';
import { useShellMode } from '../../shell/useShellMode';
import { useBrowserThemeColor } from '../../shell/useBrowserThemeColor';
import type { AccessBootstrapRun, AccessBootstrapStepView } from '../../../store/types';
import type { UpdateInfo } from '../../../types';
import { BlockedCard } from './BlockedCard';
import { PasswordChangeCard } from './PasswordChangeCard';
import { TemporarySignInCard } from './TemporarySignInCard';
import { Brand, PasswordToggle, cardClass, inputClass, labelClass, mutedText, primaryClass, primarySmallClass, secondaryClass, titleClass, useFocusOnChange, useOnline } from './gateUi';

const ROLE_LABEL: Record<string, string> = { ADMIN: 'Administrador', EDITOR: 'Editor', LECTOR: 'Lector' };

export { canRunBootstrapInTab };

/**
 * Puerta de acceso (Electron y web): inicio de sesión con una cuenta de Electsun y, después, la primera configuración
 * por pasos. La monta `PlatformShell` cuando `shouldShowAccessGate` (sin usuario o con el arranque sin completar). En PC
 * es una tarjeta centrada; en el móvil ocupa `100dvh` respetando las zonas seguras.
 */
export const AccessGate: React.FC<{
  /** Sobre la app abierta (contraseña restablecida con la sesión en uso): App sigue montada y ya trae lo suyo. */
  overlay?: boolean;
}> = ({ overlay = false }) => {
  const { syncSettings, accessBlock, isDark } = useSimulationStore(useShallow((s) => ({ syncSettings: s.syncSettings, accessBlock: s.accessBlock, isDark: s.sidebarTheme === 'dark' })));
  const stage = accessGateStage(syncSettings, accessBlock);
  const staging = getRuntimeConfig().environment === 'staging';
  // «Iniciar sesión» desde el aviso de cuenta suspendida.
  const [signingIn, setSigningIn] = useState(false);
  useEffect(() => { setSigningIn(false); }, [stage]);
  const screen = stage === 'blocked' && signingIn ? 'sign_in' : stage;
  useBrowserThemeColor(useShellMode(), isDark);
  const electron = isElectron();
  // Al pasar de una pantalla a otra (entrar, cerrar sesión) el foco va al título de la nueva; al abrir la app, no.
  const firstScreen = useRef(screen);
  const moved = overlay || screen !== firstScreen.current;

  return (
    <div className={isDark ? 'dark' : undefined}>
      <div
        className="flex min-h-[100dvh] w-full flex-col bg-[var(--ms-bg)] text-[#182230] sm:bg-[#f6f8fa] dark:text-[#f1f3f5] sm:dark:bg-[#10141d]"
        style={{ paddingTop: 'env(safe-area-inset-top)', paddingBottom: 'env(safe-area-inset-bottom)', paddingLeft: 'env(safe-area-inset-left)', paddingRight: 'env(safe-area-inset-right)' }}
      >
        <div className="flex w-full flex-1 flex-col sm:items-center sm:justify-center sm:px-5 sm:py-12">
          {screen === 'sign_in' ? <SignInCard staging={staging} isDark={isDark} focusOnMount={moved} />
            : screen === 'blocked' ? <BlockedCard block={accessBlock!} staging={staging} isDark={isDark} focusOnMount={moved} onSignIn={() => setSigningIn(true)} />
              : screen === 'password_change' ? <PasswordChangeCard staging={staging} isDark={isDark} focusOnMount={moved} />
                : screen === 'temporary_sign_in' ? <TemporarySignInCard staging={staging} isDark={isDark} focusOnMount={moved} />
                  : <BootstrapCard isDark={isDark} focusOnMount={moved} />}
        </div>
        <GateFooter electron={electron && !overlay} />
      </div>
      {!overlay && <GateUpdates electron={electron} />}
    </div>
  );
};

/** El actualizador y el aviso de versión siguen funcionando con la puerta delante: App no está montada. */
const GateUpdates: React.FC<{ electron: boolean }> = ({ electron }) => {
  useAutoUpdateCheck();
  return (
    <>
      {electron && <UpdateModal />}
      <ClientOutdatedNotice />
    </>
  );
};

const SignInCard: React.FC<{ staging: boolean; isDark: boolean; focusOnMount?: boolean }> = ({ staging, isDark, focusOnMount = false }) => {
  const { loginUser, rememberedUser, blockedEmail, serverUrl, configured } = useSimulationStore(useShallow((s) => ({
    loginUser: s.loginUser,
    blockedEmail: s.accessBlock?.email,
    rememberedUser: s.syncSettings.currentUser,
    serverUrl: s.syncSettings.serverUrl,
    // Algún espacio de este equipo ya terminó su primera configuración (p. ej. tras cerrar sesión).
    configured: configuredScopes(s.accessBootstrap).length > 0,
  })));
  const id = useId();
  const online = useOnline();
  const [email, setEmail] = useState(rememberedUser?.email ?? blockedEmail ?? '');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (pending) return;
    setPending(true);
    setError(null);
    const result = await loginUser(email.trim(), password);
    // Con éxito la puerta pasa a la primera configuración (o se retira si este espacio ya estaba listo).
    if (!result.success) {
      setPending(false);
      setError(result.error || 'No se pudo iniciar sesión.');
    }
  };

  const titleRef = useRef<HTMLHeadingElement>(null);
  useFocusOnChange(titleRef, 'sign_in', focusOnMount);
  const titleId = `${id}-title`;
  const errorId = `${id}-error`;
  const describedBy = error ? errorId : undefined;

  return (
    <main aria-labelledby={titleId} data-testid="access-gate" className={`${cardClass} flex flex-col gap-6`}>
      <Brand isDark={isDark} staging={staging} />
      <div className="flex flex-col gap-1.5">
        <h1 id={titleId} ref={titleRef} tabIndex={-1} className={titleClass}>Inicia sesión con tu cuenta de Electsun</h1>
        <p className={`m-0 text-sm leading-relaxed ${mutedText}`}>
          {rememberedUser ? 'Tu sesión expiró. Vuelve a iniciar sesión para terminar la configuración.' : 'Tus propuestas, el catálogo y la marca de la empresa se descargan a este equipo.'}
        </p>
      </div>
      <form onSubmit={submit} className="m-0 flex flex-col gap-4">
        <div className="flex flex-col gap-2">
          <label className={labelClass} htmlFor={`${id}-email`}>Correo</label>
          <input id={`${id}-email`} type="email" required autoComplete="email" inputMode="email" value={email} onChange={(e) => setEmail(e.target.value)} aria-invalid={!!error || undefined} aria-describedby={describedBy} className={inputClass} />
        </div>
        <div className="flex flex-col gap-2">
          <label className={labelClass} htmlFor={`${id}-password`}>Contraseña</label>
          <div className="relative">
            <input
              id={`${id}-password`}
              type={showPassword ? 'text' : 'password'}
              required
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              aria-invalid={!!error || undefined}
              aria-describedby={describedBy}
              className={`${inputClass} pr-12`}
            />
            <PasswordToggle shown={showPassword} onToggle={() => setShowPassword((v) => !v)} />
          </div>
        </div>
        {error && <p id={errorId} role="alert" className="m-0 text-sm text-[#b42335] dark:text-[#ff9aaa]">{error}</p>}
        <button type="submit" disabled={pending || !email.trim() || !password} className={primaryClass}>
          {pending && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
          Entrar
        </button>
        {online ? !configured && (
          <div className={`flex items-center gap-1.5 text-xs ${mutedText}`}>
            <Wifi className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>El primer inicio de sesión necesita internet.</span>
            <InfoTip
              label="Más información sobre el primer inicio"
              text={`Al entrar se descargan tu cuenta, la configuración de la organización, la empresa y su marca, las carpetas, los clientes, las propuestas, las cotizaciones con sus plantillas, firmas y sellos, el catálogo y las tarifas. No se sube nada de este equipo. Después SolarSim funciona sin conexión donde se pueda. Servidor: ${serverUrl.replace(/^https?:\/\//, '')}.`}
            />
          </div>
        ) : (
          <p role="alert" className="m-0 flex items-center gap-1.5 text-xs font-medium text-[#b42335] dark:text-[#ff9aaa]">
            <Wifi className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            {configured ? SIGN_IN_OFFLINE_TEXT : OFFLINE_FIRST_RUN_TEXT}
          </p>
        )}
      </form>
      <p className={`m-0 border-t border-[#e6eaef] pt-4 text-xs leading-relaxed dark:border-[#2c3138] ${mutedText}`}>{NO_ACCOUNT_TEXT}</p>
      <LocalBackupLink />
    </main>
  );
};

/**
 * Propuestas guardadas en este equipo sin cuenta (instalación anterior sin sesión): un enlace discreto para exportar una
 * copia `.json`. No las asigna a ninguna organización ni las borra; tras entrar se ofrece importarlas (`LocalImportDialog`).
 */
const LocalBackupLink: React.FC = () => {
  const count = useSimulationStore((s) => localWorkspaceBackup(s).projects.length);
  const exportCopy = () => downloadLocalBackup(useSimulationStore.getState());
  return <LocalBackupLinkView count={count} onExport={exportCopy} />;
};

export const LocalBackupLinkView: React.FC<{ count: number; onExport: () => void }> = ({ count, onExport }) => {
  if (!count) return null;
  return (
    <p data-testid="local-backup" className={`-mt-3 m-0 text-xs leading-relaxed ${mutedText}`}>
      {localBackupNotice(count)} ·{' '}
      <button type="button" onClick={onExport} className="inline-flex min-h-[44px] items-center rounded font-medium text-[#067451] underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#087b58] sm:min-h-0 dark:text-[#6be0b5]">
        Exportar copia (.json)
      </button>
    </p>
  );
};

/** Texto de estado de un paso a la derecha de la lista. */
const megabytes = (bytes: number) => (bytes / 1_000_000).toLocaleString('es-DO', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

/** «Descargando propuestas… 3,4 MB» (o «3,4 de 12,0 MB» con `Content-Length`) mientras llega la respuesta. */
export function bytesText(step: CriticalBootstrapStep, bytes: NonNullable<AccessBootstrapStepView['bytes']>): string {
  const amount = bytes.total ? `${megabytes(bytes.received)} de ${megabytes(bytes.total)}` : megabytes(bytes.received);
  return `Descargando ${BOOTSTRAP_STEP_LABELS[step].toLowerCase()}… ${amount} MB`;
}

export function stepStatusText(step: CriticalBootstrapStep, view: AccessBootstrapStepView): string {
  const progress = view.progress && view.progress.total > 0 ? `${view.progress.done} de ${view.progress.total}` : null;
  if (view.status === 'done') return view.detail && step !== 'projects' ? view.detail : 'Listo';
  if (view.status === 'running') return progress ?? (view.bytes ? bytesText(step, view.bytes) : 'Descargando…');
  if (view.status === 'error') return progress ? `Detenido en ${progress}` : 'No se completó';
  return 'En espera';
}

export function stepLabel(step: CriticalBootstrapStep, view: AccessBootstrapStepView): string {
  const total = view.progress?.total ?? (step === 'projects' && view.status === 'done' && view.detail ? Number(view.detail) : undefined);
  return step === 'projects' && total !== undefined && Number.isFinite(total) ? `${BOOTSTRAP_STEP_LABELS[step]} (${total})` : BOOTSTRAP_STEP_LABELS[step];
}

/** Lista de pasos y estado (presentación pura; la usan la puerta y las pruebas). */
export const BootstrapStepsView: React.FC<{
  run: AccessBootstrapRun;
  userName: string;
  roleLabel: string;
  online: boolean;
  web: boolean;
  isDark: boolean;
  staging: boolean;
  onRetry: () => void;
  onSignOut: () => void;
  onUpdate: () => void;
  focusOnMount?: boolean;
}> = ({ run, userName, roleLabel, web, isDark, staging, onRetry, onSignOut, onUpdate, focusOnMount = false }) => {
  const id = useId();
  const failure = run.failure;
  const failedLabel = failure && failure.step !== 'save' ? BOOTSTRAP_STEP_LABELS[failure.step] : null;
  const title = failure ? 'No se pudo terminar la configuración' : 'Preparando SolarSim';
  const failureTitle = !failure ? null
    : failure.reason === 'client_outdated' ? 'Actualiza SolarSim'
      : failure.reason === 'offline' ? OFFLINE_FIRST_RUN_TEXT
        : failure.reason === 'lock_lost' ? 'Otra pestaña tiene el control'
          : failedLabel ? `No se pudo descargar: ${failedLabel.toLowerCase()}` : 'No se pudo guardar en este equipo';
  // El foco vuelve al título cuando aparece un fallo y tras «Reintentar» (el fallo desaparece).
  const titleRef = useRef<HTMLHeadingElement>(null);
  useFocusOnChange(titleRef, failure ? `failed:${failure.step}:${failure.reason}` : 'running', focusOnMount);
  // Anuncio de cortesía: el paso en curso y su avance (sin los bytes, que cambian sin parar), o el final.
  const current = CRITICAL_BOOTSTRAP_STEPS.find((step) => run.steps[step].status === 'running');
  const currentView = current ? run.steps[current] : null;
  const announcement = failure
    ? `${title}. ${failureTitle}`
    : current && currentView
      ? `${BOOTSTRAP_STEP_LABELS[current]}: ${currentView.progress && currentView.progress.total > 0 ? `${currentView.progress.done} de ${currentView.progress.total}` : 'descargando'}`
      : CRITICAL_BOOTSTRAP_STEPS.every((step) => run.steps[step].status === 'done') ? 'Configuración completa.' : '';
  return (
    <section aria-labelledby={`${id}-title`} data-testid="access-gate" aria-busy={run.running || undefined} className={`${cardClass} flex flex-col gap-5 sm:max-w-[460px]`}>
      <Brand isDark={isDark} staging={staging} compact />
      <div className="flex flex-col gap-1.5">
        <h1 id={`${id}-title`} ref={titleRef} tabIndex={-1} className={titleClass}>{title}</h1>
        <p className={`m-0 text-sm leading-relaxed ${mutedText}`}>Sesión iniciada como {userName}{roleLabel ? ` (${roleLabel})` : ''}.</p>
      </div>
      <ol aria-label="Pasos de la primera configuración" className="m-0 flex list-none flex-col border-t border-[#eef1f4] p-0 dark:border-[#2c3138]">
        {CRITICAL_BOOTSTRAP_STEPS.map((step) => {
          const view = run.steps[step];
          const waiting = view.status === 'waiting';
          const running = view.status === 'running';
          const showBar = running && view.progress && view.progress.total > 0;
          const bytes = running && !showBar ? view.bytes : undefined;
          const bytesPct = bytes?.total ? Math.min(100, Math.round((bytes.received / bytes.total) * 100)) : null;
          return (
            <li key={step} data-step={step} data-status={view.status} className={`flex items-start gap-3 border-b border-[#eef1f4] py-2.5 last:border-b-0 dark:border-[#2c3138] ${waiting ? mutedText : ''}`}>
              <div className="flex min-w-0 flex-1 flex-col gap-2">
                <div className="flex items-center justify-between gap-3">
                  <span className={`text-sm ${running || view.status === 'error' ? 'font-semibold' : ''}`}>{stepLabel(step, view)}</span>
                  <span className={`shrink-0 text-[13px] tabular-nums ${view.status === 'error' ? 'text-[#b42335] dark:text-[#ff9aaa]' : mutedText}`}>
                    {running && !view.progress && !view.bytes && <Loader2 className="mr-1.5 inline h-3.5 w-3.5 animate-spin align-[-2px]" aria-hidden="true" />}
                    {stepStatusText(step, view)}
                  </span>
                </div>
                {showBar && (
                  <div role="progressbar" aria-label={`${BOOTSTRAP_STEP_LABELS[step]} descargadas`} aria-valuemin={0} aria-valuemax={view.progress!.total} aria-valuenow={view.progress!.done} className="h-1 overflow-hidden rounded-full bg-[#e6eaef] dark:bg-[#2c3138]">
                    <div className="h-full bg-[#087b58] transition-[width] duration-200 motion-reduce:transition-none dark:bg-[#6be0b5]" style={{ width: `${Math.round((view.progress!.done / view.progress!.total) * 100)}%` }} />
                  </div>
                )}
                {bytes && (
                  // Antes del recuento: por bytes con `Content-Length`; sin él, indeterminada con el acumulado.
                  <div role="progressbar" aria-label={`${BOOTSTRAP_STEP_LABELS[step]} descargadas`} aria-valuetext={bytesText(step, bytes)} {...(bytesPct !== null ? { 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': bytesPct } : {})} className="h-1 overflow-hidden rounded-full bg-[#e6eaef] dark:bg-[#2c3138]">
                    <div className={`h-full bg-[#087b58] dark:bg-[#6be0b5] ${bytesPct !== null ? 'transition-[width] duration-200 motion-reduce:transition-none' : 'w-full opacity-60 motion-safe:animate-pulse'}`} style={bytesPct !== null ? { width: `${bytesPct}%` } : undefined} />
                  </div>
                )}
              </div>
            </li>
          );
        })}
      </ol>
      {failure && (
        <div role="alert" className="flex flex-col gap-0.5 rounded-lg bg-[#fff0f0] px-4 py-3 text-[#ad2435] dark:bg-[#3a1d22] dark:text-[#ffb3bf]">
          <strong className="text-sm font-semibold">{failureTitle}</strong>
          {failure.reason === 'client_outdated' ? (
            <span className="text-[13px]">{web ? WEB_OUTDATED_TEXT : failure.message}</span>
          ) : failure.reason !== 'offline' ? (
            <span className="text-[13px]">{failure.message}</span>
          ) : null}
          {failure.reason !== 'client_outdated' && failure.reason !== 'lock_lost' && failedLabel && (
            <span className="text-[13px]">Lo descargado se conserva; al reintentar sigue desde {failedLabel}.</span>
          )}
        </div>
      )}
      <p role="status" aria-live="polite" className="sr-only">{announcement}</p>
      {failure ? (
        <div className="flex flex-wrap justify-end gap-3">
          <button type="button" onClick={onSignOut} className={secondaryClass}>Cerrar sesión</button>
          {failure.reason === 'client_outdated' ? (
            <button type="button" onClick={onUpdate} className={primarySmallClass}>
              <Download className="h-4 w-4" aria-hidden="true" />{web ? 'Recargar página' : 'Buscar actualización'}
            </button>
          ) : failure.reason === 'lock_lost' ? null : (
            <button type="button" onClick={onRetry} className={primarySmallClass}>
              <RotateCw className="h-4 w-4" aria-hidden="true" />Reintentar
            </button>
          )}
        </div>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <span className={`text-xs ${mutedText}`}>No cierres la app hasta terminar.</span>
          <button type="button" onClick={onSignOut} className={secondaryClass}>Cancelar y cerrar sesión</button>
        </div>
      )}
    </section>
  );
};

const BootstrapCard: React.FC<{ isDark: boolean; focusOnMount?: boolean }> = ({ isDark, focusOnMount = false }) => {
  const { run, user, runAccessBootstrap, requestSignOut, openUpdateModal, setUpdateInfo } = useSimulationStore(useShallow((s) => ({
    run: s.accessBootstrapRun,
    user: s.syncSettings.currentUser,
    runAccessBootstrap: s.runAccessBootstrap,
    requestSignOut: s.requestSignOut,
    openUpdateModal: s.openUpdateModal,
    setUpdateInfo: s.setUpdateInfo,
  })));
  const online = useOnline();
  const writer = useSyncExternalStore(subscribeWriterLock, getWriterLockStatus, getWriterLockStatus);
  const allowed = canRunBootstrapInTab(writer);
  const idle = !run || (!run.running && !run.failure);
  const failedOffline = run?.failure?.reason === 'offline';

  // Arranca (o reanuda) sola: al montar, al volver la conexión tras un fallo por estar sin internet y al recuperar el
  // cerrojo de escritura. Una pestaña bloqueada nunca descarga.
  useEffect(() => {
    if (allowed && (idle || (failedOffline && online))) void runAccessBootstrap();
  }, [allowed, idle, failedOffline, online, runAccessBootstrap]);

  const web = !isElectron();
  const onUpdate = () => {
    if (web) { window.location.reload(); return; }
    openUpdateModal();
    const updater = desktopUpdater();
    if (!updater) return;
    setUpdateInfo({ state: 'checking' });
    updater.checkForUpdates().then((result) => {
      if (!result.success) setUpdateInfo({ state: 'error', error: result.error || 'No se pudo buscar la actualización.' });
    }).catch((error: unknown) => setUpdateInfo({ state: 'error', error: error instanceof Error ? error.message : 'No se pudo buscar la actualización.' }));
  };
  const shown: AccessBootstrapRun = run ?? { scope: '', running: true, failure: null, steps: Object.fromEntries(CRITICAL_BOOTSTRAP_STEPS.map((step) => [step, { status: 'waiting' }])) as AccessBootstrapRun['steps'] };
  return (
    <BootstrapStepsView
      run={shown}
      userName={user?.name || user?.email || 'tu cuenta'}
      roleLabel={ROLE_LABEL[normalizeRole(user?.role) ?? ''] ?? ''}
      online={online}
      web={web}
      isDark={isDark}
      staging={getRuntimeConfig().environment === 'staging'}
      onRetry={() => void runAccessBootstrap()}
      onSignOut={requestSignOut}
      onUpdate={onUpdate}
      focusOnMount={focusOnMount}
    />
  );
};

/** Versión instalada y, en Electron, el estado del actualizador (la puerta no deja sin actualizar a nadie). */
export function updateLinkText(info: UpdateInfo): string {
  if (info.state === 'available') return info.version ? `Versión ${info.version} disponible` : 'Actualización disponible';
  if (info.state === 'downloading') return `Descargando actualización${typeof info.progressPct === 'number' ? ` · ${Math.round(info.progressPct)}%` : ''}`;
  if (info.state === 'downloaded' || info.state === 'installing') return 'Actualización lista para instalar';
  if (info.state === 'checking') return 'Buscando actualizaciones…';
  return 'Buscar actualizaciones';
}

const GateFooter: React.FC<{ electron: boolean }> = ({ electron }) => {
  const { updateInfo, openUpdateModal, setUpdateInfo } = useSimulationStore(useShallow((s) => ({ updateInfo: s.updateInfo, openUpdateModal: s.openUpdateModal, setUpdateInfo: s.setUpdateInfo })));
  const check = () => {
    openUpdateModal();
    const updater = desktopUpdater();
    if (!updater || !['idle', 'not-available', 'error'].includes(updateInfo.state)) return;
    setUpdateInfo({ state: 'checking' });
    updater.checkForUpdates().catch(() => setUpdateInfo({ state: 'error', error: 'No se pudo buscar la actualización.' }));
  };
  return (
    <footer className={`flex flex-wrap items-center justify-center gap-3 px-6 py-4 text-xs sm:justify-between ${mutedText}`}>
      <span>SolarSim Pro · versión {CLIENT_VERSION}</span>
      {electron && (
        <button type="button" onClick={check} className="inline-flex min-h-[44px] items-center gap-1.5 rounded sm:min-h-0 font-medium text-[#067451] hover:text-[#05593f] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#087b58] dark:text-[#6be0b5] dark:hover:text-[#93ecca]">
          <Download className="h-3.5 w-3.5" aria-hidden="true" />
          {updateLinkText(updateInfo)}
        </button>
      )}
    </footer>
  );
};
