// Suite consolidada «Organization». Cada sección es una suite original (su nombre) con todas sus comprobaciones; el kit
// restaura store, fetch y localStorage entre secciones.
import { isolateStore, section, suite } from './support/testKitB';
import './support/cssStub';
import './support/assetStub';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ACCOUNT_ERROR_CODES as CODES, type TeamAccount } from '../../shared/accounts';
import type { AiProvider } from '../../shared/organizationAi';
import { confirmQueue } from '../components/common/confirmAction';
import { IntegrationsSection } from '../components/settings/sections/IntegrationsSection';
import { OrganizationAiKeyPanel } from '../components/settings/sections/OrganizationAiKeyPanel';
import { VoiceNotesSettings } from '../components/settings/sections/VoiceNotesSettings';
import { resolveSettingsSection, settingsSections } from '../components/settings/settingsNavigation';
import { DEFAULT_DOCUMENT_CUSTOMIZATION } from '../constants/defaultDocumentCustomization';
import { DEFAULT_EQUIPMENT_CATALOG } from '../data/defaultEquipmentCatalog';
import { BENCHMARK_PROJECT } from '../engine/referenceCase';
import { createAccount, removeAccess, resetAccountPassword, updateAccount, updateOwnProfile } from '../features/accounts/accountOperations';
import { changeOwnPassword } from '../features/accounts/ownPassword';
import { accountActions, accountStatusLabel, accountDraft, createListOrder, draftChanges, filterAccounts, lastAccessText, mergeAccounts, passwordProblem, rebaseDraft, teamSummary, validateAccountDraft } from '../features/accounts/teamAccounts';
import { aiKeyScope } from '../features/ai/aiAccess';
import { restrictionText } from '../features/session/cloudAccess';
import { CompanyService } from '../services/companyService';
import { ELECTSUN_COMPANY_PROFILE } from '../services/electsunCompanyProfile';
import { DEFAULT_ANTHROPIC_MODELS, DEFAULT_POPULAR_MODELS } from '../services/llm/models';
import { SyncService } from '../services/syncService';
import { TeamAccountsService } from '../services/teamAccountsService';
import { normalizeCompanyProfiles } from '../store/persistence/companyProfiles';
import { serializeSimulationStore } from '../store/persistence/serializeSimulationStore';
import { initializeWorkspaces } from '../store/sync/organizationWorkspace';
import type { SimulationStore } from '../store/types';
import { EMPTY_UNDO_HISTORY } from '../store/undo/projectUndoJournal';
import { useSimulationStore as store, useSimulationStore } from '../store/useSimulationStore';
import { DEFAULT_LOCAL_COMPANY, type SyncSettings, type UserProfile } from '../types';
import { companyDocumentSnapshot } from '../utils/companyDocumentSnapshot';
import { companyDocumentCustomization } from '../utils/companyDocumentTemplate';
import { documentCompany } from '../utils/documentTextContext';
import { fakeWindow, mountTree } from './support/mountedTree';
import { CATALOGO_ROLE, createSyntheticTeam } from './support/syntheticTeamServer';

const done = suite('Organization');
isolateStore(useSimulationStore);

await section('OrganizationCompanyProfile', async () => {
  async function run() {
    const originalFetch = globalThis.fetch;
    const originalProfile = CompanyService.profile;
    const originalSave = CompanyService.saveProfile;
    globalThis.fetch = async () => { throw new Error('Real network forbidden'); };
    const settings = (org: string, role: 'ADMIN' | 'EDITOR' = 'ADMIN') => ({ ...store.getState().syncSettings, serverUrl: 'https://company-profile.invalid', authToken: 'synthetic-only', autoSyncEnabled: false, currentUser: { id: 'qa-user', name: 'QA', email: 'qa@example.test', role, organizationId: org } });
    try {
      store.getState().setSyncSettings(settings('org-a'));
      CompanyService.profile = async () => ({ success: true, organizationId: 'org-a', version: 1, profile: { name: 'Shared A', logoBase64: 'qa-logo', phone: 'QA-contact' } });
      assert.equal((await store.getState().syncOrganizationCompanyProfile()).success, true);
      const shared = store.getState().getActiveCompany();
      assert.equal(shared.name, 'Shared A');
      assert.equal(shared.organizationId, 'org-a');
      assert.equal(shared.organizationProfileVersion, 1);
      store.getState().createNewProject({ name: 'Snapshot client' });
      const project = store.getState().getActiveProject();
      // Sin nombre comercial en el servidor, el de la marca de fábrica (src/features/brand/electsunBrand.ts); la razón social es la del servidor.
      assert.equal(project.customization?.companyName, 'ELECTSUN SRL');
      assert.equal(project.customization?.companyPhone, 'QA-contact');
      let saves = 0;
      CompanyService.saveProfile = async (_server, _token, profile, version) => {
        saves++;
        assert.equal(version, 1);
        return { success: true, organizationId: 'org-a', version: 2, profile };
      };
      assert.equal((await store.getState().saveOrganizationCompanyProfile({ name: 'New A' }, 1)).success, true);
      assert.equal(store.getState().getActiveCompany().name, 'New A');
      assert.equal(store.getState().getActiveProject().customization?.companyName, 'ELECTSUN SRL', 'editar el perfil no reescribe la propuesta');
      assert.notEqual(store.getState().getActiveCompany().phone, 'QA-contact', 'el perfil confirmado ya no envía ese teléfono');
      assert.equal(store.getState().getActiveProject().customization?.companyPhone, 'QA-contact', 'la propuesta conserva el que copió');
      store.getState().setSyncSettings(settings('org-a', 'EDITOR'));
      assert.equal((await store.getState().saveOrganizationCompanyProfile({ name: 'Denied' }, 2)).success, false);
      assert.equal(saves, 1);
      let resolve!: (value: any) => void;
      CompanyService.profile = () => new Promise(r => { resolve = r; });
      const pending = store.getState().syncOrganizationCompanyProfile();
      store.getState().setSyncSettings(settings('org-b'));
      resolve({ success: true, organizationId: 'org-a', version: 99, profile: { name: 'Late response' } });
      assert.equal((await pending).success, false);
      assert.ok(!store.getState().companies.some(c => c.organizationId === 'org-a'));
      CompanyService.profile = async () => ({ success: true, organizationId: 'org-a', version: 1, profile: { name: 'Wrong tenant' } });
      assert.equal((await store.getState().syncOrganizationCompanyProfile()).success, false);
      assert.ok(!store.getState().companies.some(c => c.name === 'Wrong tenant'));
      assert.equal(ELECTSUN_COMPANY_PROFILE.rncOrId, '');
      assert.equal(DEFAULT_DOCUMENT_CUSTOMIZATION.companyRnc, '');
      assert.equal(companyDocumentCustomization({ ...shared, rncOrId: '' }, DEFAULT_DOCUMENT_CUSTOMIZATION, { [shared.id]: { ...DEFAULT_DOCUMENT_CUSTOMIZATION, companyRnc: '1-31-12345-6' } }).companyRnc, '', 'Historical factory template cannot reintroduce sample RNC');
      assert.equal(companyDocumentCustomization({ ...shared, ...ELECTSUN_COMPANY_PROFILE }, DEFAULT_DOCUMENT_CUSTOMIZATION, {}).companyRnc, '', 'Empty legal ID cannot fall back to example data');
      assert.equal(companyDocumentSnapshot({ ...shared, ...ELECTSUN_COMPANY_PROFILE }).companySlogan, 'El sol a tu favor');
      assert.equal(companyDocumentSnapshot({ ...shared, ...ELECTSUN_COMPANY_PROFILE }).watermarkLogoBase64, ELECTSUN_COMPANY_PROFILE.watermarkLogoBase64);
    } finally {
      globalThis.fetch = originalFetch;
      CompanyService.profile = originalProfile;
      CompanyService.saveProfile = originalSave;
    }
  }
  await run();
});

