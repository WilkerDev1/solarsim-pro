import type { Pool } from "pg";
import { migrateDatabase } from "../database/migrations.js";
import { generateTemporaryPassword, hashPassword } from "../passwords.js";
import {
  OperationError,
  REFERENCE_CATALOG_ORGANIZATION_ID,
} from "./primaryOrganization.js";

export interface BootstrapArgs {
  organizationName: string;
  organizationId?: string;
  adminName: string;
  adminEmail: string;
  /**
   * Staging and smokes only: a password chosen by the operator (`--admin-password-stdin`, never argv). It is not
   * temporary: `must_change_password` stays false and the output never repeats it.
   */
  adminPassword?: string;
}

export interface BootstrapResult {
  organizationId: string;
  organizationName: string;
  adminId: string;
  adminEmail: string;
  /** Shown once; the account must change it on first sign-in (`must_change_password`). Null with a chosen password. */
  temporaryPassword: string | null;
}

const EMAIL = /^\S+@\S+\.\S+$/;

/**
 * New installation (staging, development, smokes): migrates, then creates the primary organization and its first
 * ADMIN with a temporary password, in one transaction. Refuses a database that already has a primary organization.
 */
export async function bootstrapInstallation(
  pool: Pool,
  args: BootstrapArgs,
): Promise<BootstrapResult> {
  const organizationName = args.organizationName.trim();
  const adminName = args.adminName.trim();
  const adminEmail = args.adminEmail.trim().toLowerCase();
  const organizationId = args.organizationId ?? `org-${crypto.randomUUID()}`;
  if (!organizationName || organizationName.length > 255)
    throw new OperationError(
      "Nombre de la organización requerido (hasta 255).",
    );
  if (!adminName || adminName.length > 255)
    throw new OperationError("Nombre del administrador requerido (hasta 255).");
  if (adminEmail.length > 254 || !EMAIL.test(adminEmail))
    throw new OperationError("Correo del administrador inválido.");
  if (
    organizationId === REFERENCE_CATALOG_ORGANIZATION_ID ||
    !/^[A-Za-z0-9._:-]{1,64}$/.test(organizationId)
  )
    throw new OperationError("Id de organización inválido.");
  if (args.adminPassword !== undefined && args.adminPassword.length < 12)
    throw new OperationError(
      "La contraseña elegida para el administrador debe tener al menos 12 caracteres.",
    );
  await migrateDatabase(pool);
  const temporaryPassword =
    args.adminPassword === undefined ? generateTemporaryPassword() : null;
  const passwordHash = await hashPassword(
    temporaryPassword ?? args.adminPassword!,
  );
  const adminId = `usr-${crypto.randomUUID()}`;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("LOCK TABLE organizations IN SHARE ROW EXCLUSIVE MODE");
    if (
      (await client.query("SELECT 1 FROM organizations WHERE is_primary")).rows
        .length
    )
      throw new OperationError(
        "La instalación ya tiene organización principal; usa primaryOrganization para cambiarla.",
      );
    if (
      (await client.query("SELECT 1 FROM users WHERE email=$1", [adminEmail]))
        .rows.length
    )
      throw new OperationError(`El correo ${adminEmail} ya tiene cuenta.`);
    const inserted = await client.query(
      "INSERT INTO organizations (id,name,plan,is_primary) VALUES ($1,$2,'enterprise',TRUE) ON CONFLICT (id) DO NOTHING RETURNING id",
      [organizationId, organizationName],
    );
    if (!inserted.rows.length)
      throw new OperationError(`Ya existe la organización ${organizationId}.`);
    await client.query(
      `INSERT INTO users (id,organization_id,name,email,password_hash,role,is_active,must_change_password)
       VALUES ($1,$2,$3,$4,$5,'ADMIN',TRUE,$6)`,
      [
        adminId,
        organizationId,
        adminName,
        adminEmail,
        passwordHash,
        temporaryPassword !== null,
      ],
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
  return {
    organizationId,
    organizationName,
    adminId,
    adminEmail,
    temporaryPassword,
  };
}

/**
 * `--org-name <n> --admin-name <n> --admin-email <e> [--org-id <id>] [--admin-password-stdin]`. With
 * `--admin-password-stdin` the chosen password is read from standard input (`readStdin`): never argv nor environment.
 */
export async function parseBootstrapArgs(
  argv: string[],
  readStdin: () => Promise<string> = async () => "",
): Promise<BootstrapArgs> {
  const values: Record<string, string | undefined> = {};
  const options = ["--org-name", "--org-id", "--admin-name", "--admin-email"];
  let passwordFromStdin = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--admin-password-stdin") {
      passwordFromStdin = true;
      continue;
    }
    const [flag, inline] = argv[i].split(/=(.*)/s, 2);
    if (!options.includes(flag))
      throw new OperationError(`Argumento desconocido: ${argv[i]}`);
    values[flag] = inline ?? argv[++i];
  }
  const usage =
    "Uso: bootstrap --org-name <nombre> --admin-name <nombre> --admin-email <correo> [--org-id <id>] [--admin-password-stdin]";
  for (const required of ["--org-name", "--admin-name", "--admin-email"])
    if (!values[required] || values[required]!.startsWith("--"))
      throw new OperationError(usage);
  // One line: a trailing newline from `echo` or a here-string is not part of the password.
  const adminPassword = passwordFromStdin
    ? (await readStdin()).replace(/\r?\n$/, "")
    : undefined;
  if (passwordFromStdin && !adminPassword)
    throw new OperationError(
      "--admin-password-stdin: la entrada estándar no trae la contraseña del administrador.",
    );
  return {
    organizationName: values["--org-name"]!,
    organizationId: values["--org-id"],
    adminName: values["--admin-name"]!,
    adminEmail: values["--admin-email"]!,
    ...(adminPassword !== undefined ? { adminPassword } : {}),
  };
}

/** The CLI body (`src/cli/bootstrap.ts`), injectable for tests. Prints JSON to `out`; returns the exit code. */
export async function runBootstrapCli(
  pool: Pool,
  argv: string[],
  out: (line: string) => void,
  readStdin?: () => Promise<string>,
): Promise<number> {
  try {
    const result = await bootstrapInstallation(
      pool,
      await parseBootstrapArgs(argv, readStdin),
    );
    out(JSON.stringify(result, null, 2));
    return 0;
  } catch (error) {
    if (error instanceof OperationError) {
      out(JSON.stringify({ error: error.message }));
      return 1;
    }
    throw error;
  }
}
