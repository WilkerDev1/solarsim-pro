// Suite consolidada «Proposals». Cada sección es una suite original (su nombre) con todas sus comprobaciones; el kit
// restaura store, fetch y localStorage entre secciones.
import { isolateStore, section, suite } from './support/testKitB';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { normalizeProposalDraft } from '../../shared/aiProposal';
import { migrateLegacySpecs, readEquipment } from '../../shared/equipment';
import { commercialState, isProposalCommercial, commercialCopy } from '../../shared/proposalCommercial';
import { cleanClientName, getTariffDisplayName } from '../../shared/proposalPresentation';
import { projectDateStamps, projectDateSummary } from '../components/dashboard/projectPresentation';
import { ProposalDates } from '../components/dashboard/ProposalDates';
import { missingAnnexesConfirmation } from '../components/pdf/annexes/confirmMissingAnnexes';
import { DEFAULT_PDF_SECTION_ORDER } from '../constants/pdfSections';
import { DEFAULT_EQUIPMENT_CATALOG } from '../data/defaultEquipmentCatalog';
import { DEFAULT_RD_TARIFF_MATRIX, referenceBillingTariff, getReferenceEnergyRateUSD } from '../data/rdTariffs';
import { createNewProposal, isConsumptionEstimated, NEW_PROPOSAL_DEFAULTS } from '../domain/newProposal';
import { contractPriceForTotals, PENDING_VALUE, proposalActionBlock, proposalCompleteness, proposalResults, shownMetric } from '../domain/proposalCompleteness';
import { aiProposalFactoryOptions, buildProjectFromDraft } from '../domain/proposalDraft';
import { SIZING_ASSUMPTIONS, recommendInverterCount } from '../domain/sizing';
import { calculateProjectFinancialSummary, isDirectWattPricing, resolveAnnualDegradationPct } from '../engine/financeEngine';
import { BENCHMARK_PROJECT, BENCHMARK_LEGACY_SPECS } from '../engine/referenceCase';
import { executeAgentTool } from '../features/agentTools/registry';
import { assistantOwner } from '../features/assistant/tools';
import { salesPerformance } from '../features/proposals/commercial';
import { orderProposalFamilies, proposalFamily, unlinkableDrag, unlinkOnQuickDrop, startProposalDrag, stopProposalDrag, currentProposalDrag, onProposalDragStop } from '../features/proposals/proposalGroups';
import { createQuotationFromProposal } from '../features/quotations/proposalConversion';
import { ALL_CONVERSION_BLOCKS } from '../features/quotations/proposalSource';
import { createProposalAttachmentResolver } from '../services/proposalAttachmentResolver';
import { DEFAULT_SIMULATION_SETTINGS, DEFAULT_TARGET_MARGIN_PCT } from '../store/defaultSimulationSettings';
import { hydrateSimulationStore } from '../store/persistence/hydrateSimulationStore';
import { serializeSimulationStore } from '../store/persistence/serializeSimulationStore';
import { DEFAULT_AGENT_POLICY } from '../store/slices/agentSlice';
import { projectDifferences } from '../store/sync/projectDifferences';
import { restoreProjectContent } from '../store/sync/projectMutation';
import { reconcilePulledProjects } from '../store/sync/projectReconciliation';
import { EMPTY_UNDO_HISTORY } from '../store/undo/projectUndoJournal';
import { useSimulationStore as store, useSimulationStore } from '../store/useSimulationStore';
import type { AttachedPDFDocument, LegacyProjectSpecs, ProjectSimulation } from '../types';
import type { SolarEquipmentItem } from '../types/equipment';
import { buildAITariffContext } from '../utils/aiTariffContext';
import { editEquipmentGroup } from '../utils/equipmentGroups';
import { resolveProjectEquipment } from '../utils/equipmentMatchingUtils';
import { buildPdfLayout, proposalDocumentLayout, proposalDocumentSections } from '../utils/pdfLayout';
import { applyAnnexPlan, catalogAnnexId, dismissAnnex, planDatasheetAnnexes, restoreDismissedAnnexes, unresolvedEquipmentIds } from '../utils/proposalAnnexes';
import { datasheetDisplayName, datasheetFileName, proposalDatasheets } from '../utils/proposalDatasheets';
import { targetMarginDraftValue, targetMarginOnBlur } from '../utils/saleMargin';

const done = suite('Proposals');
isolateStore(useSimulationStore);

