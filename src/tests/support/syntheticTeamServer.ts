/**
 * Servidor de cuentas SINTÉTICO, el único de las pruebas: contrato de `shared/accounts.ts` y reglas de
 * `server/src/security.ts` y `server/src/modules/{auth,users,account}.ts` (sesiones con `auth_version`, contraseña temporal
 * con `PASSWORD_CHANGE_ALLOWED_PATHS`, CAS por `version`, último ADMIN, límite de intentos, permisos por módulo con
 * `permissionOverrides` dispersas y el rol CATALOGO de la fase P2). Puro: lo usan las suites
 * (`npm test`) y el backend de la E2E web, cada uno con su transporte. Si cambia el servidor real, cambia aquí.
 */
import {
  ACCOUNT_ERROR_CODES as CODES, CLIENT_UPDATE_REQUIRED_BODY, LAST_SEEN_THROTTLE_MS, PASSWORD_CHANGE_ALLOWED_PATHS, PASSWORD_CHANGE_REQUIRED_BODY, PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH,
  REGISTRATION_DISABLED_BODY, accountStatus, parseAccountRole, validateAccountFields, type AccountProfile, type SessionUser, type TeamAccount,
} from '../../../shared/accounts';
import { effectivePermissions, parsePermissionRole, validateModuleOverrides, type ModuleOverrides } from '../../../shared/permissions';

export interface SyntheticReply { status: number; body: Record<string, unknown>; headers?: Record<string, string> }
export interface SyntheticRequest { method: string; path: string; query?: URLSearchParams; body?: any; token?: string }
/** `authVersion`: sube al restablecer, suspender o cambiar la contraseña; los tokens emitidos antes dejan de valer. */
export type StoredAccount = Omit<TeamAccount, 'status' | 'organizationId' | 'canEditIdentity' | 'permissions' | 'permissionOverrides'> & {
  /** Excepciones dispersas sobre los valores del rol (`users.module_permissions`). */
  permissionOverrides: ModuleOverrides;
  password: string;
  authVersion: number;
};
export type SeedAccount = Partial<StoredAccount> & Pick<StoredAccount, 'id' | 'name' | 'email' | 'role'>;
/**
 * Rol CATALOGO en una cuenta sintética. `TeamAccount['role']` lo incluye cuando la fase P2 amplía `ACCOUNT_ROLES`;
 * hasta entonces este tipo lo deja escribir sin tocar el contrato.
 */
export const CATALOGO_ROLE = 'CATALOGO' as TeamAccount['role'];
export interface SyntheticTeamOptions {
  organizationName?: string;
  now?: () => string;
  /** `false`: API anterior a la migración 019, sin permisos por módulo ni rol CATALOGO. */
  modulePermissions?: boolean;
  /** Lo que `/api/bootstrap` añade a la cuenta; sin él, la ruta no existe (API 2.17.1). */
  bootstrap?: () => { companyProfile: { version: number; profile: Record<string, unknown> }; featurePolicy: { version: number; settings: object } };
}

const reply = (status: number, body: Record<string, unknown>, headers?: Record<string, string>): SyntheticReply => ({ status, body, headers });
const fail = (status: number, error: string, code?: string, headers?: Record<string, string>) => reply(status, { error, ...(code ? { code } : {}) }, headers);
const isVersion = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 1;
const noStore = { 'Cache-Control': 'no-store' };

