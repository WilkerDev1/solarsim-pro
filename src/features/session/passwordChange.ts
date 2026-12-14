/**
 * Cambio obligatorio de la contraseña temporal (puro): reglas que se enseñan mientras se escribe, validación antes de
 * enviar y errores de `POST /api/auth/password` por `code` (shared/accounts.ts). Ver docs/WEB_RUNTIME.md.
 */
import { ACCOUNT_ERROR_CODES, PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from '../../../shared/accounts';

export type PasswordField = 'current' | 'next' | 'repeat';
export interface PasswordProblem { field: PasswordField; message: string }

const UNCHANGED_TEXT = 'Elige una contraseña distinta de la temporal.';
const TOO_SHORT_TEXT = `La contraseña debe tener al menos ${PASSWORD_MIN_LENGTH} caracteres.`;
const CURRENT_REQUIRED_TEXT = 'Escribe la contraseña temporal que te dieron.';

/** Estado de cada regla visible. `isCurrent` dice si un texto es la contraseña temporal, sin exponerla. */
export function passwordRules(next: string, isCurrent: (value: string) => boolean): { length: boolean; different: boolean } {
  return { length: next.length >= PASSWORD_MIN_LENGTH && next.length <= PASSWORD_MAX_LENGTH, different: !!next && !isCurrent(next) };
}

/** Primer problema del formulario en el orden de los campos, o `null`. `current` solo si el campo se muestra. */
export function validateNewPassword(input: { next: string; repeat: string; current?: string; isCurrent: (value: string) => boolean }): PasswordProblem | null {
  if (input.current !== undefined && !input.current) return { field: 'current', message: CURRENT_REQUIRED_TEXT };
  if (input.next.length < PASSWORD_MIN_LENGTH) return { field: 'next', message: TOO_SHORT_TEXT };
  if (input.next.length > PASSWORD_MAX_LENGTH) return { field: 'next', message: `La contraseña puede tener hasta ${PASSWORD_MAX_LENGTH} caracteres.` };
  if (input.isCurrent(input.next)) return { field: 'next', message: UNCHANGED_TEXT };
  if (input.next !== input.repeat) return { field: 'repeat', message: 'Las contraseñas no coinciden.' };
  return null;
}

/** El navegador solo deja leer `Retry-After` desde el mismo origen; sin él, «unos minutos». */
function waitText(seconds?: number): string {
  if (!seconds || !Number.isFinite(seconds) || seconds <= 0) return 'unos minutos';
  const minutes = Math.ceil(seconds / 60);
  return minutes === 1 ? '1 minuto' : `${minutes} minutos`;
}

/** Respuesta de error de la API → campo y texto. Se ramifica por `code`, nunca por el texto. */
export function passwordChangeError(result: { code?: string; error?: string; retryAfterSeconds?: number }): { field: PasswordField | 'form'; message: string } {
  switch (result.code) {
    case ACCOUNT_ERROR_CODES.currentPasswordRequired: return { field: 'current', message: CURRENT_REQUIRED_TEXT };
    case ACCOUNT_ERROR_CODES.wrongCurrentPassword: return { field: 'current', message: 'La contraseña temporal no es correcta. Si te dieron otra, usa la más reciente.' };
    case ACCOUNT_ERROR_CODES.passwordTooShort: return { field: 'next', message: result.error || TOO_SHORT_TEXT };
    case ACCOUNT_ERROR_CODES.passwordUnchanged: return { field: 'next', message: UNCHANGED_TEXT };
    case ACCOUNT_ERROR_CODES.rateLimited: return { field: 'form', message: `Demasiados intentos. Espera ${waitText(result.retryAfterSeconds)} y vuelve a intentarlo; tu contraseña no cambió.` };
    default: return { field: 'form', message: result.error || 'No se pudo cambiar la contraseña. Inténtalo de nuevo.' };
  }
}

export const PASSWORD_OFFLINE_TEXT = 'Sin conexión: para cambiar la contraseña necesitas internet.';
/** Entrar sin red en un equipo ya configurado: la puerta tras cerrar sesión y `TemporarySignInCard` (la credencial murió antes de cambiar la temporal). */
export const SIGN_IN_OFFLINE_TEXT = 'Sin conexión: para iniciar sesión necesitas internet.';
export const TEMPORARY_SIGN_IN_WHY_TEXT = 'Usa la contraseña temporal más reciente que te dio un administrador o, si ya la cambiaste en otro equipo, la tuya. Hasta entonces no se pueden abrir los datos de este equipo, tampoco sin conexión; no se borra nada.';
export const PASSWORD_WHY_TEXT = 'La contraseña temporal la creó un administrador y solo sirve para entrar. Hasta que elijas la tuya, SolarSim no descarga ni sube nada; lo que tengas en este equipo se conserva.';
