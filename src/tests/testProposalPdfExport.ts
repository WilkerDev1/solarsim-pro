import assert from 'node:assert/strict';
import type { AttachedPDFDocument } from '../types';
import { collectAttachmentBuffers } from '../components/pdf/export/proposalAttachmentCollection';
import { isEditorChrome, stripEditorChrome } from '../components/pdf/export/editorChrome';
import { PDFDocument } from 'pdf-lib';
import { ProposalPdfCancelledError, exportProposalPdf, proposalPdfFileName, renderProposalPdfBytes } from '../components/pdf/export/exportProposalPdf';

const att = (id: string, enabled = true): AttachedPDFDocument => ({
  id, fileName: `${id}.pdf`, fileSize: 1, pageCount: 1, title: id, uploadedAt: '2026-10-21T00:00:00.000Z', enabled, addToTableOfContents: false,
});
const bytes = (n: number) => new Uint8Array([n]).buffer;

// Characterization: export merges enabled attachments in their stored order and silently skips missing bytes.
const resolved = await collectAttachmentBuffers([att('a'), att('off', false), att('missing'), att('b')], async (a) =>
  a.id === 'missing' ? null : bytes(a.id.charCodeAt(0)));
assert.deepEqual(resolved.ready.map((r) => r.name), ['a.pdf', 'b.pdf']);
assert.deepEqual(resolved.missing.map((m) => m.id), ['missing']);
assert.equal(new Uint8Array(resolved.ready[1].buffer)[0], 'b'.charCodeAt(0));

// A resolver that throws counts as missing instead of aborting the whole export.
const failing = await collectAttachmentBuffers([att('x')], async () => { throw new Error('offline'); });
assert.deepEqual(failing, { ready: [], missing: [failing.missing[0]] });
assert.equal(failing.missing[0].id, 'x');

assert.deepEqual(await collectAttachmentBuffers([], async () => bytes(1)), { ready: [], missing: [] });
// Editor chrome never reaches the PDF: chrome nodes are removed from the clone and ignored by html2canvas,
// and editing attributes are cleared from the remaining text.
const removed: string[] = [];
const cleared: string[] = [];
const node = (id: string, attrs: Record<string, string>) => ({
  id,
  hasAttribute: (name: string) => name in attrs,
  removeAttribute: (name: string) => { cleared.push(`${id}:${name}`); delete attrs[name]; },
  remove: () => removed.push(id),
});
const chrome = [node('badge', { 'data-pdf-chrome': '' }), node('toolbar', { 'data-pdf-chrome': '' })];
const editable = [node('text', { contenteditable: 'true', 'data-doc-text': 'client.name', role: 'button', tabindex: '0' })];
const fakeRoot = {
  querySelectorAll: (selector: string) => (selector === '[data-pdf-chrome]' ? chrome : selector === '[contenteditable],[data-doc-text]' ? editable : []),
};
assert.equal(stripEditorChrome(fakeRoot), 2);
assert.deepEqual(removed, ['badge', 'toolbar']);
assert.deepEqual(cleared.sort(), ['text:contenteditable', 'text:role', 'text:tabindex']);
assert.equal(isEditorChrome(node('x', { 'data-pdf-chrome': '' }) as unknown as Element), true);
assert.equal(isEditorChrome(node('y', {}) as unknown as Element), false);


// ── renderProposalPdfBytes / exportProposalPdf: el motor real (anexos con pdf-lib) sin DOM ───────────────────────────────
// Caracterización del refactor: `renderProposalPdfBytes` devuelve los bytes sin descargar y dice qué anexos faltaron;
// `exportProposalPdf` sigue descargando lo mismo que antes (anexos activos en su orden, los que faltan se saltan tras
// preguntar, «cancelar» no descarga nada, `finalize` sustituye la fusión, sin páginas no hace nada).
const pdfOf = async (pages: number) => {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i++) doc.addPage([595, 842]);
  return (await doc.save()).slice().buffer as ArrayBuffer;
};
const pagesOf = async (pdf: Uint8Array) => (await PDFDocument.load(pdf)).getPageCount();
const twoPages = [{}, {}] as unknown as HTMLElement[];
const rasterize = async (pages: HTMLElement[]) => pdfOf(pages.length);
const annexBytes: Record<string, ArrayBuffer> = { a: await pdfOf(3), b: await pdfOf(1) };
const resolveAnnex = async (a: AttachedPDFDocument) => annexBytes[a.id] ?? null;
const attachments = [att('a'), att('off', false), att('missing'), att('b')];

