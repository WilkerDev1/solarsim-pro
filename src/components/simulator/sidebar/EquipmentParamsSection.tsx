import React from 'react';
import { ProjectSimulation, SystemSpecs } from '../../../types';
import { useSimulationStore } from '../../../store/useSimulationStore';
import { storeGenericPriceFor } from '../params/logic/storeGenericPrice';
import { useShallow } from 'zustand/react/shallow';
import { resolveAssumption, resolveAssumptions } from '../../../../shared/assumptions';
import { resolveSystemLossesPct } from '../params/logic/dockDefaults';
import { BatteryEquipmentSection } from './BatteryEquipmentSection';
import { Field, ParamRow, ToggleGroup } from '../params/ui';
import { AdvancedDisclosure } from '../params/sections/equipment/AdvancedDisclosure';
import { EquipmentGroupList } from '../params/sections/equipment/EquipmentGroupList';
import { BestSupplierRow, buildGroupPrices, mainCatalogEquipment, type GroupPricingOptions } from '../params/sections/pricing/groupPricing';
import { useProposalPriceCommit } from '../params/sections/pricing/useProposalPriceCommit';

interface EquipmentParamsSectionProps {
  project: ProjectSimulation;
  updateSpecs: (specs: Partial<SystemSpecs>) => void;
}

const MODES = [
  { value: 'catalog' as const, label: 'Catálogo' },
  { value: 'manual' as const, label: 'Manual' },
];

/**
 * «Equipos y precios»: modo, pérdidas, los grupos de paneles, inversores y baterías y, en cada tarjeta, su precio unitario,
 * su proveedor y el enlace a las ofertas. Con precio Directo ($/W) los precios por equipo no aplican y no se muestran.
 */
export const EquipmentParamsSection: React.FC<EquipmentParamsSectionProps> = ({ project, updateSpecs }) => {
  const { equipmentCatalog, openAIDatasheetModal, openSupplierPriceModal } = useSimulationStore(
    useShallow((s) => ({ equipmentCatalog: s.equipmentCatalog, openAIDatasheetModal: s.openAIDatasheetModal, openSupplierPriceModal: s.openSupplierPriceModal })),
  );
  const specs = project.specs;
  const isDetailed = !!specs.isDetailed;
  const mode = isDetailed ? 'manual' : 'catalog';
  // Precio genérico (ADR 0006): etiqueta, registro al confirmar un precio a mano y pregunta (solo con sesión). Un solo estado
  // para los tres tipos: la pregunta va atada a su tipo y su índice.
  const genericPricing = useProposalPriceCommit(project.id);
  const showPrices = specs.pricingMode !== 'direct_watt';
  const pricing: GroupPricingOptions = { specs, equipmentCatalog, openSupplierPriceModal, updateSpecs, ...genericPricing };
  const pricesOf = (kind: 'panel' | 'inverter' | 'battery') => (showPrices ? buildGroupPrices(kind, pricing) : undefined);

  const losses = resolveSystemLossesPct(specs);
  const autoInfo = `Calcula los paneles para cubrir el ${resolveAssumptions(project).targetCoveragePct}% del consumo, con ${losses}% de pérdidas.`;
  const common = { mode, specs, catalog: equipmentCatalog, updateSpecs, onOpenScanner: openAIDatasheetModal, genericPriceFor: storeGenericPriceFor } as const;

  return (
    <div className="flex flex-col gap-2.5">
      <ParamRow label="Modo" labelId="dock-equipment-mode">
        <ToggleGroup options={MODES} value={mode} onChange={(value) => updateSpecs({ isDetailed: value === 'manual' })} ariaLabel="Modo de equipamiento" />
      </ParamRow>
      <ParamRow label="Pérdidas del sistema" htmlFor="dock-equipment-losses">
        <Field
          id="dock-equipment-losses"
          type="number"
          mono
          min={0}
          max={50}
          step={0.5}
          suffix="%"
          value={losses}
          onChange={(value) => updateSpecs({ systemLosses: parseFloat(value) || 0 })}
        />
      </ParamRow>
      {showPrices && <BestSupplierRow specs={specs} selected={mainCatalogEquipment(specs, equipmentCatalog)} updateSpecs={updateSpecs} />}

      <EquipmentGroupList
        kind="panel"
        {...common}
        prices={pricesOf('panel')}
        autoCalculate={{
          checked: !!specs.autoCalculatePanels,
          onChange: (checked) => updateSpecs({ autoCalculatePanels: checked }),
          info: autoInfo,
        }}
      >
        {isDetailed && (
          <AdvancedDisclosure>
            <ParamRow label="Eficiencia del panel" htmlFor="dock-panel-efficiency">
              <Field
                id="dock-panel-efficiency"
                type="number"
                mono
                step={0.1}
                suffix="%"
                value={specs.panelEfficiency}
                onChange={(value) => updateSpecs({ panelEfficiency: parseFloat(value) || 0 })}
              />
            </ParamRow>
            <ParamRow label="Coef. de temperatura" htmlFor="dock-panel-temp-coeff">
              <Field
                id="dock-panel-temp-coeff"
                type="number"
                mono
                step={0.01}
                suffix="%/°C"
                value={specs.tempCoeff}
                onChange={(value) => updateSpecs({ tempCoeff: parseFloat(value) || 0 })}
              />
            </ParamRow>
            <ParamRow label="Degradación anual" htmlFor="dock-panel-degradation">
              <Field
                id="dock-panel-degradation"
                type="number"
                mono
                step={0.1}
                suffix="%"
                value={resolveAssumption('annualDegradationPct', specs.annualDegradation)}
                onChange={(value) => updateSpecs({ annualDegradation: parseFloat(value) || 0 })}
              />
            </ParamRow>
          </AdvancedDisclosure>
        )}
      </EquipmentGroupList>

      <EquipmentGroupList kind="inverter" {...common} prices={pricesOf('inverter')} />

      <BatteryEquipmentSection project={project} isDetailed={isDetailed} updateSpecs={updateSpecs} prices={pricesOf('battery')} />
    </div>
  );
};
