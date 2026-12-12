import { ACCOUNT_ERROR_CODES as CODES } from '../../../shared/accounts';
import { useSimulationStore } from '../../store/useSimulationStore';
import { restrictionText, sessionStatus } from '../session/cloudAccess';
import type { PasswordField } from './teamAccounts';

const FIELD_OF_CODE: Record<string, PasswordField> = {
  [CODES.currentPasswordRequired]: 'current', [CODES.wrongCurrentPassword]: 'current', [CODES.passwordTooShort]: 'next', [CODES.passwordUnchanged]: 'next',
};
export type PasswordOutcome = { success: true } | { success: false; message: string; field?: PasswordField };

/**
 * «Mi cuenta»: cambia la contraseña propia con `store.changePassword` (que sustituye el token de la misma cuenta) y traduce
 * el fallo a sus textos. Los de la puerta (`passwordChange.ts`) hablan de la contraseña temporal.
 */
export async function changeOwnPassword(current: string, next: string): Promise<PasswordOutcome> {
  const result = await useSimulationStore.getState().changePassword(next, current);
  if (result.success) return { success: true };
  if (result.code === CODES.rateLimited) return { success: false, message: 'Demasiados intentos. Espera unos minutos y vuelve a intentarlo; tu contraseña no cambió.' };
  if (sessionStatus(useSimulationStore.getState().syncSettings) !== 'active') return { success: false, message: restrictionText('reauth_required', 'cambiar tu contraseña').message };
  const message = result.error ?? 'No se pudo cambiar la contraseña. Inténtalo de nuevo.';
  if (result.unconfirmed) return { success: false, message: `${message} Si al reintentar la contraseña actual no sirve, prueba a iniciar sesión con la nueva.` };
  const field = result.code ? FIELD_OF_CODE[result.code] : undefined;
  return { success: false, message, ...(field ? { field } : {}) };
}
