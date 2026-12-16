import { CLIENT_LOGO_MAX_BYTES, isValidClientLogo } from '../../../shared/clients';
import { DOCUMENT_IMAGE_TYPES, sniffDocumentFileType } from '../../../shared/fileSignatures';
import { bytesToDataUrl, dataUrlToBytes } from '../../utils/dataUrl';

/**
 * Logo de un cliente o proveedor (docs/CLIENTS.md#roles-y-logo): PNG, JPEG o WebP por su firma de bytes (nunca SVG),
 * dentro de `CLIENT_LIMITS.logoDataUrl`. Un logo más pesado se reduce en el navegador (lado mayor de 800 px) antes de
 * rechazarlo; lo que no se puede leer o reducir se rechaza con este mensaje.
 */
export const CLIENT_LOGO_REJECTED = `El logo debe ser una imagen PNG, JPEG o WebP (no SVG) de hasta ${Math.floor(CLIENT_LOGO_MAX_BYTES / 1024)} KB.`;
/** Archivos más grandes ni se intentan leer. */
const MAX_SOURCE_BYTES = 12 * 1024 * 1024;
const MAX_SIDE = 800;

export type ClientLogoRead = { dataUrl: string; error?: undefined } | { dataUrl?: undefined; error: string };

/** Reduce una imagen que pesa demasiado; `null` si el entorno no puede (sin canvas) o sigue sin caber. */
export type LogoShrinker = (dataUrl: string) => Promise<string | null>;

/** Data URL del archivo con su tipo real, o el motivo del rechazo. `shrink` solo se usa si no cabe. */
export async function readClientLogo(file: Blob, shrink: LogoShrinker = shrinkLogo): Promise<ClientLogoRead> {
  if (file.size > MAX_SOURCE_BYTES) return { error: CLIENT_LOGO_REJECTED };
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const type = sniffDocumentFileType(bytes.subarray(0, 16));
    if (!type || !(DOCUMENT_IMAGE_TYPES as readonly string[]).includes(type)) return { error: CLIENT_LOGO_REJECTED };
    const dataUrl = bytesToDataUrl(bytes, type);
    if (isValidClientLogo(dataUrl)) return { dataUrl };
    const smaller = await shrink(dataUrl);
    return smaller && isValidClientLogo(smaller) ? { dataUrl: smaller } : { error: CLIENT_LOGO_REJECTED };
  } catch {
    return { error: 'No se pudo leer la imagen.' };
  }
}

/** Reducción con canvas (renderer): PNG para conservar la transparencia y, si aún no cabe, WebP. */
export async function shrinkLogo(dataUrl: string): Promise<string | null> {
  if (typeof document === 'undefined' || typeof createImageBitmap !== 'function') return null;
  const bytes = dataUrlToBytes(dataUrl);
  if (!bytes) return null;
  const bitmap = await createImageBitmap(new Blob([bytes as BlobPart]));
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  canvas.getContext('2d')?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  for (const [type, quality] of [['image/png', undefined], ['image/webp', 0.9], ['image/webp', 0.75]] as const) {
    const out = canvas.toDataURL(type, quality);
    if (out.startsWith(`data:${type};`) && isValidClientLogo(out)) return out;
  }
  return null;
}
