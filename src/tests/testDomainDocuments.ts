import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { annexAttemptKey, annexesToCount, releaseFailedAttempt, sessionAllowsRetry } from '../utils/annexPageCountAttempts';
import type { AttachedPDFDocument, CompanyProfile, ProjectSimulation, DocumentCustomization, FinancialSummaryResult, LegacyProjectSpecs, CustomQuotationItem, CostMatrixSummary, FinancialParams, BatteryItemSpec, InverterItemSpec, PanelItemSpec, SystemSpecs } from '../types';
import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { DocumentEditorProvider, EnsureDocumentEditor } from '../components/pdf/editor/DocumentEditorContext';
import { PDFProjectDescriptionPage } from '../components/pdf/pages/PDFProjectDescriptionPage';
import { PDFPage2Quotation } from '../components/pdf/pages/PDFPage2Quotation';
import { PDF_COLOR_THEMES } from '../constants/pdfThemes';
import { useSimulationStore } from '../store/useSimulationStore';
import { DEFAULT_LOCAL_COMPANY } from '../types/companyProfile';
import { canEditDocument, documentTextContextFor } from '../components/pdf/editor/documentEditorState';
import { resolveDocumentText, DOCUMENT_TEXT_DEFINITIONS, applyDocumentTextPatch, companyTemplateTextPatch, documentTextPatch, documentTextResetPatch, documentTextsPatch, FACTORY_TEXTS, listDocumentTexts, templateTexts, templatizeText } from '../../shared/documentTexts';
import { calculateProjectFinancialSummary, calculateFinancialSummary } from '../engine/financeEngine';
import { OptionalTextRow } from '../components/pdf/editor/OptionalTextRow';
import { EMPTY_UNDO_HISTORY, activateJournal, recordUndo, undoAvailability, undoStep } from '../store/undo/projectUndoJournal';
import { buildDocumentTextContext } from '../utils/documentTextContext';
import { companyDocumentCustomization, withoutCompanyIdentity } from '../utils/companyDocumentTemplate';
import { issuerFromCompany } from '../features/quotations/issuer';
import { PDFExecutiveSummaryPage } from '../components/pdf/pages/PDFExecutiveSummaryPage';
import { BENCHMARK_PROJECT, BENCHMARK_LEGACY_SPECS } from '../engine/referenceCase';
import { energyChargeDOP, tariffPricePresentation } from '../../shared/tariffBilling';
import { DEFAULT_RD_TARIFF_MATRIX, referenceBillingTariff } from '../data/rdTariffs';
import { executiveSummaryModel } from '../components/pdf/pages/executiveSummary/executiveSummaryModel';
import { PAGE_TEXT_DEFINITIONS } from '../../shared/documentTexts/pageTexts';
import { createDocumentTextContext } from '../../shared/documentTexts/context';
import { announceActivities, announceAppliedChanges, condenseText, proposalSubject, subjectHeadline, textChangeRows, textChangeSummary } from '../features/agentTools/documentTextLog';
import { aiMenuStackClass } from '../components/layout/aiMenuStack';
import { PDFCoverPage } from '../components/pdf/pages/PDFCoverPage';
import { PDFTableOfContents } from '../components/pdf/pages/PDFTableOfContents';
import { PDFAboutUsPage } from '../components/pdf/pages/PDFAboutUsPage';
import { PDFSolarBenefitsPage } from '../components/pdf/pages/PDFSolarBenefitsPage';
import { PDFTechnicalIntroPage } from '../components/pdf/pages/PDFTechnicalIntroPage';
import { PDFPage1Energy } from '../components/pdf/pages/PDFPage1Energy';
import { PDFPage3ROI } from '../components/pdf/pages/PDFPage3ROI';
import { PDFPage4CashFlow } from '../components/pdf/pages/PDFPage4CashFlow';
import { PDFPage5CostMatrix } from '../components/pdf/pages/PDFPage5CostMatrix';
import { RichText } from '../components/pdf/editor/RichText';
import { buildPdfLayout } from '../utils/pdfLayout';
import { DEFAULT_PDF_SECTION_ORDER } from '../constants/pdfSections';
import { readEquipment, migrateLegacySpecs, EQUIPMENT_FALLBACK_NAME, LEGACY_MIRROR_FIELDS, equipmentTotals } from '../../shared/equipment';
import { DEFAULT_DOCUMENT_CUSTOMIZATION } from '../constants/defaultDocumentCustomization';
import { formatProposalDate } from '../utils/formatDateUtils';
import { cleanClientName, getTariffDisplayName } from '../../shared/proposalPresentation';
import { resolveDynamicProjectSummaryParagraph1, resolveDynamicProjectSummaryParagraph2 } from '../utils/textFormatter';
import { formatBatteriesSummary, formatInvertersSummary, formatPanelsSummary, calculateTotalBatteryCapacityKWh } from '../utils/equipmentSpecsUtils';
import { PDFFooter } from '../components/pdf/PDFFooter';
import { coverAddressLines, footerAddressLines } from '../components/pdf/footerAddress';
import { visibleQuotationItems, isItemHiddenInQuotation, preserveHiddenInQuotation } from '../../shared/quotationItems';
import { COMMERCIAL_SCHEMA, normalizeCommercial } from '../../shared/aiProposalCommercial';
import { QuotationEquipmentsTab } from '../components/simulator/tabs/QuotationEquipmentsTab';
import { ItemsList } from '../components/simulator/params/sections/finance/ItemsList';
import { DEFAULT_EQUIPMENT_CATALOG } from '../data/defaultEquipmentCatalog';
import { assistantOwner, executeAssistantTool, applyAssistantAction } from '../features/assistant/tools';
import { validateAssistantEdits, ASSISTANT_EDITABLE_FIELDS } from '../features/assistant/validation';
import { costMatrixPerCapacity } from '../components/pdf/pages/costMatrixPerCapacity';
import { createAIProposalBase, prepareProposalDraftProject } from '../utils/proposalDraftProject';
import { projectSummaryParagraph1Default, projectSummaryParagraph2Default, syncProjectSummaryParagraph1 } from '../../shared/documentTexts/dynamicTexts';
import { assistantFieldLabel } from '../features/assistant/labels';
import { ShareProposalService, type SharedProposalRecord } from '../services/shareProposalService';
import { EnergyAnalysisTab } from '../components/simulator/tabs/EnergyAnalysisTab';
import { section, finish, resetEachSection, restoreEachSection } from './support/testKitA';

resetEachSection(useSimulationStore);
restoreEachSection(ShareProposalService);

const store = () => useSimulationStore.getState();

await section('AnnexPageCountRetry', async () => {
  const annex = (id: string, extra: Partial<AttachedPDFDocument> = {}): AttachedPDFDocument => ({
    id, origin: 'catalog', fileName: `${id}.pdf`, fileSize: 0, pageCount: 1, pageCountPending: true, title: id,
    uploadedAt: '2026-10-21T12:00:00.000Z', enabled: true, addToTableOfContents: false, ...extra,
  });
  const attached = [annex('a'), annex('b'), annex('done', { pageCountPending: false }), annex('manual', { origin: 'manual' })];
  const attempted = new Set<string>();
  // First run claims every pending automatic annex.
  assert.deepEqual(annexesToCount(attached, attempted).map((att) => att.id), ['a', 'b']);
  for (const att of annexesToCount(attached, attempted)) attempted.add(annexAttemptKey(att));
  assert.deepEqual(annexesToCount(attached, attempted), [], 'claimed annexes are not counted twice');
  // The fetch of "a" fails (offline): releasing it lets the next trigger retry "a" only; "b" stays claimed.
  releaseFailedAttempt(attempted, attached[0]);
  assert.deepEqual(annexesToCount(attached, attempted).map((att) => att.id), ['a']);
  // Still failing: released again, no scheduling happens by itself (the list is just available for the next trigger).
  attempted.add(annexAttemptKey(attached[0]));
  releaseFailedAttempt(attempted, attached[0]);
  assert.deepEqual(annexesToCount(attached, attempted).map((att) => att.id), ['a']);
  // A restored annex (new uploadedAt) is a new attempt; undefined attachments are handled.
  assert.equal(annexesToCount([annex('a', { uploadedAt: '2026-10-22T00:00:00.000Z' })], new Set([annexAttemptKey(attached[0])])).length, 1);
  assert.deepEqual(annexesToCount(undefined, attempted), []);
  // Session change => retry: an expired token followed by a new sign-in releases failed attempts without an `online` event.
  {
    const expired = { sessionGeneration: 3, authToken: undefined };
    assert.equal(sessionAllowsRetry(expired, { ...expired }), false, 'same session: no retry');
    assert.equal(sessionAllowsRetry(expired, { sessionGeneration: 3, authToken: 'new' }), true, 'signing back in retries');
    assert.equal(sessionAllowsRetry({ sessionGeneration: 3, authToken: 'a' }, { sessionGeneration: 4, authToken: 'a' }), true, 'new session generation retries');
    assert.equal(sessionAllowsRetry({ sessionGeneration: 3, authToken: null }, { sessionGeneration: 3, authToken: undefined }), false, 'null and undefined are the same signed-out state');
  }
});

