/**
 * Reglas puras de «Cuentas del equipo» y «Mi cuenta» (docs/COMPANY_CENTER.md#cuentas): lo que enseña cada fila, los
 * filtros, los formularios y cómo se conservan lo escrito ante un conflicto. El estado lo calcula el servidor.
 */
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH, validateAccountFields, type TeamAccount, type TeamAccountStatus } from '../../../shared/accounts';
import {
  ACCESS_LEVELS, ACCOUNT_ROLE_NAMES, LEVEL_LABELS, MODULE_LABELS, PERMISSION_MODULES, ROLE_MODULE_DEFAULTS, effectivePermissions, isAdministrator, parsePermissionRole, validateModuleOverrides,
  type AccessLevel, type AccountRole, type ModuleOverrides, type PermissionModule,
} from '../../../shared/permissions';
import type { AccountChanges } from '../../services/teamAccountsService';
import { SHORT_MONTHS, foldText } from '../../../shared/text';

const STATUS_LABELS: Record<TeamAccountStatus, string> = {
  active: 'Activa', pending_first_access: 'Pendiente de primer acceso', password_reset_pending: 'Restablecimiento pendiente', suspended: 'Suspendida',
};
export const ACCOUNT_STATUSES = Object.keys(STATUS_LABELS) as TeamAccountStatus[];
export const accountStatusLabel = (status: TeamAccountStatus): string => STATUS_LABELS[status] ?? status;

export const ROLE_DESCRIPTIONS: Record<AccountRole, string> = {
  ADMIN: 'Crea y edita propuestas, y administra la empresa y las cuentas.', EDITOR: 'Crea y edita propuestas, clientes y cotizaciones.', LECTOR: 'Consulta sin modificar nada.',
  CATALOGO: 'Ve y edita el catálogo, los proveedores y sus precios, y las tarifas; no ve propuestas, clientes ni cotizaciones.',
};

export function teamSummary(accounts: TeamAccount[]): string {
  const suspended = accounts.filter((account) => account.status === 'suspended').length;
  return [
    `${accounts.length} ${accounts.length === 1 ? 'cuenta' : 'cuentas'}`, `${accounts.length - suspended} con acceso`,
    ...(suspended ? [`${suspended} ${suspended === 1 ? 'suspendida' : 'suspendidas'}`] : []),
  ].join(' · ');
}

export interface AccountFilters { query: string; role: AccountRole | ''; status: TeamAccountStatus | '' }
export const NO_FILTERS: AccountFilters = { query: '', role: '', status: '' };
export function filterAccounts(accounts: TeamAccount[], { query, role, status }: AccountFilters): TeamAccount[] {
  const wanted = foldText(query.trim());
  return accounts.filter((account) => (!role || account.role === role) && (!status || account.status === status) && (!wanted || foldText(`${account.name} ${account.email}`).includes(wanted)));
}

/** «Hoy, 9:14», «Ayer, 17:42», con la hora hasta una semana atrás y después solo la fecha. */
function shortDate(iso: string, now: Date): string {
  const date = new Date(iso);
  const midnight = (value: Date) => new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();
  const days = Math.round((midnight(now) - midnight(date)) / 86_400_000);
  const time = `${date.getHours()}:${String(date.getMinutes()).padStart(2, '0')}`;
  if (days === 0) return `Hoy, ${time}`;
  if (days === 1) return `Ayer, ${time}`;
  const day = `${date.getDate()} ${SHORT_MONTHS[date.getMonth()]} ${date.getFullYear()}`;
  return days > 1 && days < 7 ? `${day}, ${time}` : day;
}

/**
 * Último inicio de sesión o uso con conexión, lo más reciente. `passwordChangedAt` no se enseña: en un restablecimiento
 * pendiente el servidor rellena esa fecha para distinguir el estado, no es cuándo se cambió.
 */
export function lastAccessText(account: TeamAccount, now: Date = new Date()): string {
  const latest = [account.lastLoginAt, account.lastSeenAt].filter((value): value is string => !!value).sort((a, b) => Date.parse(b) - Date.parse(a))[0];
  if (latest) return shortDate(latest, now);
  if (account.status !== 'pending_first_access') return 'Sin registro';
  return `Creada ${shortDate(account.createdAt, now).replace(/^(Hoy|Ayer)/, (word) => word.toLowerCase())}`;
}

