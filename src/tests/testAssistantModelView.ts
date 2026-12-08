/**
 * Vista del modelo de una respuesta de herramienta (C7): sin tarjetas ni contabilidad interna de los grupos de equipos; la
 * respuesta completa, que arma la tarjeta de cambios, no se toca.
 *
 * Run with: npx tsx src/tests/testAssistantModelView.ts
 */
import assert from 'node:assert/strict';
import { useSimulationStore } from '../store/useSimulationStore';
import { BENCHMARK_PROJECT } from '../engine/referenceCase';
import { assistantOwner } from '../features/assistant/tools';
import { executeAssistantToolset } from '../features/agentTools/appAssistant/toolset';
import { isBookkeepingPath, responseForModel } from '../features/agentTools/appAssistant/modelView';
import { changeCardInputFromResponse } from '../features/assistantFeedback/changeCardModel';
import { frOf, lastAssistant, newEvalSession, offerCatalog, resetEvalStore } from './support/assistantHarness';
import { ScriptedLlm } from './support/scriptedLlm';

const project = structuredClone(BENCHMARK_PROJECT);
project.id = 'vista-modelo';
project.syncStatus = 'local_only';
resetEvalStore({ catalog: offerCatalog(), projects: [project], view: 'simulator' });
useSimulationStore.setState({ activeProjectId: project.id });
const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;
const call = (name: string, args: Record<string, unknown>, callId: string) =>
  executeAssistantToolset({ name, args }, { source: 'app-assistant', owner: assistantOwner(), turnId: 'vista-modelo', callId });

// «El proveedor más barato» escribe precio, procedencia y proveedor en cada grupo.
const response = await call('edit_proposal', { proposalId: project.id, ops: [{ op: 'best_supplier' }] }, 'c-1');
assert.equal(response.status, 'applied', JSON.stringify(response.error ?? response.warnings));
const before = structuredClone(response);
const hidden = response.changes.filter((change) => isBookkeepingPath(change.path));
assert.ok(
  hidden.some((change) => change.path.endsWith('.selectedSupplierInfo')) && hidden.some((change) => change.path.endsWith('.priceSource')),
  'el lote escribe contabilidad interna',
);

const forModel = responseForModel(response);
assert.equal('cards' in forModel, false, 'las tarjetas son de la interfaz');
assert.deepEqual(forModel.changes, response.changes.filter((change) => !isBookkeepingPath(change.path)));
assert.ok(forModel.changes.some((change) => change.path === 'specs.panels[0].unitPriceUSD'), 'el precio que cambió sí llega');
// Nada se pierde: el resumen ya dice de dónde salió el precio y de qué proveedor.
const panel = forModel.proposal?.equipment.panels[0];
assert.equal(panel?.priceSource, 'supplier');
assert.ok(panel?.supplierName && panel.unitPriceUSD !== undefined);
const { cards: _cards, ...whole } = response;
console.log(`edit_proposal (best_supplier): ${bytes(whole)} → ${bytes(forModel)} bytes para el modelo.`);
assert.ok(bytes(forModel) < bytes(whole) - 800);

// La respuesta original no se muta: la tarjeta de cambios conserva todas las filas.
assert.deepEqual(response, before);
assert.equal(changeCardInputFromResponse(response)?.changes.length, response.changes.length);

// Solo esas cuatro hojas de un grupo; un precio, una cantidad o un campo de otro sitio no son contabilidad.
for (const path of ['specs.panels[0].id', 'specs.inverters[2].priceSource', 'specs.batteries[0].genericPriceInfo', 'specs.panels[11].selectedSupplierInfo'])
  assert.ok(isBookkeepingPath(path), path);
for (const path of ['specs.panels[0].unitPriceUSD', 'specs.panels[0].count', 'specs.panels', 'financials.customItems[0].id', 'specs.pricingMode'])
  assert.ok(!isBookkeepingPath(path), path);
// Sin nada que quitar, la misma lista (sin copia).
const plain = await call('get_proposal_state', { proposalId: project.id }, 'c-2');
assert.equal(responseForModel(plain).changes, plain.changes);

// En la sesión (C7 conectado): el modelo recibe la vista recortada y la tarjeta de cambios de la interfaz, la respuesta completa.
{
  const fresh = structuredClone(BENCHMARK_PROJECT);
  fresh.id = 'vista-modelo-sesion';
  fresh.syncStatus = 'local_only';
  resetEvalStore({ catalog: offerCatalog(), projects: [fresh], view: 'simulator' });
  useSimulationStore.setState({ activeProjectId: fresh.id });
  const llm = new ScriptedLlm();
  const session = newEvalSession(llm);
  llm.push(
    { functionCalls: [{ id: 'm1', name: 'edit_proposal', args: { proposalId: fresh.id, ops: [{ op: 'best_supplier' }] } }] },
    (sent) => {
      const { response: seen } = frOf(sent);
      assert.equal(seen.status, 'applied', JSON.stringify(seen.error));
      assert.equal('cards' in seen, false, 'sin tarjetas');
      assert.ok(seen.changes.length > 0 && seen.changes.every((change: { path: string }) => !isBookkeepingPath(change.path)), 'sin contabilidad interna');
      assert.ok(seen.proposal?.equipment.panels[0].supplierName, 'con el resumen vivo');
      assert.ok(seen.appContext, 'y el contexto de la app');
      return { text: 'Listo.' };
    },
  );
  await session.send('Usa el proveedor más barato');
  llm.assertDone();
  const card = lastAssistant(session).changeCards?.[0]?.input;
  assert.ok(card?.changes.some((change) => isBookkeepingPath(change.path)), 'la tarjeta de la interfaz conserva todas las filas');
}

console.log('PASS: vista del modelo: sin tarjetas ni contabilidad interna de los grupos; la tarjeta de cambios conserva la respuesta completa.');
