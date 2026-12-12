/**
 * Gestor de cuentas SINTÉTICO con el contrato real de `shared/accounts.ts` y las reglas de `server/src/modules/users.ts`,
 * `account.ts` y `auth.ts` (contraseña temporal una vez, CAS por `version`, último ADMIN, límite de intentos). Puro: lo usan
 * las suites (`npm test`) y el backend de la E2E web, cada uno con su transporte.
 */
import {
  ACCOUNT_ERROR_CODES as CODES, CLIENT_UPDATE_REQUIRED_BODY, PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH, accountStatus, parseAccountRole, validateAccountFields,
  type AccountProfile, type TeamAccount,
} from '../../../shared/accounts';

export interface SyntheticReply { status: number; body: Record<string, unknown>; headers?: Record<string, string> }
export interface SyntheticRequest { method: string; path: string; query?: URLSearchParams; body?: any; actorId: string }
type Stored = Omit<TeamAccount, 'status' | 'organizationId' | 'canEditIdentity'> & { password: string };
export type SeedAccount = Partial<Stored> & Pick<TeamAccount, 'id' | 'name' | 'email' | 'role'>;

const reply = (status: number, body: Record<string, unknown>, headers?: Record<string, string>): SyntheticReply => ({ status, body, headers });
const isVersion = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 1;

