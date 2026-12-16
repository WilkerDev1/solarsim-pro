/**
 * Edición pura del contenido de una cotización (docs/QUOTATION_EDITOR.md). Cada función recibe un `QuotationContent`
 * y devuelve uno nuevo sin mutar la entrada; si no hay nada que cambiar devuelve la misma referencia. No lee el store
 * ni valida: el store valida con `validateQuotationContent` al guardar (`updateQuotationRecord`). Los ids nuevos
 * salen del generador inyectado (`newId`) para que las pruebas sean deterministas.
 */
import { QUOTATION_LIMITS, convertCents, formatExchangeRate, withAttachmentDestinations } from '../../shared/quotations';
import type {
  AttachmentDestinations, QuotationAttachment, QuotationContent, QuotationCurrency, QuotationDesign, QuotationDiscount, QuotationIssuer, QuotationLine, QuotationPrintedClient,
  QuotationRecipientRole,
} from '../../shared/quotations';
import type { ClientRole } from '../../shared/clients';

export type IdFactory = () => string;

export const DEFAULT_LINE_UNIT = 'UD';

/** Datos del documento que se editan como campos sueltos (el estado nunca: lo cambia `setQuotationStatus`). */
export type QuotationDocumentFields = Pick<QuotationContent, 'issueDate' | 'validUntil' | 'seller' | 'projectLabel' | 'notes' | 'paymentTerms'>;
const DOCUMENT_FIELDS: readonly (keyof QuotationDocumentFields)[] = ['issueDate', 'validUntil', 'seller', 'projectLabel', 'notes', 'paymentTerms'];
const CLIENT_FIELDS = ['name', 'attention', 'taxId', 'phone', 'email', 'address'] as const satisfies readonly (keyof QuotationPrintedClient)[];

type LineEdit = Partial<Omit<QuotationLine, 'id'>>;

/**
 * Una línea descriptiva nunca tiene precio, descuento, ITBIS ni precio oculto, y `hidePrice` solo existe como `true`
 * (lo mismo normaliza la validación).
 */
const normalizeLine = (line: QuotationLine): QuotationLine => {
  const { hidePrice, ...rest } = line;
  if (line.kind === 'detail') return { ...rest, unitPriceCents: 0, discountPct: 0, taxable: false };
  return hidePrice === true ? line : rest;
};

const withItems = (content: QuotationContent, items: QuotationLine[]): QuotationContent => ({ ...content, items });
const withDiscounts = (content: QuotationContent, discounts: QuotationDiscount[]): QuotationContent => ({ ...content, discounts });

export function addItemLine(content: QuotationContent, newId: IdFactory, init: Partial<Omit<QuotationLine, 'id' | 'kind'>> = {}): QuotationContent {
  const line: QuotationLine = { id: newId(), kind: 'item', description: '', quantity: 1, unit: DEFAULT_LINE_UNIT, unitPriceCents: 0, discountPct: 0, taxable: true, ...init };
  return withItems(content, [...content.items, line]);
}

export function addDetailLine(content: QuotationContent, newId: IdFactory, description = ''): QuotationContent {
  const line: QuotationLine = { id: newId(), kind: 'detail', description, quantity: 0, unit: '', unitPriceCents: 0, discountPct: 0, taxable: false };
  return withItems(content, [...content.items, line]);
}

/** Añade una línea ya armada (p. ej. la del catálogo de equipos). */
export function appendLine(content: QuotationContent, line: QuotationLine): QuotationContent {
  return withItems(content, [...content.items, normalizeLine({ ...line })]);
}

export function updateLine(content: QuotationContent, lineId: string, patch: LineEdit): QuotationContent {
  const index = content.items.findIndex((line) => line.id === lineId);
  if (index < 0) return content;
  const { id: _id, ...rest } = patch as LineEdit & { id?: string };
  const items = [...content.items];
  items[index] = normalizeLine({ ...items[index], ...rest, id: lineId });
  return withItems(content, items);
}

export function removeLine(content: QuotationContent, lineId: string): QuotationContent {
  return content.items.some((line) => line.id === lineId) ? withItems(content, content.items.filter((line) => line.id !== lineId)) : content;
}

/** Copia la línea justo debajo de ella, con id nuevo. */
export function duplicateLine(content: QuotationContent, lineId: string, newId: IdFactory): QuotationContent {
  const index = content.items.findIndex((line) => line.id === lineId);
  if (index < 0) return content;
  const items = [...content.items];
  items.splice(index + 1, 0, { ...items[index], id: newId() });
  return withItems(content, items);
}

