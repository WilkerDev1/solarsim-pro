// Punto 3: cuando el asistente de la app escribe en una propuesta un precio nuevo (dictado por el usuario o de su hoja) en un
// equipo del catálogo y ese precio no es el de ninguna oferta de proveedor, queda también como precio genérico del equipo
// (lo añade o lo actualiza), el resultado lo avisa y deshacer el cambio lo anula. Sin sesión (modo local) no registra nada.
import assert from 'node:assert/strict';
import { useSimulationStore } from '../store/useSimulationStore';
import { BENCHMARK_PROJECT } from '../engine/referenceCase';
import { DEFAULT_EQUIPMENT_CATALOG } from '../data/defaultEquipmentCatalog';
import { DEFAULT_SIMULATION_SETTINGS } from '../store/defaultSimulationSettings';
import { DEFAULT_AGENT_POLICY } from '../store/slices/agentSlice';
import { DEFAULT_FEATURE_SETTINGS, featureScope } from '../../shared/applicationFeatures';
import { EMPTY_UNDO_HISTORY } from '../store/undo/projectUndoJournal';
import { effectiveGenericPrice } from '../store/slices/equipmentPriceSlice';
import { assistantOwner } from '../features/assistant/tools';
import { executeAssistantToolset } from '../features/agentTools/appAssistant/toolset';
import { undoAssistantActivity } from '../features/agentTools/appAssistant/handlers';
import { explicitCostRows } from '../features/agentTools/appAssistant/genericPriceFromEdit';
import type { ProjectSimulation } from '../types';

const store = useSimulationStore;
const s = () => store.getState();
const server = 'https://generic-edit.invalid';
const user = { id: 'u-1', name: 'Editor', email: 'e@x.invalid', role: 'EDITOR', organizationId: 'org-a' } as const;
const stamp = '2026-10-01T00:00:00.000Z';
const catalog = structuredClone(DEFAULT_EQUIPMENT_CATALOG).map((item) => ({ ...item, organizationId: user.organizationId, syncServerUrl: server, supplierPrices: [] as NonNullable<typeof item.supplierPrices> }));
const panel = catalog.find((e) => e.type === 'panel')!;
const inverter = catalog.find((e) => e.type === 'inverter')!;
inverter.supplierPrices = [{ id: 'sp-i', supplierName: 'QA Inversores', priceUSD: 1400, stockStatus: 'in_stock', updatedAt: stamp }];
const base: ProjectSimulation = {
  ...structuredClone(BENCHMARK_PROJECT), id: 'gp-base', syncStatus: 'local_only', organizationId: user.organizationId, syncServerUrl: server,
  specs: {
    ...structuredClone(BENCHMARK_PROJECT.specs), hasBattery: false, batteries: [],
    panels: [{ id: 'g-p', catalogItemId: panel.id, brandModel: panel.displayName, powerW: panel.powerW ?? 620, count: 10 }],
    inverters: [{ id: 'g-i', catalogItemId: inverter.id, brandModel: inverter.displayName, powerKW: inverter.powerKW ?? 8, count: 1, unitPriceUSD: 1400, priceSource: 'supplier' }],
  } as ProjectSimulation['specs'],
};
const reset = (session: boolean) => store.setState({
  appAssistantEnabled: true, workspaceScope: session ? featureScope(server, user.organizationId) : 'local',
  projects: [structuredClone(session ? base : { ...base, organizationId: undefined, syncServerUrl: undefined })], activeProjectId: '', activeView: 'dashboard',
  equipmentCatalog: structuredClone(session ? catalog : catalog.map((item) => ({ ...item, organizationId: undefined, syncServerUrl: undefined }))),
  deletedEquipmentIds: [], equipmentConflicts: {}, sessionGeneration: 0,
  defaultSimulationSettings: DEFAULT_SIMULATION_SETTINGS, localFeatureSettings: { ...DEFAULT_FEATURE_SETTINGS },
  agentPolicy: DEFAULT_AGENT_POLICY, agentActivity: [], pendingAgentActions: [], undoHistory: EMPTY_UNDO_HISTORY, canUndo: false, canRedo: false,
  genericPrices: {}, pricePending: { observations: [], voids: [] },
  syncSettings: { ...s().syncSettings, serverUrl: server, currentUser: session ? (user as never) : null, authToken: session ? 'synthetic' : null, autoSyncEnabled: false },
});
let call = 0;
const edit = (ops: unknown[]) => executeAssistantToolset({ name: 'edit_proposal', args: { proposalId: 'gp-base', ops } }, { source: 'app-assistant', owner: assistantOwner(), turnId: 'turn-gp', callId: `c${call++}` });
const setPrice = (list: string, price: number) => edit([{ op: 'set', path: `specs.${list}[0].unitPriceUSD`, valueJson: String(price) }]);
const generics = () => s().pricePending.observations.filter((o) => o.kind === 'generic');

