import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { registerHooks } from 'node:module';
import { useSimulationStore, useSimulationStore as store } from '../store/useSimulationStore';
import { DEFAULT_DOCUMENT_CUSTOMIZATION } from '../constants/defaultDocumentCustomization';
import { BENCHMARK_PROJECT } from '../engine/referenceCase';
import { serializeSimulationStore } from '../store/persistence/serializeSimulationStore';
import { captureWorkspace, changeWorkspace } from '../store/sync/organizationWorkspace';
import { projectDifferences } from '../store/sync/projectDifferences';
import { findDuplicateClients, clientNameKey, clientContent } from '../../shared/clients';
import { type ProjectSimulation, DEFAULT_LOCAL_COMPANY, type CompanyProfile, type DocumentCustomization } from '../types';
import { clientProposals, linkedProposalCounts, summarizeClient, DOCUMENT_STATUS_LABELS, filterClients } from '../utils/clientSummary';
import type { ClientRecord } from '../types/client';
import type { ProposalDecision } from '../../shared/proposalCommercial';
import { ClientSyncService } from '../services/clientSyncService';
import './support/cssStub';
import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CompanyService } from '../services/companyService';
import { ELECTSUN_BUILT_IN_BRAND, brandedOrganizationCompany, ELECTSUN_COMPANY_PROFILE, issuerCompanyForProposal, resolveIssuerCompany, sharedProfilePatch, ELECTSUN_BRAND_COMPANY } from '../features/brand/electsunBrand';
import { restrictionText } from '../features/session/cloudAccess';
import { BRAND_FORM_FIELDS, brandFormValue, brandPageMode, brandSavePatch, canRemoveImage, canRestoreField, createImageReads, editBrandField, factoryBrandValue, pendingChanges, readBrandImage, rebaseBrandEdits, restoreBrandValues, saveBrandEdits } from '../features/company/companyBrandForm';
import { CompanyBrandPreview } from '../components/companies/CompanyBrandPreview';
import { PDFWatermark } from '../components/pdf/PDFWatermark';
import { companyDocumentSnapshot } from '../utils/companyDocumentSnapshot';
import { mustFinish } from './support/mustFinish';
import '../types/companyProfile';
import { ELECTSUN_EMBLEM_WATERMARK_BASE64, ELECTSUN_LOGO_COLOR_BASE64, ELECTSUN_LOGO_WHITE_BASE64 } from '../assets/electsunLogo';
import { documentCompany, documentTextContextFor, buildDocumentTextContext } from '../utils/documentTextContext';
import { resolveDocumentText } from '../../shared/documentTexts';
import { documentLogo, webHeaderLogo } from '../utils/documentLogo';
import { issuerFromCompany, newDocumentCompany, stampForIssuer } from '../features/quotations/issuer';
import { publishedIssuerFields } from '../services/shareProposalService';
import { proposalConversionContext } from '../features/quotations/proposalConversion';
import { buildProjectFromDraft } from '../domain/proposalDraft';
import { executeAssistantToolset } from '../features/agentTools/appAssistant/toolset';
import { assistantOwner } from '../features/assistant/tools';
import { DEFAULT_AGENT_POLICY } from '../store/slices/agentSlice';
import { DocumentEditorProvider } from '../components/pdf/editor/DocumentEditorContext';
import { PDFHeaderBanner } from '../components/pdf/PDFHeaderBanner';
import { PDFCoverPage } from '../components/pdf/pages/PDFCoverPage';
import { PDF_COLOR_THEMES } from '../constants/pdfThemes';
import type { ExtractedInvoiceData } from '../types/aiInvoice';
import './support/assetStub';
import { calculateProjectFinancialSummary } from '../engine/financeEngine';
import { canLinkClient, canUseClientData, salesPerformance } from '../features/proposals/commercial';
import { proposalCompleteness } from '../domain/proposalCompleteness';
import { editEquipmentGroup } from '../utils/equipmentGroups';
import { migrateLegacySpecs } from '../../shared/equipment';
import { DEFAULT_SIMULATION_SETTINGS } from '../store/defaultSimulationSettings';
import { MANUAL_PRICE_SOURCE_SINCE, countIncompleteProposals, formatIncompleteCount, parseCountArgs, readExportedProjects } from '../../scripts/qa/incompleteProposalCount';
import { proposalPdfFileName, proposalPdfFileNameFor } from '../domain/proposalPdfFileName';
import { hasBatteryStorage, proposalSystemKind } from '../../shared/proposalSystemKind';
import { section, finish, resetEachSection, restoreEachSection } from './support/testKitA';

resetEachSection(useSimulationStore);
restoreEachSection(ClientSyncService, CompanyService);

await section('ClientContactDataSync', async () => {
  const store = useSimulationStore.getState();
  // --- TEST 1: Default Document Customization Has Empty Phone ---
  if (DEFAULT_DOCUMENT_CUSTOMIZATION.clientPhone !== '') {
    throw new Error(`Expected DEFAULT_DOCUMENT_CUSTOMIZATION.clientPhone to be empty, got "${DEFAULT_DOCUMENT_CUSTOMIZATION.clientPhone}"`);
  }
  if (DEFAULT_DOCUMENT_CUSTOMIZATION.clientEmail !== '') {
    throw new Error(`Expected DEFAULT_DOCUMENT_CUSTOMIZATION.clientEmail to be empty, got "${DEFAULT_DOCUMENT_CUSTOMIZATION.clientEmail}"`);
  }
  // --- TEST 2: New Project Creation Has Empty Client Phone & Clean Customization ---
  store.createNewProject({
    name: 'Cliente Prueba Contacto', province: 'Santo Domingo / Distrito Nacional', distributor: 'EDEESTE', tariffCode: 'BTS1', address: 'Calle Primera #10, Santo Domingo',
  });
  const proj = useSimulationStore.getState().getActiveProject()!;
  if (proj.client.contactPhone !== '') {
    throw new Error(`Expected proj.client.contactPhone to be "", got "${proj.client.contactPhone}"`);
  }
  if (proj.customization?.clientPhone !== '') {
    throw new Error(`Expected proj.customization.clientPhone to be "", got "${proj.customization?.clientPhone}"`);
  }
  // --- TEST 3: Updating Contact Phone via updateClient Synchronizes Customization ---
  store.updateClient({ contactPhone: '809-555-8888' });
  let currentProj = useSimulationStore.getState().getActiveProject()!;
  if (currentProj.client.contactPhone !== '809-555-8888') {
    throw new Error(`Expected contactPhone to be '809-555-8888', got "${currentProj.client.contactPhone}"`);
  }
  if (currentProj.customization?.clientPhone !== '809-555-8888') {
    throw new Error(`Expected customization.clientPhone to be '809-555-8888', got "${currentProj.customization?.clientPhone}"`);
  }
  // --- TEST 4: Clearing Contact Phone via updateClient Keeps Both Empty Without Reverting ---
  store.updateClient({ contactPhone: '' });
  currentProj = useSimulationStore.getState().getActiveProject()!;
  if (currentProj.client.contactPhone !== '') {
    throw new Error(`Expected contactPhone to be empty, got "${currentProj.client.contactPhone}"`);
  }
  if (currentProj.customization?.clientPhone !== '') {
    throw new Error(`Expected customization.clientPhone to be empty, got "${currentProj.customization?.clientPhone}"`);
  }
  // --- TEST 5: Updating Phone via updateDocumentCustomization Synchronizes client.contactPhone ---
  store.updateDocumentCustomization({ clientPhone: '829-333-4444' });
  currentProj = useSimulationStore.getState().getActiveProject()!;
  if (currentProj.customization?.clientPhone !== '829-333-4444') {
    throw new Error(`Expected customization.clientPhone to be '829-333-4444', got "${currentProj.customization?.clientPhone}"`);
  }
  if (currentProj.client.contactPhone !== '829-333-4444') {
    throw new Error(`Expected client.contactPhone to be '829-333-4444', got "${currentProj.client.contactPhone}"`);
  }
  // --- TEST 6: Clearing Phone via updateDocumentCustomization Keeps Both Empty ---
  store.updateDocumentCustomization({ clientPhone: '' });
  currentProj = useSimulationStore.getState().getActiveProject()!;
  if (currentProj.customization?.clientPhone !== '') {
    throw new Error(`Expected customization.clientPhone to be empty, got "${currentProj.customization?.clientPhone}"`);
  }
  if (currentProj.client.contactPhone !== '') {
    throw new Error(`Expected client.contactPhone to be empty, got "${currentProj.client.contactPhone}"`);
  }
  // --- TEST 7: Contact Person & Contact Name Synchronized ---
  store.updateClient({ contactPerson: 'Lic. Juan González' });
  currentProj = useSimulationStore.getState().getActiveProject()!;
  if (currentProj.client.contactPerson !== 'Lic. Juan González') {
    throw new Error(`Expected contactPerson to be 'Lic. Juan González', got "${currentProj.client.contactPerson}"`);
  }
  if (currentProj.customization?.contactName !== 'Lic. Juan González') {
    throw new Error(`Expected customization.contactName to be 'Lic. Juan González', got "${currentProj.customization?.contactName}"`);
  }
  // --- TEST 8: Fallback Logic Verification for Quotation Page ---
  const rawClientPhone = currentProj.customization?.clientPhone !== undefined ? currentProj.customization.clientPhone : (currentProj.client.contactPhone || '');
  const clientPhone = (rawClientPhone.includes('555-0199') || rawClientPhone.includes('5550199') || rawClientPhone === '+1 (809) 000-0000') ? '' : rawClientPhone;
  assert.ok(!(clientPhone !== ''), `Expected clientPhone to be empty string, got "${clientPhone}"`);
});

await section('ClientsStore', async () => {
  const proposal = (id: string, extra: Partial<ProjectSimulation> = {}): ProjectSimulation => ({
    ...structuredClone(BENCHMARK_PROJECT), id, client: { ...BENCHMARK_PROJECT.client, name: 'Nombre impreso en la propuesta' }, syncStatus: 'local_only', ...extra,
  });
  store.setState({
    projects: [proposal('p-local'), proposal('p-trash', { isDeleted: true }), proposal('p-conflict', { syncStatus: 'conflict' })], clients: [], clientChanges: {},
    clientDeletionQueue: [],
  });
  // Local mode: the user owns the workspace; the API is pure-callable for agent tools.
  const created = store.getState().createClientRecord({ kind: 'empresa', name: '  Hotel Las Palmas ', taxId: '1-31-12345-6' });
  assert.ok(created.ok);
  const client = created.client;
  assert.match(client.id, /^client-/);
  assert.equal(client.name, 'Hotel Las Palmas');
  assert.equal(client.taxId, '131123456');
  assert.equal(client.kind, 'empresa');
  assert.equal(client.baseVersion, 0);
  assert.equal(store.getState().clientChanges[client.id].baseVersion, 0);
  assert.equal(store.getState().clients.length, 1);
  const invalid = store.getState().createClientRecord({ name: '   ' });
  assert.equal(invalid.ok, false);
  assert.equal(store.getState().clients.length, 1);
  assert.equal(store.getState().createClientRecord({ name: 'Ana', email: 'sin-arroba' }).ok, false);
  const updated = store.getState().updateClientRecord(client.id, { phone: '809-555-0101', notes: 'Visita técnica pendiente' });
  assert.ok(updated.ok);
  assert.equal(updated.client.phone, '809-555-0101');
  assert.equal(updated.client.name, 'Hotel Las Palmas', 'Omitted fields are kept');
  assert.equal(store.getState().updateClientRecord('missing', { name: 'X' }).ok, false);
  assert.equal(store.getState().updateClientRecord(client.id, { name: '' }).ok, false);
  // Duplicate warnings by tax id or normalized name; never blocking.
  const second = store.getState().createClientRecord({ name: 'hotel las palmas' });
  assert.ok(second.ok);
  assert.deepEqual(findDuplicateClients(store.getState().clients, { name: 'Hotel  Las Palmas!', taxId: '' }).map((m) => m.reason), ['name', 'name']);
  assert.deepEqual(findDuplicateClients(store.getState().clients, { id: second.client.id, name: 'Otro', taxId: '131-12345-6' }).map((m) => [m.client.id, m.reason]), [[client.id, 'taxId']]);
  // Linking changes only the link: the printed client data stays as written.
  const linked = store.getState().linkProposalToClient('p-local', client.id);
  assert.deepEqual(linked, { ok: true });
  let project = store.getState().projects.find((p) => p.id === 'p-local')!;
  assert.equal(project.clientId, client.id);
  assert.equal(project.client.name, 'Nombre impreso en la propuesta');
  assert.equal(project.syncStatus, 'pending');
  assert.ok(projectDifferences(proposal('p-local'), project).some((d) => d.field === 'Cliente vinculado'));
  assert.equal(store.getState().linkProposalToClient('p-local', 'unknown-client').ok, false);
  assert.equal(store.getState().linkProposalToClient('missing', client.id).ok, false);
  assert.equal(store.getState().linkProposalToClient('p-trash', client.id).ok, false, 'Trash is read-only');
  assert.equal(store.getState().projects.find((p) => p.id === 'p-trash')!.clientId, undefined);
  assert.equal(store.getState().linkProposalToClient('p-conflict', client.id).ok, false, 'Conflicts are resolved first');
  assert.equal(store.getState().projects.find((p) => p.id === 'p-conflict')!.syncStatus, 'conflict');
  // Deleting a client queues the server command and unlinks proposals without touching printed data.
  store.getState().linkProposalToClient('p-local', second.client.id);
  assert.deepEqual(store.getState().linkProposalToClient('p-local', null), { ok: true });
  assert.equal(store.getState().projects.find((p) => p.id === 'p-local')!.clientId, undefined);
  store.getState().linkProposalToClient('p-local', client.id);
  assert.equal(store.getState().deleteClientRecord(client.id), true);
  assert.equal(store.getState().deleteClientRecord(client.id), false);
  assert.ok(!store.getState().clients.some((c) => c.id === client.id));
  assert.equal(store.getState().clientChanges[client.id], undefined);
  assert.deepEqual(store.getState().clientDeletionQueue, [{ id: client.id, ownerId: undefined, baseVersion: 0 }]);
  project = store.getState().projects.find((p) => p.id === 'p-local')!;
  assert.equal(project.clientId, undefined);
  assert.equal(project.client.name, 'Nombre impreso en la propuesta');
  // Durable data is serialized and isolated per workspace.
  const serialized = serializeSimulationStore(store.getState());
  assert.equal(serialized.clients.length, 1);
  assert.ok(serialized.clientChanges[second.client.id]);
  assert.equal(serialized.clientDeletionQueue.length, 1);
  assert.equal(captureWorkspace(store.getState()).clients.length, 1);
  const reader = { id: 'reader', name: 'Lector', email: 'r@example.invalid', role: 'LECTOR' as const, organizationId: 'org-a' };
  const orgSession = { ...store.getState().syncSettings, serverUrl: 'https://clients.invalid', currentUser: reader, authToken: 'synthetic' };
  const orgWorkspace = changeWorkspace(store.getState(), orgSession);
  assert.deepEqual(orgWorkspace.clients, [], 'Local clients are never assigned to an organization');
  assert.deepEqual(orgWorkspace.clientChanges, {});
  store.setState({ ...orgWorkspace, syncSettings: orgSession });
  assert.equal(store.getState().createClientRecord({ name: 'Bloqueado' }).ok, false, 'Readers cannot create clients');
  const back = changeWorkspace(store.getState(), { ...orgSession, currentUser: null, authToken: null });
  assert.equal(back.clients?.[0].id, second.client.id, 'The local directory is restored on logout');
});