export type AccountAction = 'edit' | 'reset' | 'role' | 'suspend' | 'remove' | 'reactivate';
/** La cuenta propia se edita en «Mi cuenta»; una suspendida no recibe otra contraseña hasta reactivarla. */
export function accountActions(account: TeamAccount, selfId: string | undefined): AccountAction[] {
  if (account.id === selfId) return [];
  return account.status === 'suspended' ? ['edit', 'role', 'reactivate'] : ['edit', 'reset', 'role', 'suspend', 'remove'];
}

/** Lista nueva del servidor sin pisar una fila que ya se conoce más reciente (la versión solo sube). */
export function mergeAccounts(known: TeamAccount[], next: TeamAccount[]): TeamAccount[] {
  return next.map((account) => { const current = known.find((item) => item.id === account.id); return current && current.version > account.version ? current : account; });
}

/**
 * Orden de las consultas de la lista. `superseded`: otra más nueva está en marcha o ya llegó. `repeat`: se pidió antes de un
 * cambio que esta página ya enseña (una cuenta recién creada) y puede no traerlo: hay que volver a pedirla.
 */
export function createListOrder() {
  let latest = 0;
  let changedAt = 0;
  return {
    begin: () => ++latest,
    changed: () => { changedAt = latest; },
    check: (ticket: number): 'ok' | 'superseded' | 'repeat' => (ticket !== latest ? 'superseded' : ticket <= changedAt ? 'repeat' : 'ok'),
  };
}

// ── Formularios ─────────────────────────────────────────────────────────────────────────────────────────────────────
export interface AccountDraft { name: string; email: string; phone: string; jobTitle: string }
export type AccountField = keyof AccountDraft;
export const ACCOUNT_FIELD_LABELS: Record<AccountField, string> = { name: 'Nombre', email: 'Correo', phone: 'Teléfono', jobTitle: 'Cargo' };
const FIELDS = Object.keys(ACCOUNT_FIELD_LABELS) as AccountField[];
type Editable = Pick<TeamAccount, 'name' | 'email' | 'phone' | 'jobTitle'>;

export const accountDraft = (account: Editable): AccountDraft => ({ name: account.name, email: account.email, phone: account.phone ?? '', jobTitle: account.jobTitle ?? '' });
const normalized = (field: AccountField, value: string | null) => (field === 'email' ? (value ?? '').trim().toLowerCase() : (value ?? '').trim());

/** Solo lo modificado; vaciar el teléfono o el cargo los quita (`null`). */
export function draftChanges(base: Editable, draft: AccountDraft): Pick<AccountChanges, AccountField> {
  const changes: Pick<AccountChanges, AccountField> = {};
  for (const field of FIELDS) {
    const value = normalized(field, draft[field]);
    if (value === normalized(field, base[field])) continue;
    if (field === 'name' || field === 'email') changes[field] = value; else changes[field] = value || null;
  }
  return changes;
}

/** Un error por campo, con las reglas que aplica la API. */
export function validateAccountDraft(draft: AccountDraft): Partial<Record<AccountField, string>> {
  const errors: Partial<Record<AccountField, string>> = {};
  for (const field of FIELDS) {
    const result = validateAccountFields({ [field]: draft[field] });
    if (!result.ok) errors[field] = result.error;
  }
  return errors;
}

/** Otra persona guardó antes: lo escrito se conserva sobre lo nuevo y se dice qué campos cambiaron los dos. */
export function rebaseDraft(base: Editable, latest: Editable, draft: AccountDraft): { draft: AccountDraft; overlapping: AccountField[] } {
  const mine = draftChanges(base, draft);
  const next = accountDraft(latest);
  const overlapping: AccountField[] = [];
  for (const field of FIELDS) {
    if (!(field in mine)) continue;
    next[field] = draft[field];
    const theirs = normalized(field, latest[field]);
    if (theirs !== normalized(field, base[field]) && theirs !== normalized(field, draft[field])) overlapping.push(field);
  }
  return { draft: next, overlapping };
}

