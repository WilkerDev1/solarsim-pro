import React, { useEffect, useRef } from 'react';
import { X, MessageCircle, Trash2, Moon, Sun, UserRound, FilePlus2 } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { useSimulationStore } from '../../store/useSimulationStore';
import { useQuotationsFeature } from '../../features/application/quotationsFeature';
import { homeContextFor, homeViewActions, performHomeAction } from '../../features/assistant/homeActions';
import { HOME_ICONS } from '../../features/assistant/components/AssistantHome';
import { sessionStatus } from '../../features/session/cloudAccess';

const FOCUSABLE = 'button:not([disabled]), a[href], input:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Cajón de navegación del shell móvil: destinos, papelera, tema y cuenta. Es un diálogo modal: atrapa el foco, Escape lo
 * cierra y devuelve el foco a quien lo abrió, y lo que queda detrás pasa a `inert`. Escape aquí solo cierra el cajón: nunca
 * detiene el turno del asistente (Detener es solo su botón, F5b).
 */
export function MobileNavDrawer({ open, onClose, onOpenChat, returnFocusTo }: {
  open: boolean;
  onClose: () => void;
  /** Vuelve a la conversación (la entrada del asistente). */
  onOpenChat: () => void;
  returnFocusTo?: React.RefObject<HTMLElement>;
}) {
  const state = useSimulationStore(useShallow((s) => ({
    projects: s.projects, activeProjectId: s.activeProjectId, activeView: s.activeView, isTrashActive: s.isTrashActive, sidebarTheme: s.sidebarTheme,
    currentUser: s.syncSettings.currentUser, mobileSurface: s.mobileSurface, session: sessionStatus(s.syncSettings),
  })));
  const quotations = useQuotationsFeature();
  const dialog = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const root = dialog.current;
    if (!open || !root) return;
    // Lo de detrás no se puede enfocar ni leer mientras el cajón está abierto.
    const background = Array.from(root.parentElement?.children ?? []).filter((el) => el !== root && !el.hasAttribute('inert'));
    background.forEach((el) => el.setAttribute('inert', ''));
    root.querySelector<HTMLElement>('[data-autofocus]')?.focus();
    const target = returnFocusTo?.current;
    return () => {
      background.forEach((el) => el.removeAttribute('inert'));
      const active = document.activeElement;
      if (!active || active === document.body || root.contains(active)) target?.focus();
    };
  }, [open, returnFocusTo]);

  if (!open) return null;
  const store = () => useSimulationStore.getState();
  // Ajustes va abajo, con la cuenta.
  const destinations = homeViewActions(homeContextFor(state, quotations)).filter((action) => action.id !== 'settings');
  const trashed = state.projects.filter((p) => p.isDeleted).length;
  const dark = state.sidebarTheme === 'dark';
  const go = (action: () => void) => { action(); onClose(); };
  const current = (view: string) => state.mobileSurface === 'view' && !state.isTrashActive && state.activeView === view;

  return (
    <div
      ref={dialog}
      className="mobile-drawer"
      role="dialog"
      aria-modal="true"
      aria-label="Navegación"
      data-pdf-chrome=""
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          onClose();
          return;
        }
        if (e.key !== 'Tab') return;
        const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>(FOCUSABLE));
        if (!items.length) return;
        const first = items[0];
        const last = items[items.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }}
    >
      <div className="mobile-drawer-backdrop" onClick={onClose} aria-hidden="true" />
      <div className="mobile-drawer-panel">
        <div className="mobile-drawer-head">
          <h2>SolarSim</h2>
          <button type="button" className="mobile-topbar-button" aria-label="Cerrar menú" data-autofocus="" onClick={onClose}>
            <X size={18} aria-hidden />
          </button>
        </div>
        <nav aria-label="Destinos" className="mobile-drawer-scroll">
          <ul className="mobile-drawer-list">
            <li>
              <button type="button" aria-current={state.mobileSurface === 'chat' && !state.isTrashActive ? 'page' : undefined} onClick={() => go(onOpenChat)}>
                <MessageCircle size={18} aria-hidden />Asistente
              </button>
            </li>
            {destinations.map((action) => {
              const Icon = HOME_ICONS[action.icon];
              return (
                <li key={action.id}>
                  <button
                    type="button"
                    aria-current={action.target.kind === 'view' && current(action.target.view) ? 'page' : undefined}
                    aria-disabled={action.disabledReason ? true : undefined}
                    onClick={() => { if (performHomeAction(action, store())) onClose(); }}
                  >
                    <Icon size={18} aria-hidden />
                    <span>{action.label}{action.disabledReason && <small>{action.disabledReason}</small>}</span>
                  </button>
                </li>
              );
            })}
          </ul>
          <ul className="mobile-drawer-list">
            <li>
              <button type="button" onClick={() => go(() => store().openNewProjectModal())}>
                <FilePlus2 size={18} aria-hidden />Nueva propuesta
              </button>
            </li>
            <li>
              <button
                type="button"
                aria-current={state.isTrashActive ? 'page' : undefined}
                onClick={() => go(() => { store().setActiveView('dashboard'); store().setIsTrashActive(true); store().setMobileSurface('view'); })}
              >
                <Trash2 size={18} aria-hidden />
                <span>Papelera</span>
                {trashed > 0 && <span className="mobile-drawer-count">{trashed > 99 ? '99+' : trashed}</span>}
              </button>
            </li>
          </ul>
        </nav>
        <ul className="mobile-drawer-list mobile-drawer-foot">
          <li>
            <button type="button" role="switch" aria-checked={dark} onClick={() => store().toggleSidebarTheme()}>
              {dark ? <Moon size={18} aria-hidden /> : <Sun size={18} aria-hidden />}
              <span>Tema oscuro</span>
              <span className="mobile-drawer-switch" aria-hidden="true" />
            </button>
          </li>
          <li>
            {/* Abre el índice de Ajustes; si la sesión expiró y se siguió sin conexión, la fila lo dice. */}
            <button type="button" onClick={() => go(() => store().openSettingsModal('home'))}>
              <UserRound size={18} aria-hidden />
              <span>
                {state.currentUser?.name || 'Cuenta y ajustes'}
                {state.session === 'reauth_required'
                  ? <small data-tone="warn">Sesión expirada</small>
                  : <small>{state.currentUser ? state.currentUser.organizationName || state.currentUser.email : 'Sin sesión'}</small>}
              </span>
            </button>
          </li>
        </ul>
      </div>
    </div>
  );
}
