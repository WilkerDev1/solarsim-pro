import { useSimulationStore } from '../../store/useSimulationStore';
import type { AppView } from '../../store/types';

/** El usuario decidió quedarse: el store vuelve a decir lo que se ve. La papelera es una segunda bandera junto a la vista. */
export function restoreShownView(view: AppView): void {
  useSimulationStore.getState().setActiveView(view);
  useSimulationStore.getState().setIsTrashActive(false);
}
