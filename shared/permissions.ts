/**
 * Who may do what (TypeScript puro, sin dependencias de la API ni del cliente; ADR 0016).
 *
 * - **Módulos y niveles**: cada cuenta tiene, por módulo (`PERMISSION_MODULES`), un nivel `none | view | edit`. El rol da
 *   los valores de fábrica (`ROLE_MODULE_DEFAULTS`); un ADMIN puede fijar excepciones por cuenta (`ModuleOverrides`,
 *   dispersas). `effectivePermissions` combina rol, excepciones y alcance del token de agente; `can` responde sobre un
 *   sujeto; `authorizeProposal` decide una acción sobre una propuesta (bloqueo y papelera incluidos).
 * - **Dependencias**: Propuestas o Cotizaciones ≥ Ver exige Catálogo y Tarifas ≥ Ver (una propuesta o cotización no se
 *   entiende sin sus equipos y su tarifa). `validateModuleOverrides` rechaza lo que la rompe; `effectivePermissions`
 *   además recorta hacia abajo (red de seguridad), nunca hacia arriba.
 * - **Predicados heredados** (`isWriterRole`, `isAdminRole`, `isReaderRole`, `canWrite`, `canAdminister`): todo o nada
 *   por rol, con la misma conducta que antes para ADMIN, EDITOR, LECTOR y VIEWER. Quedan hasta que P7 migre sus llamadas.
 *
 * La API aplica este modelo desde la migración 019 (`server/src/http/access.ts`): cada ruta declara su módulo y nivel,
 * y los niveles de la cuenta se leen de la base de datos en cada petición.
 */

type Role = string | null | undefined;
type Account = { role?: Role } | null | undefined;

/** Roles of an account. VIEWER is a legacy client alias of LECTOR (`normalizeRole`), never stored. */
export type AccountRole = 'ADMIN' | 'EDITOR' | 'LECTOR' | 'CATALOGO';
/** Every role the permission model knows, in the order a form lists them. */
export const ACCOUNT_ROLE_NAMES: readonly AccountRole[] = Object.freeze(['ADMIN', 'EDITOR', 'LECTOR', 'CATALOGO'] as const);

export const PERMISSION_MODULES = Object.freeze(['proposals', 'quotations', 'clients', 'catalog', 'tariffs'] as const);
export type PermissionModule = (typeof PERMISSION_MODULES)[number];

export const ACCESS_LEVELS = Object.freeze(['none', 'view', 'edit'] as const);
export type AccessLevel = (typeof ACCESS_LEVELS)[number];

/** Level of every module: what a subject may do. */
export type ModulePermissions = Readonly<Record<PermissionModule, AccessLevel>>;
/** Per-account exceptions over the role's defaults, sparse (only what differs). Stored by the API. */
export type ModuleOverrides = Partial<Record<PermissionModule, AccessLevel>>;
/** Scope of an agent token (`ssm_…`): `read` turns every `edit` into `view`. */
export type AgentScope = 'read' | 'write';

/**
 * Who is asking. `null`/`undefined` is local mode (no account): the user owns everything. With `permissions` (as the
 * API sends them in the session) they are taken as sent; without them, the role's defaults plus `permissionOverrides`.
 */
export interface PermissionSubject {
  role?: Role;
  permissions?: Partial<Record<PermissionModule, unknown>> | null;
  permissionOverrides?: unknown;
  agentScope?: AgentScope | null;
}

const levels = (proposals: AccessLevel, quotations: AccessLevel, clients: AccessLevel, catalog: AccessLevel, tariffs: AccessLevel): ModulePermissions =>
  Object.freeze({ proposals, quotations, clients, catalog, tariffs });

const ALL_EDIT = levels('edit', 'edit', 'edit', 'edit', 'edit');
const ALL_NONE = levels('none', 'none', 'none', 'none', 'none');

/** Defaults of each role. ADMIN always has everything and ignores overrides. */
export const ROLE_MODULE_DEFAULTS: Readonly<Record<AccountRole, ModulePermissions>> = Object.freeze({
  ADMIN: ALL_EDIT,
  EDITOR: ALL_EDIT,
  LECTOR: levels('view', 'view', 'view', 'view', 'view'),
  CATALOGO: levels('none', 'none', 'none', 'edit', 'edit'),
});

