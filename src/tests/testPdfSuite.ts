// Suite consolidada «PDF». Cada sección es una suite original (su nombre) con todas sus comprobaciones; el kit
// restaura store, fetch y localStorage entre secciones.
import { isolateStore, section, suite } from './support/testKitB';
import assert from 'node:assert/strict';
import { PDFDocument } from 'pdf-lib';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { normalizeDocumentLayout, resolveSectionVisibility, sectionVisibilityPatch, showHeadersFooters, withSectionVisible } from '../../shared/documentLayout';
import { flushPendingDesignEdits, registerPendingDesignEdit } from '../components/pdf/controls/pendingDesignEdits';
import { DocumentEditorProvider } from '../components/pdf/editor/DocumentEditorContext';
import { isEditorChrome, stripEditorChrome } from '../components/pdf/export/editorChrome';
import { ProposalPdfCancelledError, exportProposalPdf, renderProposalPdfBytes } from '../components/pdf/export/exportProposalPdf';
import { proposalPdfFileName } from '../domain/proposalPdfFileName';
import { collectAttachmentBuffers } from '../components/pdf/export/proposalAttachmentCollection';
import { PDFCoverPage } from '../components/pdf/pages/PDFCoverPage';
import { PDFHeaderBanner } from '../components/pdf/PDFHeaderBanner';
import { DEFAULT_DOCUMENT_CUSTOMIZATION } from '../constants/defaultDocumentCustomization';
import { PDFSectionId, DEFAULT_PDF_SECTION_ORDER } from '../constants/pdfSections';
import { PDF_COLOR_THEMES } from '../constants/pdfThemes';
import { buildProjectFromDraft } from '../domain/proposalDraft';
import { hydrateSimulationStore } from '../store/persistence/hydrateSimulationStore';
import { serializeSimulationStore } from '../store/persistence/serializeSimulationStore';
import { changeWorkspace } from '../store/sync/organizationWorkspace';
import { useSimulationStore } from '../store/useSimulationStore';
import { AttachedPDFDocument, DocumentCustomization } from '../types';
import type { ExtractedInvoiceData } from '../types/aiInvoice';
import { DEFAULT_LOCAL_COMPANY } from '../types/companyProfile';
import { companyDocumentCustomization, reusableDocumentTemplate } from '../utils/companyDocumentTemplate';
import { documentLogo, webHeaderLogo } from '../utils/documentLogo';
import { buildPdfLayout, normalizeSectionOrder } from '../utils/pdfLayout';

const done = suite('PDF');
isolateStore(useSimulationStore);