await section('LinkClientPermissions', async () => {
  // ADR 0016: enlazar el cliente del directorio es `linkClient` (Propuestas = Editar y Clientes ≥ Ver), abierto aunque
  // la propuesta esté bloqueada; «Usar datos en el documento» cambia el documento y es `edit`.
  const ORG = 'org-link';
  const SERVER = 'https://link.invalid';
  const lock = { lockedAt: '2026-12-16T00:00:00.000Z', lockedById: 'admin', lockedByName: 'Admin' };
  const proposal = (id: string, extra: Partial<ProjectSimulation> = {}): ProjectSimulation => ({
    ...structuredClone(BENCHMARK_PROJECT), id, organizationId: ORG, syncServerUrl: SERVER, syncStatus: 'synced', version: 2, baseVersion: 2, ...extra,
  });
  const client: ClientRecord = {
    id: 'cl-link', kind: 'empresa', role: 'cliente', name: 'Hotel Enlace', taxId: '', phone: '', email: '', address: '', province: '', notes: '', logo: '',
    organizationId: ORG, version: 1, baseVersion: 1, createdAt: '2026-12-01T00:00:00.000Z',
  };
  const levels = (proposals: 'none' | 'view' | 'edit', clients: 'none' | 'view' | 'edit') => ({ proposals, clients, quotations: 'edit' as const, catalog: 'edit' as const, tariffs: 'edit' as const });
  const signIn = (permissions: ReturnType<typeof levels>) => {
    store.getState().setSyncSettings({
      serverUrl: SERVER, authToken: 'synthetic', autoSyncEnabled: false, lastSyncTimestamp: null,
      currentUser: { id: 'u-link', name: 'Persona', email: 'link@example.test', role: 'EDITOR', organizationId: ORG, permissions },
    });
    store.setState({ projects: [proposal('p-open'), proposal('p-locked', { lock }), proposal('p-linked', { clientId: 'cl-link' })], clients: [client], clientChanges: {}, clientDeletionQueue: [] });
  };
  const projectOf = (id: string) => store.getState().projects.find((p) => p.id === id)!;
  const session = () => store.getState().syncSettings;
  // Propuestas = Editar y Clientes = Ver: enlaza y desenlaza.
  signIn(levels('edit', 'view'));
  assert.equal(canLinkClient(projectOf('p-open'), session()), true);
  assert.deepEqual(store.getState().linkProposalToClient('p-open', 'cl-link'), { ok: true });
  assert.equal(projectOf('p-open').clientId, 'cl-link');
  assert.deepEqual(store.getState().linkProposalToClient('p-linked', null), { ok: true }, 'Quitar el enlace también');
  assert.equal(projectOf('p-linked').clientId, undefined);
  // Bloqueada: un EDITOR con Clientes = Ver sigue enlazando, pero no usa los datos en el documento.
  assert.equal(canLinkClient(projectOf('p-locked'), session()), true);
  assert.equal(canUseClientData(projectOf('p-locked'), session()), false, '«Usar datos en el documento» cambia contenido bloqueado');
  assert.equal(canUseClientData(projectOf('p-open'), session()), true);
  assert.deepEqual(store.getState().linkProposalToClient('p-locked', 'cl-link'), { ok: true });
  assert.equal(projectOf('p-locked').clientId, 'cl-link');
  // Propuestas = Ver y Clientes = Editar: no enlaza.
  signIn(levels('view', 'edit'));
  assert.equal(canLinkClient(projectOf('p-open'), session()), false);
  assert.equal(store.getState().linkProposalToClient('p-open', 'cl-link').ok, false);
  assert.equal(projectOf('p-open').clientId, undefined);
  assert.equal(store.getState().linkProposalToClient('p-linked', null).ok, false);
  assert.equal(projectOf('p-linked').clientId, 'cl-link');
  // Propuestas = Editar y Clientes = Sin acceso: no enlaza.
  signIn(levels('edit', 'none'));
  assert.equal(canLinkClient(projectOf('p-open'), session()), false);
  assert.equal(store.getState().linkProposalToClient('p-open', 'cl-link').ok, false);
  assert.equal(projectOf('p-open').clientId, undefined);
  // Una propuesta que no existe se informa antes que el permiso.
  assert.deepEqual(store.getState().linkProposalToClient('missing', 'cl-link'), { ok: false, error: 'Propuesta no encontrada.' });
});

await section('ClientSummary', async () => {
  const proposal = (id: string, clientId: string | undefined, status: ProjectSimulation['status'], decision: ProposalDecision, extra: Partial<ProjectSimulation> = {}): ProjectSimulation => ({
    ...structuredClone(BENCHMARK_PROJECT), id, clientId, status, commercial: { status: decision, note: '', ownerName: 'QA' }, updatedAt: `2026-10-0${id.slice(-1)}T00:00:00.000Z`,
    ...extra,
  });
  const projects = [
    proposal('p1', 'c1', 'Draft', 'pending'), proposal('p2', 'c1', 'Final', 'approved'), proposal('p3', 'c1', 'Final', 'rejected'), proposal('p4', 'c1', 'Archived', 'test'),
    proposal('p5', 'c1', 'Final', 'approved', { isDeleted: true }), proposal('p6', 'c2', 'Draft', 'approved'), proposal('p7', undefined, 'Draft', 'pending'),
  ];
  assert.deepEqual(clientProposals(projects, 'c1').map((p) => p.id), ['p4', 'p3', 'p2', 'p1'], 'Newest first, trash excluded');
  const summary = summarizeClient(projects, 'c1', (p) => (p.id === 'p2' ? 12500 : 99999));
  assert.equal(summary.total, 4);
  assert.deepEqual(summary.documents, { Draft: 1, Final: 2, Archived: 1 });
  assert.deepEqual(summary.decisions, { pending: 1, approved: 1, rejected: 1, test: 1 });
  assert.equal(summary.approvedAmountUSD, 12500, 'Only approved, non-test quotes add to the amount');
  assert.equal(summary.lastActivityAt, '2026-10-04T00:00:00.000Z');
  assert.equal(summarizeClient(projects, 'missing', () => 0).total, 0);
  assert.equal(summarizeClient(projects, 'missing', () => 0).lastActivityAt, null);
  assert.deepEqual(Object.fromEntries(linkedProposalCounts(projects)), { c1: 4, c2: 1 });
  assert.deepEqual(DOCUMENT_STATUS_LABELS, { Draft: 'Borrador', Final: 'Final', Archived: 'Archivada' });
  const record = (id: string, name: string, kind: ClientRecord['kind'], taxId = ''): ClientRecord => ({
    id, name, kind, taxId, phone: '', email: '', address: '', province: '', notes: '', createdAt: '2026-10-01',
  });
  const clients = [record('c1', 'Hotel Las Palmas', 'empresa', '131123456'), record('c2', 'Ana Pérez', 'persona'), record('c3', 'Ángel Núñez', 'persona')];
  assert.deepEqual(filterClients(clients, '', 'all').map((c) => c.id), ['c2', 'c3', 'c1'], 'Alphabetical, accent-insensitive');
  assert.deepEqual(filterClients(clients, 'angel', 'all').map((c) => c.id), ['c3']);
  assert.deepEqual(filterClients(clients, '1-31-12345', 'all').map((c) => c.id), ['c1'], 'Tax id search ignores separators');
  assert.deepEqual(filterClients(clients, '', 'empresa').map((c) => c.id), ['c1']);
  assert.equal(clientNameKey('Hotel Las Palmas, S.R.L.'), clientNameKey('hotel las palmas'));
  assert.equal(clientNameKey('Inversiones SAS'), 'inversiones');
  assert.equal(clientNameKey('Sasha'), 'sasha');
  // Phone search compares digits apart from the text: formatted phones match raw digit queries.
  const withPhone = [{ ...record('p1', 'Tel Uno', 'persona'), phone: '809-555-1234' }, { ...record('p2', 'Tel Dos', 'persona'), phone: '(829) 777-0000' }];
  assert.deepEqual(filterClients(withPhone, '8095551234', 'all').map((c) => c.id), ['p1'], 'Full digits match a formatted phone');
  assert.deepEqual(filterClients(withPhone, '5551234', 'all').map((c) => c.id), ['p1'], 'Partial digits match across separators');
  assert.deepEqual(filterClients(withPhone, '829 777', 'all').map((c) => c.id), ['p2']);
  assert.deepEqual(filterClients(withPhone, 'tel', 'all').map((c) => c.id), ['p2', 'p1'], 'Text queries are unaffected');
});

