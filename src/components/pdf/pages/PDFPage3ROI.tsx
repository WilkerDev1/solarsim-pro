import { PDFPageShell, type PDFPageProps } from '../PDFPageShell';
import { usePdfRenderStatic } from '../PdfRenderContext';
import { IRR_NOT_APPLICABLE_LABEL, PAYBACK_NOT_REACHED_LABEL, isIrrDefined, isPaybackReached } from '../../../../shared/returnIndicators';
import { EditableText } from '../editor/EditableText';
import { cleanClientName } from '../../../../shared/proposalPresentation';
import React from 'react';
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Cell } from 'recharts';

const usd = (value: number) => `$${value.toLocaleString('en-US', { minimumFractionDigits: 2 })}`;

const Heading: React.FC<{ k: string }> = ({ k }) => (
  <h2 className="text-sm font-bold text-gray-800 border-b border-gray-100 pb-1 uppercase tracking-wider"><EditableText k={k} /></h2>
);

/** Indicador financiero de la primera fila (payback, TIR, VAN, ahorro y ROI). */
const Indicator: React.FC<{ k: string; valueClass: string; style?: React.CSSProperties; children: React.ReactNode }> = ({ k, valueClass, style, children }) => (
  <div className="bg-gray-50/80 border border-gray-200 rounded-xl p-2.5 text-center">
    <p className="text-[9.5px] text-gray-500 uppercase font-bold tracking-wider mb-0.5"><EditableText k={k} /></p>
    <p className={valueClass} style={style}>{children}</p>
  </div>
);

/** Fila de la tabla «cómo se calcula»: concepto editable a la izquierda e importe a la derecha. */
const CalcRow: React.FC<{ k: string; row?: string; label?: string; value: string; children: React.ReactNode }> = ({ k, row, label = 'text-gray-800', value, children }) => (
  <tr className={row}><td className={`px-4 py-1.5 ${label}`}><EditableText k={k} /></td><td className={`px-4 py-1.5 text-right ${value}`}>{children}</td></tr>
);

