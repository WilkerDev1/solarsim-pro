/**
 * Datos de la organización en memoria con las reglas de la API que importan al subir trabajo, EN SU ORDEN
 * (`server/src/modules/{projects,projectRepository,equipment,folders,clients,quotations,quotationLibrary,documentAssets}.ts`):
 * primero la lápida y la organización, luego el contenido (seguimiento comercial, enlaces, carpeta, cliente) y al final el CAS
 * (409 o conflicto con el registro del servidor). El contenido lo validan los mismos `shared/` que usa la API.
 * `syntheticAccountsApi.ts` le pasa las peticiones de datos si se le da (`api.data`). Si cambia el servidor real, cambia aquí.
 *
 * No reproduce: carpetas privadas, contadores por año ni el paso de las imágenes de una propuesta a referencias.
 */
import { createHash } from 'node:crypto';
import { validateClientInput } from '../../../shared/clients';
import { assetRefHash, isAssetRef } from '../../../shared/documentAssets';
import { checkDocumentDataUrl } from '../../../shared/fileSignatures';
import { commercialContent, isProposalCommercial, reportContent, type ProposalCommercial, type ProposalCommercialReport } from '../../../shared/proposalCommercial';
import { isProposalLink } from '../../../shared/proposalLinks';
import { QUOTATION_LIBRARY_LIMITS, validateQuotationContent, validateQuotationSignature, validateQuotationTemplate } from '../../../shared/quotations';

type Row = Record<string, any> & { id: string; version: number };
export type SyntheticReply = { status: number; body: unknown };
const reply = (status: number, body: unknown): SyntheticReply => ({ status, body });

const COLLECTIONS = {
  '/api/folders': ['folders', 'folder'], '/api/clients': ['clients', 'client'], '/api/quotations': ['quotations', 'quotation'],
  '/api/quotation-templates': ['templates', 'template'], '/api/quotation-signatures': ['signatures', 'signature'],
} as const;
type Collection = (typeof COLLECTIONS)[keyof typeof COLLECTIONS][0] | 'projects' | 'equipment';
interface Member { id: string; name: string }