await section('ClientTombstoneReconciliation', async () => {
  const serverUrl = 'https://tombstone-clients.invalid';
  const user = { id: 'owner', name: 'QA', email: 'qa@example.invalid', role: 'EDITOR' as const, organizationId: 'qa-org' };
  const record = (id: string, name: string, version: number): ClientRecord => ({
    id, name, kind: 'persona', taxId: '', phone: '', email: '', address: '', province: '', notes: '', organizationId: user.organizationId, createdById: user.id,
    createdBy: user.name, version, baseVersion: version, createdAt: '2026-10-01T00:00:00.000Z', updatedAt: '2026-10-01T00:00:00.000Z',
  });
  let remote = new Map<string, ClientRecord>();
  let deletedIds: string[] = [];
  const puts: string[] = [];
  let casConflictId: string | null = null;
  let onPut: (() => void) | null = null;
  ClientSyncService.setTransportFactory(() => async (path, init = {}) => {
    const method = init.method || 'GET';
    if (method === 'GET') return Response.json({ success: true, clients: [...remote.values()], deletedIds });
    const id = decodeURIComponent(path.slice(1).split('?')[0]);
    if (method === 'PUT') {
      puts.push(id);
      onPut?.();
      const body = JSON.parse(String(init.body));
      if (deletedIds.includes(id)) return Response.json({ error: 'borrado' }, { status: 409 });
      if (id === casConflictId) return Response.json({ error: 'conflicto', client: remote.get(id) }, { status: 409 });
      const saved = { ...record(id, body.name, (remote.get(id)?.version ?? 0) + 1), phone: body.phone ?? '' };
      remote.set(id, saved);
      return Response.json({ success: true, client: saved });
    }
    return Response.json({ error: 'no' }, { status: 404 });
  });
  const proposal = (id: string, clientId: string, status: ProjectSimulation['syncStatus']): ProjectSimulation => ({
    ...structuredClone(BENCHMARK_PROJECT), id, clientId, organizationId: user.organizationId, syncServerUrl: serverUrl, version: 1, baseVersion: 1, syncStatus: status,
  });
  const reset = (projects: ProjectSimulation[], clients: ClientRecord[] = []) => {
    store.getState().setSyncSettings({ serverUrl, currentUser: user, authToken: 'synthetic', autoSyncEnabled: false, lastSyncTimestamp: null });
    store.setState({ clients, clientChanges: {}, clientDeletionQueue: [], clientSyncFeedback: null, projects });
  };
  try {
    // 1. A tombstone never advances a proposal's CAS base by inference: the project pull delivers the authoritative revision.
    remote = new Map();
    deletedIds = ['client-gone'];
    reset([proposal('p-synced', 'client-gone', 'synced'), proposal('p-pending', 'client-gone', 'pending')]);
    assert.equal((await store.getState().syncClientsWithServer()).success, true);
    const synced = store.getState().projects.find((p) => p.id === 'p-synced')!;
    assert.equal(synced.baseVersion, 1, 'Synced proposal keeps its last confirmed server version');
    assert.equal(synced.version, 1);
    const pending = store.getState().projects.find((p) => p.id === 'p-pending')!;
    assert.equal(pending.clientId, undefined, 'Unsynced proposal drops the dead link locally');
    assert.equal(pending.baseVersion, 1, 'Local work keeps its base so the server arbitrates with CAS');
    assert.equal(pending.syncStatus, 'pending');
    // 2. A client edited offline and deleted by a teammate is preserved as a deletion conflict.
    const local = record('client-edited', 'Cliente editado', 1);
    remote = new Map();
    deletedIds = ['client-edited'];
    reset([proposal('p-link', 'client-edited', 'pending')], [local]);
    assert.ok(store.getState().updateClientRecord('client-edited', { phone: '809-555-1234' }).ok);
    puts.length = 0;
    const result = await store.getState().syncClientsWithServer();
    assert.equal(result.success, false, 'The unresolved deletion is surfaced');
    assert.deepEqual(puts, [], 'A tombstoned id is never pushed');
    const kept = store.getState().clients.find((c) => c.id === 'client-edited');
    assert.ok(kept, 'Unsynced edits are not dropped');
    assert.equal(kept.phone, '809-555-1234');
    assert.equal(store.getState().clientChanges['client-edited'].serverDeleted, true);
    assert.match(store.getState().clientSyncFeedback ?? '', /pendientes/);
    assert.equal(store.getState().projects[0].clientId, undefined);
    // The conflict survives later passes.
    await store.getState().syncClientsWithServer();
    assert.ok(store.getState().clients.some((c) => c.id === 'client-edited'));
    // 2a. Keep local: recreated as a new client carrying the edits.
    store.getState().resolveClientConflict('client-edited', 'keep_local');
    assert.ok(!store.getState().clients.some((c) => c.id === 'client-edited'));
    assert.equal(store.getState().clientChanges['client-edited'], undefined);
    const recreated = store.getState().clients.find((c) => c.name === 'Cliente editado');
    assert.ok(recreated && recreated.id !== 'client-edited');
    assert.equal(recreated.phone, '809-555-1234');
    assert.equal(store.getState().clientChanges[recreated.id].baseVersion, 0);
    assert.deepEqual(clientContent(recreated).phone, '809-555-1234');
    assert.equal((await store.getState().syncClientsWithServer()).success, true);
    assert.ok(remote.has(recreated.id));
    // 2b. Accept the deletion: local copy discarded.
    remote = new Map();
    deletedIds = ['client-edited'];
    reset([], [local]);
    store.getState().updateClientRecord('client-edited', { phone: '809-555-9999' });
    await store.getState().syncClientsWithServer();
    store.getState().resolveClientConflict('client-edited', 'accept_server');
    assert.equal(store.getState().clients.length, 0);
    assert.deepEqual(store.getState().clientChanges, {});
    assert.equal((await store.getState().syncClientsWithServer()).success, true);
    // 2c. Clean (unedited) tombstoned clients still disappear silently.
    remote = new Map();
    deletedIds = ['client-clean'];
    reset([], [record('client-clean', 'Limpio', 1)]);
    assert.equal((await store.getState().syncClientsWithServer()).success, true);
    assert.equal(store.getState().clients.length, 0);
    // 2d. Edited while another client's PUT was in flight, after the deletion list was read: also a deletion conflict.
    remote = new Map([['client-slow', record('client-slow', 'Lento', 1)]]);
    deletedIds = ['client-late'];
    reset([], [record('client-slow', 'Lento', 1), record('client-late', 'Tardío', 1)]);
    store.getState().updateClientRecord('client-slow', { phone: '809-555-0001' });
    onPut = () => { onPut = null; store.getState().updateClientRecord('client-late', { phone: '809-555-0002' }); };
    const late = await store.getState().syncClientsWithServer();
    // The conflict appeared in the final reconciliation: the result and the message count it.
    assert.equal(late.success, false);
    assert.match(late.message, /^1 cliente/);
    assert.match(store.getState().clientSyncFeedback ?? '', /^1 cliente/);
    assert.equal(store.getState().clients.find((c) => c.id === 'client-late')?.phone, '809-555-0002');
    assert.equal(store.getState().clientChanges['client-late']?.serverDeleted, true);
    // 2e. Same race during a download-only pass (first setup): it is announced, but does not block.
    remote = new Map();
    deletedIds = ['client-late'];
    reset([], [record('client-late', 'Tardío', 1)]);
    store.getState().updateClientRecord('client-late', { phone: '809-555-0003' });
    assert.equal((await store.getState().syncClientsWithServer({ pullOnly: true })).success, true);
    assert.match(store.getState().clientSyncFeedback ?? '', /^1 cliente/);
    // 2f. A conflict the user resolves while the pass is still sending is no longer pending when it ends.
    remote = new Map([['client-slow', record('client-slow', 'Lento', 1)], ['client-solved', { ...record('client-solved', 'Servidor', 2) }]]);
    deletedIds = [];
    reset([], [record('client-slow', 'Lento', 1), record('client-solved', 'Local', 1)]);
    store.setState({ clientChanges: { 'client-solved': { revision: 'r', ownerId: user.id, baseVersion: 1, serverClient: record('client-solved', 'Servidor', 2) } } });
    store.getState().updateClientRecord('client-slow', { phone: '809-555-0004' });
    onPut = () => { onPut = null; store.getState().resolveClientConflict('client-solved', 'accept_server'); };
    const solved = await store.getState().syncClientsWithServer();
    assert.deepEqual([solved.success, store.getState().clientSyncFeedback], [true, null]);
    // 3. An unresolved CAS conflict followed by a teammate's deletion becomes a deletion conflict, never a silent loss.
    const base = record('client-cas', 'Cliente CAS', 1);
    const teammate = { ...record('client-cas', 'Cliente CAS', 2), phone: '809-000-0000', updatedAt: '2026-10-02T00:00:00.000Z' };
    remote = new Map([['client-cas', teammate]]);
    deletedIds = [];
    reset([], [base]);
    store.getState().updateClientRecord('client-cas', { phone: '809-555-4321' });
    puts.length = 0;
    casConflictId = 'client-cas';
    assert.equal((await store.getState().syncClientsWithServer()).success, false);
    casConflictId = null;
    assert.ok(store.getState().clientChanges['client-cas'].serverClient, 'The CAS conflict is recorded');
    remote = new Map();
    deletedIds = ['client-cas'];
    puts.length = 0;
    assert.equal((await store.getState().syncClientsWithServer()).success, false, 'The deletion conflict is surfaced');
    assert.deepEqual(puts, [], 'A tombstoned id is never pushed');
    const casKept = store.getState().clients.find((c) => c.id === 'client-cas');
    assert.ok(casKept, 'Local edits survive the tombstone');
    assert.equal(casKept.phone, '809-555-4321');
    assert.equal(store.getState().clientChanges['client-cas'].serverDeleted, true);
    assert.equal(store.getState().clientChanges['client-cas'].serverClient, undefined);
    await store.getState().syncClientsWithServer();
    assert.ok(store.getState().clients.some((c) => c.id === 'client-cas'), 'The deletion conflict survives later passes');
    store.getState().resolveClientConflict('client-cas', 'keep_local');
    const casCopy = store.getState().clients.find((c) => c.name === 'Cliente CAS');
    assert.ok(casCopy && casCopy.id !== 'client-cas' && casCopy.phone === '809-555-4321', 'Keep local recreates the client with the edits');
    assert.equal(store.getState().clientChanges[casCopy.id].baseVersion, 0);
    // 4. A teammate's retained pending edit is kept as a deletion conflict for its owner; the other account neither pushes nor resolves it.
    const other = { ...user, id: 'teammate', name: 'Otro', email: 'otro@example.invalid' };
    remote = new Map();
    deletedIds = ['client-foreign'];
    reset([], [record('client-foreign', 'Cliente ajeno', 1)]);
    assert.ok(store.getState().updateClientRecord('client-foreign', { phone: '809-555-7777' }).ok);
    assert.equal(store.getState().clientChanges['client-foreign'].ownerId, user.id);
    store.setState({ syncSettings: { ...store.getState().syncSettings, currentUser: other } });
    puts.length = 0;
    await store.getState().syncClientsWithServer();
    assert.deepEqual(puts, [], "Another account never uploads the owner's change");
    assert.ok(store.getState().clients.some((c) => c.id === 'client-foreign' && c.phone === '809-555-7777'), "The owner's edits are not lost");
    assert.equal(store.getState().clientChanges['client-foreign']?.serverDeleted, true, 'The tombstone is recorded for the retained change');
    store.getState().resolveClientConflict('client-foreign', 'accept_server');
    assert.ok(store.getState().clients.some((c) => c.id === 'client-foreign'), 'Another account cannot resolve the conflict');
    await store.getState().syncClientsWithServer();
    assert.ok(store.getState().clientChanges['client-foreign']?.serverDeleted, 'The conflict survives later passes');
    assert.equal(store.getState().clientSyncFeedback, null, "The active account is not alerted about another account's conflict");
    store.setState({ syncSettings: { ...store.getState().syncSettings, currentUser: user } });
    await store.getState().syncClientsWithServer();
    assert.match(store.getState().clientSyncFeedback ?? '', /pendientes/, 'The owner is alerted');
    assert.equal(store.getState().clientChanges['client-foreign'].serverDeleted, true, 'The owner sees the deletion conflict');
    assert.deepEqual(puts, [], 'The tombstoned id is never pushed');
  } finally {
    ClientSyncService.setTransportFactory(null);
  }
});

