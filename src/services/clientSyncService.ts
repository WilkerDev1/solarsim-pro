import { injectableTransport, jsonTransport, readBody, type ApiTransport } from './apiClient';
import type { ClientRecord } from '../types/client';

export type ClientTransport = ApiTransport;
export type ClientWriteResult =
  | { ok: true; client: ClientRecord }
  | { ok: false; status: number; error: string; code?: string; missing?: string[]; client: ClientRecord | null };

/** HTTP adapter for the clients directory (`/api/clients`); tests and agents inject a synthetic transport. */
export const ClientSyncService = {
  ...injectableTransport(jsonTransport('/api/clients', 'La descarga de clientes')),
  async list(transport: ClientTransport): Promise<{ clients: ClientRecord[]; deletedIds: string[] }> {
    const response = await transport('');
    const data = await readBody(response);
    if (!response.ok || !data.success || !Array.isArray(data.clients))
      throw new Error(data.error || 'El servidor no admite sincronización de clientes.');
    return { clients: data.clients, deletedIds: Array.isArray(data.deletedIds) ? data.deletedIds : [] };
  },
  async put(transport: ClientTransport, client: ClientRecord, baseVersion: number): Promise<ClientWriteResult> {
    const { id, kind, name, taxId, phone, email, address, province, notes, role = 'cliente', logo = '' } = client;
    // `role` y `logo` (2.19.2): una API anterior los ignora; la nueva conserva lo guardado si un cliente anterior no los envía.
    const body = JSON.stringify({ kind, role, name, taxId, phone, email, address, province, notes, logo, baseVersion });
    const response = await transport(`/${encodeURIComponent(id)}`, { method: 'PUT', body });
    const data = await readBody(response);
    if (response.ok && data.client) return { ok: true, client: data.client };
    return {
      ok: false, status: response.status, error: data.error || 'No se pudo guardar el cliente.', client: data.client ?? null,
      ...(typeof data.code === 'string' ? { code: data.code } : {}), ...(Array.isArray(data.missing) ? { missing: data.missing } : {}),
    };
  },
  async remove(transport: ClientTransport, id: string, baseVersion: number): Promise<{ ok: boolean; status: number; client: ClientRecord | null }> {
    const response = await transport(`/${encodeURIComponent(id)}?baseVersion=${baseVersion}`, { method: 'DELETE' });
    return { ok: response.ok, status: response.status, client: response.ok ? null : (await readBody(response)).client ?? null };
  },
};
