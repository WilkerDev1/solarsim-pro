import assert from 'node:assert/strict';
import { resolveDocumentText } from '../../shared/documentTexts';
import { DEFAULT_LOCAL_COMPANY } from '../types/companyProfile';
import type { CompanyProfile, ProjectSimulation } from '../types';
import { useSimulationStore } from '../store/useSimulationStore';
import { documentTextContextFor } from '../utils/documentTextContext';
import { companyDocumentCustomization, withoutCompanyIdentity } from '../utils/companyDocumentTemplate';
import { issuerFromCompany } from '../features/quotations/issuer';

/** El nombre de Organización llega al documento: el que sembró el producto («Electsun Dominicana…») no cuenta como personalizado. */
const store = () => useSimulationStore.getState();
const OLD = 'Electsun Dominicana S.R.L.';
const ORG = 'org-company:org-qa';
const org = (patch: Partial<CompanyProfile> = {}): CompanyProfile => ({ ...DEFAULT_LOCAL_COMPANY, id: ORG, organizationId: 'org-qa', name: OLD, phone: '809-000-0001', ...patch });
const textOf = (key: string, project: ProjectSimulation = store().getActiveProject()) => resolveDocumentText(key, project, documentTextContextFor(store(), project, 'legacy')).text;
const setCompanies = (...companies: CompanyProfile[]) => useSimulationStore.setState({ companies, activeCompanyId: companies[0].id });
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));
useSimulationStore.setState({ projects: [], activeProjectId: '', documentTemplatesByCompany: {} });

// 1. Propuesta existente con el nombre sembrado: sigue al membrete, sin reescribirse.
setCompanies(org());
store().createNewProject('Cliente existente');
const existing = store().getActiveProject();
assert.equal(existing.customization?.companyName, OLD);
assert.equal(textOf('company.name'), OLD, 'mientras Organización diga eso, eso se imprime');
setCompanies(org({ name: 'Electsun' }));
for (const literal of [OLD, 'Electsun Dominicana SRL', 'Electsun Dominicana']) {
  const project: ProjectSimulation = { ...existing, customization: { ...existing.customization, companyName: literal } };
  assert.equal(textOf('company.name', project), 'Electsun', literal);
  assert.ok(textOf('aboutUs.intro', project).startsWith('En ELECTSUN,'), literal);
  assert.ok(textOf('aboutUs.whyChooseUs', project).startsWith('En ELECTSUN,'), literal);
}
assert.equal(store().getActiveProject(), existing, 'mirar la propuesta no la escribe');

// 2. Creada con el membrete local de fábrica o con uno que ya no está: usa el de la organización.
setCompanies(org({ name: 'Electsun' }), { ...DEFAULT_LOCAL_COMPANY, name: OLD, isDefault: false });
for (const companyProfileId of [DEFAULT_LOCAL_COMPANY.id, 'comp-borrado', undefined]) assert.equal(textOf('company.name', { ...existing, companyProfileId }), 'Electsun');

// 3. Una identidad propia sigue congelada (docs/COMPANY_CENTER.md) y otro membrete local no se confunde.
assert.equal(textOf('company.name', { ...existing, customization: { ...existing.customization, companyName: 'Empresa Propia' } }), 'Empresa Propia');
setCompanies(org({ name: 'Electsun' }), { ...DEFAULT_LOCAL_COMPANY, id: 'comp-b', name: 'Empresa B', isDefault: false });
assert.equal(textOf('company.name', { ...existing, companyProfileId: 'comp-b' }), 'Empresa B');