await section('CompanyBrandPage', async () => {
  const read = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8');
  const ORG = 'org-electsun-qa';
  /** Perfil confirmado: el servidor envió solo `sent`; el resto lo pone la marca de fábrica. */
  const shown = (sent: Partial<CompanyProfile>, version = 6): CompanyProfile => brandedOrganizationCompany({
    ...DEFAULT_LOCAL_COMPANY, ...sent, id: `org-company:${ORG}`, organizationId: ORG, organizationProfileVersion: version, organizationProfileFields: Object.keys(sent),
  });
  const finish = mustFinish('testCompanyBrandPage');
  async function run() {
    // Dinámico: el CSS de la página necesita `cssStub` ya registrado.
    const { CompanyCenterView } = await import('../components/companies/CompanyCenterView');
    // ── 1. Qué se guarda: la razón social y solo lo modificado ───────────────────────────────────────────────────────────
    const base = shown({ name: 'Electsun S.R.L.', rncOrId: '', phone: '809-000-0000', slogan: '' });
    let edits = editBrandField(base, {}, 'phone', '809-111-1111');
    assert.equal(pendingChanges(edits), 1);
    assert.deepEqual(brandSavePatch(base, edits), { name: 'Electsun S.R.L.', phone: '809-111-1111' }, 'lo que no se tocó sigue ausente en el servidor');
    edits = editBrandField(base, edits, 'phone', '809-000-0000');
    assert.equal(pendingChanges(edits), 0, 'volver al valor mostrado deja de ser un cambio');
    assert.deepEqual(brandSavePatch(base, editBrandField(base, {}, 'website', '')), { name: 'Electsun S.R.L.', website: '' }, 'vaciar un campo lo quita');
    assert.equal(editBrandField(base, {}, 'instagram', '@electsun').instagram, 'electsun', 'la @ la pone el campo');
    assert.ok(!(BRAND_FORM_FIELDS as readonly string[]).some((field) => /color/i.test(field)), 'sin colores de marca en el formulario');
    // ── 2. Restablecer: el valor integrado de Electsun ───────────────────────────────────────────────────────────────────
    assert.equal(canRestoreField(base, {}, 'email'), false, 'un campo ausente en el servidor ya es el de fábrica');
    assert.equal(canRestoreField(base, {}, 'phone'), true);
    assert.equal(canRestoreField(base, {}, 'slogan'), true, 'un campo que ADMIN quitó se puede restablecer');
    const restoredPhone = editBrandField(base, {}, 'phone', factoryBrandValue('phone')!);
    assert.deepEqual(brandSavePatch(base, restoredPhone), { name: 'Electsun S.R.L.', phone: ELECTSUN_BUILT_IN_BRAND.phone });
    for (const field of ['rncOrId', 'signatureSealBase64', 'defaultPaymentTerms'] as const) {
      assert.equal(factoryBrandValue(field), undefined, `${field}: sin valor de fábrica`);
      assert.equal(canRestoreField(base, { [field]: 'x' }, field), false);
    }
    const custom = shown({ name: 'Otra razón', rncOrId: '1-00-00000-1', logoBase64: 'data:image/png;base64,AAAA', defaultPaymentTerms: 'Contado', signatureSealBase64: 'data:image/png;base64,BBBB' });
    const restored = brandSavePatch(custom, restoreBrandValues(custom, { rncOrId: '1-00-00000-2' }));
    assert.deepEqual(restored, { name: 'Electsun S.R.L.', rncOrId: '1-00-00000-2', logoBase64: ELECTSUN_BUILT_IN_BRAND.logoBase64 }, 'restaurar no toca el RNC, el sello ni las condiciones');
    assert.ok(ELECTSUN_BUILT_IN_BRAND.logoBase64.length < 2_800_000 && /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(ELECTSUN_BUILT_IN_BRAND.logoBase64), 'la API acepta el logo de fábrica');
    assert.equal(editBrandField(base, {}, 'address', 'Calle 1\n  Local 2').address, 'Calle 1 Local 2', 'la dirección se imprime en una línea: un salto pegado es un espacio');
    // Marca de agua: el PDF imprime el emblema si está vacía, así que no se ofrece quitarla ni se presenta como ausente.
    const printed = renderToStaticMarkup(createElement(PDFWatermark, { customWatermarkBase64: companyDocumentSnapshot(shown({ name: 'Electsun S.R.L.', watermarkLogoBase64: '' })).watermarkLogoBase64 }));
    assert.ok(printed.includes(ELECTSUN_BUILT_IN_BRAND.watermarkLogoBase64), 'lo que imprime el PDF con la marca de agua vacía');
    const noWatermark = shown({ name: 'Electsun S.R.L.', watermarkLogoBase64: '' });
    assert.equal(brandFormValue(noWatermark, {}, 'watermarkLogoBase64'), ELECTSUN_BUILT_IN_BRAND.watermarkLogoBase64, 'la página enseña lo que se imprime');
    assert.equal(canRestoreField(noWatermark, {}, 'watermarkLogoBase64'), false);
    assert.equal(pendingChanges(restoreBrandValues(noWatermark, {})), 0);
    assert.deepEqual([canRemoveImage('logoBase64'), canRemoveImage('signatureSealBase64'), canRemoveImage('watermarkLogoBase64')], [true, true, false]);
    // ── 3. Quién edita ───────────────────────────────────────────────────────────────────────────────────────────────────
    const denied = (reason: Parameters<typeof restrictionText>[0]) => ({ ok: false as const, reason, message: '' });
    const user = { id: 'u', name: 'QA', email: 'qa@example.test', role: 'ADMIN' as const, organizationId: ORG };
    const allowed = { ok: true as const, serverUrl: '', token: 't', user };
    assert.deepEqual(brandPageMode({ role: 'ADMIN', access: allowed, version: 6 }), { mode: 'edit' });
    assert.deepEqual(brandPageMode({ role: 'ADMIN', access: allowed, version: undefined }), { mode: 'locked', reason: 'not_synced' });
    for (const reason of ['offline', 'reauth_required', 'client_outdated'] as const)
      assert.deepEqual(brandPageMode({ role: 'ADMIN', access: denied(reason), version: 6 }), { mode: 'locked', reason }, `ADMIN ${reason}: el formulario sigue a la vista, sin editar`);
    for (const role of ['EDITOR', 'LECTOR', 'VIEWER', undefined] as const)
      assert.equal(brandPageMode({ role, access: allowed, version: 6 }).mode, 'read', `${role}: consulta`);
    // ── 4. Otro ADMIN guardó antes: los cambios propios se conservan sobre lo nuevo y se dice qué coincide ───────────────
    const later = shown({ name: 'Electsun S.R.L.', rncOrId: '', phone: '809-222-2222', email: 'nuevo@example.test', slogan: '' }, 7);
    const mine = { phone: '809-111-1111', slogan: 'Otro lema' };
    assert.deepEqual(rebaseBrandEdits(base, later, mine), { edits: mine, overlapping: ['phone'] });
    assert.deepEqual(rebaseBrandEdits(base, later, { phone: '809-222-2222' }), { edits: {}, overlapping: [] }, 'el mismo cambio ya no está pendiente');
    // ── 5. Guardado con CAS a través del store, con la API sintética ─────────────────────────────────────────────────────
    const originals = { profile: CompanyService.profile, saveProfile: CompanyService.saveProfile };
    const server = { version: 6, profile: { name: 'Electsun S.R.L.', rncOrId: '', phone: '809-000-0000' } as Partial<CompanyProfile> };
    const sent: unknown[] = [];
    CompanyService.profile = async () => ({ success: true, organizationId: ORG, version: server.version, profile: { ...server.profile } });
    CompanyService.saveProfile = async (_server, _token, profile, baseVersion) => {
      sent.push({ profile, baseVersion });
      if (baseVersion !== server.version) return { success: false, status: 409, error: 'Otra persona modificó la empresa. Recarga y revisa antes de guardar.' };
      server.version++;
      Object.assign(server.profile, profile);
      return { success: true, organizationId: ORG, version: server.version, profile: { ...server.profile } };
    };
    const signIn = (role: 'ADMIN' | 'EDITOR' | 'LECTOR') => store.getState().setSyncSettings({ serverUrl: 'https://brand-page.invalid', authToken: `token-${role}`, autoSyncEnabled: false, currentUser: { id: `u-${role}`, name: `Persona ${role}`, email: `${role.toLowerCase()}@example.test`, role, organizationId: ORG, organizationName: 'Electsun S.R.L.' } });
    const current = () => { const found = store.getState().companies.find((company) => company.organizationId === ORG); return found && brandedOrganizationCompany(found); };
    const deps = { save: (patch: Partial<CompanyProfile>, version: number) => store.getState().saveOrganizationCompanyProfile(patch, version), refresh: () => store.getState().syncOrganizationCompanyProfile(), current };
    try {
      signIn('ADMIN');
      await store.getState().syncOrganizationCompanyProfile();
      const first = current()!;
      const saved = await saveBrandEdits(first, { phone: '809-111-1111' }, deps);
      assert.equal(saved.status, 'saved');
      assert.deepEqual(sent, [{ profile: { name: 'Electsun S.R.L.', phone: '809-111-1111' }, baseVersion: 6 }]);
      assert.equal(current()!.organizationProfileVersion, 7);
      assert.equal(current()!.website, ELECTSUN_BUILT_IN_BRAND.website, 'lo ausente sigue a la marca');
      // Otra persona guarda la versión 8 mientras se edita la 7.
      const stale = current()!;
      server.version = 8; server.profile.phone = '809-888-8888'; server.profile.address = 'Dirección nueva';
      const conflict = await saveBrandEdits(stale, { phone: '809-999-9999', slogan: 'Mi lema' }, deps);
      assert.equal(conflict.status, 'conflict');
      assert.ok(conflict.status === 'conflict' && conflict.base.organizationProfileVersion === 8 && conflict.base.address === 'Dirección nueva');
      assert.ok(conflict.status === 'conflict' && conflict.overlapping.join() === 'phone' && conflict.edits.phone === '809-999-9999' && conflict.edits.slogan === 'Mi lema');
      assert.equal(server.profile.phone, '809-888-8888', 'el conflicto no pisa lo del otro');
      const retry = conflict.status === 'conflict' ? await saveBrandEdits(conflict.base, conflict.edits, deps) : conflict;
      assert.equal(retry.status, 'saved', 'revisado, se guarda sobre la versión nueva');
      assert.equal(server.profile.address, 'Dirección nueva');
      const sentBefore = sent.length;
      assert.equal((await saveBrandEdits(current()!, { name: '   ' }, deps)).status, 'error', 'la razón social es obligatoria');
      assert.equal(sent.length, sentBefore, 'y no llega a la API');
      CompanyService.saveProfile = async () => ({ success: false, status: 500, error: 'Fallo QA' });
      assert.deepEqual(await saveBrandEdits(current()!, { phone: '1' }, deps), { status: 'error', error: 'Fallo QA' });
      // Sin respuesta del servidor: mensaje en español y marcado como inalcanzable, por la red real de `CompanyService`.
      const realFetch = globalThis.fetch;
      Object.assign(CompanyService, originals);
      globalThis.fetch = async () => { throw new TypeError('Failed to fetch'); };
      try {
        const offline = await saveBrandEdits(current()!, { phone: '1' }, deps);
        assert.equal(offline.status, 'error');
        assert.ok(offline.status === 'error' && offline.reason === 'unreachable' && /^No hay conexión con el servidor/.test(offline.error), JSON.stringify(offline));
      } finally { globalThis.fetch = realFetch; }
      CompanyService.profile = async () => ({ success: true, organizationId: ORG, version: server.version, profile: { ...server.profile } });
      // La respuesta se perdió pero el servidor sí guardó: no es un conflicto con otra persona.
      CompanyService.saveProfile = async (_server, _token, profile) => { server.version++; Object.assign(server.profile, profile); return { success: false, error: 'El servidor tardó' }; };
      assert.equal((await saveBrandEdits(current()!, { slogan: 'Guardado sin respuesta' }, deps)).status, 'saved');
      // La sesión expira durante el guardado: el motivo es la sesión, con el texto común.
      CompanyService.saveProfile = async () => {
        store.setState((s) => ({ syncSettings: { ...s.syncSettings, authToken: null } }));
        return { success: false, status: 401, error: 'Sesión no válida o expirada' };
      };
      const expired = await saveBrandEdits(current()!, { phone: '1' }, deps);
      assert.deepEqual(expired, { status: 'error', reason: 'session', error: restrictionText('reauth_required', 'guardar la empresa compartida').message });
      signIn('ADMIN');
      // ── 6. Lo que pinta cada rol ─────────────────────────────────────────────────────────────────────────────────────
      const paint = () => { const initial = store.getInitialState(); Object.assign(initial, store.getState()); return renderToStaticMarkup(createElement(CompanyCenterView)); };
      const admin = paint();
      assert.match(admin, /aria-current="page"[^>]*>.*?Empresa y marca/);
      assert.ok(admin.includes('Cuentas del equipo') && admin.includes('Persona ADMIN') && admin.includes('Administrador'));
      for (const text of ['Identidad', 'Contacto', 'Marca', 'Cotizaciones', 'Nombre comercial', 'Razón social', 'Logo para fondo claro', 'Logo para fondo oscuro', 'Sello o firma', 'Marca de agua', 'Lema', 'Condiciones de pago predeterminadas', 'Restaurar valores de Electsun', 'Vista previa', 'Tema del PDF: Electsun Oficial', 'Descartar', 'Guardar cambios'])
        assert.ok(admin.includes(text), `ADMIN: ${text}`);
      assert.match(admin, /placeholder="Sin RNC: no se imprime"/);
      assert.ok(admin.includes('Quitar logo para fondo claro') && !admin.includes('Quitar marca de agua') && !admin.includes('Sin marca de agua'), 'no se ofrece quitar lo que el PDF sigue imprimiendo');
      assert.match(admin, /<textarea[^>]*id="cb-address"[^>]*rows="2"/, 'la dirección larga se ve entera');
      assert.ok(!/type="color"/.test(admin), 'sin selectores de color');
      assert.ok(!admin.includes('membrete local'), 'el emisor vigente es el de la organización');
      // Un membrete local de una versión anterior que siga activo se dice y se puede dejar de usar.
      const localId = 'comp-antiguo';
      store.setState((s) => ({ companies: [...s.companies, { ...DEFAULT_LOCAL_COMPANY, id: localId, name: 'Membrete antiguo', commercialName: 'Membrete antiguo', isDefault: false }] }));
      store.getState().setActiveCompany(localId);
      assert.match(paint(), /usan el membrete local «Membrete antiguo»[\s\S]*Usar estos datos/);
      store.getState().setActiveCompany(current()!.id);
      for (const role of ['EDITOR', 'LECTOR'] as const) {
        signIn(role);
        await store.getState().syncOrganizationCompanyProfile();
        const html = paint();
        assert.ok(html.includes('Mi cuenta') && !html.includes('Cuentas del equipo'), `${role}: la segunda pestaña es «Mi cuenta»`);
        assert.ok(!/<(input|textarea|form)\b/.test(html) && !html.includes('Guardar cambios') && !html.includes('Reemplazar'), `${role}: solo lectura`);
        assert.ok(html.includes('Sin RNC · no se imprime') && html.includes('Solo un administrador modifica la marca.'));
      }
    } finally {
      Object.assign(CompanyService, originals);
    }
    // ── 7. Imágenes ──────────────────────────────────────────────────────────────────────────────────────────────────────
    const REJECTED = 'Usa una imagen PNG, JPEG o WebP de hasta 2 MB.';
    const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4];
    const file = (content: number[] | string, type: string, name = 'logo.png') => new File([typeof content === 'string' ? content : new Uint8Array(content)], name, { type });
    assert.equal((await readBrandImage(file('<html><script>1</script></html>', 'image/png'))).error, REJECTED, 'HTML renombrado a .png');
    assert.equal((await readBrandImage(file('<svg xmlns="http://www.w3.org/2000/svg"/>', 'image/svg+xml', 'logo.svg'))).error, REJECTED);
    assert.equal((await readBrandImage(file('%PDF-1.7 x', 'image/png'))).error, REJECTED);
    assert.equal((await readBrandImage(file('', 'image/png'))).error, REJECTED);
    assert.equal((await readBrandImage(new File([new Uint8Array(png), new Uint8Array(2 * 1024 * 1024)], 'grande.png', { type: 'image/png' }))).error, REJECTED);
    assert.deepEqual(await readBrandImage(file(png, 'image/png')), { dataUrl: `data:image/png;base64,${Buffer.from(png).toString('base64')}` });
    assert.match((await readBrandImage(file([0xff, 0xd8, 0xff, 0xe0, 1, 2], 'image/png'))).dataUrl!, /^data:image\/jpeg;base64,/, 'con el tipo real de sus bytes');
    // Cada imagen tiene su turno: elegir otra, quitarla o restablecerla invalida solo las lecturas anteriores de ese campo.
    const reads = createImageReads();
    const oldLogo = reads.start('logoBase64'), seal = reads.start('signatureSealBase64'), newLogo = reads.start('logoBase64');
    assert.deepEqual([oldLogo(), newLogo(), seal()], [false, true, true]);
    reads.cancel('logoBase64');
    assert.deepEqual([newLogo(), seal()], [false, true]);
    reads.cancel();
    assert.equal(seal(), false);
    // ── 7b. La vista previa enseña cada dato donde lo imprime el PDF ─────────────────────────────────────────────────────
    const preview = (company: CompanyProfile) => renderToStaticMarkup(createElement(CompanyBrandPreview, { company }));
    const block = (html: string, id: string) => html.split(`data-testid="brand-preview-${id}"`)[1].split('data-testid=')[0];
    const contact = shown({ name: 'Electsun S.R.L.', rncOrId: '1-00-00000-1', phone: '809-111-1111', email: 'ventas@example.test', website: 'web.example', instagram: 'qa', address: 'Av. Uno 10 | Piso 2', slogan: 'Lema QA' });
    const withLogo = preview(contact);
    assert.ok(block(withLogo, 'header').includes('Av. Uno 10 | Piso 2') && !/809-111-1111|ventas@|@qa/.test(block(withLogo, 'header')), 'pie de las páginas: la dirección');
    for (const text of ['809-111-1111', 'web.example', '@qa', 'Av. Uno 10']) assert.ok(block(withLogo, 'cover').includes(text), `portada: ${text}`);
    assert.ok(!/Piso 2|ventas@|Lema QA/.test(block(withLogo, 'cover')), 'la portada corta la dirección y no lleva correo; con logo, tampoco el lema');
    for (const text of ['ELECTSUN SRL', 'RNC: 1-00-00000-1', 'ventas@example.test']) assert.ok(block(withLogo, 'quote').includes(text), `cotización: ${text}`);
    assert.ok(!block(withLogo, 'quote').includes('Electsun S.R.L.'), 'la razón social que es el mismo nombre no se repite');
    assert.ok(block(preview({ ...contact, name: 'Otra Razón S.R.L.' }), 'quote').includes('Otra Razón S.R.L.'));
    assert.ok(!block(preview({ ...contact, name: 'Otra Razón S.R.L.', rncOrId: '' }), 'quote').includes('Otra Razón'), 'sin RNC, solo el nombre comercial');
    const withoutLogo = preview({ ...contact, logoBase64: '', logoOnDarkBase64: undefined });
    for (const id of ['header', 'cover']) assert.ok(block(withoutLogo, id).includes('ELECTSUN SRL') && block(withoutLogo, id).includes('Lema QA'), `${id}: sin logo, el nombre y el lema`);
    // ── 8. Sin multiempresa en la interfaz ───────────────────────────────────────────────────────────────────────────────
    const ui = ['CompanyCenterView', 'CompanyBrandPage', 'CompanyBrandPreview', 'accounts/AccountsPage', 'accounts/AccountFormDialogs', 'accounts/MyAccountCard'].map((name) => read(`../components/companies/${name}.tsx`)).join('\n');
    assert.ok(!/switchOrganization|acceptInvitation|CompanyService\.(create|list|invit)|addCompany|deleteCompany\b|nvitaci|otras empresas/.test(ui), 'ni cambiar, crear o unirse a organizaciones, ni membretes locales');
    const css = read('../components/companies/company-center.css');
    for (const dead of ['cc-section', 'cc-form', 'cc-status', 'cc-subtitle', 'company-field-wide', 'company-field-hint', 'company-fields', 'cc-actions', 'cc-inline', 'cc-notice', 'cc-error', 'cc-table-cards', 'cc-member-form', 'cc-org-head']) assert.ok(!css.includes(`.${dead}`), `CSS sin uso: ${dead}`);
    assert.match(read('../components/companies/CompanyCenterView.tsx'), /<AccountsPage key=\{owner\} registerLeaveGuard=\{registerLeaveGuard\}/, 'la segunda página también protege lo que está a medias');
    finish();
  }
  await run();
});

