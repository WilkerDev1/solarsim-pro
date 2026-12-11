import React from 'react';
import { ProjectSimulation, FinancialSummaryResult, SystemSpecs } from '../../../types';
import {
  marginPctFromMultiplier,
  multiplierFromMarginInput,
  multiplierFromQuickMargin,
  suggestedWattPrice,
  wattPricePatch,
  wholeMarginPctFromMultiplier,
} from '../params/logic/pricingSync';
import { resolveAssumptions } from '../../../../shared/assumptions';
import { proposalCompleteness } from '../../../domain/proposalCompleteness';
import { ChipGroup, CommitNumberField, ParamRow, ToggleGroup } from '../params/ui';
import { DirectPrice } from '../params/sections/pricing/DirectPrice';
import { NumberField } from '../params/sections/pricing/NumberField';

interface PricingParamsSectionProps {
  project: ProjectSimulation;
  summary: FinancialSummaryResult;
  updateSpecs: (specs: Partial<SystemSpecs>) => void;
}

const MARGIN_OPTIONS = [10, 15, 20, 25, 30, 35].map((pct) => ({ value: pct, label: String(pct) }));
const MODE_OPTIONS = [
  { value: 'cost_matrix' as const, label: 'Desglosado' },
  { value: 'direct_watt' as const, label: 'Directo $/W' },
];

/**
 * «Margen y mano de obra»: fijación de precio, tasa, mano de obra por kWp y margen. Los precios por equipo viven en la tarjeta
 * de cada equipo («Equipos y precios»); las cifras resultantes (costo, venta, total) se ven en el visor, no en el dock.
 */
export const PricingParamsSection: React.FC<PricingParamsSectionProps> = ({ project, summary, updateSpecs }) => {
  const specs = project.specs;
  const isDirect = specs.pricingMode === 'direct_watt';
  // F2b (ADR 0009): incompleta => las cifras calculadas del modo Directo son «—» (serían rellenos del motor).
  const completeness = proposalCompleteness(project);
  const matrix = summary?.costMatrix;
  // Tasa, margen y mano de obra mostrados = los que usa la matriz de costos (supuestos efectivos del proyecto completo).
  const assumptions = resolveAssumptions(project);
  const multiplier = assumptions.saleMarginMultiplier;

  const setMode = (mode: 'cost_matrix' | 'direct_watt') => {
    if (mode === 'cost_matrix') {
      updateSpecs({ pricingMode: 'cost_matrix' });
      return;
    }
    const autoWp = suggestedWattPrice(matrix?.salePricePerWattUSD, specs, project.financials?.pricePerWattUSD);
    updateSpecs({ pricingMode: 'direct_watt', ...wattPricePatch(autoWp) });
  };

  return (
    <div className="flex flex-col gap-2.5">
      <ParamRow label="Fijación de precio" labelId="pd-pricing-mode">
        <ToggleGroup ariaLabel="Fijación de precio" options={MODE_OPTIONS} value={isDirect ? 'direct_watt' : 'cost_matrix'} onChange={setMode} />
      </ParamRow>

      {isDirect ? (
        <DirectPrice specs={specs} summary={summary} financialsPricePerWattUSD={project.financials?.pricePerWattUSD} updateSpecs={updateSpecs} completeness={completeness} />
      ) : (
        <>
          <ParamRow label="Tasa DOP/USD" htmlFor="pd-dop-rate">
            <CommitNumberField
              id="pd-dop-rate"
              prefix="RD$"
              step="0.5"
              min={0.01}
              belowMin="revert"
              value={assumptions.dopExchangeRate}
              onCommit={(rate) => updateSpecs({ dopExchangeRate: rate })}
            />
          </ParamRow>
          <ParamRow label="Mano de obra y mat." htmlFor="pd-cost-installation">
            <NumberField
              id="pd-cost-installation"
              step="any"
              prefix="$"
              suffix="/kWp"
              value={assumptions.installationUsdPerKwp}
              onValue={(value) => updateSpecs({ installationUnitPriceUSD: value })}
            />
          </ParamRow>
          <ParamRow label="Margen de ganancia" htmlFor="pd-margin">
            <NumberField
              id="pd-margin"
              step="0.5"
              min="0"
              max="500"
              placeholder="25"
              suffix={`% · ${multiplier.toFixed(2)}×`}
              value={marginPctFromMultiplier(specs.saleMarginMultiplier)}
              onValue={(pct) => updateSpecs({ saleMarginMultiplier: multiplierFromMarginInput(pct) })}
            />
          </ParamRow>
          <ChipGroup
            ariaLabel="Márgenes sugeridos"
            options={MARGIN_OPTIONS}
            value={wholeMarginPctFromMultiplier(specs.saleMarginMultiplier)}
            onChange={(pct) => updateSpecs({ saleMarginMultiplier: multiplierFromQuickMargin(pct) })}
          />
        </>
      )}
    </div>
  );
};
