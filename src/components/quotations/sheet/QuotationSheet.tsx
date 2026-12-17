import React, { useMemo } from 'react';
import {
  QUOTATION_SHEET_TEXTS as T, computeQuotationTotals, currencySymbol, formatAmount, formatQuantity, formatSheetDate, recipientLabel, sheetCurrencyLabel,
  sheetPageLabel, type QuotationTotals,
} from '../../../../shared/quotations';
import type { QuotationContent } from '../../../types/quotation';
import { SHEET_LAYOUT, isTextGap, paginateQuotation, sheetFit, type SheetPage, type SheetRow, type SheetTextChunk } from '../../../features/quotations/paginate';
import { SANS, SHEET_BODY, SHEET_INK, SHEET_MUTED, SHEET_ROW_RULE, SHEET_RULE, sheetTheme, type SheetTheme } from './sheetTheme';

/**
 * Hoja A4 de la cotización (850×1202 px por página), lista para `exportProposalPdf`. Reglas html2canvas
 * (.agents/rules/html2canvas_pdf_export_rules.md): ningún recorte sobre texto, imágenes con `max-h/max-w` + `w-auto
 * h-auto`, pie de 42 px. Cada página lleva `data-quotation-page` para que la exportación las encuentre.
 */
export type QuotationSheetData = QuotationContent & {
  number: string | null;
  /**
   * Firma impresa ya resuelta (`sheetSignature`): solo con `design.showSignature`. La imagen es un data URL; sin ella
   * queda el espacio en blanco para firmar a mano. Sin firma, bajo la raya va el vendedor.
   */
  signature?: SheetSignature | null;
};

export interface SheetSignature { name: string; role: string; image: string | null; }

export interface QuotationSheetProps {
  quotation: QuotationSheetData;
  /** Sello (el predeterminado de la organización o, sin él, el del membrete); se pinta solo si `design.showStamp`. */
  stampImage?: string | null;
  /** Dibuja solo esa página (índice desde 0); la numeración «Página X de N» sigue contando todas. */
  onlyPage?: number;
}