await section('ElectsunBrand', async () => {
  const store = useSimulationStore;
  const s = () => store.getState();
  const initial = s();
  const originalProfile = CompanyService.profile;
  const factory: CompanyProfile = { ...DEFAULT_LOCAL_COMPANY };
  const signedOut = (patch: Record<string, unknown> = {}) => store.setState({
    companies: [{ ...factory }], activeCompanyId: factory.id, projects: [], activeProjectId: '', documentTemplatesByCompany: {},
    syncSettings: { ...initial.syncSettings, currentUser: null, authToken: null, autoSyncEnabled: false }, ...patch,
  });
  const signIn = async (profile: Partial<CompanyProfile>, version = 1) => {
    store.setState({ syncSettings: { ...s().syncSettings, serverUrl: 'https://brand.invalid', authToken: 'synthetic-only', autoSyncEnabled: false,
      currentUser: { id: 'qa-user', name: 'QA', email: 'qa@example.test', role: 'ADMIN', organizationId: 'org-qa' } } });
    CompanyService.profile = async () => ({ success: true, organizationId: 'org-qa', version, profile: structuredClone(profile) });
    assert.equal((await s().syncOrganizationCompanyProfile()).success, true);
  };
  const tick = () => new Promise((resolve) => setTimeout(resolve, 5));
  const issuerFields = (p: ProjectSimulation) => {
    const c = p.customization || {};
    return { name: c.companyName, phone: c.companyPhone, email: c.companyEmail, rnc: c.companyRnc, footer: c.companyFooterText, website: c.companyWebsite,
      instagram: c.companyInstagram, slogan: c.companySlogan, cover: c.coverLogoBase64, header: c.headerLogoBase64, web: c.webHeaderLogoBase64, watermark: c.watermarkLogoBase64 };
  };
  const ELECTSUN_ISSUER = {
    name: 'ELECTSUN SRL', phone: '+1 (809) 378-6590', email: 'info@electsun.com.do', rnc: '', footer: ELECTSUN_BUILT_IN_BRAND.address, website: 'electsun.net',
    instagram: 'Electsunrd', slogan: 'El sol a tu favor', cover: ELECTSUN_LOGO_COLOR_BASE64, header: ELECTSUN_LOGO_WHITE_BASE64, web: ELECTSUN_LOGO_COLOR_BASE64,
    watermark: ELECTSUN_EMBLEM_WATERMARK_BASE64,
  };
  const textOf = (key: string, project: ProjectSimulation) => resolveDocumentText(key, project, documentTextContextFor(s(), project, 'legacy'));
  try {
    // 1. Instalación nueva, sin sesión: el emisor activo y las propuestas nuevas son Electsun, no «Mi empresa».
    signedOut();
    assert.equal(s().getActiveCompany().name, 'Electsun S.R.L.');
    assert.equal(s().getActiveCompany().commercialName, 'ELECTSUN SRL');
    assert.equal(s().getActiveCompany(), s().getActiveCompany(), 'misma referencia: los selectores comparan por identidad');
    assert.deepEqual(s().companies.map((c) => c.name), ['Mi empresa'], 'los membretes guardados no se reescriben');
    s().createNewProject('Cliente sin sesión');
    const offline = s().getActiveProject();
    assert.deepEqual(issuerFields(offline), ELECTSUN_ISSUER);
    assert.equal(offline.companyProfileId, factory.id);
    assert.deepEqual([textOf('company.name', offline).text, textOf('company.name', offline).isCustomized], ['ELECTSUN SRL', false]);
    assert.equal(textOf('company.phone', offline).text, '+1 (809) 378-6590');
    assert.equal(documentLogo(offline.customization!, 'header'), ELECTSUN_LOGO_WHITE_BASE64, 'banda de color: logo blanco');
    assert.equal(documentLogo(offline.customization!, 'cover'), ELECTSUN_LOGO_COLOR_BASE64, 'portada: logo a color');
    assert.equal(webHeaderLogo(offline.customization!), ELECTSUN_LOGO_COLOR_BASE64, 'visor web (fondo blanco): logo a color');
    // La cabecera y la portada del PDF, renderizadas de verdad.
    const theme = PDF_COLOR_THEMES[0];
    const summary = s().getFinancialSummary();
    const company = s().companies[0];
    const within = (child: React.ReactElement) => renderToStaticMarkup(React.createElement(DocumentEditorProvider, { project: offline, summary, currentDateStr: '11 dic', company, children: child }));
    const header = within(React.createElement(PDFHeaderBanner, { activeTheme: theme, projectId: offline.client.projectId, clientName: offline.client.name, systemCapacityKWp: 10, location: 'QA', currentDateStr: '11 dic', pageTitle: 'QA', customization: offline.customization }));
    assert.ok(header.includes(`src="${ELECTSUN_LOGO_WHITE_BASE64}"`) && !header.includes('Mi empresa'));
    const cover = within(React.createElement(PDFCoverPage, { project: offline, summary, activeTheme: theme, currentDateStr: '11 dic' }));
    assert.ok(cover.includes(`src="${ELECTSUN_LOGO_COLOR_BASE64}"`) && cover.includes('+1 (809) 378-6590') && !cover.includes('Mi empresa'));
    // Cotización nueva y conversión desde la propuesta: emisor Electsun (razón social con el RNC) y logo a color.
    const quotationIssuer = issuerFromCompany(newDocumentCompany(s()));
    assert.deepEqual(quotationIssuer, { name: 'Electsun S.R.L.', taxId: '', address: ELECTSUN_BUILT_IN_BRAND.address, phone: '+1 (809) 378-6590', email: 'info@electsun.com.do', website: 'electsun.net', logo: ELECTSUN_LOGO_COLOR_BASE64 });
    assert.equal(proposalConversionContext(s(), offline.companyProfileId).company?.name, 'Electsun S.R.L.');
    // Borrador de IA nuevo y propuesta creada por el asistente de la app: la misma marca.
    await tick();
    const aiDraft: ExtractedInvoiceData = { clientName: 'Cliente IA', monthlyConsumptionKWh: Array(12).fill(1000), distributor: 'EDEESTE', tariffCode: 'BTD', annualConsumptionKWh: 12000, averageMonthlyKWh: 1000, confidenceScore: 1 };
    const built = buildProjectFromDraft(s(), aiDraft, true);
    assert.ok('project' in built);
    if ('project' in built) {
      assert.deepEqual(issuerFields(built.project), ELECTSUN_ISSUER);
      assert.equal(built.project.companyProfileId, factory.id);
    }
    store.setState({ appAssistantEnabled: true, agentPolicy: { ...DEFAULT_AGENT_POLICY, internal: { read: 'allow', draft: 'allow', guarded: 'allow' }, appAssistantProfile: 'live-edit' } });
    const before = new Set(s().projects.map((p) => p.id));
    const created = await executeAssistantToolset({ name: 'create_proposal', args: { clientName: 'Del asistente', distributor: 'EDENORTE', tariffCode: 'BTS1', averageMonthlyKWh: 700 } },
      { source: 'app-assistant', owner: assistantOwner(), turnId: 'turn-brand', callId: 'c1' });
    const fromAssistant = s().projects.find((p) => !before.has(p.id));
    assert.ok(fromAssistant, `el asistente creó la propuesta: ${JSON.stringify(created).slice(0, 300)}`);
    assert.deepEqual(issuerFields(fromAssistant!), ELECTSUN_ISSUER);
    // 2. Mismos parámetros en línea: con el perfil del servidor igual a la marca, la propuesta nueva sale idéntica.
    signedOut();
    await signIn(ELECTSUN_COMPANY_PROFILE);
    await tick();
    s().createNewProject('Cliente en línea');
    const online = s().getActiveProject();
    assert.deepEqual(issuerFields(online), issuerFields(offline), 'en línea y sin conexión: los mismos datos y logos');
    assert.equal(online.companyProfileId, 'org-company:org-qa');
    // 3. Resolución campo a campo: lo enviado manda, lo ausente es de fábrica, lo vacío se quitó.
    signedOut();
    await signIn({ name: 'Electsun S.R.L.', rncOrId: '1-31-00000-9', phone: '809-111-2222', email: '', logoBase64: 'data:image/png;base64,T1JH' });
    const brand = s().getActiveCompany();
    assert.equal(brand.phone, '809-111-2222', 'enviado: manda el servidor');
    assert.equal(brand.email, '', 'vacío: ADMIN lo quitó, no vuelve el de fábrica');
    assert.equal(brand.rncOrId, '1-31-00000-9');
    assert.equal(brand.commercialName, 'ELECTSUN SRL', 'ausente: el de fábrica');
    assert.equal(brand.website, 'electsun.net');
    assert.equal(brand.slogan, 'El sol a tu favor');
    assert.equal(brand.logoBase64, 'data:image/png;base64,T1JH');
    assert.equal(brand.logoOnDarkBase64, undefined, 'con un logo propio no se usa el blanco de Electsun');
    const stored = s().companies.find((c) => c.organizationId)!;
    assert.deepEqual([...stored.organizationProfileFields!].sort(), ['email', 'logoBase64', 'name', 'phone', 'rncOrId']);
    assert.equal(stored.commercialName, '', 'el membrete guardado es el del servidor (la marca se resuelve al leerlo)');
    await tick();
    s().createNewProject('Logo propio');
    const custom = s().getActiveProject().customization!;
    assert.deepEqual([custom.headerLogoBase64, custom.coverLogoBase64, custom.companyEmail, custom.companyPhone], ['data:image/png;base64,T1JH', 'data:image/png;base64,T1JH', '', '809-111-2222']);
    await signIn({ name: 'Electsun S.R.L.', rncOrId: '', logoBase64: '' }, 2);
    assert.deepEqual([s().getActiveCompany().logoBase64, s().getActiveCompany().logoOnDarkBase64], ['', undefined], 'logo quitado: sin logo');
    await signIn({ name: 'Electsun S.R.L.', rncOrId: '', logoBase64: ELECTSUN_LOGO_COLOR_BASE64 }, 3);
    assert.equal(s().getActiveCompany().logoOnDarkBase64, ELECTSUN_LOGO_WHITE_BASE64, 'el logo de fábrica trae su versión blanca');
    // Un perfil aplicado por una versión anterior (sin la lista de campos): lo que nunca llegó es de fábrica, lo vacío se respeta,
    // y la siguiente sincronización lo vuelve a aplicar aunque la versión sea la misma.
    const legacy: CompanyProfile = { ...DEFAULT_LOCAL_COMPANY, name: 'Electsun S.R.L.', id: 'org-company:org-qa', organizationId: 'org-qa', organizationProfileVersion: 7 };
    const legacyBrand = brandedOrganizationCompany(legacy);
    assert.deepEqual([legacyBrand.logoBase64, legacyBrand.slogan, legacyBrand.phone, legacyBrand.logoOnDarkBase64], [ELECTSUN_LOGO_COLOR_BASE64, 'El sol a tu favor', '', ELECTSUN_LOGO_WHITE_BASE64]);
    store.setState({ companies: [legacy, { ...factory, isDefault: false }], activeCompanyId: legacy.id });
    await signIn({ name: 'Electsun S.R.L.', rncOrId: '', phone: '809-333-4444' }, 7);
    assert.deepEqual(s().companies.find((c) => c.organizationId)!.organizationProfileFields, ['name', 'rncOrId', 'phone']);
    assert.equal(s().getActiveCompany().email, 'info@electsun.com.do');
    // 4. Membrete local de fábrica activo con la organización ya sincronizada: la marca de la organización, ligada a ella.
    store.setState({ activeCompanyId: factory.id });
    assert.equal(s().getActiveCompany().id, 'org-company:org-qa');
    await tick();
    s().createNewProject('Activo de fábrica');
    assert.equal(s().getActiveProject().companyProfileId, 'org-company:org-qa');
    assert.equal(s().getActiveProject().customization?.companyPhone, '809-333-4444');
    // 5. Un membrete local configurado se usa tal cual (sin la marca ni el logo blanco).
    const local: CompanyProfile = { ...factory, id: 'comp-local', isDefault: false, name: 'Solar Caribe SRL', phone: '809-000-0002', logoBase64: 'data:image/png;base64,TE9D' };
    signedOut({ companies: [{ ...factory }, local], activeCompanyId: local.id });
    assert.equal(s().getActiveCompany(), s().companies[1]);
    assert.equal(resolveIssuerCompany(s()), local);
    await tick();
    s().createNewProject('Local');
    assert.deepEqual([s().getActiveProject().customization?.companyName, s().getActiveProject().customization?.headerLogoBase64], ['Solar Caribe SRL', 'data:image/png;base64,TE9D']);
    assert.equal(issuerCompanyForProposal(s(), local.id), local);
    // 6. «Mi empresa» guardado nunca se imprime: sigue al membrete de la propuesta y, si no hay otro, a Electsun. Antes quedaba
    // congelado fuera del local de fábrica sin configurar; lo cambia la decisión del usuario (2026-12-11).
    // La copia sin marca que hacía el membrete de fábrica sin configurar (todo vacío salvo el nombre).
    const saved = (companyProfileId: string, companyName = 'Mi empresa'): ProjectSimulation => ({ ...offline, companyProfileId, customization: { ...offline.customization, companyName,
      companyPhone: '', companyEmail: '', companyRnc: '', companyFooterText: '', companyWebsite: '', companyInstagram: '', companySlogan: '', coverLogoBase64: '', headerLogoBase64: '', webHeaderLogoBase64: '', watermarkLogoBase64: '' } });
    signedOut();
    const placeholder = saved(factory.id);
    assert.deepEqual([textOf('company.name', placeholder).text, textOf('company.name', placeholder).isCustomized], ['ELECTSUN SRL', false]);
    assert.equal(textOf('company.phone', placeholder).text, '', 'los demás datos guardados se respetan');
    assert.equal(placeholder.customization?.companyName, 'Mi empresa', 'sin reescribir lo guardado');
    signedOut({ companies: [{ ...factory }, local] });
    assert.equal(textOf('company.name', saved(local.id)).text, 'Solar Caribe SRL', 'en otro membrete: el nombre de ese membrete');
    signedOut({ companies: [{ ...factory, name: 'Acme Solar' }] });
    assert.equal(textOf('company.name', saved(factory.id)).text, 'Acme Solar', 'el de fábrica ya configurado: su nombre');
    signedOut();
    await signIn({ name: 'Electsun S.R.L.', commercialName: 'ELECTSUN SRL', rncOrId: '' });
    assert.equal(textOf('company.name', saved(factory.id)).text, 'ELECTSUN SRL', 'con la organización: su nombre');
    assert.equal(textOf('company.name', saved('org-company:org-qa')).text, 'ELECTSUN SRL', 'en el membrete de la organización: su nombre');
    assert.equal(issuerCompanyForProposal(s(), factory.id).id, 'org-company:org-qa');
    // 7. Los demás datos: «sin configurar» se decide con evidencia, nunca solo por el id ni por un nombre histórico.
    // 7.1 Membrete borrado o propuesta con otros datos: «Mi empresa» tampoco se conserva (decisión del usuario, 2026-12-11);
    // el teléfono guardado, sí.
    const acmeSaved: ProjectSimulation = { ...offline, companyProfileId: factory.id, customization: { ...offline.customization, companyName: 'Mi empresa', companyPhone: '809-000-0004', coverLogoBase64: 'data:image/png;base64,QUNNRQ==' } };
    const factoryCopy: ProjectSimulation = { ...offline, companyProfileId: factory.id, customization: { ...offline.customization, companyName: 'Mi empresa', companyPhone: '', companyEmail: '', companyRnc: '', companyFooterText: '', companyWebsite: '', companyInstagram: '', companySlogan: '', coverLogoBase64: '', headerLogoBase64: '', webHeaderLogoBase64: '', watermarkLogoBase64: '' } };
    const orgOnly = s().companies.filter((c) => c.organizationId);
    store.setState({ companies: orgOnly, activeCompanyId: orgOnly[0].id });
    assert.equal(textOf('company.name', acmeSaved).text, 'ELECTSUN SRL', 'membrete borrado: el de la organización');
    assert.equal(textOf('company.phone', acmeSaved).text, '809-000-0004');
    assert.equal(textOf('company.name', factoryCopy).text, 'ELECTSUN SRL');
    store.setState({ companies: [...orgOnly, { ...factory, isDefault: false }] });
    assert.equal(textOf('company.name', acmeSaved).text, 'ELECTSUN SRL', 'con otros datos guardados, también');
    assert.equal(textOf('company.name', factoryCopy).text, 'ELECTSUN SRL');
    // 7.2 El de fábrica configurado («Acme Solar»/«Acme») con una plantilla que dice «Mi empresa»: la propuesta nueva
    // nace con el nombre del membrete (antes copiaba el marcador; decisión del usuario, 2026-12-11).
    const acme: CompanyProfile = { ...factory, name: 'Acme Solar', commercialName: 'Acme' };
    signedOut({ companies: [acme], documentTemplatesByCompany: { [factory.id]: { companyName: 'Mi empresa' } } });
    await tick();
    s().createNewProject('Acme con plantilla');
    assert.equal(s().getActiveProject().customization?.companyName, 'Acme');
    // 7.3 Un nombre histórico no basta: razón social sembrada pero nombre comercial, teléfono y logo propios → se usa lo suyo.
    const caribe: CompanyProfile = { ...factory, name: 'Electsun Dominicana S.R.L.', commercialName: 'Solar Caribe', phone: '809-000-0005', logoBase64: 'data:image/png;base64,Q0FSSUJF' };
    signedOut({ companies: [caribe] });
    assert.equal(s().getActiveCompany().commercialName, 'Solar Caribe');
    await tick();
    s().createNewProject('Caribe');
    assert.deepEqual([s().getActiveProject().customization?.companyName, s().getActiveProject().customization?.companyPhone, s().getActiveProject().customization?.headerLogoBase64],
      ['Solar Caribe', '809-000-0005', 'data:image/png;base64,Q0FSSUJF']);
    // 7.4 «Guardar como plantilla» desde una propuesta antigua del de fábrica (contacto y logos vacíos) no fija esos vacíos.
    signedOut({ projects: [{ ...factoryCopy, id: 'antigua-fabrica' }], activeProjectId: 'antigua-fabrica' });
    s().saveCurrentProjectAsDefaultDocumentTemplate();
    const factoryTemplate = s().documentTemplatesByCompany[factory.id] ?? {};
    for (const field of ['companyName', 'companyPhone', 'companyEmail', 'coverLogoBase64', 'headerLogoBase64', 'webHeaderLogoBase64'] as const)
      assert.ok(!(field in factoryTemplate), `la plantilla no fija ${field}`);
    await tick();
    s().createNewProject('Después de la plantilla');
    assert.deepEqual(issuerFields(s().getActiveProject()), ELECTSUN_ISSUER);
    // 7.5 Vacíos elegidos a propósito en una propuesta nueva (sin sesión) y guardados como plantilla: se conservan.
    signedOut();
    await tick();
    s().createNewProject('Vacíos a propósito');
    s().updateDocumentCustomization({ companyPhone: '', coverLogoBase64: '', headerLogoBase64: '', webHeaderLogoBase64: '' });
    s().saveCurrentProjectAsDefaultDocumentTemplate();
    await tick();
    s().createNewProject('Con la plantilla de vacíos');
    const chosen = s().getActiveProject().customization!;
    assert.deepEqual([chosen.companyPhone, chosen.coverLogoBase64, chosen.headerLogoBase64, chosen.webHeaderLogoBase64, chosen.companyEmail], ['', '', '', '', 'info@electsun.com.do'],
      'los vacíos personalizados se respetan; lo demás sigue a la marca');
    // 7.6 Hallazgo de revisión: en una propuesta antigua del de fábrica sin configurar, editar solo el teléfono no devuelve el
    // nombre a «Mi empresa» (hoja, PDF, enlace, cotización y plantilla), sin sesión y con la organización sincronizada.
    for (const synced of [false, true]) {
      signedOut();
      // Perfil sin nombre comercial: el nombre es el resuelto con la marca, el mismo que sale sin sesión.
      if (synced) await signIn({ name: 'Electsun S.R.L.', rncOrId: '' }, 9);
      store.setState({ projects: [{ ...factoryCopy, id: 'antigua-telefono' }], activeProjectId: 'antigua-telefono' });
      assert.equal(textOf('company.name', s().getActiveProject()).text, 'ELECTSUN SRL');
      s().setDocumentTexts({ 'company.phone': '809-777-8888' });
      const edited = s().getActiveProject();
      const where = synced ? 'con la organización' : 'sin sesión';
      assert.equal(edited.customization?.companyName, 'Mi empresa', 'lo guardado no se reescribe');
      assert.deepEqual([textOf('company.name', edited).text, textOf('company.name', edited).isCustomized], ['ELECTSUN SRL', false], where);
      assert.deepEqual([textOf('company.phone', edited).text, textOf('company.email', edited).text], ['809-777-8888', ''], `${where}: teléfono editado y correo vacío guardados`);
      const issuer = documentCompany(s().companies, edited);
      assert.equal(issuer, documentCompany(s().companies, edited), 'misma referencia: lo usan selectores del store');
      const editedCover = renderToStaticMarkup(React.createElement(DocumentEditorProvider, { project: edited, summary: s().getFinancialSummary(), currentDateStr: '11 dic', company: issuer,
        children: React.createElement(PDFCoverPage, { project: edited, summary: s().getFinancialSummary(), activeTheme: theme, currentDateStr: '11 dic' }) }));
      assert.ok(/ELECTSUN SRL/i.test(editedCover) && editedCover.includes('809-777-8888') && !/mi empresa/i.test(editedCover), `${where}: PDF`);
      const published = publishedIssuerFields(edited, documentTextContextFor(s(), edited, 'legacy'));
      assert.deepEqual([published.companyName, published.companyPhone], ['ELECTSUN SRL', '809-777-8888'], `${where}: enlace`);
      assert.equal(proposalConversionContext(s(), edited.companyProfileId).company?.name, 'Electsun S.R.L.', `${where}: cotización`);
      s().saveCurrentProjectAsDefaultDocumentTemplate();
      const phoneTemplate = s().documentTemplatesByCompany[factory.id] ?? {};
      assert.deepEqual(['companyName' in phoneTemplate, phoneTemplate.companyPhone], [false, '809-777-8888'], `${where}: plantilla`);
    }
    // 7.7 El membrete mismo se llama «Mi empresa» pero tiene datos propios: solo su nombre es el de Electsun.
    const phoneOnly: CompanyProfile = { ...factory, phone: '809-000-0006', signatureSealBase64: 'data:image/png;base64,U0VMTE8=' };
    for (const own of [phoneOnly, { ...phoneOnly, id: 'comp-otro' }]) {
      signedOut({ companies: [own], activeCompanyId: own.id });
      assert.equal(s().getActiveCompany(), s().getActiveCompany());
      assert.deepEqual([s().getActiveCompany().name, s().getActiveCompany().commercialName, s().getActiveCompany().phone], ['Electsun S.R.L.', 'ELECTSUN SRL', '809-000-0006']);
      assert.equal(textOf('company.name', saved(own.id)).text, 'ELECTSUN SRL');
      assert.equal(textOf('company.name', saved('comp-borrado')).text, 'ELECTSUN SRL', 'sin membrete ni organización: la marca');
      assert.equal(stampForIssuer(s().companies, issuerFromCompany(newDocumentCompany(s()))), phoneOnly.signatureSealBase64, 'su cotización conserva su sello');
      await tick();
      s().createNewProject('Solo con teléfono');
      s().saveCurrentProjectAsDefaultDocumentTemplate();
      assert.ok(!('companyName' in (s().documentTemplatesByCompany[own.id] ?? {})), 'la plantilla no fija el nombre resuelto');
    }
    // Con nombre comercial propio, ese es su único nombre: la razón social «Mi empresa» tampoco llega a la cotización.
    signedOut({ companies: [{ ...phoneOnly, commercialName: 'Marca local' }] });
    assert.deepEqual([s().getActiveCompany().name, s().getActiveCompany().commercialName], ['Marca local', 'Marca local']);
    // Un perfil compartido llamado «Mi empresa» es uno sin nombre: usa el de fábrica.
    signedOut();
    await signIn({ name: 'Mi empresa', rncOrId: '', phone: '809-111-2222' }, 11);
    assert.deepEqual([s().getActiveCompany().name, s().getActiveCompany().phone], ['Electsun S.R.L.', '809-111-2222']);
    assert.equal(textOf('company.name', saved(factory.id)).text, 'ELECTSUN SRL');
    // 8. Centro empresarial: guardar el perfil compartido envía solo lo modificado respecto de lo mostrado (resuelto con la marca).
    const listed: CompanyProfile = { ...DEFAULT_LOCAL_COMPANY, id: 'org-company:org-qa', organizationId: 'org-qa', organizationProfileVersion: 4, name: 'Electsun S.R.L.', rncOrId: '', phone: '809-111-2222', organizationProfileFields: ['name', 'rncOrId', 'phone'] };
    const shown = brandedOrganizationCompany(listed);
    assert.equal(shown.commercialName, 'ELECTSUN SRL', 'el formulario muestra el valor resuelto');
    assert.deepEqual(sharedProfilePatch(shown, { ...shown, phone: '809-999-0000' }), { name: 'Electsun S.R.L.', phone: '809-999-0000' }, 'solo corregir el teléfono no toca el nombre comercial');
    assert.deepEqual(sharedProfilePatch(shown, { ...shown, website: '' }), { name: 'Electsun S.R.L.', website: '' }, 'vaciar un campo lo quita');
  } finally {
    CompanyService.profile = originalProfile;
    store.setState(initial, true);
  }
});

