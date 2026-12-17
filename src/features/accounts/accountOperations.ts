/**
 * Operaciones del gestor de cuentas: traducen cada respuesta de la API a lo que la página tiene que enseñar. Si la
 * respuesta se pierde, se consulta la lista. Que los datos pedidos estén guardados basta para un cambio; para una contraseña
 * temporal no: que la cuenta exista o tenga una pendiente no dice quién la generó, así que se enseña y se pide comprobarla.
 */
import { ACCOUNT_ERROR_CODES as CODES, type AccountProfile, type TeamAccount } from '../../../shared/accounts';
import type { AccountRole, ModuleOverrides } from '../../../shared/permissions';
import { TeamAccountsService, type AccountChanges, type AccountFailure } from '../../services/teamAccountsService';
import { useSimulationStore } from '../../store/useSimulationStore';
import { restrictionText, sessionStatus } from '../session/cloudAccess';
import { roleLabel } from '../../components/companies/accountLabels';
import { accountStatusLabel, hasOverrides, type AccountDraft, type AccountField } from './teamAccounts';

export interface AccountContext { serverUrl: string; token: string }
export interface OperationError {
  status: 'error';
  message: string;
  code?: string;
  field?: AccountField;
  /** Lista recién consultada, si hizo falta. */
  accounts?: TeamAccount[];
  /** 403: la cuenta que actúa quizá ya no es ADMIN; hay que comprobar sus permisos antes de seguir. */
  forbidden?: boolean;
  /** La sesión expiró: es una restricción con su propia salida, no un error de los datos. */
  session?: boolean;
}
export type Outcome<T> = { status: 'done'; account: T } | { status: 'conflict'; account: T } | OperationError;
export type TemporaryOutcome = { status: 'temporary'; account: TeamAccount; temporaryPassword: string } | Exclude<Outcome<TeamAccount>, { status: 'done' }>;

export function accountContext(): AccountContext | null {
  const { serverUrl, authToken } = useSimulationStore.getState().syncSettings;
  return authToken ? { serverUrl, token: authToken } : null;
}

const currentToken = (ctx: AccountContext) => accountContext()?.token ?? ctx.token;
const isForbidden = (failure: AccountFailure) => failure.status === 403 && failure.code !== CODES.passwordChangeRequired;
/** La cuenta como está en el equipo, para que el administrador la reconozca. */
const identityText = (account: TeamAccount) => `${account.name} · ${account.email} · ${roleLabel(account.role)} · ${accountStatusLabel(account.status)}`;

/** Fallo → texto de la API (o el común de sesión expirada) y el campo que hay que corregir. */
export function operationError(failure: AccountFailure, action = 'cambiar las cuentas'): OperationError {
  if (failure.status === 401 && sessionStatus(useSimulationStore.getState().syncSettings) !== 'active') return { status: 'error', message: restrictionText('reauth_required', action).message, session: true };
  const email = failure.code === CODES.emailTaken || failure.code === CODES.emailInRetiredOrganization;
  return { status: 'error', message: failure.error, ...(failure.code ? { code: failure.code } : {}), ...(email ? { field: 'email' as const } : {}), ...(isForbidden(failure) ? { forbidden: true } : {}) };
}
async function settle(ctx: AccountContext, failure: AccountFailure): Promise<OperationError | { status: 'conflict'; account: TeamAccount }> {
  if (failure.code === CODES.versionConflict && failure.current) return { status: 'conflict', account: failure.current as TeamAccount };
  const error = operationError(failure);
  if (!failure.unconfirmed && failure.status !== 404) return error;
  const list = await TeamAccountsService.list(ctx.serverUrl, currentToken(ctx));
  return list.ok ? { ...error, accounts: list.accounts } : isForbidden(list) ? { ...error, forbidden: true } : error;
}

