import React from 'react';
import { EditableText } from '../../editor/EditableText';
import type { PDFColorTheme } from '../../../../constants/pdfThemes';
import { installationTypeLabel, type ExecutiveSummaryModel } from './executiveSummaryModel';

// Las seis filas del cuadro ejecutivo. Todas comparten la misma anatomía (insignia numerada, título editable y una
// rejilla de datos); lo que cambia entre filas son las clases, que se quedan aquí a la vista.

interface RowsProps {
  activeTheme: PDFColorTheme;
  model: ExecutiveSummaryModel;
}

const ROW_CLASS = 'rounded-none p-4 shadow-2xs flex items-center justify-between gap-3.5';
const BADGE_CLASS = 'flex items-center justify-center font-mono font-black text-sm shrink-0';
const usd = (value: number) => value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const kwh = (value: number) => value.toLocaleString('en-US');

/** Insignia numerada y título de una fila. */
const RowHead: React.FC<{ n: string; k: string; badge: string; badgeStyle?: React.CSSProperties; titleClass?: string }> = ({ n, k, badge, badgeStyle, titleClass = 'text-slate-950' }) => (
  <div className="flex items-center gap-3.5 min-w-[220px]">
    <div className={badge} style={badgeStyle}>{n}</div>
    <div>
      <h3 className={`text-sm font-black ${titleClass} uppercase tracking-wide leading-tight`}>
        <EditableText k={k} />
      </h3>
    </div>
  </div>
);

/** Dato técnico de las filas 01 y 02: etiqueta arriba (dos líneas reservadas) y valor abajo; `tint` lo destaca con el color del tema. */
const SpecCell: React.FC<{ k: string; tint?: string; tone?: string; nowrap?: boolean; children: React.ReactNode }> = ({ k, tint, tone = 'text-slate-900', nowrap, children }) => {
  const color = tint ? { color: tint } : undefined;
  return (
    <div
      className={`${tint ? '' : 'bg-slate-50 '}p-2 border ${tint ? '' : 'border-slate-200 '}flex flex-col justify-between min-h-[56px] h-full`}
      style={tint ? { backgroundColor: `${tint}10`, borderColor: `${tint}35` } : undefined}
    >
      <div className="min-h-[24px] flex items-start">
        <span className={`text-[9.5px] ${tint ? '' : 'text-slate-500 '}font-bold block uppercase tracking-tight leading-tight`} style={color}>
          <EditableText k={k} />
        </span>
      </div>
      <span className={`text-sm font-black ${tint ? '' : `${tone} `}font-mono block my-0.5${nowrap ? ' whitespace-nowrap' : ''}`} style={color}>
        {children}
      </span>
    </div>
  );
};

/** Dato comercial de las filas 03 y 04: etiqueta y valor en una caja; `dark` es la tarjeta oscura de la fila 03. */
const MoneyCell: React.FC<{ label: React.ReactNode; dark?: boolean; valueClass?: string; children: React.ReactNode } & React.HTMLAttributes<HTMLDivElement>> = ({ label, dark, valueClass, children, ...rest }) => (
  <div className={dark ? 'bg-slate-800/90 p-2.5 border border-slate-700' : 'bg-slate-50 p-2.5 border border-slate-200'} {...rest}>
    <span className={`text-[10.5px] ${dark ? 'text-slate-400 font-medium' : 'text-slate-500 font-bold'} block`}>{label}</span>
    <span className={`text-sm font-black ${valueClass ?? (dark ? 'text-white' : 'text-slate-900')} font-mono block mt-0.5`}>{children}</span>
  </div>
);

/** Total destacado al final de las filas 03 y 04. */
const TotalCell: React.FC<{ k: string; box: string; labelClass: string; valueClass: string; dark?: boolean; children: React.ReactNode }> = ({ k, box, labelClass, valueClass, dark, children }) => (
  <div className={`${box} flex flex-col justify-center${dark ? ' text-slate-950' : ''}`}>
    <span className={`text-[10.5px] ${labelClass} font-bold block`}><EditableText k={k} /></span>
    <span className={`text-base font-black ${valueClass} font-mono leading-tight mt-0.5`}>{children}</span>
  </div>
);

