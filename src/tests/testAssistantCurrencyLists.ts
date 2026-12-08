// Moneda explícita donde la primera versión dejaba pasar pesos como dólares (revisión del PR #318):
//  R1. `currency: "DOP"` en descuentos y en listas enteras con montos se convierte (o se rechaza con la causa), nunca «Quita
//      currency»: obedecerlo guardaba RD$ 12.000 de grúa como US$ 12.000.
//  R2. Un precio unitario convertido conserva al menos 4 decimales y nunca queda en 0.
//  R6. Un monto que el lote YA convirtió y aun así cae fuera de rango no recibe la pista «¿Está en RD$?».
//  R7. `set_net_metering` con `currency: "USD"` no guarda dólares en un campo en pesos.
import assert from 'node:assert/strict';
import { useSimulationStore } from '../store/useSimulationStore';
import { BENCHMARK_PROJECT } from '../engine/referenceCase';
import { assistantOwner } from '../features/assistant/tools';
import { executeAssistantToolset } from '../features/agentTools/appAssistant/toolset';
import { dopToUsd } from '../domain/proposalCurrency';
import type { ProjectSimulation } from '../types';
import { offerCatalog, resetEvalStore } from './support/assistantHarness';

const store = useSimulationStore;
const ID = 'moneda-listas';
let seq = 0;
function seed(patch: (p: ProjectSimulation) => void = () => {}): ProjectSimulation {
  const p = structuredClone(BENCHMARK_PROJECT);
  p.id = ID;
  p.syncStatus = 'local_only';
  p.specs.dopExchangeRate = 61.1;
  p.financials.customItems = [];
  p.financials.customDiscounts = [];
  p.customization = { ...p.customization, attachedPdfs: [] };
  patch(p);
  resetEvalStore({ catalog: offerCatalog(), projects: [p], view: 'simulator' });
  store.setState({ activeProjectId: p.id });
  return p;
}
const current = () => store.getState().projects.find((p) => p.id === ID)!;
const run = (name: string, args: Record<string, unknown>) =>
  executeAssistantToolset({ name, args }, { source: 'app-assistant', owner: assistantOwner(), turnId: 'moneda-listas', callId: `m-${++seq}` });
const edit = (ops: Record<string, unknown>[]) => run('edit_proposal', { proposalId: ID, ops });
type Response = Awaited<ReturnType<typeof run>>;
const why = (r: Response) => `${r.status}: ${JSON.stringify(r.error ?? r.warnings)}`;
const errorAt = (r: Response, path: string, pattern: RegExp) =>
  assert.ok(r.status === 'error' && r.error?.errors?.some((e) => e.path === path && pattern.test(e.message)), `${path} ~ ${pattern}: ${why(r)}`);
const neverDropCurrency = (r: Response) => assert.doesNotMatch(JSON.stringify(r.error ?? ''), /Quita currency/, 'un campo con dinero nunca dice «Quita currency»');
const discounts = () => current().financials.customDiscounts ?? [];
const items = () => current().financials.customItems ?? [];
const fixed = { id: 'd-fijo', description: 'Cierre', type: 'fixed' as const, value: 50, target: 'general' as const };
const percent = { id: 'd-pct', description: 'Cortesía', type: 'percentage' as const, value: 5, target: 'general' as const };

