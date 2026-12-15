// Caracterización: lo que imprime hoy cada propuesta GUARDADA en los datos del emisor (`company.*`, logos de portada,
// cabecera y web, cabecera y portada del PDF, página de cotización y datos del enlace publicado), según su membrete y lo
// que hay en el equipo (sin sesión, con un membrete local configurado, con el de la organización). La marca de fábrica de
// Electsun solo afecta a lo que se crea a partir de ahora: lo guardado nunca cambia en silencio. Las propuestas se
// escriben aquí tal como quedaron guardadas (literales), sin pasar por la copia del membrete de la versión actual.
// Diferencias deliberadas al llegar la marca: un nombre guardado «Mi empresa» sigue siempre al emisor (su membrete, la
// organización o, sin ellos, la marca de fábrica), también escrito a mano (decisión del usuario, 2026-12-11: «que pasen
// todos a Electsun»); y en las propuestas del membrete local de fábrica SIN configurar, lo que nunca guardaron. Lo que sí
// guardaron (contacto vacío o editado, sin logo) se imprime igual. Los demás membretes, plantillas y enlaces no cambian.
// Regenerar a propósito: UPDATE_GOLDEN=1 npm test -- BrandSavedProposalsGolden, y justificar el diff en el PR.
import { createHash } from 'node:crypto';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { assertGolden, goldenJson } from './support/golden';
import { BENCHMARK_PROJECT } from '../engine/referenceCase';
import { calculateProjectFinancialSummary } from '../engine/financeEngine';
import { DEFAULT_LOCAL_COMPANY, type CompanyProfile } from '../types/companyProfile';
import type { DocumentCustomization, ProjectSimulation } from '../types';
import { buildDocumentTextContext, documentCompany } from '../utils/documentTextContext';
import { resolveDocumentText } from '../../shared/documentTexts';
import { documentLogo, webHeaderLogo } from '../utils/documentLogo';
import { companyDocumentCustomization, withoutCompanyIdentity } from '../utils/companyDocumentTemplate';
import { publishedIssuerFields } from '../services/shareProposalService';
import { PDF_COLOR_THEMES } from '../constants/pdfThemes';
import { DocumentEditorProvider } from '../components/pdf/editor/DocumentEditorContext';
import { PDFHeaderBanner } from '../components/pdf/PDFHeaderBanner';
import { PDFCoverPage } from '../components/pdf/pages/PDFCoverPage';
import { PDFPage2Quotation } from '../components/pdf/pages/PDFPage2Quotation';
import { ELECTSUN_EMBLEM_WATERMARK_BASE64, ELECTSUN_LOGO_COLOR_BASE64, ELECTSUN_LOGO_WHITE_BASE64 } from '../assets/electsunLogo';
import { PDF_COVER_HERO_BASE64 } from '../assets/pdfGraphicAssets';

const STAMP = '2026-01-01T00:00:00.000Z';
const ORG_LOGO = 'data:image/png;base64,T1JHLWxvZ28=';
const LOCAL_LOGO = 'data:image/png;base64,TE9DQUwtbG9nbw==';
const DELETED_LOGO = 'data:image/png;base64,Qk9SUkFETw==';
const LOGOS: Record<string, string> = {
  [ELECTSUN_LOGO_COLOR_BASE64]: 'electsun-color', [ELECTSUN_LOGO_WHITE_BASE64]: 'electsun-white', [ELECTSUN_EMBLEM_WATERMARK_BASE64]: 'electsun-emblem',
  [ORG_LOGO]: 'org-logo', [LOCAL_LOGO]: 'local-logo', [DELETED_LOGO]: 'deleted-logo',
};
const logo = (value: string | undefined) => (value === undefined ? '(ninguno)' : value === '' ? '(vacío)' : LOGOS[value] ?? `otro:${hash(value)}`);
const hash = (value: string) => createHash('sha256').update(value).digest('hex').slice(0, 16);
// La foto de la portada es un recurso del paquete: en Node su URL es la ruta absoluta del repositorio. Se fija antes de resumir
// para que la copia dorada no dependa de dónde esté el repositorio (antes era un data URI incrustado y sí era estable).
const stableCover = (html: string) => html.replaceAll(PDF_COVER_HERO_BASE64, 'pdf-cover-hero.jpg');

