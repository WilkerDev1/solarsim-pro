import { createContext, useContext } from 'react';

/**
 * Cómo se dibujan las páginas del documento. `static: true` cuando se capturan fuera de pantalla para generar el PDF sin la
 * vista montada (`ProposalPdfRenderHost`): los gráficos se pintan sin animación, así la captura no los toma a medias.
 */
export interface PdfRenderMode {
  static: boolean;
}

export const PdfRenderContext = createContext<PdfRenderMode>({ static: false });

export const usePdfRenderStatic = (): boolean => useContext(PdfRenderContext).static;
