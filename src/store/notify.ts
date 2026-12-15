import type { SimulationStore } from './types';

/** Aviso breve de la barra de estado, que se retira solo. `patch` es el cambio que anuncia, en la misma escritura. */
export function notify(set: (update: Partial<SimulationStore>) => void, message: string, ms = 3000, patch: Partial<SimulationStore> = {}) {
  set({ ...patch, saveFeedbackMessage: message });
  setTimeout(() => set({ saveFeedbackMessage: null }), ms);
}
