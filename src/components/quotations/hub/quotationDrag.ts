/**
 * Arrastre de cotizaciones a carpetas (dock lateral y filas de la lista). Usa su propio tipo MIME y nunca el texto plano,
 * que es lo que el dock de Inicio lee como id de propuesta: así ninguno de los dos toma por suyo lo que arrastra el otro.
 */
export const QUOTATION_DRAG_MIME = 'application/x-solarsim-quotation';

/** Inicia el arrastre de una cotización (solo el tipo propio; se mueve, no se copia). */
export function writeQuotationDrag(dataTransfer: DataTransfer, id: string): void {
  dataTransfer.setData(QUOTATION_DRAG_MIME, id);
  dataTransfer.effectAllowed = 'move';
}

/** Durante `dragover` el navegador solo deja ver los tipos: ¿es una cotización? */
export function hasQuotationDrag(dataTransfer: Pick<DataTransfer, 'types'>): boolean {
  return Array.from(dataTransfer.types ?? []).includes(QUOTATION_DRAG_MIME);
}

/** Id de la cotización soltada, o null si lo soltado no es una cotización (p. ej. una propuesta de Inicio). */
export function readQuotationDrag(dataTransfer: Pick<DataTransfer, 'types' | 'getData'>): string | null {
  if (!hasQuotationDrag(dataTransfer)) return null;
  return dataTransfer.getData(QUOTATION_DRAG_MIME) || null;
}
