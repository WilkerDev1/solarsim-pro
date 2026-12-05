// Petición del dueño (2026-11-30): (4) pegar documentos desde el portapapeles en el chat flotante; (5) que el asistente anexe
// a la propuesta los documentos adjuntados en la conversación (factura, fichas técnicas).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PDFDocument } from 'pdf-lib';
import { parseClipboardFilePaths, CLIPBOARD_FILE_EXTENSIONS } from '../../electron/clipboard/clipboardPaths';
import { pastedFiles, pasteLooksLikeFilePaths } from '../features/assistant/clipboardPaste';
import { useSimulationStore } from '../store/useSimulationStore';
import { BENCHMARK_PROJECT } from '../engine/referenceCase';
import { assistantOwner } from '../features/assistant/tools';
import { executeAssistantToolset, listAssistantToolset } from '../features/agentTools/appAssistant/toolset';
import { appAssistantConductLayer } from '../features/agentTools/appAssistant/instructions';
import { registerChatFile } from '../features/assistant/chatFiles';
import { offerCatalog, resetEvalStore } from './support/assistantHarness';

// ── 1. Rutas de archivos copiados en el gestor de archivos (proceso principal, sin Electron) ─────────────────────────────────
assert.deepEqual(parseClipboardFilePaths({ uriList: 'file:///home/u/Descargas/factura%20marzo.pdf\r\nfile:///home/u/hoja.png\n' }),
  ['/home/u/Descargas/factura marzo.pdf', '/home/u/hoja.png'], 'text/uri-list (GNOME, KDE)');
assert.deepEqual(parseClipboardFilePaths({ gnome: 'copy\nfile:///tmp/a.pdf' }), ['/tmp/a.pdf'], 'x-special/gnome-copied-files');
assert.deepEqual(parseClipboardFilePaths({ windowsFileNameW: 'C:\\Users\\u\\Desktop\\ficha.pdf\0' }), ['C:\\Users\\u\\Desktop\\ficha.pdf'], 'Windows FileNameW');
assert.deepEqual(parseClipboardFilePaths({ macFileUrl: 'file:///Users/u/ficha.pdf' }), ['/Users/u/ficha.pdf'], 'macOS public.file-url');
assert.deepEqual(parseClipboardFilePaths({ plainText: '/home/u/factura.pdf' }), ['/home/u/factura.pdf'], 'ruta absoluta en texto plano');
assert.deepEqual(parseClipboardFilePaths({ plainText: 'hola, mira /home/u/factura.pdf' }), [], 'un texto cualquiera no son archivos');
assert.deepEqual(parseClipboardFilePaths({ uriList: 'https://example.com/a.pdf' }), [], 'solo file://');
assert.deepEqual(parseClipboardFilePaths({ uriList: 'file:///home/u/script.sh\nfile:///home/u/a.pdf' }), ['/home/u/a.pdf'], 'solo PDF e imágenes');
assert.deepEqual([...CLIPBOARD_FILE_EXTENSIONS].sort(), ['.jpeg', '.jpg', '.pdf', '.png', '.webp']);

