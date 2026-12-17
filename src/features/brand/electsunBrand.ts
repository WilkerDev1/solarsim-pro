import { isPlaceholderCompanyName, issuerDisplayName, RETIRED_COMPANY_NAMES } from '../../../shared/documentTexts';
import { ELECTSUN_EMBLEM_WATERMARK_BASE64, ELECTSUN_LOGO_COLOR_BASE64, ELECTSUN_LOGO_WHITE_BASE64 } from '../../assets/electsunLogo';
import { ELECTSUN_PROVISIONAL_SIGNATURE_BASE64, ELECTSUN_PROVISIONAL_STAMP_BASE64 } from '../../assets/electsunStampAndSignature';
import { DEFAULT_LOCAL_COMPANY, type CompanyProfile } from '../../types';
import { FACTORY_EXAMPLE_COMPANY } from '../../store/persistence/companyProfiles';

/**
 * Marca de Electsun que viene de fábrica en la instalación (docs/COMPANY_CENTER.md, «Marca de fábrica»). Es única: la
 * app emite como Electsun con sesión y sin ella. Regla de resolución (`brandedOrganizationCompany`): manda el último
 * perfil confirmado por el servidor; un campo que el servidor no envía usa el de fábrica y uno vacío (`''`) es un dato
 * que ADMIN quitó. Nada de esto reescribe propuestas guardadas: decide qué copian los documentos nuevos. El nombre de
 * marcador «Mi empresa» nunca es un nombre propio: en un membrete (`namedIssuer`) o guardado en una propuesta
 * (`isInheritedIssuerName`, `documentCompany`) siempre da paso al del emisor.
 */

/** Campos de la marca que el perfil del servidor puede sustituir (o quitar con `''`). */
export const BRAND_FIELDS = [
  'name', 'commercialName', 'rncOrId', 'phone', 'email', 'address', 'website', 'slogan', 'instagram',
  'logoBase64', 'watermarkLogoBase64', 'primaryColor', 'accentColor',
] as const satisfies readonly (keyof CompanyProfile)[];
export type BrandField = (typeof BRAND_FIELDS)[number];

/** Identidad revisada de Electsun (contactos y logos del repositorio). El RNC de ejemplo histórico no es un dato fiscal verificado. */
export const ELECTSUN_BUILT_IN_BRAND: Required<Pick<CompanyProfile, BrandField | 'logoOnDarkBase64'>> = {
  name: 'Electsun S.R.L.',
  commercialName: 'ELECTSUN SRL',
  rncOrId: '',
  phone: '+1 (809) 378-6590',
  email: 'info@electsun.com.do',
  address: 'Calle Ercilia Pepín #1, Plaza Toledo | Local 307 | Arroyo Manzano | Santo Domingo, RD',
  website: 'electsun.net',
  slogan: 'El sol a tu favor',
  instagram: 'Electsunrd',
  /** Logo a color, para fondos claros (portada, visor web, cotizaciones). */
  logoBase64: ELECTSUN_LOGO_COLOR_BASE64,
  /** Logo blanco, para fondos oscuros (banda de color de la cabecera del PDF). */
  logoOnDarkBase64: ELECTSUN_LOGO_WHITE_BASE64,
  watermarkLogoBase64: ELECTSUN_EMBLEM_WATERMARK_BASE64,
  primaryColor: '#059669',
  accentColor: '#0284c7',
};

/** Id del membrete de la marca de fábrica cuando no hay ninguno propio que la represente (solo en memoria). */
export const ELECTSUN_BRAND_COMPANY_ID = 'electsun-brand';

/** La marca de fábrica como membrete (solo en memoria; nunca se guarda en `companies[]`). */
export const ELECTSUN_BRAND_COMPANY: CompanyProfile = Object.freeze({
  ...DEFAULT_LOCAL_COMPANY, ...ELECTSUN_BUILT_IN_BRAND, id: ELECTSUN_BRAND_COMPANY_ID, isDefault: false, createdAt: '1970-01-01T00:00:00.000Z',
  updatedAt: '1970-01-01T00:00:00.000Z',
});

const FACTORY_NAMES = [DEFAULT_LOCAL_COMPANY.name, ...RETIRED_COMPANY_NAMES];

/**
 * Regla histórica de `documentCompany` para elegir el membrete de la organización en las propuestas guardadas: el local
 * de fábrica con un nombre sembrado. No basta para decidir que estaba sin configurar (puede tener datos propios).
 */