// Membretes tal como los guarda hoy el equipo.
const factoryDefault: CompanyProfile = { ...DEFAULT_LOCAL_COMPANY, createdAt: STAMP, updatedAt: STAMP };
const local: CompanyProfile = {
  ...factoryDefault, id: 'comp-local', isDefault: false, name: 'Solar Caribe Dominicana SRL', commercialName: 'Solar Caribe', rncOrId: '1-01-00000-1',
  phone: '809-000-0002', email: 'ventas@solarcaribe.example', address: 'Av. Local 2, Santiago', website: 'solarcaribe.example', slogan: 'Energía local',
  logoBase64: LOCAL_LOGO,
};
/** Perfil de la organización como lo aplica `syncOrganizationCompanyProfile`: sobre el membrete local de fábrica. */
const orgFrom = (profile: Partial<CompanyProfile>): CompanyProfile => ({
  ...factoryDefault, ...profile, id: 'org-company:org-qa', organizationId: 'org-qa', organizationProfileVersion: 3, isDefault: true, createdAt: STAMP, updatedAt: STAMP,
});
const org = orgFrom({
  name: 'Electsun S.R.L.', commercialName: 'ELECTSUN SRL', rncOrId: '1-31-00000-9', phone: '+1 (809) 378-6590', email: 'info@electsun.com.do',
  address: 'Calle Ercilia Pepín #1, Plaza Toledo | Local 307 | Arroyo Manzano | Santo Domingo, RD', website: 'electsun.net', logoBase64: ORG_LOGO,
});
/** Organización con el perfil mínimo (solo razón social y RNC, sin logo ni nombre comercial). */
const orgMinimal = orgFrom({ name: 'Electsun S.R.L.', rncOrId: '' });

/** Perfil aplicado por esta versión: guarda la lista de campos que envió el servidor (solo razón social, RNC y teléfono). */
const orgListed: CompanyProfile = { ...orgFrom({ name: 'Electsun S.R.L.', rncOrId: '', phone: '809-111-2222' }), organizationProfileFields: ['name', 'rncOrId', 'phone'] };

const environments: Record<string, CompanyProfile[]> = {
  'sin sesión, solo el membrete de fábrica': [factoryDefault],
  'sin sesión, con un membrete local configurado': [factoryDefault, local],
  'con la organización (perfil completo)': [org, { ...factoryDefault, isDefault: false }, local],
  'con la organización (perfil mínimo)': [orgMinimal, { ...factoryDefault, isDefault: false }],
  'con la organización sincronizada con la lista de campos': [orgListed, { ...factoryDefault, isDefault: false }],
  'con la organización, sin el membrete de fábrica': [org, local],
};

// Propuestas guardadas: la copia del emisor que hizo cada versión al crearlas.
const snapshot = (fields: Partial<DocumentCustomization>): Partial<DocumentCustomization> => fields;
const orgSnapshot = snapshot({
  companyName: 'ELECTSUN SRL', companyPhone: '+1 (809) 378-6590', companyEmail: 'info@electsun.com.do', companyRnc: '1-31-00000-9',
  companyFooterText: 'Calle Ercilia Pepín #1, Plaza Toledo | Local 307 | Arroyo Manzano | Santo Domingo, RD', companyWebsite: 'electsun.net',
  companyInstagram: '', companySlogan: '', coverLogoBase64: ORG_LOGO, headerLogoBase64: ORG_LOGO, webHeaderLogoBase64: ORG_LOGO, watermarkLogoBase64: '',
});
const factorySnapshot = snapshot({
  companyName: 'Mi empresa', companyPhone: '', companyEmail: '', companyRnc: '', companyFooterText: '', companyWebsite: '', companyInstagram: '',
  companySlogan: '', coverLogoBase64: '', headerLogoBase64: '', webHeaderLogoBase64: '', watermarkLogoBase64: '',
});
const proposals: Record<string, { companyProfileId?: string; customization: Partial<DocumentCustomization> }> = {
  'membrete de la organización': { companyProfileId: org.id, customization: orgSnapshot },
  'membrete de la organización con el nombre sembrado': { companyProfileId: org.id, customization: { ...orgSnapshot, companyName: 'Electsun Dominicana S.R.L.' } },
  'membrete de la organización con la razón social copiada': { companyProfileId: org.id, customization: { ...orgSnapshot, companyName: 'Electsun S.R.L.' } },
  'membrete local configurado': {
    companyProfileId: local.id,
    customization: snapshot({
      companyName: 'Solar Caribe', companyPhone: local.phone, companyEmail: local.email, companyRnc: local.rncOrId, companyFooterText: local.address,
      companyWebsite: local.website, companyInstagram: '', companySlogan: 'Energía local', coverLogoBase64: LOCAL_LOGO, headerLogoBase64: LOCAL_LOGO, webHeaderLogoBase64: LOCAL_LOGO, watermarkLogoBase64: '',
    }),
  },
  'membrete local de fábrica sin configurar («Mi empresa»)': { companyProfileId: factoryDefault.id, customization: factorySnapshot },
  'membrete local de fábrica con el nombre sembrado': { companyProfileId: factoryDefault.id, customization: { ...factorySnapshot, companyName: 'Electsun Dominicana S.R.L.' } },
  'membrete borrado': {
    companyProfileId: 'comp-borrado',
    customization: snapshot({
      companyName: 'Empresa Borrada', companyPhone: '809-000-0003', companyEmail: 'b@borrada.example', companyRnc: '', companyFooterText: 'Calle Borrada',
      companyWebsite: '', companyInstagram: '', companySlogan: '', coverLogoBase64: DELETED_LOGO, headerLogoBase64: DELETED_LOGO, webHeaderLogoBase64: DELETED_LOGO, watermarkLogoBase64: '',
    }),
  },
  // Sin configurar, con solo el teléfono editado en la hoja: el nombre sigue al emisor igual que sin editarlo.
  'membrete local de fábrica sin configurar, con el teléfono editado': { companyProfileId: factoryDefault.id, customization: { ...factorySnapshot, companyPhone: '809-777-8888' } },
  // El membrete de fábrica se configuró como «Acme» y luego se borró; «Mi empresa» se escribió a mano. Antes quedaba
  // congelado; por la decisión del usuario (2026-12-11) tampoco se conserva. Sus otros datos, sí.
  'membrete de fábrica configurado, «Mi empresa» escrito a mano': {
    companyProfileId: factoryDefault.id,
    customization: snapshot({
      companyName: 'Mi empresa', companyPhone: '809-000-0004', companyEmail: 'hola@acme.example', companyRnc: '', companyFooterText: 'Calle Acme 4',
      companyWebsite: 'acme.example', companyInstagram: '', companySlogan: '', coverLogoBase64: LOCAL_LOGO, headerLogoBase64: LOCAL_LOGO, webHeaderLogoBase64: LOCAL_LOGO, watermarkLogoBase64: '',
    }),
  },
  'antigua sin membrete ni copia del emisor': { customization: {} },
  'antigua del membrete de fábrica sin copia del emisor': { companyProfileId: factoryDefault.id, customization: {} },
};

