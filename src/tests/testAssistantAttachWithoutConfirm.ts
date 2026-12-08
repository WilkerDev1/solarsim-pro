// Ajuste «Anexar archivos sin pedir confirmación» (Ajustes → Agentes, asistente de la app; apagado de fábrica).
//  · Apagado: `attach_file_to_proposal` queda pendiente de confirmación, como siempre (también con bypass).
//  · Encendido: se aplica al momento, con actividad y Deshacer, que quita el anexo.
//  · La preferencia de «Borradores» y «Cambios sensibles» de este equipo manda sobre el ajuste (confirmar confirma, bloquear
//    bloquea); el perfil de precios no interviene, porque un anexo no es un precio.
//  · No toca lo que siempre se confirma (papelera, publicar, revocar, alternativa de catálogo, escaneo) ni a los agentes externos.
//  · Se guarda con la política del equipo y se lee al hidratar; un valor que no sea `true` es apagado.
//  · La regla de petición expresa (declaración, instrucciones y marcadores) no cambia; el modelo lee el caso en el resultado.
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { PDFDocument } from 'pdf-lib';
import { AgentPermissionsFields, AgentPermissionsPanel } from '../components/settings/sections/agents/AgentPermissionsPanel';
import { ALWAYS_CONFIRM_TOOLS, APP_ASSISTANT_ALWAYS_CONFIRM_TOOLS } from '../features/agentTools/registry';
import { decideAgentToolPermission } from '../features/agentTools/permissionProfile';
import { appAssistantConductLayer } from '../features/agentTools/appAssistant/instructions';
import { executeAssistantToolset, listAssistantToolset } from '../features/agentTools/appAssistant/toolset';
import { assistantOwner } from '../features/assistant/tools';
import { buildChangeCardView } from '../features/assistantFeedback/changeCardModel';
import { ChangeCard } from '../features/assistantFeedback/ChangeCard';
import type { AssistantSession } from '../features/assistant/session/assistantSession';
import { PDFAttachmentStorage } from '../services/pdfAttachmentStorage';
import { serializeSimulationStore } from '../store/persistence/serializeSimulationStore';
import { hydrateSimulationStore } from '../store/persistence/hydrateSimulationStore';
import { DEFAULT_AGENT_POLICY, normalizeAgentPolicy, type AgentPolicy } from '../store/slices/agentSlice';
import { useSimulationStore } from '../store/useSimulationStore';
import type { SimulationStore } from '../store/types';
import { assertHistoryClosed, frOf, lastAssistant, newEvalSession, offerCatalog, projectOf, resetEvalStore, seedFreshProposal } from './support/assistantHarness';
import { ScriptedLlm } from './support/scriptedLlm';

const s = () => useSimulationStore.getState();
const invoiceDoc = await PDFDocument.create();
invoiceDoc.addPage([595, 842]);
const invoiceBytes = (await invoiceDoc.save()).slice().buffer as ArrayBuffer;
const chatFile = (name: string) => ({ name, arrayBuffer: async () => invoiceBytes });
const annexes = (id: string) => projectOf(id).customization?.attachedPdfs ?? [];
const setPolicy = (patch: Partial<AgentPolicy>) => s().setAgentPolicy(patch);

// ── 1. De fábrica apagado; solo `true` lo enciende; viaja con la política del equipo ─────────────────────────────────────
assert.equal(DEFAULT_AGENT_POLICY.appAssistantAttachWithoutConfirm, false, 'apagado de fábrica');
assert.equal(normalizeAgentPolicy(undefined).appAssistantAttachWithoutConfirm, false);
assert.equal(normalizeAgentPolicy({ internal: DEFAULT_AGENT_POLICY.internal } as AgentPolicy).appAssistantAttachWithoutConfirm, false, 'lo guardado antes del ajuste');
for (const junk of ['true', 1, null, {}, 'on']) assert.equal(normalizeAgentPolicy({ appAssistantAttachWithoutConfirm: junk } as any).appAssistantAttachWithoutConfirm, false);
assert.equal(normalizeAgentPolicy({ appAssistantAttachWithoutConfirm: true }).appAssistantAttachWithoutConfirm, true);

