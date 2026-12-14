import React from 'react';
import { Table2 } from 'lucide-react';
import { resolveSaleMarginMultiplier } from '../../../../shared/projectDefaults';
import type { FinancialSummaryResult, ProjectSimulation } from '../../../types';
import { costMatrixPerCapacity } from '../../pdf/pages/costMatrixPerCapacity';
import { useShellMode } from '../../../features/shell/useShellMode';

export type CostTableCurrency = 'ALL' | 'USD' | 'DOP';

interface CostMatrixTableProps {
  project: ProjectSimulation;
  summary: FinancialSummaryResult;
  currency: CostTableCurrency;
  onCurrencyChange: (currency: CostTableCurrency) => void;
}

const AMOUNT = { minimumFractionDigits: 2, maximumFractionDigits: 2 };
const esDO = (value: number | undefined) => value?.toLocaleString('es-DO', AMOUNT);
const usd = (value: number) => `$${value.toLocaleString('en-US', AMOUNT)}`;
const dop = (value: number | undefined) => `RD$ ${esDO(value) ?? ''}`;

const CURRENCY_OPTIONS: { code: CostTableCurrency; label: string; title: string }[] = [
  { code: 'USD', label: '💵 USD ($)', title: 'Ver tabla y totales en Dólares Estadounidenses (USD)' },
  { code: 'DOP', label: '🇩🇴 DOP (RD$)', title: 'Ver tabla y totales en Pesos Dominicanos (RD$)' },
  { code: 'ALL', label: '🌐 Dual (Ambas)', title: 'Ver desglose completo dual en ambas monedas' },
];

/**
 * Tabla interna de costos e ingresos de la propuesta (réplica de la hoja de cálculo: productos, precios y totales en USD,
 * RD$ o ambos, margen y ganancia). Solo lee `summary.costMatrix`: la usan la pestaña de cotización del simulador y el
 * visor de solo lectura de la propuesta dentro del editor de cotizaciones. Cambiar la moneda es estado de quien la muestra.
 */