/** Sube (-1) o baja (+1) una línea; en los extremos no cambia nada. */
export function moveLine(content: QuotationContent, lineId: string, offset: -1 | 1): QuotationContent {
  const index = content.items.findIndex((line) => line.id === lineId);
  const target = index + offset;
  if (index < 0 || target < 0 || target >= content.items.length) return content;
  const items = [...content.items];
  [items[index], items[target]] = [items[target], items[index]];
  return withItems(content, items);
}

export function addDiscount(content: QuotationContent, newId: IdFactory, type: QuotationDiscount['type'] = 'percentage'): QuotationContent {
  return withDiscounts(content, [...content.discounts, { id: newId(), label: '', type, value: 0 }]);
}

/** Cambiar el tipo reinicia el valor: un 10 % no son 10 centavos. */
export function updateDiscount(content: QuotationContent, discountId: string, patch: Partial<Omit<QuotationDiscount, 'id'>>): QuotationContent {
  const index = content.discounts.findIndex((discount) => discount.id === discountId);
  if (index < 0) return content;
  const current = content.discounts[index];
  const retyped = patch.type !== undefined && patch.type !== current.type;
  const discounts = [...content.discounts];
  discounts[index] = {
    id: discountId,
    label: patch.label ?? current.label,
    type: patch.type ?? current.type,
    value: retyped ? (patch.value ?? 0) : (patch.value ?? current.value),
  };
  return withDiscounts(content, discounts);
}

export function removeDiscount(content: QuotationContent, discountId: string): QuotationContent {
  return content.discounts.some((d) => d.id === discountId) ? withDiscounts(content, content.discounts.filter((d) => d.id !== discountId)) : content;
}

/** Fechas, vendedor, proyecto, notas y condiciones; ignora cualquier otra clave (el estado, los importes…). */
export function setDocumentFields(content: QuotationContent, patch: Partial<QuotationDocumentFields>): QuotationContent {
  const next = { ...content };
  let changed = false;
  for (const key of DOCUMENT_FIELDS) {
    if (!(key in patch) || patch[key] === undefined || patch[key] === content[key]) continue;
    (next as Record<string, unknown>)[key] = patch[key];
    changed = true;
  }
  return changed ? next : content;
}

/** Datos del cliente tal como se imprimen. Nunca toca el enlace `clientId`. */
export function setPrintedClient(content: QuotationContent, patch: Partial<QuotationPrintedClient>): QuotationContent {
  const client = { ...content.client };
  let changed = false;
  for (const key of CLIENT_FIELDS) {
    const value = patch[key];
    if (value === undefined || value === client[key]) continue;
    client[key] = value;
    changed = true;
  }
  return changed ? { ...content, client } : content;
}

/**
 * A quién va dirigida (cliente o proveedor): solo cambia la etiqueta del bloque del destinatario en la hoja. Nunca toca
 * los datos impresos ni el enlace.
 */
export function setRecipientRole(content: QuotationContent, role: QuotationRecipientRole): QuotationContent {
  return content.client.role === role ? content : { ...content, client: { ...content.client, role } };
}

/** Logo impreso del destinatario: '' lo quita de esta cotización (la ficha del directorio no cambia). */
export function setRecipientLogo(content: QuotationContent, logo: string): QuotationContent {
  if ((content.client.logo ?? '') === logo) return content;
  const { logo: _previous, ...client } = content.client;
  return { ...content, client: logo ? { ...client, logo } : client };
}

/**
 * Copia explícita de un registro del directorio (cliente o proveedor) a los datos impresos (docs/CLIENTS.md); la atención
 * queda vacía. El logo se copia tal cual (en línea o referencia del servidor): cambiar la ficha después no reescribe la
 * cotización. Un registro con los dos roles conserva a quién iba dirigida (`currentRole`; si no había, a un cliente).
 */
export function printedClientFromDirectory(
  client: { name: string; taxId?: string; phone?: string; email?: string; address?: string; role?: ClientRole; logo?: string },
  currentRole?: QuotationRecipientRole,
): QuotationPrintedClient {
  const role: QuotationRecipientRole = client.role === 'proveedor' ? 'proveedor' : client.role === 'ambos' ? currentRole ?? 'cliente' : 'cliente';
  return {
    name: client.name ?? '', attention: '', taxId: client.taxId ?? '', phone: client.phone ?? '', email: client.email ?? '', address: client.address ?? '',
    role, ...(client.logo ? { logo: client.logo } : {}),
  };
}

