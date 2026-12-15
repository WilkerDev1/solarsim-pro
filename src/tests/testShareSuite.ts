// Suite consolidada «Share and summaries». Cada sección es una suite original (su nombre) con todas sus comprobaciones; el kit
// restaura store, fetch y localStorage entre secciones.
import { isolateStore, section, suite } from './support/testKitB';
import './support/cssStub';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { DEFAULT_FEATURE_SETTINGS, featureScope } from '../../shared/applicationFeatures';
import { resolveAssumptions } from '../../shared/assumptions';
import { docTextKey, isDocTextKey, publishedDocumentTexts, VIEWER_TEXT_KEYS, viewerText, DOCUMENT_TEXT_KEYS } from '../../shared/documentTexts';
import { parseRichText, serializeRichText, sanitizeRichText, renderRichTextHtml, serializeEditableDom, richTextToPlain, richTextToEditorHtml, type NodeLike } from '../../shared/documentTexts/richText';
import { migrateLegacySpecs } from '../../shared/equipment';
import { gridConnectionFields } from '../../shared/gridConnection';
import { RevokeShareLinkDialog } from '../components/common/RevokeShareLinkDialog';
import { createShareRequestGuard } from '../components/common/shareRequestGuard';
import { CloudflareHistoryCards } from '../components/settings/sections/CloudflareHistoryCards';
import { referenceRatesPatch } from '../components/simulator/params/sections/rates/ratesLogic';
import { UNVERIFIED_ESTIMATE_LABEL, buildBillBreakdown, unverifiedAssumptions } from '../components/simulator/params/sections/rates/tariffPresentation';
import { amountDOP, billSavingsPresentation, buildEnergySummary, buildPriceSummary, buildReturnStrip, buildSystemSummary, usd, wholeDOP } from '../components/simulator/tabs/summary/viewSummaries';
import { EnergyBillSummary, PriceSystemSummary, ReturnSummaryStrip } from '../components/simulator/tabs/summary/ViewSummaryPanels';
import { DEFAULT_RD_TARIFF_MATRIX } from '../data/rdTariffs';
import { proposalCompleteness } from '../domain/proposalCompleteness';
import { calculateProjectFinancialSummary } from '../engine/financeEngine';
import { BENCHMARK_PROJECT } from '../engine/referenceCase';
import { proposalLinkState } from '../features/agentTools/appAssistant/deliverables';
import { awaitPublication, publicationFor, resetPublications, setPublicationExecutor, startPublication } from '../features/agentTools/appAssistant/publication';
import { assistantOwner } from '../features/assistant/tools';
import { ShareProposalService, type SharedProposalRecord, ShareProposalService as service, STORAGE_SHARED_HISTORY_KEY } from '../services/shareProposalService';
import { useSimulationStore } from '../store/useSimulationStore';
import type { LegacyProjectSpecs, ProjectSimulation, SystemSpecs, UtilityRates } from '../types';
import { DEFAULT_LOCAL_COMPANY } from '../types/companyProfile';
import { buildDocumentTextContext } from '../utils/documentTextContext';
import { resolveDynamicProjectSummaryParagraph1 } from '../utils/textFormatter';

const done = suite('Share and summaries');
isolateStore(useSimulationStore);

await section('ShareDocumentTexts', async () => {
  const ctxFor = (project: ProjectSimulation) => buildDocumentTextContext(project, calculateProjectFinancialSummary(project), { currentDateStr: '21/10/2026' });
  const base: ProjectSimulation = { ...structuredClone(BENCHMARK_PROJECT), customization: {} };
  // A proposal with nothing customized publishes only the current regulatory note (the Worker shows the legacy
  // edition for links without it, so already-published links keep their note); everything else falls back to the shared defaults.
  assert.deepEqual(Object.keys(publishedDocumentTexts(base, ctxFor(base))), ['doc:projectDescription.regulatoryNote']);
  // Customized texts go out resolved, as strings under doc:<key>.
  const custom: ProjectSimulation = {
    ...base,
    customization: {
      panelWarrantyText: '30 años **lineales**',
      customProjectSummaryParagraph1: 'Se instala **30 Módulos Anterior (600W)**, para {clientName}.',
      servicesIncludedText: '- Permisos\n- Planos',
      regulatoryNote: '', // texto de fábrica o vacío: sigue siendo dinámico, no se publica
      techIntroWhatIsText: 'FV propio',
      texts: { 'client.email': 'ignorado', 'quotation.warranty.panel': 'texts no se lee si hay campo heredado' },
    },
  };
  const published = publishedDocumentTexts(custom, ctxFor(custom));
  assert.deepEqual(Object.keys(published).sort(), ['doc:projectDescription.paragraph1', 'doc:projectDescription.regulatoryNote', 'doc:quotation.servicesIncluded', 'doc:quotation.warranty.panel', 'doc:techIntro.whatIs']);
  assert.equal(published['doc:quotation.warranty.panel'], '30 años **lineales**');
  assert.ok(published['doc:projectDescription.paragraph1'].includes('CENTRO MEDICO HISPANICO'), 'Los marcadores se publican ya sustituidos');
  assert.ok(published['doc:projectDescription.paragraph1'].includes('38 Módulos'), 'Los números siguen la simulación');
  assert.ok(Object.values(published).every((value) => typeof value === 'string'), 'El Worker solo acepta strings');
  assert.ok(Object.keys(published).every((key) => isDocTextKey(key)));
  assert.ok(VIEWER_TEXT_KEYS.every((key) => DOCUMENT_TEXT_KEYS.includes(key)), 'Todas las claves del visor existen en el registro');
  // Viewer precedence: published doc: → legacy field → shared default.
  const ctx = ctxFor(base);
  assert.equal(viewerText('quotation.warranty.panel', { [docTextKey('quotation.warranty.panel')]: 'Publicado', panelWarrantyText: 'Heredado' }, base.client, ctx), 'Publicado');
  assert.equal(viewerText('quotation.warranty.panel', { panelWarrantyText: 'Heredado' }, base.client, ctx), 'Heredado');
  assert.equal(viewerText('quotation.warranty.panel', {}, base.client, ctx), '25 Años de Producción Lineal');
  assert.equal(viewerText('quotation.warranty.panel', { panelWarrantyText: '25 Años de Producción Lineal' }, base.client, ctx), '25 Años de Producción Lineal');
  assert.ok(viewerText('projectDescription.regulatoryNote', {}, base.client, ctx).includes('Medición Neta'), 'La nota regulatoria por defecto es la dinámica compartida');
  assert.equal(isDocTextKey('doc:__proto__'), false);
  assert.equal(isDocTextKey('doc:a.b'), true);
  assert.equal(isDocTextKey('texts'), false);
  // Published text uses equipment-group totals, and a combined inverter + battery bold block keeps both.
  {
    const groups: ProjectSimulation = structuredClone(base);
    groups.specs.panels = [
      { id: 'a', brandModel: 'Panel A (600W)', powerW: 600, count: 10 },
      { id: 'b', brandModel: 'Panel B (620W)', powerW: 620, count: 20 },
    ] as never;
    groups.specs.hasBattery = true;
    (groups.specs as LegacyProjectSpecs).batteryCapacityKWh = 10;
    groups.customization = {
      customProjectSummaryParagraph1: 'Se instalarán {panelCount} paneles.',
      customProjectSummaryParagraph2: 'Adicionalmente, se contempla la instalación de **1 Inversor viejo y 1 Batería vieja** con estructura propia.',
    };
    const out = publishedDocumentTexts(groups, ctxFor(groups));
    assert.equal(out['doc:projectDescription.paragraph1'], 'Se instalarán 30 paneles.');
    const p2 = out['doc:projectDescription.paragraph2'];
    assert.ok(/Bater[íi]a/i.test(p2) && !p2.includes('vieja'), 'La batería sigue en el bloque combinado: ' + p2);
    assert.ok(p2.includes(' y ') && p2.includes('estructura propia'));
  }
});