await section('PDFIssuerTemplate', async () => {
  const store = () => useSimulationStore.getState();
  const issuerA = { ...DEFAULT_LOCAL_COMPANY, id: 'issuer-a', name: 'Empresa A', address: 'Perfil A' };
  const issuerB = { ...DEFAULT_LOCAL_COMPANY, id: 'issuer-b', name: 'Empresa B', address: 'Perfil B' };
  useSimulationStore.setState({ companies: [issuerA, issuerB], activeCompanyId: issuerA.id, projects: [], activeProjectId: '', documentTemplatesByCompany: {} });
  store().createNewProject('Cliente original');
  store().updateDocumentCustomization({ companyName: 'Empresa A S.R.L.', companyFooterText: 'Dirección completa A | contacto A', companyPhone: '+1 809 123 4567', companyWebsite: 'empresa-a.example', companyInstagram: 'empresa_a', companySlogan: 'El lema exclusivo A', aboutUsIntroText: 'Presentación de A', coverLogoBase64: 'data:image/png;base64,YQ==', headerLogoBase64: 'data:image/png;base64,Yg==', webHeaderLogoBase64: 'data:image/png;base64,d2Vi', contactName: 'Contacto privado', clientEmail: 'privado@example.test', quoteDate: '2020-01-01' });
  const original = structuredClone(store().getActiveProject());
  // The edited document's issuer wins even if another company is selected.
  store().setActiveCompany(issuerB.id);
  store().saveCurrentProjectAsDefaultDocumentTemplate();
  assert.equal(store().documentTemplatesByCompany[issuerA.id].companyFooterText, original.customization?.companyFooterText);
  assert.equal(store().documentTemplatesByCompany[issuerA.id].clientEmail, undefined);
  assert.equal(store().documentTemplatesByCompany[issuerA.id].quoteDate, undefined);
  await new Promise(resolve => setTimeout(resolve, 5));
  store().createNewProject('Cliente B');
  assert.equal(store().getActiveProject().customization?.companyFooterText, 'Perfil B');
  assert.equal(store().getActiveProject().customization?.coverLogoBase64, '');
  assert.notEqual(store().getActiveProject().customization?.companySlogan, 'El lema exclusivo A');
  assert.notEqual(store().getActiveProject().customization?.aboutUsIntroText, 'Presentación de A');
  store().setActiveCompany(issuerA.id);
  await new Promise(resolve => setTimeout(resolve, 5));
  store().createNewProject('Cliente nuevo');
  const next = store().getActiveProject();
  for (const key of ['companyName', 'companyFooterText', 'companyPhone', 'companyWebsite', 'companyInstagram', 'coverLogoBase64', 'headerLogoBase64', 'webHeaderLogoBase64'] as const) {
    assert.equal(next.customization?.[key], original.customization?.[key], key);
  }
  assert.notEqual(next.customization?.contactName, 'Contacto privado');
  assert.equal(next.customization?.quoteDate, undefined);
  assert.equal(serializeSimulationStore(store()).documentTemplatesByCompany[issuerA.id].coverLogoBase64, original.customization?.coverLogoBase64);
  const restored = { ...store(), ...JSON.parse(JSON.stringify(serializeSimulationStore(store()))) };
  hydrateSimulationStore(restored);
  assert.equal(restored.documentTemplatesByCompany[issuerA.id].companyFooterText, original.customization?.companyFooterText);
  await new Promise(resolve => setTimeout(resolve, 5));
  const aiDraft: ExtractedInvoiceData = { clientName: 'Cliente IA', monthlyConsumptionKWh: Array(12).fill(1000), distributor: 'EDEESTE', tariffCode: 'BTD', annualConsumptionKWh: 12000, averageMonthlyKWh: 1000, confidenceScore: 1 };
  const aiBuilt = buildProjectFromDraft(store(), aiDraft, true);
  assert.ok('project' in aiBuilt);
  assert.equal('project' in aiBuilt && aiBuilt.project.customization?.companyFooterText, original.customization?.companyFooterText);
  assert.equal('project' in aiBuilt && aiBuilt.project.customization?.coverLogoBase64, original.customization?.coverLogoBase64);
  // Render the actual cover with different company names: the selected image stays identical.
  for (const name of ['ELECTSUN', 'Electsun Dominicana S.R.L.', 'Otra empresa']) {
    const customization = { ...next.customization, companyName: name };
    assert.equal(documentLogo(customization, 'cover'), original.customization?.coverLogoBase64);
    const html = renderToStaticMarkup(React.createElement(PDFCoverPage, { project: { ...next, customization }, summary: store().getFinancialSummary(), activeTheme: { id: 'test', name: 'Test', primary: '#123456', secondary: '#345678', accent: '#123456', accentDark: '#123456', accentLightBg: '#fff', accentBorder: '#123456', barColor: '#123456' }, currentDateStr: '7 octubre 2026' }));
    assert.ok(html.includes('src="data:image/png;base64,YQ=="'));
  }
  const theme = { id: 'test', name: 'Test', primary: '#123456', secondary: '#345678', accent: '#123456', accentDark: '#123456', accentLightBg: '#fff', accentBorder: '#123456', barColor: '#123456' };
  for (const name of ['Electsun', 'Otra empresa S.R.L.']) {
    const headerProject = { ...next, customization: { ...next.customization, companyName: name } };
    const header = renderToStaticMarkup(React.createElement(DocumentEditorProvider, { project: headerProject, summary: store().getFinancialSummary(), currentDateStr: '7 octubre', children: React.createElement(PDFHeaderBanner, { activeTheme: theme, projectId: next.id, clientName: next.client.name, systemCapacityKWp: 10, location: 'QA', currentDateStr: '7 octubre', pageTitle: 'QA', customization: headerProject.customization }) }));
    assert.ok(header.includes('src="data:image/png;base64,Yg=="'));
  }
  const legacy = companyDocumentCustomization(issuerA, { quoteDate: '1990-01-01', clientEmail: 'old-client@example.test', attachedPdfs: [{ id: 'private', fileName: 'private.pdf', fileSize: 100, pageCount: 1, title: 'Private', uploadedAt: '', enabled: true, addToTableOfContents: true }], extraTocItems: [{ id: 'private', title: 'Private' }] }, {});
  assert.equal(legacy.quoteDate, undefined);
  assert.equal(legacy.clientEmail, '');
  assert.equal(legacy.attachedPdfs, undefined);
  assert.equal(legacy.extraTocItems, undefined);
  assert.equal(documentLogo({ coverLogoBase64: '', headerLogoBase64: '' }, 'cover'), undefined);
  assert.equal(documentLogo({ companyName: 'Empresa', headerLogoBase64: 'header' }, 'cover'), 'header');
  assert.equal(documentLogo({ companyName: 'Otro' }, 'cover'), documentLogo({ companyName: 'Electsun' }, 'cover'));
  const scoped = { ...store(), workspaceScope: 'local', organizationWorkspaces: {} };
  const switched = changeWorkspace(scoped, { ...scoped.syncSettings, authToken: 'synthetic', currentUser: { id: 'test-user', name: 'Test', email: 'test@example.test', role: 'ADMIN', organizationId: 'other-org' } });
  assert.deepEqual(switched.documentTemplatesByCompany, {});
  const returned = changeWorkspace({ ...scoped, ...switched }, { ...scoped.syncSettings, authToken: null, currentUser: null });
  assert.equal(returned.documentTemplatesByCompany?.[issuerA.id].companyFooterText, original.customization?.companyFooterText);
  // Old archives without the new field must never carry a prior tenant's templates.
  const oldWorkspace = { ...switched, documentTemplatesByCompany: undefined };
  const oldArchiveState = { ...scoped, organizationWorkspaces: { [switched.workspaceScope!]: oldWorkspace } };
  const oldArchive = changeWorkspace(oldArchiveState as typeof scoped, { ...scoped.syncSettings, authToken: 'synthetic', currentUser: { id: 'test-user', name: 'Test', email: 'test@example.test', role: 'ADMIN', organizationId: 'other-org' } });
  assert.deepEqual(oldArchive.documentTemplatesByCompany, {});
  store().resetDefaultDocumentCustomization();
  assert.equal(store().documentTemplatesByCompany[issuerA.id], undefined);
  assert.deepEqual(store().projects.find(project => project.id === original.id)?.customization, original.customization);
  const beforeAmbiguousSave = store().documentTemplatesByCompany;
  useSimulationStore.setState({ projects: store().projects.map(project => project.id === store().activeProjectId ? { ...project, companyProfileId: undefined } : project) });
  store().updateDefaultDocumentCustomization({ companyFooterText: 'Must not persist' });
  assert.equal(store().documentTemplatesByCompany, beforeAmbiguousSave);
  assert.ok(store().saveFeedbackMessage?.includes('Selecciona'));
  store().saveCurrentProjectAsDefaultDocumentTemplate();
  assert.equal(store().documentTemplatesByCompany, beforeAmbiguousSave);
  store().resetDefaultDocumentCustomization();
  assert.equal(store().documentTemplatesByCompany, beforeAmbiguousSave);
  const independentLogos={headerLogoBase64:'pdf-white',coverLogoBase64:'cover-color',webHeaderLogoBase64:'web-color'};
  assert.equal(documentLogo(independentLogos,'header'),'pdf-white');
  assert.equal(webHeaderLogo(independentLogos),'web-color');
  assert.equal(webHeaderLogo({...independentLogos,headerLogoBase64:'different-white'}),'web-color');
  assert.equal(webHeaderLogo({headerLogoBase64:'pdf-white',coverLogoBase64:'cover-color'}),'cover-color');
  assert.notEqual(webHeaderLogo({headerLogoBase64:'pdf-white'}),'pdf-white');
  assert.equal(webHeaderLogo({ headerLogoBase64: 'pdf-white', coverLogoBase64: '', webHeaderLogoBase64: '' }), undefined);
  assert.equal(webHeaderLogo({ headerLogoBase64: 'pdf-white', coverLogoBase64: '' }), undefined);
  assert.equal(restored.documentTemplatesByCompany[issuerA.id].webHeaderLogoBase64, 'data:image/png;base64,d2Vi');
});