// ── 2. La decisión, pura: quién manda sobre el ajuste ────────────────────────────────────────────────────────────────────
{
  const policy = (patch: Partial<AgentPolicy['internal']> = {}, extra: Partial<AgentPolicy> = {}): AgentPolicy =>
    ({ ...DEFAULT_AGENT_POLICY, internal: { ...DEFAULT_AGENT_POLICY.internal, ...patch }, appAssistantAttachWithoutConfirm: true, ...extra });
  // Lo que la app pide para el anexo del chat: protegida, fuera de la edición en vivo y de las que siempre se confirman.
  const attach = { source: 'app-assistant', kind: 'guarded', scope: 'shared', undoable: false, chatAttachment: true } as const;
  assert.equal(decideAgentToolPermission({ ...policy(), appAssistantAttachWithoutConfirm: false }, attach), 'confirm', 'apagado: confirma');
  assert.equal(decideAgentToolPermission({ ...policy({ guarded: 'allow' }), appAssistantAttachWithoutConfirm: false }, attach), 'confirm', 'apagado: ni el bypass lo salta');
  assert.equal(decideAgentToolPermission(policy(), attach), 'apply', 'encendido: se aplica');
  assert.equal(decideAgentToolPermission(policy({ draft: 'confirm' }), attach), 'confirm', '«Borradores: pedir confirmación» manda');
  assert.equal(decideAgentToolPermission(policy({ draft: 'confirm', guarded: 'allow' }), attach), 'confirm', 'y el bypass de lo sensible no lo aplica por su cuenta');
  assert.equal(decideAgentToolPermission(policy({ draft: 'deny' }), attach), 'deny', '«Borradores: bloquear» bloquea');
  assert.equal(decideAgentToolPermission(policy({ guarded: 'deny' }), attach), 'deny', '«Cambios sensibles: bloquear» bloquea');
  for (const profile of ['live-edit', 'confirm-manual-prices', 'confirm'] as const)
    assert.equal(decideAgentToolPermission(policy({}, { appAssistantProfile: profile }), attach), 'apply', `el perfil de precios (${profile}) no decide sobre un anexo`);
  // Nada más cambia de decisión con el ajuste encendido: lo que siempre se confirma llega sin `chatAttachment`.
  for (const on of [true, false]) {
    const p = { ...policy({ guarded: 'allow' }), appAssistantAttachWithoutConfirm: on };
    assert.equal(decideAgentToolPermission(p, { source: 'app-assistant', kind: 'guarded', scope: 'shared', undoable: false }), 'confirm', 'papelera, publicar, revocar: confirmación');
    assert.equal(decideAgentToolPermission(p, { source: 'app-assistant', kind: 'guarded', scope: 'proposal', undoable: false }), 'confirm');
    assert.equal(decideAgentToolPermission({ ...p, internal: DEFAULT_AGENT_POLICY.internal }, { source: 'app-assistant', kind: 'guarded', scope: 'shared', undoable: true }), 'confirm', 'lo compartido sigue confirmándose');
  }
  // Los agentes externos nunca leen el ajuste.
  assert.equal(decideAgentToolPermission(policy(), { ...attach, source: 'mcp' }), 'confirm');
  assert.equal(decideAgentToolPermission(policy({}, { external: { read: 'allow', draft: 'allow', guarded: 'allow' } }), { ...attach, source: 'mcp' }), 'confirm');
}
for (const tool of ['publish_proposal_link', 'revoke_proposal_link', 'suggest_equipment_alternative', 'apply_scan_draft', 'attach_file_to_proposal'])
  assert.ok(ALWAYS_CONFIRM_TOOLS.has(tool), `${tool} sigue entre las que siempre se confirman`);
assert.ok(APP_ASSISTANT_ALWAYS_CONFIRM_TOOLS.has('move_proposal_to_trash'));

