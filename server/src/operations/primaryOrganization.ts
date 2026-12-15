import type { Pool, PoolClient } from "pg";
import { normalizeRole } from "../membership.js";
import { revokeUserGrants } from "../modules/agentAccess/tokens.js";
import { KEEP_OWN_PASSWORD_DATE } from "../passwords.js";
import { Rollback, many, one, transaction, type Db } from "../sql.js";

/** Seeded by migration 001 and owner of the reference catalog: never the company that signs in. */
export const REFERENCE_CATALOG_ORGANIZATION_ID = "org-electsun-default";

/** Operator error: the CLI prints the message and exits non-zero; nothing was written. */
export class OperationError extends Error {}

export interface PrimaryOrganization {
  id: string;
  name: string;
}

/** The organization marked primary (`organizations.is_primary`, migration 016), or null when none is marked. */
export const currentPrimaryOrganization = async (db: Db): Promise<PrimaryOrganization | null> =>
  (await one<PrimaryOrganization>(db, "SELECT id,name FROM organizations WHERE is_primary")) ?? null;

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

export const refusal = (message: string): never => {
  throw new OperationError(message);
};
const assertNotReferenceCatalog = (organizationId: string) =>
  organizationId === REFERENCE_CATALOG_ORGANIZATION_ID &&
  refusal(
    `${REFERENCE_CATALOG_ORGANIZATION_ID} es dueña del catálogo de referencia y no puede ser la organización principal.`,
  );

async function assertMigration016(db: Db): Promise<void> {
  const ledger = await one(db, "SELECT 1 FROM information_schema.tables WHERE table_name='schema_migrations'");
  if (!ledger || !(await one(db, "SELECT 1 FROM schema_migrations WHERE version=16")))
    refusal("La base no tiene la migración 016 (account_lifecycle): despliega primero una API que la aplique.");
}

/**
 * One operation on a migrated database. The table lock serializes it with sign-ins and admin writes that lock
 * organization rows, and with a concurrent run.
 */
const exclusively = <T>(pool: Pool, run: (db: PoolClient) => Promise<T>) =>
  transaction(pool, async (db) => {
    await assertMigration016(db);
    await db.query("LOCK TABLE organizations IN SHARE ROW EXCLUSIVE MODE");
    return run(db);
  });

interface InventoryOrganization extends PrimaryOrganization {
  isPrimary: boolean;
  users: number;
  activeUsers: number;
  projects: number;
}
interface Adoptable {
  userId: string;
  email: string;
  role: string;
}
export interface PrimaryInventory {
  current: PrimaryOrganization | null;
  target: PrimaryOrganization | null;
  organizations: InventoryOrganization[];
  usersByOrganization: {
    organizationId: string;
    id: string;
    name: string;
    email: string;
    role: string;
    isActive: boolean;
  }[];
  /** Secondary memberships into the target (users whose own organization is another one). */
  membershipsIntoTarget: (Adoptable & { userOrganizationId: string; isActive: boolean })[];
  /** Active accounts whose only access to the target is an active secondary membership (`--adopt`). */
  adoptable: Adoptable[];
  pendingInvitations: { id: string; organizationId: string; email: string; role: string; expiresAt: string }[];
  agentGrants: { id: string; organizationId: string; userId: string; kind: string; scope: string }[];
}

/** Read-only inventory printed by `--dry-run` (and before every change). */
export async function primaryInventory(db: Db, targetId: string): Promise<PrimaryInventory> {
  const organizations = await many<InventoryOrganization>(
    db,
    `SELECT o.id,o.name,o.is_primary AS "isPrimary",
       (SELECT count(*)::int FROM users u WHERE u.organization_id=o.id) AS users,
       (SELECT count(*)::int FROM users u WHERE u.organization_id=o.id AND u.is_active) AS "activeUsers",
       (SELECT count(*)::int FROM projects p WHERE p.organization_id=o.id) AS projects
     FROM organizations o ORDER BY o.is_primary DESC,o.created_at,o.id`,
  );
  const users = await many(
    db,
    `SELECT organization_id AS "organizationId",id,name,email,role,is_active IS TRUE AS "isActive"
     FROM users ORDER BY organization_id,created_at,id`,
  );
  const memberships = await many(
    db,
    `SELECT m.user_id,u.email,u.organization_id,m.role,m.is_active IS TRUE AS is_active,u.is_active AS user_active
     FROM organization_memberships m JOIN users u ON u.id=m.user_id
     WHERE m.organization_id=$1 AND u.organization_id<>$1 ORDER BY u.email`,
    [targetId],
  );
  const invitations = await many(
    db,
    `SELECT id,organization_id AS "organizationId",email,role,expires_at AS "expiresAt" FROM organization_invitations
     WHERE accepted_at IS NULL AND revoked_at IS NULL AND expires_at>clock_timestamp() ORDER BY organization_id,created_at`,
  );
  const agentGrants = await many<PrimaryInventory["agentGrants"][number]>(
    db,
    `SELECT id,organization_id AS "organizationId",user_id AS "userId",kind,scope FROM agent_grants
     WHERE revoked_at IS NULL AND (expires_at IS NULL OR expires_at>clock_timestamp()) ORDER BY organization_id,created_at`,
  );
  const organization = (found: InventoryOrganization | undefined) =>
    found ? { id: found.id, name: found.name } : null;
  const withRole = <T extends { role: string }>(row: T) => ({ ...row, role: normalizeRole(row.role) });
  return {
    current: organization(organizations.find((o) => o.isPrimary)),
    target: organization(organizations.find((o) => o.id === targetId)),
    organizations,
    usersByOrganization: users.map((u) => withRole(u as PrimaryInventory["usersByOrganization"][number])),
    membershipsIntoTarget: memberships.map((m) => ({
      userId: m.user_id,
      email: m.email,
      userOrganizationId: m.organization_id,
      role: normalizeRole(m.role),
      isActive: m.is_active,
    })),
    adoptable: memberships
      .filter((m) => m.is_active && m.user_active === true)
      .map((m) => ({ userId: m.user_id, email: m.email, role: normalizeRole(m.role) })),
    pendingInvitations: invitations.map((i) => ({
      ...withRole(i as PrimaryInventory["pendingInvitations"][number]),
      expiresAt: i.expiresAt.toISOString(),
    })),
    agentGrants,
  };
}

