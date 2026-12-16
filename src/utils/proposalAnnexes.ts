import type { AttachedPDFDocument, DocumentCustomization, ProjectSimulation } from '../types';
import type { SolarEquipmentItem } from '../types/equipment';
import { datasheetFileName, proposalDatasheets } from './proposalDatasheets';
import { getProjectPanels, getProjectInverters, getProjectBatteries } from './equipmentSpecsUtils';
import { resolveGroupCatalogItem } from './equipmentGroups';

/**
 * Automatic datasheet annexes. Every equipment group in use (count > 0) whose catalog item has a PDF
 * datasheet stored on the server gets one enabled annex with `origin: 'catalog'`; variants sharing one
 * asset get a single annex. Annexes the user removed are remembered in `dismissedDatasheetKeys`, annexes
 * of equipment no longer in the proposal are dropped, and manual annexes are never touched.
 */
export interface PlannedDatasheetAnnex { key: string; assetId: string; catalogItemId: string; title: string; fileName: string; }

export function planDatasheetAnnexes(project: ProjectSimulation, catalog: SolarEquipmentItem[]): PlannedDatasheetAnnex[] {
  return proposalDatasheets(project, catalog).filter(({ key, item }) => item.datasheetAssetId === key).map(({ key, item }) => ({
    key, assetId: key, catalogItemId: item.id, title: `Ficha técnica — ${item.displayName}`, fileName: datasheetFileName(item.displayName),
  }));
}

/** Catalog items visible in the current workspace (local items, or this server and organization). */
export function workspaceCatalog(catalog: SolarEquipmentItem[], serverUrl: string, organizationId?: string): SolarEquipmentItem[] {
  const server = serverUrl.replace(/\/+$/, '');
  return catalog.filter((item) =>
    (!item.organizationId || item.organizationId === organizationId) && (!item.syncServerUrl || item.syncServerUrl.replace(/\/+$/, '') === server));
}

/**
 * Catalog item ids whose automatic annexes must be kept because some equipment in use (count > 0) is not
 * resolved in the catalog yet, typically a proposal pulled before the equipment catalog finished syncing.
 *
 * Final rule (permanent problems are worse than temporary ones):
 * 1. Catalog not loaded yet (the workspace catalog is empty): any unresolved in-use group protects EVERY attached
 *    catalog annex, because during a partial sync we never remove datasheets.
 * 2. Catalog loaded: only the ids that unresolved in-use groups POINT TO are pending (`catalogItemId`, or the group's
 *    `id`, which the resolver also tries). Those items may still be syncing or were deleted from the catalog, and the
 *    equipment is still in use, so their own annex stays.
 * 3. Groups with no catalog reference (legacy/manual without catalogItemId, an id that is not a catalog id, no unique
 *    name match) behave like `manualModel` groups: definitively manual, they protect nothing. Their old annexes leave
 *    through the normal plan; otherwise one unmatched manual group would keep obsolete datasheets forever.
 * 4. Accepted trade-off: if a detached item shares a PDF asset with an unresolved item B, the shared annex may
 *    disappear temporarily and is recreated when B resolves. That gap is temporary; the stale annex was permanent.
 */
export function unresolvedEquipmentIds(project: ProjectSimulation, catalog: SolarEquipmentItem[]): Set<string> {
  const groups = [
    ...getProjectPanels(project.specs).map((group) => ({ group, kind: 'panel' as const })),
    ...getProjectInverters(project.specs).map((group) => ({ group, kind: 'inverter' as const })),
    ...getProjectBatteries(project.specs).map((group) => ({ group, kind: 'battery' as const })),
  ];
  const unresolved = groups.filter(({ group, kind }) => group.count > 0 && !group.manualModel && !resolveGroupCatalogItem(group, kind, catalog));
  const ids = new Set<string>();
  if (!unresolved.length) return ids;
  const referenced = new Set(unresolved.flatMap(({ group }) => [group.catalogItemId, group.id].filter((id): id is string => !!id)));
  for (const att of project.customization?.attachedPdfs ?? []) {
    if (att.origin === 'catalog' && att.catalogItemId && (catalog.length === 0 || referenced.has(att.catalogItemId))) ids.add(att.catalogItemId);
  }
  return ids;
}

