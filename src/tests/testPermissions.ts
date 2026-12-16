import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import {
  isAdminRole, isReaderRole, isWriterRole, canWrite, canAdminister, normalizeRole,
  ACCOUNT_ROLE_NAMES, PERMISSION_MODULES, ACCESS_LEVELS, PROPOSAL_ACTIONS, ROLE_MODULE_DEFAULTS, PERMISSION_ERROR_CODES, MODULE_LABELS, LEVEL_LABELS,
  effectivePermissions, validateModuleOverrides, can, authorizeProposal, subjectPermissions, parsePermissionRole,
  type AccessLevel, type ModulePermissions, type PermissionModule, type PermissionSubject, type ProposalAction,
} from '../../shared/permissions';
import { LOCK_EXEMPT_FIELDS, changesLockedContent, isProposalLock, type ProposalLock } from '../../shared/projectLock';
import { AGENT_TOOL_PERMISSIONS, agentToolAllowed, agentToolPermission } from '../../shared/agentTools/toolPermissions';
import { AGENT_TOOL_DEFINITIONS } from '../../shared/agentTools/definitions';
import { PROJECT_HISTORY_KINDS, historyContentEqual, projectHistoryChanges } from '../../shared/projectHistory';
import { ACCOUNT_ROLES, parseAccountRole } from '../../shared/accounts';
import { historyKindLabel } from '../features/projectHistory/describeHistory';
import { legacyPatch } from './legacyFixtures';
import { useSimulationStore as store } from '../store/useSimulationStore';

// 1. Role predicates. VIEWER is the legacy client alias of LECTOR.
assert.deepEqual(['ADMIN', 'EDITOR', 'LECTOR', 'VIEWER', undefined].map(isWriterRole), [true, true, false, false, false]);
assert.deepEqual(['ADMIN', 'EDITOR', 'LECTOR', 'VIEWER', undefined].map(isAdminRole), [true, false, false, false, false]);
assert.deepEqual(['ADMIN', 'EDITOR', 'LECTOR', 'VIEWER', undefined].map(isReaderRole), [false, false, true, true, false]);
assert.deepEqual(['ADMIN', 'EDITOR', 'LECTOR', 'VIEWER'].map(normalizeRole), ['ADMIN', 'EDITOR', 'LECTOR', 'LECTOR']);
// Without an account (local mode) the user owns everything.
assert.equal(canWrite(null), true);
assert.equal(canWrite({ role: 'LECTOR' }), false);
assert.equal(canWrite({ role: 'EDITOR' }), true);
assert.equal(canAdminister(undefined), true);
assert.equal(canAdminister({ role: 'EDITOR' }), false);
// CATALOGO (not accepted by any route yet) is never a general writer under the legacy predicates: it reads as LECTOR.
assert.equal(isWriterRole('CATALOGO'), false);
assert.equal(isAdminRole('CATALOGO'), false);
assert.equal(isReaderRole('CATALOGO'), true);
assert.equal(canWrite({ role: 'CATALOGO' }), false);
assert.equal(canAdminister({ role: 'CATALOGO' }), false);
assert.equal(normalizeRole('CATALOGO'), 'CATALOGO');
// P1 changes no route: the account manager still offers the three roles.
assert.deepEqual([...ACCOUNT_ROLES], ['ADMIN', 'EDITOR', 'LECTOR']);
assert.equal(parseAccountRole('CATALOGO'), null);

// 1b. Module permissions: defaults per role, overrides, agent scope, dependencies (shared/permissions.ts).
const L = (proposals: AccessLevel, quotations: AccessLevel, clients: AccessLevel, catalog: AccessLevel, tariffs: AccessLevel): ModulePermissions =>
  ({ proposals, quotations, clients, catalog, tariffs });
