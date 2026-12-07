// Cobertura objetivo y real, y cambios relativos (decisión del dueño, diciembre de 2026). Lo decide el código, no el modelo:
// · «cobertura al 90» escribe el objetivo; redimensiona solo con el cálculo automático encendido o si se pide ajustar los paneles;
// · toda respuesta lleva las dos cifras con su nombre, y con paneles a mano ofrece la cantidad y la cobertura real exactas;
// · «menos 500», «súbele 200» y «10 % más» los calcula la herramienta desde el valor actual, en el orden del lote.
import assert from 'node:assert/strict';
import { useSimulationStore } from '../store/useSimulationStore';
import { executeAssistantToolset, operationsTouchPricing } from '../features/agentTools/appAssistant/toolset';
import { assistantOwner } from '../features/assistant/tools';
import { engineResults } from '../domain/proposalSnapshot';
import { calculateProjectFinancialSummary } from '../engine/financeEngine';
import { createNewProposal, isConsumptionEstimated } from '../domain/newProposal';
import { offerCatalog, projectOf, resetEvalStore, sectionsOf, seedFreshProposal } from '../../scripts/qa/assistantEvalHarness';
import { DEFAULT_SIMULATION_SETTINGS } from '../store/defaultSimulationSettings';
import type { ProjectSimulation } from '../types';

const store = useSimulationStore;
let seq = 0;
const call = async (name: string, args: Record<string, unknown>) =>
  await executeAssistantToolset({ name, args }, { source: 'app-assistant', owner: assistantOwner(), turnId: 't', callId: `c${++seq}` }) as any;
const edit = (proposalId: string, ops: Record<string, unknown>[], extra: Record<string, unknown> = {}) => call('edit_proposal', { proposalId, ops, ...extra });
const fresh = async (change: (p: ProjectSimulation) => ProjectSimulation = (p) => p) => {
  resetEvalStore();
  const id = await seedFreshProposal();
  store.setState((s) => ({ projects: s.projects.map((p) => (p.id === id ? change(structuredClone(p)) : p)) }));
  return id;
};
const withPanels = (count: number, auto = false) => (p: ProjectSimulation): ProjectSimulation => ({ ...p, specs: { ...p.specs, autoCalculatePanels: auto, panels: p.specs.panels!.map((g) => ({ ...g, count })) } });
const real = (p: ProjectSimulation) => { const r = engineResults(p); assert.ok(r.complete); return Math.round(r.metrics.energyCoveragePct * 10) / 10; };
const count = (id: string) => projectOf(id).specs.panels![0].count;