await section('DocumentEditorStore', async () => {
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const issuer = { ...DEFAULT_LOCAL_COMPANY, id: 'issuer-editor', name: 'Solar Norte', address: 'Santiago' };
  useSimulationStore.setState({ companies: [issuer], activeCompanyId: issuer.id, projects: [], activeProjectId: '', documentTemplatesByCompany: {} });
  // 1. New proposals no longer copy factory texts: the dynamic regulatory note shows and nothing is "customized".
  store().createNewProject({ name: 'Clínica Del Valle', province: 'Santiago', distributor: 'CEPM', tariffCode: 'RBT-1' });
  let project = store().getActiveProject();
  for (const field of ['regulatoryNote', 'validityNote', 'aboutUsIntroText', 'panelWarrantyText', 'servicesIncludedText']) {
    assert.equal((project.customization as Record<string, unknown>)[field], undefined, `${field} no se copia de fábrica`);
  }
  const ctx = () => documentTextContextFor(store(), store().getActiveProject());
  assert.ok(resolveDocumentText('projectDescription.regulatoryNote', project, ctx()).text.includes('CEPM'));
  assert.ok(resolveDocumentText('aboutUs.intro', project, ctx()).text.startsWith('En SOLAR NORTE,'));
  // 2. setDocumentTexts writes legacy fields and client mirrors, and records undo.
  store().setActiveProject(project.id, 'simulator'); // abrir la propuesta fija la base del historial
  await wait(700);
  store().setDocumentTexts({ 'quotation.warranty.panel': '**30** años', 'client.phone': '809-777-1212' });
  project = store().getActiveProject();
  assert.equal(project.customization?.panelWarrantyText, '**30** años');
  assert.equal(project.customization?.clientPhone, '809-777-1212');
  assert.equal(project.client.contactPhone, '809-777-1212');
  await wait(700);
  assert.equal(store().canUndo, true, 'Editar un texto registra deshacer');
  store().undo();
  assert.notEqual(store().getActiveProject().customization?.panelWarrantyText, '**30** años');
  store().redo();
  assert.equal(store().getActiveProject().customization?.panelWarrantyText, '**30** años');
  // 2b. Resetting contact/phone clears the client mirror too, so the edited value really disappears.
  store().setDocumentTexts({ 'client.contact': 'Ing. Mario', 'client.phone': '809-111-0000' });
  assert.equal(store().getActiveProject().client.contactPerson, 'Ing. Mario');
  store().setDocumentTexts({ 'client.contact': null, 'client.phone': null });
  assert.notEqual(resolveDocumentText('client.contact', store().getActiveProject(), ctx()).text, 'Ing. Mario');
  assert.equal(resolveDocumentText('client.phone', store().getActiveProject(), ctx()).text, '');
  assert.equal(store().getActiveProject().client.contactPhone, '');
  // 3. Reset (null) restores the default.
  store().setDocumentTexts({ 'quotation.warranty.panel': null });
  assert.equal(resolveDocumentText('quotation.warranty.panel', store().getActiveProject(), ctx()).isCustomized, false);
  // 4. updateDocumentCustomization also goes through the undo history and keeps the email mirror.
  await wait(700);
  store().updateDocumentCustomization({ clientEmail: 'compras@clinica.test', companySlogan: 'Lema' });
  assert.equal(store().getActiveProject().client.contactEmail, 'compras@clinica.test');
  await wait(700);
  store().undo();
  assert.notEqual(store().getActiveProject().customization?.companySlogan, 'Lema');
  store().redo();
  // 5. Saving to the company template uses placeholders and skips client data.
  store().setDocumentTexts({ 'projectDescription.subtitle': 'Diseño exclusivo para Clínica Del Valle', 'client.contact': 'Dra. Ruiz' });
  const result = store().saveDocumentTextsToCompanyTemplate(['projectDescription.subtitle', 'client.contact']);
  assert.deepEqual(result, { saved: ['projectDescription.subtitle'], skipped: ['client.contact'] });
  const template = store().documentTemplatesByCompany[issuer.id];
  assert.equal(template.projectSummarySubtitle, 'Diseño exclusivo para {clientName}');
  assert.equal(template.contactName, undefined, 'El contacto del cliente no entra en la plantilla');
  store().createNewProject({ name: 'Hotel Playa', province: 'La Romana' });
  assert.equal(resolveDocumentText('projectDescription.subtitle', store().getActiveProject(), ctx()).text, 'Diseño exclusivo para Hotel Playa');
  // 6. Trashed proposals cannot be edited, through the store or the editor.
  const trashedId = store().activeProjectId;
  store().moveToTrash(trashedId);
  useSimulationStore.setState({ activeProjectId: trashedId });
  const trashed = () => store().projects.find((item) => item.id === trashedId)!;
  const before = structuredClone(trashed());
  assert.equal(before.isDeleted, true);
  store().setDocumentTexts({ 'quotation.warranty.inverter': 'No debe guardarse' });
  assert.deepEqual(trashed().customization, before.customization);
  // History is read-only for trashed proposals too (undo/redo cannot rewrite them).
  { // Un diario con un paso que deshacer y otro que rehacer sobre la propuesta en la papelera.
    const named = { ...structuredClone(before), client: { ...before.client, name: 'Otro nombre' } };
    let history = recordUndo(activateJournal(EMPTY_UNDO_HISTORY, structuredClone(before)), named, { source: 'user', now: 0 });
    history = recordUndo(history, { ...named, client: { ...named.client, name: 'Tercero' } }, { source: 'user', now: 1 });
    history = undoStep(history, trashedId)!.history;
    assert.deepEqual(undoAvailability(history, trashedId), { canUndo: true, canRedo: true });
    useSimulationStore.setState({ undoHistory: history, canUndo: true, canRedo: true });
  }
  store().undo();
  store().redo();
  assert.deepEqual(trashed().client, before.client, 'Deshacer/rehacer no modifican la papelera');
  assert.equal(canEditDocument({ project: before, user: null }), false, 'Papelera: solo lectura');
  // 7. Readers and conflicted proposals are read-only; writers in local mode can edit.
  const writable = { ...before, isDeleted: false };
  assert.equal(canEditDocument({ project: writable, user: null }), true);
  assert.equal(canEditDocument({ project: writable, user: { role: 'LECTOR' } }), false);
  assert.equal(canEditDocument({ project: { ...writable, syncStatus: 'conflict' }, user: { role: 'EDITOR' } }), false);
  // 8. Pages render every text through the registry; chrome only exists in edit mode.
  {
    const page = { ...structuredClone(before), isDeleted: false, customization: { ...before.customization, regulatoryNote: undefined } };
    const summary = calculateProjectFinancialSummary(page);
    const theme = (Array.isArray(PDF_COLOR_THEMES) ? PDF_COLOR_THEMES[0] : Object.values(PDF_COLOR_THEMES)[0]) as any;
    const props = { project: page, summary, activeTheme: theme, showHeadersFooters: true, currentDateStr: '21/10/2026', pageNum: 5, totalPages: 9 };
    const render = (mode: 'view' | 'edit' | 'export', element: React.ReactElement) => renderToStaticMarkup(
      React.createElement(DocumentEditorProvider, { project: page, summary, currentDateStr: '21/10/2026', mode, writable: true, children: element }),
    );
    const description = React.createElement(PDFProjectDescriptionPage, props);
    const view = render('view', description);
    for (const key of ['projectDescription.subtitle', 'projectDescription.paragraph1', 'projectDescription.paragraph2', 'projectDescription.regulatoryNote']) {
      assert.ok(view.includes(`data-doc-text="${key}"`), key);
    }
    assert.ok(view.includes('Medición Neta'), 'La nota regulatoria dinámica se muestra');
    assert.ok(!view.includes('data-pdf-chrome'), 'Sin cromo de edición en la vista');
    assert.ok(!render('export', description).includes('data-pdf-chrome'), 'Sin cromo al exportar');
    assert.ok(render('edit', description).includes('data-pdf-chrome'), 'Cromo de edición en modo edición');
    const quotation = render('view', React.createElement(PDFPage2Quotation, props));
    for (const key of ['client.name', 'client.contact', 'client.phone', 'client.address', 'quote.number', 'quote.date', 'quote.validityDays', 'quotation.warranty.panel', 'quotation.servicesIncluded', 'quotation.validityNote']) {
      assert.ok(quotation.includes(`data-doc-text="${key}"`), key);
    }
    // A key rendered twice (cover + quotation date) keeps one editor: the active instance is tracked apart from the key.
    assert.equal((quotation.match(/data-doc-text="quote.date"/g) || []).length, 1);
    assert.ok(readFileSync('src/components/pdf/editor/EditableText.tsx', 'utf8').includes('editor.activeInstance === instance'));
    // Without a provider (tests, standalone renders) the pages fall back to read-only texts.
    assert.ok(!renderToStaticMarkup(description).includes('data-pdf-chrome'));
  }
  // 9. Conflicted proposals stay read-only for layout and text writes: nothing persists and the sync status never flips to pending.
  {
    store().createNewProject({ name: 'Conflicto Layout', province: 'Santiago' });
    const conflictId = store().activeProjectId;
    useSimulationStore.setState((state) => ({ projects: state.projects.map((item) => (item.id === conflictId ? { ...item, syncStatus: 'conflict' as const } : item)) }));
    const conflicted = () => store().projects.find((item) => item.id === conflictId)!;
    const snapshot = structuredClone(conflicted());
    store().setDocumentLayout({ sectionOrder: ['cover'] } as never);
    store().setDocumentTexts({ 'quotation.warranty.panel': 'No debe guardarse' });
    assert.equal(conflicted().syncStatus, 'conflict', 'El conflicto no pasa a pendiente');
    assert.deepEqual(conflicted().customization, snapshot.customization, 'Layout y textos no cambian en un conflicto');
    assert.equal(conflicted().updatedAt, snapshot.updatedAt);
    useSimulationStore.setState((state) => ({ projects: state.projects.map((item) => (item.id === conflictId ? { ...item, syncStatus: undefined, isDeleted: true } : item)) }));
    store().setDocumentLayout({ sectionOrder: ['cover'] } as never);
    assert.deepEqual(conflicted().customization, snapshot.customization, 'La papelera tampoco admite cambios de layout');
  }
  // 10. Empty optional rows are editor chrome (never printed); populated ones stay printable.
  {
    const optional = structuredClone(before);
    optional.isDeleted = false;
    optional.client = { ...optional.client, contactEmail: '' };
    optional.customization = { ...optional.customization, clientEmail: '' };
    const summary = calculateProjectFinancialSummary(optional);
    const renderRow = (project: typeof optional) => renderToStaticMarkup(
      React.createElement(DocumentEditorProvider, { project, summary, currentDateStr: '21/10/2026', mode: 'edit', writable: true, children: React.createElement(OptionalTextRow, { k: 'client.email', children: React.createElement('p', null, 'FILA') }) }),
    );
    assert.match(renderRow(optional), /data-pdf-chrome[^>]*>.*FILA/, 'Fila vacía: cromo del editor en modo edición');
    const filled = { ...optional, customization: { ...optional.customization, clientEmail: 'ventas@clinica.test' } };
    const filledHtml = renderRow(filled);
    assert.ok(filledHtml.includes('FILA') && !filledHtml.includes('data-pdf-chrome'), 'Fila con valor: se imprime');
  }
});

await section('DocumentIssuerName', async () => {
  /** El nombre de Organización llega al documento: el que sembró el producto («Electsun Dominicana…») no cuenta como personalizado. */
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
});

await section('DocumentTariffPrice', async () => {
  /**
   * Fase 6: el documento dice cómo se valora la energía. Con facturación por bloques (`block_billing`) muestra el precio
   * medio de la factura y que es «según bloques tarifarios»; con el precio escalar, lo de siempre. La decisión sale de
   * `resolveEnergyValuationMethod`; el componente no tiene lógica tarifaria.
   */
  const billingTariff = referenceBillingTariff(DEFAULT_RD_TARIFF_MATRIX, 'EDESUR', 'BTS1');
  assert.ok(billingTariff, 'la matriz de fábrica trae la fila BTS-1 de EDESUR');
  const blocks = { netMeteringRegime: 'sie007_2026', gridUseChargeDOPPerKWh: 3.78, energyRateSource: 'reference', billingTariff };
  const projectWith = (rates: Record<string, unknown>) => {
    const p = structuredClone(BENCHMARK_PROJECT);
    p.rates = { ...p.rates, distributor: 'EDESUR', tariffCode: 'BTS1', ...rates } as typeof p.rates;
    return p;
  };
  const summaryOf = (rates: Record<string, unknown>) => calculateProjectFinancialSummary(projectWith(rates), 'legacy');
  const modelOf = (rates: Record<string, unknown>) => executiveSummaryModel(projectWith(rates), summaryOf(rates));
  // Precio escalar: sin cambios (régimen anterior, procedencia manual, sin fila).
  for (const rates of [{}, { netMeteringRegime: 'legacy_retention' }, { ...blocks, energyRateSource: 'manual' }, { ...blocks, billingTariff: undefined }]) {
    const model = modelOf(rates);
    assert.equal(model.tariffPrice.method, 'flat_rate', JSON.stringify(rates));
    assert.equal(model.tariffPrice.averageDOPPerKWh, undefined);
    assert.equal(model.tariffDOP, model.tariffUSD * model.exchangeRate);
  }
  // Por bloques: precio medio de la factura sin sistema (RD$ por kWh consumido en el año).
  const model = modelOf(blocks);
  assert.equal(model.tariffPrice.method, 'block_billing');
  const months = summaryOf(blocks).monthlyBreakdown.map((m) => m.consumptionKWh);
  const expected = months.reduce((sum, kWh) => sum + energyChargeDOP(billingTariff!, kWh), 0) / months.reduce((sum, kWh) => sum + kWh, 0);
  assert.ok(Math.abs((model.tariffPrice.averageDOPPerKWh as number) - expected) < 1e-9);
  assert.ok((model.tariffPrice.averageDOPPerKWh as number) > 0);
  assert.equal(tariffPricePresentation(blocks, [0, 0]).averageDOPPerKWh, undefined, 'sin consumo no hay precio medio');
  assert.equal(tariffPricePresentation(null, months).method, 'flat_rate');
  assert.equal(tariffPricePresentation({ ...blocks, gridConnection: 'off_grid' }, months).method, 'flat_rate', 'aislado: escalar');
  // Textos nuevos: declarados en el registro y editables; el rótulo de siempre no cambia.
  const definitions = new Map(PAGE_TEXT_DEFINITIONS.map((d) => [d.key, d]));
  assert.equal(definitions.get('executiveSummary.row3.tariff')?.defaultText, 'Precio kWh Tarifa');
  for (const key of ['executiveSummary.row3.tariffAverage', 'executiveSummary.row3.tariffBlocksNote']) assert.ok(definitions.has(key), key);
  const ctx = createDocumentTextContext({ distributor: 'EDESUR', tariffCode: 'BTS1', gridExportFeePct: 25, isZeroExport: false, hasBattery: false });
  assert.equal(resolveDocumentText('executiveSummary.row3.tariffBlocksNote', { customization: {} }, ctx).text, 'Según bloques tarifarios');
  // Un texto ya editado por el usuario no se toca.
  const edited = { customization: { texts: { 'executiveSummary.row3.tariff': 'Mi precio', 'executiveSummary.row3.tariffBlocksNote': 'Nota propia' } } };
  assert.equal(resolveDocumentText('executiveSummary.row3.tariff', edited, ctx).text, 'Mi precio');
  assert.equal(resolveDocumentText('executiveSummary.row3.tariffBlocksNote', edited, ctx).text, 'Nota propia');
  // El documento: render del cuadro resumen en ambos modos y sin consumo.
  const theme = Object.values(PDF_COLOR_THEMES)[0] as never;
  const renderSummary = (rates: Record<string, unknown>, mutate: (s: ReturnType<typeof summaryOf>) => void = () => {}) => {
    const project = projectWith(rates);
    const summary = structuredClone(calculateProjectFinancialSummary(project, 'legacy'));
    mutate(summary);
    return renderToStaticMarkup(React.createElement(DocumentEditorProvider, {
      project, summary, currentDateStr: '16/11/2026', mode: 'view', writable: false,
      children: React.createElement(PDFExecutiveSummaryPage, { project, summary, activeTheme: theme, showHeadersFooters: true, currentDateStr: '16/11/2026', pageNum: 2, totalPages: 12 }),
    }));
  };
  const blockHtml = renderSummary(blocks);
  // La nota «Según bloques tarifarios» se retiró del cuadro (diseño sin subtítulos): el rótulo ya dice «Precio medio».
  assert.ok(blockHtml.includes('data-doc-text="executiveSummary.row3.tariffAverage"') && !blockHtml.includes('tariffBlocksNote'));
  assert.ok(!blockHtml.includes('data-doc-text="executiveSummary.row3.tariff"'));
  assert.ok(blockHtml.includes(`RD$ ${(model.tariffPrice.averageDOPPerKWh as number).toFixed(2)}`), 'precio medio impreso');
  const flatHtml = renderSummary({});
  assert.ok(flatHtml.includes('data-doc-text="executiveSummary.row3.tariff"') && !flatHtml.includes('tariffBlocksNote'), 'escalar: como siempre');
  // Por bloques sin consumo (propuesta nueva): sin dato, «—»; nunca el precio escalar residual como si fuera el promedio.
  const scalarDOP = (model.tariffDOP).toFixed(2);
  for (const clear of [(s: ReturnType<typeof summaryOf>) => { s.monthlyBreakdown = []; }, (s: ReturnType<typeof summaryOf>) => { s.monthlyBreakdown.forEach((m) => { m.consumptionKWh = 0; }); }]) {
    const html = renderSummary(blocks, clear);
    assert.ok(html.includes('data-doc-text="executiveSummary.row3.tariffAverage"'));
    assert.ok(!html.includes(`RD$ ${scalarDOP}`), 'no imprime el precio escalar como promedio');
    assert.ok(html.includes('font-mono block mt-0.5">—<'), 'imprime «—»');
  }
});

