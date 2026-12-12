import { GRID_USE_CHARGE_ESTIMATE_NOTICE } from '../../../../shared/netMetering';
import type { ProposalCompleteness } from '../../../domain/proposalCompleteness';
import { isConsumptionEstimated } from '../../../domain/newProposal';
import { EstimatedConsumptionHint, ResultsPending } from '../ProposalStatusHints';
import { shownMetric } from '../../../domain/proposalCompleteness';
import { useSelfConsumptionProjection } from '../../../features/application/useApplicationFeatures';
import React, { useMemo, useState } from 'react';
import { describePanelConfiguration, readEquipment } from '../../../../shared/equipment';
import { ProjectSimulation, FinancialSummaryResult, SystemSpecs } from '../../../types';
import {
  ComposedChart,
  Bar,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
} from 'recharts';
import { Sparkles, ArrowDownToLine, Copy, Check, Eye, EyeOff } from 'lucide-react';
import { offGridUnservedNote } from '../../../utils/offGridNotes';
import { hasSavingsComparison, noSavingsNote, resolveSavingsBasis } from '../../../../shared/offGridSupply';
import { useShellMode } from '../../../features/shell/useShellMode';
import { useEnergyCalculationMode } from '../../../features/application/useApplicationFeatures';
import { buildEnergySummary } from './summary/viewSummaries';
import { EnergyBillSummary } from './summary/ViewSummaryPanels';

interface EnergyAnalysisTabProps {
  project: ProjectSimulation;
  summary: FinancialSummaryResult;
  updateMonthlyConsumption: (index: number, value: number) => void;
  updateAllMonthlyConsumption?: (value: number) => void;
  setMonthlyConsumption?: (monthlyConsumption: number[], lockAutoPanels?: boolean) => void;
  updateSpecs?: (specs: Partial<SystemSpecs>) => void;
  /** F2b (ADR 0009): incompleta ⇒ los resultados se muestran vacíos (no en cero); el consumo se sigue editando aquí. */
  completeness?: ProposalCompleteness;
}

/**
 * Rótulos y montos de la tabla mensual y la tarjeta de ahorro. Sin comparación (sistema aislado «sin comparación» o
 * generador sin costo) no hay rótulos ni montos de ahorro, tampoco con el desglose de autoconsumo visible.
 */
export function energyTableLabels(comparable: boolean, showSelfConsumption: boolean) {
  return {
    heading: comparable ? 'Resumen Mensual de Energía & Balance de Ahorro' : 'Resumen Mensual de Energía Entregada',
    savedColumn: !comparable ? 'ENERGÍA SERVIDA (KWH)' : showSelfConsumption ? 'AHORRO FACTURABLE' : 'AHORRO ENERG. (KWH)',
    savedColumnNote: showSelfConsumption && comparable ? 'Autoconsumo + Iny. Neta' : null,
    /** Montos en USD por mes y total anual (solo con el desglose de autoconsumo). */
    showMoney: showSelfConsumption && comparable,
    cardTitle: comparable ? 'AHORRO ENERGÉTICO ANUAL' : 'ENERGÍA SERVIDA ANUAL',
    cardEnergyLabel: comparable ? 'Ahorro Anual Estimado' : 'Energía servida',
  };
}