export interface MarkPrimaryResult {
  previous: PrimaryOrganization | null;
  primary: PrimaryOrganization;
  adopted: Adoptable[];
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
  const { organizationId, adopt } = options;
  assertNotReferenceCatalog(organizationId);
  return exclusively(pool, async (db) => {
    const { current, target, adoptable } = await primaryInventory(db, organizationId);
    if (!target) return refusal(`No existe la organización ${organizationId}.`);
    if (adoptable.length && !adopt)
      refusal(
        `Hay cuentas que solo entran en ${organizationId} por una membresía secundaria y perderían el acceso: ${adoptable.map((a) => a.email).join(", ")}. Repite con --adopt para hacerlas cuentas de esta organización, o desactiva esas membresías antes.`,
      );
    const adopted = adopt ? adoptable : [];
    const move = "UPDATE users SET organization_id=$1,role=$2,updated_at=clock_timestamp() WHERE id=$3";
    for (const account of adopted) await db.query(move, [organizationId, account.role, account.userId]);
    await db.query("UPDATE organizations SET is_primary=FALSE WHERE is_primary AND id<>$1", [organizationId]);
    await db.query("UPDATE organizations SET is_primary=TRUE WHERE id=$1 AND NOT is_primary", [organizationId]);
    return { previous: current, primary: target, adopted };
  });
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
  const { role = "LECTOR", requirePasswordChange = false, reactivate = false, dryRun = false } = options;
  const email = options.email.trim().toLowerCase();
  return exclusively(pool, async (db) => {
    const primary = await currentPrimaryOrganization(db);
    if (!primary) return refusal("No hay organización principal marcada: márcala antes de trasladar cuentas.");
    if (options.organizationId && options.organizationId !== primary.id)
      refusal(`--org ${options.organizationId} no es la organización principal (${primary.id}).`);
    const user = await one(
      db,
      "SELECT id,email,organization_id,role,is_active,must_change_password FROM users WHERE lower(email)=$1 FOR UPDATE",
      [email],
    );
    if (!user) return refusal(`No existe una cuenta con el correo ${email}.`);
    const previousRole = normalizeRole(user.role);
    const belongsToPrimary = user.organization_id === primary.id;
    const suspendedMembership =
      "SELECT 1 FROM organization_memberships WHERE organization_id=$1 AND user_id=$2 AND NOT is_active FOR UPDATE";
    const suspendedIn: AccountSuspension[] = user.is_active === true ? [] : ["own"];
    if (!belongsToPrimary && (await one(db, suspendedMembership, [primary.id, user.id]))) suspendedIn.push("primary");
    let error: string | undefined;
    if (belongsToPrimary) {
      const ignored = [
        options.role && options.role !== previousRole && `--role ${options.role} (su rol es ${previousRole})`,
        requirePasswordChange && user.must_change_password !== true && "--require-password-change",
        reactivate && suspendedIn.length > 0 && "--reactivate",
      ].filter(Boolean);
      if (ignored.length)
        error = `La cuenta ya es de la organización principal y esta orden no la modifica; no se aplicó: ${ignored.join(", ")}. Un ADMIN lo cambia desde la aplicación.`;
    } else if (suspendedIn.length && !reactivate) {
      const places = suspendedIn.map((at) => (at === "own" ? "su propia organización" : "la organización principal"));
      error = `La cuenta está suspendida en ${places.join(" y en ")}. Confírmalo con el responsable y repite con --reactivate para devolverle el acceso.`;
    }
    const changed = !belongsToPrimary && error === undefined;
    const result: AdoptAccountResult = {
      dryRun,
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
    if (!changed || dryRun) throw new Rollback(result);
    await db.query(
      `INSERT INTO organization_memberships(organization_id,user_id,role,is_active) VALUES($1,$2,$3,FALSE)
       ON CONFLICT (organization_id,user_id) DO UPDATE SET is_active=FALSE`,
      [user.organization_id, user.id, previousRole],
    );
    // A secondary membership into the primary (never granted anything since Solo Electsun) mirrors the new role, so
    // an API that still reads memberships does not see an inactive row in the account's own organization.
    await db.query(
      "UPDATE organization_memberships SET role=$3,is_active=TRUE WHERE organization_id=$1 AND user_id=$2",
      [primary.id, user.id, role],
    );
    await db.query(
      `UPDATE users SET ${requirePasswordChange ? `${KEEP_OWN_PASSWORD_DATE},` : ""}organization_id=$2,role=$3,is_active=TRUE,auth_version=auth_version+1,version=version+1,
         must_change_password=(must_change_password OR $4),updated_at=clock_timestamp()
       WHERE id=$1`,
      [user.id, primary.id, role, requirePasswordChange],
    );
    await revokeUserGrants(db, user.id);
    return result;
  });
}

const ROLE_NAMES = ["ADMIN", "EDITOR", "LECTOR"] as const;
type AccountRoleName = (typeof ROLE_NAMES)[number];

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
  const flags = new Map(
    ["--dry-run", "--adopt", "--require-password-change", "--reactivate"].map((name) => [name, false]),
  );
  const values = new Map<string, string | undefined>(
    ["--org", "--adopt-email", "--role"].map((name) => [name, undefined]),
  );
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const [name, ...inline] = arg.split("=");
    if (flags.has(arg)) flags.set(arg, true);
    else if (!values.has(name)) refusal(`Argumento desconocido: ${arg}`);
    else if (inline.length) values.set(name, inline.join("="));
    else if (!argv[++i] || argv[i].startsWith("--")) refusal(PRIMARY_CLI_USAGE);
    else values.set(name, argv[i]);
  }
  const organizationId = values.get("--org");
  const adoptEmail = values.get("--adopt-email")?.trim().toLowerCase();
  const role = values.get("--role")?.trim().toUpperCase() as AccountRoleName | undefined;
  const [dryRun, adopt, requirePasswordChange, reactivate] = flags.values();
  if (adoptEmail !== undefined) {
    if (adopt) refusal("--adopt-email traslada una sola cuenta y no se combina con --adopt.");
    if (role !== undefined && !ROLE_NAMES.includes(role)) refusal("--role debe ser ADMIN, EDITOR o LECTOR.");
    if (!adoptEmail) refusal(PRIMARY_CLI_USAGE);
    return { organizationId, adoptEmail, role, requirePasswordChange, reactivate, dryRun, adopt: false };
  }
  if (role !== undefined || requirePasswordChange || reactivate)
    refusal(`--role, --require-password-change y --reactivate solo van con --adopt-email. ${PRIMARY_CLI_USAGE}`);
  return { organizationId: organizationId || refusal(PRIMARY_CLI_USAGE), dryRun, adopt };
}

