// Lote C del análisis de los registros reales del asistente (7 y 8 de diciembre de 2026): montos dictados en pesos que entraban
// como dólares y errores que no decían cómo corregirse.
//  C3. `currency: "DOP"` en `set` y `upsert_item`: la app divide entre la tasa del propio lote y lo dice con la cuenta.
//  C2. Errores accionables: un monto en US$ fuera de rango trae la conversión desde RD$ ya hecha; una ruta que no existe sugiere
//      la parecida; un resultado de error no repite el resumen de la propuesta.
//  C5. Un extra nuevo sin `exonerateITBIS` avisa de que quedó exento.
import assert from 'node:assert/strict';
import { useSimulationStore } from '../store/useSimulationStore';
import { BENCHMARK_PROJECT } from '../engine/referenceCase';
import { assistantOwner } from '../features/assistant/tools';
import { executeAssistantToolset } from '../features/agentTools/appAssistant/toolset';
import { suggestFieldPaths } from '../domain/projectFields';
import { batchDopRate, dopToUsd } from '../domain/proposalCurrency';
import type { ProjectSimulation } from '../types';
import { offerCatalog, resetEvalStore } from './support/assistantHarness';

const store = useSimulationStore;
const ID = 'lote-c';
let seq = 0;
function seed(patch: (p: ProjectSimulation) => void = () => {}, catalog = offerCatalog()): ProjectSimulation {
  const p = structuredClone(BENCHMARK_PROJECT);
  p.id = ID;
  p.syncStatus = 'local_only';
  p.specs.dopExchangeRate = 61.1;
  p.customization = { ...p.customization, attachedPdfs: [] };
  patch(p);
  resetEvalStore({ catalog, projects: [p], view: 'simulator' });
  store.setState({ activeProjectId: p.id });
  return p;
}
const current = () => store.getState().projects.find((p) => p.id === ID)!;
const run = (name: string, args: Record<string, unknown>) =>
  executeAssistantToolset({ name, args }, { source: 'app-assistant', owner: assistantOwner(), turnId: 'lote-c', callId: `c-${++seq}` });
const edit = (ops: Record<string, unknown>[], extra: Record<string, unknown> = {}) => run('edit_proposal', { proposalId: ID, ops, ...extra });
type Response = Awaited<ReturnType<typeof run>>;
const why = (r: Response) => `${r.status}: ${JSON.stringify(r.error ?? r.warnings)}`;
const errorAt = (r: Response, path: string, pattern: RegExp) =>
  assert.ok(r.status === 'error' && r.error?.errors?.some((e) => e.path === path && pattern.test(e.message)), `${path} ~ ${pattern}: ${why(r)}`);
const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;

// ── C3. Moneda explícita: la app convierte con la tasa del lote ──────────────────────────────────────────────────────────────
// (a) 23 pesos por kWh con la tasa 61,1 de la propuesta: 0,3764 US$/kWh, con la cuenta en el aviso.
seed();
let r = await edit([{ op: 'set', path: 'rates.energyCostPerKWh', valueJson: '23', currency: 'DOP' }]);
assert.equal(r.status, 'applied', why(r));
assert.equal(current().rates.energyCostPerKWh, 0.3764);
assert.ok(r.warnings.some((w) => w.includes('RD$ 23.00 ÷ 61.1 = US$ 0.3764 por kWh')), `la cuenta en el aviso: ${JSON.stringify(r.warnings)}`);
assert.deepEqual(r.proposal?.energyPrice, { usdPerKWh: 0.3764, dopPerKWh: 23, source: 'manual' }, 'y el resumen lo confirma en las dos monedas');

// (b) Si el lote fija la tasa, se usa esa, vaya antes o después del monto.
const rateOp = { op: 'set', path: 'specs.dopExchangeRate', valueJson: '60' };
const priceOp = { op: 'set', path: 'rates.energyCostPerKWh', valueJson: '23', currency: 'DOP' };
for (const ops of [[rateOp, priceOp], [priceOp, rateOp]]) {
  seed();
  r = await edit(ops);
  assert.equal(r.status, 'applied', why(r));
  assert.equal(current().rates.energyCostPerKWh, 0.3833, `tasa del lote, en cualquier orden (${ops[0].path} primero)`);
  assert.ok(r.warnings.some((w) => w.includes('RD$ 23.00 ÷ 60 = US$ 0.3833 por kWh')), JSON.stringify(r.warnings));
}

