import { ACCOUNT_ERROR_CODES as CODES } from '../../../shared/accounts';
import { clearInvalidToken } from '../../services/syncService';
import { TeamAccountsService } from '../../services/teamAccountsService';
import { useSimulationStore } from '../../store/useSimulationStore';
import { restrictionText } from '../session/cloudAccess';
import { accountContext, operationError } from './accountOperations';
import type { PasswordField } from './teamAccounts';

const FIELD_OF_CODE: Record<string, PasswordField> = {
  [CODES.currentPasswordRequired]: 'current', [CODES.wrongCurrentPassword]: 'current', [CODES.passwordTooShort]: 'next', [CODES.passwordUnchanged]: 'next',
};
export type PasswordOutcome = { success: true } | { success: false; message: string; field?: PasswordField; session?: boolean };

/**
 * Cambia la contraseña propia. El cambio invalida todas las sesiones de la cuenta y el token devuelto es el único que
 * vale: sustituye al guardado de la misma cuenta, aunque otra petición haya visto morir el anterior mientras tanto.
 */
export async function changeOwnPassword(current: string, next: string): Promise<PasswordOutcome> {
  const ctx = accountContext();
  const user = useSimulationStore.getState().syncSettings.currentUser;
  if (!ctx || !user) return { success: false, message: restrictionText('signed_out', 'cambiar tu contraseña').message, session: true };
  const result = await TeamAccountsService.changePassword(ctx.serverUrl, ctx.token, current, next);
  if (!result.ok) {
    if (result.code === CODES.rateLimited) return { success: false, message: 'Demasiados intentos. Espera unos minutos y vuelve a intentarlo; tu contraseña no cambió.' };
    const { message, session } = operationError(result, 'cambiar tu contraseña');
    if (result.unconfirmed) return { success: false, message: `${message} Si al reintentar la contraseña actual no sirve, prueba a iniciar sesión con la nueva.` };
    return { success: false, message, ...(session ? { session } : {}), ...(result.code && FIELD_OF_CODE[result.code] ? { field: FIELD_OF_CODE[result.code] } : {}) };
  }
  const store = useSimulationStore.getState();
  const now = store.syncSettings;
  if (now.serverUrl !== ctx.serverUrl || now.currentUser?.id !== user.id || now.currentUser.organizationId !== user.organizationId)
    return { success: false, message: 'La contraseña cambió, pero la sesión de este equipo es de otra cuenta. Vuelve a iniciar sesión.' };
  await clearInvalidToken(ctx.serverUrl, result.token);
  if (now.authToken !== result.token) store.setSyncSettings({ authToken: result.token });
  if (store.reauthPrompt.open) useSimulationStore.setState({ reauthPrompt: { open: false, dismissedKey: null } });
  return { success: true };
}
