/**
 * Fusión de dos espacios de trabajo de la MISMA organización y el MISMO servidor, guardados bajo dos formas de su URL
 * (`https://SolarSim…` y `https://solarsim…`). Pura: no muta sus entradas ni toca la red. La usa la hidratación al fijar el
 * servidor (`src/store/persistence/equivalentServerScopes.ts`); la regla está en docs/WEB_RUNTIME.md.
 *
 * Por `id`, en cada colección:
 *  - solo está en un espacio: se conserva;
 *  - en los dos y solo uno tiene cambios sin sincronizar (pendiente o en conflicto): gana ese, con su cola y su conflicto;
 *  - en los dos, ambos con cambios sin sincronizar: contenido igual (con las referencias resueltas) ⇒ uno solo; igual salvo
 *    que su propuesta enlazada solo sigue viva en un espacio ⇒ el de ese; distinto ⇒ el del espacio principal conserva el id y
 *    el otro queda como copia pendiente con id nuevo y la marca «(copia local)»;
 *  - en los dos y ninguno con cambios: la versión más alta del servidor;
 *  - borrado pendiente en uno: gana si el otro no tiene cambios; si los tiene, se conserva la edición y se retira el borrado.
 *
 * Cada registro con cambios sin sincronizar resuelve sus referencias por id con el mapa de identidades de SU espacio de origen
 * (`workspaceReferences.ts`) y solo después se compara y se fusiona: una cotización sigue a la propuesta, la firma y los
 * equipos que tenía en su lado, conserve quien conserve el id. Un registro sin cambios no se toca: nombra documentos del
 * servidor. Orden: primero lo referenciado, después quien referencia.
 *
 * El id de la copia sale de su contenido: repetir la fusión (guardado que no llegó al disco) da la misma copia, no otra más.
 * Los cursores quedan en `null`: la siguiente descarga es completa.
 *
 * No mira de quién es cada cambio: quien la llama separa antes lo de cuentas distintas (`splitAccountPending`).
 */
import type { CompanyProfile, ProjectFolder, ProjectSimulation } from '../../types';
import type { ClientRecord } from '../../types/client';
import type { QuotationRecord } from '../../types/quotation';
import type { LibraryCollectionState } from '../../types/quotationLibrary';
import { DEFAULT_LOCAL_COMPANY, DEFAULT_LOCAL_USER } from '../../types/companyProfile';
import { resolveGroupCatalogItem } from '../../utils/equipmentGroups';
import { CLIENT_LIMITS } from '../../../shared/clients';
import { QUOTATION_LIBRARY_LIMITS, QUOTATION_LIMITS, defaultQuotationSignature } from '../../../shared/quotations';
import { DEFAULT_DOCUMENT_CUSTOMIZATION } from '../../constants/defaultDocumentCustomization';
import { classifyTariffMatrix } from '../../data/factoryTariffMatrixVersions';
import { compactAgentActivity } from '../agentActivity/compactActivity';
import { digestFingerprint, fingerprint, matchesFingerprint } from '../agentActivity/undoFingerprint';
import { DEFAULT_SIMULATION_SETTINGS } from '../defaultSimulationSettings';
import { generateDuplicateProjectIdentifiers } from '../initialData';
import { normalizeCompanyProfiles } from '../persistence/companyProfiles';
import { MAX_AGENT_ACTIVITY } from '../slices/agentSlice';
import type { PendingPriceObservation } from '../slices/equipmentPriceSlice';
import { emptyWorkspace, type OrganizationWorkspace } from './organizationWorkspace';
import {
  ACTIVITY_REFERENCES, CONFLICT_REFERENCES, OBSERVATION_REFERENCES, PROJECT_REFERENCES, QUOTATION_REFERENCES, SNAPSHOT_REFERENCES, TEMPLATE_REFERENCES,
  mapReferences, type ResolveId, type WorkspaceEntity,
} from './workspaceReferences';

/** Marca visible de la copia. La hidratación solo limpia «(Copia)»; `cleanClientName` quita esta al imprimir. */
export const LOCAL_COPY_MARK = ' (copia local)';
const NAME_LIMIT = 255;

type Full = Required<OrganizationWorkspace>;
type Item = { id: string; version?: number; baseVersion?: number; updatedAt?: string };
const SIDES = ['primary', 'secondary'] as const;
type Side = (typeof SIDES)[number];
type BySide<T> = Record<Side, T>;

const marked = (name: string | undefined, max = Infinity): string => `${(name || '').slice(0, max - LOCAL_COPY_MARK.length)}${LOCAL_COPY_MARK}`;

