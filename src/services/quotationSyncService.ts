import { collectionApi, injectableTransport, jsonTransport, strings, type ApiTransport } from './apiClient';
import type { QuotationContent } from '../../shared/quotations';
import type { QuotationRecord } from '../types/quotation';

export type QuotationTransport = ApiTransport;

export type QuotationListResult =
  | {
    supported: true; quotations: QuotationRecord[]; deletedIds: string[]; serverTimestamp: string | null;
    /** Campos «solo locales» que la API declara guardar (`localOnlyFieldsStored`); ausente en una API anterior. */
    localOnlyFieldsStored?: string[];
  }
  /** The API predates quotations (404). */
  | { supported: false };

export type QuotationWriteResult =
  | { ok: true; quotation: QuotationRecord }
  | { ok: false; status: number; error: string; code?: string; missing?: string[]; quotation: QuotationRecord | null };

const api = collectionApi<QuotationRecord>('quotations', 'quotation', {
  unsupported: 'El servidor no admite sincronización de cotizaciones.', save: 'No se pudo guardar la cotización.', remove: 'No se pudo eliminar la cotización.',
  // `number` es null hasta que el servidor lo asigna.
}, (quotation) => ({ ...quotation, number: typeof quotation.number === 'string' && quotation.number ? quotation.number : null }));

/** HTTP adapter for quotations (`/api/quotations`); tests and agents inject a synthetic transport. */
export const QuotationSyncService = {
  ...injectableTransport(jsonTransport('/api/quotations', 'La descarga de cotizaciones')),
  async list(transport: QuotationTransport, since?: string | null): Promise<QuotationListResult> {
    const listed = await api.list(transport, since);
    if (!listed.supported) return listed;
    const { items: quotations, data: { localOnlyFieldsStored: stored }, ...rest } = listed;
    return { ...rest, quotations, ...(Array.isArray(stored) ? { localOnlyFieldsStored: strings(stored) } : {}) };
  },
  /** `content` must already be publishable (no inline images). */
  async put(transport: QuotationTransport, id: string, content: QuotationContent, baseVersion: number): Promise<QuotationWriteResult> {
    const saved = await api.put(transport, id, { baseVersion, content });
    if (saved.ok) return { ok: true, quotation: saved.record };
    const { record: quotation, data: { missing }, ...failure } = saved;
    return { ...failure, ...(Array.isArray(missing) ? { missing: strings(missing) } : {}), quotation };
  },
  /** 409 with `quotation: null` means the id is already deleted (with another version); 404, that it never existed. */
  async remove(transport: QuotationTransport, id: string, baseVersion: number) {
    const { record: quotation, ...result } = await api.remove(transport, id, baseVersion);
    return { ...result, quotation };
  },
};
