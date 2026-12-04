/**
 * Tarjeta de entregables del asistente: el PDF fusionado listo (nombre, páginas, peso, anexos incluidos y los que faltan) y
 * el enlace REAL del visor, completo y seleccionable. Presentación pura: no lee el store ni llama a herramientas; quien la
 * monta decide qué hace cada botón (`AssistantTurnDetails`). Sin enlace publicado lo dice con su motivo: nunca muestra una
 * URL que no venga de la respuesta. Botones táctiles (≥ 44 px). Sin CSS propio (Tailwind), como `ChangeCard`.
 */
import React from 'react';
import { Copy, Download, ExternalLink, FileText, Link2, Share2 } from 'lucide-react';
import { formatBytes, formatExpiry, type DeliverablesCardView } from './toolCards';
import { CardMetrics, CardPill, type CardTone } from './cardChrome';

export interface DeliverablesCardProps {
  view: DeliverablesCardView;
  /** Los bytes del PDF siguen en memoria (si no, se pide generarlo de nuevo). */
  pdfAvailable?: boolean;
  onDownloadPdf?: () => void;
  /** Solo si el navegador comparte archivos (`navigator.share({ files })`). */
  onSharePdf?: () => void;
  onCopyLink?: () => void;
  onOpenLink?: () => void;
  /** «Enlace copiado» tras copiar. */
  copied?: boolean;
}

