/**
 * Datos de la empresa en PDF, vista previa y enlace web con una sola regla: ausente = el de la empresa (o el integrado);
 * vacío = quitado, y entonces no deja ni icono ni signos sueltos («@»).
 */
import './support/cssStub';
import './support/assetStub';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { BENCHMARK_PROJECT } from '../engine/referenceCase';
import { calculateProjectFinancialSummary } from '../engine/financeEngine';
import { PDF_COLOR_THEMES } from '../constants/pdfThemes';
import { DEFAULT_LOCAL_COMPANY, type CompanyProfile } from '../types/companyProfile';
import { ELECTSUN_BRAND_COMPANY } from '../features/brand/electsunBrand';
import { resolveDocumentText } from '../../shared/documentTexts';
import { buildDocumentTextContext, documentCompany } from '../utils/documentTextContext';
import { publishedIssuerFields } from '../services/shareProposalService';
import type { DocumentCustomization, ProjectSimulation } from '../types';

const { PDFCoverPage } = await import('../components/pdf/pages/PDFCoverPage');
const { DocumentEditorProvider } = await import('../components/pdf/editor/DocumentEditorContext');
const { CompanyBrandPreview } = await import('../components/companies/CompanyBrandPreview');

const withData = (customization: Partial<DocumentCustomization>): ProjectSimulation => ({ ...structuredClone(BENCHMARK_PROJECT), customization: customization as DocumentCustomization });
const cover = (customization: Partial<DocumentCustomization>, mode: 'preview' | 'edit' = 'preview') => {
  const project = withData(customization);
  const summary = calculateProjectFinancialSummary(project, 'legacy');
  const html = renderToStaticMarkup(React.createElement(DocumentEditorProvider, { project, summary, currentDateStr: '1 dic', mode, writable: true, company: ELECTSUN_BRAND_COMPANY,
    children: React.createElement(PDFCoverPage, { project, summary, activeTheme: PDF_COLOR_THEMES[0], currentDateStr: '1 dic' }) } as never));
  return html.slice(html.indexOf('<footer'), html.indexOf('</footer>'));
};
const text = (html: string) => html.replace(/<[^>]+>/g, '|');

assert.match(text(cover({})), /@Electsunrd/, 'ausente: el integrado');
assert.match(text(cover({ companyInstagram: '@solar.do' })), /\|@solar\.do\|/, 'guardado con @: una sola');
const removed = cover({ companyInstagram: '' });
assert.doesNotMatch(text(removed), /@/, 'quitado: sin «@» suelta');
assert.doesNotMatch(removed, /lucide-instagram/, 'ni icono');
const bare = cover({ companyInstagram: '', companyPhone: '', companyWebsite: '', companyFooterText: '' });
assert.doesNotMatch(bare, /lucide-(phone|globe|map-pin|instagram)/, 'ningún icono sin su dato');
assert.match(cover({ companyInstagram: '' }, 'edit'), /lucide-instagram[\s\S]*Editar: Instagram[\s\S]*Escribe aquí/, 'al editar se puede volver a escribir');

const preview = (extra: Partial<CompanyProfile>) => renderToStaticMarkup(React.createElement(CompanyBrandPreview, { company: { ...ELECTSUN_BRAND_COMPANY, ...extra } }));
assert.match(text(preview({})), /@Electsunrd/);
assert.doesNotMatch(text(preview({ instagram: '' })), /@\|/);
assert.doesNotMatch(preview({ instagram: '', phone: '' }), /lucide-(instagram|phone)/, 'la vista previa, igual que la portada');

// El enlace web lleva lo mismo que imprime el PDF: lo ausente, del perfil vigente; lo vacío, vacío.
const company: CompanyProfile = { ...DEFAULT_LOCAL_COMPANY, id: 'org-company:o', organizationId: 'o', name: 'Electsun S.R.L.', phone: '809-111-2222', slogan: '', address: 'Calle del perfil' };
const published = (customization: Partial<DocumentCustomization>) => {
  const project = withData(customization);
  return publishedIssuerFields(project, buildDocumentTextContext(project, calculateProjectFinancialSummary(project, 'legacy'), { currentDateStr: '', company }));
};
const absent = published({});
assert.deepEqual([absent.companyPhone, absent.companySlogan, absent.companyFooterText], ['809-111-2222', '', 'Calle del perfil']);
assert.deepEqual([published({ companyPhone: '', companySlogan: 'Propio' }).companyPhone, published({ companySlogan: 'Propio' }).companySlogan], ['', 'Propio']);

// Propuesta guardada sin copia del emisor: lo que el servidor nunca envió es el integrado; lo que un ADMIN vació, vacío.
const shared: CompanyProfile = { ...DEFAULT_LOCAL_COMPANY, id: 'org-company:o', organizationId: 'o', name: 'Electsun S.R.L.', phone: '', organizationProfileFields: ['name', 'phone'] };
const old = withData({});
const ctx = buildDocumentTextContext(old, calculateProjectFinancialSummary(old, 'legacy'), { currentDateStr: '', company: documentCompany([shared], old) });
const printed = (key: string) => resolveDocumentText(key, old, ctx).text;
assert.deepEqual([printed('company.phone'), printed('company.website'), printed('company.instagram'), printed('company.email')], ['', 'electsun.net', 'Electsunrd', 'info@electsun.com.do']);
console.log('PASS: datos de la empresa vacíos y ausentes en portada, vista previa y enlace.');
process.exit(0);
