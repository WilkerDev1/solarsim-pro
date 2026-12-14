import { app, Menu, type MenuItemConstructorOptions } from 'electron';
import { getMainWindow } from '../window/windowManager';

type Role = NonNullable<MenuItemConstructorOptions['role']>;
const SEPARATOR: MenuItemConstructorOptions = { type: 'separator' };
/** Acción propia del sistema; sin rótulo lleva el nombre que le da Electron. */
const item = (role: Role, label?: string): MenuItemConstructorOptions => (label ? { role, label } : { role });

export function createApplicationMenu() {
  const isMac = process.platform === 'darwin';
  const template: MenuItemConstructorOptions[] = [
    ...(isMac ? [{ label: app.name, submenu: [item('about'), SEPARATOR, item('services'), SEPARATOR, item('hide'), item('hideOthers'), item('unhide'), SEPARATOR, item('quit')] }] : []),
    { label: 'Archivo', submenu: [isMac ? item('close') : item('quit', 'Salir')] },
    {
      label: 'Edición',
      submenu: [
        item('undo', 'Deshacer'), item('redo', 'Rehacer'), SEPARATOR,
        item('cut', 'Cortar'), item('copy', 'Copiar'), item('paste', 'Pegar'), item('selectAll', 'Seleccionar todo'),
      ],
    },
    {
      label: 'Ver',
      submenu: [
        item('reload', 'Recargar'), item('forceReload', 'Forzar recarga'),
        { label: 'Alternar Herramientas de Desarrollador', accelerator: isMac ? 'Alt+Command+I' : 'Ctrl+Shift+I', click: () => getMainWindow()?.webContents.toggleDevTools() },
        SEPARATOR, item('resetZoom', 'Restablecer zoom'), item('zoomIn', 'Acercar'), item('zoomOut', 'Alejar'),
        SEPARATOR, item('togglefullscreen', 'Pantalla completa'),
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}
