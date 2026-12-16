/**
 * Accounts of the single company (Solo Electsun): stable error codes the API returns and the clients read, the shapes
 * of the account manager (`/api/users`, `/api/me/profile`, `/api/auth/password`, `/api/bootstrap`) and the field rules
 * both sides apply. The API also sends a readable Spanish `error`; clients show it as is and branch only on `code`.
 */
import type { OrganizationAiKeysStatus } from './organizationAi.js';
import { normalizeRole, type AccountRole as PermissionRole, type ModuleOverrides, type ModulePermissions } from './permissions.js';

export const ACCOUNT_ERROR_CODES = {
  /** `POST /api/auth/register` (403): accounts are created only by an ADMIN. Same body as the web edge (Caddy). */
  registrationDisabled: 'registration_disabled',
  /** `POST /api/organizations` (410): there is only one organization. */
  organizationsRetired: 'organizations_retired',
  /** Invitation routes (410): accounts are created by an ADMIN instead. */
  invitationsRetired: 'invitations_retired',
  /** Sign-in (403) with the right password of an account whose organization is not the primary one. */
  organizationRetired: 'organization_retired',
  /** Auth routes (503) while no primary organization is marked: the server never guesses one. */
  serverNotConfigured: 'server_not_configured',
  /** Sign-in (401) with a wrong password or an unknown email. */
  invalidCredentials: 'invalid_credentials',
  /** Sign-in, `/api/auth/me` and `/api/auth/refresh` (403): the account is suspended. */
  accountDisabled: 'account_disabled',
  /** Too many failed sign-ins or password changes (429, `Retry-After`). */
  rateLimited: 'rate_limited',
  /** `/api/auth/me` and `/api/auth/refresh` (401): the password, a reset or a suspension invalidated this token. */
  credentialsChanged: 'credentials_changed',
  /**
   * `/api/auth/me` and `/api/auth/refresh` (401): the signature is valid but the token was issued more than
   * `REFRESH_WINDOW_DAYS` ago, so it can no longer be renewed: sign in again.
   */
  sessionExpired: 'session_expired',
  /**
   * 403 on every authenticated route except `PASSWORD_CHANGE_ALLOWED_PATHS` while the account has a temporary password
   * (also its agent tokens); the sign-in, `/api/auth/me` and `/api/auth/refresh` answer 200 with this `code` and the flag.
   */
  passwordChangeRequired: 'password_change_required',
  /** Account edits (409): `baseVersion` is not the stored version; the body carries `current`. */
  versionConflict: 'version_conflict',
  /** Account edits (409): the change would leave the organization without an active ADMIN. */
  lastAdmin: 'last_admin',
  /** `PATCH`/`DELETE /api/users/:id` (400): nobody suspends or removes their own account. */
  selfSuspendForbidden: 'self_suspend_forbidden',
  /** `POST /api/users/:id/reset-password` (400) on oneself: use `/api/auth/password`. */
  selfResetForbidden: 'self_reset_forbidden',
  /** 400: a 2.17.1 client (no `baseVersion`, or a password chosen by the ADMIN) manages accounts. */
  clientUpdateRequired: 'client_update_required',
  /** 409: the email belongs to another account of the organization. */
  emailTaken: 'email_taken',
  /**
   * 409: the email belongs to an account of a retired organization (emails are unique in the whole database). Its
   * data stay, so the email is not reused: the server operator moves that account (`primaryOrganization --adopt-email`).
   */
  emailInRetiredOrganization: 'email_in_retired_organization',
  /** 400: name, email, role, phone or job title out of the rules (`validateAccountFields`). */
  invalidAccountFields: 'invalid_account_fields',
  /** `POST /api/auth/password` (400): the body has no current password. */
  currentPasswordRequired: 'current_password_required',
  /** `POST /api/auth/password` (400): the current password is wrong (counts in the sign-in limiter). */
  wrongCurrentPassword: 'wrong_current_password',
  /** `POST /api/auth/password` (400): shorter than `PASSWORD_MIN_LENGTH`. */
  passwordTooShort: 'password_too_short',
  /** `POST /api/auth/password` (400): the new password is the current one. */
  passwordUnchanged: 'password_unchanged',
} as const;

/** Body of `POST /api/auth/register`, identical in the API and in the web edge. */
export const REGISTRATION_DISABLED_BODY = {
  error: 'El registro público está cerrado: pide tu cuenta al administrador.',
  code: ACCOUNT_ERROR_CODES.registrationDisabled,
} as const;