// Espacios por organización: aislamiento al cambiar de organización (proyectos, membretes, diarios de deshacer), datos
// sin conexión que vuelven, membrete congelado en el documento, migración conservadora de datos ajenos, perfiles sin
// datos de ejemplo y una respuesta de tarifas de otra organización que llega tarde y se descarta. Todo sintético.
await section('OrganizationWorkspaces', async () => {
  const settings = (organizationId: string) => ({
    serverUrl: 'https://isolated-workspace.invalid', authToken: 'synthetic-only', autoSyncEnabled: false,
    currentUser: { id: 'reviewer', name: 'Review', email: 'qa@example.test', role: 'ADMIN' as const, organizationId },
  });
  globalThis.fetch = async () => { throw new Error('Real network forbidden'); };
  const api = store.getState();
  const state = () => store.getState();
  api.setSyncSettings(settings('company-a'));
  // Membrete propio de una versión anterior: el documento lo congela aunque luego se edite.
  const companyId = 'a-brand';
  const brand = { ...DEFAULT_LOCAL_COMPANY, id: companyId, name: 'Empresa A', rncOrId: 'QA-A', isDefault: true };
  store.setState((s) => ({ companies: [...s.companies.map((c) => ({ ...c, isDefault: false })), brand], activeCompanyId: companyId }));
  api.createNewProject({ name: 'Cliente aislado A' });
  const document = state().getActiveProject();
  assert.equal(document.customization?.companyName, 'Empresa A');
  assert.equal(document.companyProfileId, companyId);
  store.setState((s) => ({ companies: s.companies.map((c) => (c.id === companyId ? { ...c, name: 'Empresa A editada' } : c)) }));
  assert.equal(state().getActiveProject().customization?.companyName, 'Empresa A');
  assert.ok(state().companies.some((c) => c.id === companyId));
  const aSnapshot = serializeSimulationStore(state());
  api.setSyncSettings(settings('company-b'));
  assert.equal(state().projects.length, 0);
  assert.ok(!state().companies.some((c) => c.name.startsWith('Empresa A')));
  assert.equal(state().projectDeletionQueue.length, 0);
  assert.deepEqual(state().undoHistory, EMPTY_UNDO_HISTORY, 'cambiar de organización vacía todos los diarios de deshacer');
  api.createNewProject({ name: 'Cliente B' });
  const bId = state().activeProjectId;
  api.setSyncSettings(settings('company-a'));
  assert.ok(state().projects.some((p) => p.id === document.id));
  assert.ok(!state().projects.some((p) => p.id === bId));
  assert.equal(state().projects[0].syncStatus, 'pending');
  assert.deepEqual(state().equipmentChanges, aSnapshot.equipmentChanges);
  api.logoutUser();
  assert.ok(!state().projects.some((p) => p.organizationId));
  api.setSyncSettings(settings('company-b'));
  assert.equal(state().activeProjectId, bId);
  // Migración de datos sin espacios: lo ajeno (proyecto, carpeta, colas, cambios, conflictos) va a su archivo.
  const foreignScope = 'https://foreign.invalid|foreign', ownerScope = 'https://foreign.invalid|org-electsun-default';
  const foreignProject = { ...BENCHMARK_PROJECT, id: 'legacy-foreign', organizationId: 'foreign', syncServerUrl: 'https://foreign.invalid', folderId: 'foreign-folder' };
  const reference = { ...DEFAULT_EQUIPMENT_CATALOG[0], organizationId: 'org-electsun-default', syncServerUrl: 'https://foreign.invalid', supplierPrices: [{ id: 'private-price', supplierId: 'private', priceUSD: 42 }] } as any;
  const migrated: SimulationStore = {
    ...state(), workspaceScope: '', organizationWorkspaces: {},
    syncSettings: { ...state().syncSettings, authToken: null, currentUser: null },
    projects: [{ ...BENCHMARK_PROJECT, id: 'legacy-local', organizationId: undefined }, foreignProject],
    folders: [{ id: 'foreign-folder', name: 'Carpeta privada', createdAt: '2026-01-01' }],
    projectDeletionQueue: [{ scope: foreignScope, id: 'legacy-foreign', baseVersion: 1, project: foreignProject }],
    equipmentDeletionQueue: [{ scope: foreignScope, id: 'queue-only', baseVersion: 1 }],
    equipmentChanges: { 'change-only': { scope: foreignScope, baseVersion: 0, revision: 'qa-change' }, [reference.id]: { scope: ownerScope, baseVersion: 1, revision: 'pending-owner' } },
    deletedEquipmentIds: ['queue-only'],
    equipmentCatalog: [reference],
    equipmentConflicts: { 'conflict-only': { reason: 'qa', serverItem: { ...reference, id: 'conflict-only', organizationId: 'foreign' } } },
  };
  initializeWorkspaces(migrated);
  assert.equal(migrated.organizationWorkspaces[ownerScope].equipmentCatalog.find((e) => e.id === reference.id)?.supplierPrices?.length, 1);
  const foreignArchive = migrated.organizationWorkspaces[foreignScope];
  assert.ok(foreignArchive.equipmentConflicts['conflict-only']);
  assert.ok(!migrated.equipmentConflicts['conflict-only']);
  assert.deepEqual([migrated.projectDeletionQueue.length, migrated.folders.length, migrated.equipmentDeletionQueue.length], [0, 0, 0]);
  assert.equal(foreignArchive.projectDeletionQueue.length, 1);
  assert.equal(foreignArchive.folders[0].id, 'foreign-folder');
  assert.equal(foreignArchive.equipmentDeletionQueue[0].id, 'queue-only');
  assert.ok(foreignArchive.equipmentChanges['change-only']);
  assert.ok(foreignArchive.deletedEquipmentIds?.includes('queue-only'));
  assert.deepEqual(migrated.projects.map((p) => p.id), ['legacy-local']);
  assert.ok(Object.values(migrated.organizationWorkspaces).some((w) => w.projects.some((p) => p.id === 'legacy-foreign')));
  // El perfil de fábrica antiguo pierde RNC y teléfono de ejemplo, no el correo real.
  const cleaned = normalizeCompanyProfiles([{ ...DEFAULT_LOCAL_COMPANY, dataVersion: undefined, rncOrId: '1-31-12345-6', phone: '809-555-0100', email: 'real@example.test' }], true)[0];
  assert.deepEqual([cleaned.rncOrId, cleaned.phone, cleaned.email], ['', '', 'real@example.test']);
  // Respuesta de tarifas que llega después de cambiar de organización: se descarta.
  const before = state().tariffMatrix;
  const fetchTariffMatrix = SyncService.fetchTariffMatrix;
  let resolve!: (value: any) => void;
  SyncService.fetchTariffMatrix = () => new Promise((done) => { resolve = done; });
  try {
    const pending = api.fetchTariffsFromServer();
    api.setSyncSettings(settings('company-a'));
    resolve({ success: true, matrix: { ...before, notes: 'FOREIGN-RESPONSE' } });
    assert.equal((await pending).success, false);
    assert.notEqual(state().tariffMatrix.notes, 'FOREIGN-RESPONSE');
  } finally {
    SyncService.fetchTariffMatrix = fetchTariffMatrix;
  }
});

/**
 * «Cuentas del equipo» y «Mi cuenta»: transporte, reglas puras y operaciones contra el gestor de cuentas sintético
 * (contrato de `shared/accounts.ts`). Nada sale a la red. Ver docs/COMPANY_CENTER.md.
 */
