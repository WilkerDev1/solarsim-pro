import React from 'react';
import { EditableText } from '../../editor/EditableText';
import type { FinancialSummaryResult, ProjectSimulation } from '../../../../types';
import type { PDFColorTheme } from '../../../../constants/pdfThemes';
import type { ExecutiveSummaryModel } from './executiveSummaryModel';

interface RowsProps {
  project: ProjectSimulation;
  summary: FinancialSummaryResult;
  activeTheme: PDFColorTheme;
  model: ExecutiveSummaryModel;
}

export const SummaryPaybackRow: React.FC<RowsProps> = ({ project, summary, activeTheme, model }) => {
  const { paybackReached, totalPaybackMonths, paybackText, paybackPct, freePct, freeYears, paybackYearsRaw } = model;
  // Años de la vida útil (25) que paga la inversión y los que quedan de ganancia neta.
  const paybackYearsLabel = Math.min(25, paybackYearsRaw).toLocaleString('es-DO', { maximumFractionDigits: 1 });
  const recoveryRange = paybackReached ? `Recuperación · 0–${paybackYearsLabel} años` : 'Sin recuperación en 25 años';
  const profitRange = `Ganancia · ${paybackYearsLabel}–25 años`;
  return (
    <>
          {/* FILA 06: RETORNO DE INVERSIÓN (PAYBACK) */}
          <article className="bg-white border border-slate-200 border-l-4 border-l-amber-500 rounded-none p-4 shadow-2xs flex items-center justify-between gap-3.5">
            <div className="flex items-center gap-3.5 min-w-[220px]">
              <div className="w-10 h-10 bg-amber-500 text-white flex items-center justify-center font-mono font-black text-sm shrink-0">
                06
              </div>
              <div>
                <h3 className="text-sm font-black text-slate-950 uppercase tracking-wide leading-tight">
                  <EditableText k="executiveSummary.row6.title" />
                </h3>
              </div>
            </div>

            <div className="flex-1 border-l border-slate-200 pl-4 flex items-center justify-between gap-4">
              <div className="space-y-2">
                <div className="flex items-baseline gap-2">
                  <span className="text-2xl font-black text-amber-600 tracking-tight font-mono leading-none">
                    {paybackText}
                  </span>
                  {paybackReached && <span className="text-xs font-bold text-slate-500 font-mono">
                    ({totalPaybackMonths} meses)
                  </span>}
                </div>

                {/* Barra de amortización lineal: años de recuperación (ámbar) y de ganancia neta (verde) sobre la vida útil */}
                <div className="w-80 pt-0.5">
                  <div className="w-full h-3 bg-slate-200 overflow-hidden flex border border-slate-300">
                    <div
                      className="bg-amber-500 h-full transition-all"
                      style={{ width: `${paybackPct}%` }}
                      title={`Retorno de inversión: ${paybackText}`}
                    ></div>
                    <div
                      className="bg-emerald-600 h-full transition-all"
                      style={{ width: `${freePct}%` }}
                      title={`Generación neta libre de costo: ${freeYears} años`}
                    ></div>
                  </div>
                  <div className="flex justify-between mt-1 text-[8.5px] font-mono font-bold leading-none" data-payback-ranges>
                    <span className="text-amber-600">{recoveryRange}</span>
                    {freePct > 0 && <span className="text-emerald-700">{profitRange}</span>}
                  </div>
                </div>
              </div>
            </div>
          </article>
    </>
  );
};
