// Del acceso resuelto (aiAccess.ts) al cliente del puerto. El adaptador de cada proveedor (y con él su SDK) se carga bajo
// demanda en la primera llamada: el bundle principal no lleva ninguno. Sin `provider`, el activo en Ajustes.
import { useSimulationStore } from '../../store/useSimulationStore';
import { useShallow } from 'zustand/react/shallow';
import type { AiProvider } from '../../../shared/organizationAi';
import type { LlmClient } from '../../services/llm/types';
import type { OrganizationProxySession } from '../../services/llm/organizationProxy';
import { accessHold } from '../session/accessGate';
import { AiUnavailableError, aiKeyScope, resolveAiAccess, shouldCheckOrganizationAiKey, type AiAccess } from './aiAccess';

export const currentAiAccess = (provider?: AiProvider): AiAccess => resolveAiAccess(useSimulationStore.getState(), provider);

/** Acceso a la IA para pintar la interfaz (se vuelve a pintar si cambian la sesión, la organización o la clave local). */
export const useAiAccess = (provider?: AiProvider): AiAccess => useSimulationStore(useShallow((s) => resolveAiAccess(s, provider)));

/** Lo que espera una llamada con clave del dispositivo a saber si la organización ya tiene la suya. */
const ORGANIZATION_CHECK_MS = 3000;

/**
 * Acceso para una llamada: sin la clave de la organización ya activa, pregunta por ella (consulta propia, no una que ya estuviera en
 * vuelo) antes de usar la local o rendirse. Dos esperas: si en esta sesión aún no se sabe nada, hasta que la consulta conteste o venza (8 s por intento, el plazo de
 * `OrganizationAiKeyService`); si ya se supo que no había, o la consulta anterior falló, como mucho `checkMs`: un ADMIN pudo activarla
 * con la app abierta, pero con el servidor caído la clave del dispositivo sigue sirviendo. Si la cuenta cambia durante la
 * espera, lanza: lo que pidió una cuenta (audio, facturas) nunca sale con el acceso de otra. El proveedor es el del momento de
 * la llamada, aunque se cambie en Ajustes durante la espera: quien llama ya eligió el modelo. Con la puerta puesta (contraseña
 * temporal, cuenta suspendida) no hay acceso, tampoco con la clave del dispositivo, y no se pregunta nada.
 */
export async function ensureAiAccess(checkMs = ORGANIZATION_CHECK_MS, requested?: AiProvider): Promise<AiAccess> {
  const state = useSimulationStore.getState();
  const provider = requested ?? state.aiProvider;
  const held = heldAccess(provider);
  if (held) return held;
  const scope = aiKeyScope(state.syncSettings);
  if (shouldCheckOrganizationAiKey(state, provider)) await state.loadOrganizationAiKey({ fresh: true });
  else if (scope && currentAiAccess(provider).kind === 'local') {
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([state.loadOrganizationAiKey({ fresh: true }), new Promise<void>((resolve) => { timer = setTimeout(resolve, checkMs); })]);
    clearTimeout(timer);
  }
  if (aiKeyScope(useSimulationStore.getState().syncSettings) !== scope) throw new Error('La sesión cambió. Vuelve a intentarlo.');
  return heldAccess(provider) ?? currentAiAccess(provider);
}

const heldAccess = (provider: AiProvider): AiAccess | null => {
  const hold = accessHold(useSimulationStore.getState());
  return hold && { provider, kind: 'none', reason: hold.code === 'password_change_required' ? hold.code : 'unavailable', message: hold.message };
};

/** Sesión con que el proxy autentica cada petición del cliente. */
function proxySession(access: Extract<AiAccess, { kind: 'organization' }>): OrganizationProxySession {
  const sync = () => useSimulationStore.getState().syncSettings;
  return {
    serverUrl: sync().serverUrl,
    admin: access.admin,
    // En cada petición: el token vigente (también el renovado a mitad de un turno), solo si la cuenta es la misma.
    token: () => (aiKeyScope(sync()) === access.scope ? sync().authToken : null),
    onKeyUnavailable: () => void useSimulationStore.getState().loadOrganizationAiKey(),
  };
}

export async function createAiClient(access: AiAccess): Promise<LlmClient> {
  if (access.kind === 'none') throw new AiUnavailableError(access);
  if (access.provider === 'anthropic') {
    const { createAnthropicLlmClient } = await import('../../services/llm/anthropicAdapter');
    if (access.kind === 'local') return createAnthropicLlmClient({ apiKey: access.apiKey });
    const { anthropicOrganizationProxyOptions } = await import('../../services/llm/organizationProxy');
    return createAnthropicLlmClient(anthropicOrganizationProxyOptions(proxySession(access)));
  }
  const { createGeminiLlmClient } = await import('../../services/llm/geminiAdapter');
  if (access.kind === 'local') return createGeminiLlmClient({ apiKey: access.apiKey });
  const { organizationProxyOptions } = await import('../../services/llm/organizationProxy');
  return createGeminiLlmClient(organizationProxyOptions(proxySession(access)));
}

/** Cliente para los escáneres y Ajustes; lanza `AiUnavailableError` con el motivo si no hay camino. */
export const openAiClient = async (provider?: AiProvider): Promise<LlmClient> => createAiClient(await ensureAiAccess(undefined, provider));
