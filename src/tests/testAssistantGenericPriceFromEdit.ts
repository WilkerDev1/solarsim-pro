// Regresión determinista (QA CT150 e1c7dd6): fijar costos unitarios explícitos en una propuesta mediante `edit_proposal`
// cambia EXCLUSIVAMENTE los inputs de esa propuesta y NUNCA escribe precios genéricos ni modifica el catálogo compartido
// (ni en UI/store, ni en la persistencia local, ni en los envíos al servidor). Deshacer/rehacer (tanto desde la tarjeta
// como desde el diario del simulador) tampoco tiene efectos cruzados sobre el catálogo ni sobre precios genéricos previos.
// Cualquier cambio real al catálogo requiere una herramienta explícita de catálogo y confirmación aparte.
import assert from 'node:assert/strict';
import { useSimulationStore } from '../store/useSimulationStore';
import { BENCHMARK_PROJECT } from '../engine/referenceCase';
import { DEFAULT_EQUIPMENT_CATALOG } from '../data/defaultEquipmentCatalog';
import { DEFAULT_SIMULATION_SETTINGS } from '../store/defaultSimulationSettings';
import { DEFAULT_AGENT_POLICY } from '../store/slices/agentSlice';
import { DEFAULT_FEATURE_SETTINGS, featureScope } from '../../shared/applicationFeatures';
import { EMPTY_UNDO_HISTORY } from '../store/undo/projectUndoJournal';
import { effectiveGenericPrice } from '../store/slices/equipmentPriceSlice';
import { serializeSimulationStore } from '../store/persistence/serializeSimulationStore';
import { assistantOwner } from '../features/assistant/tools';
import { executeAssistantToolset } from '../features/agentTools/appAssistant/toolset';
import { undoAssistantActivity } from '../features/agentTools/appAssistant/handlers';
import { appAssistantConductLayer } from '../features/agentTools/appAssistant/instructions';
import { appAssistantToolDefinitions } from '../features/agentTools/appAssistant/definitions';
import { findAgentTool } from '../../shared/agentTools/definitions';
import { ALWAYS_CONFIRM_TOOLS, executeAgentTool } from '../features/agentTools/registry';
import { calculateProjectFinancialSummary } from '../engine/financeEngine';
import type { GenericPriceInfo } from '../../shared/equipmentPrices';
import type { ProjectSimulation } from '../types';

const store = useSimulationStore;
const s = () => store.getState();
const server = 'https://staging-qa-synthetic.invalid';
const user = { id: 'u-qa', name: 'QA Editor', email: 'qa@example.invalid', role: 'EDITOR', organizationId: 'org-qa' } as const;
const baseCatalog = structuredClone(DEFAULT_EQUIPMENT_CATALOG).map((item) => ({
  ...item,
  organizationId: user.organizationId,
  syncServerUrl: server,
  supplierPrices: [] as NonNullable<typeof item.supplierPrices>,
  version: 3,
  baseVersion: 3,
}));
const p620 = baseCatalog.find((e) => e.type === 'panel')!;
const h8k = baseCatalog.find((e) => e.type === 'inverter')!;
p620.displayName = 'P620 QA Panel 620W';
h8k.displayName = 'H8K QA Inverter 8kW';

const baseProject: ProjectSimulation = {
  ...structuredClone(BENCHMARK_PROJECT),
  id: 'qa-prop-1',
  syncStatus: 'synced',
  organizationId: user.organizationId,
  syncServerUrl: server,
  specs: {
    ...structuredClone(BENCHMARK_PROJECT.specs),
    hasBattery: false,
    batteries: [],
    panels: [{ id: 'g-p620', catalogItemId: p620.id, brandModel: p620.displayName, powerW: 620, count: 9 }],
    inverters: [{ id: 'g-h8k', catalogItemId: h8k.id, brandModel: h8k.displayName, powerKW: 8, count: 1 }],
  } as ProjectSimulation['specs'],
};