const merged = await renderProposalPdfBytes({ pages: twoPages, fileName: 'Propuesta_SolarSim_QA.pdf', attachments, resolveAttachmentBytes: resolveAnnex }, { rasterize });
assert.equal(merged.fileName, 'Propuesta_SolarSim_QA.pdf');
assert.equal(merged.annexCount, 2);
assert.deepEqual(merged.missingAnnexes, ['missing.pdf'], 'el anexo sin bytes se informa, no se omite en silencio');
assert.equal(merged.pageCount, 6);
assert.equal(await pagesOf(merged.bytes), 6, 'dos páginas del documento + 3 + 1 de los anexos activos');
assert.ok(merged.bytes instanceof Uint8Array);

const plain = await renderProposalPdfBytes({ pages: twoPages, fileName: 'x.pdf', attachments: [att('off', false)], resolveAttachmentBytes: resolveAnnex }, { rasterize });
assert.deepEqual([plain.pageCount, plain.annexCount, plain.missingAnnexes], [2, 0, []]);
const onlyMissing = await renderProposalPdfBytes({ pages: twoPages, fileName: 'x.pdf', attachments: [att('missing')], resolveAttachmentBytes: resolveAnnex }, { rasterize });
assert.deepEqual([onlyMissing.pageCount, onlyMissing.annexCount, onlyMissing.missingAnnexes], [2, 0, ['missing.pdf']]);
await assert.rejects(renderProposalPdfBytes({ pages: [], fileName: 'x.pdf', attachments: [], resolveAttachmentBytes: resolveAnnex }, { rasterize }), /no tiene páginas/);
await assert.rejects(
  renderProposalPdfBytes({ pages: twoPages, fileName: 'x.pdf', attachments, resolveAttachmentBytes: resolveAnnex, onMissingAttachments: async () => 'cancel' }, { rasterize }),
  ProposalPdfCancelledError,
);
assert.equal(proposalPdfFileName('Juan Pérez & Cía.'), 'Propuesta SolarSim - Juan Pérez & Cía.pdf');
assert.equal(proposalPdfFileName(''), 'Propuesta SolarSim - Cliente.pdf');

// El envoltorio descarga exactamente esos bytes, una vez, con el mismo nombre.
const downloads: { pages: number; fileName: string }[] = [];
const download = (bytes: Uint8Array, fileName: string) => { downloads.push({ pages: -1, fileName }); pending.push(pagesOf(bytes).then((n) => { downloads[downloads.length - 1].pages = n; })); };
const pending: Promise<void>[] = [];
const asked: string[][] = [];
await exportProposalPdf({ pages: twoPages, fileName: 'Propuesta.pdf', attachments, resolveAttachmentBytes: resolveAnnex, onMissingAttachments: async (missing) => { asked.push(missing.map((m) => m.id)); return 'continue'; } }, { rasterize, download });
await Promise.all(pending);
assert.deepEqual(downloads, [{ pages: 6, fileName: 'Propuesta.pdf' }]);
assert.deepEqual(asked, [['missing']], 'pregunta una vez por los anexos sin bytes antes de continuar');
// «Cancelar» no descarga; sin páginas tampoco (ni rasteriza).
await exportProposalPdf({ pages: twoPages, fileName: 'Propuesta.pdf', attachments, resolveAttachmentBytes: resolveAnnex, onMissingAttachments: async () => 'cancel' }, { rasterize, download });
let rasterized = 0;
await exportProposalPdf({ pages: [], fileName: 'Propuesta.pdf', attachments, resolveAttachmentBytes: resolveAnnex }, { rasterize: async (p) => { rasterized++; return rasterize(p); }, download });
assert.equal(downloads.length, 1);
assert.equal(rasterized, 0);
// `finalize` (cotizaciones) sustituye la fusión de anexos: se descarga lo que devuelve.
const finalized = new Uint8Array(await pdfOf(5));
await exportProposalPdf({ pages: twoPages, fileName: 'Cotizacion.pdf', attachments, resolveAttachmentBytes: resolveAnnex, finalize: async () => finalized }, { rasterize, download });
await Promise.all(pending);
assert.deepEqual(downloads[1], { pages: 5, fileName: 'Cotizacion.pdf' });
// Sin anexos activos se descarga el PDF de las páginas tal cual.
await exportProposalPdf({ pages: twoPages, fileName: 'Solo.pdf', attachments: [], resolveAttachmentBytes: resolveAnnex }, { rasterize, download });
await Promise.all(pending);
assert.deepEqual(downloads[2], { pages: 2, fileName: 'Solo.pdf' });

console.log('PASS: proposal export collects enabled attachments in order, reports missing bytes and renders without downloading.');
