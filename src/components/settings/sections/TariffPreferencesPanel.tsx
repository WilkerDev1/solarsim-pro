import React, { useEffect, useState } from 'react';
import { useSimulationStore } from '../../../store/useSimulationStore';
import { useShallow } from 'zustand/react/shallow';
import { Receipt, ChevronDown, ChevronUp, Check, Sparkles, Cloud, RefreshCw, Zap, Coins, DollarSign, AlertTriangle } from 'lucide-react';
import { GlobalTariffMatrix, UtilityDistributor, getDistributorTariffOptions } from '../../../types/tariffs';
import { confirmAction } from '../../common/confirmAction';
import { DEFAULT_GRID_EXPORT_FEE_PCT } from '../../../../shared/assumptions';
import { canAdminister } from '../../../../shared/permissions';
import { DEFAULT_RD_TARIFF_MATRIX } from '../../../data/rdTariffs';
import { UNVERIFIED_ESTIMATE_LABEL, factoryChargeRows } from '../../simulator/params/sections/rates/tariffPresentation';
import { factoryTariffUpdateNotice } from '../../../data/factoryTariffMatrixVersions';
import { useShellMode } from '../../../features/shell/useShellMode';
import type { UtilityTariffDetails } from '../../../types/tariffs';

/** Tasa fija de conversión de la matriz editable (la misma de siempre en este panel). */
const RATE = 60.0;
const round = (value: number, digits: number) => Math.round(value * 10 ** digits) / 10 ** digits;
type CurrencyMode = 'USD' | 'DOP';
/** Cambios de cada cargo en una moneda, con su equivalente en la otra. */
const energyPatch = (mode: CurrencyMode, value: number) => (mode === 'USD' ? { baseEnergyRateUSD: value, baseEnergyRateDOP: round(value * RATE, 2) } : { baseEnergyRateDOP: value, baseEnergyRateUSD: round(value / RATE, 3) });
const fixedPatch = (mode: CurrencyMode, value: number) => (mode === 'USD' ? { fixedChargeUSD: value, fixedChargeDOP: round(value * RATE, 2) } : { fixedChargeDOP: value, fixedChargeUSD: round(value / RATE, 2) });
const demandPatch = (mode: CurrencyMode, value: number) => (mode === 'USD' ? { demandChargePerKWUSD: value, demandChargePerKWDOP: round(value * RATE, 2) } : { demandChargePerKWDOP: value, demandChargePerKWUSD: round(value / RATE, 2) });
const CEPM_CODES = ['RBT-1', 'RBT-2', 'ESTRBT-2', 'RMT-1'];

interface TariffPreferencesPanelProps {
  isOpen: boolean;
  onToggle: () => void;
  onOpenAIScanner: () => void;
}

