/** Client records shared by the app, the API and the agent tools. A linked client is independent of the name printed in a proposal. */

import { isAssetRef } from './documentAssets.js';
import { DOCUMENT_IMAGE_TYPES, checkDocumentDataUrl } from './fileSignatures.js';
import { foldText } from './text.js';

export const CLIENT_KINDS = { persona: 'Persona', empresa: 'Empresa' } as const;
export type ClientKind = keyof typeof CLIENT_KINDS;

/**
 * Rol del registro en el directorio: los proveedores comparten tabla y API con los clientes (una cotización puede ir
 * dirigida a cualquiera de los dos). `ambos` aparece en las dos listas. Ausente (registros y clientes anteriores) =
 * `cliente`.
 */
export const CLIENT_ROLES = { cliente: 'Cliente', proveedor: 'Proveedor', ambos: 'Cliente y proveedor' } as const;
export type ClientRole = keyof typeof CLIENT_ROLES;
/** Filtro del directorio: `cliente` y `proveedor` incluyen a los registros `ambos`. */
export type ClientRoleFilter = Exclude<ClientRole, 'ambos'> | 'all';

/** El registro aparece en la lista de ese rol (un registro sin rol es un cliente). */
export const hasClientRole = (client: { role?: ClientRole }, role: ClientRoleFilter): boolean =>
  role === 'all' || (client.role ?? 'cliente') === role || client.role === 'ambos';

/** Editable content of a client; every field except the name is optional and stored as an empty string when absent. */
export interface ClientInput {
  kind: ClientKind;
  role: ClientRole;
  name: string;
  taxId: string;
  phone: string;
  email: string;
  address: string;
  province: string;
  notes: string;
  /**
   * Logo opcional: '' , referencia `asset:sha256:` (lo que guarda la API) o data URL PNG/JPEG/WebP cuyo contenido real
   * coincide con su tipo (la copia local antes de subirlo). Se copia a una cotización al elegir el registro.
   */
  logo: string;
}

export const CLIENT_LIMITS = {
  id: 64, name: 255, taxId: 32, phone: 64, email: 255, address: 500, province: 100, notes: 4000,
  /** Longitud del logo como data URL: el mismo tope que el logo impreso de una cotización (`QUOTATION_LIMITS.logoDataUrl`). */
  logoDataUrl: 500_000,
} as const;
/** Bytes de imagen que caben en `CLIENT_LIMITS.logoDataUrl` como base64 (con su cabecera). */
export const CLIENT_LOGO_MAX_BYTES = Math.floor((CLIENT_LIMITS.logoDataUrl - 32) * 3 / 4);

/** '' , referencia o data URL de imagen admitida (firma de bytes, sin SVG) dentro del tope; nunca lanza. */
export function isValidClientLogo(value: unknown): value is string {
  if (value === '') return true;
  if (typeof value !== 'string' || value.length > CLIENT_LIMITS.logoDataUrl) return false;
  return isAssetRef(value) || checkDocumentDataUrl(value, { allowed: DOCUMENT_IMAGE_TYPES, maxBytes: CLIENT_LOGO_MAX_BYTES }).ok;
}

/** RNC/cédula without separators: "1-31-12345-6" → "131123456". Foreign ids keep their letters, uppercased. */
export function normalizeTaxId(value: unknown): string { return typeof value === 'string' ? value.replace(/[\s.\-_/]/g, '').toUpperCase() : ''; }

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const OPTIONAL_TEXT = ['phone', 'email', 'address', 'province', 'notes'] as const;

export type ClientValidation = { ok: true; value: ClientInput } | { ok: false; error: string };

