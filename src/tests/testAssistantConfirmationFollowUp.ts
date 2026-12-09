// Confirmaciones del chat tras la revisión y la QA con modelo real del PR #318:
//  R3. Tras `duplicate_proposal` (que abre la copia), un «sí» sigue confirmando lo pendiente sobre la ORIGINAL: la copia la abrió
//      la sesión, no el usuario.
//  Q2. Confirmar o rechazar con el BOTÓN llega al modelo en el turno siguiente (antes decía «sigue pendiente de tu confirmación»).
import assert from 'node:assert/strict';
import { useSimulationStore } from '../store/useSimulationStore';
import { ScriptedLlm } from './support/scriptedLlm';
import { lastUserParts, newEvalSession, projectOf, resetEvalStore, seedFreshProposal, enterSyntheticOrganization } from './support/assistantHarness';

const store = useSimulationStore;
const s = () => store.getState();
const TRASH = 'move_proposal_to_trash';
const pending = () => s().pendingAgentActions.filter((a) => a.status === 'pending');
const setup = async () => {
  resetEvalStore();
  const id = await seedFreshProposal();
  enterSyntheticOrganization('EDITOR');
  store.setState((st) => ({ projects: st.projects.map((p) => ({ ...p, client: { ...p.client, name: 'Ana Prueba' } })) }));
  return id;
};
/** El contexto de la app que recibe el modelo al empezar el turno (última parte del mensaje del usuario). */
const appContextOf = (llm: ScriptedLlm, call: number): Record<string, any> => {
  const part = lastUserParts(llm.calls[call]).filter((p) => p.type === 'text').at(-1) as { text: string };
  return JSON.parse(part.text).appContext;
};

// ── R3. «Duplica y manda la original a la papelera» → «sí, confirmo» ─────────────────────────────────────────────────────────
for (const text of ['sí, confirmo', 'sí']) {
  const id = await setup();
  const llm = new ScriptedLlm([
    { functionCalls: [{ id: 'd', name: 'duplicate_proposal', args: { id } }, { id: 't', name: TRASH, args: { id } }] },
    { text: 'Dupliqué la propuesta. Confirma para mandar la original a la papelera.' },
    { text: 'Listo.' },
  ]);
  const session = newEvalSession(llm);
  await session.send('duplica esta propuesta y manda la original a la papelera');
  const copyId = s().activeProjectId!;
  assert.notEqual(copyId, id, 'la copia queda abierta');
  assert.equal(pending().length, 1);
  await session.send(text);
  assert.equal(!!projectOf(id).isDeleted, true, `«${text}» confirma la papelera de la original aunque la sesión abriera la copia`);
  assert.equal(!!projectOf(copyId).isDeleted, false);
  assert.deepEqual(appContextOf(llm, 2).confirmedByUser?.length, 1);
}
// Si es el USUARIO quien abre otra propuesta después, el «sí» ya no se refiere a la de antes (como siempre).
{
  const id = await setup();
  const other = { ...structuredClone(projectOf(id)), id: 'otra-propuesta', client: { ...projectOf(id).client, name: 'Berta Prueba' } };
  store.setState((st) => ({ projects: [...st.projects, other] }));
  const llm = new ScriptedLlm([
    { functionCalls: [{ id: 'd', name: 'duplicate_proposal', args: { id } }, { id: 't', name: TRASH, args: { id } }] },
    { text: 'Confirma.' }, { text: 'Usa el botón.' },
  ]);
  const session = newEvalSession(llm);
  await session.send('duplica esta propuesta y manda la original a la papelera');
  store.setState({ activeProjectId: other.id });
  await session.send('sí');
  assert.equal(!!projectOf(id).isDeleted, false, 'con otra propuesta abierta por el usuario, no confirma');
  assert.equal(pending().length, 1);
}

// ── Q2. El botón llega al modelo ─────────────────────────────────────────────────────────────────────────────────────────────
for (const button of ['confirm', 'reject'] as const) {
  const id = await setup();
  const llm = new ScriptedLlm([
    { functionCalls: [{ id: 't', name: TRASH, args: { id } }] },
    { text: 'Confirma para mandarla a la papelera.' },
    { text: 'Entendido.' }, { text: 'Nada pendiente.' },
  ]);
  const session = newEvalSession(llm);
  await session.send('manda esta propuesta a la papelera');
  const action = pending()[0];
  if (button === 'confirm') assert.equal(session.confirmPending(action.id).success, true);
  else session.rejectPending(action.id);
  assert.equal(!!projectOf(id).isDeleted, button === 'confirm');
  await session.send('¿quedó algo pendiente?');
  const context = appContextOf(llm, 2);
  const told = button === 'confirm' ? context.confirmedByButton : context.rejectedByButton;
  assert.deepEqual(told, [action.title], `el modelo sabe qué se ${button === 'confirm' ? 'aplicó' : 'rechazó'} con el botón: ${JSON.stringify(context)}`);
  assert.equal((button === 'confirm' ? context.rejectedByButton : context.confirmedByButton), undefined);
  assert.match(String(context.buttonNote), button === 'confirm' ? /ya (lo|los) aplicó|ya está aplicado|ya se aplic/ : /rechaz/);
  // Se dice una sola vez: en el turno siguiente ya no.
  await session.send('gracias');
  const later = appContextOf(llm, 3);
  assert.equal(later.confirmedByButton ?? later.rejectedByButton, undefined, 'solo en el turno siguiente al botón');
}
// Un botón que falla no se cuenta como aplicado; y lo que se confirma por escrito no se repite como «por botón».
{
  const id = await setup();
  const llm = new ScriptedLlm([{ functionCalls: [{ id: 't', name: TRASH, args: { id } }] }, { text: 'Confirma.' }, { text: 'Hecho.' }, { text: 'Nada.' }]);
  const session = newEvalSession(llm);
  await session.send('manda esta propuesta a la papelera');
  await session.send('sí');
  assert.equal(!!projectOf(id).isDeleted, true);
  const context = appContextOf(llm, 2);
  assert.equal(context.confirmedByUser?.length, 1);
  assert.equal(context.confirmedByButton, undefined, 'el «sí» escrito va en confirmedByUser, no dos veces');
  await session.send('¿algo más?');
  assert.equal(appContextOf(llm, 3).confirmedByButton, undefined);
}

console.log('PASS: el «sí» confirma lo pendiente de la original tras duplicar, y el modelo sabe lo que se confirmó o rechazó con el botón.');
