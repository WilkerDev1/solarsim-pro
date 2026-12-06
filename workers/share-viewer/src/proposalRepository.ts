import { equipmentTotals, readEquipment } from '../../../shared/equipment';
import type { StoredHistoryEntry, StoredProposal } from './types';
import type { Env } from './bindings';
import type { PublicationIdentity } from './publicationAuthorization';

export function generateProposalId(): string { return crypto.randomUUID().replace(/-/g, ''); }

/** Raw KV lookup ignoring expiration so ownership checks can inspect expired-but-retained entries. */
export async function readProposalRaw(env: Env, id: string): Promise<StoredProposal | null> {
  const raw = await env.PROPOSALS_KV.get(`proposal:${id}`);
  if (!raw) return null;
  let value: StoredProposal;
  try { value = JSON.parse(raw); } catch { return null; }
  if (!value || typeof value !== 'object') return null;
  return value;
}

export async function readProposal(env: Env, id: string): Promise<StoredProposal | null> {
  const value = await readProposalRaw(env, id);
  if (!value) return null;
  if (!Number.isFinite(Date.parse(value.expiresAt)) || Date.parse(value.expiresAt) <= Date.now()) return null;
  return value;
}

export async function readHistoryEntry(env: Env, organizationId: string, id: string): Promise<StoredHistoryEntry | null> {
  const raw = await env.PROPOSALS_KV.get(`history:${organizationId}:${id}`);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || parsed.organizationId !== organizationId) return null;
    return parsed as StoredHistoryEntry;
  } catch {
    return null;
  }
}

export async function storeProposal(env: Env, proposal: StoredProposal): Promise<void> {
  const origin = ''; // Stored metadata is origin-independent; request origin supplies the public URL.
  // KV has no transaction: never advertise an entry before its content was stored.
  await env.PROPOSALS_KV.put(`proposal:${proposal.id}`, JSON.stringify(proposal), { expirationTtl: proposal.validityDays * 86400 });
  await env.PROPOSALS_KV.put(`history:${proposal.publishedBy!.organizationId}:${proposal.id}`, JSON.stringify(proposalMetadata(proposal, origin)));
}

export type RevokeProposalResult =
  | { status: 'revoked'; alreadyRevoked: false; revokedAt: string; revokedById: string; revokedByName?: string }
  | { status: 'already_revoked'; alreadyRevoked: true; revokedAt: string; revokedById?: string; revokedByName?: string }
  | { status: 'forbidden' }
  | { status: 'not_found' };

/**
 * Revoca un enlace de forma idempotente y con aislamiento por organización:
 * - Si existe `proposal:<id>` y pertenece a otra organización (o carece de propietario verificable), devuelve `forbidden` sin modificar KV.
 * - Si pertenece a la organización del actor, elimina `proposal:<id>` de KV para retirar todo acceso servible y actualiza `history:<org>:<id>` con los metadatos de revocación.
 * - Si `proposal:<id>` ya no existe pero sí existe `history:<org>:<id>`, conserva/registra `revokedAt` y responde `already_revoked` (idempotente).
 */
export async function revokeProposal(env: Env, id: string, identity: PublicationIdentity): Promise<RevokeProposalResult> {
  const stored = await readProposalRaw(env, id);
  const existingHistory = await readHistoryEntry(env, identity.organizationId, id);

  if (stored) {
    const ownerOrg = stored.publishedBy?.organizationId;
    if (!ownerOrg || ownerOrg !== identity.organizationId) {
      return { status: 'forbidden' };
    }
    const revokedAt = existingHistory?.revokedAt || new Date().toISOString();
    const revokedById = existingHistory?.revokedById || identity.userId;
    const revokedByName = existingHistory?.revokedByName || identity.userName;
    const baseMeta = existingHistory ?? proposalMetadata(stored, '');
    const updatedHistory: StoredHistoryEntry = {
      ...baseMeta,
      organizationId: identity.organizationId,
      revokedAt,
      revokedById,
      ...(revokedByName ? { revokedByName } : {}),
    };
    // Delete the servable proposal first so public access is removed immediately.
    await env.PROPOSALS_KV.delete(`proposal:${id}`);
    await env.PROPOSALS_KV.put(`history:${identity.organizationId}:${id}`, JSON.stringify(updatedHistory));
    return { status: 'revoked', alreadyRevoked: false, revokedAt, revokedById, ...(revokedByName ? { revokedByName } : {}) };
  }

  if (existingHistory) {
    if (existingHistory.revokedAt) {
      return {
        status: 'already_revoked',
        alreadyRevoked: true,
        revokedAt: existingHistory.revokedAt,
        ...(existingHistory.revokedById ? { revokedById: existingHistory.revokedById } : {}),
        ...(existingHistory.revokedByName ? { revokedByName: existingHistory.revokedByName } : {}),
      };
    }
    // Expired or previously purged from KV without a revokedAt stamp: stamp it now so revocation stays idempotent.
    const revokedAt = new Date().toISOString();
    const updatedHistory: StoredHistoryEntry = {
      ...existingHistory,
      organizationId: identity.organizationId,
      revokedAt,
      revokedById: identity.userId,
      ...(identity.userName ? { revokedByName: identity.userName } : {}),
    };
    await env.PROPOSALS_KV.put(`history:${identity.organizationId}:${id}`, JSON.stringify(updatedHistory));
    return {
      status: 'already_revoked',
      alreadyRevoked: true,
      revokedAt,
      revokedById: identity.userId,
      ...(identity.userName ? { revokedByName: identity.userName } : {}),
    };
  }

  return { status: 'not_found' };
}

export function proposalMetadata(stored: StoredProposal, origin: string) {
  const client = stored.project?.client;
  const specs = stored.project?.specs;
  return {
    id: stored.id,
    organizationId: stored.publishedBy?.organizationId,
    createdById: stored.publishedBy?.userId,
    createdByName: stored.publishedBy?.userName,
    projectId: stored.project?.id || '',
    clientName: client?.name || 'Cliente Solar',
    projectCode: client?.projectId || stored.project?.id || 'SP-XXXX',
    quoteNumber: client?.quoteNumber || 'C-0001',
    systemKWp: stored.summary?.systemCapacityKWp ?? (specs ? Number(equipmentTotals(readEquipment(specs)).capacityKWp.toFixed(2)) : 0),
    location: client?.province || client?.location || 'República Dominicana',
    companyName: stored.project?.customization?.companyName || 'electsun',
    createdAt: stored.createdAt, expiresAt: stored.expiresAt, validityDays: stored.validityDays,
    shareUrl: `${origin}/p/${stored.id}`,
    calculationSnapshot: stored.calculationSnapshot,
  };
}
