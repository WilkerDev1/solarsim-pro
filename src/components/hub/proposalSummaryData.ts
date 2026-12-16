/**
 * Datos del resumen de una propuesta, puros: los usan el resumen (`ProjectHubView`) y el visor de solo lectura del
 * editor de cotización. Nunca escriben.
 */
import { hasSavingsComparison, resolveSavingsBasis, type SavingsBasis } from '../../../shared/offGridSupply';
import { PAYBACK_NOT_REACHED_LABEL, isPaybackReached } from '../../../shared/returnIndicators';
import type { EquipmentKind } from '../../../shared/equipment';
import type { FinancialSummaryResult, ProjectSimulation } from '../../types';
import type { SolarEquipmentItem } from '../../types/equipment';
import { getProjectBatteries, getProjectInverters, getProjectPanels } from '../../utils/equipmentSpecsUtils';
import { resolveGroupCatalogItem } from '../../utils/equipmentGroups';
import { selectEquipmentPreviewSource } from '../../features/equipmentPreview/previewSource';

/** Dólares sin decimales, como el resumen; «—» si no es un número. */
export const summaryMoney = (value: number): string =>
  Number.isFinite(value) ? value.toLocaleString('es-DO', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }) : '—';

/** Lo que necesita la miniatura del catálogo (`EquipmentPreviewThumb`) y su ventana de vista previa. */
export type DeviceMediaItem = Pick<SolarEquipmentItem, 'type' | 'displayName' | 'imageAssetIds' | 'imageNames' | 'datasheetAssetId' | 'datasheetName'>;

/**
 * Multimedia de un equipo de la propuesta: `thumbnail` es lo que pinta la miniatura (la primera imagen del equipo del
 * catálogo, si no la primera página de su ficha, si no el icono del tipo; la misma regla que el catálogo,
 * `selectEquipmentPreviewSource`) y `datasheet` si hay una ficha del servidor que abrir. Solo archivos del servidor: un
 * `datasheetUrl` externo no cuenta.
 */
export interface ProposalDeviceMedia { item: DeviceMediaItem; thumbnail: 'image' | 'datasheet' | 'icon'; datasheet: boolean }

/**
 * Multimedia de un grupo: su equipo del catálogo con `resolveGroupCatalogItem` (`catalogItemId`, id de catálogo o nombre
 * exacto único; un modelo reescrito a mano no se resuelve). Con el catálogo sin cargar o sin equipo, el icono del tipo.
 * Puro: mirar nunca escribe.
 */
export function proposalDeviceMedia(
  group: { id?: string; catalogItemId?: string; manualModel?: boolean; brandModel?: string },
  kind: EquipmentKind,
  catalog: readonly SolarEquipmentItem[],
): ProposalDeviceMedia {
  const linked = resolveGroupCatalogItem(group, kind, catalog);
  const item: DeviceMediaItem = linked
    ? { type: kind, displayName: linked.displayName, imageAssetIds: linked.imageAssetIds, imageNames: linked.imageNames, datasheetAssetId: linked.datasheetAssetId, datasheetName: linked.datasheetName }
    : { type: kind, displayName: group.brandModel ?? '' };
  return { item, thumbnail: selectEquipmentPreviewSource(item)?.kind ?? 'icon', datasheet: !!item.datasheetAssetId };
}

export interface ProposalDevice { id: string; name: string; count: number; nominal: string; kind: string; media: ProposalDeviceMedia }

/** Equipos en uso (paneles, inversores y baterías con cantidad), con su multimedia del catálogo si se pasa. */
export function proposalDevices(project: ProjectSimulation, catalog: readonly SolarEquipmentItem[] = []): ProposalDevice[] {
  return [
    ...getProjectPanels(project.specs).map((p) => ({ id: `panel-${p.id}`, name: p.brandModel, count: p.count, nominal: `${p.powerW} W`, kind: 'Panel', media: proposalDeviceMedia(p, 'panel', catalog) })),
    ...getProjectInverters(project.specs).map((p) => ({ id: `inverter-${p.id}`, name: p.brandModel, count: p.count, nominal: `${p.powerKW} kW`, kind: 'Inversor', media: proposalDeviceMedia(p, 'inverter', catalog) })),
    ...getProjectBatteries(project.specs).map((p) => ({ id: `battery-${p.id}`, name: p.brandModel, count: p.count, nominal: `${p.capacityKWh} kWh`, kind: 'Batería', media: proposalDeviceMedia(p, 'battery', catalog) })),
  ].filter((device) => device.count > 0);
}

/** Sistema aislado sin comparación (o generador sin costo): estado explícito en vez de ceros. */
export interface SavingsPresentation { basis: SavingsBasis; comparable: boolean; noSavingsLabel: string }
export function savingsPresentation(project: Pick<ProjectSimulation, 'rates'> | undefined): SavingsPresentation {
  const basis = resolveSavingsBasis(project?.rates);
  return { basis, comparable: hasSavingsComparison(basis), noSavingsLabel: basis === 'generator_missing_cost' ? 'Falta costo del generador' : 'Sin comparación' };
}

/** «N años» de retorno simple, «no se alcanza» o el estado sin comparación. */
export function paybackLabel(summary: FinancialSummaryResult, savings: SavingsPresentation): string {
  if (!savings.comparable) return savings.noSavingsLabel;
  return isPaybackReached(summary) && Number.isFinite(summary.paybackYears) && summary.paybackYears > 0 ? `${summary.paybackYears.toFixed(1)} años` : PAYBACK_NOT_REACHED_LABEL;
}
