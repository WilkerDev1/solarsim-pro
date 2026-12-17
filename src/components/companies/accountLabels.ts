import { normalizeRole, type AccountRole } from '../../../shared/permissions';
import type { CloudAccessReason } from '../../features/session/cloudAccess';
import type { UserRole } from '../../types';

export const roleLabel = (role: UserRole | AccountRole): string => ({ ADMIN: 'Administrador', EDITOR: 'Editor', LECTOR: 'Lector', CATALOGO: 'Catálogo' } as Record<string, string>)[normalizeRole(role)] ?? role;

/** Iniciales de las dos primeras palabras del nombre. */
export const initials = (name: string): string => name.trim().split(/\s+/).slice(0, 2).map((word) => word.charAt(0).toLocaleUpperCase('es')).join('') || '?';

/** Por qué una página de «Empresa» está en solo lectura, en dos palabras; la explicación va en su ⓘ. */
export const BLOCKED_LABEL: Record<CloudAccessReason, string> = {
  offline: 'Sin conexión', reauth_required: 'Sesión expirada', signed_out: 'Sin sesión', client_outdated: 'Actualiza SolarSim', password_change_required: 'Contraseña temporal', read_only: 'Solo lectura',
};