await section('DocumentTextChangeLog', async () => {
  // 1. Resumen: una línea, sin saltos, recortado y con marca para vacío.
  assert.equal(condenseText('  Hola\n\n  mundo  '), 'Hola mundo');
  assert.equal(condenseText(''), '(vacío)');
  assert.equal(condenseText('a'.repeat(300), 20), `${'a'.repeat(19)}…`);
  assert.equal(textChangeSummary('10 años', '25 años'), '«10 años» → «25 años»');
  assert.equal(textChangeSummary('', 'Nuevo'), '(vacío) → «Nuevo»');
  // 2. Filas: etiqueta legible + antes → después; un restablecimiento lo dice.
  const rows = textChangeRows([{ label: 'Garantía de paneles', before: '10 años', after: '25 años' }, { label: 'Teléfono', before: '809-111', after: '809-222', reset: true }]);
  assert.deepEqual(rows[0], { label: 'Garantía de paneles', value: '«10 años» → «25 años»' });
  assert.equal(rows[1].value, '«809-111» → «809-222» (predeterminado)');
  // 3. Propuesta afectada: nombre del cliente y marca de «otra propuesta» frente a la abierta.
  const p = { id: 'a', client: { name: 'Hotel Sol', projectId: 'SS-001' } };
  assert.deepEqual(proposalSubject(p, 'a'), { proposalId: 'a', label: 'SS-001 · Hotel Sol', outsideOpen: false });
  assert.equal(proposalSubject(p, 'b').outsideOpen, true);
  assert.equal(proposalSubject(p, undefined).outsideOpen, true);
  assert.equal(proposalSubject({ id: 'z', client: { name: 'Ana' } }, 'z').label, 'Ana');
  assert.equal(subjectHeadline(proposalSubject(p, 'b')), 'Cambio en otra propuesta: SS-001 · Hotel Sol');
  assert.equal(subjectHeadline(proposalSubject(p, 'a')), 'Propuesta: SS-001 · Hotel Sol');
  // 4. Anuncio para lectores de pantalla: destaca la otra propuesta y lista los textos.
  const other = { title: 'Texto «Garantía de paneles»', subject: proposalSubject(p, 'b'), changes: rows.slice(0, 1) };
  assert.equal(announceAppliedChanges([other]), 'Cambio aplicado en otra propuesta: SS-001 · Hotel Sol. Garantía de paneles: «10 años» → «25 años». Puedes deshacerlo.');
  const same = { title: 't', subject: proposalSubject(p, 'a'), changes: rows };
  assert.match(announceAppliedChanges([same]), /^Cambio aplicado en SS-001 · Hotel Sol\. /);
  assert.equal(announceAppliedChanges([{ title: 'x', changes: rows }]), '');
  // 4b. Anuncio por ids de actividad (turno del chat o confirmación manual): solo las entradas pedidas, en el orden del registro.
  const log = [{ id: 'x', ...other }, { id: 'y', title: 'z', changes: rows }];
  assert.equal(announceActivities(['x'], log), announceAppliedChanges([other]));
  assert.equal(announceActivities(['y'], log), '');
  assert.equal(announceActivities([], log), '');
  // 6. Menú de IA: el dock sube sobre Ajustes (z-40, posterior en el DOM) solo con el menú abierto.
  assert.match(aiMenuStackClass(true), /z-\[60\]/);
  assert.match(aiMenuStackClass(false), /z-40/);
});

await section('DocumentTextCoverage', async () => {
  /*
   * Cobertura: cada texto del registro se dibuja en alguna página del documento (editable en la hoja).
   * Las excepciones son textos que solo existen según el estado de la propuesta.
   */
  const theme = (Array.isArray(PDF_COLOR_THEMES) ? PDF_COLOR_THEMES[0] : Object.values(PDF_COLOR_THEMES)[0]) as any;
  const project: ProjectSimulation = { ...structuredClone(BENCHMARK_PROJECT), customization: { companyName: 'Caribe Solar' } };
  const summary = calculateProjectFinancialSummary(project);
  const visibility = Object.fromEntries(DEFAULT_PDF_SECTION_ORDER.map((id) => [id, true])) as Record<(typeof DEFAULT_PDF_SECTION_ORDER)[number], boolean>;
  const layout = buildPdfLayout(DEFAULT_PDF_SECTION_ORDER, visibility);
  const base = { project, summary, activeTheme: theme, showHeadersFooters: true, currentDateStr: '21/10/2026', pageNum: 2, totalPages: 12 };
  const pages: React.ReactElement[] = [
    React.createElement(PDFCoverPage, { project, summary, activeTheme: theme, currentDateStr: base.currentDateStr }),
    React.createElement(PDFTableOfContents, { ...base, tocItems: layout.tocItems }), React.createElement(PDFExecutiveSummaryPage, base), React.createElement(PDFAboutUsPage, base),
    React.createElement(PDFSolarBenefitsPage, base), React.createElement(PDFTechnicalIntroPage, base), React.createElement(PDFProjectDescriptionPage, base),
    React.createElement(PDFPage1Energy, base), React.createElement(PDFPage2Quotation, base), React.createElement(PDFPage3ROI, base), React.createElement(PDFPage4CashFlow, base),
    React.createElement(PDFPage5CostMatrix, base),
  ];
  const rendered = new Set<string>();
  for (const page of pages) {
    const html = renderToStaticMarkup(React.createElement(DocumentEditorProvider, {
      project, summary, currentDateStr: base.currentDateStr, mode: 'view', writable: false, children: page,
    }));
    for (const match of html.matchAll(/data-doc-text="([^"]+)"/g)) rendered.add(match[1]);
  }
  // Texts that depend on the proposal state (self-consumption view, logo present, optional rows).
  const CONDITIONAL = new Set([
    'energy.table.savedBilled', 'energy.legend.selfConsumption', 'energy.table.selfConsumption', // solo con la vista de autoconsumo
    'company.slogan', // se imprime con el logo ausente (cabecera y portada de texto)
    'company.email', 'company.rnc', 'quotation.issuerLegalName', 'quotation.issuerRncLabel', 'client.email', // filas opcionales: se imprimen si tienen valor
    'quotation.label.email',
    'projectDescription.engineeringScope', // solo se edita (y se inserta en el párrafo 2)
    // Fila 06 de un sistema aislado sin comparación de ahorro (en vez del payback; ver testOffGridSupplyAlternative).
    'executiveSummary.row6.energyTitle', 'executiveSummary.row6.served', 'executiveSummary.row6.unserved', 'executiveSummary.row6.autonomy',
    'executiveSummary.row6.noBattery', // fila 06 aislada sin baterías
    'executiveSummary.row3.generatorCost', // fila 3 con generador
    'executiveSummary.row3.generatorCostMissing', 'executiveSummary.row3.noGrid', // fila 3 aislada
    'executiveSummary.row3.tariffAverage', // fila 3 con facturación por bloques (ver testDocumentTariffPrice)
    'quotation.supply.noGrid', 'quotation.supply.generator', 'quotation.supply.generatorPending', // suministro sin distribuidora
  ]);
  const missing = DOCUMENT_TEXT_DEFINITIONS.filter((d) => !d.retired).map((d) => d.key).filter((key) => !rendered.has(key) && !CONDITIONAL.has(key));
  assert.deepEqual(missing, [], `Textos del registro sin lugar en la hoja:\n${missing.join('\n')}`);
  // Los textos retirados ya no se dibujan (siguen en el registro solo para aceptar valores guardados).
  const retiredDrawn = DOCUMENT_TEXT_DEFINITIONS.filter((d) => d.retired && rendered.has(d.key)).map((d) => d.key);
  assert.deepEqual(retiredDrawn, [], `Textos retirados que aún se dibujan:\n${retiredDrawn.join('\n')}`);
  assert.ok(rendered.size >= 180, `Se esperaban muchos textos editables en la hoja (hay ${rendered.size})`);
  // Formatting survives: bold in a service list renders as <strong>, and bold inherits the colour of dark headers.
  {
    const formatted: ProjectSimulation = { ...project, customization: { ...project.customization, texts: { 'aboutUs.service1.items': '- **Levantamiento** técnico\n- Planos' } } };
    const html = renderToStaticMarkup(React.createElement(DocumentEditorProvider, { project: formatted, summary, currentDateStr: base.currentDateStr, mode: 'view', children: React.createElement(PDFAboutUsPage, { ...base, project: formatted }) }));
    assert.ok(html.includes('<strong class="font-bold">Levantamiento</strong> técnico'), 'La negrita de una lista de servicios se conserva');
    assert.ok(!html.includes('**'));
    assert.ok(!renderToStaticMarkup(React.createElement(RichText, { text: 'a **b**' })).includes('text-slate-950'), 'La negrita hereda el color (cabeceras oscuras)');
  }
});

