import React from 'react';
import type { ProjectSimulation, UtilityRates } from '../../../../../types';
import {
  ESTIMATED_ANNUAL_CREDIT_SETTLEMENT,
  MAX_SETTLEMENT_DOP_PER_KWH,
  resolveAnnualCreditSettlementDOPPerKWh,
  resolveFixedChargeTierBasis,
  type FixedChargeTierBasis,
} from '../../../../../../shared/tariffBilling';
import { CommitNumberField, FieldMenu, InfoTip, ParamRow, ToggleGroup } from '../../ui';
import {
  UNVERIFIED_ESTIMATE_LABEL,
  fixedChargeTierBasisOptions,
  settlementPriceOptions,
  describeValuationMethod,
  unverifiedAssumptions,
} from './tariffPresentation';

export interface TariffValuationPanelProps {
  project: ProjectSimulation;
  updateRates: (rates: Partial<UtilityRates>) => void;
}

/**
 * Cómo se valora la energía evitada (bloques o precio escalar), la liquidación anual y el rango del cargo fijo editables y los
 * supuestos tarifarios que ninguna factura confirmó. La factura mensual estimada (`buildBillBreakdown`) ya no se muestra en el
 * dock: es una vista previa del visor.
 */
export const TariffValuationPanel: React.FC<TariffValuationPanelProps> = ({ project, updateRates }) => {
  const { rates } = project;
  const method = describeValuationMethod(rates);
  const assumptions = unverifiedAssumptions(rates);
  const settlement = assumptions.find((item) => item.id === 'annual_settlement_price');
  const tierBasis = assumptions.find((item) => item.id === 'fixed_charge_tier_basis');
  const assumptionsTip = [
    `${UNVERIFIED_ESTIMATE_LABEL}:`,
    ...assumptions.map((item) => `• ${item.title}: ${item.valueText}. ${item.note}`),
  ].join('\n');
  const settlementValue = resolveAnnualCreditSettlementDOPPerKWh(rates);
  const settlementOptions = settlementPriceOptions(settlementValue);
  const basis = resolveFixedChargeTierBasis(rates);
  const tierBasisOptions = fixedChargeTierBasisOptions();
  const estimateTip = `Estimado: ${ESTIMATED_ANNUAL_CREDIT_SETTLEMENT.source}`;

  return (
    <div className="space-y-2" data-tariff-valuation={method.method}>
      <p role="note" className="m-0 flex items-center gap-1 text-xs text-pd-muted">
        <span className="font-semibold text-pd-strong">{method.label}</span>
        <InfoTip text={method.detail} />
      </p>

      {settlement && (
        <ParamRow label="Liquidación anual" htmlFor="pd-rates-settlement">
          <CommitNumberField
            id="pd-rates-settlement"
            step="0.01"
            prefix="RD$"
            suffix="/kWh"
            min={0}
            max={MAX_SETTLEMENT_DOP_PER_KWH}
            value={settlementValue}
            onCommit={(price) => updateRates({ annualCreditSettlementDOPPerKWh: price })}
            right={(
              <>
                <FieldMenu
                  ariaLabel={`Opciones de la liquidación anual: ${settlementOptions.find((option) => option.checked)?.label ?? 'precio tecleado'}`}
                  items={settlementOptions.map((option) => ({
                    label: option.label,
                    hint: option.hint,
                    checked: option.checked,
                    onSelect: () => updateRates(option.patch),
                  }))}
                />
                <InfoTip text={`${settlement.note}\n${estimateTip}`} />
              </>
            )}
          />
        </ParamRow>
      )}

      {tierBasis && (
        <ParamRow label="Rango cargo fijo" labelId="pd-rates-fixed-tier" hint={<InfoTip label="Más información: Rango cargo fijo" text={tierBasis.note} />}>
          <div data-fixed-charge-tier-basis={basis}>
            <ToggleGroup<FixedChargeTierBasis>
              ariaLabel="Qué consumo elige el rango del cargo fijo"
              compact
              value={basis}
              options={tierBasisOptions}
              onChange={(value) => updateRates(tierBasisOptions.find((option) => option.value === value)?.patch ?? {})}
            />
          </div>
        </ParamRow>
      )}

      {assumptions.length > 0 && (
        <p data-tariff-unverified className="m-0 flex items-center gap-1 text-[11px] text-pd-muted">
          <span>Supuestos estimados, no verificados con facturas</span>
          <InfoTip text={assumptionsTip} />
        </p>
      )}
    </div>
  );
};
