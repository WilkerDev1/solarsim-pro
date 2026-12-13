/**
 * Cerrar e instalar una actualización en Electron: se empaqueta el proceso principal REAL (`electron/main.ts`) y se ejecuta
 * con dobles de `electron` y `electron-updater` que respetan su orden de eventos:
 * `before-quit` → `will-prevent-unload` (puede cancelar) → `closed` → `will-quit`.
 */
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { UNLOAD_PROMPT } from '../../electron/window/unloadPrompt';
import { loadMcpConfig, mcpConfigPath, saveMcpConfig } from '../../electron/mcp/config';
import { mustFinish } from './support/mustFinish';

const finish = mustFinish('testElectronQuitLifecycle');
const root = fileURLToPath(new URL('../../', import.meta.url));
const tick = () => new Promise((resolve) => setTimeout(resolve, 20));
const freePort = () => new Promise<number>((resolve) => {
  const probe = net.createServer().listen(0, '127.0.0.1', () => { const { port } = probe.address() as net.AddressInfo; probe.close(() => resolve(port)); });
});
const listening = (port: number) => new Promise<boolean>((resolve) => {
  const socket = net.connect(port, '127.0.0.1');
  socket.on('connect', () => { socket.destroy(); resolve(true); }).on('error', () => resolve(false));
});
async function until(check: () => Promise<boolean>, message: string): Promise<void> {
  for (let i = 0; i < 100; i++) { if (await check()) return; await tick(); }
  assert.fail(message);
}

const bundle = (await build({
  entryPoints: [path.join(root, 'electron/main.ts')], bundle: true, write: false, platform: 'node', target: 'node22', format: 'cjs', logLevel: 'silent',
  external: ['electron', 'electron-updater'],
  // La descarga verificada (red y GPG) tiene su propia suite: aquí solo importa qué pasa después.
  plugins: [{ name: 'linux-package', setup: (b) => {
    b.onResolve({ filter: /linuxPackageUpdater$/ }, () => ({ path: 'linuxPackageUpdater', namespace: 'double' }));
    b.onLoad({ filter: /.*/, namespace: 'double' }, () => ({ contents: 'exports.installVerifiedLinuxPackage = async (...args) => globalThis.__installLinux(...args);', loader: 'js' }));
  } }],
})).outputFiles[0].text;

async function start(platform: 'win32' | 'linux') {
  const log: string[] = [];
  const userData = mkdtempSync(path.join(os.tmpdir(), 'solarsim-quit-'));
  const port = await freePort();
  const file = mcpConfigPath(userData);
  saveMcpConfig(file, { ...loadMcpConfig(file), enabled: true, port });

  const state = { /** La página tiene cambios sin guardar. */ dirty: true, /** Botón del diálogo nativo. */ choice: 0, asked: 0, installerReady: true, /** El instalador falla DESPUÉS de lanzarse (spawn asíncrono). */ failsLater: false, /** Descarga y contraseña de Polkit. */ installing: Promise.resolve() as Promise<void> };
  const windows: FakeWindow[] = [];
  class FakeWindow extends EventEmitter {
    static getAllWindows = () => windows;
    webContents = Object.assign(new EventEmitter(), { isDestroyed: () => false, send: (channel: string, payload: { state?: string }) => { if (channel === 'update-status') log.push(`status:${payload.state}`); } });
    constructor() { super(); windows.push(this); }
    loadFile() { return Promise.resolve(); }
    loadURL() { return Promise.resolve(); }
    isDestroyed() { return !windows.includes(this); }
    close(): boolean {
      if (state.dirty) {
        let allowed = false;
        this.webContents.emit('will-prevent-unload', { preventDefault: () => { allowed = true; } });
        if (!allowed) { log.push('cancelled'); return false; }
      }
      windows.splice(windows.indexOf(this), 1);
      log.push('closed');
      this.emit('closed');
      return true;
    }
  }
  const app = Object.assign(new EventEmitter(), {
    isPackaged: true, commandLine: { appendSwitch() {} }, requestSingleInstanceLock: () => true, whenReady: () => Promise.resolve(),
    getVersion: () => '1.0.0', getPath: () => userData, relaunch: () => { log.push('relaunch'); },
    quit: () => {
      log.push('before-quit');
      app.emit('before-quit', { preventDefault() {} });
      for (const window of [...windows]) if (!window.close()) return;
      log.push('will-quit');
      app.emit('will-quit', { preventDefault() {} });
    },
  });
  const handlers = new Map<string, (...args: unknown[]) => Promise<unknown>>();
  const nativeUpdater = new EventEmitter();
  const electron = {
    app, BrowserWindow: FakeWindow, autoUpdater: nativeUpdater,
    ipcMain: { handle: (channel: string, handler: never) => { handlers.set(channel, handler); }, on() {} },
    dialog: { showMessageBoxSync: (_window: unknown, options: unknown) => { assert.deepEqual(options, UNLOAD_PROMPT); state.asked++; log.push('native-dialog'); return state.choice; } },
    Menu: { buildFromTemplate: () => ({}), setApplicationMenu() {} }, shell: {}, clipboard: {}, nativeImage: {},
  };
  // Como BaseUpdater de electron-updater: lanza el instalador y DESPUÉS pide cerrar; si no puede, emite «error» y no cierra.
  const autoUpdater = Object.assign(new EventEmitter(), {
    quitAndInstall: (...args: unknown[]) => {
      if (!state.installerReady) { autoUpdater.emit('error', new Error('Sin instalador')); return; }
      if (state.failsLater) { setImmediate(() => autoUpdater.emit('error', new Error('Instalador ausente'))); return; }
      log.push(`installer:${args.join()}`);
      setImmediate(() => { nativeUpdater.emit('before-quit-for-update'); app.quit(); });
    },
  });
  (globalThis as { __installLinux?: unknown }).__installLinux = async () => { await state.installing; log.push('package-installed'); };

  const real = createRequire(import.meta.url);
  const platformBefore = Object.getOwnPropertyDescriptor(process, 'platform')!;
  const resources = Object.getOwnPropertyDescriptor(process, 'resourcesPath');
  Object.defineProperty(process, 'platform', { ...platformBefore, value: platform });
  Object.defineProperty(process, 'resourcesPath', { configurable: true, value: userData });
  const module = { exports: {} };
  new Function('require', 'module', 'exports', '__dirname', bundle)((id: string) => (id === 'electron' ? electron : id === 'electron-updater' ? { autoUpdater } : real(id)), module, module.exports, path.join(root, 'dist-electron'));
  await until(() => listening(port), 'el servidor MCP local arranca con la app');
  return {
    log, state, app, windows, mcpUp: () => listening(port),
    mcpDown: () => until(async () => !(await listening(port)), 'el servidor MCP local se detiene al salir'),
    invoke: (channel: string, ...args: unknown[]) => handlers.get(channel)!({}, ...args),
    dispose: () => {
      Object.defineProperty(process, 'platform', platformBefore);
      if (resources) Object.defineProperty(process, 'resourcesPath', resources); else delete (process as { resourcesPath?: string }).resourcesPath;
      rmSync(userData, { recursive: true, force: true });
    },
  };
}

