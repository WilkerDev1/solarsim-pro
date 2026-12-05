/**
 * Tarjeta de revisión de un documento escaneado en el chat (ficha técnica o lista de precios). Una superficie limpia: icono,
 * título y chip «Borrador», como mucho dos filas (nombre ↔ precio) y un botón dominante «Revisar N equipos» que abre un
 * detalle controlado con el PDF, el proveedor, cada fila con su evidencia (página y cita), su coincidencia, su estado de
 * importación y los avisos. Presentación pura y de solo lectura: nunca aplica nada (guardar es otra herramienta que se
 * confirma en su propia tarjeta) y la fila sin precio queda bloqueada con su motivo. Los textos vienen del documento (datos
 * no confiables) y se pintan como texto, nunca como marcado. Accesible: el botón expone `aria-expanded`/`aria-controls`,
 * el foco entra al detalle al abrirlo y vuelve al botón al cerrarlo (también con Escape, que no cierra el panel ni detiene
 * el turno). Estilos en `agentPanels.css`.
 */
import React, { useEffect, useId, useRef, useState } from 'react';
import { ScanLine, X } from 'lucide-react';
import type { ScanMatch, ScanRow } from '../agentTools/appAssistant/scanner';
import type { ScanCardView } from './toolCards';
import { CardHead } from './cardChrome';

const MATCH: Record<ScanMatch, string> = { exact: 'En el catálogo', spec: 'Parecido: revisar', ambiguous: 'Ambiguo', none: 'Nuevo' };
const TYPE = { panel: 'Panel', inverter: 'Inversor', battery: 'Batería' } as const;
const KIND = { datasheet: 'Ficha técnica', price_list: 'Lista de precios' } as const;
const PREVIEW_ROWS = 2;
const BLOCKED = 'Sin precio en el documento: esta fila no se importa. Pide al proveedor una lista con precio y escanéala de nuevo.';
const usd = (value: number) => `US$ ${value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** Texto del botón dominante: «Revisar 2 equipos», «Revisar los 5 equipos» o «Revisar ficha». */
export function scanReviewLabel(kind: keyof typeof KIND, total: number): string {
  if (kind === 'datasheet') return 'Revisar ficha';
  if (total === 1) return 'Revisar 1 equipo';
  return total > 2 ? `Revisar los ${total} equipos` : `Revisar ${total} equipos`;
}

const Price: React.FC<{ row: ScanRow }> = ({ row }) => (row.priceUSD === null
  ? <span data-scan-price="missing" className="ai-card-row-value ai-warn">Sin precio</span>
  : <span data-scan-price="found" className="ai-card-row-value">{usd(row.priceUSD)}</span>);

const DetailRow: React.FC<{ row: ScanRow; priced: boolean }> = ({ row, priced }) => {
  const blocked = priced && row.priceUSD === null;
  return (
    <li data-scan-row={row.rowId} data-scan-selection={priced ? (blocked ? 'blocked' : 'ready') : undefined} className="ai-scan-row">
      <div className="ai-card-row-line">
        <span className="ai-card-row-name">{row.name}</span>
        {priced && <Price row={row} />}
      </div>
      <p className="ai-card-meta">
        <span data-match={row.match}>{MATCH[row.match]}</span> · {TYPE[row.type]}
        {row.equipmentName && row.match !== 'none' ? <> · <span className="ai-card-break">{row.equipmentName}</span></> : null}
      </p>
      {(row.sourcePage || row.sourceText) && (
        <p data-scan-evidence="" className="ai-card-meta ai-card-break">
          {row.sourcePages && row.sourcePages.length > 1 ? `Págs. ${row.sourcePages.join(', ')}` : row.sourcePage ? `Pág. ${row.sourcePage}` : 'Cita'}{row.sourceText ? <>: <q>{row.sourceText}</q></> : null}
        </p>
      )}
      {blocked && <p data-scan-blocked="" className="ai-card-meta ai-error">{BLOCKED}</p>}
      {row.warnings?.filter((warning) => !blocked || !/precio/i.test(warning)).map((warning) => <p key={warning} className="ai-card-meta ai-warn ai-card-break">{warning}</p>)}
    </li>
  );
};

export const ScanReviewCard: React.FC<{ view: ScanCardView }> = ({ view }) => {
  const { scan } = view;
  const priced = scan.kind === 'price_list';
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const detail = useRef<HTMLDivElement>(null);
  const returnFocus = useRef(false);
  const id = useId();
  const detailId = `${id}-detail`;
  const hidden = scan.totalRows - scan.rows.length;
  useEffect(() => {
    if (open) detail.current?.focus();
    else if (returnFocus.current) { returnFocus.current = false; trigger.current?.focus(); }
  }, [open]);
  const close = () => { returnFocus.current = true; setOpen(false); };
  return (
    <section aria-label={`Documento escaneado: ${scan.fileName}`} data-scan-card={scan.kind} className="ai-card">
      <CardHead icon={ScanLine} title={KIND[scan.kind]} chip={['Borrador', 'neutral']} />
      <ul className="ai-card-rows" data-scan-preview="" hidden={open}>
        {scan.rows.slice(0, PREVIEW_ROWS).map((row) => (
          <li key={row.rowId} className="ai-card-row-line">
            <span className="ai-card-row-name">{row.name}</span>
            {priced ? <Price row={row} /> : <span className="ai-card-row-value ai-muted">{MATCH[row.match]}</span>}
          </li>
        ))}
      </ul>
      <div className="ai-card-actions">
        <button ref={trigger} type="button" className="ai-btn-primary ai-btn-block min-h-[44px]" aria-expanded={open} aria-controls={detailId}
          data-scan-review="" onClick={() => (open ? close() : setOpen(true))}>
          {scanReviewLabel(scan.kind, scan.totalRows)}
        </button>
      </div>
      {/* Siempre en el DOM (oculto si está cerrado): el contenido es el mismo que se revisa, sin otra fuente. */}
      <div id={detailId} ref={detail} role="region" aria-label={`Revisión de ${KIND[scan.kind].toLowerCase()}`} tabIndex={-1}
        hidden={!open} data-scan-detail="" className="ai-card-detail"
        onKeyDown={(event) => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); } }}>
        <div className="ai-card-detail-head">
          <dl className="ai-card-facts">
            <div><dt>Archivo</dt><dd className="ai-card-break">{scan.fileName}</dd></div>
            {scan.supplierName && <div><dt>Proveedor</dt><dd className="ai-card-break">{scan.supplierName}</dd></div>}
            {scan.brand && <div><dt>Marca</dt><dd className="ai-card-break">{scan.brand}</dd></div>}
          </dl>
          <button type="button" className="ai-card-close" aria-label="Cerrar revisión" onClick={close}><X size={16} aria-hidden="true" /></button>
        </div>
        <ul className="ai-card-rows ai-scan-rows">
          {scan.rows.map((row) => <DetailRow key={row.rowId} row={row} priced={priced} />)}
        </ul>
        {hidden > 0 && <p className="ai-card-meta">y {hidden} más que no caben aquí.</p>}
        {view.warnings.length > 0 && (
          <ul className="ai-card-notes">
            {view.warnings.map((warning) => <li key={warning}>{warning}</li>)}
          </ul>
        )}
      </div>
    </section>
  );
};