assert.deepEqual([...PERMISSION_MODULES], ['proposals', 'quotations', 'clients', 'catalog', 'tariffs']);
assert.deepEqual([...ACCESS_LEVELS], ['none', 'view', 'edit']);
assert.deepEqual([...ACCOUNT_ROLE_NAMES], ['ADMIN', 'EDITOR', 'LECTOR', 'CATALOGO']);
assert.deepEqual(ROLE_MODULE_DEFAULTS.ADMIN, L('edit', 'edit', 'edit', 'edit', 'edit'));
assert.deepEqual(ROLE_MODULE_DEFAULTS.EDITOR, L('edit', 'edit', 'edit', 'edit', 'edit'));
assert.deepEqual(ROLE_MODULE_DEFAULTS.LECTOR, L('view', 'view', 'view', 'view', 'view'));
assert.deepEqual(ROLE_MODULE_DEFAULTS.CATALOGO, L('none', 'none', 'none', 'edit', 'edit'));
assert.ok(Object.isFrozen(ROLE_MODULE_DEFAULTS.EDITOR), 'defaults are frozen');
assert.deepEqual(MODULE_LABELS, { proposals: 'Propuestas', quotations: 'Cotizaciones', clients: 'Clientes y proveedores', catalog: 'Catálogo y proveedores', tariffs: 'Tarifas' });
assert.deepEqual(LEVEL_LABELS, { none: 'Sin acceso', view: 'Ver', edit: 'Editar' });
assert.deepEqual(PERMISSION_ERROR_CODES, { moduleForbidden: 'module_forbidden', proposalLocked: 'proposal_locked', adminOnly: 'admin_only', proposalTrashed: 'proposal_trashed' });
assert.deepEqual(['ADMIN', 'EDITOR', 'LECTOR', 'VIEWER', 'CATALOGO', ' editor ', 'catalogo', 'OWNER', '', null, undefined, 7].map(parsePermissionRole),
  ['ADMIN', 'EDITOR', 'LECTOR', 'LECTOR', 'CATALOGO', 'EDITOR', 'CATALOGO', null, null, null, null, null]);

// Role × overrides table (expected effective permissions).
const table: [string, Partial<ModulePermissions> | undefined, ModulePermissions][] = [
  ['ADMIN', undefined, L('edit', 'edit', 'edit', 'edit', 'edit')],
  ['ADMIN', { proposals: 'none', catalog: 'view' }, L('edit', 'edit', 'edit', 'edit', 'edit')], // ADMIN ignores overrides
  ['EDITOR', undefined, L('edit', 'edit', 'edit', 'edit', 'edit')],
  ['EDITOR', { quotations: 'none', clients: 'view' }, L('edit', 'none', 'view', 'edit', 'edit')],
  ['EDITOR', { catalog: 'view', tariffs: 'view' }, L('edit', 'edit', 'edit', 'view', 'view')],
  ['LECTOR', undefined, L('view', 'view', 'view', 'view', 'view')],
  ['LECTOR', { proposals: 'edit' }, L('edit', 'view', 'view', 'view', 'view')],
  ['VIEWER', undefined, L('view', 'view', 'view', 'view', 'view')],
  ['CATALOGO', undefined, L('none', 'none', 'none', 'edit', 'edit')],
  ['CATALOGO', { clients: 'view', tariffs: 'view' }, L('none', 'none', 'view', 'edit', 'view')],
  ['CATALOGO', { proposals: 'view' }, L('view', 'none', 'none', 'edit', 'edit')],
  // Safety net: a stored combination that breaks the dependency rule is clamped down, never up.
  ['EDITOR', { catalog: 'none' }, L('none', 'none', 'edit', 'none', 'edit')],
  ['LECTOR', { tariffs: 'none' }, L('none', 'none', 'view', 'view', 'none')],
  ['CATALOGO', { quotations: 'edit', tariffs: 'none' }, L('none', 'none', 'none', 'edit', 'none')],
  // Unknown values are ignored; unknown roles see nothing.
  ['EDITOR', { proposals: 'owner' as AccessLevel, bogus: 'edit' } as Partial<ModulePermissions>, L('edit', 'edit', 'edit', 'edit', 'edit')],
  ['OWNER', { proposals: 'edit' }, L('none', 'none', 'none', 'none', 'none')],
  ['', undefined, L('none', 'none', 'none', 'none', 'none')],
];
for (const [role, overrides, expected] of table) {
  const actual = effectivePermissions({ role, overrides });
  assert.deepEqual(actual, expected, `${role} ${JSON.stringify(overrides)}`);
  assert.ok(Object.isFrozen(actual));
  for (const module of PERMISSION_MODULES) {
    assert.equal(can({ role, permissionOverrides: overrides }, module, 'view'), expected[module] !== 'none', `${role} ${module} view`);
    assert.equal(can({ role, permissionOverrides: overrides }, module, 'edit'), expected[module] === 'edit', `${role} ${module} edit`);
    assert.equal(can({ role, permissionOverrides: overrides }, module), expected[module] !== 'none', `${role} ${module} default level is view`);
  }
}
assert.deepEqual(effectivePermissions({ role: 'EDITOR', overrides: null }), ROLE_MODULE_DEFAULTS.EDITOR);
assert.deepEqual(effectivePermissions({ role: 'EDITOR', overrides: 'x' as never }), ROLE_MODULE_DEFAULTS.EDITOR);
// Agent tokens with the read scope see everything they could edit, read-only (ADMIN included); write inherits.
assert.deepEqual(effectivePermissions({ role: 'ADMIN', agentScope: 'read' }), L('view', 'view', 'view', 'view', 'view'));
assert.deepEqual(effectivePermissions({ role: 'EDITOR', overrides: { quotations: 'none' }, agentScope: 'read' }), L('view', 'none', 'view', 'view', 'view'));
assert.deepEqual(effectivePermissions({ role: 'CATALOGO', agentScope: 'read' }), L('none', 'none', 'none', 'view', 'view'));
assert.deepEqual(effectivePermissions({ role: 'EDITOR', overrides: { clients: 'view' }, agentScope: 'write' }), L('edit', 'edit', 'view', 'edit', 'edit'));
assert.equal(can({ role: 'ADMIN', agentScope: 'read' }, 'catalog', 'edit'), false);

