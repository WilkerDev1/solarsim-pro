/**
 * API SINTÉTICA para las suites de sesión: las cuentas las atiende el servidor de cuentas sintético
 * (`syntheticTeamServer.ts`) y aquí solo están el transporte (`fetch`, sin red) y las propuestas en memoria con versión.
 */
import { DEFAULT_FEATURE_SETTINGS } from '../../../shared/applicationFeatures';
import type { ProjectSimulation } from '../../types';
import type { SyntheticOrgData } from './syntheticOrgData';
import { createSyntheticTeam, type SeedAccount } from './syntheticTeamServer';

export const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });

export function installSyntheticAccountsApi(serverUrl: string, organizationId: string, users: SeedAccount[]) {
  const companyProfile = { version: 3, profile: { name: 'Electsun S.R.L.', rncOrId: '' } };
  const featurePolicy = { version: 1, settings: DEFAULT_FEATURE_SETTINGS };
  const team = createSyntheticTeam(organizationId, users, { organizationName: 'Org sintética', bootstrap: () => ({ companyProfile, featurePolicy }) });
  const api = {
    team,
    projects: new Map<string, ProjectSimulation>(),
    /** Autor de cada envío aceptado, como lo registra el servidor. */
    pushes: [] as Array<{ userId: string; ids: string[] }>,
    /** Cada petición, como `MÉTODO /ruta`; hacia otro servidor, con su origen (se anota aunque después falle). */
    seen: [] as string[],
    bodies: [] as Array<{ path: string; body: any }>,
    online: true,
    /** Datos con CAS, lápidas y topes (`syntheticOrgData.ts`); sin él, las propuestas en memoria de siempre. */
    data: null as SyntheticOrgData | null,
    failPush: false,
    /** El servidor guarda el lote pero la respuesta se pierde (se cortó la red justo entonces). */
    losePushReply: false,
    /** Sin `/api/bootstrap` ni `/api/me/profile` (API 2.17.1). */
    legacy: false,
    /** Con el cambio de contraseña ya hecho en el servidor y antes de que su respuesta llegue. */
    beforePasswordResponse: null as null | (() => void | Promise<void>),
    user: (id: string) => team.accounts.get(id)!,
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
    const token = new Headers(init?.headers).get('Authorization')?.slice(7) ?? '';
    const missing = api.legacy && (path === '/api/me/profile' || path === '/api/bootstrap');
    const result = missing ? null : team.handle({ method, path, query: url.searchParams, body, token });
    if (result) {
      if (path === '/api/auth/password' && result.status === 200) await api.beforePasswordResponse?.();
      return json(result.body, result.status, result.headers);
    }
    const u = team.sessionOf(token)!;
    if (path === '/api/organization/features') return json({ organizationId, ...featurePolicy });
    if (path === '/api/organization/profile') return json({ success: true, organizationId, ...companyProfile });
    const stored = api.failPush && path === '/api/sync/push' ? null : api.data?.handle({ method, path, body, since: url.searchParams.get('since'), userId: u.id, userName: u.name });
    if (stored && api.losePushReply && path === '/api/sync/push') throw new TypeError('Failed to fetch');
    if (stored) return json(stored.body, stored.status);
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
