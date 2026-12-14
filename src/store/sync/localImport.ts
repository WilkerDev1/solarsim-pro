/**
 * Importación explícita de lo guardado en este equipo sin cuenta (espacio `local`) al espacio de Electsun. Puro: no toca la
 * red ni muta sus entradas. Reglas en docs/WEB_RUNTIME.md («Propuestas de este equipo sin cuenta»).
 *
 * Son COPIAS: el espacio `local` queda archivado tal cual. Cada registro conserva su id, así que:
 *  - repetir la importación (se cerró la app a mitad, otro equipo con las mismas propuestas) no duplica: lo que ya está en
 *    Electsun no se toca, gane quien gane la carrera;
 *  - el historial y los anexos guardados por id de propuesta siguen valiendo.
 *
 * Los choques se deciden ANTES de unir, siempre a favor de Electsun; por eso no pasa por `mergeWorkspacesWithIds`, que ante
 * dos versiones crea «(copia local)». Sí comparte sus tablas de referencias: ningún documento importado nombra algo que no
 * exista en el espacio de destino.
 */
import { serverBase } from '../../services/clientVersionGate';
import type { ProjectFolder, ProjectSimulation, ProjectSnapshot, SolarEquipmentItem, UserProfile } from '../../types';
import type { ClientRecord } from '../../types/client';
import type { QuotationRecord } from '../../types/quotation';
import type { EquipmentKind } from '../../../shared/equipment';
import { isQuotationContentLocked, selectedQuotationSignature, validateQuotationSignature, type QuotationSignature, type QuotationTemplate } from '../../../shared/quotations';
import { normalizeTaxId } from '../../../shared/clients';
import { isPlaceholderCompanyName } from '../../../shared/documentTexts';
import { isUnconfiguredFactoryCompany, resolveIssuerCompany } from '../../features/brand/electsunBrand';
import { companyForIssuer, issuerFromCompany, stampForIssuer } from '../../features/quotations/issuer';
import { printedStamp } from '../../features/quotations/library';
import { normalizeModelName, resolveGroupCatalogItem } from '../../utils/equipmentGroups';
import { migrateLegacySpecs } from '../../../shared/equipment';
import { importedCommercial } from './localImportCommercial';
import { libraryImportId, libraryInUse, sameImage, withOwnStamps } from './localImportLibrary';
import { emptyWorkspace, type OrganizationWorkspace } from './organizationWorkspace';
import { LOCAL_COPY_MARK, derivedUuid } from './workspaceMerge';
import { PROJECT_REFERENCES, QUOTATION_REFERENCES, TEMPLATE_REFERENCES, mapReferences, type WorkspaceEntity } from './workspaceReferences';

/** Decisión de ESTA instalación sobre lo guardado sin cuenta. Fuera de los espacios: vale para cualquier cuenta que entre. */
export interface LocalImportState {
  status: 'undecided' | 'accepted' | 'declined';
  at?: string;
  byName?: string;
  /** Destino (`servidor|organización`) de la decisión y de `importedIds`: en otro espacio está sin decidir (`decisionFor`). */
  scope?: string;
  /** Todo lo ya copiado: no se ofrece otra vez aunque en Electsun se borre. */
  importedIds: string[];
  /**
   * Copias que el servidor aún no ha confirmado: id → marcas de su versión importada (`settleLocalImport`). Varias si la
   * importó más de una cuenta: cada una cede con la suya.
   */
  copies: Record<string, string[]>;
  /** Cuentas que importaron en este equipo → su nombre, para decir con cuál está pendiente de subir. */
  importers: Record<string, string>;
  /** Cuentas LECTOR que ya leyeron por qué no pueden importar. */
  readersTold: string[];
}
export const EMPTY_LOCAL_IMPORT: LocalImportState = { status: 'undecided', importedIds: [], copies: {}, importers: {}, readersTold: [] };

