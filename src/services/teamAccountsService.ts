/**
 * Transporte del gestor de cuentas (`/api/users`, `/api/me/profile`; contrato en
 * `shared/accounts.ts`). Las contraseñas temporales pasan por aquí una vez y solo como valor devuelto: nunca se registran.
 */
import { networkErrorMessage } from '../features/session/cloudAccess';
import type { AccountProfile, TeamAccount } from '../../shared/accounts';
import type { AccountRole, ModuleOverrides } from '../../shared/permissions';
import { apiFetch } from './syncService';

export interface AccountFailure {
  ok: false;
  /** Texto legible de la API (o del fallo de red); se ramifica solo por `code`. */
  error: string;
  code?: string;
  status?: number;
  /** 409 `version_conflict`: la cuenta como está en el servidor. */
  current?: unknown;
  /** Sin respuesta válida del servidor: el cambio pudo haberse aplicado. */
  unconfirmed?: boolean;
}
export type AccountResult<T> = ({ ok: true } & T) | AccountFailure;
export interface AccountChanges {
  name?: string; email?: string; phone?: string | null; jobTitle?: string | null; role?: AccountRole; isActive?: boolean;
  /** Excepciones por módulo, dispersas; sin la clave la API las conserva (salvo cambio de rol, que las reinicia). */
  permissionOverrides?: ModuleOverrides;
}

const OLD_SERVER = 'Este servidor todavía no admite el gestor de cuentas. Hay que actualizar la API.';

async function request<T>(serverUrl: string, token: string, method: string, path: string, body: unknown, read: (data: any) => T | null): Promise<AccountResult<T>> {
  try {
    const response = await apiFetch(serverUrl, token, `/api/${path}`, { method, body });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data?.success)
      return {
        ok: false, status: response.status, error: typeof data?.error === 'string' ? data.error : response.status === 404 ? OLD_SERVER : `No se pudo completar la operación (HTTP ${response.status}).`,
        ...(typeof data?.code === 'string' ? { code: data.code } : {}), ...(data?.current ? { current: data.current } : {}), ...(response.status >= 500 || response.ok ? { unconfirmed: true } : {}),
      };
    const value = read(data);
    return value ? { ok: true, ...value } : { ok: false, status: response.status, error: OLD_SERVER, unconfirmed: true };
  } catch (error) {
    return { ok: false, error: networkErrorMessage(error, 'No se pudo conectar con el servidor.'), unconfirmed: true };
  }
}

const versioned = (value: any): boolean => !!value && typeof value.id === 'string' && Number.isSafeInteger(value.version);
const readAccount = (data: any) => (versioned(data.user) ? { account: data.user as TeamAccount } : null);
const readTemporary = (data: any) => (versioned(data.user) && typeof data.temporaryPassword === 'string' && data.temporaryPassword
  ? { account: data.user as TeamAccount, temporaryPassword: data.temporaryPassword as string } : null);
const readProfile = (data: any) => (versioned(data.profile) ? { profile: data.profile as AccountProfile } : null);
const userPath = (id: string) => `users/${encodeURIComponent(id)}`;

export const TeamAccountsService = {
  list: (server: string, token: string) => request(server, token, 'GET', 'users', undefined, (data) =>
    (Array.isArray(data.users) && data.users.every((user: any) => versioned(user) && typeof user.status === 'string') ? { accounts: data.users as TeamAccount[] } : null)),
  create: (server: string, token: string, fields: { name: string; email: string; role: AccountRole; phone: string | null; jobTitle: string | null; permissionOverrides?: ModuleOverrides }) =>
    request(server, token, 'POST', 'users', fields, readTemporary),
  update: (server: string, token: string, id: string, baseVersion: number, changes: AccountChanges) => request(server, token, 'PATCH', userPath(id), { baseVersion, ...changes }, readAccount),
  resetPassword: (server: string, token: string, id: string, baseVersion: number) => request(server, token, 'POST', `${userPath(id)}/reset-password`, { baseVersion }, readTemporary),
  removeAccess: (server: string, token: string, id: string, baseVersion: number) => request(server, token, 'DELETE', `${userPath(id)}?baseVersion=${baseVersion}`, undefined, readAccount),
  profile: (server: string, token: string) => request(server, token, 'GET', 'me/profile', undefined, readProfile),
  updateProfile: (server: string, token: string, baseVersion: number, changes: Pick<AccountChanges, 'phone' | 'jobTitle'>) => request(server, token, 'PATCH', 'me/profile', { baseVersion, ...changes }, readProfile),
};
