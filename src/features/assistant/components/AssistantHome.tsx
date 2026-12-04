import React, { useEffect, useRef } from 'react';
import {
  LayoutGrid, Sun, FileText, ReceiptText, Users, Building2, Boxes, Settings, FilePlus2, ScanLine, Tags, FileDown, Link2, ChevronRight, Paperclip,
  type LucideIcon,
} from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { useSimulationStore } from '../../../store/useSimulationStore';
import { useQuotationsFeature } from '../../application/quotationsFeature';
import { PROPOSAL_SUMMARY_ACTION, homeModel, performHomeAction, type HomeAction, type HomeIcon, type HomeModel } from '../homeActions';

// Portada del asistente en el shell móvil (pantalla principal con la conversación vacía): saludo, estado de la propuesta
// abierta, destinos en píldoras y acciones rápidas en filas. Todo sale de `homeActions.ts`; aquí solo se pinta.

export const HOME_ICONS: Readonly<Record<HomeIcon, LucideIcon>> = {
  proposals: LayoutGrid, simulator: Sun, document: FileText, quotations: ReceiptText, clients: Users, company: Building2, catalog: Boxes,
  settings: Settings, new: FilePlus2, datasheet: ScanLine, prices: Tags, pdf: FileDown, link: Link2,
};

/** Presentación pura de la portada (las suites la pintan con un `HomeModel`). */
export function AssistantHomeView({ model, suggestions, hasProposal, onRun, onOpenProposal, onPick, onAttach, rootRef }: {
  rootRef?: React.Ref<HTMLDivElement>;
  model: HomeModel; suggestions: readonly string[]; hasProposal: boolean;
  onRun: (action: HomeAction) => void; onOpenProposal: () => void; onPick: (text: string) => void; onAttach: () => void;
}) {
  const { proposal, views, quick } = model;
  const run = onRun;
  return (
    <div className="assistant-home" ref={rootRef}>
      <header className="assistant-home-greeting">
        <h3>{model.greeting}</h3>
        <p>{model.subtitle}</p>
      </header>

      {proposal ? (
        <button type="button" className="assistant-home-proposal" onClick={onOpenProposal} aria-label={`Abrir el resumen de ${proposal.name}`}>
          <span className="assistant-home-proposal-name">{proposal.name}</span>
          <span className="assistant-home-proposal-meta">
            {proposal.code && <span>{proposal.code}</span>}
            {proposal.capacity && <span className="assistant-home-energy">{proposal.capacity}</span>}
            <span data-state={proposal.incomplete ? 'incomplete' : 'complete'}>{proposal.completeness}</span>
          </span>
          <ChevronRight size={18} aria-hidden className="assistant-home-chevron" />
        </button>
      ) : (
        <p className="assistant-home-proposal" data-empty="">Ninguna propuesta abierta</p>
      )}

      <nav aria-label="Vistas">
        <ul className="assistant-home-views">
          {views.map((action) => {
            const Icon = HOME_ICONS[action.icon];
            return (
              <li key={action.id}>
                <button
                  type="button"
                  aria-disabled={action.disabledReason ? true : undefined}
                  title={action.disabledReason}
                  aria-describedby={action.disabledReason ? 'assistant-home-gate' : undefined}
                  onClick={() => run(action)}
                >
                  <Icon size={16} aria-hidden />{action.label}
                </button>
              </li>
            );
          })}
        </ul>
        {model.gateNote && <p id="assistant-home-gate" className="assistant-home-note">{model.gateNote}</p>}
      </nav>

      <section aria-labelledby="assistant-home-quick">
        <h4 id="assistant-home-quick">Acciones rápidas</h4>
        <ul className="assistant-home-actions">
          {quick.map((action) => {
            const Icon = HOME_ICONS[action.icon];
            return (
              <li key={action.id}>
                <button type="button" aria-disabled={action.disabledReason ? true : undefined} onClick={() => run(action)}>
                  <Icon size={20} aria-hidden />
                  <span>
                    {action.label}
                    <small>{action.disabledReason ?? action.hint}</small>
                  </span>
                  <ChevronRight size={16} aria-hidden className="assistant-home-chevron" />
                </button>
              </li>
            );
          })}
        </ul>
      </section>

      <section aria-labelledby="assistant-home-ask">
        <h4 id="assistant-home-ask">Pídeselo al asistente</h4>
        <ul className="assistant-home-prompts">
          <li><button type="button" onClick={onAttach}><Paperclip size={16} aria-hidden />{hasProposal ? 'Adjuntar una factura' : 'Crear desde una factura'}</button></li>
          {suggestions.map((text) => (
            <li key={text}><button type="button" onClick={() => onPick(text)}>{text}</button></li>
          ))}
        </ul>
      </section>
    </div>
  );
}

export function AssistantHome({ suggestions, onPick, onAttach }: { suggestions: readonly string[]; onPick: (text: string) => void; onAttach: () => void }) {
  const state = useSimulationStore(useShallow((s) => ({ projects: s.projects, activeProjectId: s.activeProjectId, currentUser: s.syncSettings.currentUser })));
  const quotations = useQuotationsFeature();
  const model = homeModel(state, quotations);
  const run = (action: HomeAction) => { performHomeAction(action, useSimulationStore.getState()); };
  // La portada se lee desde arriba: el registro de la conversación se engancha al final al montarse, y aquí se devuelve al inicio.
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const frame = requestAnimationFrame(() => root.current?.closest('[role="log"]')?.scrollTo({ top: 0 }));
    return () => cancelAnimationFrame(frame);
  }, []);
  return <AssistantHomeView rootRef={root} model={model} suggestions={suggestions} hasProposal={!!model.proposal} onRun={run} onOpenProposal={() => run(PROPOSAL_SUMMARY_ACTION)} onPick={onPick} onAttach={onAttach} />;
}
