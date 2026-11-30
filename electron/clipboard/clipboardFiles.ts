/**
 * «Pegar» archivos copiados en el gestor de archivos dentro del chat del asistente. Chromium no entrega esos archivos al
 * renderer en todos los sistemas (en Linux solo llega la ruta como texto), así que el proceso principal lee el portapapeles
 * y devuelve el contenido de los PDF e imágenes que hay copiados. El renderer no manda rutas: no puede pedir otro archivo.
 * Límites como los del chat: 3 archivos, 8 MB cada uno, solo PDF e imágenes.
 */
import { clipboard, ipcMain } from 'electron';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { parseClipboardFilePaths } from './clipboardPaths';

const MAX_FILES = 3;
const MAX_BYTES = 8 * 1024 * 1024;

export interface ClipboardFilePayload { name: string; bytes: Uint8Array }

/**
 * Electron 44 expone un portapapeles asíncrono al estilo W3C (`read()` → `ClipboardItem` con `types` y `getType`). Los formatos
 * crudos del sistema (los archivos copiados en GNOME, Windows o macOS) se piden con el formato especial
 * `electron application/osclipboard;format="…"`. Cada lectura falla en silencio: un formato que no está no es un error.
 */
const osFormat = (format: string) => `electron application/osclipboard;format="${format}"`;

async function readType(type: string, encoding: 'utf8' | 'utf16le' = 'utf8'): Promise<string> {
  try {
    for (const item of await clipboard.read()) {
      try {
        const blob = await item.getType(type);
        if (!(blob instanceof Blob)) continue;
        const buffer = Buffer.from(await blob.arrayBuffer());
        return encoding === 'utf16le' ? buffer.toString('utf16le') : buffer.toString('utf8');
      } catch {
        // Este elemento no trae ese formato.
      }
    }
  } catch {
    // Portapapeles no disponible.
  }
  return '';
}

async function readFormats() {
  const plain = await clipboard.readText().catch(() => '');
  return {
    uriList: (await readType('text/uri-list')) || (await readType(osFormat('text/uri-list'))),
    gnome: await readType(osFormat('x-special/gnome-copied-files')),
    windowsFileNameW: process.platform === 'win32' ? await readType(osFormat('FileNameW'), 'utf16le') : '',
    macFileUrl: process.platform === 'darwin' ? await readType(osFormat('public.file-url')) : '',
    plainText: plain,
  };
}

export async function readClipboardFiles(): Promise<ClipboardFilePayload[]> {
  const out: ClipboardFilePayload[] = [];
  for (const filePath of parseClipboardFilePaths(await readFormats()).slice(0, MAX_FILES)) {
    try {
      const stat = await fs.stat(filePath);
      if (!stat.isFile() || stat.size > MAX_BYTES) continue;
      out.push({ name: path.basename(filePath), bytes: new Uint8Array(await fs.readFile(filePath)) });
    } catch {
      // Ruta que ya no existe o sin permiso: se omite.
    }
  }
  return out;
}

export function registerClipboardIpc(): void {
  ipcMain.handle('clipboard:read-files', () => readClipboardFiles());
}