// (c) Sobre algo que no es dinero se rechaza, y nada se escribe.
seed();
r = await edit([{ op: 'set', path: 'rates.targetCoveragePct', valueJson: '90', currency: 'DOP' }]);
errorAt(r, 'ops[0].currency', /solo convierte montos en US\$.*Cobertura objetivo.*%/);
assert.equal(current().rates.targetCoveragePct, BENCHMARK_PROJECT.rates.targetCoveragePct);
// La tasa no es dinero. Una lista con montos sí lo lleva: se convierte fila a fila y nunca pide quitar currency (obedecerlo
// guardaba los pesos como dólares; `testAssistantCurrencyLists`).
assert.doesNotMatch(JSON.stringify(await edit([{ op: 'set', path: 'financials.customItems', valueJson: '[]', currency: 'DOP' }])), /Quita currency|no es un monto/);
errorAt(await edit([{ op: 'set', path: 'specs.dopExchangeRate', valueJson: '61.1', currency: 'DOP' }]), 'ops[0].currency', /no es un monto/);
// Una moneda que no existe.
assert.equal((await edit([{ op: 'set', path: 'rates.energyCostPerKWh', valueJson: '0.2', currency: 'EUR' }])).status, 'error');
// Un descuento de 5.000 pesos nunca entra como US$ 5.000: la app lo convierte.
r = await edit([{ op: 'upsert_discount', description: 'Cierre', discountType: 'fixed', value: 5000, currency: 'DOP' }]);
assert.equal(r.status, 'applied', why(r));
assert.deepEqual(current().financials.customDiscounts?.map((d) => d.value), [81.83]);
// En una operación sin monto no hay nada que convertir.
errorAt(await edit([{ op: 'set_margin_pct', pct: 30, currency: 'DOP' }]), 'ops[0].currency', /no aplica a set_margin_pct/);

// USD explícito es lo que el campo ya espera: sin conversión ni aviso.
seed();
r = await edit([{ op: 'set', path: 'rates.energyCostPerKWh', valueJson: '0.25', currency: 'USD' }]);
assert.equal(r.status, 'applied', why(r));
assert.equal(current().rates.energyCostPerKWh, 0.25);
assert.equal(r.warnings.some((w) => /÷/.test(w)), false);
// Un campo que ya va en RD$ acepta DOP tal cual; USD se rechaza con el monto en pesos.
seed((p) => { p.rates.netMeteringRegime = 'sie007_2026'; });
r = await edit([{ op: 'set', path: 'rates.annualCreditSettlementDOPPerKWh', valueJson: '5', currency: 'DOP' }]);
assert.equal(r.status, 'applied', why(r));
assert.equal(current().rates.annualCreditSettlementDOPPerKWh, 5);
errorAt(await edit([{ op: 'set', path: 'rates.annualCreditSettlementDOPPerKWh', valueJson: '0.1', currency: 'USD' }]), 'ops[0].currency', /va en RD\$\/kWh.*RD\$ 6\.11/);

// Precios unitarios (extra, mano de obra por kWp, costo de un equipo): cuatro decimales, escritos con dos si no hacen falta más.
seed();
r = await edit([
  { op: 'upsert_item', description: 'Transporte', quantity: 1, unitPriceUSD: 12000, currency: 'DOP' },
  { op: 'set', path: 'specs.installationUnitPriceUSD', valueJson: '8554', currency: 'DOP' },
  { op: 'select_equipment', equipment: 'panel', catalogItemId: 'eq-mod-cs-620', count: 20 },
  { op: 'set', path: 'specs.panels[0].unitPriceUSD', valueJson: '6110', currency: 'DOP' },
]);
assert.equal(r.status, 'applied', why(r));
assert.equal(current().financials.customItems?.find((i) => i.description === 'Transporte')?.unitPriceUSD, 196.3993);
assert.equal(current().specs.installationUnitPriceUSD, 140);
assert.deepEqual([current().specs.panels?.[0].unitPriceUSD, current().specs.panels?.[0].priceSource], [100, 'manual'], 'el costo en pesos de una fila elegida en el mismo lote');
assert.ok(r.warnings.some((w) => w.includes('«Transporte»: RD$ 12,000.00 ÷ 61.1 = US$ 196.3993')), JSON.stringify(r.warnings));
assert.ok(r.warnings.some((w) => w.includes('RD$ 8,554.00 ÷ 61.1 = US$ 140.00 por kWp')), JSON.stringify(r.warnings));
// Editar un extra existente sin tocar su precio ignora la moneda.
const transportId = current().financials.customItems!.find((i) => i.description === 'Transporte')!.id;
r = await edit([{ op: 'upsert_item', id: transportId, description: 'Transporte y grúa', currency: 'DOP' }]);
assert.equal(r.status, 'applied', why(r));
assert.equal(current().financials.customItems?.find((i) => i.id === transportId)?.unitPriceUSD, 196.3993);