await section('ProposalAnnexes', async () => {
  const NOW = '2026-10-21T12:00:00.000Z';
  const entry = (id: string, type: SolarEquipmentItem['type'], displayName: string, extra: Partial<SolarEquipmentItem> = {}): SolarEquipmentItem => ({
    id, type, displayName, brand: 'QA', modelSeries: 'QA', createdAt: '2026-10-21', updatedAt: '2026-10-21', ...extra,
  });
  const catalog = [
    entry('pa', 'panel', 'QA 600 W', { datasheetAssetId: 'sheet-family', datasheetName: '5f3b762bf4e99b1.pdf' }),
    entry('pb', 'panel', 'QA 620 W', { datasheetAssetId: 'sheet-family', datasheetName: '5f3b762bf4e99b1.pdf' }),
    entry('inv', 'inverter', 'QA Inversor 8K', { datasheetAssetId: 'sheet-inverter' }),
    entry('bat', 'battery', 'QA Batería 16', { datasheetAssetId: 'sheet-battery' }),
    entry('photo', 'inverter', 'QA Foto', { datasheetAssetId: 'sheet-photo', datasheetName: 'scan.jpg' }),
    entry('url', 'battery', 'QA URL', { datasheetUrl: 'https://qa.example.invalid/ficha.pdf' }),
  ];
  const project = (): ProjectSimulation => {
    const p = structuredClone(BENCHMARK_PROJECT);
    p.specs.panels = [{ id: 'g1', catalogItemId: 'pa', brandModel: 'QA 600 W', powerW: 600, count: 10 }, { id: 'g2', catalogItemId: 'pb', brandModel: 'QA 620 W', powerW: 620, count: 4 }];
    p.specs.inverters = [{ id: 'g3', catalogItemId: 'inv', brandModel: 'QA Inversor 8K', powerKW: 8, count: 1 }];
    p.specs.batteries = [{ id: 'g4', catalogItemId: 'bat', brandModel: 'QA Batería 16', capacityKWh: 16, count: 0 }];
    p.specs.hasBattery = true;
    p.customization = { ...p.customization, attachedPdfs: [], dismissedDatasheetKeys: [] };
    return p;
  };
  // 1. Plan: in-use equipment with a catalog PDF asset; variants sharing one asset give one annex.
  const p = project();
  const plan = planDatasheetAnnexes(p, catalog);
  assert.deepEqual(plan.map((annex) => annex.key), ['sheet-family', 'sheet-inverter'], 'count 0 equipment is skipped');
  assert.equal(plan[0].title, 'Ficha técnica — QA 600 W');
  assert.equal(plan[0].fileName, 'Ficha técnica - QA 600 W.pdf', 'Never the deduplicated server name');
  assert.equal(plan[0].catalogItemId, 'pa');
  p.specs.inverters = [{ id: 'g3', catalogItemId: 'photo', brandModel: 'QA Foto', powerKW: 8, count: 1 }];
  p.specs.batteries = [{ id: 'g4', catalogItemId: 'url', brandModel: 'QA URL', capacityKWh: 16, count: 1 }];
  assert.deepEqual(planDatasheetAnnexes(p, catalog).map((annex) => annex.key), ['sheet-family'], 'Image datasheets and external URLs are not automatic annexes');
  // 2. Apply: new annexes are enabled, catalog-origin, out of the index; existing manual annexes are untouched.
  const manual: AttachedPDFDocument = { id: 'att-manual', fileName: 'Plano.pdf', fileSize: 10, pageCount: 2, title: 'Plano', uploadedAt: NOW, enabled: true, addToTableOfContents: true };
  const base = project();
  base.customization!.attachedPdfs = [manual];
  const first = applyAnnexPlan(base.customization!, planDatasheetAnnexes(base, catalog), NOW, new Set());
  assert.equal(first.changed, true);
  assert.deepEqual(first.attachedPdfs.map((att) => att.id), ['att-manual', catalogAnnexId('sheet-family'), catalogAnnexId('sheet-inverter')]);
  const auto = first.attachedPdfs[1];
  assert.deepEqual(
    { origin: auto.origin, enabled: auto.enabled, toc: auto.addToTableOfContents, key: auto.sourceDatasheetKey, assetId: auto.assetId, pending: auto.pageCountPending, thumb: auto.thumbnailDataUrl },
    { origin: 'catalog', enabled: true, toc: false, key: 'sheet-family', assetId: 'sheet-family', pending: true, thumb: undefined },
  );
  assert.equal(first.attachedPdfs[0], manual, 'Manual annex object is preserved');
  assert.equal(catalogAnnexId('sheet-family'), catalogAnnexId('sheet-family'), 'Deterministic id: the same annex on every device');
  // Idempotent: a second pass changes nothing (no write, no sync churn).
  base.customization!.attachedPdfs = first.attachedPdfs;
  const again = applyAnnexPlan(base.customization!, planDatasheetAnnexes(base, catalog), NOW, new Set());
  assert.equal(again.changed, false);
  assert.equal(again.attachedPdfs, base.customization!.attachedPdfs);
  // User edits to an automatic annex (title, enabled, order, index) survive later passes.
  const edited = first.attachedPdfs.map((att) => (att.id === catalogAnnexId('sheet-inverter') ? { ...att, title: 'Inversor — hoja oficial', enabled: false, addToTableOfContents: true } : att)).reverse();
  base.customization!.attachedPdfs = edited;
  assert.equal(applyAnnexPlan(base.customization!, planDatasheetAnnexes(base, catalog), NOW, new Set()).changed, false);
  // 3. Removed equipment drops its automatic annex; manual annexes stay even if they came from the catalog.
  const legacyManual: AttachedPDFDocument = { ...manual, id: 'att-legacy', sourceDatasheetKey: 'sheet-inverter', title: 'Ficha adjuntada a mano' };
  base.customization!.attachedPdfs = [...first.attachedPdfs, legacyManual];
  base.specs.inverters = [{ id: 'g3', catalogItemId: 'inv', brandModel: 'QA Inversor 8K', powerKW: 8, count: 0 }];
  const removed = applyAnnexPlan(base.customization!, planDatasheetAnnexes(base, catalog), NOW, new Set());
  assert.deepEqual(removed.attachedPdfs.map((att) => att.id), ['att-manual', catalogAnnexId('sheet-family'), 'att-legacy']);
  // A manual annex with the same source key prevents a duplicate automatic one.
  base.specs.inverters = [{ id: 'g3', catalogItemId: 'inv', brandModel: 'QA Inversor 8K', powerKW: 8, count: 1 }];
  base.customization!.attachedPdfs = [manual, legacyManual];
  const deduped = applyAnnexPlan(base.customization!, planDatasheetAnnexes(base, catalog), NOW, new Set());
  assert.deepEqual(deduped.attachedPdfs.map((att) => att.id), ['att-manual', 'att-legacy', catalogAnnexId('sheet-family')]);
  // 3b. Catalog still loading: equipment in use that is not in the catalog yet keeps its annex (and the user's edits).
  {
    const loading = project();
    loading.customization!.attachedPdfs = first.attachedPdfs.map((att) => (att.id === catalogAnnexId('sheet-inverter') ? { ...att, title: 'Inversor — revisada', enabled: false, addToTableOfContents: true } : att));
    const before = loading.customization!;
    const partial = catalog.filter((item) => item.id !== 'inv'); // the inverter's catalog record has not arrived
    const pendingIds = unresolvedEquipmentIds(loading, partial);
    assert.equal(pendingIds.has('inv'), true);
    assert.equal(unresolvedEquipmentIds(loading, catalog).size, 0, 'A fully resolved catalog protects nothing');
    // Shared datasheet (accepted trade-off): the annex's representative variant (pa) is detached while the other (pb) is
    // unresolved. The shared annex may disappear for a moment (pending only covers the ids groups point to) and is
    // recreated once pb resolves; a permanent stale annex was the worse outcome.
    const shared = structuredClone(loading);
    shared.specs.panels = [{ id: 'g2', catalogItemId: 'pb', brandModel: 'QA 620 W', powerW: 620, count: 4 }];
    const noPb = catalog.filter((item) => item.id !== 'pb');
    const sharedGap = applyAnnexPlan(before, planDatasheetAnnexes(shared, noPb), NOW, unresolvedEquipmentIds(shared, noPb));
    assert.equal(sharedGap.attachedPdfs.some((att) => att.id === catalogAnnexId('sheet-family')), false, 'Temporary gap: the shared annex is not protected by a different item');
    const sharedBack = applyAnnexPlan(sharedGap, planDatasheetAnnexes(shared, catalog), NOW, unresolvedEquipmentIds(shared, catalog));
    assert.equal(sharedBack.attachedPdfs.some((att) => att.id === catalogAnnexId('sheet-family')), true, 'Recreated when pb resolves');
    const during = applyAnnexPlan(before, planDatasheetAnnexes(loading, partial), NOW, pendingIds);
    assert.equal(during.changed, false, 'Nothing is deleted or rewritten while the record is missing');
    assert.equal(during.attachedPdfs, before.attachedPdfs);
    // Without the pending set the annex would be dropped (the old behaviour this guards against).
    assert.equal(applyAnnexPlan(before, planDatasheetAnnexes(loading, partial), NOW, new Set()).changed, true);
    // A group the user detached by hand is not pending: its old annex is removed, not kept forever.
    {
      const manual = structuredClone(loading);
      manual.specs.inverters = [{ id: 'g9', brandModel: 'Inversor propio', powerKW: 8, count: 1, manualModel: true }];
      assert.equal(unresolvedEquipmentIds(manual, catalog).size, 0, 'manual model protects nothing');
      const result = applyAnnexPlan(before, planDatasheetAnnexes(manual, catalog), NOW, unresolvedEquipmentIds(manual, catalog));
      assert.equal(result.attachedPdfs.some((att) => att.id === catalogAnnexId('sheet-inverter')), false, 'old model datasheet leaves the export');
    }
    // One model detached by hand while panels are unresolved in a loaded (partial) catalog: only the panels' own annexes
    // are protected; the detached inverter's annex leaves (this case used to keep it until the sync finished).
    {
      const mixed = structuredClone(loading);
      mixed.specs.inverters = [{ id: 'inv', brandModel: 'Inversor propio', powerKW: 8, count: 1, manualModel: true }];
      const noPanels = catalog.filter((item) => item.type !== 'panel'); // the panel records have not arrived
      const pending = unresolvedEquipmentIds(mixed, noPanels);
      assert.equal(pending.has('inv'), false, 'the detached item is not protected by unrelated unresolved groups');
      assert.equal(pending.has('pa'), true);
      const partialPlan = applyAnnexPlan(before, planDatasheetAnnexes(mixed, noPanels), NOW, pending);
      assert.equal(partialPlan.attachedPdfs.some((att) => att.id === catalogAnnexId('sheet-family')), true, 'the unresolved panel annex stays');
      assert.equal(partialPlan.attachedPdfs.some((att) => att.id === catalogAnnexId('sheet-inverter')), false);
      // The sync finishes: the group is still detached, no group uses the item and the plan removes its annex.
      const done = applyAnnexPlan(before, planDatasheetAnnexes(mixed, catalog), NOW, unresolvedEquipmentIds(mixed, catalog));
      assert.equal(done.attachedPdfs.some((att) => att.id === catalogAnnexId('sheet-inverter')), false);
      // The detached group never resolves through its old catalog id (cases of the id fallback live in testParameterDockSuite, section ParameterDockEquipment).
      assert.equal(unresolvedEquipmentIds(mixed, catalog).size, 0);
    }
    // The record arrives: the same annex objects survive, nothing is recreated.
    assert.equal(applyAnnexPlan(before, planDatasheetAnnexes(loading, catalog), NOW, unresolvedEquipmentIds(loading, catalog)).changed, false);
    // The proposal stops using the equipment (count 0 or removed group): the annex is removed even if the catalog is still partial.
    const unused = structuredClone(loading);
    unused.specs.inverters = [{ id: 'g3', catalogItemId: 'inv', brandModel: 'QA Inversor 8K', powerKW: 8, count: 0 }];
    const gone = applyAnnexPlan(before, planDatasheetAnnexes(unused, partial), NOW, unresolvedEquipmentIds(unused, partial));
    assert.deepEqual(gone.attachedPdfs.map((att) => att.id), ['att-manual', catalogAnnexId('sheet-family')]);
  }
  // 3c. Legacy (unmigrated) proposals have synthetic group ids and no catalogItemId: still protected while the catalog is empty.
  {
    const legacy = project();
    legacy.customization!.attachedPdfs = first.attachedPdfs.map((att) => (att.id === catalogAnnexId('sheet-inverter') ? { ...att, title: 'Inversor — revisada' } : att));
    legacy.specs.inverters = undefined;
    (legacy.specs as LegacyProjectSpecs).inverterBrandModel = 'QA Inversor 8K';
    (legacy.specs as LegacyProjectSpecs).inverterPowerKW = 8;
    (legacy.specs as LegacyProjectSpecs).inverterCount = 1;
    const before = legacy.customization!;
    const none: SolarEquipmentItem[] = [];
    const during = applyAnnexPlan(before, planDatasheetAnnexes(legacy, none), NOW, unresolvedEquipmentIds(legacy, none));
    assert.equal(during.changed, false, 'Legacy groups do not lose their annexes while the catalog is empty');
    assert.equal(during.attachedPdfs, before.attachedPdfs);
    const gone = structuredClone(legacy);
    (gone.specs as LegacyProjectSpecs).inverterCount = 0;
    gone.specs.panels = [];
    (gone.specs as LegacyProjectSpecs).panelBrandModel = undefined;
    (gone.specs as LegacyProjectSpecs).panelCount = 0;
    assert.deepEqual(applyAnnexPlan(before, planDatasheetAnnexes(gone, none), NOW, unresolvedEquipmentIds(gone, none)).attachedPdfs.map((att) => att.id), ['att-manual']);
  }
  // 3d. Scope of the pending set with a LOADED catalog: only what unresolved groups point to is protected.
  {
    const withAnnexes = () => {
      const proposal = project();
      proposal.customization!.attachedPdfs = applyAnnexPlan(proposal.customization!, planDatasheetAnnexes(proposal, catalog), NOW, new Set()).attachedPdfs;
      return proposal;
    };
    const ids = (proposal: ProjectSimulation, items: SolarEquipmentItem[]) =>
      applyAnnexPlan(proposal.customization!, planDatasheetAnnexes(proposal, items), NOW, unresolvedEquipmentIds(proposal, items)).attachedPdfs.map((att) => att.id);
    // (a) An unmatched manual inverter (no catalogItemId, no manualModel) stays while a panel is replaced: the old panel sheet leaves.
    {
      const proposal = withAnnexes();
      proposal.specs.panels = [{ id: 'g1', catalogItemId: 'pa', brandModel: 'QA 600 W', powerW: 600, count: 0 }, { id: 'g5', catalogItemId: 'photo2', brandModel: 'QA Nuevo', powerW: 700, count: 4 }];
      proposal.specs.inverters = [{ id: 'g3', brandModel: 'Inversor sin ficha', powerKW: 8, count: 1 }];
      const withNew = [...catalog, entry('photo2', 'panel', 'QA Nuevo', { datasheetAssetId: 'sheet-new' })];
      assert.equal(unresolvedEquipmentIds(proposal, withNew).size, 0, 'a group without catalog reference protects nothing once the catalog is loaded');
      assert.deepEqual(ids(proposal, withNew), [catalogAnnexId('sheet-new')], 'only the new panel sheet remains; old panel and inverter sheets are removed');
    }
    // (b) A group pointing to an id missing from the loaded catalog keeps its own annex; unused ones are removed.
    {
      const proposal = withAnnexes();
      proposal.specs.panels = [{ id: 'g1', catalogItemId: 'pa', brandModel: 'QA 600 W', powerW: 600, count: 10 }, { id: 'g2', catalogItemId: 'pb', brandModel: 'QA 620 W', powerW: 400, count: 0 }];
      proposal.specs.inverters = [{ id: 'g3', catalogItemId: 'inv', brandModel: 'QA Inversor 8K', powerKW: 8, count: 0 }];
      const noPa = catalog.filter((item) => item.id !== 'pa');
      assert.deepEqual([...unresolvedEquipmentIds(proposal, noPa)], ['pa']);
      assert.deepEqual(ids(proposal, noPa), [catalogAnnexId('sheet-family')], 'the annex of the deleted/unsynced item stays; the unused inverter annex is removed');
    }
    // (c) Catalog not loaded: everything is kept, including annexes nobody points to.
    {
      const proposal = withAnnexes();
      proposal.specs.inverters = [{ id: 'g3', brandModel: 'Inversor sin ficha', powerKW: 8, count: 1 }];
      assert.deepEqual([...unresolvedEquipmentIds(proposal, [])].sort(), ['inv', 'pa'].sort());
      assert.deepEqual(ids(proposal, []), proposal.customization!.attachedPdfs!.map((att) => att.id));
    }
    // (d) manualModel never protects.
    {
      const proposal = withAnnexes();
      proposal.specs.inverters = [{ id: 'inv', catalogItemId: 'inv', brandModel: 'Inversor propio', powerKW: 8, count: 1, manualModel: true }];
      assert.equal(unresolvedEquipmentIds(proposal, catalog).size, 0);
      assert.equal(ids(proposal, catalog).includes(catalogAnnexId('sheet-inverter')), false);
    }
  }
  // 4. Dismiss and restore.
  base.customization!.attachedPdfs = first.attachedPdfs;
  const dismissed = dismissAnnex(base.customization!, catalogAnnexId('sheet-family'));
  assert.deepEqual(dismissed.dismissedDatasheetKeys, ['sheet-family']);
  assert.deepEqual(dismissed.attachedPdfs.map((att) => att.id), ['att-manual', catalogAnnexId('sheet-inverter')]);
  const afterDismiss = applyAnnexPlan({ ...base.customization!, ...dismissed }, planDatasheetAnnexes(base, catalog), NOW, new Set());
  assert.equal(afterDismiss.changed, false, 'A dismissed datasheet is not re-added');
  assert.deepEqual(dismissAnnex(base.customization!, 'att-manual'), { attachedPdfs: [first.attachedPdfs[1], first.attachedPdfs[2]] }, 'Removing a manual annex does not record a dismissal');
  const restored = applyAnnexPlan({ ...base.customization!, ...dismissed, ...restoreDismissedAnnexes() }, planDatasheetAnnexes(base, catalog), NOW, new Set());
  assert.deepEqual(restored.attachedPdfs.map((att) => att.id), ['att-manual', catalogAnnexId('sheet-inverter'), catalogAnnexId('sheet-family')]);
  // 5. Attachment bytes: IndexedDB → preview cache → server, saved back for the next export.
  const pdf = (text: string) => new TextEncoder().encode(`%PDF-1.7 ${text}`).buffer as ArrayBuffer;
  const saved: string[] = [];
  const local = new Map<string, ArrayBuffer>([['att-manual', pdf('local')]]);
  const calls: string[] = [];
  const resolver = createProposalAttachmentResolver({
    projectId: 'qa-project',
    storage: {
      getAttachment: async (id) => local.get(id) ?? null,
      saveAttachment: async (id, _projectId, _name, buffer) => { saved.push(id); local.set(id, buffer); },
    },
    cachedAsset: async (assetId) => { calls.push(`cache:${assetId}`); return assetId === 'cached' ? new Blob([pdf('cached')]) : null; },
    fetchAsset: async (assetId) => { calls.push(`server:${assetId}`); return assetId === 'remote' ? new Blob([pdf('remote')]) : assetId === 'html' ? new Blob(['<html>']) : null; },
  });
  const text = (buffer: ArrayBuffer | null) => (buffer ? new TextDecoder().decode(buffer) : null);
  assert.equal(text(await resolver(manual)), '%PDF-1.7 local');
  assert.deepEqual(calls, [], 'Local bytes need nothing else');
  const annex = (assetId?: string): AttachedPDFDocument => ({ ...auto, id: `att-${assetId}`, assetId });
  assert.equal(text(await resolver(annex('cached'))), '%PDF-1.7 cached');
  assert.deepEqual(calls, ['cache:cached'], 'The preview cache avoids the download');
  assert.equal(text(await resolver(annex('remote'))), '%PDF-1.7 remote');
  assert.deepEqual(saved, ['att-cached', 'att-remote'], 'Recovered bytes are saved on this device');
  assert.equal(await resolver(annex('html')), null, 'Non-PDF content is never merged');
  assert.equal(await resolver(annex(undefined)), null, 'A manual annex from another device has no source');
  const legacyCatalogAnnex: AttachedPDFDocument = { ...manual, id: 'att-old-button', sourceDatasheetKey: 'remote' };
  assert.equal(text(await resolver(legacyCatalogAnnex)), '%PDF-1.7 remote', 'Annexes added with the old catalog button are recovered by their asset key');
  assert.equal(await resolver({ ...manual, id: 'att-url', sourceDatasheetKey: 'https://qa.example.invalid/ficha.pdf' }), null, 'External URLs are never fetched at export');
  const failing = createProposalAttachmentResolver({ projectId: 'qa', storage: { getAttachment: async () => null, saveAttachment: async () => undefined }, cachedAsset: async () => null, fetchAsset: async () => { throw new Error('HTTP 500'); } });
  assert.equal(await failing(annex('remote')), null, 'Failures are reported as missing, never thrown');
  // 6. Export asks before dropping annexes it could not find.
  assert.equal(missingAnnexesConfirmation([auto]).confirmLabel, 'Exportar sin 1 anexo');
  const two = missingAnnexesConfirmation([auto, manual]);
  assert.equal(two.confirmLabel, 'Exportar sin 2 anexos');
  assert.match(two.message, /Ficha técnica — QA 600 W, Plano/);
});

