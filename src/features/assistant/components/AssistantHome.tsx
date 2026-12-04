import React, { useEffect, useId, useRef, useState } from 'react';
import {
  LayoutGrid, Sun, FileText, ReceiptText, Users, Building2, Boxes, Settings, FilePlus2, ScanLine, Tags, FileDown, Link2, ChevronRight, Paperclip,
  type LucideIcon,
} from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { useSimulationStore } from '../../../store/useSimulationStore';
import { useQuotationsFeature } from '../../application/quotationsFeature';
import {
  PROPOSAL_SUMMARY_ACTION, homeAgentStatus, homeModel, performHomeAction, type HomeAction, type HomeAgentStatus, type HomeIcon, type HomeModel,
} from '../homeActions';

// Portada del asistente con la conversación vacía, en todas las superficies: saludo, el Orbe Solar con el estado real del
// agente, titular editorial, la propuesta abierta y la tira de acciones rápidas. En el shell móvil (`screen`) es la pantalla
// principal y suma los accesos a vistas; en el panel acoplado o flotante de escritorio y Electron (`panel`) es compacta y sin
// accesos (ya están en la barra lateral). Las sugerencias van aparte (`AssistantHomePrompts`), flotando sobre el compositor.
// Todo sale de `homeActions.ts`; aquí solo se pinta. Estilos en `agentPanels.css`.

export const HOME_ICONS: Readonly<Record<HomeIcon, LucideIcon>> = {
  proposals: LayoutGrid, simulator: Sun, document: FileText, quotations: ReceiptText, clients: Users, company: Building2, catalog: Boxes,
  settings: Settings, new: FilePlus2, datasheet: ScanLine, prices: Tags, pdf: FileDown, link: Link2,
};

/**
 * Orbe Solar: esfera translúcida perlada con núcleo cálido y halo radial de puntos. SVG y CSS puros (sin WebGL ni
 * imágenes); los colores salen de los tokens `--chat-orb-*` y `--chat-ember`. Estático con movimiento reducido.
 */
export function SolarOrb() {
  const id = `orb${useId().replace(/[^a-zA-Z0-9]/g, '')}`;
  return (
    <div className="assistant-orb" aria-hidden="true">
      <span className="assistant-orb-halo" />
      <svg className="assistant-orb-sphere" viewBox="0 0 120 120" focusable="false">
        <defs>
          <radialGradient id={`${id}-body`} cx="36%" cy="30%" r="78%">
            <stop offset="0" style={{ stopColor: 'var(--chat-orb-hi)' }} />
            <stop offset="0.58" style={{ stopColor: 'var(--chat-orb-mid)' }} />
            <stop offset="1" style={{ stopColor: 'var(--chat-orb-low)' }} />
          </radialGradient>
          <radialGradient id={`${id}-core`}>
            <stop offset="0" style={{ stopColor: 'var(--chat-ember)', stopOpacity: 1 }} />
            <stop offset="0.55" style={{ stopColor: 'var(--chat-ember)', stopOpacity: 0.55 }} />
            <stop offset="1" style={{ stopColor: 'var(--chat-ember)', stopOpacity: 0 }} />
          </radialGradient>
          <filter id={`${id}-blur`} x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="6" /></filter>
          <filter id={`${id}-soft`} x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="2.4" /></filter>
          <clipPath id={`${id}-clip`}><circle cx="60" cy="60" r="56" /></clipPath>
        </defs>
        <circle cx="60" cy="60" r="56" fill={`url(#${id}-body)`} />
        <g clipPath={`url(#${id}-clip)`}>
          <circle className="assistant-orb-smoke" cx="50" cy="62" r="24" style={{ fill: 'var(--chat-orb-low)' }} opacity="0.5" filter={`url(#${id}-blur)`} />
          <circle className="assistant-orb-core" cx="70" cy="70" r="20" fill={`url(#${id}-core)`} filter={`url(#${id}-blur)`} />
        </g>
        <ellipse cx="43" cy="36" rx="15" ry="9" style={{ fill: 'var(--chat-orb-hi)' }} opacity="0.85" filter={`url(#${id}-soft)`} />
        <circle cx="60" cy="60" r="55.5" fill="none" style={{ stroke: 'var(--chat-orb-hi)' }} strokeOpacity="0.55" />
      </svg>
    </div>
  );
}

