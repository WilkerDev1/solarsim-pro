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
 * electron-updater cierra la app (`before-quit-for-update`) después de lanzar el instalador, que espera a que termine.
 */
export function installDownloadedWindowsUpdate(updater: { quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void }): void {
  updater.quitAndInstall(true, true);
}