await section('DocumentTextRegistry', async () => {
  /*
   * Caracterización (B1): los 26 puntos editables de 2.6.x dan el mismo texto con el registro.
   * Los oráculos copian la lógica de las páginas antes del refactor. Diferencias intencionales,
   * documentadas en EXPECTED_DIFFERENCES:
   *  - regulatoryNote: un valor de fábrica guardado ya no oculta la nota dinámica (tarifa, inyección cero, baterías);
   *  - validityNote: el texto por defecto sigue los días de validez ("Precios sujetos… N días laborables.");
   *  - aboutUs.transition: restablecer ('') vuelve al texto de fábrica en vez de dejar el párrafo vacío;
   *  - aboutUs.intro / whyChooseUs: el texto de fábrica usa el nombre de la empresa emisora;
   *  - quote.date en la cotización: se muestra formateada, como en la portada.
   */
  const DEFAULT_SERVICES = 'Permisos y Tramitación ante CNE y Distribuidora, Medición Neta, Planos Eléctricos, Instalación Certificada y Puesta en Marcha.';
  /** Texto que mostraba cada punto (modo vista de InlineEditableText: valor no vacío o defaultValue). */
  function legacySites(project: ProjectSimulation, summary: FinancialSummaryResult, currentDateStr: string): Record<string, string> {
    const cust: DocumentCustomization = project.customization || {};
    const eff = (value: string | null | undefined, fallback = '') => (value !== undefined && value !== null && value !== '' ? value : fallback);
    const days = project.client.quoteValidityDays || 7;
    // PDFAboutUsPage
    const companyName = cust.companyName || DEFAULT_DOCUMENT_CUSTOMIZATION.companyName || 'ELECTSUN';
    const transitionPhrase = 'Descubre cómo nuestros productos y servicios pueden ayudarte a aprovechar al máximo la energía del sol.';
    let rawIntroText = cust.aboutUsIntroText !== undefined ? cust.aboutUsIntroText : (DEFAULT_DOCUMENT_CUSTOMIZATION.aboutUsIntroText || '');
    if (rawIntroText.includes(transitionPhrase)) rawIntroText = rawIntroText.replace(transitionPhrase, '').trim();
    const aboutUsIntroText = rawIntroText || `En ${companyName.toUpperCase()}, transformamos la energía solar en una solución inteligente, sostenible y accesible para todos. Creemos en un futuro más limpio y eficiente, y estamos aquí para hacerlo posible.`;
    const aboutUsTransitionText = cust.aboutUsTransitionText !== undefined ? cust.aboutUsTransitionText : (DEFAULT_DOCUMENT_CUSTOMIZATION.aboutUsTransitionText || transitionPhrase);
    const whyChooseUsText = cust.whyChooseUsText || DEFAULT_DOCUMENT_CUSTOMIZATION.whyChooseUsText || '';
    // PDFProjectDescriptionPage
    const regulatory = () => {
      if (cust.regulatoryNote && cust.regulatoryNote !== DEFAULT_DOCUMENT_CUSTOMIZATION.regulatoryNote) return cust.regulatoryNote.split('\n\n').filter(Boolean);
      const isZeroExport = !!project.rates.isZeroExport;
      const distributor = project.client.distributor || project.rates.distributor || 'EDES';
      const isCEPM = distributor === 'CEPM';
      const tariff = project.rates.tariffCode || (isCEPM ? 'RBT-1' : 'BTS2');
      const tariffDisplayName = getTariffDisplayName(distributor, tariff);
      const exportFee = project.rates.gridExportFeePct ?? 25;
      const p1 = isZeroExport
        ? 'El sistema fotovoltaico operará bajo la modalidad de Inyección Cero (Zero-Export con limitador antivertido), suministrando energía prioritariamente a los consumos internos del inmueble y evitando cualquier inyección de excedentes hacia la red eléctrica de distribución.'
        : `La energía generada mensualmente se descontará del consumo tomado de la red de ${isCEPM ? 'CEPM' : 'la distribuidora eléctrica (EDES)'}. Cuando la producción supere el consumo, el excedente se acreditará como descuento en su factura eléctrica bajo el régimen de Medición Neta.`;
      const p2 = 'La presente propuesta ha sido elaborada conforme a la Resolución SIE-007-2026-REG y se basa en criterios técnicos y el historial de consumo del cliente.';
      const p3 = 'Los ahorros indicados son estimados y pueden variar según los hábitos de consumo, el perfil de carga y las condiciones reales de operación del sistema.';
      const p4 = isZeroExport
        ? `Al operar con limitador antivertido (inyección cero)${project.specs.hasBattery ? ' y almacenamiento en baterías de litio' : ''}, la totalidad de la energía solar se aprovecha internamente, por lo que el proyecto no genera cargos por derecho de uso de la red bajo la normativa vigente.`
        : `Para la tarifa ${tariffDisplayName}, el análisis económico considera el cargo por derecho de uso de la red, equivalente al ${exportFee}% del valor de la energía excedente exportada, conforme al régimen de Medición Neta y la normativa vigente (Resolución SIE-007-2026-REG). Por esta razón, el sistema se diseña para maximizar el autoconsumo y optimizar la inyección de energía, obteniendo así el mayor retorno de inversión posible.${project.specs.hasBattery ? '' : ' Cuando resulte conveniente, se recomendará la incorporación de baterías de litio para incrementar el aprovechamiento directo de la energía generada.'}`;
      return [p1, p2, p3, p4];
    };
    const clientName = cleanClientName(project.client.name || 'Cliente');
    // Oráculo independiente: lee el primer grupo de cada tipo como los campos sueltos que usaba el formato heredado.
    const groups = readEquipment(project.specs);
    const [g1, g2, g3] = [groups.panels[0], groups.inverters[0], groups.batteries[0]];
    const s = { ...project.specs, panelBrandModel: g1?.brandModel, panelPowerW: g1?.powerW, panelCount: g1?.count, inverterBrandModel: g2?.brandModel, inverterPowerKW: g2?.powerKW, inverterCount: g2?.count, batteryBrandModel: g3?.brandModel, batteryCapacityKWh: g3?.capacityKWh, batteryCount: g3?.count } as LegacyProjectSpecs;
    const rawPanelModel = s.panelBrandModel || 'Módulos Monocristalinos TOPCon';
    const panelModel = (rawPanelModel.toLowerCase().includes('w') || (s.panelPowerW || 0) <= 0) ? rawPanelModel : `${rawPanelModel} (${s.panelPowerW}W)`;
    const rawInverterModel = s.inverterBrandModel || 'Inversor Solar Inteligente';
    const inverterModel = (rawInverterModel.toLowerCase().includes('kw') || (s.inverterPowerKW || 0) <= 0) ? rawInverterModel : `${rawInverterModel} (${s.inverterPowerKW || (summary.systemCapacityKWp * 0.9).toFixed(1)} kW)`;
    const rawBatteryModel = s.batteryBrandModel || 'Batería de Litio LiFePO4';
    const batteryModel = (rawBatteryModel.toLowerCase().includes('kwh') || (s.batteryCapacityKWh || 0) <= 0) ? rawBatteryModel : `${rawBatteryModel} (${s.batteryCapacityKWh} kWh)`;
    const hasMultiPanels = !!(s.panels && s.panels.length > 1);
    const panelsSummaryText = hasMultiPanels ? formatPanelsSummary(s) : `${s.panelCount} ${panelModel}`;
    const hasMultiInverters = !!(s.inverters && s.inverters.length > 1);
    const invertersSummaryText = hasMultiInverters ? formatInvertersSummary(s) : `${s.inverterCount || 1} ${inverterModel}`;
    const hasMultiBatteries = !!(s.batteries && s.batteries.length > 1);
    const batteriesSummaryText = hasMultiBatteries ? formatBatteriesSummary(s) : `${s.batteryCount || 1} ${batteryModel}`;
    const totalBESSKWh = calculateTotalBatteryCapacityKWh(s);
    const fmt = (v: number) => v.toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
    const defaultParagraph1 = `El consumo promedio anual de **${clientName}** es de **${fmt(summary.annualConsumptionKWh)} kWh**, por lo que se le propone la instalación de **${panelsSummaryText}**, alcanzando una potencia DC instalada de **${summary.systemCapacityKWp.toFixed(2)} kWp**. La producción energética estimada para este sistema es de **${fmt(summary.annualProductionKWh)} kWh anuales**, representando el **${summary.energyCoveragePct.toFixed(1)}%** del consumo total del cliente.`;
    const scope = cust.projectEngineeringScopeText !== undefined && cust.projectEngineeringScopeText.trim() !== '' ? cust.projectEngineeringScopeText.trim() : DEFAULT_DOCUMENT_CUSTOMIZATION.projectEngineeringScopeText || '';
    const defaultParagraph2 = `Adicionalmente, se contempla la instalación de **${invertersSummaryText}**${s.hasBattery && totalBESSKWh > 0 ? ` y **${batteriesSummaryText}**` : ''} ${scope}`;
    const p1 = resolveDynamicProjectSummaryParagraph1(cust.customProjectSummaryParagraph1, defaultParagraph1, { panelCount: s.panelCount ?? 0 }, summary, clientName, hasMultiPanels ? panelsSummaryText : panelModel);
    const p2 = resolveDynamicProjectSummaryParagraph2(cust.customProjectSummaryParagraph2, defaultParagraph2, { inverterCount: s.inverterCount, hasBattery: s.hasBattery, batteryNominalKWh: s.batteryCapacityKWh, batteryCount: s.batteryCount }, hasMultiInverters ? invertersSummaryText : inverterModel, hasMultiBatteries ? batteriesSummaryText : batteryModel, scope);
    // PDFPage2Quotation
    const contactName = cust.contactName !== undefined ? cust.contactName : (project.client.contactPerson || project.client.company || clientName || '');
    const rawClientPhone = cust.clientPhone !== undefined ? cust.clientPhone : (project.client.contactPhone || '');
    const clientPhone = (rawClientPhone.includes('555-0199') || rawClientPhone.includes('5550199') || rawClientPhone === '+1 (809) 000-0000') ? '' : rawClientPhone;
    const defaultValidityNote = `* Equipos según disponibilidad de inventario | * Propuesta válida por ${days} días | * Precios en USD *`;
    return {
      'cover.quoteDate': currentDateStr, 'cover.validityDays': String(days), 'aboutUs.intro': eff(cust.aboutUsIntroText, aboutUsIntroText),
      'aboutUs.transition': eff(cust.aboutUsTransitionText, aboutUsTransitionText), 'aboutUs.whyChooseUs': eff(cust.whyChooseUsText, whyChooseUsText),
      'benefits.ley5707Intro': eff(cust.ley5707ObjectivesIntroText, DEFAULT_DOCUMENT_CUSTOMIZATION.ley5707ObjectivesIntroText),
      'techIntro.whatIs': eff(cust.techIntroWhatIsText, DEFAULT_DOCUMENT_CUSTOMIZATION.techIntroWhatIsText),
      'techIntro.howItWorks1': eff(cust.techIntroHowItWorksParagraph1, DEFAULT_DOCUMENT_CUSTOMIZATION.techIntroHowItWorksParagraph1),
      'techIntro.howItWorks2': eff(cust.techIntroHowItWorksParagraph2, DEFAULT_DOCUMENT_CUSTOMIZATION.techIntroHowItWorksParagraph2),
      'projectDescription.subtitle': eff(cust.projectSummarySubtitle, `Criterios de dimensionamiento técnico para ${clientName}`),
      'projectDescription.paragraph1': eff(p1, defaultParagraph1), 'projectDescription.paragraph2': eff(p2, defaultParagraph2),
      'projectDescription.regulatoryNote': eff(cust.regulatoryNote, regulatory().join('\n\n')), 'quotation.clientName': eff(project.client.name, 'Cliente'),
      'quotation.contact': eff(contactName, ''), 'quotation.phone': eff(clientPhone, ''),
      'quotation.address': eff(project.client.address || '', `${project.client.province || project.client.location || 'Santo Domingo'}, República Dominicana`),
      'quotation.quoteNumber': eff(project.client.quoteNumber || 'C-0001', 'C-0001'), 'quotation.quoteDate': eff(project.client.quoteDate || currentDateStr, currentDateStr),
      'quotation.validityDays': String(days), 'quotation.warranty.panel': eff(cust.panelWarrantyText, DEFAULT_DOCUMENT_CUSTOMIZATION.panelWarrantyText),
      'quotation.warranty.inverter': eff(cust.inverterWarrantyText, DEFAULT_DOCUMENT_CUSTOMIZATION.inverterWarrantyText),
      'quotation.warranty.battery': eff(cust.batteryWarrantyText, DEFAULT_DOCUMENT_CUSTOMIZATION.batteryWarrantyText),
      'quotation.warranty.workmanship': eff(cust.workmanshipWarrantyText, DEFAULT_DOCUMENT_CUSTOMIZATION.workmanshipWarrantyText),
      'quotation.servicesIncluded': cust.servicesIncludedText !== undefined && cust.servicesIncludedText !== '' ? cust.servicesIncludedText : DEFAULT_DOCUMENT_CUSTOMIZATION.servicesIncludedText || DEFAULT_SERVICES,
      'quotation.validityNote': eff(cust.validityNote, defaultValidityNote),
    };
  }
  /** Punto de 2.6.x → clave del registro. */
  const SITE_KEYS: Record<string, string> = {
    'cover.quoteDate': 'quote.date', 'cover.validityDays': 'quote.validityDays', 'quotation.clientName': 'client.name', 'quotation.contact': 'client.contact',
    'quotation.phone': 'client.phone', 'quotation.address': 'client.address', 'quotation.quoteNumber': 'quote.number', 'quotation.quoteDate': 'quote.date',
    'quotation.validityDays': 'quote.validityDays',
  };
  const base = structuredClone(BENCHMARK_PROJECT) as ProjectSimulation;
  const summary = calculateProjectFinancialSummary(base);
  const seeded = { ...DEFAULT_DOCUMENT_CUSTOMIZATION, contactName: 'CENTRO MEDICO HISPANICO SRL', clientPhone: '', clientEmail: '' };
  const textFields = Object.keys(FACTORY_TEXTS).concat(['projectSummarySubtitle', 'customProjectSummaryParagraph1', 'customProjectSummaryParagraph2']);
  const FIXTURES: Record<string, ProjectSimulation> = {
    seeded: { ...base, customization: seeded },
    legacy: { ...base, customization: undefined },
    custom: {
      ...base,
      client: { ...base.client, quoteDate: '15/10/2026', quoteValidityDays: 12 },
      customization: {
        ...seeded, contactName: 'Ing. Pérez', clientPhone: '809-222-3344', aboutUsIntroText: 'Somos **pioneros** del Caribe.', aboutUsTransitionText: 'Transición propia.',
        whyChooseUsText: 'Porque sí.', ley5707ObjectivesIntroText: 'Ley **propia**.', techIntroWhatIsText: 'FV propio.', techIntroHowItWorksParagraph1: 'Cómo 1.',
        techIntroHowItWorksParagraph2: 'Cómo 2.', projectSummarySubtitle: 'Subtítulo propio',
        customProjectSummaryParagraph1: 'Se instala **30 Módulos Anterior (600W)**, alcanzando una potencia DC instalada de **18.00 kWp**.',
        customProjectSummaryParagraph2: 'Además se instala **1 Inversor viejo**. {scopeText}', projectEngineeringScopeText: 'con estructuras propias.',
        regulatoryNote: 'Nota regulatoria propia.\n\nSegundo párrafo.', panelWarrantyText: '**30** años', inverterWarrantyText: '12 años', batteryWarrantyText: '10 años',
        workmanshipWarrantyText: '2 años', servicesIncludedText: 'Permisos, Planos', validityNote: 'Nota propia de validez',
      },
    },
    reset: { ...base, customization: { ...seeded, ...Object.fromEntries(textFields.map((field) => [field, ''])), contactName: '', clientPhone: '' } },
    otherCompany: {
      ...base, client: { ...base.client, quoteDate: '2026-10-21', quoteValidityDays: 10, distributor: 'CEPM' },
      rates: { ...base.rates, isZeroExport: true, distributor: 'CEPM', tariffCode: 'RBT-2' }, customization: { ...seeded, companyName: 'Acme Solar' },
    },
  };
  const EXPECTED_DIFFERENCES = new Set([
    'seeded:projectDescription.regulatoryNote',
    'legacy:quotation.validityNote',
    'reset:quotation.validityNote',
    'reset:aboutUs.transition',
    'otherCompany:projectDescription.regulatoryNote',
    'otherCompany:quotation.validityNote',
    'otherCompany:aboutUs.intro',
    'otherCompany:aboutUs.whyChooseUs',
    'otherCompany:quotation.quoteDate',
    // Inyección cero: sin «Medición Neta» entre los servicios gestionados (se configura el limitador antivertido).
    'otherCompany:quotation.servicesIncluded',
  ]);
  let compared = 0;
  for (const [name, project] of Object.entries(FIXTURES)) {
    const projectSummary = calculateProjectFinancialSummary(project);
    const currentDateStr = formatProposalDate(project.client.quoteDate || project.customization?.quoteDate);
    const ctx = buildDocumentTextContext(project, projectSummary, { currentDateStr });
    const legacy = legacySites(project, projectSummary, currentDateStr);
    assert.equal(Object.keys(legacy).length, 26, 'Los 26 puntos editables de 2.6.x');
    for (const [site, expected] of Object.entries(legacy)) {
      const key = SITE_KEYS[site] || site;
      const actual = resolveDocumentText(key, project, ctx).text;
      const id = `${name}:${site}`;
      if (EXPECTED_DIFFERENCES.has(id)) assert.notEqual(actual, expected, `${id} debía cambiar (diferencia documentada)`); else assert.equal(actual, expected, `${id} (${key})`);
      compared++;
    }
  }
  assert.equal(compared, 26 * Object.keys(FIXTURES).length);
  // Dynamic regulatory note now reaches seeded proposals and follows zero-export / CEPM.
  {
    const project = FIXTURES.otherCompany;
    const ctx = buildDocumentTextContext(project, calculateProjectFinancialSummary(project), { currentDateStr: 'hoy' });
    const note = resolveDocumentText('projectDescription.regulatoryNote', project, ctx);
    assert.equal(note.source, 'default');
    assert.equal(note.isCustomized, false);
    assert.ok(note.text.includes('Inyección Cero'));
    assert.ok(resolveDocumentText('aboutUs.intro', project, ctx).text.startsWith('En ACME SOLAR,'));
    assert.ok(resolveDocumentText('quotation.validityNote', project, ctx).text.includes('10 días'));
  }
  // A proposal created with 2.6.x (factory values in its fields) shows nothing as customized.
  {
    const project = FIXTURES.seeded;
    const ctx = buildDocumentTextContext(project, summary, { currentDateStr: '21/10/2026' });
    const customized = listDocumentTexts(project, ctx).filter((item) => item.isCustomized && !item.key.startsWith('company.') && !item.key.startsWith('client.') && !item.key.startsWith('quote.'));
    assert.deepEqual(customized.map((item) => item.key), [], 'Por Defecto ya no aparece en propuestas sin cambios');
  }
  // Writing: legacy fields, mirrors, reset and "writing the default resets".
  {
    const project = FIXTURES.seeded;
    const ctx = buildDocumentTextContext(project, summary, { currentDateStr: '21/10/2026' });
    const warranty = documentTextPatch('quotation.warranty.panel', '  **30** años  ', project, ctx);
    assert.deepEqual(warranty, { customization: { panelWarrantyText: '**30** años' } });
    const phone = documentTextPatch('client.phone', '809-111-2222', project, ctx);
    assert.deepEqual(phone, { customization: { clientPhone: '809-111-2222' }, client: { contactPhone: '809-111-2222' } });
    assert.deepEqual(documentTextPatch('quote.validityDays', '15 días', project, ctx), { client: { quoteValidityDays: 15 } });
    assert.deepEqual(documentTextPatch('client.name', 'Nuevo Cliente', project, ctx), { client: { name: 'Nuevo Cliente' } });
    // Writing the dynamic default keeps it dynamic.
    const regulatoryDefault = resolveDocumentText('projectDescription.regulatoryNote', project, ctx).text;
    assert.deepEqual(documentTextPatch('projectDescription.regulatoryNote', regulatoryDefault, project, ctx), { customization: { regulatoryNote: '' } });
    assert.deepEqual(documentTextResetPatch('client.contact', project), { customization: { contactName: undefined }, client: { contactPerson: '' } }, 'Restablecer también vacía el espejo del cliente');
    assert.deepEqual(documentTextResetPatch('client.name', project), {}, 'El nombre del cliente no se restablece');
    // Single-line plain fields drop formatting and line breaks.
    assert.deepEqual(documentTextPatch('company.phone', '**809**\n111', project, ctx), { customization: { companyPhone: '809 111' } });
    const applied = applyDocumentTextPatch(project, documentTextsPatch({ 'quotation.warranty.panel': '40 años', 'client.phone': '809-000-1111', 'aboutUs.intro': null }, project, ctx));
    assert.equal(resolveDocumentText('quotation.warranty.panel', applied, ctx).text, '40 años');
    assert.equal(applied.client.contactPhone, '809-000-1111');
    assert.equal(applied.customization?.aboutUsIntroText, '');
  }
  // Placeholders and templates: the client's literal name never reaches the company template.
  {
    const project = FIXTURES.custom;
    const ctx = buildDocumentTextContext(project, summary, { currentDateStr: 'hoy' });
    assert.equal(templatizeText('Propuesta para CENTRO MEDICO HISPANICO (Ing. Pérez, 809-222-3344)', { ...ctx, clientContactPerson: 'Ing. Pérez', clientPhone: '809-222-3344' }), 'Propuesta para {clientName} ({contactName}, {clientPhone})');
    // Only complete values are replaced: a client called "Sol" must not touch "Canadian Solar".
    assert.equal(templatizeText('Sol: Canadian Solar para (Sol).', { ...ctx, clientName: 'Sol' }), '{clientName}: Canadian Solar para ({clientName}).');
    const withName = applyDocumentTextPatch(project, documentTextPatch('projectDescription.subtitle', 'Dimensionamiento para CENTRO MEDICO HISPANICO', project, ctx));
    const { patch, skipped } = companyTemplateTextPatch(['projectDescription.subtitle', 'client.contact', 'quotation.warranty.inverter', 'techIntro.whatIs'], withName, ctx);
    assert.equal(patch.projectSummarySubtitle, 'Dimensionamiento para {clientName}');
    assert.equal(patch.inverterWarrantyText, '12 años');
    assert.deepEqual(skipped, ['client.contact'], 'Contacto no es plantillable (antes: Hacer Permanente sin efecto)');
    assert.equal(resolveDocumentText('projectDescription.subtitle', { customization: { projectSummarySubtitle: '{cliente} — dimensionamiento' } as DocumentCustomization }, { ...ctx, clientName: 'OTRO' }).text, 'OTRO — dimensionamiento');
    const filtered = templateTexts({ contactName: 'x', clientPhone: 'y', panelWarrantyText: 'z', texts: { 'client.email': 'a', 'aboutUs.intro': 'b', unknown: 'c' } });
    assert.deepEqual(filtered, { panelWarrantyText: 'z', texts: { 'aboutUs.intro': 'b' } });
  }
  // Registry hygiene: unique keys, every legacy field is a string field of DocumentCustomization or client.
  {
    const keys = DOCUMENT_TEXT_DEFINITIONS.map((definition) => definition.key);
    assert.equal(new Set(keys).size, keys.length, 'Claves únicas');
    for (const definition of DOCUMENT_TEXT_DEFINITIONS) {
      assert.ok(/^[a-z][A-Za-z0-9]*(\.[A-Za-z0-9]+)+$/.test(definition.key), `Clave estable: ${definition.key}`);
      assert.ok(definition.maxLength > 0 && definition.label.length > 0);
      assert.ok(!(definition.templatable && definition.clientField), `${definition.key}: los datos del cliente no van en plantillas`);
    }
  }
});