await section('BrandEmptyFields', async () => {
  const { PDFCoverPage } = await import('../components/pdf/pages/PDFCoverPage');
  const { DocumentEditorProvider } = await import('../components/pdf/editor/DocumentEditorContext');
  const { CompanyBrandPreview } = await import('../components/companies/CompanyBrandPreview');
  const withData = (customization: Partial<DocumentCustomization>): ProjectSimulation => ({ ...structuredClone(BENCHMARK_PROJECT), customization: customization as DocumentCustomization });
  const cover = (customization: Partial<DocumentCustomization>, mode: 'preview' | 'edit' = 'preview') => {
    const project = withData(customization);
    const summary = calculateProjectFinancialSummary(project, 'legacy');
    const html = renderToStaticMarkup(React.createElement(DocumentEditorProvider, { project, summary, currentDateStr: '1 dic', mode, writable: true, company: ELECTSUN_BRAND_COMPANY,
      children: React.createElement(PDFCoverPage, { project, summary, activeTheme: PDF_COLOR_THEMES[0], currentDateStr: '1 dic' }) } as never));
    return html.slice(html.indexOf('<footer'), html.indexOf('</footer>'));
  };
  const text = (html: string) => html.replace(/<[^>]+>/g, '|');
  assert.match(text(cover({})), /@Electsunrd/, 'ausente: el integrado');
  assert.match(text(cover({ companyInstagram: '@solar.do' })), /\|@solar\.do\|/, 'guardado con @: una sola');
  const removed = cover({ companyInstagram: '' });
  assert.doesNotMatch(text(removed), /@/, 'quitado: sin «@» suelta');
  assert.doesNotMatch(removed, /lucide-instagram/, 'ni icono');
  const bare = cover({ companyInstagram: '', companyPhone: '', companyWebsite: '', companyFooterText: '' });
  assert.doesNotMatch(bare, /lucide-(phone|globe|map-pin|instagram)/, 'ningún icono sin su dato');
  assert.match(cover({ companyInstagram: '' }, 'edit'), /lucide-instagram[\s\S]*Editar: Instagram[\s\S]*Escribe aquí/, 'al editar se puede volver a escribir');
  const preview = (extra: Partial<CompanyProfile>) => renderToStaticMarkup(React.createElement(CompanyBrandPreview, { company: { ...ELECTSUN_BRAND_COMPANY, ...extra } }));
  assert.match(text(preview({})), /@Electsunrd/);
  assert.doesNotMatch(text(preview({ instagram: '' })), /@\|/);
  assert.doesNotMatch(preview({ instagram: '', phone: '' }), /lucide-(instagram|phone)/, 'la vista previa, igual que la portada');
  // El enlace web lleva lo mismo que imprime el PDF: lo ausente, del perfil vigente; lo vacío, vacío.
  const company: CompanyProfile = { ...DEFAULT_LOCAL_COMPANY, id: 'org-company:o', organizationId: 'o', name: 'Electsun S.R.L.', phone: '809-111-2222', slogan: '', address: 'Calle del perfil' };
  const published = (customization: Partial<DocumentCustomization>) => {
    const project = withData(customization);
    return publishedIssuerFields(project, buildDocumentTextContext(project, calculateProjectFinancialSummary(project, 'legacy'), { currentDateStr: '', company }));
  };
  const absent = published({});
  assert.deepEqual([absent.companyPhone, absent.companySlogan, absent.companyFooterText], ['809-111-2222', '', 'Calle del perfil']);
  assert.deepEqual([published({ companyPhone: '', companySlogan: 'Propio' }).companyPhone, published({ companySlogan: 'Propio' }).companySlogan], ['', 'Propio']);
  // Propuesta guardada sin copia del emisor: lo que el servidor nunca envió es el integrado; lo que un ADMIN vació, vacío.
  const shared: CompanyProfile = { ...DEFAULT_LOCAL_COMPANY, id: 'org-company:o', organizationId: 'o', name: 'Electsun S.R.L.', phone: '', organizationProfileFields: ['name', 'phone'] };
  const old = withData({});
  const ctx = buildDocumentTextContext(old, calculateProjectFinancialSummary(old, 'legacy'), { currentDateStr: '', company: documentCompany([shared], old) });
  const printed = (key: string) => resolveDocumentText(key, old, ctx).text;
  assert.deepEqual([printed('company.phone'), printed('company.website'), printed('company.instagram'), printed('company.email')], ['', 'electsun.net', 'Electsunrd', 'info@electsun.com.do']);
});

