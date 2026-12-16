import React, { useState } from 'react';
import { SettingsCard } from '../../common/uiPrimitives';
import { useSimulationStore } from '../../../store/useSimulationStore';
import type { DefaultSimulationSettings } from '../../../store/types';
import { useShallow } from 'zustand/react/shallow';
import { Coins, Zap, User, Sun, DollarSign, Landmark, ChevronDown, ChevronUp } from 'lucide-react';
import { RD_PROVINCES } from '../../../data/rdProvinces';
import { UtilityDistributor, getDistributorTariffOptions } from '../../../types/tariffs';
import { AITariffResolutionModal } from './AITariffResolutionModal';
import { TariffPreferencesPanel } from './TariffPreferencesPanel';
import { DEFAULT_PRICE_PER_WATT_USD } from '../../../../shared/projectDefaults';
import { DEFAULT_ANNUAL_DEGRADATION_PCT, DEFAULT_ENERGY_INFLATION_PCT, DEFAULT_PROJECT_LIFESPAN_YEARS, DEFAULT_QUOTE_VALIDITY_DAYS, DEFAULT_SYSTEM_LOSSES_PCT, DEFAULT_TARGET_COVERAGE_PCT } from '../../../../shared/assumptions';
import { DEFAULT_TARGET_MARGIN_PCT, PREVIOUS_DEFAULT_TARGET_MARGIN_PCT } from '../../../store/defaultSimulationSettings';
import { InfoTip } from '../../simulator/params/ui';
import { targetMarginDraftValue, targetMarginOnBlur } from '../../../utils/saleMargin';

type KeysOf<T> = { [K in keyof DefaultSimulationSettings]-?: DefaultSimulationSettings[K] extends T ? K : never }[keyof DefaultSimulationSettings];
type Category = 'cat1' | 'cat2' | 'cat3' | 'cat4' | 'cat5';
const CATEGORIES: Category[] = ['cat1', 'cat2', 'cat3', 'cat4', 'cat5'];
const allCategories = (open: boolean) => Object.fromEntries(CATEGORIES.map((cat) => [cat, open])) as Record<Category, boolean>;

const INPUT = 'w-full px-3.5 py-2 rounded-xl text-sm border border-slate-200 dark:border-[#27272a] bg-white dark:bg-[#121214] text-slate-800 dark:text-zinc-200';
const LABEL = 'text-xs font-semibold text-slate-700 dark:text-zinc-300';
const CHECKBOX = 'w-4 h-4 text-emerald-600 rounded border-slate-300 focus:ring-emerald-500 cursor-pointer';
const ICON_TILE = 'w-8 h-8 rounded-lg flex items-center justify-center';
const EMERALD_TILE = `${ICON_TILE} bg-emerald-50 text-emerald-600 dark:bg-emerald-950/40 dark:text-emerald-400`;
const AMBER_TILE = `${ICON_TILE} bg-amber-50 text-amber-600 dark:bg-amber-950/40 dark:text-amber-400`;

/** Campo con etiqueta; `card` usa el margen de las tarjetas resumen. */
const Field: React.FC<{ label: React.ReactNode; card?: boolean; hint?: string; children: React.ReactNode }> = ({ label, card, hint, children }) => (
  <div>
    <label className={`block ${LABEL} ${card ? 'mb-1.5' : 'mb-1'}`}>{label}</label>
    {children}
    {hint && <span className="text-[10px] text-slate-400 mt-1 block">{hint}</span>}
  </div>
);

const SummaryCard: React.FC<{ tile: string; icon: React.ReactNode; title: string; subtitle: string; children: React.ReactNode }> = ({ tile, icon, title, subtitle, children }) => (
  <SettingsCard className="p-6 flex flex-col gap-5">
    <div className="flex items-center gap-2.5 pb-3 border-b border-slate-100 dark:border-[#27272a]">
      <div className={tile}>{icon}</div>
      <div>
        <h4 className="text-sm font-bold text-slate-900 dark:text-white">{title}</h4>
        <p data-settings-subtitle="" className="text-[11px] text-slate-500 dark:text-zinc-400">{subtitle}</p>
      </div>
    </div>
    <div className="flex flex-col gap-4">{children}</div>
  </SettingsCard>
);

