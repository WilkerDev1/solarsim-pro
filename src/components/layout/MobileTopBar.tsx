import React, { useSyncExternalStore } from 'react';
import { Menu, MessageCircle } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { useSimulationStore } from '../../store/useSimulationStore';
import { assistantSession } from '../../features/assistant/session/assistantSession';
import { assistantBadge } from '../../features/assistant/panelState';
import { openAssistant } from '../../features/assistant/assistantEntry';
import { PROPOSAL_SUMMARY_ACTION, activeProposal, homeProposalStatus, performHomeAction } from '../../features/assistant/homeActions';
import type { MobileSurface } from '../../features/shell/shellMode';

/**
 * Barra superior del shell móvil (56 px más el área segura): menú, propuesta abierta (tocarla abre su resumen) y el botón
 * «Chat», siempre a la vista, también sobre la vista previa del PDF. «Chat» vuelve a la conversación sin cambiar la vista
 * ni la propuesta activas. Lleva `data-pdf-chrome`: nunca se imprime ni se exporta.
 */
export function MobileTopBar({ surface, menuOpen, onOpenMenu, menuButtonRef }: {
  /** Superficie que se ve ahora (`effectiveMobileSurface`). */
  surface: MobileSurface;
  menuOpen: boolean;
  onOpenMenu: () => void;
  menuButtonRef?: React.Ref<HTMLButtonElement>;
}) {
  const { projects, activeProjectId } = useSimulationStore(useShallow((s) => ({ projects: s.projects, activeProjectId: s.activeProjectId })));
  const session = assistantSession();
  const ai = useSyncExternalStore(session.subscribe, session.getState, session.getState);
  const badge = assistantBadge(ai);
  const active = activeProposal({ projects, activeProjectId });
  const project = active ? homeProposalStatus(active) : null;
  const onChat = surface === 'chat';
  return (
    <header className="mobile-topbar" data-pdf-chrome="">
      <button
        ref={menuButtonRef}
        type="button"
        className="mobile-topbar-button"
        aria-label="Abrir menú de navegación"
        aria-haspopup="dialog"
        aria-expanded={menuOpen}
        onClick={onOpenMenu}
      >
        <Menu size={22} aria-hidden />
      </button>
      {project ? (
        <button
          type="button"
          className="mobile-topbar-context"
          aria-label={`Abrir el resumen de ${project.name}`}
          onClick={() => performHomeAction(PROPOSAL_SUMMARY_ACTION, useSimulationStore.getState())}
        >
          <span className="mobile-topbar-title">{project.name}</span>
          <span className="mobile-topbar-meta">{[project.code, project.capacity].filter(Boolean).join(' · ')}</span>
        </button>
      ) : (
        <p className="mobile-topbar-context" data-empty="">
          <span className="mobile-topbar-title">SolarSim</span>
          <span className="mobile-topbar-meta">Ninguna propuesta abierta</span>
        </p>
      )}
      <button
        type="button"
        className="mobile-topbar-chat"
        aria-current={onChat ? 'page' : undefined}
        aria-label={`Chat con el asistente${badge.label ? ` (${badge.label})` : ''}`}
        onClick={() => openAssistant('dock-menu')}
      >
        <MessageCircle size={18} aria-hidden />
        Chat
        {badge.kind && <span className="mobile-topbar-badge" data-kind={badge.kind} aria-hidden="true" />}
      </button>
    </header>
  );
}