export function isFactoryNamedCompany(company: CompanyProfile | undefined): company is CompanyProfile {
  return !!company && company.id === DEFAULT_LOCAL_COMPANY.id
    && (RETIRED_COMPANY_NAMES.includes(company.name) || isPlaceholderCompanyName(issuerDisplayName(company)));
}

const emptyOrExample = (company: CompanyProfile, field: keyof CompanyProfile) => {
  const value = company[field];
  return value === undefined || value === '' || value === FACTORY_EXAMPLE_COMPANY[field];
};

/**
 * El membrete local de fábrica SIN configurar, con evidencia: su id, un nombre sembrado («Mi empresa» o los de
 * `RETIRED_COMPANY_NAMES`) sin nombre comercial propio, y ningún dato propio (identidad fiscal, contacto, lema, logos,
 * sello; los valores de ejemplo antiguos no cuentan). Ante cualquier personalización, es un membrete configurado.
 */
export function isUnconfiguredFactoryCompany(company: CompanyProfile | undefined): company is CompanyProfile {
  if (!company || company.id !== DEFAULT_LOCAL_COMPANY.id || !FACTORY_NAMES.includes(company.name)) return false;
  const commercial = company.commercialName?.trim() ?? '';
  if (commercial && !FACTORY_NAMES.includes(commercial)) return false;
  return (['rncOrId', 'phone', 'email', 'address', 'website', 'slogan', 'instagram', 'logoBase64', 'watermarkLogoBase64', 'signatureSealBase64'] as const)
    .every((field) => emptyOrExample(company, field));
}

/**
 * ¿El servidor envió este campo en el perfil confirmado? Con la lista guardada (`organizationProfileFields`) es exacto.
 * Un perfil aplicado por una versión anterior no la tiene hasta la próxima sincronización: entonces cuenta como enviado
 * todo campo con valor, también vacío (puede ser un dato quitado por ADMIN), y como ausente lo que nunca llegó. El nombre
 * de marcador («Mi empresa») cuenta como ausente: no es un nombre.
 */
function sentByServer(company: CompanyProfile, field: BrandField | 'signatureSealBase64'): boolean {
  if (isPlaceholderCompanyName(company[field])) return false;
  return company.organizationProfileFields ? company.organizationProfileFields.includes(field) : company[field] !== undefined;
}

const branded = new WeakMap<CompanyProfile, CompanyProfile>();

/**
 * Membrete de la organización resuelto con la marca de fábrica: lo que envió el servidor manda (también `''`); lo que
 * no envió, el de fábrica. El logo para fondo oscuro es el blanco de fábrica solo si el logo vigente es el de fábrica:
 * con un logo propio de la organización, la cabecera usa ese mismo logo, como siempre. Misma referencia para el mismo
 * membrete (los selectores del store la comparan por identidad).
 */
export function brandedOrganizationCompany(company: CompanyProfile): CompanyProfile {
  const cached = branded.get(company);
  if (cached) return cached;
  const result: CompanyProfile = { ...company };
  const target = result as unknown as Record<BrandField, string>;
  for (const field of BRAND_FIELDS) if (!sentByServer(company, field)) target[field] = ELECTSUN_BUILT_IN_BRAND[field];
  result.logoOnDarkBase64 = result.logoBase64 && result.logoBase64 === ELECTSUN_BUILT_IN_BRAND.logoBase64 ? ELECTSUN_BUILT_IN_BRAND.logoOnDarkBase64 : undefined;
  branded.set(company, result);
  return result;
}

const builtIn = new WeakMap<CompanyProfile, CompanyProfile>();

/** El membrete local de fábrica sin configurar, presentado con la marca de fábrica (conserva su id y sus plantillas). */
function builtInFor(company: CompanyProfile): CompanyProfile {
  const cached = builtIn.get(company);
  if (cached) return cached;
  const result: CompanyProfile = { ...company, ...ELECTSUN_BUILT_IN_BRAND };
  builtIn.set(company, result);
  return result;
}

/** ¿Es el membrete local de fábrica sin configurar presentado con la marca (`builtInFor`)? Solo la marca trae logo blanco. */
export const isBuiltInIssuer = (company: CompanyProfile): boolean => company.id === DEFAULT_LOCAL_COMPANY.id && !!company.logoOnDarkBase64;

const renamed = new WeakMap<CompanyProfile, CompanyProfile>();

