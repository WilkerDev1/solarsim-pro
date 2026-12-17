import type { SyncSettings } from '../types';
import { visibilityKey } from '../store/sync/permissionScope';

/**
 * Draft ownership is durable; token renewal/request generations are transient. With `includeRole` (settings and the
 * assistant's conversation) the key also changes when the account loses or regains a module (ADR 0016): the assistant's
 * conversation of the workspace is dropped with what the account can no longer see.
 */
export function draftOwnerKey(workspaceScope: string, settings: SyncSettings, includeRole = false): string {
  const hidden = includeRole && settings.currentUser ? visibilityKey(settings.currentUser) : '';
  return JSON.stringify([
    workspaceScope,
    settings.serverUrl.trim().replace(/\/+$/, ''),
    settings.currentUser?.id || null,
    settings.currentUser?.organizationId || null,
    ...(includeRole ? [settings.currentUser?.role || null] : []),
    ...(hidden ? [hidden] : []),
  ]);
}