/** Categoría plegable. `title` llega como JSX para que el título quede escrito en la sección (lo lee `testParameterDockCleanup`). */
const Accordion: React.FC<{ open: boolean; onToggle: () => void; icon: React.ReactNode; title: React.ReactNode; subtitle: string; children: React.ReactNode }> = ({ open, onToggle, icon, title, subtitle, children }) => (
  <div className="border border-slate-200/80 dark:border-[#27272a] rounded-2xl bg-white dark:bg-[#18181b] overflow-hidden shadow-2xs">
    <button onClick={onToggle} aria-expanded={open} className="w-full p-4 flex items-center justify-between hover:bg-slate-50/80 dark:hover:bg-[#222226] transition-colors cursor-pointer text-left">
      <div className="flex items-center gap-3">
        <div className={EMERALD_TILE}>{icon}</div>
        <div>
          <span className="text-sm font-bold text-slate-900 dark:text-white">{title}</span>
          <span data-settings-subtitle="" className="block text-[11px] text-slate-400 dark:text-zinc-500">{subtitle}</span>
        </div>
      </div>
      {open ? <ChevronUp className="w-4 h-4 text-slate-400" /> : <ChevronDown className="w-4 h-4 text-slate-400" />}
    </button>
    {open && <div className="p-5 pt-1 border-t border-slate-100 dark:border-[#27272a] grid grid-cols-1 md:grid-cols-2 gap-4">{children}</div>}
  </div>
);