// Seguimiento comercial de la propuesta: estado y nota con autoría, CAS, conflicto solo si cambia el contenido,
// guardas (borrada, en conflicto, lector, otra organización), copias pendientes y resumen de ventas.
await section('ProposalCommercial', async () => {
  const user = { id: 'qa', name: 'Ana', email: 'qa@example.invalid', role: 'EDITOR' as const, organizationId: 'org-qa' };
  const session = { serverUrl: 'https://commercial.invalid', currentUser: user, authToken: 'synthetic', autoSyncEnabled: false, lastSyncTimestamp: null };
  const base = {
    ...structuredClone(BENCHMARK_PROJECT), id: 'commercial-test', organizationId: user.organizationId, syncServerUrl: session.serverUrl,
    authorId: user.id, authorName: user.name, baseVersion: 4, version: 4, syncStatus: 'synced' as const,
  };
  const set = (status: 'approved' | 'rejected', note?: string) => store.getState().setProposalCommercialState(base.id, note === undefined ? { status } : { status, note }).success;
  assert.equal(commercialState(base).status, 'pending');
  assert.equal(commercialState(base).ownerId, user.id);
  assert.equal(isProposalCommercial({ status: 'constructor', note: '' }), false);
  assert.equal(isProposalCommercial({ status: 'approved', note: 'x'.repeat(4001) }), false);
  store.getState().setSyncSettings(session);
  store.setState({ projects: [base], projectDeletionQueue: [] });
  assert.equal(set('rejected', 'Presupuesto aplazado'), true);
  const rejected = store.getState().projects[0];
  assert.deepEqual([rejected.commercial?.note, rejected.baseVersion, rejected.syncStatus, rejected.commercial?.updatedById], ['Presupuesto aplazado', 4, 'pending', user.id]);
  assert.equal(set('approved'), true);
  assert.equal(store.getState().projects[0].commercial?.note, 'Presupuesto aplazado', 'Quick change preserves note');
  const current = store.getState().projects[0];
  assert.deepEqual(restoreProjectContent(current, base, session).commercial, current.commercial, 'Restoring technical content must preserve the current commercial decision and note');
  assert.equal(JSON.parse(JSON.stringify(serializeSimulationStore(store.getState()))).projects[0].commercial.status, 'approved');
  assert.ok(projectDifferences(base, rejected).some((diff) => diff.section === 'Seguimiento comercial'));
  const authoritative = { ...rejected, version: 5, baseVersion: 5, commercial: { ...rejected.commercial!, updatedAt: '2030-01-01', updatedByName: 'Verified actor' } };
  const reconcile = (remote: typeof authoritative) => reconcilePulledProjects([rejected], [remote], [], new Set(), session.serverUrl, user.organizationId)[0].syncStatus;
  assert.equal(reconcile(authoritative), 'synced', 'Server audit timestamp is not a content conflict');
  assert.equal(reconcile({ ...authoritative, commercial: { ...authoritative.commercial, note: 'Cambio remoto' } }), 'pending', 'Different commercial notes cannot be acknowledged silently');
  store.getState().duplicateProject(base.id);
  assert.equal(store.getState().projects.find((p) => p.id !== base.id)!.commercial?.status, 'pending', 'A copied sale is not another approved sale');
  assert.equal(commercialCopy({ commercial: { status: 'test', note: 'Prueba' } }).status, 'test');
  // Guardas: borrada, en conflicto, lector y otra organización no cambian el estado comercial.
  store.setState({ projects: [{ ...base, isDeleted: true }] });
  assert.equal(set('approved'), false);
  store.setState({ projects: [{ ...base, syncStatus: 'conflict' }] });
  assert.equal(set('approved'), false);
  store.setState({ projects: [base], syncSettings: { ...session, currentUser: { ...user, role: 'VIEWER' } } });
  assert.equal(set('approved'), false);
  store.setState({ syncSettings: { ...session, currentUser: { ...user, organizationId: 'foreign' } } });
  assert.equal(set('approved'), false);
  const report = salesPerformance([
    base,
    { ...base, id: 'a', commercial: { status: 'approved', note: '' } },
    { ...base, id: 'b', commercial: { status: 'rejected', note: '' } },
    { ...base, id: 'c', commercial: { status: 'test', note: '' } },
    { ...base, id: 'd', isDeleted: true, commercial: { status: 'approved', note: '' } },
  ], () => 1000);
  assert.deepEqual(report.counts, { pending: 1, approved: 1, rejected: 1, test: 1 });
  assert.equal(report.sellers[0].amountUSD, 1000);
  assert.equal(report.sellers[0].approved, 1);
});

