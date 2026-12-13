/**
 * Copias (importadas, o restauradas de un `.json`) cuyo id ya es de OTRA organización en el servidor (la clave es única en toda la base): la API responde
 * `organization_mismatch` y no enseña el documento, así que no hay nada que comparar ni que elegir. Reciben un id nuevo y todo
 * lo que las nombra las sigue. El id sale del espacio y del anterior: repetir la importación, aquí o en otro equipo, da el
 * mismo, y si ese ya está en Electsun vuelve a mandar el de Electsun. Vale para toda propuesta que el servidor nunca confirmó
 * (`baseVersion` 0): lo confirmado no cambia de id. Los equipos, solo si se importaron. Puro.
 */
import type { ProjectSimulation } from '../../types';
import type { SimulationStore } from '../types';
import { renameJournal } from '../undo/projectUndoJournal';
import { decisionFor } from './localImport';
import { canonicalQuotationContent, serverTruth } from './quotationContent';
import { derivedUuid } from './workspaceMerge';
import { OBSERVATION_REFERENCES, PROJECT_REFERENCES, QUOTATION_REFERENCES, SNAPSHOT_REFERENCES, mapReferences, type ResolveId } from './workspaceReferences';

export interface ForeignIds { projects?: readonly string[]; equipment?: readonly string[] }

export function renameForeignCopies(state: SimulationStore, scope: string, foreign: ForeignIds): Partial<SimulationStore> {
  const imported = new Set(decisionFor(state.localImport, scope).importedIds);
  const copies = { ...state.localImport.copies };
  const to = { project: new Map<string, string>(), equipment: new Map<string, string>() };
  const moveMarks = (from: string, id: string) => { if (copies[from]) { copies[id] = [...new Set([...(copies[id] ?? []), ...copies[from]])]; delete copies[from]; } };

  const projectIds = new Set(state.projects.map((project) => project.id));
  const dropped = new Set<string>();
  for (const id of foreign.projects ?? []) {
    const project = state.projects.find((item) => item.id === id);
    if (!project || project.baseVersion) continue;
    let target = `proj-${derivedUuid(`${scope}|${id}`)}`;
    if (projectIds.has(target)) {
      // Ya está en Electsun con ese id: la copia intacta sobra; una editada se conserva aparte.
      if (copies[id]?.includes(project.updatedAt)) { dropped.add(id); delete copies[id]; }
      else target = `proj-${derivedUuid(`${scope}|${id}|${project.updatedAt}`)}`;
    }
    to.project.set(id, target);
    moveMarks(id, target);
  }
  const equipmentIds = new Set(state.equipmentCatalog.map((item) => item.id));
  const droppedEquipment = new Set<string>();
  for (const id of foreign.equipment ?? []) {
    if (!imported.has(id) || state.equipmentChanges[id]?.baseVersion) continue;
    const target = `eq-${derivedUuid(`${scope}|${id}`)}`;
    if (equipmentIds.has(target)) { droppedEquipment.add(id); delete copies[id]; }
    to.equipment.set(id, target);
    moveMarks(id, target);
  }
  if (!to.project.size && !to.equipment.size) return {};

  const resolve: ResolveId = (entity, id) => (entity === 'project' ? to.project.get(id) : entity === 'equipment' ? to.equipment.get(id) : undefined) ?? id;
  const now = new Date().toISOString();
  const followed = (project: ProjectSimulation): ProjectSimulation => {
    const id = resolve('project', project.id);
    const next = mapReferences(project, PROJECT_REFERENCES, resolve);
    if (id === project.id && next === project) return project;
    // Sin confirmar: se reintenta tal cual (una variante rechazada por su original también). Ya subida: es un cambio más.
    return { ...next, id, syncStatus: 'pending', ...(project.syncStatus === 'synced' ? { updatedAt: now } : {}) };
  };
  const document = (project: ProjectSimulation): ProjectSimulation => {
    const next = mapReferences(project, PROJECT_REFERENCES, resolve);
    const id = resolve('project', project.id);
    return id === project.id ? next : { ...next, id };
  };

  const quotationChanges = { ...state.quotationChanges };
  const quotations = state.quotations.map((quotation) => {
    if (quotation.status !== 'draft') return quotation; // el contenido de una emitida no cambia
    const next = mapReferences(quotation, QUOTATION_REFERENCES, resolve);
    if (next === quotation) return quotation;
    const revision = globalThis.crypto.randomUUID(), change = quotationChanges[quotation.id];
    if (!change || copies[quotation.id]?.includes(change.revision)) copies[quotation.id] = [...(copies[quotation.id] ?? []), revision];
    quotationChanges[quotation.id] = {
      ...(change ?? { baseVersion: quotation.baseVersion ?? quotation.version ?? 0, ...(quotation.version ? { base: canonicalQuotationContent(serverTruth(quotation)) } : {}) }),
      revision, ownerId: state.syncSettings.currentUser?.id,
    };
    return { ...next, updatedAt: now };
  });

  const renamed = <V>(record: Record<string, V>, ids: ReadonlyMap<string, string>, without: ReadonlySet<string>) =>
    Object.fromEntries(Object.entries(record).filter(([id]) => !without.has(id)).map(([id, value]) => [ids.get(id) ?? id, value]));
  const opened = state.activeConflict;
  let undoHistory = state.undoHistory;
  for (const [from, id] of to.project) if (!dropped.has(from)) undoHistory = renameJournal(undoHistory, from, id);
  return {
    projects: state.projects.filter((project) => !dropped.has(project.id)).map(followed),
    activeProjectId: to.project.get(state.activeProjectId) ?? state.activeProjectId,
    snapshotsByProject: Object.fromEntries(Object.entries(renamed(state.snapshotsByProject, to.project, dropped))
      .map(([id, points]) => [id, points.map((point) => ({ ...mapReferences(point, SNAPSHOT_REFERENCES, resolve), ...(point.data ? { data: document(point.data) } : {}) }))])),
    projectConflicts: Object.fromEntries(Object.entries(state.projectConflicts).filter(([, conflict]) => conflict.scope !== scope || !to.project.has(conflict.projectId))),
    activeConflict: opened && opened.scope === scope && to.project.has(opened.projectId) ? null : opened,
    undoHistory, quotations, quotationChanges,
    equipmentCatalog: state.equipmentCatalog.filter((item) => !droppedEquipment.has(item.id)).map((item) => (to.equipment.has(item.id) ? { ...item, id: to.equipment.get(item.id)! } : item)),
    equipmentChanges: renamed(state.equipmentChanges, to.equipment, droppedEquipment),
    equipmentConflicts: Object.fromEntries(Object.entries(state.equipmentConflicts).filter(([id]) => !to.equipment.has(id))),
    pricePending: { ...state.pricePending, observations: state.pricePending.observations.map((entry) => mapReferences(entry, OBSERVATION_REFERENCES, resolve)) },
    proposalPriceLive: Object.fromEntries(Object.entries(state.proposalPriceLive).map(([key, id]) => {
      const [project, equipment] = key.split('|');
      return [equipment === undefined ? key : `${resolve('project', project)}|${resolve('equipment', equipment)}`, id];
    })),
    localImport: { ...state.localImport, copies, importedIds: [...new Set([...state.localImport.importedIds, ...[...to.project, ...to.equipment].filter(([from]) => imported.has(from)).map(([, id]) => id)])] },
  };
}
