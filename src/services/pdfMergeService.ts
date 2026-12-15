const load = async (buffer: ArrayBuffer) =>
  (await import('pdf-lib')).PDFDocument.load(buffer, { ignoreEncryption: true, throwOnInvalidObject: false });

/** URL temporal de un PDF en memoria; se libera pasados `ttlMs`. */
function pdfUrl(bytes: Uint8Array | ArrayBuffer, ttlMs: number): string {
  // `BlobPart` respeta el desplazamiento y la longitud de la vista.
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'application/pdf' }));
  setTimeout(() => URL.revokeObjectURL(url), ttlMs);
  return url;
}

/** Inspecciona y fusiona PDF externos (fichas técnicas, planos, certificaciones) con la propuesta generada. */
export class PDFMergeService {
  static async getPdfPageCount(source: File | ArrayBuffer): Promise<number> {
    try {
      return (await load(source instanceof File ? await source.arrayBuffer() : source)).getPageCount();
    } catch (err) {
      console.warn('Advertencia al leer páginas con pdf-lib (usando 1 por defecto):', err);
      return 1;
    }
  }

  /** Copia las páginas vectoriales de los anexos tras la propuesta e informa cuáles se incorporaron y cuáles fallaron. */
  static async mergeProposalWithAttachmentsDetailed(
    proposalBuffer: ArrayBuffer,
    attachments: { name: string; buffer: ArrayBuffer }[],
  ): Promise<{ bytes: Uint8Array; mergedNames: string[]; failedNames: string[] }> {
    const mergedNames: string[] = [];
    const failedNames: string[] = [];
    try {
      const merged = await load(proposalBuffer);
      for (const { name, buffer } of attachments) {
        try {
          const annex = await load(buffer);
          (await merged.copyPages(annex, annex.getPageIndices())).forEach((page) => merged.addPage(page));
          mergedNames.push(name);
        } catch (err) {
          failedNames.push(name);
          console.error(`Error fusionando el documento adjunto ${name}:`, err);
        }
      }
      return { bytes: await merged.save(), mergedNames, failedNames };
    } catch (err) {
      console.error('Error general en mergeProposalWithAttachments, exportando original sin anexos:', err);
      return { bytes: new Uint8Array(proposalBuffer), mergedNames: [], failedNames: attachments.map((a) => a.name) };
    }
  }

  /** Copia las páginas vectoriales de los anexos tras la propuesta, sin perder resolución, texto ni enlaces. */
  static async mergeProposalWithAttachments(proposalBuffer: ArrayBuffer, attachments: { name: string; buffer: ArrayBuffer }[]): Promise<Uint8Array> {
    return (await this.mergeProposalWithAttachmentsDetailed(proposalBuffer, attachments)).bytes;
  }

  /** Descarga los bytes como archivo PDF en el navegador. */
  static downloadPdfBytes(bytes: Uint8Array, fileName: string): void {
    const link = document.createElement('a');
    link.href = pdfUrl(bytes, 1000);
    link.download = fileName.endsWith('.pdf') ? fileName : `${fileName}.pdf`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  }

  /** Abre el PDF en una nueva pestaña para previsualizarlo. */
  static previewPdfBytes(bytes: Uint8Array | ArrayBuffer): void {
    window.open(pdfUrl(bytes, 10000), '_blank');
  }
}