// F2b: estado «incompleta» (ADR 0009). Lo que antes impedía crear una propuesta es un estado derivado: si faltan los mínimos
// para calcular, `proposalCompleteness` dice por qué (en español), los resultados no se muestran (nunca en cero) y no se
// puede exportar el PDF, compartir ni convertir a cotización. Una propuesta completa no cambia en nada.
await section('ProposalCompleteness', async () => {
  const base = (): ProjectSimulation => ({ ...structuredClone(BENCHMARK_PROJECT), id: 'complete-base' });
  const codes = (p: ProjectSimulation) => proposalCompleteness(p).reasons.map((r) => r.code);
  // 1. Completa: el caso de referencia (y cualquier propuesta con los mínimos) no cambia en nada.
  const complete = base();
  assert.deepEqual(proposalCompleteness(complete), { incomplete: false, reasons: [] });
  const results = proposalResults(complete);
  assert.equal(results.incomplete, false);
  assert.deepEqual(results.summary, calculateProjectFinancialSummary(complete), 'los resultados son los del motor, tal cual');
  assert.deepEqual(proposalActionBlock(complete), { blocked: false, reason: null });
  // 2. Cada mínimo que falta da su motivo.
  const without = (edit: (p: ProjectSimulation) => void) => { const p = base(); edit(p); return p; };
  assert.deepEqual(codes(without((p) => { p.monthlyConsumption = []; })), ['missing_consumption'], 'sin consumo (el motor asumiría 36.000 kWh/año)');
  assert.deepEqual(codes(without((p) => { p.monthlyConsumption = Array(12).fill(0); })), ['missing_consumption']);
  assert.deepEqual(codes(without((p) => { p.monthlyConsumption = [100, 200]; })), ['missing_consumption'], 'menos de doce meses');
  assert.deepEqual(codes(without((p) => { p.specs = { ...p.specs, ...editEquipmentGroup(p.specs, 'panel', { type: 'update', index: 0, patch: { powerW: 0 } }) }; })), ['missing_panel']);
  assert.deepEqual(codes(without((p) => { p.specs = { ...p.specs, ...editEquipmentGroup(p.specs, 'panel', { type: 'update', index: 0, patch: { count: 0 } }) }; })), ['missing_panel']);
  assert.deepEqual(codes(without((p) => { p.specs = { ...p.specs, inverters: [] }; })), ['missing_inverter']);
  assert.deepEqual(codes(without((p) => { p.rates = { ...p.rates, energyCostPerKWh: 0 }; })), ['missing_energy_price']);
  assert.deepEqual(codes(without((p) => { p.specs = { ...p.specs, ...editEquipmentGroup(p.specs, 'inverter', { type: 'update', index: 0, patch: { unitPriceUSD: undefined } }) }; })), ['missing_equipment_price']);
  assert.deepEqual(codes(without((p) => { p.specs = { ...p.specs, ...editEquipmentGroup(p.specs, 'battery', { type: 'update', index: 0, patch: { unitPriceUSD: 0 } }) }; })), ['missing_equipment_price'], 'una batería en uso sin precio');
  // Una batería apagada no está en uso: su precio no cuenta.
  assert.deepEqual(codes(without((p) => { p.specs = { ...p.specs, hasBattery: false, ...editEquipmentGroup(p.specs, 'battery', { type: 'update', index: 0, patch: { unitPriceUSD: 0 } }) }; })), []);
  // En precio directo ($/W) los costos unitarios no fijan el precio: no se exigen.
  assert.deepEqual(codes(without((p) => { p.specs = { ...p.specs, pricingMode: 'direct_watt', pricePerWattUSD: 1.2, ...editEquipmentGroup(p.specs, 'inverter', { type: 'update', index: 0, patch: { unitPriceUSD: undefined } }) }; })), []);
  // Con la fila de la tarifa (factura por bloques) el precio escalar no es el único dato de energía.
  assert.deepEqual(codes(without((p) => { p.rates = { ...p.rates, energyCostPerKWh: 0, billingTariff: referenceBillingTariff(DEFAULT_RD_TARIFF_MATRIX, p.rates.distributor!, p.rates.tariffCode!) }; })), []);
  // Varios motivos a la vez, cada uno con su texto en español y la ruta del registro donde se corrige.
  const many = proposalCompleteness(without((p) => { p.monthlyConsumption = []; p.specs = { ...p.specs, inverters: [] }; p.rates = { ...p.rates, energyCostPerKWh: 0 }; }));
  assert.equal(many.incomplete, true);
  assert.deepEqual(many.reasons.map((r) => r.code), ['missing_consumption', 'missing_inverter', 'missing_energy_price']);
  for (const reason of many.reasons) {
    assert.match(reason.message, /^[A-ZÁÉÍÓÚÑ¿]/, 'mensaje en español, con mayúscula');
    assert.ok(reason.path, 'cada motivo dice dónde se corrige');
  }
  const unpricedInverter = proposalCompleteness(without((p) => { p.specs = { ...p.specs, ...editEquipmentGroup(p.specs, 'inverter', { type: 'update', index: 0, patch: { unitPriceUSD: undefined } }) }; }));
  assert.match(unpricedInverter.reasons[0].message, /Inversor Lux Power/, 'el motivo nombra el equipo sin precio');
  // 3. Incompleta ⇒ sin métricas (nunca ceros) y acciones bloqueadas con su motivo.
  const incomplete = without((p) => { p.specs = { ...p.specs, ...editEquipmentGroup(p.specs, 'panel', { type: 'update', index: 0, patch: { unitPriceUSD: undefined } }) }; });
  const pending = proposalResults(incomplete);
  assert.equal(pending.incomplete, true);
  assert.equal(pending.summary, null, 'los resultados se muestran vacíos, no en cero');
  assert.ok(pending.reasons.length > 0);
  const block = proposalActionBlock(incomplete);
  assert.equal(block.blocked, true);
  assert.match(block.reason!, /Completa la propuesta/);
  // 4. Las acciones lo respetan también fuera de los botones: convertir a cotización y compartir.
  store.setState({
    projects: [incomplete, { ...complete, id: 'complete-ok' }], activeProjectId: incomplete.id, activeView: 'project-hub', workspaceScope: 'local',
    undoHistory: EMPTY_UNDO_HISTORY, isShareModalOpen: false, saveFeedbackMessage: null,
    syncSettings: { ...store.getState().syncSettings, currentUser: null, authToken: null, autoSyncEnabled: false },
  });
  const converted = createQuotationFromProposal(incomplete.id, ALL_CONVERSION_BLOCKS);
  assert.equal(converted.ok, false);
  assert.match((converted as { error: string }).error, /incompleta/i);
  store.getState().openShareModal();
  assert.equal(store.getState().isShareModalOpen, false, 'una propuesta incompleta no se comparte');
  assert.match(store.getState().saveFeedbackMessage ?? '', /incompleta/i);
  store.setState({ activeProjectId: 'complete-ok', saveFeedbackMessage: null });
  store.getState().openShareModal();
  assert.equal(store.getState().isShareModalOpen, true, 'una completa se comparte como siempre');
  // ── Revisión de F2b ─────────────────────────────────────────────────────────────────────────
  // 5. Un 0 tecleado a mano es un precio dado (equipo que aporta el cliente, cortesía): no es «sin precio» (hallazgo 3). Un 0
  // sin procedencia manual (lo heredado, lo que dejó un catálogo sin precio) sigue faltando.
  const manualZero = without((p) => { p.specs = { ...p.specs, ...editEquipmentGroup(p.specs, 'battery', { type: 'update', index: 0, patch: { unitPriceUSD: 0, priceSource: 'manual' } }) }; });
  assert.deepEqual(codes(manualZero), [], 'precio 0 escrito a mano: precio dado');
  assert.deepEqual(codes(without((p) => { p.specs = { ...p.specs, ...editEquipmentGroup(p.specs, 'battery', { type: 'update', index: 0, patch: { unitPriceUSD: 0, priceSource: 'supplier' } }) }; })), ['missing_equipment_price'], 'una oferta a 0 no es un precio');
  assert.deepEqual(codes(without((p) => { p.specs = { ...p.specs, ...editEquipmentGroup(p.specs, 'battery', { type: 'update', index: 0, patch: { unitPriceUSD: undefined, priceSource: 'manual' } }) }; })), ['missing_equipment_price'], 'manual sin cifra sigue faltando');
  // 6. Las decisiones de mostrar son funciones puras y las usa la interfaz (hallazgo 8).
  const computed = calculateProjectFinancialSummary(complete);
  assert.equal(proposalResults(complete, 'legacy', computed).summary, computed, 'con el resumen ya calculado, ese mismo objeto');
  assert.equal(proposalResults(incomplete, 'legacy', computed).summary, null, 'incompleta: ninguno, aunque el motor haya calculado');
  assert.equal(shownMetric(proposalCompleteness(complete), '12,5 kWp'), '12,5 kWp');
  assert.equal(shownMetric(proposalCompleteness(incomplete), '12,5 kWp'), PENDING_VALUE);
  assert.equal(PENDING_VALUE, '—');
  // Totales de ventas: una incompleta no suma su contrato de relleno (hallazgo 6).
  assert.equal(contractPriceForTotals(complete), computed.contractPriceUSD);
  assert.equal(contractPriceForTotals(incomplete), 0);
  // ── Segunda revisión de F2b ─────────────────────────────────────────────────────────────────
  // 7. El precio directo lo decide la misma regla que el motor (`isDirectWattPricing`): una propuesta Simple sin `pricingMode`
  // (un .json importado, una pasada a «Catálogo» antes de bc40d92, un borrador de IA antes de e63e173) la cotiza el motor
  // por $/W y su contrato no depende del precio de los equipos, así que no es incompleta por ellos.
  const simpleNoMode = (patch: Record<string, unknown>, kind: 'panel' | 'inverter' = 'panel') => without((p) => {
    const { pricingMode: _mode, ...rest } = p.specs;
    p.specs = { ...rest, isDetailed: false, ...editEquipmentGroup(rest, kind, { type: 'update', index: 0, patch }) };
  });
  for (const [label, project] of [
    ['grupos simple sin pricingMode, panel a 0', simpleNoMode({ unitPriceUSD: 0 })],
    ['grupos simple sin pricingMode, precio undefined', simpleNoMode({ unitPriceUSD: undefined })],
    ['grupos simple sin pricingMode, inversor a 0', simpleNoMode({ unitPriceUSD: 0 }, 'inverter')],
  ] as const) {
    assert.equal(isDirectWattPricing(project.specs), true, `${label}: el motor la cotiza por $/W`);
    assert.deepEqual(codes(project), [], `${label}: completa (el contrato no depende del precio de los equipos)`);
  }
  // El espejo 2.6 (sin listas de grupos) en Simple sin pricingMode, con el panel a 0: igual.
  const mirrorSpecs = { ...BENCHMARK_LEGACY_SPECS, isDetailed: false, panelUnitPriceUSD: 0 } as ProjectSimulation['specs'];
  for (const [label, specs] of [['espejo tal cual', mirrorSpecs], ['espejo migrado (hidratación)', migrateLegacySpecs(mirrorSpecs)]] as const) {
    const mirror = without((p) => { p.specs = specs as ProjectSimulation['specs']; });
    assert.equal(isDirectWattPricing(mirror.specs), true, label);
    assert.deepEqual(codes(mirror), [], `${label}: simple sin pricingMode con el panel a 0, completa`);
  }
  // Las otras combinaciones siguen la regla del motor.
  assert.equal(isDirectWattPricing({ ...complete.specs, isDetailed: false, pricingMode: 'cost_matrix' }), false, 'Simple con matriz explícita: matriz');
  assert.equal(isDirectWattPricing({ ...complete.specs, isDetailed: true, pricingMode: undefined }), false, 'Detallado sin modo: matriz');
  assert.equal(isDirectWattPricing({ ...complete.specs, isDetailed: true, pricingMode: 'direct_watt' }), true);
  // 8. Un 0 sin procedencia (lo escrito a mano antes de 2.9.0, d73c119) dice cómo confirmarlo: teclear el mismo 0 en el campo no
  // lo cambia, hay que borrarlo y escribirlo de nuevo.
  const legacyZero = proposalCompleteness(without((p) => { p.specs = { ...p.specs, ...editEquipmentGroup(p.specs, 'inverter', { type: 'update', index: 0, patch: { unitPriceUSD: 0, priceSource: undefined } }) }; }));
  assert.deepEqual(legacyZero.reasons.map((r) => r.code), ['missing_equipment_price']);
  assert.match(legacyZero.reasons[0].message, /Inversor Lux Power.*en 0 sin confirmar/, 'el motivo dice que el 0 está sin confirmar');
  assert.match(legacyZero.reasons[0].message, /borra el campo y escribe 0/, 'y cómo confirmarlo');
  assert.doesNotMatch(legacyZero.reasons[0].message, /Falta el precio/, 'no dice que falta: el campo ya muestra 0');
  assert.equal(legacyZero.reasons[0].path, 'specs.inverters[0].unitPriceUSD');
  // Sin precio y con un 0 sin confirmar a la vez: los dos textos, cada equipo en el suyo.
  const both = proposalCompleteness(without((p) => {
    p.specs = { ...p.specs, ...editEquipmentGroup(p.specs, 'panel', { type: 'update', index: 0, patch: { unitPriceUSD: undefined } }) };
    p.specs = { ...p.specs, ...editEquipmentGroup(p.specs, 'inverter', { type: 'update', index: 0, patch: { unitPriceUSD: 0, priceSource: undefined } }) };
  }));
  assert.equal(both.reasons.length, 1, 'un solo motivo de precio');
  assert.match(both.reasons[0].message, /^Falta el precio de Módulos CANADIAN[^:]*: .*El costo de Inversor Lux Power.* está en 0 sin confirmar/);
  // 9. Una propuesta con la decisión comercial tomada (aprobada o rechazada) suma el contrato del motor, aunque hoy salga
  // incompleta: es lo que se vendió, y los importes históricos (monto aprobado del cliente, panel de ventas) no cambian.
  const soldIncomplete = { ...structuredClone(incomplete), commercial: { status: 'approved' as const, note: '' } };
  assert.equal(proposalCompleteness(soldIncomplete).incomplete, true, 'sigue incompleta (el bloqueo de exportar se queda)');
  assert.equal(contractPriceForTotals(soldIncomplete), calculateProjectFinancialSummary(soldIncomplete).contractPriceUSD, 'aprobada: el contrato del motor');
  assert.ok(contractPriceForTotals(soldIncomplete) > 0);
  const rejectedIncomplete = { ...structuredClone(incomplete), commercial: { status: 'rejected' as const, note: '' } };
  assert.equal(contractPriceForTotals(rejectedIncomplete), calculateProjectFinancialSummary(rejectedIncomplete).contractPriceUSD, 'rechazada: el contrato del motor');
  assert.equal(contractPriceForTotals({ ...structuredClone(incomplete), commercial: { status: 'pending' as const, note: '' } }), 0, 'pendiente e incompleta: 0');
  assert.equal(salesPerformance([soldIncomplete], (p) => contractPriceForTotals(p)).sellers[0].amountUSD, calculateProjectFinancialSummary(soldIncomplete).contractPriceUSD, 'el panel de ventas suma lo vendido');
  // Documento (vista del PDF y visor de la cotización, hallazgo 2): incompleta ⇒ solo las páginas sin cifras, más el motivo.
  const visibility = Object.fromEntries(DEFAULT_PDF_SECTION_ORDER.map((id) => [id, true])) as Record<(typeof DEFAULT_PDF_SECTION_ORDER)[number], boolean>;
  assert.deepEqual(proposalDocumentSections(DEFAULT_PDF_SECTION_ORDER, visibility, false), { sections: DEFAULT_PDF_SECTION_ORDER, pending: false }, 'completa: el documento de siempre');
  const pendingDoc = proposalDocumentSections(DEFAULT_PDF_SECTION_ORDER, visibility, true);
  assert.equal(pendingDoc.pending, true);
  assert.deepEqual(pendingDoc.sections, ['tableOfContents', 'aboutUs', 'benefits', 'techIntro'], 'sin portada, resumen, descripción, energía, cotización, retorno, flujo ni costos');
  assert.deepEqual(proposalDocumentSections(DEFAULT_PDF_SECTION_ORDER, { ...visibility, aboutUs: false }, true).sections, ['tableOfContents', 'benefits', 'techIntro'], 'respeta las ocultas');
  // Índice y numeración de una incompleta (QA de F2b): cuentan solo las páginas que se dibujan, sin huecos.
  const pendingLayout = proposalDocumentLayout(DEFAULT_PDF_SECTION_ORDER, visibility, true);
  assert.deepEqual(pendingLayout.sections, pendingDoc.sections);
  assert.equal(pendingLayout.footerTotalPages, pendingDoc.sections.length, '«Página N de 4», no «de 11»');
  assert.deepEqual(pendingDoc.sections.map((id) => pendingLayout.pageNumbers[id]), [1, 2, 3, 4], 'numeradas sin huecos');
  assert.ok(pendingLayout.tocItems.every((item) => item.sectionId && pendingDoc.sections.includes(item.sectionId)), 'el índice no apunta a páginas ocultas');
  assert.ok(pendingLayout.tocItems.every((item, i) => item.targetPage <= pendingLayout.footerTotalPages && item.number === String(i + 1)));
  const extras = [{ id: 'x', title: 'Anexo', pageCount: 2 }];
  assert.equal(proposalDocumentLayout(DEFAULT_PDF_SECTION_ORDER, visibility, true, extras as never).footerTotalPages, 6, 'los anexos siguen detrás');
  // Completa: la numeración de siempre.
  const { sections: _s, pending: _p, ...completeLayout } = proposalDocumentLayout(DEFAULT_PDF_SECTION_ORDER, visibility, false, extras as never);
  assert.deepEqual(completeLayout, buildPdfLayout(DEFAULT_PDF_SECTION_ORDER, visibility, extras as never));
  // La interfaz decide con esas funciones (no con condicionales propios que ninguna prueba ve).
  const uses: Record<string, string[]> = {
    'src/components/simulator/SimulatorView.tsx': ['proposalResults('],
    'src/components/simulator/tabs/EnergyAnalysisTab.tsx': ['shownMetric('],
    'src/components/hub/ProjectHubView.tsx': ['proposalResults(', 'shownMetric('],
    'src/components/pdf/PDFProposalView.tsx': ['proposalResults(', 'proposalDocumentLayout('],
    'src/components/quotations/editor/ProposalViewer.tsx': ['proposalResults('],
    'src/components/quotations/editor/ProposalViewerDocument.tsx': ['proposalDocumentSections('],
    // F1 (Dock A): el dock ya no muestra «Total de venta» ni las franjas de costo/venta y de batería (las muestra el visor); el
    // modo Directo pasa la completitud a su franja.
    'src/components/simulator/sidebar/PricingParamsSection.tsx': ['proposalCompleteness(', 'completeness={completeness}'],
    'src/components/simulator/params/sections/pricing/DirectPrice.tsx': ['shownMetric('],
    // El aviso de equipos sin costo no cuenta la batería oculta de una propuesta sin baterías (QA de F2b).
    'src/components/simulator/tabs/QuotationEquipmentsTab.tsx': ['project.specs.hasBattery ? project.specs.batteries || [] : [])'],
    'src/components/clients/ClientDetailPanel.tsx': ['contractPriceForTotals('],
    'src/features/proposals/ProposalSalesSummary.tsx': ['contractPriceForTotals('],
  };
  for (const [file, needles] of Object.entries(uses)) {
    const source = readFileSync(file, 'utf8');
    for (const needle of needles) assert.ok(source.includes(needle), `${file} decide qué mostrar con ${needle.slice(0, -1)} (ADR 0009)`);
  }
});

