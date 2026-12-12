import { DOCUMENT_IMAGE_TYPES, sniffDocumentFileType } from '../../../shared/fileSignatures';
import { isAdminRole } from '../../../shared/permissions';
import type { CompanyProfile, UserRole } from '../../types';
import { bytesToDataUrl } from '../../utils/dataUrl';
import { ELECTSUN_BUILT_IN_BRAND, sharedProfilePatch } from '../brand/electsunBrand';
import type { CloudAccess, CloudAccessReason } from '../session/cloudAccess';

/**
 * Reglas de la página «Empresa y marca» (docs/COMPANY_CENTER.md). El formulario guarda solo las ediciones pendientes
 * sobre el último perfil confirmado (`base`, resuelto con la marca de fábrica), de modo que lo que no se tocó sigue
 * siempre al servidor y, si este no lo envía, a la marca de Electsun.
 */

/** Campos que edita la página. Los colores de marca y las notas de garantía del perfil se conservan sin mostrarse. */
export const BRAND_FORM_FIELDS = [
  'commercialName', 'name', 'rncOrId', 'phone', 'email', 'instagram', 'website', 'address',
  'logoBase64', 'signatureSealBase64', 'watermarkLogoBase64', 'slogan', 'defaultPaymentTerms',
] as const satisfies readonly (keyof CompanyProfile)[];
export type BrandFormField = (typeof BRAND_FORM_FIELDS)[number];
export type BrandImageField = Extract<BrandFormField, 'logoBase64' | 'signatureSealBase64' | 'watermarkLogoBase64'>;
export type BrandEdits = Partial<Record<BrandFormField, string>>;

/** Lo que se imprime con ese valor guardado: sin marca de agua propia, el PDF pone el emblema de Electsun (`PDFWatermark`). */
const profileValue = (company: Partial<CompanyProfile>, field: BrandFormField): string =>
  company[field] || (field === 'watermarkLogoBase64' ? ELECTSUN_BUILT_IN_BRAND.watermarkLogoBase64 : '');

/** Solo se ofrece quitar lo que de verdad deja de imprimirse: la marca de agua vacía vuelve al emblema. */
export const canRemoveImage = (field: BrandImageField): boolean => field !== 'watermarkLogoBase64';

export const pendingChanges = (edits: BrandEdits): number => Object.keys(edits).length;

export const brandFormValue = (base: CompanyProfile, edits: BrandEdits, field: BrandFormField): string => edits[field] ?? profileValue(base, field);

/** Perfil tal como quedaría al guardar (vista previa). */
export function editedCompany(base: CompanyProfile, edits: BrandEdits): CompanyProfile {
  const logo = edits.logoBase64;
  return {
    ...base, ...edits,
    // Misma regla que `brandedOrganizationCompany`: el logo blanco solo acompaña al logo de fábrica.
    ...(logo === undefined ? {} : { logoOnDarkBase64: logo === ELECTSUN_BUILT_IN_BRAND.logoBase64 ? ELECTSUN_BUILT_IN_BRAND.logoOnDarkBase64 : undefined }),
  };
}

/** Escribir el valor que ya se mostraba retira el cambio pendiente. La @ de Instagram la pone el campo y la dirección es de una línea. */
export function editBrandField(base: CompanyProfile, edits: BrandEdits, field: BrandFormField, value: string): BrandEdits {
  const next = { ...edits };
  const clean = field === 'instagram' ? value.replace(/^\s*@+/, '') : field === 'address' ? value.replace(/\s*[\r\n]+\s*/g, ' ') : value;
  if (clean === profileValue(base, field)) delete next[field];
  else next[field] = clean;
  return next;
}

/** Valor integrado de Electsun; `undefined` en lo que la marca no trae (RNC sin verificar, sello, condiciones de pago). */
export function factoryBrandValue(field: BrandFormField): string | undefined {
  if (field === 'rncOrId' || field === 'signatureSealBase64' || field === 'defaultPaymentTerms') return undefined;
  return ELECTSUN_BUILT_IN_BRAND[field];
}

export function canRestoreField(base: CompanyProfile, edits: BrandEdits, field: BrandFormField): boolean {
  const factory = factoryBrandValue(field);
  return factory !== undefined && brandFormValue(base, edits, field) !== factory;
}

/** «Restaurar valores de Electsun»: rellena el formulario con la marca de fábrica; lo que ella no trae no se toca. */
export function restoreBrandValues(base: CompanyProfile, edits: BrandEdits): BrandEdits {
  return BRAND_FORM_FIELDS.reduce((next, field) => {
    const factory = factoryBrandValue(field);
    return factory === undefined ? next : editBrandField(base, next, field, factory);
  }, edits);
}

export const brandSavePatch = (base: CompanyProfile, edits: BrandEdits): Partial<CompanyProfile> => sharedProfilePatch(base, { ...base, ...edits });

/**
 * El perfil confirmado cambió (otro ADMIN guardó) con ediciones pendientes: se conservan sobre lo nuevo y se devuelven
 * los campos que ambos cambiaron, para revisarlos antes de guardar.
 */