await section('DashboardDecisionFilter', async () => {
  // Las tarjetas importan hojas de estilo; node solo necesita que no existan.
  registerHooks({ load: (url, context, next) => url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : next(url, context) });
  const { useSimulationStore: store } = await import('../store/useSimulationStore');
  const { DashboardView } = await import('../components/dashboard/DashboardView');
  const { SellerResultsTable } = await import('../features/proposals/ProposalSalesSummary') as any;
  // El filtro por decisión comercial vive en la barra superior de Inicio y los
  // resultados quedan como una línea discreta con el desglose bajo demanda.
  const make = (id: string, status: ProposalDecision, owner: string, extra: object = {}) => ({
    ...structuredClone(BENCHMARK_PROJECT), id, client: { ...BENCHMARK_PROJECT.client, name: `Cliente ${id}`, projectId: `SP-${id}` }, authorId: owner, authorName: owner,
    commercial: { status, note: '', ownerId: owner, ownerName: owner }, ...extra,
  });
  const projects = [
    make('p1', 'pending', 'Ana'), make('p2', 'approved', 'Ana'), make('p3', 'rejected', 'Bruno'), make('p4', 'test', 'Bruno'), make('p5', 'approved', 'Bruno'),
    make('p6', 'approved', 'Ana', { isDeleted: true }),
  ];
  const initial = store.getState();
  // En SSR zustand lee el estado inicial del store: se le aplica el estado sintético durante la prueba.
  const synthetic = { projects: projects as any, searchQuery: '', activeFolderId: null, activeTeamMemberFilter: null };
  const serverState = store.getInitialState() as unknown as Record<string, unknown>;
  const serverBackup = Object.fromEntries(Object.keys(synthetic).map((k) => [k, serverState[k]]));
  try {
    store.setState(synthetic);
    Object.assign(serverState, synthetic);
    const html = renderToStaticMarkup(React.createElement(DashboardView));
    // 1. Selector compacto dentro de la barra superior, con contador por opción.
    const select = html.match(/<select[^>]*aria-label="Filtrar por decisión comercial"[^>]*>([\s\S]*?)<\/select>/);
    assert.ok(select, 'el filtro de decisión es un <select> con nombre accesible');
    const options = [...select![1].matchAll(/<option[^>]*>([^<]*)<\/option>/g)].map((m) => m[1]);
    assert.deepEqual(options, [
      'Todas las decisiones · 5', 'En espera de aprobación · 1', 'Aprobada · 2', 'Rechazada · 1', 'De prueba · 1',
    ], 'conteos sobre el conjunto filtrado, sin papelera');
    const header = html.indexOf('aria-label="Buscar propuestas"');
    assert.ok(header >= 0 && html.indexOf('aria-label="Filtrar por decisión comercial"') > header, 'junto al buscador');
    assert.ok(html.indexOf('aria-label="Filtrar por decisión comercial"') < html.indexOf('Nueva simulación'), 'en la misma barra de acciones');
    // 2. La tarjeta ancha y su grupo de pestañas desaparecen.
    assert.ok(!html.includes('Seguimiento de propuestas'), 'sin la tarjeta independiente');
    assert.ok(!html.includes('aria-label="Filtrar por estado comercial"'), 'sin el grupo de botones antiguo');
    // 3. Resultados discretos: línea secundaria y desglose bajo demanda.
    const line = html.match(/<p[^>]*data-commercial-results[^>]*>([\s\S]*?)<\/p>/);
    assert.ok(line, 'línea de resultados');
    const text = line![1].replace(/<[^>]+>/g, '');
    for (const fragment of ['En espera 1', 'Aprobadas 2', 'Rechazadas 1', 'De prueba 1']) {
      assert.ok(text.includes(fragment), `la línea incluye «${fragment}»: ${text}`);
    }
    const toggle = html.match(/<button[^>]*aria-controls="commercial-results-by-owner"[^>]*>/);
    assert.ok(toggle, 'botón del desglose por responsable');
    assert.match(toggle![0], /aria-expanded="false"/);
    assert.ok(html.includes('Por responsable'), 'texto visible del desglose');
    // 4. El popover de Filtros ya no repite el filtro de estado.
    const source = readFileSync(path.join(process.cwd(), 'src/components/dashboard/DashboardView.tsx'), 'utf8');
    assert.ok(!source.includes('Estado de la Propuesta'), 'sin el bloque duplicado en Filtros');
    assert.match(source.match(/const resetAllFilters = \(\) => \{[\s\S]*?\n  \};/)?.[0] ?? '', /setStatusFilter\('All'\)/, 'restablecer devuelve la decisión a Todas');
    // 5. Con una decisión elegida, la vista se filtra pero los contadores del selector y la
    // línea de resultados siguen sobre el conjunto previo al filtro de decisión.
    const filteredHtml = renderToStaticMarkup(React.createElement(DashboardView, { initialStatusFilter: 'approved' }));
    const filteredSelect = filteredHtml.match(/<select[^>]*aria-label="Filtrar por decisión comercial"[^>]*>([\s\S]*?)<\/select>/);
    assert.ok(filteredSelect);
    assert.deepEqual([...filteredSelect![1].matchAll(/<option[^>]*>([^<]*)<\/option>/g)].map((m) => m[1]), options, 'mismos contadores con filtro activo');
    assert.match(filteredSelect![1], /<option value="approved" selected="">/, 'la opción elegida queda seleccionada');
    const filteredLine = filteredHtml.match(/<p[^>]*data-commercial-results[^>]*>([\s\S]*?)<\/p>/);
    assert.equal(filteredLine?.[1], line![1], 'misma línea de resultados con filtro activo');
    assert.ok(/\b2 propuestas\b/.test(filteredHtml.replace(/<!-- -->/g, '')), 'la vista sí se filtra a las aprobadas');
    assert.ok(filteredHtml.replace(/<!-- -->/g, '').includes('Estado: Aprobada'), 'el aviso de filtros activos incluye la decisión');
    // 6. El desglose por responsable conserva textos y tasas.
    const { sellers } = salesPerformance(projects as any, () => 1000);
    const table = renderToStaticMarkup(React.createElement(SellerResultsTable, { sellers }));
    assert.ok(table.includes('Excluye pruebas y papelera'), 'conserva el ámbito explicado');
    assert.ok(table.includes('Aprobadas / (aprobadas + rechazadas)'), 'conserva la nota del denominador');
    assert.ok(table.includes('Bruno') && table.includes('Ana'));
    assert.ok(table.includes('50%') && table.includes('100%'), 'tasa de aprobación por responsable');
    const empty = renderToStaticMarkup(React.createElement(SellerResultsTable, { sellers: [] }));
    assert.ok(empty.includes('Sin propuestas comerciales'), 'estado vacío explícito');
  } finally {
    Object.assign(serverState, serverBackup);
    store.setState(initial, true);
  }
});