/** Las excepciones por módulo solo viajan si hay alguna (una API anterior no las conoce). */
export async function createAccount(ctx: AccountContext, values: AccountDraft & { role: AccountRole; permissionOverrides?: ModuleOverrides }): Promise<TemporaryOutcome> {
  const email = values.email.trim().toLowerCase();
  const overrides = values.permissionOverrides && Object.keys(values.permissionOverrides).length ? { permissionOverrides: values.permissionOverrides } : {};
  const result = await TeamAccountsService.create(ctx.serverUrl, ctx.token, { name: values.name.trim(), email, role: values.role, phone: values.phone.trim() || null, jobTitle: values.jobTitle.trim() || null, ...overrides });
  if (result.ok) return { status: 'temporary', account: result.account, temporaryPassword: result.temporaryPassword };
  const error = await settle(ctx, result);
  // Sin respuesta no se sabe si la API la creó o rechazó el correo (409) porque la cuenta ya estaba.
  const found = error.status === 'error' && error.accounts?.find((account) => account.email === email);
  if (error.status === 'error' && found)
    return {
      ...error,
      message: `No se pudo confirmar si la cuenta se creó. Ese correo es ahora de: ${identityText(found)}. ${found.status === 'pending_first_access'
        ? 'Comprueba que sea la que querías crear; si lo es y nadie tiene su contraseña temporal, usa «Restablecer contraseña» para obtener otra.' : 'Comprueba quién es antes de volver a intentarlo.'}`,
    };
  return error;
}

export async function resetAccountPassword(ctx: AccountContext, account: TeamAccount): Promise<TemporaryOutcome> {
  const result = await TeamAccountsService.resetPassword(ctx.serverUrl, ctx.token, account.id, account.version);
  if (result.ok) return { status: 'temporary', account: result.account, temporaryPassword: result.temporaryPassword };
  const error = await settle(ctx, result);
  const latest = error.status === 'error' && error.accounts?.find((item) => item.id === account.id);
  if (error.status === 'error' && latest && latest.version > account.version && latest.mustChangePassword)
    return {
      ...error,
      message: `No se pudo confirmar si la contraseña de ${account.name} se restableció. La cuenta cambió y ahora es: ${identityText(latest)}. Comprueba si otro administrador la cambió; si nadie tiene su contraseña temporal, restablécela otra vez para obtener otra.`,
    };
  return error;
}

const contains = (account: TeamAccount, changes: AccountChanges) => (Object.keys(changes) as (keyof AccountChanges)[])
  .every((key) => (key === 'permissionOverrides' ? hasOverrides(account, changes.permissionOverrides!) : account[key] === changes[key]));

/** El resultado, o la cuenta de ahora si el cambio ya está aplicado aunque la respuesta diga que no. */
async function settled(ctx: AccountContext, account: TeamAccount, result: Awaited<ReturnType<typeof TeamAccountsService.update>>, applied: (latest: TeamAccount) => boolean): Promise<Outcome<TeamAccount>> {
  if (result.ok) return { status: 'done', account: result.account };
  const error = await settle(ctx, result);
  const latest = error.status === 'conflict' ? error.account : error.accounts?.find((item) => item.id === account.id);
  return latest && applied(latest) ? { status: 'done', account: latest } : error;
}

export const updateAccount = async (ctx: AccountContext, account: TeamAccount, changes: AccountChanges) =>
  settled(ctx, account, await TeamAccountsService.update(ctx.serverUrl, ctx.token, account.id, account.version, changes), (latest) => latest.version > account.version && contains(latest, changes));

/** Quitar el acceso es suspender: la cuenta sigue en la lista y puede reactivarse. */
export const removeAccess = async (ctx: AccountContext, account: TeamAccount) =>
  settled(ctx, account, await TeamAccountsService.removeAccess(ctx.serverUrl, ctx.token, account.id, account.version), (latest) => !latest.isActive);

/** Teléfono y cargo propios; el nombre, el correo y el rol los cambia un administrador. */
export async function updateOwnProfile(ctx: AccountContext, profile: AccountProfile, changes: Pick<AccountChanges, 'phone' | 'jobTitle'>): Promise<Outcome<AccountProfile>> {
  const result = await TeamAccountsService.updateProfile(ctx.serverUrl, ctx.token, profile.version, changes);
  if (result.ok) return { status: 'done', account: result.profile };
  let latest = result.code === CODES.versionConflict ? result.current as AccountProfile | undefined : undefined;
  if (result.unconfirmed) {
    const read = await TeamAccountsService.profile(ctx.serverUrl, currentToken(ctx));
    if (read.ok && read.profile.version > profile.version) latest = read.profile;
  }
  if (!latest) return operationError(result, 'editar tus datos');
  return (['phone', 'jobTitle'] as const).every((key) => !(key in changes) || latest![key] === changes[key]) ? { status: 'done', account: latest } : { status: 'conflict', account: latest };
}
