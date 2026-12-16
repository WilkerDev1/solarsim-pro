/**
 * Campos de una cotización que una API o un cliente anteriores no conocen y descartan en silencio («solo locales» para
 * ellos): `dismissedSourceDocuments` (la 2.10.0), `alsoSeparate` de cada adjunto (la 2.10.1), `design.stampId` (la 2.18.0)
 * y `hidePrice` de cada línea (la 2.19.1) (docs/QUOTATIONS.md#campos-solo-locales). La API declara los dos primeros en
 * `GET /api/quotations` (`localOnlyFieldsStored`) y usa todos (aquí abajo) para no bloquear el cambio de estado de un
 * cliente anterior. `design.stampId` y `hidePrice` no se declaran: el cliente no conserva copia local de ellos, así que
 * exigen desplegar la API antes que el cliente (docs/QUOTATIONS.md#precio-oculto-por-línea).
 */
import type { QuotationContent } from './types.js';

export const LOCAL_ONLY_FIELDS = ['alsoSeparate', 'dismissedSourceDocuments'] as const;
/**
 * `stored` sin los campos solo locales que faltan en `incoming` (los adjuntos se emparejan por id). Si un PUT de una
 * cotización bloqueada coincide con esto salvo el estado, solo difiere de lo guardado en que un cliente que no conoce
 * esos campos los dejó fuera: es un cambio de estado puro. Nunca muta la entrada.
 */
export function withoutLocalOnlyMissingIn(stored: QuotationContent, incoming: QuotationContent): QuotationContent {
  let out: QuotationContent = stored;
  if (stored.dismissedSourceDocuments !== undefined && incoming.dismissedSourceDocuments === undefined) {
    const { dismissedSourceDocuments: _missing, ...rest } = stored;
    out = rest;
  }
  if (stored.design?.stampId !== undefined && incoming.design?.stampId === undefined) {
    const { stampId: _missing, ...design } = stored.design;
    out = { ...out, design };
  }
  const incomingLines = new Map((incoming.items ?? []).map((line) => [line.id, line]));
  const lineLacks = (id: string) => { const theirs = incomingLines.get(id); return !!theirs && theirs.hidePrice === undefined; };
  if ((stored.items ?? []).some((line) => line.hidePrice !== undefined && lineLacks(line.id))) {
    out = {
      ...out,
      items: stored.items.map((line) => {
        if (line.hidePrice === undefined || !lineLacks(line.id)) return line;
        const { hidePrice: _missing, ...rest } = line;
        return rest;
      }),
    };
  }
  const incomingAttachments = new Map((incoming.attachments ?? []).map((a) => [a.id, a]));
  const lacks = (id: string) => { const theirs = incomingAttachments.get(id); return !!theirs && theirs.alsoSeparate === undefined; };
  if ((stored.attachments ?? []).some((a) => a.alsoSeparate !== undefined && lacks(a.id))) {
    out = {
      ...out,
      attachments: stored.attachments.map((a) => {
        if (a.alsoSeparate === undefined || !lacks(a.id)) return a;
        const { alsoSeparate: _missing, ...rest } = a;
        return rest;
      }),
    };
  }
  return out;
}