// Local mode (no account) owns everything; a subject with `permissions` (from the server) is taken as sent.
for (const module of PERMISSION_MODULES) {
  assert.equal(can(null, module, 'edit'), true);
  assert.equal(can(undefined, module, 'edit'), true);
}
assert.deepEqual(subjectPermissions(null), L('edit', 'edit', 'edit', 'edit', 'edit'));
const fromServer: PermissionSubject = { role: 'EDITOR', permissions: L('view', 'none', 'none', 'view', 'view') };
assert.deepEqual(subjectPermissions(fromServer), L('view', 'none', 'none', 'view', 'view'));
assert.equal(can(fromServer, 'proposals', 'edit'), false);
assert.equal(can(fromServer, 'quotations'), false);
// A malformed `permissions` is sanitized (unknown level → none) and clamped; the role does not widen it.
assert.deepEqual(subjectPermissions({ role: 'ADMIN', permissions: { proposals: 'edit', quotations: 'root', catalog: 'none', tariffs: 'edit' } as never }),
  L('none', 'none', 'none', 'none', 'edit'));
assert.deepEqual(subjectPermissions({ role: 'EDITOR', permissions: L('edit', 'edit', 'edit', 'edit', 'edit'), agentScope: 'read' }), L('view', 'view', 'view', 'view', 'view'));

