/**
 * API de cuentas SINTÉTICA para las suites de sesión: mismos códigos y reglas que `server/src/modules/auth.ts`
 * (contraseña temporal, `auth_version`, suspensión, ventana de renovación, límite de intentos) y propuestas en memoria con
 * CAS por versión. Se instala como `fetch`; nunca sale a la red.
 */
import { ACCOUNT_ERROR_CODES, PASSWORD_CHANGE_REQUIRED_BODY, PASSWORD_MIN_LENGTH, type AccountProfile, type AccountRole } from '../../../shared/accounts';
import { DEFAULT_FEATURE_SETTINGS } from '../../../shared/applicationFeatures';
import type { ProjectSimulation } from '../../types';

export interface SyntheticUser {
  id: string; name: string; email: string; role: AccountRole; password: string;
  phone: string | null; jobTitle: string | null;
  authVersion: number; version: number; active: boolean; mustChange: boolean;
}

export const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });

export function installSyntheticAccountsApi(serverUrl: string, organizationId: string, users: Array<Partial<SyntheticUser> & { id: string; email: string; password: string }>) {
  const accounts = new Map<string, SyntheticUser>(users.map((u) => [u.id, { name: u.id, role: 'EDITOR', phone: null, jobTitle: null, authVersion: 1, version: 1, active: true, mustChange: false, ...u }]));
  const api = {
    accounts,
    /** Token → cuenta y `auth_version` con que se emitió. */
    tokens: new Map<string, { id: string; authVersion: number; expired?: boolean }>(),
    projects: new Map<string, ProjectSimulation>(),
    /** Autor de cada envío aceptado, como lo registra el servidor. */
    pushes: [] as Array<{ userId: string; ids: string[] }>,
    /** Cada petición, como `MÉTODO /ruta`; hacia otro servidor, con su origen (se anota aunque después falle). */
    seen: [] as string[],
    bodies: [] as Array<{ path: string; body: any }>,
    online: true,
    passwordLimited: null as { retryAfter?: string } | null,
    failPush: false,
    /** Sin `/api/bootstrap` ni `/api/me/profile` (API 2.17.1). */
    legacy: false,
    beforePasswordResponse: null as null | (() => void),
    user: (id: string) => accounts.get(id)!,
    /** Un ADMIN restablece la contraseña: temporal nueva y todas las sesiones fuera. */
    resetPassword(id: string, temporary: string) { const u = accounts.get(id)!; u.password = temporary; u.mustChange = true; u.authVersion++; u.version++; },
    suspend(id: string) { const u = accounts.get(id)!; u.active = false; u.authVersion++; },
    profile(id: string): AccountProfile { const u = accounts.get(id)!; return { id: u.id, name: u.name, email: u.email, role: u.role, version: u.version, phone: u.phone, jobTitle: u.jobTitle, mustChangePassword: u.mustChange, passwordChangedAt: null, lastLoginAt: null }; },
  };
  let seq = 0;
  const sessionUser = (u: SyntheticUser) => ({ id: u.id, name: u.name, email: u.email, role: u.role, organizationId, organizationName: 'Org sintética', authVersion: u.authVersion, mustChangePassword: u.mustChange });
  const session = (u: SyntheticUser) => {
    const token = `tok-${u.id}-${++seq}`;
    api.tokens.set(token, { id: u.id, authVersion: u.authVersion });
    return { success: true, token, user: sessionUser(u), ...(u.mustChange ? { code: ACCOUNT_ERROR_CODES.passwordChangeRequired } : {}) };
  };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const path = url.pathname;
    const method = init?.method ?? 'GET';
    if (url.origin !== new URL(serverUrl).origin) {
      api.seen.push(`${method} ${url.origin}${path}`);
      throw new Error(`Red inesperada: ${url.href}`);
    }
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    api.seen.push(`${method} ${path}`);
    api.bodies.push({ path, body });
    if (!api.online) throw new TypeError('Failed to fetch');
    if (init?.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    if (path === '/api/auth/login') {
      const u = [...accounts.values()].find((item) => item.email === body.email);
      if (!u || u.password !== body.password) return json({ error: 'Credenciales inválidas', code: ACCOUNT_ERROR_CODES.invalidCredentials }, 401);
      if (!u.active) return json({ error: 'Esta cuenta ha sido desactivada por el administrador', code: ACCOUNT_ERROR_CODES.accountDisabled }, 403);
      return json(session(u));
    }
    const token = new Headers(init?.headers).get('Authorization')?.slice(7) ?? '';
    const claims = api.tokens.get(token);
    const u = claims ? accounts.get(claims.id) : undefined;
    const valid = !!u && u.active && u.authVersion === claims!.authVersion && !claims!.expired;
    if (!valid) {
      if (path !== '/api/auth/me' && path !== '/api/auth/refresh') return json({ error: 'No autorizado' }, 401);
      if (claims?.expired) return json({ error: 'Tu sesión caducó: vuelve a iniciar sesión.', code: ACCOUNT_ERROR_CODES.sessionExpired }, 401);
      if (u && !u.active) return json({ error: 'Esta cuenta ha sido desactivada por el administrador', code: ACCOUNT_ERROR_CODES.accountDisabled }, 403);
      if (u) return json({ error: 'Tu contraseña o tu acceso cambiaron: vuelve a iniciar sesión.', code: ACCOUNT_ERROR_CODES.credentialsChanged }, 401);
      return json({ error: 'No autorizado' }, 401);
    }
    if (path === '/api/auth/me' || path === '/api/auth/refresh') return json(session(u));
    if (path === '/api/auth/password') {
      if (!body?.currentPassword) return json({ error: 'Escribe tu contraseña actual.', code: ACCOUNT_ERROR_CODES.currentPasswordRequired }, 400);
      if (String(body.newPassword ?? '').length < PASSWORD_MIN_LENGTH) return json({ error: 'La contraseña nueva debe tener entre 8 y 256 caracteres.', code: ACCOUNT_ERROR_CODES.passwordTooShort }, 400);
      if (api.passwordLimited) return json({ error: 'Demasiados intentos de inicio de sesión. Espera unos minutos e inténtalo de nuevo.', code: ACCOUNT_ERROR_CODES.rateLimited }, 429, api.passwordLimited.retryAfter ? { 'Retry-After': api.passwordLimited.retryAfter } : {});
      if (body.currentPassword !== u.password) return json({ error: 'La contraseña actual no es correcta.', code: ACCOUNT_ERROR_CODES.wrongCurrentPassword }, 400);
      if (body.newPassword === u.password) return json({ error: 'La contraseña nueva debe ser distinta de la actual.', code: ACCOUNT_ERROR_CODES.passwordUnchanged }, 400);
      u.password = body.newPassword; u.mustChange = false; u.authVersion++; u.version++;
      const renewed = session(u);
      api.beforePasswordResponse?.();
      return json(renewed, 200, { 'X-Renewed-Token': renewed.token });
    }
    if (u.mustChange) return json(PASSWORD_CHANGE_REQUIRED_BODY, 403);
    if (!api.legacy && path === '/api/me/profile') return json({ success: true, profile: api.profile(u.id) });
    if (!api.legacy && path === '/api/bootstrap') return json({ success: true, user: sessionUser(u), organization: { id: organizationId, name: 'Org sintética' }, account: api.profile(u.id), companyProfile: { version: 3, profile: { name: 'Electsun S.R.L.', rncOrId: '' } }, featurePolicy: { version: 1, settings: DEFAULT_FEATURE_SETTINGS }, aiKeys: { status: {} }, minClientVersion: '2.9.0', apiVersion: 'sintética', serverTime: new Date().toISOString() });
    if (path === '/api/organization/features') return json({ organizationId, version: 1, settings: DEFAULT_FEATURE_SETTINGS });
    if (path === '/api/organization/profile') return json({ success: true, organizationId, version: 3, profile: { name: 'Electsun S.R.L.' } });
    if (path === '/api/sync/pull') {
      const since = Date.parse(body?.lastSyncTimestamp ?? '') || 0;
      const projects = [...api.projects.values()].filter((p) => Date.parse(p.updatedAt) >= since);
      return json({ success: true, projects, deletedIds: [], serverTimestamp: new Date().toISOString(), count: projects.length });
    }
    if (path === '/api/sync/push') {
      if (api.failPush) return json({ success: false, error: 'El servidor no respondió.' }, 500);
      api.pushes.push({ userId: u.id, ids: body.projects.map((p: ProjectSimulation) => p.id) });
      const results = body.projects.map((p: ProjectSimulation) => {
        const version = (api.projects.get(p.id)?.version ?? 0) + 1;
        const saved = { ...p, organizationId, version, baseVersion: version, syncStatus: 'synced', updatedAt: new Date().toISOString() } as ProjectSimulation;
        const created = !api.projects.has(p.id);
        api.projects.set(p.id, saved);
        return { id: p.id, status: created ? 'created' : 'updated', version, project: saved };
      });
      return json({ success: true, serverTimestamp: new Date().toISOString(), results });
    }
    if (path.startsWith('/api/projects/') && path.endsWith('/attachments')) return json({ success: true, attachments: [] });
    if (path === '/api/equipment') return json({ success: true, items: [], deletedIds: [] });
    if (path === '/api/tariffs') return json({ success: true, matrix: null });
    return json({ success: true, clients: [], quotations: [], templates: [], signatures: [], deletedIds: [], folders: [], prices: {}, observations: [], serverTimestamp: new Date().toISOString() });
  }) as typeof fetch;
  return api;
}
export type SyntheticAccountsApi = ReturnType<typeof installSyntheticAccountsApi>;

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
export async function until(check: () => boolean, label: string): Promise<void> {
  for (let i = 0; i < 400; i++) { if (check()) return; await sleep(5); }
  throw new Error(`No ocurrió: ${label}`);
}
/** Ejecuta `run` con `navigator.onLine` en el valor indicado. */
export async function withOnline<T>(online: boolean, run: () => Promise<T> | T): Promise<T> {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { onLine: online } });
  try { return await run(); } finally {
    if (descriptor) Object.defineProperty(globalThis, 'navigator', descriptor);
    else delete (globalThis as { navigator?: unknown }).navigator;
  }
}