await section('ProposalDates', async () => {
  /**
   * Las propuestas muestran por separado cuándo se crearon y cuándo se actualizaron por última vez.
   * Editar una propuesta solo mueve `updatedAt`: `createdAt` es de quien la creó (o del servidor, tras sincronizar).
   */
  // Mediodía UTC: el día local es el mismo en cualquier zona razonable.
  const CREATED = '2026-10-12T16:00:00.000Z';
  const UPDATED = '2026-11-02T16:00:00.000Z';
  const dates = (createdAt: unknown, updatedAt: unknown) => ({ createdAt, updatedAt }) as never;
  // --- Helper puro ---
  {
    const stamps = projectDateStamps(dates(CREATED, UPDATED));
    assert.deepEqual(stamps.map((s) => s.kind), ['created', 'updated']);
    assert.deepEqual(stamps.map((s) => s.iso), [CREATED, UPDATED]);
    assert.equal(stamps[0].text, '12/10/2026');
    assert.equal(stamps[1].text, '2/11/2026');
    assert.equal(projectDateSummary(dates(CREATED, UPDATED)), 'Creada 12/10/2026 · Actualizada 2/11/2026');
    assert.equal(projectDateSummary(dates(CREATED, UPDATED), 'short'), 'Creada 12/10/2026 · Act. 2/11/2026');
  }
  // --- Respaldo: solo se muestra la fecha que existe y es válida; nunca "Invalid Date" ---
  {
    for (const missing of [undefined, null, '', '   ', 'no-es-fecha']) {
      const onlyUpdated = projectDateStamps(dates(missing, UPDATED));
      assert.deepEqual(onlyUpdated.map((s) => s.kind), ['updated'], `sin createdAt (${String(missing)})`);
      assert.equal(projectDateSummary(dates(missing, UPDATED)), 'Actualizada 2/11/2026');
      const onlyCreated = projectDateStamps(dates(CREATED, missing));
      assert.deepEqual(onlyCreated.map((s) => s.kind), ['created'], `sin updatedAt (${String(missing)})`);
      assert.equal(projectDateSummary(dates(CREATED, missing), 'short'), 'Creada 12/10/2026');
    }
    assert.deepEqual(projectDateStamps(dates(undefined, 'basura')), []);
    assert.equal(projectDateStamps(dates(' 2026-03-14 ', undefined))[0].text, new Date(2026, 2, 14).toLocaleDateString('es-DO'), 'un día sin hora es ese día en cualquier zona');
    assert.ok(Date.parse(projectDateStamps(dates('2999-01-01T00:00:00Z', undefined))[0].iso) <= Date.now(), 'una creación futura se topa en ahora, como en la API');
    for (const value of ['2026-10-12 10:00', '2026-10-12T10:00:00', '1999-12-31']) assert.deepEqual(projectDateStamps(dates(value, CREATED)).map((s) => s.kind), ['updated'], `la API no aceptaría ${value}`);
    assert.deepEqual(projectDateStamps(dates('2026-1-5', CREATED)).map((s) => s.kind), ['updated'], 'solo fechas AAAA-MM-DD, como exige la API');
    assert.deepEqual(projectDateStamps(dates(' 2026-02-30', CREATED)).map((s) => s.kind), ['updated'], 'el espacio inicial no salta la validación del calendario');
    assert.equal(projectDateStamps(dates('2026-10-12', undefined))[0].text, new Date(2026, 9, 12).toLocaleDateString('es-DO'), 'una fecha sin hora es ese día local, no medianoche UTC');
    assert.deepEqual(projectDateStamps(dates('2026-02-30T00:00:00Z', CREATED)).map((s) => s.kind), ['updated'], 'una fecha imposible en el calendario no se muestra');
    assert.equal(projectDateSummary(dates(undefined, 'basura')), 'Sin fecha');
    for (const text of [projectDateSummary(dates('x', 'y')), projectDateSummary(dates(CREATED, 'Invalid Date'))]) assert.ok(!/Invalid/i.test(text), text);
  }
  // --- Componente: etiquetas separadas y <time dateTime> con el valor original ---
  {
    const html = renderToStaticMarkup(React.createElement(ProposalDates, { project: dates(CREATED, UPDATED), layout: 'inline' }));
    assert.match(html, /Creada <time[^>]*dateTime="2026-10-12T16:00:00.000Z"[^>]*>12\/10\/2026<\/time>/);
    assert.match(html, /Actualizada <time[^>]*dateTime="2026-11-02T16:00:00.000Z"[^>]*>2\/11\/2026<\/time>/);
    const short = renderToStaticMarkup(React.createElement(ProposalDates, { project: dates(CREATED, UPDATED), layout: 'stacked', labels: 'short' }));
    assert.match(short, /Act\. <time/);
    const partial = renderToStaticMarkup(React.createElement(ProposalDates, { project: dates(undefined, UPDATED), layout: 'inline' }));
    assert.ok(!/Creada/.test(partial) && /Actualizada/.test(partial), partial);
    assert.ok(!/Invalid/.test(partial));
    const none = renderToStaticMarkup(React.createElement(ProposalDates, { project: dates('x', 'y'), layout: 'inline' }));
    assert.match(none, /Sin fecha/);
  }
  // --- Store: editar no cambia createdAt, solo updatedAt ---
  {
    const get = () => useSimulationStore.getState();
    get().createNewProject({ name: 'Cliente Fechas', company: 'Fechas SRL', province: 'Santiago', distributor: 'EDENORTE' });
    const id = get().projects.find((p) => p.client.name === 'Cliente Fechas')!.id;
    const OLD = '2026-01-05T15:00:00.000Z';
    useSimulationStore.setState((s) => ({ projects: s.projects.map((p) => (p.id === id ? { ...p, createdAt: OLD, updatedAt: OLD } : p)) }));
    get().setActiveProject(id);
    const read = () => get().projects.find((p) => p.id === id)!;
    const expectEdited = (label: string, previousUpdatedAt: string) => {
      assert.equal(read().createdAt, OLD, `${label}: createdAt intacto`);
      assert.ok(Date.parse(read().updatedAt) >= Date.parse(previousUpdatedAt) && Date.parse(read().updatedAt) > Date.parse(OLD), `${label}: updatedAt avanza`);
      return read().updatedAt;
    };
    let last = OLD;
    get().updateClient({ company: 'Fechas SRL editada' });
    last = expectEdited('updateClient', last);
    get().updateRates({ isZeroExport: !read().rates.isZeroExport });
    last = expectEdited('updateRates', last);
    get().updateAllMonthlyConsumption(900);
    last = expectEdited('updateAllMonthlyConsumption', last);
    get().setProjectStatus(id, 'Final');
    assert.equal(read().createdAt, OLD, 'setProjectStatus: createdAt intacto');
    get().moveToTrash(id);
    assert.equal(read().createdAt, OLD, 'moveToTrash: createdAt intacto');
    get().restoreProject(id);
    assert.equal(read().createdAt, OLD, 'restoreProject: createdAt intacto');
    const before = read();
    get().updateClient({ company: 'Otra edición' });
    useSimulationStore.setState({ projects: get().projects.map((p) => (p.id === id ? restoreProjectContent(p, before, get().syncSettings) : p)) });
    assert.equal(read().createdAt, OLD, 'restoreProjectContent: createdAt intacto');
    assert.ok(Date.parse(read().updatedAt) >= Date.parse(last));
  }
});

await section('ProposalDatasheets', async () => {
  const p = { ...structuredClone(BENCHMARK_PROJECT), specs: { ...BENCHMARK_LEGACY_SPECS } };
  p.specs.panels = [{ id: 'a', brandModel: 'QA A', powerW: 600, count: 10 }, { id: 'b', brandModel: 'QA B', powerW: 620, count: 5 }];
  p.specs.inverters = [{ id: 'c', brandModel: 'QA I', powerKW: 8, count: 0 }];
  p.specs.hasBattery = false;
  p.specs.batteryBrandModel = 'QA Battery';
  const item = (id: string, name: string, asset: string, type: SolarEquipmentItem['type'] = 'panel'): SolarEquipmentItem => ({ id, displayName: name, type, brand: 'QA', modelSeries: 'QA', datasheetAssetId: asset, datasheetName: 'QA.pdf', createdAt: '2026-10-14', updatedAt: '2026-10-14' });
  const catalog = [item('a', 'QA A', 'shared'), item('b', 'QA B', 'shared'), item('c', 'QA I', 'unused', 'inverter'), item('d', 'QA Battery', 'battery', 'battery')];
  assert.deepEqual(proposalDatasheets(p, catalog).map(s => s.key), ['shared']);
  p.specs.hasBattery = true; p.specs.batteryCount = 1;
  assert.deepEqual(proposalDatasheets(p, catalog).map(s => s.key), ['shared', 'battery']);
  assert.equal(proposalDatasheets(p, [...catalog, item('duplicate', 'QA Battery', 'wrong', 'battery')]).length, 1, 'Ambiguous catalog model is never guessed');
  catalog[0].datasheetName = 'photo.png'; catalog[1].datasheetName = 'photo.png';
  assert.deepEqual(proposalDatasheets(p, catalog).map(s => s.key), ['battery'], 'Images are not PDF annexes');
  catalog[0].datasheetName = 'QA.pdf'; catalog[1].datasheetName = 'QA.pdf';
  // Catalog identity: a renamed group still finds its datasheet; AI groups carry the catalog id as group id.
  p.specs.panels = [{ id: 'g1', catalogItemId: 'a', brandModel: 'Nombre editado a mano', powerW: 600, count: 10 }];
  p.specs.inverters = [{ id: 'c', brandModel: 'Inversor renombrado', powerKW: 8, count: 1 }];
  assert.deepEqual(proposalDatasheets(p, catalog).map(s => [s.key, s.item.id]), [['shared', 'a'], ['unused', 'c'], ['battery', 'd']]);
  // Friendly names: never the deduplicated server name (e.g. 5f3b762bf4e99b1.pdf).
  assert.equal(datasheetFileName('Módulos JA Solar JAM66D45-630/LB (630W)'), 'Ficha técnica - Módulos JA Solar JAM66D45-630-LB (630W).pdf');
  assert.equal(datasheetFileName('  Inversor: 8K?  '), 'Ficha técnica - Inversor 8K.pdf');
  assert.equal(datasheetFileName(''), 'Ficha técnica.pdf');
  assert.equal(datasheetFileName('QA 600', 'image/png'), 'Ficha técnica - QA 600.png');
  assert.equal(datasheetDisplayName({ displayName: 'QA 600', datasheetName: '5f3b762bf4e99b1.pdf' }), 'Ficha técnica - QA 600.pdf');
  assert.equal(datasheetDisplayName({ displayName: 'QA 600', datasheetName: 'scan.JPG' }), 'Ficha técnica - QA 600.jpg');
  assert.equal(datasheetDisplayName({ displayName: 'QA 600' }), 'Ficha técnica - QA 600.pdf');
});