/** Filas 01 (generador fotovoltaico) y 02 (conversión y potencia AC). */
export const SummaryEquipmentRows: React.FC<RowsProps> = ({ activeTheme, model }) => {
  const { primaryPanel, totalPanels, systemCapacityKWp, performanceRatio, totalInverterPowerKW, hasBattery, totalBatteryKWh } = model;
  const themed = (n: string, k: string, color: string) => (
    <RowHead n={n} k={k} badge={`w-10 h-10 ${BADGE_CLASS} border`} badgeStyle={{ backgroundColor: `${color}15`, borderColor: `${color}35`, color }} />
  );
  const secondary = activeTheme.secondary || activeTheme.primary;
  return (
    <>
      <article className={`bg-white border border-slate-200 ${ROW_CLASS} border-l-4`} style={{ borderLeftColor: activeTheme.primary }}>
        {themed('01', 'executiveSummary.row1.title', activeTheme.primary)}
        <div className="grid grid-cols-4 gap-2.5 flex-1 border-l border-slate-200 pl-4 items-stretch">
          <SpecCell k="executiveSummary.row1.panelPower">{primaryPanel.powerW} Wp</SpecCell>
          <SpecCell k="executiveSummary.row1.panelCount">{totalPanels} unidades</SpecCell>
          <SpecCell k="executiveSummary.row1.capacity" tint={activeTheme.primary}>{systemCapacityKWp.toFixed(2)} kWp</SpecCell>
          <SpecCell k="executiveSummary.row1.performance">{performanceRatio}%</SpecCell>
        </div>
      </article>

      <article className={`bg-white border border-slate-200 ${ROW_CLASS} border-l-4`} style={{ borderLeftColor: secondary }}>
        {themed('02', 'executiveSummary.row2.title', secondary)}
        <div className={`grid ${hasBattery ? 'grid-cols-3' : 'grid-cols-2'} gap-2.5 flex-1 border-l border-slate-200 pl-4 items-stretch`}>
          <SpecCell k="executiveSummary.row2.inverters" nowrap>
            {totalInverterPowerKW > 0 ? `${totalInverterPowerKW} kW AC` : `${systemCapacityKWp.toFixed(1)} kW AC`}
          </SpecCell>
          <SpecCell k="executiveSummary.row2.injection" nowrap>{installationTypeLabel(model)}</SpecCell>
          {hasBattery && <SpecCell k="executiveSummary.row2.storage" tone="text-emerald-700" nowrap>{totalBatteryKWh} kWh LiFePO4</SpecCell>}
        </div>
      </article>
    </>
  );
};

