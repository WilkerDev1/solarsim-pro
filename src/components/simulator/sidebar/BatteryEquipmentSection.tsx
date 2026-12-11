import React from 'react';
import { ProjectSimulation, SystemSpecs } from '../../../types';
import { useSimulationStore } from '../../../store/useSimulationStore';
import { useShallow } from 'zustand/react/shallow';
import { editEquipmentGroup } from '../../../utils/equipmentGroups';
import { getProjectBatteries } from '../../../utils/equipmentSpecsUtils';
import { BATTERY_PCT_RANGE, resolveBatteryDodPct, resolveBatteryEfficiencyPct } from '../params/logic/dockDefaults';
import { CommitNumberField, Field, ParamRow, SquareSwitch } from '../params/ui';
import { AdvancedDisclosure } from '../params/sections/equipment/AdvancedDisclosure';
import { EquipmentGroupList } from '../params/sections/equipment/EquipmentGroupList';
import { storeGenericPriceFor } from '../params/logic/storeGenericPrice';
import type { GroupPriceView } from '../params/sections/pricing/groupPricing';

interface BatteryEquipmentSectionProps {
  project: ProjectSimulation;
  isDetailed: boolean;
  updateSpecs: (specs: Partial<SystemSpecs>) => void;
  /** Precio de cada grupo de baterías (`buildGroupPrices`); sin él (precio Directo) la tarjeta no lleva precio. */
  prices?: GroupPriceView[];
}

/** Almacenamiento (BESS) del dock: interruptor «Incluir» en el subencabezado, modelos de batería y parámetros avanzados. */
export const BatteryEquipmentSection: React.FC<BatteryEquipmentSectionProps> = ({ project, isDetailed, updateSpecs, prices }) => {
  const { equipmentCatalog, openAIDatasheetModal } = useSimulationStore(useShallow((s) => ({ equipmentCatalog: s.equipmentCatalog, openAIDatasheetModal: s.openAIDatasheetModal })));
  const specs = project.specs;
  const hasBattery = !!specs.hasBattery;

  return (
    <EquipmentGroupList
      kind="battery"
      mode={isDetailed ? 'manual' : 'catalog'}
      specs={specs}
      catalog={equipmentCatalog}
      updateSpecs={updateSpecs}
      onOpenScanner={openAIDatasheetModal}
      genericPriceFor={storeGenericPriceFor}
      enabled={hasBattery}
      prices={prices}
      headerToggle={
        // `dock-battery-label`: ancla de «Incluir batería» (specs.hasBattery) para el resaltado en vivo.
        <label htmlFor="dock-battery-label" data-dock-anchor="dock-battery-label" className="flex cursor-pointer items-center gap-1.5 text-[11px] text-pd-muted">
          Incluir
          <SquareSwitch id="dock-battery-label" checked={hasBattery} onChange={(value) => updateSpecs({ hasBattery: value })} ariaLabel="Incluir batería" />
        </label>
      }
    >
      {hasBattery && (
        <AdvancedDisclosure>
          <ParamRow label="Profundidad de descarga" htmlFor="dock-battery-dod">
            <CommitNumberField
              id="dock-battery-dod"
              step={5}
              suffix="%"
              {...BATTERY_PCT_RANGE}
              value={resolveBatteryDodPct(getProjectBatteries(specs)[0]?.dodPct)}
              onCommit={(value) => updateSpecs(editEquipmentGroup(specs, 'battery', { type: 'update', index: 0, patch: { dodPct: value } }))}
            />
          </ParamRow>
          <ParamRow label="Eficiencia de carga" htmlFor="dock-battery-efficiency">
            <CommitNumberField
              id="dock-battery-efficiency"
              step={1}
              suffix="%"
              {...BATTERY_PCT_RANGE}
              value={resolveBatteryEfficiencyPct(getProjectBatteries(specs)[0]?.efficiencyPct)}
              onCommit={(value) => updateSpecs(editEquipmentGroup(specs, 'battery', { type: 'update', index: 0, patch: { efficiencyPct: value } }))}
            />
          </ParamRow>
          <ParamRow label="Reemplazo año 10" htmlFor="dock-battery-replacement">
            <Field
              id="dock-battery-replacement"
              type="number"
              mono
              step={500}
              prefix="$"
              suffix="USD"
              value={specs.batteryReplacementCostUSD || 0}
              onChange={(value) => updateSpecs({ batteryReplacementCostUSD: parseFloat(value) || 0 })}
            />
          </ParamRow>
        </AdvancedDisclosure>
      )}
    </EquipmentGroupList>
  );
};