/** El membrete con los nombres de otro y todo lo demás suyo. Misma referencia mientras los nombres no cambien (selectores). */
export function withIssuerNames(company: CompanyProfile, { name, commercialName }: Pick<CompanyProfile, 'name' | 'commercialName'>): CompanyProfile {
  if (company.name === name && company.commercialName === commercialName) return company;
  const cached = renamed.get(company);
  if (cached && cached.name === name && cached.commercialName === commercialName) return cached;
  const result: CompanyProfile = { ...company, name, commercialName };
  renamed.set(company, result);
  return result;
}

/** El emisor vigente de la app: el membrete de la organización resuelto con la marca o, sin él, la marca de fábrica. */
function currentBrand(companies: readonly CompanyProfile[]): CompanyProfile {
  const organization = companies.find((company) => company.organizationId);
  return organization ? brandedOrganizationCompany(organization) : ELECTSUN_BRAND_COMPANY;
}

/**
 * Un membrete que se llama «Mi empresa» (con datos propios o no) lleva el nombre del emisor vigente; sus demás datos no
 * cambian. Si solo una de sus dos casillas de nombre es el marcador, manda la otra.
 */
export function namedIssuer(company: CompanyProfile, companies: readonly CompanyProfile[]): CompanyProfile {
  if (!isPlaceholderCompanyName(company.name) && !isPlaceholderCompanyName(company.commercialName)) return company;
  if (company.organizationId) return withIssuerNames(company, brandedOrganizationCompany(company));
  const own = [company.name, company.commercialName?.trim()].find((name) => name && !isPlaceholderCompanyName(name));
  return withIssuerNames(company, own ? { name: own, commercialName: own } : currentBrand(companies));
}

/**
 * Un membrete guardado tal como lo ven los documentos nuevos: el de la organización y el local de fábrica sin configurar,
 * con la marca; cualquier otro, tal cual (salvo el nombre de marcador, `namedIssuer`). Las plantillas de documento se
 * comparan con esta identidad.
 */
export function brandedCompany(company: CompanyProfile, companies: readonly CompanyProfile[]): CompanyProfile {
  if (company.organizationId) return brandedOrganizationCompany(company);
  return isUnconfiguredFactoryCompany(company) ? builtInFor(company) : namedIssuer(company, companies);
}

/**
 * Emisor de los documentos NUEVOS (propuestas, cotizaciones, propuestas del asistente) y el que se muestra como activo.
 * - El membrete de la organización: resuelto con la marca de fábrica.
 * - El local de fábrica sin configurar: el de la organización si ya se sincronizó; si no (sin sesión o sin sincronizar),
 *   la marca de fábrica. Así en línea y sin conexión salen los mismos datos de Electsun, nunca «Mi empresa».
 * - Un membrete local configurado: tal cual (si no tiene nombre, con el del emisor vigente: `namedIssuer`).
 */
export function resolveIssuerCompany(state: { companies: readonly CompanyProfile[]; activeCompanyId: string }): CompanyProfile {
  return newDocumentIssuer(state.companies.find((company) => company.id === state.activeCompanyId) ?? state.companies[0] ?? DEFAULT_LOCAL_COMPANY, state.companies);
}

function newDocumentIssuer(company: CompanyProfile, companies: readonly CompanyProfile[]): CompanyProfile {
  const organization = companies.find((candidate) => candidate.organizationId);
  return isUnconfiguredFactoryCompany(company) && organization ? brandedOrganizationCompany(organization) : brandedCompany(company, companies);
}

/**
 * Emisor de un documento nuevo que nace de una propuesta (convertirla en cotización): su membrete con la misma regla que
 * los documentos nuevos; si ya no existe, el de los documentos nuevos.
 */
export function issuerCompanyForProposal(
  state: { companies: readonly CompanyProfile[]; activeCompanyId: string }, companyProfileId: string | undefined,
): CompanyProfile {
  const own = companyProfileId ? state.companies.find((company) => company.id === companyProfileId) : undefined;
  return own ? newDocumentIssuer(own, state.companies) : resolveIssuerCompany(state);
}

/**
 * ¿Emite este membrete con la marca de fábrica de Electsun? El de la organización, el local de fábrica sin configurar
 * (tal cual o ya presentado con la marca, `isBuiltInIssuer`) y la propia marca de fábrica. Un membrete local
 * configurado es de otra empresa (o de Electsun con sus propios datos): nunca recibe nada provisional.
 */