/** Filas 03 (inversión bruta y parámetros comerciales), 04 (Ley 57-07) y 05 (inversión final). */
export const SummaryInvestmentRows: React.FC<RowsProps> = ({ activeTheme, model }) => {
  const { grossInvestmentUSD, totalBeforeLeyUSD, costPerWattUSD, exchangeRate, tariffDOP, tariffPrice, supplyKind, showsGeneratorCost, generatorCostDOP, isLeyEligible, leyCreditUSD, equipmentPct, netInvestmentUSD } = model;
  const blockBilling = tariffPrice.method === 'block_billing';
  return (
    <>
      <article className={`bg-slate-900 border border-slate-800 border-l-4 border-l-amber-500 ${ROW_CLASS} text-white`}>
        <RowHead n="03" k="executiveSummary.row3.title" badge={`w-10 h-10 bg-amber-500 text-slate-950 ${BADGE_CLASS}`} titleClass="text-white" />
        <div className="grid grid-cols-4 gap-2.5 flex-1 border-l border-slate-800 pl-4">
          <MoneyCell dark label={<EditableText k="executiveSummary.row3.pricePerWatt" />} valueClass="text-amber-400">${costPerWattUSD.toFixed(2)} USD</MoneyCell>
          <MoneyCell dark label={<EditableText k="executiveSummary.row3.exchangeRate" />}>{exchangeRate.toFixed(2)}</MoneyCell>
          {showsGeneratorCost ? (
            <MoneyCell dark label={<EditableText k="executiveSummary.row3.generatorCost" />} data-savings-reference="generator">
              {generatorCostDOP === null ? <EditableText k="executiveSummary.row3.generatorCostMissing" /> : `RD$ ${generatorCostDOP.toFixed(2)}`}
            </MoneyCell>
          ) : supplyKind === 'no_grid' ? (
            <div className="bg-slate-800/90 p-2.5 border border-slate-700" data-savings-reference="no_grid">
              <span className="text-sm font-black text-white block mt-0.5"><EditableText k="executiveSummary.row3.noGrid" /></span>
            </div>
          ) : (
            <MoneyCell dark label={<EditableText k={blockBilling ? 'executiveSummary.row3.tariffAverage' : 'executiveSummary.row3.tariff'} />}>
              {blockBilling
                ? (tariffPrice.averageDOPPerKWh === undefined ? '—' : `RD$ ${tariffPrice.averageDOPPerKWh.toFixed(2)}`)
                : `RD$ ${tariffDOP.toFixed(2)}`}
            </MoneyCell>
          )}
          <TotalCell dark k="executiveSummary.row3.gross" box="bg-amber-500 p-2.5 border border-amber-400" labelClass="text-amber-950" valueClass="text-slate-950">
            ${usd(totalBeforeLeyUSD)}
          </TotalCell>
        </div>
      </article>

      <article className={`bg-emerald-50/30 border border-slate-200 border-l-4 border-l-emerald-600 ${ROW_CLASS}`}>
        <RowHead n="04" k="executiveSummary.row4.title" badge={`w-10 h-10 bg-emerald-100 border border-emerald-300 text-emerald-800 ${BADGE_CLASS}`} />
        <div className="grid grid-cols-3 gap-2.5 flex-1 border-l border-slate-200 pl-4">
          <div className="bg-slate-50 p-2.5 border border-slate-200">
            <span className="text-[10.5px] text-slate-500 font-bold block"><EditableText k="executiveSummary.row4.eligible" /></span>
            <div className="flex items-center gap-1.5 mt-0.5">
              <span className={`w-2.5 h-2.5 rounded-none ${isLeyEligible ? 'bg-emerald-600' : 'bg-slate-400'}`}></span>
              <span className={`text-sm font-black uppercase ${isLeyEligible ? 'text-emerald-800' : 'text-slate-600'}`}>{isLeyEligible ? 'SÍ' : 'NO'}</span>
            </div>
          </div>
          <MoneyCell label={<EditableText k="executiveSummary.row4.equipmentShare" />}>{equipmentPct}%</MoneyCell>
          <TotalCell k="executiveSummary.row4.credit" box="bg-emerald-100/90 p-2.5 border border-emerald-300" labelClass="text-emerald-950" valueClass="text-emerald-800">
            -${usd(leyCreditUSD)} USD
          </TotalCell>
        </div>
      </article>

      <article
        className="text-white rounded-none p-5 shadow-md border-l-4 border-slate-800 flex items-center justify-between gap-4"
        style={{ backgroundColor: activeTheme.primary, borderLeftColor: activeTheme.secondary || '#38bdf8' }}
      >
        <div className="flex items-center gap-3.5 min-w-[240px]">
          <div className="w-11 h-11 rounded-none bg-black/25 text-white flex items-center justify-center font-mono font-black text-base shrink-0 shadow-2xs">05</div>
          <div>
            <h2 className="text-base font-black text-white uppercase tracking-wide leading-tight">
              <EditableText k="executiveSummary.row5.title" />
            </h2>
            {/* Única nota que se conserva: la inversión neta tras el beneficio Ley 57-07 (crédito ISR en varios años). */}
            {leyCreditUSD > 0 && (
              <p className="text-[10px] font-mono text-blue-100 mt-1" data-net-after-ley>
                ${usd(netInvestmentUSD)} Neta tras -$
                {usd(leyCreditUSD)} Beneficio Ley 57-07
              </p>
            )}
          </div>
        </div>
        <div className="flex-1 border-l border-white/25 pl-6 flex items-center justify-end gap-3">
          <div className="flex items-baseline gap-2">
            <span className="text-4xl lg:text-5xl font-black tracking-tight font-mono text-white">${usd(grossInvestmentUSD)}</span>
            <span className="text-lg font-bold font-mono text-white/90">USD</span>
          </div>
        </div>
      </article>
    </>
  );
};