// ── 3. En la sesión: apagado → pendiente; encendido → aplicado con actividad y Deshacer ──────────────────────────────────
resetEvalStore({ catalog: offerCatalog(), view: 'dashboard' });
const llm = new ScriptedLlm();
const session: AssistantSession = newEvalSession(llm);
const proposalId = await seedFreshProposal();
await session.addFiles([chatFile('factura-sintetica.pdf')]);
const fileId = session.getState().files[0].id;
const attachCall = (id: string) => ({ functionCalls: [{ id, name: 'attach_file_to_proposal', args: { proposalId, fileId, title: 'Factura del cliente' } }] });

let seen: Record<string, any> = {};
llm.push(attachCall('off-1'), (call) => { seen = frOf(call).response; return { text: 'Confirma en la tarjeta para anexar la factura.' }; });
await session.send('Anexa la factura al PDF de la propuesta');
llm.assertDone();
assert.equal(seen.status, 'pending_confirmation', 'apagado: como siempre');
assert.match(seen.warnings.join(' '), /si confirmas/);
assert.equal(annexes(proposalId).length, 0);
session.rejectPending(lastAssistant(session).turn.pendingConfirmations[0].actionId);
assert.equal(s().agentActivity.filter((a) => a.tool === 'attach_file_to_proposal').length, 0);

setPolicy({ appAssistantAttachWithoutConfirm: true });
llm.push(attachCall('on-1'), (call) => { seen = frOf(call).response; return { text: 'Anexé la factura al PDF entregable; puedes deshacerlo desde la tarjeta.' }; });
await session.send('Anexa la factura al PDF de la propuesta');
llm.assertDone();
assert.equal(seen.status, 'applied', `encendido: se aplica (${JSON.stringify(seen.error)})`);
assert.equal(seen.proposalId, proposalId, 'el resultado dice a qué propuesta');
assert.ok(seen.proposal, 'y trae su resumen vivo');
assert.equal(seen.actionId, undefined, 'sin acción pendiente');
assert.doesNotMatch(seen.warnings.join(' '), /si confirmas/, 'el aviso no habla de una confirmación que ya no existe');
assert.match(seen.warnings.join(' '), /PDF entregable/);
assert.deepEqual(annexes(proposalId).map((a) => [a.title, a.origin, a.enabled]), [['Factura del cliente', 'manual', true]]);
assert.equal((await PDFAttachmentStorage.getAttachment(annexes(proposalId)[0].id))?.byteLength, invoiceBytes.byteLength, 'con sus bytes en este equipo');
const reply = lastAssistant(session);
assert.equal(reply.turn.pendingConfirmations.length, 0);
assert.equal(reply.turn.tools[reply.turn.toolOrder[0]].status, 'applied');
const activity = s().agentActivity.find((a) => a.tool === 'attach_file_to_proposal')!;
assert.ok(activity, 'queda en la actividad');
assert.equal(activity.status, 'applied');
assert.equal(activity.source, 'app-assistant');
assert.equal(activity.targetId, proposalId);
assert.ok(activity.undo, 'con deshacer');
assert.equal(seen.activityId, activity.id);
const card = reply.changeCards?.[0]?.input;
assert.equal(card?.status, 'applied', 'la tarjeta del cambio es la de un cambio aplicado');
assert.equal(card?.activityId, activity.id, 'y lleva su Deshacer');
{
  const view = buildChangeCardView(card!);
  assert.equal(view.actions.undo, true, 'con el botón Deshacer');
  assert.equal(view.actions.confirm, false, 'sin botón de confirmar');
  assert.equal(view.results.kind, 'none', 'sin cifras falsas de contrato');
  const html = renderToStaticMarkup(React.createElement(ChangeCard, { input: card!, onUndo: () => {} }));
  assert.match(html, /factura-sintetica\.pdf \(1 pág\.\)/, `la tarjeta dice qué archivo: ${html}`);
  assert.match(html, /PDF entregable/);
  assert.match(html, /Deshacer/);
  assert.doesNotMatch(html, /Confirmar|si confirmas|Precio de contrato/);
}
assertHistoryClosed(session, 'anexo sin confirmación');
const undone = session.undoActivity(activity.id);
assert.equal(undone.success, true, undone.error);
assert.equal(annexes(proposalId).length, 0, 'Deshacer quita el anexo');

