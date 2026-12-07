// Claves de IA de la organización, una por proveedor (ADR 0014): aquí vive solo su ESTADO (hay o no hay, versión y, para
// ADMIN, los últimos 4 caracteres), en memoria y por cuenta. `serializeSimulationStore` no lo guarda; la clave nunca pasa por
// el store.
import { AI_PROVIDERS, DEFAULT_AI_PROVIDER, type AiProvider, type OrganizationAiKeyStatus } from '../../../shared/organizationAi';
import { aiKeyScope, currentOrganizationAiKeys, type OrganizationAiKeysState } from '../../features/ai/aiAccess';
import { AiKeyRequestError, OrganizationAiKeyService, type AiKeySession } from '../../services/organizationAiKeyService';
import type { SimulationSlice } from '../types';

export interface OrganizationAiKeySlice {
  organizationAiKeys: OrganizationAiKeysState | null;
  /**
   * Consulta el estado de todos los proveedores (al entrar, al arrancar, al volver a la ventana y antes de una llamada). `fresh`: para decidir una llamada
   * no vale una consulta que ya estaba en vuelo (pudo leer «sin clave» antes de que un ADMIN la activara).
   */
  loadOrganizationAiKey: (options?: { fresh?: boolean }) => Promise<void>;
  /** ADMIN: guarda, sustituye o (con `null`) quita la clave de `provider` (Gemini si no se dice), con CAS sobre la versión que se está viendo. */
  saveOrganizationAiKey: (apiKey: string | null, provider?: AiProvider) => Promise<{ success: boolean; error?: string }>;
}

export const createOrganizationAiKeySlice: SimulationSlice<OrganizationAiKeySlice> = (set, get) => {
  /** `justSent`: salió en este mismo instante; las llamadas simultáneas la comparten. */
  let loading: { scope: string; token: string; promise: Promise<void>; justSent: boolean } | null = null;
  /** Orden de salida de las consultas: la respuesta de una anterior a la última que contestó (o a un guardado) no cuenta. */
  let sentCount = 0;
  let appliedOrder = 0;
  const session = (): (AiKeySession & { scope: string }) | null => {
    const { syncSettings } = get();
    const scope = aiKeyScope(syncSettings);
    return scope && syncSettings.authToken
      ? { scope, serverUrl: syncSettings.serverUrl, token: syncSettings.authToken, organizationId: syncSettings.currentUser!.organizationId }
      : null;
  };
  const isCurrent = (scope: string) => session()?.scope === scope;
  return {
    organizationAiKeys: null,
    loadOrganizationAiKey: ({ fresh = false } = {}) => {
      const current = session();
      if (!current) return Promise.resolve();
      if (loading?.scope === current.scope && loading.token === current.token && (!fresh || loading.justSent)) return loading.promise;
      const { scope } = current;
      const order = ++sentCount;
      const promise = (async () => {
        // Un estado ya conocido se conserva mientras se refresca: la interfaz no parpadea.
        if (!currentOrganizationAiKeys(get())?.statuses) set({ organizationAiKeys: { scope, state: 'loading' } });
        let next: OrganizationAiKeysState;
        let answered = true;
        try {
          next = { scope, state: 'ready', statuses: await OrganizationAiKeyService.statusAll(current) };
        } catch (error) {
          const known = currentOrganizationAiKeys(get())?.statuses;
          answered = error instanceof AiKeyRequestError && error.unsupported;
          next = answered ? { scope, state: 'unsupported' } : { scope, state: known ? 'ready' : 'error', ...(known ? { statuses: known } : {}) };
        }
        if (order < appliedOrder || !isCurrent(scope)) return;
        // La versión solo sube: una lectura que salió antes de guardar no pisa el resultado de guardar.
        const known = currentOrganizationAiKeys(get())?.statuses;
        if (next.statuses && known) for (const provider of AI_PROVIDERS) if (next.statuses[provider].version < known[provider].version) next.statuses[provider] = known[provider];
        // Un fallo de red no es una respuesta: no descarta la de otra consulta.
        if (answered) appliedOrder = order;
        set({ organizationAiKeys: next });
      })().finally(() => { if (loading?.promise === promise) loading = null; });
      const sent = { scope, token: current.token, promise, justSent: true };
      loading = sent;
      queueMicrotask(() => { sent.justSent = false; });
      return promise;
    },
    saveOrganizationAiKey: async (apiKey, provider = DEFAULT_AI_PROVIDER) => {
      const current = session();
      const known = currentOrganizationAiKeys(get())?.statuses;
      if (!current || !known) return { success: false, error: 'Inicia sesión y espera a que se compruebe la clave de la organización.' };
      const { scope } = current;
      const adopt = (status: OrganizationAiKeyStatus) =>
        set({ organizationAiKeys: { scope, state: 'ready', statuses: { ...(currentOrganizationAiKeys(get())?.statuses ?? known), [provider]: status } } });
      try {
        const status = apiKey === null
          ? await OrganizationAiKeyService.remove(current, known[provider].version, provider)
          : await OrganizationAiKeyService.save(current, apiKey, known[provider].version, provider);
        if (!isCurrent(scope)) return { success: false, error: 'La sesión cambió.' };
        appliedOrder = ++sentCount;
        adopt(status);
        return { success: true };
      } catch (error) {
        if (!isCurrent(scope)) return { success: false, error: 'La sesión cambió.' };
        // Un conflicto trae el estado real: el siguiente intento parte de él, con el administrador avisado.
        if (error instanceof AiKeyRequestError && error.current) adopt(error.current);
        return { success: false, error: error instanceof Error ? error.message : 'No se pudo guardar la clave.' };
      }
    },
  };
};