/** Stable codes of a refused permission (API `code`, client branches on them; the message is shown as is). */
export const PERMISSION_ERROR_CODES = {
  /** The account (or its agent token) lacks the module level the action needs. */
  moduleForbidden: 'module_forbidden',
  /** The proposal is locked by an ADMIN and the action would change its locked content. */
  proposalLocked: 'proposal_locked',
  /** Only an ADMIN may do it (lock and unlock a proposal). */
  adminOnly: 'admin_only',
  /** The proposal is in the trash: only reading, taking it out or deleting it for good. */
  proposalTrashed: 'proposal_trashed',
} as const;
export type PermissionErrorCode = (typeof PERMISSION_ERROR_CODES)[keyof typeof PERMISSION_ERROR_CODES];

/** Names of the modules in the account manager and in messages. */
export const MODULE_LABELS: Readonly<Record<PermissionModule, string>> = Object.freeze({
  proposals: 'Propuestas',
  quotations: 'Cotizaciones',
  clients: 'Clientes y proveedores',
  catalog: 'Catálogo y proveedores',
  tariffs: 'Tarifas',
});

export const LEVEL_LABELS: Readonly<Record<AccessLevel, string>> = Object.freeze({ none: 'Sin acceso', view: 'Ver', edit: 'Editar' });

const RANK: Record<AccessLevel, number> = { none: 0, view: 1, edit: 2 };
const isLevel = (value: unknown): value is AccessLevel => typeof value === 'string' && (ACCESS_LEVELS as readonly string[]).includes(value);
const isModule = (value: string): value is PermissionModule => (PERMISSION_MODULES as readonly string[]).includes(value);
const isPlainObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
/** Modules that need others to be readable, and which. */
const DEPENDENT_MODULES: readonly PermissionModule[] = ['proposals', 'quotations'];
const REQUIRED_MODULES: readonly PermissionModule[] = ['catalog', 'tariffs'];

/** Server role name for display and forms (VIEWER → LECTOR). */
export function normalizeRole<R extends string | null | undefined>(role: R): R | 'LECTOR' { return role === 'VIEWER' ? 'LECTOR' : role; }

/** A known role (case and spaces ignored, VIEWER → LECTOR), or null. */
export function parsePermissionRole(value: unknown): AccountRole | null {
  if (typeof value !== 'string') return null;
  const role = normalizeRole(value.trim().toUpperCase());
  return (ACCOUNT_ROLE_NAMES as readonly string[]).includes(role) ? (role as AccountRole) : null;
}

/** First module whose level breaks the dependency rule, with the one it needs; null if it holds. */
function dependencyBreak(permissions: Record<PermissionModule, AccessLevel>): { module: PermissionModule; requires: PermissionModule } | null {
  for (const module of DEPENDENT_MODULES) {
    if (permissions[module] === 'none') continue;
    const requires = REQUIRED_MODULES.find((required) => permissions[required] === 'none');
    if (requires) return { module, requires };
  }
  return null;
}

/** Applies the agent scope and the dependency rule (down only) to a full set of levels. */
function finish(permissions: Record<PermissionModule, AccessLevel>, agentScope?: AgentScope | null): ModulePermissions {
  const result = { ...permissions };
  if (agentScope === 'read') for (const module of PERMISSION_MODULES) if (result[module] === 'edit') result[module] = 'view';
  if (dependencyBreak(result)) for (const module of DEPENDENT_MODULES) result[module] = 'none';
  return Object.freeze(result);
}

/**
 * Effective levels of an account: ADMIN → everything (overrides ignored); unknown role → nothing; otherwise the role's
 * defaults with the valid entries of `overrides` (invalid ones are ignored, never an error). An agent token with the
 * `read` scope turns `edit` into `view`. Finally the dependency rule is enforced downwards.
 */
export function effectivePermissions(input: { role: Role; overrides?: unknown; agentScope?: AgentScope | null }): ModulePermissions {
  const role = parsePermissionRole(input.role);
  if (!role) return ALL_NONE;
  const permissions: Record<PermissionModule, AccessLevel> = { ...ROLE_MODULE_DEFAULTS[role] };
  if (role !== 'ADMIN' && isPlainObject(input.overrides))
    for (const [module, level] of Object.entries(input.overrides)) if (isModule(module) && isLevel(level)) permissions[module] = level;
  return finish(permissions, input.agentScope);
}

export type ModuleOverridesResult = { ok: true; value: ModuleOverrides } | { ok: false; error: string };

