import assert from "node:assert/strict";
import bcrypt from "bcryptjs";
import type { Pool } from "pg";
import { TEST_CLIENT } from "./clientHeader.js";

/**
 * Test accounts written straight to the database, without public registration (`POST /api/auth/register`).
 * Only the suites that test registration itself call that route.
 */

/** Password of every seeded account unless the test sets another. */
export const TEST_PASSWORD = "isolated-password";
/** Same bcrypt cost as the API (`auth.ts`, `users.ts`). */
const BCRYPT_COST = 12;

export interface SeededOrganization {
  id: string;
  name: string;
}

/** An organization row. `primary` needs migration 016 (`organizations.is_primary`). */
export async function seedOrganization(
  pool: Pool,
  options: { id?: string; name?: string; rnc?: string | null; primary?: boolean } = {},
): Promise<SeededOrganization> {
  const id = options.id ?? `org-${crypto.randomUUID()}`;
  const name = options.name ?? "Organización de prueba";
  await pool.query("INSERT INTO organizations (id, name, rnc, plan) VALUES ($1,$2,$3,'enterprise')", [
    id,
    name,
    options.rnc ?? null,
  ]);
  if (options.primary) await pool.query("UPDATE organizations SET is_primary=TRUE WHERE id=$1", [id]);
  return { id, name };
}

export interface SeededAccount {
  id: string;
  organizationId: string;
  email: string;
  name: string;
  role: string;
  password: string;
}

/** A user whose primary organization is `organizationId`, with the password hashed as the API does. */
export async function createAccount(
  pool: Pool,
  options: {
    organizationId: string;
    email: string;
    name: string;
    role: "ADMIN" | "EDITOR" | "LECTOR";
    password?: string;
    isActive?: boolean;
    id?: string;
  },
): Promise<SeededAccount> {
  const id = options.id ?? `usr-${crypto.randomUUID()}`;
  const email = options.email.trim().toLowerCase();
  const password = options.password ?? TEST_PASSWORD;
  await pool.query(
    "INSERT INTO users (id, organization_id, name, email, password_hash, role, is_active) VALUES ($1,$2,$3,$4,$5,$6,$7)",
    [
      id,
      options.organizationId,
      options.name,
      email,
      await bcrypt.hash(password, BCRYPT_COST),
      options.role,
      options.isActive ?? true,
    ],
  );
  return { id, organizationId: options.organizationId, email, name: options.name, role: options.role, password };
}

/** Anything that answers like `app.request` (a Hono app, or `asClient(app)`). */
interface RequestTarget {
  request: (input: string, init?: RequestInit) => Response | Promise<Response>;
}

/**
 * `POST /api/auth/login` against an in-memory app or a running API (`baseUrl`). A base URL gets the test client
 * identity; an app wrapped with `asClient` already sends its own.
 */
export async function login(
  target: RequestTarget | string,
  email: string,
  password: string = TEST_PASSWORD,
): Promise<{ status: number; body: any }> {
  const init: RequestInit = {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(typeof target === "string" ? { "X-SolarSim-Client": TEST_CLIENT } : {}),
    },
    body: JSON.stringify({ email, password }),
  };
  const response =
    typeof target === "string"
      ? await fetch(`${target.replace(/\/+$/, "")}/api/auth/login`, init)
      : await target.request("/api/auth/login", init);
  return { status: response.status, body: await response.json() };
}

/**
 * What the suites used to get from public registration: a new organization with one ADMIN (`<name>@example.test`),
 * signed in. Returns the session user plus its token.
 */
export async function seedAdmin(
  pool: Pool,
  app: RequestTarget | string,
  name: string,
  options: { organizationName?: string; email?: string; password?: string } = {},
): Promise<any> {
  const organization = await seedOrganization(pool, { name: options.organizationName ?? `${name} — Organización` });
  const account = await createAccount(pool, {
    organizationId: organization.id,
    email: options.email ?? `${name}@example.test`,
    name,
    role: "ADMIN",
    password: options.password,
  });
  const session = await login(app, account.email, account.password);
  assert.equal(session.status, 200);
  return { ...session.body.user, token: session.body.token };
}

/** `fetch`-like call against an app or a running API, as `login` does. */
async function send(
  target: RequestTarget | string,
  method: string,
  path: string,
  token: string,
  body: unknown,
): Promise<{ status: number; body: any }> {
  const init: RequestInit = {
    method,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
      ...(typeof target === "string" ? { "X-SolarSim-Client": TEST_CLIENT } : {}),
    },
    body: JSON.stringify(body),
  };
  const response =
    typeof target === "string"
      ? await fetch(`${target.replace(/\/+$/, "")}${path}`, init)
      : await target.request(path, init);
  return { status: response.status, body: await response.json() };
}

/**
 * The account manager's path for a new teammate: an ADMIN creates the account (`POST /api/users`, the server picks a
 * temporary password), the person signs in with it and replaces it (`POST /api/auth/password`). Returns the session
 * user with the token issued by the password change, so the account is ready for the rest of a test.
 */
export async function provisionAccount(
  target: RequestTarget | string,
  adminToken: string,
  account: { name: string; email: string; role: string },
  password: string = TEST_PASSWORD,
): Promise<any> {
  const created = await send(target, "POST", "/api/users", adminToken, account);
  assert.equal(created.status, 200, JSON.stringify(created.body));
  const first = await login(target, account.email, created.body.temporaryPassword);
  assert.equal(first.status, 200, JSON.stringify(first.body));
  const changed = await send(target, "POST", "/api/auth/password", first.body.token, {
    currentPassword: created.body.temporaryPassword,
    newPassword: password,
  });
  assert.equal(changed.status, 200, JSON.stringify(changed.body));
  return { ...changed.body.user, token: changed.body.token };
}

/** `provisionAccount` for `<name>@example.test` in `role`, created by `owner` and signed in with `TEST_PASSWORD`. */
export const provisionRole = (target: RequestTarget | string, owner: { token: string }, role: string, name: string) =>
  provisionAccount(target, owner.token, { name, email: `${name}@example.test`, role });
