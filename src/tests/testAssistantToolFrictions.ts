// Fricciones que el propio asistente reportó (2026-12-01) al crear una propuesta desde una hoja con una batería fuera del
// catálogo y una factura en imagen:
//  1. `set` con `null` en `specs.batteries[0].catalogItemId` fallaba con «"undefined" no es un equipo del catálogo»; reemplazar la
//     lista entera exigía un `id` por fila (no documentado) y perdía los valores por defecto de la batería.
//  2. Los avisos de `edit_proposal` reflejaban el estado ANTES del `set` del precio de la hoja (genérico, «queda sin precio»).
//  3. `attach_file_to_proposal` fallaba con «Archivo no disponible» aunque `extract_invoice` leía el mismo archivo; su declaración
//     decía «Anexa un PDF» y la referencia de un turno anterior solo mencionaba extract_invoice.
import assert from 'node:assert/strict';
import { useSimulationStore } from '../store/useSimulationStore';
import { BENCHMARK_PROJECT } from '../engine/referenceCase';
import { assistantOwner } from '../features/assistant/tools';
import { executeAssistantToolset, listAssistantToolset } from '../features/agentTools/appAssistant/toolset';
import { forgetChatFiles, registerChatFile } from '../features/assistant/chatFiles';
import type { ProjectSimulation } from '../types';
import { offerCatalog, resetEvalStore } from './support/assistantHarness';

const store = useSimulationStore;
let seq = 0;
function seed(): ProjectSimulation {
  const p = structuredClone(BENCHMARK_PROJECT);
  p.id = 'friction';
  p.syncStatus = 'local_only';
  p.customization = { ...p.customization, attachedPdfs: [] };
  resetEvalStore({ catalog: offerCatalog(), projects: [p], view: 'simulator' });
  store.setState({ activeProjectId: p.id });
  return p;
}
const current = () => store.getState().projects.find((p) => p.id === 'friction')!;
const run = (name: string, args: Record<string, unknown>) =>
  executeAssistantToolset({ name, args }, { source: 'app-assistant', owner: assistantOwner(), turnId: 'friction', callId: `f-${++seq}` });
const edit = (ops: Record<string, unknown>[]) => run('edit_proposal', { proposalId: 'friction', title: 'Hoja', ops });
type Response = Awaited<ReturnType<typeof run>>;
const warningsOf = (r: Response) => JSON.stringify(r);
const why = (r: Response) => `${r.status}: ${r.error?.message ?? ''} ${JSON.stringify(r.error ?? '')}`;

// Base: una batería del catálogo con su oferta (la que la hoja cambia por una fuera del catálogo).
const withCatalogBattery = async () => {
  seed();
  const battery = offerCatalog().find((e) => e.type === 'battery')!;
  const r = await edit([{ op: 'set_storage', enabled: true, catalogItemId: battery.id, count: 2 }]);
  assert.equal(r.status, 'applied', why(r));
  assert.equal(current().specs.batteries?.[0].catalogItemId, battery.id);
  return battery;
};

// ── 1a. Soltar el catálogo con null: el grupo queda como modelo escrito a mano ───────────────────────────────────────────────
await withCatalogBattery();
let r = await edit([
  { op: 'set', path: 'specs.batteries[0].catalogItemId', valueJson: 'null' },
  { op: 'set', path: 'specs.batteries[0].brandModel', valueJson: '"Batería WeCo 12.0 kWh"' },
  { op: 'set', path: 'specs.batteries[0].capacityKWh', valueJson: '12' },
  { op: 'set', path: 'specs.batteries[0].unitPriceUSD', valueJson: '2600' },
]);
assert.equal(r.status, 'applied', `null en catalogItemId suelta el catálogo (${why(r)})`);
let battery = current().specs.batteries![0];
assert.equal(battery.catalogItemId, undefined, 'sin equipo del catálogo');
assert.equal(battery.manualModel, true, 'marcado como modelo escrito a mano (el resolvedor no lo vuelve a enlazar)');
assert.deepEqual([battery.brandModel, battery.capacityKWh, battery.unitPriceUSD, battery.priceSource], ['Batería WeCo 12.0 kWh', 12, 2600, 'manual']);
assert.equal(battery.selectedSupplierInfo, undefined, 'sin la oferta del modelo anterior');