await section('PDFLayoutPersistence', async () => {
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const store = () => useSimulationStore.getState();
  // Pure rules: everything visible except the confidential cost matrix; only differences are stored.
  const defaults = resolveSectionVisibility(undefined);
  assert.equal(Object.keys(defaults).length, 12);
  assert.equal(defaults.costMatrix, false);
  assert.ok(Object.entries(defaults).every(([id, visible]) => id === 'costMatrix' || visible));
  let layout = withSectionVisible(undefined, 'aboutUs', false);
  assert.deepEqual(layout, { hiddenSections: ['aboutUs'] });
  layout = withSectionVisible(layout, 'costMatrix', true);
  assert.deepEqual(layout, { hiddenSections: ['aboutUs'], visibleSections: ['costMatrix'] });
  assert.deepEqual(resolveSectionVisibility(layout), { ...defaults, aboutUs: false, costMatrix: true });
  layout = withSectionVisible(withSectionVisible(layout, 'aboutUs', true), 'costMatrix', false);
  assert.deepEqual(layout, {}, 'Volver al valor por defecto no deja rastro');
  assert.deepEqual(normalizeDocumentLayout({ hiddenSections: ['aboutUs', 'inexistente', 'aboutUs'], visibleSections: 'x', themeId: 7, showHeadersFooters: 'si' }), { hiddenSections: ['aboutUs'] });
  assert.equal(showHeadersFooters(undefined), true);
  assert.equal(showHeadersFooters({ showHeadersFooters: false }), false);
  // Persisted in the proposal, undoable, read-only in the trash.
  useSimulationStore.setState({ companies: [DEFAULT_LOCAL_COMPANY], activeCompanyId: DEFAULT_LOCAL_COMPANY.id, projects: [], activeProjectId: '', documentTemplatesByCompany: {} });
  store().createNewProject('Cliente Diseño');
  const id = store().activeProjectId;
  assert.equal(store().getActiveProject().customization?.layout, undefined, 'Una propuesta nueva no guarda diseño');
  store().setActiveProject(id, 'simulator');
  await wait(700);
  const theme = PDF_COLOR_THEMES[2];
  store().setDocumentLayout({ ...withSectionVisible(undefined, 'techIntro', false), themeId: theme.id, showHeadersFooters: false });
  assert.deepEqual(store().getActiveProject().customization?.layout, { hiddenSections: ['techIntro'], themeId: theme.id, showHeadersFooters: false });
  store().setDocumentLayout({ themeId: PDF_COLOR_THEMES[1].id });
  assert.deepEqual(store().getActiveProject().customization?.layout?.hiddenSections, ['techIntro'], 'Un parche conserva el resto del diseño');
  await wait(700);
  store().undo();
  assert.equal(store().getActiveProject().customization?.layout, undefined, 'Deshacer revierte el diseño');
  store().redo();
  assert.deepEqual(store().getActiveProject().customization?.layout?.hiddenSections, ['techIntro']);
  // Restoring the last override really clears it (the patch carries explicit lists).
  store().setDocumentLayout(sectionVisibilityPatch(store().getActiveProject().customization?.layout, 'techIntro', true));
  assert.equal(store().getActiveProject().customization?.layout?.hiddenSections, undefined, 'Volver a mostrar la última sección oculta limpia la lista');
  store().setDocumentLayout(sectionVisibilityPatch(store().getActiveProject().customization?.layout, 'costMatrix', true));
  assert.deepEqual(store().getActiveProject().customization?.layout?.visibleSections, ['costMatrix']);
  store().setDocumentLayout(sectionVisibilityPatch(store().getActiveProject().customization?.layout, 'costMatrix', false));
  assert.equal(store().getActiveProject().customization?.layout?.visibleSections, undefined, 'Ocultar de nuevo la matriz confidencial la quita del PDF');
  store().setDocumentLayout(sectionVisibilityPatch(store().getActiveProject().customization?.layout, 'techIntro', false));
  // Readers cannot change the saved layout or texts.
  const syncSettings = store().syncSettings;
  useSimulationStore.setState({ syncSettings: { ...syncSettings, currentUser: { id: 'r', name: 'Lector', email: 'r@test.invalid', role: 'LECTOR', organizationId: 'o' } } });
  const beforeReader = structuredClone(store().getActiveProject().customization);
  store().setDocumentLayout({ themeId: 'lector', showHeadersFooters: true });
  store().setDocumentTexts({ 'quotation.warranty.panel': 'No debe guardarse' });
  assert.deepEqual(store().getActiveProject().customization, beforeReader, 'Un lector no modifica diseño ni textos');
  useSimulationStore.setState({ syncSettings });
  // Survives serialization / hydration (a reopened proposal keeps its sections, theme and header/footer).
  const restored = { ...store(), ...JSON.parse(JSON.stringify(serializeSimulationStore(store()))) };
  hydrateSimulationStore(restored);
  const saved = restored.projects.find((project: { id: string }) => project.id === id)?.customization?.layout;
  assert.deepEqual(saved?.hiddenSections, ['techIntro']);
  assert.equal(saved?.showHeadersFooters, false);
  // Trash: read-only.
  const before = structuredClone(store().projects.find((project) => project.id === id)!.customization?.layout);
  store().moveToTrash(id);
  useSimulationStore.setState({ activeProjectId: id });
  store().setDocumentLayout({ themeId: 'otro', showHeadersFooters: true });
  assert.deepEqual(store().projects.find((project) => project.id === id)!.customization?.layout, before);
  // Pending dock edits are flushed before exporting or printing, and unregistered ones are not.
  {
    let flushed = 0;
    const unregister = registerPendingDesignEdit(() => { flushed++; });
    flushPendingDesignEdits();
    assert.equal(flushed, 1);
    unregister();
    flushPendingDesignEdits();
    assert.equal(flushed, 1);
  }
});

