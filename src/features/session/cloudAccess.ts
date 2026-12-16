import { PERMISSION_MODULES, can, type PermissionModule } from '../../../shared/permissions';
import type { SyncSettings, UserProfile } from '../../types';
import { ACCOUNT_ERROR_CODES } from '../../../shared/accounts';

/**
 * Acceso a la nube (sincronizar, compartir, catálogo y precios de la organización, asistente remoto…).
 * Puro: decide si una acción en la nube puede salir y, si no, el motivo tipado con su texto. La interfaz muestra ese
 * texto y ofrece la acción que lo resuelve, en vez de dejar que la solicitud falle con un error genérico.
 * Ver docs/RESTRICTIONS_AND_ERRORS.md.
 */

/** `reauth_required`: la cuenta se recuerda (`currentUser`) pero el servidor rechazó el token, que ya no existe. */
export type SessionStatus = 'signed_out' | 'active' | 'reauth_required';

export type CloudAccessReason = 'signed_out' | 'reauth_required' | 'password_change_required' | 'client_outdated' | 'offline' | 'read_only';

/** Lo que resuelve cada motivo: iniciar sesión, actualizar la app, reintentar con conexión o pedir permisos. */
export type RestrictionAction = 'sign_in' | 'update' | 'retry' | 'ask_admin';

export type CloudAccess = { ok: true; serverUrl: string; token: string; user: UserProfile } | { ok: false; reason: CloudAccessReason; message: string };

export interface CloudAccessContext {
  /** La API rechazó esta versión (426 `client_outdated`) para este servidor. */
  outdated?: boolean;
  /** `navigator.onLine`; `undefined` = desconocido (se intenta). */
  online?: boolean;
  /**
   * La acción escribe en la organización: en un módulo concreto (p. ej. `proposals` para publicar un enlace) o, con `true`,
   * en cualquiera (enviar lo pendiente). Sin «Editar» ahí, `read_only` (ADR 0016).
   */
  write?: boolean | PermissionModule;
}

export function sessionStatus(sync: Pick<SyncSettings, 'authToken' | 'currentUser'>): SessionStatus {
  if (sync.authToken && sync.currentUser) return 'active';
  return sync.currentUser ? 'reauth_required' : 'signed_out';
}

/** Identifica la sesión expirada (servidor + cuenta) para no repetir el aviso de la misma. */
export function reauthKey(sync: Pick<SyncSettings, 'serverUrl' | 'currentUser'>): string {
  return `${sync.serverUrl.trim().replace(/\/+$/, '')}|${sync.currentUser?.organizationId ?? ''}|${sync.currentUser?.id ?? ''}`;
}

/** El diálogo se abre solo una vez por sesión expirada; tras «Continuar sin conexión» solo lo reabre el usuario. */
export function shouldAutoOpenReauth(status: SessionStatus, key: string, dismissedKey: string | null): boolean {
  return status === 'reauth_required' && dismissedKey !== key;
}

export function cloudAccess(sync: SyncSettings, context: CloudAccessContext = {}): CloudAccess {
  const status = sessionStatus(sync);
  const deny = (reason: CloudAccessReason): CloudAccess => ({ ok: false, reason, message: restrictionText(reason).message });
  if (status !== 'active') return deny(status);
  // Con la contraseña temporal pendiente la API rechaza todo: ni se intenta (la puerta pide la propia).
  if (sync.currentUser!.mustChangePassword) return deny('password_change_required');
  if (context.outdated) return deny('client_outdated');
  if (context.online === false) return deny('offline');
  const writes = context.write === true ? PERMISSION_MODULES : context.write ? [context.write] : [];
  if (writes.length && !writes.some((module) => can(sync.currentUser, module, 'edit'))) return deny('read_only');
  return { ok: true, serverUrl: sync.serverUrl, token: sync.authToken!, user: sync.currentUser! };
}

export interface RestrictionText {
  title: string;
  /** Una o dos líneas: qué queda limitado y qué se conserva. */
  detail: string;
  /** Frase completa para un mensaje de acción bloqueada. */
  message: string;
  action: RestrictionAction;
  actionLabel: string;
}

/** Qué queda limitado mientras la sesión no está activa (lo muestran el diálogo y el indicador). */
export const CLOUD_FEATURES_TEXT = 'sincronizar, compartir propuestas web, el catálogo y los precios de la organización y el asistente remoto';

