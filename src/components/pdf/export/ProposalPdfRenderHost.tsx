import React, { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { useSimulationStore } from '../../../store/useSimulationStore';
import type { FinancialSummaryResult, ProjectSimulation } from '../../../types';
import { energyCalculationMode } from '../../../../shared/applicationFeatures';
import { effectiveFeatureSettings } from '../../../features/application/featurePolicy';
import { calculateProjectFinancialSummary } from '../../../engine/financeEngine';
import { proposalActionBlock } from '../../../domain/proposalCompleteness';
import { proposalAttachmentBytesResolver } from '../../../services/proposalAttachmentResolver';
import { assistantToolPorts, setAssistantToolPorts, type RenderedProposalPdf } from '../../../features/agentTools/appAssistant/ports';
import { safeFileBase, safeFileName } from '../../../../shared/fileName';
const proposalPdfFileName = (clientName: string | undefined) => safeFileName(`Propuesta SolarSim - ${safeFileBase(clientName ?? '') || 'Cliente'}`, 'pdf');

const ProposalPdfRenderDocument = React.lazy(() => import('./ProposalPdfRenderDocument'));
const RENDER_TIMEOUT_MS = 120_000;

interface RenderJob {
  id: number;
  project: ProjectSimulation;
  summary: FinancialSummaryResult;
  signal?: AbortSignal;
  resolve(pdf: RenderedProposalPdf): void;
  reject(error: Error): void;
}

/**
 * Genera el PDF fusionado real de una propuesta SIN la vista del documento montada (puerto `renderProposalPdf` del
 * asistente). Bajo demanda monta fuera de pantalla las `.pdf-page` reales de esa propuesta (las mismas páginas del
 * documento, en modo `view` y sin animaciones), espera fuentes e imágenes y llama a `renderProposalPdfBytes` (el motor de
 * siempre: html2canvas → jsPDF → anexos con pdf-lib). No navega, no descarga y no escribe en la propuesta (tampoco
 * `attachedPdfs`: usa los anexos guardados). Un trabajo a la vez; el contenedor es cromo (`data-pdf-chrome`): nunca se imprime.
 */
export const ProposalPdfRenderHost: React.FC = () => {
  const [job, setJob] = useState<RenderJob | null>(null);
  const queue = useRef<RenderJob[]>([]);
  const running = useRef<RenderJob | null>(null);
  const sequence = useRef(0);

  const next = useCallback(() => {
    let candidate = queue.current.shift() ?? null;
    while (candidate?.signal?.aborted) {
      candidate.reject(new Error('Solicitud cancelada.'));
      candidate = queue.current.shift() ?? null;
    }
    running.current = candidate;
    setJob(running.current);
  }, []);
  const finish = useCallback((done: RenderJob, settle: () => void) => {
    if (running.current !== done) return;
    settle();
    next();
  }, [next]);

  useEffect(() => {
    const renderProposalPdf = ({ proposalId, signal }: { proposalId: string; signal?: AbortSignal }) =>
      new Promise<RenderedProposalPdf>((resolve, reject) => {
        const state = useSimulationStore.getState();
        const project = state.projects.find((p) => p.id === proposalId);
        if (!project) return reject(new Error('Propuesta no disponible.'));
        const block = proposalActionBlock(project);
        if (block.blocked) return reject(new Error(block.reason ?? 'La propuesta está incompleta.'));
        if (signal?.aborted) return reject(new Error('Solicitud cancelada.'));
        // Una copia: la captura dura unos segundos y la propuesta puede cambiar mientras tanto.
        const copy = structuredClone(project);
        const entry: RenderJob = {
          id: ++sequence.current, project: copy, signal, resolve, reject,
          summary: calculateProjectFinancialSummary(copy, energyCalculationMode(effectiveFeatureSettings(state))),
        };
        queue.current.push(entry);
        if (!running.current) next();
      });
    setAssistantToolPorts({ renderProposalPdf });
    return () => {
      if (assistantToolPorts().renderProposalPdf === renderProposalPdf) setAssistantToolPorts({ renderProposalPdf: undefined });
      const gone = new Error('La aplicación cerró el generador del PDF.');
      running.current?.reject(gone);
      queue.current.forEach((entry) => entry.reject(gone));
      queue.current = [];
      running.current = null;
    };
  }, [next]);

  // Plazo y cancelación del trabajo en curso.
  useEffect(() => {
    if (!job) return;
    const timeout = setTimeout(() => finish(job, () => job.reject(new Error('El PDF tardó demasiado en generarse. Inténtalo de nuevo.'))), RENDER_TIMEOUT_MS);
    const abort = () => finish(job, () => job.reject(new Error('Solicitud cancelada.')));
    job.signal?.addEventListener('abort', abort, { once: true });
    return () => { clearTimeout(timeout); job.signal?.removeEventListener('abort', abort); };
  }, [job, finish]);

  const capture = useCallback((current: RenderJob, pages: HTMLElement[]) => {
    import('./exportProposalPdf').then(({ renderProposalPdfBytes }) =>
      renderProposalPdfBytes({
        pages, fileName: proposalPdfFileName(current.project.client.name),
        attachments: current.project.customization?.attachedPdfs || [],
        resolveAttachmentBytes: proposalAttachmentBytesResolver(current.project.id),
      })
    ).then(
      (pdf) => finish(current, () => current.resolve(pdf)),
      (error) => finish(current, () => current.reject(error instanceof Error ? error : new Error('No se pudo generar el PDF.'))),
    );
  }, [finish]);

  if (!job) return null;
  return (
    <div aria-hidden="true" data-pdf-chrome data-pdf-render-host
      style={{ position: 'fixed', top: 0, left: -20000, width: 850, pointerEvents: 'none', zIndex: -9999 }}>
      <Suspense fallback={null}>
        <ProposalPdfRenderDocument key={job.id} project={job.project} summary={job.summary} onReady={(pages) => capture(job, pages)} />
      </Suspense>
    </div>
  );
};