// Orden de secciones del PDF y de los anexos: normalización, numeración de páginas, índice, anexos en el pie y en el
// índice, y persistencia del orden en la personalización del proyecto.
await section('PDFSectionReordering', async () => {
  const visible: Record<PDFSectionId, boolean> = {
    cover: true, tableOfContents: true, executiveSummary: true, aboutUs: true, benefits: true, techIntro: true,
    projectDescription: true, energy: true, quotation: true, roi: true, cashFlow: true, costMatrix: false,
  };
  const pages = (order: PDFSectionId[], keys: PDFSectionId[]) => {
    const layout = buildPdfLayout(order, visible);
    return [layout.activePagesCount, ...keys.map((key) => layout.pageNumbers[key])];
  };
  // Normalización: sin orden, el de fábrica; los ids inválidos salen y los que faltan se añaden en orden.
  const fallback = normalizeSectionOrder(undefined);
  assert.ok(fallback.length === 12 && fallback[0] === 'cover');
  const partial = normalizeSectionOrder(['quotation', 'cover', 'invalid_section' as any]);
  assert.deepEqual([partial[0], partial[1], partial.includes('invalid_section' as any), partial.length], ['quotation', 'cover', false, 12]);
  // Numeración: 11 páginas activas; mover la cotización y el ROI tras el índice desplaza el resto en orden.
  assert.deepEqual(pages(DEFAULT_PDF_SECTION_ORDER, ['cover', 'tableOfContents', 'executiveSummary', 'energy', 'quotation']), [11, 1, 2, 3, 8, 9]);
  const custom: PDFSectionId[] = ['cover', 'tableOfContents', 'quotation', 'roi', 'executiveSummary', 'energy', 'aboutUs', 'benefits', 'techIntro', 'projectDescription', 'cashFlow', 'costMatrix'];
  assert.deepEqual(pages(custom, ['cover', 'tableOfContents', 'quotation', 'roi', 'executiveSummary', 'energy', 'aboutUs']), [11, 1, 2, 3, 4, 5, 6, 7]);
  // El índice sigue el orden elegido.
  const toc = buildPdfLayout(custom, visible).tocItems;
  assert.equal(toc.length, 9);
  assert.deepEqual(toc.slice(0, 4).map((item) => [item.title, item.targetPage]), [
    ['Presupuesto y Cotización de Sistema', 3], ['Cálculo de Retorno de Inversión', 4], ['Cuadro Resumen de Inversión y Retorno', 5], ['Análisis de Energía y Balance', 6],
  ]);
  // Los anexos van tras las páginas internas; solo los marcados entran en el índice, y el pie («N de M») los cuenta.
  const annexLayout = buildPdfLayout(DEFAULT_PDF_SECTION_ORDER, visible, [{ id: 'x1', title: '  Planos  ', pageCount: 3 }, { id: 'x2', title: '   ' }], [
    { id: 'a1', fileName: 'ficha.pdf', fileSize: 1, pageCount: 2, title: 'Ficha panel', uploadedAt: '', enabled: true, addToTableOfContents: true },
    { id: 'a2', fileName: 'oculta.pdf', fileSize: 1, pageCount: 5, title: 'Oculta', uploadedAt: '', enabled: true, addToTableOfContents: false },
  ]);
  const [extra, sheet] = annexLayout.tocItems.slice(-2);
  assert.ok(extra.title === 'Planos' && extra.targetPage === 12, 'la entrada extra empieza tras las 11 páginas internas');
  assert.ok(sheet.subtitle === 'Ficha Técnica / Anexo Oficial (ficha.pdf)' && sheet.targetPage === 15, 'el adjunto empieza tras las 3 páginas de la entrada');
  assert.equal(annexLayout.activePagesCount, 11, 'las páginas internas no cuentan los anexos');
  assert.equal(annexLayout.footerTotalPages, 16, 'el pie sí');
  assert.equal(buildPdfLayout(DEFAULT_PDF_SECTION_ORDER, visible).footerTotalPages, 11);
  // Reordenar los PDF adjuntos conserva cada miniatura con su documento, y el orden se guarda en el proyecto.
  const attachment = (id: string, fileName: string, title: string, pageCount: number, fileSize: number, addToTableOfContents: boolean, n: number): AttachedPDFDocument => ({
    id, fileName, title, pageCount, fileSize, uploadedAt: new Date().toISOString(), enabled: true, addToTableOfContents, thumbnailDataUrl: `data:image/jpeg;base64,sample${n}`,
  });
  const initial = [
    attachment('att-1', 'Datasheet_Panel_CanadianSolar.pdf', 'Ficha Técnica Panel TOPCon 620W', 2, 512000, true, 1),
    attachment('att-2', 'Manual_Inversor_Luxpower.pdf', 'Manual Inversor Híbrido 12kW', 4, 1048576, true, 2),
    attachment('att-3', 'Certificado_Garantia_Baterias.pdf', 'Certificado de Garantía LiFePO4', 1, 256000, false, 3),
  ];
  const reordered = [initial[1], initial[2], initial[0]];
  assert.deepEqual(reordered.map((a) => a.id), ['att-2', 'att-3', 'att-1']);
  assert.equal(reordered[0].thumbnailDataUrl, 'data:image/jpeg;base64,sample2');
  const store = useSimulationStore.getState();
  store.createNewProject({ name: 'Cliente Test Reordenamiento', province: 'Santiago', distributor: 'EDENORTE' });
  store.updateDocumentCustomization({ sectionOrder: custom, attachedPdfs: reordered });
  const saved = store.getActiveProject().customization;
  assert.ok(saved?.sectionOrder !== undefined);
  assert.deepEqual([saved.sectionOrder.length, saved.sectionOrder[0], saved.sectionOrder[2], saved.attachedPdfs?.length, saved.attachedPdfs?.[0].id], [12, 'cover', 'quotation', 3, 'att-2']);
});