export function isElectsunBrandIssuer(company: CompanyProfile | undefined): company is CompanyProfile {
  if (!company) return false;
  return !!company.organizationId || company.id === ELECTSUN_BRAND_COMPANY_ID || isUnconfiguredFactoryCompany(company) || isBuiltInIssuer(company);
}

/**
 * Sello provisional de fábrica de Electsun para los BORRADORES de este membrete, o `null`. Solo para la marca de
 * Electsun (`isElectsunBrandIssuer`) y solo mientras el servidor no haya enviado un sello propio: uno subido en el
 * perfil de la empresa manda y uno quitado por ADMIN (`''`) se respeta (sin sello). Un sello de «Firmas y sellos»
 * manda sobre este (`printedStamp`). No reescribe cotizaciones bloqueadas: se fija en `design.stampImage` al emitir.
 */
export function provisionalSealFor(company: CompanyProfile | undefined): string | null {
  if (!isElectsunBrandIssuer(company)) return null;
  if (company.organizationId && sentByServer(company, 'signatureSealBase64')) return null;
  // El local de fábrica sin configurar no tiene sello propio (si lo tuviera, sería un membrete configurado).
  if (!company.organizationId && company.signatureSealBase64) return null;
  return ELECTSUN_PROVISIONAL_STAMP_BASE64;
}

/**
 * Imagen de la firma provisional de fábrica de Electsun para los BORRADORES de este membrete, o `null`. Una firma de
 * «Firmas y sellos» (elegida o predeterminada) manda siempre (`printedSignature`).
 */
export function provisionalSignatureImageFor(company: CompanyProfile | undefined): string | null {
  return isElectsunBrandIssuer(company) ? ELECTSUN_PROVISIONAL_SIGNATURE_BASE64 : null;
}

/** Perfil de Electsun para aplicar explícitamente a una organización verificada (nunca detectándola por el nombre). */
export const ELECTSUN_COMPANY_PROFILE: Partial<CompanyProfile> = {
  name: ELECTSUN_BUILT_IN_BRAND.name, commercialName: ELECTSUN_BUILT_IN_BRAND.commercialName, rncOrId: '', phone: ELECTSUN_BUILT_IN_BRAND.phone,
  email: ELECTSUN_BUILT_IN_BRAND.email, address: ELECTSUN_BUILT_IN_BRAND.address, website: ELECTSUN_BUILT_IN_BRAND.website,
  slogan: ELECTSUN_BUILT_IN_BRAND.slogan, instagram: ELECTSUN_BUILT_IN_BRAND.instagram, logoBase64: ELECTSUN_BUILT_IN_BRAND.logoBase64,
  watermarkLogoBase64: ELECTSUN_BUILT_IN_BRAND.watermarkLogoBase64, primaryColor: ELECTSUN_BUILT_IN_BRAND.primaryColor,
  accentColor: ELECTSUN_BUILT_IN_BRAND.accentColor,
};

/** Campos del perfil compartido que guarda el servidor (`server/src/modules/companies.ts`). */
export const SHARED_PROFILE_FIELDS = [
  'name', 'commercialName', 'rncOrId', 'phone', 'email', 'address', 'website', 'defaultPaymentTerms', 'defaultWarrantyNotes', 'slogan', 'instagram',
  'primaryColor', 'accentColor', 'logoBase64', 'signatureSealBase64', 'watermarkLogoBase64',
] as const satisfies readonly (keyof CompanyProfile)[];

/**
 * Lo que «Empresa y marca» envía al guardar el perfil compartido: la razón social (obligatoria) y solo los campos
 * que cambiaron respecto de lo mostrado (`shown`, resuelto con la marca). Lo que no se tocó sigue ausente en el servidor
 * y sigue a la marca de fábrica; vaciar un campo lo envía como `''` (quitado).
 */
export function sharedProfilePatch(shown: Partial<CompanyProfile>, draft: Partial<CompanyProfile>): Partial<CompanyProfile> {
  const patch: Record<string, string> = { name: (draft.name ?? '').trim() };
  for (const field of SHARED_PROFILE_FIELDS) {
    if (field === 'name') continue;
    const value = (draft[field] as string | undefined) ?? '';
    if (value !== ((shown[field] as string | undefined) ?? '')) patch[field] = value;
  }
  return patch as Partial<CompanyProfile>;
}
