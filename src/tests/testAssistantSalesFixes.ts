// Defectos que encontró la evaluación con el modelo REAL (conversaciones de vendedor, `scripts/qa/assistantEvalSalesCases.ts`):
// 1. «¿Y si le pongo 20 paneles?»: no había forma de calcular sin escribir. `edit_proposal` con `previewOnly` da el resultado
//    exacto del motor sin escritura, confirmación, actividad ni deshacer, también para una cuenta de solo lectura.
// 2. «¿Y en pesos?», «12 mil pesos de transporte»: el estado no llevaba la tasa de la propuesta.
// 3. A un LECTOR se le decía «revisa permisos, papelera o conflictos» y el asistente le aconsejaba duplicar la propuesta.
// 4. Si el PDF no se podía generar, la nota de la herramienta decía que faltaban anexos, y el asistente lo repetía (3 de 3).
import assert from 'node:assert/strict';
import { useSimulationStore } from '../store/useSimulationStore';
import { executeAssistantToolset } from '../features/agentTools/appAssistant/toolset';
import { assistantOwner } from '../features/assistant/tools';
import { engineResults, proposalStateSummary } from '../domain/proposalSnapshot';
import { changeCardInputFromResponse } from '../features/assistantFeedback/changeCardModel';
import { DEFAULT_AGENT_POLICY } from '../store/slices/agentSlice';
import { enterSyntheticOrganization, newEvalSession, projectOf, resetEvalStore, seedFreshProposal } from '../../scripts/qa/assistantEvalHarness';
import { setAssistantToolPorts } from '../features/agentTools/appAssistant/ports';
import { ScriptedLlm } from './support/scriptedLlm';

const s = () => useSimulationStore.getState();
let seq = 0;
const run = (name: string, args: Record<string, unknown>) => executeAssistantToolset({ name, args }, { source: 'app-assistant', owner: assistantOwner(), turnId: 'turn-sales', callId: `c${seq++}` });
const metrics = (value: unknown) => (value as { complete: true; metrics: { contractPriceUSD: number } }).metrics;

// ── 1. Vista previa: la cifra es la que sale al aplicar, y no queda rastro ──────────────────────────────────────────────
const OPS: Record<string, unknown>[][] = [
  [{ op: 'set', path: 'specs.panels[0].count', valueJson: '20' }],
  [{ op: 'set_margin_pct', pct: 25 }],
  [{ op: 'set_storage', enabled: true, count: 2 }],
  [{ op: 'upsert_discount', description: 'Cierre', discountType: 'fixed', value: 400 }, { op: 'set', path: 'specs.panels[0].unitPriceUSD', valueJson: '80' }],
];
for (const appAssistantProfile of ['live-edit', 'confirm', 'confirm-manual-prices'] as const) {
  for (const ops of OPS) {
    resetEvalStore({ patch: { agentPolicy: { ...DEFAULT_AGENT_POLICY, appAssistantProfile } } });
    const proposalId = await seedFreshProposal();
    const before = JSON.stringify(projectOf(proposalId));
    const activity = s().agentActivity.length;
    const undo = JSON.stringify(s().undoHistory);
    const preview = await run('edit_proposal', { proposalId, ops, previewOnly: true });
    assert.equal(preview.status, 'ok', preview.error?.message);
    assert.equal(JSON.stringify(projectOf(proposalId)), before, 'la propuesta no cambia');
    assert.equal(s().agentActivity.length, activity, 'sin actividad');
    assert.equal(s().pendingAgentActions.length, 0, 'sin nada por confirmar');
    assert.equal(JSON.stringify(s().undoHistory), undo, 'sin paso de deshacer');
    assert.ok(preview.changes.length > 0, 'con el diff');
    assert.deepEqual(preview.results.before, engineResults(projectOf(proposalId)), 'el antes es la propuesta');
    assert.equal((preview.data as { applied: boolean }).applied, false);
    assert.match((preview.data as { note: string }).note, /NO se escribió nada/);
    assert.equal(changeCardInputFromResponse(preview), null, 'sin tarjeta de «Cambios aplicados»');
    resetEvalStore();
    const twin = await seedFreshProposal();
    const done = await run('edit_proposal', { proposalId: twin, ops });
    assert.equal(done.status, 'applied', done.error?.message);
    assert.notEqual(metrics(done.results.after).contractPriceUSD, metrics(preview.results.before).contractPriceUSD);
    assert.deepEqual(preview.results.after, done.results.after, 'la vista previa es el resultado de aplicarlo');
  }
}
{
  // Los errores son los de siempre, y `previewOnly: false` escribe como siempre.
  resetEvalStore();
  const proposalId = await seedFreshProposal();
  assert.equal((await run('edit_proposal', { proposalId, previewOnly: true, ops: [{ op: 'set', path: 'rates.targetCoveragePct', valueJson: '9000' }] })).status, 'error');
  assert.equal((await run('edit_proposal', { proposalId, previewOnly: false, ops: OPS[1] })).status, 'applied');
}
{
  // Una vista previa incompleta no deja «falta…» en el resumen del turno: la propuesta real sigue completa.
  resetEvalStore();
  const proposalId = await seedFreshProposal();
  const llm = new ScriptedLlm([
    { functionCalls: [{ id: 'p', name: 'edit_proposal', args: { proposalId, previewOnly: true, ops: [{ op: 'select_equipment', equipment: 'panel', catalogItemId: 'eq-mod-cs-600' }] } }] },
    { text: 'Con ese panel faltaría su precio.' },
  ]);
  const session = newEvalSession(llm);
  await session.send('¿y si le pongo el de 600?');
  const last = session.getState().messages.at(-1)!;
  assert.ok(last.role === 'assistant');
  assert.deepEqual(last.turn.summary?.missing ?? [], [], 'nada pendiente por una pregunta');
  assert.equal(last.changeCards?.length ?? 0, 0);
}