/** Presentación pura de la portada (las suites la pintan con un `HomeModel`). */
export function AssistantHomeView({ model, status, onRun, onOpenProposal, rootRef, variant = 'screen' }: {
  rootRef?: React.Ref<HTMLDivElement>;
  /** `screen`: pantalla principal del shell móvil; `panel`: panel del asistente de escritorio y Electron. */
  variant?: 'screen' | 'panel';
  model: HomeModel;
  status: HomeAgentStatus;
  onRun: (action: HomeAction) => void;
  onOpenProposal: () => void;
}) {
  const { proposal, views, quick } = model;
  const run = onRun;
  return (
    <div className="assistant-home" data-variant={variant} ref={rootRef}>
      <header className="assistant-home-greeting">
        <p>{model.subtitle}</p>
        <h3>{model.greeting}</h3>
      </header>

      <div className="assistant-home-hero">
        <SolarOrb />
        <p className="assistant-home-capsule" data-state={status.state}>
          <i aria-hidden="true" />
          <span>{status.label}</span>
          <span className="assistant-home-capsule-detail">{status.detail}</span>
        </p>
        <p className="assistant-home-headline">¿Qué preparamos <span>hoy?</span></p>
        <p className="assistant-home-lede">Propuestas FV y BESS con los equipos y precios reales de tu catálogo.</p>
      </div>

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

      <section aria-labelledby="assistant-home-quick">
        <h4 id="assistant-home-quick">Acciones rápidas</h4>
        <ul className="assistant-home-quick">
          {quick.map((action) => {
            const Icon = HOME_ICONS[action.icon];
            return (
              <li key={action.id}>
                <button
                  type="button"
                  className="assistant-home-card"
                  aria-label={action.disabledReason ? `${action.label}. ${action.disabledReason}` : `${action.label}. ${action.hint ?? ''}`.trim()}
                  aria-disabled={action.disabledReason ? true : undefined}
                  onClick={() => run(action)}
                >
                  <span className="assistant-home-card-top">
                    <span className="assistant-home-card-icon"><Icon size={18} aria-hidden /></span>
                    {action.tag && <span className="assistant-home-card-tag">{action.tag}</span>}
                  </span>
                  <span className="assistant-home-card-title">{action.title ?? action.label}</span>
                  <small>{action.disabledReason ?? action.hint}</small>
                </button>
              </li>
            );
          })}
        </ul>
      </section>

      {variant === 'screen' && <nav aria-label="Vistas">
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
      </nav>}
    </div>
  );
}

/** Sugerencias flotantes sobre el compositor (portada): pulsar una rellena el mensaje para ajustarlo antes de enviarlo. */
export function AssistantHomePrompts({ suggestions, hasProposal, onPick, onAttach }: {
  suggestions: readonly string[]; hasProposal: boolean; onPick: (text: string) => void; onAttach: () => void;
}) {
  return (
    <nav className="assistant-prompt-strip" aria-label="Sugerencias">
      <ul>
        <li><button type="button" onClick={onAttach}><Paperclip size={15} aria-hidden />{hasProposal ? 'Adjuntar una factura' : 'Crear desde una factura'}</button></li>
        {suggestions.map((text) => <li key={text}><button type="button" onClick={() => onPick(text)}>{text}</button></li>)}
      </ul>
    </nav>
  );
}

/** Conexión del navegador, al día con `online`/`offline`. */
function useOnline(): boolean {
  const [online, setOnline] = useState(() => (typeof navigator === 'undefined' ? true : navigator.onLine !== false));
  useEffect(() => {
    const update = () => setOnline(navigator.onLine !== false);
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => { window.removeEventListener('online', update); window.removeEventListener('offline', update); };
  }, []);
  return online;
}

export function AssistantHome({ variant = 'screen' }: { variant?: 'screen' | 'panel' }) {
  const state = useSimulationStore(useShallow((s) => ({ projects: s.projects, activeProjectId: s.activeProjectId, currentUser: s.syncSettings.currentUser, aiReady: !!s.geminiApiKey })));
  const quotations = useQuotationsFeature();
  const online = useOnline();
  const model = homeModel(state, quotations);
  const status = homeAgentStatus({ aiReady: state.aiReady, online, proposal: model.proposal });
  const run = (action: HomeAction) => { performHomeAction(action, useSimulationStore.getState()); };
  // La portada se lee desde arriba: el registro de la conversación se engancha al final al montarse, y aquí se devuelve al inicio.
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const frame = requestAnimationFrame(() => root.current?.closest('[role="log"]')?.scrollTo({ top: 0 }));
    return () => cancelAnimationFrame(frame);
  }, []);
  return <AssistantHomeView rootRef={root} variant={variant} model={model} status={status} onRun={run} onOpenProposal={() => run(PROPOSAL_SUMMARY_ACTION)} />;
}