const validId = (id: unknown, max = 128): id is string => typeof id === 'string' && id.length > 0 && id.length <= max;
const validFolder = (data: any): boolean => typeof data.name === 'string' && !!data.name.trim() && data.name.length <= 255 && ['public', 'private'].includes(data.visibility ?? 'public')
  && (data.description == null || (typeof data.description === 'string' && data.description.length <= 4000))
  && (data.color == null || (typeof data.color === 'string' && /^#[a-fA-F0-9]{6}$/.test(data.color)))
  && (data.hideFromGeneral == null || typeof data.hideFromGeneral === 'boolean');

export function createSyntheticOrgData(organizationId: string, member: (id: string) => Member | undefined = () => undefined) {
  const rows = Object.fromEntries(['projects', 'equipment', 'folders', 'clients', 'quotations', 'templates', 'signatures'].map((key) => [key, new Map<string, Row>()])) as Record<Collection, Map<string, Row>>;
  const tombstones = Object.fromEntries(Object.keys(rows).map((key) => [key, new Set<string>()])) as Record<Collection, Set<string>>;
  /** Ids de propuestas y equipos (clave única en toda la base) que son de OTRA organización. */
  const foreign = { projects: new Set<string>(), equipment: new Set<string>() };
  const assets = new Map<string, string>();
  /** Tamaño de cada lote de propuestas aceptado. */
  const batches: number[] = [];
  /** Todo lo que la API rechazó por su contenido (400): una importación correcta no provoca ninguno. */
  const rejected: string[] = [];
  let sequence = 0, clock = Date.now();
  const now = () => new Date(++clock).toISOString();
  const stamp = { organizationId };
  // `unknown_document_asset` no es un rechazo: el cliente sube el archivo y repite.
  const badRequest = (path: string, error: string, extra: { code?: string; missing?: string[] } = {}) => { if (extra.code !== 'unknown_document_asset') rejected.push(`${path}: ${error}`); return reply(400, { error, ...extra }); };

  /** `saveProject`: el autor y los nombres de los reportes los pone el servidor. */
  const savedCommercial = (input: ProposalCommercial | undefined, prior: ProposalCommercial | undefined, user: Member): ProposalCommercial | undefined => {
    const supplied = input ?? prior;
    if (!supplied) return prior;
    const reports: ProposalCommercialReport[] = [...(prior?.reports ?? [])];
    for (const report of supplied.reports ?? []) {
      if (reports.some((old) => old.id === report.id)) continue;
      const owner = report.ownerId ? member(report.ownerId) : undefined;
      reports.push({ ...report, ownerId: owner?.id, ownerName: owner?.name, createdById: user.id, createdByName: user.name });
    }
    const candidate = { ...supplied, reports };
    if (prior && JSON.stringify(commercialContent(candidate)) === JSON.stringify(commercialContent(prior))) return prior;
    const owner = supplied.ownerId ? member(supplied.ownerId) : undefined;
    return { ...supplied, reports, ownerId: supplied.ownerId || undefined, ownerName: owner?.name, updatedAt: now(), updatedById: user.id, updatedByName: user.name };
  };

  const pushProject = (input: Row, user: Member) => {
    const existing = rows.projects.get(input.id);
    const conflict = (reason: string, row?: Row) => ({ id: input.id, originalId: input.id, status: 'conflict', reason, localVersion: input.baseVersion ?? null, ...(row ? { serverVersion: row.version, serverProject: row, lastModifiedAt: row.updatedAt } : {}) });
    if (tombstones.projects.has(input.id)) return conflict('deleted');
    if ((input.organizationId && input.organizationId !== organizationId) || foreign.projects.has(input.id)) return conflict('organization_mismatch');
    if (input.commercial !== undefined) {
      if (!isProposalCommercial(input.commercial)) return conflict('invalid_commercial', existing);
      const previousOwnerId = existing?.commercial ? existing.commercial.ownerId : existing?.createdById;
      if (input.commercial.ownerId && input.commercial.ownerId !== previousOwnerId && !member(input.commercial.ownerId)) return conflict('invalid_commercial_owner', existing);
      const reports = input.commercial.reports ?? [], prior: ProposalCommercialReport[] = existing?.commercial?.reports ?? [];
      const same = (a: ProposalCommercialReport, b: ProposalCommercialReport) => JSON.stringify(reportContent(a)) === JSON.stringify(reportContent(b));
      if (reports.some((report: ProposalCommercialReport) => report.projectId !== input.id || prior.some((old) => old.id === report.id && !same(old, report)))
        || new Set([...prior, ...reports].map((report) => report.id)).size > 500) return conflict('invalid_commercial_report', existing);
      if (reports.some((report: ProposalCommercialReport) => report.ownerId && !prior.some((old) => old.id === report.id) && !member(report.ownerId))) return conflict('invalid_commercial_owner', existing);
    }
    if (input.proposalLink !== undefined) {
      if (!isProposalLink(input.proposalLink)) return conflict('invalid_proposal_link', existing);
      const visited = new Set([input.id]);
      for (let cursor: string | null | undefined = input.proposalLink.parentId; cursor;) {
        if (visited.has(cursor) || visited.size > 50) return conflict('invalid_proposal_link', existing);
        visited.add(cursor);
        const parent = rows.projects.get(cursor);
        if (!parent || parent.isDeleted) {
          if (input.proposalLink.parentId === existing?.proposalLink?.parentId) break;
          return conflict('invalid_proposal_link', existing);
        }
        cursor = parent.proposalLink?.parentId;
      }
    }
    // Un id desconocido se creó sin conexión: se admite. Uno borrado, no.
    if (input.folderId != null && !validId(input.folderId, 64)) return conflict('invalid_folder');
    if (input.folderId != null && tombstones.folders.has(input.folderId)) return conflict('invalid_folder', existing);
    if (input.clientId != null && (!validId(input.clientId, 64) || tombstones.clients.has(input.clientId))) return conflict('invalid_client', existing);
    if (existing && (!Number.isSafeInteger(input.baseVersion) || input.baseVersion < 1)) return conflict('base_version_required', existing);
    if (existing && input.baseVersion !== existing.version) return conflict('version_conflict', existing);
    const version = (existing?.version ?? 0) + 1;
    const project = {
      ...input, ...stamp, commercial: savedCommercial(input.commercial, existing?.commercial, user), proposalLink: input.proposalLink ?? existing?.proposalLink,
      version, baseVersion: version, syncStatus: 'synced', createdById: existing?.createdById ?? user.id, authorId: existing?.authorId ?? user.id, authorName: existing?.authorName ?? user.name,
      lastModifiedBy: user.name, createdAt: existing?.createdAt ?? input.createdAt, updatedAt: now(),
    } as unknown as Row;
    rows.projects.set(input.id, JSON.parse(JSON.stringify(project)));
    return { id: input.id, originalId: input.id, status: existing ? 'updated' : 'created', version, project: rows.projects.get(input.id) };
  };
  const pushEquipment = (input: Row) => {
    const existing = rows.equipment.get(input.id);
    const conflict = (reason: string, row?: Row) => ({ id: input.id, status: 'conflict', reason, ...(row ? { serverVersion: row.version, serverItem: row } : {}) });
    if (tombstones.equipment.has(input.id)) return conflict('deleted');
    if (foreign.equipment.has(input.id) || (input.organizationId && input.organizationId !== organizationId)) return conflict('organization_mismatch');
    if (existing && (!Number.isSafeInteger(input.baseVersion) || input.baseVersion < 1)) return conflict('base_version_required', existing);
    if (existing && input.baseVersion !== existing.version) return conflict('version_conflict', existing);
    if (input.datasheetAssetId || input.imageAssetIds?.length) return conflict('invalid_assets');
    const version = (existing?.version ?? 0) + 1;
    const item = { ...input, ...stamp, version } as Row;
    rows.equipment.set(input.id, item);
    return { id: input.id, status: existing ? 'updated' : 'created', version, item };
  };

  /** Contenido de un `PUT` como lo valida su módulo; `error` es su 400. */
  const validated = (collection: Collection, body: any): { value: Record<string, any> } | { error: string; extra?: { code?: string; missing?: string[] } } => {
    if (collection === 'folders') return validFolder(body) ? { value: { name: body.name.trim(), color: body.color || '#10b981', description: body.description || '', hideFromGeneral: body.hideFromGeneral ?? false, visibility: body.visibility ?? 'public' } } : { error: 'Carpeta inválida' };
    const parse: (raw: unknown) => { ok: true; value: object } | { ok: false; error: string } = collection === 'clients' ? validateClientInput : collection === 'quotations' ? validateQuotationContent : collection === 'templates' ? validateQuotationTemplate : validateQuotationSignature;
    const input = parse(collection === 'clients' ? body : body.content);
    if (!input.ok) return { error: input.error };
    const value = input.value as Record<string, any>;
    const images: string[] = (collection === 'quotations' ? [value.issuer.logo, ...value.attachments.map((a: any) => a.thumbnailDataUrl), value.design.signature?.image, value.design.stampImage] : collection === 'signatures' ? [value.image] : []).filter(Boolean);
    if (images.some((image) => !isAssetRef(image))) return { error: 'Las imágenes deben subirse como referencia de activo, no en línea.', extra: { code: 'inline_image_not_allowed' } };
    const missing = [...images, ...(collection === 'quotations' ? value.attachments.map((a: any) => a.assetId).filter(isAssetRef) : [])].map(assetRefHash).filter((hash) => !assets.has(hash));
    return missing.length ? { error: 'El servidor no tiene ese archivo.', extra: { code: 'unknown_document_asset', missing } } : { value };
  };

  return {
    rows, tombstones, batches, foreign, rejected,
    /** Alta o sustitución directa en el servidor, como la haría otro equipo. */
    seed: (collection: Collection, row: Record<string, any> & { id: string }) => { rows[collection].set(row.id, { ...stamp, version: 1, baseVersion: 1, updatedAt: now(), ...row } as Row); },
    /** Borrado definitivo: queda la lápida. */
    purge: (collection: Collection, id: string) => { rows[collection].delete(id); tombstones[collection].add(id); },
    handle: ({ method, path, body, since, userId, userName }: { method: string; path: string; body: any; since: string | null; userId: string; userName: string }): SyntheticReply | null => {
      const user = { id: userId, name: userName };
      const listed = (collection: Collection, after = 0) => [...rows[collection].values()].filter((row) => !after || Date.parse(row.updatedAt) >= after);
      if (path === '/api/sync/pull') return reply(200, { success: true, projects: listed('projects', Date.parse(body?.lastSyncTimestamp ?? '') || 0), deletedIds: [...tombstones.projects], serverTimestamp: now(), count: rows.projects.size });
      if (path === '/api/sync/push') {
        if (!Array.isArray(body?.projects) || body.projects.length > 200 || body.projects.some((p: Row) => !p || !validId(p.id) || !p.client || !p.specs)) return badRequest(path, 'Lote de proyectos inválido (máximo 200)');
        batches.push(body.projects.length);
        const byId = new Map<string, Row>(body.projects.map((p: Row) => [p.id, p]));
        const rank = (p: Row, seen = new Set<string>()): number => { if (seen.has(p.id)) return 0; seen.add(p.id); const parent = byId.get(p.proposalLink?.parentId); return parent ? 1 + rank(parent, seen) : 0; };
        return reply(200, { success: true, serverTimestamp: now(), results: [...body.projects].sort((a, b) => rank(a) - rank(b)).map((p) => pushProject(p, user)) });
      }
      if (path === '/api/equipment') return reply(200, { success: true, items: listed('equipment'), deletedIds: [...tombstones.equipment] });
      if (path === '/api/equipment/batch') {
        if (!Array.isArray(body?.items) || body.items.length > 500 || body.items.some((item: Row) => !item || !validId(item.id, 64) || !['panel', 'inverter', 'battery'].includes(item.type))) return badRequest(path, 'Lote de equipos inválido (máximo 500)');
        return reply(200, { success: true, count: body.items.length, results: body.items.map(pushEquipment) });
      }
      // Logo, firmas y adjuntos: la API responde con el sha256 del data URL.
      if (path === '/api/document-assets') {
        const content = String(body.content);
        if (!checkDocumentDataUrl(content, { maxBytes: QUOTATION_LIBRARY_LIMITS.attachmentBytes }).ok) { rejected.push(`${path}: formato no admitido`); return reply(415, { error: 'Formato no admitido', code: 'unsupported_asset_type' }); }
        const sha256 = createHash('sha256').update(content).digest('hex');
        assets.set(sha256, content);
        return reply(200, { success: true, sha256 });
      }
      if (path.startsWith('/api/document-assets/')) {
        const sha256 = path.slice('/api/document-assets/'.length), content = assets.get(sha256);
        return content ? reply(200, { success: true, sha256, content }) : reply(404, { error: 'Imagen no encontrada' });
      }
      const base = (Object.keys(COLLECTIONS) as (keyof typeof COLLECTIONS)[]).find((prefix) => path === prefix || path.startsWith(`${prefix}/`));
      if (!base) return null;
      const [collection, single] = COLLECTIONS[base];
      if (path === base) return reply(200, { success: true, [collection]: listed(collection, Date.parse(since ?? '') || 0), deletedIds: [...tombstones[collection]], serverTimestamp: now(), localOnlyFieldsStored: true });
      const id = decodeURIComponent(path.slice(base.length + 1));
      const existing = rows[collection].get(id);
      if (method !== 'PUT') return reply(404, { error: 'No existe' });
      if (!validId(id, 64) || !Number.isSafeInteger(body?.baseVersion) || body.baseVersion < 0) return badRequest(path, 'Registro inválido');
      const input = validated(collection, body);
      if ('error' in input) return badRequest(path, input.error, input.extra);
      if (tombstones[collection].has(id)) return reply(409, { error: 'Borrado', [single]: null });
      if (body.baseVersion !== (existing?.version ?? 0)) return reply(409, { error: 'Conflicto', [single]: existing ?? null });
      if (collection === 'quotations') {
        if (!existing && !['draft', 'issued'].includes(input.value.status)) return badRequest(path, 'Una cotización nueva solo puede crearse como borrador o emitida', { code: 'invalid_transition' });
        for (const [field, target, reason] of [['clientId', 'clients', 'invalid_client'], ['folderId', 'folders', 'invalid_folder']] as const)
          if (input.value[field] && tombstones[target].has(input.value[field])) return reply(409, { error: 'Enlace no disponible', code: reason, reason, quotation: existing ?? null });
      }
      const version = (existing?.version ?? 0) + 1;
      const row = {
        ...input.value, id, ...stamp, version, baseVersion: version, updatedAt: now(), createdAt: existing?.createdAt ?? now(), createdById: existing?.createdById ?? userId, createdBy: existing?.createdBy ?? userName,
        ...(collection === 'quotations' ? { number: existing?.number ?? `COT-2026-${String(++sequence).padStart(4, '0')}` } : {}),
      } as Row;
      rows[collection].set(id, row);
      return reply(200, { success: true, [single]: row, cleared: [] });
    },
  };
}
export type SyntheticOrgData = ReturnType<typeof createSyntheticOrgData>;
