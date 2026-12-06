import './support/cssStub';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ShareProposalService, type SharedProposalRecord } from '../services/shareProposalService';
import { DEFAULT_FEATURE_SETTINGS } from '../../shared/applicationFeatures';
import { useSimulationStore } from '../store/useSimulationStore';
import { BENCHMARK_PROJECT } from '../engine/referenceCase';
import { calculateProjectFinancialSummary } from '../engine/financeEngine';
import { proposalLinkState } from '../features/agentTools/appAssistant/deliverables';
import { assistantOwner } from '../features/assistant/tools';
import {
  awaitPublication,
  publicationFor,
  resetPublications,
  setPublicationExecutor,
  startPublication,
} from '../features/agentTools/appAssistant/publication';
import { RevokeShareLinkDialog } from '../components/common/RevokeShareLinkDialog';
import { CloudflareHistoryCards } from '../components/settings/sections/CloudflareHistoryCards';

async function main() {
  localStorage.clear();
  resetPublications();

  const serverUrl = 'https://api.example.invalid';
  const viewerUrl = 'https://viewer.example.invalid';
  const project = {
    ...structuredClone(BENCHMARK_PROJECT),
    id: 'proj-revoke-qa',
    organizationId: 'org-a',
    syncServerUrl: serverUrl,
  };
  const summary = calculateProjectFinancialSummary(project);

  const setActor = (role: 'ADMIN' | 'EDITOR' | 'LECTOR', organizationId = 'org-a', token = 'tok.org.a') => {
    useSimulationStore.setState({
      projects: [project],
      activeProjectId: project.id,
      sessionGeneration: 1,
      syncSettings: {
        ...useSimulationStore.getState().syncSettings,
        serverUrl,
        authToken: token,
        currentUser: { id: `user-${role.toLowerCase()}`, email: 'qa@example.invalid', name: 'QA User', role, organizationId },
      },
      organizationFeaturePolicies: {
        [`${serverUrl}|${organizationId}`]: {
          organizationId,
          version: 1,
          settings: { ...DEFAULT_FEATURE_SETTINGS },
        },
      },
      featurePolicyRequest: { scope: `${serverUrl}|${organizationId}`, status: 'ready' },
    });
  };

  setActor('EDITOR');
  ShareProposalService.setWorkerUrl(viewerUrl);

  const originalFetch = globalThis.fetch;
  const calls: { url: string; method: string; auth: string | null }[] = [];

  try {
    // 1. Strict HTTPS validation is never relaxed on revocation.
    globalThis.fetch = (async () => { throw new Error('HTTP URL must be rejected before network'); }) as typeof fetch;
    const httpRes = await ShareProposalService.revokeSharedLink('abcd1234efgh', 'http://viewer.example.invalid');
    assert.equal(httpRes.success, false);
    assert.match(httpRes.error || '', /HTTPS/i);

    // 2. Read-only account (LECTOR) cannot invoke revocation.
    setActor('LECTOR');
    const readerRes = await ShareProposalService.revokeSharedLink('abcd1234efgh', viewerUrl);
    assert.equal(readerRes.success, false);
    assert.match(readerRes.error || '', /permiso/i);

    // 3. Publish and verify Ocultar del historial (local-only) NEVER calls DELETE.
    setActor('EDITOR');
    const now = Date.now();
    const recordHidden: SharedProposalRecord = {
      id: 'hideonly123456',
      projectId: 'proj-other',
      projectCode: 'SP-2026-099',
      quoteNumber: 'C-0099',
      clientName: 'Solo Ocultar',
      systemKWp: 5.5,
      shareUrl: `${viewerUrl}/p/hideonly123456`,
      createdAt: new Date(now - 60_000).toISOString(),
      expiresAt: new Date(now + 7 * 86400_000).toISOString(),
      validityDays: 7,
      workerUrl: viewerUrl,
    };
    ShareProposalService.saveSharedRecord(recordHidden);
    ShareProposalService.deleteSharedRecord(recordHidden.id);
    assert.equal(calls.length, 0, 'Ocultar del historial must not call server DELETE');
    assert.ok(!ShareProposalService.getSharedHistory().some((r) => r.id === recordHidden.id));

    // 4. Active link + in-memory assistant publication state → Revocar enlace clears BOTH localStorage and publication cache.
    const linkId = 'live1234567890';
    const shareUrl = `${viewerUrl}/p/${linkId}`;
    const expiresAt = new Date(now + 7 * 86400_000).toISOString();
    const revokedAt = new Date(now + 10_000).toISOString();

    setPublicationExecutor(async () => {
      ShareProposalService.saveSharedRecord({
        id: linkId,
        projectId: project.id,
        projectCode: 'SP-2026-006',
        quoteNumber: 'C-0006',
        clientName: 'Test 5',
        systemKWp: summary.systemCapacityKWp,
        shareUrl,
        createdAt: new Date(now).toISOString(),
        expiresAt,
        validityDays: 7,
        workerUrl: viewerUrl,
      });
      // Simulate lastShareKey written by shareProposal.
      const scopeKey = ShareProposalService.getHistoryScopeKey()!;
      localStorage.setItem(`${scopeKey}:last:${encodeURIComponent(project.id)}`, JSON.stringify({
        serverUrl,
        organizationId: 'org-a',
        id: linkId,
        shareUrl,
        expiresAt,
        validityDays: 7,
        savedAt: new Date(now).toISOString(),
      }));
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
      const url = String(input);
      const method = (init?.method || 'GET').toUpperCase();
      const headers = new Headers(init?.headers);
      calls.push({ url, method, auth: headers.get('Authorization') });
      if (method === 'DELETE' && url === `${viewerUrl}/api/share/${linkId}`) {
        deleteCalls++;
        return Response.json({
          success: true,
          id: linkId,
          revoked: true,
          alreadyRevoked: deleteCalls > 1,
          revokedAt,
          revokedById: 'user-editor',
          revokedByName: 'QA User',
        });
      }
      throw new Error(`Unexpected fetch ${method} ${url}`);
    }) as typeof fetch;

    const rev1 = await ShareProposalService.revokeSharedLink(linkId);
    assert.equal(rev1.success, true);
    assert.equal(rev1.revoked, true);
    assert.equal(rev1.alreadyRevoked, false);
    assert.equal(rev1.revokedAt, revokedAt);
    assert.equal(calls.at(-1)?.method, 'DELETE');
    assert.equal(calls.at(-1)?.auth, 'Bearer tok.org.a');

    // No active cached copy remains: lastShareKey cleared, publication cache cleared, deliverables says published: false.
    assert.equal(ShareProposalService.getLastSharedInfo(project.id), null);
    assert.equal(publicationFor(owner, project.id), undefined);
    assert.equal(proposalLinkState(project, pubState).published, false, 'even a captured PublicationState must not report a revoked URL as published');

    const storedAfter = ShareProposalService.getSharedHistory().find((r) => r.id === linkId);
    assert.ok(storedAfter && storedAfter.revokedAt === revokedAt);
    const timeInfo = ShareProposalService.getRemainingTime(storedAfter.createdAt, storedAfter.expiresAt, storedAfter.revokedAt);
    assert.equal(timeInfo.isRevoked, true);
    assert.equal(timeInfo.badgeText, 'Revocado');

    // Idempotent second revocation succeeds cleanly.
    const rev2 = await ShareProposalService.revokeSharedLink(linkId);
    assert.equal(rev2.success, true);
    assert.equal(rev2.alreadyRevoked, true);

    // 5. Remote revocation discovered via syncSharedHistory clears lastShareKey and in-memory publication cache.
    const remoteId = 'remote987654321';
    const remoteUrl = `${viewerUrl}/p/${remoteId}`;
    const scopeKey = ShareProposalService.getHistoryScopeKey()!;
    ShareProposalService.saveSharedRecord({
      id: remoteId,
      projectId: project.id,
      projectCode: 'SP-2026-006',
      quoteNumber: 'C-0006',
      clientName: 'Test 5',
      systemKWp: summary.systemCapacityKWp,
      shareUrl: remoteUrl,
      createdAt: new Date(now).toISOString(),
      expiresAt,
      validityDays: 7,
      workerUrl: viewerUrl,
    });
    localStorage.setItem(`${scopeKey}:last:${encodeURIComponent(project.id)}`, JSON.stringify({
      serverUrl, organizationId: 'org-a', id: remoteId, shareUrl: remoteUrl, expiresAt, validityDays: 7, savedAt: new Date(now).toISOString(),
    }));
    assert.equal(ShareProposalService.getLastSharedInfo(project.id)?.id, remoteId);

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === `${viewerUrl}/api/share/history`) {
        return Response.json({
          success: true,
          cursor: null,
          proposals: [{
            id: remoteId,
            organizationId: 'org-a',
            projectId: project.id,
            projectCode: 'SP-2026-006',
            quoteNumber: 'C-0006',
            clientName: 'Test 5',
            systemKWp: summary.systemCapacityKWp,
            createdAt: new Date(now).toISOString(),
            expiresAt,
            validityDays: 7,
            revokedAt,
            revokedById: 'other-admin',
            revokedByName: 'Admin Remoto',
          }],
        });
      }
      throw new Error(`Unexpected sync fetch ${url}`);
    }) as typeof fetch;

    const synced = await ShareProposalService.syncSharedHistory(false);
    assert.equal(synced.errors, 0);
    assert.equal(ShareProposalService.getLastSharedInfo(project.id), null, 'remote revocation synced from history must invalidate cached link');

    // 6. UI distinction: RevokeShareLinkDialog confirmation + CloudflareHistoryCards active vs revoked actions.
    const dialogHtml = renderToStaticMarkup(createElement(RevokeShareLinkDialog, {
      open: true,
      linkId,
      label: 'Test 5 · C-0006',
      busy: false,
      onCancel: () => {},
      onConfirm: () => {},
    }));
    assert.match(dialogHtml, /role="alertdialog" aria-modal="true"/);
    assert.match(dialogHtml, /\/p\/live1234567890/);
    assert.match(dialogHtml, /Ocultar del historial/);
    assert.match(dialogHtml, /Sí, revocar enlace/);

    const activeRecord: SharedProposalRecord = {
      ...storedAfter,
      id: 'active12345678',
      revokedAt: undefined,
      revokedById: undefined,
      revokedByName: undefined,
    };
    const cardsHtml = renderToStaticMarkup(createElement(CloudflareHistoryCards, {
      records: [activeRecord, storedAfter],
      copiedId: null,
      canRevoke: true,
      hasProject: () => true,
      onCopy: () => {},
      onOpen: () => {},
      onQr: () => {},
      onWhatsApp: () => {},
      onOpenProject: () => {},
      onRevoke: () => {},
      onHide: () => {},
    }));
    assert.match(cardsHtml, /aria-label="Revocar enlace en el servidor"/);
    assert.match(cardsHtml, /aria-label="Ocultar del historial en este dispositivo"/);
    assert.match(cardsHtml, />Revocado<\/span>/);

    console.log('testShareLinkRevocation: OK');
  } finally {
    globalThis.fetch = originalFetch;
    resetPublications();
    ShareProposalService.setWorkerUrl('');
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
