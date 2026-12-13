/**
 * Inventario de las referencias por id entre entidades de un espacio de trabajo y su traslado cuando una entidad cambia de
 * id (al fusionar espacios equivalentes, `workspaceMerge.ts`). Puro.
 *
 * Regla única: cada documento resuelve sus referencias con el mapa de identidades de SU espacio de origen (id original → id
 * final en ese lado), nunca con el del otro.
 *
 * Las tablas son exhaustivas por tipos: `ReferencePaths<T>` enumera todo campo `…Id`/`…Ids` de un documento, así que uno
 * nuevo sin clasificar no compila (`npm run lint`). Clasificado como entidad, se traslada solo y
 * `testEquivalentWorkspaceReferences` exige sembrarlo. `fija: …` dice por qué un id no cambia nunca al fusionar.
 *
 * ⚠ LÍMITE: el aviso de compilación solo ve nombres que terminan en `Id` o `Ids`. Una referencia con otro nombre (`parent`,
 * `clientRef`, `equipmentKey`) o guardada como clave de un registro NO lo dispara y quedaría sin trasladar: nómbrala con el
 * sufijo o trasládala a mano en `workspaceMerge.ts`.
 */
import type { CompanyProfile, LocalUserProfile, ProjectConflictInfo, ProjectFolder, ProjectSimulation, ProjectSnapshot, SolarEquipmentItem } from '../../types';
import type { ClientRecord } from '../../types/client';
import type { QuotationRecord } from '../../types/quotation';
import type { QuotationSignature, QuotationTemplate } from '../../types/quotationLibrary';
import type { AgentActivityEntry } from '../slices/agentSlice';
import type { PendingPriceObservation, PendingPriceVoid } from '../slices/equipmentPriceSlice';

/**
 * Entidades del espacio que pueden recibir un id nuevo. Nada del espacio referencia una cotización. Un registro de precio
 * (`price`) solo lo recibe si está en cola y cambia de equipo, propuesta u origen: la API no admite el mismo id con otro
 * contenido.
 */
export const WORKSPACE_ENTITIES = ['folder', 'client', 'equipment', 'company', 'signature', 'template', 'project', 'price'] as const;
export type WorkspaceEntity = (typeof WORKSPACE_ENTITIES)[number];
type Target = WorkspaceEntity | `fija: ${string}`;

type Scalar = string | number | boolean | bigint | symbol | null | undefined;
type IdKey = `${string}Id` | `${string}Ids`;
type Join<K extends string, P> = P extends string ? `${K}.${P}` : never;
type Below<V, D extends 0[]> = V extends readonly (infer U)[] ? Join<'[]', Below<NonNullable<U>, D>> : ReferencePaths<V, D>;
type AtKey<K extends string, V, D extends 0[]> =
  K extends IdKey ? (V extends string ? K : V extends readonly string[] ? `${K}.[]` : Join<K, Below<V, D>>) : Join<K, Below<V, D>>;
/** Rutas de todos los campos `…Id`/`…Ids` de un documento (`[]` = cada elemento, `*` = cada valor de un registro). */
export type ReferencePaths<T, D extends 0[] = []> =
  D['length'] extends 8 ? never : 0 extends 1 & T ? never : T extends Scalar ? never
    : { [K in keyof T & string]-?: string extends K ? Join<'*', Below<NonNullable<T[K]>, [...D, 0]>> : AtKey<K, NonNullable<T[K]>, [...D, 0]> }[keyof T & string];
export type ReferenceTable<T> = Readonly<Record<ReferencePaths<T>, Target>>;

const USER = 'fija: cuenta del servidor, no es del espacio';
const ORGANIZATION = 'fija: organización del servidor';
const ASSET = 'fija: activo del servidor, por su contenido';
const OFFER = 'fija: oferta dentro del propio equipo, viaja con él';

export const PROJECT_REFERENCES: ReferenceTable<ProjectSimulation> = {
  folderId: 'folder',
  clientId: 'client',
  companyProfileId: 'company',
  'proposalLink.parentId': 'project',
  'commercial.reports.[].projectId': 'project',
  'specs.panels.[].catalogItemId': 'equipment',
  'specs.inverters.[].catalogItemId': 'equipment',
  'specs.batteries.[].catalogItemId': 'equipment',
  'customization.attachedPdfs.[].catalogItemId': 'equipment',
  'customization.attachedPdfs.[].assetId': ASSET,
  'customization.layout.themeId': 'fija: tema de fábrica',
  'client.projectId': 'fija: código impreso (SP-…), no es el id de la propuesta',
  'specs.panels.[].genericPriceInfo.observationId': 'price',
  'specs.inverters.[].genericPriceInfo.observationId': 'price',
  'specs.batteries.[].genericPriceInfo.observationId': 'price',
  'specs.panels.[].selectedSupplierInfo.supplierPriceId': OFFER,
  'specs.inverters.[].selectedSupplierInfo.supplierPriceId': OFFER,
  'specs.batteries.[].selectedSupplierInfo.supplierPriceId': OFFER,
  organizationId: ORGANIZATION,
  authorId: USER,
  'commercial.ownerId': USER,
  'commercial.updatedById': USER,
  'commercial.reports.[].ownerId': USER,
  'commercial.reports.[].createdById': USER,
};

