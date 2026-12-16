import { collectionApi, injectableTransport, jsonTransport, type CollectionList, type CollectionWrite } from './apiClient';
import type { LibraryKind } from '../types/quotationLibrary';

/** HTTP de plantillas (`/api/quotation-templates`) y firmas (`/api/quotation-signatures`), con el contrato CAS de las cotizaciones. */
export type LibraryTransport = (kind: LibraryKind, path: string, init?: RequestInit) => Promise<Response>;

const KINDS: Record<LibraryKind, { path: string; item: string }> = {
  templates: { path: '/api/quotation-templates', item: 'template' },
  signatures: { path: '/api/quotation-signatures', item: 'signature' },
};
const api = <T>(kind: LibraryKind) => collectionApi<T>(kind, KINDS[kind].item, {
  unsupported: 'El servidor no admite plantillas de cotización.', save: 'No se pudo guardar.', remove: 'No se pudo eliminar.',
});
const under = (transport: LibraryTransport, kind: LibraryKind) => (path: string, init?: RequestInit) => transport(kind, path, init);

export const QuotationLibrarySyncService = {
  ...injectableTransport<LibraryTransport>((...session) => (kind, path, init) =>
    jsonTransport(KINDS[kind].path, 'La descarga de plantillas y firmas')(...session)(path, init)),
  list: <T>(transport: LibraryTransport, kind: LibraryKind, since?: string | null): Promise<CollectionList<T>> => api<T>(kind).list(under(transport, kind), since),
  /** `cleared`: filas que el servidor desmarcó como predeterminadas en la misma escritura, con su versión nueva. */
  async put<T>(transport: LibraryTransport, kind: LibraryKind, id: string, content: unknown, baseVersion: number): Promise<CollectionWrite<T> & { cleared: { id: string; version: number }[] }> {
    const saved = await api<T>(kind).put(under(transport, kind), id, { baseVersion, content });
    const cleared: any[] = Array.isArray(saved.data.cleared) ? saved.data.cleared : [];
    return { ...saved, cleared: cleared.filter((c) => c && typeof c.id === 'string' && Number.isSafeInteger(c.version)).map(({ id: clearedId, version }) => ({ id: clearedId, version })) };
  },
  remove: <T>(transport: LibraryTransport, kind: LibraryKind, id: string, baseVersion: number) => api<T>(kind).remove(under(transport, kind), id, baseVersion),
};