/** Same id on every device, so two devices syncing one proposal never duplicate an annex. */
export function catalogAnnexId(key: string): string { return `att-catalog-${key.replace(/[^A-Za-z0-9_-]/g, '_')}`; }

type AnnexState = Pick<DocumentCustomization, 'attachedPdfs' | 'dismissedDatasheetKeys'>;

/**
 * Reconciles the annex list with the plan. `changed: false` returns the same array (nothing to write).
 * `pendingItemIds` (see `unresolvedEquipmentIds`) protects automatic annexes whose equipment is still in use
 * but not resolved in the catalog: they are neither removed nor recreated, so their edits survive.
 */
export function applyAnnexPlan(
  state: AnnexState,
  plan: PlannedDatasheetAnnex[],
  nowIso: string,
  pendingItemIds: ReadonlySet<string>,
): { attachedPdfs: AttachedPDFDocument[]; changed: boolean } {
  const current = state.attachedPdfs ?? [];
  const dismissed = new Set(state.dismissedDatasheetKeys ?? []);
  const wanted = plan.filter((annex) => !dismissed.has(annex.key));
  const wantedKeys = new Set(wanted.map((annex) => annex.key));
  const kept = current.filter((att) => att.origin !== 'catalog' || (att.sourceDatasheetKey !== undefined && wantedKeys.has(att.sourceDatasheetKey))
    || (att.catalogItemId !== undefined && pendingItemIds.has(att.catalogItemId)));
  const present = new Set(kept.map((att) => att.sourceDatasheetKey).filter(Boolean));
  const additions: AttachedPDFDocument[] = wanted.filter((annex) => !present.has(annex.key)).map((annex) => ({
    id: catalogAnnexId(annex.key), origin: 'catalog', sourceDatasheetKey: annex.key, assetId: annex.assetId, catalogItemId: annex.catalogItemId,
    fileName: annex.fileName, fileSize: 0, pageCount: 1, pageCountPending: true, title: annex.title, uploadedAt: nowIso, enabled: true,
    addToTableOfContents: false,
  }));
  if (kept.length === current.length && !additions.length) return { attachedPdfs: current, changed: false };
  return { attachedPdfs: [...kept, ...additions], changed: true };
}

/**
 * Las fichas automáticas de una edición real que cambia los equipos (modelo, cantidad, grupos): se recalculan sobre el
 * proyecto editado y viajan con esa misma escritura (sello, subida y deshacer), así lo sincronizado nunca lleva la ficha
 * del equipo anterior. Una edición que no toca los equipos devuelve `after` sin cambios. Puro.
 */
export function withEquipmentDatasheets(
  before: ProjectSimulation,
  after: ProjectSimulation,
  catalog: SolarEquipmentItem[],
  nowIso: string,
): ProjectSimulation {
  if (after.isDeleted || before.specs === after.specs) return after;
  const equipment = (project: ProjectSimulation) =>
    JSON.stringify([getProjectPanels(project.specs), getProjectInverters(project.specs), getProjectBatteries(project.specs)]);
  if (equipment(before) === equipment(after)) return after;
  const result = applyAnnexPlan(after.customization ?? {}, planDatasheetAnnexes(after, catalog), nowIso, unresolvedEquipmentIds(after, catalog));
  return result.changed ? { ...after, customization: { ...(after.customization ?? {}), attachedPdfs: result.attachedPdfs } } : after;
}

/** Removing an automatic annex dismisses its datasheet; removing a manual one only removes it. */
export function dismissAnnex(state: AnnexState, attachmentId: string): { attachedPdfs: AttachedPDFDocument[]; dismissedDatasheetKeys?: string[] } {
  const current = state.attachedPdfs ?? [];
  const target = current.find((att) => att.id === attachmentId);
  const attachedPdfs = current.filter((att) => att.id !== attachmentId);
  if (target?.origin !== 'catalog' || !target.sourceDatasheetKey) return { attachedPdfs };
  return { attachedPdfs, dismissedDatasheetKeys: [...new Set([...(state.dismissedDatasheetKeys ?? []), target.sourceDatasheetKey])] };
}

/** «Restaurar fichas»: the next sync re-adds every dismissed datasheet still in use. */
export function restoreDismissedAnnexes(): Partial<AnnexState> { return { dismissedDatasheetKeys: [] }; }
