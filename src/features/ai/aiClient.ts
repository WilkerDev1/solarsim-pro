// Del acceso resuelto (aiAccess.ts) al cliente del puerto. El adaptador (y con él el SDK, ~460 kB) se carga bajo demanda en
// la primera llamada: el bundle principal no lo lleva.
import { useSimulationStore } from '../../store/useSimulationStore';
import { useShallow } from 'zustand/react/shallow';
import type { LlmClient } from '../../services/llm/types';
import { AiUnavailableError, aiKeyScope, resolveAiAccess, shouldCheckOrganizationAiKey, type AiAccess } from './aiAccess';

export const currentAiAccess = (): AiAccess => resolveAiAccess(useSimulationStore.getState());

/** Acceso a la IA para pintar la interfaz (se vuelve a pintar si cambian la sesión, la organización o la clave local). */
export const useAiAccess = (): AiAccess => useSimulationStore(useShallow((s) => resolveAiAccess(s)));

/**
 * Acceso para una llamada: espera a saber si la organización tiene clave antes de usar la local o rendirse. Si la cuenta
 * cambia durante la espera, lanza: lo que pidió una cuenta (audio, facturas) nunca sale con el acceso de otra.
 */
export async function ensureAiAccess(): Promise<AiAccess> {
  const state = useSimulationStore.getState();
  if (shouldCheckOrganizationAiKey(state)) {
    const scope = aiKeyScope(state.syncSettings);
    await state.loadOrganizationAiKey();
    if (aiKeyScope(useSimulationStore.getState().syncSettings) !== scope) throw new Error('La sesión cambió. Vuelve a intentarlo.');
  }
  const access = currentAiAccess();
  // Con sesión y clave del dispositivo: un ADMIN pudo activar la de la organización con la app abierta. Se pregunta en
  // segundo plano, sin retrasar esta llamada; la siguiente ya usa la de la organización.
  if (access.kind === 'local' && aiKeyScope(state.syncSettings)) void state.loadOrganizationAiKey();
  return access;
}

export async function createAiClient(access: AiAccess): Promise<LlmClient> {
  if (access.kind === 'none') throw new AiUnavailableError(access);
  const { createGeminiLlmClient } = await import('../../services/llm/geminiAdapter');
  if (access.kind === 'local') return createGeminiLlmClient({ apiKey: access.apiKey });
  const { organizationProxyOptions } = await import('../../services/llm/organizationProxy');
  const sync = () => useSimulationStore.getState().syncSettings;
  return createGeminiLlmClient(organizationProxyOptions({
    serverUrl: sync().serverUrl,
    admin: access.admin,
    // En cada petición: el token vigente (también el renovado a mitad de un turno), solo si la cuenta es la misma.
    token: () => (aiKeyScope(sync()) === access.scope ? sync().authToken : null),
    onKeyUnavailable: () => void useSimulationStore.getState().loadOrganizationAiKey(),
  }));
}

/** Cliente para los escáneres y Ajustes; lanza `AiUnavailableError` con el motivo si no hay camino. */
export const openAiClient = async (): Promise<LlmClient> => createAiClient(await ensureAiAccess());