/** JSON con las claves ordenadas y sin `undefined`: igual para el mismo contenido recién creado o leído del disco. */
const canonicalJson = (value: unknown): string => JSON.stringify(value, (_key, current) =>
  current && typeof current === 'object' && !Array.isArray(current)
    ? Object.fromEntries(Object.entries(current).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
    : current);

/** Contenido de un registro sin identidad de sincronización ni sellos de tiempo. */
const META = new Set(['version', 'baseVersion', 'syncStatus', 'syncServerUrl', 'organizationId', 'updatedAt', 'lastModifiedAt', 'lastModifiedBy', 'deletedAt', 'deletedBy', 'pendingCanonicalAck', 'confirmedLocalOnly', 'discardLocalOnly', 'number']);
const contents = new WeakMap<object, string>();
/** Se recuerda por objeto: la fusión no muta nada y las pasadas de propuestas comparan los mismos documentos. */
const contentOf = (item: object): string => {
  let content = contents.get(item);
  if (content === undefined) contents.set(item, (content = canonicalJson(Object.fromEntries(Object.entries(item).filter(([key]) => !META.has(key))))));
  return content;
};

/** Id con forma de UUID derivado de un texto (cuatro FNV-1a de 32 bits con semillas distintas). Identifica; no es criptográfico. */
export function derivedUuid(text: string): string {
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

/** Id de la copia de un registro. Del contenido guardado, no del resuelto: no depende de qué más se haya copiado. */
const copyIdOf = (prefix: string, raw: Item): string => `${prefix}-${derivedUuid(`${prefix}|${raw.id}|${contentOf(raw)}`)}`;

interface CollectionInput<T extends Item> {
  items: readonly T[];
  /** Tiene cambios de este equipo que el servidor no ha confirmado. */
  dirty: (item: T) => boolean;
  /** Ids con un borrado (pendiente o ya conocido) en ese espacio. */
  deleted: ReadonlySet<string>;
  /** Registro con cambios y sus referencias ya resueltas en ese espacio (los registros sin cambios no pasan por aquí). */
  resolve?: (item: T) => T;
  /** Enlaces del documento a propuestas, y el documento sin ellos. */
  links?: (item: T) => { ids: (string | null | undefined)[]; rest: object };
  /** Propuestas que tras fusionar están en la papelera. */
  trashed?: ReadonlySet<string>;
}

/**
 * El mismo documento con los mismos enlaces guardados, y solo en un espacio lo enlazado acabó en la papelera (o perdió por
 * eso el enlace): devuelve el espacio donde sigue vivo. Con cualquier otra diferencia, `undefined`: se conservan los dos.
 */
function onlyLiveSide<T extends Item>(primary: CollectionInput<T>, secondary: CollectionInput<T>, a: T, b: T, finalA: T, finalB: T): Side | undefined {
  const { links } = primary;
  if (!links || links(a).ids.join('|') !== links(b).ids.join('|')) return undefined;
  const dead = (input: CollectionInput<T>, raw: T, resolved: T) => {
    const now = links(resolved).ids;
    return links(raw).ids.some((id, index) => !!id && (!now[index] || !!input.trashed?.has(now[index])));
  };
  const deadA = dead(primary, a, finalA);
  if (deadA === dead(secondary, b, finalB) || contentOf(links(finalA).rest) !== contentOf(links(finalB).rest)) return undefined;
  return deadA ? 'secondary' : 'primary';
}

interface MergedCollection<T> {
  items: T[];
  /** De qué espacio salió cada registro: su cola y su conflicto viajan con él. */
  source: Map<string, Side>;
  /** Por espacio: id que tenía allí → id de su copia, solo lo que perdió el id (cambios distintos en los dos). */
  moved: BySide<Map<string, string>>;
  /** Borrados que se retiran: el otro espacio tenía cambios sin sincronizar de ese registro. */
  revived: Set<string>;
}

function mergeCollection<T extends Item>(
  prefix: string,
  primary: CollectionInput<T>,
  secondary: CollectionInput<T>,
  makeCopy: (item: T, id: string, merged: T[], side: Side) => T,
  /** Con cambios en los dos: `true` si el id debe quedarse en el secundario (el principal está en la papelera). */
  prefersSecondary: (a: T, b: T) => boolean = () => false,
  /** Ids que se quedan en dos documentos aunque su contenido resuelto coincida. */
  apart: ReadonlySet<string> = new Set(),
): MergedCollection<T> {
  const others = new Map(secondary.items.map((item) => [item.id, item]));
  const source = new Map<string, Side>();
  const moved: BySide<Map<string, string>> = { primary: new Map(), secondary: new Map() };
  const revived = new Set<string>();
  const items: T[] = [];
  const losers: { raw: T; resolved: T; side: Side }[] = [];
  const keep = (item: T, side: Side) => { items.push(item); source.set(item.id, side); };
  const resolved = (input: CollectionInput<T>, item: T) => (input.resolve && input.dirty(item) ? input.resolve(item) : item);
  for (const a of primary.items) {
    const b = others.get(a.id);
    others.delete(a.id);
    const finalA = resolved(primary, a);
    if (!b) {
      if (!secondary.deleted.has(a.id)) keep(finalA, 'primary');
      else if (primary.dirty(a)) { revived.add(a.id); keep(finalA, 'primary'); }
      continue;
    }
    const finalB = resolved(secondary, b);
    const dirtyA = primary.dirty(a);
    const dirtyB = secondary.dirty(b);
    // Se compara lo resuelto: el mismo documento guardado puede acabar nombrando cosas distintas en cada espacio.
    if (!dirtyA || !dirtyB || (!apart.has(a.id) && contentOf(finalA) === contentOf(finalB))) {
      const side: Side = dirtyA === dirtyB ? newest(a, b) : dirtyA ? 'primary' : 'secondary';
      keep(side === 'primary' ? finalA : finalB, side);
      continue;
    }
    const live = apart.has(a.id) ? undefined : onlyLiveSide(primary, secondary, a, b, finalA, finalB);
    if (live) {
      keep(live === 'primary' ? finalA : finalB, live);
      continue;
    }
    const swap = prefersSecondary(a, b);
    keep(swap ? finalB : finalA, swap ? 'secondary' : 'primary');
    losers.push(swap ? { raw: a, resolved: finalA, side: 'primary' } : { raw: b, resolved: finalB, side: 'secondary' });
  }
  for (const b of secondary.items) {
    if (!others.has(b.id)) continue;
    const finalB = resolved(secondary, b);
    if (!primary.deleted.has(b.id)) keep(finalB, 'secondary');
    else if (secondary.dirty(b)) { revived.add(b.id); keep(finalB, 'secondary'); }
  }
  for (const { raw, resolved: item, side } of losers) {
    const id = copyIdOf(prefix, raw);
    moved[side].set(raw.id, id);
    // Ya estaba: la misma fusión corrió antes sobre este espacio.
    if (!items.some((existing) => existing.id === id)) items.push(makeCopy(item, id, items, side));
  }
  return { items, source, moved, revived };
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

const copyIds = (merged: MergedCollection<{ id: string }>): string[] => SIDES.flatMap((side) => [...merged.moved[side].values()]);

/** Añade el alta de cada copia que aún no la tenga, con el dueño del cambio original. */
function withCopyChanges<C extends { ownerId?: string }>(changes: Record<string, C>, originals: BySide<Record<string, C>>, merged: MergedCollection<{ id: string }>, added: ReadonlySet<string>): Record<string, C> {
  const next = { ...changes };
  for (const side of SIDES) for (const [from, to] of merged.moved[side])
    if (!next[to] && added.has(to)) next[to] = newChange(originals[side][from]?.ownerId) as unknown as C;
  return next;
}

const addedCopies = (merged: MergedCollection<{ id: string }>, ...sides: readonly (readonly { id: string }[])[]): Set<string> => {
  const before = new Set(sides.flatMap((items) => items.map((item) => item.id)));
  return new Set(copyIds(merged).filter((id) => !before.has(id)));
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

type LibraryItem = Item & { name: string; isDefault: boolean };
function mergeLibrary<T extends LibraryItem>(prefix: string, a: LibraryCollectionState<T>, b: LibraryCollectionState<T>, resolve: (side: Side) => (item: T) => T = () => (item) => item): { state: LibraryCollectionState<T>; merged: MergedCollection<T> } {
  const input = (from: LibraryCollectionState<T>, side: Side): CollectionInput<T> => ({ items: from.items, dirty: (item) => !!from.changes[item.id], deleted: idsOf(from.deletions), resolve: resolve(side) });
  const deletions = (from: LibraryCollectionState<T>, side: Side) => from.deletions.map((command) => (command.record ? { ...command, record: resolve(side)(command.record) } : command));
  const merged = mergeCollection(prefix, input(a, 'primary'), input(b, 'secondary'), (item, id) => ({ ...item, id, name: marked(item.name, QUOTATION_LIBRARY_LIMITS.name), isDefault: false, version: 0, baseVersion: 0 }));
  return { merged, state: {
    items: merged.items,
    changes: withCopyChanges(byId(a.changes, b.changes, merged), { primary: a.changes, secondary: b.changes }, merged, addedCopies(merged, a.items, b.items)),
    deletions: mergeDeletions(deletions(a, 'primary'), deletions(b, 'secondary'), merged.revived),
    cursor: null,
  } };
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
export const mergeEquivalentWorkspaces = (first: OrganizationWorkspace, second: OrganizationWorkspace, scope: string): Full =>
  mergeWorkspacesWithIds(first, second, scope).workspace;

/** La misma fusión y, por espacio, en qué id acabó cada registro: para lo que se guarda fuera de él y lo nombra (`accountPending`). */
export function mergeWorkspacesWithIds(first: OrganizationWorkspace, second: OrganizationWorkspace, scope: string): { workspace: Full; finalId: BySide<ResolveId> } {
  const a = complete(first);
  const b = complete(second);
  const from: BySide<Full> = { primary: a, secondary: b };

  // ── Identidades: por lado y entidad, id original → id final. Cada colección añade las suyas al fusionarse.
  const moved: BySide<Partial<Record<WorkspaceEntity, Map<string, string>>>> = { primary: {}, secondary: {} };
  const register = (entity: WorkspaceEntity, merged: MergedCollection<{ id: string }>) => { for (const side of SIDES) moved[side][entity] = merged.moved[side]; };
  const resolver = (side: Side): ResolveId => (entity, id) => moved[side][entity]?.get(id) ?? id;
  /** La misma transformación en los registros de un espacio, dicha una vez. */
  const bothSides = <T>(make: (side: Side) => T): BySide<T> => ({ primary: make('primary'), secondary: make('secondary') });

  // ── Lo que no referencia a nadie.
  const folderInput = (w: Full): CollectionInput<ProjectFolder> => ({ items: w.folders, dirty: (f) => !!w.folderChanges[f.id] || !serverVersion(f), deleted: idsOf(w.folderDeletionQueue) });
  const folders = mergeCollection('folder', folderInput(a), folderInput(b), ({ version: _version, ...f }, id) => ({ ...f, id, name: marked(f.name, NAME_LIMIT), baseVersion: 0 }));
  register('folder', folders);

  const clientInput = (w: Full): CollectionInput<ClientRecord> => ({ items: w.clients, dirty: (c) => !!w.clientChanges[c.id], deleted: idsOf(w.clientDeletionQueue) });
  const clients = mergeCollection('client', clientInput(a), clientInput(b), ({ version: _version, ...c }, id) => ({ ...c, id, name: marked(c.name, CLIENT_LIMITS.name), baseVersion: 0 }));
  register('client', clients);

  const equipmentInput = (w: Full): CollectionInput<Full['equipmentCatalog'][number]> => ({
    items: w.equipmentCatalog, dirty: (e) => !!w.equipmentChanges[e.id],
    deleted: new Set([...w.deletedEquipmentIds, ...w.equipmentDeletionQueue.filter((c) => c.scope === scope).map((c) => c.id)]),
  });
  const equipment = mergeCollection('eq', equipmentInput(a), equipmentInput(b), (e, id) => ({ ...e, id, displayName: marked(e.displayName, NAME_LIMIT), version: 1, baseVersion: 0 }));
  register('equipment', equipment);
  const equipmentChanges = byId(a.equipmentChanges, b.equipmentChanges, equipment);
  for (const id of addedCopies(equipment, a.equipmentCatalog, b.equipmentCatalog)) equipmentChanges[id] = { ...newChange(), scope };

  const companies = mergeCompanies(a, b);
  register('company', companies);

  // ── Biblioteca de cotizaciones: las plantillas nombran una firma.
  const signatures = mergeLibrary('qsignature', a.quotationLibrary.signatures, b.quotationLibrary.signatures);
  register('signature', signatures.merged);
  const templates = mergeLibrary('qtemplate', a.quotationLibrary.templates, b.quotationLibrary.templates, (side) => (t) => mapReferences(t, TEMPLATE_REFERENCES, resolver(side)));
  register('template', templates.merged);

  // ── Propuestas.
  const folderDeletionQueue = mergeDeletions(a.folderDeletionQueue, b.folderDeletionQueue, folders.revived);
  const clientDeletionQueue = mergeDeletions(a.clientDeletionQueue, b.clientDeletionQueue, clients.revived);
  const goneFolders = new Set(folderDeletionQueue.map((c) => c.id).filter((id) => !folders.source.has(id)));
  const goneClients = new Set(clientDeletionQueue.map((c) => c.id).filter((id) => !clients.source.has(id)));
  /** Carpeta o cliente que el otro espacio borró: el documento pierde solo el enlace, como al borrarlos (la API lo rechazaría). */
  const withoutGone = <D extends { folderId?: string; clientId?: string }>(doc: D): D => {
    const folderGone = !!doc.folderId && goneFolders.has(doc.folderId);
    const clientGone = !!doc.clientId && goneClients.has(doc.clientId);
    return folderGone || clientGone ? { ...doc, ...(folderGone ? { folderId: undefined } : {}), ...(clientGone ? { clientId: undefined } : {}) } : doc;
  };
  /**
   * Un grupo sin `catalogItemId` también encuentra su equipo por su propio `id` o por el nombre exacto
   * (`resolveGroupCatalogItem`). Si ese equipo quedó como copia, el enlace se escribe: si no, resolvería al del otro espacio.
   */
  const linkCopiedEquipment = (side: Side, specs: ProjectSimulation['specs']): ProjectSimulation['specs'] => {
    const copied = moved[side].equipment;
    if (!specs || !copied?.size) return specs;
    const linked = <G extends { id?: string; catalogItemId?: string; manualModel?: boolean; brandModel?: string }>(groups: G[] | undefined, kind: 'panel' | 'inverter' | 'battery') => groups?.map((group) => {
      const copy = group.catalogItemId ? undefined : copied.get(resolveGroupCatalogItem(group, kind, from[side].equipmentCatalog)?.id ?? '');
      return copy ? { ...group, catalogItemId: copy } : group;
    });
    return { ...specs, ...(specs.panels ? { panels: linked(specs.panels, 'panel') } : {}), ...(specs.inverters ? { inverters: linked(specs.inverters, 'inverter') } : {}), ...(specs.batteries ? { batteries: linked(specs.batteries, 'battery') } : {}) };
  };
  /** Propuesta (o unas secciones suyas) con lo de su espacio; lo que se nombra a sí misma (reportes) sigue a `finalId`. */
  const resolveProject = <D extends Partial<ProjectSimulation>>(side: Side, doc: D, originalId: string, finalId: string): D => {
    const next = mapReferences(doc, PROJECT_REFERENCES, (entity, id) => (entity === 'project' && id === originalId ? finalId : resolver(side)(entity, id)));
    const specs = linkCopiedEquipment(side, next.specs as ProjectSimulation['specs']);
    return specs === next.specs ? next : { ...next, specs };
  };
  // ── Precios pendientes. La API compara el registro entero: con el mismo id y otro equipo, propuesta u origen responde
  // `conflict`, y el cliente lo daría por resuelto sin haberlo guardado (p. ej. si el servidor ya lo tenía y se perdió el
  // recibo). El que cambia de referencias es otro registro, con un id que sale del original y de lo que pasa a nombrar; el
  // que se reenvía igual conserva el suyo. Uno ya anulado en la cola tampoco cambia: nadie lo usa, y su anulación nombra ese id.
  const voidedPrices = bothSides((side) => idsOf(from[side].pricePending.voids));
  const movedPrice = (side: Side, entry: PendingPriceObservation): PendingPriceObservation => {
    if (voidedPrices[side].has(entry.id)) return entry;
    const next = mapReferences(entry, OBSERVATION_REFERENCES, resolver(side));
    return next === entry ? entry : { ...next, id: `po-${derivedUuid(`po|${entry.id}|${next.equipmentId}|${next.projectId ?? ''}|${next.derivedFromId ?? ''}`)}` };
  };
  /** Depende de las propuestas copiadas y las propuestas nombran precios: se recalcula en cada pasada de `mergeProjects`. */
  const registerPrices = () => {
    for (const side of SIDES) {
      const ids = new Map<string, string>();
      moved[side].price = ids;
      const queue = from[side].pricePending.observations;
      // Un genérico nombra el registro del que salió: se repite hasta que cada cadena está completa.
      for (let pass = 0, changed = true; changed && pass <= queue.length; pass++) {
        changed = false;
        for (const entry of queue) {
          const { id } = movedPrice(side, entry);
          if (id === (ids.get(entry.id) ?? entry.id)) continue;
          ids.set(entry.id, id);
          changed = true;
        }
      }
    }
  };

  const isDirtyProject = (p: ProjectSimulation) => (p.syncStatus ? p.syncStatus !== 'synced' : !serverVersion(p));
  /** Copias que están en la papelera: la API no admite enlazar una propuesta nueva con una borrada. */
  let trashedCopies = new Set<string>();
  /** Propuestas que se quedan en dos copias pase lo que pase (ver abajo, enlaces en ciclo). */
  const apart = new Set<string>();
  const withoutTrashedParent = (p: ProjectSimulation, trashed: (id: string) => boolean): ProjectSimulation =>
    (p.proposalLink?.parentId && trashed(p.proposalLink.parentId) ? { ...p, proposalLink: { ...p.proposalLink, parentId: null } } : p);
  const projectInput = (side: Side): CollectionInput<ProjectSimulation> => ({
    items: from[side].projects, dirty: isDirtyProject, deleted: idsOf(from[side].projectDeletionQueue.filter((c) => c.scope === scope)),
    resolve: (p) => withoutTrashedParent(withoutGone(resolveProject(side, p, p.id, p.id)), (id) => trashedCopies.has(id)),
    links: (p) => ({ ids: [p.proposalLink?.parentId], rest: p.proposalLink ? { ...p, proposalLink: { ...p.proposalLink, parentId: null } } : p }),
  });
  const mergeProjects = () => mergeCollection('proj', projectInput('primary'), projectInput('secondary'), (p, id, merged) => {
    const identifiers = generateDuplicateProjectIdentifiers(p, merged);
    return {
      ...withoutTrashedParent(p, (parent) => !!merged.find((item) => item.id === parent)?.isDeleted),
      id, client: { ...p.client, name: marked(p.client?.name), projectId: identifiers.projectId, quoteNumber: identifiers.quoteNumber },
      // La API exige que los reportes nombren su propuesta y rechaza en un alta a un responsable dado de baja: la nota y los
      // reportes se conservan; el responsable se vuelve a elegir.
      ...(p.commercial ? { commercial: { ...p.commercial, ownerId: undefined, ownerName: undefined, ...(p.commercial.reports ? { reports: p.commercial.reports.map((report) => ({ ...report, projectId: id, ownerId: undefined })) } : {}) } } : {}),
      version: 1, baseVersion: 0, pendingCanonicalAck: undefined, syncStatus: 'pending' as const,
    };
  }, (x, y) => !!x.isDeleted && !y.isDeleted, apart);
  // Las propuestas se enlazan entre sí (`proposalLink`): se repite con las identidades de la pasada anterior hasta que no
  // cambian. Cada pasada fija al menos un nivel de la cadena de principales. Si los enlaces de los dos espacios forman un
  // ciclo puede no haber punto fijo: al repetirse un estado (o con más pasadas que niveles posibles: varios ciclos a la vez
  // tardan en repetirlo), lo que se copie desde ahí se queda copiado. `apart` solo crece, así que termina siempre y con cada
  // enlace apuntando a un documento que existe.
  // También puede haber varios puntos fijos: si el principal ya trae copias de este secundario (se fusionó antes), se parte
  // de ellas y no de cero, para llegar al mismo resultado y no a otro con más copias.
  const projectsOfB = new Map(b.projects.map((p) => [p.id, p]));
  const copiesInA = new Map(a.projects.map((p) => [p.id, p]));
  const earlier = new Map<string, string>();
  for (const { id } of a.projects) {
    const other = projectsOfB.get(id);
    const copy = other && isDirtyProject(other) ? copiesInA.get(copyIdOf('proj', other)) : undefined;
    // Si el secundario también la trae, ya son dos documentos en los dos espacios: no hay nada que separar.
    if (!copy || projectsOfB.has(copy.id)) continue;
    earlier.set(id, copy.id);
    apart.add(id);
    if (copy.isDeleted) trashedCopies.add(copy.id);
  }
  moved.secondary.project = earlier;
  registerPrices();
  const stateOf = (ids: BySide<Map<string, string>>) => JSON.stringify([[...ids.primary], [...ids.secondary], [...trashedCopies]]);
  const levels = Math.max(a.projects.length, b.projects.length);
  const seen = new Set<string>();
  let projects = mergeProjects();
  for (let settled = stateOf({ primary: new Map(), secondary: earlier }), cyclic = false; ;) {
    register('project', projects);
    registerPrices();
    const copies = new Set(copyIds(projects));
    trashedCopies = new Set(projects.items.filter((p) => p.isDeleted && copies.has(p.id)).map((p) => p.id));
    const now = stateOf(projects.moved);
    if (now === settled) break;
    cyclic ||= seen.has(now) || seen.size > levels;
    if (cyclic) for (const side of SIDES) for (const id of projects.moved[side].keys()) apart.add(id);
    seen.add(now);
    settled = now;
    projects = mergeProjects();
  }

  // ── Cotizaciones.
  /**
   * Un borrador sin firma elegida imprime la predeterminada (`selectedQuotationSignature`). Si tras fusionar ya no es la de
   * su espacio, la suya queda elegida: nunca sale con la firma de otra persona.
   */
  const withOwnSignature = (side: Side, q: QuotationRecord): QuotationRecord => {
    const merged = signatures.state.items;
    if (!q.design?.showSignature || merged.some((s) => s.id === q.design.signatureId && s.kind === 'signature')) return q;
    const own = defaultQuotationSignature(from[side].quotationLibrary.signatures.items, 'signature');
    const ownId = own && resolver(side)('signature', own.id);
    return !ownId || ownId === defaultQuotationSignature(merged, 'signature')?.id || !merged.some((s) => s.id === ownId) ? q : { ...q, design: { ...q.design, signatureId: ownId } };
  };
  const resolveQuotation = (side: Side) => (q: QuotationRecord): QuotationRecord => {
    const next = withoutGone(mapReferences(q, QUOTATION_REFERENCES, resolver(side)));
    return next.status === 'draft' ? withOwnSignature(side, next) : next;
  };
  const trashedProjects = new Set(projects.items.filter((p) => p.isDeleted).map((p) => p.id));
  const quotationInput = (side: Side): CollectionInput<QuotationRecord> => ({
    items: from[side].quotations, dirty: (q) => !!from[side].quotationChanges[q.id], deleted: idsOf(from[side].quotationDeletionQueue), resolve: resolveQuotation(side),
    links: (q) => ({
      ids: [q.sourceProjectId, ...(q.attachments ?? []).map((attachment) => attachment.sourceProjectId)],
      rest: { ...q, sourceProjectId: undefined, attachments: (q.attachments ?? []).map((attachment) => ({ ...attachment, sourceProjectId: undefined })) },
    }),
    trashed: trashedProjects,
  });
  // Como «Conservar la mía» de una borrada en el servidor: borrador nuevo, sin número (lo asigna la API).
  const quotations = mergeCollection('quotation', quotationInput('primary'), quotationInput('secondary'), ({ confirmedLocalOnly: _confirmed, discardLocalOnly: _discard, ...q }, id, _merged, side) =>
    withOwnSignature(side, { ...q, id, number: null, status: 'draft' as const, projectLabel: marked(q.projectLabel, QUOTATION_LIMITS.label).trim(), version: 0, baseVersion: 0 }));
  const quotationChanges = withCopyChanges(byId(a.quotationChanges, b.quotationChanges, quotations), { primary: a.quotationChanges, secondary: b.quotationChanges }, quotations, addedCopies(quotations, a.quotations, b.quotations));

  // ── Colas de borrado: la copia de recuperación es un documento de su espacio; la orden nombra uno del servidor.
  const projectDeletions = bothSides((side) => from[side].projectDeletionQueue.map((c) => (c.project ? { ...c, project: withoutGone(resolveProject(side, c.project, c.id, c.id)) } : c)));
  const quotationDeletions = bothSides((side) => from[side].quotationDeletionQueue.map((c) => (c.quotation ? { ...c, quotation: resolveQuotation(side)(c.quotation) } : c)));

  // Historial: los puntos de los dos espacios; el de una propuesta copiada viaja con su copia.
  const snapshotsByProject: Full['snapshotsByProject'] = {};
  for (const side of SIDES) {
    for (const [id, snapshots] of Object.entries(from[side].snapshotsByProject)) {
      const owner = resolver(side)('project', id);
      const own = snapshots.map((snapshot) => {
        const next = mapReferences(snapshot, SNAPSHOT_REFERENCES, resolver(side));
        return next.data ? { ...next, data: { ...resolveProject(side, next.data, id, owner), id: next.data.id === id ? owner : next.data.id } } : next;
      });
      snapshotsByProject[owner] = unionById(snapshotsByProject[owner] ?? [], own).sort((x, y) => (y.createdAt ?? '').localeCompare(x.createdAt ?? ''));
    }
  }

  // Un conflicto solo viaja con quien conserva el id: la copia es un documento nuevo. `serverProject` es del servidor.
  const projectConflicts: Full['projectConflicts'] = {};
  for (const side of SIDES) {
    for (const [key, conflict] of Object.entries(from[side].projectConflicts)) {
      const source = conflict.scope === scope ? projects.source.get(conflict.projectId) : undefined;
      if (!source) projectConflicts[key] ??= conflict;
      else if (source === side) projectConflicts[key] = {
        ...mapReferences(conflict, CONFLICT_REFERENCES, resolver(side)),
        ...(conflict.localProject ? { localProject: resolveProject(side, conflict.localProject, conflict.projectId, conflict.projectId) } : {}),
      };
    }
  }

  const observations = bothSides((side) => from[side].pricePending.observations.map((entry) => movedPrice(side, entry)));
  const proposalPriceLive: Full['proposalPriceLive'] = {};
  for (const side of SIDES) {
    for (const [key, observationId] of Object.entries(from[side].proposalPriceLive)) {
      const split = key.lastIndexOf('|');
      const projectId = resolver(side)('project', key.slice(0, split));
      const next = `${projectId}|${resolver(side)('equipment', key.slice(split + 1))}`;
      if (proposalPriceLive[next] === undefined || projects.source.get(projectId) === side) proposalPriceLive[next] = resolver(side)('price', observationId);
    }
  }

  // ── Actividad del asistente: apunta a lo de su espacio, para que deshacer actúe (y restaure) ahí.
  const pick = (value: object, fields: readonly string[]) => Object.fromEntries(fields.map((field) => [field, (value as Record<string, unknown>)[field]]));
  const activityOf = (side: Side): Full['agentActivity'] => {
    if (!Object.values(moved[side]).some((ids) => ids.size)) return from[side].agentActivity;
    const resolve = resolver(side);
    const rekeyed = (record: unknown) => Object.fromEntries(Object.entries((record ?? {}) as Record<string, unknown>).map(([id, value]) => [resolve('equipment', id), value]));
    // Cada propuesta como estaba y como queda, retrocediendo cambio a cambio: la huella de un deshacer que aún valía se
    // recalcula con las referencias nuevas; una que ya no coincidía se queda igual (sigue sin poder deshacerse).
    const states = new Map<string, { was: object; is: object }>();
    return from[side].agentActivity.map((entry) => {
      const entity = entry.targetType;
      const targetId = resolve(entity, entry.targetId);
      const next = { ...mapReferences(entry, ACTIVITY_REFERENCES, resolve), targetId };
      const undo = next.undo;
      if (!undo) return next;
      if (undo.op === 'catalog') return { ...next, undo: { ...undo, before: { ...undo.before, updated: rekeyed(undo.before.updated), created: rekeyed(undo.before.created) } } };
      if (entity !== 'project' || undo.op === 'trash' || undo.op === 'restore' || !undo.before) return next;
      const before = resolveProject(side, undo.before as Partial<ProjectSimulation>, entry.targetId, targetId) as Record<string, unknown>;
      const raw = from[side].projects.find((p) => p.id === entry.targetId);
      const state = states.get(entry.targetId) ?? (raw && { was: raw, is: isDirtyProject(raw) ? resolveProject(side, raw, raw.id, targetId) : raw });
      const fields = undo.fields ?? Object.keys(undo.before);
      if (!state || entry.status !== 'applied' || !matchesFingerprint(undo.afterFingerprint, pick(state.was, fields))) return { ...next, undo: { ...undo, before } };
      states.set(entry.targetId, { was: { ...state.was, ...pick(undo.before, fields) }, is: { ...state.is, ...pick(before, fields) } });
      return { ...next, undo: { ...undo, before, afterFingerprint: digestFingerprint(fingerprint(pick(state.is, fields))) } };
    });
  };
  const agentActivity = compactAgentActivity(unionById(activityOf('primary'), activityOf('secondary')).sort((x, y) => (y.at ?? '').localeCompare(x.at ?? '')).slice(0, MAX_AGENT_ACTIVITY));

  // Precios genéricos del servidor: hablan de los equipos del servidor (el id original), nunca de una copia local.
  const genericPrices = { ...b.genericPrices };
  for (const [id, info] of Object.entries(a.genericPrices)) if (!genericPrices[id] || genericPrices[id].observedAt <= info.observedAt) genericPrices[id] = info;

  const quotationNumberCounters = { ...a.quotationNumberCounters };
  for (const [year, count] of Object.entries(b.quotationNumberCounters)) quotationNumberCounters[year] = Math.max(quotationNumberCounters[year] ?? 0, count);

  // ── Empresa activa, plantillas por empresa y ajustes de un solo valor.
  const customization = (side: Side, value: Full['defaultDocumentCustomization']) => mapReferences({ customization: value }, PROJECT_REFERENCES, resolver(side)).customization;
  const documentTemplates = bothSides((side) => Object.fromEntries(Object.entries(from[side].documentTemplatesByCompany).map(([id, value]) => [resolver(side)('company', id), customization(side, value)])));

  const isKnownCompany = (id: string) => companies.items.some((company) => company.id === id);
  const active = bothSides((side) => resolver(side)('company', from[side].activeCompanyId));
  const bothFactory = a.activeCompanyId === DEFAULT_LOCAL_COMPANY.id && b.activeCompanyId === DEFAULT_LOCAL_COMPANY.id;
  const activeCompanyId = (a.activeCompanyId !== DEFAULT_LOCAL_COMPANY.id || bothFactory) && isKnownCompany(active.primary) ? active.primary
    : isKnownCompany(active.secondary) ? active.secondary : active.primary;
  const { activeCompanyId: _a, ...profileA } = a.localUserProfile;
  const { activeCompanyId: _b, ...profileB } = b.localUserProfile;
  const { activeCompanyId: _f, ...factoryProfile } = DEFAULT_LOCAL_USER;

  const present = idsOf(equipment.items);
  const isVisible = (id: string) => projects.items.some((p) => p.id === id && !p.isDeleted);
  const workspace: Full = {
    projects: projects.items,
    activeProjectId: SIDES.map((side) => resolver(side)('project', from[side].activeProjectId)).find((id) => !!id && isVisible(id)) ?? projects.items.find((p) => !p.isDeleted)?.id ?? '',
    folders: folders.items,
    folderChanges: withCopyChanges(byId(a.folderChanges, b.folderChanges, folders), { primary: a.folderChanges, secondary: b.folderChanges }, folders, addedCopies(folders, a.folders, b.folders)),
    folderDeletionQueue,
    clients: clients.items,
    clientChanges: withCopyChanges(byId(a.clientChanges, b.clientChanges, clients), { primary: a.clientChanges, secondary: b.clientChanges }, clients, addedCopies(clients, a.clients, b.clients)),
    clientDeletionQueue,
    quotations: quotations.items,
    quotationChanges,
    quotationDeletionQueue: mergeDeletions(quotationDeletions.primary, quotationDeletions.secondary, quotations.revived),
    quotationSyncCursor: null,
    quotationNumberCounters,
    quotationLibrary: { templates: templates.state, signatures: signatures.state },
    equipmentCatalog: equipment.items,
    deletedEquipmentIds: [...new Set([...a.deletedEquipmentIds, ...b.deletedEquipmentIds])].filter((id) => !present.has(id)),
    equipmentChanges,
    equipmentDeletionQueue: mergeDeletions(a.equipmentDeletionQueue, b.equipmentDeletionQueue, equipment.revived, (c) => `${c.scope}|${c.id}`),
    equipmentConflicts: byId(a.equipmentConflicts, b.equipmentConflicts, equipment),
    snapshotsByProject,
    projectDeletionQueue: mergeDeletions(projectDeletions.primary, projectDeletions.secondary, projects.revived, (c) => `${c.scope}|${c.id}`),
    projectConflicts,
    tariffMatrix: mergeTariffs(a.tariffMatrix, b.tariffMatrix),
    defaultSimulationSettings: customized(a.defaultSimulationSettings, b.defaultSimulationSettings, DEFAULT_SIMULATION_SETTINGS),
    defaultDocumentCustomization: customized(customization('primary', a.defaultDocumentCustomization), customization('secondary', b.defaultDocumentCustomization), DEFAULT_DOCUMENT_CUSTOMIZATION),
    documentTemplatesByCompany: { ...documentTemplates.secondary, ...documentTemplates.primary },
    companies: normalizeCompanyProfiles(companies.items),
    activeCompanyId,
    localUserProfile: { ...customized(profileA, profileB, factoryProfile), activeCompanyId },
    agentActivity,
    projectSyncCursor: null,
    genericPrices,
    pricePending: { observations: unionById(observations.primary, observations.secondary), voids: unionById(a.pricePending.voids, b.pricePending.voids) },
    proposalPriceLive,
    knownAccount: a.knownAccount ?? b.knownAccount,
    lastAccountId: a.lastAccountId ?? b.lastAccountId,
  };
  return { workspace, finalId: bothSides(resolver) };
}