// ── 1. Precio nuevo en un equipo del catálogo sin precio: se añade como genérico y el resultado lo dice ───────────────
reset(true);
{
  const result = await setPrice('panels', 88.5);
  assert.equal(result.status, 'applied', JSON.stringify(result.error));
  assert.equal(generics().length, 1);
  assert.deepEqual({ ...generics()[0], id: '', observedAt: '', scope: '', userId: '' }, {
    id: '', observedAt: '', scope: '', userId: '', equipmentId: panel.id, kind: 'generic', priceUSD: 88.5, source: 'agent', originalCurrency: 'USD', originalPrice: 88.5,
  }, 'un registro generic de fuente agent, en USD');
  assert.equal(effectiveGenericPrice(s(), panel.id)?.priceUSD, 88.5);
  assert.ok(result.warnings.some((w) => /Precio genérico de «.+» guardado en el catálogo: US\$ 88\.50 \(no tenía\)/.test(w)), result.warnings.join(' | '));
  assert.deepEqual((result.data as { genericPricesSaved: unknown[] }).genericPricesSaved, [{ equipmentId: panel.id, name: panel.displayName, priceUSD: 88.5, previousUSD: null }]);

  // ── 2. Otro precio: se ACTUALIZA (antes → después); el mismo precio otra vez no crea otro registro ──────────────────
  const again = await setPrice('panels', 91);
  assert.equal(again.status, 'applied');
  assert.equal(generics().length, 2);
  assert.equal(effectiveGenericPrice(s(), panel.id)?.priceUSD, 91);
  assert.ok(again.warnings.some((w) => /actualizado en el catálogo: US\$ 91\.00 \(antes US\$ 88\.50\)/.test(w)), again.warnings.join(' | '));

  // ── 3. Deshacer el cambio anula su registro: el genérico vuelve al anterior ──────────────────────────────────────────
  assert.ok(again.activityId);
  assert.deepEqual(undoAssistantActivity(again.activityId!).success, true);
  assert.equal(effectiveGenericPrice(s(), panel.id)?.priceUSD, 88.5, 'tras deshacer, el genérico es el de antes');
  assert.equal(s().projects[0].specs.panels?.[0].unitPriceUSD, 88.5);
}

// ── 4. Un equipo con ofertas de proveedor: ningún precio escrito en la propuesta toca su genérico ────────────────────
reset(true);
{
  const linked = await setPrice('inverters', 1400);
  assert.notEqual(linked.status, 'error', JSON.stringify(linked.error));
  assert.equal(generics().length, 0, 'el precio de una oferta no se copia como genérico');
  // Tampoco un precio distinto: el equipo tiene ofertas, así que su genérico no se toca (suele ser un precio negociado).
  const fresh = await setPrice('inverters', 1325);
  assert.equal(fresh.status, 'applied', JSON.stringify(fresh.error));
  assert.equal(generics().length, 0, 'con ofertas de proveedor, el genérico no se toca');
  assert.ok(!fresh.warnings.some((w) => /Precio genérico/.test(w)));
}