// ── 4. La preferencia de este equipo manda sobre el ajuste ───────────────────────────────────────────────────────────────
const ctx = (callId: string) => ({ source: 'app-assistant' as const, owner: assistantOwner(), turnId: `t-${callId}`, callId });
const run = (callId: string) => executeAssistantToolset({ name: 'attach_file_to_proposal', args: { proposalId, fileId } }, ctx(callId));
setPolicy({ internal: { read: 'allow', draft: 'confirm', guarded: 'confirm' } });
const strict = await run('strict');
assert.equal(strict.status, 'pending_confirmation', '«Borradores: pedir confirmación» sigue pidiéndola');
assert.match(strict.warnings.join(' '), /si confirmas/);
assert.equal(annexes(proposalId).length, 0);
// Si «Borradores» pasa a «Bloquear» con el anexo ya pendiente, confirmar tampoco lo aplica: manda la política de hoy.
setPolicy({ internal: { read: 'allow', draft: 'deny', guarded: 'confirm' } });
assert.equal(s().confirmAgentAction(strict.actionId!).success, false, 'bloqueado al confirmar');
assert.equal(annexes(proposalId).length, 0);
s().rejectAgentAction(strict.actionId!);
setPolicy({ internal: { read: 'allow', draft: 'deny', guarded: 'confirm' } });
assert.equal((await run('draft-deny')).error?.code, 'denied');
setPolicy({ internal: { read: 'allow', draft: 'allow', guarded: 'deny' } });
assert.equal((await run('guarded-deny')).error?.code, 'denied');
assert.ok(!listAssistantToolset().some((t) => t.name === 'attach_file_to_proposal'), 'bloqueada: ni se declara');
assert.equal(annexes(proposalId).length, 0);
// El perfil más estricto de precios no cambia el anexo: el ajuste es la decisión expresa sobre anexos.
setPolicy({ internal: DEFAULT_AGENT_POLICY.internal, appAssistantProfile: 'confirm' });
const withStrictPrices = await run('strict-prices');
assert.equal(withStrictPrices.status, 'applied');
assert.equal(s().undoAgentActivity(withStrictPrices.activityId!).success, true);
// Sin permiso de escritura (LECTOR con sesión) no se anexa nada.
{
  const before = s().syncSettings;
  useSimulationStore.setState({ syncSettings: { ...before, authToken: 'synthetic', currentUser: { id: 'u', email: 'lector@example.test', name: 'Lector', role: 'LECTOR', organizationId: 'org-qa' } as never } });
  const reader = await run('reader');
  assert.equal(reader.status, 'error', 'un lector no anexa');
  useSimulationStore.setState({ syncSettings: before });
  assert.equal(annexes(proposalId).length, 0);
}

// ── 5. El ajuste no afecta a la papelera (ni con bypass) ─────────────────────────────────────────────────────────────────
setPolicy({ internal: { read: 'allow', draft: 'allow', guarded: 'allow' }, appAssistantProfile: 'live-edit' });
assert.equal(s().agentPolicy.appAssistantAttachWithoutConfirm, true, 'el ajuste sigue encendido');
const trash = await executeAssistantToolset({ name: 'move_proposal_to_trash', args: { id: proposalId } }, ctx('trash'));
assert.equal(trash.status, 'pending_confirmation', 'mandar a la papelera siempre se confirma');
assert.ok(!projectOf(proposalId).isDeleted);
s().rejectAgentAction(trash.actionId!);
// Y con bypass + ajuste, el anexo también se aplica (dos permisos expresos).
const bypass = await run('bypass');
assert.equal(bypass.status, 'applied');

