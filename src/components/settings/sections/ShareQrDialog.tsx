import React from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { Download, ExternalLink, QrCode, X } from 'lucide-react';
import type { SharedProposalRecord } from '../../../services/shareProposalService';

/** Código QR de una propuesta web: tarjeta centrada en escritorio, hoja de pantalla completa en el shell móvil. */
export const ShareQrDialog: React.FC<{
  record: SharedProposalRecord;
  onClose: () => void;
  onDownload: () => void;
  onOpen: (url: string) => void;
}> = ({ record, onClose, onDownload, onOpen }) => (
    <div className="mobile-sheet-backdrop fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-xs animate-in fade-in duration-150">
      <div role="dialog" aria-modal="true" aria-labelledby="share-qr-title" onKeyDown={(event) => { if (event.key === 'Escape') { event.preventDefault(); onClose(); } }}
        className="mobile-sheet w-full max-w-sm rounded-3xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-[#18181b] p-6 shadow-2xl flex flex-col items-center text-center gap-4 relative [[data-mobile-shell]_&]:justify-center [[data-mobile-shell]_&]:px-4 [[data-mobile-shell]_&]:pb-[max(16px,env(safe-area-inset-bottom))] [[data-mobile-shell]_&]:pt-[calc(56px+env(safe-area-inset-top))]">
        <button
          type="button"
          autoFocus
          aria-label="Cerrar código QR"
          onClick={() => onClose()}
          className="mobile-icon-button absolute top-4 right-4 [[data-mobile-shell]_&]:top-[calc(6px+env(safe-area-inset-top))] p-1.5 rounded-full text-slate-400 hover:text-slate-700 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-zinc-800 transition-colors cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>

        <div className="p-2 rounded-2xl bg-orange-500/10 text-orange-500 dark:text-orange-400">
          <QrCode className="w-6 h-6" />
        </div>

        <div className="space-y-1">
          <h4 id="share-qr-title" className="text-base font-extrabold text-slate-900 dark:text-white tracking-tight">
            {record.clientName}
          </h4>
          <p className="text-xs text-slate-500 dark:text-zinc-400">
            {record.projectCode} • Cotización {record.quoteNumber}
          </p>
        </div>

        {/* Renderizado de Código QR */}
        <div className="p-4 bg-white rounded-2xl shadow-inner border border-slate-100 flex items-center justify-center">
          <QRCodeSVG
            id="qr-code-svg-element"
            value={record.shareUrl}
            size={180}
            level="M"
            includeMargin={false}
          />
        </div>

        <p className="text-[11px] text-slate-500 dark:text-zinc-400 leading-relaxed px-4">
          Escanea este código QR con la cámara de cualquier teléfono móvil para abrir la propuesta interactiva web.
        </p>

        <div className="grid grid-cols-2 gap-2 w-full pt-1 [[data-mobile-shell]_&>button]:min-h-11">
          <button
            type="button"
            onClick={onDownload}
            className="px-3 py-2 rounded-xl text-xs font-bold border border-slate-200 dark:border-zinc-700 text-slate-700 dark:text-zinc-200 hover:bg-slate-100 dark:hover:bg-zinc-800 transition-colors flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Descargar PNG</span>
          </button>

          <button
            type="button"
            onClick={() => {
              onOpen(record.shareUrl);
              onClose();
            }}
            className="px-3 py-2 rounded-xl text-xs font-bold bg-orange-600 hover:bg-orange-500 text-white transition-all flex items-center justify-center gap-1.5 cursor-pointer shadow-xs"
          >
            <ExternalLink className="w-3.5 h-3.5" />
            <span>Abrir Web</span>
          </button>
        </div>
      </div>
    </div>
);