// ── R1. Descuentos ───────────────────────────────────────────────────────────────────────────────────────────────────────────
// (a) Un descuento nuevo de 5.000 pesos: la app lo convierte y deja la cuenta. Sin tipo, un descuento nuevo es de monto fijo.
for (const extra of [{ discountType: 'fixed' }, {}]) {
  seed();
  const r = await edit([{ op: 'upsert_discount', description: 'Cierre', value: 5000, currency: 'DOP', ...extra }]);
  assert.equal(r.status, 'applied', why(r));
  assert.deepEqual(discounts().map((d) => [d.type, d.value]), [['fixed', 81.83]]);
  assert.ok(r.warnings.some((w) => w.includes('«Cierre»: RD$ 5,000.00 ÷ 61.1 = US$ 81.83')), JSON.stringify(r.warnings));
}
// (b) Editar el monto de uno guardado sin repetir el tipo: manda el tipo guardado.
seed((p) => { p.financials.customDiscounts = [fixed, percent]; });
let r = await edit([{ op: 'upsert_discount', id: 'd-fijo', value: 6110, currency: 'DOP' }]);
assert.equal(r.status, 'applied', why(r));
assert.equal(discounts()[0].value, 100);
// (c) Un porcentaje no es dinero: se rechaza diciendo por qué, y nada cambia.
r = await edit([{ op: 'upsert_discount', id: 'd-pct', value: 10, currency: 'DOP' }]);
errorAt(r, 'ops[0].currency', /«Cortesía» es porcentual/);
neverDropCurrency(r);
r = await edit([{ op: 'upsert_discount', description: 'Promo', discountType: 'percentage', value: 10, currency: 'DOP' }]);
errorAt(r, 'ops[0].currency', /porcentual/);
assert.deepEqual(discounts().map((d) => d.value), [100, 5]);
// Pasarlo a monto fijo en el mismo cambio sí es dinero.
r = await edit([{ op: 'upsert_discount', id: 'd-pct', discountType: 'fixed', value: 6110, currency: 'DOP' }]);
assert.equal(r.status, 'applied', why(r));
assert.deepEqual([discounts()[1].type, discounts()[1].value], ['fixed', 100]);
// (d) Lo mismo por ruta: `set` del valor de un descuento fijo se convierte; el de uno porcentual se rechaza.
seed((p) => { p.financials.customDiscounts = [fixed, percent]; });
r = await edit([{ op: 'set', path: 'financials.customDiscounts[0].value', valueJson: '6110', currency: 'DOP' }]);
assert.equal(r.status, 'applied', why(r));
assert.equal(discounts()[0].value, 100);
assert.ok(r.warnings.some((w) => w.includes('RD$ 6,110.00 ÷ 61.1 = US$ 100.00')), JSON.stringify(r.warnings));
r = await edit([{ op: 'set', path: 'financials.customDiscounts[1].value', valueJson: '10', currency: 'DOP' }]);
errorAt(r, 'ops[0].currency', /«Cortesía» es porcentual/);
neverDropCurrency(r);
assert.equal(discounts()[1].value, 5);
// El tipo que fija el propio lote manda sobre el guardado.
r = await edit([
  { op: 'set', path: 'financials.customDiscounts[1].value', valueJson: '6110', currency: 'DOP' },
  { op: 'set', path: 'financials.customDiscounts[1].type', valueJson: '"fixed"' },
]);
assert.equal(r.status, 'applied', why(r));
assert.deepEqual([discounts()[1].type, discounts()[1].value], ['fixed', 100]);

// ── R1. Listas enteras ───────────────────────────────────────────────────────────────────────────────────────────────────────
// (e) El caso de la revisión: la lista de extras con una grúa de RD$ 12.000. Antes: «no es un monto… Quita currency», y al
// obedecer, US$ 12.000 más margen en el contrato.
seed();
r = await edit([{ op: 'set', path: 'financials.customItems', currency: 'DOP', valueJson: JSON.stringify([{ id: 'grua', description: 'Grúa', quantity: 1, unit: 'UD', unitPriceUSD: 12000, exonerateITBIS: true }]) }]);
assert.equal(r.status, 'applied', why(r));
assert.equal(items()[0].unitPriceUSD, 196.3993);
assert.ok(r.warnings.some((w) => w.includes('«Grúa»: RD$ 12,000.00 ÷ 61.1 = US$ 196.3993')), JSON.stringify(r.warnings));
// (f) Una fila que ya estaba guardada y vuelve con su mismo monto está en US$: no se divide otra vez. Solo lo que el lote
// escribe (fila nueva o monto distinto) viene en la moneda indicada.
r = await edit([{ op: 'set', path: 'financials.customItems', currency: 'DOP', valueJson: JSON.stringify([
  { id: 'grua', description: 'Grúa', quantity: 1, unit: 'UD', unitPriceUSD: 196.3993, exonerateITBIS: true },
  { id: 'andamios', description: 'Andamios', quantity: 2, unit: 'UD', unitPriceUSD: 3055, exonerateITBIS: true },
]) }]);
assert.equal(r.status, 'applied', why(r));
assert.deepEqual(items().map((i) => [i.description, i.unitPriceUSD]), [['Grúa', 196.3993], ['Andamios', 50]]);
assert.equal(r.warnings.some((w) => /«Grúa»/.test(w)), false, 'la fila sin cambios no lleva cuenta');
// (g) Lista de descuentos: los de monto fijo se convierten; los porcentuales se quedan como vienen.
seed((p) => { p.financials.customDiscounts = [percent]; });
r = await edit([{ op: 'set', path: 'financials.customDiscounts', currency: 'DOP', valueJson: JSON.stringify([percent, { id: 'd-cierre', description: 'Cierre', type: 'fixed', value: 6110, target: 'general' }]) }]);
assert.equal(r.status, 'applied', why(r));
assert.deepEqual(discounts().map((d) => [d.type, d.value]), [['percentage', 5], ['fixed', 100]]);
// (h) Lista de equipos: el costo unitario de la fila que cambia.
seed();
const panels = structuredClone(current().specs.panels!);
panels[0].unitPriceUSD = 6110.5;
r = await edit([{ op: 'set', path: 'specs.panels', currency: 'DOP', valueJson: JSON.stringify(panels) }]);
assert.equal(r.status, 'applied', why(r));
assert.equal(current().specs.panels?.[0].unitPriceUSD, 100.0082);
assert.equal(current().specs.panels?.[0].count, panels[0].count, 'lo que no es dinero no se toca');
// (i) Lo que de verdad no lleva dinero sigue diciendo que se quite.
errorAt(await edit([{ op: 'set', path: 'rates.targetCoveragePct', valueJson: '90', currency: 'DOP' }]), 'ops[0].currency', /no es un monto.*Quita currency/);
errorAt(await edit([{ op: 'set_margin_pct', pct: 30, currency: 'DOP' }]), 'ops[0].currency', /currency/);