// La cuenta, sola: redondeo a 4 decimales en precios por unidad y a 2 en totales; la tasa del lote manda sobre la guardada.
assert.deepEqual(dopToUsd(14.85, 61.1, 'US$/kWh'), { amountUSD: 0.243, account: 'RD$ 14.85 ÷ 61.1 = US$ 0.2430 por kWh' });
assert.equal(dopToUsd(767_000, 61.1, 'US$').amountUSD, 12553.19);
assert.equal(batchDopRate(current(), []), 61.1);
assert.equal(batchDopRate(current(), [{ path: 'specs.dopExchangeRate', value: 58.5 }]), 58.5);

// ── C2. Errores accionables ──────────────────────────────────────────────────────────────────────────────────────────────────
// (d) El caso del registro: 14,85 (pesos) a un campo en US$ con tope 10, y la tasa 61,1 en el mismo lote (la propuesta tenía 60).
seed((p) => { p.specs.dopExchangeRate = 60; });
const before = JSON.stringify(current());
r = await edit([
  { op: 'set', path: 'specs.dopExchangeRate', valueJson: '61.1' },
  { op: 'set', path: 'rates.energyCostPerKWh', valueJson: '14.85' },
  { op: 'set', path: 'contactPhone', valueJson: '"829-877-7205"' },
]);
assert.equal(r.status, 'error');
errorAt(r, 'rates.energyCostPerKWh', /fuera de rango.*recibió 14\.85\. ¿Está en RD\$\? Con la tasa 61\.1 serían US\$ 0\.243: reenvía ese valor o usa currency "DOP"\./);
assert.match(r.error!.message, /0\.243/, 'también en el mensaje que lee el modelo');
// (e) La ruta que no existe sugiere la editable que se parece.
errorAt(r, 'contactPhone', /no existe.*¿Quisiste decir client\.contactPhone\?/);
assert.equal(JSON.stringify(current()), before, 'todo o nada');
// Un resultado de error no repite el resumen de la propuesta (nada cambió), pero dice de cuál se trata.
assert.equal(r.proposal, null);
assert.equal(r.proposalId, ID);
assert.ok(bytes(r) < 1_500, `un error ocupa ${bytes(r)} bytes`);
// Un valor fuera de rango que tampoco cabe en pesos no lleva pista; un campo que no es dinero, tampoco.
r = await edit([{ op: 'set', path: 'rates.energyCostPerKWh', valueJson: '900' }, { op: 'set', path: 'rates.targetCoveragePct', valueJson: '9999' }]);
assert.equal(r.status, 'error');
assert.doesNotMatch(r.error!.message, /RD\$/);
// Sugerencias de ruta: por el nombre del campo, por parecido y con el índice que se pidió; nada si no se parece a nada.
assert.deepEqual(suggestFieldPaths('contactPhone'), ['client.contactPhone']);
assert.deepEqual(suggestFieldPaths('client.phone'), ['client.contactPhone']);
assert.deepEqual(suggestFieldPaths('rates.energyCostPerKwh'), ['rates.energyCostPerKWh']);
assert.deepEqual(suggestFieldPaths('specs.panels[1].price'), ['specs.panels[1].unitPriceUSD']);
assert.deepEqual(suggestFieldPaths('specs.laborCost'), []);
assert.ok(suggestFieldPaths('unitPriceUSD').length <= 3, 'acotado');
assert.deepEqual(suggestFieldPaths('priceSource'), [], 'lo de solo lectura no se sugiere');

// ── C5. Un extra nuevo sin exonerateITBIS avisa de cómo quedó ────────────────────────────────────────────────────────────────
seed();
r = await edit([{ op: 'upsert_item', description: 'Comisión', quantity: 1, unitPriceUSD: 3000 }]);
assert.equal(r.status, 'applied', why(r));
assert.equal(current().financials.customItems?.[0].exonerateITBIS, true, 'el valor por defecto no cambia');
assert.ok(r.warnings.some((w) => /«Comisión» quedó exento de ITBIS.*exonerateITBIS false/.test(w)), JSON.stringify(r.warnings));
assert.equal(r.proposal?.customItems[0].exonerateITBIS, true);
// Dicho de forma expresa, o al editar uno que ya existe, no hay aviso.
const commissionId = current().financials.customItems![0].id;
r = await edit([
  { op: 'upsert_item', description: 'Grúa', quantity: 1, unitPriceUSD: 200, exonerateITBIS: false },
  { op: 'upsert_item', id: commissionId, unitPriceUSD: 3500 },
]);
assert.equal(r.status, 'applied', why(r));
assert.equal(r.warnings.some((w) => /exento de ITBIS/.test(w)), false, JSON.stringify(r.warnings));
assert.deepEqual(r.proposal?.customItems.map((i) => [i.description, i.exonerateITBIS]), [['Comisión', true], ['Grúa', false]]);

console.log('PASS: moneda explícita con conversión en la app, errores accionables (conversión hecha, ruta sugerida, sin resumen) y aviso de ITBIS de un extra nuevo.');
