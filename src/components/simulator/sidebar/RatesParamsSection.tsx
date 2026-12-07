import React, { useMemo } from 'react';
import { engineResults } from '../../../domain/proposalSnapshot';
import { useEnergyCalculationMode, useNetMeteringRegimeSelector } from '../../../features/application/useApplicationFeatures';
import { useSimulationStore } from '../../../store/useSimulationStore';
import type { ProjectSimulation, SystemSpecs, UtilityRates } from '../../../types';
import { RatesFields } from '../params/sections/rates/RatesFields';

interface RatesParamsSectionProps {
  project: ProjectSimulation;
  /** El dock ya no pinta según el tema: los tokens pd-* cambian solos. Se acepta para no romper al contenedor. */
  updateRates: (rates: Partial<UtilityRates>) => void;
  updateSpecs?: (specs: Partial<SystemSpecs>) => void;
  /** Distribuidora o tarifa con su perfil de carga en un solo lote; sin él, dos escrituras (tarifas y specs). */
  updateRatesAndSpecs?: (rates: Partial<UtilityRates>, specs?: Partial<SystemSpecs> | null) => void;
}

/** Cuerpo de «Tarifas y distribuidora»: conecta el store con `RatesFields`. */
export const RatesParamsSection: React.FC<RatesParamsSectionProps> = ({ project, updateRates, updateSpecs, updateRatesAndSpecs }) => {
  const calculationMode = useEnergyCalculationMode();
  const projectionEnabled = calculationMode === 'self_consumption';
  const tariffMatrix = useSimulationStore(state => state.tariffMatrix);
  // Política de la organización (o local sin sesión): visible por defecto.
  const showRegimeSelector = useNetMeteringRegimeSelector();
  const realCoveragePct = useMemo(() => {
    const results = engineResults(project, calculationMode);
    return results.complete ? results.metrics.energyCoveragePct : undefined;
  }, [project, calculationMode]);
  return (
    <RatesFields
      project={project}
      tariffMatrix={tariffMatrix}
      projectionEnabled={projectionEnabled}
      updateRates={updateRates}
      updateSpecs={updateSpecs}
      updateRatesAndSpecs={updateRatesAndSpecs}
      showRegimeSelector={showRegimeSelector}
      realCoveragePct={realCoveragePct}
    />
  );
};