/**
 * Validates the overrides an ADMIN sets on an account of `role`. Returns them sparse: entries equal to the role's
 * default are dropped. Rejects (Spanish `error`) an unknown role, a non-object, an unknown module or level, any
 * difference for an ADMIN (always full access) and a combination that breaks the dependency rule.
 */
export function validateModuleOverrides(role: unknown, value: unknown): ModuleOverridesResult {
  const parsed = parsePermissionRole(role);
  if (!parsed) return { ok: false, error: 'Rol desconocido.' };
  if (!isPlainObject(value)) return { ok: false, error: 'Los permisos por módulo deben ser un objeto.' };
  const defaults = ROLE_MODULE_DEFAULTS[parsed];
  const merged: Record<PermissionModule, AccessLevel> = { ...defaults };
  const sparse: ModuleOverrides = {};
  for (const [module, level] of Object.entries(value)) {
    if (!isModule(module)) return { ok: false, error: `Módulo desconocido: ${module.slice(0, 40)}.` };
    if (!isLevel(level)) return { ok: false, error: `Nivel inválido para ${MODULE_LABELS[module]}: usa Sin acceso, Ver o Editar.` };
    if (level === defaults[module]) continue;
    if (parsed === 'ADMIN') return { ok: false, error: 'El administrador siempre tiene acceso completo: no admite cambios por módulo.' };
    merged[module] = level;
    sparse[module] = level;
  }
  const broken = dependencyBreak(merged);
  if (broken)
    return {
      ok: false,
      error: `${MODULE_LABELS[broken.module]} necesita al menos «${LEVEL_LABELS.view}» en ${MODULE_LABELS[broken.requires]}.`,
    };
  return { ok: true, value: sparse };
}

/** Levels of a subject (see `PermissionSubject`). A `permissions` from the server is sanitized, never widened by the role. */
export function subjectPermissions(subject: PermissionSubject | null | undefined): ModulePermissions {
  if (!subject) return ALL_EDIT;
  if (isPlainObject(subject.permissions)) {
    const sent = subject.permissions;
    const permissions = Object.fromEntries(PERMISSION_MODULES.map((module) => [module, isLevel(sent[module]) ? sent[module] : 'none'])) as Record<PermissionModule, AccessLevel>;
    return finish(permissions, subject.agentScope);
  }
  return effectivePermissions({ role: subject.role, overrides: subject.permissionOverrides, agentScope: subject.agentScope });
}

/** May the subject reach `level` (default `view`) in `module`? `null` (local mode) may do everything. */
export function can(subject: PermissionSubject | null | undefined, module: PermissionModule, level: 'view' | 'edit' = 'view'): boolean {
  return RANK[subjectPermissions(subject)[module]] >= RANK[level];
}

/** Organization administrator (ADMIN), by role only; `null` (local mode) owns everything. */
export function isAdministrator(subject: PermissionSubject | null | undefined): boolean {
  return !subject || parsePermissionRole(subject.role) === 'ADMIN';
}

/**
 * Actions on one proposal:
 * - `view` (read it), `export` (PDF): Propuestas ≥ Ver.
 * - `edit` (equipment, prices, consumption, tariff, finance, texts, annexes, technical status), `commercial` (decision and
 *   reports), `organize` (folder, group), `duplicate`, `share` (publish a link), `trash`, `untrash`,
 *   `deletePermanently`, `restoreHistory`: Propuestas = Editar.
 * - `linkClient`: Propuestas = Editar and Clientes ≥ Ver.
 * - `createQuotation`: Cotizaciones = Editar and Propuestas ≥ Ver.
 * - `lock` (lock or unlock): ADMIN with Propuestas = Editar.
 */
export const PROPOSAL_ACTIONS = Object.freeze([
  'view', 'edit', 'commercial', 'linkClient', 'organize', 'duplicate', 'export', 'share', 'createQuotation',
  'trash', 'untrash', 'deletePermanently', 'restoreHistory', 'lock',
] as const);
export type ProposalAction = (typeof PROPOSAL_ACTIONS)[number];