await section('TeamAccounts', async () => {
  const SERVER = 'https://cuentas.invalid';
  const ORG = 'org-cuentas';
  const team = createSyntheticTeam(ORG, [
    { id: 'u-rafael', name: 'Rafael Almonte', email: 'rafael@example.invalid', role: 'ADMIN', password: 'clave-rafael', phone: '809-555-0142', jobTitle: 'Gerente general' },
    { id: 'u-luis', name: 'Luis Ángel Batista', email: 'luis@example.invalid', role: 'EDITOR', password: 'clave-luis-1' },
    { id: 'u-junior', name: 'Junior Castillo', email: 'junior@example.invalid', role: 'LECTOR', isActive: false },
  ]);
  let token = team.issue('u-rafael');
  /** Respuesta fija para el siguiente caso raro; `drop`: el servidor aplica el cambio y la respuesta se pierde. */
  let intercept: ((path: string, method: string) => Response | 'drop' | 'offline' | null) | null = null;
  const sent: { method: string; path: string; body: any }[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    assert.equal(url.origin, SERVER, 'solo la API sintética');
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    sent.push({ method, path: url.pathname + url.search, body });
    const forced = intercept?.(url.pathname, method);
    if (forced === 'offline') throw new TypeError('Failed to fetch');
    if (forced instanceof Response) return forced;
    const result = team.handle({ method, path: url.pathname, query: url.searchParams, body, token: new Headers(init?.headers).get('Authorization')?.slice(7) });
    if (forced === 'drop') throw new TypeError('Failed to fetch');
    if (!result) return Response.json({ success: true });
    return Response.json(result.body, { status: result.status, headers: result.headers });
  }) as typeof fetch;
  const ctx = () => ({ serverUrl: SERVER, token });
  const signIn = (id: string) => {
    token = team.issue(id);
    const { name, email, role } = team.accounts.get(id)!;
    store.getState().setSyncSettings({ serverUrl: SERVER, authToken: token, autoSyncEnabled: false, currentUser: { id, name, email, role, organizationId: ORG, organizationName: 'Electsun S.R.L.' } });
  };
  const account = (id: string): TeamAccount => team.view(id);
  async function run() {
    // ── 1. Lo que enseña la lista ────────────────────────────────────────────────────────────────────────────────────────
    const listed = await TeamAccountsService.list(SERVER, token);
    assert.ok(listed.ok && listed.accounts.length === 3);
    const accounts = listed.ok ? listed.accounts : [];
    assert.equal(teamSummary(accounts), '3 cuentas · 2 con acceso · 1 suspendida');
    assert.equal(teamSummary(accounts.slice(0, 1)), '1 cuenta · 1 con acceso');
    assert.deepEqual((['active', 'pending_first_access', 'password_reset_pending', 'suspended'] as const).map(accountStatusLabel), ['Activa', 'Pendiente de primer acceso', 'Restablecimiento pendiente', 'Suspendida']);
    assert.deepEqual(filterAccounts(accounts, { query: 'angel BAT', role: '', status: '' }).map((a) => a.id), ['u-luis'], 'sin distinguir acentos ni mayúsculas');
    assert.deepEqual(filterAccounts(accounts, { query: 'junior@', role: '', status: '' }).map((a) => a.id), ['u-junior']);
    assert.deepEqual(filterAccounts(accounts, { query: '', role: 'EDITOR', status: 'active' }).map((a) => a.id), ['u-luis']);
    assert.deepEqual(filterAccounts(accounts, { query: '', role: 'ADMIN', status: 'suspended' }), []);
    const now = new Date(2026, 11, 11, 15, 0);
    const at = (...parts: [number, number, number, number, number]) => new Date(...parts).toISOString();
    const seen = (lastLoginAt: string | null, lastSeenAt: string | null = null, status: TeamAccount['status'] = 'active') => lastAccessText({ ...account('u-luis'), status, lastLoginAt, lastSeenAt, createdAt: at(2026, 11, 11, 10, 2), passwordChangedAt: at(2026, 10, 1, 8, 0) }, now);
    assert.equal(seen(at(2026, 11, 11, 9, 14)), 'Hoy, 9:14');
    assert.equal(seen(at(2026, 11, 10, 17, 42)), 'Ayer, 17:42');
    assert.equal(seen(at(2026, 11, 8, 11, 5)), '8 dic 2026, 11:05');
    assert.equal(seen(at(2026, 10, 14, 11, 5)), '14 nov 2026');
    assert.equal(seen(at(2026, 10, 14, 11, 5), at(2026, 11, 11, 8, 0)), 'Hoy, 8:00', 'una sesión que sigue abierta también es acceso');
    assert.equal(seen(null, null, 'pending_first_access'), 'Creada hoy, 10:02');
    assert.equal(seen(null), 'Sin registro', 'cuentas anteriores a la migración 016');
    assert.equal(seen(null, null, 'password_reset_pending'), 'Sin registro', 'la fecha sintética de la contraseña nunca se enseña como un dato');
    // ── 2. Acciones por estado: nadie se gestiona a sí mismo en la lista ─────────────────────────────────────────────────
    assert.deepEqual(accountActions(account('u-rafael'), 'u-rafael'), []);
    assert.deepEqual(accountActions(account('u-luis'), 'u-rafael'), ['edit', 'reset', 'role', 'suspend', 'remove']);
    assert.deepEqual(accountActions(account('u-junior'), 'u-rafael'), ['edit', 'role', 'reactivate']);
    // ── 3. Crear: la temporal llega una vez y no queda en el store ni en el disco ────────────────────────────────────────
    signIn('u-rafael');
    const blank = { name: '', email: 'sin-arroba', phone: '', jobTitle: '', role: 'EDITOR' as const };
    assert.deepEqual(validateAccountDraft(blank), { name: 'El nombre es obligatorio (hasta 255 caracteres).', email: 'Correo inválido.' });
    const logged: unknown[] = [];
    const consoles = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) => { const original = console[level]; console[level] = (...args: unknown[]) => { logged.push(args); }; return () => { console[level] = original; }; });
    const values = { name: ' Carolina Ventura ', email: 'Carolina@Example.invalid', phone: '', jobTitle: 'Asesora comercial', role: 'EDITOR' as const };
    const created = await createAccount(ctx(), values);
    consoles.forEach((restore) => restore());
    assert.ok(created.status === 'temporary');
    if (created.status !== 'temporary') return;
    assert.equal(created.temporaryPassword, team.issued[0]);
    assert.equal(created.account.status, 'pending_first_access');
    assert.deepEqual([created.account.name, created.account.email, created.account.jobTitle], ['Carolina Ventura', 'carolina@example.invalid', 'Asesora comercial']);
    assert.ok(!('password' in sent.at(-1)!.body), 'el ADMIN nunca elige la contraseña');
    assert.ok(!JSON.stringify(logged).includes(created.temporaryPassword), 'ni en la consola');
    const persisted = JSON.stringify(serializeSimulationStore(store.getState()));
    assert.ok(!persisted.includes(created.temporaryPassword) && !JSON.stringify(store.getState()).includes(created.temporaryPassword), 'ni en el store ni en lo persistido');
    const again = await TeamAccountsService.list(SERVER, token);
    assert.ok(!JSON.stringify(again).includes(created.temporaryPassword), 'la lista no la devuelve');
    // ── 4. Correos que no se pueden usar: error en su campo, con el texto de la API ──────────────────────────────────────
    const taken = await createAccount(ctx(), { ...values, email: 'luis@example.invalid' });
    assert.ok(taken.status === 'error' && taken.field === 'email' && taken.message === 'Ese correo ya pertenece a otra cuenta del equipo.');
    team.retiredEmails.add('retirada@example.invalid');
    const retired = await createAccount(ctx(), { ...values, email: 'retirada@example.invalid' });
    assert.ok(retired.status === 'error' && retired.field === 'email' && /traslade a Electsun/.test(retired.message));
    // La respuesta se pierde y hay una cuenta con ese correo: puede ser la recién creada o una que ya estaba. Se enseña cuál es y
    // se pide comprobarla, sin afirmar que esta operación la creó.
    intercept = (path, method) => (path === '/api/users' && method === 'POST' ? 'drop' : null);
    const lost = await createAccount(ctx(), { ...values, email: 'perdida@example.invalid' });
    assert.ok(lost.status === 'error' && lost.accounts?.some((a) => a.email === 'perdida@example.invalid'));
    assert.match(lost.message, /^No se pudo confirmar si la cuenta se creó\./);
    assert.ok(lost.message.includes('Carolina Ventura · perdida@example.invalid · Editor · Pendiente de primer acceso'), lost.message);
    // Otra persona con el correo de una cuenta pendiente: la API respondió 409 y esa respuesta se perdió. No se creó nada.
    const total = team.accounts.size;
    const impostor = await createAccount(ctx(), { ...values, name: 'OTRA PERSONA', role: 'ADMIN', email: 'carolina@example.invalid' });
    assert.equal(team.accounts.size, total);
    assert.ok(impostor.status === 'error' && !('applied' in impostor), 'que la cuenta exista no confirma esta operación');
    assert.ok(!/se creó, pero/.test(impostor.message) && !impostor.message.includes('OTRA PERSONA'), impostor.message);
    assert.ok(impostor.message.includes('Carolina Ventura · carolina@example.invalid · Editor · Pendiente de primer acceso'), impostor.message);
    assert.ok(impostor.message.indexOf('Comprueba') < impostor.message.indexOf('«Restablecer contraseña»'), 'primero se comprueba quién es');
    // Una cuenta que ya funciona nunca recibe la sugerencia de restablecerla.
    const working = await createAccount(ctx(), { ...values, name: 'OTRA PERSONA', email: 'luis@example.invalid' });
    assert.ok(working.status === 'error' && working.message.includes('Luis Ángel Batista · luis@example.invalid · Editor · Activa') && !/Restablecer/.test(working.message), JSON.stringify(working));
    intercept = () => 'offline';
    const offline = await createAccount(ctx(), { ...values, email: 'otra@example.invalid' });
    assert.ok(offline.status === 'error' && /^No hay conexión con el servidor/.test(offline.message));
    intercept = () => Response.json({ error: 'Demasiadas solicitudes.' }, { status: 429 });
    const limited = await createAccount(ctx(), { ...values, email: 'otra@example.invalid' });
    assert.ok(limited.status === 'error' && limited.message === 'Demasiadas solicitudes.');
    // Una API anterior al gestor de cuentas no devuelve `version`: se dice, en vez de enseñar filas que no se pueden editar.
    intercept = () => Response.json({ success: true, users: [{ id: 'u', name: 'Antigua', email: 'a@b.c', role: 'EDITOR' }] });
    const legacy = await TeamAccountsService.list(SERVER, token);
    assert.ok(!legacy.ok && /todavía no admite/.test(legacy.error));
    intercept = null;
    // ── 5. Restablecer ───────────────────────────────────────────────────────────────────────────────────────────────────
    const reset = await resetAccountPassword(ctx(), account('u-luis'));
    assert.ok(reset.status === 'temporary' && reset.temporaryPassword === team.issued.at(-1) && reset.account.status === 'password_reset_pending');
    const first = await resetAccountPassword(ctx(), account(created.account.id));
    assert.ok(first.status === 'temporary' && first.account.status === 'pending_first_access', 'quien nunca entró sigue pendiente del primer acceso');
    const stale = account('u-luis');
    team.touch('u-luis');
    const issued = team.issued.length;
    const conflictReset = await resetAccountPassword(ctx(), stale);
    assert.ok(conflictReset.status === 'conflict' && conflictReset.account.version === stale.version + 1 && team.issued.length === issued, 'con otra versión no se genera nada');
    intercept = (path) => (path.endsWith('/reset-password') ? 'drop' : null);
    const lostReset = await resetAccountPassword(ctx(), account('u-luis'));
    assert.ok(lostReset.status === 'error' && /^No se pudo confirmar si la contraseña de Luis Ángel Batista se restableció\./.test(lostReset.message), 'se dice la duda');
    // La cuenta ya tenía una temporal y otra edición sube su versión: aquí no se restableció nada.
    const pendingReset = account('u-luis');
    const passwordBefore = team.accounts.get('u-luis')!.password;
    team.touch('u-luis', { jobTitle: 'Supervisor' });
    const unclear = await resetAccountPassword(ctx(), pendingReset);
    assert.equal(team.accounts.get('u-luis')!.password, passwordBefore);
    assert.ok(unclear.status === 'error' && !('applied' in unclear) && /^No se pudo confirmar/.test(unclear.message), JSON.stringify(unclear));
    assert.ok(unclear.message.includes('Luis Ángel Batista · luis@example.invalid · Editor · Restablecimiento pendiente'), unclear.message);
    intercept = null;
    // ── 6. Rol, suspender, reactivar y quitar acceso ─────────────────────────────────────────────────────────────────────
    const promoted = await updateAccount(ctx(), account('u-luis'), { role: 'ADMIN' });
    assert.ok(promoted.status === 'done' && promoted.account.role === 'ADMIN');
    const suspended = await updateAccount(ctx(), account('u-luis'), { isActive: false });
    assert.ok(suspended.status === 'done' && suspended.account.status === 'suspended');
    const back = await updateAccount(ctx(), account('u-luis'), { isActive: true, role: 'EDITOR' });
    assert.ok(back.status === 'done' && back.account.status === 'password_reset_pending');
    const removed = await removeAccess(ctx(), account('u-luis'));
    assert.ok(removed.status === 'done' && removed.account.status === 'suspended', 'quitar acceso es suspender: la cuenta sigue en la lista');
    assert.match(sent.at(-1)!.path, /\/api\/users\/u-luis\?baseVersion=\d+$/);
    assert.ok((await updateAccount(ctx(), account('u-luis'), { isActive: true })).status === 'done', 'y puede reactivarse');
    // El servidor conserva un administrador activo; se enseña su mensaje.
    const last = await updateAccount(ctx(), account('u-rafael'), { role: 'EDITOR' });
    assert.ok(last.status === 'error' && last.code === CODES.lastAdmin && last.message === 'La organización debe conservar un administrador activo');
    const self = await updateAccount(ctx(), account('u-rafael'), { isActive: false });
    assert.ok(self.status === 'error' && self.code === CODES.selfSuspendForbidden);
    const gone = await updateAccount(ctx(), { ...account('u-luis'), id: 'u-nadie' }, { role: 'ADMIN' });
    assert.ok(gone.status === 'error' && gone.accounts?.length === team.accounts.size, 'una cuenta que ya no está recarga la lista');
    // ── 7. Editar datos: solo lo modificado; el conflicto conserva lo escrito ────────────────────────────────────────────
    const base = account('u-luis');
    const draft = { ...accountDraft(base), name: 'Luis Batista', phone: '809-555-0103' };
    assert.deepEqual(draftChanges(base, draft), { name: 'Luis Batista', phone: '809-555-0103' });
    assert.deepEqual(draftChanges(base, { ...accountDraft(base), phone: '  ' }), {}, 'vacío y ausente son lo mismo');
    assert.deepEqual(draftChanges({ ...base, jobTitle: 'Técnico' }, { ...accountDraft(base), jobTitle: '' }), { jobTitle: null });
    team.touch('u-luis', { phone: '809-000-0000', jobTitle: 'Ingeniero' });
    const conflict = await updateAccount(ctx(), base, draftChanges(base, draft));
    assert.ok(conflict.status === 'conflict');
    if (conflict.status !== 'conflict') return;
    const rebased = rebaseDraft(base, conflict.account, draft);
    assert.deepEqual(rebased.draft, { name: 'Luis Batista', email: base.email, phone: '809-555-0103', jobTitle: 'Ingeniero' });
    assert.deepEqual(rebased.overlapping, ['phone'], 'se nombra lo que ambos cambiaron');
    const saved = await updateAccount(ctx(), conflict.account, draftChanges(conflict.account, rebased.draft));
    assert.ok(saved.status === 'done' && saved.account.phone === '809-555-0103' && saved.account.jobTitle === 'Ingeniero');
    // La respuesta se perdió pero el servidor guardó: cuenta como guardado.
    intercept = (_, method) => (method === 'PATCH' ? 'drop' : null);
    assert.equal((await updateAccount(ctx(), account('u-luis'), { jobTitle: 'Técnico' })).status, 'done');
    intercept = null;
    // Una lista que salió antes no pisa una fila más nueva.
    assert.equal(mergeAccounts([account('u-luis')], [{ ...account('u-luis'), version: 1, name: 'Vieja' }])[0].name, 'Luis Batista');
    // Respuestas fuera de orden: solo vale la última consulta, y la pedida antes de un cambio propio se repite.
    const order = createListOrder();
    const [older, newer] = [order.begin(), order.begin()];
    assert.deepEqual([order.check(newer), order.check(older)], ['ok', 'superseded']);
    const before = order.begin();
    order.changed();
    assert.equal(order.check(before), 'repeat', 'la lista que salió antes de crear una cuenta no la trae');
    assert.equal(order.check(order.begin()), 'ok');
    // ── 8. Mi perfil: teléfono y cargo con CAS ───────────────────────────────────────────────────────────────────────────
    // Con la temporal pendiente la API solo deja cambiarla: ni siquiera se lee la ficha.
    signIn('u-luis');
    const pending = await TeamAccountsService.profile(SERVER, token);
    assert.ok(!pending.ok && pending.code === CODES.passwordChangeRequired);
    team.touch('u-luis', { password: 'clave-luis-1', mustChangePassword: false });
    signIn('u-luis');
    const profile = await TeamAccountsService.profile(SERVER, token);
    assert.ok(profile.ok && profile.profile.jobTitle === 'Técnico');
    if (!profile.ok) return;
    const mine = await updateOwnProfile(ctx(), profile.profile, { phone: '829-555-0001' });
    assert.ok(mine.status === 'done' && mine.account.phone === '829-555-0001');
    assert.deepEqual(sent.at(-1)!.body, { baseVersion: profile.profile.version, phone: '829-555-0001' });
    const mineStale = await updateOwnProfile(ctx(), profile.profile, { phone: '829-555-0002' });
    assert.ok(mineStale.status === 'conflict' && mineStale.account.phone === '829-555-0001');
    // ── 9. Mi contraseña: token nuevo, misma sesión ──────────────────────────────────────────────────────────────────────
    assert.deepEqual(passwordProblem({ current: '', next: 'x', repeat: '' }), { field: 'current', message: 'Escribe tu contraseña actual.' });
    assert.equal(passwordProblem({ current: 'a', next: 'corta', repeat: 'corta' })?.field, 'next');
    assert.equal(passwordProblem({ current: 'clave-luis-1', next: 'clave-luis-1', repeat: 'clave-luis-1' })?.field, 'next');
    assert.equal(passwordProblem({ current: 'a', next: 'clave-nueva-1', repeat: 'clave-nueva-2' })?.field, 'repeat');
    assert.equal(passwordProblem({ current: 'a', next: 'clave-nueva-1', repeat: 'clave-nueva-1' }), null);
    const wrong = await changeOwnPassword('equivocada', 'clave-nueva-1');
    assert.ok(!wrong.success && wrong.field === 'current' && wrong.message === 'La contraseña actual no es correcta.');
    team.passwordLimited = true;
    const tooMany = await changeOwnPassword('clave-luis-1', 'clave-nueva-1');
    assert.ok(!tooMany.success && !tooMany.field && /^Demasiados intentos\. Espera unos minutos/.test(tooMany.message));
    team.passwordLimited = false;
    // La respuesta se pierde: pudo cambiar, y se dice cómo salir de dudas.
    intercept = () => 'offline';
    const unsure = await changeOwnPassword('clave-luis-1', 'clave-nueva-1');
    assert.ok(!unsure.success && /^No hay conexión con el servidor/.test(unsure.message) && /prueba a iniciar sesión con la nueva/.test(unsure.message));
    intercept = () => Response.json({ error: 'Error interno' }, { status: 500 });
    const broken = await changeOwnPassword('clave-luis-1', 'clave-nueva-1');
    assert.ok(!broken.success && /^Error interno .*prueba a iniciar sesión con la nueva/.test(broken.message));
    intercept = null;
    const session = store.getState();
    const oldToken = token;
    const changed = await changeOwnPassword('clave-luis-1', 'clave-nueva-1');
    assert.ok(changed.success);
    token = store.getState().syncSettings.authToken!;
    assert.notEqual(token, oldToken, 'el token devuelto sustituye al anterior');
    assert.deepEqual([team.sessionOf(oldToken), team.sessionOf(token)?.id], [null, 'u-luis'], 'que ya no vale');
    assert.equal(store.getState().sessionGeneration, session.sessionGeneration, 'es la misma sesión');
    assert.equal(store.getState().workspaceScope, session.workspaceScope);
    assert.ok(!JSON.stringify(serializeSimulationStore(store.getState())).includes('clave-nueva-1'));
    assert.ok((await TeamAccountsService.profile(SERVER, store.getState().syncSettings.authToken!)).ok);
    // ── 10. Sesión expirada durante una acción ───────────────────────────────────────────────────────────────────────────
    signIn('u-luis');
    team.expire('u-luis');
    const expiredPassword = await changeOwnPassword('clave-nueva-1', 'clave-nueva-2');
    assert.ok(!expiredPassword.success && expiredPassword.message === restrictionText('reauth_required', 'cambiar tu contraseña').message);
    signIn('u-rafael');
    team.expire('u-rafael');
    const expired = await updateAccount(ctx(), account('u-luis'), { role: 'LECTOR' });
    assert.ok(expired.status === 'error' && expired.message === restrictionText('reauth_required', 'cambiar las cuentas').message && expired.session);
    assert.equal(account('u-luis').role, 'EDITOR');
    // ── 11. Perder el rol: el 403 se distingue para volver a comprobar los permisos, también al releer la lista ──────────────
    signIn('u-rafael');
    team.touch('u-rafael', { role: 'LECTOR' });
    for (const denied of [
      await updateAccount(ctx(), account('u-luis'), { isActive: false }), await removeAccess(ctx(), account('u-luis')),
      await resetAccountPassword(ctx(), account('u-luis')), await createAccount(ctx(), { ...values, email: 'nueva@example.invalid' }),
    ]) assert.ok(denied.status === 'error' && denied.forbidden, JSON.stringify(denied));
    intercept = (_, method) => (method === 'PATCH' ? 'offline' : null);
    const reread = await updateAccount(ctx(), account('u-luis'), { isActive: false });
    assert.ok(reread.status === 'error' && reread.forbidden, 'la relectura de la lista también lo dice');
    intercept = () => 'offline';
    const cut = await updateAccount(ctx(), account('u-luis'), { isActive: false });
    assert.ok(cut.status === 'error' && !cut.forbidden);
    intercept = null;
  }
  await run();
});