// ── Paneles a mano: objetivo sí, paneles no, y la oferta exacta ─────────────────────────────────────────────────────────────
for (const op of [{ op: 'set_coverage', pct: 90 }, { op: 'set', path: 'rates.targetCoveragePct', valueJson: '90' }]) {
  const id = await fresh(withPanels(7));
  const r = await edit(id, [op]);
  assert.equal(r.status, 'applied', JSON.stringify(r.error));
  assert.equal(projectOf(id).rates.targetCoveragePct, 90);
  assert.equal(count(id), 7, 'los paneles puestos a mano no se tocan');
  const c = r.data.coverage;
  assert.equal(c.targetCoveragePct, 90);
  assert.equal(c.realCoveragePct, real(projectOf(id)), 'la real es la del motor');
  assert.equal(c.panelsSetByHand, true);
  const offered = withPanels(c.ifPanelsResized.panelCount)(structuredClone(projectOf(id)));
  assert.equal(c.ifPanelsResized.realCoveragePct, real(offered), 'la cobertura ofrecida es la que daría el motor con esa cantidad');
  assert.match(c.question, new RegExp(`${c.ifPanelsResized.panelCount} paneles`));
  assert.equal((c.question.match(/\?/g) ?? []).length, 1, 'UNA pregunta');
  assert.doesNotMatch(c.question, /a mano/, 'una propuesta recién dimensionada por la app también nace con paneles fijos');
  assert.deepEqual([r.proposal.coverage.targetCoveragePct, r.proposal.coverage.realCoveragePct], [90, c.realCoveragePct], 'el resumen de la propuesta lleva las dos');
  // Aceptar la oferta da exactamente lo ofrecido.
  const yes = await edit(id, [{ op: 'set_coverage', pct: 90, resizePanels: true }]);
  assert.equal(count(id), c.ifPanelsResized.panelCount);
  assert.equal(yes.data.coverage.realCoveragePct, c.ifPanelsResized.realCoveragePct);
  assert.equal(yes.data.coverage.question, undefined, 'ya ajustado, no pregunta nada');
}
// Los resultados traen el crédito de la Ley 57-07 del motor: el monto, lo que toca cada año y en cuántos (QA con Claude, 2026-12-07).
{
  const id = await fresh((p) => ({ ...p, financials: { ...p.financials, applyLey5707: true } }));
  const credit = calculateProjectFinancialSummary(projectOf(id), 'legacy').ley5707CreditUSD;
  assert.ok(credit > 0);
  const creditOf = (results: any) => results.metrics?.ley5707Credit;
  assert.deepEqual(creditOf(engineResults(projectOf(id))), { totalUSD: credit, perYearUSD: Math.round(credit / 3 * 100) / 100, years: 3 });
  // En una vista previa, el de antes y el de después: nunca el actual como si fuera el de «¿y si…?».
  const preview = await edit(id, [{ op: 'set', path: 'specs.panels[0].count', valueJson: '40' }], { previewOnly: true });
  const { before, after } = preview.results;
  assert.equal(creditOf(before).totalUSD, credit);
  assert.equal(creditOf(after).totalUSD, Math.round((after.metrics.contractPriceUSD - after.metrics.netInvestmentUSD) * 100) / 100);
  assert.ok(creditOf(after).totalUSD > credit);
  const off = { ...projectOf(id), financials: { ...projectOf(id).financials, applyLey5707: false } };
  assert.equal(creditOf(engineResults(off)), undefined, 'sin la ley, no hay crédito');
  const incomplete = { ...projectOf(id), specs: { ...projectOf(id).specs, panels: projectOf(id).specs.panels!.map((g) => ({ ...g, unitPriceUSD: undefined })) } };
  assert.equal(creditOf(engineResults(incomplete)), undefined, 'incompleta: ninguna cifra');
}
// Repetir el mismo objetivo tampoco toca los paneles y vuelve a dar las cifras (no un «sin cambios» mudo).
{
  const id = await fresh(withPanels(7));
  await edit(id, [{ op: 'set_coverage', pct: 90 }]);
  const again = await edit(id, [{ op: 'set_coverage', pct: 90 }]);
  assert.equal(again.status, 'ok');
  assert.ok(again.data.coverage.ifPanelsResized && again.data.coverage.question);
  assert.equal(count(id), 7);
}
// Los paneles puestos a mano ya son los del objetivo: no hay nada que ajustar y el resultado lo dice (el modelo lo preguntaba).
{
  const id = await fresh(withPanels(13));
  const r = await edit(id, [{ op: 'set_coverage', pct: 90 }]);
  assert.equal(r.data.coverage.ifPanelsResized, undefined);
  assert.equal(r.data.coverage.question, undefined);
  assert.match(r.data.coverage.note, /13 paneles ya son los .*no preguntes/);
}
// ── Cálculo automático: objetivo y paneles ──────────────────────────────────────────────────────────────────────────────────
{
  const id = await fresh(withPanels(14, true));
  const r = await edit(id, [{ op: 'set_coverage', pct: 130 }]);
  assert.equal(projectOf(id).specs.autoCalculatePanels, true, 'sigue en automático');
  assert.notEqual(count(id), 14);
  assert.equal(r.data.coverage.panelsSetByHand, false);
  assert.equal(r.data.coverage.question, undefined);
  assert.equal(r.data.coverage.realCoveragePct, real(projectOf(id)));
}
// Una cantidad explícita en el mismo lote es la respuesta a la pregunta: no se pregunta; con «ajusta» a la vez, es contradictorio.
{
  const id = await fresh(withPanels(7));
  const r = await edit(id, [{ op: 'set', path: 'specs.panels[0].count', valueJson: '9' }, { op: 'set_coverage', pct: 90 }]);
  assert.equal(count(id), 9);
  assert.equal(r.data.coverage.question, undefined);
  const both = await edit(id, [{ op: 'set', path: 'specs.panels[0].count', valueJson: '11' }, { op: 'set_coverage', pct: 90, resizePanels: true }]);
  assert.equal(both.status, 'error');
  assert.equal(count(id), 9, 'todo o nada');
}
// «Ajusta» dimensiona con el consumo y la provincia del propio lote, en cualquier orden.
{
  const ops = [{ op: 'set_coverage', pct: 90, resizePanels: true }, { op: 'set_consumption', averageMonthlyKWh: 3000 }];
  const a = await fresh(withPanels(7)); await edit(a, ops); const counted = count(a);
  const b = await fresh(withPanels(7)); await edit(b, [...ops].reverse());
  assert.equal(counted, count(b));
  assert.ok(counted > 20, `dimensiona para 3.000 kWh (${counted})`);
}
// El inversor queda corto: el aviso cuenta TODOS los paneles (dos grupos) y es para el usuario, sin órdenes al modelo.
{
  const id = await fresh((p) => { const q = withPanels(1)(p); return { ...q, specs: { ...q.specs, panels: [q.specs.panels![0], { ...q.specs.panels![0], count: 30 }] } }; });
  const r = await edit(id, [{ op: 'set_consumption', averageMonthlyKWh: 6000 }, { op: 'set_coverage', pct: 90, resizePanels: true }]);
  const total = projectOf(id).specs.panels!.reduce((sum, g) => sum + g.count, 0);
  const warning = r.warnings.find((w: string) => /queda corto/.test(w));
  assert.match(warning ?? '', new RegExp(`queda corto para ${total} paneles`), JSON.stringify(r.warnings));
  assert.doesNotMatch(warning, /dilo/);
}
// resizePanels sin que el usuario hable de los paneles ni conteste a esa pregunta no los toca (Haiku y Sonnet 5.5 lo ponían solos).
{
  const ops = [{ op: 'set_coverage', pct: 90, resizePanels: true }, { op: 'set_storage', enabled: true }];
  const say = async (userText: string, previousReply = '', auto = false, extra: Record<string, unknown> = {}) => {
    const id = await fresh(withPanels(7, auto));
    const r = await executeAssistantToolset({ name: 'edit_proposal', args: { proposalId: id, ops, ...extra } }, { source: 'app-assistant', owner: assistantOwner(), turnId: 't', callId: `c${++seq}`, userText, previousReply }) as any;
    return { r, count: count(id), project: projectOf(id) };
  };
  const offer = 'Objetivo 90 %; siguen los 7 paneles y la cobertura real es 52 %. ¿Los ajusto a 13 paneles (cobertura real 97.1 %)?';
  for (const [text, reply] of [['sube la cobertura al 90 % y ponle baterías', ''], ['sí', 'Listo.'], ['sí', 'La propuesta tiene 7 paneles. ¿Le pongo baterías?'], ['ahora la cobertura al 90', offer], ['sí, pero la cobertura al 80', offer], ['sí, con cobertura de 120', offer], ['sí, sube más la cobertura', offer], ['si la cobertura no alcanza, avísame', offer]]) {
    const { r, count: panels, project } = await say(text, reply);
    assert.equal(r.status, 'applied', JSON.stringify(r.error));
    assert.deepEqual([panels, project.rates.targetCoveragePct, project.specs.hasBattery], [7, 90, true], `«${text}»: lo demás se aplica`);
    assert.match(r.data.coverage.question, /¿Los ajusto a/, 'y vuelve la pregunta');
  }
  for (const [text, reply] of [['ajústalos para cubrir el 90', ''], ['pon los PANELES que hagan falta para 90', ''], ['dimensiónalo al 90', ''], ['sí', offer], ['dale', offer], ['sí, para cubrir el 90 %', offer], ['Sí, con esa cobertura', offer], ['ok, con la cobertura de 97,1 %', offer]]) assert.ok((await say(text, reply)).count > 7, `«${text}» los ajusta`);
  assert.ok((await say('cobertura al 90', '', true)).count > 7, 'con el cálculo automático se recalculan siempre');
}
// Fuera de rango: error, nada escrito.
{
  const id = await fresh(withPanels(7));
  const before = sectionsOf(projectOf(id));
  assert.equal((await edit(id, [{ op: 'set_coverage', pct: 900 }])).status, 'error');
  assert.equal((await edit(id, [{ op: 'set_coverage' }])).status, 'error');
  assert.equal(sectionsOf(projectOf(id)), before);
}
// size_system con una cobertura escribe también el objetivo, y dice que aplicarlo cambia los paneles puestos a mano.
{
  const id = await fresh(withPanels(7));
  const sized = await call('size_system', { proposalId: id, coveragePct: 90 });
  assert.equal(count(id), 7);
  assert.equal(sized.data.coverage.targetCoveragePct, 90);
  assert.match(sized.data.next, /no se recalculan solos/);
  await edit(id, sized.data.ops);
  assert.equal(projectOf(id).rates.targetCoveragePct, 90);
  assert.equal(count(id), sized.data.panels.count);
  assert.equal(real(projectOf(id)), sized.data.coverage.realCoveragePct);
}
// get_proposal_state: las dos cifras, con su nombre. Incompleta: la real es null (nunca una cifra).
{
  const id = await fresh(withPanels(9));
  const r = await call('get_proposal_state', { proposalId: id });
  assert.equal(r.proposal.coverage.realCoveragePct, real(projectOf(id)));
  assert.equal(r.proposal.coverage.targetCoveragePct, 95, 'la de Ajustes');
  store.setState((s) => ({ projects: s.projects.map((p) => ({ ...p, specs: { ...p.specs, panels: p.specs.panels!.map((g) => ({ ...g, unitPriceUSD: undefined, priceSource: undefined })) } as never })) }));
  assert.equal((await call('get_proposal_state', { proposalId: id })).proposal.coverage.realCoveragePct, null);
}
// Nacer con objetivo: la fábrica dimensiona para él; sin él, el de Ajustes.
{
  const build = (targetCoveragePct?: number) => createNewProposal({
    source: 'assistant', defaults: DEFAULT_SIMULATION_SETTINGS, catalog: offerCatalog(), identity: { id: 'x', now: '2026-12-06T00:00:00.000Z', sequence: { projectId: 'P', quoteNumber: 'Q' } },
    monthlyConsumption: Array(12).fill(2000), ...(targetCoveragePct ? { targetCoveragePct } : {}),
  });
  assert.equal(build(60).rates.targetCoveragePct, 60);
  assert.ok(build(60).specs.panels![0].count < build().specs.panels![0].count);
  resetEvalStore();
  const created = await call('create_proposal', { averageMonthlyKWh: 2000, targetCoveragePct: 60 });
  assert.equal(projectOf(created.proposalId).specs.panels![0].count, build(60).specs.panels![0].count);
  assert.equal(created.data.coverage.targetCoveragePct, 60);
  assert.equal(created.data.coverage.realCoveragePct, real(projectOf(created.proposalId)));
}