// validateModuleOverrides: sparse, defaults dropped, rejects unknown modules/levels, dependency breaks and ADMIN overrides.
assert.deepEqual(validateModuleOverrides('EDITOR', {}), { ok: true, value: {} });
assert.deepEqual(validateModuleOverrides('EDITOR', { quotations: 'none', proposals: 'edit' }), { ok: true, value: { quotations: 'none' } });
assert.deepEqual(validateModuleOverrides('LECTOR', { proposals: 'edit', clients: 'view' }), { ok: true, value: { proposals: 'edit' } });
assert.deepEqual(validateModuleOverrides('CATALOGO', { clients: 'view', catalog: 'edit' }), { ok: true, value: { clients: 'view' } });
assert.deepEqual(validateModuleOverrides('VIEWER', { quotations: 'edit' }), { ok: true, value: { quotations: 'edit' } });
assert.deepEqual(validateModuleOverrides('ADMIN', { proposals: 'edit' }), { ok: true, value: {} });
const rejected = (role: unknown, value: unknown) => {
  const result = validateModuleOverrides(role, value);
  assert.equal(result.ok, false, `${String(role)} ${JSON.stringify(value)} is rejected`);
  return result.ok ? '' : result.error;
};
assert.match(rejected('ADMIN', { proposals: 'view' }), /administrador/);
assert.match(rejected('OWNER', {}), /Rol/);
assert.match(rejected('EDITOR', null), /permisos/i);
assert.match(rejected('EDITOR', ['edit']), /permisos/i);
assert.match(rejected('EDITOR', { bogus: 'edit' }), /bogus/);
assert.match(rejected('EDITOR', { proposals: 'admin' }), /Propuestas/);
assert.match(rejected('EDITOR', { proposals: 1 }), /Propuestas/);
assert.match(rejected('EDITOR', { catalog: 'none' }), /Catálogo y proveedores/);
assert.match(rejected('LECTOR', { tariffs: 'none' }), /Tarifas/);
assert.match(rejected('CATALOGO', { quotations: 'view', tariffs: 'none' }), /Cotizaciones.*Tarifas/);
assert.deepEqual(validateModuleOverrides('CATALOGO', { quotations: 'view' }), { ok: true, value: { quotations: 'view' } });
assert.match(rejected('CATALOGO', { proposals: 'edit', catalog: 'none' }), /Propuestas/);
// Every accepted value round-trips: validated overrides give the same effective permissions as the raw ones.
for (const role of ['EDITOR', 'LECTOR', 'CATALOGO'])
  for (const level of ACCESS_LEVELS)
    for (const module of PERMISSION_MODULES) {
      const result = validateModuleOverrides(role, { [module]: level });
      if (result.ok) assert.deepEqual(effectivePermissions({ role, overrides: result.value }), effectivePermissions({ role, overrides: { [module]: level } }));
    }