export function normalizeLocalImport(stored: unknown): LocalImportState {
  const value = (stored && typeof stored === 'object' ? stored : {}) as Partial<LocalImportState>;
  const ids = (list: unknown) => (Array.isArray(list) ? list.filter((id): id is string => typeof id === 'string') : []);
  const entries = (record: unknown) => Object.entries(record && typeof record === 'object' && !Array.isArray(record) ? record : {}) as [string, unknown][];
  return {
    status: value.status === 'accepted' || value.status === 'declined' ? value.status : 'undecided',
    ...(typeof value.at === 'string' ? { at: value.at } : {}),
    ...(typeof value.byName === 'string' ? { byName: value.byName } : {}),
    ...(typeof value.scope === 'string' ? { scope: value.scope } : {}),
    importedIds: ids(value.importedIds),
    copies: Object.fromEntries(entries(value.copies).map(([id, marks]) => [id, typeof marks === 'string' ? [marks] : ids(marks)] as const).filter(([, marks]) => marks.length)),
    importers: Object.fromEntries(entries(value.importers).filter((entry): entry is [string, string] => typeof entry[1] === 'string')),
    readersTold: ids(value.readersTold),
  };
}

/** La decisión tal como vale en `scope`: la tomada para otro destino (una organización retirada) no cuenta aquí. */
export const decisionFor = (decision: LocalImportState, scope: string): Pick<LocalImportState, 'status' | 'importedIds'> =>
  decision.scope === scope ? decision : { status: 'undecided', importedIds: [] };

/** Añade las marcas de una importación a las que ya esperaban. */
export const joinCopies = (copies: LocalImportState['copies'], added: Record<string, string>): LocalImportState['copies'] =>
  ({ ...copies, ...Object.fromEntries(Object.entries(added).map(([id, mark]) => [id, [...new Set([...(copies[id] ?? []), mark])]])) });

type Full = Required<OrganizationWorkspace>;
/** Un archivo antiguo puede no traer todas las colecciones. */
const complete = (workspace: Partial<OrganizationWorkspace>): Full =>
  ({ ...emptyWorkspace(), ...Object.fromEntries(Object.entries(workspace).filter(([, value]) => value !== undefined && value !== null)) }) as Full;
const ids = (items: readonly { id: string }[] | undefined) => new Set((items ?? []).map((item) => item.id));

export interface LocalImportCounts { projects: number; quotations: number; clients: number }
export interface LocalImportOffer extends LocalImportCounts {
  /** Propuestas que ya estaban en Electsun (importadas antes desde otro equipo, también si están en su papelera). */
  alreadyThere: number;
}

/** Lo importable: sin la papelera, sin las cotizaciones anuladas y sin lo que ya está en Electsun o ya se importó. */
function importable(org: Partial<OrganizationWorkspace>, local: Partial<OrganizationWorkspace>, importedIds: readonly string[]) {
  const done = new Set(importedIds);
  const known = (items: readonly { id: string }[] | undefined, deletions: readonly { id: string }[] | undefined) => {
    const there = new Set([...ids(items), ...ids(deletions)]);
    return { there, fresh: (item: { id: string }) => !there.has(item.id) && !done.has(item.id) };
  };
  const projects = known(org.projects, org.projectDeletionQueue);
  const quotations = known(org.quotations, org.quotationDeletionQueue);
  const clients = known(org.clients, org.clientDeletionQueue);
  const live = (local.projects ?? []).filter((project) => !project.isDeleted);
  return {
    projects: live.filter(projects.fresh),
    quotations: (local.quotations ?? []).filter((quotation) => quotation.status !== 'void' && quotations.fresh(quotation)),
    clients: (local.clients ?? []).filter(clients.fresh),
    alreadyThere: live.filter((project) => projects.there.has(project.id) && !done.has(project.id)).length,
  };
}

