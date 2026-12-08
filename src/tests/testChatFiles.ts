import assert from 'node:assert/strict';
import {
  CHAT_FILE_LIMITS, CHAT_FILES_MEMORY_LIMIT, chatFileName, detectChatFileType, forgetChatFiles, getChatFile, listChatFiles, missingChatFileMessage,
  modelContent, registerChatFile, releaseOldChatFiles, resolveChatFile,
} from '../features/assistant/chatFiles';

const pdf = new TextEncoder().encode('%PDF-1.7 synthetic').buffer;
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).buffer;
assert.equal(detectChatFileType(pdf), 'application/pdf');
assert.equal(detectChatFileType(png), 'image/png');
assert.equal(detectChatFileType(new TextEncoder().encode('<html>').buffer), undefined);
assert.throws(() => registerChatFile('factura.exe', new TextEncoder().encode('MZ').buffer), /solo se admiten/);
assert.throws(() => registerChatFile('grande.pdf', new ArrayBuffer(CHAT_FILE_LIMITS.maxBytes + 1)), /8 MB/);
const file = registerChatFile('factura.pdf', pdf);
assert.equal(getChatFile(file.id)?.name, 'factura.pdf');

forgetChatFiles([file.id]);
assert.equal(getChatFile(file.id), undefined);

// Copia reducida para el modelo: aparte, sin tocar los bytes originales.
forgetChatFiles();
{
  const photo = registerChatFile('foto.png', png, { bytes: new ArrayBuffer(3), mimeType: 'image/jpeg' });
  assert.equal(photo.bytes, png, 'anexar y las subllamadas usan el original');
  assert.deepEqual([photo.mimeType, photo.size], ['image/png', png.byteLength]);
  assert.deepEqual(modelContent(photo), { bytes: photo.modelBytes, mimeType: 'image/jpeg' });
  const plain = registerChatFile('otra.png', png);
  assert.deepEqual(modelContent(plain), { bytes: png, mimeType: 'image/png' }, 'sin copia, el original');
}

// Lista de archivos de la conversación y tope de memoria: salen los más antiguos, que siguen en la lista sin sus bytes.
forgetChatFiles();
assert.equal(CHAT_FILES_MEMORY_LIMIT, 96 * 1024 * 1024);
{
  const sized = (name: string, size: number) => {
    const bytes = new Uint8Array(size);
    bytes.set(new Uint8Array(pdf));
    return registerChatFile(name, bytes.buffer);
  };
  const a = sized('a.pdf', 100);
  const b = registerChatFile('b.png', png, { bytes: new ArrayBuffer(92), mimeType: 'image/jpeg' }); // 8 + 92
  const c = sized('c.pdf', 100);
  assert.deepEqual(listChatFiles()[0], { id: a.id, name: 'a.pdf', type: 'application/pdf', size: 100, available: true });
  releaseOldChatFiles(new Set(), 300);
  assert.ok(listChatFiles().every((f) => f.available), 'justo en el tope no se suelta nada');
  releaseOldChatFiles(new Set(), 299);
  assert.deepEqual(listChatFiles().map((f) => [f.id, f.available]), [[a.id, false], [b.id, true], [c.id, true]], 'solo el más antiguo, en su sitio de la lista');
  // La copia reducida cuenta: sin ella b (8 bytes) cabría.
  releaseOldChatFiles(new Set(), 150);
  assert.deepEqual(listChatFiles().map((f) => f.available), [false, false, true]);
  // El id y el nombre siguen diciendo de qué archivo se trata y piden reenviarlo.
  for (const ref of [a.id, 'a.pdf', 'A.PDF']) {
    assert.equal(resolveChatFile(ref), undefined);
    assert.match(missingChatFileMessage(ref), /«a\.pdf» .*ya no está disponible.*reenv/i);
  }
  assert.equal(getChatFile(a.id), undefined);
  assert.equal(chatFileName(a.id), 'a.pdf', 'los pasos de turnos anteriores conservan el nombre');
  assert.doesNotMatch(missingChatFileMessage('zzz.pdf'), /a\.pdf|b\.png/, 'un archivo soltado no se ofrece como disponible');
  assert.match(missingChatFileMessage('zzz.pdf'), /c\.pdf/);
  // Reenviado con el mismo nombre, el nombre lleva al nuevo.
  const again = sized('a.pdf', 20);
  assert.equal(resolveChatFile('a.pdf')?.id, again.id);
  assert.match(missingChatFileMessage(a.id), new RegExp(`${again.id}`), 'y el id viejo dice cuál hay ahora');
  // Lo protegido (sin enviar o del turno en curso) no se suelta aunque sea lo más antiguo.
  releaseOldChatFiles(new Set([c.id]), 100);
  assert.deepEqual(listChatFiles().map((f) => f.available), [false, false, true, false]);
  assert.match(missingChatFileMessage(a.id), /reenv/i);
}
forgetChatFiles();
assert.deepEqual(listChatFiles(), []);
console.log('PASS: chat files validated by signature and size, addressable by id (el envío en línea con el mensaje actual lo cubre testAssistantSession).');
