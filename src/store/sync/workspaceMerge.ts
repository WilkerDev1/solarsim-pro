/**
 * Fusión de dos espacios de trabajo de la MISMA organización y el MISMO servidor, guardados bajo dos formas de su URL
 * (`https://SolarSim…` y `https://solarsim…`). Pura: no muta sus entradas ni toca la red. La usa la hidratación al fijar el
 * servidor (`src/store/persistence/equivalentServerScopes.ts`); la regla está en docs/WEB_RUNTIME.md.
 *
 * Por `id`, en cada colección:
 *  - solo está en un espacio: se conserva;
 *  - en los dos y solo uno tiene cambios sin sincronizar (pendiente o en conflicto): gana ese, con su cola y su conflicto;
 *  - en los dos, ambos con cambios sin sincronizar: contenido igual ⇒ uno solo; distinto ⇒ el del espacio principal conserva
 *    el id y el otro queda como copia pendiente con id nuevo y la marca «(copia local)»;
 *  - en los dos y ninguno con cambios: la versión más alta del servidor;
 *  - borrado pendiente en uno: gana si el otro no tiene cambios; si los tiene, se conserva la edición y se retira el borrado.
 *
 * El id de la copia sale de su contenido: repetir la fusión (guardado que no llegó al disco) da la misma copia, no otra más.
 * Los cursores quedan en `null`: la siguiente descarga es completa.
 */
import type { CompanyProfile, ProjectFolder, ProjectSimulation } from '../../types';
import type { ClientRecord } from '../../types/client';
import type { QuotationRecord } from '../../types/quotation';
import type { LibraryCollectionState } from '../../types/quotationLibrary';
import { DEFAULT_LOCAL_COMPANY, DEFAULT_LOCAL_USER } from '../../types/companyProfile';
import { CLIENT_LIMITS } from '../../../shared/clients';
import { QUOTATION_LIBRARY_LIMITS, QUOTATION_LIMITS } from '../../../shared/quotations';
import { DEFAULT_DOCUMENT_CUSTOMIZATION } from '../../constants/defaultDocumentCustomization';
import { classifyTariffMatrix } from '../../data/factoryTariffMatrixVersions';
import { compactAgentActivity } from '../agentActivity/compactActivity';
import { DEFAULT_SIMULATION_SETTINGS } from '../defaultSimulationSettings';
import { generateDuplicateProjectIdentifiers } from '../initialData';
import { normalizeCompanyProfiles } from '../persistence/companyProfiles';
import { MAX_AGENT_ACTIVITY } from '../slices/agentSlice';
import { emptyWorkspace, type OrganizationWorkspace } from './organizationWorkspace';

/** Marca visible de la copia. La hidratación solo limpia «(Copia)»; `cleanClientName` quita esta al imprimir. */
export const LOCAL_COPY_MARK = ' (copia local)';
const NAME_LIMIT = 255;

type Full = Required<OrganizationWorkspace>;
type Item = { id: string; version?: number; baseVersion?: number; updatedAt?: string };
type Side = 'primary' | 'secondary';

const marked = (name: string | undefined, max = Infinity): string => `${(name || '').slice(0, max - LOCAL_COPY_MARK.length)}${LOCAL_COPY_MARK}`;

