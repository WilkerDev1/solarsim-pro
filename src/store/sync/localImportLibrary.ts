/**
 * Firmas, sellos y plantillas de un espacio sin cuenta: qué usa cada cotización y si lo que Electsun tiene con el mismo id es
 * lo mismo. Puro. Lo usan la importación (`localImport.ts`) y la copia `.json` (`localWorkspaceBackup.ts`).
 */
import { assetRef, isAssetRef } from '../../../shared/documentAssets';
import {
  isQuotationContentLocked, selectedQuotationSignature, selectedQuotationStamp, validateQuotationSignature, validateQuotationTemplate,
  type QuotationSignature, type QuotationTemplate,
} from '../../../shared/quotations';
import { printedStamp } from '../../features/quotations/library';
import type { QuotationRecord } from '../../types/quotation';
import type { LibraryKind } from '../../types/quotationLibrary';
import { sha256HexSync } from '../../utils/sha256';
import { contentEqual } from './projectDifferences';
import { derivedUuid } from './workspaceMerge';

const imageRef = (image: string) => (isAssetRef(image) ? image : assetRef(sha256HexSync(image)));
/** La misma imagen: aquí es un data URL y, una vez subida, su referencia `asset:sha256:`. */
export const sameImage = (a: string, b: string): boolean => a === b || (isAssetRef(a) !== isAssetRef(b) && imageRef(a) === imageRef(b));

/** Contenido comparable: sin id, fechas ni la marca de predeterminada (es de cada biblioteca), con la imagen por su referencia. */
function contentOf(kind: LibraryKind, item: QuotationSignature | QuotationTemplate): object {
  const valid = kind === 'signatures' ? validateQuotationSignature(item) : validateQuotationTemplate(item);
  const { isDefault: _default, ...content } = valid.ok ? valid.value : item;
  return 'image' in content ? { ...content, image: imageRef(content.image) } : content;
}

/**
 * Id con el que entra `item`: el suyo, salvo que Electsun lo use para otro contenido. Entonces sale del anterior y del
 * contenido, así que repetir la importación, aquí o en otro equipo, da el mismo.
 */
export function libraryImportId<T extends QuotationSignature | QuotationTemplate>(kind: LibraryKind, item: T, existing: ReadonlyMap<string, T>): string {
  let id = item.id;
  if (!existing.has(id)) return id;
  const content = contentOf(kind, item);
  for (let other = existing.get(id); other && !contentEqual(contentOf(kind, other), content); other = existing.get(id))
    id = `${kind === 'signatures' ? 'sig' : 'tpl'}-${derivedUuid(`local|${id}|${JSON.stringify(content)}`)}`;
  return id;
}

/**
 * Cotizaciones que nombran en `design.stampId` el sello que imprimen, sea el predeterminado de su espacio, el elegido, la copia
 * fija de una emitida o el del membrete (`issuerSeal`): fuera de ese espacio nada de eso las sigue. `signatures` añade los que
 * no estaban en la biblioteca. Un sello que la biblioteca no admite (no es una imagen válida) queda sin nombrar.
 */
export function withOwnStamps(quotations: readonly QuotationRecord[], signatures: readonly QuotationSignature[], issuerSeal: (quotation: QuotationRecord) => string | null): { quotations: QuotationRecord[]; signatures: QuotationSignature[] } {
  const library = [...signatures];
  return {
    signatures: library,
    quotations: quotations.map((quotation) => {
      const { status, design, createdAt } = quotation;
      const image = design && printedStamp(quotation, library, issuerSeal(quotation));
      if (!image) return quotation;
      const locked = isQuotationContentLocked(status);
      let stamp = (locked ? null : selectedQuotationStamp(design, library)) ?? library.find((item) => item.kind === 'stamp' && sameImage(item.image, image));
      if (!stamp) {
        const content = validateQuotationSignature({ kind: 'stamp', name: 'Sello importado', role: '', image, isDefault: false });
        if (!content.ok) return quotation;
        stamp = { ...content.value, id: `sig-${derivedUuid(`local|sello|${imageRef(image)}`)}`, version: 0, baseVersion: 0, createdById: '', createdBy: '', createdAt, updatedAt: createdAt };
        library.push(stamp);
      }
      return { ...quotation, design: { ...design, stampId: stamp.id, ...(locked ? { stampImage: image } : {}) } };
    }),
  };
}

/** Lo que imprimen o nombran estas cotizaciones: firma (elegida o predeterminada), sello (el suyo o el predeterminado), plantilla y la firma de esta. */
export function libraryInUse(quotations: readonly Pick<QuotationRecord, 'status' | 'design'>[], signatures: readonly QuotationSignature[], templates: readonly QuotationTemplate[]): { signatures: Set<string>; templates: Set<string> } {
  const used = { signatures: new Set<string | undefined>(), templates: new Set<string | undefined>() };
  for (const { status, design } of quotations) {
    if (!design) continue;
    used.templates.add(design.templateId);
    used.signatures.add(design.signatureId);
    if (design.showStamp) used.signatures.add(design.stampId);
    // Una emitida imprime su copia fija, no la biblioteca.
    if (isQuotationContentLocked(status)) continue;
    used.signatures.add(selectedQuotationSignature(design, signatures)?.id);
    used.signatures.add(selectedQuotationStamp(design, signatures)?.id);
  }
  for (const template of templates) if (used.templates.has(template.id)) used.signatures.add(template.design?.signatureId);
  const known = (items: readonly { id: string }[], ids: ReadonlySet<string | undefined>) => new Set(items.map((item) => item.id).filter((id) => ids.has(id)));
  return { signatures: known(signatures, used.signatures), templates: known(templates, used.templates) };
}
