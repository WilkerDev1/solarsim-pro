import { safeFileBase, safeFileName } from '../../../../shared/fileName';
import type { AttachedPDFDocument } from '../../../types';
import { PDFMergeService } from '../../../services/pdfMergeService';
import { collectAttachmentBuffers, type AttachmentBytesResolver } from './proposalAttachmentCollection';
import { isEditorChrome, stripEditorChrome } from './editorChrome';

export interface ExportProposalPdfOptions {
  pages: HTMLElement[];
  fileName: string;
  attachments: AttachedPDFDocument[];
  resolveAttachmentBytes: AttachmentBytesResolver;
  /** Called when some enabled annexes have no bytes; returning 'cancel' aborts the download. Default: continue. */
  onMissingAttachments?: (missing: AttachedPDFDocument[]) => Promise<'continue' | 'cancel'>;
  /** Replaces the annex merge (quotations): receives the rasterized PDF and returns the bytes to download. */
  finalize?: (pdf: ArrayBuffer) => Promise<Uint8Array>;
}

/** The merged proposal PDF, in memory. Nothing is downloaded: the caller decides what to do with the bytes. */
export interface RenderedProposalPdfBytes {
  bytes: Uint8Array;
  fileName: string;
  /** Pages of the final file (proposal pages plus merged annexes). */
  pageCount: number;
  /** Annexes merged into the file. */
  annexCount: number;
  /** File names of enabled annexes without bytes on this device: they are NOT in the file. */
  missingAnnexes: string[];
}

/** Seams for tests (no DOM): the real ones rasterize with html2canvas → jsPDF and download through the browser. */
export interface ProposalPdfDeps {
  /** Rasterizes the A4 pages into one PDF (one page per element). */
  rasterize?: (pages: HTMLElement[]) => Promise<ArrayBuffer>;
  countPages?: (pdf: Uint8Array) => Promise<number>;
  download?: (bytes: Uint8Array, fileName: string) => void;
}

/** Thrown by `renderProposalPdfBytes` when `onMissingAttachments` answers 'cancel'. */
export class ProposalPdfCancelledError extends Error {
  constructor() {
    super('Exportación cancelada.');
    this.name = 'ProposalPdfCancelledError';
  }
}

const PDF_WIDTH_MM = 210;
const PDF_HEIGHT_MM = 297;

/** File name of a proposal's PDF, the same for the document view and the assistant. */
export const proposalPdfFileName = (clientName: string | undefined): string => safeFileName(`Propuesta SolarSim - ${safeFileBase(clientName ?? '') || 'Cliente'}`, 'pdf');

function createSandbox(): HTMLDivElement {
  // Sandbox contenedor aislado fuera del flujo de scroll e invisible al usuario
  const sandbox = document.createElement('div');
  Object.assign(sandbox.style, {
    position: 'fixed', top: '0px', left: '0px', width: '850px', height: '1202px', overflow: 'hidden',
    zIndex: '-9999', backgroundColor: '#ffffff', pointerEvents: 'none', boxSizing: 'border-box', margin: '0', padding: '0',
  });
  document.body.appendChild(sandbox);
  return sandbox;
}

function preparePageClone(pageEl: HTMLElement): HTMLElement {
  const clone = pageEl.cloneNode(true) as HTMLElement;
  // Defensa adicional al modo 'export' del editor: ningún cromo de edición llega al PDF.
  stripEditorChrome(clone);
  Object.assign(clone.style, {
    width: '850px', height: '1202px', minHeight: '1202px', maxHeight: '1202px', margin: '0', padding: '0',
    boxSizing: 'border-box', overflow: 'hidden', transform: 'none', boxShadow: 'none',
    display: 'flex', flexDirection: 'column', justifyContent: 'space-between',
  });
  return clone;
}