export interface PasswordForm { current: string; next: string; repeat: string }
export type PasswordField = keyof PasswordForm;
export const PASSWORD_UNCHANGED = 'La contraseña nueva debe ser distinta de la actual.';
export function passwordProblem({ current, next, repeat }: PasswordForm): { field: PasswordField; message: string } | null {
  if (!current) return { field: 'current', message: 'Escribe tu contraseña actual.' };
  if (next.length < PASSWORD_MIN_LENGTH || next.length > PASSWORD_MAX_LENGTH) return { field: 'next', message: `Debe tener entre ${PASSWORD_MIN_LENGTH} y ${PASSWORD_MAX_LENGTH} caracteres.` };
  if (next === current) return { field: 'next', message: PASSWORD_UNCHANGED };
  return next === repeat ? null : { field: 'repeat', message: 'Las contraseñas no coinciden.' };
}

// ── Rol y permisos por módulo (ADR 0016) ────────────────────────────────────────────────────────────────────────────
// Las reglas son las de `shared/permissions.ts`: aquí solo se presentan. La API guarda excepciones dispersas sobre los
// valores del rol; el formulario trabaja con los cinco niveles completos y envía la diferencia.

type Levels = Record<PermissionModule, AccessLevel>;
/** Lo elegido en «Rol y permisos»: el rol y el nivel de cada módulo. */
export interface PermissionsDraft { role: AccountRole; levels: Levels }
type WithPermissions = { role: string; permissionOverrides?: ModuleOverrides };

/** La API aplica permisos por módulo (migración 019): sus cuentas traen `permissionOverrides`. */
export const supportsModulePermissions = (accounts: readonly Pick<TeamAccount, 'permissionOverrides'>[]): boolean => accounts.some((account) => account.permissionOverrides !== undefined);
/** Roles de una API anterior a la migración 019, que rechazaría CATALOGO. */
const LEGACY_ROLES: readonly AccountRole[] = ['ADMIN', 'EDITOR', 'LECTOR'];
/** Roles que se pueden elegir: CATALOGO solo con una API que lo aplica. */
export const rolesFor = (modulePermissions: boolean): readonly AccountRole[] => (modulePermissions ? ACCOUNT_ROLE_NAMES : LEGACY_ROLES);

const roleOf = (role: string): AccountRole => parsePermissionRole(role) ?? 'LECTOR';
const levelsOf = (account: WithPermissions): Levels => ({ ...effectivePermissions({ role: roleOf(account.role), overrides: account.permissionOverrides }) });
export const permissionsDraft = (account: WithPermissions): PermissionsDraft => ({ role: roleOf(account.role), levels: levelsOf(account) });
/** Otro rol empieza con sus valores: la API borra las excepciones al cambiarlo. */
export const withRole = (_draft: PermissionsDraft, role: AccountRole): PermissionsDraft => ({ role, levels: { ...ROLE_MODULE_DEFAULTS[role] } });
export const withLevel = (draft: PermissionsDraft, module: PermissionModule, level: AccessLevel): PermissionsDraft => ({ ...draft, levels: { ...draft.levels, [module]: level } });
export const resetPermissions = (draft: PermissionsDraft): PermissionsDraft => withRole(draft, draft.role);

/** Excepciones dispersas de lo elegido (`{}` para ADMIN o si la combinación no vale). */
export function permissionsOverrides(draft: PermissionsDraft): ModuleOverrides {
  if (isAdministrator(draft)) return {};
  const result = validateModuleOverrides(draft.role, draft.levels);
  return result.ok ? result.value : {};
}
/** Por qué lo elegido no se puede guardar, con el texto de la regla compartida. */
export function permissionsProblem(draft: PermissionsDraft): string | null {
  if (isAdministrator(draft)) return null;
  const result = validateModuleOverrides(draft.role, draft.levels);
  return result.ok ? null : result.error;
}
const sameOverrides = (a: ModuleOverrides = {}, b: ModuleOverrides = {}) => PERMISSION_MODULES.every((module) => a[module] === b[module]);
/** Las excepciones que guarda la API, normalizadas (dispersas) para comparar. */
const storedOverrides = (account: WithPermissions): ModuleOverrides => permissionsOverrides(permissionsDraft(account));

export interface LevelOption { level: AccessLevel; label: string; checked: boolean; roleDefault: boolean; disabled: boolean }
export interface ModuleRow { module: PermissionModule; label: string; options: LevelOption[]; custom: boolean; note?: string }

