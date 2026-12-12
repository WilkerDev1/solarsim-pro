/**
 * Datos de la organización en memoria con las reglas de la API que importan al subir trabajo: CAS (409 con el registro del
 * servidor), lápidas que nunca reviven, lote de propuestas de 200 como mucho y enlaces a padres, carpetas y clientes
 * borrados. `syntheticAccountsApi.ts` le pasa las peticiones de datos si se le da (`api.data`).
 */
import { createHash } from 'node:crypto';

type Row = Record<string, any> & { id: string; version: number };
export type SyntheticReply = { status: number; body: unknown };
const reply = (status: number, body: unknown): SyntheticReply => ({ status, body });

const COLLECTIONS = {
  '/api/folders': ['folders', 'folder'], '/api/clients': ['clients', 'client'], '/api/quotations': ['quotations', 'quotation'],
  '/api/quotation-templates': ['templates', 'template'], '/api/quotation-signatures': ['signatures', 'signature'],
} as const;
type Collection = (typeof COLLECTIONS)[keyof typeof COLLECTIONS][0] | 'projects' | 'equipment';

export function createSyntheticOrgData(organizationId: string) {
  const rows = Object.fromEntries(['projects', 'equipment', 'folders', 'clients', 'quotations', 'templates', 'signatures'].map((key) => [key, new Map<string, Row>()])) as Record<Collection, Map<string, Row>>;
  const tombstones = Object.fromEntries(Object.keys(rows).map((key) => [key, new Set<string>()])) as Record<Collection, Set<string>>;
  /** Tamaño de cada lote de propuestas aceptado. */
  const batches: number[] = [];
  let sequence = 0, clock = Date.now();
  const now = () => new Date(++clock).toISOString();
  const stamp = { organizationId };

  const pushProject = (input: Row, userId: string) => {
    const existing = rows.projects.get(input.id);
    const conflict = (reason?: string, row?: Row) => ({ id: input.id, originalId: input.id, status: 'conflict', ...(reason ? { reason } : {}), localVersion: input.baseVersion ?? null, ...(row ? { serverVersion: row.version, serverProject: row, lastModifiedAt: row.updatedAt } : {}) });
    if (tombstones.projects.has(input.id)) return conflict('deleted');
    if (input.organizationId && input.organizationId !== organizationId) return conflict('organization_mismatch');
    const parent = input.proposalLink?.parentId;
    if (parent && (!rows.projects.has(parent) || rows.projects.get(parent)!.isDeleted)) return conflict('invalid_proposal_link', existing);
    if (input.folderId && tombstones.folders.has(input.folderId)) return conflict('invalid_folder', existing);
    if (input.clientId && tombstones.clients.has(input.clientId)) return conflict('invalid_client', existing);
    if (existing && input.baseVersion !== existing.version) return conflict('version_conflict', existing);
    const version = (existing?.version ?? 0) + 1;
    const project = { ...input, ...stamp, version, baseVersion: version, syncStatus: 'synced', createdById: existing?.createdById ?? userId, updatedAt: now() } as Row;
    rows.projects.set(input.id, project);
    return { id: input.id, originalId: input.id, status: existing ? 'updated' : 'created', version, project };
  };
  const pushEquipment = (input: Row) => {
    const existing = rows.equipment.get(input.id);
    const conflict = (reason: string, row?: Row) => ({ id: input.id, status: 'conflict', reason, ...(row ? { serverVersion: row.version, serverItem: row } : {}) });
    if (tombstones.equipment.has(input.id)) return conflict('deleted');
    if (existing && input.baseVersion !== existing.version) return conflict(input.baseVersion ? 'version_conflict' : 'base_version_required', existing);
    if (input.datasheetAssetId || input.imageAssetIds?.length) return conflict('invalid_assets');
    const version = (existing?.version ?? 0) + 1;
    const item = { ...input, ...stamp, version } as Row;
    rows.equipment.set(input.id, item);
    return { id: input.id, status: existing ? 'updated' : 'created', version, item };
  };

  return {
    rows, tombstones, batches,
    /** Alta o sustitución directa en el servidor, como la haría otro equipo. */
    seed: (collection: Collection, row: Record<string, any> & { id: string }) => { rows[collection].set(row.id, { ...stamp, version: 1, baseVersion: 1, updatedAt: now(), ...row } as Row); },
    /** Borrado definitivo: queda la lápida. */
    purge: (collection: Collection, id: string) => { rows[collection].delete(id); tombstones[collection].add(id); },
    handle: ({ method, path, body, since, userId, userName }: { method: string; path: string; body: any; since: string | null; userId: string; userName: string }): SyntheticReply | null => {
      const listed = (collection: Collection, after = 0) => [...rows[collection].values()].filter((row) => !after || Date.parse(row.updatedAt) >= after);
      if (path === '/api/sync/pull') return reply(200, { success: true, projects: listed('projects', Date.parse(body?.lastSyncTimestamp ?? '') || 0), deletedIds: [...tombstones.projects], serverTimestamp: now(), count: rows.projects.size });
      if (path === '/api/sync/push') {
        if (!Array.isArray(body?.projects) || body.projects.length > 200) return reply(400, { error: 'Lote de proyectos inválido (máximo 200)' });
        batches.push(body.projects.length);
        const ids = new Set(body.projects.map((p: Row) => p.id));
        const rank = (p: Row): number => { const parent = body.projects.find((q: Row) => q.id === p.proposalLink?.parentId); return parent && ids.has(parent.id) ? 1 + rank(parent) : 0; };
        return reply(200, { success: true, serverTimestamp: now(), results: [...body.projects].sort((a, b) => rank(a) - rank(b)).map((p) => pushProject(p, userId)) });
      }
      if (path === '/api/equipment') return reply(200, { success: true, items: listed('equipment'), deletedIds: [...tombstones.equipment] });
      if (path === '/api/equipment/batch') return reply(200, { success: true, count: body.items.length, results: body.items.map(pushEquipment) });
      // Logo, firmas y adjuntos: la API responde con el sha256 del data URL.
      if (path === '/api/document-assets') return reply(200, { success: true, sha256: createHash('sha256').update(String(body.content)).digest('hex') });
      const base = (Object.keys(COLLECTIONS) as (keyof typeof COLLECTIONS)[]).find((prefix) => path === prefix || path.startsWith(`${prefix}/`));
      if (!base) return null;
      const [collection, single] = COLLECTIONS[base];
      if (path === base) return reply(200, { success: true, [collection]: listed(collection, Date.parse(since ?? '') || 0), deletedIds: [...tombstones[collection]], serverTimestamp: now(), localOnlyFieldsStored: true });
      const id = decodeURIComponent(path.slice(base.length + 1));
      const existing = rows[collection].get(id);
      if (method !== 'PUT') return reply(404, { error: 'No existe' });
      if (tombstones[collection].has(id)) return reply(409, { error: 'Borrado', [single]: null });
      if (existing && body.baseVersion !== existing.version) return reply(409, { error: 'Conflicto', [single]: existing });
      const { baseVersion: _base, content, ...plain } = body;
      const version = (existing?.version ?? 0) + 1;
      const row = {
        ...(content ?? plain), id, ...stamp, version, baseVersion: version, updatedAt: now(), createdAt: existing?.createdAt ?? now(), createdById: existing?.createdById ?? userId, createdBy: existing?.createdBy ?? userName,
        ...(collection === 'quotations' ? { number: existing?.number ?? `COT-2026-${String(++sequence).padStart(4, '0')}` } : {}),
      } as Row;
      rows[collection].set(id, row);
      return reply(200, { success: true, [single]: row, cleared: [] });
    },
  };
}
export type SyntheticOrgData = ReturnType<typeof createSyntheticOrgData>;