await section('ExecutiveSummaryPage', async () => {
  // "Base computable deducible" is the engine's Ley 57-07 equipment base over the gross investment.
  const theme = (Array.isArray(PDF_COLOR_THEMES) ? PDF_COLOR_THEMES[0] : Object.values(PDF_COLOR_THEMES)[0]) as any;
  for (const applyLey5707 of [true, false]) {
    const project = { ...structuredClone(BENCHMARK_PROJECT), financials: { ...BENCHMARK_PROJECT.financials, applyLey5707 } };
    const summary = calculateProjectFinancialSummary(project);
    const html = renderToStaticMarkup(React.createElement(PDFExecutiveSummaryPage, { project, summary, activeTheme: theme, showHeadersFooters: true, currentDateStr: 'hoy', pageNum: 3, totalPages: 11 }));
    const shown = Number(html.match(/Porcentaje Equipos[\s\S]*?>(\d+)%</)?.[1]); // la etiqueta es un texto editable
    const expected = Math.round((summary.equipmentPortionUSD / summary.grossInvestmentUSD) * 100);
    assert.equal(shown, expected, `Ley 57-07 ${applyLey5707 ? 'activa' : 'inactiva'}: base computable ${expected}% (mostrado ${shown}%)`);
    // Diseño mínimo: «SÍ»/«NO» sin explicación. Fila 05: en grande el total con el descuento de ITBIS; en pequeño, la
    // neta tras el beneficio Ley 57-07 (solo si aplica).
    assert.ok(html.includes(applyLey5707 ? '>SÍ<' : '>NO<'), 'aplica a la ley: SÍ/NO');
    assert.ok(!/ELEGIBLE|Exención ITBIS|Base computable|Deducción directa|Vida útil|% libre/.test(html), 'sin subtítulos explicativos');
    const money = (v: number) => v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    assert.ok(html.includes(`$${money(summary.grossInvestmentUSD)}</span><span class="text-lg`), `fila 05: total con descuento ITBIS $${money(summary.grossInvestmentUSD)}`);
    assert.equal(/Neta tras/.test(html), applyLey5707, 'fila 05: nota de la neta tras Ley 57-07 solo si aplica');
    if (applyLey5707) assert.ok(html.includes(`$${money(summary.netInvestmentUSD)} Neta tras`), 'fila 05: neta tras el beneficio');
    assert.ok(/Recuperación · 0–/.test(html) && /Ganancia · [\d.,]+–25 años/.test(html), 'barra de retorno con rangos de años');
  }
  // Tipo de instalación según la conexión y las baterías.
  const rendered = (rates: Record<string, unknown>, hasBattery: boolean) => {
    const project = structuredClone(BENCHMARK_PROJECT) as any;
    project.rates = { ...project.rates, ...rates };
    project.specs = { ...project.specs, hasBattery };
    const summary = calculateProjectFinancialSummary(project);
    return renderToStaticMarkup(React.createElement(PDFExecutiveSummaryPage, { project, summary, activeTheme: theme, showHeadersFooters: true, currentDateStr: 'hoy', pageNum: 3, totalPages: 11 }));
  };
  const installType = (html: string) => html.match(/Tipo de Instalación[\s\S]*?font-mono[^>]*>([^<]+)</)?.[1];
  assert.equal(installType(rendered({ gridConnection: 'grid_export', isZeroExport: false }, false)), 'Interconectado');
  assert.equal(installType(rendered({ gridConnection: 'zero_export', isZeroExport: true }, false)), 'Inyección Cero');
  assert.equal(installType(rendered({ gridConnection: 'off_grid', isZeroExport: true }, false)), 'Aislado');
});

await section('FooterAddress', async () => {
  const measure = (text: string, size: number) => Array.from(text).length * size / 2;
  const footer = (address: string, counter = 'Página 2 de 8') => footerAddressLines(address, counter, measure);
  // 770 de ancho − 16 de hueco − 65 del número = 689 px: 137 letras de 5 px.
  const exact = 'a'.repeat(137);
  assert.deepEqual(footer(exact), [exact]);
  assert.equal(footer(`${exact}b`).length, 2);
  assert.deepEqual(footer(''), ['']);
  assert.deepEqual(footer('Uno  |  dos '), ['Uno  |  dos '], 'lo que cabe no se toca');
  // En dos líneas, 658 px (131 letras) sea cual sea la página; se corta por palabras.
  const words = (count: number) => Array.from({ length: count }, (_, i) => `palabra${i % 10}`).join(' ');
  const two = footer(words(20));
  assert.equal(two.join(' '), words(20), 'si cabe en dos líneas no se pierde nada');
  assert.ok(two.length === 2 && two.every((line) => line.length <= 131));
  const cut = footer(words(60));
  assert.equal(cut.length, 2);
  assert.match(cut[1], /palabra\d…$/);
  assert.ok(cut.every((line) => line.length <= 131) && words(60).startsWith(cut.join(' ').slice(0, -1)));
  assert.deepEqual(footer(words(60), 'Página 10 de 12'), cut, 'mismo corte en todas las páginas');
  // Una palabra más ancha que la línea se parte; los signos sueltos no quedan antes de «…».
  assert.deepEqual(footer('W'.repeat(300)), ['W'.repeat(131), `${'W'.repeat(130)}…`]);
  assert.match(footer(`${words(25)} | ${words(3)}, | ${words(30)}`)[1], /[^\s,|]…$/);
  // Saltos de línea y espacios repetidos no llegan a las líneas: se reparten como espacios, con el mismo corte.
  const broken = words(60).replace(/ (palabra[37])/g, '\n $1').replace(/ (palabra5)/g, ' \r\n\t$1');
  assert.deepEqual(footer(broken), cut);
  // Un número de página reescrito muy largo reduce el sitio, nunca por debajo del mínimo (120 px: 24 letras).
  assert.deepEqual(footer(words(60), 'x'.repeat(400)), ['palabra0 palabra1', 'palabra2 palabra3…']);
  // Portada: el primer tramo, a la derecha del contacto.
  const contact = ['809-111-2222', 'web.example', '@qa'];
  assert.deepEqual(coverAddressLines('Calle Uno #1, Plaza Dos | Local 3', contact, measure), ['Calle Uno #1, Plaza Dos ']);
  const cover = coverAddressLines(words(60), contact, measure);
  assert.ok(cover.length === 2 && cover[1].endsWith('…'));
  assert.ok(cover.every((line) => measure(line, 11) <= 770 - 4 * 30 - 2 * 20 - measure(contact.join(''), 11) - 16));
  // También con un contacto que no deja sitio: 120 px a 11 px son 21 letras.
  assert.deepEqual(coverAddressLines(words(60), ['x'.repeat(200)], measure), ['palabra0 palabra1', 'palabra2 palabra3…']);
  // ── Las hojas pintan ese reparto: cada línea en su `[data-footer-line]` ──────────────────────────────────────────────────
  const LONG = 'Avenida Winston Churchill esquina Gustavo Mejía Ricart, Torre Empresarial, Piso 12, Suite 1204-B, Ensanche Piantini, Santo Domingo, Distrito Nacional, República Dominicana, código postal 10148, frente al parque central';
  const sheet = (address: string, page: 'footer' | 'cover') => {
    const reference = structuredClone(BENCHMARK_PROJECT);
    const project = { ...reference, customization: { ...reference.customization!, companyFooterText: address } };
    const document = { project, summary: calculateProjectFinancialSummary(project), currentDateStr: '1 de enero de 2026' };
    const html = renderToStaticMarkup(page === 'cover' ? createElement(PDFCoverPage, { ...document, activeTheme: PDF_COLOR_THEMES[0] })
      : createElement(EnsureDocumentEditor, { ...document, children: createElement(PDFFooter, { pageNum: 2, totalPages: 8 }) }));
    return { html, lines: [...html.matchAll(/data-footer-line="true"[^>]*>([^<]*)</g)].map((match) => match[1]) };
  };
  for (const page of ['footer', 'cover'] as const) {
    const long = sheet(LONG, page);
    assert.equal(long.lines.length, 2, `${page}: la dirección larga va en dos líneas`);
    assert.ok(long.lines[0].startsWith('Avenida Winston') && LONG.startsWith(long.lines.join(' ').replace(/…$/, '')), `${page}: ${long.lines.join(' / ')}`);
    const short = sheet('Calle Uno #1', page);
    assert.ok(short.lines.length === 0 && short.html.includes('Calle Uno #1'), `${page}: la que cabe, en una`);
  }
});

