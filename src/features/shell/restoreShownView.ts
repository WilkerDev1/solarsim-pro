import { useSimulationStore } from '../../store/useSimulationStore';
import type { AppView } from '../../store/types';
import { allowedView } from '../session/viewAccess';

/**
 * El usuario decidió quedarse: el store vuelve a decir lo que se ve. La papelera es una segunda bandera junto a la vista.
 * Una vista de un módulo que la cuenta ya no ve (ADR 0016) vuelve a Inicio.
 */
export function restoreShownView(view: AppView): void {
  const state = useSimulationStore.getState();
  state.setActiveView(allowedView(view, state.syncSettings.currentUser));
  state.setIsTrashActive(false);
}

/**
 * La vista activa (persistida o pedida por cualquier acceso) de un módulo sin acceso vuelve a Inicio; sin Propuestas, la
 * papelera también se cierra. Solo cambia la vista: no toca datos ni la propuesta o cotización abierta.
 */
export function enforceViewAccess(): void {
  const state = useSimulationStore.getState();
  const user = state.syncSettings.currentUser;
  const view = allowedView(state.activeView, user);
  if (view !== state.activeView) state.setActiveView(view);
  if (state.isTrashActive && allowedView('project-hub', user) !== 'project-hub') state.setIsTrashActive(false);
}