export function createSyntheticTeam(organizationId: string, seeds: SeedAccount[], now: () => string = () => new Date().toISOString()) {
  const accounts = new Map<string, Stored>(seeds.map((seed) => [seed.id, {
    isActive: true, createdAt: '2026-09-01T12:00:00.000Z', version: 1, mustChangePassword: false, passwordChangedAt: null, lastLoginAt: null, lastSeenAt: null,
    phone: null, jobTitle: null, password: 'clave-sintetica', ...seed,
  }]));
  let seq = 0;
  const view = ({ password: _, ...account }: Stored): TeamAccount => ({ ...account, status: accountStatus(account), organizationId, canEditIdentity: true });
  const profile = (a: Stored): AccountProfile => ({
    id: a.id, name: a.name, email: a.email, role: a.role, version: a.version, phone: a.phone, jobTitle: a.jobTitle, mustChangePassword: a.mustChangePassword,
    passwordChangedAt: a.passwordChangedAt, lastLoginAt: a.lastLoginAt,
  });
  const noStore = { 'Cache-Control': 'no-store' };
  const temporary = () => `Kp7r-Nw4Q-x2Td-${String(++seq).padStart(4, '0')}`;
  const otherAdmins = (id: string) => [...accounts.values()].filter((a) => a.id !== id && a.isActive && a.role === 'ADMIN').length;
  const team = {
    accounts,
    /** Próximo cambio de contraseña: 429 del limitador del inicio de sesión. */
    passwordLimited: false,
    /** Correos de cuentas de organizaciones retiradas: únicos en toda la base. */
    retiredEmails: new Set<string>(),
    /** Contraseñas temporales emitidas, en orden (las pruebas comprueban que no quedan en ningún sitio). */
    issued: [] as string[],
    view: (id: string) => view(accounts.get(id)!),
    /** Otra persona edita la cuenta: sube la versión. */
    touch(id: string, changes: Partial<Stored> = {}) { const a = accounts.get(id)!; Object.assign(a, changes); a.version++; },
    handle({ method, path, query, body, actorId }: SyntheticRequest): SyntheticReply | null {
      const actor = accounts.get(actorId);
      if (!actor?.isActive) return reply(401, { error: 'No autorizado' });
      if (path === '/api/me/profile') {
        if (method === 'GET') return reply(200, { success: true, profile: profile(actor) }, noStore);
        if (method !== 'PATCH') return null;
        if (!isVersion(body?.baseVersion)) return reply(400, { error: 'baseVersion requerido' });
        const fields = validateAccountFields({ name: body.name, phone: body.phone, jobTitle: body.jobTitle });
        if (!fields.ok) return reply(400, { error: fields.error, code: CODES.invalidAccountFields });
        if (body.baseVersion !== actor.version) return reply(409, { error: 'Tu cuenta cambió en otro lugar; revisa los datos actuales.', code: CODES.versionConflict, current: profile(actor) });
        Object.assign(actor, fields.value);
        actor.version++;
        return reply(200, { success: true, profile: profile(actor) });
      }
      if (path === '/api/auth/password' && method === 'POST') {
        const current = typeof body?.currentPassword === 'string' ? body.currentPassword : '';
        const next = typeof body?.newPassword === 'string' ? body.newPassword : '';
        if (!current) return reply(400, { error: 'Escribe tu contraseña actual.', code: CODES.currentPasswordRequired });
        if (next.length < PASSWORD_MIN_LENGTH || next.length > PASSWORD_MAX_LENGTH)
          return reply(400, { error: `La contraseña nueva debe tener entre ${PASSWORD_MIN_LENGTH} y ${PASSWORD_MAX_LENGTH} caracteres.`, code: CODES.passwordTooShort });
        if (team.passwordLimited) return reply(429, { error: 'Demasiados intentos de inicio de sesión. Espera unos minutos e inténtalo de nuevo.', code: CODES.rateLimited }, { 'Retry-After': '600' });
        if (current !== actor.password) return reply(400, { error: 'La contraseña actual no es correcta.', code: CODES.wrongCurrentPassword });
        if (next === actor.password) return reply(400, { error: 'La contraseña nueva debe ser distinta de la actual.', code: CODES.passwordUnchanged });
        Object.assign(actor, { password: next, mustChangePassword: false, passwordChangedAt: now() });
        actor.version++;
        const token = `sintetico-${actor.id}-${++seq}`;
        const user = { id: actor.id, name: actor.name, email: actor.email, role: actor.role, organizationId, mustChangePassword: false };
        return reply(200, { success: true, token, user }, { ...noStore, 'X-Renewed-Token': token });
      }
      const match = path.match(/^\/api\/users(?:\/([^/]+)(\/reset-password)?)?$/);
      if (!match) return null;
      const [, rawId, reset] = match;
      if (actor.role !== 'ADMIN') return reply(403, { error: 'Solo ADMIN puede gestionar las cuentas' });
      if (!rawId && method === 'GET') return reply(200, { success: true, users: [...accounts.values()].map(view) });
      const owner = (email: string, exceptId?: string) => team.retiredEmails.has(email)
        ? reply(409, { error: 'Ese correo ya tiene una cuenta. Pide a quien opera el servidor que la traslade a Electsun.', code: CODES.emailInRetiredOrganization })
        : [...accounts.values()].some((a) => a.email === email && a.id !== exceptId) ? reply(409, { error: 'Ese correo ya pertenece a otra cuenta del equipo.', code: CODES.emailTaken }) : null;
      if (!rawId && method === 'POST') {
        if (body?.password !== undefined) return reply(400, { ...CLIENT_UPDATE_REQUIRED_BODY });
        const fields = validateAccountFields({ name: body?.name ?? '', email: body?.email ?? '', phone: body?.phone, jobTitle: body?.jobTitle });
        if (!fields.ok) return reply(400, { error: fields.error, code: CODES.invalidAccountFields });
        const role = parseAccountRole(body.role ?? 'EDITOR');
        if (!role) return reply(400, { error: 'Rol inválido.', code: CODES.invalidAccountFields });
        const taken = owner(fields.value.email!);
        if (taken) return taken;
        const password = temporary();
        team.issued.push(password);
        const id = `usr-sintetica-${++seq}`;
        accounts.set(id, {
          id, name: fields.value.name!, email: fields.value.email!, role, phone: fields.value.phone ?? null, jobTitle: fields.value.jobTitle ?? null, password,
          isActive: true, createdAt: now(), version: 1, mustChangePassword: true, passwordChangedAt: null, lastLoginAt: null, lastSeenAt: null,
        });
        return reply(200, { success: true, user: team.view(id), temporaryPassword: password }, noStore);
      }
      if (!rawId) return null;
      const id = decodeURIComponent(rawId);
      const baseVersion = method === 'DELETE' ? Number(query?.get('baseVersion')) : body?.baseVersion;
      if (!isVersion(baseVersion) || body?.password !== undefined) return reply(400, { ...CLIENT_UPDATE_REQUIRED_BODY });
      if (reset && id === actor.id) return reply(400, { error: 'Para cambiar tu propia contraseña usa «Mi cuenta».', code: CODES.selfResetForbidden });
      if (id === actor.id && (method === 'DELETE' || body?.isActive === false)) return reply(400, { error: 'No puedes suspender tu propia cuenta.', code: CODES.selfSuspendForbidden });
      const account = accounts.get(id);
      if (!account) return reply(404, { error: 'Miembro no encontrado' });
      if (account.version !== baseVersion) return reply(409, { error: 'La cuenta cambió mientras la editabas; revisa los datos actuales.', code: CODES.versionConflict, current: team.view(id) });
      if (reset && method === 'POST') {
        const password = temporary();
        team.issued.push(password);
        // Como la API (`KEEP_OWN_PASSWORD_DATE`): una cuenta con contraseña propia sin fecha recibe la de su creación.
        Object.assign(account, { password, passwordChangedAt: account.passwordChangedAt ?? (account.mustChangePassword ? null : account.createdAt), mustChangePassword: true });
        account.version++;
        return reply(200, { success: true, user: team.view(id), temporaryPassword: password }, noStore);
      }
      const lastAdmin = reply(409, { error: 'La organización debe conservar un administrador activo', code: CODES.lastAdmin });
      if (method === 'DELETE') {
        if (account.role === 'ADMIN' && account.isActive && !otherAdmins(id)) return lastAdmin;
        account.isActive = false;
        account.version++;
        return reply(200, { success: true, deletedId: id, user: team.view(id) });
      }
      if (method !== 'PATCH') return null;
      const fields = validateAccountFields({ name: body.name, email: body.email, phone: body.phone, jobTitle: body.jobTitle });
      if (!fields.ok) return reply(400, { error: fields.error, code: CODES.invalidAccountFields });
      const role = body.role === undefined ? account.role : parseAccountRole(body.role);
      if (!role) return reply(400, { error: 'Rol inválido.', code: CODES.invalidAccountFields });
      const isActive = body.isActive ?? account.isActive;
      if (account.role === 'ADMIN' && account.isActive && !(isActive && role === 'ADMIN') && !otherAdmins(id)) return lastAdmin;
      const taken = fields.value.email && fields.value.email !== account.email ? owner(fields.value.email, id) : null;
      if (taken) return taken;
      Object.assign(account, fields.value, { role, isActive });
      account.version++;
      return reply(200, { success: true, user: team.view(id) });
    },
  };
  return team;
}
export type SyntheticTeam = ReturnType<typeof createSyntheticTeam>;