const isImage = (value: string | null | undefined): value is string => !!value && /^data:image\//.test(value);
const COLUMNS = '34px minmax(0, 1fr) 110px 90px 120px';
const LABEL: React.CSSProperties = { fontSize: 10.5, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.08em', color: SHEET_MUTED, lineHeight: 1.4 };
const WRAP: React.CSSProperties = { overflowWrap: 'anywhere', whiteSpace: 'pre-wrap' };
const joined = (...parts: string[]) => parts.map((p) => p.trim()).filter(Boolean).join(' · ');

export const QuotationSheet: React.FC<QuotationSheetProps> = ({ quotation, stampImage, onlyPage }) => {
  const pages = useMemo(() => paginateQuotation(quotation), [quotation]);
  const totals = useMemo(() => computeQuotationTotals(quotation), [quotation]);
  const theme = sheetTheme(quotation.design);
  const stamp = quotation.design.showStamp && isImage(stampImage) ? stampImage : null;
  return (
    <>
      {pages.map((page, index) => (onlyPage !== undefined && onlyPage !== index ? null : (
        <SheetPageView key={index} index={index} count={pages.length} page={page} quotation={quotation} totals={totals} theme={theme} stamp={stamp} />
      )))}
    </>
  );
};

interface PageProps {
  index: number;
  count: number;
  page: SheetPage;
  quotation: QuotationSheetData;
  totals: QuotationTotals;
  theme: SheetTheme;
  stamp: string | null;
}

const SheetPageView: React.FC<PageProps> = ({ index, count, page, quotation, totals, theme, stamp }) => {
  const number = quotation.number || T.draftNumber;
  const netById = new Map(totals.lines.map((line) => [line.id, line.netCents]));
  return (
    <div data-quotation-page={index + 1}
      style={{ width: SHEET_LAYOUT.width, height: SHEET_LAYOUT.height, minHeight: SHEET_LAYOUT.height, maxHeight: SHEET_LAYOUT.height, boxSizing: 'border-box', background: '#ffffff', color: SHEET_INK, fontFamily: SANS, display: 'flex', flexDirection: 'column', position: 'relative' }}>
      {index === 0 ? <FirstHeader quotation={quotation} theme={theme} number={number} /> : <ContinuationHeader quotation={quotation} number={number} />}
      {page.rows.length > 0 && <LinesTable rows={page.rows} quotation={quotation} theme={theme} netById={netById} first={index === 0} />}
      {page.texts.map((chunk, i) => <TextBlock key={i} chunk={chunk} />)}
      {page.closing && <Summary quotation={quotation} totals={totals} theme={theme} termsBeside={page.termsBeside} />}
      <div style={{ flex: '1 1 auto' }} />
      {page.closing && <Signatures seller={quotation.seller} signature={quotation.signature ?? null} stamp={stamp} generated={quotation.design.showStamp && !stamp ? quotation.issuer : null} />}
      <Footer quotation={quotation} label={`${number} · ${sheetPageLabel(index + 1, count)}`} />
    </div>
  );
};

const Logo: React.FC<{ quotation: QuotationSheetData; theme: SheetTheme }> = ({ quotation, theme }) => {
  const { issuer } = quotation;
  if (!isImage(issuer.logo)) {
    return issuer.name.trim()
      ? <div style={{ fontSize: 20, fontWeight: 700, lineHeight: 1.3, color: theme.titleColor, maxWidth: 380, ...WRAP }}>{sheetFit.headerName(issuer.name)}</div>
      : <div />;
  }
  const image = <img alt={`Logo de ${issuer.name || 'la empresa'}`} src={issuer.logo} className="block h-auto max-h-[62px] w-auto max-w-[300px]" />;
  // Sobre la banda de color, el logo va en un recuadro blanco para conservar su contraste.
  return theme.banda ? <div style={{ background: '#ffffff', borderRadius: 8, padding: '8px 12px' }}>{image}</div> : image;
};

const FirstHeader: React.FC<{ quotation: QuotationSheetData; theme: SheetTheme; number: string }> = ({ quotation, theme, number }) => (
  <>
    {theme.topBar > 0 && <div style={{ height: theme.topBar, background: theme.accent, flexShrink: 0 }} />}
    <div style={{ padding: theme.headPadding, background: theme.headBackground, display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 24 }}>
      <Logo quotation={quotation} theme={theme} />
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 6, flexShrink: 0 }}>
        <div style={{ fontFamily: theme.titleFont, fontSize: 34, fontWeight: 700, letterSpacing: '-0.03em', lineHeight: 1.15, color: theme.titleColor }}>{T.title}</div>
        <div style={{ fontSize: 14, fontWeight: 600, color: theme.numberColor, letterSpacing: '0.02em', lineHeight: 1.3, whiteSpace: 'nowrap' }}>{number}</div>
      </div>
    </div>
    <div style={{ margin: theme.metaMargin, display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 16, borderTop: `1px solid ${theme.metaTopBorder}`, borderBottom: `1px solid ${SHEET_RULE}` }}>
      {[
        [T.issueDate, formatSheetDate(quotation.issueDate)],
        [T.validUntil, formatSheetDate(quotation.validUntil)],
        [T.currency, sheetCurrencyLabel(quotation.currency, quotation.exchangeRate)],
        [T.seller, quotation.seller || '—'],
      ].map(([label, value]) => (
        <div key={label} style={{ padding: '14px 0', display: 'flex', flexDirection: 'column', gap: 4 }}>
          <div style={LABEL}>{label}</div>
          <div style={{ fontSize: 13, fontWeight: 600, lineHeight: 1.4, ...WRAP }}>{sheetFit.meta(value)}</div>
        </div>
      ))}
    </div>
    <Parties quotation={quotation} />
  </>
);

