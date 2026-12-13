import { app, BrowserWindow } from 'electron';
import {
  setupLinuxEnvironment,
  createMainWindow,
  getMainWindow,
  registerWindowIpcHandlers,
} from './window/windowManager';
import { createApplicationMenu } from './menu/appMenu';
import { registerAutoUpdater } from './updater/autoUpdaterHandler';
import { registerClipboardIpc } from './clipboard/clipboardFiles';
import { createMcpController, registerMcpIpc, watchMcpWindow } from './mcp/ipc';
import { runMcpStdio } from './mcp/stdioMain';

// Modo proxy para clientes solo-stdio (Claude Desktop): decide antes de crear ventanas o tomar el bloqueo de instancia.
const stdioMode = process.argv.includes('--mcp-stdio');

// 1. Una sola instancia: el servidor MCP local escucha en un puerto fijo y los datos viven en un único perfil.
if (stdioMode) {
  runMcpStdio();
} else if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    const window = getMainWindow();
    if (!window) return;
    if (window.isMinimized()) window.restore();
    window.focus();
  });

  // 2. Configurar flags de sistema operativo y entorno Linux/Wayland
  setupLinuxEnvironment();

  // 3. Registrar Handlers IPC
  registerWindowIpcHandlers();
  registerAutoUpdater();
  registerClipboardIpc();

  // 4. Ciclo de vida de la aplicación Electron
  app.whenReady().then(async () => {
    const mcp = createMcpController(getMainWindow);
    registerMcpIpc(mcp, getMainWindow);
    // `will-quit`, no `before-quit`: este último se emite antes de que la ventana pueda cancelar el cierre (cambios sin guardar).
    app.on('will-quit', () => void mcp.shutdown());
    const openWindow = () => watchMcpWindow(mcp, createMainWindow());

    createApplicationMenu();
    openWindow();
    await mcp.init();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        openWindow();
      }
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });
}
