/**
 * Última cuenta conocida del espacio (pura): la ficha que devolvieron `/api/bootstrap` o `/api/me/profile` (nombre, rol,
 * teléfono, cargo, versión), guardada con el espacio para usarla sin red. Solo vale para la cuenta recordada
 * (`currentUser.id`): nunca se enseña la ficha de otra persona. Ver docs/WEB_RUNTIME.md.
 */
import type { AccountProfile } from '../../../shared/accounts';
import { parseAccountRole } from '../../../shared/accounts';
import type { SimulationStore } from '../../store/types';
import type { UserRole } from '../../types';

const textOrNull = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value : null);

/** Ficha válida del servidor (o del disco), o `null` si no tiene la forma esperada. */
export function parseAccountProfile(value: unknown): AccountProfile | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  const role = parseAccountRole(raw.role);
  if (typeof raw.id !== 'string' || !raw.id || typeof raw.name !== 'string' || typeof raw.email !== 'string' || !role || !Number.isSafeInteger(raw.version)) return null;
  return {
    id: raw.id, name: raw.name, email: raw.email, role, version: raw.version as number,
    phone: textOrNull(raw.phone), jobTitle: textOrNull(raw.jobTitle),
    mustChangePassword: raw.mustChangePassword === true,
    passwordChangedAt: textOrNull(raw.passwordChangedAt), lastLoginAt: textOrNull(raw.lastLoginAt),
  };
}

type AccountState = Pick<SimulationStore, 'knownAccount' | 'syncSettings'>;

/** La ficha guardada solo si es de la cuenta recordada. */
export const currentKnownAccount = (state: AccountState): AccountProfile | null =>
  (state.knownAccount && state.knownAccount.id === state.syncSettings.currentUser?.id ? state.knownAccount : null);

export interface ConsultantIdentity { name: string; email: string; role: UserRole | null; phone: string; jobTitle: string }

/** Identidad del consultor, igual con o sin red: la sesión recordada (nombre, correo, rol) más teléfono y cargo conocidos. */
export function consultantIdentity(state: AccountState & Pick<SimulationStore, 'localUserProfile'>): ConsultantIdentity {
  const user = state.syncSettings.currentUser;
  if (!user) {
    const local = state.localUserProfile;
    return { name: local?.name ?? '', email: local?.email ?? '', role: null, phone: local?.phone ?? '', jobTitle: local?.roleTitle ?? '' };
  }
  const known = currentKnownAccount(state);
  return { name: user.name, email: user.email, role: user.role, phone: known?.phone ?? '', jobTitle: known?.jobTitle ?? '' };
}
