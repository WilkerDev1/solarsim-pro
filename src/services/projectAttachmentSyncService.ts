import { fetchWithSessionRetry } from './syncService';
import { SHA256_HEX, UNKNOWN_DOCUMENT_ASSET } from '../../shared/documentAssets';

/**
 * Vínculos de anexos manuales entre equipos (API, migración 013): `GET /api/projects/:id/attachments` y
 * `PUT /api/projects/:id/attachments/:attachmentId`. Los bytes viajan aparte por `/api/document-assets`; aquí solo se
 * lee o se fija, una vez y para siempre, qué sha256 tiene cada anexo. Transporte inyectable: las pruebas no tocan la red.
 */
export interface ProjectAttachmentLink {
  projectId: string;
  attachmentId: string;
  sha256: string;
  ref: string;
  fileName: string;
  sizeBytes: number;
  pageCount: number | null;
  inherited: boolean;
  sourceProjectId: string;
}

export interface ProjectAttachmentLinkInput {
  sha256: string;
  fileName: string;
  sizeBytes: number;
  pageCount: number | null;
}

/**
 * - `unsupported`: la API no tiene la ruta (anterior a la migración 013, rollback o failover). Se espera en silencio.
 * - `not_found`: el proyecto no existe en el servidor para esta organización.
 * - `retry`: red, 5xx, sesión (401/403), 408 o 429. Se reintenta en la siguiente pasada.
 */
export type ProjectAttachmentListResult =
  | { status: 'ok'; links: ProjectAttachmentLink[] }
  | { status: 'unsupported' }
  | { status: 'not_found' }
  | { status: 'retry'; message: string };

/**
 * - `linked`: el servidor confirma el vínculo (nuevo o el mismo sha256 de antes).
 * - `conflict`: el anexo ya tiene otro archivo en el servidor (409 `attachment_conflict`).
 * - `rejected`: el servidor no admite el archivo (415) o los datos (400 `invalid_attachment`).
 * - `unknown_asset`: el servidor no tiene esos bytes (hay que volver a subirlos).
 * - `not_ready`: la propuesta aún no tiene ese anexo, está en la papelera o no existe (se espera a sincronizarla).
 * - `forbidden`: la cuenta no puede escribir.
 */
export type ProjectAttachmentPutResult =
  | { status: 'linked'; link: ProjectAttachmentLink }
  | { status: 'conflict'; link?: ProjectAttachmentLink; message: string }
  | { status: 'rejected'; message: string }
  | { status: 'unknown_asset' }
  | { status: 'not_ready'; message: string }
  | { status: 'forbidden' }
  | { status: 'unsupported' }
  | { status: 'retry'; message: string };

export type ProjectAttachmentTransport = (path: string, init?: RequestInit) => Promise<Response>;
export type ProjectAttachmentTransportFactory = (serverUrl: string, token: () => string) => ProjectAttachmentTransport;

const defaultFactory: ProjectAttachmentTransportFactory = (serverUrl, token) => (path, init = {}) =>
  fetchWithSessionRetry(`${serverUrl.trim().replace(/\/+$/, '')}/api/projects${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${token()}`, 'Content-Type': 'application/json' },
  });
let factory: ProjectAttachmentTransportFactory = defaultFactory;

const isLink = (value: unknown): value is ProjectAttachmentLink => {
  const link = value as ProjectAttachmentLink | null;
  return !!link && typeof link === 'object' && typeof link.attachmentId === 'string' && typeof link.sha256 === 'string' && SHA256_HEX.test(link.sha256) && typeof link.ref === 'string';
};

/** El 404 «Proyecto no encontrado» trae JSON con `error`; el de una ruta que no existe (API anterior) no. */
async function classify404(response: Response): Promise<'not_found' | 'unsupported'> {
  const body = await response.json().catch(() => null);
  return body && typeof body.error === 'string' && /proyecto/i.test(body.error) ? 'not_found' : 'unsupported';
}

const RETRYABLE = (status: number) => status >= 500 || [401, 403, 408, 429].includes(status);

export const ProjectAttachmentSyncService = {
  setTransportFactory(next: ProjectAttachmentTransportFactory | null) {
    factory = next ?? defaultFactory;
  },
  transport(serverUrl: string, token: () => string): ProjectAttachmentTransport {
    return factory(serverUrl, token);
  },
  async list(transport: ProjectAttachmentTransport, projectId: string): Promise<ProjectAttachmentListResult> {
    let response: Response;
    try {
      response = await transport(`/${encodeURIComponent(projectId)}/attachments`);
    } catch (error) {
      return { status: 'retry', message: error instanceof Error ? error.message : 'Sin conexión.' };
    }
    if (response.status === 404) return { status: await classify404(response) };
    if (!response.ok) return { status: 'retry', message: `HTTP ${response.status}` };
    const data = await response.json().catch(() => null);
    if (!data || !Array.isArray(data.attachments)) return { status: 'retry', message: 'Respuesta de anexos inválida.' };
    return { status: 'ok', links: data.attachments.filter(isLink) };
  },
  async put(transport: ProjectAttachmentTransport, projectId: string, attachmentId: string, input: ProjectAttachmentLinkInput): Promise<ProjectAttachmentPutResult> {
    let response: Response;
    try {
      response = await transport(`/${encodeURIComponent(projectId)}/attachments/${encodeURIComponent(attachmentId)}`, {
        method: 'PUT',
        body: JSON.stringify({ ...input, baseVersion: 0 }),
      });
    } catch (error) {
      return { status: 'retry', message: error instanceof Error ? error.message : 'Sin conexión.' };
    }
    const data = await response.clone().json().catch(() => null);
    const message = typeof data?.error === 'string' ? data.error : `HTTP ${response.status}`;
    if (response.ok) return isLink(data?.attachment) ? { status: 'linked', link: data.attachment } : { status: 'retry', message: 'Respuesta de anexo inválida.' };
    if (response.status === 404) return (await classify404(response)) === 'unsupported' ? { status: 'unsupported' } : { status: 'not_ready', message };
    if (response.status === 403 && data?.error === 'Permisos insuficientes') return { status: 'forbidden' };
    if (RETRYABLE(response.status)) return { status: 'retry', message };
    if (response.status === 409 && data?.code === 'attachment_conflict') return { status: 'conflict', link: isLink(data.attachment) ? data.attachment : undefined, message };
    if (response.status === 409) return { status: 'not_ready', message };
    if (response.status === 400 && data?.code === UNKNOWN_DOCUMENT_ASSET) return { status: 'unknown_asset' };
    if (response.status === 415 || response.status === 400) return { status: 'rejected', message };
    return { status: 'retry', message };
  },
};