export function rebaseBrandEdits(previous: CompanyProfile, next: CompanyProfile, edits: BrandEdits): { edits: BrandEdits; overlapping: BrandFormField[] } {
  const kept: BrandEdits = {};
  const overlapping: BrandFormField[] = [];
  for (const field of BRAND_FORM_FIELDS) {
    const value = edits[field];
    if (value === undefined || value === profileValue(next, field)) continue;
    kept[field] = value;
    if (profileValue(previous, field) !== profileValue(next, field)) overlapping.push(field);
  }
  return { edits: kept, overlapping };
}

export type BrandPageMode =
  | { mode: 'edit' }
  /** ADMIN que ahora no puede guardar: el formulario y sus ediciones siguen a la vista, sin editar. */
  | { mode: 'locked'; reason: CloudAccessReason | 'not_synced' }
  | { mode: 'read' };

export function brandPageMode({ role, access, version }: { role: UserRole | undefined; access: CloudAccess; version: number | undefined }): BrandPageMode {
  if (!isAdminRole(role)) return { mode: 'read' };
  if (!access.ok) return { mode: 'locked', reason: access.reason };
  return version ? { mode: 'edit' } : { mode: 'locked', reason: 'not_synced' };
}

/** Por qué no se pudo guardar, si no es un rechazo de los datos: sin respuesta del servidor o sesión expirada. */
export type BrandSaveFailure = 'unreachable' | 'session';

export interface BrandSaveDeps {
  save: (patch: Partial<CompanyProfile>, baseVersion: number) => Promise<{ success: boolean; error?: string; reason?: BrandSaveFailure }>;
  /** Vuelve a descargar el perfil confirmado. */
  refresh: () => Promise<unknown>;
  /** Perfil confirmado vigente, resuelto con la marca. */
  current: () => CompanyProfile | undefined;
}

export type BrandSaveResult =
  | { status: 'saved'; base: CompanyProfile }
  | { status: 'conflict'; base: CompanyProfile; edits: BrandEdits; overlapping: BrandFormField[] }
  | { status: 'error'; error: string; reason?: BrandSaveFailure };

/** Guarda con CAS. Si el servidor tiene otra versión (409), la descarga y devuelve las ediciones propias sobre ella. */
export async function saveBrandEdits(base: CompanyProfile, edits: BrandEdits, { save, refresh, current }: BrandSaveDeps): Promise<BrandSaveResult> {
  if (!brandFormValue(base, edits, 'name').trim()) return { status: 'error', error: 'Completa la razón social para guardar.' };
  if (!base.organizationProfileVersion) return { status: 'error', error: 'Los datos de la empresa aún no se han sincronizado.' };
  const result = await save(brandSavePatch(base, edits), base.organizationProfileVersion);
  if (result.success) return { status: 'saved', base: current() ?? base };
  await refresh();
  const latest = current();
  if (latest && latest.organizationProfileVersion !== base.organizationProfileVersion) {
    const rebased = rebaseBrandEdits(base, latest, edits);
    // Todo lo propio ya está en la versión nueva: el guardado llegó aunque se perdiera la respuesta.
    return pendingChanges(rebased.edits) ? { status: 'conflict', base: latest, ...rebased } : { status: 'saved', base: latest };
  }
  return { status: 'error', error: result.error || 'No se pudo guardar.', ...(result.reason ? { reason: result.reason } : {}) };
}

export const BRAND_IMAGE_ACCEPT = DOCUMENT_IMAGE_TYPES.join(',');
const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
const IMAGE_REJECTED = 'Usa una imagen PNG, JPEG o WebP de hasta 2 MB.';

/** Imagen elegida → data URL con el tipo real de sus bytes; ni la extensión ni el tipo declarado cuentan. */
export async function readBrandImage(file: File): Promise<{ dataUrl: string; error?: undefined } | { dataUrl?: undefined; error: string }> {
  if (file.size > MAX_IMAGE_BYTES) return { error: IMAGE_REJECTED };
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const type = sniffDocumentFileType(bytes.subarray(0, 16));
    if (!type || !(DOCUMENT_IMAGE_TYPES as readonly string[]).includes(type)) return { error: IMAGE_REJECTED };
    return { dataUrl: bytesToDataUrl(bytes, type) };
  } catch {
    return { error: 'No se pudo leer la imagen.' };
  }
}

/**
 * Lecturas de archivo en curso, por imagen: `start` invalida la anterior de ese campo y devuelve si la suya sigue vigente;
 * `cancel`, la de un campo (al quitarlo o restablecerlo) o todas (al descartar o guardar).
 */
export function createImageReads() {
  const turns: Partial<Record<BrandImageField, symbol>> = {};
  return {
    start(field: BrandImageField): () => boolean {
      const turn = Symbol(field);
      turns[field] = turn;
      return () => turns[field] === turn;
    },
    cancel(field?: BrandImageField): void {
      for (const key of field ? [field] : (Object.keys(turns) as BrandImageField[])) delete turns[key];
    },
  };
}