// ── 5. Elegir del catálogo (precio de proveedor) u otros cambios no registran nada ───────────────────────────────────
reset(true);
{
  const margin = await edit([{ op: 'set_margin_pct', pct: 30 }]);
  assert.equal(margin.status, 'applied', JSON.stringify(margin.error));
  const pick = await edit([{ op: 'select_equipment', equipment: 'inverter', catalogItemId: inverter.id }]);
  assert.notEqual(pick.status, 'error', JSON.stringify(pick.error));
  assert.equal(generics().length, 0);
}

// ── 6. Equipo fuera del catálogo: su precio no es de ningún equipo del catálogo ────────────────────────────────────────
reset(true);
{
  const off = await edit([
    { op: 'set', path: 'specs.panels[0].catalogItemId', valueJson: 'null' },
    { op: 'set', path: 'specs.panels[0].brandModel', valueJson: '"Panel Fuera De Catálogo 700 W"' },
    { op: 'set', path: 'specs.panels[0].unitPriceUSD', valueJson: '120' },
  ]);
  assert.notEqual(off.status, 'error', JSON.stringify(off.error));
  assert.equal(generics().length, 0);
}

// ── 6b. Revisión de Codex (#275): dos grupos del mismo equipo con precios distintos en un lote registran UN genérico (el
// del último) y deshacer vuelve al valor anterior, sin dejar vivo un registro intermedio ─────────────────────────────────
reset(true);
{
  store.setState({ projects: s().projects.map((p) => ({ ...p, specs: { ...p.specs, panels: [...p.specs.panels!, { ...p.specs.panels![0], id: 'g-p2' }] } })) });
  const both = await edit([
    { op: 'set', path: 'specs.panels[0].unitPriceUSD', valueJson: '80' },
    { op: 'set', path: 'specs.panels[1].unitPriceUSD', valueJson: '90' },
  ]);
  assert.equal(both.status, 'applied', JSON.stringify(both.error));
  assert.deepEqual(generics().map((o) => o.priceUSD), [90], 'un solo registro por equipo');
  assert.equal(undoAssistantActivity(both.activityId!).success, true);
  assert.equal(effectiveGenericPrice(s(), panel.id), null, 'tras deshacer no queda ningún genérico del lote');
}

// ── 6c. Revisión de Codex (#275): deshacer con Ctrl+Z o el botón del simulador (el diario, sin pasar por la tarjeta) también
// anula el precio genérico que guardó el cambio ───────────────────────────────────────────────────────────────────────────
reset(true);
{
  s().setActiveProject('gp-base', 'simulator');
  const applied = await setPrice('panels', 77);
  assert.equal(applied.status, 'applied', JSON.stringify(applied.error));
  assert.equal(effectiveGenericPrice(s(), panel.id)?.priceUSD, 77);
  assert.equal(s().canUndo, true, 'el cambio del asistente es un paso del diario de la propuesta abierta');
  s().undo();
  assert.notEqual(s().projects[0].specs.panels?.[0].unitPriceUSD, 77, 'la propuesta volvió atrás');
  assert.equal(effectiveGenericPrice(s(), panel.id), null, 'y el genérico que guardó ese cambio quedó anulado');
  // Rehacer vuelve a dejar el cambio entero (propuesta y genérico) y otro Deshacer lo anula de nuevo.
  s().redo();
  assert.equal(s().projects[0].specs.panels?.[0].unitPriceUSD, 77);
  assert.equal(effectiveGenericPrice(s(), panel.id)?.priceUSD, 77, 'rehacer registra otra vez el genérico');
  s().undo();
  assert.equal(effectiveGenericPrice(s(), panel.id), null, 'el segundo deshacer anula el registro nuevo');
}