const COMPANY_KEYS = ['company.name', 'company.slogan', 'company.footer', 'company.phone', 'company.email', 'company.rnc', 'company.website', 'company.instagram', 'quotation.issuerLegalName'];
const theme = PDF_COLOR_THEMES[0];
const DATE = '7 de octubre de 2026';

function render(project: ProjectSimulation, company: CompanyProfile | undefined) {
  const summary = calculateProjectFinancialSummary(project, 'legacy');
  const within = (child: React.ReactElement) => renderToStaticMarkup(React.createElement(DocumentEditorProvider, { project, summary, currentDateStr: DATE, company, children: child }));
  return {
    header: hash(within(React.createElement(PDFHeaderBanner, { activeTheme: theme, projectId: project.client.projectId, clientName: project.client.name, systemCapacityKWp: summary.systemCapacityKWp, location: 'QA', currentDateStr: DATE, pageTitle: 'QA', customization: project.customization }))),
    cover: hash(stableCover(within(React.createElement(PDFCoverPage, { project, summary, activeTheme: theme, currentDateStr: DATE })))),
    quotationPage: hash(within(React.createElement(PDFPage2Quotation, { project, summary, activeTheme: theme, showHeadersFooters: true, currentDateStr: DATE, pageNum: 3, totalPages: 9 }))),
  };
}

const results: Record<string, Record<string, unknown>> = {};
for (const [environment, companies] of Object.entries(environments)) {
  const byProposal: Record<string, unknown> = {};
  for (const [label, stored] of Object.entries(proposals)) {
    const project: ProjectSimulation = { ...structuredClone(BENCHMARK_PROJECT), companyProfileId: stored.companyProfileId, customization: structuredClone(stored.customization) as DocumentCustomization };
    const company = documentCompany(companies, project);
    const summary = calculateProjectFinancialSummary(project, 'legacy');
    const ctx = buildDocumentTextContext(project, summary, { currentDateStr: DATE, company });
    const shared = publishedIssuerFields(project, buildDocumentTextContext(project, summary, { currentDateStr: '', company }));
    const cust = project.customization || {};
    byProposal[label] = {
      issuer: company ? company.id : '(ninguno)',
      texts: Object.fromEntries(COMPANY_KEYS.map((key) => {
        const resolved = resolveDocumentText(key, project, ctx);
        return [key, `${resolved.text}${resolved.isCustomized ? ' [personalizado]' : ''}`];
      })),
      logos: { cover: logo(documentLogo(cust, 'cover')), header: logo(documentLogo(cust, 'header')), web: logo(webHeaderLogo(cust)), watermark: logo(cust.watermarkLogoBase64) },
      share: { ...shared, coverLogoBase64: logo(shared.coverLogoBase64), headerLogoBase64: logo(shared.headerLogoBase64), webHeaderLogoBase64: logo(shared.webHeaderLogoBase64) },
      html: render(project, company),
    };
  }
  results[environment] = byProposal;
}

// Plantillas de documento de un membrete que no es la marca (local configurado): lo que copian a una propuesta nueva.
const template = withoutCompanyIdentity({ companySlogan: 'Lema de plantilla', validityNote: 'Nota de plantilla', companyName: 'Solar Caribe', coverLogoBase64: LOCAL_LOGO }, local);
const fromTemplate = companyDocumentCustomization(local, {}, { [local.id]: template });
results['plantilla del membrete local configurado'] = {
  saved: template,
  newProposal: Object.fromEntries(Object.entries(fromTemplate).filter(([key]) => /^company|Logo/.test(key)).map(([key, value]) => [key, /Logo/.test(key) ? logo(value as string) : value])),
};

assertGolden('brand-saved-proposals.json', goldenJson(results, 2), 'Lo que imprimen las propuestas guardadas en los datos del emisor');
console.log('Propuestas guardadas: los datos del emisor y sus logos se imprimen igual que en la copia dorada.');
process.exit(0);
