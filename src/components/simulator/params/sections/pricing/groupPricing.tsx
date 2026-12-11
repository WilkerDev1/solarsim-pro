import React from 'react';
import { Check, RefreshCw } from 'lucide-react';
import { readEquipment } from '../../../../../../shared/equipment';
import { InfoTip, ParamRow, SubHeaderTextButton } from '../../ui';
import { resolveProjectEquipment } from '../../../../../utils/equipmentMatchingUtils';
import { resolveGroupCatalogItem } from '../../../../../utils/equipmentGroups';
import type { SystemSpecs } from '../../../../../types';
import type { SolarEquipmentItem } from '../../../../../types/equipment';
import { bestSupplierPricingPatch, displayedUnitPrice, isGenericPriced, manualUnitPricePatch, type PricedKind } from './supplierPricing';
import { formatGenericDate, formatGenericUSD } from '../../../../common/equipment/genericPriceFormat';

/**
 * Precio unitario de cada grupo de equipos, en la tarjeta del grupo («Equipos y precios»). Antes eran las filas de «Costos
 * unitarios» de la sección de costos; la semántica es la misma: una fila por grupo de `readEquipment(specs)` (el mismo
 * índice que la tarjeta), en modo Catálogo y en modo Manual, y las baterías solo con «Incluir batería». El equipo del
 * catálogo de cada grupo se resuelve como antes: `resolveProjectEquipment` (nombre, magnitud y oferta elegida) para el
 * enlace de proveedores, y `resolveGroupCatalogItem` (estricto) para la Regla 2; un modelo fuera del catálogo no tiene
 * enlace de proveedores ni equipo para la pregunta del genérico.
 */

export interface PriceCommitTarget {
  kind: PricedKind;
  index: number;
  equipmentId: string | undefined;
  supplierPriceUSD: number | undefined;
}

/** Lo que la tarjeta de un grupo dibuja de su precio. */
export interface GroupPriceView {
  /** `undefined`: sin precio (campo vacío, «Sin precio»); el motor cuenta 0. */
  value: number | undefined;
  /** Cada tecla (el precio se ve al instante en los totales). */
  onChange: (value: number) => void;
  /** Confirmación (Enter, o salir con la ventana enfocada) solo si cambió respecto al valor al entrar (Regla 2). */
  onCommit?: (previousUSD: number | undefined, priceUSD: number) => void;
  /** «N prov.» / «+ prov.» abre el modal de proveedores; ausente si el modelo no está en el catálogo. */
  suppliersLabel?: string;
  onOpenSuppliers?: () => void;
  /** Proveedor asignado al grupo. */
  supplierName?: string;
  supplierTitle?: string;
  /** Precio genérico aplicado (sin proveedor): «Genérico» con la explicación en un ⓘ. */
  genericLabel?: { tip: string };
  /** Acción compacta bajo el precio (la pregunta de la Regla 2). */
  footer?: React.ReactNode;
}

export interface GroupPricingOptions {
  specs: SystemSpecs;
  equipmentCatalog: SolarEquipmentItem[];
  openSupplierPriceModal: (item: SolarEquipmentItem) => void;
  updateSpecs: (specs: Partial<SystemSpecs>) => void;
  /** Con sesión (ADR 0006): la tarjeta muestra «Genérico» mientras el precio sea la copia del genérico. */
  showGenericLabel?: boolean;
  /**
   * Regla 2: precio confirmado a mano. `equipmentId` es el equipo resuelto con `resolveGroupCatalogItem` (estricto) o
   * `undefined`; `supplierPriceUSD` es el precio del proveedor asignado al grupo.
   */
  onPriceCommit?: (target: PriceCommitTarget, previousUSD: number | undefined, priceUSD: number) => void;
  /** Pregunta compacta bajo el precio de un grupo (o `null`); `equipmentId` es el equipo que resuelve hoy el grupo. */
  priceQuestionFor?: (kind: PricedKind, index: number, equipmentId: string | undefined) => React.ReactNode;
}

const LIST = { panel: 'panels', inverter: 'inverters', battery: 'batteries' } as const;

const magnitudeOf = (kind: PricedKind, group: { powerW?: number; powerKW?: number; capacityKWh?: number }) =>
  kind === 'panel' ? group.powerW : kind === 'inverter' ? group.powerKW : group.capacityKWh;