// ── 6. Se guarda y se lee al reiniciar ───────────────────────────────────────────────────────────────────────────────────
{
  const persisted = JSON.parse(JSON.stringify(serializeSimulationStore(s()))) as SimulationStore;
  assert.equal(persisted.agentPolicy.appAssistantAttachWithoutConfirm, true, 'viaja con la política de este equipo');
  hydrateSimulationStore(persisted);
  assert.equal(persisted.agentPolicy.appAssistantAttachWithoutConfirm, true, 'se conserva al hidratar');
  const legacy = JSON.parse(JSON.stringify(serializeSimulationStore(s()))) as SimulationStore;
  delete (legacy.agentPolicy as Partial<AgentPolicy>).appAssistantAttachWithoutConfirm;
  hydrateSimulationStore(legacy);
  assert.equal(legacy.agentPolicy.appAssistantAttachWithoutConfirm, false, 'lo guardado antes del ajuste: apagado');
  // Una sesión nueva tras «reiniciar» lee el ajuste guardado: aplica sin tarjeta.
  useSimulationStore.setState({ agentPolicy: persisted.agentPolicy });
  const llm2 = new ScriptedLlm();
  const session2 = newEvalSession(llm2);
  await session2.addFiles([chatFile('ficha.pdf')]);
  const id2 = session2.getState().files[0].id;
  let status = '';
  llm2.push({ functionCalls: [{ id: 'r1', name: 'attach_file_to_proposal', args: { proposalId, fileId: id2 } }] }, (call) => { status = frOf(call).response.status; return { text: 'Anexada.' }; });
  await session2.send('Anexa esta ficha a la propuesta');
  llm2.assertDone();
  assert.equal(status, 'applied');
}

// ── 7. Interfaz: un interruptor discreto junto al perfil, con su ayuda en el ⓘ ───────────────────────────────────────────
{
  const render = (on: boolean) => renderToStaticMarkup(React.createElement(AgentPermissionsFields, { policy: { ...DEFAULT_AGENT_POLICY, appAssistantAttachWithoutConfirm: on }, setAgentPolicy: () => {} }));
  const switchOf = (html: string) => html.match(/<input[^>]*id="agent-attach-without-confirm"[^>]*>/)?.[0] ?? '';
  const off = render(false);
  assert.match(off, /Anexar archivos sin pedir confirmación/);
  assert.match(switchOf(off), /role="switch"/);
  assert.doesNotMatch(switchOf(off), /checked=""/, 'apagado');
  assert.equal(off.match(/id="agent-attach-without-confirm"/g)?.length, 1, 'solo en el asistente de la app, no en los agentes externos');
  assert.match(switchOf(render(true)), /checked=""/, 'encendido');
  assert.match(renderToStaticMarkup(React.createElement(AgentPermissionsPanel)), /id="agent-attach-without-confirm"/, 'el panel de Ajustes lo incluye');
  const source = (await import('node:fs')).readFileSync(new URL('../components/settings/sections/agents/AgentPermissionsPanel.tsx', import.meta.url), 'utf8');
  assert.match(source, /Cuando pidas al asistente anexar un archivo del chat a la propuesta, lo hará de inmediato\. Puedes deshacerlo desde la tarjeta del cambio\./);
  assert.match(source, /setAgentPolicy\(\{ appAssistantAttachWithoutConfirm: e\.target\.checked \}\)/);
}

// ── 8. La regla de petición expresa no cambia y ninguna frase promete una confirmación que puede no ocurrir ──────────────
{
  setPolicy({ ...DEFAULT_AGENT_POLICY, appAssistantAttachWithoutConfirm: true });
  const on = listAssistantToolset().find((t) => t.name === 'attach_file_to_proposal')!;
  setPolicy({ appAssistantAttachWithoutConfirm: false });
  const off = listAssistantToolset().find((t) => t.name === 'attach_file_to_proposal')!;
  assert.deepEqual(on, off, 'la declaración es la misma con el ajuste encendido o apagado: el caso lo dice el resultado');
  assert.match(off.description, /^Solo si el usuario pide expresamente anexar o incluir el archivo en el PDF/);
  assert.match(off.description, /Usar sus datos \(factura, ficha, hoja\) no es pedir anexarlo\./);
  assert.doesNotMatch(off.description, /siempre espera confirmación/);
  assert.equal(off.kind, 'guarded');
  assert.match(appAssistantConductLayer(), /únicamente si el usuario pide expresamente anexarlos o incluirlos en el PDF, y avisa que saldrán en el entregable/);
}

console.log('PASS: anexar sin confirmación es opcional, apagado de fábrica, obedece a la preferencia del equipo y no toca lo que siempre se confirma.');