// 1c. authorizeProposal: every action, with and without lock, in the trash, per subject.
const lock: ProposalLock = { lockedAt: '2026-12-16T10:00:00.000Z', lockedById: 'u-admin', lockedByName: 'Ana Admin' };
assert.ok(isProposalLock(lock));
assert.ok(!isProposalLock(null) && !isProposalLock({ lockedAt: 'x' }) && !isProposalLock({ lockedAt: '', lockedById: 'a', lockedByName: 'b' }));
assert.deepEqual([...PROPOSAL_ACTIONS], ['view', 'edit', 'commercial', 'linkClient', 'organize', 'duplicate', 'export', 'share', 'createQuotation', 'trash', 'untrash', 'deletePermanently', 'restoreHistory', 'lock']);
type Outcome = 'ok' | 'module_forbidden' | 'proposal_locked' | 'admin_only' | 'proposal_trashed';
const outcome = (subject: PermissionSubject | null, action: ProposalAction, state: { lock?: ProposalLock | null; isDeleted?: boolean } = {}): Outcome => {
  const decision = authorizeProposal(subject, action, state);
  if (decision.ok) return 'ok';
  assert.ok(decision.message.length > 10, 'every refusal carries a Spanish message');
  return decision.code;
};
const subjects: Record<string, PermissionSubject | null> = {
  local: null,
  admin: { role: 'ADMIN' },
  adminRead: { role: 'ADMIN', agentScope: 'read' },
  editor: { role: 'EDITOR' },
  editorNoQuotes: { role: 'EDITOR', permissionOverrides: { quotations: 'view' } },
  editorNoClients: { role: 'EDITOR', permissionOverrides: { clients: 'none' } },
  lector: { role: 'LECTOR' },
  lectorQuotes: { role: 'LECTOR', permissionOverrides: { quotations: 'edit' } },
  catalogo: { role: 'CATALOGO' },
};
// [action, free, locked, trashed] per subject; columns follow `subjects`.
const F = 'module_forbidden', K = 'proposal_locked', A = 'admin_only', T = 'proposal_trashed';
const expectations: Record<ProposalAction, Record<'free' | 'locked' | 'trashed', Outcome[]>> = {
  //                         local admin adminRead editor noQuotes noClients lector lectorQ catalogo
  view:              { free: ['ok', 'ok', 'ok', 'ok', 'ok', 'ok', 'ok', 'ok', F], locked: ['ok', 'ok', 'ok', 'ok', 'ok', 'ok', 'ok', 'ok', F], trashed: ['ok', 'ok', 'ok', 'ok', 'ok', 'ok', 'ok', 'ok', F] },
  edit:              { free: ['ok', 'ok', F, 'ok', 'ok', 'ok', F, F, F], locked: ['ok', 'ok', F, K, K, K, F, F, F], trashed: [T, T, F, T, T, T, F, F, F] },
  commercial:        { free: ['ok', 'ok', F, 'ok', 'ok', 'ok', F, F, F], locked: ['ok', 'ok', F, 'ok', 'ok', 'ok', F, F, F], trashed: [T, T, F, T, T, T, F, F, F] },
  linkClient:        { free: ['ok', 'ok', F, 'ok', 'ok', F, F, F, F], locked: ['ok', 'ok', F, 'ok', 'ok', F, F, F, F], trashed: [T, T, F, T, T, F, F, F, F] },
  organize:          { free: ['ok', 'ok', F, 'ok', 'ok', 'ok', F, F, F], locked: ['ok', 'ok', F, 'ok', 'ok', 'ok', F, F, F], trashed: [T, T, F, T, T, T, F, F, F] },
  duplicate:         { free: ['ok', 'ok', F, 'ok', 'ok', 'ok', F, F, F], locked: ['ok', 'ok', F, 'ok', 'ok', 'ok', F, F, F], trashed: [T, T, F, T, T, T, F, F, F] },
  export:            { free: ['ok', 'ok', 'ok', 'ok', 'ok', 'ok', 'ok', 'ok', F], locked: ['ok', 'ok', 'ok', 'ok', 'ok', 'ok', 'ok', 'ok', F], trashed: [T, T, T, T, T, T, T, T, F] },
  share:             { free: ['ok', 'ok', F, 'ok', 'ok', 'ok', F, F, F], locked: ['ok', 'ok', F, 'ok', 'ok', 'ok', F, F, F], trashed: [T, T, F, T, T, T, F, F, F] },
  createQuotation:   { free: ['ok', 'ok', F, 'ok', F, 'ok', F, 'ok', F], locked: ['ok', 'ok', F, 'ok', F, 'ok', F, 'ok', F], trashed: [T, T, F, T, F, T, F, T, F] },
  trash:             { free: ['ok', 'ok', F, 'ok', 'ok', 'ok', F, F, F], locked: ['ok', 'ok', F, K, K, K, F, F, F], trashed: [T, T, F, T, T, T, F, F, F] },
  untrash:           { free: ['ok', 'ok', F, 'ok', 'ok', 'ok', F, F, F], locked: ['ok', 'ok', F, K, K, K, F, F, F], trashed: ['ok', 'ok', F, 'ok', 'ok', 'ok', F, F, F] },
  deletePermanently: { free: ['ok', 'ok', F, 'ok', 'ok', 'ok', F, F, F], locked: ['ok', 'ok', F, K, K, K, F, F, F], trashed: ['ok', 'ok', F, 'ok', 'ok', 'ok', F, F, F] },
  restoreHistory:    { free: ['ok', 'ok', F, 'ok', 'ok', 'ok', F, F, F], locked: ['ok', 'ok', F, K, K, K, F, F, F], trashed: [T, T, F, T, T, T, F, F, F] },
  lock:              { free: ['ok', 'ok', F, A, A, A, F, F, F], locked: ['ok', 'ok', F, A, A, A, F, F, F], trashed: [T, T, F, A, A, A, F, F, F] },
};
const names = Object.keys(subjects);
for (const action of PROPOSAL_ACTIONS)
  for (const [state, input] of [['free', {}], ['locked', { lock }], ['trashed', { isDeleted: true }]] as const) {
    const actual = names.map((name) => outcome(subjects[name], action, input));
    assert.deepEqual(actual, expectations[action][state], `${action} (${state}): ${names.join(' ')}`);
  }