/** Precio de cada grupo de un tipo, en el orden de `readEquipment`. Sin batería incluida, las baterías no tienen precio. */
export function buildGroupPrices(kind: PricedKind, options: GroupPricingOptions): GroupPriceView[] {
  const { specs, equipmentCatalog, openSupplierPriceModal, updateSpecs, showGenericLabel, onPriceCommit, priceQuestionFor } = options;
  if (kind === 'battery' && !specs.hasBattery) return [];
  const groups = readEquipment(specs)[LIST[kind]];
  return groups.map((group, idx) => {
    const equipment = resolveProjectEquipment(equipmentCatalog, kind, group.brandModel, magnitudeOf(kind, group), group.selectedSupplierInfo?.supplierPriceId);
    const count = equipment?.supplierPrices?.length || 0;
    const info = group.selectedSupplierInfo;
    const generic = showGenericLabel && isGenericPriced(group) ? group.genericPriceInfo : undefined;
    // Estricto: catalogItemId → id del grupo → nombre exacto único (nunca «el primer equipo del tipo»).
    const equipmentId = onPriceCommit || priceQuestionFor ? resolveGroupCatalogItem(group, kind, equipmentCatalog)?.id : undefined;
    return {
      value: displayedUnitPrice(group.unitPriceUSD),
      onChange: (value: number) => updateSpecs(manualUnitPricePatch(specs, kind, idx, value)),
      onCommit: onPriceCommit
        ? (previousUSD: number | undefined, priceUSD: number) => onPriceCommit({ kind, index: idx, equipmentId, supplierPriceUSD: info?.priceUSD }, previousUSD, priceUSD)
        : undefined,
      suppliersLabel: equipment ? (count > 0 ? `${count} prov.` : '+ prov.') : undefined,
      onOpenSuppliers: equipment ? () => openSupplierPriceModal(equipment) : undefined,
      supplierName: info?.supplierName,
      supplierTitle: info ? `Proveedor: ${info.supplierName} ($${info.priceUSD} USD)` : undefined,
      genericLabel: generic ? {
        tip: `Precio genérico del catálogo: ${formatGenericUSD(generic.priceUSD)}, del ${formatGenericDate(generic.observedAt)}. Es una copia: cambiar el genérico en el catálogo no cambia el precio de esta propuesta.`,
      } : undefined,
      footer: priceQuestionFor?.(kind, idx, equipmentId) ?? undefined,
    };
  });
}

export interface MainEquipment {
  panel?: SolarEquipmentItem | null;
  inverter?: SolarEquipmentItem | null;
  battery?: SolarEquipmentItem | null;
}

/** Equipo del catálogo del grupo principal de cada tipo (el que sincroniza «Mejor proveedor»). */
export function mainCatalogEquipment(specs: SystemSpecs, equipmentCatalog: SolarEquipmentItem[]): MainEquipment {
  const { panels, inverters, batteries } = readEquipment(specs);
  const [panel, inverter, battery] = [panels[0], inverters[0], batteries[0]];
  return {
    panel: resolveProjectEquipment(equipmentCatalog, 'panel', panel?.brandModel, panel?.powerW, panel?.selectedSupplierInfo?.supplierPriceId),
    inverter: resolveProjectEquipment(equipmentCatalog, 'inverter', inverter?.brandModel, inverter?.powerKW, inverter?.selectedSupplierInfo?.supplierPriceId),
    battery: resolveProjectEquipment(equipmentCatalog, 'battery', battery?.brandModel, battery?.capacityKWh, battery?.selectedSupplierInfo?.supplierPriceId),
  };
}

/** ¿Algún equipo principal tiene ofertas? (las baterías cuentan solo incluidas). */
export function hasAnySupplierPrices(specs: SystemSpecs, selected: MainEquipment): boolean {
  return (selected.panel?.supplierPrices?.length || 0) > 0 ||
    (selected.inverter?.supplierPrices?.length || 0) > 0 ||
    (!!specs.hasBattery && (selected.battery?.supplierPrices?.length || 0) > 0);
}

interface BestSupplierRowProps {
  specs: SystemSpecs;
  selected: MainEquipment;
  updateSpecs: (specs: Partial<SystemSpecs>) => void;
}

/** «Mejor proveedor»: solo si algún equipo principal tiene ofertas; pulsado mientras el modo automático está activo. */
export const BestSupplierRow: React.FC<BestSupplierRowProps> = ({ specs, selected, updateSpecs }) => {
  if (!hasAnySupplierPrices(specs, selected)) return null;
  const auto = !!specs.autoSupplierPricing;
  return (
    <ParamRow
      label="Precios"
      hint={<InfoTip label="Más información: Precios" text="Costos de compra en USD por unidad. «Mejor proveedor» sincroniza cada costo con el precio más bajo del catálogo de proveedores; al editar un precio a mano vuelve al modo manual." />}
    >
      <SubHeaderTextButton
        pressed={auto}
        icon={auto ? <Check size={13} strokeWidth={2} aria-hidden="true" /> : <RefreshCw size={13} strokeWidth={2} aria-hidden="true" />}
        onClick={() => updateSpecs(bestSupplierPricingPatch(specs, selected))}
        className={auto ? 'w-full justify-center border-pd-accent text-pd-accent' : 'w-full justify-center'}
      >
        Mejor proveedor
      </SubHeaderTextButton>
    </ParamRow>
  );
};
