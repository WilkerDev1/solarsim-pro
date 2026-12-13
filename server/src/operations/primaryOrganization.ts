import type { Pool, PoolClient } from "pg";
import { normalizeRole } from "../membership.js";
import { revokeUserGrants } from "../modules/agentAccess/tokens.js";
import { KEEP_OWN_PASSWORD_DATE } from "../passwords.js";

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
 * Startup check (`src/index.ts`). Without a marked primary organization every sign-in answers 503 while
 * `/api/health` stays 200, so the API refuses to start unless `allowUnconfigured` (`ALLOW_UNCONFIGURED_PRIMARY=true`:
 * staging, development and tests, which keep the 503). `expected` (`PRIMARY_ORGANIZATION_ID`) is an assertion, never a
 * choice: when set, startup fails unless that exact organization is the one marked primary.
 */
export async function assertPrimaryOrganization(
  db: Db,
  options: { expected?: string; allowUnconfigured?: boolean },
): Promise<void> {
  const current = await currentPrimaryOrganization(db);
  if (options.expected) {
    if (current?.id !== options.expected)
      throw new Error(
        `PRIMARY_ORGANIZATION_ID does not match the primary organization in the database (${current ? "another one is marked" : "none is marked"}).`,
      );
    return;
  }
  if (!current && !options.allowUnconfigured)
    throw new Error(
      "No primary organization is marked: mark it with the primaryOrganization CLI (or bootstrap a new installation) before starting the API. Only staging, development and tests may start without one (ALLOW_UNCONFIGURED_PRIMARY=true).",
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

/**
 * Where an ADMIN had suspended the account: `own` (`users.is_active`) or `primary` (an inactive secondary membership
 * into the primary organization, what API 2.17.1 left when it suspended a secondary member).
 */
export type AccountSuspension = "own" | "primary";

export interface AdoptAccountResult {
  dryRun: boolean;
  /** False when the account already belonged to the primary organization or the request was refused. */
  changed: boolean;
  /** Why the request was refused (the CLI exits 1). Nothing was written; a dry run announces the same refusal. */
  error?: string;
  account: {
    userId: string;
    email: string;
    fromOrganizationId: string;
    toOrganizationId: string;
    previousRole: string;
    /** The role after the operation (the current one when nothing changes). */
    role: string;
    /** `users.is_active` after the operation (the current one when nothing changes). */
    isActive: boolean;
    suspendedIn: AccountSuspension[];
    reactivated: boolean;
    requirePasswordChange: boolean;
  };
}

/**
 * Moves an existing account (email unique in the whole database) from a retired organization into the primary one,
 * in ONE transaction: its own organization becomes the primary with `role` (LECTOR unless given: least privilege),
 * `auth_version` and `version` go up (every old token dies), its agent grants are revoked and, only with
 * `requirePasswordChange`, `must_change_password` is set. A suspended account is refused unless `reactivate`. Its
 * previous organization stays as an INACTIVE membership row (trace, and no access for an API that still reads
 * memberships). Nothing of the retired organization (projects, clients, equipment) moves or is deleted. Idempotent: an account already in the primary organization is reported with `changed: false`, and with
 * `error` when the options ask for something it does not have (this never edits a team account).
 */
export async function adoptAccountIntoPrimary(
  pool: Pool,
  options: {
    email: string;
    role?: AccountRoleName;
    requirePasswordChange?: boolean;
    /** Gives the access back to an account an ADMIN had suspended. */
    reactivate?: boolean;
    dryRun?: boolean;
    /** `--org`: when given it must be the marked primary organization. */
    organizationId?: string;
  },
): Promise<AdoptAccountResult> {
  const email = options.email.trim().toLowerCase();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await assertMigration016(client);
    await client.query("LOCK TABLE organizations IN SHARE ROW EXCLUSIVE MODE");
    const primary = await currentPrimaryOrganization(client);
    if (!primary)
      throw new OperationError(
        "No hay organización principal marcada: márcala antes de trasladar cuentas.",
      );
    if (options.organizationId && options.organizationId !== primary.id)
      throw new OperationError(
        `--org ${options.organizationId} no es la organización principal (${primary.id}).`,
      );
    const user = (
      await client.query(
        "SELECT id,email,organization_id,role,is_active,must_change_password FROM users WHERE lower(email)=$1 FOR UPDATE",
        [email],
      )
    ).rows[0];
    if (!user)
      throw new OperationError(`No existe una cuenta con el correo ${email}.`);
    const previousRole = normalizeRole(user.role);
    const role = options.role ?? "LECTOR";
    const requirePasswordChange = options.requirePasswordChange === true;
    const belongsToPrimary = user.organization_id === primary.id;
    const suspendedIn: AccountSuspension[] = [];
    if (user.is_active !== true) suspendedIn.push("own");
    if (
      !belongsToPrimary &&
      (
        await client.query(
          "SELECT 1 FROM organization_memberships WHERE organization_id=$1 AND user_id=$2 AND NOT is_active FOR UPDATE",
          [primary.id, user.id],
        )
      ).rows.length
    )
      suspendedIn.push("primary");
    let error: string | undefined;
    if (belongsToPrimary) {
      const ignored = [
        ...(options.role && options.role !== previousRole
          ? [`--role ${options.role} (su rol es ${previousRole})`]
          : []),
        ...(requirePasswordChange && user.must_change_password !== true
          ? ["--require-password-change"]
          : []),
        ...(options.reactivate && suspendedIn.length ? ["--reactivate"] : []),
      ];
      if (ignored.length)
        error = `La cuenta ya es de la organización principal y esta orden no la modifica; no se aplicó: ${ignored.join(", ")}. Un ADMIN lo cambia desde la aplicación.`;
    } else if (suspendedIn.length && !options.reactivate)
      error = `La cuenta está suspendida en ${suspendedIn
        .map((where) =>
          where === "own"
            ? "su propia organización"
            : "la organización principal",
        )
        .join(
          " y en ",
        )}. Confírmalo con el responsable y repite con --reactivate para devolverle el acceso.`;
    const changed = !belongsToPrimary && error === undefined;
    const result: AdoptAccountResult = {
      dryRun: options.dryRun === true,
      changed,
      ...(error ? { error } : {}),
      account: {
        userId: user.id,
        email: user.email,
        fromOrganizationId: user.organization_id,
        toOrganizationId: primary.id,
        previousRole,
        role: changed ? role : previousRole,
        isActive: changed || user.is_active === true,
        suspendedIn,
        reactivated: changed && suspendedIn.length > 0,
        requirePasswordChange: changed && requirePasswordChange,
      },
    };
    if (!changed || options.dryRun) {
      await client.query("ROLLBACK");
      return result;
    }
    await client.query(
      `INSERT INTO organization_memberships(organization_id,user_id,role,is_active) VALUES($1,$2,$3,FALSE)
       ON CONFLICT (organization_id,user_id) DO UPDATE SET is_active=FALSE`,
      [user.organization_id, user.id, previousRole],
    );
    // A secondary membership into the primary (never granted anything since Solo Electsun) mirrors the new role, so
    // an API that still reads memberships does not see an inactive row in the account's own organization.
    await client.query(
      "UPDATE organization_memberships SET role=$3,is_active=TRUE WHERE organization_id=$1 AND user_id=$2",
      [primary.id, user.id, role],
    );
    await client.query(
      `UPDATE users SET ${requirePasswordChange ? `${KEEP_OWN_PASSWORD_DATE},` : ""}organization_id=$2,role=$3,is_active=TRUE,auth_version=auth_version+1,version=version+1,
         must_change_password=(must_change_password OR $4),updated_at=clock_timestamp()
       WHERE id=$1`,
      [user.id, primary.id, role, requirePasswordChange],
    );
    await revokeUserGrants(client, user.id);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

type AccountRoleName = "ADMIN" | "EDITOR" | "LECTOR";

export interface PrimaryCliArgs {
  /** Required to mark; optional with `--adopt-email` (then it must be the marked primary). */
  organizationId: string | undefined;
  dryRun: boolean;
  adopt: boolean;
  adoptEmail?: string;
  role?: AccountRoleName;
  requirePasswordChange?: boolean;
  reactivate?: boolean;
}

const PRIMARY_CLI_USAGE =
  "Uso: primaryOrganization --org <id> [--dry-run] [--adopt] | primaryOrganization --adopt-email <correo> [--role ADMIN|EDITOR|LECTOR] [--require-password-change] [--reactivate] [--dry-run]";

/**
 * `--org <id> [--dry-run] [--adopt]` marks the primary organization; `--adopt-email <correo> [--role R]
 * [--require-password-change] [--reactivate] [--dry-run] [--org <id>]` moves one account into it. Anything else is an error.
 */
export function parsePrimaryCliArgs(argv: string[]): PrimaryCliArgs {
  let organizationId: string | undefined, adoptEmail: string | undefined;
  let role: string | undefined;
  let dryRun = false,
    adopt = false,
    requirePasswordChange = false,
    reactivate = false;
  const value = (i: number) => {
    const next = argv[i];
    if (!next || next.startsWith("--"))
      throw new OperationError(PRIMARY_CLI_USAGE);
    return next;
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--dry-run") dryRun = true;
    else if (arg === "--adopt") adopt = true;
    else if (arg === "--require-password-change") requirePasswordChange = true;
    else if (arg === "--reactivate") reactivate = true;
    else if (arg === "--org") organizationId = value(++i);
    else if (arg.startsWith("--org=")) organizationId = arg.slice(6);
    else if (arg === "--adopt-email") adoptEmail = value(++i);
    else if (arg.startsWith("--adopt-email=")) adoptEmail = arg.slice(14);
    else if (arg === "--role") role = value(++i);
    else if (arg.startsWith("--role=")) role = arg.slice(7);
    else throw new OperationError(`Argumento desconocido: ${arg}`);
  }
  if (adoptEmail !== undefined) {
    if (adopt)
      throw new OperationError(
        "--adopt-email traslada una sola cuenta y no se combina con --adopt.",
      );
    const normalized = role?.trim().toUpperCase();
    if (
      role !== undefined &&
      normalized !== "ADMIN" &&
      normalized !== "EDITOR" &&
      normalized !== "LECTOR"
    )
      throw new OperationError("--role debe ser ADMIN, EDITOR o LECTOR.");
    if (!adoptEmail.trim()) throw new OperationError(PRIMARY_CLI_USAGE);
    return {
      organizationId,
      adoptEmail: adoptEmail.trim().toLowerCase(),
      role: normalized as AccountRoleName | undefined,
      requirePasswordChange,
      reactivate,
      dryRun,
      adopt: false,
    };
  }
  if (role !== undefined || requirePasswordChange || reactivate)
    throw new OperationError(
      `--role, --require-password-change y --reactivate solo van con --adopt-email. ${PRIMARY_CLI_USAGE}`,
    );
  if (!organizationId) throw new OperationError(PRIMARY_CLI_USAGE);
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
    if (args.adoptEmail !== undefined) {
      const result = await adoptAccountIntoPrimary(pool, {
        email: args.adoptEmail,
        role: args.role,
        requirePasswordChange: args.requirePasswordChange,
        reactivate: args.reactivate,
        dryRun: args.dryRun,
        organizationId: args.organizationId,
      });
      out(JSON.stringify(result, null, 2));
      return result.error ? 1 : 0;
    }
    const organizationId = args.organizationId!;
    if (organizationId === REFERENCE_CATALOG_ORGANIZATION_ID)
      throw new OperationError(
        `${REFERENCE_CATALOG_ORGANIZATION_ID} es dueña del catálogo de referencia y no puede ser la organización principal.`,
      );
    await assertMigration016(pool);
    if (args.dryRun) {
      const inventory = await primaryInventory(pool, organizationId);
      if (!inventory.target)
        throw new OperationError(
          `No existe la organización ${organizationId}.`,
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
      organizationId,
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
