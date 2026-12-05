import React from 'react';
import { Check, RefreshCw, Settings, Sparkles, X } from 'lucide-react';

/** Cabecera de la hoja móvil del escáner de precios: título corto, ajustes de IA y cierre de 44 px (sin subtítulo ni modelo). */
export const PriceCatalogSheetHeader: React.FC<{ onOpenSettings: () => void; onClose: () => void }> = ({ onOpenSettings, onClose }) => (
  <div className="scanner-sheet-head flex justify-between border-b border-slate-100 bg-slate-50/80 dark:border-[#272736] dark:bg-[#14141c]">
    <h3 className="min-w-0 truncate text-base font-extrabold">Importar precios</h3>
    <div className="flex items-center">
      <button type="button" onClick={onOpenSettings} className="scanner-sheet-icon" aria-label="Configurar inteligencia artificial">
        <Settings className="w-4 h-4" />
      </button>
      <button type="button" onClick={onClose} className="scanner-sheet-icon" aria-label="Cerrar">
        <X className="w-4 h-4" />
      </button>
    </div>
  </div>
);

interface PriceCatalogSheetFooterProps {
  onClose: () => void;
  /** Con resultado: «Aplicar N precios»; sin él: «Analizar lista». */
  hasResult: boolean;
  applicableCount: number;
  canApply: boolean;
  onApply: () => void;
  canScan: boolean;
  isProcessing: boolean;
  progressStatus?: string;
  onScan: () => void;
}

/** Pie fijo de la hoja móvil (área segura incluida en el CSS): acción principal a todo el ancho y «Cancelar». */
export const PriceCatalogSheetFooter: React.FC<PriceCatalogSheetFooterProps> = ({ onClose, hasResult, applicableCount, canApply, onApply, canScan, isProcessing, progressStatus, onScan }) => (
  <div className="scanner-sheet-foot border-t border-slate-200 dark:border-[#272736]">
    <button type="button" onClick={onClose} className="scanner-sheet-secondary rounded-xl border border-slate-300 text-sm font-semibold dark:border-zinc-700">
      Cancelar
    </button>
    {hasResult ? (
      <button
        type="button"
        disabled={!canApply}
        onClick={onApply}
        className="scanner-sheet-primary rounded-xl bg-emerald-600 text-white text-sm font-extrabold disabled:opacity-50 flex items-center justify-center gap-2"
      >
        <Check className="w-4 h-4" aria-hidden />
        <span>Aplicar {applicableCount} precios</span>
      </button>
    ) : (
      <button
        type="button"
        disabled={!canScan}
        onClick={onScan}
        className="scanner-sheet-primary rounded-xl bg-purple-600 text-white text-sm font-extrabold disabled:opacity-50 flex items-center justify-center gap-2"
      >
        {isProcessing ? <RefreshCw className="w-4 h-4 animate-spin" aria-hidden /> : <Sparkles className="w-4 h-4" aria-hidden />}
        <span className="truncate">{isProcessing ? progressStatus || 'Analizando…' : 'Analizar lista'}</span>
      </button>
    )}
  </div>
);