/** Elegir un registro del directorio: sus datos impresos, su rol y su logo (o ninguno) reemplazan a los anteriores. */
export function setPrintedClientFromDirectory(content: QuotationContent, client: Parameters<typeof printedClientFromDirectory>[0]): QuotationContent {
  const printed = printedClientFromDirectory(client, content.client.role);
  return setRecipientLogo(setRecipientRole(setPrintedClient(content, printed), printed.role!), printed.logo ?? '');
}

/**
 * Cambia la moneda del documento convirtiendo precios unitarios y descuentos fijos con la tasa del documento
 * (`convertCents`, half-up). Los porcentajes no cambian. DOP→USD redondea a centavos de dólar, así que volver a DOP
 * puede diferir hasta media tasa en centavos; USD→DOP→USD es exacto.
 */
export function changeCurrency(content: QuotationContent, currency: QuotationCurrency): QuotationContent {
  if (content.currency === currency) return content;
  const convert = (cents: number) => convertCents(cents, content.currency, currency, content.exchangeRate);
  return {
    ...content,
    currency,
    items: content.items.map((line) => (line.kind === 'item' ? { ...line, unitPriceCents: convert(line.unitPriceCents) } : line)),
    discounts: content.discounts.map((discount) => (discount.type === 'fixed' ? { ...discount, value: convert(discount.value) } : discount)),
  };
}

const CURRENCY_LABELS: Record<QuotationCurrency, string> = { DOP: 'pesos dominicanos (RD$)', USD: 'dólares (US$)' };

/**
 * Qué supone cambiar a `currency`: hay que confirmarlo si hay importes que convertir (líneas con precio o descuentos
 * fijos); el mensaje dice a qué moneda, con qué tasa y que los importes se convierten y redondean a centavos.
 */
export function currencyChangeSummary(content: QuotationContent, currency: QuotationCurrency): { needsConfirmation: boolean; message: string } {
  const priced = content.items.filter((line) => line.kind === 'item' && line.unitPriceCents > 0).length;
  const fixed = content.discounts.filter((discount) => discount.type === 'fixed' && discount.value > 0).length;
  const parts = [priced ? `${priced} ${priced === 1 ? 'precio' : 'precios'}` : '', fixed ? `${fixed} ${fixed === 1 ? 'descuento fijo' : 'descuentos fijos'}` : ''].filter(Boolean);
  return {
    needsConfirmation: parts.length > 0,
    message: `La cotización pasará a ${CURRENCY_LABELS[currency]}. Se convertirán ${parts.join(' y ') || 'los importes'} con la tasa del documento (US$ 1 = RD$ ${formatExchangeRate(content.exchangeRate)}) y se redondearán a centavos; volver a la moneda anterior puede no dar los mismos importes.`,
  };
}

/** Reemplaza los datos impresos del emisor (p. ej. «Actualizar desde el membrete»). El sello que traía era del anterior. */
export function setIssuer(content: QuotationContent, issuer: QuotationIssuer): QuotationContent {
  const { stampId: _stamp, ...design } = content.design;
  return { ...content, issuer: { ...issuer }, design };
}

/** Cambia la tasa (DOP por USD) sin tocar importes. */
export function setExchangeRate(content: QuotationContent, exchangeRate: number): QuotationContent {
  return content.exchangeRate === exchangeRate ? content : { ...content, exchangeRate };
}

/** Cambia el diseño (plantilla, disposición, acento, tipografía, firma y sello). Elegir otra firma o tipografía a mano conserva el enlace a la plantilla. */
export function setDesign(content: QuotationContent, patch: Partial<QuotationDesign>): QuotationContent {
  const design = { ...content.design, ...patch };
  for (const key of ['templateId', 'signatureId', 'stampId'] as const) if (key in patch && !patch[key]) delete design[key];
  return { ...content, design };
}

/** Añade adjuntos al final; los de un id ya presente no se repiten. */
export function addAttachments(content: QuotationContent, attachments: readonly QuotationAttachment[]): QuotationContent {
  const ids = new Set(content.attachments.map((a) => a.id));
  const fresh = attachments.filter((a) => !ids.has(a.id) && !!ids.add(a.id));
  return fresh.length ? { ...content, attachments: [...content.attachments, ...fresh] } : content;
}

