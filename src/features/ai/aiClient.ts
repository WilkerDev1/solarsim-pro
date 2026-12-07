// Del acceso resuelto (aiAccess.ts) al cliente del puerto. El adaptador (y con él el SDK, ~460 kB) se carga bajo demanda en
// la primera llamada: el bundle principal no lo lleva.
import { useSimulationStore } from '../../store/useSimulationStore';
import { useShallow } from 'zustand/react/shallow';
import type { LlmClient } from '../../services/llm/types';
import { AiUnavailableError, aiKeyScope, resolveAiAccess, shouldCheckOrganizationAiKey, type AiAccess } from './aiAccess';

export const currentAiAccess = (): AiAccess => resolveAiAccess(useSimulationStore.getState());

/** Acceso a la IA para pintar la interfaz (se vuelve a pintar si cambian la sesión, la organización o la clave local). */
export const useAiAccess = (): AiAccess => useSimulationStore(useShallow((s) => resolveAiAccess(s)));

/** Lo que espera una llamada con clave del dispositivo a saber si la organización ya tiene la suya. */
const ORGANIZATION_CHECK_MS = 3000;

/**
 * Acceso para una llamada: espera a saber si la organización tiene clave antes de usar la local o rendirse. También si antes
 * no la tenía: un ADMIN pudo activarla con la app abierta, y desde entonces ninguna llamada sale con la del dispositivo. Esa
 * segunda espera es corta: con el servidor caído, la clave del dispositivo sigue sirviendo. Si la cuenta cambia durante la
 * espera, lanza: lo que pidió una cuenta (audio, facturas) nunca sale con el acceso de otra.
 */
export async function ensureAiAccess(checkMs = ORGANIZATION_CHECK_MS): Promise<AiAccess> {
  const state = useSimulationStore.getState();
  const scope = aiKeyScope(state.syncSettings);
  if (shouldCheckOrganizationAiKey(state)) await state.loadOrganizationAiKey();
  else if (scope && currentAiAccess().kind === 'local') {
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([state.loadOrganizationAiKey(), new Promise<void>((resolve) => { timer = setTimeout(resolve, checkMs); })]);
    clearTimeout(timer);
  }
  if (aiKeyScope(useSimulationStore.getState().syncSettings) !== scope) throw new Error('La sesión cambió. Vuelve a intentarlo.');
  return currentAiAccess();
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
