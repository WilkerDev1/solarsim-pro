// Un fallo de herramienta que el modelo reintenta con éxito en el mismo turno NO es un fallo del turno: no aparece en
// «Sin completar», no deja tarjeta de error y el paso se lee «reintentado». Un fallo sin reintento con éxito (u otro destino,
// u otra herramienta) sí sigue contando. El fallo se conserva en el estado del turno (registro exportable).
import assert from 'node:assert/strict';
import {
  initialTurnState, recoveredToolCalls, reduceTurnEvents, type AssistantTurnEvent,
} from '../features/agentTools/appAssistant/turnEvents';
import { turnChangeCards } from '../features/assistant/panelState';
import { turnSteps } from '../features/assistant/components/AssistantTurnDetails';
import type { SessionAssistantMessage } from '../features/assistant/session/assistantSession';

const failed = (callId: string, name: string, args: Record<string, unknown>): AssistantTurnEvent[] => [
  { type: 'tool_call_started', callId, name, args },
  { type: 'tool_call_finished', callId, name, status: 'error', changes: [], error: { code: 'invalid_operations', message: 'ops[0].path: ruta desconocida.' } },
  { type: 'recoverable_error', callId, code: 'invalid_operations', message: 'ops[0].path: ruta desconocida.' },
];
const done = (callId: string, name: string, args: Record<string, unknown>, status: 'ok' | 'applied' | 'pending_confirmation' = 'applied'): AssistantTurnEvent[] => [
  { type: 'tool_call_started', callId, name, args },
  { type: 'tool_call_finished', callId, name, status, ...(typeof args.proposalId === 'string' ? { proposalId: args.proposalId } : {}), changes: [] },
];
const finish: AssistantTurnEvent = { type: 'turn_finished', summary: {} };
const run = (...events: AssistantTurnEvent[][]) => reduceTurnEvents(initialTurnState('t'), [...events.flat(), finish]);