export const EnergyAnalysisTab: React.FC<EnergyAnalysisTabProps> = ({
  project,
  summary,
  updateMonthlyConsumption,
  updateAllMonthlyConsumption,
  setMonthlyConsumption,
  updateSpecs,
  completeness,
}) => {
  const pending = !!completeness?.incomplete;
  const mobile = useShellMode() === 'mobile';
  /** Una cifra calculada, o «—» mientras la propuesta esté incompleta. */
  const shown = (text: string) => (completeness ? shownMetric(completeness, text) : text);
  const projectionEnabled = useSelfConsumptionProjection();
  const panelsLabel = describePanelConfiguration(readEquipment(project.specs));
  const showSelfConsumption = projectionEnabled && project.specs.showSelfConsumptionBreakdown !== false;
  const totalConsumptionKWh = (summary?.monthlyBreakdown || []).reduce((sum, m) => sum + (m.consumptionKWh || 0), 0);
  const totalProductionKWh = (summary?.monthlyBreakdown || []).reduce((sum, m) => sum + (m.productionKWh || 0), 0);
  const totalSelfConsumedKWh = (summary?.monthlyBreakdown || []).reduce((sum, m) => sum + (m.solarSelfConsumedKWh || 0), 0);
  const totalExportedKWh = (summary?.monthlyBreakdown || []).reduce((sum, m) => sum + (m.gridExportedKWh || 0), 0);
  const totalNetExportCreditKWh = (summary?.monthlyBreakdown || []).reduce((sum, m) => sum + (m.netExportCreditKWh || 0), 0);
  const totalRetainedKWh = (summary?.monthlyBreakdown || []).reduce((sum, m) => sum + (m.retainedExportKWh || 0), 0);
  const totalEffectiveSavedKWh = (summary?.monthlyBreakdown || []).reduce(
    (sum, m) => sum + (m.effectiveSavedKWh || (m.solarSelfConsumedKWh + (m.netExportCreditKWh || 0))),
    0
  );
  const avgCoveragePct = summary?.energyCoveragePct || 0;
  // Sistema aislado sin comparación (o generador sin costo): sin cifras de ahorro en USD, solo energía servida.
  const savingsBasis = resolveSavingsBasis(project.rates);
  const comparable = hasSavingsComparison(savingsBasis);
  const labels = energyTableLabels(comparable, showSelfConsumption);
  // Régimen SIE-007-2026: cargo por uso de la red descontado del ahorro (estimado, no verificado con facturas).
  const totalGridUseChargeUSD = (summary?.monthlyBreakdown || []).reduce((sum, m) => sum + (m.gridUseChargeUSD || 0), 0);

  const [isReplicated, setIsReplicated] = useState(false);
  // Resumen al pie (la factura que mostraba el dock): `buildBillBreakdown` recorre el motor completo, solo al cambiar la propuesta.
  const calculationMode = useEnergyCalculationMode();
  const energySummary = useMemo(() => buildEnergySummary(project, calculationMode, completeness), [project, calculationMode, completeness]);

  const handleApplyToAllMonths = () => {
    const val = project.monthlyConsumption[0] || 0;
    if (updateAllMonthlyConsumption) {
      updateAllMonthlyConsumption(val);
    } else {
      for (let i = 0; i < 12; i++) {
        updateMonthlyConsumption(i, val);
      }
    }
  };

  const handleReplicateProductionToConsumption = () => {
    if (!summary?.monthlyBreakdown || summary.monthlyBreakdown.length !== 12) return;

    // Extraer la producción estimada de cada uno de los 12 meses redondeada a 1 decimal
    const prodValues = summary.monthlyBreakdown.map((m) =>
      Math.max(0, Math.round((m.productionKWh || 0) * 10) / 10)
    );

    if (setMonthlyConsumption) {
      setMonthlyConsumption(prodValues, true);
    } else {
      for (let i = 0; i < 12; i++) {
        updateMonthlyConsumption(i, prodValues[i]);
      }
    }

    setIsReplicated(true);
    setTimeout(() => setIsReplicated(false), 2200);
  };

  return (
    <>
      {project.aiSource?.consumptionSource==='theoretical'&&<p role="note" className="rounded-lg border border-amber-400 bg-amber-50 px-4 py-3 text-sm text-amber-950 dark:bg-amber-950 dark:text-amber-100">Consumo teórico temporal derivado de la producción del borrador original. Reemplázalo con datos reales antes de emitir; cambios posteriores del diseño requieren revisar esta referencia.</p>}
      {summary?.annualUnservedKWh !== undefined && (
        <p role="note" data-grid-connection="off_grid" className="rounded-lg border border-amber-400 bg-amber-50 px-4 py-3 text-sm text-amber-950 dark:bg-amber-950 dark:text-amber-100">
          {offGridUnservedNote(summary.annualUnservedKWh, summary.annualConsumptionKWh)}
        </p>
      )}
      {pending && completeness && <ResultsPending completeness={completeness} />}
      {!pending && <>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(150px,1fr))] [&>*]:min-w-0 [&>*]:[overflow-wrap:anywhere] gap-3 shrink-0">
        {/* Card 1: CAPACIDAD INSTALADA */}
        <div className="bg-white border border-slate-200/80 rounded-xl p-3.5 shadow-sm">
          <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 block mb-1">
            CAPACIDAD INSTALADA
          </span>
          <div className="flex flex-wrap items-baseline gap-x-1">
            <span className="text-xl font-bold text-emerald-800">{summary.systemCapacityKWp}</span>
            <span className="text-xs text-slate-500 font-semibold">kWp</span>
          </div>
          <span className="text-[11px] text-slate-500 font-medium block mt-0.5">
            {panelsLabel}
          </span>
        </div>

        {/* Card 2: GENERACIÓN ANUAL */}
        <div className="bg-white border border-slate-200/80 rounded-xl p-3.5 shadow-sm">
          <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 block mb-1">
            GENERACIÓN ANUAL
          </span>
          <div className="flex flex-wrap items-baseline gap-x-1">
            <span className="text-xl font-bold text-slate-900">{summary.annualProductionKWh.toLocaleString()}</span>
            <span className="text-xs text-slate-500 font-semibold">kWh</span>
          </div>
          <span className="text-[11px] font-semibold text-emerald-700 block mt-0.5">
            {summary.energyCoveragePct}% Cobertura real
          </span>
        </div>

        {/* Card 3: CONSUMO ANUAL */}
        <div className="bg-white border border-slate-200/80 rounded-xl p-3.5 shadow-sm">
          <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 block mb-1">
            CONSUMO ANUAL
          </span>
          <div className="flex flex-wrap items-baseline gap-x-1">
            <span className="text-xl font-bold text-slate-900">{summary.annualConsumptionKWh.toLocaleString()}</span>
            <span className="text-xs text-slate-500 font-semibold">kWh</span>
          </div>
          <span className="text-[11px] text-slate-500 font-medium block mt-0.5">
            Prom: {Math.round(summary.annualConsumptionKWh / 12).toLocaleString()} kWh/mes
          </span>
        </div>

        {/* Card 4: AHORRO ENERGÉTICO ANUAL */}
        <div className="bg-white border border-slate-200/80 rounded-xl p-3.5 shadow-sm">
          <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 block mb-1">
            {labels.cardTitle}
          </span>
          {comparable ? (
            <div className="flex flex-wrap items-baseline gap-x-1">
              <span className="text-xl font-bold text-emerald-700">
                ${summary.year1SavingsUSD.toLocaleString(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 })}
              </span>
              <span className="text-xs text-slate-500 font-semibold">USD</span>
            </div>
          ) : (
            <div className="flex flex-wrap items-baseline gap-x-1" data-savings-state={savingsBasis} title={noSavingsNote(savingsBasis)}>
              <span className="text-xl font-bold text-slate-900">{Math.round(totalSelfConsumedKWh).toLocaleString()}</span>
              <span className="text-xs text-slate-500 font-semibold">kWh</span>
              <span className="text-[10px] font-bold text-amber-700 ml-1">
                {savingsBasis === 'generator_missing_cost' ? 'Falta costo generador' : 'Sin comparación'}
              </span>
            </div>
          )}
          <div className="text-[10px] text-slate-600 font-medium mt-1 leading-tight flex flex-col gap-0.5">
            {showSelfConsumption ? (
              <>
                <span>
                  🏠 Autoconsumo: <strong className="text-slate-800">{totalSelfConsumedKWh.toFixed(1)} kWh</strong>
                </span>
                <span>
                  ⚡ Iny. Neta: <strong className="text-slate-800">{totalNetExportCreditKWh.toFixed(1)} kWh</strong>
                  {totalRetainedKWh > 0 && <span className="text-amber-700 text-[9.5px]"> (Peaje: {totalRetainedKWh.toFixed(1)} kWh)</span>}
                </span>
              </>
            ) : (
              <span>
                💡 {labels.cardEnergyLabel}: <strong className="text-slate-800">{totalEffectiveSavedKWh.toFixed(1)} kWh</strong>
              </span>
            )}
            {totalGridUseChargeUSD > 0 && (
              <span className="text-amber-700 text-[9.5px]" title={GRID_USE_CHARGE_ESTIMATE_NOTICE}>
                Cargo uso de red: ${totalGridUseChargeUSD.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} USD/año (estimado, no verificado con facturas)
              </span>
            )}
          </div>
        </div>

        {/* Card 5: IMPACTO AMBIENTAL */}
        <div className="bg-white border border-slate-200/80 rounded-xl p-3.5 shadow-sm">
          <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 block mb-1">
            IMPACTO AMBIENTAL
          </span>
          <div className="flex flex-wrap items-baseline gap-x-1">
            <span className="text-xl font-bold text-emerald-800">-{summary.co2AvoidedTonsPerYear}</span>
            <span className="text-xs text-slate-500 font-semibold">Tons CO₂</span>
          </div>
          <span className="text-[11px] text-emerald-700 font-medium block mt-0.5">
            🌱 Reducción CO₂ por año
          </span>
        </div>
      </div>

      {/* GRÁFICA DE ENERGÍA: BARRAS (+ LÍNEA DE AUTOCONSUMO SI ESTÁ ACTIVO) */}
      <div className={`bg-white border border-slate-200 rounded-xl ${mobile ? 'p-3' : 'p-5'} shadow-xs space-y-3 shrink-0`}>
        <div className="flex flex-wrap justify-between items-center gap-2 border-b border-slate-100 pb-2">
          <div className="flex items-center gap-2.5">
            <h3 className="text-sm font-bold text-slate-800 uppercase tracking-wider">
              Evolución Mensual de Energía
            </h3>
            {/* Botón de alternancia Modo Autoconsumo vs Clásico */}
            {projectionEnabled && <button
              type="button"
              onClick={() => updateSpecs && updateSpecs({ showSelfConsumptionBreakdown: !showSelfConsumption })}
              className={`text-[10px] px-2 py-0.5 rounded-md font-bold transition-all cursor-pointer border flex items-center gap-1 shadow-2xs ${
                showSelfConsumption
                  ? 'bg-blue-50 hover:bg-blue-100 text-blue-700 border-blue-200'
                  : 'bg-slate-100 hover:bg-slate-200 text-slate-600 border-slate-300'
              }`}
              title="Alternar entre desglose con autoconsumo y vista clásica de barras"
            >
              <span className={`w-1.5 h-1.5 rounded-full ${showSelfConsumption ? 'bg-blue-600' : 'bg-slate-400'}`}></span>
              <span>{showSelfConsumption ? 'Autoconsumo Activo' : 'Modo Clásico'}</span>
            </button>}
          </div>
          <div className={`flex items-center ${mobile ? 'flex-wrap gap-x-4 gap-y-1' : 'gap-4'} text-xs font-semibold`}>
            <div className="flex items-center gap-1.5">
              <span className="w-3 h-3 rounded-xs bg-[#14532d]"></span>
              <span className="text-slate-700">Consumo (kWh)</span>
            </div>
            <div className="flex items-center gap-1.5">
              <span className="w-3 h-3 rounded-xs bg-[#22c55e]"></span>
              <span className="text-slate-700">Producción Solar (kWh)</span>
            </div>
            {showSelfConsumption && (
              <div className="flex items-center gap-1.5">
                <span className="w-3 h-1 bg-[#2563eb] rounded-full inline-block"></span>
                <span className="w-2 h-2 rounded-full bg-[#2563eb] inline-block -ml-2.5"></span>
                <span className="text-blue-700 font-bold ml-1">Autoconsumo en Sitio (kWh)</span>
              </div>
            )}
          </div>
        </div>

        <div className={mobile ? 'h-[240px] min-h-[240px] w-full pt-1' : 'h-[320px] min-h-[320px] w-full pt-2'}>
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart data={summary.monthlyBreakdown} margin={mobile ? { top: 6, right: 4, left: -18, bottom: 4 } : { top: 10, right: 10, left: 0, bottom: 20 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" />
              <XAxis dataKey="month" tick={{ fontSize: mobile ? 10 : 11, fill: '#64748b', fontWeight: 'bold' }} interval={mobile ? 1 : undefined} />
              <YAxis tick={{ fontSize: mobile ? 10 : 11, fill: '#64748b', fontWeight: 'bold' }} />
              <Tooltip
                formatter={(val: number, name: string) => [
                  `${Math.round(val).toLocaleString()} kWh`,
                  name
                ]}
              />
              <Bar dataKey="consumptionKWh" name="Consumo" fill="#14532d" radius={[2, 2, 0, 0]} />
              <Bar dataKey="productionKWh" name="Producción FV" fill="#22c55e" radius={[2, 2, 0, 0]} />
              {showSelfConsumption && (
                <Line
                  type="monotone"
                  dataKey="solarSelfConsumedKWh"
                  name="Autoconsumo en Sitio"
                  stroke="#2563eb"
                  strokeWidth={3}
                  dot={{ r: 4, fill: '#2563eb', strokeWidth: 1.5, stroke: '#ffffff' }}
                  activeDot={{ r: 6, fill: '#1d4ed8' }}
                />
              )}
            </ComposedChart>
          </ResponsiveContainer>
        </div>
      </div>

      </>}

      {/* TABLA DE DETALLE MENSUAL EDITABLE CON INGENIERÍA TRANSPARENTE */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden shadow-xs shrink-0">
        <div className="bg-[#14532d] text-white px-4 py-2.5 font-bold text-xs uppercase tracking-wider flex flex-wrap justify-between items-center gap-2">
          <span className="flex flex-wrap items-center gap-2">{labels.heading}{isConsumptionEstimated(project) && <span className="text-amber-200"><EstimatedConsumptionHint /></span>}</span>
          <button
            // Abre el asistente único con el selector de archivo.
            onClick={() => void import('../../../features/assistant/assistantEntry').then(({ openAssistant }) => openAssistant('invoice'))}
            className={`bg-white/10 hover:bg-white/20 border border-white/30 text-amber-300 hover:text-amber-200 px-2.5 ${mobile ? 'min-h-[44px] w-full justify-center' : 'py-1'} rounded-lg text-[11px] font-bold flex items-center gap-1.5 transition-all cursor-pointer shadow-xs active:scale-95`}
            title="Adjunta la factura eléctrica en el asistente para autocompletar consumo y cliente"
          >
            <Sparkles className="w-3.5 h-3.5 fill-amber-300" />
            <span>Autocompletar con factura (asistente)</span>
          </button>
        </div>
        {mobile ? (
          <div className="sim-m-months">
            <div className="grid grid-cols-2 gap-2 p-3 border-b border-slate-200">
              <button
                type="button"
                onClick={handleApplyToAllMonths}
                className="min-h-[44px] px-2 bg-emerald-50 text-emerald-800 border border-emerald-300 rounded-lg text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <ArrowDownToLine className="w-4 h-4 text-emerald-600 shrink-0" />
                <span>Enero a todos</span>
              </button>
              <button
                type="button"
                onClick={handleReplicateProductionToConsumption}
                className={`min-h-[44px] px-2 rounded-lg text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer border ${
                  isReplicated ? 'bg-emerald-100 text-emerald-900 border-emerald-400' : 'bg-amber-50 text-amber-900 border-amber-300'
                }`}
              >
                {isReplicated ? <Check className="w-4 h-4 text-emerald-700 shrink-0" /> : <Copy className="w-4 h-4 text-amber-700 shrink-0" />}
                <span>{isReplicated ? '¡Replicado!' : 'Replicar producción'}</span>
              </button>
            </div>
            <ul className="divide-y divide-slate-200 text-slate-700">
              {summary.monthlyBreakdown.map((row, idx) => (
                <li key={idx} className="px-4 py-3 space-y-2">
                  <div className="flex items-baseline justify-between gap-3">
                    <label htmlFor={`sim-m-month-${idx}`} className="text-sm font-bold text-slate-800">{row.month}</label>
                    <span className="text-xs font-bold text-emerald-700 tabular-nums">
                      {shown(`${row.consumptionKWh > 0 ? ((row.productionKWh / row.consumptionKWh) * 100).toFixed(1) : '0.0'}%`)} cobertura real
                    </span>
                  </div>
                  <div className="relative">
                    <input
                      id={`sim-m-month-${idx}`}
                      type="number"
                      inputMode="decimal"
                      value={project.monthlyConsumption[idx]}
                      onChange={(e) => updateMonthlyConsumption(idx, parseFloat(e.target.value) || 0)}
                      className="w-full min-h-[44px] bg-slate-50 border border-slate-200 rounded-lg pl-3 pr-14 text-base font-bold text-slate-900 tabular-nums focus:bg-white focus:border-emerald-600"
                    />
                    <span aria-hidden="true" className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs font-semibold text-slate-500">kWh</span>
                  </div>
                  <div className="flex flex-wrap justify-between gap-x-3 gap-y-0.5 text-xs font-semibold text-slate-500 tabular-nums">
                    <span>Producción {shown(row.productionKWh.toFixed(1))}</span>
                    <span className="text-emerald-800">
                      {comparable ? 'Ahorro' : 'Servida'} {shown((row.effectiveSavedKWh ?? (row.solarSelfConsumedKWh + (row.netExportCreditKWh || 0))).toFixed(1))}
                      {labels.showMoney && !pending && ` · $${row.savingsUSD.toFixed(1)}`}
                    </span>
                  </div>
                </li>
              ))}
            </ul>
            <dl className="bg-emerald-50/80 border-t-2 border-emerald-200 px-4 py-3 grid grid-cols-2 gap-x-3 gap-y-1 text-xs font-bold text-slate-900 tabular-nums">
              <dt className="uppercase font-extrabold">Consumo</dt><dd className="text-right">{totalConsumptionKWh.toLocaleString()} kWh</dd>
              <dt>Producción</dt><dd className="text-right text-emerald-800">{shown(`${totalProductionKWh.toFixed(1)} kWh`)}</dd>
              <dt>{comparable ? 'Ahorro' : 'Servida'}</dt><dd className="text-right text-emerald-900">{shown(`${totalEffectiveSavedKWh.toFixed(1)} kWh`)}</dd>
              <dt>Cobertura real</dt><dd className="text-right text-emerald-800">{shown(`${avgCoveragePct.toFixed(1)}%`)}</dd>
            </dl>
          </div>
        ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs border-collapse">
            <thead className="bg-slate-100 font-bold text-slate-700 border-b border-slate-200">
              <tr>
                <th className="py-2.5 px-3">MES</th>
                <th className="py-2.5 px-3 text-center">CONSUMO (KWH)</th>
                <th className="py-2.5 px-3 text-right">
                  {showSelfConsumption ? 'PRODUCCIÓN FV' : 'PRODUCCION (KWH)'}
                </th>
                {showSelfConsumption && (
                  <th className="py-2.5 px-3 text-right">
                    <span className="text-blue-700">AUTOCONSUMO</span>
                    <span className="block text-[9.5px] font-normal text-slate-500">Datos aproximados</span>
                  </th>
                )}
                <th className="py-2.5 px-3 text-right">
                  <span className="text-emerald-800 font-extrabold">
                    {labels.savedColumn}
                  </span>
                  {labels.savedColumnNote && (
                    <span className="block text-[9.5px] font-normal text-emerald-600">
                      {labels.savedColumnNote}
                    </span>
                  )}
                </th>
                <th className="py-2.5 px-3 text-right">% COBERTURA REAL</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 text-slate-700 font-semibold">
              {summary.monthlyBreakdown.map((row, idx) => (
                <tr key={idx} className="hover:bg-slate-50">
                  <td className="py-2 px-3 font-bold text-slate-800">{row.month}</td>
                  <td className="py-2 px-3 text-center">
                    <div className="flex items-center justify-center gap-1.5">
                      <input
                        type="number"
                        value={project.monthlyConsumption[idx]}
                        onChange={(e) => updateMonthlyConsumption(idx, parseFloat(e.target.value) || 0)}
                        className="w-24 text-center bg-slate-50 border border-slate-200 rounded px-2 py-1 text-xs font-bold text-slate-900 focus:bg-white focus:border-emerald-600 transition-all shadow-2xs"
                      />
                      {idx === 0 ? (
                        <button
                          type="button"
                          onClick={handleApplyToAllMonths}
                          className="px-2 py-1 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-300 rounded-md text-[10.5px] font-bold flex items-center gap-1 transition-all shadow-2xs hover:shadow-xs active:scale-95 cursor-pointer shrink-0"
                          title="Aplicar este consumo de Enero a los 12 meses (Consumo promedio uniforme)"
                        >
                          <ArrowDownToLine className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                          <span>A todos</span>
                        </button>
                      ) : (
                        <div className="w-[74px] hidden sm:block pointer-events-none" />
                      )}
                    </div>
                  </td>
                  <td className="py-2 px-3 text-right font-semibold">
                    {idx === 0 ? (
                      <div className="flex items-center justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={handleReplicateProductionToConsumption}
                          className={`px-2 py-1 rounded-md text-[10.5px] font-bold flex items-center gap-1 transition-all shadow-2xs hover:shadow-xs active:scale-95 cursor-pointer shrink-0 border ${
                            isReplicated
                              ? 'bg-emerald-100 text-emerald-900 border-emerald-400'
                              : 'bg-amber-50 hover:bg-amber-100 text-amber-900 border-amber-300'
                          }`}
                          title="Replicar la producción estimada mes a mes en la columna de consumo (para cotizaciones basadas en producción con 100% de cobertura)"
                        >
                          {isReplicated ? (
                            <>
                              <Check className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                              <span>¡Replicado!</span>
                            </>
                          ) : (
                            <>
                              <Copy className="w-3.5 h-3.5 text-amber-700 shrink-0" />
                              <span>Replicar a consumo</span>
                            </>
                          )}
                        </button>
                        <span className="tabular-nums">{shown(row.productionKWh.toFixed(1))}</span>
                      </div>
                    ) : (
                      <span className="tabular-nums">{shown(row.productionKWh.toFixed(1))}</span>
                    )}
                  </td>
                  {showSelfConsumption && (
                    <td className="py-2 px-3 text-right font-semibold text-blue-800">{shown(row.solarSelfConsumedKWh.toFixed(1))}</td>
                  )}
                  <td className="py-2 px-3 text-right font-bold text-emerald-800">
                    <span>{shown((row.effectiveSavedKWh ?? (row.solarSelfConsumedKWh + (row.netExportCreditKWh || 0))).toFixed(1))}</span>
                    {labels.showMoney && !pending && (
                      <span className="block text-[10px] text-emerald-600 font-semibold">${row.savingsUSD.toFixed(1)}</span>
                    )}
                  </td>
                  <td className="py-2 px-3 text-right text-emerald-700 font-bold">
                    {shown(`${row.consumptionKWh > 0 ? ((row.productionKWh / row.consumptionKWh) * 100).toFixed(1) : '0.0'}%`)}
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot className="bg-emerald-50/80 font-bold text-slate-900 border-t-2 border-emerald-200">
              <tr>
                <td className="py-3 px-3 uppercase font-extrabold">TOTAL</td>
                <td className="py-3 px-3 text-center font-bold">{totalConsumptionKWh.toLocaleString()} kWh</td>
                <td className="py-3 px-3 text-right font-bold text-emerald-800">{shown(`${totalProductionKWh.toFixed(1)} kWh`)}</td>
                {showSelfConsumption && (
                  <td className="py-3 px-3 text-right font-bold text-blue-800">{shown(`${totalSelfConsumedKWh.toFixed(1)} kWh`)}</td>
                )}
                <td className="py-3 px-3 text-right font-extrabold text-emerald-900">
                  <span>{shown(`${totalEffectiveSavedKWh.toFixed(1)} kWh`)}</span>
                  {labels.showMoney && !pending && (
                    <span className="block text-[10.5px] text-emerald-700">${summary.year1SavingsUSD.toFixed(1)} USD</span>
                  )}
                </td>
                <td className="py-3 px-3 text-right font-extrabold text-emerald-800">{shown(`${avgCoveragePct.toFixed(1)}%`)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
        )}
      </div>
      {energySummary && <EnergyBillSummary view={energySummary} />}
    </>
  );
};
