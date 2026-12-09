import React, { useRef, useState, useMemo, useLayoutEffect, useEffect } from 'react';
import './mobilePdf.css';
import { proposalActionBlock, proposalResults } from '../../domain/proposalCompleteness';
import { ResultsPending } from '../simulator/ProposalStatusHints';
import { flushSync } from 'react-dom';
import { useSimulationStore } from '../../store/useSimulationStore';
import { useShallow } from 'zustand/react/shallow';
import { energyCalculationMode } from '../../../shared/applicationFeatures';
import { effectiveFeatureSettings } from '../../features/application/featurePolicy';
import { resolveProposalAttachmentBytes } from '../../services/proposalAttachmentResolver';
import { documentCompany } from '../../utils/documentTextContext';
import { exportProposalPdf, proposalPdfFileName } from './export/exportProposalPdf';
import { ProposalAnnexSync } from './annexes/ProposalAnnexSync';
import { confirmMissingAnnexes } from './annexes/confirmMissingAnnexes';
import { PDFSectionId } from '../../constants/pdfSections';
import { normalizeSectionOrder, proposalDocumentLayout } from '../../utils/pdfLayout';
import { formatProposalDate } from '../../utils/formatDateUtils';
import { DocumentEditorProvider } from './editor/DocumentEditorContext';
import { DocumentEditorToolbar } from './editor/DocumentEditorToolbar';
import { useDocumentLayout } from './useDocumentLayout';
import { flushPendingDesignEdits } from './controls/pendingDesignEdits';
import { canEditDocument, type DocumentEditorMode } from './editor/documentEditorState';
import { hasSavingsComparison, noSavingsNote, resolveSavingsBasis } from '../../../shared/offGridSupply';

// Modular Page Components
import { PDFSidebarControls } from './controls/PDFSidebarControls';
import { renderProposalSection } from './ProposalDocumentPages';

import { Trash2, RotateCcw, SlidersHorizontal, ChevronUp, X } from 'lucide-react';
import { useShellMode, useViewportWidth } from '../../features/shell/useShellMode';
import { PDF_PAGE_PX, pdfCanvasScale } from '../../features/shell/shellMode';

/**
 * Lienzo del documento en el shell móvil: la hoja de 850 px se ve entera a lo ancho con una escala visual. La escala va en
 * este contenedor, nunca en `.pdf-page`: la exportación clona cada hoja fuera del árbol (`preparePageClone`) y no la hereda.
 * El contenedor exterior ocupa el tamaño ya escalado, para que el desplazamiento coincida con lo que se ve.
 */
