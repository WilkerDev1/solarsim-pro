/**
 * Copia de una imagen del chat para el modelo: lado largo de 2000 px como mucho y JPEG. Una foto de teléfono pesa de 2 a 5 MB
 * y con los originales la tercera ya no cabe en línea con el mensaje. La original no se toca: es la que se anexa y la que leen
 * las subllamadas (factura, escáner).
 *
 * `undefined` significa «usa la original»: ya es pequeña, cabe en el lado máximo y la copia no pesa menos, el formato no se puede
 * decodificar o no hay lienzo (Node). Una imagen que supera el lado máximo va siempre en su copia, pese lo que pese. Nunca lanza.
 */
export interface ImageContent {
  bytes: ArrayBuffer;
  mimeType: string;
}
export interface ImageCopy {
  bytes: ArrayBuffer;
  mimeType: 'image/jpeg';
}
export interface DecodedImage {
  width: number;
  height: number;
  toJpeg(width: number, height: number, quality: number): Promise<ArrayBuffer>;
  close(): void;
}
export type ImageDecoder = (image: ImageContent) => Promise<DecodedImage>;
export type ImageReducer = (image: ImageContent) => Promise<ImageCopy | undefined>;

const MAX_SIDE_PX = 2000;
const JPEG_QUALITY = 0.85;
/** Hasta este peso, y si cabe en el lado máximo, la imagen va tal cual: recodificarla solo perdería nitidez. */
const SMALL_BYTES = 512 * 1024;

async function jpegBlob(width: number, height: number, quality: number, draw: (ctx: CanvasDrawImage & CanvasRect & CanvasFillStrokeStyles & CanvasImageSmoothing) => void): Promise<Blob> {
  if (typeof OffscreenCanvas !== 'undefined') {
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d');
    if (ctx) {
      draw(ctx);
      return canvas.convertToBlob({ type: 'image/jpeg', quality });
    }
  }
  // Safari anterior a 16.4 no tiene OffscreenCanvas.
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Sin lienzo 2D.');
  draw(ctx);
  return new Promise((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('El lienzo no devolvió la imagen.'))), 'image/jpeg', quality));
}

const browserDecoder: ImageDecoder = async ({ bytes, mimeType }) => {
  // La orientación EXIF se aplica aquí: el JPEG nuevo ya no la lleva.
  const bitmap = await createImageBitmap(new Blob([bytes], { type: mimeType }), { imageOrientation: 'from-image' });
  return {
    width: bitmap.width,
    height: bitmap.height,
    async toJpeg(width, height, quality) {
      const blob = await jpegBlob(width, height, quality, (ctx) => {
        // JPEG no tiene transparencia: sin fondo blanco, un PNG transparente saldría con fondo negro.
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, width, height);
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(bitmap, 0, 0, width, height);
      });
      // Un navegador sin codificador JPEG devuelve PNG: no se etiqueta como lo que no es.
      if (blob.type !== 'image/jpeg') throw new Error('El lienzo no codifica JPEG.');
      return blob.arrayBuffer();
    },
    close: () => bitmap.close(),
  };
};

export async function reduceImageForModel(
  image: ImageContent,
  decode: ImageDecoder | undefined = typeof createImageBitmap === 'function' ? browserDecoder : undefined,
): Promise<ImageCopy | undefined> {
  if (!decode || !image.mimeType.startsWith('image/')) return undefined;
  let decoded: DecodedImage | undefined;
  try {
    decoded = await decode(image);
    const longSide = Math.max(decoded.width, decoded.height);
    if (longSide <= MAX_SIDE_PX && image.bytes.byteLength <= SMALL_BYTES) return undefined;
    const scale = Math.min(1, MAX_SIDE_PX / longSide);
    const side = (px: number) => Math.max(1, Math.round(px * scale));
    const bytes = await decoded.toJpeg(side(decoded.width), side(decoded.height), JPEG_QUALITY);
    // Por encima del lado máximo manda la copia aunque pese más: el proveedor limita los píxeles por lado, no solo el peso.
    const fits = longSide <= MAX_SIDE_PX;
    return bytes.byteLength > 0 && (!fits || bytes.byteLength < image.bytes.byteLength) ? { bytes, mimeType: 'image/jpeg' } : undefined;
  } catch {
    return undefined;
  } finally {
    decoded?.close();
  }
}