/**
 * The CLI body (`src/cli/primaryOrganization.ts`), injectable for tests. Prints JSON to `out`; returns the exit code.
 */
export async function runPrimaryOrganizationCli(
  pool: Pool,
  argv: string[],
  out: (line: string) => void,
): Promise<number> {
  const print = (value: object) => out(JSON.stringify(value, null, 2));
  try {
    const { adoptEmail, adopt, ...args } = parsePrimaryCliArgs(argv);
    if (adoptEmail !== undefined) {
      const result = await adoptAccountIntoPrimary(pool, { email: adoptEmail, ...args });
      print(result);
      return result.error ? 1 : 0;
    }
    const organizationId = args.organizationId!;
    assertNotReferenceCatalog(organizationId);
    await assertMigration016(pool);
    if (args.dryRun) {
      const inventory = await primaryInventory(pool, organizationId);
      if (!inventory.target) refusal(`No existe la organización ${organizationId}.`);
      const { adoptable } = inventory;
      print({
        dryRun: true,
        wouldAdopt: adopt ? adoptable : [],
        blockedWithoutAdopt: !adopt && adoptable.length > 0,
        ...inventory,
      });
    } else print({ dryRun: false, ...(await markPrimaryOrganization(pool, { organizationId, adopt })) });
    return 0;
  } catch (error) {
    if (!(error instanceof OperationError)) throw error;
    out(JSON.stringify({ error: error.message }));
    return 1;
  }
}