/** What a 2.17.1 client reads when it manages accounts against this API (400 `client_update_required`). */
export const CLIENT_UPDATE_REQUIRED_BODY = { error: 'Actualiza SolarSim para administrar cuentas.', code: ACCOUNT_ERROR_CODES.clientUpdateRequired } as const;

/** 403 of every route but `PASSWORD_CHANGE_ALLOWED_PATHS` while the account has a temporary password. */
export const PASSWORD_CHANGE_REQUIRED_BODY = {
  error: 'Debes cambiar la contraseña temporal antes de seguir usando SolarSim.',
  code: ACCOUNT_ERROR_CODES.passwordChangeRequired,
} as const;

/** Minimum length of a password chosen by its owner (`POST /api/auth/password`). */
export const PASSWORD_MIN_LENGTH = 8;
/** Longest password accepted (bcrypt reads 72 bytes; more only costs time). */
export const PASSWORD_MAX_LENGTH = 256;

/** Column limits of `users` (migrations 001 and 016). */
export const ACCOUNT_FIELD_LIMITS = { name: 255, email: 254, phone: 64, jobTitle: 255 } as const;

/** Routes an account with a temporary password may still call: everything else answers 403 `password_change_required`. */
export const PASSWORD_CHANGE_ALLOWED_PATHS = ['/api/auth/me', '/api/auth/refresh', '/api/auth/password'] as const;

/** `users.last_seen_at` is written at most this often (`/api/auth/me`, `/api/auth/refresh`, `/api/sync/pull`). */
export const LAST_SEEN_THROTTLE_MS = 5 * 60_000;

/**
 * Roles the account manager and the API accept today (`ACCOUNT_ROLES`). The permission model (`shared/permissions.ts`)
 * already knows CATALOGO; it joins this list, and this type becomes that one, when the API applies it (phase P2).
 */
export type AccountRole = Exclude<PermissionRole, 'CATALOGO'>;

/** The signed-in account, as the sign-in, `/api/auth/me`, `/api/auth/refresh` and `/api/auth/password` return it. */
export interface SessionUser {
  id: string;
  name: string;
  email: string;
  role: AccountRole;
  organizationId: string;
  organizationName?: string;
  authVersion?: number;
  /** Temporary password pending (`users.must_change_password`): only `PASSWORD_CHANGE_ALLOWED_PATHS` answer. */
  mustChangePassword: boolean;
  /**
   * Effective module levels (`effectivePermissions`), from the API that applies them (phase P2). Absent from an older
   * API: the client falls back to the role's defaults (`subjectPermissions`).
   */
  permissions?: ModulePermissions;
}

/** 200 of `POST /api/auth/login`, `GET /api/auth/me`, `POST /api/auth/refresh` and `POST /api/auth/password`. */
export interface SessionResponse {
  success: true;
  token: string;
  user: SessionUser;
  /** Present exactly when `user.mustChangePassword`: the client opens the password change before anything else. */
  code?: typeof ACCOUNT_ERROR_CODES.passwordChangeRequired;
}

/**
 * State of an account in «Cuentas del equipo», computed by the server (`accountStatus`):
 * - `suspended`: no access (suspended, or its access removed: `DELETE` is the same); it can be reactivated.
 * - `pending_first_access`: it never replaced the temporary password it was created with.
 * - `password_reset_pending`: it had its own password and an ADMIN reset it; the new temporary one is not replaced yet.
 * - `active`: everything else.
 */
export type TeamAccountStatus = 'active' | 'suspended' | 'pending_first_access' | 'password_reset_pending';

/**
 * A pending temporary password is the initial one while the account never had a password of its own
 * (`users.password_changed_at` is NULL). The reset keeps that column, and fills it with the creation date for an
 * account older than migration 016, which already had its own password.
 */
export function accountStatus(account: { isActive: boolean; mustChangePassword: boolean; passwordChangedAt: string | null; }): TeamAccountStatus {
  if (!account.isActive) return 'suspended';
  if (!account.mustChangePassword) return 'active';
  return account.passwordChangedAt === null ? 'pending_first_access' : 'password_reset_pending';
}

/** An entry of `GET /api/users` (ADMIN). The snake-case `is_active`/`created_at` stay for the 2.17.1 client. */
export interface TeamAccount {
  id: string;
  name: string;
  email: string;
  role: AccountRole;
  isActive: boolean;
  /** What the team table shows; the server computes it (`accountStatus`). */
  status: TeamAccountStatus;
  organizationId: string;
  createdAt: string;
  /** Always true since Solo Electsun: every account belongs to this organization only. */
  canEditIdentity: true;
  /** CAS base of `PATCH /api/users/:id`, `POST …/reset-password` and `DELETE`. */
  version: number;
  mustChangePassword: boolean;
  /**
   * When the person last chose their own password; NULL if never, or unknown (accounts older than migration 016, until
   * a reset fills in their creation date).
   */
  passwordChangedAt: string | null;
  lastLoginAt: string | null;
  lastSeenAt: string | null;
  phone: string | null;
  jobTitle: string | null;
  /** Effective module levels (phase P2; absent from an older API). */
  permissions?: ModulePermissions;
  /** The exceptions an ADMIN set over the role's defaults, sparse (phase P2; absent from an older API). */
  permissionOverrides?: ModuleOverrides;
}