// ── 2. Pegar en el compositor (renderer) ─────────────────────────────────────────────────────────────────────────────────────
const fakeFile = (name: string) => ({ name, size: 3 }) as unknown as File;
const clip = (files: File[], types: string[], text = '') => ({
  files, types, getData: (type: string) => (type === 'text/plain' ? text : ''),
  items: files.map((f) => ({ kind: 'file', getAsFile: () => f })),
}) as unknown as DataTransfer;
assert.deepEqual(pastedFiles(clip([fakeFile('captura.png')], ['Files'])).map((f) => f.name), ['captura.png'], 'una captura de pantalla pegada es un archivo');
assert.deepEqual(pastedFiles(clip([], ['text/plain'], 'hola')), [], 'texto normal: se pega como texto');
assert.equal(pasteLooksLikeFilePaths(clip([], ['text/uri-list', 'text/plain'], 'file:///home/u/a.pdf')), true, 'archivos copiados en el gestor: se piden al proceso principal');
assert.equal(pasteLooksLikeFilePaths(clip([], ['text/plain'], '/home/u/a.pdf')), true);
assert.equal(pasteLooksLikeFilePaths(clip([], ['text/plain'], 'cuánto cuesta')), false);
const composer = readFileSync(new URL('../features/assistant/components/ChatComposer.tsx', import.meta.url), 'utf8');
assert.match(composer, /onPaste=/, 'el compositor atiende el pegado');
const preload = readFileSync(new URL('../../electron/preload.ts', import.meta.url), 'utf8');
assert.match(preload, /readClipboardFiles/, 'el preload expone la lectura de archivos del portapapeles');

// ── 3. Anexar a la propuesta lo adjuntado en el chat ─────────────────────────────────────────────────────────────────────────
assert.ok(listAssistantToolset().some((t) => t.name === 'attach_file_to_proposal'), 'el asistente puede anexar archivos del chat');
const p = structuredClone(BENCHMARK_PROJECT);
p.id = 'att';
p.syncStatus = 'local_only';
p.customization = { ...p.customization, attachedPdfs: [] };
resetEvalStore({ catalog: offerCatalog(), projects: [p], view: 'simulator' });
useSimulationStore.setState({ activeProjectId: p.id });
const ctx = (n: number) => ({ source: 'app-assistant' as const, owner: assistantOwner(), turnId: 'att', callId: `a${n}` });
const doc = await PDFDocument.create();
doc.addPage([200, 200]);
doc.addPage([200, 200]);
const pdf = registerChatFile('factura.pdf', (await doc.save()).buffer as ArrayBuffer);
let r = await executeAssistantToolset({ name: 'attach_file_to_proposal', args: { proposalId: p.id, fileId: pdf.id, title: 'Factura del cliente' } }, ctx(1));
assert.equal(r.status, 'pending_confirmation', `un PDF del chat espera confirmación (${r.status} ${r.error?.message ?? ''})`);
assert.ok(r.actionId);
const confirmedPdf = useSimulationStore.getState().confirmAgentAction(r.actionId!);
assert.equal(confirmedPdf.success, true, confirmedPdf.error);
// Una imagen (factura fotografiada, ficha en PNG) se anexa como una página PDF tras confirmar.
const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0));
const image = registerChatFile('ficha.png', png.buffer as ArrayBuffer);
r = await executeAssistantToolset({ name: 'attach_file_to_proposal', args: { proposalId: p.id, fileId: image.id } }, ctx(2));
assert.equal(r.status, 'pending_confirmation', `una imagen del chat espera confirmación (${r.status} ${r.error?.message ?? ''})`);
assert.ok(r.actionId);
const confirmedImg = useSimulationStore.getState().confirmAgentAction(r.actionId!);
assert.equal(confirmedImg.success, true, confirmedImg.error);
const attached = useSimulationStore.getState().projects.find((x) => x.id === p.id)!.customization?.attachedPdfs ?? [];
assert.deepEqual(attached.map((a) => [a.title, a.pageCount]), [['Factura del cliente', 2], ['ficha', 1]]);
assert.ok(attached.every((a) => a.fileName.endsWith('.pdf')), 'la imagen queda guardada como PDF');
assert.ok(confirmedImg.activityId, 'con deshacer');

// ── 4. Conducta ──────────────────────────────────────────────────────────────────────────────────────────────────────────────
assert.match(appAssistantConductLayer(), /anéxal[ao]s? a la propuesta únicamente si el usuario pide expresamente/i, 'solo anexa adjuntos del chat cuando el usuario lo pide expresamente');

console.log('PASS: pegar archivos desde el portapapeles y anexar a la propuesta lo adjuntado en el chat.');
