import type { ClientInput, ClientRole } from '../../shared/clients';

/**
 * Directory client or supplier. Independent of the data printed in each proposal (`ProjectSimulation.client`) or
 * quotation. `role` and `logo` are optional here: records saved before 2.19.2 (and an API without migration 017) lack
 * them; absent = client without logo (`clientContent`).
 */
export interface ClientRecord extends Omit<ClientInput, 'role' | 'logo'> {
  role?: ClientRole;
  logo?: string;
  id: string;
  organizationId?: string;
  createdById?: string;
  createdBy?: string;
  version?: number;
  baseVersion?: number;
  createdAt: string;
  updatedAt?: string;
}

/** Pending local write; `serverClient` holds the authoritative record of an unresolved conflict. */
export interface ClientChange {
  revision: string;
  ownerId?: string;
  baseVersion: number;
  serverClient?: ClientRecord;
  /** A teammate deleted the client while this device still had unsynced edits; the local copy is kept for review. */
  serverDeleted?: boolean;
}

export interface ClientDeletionCommand {
  id: string;
  ownerId?: string;
  baseVersion: number;
}

export type ClientMutationResult =
  | { ok: true; client: ClientRecord }
  | { ok: false; error: string };
