import { PDFPageShell, type PDFPageProps } from '../PDFPageShell';
import { EditableText } from '../editor/EditableText';
import { cleanClientName } from '../../../../shared/proposalPresentation';
import React from 'react';
import { costMatrixPerCapacity } from './costMatrixPerCapacity';

const AMOUNT = { minimumFractionDigits: 2, maximumFractionDigits: 2 };
const usd = (value: number) => `$${value.toLocaleString('en-US', AMOUNT)}`;
const dop = (value: number) => value.toLocaleString('es-DO', AMOUNT);

/** Línea del resumen con el importe en ambas monedas: «RD$ x | $y». */
const DualRow: React.FC<{ className: string; label: React.ReactNode; dopValue: number; usdValue: number; strong?: string }> = ({ className, label, dopValue, usdValue, strong }) => (
  <div className={`flex justify-between ${className}`}>
    <span>{label}</span>
    <span>RD$ {dop(dopValue)} &nbsp;|&nbsp;{' '}<strong className={strong}>{usd(usdValue)}</strong></span>
  </div>
);

/** Línea del resumen por capacidad: por kWp arriba y por W abajo. */
const PerCapacityRow: React.FC<{ className: string; k: string; value: { perKWp: string; perW: string }; strong: string }> = ({ className, k, value, strong }) => (
  <div className={`flex justify-between ${className}`}>
    <span><EditableText k={k} /></span>
    <span className="text-right leading-tight">
      <span className="block whitespace-nowrap">{value.perKWp}</span>
      <strong className={`block whitespace-nowrap ${strong}`}>{value.perW}</strong>
    </span>
  </div>
);

