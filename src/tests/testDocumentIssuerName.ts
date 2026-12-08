import assert from 'node:assert/strict';
import { resolveDocumentText } from '../../shared/documentTexts';
import { DEFAULT_LOCAL_COMPANY } from '../types/companyProfile';
import type { CompanyProfile, ProjectSimulation } from '../types';
import { useSimulationStore } from '../store/useSimulationStore';
import { documentTextContextFor } from '../utils/documentTextContext';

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

console.log('Emisor del documento: el nombre de Organización llega al PDF; las identidades propias siguen congeladas.');
process.exit(0);
