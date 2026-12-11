// Marca de Electsun de fábrica (docs/COMPANY_CENTER.md, «Marca de fábrica»): un solo resolvedor decide el emisor de los
// documentos nuevos. Sin sesión o antes de sincronizar, Electsun (nunca «Mi empresa»); con el perfil del servidor, ese
// perfil, y lo que el servidor no envía, de fábrica; un campo vacío es un dato quitado por ADMIN. La cabecera del PDF
// (banda de color) usa el logo blanco; la portada, el visor web y las cotizaciones, el de color. Lo guardado no cambia
// (lo fija testBrandSavedProposalsGolden), salvo el nombre de marcador «Mi empresa» de las propuestas del membrete local
// de fábrica sin configurar, que sigue a la marca sin reescribirse.
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { useSimulationStore } from '../store/useSimulationStore';
import { CompanyService } from '../services/companyService';
import { DEFAULT_LOCAL_COMPANY, type CompanyProfile } from '../types/companyProfile';
import type { ProjectSimulation } from '../types';
import { ELECTSUN_EMBLEM_WATERMARK_BASE64, ELECTSUN_LOGO_COLOR_BASE64, ELECTSUN_LOGO_WHITE_BASE64 } from '../assets/electsunLogo';
import {
  ELECTSUN_BUILT_IN_BRAND, ELECTSUN_COMPANY_PROFILE, brandedOrganizationCompany, issuerCompanyForProposal, resolveIssuerCompany, sharedProfilePatch,
} from '../features/brand/electsunBrand';
import { documentTextContextFor } from '../utils/documentTextContext';
import { resolveDocumentText } from '../../shared/documentTexts';
import { documentLogo, webHeaderLogo } from '../utils/documentLogo';
import { issuerFromCompany, newDocumentCompany } from '../features/quotations/issuer';
import { proposalConversionContext } from '../features/quotations/proposalConversion';
import { buildProjectFromDraft } from '../domain/proposalDraft';
import { executeAssistantToolset } from '../features/agentTools/appAssistant/toolset';
import { assistantOwner } from '../features/assistant/tools';
import { DEFAULT_AGENT_POLICY } from '../store/slices/agentSlice';
import { DocumentEditorProvider } from '../components/pdf/editor/DocumentEditorContext';
import { PDFHeaderBanner } from '../components/pdf/PDFHeaderBanner';
import { PDFCoverPage } from '../components/pdf/pages/PDFCoverPage';
import { PDF_COLOR_THEMES } from '../constants/pdfThemes';
import type { ExtractedInvoiceData } from '../types/aiInvoice';

const store = useSimulationStore;
const s = () => store.getState();
const initial = s();
const originalProfile = CompanyService.profile;
const factory: CompanyProfile = { ...DEFAULT_LOCAL_COMPANY };
const signedOut = (patch: Record<string, unknown> = {}) => store.setState({
  companies: [{ ...factory }], activeCompanyId: factory.id, projects: [], activeProjectId: '', documentTemplatesByCompany: {},
  syncSettings: { ...initial.syncSettings, currentUser: null, authToken: null, autoSyncEnabled: false }, ...patch,
});
const signIn = async (profile: Partial<CompanyProfile>, version = 1) => {
  store.setState({ syncSettings: { ...s().syncSettings, serverUrl: 'https://brand.invalid', authToken: 'synthetic-only', autoSyncEnabled: false,
    currentUser: { id: 'qa-user', name: 'QA', email: 'qa@example.test', role: 'ADMIN', organizationId: 'org-qa' } } });
  CompanyService.profile = async () => ({ success: true, organizationId: 'org-qa', version, profile: structuredClone(profile) });
  assert.equal((await s().syncOrganizationCompanyProfile()).success, true);
};
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));
const issuerFields = (p: ProjectSimulation) => {
  const c = p.customization || {};
  return { name: c.companyName, phone: c.companyPhone, email: c.companyEmail, rnc: c.companyRnc, footer: c.companyFooterText, website: c.companyWebsite,
    instagram: c.companyInstagram, slogan: c.companySlogan, cover: c.coverLogoBase64, header: c.headerLogoBase64, web: c.webHeaderLogoBase64, watermark: c.watermarkLogoBase64 };
};
const ELECTSUN_ISSUER = {
  name: 'ELECTSUN SRL', phone: '+1 (809) 378-6590', email: 'info@electsun.com.do', rnc: '', footer: ELECTSUN_BUILT_IN_BRAND.address, website: 'electsun.net',
  instagram: 'Electsunrd', slogan: 'El sol a tu favor', cover: ELECTSUN_LOGO_COLOR_BASE64, header: ELECTSUN_LOGO_WHITE_BASE64, web: ELECTSUN_LOGO_COLOR_BASE64,
  watermark: ELECTSUN_EMBLEM_WATERMARK_BASE64,
};
const textOf = (key: string, project: ProjectSimulation) => resolveDocumentText(key, project, documentTextContextFor(s(), project, 'legacy'));