// A locked proposal in the trash: the editor cannot take it out, only an ADMIN.
assert.equal(outcome(subjects.editor, 'untrash', { lock, isDeleted: true }), K);
assert.equal(outcome(subjects.admin, 'untrash', { lock, isDeleted: true }), 'ok');
assert.equal(outcome(subjects.editor, 'deletePermanently', { lock, isDeleted: true }), K);
assert.equal(outcome(subjects.editor, 'edit', { lock: null }), 'ok');
assert.equal(outcome(subjects.editor, 'edit'), 'ok');
assert.match((authorizeProposal(subjects.editor, 'edit', { lock }) as { message: string }).message, /bloqueada por un administrador/);
// A subject with server permissions is ADMIN only by its role, never by its permissions.
assert.equal(outcome({ role: 'EDITOR', permissions: L('edit', 'edit', 'edit', 'edit', 'edit') }, 'lock'), A);
assert.equal(outcome({ role: 'ADMIN', permissions: L('view', 'view', 'view', 'view', 'view') }, 'lock'), F);

// 1d. Lock: exempt fields (commercial follow-up, client link, folder, group) vs protected content.
assert.deepEqual([...LOCK_EXEMPT_FIELDS], ['commercial', 'clientId', 'folderId', 'proposalLink']);
const proposal = {
  id: 'p-1', version: 4, updatedAt: '2026-12-01T00:00:00.000Z', lastModifiedAt: '2026-12-01T00:00:00.000Z', lastModifiedBy: 'Ana', syncStatus: 'synced',
  name: 'Residencial Pérez', status: 'Draft', isDeleted: false, client: { name: 'Juan Pérez' }, clientId: 'c-1', folderId: 'f-1',
  proposalLink: { parentId: 'p-0', color: 'blue' }, monthlyConsumption: [800, 820, 900], rates: { energyCostPerKWh: 0.2 },
  specs: { panels: [{ id: 'g1', catalogItemId: 'e1', brandModel: 'Jinko 580', count: 10, unitPriceUSD: 120 }], inverters: [], batteries: [] },
  financials: { discountRatePct: 10 }, customization: { companySlogan: 'Energía limpia' },
  commercial: { status: 'pending', note: '', reports: [] },
};
const exemptOnly = {
  ...proposal, version: 9, updatedAt: '2026-12-16T00:00:00.000Z', lastModifiedAt: '2026-12-16T00:00:00.000Z', lastModifiedBy: 'Luis', syncStatus: 'pending',
  pendingCanonicalAck: true, baseVersion: 8, organizationId: 'org', authorName: 'Luis', clientId: 'c-2', folderId: null,
  proposalLink: { parentId: 'p-9', color: 'red' }, commercial: { status: 'approved', note: 'Firmó', reports: [{ id: 'r1', note: 'Llamada', at: '2026-12-15' }] },
  lock,
};
assert.equal(changesLockedContent(proposal, proposal), false);
assert.equal(changesLockedContent(proposal, exemptOnly), false, 'stamps, sync metadata, lock and exempt fields do not count');
assert.equal(changesLockedContent(proposal, { ...proposal, lock: undefined }), false);
const { clientId: _c, folderId: _f, proposalLink: _l, commercial: _m, ...withoutExempt } = proposal;
assert.equal(changesLockedContent(proposal, withoutExempt), false, 'removing exempt fields does not count');
const protectedEdits: [string, Record<string, unknown>][] = [
  ['isDeleted', { isDeleted: true }],
  ['status', { status: 'Final' }],
  ['name', { name: 'Otro' }],
  ['client', { client: { name: 'Otro cliente' } }],
  ['consumption', { monthlyConsumption: [800, 820, 901] }],
  ['rates', { rates: { energyCostPerKWh: 0.3 } }],
  ['equipment', { specs: { ...proposal.specs, panels: [{ ...proposal.specs.panels[0], count: 11 }] } }],
  ['price', { specs: { ...proposal.specs, panels: [{ ...proposal.specs.panels[0], unitPriceUSD: 99 }] } }],
  ['finance', { financials: { discountRatePct: 8 } }],
  ['document', { customization: { companySlogan: 'Otro' } }],
  ['new field', { companyProfileId: 'co-2' }],
];
for (const [label, change] of protectedEdits) {
  assert.equal(changesLockedContent(proposal, { ...proposal, ...change }), true, `${label} is protected by the lock`);
  assert.equal(changesLockedContent(exemptOnly, { ...exemptOnly, ...change }), true, `${label} is protected along with exempt changes`);
}
assert.equal(changesLockedContent({ ...proposal, isDeleted: true }, proposal), true, 'leaving the trash counts');
assert.equal(changesLockedContent(undefined, proposal), true, 'a new document is content');
// The lock itself is technical for the change history too.
assert.ok(historyContentEqual(proposal, { ...proposal, lock }));
assert.equal(projectHistoryChanges(proposal, { ...proposal, lock }).total, 0);
assert.ok(PROJECT_HISTORY_KINDS.includes('locked') && PROJECT_HISTORY_KINDS.includes('unlocked'));
assert.equal(historyKindLabel('locked'), 'Propuesta bloqueada');
assert.equal(historyKindLabel('unlocked'), 'Propuesta desbloqueada');