// Revocar un enlace compartido: HTTPS estricto, sin permiso de lector, «Ocultar del historial» nunca llama al servidor,
// revocar limpia el último enlace y la publicación en memoria (idempotente), una revocación remota descubierta al
// sincronizar también, y la interfaz distingue revocar de ocultar.
await section('ShareLinkRevocation', async () => {
  localStorage.clear();
  resetPublications();
  const serverUrl = 'https://api.example.invalid', viewerUrl = 'https://viewer.example.invalid';
  const project = { ...structuredClone(BENCHMARK_PROJECT), id: 'proj-revoke-qa', organizationId: 'org-a', syncServerUrl: serverUrl };
  const summary = calculateProjectFinancialSummary(project);
  const setActor = (role: 'ADMIN' | 'EDITOR' | 'LECTOR', organizationId = 'org-a', token = 'tok.org.a') => useSimulationStore.setState({
    projects: [project], activeProjectId: project.id, sessionGeneration: 1,
    syncSettings: { ...useSimulationStore.getState().syncSettings, serverUrl, authToken: token, currentUser: { id: `user-${role.toLowerCase()}`, email: 'qa@example.invalid', name: 'QA User', role, organizationId } },
    organizationFeaturePolicies: { [`${serverUrl}|${organizationId}`]: { organizationId, version: 1, settings: { ...DEFAULT_FEATURE_SETTINGS } } },
    featurePolicyRequest: { scope: `${serverUrl}|${organizationId}`, status: 'ready' },
  });
  const now = Date.now();
  const expiresAt = new Date(now + 7 * 86400_000).toISOString(), revokedAt = new Date(now + 10_000).toISOString();
  const record = (id: string, extra: Partial<SharedProposalRecord> = {}): SharedProposalRecord => ({
    id, projectId: project.id, projectCode: 'SP-2026-006', quoteNumber: 'C-0006', clientName: 'Test 5', systemKWp: summary.systemCapacityKWp,
    shareUrl: `${viewerUrl}/p/${id}`, createdAt: new Date(now).toISOString(), expiresAt, validityDays: 7, workerUrl: viewerUrl, ...extra,
  });
  /** El «último enlace» que escribe shareProposal. */
  const rememberLast = (id: string) => localStorage.setItem(`${ShareProposalService.getHistoryScopeKey()!}:last:${encodeURIComponent(project.id)}`, JSON.stringify({
    serverUrl, organizationId: 'org-a', id, shareUrl: `${viewerUrl}/p/${id}`, expiresAt, validityDays: 7, savedAt: new Date(now).toISOString(),
  }));
  setActor('EDITOR');
  ShareProposalService.setWorkerUrl(viewerUrl);
  const calls: { url: string; method: string; auth: string | null }[] = [];
  try {
    // 1. HTTPS estricto también al revocar. 2. Un lector no revoca.
    globalThis.fetch = (async () => { throw new Error('HTTP URL must be rejected before network'); }) as typeof fetch;
    const httpRes = await ShareProposalService.revokeSharedLink('abcd1234efgh', 'http://viewer.example.invalid');
    assert.equal(httpRes.success, false);
    assert.match(httpRes.error || '', /HTTPS/i);
    setActor('LECTOR');
    const readerRes = await ShareProposalService.revokeSharedLink('abcd1234efgh', viewerUrl);
    assert.equal(readerRes.success, false);
    assert.match(readerRes.error || '', /permiso/i);
    // 3. Ocultar del historial es local: nunca un DELETE.
    setActor('EDITOR');
    const hidden = record('hideonly123456', { projectId: 'proj-other', projectCode: 'SP-2026-099', quoteNumber: 'C-0099', clientName: 'Solo Ocultar', systemKWp: 5.5, createdAt: new Date(now - 60_000).toISOString() });
    ShareProposalService.saveSharedRecord(hidden);
    ShareProposalService.deleteSharedRecord(hidden.id);
    assert.equal(calls.length, 0, 'Ocultar del historial must not call server DELETE');
    assert.ok(!ShareProposalService.getSharedHistory().some((r) => r.id === hidden.id));
    // 4. Enlace activo publicado por el asistente: revocar limpia localStorage y la caché de publicación.
    const linkId = 'live1234567890', shareUrl = `${viewerUrl}/p/${linkId}`;
    setPublicationExecutor(async () => {
      ShareProposalService.saveSharedRecord(record(linkId));
      rememberLast(linkId);
      return { success: true, id: linkId, shareUrl, expiresAt, validityDays: 7 };
    });
    const owner = assistantOwner();
    startPublication(owner, project.id, 7);
    const pubState = await awaitPublication(owner, project.id, 2000);
    assert.equal(pubState?.status, 'published');
    assert.equal(ShareProposalService.getLastSharedInfo(project.id)?.id, linkId);
    assert.equal(proposalLinkState(project, pubState).published, true);
    let deleteCalls = 0;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input), method = (init?.method || 'GET').toUpperCase();
      calls.push({ url, method, auth: new Headers(init?.headers).get('Authorization') });
      if (method !== 'DELETE' || url !== `${viewerUrl}/api/share/${linkId}`) throw new Error(`Unexpected fetch ${method} ${url}`);
      deleteCalls++;
      return Response.json({ success: true, id: linkId, revoked: true, alreadyRevoked: deleteCalls > 1, revokedAt, revokedById: 'user-editor', revokedByName: 'QA User' });
    }) as typeof fetch;
    const rev1 = await ShareProposalService.revokeSharedLink(linkId);
    assert.deepEqual([rev1.success, rev1.revoked, rev1.alreadyRevoked, rev1.revokedAt], [true, true, false, revokedAt]);
    assert.deepEqual([calls.at(-1)?.method, calls.at(-1)?.auth], ['DELETE', 'Bearer tok.org.a']);
    assert.equal(ShareProposalService.getLastSharedInfo(project.id), null);
    assert.equal(publicationFor(owner, project.id), undefined);
    assert.equal(proposalLinkState(project, pubState).published, false, 'even a captured PublicationState must not report a revoked URL as published');
    const storedAfter = ShareProposalService.getSharedHistory().find((r) => r.id === linkId);
    assert.ok(storedAfter && storedAfter.revokedAt === revokedAt);
    const timeInfo = ShareProposalService.getRemainingTime(storedAfter.createdAt, storedAfter.expiresAt, storedAfter.revokedAt);
    assert.deepEqual([timeInfo.isRevoked, timeInfo.badgeText], [true, 'Revocado']);
    const rev2 = await ShareProposalService.revokeSharedLink(linkId);
    assert.deepEqual([rev2.success, rev2.alreadyRevoked], [true, true], 'una segunda revocación es idempotente');
    // 5. Revocación remota descubierta por syncSharedHistory: invalida el último enlace guardado.
    const remoteId = 'remote987654321';
    ShareProposalService.saveSharedRecord(record(remoteId));
    rememberLast(remoteId);
    assert.equal(ShareProposalService.getLastSharedInfo(project.id)?.id, remoteId);
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      if (String(input) !== `${viewerUrl}/api/share/history`) throw new Error(`Unexpected sync fetch ${input}`);
      const { shareUrl: _url, workerUrl: _worker, ...remote } = record(remoteId);
      return Response.json({ success: true, cursor: null, proposals: [{ ...remote, organizationId: 'org-a', revokedAt, revokedById: 'other-admin', revokedByName: 'Admin Remoto' }] });
    }) as typeof fetch;
    assert.equal((await ShareProposalService.syncSharedHistory(false)).errors, 0);
    assert.equal(ShareProposalService.getLastSharedInfo(project.id), null, 'remote revocation synced from history must invalidate cached link');
    // 6. Interfaz: diálogo de confirmación y tarjetas con acciones distintas para activo y revocado.
    const dialogHtml = renderToStaticMarkup(createElement(RevokeShareLinkDialog, { open: true, linkId, label: 'Test 5 · C-0006', busy: false, onCancel: () => {}, onConfirm: () => {} }));
    for (const pattern of [/role="alertdialog" aria-modal="true"/, /\/p\/live1234567890/, /Ocultar del historial/, /Sí, revocar enlace/]) assert.match(dialogHtml, pattern);
    const activeRecord: SharedProposalRecord = { ...storedAfter, id: 'active12345678', revokedAt: undefined, revokedById: undefined, revokedByName: undefined };
    const noop = () => {};
    const cardsHtml = renderToStaticMarkup(createElement(CloudflareHistoryCards, {
      records: [activeRecord, storedAfter], copiedId: null, canRevoke: true, hasProject: () => true,
      onCopy: noop, onOpen: noop, onQr: noop, onWhatsApp: noop, onOpenProject: noop, onRevoke: noop, onHide: noop,
    }));
    for (const pattern of [/aria-label="Revocar enlace en el servidor"/, /aria-label="Ocultar del historial en este dispositivo"/, />Revocado<\/span>/]) assert.match(cardsHtml, pattern);
  } finally {
    resetPublications();
    ShareProposalService.setWorkerUrl('');
  }
});

