/**
 * Tarjeta de revisión de un documento escaneado en el chat (ficha técnica o lista de precios): resumen de lo leído y cada
 * fila con su evidencia (página y cita), su coincidencia con el catálogo y sus avisos (sin precio, moneda). Presentación
 * pura y de solo lectura: guardar en el catálogo es otra herramienta, que se confirma en su propia tarjeta. Los textos
 * vienen del documento (datos no confiables) y se pintan como texto, nunca como marcado. En móvil, lista apilada con
 * filas de al menos 44 px. Sin CSS propio (Tailwind), como `ChangeCard`.
 */
import React from 'react';
import { ScanLine } from 'lucide-react';
import type { ScanMatch, ScanRow } from '../agentTools/appAssistant/scanner';
import type { ScanCardView } from './toolCards';
import { CardMetrics, CardPill } from './cardChrome';

const MATCH: Record<ScanMatch, { label: string; tone: string }> = {
  exact: { label: 'En el catálogo', tone: 'bg-[#5fd6ad]/15 text-[#8ff0cb]' },
  spec: { label: 'Parecido: revisar', tone: 'bg-[#e6c36a]/15 text-[#f3d98b]' },
  ambiguous: { label: 'Ambiguo', tone: 'bg-[#e6c36a]/15 text-[#f3d98b]' },
  none: { label: 'Nuevo', tone: 'bg-[#6aa8e6]/15 text-[#a9d0fa]' },
};
const TYPE = { panel: 'Panel', inverter: 'Inversor', battery: 'Batería' } as const;
const KIND = { datasheet: 'Ficha técnica', price_list: 'Lista de precios' } as const;
const VISIBLE_ROWS = 4;
const usd = (value: number) => `US$ ${value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

const Row: React.FC<{ row: ScanRow; priced: boolean }> = ({ row, priced }) => (
  <li data-scan-row={row.rowId} className="flex min-h-[44px] flex-col justify-center gap-0.5 px-2.5 py-2">
    <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
      <span className="min-w-0 text-[12px] font-semibold [overflow-wrap:anywhere]">{row.name}</span>
      {priced && (row.priceUSD === null
        ? <span data-scan-price="missing" className="ai-warn text-[11px] text-[#f3d98b]">Sin precio</span>
        : <span data-scan-price="found" className="ai-strong text-[12px] tabular-nums text-white">{usd(row.priceUSD)}</span>)}
    </div>
    <div className="ai-muted flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-[#bac7d8]">
      <span data-match={row.match} className={`ai-tag rounded-full px-1.5 py-px ${MATCH[row.match].tone}`}>{MATCH[row.match].label}</span>
      <span>{TYPE[row.type]}</span>
      {row.equipmentName && row.match !== 'none' && <span className="min-w-0 [overflow-wrap:anywhere]">→ {row.equipmentName}</span>}
    </div>
    {(row.sourcePage || row.sourceText) && (
      <p data-scan-evidence className="ai-muted m-0 text-[11px] text-[#93a4ba] [overflow-wrap:anywhere]">
        {row.sourcePage ? `Pág. ${row.sourcePage}` : 'Cita'}{row.sourceText ? <>: <q>{row.sourceText}</q></> : null}
      </p>
    )}
    {row.warnings?.map((warning) => <p key={warning} className="ai-warn m-0 text-[11px] text-[#f3d98b] [overflow-wrap:anywhere]">{warning}</p>)}
  </li>
);

export const ScanReviewCard: React.FC<{ view: ScanCardView }> = ({ view }) => {
  const { scan } = view;
  const priced = scan.kind === 'price_list';
  const { counts } = scan;
  const summary = [
    plural(scan.totalRows, 'fila', 'filas'),
    counts.exact + counts.spec ? `${counts.exact + counts.spec} en el catálogo` : '',
    counts.none ? plural(counts.none, 'nueva', 'nuevas') : '',
    counts.ambiguous ? plural(counts.ambiguous, 'ambigua', 'ambiguas') : '',
    counts.withoutPrice ? `${counts.withoutPrice} sin precio` : '',
  ].filter(Boolean).join(' · ');
  const visible = scan.rows.slice(0, VISIBLE_ROWS);
  const rest = scan.rows.slice(VISIBLE_ROWS);
  const hidden = scan.totalRows - scan.rows.length;
  // Insignia, píldora «Borrador» (nada se guardó) y métricas reales del escaneo.
  return (
    <section aria-label={`Documento escaneado: ${scan.fileName}`} data-scan-card={scan.kind}
      className="ai-card mt-2 rounded-xl border border-l-[3px] border-[#374458] border-l-[#6aa8e6] bg-[#172131] px-3 py-2.5 text-xs leading-normal text-[#edf2f8]">
      <header className="ai-card-head mb-2 flex items-start gap-2.5">
        <span aria-hidden="true" className="ai-card-badge mt-px flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#6aa8e6]/15 text-[#a9d0fa]"><ScanLine size={13} /></span>
        <div className="min-w-0 flex-1">
          <h3 className="ai-card-title m-0 text-[13px] font-semibold leading-snug [overflow-wrap:anywhere]">{KIND[scan.kind]} <small className="ai-muted font-normal text-[#bac7d8]">{scan.fileName}</small></h3>
          <p className="ai-muted m-0 text-[11px] text-[#bac7d8]">{summary}{scan.supplierName ? ` · Proveedor: ${scan.supplierName}` : ''}{scan.brand ? ` · ${scan.brand}` : ''}</p>
        </div>
        <CardPill tone="warn">Borrador</CardPill>
      </header>
      <CardMetrics items={[
        { label: scan.totalRows === 1 ? 'Fila' : 'Filas', value: String(scan.totalRows) },
        { label: 'En catálogo', value: String(counts.exact + counts.spec) },
        priced ? { label: 'Sin precio', value: String(counts.withoutPrice) } : { label: counts.none === 1 ? 'Nueva' : 'Nuevas', value: String(counts.none) },
      ]} />
      <p className="ai-muted m-0 mb-1.5 text-[11px] text-[#93a4ba]">Borrador: nada se guardó en el catálogo. {priced ? 'Los precios son los del documento; una fila sin precio no se importa.' : 'Una ficha técnica no trae precios.'}</p>
      <ul className="ai-well ai-divide m-0 list-none divide-y divide-white/[0.06] rounded-lg bg-white/[0.04] p-0">
        {visible.map((row) => <Row key={row.rowId} row={row} priced={priced} />)}
      </ul>
      {(rest.length > 0 || hidden > 0 || view.warnings.length > 0) && (
        <details className="mt-1.5" data-scan-detail>
          <summary className="ai-muted flex min-h-[44px] cursor-pointer items-center text-[11px] text-[#bac7d8] hover:text-white">Ver {rest.length ? `las otras ${rest.length} filas y los avisos` : 'los avisos'}</summary>
          {rest.length > 0 && (
            <ul className="ai-well ai-divide m-0 list-none divide-y divide-white/[0.06] rounded-lg bg-white/[0.04] p-0">
              {rest.map((row) => <Row key={row.rowId} row={row} priced={priced} />)}
            </ul>
          )}
          {hidden > 0 && <p className="ai-muted m-0 mt-1 text-[11px] text-[#bac7d8]">y {hidden} más que no caben aquí.</p>}
          {view.warnings.length > 0 && (
            <ul className="ai-muted m-0 mt-2 grid list-none gap-1 p-0 text-[11px] text-[#bac7d8]">
              {view.warnings.map((warning) => <li key={warning}><span aria-hidden="true">ⓘ </span>{warning}</li>)}
            </ul>
          )}
        </details>
      )}
    </section>
  );
};
