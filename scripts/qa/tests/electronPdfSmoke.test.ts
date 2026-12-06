// Guardas del smoke nativo del PDF (scripts/qa/electronPdfSmoke.ts) sin lanzar Electron: política de aislamiento e
// inspección del PDF. El smoke real necesita el build y el binario de Electron: `npm run qa:electron-pdf`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { PDFDocument } from 'pdf-lib';
import { DEFAULT_PDF_EXPECTATIONS, inspectPdf, pdfProblems } from '../electronPdfSmokeInspect.js';

const { isAllowedRequestUrl, isolatedEnv, chromiumArgs } = createRequire(import.meta.url)('../electronPdfSmokePolicy.cjs');

// PNG de 1×1 válido: cada página dibuja SU imagen, como las páginas rasterizadas de la propuesta.
const PNG = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==', 'base64'));

async function samplePdf(pages: number, size: [number, number] = [595.28, 841.89], withImage = true): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const image = await doc.embedPng(PNG);
  for (let i = 0; i < pages; i++) {
    const page = doc.addPage(size);
    if (withImage) page.drawImage(image, { x: 0, y: 0, width: size[0], height: size[1] });
  }
  return doc.save();
}
const small = { minPages: 10, minImageBytesPerPage: 1, minBytes: 1 };

test('Red: solo file:, data:, blob: y loopback; todo lo demás se cancela', () => {
  for (const ok of ['file:///app/dist/index.html', 'data:image/png;base64,AA==', 'blob:file:///abc', 'http://127.0.0.1:3000/', 'http://localhost:8080/x', 'ws://127.0.0.1:1/', 'devtools://devtools/bundled/x.js'])
    assert.equal(isAllowedRequestUrl(ok), true, ok);
  for (const bad of ['https://fonts.googleapis.com/css2', 'https://solarsim.electsun.net/api', 'http://127.0.0.1.evil.test/', 'http://192.168.1.10/', 'ftp://127.0.0.1/', 'nada'])
    assert.equal(isAllowedRequestUrl(bad), false, bad);
});

test('Entorno aislado: sin Wayland, sin D-Bus real, HOME/XDG temporales y DISPLAY solo si se pide', () => {
  const base = { WAYLAND_DISPLAY: 'wayland-0', DISPLAY: ':0', DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1000/bus', XDG_RUNTIME_DIR: '/run/user/1000', HOME: '/home/real', ELECTRON_RUN_AS_NODE: '1', PATH: '/usr/bin' };
  const env = isolatedEnv(base, '/tmp/qa');
  assert.equal(env.WAYLAND_DISPLAY, undefined);
  assert.equal(env.DISPLAY, undefined);
  assert.equal(env.ELECTRON_RUN_AS_NODE, undefined);
  assert.equal(env.DBUS_SESSION_BUS_ADDRESS, 'disabled:');
  assert.equal(env.XDG_RUNTIME_DIR, '/tmp/qa/runtime');
  assert.equal(env.HOME, '/tmp/qa/home');
  assert.equal(env.PATH, '/usr/bin');
  assert.equal(isolatedEnv(base, '/tmp/qa', { useDisplay: true }).DISPLAY, ':0');
  assert.equal(isolatedEnv(base, '/tmp/qa', { useDisplay: true }).WAYLAND_DISPLAY, undefined);
  assert.equal(base.DISPLAY, ':0', 'no muta el entorno original');
});

test('Chromium: headless por defecto, perfil temporal y sin sandbox', () => {
  const args = chromiumArgs('/tmp/qa/profile');
  assert.ok(args.includes('--ozone-platform=headless') && args.includes('--no-sandbox') && args.includes('--user-data-dir=/tmp/qa/profile'));
  assert.ok(!chromiumArgs('/tmp/qa/profile', { useDisplay: true }).some((a) => a.startsWith('--ozone-platform')));
});

test('PDF: 11 páginas A4 con imagen propia es válido', async () => {
  const inspection = await inspectPdf(await samplePdf(11));
  assert.equal(inspection.header.slice(0, 5), '%PDF-');
  assert.equal(inspection.pages, 11);
  assert.equal(inspection.a4Pages, 11);
  assert.ok(inspection.imageBytesPerPage.every((n) => n > 0));
  assert.deepEqual(pdfProblems(inspection, small), []);
});

test('PDF: rechaza pocas páginas, tamaño no A4, páginas sin imagen, cabecera inválida y archivo vacío', async () => {
  assert.match(pdfProblems(await inspectPdf(await samplePdf(9)), small).join(), /páginas 9 < 10/);
  assert.match(pdfProblems(await inspectPdf(await samplePdf(11, [612, 792])), small).join(), /0 de 11 páginas son A4|solo 0 de 11/);
  assert.match(pdfProblems(await inspectPdf(await samplePdf(11, undefined, false)), small).join(), /sin contenido de imagen/);
  assert.match(pdfProblems({ bytes: 100, header: 'NOT-PDF!', pages: 11, a4Pages: 11, imageBytesPerPage: Array(11).fill(9e4) }).join(), /cabecera inválida/);
  assert.match(pdfProblems({ bytes: 0, header: '', pages: 0, a4Pages: 0, imageBytesPerPage: [] }).join(), /vacío/);
  assert.match(pdfProblems(await inspectPdf(await samplePdf(11))).join(), /tamaño|imagen suficiente/, 'los umbrales por defecto exigen contenido real');
  assert.equal(DEFAULT_PDF_EXPECTATIONS.minPages, 10);
});