const PDFPage3ROIView: React.FC<PDFPageProps> = (page) => {
  const { project, summary, activeTheme } = page;
  const isStatic = usePdfRenderStatic();
  const cf25 = summary.cashFlow25Years;
  const initialOutflowUSD = summary.contractPriceUSD ?? summary.initialOutflowUSD ?? summary.grossInvestmentUSD;
  const cumulativeChartData = [
    { yearLabel: '0', year: 0, cumulative: -initialOutflowUSD },
    ...cf25.map((c) => ({ yearLabel: `${c.year}`, year: c.year, cumulative: c.cumulativeCashFlowUSD })),
  ];

  const paybackReached = isPaybackReached(summary);
  const paybackYearObj = cf25.find((c) => c.year === Math.ceil(summary.paybackYears)) || cf25[2] || cf25[0];
  const themed = { color: activeTheme.primary };
  /** Hito de la tabla de años: ahorro del año y flujo acumulado; `themedCumulative` lo pinta con el color del tema. */
  const milestone = (year: (typeof cf25)[number], label: React.ReactNode, row: string, cumulative: string, themedCumulative = false, themedLabel = false) => (
    <tr className={row}>
      <td className={`px-4 py-1.5${themedLabel ? '' : ' font-bold'}`} style={themedLabel ? themed : undefined}>{label}</td>
      <td className="px-4 py-1.5 text-right">{usd(year.savingsUSD)}</td>
      <td className={`px-4 py-1.5 text-right ${cumulative}`} style={themedCumulative ? themed : undefined}>{usd(year.cumulativeCashFlowUSD)}</td>
    </tr>
  );

  return (
    <PDFPageShell {...page} sectionId="roi">
      <div className="px-10 pt-3 pb-3 flex-1 flex flex-col gap-2.5 relative z-10 min-h-0">
        <div className="space-y-2">
          <Heading k="roi.indicatorsHeading" />
          <div className="grid grid-cols-5 gap-2.5">
            <Indicator k="roi.indicator.payback" valueClass="text-lg font-bold text-gray-900">
              {paybackReached ? <>{summary.paybackYears} <span className="text-[10px] font-medium text-gray-500"><EditableText k="roi.indicator.paybackUnit" /></span></> : PAYBACK_NOT_REACHED_LABEL}
            </Indicator>
            <Indicator k="roi.indicator.irr" valueClass="text-lg font-bold" style={themed}>{isIrrDefined(summary) ? `${summary.irrPct}%` : IRR_NOT_APPLICABLE_LABEL}</Indicator>
            <Indicator k="roi.indicator.npv" valueClass="text-sm font-bold text-gray-900">{usd(summary.npvUSD)}</Indicator>
            <Indicator k="roi.indicator.savings25" valueClass="text-sm font-bold text-green-700">{usd(summary.total25YearSavingsUSD)}</Indicator>
            <Indicator k="roi.indicator.roi" valueClass="text-lg font-bold text-gray-900">{summary.roi25YrPct}%</Indicator>
          </div>
        </div>

        <div className="space-y-2">
          <Heading k="roi.calcHeading" />
          <div className="border border-gray-200 rounded-lg overflow-hidden text-[11px]">
            <table className="w-full text-left">
              <tbody className="divide-y divide-gray-200 text-gray-700 font-semibold">
                <tr className="bg-gray-50/60">
                  <td className="px-4 py-1.5 text-gray-800 w-1/2"><EditableText k="roi.calc.client" /></td>
                  <td className="px-4 py-1.5 text-right font-bold uppercase text-gray-900">{cleanClientName(project.client.name || 'Cliente')}</td>
                </tr>
                <CalcRow k="roi.calc.capacity" value="font-bold">{summary.systemCapacityKWp.toFixed(2)} kWp</CalcRow>
                {summary.itbisSavedUSD > 0 && (
                  <>
                    <CalcRow k="roi.calc.listPrice" row="bg-gray-50/60" value="font-bold text-gray-500 font-mono">{usd(summary.grossInvestmentUSD + summary.itbisSavedUSD)}</CalcRow>
                    <CalcRow k="roi.calc.itbis" value="font-bold text-green-700 font-mono">-{usd(summary.itbisSavedUSD)}</CalcRow>
                  </>
                )}
                <CalcRow k="roi.calc.contract" row="bg-gray-50/60 font-bold" label="text-gray-900" value="font-bold text-gray-900 font-mono">{usd(summary.grossInvestmentUSD)}</CalcRow>
                <CalcRow k="roi.calc.credit" value="font-bold text-green-700 font-mono">-{usd(summary.ley5707CreditUSD)}</CalcRow>
                <CalcRow k="roi.calc.net" row="bg-emerald-50/80 font-bold text-emerald-950 border-t border-emerald-200" label="text-emerald-950" value="font-black text-emerald-800 font-mono">{usd(summary.netInvestmentUSD)}</CalcRow>
              </tbody>
            </table>
          </div>
        </div>

        <div className="space-y-2">
          <Heading k="roi.tableHeading" />
          <div className="border border-gray-200 rounded-lg overflow-hidden text-[11px]">
            <table className="w-full text-left">
              <thead className="text-white uppercase font-bold text-[10px]" style={{ backgroundColor: activeTheme.primary }}>
                <tr>
                  <th className="px-4 py-1.5"><EditableText k="roi.table.year" /></th>
                  <th className="px-4 py-1.5 text-right"><EditableText k="roi.table.savings" /></th>
                  <th className="px-4 py-1.5 text-right"><EditableText k="roi.table.cumulative" /></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-200 text-gray-700 font-semibold">
                {milestone(cf25[0], <EditableText k="roi.table.year1" />, 'bg-gray-50/60', 'text-red-600 font-bold')}
                {paybackReached && milestone(paybackYearObj, <>Año {paybackYearObj.year} (Retorno: {summary.paybackYears} años)</>, `font-bold ${activeTheme.accentLightBg}`, 'font-bold', true, true)}
                {milestone(cf25[9] || cf25[0], <EditableText k="roi.table.year10" />, 'bg-gray-50/60', 'text-green-700 font-bold')}
                {milestone(cf25[cf25.length - 1] || cf25[0], <EditableText k="roi.table.year25" />, 'font-bold', 'font-bold', true)}
              </tbody>
            </table>
          </div>
        </div>

        <div className="space-y-2 mt-auto">
          <Heading k="roi.table.total25" />
          <div className="h-[180px] w-full bg-gray-50/70 border border-gray-200 rounded-xl p-2.5">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={cumulativeChartData} margin={{ top: 10, right: 10, left: 0, bottom: 20 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                <XAxis dataKey="yearLabel" tick={{ fontSize: 9, fill: '#64748b', fontWeight: 'bold' }} />
                <YAxis tick={{ fontSize: 9, fill: '#64748b', fontWeight: 'bold' }} tickFormatter={(val: number) => `$${(val / 1000).toFixed(0)}k`} />
                <Tooltip formatter={(val: number) => [`$${val.toLocaleString()} USD`, 'Beneficio Acumulado']} />
                <Bar isAnimationActive={!isStatic} dataKey="cumulative" radius={[2, 2, 0, 0]}>
                  {cumulativeChartData.map((entry, index) => (<Cell key={`cell-${index}`} fill={entry.cumulative < 0 ? '#ef4444' : activeTheme.barColor} />))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>
    </PDFPageShell>
  );
};

export const PDFPage3ROI = React.memo(PDFPage3ROIView); // memo: no se vuelve a pintar si sus props no cambian
