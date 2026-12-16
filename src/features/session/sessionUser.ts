/**
 * La cuenta tal como la manda la API con la sesión (inicio, `/me`, `/refresh`, `/password`), con sus permisos por módulo
 * saneados (ADR 0016). Una API anterior no manda `permissions`: se quedan fuera y `can()` usa los del rol. Un valor roto
 * también se descarta (nunca se inventa un permiso).
 */
import { PERMISSION_MODULES, ACCESS_LEVELS, normalizeRole, parsePermissionRole, type ModulePermissions } from '../../../shared/permissions';
import type { UserProfile } from '../../types';

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

/** Los cinco módulos con un nivel conocido, congelados; si falta o sobra algo, `undefined`. */
export function readModulePermissions(value: unknown): ModulePermissions | undefined {
  if (!isRecord(value)) return undefined;
  const levels: Partial<Record<(typeof PERMISSION_MODULES)[number], (typeof ACCESS_LEVELS)[number]>> = {};
  for (const module of PERMISSION_MODULES) {
    const level = value[module];
    if (typeof level !== 'string' || !(ACCESS_LEVELS as readonly string[]).includes(level)) return undefined;
    levels[module] = level as (typeof ACCESS_LEVELS)[number];
  }
  return Object.freeze(levels as ModulePermissions);
}

/** ¿Es un rol que el cliente sabe tratar? (`VIEWER` sigue siendo el alias de LECTOR.) */
export const isSessionRole = (role: unknown): role is UserProfile['role'] => typeof role === 'string' && parsePermissionRole(normalizeRole(role)) === normalizeRole(role);

/**
 * Cuenta de una respuesta de sesión con `permissions` saneado (o sin él). No valida el resto: cada lector decide qué
 * campos exige (`/me` exige id, organización y rol).
 */
export function withSessionPermissions<T extends { permissions?: unknown }>(user: T): T {
  if (!isRecord(user)) return user;
  const permissions = readModulePermissions(user.permissions);
  const { permissions: _sent, ...rest } = user;
  return (permissions ? { ...rest, permissions } : rest) as T;
}

/** Mismos niveles por módulo (los dos ausentes cuentan como iguales). */
export function samePermissions(a: ModulePermissions | undefined, b: ModulePermissions | undefined): boolean {
  if (!a || !b) return a === b;
  return PERMISSION_MODULES.every((module) => a[module] === b[module]);
}