export const QUOTATION_REFERENCES: ReferenceTable<QuotationRecord> = {
  folderId: 'folder',
  clientId: 'client',
  sourceProjectId: 'project',
  'design.signatureId': 'signature',
  'design.stampId': 'signature',
  'design.templateId': 'template',
  'items.[].catalogItemId': 'equipment',
  'attachments.[].catalogItemId': 'equipment',
  'attachments.[].sourceProjectId': 'project',
  'attachments.[].assetId': ASSET,
  'client.taxId': 'fija: RNC o cédula impresos',
  'issuer.taxId': 'fija: RNC impreso',
  organizationId: ORGANIZATION,
  createdById: USER,
};

export const TEMPLATE_REFERENCES: ReferenceTable<QuotationTemplate> = { 'design.signatureId': 'signature', organizationId: ORGANIZATION, createdById: USER };
export const SIGNATURE_REFERENCES: ReferenceTable<QuotationSignature> = { organizationId: ORGANIZATION, createdById: USER };
export const FOLDER_REFERENCES: ReferenceTable<ProjectFolder> = { organizationId: ORGANIZATION, createdById: USER };
export const CLIENT_REFERENCES: ReferenceTable<ClientRecord> = { organizationId: ORGANIZATION, createdById: USER, taxId: 'fija: RNC o cédula' };
export const COMPANY_REFERENCES: ReferenceTable<CompanyProfile> = { organizationId: ORGANIZATION, rncOrId: 'fija: RNC impreso' };
/** Solo clasifica: `workspaceMerge.ts` iguala el perfil a la empresa activa ya resuelta. */
export const PROFILE_REFERENCES: ReferenceTable<LocalUserProfile> = { activeCompanyId: 'company' };
export const EQUIPMENT_REFERENCES: ReferenceTable<SolarEquipmentItem> = { organizationId: ORGANIZATION, datasheetAssetId: ASSET, 'imageAssetIds.[]': ASSET, preferredSupplierId: OFFER };

export const OBSERVATION_REFERENCES: ReferenceTable<PendingPriceObservation> = {
  equipmentId: 'equipment', projectId: 'project', derivedFromId: 'price', supplierOfferId: OFFER, userId: USER,
};
export const VOID_REFERENCES: ReferenceTable<PendingPriceVoid> = { userId: USER };

/** Punto de historial sin su documento (`data`), que es una propuesta y usa su tabla. */
export const SNAPSHOT_REFERENCES: ReferenceTable<Omit<ProjectSnapshot, 'data'>> = { projectId: 'project' };
/** Conflicto sin sus documentos: `localProject` usa la tabla de propuestas; `serverProject` es del servidor y no se toca. */
export const CONFLICT_REFERENCES: ReferenceTable<Omit<ProjectConflictInfo, 'localProject' | 'serverProject'>> = { projectId: 'project' };
export const ACTIVITY_REFERENCES: ReferenceTable<AgentActivityEntry> = {
  'subject.proposalId': 'project',
  targetId: 'fija: depende de `targetType`, la resuelve `workspaceMerge.ts`',
  turnId: 'fija: turno del asistente',
  'undo.priceObservationIds.[]': 'price',
};

/** Id final, en un lado, de la entidad que allí se llamaba `id`. */
export type ResolveId = (entity: WorkspaceEntity, id: string) => string;

function mapPath(value: unknown, path: readonly string[], at: number, map: (id: string) => string): unknown {
  if (value === undefined || value === null) return value;
  if (at === path.length) return typeof value === 'string' && value ? map(value) : value;
  if (typeof value !== 'object') return value;
  if (path[at] === '[]') {
    if (!Array.isArray(value)) return value;
    let changed = false;
    const next = value.map((item) => { const out = mapPath(item, path, at + 1, map); changed ||= out !== item; return out; });
    return changed ? next : value;
  }
  let next = value as Record<string, unknown>;
  for (const key of path[at] === '*' ? Object.keys(next) : [path[at]]) {
    const out = mapPath(next[key], path, at + 1, map);
    if (out !== next[key]) next = { ...next, [key]: out };
  }
  return next;
}

/** Documento (o una parte) con sus referencias resueltas; la misma referencia si ninguna cambia. */
export function mapReferences<D>(document: D, table: Readonly<Record<string, Target>>, resolve: ResolveId): D {
  let next: unknown = document;
  for (const [path, target] of Object.entries(table)) {
    if (!target.startsWith('fija: ')) next = mapPath(next, path.split('.'), 0, (id) => resolve(target as WorkspaceEntity, id));
  }
  return next as D;
}