/** Texto de un motivo; `action` (p. ej. «compartir la propuesta») concreta el mensaje de la acción bloqueada. */
export function restrictionText(reason: CloudAccessReason, action?: string): RestrictionText {
  const toDo = action ? `Para ${action}, ` : '';
  switch (reason) {
    case 'reauth_required':
      return {
        title: 'Tu sesión expiró por seguridad',
        detail: `Hasta que vuelvas a iniciar sesión no podrás ${CLOUD_FEATURES_TEXT}. Tu trabajo local se conserva y se enviará al reanudar.`,
        message: `Tu sesión expiró por seguridad. ${toDo ? `${toDo}vuelve` : 'Vuelve'} a iniciar sesión; tu trabajo local se conserva.`,
        action: 'sign_in',
        actionLabel: 'Iniciar sesión',
      };
    case 'signed_out':
      return {
        title: 'Sin sesión iniciada',
        detail: `Trabajas en modo local. Inicia sesión en tu organización para ${CLOUD_FEATURES_TEXT}.`,
        message: `${toDo ? `${toDo}inicia` : 'Inicia'} sesión en tu organización; en modo local esta acción no está disponible.`,
        action: 'sign_in',
        actionLabel: 'Iniciar sesión',
      };
    case 'password_change_required':
      return {
        title: 'Cambia tu contraseña temporal',
        detail: 'Un administrador te dio una contraseña temporal. Elige la tuya para volver a sincronizar; tu trabajo se conserva en este equipo.',
        message: `Tu contraseña es temporal. ${toDo ? `${toDo}cámbiala` : 'Cámbiala'}; tu trabajo local se conserva.`,
        action: 'sign_in',
        actionLabel: 'Cambiar contraseña',
      };
    case 'client_outdated':
      return {
        title: 'Actualiza SolarSim',
        detail: 'El servidor exige una versión más reciente. Tu trabajo se guarda en este equipo y se enviará cuando actualices.',
        message: `Esta versión de SolarSim ya no puede conectarse al servidor. ${toDo ? `${toDo}actualiza` : 'Actualiza'} la aplicación; tu trabajo local se conserva.`,
        action: 'update',
        actionLabel: 'Buscar actualización',
      };
    case 'offline':
      return {
        title: 'Sin conexión',
        detail: 'Este equipo no tiene conexión a internet. Tu trabajo se guarda y se sincronizará al volver la conexión.',
        message: `Sin conexión a internet. ${toDo ? `${toDo}conéctate` : 'Conéctate'} y vuelve a intentarlo; tu trabajo local se conserva.`,
        action: 'retry',
        actionLabel: 'Reintentar',
      };
    case 'read_only':
      return {
        title: 'Solo lectura',
        detail: 'Tu rol en la organización es Lector: puedes consultar, pero no modificar lo compartido.',
        message: `Tu rol es Lector. ${toDo ? `${toDo}pide` : 'Pide'} a un administrador permisos de edición.`,
        action: 'ask_admin',
        actionLabel: 'Ver mi cuenta',
      };
  }
}

/**
 * Diálogo de la sesión que terminó. `credentials_changed`: la contraseña cambió o un administrador la restableció, así que
 * la de siempre puede no servir. Cualquier otro motivo es una sesión caducada.
 */
export function reauthText(code?: string): RestrictionText {
  const text = restrictionText('reauth_required');
  if (code !== ACCOUNT_ERROR_CODES.credentialsChanged) return text;
  return { ...text, title: 'Vuelve a iniciar sesión', detail: `Tu contraseña cambió o un administrador la restableció. Entra con la nueva, o con la temporal que te dieron. Mientras tanto no podrás ${CLOUD_FEATURES_TEXT}; tu trabajo local se conserva.` };
}

/** Rechazos explícitos que retiran la cuenta de este equipo. Nada más (red, 5xx, 403 sin `code`) bloquea los datos. */
export const isAccountRetired = (code?: string): boolean => code === ACCOUNT_ERROR_CODES.accountDisabled || code === ACCOUNT_ERROR_CODES.organizationRetired;

/**
 * Por qué no se puede escribir en el espacio de una cuenta: con la sesión expirada el rol no importa (no es «solo
 * lectura»), y el mensaje lo dice para no confundir una restricción temporal con un permiso.
 */
export function readOnlyMessage(sync: Pick<SyncSettings, 'authToken' | 'currentUser'>): string {
  return sessionStatus(sync) === 'reauth_required' ? restrictionText('reauth_required').message : 'Tu cuenta solo puede consultar.';
}

/**
 * Mensaje en español de un fallo de red: nunca «Failed to fetch» ni el texto en inglés del navegador. Un error con
 * mensaje propio (de la API o de la app) se conserva.
 */
export function networkErrorMessage(error: unknown, fallback: string): string {
  if (!error || typeof error !== 'object') return fallback;
  const { name, message } = error as { name?: string; message?: string };
  if (name === 'TimeoutError' || name === 'AbortError') return 'El servidor tardó demasiado en responder. Revisa tu conexión y vuelve a intentarlo; tu trabajo local se conserva.';
  if (name === 'TypeError' && /^(Failed to fetch|fetch failed|NetworkError|Load failed)/i.test(message ?? '')) return 'No hay conexión con el servidor. Revisa tu conexión a internet; tu trabajo local se conserva.';
  return message || fallback;
}
