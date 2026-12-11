import type { Pool, PoolClient } from "pg";
import { normalizeRole } from "../membership.js";

type Db = Pool | PoolClient;

/** Seeded by migration 001 and owner of the reference catalog: never the company that signs in. */
export const REFERENCE_CATALOG_ORGANIZATION_ID = "org-electsun-default";

/** Operator error: the CLI prints the message and exits non-zero; nothing was written. */
export class OperationError extends Error {}

export interface PrimaryOrganization {
  id: string;
  name: string;
}

/** The organization marked primary (`organizations.is_primary`, migration 016), or null when none is marked. */
export async function currentPrimaryOrganization(
  db: Db,
): Promise<PrimaryOrganization | null> {
  const row = (
    await db.query("SELECT id,name FROM organizations WHERE is_primary")
  ).rows[0];
  return row ? { id: row.id, name: row.name } : null;
}

/**
 * `PRIMARY_ORGANIZATION_ID` is an assertion, never a choice: when set, startup fails unless that exact organization is
 * the one marked primary. Unset, nothing is checked (an unmarked server answers 503 `server_not_configured`).
 */
export async function assertPrimaryOrganization(
  db: Db,
  expected: string | undefined,
): Promise<void> {
  if (!expected) return;
  const current = await currentPrimaryOrganization(db);
  if (current?.id !== expected)
    throw new Error(
      `PRIMARY_ORGANIZATION_ID does not match the primary organization in the database (${current ? "another one is marked" : "none is marked"}).`,
    );
}

async function assertMigration016(db: Db): Promise<void> {
  const applied = (
    await db.query(
      "SELECT 1 FROM information_schema.tables WHERE table_name='schema_migrations'",
    )
  ).rows.length
    ? (await db.query("SELECT 1 FROM schema_migrations WHERE version=16")).rows
        .length
    : 0;
  if (!applied)
    throw new OperationError(
      "La base no tiene la migración 016 (account_lifecycle): despliega primero una API que la aplique.",
    );
}

export interface PrimaryInventory {
  current: PrimaryOrganization | null;
  target: PrimaryOrganization | null;
  organizations: {
    id: string;
    name: string;
    isPrimary: boolean;
    users: number;
    activeUsers: number;
    projects: number;
  }[];
  usersByOrganization: {
    organizationId: string;
    id: string;
    name: string;
    email: string;
    role: string;
    isActive: boolean;
  }[];
  /** Secondary memberships into the target (users whose own organization is another one). */
  membershipsIntoTarget: {
    userId: string;
    email: string;
    userOrganizationId: string;
    role: string;
    isActive: boolean;
  }[];
  /** Active accounts whose only access to the target is an active secondary membership (`--adopt`). */
  adoptable: { userId: string; email: string; role: string }[];
  pendingInvitations: {
    id: string;
    organizationId: string;
    email: string;
    role: string;
    expiresAt: string;
  }[];
  agentGrants: {
    id: string;
    organizationId: string;
    userId: string;
    kind: string;
    scope: string;
  }[];
}

/** Read-only inventory printed by `--dry-run` (and before every change). */
export async function primaryInventory(
  db: Db,
  targetId: string,
): Promise<PrimaryInventory> {
  const organizations = (
    await db.query(
      `SELECT o.id,o.name,o.is_primary,
        (SELECT count(*)::int FROM users u WHERE u.organization_id=o.id) AS users,
        (SELECT count(*)::int FROM users u WHERE u.organization_id=o.id AND u.is_active) AS active_users,
        (SELECT count(*)::int FROM projects p WHERE p.organization_id=o.id) AS projects
       FROM organizations o ORDER BY o.is_primary DESC,o.created_at,o.id`,
    )
  ).rows;
  const target = organizations.find((o) => o.id === targetId);
  const users = (
    await db.query(
      "SELECT organization_id,id,name,email,role,is_active FROM users ORDER BY organization_id,created_at,id",
    )
  ).rows;
  const memberships = (
    await db.query(
      `SELECT m.user_id,u.email,u.organization_id,m.role,m.is_active,u.is_active AS user_active
       FROM organization_memberships m JOIN users u ON u.id=m.user_id
       WHERE m.organization_id=$1 AND u.organization_id<>$1 ORDER BY u.email`,
      [targetId],
    )
  ).rows;
  const invitations = (
    await db.query(
      `SELECT id,organization_id,email,role,expires_at FROM organization_invitations
       WHERE accepted_at IS NULL AND revoked_at IS NULL AND expires_at>clock_timestamp() ORDER BY organization_id,created_at`,
    )
  ).rows;
  const grants = (
    await db.query(
      `SELECT id,organization_id,user_id,kind,scope FROM agent_grants
       WHERE revoked_at IS NULL AND (expires_at IS NULL OR expires_at>clock_timestamp()) ORDER BY organization_id,created_at`,
    )
  ).rows;
  const current = organizations.find((o) => o.is_primary);
  return {
    current: current ? { id: current.id, name: current.name } : null,
    target: target ? { id: target.id, name: target.name } : null,
    organizations: organizations.map((o) => ({
      id: o.id,
      name: o.name,
      isPrimary: o.is_primary,
      users: o.users,
      activeUsers: o.active_users,
      projects: o.projects,
    })),
    usersByOrganization: users.map((u) => ({
      organizationId: u.organization_id,
      id: u.id,
      name: u.name,
      email: u.email,
      role: normalizeRole(u.role),
      isActive: u.is_active === true,
    })),
    membershipsIntoTarget: memberships.map((m) => ({
      userId: m.user_id,
      email: m.email,
      userOrganizationId: m.organization_id,
      role: normalizeRole(m.role),
      isActive: m.is_active === true,
    })),
    adoptable: memberships
      .filter((m) => m.is_active === true && m.user_active === true)
      .map((m) => ({
        userId: m.user_id,
        email: m.email,
        role: normalizeRole(m.role),
      })),
    pendingInvitations: invitations.map((i) => ({
      id: i.id,
      organizationId: i.organization_id,
      email: i.email,
      role: normalizeRole(i.role),
      expiresAt: new Date(i.expires_at).toISOString(),
    })),
    agentGrants: grants.map((g) => ({
      id: g.id,
      organizationId: g.organization_id,
      userId: g.user_id,
      kind: g.kind,
      scope: g.scope,
    })),
  };
}