await section('ShareModalRequestGuard', async () => {
  function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((r) => { resolve = r; });
    return { promise, resolve };
  }
  const guard = createShareRequestGuard();
  const scope = 'synthetic-api|organization-a|user-a|project-a';
  let result: string | null = null;
  let loading = false;
  async function publish(response: Promise<string>) {
    const current = guard.begin();
    loading = true;
    try {
      const value = await response;
      if (current()) result = value;
    } finally {
      if (current()) loading = false;
    }
  }
  guard.update(scope, true);
  const responseA = deferred<string>();
  const pendingA = publish(responseA.promise);
  guard.update(scope, false);
  guard.update(scope, true);
  const responseB = deferred<string>();
  const pendingB = publish(responseB.promise);
  responseA.resolve('old-opening-url');
  await pendingA;
  assert.equal(result, null, 'The previous opening cannot display its URL after reopen');
  assert.equal(loading, true, 'Old request finally cannot stop a new request loading indicator');
  responseB.resolve('current-opening-url');
  await pendingB;
  assert.equal(result, 'current-opening-url');
  assert.equal(loading, false);
  const pendingUnmount = guard.begin();
  guard.invalidate();
  assert.equal(pendingUnmount(), false, 'Unmount and explicit close invalidate responses immediately');
  guard.update(scope, true);
  assert.equal(pendingUnmount(), false, 'Reopening identical context never revalidates an old request');
  const first = guard.begin();
  const second = guard.begin();
  assert.equal(first(), false, 'Only the latest concurrent publication may update the modal');
  assert.equal(second(), true);
  guard.update('synthetic-api|organization-b|user-b|project-a', true);
  assert.equal(second(), false, 'Scope changes invalidate the current publication');
});

