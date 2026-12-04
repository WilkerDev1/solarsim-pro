/**
 * Tarjeta de entregables del asistente: una superficie limpia con icono, título («Propuesta lista», «PDF parcial»…), chip de
 * estado real y una línea compacta (`13 pág. · 7.4 MB · 1 anexo`); el enlace REAL del visor, completo y seleccionable, con
 * su vigencia; y como mucho dos botones (primario el PDF, secundario copiar el enlace). Presentación pura: no lee el store
 * ni llama a herramientas; quien la monta decide qué hace cada botón (`AssistantTurnDetails`). Sin enlace nunca muestra una
 * URL que no venga de la respuesta, y solo dice el error accionable real (nunca el texto para el modelo). Si faltan anexos,
 * lo dice siempre (aviso honesto, `role="alert"`). Estilos en `agentPanels.css`.
 */
import React from 'react';
import { Copy, Download, ExternalLink, FileText, Link2, Share2 } from 'lucide-react';
import { formatBytes, formatExpiry, linkNotice, type DeliverablesCardView } from './toolCards';
import { CardHead, type CardTone } from './cardChrome';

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

const primary = 'ai-btn-primary min-h-[44px]';
const secondary = 'ai-btn-secondary min-h-[44px]';
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export const DeliverablesCard: React.FC<DeliverablesCardProps> = ({ view, pdfAvailable = true, onDownloadPdf, onSharePdf, onCopyLink, onOpenLink, copied = false }) => {
  const { pdf, link } = view;
  const expiry = link?.published ? formatExpiry(link.expiresAt) : undefined;
  const pdfReady = !!(pdf && pdf.ready);
  const pdfHasMissingAnnexes = !!(pdf && pdf.ready && pdf.missingAnnexes.length > 0);
  const cardState = !view.complete ? 'incomplete' : pdfHasMissingAnnexes ? 'partial-annexes' : 'complete';
  const published = link?.published ? link : undefined;
  const notice = link && !link.published ? linkNotice(link) : null;
  const [title, chip]: [string, readonly [string, CardTone] | undefined] = !view.complete ? ['Propuesta incompleta', ['Incompleta', 'warn']]
    : pdf && !pdf.ready ? ['PDF no disponible', ['Sin PDF', 'error']]
      : pdfHasMissingAnnexes ? ['PDF parcial', ['Parcial', 'warn']]
        : pdfReady ? ['Propuesta lista', ['Listo', 'ok']]
          : published ? ['Enlace listo', ['Listo', 'ok']]
            : link && !link.published && link.publishing ? ['Enlace de la propuesta', ['Publicando', 'live']]
              : ['Enlace de la propuesta', undefined];
  // Botones: como mucho dos. Con PDF, el primario es el PDF y el secundario copiar el enlace (si existe y hay permiso) o
  // compartir el archivo; sin PDF, abrir y copiar el enlace.
  const pdfButton = pdfReady && onDownloadPdf;
  const copyButton = published && onCopyLink;
  return (
    <section aria-label={`Entregables de ${view.name}`} data-deliverables-card={cardState} className="ai-card">
      <CardHead icon={pdfReady || !link ? FileText : Link2} title={title} chip={chip} />
      {!view.complete && (
        <div data-deliverables-incomplete="">
          <p className="ai-card-meta ai-warn">Sin PDF ni enlace hasta completarla.</p>
          <ul className="ai-card-notes">{view.reasons.map((reason) => <li key={reason}>{reason}</li>)}</ul>
        </div>
      )}

      {pdf && (
        <div data-deliverables-pdf={pdf.ready ? (pdfHasMissingAnnexes ? 'partial' : 'ready') : 'unavailable'}>
          {pdf.ready ? (
            <>
              <p className="ai-card-meta" data-deliverables-meta="">
                {pdf.pageCount} pág. · {formatBytes(pdf.sizeBytes)} · {pdf.annexCount ? plural(pdf.annexCount, 'anexo', 'anexos') : 'sin anexos'}
              </p>
              {pdf.missingAnnexes.length > 0 && (
                <p role="alert" data-deliverables-missing="" className="ai-card-meta ai-warn ai-card-break">
                  {plural(pdf.missingAnnexes.length, 'anexo no incluido', 'anexos no incluidos')} (sin archivo en este equipo): {pdf.missingAnnexes.join(', ')}
                </p>
              )}
              {!pdfAvailable && <p className="ai-card-meta">El archivo ya no está en memoria: pide al asistente que lo genere de nuevo.</p>}
            </>
          ) : <p className="ai-card-meta ai-error">{pdf.reason}</p>}
        </div>
      )}

      {link && (
        <div data-deliverables-link={link.published ? 'published' : link.publishing ? 'publishing' : 'unpublished'} className="ai-card-link">
          {published ? (
            <>
              {/* Completo y seleccionable: nunca recortado, para poder copiarlo a mano. */}
              <p data-deliverables-url="" className="ai-card-url select-all break-all">{published.shareUrl}</p>
              <p className="ai-card-meta">
                {expiry ? `Vigente hasta el ${expiry}` : 'Vigente'}{published.validityDays ? ` · ${published.validityDays} días` : ''}
              </p>
              {published.staleSinceUpdate && <p className="ai-card-meta ai-warn">La propuesta cambió después de publicarlo: el visor muestra la versión anterior.</p>}
            </>
          ) : !link.published && link.publishing ? (
            <p className="ai-card-meta">{notice}</p>
          ) : notice ? (
            <p className="ai-card-meta ai-error ai-card-break">{notice}</p>
          ) : (
            <p className="ai-card-meta">Sin enlace publicado</p>
          )}
        </div>
      )}

      {(pdfButton || copyButton || (published && onOpenLink) || (pdfReady && onSharePdf)) && (
        <div className="ai-card-actions">
          {pdfButton && <button type="button" disabled={!pdfAvailable} onClick={onDownloadPdf} className={primary}><Download size={15} aria-hidden="true" />Descargar PDF</button>}
          {!pdfButton && published && onOpenLink && <button type="button" onClick={onOpenLink} className={primary}><ExternalLink size={15} aria-hidden="true" />Abrir enlace</button>}
          {copyButton && <button type="button" onClick={onCopyLink} className={secondary}><Copy size={15} aria-hidden="true" />{copied ? 'Enlace copiado' : 'Copiar enlace'}</button>}
          {pdfButton && !copyButton && onSharePdf && <button type="button" disabled={!pdfAvailable} onClick={onSharePdf} className={secondary}><Share2 size={15} aria-hidden="true" />Compartir PDF</button>}
        </div>
      )}
    </section>
  );
};