const existingGeneric: GenericPriceInfo = {
  priceUSD: 92,
  observedAt: '2026-11-01T12:00:00.000Z',
  observationId: 'po-00000000-0000-4000-8000-000000000092',
};

const reset = (options: { session?: boolean; autoSync?: boolean; genericPrices?: Record<string, GenericPriceInfo> } = {}) => {
  const session = options.session ?? true;
  store.setState({
    appAssistantEnabled: true,
    workspaceScope: session ? featureScope(server, user.organizationId) : 'local',
    projects: [structuredClone(session ? baseProject : { ...baseProject, organizationId: undefined, syncServerUrl: undefined })],
    activeProjectId: '',
    activeView: 'dashboard',
    equipmentCatalog: structuredClone(session ? baseCatalog : baseCatalog.map((item) => ({ ...item, organizationId: undefined, syncServerUrl: undefined }))),
    equipmentChanges: {},
    equipmentDeletionQueue: [],
    deletedEquipmentIds: [],
    equipmentConflicts: {},
    sessionGeneration: 0,
    defaultSimulationSettings: DEFAULT_SIMULATION_SETTINGS,
    localFeatureSettings: { ...DEFAULT_FEATURE_SETTINGS },
    agentPolicy: DEFAULT_AGENT_POLICY,
    agentActivity: [],
    pendingAgentActions: [],
    undoHistory: EMPTY_UNDO_HISTORY,
    canUndo: false,
    canRedo: false,
    genericPrices: structuredClone(options.genericPrices ?? {}),
    pricePending: { observations: [], voids: [] },
    syncSettings: {
      ...s().syncSettings,
      serverUrl: server,
      currentUser: session ? (user as never) : null,
      authToken: session ? 'synthetic-token' : null,
      autoSyncEnabled: options.autoSync ?? false,
    },
  });
};

let call = 0;
const edit = (ops: unknown[]) =>
  executeAssistantToolset(
    { name: 'edit_proposal', args: { proposalId: 'qa-prop-1', ops } },
    { source: 'app-assistant', owner: assistantOwner(), turnId: 'turn-qa', callId: `c${call++}` },
  );

const previousFetch = globalThis.fetch;
const requests: { method: string; path: string; body: string | null }[] = [];
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input));
  requests.push({ method: (init?.method ?? 'GET').toUpperCase(), path: url.pathname, body: typeof init?.body === 'string' ? init.body : null });
  if (url.pathname === '/api/equipment-prices/generic') return Response.json({ success: true, prices: {} });
  if (url.pathname === '/api/equipment-prices/batch') return Response.json({ success: true, observations: [], voids: [] });
  if (url.pathname === '/api/equipment' && (init?.method ?? 'GET').toUpperCase() === 'GET') return Response.json({ success: true, items: [], deletedIds: [], serverTime: new Date().toISOString() });
  return Response.json({ success: true });
}) as typeof fetch;