/** JSON con las claves ordenadas y sin `undefined`: igual para el mismo contenido recién creado o leído del disco. */
const canonicalJson = (value: unknown): string => JSON.stringify(value, (_key, current) =>
  current && typeof current === 'object' && !Array.isArray(current)
    ? Object.fromEntries(Object.entries(current).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
    : current);

/** Contenido de un registro sin identidad de sincronización ni sellos de tiempo. */
const META = new Set(['version', 'baseVersion', 'syncStatus', 'syncServerUrl', 'organizationId', 'updatedAt', 'lastModifiedAt', 'lastModifiedBy', 'deletedAt', 'deletedBy', 'pendingCanonicalAck', 'confirmedLocalOnly', 'discardLocalOnly', 'number']);
const contentOf = (item: object): string => canonicalJson(Object.fromEntries(Object.entries(item).filter(([key]) => !META.has(key))));

/** Id con forma de UUID derivado de un texto (cuatro FNV-1a de 32 bits con semillas distintas). Identifica; no es criptográfico. */
function derivedUuid(text: string): string {
  const hashes = [0x811c9dc5, 0x01234567, 0x89abcdef, 0x5bd1e995];
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    for (let h = 0; h < 4; h++) hashes[h] = Math.imul(hashes[h] ^ (code + h), 0x01000193) >>> 0;
  }
  const hex = hashes.map((hash) => hash.toString(16).padStart(8, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20)}`;
}

const serverVersion = (item: Item): number => item.baseVersion ?? item.version ?? 0;
const newest = <T extends Item>(a: T, b: T): Side => {
  const difference = serverVersion(b) - serverVersion(a);
  return difference > 0 || (difference === 0 && (b.updatedAt ?? '') > (a.updatedAt ?? '')) ? 'secondary' : 'primary';
};

interface CollectionInput<T extends Item> {
  items: readonly T[];
  /** Tiene cambios de este equipo que el servidor no ha confirmado. */
  dirty: (item: T) => boolean;
  /** Ids con un borrado (pendiente o ya conocido) en ese espacio. */
  deleted: ReadonlySet<string>;
}

interface MergedCollection<T> {
  items: T[];
  /** De qué espacio salió cada registro: su cola y su conflicto viajan con él. */
  source: Map<string, Side>;
  /** Id del secundario → id de su copia, cuando los dos tenían cambios distintos. */
  copies: Map<string, string>;
  /** Borrados que se retiran: el otro espacio tenía cambios sin sincronizar de ese registro. */
  revived: Set<string>;
}

function mergeCollection<T extends Item>(
  prefix: string,
  primary: CollectionInput<T>,
  secondary: CollectionInput<T>,
  makeCopy: (item: T, id: string, merged: T[]) => T,
  /** Con cambios en los dos: `true` si el id debe quedarse en el secundario (el principal está en la papelera). */
  prefersSecondary: (a: T, b: T) => boolean = () => false,
): MergedCollection<T> {
  const others = new Map(secondary.items.map((item) => [item.id, item]));
  const source = new Map<string, Side>();
  const copies = new Map<string, string>();
  const revived = new Set<string>();
  const items: T[] = [];
  const pendingCopies: T[] = [];
  const keep = (item: T, side: Side) => { items.push(item); source.set(item.id, side); };
  for (const a of primary.items) {
    const b = others.get(a.id);
    others.delete(a.id);
    if (!b) {
      if (!secondary.deleted.has(a.id)) keep(a, 'primary');
      else if (primary.dirty(a)) { revived.add(a.id); keep(a, 'primary'); }
      continue;
    }
    const dirtyA = primary.dirty(a);
    const dirtyB = secondary.dirty(b);
    if (!dirtyA || !dirtyB || contentOf(a) === contentOf(b)) {
      const side: Side = dirtyA === dirtyB ? newest(a, b) : dirtyA ? 'primary' : 'secondary';
      keep(side === 'primary' ? a : b, side);
      continue;
    }
    const swap = prefersSecondary(a, b);
    keep(swap ? b : a, swap ? 'secondary' : 'primary');
    pendingCopies.push(swap ? a : b);
  }
  for (const b of secondary.items) {
    if (!others.has(b.id)) continue;
    if (!primary.deleted.has(b.id)) keep(b, 'secondary');
    else if (secondary.dirty(b)) { revived.add(b.id); keep(b, 'secondary'); }
  }
  for (const item of pendingCopies) {
    const id = `${prefix}-${derivedUuid(`${prefix}|${item.id}|${contentOf(item)}`)}`;
    copies.set(item.id, id);
    // Ya estaba: la misma fusión corrió antes sobre este espacio.
    if (!items.some((existing) => existing.id === id)) items.push(makeCopy(item, id, items));
  }
  return { items, source, copies, revived };
}

/** Registros por id (cola de cambios, conflictos): cada uno del espacio del que salió su registro. */
function byId<V>(primary: Record<string, V>, secondary: Record<string, V>, merged: MergedCollection<{ id: string }>): Record<string, V> {
  const next: Record<string, V> = {};
  for (const id of new Set([...Object.keys(primary), ...Object.keys(secondary)])) {
    const side = merged.source.get(id);
    const value = side ? (side === 'primary' ? primary : secondary)[id] : primary[id] ?? secondary[id];
    if (value !== undefined) next[id] = value;
  }
  return next;
}

type Deletion = { id: string; baseVersion: number };
/** Órdenes de borrado de los dos espacios, una por registro (la de la versión más alta), sin las que se retiran. */
function mergeDeletions<D extends Deletion>(primary: readonly D[], secondary: readonly D[], revived: ReadonlySet<string>, key: (command: D) => string = (command) => command.id): D[] {
  const next = new Map<string, D>();
  for (const command of [...primary, ...secondary]) {
    if (revived.has(command.id)) continue;
    const existing = next.get(key(command));
    if (!existing || command.baseVersion > existing.baseVersion) next.set(key(command), command);
  }
  return [...next.values()];
}

const idsOf = (items: readonly { id: string }[]): Set<string> => new Set(items.map((item) => item.id));

function unionById<T extends { id: string }>(primary: readonly T[], secondary: readonly T[]): T[] {
  const seen = idsOf(primary);
  return [...primary, ...secondary.filter((item) => !seen.has(item.id))];
}

/** Alta nueva para la API: la copia nunca hereda conflictos ni rechazos del original. */
const newChange = (ownerId?: string) => ({ revision: globalThis.crypto.randomUUID(), ...(ownerId ? { ownerId } : {}), baseVersion: 0 });

/** Añade el alta de cada copia que aún no la tenga, con el dueño del cambio original. */
function withCopyChanges<C extends { ownerId?: string }>(changes: Record<string, C>, originals: readonly Record<string, C>[], merged: MergedCollection<{ id: string }>, added: ReadonlySet<string>): Record<string, C> {
  if (!merged.copies.size) return changes;
  const next = { ...changes };
  for (const [from, to] of merged.copies) {
    if (next[to] || !added.has(to)) continue;
    const loser = originals[merged.source.get(from) === 'primary' ? 1 : 0][from];
    next[to] = newChange(loser?.ownerId) as unknown as C;
  }
  return next;
}

const addedCopies = (merged: MergedCollection<{ id: string }>, ...sides: readonly (readonly { id: string }[])[]): Set<string> => {
  const before = new Set(sides.flatMap((items) => items.map((item) => item.id)));
  return new Set([...merged.copies.values()].filter((id) => !before.has(id)));
};

/** Un archivo antiguo puede no traer todas las colecciones; lo que falta es lo de un espacio vacío. */
function complete(workspace: OrganizationWorkspace): Full {
  const defined = Object.fromEntries(Object.entries(workspace).filter(([, value]) => value !== undefined && value !== null));
  return { ...emptyWorkspace(), ...defined } as Full;
}

/** Ajuste de un solo valor: el del principal, salvo que siga siendo el de fábrica. */
const customized = <T>(primary: T, secondary: T, factory: T): T => (canonicalJson(primary) === canonicalJson(factory) ? secondary : primary);

function mergeTariffs(a: Full['tariffMatrix'], b: Full['tariffMatrix']): Full['tariffMatrix'] {
  if (classifyTariffMatrix(a) !== 'custom') return b;
  if (classifyTariffMatrix(b) !== 'custom') return a;
  return (b.lastUpdatedAt ?? '') > (a.lastUpdatedAt ?? '') ? b : a;
}

function mergeLibrary<T extends Item & { name: string; isDefault: boolean }>(prefix: string, a: LibraryCollectionState<T>, b: LibraryCollectionState<T>): LibraryCollectionState<T> {
  const input = (side: LibraryCollectionState<T>): CollectionInput<T> => ({ items: side.items, dirty: (item) => !!side.changes[item.id], deleted: idsOf(side.deletions) });
  const merged = mergeCollection(prefix, input(a), input(b), (item, id) => ({ ...item, id, name: marked(item.name, QUOTATION_LIBRARY_LIMITS.name), isDefault: false, version: 0, baseVersion: 0 }));
  return {
    items: merged.items,
    changes: withCopyChanges(byId(a.changes, b.changes, merged), [a.changes, b.changes], merged, addedCopies(merged, a.items, b.items)),
    deletions: mergeDeletions(a.deletions, b.deletions, merged.revived),
    cursor: null,
  };
}

/** Empresas: solo las de la organización vienen del servidor. Una local distinta en cada espacio se conserva como copia. */
function mergeCompanies(a: Full, b: Full): MergedCollection<CompanyProfile> {
  const IGNORED = new Set(['createdAt', 'isDefault', 'dataVersion']);
  const content = (company: CompanyProfile) => contentOf(Object.fromEntries(Object.entries(company).filter(([key, value]) => !IGNORED.has(key) && value !== '')));
  const factory = content(DEFAULT_LOCAL_COMPANY);
  const input = (workspace: Full): CollectionInput<CompanyProfile & Item> => ({
    items: workspace.companies.map((company) => ({ ...company, version: company.organizationProfileVersion })),
    dirty: (company) => !company.organizationId && content(company) !== factory,
    deleted: new Set(),
  });
  // Las fechas no cuentan: la misma empresa guardada dos veces no se duplica.
  const sameDates = (side: CollectionInput<CompanyProfile & Item>, other: CollectionInput<CompanyProfile & Item>) => ({
    ...side,
    items: side.items.map((company) => {
      const twin = other.items.find((item) => item.id === company.id);
      return twin && content(twin) === content(company) ? twin : company;
    }),
  });
  const primary = input(a);
  const merged = mergeCollection('comp', primary, sameDates(input(b), primary), (company, id) => ({ ...company, id, name: marked(company.name), isDefault: false }));
  return { ...merged, items: merged.items.map(({ version: _version, ...company }: CompanyProfile & Item) => company) };
}

/** Fusiona `second` en `first` (el principal). Los dos llevan ya `scope` en sus claves, colas y conflictos. */
export function mergeEquivalentWorkspaces(first: OrganizationWorkspace, second: OrganizationWorkspace, scope: string): OrganizationWorkspace {
  const a = complete(first);
  const b = complete(second);
  const sides = [a, b] as const;

  const folderInput = (w: Full): CollectionInput<ProjectFolder> => ({ items: w.folders, dirty: (f) => !!w.folderChanges[f.id] || !serverVersion(f), deleted: idsOf(w.folderDeletionQueue) });
  const folders = mergeCollection('folder', folderInput(a), folderInput(b), ({ version: _version, ...f }, id) => ({ ...f, id, name: marked(f.name, NAME_LIMIT), baseVersion: 0 }));

  const clientInput = (w: Full): CollectionInput<ClientRecord> => ({ items: w.clients, dirty: (c) => !!w.clientChanges[c.id], deleted: idsOf(w.clientDeletionQueue) });
  const clients = mergeCollection('client', clientInput(a), clientInput(b), ({ version: _version, ...c }, id) => ({ ...c, id, name: marked(c.name, CLIENT_LIMITS.name), baseVersion: 0 }));

  const equipmentInput = (w: Full): CollectionInput<Full['equipmentCatalog'][number]> => ({
    items: w.equipmentCatalog, dirty: (e) => !!w.equipmentChanges[e.id],
    deleted: new Set([...w.deletedEquipmentIds, ...w.equipmentDeletionQueue.filter((c) => c.scope === scope).map((c) => c.id)]),
  });
  const equipment = mergeCollection('eq', equipmentInput(a), equipmentInput(b), (e, id) => ({ ...e, id, displayName: marked(e.displayName, NAME_LIMIT), version: 1, baseVersion: 0 }));
  const equipmentChanges = byId(a.equipmentChanges, b.equipmentChanges, equipment);
  for (const id of addedCopies(equipment, a.equipmentCatalog, b.equipmentCatalog)) equipmentChanges[id] = { ...newChange(), scope };

  const companies = mergeCompanies(a, b);

  /** Referencias de un registro pendiente del secundario a lo que allí se copió (el original sigue siendo del principal). */
  const follow = (copies: Map<string, string>, id: string | undefined) => (id ? copies.get(id) ?? id : id);
  const relinkSpecs = (specs: ProjectSimulation['specs']): ProjectSimulation['specs'] => {
    if (!specs || !equipment.copies.size) return specs;
    const groups = <G extends { catalogItemId?: string }>(list: G[] | undefined) => list?.map((g) => (g.catalogItemId && equipment.copies.has(g.catalogItemId) ? { ...g, catalogItemId: equipment.copies.get(g.catalogItemId) } : g));
    return { ...specs, ...(specs.panels ? { panels: groups(specs.panels) } : {}), ...(specs.inverters ? { inverters: groups(specs.inverters) } : {}), ...(specs.batteries ? { batteries: groups(specs.batteries) } : {}) } as ProjectSimulation['specs'];
  };
  const isDirtyProject = (p: ProjectSimulation) => (p.syncStatus ? p.syncStatus !== 'synced' : !serverVersion(p));
  const projectInput = (w: Full): CollectionInput<ProjectSimulation> => ({ items: w.projects, dirty: isDirtyProject, deleted: idsOf(w.projectDeletionQueue.filter((c) => c.scope === scope)) });
  const projects = mergeCollection('proj', projectInput(a), projectInput(b), (p, id, merged) => {
    const identifiers = generateDuplicateProjectIdentifiers(p, merged);
    return {
      ...p, id, client: { ...p.client, name: marked(p.client?.name), projectId: identifiers.projectId, quoteNumber: identifiers.quoteNumber },
      // La API exige que los reportes nombren su propuesta y rechaza en un alta a un responsable dado de baja: la nota y los
      // reportes se conservan; el responsable se vuelve a elegir.
      ...(p.commercial ? { commercial: { ...p.commercial, ownerId: undefined, ownerName: undefined, ...(p.commercial.reports ? { reports: p.commercial.reports.map((report) => ({ ...report, projectId: id, ownerId: undefined })) } : {}) } } : {}),
      version: 1, baseVersion: 0, pendingCanonicalAck: undefined, syncStatus: 'pending' as const,
    };
  }, (x, y) => !!x.isDeleted && !y.isDeleted);
  /** De qué espacio viene un registro fusionado: el de su origen o, si es una copia, el contrario al que conservó el id. */
  const cameFromSecond = (merged: MergedCollection<{ id: string }>, id: string): boolean => {
    for (const [from, to] of merged.copies) if (to === id) return merged.source.get(from) === 'primary';
    return merged.source.get(id) === 'secondary';
  };
  const folderDeletionQueue = mergeDeletions(a.folderDeletionQueue, b.folderDeletionQueue, folders.revived);
  const clientDeletionQueue = mergeDeletions(a.clientDeletionQueue, b.clientDeletionQueue, clients.revived);
  const goneFolders = idsOf(folderDeletionQueue);
  const goneClients = idsOf(clientDeletionQueue);
  const mergedProjects = projects.items.map((item): ProjectSimulation => {
    if (!isDirtyProject(item)) return item;
    const p: ProjectSimulation = cameFromSecond(projects, item.id) ? {
      ...item, specs: relinkSpecs(item.specs),
      ...(item.folderId ? { folderId: follow(folders.copies, item.folderId) } : {}),
      ...(item.clientId ? { clientId: follow(clients.copies, item.clientId) } : {}),
      ...(item.companyProfileId ? { companyProfileId: follow(companies.copies, item.companyProfileId) } : {}),
    } : item;
    // Carpeta o cliente que el otro espacio borró: la propuesta pierde solo el enlace, como al borrarlos (la API lo rechazaría).
    const folderGone = !!p.folderId && goneFolders.has(p.folderId) && !folders.source.has(p.folderId);
    const clientGone = !!p.clientId && goneClients.has(p.clientId) && !clients.source.has(p.clientId);
    return folderGone || clientGone ? { ...p, ...(folderGone ? { folderId: undefined } : {}), ...(clientGone ? { clientId: undefined } : {}) } : p;
  });

  const quotationInput = (w: Full): CollectionInput<QuotationRecord> => ({ items: w.quotations, dirty: (q) => !!w.quotationChanges[q.id], deleted: idsOf(w.quotationDeletionQueue) });
  // Como «Conservar la mía» de una borrada en el servidor: borrador nuevo, sin número (lo asigna la API).
  const quotations = mergeCollection('quotation', quotationInput(a), quotationInput(b), ({ confirmedLocalOnly: _confirmed, discardLocalOnly: _discard, ...q }, id) => ({ ...q, id, number: null, status: 'draft' as const, projectLabel: marked(q.projectLabel, QUOTATION_LIMITS.label).trim(), version: 0, baseVersion: 0 }));
  const quotationChanges = withCopyChanges(byId(a.quotationChanges, b.quotationChanges, quotations), [a.quotationChanges, b.quotationChanges], quotations, addedCopies(quotations, a.quotations, b.quotations));
  const mergedQuotations = quotations.items.map((q) => (!cameFromSecond(quotations, q.id) || !quotationChanges[q.id] ? q : {
    ...q,
    ...(q.folderId ? { folderId: follow(folders.copies, q.folderId) } : {}),
    ...(q.clientId ? { clientId: follow(clients.copies, q.clientId) } : {}),
    ...(q.sourceProjectId ? { sourceProjectId: follow(projects.copies, q.sourceProjectId) } : {}),
  }));

  // Historial: los puntos de los dos espacios; el de una propuesta copiada viaja con su copia.
  const snapshotsByProject: Full['snapshotsByProject'] = {};
  for (const [index, side] of sides.entries()) {
    for (const [id, snapshots] of Object.entries(side.snapshotsByProject)) {
      const copy = projects.copies.get(id);
      const owner = copy && cameFromSecond(projects, copy) === (index === 1) ? copy : id;
      const own = owner === id ? snapshots : snapshots.map((s) => ({ ...s, projectId: owner, data: { ...s.data, id: owner } }));
      snapshotsByProject[owner] = unionById(snapshotsByProject[owner] ?? [], own).sort((x, y) => (y.createdAt ?? '').localeCompare(x.createdAt ?? ''));
    }
  }

  const projectConflicts: Full['projectConflicts'] = {};
  for (const [index, side] of sides.entries()) {
    for (const [key, conflict] of Object.entries(side.projectConflicts)) {
      const source = conflict.scope === scope ? projects.source.get(conflict.projectId) : undefined;
      if (source ? source === (index ? 'secondary' : 'primary') : !projectConflicts[key]) projectConflicts[key] = conflict;
    }
  }

  const proposalPriceLive: Full['proposalPriceLive'] = {};
  for (const [index, side] of sides.entries()) {
    for (const [key, observationId] of Object.entries(side.proposalPriceLive)) {
      const split = key.lastIndexOf('|');
      const projectId = key.slice(0, split);
      const equipmentId = key.slice(split + 1);
      const copy = projects.copies.get(projectId);
      if (copy && cameFromSecond(projects, copy) === (index === 1)) proposalPriceLive[`${copy}|${index ? follow(equipment.copies, equipmentId) : equipmentId}`] = observationId;
      else if (proposalPriceLive[key] === undefined || projects.source.get(projectId) === 'secondary') proposalPriceLive[key] = observationId;
    }
  }

  // Actividad del asistente: la de una propuesta copiada apunta a su copia, para que deshacer actúe sobre ella.
  const activityOf = (side: Full, isSecond: boolean) => side.agentActivity.map((entry) => {
    const copy = projects.copies.get(entry.targetId) ?? (entry.subject ? projects.copies.get(entry.subject.proposalId) : undefined);
    if (!copy || cameFromSecond(projects, copy) !== isSecond) return entry;
    return { ...entry, ...(entry.targetType === 'project' ? { targetId: copy } : {}), ...(entry.subject ? { subject: { ...entry.subject, proposalId: copy } } : {}) };
  });
  const agentActivity = compactAgentActivity(unionById(activityOf(a, false), activityOf(b, true)).sort((x, y) => (y.at ?? '').localeCompare(x.at ?? '')).slice(0, MAX_AGENT_ACTIVITY));

  const genericPrices = { ...b.genericPrices };
  for (const [id, info] of Object.entries(a.genericPrices)) if (!genericPrices[id] || genericPrices[id].observedAt <= info.observedAt) genericPrices[id] = info;

  const quotationNumberCounters = { ...a.quotationNumberCounters };
  for (const [year, count] of Object.entries(b.quotationNumberCounters)) quotationNumberCounters[year] = Math.max(quotationNumberCounters[year] ?? 0, count);

  const documentTemplatesByCompany = { ...b.documentTemplatesByCompany, ...a.documentTemplatesByCompany };
  for (const [from, to] of companies.copies) if (b.documentTemplatesByCompany[from]) documentTemplatesByCompany[to] = b.documentTemplatesByCompany[from];

  const isKnownCompany = (id: string) => companies.items.some((company) => company.id === id);
  const activeCompanyId = a.activeCompanyId !== DEFAULT_LOCAL_COMPANY.id && isKnownCompany(a.activeCompanyId) ? a.activeCompanyId
    : isKnownCompany(b.activeCompanyId) ? b.activeCompanyId : a.activeCompanyId;
  const { activeCompanyId: _a, ...profileA } = a.localUserProfile;
  const { activeCompanyId: _b, ...profileB } = b.localUserProfile;
  const { activeCompanyId: _f, ...factoryProfile } = DEFAULT_LOCAL_USER;

  const present = idsOf(equipment.items);
  const isVisible = (id: string) => mergedProjects.some((p) => p.id === id && !p.isDeleted);
  return {
    projects: mergedProjects,
    activeProjectId: [a.activeProjectId, b.activeProjectId].find((id) => !!id && isVisible(id)) ?? mergedProjects.find((p) => !p.isDeleted)?.id ?? '',
    folders: folders.items,
    folderChanges: withCopyChanges(byId(a.folderChanges, b.folderChanges, folders), [a.folderChanges, b.folderChanges], folders, addedCopies(folders, a.folders, b.folders)),
    folderDeletionQueue,
    clients: clients.items,
    clientChanges: withCopyChanges(byId(a.clientChanges, b.clientChanges, clients), [a.clientChanges, b.clientChanges], clients, addedCopies(clients, a.clients, b.clients)),
    clientDeletionQueue,
    quotations: mergedQuotations,
    quotationChanges,
    quotationDeletionQueue: mergeDeletions(a.quotationDeletionQueue, b.quotationDeletionQueue, quotations.revived),
    quotationSyncCursor: null,
    quotationNumberCounters,
    quotationLibrary: {
      templates: mergeLibrary('qtemplate', a.quotationLibrary.templates, b.quotationLibrary.templates),
      signatures: mergeLibrary('qsignature', a.quotationLibrary.signatures, b.quotationLibrary.signatures),
    },
    equipmentCatalog: equipment.items,
    deletedEquipmentIds: [...new Set([...a.deletedEquipmentIds, ...b.deletedEquipmentIds])].filter((id) => !present.has(id)),
    equipmentChanges,
    equipmentDeletionQueue: mergeDeletions(a.equipmentDeletionQueue, b.equipmentDeletionQueue, equipment.revived, (c) => `${c.scope}|${c.id}`),
    equipmentConflicts: byId(a.equipmentConflicts, b.equipmentConflicts, equipment),
    snapshotsByProject,
    projectDeletionQueue: mergeDeletions(a.projectDeletionQueue, b.projectDeletionQueue, projects.revived, (c) => `${c.scope}|${c.id}`),
    projectConflicts,
    tariffMatrix: mergeTariffs(a.tariffMatrix, b.tariffMatrix),
    defaultSimulationSettings: customized(a.defaultSimulationSettings, b.defaultSimulationSettings, DEFAULT_SIMULATION_SETTINGS),
    defaultDocumentCustomization: customized(a.defaultDocumentCustomization, b.defaultDocumentCustomization, DEFAULT_DOCUMENT_CUSTOMIZATION),
    documentTemplatesByCompany,
    companies: normalizeCompanyProfiles(companies.items),
    activeCompanyId,
    localUserProfile: { ...customized(profileA, profileB, factoryProfile), activeCompanyId },
    agentActivity,
    projectSyncCursor: null,
    genericPrices,
    pricePending: { observations: unionById(a.pricePending.observations, b.pricePending.observations), voids: unionById(a.pricePending.voids, b.pricePending.voids) },
    proposalPriceLive,
    knownAccount: a.knownAccount ?? b.knownAccount,
    lastAccountId: a.lastAccountId ?? b.lastAccountId,
  };
}