// 1. Falla y el reintento (misma herramienta, misma propuesta) se aplica: no queda como fallo.
{
  const turn = run(failed('c0', 'edit_proposal', { proposalId: 'p1' }), done('c1', 'edit_proposal', { proposalId: 'p1' }));
  assert.deepEqual(recoveredToolCalls(turn), ['c0']);
  assert.deepEqual(turn.summary?.failedTools, [], 'el reintento con éxito borra el «sin completar»');
  assert.equal(turn.tools.c0.status, 'error', 'el fallo se conserva en el estado (registro)');
  assert.deepEqual(turn.tools.c0.args, { proposalId: 'p1' }, 'con sus argumentos');
  assert.equal(turn.errors.length, 1, 'y en los errores del turno');
}
// 2. Una confirmación pendiente o una consulta también cuentan como reintento con éxito.
assert.deepEqual(run(failed('c0', 'set_proposal_status', { id: 'p1' }), done('c1', 'set_proposal_status', { id: 'p1' }, 'pending_confirmation')).summary?.failedTools, []);
assert.deepEqual(run(failed('c0', 'search_equipment', { query: 'x' }), done('c1', 'search_equipment', { query: 'y' }, 'ok')).summary?.failedTools, []);
// 3. Sin reintento con éxito, con otro destino, con otra herramienta o si el éxito fue ANTES del fallo: sigue siendo un fallo.
assert.deepEqual(run(failed('c0', 'edit_proposal', { proposalId: 'p1' })).summary?.failedTools, ['edit_proposal']);
assert.deepEqual(run(failed('c0', 'edit_proposal', { proposalId: 'p1' }), failed('c1', 'edit_proposal', { proposalId: 'p1' })).summary?.failedTools, ['edit_proposal']);
assert.deepEqual(run(failed('c0', 'edit_proposal', { proposalId: 'p2' }), done('c1', 'edit_proposal', { proposalId: 'p1' })).summary?.failedTools, ['edit_proposal'], 'otra propuesta no lo recupera');
assert.deepEqual(run(failed('c0', 'edit_proposal', { proposalId: 'p1' }), done('c1', 'get_proposal_state', { proposalId: 'p1' }, 'ok')).summary?.failedTools, ['edit_proposal'], 'otra herramienta no lo recupera');
assert.deepEqual(run(done('c0', 'edit_proposal', { proposalId: 'p1' }), failed('c1', 'edit_proposal', { proposalId: 'p1' })).summary?.failedTools, ['edit_proposal'], 'un éxito anterior no tapa un fallo posterior');
// 3b. Revisión de Codex (#275): otra edición sobre la misma propuesta que toca OTRA parte no recupera el fallo; la que toca
// la misma parte (aunque cambie de operación o de ruta), sí.
{
  const ops = (...list: Record<string, unknown>[]) => ({ proposalId: 'p1', ops: list });
  const coverage = ops({ op: 'set', path: 'rates.coberturaInexistente', valueJson: '85' });
  assert.deepEqual(run(failed('c0', 'edit_proposal', coverage), done('c1', 'edit_proposal', ops({ op: 'set', path: 'client.name', valueJson: '"Ana"' }))).summary?.failedTools, ['edit_proposal'], 'cambiar el cliente no recupera un fallo de tarifas');
  assert.deepEqual(run(failed('c0', 'edit_proposal', coverage), done('c1', 'edit_proposal', ops({ op: 'set', path: 'rates.targetCoveragePct', valueJson: '85' }))).summary?.failedTools, []);
  const pick = ops({ op: 'select_equipment', equipment: 'inverter', catalogItemId: 'no-existe' });
  assert.deepEqual(run(failed('c0', 'edit_proposal', pick), done('c1', 'edit_proposal', ops({ op: 'set', path: 'specs.inverters[0].brandModel', valueJson: '"X"' }))).summary?.failedTools, [], 'mismo equipo por otra operación');
  assert.deepEqual(run(failed('c0', 'edit_proposal', pick), done('c1', 'edit_proposal', ops({ op: 'select_equipment', equipment: 'panel', catalogItemId: 'p' }))).summary?.failedTools, ['edit_proposal']);
  assert.deepEqual(run(failed('c0', 'edit_proposal', ops({ op: 'set_storage', enabled: true })), done('c1', 'edit_proposal', ops({ op: 'add_equipment', equipment: 'battery' }, { op: 'set_margin_pct', pct: 30 }))).summary?.failedTools, []);
}
// 3c. Revisión de Codex (#277): un lote es atómico; si el reintento solo hace una parte, el fallo sigue contando.
{
  const ops = (...list: Record<string, unknown>[]) => ({ proposalId: 'p1', ops: list });
  const both = ops({ op: 'set', path: 'rates.targetCoveragePct', valueJson: '90' }, { op: 'set_storage', enabled: true });
  assert.deepEqual(run(failed('c0', 'edit_proposal', both), done('c1', 'edit_proposal', ops({ op: 'set_storage', enabled: true }))).summary?.failedTools, ['edit_proposal'], 'solo las baterías no recuperan la cobertura');
  assert.deepEqual(run(failed('c0', 'edit_proposal', both), done('c1', 'edit_proposal', ops({ op: 'set_storage', enabled: true }, { op: 'set', path: 'rates.targetCoveragePct', valueJson: '90' }))).summary?.failedTools, []);
}
// 4. Dos fallos y luego un éxito: los dos quedan recuperados.
assert.deepEqual(recoveredToolCalls(run(failed('c0', 'edit_proposal', { proposalId: 'p1' }), failed('c1', 'edit_proposal', { proposalId: 'p1' }), done('c2', 'edit_proposal', { proposalId: 'p1' }))), ['c0', 'c1']);

// 5. El panel: la tarjeta de error del intento fallido no se pinta; la del reintento sí. El paso se lee «reintentado».
{
  const turn = run(failed('c0', 'edit_proposal', { proposalId: 'p1' }), done('c1', 'edit_proposal', { proposalId: 'p1' }));
  const message = {
    id: 't', role: 'assistant', liveText: '', turn,
    changeCards: [
      { callId: 'c0', input: { status: 'error', title: 'Editar', changes: [], error: { code: 'invalid_operations', message: 'ruta desconocida' } } },
      { callId: 'c1', input: { status: 'applied', title: 'Editar', changes: [], activityId: 'a1' } },
    ],
  } satisfies SessionAssistantMessage;
  assert.deepEqual(turnChangeCards(message).map((c) => c.callId), ['c1'], 'sin la tarjeta del fallo ya reintentado');
  assert.deepEqual(turnSteps(message), ['Editar propuesta (reintentado)', 'Editar propuesta']);
  // Sin reintento con éxito la tarjeta de error se queda.
  const alone = { ...message, turn: run(failed('c0', 'edit_proposal', { proposalId: 'p1' })), changeCards: [message.changeCards[0]] } satisfies SessionAssistantMessage;
  assert.deepEqual(turnChangeCards(alone).map((c) => c.callId), ['c0']);
  assert.deepEqual(turnSteps(alone), ['Editar propuesta (falló)']);
}

console.log('testAssistantRecoveredErrors: ok');
