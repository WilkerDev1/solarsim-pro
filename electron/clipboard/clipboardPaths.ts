/**
 * Rutas de los archivos copiados en el gestor de archivos (Archivos, Dolphin, Explorador, Finder), a partir de los formatos
 * del portapapeles de cada sistema. Puro: sin Electron ni disco, para poder probarlo. Lo usa `clipboardFiles.ts`, que lee el
 * portapapeles en el proceso principal: el renderer nunca manda rutas, solo pide «los archivos que hay copiados».
 */
export const CLIPBOARD_FILE_EXTENSIONS: ReadonlySet<string> = new Set(['.pdf', '.png', '.jpg', '.jpeg', '.webp']);

export interface ClipboardFormats {
  /** `text/uri-list` (GNOME, KDE y otros). */
  uriList?: string;
  /** `x-special/gnome-copied-files`: «copy» o «cut» y luego una URI por línea. */
  gnome?: string;
  /** Windows `FileNameW`: ruta en UTF-16, terminada en NUL. */
  windowsFileNameW?: string;
  /** macOS `public.file-url`. */
  macFileUrl?: string;
  /** Texto plano: solo cuenta si TODAS sus líneas son rutas absolutas o URI file:// de archivos admitidos. */
  plainText?: string;
}

const extensionOf = (path: string) => {
  const dot = path.lastIndexOf('.');
  return dot < 0 ? '' : path.slice(dot).toLowerCase();
};
const allowed = (path: string) => CLIPBOARD_FILE_EXTENSIONS.has(extensionOf(path));

function fromFileUri(uri: string): string | null {
  if (!/^file:\/\//i.test(uri)) return null;
  try {
    const url = new URL(uri);
    const path = decodeURIComponent(url.pathname);
    // file:///C:/… en Windows.
    return /^\/[A-Za-z]:\//.test(path) ? path.slice(1).replace(/\//g, '\\') : path;
  } catch {
    return null;
  }
}

const lines = (text: string | undefined) => (text ?? '').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
const isAbsolutePath = (line: string) => line.startsWith('/') || /^[A-Za-z]:\\/.test(line);

export function parseClipboardFilePaths(formats: ClipboardFormats): string[] {
  const uris = [...lines(formats.uriList), ...lines(formats.gnome).filter((l) => l !== 'copy' && l !== 'cut'), ...lines(formats.macFileUrl)];
  let paths = uris.map(fromFileUri).filter((p): p is string => !!p);
  if (!paths.length && formats.windowsFileNameW) paths = formats.windowsFileNameW.split('\0').map((p) => p.trim()).filter(Boolean);
  if (!paths.length && formats.plainText) {
    const text = lines(formats.plainText);
    const candidates = text.map((l) => fromFileUri(l) ?? (isAbsolutePath(l) ? l : null));
    if (text.length && candidates.every((c) => c !== null)) paths = candidates as string[];
  }
  return [...new Set(paths)].filter(allowed);
}