export function localImportOffer(org: Partial<OrganizationWorkspace>, local: Partial<OrganizationWorkspace> | undefined, importedIds: readonly string[]): LocalImportOffer {
  // Lo normal (nada guardado sin cuenta) sale sin recorrer el espacio: se consulta con cada cambio del store.
  if (!local || !(local.projects?.length || local.quotations?.length || local.clients?.length)) return { projects: 0, quotations: 0, clients: 0, alreadyThere: 0 };
  const found = importable(org, local, importedIds);
  return { projects: found.projects.length, quotations: found.quotations.length, clients: found.clients.length, alreadyThere: found.alreadyThere };
}
export const isEmptyOffer = (offer: LocalImportCounts): boolean => !offer.projects && !offer.quotations && !offer.clients;

export interface LocalImportContext {
  scope: string;
  serverUrl: string;
  /** Quien importa: queda como autora en Electsun. */
  user: Pick<UserProfile, 'id' | 'name' | 'email' | 'organizationId'>;
  importedIds?: readonly string[];
  /** De la biblioteca solo entra lo que usan las cotizaciones importadas (al restaurar un archivo). */
  libraryInUseOnly?: boolean;
}
export interface LocalImportResult extends LocalImportOffer {
  /** Colecciones del espacio de la organización con las copias añadidas. */
  workspace: Pick<Full, 'projects' | 'snapshotsByProject' | 'folders' | 'folderChanges' | 'clients' | 'clientChanges' | 'quotations' | 'quotationChanges' | 'quotationLibrary' | 'equipmentCatalog' | 'equipmentChanges'>;
  copies: Record<string, string>;
  importedIds: string[];
}

const GROUPS = [['panels', 'panel'], ['inverters', 'inverter'], ['batteries', 'battery']] as const;
/** Los grupos de equipos se resuelven aparte (`linkGroups`): también encuentran su equipo por nombre. */
const DOCUMENT_REFERENCES = Object.fromEntries(Object.entries(PROJECT_REFERENCES).filter(([path]) => !path.startsWith('specs.'))) as Record<string, (typeof PROJECT_REFERENCES)[keyof typeof PROJECT_REFERENCES]>;
const sameText = (a: string | undefined, b: string | undefined) => !!a && !!b && normalizeModelName(a) === normalizeModelName(b);
const sameSize = (a: SolarEquipmentItem, b: SolarEquipmentItem) => a.powerW === b.powerW && a.powerKW === b.powerKW && a.capacityKWh === b.capacityKWh;