/** Validates and normalizes untrusted client content (API body, sync payload or agent tool arguments). */
export function validateClientInput(input: unknown): ClientValidation {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, error: 'Cliente inválido' };
  const data = input as Record<string, unknown>;
  const kind = data.kind ?? 'persona';
  if (kind !== 'persona' && kind !== 'empresa') return { ok: false, error: 'Tipo de cliente inválido' };
  const role = data.role ?? 'cliente';
  if (role !== 'cliente' && role !== 'proveedor' && role !== 'ambos') return { ok: false, error: 'Rol del registro inválido (cliente, proveedor o ambos)' };
  const logo = data.logo ?? '';
  if (!isValidClientLogo(logo)) return { ok: false, error: 'El logo debe ser una imagen PNG, JPEG o WebP de hasta 360 KB' };
  if (typeof data.name !== 'string' || !data.name.trim()) return { ok: false, error: 'El nombre del cliente es obligatorio' };
  const name = data.name.trim();
  if (name.length > CLIENT_LIMITS.name) return { ok: false, error: 'El nombre del cliente es demasiado largo' };
  if (data.taxId != null && typeof data.taxId !== 'string') return { ok: false, error: 'RNC o cédula inválido' };
  const taxId = normalizeTaxId(data.taxId);
  if (taxId.length > CLIENT_LIMITS.taxId || !/^[A-Z0-9]*$/.test(taxId)) return { ok: false, error: 'RNC o cédula inválido' };
  const value: ClientInput = { kind: kind as ClientKind, role, name, taxId, phone: '', email: '', address: '', province: '', notes: '', logo };
  for (const field of OPTIONAL_TEXT) {
    const raw = data[field];
    if (raw == null) continue;
    if (typeof raw !== 'string' || raw.trim().length > CLIENT_LIMITS[field]) return { ok: false, error: `Campo ${field} inválido` };
    value[field] = raw.trim();
  }
  if (value.email && !EMAIL.test(value.email)) return { ok: false, error: 'Correo del cliente inválido' };
  return { ok: true, value };
}

/** Comparable editable content, excluding server attribution and versions. */
export function clientContent(client: Partial<ClientInput>): ClientInput {
  return {
    kind: client.kind ?? 'persona', role: client.role ?? 'cliente', name: (client.name ?? '').trim(), taxId: normalizeTaxId(client.taxId), phone: client.phone ?? '',
    email: client.email ?? '', address: client.address ?? '', province: client.province ?? '', notes: client.notes ?? '', logo: client.logo ?? '',
  };
}

/** Name key for duplicate warnings: case, accents, punctuation, spacing and a trailing legal suffix are immaterial. */
export function clientNameKey(name: unknown): string {
  return typeof name === 'string'
    ? foldText(name).replace(/[^a-z0-9]+/g, ' ').trim()
        // Dominican legal suffixes do not distinguish two clients.
        .replace(/\s+(s r l|srl|s a s|sas|e i r l|eirl|s a|sa)$/, '')
    : '';
}

/** Existing clients that share the tax id or the normalized name; a warning, never a uniqueness rule. */
export function findDuplicateClients<T extends { id: string; name: string; taxId?: string }>(
  clients: readonly T[],
  candidate: { id?: string; name?: string; taxId?: string },
): { client: T; reason: 'taxId' | 'name' }[] {
  const taxId = normalizeTaxId(candidate.taxId);
  const name = clientNameKey(candidate.name);
  const matches: { client: T; reason: 'taxId' | 'name' }[] = [];
  for (const client of clients) {
    if (client.id === candidate.id) continue;
    if (taxId && normalizeTaxId(client.taxId) === taxId) matches.push({ client, reason: 'taxId' });
    else if (name && clientNameKey(client.name) === name) matches.push({ client, reason: 'name' });
  }
  return matches;
}

/**
 * Search by name, tax id, phone or email; sorted by name ignoring case and accents. Shared by the app and the remote MCP.
 * `role` narrows to clients or suppliers (records with both roles are in both lists); by default, every record.
 */
export function filterClients<T extends { id: string; kind: ClientKind; role?: ClientRole; name: string; email: string; phone: string; taxId: string }>(
  clients: readonly T[],
  query: string,
  kind: ClientKind | 'all',
  role: ClientRoleFilter = 'all',
): T[] {
  const text = clientNameKey(query);
  const taxId = normalizeTaxId(query);
  const digits = query.replace(/\D/g, '');
  return clients.filter((client) => (kind === 'all' || client.kind === kind) && hasClientRole(client, role)).filter(
      (client) =>
        !query.trim() || (text && clientNameKey(`${client.name} ${client.email} ${client.phone}`).includes(text)) ||
        (taxId && normalizeTaxId(client.taxId).includes(taxId)) ||
        // Phones are stored formatted (809-555-1234): compare digits only, so 8095551234 and 5551234 match.
        (digits && client.phone.replace(/\D/g, '').includes(digits)),
    )
    .sort((a, b) => clientNameKey(a.name).localeCompare(clientNameKey(b.name)) || a.id.localeCompare(b.id));
}