await section('HiddenQuotationItems', async () => {
  const VISIBLE_ROW = 'Herrajes de montaje especiales';
  const HIDDEN_ROW = 'Comision de venta confidencial';
  const item = (over: Partial<CustomQuotationItem>): CustomQuotationItem => ({
    id: 'x', description: 'x', quantity: 1, unit: 'UD', unitPriceUSD: 100, exonerateITBIS: false, applyMargin: true, ...over,
  });
  const withItems = (items: CustomQuotationItem[]): ProjectSimulation => {
    const project = structuredClone(BENCHMARK_PROJECT);
    project.financials = { ...project.financials, customItems: structuredClone(items) };
    return project;
  };
  const hiddenFlag = (hidden: boolean | undefined): CustomQuotationItem[] => [
    item({ id: 'visible', description: VISIBLE_ROW, unitPriceUSD: 240, exonerateITBIS: true }),
    item({ id: 'fee', description: HIDDEN_ROW, quantity: 2, unitPriceUSD: 375, ...(hidden === undefined ? {} : { hideInQuotation: hidden }) }),
  ];
  // 1. La regla compartida: ausente o false = visible; solo true oculta.
  assert.equal(isItemHiddenInQuotation({}), false);
  assert.equal(isItemHiddenInQuotation({ hideInQuotation: false }), false);
  assert.equal(isItemHiddenInQuotation({ hideInQuotation: true }), true);
  assert.deepEqual(visibleQuotationItems(hiddenFlag(true)).map(i => i.id), ['visible']);
  assert.deepEqual(visibleQuotationItems(hiddenFlag(false)).map(i => i.id), ['visible', 'fee']);
  assert.deepEqual(visibleQuotationItems(hiddenFlag(undefined)).map(i => i.id), ['visible', 'fee'], 'propuestas existentes siguen visibles');
  assert.deepEqual(visibleQuotationItems(undefined), []);
  assert.deepEqual(visibleQuotationItems(null as never), []);
  // 2. Los importes no dependen del flag: motor idéntico con el ítem oculto o visible.
  const strip = (summary: ReturnType<typeof calculateProjectFinancialSummary>) => JSON.parse(JSON.stringify({ ...summary, customItemsList: undefined }));
  for (const mode of ['legacy', 'self_consumption'] as const) {
    const open = calculateProjectFinancialSummary(withItems(hiddenFlag(false)), mode);
    const hidden = calculateProjectFinancialSummary(withItems(hiddenFlag(true)), mode);
    assert.deepEqual(strip(hidden), strip(open), `totales, ITBIS, margen y $/W idénticos (${mode})`);
    assert(hidden.customItemsTotalUSD > 0 && hidden.listGrossInvestmentUSD > 0);
    const base = calculateProjectFinancialSummary(withItems(hiddenFlag(false).slice(0, 1)), mode);
    assert(hidden.listGrossInvestmentUSD > base.listGrossInvestmentUSD, 'el ítem oculto sigue cobrándose');
  }
  // 3. PDF (cotización): la fila oculta no aparece; los importes del recuadro no cambian.
  const theme = (Array.isArray(PDF_COLOR_THEMES) ? PDF_COLOR_THEMES[0] : Object.values(PDF_COLOR_THEMES)[0]) as never;
  const money = (n: number) => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const renderPdf = (project: ProjectSimulation) => {
    const summary = calculateProjectFinancialSummary(project);
    const html = renderToStaticMarkup(React.createElement(PDFPage2Quotation, { project, summary, activeTheme: theme, showHeadersFooters: true, currentDateStr: 'hoy', pageNum: 2, totalPages: 8 }));
    return { html, summary };
  };
  {
    const open = renderPdf(withItems(hiddenFlag(false)));
    const hidden = renderPdf(withItems(hiddenFlag(true)));
    assert(open.html.includes(HIDDEN_ROW) && open.html.includes(VISIBLE_ROW), 'sin ocultar, ambas filas se listan');
    assert(!hidden.html.includes(HIDDEN_ROW), 'el PDF no lista la fila oculta');
    assert(hidden.html.includes(VISIBLE_ROW), 'el PDF sigue listando las demás');
    const totalsOf = (r: { summary: ReturnType<typeof calculateProjectFinancialSummary> }) => [
      money(r.summary.commercialPreTaxSubtotalUSD), money(r.summary.listGrossInvestmentUSD + (BENCHMARK_PROJECT.financials.applyITBISExemption ? r.summary.itbisSavedUSD : 0)),
      money(r.summary.itbisSavedUSD),
    ];
    assert.deepEqual(totalsOf(hidden), totalsOf(open));
    // El subtotal sin ITBIS ya no se imprime en la cotización; los demás importes sí.
    for (const amount of totalsOf(hidden).slice(1)) assert(hidden.html.includes(amount), `PDF muestra ${amount} con el ítem oculto`);
    assert.equal(hidden.summary.salePricePerWattUSD, open.summary.salePricePerWattUSD, 'precio por watt idéntico');
  }
  // 4. Vista de cotización del simulador: el desglose de factura omite la fila; el ítem de extras sigue en la hoja de costos.
  {
    const project = withItems(hiddenFlag(true));
    const summary = calculateProjectFinancialSummary(project);
    const html = renderToStaticMarkup(React.createElement(QuotationEquipmentsTab, { project, summary, costTableCurrency: 'USD', setCostTableCurrency: () => {} }));
    const invoiceSection = html.slice(html.indexOf('EQUIPOS Y MATERIALES'), html.indexOf('SUB-TOTAL'));
    assert(invoiceSection.includes(VISIBLE_ROW) && !invoiceSection.includes(HIDDEN_ROW), 'el desglose de factura omite la fila oculta');
  }
  // 5. Ficha del ítem: tercer interruptor accesible y pista visual.
  {
    const render = (items: CustomQuotationItem[]) => renderToStaticMarkup(React.createElement(ItemsList, {
      items, marginMultiplier: 1.4, totals: { itemsSubtotalUSD: 0, chargedITBISUSD: 0, exoneratedITBISUSD: 0 }, onAdd() {}, onUpdate() {}, onRemove() {},
    }));
    const toggle = (html: string) => html.match(/<button[^>]*aria-pressed="(true|false)"[^>]*>(?:<svg[^>]*>.*?<\/svg>)?Oculto en factura<\/button>/s)?.[1];
    assert.equal(toggle(render(hiddenFlag(true))), 'true');
    assert.equal(toggle(render(hiddenFlag(false))), 'false');
    assert.equal(toggle(render(hiddenFlag(undefined))), 'false');
    assert.equal((render(hiddenFlag(true)).match(/No se lista en el documento/g) || []).length, 1, 'pista solo en el ítem oculto');
    assert(render(hiddenFlag(true)).includes(HIDDEN_ROW), 'el ítem oculto sigue visible en la edición');
    assert(!render(hiddenFlag(false)).includes('No se lista en el documento'));
  }
  // 7. IA: el flag sobrevive a la normalización de condiciones comerciales.
  const issues: string[] = [];
  const onIssue = (code: string) => { issues.push(code); };
  const rows = (commercial: { customItems?: unknown[] }) => commercial.customItems as CustomQuotationItem[];
  const row = (over: Record<string, unknown> = {}) => ({ id: 'fee', description: HIDDEN_ROW, quantity: 1, unit: 'UD', unitPriceUSD: 500, exonerateITBIS: false, applyMargin: true, ...over });
  const schemaItem = (COMMERCIAL_SCHEMA.properties.customItems as { items: { properties: Record<string, unknown>; required: string[] } }).items;
  assert.equal((schemaItem.properties.hideInQuotation as { type: string }).type, 'BOOLEAN', 'el esquema declara el flag');
  assert(!schemaItem.required.includes('hideInQuotation'), 'y es opcional');
  {
    const out = normalizeCommercial({ customItems: [row({ hideInQuotation: true })] }, undefined, onIssue);
    assert.equal(rows(out)[0].hideInQuotation, true);
    const visible = normalizeCommercial({ customItems: [row()] }, undefined, onIssue);
    assert.equal('hideInQuotation' in visible.customItems![0], false, 'sin flag no se inventa uno');
    const base = { customItems: [item({ id: 'fee', description: HIDDEN_ROW, hideInQuotation: true })] };
    const reworded = normalizeCommercial({ customItems: [row({ unitPriceUSD: 650 })] }, base, onIssue);
    assert.equal(rows(reworded)[0].hideInQuotation, true, 'reescribir la lista no vuelve visible un ítem oculto');
    const unhidden = normalizeCommercial({ customItems: [row({ hideInQuotation: false })] }, base, onIssue);
    assert.equal(rows(unhidden)[0].hideInQuotation, false, 'false explícito sí lo muestra');
    const { id: _omit, ...withoutId } = row({ description: `  ${HIDDEN_ROW.toUpperCase()} `, unitPriceUSD: 700 });
    const recovered = normalizeCommercial({ customItems: [withoutId] }, base, onIssue);
    assert.equal(rows(recovered)[0].id, 'fee', 'una fila sin id recupera el id del ítem anterior con la misma descripción');
    assert.equal(rows(recovered)[0].hideInQuotation, true, 'y conserva el oculto en factura');
    const twins = { customItems: [item({ id: 'fee', description: HIDDEN_ROW, hideInQuotation: true }), item({ id: 'fee2', description: HIDDEN_ROW })] };
    const ambiguous = normalizeCommercial({ customItems: [withoutId] }, twins, onIssue);
    assert.equal(rows(ambiguous)[0].id, 'ai-customItems-0', 'con descripciones repetidas no se adivina el id');
    assert.deepEqual(issues, [], 'ningún aviso por el campo opcional');
    normalizeCommercial({ customItems: [row({ hideInQuotation: 'si' })] }, undefined, onIssue);
    assert.deepEqual(issues, ['invalid_extra'], 'un valor no booleano bloquea');
  }
  assert.deepEqual(preserveHiddenInQuotation([{ id: 'a' }, { id: 'b', hideInQuotation: false }, { id: 'c' }] as CustomQuotationItem[], [
    { id: 'a', hideInQuotation: true }, { id: 'b', hideInQuotation: true }, { id: 'z', hideInQuotation: true },
  ] as CustomQuotationItem[]), [{ id: 'a', hideInQuotation: true }, { id: 'b', hideInQuotation: false }, { id: 'c' }]);
  // 8. Asistente y herramientas de agente: la edición completa de customItems conserva el flag.
  assert.doesNotThrow(() => validateAssistantEdits([{ section: 'financials', field: 'customItems', value: [row({ hideInQuotation: true })] }], 'project'));
  assert.throws(() => validateAssistantEdits([{ section: 'financials', field: 'customItems', value: [row({ hideInQuotation: 'si' })] }], 'project'), /inválido/);
  {
    const state = useSimulationStore;
    const project = { ...withItems(hiddenFlag(true)), id: 'hidden-flag-project', syncStatus: 'local_only' as const };
    state.setState({
      appAssistantEnabled: true, workspaceScope: 'local', projects: [project], activeProjectId: project.id, activeView: 'simulator',
      equipmentCatalog: structuredClone(DEFAULT_EQUIPMENT_CATALOG), deletedEquipmentIds: [],
      syncSettings: { ...state.getState().syncSettings, currentUser: null, authToken: null, autoSyncEnabled: false }, sessionGeneration: 0,
    });
    const owner = assistantOwner();
    const stored = () => state.getState().getActiveProject().financials.customItems!;
    const propose = (value: unknown[]) => applyAssistantAction(executeAssistantTool({
      name: 'propose_project_update', args: { id: project.id, edits: [{ section: 'financials', field: 'customItems', value }] },
    }, owner).action!);
    // La IA reescribe la lista completa subiendo el precio de la comisión y sin repetir el flag.
    propose([row({ id: 'visible', description: VISIBLE_ROW, unitPriceUSD: 240, exonerateITBIS: true }), row({ unitPriceUSD: 800 })]);
    assert.equal(stored().find(i => i.id === 'fee')!.unitPriceUSD, 800);
    assert.equal(stored().find(i => i.id === 'fee')!.hideInQuotation, true, 'el ítem oculto sigue oculto tras la edición de la IA');
    assert.equal(stored().find(i => i.id === 'visible')!.hideInQuotation, undefined);
    // Mostrarlo de nuevo es una decisión explícita.
    propose([row({ id: 'visible', description: VISIBLE_ROW, unitPriceUSD: 240, exonerateITBIS: true }), row({ hideInQuotation: false })]);
    assert.equal(stored().find(i => i.id === 'fee')!.hideInQuotation, false);
    // Un flag enviado de vuelta (lo devuelve get_project) se acepta tal cual.
    propose([row({ hideInQuotation: true })]);
    assert.equal(stored()[0].hideInQuotation, true);
  }
});