export function importLocalWorkspace(orgWorkspace: Partial<OrganizationWorkspace>, localWorkspace: Partial<OrganizationWorkspace>, context: LocalImportContext): LocalImportResult {
  const org = complete(orgWorkspace);
  const local = complete(localWorkspace);
  const { scope, user } = context;
  const serverUrl = serverBase(context.serverUrl);
  const found = importable(org, local, context.importedIds ?? []);
  const copies: Record<string, string> = {};
  const mark = (id: string) => { const revision = globalThis.crypto.randomUUID(); copies[id] = revision; return { revision, ownerId: user.id, baseVersion: 0 }; };
  const owned = { organizationId: user.organizationId, createdById: user.id, createdBy: user.name };

  // ── Clientes: el mismo RNC o cédula ya en el directorio es el mismo cliente.
  const orgClients = ids(org.clients);
  const byTaxId = new Map(org.clients.flatMap((client) => { const key = normalizeTaxId(client.taxId); return key ? [[key, client.id] as const] : []; }));
  const clientTo = new Map<string, string>();
  const clients: ClientRecord[] = [];
  const clientChanges = { ...org.clientChanges };
  for (const client of local.clients) if (orgClients.has(client.id)) clientTo.set(client.id, client.id);
  for (const client of found.clients) {
    const twin = byTaxId.get(normalizeTaxId(client.taxId));
    clientTo.set(client.id, twin ?? client.id);
    if (twin) continue;
    clients.push({ ...client, ...owned, version: undefined, baseVersion: 0 });
    clientChanges[client.id] = mark(client.id);
  }

  // ── Carpetas: solo las que usan los documentos importados. Con el mismo nombre que una compartida, es esa.
  const folders: ProjectFolder[] = [];
  const folderChanges = { ...org.folderChanges };
  const folderTo = new Map<string, string | undefined>();
  const goneFolders = ids(org.folderDeletionQueue);
  const folderOf = (id: string, create: boolean): string | undefined => {
    if (folderTo.has(id)) return folderTo.get(id);
    const folder = local.folders.find((item) => item.id === id);
    const twin = org.folders.find((item) => item.id === id) ?? (folder && org.folders.find((item) => item.visibility !== 'private' && sameText(item.name, folder.name)));
    if (!twin && folder && !goneFolders.has(id)) {
      if (!create) return undefined;
      const { version: _version, ...rest } = folder;
      folders.push({ ...rest, ...owned, baseVersion: 0 });
      folderChanges[id] = mark(id);
    }
    const target = twin?.id ?? (folder && !goneFolders.has(id) ? id : undefined);
    folderTo.set(id, target);
    return target;
  };

  // ── Equipos: solo los que se usan. El de Electsun gana, con sus precios; lo que falta se copia.
  const orgEquipment = new Map(org.equipmentCatalog.map((item) => [item.id, item]));
  const localEquipment = new Map(local.equipmentCatalog.map((item) => [item.id, item]));
  const goneEquipment = new Set([...org.deletedEquipmentIds, ...ids(org.equipmentDeletionQueue)]);
  const equipment: SolarEquipmentItem[] = [];
  const equipmentChanges = { ...org.equipmentChanges };
  const equipmentTo = new Map<string, SolarEquipmentItem | null>();
  const equipmentOf = (id: string, create: boolean): SolarEquipmentItem | null => {
    const known = equipmentTo.get(id);
    if (known !== undefined) return known;
    const item = localEquipment.get(id);
    const holder = orgEquipment.get(id);
    // Un enlace que aquí ya no llevaba a nada vale solo si Electsun tiene ese equipo.
    if (!item) return holder ?? null;
    // Mismo id: es el mismo equipo salvo que no coincidan ni el nombre ni el tamaño (dos altas distintas con el mismo id).
    const same = holder && holder.type === item.type && (sameText(holder.displayName, item.displayName) || sameSize(holder, item)) ? holder : undefined;
    const named = org.equipmentCatalog.filter((other) => other.type === item.type && sameText(other.displayName, item.displayName));
    const target = same ?? named.find((other) => sameSize(other, item));
    if (target) { equipmentTo.set(id, target); return target; }
    if (!create) return null;
    const copyId = holder ? `eq-${derivedUuid(`local|${id}|${item.type}|${normalizeModelName(item.displayName)}`)}` : id;
    const there = orgEquipment.get(copyId);
    // Quitado del catálogo de Electsun: no vuelve. La propuesta conserva el modelo y los precios que tenía escritos.
    if (there || goneEquipment.has(copyId)) { equipmentTo.set(id, there ?? null); return there ?? null; }
    // Las fichas e imágenes del servidor se nombran por su contenido en OTRA organización: la API las rechazaría.
    const copy: SolarEquipmentItem = {
      ...item, id: copyId, displayName: named.length ? `${item.displayName}${LOCAL_COPY_MARK}` : item.displayName,
      organizationId: user.organizationId, syncServerUrl: serverUrl, version: 1, baseVersion: 0, datasheetAssetId: undefined, imageAssetIds: undefined,
    };
    equipment.push(copy);
    const { revision } = mark(copyId);
    equipmentChanges[copyId] = { scope, baseVersion: 0, revision };
    equipmentTo.set(id, copy);
    return copy;
  };
  const linkGroups = (specs: ProjectSimulation['specs'], create: boolean): ProjectSimulation['specs'] => {
    if (!specs) return specs;
    const next = { ...specs } as Record<string, unknown>;
    for (const [key, kind] of GROUPS) {
      const groups = specs[key] as ({ id?: string; catalogItemId?: string; manualModel?: boolean; brandModel?: string; selectedSupplierInfo?: { supplierPriceId?: string; supplierName: string; priceUSD: number }; genericPriceInfo?: { observationId?: string } })[] | undefined;
      if (!groups) continue;
      next[key] = groups.map((group) => {
        const source = resolveGroupCatalogItem(group, kind as EquipmentKind, local.equipmentCatalog);
        const target = source ? equipmentOf(source.id, create) : group.catalogItemId ? equipmentOf(group.catalogItemId, create) : null;
        const offer = group.selectedSupplierInfo?.supplierPriceId;
        return {
          ...group,
          ...(group.manualModel && !group.catalogItemId ? {} : { catalogItemId: target?.id }),
          // El precio elegido queda escrito en la propuesta; el id de una oferta que Electsun no tiene, no.
          ...(offer && !target?.supplierPrices?.some((price) => price.id === offer) ? { selectedSupplierInfo: { ...group.selectedSupplierInfo, supplierPriceId: undefined } } : {}),
          ...(group.genericPriceInfo?.observationId && !org.genericPrices[target?.id ?? ''] ? { genericPriceInfo: { ...group.genericPriceInfo, observationId: '' } } : {}),
        };
      });
    }
    return next as unknown as ProjectSimulation['specs'];
  };

  // ── Biblioteca de cotizaciones: entera y sin desplazar a las predeterminadas de Electsun. Lo que Electsun tiene con el mismo
  // id y otro contenido (firma, sello o plantilla) no se toca: lo de aquí entra con otro id y lo importado lo sigue.
  const library = org.quotationLibrary;
  const libraryTo = { templates: new Map<string, string>(), signatures: new Map<string, string>() };
  const libraryCopy = <T extends QuotationSignature | QuotationTemplate>(kind: 'templates' | 'signatures', used: ReadonlySet<string>, resolve: (item: T) => T = (item) => item) => {
    const from = local.quotationLibrary[kind] as unknown as { items: T[] };
    const into = library[kind] as unknown as { items: T[]; changes: Record<string, unknown>; deletions: { id: string }[] };
    const there = new Map(into.items.map((item) => [item.id, item]));
    const gone = new Set([...ids(into.deletions), ...(context.importedIds ?? [])]);
    const added: T[] = [];
    for (const raw of from.items) {
      // Sin que nadie lo use: no se trae de un archivo ni vuelve a entrar por haberse editado en Electsun tras importarlo.
      if (!used.has(raw.id) && (context.libraryInUseOnly || gone.has(raw.id))) continue;
      const item = resolve(raw), id = libraryImportId(kind, item, there);
      if (there.has(id)) { libraryTo[kind].set(raw.id, id); continue; }
      if (gone.has(id)) continue;
      const copy = { ...item, id, ...owned, isDefault: false, version: 0, baseVersion: 0 };
      added.push(copy); there.set(id, copy); libraryTo[kind].set(raw.id, id);
    }
    // Un enlace que aquí ya no llevaba a nada vale solo si Electsun lo tiene.
    const known = ids(from.items);
    for (const { id } of into.items) if (!known.has(id)) libraryTo[kind].set(id, id);
    return { ...into, items: [...into.items, ...added], changes: { ...into.changes, ...Object.fromEntries(added.map((item) => [item.id, mark(item.id)])) } };
  };
  // Sello: un borrador que sigue con su emisor lleva elegido el que imprimía aquí. El que pasa a emitir Electsun usa el de Electsun.
  const inheritsIssuer = ({ issuer }: QuotationRecord) => !issuer?.name || isPlaceholderCompanyName(issuer.name) || isUnconfiguredFactoryCompany(companyForIssuer(local.companies, issuer));
  const own = withOwnStamps(found.quotations.filter((quotation) => !inheritsIssuer(quotation)), local.quotationLibrary.signatures.items, ({ issuer }) => stampForIssuer(local.companies, issuer));
  const stampOf = new Map<string, string>();
  for (const { id, design } of own.quotations) if (design?.showStamp && design.stampId) stampOf.set(id, design.stampId);
  // El mismo sello ya en Electsun, con este u otro id: es ese.
  const stampTwin = (id: string) => {
    const image = own.signatures.find((item) => item.id === id && item.kind === 'stamp')?.image;
    const twins = library.signatures.items.filter((item) => image && item.kind === 'stamp' && sameImage(item.image, image));
    return (twins.find((item) => item.id === id) ?? twins[0])?.id;
  };
  // Firma que imprimía cada cotización aquí: emitida, su copia fija; borrador, la elegida o la predeterminada. Una copia fija
  // que ya no está en la biblioteca vuelve a ella: un borrador solo imprime firmas de la biblioteca.
  const inLibrary = ids(local.quotationLibrary.signatures.items);
  const localSignatures = own.signatures.filter((item) => inLibrary.has(item.id) || !stampTwin(item.id));
  const signerOf = new Map<string, string>();
  for (const { id, status, design, createdAt } of found.quotations) {
    if (!design?.showSignature) continue;
    const { signature } = design;
    if (!isQuotationContentLocked(status)) { const signer = selectedQuotationSignature(design, localSignatures); if (signer) signerOf.set(id, signer.id); continue; }
    if (!signature) continue;
    let signer = localSignatures.find((item) => item.kind === 'signature' && item.name === signature.name && item.role === signature.role && sameImage(item.image, signature.image));
    const content = signer ? null : validateQuotationSignature({ ...signature, kind: 'signature', isDefault: false });
    if (content?.ok) {
      signer = { ...content.value, id: `sig-${derivedUuid(`local|${JSON.stringify(signature)}`)}`, version: 0, baseVersion: 0, createdById: '', createdBy: '', createdAt, updatedAt: createdAt } satisfies QuotationSignature;
      localSignatures.push(signer);
    }
    if (signer) signerOf.set(id, signer.id);
  }
  local.quotationLibrary = { ...local.quotationLibrary, signatures: { ...local.quotationLibrary.signatures, items: localSignatures } };
  const localTemplates = local.quotationLibrary.templates.items;
  const inUse = libraryInUse(found.quotations, localSignatures, localTemplates);
  const signatures = libraryCopy<QuotationSignature>('signatures', new Set([
    ...inUse.signatures, ...signerOf.values(), ...[...stampOf.values()].filter((id) => !stampTwin(id)), ...(context.libraryInUseOnly ? [] : localTemplates.flatMap((template) => template.design?.signatureId ?? [])),
  ]));

  // ── Documentos: cada referencia lleva a algo del destino o se suelta.
  const liveProjects = new Set([...org.projects.filter((project) => !project.isDeleted), ...found.projects].map((project) => project.id));
  const company = org.companies.find((item) => item.organizationId);
  const resolver = (self: string, create: boolean) => (entity: WorkspaceEntity, id: string): string => {
    const target = entity === 'project' ? (id === self || liveProjects.has(id) ? id : undefined)
      : entity === 'folder' ? folderOf(id, create)
      // Un cliente que aquí ya no está vale si Electsun lo tiene.
      : entity === 'client' ? clientTo.get(id) ?? (orgClients.has(id) ? id : undefined)
      : entity === 'equipment' ? equipmentOf(id, create)?.id
      // Una propuesta importada se emite como Electsun, igual que cualquiera de la organización.
      : entity === 'company' ? company?.id
      : entity === 'signature' ? libraryTo.signatures.get(id)
      : entity === 'template' ? libraryTo.templates.get(id)
      : undefined;
    return target as string;
  };
  const templates = libraryCopy<QuotationTemplate>('templates', inUse.templates, (item) => mapReferences(item, TEMPLATE_REFERENCES, resolver(item.id, false)));

  /** `projectId`: la propuesta a la que pertenece (en el historial, la suya). */
  const importProject = (project: ProjectSimulation, create: boolean, projectId = project.id): ProjectSimulation => {
    const next = mapReferences(project, DOCUMENT_REFERENCES, resolver(project.id, create));
    const commercial = importedCommercial({ ...project, id: projectId }, user);
    return {
      ...next,
      // Anterior a 2.7.1: sin grupos no habría equipos que enlazar ni copiar.
      specs: linkGroups(next.specs && migrateLegacySpecs(next.specs), create),
      ...(next.proposalLink ? { proposalLink: { ...next.proposalLink, parentId: next.proposalLink.parentId ?? null } } : {}),
      // Responsable: quien importa; quién lo era queda escrito en los seguimientos.
      ...(commercial ? { commercial } : {}),
      organizationId: user.organizationId, syncServerUrl: serverUrl, version: 1, baseVersion: 0, syncStatus: 'pending', pendingCanonicalAck: undefined,
      authorId: user.id, authorName: user.name, authorEmail: user.email, lastModifiedBy: user.name,
      isDeleted: false, deletedAt: undefined, deletedBy: undefined,
    };
  };
  const projects = found.projects.map((project) => importProject(project, true));
  for (const project of projects) copies[project.id] = project.updatedAt;

  // Las cotizaciones entran como borrador: su número y sus estados los lleva la API de Electsun.
  const issuer = issuerFromCompany(resolveIssuerCompany(org));
  const quotationChanges = { ...org.quotationChanges };
  const quotations = found.quotations.map((quotation): QuotationRecord => {
    const { confirmedLocalOnly: _confirmed, discardLocalOnly: _discard, ...next } = mapReferences(quotation, QUOTATION_REFERENCES, resolver(quotation.id, true));
    const inherited = inheritsIssuer(quotation);
    // Queda elegida la firma que imprimía aquí; sin ella no se imprime ninguna, en vez de la predeterminada de otra persona.
    const signer = signerOf.get(quotation.id);
    const signatureId = signer && libraryTo.signatures.get(signer);
    const stamp = stampOf.get(quotation.id);
    const stampId = stamp && (stampTwin(stamp) ?? libraryTo.signatures.get(stamp));
    // Sin sello propio que elegir imprimiría el predeterminado del destino: con un emisor propio, solo si es el mismo.
    const sealOf = (item: Pick<QuotationRecord, 'status' | 'design'>, from: readonly QuotationSignature[], companies: Full['companies']) => printedStamp(item, from, stampForIssuer(companies, quotation.issuer));
    const { stampId: _stamp, ...design } = next.design ?? {};
    const seal = inherited || stampId || !next.design ? null : sealOf({ design: design as QuotationRecord['design'], status: 'draft' }, signatures.items, org.companies);
    const ownSeal = seal && sealOf(quotation, localSignatures, local.companies);
    const foreignStamp = !!seal && !(ownSeal && sameImage(seal, ownSeal));
    quotationChanges[quotation.id] = mark(quotation.id);
    return {
      ...next, ...owned, ...(inherited ? { issuer } : {}), design: {
        ...(design as QuotationRecord['design']), ...(stampId ? { stampId } : {}), ...(next.design?.showSignature ? { signatureId, showSignature: !!signatureId } : {}), ...(foreignStamp ? { showStamp: false } : {}),
      },
      number: null, status: 'draft', version: 0, baseVersion: 0,
    };
  });

  // Historial: no trae carpetas ni equipos que ya nadie usa; lo que no esté en el destino se suelta.
  const snapshotsByProject = { ...org.snapshotsByProject };
  for (const { id } of projects) {
    const points = local.snapshotsByProject[id];
    if (points?.length) snapshotsByProject[id] = points.map((point): ProjectSnapshot => (point.data ? { ...point, data: importProject(point.data, false, id) } : point));
  }

  return {
    projects: projects.length, quotations: quotations.length, clients: found.clients.length, alreadyThere: found.alreadyThere,
    copies,
    importedIds: [...new Set([...(context.importedIds ?? []), ...Object.keys(copies), ...found.clients.map((client) => client.id)])],
    workspace: {
      projects: [...org.projects, ...projects], snapshotsByProject,
      folders: [...org.folders, ...folders], folderChanges,
      clients: [...org.clients, ...clients], clientChanges,
      quotations: [...org.quotations, ...quotations], quotationChanges,
      quotationLibrary: { templates, signatures } as Full['quotationLibrary'],
      equipmentCatalog: [...org.equipmentCatalog, ...equipment], equipmentChanges,
    },
  };
}
