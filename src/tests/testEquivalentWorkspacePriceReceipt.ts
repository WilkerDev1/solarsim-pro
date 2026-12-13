/**
 * Registros de precio cuyo recibo se perdió y después cambian de equipo o de propuesta al fusionar dos espacios equivalentes
 * (`mergeEquivalentWorkspaces`). El servidor ya tiene ese id con el equipo original: reenviarlo con otro contenido es un
 * `conflict`, que el cliente da por resuelto, y el precio de la copia desaparecía.
 *
 * Con la hidratación y el store reales contra el handler Hono real (`server/src/modules/equipmentPrices.ts`) sobre una tabla
 * en memoria. Sin red: `fetch` solo llega a ese handler.
 */
import assert from 'node:assert/strict';
import { flushSimulationStorePersistence, useSimulationStore as store } from '../store/useSimulationStore';
import { emptyWorkspace, type OrganizationWorkspace } from '../store/sync/organizationWorkspace';
import { effectiveGenericPrice, type PendingPriceObservation } from '../store/slices/equipmentPriceSlice';
import { BENCHMARK_PROJECT } from '../engine/referenceCase';
import { featureScope } from '../../shared/applicationFeatures';
import { isObservationId } from '../../shared/equipmentPrices';
import type { ProjectSimulation, SolarEquipmentItem } from '../types';