await section('CountIncompleteProposals', async () => {
  let seq = 0;
  const make = (name: string, change: (p: ProjectSimulation) => void = () => {}): ProjectSimulation => {
    const p = structuredClone(BENCHMARK_PROJECT);
    p.id = `fx-${++seq}`;
    p.client = { ...p.client, name: `Nombre Reservado ${seq} (${name})`, projectId: `SP-FX-${seq}` };
    // El caso de referencia, con todo su precio dado por una oferta y una fecha de guardado reciente.
    p.specs = { ...p.specs, ...editEquipmentGroup(p.specs, 'panel', { type: 'update', index: 0, patch: { unitPriceUSD: 95, priceSource: 'supplier' } }) };
    p.specs = { ...p.specs, ...editEquipmentGroup(p.specs, 'inverter', { type: 'update', index: 0, patch: { unitPriceUSD: 1400, priceSource: 'supplier' } }) };
    p.updatedAt = '2026-11-25T10:00:00.000Z';
    change(p);
    return p;
  };
  const price = (list: 'panel' | 'inverter', patch: Record<string, unknown>) => (p: ProjectSimulation) => {
    p.specs = { ...p.specs, ...editEquipmentGroup(p.specs, list, { type: 'update', index: 0, patch }) };
  };
  const complete = make('completa');
  const zeroInherited = make('cero heredado antiguo', (p) => { price('panel', { unitPriceUSD: 0, priceSource: undefined })(p); p.updatedAt = '2026-10-02T00:00:00.000Z'; });
  const zeroInheritedNew = make('cero sin procedencia reciente', (p) => { price('inverter', { unitPriceUSD: 0, priceSource: undefined })(p); });
  const zeroManual = make('cero a mano', price('panel', { unitPriceUSD: 0, priceSource: 'manual' }));
  const missingPrice = make('sin precio', price('panel', { unitPriceUSD: undefined, priceSource: undefined }));
  const bothPrices = make('sin precio y cero', (p) => { price('panel', { unitPriceUSD: undefined, priceSource: undefined })(p); price('inverter', { unitPriceUSD: 0, priceSource: undefined })(p); });
  const noConsumption = make('sin consumo', (p) => { p.monthlyConsumption = Array(12).fill(0); });
  const noEnergyPrice = make('sin precio de energía', (p) => { p.rates = { ...p.rates, energyCostPerKWh: 0, billingTariff: undefined, energyRateSource: undefined }; });
  const inverterZero = make('inversor en cero', price('inverter', { count: 0 }));
  const decided = make('aprobada con cero heredado', (p) => { price('panel', { unitPriceUSD: 0, priceSource: undefined })(p); p.commercial = { status: 'approved', note: '' } as ProjectSimulation['commercial']; });
  const directWatt = make('precio directo', (p) => { p.specs = { ...p.specs, pricingMode: 'direct_watt' }; price('panel', { unitPriceUSD: 0, priceSource: undefined })(p); });
  const trashed = make('en papelera', (p) => { price('panel', { unitPriceUSD: 0, priceSource: undefined })(p); p.isDeleted = true; });
  const mock = make('ejemplo antiguo', (p) => { price('panel', { unitPriceUSD: 0, priceSource: undefined })(p); p.id = 'proj-logistics-hub'; });
  const all = [complete, zeroInherited, zeroInheritedNew, zeroManual, missingPrice, bothPrices, noConsumption, noEnergyPrice, inverterZero, decided, directWatt, trashed, mock];
  // Las fixtures hacen lo que dicen (con la regla del dominio, no con la del script).
  const incompleteOf = (p: ProjectSimulation) => proposalCompleteness({ ...p, specs: migrateLegacySpecs(p.specs) });
  assert.equal(incompleteOf(complete).incomplete, false, 'la base está completa');
  assert.equal(incompleteOf(zeroManual).incomplete, false, 'un 0 a mano es un precio dado');
  assert.equal(incompleteOf(directWatt).incomplete, false, 'en precio directo $/W el costo unitario no fija el precio');
  for (const p of [zeroInherited, zeroInheritedNew, missingPrice, bothPrices, noConsumption, noEnergyPrice, inverterZero, decided])
    assert.equal(incompleteOf(p).incomplete, true, `${p.client.name}: incompleta`);
  // ── Formatos de entrada ─────────────────────────────────────────────────────────────────────────────────────────────────────────
  const persisted = (projects: ProjectSimulation[], margin?: number) => ({
    state: { projects, ...(margin === undefined ? {} : { defaultSimulationSettings: { ...DEFAULT_SIMULATION_SETTINGS, defaultTargetMarginPct: margin } }), activeView: 'dashboard' },
    version: 0,
  });
  assert.equal(readExportedProjects(persisted([complete], 28)).format, 'persisted_state', 'estado guardado local (clave solarsim-pro-storage)');
  assert.equal(readExportedProjects({ app: 'SolarSim Pro', type: 'projects_backup', projects: [complete] }).format, 'projects_backup', 'respaldo de Ajustes → Respaldo & Exportación');
  assert.equal(readExportedProjects({ app: 'SolarSim Pro', type: 'single_project', project: complete }).format, 'single_project');
  assert.equal(readExportedProjects([complete, zeroManual]).format, 'array');
  assert.equal(readExportedProjects(complete).format, 'single_project', 'una propuesta suelta');
  assert.equal(readExportedProjects({ projects: [complete], defaultSimulationSettings: { defaultTargetMarginPct: 40 } }).format, 'state');
  assert.equal(readExportedProjects({ hola: 1 }).format, 'unknown');
  assert.equal(readExportedProjects('texto').projects.length, 0);
  assert.equal(readExportedProjects(persisted([complete], 28)).settings?.defaultTargetMarginPct, 28);
  assert.equal(readExportedProjects({ type: 'projects_backup', projects: [complete] }).settings, undefined, 'un respaldo de proyectos no lleva los ajustes');
  assert.equal(readExportedProjects({ type: 'projects_backup', projects: [complete, null, 7, { client: {} }] }).projects.length, 1, 'lo que no es una propuesta se descarta');
  // ── Recuento ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
  const report = countIncompleteProposals([{ name: 'respaldo.json', json: persisted(all, 28) }]);
  assert.equal(report.files, 1);
  assert.equal(report.skipped.trashed, 1, 'la papelera no cuenta');
  assert.equal(report.skipped.legacyExample, 1, 'los ejemplos antiguos que la hidratación borra no cuentan');
  assert.equal(report.evaluated, all.length - 2);
  assert.equal(report.complete + report.incomplete, report.evaluated);
  assert.equal(report.incomplete, 8, 'cero antiguo, cero reciente, sin precio, sin precio y cero, sin consumo, sin precio de energía, inversor en cero, aprobada con cero');
  assert.equal(report.complete, 3, 'completa, cero a mano y precio directo');
  assert.equal(report.byReason.missing_equipment_price, 5, 'por precio de equipo: 4 con cero o sin precio + la aprobada');
  assert.equal(report.byReason.missing_consumption, 1);
  assert.equal(report.byReason.missing_energy_price, 1);
  assert.equal(report.byReason.missing_inverter, 1);
  assert.equal(report.byReason.missing_panel, 0);
  assert.equal(report.priceDetail.zeroWithoutOrigin, 4, 'propuestas con un precio de equipo en 0 sin procedencia (heredado): antiguo, reciente, el de «ambos» y la aprobada');
  assert.equal(report.priceDetail.missing, 2, 'propuestas con un equipo sin precio: «sin precio» y «ambos»');
  assert.equal(report.priceDetail.zeroSavedBefore, 1, `de los ceros, los guardados antes de ${MANUAL_PRICE_SOURCE_SINCE} (cuando el dock aún no marcaba la procedencia a mano)`);
  assert.equal(report.priceDetail.zeroSavedOnOrAfter, 3);
  assert.equal(report.priceDetail.zeroNoDate, 0);
  assert.equal(report.onlyZeroWithoutOrigin, 3, 'incompletas SOLO por un cero heredado (lo que relajaría la regla): antiguo, reciente y aprobada');
  assert.equal(report.inverterCountZero, 1, 'el caso del inversor con cantidad 0 (pendiente del dueño)');
  assert.deepEqual(report.byDecision, { pending: 7, approved: 1, rejected: 0 }, 'por decisión comercial: la aprobada sigue contando en los totales, pero no se exporta');
  // El margen guardado.
  assert.deepEqual(report.margin, { installations: 1, saved28: 1, saved40: 0, other: 0, unknown: 0 });
  const margins = countIncompleteProposals([
    { name: 'a.json', json: persisted([complete], 28) }, { name: 'b.json', json: persisted([complete], 40) }, { name: 'c.json', json: persisted([complete], 35) },
    { name: 'd.json', json: { type: 'projects_backup', projects: [complete] } }, { name: 'e.json', json: { type: 'projects_backup', projects: [complete] }, margin: 28 },
  ]);
  assert.deepEqual(margins.margin, { installations: 5, saved28: 2, saved40: 1, other: 1, unknown: 1 }, 'un respaldo sin ajustes es «sin dato» salvo que se pase el margen leído en Ajustes');
  assert.equal(margins.files, 5);
  // El estado guardado archiva los otros espacios de trabajo (local u organización) en `organizationWorkspaces`: también cuentan, con su margen.
  const archived = {
    state: {
      projects: [complete], defaultSimulationSettings: { ...DEFAULT_SIMULATION_SETTINGS, defaultTargetMarginPct: 40 },
      organizationWorkspaces: {
        'https://x.invalid::org-1': { projects: [zeroInherited, zeroInheritedNew, complete], defaultSimulationSettings: { ...DEFAULT_SIMULATION_SETTINGS, defaultTargetMarginPct: 28 } },
        'https://x.invalid::org-2': { projects: [noConsumption] },
      },
    },
    version: 0,
  };
  const withArchive = countIncompleteProposals([{ name: 'estado.json', json: archived }]);
  assert.equal(withArchive.evaluated, 4, 'activo (1) + organización (3 sin repetir la completa que ya estaba) + otro espacio (1) = 1 + 2 + 1');
  assert.equal(withArchive.incomplete, 3, 'las incompletas del espacio archivado cuentan');
  assert.deepEqual(withArchive.margin, { installations: 3, saved28: 1, saved40: 1, other: 0, unknown: 1 }, 'el margen se mira por espacio de trabajo, no solo en el activo');
  assert.equal(readExportedProjects(archived).workspaces.length, 3);
  assert.ok(formatIncompleteCount(withArchive).includes('espacios de trabajo'), 'el informe habla de espacios de trabajo');
  // La copia archivada del espacio ACTIVO es una foto vieja: no se cuenta como un espacio más.
  const staleActive = {
    state: {
      workspaceScope: 'https://x.invalid::org-1', projects: [complete], defaultSimulationSettings: { ...DEFAULT_SIMULATION_SETTINGS, defaultTargetMarginPct: 40 },
      organizationWorkspaces: { 'https://x.invalid::org-1': { projects: [complete, zeroInherited], defaultSimulationSettings: { ...DEFAULT_SIMULATION_SETTINGS, defaultTargetMarginPct: 28 } } },
    },
    version: 0,
  };
  const stale = countIncompleteProposals([{ name: 'activo.json', json: staleActive }]);
  assert.equal(stale.evaluated, 1, 'solo el espacio activo');
  assert.equal(stale.incomplete, 0);
  assert.deepEqual(stale.margin, { installations: 1, saved28: 0, saved40: 1, other: 0, unknown: 0 });
  // Varias instalaciones suman; un archivo ilegible se cuenta aparte y no tumba el resto.
  const many = countIncompleteProposals([{ name: 'a.json', json: persisted([complete, zeroInherited], 28) }, { name: 'b.json', json: persisted([zeroInheritedNew], 40) }, { name: 'rota.json', json: { hola: 1 } }]);
  assert.equal(many.evaluated, 3);
  assert.equal(many.incomplete, 2);
  assert.deepEqual(many.unreadable, ['rota.json']);
  // ── Informe ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
  const text = formatIncompleteCount(report);
  for (const needle of ['8 de 11', 'Precio de equipo', 'sin procedencia', 'Decisión comercial', '28 %', 'solo por un cero heredado', 'inversor']) assert.ok(text.includes(needle), `el informe dice «${needle}»:\n${text}`);
  assert.ok(!all.some((p) => p.client.name && text.includes(p.client.name)), 'el informe agregado no imprime nombres de clientes');
  const detail = formatIncompleteCount(countIncompleteProposals([{ name: 'respaldo.json', json: persisted(all, 28) }], { detail: true }), { detail: true });
  assert.ok(detail.includes(zeroInherited.client.projectId) && detail.includes('missing_equipment_price'), 'con --detail, el código de cada propuesta incompleta y su motivo');
  assert.ok(!all.some((p) => p.client.name && detail.includes(p.client.name)), 'ni siquiera con --detail se imprimen nombres de clientes (solo el código de la propuesta)');
  assert.ok(!new RegExp(`${complete.client.projectId}\\b`).test(detail), 'las completas no se listan');
  assert.equal(countIncompleteProposals([{ name: 'vacío.json', json: persisted([]) }]).evaluated, 0);
  // ── Argumentos ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
  assert.deepEqual(parseCountArgs(['a.json']), { ok: true, files: ['a.json'], detail: false, json: false });
  assert.deepEqual(parseCountArgs(['a.json', 'b.json', '--margin', '28', '--detail', '--json']), { ok: true, files: ['a.json', 'b.json'], margin: 28, detail: true, json: true });
  for (const bad of [[], ['--margin', '28'], ['a.json', '--margin'], ['a.json', '--margin', 'x'], ['a.json', '--margin', '-3'], ['a.json', '--nope']]) {
    const parsed = parseCountArgs(bad);
    assert.equal(parsed.ok, false, `${bad.join(' ')} se rechaza`);
  }
  // ── Solo lectura: ni escribe, ni usa la red, ni toca el almacén ─────────────────────────────────────────────────────────────────────
  for (const file of ['../../scripts/qa/incompleteProposalCount.ts', '../../scripts/qa/countIncompleteProposals.ts']) {
    const source = readFileSync(new URL(file, import.meta.url), 'utf8');
    assert.ok(!/writeFile|appendFile|unlink|rmSync|renameSync|mkdirSync|createWriteStream|copyFile/.test(source), `${file}: no escribe en disco`);
    assert.ok(!/fetch\(|node:http|node:https|XMLHttpRequest|WebSocket/.test(source), `${file}: sin red`);
    assert.ok(!/useSimulationStore|localStorage|solarsim-pro-storage'\)/.test(source.replace(/\/\/.*$/gm, '')), `${file}: no abre el almacén de la app`);
    assert.ok(!/shared\/geminiTransport|electron\/ai|ai-invoice/.test(source), `${file}: no depende de lo que F6 borra`);
  }
});

await section('DownloadFileNames', async () => {
  // Los nombres de descarga conservan espacios, acentos y ñ (antes: «Ing__Rodrigo_Bornia_D_az»).
  assert.equal(proposalPdfFileName('injection', 'Ing. Rodrigo Bornia Díaz'), 'Propuesta de Inyección ELECTSUN - Ing. Rodrigo Bornia Díaz.pdf');
  assert.equal(proposalPdfFileName('hybrid', 'Peña Núñez & Agüero'), 'Propuesta Híbrida ELECTSUN - Peña Núñez & Agüero.pdf');
  assert.equal(proposalPdfFileName('off_grid', 'Juan Pérez & Cía.'), 'Propuesta Aislada ELECTSUN - Juan Pérez & Cía.pdf');
  for (const empty of [undefined, '', '   ', '???', '...']) assert.equal(proposalPdfFileName('injection', empty), 'Propuesta de Inyección ELECTSUN - Cliente.pdf');
  // NFD (macOS) sale compuesto, también el prefijo («Inyección», «Híbrida»).
  assert.equal(proposalPdfFileName('hybrid', 'Peña'.normalize('NFD')), 'Propuesta Híbrida ELECTSUN - Peña.pdf'.normalize('NFC'));
  assert.equal(proposalPdfFileName('injection', 'Peña'), proposalPdfFileName('injection', 'Peña').normalize('NFC'));
  // El tipo sale de la conexión a la red (`resolveGridConnection`) y de las baterías con capacidad (`readEquipment`).
  const battery = { id: 'bat-1', brandModel: 'Batería LFP 16 kWh', count: 3, capacityKWh: 16, unitPriceUSD: 1990 };
  const kindProject = (rates: Partial<ProjectSimulation['rates']>, specs: Partial<ProjectSimulation['specs']>, name = 'Juan Pérez'): ProjectSimulation =>
    ({ ...BENCHMARK_PROJECT, client: { ...BENCHMARK_PROJECT.client, name }, rates: { ...BENCHMARK_PROJECT.rates, gridConnection: undefined, isZeroExport: false, ...rates }, specs: { ...migrateLegacySpecs(BENCHMARK_PROJECT.specs), ...specs } }) as ProjectSimulation;
  const grid = kindProject({}, { hasBattery: false, batteries: [] });
  const hybrid = kindProject({}, { hasBattery: true, batteries: [battery] });
  assert.equal(proposalSystemKind(grid), 'injection');
  assert.equal(proposalSystemKind(hybrid), 'hybrid');
  // Inyección cero también es un sistema conectado a la red: sin baterías es «de Inyección», con baterías «Híbrida».
  assert.equal(proposalSystemKind(kindProject({ gridConnection: 'zero_export', isZeroExport: true }, { hasBattery: false, batteries: [] })), 'injection');
  assert.equal(proposalSystemKind(kindProject({ gridConnection: 'zero_export', isZeroExport: true }, { hasBattery: true, batteries: [battery] })), 'hybrid');
  // Lo guardado por 2.7.x (solo `isZeroExport`) es inyección cero, no aislado.
  assert.equal(proposalSystemKind(kindProject({ isZeroExport: true }, { hasBattery: false, batteries: [] })), 'injection');
  // Aislado manda aunque lleve baterías.
  assert.equal(proposalSystemKind(kindProject({ gridConnection: 'off_grid', isZeroExport: true }, { hasBattery: true, batteries: [battery] })), 'off_grid');
  assert.equal(proposalSystemKind(kindProject({ gridConnection: 'off_grid', isZeroExport: true }, { hasBattery: false, batteries: [] })), 'off_grid');
  // Baterías apagadas o sin capacidad no cuentan (misma lectura que el resumen ejecutivo).
  assert.equal(hasBatteryStorage(kindProject({}, { hasBattery: false, batteries: [battery] }).specs), false);
  assert.equal(proposalSystemKind(kindProject({}, { hasBattery: false, batteries: [battery] })), 'injection');
  assert.equal(proposalSystemKind(kindProject({}, { hasBattery: true, batteries: [{ ...battery, capacityKWh: 0 }] })), 'injection');
  assert.equal(proposalSystemKind(kindProject({}, { hasBattery: true, batteries: [{ ...battery, count: 0 }] })), 'injection');
  // El proyecto entero: un único nombre para la vista del documento y el asistente.
  assert.equal(proposalPdfFileNameFor(grid), 'Propuesta de Inyección ELECTSUN - Juan Pérez.pdf');
  assert.equal(proposalPdfFileNameFor(hybrid), 'Propuesta Híbrida ELECTSUN - Juan Pérez.pdf');
  assert.equal(proposalPdfFileNameFor(kindProject({ gridConnection: 'off_grid', isZeroExport: true }, {}, '')), 'Propuesta Aislada ELECTSUN - Cliente.pdf');
  // Nadie más arma el nombre del PDF de la propuesta (antes había una copia en el host del asistente).
  for (const file of ['../components/pdf/PDFProposalView.tsx', '../components/pdf/export/ProposalPdfRenderHost.tsx', '../components/pdf/export/exportProposalPdf.ts']) {
    const source = readFileSync(new URL(file, import.meta.url), 'utf8');
    assert.ok(!/Propuesta SolarSim|`Propuesta /.test(source), `${file}: el nombre sale de proposalPdfFileName`);
  }
  const { safeFileName } = await import('../../shared/fileName');
  assert.equal(safeFileName('a/b\\c:d|e*f?g"h<i>j', 'pdf'), 'a-b-c-d-efghij.pdf');
  assert.equal(safeFileName('uno\u0000\n\tdos\u007f  tres ‮', 'pdf'), 'uno dos tres.pdf');
  assert.equal(safeFileName('../../etc', 'pdf'), '-..-etc.pdf');
  for (const reserved of ['CON', 'nul', 'COM1', 'lpt9', 'aux.txt']) assert.equal(safeFileName(reserved, 'pdf'), `_${reserved}.pdf`);
  assert.equal(safeFileName('Consuelo', 'pdf'), 'Consuelo.pdf');
  for (const long of ['ñ'.repeat(500), '😀'.repeat(500), `${'x'.repeat(179)}. . fin`]) {
    const name = safeFileName(long, 'pdf');
    assert.ok(new TextEncoder().encode(name).length <= 200, 'cabe en el límite de 255 bytes de Linux');
    assert.ok(!/[. ]\.pdf$/.test(name) && !/\p{Surrogate}/u.test(name));
  }
  // La exportación .json de la propuesta usa el mismo saneador.
  const store = useSimulationStore;
  store.getState().createNewProject('Ing. Peña Núñez');
  const project = store.getState().getActiveProject();
  const link = { href: '', download: '', click() {} };
  const globals = globalThis as unknown as { document?: unknown };
  const previous = globals.document;
  globals.document = { createElement: () => link, body: { appendChild() {}, removeChild() {} } };
  try {
    store.getState().exportProjectAsJSON(project.id);
  } finally {
    globals.document = previous;
  }
  assert.equal(link.download, `SolarSim - Ing. Peña Núñez - ${project.client.projectId || 'SP-2026'}.json`);
});

finish();