/** `GET/PATCH /api/me/profile`: the signed-in account (not the company letterhead). */
export interface AccountProfile {
  id: string;
  name: string;
  email: string;
  role: AccountRole;
  /** CAS base of `PATCH /api/me/profile` (the same `users.version` the ADMIN edits). */
  version: number;
  phone: string | null;
  jobTitle: string | null;
  mustChangePassword: boolean;
  passwordChangedAt: string | null;
  lastLoginAt: string | null;
}

/** `GET /api/bootstrap`: everything a new installation downloads after its mandatory first sign-in. */
export interface BootstrapResponse {
  success: true;
  user: SessionUser;
  organization: { id: string; name: string };
  /** The signed-in account, as `GET /api/me/profile` returns its `profile`: «Mi cuenta» works offline from here. */
  account: AccountProfile;
  /** The shared letterhead: the `version` and `profile` of `GET /api/organization/profile`, with the same shape. */
  companyProfile: { version: number; profile: Record<string, unknown> };
  /** As `GET /api/organization/features` (keys for the client's version). */
  featurePolicy: { version: number; settings: Record<string, boolean> };
  /** As `GET /api/organization/ai-keys` (never a key). */
  aiKeys: { status: OrganizationAiKeysStatus };
  minClientVersion: string;
  apiVersion: string;
  /** ISO instant of the server clock. */
  serverTime: string;
}

export type AccountFields = { name?: string; email?: string; phone?: string | null; jobTitle?: string | null; };

export type AccountFieldsResult = { ok: true; value: AccountFields } | { ok: false; error: string };

const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Validates and normalizes the editable fields of an account. Absent fields stay absent; `phone`/`jobTitle` accept
 * `null` or an empty string to clear them. Name and email are trimmed (email in lower case); nothing else is invented.
 */
export function validateAccountFields(input: Record<string, unknown>): AccountFieldsResult {
  const value: AccountFields = {};
  if (input.name !== undefined) {
    const name = typeof input.name === 'string' ? input.name.trim() : '';
    if (!name || name.length > ACCOUNT_FIELD_LIMITS.name || CONTROL_CHARACTERS.test(name))
      return { ok: false, error: `El nombre es obligatorio (hasta ${ACCOUNT_FIELD_LIMITS.name} caracteres).` };
    value.name = name;
  }
  if (input.email !== undefined) {
    const email = typeof input.email === 'string' ? input.email.trim().toLowerCase() : '';
    if (!EMAIL.test(email) || email.length > ACCOUNT_FIELD_LIMITS.email) return { ok: false, error: 'Correo inválido.' };
    value.email = email;
  }
  for (const key of ['phone', 'jobTitle'] as const) {
    const raw = input[key];
    if (raw === undefined) continue;
    if (raw === null) {
      value[key] = null;
      continue;
    }
    if (typeof raw !== 'string') return { ok: false, error: key === 'phone' ? 'Teléfono inválido.' : 'Cargo inválido.' };
    const text = raw.trim();
    if (text.length > ACCOUNT_FIELD_LIMITS[key] || CONTROL_CHARACTERS.test(text))
      return {
        ok: false,
        error: key === 'phone' ? `Teléfono inválido (hasta ${ACCOUNT_FIELD_LIMITS.phone} caracteres).` : `Cargo inválido (hasta ${ACCOUNT_FIELD_LIMITS.jobTitle} caracteres).`,
      };
    value[key] = text || null;
  }
  return { ok: true, value };
}

/** Roles of the account manager, in the order a form lists them. */
export const ACCOUNT_ROLES: readonly AccountRole[] = ['ADMIN', 'EDITOR', 'LECTOR'];

/** Role accepted by the account manager (`VIEWER` is the legacy alias of LECTOR, `normalizeRole`). */
export function parseAccountRole(value: unknown): AccountRole | null {
  const role = normalizeRole(typeof value === 'string' ? value.trim().toUpperCase() : '');
  return (ACCOUNT_ROLES as readonly string[]).includes(role) ? (role as AccountRole) : null;
}