// ── 1. Cancelar el cierre no deja nada a medias ──────────────────────────────────────────────────────────────────────────
{
  const main = await start('win32');
  main.app.quit();
  await tick();
  assert.deepEqual(main.log, ['before-quit', 'native-dialog', 'cancelled']);
  assert.equal(main.windows.length, 1, 'la ventana sigue abierta');
  assert.equal(await main.mcpUp(), true, 'cancelar el cierre deja encendido el servidor MCP local');
  // Cerrar la ventana y cancelar, igual; y al salir de verdad sí se detiene.
  main.windows[0].close();
  await tick();
  assert.equal(await main.mcpUp(), true);
  main.state.choice = 1;
  main.app.quit();
  assert.equal(main.state.asked, 3);
  assert.ok(main.log.includes('will-quit'));
  await main.mcpDown();
  main.dispose();
}

// ── 2. Windows: la pregunta la hizo la interfaz antes; el cierre para instalar no la repite ──────────────────────────────
{
  const main = await start('win32');
  // Sin instalador que lanzar, la app sigue: lo dice y conserva la pregunta de siempre al cerrar.
  main.state.installerReady = false;
  assert.deepEqual(await main.invoke('quit-and-install'), { success: false, error: 'Sin instalador' });
  main.app.quit();
  assert.equal(main.state.asked, 1, 'una instalación fallida no desactiva el aviso de cierre');
  // Si falla después de lanzarse, el IPC ya devolvió `success: true`: la interfaz se entera por el estado «error», que
  // llega al renderer y le devuelve el botón (UpdateModal → installerFailed; testLeaveGuardWiring), y la app sigue abierta.
  main.state.installerReady = true;
  main.state.failsLater = true;
  main.log.length = 0;
  assert.deepEqual(await main.invoke('quit-and-install'), { success: true });
  await tick();
  assert.deepEqual(main.log, ['status:error'], 'el error asíncrono del instalador llega a la interfaz');
  assert.equal(main.windows.length, 1, 'y la app sigue abierta');
  main.state.failsLater = false;
  main.log.length = 0;
  assert.deepEqual(await main.invoke('quit-and-install'), { success: true });
  await tick();
  assert.deepEqual(main.log.filter((entry) => !entry.startsWith('status')), ['installer:true,true', 'before-quit', 'closed', 'will-quit']);
  assert.equal(main.state.asked, 1, 'sin diálogo nativo con el instalador ya en marcha');
  await main.mcpDown();
  main.dispose();
}

// ── 3. Linux: `relaunch` queda registrado, así que el cierre tampoco puede cancelarse ────────────────────────────────────
if (process.arch === 'x64') {
  const main = await start('linux');
  // Hasta que el paquete está instalado la app sigue en uso: cerrarla con cambios pregunta, y cancelar la autorización no
  // deja desactivada la pregunta.
  for (const outcome of ['cancelada', 'instalada'] as const) {
    let settle!: () => void;
    main.state.installing = new Promise((resolve, reject) => { settle = outcome === 'instalada' ? resolve : () => reject(new Error('Autorización cancelada')); });
    const install = main.invoke('install-linux-package', 'deb', '1.0.1');
    await tick();
    const asked = main.state.asked;
    main.windows[0].close();
    assert.deepEqual([main.state.asked, main.windows.length], [asked + 1, 1], 'la X pregunta mientras se instala');
    if (outcome === 'cancelada') {
      settle();
      assert.equal((await install as { success: boolean }).success, false);
      main.windows[0].close();
      assert.equal(main.state.asked, asked + 2, 'y después de cancelar la autorización');
    } else {
      main.log.length = 0;
      main.state.asked = 0;
      settle();
      await install;
    }
  }
  await tick();
  assert.deepEqual(main.log.filter((entry) => !entry.startsWith('status')), ['package-installed', 'relaunch', 'before-quit', 'closed', 'will-quit']);
  assert.equal(main.state.asked, 0);
  await main.mcpDown();
  main.dispose();
}
finish();