await section('CostMatrixPerCapacity', async () => {
  /**
   * «Precio kilos costo / ventas» de la matriz de costos: por kWp y por W, en USD y en RD$, sobre la misma base (kWp DC).
   * Antes, el costo en RD$ dividía entre kWp × 800 (1000 / 1.25, el margen de fábrica fijo) y se rotulaba «/kWp»: no era
   * ni el costo por kWp ni por W. En el modo Directo $/W la ganancia restaba solo el costo del sistema base aunque la venta
   * incluyera los ítems adicionales.
   */
  const close = (actual: number, expected: number, message: string, tolerance = 0.011) =>
    assert.ok(Math.abs(actual - expected) <= tolerance, `${message}: ${actual} ≠ ${expected}`);
  const specsFor = (overrides: Partial<LegacyProjectSpecs> = {}) => migrateLegacySpecs({
    isDetailed: true, pricePerWattUSD: 1.13, panelPowerW: 620, panelCount: 64, autoCalculatePanels: false, panelBrandModel: 'Panel (620W)', inverterPowerKW: 40, inverterCount: 1,
    inverterBrandModel: 'Inversor (40 kW)', hasBattery: true, batteryCapacityKWh: 16.06, batteryCount: 2, dopExchangeRate: 61, saleMarginMultiplier: 1.4, panelUnitPriceUSD: 100,
    inverterUnitPriceUSD: 4700, batteryUnitPriceUSD: 2400, installationUnitPriceUSD: 180, systemLosses: 14, annualDegradation: 0.5, batteryDOD: 90, pricingMode: 'cost_matrix',
    ...overrides,
  } as LegacyProjectSpecs);
  const extras: CustomQuotationItem[] = [
    { id: 'flete', description: 'Flete', quantity: 1, unitPriceUSD: 600, exonerateITBIS: false },
    { id: 'permiso', description: 'Permiso', quantity: 1, unitPriceUSD: 250, exonerateITBIS: true, applyMargin: false },
  ];
  const summary = (specs = specsFor(), customItems: CustomQuotationItem[] = []) => calculateFinancialSummary(
    'Santo Domingo / Distrito Nacional', specs, structuredClone(BENCHMARK_PROJECT.rates),
    { ...structuredClone(BENCHMARK_PROJECT.financials), customItems, customDiscounts: [], customCostUSD: undefined } as FinancialParams, Array(12).fill(4000),
  );
  // 1. Matriz de costos: todas las filas sobre los kWp DC, el RD$ = USD × tasa y el W = kWp / 1000.
  {
    const result = summary();
    const m = result.costMatrix;
    const kWp = result.systemCapacityKWp;
    assert.ok(kWp > 39 && kWp < 40, `caso de prueba ~39.7 kWp (${kWp})`);
    close(m.precioKilosCostoUSD, m.totalNetoUSD / kWp, 'costo USD/kWp');
    close(m.precioKilosCostoDOP, m.totalNetoDOP / kWp, 'costo RD$/kWp = total neto RD$ / kWp');
    close(m.precioKilosCostoDOP, m.precioKilosCostoUSD * 61, 'costo RD$/kWp = USD/kWp × tasa', 0.05);
    close(m.costPerWattUSD, m.precioKilosCostoUSD / 1000, 'costo USD/W', 1e-6);
    close(m.costPerWattDOP, m.precioKilosCostoDOP / 1000, 'costo RD$/W', 1e-6);
    close(m.precioKilosVentasUSD, m.porcentajeVentaUSD / kWp, 'venta USD/kWp');
    close(m.precioKilosVentasDOP, m.porcentajeVentaDOP / kWp, 'venta RD$/kWp');
    close(m.salePerWattUSD, m.precioKilosVentasUSD / 1000, 'venta USD/W de la matriz', 1e-6);
    close(m.salePerWattDOP, m.precioKilosVentasDOP / 1000, 'venta RD$/W (la cifra del Excel)', 1e-6);
    close(m.salePerWattUSD, m.salePricePerWattUSD, 'en modo matriz coincide con el precio por W de la propuesta', 1e-4);
    assert.ok(m.precioKilosCostoDOP > 10_000, `el costo RD$ es por kWp, no ×800 (${m.precioKilosCostoDOP})`);
    // El costo por kWp no depende del margen; la venta sí.
    const higher = summary(specsFor({ saleMarginMultiplier: 1.6 })).costMatrix;
    close(higher.precioKilosCostoDOP, m.precioKilosCostoDOP, 'el costo no cambia con el margen');
    assert.ok(higher.salePerWattDOP > m.salePerWattDOP, 'la venta por W sube con el margen');
  }
  // 2. Sin paneles no hay «por kWp»: 0, no el total del proyecto.
  {
    const m = summary(specsFor({ panelCount: 0 })).costMatrix;
    assert.ok(m.totalNetoUSD > 0, 'el proyecto tiene costos (inversor, baterías)');
    for (const key of ['precioKilosCostoUSD', 'precioKilosCostoDOP', 'precioKilosVentasUSD', 'precioKilosVentasDOP', 'costPerWattUSD', 'costPerWattDOP', 'salePerWattUSD', 'salePerWattDOP'] as const) {
      assert.equal(m[key], 0, `${key}: 0 sin potencia`);
    }
  }
  // 3. Modo Directo $/W con ítems adicionales: la ganancia resta el costo de todo lo que se vende.
  {
    const direct = specsFor({ pricingMode: 'direct_watt', pricePerWattUSD: 1.3 });
    const plain = summary(direct).costMatrix;
    close(plain.gananciaUSD, plain.porcentajeVentaUSD - plain.totalNetoUSD, 'sin extras: venta − costo');
    const withExtras = summary(direct, extras).costMatrix;
    assert.ok(withExtras.totalNetoUSD > plain.totalNetoUSD, 'el costo total incluye los extras');
    // Venta antes de ITBIS contra el costo de todo lo vendido sin el ITBIS de los extras no exonerados (se cobra aparte).
    const soldCost = withExtras.totalNetoUSD - (withExtras.customItemsItbisUSD ?? 0);
    assert.ok((withExtras.customItemsItbisUSD ?? 0) > 0, 'el flete no exonerado lleva ITBIS');
    close(withExtras.gananciaUSD, withExtras.porcentajeVentaUSD - soldCost, 'con extras: venta − costo vendido (antes restaba solo el del sistema base)');
    close(withExtras.markupOnCostPct ?? 0, Math.round((withExtras.gananciaUSD / soldCost) * 10000) / 100, 'markup sobre el costo vendido', 0.02);
    close(withExtras.marginOnSalePct ?? 0, Math.round((withExtras.gananciaUSD / withExtras.porcentajeVentaUSD) * 10000) / 100, 'margen sobre la venta', 0.02);
    // Las filas de venta por kWp y por W de la matriz usan la misma venta (subtotal comercial antes de ITBIS).
    const kWp = summary(direct, extras).systemCapacityKWp;
    close(withExtras.precioKilosVentasUSD, withExtras.porcentajeVentaUSD / kWp, 'venta USD/kWp');
    close(withExtras.salePerWattUSD, withExtras.precioKilosVentasUSD / 1000, 'venta USD/W de la matriz = USD/kWp / 1000', 1e-4);
    close(withExtras.salePerWattDOP, withExtras.precioKilosVentasDOP / 1000, 'venta RD$/W', 1e-4);
    close(withExtras.costPerWattDOP, withExtras.precioKilosCostoDOP / 1000, 'costo RD$/W', 1e-6);
  }
  // 4. Texto de las filas (pestaña y PDF): kWp y W en las dos monedas.
  {
    const m = summary().costMatrix;
    const cost = costMatrixPerCapacity(m, 'cost');
    assert.match(cost.dop, /^RD\$ [\d.,]+ \/kWp \(RD\$ [\d.,]+ \/W\)$/);
    assert.match(cost.usd, /^\$[\d,]+\.\d{2} USD\/kWp \(\$\d+\.\d{2} USD\/W\)$/);
    assert.ok(cost.dop.includes(m.costPerWattDOP.toLocaleString('es-DO', { minimumFractionDigits: 2, maximumFractionDigits: 2 })), cost.dop);
    const sale = costMatrixPerCapacity(m, 'sale');
    assert.ok(sale.dop.includes(m.salePerWattDOP.toLocaleString('es-DO', { minimumFractionDigits: 2, maximumFractionDigits: 2 })), sale.dop);
    // Un resumen de una versión anterior sin los campos por W los deriva de los de kWp.
    const old = { ...m, costPerWattDOP: undefined, salePerWattUSD: undefined, salePerWattDOP: undefined } as unknown as CostMatrixSummary;
    assert.equal(costMatrixPerCapacity(old, 'sale').dop, sale.dop);
    assert.equal(costMatrixPerCapacity(old, 'cost').dop, cost.dop);
  }
  // 5. Directo $/W: un extra no exonerado sin margen (se cobra al costo más su ITBIS) no da pérdida; con margen gana lo mismo
  // que uno exonerado (el ITBIS se cobra aparte al cliente).
  {
    const direct = specsFor({ pricingMode: 'direct_watt', pricePerWattUSD: 1.3 });
    const base = summary(direct).costMatrix.gananciaUSD;
    const gain = (item: Partial<CustomQuotationItem>) => summary(direct, [{ id: 'x', description: 'Extra', quantity: 1, unitPriceUSD: 1000, ...item } as CustomQuotationItem]).costMatrix.gananciaUSD - base;
    close(gain({ exonerateITBIS: false, applyMargin: false }), 0, 'no exonerado al costo: sin pérdida', 0.02);
    close(gain({ exonerateITBIS: true, applyMargin: false }), 0, 'exonerado al costo: sin ganancia', 0.02);
    close(gain({ exonerateITBIS: false, applyMargin: true }), 400, 'no exonerado con margen ×1.4: +400', 0.02);
    close(gain({ exonerateITBIS: true, applyMargin: true }), 400, 'exonerado con margen ×1.4: +400', 0.02);
  }
  // 6. Sin paneles en modo matriz el precio por W de la propuesta es 0, no un $/W inventado.
  {
    const bessOnly = summary(specsFor({ panelCount: 0 }));
    assert.equal(bessOnly.salePricePerWattUSD, 0, 'sin potencia: sin precio por W');
    assert.equal(bessOnly.salePricePerKWpUSD, 0, 'sin potencia: sin precio por kWp');
    const directNoPanels = summary(specsFor({ panelCount: 0, pricingMode: 'direct_watt', pricePerWattUSD: 1.3 }));
    assert.equal(directNoPanels.salePricePerWattUSD, 1.3, 'Directo $/W sin potencia: el precio tecleado');
  }
  // 7. Formato compacto del PDF: dos líneas cortas (kWp y W).
  {
    const text = costMatrixPerCapacity(summary().costMatrix, 'sale');
    assert.match(text.perKWp, /^RD\$ [\d.,]+ \| \$[\d,]+\.\d{2} \/kWp$/);
    assert.match(text.perW, /^RD\$ [\d.,]+ \| \$\d+\.\d{2} \/W$/);
    assert.ok(text.perKWp.length <= 40 && text.perW.length <= 30, `caben en la columna del PDF: ${text.perKWp} / ${text.perW}`);
  }
});