await section('SharedProposalScope', async () => {
  const initial = useSimulationStore.getState();
  const originalFetch = globalThis.fetch;
  const serverA = 'https://api-a.example.invalid';
  const serverB = 'https://api-b.example.invalid';
  let generation = initial.sessionGeneration;
  function session(organizationId: string, serverUrl = serverA) {
    useSimulationStore.setState({ syncSettings: { ...initial.syncSettings, serverUrl, authToken: 'synthetic-session',
      currentUser: { id: 'user-' + organizationId, name: 'Synthetic', email: 'qa@example.invalid', role: 'ADMIN', organizationId } }, sessionGeneration: ++generation,
      projects: [], featurePolicyRequest: null });
  }
  function record(id: string, overrides: Partial<SharedProposalRecord> = {}): SharedProposalRecord {
    return { id, projectId: 'same-project-id', projectCode: 'SP-SYNTHETIC', quoteNumber: 'C-0009', clientName: id,
      systemKWp: 5, workerUrl: 'https://share.example.invalid', shareUrl: `https://share.example.invalid/p/${id}`,
      createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 86400000).toISOString(), validityDays: 1, ...overrides };
  }
  function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>((r) => { resolve = r; }); return { promise, resolve }; }
  try {
    session('org-a');
    service.saveSharedRecord(record('proposal-a'));
    const keyA = service.getHistoryScopeKey()!;
    assert.equal(service.getLastSharedInfo('same-project-id')?.id, 'proposal-a');
    session('org-b');
    assert.deepEqual(service.getSharedHistory(), [], 'A links must never appear under B');
    assert.equal(service.getLastSharedInfo('same-project-id'), null, 'Identical project IDs do not share a cache');
    service.saveSharedRecord(record('proposal-b'));
    const keyB = service.getHistoryScopeKey()!;
    assert.notEqual(keyA, keyB);
    session('org-a');
    assert.deepEqual(service.getSharedHistory().map((r) => r.id), ['proposal-a'], 'A history returns intact');
    session('org-a', serverB);
    assert.deepEqual(service.getSharedHistory(), [], 'Organizations with equal IDs on distinct servers remain isolated');
    session('org-a', ' HTTPS://API-A.EXAMPLE.INVALID:443/ ');
    assert.equal(service.getHistoryScopeKey(), keyA, 'Host casing, default port and trailing slash canonicalize');
    assert.equal(service.getSharedHistory().length, 1);
    const legacy = record('legacy-unassigned');
    localStorage.setItem(STORAGE_SHARED_HISTORY_KEY, JSON.stringify([legacy]));
    localStorage.setItem('solarsim_last_share_same-project-id', JSON.stringify({ ...legacy, savedAt: legacy.createdAt }));
    assert.equal(service.hasQuarantinedLegacyHistory(), true);
    session('new-org');
    assert.deepEqual(service.getSharedHistory(), [], 'A matching project ID cannot establish historical ownership');
    assert.equal(localStorage.getItem(STORAGE_SHARED_HISTORY_KEY), JSON.stringify([legacy]), 'Unscoped history remains recoverable');
    assert.ok(localStorage.getItem('solarsim_last_share_same-project-id') !== null);
    const scopedLegacy = record('legacy-owned', { serverUrl: serverA, organizationId: 'legacy-org' });
    localStorage.setItem(STORAGE_SHARED_HISTORY_KEY, JSON.stringify([legacy, scopedLegacy]));
    session('legacy-org');
    assert.deepEqual(service.getSharedHistory().map((r) => r.id), ['legacy-owned'], 'Only explicit source and organization migrate');
    service.deleteSharedRecord('legacy-owned');
    assert.deepEqual(service.getSharedHistory(), [], 'Migrated legacy does not reappear after deletion');
    assert.ok(localStorage.getItem(STORAGE_SHARED_HISTORY_KEY)?.includes('legacy-unassigned'));
    session('org-a');
    const placeholder = record('late-hydration', { clientName: 'Propuesta Solar', projectCode: 'same-project-id', quoteNumber: 'C-0001', systemKWp: 0 });
    service.saveSharedRecord(placeholder);
    const response = deferred<Response>();
    globalThis.fetch = async () => response.promise;
    const hydration = service.hydrateFromCloudflare();
    session('org-b');
    const beforeB = localStorage.getItem(keyB);
    response.resolve(Response.json({ success: true, proposals: [{ id: 'late-hydration', clientName: 'Confidential A', systemKWp: 6 }] }));
    assert.equal((await hydration).updatedCount, 0);
    assert.equal(localStorage.getItem(keyB), beforeB, 'Late hydration never mutates B');
    session('org-a');
    assert.equal(service.getSharedHistory().find((r) => r.id === 'late-hydration')?.clientName, 'Propuesta Solar');
    const backResponse = deferred<Response>();
    globalThis.fetch = async () => backResponse.promise;
    const backHydration = service.hydrateFromCloudflare();
    session('org-b'); session('org-a');
    backResponse.resolve(Response.json({ success: true, proposals: [{ id: 'late-hydration', clientName: 'Stale A' }] }));
    assert.equal((await backHydration).updatedCount, 0, 'A→B→A rejects the previous session result');
    const concurrent = deferred<Response>();
    globalThis.fetch = async () => concurrent.promise;
    const pending = service.hydrateFromCloudflare();
    service.deleteSharedRecord('late-hydration');
    service.saveSharedRecord(record('newer-publication'));
    concurrent.resolve(Response.json({ success: true, proposals: [{ id: 'late-hydration', clientName: 'Deleted A' }] }));
    await pending;
    assert.ok(!service.getSharedHistory().some((r) => r.id === 'late-hydration'), 'Hydration cannot resurrect a deleted record');
    assert.ok(service.getSharedHistory().some((r) => r.id === 'newer-publication'), 'Hydration cannot overwrite concurrently saved history');
    // Production-like publication response arriving after a scope change must not escape through its caller or cache.
    const project = { ...structuredClone(BENCHMARK_PROJECT), id: 'synthetic-project', organizationId: 'org-a', syncServerUrl: serverA };
    const scope = featureScope(serverA, 'org-a');
    useSimulationStore.setState({ projects: [project], loadOrganizationFeaturePolicy: async () => {}, organizationFeaturePolicies: {
      [scope]: { organizationId: 'org-a', version: 1, settings: { selfConsumptionProjection: false, netMeteringRegimeSelector: true, quotations: true } },
    } });
    const publishResponse = deferred<Response>();
    const started = deferred<void>();
    globalThis.fetch = async () => { started.resolve(); return publishResponse.promise; };
    const publishing = service.shareProposal(project, calculateProjectFinancialSummary(project), 7, 'https://share.example.invalid');
    await started.promise;
    session('org-b');
    publishResponse.resolve(Response.json({ success: true, id: 'publication-late', shareUrl: 'https://share.example.invalid/p/publication-late' }));
    const published = await publishing;
    assert.equal(published.success, false);
    assert.equal(published.shareUrl, undefined);
    assert.equal(service.getLastSharedInfo(project.id), null);
    session('org-a');
    for (const suppliedUrl of ['http://share.example.invalid/p/confirmed-publication', 'https://unrelated.example.invalid/p/confirmed-publication', 'javascript:alert(1)']) {
      globalThis.fetch = async () => Response.json({ success: true, id: 'confirmed-publication', shareUrl: suppliedUrl });
      const canonical = await service.shareProposal(project, calculateProjectFinancialSummary(project), 7, 'https://share.example.invalid');
      assert.equal(canonical.success, true);
      assert.equal(canonical.shareUrl, 'https://share.example.invalid/p/confirmed-publication');
      assert.equal(service.getLastSharedInfo(project.id)?.shareUrl, canonical.shareUrl);
    }
    // El visor recibe el nombre comercial vigente del membrete, no el de fábrica ni la razón social que copió la propuesta; uno propio se respeta.
    useSimulationStore.setState({ companies: [{ ...DEFAULT_LOCAL_COMPANY, id: 'org-company:org-a', organizationId: 'org-a', name: 'Electsun Caribe SRL', commercialName: 'Electsun' }] });
    for (const [stored, expected] of [['Electsun Dominicana S.R.L.', 'Electsun'], ['Electsun Caribe SRL', 'Electsun'], [undefined, 'Electsun'], ['Empresa Propia', 'Empresa Propia']] as const) {
      let sent: any;
      globalThis.fetch = async (_url, init) => { sent = JSON.parse(String(init?.body)); return Response.json({ success: true, id: 'issuer-name', shareUrl: 'https://share.example.invalid/p/issuer-name' }); };
      const issued = { ...project, customization: { ...project.customization, companyName: stored } };
      assert.equal((await service.shareProposal(issued, calculateProjectFinancialSummary(issued), 7, 'https://share.example.invalid')).success, true);
      assert.equal(sent.project.customization.companyName, expected);
      assert.equal(sent.calculationSnapshot.issuerSchema, 1, 'el visor sabe que un dato vacío está quitado');
    }
    session('batch-org');
    for (let index = 0; index < 51; index++) service.saveSharedRecord(record(`batch-${index}`, { clientName: 'Propuesta Solar' }));
    const batchSizes: number[] = [];
    globalThis.fetch = async (_url, init) => {
      const ids = JSON.parse(String(init?.body)).ids as string[];
      batchSizes.push(ids.length);
      return Response.json({ success: true, proposals: ids.flatMap((id) => [{ id, clientName: `Hydrated ${id}` }, { id, clientName: 'Duplicate must be ignored' }]) });
    };
    assert.deepEqual(await service.hydrateFromCloudflare(), { updatedCount: 51, errors: 0 });
    assert.deepEqual(batchSizes, [50, 1], 'Worker hydration contract permits at most fifty IDs per batch');
    assert.ok(service.getSharedHistory().every((entry) => entry.clientName !== 'Duplicate must be ignored'));
    session('org-b');
    service.clearAllSharedRecords();
    session('org-a');
    assert.ok(service.getSharedHistory().some((r) => r.id === 'newer-publication'), 'Clearing B retains A history');
    useSimulationStore.setState({ syncSettings: { ...initial.syncSettings, currentUser: null, authToken: null }, sessionGeneration: ++generation });
    assert.deepEqual(service.getSharedHistory(), [], 'Logged-out UI cannot expose authenticated history');
  } finally { globalThis.fetch = originalFetch; useSimulationStore.setState(initial, true); }
});

