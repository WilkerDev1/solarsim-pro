// Files dropped in the assistant chat. Kept in memory only (never persisted) so tools can reference them by id.

export interface ChatFile {
  id: string;
  name: string;
  mimeType: 'application/pdf' | 'image/png' | 'image/jpeg' | 'image/webp';
  size: number;
  /** El archivo original: lo que se anexa y lo que leen las subllamadas (factura, escáner). */
  bytes: ArrayBuffer;
  /** Copia reducida de una imagen, solo para enviarla en línea al modelo principal (`imageForModel.ts`). */
  modelBytes?: ArrayBuffer;
  modelMimeType?: 'image/jpeg';
}

/** Un archivo de la conversación, sin su contenido. `available: false` si sus bytes ya se soltaron. */
export interface ChatFileInfo { id: string; name: string; type: ChatFile['mimeType']; size: number; available: boolean; }

export const CHAT_FILE_LIMITS = { maxFiles: 8, maxBytes: 8 * 1024 * 1024 } as const;
/** Memoria de adjuntos por conversación, originales más copias reducidas (`releaseOldChatFiles`). */
export const CHAT_FILES_MEMORY_LIMIT = 96 * 1024 * 1024;

/**
 * Sin `file`, los bytes se soltaron por el tope de memoria: el id y el nombre se conservan para decirlo. `unsent`: sigue en el
 * compositor o en la cola; para las herramientas del modelo todavía no existe (`markChatFilesSent`).
 */
interface ChatFileEntry extends Omit<ChatFileInfo, 'available'> { file?: ChatFile; unsent?: boolean }
// En orden de llegada.
const files = new Map<string, ChatFileEntry>();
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

export function registerChatFile(name: string, bytes: ArrayBuffer, modelCopy?: { bytes: ArrayBuffer; mimeType: 'image/jpeg' }, options: { unsent?: boolean } = {}): ChatFile {
  if (bytes.byteLength > CHAT_FILE_LIMITS.maxBytes) throw new Error(`${name} supera 8 MB.`);
  const mimeType = detectChatFileType(bytes);
  if (!mimeType) throw new Error(`${name}: solo se admiten PDF, PNG, JPEG o WebP.`);
  // Id corto y legible: el modelo lo copia en sus llamadas, y un UUID largo se copia mal (un carácter cambiado y «no disponible»).
  const file: ChatFile = { id: `file-${++sequence}`, name: name.slice(0, 200), mimeType, size: bytes.byteLength, bytes, ...(modelCopy ? { modelBytes: modelCopy.bytes, modelMimeType: modelCopy.mimeType } : {}) };
  files.set(file.id, { id: file.id, name: file.name, type: file.mimeType, size: file.size, file, ...(options.unsent ? { unsent: true } : {}) });
  return file;
}

/**
 * Marca archivos como enviados en un mensaje (o, con `sent` en falso, devueltos al compositor). Solo los enviados existen para
 * las herramientas del modelo: los ids son correlativos y se adivinan, y un archivo que el usuario aún no mandó no puede salir
 * hacia el proveedor ni anexarse.
 */
export function markChatFilesSent(ids: readonly string[], sent = true): void {
  for (const id of ids) {
    const entry = files.get(id);
    if (entry) entry.unsent = !sent;
  }
}

/** Lo que viaja en línea al modelo principal: la copia reducida si la hay; si no, el original. */
export const modelContent = (file: ChatFile): { bytes: ArrayBuffer; mimeType: string } =>
  (file.modelBytes ? { bytes: file.modelBytes, mimeType: file.modelMimeType ?? file.mimeType } : { bytes: file.bytes, mimeType: file.mimeType });

export const getChatFile = (id: string) => files.get(id)?.file;

/** Los archivos registrados en la conversación, en orden de llegada (también los del compositor aún sin enviar). */
export const listChatFiles = (): ChatFileInfo[] => [...files.values()].map(({ file, ...info }) => ({ ...info, available: !!file }));

/**
 * Suelta los bytes de los archivos más antiguos hasta quedar dentro del tope. `keep` son los que no se pueden soltar (sin
 * enviar, en cola o del turno en curso): si solo quedan esos, se supera el tope antes que perder un adjunto pendiente.
 */
export function releaseOldChatFiles(keep: ReadonlySet<string>, limit: number = CHAT_FILES_MEMORY_LIMIT): void {
  const weight = ({ file }: ChatFileEntry) => (file ? file.bytes.byteLength + (file.modelBytes?.byteLength ?? 0) : 0);
  let total = [...files.values()].reduce((sum, entry) => sum + weight(entry), 0);
  for (const entry of files.values()) {
    if (total <= limit) return;
    if (!entry.file || keep.has(entry.id)) continue;
    total -= weight(entry);
    entry.file = undefined;
  }
}

/** Los archivos ya enviados en algún mensaje: los únicos que ven las herramientas del modelo. */
const sentEntries = (): ChatFileEntry[] => [...files.values()].filter((f) => !f.unsent);

/**
 * Entrada por su id o, si el modelo pasó el nombre, por su nombre (solo si no hay dos con el mismo; manda la disponible). Solo
 * entre los enviados: uno del compositor o de la cola no se encuentra.
 */
function findEntry(ref: string): ChatFileEntry | undefined {
  const key = String(ref ?? '').trim();
  const byId = files.get(key);
  if (byId) return byId.unsent ? undefined : byId;
  const named = sentEntries().filter((f) => f.name.toLowerCase() === key.toLowerCase());
  const available = named.filter((f) => f.file);
  if (available.length) return available.length === 1 ? available[0] : undefined;
  return named.at(-1);
}

/** Un archivo ya enviado del chat por su id o su nombre, si sus bytes siguen en memoria. Es lo que resuelven las herramientas. */
export const resolveChatFile = (ref: string): ChatFile | undefined => findEntry(ref)?.file;

/** El nombre de un archivo del chat, también si sus bytes ya se soltaron. */
export const chatFileName = (ref: string): string | undefined => findEntry(ref)?.name;

/** Error de un archivo que no está: dice qué archivos enviados hay en el chat y con qué id, para corregir la llamada. */
export function missingChatFileMessage(ref: string): string {
  const list = sentEntries().filter((f) => f.file).map((f) => `«${f.name}» (id ${f.id})`);
  const available = list.length ? ` Archivos disponibles: ${list.join(', ')}.` : '';
  const released = findEntry(ref);
  if (released && !released.file)
    return `El archivo «${released.name}» (id ${released.id}) ya no está disponible: la conversación acumuló demasiados adjuntos y se soltaron los más antiguos. Pide al usuario que lo reenvíe.${available}`;
  return list.length
    ? `No hay un archivo «${String(ref ?? '').slice(0, 80)}» en el chat.${available}`
    : 'No hay archivos adjuntos en el chat: pide que lo adjunten de nuevo.';
}
export const forgetChatFiles = (ids?: string[]) => (ids ? ids.forEach((id) => files.delete(id)) : files.clear());

export function toBase64(bytes: ArrayBuffer): string {
  const view = new Uint8Array(bytes);
  let binary = '';
  for (let i = 0; i < view.length; i += 0x8000) binary += String.fromCharCode(...view.subarray(i, i + 0x8000));
  return btoa(binary);
}

/** Turno de una subllamada que manda el archivo original (imagen o PDF) con su encargo. */
export const fileRequest = (instruction: string, file: ChatFile) =>
  [{ role: 'user' as const, parts: [{ type: 'text' as const, text: instruction }, { type: 'inlineData' as const, mimeType: file.mimeType, data: toBase64(file.bytes) }] }];