// «Cuentas del equipo» y «Mi cuenta» dibujadas: qué ve cada rol, solo lectura, la contraseña temporal y sin multiempresa.
await section('TeamAccountsPage', async () => {
  const ORG = 'org-cuentas';
  const team = createSyntheticTeam(ORG, [
    { id: 'u-rafael', name: 'Rafael Almonte', email: 'rafael@example.invalid', role: 'ADMIN', password: 'clave-rafael', phone: '809-555-0142', jobTitle: 'Gerente general' },
    { id: 'u-luis', name: 'Luis Batista', email: 'luis@example.invalid', role: 'EDITOR' },
  ]);
  const path = (file: string) => new URL(file, import.meta.url);
  const read = (file: string) => readFileSync(path(file), 'utf8');
  const buttons = (html: string) => [...html.matchAll(/<button\b([^>]*)>(.*?)<\/button>/gs)].map(([, attributes, content]) => ({
    label: /aria-label="([^"]*)"/.exec(attributes)?.[1] ?? content.replace(/<[^>]*>/g, ''), disabled: /\sdisabled=""/.test(attributes),
  }));
  const button = (html: string, label: string) => { const found = buttons(html).find((item) => item.label === label); assert.ok(found, `falta «${label}» en: ${buttons(html).map((item) => item.label).join(' | ')}`); return found; };
  async function run() {
    fakeWindow();
    const { AccountsPage } = await import('../components/companies/accounts/AccountsPage');
    const { MyAccountCard } = await import('../components/companies/accounts/MyAccountCard');
    const { TemporaryPasswordDialog } = await import('../components/companies/accounts/TemporaryPasswordDialog');
    const { AccountActionsMenu } = await import('../components/companies/accounts/AccountActionsMenu');
    const page = () => { Object.assign(store.getInitialState(), store.getState()); return renderToStaticMarkup(createElement(AccountsPage, { registerLeaveGuard: () => undefined })); };
    const signIn = (id: string, authToken: string | null = 'token-sintetico') => {
      const { name, email, role } = team.accounts.get(id)!;
      store.getState().setSyncSettings({ serverUrl: 'https://cuentas.invalid', authToken, autoSyncEnabled: false, currentUser: { id, name, email, role, organizationId: ORG, organizationName: 'Electsun S.R.L.' } });
    };
    // ── 1. ADMIN: su cuenta arriba y el equipo debajo ────────────────────────────────────────────────────────────────────
    signIn('u-rafael');
    const admin = page();
    assert.match(admin, /<h1[^>]*>Cuentas del equipo<\/h1>/);
    assert.ok(admin.indexOf('Mi cuenta</h2>') < admin.indexOf('Equipo</h2>'), '«Mi cuenta» va antes que «Equipo»');
    for (const text of ['rafael@example.invalid · Administrador', 'Buscar por nombre o correo', 'Todos los roles', 'Todos los estados', 'Pendiente de primer acceso', 'Restablecimiento pendiente']) assert.ok(admin.includes(text), text);
    for (const label of ['Cambiar contraseña', 'Cerrar sesión']) assert.equal(button(admin, label).disabled, false, label);
    assert.equal(button(admin, 'Crear cuenta').disabled, true, 'no se crea sobre una lista que aún no cargó');
    // ── 2. Los demás: solo su cuenta ─────────────────────────────────────────────────────────────────────────────────────
    for (const role of ['EDITOR', 'LECTOR'] as const) {
      team.touch('u-luis', { role });
      signIn('u-luis');
      const html = page();
      assert.match(html, /<h1[^>]*>Mi cuenta<\/h1>/);
      assert.ok(!/Crear cuenta|Equipo|Todos los roles/.test(html), `${role}: sin gestión del equipo`);
      assert.ok(html.includes(`luis@example.invalid · ${role === 'EDITOR' ? 'Editor' : 'Lector'}`));
    }
    // ── 3. Sesión expirada y sin sesión: se lee, no se edita ─────────────────────────────────────────────────────────────
    signIn('u-rafael', null);
    const expired = page();
    assert.ok(expired.includes('Sesión expirada') && expired.includes('solo lectura'));
    for (const label of ['Crear cuenta', 'Editar datos', 'Cambiar contraseña']) assert.equal(button(expired, label).disabled, true, label);
    assert.equal(button(expired, 'Iniciar sesión').disabled, false);
    assert.equal(button(expired, 'Cerrar sesión').disabled, false, 'salir no necesita conexión');
    store.getState().setSyncSettings({ authToken: null, currentUser: null });
    assert.ok(page().includes('Sin sesión iniciada.'));
    // ── 4. Mi cuenta con la ficha del servidor ───────────────────────────────────────────────────────────────────────────
    const rafael = team.view('u-rafael');
    const card = (profile: typeof rafael | null) => renderToStaticMarkup(createElement(MyAccountCard, {
      identity: { name: 'Rafael Almonte', email: 'rafael@example.invalid', role: 'ADMIN', phone: profile?.phone ?? '', jobTitle: profile?.jobTitle ?? '' }, known: !!profile, locked: false, onEdit: () => undefined, onPassword: () => undefined, onSignOut: () => undefined,
    }));
    for (const text of ['Gerente general', '809-555-0142']) assert.ok(card(rafael).includes(text), text);
    assert.ok(card({ ...rafael, phone: null }).includes('Sin indicar'));
    assert.ok(card(null).includes('Sin cargar') && button(card(null), 'Editar datos').disabled, 'sin la versión del servidor no hay CAS');
    // Sin sesión utilizable ni lista, la ficha conocida de esta cuenta (nunca la de otra).
    signIn('u-luis');
    team.touch('u-luis', { phone: '829-555-0177', jobTitle: 'Asesor comercial' });
    store.getState().applyAccountProfile(team.profile('u-luis'));
    store.getState().setSyncSettings({ authToken: null });
    const offline = page();
    for (const text of ['829-555-0177', 'Asesor comercial', 'solo lectura']) assert.ok(offline.includes(text), `sin conexión: ${text}`);
    store.setState({ knownAccount: team.profile('u-rafael') });
    assert.ok(!page().includes('Gerente general') && page().includes('Sin cargar'), 'la ficha de otra cuenta no se enseña');
    // ── 5. La contraseña temporal: avisa de que no vuelve a verse y solo se copia al pulsar ──────────────────────────────
    const secret = 'Temporal-Sintetica-42';
    const dialog = (created: boolean, account = team.view('u-luis')) => renderToStaticMarkup(createElement(TemporaryPasswordDialog, { account, password: secret, created, onClose: () => undefined, returnFocus: () => null }));
    assert.ok(dialog(true).includes('Cuenta creada') && dialog(false).includes('Contraseña restablecida'));
    assert.equal(dialog(true).split(secret).length, 2, 'aparece una sola vez');
    assert.ok(dialog(true).includes('Se muestra solo esta vez.'));
    button(dialog(true), 'Copiar');
    // «Listo» cierra como × y Escape: sin copiarla, pregunta.
    let closed = 0;
    const open = await mountTree(TemporaryPasswordDialog, { account: team.view('u-luis'), password: secret, created: true, onClose: () => { closed++; }, returnFocus: () => null });
    const done = () => open.fire(() => open.find((node) => !!node.props.footer, 'diálogo').props.footer.props.onClick());
    await done();
    assert.deepEqual([closed, confirmQueue.current()?.title], [0, 'Cerrar sin copiar']);
    await open.fire(() => confirmQueue.resolve(false));
    assert.equal(closed, 0);
    await done();
    await open.fire(() => confirmQueue.resolve(true));
    assert.equal(closed, 1);
    await open.unmount();
    const source = read('../components/companies/accounts/TemporaryPasswordDialog.tsx');
    assert.equal(source.split('clipboard').length, 2, 'un solo acceso al portapapeles');
    assert.match(source, /onClick=\{\(\) => void copy\(\)\}/);
    for (const file of ['AccountsPage', 'AccountFormDialogs', 'TemporaryPasswordDialog']) assert.ok(!/console\.|localStorage|sessionStorage|setState\(\{/.test(read(`../components/companies/accounts/${file}.tsx`)), `${file}: ni consola, ni disco, ni store`);
    // ── 6. Menú de una fila ──────────────────────────────────────────────────────────────────────────────────────────────
    const menu = renderToStaticMarkup(createElement(AccountActionsMenu, { account: team.view('u-luis'), actions: ['edit', 'reset', 'role', 'suspend', 'remove'], anchor: null as never, onSelect: () => undefined, onClose: () => undefined }));
    assert.match(menu, /role="menu" aria-label="Acciones para Luis Batista"/);
    assert.equal(menu.match(/role="menuitem"/g)?.length, 5);
    assert.ok(menu.includes('Sus propuestas se quedan en Electsun'));
    // ── 7. Una sola puerta: Ajustes ya no gestiona cuentas ni organizaciones ─────────────────────────────────────────────
    for (const gone of ['../components/settings/sections/OrganizationSection.tsx', '../components/companies/TeamAccountsTab.tsx']) assert.ok(!existsSync(path(gone)), gone);
    assert.ok(!settingsSections.some((section) => /organiza/i.test(`${section.id} ${section.label}`)));
    assert.equal(resolveSettingsSection('organizacion'), 'cuenta', 'un enlace antiguo abre la cuenta');
    assert.ok(!/(create|update|delete)CompanyUser/.test(read('../services/syncService.ts')), 'las cuentas solo se cambian con su contrato versionado');
  }
  await run();
});