// ── Cambios relativos ───────────────────────────────────────────────────────────────────────────────────────────────────────
const MONTHS = [1310, 1290, 1420, 1500, 1610, 1740, 1820, 1850, 1700, 1560, 1400, 1330];
const months = (p: ProjectSimulation): ProjectSimulation => ({ ...p, consumptionEstimate: undefined, monthlyConsumption: MONTHS });
for (const [args, expected] of [
  [{ delta: -500 }, MONTHS.map((v) => v - 500)], [{ delta: 200 }, MONTHS.map((v) => v + 200)], [{ deltaPct: 10 }, MONTHS.map((v) => Math.round(v * 110) / 100)], [{ deltaPct: -15 }, MONTHS.map((v) => Math.round(v * 85) / 100)],
] as const) {
  const id = await fresh(months);
  const r = await edit(id, [{ op: 'adjust', what: 'consumption', ...args }]);
  assert.equal(r.status, 'applied', JSON.stringify(r.error));
  assert.deepEqual(projectOf(id).monthlyConsumption, expected);
}
{
  const id = await fresh((p) => withPanels(17)({ ...p, specs: { ...p.specs, saleMarginMultiplier: 1.37 } }));
  await edit(id, [{ op: 'adjust', what: 'margin', delta: -7 }, { op: 'adjust', what: 'panels', delta: 4 }]);
  assert.equal(projectOf(id).specs.saleMarginMultiplier, 1.3);
  assert.equal(count(id), 21);
  await edit(id, [{ op: 'adjust', what: 'panels', deltaPct: 10 }, { op: 'adjust', what: 'coverage', delta: -5 }]);
  assert.equal(count(id), 23, '21 + 10 % = 23,1 → 23 paneles enteros');
  assert.equal(projectOf(id).rates.targetCoveragePct, 90);
  // En orden dentro del lote: cada paso parte de lo que dejó el anterior.
  await edit(id, [{ op: 'set_margin_pct', pct: 30 }, { op: 'adjust', what: 'margin', delta: 5 }, { op: 'set_consumption', averageMonthlyKWh: 1000 }, { op: 'adjust', what: 'consumption', deltaPct: 10 }, { op: 'adjust', what: 'consumption', delta: 50 }]);
  assert.equal(projectOf(id).specs.saleMarginMultiplier, 1.35);
  assert.ok(projectOf(id).monthlyConsumption.every((v) => v === 1150), String(projectOf(id).monthlyConsumption[0]));
  await edit(id, [{ op: 'set', path: 'specs.panels[0].count', valueJson: '10' }, { op: 'adjust', what: 'panels', delta: 2 }]);
  assert.equal(count(id), 12);
}
// Lo imposible se rechaza entero y dice el valor actual; nunca se recorta a 0 ni se toma el número como absoluto.
{
  const id = await fresh((p) => withPanels(5)(months(p)));
  const before = sectionsOf(projectOf(id));
  for (const [op, message] of [
    [{ what: 'consumption', delta: -1300 }, /1.?290/], [{ what: 'consumption', deltaPct: -100 }, /consumo/i], [{ what: 'panels', delta: -5 }, /5 paneles/], [{ what: 'margin', delta: -90 }, /40/],
    [{ what: 'margin', deltaPct: 10 }, /puntos/], [{ what: 'consumption' }, /delta/], [{ what: 'consumption', delta: 1, deltaPct: 1 }, /delta/], [{ delta: 5 }, /what/],
  ] as const) {
    const r = await edit(id, [{ op: 'adjust', ...op }]);
    assert.equal(r.status, 'error', JSON.stringify(op));
    assert.match(r.error.message, message);
  }
  assert.equal(sectionsOf(projectOf(id)), before);
}
// Sobre el consumo estimado de fábrica se calcula, pero se avisa de que la base no era un dato del cliente.
{
  const id = await fresh();
  const r = await edit(id, [{ op: 'adjust', what: 'consumption', delta: -500 }]);
  assert.ok(projectOf(id).monthlyConsumption.every((v) => v === 500));
  assert.match(r.warnings.join(' '), /estimado/);
  // Sigue siendo una estimación en las consultas posteriores, también tras otro ajuste y al deshacer.
  assert.equal(isConsumptionEstimated(projectOf(id)), true);
  await edit(id, [{ op: 'adjust', what: 'consumption', deltaPct: 10 }]);
  const state = await call('get_proposal_state', { proposalId: id });
  assert.match(state.warnings.join(' '), /Consumo estimado: 550 kWh/);
  store.setState({ activeProjectId: id });
  store.getState().undo();
  assert.equal(isConsumptionEstimated(projectOf(id)), true);
  // Un consumo indicado deja de ser estimado, aunque el mismo lote lo ajuste después.
  await edit(id, [{ op: 'set_consumption', averageMonthlyKWh: 800 }]);
  assert.equal(isConsumptionEstimated(projectOf(id)), false);
  await edit(id, [{ op: 'adjust', what: 'consumption', delta: 50 }]);
  assert.equal(isConsumptionEstimated(projectOf(id)), false);
}
{
  const id = await fresh();
  await edit(id, [{ op: 'set_consumption', averageMonthlyKWh: 800 }, { op: 'adjust', what: 'consumption', delta: 50 }]);
  assert.deepEqual([projectOf(id).monthlyConsumption[0], isConsumptionEstimated(projectOf(id))], [850, false]);
}
// Auditoría de Sol (2026-12-06): un dato indicado no vuelve a ser estimado por coincidir con un ajuste anterior; deshacer recupera la
// marca a cualquier profundidad del diario, y también desde la tarjeta del asistente.
{
  const id = await fresh();
  store.setState({ activeProjectId: id });
  const estimated = () => [projectOf(id).monthlyConsumption[0], isConsumptionEstimated(projectOf(id))];
  await edit(id, [{ op: 'adjust', what: 'consumption', delta: 200 }]);
  assert.deepEqual(estimated(), [1200, true]);
  await edit(id, [{ op: 'set_consumption', averageMonthlyKWh: 1300 }]);
  await edit(id, [{ op: 'set_consumption', averageMonthlyKWh: 1200 }]);
  assert.deepEqual(estimated(), [1200, false], 'lo indicó el usuario');
  for (const expected of [[1300, false], [1200, true], [1000, true]]) { store.getState().undo(); assert.deepEqual(estimated(), expected); }
  for (const expected of [[1200, true], [1300, false], [1200, false]]) { store.getState().redo(); assert.deepEqual(estimated(), expected); }
  // Igual desde el dock.
  for (let i = 0; i < 3; i++) store.getState().undo();
  await edit(id, [{ op: 'adjust', what: 'consumption', delta: 200 }]);
  store.getState().updateAllMonthlyConsumption(1300);
  store.getState().updateAllMonthlyConsumption(1200);
  assert.deepEqual(estimated(), [1200, false]);
}
{
  const id = await fresh();
  store.setState({ activeProjectId: id });
  for (let i = 0; i < 21; i++) await edit(id, [{ op: 'adjust', what: 'consumption', delta: 10 }]);
  for (let i = 0; i < 20; i++) store.getState().undo();
  assert.deepEqual([projectOf(id).monthlyConsumption[0], isConsumptionEstimated(projectOf(id))], [1010, true]);
}
{
  const id = await fresh();
  await edit(id, [{ op: 'adjust', what: 'consumption', delta: 200 }]);
  await edit(id, [{ op: 'set_consumption', averageMonthlyKWh: 900 }]);
  const undone = store.getState().undoAgentActivity(store.getState().agentActivity[0].id);
  assert.equal(undone.success, true, undone.error);
  assert.deepEqual([projectOf(id).monthlyConsumption[0], isConsumptionEstimated(projectOf(id))], [1200, true], 'deshacer desde la tarjeta');
}
// Margen relativo es un lote de precios, como set_margin_pct; el consumo no.
assert.equal(operationsTouchPricing([{ op: 'adjust', what: 'margin', delta: 5 }]), true);
assert.equal(operationsTouchPricing([{ op: 'adjust', what: 'consumption', delta: 5 }]), false);
console.log('cobertura objetivo/real y cambios relativos: OK');