// 4. Guardar la plantilla no congela la identidad del membrete para las propuestas nuevas.
const savers: [string, () => void][] = [
  ['un texto', () => { store().setDocumentTexts({ 'quotation.validityNote': 'Nota propia' }); store().saveDocumentTextsToCompanyTemplate(['quotation.validityNote']); }],
  ['ajustes', () => store().updateDefaultDocumentCustomization({ validityNote: 'Nota propia' })],
  ['documento completo', () => { store().updateDocumentCustomization({ validityNote: 'Nota propia' }); store().saveCurrentProjectAsDefaultDocumentTemplate(); }],
];
for (const [label, save] of savers) {
  useSimulationStore.setState({ documentTemplatesByCompany: {} });
  setCompanies(org({ name: 'Nombre A' }));
  await tick();
  store().createNewProject(`Antes ${label}`);
  save();
  assert.ok(store().documentTemplatesByCompany[ORG], label);
  setCompanies(org({ name: 'Nombre B', phone: '809-000-0002' }));
  await tick();
  store().createNewProject(`Después ${label}`);
  const { customization } = store().getActiveProject();
  assert.deepEqual([customization?.companyName, customization?.companyPhone, customization?.validityNote], ['Nombre B', '809-000-0002', 'Nota propia'], label);
}
// Plantilla ya guardada por una versión anterior con el nombre sembrado.
useSimulationStore.setState({ documentTemplatesByCompany: { [ORG]: { companyName: OLD, validityNote: 'Nota propia' } } });
setCompanies(org({ name: 'Electsun' }));
await tick();
store().createNewProject('Plantilla antigua');
assert.equal(store().getActiveProject().customization?.companyName, 'Electsun');

// 5. El documento muestra el nombre comercial; vacío (o solo espacios), la razón social.
const LEGAL = 'Solar Caribe Dominicana SRL';
const BRAND = 'Solar Caribe';
const branded = org({ name: LEGAL, commercialName: ` ${BRAND} `, rncOrId: '' });
const withName = (companyName: string | undefined, patch: Partial<ProjectSimulation['customization']> = {}): ProjectSimulation => ({ ...existing, customization: { ...existing.customization, companyRnc: '', companyName, ...patch } });
const resolved = (project: ProjectSimulation) => resolveDocumentText('company.name', project, documentTextContextFor(store(), project, 'legacy'));
useSimulationStore.setState({ documentTemplatesByCompany: {} });
setCompanies(branded);
await tick();
store().createNewProject('Con nombre comercial');
assert.equal(store().getActiveProject().customization?.companyName, BRAND, 'la copia de una propuesta nueva nace con el nombre comercial');
assert.equal(textOf('company.name'), BRAND);
for (const commercialName of ['', '   ', undefined]) {
  setCompanies(org({ name: LEGAL, commercialName }));
  // Vacío: lo quitaron y vale la razón social. Nunca enviado: el de la marca, como en un documento nuevo.
  const expected = commercialName === undefined ? 'ELECTSUN SRL' : LEGAL;
  for (const stored of [undefined, LEGAL, OLD]) assert.equal(textOf('company.name', withName(stored)), expected, `sin nombre comercial: ${stored}`);
}

// 6. Copia guardada de la razón social (o del nombre sembrado): heredada, sigue al membrete sin reescribirse. A mano: se respeta.
setCompanies(branded);
for (const stored of [undefined, LEGAL, OLD, 'Mi empresa']) {
  const project = withName(stored);
  assert.deepEqual([resolved(project).text, resolved(project).source, resolved(project).isCustomized], [BRAND, 'default', false], `copia ${stored}`);
  assert.ok(textOf('aboutUs.intro', project).startsWith(`En ${BRAND.toUpperCase()},`));
  assert.equal(project.customization?.companyName, stored);
}
for (const stored of ['Nombre a mano', 'Solar Caribe Dominicana']) {
  assert.deepEqual([resolved(withName(stored)).text, resolved(withName(stored)).isCustomized], [stored, true]);
}

// 7. La hoja: «Restablecer» vuelve al nombre comercial.
store().setDocumentTexts({ 'company.name': 'Nombre a mano' });
assert.equal(textOf('company.name'), 'Nombre a mano');
store().setDocumentTexts({ 'company.name': null });
assert.deepEqual([textOf('company.name'), resolved(store().getActiveProject()).isCustomized], [BRAND, false]);