export const CostMatrixTable: React.FC<CostMatrixTableProps> = ({ project, summary, currency: requestedCurrency, onCurrencyChange: setCostTableCurrency }) => {
  // Móvil: una sola moneda a la vez (la activa; «Dual» se lee en USD) en tres columnas limpias.
  const mobile = useShellMode() === 'mobile';
  const costTableCurrency: CostTableCurrency = mobile && requestedCurrency === 'ALL' ? 'USD' : requestedCurrency;
  if (mobile) return <MobileCostMatrix project={project} summary={summary} currency={costTableCurrency === 'DOP' ? 'DOP' : 'USD'} onCurrencyChange={setCostTableCurrency} totals={<CostTotals summary={summary} costTableCurrency={costTableCurrency} />} />;
  const matrix = summary.costMatrix;
  const showUSD = costTableCurrency !== 'DOP';
  const showDOP = costTableCurrency !== 'USD';
  return (
    <div className="bg-white border border-slate-300 rounded-2xl shadow-xl overflow-hidden font-sans shrink-0">
      {/* Banda naranja de la hoja de cálculo */}
      <div className="bg-amber-600 text-white px-6 py-3.5 flex flex-wrap gap-3 justify-between items-center">
        <div className="flex items-center gap-3">
          <h3 className="font-extrabold text-sm uppercase tracking-wider text-white flex items-center gap-2">
            <Table2 className="h-[18px] w-[18px] shrink-0" aria-hidden="true" />
            CLIENTE: {project.client.name} — Costos proyectos
          </h3>
          <span className="bg-amber-700/80 text-amber-100 text-[10px] px-2.5 py-0.5 rounded font-bold uppercase tracking-wider border border-amber-500/50">
            Uso Interno Confidencial
          </span>
        </div>

        <div className="flex items-center gap-3">
          <div className="flex items-center bg-amber-800/60 p-0.5 rounded-lg border border-amber-400/40 shadow-inner">
            {CURRENCY_OPTIONS.map(({ code, label, title }) => (
              <button
                key={code}
                type="button"
                aria-pressed={costTableCurrency === code}
                onClick={() => setCostTableCurrency(code)}
                className={`px-2.5 py-1 rounded-md text-[10.5px] font-extrabold transition-all cursor-pointer ${
                  costTableCurrency === code ? 'bg-white text-amber-900 shadow-xs' : 'text-amber-100 hover:text-white hover:bg-amber-700/50'
                }`}
                title={title}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-3 text-xs font-bold text-amber-100 border-l border-amber-500/50 pl-3">
            <div>
              Tasa USD: <span className="text-white font-extrabold">{matrix.dopExchangeRate} DOP</span>
            </div>
            <div>
              Factor Venta: <span className="text-white font-extrabold">{resolveSaleMarginMultiplier(matrix.saleMarginMultiplier).toFixed(2)}x</span>
            </div>
          </div>
        </div>
      </div>

      <div className="p-6 space-y-4">
        {/* Columnas de la hoja, filtradas por la moneda elegida */}
        <div className="border border-slate-200 rounded-xl overflow-x-auto shadow-xs">
          <table className="w-full text-left text-xs border-collapse">
            <thead className="bg-slate-100 font-bold text-slate-700 border-b border-slate-200 uppercase text-[10px]">
              <tr>
                <th className="py-2.5 px-3">Productos</th>
                <th className="py-2.5 px-3 text-center text-red-600">KW</th>
                <th className="py-2.5 px-3 text-center text-red-600">Cantidad</th>
                {showUSD && <th className="py-2.5 px-3 text-right text-red-600">Precio Unit. USD</th>}
                {showDOP && <th className="py-2.5 px-3 text-right">Precio Unit. RD</th>}
                {showDOP && <th className="py-2.5 px-3 text-right font-bold">Precio Total RD</th>}
                {showUSD && <th className="py-2.5 px-3 text-right font-bold">Precio Total USD</th>}
                {showDOP && <th className="py-2.5 px-3 text-right text-red-600">ITBIS RD</th>}
                {showUSD && <th className="py-2.5 px-3 text-right text-red-600">ITBIS USD</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 text-slate-800 font-semibold text-xs">
              {matrix.items.map((item, idx) => (
                <tr key={idx} className={idx % 2 === 0 ? 'bg-white' : 'bg-slate-50/50'}>
                  <td className="py-2.5 px-3 font-bold text-slate-900">{item.name}</td>
                  <td className="py-2.5 px-3 text-center text-red-600 font-bold">{item.kilos}</td>
                  <td className="py-2.5 px-3 text-center text-red-600 font-bold">{item.quantity}</td>
                  {showUSD && <td className="py-2.5 px-3 text-right text-red-600 font-bold">{usd(item.unitPriceUSD)}</td>}
                  {showDOP && <td className="py-2.5 px-3 text-right">${esDO(item.unitPriceDOP)}</td>}
                  {showDOP && <td className="py-2.5 px-3 text-right font-bold">${esDO(item.totalPriceDOP)}</td>}
                  {showUSD && <td className="py-2.5 px-3 text-right font-bold">{usd(item.totalPriceUSD)}</td>}
                  {showDOP && <td className="py-2.5 px-3 text-right text-slate-500">{item.itbisDOP > 0 ? `$${esDO(item.itbisDOP)}` : '-'}</td>}
                  {showUSD && <td className="py-2.5 px-3 text-right text-slate-500">{item.itbisUSD > 0 ? usd(item.itbisUSD) : '-'}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <CostTotals summary={summary} costTableCurrency={costTableCurrency} />
      </div>
    </div>
  );
};

/** Línea de la caja de totales: en USD («$x USD»), en RD$ o en ambas monedas («RD$ x | $y»). */
const TotalLine: React.FC<{ currency: CostTableCurrency; className: string; label: React.ReactNode; inUSD: React.ReactNode; inDOP: React.ReactNode; strong?: string; usdSuffix?: string }> = ({
  currency, className, label, inUSD, inDOP, strong, usdSuffix = ' USD',
}) => (
  <div className={`flex justify-between ${className}`}>
    <span>{label}</span>
    <span>
      {currency === 'USD' ? <strong className={strong}>{inUSD}{usdSuffix}</strong>
        : currency === 'DOP' ? <strong className={strong}>{inDOP}</strong>
        : <>{inDOP} &nbsp;|&nbsp; <strong className={strong}>{inUSD}</strong></>}
    </span>
  </div>
);

/** Caja de totales (abajo a la derecha de la hoja); en móvil, las cifras largas pasan a su propia línea sin cortarse. */
const CostTotals: React.FC<{ summary: FinancialSummaryResult; costTableCurrency: CostTableCurrency }> = ({ summary, costTableCurrency: currency }) => {
  const mobile = useShellMode() === 'mobile';
  const matrix = summary.costMatrix;
  const cost = costMatrixPerCapacity(matrix, 'cost');
  const sale = costMatrixPerCapacity(matrix, 'sale');
  const FINAL_PRICE = 'text-red-600 font-extrabold bg-red-50 border border-red-200 px-2.5 py-1 rounded';
  return (
    <div className="flex justify-end pt-2">
      <div className={`w-full max-w-[500px] bg-slate-50 border border-slate-300 rounded-xl ${mobile ? 'p-3 sim-m-breakdown' : 'p-4'} space-y-1.5 text-xs font-semibold shadow-xs`}>
        <TotalLine currency={currency} className="text-slate-700" label="Precio Neto :" inUSD={usd(matrix.precioNetoUSD)} inDOP={dop(matrix.precioNetoDOP)} strong="text-slate-900" />
        <TotalLine currency={currency} className="text-slate-700" label="ITBIS Total :" inUSD={usd(matrix.itbisUSD)} inDOP={dop(matrix.itbisDOP)} strong="text-slate-900" />
        <TotalLine currency={currency} className="text-slate-900 font-bold bg-slate-200/80 px-2.5 py-1 rounded" label="Total Neto (Costo Total) :" inUSD={usd(matrix.totalNetoUSD)} inDOP={dop(matrix.totalNetoDOP)} />

        {/* Con descuento: precio de lista, descuento y precio final; sin él, solo el precio de venta con su factor. */}
        {(matrix.totalDiscountUSD || 0) > 0 ? (
          <>
            <TotalLine currency={currency} className="text-slate-700" label="Precio de Lista (antes de desc.) :" inUSD={usd(matrix.listPorcentajeVentaUSD || matrix.porcentajeVentaUSD)} inDOP={dop(matrix.listPorcentajeVentaDOP || matrix.porcentajeVentaDOP)} strong="text-slate-900" />
            <TotalLine currency={currency} className="text-rose-600 bg-rose-50 border border-rose-200 px-2 py-0.5 rounded font-bold" label="Descuento :" inUSD={`-${usd(matrix.totalDiscountUSD || 0)}`} inDOP={`-${dop(matrix.totalDiscountDOP)}`} />
            <TotalLine currency={currency} className={FINAL_PRICE} label="Precio Venta Final (con desc.) :" inUSD={usd(matrix.porcentajeVentaUSD)} inDOP={dop(matrix.porcentajeVentaDOP)} />
          </>
        ) : (
          <TotalLine currency={currency} className={FINAL_PRICE} label={<>Porcentaje venta ({resolveSaleMarginMultiplier(matrix.saleMarginMultiplier).toFixed(2)}) :</>} inUSD={usd(matrix.porcentajeVentaUSD)} inDOP={dop(matrix.porcentajeVentaDOP)} />
        )}

        <TotalLine currency={currency} className="text-slate-800" label="Precio kilos costo :" inUSD={cost.usd} inDOP={cost.dop} strong="text-slate-900" usdSuffix="" />
        <TotalLine currency={currency} className="text-slate-900 font-bold" label="Precio kilos ventas :" inUSD={sale.usd} inDOP={sale.dop} strong="text-emerald-800" usdSuffix="" />

        <div className="flex justify-between items-center text-amber-950 font-bold bg-amber-50 border border-amber-200 px-2.5 py-1.5 rounded-lg text-xs">
          <span>Métricas de Margen :</span>
          <div className="flex items-center gap-2">
            <span className="bg-amber-200/80 text-amber-900 px-2 py-0.5 rounded text-[11px] font-extrabold">
              +{matrix.markupOnCostPct !== undefined ? matrix.markupOnCostPct.toFixed(1) : ((matrix.saleMarginMultiplier - 1) * 100).toFixed(1)}% s/costo (Markup)
            </span>
            <span className="bg-amber-100 text-amber-800 px-2 py-0.5 rounded text-[11px] font-extrabold border border-amber-300/60">
              {matrix.marginOnSalePct !== undefined ? matrix.marginOnSalePct.toFixed(1) : ((matrix.gananciaUSD / (matrix.porcentajeVentaUSD || 1)) * 100).toFixed(1)}% s/venta (Margen)
            </span>
          </div>
        </div>

        <TotalLine currency={currency} className="text-emerald-950 font-black bg-emerald-100 border border-emerald-300 px-2.5 py-1.5 rounded-lg text-sm mt-1" label="Ganancia Proyectada :" inUSD={usd(matrix.gananciaUSD)} inDOP={dop(matrix.gananciaDOP)} strong="text-emerald-800" />
      </div>
    </div>
  );
};

/** Matriz de costos móvil: selector USD/RD$ de 44 px y filas de producto, cantidad y total en la moneda activa. */
const MobileCostMatrix: React.FC<{ project: ProjectSimulation; summary: FinancialSummaryResult; currency: 'USD' | 'DOP'; onCurrencyChange: (currency: CostTableCurrency) => void; totals: React.ReactNode }> = ({ project, summary, currency, onCurrencyChange, totals }) => (
  <div className="bg-white border border-slate-300 rounded-2xl shadow-xl overflow-hidden font-sans shrink-0">
    <div className="bg-amber-600 text-white px-4 py-3 space-y-3">
      <h3 className="font-extrabold text-sm uppercase tracking-wider text-white flex items-start gap-2 [overflow-wrap:anywhere]">
        <Table2 className="h-[18px] w-[18px] shrink-0 mt-0.5" aria-hidden="true" />
        <span>Costos — {project.client.name}</span>
      </h3>
      <div role="group" aria-label="Moneda de la tabla" className="grid grid-cols-2 bg-amber-800/60 p-1 rounded-xl border border-amber-400/40">
        {(['USD', 'DOP'] as const).map((code) => (
          <button
            key={code}
            type="button"
            aria-pressed={currency === code}
            onClick={() => onCurrencyChange(code)}
            className={`min-h-[44px] rounded-lg text-sm font-extrabold cursor-pointer ${currency === code ? 'bg-white text-amber-900 shadow-xs' : 'text-amber-100'}`}
          >
            {code === 'USD' ? 'USD ($)' : 'DOP (RD$)'}
          </button>
        ))}
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs font-bold text-amber-100">
        <span>Tasa USD: <span className="text-white font-extrabold">{summary.costMatrix.dopExchangeRate} DOP</span></span>
        <span>Factor Venta: <span className="text-white font-extrabold">{resolveSaleMarginMultiplier(summary.costMatrix.saleMarginMultiplier).toFixed(2)}x</span></span>
      </div>
    </div>
    <div className="p-3 space-y-4">
      <div className="border border-slate-200 rounded-xl overflow-hidden">
        <table className="w-full table-fixed text-left text-xs border-collapse">
          <thead className="bg-slate-100 font-bold text-slate-700 border-b border-slate-200 uppercase text-[10px]">
            <tr>
              <th className="py-2.5 px-2">Producto</th>
              <th className="py-2.5 px-2 text-center w-14">Cant.</th>
              <th className="py-2.5 px-2 text-right w-[38%]">Total {currency === 'USD' ? 'USD' : 'RD$'}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200 text-slate-800 font-semibold">
            {summary.costMatrix.items.map((item, idx) => (
              <tr key={idx} className={idx % 2 === 0 ? 'bg-white' : 'bg-slate-50/50'}>
                <td className="py-2.5 px-2 font-bold text-slate-900 [overflow-wrap:anywhere]">{item.name}</td>
                <td className="py-2.5 px-2 text-center text-red-600 font-bold">{item.quantity}</td>
                <td className="py-2.5 px-2 text-right font-bold tabular-nums [overflow-wrap:anywhere]">{currency === 'USD' ? usd(item.totalPriceUSD) : dop(item.totalPriceDOP)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {totals}
    </div>
  </div>
);
