// QA con modelo real del PR #318 (Q5): cuando un fallo de escritura no se recupera, la tarjeta de error que ve el USUARIO no
// enseña el texto pensado para el modelo («rates.energyCostPerKWh: … reenvía ese valor o usa currency "DOP"»). La pista sigue
// en el resultado de la herramienta, que es lo que lee el modelo.
import assert from 'node:assert/strict';
import { useSimulationStore } from '../store/useSimulationStore';
import { BENCHMARK_PROJECT } from '../engine/referenceCase';
import { assistantOwner } from '../features/assistant/tools';
import { executeAssistantToolset } from '../features/agentTools/appAssistant/toolset';
import { responseForModel } from '../features/agentTools/appAssistant/modelView';
import { changeCardInputFromResponse, buildChangeCardView } from '../features/assistantFeedback/changeCardModel';
import { offerCatalog, resetEvalStore } from './support/assistantHarness';

const project = structuredClone(BENCHMARK_PROJECT);
project.id = 'tarjeta-error';
project.syncStatus = 'local_only';
project.specs.dopExchangeRate = 61.1;
resetEvalStore({ catalog: offerCatalog(), projects: [project], view: 'simulator' });
useSimulationStore.setState({ activeProjectId: project.id });

const response = await executeAssistantToolset(
  { name: 'edit_proposal', args: { proposalId: project.id, ops: [{ op: 'set', path: 'rates.energyCostPerKWh', valueJson: '14.85' }, { op: 'set', path: 'contactPhone', valueJson: '"829-877-7205"' }] } },
  { source: 'app-assistant', owner: assistantOwner(), turnId: 'tarjeta-error', callId: 'e-1' },
);
assert.equal(response.status, 'error');

// El modelo: la ruta, la conversión ya hecha y la ruta sugerida, sin el texto de la tarjeta (bytes que no necesita).
const forModel = responseForModel(response);
assert.match(forModel.error!.message, /rates\.energyCostPerKWh: .*fuera de rango.*¿Está en RD\$\? Con la tasa 61\.1 serían US\$ 0\.243: reenvía ese valor o usa currency "DOP"\./);
assert.match(forModel.error!.message, /¿Quisiste decir client\.contactPhone\?/);
assert.ok(forModel.error!.errors?.some((e) => e.path === 'rates.energyCostPerKWh' && /currency "DOP"/.test(e.message)));
assert.equal('userMessage' in forModel.error!, false);

// La tarjeta: el mensaje humano, sin rutas del registro, nombres de argumentos ni instrucciones de reenvío.
const card = changeCardInputFromResponse(response, { title: 'Editar' })!;
assert.equal(card.status, 'error');
const shown = buildChangeCardView(card).error ?? '';
assert.match(shown, /Precio kWh.*fuera de rango.*recibió 14\.85/);
assert.doesNotMatch(shown, /currency|reenvía|rates\.energyCostPerKWh|¿Quisiste decir|client\.contactPhone|valueJson|ops\[/);

// Un error sin lista (herramienta que falla de otro modo) se muestra como siempre.
const missing = await executeAssistantToolset({ name: 'edit_proposal', args: { proposalId: 'no-existe', ops: [{ op: 'set_margin_pct', pct: 30 }] } }, { source: 'app-assistant', owner: assistantOwner(), turnId: 'tarjeta-error', callId: 'e-2' });
assert.equal(missing.status, 'error');
assert.equal(buildChangeCardView(changeCardInputFromResponse(missing, { title: 'Editar' })!).error, missing.error!.message);

console.log('PASS: la tarjeta de error enseña el mensaje humano; la pista de corrección va solo en el resultado que lee el modelo.');
