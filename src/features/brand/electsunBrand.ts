import { issuerDisplayName, RETIRED_COMPANY_NAMES } from '../../../shared/documentTexts';
import { ELECTSUN_EMBLEM_WATERMARK_BASE64, ELECTSUN_LOGO_COLOR_BASE64, ELECTSUN_LOGO_WHITE_BASE64 } from '../../assets/electsunLogo';
import { DEFAULT_LOCAL_COMPANY, type CompanyProfile } from '../../types/companyProfile';

/**
 * Marca de Electsun que viene de fábrica en la instalación (docs/COMPANY_CENTER.md, «Marca de fábrica»). Es única: la
 * app emite como Electsun con sesión y sin ella. Regla de resolución (`brandedOrganizationCompany`): manda el último
 * perfil confirmado por el servidor; un campo que el servidor no envía usa el de fábrica y uno vacío (`''`) es un dato
 * que ADMIN quitó. Nada de esto reescribe propuestas guardadas: solo decide qué copian los documentos nuevos.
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
  ...DEFAULT_LOCAL_COMPANY,
  ...ELECTSUN_BUILT_IN_BRAND,
  id: ELECTSUN_BRAND_COMPANY_ID,
  isDefault: false,
  createdAt: '1970-01-01T00:00:00.000Z',
  updatedAt: '1970-01-01T00:00:00.000Z',
});

/**
 * El membrete local de fábrica sin configurar («Mi empresa», o el nombre que sembraba el producto antes): el que estaba
 * activo en una instalación nueva antes de iniciar sesión. No es una empresa elegida por nadie.
 */
export function isUnconfiguredFactoryCompany(company: CompanyProfile | undefined): company is CompanyProfile {
  return !!company && company.id === DEFAULT_LOCAL_COMPANY.id
    && (RETIRED_COMPANY_NAMES.includes(company.name) || issuerDisplayName(company) === DEFAULT_LOCAL_COMPANY.name);
}

/**
 * ¿El servidor envió este campo en el perfil confirmado? Con la lista guardada (`organizationProfileFields`) es exacto.
 * Un perfil aplicado por una versión anterior no la tiene hasta la próxima sincronización: entonces cuenta como enviado
 * todo campo con valor, también vacío (puede ser un dato quitado por ADMIN), y como ausente lo que nunca llegó.
 */
function sentByServer(company: CompanyProfile, field: BrandField): boolean {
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

/**
 * Un membrete guardado tal como lo ven los documentos nuevos: el de la organización y el local de fábrica sin configurar,
 * con la marca; cualquier otro, tal cual. Las plantillas de documento se comparan con esta identidad.
 */
export function brandedCompany(company: CompanyProfile): CompanyProfile {
  if (company.organizationId) return brandedOrganizationCompany(company);
  return isUnconfiguredFactoryCompany(company) ? builtInFor(company) : company;
}

/**
 * Emisor de los documentos NUEVOS (propuestas, cotizaciones, propuestas del asistente) y el que se muestra como activo.
 * - El membrete de la organización: resuelto con la marca de fábrica.
 * - El local de fábrica sin configurar: el de la organización si ya se sincronizó; si no (sin sesión o sin sincronizar),
 *   la marca de fábrica. Así en línea y sin conexión salen los mismos datos de Electsun, nunca «Mi empresa».
 * - Un membrete local configurado: tal cual.
 */
export function resolveIssuerCompany(state: { companies: readonly CompanyProfile[]; activeCompanyId: string }): CompanyProfile {
  const active = state.companies.find((company) => company.id === state.activeCompanyId) ?? state.companies[0] ?? DEFAULT_LOCAL_COMPANY;
  if (active.organizationId) return brandedOrganizationCompany(active);
  if (isUnconfiguredFactoryCompany(active)) {
    const organization = state.companies.find((company) => company.organizationId);
    return organization ? brandedOrganizationCompany(organization) : builtInFor(active);
  }
  return active;
}

/**
 * Emisor de un documento nuevo que nace de una propuesta (convertirla en cotización): su membrete si es uno configurado
 * (el de la organización, resuelto con la marca); si era el local de fábrica sin configurar, la marca (la de la
 * organización si ya se sincronizó); si ya no existe, el de los documentos nuevos.
 */
export function issuerCompanyForProposal(
  state: { companies: readonly CompanyProfile[]; activeCompanyId: string }, companyProfileId: string | undefined,
): CompanyProfile {
  const own = companyProfileId ? state.companies.find((company) => company.id === companyProfileId) : undefined;
  if (!own) return resolveIssuerCompany(state);
  if (own.organizationId) return brandedOrganizationCompany(own);
  if (!isUnconfiguredFactoryCompany(own)) return own;
  const organization = state.companies.find((company) => company.organizationId);
  return organization ? brandedOrganizationCompany(organization) : builtInFor(own);
}

/** Perfil de Electsun para aplicar explícitamente a una organización verificada (nunca detectándola por el nombre). */
export const ELECTSUN_COMPANY_PROFILE: Partial<CompanyProfile> = {
  name: ELECTSUN_BUILT_IN_BRAND.name,
  commercialName: ELECTSUN_BUILT_IN_BRAND.commercialName,
  rncOrId: '',
  phone: ELECTSUN_BUILT_IN_BRAND.phone,
  email: ELECTSUN_BUILT_IN_BRAND.email,
  address: ELECTSUN_BUILT_IN_BRAND.address,
  website: ELECTSUN_BUILT_IN_BRAND.website,
  slogan: ELECTSUN_BUILT_IN_BRAND.slogan,
  instagram: ELECTSUN_BUILT_IN_BRAND.instagram,
  logoBase64: ELECTSUN_BUILT_IN_BRAND.logoBase64,
  watermarkLogoBase64: ELECTSUN_BUILT_IN_BRAND.watermarkLogoBase64,
  primaryColor: ELECTSUN_BUILT_IN_BRAND.primaryColor,
  accentColor: ELECTSUN_BUILT_IN_BRAND.accentColor,
};