// Plantilla permanente del documento: editarla, heredarla al crear proyectos, guardar el proyecto activo como plantilla
// y restablecerla.
await section('PermanentPDFTemplate', async () => {
  const store = useSimulationStore.getState();
  const defaults = () => useSimulationStore.getState().defaultDocumentCustomization;
  assert.ok(store.defaultDocumentCustomization, 'el estado inicial trae defaultDocumentCustomization');
  const slogan = 'Energía Solar de Alta Gama 2026', warranty = '30 Años de Rendimiento Garantizado';
  store.updateDefaultDocumentCustomization({ companySlogan: slogan, panelWarrantyText: warranty });
  assert.deepEqual([defaults().companySlogan, defaults().panelWarrantyText], [slogan, warranty]);
  // Un proyecto nuevo hereda la plantilla.
  store.createNewProject({ name: 'Empresa Test Plantilla Permanente', province: 'Santiago', distributor: 'EDENORTE', tariffCode: 'BTD' });
  const first = useSimulationStore.getState().getActiveProject().customization;
  assert.ok(first, 'el proyecto activo tiene personalización');
  assert.deepEqual([first.companySlogan, first.panelWarrantyText], [slogan, warranty]);
  // Guardar el proyecto activo como plantilla, y el siguiente proyecto la hereda.
  const aboutUs = 'Somos pioneros en energía fotovoltaica e híbrida BESS en el Caribe.';
  store.updateDocumentCustomization({ aboutUsIntroText: aboutUs, inverterWarrantyText: '12 Años de Garantía de Fábrica' });
  store.saveCurrentProjectAsDefaultDocumentTemplate();
  assert.deepEqual([defaults().aboutUsIntroText, defaults().inverterWarrantyText], [aboutUs, '12 Años de Garantía de Fábrica']);
  store.createNewProject({ name: 'Segundo Cliente Nuevo', province: 'La Altagracia (Punta Cana / Higüey)', distributor: 'CEPM', tariffCode: 'MTD1' });
  assert.equal(useSimulationStore.getState().getActiveProject().customization?.aboutUsIntroText, aboutUs);
  store.resetDefaultDocumentCustomization();
  assert.equal(defaults().companySlogan, DEFAULT_DOCUMENT_CUSTOMIZATION.companySlogan);
});

