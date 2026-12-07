import React, { useEffect, useId, useRef, useState } from 'react';
import {
  LayoutGrid, Sun, FileText, ReceiptText, Users, Building2, Boxes, Settings, FilePlus2, ScanLine, Tags, FileDown, Link2, ChevronRight, Paperclip, Lightbulb,
  type LucideIcon,
} from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { useSimulationStore } from '../../../store/useSimulationStore';
import { useQuotationsFeature } from '../../application/quotationsFeature';
import {
  PROPOSAL_SUMMARY_ACTION, homeModel, performHomeAction, type HomeAction, type HomeIcon, type HomeModel,
} from '../homeActions';

// Portada del asistente con la conversación vacía. En el panel acoplado o flotante de escritorio y Electron (`panel`): saludo,
// Orbe Solar (estático), titular, propuesta abierta y fichas de acciones rápidas, con las sugerencias aparte
// (`AssistantHomePrompts`), sobre el compositor. En el shell móvil (`screen`) es la pantalla principal y cabe entera sin
// desplazar: orbe pequeño, una sola frase y las acciones rápidas en píldoras, con la factura y las sugerencias («Ideas»)
// entre ellas. Allí no repite la propuesta abierta (está en la barra superior) ni los accesos a vistas (están en el cajón).
// Todo sale de `homeActions.ts`; aquí solo se pinta. Estilos en `agentPanels.css` y `mobileAgent.css`.

export const HOME_ICONS: Readonly<Record<HomeIcon, LucideIcon>> = {
  proposals: LayoutGrid, simulator: Sun, document: FileText, quotations: ReceiptText, clients: Users, company: Building2, catalog: Boxes,
  settings: Settings, new: FilePlus2, datasheet: ScanLine, prices: Tags, pdf: FileDown, link: Link2,
};

/**
 * Orbe Solar: esfera translúcida perlada con núcleo cálido. SVG puro y completamente estático (sin animación: no simula
 * actividad); los colores salen de los tokens `--chat-orb-*` y `--chat-ember`.
 */
export function SolarOrb() {
  const id = `orb${useId().replace(/[^a-zA-Z0-9]/g, '')}`;
  return (
    <div className="assistant-orb" aria-hidden="true">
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

export interface HomePrompts { suggestions: readonly string[]; hasProposal: boolean; onPick: (text: string) => void; onAttach: () => void }

const quickLabel = (action: HomeAction) => (action.disabledReason ? `${action.label}. ${action.disabledReason}` : action.label);

/** Pantalla principal del shell móvil: una frase y píldoras. */
function HomeScreen({ model, onRun, prompts, rootRef }: { model: HomeModel; onRun: (action: HomeAction) => void; prompts?: HomePrompts; rootRef?: React.Ref<HTMLDivElement> }) {
  const [ideas, setIdeas] = useState(false);
  const ideasId = useId();
  return (
    <div className="assistant-home" data-variant="screen" ref={rootRef}>
      <SolarOrb />
      <h3 className="assistant-home-headline">{model.greeting}. <span>¿Qué preparamos hoy?</span></h3>
      <ul className="assistant-home-pills" aria-label="Acciones rápidas">
        {model.quick.map((action) => {
          const Icon = HOME_ICONS[action.icon];
          return (
            <li key={action.id}>
              <button type="button" className="assistant-home-pill" aria-label={quickLabel(action)} aria-disabled={action.disabledReason ? true : undefined} onClick={() => onRun(action)}>
                <Icon size={15} aria-hidden />{action.short ?? action.title ?? action.label}
              </button>
            </li>
          );
        })}
        {prompts && (
          <>
            <li>
              <button type="button" className="assistant-home-pill" onClick={prompts.onAttach}>
                <Paperclip size={15} aria-hidden />{prompts.hasProposal ? 'Adjuntar factura' : 'Crear desde factura'}
              </button>
            </li>
            <li>
              <button type="button" className="assistant-home-pill" aria-expanded={ideas} aria-controls={ideas ? ideasId : undefined} onClick={() => setIdeas((value) => !value)}>
                <Lightbulb size={15} aria-hidden />Ideas
              </button>
            </li>
          </>
        )}
      </ul>
      {prompts && ideas && (
        <ul className="assistant-home-ideas" id={ideasId} aria-label="Sugerencias">
          {prompts.suggestions.map((text) => <li key={text}><button type="button" onClick={() => prompts.onPick(text)}>{text}</button></li>)}
        </ul>
      )}
    </div>
  );
}

/** Presentación pura de la portada (las suites la pintan con un `HomeModel`). */
export function AssistantHomeView({ model, onRun, onOpenProposal, rootRef, variant = 'screen', prompts }: {
  rootRef?: React.Ref<HTMLDivElement>;
  /** `screen`: pantalla principal del shell móvil; `panel`: panel del asistente de escritorio y Electron. */
  variant?: 'screen' | 'panel';
  model: HomeModel;
  onRun: (action: HomeAction) => void;
  onOpenProposal: () => void;
  /** Solo `screen`: la factura y las sugerencias van dentro de la portada. */
  prompts?: HomePrompts;
}) {
  if (variant === 'screen') return <HomeScreen model={model} onRun={onRun} prompts={prompts} rootRef={rootRef} />;
  const { proposal, quick } = model;
  return (
    <div className="assistant-home" data-variant={variant} ref={rootRef}>
      <header className="assistant-home-greeting">
        <h3>{model.greeting}</h3>
      </header>

      <div className="assistant-home-hero">
        <SolarOrb />
        <p className="assistant-home-headline">¿Qué preparamos <span>hoy?</span></p>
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
                  aria-label={quickLabel(action)}
                  aria-disabled={action.disabledReason ? true : undefined}
                  onClick={() => onRun(action)}
                >
                  <span className="assistant-home-card-icon"><Icon size={18} aria-hidden /></span>
                  <span className="assistant-home-card-title">{action.title ?? action.label}</span>
                </button>
              </li>
            );
          })}
        </ul>
      </section>
    </div>
  );
}

/** Sugerencias flotantes sobre el compositor (portada del panel de escritorio): pulsar una rellena el mensaje para ajustarlo antes de enviarlo. */
export function AssistantHomePrompts({ suggestions, hasProposal, onPick, onAttach }: HomePrompts) {
  return (
    <nav className="assistant-prompt-strip" aria-label="Sugerencias">
      <ul>
        <li><button type="button" onClick={onAttach}><Paperclip size={15} aria-hidden />{hasProposal ? 'Adjuntar una factura' : 'Crear desde una factura'}</button></li>
        {suggestions.map((text) => <li key={text}><button type="button" onClick={() => onPick(text)}>{text}</button></li>)}
      </ul>
    </nav>
  );
}

export function AssistantHome({ variant = 'screen', prompts }: { variant?: 'screen' | 'panel'; prompts?: HomePrompts }) {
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
  return <AssistantHomeView rootRef={root} variant={variant} prompts={prompts} model={model} onRun={run} onOpenProposal={() => run(PROPOSAL_SUMMARY_ACTION)} />;
}