type Requirement = readonly [PermissionModule, 'view' | 'edit'];
const EDIT: readonly Requirement[] = [['proposals', 'edit']];
const ACTION_REQUIREMENTS: Readonly<Record<ProposalAction, readonly Requirement[]>> = {
  view: [['proposals', 'view']],
  export: [['proposals', 'view']],
  edit: EDIT,
  commercial: EDIT,
  organize: EDIT,
  duplicate: EDIT,
  share: EDIT,
  trash: EDIT,
  untrash: EDIT,
  deletePermanently: EDIT,
  restoreHistory: EDIT,
  lock: EDIT,
  linkClient: [['proposals', 'edit'], ['clients', 'view']],
  createQuotation: [['quotations', 'edit'], ['proposals', 'view']],
};
/** What a lock reserves to an ADMIN: changing the locked content, sending it to or taking it out of the trash, deleting it. */
const LOCKED_ACTIONS: ReadonlySet<ProposalAction> = new Set(['edit', 'trash', 'untrash', 'deletePermanently', 'restoreHistory']);
/** What may still happen to a proposal in the trash. */
const TRASH_ACTIONS: ReadonlySet<ProposalAction> = new Set(['view', 'untrash', 'deletePermanently']);

export type PermissionDecision = { ok: true } | { ok: false; code: PermissionErrorCode; message: string };

/** What a refused change of a locked proposal says (client and API 409 `proposal_locked`). */
export const PROPOSAL_LOCKED_MESSAGE = 'La propuesta está bloqueada por un administrador: puedes registrar seguimiento comercial, exportar el PDF o crear una cotización.';

/**
 * May the subject do `action` on a proposal with this `lock` and trash state? Checks, in order: module levels
 * (`module_forbidden`), ADMIN-only lock (`admin_only`), trash (`proposal_trashed`) and lock (`proposal_locked`). `null`
 * (local mode) passes every module and lock check, but a trashed proposal stays read-only.
 */
export function authorizeProposal(
  subject: PermissionSubject | null | undefined,
  action: ProposalAction,
  state: { lock?: unknown; isDeleted?: boolean } = {},
): PermissionDecision {
  const permissions = subjectPermissions(subject);
  const missing = ACTION_REQUIREMENTS[action].find(([module, level]) => RANK[permissions[module]] < RANK[level]);
  if (missing)
    return {
      ok: false,
      code: PERMISSION_ERROR_CODES.moduleForbidden,
      message: `Tu cuenta no tiene acceso de «${LEVEL_LABELS[missing[1]]}» en ${MODULE_LABELS[missing[0]]}.`,
    };
  const admin = isAdministrator(subject);
  if (action === 'lock' && !admin)
    return { ok: false, code: PERMISSION_ERROR_CODES.adminOnly, message: 'Solo un administrador puede bloquear o desbloquear una propuesta.' };
  if (state.isDeleted === true && !TRASH_ACTIONS.has(action))
    return { ok: false, code: PERMISSION_ERROR_CODES.proposalTrashed, message: 'La propuesta está en la papelera: recupérala para trabajar con ella.' };
  if (state.lock && !admin && LOCKED_ACTIONS.has(action))
    return { ok: false, code: PERMISSION_ERROR_CODES.proposalLocked, message: PROPOSAL_LOCKED_MESSAGE };
  return { ok: true };
}

// ---------------------------------------------------------------------------------------------------------------------
// Legacy all-or-nothing predicates. Same behavior as before for ADMIN, EDITOR, LECTOR, VIEWER and unknown roles.
// CATALOGO is never a general writer here: it is not a writer nor an admin, and it reads as a reader (like LECTOR), so
// a legacy check that only blocks readers also blocks it. Migrate callers to `can`/`authorizeProposal`.
// ---------------------------------------------------------------------------------------------------------------------

/** May create and edit proposals, catalog entries and folders (ADMIN, EDITOR). @deprecated Use `can(subject, module, 'edit')`. */
export function isWriterRole(role: Role): boolean { return role === 'ADMIN' || role === 'EDITOR'; }

/** Manages the organization, its members and shared policies. @deprecated Use `isAdministrator`. */
export function isAdminRole(role: Role): boolean { return role === 'ADMIN'; }

/** Read-only member in the all-or-nothing model (LECTOR, VIEWER, and CATALOGO for proposals). @deprecated Use `can`. */
export function isReaderRole(role: Role): boolean { return role === 'LECTOR' || role === 'VIEWER' || role === 'CATALOGO'; }

/** Writer rights; without an account (local mode) the user owns everything. @deprecated Use `can(user, module, 'edit')`. */
export function canWrite(user: Account): boolean { return !user || isWriterRole(user.role); }

/** Admin rights; without an account (local mode) the user owns everything. @deprecated Use `isAdministrator`. */
export function canAdminister(user: Account): boolean { return !user || isAdminRole(user.role); }