// ── 2. La tasa efectiva de la propuesta va en su estado ─────────────────────────────────────────────────────────────────
{
  resetEvalStore();
  const proposalId = await seedFreshProposal();
  const project = projectOf(proposalId);
  assert.equal(proposalStateSummary({ ...project, specs: { ...project.specs, dopExchangeRate: 62.35 } }).pricing.dopExchangeRate, 62.35);
  const state = await run('get_proposal_state', { proposalId });
  assert.equal(state.proposal!.pricing.dopExchangeRate, project.specs.dopExchangeRate);
}

// ── 3. LECTOR: puede preguntar, no puede escribir, y el motivo es el suyo ───────────────────────────────────────────────
{
  resetEvalStore();
  const proposalId = await seedFreshProposal();
  enterSyntheticOrganization('LECTOR');
  const before = JSON.stringify(projectOf(proposalId));
  for (const call of [['edit_proposal', { proposalId, ops: OPS[1] }], ['undo_change', { proposalId }]] as const) {
    const denied = await run(call[0], call[1]);
    assert.equal(denied.status, 'error');
    assert.match(denied.error!.message, /solo puede consultar/);
    assert.doesNotMatch(denied.error!.message, /papelera|conflicto/);
  }
  const asked = await run('edit_proposal', { proposalId, ops: OPS[1], previewOnly: true });
  assert.equal(asked.status, 'ok', asked.error?.message);
  assert.equal(JSON.stringify(projectOf(proposalId)), before);
  // Con rol de escritura, una propuesta en conflicto conserva su motivo.
  enterSyntheticOrganization('EDITOR');
  useSimulationStore.setState((state) => ({ projects: state.projects.map((p) => ({ ...p, syncStatus: 'conflict' as const })) }));
  assert.match((await run('edit_proposal', { proposalId, ops: OPS[1] })).error!.message, /conflictos pendientes/);
}

// ── 4. Un PDF que falla da su motivo; solo se habla de anexos si faltan ─────────────────────────────────────────────────
{
  resetEvalStore();
  const proposalId = await seedFreshProposal();
  const deliver = async (renderProposalPdf: Parameters<typeof setAssistantToolPorts>[0]['renderProposalPdf']) => {
    setAssistantToolPorts({ renderProposalPdf });
    return (await run('get_proposal_deliverables', { proposalId, include: ['pdf'] })).data as { complete: boolean; pdf: { ready: boolean; reason?: string }; note: string };
  };
  const failed = await deliver(async () => { throw new Error('No se pudo rasterizar la página 3.'); });
  assert.deepEqual([failed.complete, failed.pdf.ready, failed.pdf.reason], [false, false, 'No se pudo rasterizar la página 3.']);
  assert.doesNotMatch(failed.note, /anexo/, 'no atribuye el fallo a unos anexos que no faltan');
  assert.match(failed.note, /no se generó/i);
  const meta = { bytes: new Uint8Array(8), fileName: 'p.pdf', pageCount: 6, annexCount: 0 };
  assert.match((await deliver(async () => ({ ...meta, missingAnnexes: ['Ficha.pdf'] }))).note, /faltan anexos/, 'si faltan, lo sigue diciendo');
  assert.match((await deliver(async () => ({ ...meta, missingAnnexes: [] }))).note, /se descarga desde su tarjeta/);
}
console.log('PASS: previewOnly, tasa de la propuesta, motivo del PDF que falla y motivo de solo lectura (defectos de la evaluación con el modelo real).');