// Solo null sobre un grupo con precio de proveedor: ese precio quedaría sin procedencia, así que se confirma (como renombrarlo).
await withCatalogBattery();
r = await edit([{ op: 'set', path: 'specs.batteries[0].catalogItemId', valueJson: 'null' }]);
assert.equal(r.status, 'pending_confirmation', `solo null sobre un grupo con precio (${why(r)})`);
// Y renombrar sin escribir el costo de la fila, también (la regla de siempre).
await withCatalogBattery();
r = await edit([{ op: 'set', path: 'specs.batteries[0].brandModel', valueJson: '"Batería WeCo 12.0 kWh"' }]);
assert.equal(r.status, 'pending_confirmation', `renombrar sin precio nuevo (${why(r)})`);

// Lo mismo cuando el lote también toca la lista con operaciones de equipos (copia de trabajo): una fila añadida y renombrada
// a mano no se queda enlazada al equipo del catálogo que le puso «+».
await withCatalogBattery();
r = await edit([
  { op: 'add_equipment', equipment: 'battery', count: 1 },
  { op: 'set', path: 'specs.batteries[1].catalogItemId', valueJson: 'null' },
  { op: 'set', path: 'specs.batteries[1].brandModel', valueJson: '"Batería WeCo 12.0 kWh"' },
  { op: 'set', path: 'specs.batteries[1].unitPriceUSD', valueJson: '2600' },
]);
assert.equal(r.status, 'applied', `fila nueva fuera del catálogo (${why(r)})`);
battery = current().specs.batteries![1];
assert.deepEqual([battery.catalogItemId, battery.manualModel, battery.brandModel, battery.priceSource], [undefined, true, 'Batería WeCo 12.0 kWh', 'manual']);
// Y solo con el nombre (sin null): renombrar a mano dentro de la copia de trabajo también suelta el catálogo, como en el dock.
await withCatalogBattery();
r = await edit([
  { op: 'add_equipment', equipment: 'battery', count: 1 },
  { op: 'set', path: 'specs.batteries[1].brandModel', valueJson: '"Batería WeCo 12.0 kWh"' },
  { op: 'set', path: 'specs.batteries[1].unitPriceUSD', valueJson: '2600' },
]);
assert.equal(r.status, 'applied', `renombrar a mano con su precio (${why(r)})`);
battery = current().specs.batteries![1];
assert.equal(battery.catalogItemId, undefined, 'renombrar a mano no deja la fila enlazada a otro equipo del catálogo');
assert.equal(battery.brandModel, 'Batería WeCo 12.0 kWh');

// El nombre sin comillas en valueJson (lo que mandó el modelo en una corrida real): en un campo de texto vale como ese texto.
await withCatalogBattery();
r = await edit([
  { op: 'set', path: 'specs.batteries[0].catalogItemId', valueJson: 'null' },
  { op: 'set', path: 'specs.batteries[0].brandModel', valueJson: 'Batería WeCo 12.0 kWh' },
  { op: 'set', path: 'specs.batteries[0].unitPriceUSD', valueJson: '2600' },
]);
assert.equal(r.status, 'applied', `texto sin comillas (${why(r)})`);
assert.equal(current().specs.batteries![0].brandModel, 'Batería WeCo 12.0 kWh');
// En un campo numérico sigue siendo un error (no se adivina un número).
r = await edit([{ op: 'set', path: 'specs.batteries[0].unitPriceUSD', valueJson: 'dos mil' }]);
assert.equal(r.status, 'error', 'un número que no es JSON sigue fallando');