function ScaledDocumentCanvas({ children }: { children: React.ReactNode }) {
  const scale = pdfCanvasScale(useViewportWidth());
  const inner = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(0);
  useLayoutEffect(() => {
    const element = inner.current;
    if (!element) return;
    const measure = () => setHeight(element.offsetHeight);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return (
    <div className="pdf-scaled-outer shrink-0 overflow-hidden" style={{ width: PDF_PAGE_PX * scale, height: height * scale }}>
      <div ref={inner} className="pdf-scaled-inner flex flex-col gap-8 print:gap-0" style={{ width: PDF_PAGE_PX, transform: `scale(${scale})`, transformOrigin: 'top left' }}>
        {children}
      </div>
    </div>
  );
}

/**
 * Hoja modal de «Secciones, diseño y exportación» en el shell móvil: se superpone al lienzo (no lo redimensiona), con un
 * solo desplazamiento interno y la barra de acciones fija abajo. Escape o ✕ la cierran y el foco vuelve al botón que la abrió.
 */
function MobileControlsSheet({ onClose, returnFocusTo, children }: { onClose: () => void; returnFocusTo: React.RefObject<HTMLButtonElement | null>; children: React.ReactNode }) {
  const panel = useRef<HTMLDivElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const target = returnFocusTo.current;
    const node = panel.current;
    closeButton.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.stopPropagation(); onClose(); return; }
      if (e.key !== 'Tab' || !panel.current) return;
      const focusable = Array.from(panel.current.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'));
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      // Solo si el foco no pasó a otro modal (p. ej. Compartir): quedó en la hoja o, al desmontarse, en el cuerpo.
      const active = document.activeElement;
      if (target && (!active || active === document.body || node?.contains(active))) target.focus();
    };
  }, [onClose, returnFocusTo]);
  return (
    <div className="pdf-sheet-modal" data-pdf-chrome="">
      <div className="pdf-sheet-modal-backdrop" aria-hidden onClick={onClose} />
      <div ref={panel} role="dialog" aria-modal="true" aria-labelledby="pdf-mobile-controls-title" id="pdf-mobile-controls" className="pdf-sheet-modal-panel">
        <div className="pdf-sheet-modal-head">
          <h2 id="pdf-mobile-controls-title">Secciones, diseño y exportación</h2>
          <button ref={closeButton} type="button" className="pdf-sheet-modal-close" aria-label="Cerrar" onClick={onClose}>
            <X size={20} aria-hidden />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

export const PDFProposalView: React.FC = () => {
  const {
    getActiveProject,
    getFinancialSummary,
    updateSpecs,
    updateDocumentCustomization,
    saveCurrentProjectAsDefaultDocumentTemplate,
    resetDefaultDocumentCustomization,
    sidebarTheme,
    openShareModal,
    restoreProject,
    setDocumentTexts,
    saveDocumentTextsToCompanyTemplate,
  } = useSimulationStore(useShallow((s) => ({ getActiveProject: s.getActiveProject, getFinancialSummary: s.getFinancialSummary, updateSpecs: s.updateSpecs, updateDocumentCustomization: s.updateDocumentCustomization, saveCurrentProjectAsDefaultDocumentTemplate: s.saveCurrentProjectAsDefaultDocumentTemplate, resetDefaultDocumentCustomization: s.resetDefaultDocumentCustomization, sidebarTheme: s.sidebarTheme, openShareModal: s.openShareModal, restoreProject: s.restoreProject, setDocumentTexts: s.setDocumentTexts, saveDocumentTextsToCompanyTemplate: s.saveDocumentTextsToCompanyTemplate, projects: s.projects, activeProjectId: s.activeProjectId, energyMode: energyCalculationMode(effectiveFeatureSettings(s)) })));
  const currentUser = useSimulationStore((s) => s.syncSettings.currentUser);
  const companies = useSimulationStore((s) => s.companies);

  const isDark = sidebarTheme === 'dark';
  // Shell móvil: la hoja se escala para caber a lo ancho y los controles pasan a una hoja inferior plegable.
  const mobile = useShellMode() === 'mobile';
  const [controlsOpen, setControlsOpen] = useState(false);
  const controlsToggle = useRef<HTMLButtonElement>(null);
  const closeControls = React.useCallback(() => setControlsOpen(false), []);
  const activeProjectId = useSimulationStore((s) => s.activeProjectId);
  const activeProjectFromStore = useSimulationStore((s) =>
    s.projects.find((p) => p.id === s.activeProjectId)
  );
  const project = activeProjectFromStore || getActiveProject();
  const summary = getFinancialSummary();
  const pdfRef = useRef<HTMLDivElement>(null);

  // Secciones visibles, tema y cabecera/pie viven en la propuesta (customization.layout).
  const layout = useDocumentLayout(project);
  const { visibility: sectionVisibility, theme: activeTheme, showHeadersFooters } = layout;
  const [isExporting, setIsExporting] = useState(false);


  // Active Tab in Sidebar ("Secciones" vs "Modo Edición")
  const [sidebarTab, setSidebarTab] = useState<'sections' | 'design'>('sections');

  // Live Inline Editing Mode
  const [isEditMode, setIsEditMode] = useState(false);

  // F2b (ADR 0009): una propuesta incompleta no se exporta ni se imprime, y sus páginas con cifras no se dibujan (serían
  // rellenos del motor): quedan las de textos y, en lugar de las demás, los motivos.
  const blockedReason = proposalActionBlock(project).reason;
  const results = proposalResults(project, 'legacy', summary);

  const handlePrint = () => {
    if (blockedReason) return;
    // Lo pendiente del dock (p. ej. la opacidad de la marca de agua) se guarda antes de imprimir.
    flushPendingDesignEdits();
    requestAnimationFrame(() => window.print());
  };

  const handleExportPDF = async () => {
    if (!pdfRef.current || blockedReason) return;
    flushPendingDesignEdits();
    // Modo 'export': el editor se desmonta y la hoja queda sin cromo antes de la captura.
    flushSync(() => setIsExporting(true));
    await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));

    try {
      const pages = Array.from(pdfRef.current.querySelectorAll<HTMLElement>('.pdf-page'));
      // Comprobar si hay documentos externos adjuntos para fusionar (leído fresco del store)
      const currentProj = useSimulationStore.getState().projects.find((p) => p.id === project.id) || project;
      await exportProposalPdf({
        pages,
        fileName: proposalPdfFileName(project.client.name),
        attachments: currentProj.customization?.attachedPdfs || [],
        resolveAttachmentBytes: (attachment) => resolveProposalAttachmentBytes(attachment, currentProj.id),
        onMissingAttachments: confirmMissingAnnexes,
      });
    } catch (err) {
      console.error('Error generating multi-page PDF:', err);
      window.print();
    } finally {
      setIsExporting(false);
    }
  };

  const currentDateStr = useMemo(() => {
    return formatProposalDate(project?.client?.quoteDate || project?.customization?.quoteDate);
  }, [project?.client?.quoteDate, project?.customization?.quoteDate]);

  const effectiveSectionOrder = useMemo(
    () => normalizeSectionOrder(project?.customization?.sectionOrder),
    [project?.customization?.sectionOrder]
  );

  // Páginas que se dibujan y su numeración: incompleta, solo las páginas sin cifras, numeradas sin huecos (ADR 0009).
  const docPages = proposalDocumentLayout(
    effectiveSectionOrder,
    sectionVisibility,
    !results.summary,
    project.customization?.extraTocItems || [],
    project.customization?.attachedPdfs || [],
  );
  const { pageNumbers, footerTotalPages, tocItems } = docPages;

  // Una propuesta en papelera, con conflicto o de un lector se ve pero no se edita.
  const writable = canEditDocument({ project, user: currentUser });
  const readOnlyReason = writable
    ? null
    : project.isDeleted
      ? 'Propuesta en papelera: solo lectura. Restáurala para editar el documento.'
      : project.syncStatus === 'conflict'
      ? 'Esta propuesta tiene un conflicto de sincronización: resuélvelo antes de editar el documento.'
      : 'Tu cuenta solo puede consultar esta propuesta.';
  const editing = isEditMode && writable;
  const editorMode: DocumentEditorMode = isExporting ? 'export' : editing ? 'edit' : 'view';
  const editorActions = useMemo(() => ({
    setText: (key: string, value: string) => setDocumentTexts({ [key]: value }),
    resetText: (key: string) => setDocumentTexts({ [key]: null }),
    saveToTemplate: (key: string) => saveDocumentTextsToCompanyTemplate([key]).saved.length > 0,
  }), [setDocumentTexts, saveDocumentTextsToCompanyTemplate]);

  const renderSection = (id: PDFSectionId) => renderProposalSection(id, {
    project, summary, activeTheme, showHeadersFooters, currentDateStr, pageNumbers, totalPages: footerTotalPages, tocItems,
    editing: { isEditMode: editing, updateDocumentCustomization, updateSpecs },
  });

  const controls = (
      <PDFSidebarControls
        variant={mobile ? 'sheet' : 'dock'}
        isDark={isDark}
        project={project}
        layout={layout}
        activePagesCount={footerTotalPages}
        sidebarTab={sidebarTab}
        setSidebarTab={setSidebarTab}
        isExporting={isExporting}
        handleExportPDF={handleExportPDF}
        blockedReason={blockedReason}
        handlePrint={handlePrint}
        onOpenShareModal={mobile ? () => { setControlsOpen(false); openShareModal(); } : openShareModal}
        onRefresh={() => {
          useSimulationStore.setState({ activeProjectId: project.id });
          // Los botones de deshacer pasan al diario de ESTA propuesta (sin él mostrarían los de la anterior).
          const { activateUndoJournal, getActiveProject } = useSimulationStore.getState();
          activateUndoJournal(getActiveProject());
        }}
        updateSpecs={updateSpecs}
        updateDocumentCustomization={updateDocumentCustomization}
        saveCurrentProjectAsDefaultDocumentTemplate={saveCurrentProjectAsDefaultDocumentTemplate}
        resetDefaultDocumentCustomization={resetDefaultDocumentCustomization}
      />
  );
  const notices = (
    <>
        {/* Banner de Propuesta en Papelera (Modo Solo Lectura) */}
        {project.isDeleted && (
          <div className={`${mobile ? 'w-full' : 'w-[850px]'} bg-rose-900/95 text-white px-5 py-3 rounded-2xl shadow-xl flex items-center justify-between gap-4 border border-rose-500/50 animate-in fade-in slide-in-from-top-2 sticky top-0 z-40${mobile ? ' pdf-mobile-notice' : ''}`}>
            <div className="flex items-center gap-3">
              <div className="w-8 h-8 rounded-xl bg-rose-800 text-rose-200 flex items-center justify-center shrink-0">
                <Trash2 className="w-4 h-4" />
              </div>
              <div>
                <h4 className="text-xs font-black tracking-wide">
                  PROPUESTA EN PAPELERA (MODO SOLO LECTURA)
                </h4>
                <p className="text-[11px] text-rose-200">
                  Esta propuesta fue eliminada{project.deletedAt ? ` el ${new Date(project.deletedAt).toLocaleDateString('es-DO')}` : ''}. Puedes visualizarla y exportarla a PDF, pero no modificarla.
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => restoreProject(project.id)}
                className="px-3.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer shadow-xs active:scale-95"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Restaurar</span>
              </button>
            </div>
          </div>
        )}

        {/* Sistema aislado sin comparación de ahorro: aviso fuera de la hoja (no entra en el PDF). */}
        {!hasSavingsComparison(resolveSavingsBasis(project.rates)) && (
          <p
            role={resolveSavingsBasis(project.rates) === 'generator_missing_cost' ? 'alert' : 'note'}
            data-savings-state={resolveSavingsBasis(project.rates)}
            className={`${mobile ? 'w-full' : 'w-[850px]'} rounded-2xl border border-amber-400 bg-amber-50 px-5 py-3 text-xs text-amber-950 dark:bg-amber-950 dark:text-amber-100`}
          >
            {noSavingsNote(resolveSavingsBasis(project.rates))} Las páginas de retorno y flujo de caja no se incluyen.
          </p>
        )}
    </>
  );
  const pending = docPages.pending && (
    <div className={`${mobile ? 'w-full' : 'w-[850px]'} bg-white dark:bg-zinc-900 rounded-xl`}>
      <ResultsPending completeness={results} title="Documento pendiente: las páginas con cifras se muestran al completar la propuesta" />
    </div>
  );
  const pages = (
    <div ref={pdfRef} className="flex flex-col gap-8 print:gap-0">
      {docPages.sections.map((sectionId) => renderSection(sectionId))}
    </div>
  );
  const provider = (children: React.ReactNode) => (
    <DocumentEditorProvider
      project={project}
      summary={summary}
      currentDateStr={currentDateStr}
      company={documentCompany(companies, project)}
      mode={editorMode}
      writable={writable}
      actions={editorActions}
    >
      {children}
    </DocumentEditorProvider>
  );

  if (mobile) {
    return (
      <div className="pdf-mobile flex-1 flex flex-col h-full min-h-0 overflow-hidden transition-colors duration-200 bg-slate-300/80 dark:bg-[#0a0a0d]">
        <main className="flex-1 min-w-0 min-h-0 overflow-auto p-3 flex flex-col items-center gap-4" aria-hidden={controlsOpen || undefined} {...(controlsOpen ? { inert: '' } : {})}>
          <ProposalAnnexSync project={project} />
          {notices}
          {provider(
            <>
              <DocumentEditorToolbar isEditMode={editing} setIsEditMode={setIsEditMode} readOnlyReason={readOnlyReason} />
              <ScaledDocumentCanvas>
                {pending}
                {pages}
              </ScaledDocumentCanvas>
            </>,
          )}
        </main>
        {/* Controles del documento: barra inferior que abre una hoja modal superpuesta (no aplasta el lienzo). */}
        <div className="pdf-mobile-sheet" data-open={controlsOpen || undefined} data-pdf-chrome="">
          <button ref={controlsToggle} type="button" className="pdf-mobile-sheet-toggle" aria-haspopup="dialog" aria-expanded={controlsOpen} aria-controls="pdf-mobile-controls" onClick={() => setControlsOpen(!controlsOpen)}>
            <SlidersHorizontal size={18} aria-hidden />
            Secciones, diseño y exportación
            <ChevronUp size={18} aria-hidden className="pdf-mobile-sheet-chevron" />
          </button>
        </div>
        {controlsOpen && <MobileControlsSheet onClose={closeControls} returnFocusTo={controlsToggle}>{controls}</MobileControlsSheet>}
      </div>
    );
  }

  return (
    <div
      className={`flex-1 flex h-full overflow-hidden transition-colors duration-200 bg-slate-200 dark:bg-[#0d0d10]`}
    >
      {/* Side Controls Toolbar */}
      {controls}

      {/* PDF Page Canvas */}
      <main
        className={`flex-1 min-w-0 overflow-auto p-4 lg:p-8 flex flex-col [align-items:safe_center] gap-8 transition-colors bg-slate-300/80 dark:bg-[#0a0a0d]`}
      >
        {notices}

        <ProposalAnnexSync project={project} />

        {provider(
          <>
            <DocumentEditorToolbar isEditMode={editing} setIsEditMode={setIsEditMode} readOnlyReason={readOnlyReason} />
            {pending}
            {pages}
          </>,
        )}
      </main>
    </div>
  );
};