// F2b: fábrica única de propuesta nueva (ADR 0009). Las tres vías de creación («Nueva simulación», asistente de propuestas y
// `create_proposal` del asistente flotante y de los agentes) nacen de `createNewProposal` con los valores que decidió el dueño:
// sin datos, 1.000 kWh/mes marcados como estimados; factor 1,40 (el «Margen bruto objetivo» de Ajustes, cuyo valor de
// fábrica pasa a 40 %); mano de obra 170 USD/kWp; la tarifa de referencia de la distribuidora a ese consumo; y nada del
// caso de referencia (ni coordenadas, ni datos del cliente, ni baterías).
await section('ProposalFactory', async () => {
  const store = useSimulationStore;
  const s = () => store.getState();
  const catalog = structuredClone(DEFAULT_EQUIPMENT_CATALOG);
  const panel = catalog.find((e) => e.type === 'panel')!;
  const inverter = catalog.find((e) => e.type === 'inverter')!;
  panel.supplierPrices = [{ id: 'sp-p', supplierName: 'QA', priceUSD: 95, stockStatus: 'in_stock', updatedAt: '2026-10-01T00:00:00.000Z' }];
  inverter.supplierPrices = [{ id: 'sp-i', supplierName: 'QA', priceUSD: 1400, stockStatus: 'in_stock', updatedAt: '2026-10-01T00:00:00.000Z' }];
  const original = { ...structuredClone(BENCHMARK_PROJECT), id: 'factory-original', syncStatus: 'local_only' as const };
  const reset = (defaults = DEFAULT_SIMULATION_SETTINGS, equipment = catalog) => store.setState({
    appAssistantEnabled: true, workspaceScope: 'local', projects: [structuredClone(original)], activeProjectId: original.id, activeView: 'dashboard',
    equipmentCatalog: structuredClone(equipment), deletedEquipmentIds: [], equipmentConflicts: {}, sessionGeneration: 0, defaultSimulationSettings: defaults,
    agentPolicy: DEFAULT_AGENT_POLICY, agentActivity: [], pendingAgentActions: [],
    syncSettings: { ...store.getState().syncSettings, currentUser: null, authToken: null, autoSyncEnabled: false },
  });
  const flat = (value: number) => Array(12).fill(value) as number[];
  const reference = (distributor: string, tariffCode: string, monthly: number) =>
    getReferenceEnergyRateUSD(DEFAULT_RD_TARIFF_MATRIX, distributor, tariffCode, monthly, 60);
  // 1. Valores decididos, declarados en un solo sitio.
  assert.equal(NEW_PROPOSAL_DEFAULTS.monthlyConsumptionKWh, 1000);
  assert.equal(NEW_PROPOSAL_DEFAULTS.laborUSDPerKWp, 170);
  assert.equal(DEFAULT_TARGET_MARGIN_PCT, 40, 'el valor de fábrica del margen objetivo equivale al factor 1,40');
  assert.equal(DEFAULT_SIMULATION_SETTINGS.defaultTargetMarginPct, 40);
  // El campo de Ajustes se puede vaciar mientras se edita (QA de F2b: volvía a 40 al instante). Mientras se teclea solo se escribe
  // un número válido; al salir, vacío ⇒ el de fábrica. 0 es un margen válido (antes `|| 40` lo convertía en 40).
  assert.equal(targetMarginDraftValue(''), null, 'vacío: no se escribe nada mientras se edita');
  assert.equal(targetMarginDraftValue('  '), null);
  assert.equal(targetMarginDraftValue('3'), 3);
  assert.equal(targetMarginDraftValue('30'), 30);
  assert.equal(targetMarginDraftValue('0'), 0, '0 % es un margen');
  assert.equal(targetMarginDraftValue('150'), 100, 'limitado a 0–100');
  assert.equal(targetMarginDraftValue('-5'), 0);
  assert.equal(targetMarginDraftValue('abc'), null);
  assert.equal(targetMarginOnBlur(''), DEFAULT_TARGET_MARGIN_PCT, 'al salir vacío: el de fábrica');
  assert.equal(targetMarginOnBlur('30'), 30);
  assert.ok(readFileSync('src/components/settings/sections/SimulationPreferencesSection.tsx', 'utf8').includes('targetMarginOnBlur('), 'Ajustes usa el borrador');
  // 2. La fábrica pura: sin datos nace con el consumo estimado, marcado como tal, y sin nada del caso de referencia.
  const pure = createNewProposal({
    source: 'menu', defaults: DEFAULT_SIMULATION_SETTINGS, tariffMatrix: DEFAULT_RD_TARIFF_MATRIX, catalog,
    identity: { id: 'p-new', now: '2026-11-28T12:00:00.000Z', sequence: { projectId: 'SP-2026-001', quoteNumber: 'C-0001' } },
  });
  assert.equal(pure.id, 'p-new');
  assert.equal(pure.createdAt, '2026-11-28T12:00:00.000Z');
  assert.deepEqual(pure.monthlyConsumption, flat(1000));
  assert.deepEqual(pure.consumptionEstimate, { kind: 'factory_default', monthlyKWh: 1000 }, 'la marca de estimado vive en la propuesta');
  assert.equal(pure.specs.saleMarginMultiplier, 1.4);
  assert.equal(pure.specs.installationUnitPriceUSD, 170);
  assert.equal(pure.client.coordinates, undefined);
  assert.equal(pure.client.name, 'Nuevo Proyecto Solar');
  for (const field of ['company', 'address', 'contactPhone', 'contactEmail', 'contactPerson'] as const) assert.equal(pure.client[field], '', `sin ${field} del ejemplo`);
  for (const field of ['nic', 'nis', 'rnc', 'contractNumber', 'meterNumber', 'circuit'] as const) assert.equal(pure.client[field], undefined, `sin ${field} del ejemplo`);
  assert.equal(pure.specs.hasBattery, false);
  assert.deepEqual(readEquipment(pure.specs).batteries, [], 'sin batería en uso');
  // La batería de Ajustes (no la del caso de referencia) queda en su grupo, oculta y sin precio: encenderla no inventa uno. Sin
  // precio en el catálogo sigue siendo la de Ajustes (su DOD y eficiencia deciden la cantidad); el nombre es la capacidad por unidad.
  assert.deepEqual(pure.specs.batteries?.map((g) => [g.brandModel, g.capacityKWh, g.dodPct, g.unitPriceUSD, g.catalogItemId]), [['Batería 16.08 kWh', 16.08, 90, undefined, undefined]], 'sin baterías heredadas');
  // Sin catálogo, el modelo de los ajustes, con su nombre por unidad.
  const noCatalog = createNewProposal({ source: 'menu', defaults: DEFAULT_SIMULATION_SETTINGS, tariffMatrix: DEFAULT_RD_TARIFF_MATRIX, catalog: [],
    identity: { id: 'p-nocat', now: '2026-11-28T12:00:00.000Z', sequence: { projectId: 'SP-2026-009', quoteNumber: 'C-0009' } } });
  assert.deepEqual(noCatalog.specs.batteries?.map((g) => [g.brandModel, g.capacityKWh, g.catalogItemId]), [['Batería 16.08 kWh', 16.08, undefined]]);
  assert.deepEqual(noCatalog.specs.panels?.map((g) => [g.brandModel, g.powerW, g.catalogItemId]), [[DEFAULT_SIMULATION_SETTINGS.defaultPanelModel, 620, undefined]]);
  assert.equal(resolveProjectEquipment([], 'panel', noCatalog.specs.panels![0].brandModel, 620), undefined, 'sin catálogo el dock no muestra ofertas de otro modelo');
  assert.equal(pure.specs.sizingBasis, 'peak_month', 'las propuestas nuevas se dimensionan con el mes pico');
  assert.equal(pure.rates.energyRateSource, 'reference');
  assert.equal(pure.rates.energyCostPerKWh, reference('EDEESTE', 'BTS2', 1000), 'tarifa de referencia de la distribuidora a 1.000 kWh/mes');
  assert.ok(pure.rates.billingTariff, 'con la fila de la tarifa (factura por bloques)');
  assert.equal(pure.rates.netMeteringRegime, 'sie007_2026');
  assert.equal(pure.financials.customCostUSD, undefined);
  assert.equal(pure.financials.customITBISSavedUSD, undefined);
  // Equipos: el panel de los ajustes no está en el catálogo, así que se elige el que tiene oferta; el inversor de los ajustes sí está.
  const { panels, inverters } = readEquipment(pure.specs);
  assert.equal(panels.length, 1);
  assert.equal(panels[0].catalogItemId, panel.id);
  assert.equal(panels[0].unitPriceUSD, 95);
  assert.equal(panels[0].priceSource, 'supplier');
  assert.equal(inverters[0].catalogItemId, inverter.id);
  assert.equal(inverters[0].unitPriceUSD, 1400);
  // Dimensionado: paneles con la base «mes pico» (12 × 1000) e inversor por relación DC/AC 1,20.
  const dcKWp = panels[0].count * panels[0].powerW / 1000;
  assert.equal(inverters[0].count, recommendInverterCount({ dcKWp, unitPowerKW: inverters[0].powerKW }).count);
  assert.equal(SIZING_ASSUMPTIONS.targetDcAcRatio, 1.2);
  assert.deepEqual(proposalCompleteness(pure), { incomplete: false, reasons: [] }, 'con precios en el catálogo nace completa');
  // 3. Sin precio en el catálogo: nunca se inventa; la propuesta nace incompleta, con el motivo.
  const unpriced = createNewProposal({
    source: 'menu', defaults: DEFAULT_SIMULATION_SETTINGS, tariffMatrix: DEFAULT_RD_TARIFF_MATRIX, catalog: DEFAULT_EQUIPMENT_CATALOG,
    identity: { id: 'p-unpriced', now: '2026-11-28T12:00:00.000Z', sequence: { projectId: 'SP-2026-002', quoteNumber: 'C-0002' } },
  });
  assert.ok(readEquipment(unpriced.specs).panels.every((g) => g.unitPriceUSD === undefined));
  // Sin precio, el equipo es igualmente un modelo del catálogo (QA de F2b): el panel de los ajustes (620 W) no está, así que el de
  // la misma potencia; nombre, potencia, kWp y ofertas del dock son de ese equipo (antes: nombre de los ajustes a 620 W y chip y
  // ofertas de un 615 W emparejado por potencia).
  const bare = readEquipment({ ...unpriced.specs, hasBattery: true });
  const byId = (id: string) => DEFAULT_EQUIPMENT_CATALOG.find((e) => e.id === id)!;
  assert.deepEqual([bare.panels[0].catalogItemId, bare.panels[0].brandModel, bare.panels[0].powerW], ['eq-mod-cs-620', byId('eq-mod-cs-620').displayName, 620]);
  assert.deepEqual([bare.inverters[0].catalogItemId, bare.inverters[0].brandModel], ['eq-inv-luxpower-8k', byId('eq-inv-luxpower-8k').displayName], 'el inversor de los ajustes, por nombre');
  assert.equal(bare.batteries[0].unitPriceUSD, undefined, 'batería: sin precio inventado');
  for (const [kind, group, magnitude] of [['panel', bare.panels[0], bare.panels[0].powerW], ['inverter', bare.inverters[0], bare.inverters[0].powerKW]] as const) {
    assert.equal(group.unitPriceUSD, undefined, `${kind}: sin precio inventado`);
    // Lo que resuelve el dock (chip, «+ prov.», «Mejor proveedor») es el mismo equipo que se cotiza.
    assert.equal(resolveProjectEquipment(DEFAULT_EQUIPMENT_CATALOG, kind, group.brandModel, magnitude)?.id, group.catalogItemId, `${kind}: el dock resuelve el mismo modelo`);
  }
  const gap = proposalCompleteness(unpriced);
  assert.equal(gap.incomplete, true);
  assert.ok(gap.reasons.some((r) => r.code === 'missing_equipment_price'), JSON.stringify(gap));
  // La degradación configurada manda también con un modelo del catálogo, con precio o sin él (release 2.7.1, ADR 0003): el
  // grupo no lleva la del modelo, que en modo simple le ganaría.
  for (const equipment of [catalog, DEFAULT_EQUIPMENT_CATALOG]) {
    const degraded = createNewProposal({ source: 'menu', defaults: { ...DEFAULT_SIMULATION_SETTINGS, defaultAnnualDegradation: 0.7 }, tariffMatrix: DEFAULT_RD_TARIFF_MATRIX, catalog: equipment,
      identity: { id: 'p-deg', now: '2026-11-28T12:00:00.000Z', sequence: { projectId: 'SP-2026-010', quoteNumber: 'C-0010' } } });
    assert.ok(degraded.specs.panels![0].catalogItemId, 'es un modelo del catálogo');
    assert.equal(resolveAnnualDegradationPct(degraded.specs), 0.7, 'la degradación configurada');
  }
  assert.match(gap.reasons.find((r) => r.code === 'missing_equipment_price')!.message, /Falta el precio de Módulos CANADIAN SOLAR TOPHIKU6 CS6\.1-72TD \(620W\)/);
  // 4. Las tres vías dan los mismos valores por defecto.
  reset();
  s().createNewProject('Solo nombre');
  const manual = s().getActiveProject();
  const draft = normalizeProposalDraft({ clientName: 'Asistente de propuestas', province: 'Santiago', distributor: 'EDENORTE', tariffCode: 'BTS1', averageMonthlyKWh: 700,
    panels: [{ equipmentId: panel.id, quantity: 12 }], inverters: [{ equipmentId: inverter.id, quantity: 1 }], batteries: [], hasBattery: false,
    commercial: { priceBasis: 'purchase', markupPct: null, marginOnSalePct: null, installationUnitPriceUSD: null, installationTotalUSD: null, customItems: [], customDiscounts: [] } },
  catalog, { province: 'Santiago', annualSpecificYieldKWhPerKWp: 1500, tariffReference: buildAITariffContext(s().tariffMatrix) });
  // El borrador de IA se construye con buildProjectFromDraft (el pipeline de create_proposal; lo aplicaba el modal retirado en F6).
  const fromDraft = () => { const built = buildProjectFromDraft(s(), draft, true); if ('error' in built) throw new Error(built.error); return built.project; };
  const proposalAssistant = fromDraft();
  const created = await executeAgentTool({ name: 'create_proposal', args: { clientName: 'Flotante', distributor: 'EDENORTE', tariffCode: 'BTS1', averageMonthlyKWh: 700,
    panels: [{ catalogItemId: panel.id, count: 12 }], inverters: [{ catalogItemId: inverter.id, count: 1 }] } }, { source: 'app-assistant', owner: assistantOwner() });
  assert.equal(created.status, 'applied', JSON.stringify(created));
  const floating = s().projects.find((p) => p.id === (created.data as { proposalId: string }).proposalId)!;
  const defaults = (p: ProjectSimulation) => ({ factor: p.specs.saleMarginMultiplier, labor: p.specs.installationUnitPriceUSD, coordinates: p.client.coordinates,
    hasBattery: p.specs.hasBattery, regime: p.rates.netMeteringRegime, source: p.rates.energyRateSource, coverage: p.rates.targetCoveragePct, sizingBasis: p.specs.sizingBasis });
  const decided = { factor: 1.4, labor: 170, coordinates: undefined, hasBattery: false, regime: 'sie007_2026', source: 'reference', coverage: 95, sizingBasis: 'peak_month' };
  for (const [label, p] of [['Nueva simulación', manual], ['borrador de IA', proposalAssistant], ['create_proposal', floating]] as const)
    assert.deepEqual(defaults(p), decided, `${label}: valores por defecto decididos`);
  assert.deepEqual(manual.monthlyConsumption, flat(1000));
  assert.ok(isConsumptionEstimated(manual), '«Nueva simulación» sin datos: consumo estimado');
  assert.equal(proposalAssistant.consumptionEstimate, undefined, 'con consumo indicado no hay marca de estimado de fábrica');
  assert.equal(isConsumptionEstimated(proposalAssistant), false);
  assert.equal(manual.rates.energyCostPerKWh, reference('EDEESTE', 'BTS2', 1000));
  assert.equal(proposalAssistant.rates.energyCostPerKWh, reference('EDENORTE', 'BTS1', 700), 'la tarifa de la distribuidora elegida al consumo de la propuesta');
  assert.equal(floating.rates.energyCostPerKWh, proposalAssistant.rates.energyCostPerKWh);
  // Mismo contrato por el asistente de propuestas y por create_proposal (mismos equipos, mismo consumo, misma fábrica).
  assert.equal(calculateProjectFinancialSummary(floating).contractPriceUSD, calculateProjectFinancialSummary(proposalAssistant).contractPriceUSD);
  // 5. Con ajustes propios: el margen objetivo de Ajustes manda en todas las vías (antes «Nueva simulación» lo ignoraba).
  reset({ ...DEFAULT_SIMULATION_SETTINGS, defaultTargetMarginPct: 33 });
  s().createNewProject({ name: 'Con ajustes', company: 'ACME' });
  const customManual = s().getActiveProject();
  assert.equal(customManual.specs.saleMarginMultiplier, 1.33);
  assert.equal(customManual.client.company, 'ACME');
  assert.equal(fromDraft().specs.saleMarginMultiplier, 1.33);
  // 6. «Crea una propuesta» sin consumo: ya no es un error; nace con el consumo estimado y lo avisa.
  reset();
  const noConsumption = await executeAgentTool({ name: 'create_proposal', args: { clientName: 'X', distributor: 'EDESUR', tariffCode: 'BTS1',
    panels: [{ catalogItemId: panel.id, count: 4 }], inverters: [{ catalogItemId: inverter.id, count: 1 }] } }, { source: 'app-assistant', owner: assistantOwner() });
  assert.equal(noConsumption.status, 'applied', JSON.stringify(noConsumption));
  const estimated = s().projects.find((p) => p.id === (noConsumption.data as { proposalId: string }).proposalId)!;
  assert.deepEqual(estimated.monthlyConsumption, flat(1000));
  assert.ok(isConsumptionEstimated(estimated));
  assert.ok((noConsumption.data as { warnings: string[] }).warnings.some((w) => /estimado/i.test(w)), 'el resultado avisa del consumo estimado');
  // 7. La marca es derivada: con un consumo real deja de ser estimado, y deshacer lo vuelve a mostrar (sin escribir la marca).
  reset();
  s().createNewProject('Marca');
  const marked = s().getActiveProject();
  assert.equal(isConsumptionEstimated(marked), true);
  s().commitProjectEdits(marked.id, [{ path: 'monthlyConsumption[2]', value: 850 }], { source: 'user' });
  assert.equal(isConsumptionEstimated(s().getActiveProject()), false, 'un mes real basta');
  s().undo();
  assert.equal(isConsumptionEstimated(s().getActiveProject()), true, 'deshacer vuelve al consumo estimado');
  // 8. Revisión (hallazgo 7): la vista previa y la aplicación del borrador arman la base con las MISMAS opciones de la fábrica
  // (catálogo, matriz y precio genérico), de un solo helper (desde F6 solo queda `buildProjectFromDraft`, que ya no tiene modal).
  reset();
  const factoryOptions = aiProposalFactoryOptions(s());
  assert.equal(factoryOptions.catalog, s().equipmentCatalog);
  assert.equal(factoryOptions.tariffMatrix, s().tariffMatrix);
  assert.equal(typeof factoryOptions.genericPriceFor, 'function', 'con el precio genérico de la tienda');
  for (const file of ['src/domain/proposalDraft.ts']) {
    const source = readFileSync(file, 'utf8');
    const calls = source.match(/createAIProposalBase\([^;]*/g) ?? [];
    assert.ok(calls.length > 0, `${file} crea la base del borrador`);
    for (const call of calls) assert.match(call, /aiProposalFactoryOptions\(/, `${file}: createAIProposalBase con aiProposalFactoryOptions(...)`);
  }
});

// Familias de propuestas (vínculo padre-hijo y color), reportes comerciales con historia, importación que nunca
// arrastra vínculos ni decisiones ajenas, sobrescritura que conserva los del destino, permisos y arrastre para desvincular.
await section('ProposalOrganization', async () => {
  const user = { id: 'qa', name: 'QA', email: 'qa@example.invalid', role: 'EDITOR' as const, organizationId: 'qa-org' };
  const session = { serverUrl: 'https://organization.invalid', currentUser: user, authToken: null, autoSyncEnabled: false, lastSyncTimestamp: null };
  const make = (id: string) => ({
    ...structuredClone(BENCHMARK_PROJECT), id, organizationId: user.organizationId, syncServerUrl: session.serverUrl,
    syncStatus: 'synced' as const, version: 2, baseVersion: 2, authorId: user.id, authorName: user.name,
  });
  const api = () => store.getState();
  const byId = (id: string) => api().projects.find((p) => p.id === id)!;
  store.setState({ projects: [make('root'), make('child'), make('other')], syncSettings: session });
  assert.equal(api().linkProposals('child', 'root').success, true);
  assert.equal(api().linkProposals('root', 'child').success, false, 'Cycles rejected');
  assert.equal(api().setProposalGroupColor('child', '#2563b8').success, true);
  const all = api().projects;
  assert.equal(proposalFamily(all[1], all).color, '#2563b8');
  assert.deepEqual(orderProposalFamilies([all[1], all[2], all[0]], all).map((p) => p.id), ['root', 'child', 'other']);
  assert.deepEqual(orderProposalFamilies([all[1]], all).map((p) => p.id), ['child'], 'Filtered children remain visible without injecting excluded parents');
  assert.ok(projectDifferences(make('child'), all[1]).some((diff) => diff.section === 'Grupo de propuestas'));
  assert.equal(all[1].baseVersion, 2);
  assert.equal(all[1].syncStatus, 'pending');
  // Reportes comerciales: el seleccionado cambia el estado global; uno histórico, no. Cada reporte tiene id y fecha.
  api().setProposalCommercialState('root', { status: 'pending', note: 'Primera conversación' });
  assert.equal(api().addProposalCommercialReport('root', { status: 'approved', note: 'Cliente aprobó el alcance', ownerId: user.id, ownerName: user.name }, true).success, true);
  let project = byId('root');
  assert.equal(project.commercial?.status, 'approved');
  assert.equal(project.commercial?.reports?.length, 2);
  const before = structuredClone(project.commercial!.reports!);
  assert.equal(api().addProposalCommercialReport('root', { status: 'pending', note: 'Confirmación del presupuesto anterior' }, false).success, true);
  project = byId('root');
  assert.equal(project.commercial?.status, 'approved', 'A historical report does not change global state unless selected');
  assert.deepEqual(project.commercial!.reports!.slice(0, 2), before);
  assert.equal(new Set(project.commercial!.reports!.map((report) => report.id)).size, 3);
  assert.ok(project.commercial!.reports!.every((report) => report.projectId === 'root' && Number.isFinite(Date.parse(report.createdAt))));
  api().setProposalCommercialState('root', { status: 'rejected' });
  assert.equal(byId('root').commercial?.reports?.length, 3, 'Quick state changes preserve all reports');
  const serialized = JSON.parse(JSON.stringify(serializeSimulationStore(api())));
  assert.equal(serialized.projects.find((p: any) => p.id === 'root').commercial.reports.length, 3);
  assert.equal(serialized.projects.find((p: any) => p.id === 'child').proposalLink.parentId, 'root');
  const local = byId('root');
  const canonical = { ...local, version: 3, baseVersion: 3, commercial: { ...local.commercial!, reports: local.commercial!.reports!.map((report) => ({ ...report, createdById: 'verified', createdByName: 'Verified' })) } };
  assert.equal(reconcilePulledProjects([local], [canonical], [], new Set(), session.serverUrl, user.organizationId)[0].syncStatus, 'synced', 'Verified attribution is not a lost ACK conflict');
  assert.equal(isProposalCommercial({ ...commercialState(local), reports: [{ id: 'broken' }] }), false);
  api().duplicateProject('root');
  const copy = api().projects.find((p) => !['root', 'child', 'other'].includes(p.id))!;
  assert.equal(copy.proposalLink?.parentId, 'root');
  assert.equal(copy.commercial?.reports, undefined, 'Copies do not duplicate report history');
  assert.equal(api().linkProposals('child', null).success, true);
  assert.equal(byId('child').proposalLink?.parentId, null);
  // Importar: directa o envuelta, la copia es de esta organización, sin vínculo externo ni decisiones o historia ajenas.
  const foreign = {
    ...make('foreign-proposal'), organizationId: 'other-org', syncServerUrl: 'https://other.invalid', proposalLink: { parentId: 'external-parent', color: '#2563b8' },
    commercial: {
      status: 'approved' as const, note: 'Foreign decision', ownerId: 'foreign-owner', ownerName: 'Foreign owner',
      reports: [{ id: 'foreign-report', projectId: 'foreign-proposal', status: 'approved' as const, note: 'Foreign report', createdAt: '2026-10-01T00:00:00.000Z', ownerId: 'foreign-owner' }],
    },
  };
  for (const payload of [foreign, { project: foreign }, [foreign], { projects: [foreign] }]) {
    store.setState({ projects: [], pendingImportConflict: null });
    assert.equal(api().importProjectsFromJSON(payload).success, true);
    const imported = api().projects[0];
    assert.deepEqual([imported.organizationId, imported.syncServerUrl, imported.baseVersion], [user.organizationId, session.serverUrl, 0]);
    assert.equal(imported.proposalLink, undefined, 'Imported copies never link to external proposals');
    assert.deepEqual(imported.commercial, { status: 'pending', note: '', ownerId: user.id, ownerName: user.name }, 'Direct and wrapped copies reset decisions, history and foreign ownership');
  }
  // A multi-project backup bypasses the single-proposal conflict dialog.
  store.setState({ projects: [make(foreign.id)], pendingImportConflict: null });
  assert.equal(api().importProjectsFromJSON({ projects: [foreign, { ...foreign, id: 'foreign-test', commercial: { ...foreign.commercial, status: 'test' } }] }).success, true);
  const importedBackup = api().projects.slice(0, 2);
  assert.notEqual(importedBackup[0].id, foreign.id);
  assert.equal(importedBackup[0].commercial?.reports, undefined, 'Reidentified copies cannot retain reports for the previous ID');
  assert.equal(importedBackup[1].commercial?.status, 'test', 'Test copies remain test proposals');
  assert.ok(importedBackup.every((p) => !p.proposalLink && p.commercial?.ownerId === user.id));
  store.setState({ projects: [], syncSettings: { ...session, currentUser: null } });
  assert.equal(api().importProjectsFromJSON(foreign).success, true);
  assert.equal(api().projects[0].commercial?.ownerId, undefined);
  assert.equal(api().projects[0].syncStatus, 'local_only');
  // Sobrescribir la parte técnica conserva decisión, reportes y vínculos del destino.
  const destination = {
    ...make('destination'), proposalLink: { parentId: 'local-parent', color: '#8852b5' },
    commercial: { status: 'rejected' as const, note: 'Local decision', reports: [{ ...foreign.commercial.reports[0], id: 'local-report', projectId: 'destination', ownerId: user.id }] },
  };
  store.setState({ projects: [destination], syncSettings: session, pendingImportConflict: null });
  assert.equal(api().importProjectsFromJSON(foreign).success, true);
  assert.ok(api().pendingImportConflict);
  api().resolveImportConflict('overwrite');
  const overwritten = api().projects[0];
  assert.equal(overwritten.id, destination.id);
  assert.deepEqual(overwritten.commercial, destination.commercial, 'Technical overwrite preserves destination reports and decision');
  assert.deepEqual(overwritten.proposalLink, destination.proposalLink, 'Technical overwrite preserves destination relationships');
  assert.equal(overwritten.baseVersion, destination.baseVersion);
  // Un lector no vincula, no colorea ni reporta.
  store.setState({ projects: all, syncSettings: { ...session, currentUser: { ...user, role: 'VIEWER' } } });
  assert.equal(api().linkProposals('child', 'root').success, false);
  assert.equal(api().setProposalGroupColor('root', '#8852b5').success, false);
  assert.equal(api().addProposalCommercialReport('root', { status: 'test', note: 'No permitido' }, true).success, false);
  const ancestor=make('ancestor'),hidden={...make('hidden'),proposalLink:{parentId:'ancestor'}},descendant={...make('descendant'),proposalLink:{parentId:'hidden'}};
  assert.deepEqual(orderProposalFamilies([descendant,ancestor],[ancestor,hidden,descendant]).map(p=>p.id),['ancestor','descendant'],'Hidden intermediary must not reorder descendants above their visible ancestor');
  // Dragging a linked proposal out of its family (onto empty space) unlinks it, like taking it out of a folder.
  {
    const root=make('u-root'),child={...make('u-child'),proposalLink:{parentId:'u-root'}},loose=make('u-loose'),gone={...make('u-gone'),isDeleted:true,proposalLink:{parentId:'u-root'}};
    const all=[root,child,loose,gone];
    assert.equal(unlinkableDrag('u-child',all)?.id,'u-child','a linked proposal can be dragged out');
    assert.equal(unlinkableDrag('u-root',all),null,'a principal has nothing to unlink from');
    assert.equal(unlinkableDrag('u-loose',all),null,'an independent proposal has nothing to unlink from');
    assert.equal(unlinkableDrag('u-gone',all),null,'trashed proposals are ignored');
    assert.equal(unlinkableDrag(null,all),null);
    assert.equal(unlinkableDrag('missing',all),null);
  }
  // Soltar sin esperar sobre una propuesta de OTRO grupo la saca de su grupo; la lista suele no dejar huecos vacíos.
  {
    const root=make('q-root'),child={...make('q-child'),proposalLink:{parentId:'q-root'}},grandchild={...make('q-grand'),proposalLink:{parentId:'q-child'}},
      sibling={...make('q-sibling'),proposalLink:{parentId:'q-root'}},loose=make('q-loose'),otherRoot=make('q-other'),otherChild={...make('q-other-child'),proposalLink:{parentId:'q-other'}};
    const all=[root,child,grandchild,sibling,loose,otherRoot,otherChild];
    assert.equal(unlinkOnQuickDrop('q-child','q-loose',all)?.id,'q-child','quick drop on an ungrouped proposal unlinks');
    assert.equal(unlinkOnQuickDrop('q-child','q-other-child',all)?.id,'q-child','quick drop on another family unlinks');
    assert.equal(unlinkOnQuickDrop('q-child','q-root',all),null,'its own principal is not "outside"');
    assert.equal(unlinkOnQuickDrop('q-child','q-sibling',all),null,'a sibling is not "outside"');
    assert.equal(unlinkOnQuickDrop('q-child','q-grand',all),null,'its own linked proposals are not "outside"');
    assert.equal(unlinkOnQuickDrop('q-root','q-loose',all),null,'a principal has nothing to unlink from');
    assert.equal(unlinkOnQuickDrop('q-child','q-child',all),null);
    assert.equal(unlinkOnQuickDrop(null,'q-loose',all),null);
  }
  // Si el arrastre termina sin dragend (Wayland, ventana que pierde el foco), el siguiente puntero suelto lo libera.
  {
    const listeners=new Map<string,Set<(event:any)=>void>>();
    const fakeWindow={
      addEventListener:(type:string,fn:(event:any)=>void)=>{if(!listeners.has(type))listeners.set(type,new Set());listeners.get(type)!.add(fn);},
      removeEventListener:(type:string,fn:(event:any)=>void)=>{listeners.get(type)?.delete(fn);},
      dispatchEvent:(event:{type:string})=>{listeners.get(event.type)?.forEach(fn=>fn(event));return true;},
    };
    const previousWindow=(globalThis as any).window;
    (globalThis as any).window=fakeWindow;
    try{
      const fire=(type:string,event:any={})=>[...(listeners.get(type)||[])].forEach(fn=>fn({type,...event}));
      const data:Record<string,string>={};
      const dragEvent=()=>({dataTransfer:{setData:(k:string,v:string)=>{data[k]=v;},effectAllowed:''}}) as any;
      let stops=0;const unsubscribe=onProposalDragStop(()=>stops++);
      startProposalDrag(dragEvent(),'p-1');
      assert.equal(currentProposalDrag(),'p-1');
      assert.equal(data['text/plain'],'p-1');
      await new Promise(r=>setTimeout(r,0));
      fire('pointermove',{buttons:1});
      assert.equal(currentProposalDrag(),'p-1','a held button means the drag is still going');
      fire('pointermove',{buttons:0});
      assert.equal(currentProposalDrag(),null,'a free pointer means the drag ended without dragend');
      assert.equal(stops,1,'drop targets are told to clear their highlight');
      assert.equal(listeners.get('pointermove')?.size||0,0,'the fallback listeners are released');
      startProposalDrag(dragEvent(),'p-2');
      stopProposalDrag();stopProposalDrag();
      assert.equal(stops,2,'a normal dragend notifies once');
      await new Promise(r=>setTimeout(r,0));
      assert.equal(listeners.get('pointerdown')?.size||0,0,'a stopped drag never arms the fallback');
      unsubscribe();
    }finally{(globalThis as any).window=previousWindow;}
  }
});

await section('ProposalPresentation', async () => {
  // Duplicate/version suffixes are removed wherever the client name is printed.
  assert.equal(cleanClientName('Farmacia Albania (Copia)'), 'Farmacia Albania');
  assert.equal(cleanClientName('Farmacia Albania (copia importada)'), 'Farmacia Albania');
  assert.equal(cleanClientName('  Juan Pérez (V2) (C3)  '), 'Juan Pérez');
  assert.equal(cleanClientName('Centro (COPIA) Médico'), 'CentroMédico', 'Inner suffixes collapse surrounding spaces, as before');
  assert.equal(cleanClientName('Proyecto V2 sin paréntesis'), 'Proyecto V2 sin paréntesis');
  // EDE tariff labels.
  assert.equal(getTariffDisplayName('EDEESTE', 'bts1 '), 'BTS1 (Residencial Monómica)');
  assert.equal(getTariffDisplayName('EDESUR', 'BTS2'), 'BTS2 (Comercial Simple)');
  assert.equal(getTariffDisplayName('EDENORTE', 'BTD'), 'BTD (Baja Tensión con Demanda)');
  assert.equal(getTariffDisplayName('EDEESTE', 'BTH'), 'BTH (Baja Tensión Horaria)');
  assert.equal(getTariffDisplayName('EDEESTE', 'MTD1'), 'MTD1 (Media Tensión con Demanda)');
  assert.equal(getTariffDisplayName('EDEESTE', 'MTD2'), 'MTD2 (Media Tensión Demanda Horaria)');
  assert.equal(getTariffDisplayName('EDEESTE', 'MTH'), 'MTH (Media Tensión Horaria)');
  assert.equal(getTariffDisplayName('EDEESTE', 'RBT-1'), 'BTS1 (Residencial Monómica)', 'CEPM code migrated into an EDE');
  assert.equal(getTariffDisplayName('EDEESTE', 'RBT-2'), 'BTD (Baja Tensión con Demanda)');
  assert.equal(getTariffDisplayName('EDEESTE', 'VMT1'), 'VMT1');
  assert.equal(getTariffDisplayName('EDEESTE', ''), 'BTS2');
  // CEPM tariff labels, including EDE codes carried over by migration.
  assert.equal(getTariffDisplayName('CEPM', 'BTS1'), 'RBT-1 (Baja Tensión Regular)');
  assert.equal(getTariffDisplayName('CEPM', 'BTD'), 'RBT-2 (Baja Tensión con Demanda)');
  assert.equal(getTariffDisplayName('CEPM', 'ESTRBT-2'), 'ESTRBT-2 (Demanda Bayahíbe)');
  assert.equal(getTariffDisplayName('CEPM', 'MTD2'), 'RMT-1 (Media Tensión con Demanda)');
  assert.equal(getTariffDisplayName('CEPM', 'OTRA'), 'OTRA');
  assert.equal(getTariffDisplayName('CEPM', ''), '');
});

// Fase de permisos P0: la vista de tarjetas desaparece. Inicio muestra siempre la lista (tabla en escritorio, filas
// apiladas en el shell móvil), que hereda lo que solo enseñaban las tarjetas: el cliente enlazado del directorio y el ⓘ
// discreto de «Incompleta». La preferencia `dashboardViewMode` ya no existe: ni se guarda ni revive al hidratar.
await section('ProposalListOnly', async () => {
  // Los componentes importan hojas de estilo; node solo necesita que no existan.
  registerHooks({ load: (url, context, next) => url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : next(url, context) });
  const { DashboardView } = await import('../components/dashboard/DashboardView');
  const { ProjectDocumentList } = await import('../components/dashboard/ProjectDocumentList');
  const make = (id: string, name: string, extra: Partial<ProjectSimulation> = {}): ProjectSimulation => ({
    ...structuredClone(BENCHMARK_PROJECT), id, client: { ...BENCHMARK_PROJECT.client, name, projectId: `SP-${id}` }, ...extra,
  });
  const linked = make('lst-1', 'Residencial Vista Sol', { clientId: 'cli-1' });
  const incomplete = make('lst-2', 'Colmado La Esquina', { monthlyConsumption: [] });
  const orphan = make('lst-3', 'Ferretería Duarte', { clientId: 'cli-gone' });
  const clients = [{ id: 'cli-1', name: 'Inversiones Vista Sol SRL', createdAt: '2026-12-01T00:00:00.000Z' }];
  const synthetic = { projects: [linked, incomplete, orphan], clients, searchQuery: '', activeFolderId: null, activeTeamMemberFilter: null } as unknown as Record<string, unknown>;
  // En SSR zustand lee el estado inicial del store: se le aplica el estado sintético durante la prueba.
  const serverState = store.getInitialState() as unknown as Record<string, unknown>;
  const serverBackup = Object.fromEntries(Object.keys(synthetic).map((k) => [k, serverState[k]]));
  try {
    store.setState(synthetic as never);
    Object.assign(serverState, synthetic);
    // 1. Inicio: sin alternancia Tarjetas/Lista y siempre la lista.
    const dashboard = renderToStaticMarkup(React.createElement(DashboardView));
    assert.ok(!dashboard.includes('aria-label="Vista de propuestas"'), 'sin grupo de alternancia de vista');
    assert.ok(!/>Tarjetas</.test(dashboard), 'sin botón «Tarjetas»');
    assert.ok(!dashboard.includes('<article'), 'sin tarjetas de propuesta');
    assert.match(dashboard, /<table[^>]*>[\s\S]*Residencial Vista Sol/, 'la tabla de la lista es la vista de Inicio');
    const source = readFileSync(new URL('../components/dashboard/DashboardView.tsx', import.meta.url), 'utf8');
    assert.match(source, /<ProjectDocumentList projects=\{filteredAndSortedProjects\} stacked=\{mobile\} \/>/);
    assert.doesNotMatch(source, /dashboardViewMode|ProposalFamilyCards|LayoutGrid/);
    for (const gone of ['../features/proposals/ProposalFamilyCards.tsx', '../components/dashboard/ProjectCard.tsx'])
      assert.equal(existsSync(new URL(gone, import.meta.url)), false, `${gone} eliminado`);
    // 2. Paridad: insignia del cliente enlazado (o pendiente de sincronizar) e ⓘ de «Incompleta», en tabla y en filas apiladas.
    for (const stacked of [false, true]) {
      const html = renderToStaticMarkup(React.createElement(ProjectDocumentList, { projects: [linked, incomplete, orphan], stacked }));
      const where = stacked ? 'móvil' : 'escritorio';
      assert.equal((html.match(/class="client-link-badge"/g) ?? []).length, 2, `${where}: insignia del cliente en las dos enlazadas`);
      assert.ok(html.includes('Cliente: <!-- -->Inversiones Vista Sol SRL') || html.includes('Cliente: Inversiones Vista Sol SRL'), `${where}: nombre del cliente del directorio`);
      assert.ok(html.includes('Cliente pendiente de sincronizar'), `${where}: cliente aún no recibido`);
      assert.equal((html.match(/data-proposal-incomplete/g) ?? []).length, 1, `${where}: solo la incompleta se marca`);
      assert.match(html, /data-proposal-incomplete[^>]*>Incompleta[\s\S]{0,400}aria-label="Qué falta"/, `${where}: ⓘ discreto con el motivo`);
      assert.equal((html.match(/Falta el consumo/g) ?? []).length, 1, `${where}: el motivo, una sola vez`);
      assert.match(html, /role="tooltip"[^>]*class="[^"]*invisible[^"]*"[^>]*>[^<]*Falta el consumo/, `${where}: el motivo va solo en el tooltip, no en una caja`);
    }
  } finally {
    Object.assign(serverState, serverBackup);
  }
  // 3. Estado persistido: ni el campo ni su setter existen, no se serializa y una clave guardada por una versión anterior
  // no reaparece al hidratar.
  const state = store.getState() as unknown as Record<string, unknown>;
  assert.equal('dashboardViewMode' in state, false, 'sin dashboardViewMode en el store');
  assert.equal('setDashboardViewMode' in state, false, 'sin setter');
  const saved = JSON.parse(JSON.stringify(serializeSimulationStore(store.getState())));
  assert.equal('dashboardViewMode' in saved, false, 'no se serializa');
  const legacy = { ...saved, dashboardViewMode: 'cards' };
  hydrateSimulationStore(legacy);
  assert.equal('dashboardViewMode' in legacy, false, 'la clave vieja se descarta al hidratar');
});

done();
