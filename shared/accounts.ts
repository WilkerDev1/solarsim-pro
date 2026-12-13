/**
 * Accounts of the single company (Solo Electsun): stable error codes the API returns and the clients read.
 * The API also sends a readable Spanish `error`; clients show it as is and branch only on `code`.
 */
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
  /** Sign-in (403) with the right password of a suspended account. */
  accountDisabled: 'account_disabled',
  /** Too many failed sign-ins (429, `Retry-After`). */
  rateLimited: 'rate_limited',
  /** 409: the email belongs to another account of the organization. */
  emailTaken: 'email_taken',
  /**
   * 409: the email belongs to an account of a retired organization (emails are unique in the whole database). Its
   * data stay, so the email is not reused: the server operator moves that account (`primaryOrganization --adopt-email`).
   */
  emailInRetiredOrganization: 'email_in_retired_organization',
} as const;

export type AccountErrorCode = (typeof ACCOUNT_ERROR_CODES)[keyof typeof ACCOUNT_ERROR_CODES];

/** Body of `POST /api/auth/register`, identical in the API and in the web edge. */
export const REGISTRATION_DISABLED_BODY = {
  error: 'El registro público está cerrado: pide tu cuenta al administrador.',
  code: ACCOUNT_ERROR_CODES.registrationDisabled,
} as const;