/** Rasterizes each A4 page (html2canvas → jsPDF). */
async function rasterizePages(pages: HTMLElement[]): Promise<ArrayBuffer> {
  const [{ default: html2canvas }, { default: jsPDF }] = await Promise.all([import('html2canvas'), import('jspdf')]);
  const pdf = new jsPDF({ orientation: 'p', unit: 'mm', format: 'a4', compress: true });
  const sandbox = createSandbox();
  try {
    for (let i = 0; i < pages.length; i++) {
      const clone = preparePageClone(pages[i]);
      sandbox.innerHTML = '';
      sandbox.appendChild(clone);
      // Delay para estabilización completa de layout, imágenes y fuentes
      await new Promise((resolve) => setTimeout(resolve, 100));
      const canvas = await html2canvas(clone, {
        scale: 2, useCORS: true, logging: false, allowTaint: true, backgroundColor: '#ffffff',
        width: 850, height: 1202, windowWidth: 850, windowHeight: 1202, x: 0, y: 0, scrollX: 0, scrollY: 0,
        ignoreElements: isEditorChrome,
      });
      const imgData = canvas.toDataURL('image/jpeg', 0.98);
      if (i > 0) pdf.addPage('a4', 'portrait');
      pdf.addImage(imgData, 'JPEG', 0, 0, PDF_WIDTH_MM, PDF_HEIGHT_MM, undefined, 'FAST');
      // Explicitly release canvas pixel buffer from memory
      canvas.width = 0;
      canvas.height = 0;
    }
  } finally {
    if (document.body.contains(sandbox)) document.body.removeChild(sandbox);
  }
  return pdf.output('arraybuffer');
}

/**
 * The real engine without the download: rasterizes the pages, appends the enabled annexes with pdf-lib and returns the
 * bytes with what went in and what could not (`missingAnnexes`, never dropped silently). Throws without pages and when
 * `onMissingAttachments` cancels (`ProposalPdfCancelledError`).
 */
export async function renderProposalPdfBytes(options: ExportProposalPdfOptions, deps: ProposalPdfDeps = {}): Promise<RenderedProposalPdfBytes> {
  if (!options.pages.length) throw new Error('El documento no tiene páginas que exportar.');
  const countPages = deps.countPages ?? ((pdf: Uint8Array) => PDFMergeService.getPdfPageCount(pdf.slice().buffer));
  const raster = await (deps.rasterize ?? rasterizePages)(options.pages);
  const done = async (bytes: Uint8Array, annexCount: number, missingNames: string[]): Promise<RenderedProposalPdfBytes> => ({
    bytes, fileName: options.fileName, annexCount, missingAnnexes: missingNames,
    pageCount: annexCount || options.finalize ? await countPages(bytes) : options.pages.length,
  });
  if (options.finalize) return done(await options.finalize(raster), 0, []);
  const enabled = options.attachments.filter((att) => att.enabled);
  if (!enabled.length) return done(new Uint8Array(raster), 0, []);
  const { ready, missing } = await collectAttachmentBuffers(enabled, options.resolveAttachmentBytes);
  if (missing.length && options.onMissingAttachments && (await options.onMissingAttachments(missing)) === 'cancel') throw new ProposalPdfCancelledError();
  const missingNames = missing.map((annex) => annex.fileName);
  if (!ready.length) return done(new Uint8Array(raster), 0, missingNames);
  const merged = await PDFMergeService.mergeProposalWithAttachmentsDetailed(raster, ready);
  return done(merged.bytes, merged.mergedNames.length, [...missingNames, ...merged.failedNames]);
}

/** Rasterizes each A4 page (html2canvas → jsPDF), appends enabled annexes with pdf-lib and downloads the file. */
export async function exportProposalPdf(options: ExportProposalPdfOptions, deps: ProposalPdfDeps = {}): Promise<void> {
  if (!options.pages.length) return;
  let rendered: RenderedProposalPdfBytes;
  try { rendered = await renderProposalPdfBytes(options, deps); } catch (error) {
    if (error instanceof ProposalPdfCancelledError) return;
    throw error;
  }
  (deps.download ?? PDFMergeService.downloadPdfBytes)(rendered.bytes, rendered.fileName);
}