// «Rol y permisos»: la matriz por módulo del gestor de cuentas (ADR 0016), con las reglas de `shared/permissions.ts`.
await section('AccountPermissions', async () => {
  const SERVER = 'https://permisos.invalid';
  const ORG = 'org-permisos';
  const seeds = [
    { id: 'u-rafael', name: 'Rafael Almonte', email: 'rafael@example.invalid', role: 'ADMIN' as const },
    { id: 'u-luis', name: 'Luis Batista', email: 'luis@example.invalid', role: 'EDITOR' as const },
    { id: 'u-ana', name: 'Ana Peralta', email: 'ana@example.invalid', role: 'LECTOR' as const, permissionOverrides: { quotations: 'none' as const } },
  ];
  async function run() {
    const {
      permissionsDraft, permissionMatrix, withRole, withLevel, resetPermissions, permissionChanges, permissionsOverrides, rebasePermissions, customPermissionsText,
      supportsModulePermissions, rolesFor, ROLE_DESCRIPTIONS,
    } = await import('../features/accounts/teamAccounts');
    const { ROLE_MODULE_DEFAULTS, ACCOUNT_ROLE_NAMES, PERMISSION_MODULES } = await import('../../shared/permissions');
    const { roleLabel } = await import('../components/companies/accountLabels');
    const team = createSyntheticTeam(ORG, seeds);
    const token = team.issue('u-rafael');
    const sent: { method: string; body: any }[] = [];
    let drop = false;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      assert.equal(url.origin, SERVER, 'solo la API sintética');
      const method = init?.method ?? 'GET';
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      sent.push({ method, body });
      const result = team.handle({ method, path: url.pathname, query: url.searchParams, body, token: new Headers(init?.headers).get('Authorization')?.slice(7) });
      if (drop && method === 'PATCH') throw new TypeError('Failed to fetch');
      return Response.json(result!.body, { status: result!.status, headers: result!.headers });
    }) as typeof fetch;
    const ctx = { serverUrl: SERVER, token };
    const account = (id: string): TeamAccount => team.view(id);

    // ── 1. Nombre del rol nuevo y su descripción ─────────────────────────────────────────────────────────────────────────
    assert.equal(roleLabel('CATALOGO'), 'Catálogo');
    assert.match(ROLE_DESCRIPTIONS.CATALOGO, /catálogo/i);
    assert.match(ROLE_DESCRIPTIONS.CATALOGO, /no ve propuestas, clientes ni cotizaciones/);
    assert.deepEqual(Object.keys(ROLE_DESCRIPTIONS).sort(), [...ACCOUNT_ROLE_NAMES].sort());

    // ── 2. Lo que trae la API: efectivos y excepciones dispersas ─────────────────────────────────────────────────────────
    const ana = account('u-ana');
    assert.deepEqual(ana.permissionOverrides, { quotations: 'none' });
    assert.deepEqual(ana.permissions, { ...ROLE_MODULE_DEFAULTS.LECTOR, quotations: 'none' });
    assert.ok(supportsModulePermissions([ana]) && !supportsModulePermissions([{ ...ana, permissionOverrides: undefined }]), 'una API anterior no los trae');
    assert.deepEqual(rolesFor(true), ACCOUNT_ROLE_NAMES);
    assert.ok(!rolesFor(false).includes('CATALOGO'), 'sin la API nueva no se ofrece un rol que rechazaría');

    // ── 3. Valores por defecto de cada rol ───────────────────────────────────────────────────────────────────────────────
    for (const role of ACCOUNT_ROLE_NAMES) assert.deepEqual(permissionsDraft({ role }).levels, ROLE_MODULE_DEFAULTS[role], role);
    assert.deepEqual(permissionsDraft(ana).levels, ana.permissions);
    assert.equal(permissionMatrix(permissionsDraft({ role: 'ADMIN' })), null, 'el administrador no tiene matriz: siempre todo');
    const editor = permissionMatrix(permissionsDraft({ role: 'EDITOR' }))!;
    assert.deepEqual(editor.map((row) => row.module), [...PERMISSION_MODULES]);
    assert.deepEqual(editor.map((row) => row.label), ['Propuestas', 'Cotizaciones', 'Clientes y proveedores', 'Catálogo y proveedores', 'Tarifas']);
    for (const row of editor) {
      assert.deepEqual(row.options.map((option) => option.label), ['Sin acceso', 'Ver', 'Editar']);
      assert.deepEqual(row.options.filter((option) => option.roleDefault).map((option) => option.level), ['edit'], `${row.label}: se marca el valor del rol`);
      assert.deepEqual(row.options.filter((option) => option.checked).map((option) => option.level), ['edit']);
      assert.equal(row.custom, false);
    }

    // ── 4. Combinaciones inválidas: deshabilitadas, con la explicación de `validateModuleOverrides` ─────────────────────
    const blocked = (draft: ReturnType<typeof permissionsDraft>) => Object.fromEntries(permissionMatrix(draft)!.map((row) => [row.module, row.options.filter((option) => option.disabled).map((option) => option.level)]));
    assert.deepEqual(blocked(permissionsDraft({ role: 'EDITOR' })), { proposals: [], quotations: [], clients: [], catalog: ['none'], tariffs: ['none'] });
    const catalogRow = editor.find((row) => row.module === 'catalog')!;
    assert.equal(catalogRow.note, '«Sin acceso» no se puede elegir: Propuestas necesita al menos «Ver» en Catálogo y proveedores.');
    assert.equal(editor.find((row) => row.module === 'proposals')!.note, undefined, 'una fila sin opciones bloqueadas no explica nada');
    // Quitando Propuestas y Cotizaciones, Catálogo y Tarifas ya pueden quedar sin acceso.
    let draft = withLevel(withLevel(permissionsDraft({ role: 'EDITOR' }), 'proposals', 'none'), 'quotations', 'none');
    assert.deepEqual(blocked(draft), { proposals: [], quotations: [], clients: [], catalog: [], tariffs: [] });
    draft = withLevel(draft, 'catalog', 'none');
    assert.deepEqual(blocked(draft), { proposals: ['view', 'edit'], quotations: ['view', 'edit'], clients: [], catalog: [], tariffs: [] });
    assert.match(permissionMatrix(draft)!.find((row) => row.module === 'proposals')!.note!, /^«Ver» y «Editar» no se pueden elegir: Propuestas necesita al menos «Ver» en Catálogo y proveedores\.$/);
    assert.deepEqual(permissionMatrix(draft)!.filter((row) => row.custom).map((row) => row.module), ['proposals', 'quotations', 'catalog']);
    // CATALOGO: Propuestas puede abrirse mientras Catálogo y Tarifas sigan legibles.
    assert.deepEqual(blocked(permissionsDraft({ role: 'CATALOGO' })), { proposals: [], quotations: [], clients: [], catalog: [], tariffs: [] });

    // ── 5. Cambiar de rol y «Restablecer a los del rol» ──────────────────────────────────────────────────────────────────
    assert.deepEqual(withRole(draft, 'LECTOR'), { role: 'LECTOR', levels: ROLE_MODULE_DEFAULTS.LECTOR }, 'otro rol empieza con sus valores (la API borra las excepciones)');
    assert.deepEqual(resetPermissions(draft), { role: 'EDITOR', levels: ROLE_MODULE_DEFAULTS.EDITOR });
    assert.deepEqual(permissionsOverrides(draft), { proposals: 'none', quotations: 'none', catalog: 'none' }, 'dispersas: solo lo que difiere del rol');
    assert.deepEqual(permissionsOverrides(resetPermissions(draft)), {});

    // ── 6. Qué se envía ──────────────────────────────────────────────────────────────────────────────────────────────────
    const luis = account('u-luis');
    assert.deepEqual(permissionChanges(luis, permissionsDraft(luis)), {}, 'sin cambios no se envía nada');
    assert.deepEqual(permissionChanges(luis, withLevel(permissionsDraft(luis), 'clients', 'view')), { permissionOverrides: { clients: 'view' } });
    assert.deepEqual(permissionChanges(luis, withRole(permissionsDraft(luis), 'LECTOR')), { role: 'LECTOR' }, 'con el rol nuevo y sus valores, la API ya los reinicia');
    assert.deepEqual(permissionChanges(luis, withLevel(withRole(permissionsDraft(luis), 'LECTOR'), 'clients', 'edit')), { role: 'LECTOR', permissionOverrides: { clients: 'edit' } });
    assert.deepEqual(permissionChanges(ana, resetPermissions(permissionsDraft(ana))), { permissionOverrides: {} }, 'restablecer borra las excepciones');
    assert.deepEqual(permissionChanges(luis, withRole(permissionsDraft(luis), 'ADMIN')), { role: 'ADMIN' }, 'un ADMIN nunca lleva excepciones');
    const legacy = { ...luis, permissionOverrides: undefined, permissions: undefined };
    assert.deepEqual(permissionChanges(legacy, withLevel(withRole(permissionsDraft(legacy), 'LECTOR'), 'clients', 'edit')), { role: 'LECTOR' }, 'a una API anterior solo el rol');

    // ── 7. Contra la API: guardar, conservar, reiniciar al cambiar de rol, rechazar ─────────────────────────────────────
    const saved = await updateAccount(ctx, luis, permissionChanges(luis, withLevel(permissionsDraft(luis), 'clients', 'view')));
    assert.ok(saved.status === 'done', JSON.stringify(saved));
    assert.deepEqual(sent.at(-1)!.body, { baseVersion: luis.version, permissionOverrides: { clients: 'view' } });
    assert.deepEqual([saved.account.permissionOverrides, saved.account.permissions?.clients], [{ clients: 'view' }, 'view']);
    assert.equal(customPermissionsText(saved.account), 'Permisos personalizados: Clientes y proveedores, Ver.');
    assert.equal(customPermissionsText(luis), null);
    assert.equal(customPermissionsText(account('u-rafael')), null);
    const kept = await updateAccount(ctx, account('u-luis'), { jobTitle: 'Asesor' });
    assert.ok(kept.status === 'done' && kept.account.permissionOverrides?.clients === 'view', 'sin la clave se conservan');
    const reset = await updateAccount(ctx, account('u-luis'), { role: 'LECTOR' });
    assert.ok(reset.status === 'done' && JSON.stringify(reset.account.permissionOverrides) === '{}', 'cambiar de rol las reinicia');
    const invalid = await updateAccount(ctx, account('u-luis'), { permissionOverrides: { catalog: 'none' } });
    assert.ok(invalid.status === 'error' && invalid.message === 'Propuestas necesita al menos «Ver» en Catálogo y proveedores.', JSON.stringify(invalid));
    const adminOverride = await updateAccount(ctx, account('u-rafael'), { permissionOverrides: { tariffs: 'view' } });
    assert.ok(adminOverride.status === 'error' && /acceso completo/.test(adminOverride.message));
    // La respuesta se pierde pero la API guardó: cuenta como guardado, comparando las excepciones como valores.
    drop = true;
    const lost = await updateAccount(ctx, account('u-luis'), { permissionOverrides: { quotations: 'none', clients: 'none' } });
    drop = false;
    assert.equal(lost.status, 'done');

    // ── 8. Crear con rol Catálogo y excepciones ──────────────────────────────────────────────────────────────────────────
    const created = await createAccount(ctx, { name: 'Pedro Lora', email: 'pedro@example.invalid', phone: '', jobTitle: '', role: 'CATALOGO', permissionOverrides: { tariffs: 'view' } });
    assert.ok(created.status === 'temporary', JSON.stringify(created));
    assert.deepEqual(sent.at(-1)!.body.permissionOverrides, { tariffs: 'view' });
    assert.deepEqual([created.account.role, created.account.permissions], ['CATALOGO', { ...ROLE_MODULE_DEFAULTS.CATALOGO, tariffs: 'view' }]);
    await createAccount(ctx, { name: 'Sara Díaz', email: 'sara@example.invalid', phone: '', jobTitle: '', role: 'EDITOR', permissionOverrides: {} });
    assert.ok(!('permissionOverrides' in sent.at(-1)!.body), 'sin excepciones no se envía la clave');

    // ── 9. Conflicto (CAS): lo elegido se conserva sobre la versión nueva ───────────────────────────────────────────────
    const base = account('u-ana');
    const mine = withLevel(permissionsDraft(base), 'clients', 'none');
    team.touch('u-ana', { jobTitle: 'Contable' });
    const conflict = await updateAccount(ctx, base, permissionChanges(base, mine));
    assert.ok(conflict.status === 'conflict');
    if (conflict.status !== 'conflict') return;
    assert.deepEqual(rebasePermissions(base, conflict.account, mine), { draft: mine, changed: false }, 'otra persona no tocó rol ni permisos');
    // Otra persona cambió los permisos: lo que elegí se queda, lo demás llega de la versión nueva.
    team.touch('u-ana', { permissionOverrides: { quotations: 'none', tariffs: 'edit' } });
    const latest = account('u-ana');
    const rebased = rebasePermissions(conflict.account, latest, withLevel(permissionsDraft(conflict.account), 'clients', 'none'));
    assert.equal(rebased.changed, true);
    assert.deepEqual(rebased.draft, { role: 'LECTOR', levels: { ...ROLE_MODULE_DEFAULTS.LECTOR, quotations: 'none', tariffs: 'edit', clients: 'none' } });
    // Otra persona cambió el rol y yo no: el rol nuevo manda, con lo que yo elegí encima si sigue siendo válido.
    team.touch('u-ana', { role: CATALOGO_ROLE, permissionOverrides: {} });
    const promoted = rebasePermissions(latest, account('u-ana'), withLevel(permissionsDraft(latest), 'clients', 'none'));
    assert.deepEqual(promoted.draft, { role: 'CATALOGO', levels: ROLE_MODULE_DEFAULTS.CATALOGO });
    // Yo cambié el rol: mi rol y mi matriz se quedan.
    const chosen = withLevel(withRole(permissionsDraft(latest), 'EDITOR'), 'clients', 'view');
    assert.deepEqual(rebasePermissions(latest, account('u-ana'), chosen).draft, chosen);

    // ── 10. La matriz dibujada: grupos con nombre, valores del rol marcados, opciones bloqueadas con su explicación ──────
    fakeWindow();
    const { AccountPermissionsMatrix, AccountRoleSummary } = await import('../components/companies/accounts/AccountPermissionsMatrix');
    const { ChangeRoleDialog } = await import('../components/companies/accounts/AccountFormDialogs');
    const matrix = (value: ReturnType<typeof permissionsDraft>) => renderToStaticMarkup(createElement(AccountPermissionsMatrix, { draft: value, onChange: () => undefined, idPrefix: 'ac-t' }));
    const disabledButton = (html: string, label: string) => new RegExp(`<button[^>]*disabled=""[^>]*>${label}</button>`).test(html);
    const html = matrix(permissionsDraft({ role: 'EDITOR' }));
    assert.equal(html.match(/role="radiogroup"/g)?.length, 5);
    assert.equal(html.match(/type="radio"/g)?.length, 15);
    for (const module of PERMISSION_MODULES) assert.match(html, new RegExp(`role="radiogroup" aria-labelledby="ac-t-${module}"`), module);
    assert.match(html, /id="ac-t-catalog"[^>]*>Catálogo y proveedores/);
    assert.equal(html.match(/<input[^>]*disabled=""[^>]*>/g)?.length, 2, 'Sin acceso en Catálogo y en Tarifas');
    assert.match(html, /aria-describedby="ac-t-catalog-note"/);
    assert.ok(html.includes('Propuestas necesita al menos «Ver» en Catálogo y proveedores.'));
    assert.equal(html.match(/\(valor del rol\)/g)?.length, 5, 'el valor del rol se anuncia, no solo se pinta');
    assert.ok(disabledButton(html, 'Restablecer a los del rol'), 'con los valores del rol no hay nada que restablecer');
    const custom = matrix(withLevel(permissionsDraft({ role: 'EDITOR' }), 'clients', 'view'));
    assert.ok(!disabledButton(custom, 'Restablecer a los del rol') && custom.includes('(personalizado)'));
    const admin = matrix(permissionsDraft({ role: 'ADMIN' }));
    assert.ok(!admin.includes('type="radio"') && admin.includes('acceso completo'), 'ADMIN: todo, sin matriz editable');
    // Elegir una opción y restablecer devuelven el borrador nuevo.
    const emitted: unknown[] = [];
    const mounted = await mountTree(AccountPermissionsMatrix, { draft: withLevel(permissionsDraft({ role: 'EDITOR' }), 'clients', 'view'), onChange: (next) => { emitted.push(next); }, idPrefix: 'ac-m' });
    await mounted.fire(() => mounted.find((node) => node.type === 'input' && node.props.name === 'ac-m-quotations' && node.props.value === 'none', 'Cotizaciones · Sin acceso').props.onChange());
    await mounted.fire(() => mounted.button('Restablecer a los del rol').props.onClick());
    assert.deepEqual(emitted, [{ role: 'EDITOR', levels: { ...ROLE_MODULE_DEFAULTS.EDITOR, clients: 'view', quotations: 'none' } }, { role: 'EDITOR', levels: ROLE_MODULE_DEFAULTS.EDITOR }]);
    await mounted.unmount();
    // La lista indica las cuentas con permisos personalizados.
    const summary = (value: TeamAccount) => renderToStaticMarkup(createElement(AccountRoleSummary, { account: value }));
    const plain = { ...account('u-luis'), permissionOverrides: {}, permissions: ROLE_MODULE_DEFAULTS.LECTOR };
    assert.ok(summary(plain).includes('Lector') && !summary(plain).includes('Personalizado'));
    const customized = { ...account('u-luis'), permissionOverrides: { clients: 'none' as const }, permissions: { ...ROLE_MODULE_DEFAULTS.LECTOR, clients: 'none' as const } };
    assert.ok(summary(customized).includes('Personalizado') && summary(customized).includes('Permisos personalizados: Clientes y proveedores, Sin acceso.'));
    // El diálogo «Rol y permisos».
    const dialog = (value: TeamAccount) => renderToStaticMarkup(createElement(ChangeRoleDialog, {
      account: value, onClose: () => undefined, returnFocus: () => null, onDirty: () => undefined, track: async () => true, blocked: null, onSaved: () => undefined, onUpdated: () => undefined, onError: () => undefined,
    }));
    const roleDialog = dialog(account('u-luis'));
    assert.ok(roleDialog.includes('Rol y permisos de Luis Batista') && roleDialog.includes('Permisos por módulo'));
    assert.equal(roleDialog.match(/name="ac-role"/g)?.length, 4, 'los cuatro roles, Catálogo incluido');
    assert.ok(disabledButton(roleDialog, 'Guardar'), 'sin cambios no se guarda');
    assert.ok(dialog(account('u-rafael')).includes('acceso completo'));
    const old = dialog({ ...account('u-luis'), permissionOverrides: undefined, permissions: undefined });
    assert.ok(old.includes('todavía no admite permisos por módulo') && old.match(/name="ac-role"/g)?.length === 3 && !old.includes('role="radiogroup"'), 'API anterior: solo el rol');
  }
  await run();
});