export function createSyntheticTeam(organizationId: string, seeds: SeedAccount[], { organizationName = 'Electsun S.R.L.', now = () => new Date().toISOString(), bootstrap, modulePermissions = true }: SyntheticTeamOptions = {}) {
  const accounts = new Map<string, StoredAccount>(seeds.map((seed) => [seed.id, {
    isActive: true, createdAt: '2026-09-01T12:00:00.000Z', version: 1, authVersion: 0, mustChangePassword: false, passwordChangedAt: null, lastLoginAt: null, lastSeenAt: null,
    phone: null, jobTitle: null, password: 'clave-sintetica', permissionOverrides: {}, ...seed,
  }]));
  const parseRole = (value: unknown) => (modulePermissions ? parsePermissionRole(value) as TeamAccount['role'] | null : parseAccountRole(value));
  /** Token → cuenta y `auth_version` con que se firmó; `expired`: fuera de la ventana de renovación. */
  const tokens = new Map<string, { id: string; authVersion: number; expired?: boolean }>();
  let seq = 0;
  const view = ({ password: _, authVersion: __, permissionOverrides, ...account }: StoredAccount): TeamAccount => ({
    ...account, status: accountStatus(account), organizationId, canEditIdentity: true,
    ...(modulePermissions ? { permissions: effectivePermissions({ role: account.role, overrides: permissionOverrides }), permissionOverrides: { ...permissionOverrides } } : {}),
  });
  const profile = (a: StoredAccount): AccountProfile => ({
    id: a.id, name: a.name, email: a.email, role: a.role, version: a.version, phone: a.phone, jobTitle: a.jobTitle, mustChangePassword: a.mustChangePassword,
    passwordChangedAt: a.passwordChangedAt, lastLoginAt: a.lastLoginAt,
  });
  const sessionUser = (a: StoredAccount): SessionUser => ({ id: a.id, name: a.name, email: a.email, role: a.role, organizationId, organizationName, authVersion: a.authVersion, mustChangePassword: a.mustChangePassword });
  const issue = (id: string): string => {
    const token = `sintetico-${id}-${++seq}`;
    tokens.set(token, { id, authVersion: accounts.get(id)!.authVersion });
    return token;
  };
  const sessionBody = (a: StoredAccount, token: string) => ({ success: true, token, user: sessionUser(a), ...(a.mustChangePassword ? { code: CODES.passwordChangeRequired } : {}) });
  const temporary = () => `Kp7r-Nw4Q-x2Td-${String(++seq).padStart(4, '0')}`;
  const otherAdmins = (id: string) => [...accounts.values()].filter((a) => a.id !== id && a.isActive && a.role === 'ADMIN').length;
  const rateLimited = () => fail(429, 'Demasiados intentos de inicio de sesión. Espera unos minutos e inténtalo de nuevo.', CODES.rateLimited, { 'Retry-After': '600' });
  const seen = (a: StoredAccount) => { if (!a.lastSeenAt || Date.parse(now()) - Date.parse(a.lastSeenAt) > LAST_SEEN_THROTTLE_MS) a.lastSeenAt = now(); };
  /** Contraseña temporal: sesiones fuera, y una contraseña propia sin fecha recibe la de creación (`KEEP_OWN_PASSWORD_DATE`). */
  const reset = (a: StoredAccount, password: string) => {
    Object.assign(a, { password, passwordChangedAt: a.passwordChangedAt ?? (a.mustChangePassword ? null : a.createdAt), mustChangePassword: true });
    a.authVersion++;
    a.version++;
  };
  const setActive = (a: StoredAccount, isActive: boolean) => {
    if (a.isActive && !isActive) a.authVersion++;
    a.isActive = isActive;
    a.version++;
  };
  /** `authenticate` del servidor: firma, cuenta activa y `auth_version` vigente. */
  const sessionOf = (token = ''): StoredAccount | null => {
    const claims = tokens.get(token);
    const account = claims && !claims.expired ? accounts.get(claims.id) : undefined;
    return account?.isActive && account.authVersion === claims!.authVersion ? account : null;
  };
  /** `explainRejectedSession`. */
  const rejected = (token = ''): SyntheticReply => {
    const claims = tokens.get(token);
    const account = claims && accounts.get(claims.id);
    if (claims?.expired) return fail(401, 'Tu sesión caducó: vuelve a iniciar sesión.', CODES.sessionExpired);
    if (account && !account.isActive) return fail(403, 'Esta cuenta ha sido desactivada por el administrador', CODES.accountDisabled);
    if (account && account.authVersion !== claims!.authVersion) return fail(401, 'Tu contraseña o tu acceso cambiaron: vuelve a iniciar sesión.', CODES.credentialsChanged);
    return fail(401, 'No autorizado / Token inválido o expirado');
  };

  const login = (body: any): SyntheticReply => {
    const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
    if (!email || !body?.password) return fail(400, 'Correo y contraseña requeridos');
    if (team.passwordLimited) return rateLimited();
    const account = [...accounts.values()].find((item) => item.email === email);
    if (!account || account.password !== body.password) return fail(401, 'Credenciales inválidas', CODES.invalidCredentials);
    if (!account.isActive) return fail(403, 'Esta cuenta ha sido desactivada por el administrador', CODES.accountDisabled);
    account.lastLoginAt = now();
    return reply(200, sessionBody(account, issue(account.id)));
  };
  const changePassword = (actor: StoredAccount, body: any): SyntheticReply => {
    const current = typeof body?.currentPassword === 'string' ? body.currentPassword : '';
    const next = typeof body?.newPassword === 'string' ? body.newPassword : '';
    if (!current) return fail(400, 'Escribe tu contraseña actual.', CODES.currentPasswordRequired);
    if (next.length < PASSWORD_MIN_LENGTH || next.length > PASSWORD_MAX_LENGTH)
      return fail(400, `La contraseña nueva debe tener entre ${PASSWORD_MIN_LENGTH} y ${PASSWORD_MAX_LENGTH} caracteres.`, CODES.passwordTooShort);
    if (team.passwordLimited) return rateLimited();
    if (current !== actor.password) return fail(400, 'La contraseña actual no es correcta.', CODES.wrongCurrentPassword);
    if (next === actor.password) return fail(400, 'La contraseña nueva debe ser distinta de la actual.', CODES.passwordUnchanged);
    Object.assign(actor, { password: next, mustChangePassword: false, passwordChangedAt: now() });
    actor.authVersion++;
    actor.version++;
    const token = issue(actor.id);
    return reply(200, sessionBody(actor, token), { ...noStore, 'X-Renewed-Token': token });
  };
  const ownProfile = (actor: StoredAccount, method: string, body: any): SyntheticReply | null => {
    if (method === 'GET') return reply(200, { success: true, profile: profile(actor) }, noStore);
    if (method !== 'PATCH') return null;
    if (!isVersion(body?.baseVersion)) return fail(400, 'baseVersion requerido');
    const fields = validateAccountFields({ name: body.name, phone: body.phone, jobTitle: body.jobTitle });
    if (!fields.ok) return fail(400, fields.error, CODES.invalidAccountFields);
    if (body.baseVersion !== actor.version) return reply(409, { error: 'Tu cuenta cambió en otro lugar; revisa los datos actuales.', code: CODES.versionConflict, current: profile(actor) });
    Object.assign(actor, fields.value);
    actor.version++;
    return reply(200, { success: true, profile: profile(actor) }, noStore);
  };
  const emailConflict = (email: string, exceptId?: string) => team.retiredEmails.has(email)
    ? fail(409, 'Ese correo ya tiene una cuenta. Pide a quien opera el servidor que la traslade a Electsun.', CODES.emailInRetiredOrganization)
    : [...accounts.values()].some((a) => a.email === email && a.id !== exceptId) ? fail(409, 'Ese correo ya pertenece a otra cuenta del equipo.', CODES.emailTaken) : null;
  const createAccount = (body: any): SyntheticReply => {
    if (body?.password !== undefined) return reply(400, { ...CLIENT_UPDATE_REQUIRED_BODY });
    if (body?.name === undefined || body?.email === undefined) return fail(400, 'Nombre y correo requeridos.', CODES.invalidAccountFields);
    const fields = validateAccountFields({ name: body.name, email: body.email, phone: body.phone, jobTitle: body.jobTitle });
    if (!fields.ok) return fail(400, fields.error, CODES.invalidAccountFields);
    const role = parseRole(body.role ?? 'EDITOR');
    if (!role) return fail(400, 'Rol inválido.', CODES.invalidAccountFields);
    const overrides = modulePermissions && body.permissionOverrides !== undefined ? validateModuleOverrides(role, body.permissionOverrides) : { ok: true as const, value: {} };
    if (!overrides.ok) return fail(400, overrides.error, CODES.invalidAccountFields);
    const taken = emailConflict(fields.value.email!);
    if (taken) return taken;
    const password = temporary();
    team.issued.push(password);
    const id = `usr-sintetica-${++seq}`;
    accounts.set(id, {
      id, name: fields.value.name!, email: fields.value.email!, role, phone: fields.value.phone ?? null, jobTitle: fields.value.jobTitle ?? null, password,
      isActive: true, createdAt: now(), version: 1, authVersion: 0, mustChangePassword: true, passwordChangedAt: null, lastLoginAt: null, lastSeenAt: null, permissionOverrides: overrides.value,
    });
    return reply(200, { success: true, user: team.view(id), temporaryPassword: password }, noStore);
  };
  const manage = (actor: StoredAccount, { method, path, query, body }: SyntheticRequest): SyntheticReply | null => {
    const match = path.match(/^\/api\/users(?:\/([^/]+)(\/reset-password)?)?$/);
    if (!match) return null;
    const [, rawId, resets] = match;
    if (actor.role !== 'ADMIN') return fail(403, 'Solo ADMIN puede gestionar las cuentas');
    if (!rawId) {
      if (method === 'POST') return createAccount(body);
      return method === 'GET' ? reply(200, { success: true, users: [...accounts.values()].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt)).map(view) }) : null;
    }
    const id = decodeURIComponent(rawId);
    const own = id === actor.id;
    const removes = method === 'DELETE';
    const edits = method === 'PATCH';
    const resetsPassword = method === 'POST' && !!resets;
    if (!removes && !edits && !resetsPassword) return null;
    const baseVersion = removes ? Number(query?.get('baseVersion')) : body?.baseVersion;
    if (!isVersion(baseVersion) || (edits && body.password !== undefined)) return reply(400, { ...CLIENT_UPDATE_REQUIRED_BODY });
    const fields = edits ? validateAccountFields({ name: body.name, email: body.email, phone: body.phone, jobTitle: body.jobTitle }) : { ok: true as const, value: {} as { email?: string } };
    if (!fields.ok) return fail(400, fields.error, CODES.invalidAccountFields);
    const requestedRole = edits && body.role !== undefined ? parseRole(body.role) : undefined;
    if (requestedRole === null) return fail(400, 'Rol inválido.', CODES.invalidAccountFields);
    if (edits && body.isActive !== undefined && typeof body.isActive !== 'boolean') return fail(400, 'Estado inválido.', CODES.invalidAccountFields);
    if (own && resetsPassword) return fail(400, 'Para cambiar tu propia contraseña usa «Mi cuenta».', CODES.selfResetForbidden);
    if (own && removes) return fail(400, 'No puedes retirar tu propio acceso', CODES.selfSuspendForbidden);
    if (own && edits && body.isActive === false) return fail(400, 'No puedes suspender tu propia cuenta.', CODES.selfSuspendForbidden);
    const account = accounts.get(id);
    if (!account) return fail(404, 'Miembro no encontrado');
    if (account.version !== baseVersion) return reply(409, { error: 'La cuenta cambió mientras la editabas; revisa los datos actuales.', code: CODES.versionConflict, current: team.view(id) });
    if (resetsPassword) {
      const password = temporary();
      team.issued.push(password);
      reset(account, password);
      return reply(200, { success: true, user: team.view(id), temporaryPassword: password }, noStore);
    }
    const role = requestedRole ?? account.role;
    // Sin la clave se conservan, salvo cambio de rol (→ `{}`); con ella se validan contra el rol que queda.
    const roleChanged = role !== account.role;
    const overrides = !modulePermissions ? { ok: true as const, value: account.permissionOverrides }
      : edits && body.permissionOverrides !== undefined ? validateModuleOverrides(role, body.permissionOverrides) : { ok: true as const, value: roleChanged ? {} : account.permissionOverrides };
    if (!overrides.ok) return fail(400, overrides.error, CODES.invalidAccountFields);
    const isActive = removes ? false : body.isActive ?? account.isActive;
    if (account.role === 'ADMIN' && account.isActive && !(isActive && role === 'ADMIN') && !otherAdmins(id)) return fail(409, 'La organización debe conservar un administrador activo', CODES.lastAdmin);
    const taken = fields.value.email && fields.value.email !== account.email ? emailConflict(fields.value.email, id) : null;
    if (taken) return taken;
    Object.assign(account, fields.value, { role, permissionOverrides: overrides.value });
    setActive(account, isActive);
    return reply(200, { success: true, ...(removes ? { deletedId: id } : {}), user: team.view(id) });
  };

  const team = {
    accounts,
    tokens,
    /** Límite de intentos (por correo e IP) alcanzado: 429 al entrar y al cambiar la contraseña. */
    passwordLimited: false,
    /** Correos de cuentas de organizaciones retiradas: únicos en toda la base. */
    retiredEmails: new Set<string>(),
    /** Contraseñas temporales emitidas por la API, en orden (las pruebas comprueban que no quedan en ningún sitio). */
    issued: [] as string[],
    view: (id: string) => view(accounts.get(id)!),
    profile: (id: string) => profile(accounts.get(id)!),
    issue,
    /** Cuenta de una sesión válida, sin mirar la contraseña temporal. */
    sessionOf,
    // ── Lo que otra persona (un ADMIN, el paso del tiempo) hace fuera de la app ──
    /** Otra persona edita la cuenta: sube la versión. */
    touch(id: string, changes: Partial<StoredAccount> = {}) { const a = accounts.get(id)!; Object.assign(a, changes); a.version++; },
    /** Otro ADMIN restablece la contraseña, con una temporal conocida. Como la API, cierra todas sus sesiones. */
    resetPassword(id: string, password: string) { reset(accounts.get(id)!, password); },
    suspend(id: string) { setActive(accounts.get(id)!, false); },
    reactivate(id: string) { setActive(accounts.get(id)!, true); },
    /** Todas las sesiones de la cuenta salen de la ventana de renovación (`session_expired`); la contraseña sigue valiendo. */
    expire(id: string) { for (const claims of tokens.values()) if (claims.id === id) claims.expired = true; },
    /**
     * Rutas de cuenta y rechazos comunes a toda ruta con sesión (401 y 403 `password_change_required`). `null`: sesión
     * válida en una ruta de datos, que responde quien llama.
     */
    handle(request: SyntheticRequest): SyntheticReply | null {
      const { method, path, body, token } = request;
      if (path === '/api/auth/login' && method === 'POST') return login(body);
      if (path === '/api/auth/register') return reply(403, { ...REGISTRATION_DISABLED_BODY });
      const actor = sessionOf(token);
      const renews = path === '/api/auth/me' || path === '/api/auth/refresh';
      if (!actor) return renews ? rejected(token) : fail(401, 'No autorizado');
      if (actor.mustChangePassword && !(PASSWORD_CHANGE_ALLOWED_PATHS as readonly string[]).includes(path)) return reply(403, { ...PASSWORD_CHANGE_REQUIRED_BODY });
      if (renews) {
        seen(actor);
        const renewed = issue(actor.id);
        return reply(200, sessionBody(actor, renewed), { 'X-Renewed-Token': renewed });
      }
      if (path === '/api/sync/pull') seen(actor);
      if (path === '/api/auth/password' && method === 'POST') return changePassword(actor, body);
      if (path === '/api/me/profile') return ownProfile(actor, method, body);
      if (path === '/api/bootstrap' && method === 'GET' && bootstrap)
        return reply(200, {
          success: true, user: sessionUser(actor), organization: { id: organizationId, name: organizationName }, account: profile(actor), ...bootstrap(),
          aiKeys: { status: {} }, minClientVersion: '2.9.0', apiVersion: 'sintética', serverTime: now(),
        }, noStore);
      return manage(actor, request);
    },
  };
  return team;
}
export type SyntheticTeam = ReturnType<typeof createSyntheticTeam>;
