// Copia reducida de una imagen para el modelo (`imageForModel.ts`): la regla, con un lienzo falso. El lienzo real
// (createImageBitmap y OffscreenCanvas) solo existe en el navegador; en Node no hay copia y el modelo recibe la original.
import assert from 'node:assert/strict';
import { reduceImageForModel, type ImageDecoder } from '../features/assistant/imageForModel';

const KB = 1024;
const image = (size: number, mimeType = 'image/png') => ({ bytes: new ArrayBuffer(size), mimeType });
function fake(width: number, height: number, resultSize: number) {
  const seen = { encoded: [] as [number, number, number][], closed: 0, decoded: 0 };
  const decoder: ImageDecoder = async () => {
    seen.decoded++;
    return { width, height, toJpeg: async (w, h, q) => { seen.encoded.push([w, h, q]); return new ArrayBuffer(resultSize); }, close: () => { seen.closed++; } };
  };
  return { seen, decoder };
}

// Foto de teléfono: lado largo a 2000 px, misma proporción, JPEG.
{
  const { seen, decoder } = fake(4000, 3000, 600 * KB);
  const copy = await reduceImageForModel(image(4000 * KB, 'image/jpeg'), decoder);
  assert.equal(copy?.mimeType, 'image/jpeg');
  assert.equal(copy?.bytes.byteLength, 600 * KB);
  assert.deepEqual(seen.encoded, [[2000, 1500, 0.85]]);
  assert.equal(seen.closed, 1, 'el mapa de bits se libera');
}
// Vertical, y una tira muy estrecha que nunca baja de 1 px.
{
  const tall = fake(3000, 4000, KB);
  await reduceImageForModel(image(4000 * KB), tall.decoder);
  assert.deepEqual(tall.seen.encoded[0].slice(0, 2), [1500, 2000]);
  const strip = fake(1, 9000, KB);
  await reduceImageForModel(image(4000 * KB), strip.decoder);
  assert.deepEqual(strip.seen.encoded[0].slice(0, 2), [1, 2000]);
}
// Pequeña en bytes y en dimensiones: la original, sin recodificar.
{
  const { seen, decoder } = fake(1200, 900, KB);
  assert.equal(await reduceImageForModel(image(200 * KB), decoder), undefined);
  assert.deepEqual([seen.encoded.length, seen.closed], [0, 1]);
}
// Pequeña en dimensiones pero pesada (captura PNG): se recodifica sin ampliar.
{
  const { seen, decoder } = fake(1200, 900, 300 * KB);
  assert.equal((await reduceImageForModel(image(3000 * KB), decoder))?.bytes.byteLength, 300 * KB);
  assert.deepEqual(seen.encoded[0].slice(0, 2), [1200, 900]);
}
// Dentro del lado máximo, si la copia no pesa menos (o sale vacía): la original.
assert.equal(await reduceImageForModel(image(1000 * KB), fake(1800, 1200, 1000 * KB).decoder), undefined);
assert.equal(await reduceImageForModel(image(1000 * KB), fake(4000, 3000, 0).decoder), undefined);
// Por encima del lado máximo va SIEMPRE la copia, aunque pese más que el original (un PNG plano de 9000 px pesa poco y el
// proveedor rechaza imágenes de más de 8000 px por lado): lo que manda son las dimensiones.
{
  const { seen, decoder } = fake(9000, 3000, 400 * KB);
  const copy = await reduceImageForModel(image(120 * KB), decoder);
  assert.equal(copy?.bytes.byteLength, 400 * KB, 'la copia reducida, aunque pese más');
  assert.equal(copy?.mimeType, 'image/jpeg');
  assert.deepEqual(seen.encoded[0].slice(0, 2), [2000, 667]);
}
assert.equal((await reduceImageForModel(image(1000 * KB), fake(4000, 3000, 1000 * KB).decoder))?.bytes.byteLength, 1000 * KB);
// No se puede decodificar o el lienzo falla: la original, sin lanzar, y el mapa de bits se libera igual.
assert.equal(await reduceImageForModel(image(1000 * KB), async () => { throw new Error('formato'); }), undefined);
{
  let closed = 0;
  assert.equal(await reduceImageForModel(image(1000 * KB), async () => ({ width: 4000, height: 3000, toJpeg: async () => { throw new Error('sin memoria'); }, close: () => { closed++; } })), undefined);
  assert.equal(closed, 1);
}
// Un PDF ni se intenta; en Node, sin lienzo, no hay copia.
{
  const { seen, decoder } = fake(4000, 3000, KB);
  assert.equal(await reduceImageForModel(image(4000 * KB, 'application/pdf'), decoder), undefined);
  assert.equal(seen.decoded, 0);
  assert.equal(await reduceImageForModel(image(4000 * KB)), undefined);
}
console.log('PASS: copia reducida de imágenes para el modelo.');