/**
 * Solo Electsun: el cliente ya no ofrece ni conserva cambiar de organización, invitaciones, membretes locales nuevos ni el
 * modo sin cuenta. Los datos antiguos (membretes de propuestas guardadas) se siguen leyendo.
 */
await section('SingleTenantCleanup', async () => {
  const { SidebarAccountFooter } = await import('../components/dashboard/sidebar/SidebarChrome');
  const { ProfileSection } = await import('../components/settings/sections/ProfileSection');
  const initial = useSimulationStore.getState();
  for (const action of ['switchOrganization', 'registerUser', 'updateLocalUserProfile', 'addCompany', 'updateCompany', 'deleteCompany'])
    assert.ok(!(action in initial), `sin ${action}`);
  assert.deepEqual(Object.keys(CompanyService).sort(), ['profile', 'saveProfile'], 'ni organizaciones ni invitaciones');
  const html = (component: React.FC) => { Object.assign(useSimulationStore.getInitialState(), useSimulationStore.getState()); return renderToStaticMarkup(React.createElement(component)); };
  assert.equal(initial.syncSettings.currentUser, null);
  assert.doesNotMatch(html(SidebarAccountFooter), /Gestionar empresas|Perfiles|Sin Cuenta|Modo local|Conectar Nube/);
  assert.doesNotMatch(html(ProfileSection), /<form|Iniciar Sesión/, 'la única entrada es la puerta');
  // Un membrete local de una versión anterior sigue siendo el de las propuestas que lo usan.
  const old = { ...DEFAULT_LOCAL_COMPANY, id: 'comp-antiguo', name: 'Membrete antiguo SRL', commercialName: 'Membrete antiguo', isDefault: false };
  assert.equal(documentCompany([...initial.companies, old], { companyProfileId: old.id } as never)?.name, 'Membrete antiguo SRL');
});