const touchButton = 'inline-flex min-h-[44px] cursor-pointer items-center justify-center gap-1.5 rounded-lg px-3.5 text-xs transition-colors disabled:cursor-default disabled:opacity-50';
const primary = `ai-btn-primary ${touchButton} border border-white bg-white font-semibold text-[#0f1a2a] hover:bg-[#e8eef6]`;
const secondary = `ai-btn-secondary ${touchButton} border border-[#52647b] bg-transparent text-[#eef3fb] hover:bg-[#26374d]`;
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export const DeliverablesCard: React.FC<DeliverablesCardProps> = ({ view, pdfAvailable = true, onDownloadPdf, onSharePdf, onCopyLink, onOpenLink, copied = false }) => {
  const { pdf, link } = view;
  const expiry = link?.published ? formatExpiry(link.expiresAt) : undefined;
  const pdfHasMissingAnnexes = !!(pdf && pdf.ready && pdf.missingAnnexes.length > 0);
  const cardState = !view.complete ? 'incomplete' : pdfHasMissingAnnexes ? 'partial-annexes' : 'complete';
  // Insignia, píldora de estado real y fila de métricas del PDF.
  const pill: [string, CardTone] = !view.complete ? ['Incompleta', 'warn'] : pdfHasMissingAnnexes ? ['Parcial', 'warn'] : pdf && !pdf.ready ? ['Sin PDF', 'error'] : ['Listo', 'ok'];
  return (
    <section aria-label={`Entregables de ${view.name}`} data-deliverables-card={cardState}
      className="ai-card mt-2 rounded-xl border border-l-[3px] border-[#374458] border-l-[#6aa8e6] bg-[#172131] px-3 py-2.5 text-xs leading-normal text-[#edf2f8]">
      <header className="ai-card-head">
        <span className="ai-card-badge" aria-hidden="true"><FileText size={16} /></span>
        <h3 className="ai-card-title">Entregables <small className="ai-muted">{view.name}</small></h3>
        <CardPill tone={pill[1]}>{pill[0]}</CardPill>
      </header>
      {pdf?.ready && (
        <CardMetrics items={[
          { label: pdf.pageCount === 1 ? 'Página' : 'Páginas', value: String(pdf.pageCount) },
          { label: 'Tamaño', value: formatBytes(pdf.sizeBytes) },
          { label: pdf.annexCount === 1 ? 'Anexo' : 'Anexos', value: String(pdf.annexCount) },
        ]} />
      )}
      {!view.complete && (
        <div data-deliverables-incomplete>
          <p className="ai-warn m-0 text-[12px] text-[#f3d98b]">Propuesta incompleta: sin PDF ni enlace hasta completarla.</p>
          <ul className="ai-muted m-0 mt-1.5 grid list-none gap-1 p-0 text-[11px] text-[#bac7d8]">{view.reasons.map((reason) => <li key={reason}>{reason}</li>)}</ul>
        </div>
      )}

      {pdf && (
        <div data-deliverables-pdf={pdf.ready ? (pdfHasMissingAnnexes ? 'partial' : 'ready') : 'unavailable'} className="ai-well rounded-lg bg-white/[0.04] px-2.5 py-2">
          <p className="m-0 flex items-start gap-2 text-[12px] font-semibold"><FileText size={14} aria-hidden="true" className="ai-icon mt-0.5 shrink-0 text-[#8fc1f5]" />
            <span className="min-w-0 [overflow-wrap:anywhere]">{pdf.ready ? pdf.fileName : 'PDF no disponible'}</span></p>
          {pdf.ready ? (
            <>
              <p className="ai-muted m-0 mt-1 text-[11px] text-[#bac7d8]">
                {pdfHasMissingAnnexes
                  ? `PDF generado sin ${plural(pdf.missingAnnexes.length, 'anexo', 'anexos')} (incompleto)`
                  : 'PDF fusionado listo'} · {plural(pdf.pageCount, 'página', 'páginas')} · {formatBytes(pdf.sizeBytes)} · {pdf.annexCount ? plural(pdf.annexCount, 'anexo incluido', 'anexos incluidos') : 'sin anexos'}
              </p>
              {pdf.missingAnnexes.length > 0 && (
                <p role="alert" data-deliverables-missing className="ai-warn m-0 mt-1 text-[11px] text-[#f3d98b] [overflow-wrap:anywhere]">
                  {plural(pdf.missingAnnexes.length, 'anexo no incluido', 'anexos no incluidos')} (sin archivo en este equipo): {pdf.missingAnnexes.join(', ')}
                </p>
              )}
              {!pdfAvailable && <p className="ai-muted m-0 mt-1 text-[11px] text-[#bac7d8]">El archivo ya no está en memoria: pide al asistente que lo genere de nuevo.</p>}
              <div className="mt-2 flex flex-wrap gap-2">
                {onDownloadPdf && <button type="button" disabled={!pdfAvailable} onClick={onDownloadPdf} className={primary}><Download size={14} aria-hidden="true" />Descargar PDF</button>}
                {onSharePdf && <button type="button" disabled={!pdfAvailable} onClick={onSharePdf} className={secondary}><Share2 size={14} aria-hidden="true" />Compartir PDF</button>}
              </div>
            </>
          ) : <p className="ai-error m-0 mt-1 text-[11px] text-[#ffb5bd]">{pdf.reason}</p>}
        </div>
      )}

      {link && (
        <div data-deliverables-link={link.published ? 'published' : link.publishing ? 'publishing' : 'unpublished'} className={`ai-well rounded-lg bg-white/[0.04] px-2.5 py-2 ${pdf ? 'mt-2' : ''}`}>
          <p className="m-0 flex items-center gap-2 text-[12px] font-semibold"><Link2 size={14} aria-hidden="true" className="ai-icon shrink-0 text-[#8fc1f5]" />
            {link.published ? 'Enlace del visor' : link.publishing ? 'Publicando el enlace…' : 'Sin enlace publicado'}</p>
          {link.published ? (
            <>
              {/* Completo y seleccionable: nunca recortado, para poder copiarlo a mano. */}
              <p data-deliverables-url className="ai-code m-0 mt-1.5 select-all break-all rounded-md bg-[#0f1a2a] px-2 py-1.5 font-mono text-[11px] text-white">{link.shareUrl}</p>
              <p className="ai-muted m-0 mt-1 text-[11px] text-[#bac7d8]">
                {expiry ? `Vigente hasta el ${expiry}` : 'Vigente'}{link.validityDays ? ` (${link.validityDays} días)` : ''}
                {link.staleSinceUpdate && <span className="ai-warn text-[#f3d98b]"> · La propuesta cambió después de publicarlo: el visor muestra la versión anterior.</span>}
              </p>
              <div className="mt-2 flex flex-wrap gap-2">
                {onCopyLink && <button type="button" onClick={onCopyLink} className={primary}><Copy size={14} aria-hidden="true" />{copied ? 'Enlace copiado' : 'Copiar enlace'}</button>}
                {onOpenLink && <button type="button" onClick={onOpenLink} className={secondary}><ExternalLink size={14} aria-hidden="true" />Abrir enlace</button>}
              </div>
            </>
          ) : <p className="ai-muted m-0 mt-1 text-[11px] text-[#bac7d8] [overflow-wrap:anywhere]">{link.reason}</p>}
        </div>
      )}
    </section>
  );
};
