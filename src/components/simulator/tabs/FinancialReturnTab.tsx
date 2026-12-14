import React, { useMemo } from 'react';
import { ProjectSimulation, FinancialSummaryResult } from '../../../types';
import { resolveAssumptions } from '../../../../shared/assumptions';
import { hasSavingsComparison, noSavingsNote, resolveSavingsBasis } from '../../../../shared/offGridSupply';
import { IRR_NOT_APPLICABLE_LABEL, PAYBACK_NOT_REACHED_LABEL, isIrrDefined, isPaybackReached } from '../../../../shared/returnIndicators';
import { BarChart, Bar, Cell, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from 'recharts';
import { useShellMode } from '../../../features/shell/useShellMode';
import { useEnergyCalculationMode } from '../../../features/application/useApplicationFeatures';
import { proposalCompleteness } from '../../../domain/proposalCompleteness';
import { buildEnergySummary, buildReturnStrip } from './summary/viewSummaries';
import { ReturnSummaryStrip } from './summary/ViewSummaryPanels';

interface FinancialReturnTabProps {
  project: ProjectSimulation;
  summary: FinancialSummaryResult;
}

type CashFlowYear = FinancialSummaryResult['cashFlow25Years'][number];

/** Importe con dos decimales; `usdMin2` conserva los decimales de más que traiga el valor (tabla de flujo de caja). */
const usd = (value: number) => `$${value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const usdMin2 = (value: number) => `$${value.toLocaleString('en-US', { minimumFractionDigits: 2 })}`;
const signed = (value: number, format: (value: number) => string) => `${value < 0 ? '-' : ''}${format(Math.abs(value))}`;

/** Tarjeta de indicador principal: rótulo, valor y nota. */
const Kpi: React.FC<{ label: string; note: string; noteClass?: string; children: React.ReactNode }> = ({ label, note, noteClass = 'text-emerald-700 font-semibold', children }) => (
  <div className="bg-white border border-slate-200 rounded-xl p-3.5 shadow-sm">
    <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 block mb-1">{label}</span>
    <div className="flex flex-wrap items-baseline gap-x-1">{children}</div>
    <span className={`text-[11px] ${noteClass} block mt-0.5`}>{note}</span>
  </div>
);

/** Tabla con su banda de título; `extraClass` añade las clases de la tabla fija en móvil. */
const TableCard: React.FC<{ title: string; extraClass?: string; head: React.ReactNode; children: React.ReactNode }> = ({ title, extraClass = '', head, children }) => (
  <div className={`bg-white border border-slate-200 rounded-xl overflow-x-auto shadow-xs shrink-0${extraClass}`}>
    <div className="bg-[#2d5f47] text-white px-4 py-3 font-bold text-xs uppercase tracking-wider">{title}</div>
    <table className="w-full text-left text-xs border-collapse">
      <thead className="bg-slate-100 font-bold text-slate-700 border-b border-slate-200">
        <tr>{head}</tr>
      </thead>
      <tbody className="divide-y divide-slate-200 text-slate-700 font-semibold">{children}</tbody>
    </table>
  </div>
);

/** Fila de la tabla de inversión: concepto e importe en USD. `emphasis` es una fila de total (más alta). */
const InvestmentRow: React.FC<{ row?: string; label: string; labelClass: string; valueClass: string; emphasis?: boolean; children: React.ReactNode }> = ({ row = '', label, labelClass, valueClass, emphasis, children }) => {
  const pad = emphasis ? 'py-2.5 px-4' : 'py-2 px-4';
  return (
    <tr className={`hover:bg-slate-50${row}`}>
      <td className={`${pad} ${labelClass}`}>{label}</td>
      <td className={`${pad} text-right font-mono ${valueClass}`}>{children} USD</td>
    </tr>
  );
};

const IndicatorRow: React.FC<{ label: React.ReactNode; detail: React.ReactNode; mono?: boolean; children: React.ReactNode }> = ({ label, detail, mono, children }) => (
  <tr>
    <td className="py-2.5 px-4 font-bold text-slate-800">{label}</td>
    <td className={`py-2.5 px-4 text-right font-bold text-emerald-700${mono ? ' font-mono' : ''}`}>{children}</td>
    <td className="py-2.5 px-4 text-slate-500 text-[11px] font-normal">{detail}</td>
  </tr>
);

export const FinancialReturnTab: React.FC<FinancialReturnTabProps> = ({ project, summary }) => {
  const assumptions = resolveAssumptions(project);
  const mobile = useShellMode() === 'mobile';
  // Franja al pie: inversión, venta /Wp y la factura de Energía (`buildBillBreakdown` recorre el motor: solo al cambiar).
  const calculationMode = useEnergyCalculationMode();
  const strip = useMemo(() => {
    const completeness = proposalCompleteness(project);
    return buildReturnStrip(summary, completeness, buildEnergySummary(project, calculationMode, completeness));
  }, [project, summary, calculationMode]);
  const cf25 = summary?.cashFlow25Years || [];
  const cumulativeChartData = cf25.map((row) => ({
    yearLabel: `Año ${row.year}`,
    cumulative: Math.round(row.cumulativeCashFlowUSD || 0),
    netCashFlow: Math.round(row.netCashFlowUSD || 0),
  }));

  // Sistema aislado sin comparación (o generador sin costo): no hay ahorro que mostrar; nunca tarjetas en cero.
  const savingsBasis = resolveSavingsBasis(project.rates);
  const comparable = hasSavingsComparison(savingsBasis);
  const paybackReached = isPaybackReached(summary);
  const irrDefined = isIrrDefined(summary);
  const paybackYear = Math.ceil(summary.paybackYears);

  /** Hito del resumen anual (año 1, payback, 10 y 25): ahorro, incentivo, total y beneficio acumulado del año. */
  const milestone = (year: CashFlowYear | undefined, label: React.ReactNode, style: { row?: string; label: string; total?: string; cumulative: string }, cumulative: (value: number) => string = usd) => {
    const savings = year?.savingsUSD || 0;
    const tax = year?.taxCreditUSD || 0;
    return (
      <tr className={`hover:bg-slate-50${style.row ?? ''}`}>
        <td className={`py-2.5 px-4 ${style.label}`}>{label}</td>
        <td className="py-2.5 px-4 text-right">{usd(savings)}</td>
        <td className="py-2.5 px-4 text-right text-emerald-700">{usd(tax)}</td>
        <td className={`py-2.5 px-4 text-right${style.total ?? ''}`}>{usd(savings + tax)}</td>
        <td className={`py-2.5 px-4 text-right font-bold ${style.cumulative}`}>{cumulative(year?.cumulativeCashFlowUSD || 0)}</td>
      </tr>
    );
  };

  return (
    <div className="space-y-6 shrink-0">
      {!comparable && (
        <div
          role={savingsBasis === 'generator_missing_cost' ? 'alert' : 'note'}
          data-savings-state={savingsBasis}
          className="rounded-xl border border-amber-400 bg-amber-50 px-4 py-3 text-sm text-amber-950 dark:bg-amber-950 dark:text-amber-100"
        >
          <span className="block text-[10px] font-bold uppercase tracking-wider mb-1">
            {savingsBasis === 'generator_missing_cost' ? 'Ahorro incompleto' : 'Sin comparación'}
          </span>
          {noSavingsNote(savingsBasis)}
        </div>
      )}
      {comparable && (
        <div className="grid grid-cols-[repeat(auto-fit,minmax(150px,1fr))] [&>*]:min-w-0 [&>*]:[overflow-wrap:anywhere] gap-3 shrink-0">
          <Kpi label="PERÍODO DE RETORNO (PAYBACK)" note="Recuperación de inversión neta">
            {paybackReached ? (<>
              <span className="text-2xl font-black text-emerald-800">{summary.paybackYears}</span>
              <span className="text-xs text-slate-600 font-bold">Años</span>
            </>) : <span className="text-xl font-black text-red-700">{PAYBACK_NOT_REACHED_LABEL}</span>}
          </Kpi>
          <Kpi label="TASA INTERNA DE RETORNO (TIR)" note="Rentabilidad anualizada (IRR)">
            <span className={irrDefined ? 'text-2xl font-black text-emerald-700' : 'text-xl font-black text-red-700'}>{irrDefined ? `${summary.irrPct}%` : IRR_NOT_APPLICABLE_LABEL}</span>
          </Kpi>
          <Kpi label="VALOR ACTUAL NETO (VAN)" note={`Tasa de descuento: ${assumptions.discountRatePct}%`} noteClass="text-slate-500 font-medium">
            <span className="text-xl font-bold text-slate-900">{usd(summary.npvUSD)}</span>
          </Kpi>
          <Kpi label="AHORRO ACUMULADO 25 AÑOS" note="Beneficio neto proyectado">
            <span className="text-xl font-bold text-emerald-800">{usd(summary.total25YearSavingsUSD)}</span>
          </Kpi>
          <Kpi label="RETORNO DE INVERSIÓN (ROI)" note="ROI a 25 años">
            <span className="text-2xl font-black text-emerald-800">{summary.roi25YrPct}%</span>
          </Kpi>
        </div>
      )}

      {/* Tabla 1: inversión inicial e incentivos */}
      <TableCard
        title={comparable ? 'Cálculo de Ahorro y Retorno de Inversión' : 'Inversión e Incentivos Fiscales'}
        head={<>
          <th className="py-2.5 px-4 w-[60%]">CONCEPTO FINANCIERO</th>
          <th className="py-2.5 px-4 text-right w-[40%]">VALOR (USD)</th>
        </>}
      >
        {summary.itbisSavedUSD > 0 && (
          <>
            <InvestmentRow label="Precio de Lista con ITBIS (USD)" labelClass="text-slate-600" valueClass="text-slate-600">{usd(summary.grossInvestmentUSD + summary.itbisSavedUSD)}</InvestmentRow>
            <InvestmentRow label="Exoneración 18% ITBIS (Ley 57-07) (USD)" labelClass="text-emerald-800 font-semibold" valueClass="font-bold text-emerald-700">-{usd(summary.itbisSavedUSD)}</InvestmentRow>
          </>
        )}
        <InvestmentRow emphasis row=" bg-slate-100/60 font-bold" label="Total a Pagar en Contrato (Año 0) (USD)" labelClass="text-slate-900" valueClass="font-bold text-slate-900">{usd(summary.grossInvestmentUSD)}</InvestmentRow>
        {summary.ley5707CreditUSD > 0 && (
          <InvestmentRow label="Crédito Fiscal 40% DGII (Ley 57-07 a 3 años) (USD)" labelClass="text-emerald-800 font-semibold" valueClass="font-bold text-emerald-700">-{usd(summary.ley5707CreditUSD)}</InvestmentRow>
        )}
        <InvestmentRow emphasis row=" bg-emerald-50/70 font-bold border-t-2 border-emerald-200" label="Inversión Neta Final tras Crédito Fiscal (USD)" labelClass="text-emerald-950" valueClass="font-black text-emerald-800 text-sm">{usd(summary.netInvestmentUSD)}</InvestmentRow>
      </TableCard>

      {comparable && (<>
        {/* Tabla 2: resumen de ahorro anual y retorno de inversión */}
        <TableCard
          title="Resumen de Ahorro Anual y Retorno de Inversión"
          extraClass={mobile ? ' sim-m-sticky-table' : ''}
          head={<>
            <th className="py-2.5 px-4">AÑO</th>
            <th className="py-2.5 px-4 text-right">AHORRO ENERGÉTICO (USD)</th>
            <th className="py-2.5 px-4 text-right">INCENTIVO FISCAL (USD)</th>
            <th className="py-2.5 px-4 text-right">AHORRO TOTAL ANUAL (USD)</th>
            <th className="py-2.5 px-4 text-right font-bold">BENEFICIO ACUMULADO (USD)</th>
          </>}
        >
          {milestone(cf25[0], 'Año 1', { label: 'font-bold text-slate-800', total: ' font-semibold', cumulative: 'text-red-600' }, (value) => signed(value, usd))}
          {paybackReached && milestone(cf25[paybackYear - 1], <>Año {paybackYear} (Retorno Payback: {summary.paybackYears} años)</>, { row: ' bg-emerald-50/60 font-bold', label: 'text-emerald-900', cumulative: 'text-emerald-800' })}
          {milestone(cf25[9], 'Año 10', { label: 'font-bold text-slate-800', total: ' font-semibold', cumulative: 'text-emerald-700' })}
          {milestone(cf25[cf25.length - 1], 'Año 25 (Final de Vida Útil)', { row: ' font-bold bg-slate-50', label: 'text-slate-900', total: ' font-bold text-slate-900', cumulative: 'text-emerald-800' })}
        </TableCard>

        {/* Gráfica de beneficio acumulado (25 años) */}
        <div className={`bg-white border border-slate-200 rounded-xl ${mobile ? 'p-3' : 'p-5'} shadow-xs space-y-3 shrink-0`}>
          <div className="flex flex-wrap justify-between items-center gap-2 border-b border-slate-100 pb-2">
            <h3 className="text-sm font-bold text-slate-800 uppercase tracking-wider">
              Beneficio Acumulado (25 Años)
            </h3>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs font-semibold">
              <div className="flex items-center gap-1.5">
                <span className="w-3 h-3 rounded-xs bg-red-500"></span>
                <span className="text-slate-700">Inversión Neta Negativa</span>
              </div>
              <div className="flex items-center gap-1.5">
                <span className="w-3 h-3 rounded-xs bg-emerald-600"></span>
                <span className="text-slate-700">Beneficio Acumulado Positivo</span>
              </div>
            </div>
          </div>

          <div className={mobile ? 'h-[240px] min-h-[240px] w-full pt-1' : 'h-[320px] min-h-[320px] w-full pt-2'}>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={cumulativeChartData} margin={mobile ? { top: 6, right: 4, left: -8, bottom: 4 } : { top: 10, right: 10, left: 0, bottom: 20 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" />
                {mobile ? (
                  <XAxis dataKey="yearLabel" tick={{ fontSize: 10, fill: '#64748b', fontWeight: 'bold' }} interval={4} tickFormatter={(label: string) => label.replace('Año ', '')} />
                ) : (
                  <XAxis dataKey="yearLabel" tick={{ fontSize: 10, fill: '#64748b', fontWeight: 'bold' }} />
                )}
                <YAxis tick={{ fontSize: 10, fill: '#64748b', fontWeight: 'bold' }} tickFormatter={(val: number) => `$${(val / 1000).toFixed(0)}k`} />
                <Tooltip formatter={(val: number) => [`$${val.toLocaleString()} USD`, 'Beneficio Acumulado']} />
                <Bar dataKey="cumulative" radius={[2, 2, 0, 0]}>
                  {cumulativeChartData.map((entry, index) => (
                    <Cell key={`cell-${index}`} fill={entry.cumulative < 0 ? '#ef4444' : '#16a34a'} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        {/* Tabla 3: flujo de caja y beneficios acumulados (25 años); en móvil, la columna «Año» queda fija al desplazar. */}
        <TableCard
          title="Flujo de Caja y Beneficios Acumulados (25 Años)"
          extraClass={mobile ? ' sim-m-sticky-table sim-m-cashflow' : ''}
          head={<>
            <th className="py-2.5 px-4 w-[8%] text-center">Año</th>
            <th className="py-2.5 px-4 text-right w-[16%]">Energía Generada (kWh)</th>
            <th className="py-2.5 px-4 text-right w-[16%]">Ahorro Energía (USD)</th>
            <th className="py-2.5 px-4 text-right w-[15%]">Incentivo Fiscal (USD)</th>
            <th className="py-2.5 px-4 text-right w-[15%]">Ahorro Anual Total (USD)</th>
            <th className="py-2.5 px-4 text-right w-[15%]">Cash Flow (USD)</th>
            <th className="py-2.5 px-4 text-right w-[15%]">CF Beneficio Acumulado (USD)</th>
          </>}
        >
          <tr className="hover:bg-slate-50 font-bold bg-slate-50/50">
            <td className="py-2.5 px-4 text-center">0</td>
            {[1, 2, 3, 4].map((column) => <td key={column} className="py-2.5 px-4 text-right text-slate-400">-</td>)}
            <td className="py-2.5 px-4 text-right text-red-600">-{usdMin2(summary.grossInvestmentUSD)}</td>
            <td className="py-2.5 px-4 text-right text-red-600">-{usdMin2(summary.grossInvestmentUSD)}</td>
          </tr>

          {cf25.map((row) => (
            <tr key={row.year} className="hover:bg-slate-50">
              <td className="py-2 px-4 text-center font-bold">{row.year}</td>
              <td className="py-2 px-4 text-right font-medium">{row.productionKWh.toLocaleString()}</td>
              <td className="py-2 px-4 text-right font-medium">{usdMin2(row.savingsUSD)}</td>
              <td className="py-2 px-4 text-right text-emerald-700 font-semibold">{row.taxCreditUSD > 0 ? usdMin2(row.taxCreditUSD) : '$0.00'}</td>
              <td className="py-2 px-4 text-right font-semibold">{usdMin2(row.savingsUSD + row.taxCreditUSD)}</td>
              <td className={`py-2 px-4 text-right font-semibold ${row.netCashFlowUSD < 0 ? 'text-red-600' : 'text-emerald-700'}`}>{signed(row.netCashFlowUSD, usdMin2)}</td>
              <td className={`py-2 px-4 text-right font-bold ${row.cumulativeCashFlowUSD < 0 ? 'text-red-600' : 'text-emerald-700'}`}>{signed(row.cumulativeCashFlowUSD, usdMin2)}</td>
            </tr>
          ))}
        </TableCard>

        {/* Tabla 4: indicadores financieros del proyecto */}
        <TableCard
          title="Indicadores Financieros del Proyecto"
          extraClass={mobile ? ' sim-m-indicators' : ''}
          head={<>
            <th className="py-2.5 px-4 w-[40%]">Indicador</th>
            <th className="py-2.5 px-4 text-right w-[20%]">Valor</th>
            <th className="py-2.5 px-4 w-[40%]">Detalles</th>
          </>}
        >
          <IndicatorRow label="Payback (Periodo de Recuperación)" detail="Años hasta recuperar la inversión inicial">{paybackReached ? summary.paybackYears : PAYBACK_NOT_REACHED_LABEL}</IndicatorRow>
          <IndicatorRow label="TIR (Tasa Interna de Retorno)" detail="Rendimiento anual del proyecto">{irrDefined ? `${summary.irrPct}%` : IRR_NOT_APPLICABLE_LABEL}</IndicatorRow>
          <IndicatorRow label={`VAN a tasa descuento ${assumptions.discountRatePct}%`} detail="Valor actual neto — positivo = proyecto viable">{usd(summary.npvUSD)}</IndicatorRow>
          <IndicatorRow label="Ahorro Total 25 Años" detail="Beneficio acumulado al final del periodo">{usd(summary.total25YearSavingsUSD)}</IndicatorRow>
          <IndicatorRow label="ROI Total del Proyecto" detail="Retorno sobre inversión total en 25 años">{summary.roi25YrPct}%</IndicatorRow>
          <IndicatorRow label="Reducción CO2 estimada (25 años)" detail={`Factor emisión red RD: ${assumptions.co2FactorKgPerKWh} kg CO2/kWh`}>{(summary.co2AvoidedTonsPerYear * 25).toFixed(2)} Ton</IndicatorRow>
          <IndicatorRow mono label="Precio por Watt instalado" detail="Competitividad vs mercado">
            ${(summary.salePricePerWattUSD ?? (summary.systemCapacityKWp > 0 ? summary.grossInvestmentUSD / (summary.systemCapacityKWp * 1000) : 0)).toFixed(2)} USD/W
          </IndicatorRow>
        </TableCard>
      </>)}
      <ReturnSummaryStrip view={strip} />
    </div>
  );
};
