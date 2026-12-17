/**
 * Permisos por módulo de la cuenta en este equipo (ADR 0016): ajusta la caché del espacio cuando cambian
 * (`permissionScope.ts`) y atiende el 403 `module_forbidden` de la API volviendo a pedir la sesión.
 */
import { registerModuleForbiddenListener } from '../../services/sessionEvents';
import { serverBase } from '../../services/clientVersionGate';
import { flushPersistedState } from '../persistence/persistFlush';
import { workspaceScope } from '../sync/organizationWorkspace';
import { applyPermissionScope, restrictedArchiveText, type PermissionScopeResult, type RestrictedArchives } from '../sync/permissionScope';
import type { SimulationSlice } from '../types';

export interface ModulePermissionsSlice {
  /** Trabajo sin enviar de módulos que la cuenta perdió, por espacio y cuenta: oculto, persistido, nunca enviado. */
  restrictedArchive: RestrictedArchives;
  /**
   * Ajusta la caché del espacio a los permisos de `currentUser`: aparta y elimina lo que ya no ve y devuelve lo apartado
   * de lo que recupera. Sin sesión (modo local) no hace nada. Idempotente.
   */
  applyModulePermissions: () => PermissionScopeResult | null;
}

/** Entre dos comprobaciones por `module_forbidden` (varias rutas pueden responderlo en la misma pasada). */
const FORBIDDEN_RECHECK_MS = 5_000;

export const createModulePermissionsSlice: SimulationSlice<ModulePermissionsSlice> = (set, get) => {
  let lastRecheck = 0;
  registerModuleForbiddenListener((origin) => {
    const { syncSettings } = get() ?? {};
    if (!syncSettings?.authToken || origin.token !== syncSettings.authToken || origin.serverUrl !== serverBase(syncSettings.serverUrl)) return;
    const now = Date.now();
    if (now - lastRecheck < FORBIDDEN_RECHECK_MS) return;
    lastRecheck = now;
    void get().validateSession().catch(() => undefined);
  });

  return {
    restrictedArchive: {},
    applyModulePermissions: () => {
      const state = get();
      const user = state.syncSettings.currentUser;
      if (!user) return null;
      const result = applyPermissionScope(state, { scope: workspaceScope(state.syncSettings), accountId: user.id, subject: user, now: new Date().toISOString() });
      // El historial local de enlaces publicados nombra propuestas y clientes: se olvida con ellas.
      if (result.hidden.includes('proposals')) void import('../../services/shareProposalService').then(({ ShareProposalService }) => ShareProposalService.forgetScopedHistory()).catch(() => undefined);
      if (!Object.keys(result.patch).length) return result;
      set({
        ...result.patch,
        ...(result.archived ? { syncFeedbackMessage: restrictedArchiveText(result.archived) } : {}),
      });
      flushPersistedState();
      return result;
    },
  };
};