export function updateAttachment(content: QuotationContent, id: string, patch: Partial<Pick<QuotationAttachment, 'title' | 'mode'>>): QuotationContent {
  let changed = false;
  const attachments = content.attachments.map((a) => {
    if (a.id !== id || Object.entries(patch).every(([key, value]) => a[key as keyof QuotationAttachment] === value)) return a;
    changed = true;
    const next = { ...a, ...patch };
    // `alsoSeparate` solo existe dentro del PDF: pasar a `related` lo suelta.
    if (next.mode === 'related' && next.alsoSeparate !== undefined) delete next.alsoSeparate;
    return next;
  });
  return changed ? { ...content, attachments } : content;
}

/**
 * Fija los destinos de un adjunto («Dentro del PDF», «Archivo aparte en el correo»). Sin ninguno no cambia nada: la
 * regla «al menos uno» la dice la pestaña antes de llamar.
 */
export function setAttachmentDestinations(content: QuotationContent, id: string, destinations: AttachmentDestinations): QuotationContent {
  let changed = false;
  const attachments = content.attachments.map((a) => {
    if (a.id !== id) return a;
    const next = withAttachmentDestinations(a, destinations);
    if (!next || (next.mode === a.mode && next.alsoSeparate === a.alsoSeparate)) return a;
    changed = true;
    return next;
  });
  return changed ? { ...content, attachments } : content;
}

export function removeAttachment(content: QuotationContent, id: string): QuotationContent {
  return content.attachments.some((a) => a.id === id) ? { ...content, attachments: content.attachments.filter((a) => a.id !== id) } : content;
}

export const moveAttachment = (content: QuotationContent, id: string, offset: -1 | 1): QuotationContent => moveAttachmentAmong(content, id, offset, content.attachments.map((a) => a.id));

/**
 * Enlaza la cotización con una propuesta de origen (`sourceProjectId`) o, con `null`, quita el enlace. Solo el enlace:
 * no importa ni reescribe líneas, cliente ni importes (eso es «Crear cotización desde una propuesta»).
 */
export function setSourceProject(content: QuotationContent, projectId: string | null): QuotationContent {
  if ((content.sourceProjectId ?? null) === (projectId || null)) return content;
  const { sourceProjectId: _previous, ...rest } = content;
  return projectId ? { ...rest, sourceProjectId: projectId } : rest;
}

/**
 * Mueve un adjunto un puesto entre los de su grupo (`memberIds`: los de la propuesta o los demás), saltando los del
 * otro grupo: en la pestaña cada grupo se ordena por separado, pero el PDF sigue el orden de la lista completa.
 */
export function moveAttachmentAmong(content: QuotationContent, id: string, offset: -1 | 1, memberIds: readonly string[]): QuotationContent {
  const members = new Set(memberIds);
  const index = content.attachments.findIndex((a) => a.id === id);
  if (index < 0 || !members.has(id)) return content;
  let target = index + offset;
  while (target >= 0 && target < content.attachments.length && !members.has(content.attachments[target].id)) target += offset;
  if (target < 0 || target >= content.attachments.length) return content;
  const attachments = [...content.attachments];
  [attachments[index], attachments[target]] = [attachments[target], attachments[index]];
  return { ...content, attachments };
}

// --- Documentos de la propuesta de origen (docs/QUOTATION_FROM_PROPOSAL.md#documentos-de-la-propuesta-enlazada) ---

/** Documentos que vienen de la propuesta enlazada: `sourceProjectId` del adjunto = el de la cotización. */
export function sourceDocuments(content: Pick<QuotationContent, 'attachments' | 'sourceProjectId'>): QuotationAttachment[] {
  const projectId = content.sourceProjectId;
  return projectId ? content.attachments.filter((a) => a.sourceProjectId === projectId) : [];
}

/**
 * Documentos de la propuesta que aún no están en la cotización: ni el mismo id, ni el mismo archivo (`assetId`, p. ej.
 * una ficha que el usuario ya añadió desde el catálogo), ni uno que el usuario quitó (`dismissedSourceDocuments`).
 */
export function pendingSourceDocuments(content: QuotationContent, documents: readonly QuotationAttachment[]): QuotationAttachment[] {
  const ids = new Set(content.attachments.map((a) => a.id));
  const assets = new Set(content.attachments.map((a) => a.assetId).filter(Boolean));
  const dismissed = new Set(content.dismissedSourceDocuments ?? []);
  return documents.filter((doc) => {
    if (ids.has(doc.id) || dismissed.has(doc.id) || (doc.assetId && assets.has(doc.assetId))) return false;
    ids.add(doc.id);
    if (doc.assetId) assets.add(doc.assetId);
    return true;
  });
}

