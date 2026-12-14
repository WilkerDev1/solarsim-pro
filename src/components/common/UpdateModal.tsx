import React, { useState, useEffect, useId, useLayoutEffect, useRef } from 'react';
import { ReleaseNotes, releaseNotesMarkdown } from '../../features/updates/releaseNotes';
import { useSimulationStore } from '../../store/useSimulationStore';
import { useShallow } from 'zustand/react/shallow';
import { installerFailed, leaveToInstall, useLeaveButton, WAITING_FOR_SAVE } from '../../features/shell/viewLeaveGuard';
import { openExternalUrl } from '../../utils/openExternalUrl';
import {
  X,
  RefreshCw,
  Download,
  CheckCircle2,
  AlertTriangle,
  Sparkles,
  ExternalLink,
  ArrowRight,
  Terminal,
  Copy,
  Check,
  Package,
  Zap,
} from 'lucide-react';
import { UpdateInfo, PlatformInfo } from '../../types';
import { getElectronBridge } from '../../platform/runtime';

export const UpdateModal: React.FC = () => {
  const { isUpdateModalOpen, closeUpdateModal, updateInfo, setUpdateInfo, sidebarTheme } = useSimulationStore(useShallow((s) => ({ isUpdateModalOpen: s.isUpdateModalOpen, closeUpdateModal: s.closeUpdateModal, updateInfo: s.updateInfo, setUpdateInfo: s.setUpdateInfo, sidebarTheme: s.sidebarTheme })));
  const isDark = sidebarTheme === 'dark';
  // Solo se monta en Electron (App.tsx); el puente pasa por src/platform/runtime.ts.
  const electronAPI = getElectronBridge();

  const { waiting: waitingForSave, press } = useLeaveButton();

  const [appVersion, setAppVersion] = useState('1.0.0');
  const [isChecking, setIsChecking] = useState(false);
  const [copiedCommand, setCopiedCommand] = useState(false);
  const [platformInfo, setPlatformInfo] = useState<PlatformInfo>({
    platform: 'linux',
    isAppImage: false,
    isArchLinux: true,
    isDebian: false,
  });

  useEffect(() => {
    // Get current version and platform if in Electron
    if (electronAPI) {
      if (typeof electronAPI.getAppVersion === 'function') {
        electronAPI.getAppVersion().then((ver) => {
          if (ver) setAppVersion(ver);
        });
      }
      if (typeof electronAPI.getPlatformInfo === 'function') {
        electronAPI.getPlatformInfo().then((info) => {
          if (info) setPlatformInfo(info);
        });
      }
    }

    // Subscribe to IPC update events
    if (electronAPI && typeof electronAPI.onUpdateStatus === 'function') {
      const unsubscribe = electronAPI.onUpdateStatus((info: UpdateInfo) => {
        if (info.state === 'error') installerFailed();
        setUpdateInfo(info);
        setIsChecking(info.state === 'checking');
      });
      return () => unsubscribe();
    }
  }, [setUpdateInfo]);

  // Diálogo nativo: en la capa superior queda por encima de los avisos fijos (versión mínima) y el fondo, inerte.
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useLayoutEffect(() => {
    const element = dialog.current;
    if (!isUpdateModalOpen || !element) return;
    const opener = document.activeElement as HTMLElement | null;
    if (!element.open) element.showModal?.();
    // React ya quitó el diálogo de la página al limpiar, y así el navegador no devuelve el foco por su cuenta.
    return () => { if (element.open) element.close(); opener?.focus?.(); };
  }, [isUpdateModalOpen]);

  if (!isUpdateModalOpen) return null;

  const targetVer = updateInfo.version || '2.0.0';
  // Vacías o mal formadas: se muestra el texto neutro.
  const notes = updateInfo.releaseNotes && releaseNotesMarkdown(updateInfo.releaseNotes) ? updateInfo.releaseNotes : '';
  const pacmanUrl = `https://github.com/WilkerDev1/solarsim-pro/releases/download/v${targetVer}/SolarSim-Pro-${targetVer}.pacman`;
  const debUrl = `https://github.com/WilkerDev1/solarsim-pro/releases/download/v${targetVer}/SolarSim-Pro-${targetVer}.deb`;
  const appImageUrl = `https://github.com/WilkerDev1/solarsim-pro/releases/download/v${targetVer}/SolarSim-Pro-${targetVer}.AppImage`;
  const pacmanTerminalCmd = `sudo pacman -U ${pacmanUrl}`;

  const handleCheckUpdates = async () => {
    setIsChecking(true);
    setUpdateInfo({ state: 'checking' });

    if (electronAPI && typeof electronAPI.checkForUpdates === 'function') {
      try {
        const res = await electronAPI.checkForUpdates();
        if (!res.success) {
          setUpdateInfo({
            state: 'error',
            error: res.error || 'No se pudo conectar con GitHub Releases.',
          });
        }
      } catch (err: any) {
        setUpdateInfo({
          state: 'error',
          error: err?.message || 'Error de conexión con el repositorio.',
        });
      } finally {
        setIsChecking(false);
      }
    } else {
      // Running in browser web mode
      setTimeout(() => {
        setIsChecking(false);
        setUpdateInfo({
          state: 'not-available',
          version: appVersion,
        });
      }, 1200);
    }
  };

  const handleDownload = async () => {
    if (electronAPI && typeof electronAPI.downloadUpdate === 'function') {
      setUpdateInfo({ ...updateInfo, state: 'downloading', progressPct: 0 });
      try {
        const result = await electronAPI.downloadUpdate();
        if (result && !result.success) setUpdateInfo({ ...updateInfo, state: 'error', error: result.error || 'No se pudo descargar la actualización.' });
      } catch (error) {
        setUpdateInfo({ ...updateInfo, state: 'error', error: error instanceof Error ? error.message : 'No se pudo descargar la actualización.' });
      }
    }
  };

  const handleInstallLinuxPackage = async (type: 'pacman' | 'deb') => {
    if (electronAPI && typeof electronAPI.installLinuxPackage === 'function') {
      await press((started) => leaveToInstall(() => electronAPI.installLinuxPackage(type, targetVer), started));
    }
  };

  const handleInstall = async () => {
    if (electronAPI && typeof electronAPI.quitAndInstall === 'function') {
      await press((started) => leaveToInstall(() => electronAPI.quitAndInstall(), started));
    }
  };

  const handleCopyTerminal = () => {
    navigator.clipboard.writeText(pacmanTerminalCmd);
    setCopiedCommand(true);
    setTimeout(() => setCopiedCommand(false), 2500);
  };

  const handleOpenUrl = (url: string) => {
    void openExternalUrl(url);
  };

  return (
    <dialog
      ref={dialog}
      aria-modal="true"
      aria-labelledby={titleId}
      onCancel={(event) => { event.preventDefault(); closeUpdateModal(); }}
      className="fixed inset-0 z-50 m-0 flex h-full max-h-none w-full max-w-none items-center justify-center border-0 p-4 bg-black/75 backdrop:bg-transparent backdrop-blur-xs animate-in fade-in duration-200"
    >
      <div
        className={`border rounded-2xl shadow-2xl w-full max-w-lg overflow-hidden flex flex-col scale-100 animate-in zoom-in-95 duration-200 transition-colors max-h-[90vh] bg-white border-slate-200 text-slate-900 dark:bg-[#18181f] dark:border-[#2e2e3a] dark:text-zinc-100`}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div
          className={`px-6 py-4 flex justify-between items-center shrink-0 border-b transition-colors ${
            isDark
              ? 'bg-gradient-to-r from-slate-950 via-[#1c1c24] to-[#18181f] border-[#2e2e3a] text-white'
              : 'bg-gradient-to-r from-slate-900 via-slate-800 to-emerald-950 text-white'
          }`}
        >
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-white/10 flex items-center justify-center border border-white/20">
              <RefreshCw className={`w-5 h-5 text-emerald-400 ${isChecking ? 'animate-spin' : ''}`} />
            </div>
            <div>
              <h3 id={titleId} className="font-bold text-base tracking-tight text-white">Actualizaciones de SolarSim Pro</h3>
              <p className={`text-xs text-slate-300 dark:text-zinc-400`}>
                Versión actual: <span className="font-mono text-emerald-400 font-bold">v{appVersion}</span>
                {platformInfo.isArchLinux && ' • Arch Linux'}
                {platformInfo.isDebian && ' • Debian / Ubuntu'}
              </p>
            </div>
          </div>
          <button
            onClick={closeUpdateModal}
            className="text-white/80 hover:text-white p-1 rounded-lg hover:bg-white/10 transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Content */}
        <div className="p-6 space-y-4 text-xs overflow-y-auto">
          {/* Checking view */}
          {updateInfo.state === 'checking' && (
            <div className="py-8 flex flex-col items-center justify-center text-center space-y-3">
              <RefreshCw className="w-10 h-10 text-emerald-500 animate-spin" />
              <div className="space-y-1">
                <p className={`font-bold text-sm text-slate-900 dark:text-white`}>
                  Buscando nuevas versiones...
                </p>
                <p className={`text-[11px] text-slate-500 dark:text-zinc-400`}>
                  Consultando repositorio GitHub:{' '}
                  <span className={`font-mono font-semibold text-slate-700 dark:text-zinc-200`}>
                    WilkerDev1/solarsim-pro
                  </span>
                </p>
              </div>
            </div>
          )}

          {/* Update Available */}
          {updateInfo.state === 'available' && (
            <div className="space-y-4">
              <div
                className={`border rounded-xl p-4 flex items-start gap-3 bg-emerald-50 border-emerald-200 text-emerald-950 dark:bg-emerald-950/40 dark:border-emerald-700/60 dark:text-emerald-200`}
              >
                <Sparkles className="w-5 h-5 text-emerald-400 shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <h4 className="font-extrabold text-sm">¡Nueva versión disponible: v{targetVer}!</h4>
                  {!notes && <p className="opacity-85 text-[11px]">Hay una versión nueva de SolarSim Pro.</p>}
                </div>
              </div>

              {/* Release Notes */}
              {notes && (
                <div
                  className={`border rounded-xl p-3 max-h-56 overflow-y-auto space-y-1.5 bg-slate-50 border-slate-200 text-slate-700 dark:bg-[#141418] dark:border-[#2a2a36] dark:text-zinc-300`}
                >
                  <span className={`font-bold text-[10px] uppercase text-slate-500 dark:text-zinc-400`}>
                    Novedades de la versión:
                  </span>
                  <ReleaseNotes notes={notes} version={targetVer} />
                </div>
              )}

              {/* Action for Windows / AppImage vs Native Arch / Debian */}
              {platformInfo.isAppImage || platformInfo.isPortable ? (
                <div className="space-y-3">
                  <p className="text-xs leading-relaxed">{platformInfo.isPortable
                    ? 'La versión portátil no se actualiza sola. Descarga la nueva versión de la release oficial y sustituye el archivo; tus datos se conservan.'
                    : 'Descarga el AppImage de la release oficial y comprueba su firma antes de reemplazar tu aplicación.'}</p>
                  <button onClick={() => handleOpenUrl(`https://github.com/WilkerDev1/solarsim-pro/releases/tag/v${targetVer}`)} className="w-full rounded-lg bg-emerald-700 px-4 py-3 text-sm font-medium text-white hover:bg-emerald-800">Abrir descarga oficial</button>
                </div>
              ) : platformInfo.platform === 'win32' ? (
                <button
                  onClick={handleDownload}
                  className="w-full bg-emerald-600 hover:bg-emerald-500 text-white font-bold py-3 rounded-xl transition-all shadow-md flex items-center justify-center gap-2 cursor-pointer text-xs active:scale-95"
                >
                  <Download className="w-4 h-4" />
                  <span>Descargar e Instalar Actualización Automática</span>
                </button>
              ) : platformInfo.isArchLinux ? (
                <div className="space-y-3">
                  {/* 1-Click Native Pacman Install */}
                  <button
                    onClick={() => handleInstallLinuxPackage('pacman')}
                    aria-busy={waitingForSave}
                    className="w-full bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white font-bold py-3 px-4 rounded-xl transition-all shadow-md flex items-center justify-center gap-2 cursor-pointer text-xs active:scale-95"
                  >
                    <Zap className="w-4 h-4 text-amber-300 fill-amber-300" />
                    <span aria-live="polite">{waitingForSave ? WAITING_FOR_SAVE : 'Actualizar con 1 Clic en Arch Linux (.pacman)'}</span>
                  </button>

                  {/* Terminal Command Quick Copy */}
                  <div className={`p-3 rounded-xl border space-y-1.5 bg-slate-100 border-slate-200 dark:bg-[#121217] dark:border-[#2c2c38]`}>
                    <div className="flex justify-between items-center">
                      <span className={`text-[10px] font-bold uppercase flex items-center gap-1.5 text-slate-600 dark:text-zinc-400`}>
                        <Terminal className="w-3.5 h-3.5 text-emerald-400" /> O ejecutar en Terminal (Pacman):
                      </span>
                      <button
                        onClick={handleCopyTerminal}
                        className={`text-[10px] font-bold px-2 py-0.5 rounded-md flex items-center gap-1 cursor-pointer transition-colors ${
                          copiedCommand
                            ? 'bg-emerald-500 text-white'
                            : isDark
                            ? 'bg-[#282834] text-zinc-200 hover:bg-[#343444]'
                            : 'bg-white text-slate-700 border border-slate-300 hover:bg-slate-50'
                        }`}
                      >
                        {copiedCommand ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                        {copiedCommand ? '¡Copiado!' : 'Copiar'}
                      </button>
                    </div>
                    <pre className="text-[10px] font-mono p-2 rounded-lg bg-black/40 text-emerald-400 overflow-x-auto select-all">
                      {pacmanTerminalCmd}
                    </pre>
                  </div>

                  {/* Direct Download Options */}
                  <div className="grid grid-cols-2 gap-2 pt-1">
                    <button
                      onClick={() => handleOpenUrl(pacmanUrl)}
                      className={`p-2 rounded-lg border text-[11px] font-semibold flex items-center justify-center gap-1.5 transition-colors cursor-pointer border-slate-300 bg-white hover:bg-slate-50 text-slate-800 dark:border-[#343446] dark:bg-[#1a1a24] dark:hover:bg-[#242432] dark:text-zinc-200`}
                    >
                      <Package className="w-3.5 h-3.5 text-cyan-400" />
                      <span>Descargar .pacman</span>
                    </button>
                    <button
                      onClick={() => handleOpenUrl(appImageUrl)}
                      className={`p-2 rounded-lg border text-[11px] font-semibold flex items-center justify-center gap-1.5 transition-colors cursor-pointer border-slate-300 bg-white hover:bg-slate-50 text-slate-800 dark:border-[#343446] dark:bg-[#1a1a24] dark:hover:bg-[#242432] dark:text-zinc-200`}
                    >
                      <Download className="w-3.5 h-3.5 text-emerald-400" />
                      <span>Descargar AppImage</span>
                    </button>
                  </div>
                </div>
              ) : (
                <div className="space-y-3">
                  {/* Debian / Ubuntu */}
                  <button
                    onClick={() => handleInstallLinuxPackage('deb')}
                    aria-busy={waitingForSave}
                    className="w-full bg-emerald-600 hover:bg-emerald-500 text-white font-bold py-3 px-4 rounded-xl transition-all shadow-md flex items-center justify-center gap-2 cursor-pointer text-xs active:scale-95"
                  >
                    <Zap className="w-4 h-4 text-amber-300 fill-amber-300" />
                    <span aria-live="polite">{waitingForSave ? WAITING_FOR_SAVE : 'Actualizar con 1 Clic (.deb)'}</span>
                  </button>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      onClick={() => handleOpenUrl(debUrl)}
                      className={`p-2 rounded-lg border text-[11px] font-semibold flex items-center justify-center gap-1.5 transition-colors cursor-pointer border-slate-300 bg-white hover:bg-slate-50 text-slate-800 dark:border-[#343446] dark:bg-[#1a1a24] dark:hover:bg-[#242432] dark:text-zinc-200`}
                    >
                      <Package className="w-3.5 h-3.5 text-cyan-400" />
                      <span>Descargar .deb</span>
                    </button>
                    <button
                      onClick={() => handleOpenUrl(appImageUrl)}
                      className={`p-2 rounded-lg border text-[11px] font-semibold flex items-center justify-center gap-1.5 transition-colors cursor-pointer border-slate-300 bg-white hover:bg-slate-50 text-slate-800 dark:border-[#343446] dark:bg-[#1a1a24] dark:hover:bg-[#242432] dark:text-zinc-200`}
                    >
                      <Download className="w-3.5 h-3.5 text-emerald-400" />
                      <span>Descargar AppImage</span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Downloading view */}
          {updateInfo.state === 'downloading' && (
            <div className="py-6 space-y-4 text-center">
              <div className="space-y-1">
                <p className={`font-bold text-sm text-slate-900 dark:text-white`}>
                  Descargando actualización...
                </p>
                <p className={`text-xs text-slate-500 dark:text-zinc-400`}>
                  Descargando el paquete nativo para tu sistema operativo desde GitHub.
                </p>
              </div>

              <div
                className={`w-full rounded-full h-3 overflow-hidden border bg-slate-100 border-slate-200 dark:bg-[#242430] dark:border-[#383848]`}
              >
                <div
                  className="bg-emerald-500 h-full transition-all duration-300 rounded-full"
                  style={{ width: `${updateInfo.progressPct || 10}%` }}
                />
              </div>

              <div className={`flex justify-between text-[11px] font-mono font-semibold px-1 text-slate-500 dark:text-zinc-400`}>
                <span>{updateInfo.progressPct || 0}% completado</span>
                {updateInfo.totalBytes && (
                  <span>
                    {Math.round((updateInfo.transferredBytes || 0) / 1024 / 1024)} MB /{' '}
                    {Math.round(updateInfo.totalBytes / 1024 / 1024)} MB
                  </span>
                )}
              </div>
            </div>
          )}

          {/* Installing view */}
          {updateInfo.state === 'installing' && (
            <div className="py-8 flex flex-col items-center justify-center text-center space-y-3">
              <RefreshCw className="w-10 h-10 text-emerald-400 animate-spin" />
              <div className="space-y-1.5">
                <p className={`font-bold text-sm text-slate-900 dark:text-white`}>
                  Instalando paquete en el sistema...
                </p>
                <p className={`text-[11px] max-w-xs mx-auto text-slate-600 dark:text-zinc-400`}>
                  Ingresa tu contraseña de administrador en la ventana de autorización del sistema (Polkit) si es solicitada.
                </p>
              </div>
            </div>
          )}

          {/* Downloaded view (for Windows / AppImage) */}
          {updateInfo.state === 'downloaded' && (
            <div className="space-y-4 text-center py-4">
              <div
                className={`w-12 h-12 rounded-full flex items-center justify-center mx-auto ${
                  isDark ? 'bg-emerald-950/80 text-emerald-400 border border-emerald-800' : 'bg-emerald-100 text-emerald-700'
                }`}
              >
                <CheckCircle2 className="w-7 h-7" />
              </div>
              <div className="space-y-1">
                <h4 className={`font-extrabold text-base text-slate-900 dark:text-white`}>
                  ¡Descarga Completa!
                </h4>
                <p className={`text-xs text-slate-600 dark:text-zinc-400`}>
                  La nueva versión de SolarSim Pro está lista para ser instalada.
                </p>
              </div>

              <button
                onClick={handleInstall}
                aria-busy={waitingForSave}
                className="w-full bg-emerald-600 hover:bg-emerald-500 text-white font-bold py-3 rounded-xl transition-all shadow-md flex items-center justify-center gap-2 cursor-pointer text-xs active:scale-95"
              >
                <span aria-live="polite">{waitingForSave ? WAITING_FOR_SAVE : 'Reiniciar e Instalar Ahora'}</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            </div>
          )}

          {/* Not Available view */}
          {updateInfo.state === 'not-available' && (
            <div className="space-y-4 text-center py-4">
              <div
                className={`w-12 h-12 rounded-full flex items-center justify-center mx-auto border bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-400 dark:border-emerald-800/80`}
              >
                <CheckCircle2 className="w-7 h-7" />
              </div>
              <div className="space-y-1">
                <h4 className={`font-extrabold text-sm text-slate-900 dark:text-white`}>
                  ¡Tu aplicación está al día!
                </h4>
                <p className={`text-xs text-slate-500 dark:text-zinc-400`}>
                  Tienes instalada la última versión disponible (v{appVersion}).
                </p>
              </div>
            </div>
          )}

          {/* Error view */}
          {updateInfo.state === 'error' && (
            <div className="space-y-4">
              <div
                className={`border rounded-xl p-4 flex items-start gap-3 bg-amber-50 border-amber-200 text-amber-900 dark:bg-amber-950/40 dark:border-amber-800/60 dark:text-amber-200`}
              >
                <AlertTriangle className="w-5 h-5 text-amber-500 shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <h4 className="font-bold text-xs">Aviso de Actualización</h4>
                  <p className="text-[11px] opacity-90">
                    {updateInfo.error || 'No se pudieron verificar nuevas versiones en este momento.'}
                  </p>
                </div>
              </div>
            </div>
          )}

          {/* GitHub Source info */}
          <div
            className={`border rounded-xl p-3 flex justify-between items-center transition-colors bg-slate-50 border-slate-200 dark:bg-[#141418] dark:border-[#2a2a36]`}
          >
            <div className="space-y-0.5">
              <span className={`text-[10px] uppercase font-bold text-slate-400 dark:text-zinc-500`}>
                Fuente de Actualizaciones
              </span>
              <p className={`font-mono text-[11px] font-bold text-slate-800 dark:text-zinc-200`}>
                github.com/WilkerDev1/solarsim-pro
              </p>
            </div>
            <button
              onClick={() => handleOpenUrl('https://github.com/WilkerDev1/solarsim-pro/releases')}
              className="text-emerald-500 hover:text-emerald-400 font-bold text-xs flex items-center gap-1 hover:underline cursor-pointer"
            >
              <span>Ver Releases</span>
              <ExternalLink className="w-3 h-3" />
            </button>
          </div>

          {/* Actions */}
          <div className={`pt-2 flex justify-between items-center border-t border-slate-200 dark:border-[#2e2e3a]`}>
            <button
              onClick={closeUpdateModal}
              className={`px-4 py-2 rounded-lg border font-semibold text-xs transition-colors cursor-pointer border-slate-300 text-slate-700 hover:bg-slate-100 dark:border-[#383848] dark:text-zinc-300 dark:hover:bg-[#242430]`}
            >
              Cerrar
            </button>
            <button
              onClick={handleCheckUpdates}
              disabled={isChecking}
              className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs transition-all flex items-center gap-1.5 cursor-pointer shadow-xs disabled:opacity-50 active:scale-95"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isChecking ? 'animate-spin' : ''}`} />
              <span>{isChecking ? 'Buscando...' : 'Buscar Actualizaciones'}</span>
            </button>
          </div>
        </div>
      </div>
    </dialog>
  );
};
