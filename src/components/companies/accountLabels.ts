import { normalizeRole } from '../../../shared/permissions';
import type { UserRole } from '../../types';

export const roleLabel = (role: UserRole): string => ({ ADMIN: 'Administrador', EDITOR: 'Editor', LECTOR: 'Lector' } as Record<string, string>)[normalizeRole(role)] ?? role;

/** Iniciales de las dos primeras palabras del nombre. */
export const initials = (name: string): string => name.trim().split(/\s+/).slice(0, 2).map((word) => word.charAt(0).toLocaleUpperCase('es')).join('') || '?';
