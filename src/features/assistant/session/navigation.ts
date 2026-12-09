/** Navegación de la sesión del asistente: abrir propuestas y cambiar de vista (puertos `openProposal` y `navigate` de F3a). */
import { useSimulationStore } from '../../../store/useSimulationStore';
import type { NavigationEffect, ProposalView } from '../../agentTools/appAssistant/ports';

const store = () => useSimulationStore.getState();

/**
 * Shell móvil: una navegación pedida al asistente enseña la vista (`mobileSurface` → `view`); «Chat» vuelve a la
 * conversación, que nunca se pierde. En escritorio la superficie no se usa. Ajustes es un modal: no cambia de superficie.
 */
function showNavigatedView(): void {
  if (store().mobileSurface !== 'view') store().setMobileSurface('view');
}

/** Abre la propuesta en la vista pedida sin tocar la superficie móvil (la creación la abre en segundo plano). */
export function openProposalView({ proposalId, view }: { proposalId: string; view: ProposalView }): void {
  const s = store();
  s.setActiveProject(proposalId, view === 'simulator' ? 'simulator' : 'project-hub');
  if (view === 'pdf-preview') s.setActiveView('pdf-preview');
}

/** Abre una propuesta en la vista pedida (puerto `openProposal`): la navegación es la de la lista de propuestas. */
export function navigateToProposal(input: { proposalId: string; view: ProposalView }): void {
  openProposalView(input);
  showNavigatedView();
}

/**
 * Aplica una navegación ya validada (`resolveNavigation`, puerto `navigate`). Solo cambia la vista: la conversación vive en
 * esta sesión (fuera de React) y la propuesta activa se conserva salvo que el efecto traiga otra. Una vista de propuesta
 * sobre la ya activa no la reactiva (su diario de deshacer sigue igual), también al entrar o salir del documento.
 */
export function applyNavigationEffect(effect: NavigationEffect): void {
  applyNavigation(effect);
  if (effect.view !== 'settings') showNavigatedView();
}

function applyNavigation(effect: NavigationEffect): void {
  const s = store();
  const leaveTrash = () => { if (store().isTrashActive) store().setIsTrashActive(false); };
  switch (effect.view) {
    case 'simulator': case 'project-hub': case 'pdf-preview':
      leaveTrash();
      if (effect.proposalId && effect.proposalId !== s.activeProjectId) s.setActiveProject(effect.proposalId, effect.view === 'pdf-preview' ? 'project-hub' : effect.view);
      if (store().activeView !== effect.view) store().setActiveView(effect.view);
      return;
    case 'trash': s.setActiveView('dashboard'); s.setIsTrashActive(true); return;
    case 'settings': s.openSettingsModal(effect.settingsTab ?? s.settingsActiveTab); return;
    case 'quotation-editor': leaveTrash(); s.openQuotation(effect.quotationId!); return;
    case 'quotation-library': leaveTrash(); s.openQuotationLibrary(); return;
    default: leaveTrash(); s.setActiveView(effect.view);
  }
}
