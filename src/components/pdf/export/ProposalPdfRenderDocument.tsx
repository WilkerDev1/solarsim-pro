import React, { useEffect, useRef } from 'react';
import { documentCompany } from '../../../utils/documentTextContext';
import { useSimulationStore } from '../../../store/useSimulationStore';
import type { FinancialSummaryResult, ProjectSimulation } from '../../../types';
import { buildPdfLayout, normalizeSectionOrder, proposalDocumentSections } from '../../../utils/pdfLayout';
import { formatProposalDate } from '../../../utils/formatDateUtils';
import { DocumentEditorProvider } from '../editor/DocumentEditorContext';
import { renderProposalSection } from '../ProposalDocumentPages';
import { documentLayoutView } from '../documentLayoutView';
import { PdfRenderContext } from '../PdfRenderContext';

const STATIC_RENDER = { static: true } as const;
const IMAGE_TIMEOUT_MS = 6000;
const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

/** Fuentes cargadas, imágenes resueltas (o vencidas) y los gráficos ya medidos: las páginas están listas para la captura. */
async function settle(root: HTMLElement): Promise<void> {
  await document.fonts?.ready?.catch(() => undefined);
  const pending = Array.from(root.querySelectorAll('img')).filter((img) => !img.complete);
  await Promise.race([
    Promise.all(pending.map((img) => new Promise<void>((resolve) => {
      img.addEventListener('load', () => resolve(), { once: true });
      img.addEventListener('error', () => resolve(), { once: true });
    }))),
    new Promise<void>((resolve) => setTimeout(resolve, IMAGE_TIMEOUT_MS)),
  ]);
  // Recharts mide su contenedor tras montar (ResizeObserver): dos cuadros y un respiro, sin animaciones (`static`).
  await frame();
  await frame();
  await new Promise((resolve) => setTimeout(resolve, 250));
}

/**
 * Las páginas reales (`.pdf-page`) de una propuesta COMPLETA, en modo `view` y sin animaciones, para capturarlas fuera de
 * pantalla. Misma regla de páginas que el documento y el visor de la cotización. Solo lee: nunca escribe en la propuesta.
 */
const ProposalPdfRenderDocument: React.FC<{
  project: ProjectSimulation;
  summary: FinancialSummaryResult;
  onReady(pages: HTMLElement[]): void;
}> = ({ project, summary, onReady }) => {
  const company = useSimulationStore((s) => documentCompany(s.companies, project));
  const root = useRef<HTMLDivElement>(null);
  const ready = useRef(onReady);
  ready.current = onReady;
  useEffect(() => {
    let live = true;
    const node = root.current;
    if (node) void settle(node).then(() => { if (live) ready.current(Array.from(node.querySelectorAll<HTMLElement>('.pdf-page'))); });
    return () => { live = false; };
  }, []);
  const layout = documentLayoutView(project);
  const order = normalizeSectionOrder(project.customization?.sectionOrder);
  const { pageNumbers, footerTotalPages, tocItems } = buildPdfLayout(order, layout.visibility, project.customization?.extraTocItems || [], project.customization?.attachedPdfs || []);
  const currentDateStr = formatProposalDate(project.client?.quoteDate || project.customization?.quoteDate);
  return (
    <div ref={root} style={{ width: 850 }} className="flex flex-col">
      <PdfRenderContext.Provider value={STATIC_RENDER}>
        <DocumentEditorProvider project={project} summary={summary} currentDateStr={currentDateStr} company={company} mode="view" writable={false}>
          {proposalDocumentSections(order, layout.visibility, false).sections.map((id) =>
            renderProposalSection(id, { project, summary, activeTheme: layout.theme, showHeadersFooters: layout.showHeadersFooters, currentDateStr, pageNumbers, totalPages: footerTotalPages, tocItems }))}
        </DocumentEditorProvider>
      </PdfRenderContext.Provider>
    </div>
  );
};

export default ProposalPdfRenderDocument;