await section('RichText', async () => {
  // Subconjunto admitido: **negrita**, *cursiva*, viñetas "- ", párrafos (línea en blanco) y saltos de línea.
  // 1. Parse / serialize round-trip keeps the canonical markdown.
  const canonical = 'La **Ley 57-07** fue *promulgada* para:\n\n- Ahorro **inmediato**\n- Plusvalía\n\nÚltima línea\ncon salto.';
  assert.equal(serializeRichText(parseRichText(canonical)), canonical);
  const blocks = parseRichText(canonical);
  assert.equal(blocks.length, 3);
  assert.equal(blocks[1].type, 'list');
  assert.equal(blocks[1].type === 'list' && blocks[1].items.length, 2);
  assert.deepEqual(blocks[0].type === 'paragraph' && blocks[0].lines[0][1], { text: 'Ley 57-07', bold: true });
  // 2. Legacy texts that use "*" as a plain marker are not turned into italics (no flanking).
  const validity = '* Equipos según disponibilidad de inventario | * Propuesta válida por 7 días | * Precios en USD *';
  assert.equal(sanitizeRichText(validity), validity);
  assert.equal(renderRichTextHtml(validity).includes('<em>'), false);
  // Bold without closing marker stays literal.
  assert.equal(sanitizeRichText('Precio **especial'), 'Precio **especial');
  // 3. Sanitize normalizes whitespace, control characters and blank-line runs, and enforces a maximum length.
  assert.equal(sanitizeRichText('  Hola\u0000 mundo \r\n\r\n\r\n\r\nAdiós  '), 'Hola mundo\n\nAdiós');
  assert.equal(sanitizeRichText('**  **'), '', 'Empty bold disappears');
  assert.equal(sanitizeRichText('a'.repeat(50), { maxLength: 10 }), 'a'.repeat(10));
  assert.equal(sanitizeRichText('Uno\nDos', { multiline: false }), 'Uno Dos', 'Single-line fields collapse breaks');
  assert.equal(sanitizeRichText('**Uno** y *dos*', { format: 'plain' }), 'Uno y dos', 'Plain fields drop formatting');
  assert.equal(sanitizeRichText('• Punto uno\n- Punto dos'), '- Punto uno\n- Punto dos', 'Bullet glyphs normalize to "- "');
  assert.equal(sanitizeRichText('* Nota al pie'), '* Nota al pie', 'A leading "* " is legacy text, not a bullet');
  // 4. HTML rendering (Worker) escapes every character and uses span bullets, never ::marker lists.
  const html = renderRichTextHtml('<script>alert(1)</script> **A&B**\n\n- uno\n- *dos*', { boldClass: 'font-bold' });
  assert.ok(!html.includes('<script>'), 'Escapes markup');
  assert.ok(html.includes('&lt;script&gt;'));
  assert.ok(html.includes('<strong class="font-bold">A&amp;B</strong>'));
  assert.ok(html.includes('<em>dos</em>'));
  assert.ok(!/<(ul|ol|li)\b/.test(html), 'No list elements with ::marker');
  assert.ok(html.includes('•'));
  assert.equal(renderRichTextHtml(''), '');
  // 5. Plain projection (for labels, search and AI tools).
  assert.equal(richTextToPlain('**Uno** *dos*\n\n- tres'), 'Uno dos\n\n• tres');
  // 6. serializeEditableDom works on a DOM-like tree (contentEditable output from Chromium).
  const text = (value: string): NodeLike => ({ nodeType: 3, nodeName: '#text', textContent: value, childNodes: [] });
  const el = (name: string, children: NodeLike[], style: Record<string, string> = {}): NodeLike => ({
    nodeType: 1,
    nodeName: name.toUpperCase(),
    textContent: null,
    childNodes: children,
    style,
  });
  const root = el('div', [
    text('La '),
    el('b', [text('Ley')]),
    text(' y '),
    el('span', [text('pesada')], { fontWeight: '700' }),
    el('i', [text(' cursiva')]),
    el('div', [text('Segunda línea')]),
    el('div', [el('br', [])]),
    el('ul', [el('li', [text('uno')]), el('li', [el('strong', [text('dos')])])]),
    el('p', [text('Fin'), el('br', []), text('de texto')]),
    el('script', [text('alert(1)')]),
  ]);
  assert.equal(
    serializeEditableDom(root),
    'La **Ley** y **pesada** *cursiva*\nSegunda línea\n\n- uno\n- **dos**\n\nFin\nde texto',
  );
  // Partial-word emphasis survives the DOM → markdown → render round trip.
  assert.equal(serializeEditableDom(el('div', [el('i', [text('solar')]), text('es')])), '*solar*es');
  assert.ok(renderRichTextHtml('*solar*es').includes('<em>solar</em>es'));
  assert.ok(renderRichTextHtml('pane*les sol*ares').includes('pane<em>les sol</em>ares'));
  assert.equal(renderRichTextHtml('Sistema 5*3 y 2*4').includes('<em>'), false, 'Digits keep asterisks literal');
  // Adjacent bold runs merge and whitespace inside markers moves outside.
  assert.equal(serializeEditableDom(el('div', [el('b', [text('Hola ')]), el('b', [text('mundo')])])), '**Hola mundo**');
  assert.equal(serializeEditableDom(el('div', [text('a'), el('b', [text(' b ')]), text('c')])), 'a **b** c');
  // 7. Editor HTML (contentEditable) is escaped and round-trips through serializeEditableDom.
  const editorHtml = richTextToEditorHtml('Hola **<b>mundo</b>** y *cursiva*\nlínea\n\n- uno\n- dos');
  assert.equal(editorHtml, '<div>Hola <strong>&lt;b&gt;mundo&lt;/b&gt;</strong> y <em>cursiva</em></div><div>línea</div><div><br></div><ul><li>uno</li><li>dos</li></ul>');
  assert.equal(richTextToEditorHtml(''), '<div><br></div>');
});

await section('SummaryText', async () => {
  const project = { panelCount: 38 };
  const summary = { systemCapacityKWp: 23.56, annualProductionKWh: 45000, annualConsumptionKWh: 12000, energyCoveragePct: 95 };
  const panels = '20 Módulos Modelo A (620W) y 18 Módulos Modelo B (610W)';
  const resolve = (text: string, model = panels) => resolveDynamicProjectSummaryParagraph1(text, 'default', project, summary, 'CLIENTE 2026', model);
  const paragraph = 'El consumo promedio anual de **CLIENTE 2026** es de **12,000.0 kWh**. Se propone la instalación de **30 Módulos Modelo antiguo (600W)**, alcanzando una potencia DC instalada de **18.00 kWp**. Producción energética estimada para este sistema es de **30,000.0 kWh anuales**, representando el **80.0%** de cobertura del consumo total.';
  const resolved = resolve(paragraph);
  assert.ok(resolved.includes('**CLIENTE 2026**'), 'Preserve the bold client preceding equipment');
  assert.ok(resolved.includes('**12,000.0 kWh**'), 'Preserve the energy value preceding equipment');
  assert.ok(resolved.includes(`**${panels}**`), 'Update the entire mixed-panel equipment block');
  assert.ok(resolved.includes('**23.56 kWp**'));
  assert.ok(resolved.includes('**45,000.0 kWh anuales**'));
  assert.ok(!resolved.includes('Modelo antiguo'));
  for (const text of [
    'Oferta exclusiva para **CLIENTE 2026** con consumo de **12000 kWh**.',
    'Información personalizada: **12 equipos auxiliares**, **12000 kWh** y **Texto libre**.',
    'Solicitamos **12 inversiones**. Se discute instalar un sistema más adelante.',
  ]) assert.equal(resolve(text), text, 'Do not rewrite unrelated custom bold content');
  assert.equal(resolve('Se instala **1 Módulo Anterior**.', 'Modelo C (620W)'), 'Se instala **38 Módulos Modelo C (620W)**.');
  assert.equal(resolve('Se instala **30 Modulos Anterior**.', 'Modelo C $& (620W)'), 'Se instala **38 Módulos Modelo C $& (620W)**.', 'Model text must be literal in replacements');
  assert.ok(resolve('Cliente **{clientName}**: **{panelModel}**.').includes(`**${panels}**`));
});