await section('TemplateAnnexIsolation', async () => {
  const company = { ...DEFAULT_LOCAL_COMPANY, id: 'issuer-a' };
  const annex = { sourceDatasheetKey: 'sheet-x', id: 'att-1', fileName: 'x.pdf', fileSize: 1, pageCount: 1, title: 'Ficha X', uploadedAt: '', enabled: false, addToTableOfContents: true };
  const proposal: DocumentCustomization = {
    ...DEFAULT_DOCUMENT_CUSTOMIZATION,
    companySlogan: 'Lema reutilizable',
    attachedPdfs: [annex],
    extraTocItems: [{ id: 'att-1', title: 'Ficha X' }],
    dismissedDatasheetKeys: ['sheet-x'],
  };
  // Guardar: la plantilla no arrastra nada específico de los anexos de la propuesta.
  const saved = reusableDocumentTemplate(proposal) as Record<string, unknown>;
  assert.equal(saved.dismissedDatasheetKeys, undefined, 'dismissedDatasheetKeys no es reutilizable');
  assert.equal(saved.attachedPdfs, undefined, 'attachedPdfs no es reutilizable');
  assert.equal(saved.extraTocItems, undefined, 'extraTocItems no es reutilizable');
  assert.equal(saved.companySlogan, 'Lema reutilizable', 'los ajustes reutilizables se conservan');
  // Aplicar: plantillas ya guardadas con las claves antiguas se ignoran sin migración.
  const old = { ...proposal } as DocumentCustomization;
  for (const [label, result] of [
    ['por empresa', companyDocumentCustomization(company, DEFAULT_DOCUMENT_CUSTOMIZATION, { [company.id]: old })],
    ['heredada', companyDocumentCustomization(company, old, {})],
  ] as const) {
    const r = result as Record<string, unknown>;
    assert.equal(r.dismissedDatasheetKeys, undefined, `plantilla ${label}: no suprime fichas`);
    assert.equal(r.attachedPdfs, undefined, `plantilla ${label}: sin anexos ajenos`);
    assert.equal(r.extraTocItems, undefined, `plantilla ${label}: sin índice ajeno`);
  }
});