try {
  // ── 1. Caso exacto QA CT150: P620 y H8K sin ofertas ni genérico → costos 100 USD y 850 USD solo en la propuesta ───
  reset({ session: true, autoSync: true });
  requests.length = 0;
  {
    const catalogBefore = structuredClone(s().equipmentCatalog);
    const result = await edit([
      { op: 'set', path: 'specs.panels[0].unitPriceUSD', valueJson: '100' },
      { op: 'set', path: 'specs.inverters[0].unitPriceUSD', valueJson: '850' },
    ]);
    assert.equal(result.status, 'applied', JSON.stringify(result.error));

    // Propuesta actualizada con los costos explícitos y contrato recalculado exactamente por el motor.
    const prop = s().projects[0];
    assert.equal(prop.specs.panels?.[0].unitPriceUSD, 100);
    assert.equal(prop.specs.panels?.[0].priceSource, 'manual');
    assert.equal(prop.specs.inverters?.[0].unitPriceUSD, 850);
    assert.equal(prop.specs.inverters?.[0].priceSource, 'manual');
    assert.equal(result.results?.after?.complete, true, 'con costos explícitos, la propuesta queda completa');
    const expectedContract = calculateProjectFinancialSummary(prop, 'legacy').contractPriceUSD;
    assert.ok(result.results?.after?.complete && result.results.after.metrics.contractPriceUSD === expectedContract && expectedContract > 0, 'el motor recalcula el precio de contrato exacto');

    // Resultado limpio: sin avisos ni datos de guardado en el catálogo.
    assert.ok(!result.warnings.some((w) => /Precio genérico|catálogo/i.test(w)), `no debe avisar cambios al catálogo: ${result.warnings.join(' | ')}`);
    assert.equal((result.data as Record<string, unknown> | undefined)?.genericPricesSaved, undefined, 'no debe reportar genericPricesSaved');

    // Catálogo e historial de precios completamente intactos en memoria/UI.
    assert.equal(effectiveGenericPrice(s(), p620.id), null, 'P620 debe seguir sin precio genérico');
    assert.equal(effectiveGenericPrice(s(), h8k.id), null, 'H8K debe seguir sin precio genérico');
    assert.deepEqual(s().genericPrices, {});
    assert.deepEqual(s().pricePending, { observations: [], voids: [] }, 'no se encolan observaciones ni anulaciones');
    assert.deepEqual(s().equipmentChanges, {}, 'el catálogo no marca cambios locales');
    assert.deepEqual(s().equipmentCatalog, catalogBefore, 'el catálogo completo permanece idéntico');

    // Persistencia local y transporte sintético de sincronización: cero escrituras de precios o catálogo.
    const persisted = serializeSimulationStore(s());
    assert.deepEqual(persisted.genericPrices, {});
    assert.deepEqual(persisted.pricePending, { observations: [], voids: [] });
    assert.deepEqual(persisted.equipmentChanges, {});
    assert.deepEqual(persisted.equipmentCatalog, catalogBefore);
    await s().syncPriceObservations({ refresh: false });
    await s().syncEquipmentWithServer();
    const serverMutations = requests.filter((r) => r.method !== 'GET' && (r.path.startsWith('/api/equipment-prices') || r.path.startsWith('/api/equipment')));
    assert.deepEqual(serverMutations, [], `no debe haber escrituras al catálogo ni a precios en el servidor: ${JSON.stringify(serverMutations)}`);

    // Actividad sin metadatos cruzados de precios del catálogo.
    const activity = s().agentActivity.find((a) => a.id === result.activityId);
    assert.ok(activity?.undo);
    assert.equal(activity.undo.priceObservationIds, undefined);
    assert.equal((activity.undo as Record<string, unknown>).genericPrices, undefined);

    // Deshacer desde la tarjeta revierte la propuesta y deja catálogo/precios intactos.
    assert.equal(undoAssistantActivity(result.activityId!).success, true);
    assert.equal(s().projects[0].specs.panels?.[0].unitPriceUSD, undefined);
    assert.equal(s().projects[0].specs.inverters?.[0].unitPriceUSD, undefined);
    assert.equal(effectiveGenericPrice(s(), p620.id), null);
    assert.equal(effectiveGenericPrice(s(), h8k.id), null);
    assert.deepEqual(s().pricePending, { observations: [], voids: [] });
  }

  // ── 2. Un genérico previo del catálogo NO se sobrescribe ni se anula al editar la lista o los costos de la propuesta ─
  reset({ session: true, genericPrices: { [p620.id]: existingGeneric } });
  {
    const single = await edit([{ op: 'set', path: 'specs.panels[0].unitPriceUSD', valueJson: '100' }]);
    assert.equal(single.status, 'applied', JSON.stringify(single.error));
    assert.equal(effectiveGenericPrice(s(), p620.id)?.priceUSD, 92, 'el genérico previo de P620 permanece intacto');
    assert.deepEqual(s().pricePending, { observations: [], voids: [] });

    // También al reescribir la lista entera specs.panels con unitPriceUSD explícito.
    const row = s().projects[0].specs.panels![0];
    const whole = await edit([{ op: 'set', path: 'specs.panels', valueJson: JSON.stringify([{ ...row, unitPriceUSD: 115 }]) }]);
    assert.equal(whole.status, 'applied', JSON.stringify(whole.error));
    assert.equal(s().projects[0].specs.panels?.[0].unitPriceUSD, 115);
    assert.equal(effectiveGenericPrice(s(), p620.id)?.priceUSD, 92, 'reescribir specs.panels no altera el catálogo');
    assert.deepEqual(s().pricePending, { observations: [], voids: [] });

    // Deshacer por la ruta de actividad (`registry.ts` `undoEntry`, propuesta no abierta): incluso con metadatos heredados
    // de `priceObservationIds`, no anula el genérico preexistente del catálogo.
    store.setState({
      agentActivity: s().agentActivity.map((a) =>
        a.id === whole.activityId && a.undo ? { ...a, undo: { ...a.undo, priceObservationIds: [existingGeneric.observationId] } } : a,
      ),
    });
    assert.equal(undoAssistantActivity(whole.activityId!).success, true);
    assert.equal(s().projects[0].specs.panels?.[0].unitPriceUSD, 100);
    assert.equal(effectiveGenericPrice(s(), p620.id)?.priceUSD, 92, 'undoEntry de propuesta nunca anula el genérico existente');
    assert.deepEqual(s().pricePending, { observations: [], voids: [] });
  }

  // ── 3. Deshacer y rehacer desde el diario del simulador (Ctrl+Z / botón): cero efectos cruzados ────────────────────
  reset({ session: true, genericPrices: { [p620.id]: existingGeneric } });
  {
    s().setActiveProject('qa-prop-1', 'simulator');
    const applied = await edit([
      { op: 'set', path: 'specs.panels[0].unitPriceUSD', valueJson: '100' },
      { op: 'set', path: 'specs.inverters[0].unitPriceUSD', valueJson: '850' },
    ]);
    assert.equal(applied.status, 'applied', JSON.stringify(applied.error));
    assert.equal(s().canUndo, true);
    assert.equal(effectiveGenericPrice(s(), p620.id)?.priceUSD, 92);
    assert.equal(effectiveGenericPrice(s(), h8k.id), null);

    // Incluso si existiera una entrada heredada en agentActivity con metadatos viejos de precio, undo/redo de propuesta
    // no debe anular ni volver a crear precios genéricos en el catálogo.
    store.setState({
      agentActivity: s().agentActivity.map((a) =>
        a.id === applied.activityId && a.undo
          ? { ...a, undo: { ...a.undo, priceObservationIds: [existingGeneric.observationId], genericPrices: [{ equipmentId: h8k.id, priceUSD: 850 }] } as typeof a.undo }
          : a,
      ),
    });

    s().undo();
    assert.equal(s().projects[0].specs.panels?.[0].unitPriceUSD, undefined, 'undo revierte costo del panel en la propuesta');
    assert.equal(s().projects[0].specs.inverters?.[0].unitPriceUSD, undefined, 'undo revierte costo del inversor en la propuesta');
    assert.equal(effectiveGenericPrice(s(), p620.id)?.priceUSD, 92, 'undo no anula el genérico del catálogo');
    assert.equal(effectiveGenericPrice(s(), h8k.id), null, 'undo no modifica H8K');
    assert.deepEqual(s().pricePending, { observations: [], voids: [] });

    s().redo();
    assert.equal(s().projects[0].specs.panels?.[0].unitPriceUSD, 100, 'redo reaplica costo del panel en la propuesta');
    assert.equal(s().projects[0].specs.inverters?.[0].unitPriceUSD, 850, 'redo reaplica costo del inversor en la propuesta');
    assert.equal(effectiveGenericPrice(s(), p620.id)?.priceUSD, 92, 'redo mantiene el genérico previo intacto');
    assert.equal(effectiveGenericPrice(s(), h8k.id), null, 'redo nunca crea precios genéricos en el catálogo');
    assert.deepEqual(s().pricePending, { observations: [], voids: [] });

    // También al deshacer vía undoAssistantActivity con metadatos heredados: la propuesta revierte sin tocar catálogo.
    assert.equal(undoAssistantActivity(applied.activityId!).success, true);
    assert.equal(s().projects[0].specs.panels?.[0].unitPriceUSD, undefined);
    assert.equal(effectiveGenericPrice(s(), p620.id)?.priceUSD, 92, 'undoAssistantActivity no tiene efecto cruzado en el catálogo');
    assert.deepEqual(s().pricePending, { observations: [], voids: [] });
  }

  // ── 4. Modo local (sin sesión) y control positivo de herramientas explícitas de catálogo ──────────────────────────
  reset({ session: false });
  {
    const local = await edit([{ op: 'set', path: 'specs.panels[0].unitPriceUSD', valueJson: '100' }]);
    assert.equal(local.status, 'applied', JSON.stringify(local.error));
    assert.equal(s().projects[0].specs.panels?.[0].unitPriceUSD, 100);
    assert.deepEqual(s().pricePending, { observations: [], voids: [] });
  }

  reset({ session: true });
  {
    const conduct = appAssistantConductLayer();
    assert.doesNotMatch(conduct, /guarda además como precio genérico/i, 'la conducta ya no autoriza guardado implícito en el catálogo');
    assert.match(conduct, /cambia SOLO esa propuesta|nunca modifica el catálogo/i, 'la conducta declara aislamiento de costos de propuesta');
    const defs = appAssistantToolDefinitions();
    const catalogWrites = defs.filter((d) => d.category === 'catalog' && d.kind !== 'read');
    assert.ok(catalogWrites.length > 0, 'existe herramienta explícita de escritura de catálogo');
    for (const tool of catalogWrites) {
      assert.equal(tool.kind, 'guarded', `${tool.name} debe requerir confirmación`);
      assert.ok(ALWAYS_CONFIRM_TOOLS.has(tool.name), `${tool.name} siempre requiere confirmación`);
    }
    assert.equal(findAgentTool('update_supplier_price')?.kind, 'guarded');

    // Control positivo: una escritura explícita al catálogo (`update_supplier_price`) queda pendiente de confirmación y,
    // al confirmarse y luego deshacerse, SÍ anula sus propias observaciones de precio.
    store.setState({
      equipmentCatalog: s().equipmentCatalog.map((item) =>
        item.id === p620.id
          ? { ...item, supplierPrices: [{ id: 'sp-qa', supplierName: 'Proveedor QA', priceUSD: 95, stockStatus: 'in_stock' as const, updatedAt: '2026-11-01T00:00:00.000Z' }] }
          : item,
      ),
    });
    const queued = await executeAgentTool(
      { name: 'update_supplier_price', args: { equipmentId: p620.id, offerId: 'sp-qa', priceUSD: 98 } },
      { source: 'mcp', clientLabel: 'QA', owner: assistantOwner() },
    );
    assert.equal(queued.status, 'pending_confirmation', JSON.stringify(queued));
    assert.ok(queued.actionId);
    const confirmed = s().confirmAgentAction(queued.actionId!);
    assert.equal(confirmed.success, true);
    assert.equal(s().pricePending.observations.length, 1, 'la acción explícita de catálogo registra su observación');
    const obsId = s().pricePending.observations[0].id;
    assert.equal(s().undoAgentActivity(confirmed.activityId!).success, true);
    assert.ok(s().pricePending.voids.some((v) => v.id === obsId), 'deshacer una herramienta explícita de catálogo anula su propia observación');
  }

  console.log('testAssistantGenericPriceFromEdit: ok');
} finally {
  globalThis.fetch = previousFetch;
}
