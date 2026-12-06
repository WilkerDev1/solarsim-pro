/** Inspección del PDF que descarga el smoke de Electron: cabecera, tamaño, páginas A4 y contenido real por página. */
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFPage, PDFRawStream, PDFRef, decodePDFRawStream } from 'pdf-lib';

const A4_PT = { width: 595.28, height: 841.89 };
const A4_TOLERANCE_PT = 1.5;

export interface PdfInspection {
  bytes: number;
  header: string;
  pages: number;
  /** Páginas con tamaño A4 vertical dentro de la tolerancia. */
  a4Pages: number;
  /** Bytes de las imágenes que dibuja cada página (la propuesta se rasteriza una imagen por página). */
  imageBytesPerPage: number[];
}

export interface PdfExpectations {
  minPages: number;
  /** Una página con menos bytes de imagen que esto está en blanco o vacía. */
  minImageBytesPerPage: number;
  minBytes: number;
}

export const DEFAULT_PDF_EXPECTATIONS: PdfExpectations = { minPages: 10, minImageBytesPerPage: 8_000, minBytes: 100_000 };

/** Texto del contenido de la página (operadores `/Nombre Do` incluidos), decodificado. */
function pageContent(doc: PDFDocument, page: PDFPage): string {
  const contents = page.node.Contents();
  const refs = contents instanceof PDFArray ? contents.asArray() : contents ? [contents] : [];
  return refs
    .map((ref) => (ref instanceof PDFRef ? doc.context.lookup(ref) : ref))
    .map((stream) => (stream instanceof PDFRawStream ? Buffer.from(decodePDFRawStream(stream).decode()).toString('latin1') : ''))
    .join('\n');
}

/**
 * Bytes de las imágenes que ESTA página dibuja (`/Nombre Do`): jsPDF comparte un único diccionario de recursos entre
 * todas las páginas, así que mirar los recursos sin leer el contenido mediría siempre la imagen más grande del archivo.
 */
function drawnImageBytes(doc: PDFDocument, page: PDFPage): number {
  const xobjects = page.node.Resources()?.lookupMaybe(PDFName.of('XObject'), PDFDict);
  if (!xobjects) return 0;
  let total = 0;
  for (const [, name] of pageContent(doc, page).matchAll(/\/([A-Za-z0-9_.-]+)\s+Do\b/g)) {
    const stream = xobjects.lookup(PDFName.of(name));
    if (stream instanceof PDFRawStream && stream.dict.get(PDFName.of('Subtype')) === PDFName.of('Image')) total += stream.getContentsSize();
  }
  return total;
}

export async function inspectPdf(bytes: Uint8Array): Promise<PdfInspection> {
  const header = Buffer.from(bytes.subarray(0, 8)).toString('latin1');
  const doc = await PDFDocument.load(bytes);
  const pages = doc.getPages();
  const sizes = pages.map((page) => page.getSize());
  return {
    bytes: bytes.byteLength,
    header,
    pages: pages.length,
    a4Pages: sizes.filter((s) => Math.abs(s.width - A4_PT.width) <= A4_TOLERANCE_PT && Math.abs(s.height - A4_PT.height) <= A4_TOLERANCE_PT).length,
    imageBytesPerPage: pages.map((page) => drawnImageBytes(doc, page)),
  };
}

/** Problemas del PDF frente a lo esperado; vacío = válido. */
export function pdfProblems(inspection: PdfInspection, expected: PdfExpectations = DEFAULT_PDF_EXPECTATIONS): string[] {
  const problems: string[] = [];
  if (!inspection.header.startsWith('%PDF-')) problems.push(`cabecera inválida: ${JSON.stringify(inspection.header)}`);
  if (inspection.bytes <= 0) problems.push('el archivo está vacío');
  else if (inspection.bytes < expected.minBytes) problems.push(`tamaño ${inspection.bytes} B < ${expected.minBytes} B`);
  if (inspection.pages < expected.minPages) problems.push(`páginas ${inspection.pages} < ${expected.minPages}`);
  if (inspection.a4Pages !== inspection.pages) problems.push(`solo ${inspection.a4Pages} de ${inspection.pages} páginas son A4 vertical`);
  const empty = inspection.imageBytesPerPage.flatMap((size, index) => (size < expected.minImageBytesPerPage ? [index + 1] : []));
  if (empty.length) problems.push(`páginas sin contenido de imagen suficiente: ${empty.join(', ')}`);
  return problems;
}