// 8. Línea fiscal de la cotización: con RNC, la razón social acompaña al nombre comercial; si no aporta nada, no se imprime.
const RNC = { companyRnc: '1-01-00000-1' };
const fiscal = { ...branded, rncOrId: RNC.companyRnc };
setCompanies(fiscal);
const legalLine = (project: ProjectSimulation) => textOf('quotation.issuerLegalName', project);
for (const stored of [undefined, LEGAL, BRAND]) assert.equal(legalLine(withName(stored, RNC)), LEGAL, `${stored}`);
assert.equal(legalLine(withName(LEGAL)), '', 'sin RNC no hay dato fiscal');
assert.equal(legalLine(withName('Nombre a mano', RNC)), '', 'una identidad escrita a mano va sola, como hasta ahora');
assert.equal(legalLine(withName(LEGAL, { ...RNC, texts: { 'quotation.issuerLegalName': '' } })), '', 'se puede quitar en la hoja');
// «ELECTSUN SRL» junto a «Electsun S.R.L.» no aporta nada: solo cambian mayúsculas y puntos.
setCompanies(org({ name: 'Electsun S.R.L.', commercialName: 'ELECTSUN SRL', rncOrId: RNC.companyRnc }));
assert.equal(legalLine(withName(undefined, RNC)), '', 'la misma razón social con otra grafía no se repite');
setCompanies(org({ name: LEGAL, commercialName: '', rncOrId: RNC.companyRnc }));
assert.equal(legalLine(withName(LEGAL, RNC)), '', 'no se repite si ya es el nombre mostrado');
// El RNC se congela al crear la propuesta: si el membrete pasa a otra sociedad con la misma marca, no se mezclan las dos.
setCompanies({ ...fiscal, name: 'Otra Sociedad SRL', rncOrId: '1-02-00000-2' });
assert.equal(legalLine(withName(BRAND, RNC)), '', 'la razón social nueva no acompaña al RNC anterior');
assert.equal(legalLine(withName(BRAND, { companyRnc: '102000002' })), 'Otra Sociedad SRL', 'el mismo RNC sin guiones es el mismo');
setCompanies(branded);
// El módulo Cotizaciones tiene un solo nombre, impreso con el RNC: conserva la razón social.
assert.equal(issuerFromCompany(branded).name, LEGAL);

// 9. Plantillas: ni el nombre comercial ni la razón social del membrete se congelan; las ya guardadas con ella tampoco.
// «Mi empresa» cuenta como el nombre sembrado en cualquier membrete (decisión del usuario, 2026-12-11).
for (const companyName of [BRAND, LEGAL, OLD, 'Mi empresa']) assert.ok(!('companyName' in withoutCompanyIdentity({ companyName, validityNote: 'Nota' }, branded)), companyName);
assert.equal(withoutCompanyIdentity({ companyName: 'Nombre a mano' }, branded).companyName, 'Nombre a mano');
for (const companyName of [LEGAL, OLD, 'Mi empresa']) assert.equal(companyDocumentCustomization(branded, {}, { [ORG]: { companyName } }).companyName, BRAND, companyName);
assert.equal(companyDocumentCustomization(branded, {}, { [ORG]: { companyName: 'Nombre a mano' } }).companyName, 'Nombre a mano');

// 10. El membrete local de fábrica cuenta como configurado en cuanto tiene nombre comercial propio (el sembrado no cuenta).
const local = (patch: Partial<CompanyProfile>): CompanyProfile => ({ ...DEFAULT_LOCAL_COMPANY, isDefault: false, ...patch });
const fromLocal = { ...withName(undefined), companyProfileId: DEFAULT_LOCAL_COMPANY.id };
setCompanies(branded, local({ commercialName: 'Marca local' }));
assert.equal(textOf('company.name', fromLocal), 'Marca local');
setCompanies(branded, local({ name: OLD, commercialName: 'ELECTSUN' }));
assert.equal(textOf('company.name', fromLocal), BRAND);

console.log('Emisor del documento: el nombre comercial de Organización llega al PDF; las identidades propias siguen congeladas.');
process.exit(0);