// 1e. Every shared agent tool declares its module and level (shared/agentTools/toolPermissions.ts).
const toolNames = AGENT_TOOL_DEFINITIONS.map((tool) => tool.name).sort();
assert.deepEqual(Object.keys(AGENT_TOOL_PERMISSIONS).sort(), toolNames, 'one permission entry per shared tool, no extras');
for (const tool of AGENT_TOOL_DEFINITIONS) {
  const entry = agentToolPermission(tool.name);
  assert.ok(entry, tool.name);
  assert.ok(entry.module === null || PERMISSION_MODULES.includes(entry.module), `${tool.name} module`);
  assert.ok(entry.level === 'view' || entry.level === 'edit', `${tool.name} level`);
  if (tool.kind === 'read') assert.equal(entry.level, 'view', `${tool.name} is a read tool`);
  else assert.equal(entry.level, 'edit', `${tool.name} writes`);
  if (entry.proposalIntent) assert.ok(PROPOSAL_ACTIONS.includes(entry.proposalIntent), `${tool.name} intent`);
}
assert.equal(agentToolPermission('nope'), undefined);
assert.deepEqual(agentToolPermission('propose_project_update'), { module: 'proposals', level: 'edit', proposalIntent: 'edit' });
assert.deepEqual(agentToolPermission('set_commercial_status'), { module: 'proposals', level: 'edit', proposalIntent: 'commercial' });
assert.deepEqual(agentToolPermission('link_proposal_to_client'), { module: 'proposals', level: 'edit', proposalIntent: 'linkClient' });
assert.deepEqual(agentToolPermission('update_supplier_price'), { module: 'catalog', level: 'edit' });
assert.deepEqual(agentToolPermission('get_tariffs'), { module: 'tariffs', level: 'view' });
assert.deepEqual(agentToolPermission('create_client'), { module: 'clients', level: 'edit' });
const allowed = (subject: PermissionSubject | null) => toolNames.filter((name) => agentToolAllowed(subject, name));
assert.deepEqual(allowed(null), toolNames, 'local mode: every tool');
assert.deepEqual(allowed(subjects.editor), toolNames);
assert.deepEqual(allowed(subjects.catalogo), ['audit_catalog', 'get_agent_action_status', 'get_equipment', 'get_price_history', 'get_tariffs', 'list_supplier_offers', 'propose_equipment_update', 'search_equipment', 'update_supplier_price']);
assert.ok(allowed(subjects.lector).every((name) => agentToolPermission(name)?.level === 'view'));
assert.ok(!allowed(subjects.editorNoClients).includes('link_proposal_to_client') && allowed(subjects.editorNoClients).includes('propose_project_update'));
assert.equal(agentToolAllowed(subjects.editor, 'nope'), false, 'an unknown tool is never allowed');