type Full = Required<OrganizationWorkspace>;
type Row = Record<string, any>;
const PINNED = 'https://solarsim.electsun.net';
const VARIANT = 'https://SolarSim.electsun.net';
const ORG = 'org-qa-recibo';
const SCOPE = featureScope(PINNED, ORG);
const VARIANT_SCOPE = featureScope(VARIANT, ORG);
const user = { id: 'u-qa', name: 'QA', email: 'qa@example.invalid', role: 'ADMIN' as const, organizationId: ORG };
const stamp = '2026-12-01T12:00:00.000Z';
const po = (n: number) => `po-00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

// ── Servidor: el handler real con una tabla en memoria ───────────────────────────────────────────────────────────────
const table = new Map<string, Row>();
let seq = 0;
async function query(sql: string, params: any[] = []): Promise<{ rows: Row[]; rowCount: number }> {
  const result = (rows: Row[]) => ({ rows, rowCount: rows.length });
  if (/^\s*(BEGIN|COMMIT|ROLLBACK)/.test(sql) || /FOR (UPDATE|SHARE)/.test(sql)) return result([]);
  if (/FROM users u JOIN organizations/.test(sql)) return result([{ ...user, auth_version: 0, organization_id: ORG, org_name: 'QA' }]);
  if (/FROM equipment_catalog/.test(sql)) return result([]);
  if (/INSERT INTO equipment_price_observations/.test(sql)) {
    const [organization_id, id, equipment_id, kind, price_usd, original_currency, original_price, source, supplier_name, supplier_offer_id, project_id, derived_from_id, observed_at, created_by_id] = params;
    if (table.has(id)) return result([]);
    const row = { organization_id, id, seq: ++seq, equipment_id, kind, price_usd, original_currency, original_price, source, supplier_name, supplier_offer_id, project_id, derived_from_id, observed_at: new Date(observed_at), created_by_id, created_at: new Date(), voided_at: null };
    table.set(id, row);
    return result([row]);
  }
  if (/^\s*UPDATE equipment_price_observations SET voided_at/.test(sql)) {
    const row = table.get(params[1]);
    if (!row || row.voided_at) return result([]);
    row.voided_at = new Date();
    return result([row]);
  }
  if (/^\s*SELECT (\*|1) FROM equipment_price_observations WHERE organization_id=\$1 AND id=\$2/.test(sql)) return result([table.get(params[1])].filter((row): row is Row => !!row));
  if (/DISTINCT ON \(o\.equipment_id\)/.test(sql)) {
    const current = new Map<string, Row>();
    for (const row of table.values()) if (row.kind === 'generic' && !row.voided_at) current.set(row.equipment_id, row);
    return result([...current.values()]);
  }
  throw new Error(`Consulta no prevista: ${sql}`);
}
const { Hono } = await import('hono');
const app = new Hono();
// Ruta en una variable: el cliente no compila los tipos del servidor.
const handler = '../../server/src/modules/equipmentPrices.ts';
(await import(handler)).registerEquipmentPriceRoutes(app, { pool: { query, connect: async () => ({ query, release() {} }) }, authenticate: async () => user });
const sent: { id: string; status: string }[] = [];
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input));
  assert.ok(url.pathname.startsWith('/api/equipment-prices'), `solo precios: ${url.pathname}`);
  const response = await app.request(url.pathname + url.search, { method: init?.method, headers: init?.headers as HeadersInit, body: init?.body as string });
  if (init?.method === 'POST') sent.push(...((await response.clone().json()).observations ?? []).map((r: Row) => ({ id: r.id, status: r.status })));
  return response;
}) as typeof fetch;
/** El envío llegó y su respuesta se perdió: el servidor lo tiene y la cola local también. */
async function received(observations: PendingPriceObservation[]) {
  const response = await app.request('/api/equipment-prices/batch', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ observations: observations.map(({ scope: _s, userId: _u, ...input }) => input) }) });
  assert.ok((await response.json()).observations.every((r: Row) => r.status === 'created'));
}

// ── Equipo: el espacio activo y otro archivado bajo otra forma de la misma URL ───────────────────────────────────────
const observation = (n: number, scope: string, extra: Partial<PendingPriceObservation> = {}): PendingPriceObservation => ({ id: po(n), equipmentId: 'eq', kind: 'generic', priceUSD: 999, source: 'manual', observedAt: stamp, scope, userId: user.id, ...extra });
const equipment = (id: string, name: string, server: string): SolarEquipmentItem => ({ id, type: 'panel', brand: 'X', modelSeries: 'X', displayName: name, organizationId: ORG, syncServerUrl: server, version: 1, baseVersion: 1, createdAt: stamp, updatedAt: stamp });
const project = (name: string, server: string, observationId?: string): ProjectSimulation => {
  const base = structuredClone(BENCHMARK_PROJECT) as ProjectSimulation;
  return {
    ...base, id: 'p', createdAt: stamp, updatedAt: stamp, client: { ...base.client, name }, organizationId: ORG, syncServerUrl: server, version: 3, baseVersion: 3, syncStatus: 'pending',
    specs: { ...base.specs, panels: [{ id: 'g', brandModel: 'Panel', quantity: 1, catalogItemId: 'eq', ...(observationId ? { unitPriceUSD: 999, priceSource: 'generic', genericPriceInfo: { priceUSD: 999, observedAt: stamp, observationId } } : {}) }] } as unknown as ProjectSimulation['specs'],
  };
};
const space = (server: string, scope: string, tag: string, extra: Partial<Full> = {}): Full => ({
  ...(emptyWorkspace() as Full), equipmentCatalog: [equipment('eq', `Panel ${tag}`, server), equipment('eq-igual', 'Inversor', server)],
  equipmentChanges: { eq: { scope, baseVersion: 1, revision: tag } }, projects: [project(`Propuesta ${tag}`, server)], activeProjectId: 'p', ...extra,
});
const initial = store.getState();
async function boot(active: Full, archived: Full) {
  store.setState(initial, true);
  flushSimulationStorePersistence();
  localStorage.clear();
  localStorage.setItem('solarsim-pro-storage', JSON.stringify({ state: {
    sidebarTheme: 'light', activeView: 'dashboard', ...active, workspaceScope: SCOPE, organizationWorkspaces: { [VARIANT_SCOPE]: archived },
    syncSettings: { serverUrl: PINNED, autoSyncEnabled: false, lastSyncTimestamp: null, authToken: 'token-qa', currentUser: user },
  }, version: 0 }));
  const g = globalThis as { window?: unknown };
  g.window = { location: { origin: 'file://', pathname: '/index.html' }, electronAPI: { checkForUpdates: async () => ({ success: true }) } };
  try { await store.persist.rehydrate(); } finally { delete g.window; }
  return store.getState();
}
const copyOf = <T extends { id: string }>(items: readonly T[], original: string, others: readonly string[] = []): T => {
  const copy = items.find((item) => item.id !== original && !others.includes(item.id) && /\(copia local\)$/.test((item as Row).displayName ?? (item as Row).client?.name ?? ''));
  assert.ok(copy, 'falta la copia');
  return copy;
};
const reset = () => { table.clear(); sent.length = 0; };

// ── 1. Recibo perdido → fusión → sincronización ──────────────────────────────────────────────────────────────────────
{
  reset();
  // Una cadena entera: el precio de la propuesta, el genérico que salió de él y lo que los nombra.
  const proposalPrice = observation(1, VARIANT_SCOPE, { kind: 'observation', source: 'proposal', projectId: 'p', originalCurrency: 'USD', originalPrice: 999 });
  const generic = observation(2, VARIANT_SCOPE, { source: 'proposal', derivedFromId: po(1) });
  const untouched = observation(3, VARIANT_SCOPE, { equipmentId: 'eq-igual', priceUSD: 50 });
  const queue = [proposalPrice, generic, untouched];
  await received(queue);
  const build = () => [
    space(PINNED, SCOPE, 'A'),
    space(VARIANT, VARIANT_SCOPE, 'B', {
      projects: [project('Propuesta B', VARIANT, po(2))], pricePending: { observations: queue, voids: [] }, proposalPriceLive: { 'p|eq': po(1) },
      agentActivity: [{ id: 'act', at: stamp, source: 'app-assistant', tool: 'x', kind: 'guarded', targetType: 'equipment', targetId: 'eq', title: 'B', changes: [], status: 'applied', undo: { before: {}, afterFingerprint: 'x', priceObservationIds: [po(2)] } }] as unknown as Full['agentActivity'],
    }),
  ] as const;

  let state = await boot(...build());
  const copy = copyOf(state.equipmentCatalog, 'eq');
  const copiedProject = copyOf(state.projects, 'p');
  const pending = state.pricePending.observations;
  assert.equal(effectiveGenericPrice(state, copy.id)?.priceUSD, 999, 'tras fusionar, la copia tiene su precio');
  const [movedPrice, movedGeneric, same] = pending;
  assert.deepEqual([movedPrice.equipmentId, movedPrice.projectId, movedGeneric.equipmentId], [copy.id, copiedProject.id, copy.id]);
  assert.ok(movedPrice.id !== po(1) && movedGeneric.id !== po(2), 'con otro equipo o propuesta, el registro es otro: id nuevo');
  assert.ok(pending.every((entry) => isObservationId(entry.id)));
  assert.deepEqual(same, { ...untouched, scope: SCOPE }, 'el que se reenvía igual conserva su id');
  // Todo lo que los nombraba los sigue.
  assert.equal(movedGeneric.derivedFromId, movedPrice.id, 'derivado');
  assert.deepEqual(state.proposalPriceLive, { [`${copiedProject.id}|${copy.id}`]: movedPrice.id }, 'registro vivo de la propuesta');
  assert.equal(copiedProject.specs.panels![0].genericPriceInfo?.observationId, movedGeneric.id, 'precio genérico copiado en la propuesta');
  assert.deepEqual(state.agentActivity[0].undo?.priceObservationIds, [movedGeneric.id], 'deshacer del asistente');

  // Repetir la migración (el guardado no llegó al disco) da exactamente los mismos registros.
  state = await boot(...build());
  assert.deepEqual(state.pricePending.observations, pending, 'ids deterministas');

  assert.deepEqual(await state.syncPriceObservations(), { status: 'ok' });
  state = store.getState();
  assert.deepEqual(sent, [{ id: movedPrice.id, status: 'created' }, { id: movedGeneric.id, status: 'created' }, { id: po(3), status: 'duplicate' }]);
  assert.deepEqual(state.pricePending, { observations: [], voids: [] }, 'cola vacía porque llegó, no porque se descartó');
  assert.equal(effectiveGenericPrice(state, copy.id)?.priceUSD, 999, 'el precio de la copia sobrevive a la sincronización');
  assert.equal(state.genericPrices[copy.id]?.observationId, movedGeneric.id, 'y lo confirma el servidor');
  assert.equal(table.get(movedGeneric.id)?.derived_from_id, movedPrice.id);
  assert.equal(table.get(po(2))?.equipment_id, 'eq', 'lo que el servidor ya tenía no cambia');

  // Cierre antes de guardar, con el envío ya hecho: la migración se repite y el reenvío es un duplicado.
  sent.length = 0;
  state = await boot(...build());
  assert.deepEqual(await state.syncPriceObservations(), { status: 'ok' });
  assert.deepEqual(sent.map((r) => r.status), ['duplicate', 'duplicate', 'duplicate']);
  assert.equal(effectiveGenericPrice(store.getState(), copy.id)?.priceUSD, 999);
}

// ── 2. El mismo registro en la cola de los dos espacios: cada equipo se queda con el suyo ────────────────────────────
{
  reset();
  await received([observation(1, SCOPE)]);
  let state = await boot(
    space(PINNED, SCOPE, 'A', { pricePending: { observations: [observation(1, SCOPE)], voids: [] } }),
    space(VARIANT, VARIANT_SCOPE, 'B', { pricePending: { observations: [observation(1, VARIANT_SCOPE)], voids: [] } }),
  );
  const copy = copyOf(state.equipmentCatalog, 'eq');
  assert.deepEqual(await state.syncPriceObservations(), { status: 'ok' });
  state = store.getState();
  assert.deepEqual(sent.map((r) => r.status), ['duplicate', 'created']);
  assert.deepEqual(['eq', copy.id].map((id) => effectiveGenericPrice(state, id)?.priceUSD), [999, 999]);
}

// ── 3. Registro anulado antes de enviarse ────────────────────────────────────────────────────────────────────────────
for (const arrived of [true, false]) {
  // Nadie lo usa ya: se reenvía tal cual con su anulación. Con otro id, la anulación del original no encontraría su registro
  // si nunca llegó (la cola no se vaciaría) o lo dejaría vigente en el servidor si llegó.
  reset();
  if (arrived) await received([observation(1, VARIANT_SCOPE)]);
  const build = () => [space(PINNED, SCOPE, 'A'), space(VARIANT, VARIANT_SCOPE, 'B', { pricePending: { observations: [observation(1, VARIANT_SCOPE), observation(2, VARIANT_SCOPE, { priceUSD: 777 })], voids: [{ id: po(1), scope: VARIANT_SCOPE, userId: user.id }] } })] as const;
  let state = await boot(...build());
  const copy = copyOf(state.equipmentCatalog, 'eq');
  assert.equal(effectiveGenericPrice(state, copy.id)?.priceUSD, 777);
  assert.deepEqual(await state.syncPriceObservations(), { status: 'ok' });
  state = store.getState();
  assert.deepEqual(state.pricePending, { observations: [], voids: [] }, `cola vacía (${arrived ? 'recibo perdido' : 'nunca llegó'})`);
  assert.ok(table.get(po(1))?.voided_at, 'anulado en el servidor');
  assert.deepEqual([effectiveGenericPrice(state, copy.id)?.priceUSD, effectiveGenericPrice(state, 'eq')], [777, null], 'el anulado no vuelve en ningún equipo');
}

store.setState(initial, true);
localStorage.clear();
console.log('PASS: un precio con el recibo perdido sobrevive a la fusión de espacios y llega al servidor.');
process.exit(0);
