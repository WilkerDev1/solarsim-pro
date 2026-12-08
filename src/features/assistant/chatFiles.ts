// Files dropped in the assistant chat. Kept in memory only (never persisted) so tools can reference them by id.

export interface ChatFile {
  id: string;
  name: string;
  mimeType: 'application/pdf' | 'image/png' | 'image/jpeg' | 'image/webp';
  size: number;
  bytes: ArrayBuffer;
}

export const CHAT_FILE_LIMITS = { maxFiles: 8, maxBytes: 8 * 1024 * 1024 } as const;
const files = new Map<string, ChatFile>();
let sequence = 0;

/** Validates by magic bytes, not by the extension or the browser-reported type. */
export function detectChatFileType(bytes: ArrayBuffer): ChatFile['mimeType'] | undefined {
  const b = new Uint8Array(bytes.slice(0, 12));
  if (b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46) return 'application/pdf';
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'image/webp';
  return undefined;
}

export function registerChatFile(name: string, bytes: ArrayBuffer): ChatFile {
  if (bytes.byteLength > CHAT_FILE_LIMITS.maxBytes) throw new Error(`${name} supera 8 MB.`);
  const mimeType = detectChatFileType(bytes);
  if (!mimeType) throw new Error(`${name}: solo se admiten PDF, PNG, JPEG o WebP.`);
  // Id corto y legible: el modelo lo copia en sus llamadas, y un UUID largo se copia mal (un carácter cambiado y «no disponible»).
  const file: ChatFile = { id: `file-${++sequence}`, name: name.slice(0, 200), mimeType, size: bytes.byteLength, bytes };
  files.set(file.id, file);
  return file;
}

export const getChatFile = (id: string) => files.get(id);

/** Un archivo del chat por su id o, si el modelo pasó el nombre, por su nombre (solo si no hay dos con el mismo). */
export function resolveChatFile(ref: string): ChatFile | undefined {
  const key = String(ref ?? '').trim();
  const byId = files.get(key);
  if (byId) return byId;
  const named = [...files.values()].filter((f) => f.name === key || f.name.toLowerCase() === key.toLowerCase());
  return named.length === 1 ? named[0] : undefined;
}

/** Error de un archivo que no está: dice qué archivos hay en el chat y con qué id, para corregir la llamada. */
export function missingChatFileMessage(ref: string): string {
  const list = [...files.values()].map((f) => `«${f.name}» (id ${f.id})`);
  return list.length
    ? `No hay un archivo «${String(ref ?? '').slice(0, 80)}» en el chat. Archivos disponibles: ${list.join(', ')}.`
    : 'No hay archivos adjuntos en el chat: pide que lo adjunten de nuevo.';
}
export const forgetChatFiles = (ids?: string[]) => (ids ? ids.forEach((id) => files.delete(id)) : files.clear());

export function toBase64(bytes: ArrayBuffer): string {
  const view = new Uint8Array(bytes);
  let binary = '';
  for (let i = 0; i < view.length; i += 0x8000) binary += String.fromCharCode(...view.subarray(i, i + 0x8000));
  return btoa(binary);
}