// ── 1b. Reemplazar la lista entera sin id por fila: se asigna uno y la batería conserva sus valores por defecto ────────────────
await withCatalogBattery();
const before = current().specs.batteries![0];
r = await edit([{ op: 'set', path: 'specs.batteries', valueJson: JSON.stringify([{ brandModel: 'Batería WeCo 12.0 kWh', capacityKWh: 12, count: 3, unitPriceUSD: 2600 }]) }]);
assert.equal(r.status, 'applied', `la lista sin id se acepta (${why(r)})`);
battery = current().specs.batteries![0];
assert.ok(typeof battery.id === 'string' && battery.id.length > 0, 'con id');
assert.equal(battery.count, 3);
assert.equal(typeof battery.dodPct, 'number', 'con profundidad de descarga');
assert.equal(typeof battery.efficiencyPct, 'number', 'con eficiencia');
assert.ok(battery.catalogItemId === undefined || battery.catalogItemId !== before.catalogItemId, 'no hereda el equipo del catálogo anterior');
// La misma fila (mismo modelo) conserva su id y sus datos.
await withCatalogBattery();
const same = current().specs.batteries![0];
r = await edit([{ op: 'set', path: 'specs.batteries', valueJson: JSON.stringify([{ brandModel: same.brandModel, capacityKWh: same.capacityKWh, count: 4 }]) }]);
assert.equal(r.status, 'applied', why(r));
battery = current().specs.batteries![0];
assert.deepEqual([battery.id, battery.catalogItemId, battery.count, battery.dodPct], [same.id, same.catalogItemId, 4, same.dodPct], 'la misma fila conserva id y datos');

// ── 2. Avisos del estado final: el precio de la hoja escrito después de elegir el modelo los retira ────────────────────────────
seed();
r = await edit([
  { op: 'select_equipment', equipment: 'inverter', catalogItemId: 'eq-inv-luxpower-10k', count: 1 },
  { op: 'set', path: 'specs.inverters[0].unitPriceUSD', valueJson: '1650' },
]);
assert.equal(r.status, 'applied', why(r));
assert.doesNotMatch(warningsOf(r), /queda sin precio/, 'el inversor con el precio de la hoja no se avisa como sin precio');
// Sin ese precio, el aviso sigue.
seed();
r = await edit([{ op: 'select_equipment', equipment: 'inverter', catalogItemId: 'eq-inv-luxpower-10k', count: 1 }]);
assert.match(warningsOf(r), /queda sin precio/, 'sin precio, se avisa');

// ── 3. Anexar lo adjuntado en el chat ────────────────────────────────────────────────────────────────────────────────────────
const attachTool = listAssistantToolset().find((t) => t.name === 'attach_file_to_proposal')!;
assert.match(attachTool.description ?? '', /imagen|PNG|JPEG/i, 'la declaración dice que también anexa imágenes');
forgetChatFiles();
seed();
const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0));
const invoice = registerChatFile('image.png', png.buffer as ArrayBuffer);
assert.ok(invoice.id.length <= 12, `ids cortos, fáciles de copiar sin errores (${invoice.id})`);
// Un id mal copiado: el error dice qué archivos hay y con qué id.
r = await run('attach_file_to_proposal', { proposalId: 'friction', fileId: 'file-3f2a9c1e-0000', title: 'Factura' });
assert.equal(r.status, 'error');
assert.match(r.error?.message ?? '', new RegExp(`image\\.png.*${invoice.id}`), `el error lista los archivos del chat (${r.error?.message})`);
// El nombre del archivo también vale como referencia (y espera confirmación en la app).
r = await run('attach_file_to_proposal', { proposalId: 'friction', fileId: 'image.png', title: 'Factura eléctrica EDESUR' });
assert.equal(r.status, 'pending_confirmation', `por nombre (${why(r)})`);
assert.equal(useSimulationStore.getState().confirmAgentAction(r.actionId!).success, true);
r = await run('attach_file_to_proposal', { proposalId: 'friction', fileId: invoice.id, title: 'Factura (copia)' });
assert.equal(r.status, 'pending_confirmation', `por id (${why(r)})`);
assert.equal(useSimulationStore.getState().confirmAgentAction(r.actionId!).success, true);
assert.deepEqual((current().customization?.attachedPdfs ?? []).map((a) => a.title), ['Factura eléctrica EDESUR', 'Factura (copia)']);
forgetChatFiles();

console.log('PASS: catalogItemId null, lista sin id, avisos del estado final y anexar archivos del chat.');