await section('ProposalPdfExport', async () => {
  const att = (id: string, enabled = true): AttachedPDFDocument => ({
    id, fileName: `${id}.pdf`, fileSize: 1, pageCount: 1, title: id, uploadedAt: '2026-10-21T00:00:00.000Z', enabled, addToTableOfContents: false,
  });
  const bytes = (n: number) => new Uint8Array([n]).buffer;
  // Characterization: export merges enabled attachments in their stored order and silently skips missing bytes.
  const resolved = await collectAttachmentBuffers([att('a'), att('off', false), att('missing'), att('b')], async (a) =>
    a.id === 'missing' ? null : bytes(a.id.charCodeAt(0)));
  assert.deepEqual(resolved.ready.map((r) => r.name), ['a.pdf', 'b.pdf']);
  assert.deepEqual(resolved.missing.map((m) => m.id), ['missing']);
  assert.equal(new Uint8Array(resolved.ready[1].buffer)[0], 'b'.charCodeAt(0));
  // A resolver that throws counts as missing instead of aborting the whole export.
  const failing = await collectAttachmentBuffers([att('x')], async () => { throw new Error('offline'); });
  assert.deepEqual(failing, { ready: [], missing: [failing.missing[0]] });
  assert.equal(failing.missing[0].id, 'x');
  assert.deepEqual(await collectAttachmentBuffers([], async () => bytes(1)), { ready: [], missing: [] });
  // Editor chrome never reaches the PDF: chrome nodes are removed from the clone and ignored by html2canvas,
  // and editing attributes are cleared from the remaining text.
  const removed: string[] = [];
  const cleared: string[] = [];
  const node = (id: string, attrs: Record<string, string>) => ({
    id,
    hasAttribute: (name: string) => name in attrs,
    removeAttribute: (name: string) => { cleared.push(`${id}:${name}`); delete attrs[name]; },
    remove: () => removed.push(id),
  });
  const chrome = [node('badge', { 'data-pdf-chrome': '' }), node('toolbar', { 'data-pdf-chrome': '' })];
  const editable = [node('text', { contenteditable: 'true', 'data-doc-text': 'client.name', role: 'button', tabindex: '0' })];
  const fakeRoot = {
    querySelectorAll: (selector: string) => (selector === '[data-pdf-chrome]' ? chrome : selector === '[contenteditable],[data-doc-text]' ? editable : []),
  };
  assert.equal(stripEditorChrome(fakeRoot), 2);
  assert.deepEqual(removed, ['badge', 'toolbar']);
  assert.deepEqual(cleared.sort(), ['text:contenteditable', 'text:role', 'text:tabindex']);
  assert.equal(isEditorChrome(node('x', { 'data-pdf-chrome': '' }) as unknown as Element), true);
  assert.equal(isEditorChrome(node('y', {}) as unknown as Element), false);
  // ── renderProposalPdfBytes / exportProposalPdf: el motor real (anexos con pdf-lib) sin DOM ───────────────────────────────
  // Caracterización del refactor: `renderProposalPdfBytes` devuelve los bytes sin descargar y dice qué anexos faltaron;
  // `exportProposalPdf` sigue descargando lo mismo que antes (anexos activos en su orden, los que faltan se saltan tras
  // preguntar, «cancelar» no descarga nada, `finalize` sustituye la fusión, sin páginas no hace nada).
  const pdfOf = async (pages: number) => {
    const doc = await PDFDocument.create();
    for (let i = 0; i < pages; i++) doc.addPage([595, 842]);
    return (await doc.save()).slice().buffer as ArrayBuffer;
  };
  const pagesOf = async (pdf: Uint8Array) => (await PDFDocument.load(pdf)).getPageCount();
  const twoPages = [{}, {}] as unknown as HTMLElement[];
  const rasterize = async (pages: HTMLElement[]) => pdfOf(pages.length);
  const annexBytes: Record<string, ArrayBuffer> = { a: await pdfOf(3), b: await pdfOf(1) };
  const resolveAnnex = async (a: AttachedPDFDocument) => annexBytes[a.id] ?? null;
  const attachments = [att('a'), att('off', false), att('missing'), att('b')];
  const merged = await renderProposalPdfBytes({ pages: twoPages, fileName: 'Propuesta_SolarSim_QA.pdf', attachments, resolveAttachmentBytes: resolveAnnex }, { rasterize });
  assert.equal(merged.fileName, 'Propuesta_SolarSim_QA.pdf');
  assert.equal(merged.annexCount, 2);
  assert.deepEqual(merged.missingAnnexes, ['missing.pdf'], 'el anexo sin bytes se informa, no se omite en silencio');
  assert.equal(merged.pageCount, 6);
  assert.equal(await pagesOf(merged.bytes), 6, 'dos páginas del documento + 3 + 1 de los anexos activos');
  assert.ok(merged.bytes instanceof Uint8Array);
  const plain = await renderProposalPdfBytes({ pages: twoPages, fileName: 'x.pdf', attachments: [att('off', false)], resolveAttachmentBytes: resolveAnnex }, { rasterize });
  assert.deepEqual([plain.pageCount, plain.annexCount, plain.missingAnnexes], [2, 0, []]);
  const onlyMissing = await renderProposalPdfBytes({ pages: twoPages, fileName: 'x.pdf', attachments: [att('missing')], resolveAttachmentBytes: resolveAnnex }, { rasterize });
  assert.deepEqual([onlyMissing.pageCount, onlyMissing.annexCount, onlyMissing.missingAnnexes], [2, 0, ['missing.pdf']]);
  await assert.rejects(renderProposalPdfBytes({ pages: [], fileName: 'x.pdf', attachments: [], resolveAttachmentBytes: resolveAnnex }, { rasterize }), /no tiene páginas/);
  await assert.rejects(
    renderProposalPdfBytes({ pages: twoPages, fileName: 'x.pdf', attachments, resolveAttachmentBytes: resolveAnnex, onMissingAttachments: async () => 'cancel' }, { rasterize }),
    ProposalPdfCancelledError,
  );
  assert.equal(proposalPdfFileName('injection', 'Juan Pérez & Cía.'), 'Propuesta de Inyección ELECTSUN - Juan Pérez & Cía.pdf');
  assert.equal(proposalPdfFileName('hybrid', ''), 'Propuesta Híbrida ELECTSUN - Cliente.pdf');
  // El envoltorio descarga exactamente esos bytes, una vez, con el mismo nombre.
  const downloads: { pages: number; fileName: string }[] = [];
  const download = (bytes: Uint8Array, fileName: string) => { downloads.push({ pages: -1, fileName }); pending.push(pagesOf(bytes).then((n) => { downloads[downloads.length - 1].pages = n; })); };
  const pending: Promise<void>[] = [];
  const asked: string[][] = [];
  await exportProposalPdf({ pages: twoPages, fileName: 'Propuesta.pdf', attachments, resolveAttachmentBytes: resolveAnnex, onMissingAttachments: async (missing) => { asked.push(missing.map((m) => m.id)); return 'continue'; } }, { rasterize, download });
  await Promise.all(pending);
  assert.deepEqual(downloads, [{ pages: 6, fileName: 'Propuesta.pdf' }]);
  assert.deepEqual(asked, [['missing']], 'pregunta una vez por los anexos sin bytes antes de continuar');
  // «Cancelar» no descarga; sin páginas tampoco (ni rasteriza).
  await exportProposalPdf({ pages: twoPages, fileName: 'Propuesta.pdf', attachments, resolveAttachmentBytes: resolveAnnex, onMissingAttachments: async () => 'cancel' }, { rasterize, download });
  let rasterized = 0;
  await exportProposalPdf({ pages: [], fileName: 'Propuesta.pdf', attachments, resolveAttachmentBytes: resolveAnnex }, { rasterize: async (p) => { rasterized++; return rasterize(p); }, download });
  assert.equal(downloads.length, 1);
  assert.equal(rasterized, 0);
  // `finalize` (cotizaciones) sustituye la fusión de anexos: se descarga lo que devuelve.
  const finalized = new Uint8Array(await pdfOf(5));
  await exportProposalPdf({ pages: twoPages, fileName: 'Cotizacion.pdf', attachments, resolveAttachmentBytes: resolveAnnex, finalize: async () => finalized }, { rasterize, download });
  await Promise.all(pending);
  assert.deepEqual(downloads[1], { pages: 5, fileName: 'Cotizacion.pdf' });
  // Sin anexos activos se descarga el PDF de las páginas tal cual.
  await exportProposalPdf({ pages: twoPages, fileName: 'Solo.pdf', attachments: [], resolveAttachmentBytes: resolveAnnex }, { rasterize, download });
  await Promise.all(pending);
  assert.deepEqual(downloads[2], { pages: 2, fileName: 'Solo.pdf' });
});

done();