const PDFPage5CostMatrixView: React.FC<PDFPageProps> = (page) => {
  const { project, summary } = page;
  const matrix = summary.costMatrix;
  return (
    <PDFPageShell {...page} sectionId="costMatrix"
      className="pdf-page bg-white w-[850px] h-[1202px] min-h-[1202px] max-h-[1202px] shadow-2xl relative overflow-hidden flex flex-col font-sans shrink-0 border border-amber-300 print:shadow-none print:w-full print:min-h-screen">
      <div className="px-8 pt-3 pb-3 flex-1 flex flex-col justify-start gap-2.5 relative z-10 min-h-0">
        <div className="space-y-2.5">
          {/* Banner confidencial */}
          <div className="bg-amber-600 text-white p-2.5 rounded-xl flex justify-between items-center shadow-sm">
            <div>
              <h3 className="font-extrabold text-xs uppercase tracking-wider text-white">
                CLIENTE: {cleanClientName(project.client.name || 'Cliente')} — Desglose de Costos de Proyecto
              </h3>
              <p className="text-[10px] text-amber-100 font-medium"><EditableText k="costMatrix.subheading" /></p>
            </div>
            <div className="text-right text-xs font-bold text-amber-100">
              <div><EditableText k="costMatrix.exchangeRate" /> <span className="text-white font-extrabold">{matrix.dopExchangeRate} DOP/USD</span></div>
              <div><EditableText k="costMatrix.salesFactor" /> <span className="text-white font-extrabold">{matrix.saleMarginMultiplier}</span></div>
            </div>
          </div>

          <div className="border border-slate-200 rounded-xl overflow-hidden shadow-xs">
            <table className="w-full text-left text-xs border-collapse">
              <thead className="bg-slate-100 font-bold text-slate-700 border-b border-slate-200 uppercase text-[9px]">
                <tr>
                  <th className="py-1 px-2"><EditableText k="costMatrix.table.products" /></th>
                  <th className="py-1 px-1.5 text-center text-red-600"><EditableText k="costMatrix.table.kw" /></th>
                  <th className="py-1 px-1.5 text-center text-red-600"><EditableText k="costMatrix.table.quantity" /></th>
                  <th className="py-1 px-2 text-right text-red-600"><EditableText k="costMatrix.table.unitUsd" /></th>
                  <th className="py-1 px-2 text-right"><EditableText k="costMatrix.table.unitDop" /></th>
                  <th className="py-1 px-2 text-right font-bold"><EditableText k="costMatrix.table.totalDop" /></th>
                  <th className="py-1 px-2 text-right font-bold"><EditableText k="costMatrix.table.totalUsd" /></th>
                  <th className="py-1 px-1.5 text-right text-red-600"><EditableText k="costMatrix.table.itbisDop" /></th>
                  <th className="py-1 px-1.5 text-right text-red-600"><EditableText k="costMatrix.table.itbisUsd" /></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-slate-800 font-semibold text-[10px]">
                {matrix.items.map((item, idx) => (
                  <tr key={idx} className={idx % 2 === 0 ? 'bg-white' : 'bg-slate-50/50'}>
                    <td className="py-1 px-2 font-bold text-slate-900">{item.name}</td>
                    <td className="py-1 px-1.5 text-center text-red-600 font-bold">{item.kilos}</td>
                    <td className="py-1 px-1.5 text-center text-red-600 font-bold">{item.quantity}</td>
                    <td className="py-1 px-2 text-right text-red-600 font-bold">{usd(item.unitPriceUSD)}</td>
                    <td className="py-1 px-2 text-right">${dop(item.unitPriceDOP)}</td>
                    <td className="py-1 px-2 text-right font-bold">${dop(item.totalPriceDOP)}</td>
                    <td className="py-1 px-2 text-right font-bold">{usd(item.totalPriceUSD)}</td>
                    <td className="py-1 px-1.5 text-right text-slate-500">{item.itbisDOP > 0 ? `$${dop(item.itbisDOP)}` : '-'}</td>
                    <td className="py-1 px-1.5 text-right text-slate-500">{item.itbisUSD > 0 ? usd(item.itbisUSD) : '-'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Resumen final de rentabilidad */}
          <div className="grid grid-cols-2 gap-3 text-xs font-semibold">
            <div className="bg-slate-50 border border-slate-200 rounded-xl p-2 space-y-0.5">
              <DualRow className="text-slate-700 text-[10.5px]" label={<EditableText k="costMatrix.summary.net" />} dopValue={matrix.precioNetoDOP} usdValue={matrix.precioNetoUSD} strong="text-slate-900" />
              <DualRow className="text-slate-700 text-[10.5px]" label={<EditableText k="costMatrix.summary.itbis" />} dopValue={matrix.itbisDOP} usdValue={matrix.itbisUSD} strong="text-slate-900" />
              <DualRow className="text-slate-900 font-bold bg-slate-200/80 px-2 py-0.5 rounded text-[10.5px]" label={<EditableText k="costMatrix.summary.totalNet" />} dopValue={matrix.totalNetoDOP} usdValue={matrix.totalNetoUSD} />
              <DualRow className="text-red-600 font-extrabold bg-red-50 border border-red-200 px-2 py-0.5 rounded text-[10.5px]" label={<>Porcentaje venta ({matrix.saleMarginMultiplier}) :</>} dopValue={matrix.porcentajeVentaDOP} usdValue={matrix.porcentajeVentaUSD} />
            </div>

            <div className="bg-emerald-50/70 border border-emerald-200 rounded-xl p-2 space-y-0.5">
              <PerCapacityRow className="text-slate-700 text-[10.5px]" k="costMatrix.summary.costPerKilo" value={costMatrixPerCapacity(matrix, 'cost')} strong="text-slate-900" />
              <PerCapacityRow className="text-slate-900 font-bold text-[10.5px]" k="costMatrix.summary.salesPerKilo" value={costMatrixPerCapacity(matrix, 'sale')} strong="text-emerald-800" />
              <div className="flex justify-between items-center text-amber-950 font-bold bg-amber-100/70 border border-amber-300/80 px-2 py-0.5 rounded text-[10px]">
                <span><EditableText k="costMatrix.summary.margin" /></span>
                <span>
                  +{matrix.markupOnCostPct !== undefined ? matrix.markupOnCostPct.toFixed(1) : ((matrix.saleMarginMultiplier - 1) * 100).toFixed(1)}% s/costo (Markup) &nbsp;|&nbsp;{' '}
                  {matrix.marginOnSalePct !== undefined ? matrix.marginOnSalePct.toFixed(1) : ((matrix.gananciaUSD / (matrix.porcentajeVentaUSD || 1)) * 100).toFixed(1)}% s/venta
                </span>
              </div>
              <DualRow className="text-emerald-950 font-black bg-emerald-100 border border-emerald-300 px-2 py-0.5 rounded-lg text-xs mt-0.5" label={<EditableText k="costMatrix.summary.profit" />} dopValue={matrix.gananciaDOP} usdValue={matrix.gananciaUSD} strong="text-emerald-800" />
            </div>
          </div>
        </div>
      </div>
    </PDFPageShell>
  );
};

export const PDFPage5CostMatrix = React.memo(PDFPage5CostMatrixView); // memo: no se vuelve a pintar si sus props no cambian