export interface MarkPrimaryResult {
  previous: PrimaryOrganization | null;
  primary: PrimaryOrganization;
  adopted: { userId: string; email: string; role: string }[];
}

/**
 * Marks `organizationId` as the only primary organization: clears the previous one and marks the new one in ONE
 * transaction (the partial unique index is not deferrable). Refuses the reference-catalog organization and unknown
 * ids. Accounts whose only access to it is a secondary membership would lose it: without `adopt` the operation is
 * refused; with `adopt` their own organization becomes this one, with the membership's role (auth_version unchanged:
 * a session already opened in it keeps working). Nothing is deleted.
 */
export async function markPrimaryOrganization(
  pool: Pool,
  options: { organizationId: string; adopt?: boolean },
): Promise<MarkPrimaryResult> {
  const { organizationId } = options;
  if (organizationId === REFERENCE_CATALOG_ORGANIZATION_ID)
    throw new OperationError(
      `${REFERENCE_CATALOG_ORGANIZATION_ID} es dueña del catálogo de referencia y no puede ser la organización principal.`,
    );
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await assertMigration016(client);
    // Serializes with sign-ins and admin writes that lock organization rows, and with a concurrent run.
    await client.query("LOCK TABLE organizations IN SHARE ROW EXCLUSIVE MODE");
    const inventory = await primaryInventory(client, organizationId);
    if (!inventory.target)
      throw new OperationError(`No existe la organización ${organizationId}.`);
    if (inventory.adoptable.length && !options.adopt)
      throw new OperationError(
        `Hay cuentas que solo entran en ${organizationId} por una membresía secundaria y perderían el acceso: ${inventory.adoptable
          .map((a) => a.email)
          .join(
            ", ",
          )}. Repite con --adopt para hacerlas cuentas de esta organización, o desactiva esas membresías antes.`,
      );
    const adopted = options.adopt ? inventory.adoptable : [];
    for (const account of adopted)
      await client.query(
        "UPDATE users SET organization_id=$1,role=$2,updated_at=clock_timestamp() WHERE id=$3",
        [organizationId, account.role, account.userId],
      );
    await client.query(
      "UPDATE organizations SET is_primary=FALSE WHERE is_primary AND id<>$1",
      [organizationId],
    );
    await client.query(
      "UPDATE organizations SET is_primary=TRUE WHERE id=$1 AND NOT is_primary",
      [organizationId],
    );
    await client.query("COMMIT");
    return { previous: inventory.current, primary: inventory.target, adopted };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export interface PrimaryCliArgs {
  organizationId: string;
  dryRun: boolean;
  adopt: boolean;
}

/** `--org <id> [--dry-run] [--adopt]`; anything else is an error. */
export function parsePrimaryCliArgs(argv: string[]): PrimaryCliArgs {
  let organizationId: string | undefined;
  let dryRun = false,
    adopt = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--dry-run") dryRun = true;
    else if (arg === "--adopt") adopt = true;
    else if (arg === "--org") organizationId = argv[++i];
    else if (arg.startsWith("--org=")) organizationId = arg.slice(6);
    else throw new OperationError(`Argumento desconocido: ${arg}`);
  }
  if (!organizationId || organizationId.startsWith("--"))
    throw new OperationError(
      "Uso: primaryOrganization --org <id> [--dry-run] [--adopt]",
    );
  return { organizationId, dryRun, adopt };
}

/**
 * The CLI body (`src/cli/primaryOrganization.ts`), injectable for tests. Prints JSON to `out`; returns the exit code.
 */
export async function runPrimaryOrganizationCli(
  pool: Pool,
  argv: string[],
  out: (line: string) => void,
): Promise<number> {
  try {
    const args = parsePrimaryCliArgs(argv);
    if (args.organizationId === REFERENCE_CATALOG_ORGANIZATION_ID)
      throw new OperationError(
        `${REFERENCE_CATALOG_ORGANIZATION_ID} es dueña del catálogo de referencia y no puede ser la organización principal.`,
      );
    await assertMigration016(pool);
    if (args.dryRun) {
      const inventory = await primaryInventory(pool, args.organizationId);
      if (!inventory.target)
        throw new OperationError(
          `No existe la organización ${args.organizationId}.`,
        );
      out(
        JSON.stringify(
          {
            dryRun: true,
            wouldAdopt: args.adopt ? inventory.adoptable : [],
            blockedWithoutAdopt: !args.adopt && inventory.adoptable.length > 0,
            ...inventory,
          },
          null,
          2,
        ),
      );
      return 0;
    }
    const result = await markPrimaryOrganization(pool, {
      organizationId: args.organizationId,
      adopt: args.adopt,
    });
    out(JSON.stringify({ dryRun: false, ...result }, null, 2));
    return 0;
  } catch (error) {
    if (error instanceof OperationError) {
      out(JSON.stringify({ error: error.message }));
      return 1;
    }
    throw error;
  }
}