// ── R2. Redondeo de precios unitarios ────────────────────────────────────────────────────────────────────────────────────────
// 10.000 unidades a RD$ 0,25: antes US$ 0,00 cada una (el extra desaparecía del contrato).
seed();
r = await edit([{ op: 'upsert_item', description: 'Tornillos', quantity: 10000, unitPriceUSD: 0.25, currency: 'DOP' }]);
assert.equal(r.status, 'applied', why(r));
const screw = items()[0].unitPriceUSD;
assert.ok(screw > 0 && Math.abs(screw * 10000 - (0.25 / 61.1) * 10000) < 0.05, `el total no se pierde en el redondeo: ${screw}`);
assert.ok(r.warnings.some((w) => /«Tornillos»: RD\$ 0\.25 ÷ 61\.1 = US\$ 0\.004092/.test(w)), JSON.stringify(r.warnings));
// Un precio unitario lleva 4 decimales (ida y vuelta a pesos exacta); un total, 2. Nunca 0 desde un monto positivo.
assert.equal(dopToUsd(12000, 61.1, 'US$', true).amountUSD, 196.3993);
assert.equal(dopToUsd(12000, 61.1, 'US$').amountUSD, 196.4);
assert.ok(dopToUsd(0.001, 61.1, 'US$').amountUSD > 0);
assert.ok(dopToUsd(0.001, 61.1, 'US$/kWh').amountUSD > 0);
assert.equal(dopToUsd(0, 61.1, 'US$', true).amountUSD, 0);
seed();
r = await edit([{ op: 'set', path: 'specs.panels[0].unitPriceUSD', valueJson: '6110.5', currency: 'DOP' }]);
assert.equal(r.status, 'applied', why(r));
assert.equal(current().specs.panels?.[0].unitPriceUSD, 100.0082);

// ── R6. Sin segunda conversión ───────────────────────────────────────────────────────────────────────────────────────────────
// RD$ 700 por kWh ya convertidos dan US$ 11,46, fuera de rango: proponer «¿Está en RD$? serían US$ 0,19» dividiría dos veces.
seed();
r = await edit([{ op: 'set', path: 'rates.energyCostPerKWh', valueJson: '700', currency: 'DOP' }]);
errorAt(r, 'rates.energyCostPerKWh', /fuera de rango/);
assert.doesNotMatch(JSON.stringify(r.error), /¿Está en RD\$\?/);
r = await edit([{ op: 'set', path: 'financials.customItems', currency: 'DOP', valueJson: JSON.stringify([{ id: 'sub', description: 'Subestación', quantity: 1, unitPriceUSD: 20_000_000_000, exonerateITBIS: true }]) }]);
errorAt(r, 'financials.customItems[0].unitPriceUSD', /fuera de rango/);
assert.doesNotMatch(JSON.stringify(r.error), /¿Está en RD\$\?/);
// Sin currency la pista sigue: es el caso para el que existe.
r = await edit([{ op: 'set', path: 'rates.energyCostPerKWh', valueJson: '14.85' }]);
errorAt(r, 'rates.energyCostPerKWh', /¿Está en RD\$\? Con la tasa 61\.1 serían US\$ 0\.243/);

// ── R7. set_net_metering y la moneda ─────────────────────────────────────────────────────────────────────────────────────────
seed((p) => { p.rates.netMeteringRegime = 'sie007_2026'; p.rates.gridUseChargeDOPPerKWh = 2; });
r = await edit([{ op: 'set_net_metering', gridUseChargeDOPPerKWh: 0.1, currency: 'USD' }]);
errorAt(r, 'ops[0].currency', /va en RD\$\/kWh.*RD\$ 6\.11/);
assert.equal(current().rates.gridUseChargeDOPPerKWh, 2, 'los dólares no entran como pesos');
r = await edit([{ op: 'set_net_metering', gridUseChargeDOPPerKWh: 5, currency: 'DOP' }]);
assert.equal(r.status, 'applied', why(r));
assert.equal(current().rates.gridUseChargeDOPPerKWh, 5);

console.log('PASS: pesos en descuentos y listas convertidos por la app, precios unitarios sin perder el total, sin pista de segunda conversión y set_net_metering con moneda.');
