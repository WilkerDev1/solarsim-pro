/**
 * Pegar archivos en el chat del asistente. Puro sobre el `DataTransfer` del evento de pegado:
 * - una captura o un archivo que el navegador ya entrega como `File` se adjunta tal cual;
 * - archivos copiados en el gestor de archivos (en Linux suelen llegar solo como rutas o `text/uri-list`) se piden al proceso
 *   principal de Electron (`clipboardFileReader()` de `src/platform/runtime.ts`), que lee el portapapeles por su cuenta.
 * Un texto normal se pega como texto.
 */
export function pastedFiles(data: DataTransfer | null): File[] {
  if (!data) return [];
  const fromItems = Array.from(data.items ?? []).filter((item) => item.kind === 'file').map((item) => item.getAsFile()).filter((f): f is File => !!f);
  return fromItems.length ? fromItems : Array.from(data.files ?? []);
}

const FILE_LINE = /^(file:\/\/\S+|\/\S.*|[A-Za-z]:\\.+)\.(pdf|png|jpe?g|webp)$/i;

export function pasteLooksLikeFilePaths(data: DataTransfer | null): boolean {
  if (!data) return false;
  const types = Array.from(data.types ?? []);
  if (types.includes('text/uri-list') || types.includes('x-special/gnome-copied-files')) return true;
  const lines = (data.getData('text/plain') || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  return lines.length > 0 && lines.every((line) => FILE_LINE.test(line));
}
