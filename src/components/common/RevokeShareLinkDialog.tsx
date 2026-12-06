import React from 'react';
import { AlertCircle, Ban, RefreshCw } from 'lucide-react';

interface RevokeShareLinkDialogProps {
  open: boolean;
  linkId: string;
  label: string;
  busy: boolean;
  error?: string | null;
  onCancel: () => void;
  onConfirm: () => void;
}

/**
 * Confirmación explícita para revocar un enlace público en el servidor.
 * A diferencia de «Ocultar del historial», esta acción invalida el acceso para cualquiera con la URL o QR.
 */
export const RevokeShareLinkDialog: React.FC<RevokeShareLinkDialogProps> = ({
  open,
  linkId,
  label,
  busy,
  error,
  onCancel,
  onConfirm,
}) => {
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs animate-in fade-in duration-150">
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="share-revoke-title"
        onKeyDown={(event) => {
          if (event.key === 'Escape' && !busy) {
            event.preventDefault();
            event.stopPropagation();
            onCancel();
          }
        }}
        className="mobile-dialog w-full max-w-md rounded-2xl border border-rose-500/40 bg-white dark:bg-[#18181b] p-5 shadow-2xl flex flex-col gap-4"
      >
        <div className="flex items-start gap-3">
          <div className="p-2.5 rounded-xl bg-rose-500/10 text-rose-600 dark:text-rose-400 shrink-0">
            <Ban className="w-5 h-5" />
          </div>
          <div className="space-y-1.5 min-w-0">
            <h4 id="share-revoke-title" className="text-sm font-bold text-slate-900 dark:text-white">
              ¿Revocar enlace público en el servidor?
            </h4>
            <p className="text-xs text-slate-600 dark:text-zinc-300 leading-relaxed">
              Esta acción desactiva de inmediato el enlace{' '}
              <span className="font-mono font-semibold text-rose-600 dark:text-rose-400">/p/{linkId}</span>{' '}
              ({label}). Nadie podrá volver a abrir esta propuesta con la URL ni con el código QR.
            </p>
            <p className="text-[11px] text-slate-500 dark:text-zinc-400">
              Si solo quieres quitarlo de tu lista en este dispositivo sin invalidar el enlace, usa «Ocultar del historial».
            </p>
          </div>
        </div>

        {error && (
          <div role="alert" className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-700 dark:text-rose-300 text-xs flex items-start gap-2">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}

        <div className="mobile-actions flex items-center justify-end gap-2 pt-1">
          <button
            type="button"
            autoFocus
            disabled={busy}
            onClick={onCancel}
            className="px-3.5 py-2 rounded-xl text-xs font-semibold border border-slate-200 dark:border-zinc-700 text-slate-700 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-zinc-800 transition-colors cursor-pointer disabled:opacity-50"
          >
            Cancelar
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={onConfirm}
            className="px-4 py-2 rounded-xl text-xs font-bold bg-rose-600 hover:bg-rose-500 text-white transition-colors cursor-pointer inline-flex items-center gap-1.5 disabled:opacity-50"
          >
            {busy ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Ban className="w-3.5 h-3.5" />}
            <span>{busy ? 'Revocando...' : 'Sí, revocar enlace'}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
