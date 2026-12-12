import { useSyncExternalStore } from 'react';

/**
 * Dirección de la empresa al pie de la hoja (850 px, 40 de margen a cada lado): en las páginas, junto al número; en la
 * portada, tras el resto del contacto. Regla única del PDF y de la vista previa de «Empresa y marca»: una línea si cabe; si
 * no, dos como mucho, y lo que sobra se recorta con «…». El recorte va en el texto porque html2canvas no dibuja
 * `text-overflow` y `overflow: hidden` le corta las letras.
 */
const CONTENT_WIDTH = 850 - 2 * 40;
/** `ml-4` entre la dirección y lo que tiene al lado. */
const GAP = 16;
/** Sitio del número de página al repartir en líneas: el mismo en todas, para que no cambie el corte con «Página 10 de 12». */
const COUNTER_WIDTH = 96;
/** Portada: icono con su separación, y hueco entre datos de contacto. */
const COVER_ICON = 24 + 6;
const COVER_GAP = 20;
const MIN_WIDTH = 120;
const MAX_LINES = 2;
const ELLIPSIS = '…';

export type MeasureText = (text: string, fontSize: number) => number;

/** `font-sans font-bold` (tailwind.config.js), como el pie. */
const font = (fontSize: number) => `bold ${fontSize}px Inter, sans-serif`;
let context: CanvasRenderingContext2D | null | undefined;
const measureInDocumentFont: MeasureText = (text, fontSize) => {
  if (context === undefined) context = typeof document === 'undefined' ? null : document.createElement('canvas').getContext('2d');
  // Sin navegador (pruebas que pintan a texto): el ancho medio de una letra en negrita.
  if (!context) return text.length * fontSize * 0.56;
  context.font = font(fontSize);
  return context.measureText(text).width;
};

type Measure = (text: string) => number;

/** El comienzo más largo de `text` que cabe; al menos una letra. */
function fittingStart(text: string, width: number, measure: Measure): string {
  const letters = Array.from(text);
  let low = 1, high = letters.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (measure(letters.slice(0, middle).join('')) <= width) low = middle; else high = middle - 1;
  }
  return letters.slice(0, low).join('');
}

/** Corta por palabras (una más larga que la línea, por letras) y deja el resto para la siguiente. */
function takeLine(text: string, width: number, measure: Measure): [line: string, rest: string] {
  if (measure(text) <= width) return [text, ''];
  const start = fittingStart(text, width, measure);
  const space = text[start.length] === ' ' ? start.length : start.lastIndexOf(' ');
  const end = space > 0 ? space : start.length;
  return [text.slice(0, end).trimEnd(), text.slice(end).trimStart()];
}

/** Una sola línea, idéntica al texto, si cabe en `oneLine`; si no, hasta dos de `width`. */
function splitAddress(address: string, oneLine: number, width: number, measure: Measure): string[] {
  if (measure(address) <= oneLine) return [address];
  const lines: string[] = [];
  let rest = address.replace(/\s+/g, ' ').trim();
  while (rest && lines.length < MAX_LINES - 1) {
    const [line, remaining] = takeLine(rest, width, measure);
    lines.push(line);
    rest = remaining;
  }
  if (!rest) return lines;
  if (measure(rest) <= width) return [...lines, rest];
  const [last] = takeLine(rest, width - measure(ELLIPSIS), measure);
  return [...lines, last.replace(/[\s,;:|.-]+$/, '') + ELLIPSIS];
}

/** Pie de las páginas (`PDFFooter`, 10 px). */
export function footerAddressLines(address: string, pageCounter: string, measureText: MeasureText = measureInDocumentFont): string[] {
  const measure = (text: string) => measureText(text, 10);
  const counter = measure(pageCounter);
  const room = (counterWidth: number) => CONTENT_WIDTH - GAP - counterWidth;
  return splitAddress(address, room(counter), Math.max(MIN_WIDTH, room(Math.max(COUNTER_WIDTH, counter))), measure);
}

/** Usuario de Instagram con una sola «@»; sin usuario, nada (tampoco la «@»). */
export const instagramHandle = (stored: string): string => { const name = stored.trim().replace(/^@+/, ''); return name && `@${name}`; };

/** Pie de la portada (`PDFCoverPage`, 11 px): solo el primer tramo de la dirección, a la derecha de `contact`. */
export function coverAddressLines(address: string, contactTexts: string[], measureText: MeasureText = measureInDocumentFont): string[] {
  // Un dato vacío no ocupa sitio: tampoco se pinta su icono.
  const contact = contactTexts.filter(Boolean);
  const measure = (text: string) => measureText(text, 11);
  const room = CONTENT_WIDTH - COVER_ICON - contact.reduce((total, text) => total + COVER_ICON + measure(text), COVER_GAP * Math.max(0, contact.length - 1));
  return splitAddress(address.split('|')[0] || address, room, Math.max(MIN_WIDTH, room - GAP), measure);
}

const subscribe = (changed: () => void) => {
  const fonts = typeof document === 'undefined' ? undefined : document.fonts;
  fonts?.addEventListener('loadingdone', changed);
  return () => fonts?.removeEventListener('loadingdone', changed);
};
const documentFontLoaded = () => (typeof document !== 'undefined' && document.fonts ? document.fonts.check(font(10)) : true);

/** Vuelve a pintar cuando termina de cargar la letra del documento: con otra, las medidas no valen. */
export function useDocumentFont(): void {
  useSyncExternalStore(subscribe, documentFontLoaded, () => true);
}