try {
  // 1. Instalación nueva, sin sesión: el emisor activo y las propuestas nuevas son Electsun, no «Mi empresa».
  signedOut();
  assert.equal(s().getActiveCompany().name, 'Electsun S.R.L.');
  assert.equal(s().getActiveCompany().commercialName, 'ELECTSUN SRL');
  assert.equal(s().getActiveCompany(), s().getActiveCompany(), 'misma referencia: los selectores comparan por identidad');
  assert.deepEqual(s().companies.map((c) => c.name), ['Mi empresa'], 'los membretes guardados no se reescriben');
  s().createNewProject('Cliente sin sesión');
  const offline = s().getActiveProject();
  assert.deepEqual(issuerFields(offline), ELECTSUN_ISSUER);
  assert.equal(offline.companyProfileId, factory.id);
  assert.deepEqual([textOf('company.name', offline).text, textOf('company.name', offline).isCustomized], ['ELECTSUN SRL', false]);
  assert.equal(textOf('company.phone', offline).text, '+1 (809) 378-6590');
  assert.equal(documentLogo(offline.customization!, 'header'), ELECTSUN_LOGO_WHITE_BASE64, 'banda de color: logo blanco');
  assert.equal(documentLogo(offline.customization!, 'cover'), ELECTSUN_LOGO_COLOR_BASE64, 'portada: logo a color');
  assert.equal(webHeaderLogo(offline.customization!), ELECTSUN_LOGO_COLOR_BASE64, 'visor web (fondo blanco): logo a color');

  // La cabecera y la portada del PDF, renderizadas de verdad.
  const theme = PDF_COLOR_THEMES[0];
  const summary = s().getFinancialSummary();
  const company = s().companies[0];
  const within = (child: React.ReactElement) => renderToStaticMarkup(React.createElement(DocumentEditorProvider, { project: offline, summary, currentDateStr: '11 dic', company, children: child }));
  const header = within(React.createElement(PDFHeaderBanner, { activeTheme: theme, projectId: offline.client.projectId, clientName: offline.client.name, systemCapacityKWp: 10, location: 'QA', currentDateStr: '11 dic', pageTitle: 'QA', customization: offline.customization }));
  assert.ok(header.includes(`src="${ELECTSUN_LOGO_WHITE_BASE64}"`) && !header.includes('Mi empresa'));
  const cover = within(React.createElement(PDFCoverPage, { project: offline, summary, activeTheme: theme, currentDateStr: '11 dic' }));
  assert.ok(cover.includes(`src="${ELECTSUN_LOGO_COLOR_BASE64}"`) && cover.includes('+1 (809) 378-6590') && !cover.includes('Mi empresa'));

  // Cotización nueva y conversión desde la propuesta: emisor Electsun (razón social con el RNC) y logo a color.
  const quotationIssuer = issuerFromCompany(newDocumentCompany(s()));
  assert.deepEqual(quotationIssuer, { name: 'Electsun S.R.L.', taxId: '', address: ELECTSUN_BUILT_IN_BRAND.address, phone: '+1 (809) 378-6590', email: 'info@electsun.com.do', website: 'electsun.net', logo: ELECTSUN_LOGO_COLOR_BASE64 });
  assert.equal(proposalConversionContext(s(), offline.companyProfileId).company?.name, 'Electsun S.R.L.');

  // Borrador de IA nuevo y propuesta creada por el asistente de la app: la misma marca.
  await tick();
  const aiDraft: ExtractedInvoiceData = { clientName: 'Cliente IA', monthlyConsumptionKWh: Array(12).fill(1000), distributor: 'EDEESTE', tariffCode: 'BTD', annualConsumptionKWh: 12000, averageMonthlyKWh: 1000, confidenceScore: 1 };
  const built = buildProjectFromDraft(s(), aiDraft, true);
  assert.ok('project' in built);
  if ('project' in built) {
    assert.deepEqual(issuerFields(built.project), ELECTSUN_ISSUER);
    assert.equal(built.project.companyProfileId, factory.id);
  }
  store.setState({ appAssistantEnabled: true, agentPolicy: { ...DEFAULT_AGENT_POLICY, internal: { read: 'allow', draft: 'allow', guarded: 'allow' }, appAssistantProfile: 'live-edit' } });
  const before = new Set(s().projects.map((p) => p.id));
  const created = await executeAssistantToolset({ name: 'create_proposal', args: { clientName: 'Del asistente', distributor: 'EDENORTE', tariffCode: 'BTS1', averageMonthlyKWh: 700 } },
    { source: 'app-assistant', owner: assistantOwner(), turnId: 'turn-brand', callId: 'c1' });
  const fromAssistant = s().projects.find((p) => !before.has(p.id));
  assert.ok(fromAssistant, `el asistente creó la propuesta: ${JSON.stringify(created).slice(0, 300)}`);
  assert.deepEqual(issuerFields(fromAssistant!), ELECTSUN_ISSUER);

  // 2. Mismos parámetros en línea: con el perfil del servidor igual a la marca, la propuesta nueva sale idéntica.
  signedOut();
  await signIn(ELECTSUN_COMPANY_PROFILE);
  await tick();
  s().createNewProject('Cliente en línea');
  const online = s().getActiveProject();
  assert.deepEqual(issuerFields(online), issuerFields(offline), 'en línea y sin conexión: los mismos datos y logos');
  assert.equal(online.companyProfileId, 'org-company:org-qa');

  // 3. Resolución campo a campo: lo enviado manda, lo ausente es de fábrica, lo vacío se quitó.
  signedOut();
  await signIn({ name: 'Electsun S.R.L.', rncOrId: '1-31-00000-9', phone: '809-111-2222', email: '', logoBase64: 'data:image/png;base64,T1JH' });
  const brand = s().getActiveCompany();
  assert.equal(brand.phone, '809-111-2222', 'enviado: manda el servidor');
  assert.equal(brand.email, '', 'vacío: ADMIN lo quitó, no vuelve el de fábrica');
  assert.equal(brand.rncOrId, '1-31-00000-9');
  assert.equal(brand.commercialName, 'ELECTSUN SRL', 'ausente: el de fábrica');
  assert.equal(brand.website, 'electsun.net');
  assert.equal(brand.slogan, 'El sol a tu favor');
  assert.equal(brand.logoBase64, 'data:image/png;base64,T1JH');
  assert.equal(brand.logoOnDarkBase64, undefined, 'con un logo propio no se usa el blanco de Electsun');
  const stored = s().companies.find((c) => c.organizationId)!;
  assert.deepEqual([...stored.organizationProfileFields!].sort(), ['email', 'logoBase64', 'name', 'phone', 'rncOrId']);
  assert.equal(stored.commercialName, '', 'el membrete guardado es el del servidor (la marca se resuelve al leerlo)');
  await tick();
  s().createNewProject('Logo propio');
  const custom = s().getActiveProject().customization!;
  assert.deepEqual([custom.headerLogoBase64, custom.coverLogoBase64, custom.companyEmail, custom.companyPhone], ['data:image/png;base64,T1JH', 'data:image/png;base64,T1JH', '', '809-111-2222']);
  await signIn({ name: 'Electsun S.R.L.', rncOrId: '', logoBase64: '' }, 2);
  assert.deepEqual([s().getActiveCompany().logoBase64, s().getActiveCompany().logoOnDarkBase64], ['', undefined], 'logo quitado: sin logo');
  await signIn({ name: 'Electsun S.R.L.', rncOrId: '', logoBase64: ELECTSUN_LOGO_COLOR_BASE64 }, 3);
  assert.equal(s().getActiveCompany().logoOnDarkBase64, ELECTSUN_LOGO_WHITE_BASE64, 'el logo de fábrica trae su versión blanca');

  // Un perfil aplicado por una versión anterior (sin la lista de campos): lo que nunca llegó es de fábrica, lo vacío se respeta,
  // y la siguiente sincronización lo vuelve a aplicar aunque la versión sea la misma.
  const legacy: CompanyProfile = { ...DEFAULT_LOCAL_COMPANY, name: 'Electsun S.R.L.', id: 'org-company:org-qa', organizationId: 'org-qa', organizationProfileVersion: 7 };
  const legacyBrand = brandedOrganizationCompany(legacy);
  assert.deepEqual([legacyBrand.logoBase64, legacyBrand.slogan, legacyBrand.phone, legacyBrand.logoOnDarkBase64], [ELECTSUN_LOGO_COLOR_BASE64, 'El sol a tu favor', '', ELECTSUN_LOGO_WHITE_BASE64]);
  store.setState({ companies: [legacy, { ...factory, isDefault: false }], activeCompanyId: legacy.id });
  await signIn({ name: 'Electsun S.R.L.', rncOrId: '', phone: '809-333-4444' }, 7);
  assert.deepEqual(s().companies.find((c) => c.organizationId)!.organizationProfileFields, ['name', 'rncOrId', 'phone']);
  assert.equal(s().getActiveCompany().email, 'info@electsun.com.do');

  // 4. Membrete local de fábrica activo con la organización ya sincronizada: la marca de la organización, ligada a ella.
  store.setState({ activeCompanyId: factory.id });
  assert.equal(s().getActiveCompany().id, 'org-company:org-qa');
  await tick();
  s().createNewProject('Activo de fábrica');
  assert.equal(s().getActiveProject().companyProfileId, 'org-company:org-qa');
  assert.equal(s().getActiveProject().customization?.companyPhone, '809-333-4444');

  // 5. Un membrete local configurado se usa tal cual (sin la marca ni el logo blanco).
  const local: CompanyProfile = { ...factory, id: 'comp-local', isDefault: false, name: 'Solar Caribe SRL', phone: '809-000-0002', logoBase64: 'data:image/png;base64,TE9D' };
  signedOut({ companies: [{ ...factory }, local], activeCompanyId: local.id });
  assert.equal(s().getActiveCompany(), s().companies[1]);
  assert.equal(resolveIssuerCompany(s()), local);
  await tick();
  s().createNewProject('Local');
  assert.deepEqual([s().getActiveProject().customization?.companyName, s().getActiveProject().customization?.headerLogoBase64], ['Solar Caribe SRL', 'data:image/png;base64,TE9D']);
  assert.equal(issuerCompanyForProposal(s(), local.id), local);

  // 6. «Mi empresa» guardado: sigue a la marca solo si el membrete de la propuesta es el local de fábrica sin configurar.
  // La copia sin marca que hacía el membrete de fábrica sin configurar (todo vacío salvo el nombre).
  const saved = (companyProfileId: string, companyName = 'Mi empresa'): ProjectSimulation => ({ ...offline, companyProfileId, customization: { ...offline.customization, companyName,
    companyPhone: '', companyEmail: '', companyRnc: '', companyFooterText: '', companyWebsite: '', companyInstagram: '', companySlogan: '', coverLogoBase64: '', headerLogoBase64: '', webHeaderLogoBase64: '', watermarkLogoBase64: '' } });
  signedOut();
  const placeholder = saved(factory.id);
  assert.deepEqual([textOf('company.name', placeholder).text, textOf('company.name', placeholder).isCustomized], ['ELECTSUN SRL', false]);
  assert.equal(textOf('company.phone', placeholder).text, '', 'los demás datos guardados se respetan');
  assert.equal(placeholder.customization?.companyName, 'Mi empresa', 'sin reescribir lo guardado');
  signedOut({ companies: [{ ...factory }, local] });
  assert.equal(textOf('company.name', saved(local.id)).text, 'Mi empresa', 'escrito en otro membrete: es un nombre propio');
  signedOut({ companies: [{ ...factory, name: 'Acme Solar' }] });
  assert.equal(textOf('company.name', saved(factory.id)).text, 'Mi empresa', 'el de fábrica ya configurado: sigue congelado');
  signedOut();
  await signIn({ name: 'Electsun S.R.L.', commercialName: 'ELECTSUN SRL', rncOrId: '' });
  assert.equal(textOf('company.name', saved(factory.id)).text, 'ELECTSUN SRL', 'con la organización: su nombre');
  assert.equal(textOf('company.name', saved('org-company:org-qa')).text, 'Mi empresa', 'en el membrete de la organización es un nombre escrito');
  assert.equal(issuerCompanyForProposal(s(), factory.id).id, 'org-company:org-qa');

  // 7. «Sin configurar» se decide con evidencia, nunca solo por el id ni por un nombre histórico; ante la duda, congelado.
  // 7.1 El membrete de fábrica se configuró («Acme»), se escribió «Mi empresa» a mano y después se borró el membrete.
  const acmeSaved: ProjectSimulation = { ...offline, companyProfileId: factory.id, customization: { ...offline.customization, companyName: 'Mi empresa', companyPhone: '809-000-0004', coverLogoBase64: 'data:image/png;base64,QUNNRQ==' } };
  const factoryCopy: ProjectSimulation = { ...offline, companyProfileId: factory.id, customization: { ...offline.customization, companyName: 'Mi empresa', companyPhone: '', companyEmail: '', companyRnc: '', companyFooterText: '', companyWebsite: '', companyInstagram: '', companySlogan: '', coverLogoBase64: '', headerLogoBase64: '', webHeaderLogoBase64: '', watermarkLogoBase64: '' } };
  const orgOnly = s().companies.filter((c) => c.organizationId);
  store.setState({ companies: orgOnly, activeCompanyId: orgOnly[0].id });
  assert.equal(textOf('company.name', acmeSaved).text, 'Mi empresa', 'membrete borrado: no hay evidencia de que estuviera sin configurar');
  assert.equal(textOf('company.name', factoryCopy).text, 'Mi empresa', 'ni siquiera con la copia de fábrica: sin el membrete, congelado');
  store.setState({ companies: [...orgOnly, { ...factory, isDefault: false }] });
  assert.equal(textOf('company.name', acmeSaved).text, 'Mi empresa', 'la copia de la propuesta no es la de fábrica: congelado');
  assert.equal(textOf('company.name', factoryCopy).text, 'ELECTSUN SRL');

  // 7.2 El de fábrica configurado («Acme Solar»/«Acme») con una plantilla que dice «Mi empresa»: se respeta, como antes.
  const acme: CompanyProfile = { ...factory, name: 'Acme Solar', commercialName: 'Acme' };
  signedOut({ companies: [acme], documentTemplatesByCompany: { [factory.id]: { companyName: 'Mi empresa' } } });
  await tick();
  s().createNewProject('Acme con plantilla');
  assert.equal(s().getActiveProject().customization?.companyName, 'Mi empresa');

  // 7.3 Un nombre histórico no basta: razón social sembrada pero nombre comercial, teléfono y logo propios → se usa lo suyo.
  const caribe: CompanyProfile = { ...factory, name: 'Electsun Dominicana S.R.L.', commercialName: 'Solar Caribe', phone: '809-000-0005', logoBase64: 'data:image/png;base64,Q0FSSUJF' };
  signedOut({ companies: [caribe] });
  assert.equal(s().getActiveCompany().commercialName, 'Solar Caribe');
  await tick();
  s().createNewProject('Caribe');
  assert.deepEqual([s().getActiveProject().customization?.companyName, s().getActiveProject().customization?.companyPhone, s().getActiveProject().customization?.headerLogoBase64],
    ['Solar Caribe', '809-000-0005', 'data:image/png;base64,Q0FSSUJF']);

  // 7.4 «Guardar como plantilla» desde una propuesta antigua del de fábrica (contacto y logos vacíos) no fija esos vacíos.
  signedOut({ projects: [{ ...factoryCopy, id: 'antigua-fabrica' }], activeProjectId: 'antigua-fabrica' });
  s().saveCurrentProjectAsDefaultDocumentTemplate();
  const factoryTemplate = s().documentTemplatesByCompany[factory.id] ?? {};
  for (const field of ['companyName', 'companyPhone', 'companyEmail', 'coverLogoBase64', 'headerLogoBase64', 'webHeaderLogoBase64'] as const)
    assert.ok(!(field in factoryTemplate), `la plantilla no fija ${field}`);
  await tick();
  s().createNewProject('Después de la plantilla');
  assert.deepEqual(issuerFields(s().getActiveProject()), ELECTSUN_ISSUER);

  // 7.5 Vacíos elegidos a propósito en una propuesta nueva (sin sesión) y guardados como plantilla: se conservan.
  signedOut();
  await tick();
  s().createNewProject('Vacíos a propósito');
  s().updateDocumentCustomization({ companyPhone: '', coverLogoBase64: '', headerLogoBase64: '', webHeaderLogoBase64: '' });
  s().saveCurrentProjectAsDefaultDocumentTemplate();
  await tick();
  s().createNewProject('Con la plantilla de vacíos');
  const chosen = s().getActiveProject().customization!;
  assert.deepEqual([chosen.companyPhone, chosen.coverLogoBase64, chosen.headerLogoBase64, chosen.webHeaderLogoBase64, chosen.companyEmail], ['', '', '', '', 'info@electsun.com.do'],
    'los vacíos personalizados se respetan; lo demás sigue a la marca');

  // 8. Centro empresarial: guardar el perfil compartido envía solo lo modificado respecto de lo mostrado (resuelto con la marca).
  const listed: CompanyProfile = { ...DEFAULT_LOCAL_COMPANY, id: 'org-company:org-qa', organizationId: 'org-qa', organizationProfileVersion: 4, name: 'Electsun S.R.L.', rncOrId: '', phone: '809-111-2222', organizationProfileFields: ['name', 'rncOrId', 'phone'] };
  const shown = brandedOrganizationCompany(listed);
  assert.equal(shown.commercialName, 'ELECTSUN SRL', 'el formulario muestra el valor resuelto');
  assert.deepEqual(sharedProfilePatch(shown, { ...shown, phone: '809-999-0000' }), { name: 'Electsun S.R.L.', phone: '809-999-0000' }, 'solo corregir el teléfono no toca el nombre comercial');
  assert.deepEqual(sharedProfilePatch(shown, { ...shown, website: '' }), { name: 'Electsun S.R.L.', website: '' }, 'vaciar un campo lo quita');

  console.log('Marca de Electsun: documentos nuevos con la marca sin sesión y en línea; resolución campo a campo; logos por fondo.');
} finally {
  CompanyService.profile = originalProfile;
  store.setState(initial, true);
}
process.exit(0);
