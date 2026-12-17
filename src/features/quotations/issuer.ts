import { normalizeTaxId } from '../../../shared/clients';
import { QUOTATION_LIMITS } from '../../../shared/quotations';
import { DOCUMENT_IMAGE_TYPES, normalizeDocumentDataUrl } from '../../../shared/fileSignatures';
import type { CompanyProfile } from '../../types/companyProfile';
import type { QuotationIssuer } from '../../types/quotation';
import { ELECTSUN_BRAND_COMPANY, namedIssuer, provisionalSealFor, provisionalSignatureImageFor, resolveIssuerCompany } from '../brand/electsunBrand';
import { foldText } from '../../../shared/text';

/** RNC de ejemplo de los perfiles antiguos: nunca se copia a un documento (mismo criterio que las propuestas). */
const EXAMPLE_RNC = '1-31-12345-6';

/** Comienzo del mensaje de `validateQuotationContent` ante un logo que la cotización no admite (SVG, demasiado grande…). */
export const LOGO_REJECTED = 'El logo del emisor';

export const EMPTY_QUOTATION_ISSUER: QuotationIssuer = { name: '', taxId: '', address: '', phone: '', email: '', website: '', logo: '' };

const clip = (value: string | undefined, max: number) => (value ?? '').trim().slice(0, max);

/**
 * Logo con el tipo real de sus bytes (un JPEG guardado como PNG pasa a `image/jpeg`; si no, el servidor lo
 * rechazaría en cada publicación). Un data URL que no es PNG, JPEG ni WebP se deja tal cual: la validación de la
 * cotización lo rechaza y el borrador nace sin logo (`LOGO_REJECTED`).
 */
function realTypeLogo(logo: string): string {
  if (!logo.startsWith('data:')) return logo;
  return normalizeDocumentDataUrl(logo, DOCUMENT_IMAGE_TYPES) ?? logo;
}

/**
 * Emisor de una cotización nueva, copiado del membrete (docs/COMPANY_CENTER.md): identidad, contacto y logo tal como
 * los tenga. Cada texto se recorta a su límite de la cotización (`QUOTATION_LIMITS`), así un membrete con un dato muy
 * largo nunca impide crearla. El nombre es la razón social: la cotización lo imprime con el RNC (la propuesta muestra el
 * nombre comercial, `issuerDisplayName`). Sin membrete queda vacío; editar el membrete después no reescribe cotizaciones.
 */
export function issuerFromCompany(company: CompanyProfile | null | undefined): QuotationIssuer {
  if (!company) return { ...EMPTY_QUOTATION_ISSUER };
  return {
    name: clip(company.name, QUOTATION_LIMITS.label),
    taxId: company.rncOrId && company.rncOrId !== EXAMPLE_RNC ? clip(company.rncOrId, QUOTATION_LIMITS.taxId) : '',
    address: clip(company.address, QUOTATION_LIMITS.address),
    phone: clip(company.phone, QUOTATION_LIMITS.phone),
    email: clip(company.email, QUOTATION_LIMITS.label),
    website: clip(company.website, QUOTATION_LIMITS.label),
    logo: realTypeLogo(company.logoBase64 ?? ''),
  };
}

const nameKey = (value: string | undefined) => foldText(value).replace(/[^a-z0-9&]+/g, ' ').trim();

/**
 * Membrete que emitió la cotización: el de RNC igual (normalizado) si la cotización tiene RNC; si no, el de nombre
 * igual (normalizado), tal como está guardado o con el nombre que lleva en los documentos. Sin
 * coincidencia, ninguno: el sello de otra empresa nunca se imprime.
 */
export function companyForIssuer(companies: readonly CompanyProfile[], issuer: Pick<QuotationIssuer, 'name' | 'taxId'>): CompanyProfile | undefined {
  const taxId = normalizeTaxId(issuer.taxId);
  if (taxId) return companies.find((company) => company.rncOrId !== EXAMPLE_RNC && normalizeTaxId(company.rncOrId) === taxId);
  const name = nameKey(issuer.name);
  return name ? companies.find((company) => nameKey(company.name) === name) ?? companies.find((company) => nameKey(namedIssuer(company, companies).name) === name) : undefined;
}

/** Sello del membrete que emitió la cotización, o `null`. */
export function stampForIssuer(companies: readonly CompanyProfile[], issuer: Pick<QuotationIssuer, 'name' | 'taxId'>): string | null {
  return companyForIssuer(companies, issuer)?.signatureSealBase64 || null;
}

/**
 * Membrete de marca de un emisor: el guardado que lo emitió o, si no hay ninguno (sin sesión, sin membretes) y la
 * cotización lleva el nombre de la marca de fábrica sin RNC, la propia marca de Electsun.
 */
function brandCompanyForIssuer(companies: readonly CompanyProfile[], issuer: Pick<QuotationIssuer, 'name' | 'taxId'>): CompanyProfile | undefined {
  const company = companyForIssuer(companies, issuer);
  if (company || normalizeTaxId(issuer.taxId)) return company;
  const name = nameKey(issuer.name);
  return name && [ELECTSUN_BRAND_COMPANY.name, ELECTSUN_BRAND_COMPANY.commercialName].some((brand) => nameKey(brand) === name) ? ELECTSUN_BRAND_COMPANY : undefined;
}

/**
 * Sello y firma provisionales de fábrica de Electsun para los borradores de este emisor (`provisionalSealFor`,
 * `provisionalSignatureImageFor`): solo para la marca de Electsun, nunca para otra empresa. Cadenas constantes (o `null`),
 * aptas para un selector del store.
 */
export function provisionalStampForIssuer(companies: readonly CompanyProfile[], issuer: Pick<QuotationIssuer, 'name' | 'taxId'>): string | null {
  return provisionalSealFor(brandCompanyForIssuer(companies, issuer));
}
export function provisionalSignatureForIssuer(companies: readonly CompanyProfile[], issuer: Pick<QuotationIssuer, 'name' | 'taxId'>): string | null {
  return provisionalSignatureImageFor(brandCompanyForIssuer(companies, issuer));
}

/** El membrete que usarían las propuestas nuevas: el activo con la marca de fábrica de Electsun (`resolveIssuerCompany`). */
export function newDocumentCompany(state: { companies: readonly CompanyProfile[]; activeCompanyId: string }): CompanyProfile | undefined {
  return resolveIssuerCompany(state);
}