// 2. The store, not only the UI, keeps trashed proposals read-only.
store.getState().createNewProject({ name: 'Papelera', province: 'Santiago', distributor: 'EDENORTE', tariffCode: 'BTS2' });
const id = store.getState().activeProjectId;
store.getState().moveToTrash(id);
store.setState({ activeProjectId: id });
const before = structuredClone(store.getState().projects.find((p) => p.id === id));
store.getState().updateSpecs(legacyPatch({ panelCount: 99 }));
store.getState().updateClient({ name: 'Cambiado' });
store.getState().updateRates({ energyCostPerKWh: 0.5 });
store.getState().updateFinancials({ discountRatePct: 3 });
store.getState().updateMonthlyConsumption(0, 9999);
store.getState().updateDocumentCustomization({ companySlogan: 'x' });
assert.deepEqual(store.getState().projects.find((p) => p.id === id), before, 'Edits to a trashed proposal are ignored');
store.getState().restoreProject(id);
store.setState({ activeProjectId: id });
store.getState().updateSpecs(legacyPatch({ panelCount: 12 }));
assert.equal(store.getState().projects.find((p) => p.id === id)?.specs.panels?.[0].count, 12, 'Restored proposals are editable again');

// 3. Role checks live in shared/permissions.ts, not scattered through the app, the API or the remote MCP.
const roots = ['src', 'shared', path.join('server', 'src'), path.join('mcp-remote', 'src')];
/**
 * Inline checks the API had before this guard covered it (count per file). The list may only shrink: new server or
 * MCP code (agent access, OAuth, remote tools) must use the shared predicates.
 */
const LEGACY_SERVER_CHECKS: Record<string, number> = {
  'server/src/membership.ts': 2,
  'server/src/modules/auth.ts': 1,
  'server/src/modules/companies.ts': 5,
  'server/src/modules/equipmentAssets.ts': 1,
  'server/src/modules/equipment.ts': 2,
  'server/src/modules/folders.ts': 2,
  'server/src/modules/organization.ts': 1,
  'server/src/modules/projects.ts': 5,
  'server/src/modules/tariffs.ts': 1,
  'server/src/modules/users.ts': 4,
};
const found = new Map<string, string[]>();
const walk = (dir: string) => {
  for (const name of readdirSync(dir)) {
    const file = path.join(dir, name);
    if (statSync(file).isDirectory()) { if (!file.startsWith(path.join('src', 'tests'))) walk(file); continue; }
    if (!/\.(ts|tsx)$/.test(name) || file === path.join('shared', 'permissions.ts')) continue;
    readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
      if (/\[\s*['"](ADMIN|EDITOR|VIEWER|LECTOR|CATALOGO)['"]\s*,\s*['"](ADMIN|EDITOR|VIEWER|LECTOR|CATALOGO)['"]\s*\]\.includes|role\s*[!=]==\s*['"](ADMIN|EDITOR|LECTOR|VIEWER|CATALOGO)['"]/.test(line))
        found.set(file, [...(found.get(file) ?? []), `${file}:${i + 1}`]);
    });
  }
};
roots.forEach(walk);
const offenders = [...found].flatMap(([file, lines]) => (lines.length > (LEGACY_SERVER_CHECKS[file.split(path.sep).join('/')] ?? 0) ? lines : []));
assert.deepEqual(offenders, [], `Use shared/permissions.ts instead of inline role checks:\n${offenders.join('\n')}`);
assert.ok(!found.has(path.join('server', 'src', 'modules', 'agentAccess', 'routes.ts')) && !found.has(path.join('mcp-remote', 'src', 'tools.ts')), 'agent access code has no inline role checks');
console.log('Permissions: role predicates, module permissions, proposal lock, agent tool map, trashed read-only store and centralized checks passed.');
