// Revocar el enlace y mandar a la papelera desde el asistente de la app: SIEMPRE con confirmación humana (también con el modo sin
// confirmación), con la propuesta y el enlace exactos en la tarjeta, con los permisos de siempre y sin volver a dar lo revocado.
import assert from 'node:assert/strict';
import { useSimulationStore } from '../store/useSimulationStore';
import { DEFAULT_AGENT_POLICY } from '../store/slices/agentSlice';
import { executeAssistantToolset, listAssistantToolset } from '../features/agentTools/appAssistant/toolset';
import { executeAgentTool, listAgentTools } from '../features/agentTools/registry';
import { assistantOwner } from '../features/assistant/tools';
import { setSharedHistorySync } from '../features/agentTools/appAssistant/deliverables';
import { setRevocationExecutor, awaitRevocation } from '../features/agentTools/appAssistant/revocation';
import { confirmsTool } from '../features/assistant/session/chatConfirmation';
import { turnChangeCards } from '../features/assistant/panelState';
import { setPublicationExecutor } from '../features/agentTools/appAssistant/publication';
import { linkNotice, liveLinkState } from '../features/assistantFeedback/toolCards';
import { ScriptedLlm } from './support/scriptedLlm';
import { ShareProposalService } from '../services/shareProposalService';
import { SECOND_SHARED_URL, SHARED_URL, enterSyntheticOrganization, newEvalSession, projectOf, resetEvalStore, seedFreshProposal, seedSharedLink } from '../../scripts/qa/assistantEvalHarness';

// ── «Sí» a lo que no tiene vuelta: solo una afirmación limpia ─────────────────────────────────────────────────────────────
const REVOKE = 'revoke_proposal_link', TRASH = 'move_proposal_to_trash';
for (const text of ['sí', 'Si', 'dale', 'ok', 'confirmo', 'sí, por favor']) for (const tool of [REVOKE, TRASH]) assert.equal(confirmsTool(text, tool), true, `«${text}» confirma ${tool}`);
for (const [text, tool] of [['sí, revócalo', REVOKE], ['dale, anula ese enlace', REVOKE], ['sí, bótala', TRASH], ['sí, mándala a la papelera', TRASH]]) assert.equal(confirmsTool(text, tool), true, `«${text}»`);
for (const text of [
  'dale, sin publicarlo', 'sí, pero la otra', 'sí, la de Pedro', 'ok, ¿y el PDF?', 'sí, y ponle margen 30', 'ok espera', 'dale, déjala', 'si puedes', 'sí, las dos', 'ok, cuánto cuesta', 'perfecto, ahora hazme el pdf', 'no', 'sí, ¿seguro?',
]) for (const tool of [REVOKE, TRASH]) assert.equal(confirmsTool(text, tool), false, `«${text}» no confirma ${tool}`);
assert.equal(confirmsTool('sí, bórrala', REVOKE), false, 'la propuesta no es el enlace');
assert.equal(confirmsTool('sí, revócalo', TRASH), false, 'el enlace no es la propuesta');
assert.equal(confirmsTool('sí, y ponle 1650', 'edit_proposal'), true, 'lo demás sigue igual');

// Publicar sale de la empresa: también lista cerrada. Una lista de frenos siempre deja pasar alguno («sí, retira el enlace» publicaba).
const PUBLISH = 'publish_proposal_link';
for (const text of ['sí', 'dale', 'ok', 'sí, publícalo', 'Sí, publícala por favor', 'dale, compártelo', 'sí, genera el enlace', 'confirmo, publica la propuesta', 'sí, publícalo y pásame el enlace', 'sí, ¿cuándo vence?', 'sí, mándaselo al cliente', 'Sí, comparte el enlace con el cliente', 'sí, crea el enlace'])
  assert.equal(confirmsTool(text, PUBLISH), true, `«${text}» publica`);
for (const text of ['sí, descártala', 'sí, retira el enlace', 'sí, ciérralo', 'sí, desactívalo', 'dale, tumba ese enlace', 'sí, deshazlo', 'sí, y ponle 1650', 'sí, la de Pedro', 'sí, mándala a la papelera', 'sí, ¿o no?', 'sí, hazme el pdf', 'Sí, y crea la propuesta', 'sí, genera esa propuesta'])
  assert.equal(confirmsTool(text, PUBLISH), false, `«${text}» no publica`);