await section('ViewSummaries', async () => {
  /**
   * F2 del rediseño del dock: los resúmenes al pie de Energía, Cotización y Retorno muestran exactamente las cifras que
   * mostraba el dock (las del motor y de `tariffPresentation.ts`), con los mismos casos ocultos, y nunca entran al PDF.
   */
  const h = React.createElement;
  const close = (actual: number, expected: number, message: string, tolerance = 1e-9) =>
    assert.ok(Math.abs(actual - expected) <= tolerance, `${message}: ${actual} ≠ ${expected}`);
  const stat = (stats: { id: string; value: string }[], id: string) => stats.find((item) => item.id === id)?.value;
  const legacySpecs = (extra: Partial<LegacyProjectSpecs> = {}): SystemSpecs => migrateLegacySpecs({
    isDetailed: true, pricePerWattUSD: 1.13, panelPowerW: 600, panelCount: 8, autoCalculatePanels: false, panelBrandModel: 'Panel (600W)',
    inverterPowerKW: 5, inverterCount: 1, inverterBrandModel: 'Inversor (5 kW)', hasBattery: false, batteryCapacityKWh: 0, batteryCount: 0,
    dopExchangeRate: 60, saleMarginMultiplier: 1.25, panelUnitPriceUSD: 100, inverterUnitPriceUSD: 1500, batteryUnitPriceUSD: 2000,
    installationUnitPriceUSD: 170, systemLosses: 14, annualDegradation: 0.5, batteryDOD: 90, ...extra,
  } as LegacyProjectSpecs);
  const referencePatch = referenceRatesPatch({ matrix: DEFAULT_RD_TARIFF_MATRIX, avgMonthlyConsumption: 400, dopExchangeRate: 60 }, 'EDESUR', 'BTS1');
  const project = (rates: Partial<UtilityRates> = {}, specs: SystemSpecs = legacySpecs(), monthly = 400): ProjectSimulation => ({
    ...structuredClone(BENCHMARK_PROJECT),
    id: 'view-summaries',
    client: { ...structuredClone(BENCHMARK_PROJECT.client), province: 'Santiago', distributor: 'EDESUR', tariffCode: 'BTS1' },
    specs,
    rates: {
      distributor: 'EDESUR', tariffCode: 'BTS1', targetCoveragePct: 95, currency: 'USD', usdExchangeRate: 60, gridExportFeePct: 25, annualEnergyInflationPct: 3.5,
      netMeteringRegime: 'sie007_2026', ...referencePatch, ...rates,
    } as UtilityRates,
    financials: { ...structuredClone(BENCHMARK_PROJECT.financials), customITBISSavedUSD: 0 },
    monthlyConsumption: Array(12).fill(monthly),
  });
  const complete = (p: ProjectSimulation) => {
    const completeness = proposalCompleteness(p);
    assert.equal(completeness.incomplete, false, 'la propuesta de prueba está completa');
    return completeness;
  };
  // 1. Energía: la factura del resumen es la de `buildBillBreakdown` (la tabla del dock), en ambos modos de cálculo.
  for (const mode of ['legacy', 'self_consumption'] as const) {
    const p = project();
    const breakdown = buildBillBreakdown(p, mode)!;
    const view = buildEnergySummary(p, mode, complete(p))!;
    assert.ok(view, `${mode}: hay resumen con factura por bloques`);
    close(view.totalBeforeDOP, breakdown.totalBeforeDOP, `${mode}: total sin sistema`);
    close(view.totalAfterDOP, breakdown.totalAfterDOP, `${mode}: total con sistema`);
    // Solo presentación: el ahorro del resumen es el de la factura (sin − con), sin la liquidación anual, que va aparte.
    close(view.savingsPerMonthDOP, breakdown.totalBeforeDOP - breakdown.totalAfterDOP, `${mode}: ahorro al mes = factura sin − con sistema`);
    assert.equal(view.savings, wholeDOP(breakdown.totalBeforeDOP - breakdown.totalAfterDOP));
    assert.doesNotMatch(view.tip, /El ahorro suma/);
    assert.match(view.tip, /una vez al año/);
    assert.equal(view.before, wholeDOP(breakdown.totalBeforeDOP));
    assert.equal(view.after, wholeDOP(breakdown.totalAfterDOP));
    assert.equal(view.totalBefore, amountDOP(breakdown.totalBeforeDOP));
    assert.equal(view.totalAfter, amountDOP(breakdown.totalAfterDOP));
    assert.equal(view.reductionChip, `−${Math.round((1 - breakdown.totalAfterDOP / breakdown.totalBeforeDOP) * 100)} %`);
    assert.ok(view.reduces);
    for (const line of view.lines) {
      const source = breakdown.lines.find((item) => item.id === line.id)!;
      assert.equal(line.label, source.label, 'mismo rótulo que el dock');
      assert.equal(line.after, amountDOP(source.afterDOP));
    }
    assert.equal(view.settlement, null, 'precio de liquidación de fábrica (0): sin línea de liquidación, como el dock');
    // Mismo texto que el ⓘ de supuestos del dock.
    const items = unverifiedAssumptions(p.rates);
    assert.equal(view.assumptionsTip, [`${UNVERIFIED_ESTIMATE_LABEL}:`, ...items.map((item) => `• ${item.title}: ${item.valueText}. ${item.note}`)].join('\n'));
    assert.match(view.tip, /12 meses/);
    assert.match(view.tip, /BTS1/);
  }
  // 2. Liquidación anual y cargo por uso de la red con excedente inyectado.
  {
    const exporting = project({ annualCreditSettlementDOPPerKWh: 5, gridUseChargeDOPPerKWh: 4 }, legacySpecs(), 150);
    const breakdown = buildBillBreakdown(exporting)!;
    const view = buildEnergySummary(exporting, 'legacy', complete(exporting))!;
    assert.ok(breakdown.settlementPerMonthDOP > 0, 'hay remanente liquidado');
    assert.equal(view.settlement, `RD$${amountDOP(breakdown.settlementPerMonthDOP)}`);
    close(view.settlementPerMonthDOP, breakdown.settlementPerMonthDOP, 'liquidación por mes');
    close(view.savingsPerMonthDOP, breakdown.totalBeforeDOP - breakdown.totalAfterDOP, 'con liquidación, el ahorro sigue siendo solo de factura');
    assert.ok(view.savingsPerMonthDOP < breakdown.savingsPerMonthDOP, 'la liquidación no se suma al ahorro');
    // Retorno: la liquidación como dato secundario, no sumado.
    const exportingSummary = calculateProjectFinancialSummary(exporting);
    const exportingStrip = buildReturnStrip(exportingSummary, complete(exporting), view);
    // Con poco consumo y cargo por uso de la red, la factura con sistema sube: la franja lo dice sin signo menos.
    assert.equal(view.savingsKind, 'pays_more');
    assert.equal(stat(exportingStrip.stats, 'savings'), `Paga ${view.savings} más`);
    assert.equal(exportingStrip.stats.find((item) => item.id === 'savings')?.note, `Más ${view.settlement}/mes por liquidación anual (aparte)`);
    assert.match(exportingStrip.tip, /una vez al año/);
    const exportingHtml = renderToStaticMarkup(h(EnergyBillSummary, { view }));
    assert.ok(exportingHtml.includes(`Más <span class="font-mono font-semibold text-slate-900">${view.settlement}</span>/mes por liquidación anual del crédito (estimado)`), 'línea gris de la liquidación');
    assert.ok(renderToStaticMarkup(h(ReturnSummaryStrip, { view: exportingStrip })).includes('por liquidación anual (aparte)'));
    const gridUse = view.lines.find((line) => line.id === 'gridUse');
    assert.ok(gridUse, 'con cargo, la fila de uso de la red se muestra');
    assert.equal(gridUse.before, '—', 'sin sistema no hay cargo por uso de la red');
    assert.equal(gridUse.after, amountDOP(breakdown.lines[2].afterDOP));
  }
  // 2b. La factura con sistema sube (o no cambia): «Paga RD$X más al mes» sin signo menos, chip «+N %» sin verde; 0 → «Sin cambio».
  {
    const p = project();
    const base = buildEnergySummary(p, 'legacy', complete(p))!;
    const total = (before: number, after: number) => ({ ...base, totalBeforeDOP: before, totalAfterDOP: after });
    const describe = (before: number, after: number) => {
      const savings = before - after;
      return { savingsPerMonthDOP: savings, ...billSavingsPresentation(before, after) };
    };
    const up = describe(6270, 10665);
    assert.equal(up.savingsKind, 'pays_more');
    assert.equal(up.savingsText, 'Paga RD$4,395 más al mes');
    assert.equal(up.reductionChip, '+70 %');
    assert.equal(up.reduces, false);
    assert.doesNotMatch(up.savingsText, /-|−/, 'sin signo menos');
    const same = describe(5000, 5000.2);
    assert.equal(same.savingsKind, 'no_change');
    assert.equal(same.savingsText, 'Sin cambio en la factura');
    assert.equal(same.reductionChip, '0 %');
    const down = describe(10528, 499);
    assert.equal(down.savingsKind, 'saves');
    assert.equal(down.savingsText, 'Ahorra RD$10,029 al mes');
    assert.equal(down.reductionChip, '−95 %');
    // Panel y franja de Retorno con la factura al alza.
    const upView = { ...total(6270, 10665), ...billSavingsPresentation(6270, 10665), savingsPerMonthDOP: -4395, settlement: null };
    const upHtml = renderToStaticMarkup(h(EnergyBillSummary, { view: upView }));
    assert.ok(upHtml.replace(/<[^>]+>/g, '').includes('Paga RD$4,395 más al mes'), 'el panel dice «Paga … más al mes»');
    assert.match(upHtml, /bg-rose-50[^"]*">\+70 %/, 'chip al alza en tono negativo');
    assert.doesNotMatch(upHtml, /Ahorra/);
    assert.doesNotMatch(upHtml, /RD\$-/);
    assert.doesNotMatch(upHtml, /bg-emerald-700/, 'chip sin verde');
    assert.doesNotMatch(upHtml, /text-emerald-700/, 'total con sistema sin acento');
    const summary = calculateProjectFinancialSummary(p);
    const upStrip = buildReturnStrip(summary, complete(p), upView);
    assert.equal(stat(upStrip.stats, 'savings'), 'Paga RD$4,395 más');
    assert.equal(upStrip.stats.find((item) => item.id === 'savings')?.label, 'Diferencia al mes');
    const sameView = { ...total(5000, 5000.2), ...billSavingsPresentation(5000, 5000.2), savingsPerMonthDOP: -0.2, settlement: null };
    assert.match(renderToStaticMarkup(h(EnergyBillSummary, { view: sameView })), /Sin cambio en la factura/);
    assert.equal(stat(buildReturnStrip(summary, complete(p), sameView).stats, 'savings'), 'Sin cambio');
    assert.equal(stat(buildReturnStrip(summary, complete(p), base).stats, 'savings'), base.savings);
  }
  // 3. Sin medición neta (inyección cero): misma factura del dock, sin fila de uso de la red (vale 0 en los dos lados).
  {
    const zero = project({ ...gridConnectionFields('zero_export') });
    const breakdown = buildBillBreakdown(zero)!;
    const view = buildEnergySummary(zero, 'legacy', complete(zero))!;
    assert.ok(view, 'inyección cero: el dock mostraba la tabla');
    close(view.totalAfterDOP, breakdown.totalAfterDOP, 'inyección cero: total con sistema');
    assert.deepEqual(view.lines.map((line) => line.id), ['fixed', 'energy']);
    assert.equal(view.assumptionsTip, null, 'sin inyección no hay supuestos sin verificar');
  }
  // 4. Casos que el dock no mostraba: precio escalar, régimen anterior, aislado y propuesta incompleta.
  {
    assert.equal(buildEnergySummary(project({ energyRateSource: 'manual' }), 'legacy'), null, 'precio tecleado');
    assert.equal(buildEnergySummary(project({ netMeteringRegime: 'legacy_retention' }), 'legacy'), null, 'régimen anterior');
    assert.equal(buildEnergySummary(project({ ...gridConnectionFields('off_grid') }), 'legacy'), null, 'aislado');
    const incomplete = { ...project(), monthlyConsumption: Array(12).fill(0) };
    assert.equal(buildEnergySummary(incomplete, 'legacy', proposalCompleteness(incomplete)), null, 'incompleta: sin cifras');
  }
  // 5. Sistema y precio, desglosado sin batería: cifras de las franjas del dock.
  {
    const p = project();
    const summary = calculateProjectFinancialSummary(p);
    const completeness = complete(p);
    const system = buildSystemSummary(p, summary, completeness);
    assert.deepEqual(system.stats.map((item) => item.id), ['dc', 'ac', 'dcac']);
    assert.equal(stat(system.stats, 'dc'), '4.80 kWp');
    assert.equal(stat(system.stats, 'ac'), '5.0 kW');
    assert.equal(stat(system.stats, 'dcac'), '0.96');
    assert.equal(system.caption, '8 paneles · 1 inversor');
    const price = buildPriceSummary(p, summary, completeness);
    const matrix = summary.costMatrix;
    const cents = (value: number) => Math.round(value * 100) / 100;
    assert.equal(price.mode, 'cost_matrix');
    assert.deepEqual(price.stats.map((item) => item.label), ['Costo /Wp', 'Ganancia /Wp', 'Venta /Wp', 'Venta /kWp', 'Total de venta']);
    assert.equal(stat(price.stats, 'costWp'), `$${cents(matrix.costPerWattUSD).toFixed(2)}`);
    assert.equal(stat(price.stats, 'saleWp'), `$${cents(matrix.salePricePerWattUSD).toFixed(2)}`);
    {
      const diff = cents(cents(matrix.salePricePerWattUSD) - cents(matrix.costPerWattUSD));
      assert.equal(stat(price.stats, 'profitWp'), `${diff < 0 ? '−' : '+'}$${Math.abs(diff).toFixed(2)}`);
    }
    assert.equal(stat(price.stats, 'saleKWp'), `$${usd(matrix.precioKilosVentasUSD)}`);
    assert.equal(stat(price.stats, 'total'), `$${usd(summary.grossInvestmentUSD)}`);
    assert.equal(price.stats.filter((item) => item.tone === 'accent').length, 1, 'un solo acento: el total');
    const assumptions = resolveAssumptions(p);
    assert.equal(price.caption, `Margen 25 % · ${assumptions.saleMarginMultiplier.toFixed(2)}× · tasa RD$${assumptions.dopExchangeRate}`);
  }
  // 6. Con batería (uno y dos modelos): energía útil y autonomía del motor; capacidad total solo con varios modelos.
  {
    const specs = legacySpecs({ hasBattery: true, batteryCapacityKWh: 5, batteryCount: 2 });
    const p = project({}, specs);
    const summary = calculateProjectFinancialSummary(p);
    const system = buildSystemSummary(p, summary, complete(p));
    assert.deepEqual(system.stats.map((item) => item.id), ['dc', 'ac', 'dcac', 'usable', 'autonomy']);
    assert.equal(stat(system.stats, 'usable'), `${summary.batteryUsableKWh} kWh`);
    assert.equal(stat(system.stats, 'autonomy'), `~${summary.batteryBackupAutonomyHours} h`);
    assert.equal(system.caption, '8 paneles · 1 inversor · 2 baterías');
    assert.match(system.tip, /Autonomía/);
    const two = { ...specs, batteries: [...specs.batteries!, { ...specs.batteries![0], id: 'b2', capacityKWh: 10, count: 1 }] };
    const p2 = project({}, two);
    const summary2 = calculateProjectFinancialSummary(p2);
    const system2 = buildSystemSummary(p2, summary2, complete(p2));
    assert.deepEqual(system2.stats.map((item) => item.id), ['dc', 'ac', 'dcac', 'usable', 'capacity', 'autonomy']);
    assert.equal(stat(system2.stats, 'capacity'), '20.0 kWh · 3 un.');
    assert.equal(stat(system2.stats, 'usable'), `${summary2.batteryUsableKWh} kWh`);
  }
  // 7. Directo $/W: lo que mostraba su franja (precio por W y kWp, margen implícito, ganancia) y el total; sin desglose por Wp.
  {
    const specs = { ...legacySpecs(), pricingMode: 'direct_watt' as const, pricePerWattUSD: 1.4, pricePerKWpUSD: 1400 };
    const p = project({}, specs);
    const summary = calculateProjectFinancialSummary(p);
    const price = buildPriceSummary(p, summary, complete(p));
    assert.equal(price.mode, 'direct_watt');
    assert.deepEqual(price.stats.map((item) => item.label), ['Precio /Wp', 'Precio /kWp', 'Margen', 'Ganancia neta', 'Total de venta']);
    assert.equal(stat(price.stats, 'priceWp'), '$1.40');
    assert.equal(stat(price.stats, 'priceKWp'), '$1,400.00');
    assert.equal(stat(price.stats, 'margin'), `${summary.costMatrix.saleMarginMultiplier.toFixed(2)}× · +${(summary.costMatrix.markupOnCostPct || 0).toFixed(1)}%`);
    assert.equal(stat(price.stats, 'profit'), `+$${usd(summary.costMatrix.gananciaUSD)}`);
    assert.equal(stat(price.stats, 'total'), `$${usd(summary.grossInvestmentUSD)}`);
    close(summary.grossInvestmentUSD, 4.8 * 1000 * 1.4, 'total directo = Wp × $/W', 0.01);
    assert.match(price.tip, /precio por W/);
  }
  // 8. Franja de Retorno: inversión y venta por Wp siempre; factura y ahorro solo con el resumen de Energía.
  {
    const p = project();
    const summary = calculateProjectFinancialSummary(p);
    const completeness = complete(p);
    const energy = buildEnergySummary(p, 'legacy', completeness);
    const strip = buildReturnStrip(summary, completeness, energy);
    assert.deepEqual(strip.stats.map((item) => item.label), ['Inversión del cliente', 'Venta /Wp', 'Factura al mes', 'Ahorro al mes']);
    assert.equal(stat(strip.stats, 'investment'), `$${usd(summary.grossInvestmentUSD)}`);
    assert.equal(stat(strip.stats, 'saleWp'), stat(buildPriceSummary(p, summary, completeness).stats, 'saleWp'), 'la misma venta /Wp que Cotización');
    assert.equal(stat(strip.stats, 'bill'), `${energy!.before} → ${Math.round(energy!.totalAfterDOP).toLocaleString('en-US')}`);
    assert.equal(stat(strip.stats, 'savings'), energy!.savings);
    assert.equal(strip.stats.find((item) => item.id === 'savings')?.note, undefined, 'sin liquidación: sin nota');
    const scalar = buildReturnStrip(summary, completeness, null);
    assert.deepEqual(scalar.stats.map((item) => item.id), ['investment', 'saleWp']);
    assert.doesNotMatch(scalar.tip, /Factura/);
    // Con inversión sobrescrita (`customCostUSD`) la venta /Wp es la efectiva: la inversión mostrada entre los Wp de paneles.
    const custom = project();
    custom.financials.customCostUSD = Math.round(summary.grossInvestmentUSD * 1.5);
    const customSummary = calculateProjectFinancialSummary(custom);
    const customStrip = buildReturnStrip(customSummary, complete(custom), null);
    assert.equal(stat(customStrip.stats, 'investment'), `$${usd(custom.financials.customCostUSD)}`);
    const effectiveWp = customSummary.grossInvestmentUSD / (customSummary.systemCapacityKWp * 1000);
    assert.equal(stat(customStrip.stats, 'saleWp'), `$${effectiveWp.toFixed(2)}`, 'venta /Wp efectiva, no la de la matriz');
    assert.notEqual(stat(customStrip.stats, 'saleWp'), stat(strip.stats, 'saleWp'));
  }
  // 9. Componentes: un ⓘ por bloque, nunca en el PDF ni la impresión.
  {
    const p = project({}, legacySpecs({ hasBattery: true, batteryCapacityKWh: 5, batteryCount: 2 }));
    const summary = calculateProjectFinancialSummary(p);
    const completeness = complete(p);
    const energy = buildEnergySummary(p, 'legacy', completeness)!;
    const energyHtml = renderToStaticMarkup(h(EnergyBillSummary, { view: energy }));
    const priceHtml = renderToStaticMarkup(h(PriceSystemSummary, { system: buildSystemSummary(p, summary, completeness), price: buildPriceSummary(p, summary, completeness) }));
    const returnHtml = renderToStaticMarkup(h(ReturnSummaryStrip, { view: buildReturnStrip(summary, completeness, energy) }));
    for (const [name, html, tips] of [['energía', energyHtml, 2], ['cotización', priceHtml, 2], ['retorno', returnHtml, 1]] as const) {
      assert.match(html, /data-pdf-chrome/, `${name}: fuera del PDF`);
      assert.match(html, /print:hidden/, `${name}: fuera de la impresión`);
      assert.equal((html.match(/role="tooltip"/g) ?? []).length, tips, `${name}: ${tips} ⓘ`);
    }
    assert.match(energyHtml, /Factura mensual estimada/);
    assert.match(energyHtml, /Promedio del año/);
    assert.match(energyHtml, /Total al mes \(RD\$\)/);
    assert.match(energyHtml, /Supuestos sin verificar/);
    assert.ok(energyHtml.includes(energy.after) && energyHtml.includes(energy.savings));
    for (const label of ['Sistema', 'Precio', 'Potencia DC', 'Energía útil', 'Autonomía', 'Total de venta']) assert.ok(priceHtml.includes(label), label);
  }
  // 10. Las pestañas montan cada resumen al final, fuera del documento de la cotización.
  {
    const read = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8');
    const quote = read('../components/simulator/tabs/QuotationEquipmentsTab.tsx');
    assert.ok(quote.lastIndexOf('<PriceSystemSummary') > quote.indexOf('<CostMatrixTable'), 'cotización: al final, tras la matriz y fuera de la hoja');
    assert.match(read('../components/simulator/tabs/EnergyAnalysisTab.tsx'), /<EnergyBillSummary/);
    assert.match(read('../components/simulator/tabs/FinancialReturnTab.tsx'), /<ReturnSummaryStrip/);
  }
});

done();