// ── 6d. Revisión de Codex (#275): un costo que la app ESTIMA (añadir un equipo sin elegirlo) no es un precio dictado y no
// se guarda como genérico; el de una lista entera escrita con su costo, sí ──────────────────────────────────────────────
reset(true);
{
  const added = await edit([{ op: 'add_equipment', equipment: 'panel' }]);
  assert.notEqual(added.status, 'error', JSON.stringify(added.error));
  assert.equal(generics().length, 0, 'una estimación automática nunca llega al catálogo');
  assert.deepEqual([...explicitCostRows([
    { op: 'set', path: 'specs.inverters[1].unitPriceUSD', valueJson: '5' }, { op: 'add_equipment' }, { op: 'set', path: 'specs.panels[0].count', valueJson: '3' },
    { op: 'set', path: 'specs.panels', valueJson: '[{"brandModel":"a","unitPriceUSD":9},{"brandModel":"b"}]' }, { op: 'set', path: 'specs.batteries', valueJson: 'no-json' },
  ])].sort(), ['inverters[1]', 'panels[0]']);
  // Revisión de Codex (#277): los índices son los FINALES (quitar desplaza; elegir del catálogo o quitar baterías anulan).
  assert.deepEqual([...explicitCostRows([
    { op: 'set', path: 'specs.panels[1].unitPriceUSD', valueJson: '5' }, { op: 'remove_equipment', equipment: 'panel', index: 0 },
  ])], ['panels[0]']);
  assert.deepEqual([...explicitCostRows([
    { op: 'set', path: 'specs.panels[0].unitPriceUSD', valueJson: '5' }, { op: 'remove_equipment', equipment: 'panel', index: 0 },
    { op: 'set', path: 'specs.inverters[0].unitPriceUSD', valueJson: '7' }, { op: 'select_equipment', equipment: 'inverter' },
    { op: 'set', path: 'specs.batteries[0].unitPriceUSD', valueJson: '9' }, { op: 'set_storage', enabled: false },
  ])], []);
}

// ── 6e. Revisión de Codex (#275): un costo nuevo escrito con la lista entera cuenta aunque la fila conserve «generic» ───
reset(true);
{
  const first = await setPrice('panels', 60);
  assert.equal(first.status, 'applied', JSON.stringify(first.error));
  store.setState({ projects: s().projects.map((p) => ({ ...p, specs: { ...p.specs, panels: p.specs.panels!.map((g) => ({ ...g, priceSource: 'generic' as const })) } })) });
  const row = s().projects[0].specs.panels![0];
  const whole = await edit([{ op: 'set', path: 'specs.panels', valueJson: JSON.stringify([{ ...row, unitPriceUSD: 80 }]) }]);
  assert.equal(whole.status, 'applied', JSON.stringify(whole.error));
  assert.equal(effectiveGenericPrice(s(), panel.id)?.priceUSD, 80, 'el genérico sigue al costo escrito');
}

// ── 6f. Revisión de Codex (#277): un costo escrito en la fila 1 cuando el mismo lote quita la fila 0 llega al genérico ──
reset(true);
{
  store.setState({ projects: s().projects.map((p) => ({ ...p, specs: { ...p.specs, panels: [{ ...p.specs.panels![0], id: 'g-p0', unitPriceUSD: 50, priceSource: 'supplier' as const, catalogItemId: undefined, brandModel: 'Panel sin catálogo' }, { ...p.specs.panels![0], id: 'g-p1' }] } })) });
  const shifted = await edit([
    { op: 'set', path: 'specs.panels[1].unitPriceUSD', valueJson: '66' },
    { op: 'remove_equipment', equipment: 'panel', index: 0 },
  ]);
  assert.equal(shifted.status, 'applied', JSON.stringify(shifted.error));
  assert.equal(s().projects[0].specs.panels?.[0].unitPriceUSD, 66);
  assert.equal(effectiveGenericPrice(s(), panel.id)?.priceUSD, 66, 'el costo sigue a su grupo aunque cambie de índice');
}

// ── 7. Sin sesión (modo local) la función de precios está apagada: el cambio se aplica y no se registra nada ───────────
reset(false);
{
  const local = await setPrice('panels', 88.5);
  assert.equal(local.status, 'applied', JSON.stringify(local.error));
  assert.equal(generics().length, 0);
  assert.ok(!local.warnings.some((w) => /Precio genérico/.test(w)));
}

console.log('testAssistantGenericPriceFromEdit: ok');