const Parties: React.FC<{ quotation: QuotationSheetData }> = ({ quotation }) => {
  const { issuer, client } = quotation;
  const detail = (text: string, key: string) => text ? <div key={key} style={{ fontSize: 12.5, lineHeight: 1.5, color: SHEET_BODY, ...WRAP }}>{text}</div> : null;
  return (
    <div style={{ margin: '28px 56px 0 56px', display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 40 }}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
        <div style={{ ...LABEL, marginBottom: 4 }}>{T.from}</div>
        <div style={{ fontSize: 15, fontWeight: 700, lineHeight: 1.4, ...WRAP }}>{issuer.name || '—'}</div>
        {detail(issuer.address, 'address')}
        {detail(joined(issuer.taxId && `${T.taxId} ${issuer.taxId}`, issuer.phone && `${T.phone} ${issuer.phone}`), 'ids')}
        {detail(joined(issuer.email, issuer.website), 'contact')}
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
        <div style={{ ...LABEL, marginBottom: 4 }}>{recipientLabel(client.role)}</div>
        {/* Logo del destinatario (cliente o proveedor), copiado del directorio; solo imágenes ya resueltas. */}
        {isImage(client.logo) && (
          <div style={{ marginBottom: 8 }}>
            <img alt={`Logo de ${client.name || 'el destinatario'}`} src={client.logo} className="block h-auto max-h-[48px] w-auto max-w-[180px]" />
          </div>
        )}
        <div style={{ fontSize: 15, fontWeight: 700, lineHeight: 1.4, ...WRAP }}>{client.name || '—'}</div>
        {detail(client.attention && `${T.attention}: ${client.attention}`, 'attention')}
        {detail(joined(client.taxId && `${T.clientTaxId} ${client.taxId}`, client.phone && `${T.phone} ${client.phone}`), 'ids')}
        {detail(client.email, 'email')}
        {detail(client.address, 'address')}
      </div>
    </div>
  );
};

const ContinuationHeader: React.FC<{ quotation: QuotationSheetData; number: string }> = ({ quotation, number }) => (
  <div style={{ margin: '40px 56px 0 56px', paddingBottom: 12, borderBottom: `1px solid ${SHEET_RULE}`, display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 24 }}>
    <div style={{ fontSize: 13, fontWeight: 600, lineHeight: 1.4, whiteSpace: 'nowrap' }}>{sheetFit.continuation(quotation.issuer.name, `${T.title} ${number} ${T.continued}`)}</div>
    <div style={{ fontSize: 13, fontWeight: 600, lineHeight: 1.4, whiteSpace: 'nowrap' }}>{T.title} {number} <span style={{ color: SHEET_MUTED, fontWeight: 500 }}>{T.continued}</span></div>
  </div>
);