/**
 * Filas de la matriz. Una opción que rompería las dependencias (Propuestas o Cotizaciones ≥ Ver exige Catálogo y Tarifas
 * ≥ Ver) se deshabilita y la fila lo explica con el texto de `validateModuleOverrides`. `null` para ADMIN: siempre todo.
 */
export function permissionMatrix(draft: PermissionsDraft): ModuleRow[] | null {
  if (isAdministrator(draft)) return null;
  const defaults = ROLE_MODULE_DEFAULTS[draft.role];
  return PERMISSION_MODULES.map((module) => {
    const reasons = new Map<string, AccessLevel[]>();
    const options = ACCESS_LEVELS.map((level): LevelOption => {
      const checked = draft.levels[module] === level;
      const problem = checked ? null : permissionsProblem(withLevel(draft, module, level));
      if (problem) reasons.set(problem, [...(reasons.get(problem) ?? []), level]);
      return { level, label: LEVEL_LABELS[level], checked, roleDefault: defaults[module] === level, disabled: !!problem };
    });
    const note = [...reasons].map(([reason, levels]) => {
      const names = levels.map((level) => `«${LEVEL_LABELS[level]}»`);
      return `${names.join(' y ')} no se ${names.length > 1 ? 'pueden' : 'puede'} elegir: ${reason}`;
    }).join(' ');
    return { module, label: MODULE_LABELS[module], options, custom: draft.levels[module] !== defaults[module], ...(note ? { note } : {}) };
  });
}

/**
 * Lo que se envía en `PATCH /api/users/:id`: el rol si cambió y las excepciones si difieren de las guardadas. Con un rol
 * nuevo y sus propios valores no hace falta enviarlas (la API las reinicia); a un ADMIN o a una API anterior, nunca.
 */
export function permissionChanges(base: TeamAccount, draft: PermissionsDraft): { role?: AccountRole; permissionOverrides?: ModuleOverrides } {
  const roleChanged = draft.role !== roleOf(base.role);
  const changes: { role?: AccountRole; permissionOverrides?: ModuleOverrides } = roleChanged ? { role: draft.role } : {};
  if (base.permissionOverrides === undefined || isAdministrator(draft)) return changes;
  const next = permissionsOverrides(draft);
  if (roleChanged ? Object.keys(next).length > 0 : !sameOverrides(next, storedOverrides(base))) changes.permissionOverrides = next;
  return changes;
}
/** ¿La cuenta ya tiene lo pedido? (respuesta perdida: el cambio pudo aplicarse). */
export const hasOverrides = (account: WithPermissions, overrides: ModuleOverrides): boolean => sameOverrides(storedOverrides(account), overrides);

/**
 * Otra persona guardó antes. Si elegí otro rol, se queda todo lo mío; si no, manda el rol de ahora con los módulos que
 * cambié encima (si la combinación vale). `changed`: la otra persona cambió el rol o los permisos.
 */
export function rebasePermissions(base: WithPermissions, latest: WithPermissions, draft: PermissionsDraft): { draft: PermissionsDraft; changed: boolean } {
  const before = permissionsDraft(base);
  const now = permissionsDraft(latest);
  const changed = now.role !== before.role || PERMISSION_MODULES.some((module) => now.levels[module] !== before.levels[module]);
  if (draft.role !== before.role) return { draft, changed };
  const mine = PERMISSION_MODULES.filter((module) => draft.levels[module] !== before.levels[module]);
  const merged = mine.reduce((result, module) => withLevel(result, module, draft.levels[module]), now);
  return { draft: permissionsProblem(merged) ? now : merged, changed };
}

/** Indicio de la lista: qué módulos difieren del rol, o `null` si usa los del rol. */
export function customPermissionsText(account: WithPermissions & { permissions?: Partial<Levels> }): string | null {
  const role = roleOf(account.role);
  if (isAdministrator({ role }) || !account.permissionOverrides) return null;
  const levels = levelsOf(account);
  const custom = PERMISSION_MODULES.filter((module) => levels[module] !== ROLE_MODULE_DEFAULTS[role][module]);
  return custom.length ? `Permisos personalizados: ${custom.map((module) => `${MODULE_LABELS[module]}, ${LEVEL_LABELS[levels[module]]}`).join('; ')}.` : null;
}
