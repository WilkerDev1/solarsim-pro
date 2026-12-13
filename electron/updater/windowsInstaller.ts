// Reglas de actualización en Windows (instalador NSIS asistido, por usuario).
// Ver docs/MAINTENANCE_AND_UPDATES.md#windows-instalador-y-accesos-directos.

type Env = Record<string, string | undefined>;

/** La versión portátil (target `portable`) recibe `PORTABLE_EXECUTABLE_FILE` de su lanzador. */
export function isPortableWindowsBuild(platform: string, env: Env): boolean {
  return platform === 'win32' && Boolean(env.PORTABLE_EXECUTABLE_FILE);
}

/**
 * Solo una app instalada con NSIS se actualiza con electron-updater. La portátil no: instalaría el NSIS
 * aparte y dejaría dos copias con su propio acceso directo; se actualiza descargando la release.
 */
export function usesNsisAutoUpdate(platform: string, env: Env, isPackaged: boolean): boolean {
  return platform === 'win32' && isPackaged && !isPortableWindowsBuild(platform, env);
}

/**
 * Silenciosa (`/S`): sin el asistente, que en cada actualización preguntaba «para quién instalar» y con
 * «Para todos los usuarios» creaba una segunda instalación con otro acceso directo en el escritorio público.
 * Con `/S` el instalador conserva el ámbito y la carpeta registrados y reabre la app (`--force-run`).
 * electron-updater cierra la app (`before-quit-for-update`) después de lanzar el instalador, que espera un momento y
 * termina el proceso: ese cierre ya no se puede cancelar. Si no llega a lanzarlo, emite «error» y la app sigue abierta.
 */
export function installDownloadedWindowsUpdate(updater: WindowsUpdater): { success: boolean; error?: string } {
  let failure: Error | undefined;
  const onError = (error: Error) => { failure = error; };
  updater.on('error', onError);
  try {
    updater.quitAndInstall(true, true);
  } finally {
    updater.off('error', onError);
  }
  return failure ? { success: false, error: failure.message } : { success: true };
}

interface WindowsUpdater {
  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void;
  on(event: 'error', listener: (error: Error) => void): unknown;
  off(event: 'error', listener: (error: Error) => void): unknown;
}

const PRODUCT_FOLDER = 'SolarSim Pro';
const PRODUCT_EXE = 'SolarSim Pro.exe';

function windowsPathKey(file: string): string {
  return file.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
}

/**
 * Con dos copias (para todos los usuarios y por usuario), el instalador actualiza la copia por usuario.
 * Si la app que pide la actualización es la de Program Files, esa copia nunca cambiaría y su acceso
 * directo volvería a ofrecer la actualización cada vez: se explica cómo quedarse con una sola.
 */
export function duplicateWindowsInstallError(platform: string, execPath: string, env: Env, exists: (file: string) => boolean): string | null {
  if (platform !== 'win32' || !env.LOCALAPPDATA) return null;
  const machineRoots = [env.ProgramFiles, env.ProgramW6432, env['ProgramFiles(x86)']].filter((root): root is string => Boolean(root));
  const exe = windowsPathKey(execPath);
  if (!machineRoots.some(root => exe.startsWith(`${windowsPathKey(root)}\\`))) return null;
  const perUserExe = `${env.LOCALAPPDATA.replace(/[\\/]+$/, '')}\\Programs\\${PRODUCT_FOLDER}\\${PRODUCT_EXE}`;
  if (!exists(perUserExe)) return null;
  return 'SolarSim Pro está instalado dos veces en este equipo (para todos los usuarios y solo para tu usuario), por eso hay dos accesos directos. '
    + 'Esta copia es la de todos los usuarios: desinstálala desde Configuración → Aplicaciones (la entrada «SolarSim Pro» que pide permisos de administrador) '
    + 'y abre SolarSim desde el acceso directo que quede; esa copia se actualiza sola. Tus propuestas y datos no se borran.';
}
