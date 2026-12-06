/**
 * Reglas de aislamiento del smoke del PDF en Electron (`electronPdfSmoke.ts`). Funciones puras, sin Electron:
 * las usan el lanzador, el harness (`electronPdfSmokeMain.cjs`) y `tests/electronPdfSmoke.test.ts`.
 */
'use strict';

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);

/** Solo `file:`, `data:`, `blob:`, devtools y loopback. Cualquier otra red se cancela y queda registrada. */
function isAllowedRequestUrl(rawUrl) {
  let url;
  try { url = new URL(rawUrl); } catch { return false; }
  if (['file:', 'data:', 'blob:', 'devtools:'].includes(url.protocol)) return true;
  if (['http:', 'https:', 'ws:', 'wss:'].includes(url.protocol)) return LOOPBACK.has(url.hostname);
  return false;
}

/**
 * Entorno del proceso Electron: sin Wayland, sin bus de sesión real (ni portales), con `XDG_RUNTIME_DIR` y HOME/XDG
 * dentro del directorio temporal. `DISPLAY` solo sobrevive con `useDisplay` (CI con `xvfb-run`): por defecto el
 * escritorio real nunca se toca.
 */
function isolatedEnv(base, root, { useDisplay = false } = {}) {
  const env = { ...base };
  for (const key of ['WAYLAND_DISPLAY', 'DBUS_SESSION_BUS_ADDRESS', 'ELECTRON_RUN_AS_NODE', 'XDG_SESSION_TYPE', 'ELECTRON_OZONE_PLATFORM_HINT'])
    delete env[key];
  if (!useDisplay) delete env.DISPLAY;
  Object.assign(env, {
    XDG_RUNTIME_DIR: `${root}/runtime`,
    XDG_CONFIG_HOME: `${root}/config`,
    XDG_CACHE_HOME: `${root}/cache`,
    XDG_DATA_HOME: `${root}/data`,
    HOME: `${root}/home`,
    DBUS_SESSION_BUS_ADDRESS: 'disabled:',
    GTK_USE_PORTAL: '0',
    QA_PDF_SMOKE: '1',
  });
  return env;
}

/** Banderas de Chromium: perfil temporal, sin sandbox (el binario del zip no es setuid) y headless sin pantalla real. */
function chromiumArgs(userDataDir, { useDisplay = false } = {}) {
  const args = [`--user-data-dir=${userDataDir}`, '--no-sandbox', '--disable-gpu', '--password-store=basic', '--disable-features=MediaRouter'];
  if (!useDisplay) args.push('--ozone-platform=headless');
  return args;
}

module.exports = { isAllowedRequestUrl, isolatedEnv, chromiumArgs };