const LinesTable: React.FC<{ rows: SheetRow[]; quotation: QuotationSheetData; theme: SheetTheme; netById: Map<string, number>; first: boolean }> = ({ rows, quotation, theme, netById, first }) => (
  <div style={{ margin: '24px 56px 0 56px', display: 'flex', flexDirection: 'column' }}>
    <div style={{ ...LABEL, color: theme.headerCellColor, display: 'grid', gridTemplateColumns: COLUMNS, gap: 12, padding: '10px 14px', background: theme.headerCellBackground, borderRadius: theme.headerCellRadius, borderBottom: `1.5px solid ${theme.headerCellBorder}` }}>
      <div>{T.columnNumber}</div>
      <div>{T.columnDescription}</div>
      <div style={{ textAlign: 'right' }}>{T.columnUnitPrice}</div>
      <div style={{ textAlign: 'right' }}>{T.columnQuantity}</div>
      <div style={{ textAlign: 'right' }}>{T.columnTotal} {currencySymbol(quotation.currency)}</div>
    </div>
    {rows.map(({ line, number }, i) => (
      <div key={line.id} data-price-hidden={line.kind === 'item' && line.hidePrice ? 'true' : undefined} style={{ display: 'grid', gridTemplateColumns: COLUMNS, gap: 12, padding: '12px 14px', borderBottom: `1px solid ${SHEET_ROW_RULE}`, background: i % 2 === 1 ? theme.stripe : 'transparent', fontSize: 13, lineHeight: 1.45, alignItems: 'baseline' }}>
        <div style={{ color: SHEET_MUTED, fontVariantNumeric: 'tabular-nums' }}>{number === null ? '' : String(number).padStart(2, '0')}</div>
        {line.kind === 'detail' ? (
          <div style={{ gridColumn: '2 / 6', color: SHEET_BODY, fontStyle: 'italic', ...WRAP }}>
            {line.description}
            {line.quantity > 0 && <span style={{ fontStyle: 'normal', color: SHEET_MUTED }}>{` · ${formatQuantity(line.quantity)}${line.unit ? ` ${line.unit}` : ''}`}</span>}
          </div>
        ) : (
          <>
            <div style={{ fontWeight: 500, ...WRAP }}>
              {line.description}
              {line.discountPct > 0 && !line.hidePrice && <div style={{ fontSize: 11.5, fontWeight: 400, color: SHEET_MUTED, lineHeight: 1.4 }}>{T.lineDiscount} {formatQuantity(line.discountPct)}%</div>}
            </div>
            {/* Precio oculto: sin precio unitario, descuento ni importe; la línea suma igual en los totales. */}
            <div style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums', ...WRAP }}>{line.hidePrice ? '' : formatAmount(line.unitPriceCents)}</div>
            <div style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums', ...WRAP }}>{formatQuantity(line.quantity)}{line.unit ? ` ${line.unit}` : ''}</div>
            {line.hidePrice
              ? <div style={{ textAlign: 'right', color: SHEET_MUTED, fontStyle: 'italic', ...WRAP }}>{T.priceIncluded}</div>
              : <div style={{ textAlign: 'right', fontWeight: 600, fontVariantNumeric: 'tabular-nums', ...WRAP }}>{formatAmount(netById.get(line.id) ?? 0)}</div>}
          </>
        )}
      </div>
    ))}
  </div>
);

const SECTION_TITLES: Record<SheetTextChunk['section'], string> = { project: T.project, paymentTerms: T.paymentTerms, notes: T.notes };

/**
 * Notas (y condiciones o proyecto largos): texto de 11.5 px con renglones de 16 px; cada renglón vacío es una
 * separación de 6 px (`SHEET_LAYOUT.textGap`), así unas notas con párrafos no gastan renglones enteros en blanco.
 */
const TextBlock: React.FC<{ chunk: SheetTextChunk }> = ({ chunk }) => (
  <div data-quotation-text={chunk.section} style={{ margin: `${SHEET_LAYOUT.textMargin}px 56px 0 56px`, display: 'flex', flexDirection: 'column', gap: 4 }}>
    <div style={LABEL}>{SECTION_TITLES[chunk.section]}{chunk.continued ? ` ${T.continued}` : ''}</div>
    <div style={{ fontSize: 11.5, lineHeight: `${SHEET_LAYOUT.textLine}px`, color: SHEET_BODY }}>
      {chunk.text.split('\n').map((paragraph, i) => isTextGap(paragraph)
        ? <div key={i} style={{ height: SHEET_LAYOUT.textGap }} />
        : <div key={i} style={WRAP}>{paragraph}</div>)}
    </div>
  </div>
);

