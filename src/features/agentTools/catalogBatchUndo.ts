/**
 * Deshacer de un lote del catálogo (`undo.op === 'catalog'`): lo que aplica `apply_scan_draft` toca varios equipos a la vez
 * (precios de proveedor o especificaciones actualizados y equipos nuevos), y la actividad lo guarda como UN cambio. El
 * deshacer es todo o nada: si alguno de esos equipos cambió después en lo que tocó el lote, o un equipo creado ya se usa en
 * una propuesta, no se revierte nada y se dice por qué.
 */
import type { SolarEquipmentItem } from '../../types/equipment';
import type { AgentActivityEntry } from '../../store/slices/agentSlice';
import { resolveGroupCatalogItem } from '../../utils/equipmentGroups';
import { readEquipment } from '../../../shared/equipment';
import { fingerprint, matchesFingerprint, pickFields, store } from './nativeTools';

export interface CatalogBatchBefore {
  /** Equipos actualizados: los campos que tocó el lote, con su valor anterior. */
  updated: Record<string, Record<string, unknown>>;
  /** Equipos que creó el lote: `['*']` vigila todo su contenido editable (sin metadatos de sync); las entradas heredadas listan campos explícitos. */
  created: Record<string, string[]>;
}

/** Comodín para vigilar todo el contenido editable de un equipo creado antes de eliminarlo al deshacer. */
export const WATCH_ALL_EDITABLE_FIELDS = '*';
const EQUIPMENT_SYNC_METADATA_FIELDS = new Set([
  'organizationId',
  'syncServerUrl',
  'version',
  'baseVersion',
  'createdAt',
  'updatedAt',
  'lastSyncedAt',
  'deletedAt',
  'deletedBy',
  'isDeleted',
]);

const itemOf = (id: string) => store().equipmentCatalog.find((e) => e.id === id);

const editableEquipmentSnapshot = (item: SolarEquipmentItem): Record<string, unknown> => {
  const keys = Object.keys(item).filter((key) => !EQUIPMENT_SYNC_METADATA_FIELDS.has(key)).sort();
  return pickFields(item, keys);
};

/** Lo que el lote dejó escrito, tal como está ahora: los campos tocados de cada equipo, en un orden estable. */
export function catalogBatchState(before: CatalogBatchBefore): [string, Record<string, unknown> | null][] {
  const fieldsById: [string, string[]][] = [
    ...Object.entries(before.updated).map(([id, fields]): [string, string[]] => [id, Object.keys(fields)]),
    ...Object.entries(before.created),
  ];
  return fieldsById.sort(([a], [b]) => a.localeCompare(b)).map(([id, fields]) => {
    const item = itemOf(id);
    if (!item) return [id, null];
    if (fields.length === 1 && fields[0] === WATCH_ALL_EDITABLE_FIELDS) return [id, editableEquipmentSnapshot(item)];
    return [id, pickFields(item, [...fields].sort())];
  });
}

/** Huella de `catalogBatchState`, la que guarda la actividad al aplicar el lote. */
export const catalogBatchFingerprint = (before: CatalogBatchBefore): string => fingerprint(catalogBatchState(before));

/** El estado anterior de los campos que va a tocar el lote (antes de escribir). */
export function captureCatalogBatch(updates: { id: string; fields: string[] }[], created: { id: string; fields: string[] }[]): CatalogBatchBefore {
  return {
    updated: Object.fromEntries(updates.map(({ id, fields }) => [id, pickFields(itemOf(id) ?? {}, fields)])),
    created: Object.fromEntries(created.map(({ id, fields }) => [id, fields])),
  };
}

const usedInProposal = (item: SolarEquipmentItem): boolean => {
  const catalog = [item];
  return store().projects.some((project) => {
    if (project.isDeleted) return false;
    const equipment = readEquipment(project.specs ?? {});
    return (['panels', 'inverters', 'batteries'] as const).some((list, index) =>
      equipment[list].some((group) => resolveGroupCatalogItem(group, (['panel', 'inverter', 'battery'] as const)[index], catalog)?.id === item.id));
  });
};

export function undoCatalogBatch(entry: AgentActivityEntry): { success: boolean; error?: string } {
  const before = entry.undo!.before as unknown as CatalogBatchBefore;
  const ids = [...Object.keys(before.updated ?? {}), ...Object.keys(before.created ?? {})];
  const s = store();
  if (ids.some((id) => s.equipmentConflicts[id])) return { success: false, error: 'Resuelve primero el conflicto del equipo.' };
  // Huella canónica: que el sync (JSONB) reordene las claves de las ofertas no es un cambio; las huellas guardadas antes siguen valiendo.
  if (!matchesFingerprint(entry.undo!.afterFingerprint, catalogBatchState(before)))
    return { success: false, error: 'El catálogo cambió después en esos equipos; revísalos en el catálogo.' };
  const created = Object.keys(before.created).map(itemOf).filter((item): item is SolarEquipmentItem => !!item);
  const inUse = created.find(usedInProposal);
  if (inUse) return { success: false, error: `«${inUse.displayName}» ya se usa en una propuesta: quítalo de ella o elimínalo desde el catálogo.` };
  // Restaurar ofertas o especificaciones no es un precio nuevo visto: no se registra nada (ADR 0006 §4).
  for (const [id, fields] of Object.entries(before.updated)) s.updateEquipmentItem(id, structuredClone(fields) as Partial<SolarEquipmentItem>, { recordPrices: false });
  for (const item of created) store().removeEquipmentItem(item.id);
  const restored = Object.entries(before.updated).every(([id, fields]) => {
    const item = itemOf(id);
    return !!item && fingerprint(pickFields(item, Object.keys(fields))) === fingerprint(pickFields(fields, Object.keys(fields)));
  });
  if (!restored || created.some((item) => itemOf(item.id))) return { success: false, error: 'El catálogo rechazó el cambio.' };
  for (const id of entry.undo!.priceObservationIds ?? []) store().voidPriceObservation(id);
  return { success: true };
}
