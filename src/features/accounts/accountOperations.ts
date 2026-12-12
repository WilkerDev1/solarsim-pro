/**
 * Operaciones del gestor de cuentas: traducen cada respuesta de la API a lo que la página tiene que enseñar. Si la
 * respuesta se pierde, se consulta la lista para saber si el cambio llegó a aplicarse, en vez de adivinarlo.
 */
import { ACCOUNT_ERROR_CODES as CODES, type AccountProfile, type AccountRole, type TeamAccount } from '../../../shared/accounts';
import { TeamAccountsService, type AccountChanges, type AccountFailure } from '../../services/teamAccountsService';
import { useSimulationStore } from '../../store/useSimulationStore';
import { restrictionText, sessionStatus } from '../session/cloudAccess';
import type { AccountDraft, AccountField } from './teamAccounts';

export interface AccountContext { serverUrl: string; token: string }
export interface OperationError {
  status: 'error';
  message: string;
  code?: string;
  field?: AccountField;
  /** Lista recién consultada, si hizo falta. */
  accounts?: TeamAccount[];
  /** El cambio sí se aplicó, aunque su respuesta no llegó. */
  applied?: boolean;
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
const reload = async (ctx: AccountContext): Promise<TeamAccount[] | undefined> => {
  const list = await TeamAccountsService.list(ctx.serverUrl, currentToken(ctx));
  return list.ok ? list.accounts : undefined;
};

/** Fallo → texto de la API (o el común de sesión expirada) y el campo que hay que corregir. */
export function operationError(failure: AccountFailure, action = 'cambiar las cuentas'): OperationError {
  if (failure.status === 401 && sessionStatus(useSimulationStore.getState().syncSettings) !== 'active') return { status: 'error', message: restrictionText('reauth_required', action).message, session: true };
  const email = failure.code === CODES.emailTaken || failure.code === CODES.emailInRetiredOrganization;
  return { status: 'error', message: failure.error, ...(failure.code ? { code: failure.code } : {}), ...(email ? { field: 'email' as const } : {}) };
}
async function settle(ctx: AccountContext, failure: AccountFailure): Promise<OperationError | { status: 'conflict'; account: TeamAccount }> {
  if (failure.code === CODES.versionConflict && failure.current) return { status: 'conflict', account: failure.current as TeamAccount };
  const error = operationError(failure);
  const accounts = failure.unconfirmed || failure.status === 404 ? await reload(ctx) : undefined;
  return accounts ? { ...error, accounts } : error;
}

export async function createAccount(ctx: AccountContext, values: AccountDraft & { role: AccountRole }): Promise<TemporaryOutcome> {
  const email = values.email.trim().toLowerCase();
  const result = await TeamAccountsService.create(ctx.serverUrl, ctx.token, { name: values.name.trim(), email, role: values.role, phone: values.phone.trim() || null, jobTitle: values.jobTitle.trim() || null });
  if (result.ok) return { status: 'temporary', account: result.account, temporaryPassword: result.temporaryPassword };
  const error = await settle(ctx, result);
  // Sin respuesta, la API solo pudo crearla si ese correo está ahora en la lista: un correo ya usado sí responde (409).
  if (error.status === 'error' && error.accounts?.some((account) => account.email === email && account.status === 'pending_first_access'))
    return { ...error, applied: true, message: `La cuenta de ${values.name.trim()} se creó, pero su contraseña temporal no llegó. Usa «Restablecer contraseña» para obtener otra.` };
  return error;
}

export async function resetAccountPassword(ctx: AccountContext, account: TeamAccount): Promise<TemporaryOutcome> {
  const result = await TeamAccountsService.resetPassword(ctx.serverUrl, ctx.token, account.id, account.version);
  if (result.ok) return { status: 'temporary', account: result.account, temporaryPassword: result.temporaryPassword };
  const error = await settle(ctx, result);
  const latest = error.status === 'error' && error.accounts?.find((item) => item.id === account.id);
  if (error.status === 'error' && latest && latest.version > account.version && latest.mustChangePassword)
    return { ...error, applied: true, message: `La contraseña de ${account.name} se restableció, pero la temporal no llegó. Restablécela otra vez para obtenerla.` };
  return error;
}

const contains = (account: TeamAccount, changes: AccountChanges) => (Object.keys(changes) as (keyof AccountChanges)[]).every((key) => account[key] === changes[key]);

export async function updateAccount(ctx: AccountContext, account: TeamAccount, changes: AccountChanges): Promise<Outcome<TeamAccount>> {
  const result = await TeamAccountsService.update(ctx.serverUrl, ctx.token, account.id, account.version, changes);
  if (result.ok) return { status: 'done', account: result.account };
  const error = await settle(ctx, result);
  const latest = error.status === 'conflict' ? error.account : error.accounts?.find((item) => item.id === account.id);
  return latest && latest.version > account.version && contains(latest, changes) ? { status: 'done', account: latest } : error;
}

/** Quitar el acceso es suspender: la cuenta sigue en la lista y puede reactivarse. */
export async function removeAccess(ctx: AccountContext, account: TeamAccount): Promise<Outcome<TeamAccount>> {
  const result = await TeamAccountsService.removeAccess(ctx.serverUrl, ctx.token, account.id, account.version);
  if (result.ok) return { status: 'done', account: result.account };
  const error = await settle(ctx, result);
  const latest = error.status === 'conflict' ? error.account : error.accounts?.find((item) => item.id === account.id);
  return latest && !latest.isActive ? { status: 'done', account: latest } : error;
}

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
