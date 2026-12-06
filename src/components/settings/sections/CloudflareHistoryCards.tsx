import React from 'react';
import { Ban, Check, Copy, ExternalLink, Eye, EyeOff, MessageSquare, QrCode } from 'lucide-react';
import { ShareProposalService, SharedProposalRecord } from '../../../services/shareProposalService';

/** Historial de propuestas web en el shell móvil: una tarjeta por enlace con acciones de 44 px (la tabla queda en escritorio). */
export const CloudflareHistoryCards: React.FC<{
  records: SharedProposalRecord[];
  copiedId: string | null;
  canRevoke: boolean;
  hasProject: (projectId: string) => boolean;
  onCopy: (url: string, id: string) => void;
  onOpen: (url: string) => void;
  onQr: (record: SharedProposalRecord) => void;
  onWhatsApp: (record: SharedProposalRecord) => void;
  onOpenProject: (projectId: string) => void;
  onRevoke: (record: SharedProposalRecord) => void;
  onHide: (id: string) => void;
}> = ({ records, copiedId, canRevoke, hasProject, onCopy, onOpen, onQr, onWhatsApp, onOpenProject, onRevoke, onHide }) => (
    <ul aria-label="Historial de propuestas web" className="divide-y divide-slate-100 dark:divide-[#24242a]">
      {records.map((record) => {
        const isRevoked = ShareProposalService.isRecordRevoked(record);
        const timeInfo = ShareProposalService.getRemainingTime(record.createdAt, record.expiresAt, record.revokedAt);
        const isCopied = copiedId === record.id;
        const projectInStore = hasProject(record.projectId);
        const action = 'grid h-11 w-11 shrink-0 place-items-center rounded-xl border border-slate-200 text-slate-600 dark:border-zinc-700 dark:text-zinc-300';
        const disabledAction = `${action} opacity-40 cursor-not-allowed`;
        return (
          <li key={record.id} className="flex flex-col gap-3 p-4" data-share-record={record.id}>
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="break-words text-sm font-bold text-slate-900 dark:text-white">{record.clientName || 'Cliente Sin Nombre'}</p>
                <div className="mt-1 flex flex-wrap items-center gap-1.5">
                  <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] font-bold text-slate-700 dark:bg-zinc-800 dark:text-zinc-300">{record.projectCode}</span>
                  <span className="rounded bg-emerald-500/10 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-emerald-700 dark:text-emerald-400">{record.quoteNumber}</span>
                  {record.systemKWp > 0 && <span className="rounded bg-blue-500/10 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-blue-700 dark:text-blue-400">{record.systemKWp.toFixed(2)} kWp</span>}
                </div>
              </div>
              <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-bold ${isRevoked ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300' : timeInfo.isExpired ? 'bg-rose-500/10 text-rose-700 dark:text-rose-400' : timeInfo.color === 'rose' ? 'bg-amber-500/10 text-amber-700 dark:text-amber-400' : 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'}`}>{timeInfo.badgeText}</span>
            </div>
            <div className="flex items-center justify-between gap-2 text-xs text-slate-600 dark:text-zinc-300">
              <span>{new Date(record.createdAt).toLocaleDateString('es-DO', { day: '2-digit', month: 'short', year: 'numeric' })}</span>
              <span className="font-mono">{timeInfo.formattedText}</span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" data-touch-exempt="" disabled={isRevoked} onClick={() => onCopy(record.shareUrl, record.id)} aria-label={isCopied ? 'Enlace copiado' : 'Copiar enlace'} className={isRevoked ? disabledAction : `${action} ${isCopied ? 'border-emerald-500 bg-emerald-500 text-white' : ''}`}>
                {isCopied ? <Check className="h-4 w-4" aria-hidden="true" /> : <Copy className="h-4 w-4" aria-hidden="true" />}
              </button>
              <button type="button" data-touch-exempt="" disabled={isRevoked} onClick={() => onOpen(record.shareUrl)} aria-label="Abrir propuesta web" className={isRevoked ? disabledAction : action}><ExternalLink className="h-4 w-4" aria-hidden="true" /></button>
              <button type="button" data-touch-exempt="" disabled={isRevoked} onClick={() => onQr(record)} aria-label="Ver código QR" className={isRevoked ? disabledAction : action}><QrCode className="h-4 w-4" aria-hidden="true" /></button>
              <button type="button" data-touch-exempt="" disabled={isRevoked} onClick={() => onWhatsApp(record)} aria-label="Reenviar por WhatsApp" className={isRevoked ? disabledAction : action}><MessageSquare className="h-4 w-4" aria-hidden="true" /></button>
              {projectInStore && <button type="button" data-touch-exempt="" onClick={() => onOpenProject(record.projectId)} aria-label="Abrir el proyecto en el simulador" className={action}><Eye className="h-4 w-4" aria-hidden="true" /></button>}
              {canRevoke && !timeInfo.isExpired && !isRevoked && (
                <button type="button" data-touch-exempt="" onClick={() => onRevoke(record)} aria-label="Revocar enlace en el servidor" title="Revocar enlace en el servidor" className={`${action} border-rose-500/40 text-rose-600 dark:text-rose-400`}><Ban className="h-4 w-4" aria-hidden="true" /></button>
              )}
              <button type="button" data-touch-exempt="" onClick={() => onHide(record.id)} aria-label="Ocultar del historial en este dispositivo" title="Ocultar del historial (solo este dispositivo)" className={`${action} ml-auto text-slate-500 dark:text-zinc-400`}><EyeOff className="h-4 w-4" aria-hidden="true" /></button>
            </div>
          </li>
        );
      })}
    </ul>
);