export const SimulationPreferencesSection: React.FC = () => {
  const { defs, update, equipmentCatalog } = useSimulationStore(useShallow((s) => ({ defs: s.defaultSimulationSettings, update: s.updateDefaultSimulationSettings, equipmentCatalog: s.equipmentCatalog })));
  // «Margen Bruto Objetivo»: borrador de texto mientras se edita (puede quedar vacío); al salir, vacío ⇒ el de fábrica.
  const [marginDraft, setMarginDraft] = useState<string | null>(null);
  const [isAITariffModalOpen, setIsAITariffModalOpen] = useState(false);
  // «Tarifas» (aterrizaje de una cuenta de catálogo, ADR 0016) abre esta sección con el pliego desplegado.
  const [open, setOpen] = useState(() => ({ ...allCategories(false), cat2: useSimulationStore.getState().settingsActiveTab === 'tariffs' }));
  const toggle = (cat: Category) => setOpen((prev) => ({ ...prev, [cat]: !prev[cat] }));
  const allExpanded = CATEGORIES.every((cat) => open[cat]);
  const panelOptions = equipmentCatalog.filter((e) => e.type === 'panel');

  /** Campo numérico de un ajuste: vacío o no numérico vuelve a `fallback`. */
  const numberField = (label: string, key: KeysOf<number>, fallback: number, opts: { min?: number; max?: number; step?: number; int?: boolean; card?: boolean; hint?: string } = {}) => (
    <Field label={label} card={opts.card} hint={opts.hint}>
      <input type="number" min={opts.min} max={opts.max} step={opts.step} value={defs[key]} className={INPUT}
        onChange={(e) => update({ [key]: (opts.int ? parseInt(e.target.value) : parseFloat(e.target.value)) || fallback } as Partial<DefaultSimulationSettings>)} />
    </Field>
  );
  /** Interruptor de un ajuste; `boxed` es la variante con borde de las categorías. */
  const switchRow = (label: string, key: KeysOf<boolean>, boxed = false) => (
    <label className={`flex items-center justify-between rounded-xl hover:bg-slate-50 dark:hover:bg-[#222226] cursor-pointer ${boxed ? 'p-2.5 border border-slate-200/60 dark:border-[#27272a]' : 'p-2'}`}>
      <span className={boxed ? LABEL : 'text-xs text-slate-700 dark:text-zinc-300'}>{label}</span>
      <input type="checkbox" checked={defs[key]} onChange={(e) => update({ [key]: e.target.checked } as Partial<DefaultSimulationSettings>)} className={CHECKBOX} />
    </label>
  );

  return (
    <section id="sec-preferencias" className="flex flex-col gap-6 scroll-mt-6">
      <div data-settings-section-head="">
        <h3 className="text-xl font-bold tracking-tight text-slate-900 dark:text-white">Preferencias de Simulación</h3>
        <p className="text-xs text-slate-500 dark:text-zinc-400 mt-0.5">Configura los valores por defecto para nuevos proyectos solares.</p>
      </div>

      {/* Tarjetas resumen */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <SummaryCard tile={EMERALD_TILE} icon={<Coins className="w-4 h-4" />} title="Finanzas & Impuestos" subtitle="Valores fiscales e incentivos Ley 57-07.">
          <Field card label="Moneda Principal">
            <select value={defs.currency} onChange={(e) => update({ currency: e.target.value as 'USD' | 'DOP' })} className={`${INPUT} focus:outline-hidden`}>
              <option value="USD">USD ($) — Dólares Estadounidenses</option>
              <option value="DOP">DOP (RD$) — Pesos Dominicanos</option>
            </select>
          </Field>
          <div data-settings-pair="" className="grid grid-cols-2 gap-3">
            {numberField('Tasa de Impuesto (ITBIS) %', 'taxRatePct', 0, { min: 0, max: 100, card: true })}
            {numberField('Tasa Descuento (VAN) %', 'discountRatePct', 0, { min: 0, max: 100, card: true })}
          </div>
          <div className="pt-2 flex flex-col gap-2.5">
            {switchRow('Exoneración 100% ITBIS (Ley 57-07)', 'applyITBISExemption')}
            {switchRow('Crédito Fiscal 40% ISR (Ley 57-07)', 'applyLey5707')}
          </div>
        </SummaryCard>

        <SummaryCard tile={AMBER_TILE} icon={<Zap className="w-4 h-4" />} title="Parámetros Técnicos" subtitle="Valores de generación y dimensionamiento.">
          <div>
            <div className="flex justify-between items-center mb-1.5">
              <label className={LABEL}>Cobertura Objetivo (%)</label>
              <span className="text-xs font-bold text-emerald-700 dark:text-emerald-400 font-mono">{defs.defaultTargetCoveragePct}%</span>
            </div>
            <input type="range" min={50} max={150} value={defs.defaultTargetCoveragePct} className="w-full accent-emerald-600 cursor-pointer h-2 bg-slate-200 dark:bg-[#27272a] rounded-lg"
              onChange={(e) => update({ defaultTargetCoveragePct: parseInt(e.target.value) || DEFAULT_TARGET_COVERAGE_PCT })} />
          </div>
          <div data-settings-pair="" className="grid grid-cols-2 gap-3">
            {numberField('Potencia Panel (W)', 'defaultPanelPowerW', 620, { min: 300, max: 900, int: true, card: true })}
            {numberField('Pérdidas Sistema %', 'defaultSystemLosses', DEFAULT_SYSTEM_LOSSES_PCT, { min: 5, max: 50, step: 0.5, card: true })}
          </div>
          <div data-settings-pair="" className="grid grid-cols-2 gap-3">
            {numberField('Degradación Anual %', 'defaultAnnualDegradation', DEFAULT_ANNUAL_DEGRADATION_PCT, { min: 0.1, max: 5, step: 0.05, card: true })}
            {numberField('Vida Útil (Años)', 'lifespanYears', DEFAULT_PROJECT_LIFESPAN_YEARS, { min: 10, max: 40, step: 1, int: true, card: true })}
          </div>
        </SummaryCard>
      </div>

      {/* Categorías completas de configuración */}
      <div className="flex flex-col gap-3 pt-2">
        <div className="flex items-center justify-between">
          <h4 className="text-sm font-bold text-slate-800 dark:text-zinc-200">Categorías de Configuración</h4>
          <button onClick={() => setOpen(allCategories(!allExpanded))} data-settings-touch="" className="text-xs font-bold text-emerald-600 dark:text-emerald-400 hover:underline cursor-pointer">
            {allExpanded ? 'Colapsar todo' : 'Expandir todo'}
          </button>
        </div>

        <Accordion open={open.cat1} onToggle={() => toggle('cat1')} icon={<User className="w-4 h-4" />} subtitle="Provincia, distribuidora y validez de cotización" title={<>Proyecto y cliente</>}>
          <Field label="Provincia Predeterminada (HSP Solar)">
            <select value={defs.defaultProvince} onChange={(e) => update({ defaultProvince: e.target.value })} className={INPUT}>
              {RD_PROVINCES.map((p) => <option key={p.name} value={p.name}>{p.name} ({p.avgHSP} HSP)</option>)}
            </select>
          </Field>
          <Field label="Distribuidora Eléctrica por Defecto">
            <select value={defs.defaultDistributor} className={INPUT} onChange={(e) => {
                const distributor = e.target.value as UtilityDistributor;
                update({ defaultDistributor: distributor, defaultTariffCode: distributor === 'CEPM' ? 'RBT-1' : 'BTS2' });
              }}>
              <option value="EDEESTE">EDEESTE (Empresa Distribuidora de Electricidad del Este)</option>
              <option value="EDESUR">EDESUR (Empresa Distribuidora de Electricidad del Sur)</option>
              <option value="EDENORTE">EDENORTE (Empresa Distribuidora de Electricidad del Norte)</option>
              <option value="CEPM">CEPM (Consorcio Energético Punta Cana - Macao)</option>
            </select>
          </Field>
          <Field label={<>Tarifa Eléctrica Predeterminada ({defs.defaultDistributor})</>}>
            <select value={defs.defaultTariffCode} onChange={(e) => update({ defaultTariffCode: e.target.value })} className={INPUT}>
              {getDistributorTariffOptions(defs.defaultDistributor).map((opt) => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
            </select>
          </Field>
          {numberField('Validez de Oferta / Cotización (Días)', 'defaultQuoteValidityDays', DEFAULT_QUOTE_VALIDITY_DAYS, { min: 1, max: 60, step: 1, int: true })}
        </Accordion>

        <TariffPreferencesPanel isOpen={open.cat2} onToggle={() => toggle('cat2')} onOpenAIScanner={() => setIsAITariffModalOpen(true)} />

        <Accordion open={open.cat3} onToggle={() => toggle('cat3')} icon={<Sun className="w-4 h-4" />} subtitle="Paneles solares, inversores, almacenamiento BESS y pérdidas" title={<>Equipamiento</>}>
          <Field label="Modelo de Panel Predeterminado">
            <select value={defs.defaultPanelModel} className={INPUT}
              onChange={(e) => update({ defaultPanelModel: e.target.value, defaultPanelPowerW: panelOptions.find((p) => p.displayName === e.target.value)?.powerW || defs.defaultPanelPowerW })}>
              {panelOptions.map((p) => <option key={p.id} value={p.displayName}>{p.displayName}</option>)}
            </select>
          </Field>
          {numberField('Inversor Predeterminado (kW AC)', 'defaultInverterPowerKW', 8.0, { step: 0.5 })}
          <div className="flex flex-col gap-3">
            {switchRow('Auto-calcular Paneles al Crear', 'defaultAutoCalculatePanels', true)}
            {switchRow('Incluir Batería BESS por Defecto', 'defaultHasBattery', true)}
          </div>
          {defs.defaultHasBattery && (
            <div data-settings-pair="" className="grid grid-cols-2 gap-3">
              {numberField('Capacidad Batería (kWh)', 'defaultBatteryCapacityKWh', 16.08, { step: 0.1 })}
              {numberField('Descarga (DoD %)', 'defaultBatteryDOD', 90, { min: 50, max: 100, int: true })}
            </div>
          )}
        </Accordion>

        <Accordion open={open.cat4} onToggle={() => toggle('cat4')} icon={<DollarSign className="w-4 h-4" />} subtitle="Precio directo $/Wp, márgenes brutos y compensación" title={<>Costos y margen</>}>
          <Field label="Modo de Cotización Predeterminado">
            <select value={defs.defaultPricingMode} onChange={(e) => update({ defaultPricingMode: e.target.value as 'direct' | 'matrix', pricingModeChosenByUser: true })} className={INPUT}>
              <option value="matrix">Matriz de costos con precios del catálogo (recomendado)</option>
              <option value="direct">Precio directo ($/Wp llave en mano)</option>
            </select>
          </Field>
          {numberField('Precio Directo Base (USD $/Wp)', 'defaultDirectPriceUSDPerWp', DEFAULT_PRICE_PER_WATT_USD, { step: 0.05 })}
          <div>
            <label className={`flex items-center gap-1 ${LABEL} mb-1`}>
              Margen Bruto Objetivo (%)
              <InfoTip label="Sobre el margen objetivo" text={`Factor de venta con que nace toda propuesta nueva, desde «Nueva simulación», el asistente o un agente. El valor de fábrica es ${DEFAULT_TARGET_MARGIN_PCT} % (factor ${(1 + DEFAULT_TARGET_MARGIN_PCT / 100).toFixed(2).replace('.', ',')}). Si esta instalación ya tenía ajustes guardados, conserva el valor que tenía, aunque nunca lo cambiaras (${PREVIOUS_DEFAULT_TARGET_MARGIN_PCT} %, el de fábrica anterior): escribe ${DEFAULT_TARGET_MARGIN_PCT} para usar el nuevo. Las propuestas ya creadas no cambian.`} />
            </label>
            <input type="number" min={0} max={100} value={marginDraft ?? defs.defaultTargetMarginPct} className={INPUT} onChange={(e) => {
                // Borrador: se puede vaciar para teclear desde cero; solo un número válido se escribe.
                setMarginDraft(e.target.value);
                const typed = targetMarginDraftValue(e.target.value);
                if (typed !== null) update({ defaultTargetMarginPct: typed });
              }} onBlur={() => {
                if (marginDraft === null) return;
                update({ defaultTargetMarginPct: targetMarginOnBlur(marginDraft) });
                setMarginDraft(null);
              }} />
          </div>
          <Field label="Destino de Excedentes de Energía">
            <select value={defs.defaultExcessEnergyDestiny} onChange={(e) => update({ defaultExcessEnergyDestiny: e.target.value as DefaultSimulationSettings['defaultExcessEnergyDestiny'] })} className={INPUT}>
              <option value="net_metering">Medición Neta (Compensación en Factura Eléctrica)</option>
              <option value="direct_sale">Venta Directa de Energía a Distribuidora</option>
            </select>
          </Field>
        </Accordion>

        <Accordion open={open.cat5} onToggle={() => toggle('cat5')} icon={<Landmark className="w-4 h-4" />} subtitle="Ley 57-07, amortización fiscal, escalación de tarifa y vida útil" title={<>Finanzas</>}>
          {numberField('Amortización Fiscal Ley 57-07 (Años)', 'ley5707AmortizationYears', 3, { min: 1, max: 5, int: true, hint: 'Estándar oficial: 3 años (13.33% anual sobre ISR).' })}
          {numberField('Escalación Anual Tarifa Eléctrica (%)', 'annualEnergyTariffEscalationPct', DEFAULT_ENERGY_INFLATION_PCT, { step: 0.1, hint: 'Incremento promedio de inflación energética.' })}
        </Accordion>
      </div>

      <AITariffResolutionModal isOpen={isAITariffModalOpen} onClose={() => setIsAITariffModalOpen(false)} />
    </section>
  );
};