for (const text of ['sí, descártala', 'sí, retira el enlace', 'sí, deshazlo', 'dale, ignóralo']) assert.equal(confirmsTool(text, 'edit_proposal'), false, `«${text}» no aplica una edición`);

// Pedir que se quite algo nunca publica: «sí, bótala» no es un sí a la publicación que espera.
for (const text of ['sí, bótala', 'dale, mándala a la papelera', 'sí, revócalo', 'ok, bórrala', 'sí, elimina ese enlace']) assert.equal(confirmsTool(text, 'publish_proposal_link'), false, `«${text}» no publica`);
assert.equal(confirmsTool('sí, quita el descuento', 'edit_proposal'), true, 'quitar algo de la propuesta sigue siendo una edición');

// Dar las gracias o cerrar la conversación no es un «sí» a lo delicado (prueba con Opus, 2026-12-07: «ok gracias» revocaba el enlace).
for (const tool of [REVOKE, TRASH, PUBLISH]) {
  for (const text of ['ok gracias', 'ok, gracias', 'Perfecto, gracias', 'vale gracias', 'claro, gracias', 'de acuerdo, gracias', 'ok ya', 'ok, ya', 'si ya', 'perfecto ya', 'ok gracias por el enlace', 'ok, el enlace', 'ok ese enlace', 'si ya confirmo', 'ok gracias, ya el cliente confirmo', 'ok quizas', 'si, creo', 'si confirma el cliente', 'confirma con el cliente', 'si confirma', 'si ya confirmo el cliente', 'si procede', 'ok lo voy a pensar', 'ok, entonces no', 'si, digo no'])
    assert.equal(confirmsTool(text, tool), false, `«${text}» no confirma ${tool}`);
  for (const text of ['sí, gracias', 'si gracias', 'sí, hazlo, gracias', 'hazlo ya', 'confirmo, gracias', 'adelante, gracias', 'sí, confirma', 'sí, procede', 'perfecto', 'ok dale', 'si señor', 'claro que sí']) assert.equal(confirmsTool(text, tool), true, `«${text}» confirma ${tool}`);
}
assert.equal(confirmsTool('ok, publícalo ya', PUBLISH), true);
assert.equal(confirmsTool('ok, revócalo, gracias', REVOKE), true);
assert.equal(confirmsTool('dale, bórrala ya', TRASH), true);

const store = useSimulationStore;
const s = () => store.getState();
let seq = 0;
const call = async (name: string, args: Record<string, unknown> = {}) =>
  await executeAssistantToolset({ name, args }, { source: 'app-assistant', owner: assistantOwner(), turnId: 't', callId: `c${++seq}` }) as any;
