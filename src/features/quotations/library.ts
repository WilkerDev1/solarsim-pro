import {
  defaultQuotationTemplate, freezePrintedDesign, isQuotationContentLocked, selectedQuotationSignature, selectedQuotationStamp,
  type QuotationContent, type QuotationDesign, type QuotationPrintedSignature,
} from '../../../shared/quotations';
import type { QuotationSignature, QuotationTemplate } from '../../types/quotationLibrary';

/** Firma de la biblioteca que imprimiría un borrador (la elegida o la predeterminada), solo con `showSignature`. */
export function quotationSignatureFor(design: QuotationDesign, signatures: readonly QuotationSignature[]): QuotationSignature | null {
  return selectedQuotationSignature(design, signatures);
}

/**
 * Sello que imprimiría un borrador con `showStamp`: el suyo (`stampId`, una cotización importada con otro emisor), el
 * predeterminado de la organización (p. ej. el logo de Electsun importado como sello) o, si no hay, el del membrete que la emitió (`stampForIssuer`).
 */
export function quotationStampFor(design: QuotationDesign, signatures: readonly QuotationSignature[], issuerSeal: string | null): string | null {
  if (!design.showStamp) return null;
  return selectedQuotationStamp(design, signatures)?.image ?? issuerSeal ?? null;
}

/**
 * Firma que imprime la cotización. Un borrador sigue la selección en la biblioteca y, sin ninguna, la firma provisional
 * de fábrica (`provisionalImage`, solo Electsun) con el vendedor bajo la raya; una bloqueada (emitida, aceptada…) solo
 * su copia fija `design.signature` y, sin copia, ninguna (bajo la raya, el vendedor, como antes de las firmas).
 */
export function printedSignature(
  content: Pick<QuotationContent, 'status' | 'design'> & { seller?: string }, signatures: readonly QuotationSignature[], provisionalImage: string | null = null,
): QuotationPrintedSignature | null {
  if (!content.design.showSignature) return null;
  if (isQuotationContentLocked(content.status)) return content.design.signature ?? null;
  const signer = quotationSignatureFor(content.design, signatures);
  if (signer) return { name: signer.name, role: signer.role, image: signer.image };
  return provisionalImage ? { name: content.seller ?? '', role: '', image: provisionalImage } : null;
}

/**
 * Sello que imprime la cotización: en borrador, el de la biblioteca, el del membrete o el provisional de fábrica
 * (`provisionalSeal`, solo Electsun); bloqueada, su copia o el del membrete (nunca el provisional: se fija al emitir).
 */
export function printedStamp(
  content: Pick<QuotationContent, 'status' | 'design'>, signatures: readonly QuotationSignature[], issuerSeal: string | null, provisionalSeal: string | null = null,
): string | null {
  if (!content.design.showStamp) return null;
  if (isQuotationContentLocked(content.status)) return content.design.stampImage || issuerSeal || null;
  return quotationStampFor(content.design, signatures, issuerSeal) ?? provisionalSeal ?? null;
}

/**
 * Diseño de un borrador que se emite (sale de borrador): la copia fija de la biblioteca (`freezePrintedDesign`) y, si
 * el borrador imprimía la firma o el sello provisionales de fábrica, también su copia. Así la cotización emitida
 * conserva lo que mostró aunque luego se suban una firma o un sello reales, y nunca se reescribe hacia atrás.
 */
export function frozenDesignOnIssue(
  content: Pick<QuotationContent, 'design' | 'seller'>, signatures: readonly QuotationSignature[],
  issuerSeal: string | null, provisional: { stamp: string | null; signature: string | null },
): QuotationDesign {
  const design = freezePrintedDesign(content.design, signatures);
  const draft = { status: 'draft' as const, design: content.design, seller: content.seller };
  const signer = design.signature ? null : printedSignature(draft, signatures, provisional.signature);
  const stamp = design.stampImage || issuerSeal ? null : printedStamp(draft, signatures, issuerSeal, provisional.stamp);
  return { ...design, ...(signer ? { signature: signer } : {}), ...(stamp ? { stampImage: stamp } : {}) };
}

/** Plantilla que reciben las cotizaciones nuevas. */
export function newQuotationTemplate(templates: readonly QuotationTemplate[]): QuotationTemplate | undefined { return defaultQuotationTemplate(templates); }

export const ACCENT_SWATCHES: readonly { value: string; label: string }[] = [
  { value: '#087b58', label: 'Verde Electsun' },
  { value: '#1f3fb4', label: 'Azul' },
  { value: '#182230', label: 'Grafito' },
  { value: '#b4541f', label: 'Terracota' },
  { value: '#6d28d9', label: 'Violeta' },
];
