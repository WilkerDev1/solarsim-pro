/**
 * Vida de las cuentas sintéticas (contrato de `shared/accounts.ts`): contraseña temporal, restablecimiento, suspensión,
 * límite de intentos y ficha propia. Lo usa `mockBackend.ts`; sin tocar nada se comporta como siempre (cuentas normales).
 */
import { ACCOUNT_ERROR_CODES, PASSWORD_CHANGE_REQUIRED_BODY, PASSWORD_MIN_LENGTH } from '../../shared/accounts';
import { ACCOUNTS, FEATURE_SETTINGS, ORG_ID, ORG_NAME, userJson, type SyntheticAccount } from './fixtures';

type Role = keyof typeof ACCOUNTS;
interface Entry { account: SyntheticAccount; mustChange: boolean; active: boolean; version: number; phone: string | null; jobTitle: string | null; dead: Set<string>; expired: Set<string> }
export interface AccountReply { status: number; body: unknown; headers?: Record<string, string> }

export interface AccountLifecycle {
  /** Cambia nombre, correo, teléfono o cargo de una cuenta. */
  edit(role: Role, patch: Partial<Pick<SyntheticAccount, 'name' | 'email' | 'role'> & Pick<Entry, 'phone' | 'jobTitle'>>): void;
  /** ADMIN crea o restablece: contraseña temporal y, salvo `keepSession`, todas las sesiones fuera. */
  temporaryPassword(role: Role, password: string, options?: { keepSession?: boolean }): void;
  /** Todas las sesiones de la cuenta caducan (`session_expired`); la contraseña sigue valiendo. */
  expire(role: Role): void;
  suspend(role: Role): void;
  reactivate(role: Role): void;
  limitPasswordAttempts(active: boolean): void;
  find(token: string): SyntheticAccount | undefined;
  /** Respuesta de las rutas de cuenta y de los rechazos; `null` = que siga la ruta de datos. */
  handle(method: string, path: string, token: string, body: any, profile: () => { version: number; profile: Record<string, unknown> }): AccountReply | null;
}

export function createAccountLifecycle(): AccountLifecycle {
  const entries = Object.fromEntries(Object.entries(ACCOUNTS).map(([role, account]) => [role, { account: { ...account }, mustChange: false, active: true, version: 1, phone: null, jobTitle: null, dead: new Set<string>(), expired: new Set<string>() }])) as Record<Role, Entry>;
  let limited = false;
  let seq = 0;
  const revoke = (entry: Entry) => { entry.dead.add(entry.account.token); entry.account.token = `e2e-token-${entry.account.id}-${++seq}`; };
  const user = (entry: Entry) => ({ ...userJson(entry.account), mustChangePassword: entry.mustChange });
  const session = (entry: Entry): AccountReply => ({ status: 200, body: { success: true, token: entry.account.token, user: user(entry), ...(entry.mustChange ? { code: ACCOUNT_ERROR_CODES.passwordChangeRequired } : {}) } });
  const profileOf = (entry: Entry) => ({ id: entry.account.id, name: entry.account.name, email: entry.account.email, role: entry.account.role, version: entry.version, phone: entry.phone, jobTitle: entry.jobTitle, mustChangePassword: entry.mustChange, passwordChangedAt: null, lastLoginAt: null });
  const error = (status: number, code: string, text: string): AccountReply => ({ status, body: { error: text, code } });
  const disabled = () => error(403, ACCOUNT_ERROR_CODES.accountDisabled, 'Esta cuenta ha sido desactivada por el administrador');
  const active = (token: string) => Object.values(entries).find((entry) => entry.active && entry.account.token === token);
  return {
    edit(role, { phone, jobTitle, ...account }) {
      const entry = entries[role];
      Object.assign(entry.account, account);
      if (phone !== undefined) entry.phone = phone;
      if (jobTitle !== undefined) entry.jobTitle = jobTitle;
      entry.version++;
    },
    temporaryPassword(role, password, options = {}) {
      const entry = entries[role];
      entry.account.password = password;
      entry.mustChange = true;
      entry.version++;
      if (!options.keepSession) revoke(entry);
    },
    expire(role) { const entry = entries[role]; entry.expired.add(entry.account.token); revoke(entry); },
    suspend(role) { entries[role].active = false; revoke(entries[role]); },
    reactivate(role) { entries[role].active = true; },
    limitPasswordAttempts(value) { limited = value; },
    find: (token) => active(token)?.account,
    handle(method, path, token, body, companyProfile) {
      if (path === '/api/auth/login' && method === 'POST') {
        const entry = Object.values(entries).find((item) => item.account.email === body?.email && item.account.password === body?.password);
        if (!entry) return error(401, ACCOUNT_ERROR_CODES.invalidCredentials, 'Credenciales inválidas');
        return entry.active ? session(entry) : disabled();
      }
      if (path === '/api/auth/register') return null;
      const entry = active(token);
      if (!entry) {
        const former = Object.values(entries).find((item) => item.dead.has(token));
        if (former && (path === '/api/auth/me' || path === '/api/auth/refresh'))
          return former.expired.has(token) && former.active ? error(401, ACCOUNT_ERROR_CODES.sessionExpired, 'Tu sesión caducó: vuelve a iniciar sesión.') : former.active ? error(401, ACCOUNT_ERROR_CODES.credentialsChanged, 'Tu contraseña o tu acceso cambiaron: vuelve a iniciar sesión.') : disabled();
        return { status: 401, body: { error: 'No autorizado' } };
      }
      if (path === '/api/auth/me' || path === '/api/auth/refresh') return session(entry);
      if (path === '/api/auth/password' && method === 'POST') {
        if (!body?.currentPassword) return error(400, ACCOUNT_ERROR_CODES.currentPasswordRequired, 'Escribe tu contraseña actual.');
        if (String(body.newPassword ?? '').length < PASSWORD_MIN_LENGTH) return error(400, ACCOUNT_ERROR_CODES.passwordTooShort, 'La contraseña nueva debe tener entre 8 y 256 caracteres.');
        // Como la API real: `Retry-After` no está en `exposeHeaders`, así que otro origen no puede leerlo.
        if (limited) return { ...error(429, ACCOUNT_ERROR_CODES.rateLimited, 'Demasiados intentos de inicio de sesión. Espera unos minutos e inténtalo de nuevo.'), headers: { 'Retry-After': '600' } };
        if (body.currentPassword !== entry.account.password) return error(400, ACCOUNT_ERROR_CODES.wrongCurrentPassword, 'La contraseña actual no es correcta.');
        if (body.newPassword === entry.account.password) return error(400, ACCOUNT_ERROR_CODES.passwordUnchanged, 'La contraseña nueva debe ser distinta de la actual.');
        entry.account.password = body.newPassword;
        entry.mustChange = false;
        entry.version++;
        revoke(entry);
        return { ...session(entry), headers: { 'X-Renewed-Token': entry.account.token } };
      }
      if (entry.mustChange) return { status: 403, body: PASSWORD_CHANGE_REQUIRED_BODY };
      if (path === '/api/me/profile' && method === 'GET') return { status: 200, body: { success: true, profile: profileOf(entry) } };
      if (path === '/api/bootstrap' && method === 'GET')
        return { status: 200, body: { success: true, user: user(entry), organization: { id: ORG_ID, name: ORG_NAME }, account: profileOf(entry), companyProfile: companyProfile(), featurePolicy: { version: 1, settings: FEATURE_SETTINGS }, aiKeys: { status: {} }, minClientVersion: '2.9.0', apiVersion: 'e2e', serverTime: new Date().toISOString() } };
      return null;
    },
  };
}