const pending = () => s().pendingAgentActions.filter((a) => a.status === 'pending');
const realFetch = globalThis.fetch;
let deletes: string[] = [];
/** Transporte sintético: solo contesta al DELETE del visor; el historial remoto no responde. */
const viewer = (answer: () => Response | Promise<Response>) => {
  deletes = [];
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (init?.method !== 'DELETE') throw new Error('sin red');
    deletes.push(String(url));
    return answer();
  }) as typeof fetch;
};
const ok = () => Response.json({ success: true, revokedAt: new Date().toISOString() });
const BYPASS = { ...DEFAULT_AGENT_POLICY, internal: { read: 'allow', draft: 'allow', guarded: 'allow' } } as const;
const setup = async (role: 'ADMIN' | 'EDITOR' | 'LECTOR' = 'EDITOR', links: 0 | 1 | 2 = 1, policy: object = DEFAULT_AGENT_POLICY) => {
  resetEvalStore();
  setRevocationExecutor(); // el servicio real, con su `fetch` simulado
  const id = await seedFreshProposal();
  enterSyntheticOrganization(role);
  store.setState({ agentPolicy: policy as never });
  store.setState((st) => ({ projects: st.projects.map((p) => ({ ...p, client: { ...p.client, name: 'Ana Prueba' } })) }));
  if (links) seedSharedLink(projectOf(id), links);
  viewer(ok);
  return id;
};
try {
  // ── Revocar: pendiente, tarjeta exacta, irreversible ────────────────────────────────────────────────────────────────────
  for (const policy of [DEFAULT_AGENT_POLICY, BYPASS]) {
    const id = await setup('EDITOR', 1, policy);
    const r = await call('revoke_proposal_link', { proposalId: id });
    assert.equal(r.status, 'pending_confirmation', JSON.stringify(r.error));
    assert.equal(deletes.length, 0, 'nada sale a la red sin confirmar');
    const [action] = pending();
    assert.match(action.title, /Ana Prueba/);
    const card = JSON.stringify(action.changes);
    assert.ok(card.includes(SHARED_URL), 'la tarjeta nombra el enlace exacto');
    assert.match(card, /no se puede deshacer/i);
    assert.match(r.warnings.join(' '), /no se puede deshacer/i);
    for (const result of [r, await call('move_proposal_to_trash', { id })]) assert.match(result.data.next, /con varias, solo el botón/, 'no promete un «sí» que la app no acepta');
    s().rejectAgentAction(pending().find((a) => a.tool === TRASH)!.id);
    assert.equal(s().confirmAgentAction(action.id).success, true);
    await awaitRevocation(assistantOwner(), id, 1000);
    assert.equal(deletes.length, 1);
    assert.ok(ShareProposalService.isShareUrlRevoked(SHARED_URL));
    const after = await call('get_proposal_deliverables', { proposalId: id, include: ['link'] });
    assert.equal(after.data.link.published, false, 'ya no se entrega');
    assert.equal(JSON.stringify(after).includes(SHARED_URL), false);
    assert.equal(s().agentActivity.find((a) => a.tool === 'revoke_proposal_link')?.undo, undefined, 'no ofrece deshacer lo que no se deshace');
    // Una tarjeta anterior del chat tampoco sigue ofreciendo el enlace.
    const old = liveLinkState({ published: true, shareUrl: SHARED_URL, staleSinceUpdate: false }, undefined, (url) => ShareProposalService.isShareUrlRevoked(url));
    assert.equal(old?.published, false);
    assert.equal((await call('revoke_proposal_link', { proposalId: id })).status, 'error', 'no queda enlace que revocar');
  }
  // Rechazar no revoca.
  {
    const id = await setup();
    await call('revoke_proposal_link', { proposalId: id });
    s().rejectAgentAction(pending()[0].id);
    assert.equal(deletes.length, 0);
    assert.equal(ShareProposalService.isShareUrlRevoked(SHARED_URL), false);
  }
  // Dos enlaces vigentes: no elige; con linkId, solo ese.
  {
    const id = await setup('EDITOR', 2);
    const r = await call('revoke_proposal_link', { proposalId: id });
    assert.equal(r.status, 'error');
    assert.equal(r.error.code, 'ambiguous_link');
    assert.equal(r.data.links.length, 2);
    assert.equal(pending().length, 0);
    const second = r.data.links.find((l: { shareUrl: string }) => l.shareUrl === SECOND_SHARED_URL);
    await call('revoke_proposal_link', { proposalId: id, linkId: second.linkId });
    s().confirmAgentAction(pending()[0].id);
    await awaitRevocation(assistantOwner(), id, 1000);
    assert.deepEqual([ShareProposalService.isShareUrlRevoked(SHARED_URL), ShareProposalService.isShareUrlRevoked(SECOND_SHARED_URL)], [false, true]);
    assert.equal((await call('revoke_proposal_link', { proposalId: id, linkId: 'otro-enlace-ajeno' })).status, 'error');
  }
  // Sin enlace, sin permiso, sin sesión: el motivo, y nada por confirmar.
  {
    let id = await setup('EDITOR', 0);
    assert.match((await call('revoke_proposal_link', { proposalId: id })).error.message, /no tiene .*enlace/i);
    id = await setup('LECTOR');
    const denied = await call('revoke_proposal_link', { proposalId: id });
    assert.equal(denied.status, 'error');
    assert.match(denied.error.message, /lectura|permiso|solo puede consultar/i);
    assert.equal(pending().length, 0);
    resetEvalStore();
    id = await seedFreshProposal();
    assert.equal((await call('revoke_proposal_link', { proposalId: id })).status, 'error');
  }
  // El rol cambia antes de confirmar: se rechaza al confirmar.
  {
    const id = await setup();
    await call('revoke_proposal_link', { proposalId: id });
    store.setState((st) => ({ syncSettings: { ...st.syncSettings, currentUser: { ...st.syncSettings.currentUser!, role: 'LECTOR' } } }));
    assert.equal(s().confirmAgentAction(pending()[0].id).success, false);
    assert.equal(deletes.length, 0);
  }
  // El visor falla: el enlace sigue vivo y se dice; nunca se da por revocado.
  {
    const id = await setup();
    viewer(() => Response.json({ success: false, error: 'Servicio no disponible' }, { status: 503 }));
    await call('revoke_proposal_link', { proposalId: id });
    s().confirmAgentAction(pending()[0].id);
    const state = await awaitRevocation(assistantOwner(), id, 5000);
    assert.equal(state?.status, 'failed');
    const after = await call('get_proposal_deliverables', { proposalId: id, include: ['link'] });
    assert.equal(after.data.link.published, true);
    assert.match(after.warnings.join(' '), /no se pudo revocar/i);
  }
  // ── Papelera ───────────────────────────────────────────────────────────────────────────────────────────────────────────
  for (const policy of [DEFAULT_AGENT_POLICY, BYPASS]) {
    const id = await setup('EDITOR', 0, policy);
    const r = await call('move_proposal_to_trash', { id });
    assert.equal(r.status, 'pending_confirmation');
    assert.ok(!projectOf(id).isDeleted);
    const [action] = pending();
    assert.match(`${action.title} ${JSON.stringify(action.changes)}`, /Ana Prueba/);
    assert.ok(JSON.stringify(action.changes).includes(projectOf(id).client.projectId!), 'y su código');
    assert.match(JSON.stringify(action.changes), /30 días/);
    assert.match(r.warnings.join(' '), /30 días/);
    assert.equal(s().confirmAgentAction(action.id).success, true);
    assert.equal(projectOf(id).isDeleted, true);
  }
  // Con un enlace vigente, avisa: la papelera no lo revoca.
  {
    const id = await setup();
    assert.match((await call('move_proposal_to_trash', { id })).warnings.join(' '), /enlace/i);
    const reader = await setup('LECTOR');
    const denied = await call('move_proposal_to_trash', { id: reader });
    assert.equal(denied.status, 'error');
    assert.match(denied.error.message, /lectura|permiso|solo puede consultar/i);
    assert.equal(pending().length, 0);
  }
  // Sesión real: «sí» manda la única pendiente; con dos a la vez no confirma ninguna (cada una, con su botón).
  for (const [names, deleted] of [[[TRASH], true], [[REVOKE, TRASH], false]] as const) {
    const id = await setup();
    const llm = new ScriptedLlm([
      { functionCalls: names.map((name, i) => ({ id: `x${i}`, name, args: name === TRASH ? { id } : { proposalId: id } })) }, { text: 'Confirma.' }, { text: 'Listo.' },
    ]);
    const session = newEvalSession(llm);
    await session.send('bota esta propuesta');
    assert.equal(pending().length, names.length);
    await session.send('sí');
    assert.equal(!!projectOf(id).isDeleted, deleted);
    assert.equal(deletes.length, 0);
  }
  // Publicación y papelera a la vez (auditoría de Sol, 2026-12-06): «sí, bótala» publicaba. Con algo destructivo entre varias, ningún
  // texto confirma nada; el modelo recibe el porqué para pedir el botón.
  for (const text of ['Sí, bótala', 'sí']) {
    const id = await setup('EDITOR', 0);
    let published = 0;
    setPublicationExecutor(async () => { published++; return { success: true, shareUrl: SHARED_URL }; });
    const llm = new ScriptedLlm([
      { functionCalls: [{ id: 'p', name: 'publish_proposal_link', args: { proposalId: id } }, { id: 't', name: TRASH, args: { id } }] }, { text: 'Confirma.' }, { text: 'Usa los botones.' },
    ]);
    const session = newEvalSession(llm);
    await session.send('publícala y bota esta propuesta');
    assert.deepEqual(pending().map((a) => a.tool).sort(), [TRASH, 'publish_proposal_link']);
    await session.send(text);
    await new Promise((r) => setTimeout(r, 5));
    assert.deepEqual([published, !!projectOf(id).isDeleted, pending().length], [0, false, 2], `«${text}» no confirma ninguna de las dos`);
    assert.match(JSON.stringify(llm.calls.at(-1)), /notConfirmed/, 'el modelo sabe que el «sí» no aplicó nada');
    setPublicationExecutor();
  }
  // Solo la publicación espera, y se pide descartarla: no publica.
  for (const text of ['sí, descártala', 'sí, retira el enlace', 'sí']) {
    const id = await setup('EDITOR', 0);
    let published = 0;
    setPublicationExecutor(async () => { published++; return { success: true, shareUrl: SHARED_URL }; });
    const session = newEvalSession(new ScriptedLlm([{ functionCalls: [{ id: 'p', name: PUBLISH, args: { proposalId: id } }] }, { text: 'Confirma.' }, { text: 'Listo.' }]));
    await session.send('publícala');
    await session.send(text);
    await new Promise((r) => setTimeout(r, 5));
    assert.equal(published, text === 'sí' ? 1 : 0, `«${text}»`);
    setPublicationExecutor();
  }
  // Otra propuesta abierta después de pedirlo: «sí, revócalo» ya no se refiere a la de antes. Pedirlo desde otra sí vale.
  for (const switched of [true, false]) {
    const id = await setup();
    const other = { ...structuredClone(projectOf(id)), id: 'otra-propuesta', client: { ...projectOf(id).client, name: 'Berta Prueba' } };
    store.setState((st) => ({ projects: [...st.projects, other], activeView: 'simulator', activeProjectId: switched ? id : other.id }));
    const llm = new ScriptedLlm([{ functionCalls: [{ id: 'r', name: REVOKE, args: { proposalId: id } }] }, { text: 'Confirma.' }, { text: 'Listo.' }]);
    const session = newEvalSession(llm);
    await session.send('revoca el enlace de Ana');
    store.setState({ activeProjectId: other.id });
    await session.send('Sí, revócalo');
    await awaitRevocation(assistantOwner(), id, 1000);
    assert.equal(deletes.length, switched ? 0 : 1);
    assert.equal(pending().length, switched ? 1 : 0);
  }
  // La tarjeta dice la verdad: en curso mientras el visor contesta; si falla, el error y nada en la actividad.
  for (const fails of [true, false]) {
    const id = await setup();
    let release!: (r: Response) => void;
    viewer(() => new Promise<Response>((r) => { release = r; }));
    const session = newEvalSession(new ScriptedLlm([{ functionCalls: [{ id: 'r', name: REVOKE, args: { proposalId: id } }] }, { text: 'Confirma.' }]));
    await session.send('revoca el enlace');
    const card = () => turnChangeCards(session.getState().messages.at(-1) as never, { agentActivity: s().agentActivity, pendingAgentActions: s().pendingAgentActions, now: Date.now() })[0].input;
    const logged = () => s().agentActivity.some((a) => a.tool === REVOKE);
    assert.equal(session.confirmPending(pending()[0].id).success, true);
    assert.equal(card().status, 'running');
    await new Promise((r) => setTimeout(r, 5));
    release(fails ? Response.json({ success: false, error: 'Servicio no disponible' }, { status: 503 }) : ok());
    await awaitRevocation(assistantOwner(), id, 5000);
    await new Promise((r) => setTimeout(r, 5));
    assert.equal(card().status, fails ? 'error' : 'applied');
    assert.equal(!!card().error?.message, fails);
    assert.equal(logged(), !fails, 'la actividad solo guarda lo que pasó');
  }
  // Confirmada por chat y aún en la red: el modelo no la recibe como hecha.
  {
    const id = await setup();
    let release!: (r: Response) => void;
    viewer(() => new Promise<Response>((r) => { release = r; }));
    const llm = new ScriptedLlm([{ functionCalls: [{ id: 'r', name: REVOKE, args: { proposalId: id } }] }, { text: 'Confirma.' }, { text: 'Está en curso.' }]);
    const session = newEvalSession(llm);
    await session.send('revoca el enlace');
    const actionId = pending()[0].id;
    await session.send('sí');
    const request = llm.calls.at(-1)!.request as { contents: { parts: { text?: string }[] }[] };
    const { appContext } = JSON.parse(request.contents.at(-1)!.parts.at(-1)!.text!);
    assert.deepEqual([appContext.confirmedByUser, appContext.confirmedInProgress?.length], [undefined, 1]);
    assert.match(appContext.confirmedInProgressNote, /get_proposal_deliverables/);
    // Aunque la cola se llene mientras tanto, la tarjeta sigue en curso y termina en el fallo, también cuando la acción ya salió de la cola.
    const fill = (from: string) => { for (let i = 0; i < 60; i++) s().queueAgentAction({ id: `${from}${i}`, source: 'app-assistant', tool: 'edit_proposal', kind: 'draft', title: 'x', changes: [], plan: {} }); };
    const card = () => turnChangeCards(session.getState().messages.find((m) => m.role === 'assistant') as never, { agentActivity: s().agentActivity, pendingAgentActions: s().pendingAgentActions, now: Date.now() })[0].input;
    fill('a');
    assert.equal(card().status, 'running');
    await new Promise((r) => setTimeout(r, 5));
    release(Response.json({ success: false, error: 'Servicio no disponible' }, { status: 503 }));
    await awaitRevocation(assistantOwner(), id, 5000);
    await new Promise((r) => setTimeout(r, 5));
    fill('b');
    assert.equal(s().pendingAgentActions.some((a) => a.id === actionId), false);
    assert.deepEqual([card().status, card().error?.message], ['error', 'Servicio no disponible']);
  }
  // Confirmada con el botón y aún en la red: el modelo la recibe como en curso; su fallo llega al turno siguiente, salvo que la
  // conversación ya sea otra («Nueva conversación», cambio de cuenta).
  for (const restarted of [false, true]) {
    const id = await setup();
    let release!: (r: Response) => void;
    viewer(() => new Promise<Response>((r) => { release = r; }));
    const llm = new ScriptedLlm([{ functionCalls: [{ id: 'r', name: REVOKE, args: { proposalId: id } }] }, { text: 'Confirma.' }, { text: 'En curso.' }, { text: 'Vale.' }]);
    const session = newEvalSession(llm);
    const context = () => JSON.parse((llm.calls.at(-1)!.request as { contents: { parts: { text?: string }[] }[] }).contents.at(-1)!.parts.at(-1)!.text!).appContext;
    await session.send('revoca el enlace');
    assert.equal(session.confirmPending(pending()[0].id).success, true);
    await new Promise((r) => setTimeout(r, 5));
    if (restarted) session.reset();
    else {
      await session.send('¿ya está?');
      assert.deepEqual([context().confirmedByButton, context().confirmedInProgress?.length], [undefined, 1], 'en curso no es aplicado');
    }
    release(Response.json({ success: false, error: 'Servicio no disponible' }, { status: 503 }));
    await awaitRevocation(assistantOwner(), id, 5000);
    await new Promise((r) => setTimeout(r, 5));
    await session.send('hola');
    assert.equal(context().confirmationFailed?.length, restarted ? undefined : 1, restarted ? 'el fallo no pasa a la conversación nueva' : 'el fallo posterior llega al modelo');
  }
  // Cambiar de organización mientras el visor contesta: la actividad archivada también dice lo que pasó.
  for (const fails of [true, false]) {
    const id = await setup();
    let release!: (r: Response) => void;
    viewer(() => new Promise<Response>((r) => { release = r; }));
    await call(REVOKE, { proposalId: id });
    assert.equal(s().confirmAgentAction(pending()[0].id).success, true);
    // La petición sale en segundo plano: se espera a ella, no a un tiempo fijo (en un equipo cargado no bastaba).
    for (let i = 0; !release && i < 400; i++) await new Promise((r) => setTimeout(r, 5));
    const first = s().syncSettings.currentUser!;
    s().setSyncSettings({ currentUser: { ...first, organizationId: 'otra-organizacion' } });
    assert.equal(s().agentActivity.some((a) => a.tool === REVOKE), false, 'la otra organización no la ve');
    release(fails ? Response.json({ success: false, error: 'Servicio no disponible' }, { status: 503 }) : ok());
    await new Promise((r) => setTimeout(r, 20));
    s().setSyncSettings({ currentUser: first });
    assert.equal(s().agentActivity.some((a) => a.tool === REVOKE), !fails, fails ? 'falló: no consta' : 'el visor la revocó: consta');
  }
  // Papelera primero: la revocación ya preparada de esa propuesta se puede completar.
  {
    const id = await setup();
    await call(REVOKE, { proposalId: id });
    await call(TRASH, { id });
    const of = (tool: string) => pending().find((a) => a.tool === tool)!.id;
    const revoke = of(REVOKE);
    assert.equal(s().confirmAgentAction(of(TRASH)).success, true);
    assert.deepEqual(s().confirmAgentAction(revoke).error, undefined);
    await awaitRevocation(assistantOwner(), id, 1000);
    assert.ok(ShareProposalService.isShareUrlRevoked(SHARED_URL));
  }
  // «no, déjalo» y «ok gracias», aunque el modelo la vuelva a preparar sin que se la pidan: el enlace sigue vivo.
  {
    const id = await setup();
    const revoke = (call: string) => ({ functionCalls: [{ id: call, name: REVOKE, args: { proposalId: id } }] });
    const session = newEvalSession(new ScriptedLlm([revoke('a'), { text: 'Confirma.' }, revoke('b'), { text: 'Confirma.' }, { text: 'De nada.' }]));
    for (const text of ['anula el enlace', 'no, dejalo', 'ok gracias']) await session.send(text);
    await new Promise((r) => setTimeout(r, 5));
    assert.equal(deletes.length, 0);
    assert.equal(ShareProposalService.isShareUrlRevoked(SHARED_URL), false);
  }
  // «Sí, pero por 30 días»: la tarjeta de 30 reemplaza a la de 15, que ya no puede publicar.
  {
    const id = await setup('EDITOR', 0);
    const days: number[] = [];
    setPublicationExecutor(async (_p, _s, validityDays) => { days.push(validityDays); return { success: true, shareUrl: SHARED_URL }; });
    const publish = (call: string, validityDays: number) => ({ functionCalls: [{ id: call, name: PUBLISH, args: { proposalId: id, validityDays } }] });
    const session = newEvalSession(new ScriptedLlm([publish('a', 15), { text: 'Confirma.' }, publish('b', 30), { text: 'Confirma.' }, { text: 'Listo.' }]));
    await session.send('publícala');
    const old = pending()[0].id;
    await session.send('sí, pero ponlo por 30 días');
    assert.equal(pending().length, 1, 'solo espera la última');
    assert.equal(session.confirmPending(old).success, false);
    await session.send('sí');
    await new Promise((r) => setTimeout(r, 5));
    assert.deepEqual(days, [30]);
    // La de otra propuesta no se toca.
    const other = { ...structuredClone(projectOf(id)), id: 'otra-propuesta' };
    store.setState((st) => ({ projects: [...st.projects, other] }));
    await call(PUBLISH, { proposalId: id });
    await call(PUBLISH, { proposalId: other.id });
    assert.equal(pending().length, 2);
    setPublicationExecutor();
  }
  // Con una publicación en la red, otra con distinta vigencia no se da por hecha.
  {
    const id = await setup('EDITOR', 0);
    let release!: () => void;
    setPublicationExecutor(() => new Promise((r) => { release = () => r({ success: true, shareUrl: SHARED_URL }); }));
    await call(PUBLISH, { proposalId: id, validityDays: 15 });
    assert.equal(s().confirmAgentAction(pending()[0].id).success, true);
    await call(PUBLISH, { proposalId: id, validityDays: 30 });
    assert.match(s().confirmAgentAction(pending()[0].id).error ?? '', /en curso/);
    await new Promise((r) => setTimeout(r, 5));
    release();
    setPublicationExecutor();
  }
  // Un «sí» que falla o que llega a una tarjeta caducada: el modelo lo sabe y no lo da por hecho.
  for (const why of ['falla', 'caducada'] as const) {
    const id = await setup();
    const llm = new ScriptedLlm([{ functionCalls: [{ id: 'r', name: REVOKE, args: { proposalId: id } }] }, { text: 'Confirma.' }, { text: 'No se pudo.' }]);
    const session = newEvalSession(llm);
    await session.send('revoca el enlace');
    if (why === 'caducada') store.setState((st) => ({ pendingAgentActions: st.pendingAgentActions.map((a) => ({ ...a, expiresAt: new Date(Date.now() - 1000).toISOString() })) }));
    else localStorage.removeItem(ShareProposalService.getHistoryScopeKey()!); // ese enlace ya no está entre los vigentes
    await session.send('sí');
    const request = llm.calls.at(-1)!.request as { contents: { parts: { text?: string }[] }[] };
    const { appContext } = JSON.parse(request.contents.at(-1)!.parts.at(-1)!.text!);
    assert.equal(deletes.length, 0);
    assert.equal(appContext.confirmedByUser, undefined);
    assert.equal(appContext.confirmationFailed?.length, 1, why);
    assert.match(appContext.confirmationFailed[0].error, why === 'caducada' ? /caduc/i : /enlace/i);
  }
  // Sin poder consultar el historial de la organización no se afirma que no hay enlace: puede haberlo publicado otro equipo.
  for (const answer of [() => Response.json({ success: false }, { status: 500 }), () => { throw new TypeError('sin red'); }]) {
    const id = await setup('EDITOR', 0);
    setSharedHistorySync();
    globalThis.fetch = (async () => answer()) as typeof fetch;
    const revoke = await call(REVOKE, { proposalId: id });
    assert.equal(revoke.error.code, 'link_check_failed');
    assert.match(revoke.error.message, /no se pudo comprobar/i);
    const { link } = (await call('get_proposal_deliverables', { proposalId: id, include: ['link'] })).data;
    assert.equal(link.published, false);
    assert.match(link.reason, /no se pudo comprobar/i);
    assert.doesNotMatch(link.reason, /no tiene un enlace/);
    assert.match(linkNotice(link) ?? '', /no se pudo comprobar/i, 'la tarjeta también lo dice');
  }
  // Revocado y sin historial después: se sabe que ese ya no funciona.
  {
    const id = await setup();
    await call(REVOKE, { proposalId: id });
    s().confirmAgentAction(pending()[0].id);
    await awaitRevocation(assistantOwner(), id, 1000);
    setSharedHistorySync(async () => ({ errors: 1 }));
    assert.match((await call('get_proposal_deliverables', { proposalId: id, include: ['link'] })).data.link.reason, /se revocó: ya no funciona/);
  }
  // ── El contrato externo no cambia ──────────────────────────────────────────────────────────────────────────────────────
  {
    const id = await setup('EDITOR', 0, { ...DEFAULT_AGENT_POLICY, external: { read: 'allow', draft: 'allow', guarded: 'allow' } });
    const external = await executeAgentTool({ name: 'move_proposal_to_trash', args: { id } }, { source: 'mcp', owner: assistantOwner() });
    assert.equal(external.status, 'applied', 'un agente externo en modo sin confirmación sigue igual');
    assert.equal(listAgentTools('mcp').some((t) => t.name === 'revoke_proposal_link'), false);
    for (const name of ['revoke_proposal_link', 'move_proposal_to_trash']) assert.ok(listAssistantToolset().some((t) => t.name === name));
  }
} finally { globalThis.fetch = realFetch; }
console.log('revocar y papelera desde el asistente: OK');
