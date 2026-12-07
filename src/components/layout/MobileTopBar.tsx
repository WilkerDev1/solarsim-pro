import React, { useSyncExternalStore } from 'react';
import { Menu, MessageCircle } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { useSimulationStore } from '../../store/useSimulationStore';
import { assistantSession } from '../../features/assistant/session/assistantSession';
import { assistantBadge } from '../../features/assistant/panelState';
import { useAiAccess } from '../../features/ai/aiClient';
import { aiReady } from '../../features/ai/aiAccess';
import { openAssistant } from '../../features/assistant/assistantEntry';
import { PROPOSAL_SUMMARY_ACTION, activeProposal, homeProposalStatus, performHomeAction } from '../../features/assistant/homeActions';
import type { MobileSurface } from '../../features/shell/shellMode';

/**
 * Barra superior del shell móvil (48 px más el área segura), la única cabecera: menú y propuesta abierta (tocarla abre su
 * resumen). Fuera del chat lleva además el botón «Chat», siempre a la vista, también sobre la vista previa del PDF: vuelve a
 * la conversación sin cambiar la vista ni la propuesta activas. En el chat sobra, y su sitio lo ocupan «Nueva conversación» y
 * «Más opciones» del panel (`.assistant-fullscreen .assistant-widget-header`, colocada sobre esta fila por `mobileAgent.css`).
 * Sin propuesta abierta muestra la identidad del agente («SolarSim IA») con su estado real (En línea, Trabajando…, IA sin
 * configurar). Lleva `data-pdf-chrome`: nunca se imprime ni se exporta.
 */
export function MobileTopBar({ surface, menuOpen, onOpenMenu, menuButtonRef }: {
  /** Superficie que se ve ahora (`effectiveMobileSurface`). */
  surface: MobileSurface;
  menuOpen: boolean;
  onOpenMenu: () => void;
  menuButtonRef?: React.Ref<HTMLButtonElement>;
}) {
  const { projects, activeProjectId } = useSimulationStore(useShallow((s) => ({ projects: s.projects, activeProjectId: s.activeProjectId })));
  const ready = aiReady(useAiAccess());
  const session = assistantSession();
  const ai = useSyncExternalStore(session.subscribe, session.getState, session.getState);
  const badge = assistantBadge(ai);
  const active = activeProposal({ projects, activeProjectId });
  const project = active ? homeProposalStatus(active) : null;
  const onChat = surface === 'chat';
  // Estado REAL del agente: trabajando (turno en curso), en línea (IA configurada) o sin configurar.
  const agentState = ai.busy ? 'working' : ready ? 'online' : 'idle';
  const agentStatus = agentState === 'working' ? 'Trabajando…' : agentState === 'online' ? 'En línea' : 'IA sin configurar';
  return (
    <header className="mobile-topbar" data-pdf-chrome="" data-surface={surface}>
      <button
        ref={menuButtonRef}
        type="button"
        className="mobile-topbar-button"
        aria-label="Abrir menú de navegación"
        aria-haspopup="dialog"
        aria-expanded={menuOpen}
        onClick={onOpenMenu}
      >
        <Menu size={20} aria-hidden />
      </button>
      {project ? (
        <button
          type="button"
          className="mobile-topbar-context"
          aria-label={`Abrir el resumen de ${project.name}`}
          onClick={() => performHomeAction(PROPOSAL_SUMMARY_ACTION, useSimulationStore.getState())}
        >
          <span>
            <span className="mobile-topbar-title">{project.name}</span>
            {onChat && ai.busy ? (
              <span className="mobile-topbar-meta"><i className="mobile-topbar-dot" data-state="working" aria-hidden="true" /><span>Trabajando…</span></span>
            ) : (
              <span className="mobile-topbar-meta">
                <span>{[project.code, project.capacity].filter(Boolean).join(' · ')}</span>
                {project.incomplete && <span className="mobile-topbar-warn" title={project.completeness}>Incompleta</span>}
              </span>
            )}
          </span>
        </button>
      ) : (
        // Sin propuesta abierta: la identidad del agente con su estado real.
        <p className="mobile-topbar-context" data-empty="">
          <span className="mobile-topbar-orb" aria-hidden="true" />
          <span>
            <span className="mobile-topbar-title">SolarSim IA</span>
            <span className="mobile-topbar-meta"><i className="mobile-topbar-dot" data-state={agentState} aria-hidden="true" /><span>{agentStatus}</span></span>
          </span>
        </p>
      )}
      {!onChat && (
        <button
          type="button"
          className="mobile-topbar-chat"
          aria-label={`Chat con el asistente${badge.label ? ` (${badge.label})` : ''}`}
          onClick={() => openAssistant('dock-menu')}
        >
          <MessageCircle size={16} aria-hidden />
          Chat
          {badge.kind && <span className="mobile-topbar-badge" data-kind={badge.kind} aria-hidden="true" />}
        </button>
      )}
    </header>
  );
}
