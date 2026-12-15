import { PDFPageShell, type PDFPageProps } from '../PDFPageShell';
import { IRR_NOT_APPLICABLE_LABEL, PAYBACK_NOT_REACHED_LABEL, isIrrDefined, isPaybackReached } from '../../../../shared/returnIndicators';
import { EditableText } from '../editor/EditableText';
import React from 'react';
import { ShieldCheck } from 'lucide-react';

const usd = (value: number) => `$${value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const COLUMNS = ['cashFlow.table.energy', 'cashFlow.table.energySavings', 'cashFlow.table.incentive', 'cashFlow.table.annualSavings', 'cashFlow.table.cashFlow'];

const PDFPage4CashFlowView: React.FC<PDFPageProps> = (page) => {
  const { summary, activeTheme } = page;
  const cf25 = summary.cashFlow25Years;
  const initialOutflow = summary.contractPriceUSD ?? summary.initialOutflowUSD ?? summary.grossInvestmentUSD;
  const paybackReached = isPaybackReached(summary);
  const themed = { color: activeTheme.primary };
  /** Indicador del resumen inferior; `accent` lo pinta con el color del tema. */
  const indicator = (k: string, value: React.ReactNode, accent = false) => (
    <div>
      <p className="text-slate-400 text-[8.5px] uppercase tracking-wider font-bold mb-0.5"><EditableText k={k} /></p>
      <p className={accent ? 'font-bold' : 'font-bold text-slate-900'} style={accent ? themed : undefined}>{value}</p>
    </div>
  );

  return (
    <PDFPageShell {...page} sectionId="cashFlow">
      <div className="px-10 pt-2 pb-3 flex-1 flex flex-col justify-between gap-2 relative z-10 min-h-0">
        {/* Flujo de caja detallado: 7 columnas, año 0 y años 1 a 25 */}
        <div className="border border-slate-200 rounded-xl overflow-hidden shadow-xs text-xs flex-1 flex flex-col">
          <table className="w-full text-left border-collapse flex-1">
            <thead className="text-white font-bold uppercase tracking-wider text-[9px] shrink-0" style={{ backgroundColor: activeTheme.primary }}>
              <tr>
                <th className="px-2 py-1 w-10 text-center"><EditableText k="cashFlow.table.year" /></th>
                {COLUMNS.map((id) => <th key={id} className="px-2 py-1 text-right"><EditableText k={id} /></th>)}
                <th className="px-2 py-1 text-right font-bold"><EditableText k="cashFlow.table.cumulative" /></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-slate-700 font-semibold text-[9px]">
              <tr className="bg-red-50/70 text-red-700 font-bold">
                <td className="px-2 py-0.5 text-center">0</td>
                {COLUMNS.slice(1).map((id) => <td key={id} className="px-2 py-0.5 text-right text-slate-400">-</td>)}
                <td className="px-2 py-0.5 text-right text-red-600">-{usd(initialOutflow)}</td>
                <td className="px-2 py-0.5 text-right text-red-600 font-extrabold">-{usd(initialOutflow)}</td>
              </tr>

              {cf25.map((row) => {
                const isPaybackYear = paybackReached && row.year === Math.ceil(summary.paybackYears);
                const isCumulativeNegative = row.cumulativeCashFlowUSD < 0;
                return (
                  <tr key={row.year} className={isPaybackYear ? `${activeTheme.accentLightBg} font-bold border-y border-slate-300` : row.year % 2 === 0 ? 'bg-slate-50/60' : 'bg-white'}>
                    <td className="px-2 py-[1px] text-center font-bold">{row.year}</td>
                    <td className="px-2 py-[1px] text-right font-medium">{row.productionKWh.toLocaleString()}</td>
                    <td className="px-2 py-[1px] text-right font-medium">{usd(row.savingsUSD)}</td>
                    <td className="px-2 py-[1px] text-right font-semibold" style={{ color: activeTheme.secondary }}>{row.taxCreditUSD > 0 ? usd(row.taxCreditUSD) : '$0.00'}</td>
                    <td className="px-2 py-[1px] text-right font-semibold text-slate-900">{usd(row.savingsUSD + row.taxCreditUSD)}</td>
                    <td className="px-2 py-[1px] text-right font-semibold" style={themed}>{usd(row.netCashFlowUSD)}</td>
                    <td className="px-2 py-[1px] text-right font-bold" style={{ color: isCumulativeNegative ? '#dc2626' : activeTheme.primary }}>
                      {isCumulativeNegative ? '-' : ''}{usd(Math.abs(row.cumulativeCashFlowUSD))}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <div className="bg-slate-50/80 border border-slate-200 rounded-xl p-2 shrink-0">
          <h3 className="text-slate-800 font-bold text-[11px] mb-1 border-b border-slate-200 pb-0.5 flex items-center gap-1.5">
            <ShieldCheck className="w-3.5 h-3.5" style={themed} /> <EditableText k="cashFlow.indicatorsHeading" />
          </h3>
          <div className="grid grid-cols-4 gap-y-1 gap-x-3 text-[10.5px]">
            {indicator('cashFlow.indicator.payback', paybackReached ? `${summary.paybackYears} años` : PAYBACK_NOT_REACHED_LABEL)}
            {indicator('cashFlow.indicator.irr', isIrrDefined(summary) ? `${summary.irrPct}%` : IRR_NOT_APPLICABLE_LABEL, true)}
            {indicator('cashFlow.indicator.npv', usd(summary.npvUSD))}
            {indicator('cashFlow.indicator.savings25', usd(summary.total25YearSavingsUSD), true)}
            {indicator('cashFlow.indicator.roi', `${summary.roi25YrPct}%`, true)}
            {indicator('cashFlow.indicator.co2', `${(summary.co2AvoidedTonsPerYear * 25).toFixed(1)} Ton`)}
            {indicator('cashFlow.indicator.pricePerWatt', `$${(summary.salePricePerWattUSD ?? (summary.systemCapacityKWp > 0 ? summary.grossInvestmentUSD / (summary.systemCapacityKWp * 1000) : 0)).toFixed(3)} USD/W`)}
            {indicator('cashFlow.indicator.capacity', `${summary.systemCapacityKWp.toFixed(2)} kWp`)}
          </div>
        </div>
      </div>
    </PDFPageShell>
  );
};

export const PDFPage4CashFlow = React.memo(PDFPage4CashFlowView); // memo: no se vuelve a pintar si sus props no cambian