export interface SourceDocumentsMerge {
  content: QuotationContent;
  /** Documentos añadidos. */
  added: number;
  /** Los que no cupieron (máximo de adjuntos). */
  overflow: number;
}

/** Añade los documentos nuevos de la propuesta al final, hasta el máximo de adjuntos; nunca reactiva los quitados. */
export function mergeSourceDocuments(content: QuotationContent, documents: readonly QuotationAttachment[]): SourceDocumentsMerge {
  const pending = pendingSourceDocuments(content, documents);
  const room = Math.max(0, QUOTATION_LIMITS.maxAttachments - content.attachments.length);
  const fresh = pending.slice(0, room);
  return { content: fresh.length ? { ...content, attachments: [...content.attachments, ...fresh] } : content, added: fresh.length, overflow: pending.length - fresh.length };
}

const withoutDismissed = (content: QuotationContent): QuotationContent => {
  if (content.dismissedSourceDocuments === undefined) return content;
  const { dismissedSourceDocuments: _dismissed, ...rest } = content;
  return rest;
};

/**
 * Enlaza una propuesta y trae sus documentos (como «Archivo aparte en el correo»). Cambiar de propuesta olvida los quitados de la
 * anterior; los documentos de la anterior que siguieran en la lista se conservan tal cual.
 */
export function linkSourceProposal(content: QuotationContent, projectId: string, documents: readonly QuotationAttachment[]): SourceDocumentsMerge {
  const linked = content.sourceProjectId === projectId ? content : withoutDismissed(setSourceProject(content, projectId));
  return mergeSourceDocuments(linked, documents);
}

/**
 * Quita un adjunto; si es de la propuesta enlazada, lo recuerda para que «Actualizar desde la propuesta» no lo vuelva a
 * traer (se recuerdan hasta `maxDismissedSourceDocuments`, los más recientes).
 */
export function removeSourceDocument(content: QuotationContent, id: string): QuotationContent {
  const attachment = content.attachments.find((a) => a.id === id);
  if (!attachment) return content;
  const removed = removeAttachment(content, id);
  if (!content.sourceProjectId || attachment.sourceProjectId !== content.sourceProjectId) return removed;
  const dismissed = [...(content.dismissedSourceDocuments ?? []).filter((d) => d !== id), id].slice(-QUOTATION_LIMITS.maxDismissedSourceDocuments);
  return { ...removed, dismissedSourceDocuments: dismissed };
}

/**
 * Quita el enlace con la propuesta. `keepDocuments`: sus documentos quedan como adjuntos normales (conservan su
 * procedencia); si no, se quitan. Los quitados recordados se olvidan.
 */
export function unlinkSourceProposal(content: QuotationContent, keepDocuments: boolean): QuotationContent {
  const projectId = content.sourceProjectId;
  if (!projectId) return withoutDismissed(content);
  const unlinked = withoutDismissed(setSourceProject(content, null));
  if (keepDocuments) return unlinked;
  const attachments = unlinked.attachments.filter((a) => a.sourceProjectId !== projectId);
  return attachments.length === unlinked.attachments.length ? unlinked : { ...unlinked, attachments };
}

/** Claves de nivel superior que cambiaron (por referencia): el parche que se envía a `updateQuotationRecord`. */
export function contentPatch(previous: QuotationContent, next: QuotationContent): Partial<QuotationContent> {
  const patch: Partial<QuotationContent> = {};
  const keys = new Set([...Object.keys(previous), ...Object.keys(next)] as (keyof QuotationContent)[]);
  for (const key of keys) if (previous[key] !== next[key]) (patch as Record<string, unknown>)[key] = next[key];
  return patch;
}

const GROUPED = /^-?\d{1,3}(?:,\d{3})+(?:\.\d+)?$/;
const PLAIN = /^-?(?:\d+(?:\.\d*)?|\.\d+)$/;

/**
 * Número escrito por el usuario en unidades (p. ej. '39.20', '6,000.00', 'RD$ 1,234.5'): punto decimal y coma de
 * miles en grupos de tres. Devuelve `null` si no es un número inequívoco.
 */
export function parseDecimalInput(text: string): number | null {
  const clean = text.replace(/(?:RD|US)?\$/gi, '').replace(/[\s %]/g, '');
  if (!clean || !(GROUPED.test(clean) || PLAIN.test(clean))) return null;
  const value = Number(clean.replace(/,/g, ''));
  return Number.isFinite(value) ? value : null;
}
