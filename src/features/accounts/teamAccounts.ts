/**
 * Reglas puras de «Cuentas del equipo» y «Mi cuenta» (docs/COMPANY_CENTER.md#cuentas): lo que enseña cada fila, los
 * filtros, los formularios y cómo se conservan lo escrito ante un conflicto. El estado lo calcula el servidor.
 */
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH, validateAccountFields, type AccountRole, type TeamAccount, type TeamAccountStatus } from '../../../shared/accounts';
import type { AccountChanges } from '../../services/teamAccountsService';

const STATUS_LABELS: Record<TeamAccountStatus, string> = {
  active: 'Activa', pending_first_access: 'Pendiente de primer acceso', password_reset_pending: 'Restablecimiento pendiente', suspended: 'Suspendida',
};
export const ACCOUNT_STATUSES = Object.keys(STATUS_LABELS) as TeamAccountStatus[];
export const accountStatusLabel = (status: TeamAccountStatus): string => STATUS_LABELS[status] ?? status;

export const ROLE_DESCRIPTIONS: Record<AccountRole, string> = {
  ADMIN: 'Crea y edita propuestas, y administra la empresa y las cuentas.', EDITOR: 'Crea y edita propuestas, clientes y cotizaciones.', LECTOR: 'Consulta sin modificar nada.',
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
const fold = (text: string) => text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
export function filterAccounts(accounts: TeamAccount[], { query, role, status }: AccountFilters): TeamAccount[] {
  const wanted = fold(query.trim());
  return accounts.filter((account) => (!role || account.role === role) && (!status || account.status === status) && (!wanted || fold(`${account.name} ${account.email}`).includes(wanted)));
}

const MONTHS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
/** «Hoy, 9:14», «Ayer, 17:42», con la hora hasta una semana atrás y después solo la fecha. */
function shortDate(iso: string, now: Date): string {
  const date = new Date(iso);
  const midnight = (value: Date) => new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();
  const days = Math.round((midnight(now) - midnight(date)) / 86_400_000);
  const time = `${date.getHours()}:${String(date.getMinutes()).padStart(2, '0')}`;
  if (days === 0) return `Hoy, ${time}`;
  if (days === 1) return `Ayer, ${time}`;
  const day = `${date.getDate()} ${MONTHS[date.getMonth()]} ${date.getFullYear()}`;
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
    if (field === 'name' || field === 'email') changes[field] = value;
    else changes[field] = value || null;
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