// Ajustes → IA con dos proveedores: selector, clave y modelos del activo, y las notas de voz, siempre con Gemini. Marcado real
// (react-dom/server) sobre el store; sin red ni claves reales.
await section('SettingsAiProvider', async () => {
  const store = useSimulationStore;
  /** El render de servidor de zustand lee el estado inicial. */
  const set = (patch: Partial<ReturnType<typeof store.getState>>) => { store.setState(patch); Object.assign(store.getInitialState(), store.getState()); };
  const settings = () => renderToStaticMarkup(createElement(IntegrationsSection));
  const GEMINI_DEVICE_KEY = 'synthetic-gemini-device-0001';
  const CLAUDE_DEVICE_KEY = 'sk-ant-synthetic-device-0002';
  const signedOut: SyncSettings = { serverUrl: 'https://settings.solarsim.invalid', autoSyncEnabled: false, lastSyncTimestamp: null, authToken: null, currentUser: null };
  const signIn = (role: UserProfile['role'], configured: Partial<Record<AiProvider, boolean>>) => {
    const currentUser = { id: `u-${role}`, name: 'Cuenta', email: 'cuenta@empresa.invalid', role, organizationId: 'org-a', organizationName: 'A' } as UserProfile;
    const syncSettings = { ...signedOut, authToken: 'token-sintetico', currentUser };
    const status = (provider: AiProvider) => ({ organizationId: 'org-a', provider, configured: !!configured[provider], version: configured[provider] ? 1 : 0, ...(role === 'ADMIN' && configured[provider] ? { last4: provider === 'gemini' ? 'GEMI' : 'CLAU' } : {}) });
    set({ syncSettings, organizationAiKeys: { scope: aiKeyScope(syncSettings)!, state: 'ready', statuses: { gemini: status('gemini'), anthropic: status('anthropic') } } });
  };
  const radio = (html: string, name: string) => html.match(new RegExp(`<button[^>]*role="radio"[^>]*>${name}</button>`))?.[0] ?? '';
  /** Valores de un `<select>`: el de modelos es el primero y el de voz lleva id. */
  const optionsOf = (select: string | undefined) => [...(select ?? '').matchAll(/<option value="([^"]+)"/g)].map((m) => m[1]);
  const modelOptions = (html: string) => optionsOf(html.match(/<select[\s\S]*?<\/select>/)?.[0]);
  const voiceOptions = (html: string) => optionsOf(html.match(/<select id="voice-model"[\s\S]*?<\/select>/)?.[0]);
  // ── 1. Selector y contenido del proveedor activo, sin sesión ─────────────────────────────────────────────────────────────
  set({ syncSettings: signedOut, organizationAiKeys: null, aiProvider: 'gemini', geminiApiKey: '', anthropicApiKey: '' });
  {
    const html = settings();
    assert.match(html, /role="radiogroup" aria-label="Proveedor de IA"/);
    assert.match(radio(html, 'Google Gemini'), /aria-checked="true" tabindex="0"/);
    assert.match(radio(html, 'Anthropic Claude'), /aria-checked="false" tabindex="-1"/);
    assert.match(html, /API Key de Google Gemini/);
    assert.match(html, /placeholder="AIzaSy\.\.\."/);
    assert.match(html, /aistudio\.google\.com/);
    assert.deepEqual(modelOptions(html), [...DEFAULT_POPULAR_MODELS.map((m) => m.id), '__custom__']);
    assert.ok(!/claude-|sk-ant-|data-voice-gemini|data-org-ai-key/.test(html), 'con Gemini no hay nada de Claude');
  }
  store.getState().setAiProvider('anthropic');
  set({});
  {
    const html = settings();
    assert.match(radio(html, 'Anthropic Claude'), /aria-checked="true" tabindex="0"/);
    assert.match(html, /API Key de Anthropic Claude/);
    assert.match(html, /placeholder="sk-ant-\.\.\."/);
    assert.match(html, /console\.anthropic\.com/);
    assert.ok(!/AIzaSy|aistudio/.test(html));
    assert.deepEqual(DEFAULT_ANTHROPIC_MODELS.map((m) => m.id), ['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-haiku-5-5', 'claude-fable-5-2']);
    assert.deepEqual(modelOptions(html), [...DEFAULT_ANTHROPIC_MODELS.map((m) => m.id), '__custom__'], 'solo modelos de Claude');
    assert.match(html, /Modelo Activo de Anthropic Claude/);
    assert.deepEqual(voiceOptions(html).filter((id) => !id.startsWith('gemini-')), [], 'la voz sigue con modelos de Gemini');
  }
  // ── 2. Clave de la organización, por proveedor y rol ─────────────────────────────────────────────────────────────────────
  signIn('ADMIN', { gemini: true });
  {
    const html = settings();
    assert.match(html, /data-org-ai-key=""[\s\S]*Clave de la organización · Anthropic Claude/);
    assert.match(html, /data-org-ai-key-value=""[^>]*>Sin configurar</, 'la de Gemini no cuenta para Claude');
    assert.ok(!html.includes('GEMI'));
    assert.match(html, /<label for="anthropic-device-key"[^>]*>Clave de este dispositivo</);
  }
  signIn('ADMIN', { gemini: true, anthropic: true });
  assert.match(settings(), /data-org-ai-key-value=""[^>]*>••••••••CLAU</);
  set({ aiProvider: 'gemini' });
  assert.match(settings(), /Clave de la organización · Google Gemini[\s\S]*data-org-ai-key-value=""[^>]*>••••••••GEMI</);
  signIn('EDITOR', { gemini: true, anthropic: true });
  for (const [provider, name] of [['gemini', 'Google Gemini'], ['anthropic', 'Anthropic Claude']] as const) {
    set({ aiProvider: provider });
    const html = settings();
    assert.ok(html.includes(`Tu organización ya tiene configurada una clave de ${name}.`), name);
    assert.ok(!/data-org-ai-key|data-settings-key-input/.test(html), 'un miembro no ve ninguna clave ni campo');
  }
  // Adoptar la clave del dispositivo: solo la del mismo proveedor.
  {
    const ADOPT = 'Usar la clave de este dispositivo para toda la organización';
    const panel = (provider?: AiProvider) => renderToStaticMarkup(createElement(OrganizationAiKeyPanel, { provider, status: { organizationId: 'org-a', configured: false, version: 0 } }));
    set({ geminiApiKey: GEMINI_DEVICE_KEY, anthropicApiKey: '' });
    assert.ok(panel().includes(ADOPT) && panel('gemini').includes(ADOPT), 'sin proveedor, Gemini');
    assert.ok(!panel('anthropic').includes(ADOPT));
    set({ geminiApiKey: '', anthropicApiKey: CLAUDE_DEVICE_KEY });
    assert.ok(panel('anthropic').includes(ADOPT) && !panel('gemini').includes(ADOPT));
  }
  // ── 3. Notas de voz: siempre Gemini, con el aviso que toque cuando se conversa con Claude ─────────────────────────────────
  {
    const voice = () => renderToStaticMarkup(createElement(VoiceNotesSettings, { models: [...DEFAULT_POPULAR_MODELS, ...DEFAULT_ANTHROPIC_MODELS] }));
    set({ syncSettings: signedOut, organizationAiKeys: null, aiProvider: 'anthropic', geminiApiKey: '', anthropicApiKey: CLAUDE_DEVICE_KEY });
    const missing = voice();
    assert.match(missing, /data-voice-gemini="missing"[\s\S]*Anthropic Claude no transcribe audio: las notas de voz requieren una clave de Google Gemini/);
    assert.ok(voiceOptions(missing).includes('gemini-3.8-flash') && !voiceOptions(missing).some((id) => id.startsWith('claude-')), 'nunca modelos de Claude');
    set({ geminiApiKey: GEMINI_DEVICE_KEY });
    assert.match(voice(), /data-voice-gemini="ready"[^>]*>El asistente usa Anthropic Claude; las notas de voz se transcriben con Google Gemini\./);
    set({ geminiApiKey: '' });
    signIn('EDITOR', { gemini: true });
    assert.match(voice(), /data-voice-gemini="ready"/, 'también con la clave de la organización');
    set({ organizationAiKeys: null });
    assert.ok(!voice().includes('data-voice-gemini'), 'mientras se comprueba la organización no se afirma nada');
    set({ aiProvider: 'gemini', syncSettings: signedOut });
    assert.ok(!voice().includes('data-voice-gemini'), 'con Gemini de asistente el aviso sobra');
  }
});

done();