await section('EquipmentReadersTexts', async () => {
  /*
   * Oleada 3 (ADR 0001): los lectores de textos, IA y asistente leen equipos solo con `shared/equipment`.
   * Cada caso se ejecuta con specs viejas (solo espejo), nuevas (solo grupos) y varios modelos.
   */
  const mirrorKeys = (specs: object) => LEGACY_MIRROR_FIELDS.filter((key) => key in specs);
  const panel = (id: string, brandModel: string, powerW: number, count: number): PanelItemSpec => ({ id, brandModel, powerW, count, unitPriceUSD: 100 });
  const inverter = (id: string, brandModel: string, powerKW: number, count: number): InverterItemSpec => ({ id, brandModel, powerKW, count, unitPriceUSD: 1000 });
  const battery = (id: string, brandModel: string, capacityKWh: number, count: number): BatteryItemSpec => ({ id, brandModel, capacityKWh, count, unitPriceUSD: 800 });
  const legacyProject = (): ProjectSimulation => {
    const project = structuredClone(BENCHMARK_PROJECT);
    project.specs = { ...BENCHMARK_LEGACY_SPECS }; // formato heredado: solo espejo, sin grupos
    Object.assign(project.specs, {
      panelBrandModel: 'JA Solar JAM72', panelPowerW: 580, panelCount: 20, inverterBrandModel: 'Deye SUN', inverterPowerKW: 10, inverterCount: 1,
      batteryBrandModel: 'Pylontech US5000', batteryCapacityKWh: 4.8, batteryCount: 2,
    });
    return project;
  };
  /** Specs nuevas: solo grupos, sin ningún campo del espejo. */
  const groupsProject = (panels: PanelItemSpec[], inverters: InverterItemSpec[], batteries: BatteryItemSpec[], hasBattery = true): ProjectSimulation => {
    const project = legacyProject();
    const specs = migrateLegacySpecs({ ...project.specs, hasBattery });
    const next = { ...specs, panels, inverters, batteries } as SystemSpecs;
    assert.deepEqual(mirrorKeys(next), [], 'la fixture nueva no trae espejo');
    return { ...project, specs: next };
  };
  const failures: string[] = [];
  const section = (name: string, run: () => void) => {
    try { run(); } catch (error) { failures.push(`${name}: ${(error as Error).message.split('\n').slice(0, 4).join(' | ')}`); }
  };
  const context = (project: ProjectSimulation) => buildDocumentTextContext(project, calculateProjectFinancialSummary(project), { currentDateStr: 'hoy' });
  // 1. Contexto de textos, specs viejas (caracterización): mismo resultado visible que antes.
  section('1. Contexto de textos, specs viejas (caracterización): mismo resultado visible que antes.', () => {
    const ctx = context(legacyProject());
    assert.equal(ctx.panelCount, 20);
    assert.equal(ctx.panelsSummaryText, '20 JA Solar JAM72 (580W)');
    assert.equal(ctx.panelModelText, 'JA Solar JAM72 (580W)');
    assert.equal(ctx.inverterCount, 1);
    assert.equal(ctx.invertersSummaryText, '1 Deye SUN (10 kW)');
    assert.equal(ctx.batteryCount, 2);
    assert.equal(ctx.batteriesSummaryText, '2 Pylontech US5000 (4.8 kWh)');
    assert.equal(ctx.hasBatteryStorage, true);
    assert.match(projectSummaryParagraph1Default(ctx), /instalación de \*\*20 JA Solar JAM72 \(580W\)\*\*/);
    assert.match(projectSummaryParagraph2Default(ctx, 'con todo.'), /\*\*1 Deye SUN \(10 kW\)\*\* y \*\*2 Pylontech US5000 \(4\.8 kWh\)\*\* con todo\./);
  });
  // 2. Specs nuevas (solo grupos): mismos nombres, cantidades y potencias.
  section('2. Specs nuevas (solo grupos): mismos nombres, cantidades y potencias.', () => {
    const ctx = context(groupsProject([panel('p', 'JA Solar JAM72', 580, 20)], [inverter('i', 'Deye SUN', 10, 1)], [battery('b', 'Pylontech US5000', 4.8, 2)]));
    assert.equal(ctx.panelCount, 20);
    assert.equal(ctx.panelsSummaryText, '20 JA Solar JAM72 (580W)');
    assert.equal(ctx.invertersSummaryText, '1 Deye SUN (10 kW)');
    assert.equal(ctx.batteriesSummaryText, '2 Pylontech US5000 (4.8 kWh)');
    assert.equal(ctx.batteryCapacityKWh, 9.6, 'capacidad nominal total del banco');
    assert.equal(ctx.hasBatteryStorage, true);
  });
  // 3. Varios modelos: modelo principal + «y N modelo(s) más» en frases; el conteo es el total.
  section('3. Varios modelos: modelo principal + «y N modelo(s) más» en frases; el conteo es el total.', () => {
    const two = context(groupsProject([panel('a', 'JA Solar JAM72', 580, 20), panel('b', 'Trina Vertex', 500, 4)], [inverter('i', 'Deye SUN', 10, 1)], [battery('b', 'Pylontech US5000', 4.8, 2)]));
    assert.equal(two.panelCount, 24);
    assert.equal(two.panelsSummaryText, '24 JA Solar JAM72 (580W) y 1 modelo más');
    assert.equal(two.panelModelText, two.panelsSummaryText, 'con varios modelos el texto sincronizable es el resumen completo');
    const three = context(groupsProject([panel('a', 'Trina Vertex', 500, 4), panel('b', 'JA Solar JAM72', 580, 20), panel('c', 'Longi Hi-MO', 550, 2)],
      [inverter('i', 'Deye SUN', 10, 1), inverter('j', 'Growatt MIN', 5, 1)], [battery('b', 'Pylontech US5000', 4.8, 2), battery('c', 'Dyness', 5, 1)]));
    assert.equal(three.panelCount, 26);
    assert.equal(three.panelsSummaryText, '26 JA Solar JAM72 (580W) y 2 modelos más', 'el principal es el de mayor potencia total');
    assert.equal(three.inverterCount, 2);
    assert.equal(three.invertersSummaryText, '2 Deye SUN (10 kW) y 1 modelo más');
    assert.equal(three.batteryCount, 3);
    assert.equal(three.batteriesSummaryText, '3 Pylontech US5000 (4.8 kWh) y 1 modelo más');
    assert.match(projectSummaryParagraph1Default(three), /\*\*26 JA Solar JAM72 \(580W\) y 2 modelos más\*\*/);
    // Dos grupos con el mismo modelo cuentan como uno.
    const same = context(groupsProject([panel('a', 'JA Solar JAM72', 580, 10), panel('b', 'JA Solar JAM72', 580, 10)], [inverter('i', 'Deye SUN', 10, 1)], []));
    assert.equal(same.panelsSummaryText, '20 JA Solar JAM72 (580W)');
    // Un párrafo personalizado se mantiene sincronizado con el resumen de varios modelos.
    const synced = syncProjectSummaryParagraph1('Se propone la instalación de **5 Módulos Viejo (400W)**, alcanzando una potencia DC instalada de **1 kWp**.', three);
    assert.match(synced, /\*\*26 JA Solar JAM72 \(580W\) y 2 modelos más\*\*/);
  });
  // 4. Nombres de reserva unificados y sin batería.
  section('4. Nombres de reserva unificados y sin batería.', () => {
    const ctx = context(groupsProject([panel('a', '', 580, 10)], [inverter('i', '', 10, 1)], [battery('b', '', 4.8, 1)]));
    assert.match(ctx.panelsSummaryText, new RegExp(`^10 ${EQUIPMENT_FALLBACK_NAME.panel} \\(580W\\)$`));
    assert.match(ctx.invertersSummaryText, new RegExp(`^1 ${EQUIPMENT_FALLBACK_NAME.inverter} \\(10 kW\\)$`));
    assert.match(ctx.batteriesSummaryText, new RegExp(`^1 ${EQUIPMENT_FALLBACK_NAME.battery} \\(4.8 kWh\\)$`));
    const none = context(groupsProject([panel('a', 'JA Solar JAM72', 580, 10)], [inverter('i', 'Deye SUN', 10, 1)], [], false));
    assert.equal(none.hasBatteryStorage, false);
    assert.equal(none.batteryCapacityKWh, 0);
  });
  // 5. Borrador de IA: arma los grupos sin escribir campos heredados a mano.
  section('5. Borrador de IA: arma los grupos sin escribir campos heredados a mano.', () => {
    const data = {
      monthlyConsumptionKWh: Array(12).fill(1000), averageMonthlyKWh: 1000, province: 'Santiago', distributor: 'EDENORTE', tariffCode: 'BTS1',
      panels: [{ id: 'p', brandModel: 'P', powerW: 600, count: 10, unitPriceUSD: 100 }], inverters: [{ id: 'i', brandModel: 'I', powerKW: 5, count: 1, unitPriceUSD: 900 }],
      batteries: [{ id: 'b', brandModel: 'B', capacityKWh: 10, count: 1, unitPriceUSD: 1500, dodPct: 80, efficiencyPct: 90 }],
    };
    const base = createAIProposalBase(BENCHMARK_PROJECT, { defaultBatteryDOD: 85 } as never, 'Santiago');
    assert.equal(base.specs.batteries![0].dodPct, 85, 'la base de IA trae grupos');
    // F2b: la base (fábrica única) ya no hereda «Incluir batería» del caso de referencia: el grupo está, oculto mientras esté apagada.
    assert.equal(base.specs.hasBattery, false);
    assert.equal(readEquipment({ ...base.specs, hasBattery: true }).batteries[0].dodPct, 85, 'el DOD por defecto vive en el grupo');
    const grounded = prepareProposalDraftProject(base, data as never, DEFAULT_RD_TARIFF_MATRIX as never, { isNew: true });
    assert.equal(grounded.specs.panels![0].count, 10);
    assert.equal(grounded.specs.batteries![0].dodPct, 80);
    // Borrador por selección única (sin grupos de catálogo): también termina en grupos.
    const selected = prepareProposalDraftProject(base, { ...data, panels: undefined, inverters: undefined, batteries: undefined, recommendedPanelCount: 12, selectedPanelWatts: 550,
      selectedPanelModel: 'Longi 550', selectedPanelUnitPriceUSD: 90, selectedInverterModel: 'Growatt 8K', selectedInverterPowerKW: 8, selectedInverterCount: 2, selectedInverterUnitPriceUSD: 1200,
      hasBattery: true, selectedBatteryModel: 'Dyness 10', selectedBatteryCapacityKWh: 10, selectedBatteryCount: 2, selectedBatteryUnitPriceUSD: 1400 } as never, DEFAULT_RD_TARIFF_MATRIX as never, { isNew: true });
    assert.deepEqual([selected.specs.panels![0].brandModel, selected.specs.panels![0].powerW, selected.specs.panels![0].count, selected.specs.panels![0].unitPriceUSD], ['Longi 550', 550, 12, 90]);
    assert.deepEqual([selected.specs.inverters![0].brandModel, selected.specs.inverters![0].powerKW, selected.specs.inverters![0].count], ['Growatt 8K', 8, 2]);
    assert.deepEqual([selected.specs.batteries![0].brandModel, selected.specs.batteries![0].capacityKWh, selected.specs.batteries![0].count, selected.specs.batteries![0].unitPriceUSD], ['Dyness 10', 10, 2, 1400]);
    // Un proyecto existente solo con grupos conserva su DOD de grupo principal.
    const existing = groupsProject([panel('a', 'JA Solar JAM72', 580, 20)], [inverter('i', 'Deye SUN', 10, 1)], [{ ...battery('b', 'Pylontech', 4.8, 2), dodPct: 70, efficiencyPct: 85 }]);
    const updated = prepareProposalDraftProject(existing, { ...data, panels: undefined, inverters: undefined, batteries: [{ id: 'x', brandModel: 'X', capacityKWh: 5, count: 1 }, { id: 'y', brandModel: 'Y', capacityKWh: 5, count: 1 }] } as never, DEFAULT_RD_TARIFF_MATRIX as never, { isNew: false });
    assert.equal(updated.specs.batteries![0].dodPct, 70);
    assert.equal(updated.specs.batteries![0].efficiencyPct, 85);
  });
  // 6. Asistente: validación, etiquetas y guardia de edición escalar con grupos y sin espejo.
  section('6. Asistente: validación, etiquetas y guardia de edición escalar con grupos y sin espejo.', () => {
    assert.ok(ASSISTANT_EDITABLE_FIELDS.specs.includes('panels'));
    const edits = validateAssistantEdits([{ section: 'specs', field: 'panels', value: [{ id: 'cat-1', count: 3, unitPriceUSD: 100 }] }], 'project');
    assert.equal(edits[0].field, 'panels');
    for (const field of ['panels', 'inverters', 'batteries']) assert.notEqual(assistantFieldLabel(field), field, `${field} tiene etiqueta`);
    const store = useSimulationStore;
    const single = { ...groupsProject([panel('a', 'JA Solar JAM72', 580, 20)], [inverter('i', 'Deye SUN', 10, 1)], []), id: 'assist-single', syncStatus: 'local_only' as const };
    const multi = { ...groupsProject([panel('a', 'JA Solar JAM72', 580, 20), panel('b', 'Trina Vertex', 500, 4)], [inverter('i', 'Deye SUN', 10, 1)], []), id: 'assist-multi', syncStatus: 'local_only' as const };
    store.setState({ appAssistantEnabled: true, workspaceScope: 'local', projects: [single, multi], activeProjectId: single.id, activeView: 'simulator', deletedEquipmentIds: [], sessionGeneration: 0,
      syncSettings: { ...store.getState().syncSettings, currentUser: null, authToken: null, autoSyncEnabled: false } });
    const propose = (id: string, field: string, value: unknown) => executeAssistantTool({ name: 'propose_project_update', args: { id, title: 't', edits: [{ section: 'specs', field, value }] } }, assistantOwner());
    assert.doesNotThrow(() => propose(single.id, 'batteryLifespanYears', 12), 'un parámetro de sistema nunca se bloquea por tener grupos');
    assert.doesNotThrow(() => propose(single.id, 'panelCount', 30), 'un solo modelo: la edición escalar llega al grupo');
    store.setState({ activeProjectId: multi.id });
    assert.throws(() => propose(multi.id, 'panelCount', 30), /grupos de equipos/, 'varios modelos: la edición escalar se rechaza');
    assert.doesNotThrow(() => propose(multi.id, 'batteryLifespanYears', 12));
    const read = executeAssistantTool({ name: 'get_project', args: { id: multi.id } }, assistantOwner());
    assert.equal((read.data as { equipment: { panels: unknown[] } }).equipment.panels.length, 2, 'el asistente lee los equipos normalizados');
  });
  // 7. Historial de enlaces: kWp desde los grupos si el registro no lo trae.
  section('7. Historial de enlaces: kWp desde los grupos si el registro no lo trae.', () => {
    localStorage.clear();
    const store = useSimulationStore;
    store.setState({ syncSettings: { ...store.getState().syncSettings, serverUrl: 'https://qa.example.invalid', authToken: 'synthetic-share-test',
      currentUser: { id: 'u', email: 'qa@example.invalid', name: 'Synthetic', role: 'ADMIN', organizationId: 'org' } }, sessionGeneration: 0 });
    const record = (projectId: string): SharedProposalRecord => ({ id: `r-${projectId}`, projectId, projectCode: projectId, quoteNumber: 'C-1', clientName: 'Cliente', systemKWp: 0, shareUrl: 'https://x.invalid/p/1',
      createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 86400000).toISOString(), validityDays: 7, workerUrl: 'https://x.invalid', serverUrl: 'https://qa.example.invalid', organizationId: 'org' });
    const scoped = (project: ProjectSimulation, id: string) => ({ ...project, id, organizationId: 'org', syncServerUrl: 'https://qa.example.invalid' });
    const newSpecs = scoped(groupsProject([panel('a', 'A', 600, 10), panel('b', 'B', 500, 4)], [inverter('i', 'I', 10, 1)], []), 'new');
    const oldSpecs = scoped(legacyProject(), 'old');
    store.setState({ projects: [newSpecs, oldSpecs] });
    const { updatedRecords } = ShareProposalService.reconcileWithLocalProjects([record('new'), record('old')]);
    assert.equal(updatedRecords.find((r) => r.projectId === 'new')!.systemKWp, 8, 'grupos sin espejo: 10×600 + 4×500 W');
    assert.equal(updatedRecords.find((r) => r.projectId === 'old')!.systemKWp, 11.6, 'espejo antiguo: 20×580 W');
  });
  assert.deepEqual(failures, [], `Secciones con fallos:\n${failures.join('\n')}`);
});

await section('EquipmentDraftsAndReaders', async () => {
  /**
   * Oleada 2: los borradores de IA terminan solo en grupos (sin espejo) y los lectores visibles (portada del PDF y
   * pestaña de energía) muestran la potencia y las cantidades de los grupos, no de campos sueltos.
   */
  const mirror = (specs: object) => [...LEGACY_MIRROR_FIELDS, 'selectedSupplierInfo'].filter((key) => key in specs);
  const tariff = DEFAULT_RD_TARIFF_MATRIX as never;
  const data = {
    monthlyConsumptionKWh: Array(12).fill(1000), averageMonthlyKWh: 1000, province: 'Santiago', distributor: 'EDENORTE', tariffCode: 'BTS1',
    panels: [{ id: 'p1', brandModel: 'Panel A', powerW: 600, count: 10, unitPriceUSD: 100 }, { id: 'p2', brandModel: 'Panel B', powerW: 500, count: 4, unitPriceUSD: 90 }],
    inverters: [{ id: 'i', brandModel: 'I', powerKW: 5, count: 1, unitPriceUSD: 900 }],
    batteries: [{ id: 'b', brandModel: 'B', capacityKWh: 10, count: 1, unitPriceUSD: 1500, dodPct: 80, efficiencyPct: 90 }],
  };
  // 1. Borradores de IA: base, grupos de catálogo y selección única terminan sin espejo.
  const base = createAIProposalBase(BENCHMARK_PROJECT, { defaultBatteryDOD: 85 } as never, 'Santiago');
  assert.deepEqual(mirror(base.specs), [], 'la base de IA no trae espejo');
  const drafts: Record<string, ProjectSimulation> = {
    grupos: prepareProposalDraftProject(base, data as never, tariff, { isNew: true }),
    existente: prepareProposalDraftProject(base, data as never, tariff, { isNew: false }),
    seleccionUnica: prepareProposalDraftProject(base, { ...data, panels: undefined, inverters: undefined, batteries: undefined, recommendedPanelCount: 12, selectedPanelWatts: 550,
      selectedPanelModel: 'Longi 550', selectedPanelUnitPriceUSD: 90, selectedInverterModel: 'Growatt 8K', selectedInverterPowerKW: 8, selectedInverterCount: 2, selectedInverterUnitPriceUSD: 1200,
      hasBattery: true, selectedBatteryModel: 'Dyness 10', selectedBatteryCapacityKWh: 10, selectedBatteryCount: 2, selectedBatteryUnitPriceUSD: 1400 } as never, tariff, { isNew: true }),
  };
  for (const [name, draft] of Object.entries(drafts)) {
    assert.deepEqual(mirror(draft.specs), [], `${name}: el borrador no escribe el espejo`);
    assert.ok(draft.specs.panels?.length && draft.specs.inverters?.length, `${name}: trae grupos`);
  }
  assert.equal(equipmentTotals(readEquipment(drafts.grupos.specs)).panelCount, 14);
  assert.equal(equipmentTotals(readEquipment(drafts.seleccionUnica.specs)).panelCount, 12);
  // 1b. Selección escalar solo con el modelo: conserva cantidad, potencia y capacidad del grupo existente.
  {
    const model = prepareProposalDraftProject(BENCHMARK_PROJECT, { ...data, panels: undefined, inverters: undefined, batteries: undefined, selectedInverterModel: 'Otro inversor', selectedBatteryModel: 'Otra batería' } as never, tariff, { isNew: false });
    assert.equal(model.specs.inverters![0].brandModel, 'Otro inversor');
    assert.equal(model.specs.inverters![0].count, BENCHMARK_PROJECT.specs.inverters![0].count, 'la cantidad de inversores no se reinicia');
    assert.equal(model.specs.batteries![0].count, BENCHMARK_PROJECT.specs.batteries![0].count);
    assert.equal(model.specs.batteries![0].capacityKWh, BENCHMARK_PROJECT.specs.batteries![0].capacityKWh);
    assert.deepEqual(mirror(model.specs), []);
  }
  // 1c. El proveedor elegido en el borrador llega al grupo principal (y no queda a nivel de specs).
  {
    const supplier = { supplierName: 'Dist QA', priceUSD: 95, supplierPriceId: 'sp-q' };
    const withSupplier = prepareProposalDraftProject(BENCHMARK_PROJECT, { ...data, panels: undefined, inverters: undefined, batteries: undefined, selectedPanelModel: 'Panel Q', selectedSupplierInfo: { panel: supplier } } as never, tariff, { isNew: false });
    assert.deepEqual(withSupplier.specs.panels![0].selectedSupplierInfo, supplier);
    assert.deepEqual(mirror(withSupplier.specs), []);
  }
  // 2. Portada del PDF y pestaña de energía: kWp y cantidades salen de los grupos.
  const theme = { id: 'test', name: 'Test', primary: '#123456', secondary: '#345678', accent: '#123456', accentDark: '#123456', accentLightBg: '#fff', accentBorder: '#123456', barColor: '#123456' };
  const project = drafts.grupos;
  const summary = calculateProjectFinancialSummary(project);
  assert.equal(summary.systemCapacityKWp, 8, '10×600 + 4×500 W');
  const cover = renderToStaticMarkup(React.createElement(PDFCoverPage, { project, summary, activeTheme: theme as never, currentDateStr: '7 octubre 2026' }));
  assert.match(cover, /10 × 600W \+ 4 × 500W/, 'la portada describe la configuración real');
  assert.doesNotMatch(cover.replace(/data:[^"]*/g, ''), /undefined|NaN/);
  const energy = renderToStaticMarkup(React.createElement(EnergyAnalysisTab, { project, summary, updateMonthlyConsumption: () => {} }));
  assert.match(energy, /10 × 600W \+ 4 × 500W/);
  assert.match(energy, />8</, 'kWp del resumen');
  assert.doesNotMatch(energy.replace(/data:[^"]*/g, ''), /undefined|NaN/);
});

finish();