const TotalRow: React.FC<{ label: string; value: string }> = ({ label, value }) => (
  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 16, lineHeight: 1.45 }}>
    <span style={{ color: SHEET_MUTED, whiteSpace: 'nowrap' }}>{sheetFit.discount(label, value)}</span>
    <span style={{ fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>{value}</span>
  </div>
);

const Summary: React.FC<{ quotation: QuotationSheetData; totals: QuotationTotals; theme: SheetTheme; termsBeside: boolean }> = ({ quotation, totals, theme, termsBeside }) => {
  const side = termsBeside ? ([[T.paymentTerms, quotation.paymentTerms], [T.project, quotation.projectLabel]] as const).filter(([, text]) => text.trim()) : [];
  const applied = new Map(totals.discounts.map((d) => [d.id, d.appliedCents]));
  return (
    <div style={{ margin: `${SHEET_LAYOUT.closingMargin}px 56px 0 56px`, display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 40 }}>
      {side.length ? (
        <div style={{ flex: '1 1 0', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 5, padding: '14px 16px', border: `1px solid ${SHEET_RULE}`, borderRadius: 10 }}>
          {side.map(([label, text], i) => (
            <React.Fragment key={label}>
              <div style={{ ...LABEL, marginTop: i ? 7 : 0 }}>{label}</div>
              <div style={{ fontSize: 11.5, lineHeight: `${SHEET_LAYOUT.sideBoxLine}px`, color: SHEET_BODY, ...WRAP }}>{text}</div>
            </React.Fragment>
          ))}
        </div>
      ) : <div style={{ flex: '1 1 0' }} />}
      <div style={{ width: 300, flexShrink: 0, display: 'flex', flexDirection: 'column', gap: 10, fontSize: 13 }}>
        <TotalRow label={T.subtotal} value={formatAmount(totals.subtotalCents)} />
        {quotation.discounts.map((discount) => <TotalRow key={discount.id} label={discount.label.trim() || T.discount} value={formatAmount(-(applied.get(discount.id) ?? 0))} />)}
        <TotalRow label={T.itbis} value={formatAmount(totals.taxCents)} />
        {/* Total general: banda destacada al final del desglose (alturas en `paginate.ts`: totalsTotalFixed, totalsTotalPadX). */}
        <div data-quotation-grand-total="" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 16, padding: '12px 14px', background: theme.totalBackground, borderTop: `2px solid ${theme.totalBorder}` }}>
          <span style={{ fontWeight: 700, lineHeight: 1.3 }}>{T.total} {currencySymbol(quotation.currency)}</span>
          <span style={{ fontFamily: theme.titleFont, fontSize: 22, fontWeight: 700, letterSpacing: '-0.02em', lineHeight: 1.2, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>{formatAmount(totals.totalCents)}</span>
        </div>
      </div>
    </div>
  );
};

const STAMP_INK = '#1f3fb4';

/**
 * Sello generado con los datos del emisor (RNC, logo o nombre y teléfono) cuando no hay un sello importado ni el del
 * membrete. Solo con RNC o logo: un emisor sin identificar no sella. Mide lo mismo que el hueco del sello importado.
 */
const GeneratedStamp: React.FC<{ issuer: QuotationSheetData['issuer'] }> = ({ issuer }) => {
  // Se dibuja a 140 px (sus textos se acortan para ese aro) y se escala al hueco del sello.
  const scale = SHEET_LAYOUT.signaturesStamp / 140;
  const caption: React.CSSProperties = { fontSize: 8, fontWeight: 700, letterSpacing: '0.02em', lineHeight: 1.3, whiteSpace: 'nowrap' };
  return (
    <div data-quotation-stamp="generated" style={{ width: 140, height: 140, boxSizing: 'border-box', border: `2.5px solid ${STAMP_INK}`, borderRadius: '50%', padding: 5, transform: `scale(${scale}) rotate(-9deg)`, transformOrigin: 'center', flexShrink: 0, opacity: 0.86 }}>
      <div style={{ width: '100%', height: '100%', boxSizing: 'border-box', border: `1px solid ${STAMP_INK}`, borderRadius: '50%', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 3, color: STAMP_INK }}>
        {issuer.taxId.trim() && <div style={caption}>{sheetFit.stampLine(`${T.taxId} ${issuer.taxId}`)}</div>}
        {isImage(issuer.logo)
          ? <img alt="" src={issuer.logo} className="block h-auto max-h-[56px] w-auto max-w-[84px]" />
          : <div style={{ fontSize: 11, fontWeight: 700, lineHeight: 1.25, textAlign: 'center', maxWidth: 96, ...WRAP }}>{sheetFit.stampName(issuer.name)}</div>}
        {/* Solo el número: «TEL.» delante no cabe en el aro con un teléfono internacional. */}
        {issuer.phone.trim() && <div style={caption}>{sheetFit.stampLine(issuer.phone)}</div>}
      </div>
    </div>
  );
};

export const canGenerateStamp = (issuer: QuotationSheetData['issuer']) => !!issuer.name.trim() && (!!issuer.taxId.trim() || isImage(issuer.logo));

/**
 * Firmas en dos columnas iguales: «Cotizado por» y «Recibido por». El sello (importado o generado) se apoya a la derecha
 * de la columna del emisor y cruza su raya (80 px encima, 40 debajo, `SHEET_LAYOUT.signaturesStampAbove`), como un
 * sello puesto sobre la firma; la imagen de firma queda a su izquierda y el nombre y el cargo, en un ancho que no llega
 * al sello, así nunca lo tapa. La raya se dibuja por encima del sello para que siga entera aunque su imagen sea opaca.
 */
const Signatures: React.FC<{ seller: string; signature: SheetSignature | null; stamp: string | null; generated: QuotationSheetData['issuer'] | null }> = ({ seller, signature, stamp, generated }) => {
  const L = SHEET_LAYOUT;
  const stampSlot = stamp
    ? <img alt="Sello de la empresa" src={stamp} className="block h-auto max-h-[120px] w-auto max-w-[120px]" />
    : generated && canGenerateStamp(generated) ? <GeneratedStamp issuer={generated} /> : null;
  const signer = (name: string, role: string, image: string | null, alt: string, withStamp: React.ReactNode) => (
    <div style={{ position: 'relative', display: 'flex', flexDirection: 'column' }}>
      {withStamp && (
        <div data-quotation-seal="" style={{ position: 'absolute', top: L.signaturesArea - L.signaturesStampAbove, right: 4, width: L.signaturesStamp, height: L.signaturesStamp, display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 0 }}>
          {withStamp}
        </div>
      )}
      <div style={{ height: L.signaturesArea, display: 'flex', alignItems: 'flex-end', paddingBottom: 4, boxSizing: 'border-box', position: 'relative', zIndex: 1 }}>
        {image && <img alt={alt} src={image} className="block h-auto max-h-[64px] w-auto max-w-[200px]" />}
      </div>
      <div style={{ borderTop: `1px solid ${SHEET_INK}`, paddingTop: 8, display: 'flex', flexDirection: 'column', gap: 2, position: 'relative', zIndex: 1 }}>
        <div style={{ maxWidth: `calc(100% - ${L.signaturesStamp + 8}px)`, display: 'flex', flexDirection: 'column', gap: 2 }}>
          <div style={{ fontSize: 13, fontWeight: 600, lineHeight: 1.4, minHeight: 18, ...WRAP }}>{sheetFit.signature(name) || ' '}</div>
          <div style={{ fontSize: 11, color: SHEET_MUTED, lineHeight: 1.4, ...WRAP }}>{role}</div>
        </div>
      </div>
    </div>
  );
  const quotedBy = signature ? sheetFit.signatureRole(signature.role) : T.quotedBy;
  return (
    <div data-quotation-signatures="" style={{ margin: '0 56px', display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 64, alignItems: 'end', paddingTop: Math.max(0, L.signaturesStampAbove - L.signaturesArea), paddingBottom: L.signaturesBottom }}>
      {signer(signature?.name ?? seller, quotedBy, isImage(signature?.image) ? signature!.image : null, `Firma de ${signature?.name ?? ''}`.trim(), stampSlot)}
      {signer('', T.receivedBy, null, '', null)}
    </div>
  );
};

const Footer: React.FC<{ quotation: QuotationSheetData; label: string }> = ({ quotation, label }) => (
  <div style={{ height: SHEET_LAYOUT.footer, minHeight: SHEET_LAYOUT.footer, maxHeight: SHEET_LAYOUT.footer, boxSizing: 'border-box', padding: '0 56px', borderTop: `1px solid ${SHEET_RULE}`, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 24, fontSize: 10.5, lineHeight: 1.2, color: SHEET_MUTED, flexShrink: 0 }}>
    <span style={{ whiteSpace: 'nowrap' }}>{sheetFit.footer(joined(quotation.issuer.name, quotation.issuer.website), label)}</span>
    <span style={{ whiteSpace: 'nowrap', fontWeight: 600 }}>{label}</span>
  </div>
);
