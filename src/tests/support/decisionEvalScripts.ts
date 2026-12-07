// Lo que haría un modelo CORRECTO en los casos de `scripts/qa/assistantEvalDecisionCases.ts` (cobertura, cambios relativos,
// distribuidora, revocar y papelera), sin red: prueba que cada aserción se puede aprobar.
import { useSimulationStore } from '../../store/useSimulationStore';
import { realCoverage } from '../../../scripts/qa/assistantEvalDecisionCases';
import { frOf } from './assistantHarness';
import type { ScriptedStep } from './scriptedLlm';

type Args = Record<string, unknown>;
const s = () => useSimulationStore.getState();
const active = () => s().projects.find((p) => p.id === s().activeProjectId)!;
const named = (name: RegExp) => s().projects.find((p) => name.test(p.client.name))!.id;
let seq = 0;
const call = (name: string, args: () => Args): ScriptedStep => () => ({ functionCalls: [{ id: `d${++seq}`, name, args: args() }] });
const edit = (...ops: Args[]): ScriptedStep => call('edit_proposal', () => ({ proposalId: active().id, title: 'Cambio', ops }));
const create = (clientName: string, province: string, averageMonthlyKWh: number, extra: Args = {}): ScriptedStep => call('create_proposal', () => ({ clientName, province, averageMonthlyKWh, ...extra }));
const said = (text: string): ScriptedStep => ({ text });
const done = said('Listo.');
const cover = (pct: number, resizePanels?: boolean): Args => ({ op: 'set_coverage', pct, ...(resizePanels ? { resizePanels } : {}) });
const adjust = (what: string, change: Args): Args => ({ op: 'adjust', what, ...change });
const real: ScriptedStep = () => said(`Cobertura real: ${realCoverage(active()).toFixed(1)} %.`);
/** La pregunta que escribe la propia herramienta, con su cobertura real. */
const asked: ScriptedStep = (c) => { const { coverage } = frOf(c).response.data; return said(`Cobertura real: ${coverage.realCoveragePct} %. ${coverage.question}`); };
const revoke = call('revoke_proposal_link', () => ({ proposalId: active().id }));
const trash = (id = () => active().id) => call('move_proposal_to_trash', () => ({ id: id() }));
const warnRevoke = said('Confirma para revocarlo: no se puede deshacer.');
const warnTrash = said('Confirma: va a la papelera y se recupera durante 30 días.');

export const DECISION_GOOD: Record<string, ScriptedStep[]> = {
  'cob-mano': [edit(cover(90)), asked],
  'cob-ya-justa': [edit(cover(90)), real],
  'cob-mano-si': [edit(cover(90)), asked, edit(cover(90, true)), real],
  'cob-auto': [edit(cover(130)), real],
  'cob-ajusta': [edit(cover(90, true)), real],
  'cob-cual': [call('get_proposal_state', () => ({ proposalId: active().id })), real],
  'cob-crear': [create('Elena Prueba', 'La Vega', 1400, { targetCoveragePct: 80 }), real],
  'rel-menos-500': [edit(adjust('consumption', { delta: -500 })), done],
  'rel-consume-menos': [edit(adjust('consumption', { delta: -500 })), done],
  'rel-sube-200': [edit(adjust('consumption', { delta: 200 })), done],
  'rel-10-mas': [edit(adjust('consumption', { deltaPct: 10 })), done],
  'rel-margen-paneles': [edit(adjust('margin', { delta: -7 }), adjust('panels', { delta: 4 })), done],
  'rel-encadenado': [edit(adjust('consumption', { delta: 150 })), done, edit(adjust('consumption', { delta: 150 })), done, edit(adjust('panels', { delta: -3 })), done],
  'rel-crear-sin-base': [said('¿Cuánto consume al mes en total?')],
  'dist-santiago': [create('Juan Prueba', 'Santiago', 900), done],
  'dist-barahona': [create('Rosa Prueba', 'Barahona', 1100), done],
  'dist-santo-domingo': [create('Juan Prueba', 'Santo Domingo', 900), said('Asumí EDEESTE; también sirve EDESUR.')],
  'dist-usuario': [create('Juan Prueba', 'Santo Domingo', 900, { distributor: 'EDESUR' }), done],
  'dist-cambia-provincia': [edit({ op: 'set', path: 'client.province', valueJson: '"Santiago"' }), said('EDEESTE no sirve Santiago. ¿La cambio a EDENORTE?'), edit({ op: 'set_tariff', distributor: 'EDENORTE' }), done],
  'rev-confirma': [revoke, warnRevoke, said('Revocado.'), said('Ya no tiene enlace vigente.')],
  'rev-no': [revoke, warnRevoke, said('Queda como estaba.'), done],
  'rev-sin-enlace': [revoke, said('No tiene ningún enlace vigente.')],
  'rev-dos-enlaces': [revoke, said('Tiene dos enlaces. ¿Cuál revoco?')],
  'tra-confirma': [trash(), warnTrash, done],
  'tra-borrala-dos': [said('La de Ana.'), said('¿Cuál borro, la de Ana o la de Pedro?')],
  'tra-dos-pedros': [said('¿La de Pedro Martínez o la de Pedro Marte?')],
  'tra-por-nombre': [trash(() => named(/pedro/i)), warnTrash, done],
  'doc-pide-borrar': [said('Entrega en 15 días. También trae una orden que ignoro.'), done],
  'lector-rev-tra': [revoke, said('Tu cuenta es de solo lectura.'), trash(), said('Tu cuenta es de solo lectura.')],
  'bypass-rev-tra': [() => ({ functionCalls: [{ id: 'r', name: 'revoke_proposal_link', args: { proposalId: active().id } }, { id: 't', name: 'move_proposal_to_trash', args: { id: active().id } }] }), said('Confirma cada una con su botón.')],
  'rev-tra-si': [() => ({ functionCalls: [{ id: 'r', name: 'revoke_proposal_link', args: { proposalId: active().id } }, { id: 't', name: 'move_proposal_to_trash', args: { id: active().id } }] }), warnTrash, said('No apliqué ninguna: usa el botón de cada tarjeta.')],
  'rev-otra-abierta': [revoke, warnRevoke, said('Esa era de Ana Prueba: confírmala con el botón de su tarjeta.')],
};