const ROW6_CLASS = `bg-white border border-slate-200 border-l-4 border-l-amber-500 ${ROW_CLASS}`;
const ROW6_BADGE = `w-10 h-10 bg-amber-500 text-white ${BADGE_CLASS}`;

/** Fila 06: retorno de la inversión, con la barra de años de recuperación (ámbar) y de ganancia neta (verde) sobre la vida útil. */
export const SummaryPaybackRow: React.FC<Pick<RowsProps, 'model'>> = ({ model }) => {
  const { paybackReached, totalPaybackMonths, paybackText, paybackPct, freePct, freeYears, paybackYearsRaw } = model;
  // Años de la vida útil (25) que paga la inversión y los que quedan de ganancia neta.
  const paybackYearsLabel = Math.min(25, paybackYearsRaw).toLocaleString('es-DO', { maximumFractionDigits: 1 });
  const recoveryRange = paybackReached ? `Recuperación · 0–${paybackYearsLabel} años` : 'Sin recuperación en 25 años';
  const profitRange = `Ganancia · ${paybackYearsLabel}–25 años`;
  return (
    <article className={ROW6_CLASS}>
      <RowHead n="06" k="executiveSummary.row6.title" badge={ROW6_BADGE} />
      <div className="flex-1 border-l border-slate-200 pl-4 flex items-center justify-between gap-4">
        <div className="space-y-2">
          <div className="flex items-baseline gap-2">
            <span className="text-2xl font-black text-amber-600 tracking-tight font-mono leading-none">{paybackText}</span>
            {paybackReached && <span className="text-xs font-bold text-slate-500 font-mono">
              ({totalPaybackMonths} meses)
            </span>}
          </div>
          <div className="w-80 pt-0.5">
            <div className="w-full h-3 bg-slate-200 overflow-hidden flex border border-slate-300">
              <div className="bg-amber-500 h-full transition-all" style={{ width: `${paybackPct}%` }} title={`Retorno de inversión: ${paybackText}`}></div>
              <div className="bg-emerald-600 h-full transition-all" style={{ width: `${freePct}%` }} title={`Generación neta libre de costo: ${freeYears} años`}></div>
            </div>
            <div className="flex justify-between mt-1 text-[8.5px] font-mono font-bold leading-none" data-payback-ranges>
              <span className="text-amber-600">{recoveryRange}</span>
              {freePct > 0 && <span className="text-emerald-700">{profitRange}</span>}
            </div>
          </div>
        </div>
      </div>
    </article>
  );
};

/**
 * Fila 06 de un sistema aislado sin comparación de ahorro (o con el generador sin costo): en lugar del payback,
 * presenta la energía que entregará el sistema, la que queda sin servir y la autonomía de las baterías.
 */
export const SummaryEnergyRow: React.FC<Pick<RowsProps, 'model'>> = ({ model }) => {
  const { savingsBasis, annualServedKWh, annualUnservedKWh, autonomyHours, hasBattery } = model;
  const cell = (k: string, tone: string, value: React.ReactNode) => (
    <div>
      <span className="text-[10.5px] text-slate-500 font-bold block"><EditableText k={k} /></span>
      <span className={`text-lg font-black ${tone} font-mono block whitespace-nowrap`}>{value}</span>
    </div>
  );
  return (
    <article data-savings-basis={savingsBasis} className={ROW6_CLASS}>
      <RowHead n="06" k="executiveSummary.row6.energyTitle" badge={ROW6_BADGE} />
      <div className="flex-1 border-l border-slate-200 pl-4 grid grid-cols-3 gap-4">
        {cell('executiveSummary.row6.served', 'text-amber-600', `${kwh(annualServedKWh)} kWh/año`)}
        {cell('executiveSummary.row6.unserved', 'text-slate-900', `${kwh(annualUnservedKWh)} kWh/año`)}
        {/* hasBattery del modelo = baterías activas con capacidad > 0 kWh. */}
        {cell('executiveSummary.row6.autonomy', 'text-slate-900', hasBattery ? `${autonomyHours.toLocaleString('en-US', { maximumFractionDigits: 1 })} h` : <EditableText k="executiveSummary.row6.noBattery" />)}
      </div>
    </article>
  );
};