/** "Tarifas y Distribuidora" accordion of the simulation preferences: default distributor/tariff and the tariff matrix editor. */
export const TariffPreferencesPanel: React.FC<TariffPreferencesPanelProps> = ({ isOpen, onToggle, onOpenAIScanner }) => {
  const {
    defaultSimulationSettings: defs,
    updateDefaultSimulationSettings,
    tariffMatrix,
    updateDistributorTariff,
    resetToDefaultTariffs,
    syncTariffsWithServer,
    fetchTariffsFromServer,
    setTariffMatrix,
    organizationTariffOutdated,
    currentUser,
    workspaceScope,
  } = useSimulationStore(useShallow((s) => ({ defaultSimulationSettings: s.defaultSimulationSettings, updateDefaultSimulationSettings: s.updateDefaultSimulationSettings, tariffMatrix: s.tariffMatrix, updateDistributorTariff: s.updateDistributorTariff, resetToDefaultTariffs: s.resetToDefaultTariffs, syncTariffsWithServer: s.syncTariffsWithServer, fetchTariffsFromServer: s.fetchTariffsFromServer, setTariffMatrix: s.setTariffMatrix, organizationTariffOutdated: s.organizationTariffOutdated, currentUser: s.syncSettings.currentUser, workspaceScope: s.workspaceScope })));
  const [prefDistributorTab, setPrefDistributorTab] = useState<UtilityDistributor>('EDEESTE');
  const [isSyncingTariffs, setIsSyncingTariffs] = useState(false);
  const [tariffCurrencyMode, setTariffCurrencyMode] = useState<'USD' | 'DOP'>('USD');
  // Matriz personalizada sustituida por la de fábrica en este panel: «Deshacer» la recupera mientras no cambie nada más.
  const [replacedMatrix, setReplacedMatrix] = useState<{ matrix: GlobalTariffMatrix; scope: string } | null>(null);
  const mobile = useShellMode() === 'mobile';
  const factoryNotice = factoryTariffUpdateNotice(tariffMatrix);
  const canUndoFactoryUpdate = !!replacedMatrix && replacedMatrix.scope === workspaceScope && tariffMatrix === DEFAULT_RD_TARIFF_MATRIX;
  // «Deshacer» deja de ofrecerse en cuanto la matriz o el espacio cambian por otra vía: un «Restablecer» posterior no debe revivirlo.
  useEffect(() => {
    if (replacedMatrix && (replacedMatrix.scope !== workspaceScope || tariffMatrix !== DEFAULT_RD_TARIFF_MATRIX)) setReplacedMatrix(null);
  }, [replacedMatrix, workspaceScope, tariffMatrix]);

  const handleAdoptFactoryTariffs = async () => {
    if (!factoryNotice) return;
    const confirmed = await confirmAction({
      title: 'Actualizar al pliego de fábrica',
      message: `Tu matriz (${factoryNotice.savedResolutionCode}) se sustituye por el pliego de fábrica ${factoryNotice.factoryResolutionCode}, vigente desde ${factoryNotice.factoryEffectiveDate}. Se pierden tus cambios en la matriz; las propuestas guardadas no cambian. Podrás deshacerlo mientras sigas en esta pantalla.`,
      confirmLabel: 'Actualizar',
      tone: 'danger',
    });
    if (!confirmed) return;
    setReplacedMatrix({ matrix: tariffMatrix, scope: workspaceScope });
    resetToDefaultTariffs();
  };

  const handleUndoFactoryUpdate = () => {
    if (!canUndoFactoryUpdate || !replacedMatrix) return;
    setTariffMatrix(replacedMatrix.matrix);
    setReplacedMatrix(null);
  };

  const handleUpdateOrganizationTariffs = async () => {
    if (!organizationTariffOutdated) return;
    const confirmed = await confirmAction({
      title: 'Actualizar el pliego de la organización',
      message: `La organización guarda el pliego de fábrica anterior (${organizationTariffOutdated.resolutionCode}). Se sustituye en la nube por la matriz de este equipo (${tariffMatrix.resolutionCode}) para todos sus miembros. Las propuestas guardadas no cambian.`,
      confirmLabel: 'Subir a la organización',
    });
    if (!confirmed) return;
    await handleSyncTariffsCloud();
  };

  const handleSyncTariffsCloud = async () => {
    setIsSyncingTariffs(true);
    try {
      const res = await syncTariffsWithServer();
      alert(res.message);
    } finally {
      setIsSyncingTariffs(false);
    }
  };

  const handleFetchTariffsCloud = async () => {
    setIsSyncingTariffs(true);
    try {
      const res = await fetchTariffsFromServer();
      alert(res.message);
    } finally {
      setIsSyncingTariffs(false);
    }
  };

  // Tarifas de la distribuidora elegida, con sus cargos en dólares (de la matriz o convertidos desde pesos).
  const tariffRows = Object.values<UtilityTariffDetails>(tariffMatrix?.schedules?.[prefDistributorTab]?.tariffs ?? {})
    .filter((t) => (prefDistributorTab === 'CEPM' ? CEPM_CODES.includes(t.code) : !CEPM_CODES.includes(t.code)))
    .map((tariff) => ({
      tariff,
      currentUSD: tariff.baseEnergyRateUSD !== undefined && tariff.baseEnergyRateUSD > 0 ? tariff.baseEnergyRateUSD : round((tariff.baseEnergyRateDOP || 0) / RATE, 3),
      currentFixedUSD: tariff.fixedChargeUSD !== undefined && tariff.fixedChargeUSD > 0 ? tariff.fixedChargeUSD : round((tariff.fixedChargeDOP || 0) / RATE, 2),
      currentDemandUSD: tariff.demandChargePerKWUSD !== undefined && tariff.demandChargePerKWUSD > 0 ? tariff.demandChargePerKWUSD : round((tariff.demandChargePerKWDOP || 0) / RATE, 2),
    }));
  const numberOf = (value: string) => parseFloat(value) || 0;

  return (
    <div className="border border-slate-200/80 dark:border-[#27272a] rounded-2xl bg-white dark:bg-[#18181b] overflow-hidden shadow-2xs">
      <button
        onClick={() => onToggle()}
        aria-expanded={isOpen}
        className="w-full p-4 flex items-center justify-between hover:bg-slate-50/80 dark:hover:bg-[#222226] transition-colors cursor-pointer text-left"
      >
        <div className="flex items-center gap-3">
          <div className="w-8 h-8 rounded-lg bg-emerald-50 text-emerald-600 dark:bg-emerald-950/40 dark:text-emerald-400 flex items-center justify-center">
            <Receipt className="w-4 h-4" />
          </div>
          <div>
            <span className="text-sm font-bold text-slate-900 dark:text-white">Tarifas</span>
            <span data-settings-subtitle="" className="block text-[11px] text-slate-400 dark:text-zinc-500">
              Matriz tarifaria oficial para EDEESTE, EDESUR, EDENORTE y CEPM con sincronización en la nube
            </span>
          </div>
        </div>
        {isOpen ? <ChevronUp className="w-4 h-4 text-slate-400" /> : <ChevronDown className="w-4 h-4 text-slate-400" />}
      </button>

      {isOpen && (
        <div className="p-5 pt-1 border-t border-slate-100 dark:border-[#27272a] flex flex-col gap-5">
          {/* Opciones Generales de Medición y Retención */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="flex flex-col gap-3">
              <label className="flex items-center justify-between p-2.5 rounded-xl border border-slate-200/60 dark:border-[#27272a] hover:bg-slate-50 dark:hover:bg-[#222226] cursor-pointer">
                <span className="text-xs font-semibold text-slate-700 dark:text-zinc-300">Inyección Cero por Defecto (Zero Export)</span>
                <input
                  type="checkbox"
                  checked={defs.defaultZeroExport}
                  onChange={(e) => updateDefaultSimulationSettings({ defaultZeroExport: e.target.checked })}
                  className="w-4 h-4 text-emerald-600 rounded border-slate-300 focus:ring-emerald-500 cursor-pointer"
                />
              </label>
              <label className="flex items-center justify-between p-2.5 rounded-xl border border-slate-200/60 dark:border-[#27272a] hover:bg-slate-50 dark:hover:bg-[#222226] cursor-pointer">
                <span className="text-xs font-semibold text-slate-700 dark:text-zinc-300">Retención 25% Excedentes (régimen anterior)</span>
                <input
                  type="checkbox"
                  checked={defs.defaultApplySieRetention}
                  onChange={(e) => updateDefaultSimulationSettings({ defaultApplySieRetention: e.target.checked })}
                  className="w-4 h-4 text-emerald-600 rounded border-slate-300 focus:ring-emerald-500 cursor-pointer"
                />
              </label>
              {/* Régimen vigente de las propuestas nuevas: cargo por uso de la red de fábrica (no es un ajuste editable aquí). */}
              <div data-grid-use-charge-defaults className="rounded-xl border border-amber-200/70 bg-amber-50/60 p-2.5 text-[11px] leading-snug text-amber-900 dark:border-amber-900/40 dark:bg-amber-950/20 dark:text-amber-200">
                <p className="m-0 font-semibold">Las propuestas nuevas nacen en el régimen SIE-007-2026: se acredita todo lo inyectado y se cobra un cargo por uso de la red en RD$/kWh inyectado (solo tarifas de un solo precio). La retención de arriba solo aplica al régimen anterior.</p>
                <ul className="m-0 mt-1 list-none p-0">
                  {factoryChargeRows().map((row) => (
                    <li key={row.distributor}>{row.distributor}: RD${row.dopPerKWh.toFixed(2)}/kWh ({row.resolutionCode}, {row.period})</li>
                  ))}
                </ul>
                <p className="m-0 mt-1">{UNVERIFIED_ESTIMATE_LABEL}. Se edita en cada propuesta (Tarifas y distribuidora).</p>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-zinc-300 mb-1">
                  Tarifa Energía Base (DOP/kWh)
                </label>
                <input
                  type="number"
                  step={0.01}
                  value={defs.defaultEstimatedEnergyRateDOP}
                  onChange={(e) => updateDefaultSimulationSettings({ defaultEstimatedEnergyRateDOP: parseFloat(e.target.value) || 10.35 })}
                  className="w-full px-3.5 py-2 rounded-xl text-sm border border-slate-200 dark:border-[#27272a] bg-white dark:bg-[#121214] text-slate-800 dark:text-zinc-200"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-zinc-300 mb-1">
                  Tarifa Excedente Base (DOP/kWh)
                </label>
                <input
                  type="number"
                  step={0.01}
                  value={defs.defaultEstimatedExportRateDOP}
                  onChange={(e) => updateDefaultSimulationSettings({ defaultEstimatedExportRateDOP: parseFloat(e.target.value) || 5.50 })}
                  className="w-full px-3.5 py-2 rounded-xl text-sm border border-slate-200 dark:border-[#27272a] bg-white dark:bg-[#121214] text-slate-800 dark:text-zinc-200"
                />
              </div>
            </div>
          </div>

          {factoryNotice && (
            <div role="status" className="rounded-2xl p-4 border border-amber-300/70 dark:border-amber-800/60 bg-amber-50 dark:bg-amber-950/30 flex flex-col md:flex-row md:items-center justify-between gap-3">
              <div className="flex items-start gap-2.5">
                <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0 text-amber-600 dark:text-amber-400" />
                <div className="text-xs text-amber-900 dark:text-amber-200">
                  <p className="font-bold">Hay un pliego de fábrica más nuevo</p>
                  <p className="mt-0.5">
                    Tu matriz guardada es <span className="font-mono">{factoryNotice.savedResolutionCode}</span> (vigencia {factoryNotice.savedEffectiveDate}); la de fábrica es <span className="font-mono">{factoryNotice.factoryResolutionCode}</span> (vigencia {factoryNotice.factoryEffectiveDate}). Como tiene cambios propios, no se actualiza sola.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={handleAdoptFactoryTariffs}
                className="px-3 py-1.5 rounded-xl text-xs font-bold bg-amber-500 hover:bg-amber-400 text-white shadow-2xs transition-all cursor-pointer shrink-0"
              >
                Actualizar al pliego de fábrica
              </button>
            </div>
          )}

          {canUndoFactoryUpdate && replacedMatrix && (
            <div role="status" className="rounded-2xl p-3 border border-slate-200/80 dark:border-[#2b2b30] bg-slate-50 dark:bg-[#1f1f23] flex items-center justify-between gap-3 text-xs text-slate-700 dark:text-zinc-300">
              <span>Se aplicó el pliego de fábrica {DEFAULT_RD_TARIFF_MATRIX.resolutionCode} en lugar de tu matriz {replacedMatrix.matrix.resolutionCode}.</span>
              <button type="button" onClick={handleUndoFactoryUpdate} className="px-3 py-1.5 rounded-xl font-bold border border-slate-300 dark:border-[#3f3f46] hover:bg-slate-100 dark:hover:bg-[#27272a] cursor-pointer shrink-0">
                Deshacer
              </button>
            </div>
          )}

          {organizationTariffOutdated && tariffMatrix === DEFAULT_RD_TARIFF_MATRIX && (
            <div role="status" className="rounded-2xl p-4 border border-amber-300/70 dark:border-amber-800/60 bg-amber-50 dark:bg-amber-950/30 flex flex-col md:flex-row md:items-center justify-between gap-3">
              <div className="flex items-start gap-2.5">
                <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0 text-amber-600 dark:text-amber-400" />
                <p className="text-xs text-amber-900 dark:text-amber-200">
                  La organización guarda el pliego de fábrica anterior (<span className="font-mono">{organizationTariffOutdated.resolutionCode}</span>, vigencia {organizationTariffOutdated.effectiveDate}). En este equipo se calcula con el vigente (<span className="font-mono">{DEFAULT_RD_TARIFF_MATRIX.resolutionCode}</span>).
                  {!canAdminister(currentUser) && ' Pide a un administrador que lo actualice.'}
                </p>
              </div>
              {canAdminister(currentUser) && (
                <button
                  type="button"
                  onClick={handleUpdateOrganizationTariffs}
                  disabled={isSyncingTariffs}
                  className="px-3 py-1.5 rounded-xl text-xs font-bold bg-emerald-600 hover:bg-emerald-500 text-white shadow-2xs transition-all cursor-pointer disabled:opacity-50 shrink-0"
                >
                  Actualizar el pliego de la organización
                </button>
              )}
            </div>
          )}

          {/* Encabezado de Matriz Tarifaria Oficial */}
          <div className="bg-slate-50 dark:bg-[#1f1f23] rounded-2xl p-4 border border-slate-200/80 dark:border-[#2b2b30] flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div>
              <div className="flex items-center gap-2">
                <span className="text-xs font-bold px-2 py-0.5 rounded-md bg-amber-100 text-amber-900 dark:bg-amber-950/60 dark:text-amber-300 font-mono">
                  {tariffMatrix?.resolutionCode || 'SIE-079-2026-TF'}
                </span>
                <span className="text-[11px] text-slate-500 dark:text-zinc-400">
                  Vigencia: {tariffMatrix?.effectiveDate || '2026-07-01'}
                </span>
              </div>
              <p className="text-xs text-slate-600 dark:text-zinc-300 mt-1">
                {tariffMatrix?.publishedBy || 'Superintendencia de Electricidad (SIE) & CEPM'}
              </p>
            </div>

            {/* Acciones de Pliego Tarifario */}
            <div className="flex flex-wrap items-center gap-2 [[data-settings-shell=mobile]_&]:grid [[data-settings-shell=mobile]_&]:grid-cols-2 [[data-settings-shell=mobile]_&>button]:justify-center">
              <button
                onClick={() => onOpenAIScanner()}
                className="px-3 py-1.5 rounded-xl text-xs font-bold bg-amber-500 hover:bg-amber-400 text-white flex items-center gap-1.5 shadow-2xs transition-all cursor-pointer"
                title="Escanear resolución SIE o tarifario CEPM en PDF/Imagen con IA"
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>Escanear con IA</span>
              </button>

              <button
                onClick={handleSyncTariffsCloud}
                disabled={isSyncingTariffs}
                className="px-3 py-1.5 rounded-xl text-xs font-bold bg-emerald-600 hover:bg-emerald-500 text-white flex items-center gap-1.5 shadow-2xs transition-all cursor-pointer disabled:opacity-50"
                title="Sincronizar pliego tarifario con la base de datos PostgreSQL en la nube"
              >
                <Cloud className="w-3.5 h-3.5" />
                <span>{isSyncingTariffs ? 'Sincronizando...' : 'Subir a la Nube'}</span>
              </button>

              <button
                onClick={handleFetchTariffsCloud}
                disabled={isSyncingTariffs}
                className="px-3 py-1.5 rounded-xl text-xs font-medium border border-slate-300 dark:border-[#3f3f46] text-slate-700 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-[#27272a] flex items-center gap-1.5 transition-all cursor-pointer disabled:opacity-50"
                title="Descargar pliego tarifario actualizado desde el servidor"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isSyncingTariffs ? 'animate-spin' : ''}`} />
                <span>Descargar</span>
              </button>

              <button
                onClick={async () => {
                  if (await confirmAction({ title: 'Restablecer tarifas', message: '¿Restablecer el pliego tarifario a los valores oficiales base?', confirmLabel: 'Restablecer', tone: 'danger' })) {
                    resetToDefaultTariffs();
                  }
                }}
                className="px-2.5 py-1.5 rounded-xl text-xs text-slate-400 hover:text-slate-600 dark:hover:text-zinc-300 hover:bg-slate-100 dark:hover:bg-[#27272a] transition-all cursor-pointer"
                title="Restablecer valores iniciales por defecto"
              >
                Restablecer
              </button>
            </div>
          </div>

          {/* Tabs por Distribuidora & Selector de Moneda de Trabajo */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 dark:border-[#27272a] pb-2">
            <div className="flex items-center gap-2 overflow-x-auto">
              {(['EDEESTE', 'EDESUR', 'EDENORTE', 'CEPM'] as UtilityDistributor[]).map((dist) => (
                <button
                  key={dist}
                  onClick={() => setPrefDistributorTab(dist)}
                  className={`px-3.5 py-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                    prefDistributorTab === dist
                      ? 'bg-emerald-600 text-white shadow-2xs'
                      : 'text-slate-600 dark:text-zinc-400 hover:bg-slate-100 dark:hover:bg-[#27272a]'
                  }`}
                >
                  {dist}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-2">
              <span className="text-[11px] font-semibold text-slate-500 dark:text-zinc-400">
                Modo Moneda:
              </span>
              <div className="inline-flex p-0.5 rounded-xl bg-slate-100 dark:bg-[#1f1f23] border border-slate-200 dark:border-[#2b2b30]">
                <button
                  type="button"
                  onClick={() => setTariffCurrencyMode('USD')}
                  className={`px-2.5 py-1 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                    tariffCurrencyMode === 'USD'
                      ? 'bg-emerald-600 text-white shadow-xs'
                      : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                  title="Editar tarifas directamente en Dólares ($ USD)"
                >
                  $ USD (Dólares)
                </button>
                <button
                  type="button"
                  onClick={() => setTariffCurrencyMode('DOP')}
                  className={`px-2.5 py-1 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                    tariffCurrencyMode === 'DOP'
                      ? 'bg-emerald-600 text-white shadow-xs'
                      : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                  title="Editar tarifas en Pesos Dominicanos (RD$)"
                >
                  RD$ DOP (Pesos)
                </button>
              </div>
            </div>
          </div>

          {/* Tabla Editable de Tarifas de la Distribuidora */}
          {tariffMatrix?.schedules?.[prefDistributorTab] && mobile && (
            // Móvil: una tarjeta por tarifa (código y nombre arriba, cuatro campos legibles en dos columnas), sin recorte lateral.
            <ul aria-label={`Tarifas de ${prefDistributorTab}`} className="flex flex-col gap-3" data-tariff-cards="">
              {tariffRows.map(({ tariff, currentUSD, currentFixedUSD, currentDemandUSD }) => {
                const usd = tariffCurrencyMode === 'USD';
                const symbol = usd ? '$' : 'RD$';
                const fields = [
                  { key: 'energy', label: usd ? 'Energía ($/kWh)' : 'Energía (RD$/kWh)', step: usd ? 0.001 : 0.01, value: usd ? currentUSD : tariff.baseEnergyRateDOP || (tariff.currency === 'USD' ? round(currentUSD * RATE, 2) : 0), patch: (v: number) => energyPatch(tariffCurrencyMode, v), approx: usd ? `≈ RD$ ${(tariff.baseEnergyRateDOP || currentUSD * RATE).toFixed(2)}` : `≈ $${currentUSD.toFixed(3)}` },
                  { key: 'fixed', label: usd ? 'Cargo fijo ($)' : 'Cargo fijo (RD$)', step: usd ? 0.1 : 1, value: usd ? currentFixedUSD : tariff.fixedChargeDOP || 0, patch: (v: number) => fixedPatch(tariffCurrencyMode, v), approx: usd ? `≈ RD$ ${(tariff.fixedChargeDOP || currentFixedUSD * RATE).toFixed(0)}` : `≈ $${currentFixedUSD.toFixed(2)}` },
                  { key: 'demand', label: usd ? 'Demanda ($/kW-mes)' : 'Demanda (RD$/kW-mes)', step: usd ? 0.5 : 10, value: usd ? currentDemandUSD : tariff.demandChargePerKWDOP || 0, patch: (v: number) => demandPatch(tariffCurrencyMode, v), approx: usd ? (currentDemandUSD > 0 ? `≈ RD$ ${(tariff.demandChargePerKWDOP || currentDemandUSD * RATE).toFixed(0)}` : '') : ((tariff.demandChargePerKWDOP || 0) > 0 ? `≈ $${currentDemandUSD.toFixed(2)}` : '') },
                ];
                return (
                  <li key={tariff.code} className="rounded-2xl border border-slate-200/80 bg-white p-4 dark:border-[#27272a] dark:bg-[#121214]">
                    <p className="text-sm font-semibold text-slate-900 dark:text-white">
                      <span className="font-mono text-emerald-700 dark:text-emerald-400">{tariff.code}</span>
                      <span className="mt-0.5 block text-xs font-normal text-slate-600 dark:text-zinc-400">{tariff.name}</span>
                    </p>
                    <div className="mt-3 grid grid-cols-2 gap-3">
                      {fields.map((field) => (
                        <label key={field.key} className="flex min-w-0 flex-col gap-1 text-xs font-medium text-slate-600 dark:text-zinc-400">
                          <span>{field.label}</span>
                          <span className="relative">
                            <span className="pointer-events-none absolute left-3 top-3 font-mono text-xs text-slate-400" aria-hidden="true">{symbol}</span>
                            <input type="number" inputMode="decimal" step={field.step} value={field.value}
                              onChange={(e) => updateDistributorTariff(prefDistributorTab, tariff.code, field.patch(numberOf(e.target.value)))}
                              className={`w-full min-h-[44px] rounded-xl border border-slate-200 bg-white pr-2 font-mono font-semibold text-slate-900 dark:border-[#27272a] dark:bg-[#18181b] dark:text-zinc-100 ${usd ? 'pl-6' : 'pl-10'}`} />
                          </span>
                          {field.approx && <span className="font-mono text-[11px] text-slate-500 dark:text-zinc-400">{field.approx}</span>}
                        </label>
                      ))}
                      <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-slate-600 dark:text-zinc-400">
                        <span>Retención % (anterior)</span>
                        <input type="number" inputMode="decimal" min={0} max={100} value={tariff.netMeteringRetentionPct ?? DEFAULT_GRID_EXPORT_FEE_PCT}
                          onChange={(e) => updateDistributorTariff(prefDistributorTab, tariff.code, { netMeteringRetentionPct: parseFloat(e.target.value) || DEFAULT_GRID_EXPORT_FEE_PCT })}
                          className="w-full min-h-[44px] rounded-xl border border-slate-200 bg-white px-3 font-mono text-slate-900 dark:border-[#27272a] dark:bg-[#18181b] dark:text-zinc-100" />
                      </label>
                    </div>
                    {tariff.blocks && tariff.blocks.length > 0 && (
                      <p className="mt-3 text-[11px] text-amber-700 dark:text-amber-400">
                        Bloques SIE: 0-200: {tariff.blocks[0]?.rateDOP} | 201-300: {tariff.blocks[1]?.rateDOP} | 301-700: {tariff.blocks[2]?.rateDOP}
                      </p>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {tariffMatrix?.schedules?.[prefDistributorTab] && !mobile && (
            <div className="border border-slate-200/80 dark:border-[#27272a] rounded-2xl overflow-hidden bg-white dark:bg-[#121214]">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 dark:bg-[#1a1a1e] border-b border-slate-200 dark:border-[#27272a] text-slate-500 dark:text-zinc-400 font-semibold">
                  <tr>
                    <th className="p-3">Tarifa ({prefDistributorTab})</th>
                    <th className="p-3">
                      {tariffCurrencyMode === 'USD' ? 'Energía ($ USD/kWh)' : 'Energía (RD$/kWh)'}
                    </th>
                    <th className="p-3">
                      {tariffCurrencyMode === 'USD' ? 'Cargo Fijo ($ USD)' : 'Cargo Fijo (RD$)'}
                    </th>
                    <th className="p-3">
                      {tariffCurrencyMode === 'USD' ? 'Demanda ($ USD/kW-mes)' : 'Demanda (RD$/kW-mes)'}
                    </th>
                    <th className="p-3" title="Solo aplica a propuestas del régimen anterior (retención %)">Retención % (anterior)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-[#222226] text-slate-700 dark:text-zinc-300">
                  {tariffRows.map(({ tariff, currentUSD, currentFixedUSD, currentDemandUSD }) => {
                      return (
                        <tr key={tariff.code} className="hover:bg-slate-50/60 dark:hover:bg-[#1a1a1e]/60">
                          <td className="p-3 font-semibold">
                            <span className="font-mono text-emerald-600 dark:text-emerald-400">{tariff.code}</span>
                            <span className="block text-[10px] text-slate-400 font-normal truncate max-w-[200px]">{tariff.name}</span>
                          </td>
                          <td className="p-3">
                            <div className="flex flex-col gap-1">
                              <div className="flex items-center gap-1.5">
                                <span className="text-[11px] text-slate-400 font-mono font-bold">
                                  {tariffCurrencyMode === 'USD' ? '$' : 'RD$'}
                                </span>
                                {tariffCurrencyMode === 'USD' ? (
                                  <input
                                    type="number"
                                    step={0.001}
                                    value={currentUSD}
                                    onChange={(e) => updateDistributorTariff(prefDistributorTab, tariff.code, energyPatch('USD', numberOf(e.target.value)))}
                                    className="w-24 px-2 py-1 rounded-lg text-xs font-mono font-semibold border border-slate-200 dark:border-[#27272a] bg-white dark:bg-[#18181b]"
                                  />
                                ) : (
                                  <input
                                    type="number"
                                    step={0.01}
                                    value={tariff.baseEnergyRateDOP || (tariff.currency === 'USD' ? Math.round(currentUSD * 60.0 * 100) / 100 : 0)}
                                    onChange={(e) => updateDistributorTariff(prefDistributorTab, tariff.code, energyPatch('DOP', numberOf(e.target.value)))}
                                    className="w-24 px-2 py-1 rounded-lg text-xs font-mono font-semibold border border-slate-200 dark:border-[#27272a] bg-white dark:bg-[#18181b]"
                                  />
                                )}
                                <span className="text-[10px] text-slate-400 font-mono">
                                  {tariffCurrencyMode === 'USD'
                                    ? `(≈ RD$ ${(tariff.baseEnergyRateDOP || currentUSD * 60.0).toFixed(2)})`
                                    : `(≈ $${currentUSD.toFixed(3)} USD)`}
                                </span>
                              </div>
                              {tariff.blocks && tariff.blocks.length > 0 && (
                                <span className="text-[10px] text-amber-600 dark:text-amber-400">
                                  Bloques SIE: 0-200: {tariff.blocks[0]?.rateDOP} | 201-300: {tariff.blocks[1]?.rateDOP} | 301-700: {tariff.blocks[2]?.rateDOP}
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="p-3">
                            <div className="flex items-center gap-1.5">
                              <span className="text-[11px] text-slate-400 font-mono font-bold">
                                {tariffCurrencyMode === 'USD' ? '$' : 'RD$'}
                              </span>
                              {tariffCurrencyMode === 'USD' ? (
                                <input
                                  type="number"
                                  step={0.1}
                                  value={currentFixedUSD}
                                  onChange={(e) => updateDistributorTariff(prefDistributorTab, tariff.code, fixedPatch('USD', numberOf(e.target.value)))}
                                  className="w-20 px-2 py-1 rounded-lg text-xs font-mono font-semibold border border-slate-200 dark:border-[#27272a] bg-white dark:bg-[#18181b]"
                                />
                              ) : (
                                <input
                                  type="number"
                                  step={1}
                                  value={tariff.fixedChargeDOP || 0}
                                  onChange={(e) => updateDistributorTariff(prefDistributorTab, tariff.code, fixedPatch('DOP', numberOf(e.target.value)))}
                                  className="w-20 px-2 py-1 rounded-lg text-xs font-mono font-semibold border border-slate-200 dark:border-[#27272a] bg-white dark:bg-[#18181b]"
                                />
                              )}
                              <span className="text-[10px] text-slate-400 font-mono">
                                {tariffCurrencyMode === 'USD'
                                  ? `(≈ RD$ ${(tariff.fixedChargeDOP || currentFixedUSD * 60.0).toFixed(0)})`
                                  : `(≈ $${currentFixedUSD.toFixed(2)})`}
                              </span>
                            </div>
                          </td>
                          <td className="p-3">
                            <div className="flex items-center gap-1.5">
                              <span className="text-[11px] text-slate-400 font-mono font-bold">
                                {tariffCurrencyMode === 'USD' ? '$' : 'RD$'}
                              </span>
                              {tariffCurrencyMode === 'USD' ? (
                                <input
                                  type="number"
                                  step={0.5}
                                  placeholder="0"
                                  value={currentDemandUSD}
                                  onChange={(e) => updateDistributorTariff(prefDistributorTab, tariff.code, demandPatch('USD', numberOf(e.target.value)))}
                                  className="w-22 px-2 py-1 rounded-lg text-xs font-mono font-semibold border border-slate-200 dark:border-[#27272a] bg-white dark:bg-[#18181b]"
                                />
                              ) : (
                                <input
                                  type="number"
                                  step={10}
                                  placeholder="0"
                                  value={tariff.demandChargePerKWDOP || 0}
                                  onChange={(e) => updateDistributorTariff(prefDistributorTab, tariff.code, demandPatch('DOP', numberOf(e.target.value)))}
                                  className="w-22 px-2 py-1 rounded-lg text-xs font-mono font-semibold border border-slate-200 dark:border-[#27272a] bg-white dark:bg-[#18181b]"
                                />
                              )}
                              <span className="text-[10px] text-slate-400 font-mono">
                                {tariffCurrencyMode === 'USD'
                                  ? (currentDemandUSD > 0 ? `(≈ RD$ ${(tariff.demandChargePerKWDOP || currentDemandUSD * 60.0).toFixed(0)})` : '')
                                  : ((tariff.demandChargePerKWDOP || 0) > 0 ? `(≈ $${currentDemandUSD.toFixed(2)})` : '')}
                              </span>
                            </div>
                          </td>
                          <td className="p-3">
                            <input
                              type="number"
                              min={0}
                              max={100}
                              value={tariff.netMeteringRetentionPct ?? DEFAULT_GRID_EXPORT_FEE_PCT}
                              onChange={(e) =>
                                updateDistributorTariff(prefDistributorTab, tariff.code, {
                                  netMeteringRetentionPct: parseFloat(e.target.value) || DEFAULT_GRID_EXPORT_FEE_PCT,
                                })
                              }
                              className="w-16 px-2 py-1 rounded-lg text-xs font-mono border border-slate-200 dark:border-[#27272a] bg-white dark:bg-[#18181b]"
                            />
                          </td>
                        </tr>
                      );
                    })}
                </tbody>
              </table>
            </div>
          )}

        </div>
      )}
    </div>
  );
};
