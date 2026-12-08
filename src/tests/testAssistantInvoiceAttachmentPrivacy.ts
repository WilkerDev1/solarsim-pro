// P2 (privacidad — barrera dura): «usar los datos de la factura» no es «anexar la factura al entregable». Un anexo manual
// sale completo al final del PDF, se hereda al duplicar y se sube a la organización, así que en el asistente de la app:
//  · Crear una propuesta con una factura adjunta deja 0 anexos, no guarda bytes y no hay nada que subir.
//  · Incluso si un modelo equivocado llama a `attach_file_to_proposal` sin permiso (incluso con bypass `guarded: 'allow'`),
//    la app exige confirmación humana (`pending_confirmation`), muestra archivo y destino (sin precio de contrato), y
//    Cancelar/Rechazar no persiste ni sube nada.
//  · Al Confirmar sí persiste el anexo y sus bytes, y Deshacer lo quita limpiamente.
//  · Los marcadores de los adjuntos no invitan a anexar; el contrato compartido (`shared/`) permanece intacto.
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { PDFDocument } from 'pdf-lib';
import { findAgentTool } from '../../shared/agentTools/definitions';
import { ALWAYS_CONFIRM_TOOLS } from '../features/agentTools/registry';
import { appAssistantConductLayer } from '../features/agentTools/appAssistant/instructions';
import { listAssistantToolset } from '../features/agentTools/appAssistant/toolset';
import { buildChangeCardView } from '../features/assistantFeedback/changeCardModel';
import { ChangeCard } from '../features/assistantFeedback/ChangeCard';
import type { AssistantSession } from '../features/assistant/session/assistantSession';
import type { LlmContent } from '../services/llm/types';
import { PDFAttachmentStorage } from '../services/pdfAttachmentStorage';
import { createManualAnnexRegistry } from '../store/sync/manualAnnexRegistry';
import { manualAnnexCandidates, runManualAnnexSync } from '../store/sync/manualAnnexSync';
import { useSimulationStore } from '../store/useSimulationStore';
import type { ProjectSimulation } from '../types';
import { assertHistoryClosed, frOf, lastAssistant, newEvalSession, offerCatalog, projectOf, req, resetEvalStore } from './support/assistantHarness';
import { ScriptedLlm } from './support/scriptedLlm';

const s = () => useSimulationStore.getState();

// Espía de los bytes de anexos: todo lo que se guarda en este equipo pasa por aquí.
const saved: string[] = [];
const originalSave = PDFAttachmentStorage.saveAttachment.bind(PDFAttachmentStorage);
PDFAttachmentStorage.saveAttachment = async (id, projectId, fileName, buffer) => {
  saved.push(fileName);
  return originalSave(id, projectId, fileName, buffer);
};

const invoiceDoc = await PDFDocument.create();
invoiceDoc.addPage([595, 842]);
invoiceDoc.addPage([595, 842]);
const invoiceBytes = (await invoiceDoc.save()).slice().buffer as ArrayBuffer;
const chatFile = (name: string, bytes: ArrayBuffer) => ({ name, arrayBuffer: async () => bytes });
/** Por encima del presupuesto en línea (6 MB) y por debajo del tope (8 MB): solo viaja su referencia. */
const bigBytes = (() => {
  const view = new Uint8Array(7 * 1024 * 1024);
  view.set(new TextEncoder().encode('%PDF-1.4 factura sintética grande'));
  return view.buffer as ArrayBuffer;
})();

const markersOf = (contents: readonly LlmContent[]) =>
  contents.flatMap((c) => c.parts).flatMap((p) => (p.type === 'text' && p.text.startsWith('Archivo adjunto «') ? [p.text] : []));
function assertDataOnlyMarker(marker: string | undefined, fileId: string, label: string) {
  assert.ok(marker, `${label}: el adjunto lleva su marcador`);
  assert.ok(marker!.includes(`id ${fileId}`), `${label}: conserva el id, por si el usuario sí pide anexarlo`);
  assert.match(marker!, /extract_invoice/, `${label}: se puede leer como dato`);
  assert.doesNotMatch(marker!, /para anexarlo|dossier|attach_file_to_proposal con su id/i, `${label}: no invita a anexar (${marker})`);
  assert.match(marker!, /no lo anexes salvo que el usuario pida expresamente incluirlo en la propuesta o en el PDF/i, `${label}: exige petición explícita (${marker})`);
}

const SERVER = 'https://api.qa.invalid';
const assertNoManualUpload = async (projectId: string) => {
  const synced: ProjectSimulation = { ...projectOf(projectId), organizationId: 'org-qa', syncServerUrl: SERVER, syncStatus: 'synced', version: 1, isDeleted: false };
  const registry = createManualAnnexRegistry();
  assert.deepEqual(manualAnnexCandidates([synced], SERVER, 'org-qa', true, registry, Date.now()), []);
  const forbidden = async () => { throw new Error('no debe subirse nada'); };
  const report = await runManualAnnexSync({
    serverUrl: SERVER, organizationId: 'org-qa', canWrite: true, projects: [synced], registry,
    attachmentBytes: forbidden, listLinks: forbidden, putLink: forbidden, upload: forbidden,
  });
  assert.equal(report.processed, 0);
};

try {
  resetEvalStore({ catalog: offerCatalog(), view: 'dashboard' });

  // ── 1. «Usa esta factura para crear una propuesta»: datos sí, anexo no ─────────────────────────────────────────────────
  const llm = new ScriptedLlm();
  const session: AssistantSession = newEvalSession(llm);
  await session.addFiles([chatFile('factura-sintetica.pdf', invoiceBytes)]);
  const fileId = session.getState().files[0].id;
  const sentMarker = (client: ScriptedLlm, index: number) => markersOf(req(client.calls[index]).contents)[0];
  const readings = Array.from({ length: 12 }, (_, i) => ({ month: i + 1, year: 2026, kWh: 700 + i }));
  llm.push(
    { functionCalls: [{ id: 'x1', name: 'extract_invoice', args: { fileId } }] },
    { data: { clientName: 'Cliente Ficticio QA', distributor: 'EDESUR', tariffCode: 'BTS1', readings, issues: [] } },
    (call) => ({ functionCalls: [{ id: 'x2', name: 'create_proposal', args: { extractionId: frOf(call).response.data.extractionId } }] }),
    { text: 'Creé la propuesta con los datos de la factura.' },
  );
  await session.send('Usa los datos de esta factura para crear una propuesta');
  llm.assertDone();
  assertDataOnlyMarker(sentMarker(llm, 0), fileId, 'turno actual, en línea');
  assert.equal(lastAssistant(session).outcome, 'finished');
  const created = s().projects.find((p) => p.client.name === 'Cliente Ficticio QA')!;
  assert.ok(created, 'la propuesta nace con los datos de la factura');
  assert.deepEqual(created.monthlyConsumption, readings.map((r) => r.kWh));
  assert.equal((created.customization?.attachedPdfs ?? []).length, 0, '0 anexos');
  assert.deepEqual(saved, [], 'no se guarda ningún byte en el almacén de anexos');
  await assertNoManualUpload(created.id);

  // ── 2. Barrera dura (modelo equivocado + bypass): pedir anexar NO guarda ni sube nada; Cancelar lo descarta limpio ───
  // Incluso con bypass explícito (`guarded: 'allow'`), anexar un archivo del chat SIEMPRE exige confirmación en la UI.
  useSimulationStore.setState({
    agentPolicy: { ...s().agentPolicy, internal: { ...s().agentPolicy.internal, guarded: 'allow' } },
  });
  let pendingResponse: unknown;
  llm.push(
    { functionCalls: [{ id: 'm1', name: 'attach_file_to_proposal', args: { proposalId: created.id, fileId, title: 'Factura del cliente' } }] },
    (call) => {
      pendingResponse = frOf(call).response;
      return { text: 'El anexo quedó esperando tu confirmación antes de incluirlo en el PDF.' };
    },
  );
  await session.send('Usa los datos de la factura (simulación de llamada errónea del modelo)');
  llm.assertDone();
  assert.equal((pendingResponse as { status: string }).status, 'pending_confirmation', 'una llamada errónea del modelo nunca guarda el anexo por sí sola');
  assert.equal((projectOf(created.id).customization?.attachedPdfs ?? []).length, 0, 'sin confirmar: 0 anexos en la propuesta');
  assert.deepEqual(saved, [], 'sin confirmar: 0 bytes guardados en PDFAttachmentStorage');
  await assertNoManualUpload(created.id);

  // La tarjeta de confirmación muestra archivo y destino (PDF entregable), sin precio de contrato falso.
  const pendingMsg = lastAssistant(session);
  const pendingTurn = pendingMsg.turn;
  const pendingTool = pendingTurn.tools[pendingTurn.toolOrder[0]];
  assert.equal(pendingTool.status, 'pending_confirmation');
  const pendingAction = pendingTurn.pendingConfirmations[0];
  assert.ok(pendingAction?.actionId, 'la acción pendiente tiene actionId');
  const cardInput = pendingMsg.changeCards?.[0]?.input;
  assert.ok(cardInput, 'la acción pendiente genera tarjeta de confirmación en el mensaje');
  const cardView = buildChangeCardView(cardInput);
  assert.equal(cardView.results.kind, 'none', 'no muestra métricas falsas de contrato');
  const html = renderToStaticMarkup(React.createElement(ChangeCard, { input: cardInput }));
  assert.match(html, /factura-sintetica\.pdf/i, `la tarjeta muestra el archivo: ${html}`);
  assert.match(html, /2 págs\./i, `la tarjeta muestra las páginas: ${html}`);
  assert.match(html, /Cliente Ficticio QA/i, `la tarjeta muestra el destino: ${html}`);
  assert.match(html, /PDF entregable/i, `la tarjeta avisa que va al PDF entregable: ${html}`);
  assert.doesNotMatch(html, /Precio de contrato/i, 'no muestra precio de contrato');

  // Cancelar/Rechazar no persiste ni sube nada.
  session.rejectPending(pendingAction.actionId);
  assert.equal(s().pendingAgentActions.find((a) => a.id === pendingAction.actionId)?.status, 'rejected');
  assert.equal((projectOf(created.id).customization?.attachedPdfs ?? []).length, 0, 'tras cancelar: 0 anexos');
  assert.deepEqual(saved, [], 'tras cancelar: 0 bytes persistidos');
  await assertNoManualUpload(created.id);

  // ── 3. Turnos siguientes: la referencia en el historial tampoco invita a anexar ────────────────────────────────────────
  assertDataOnlyMarker(markersOf(session.history())[0], fileId, 'historial');
  assert.match(markersOf(session.history())[0], /Ya no va en línea \(turno anterior\): reléelo con read_chat_file y su id/, 'el marcador del historial dice cómo releerlo, no cómo anexarlo');
  llm.push({ text: 'Usé los doce consumos de la factura.' });
  await session.send('¿Qué consumo usaste?');
  llm.assertDone();
  assertDataOnlyMarker(sentMarker(llm, llm.calls.length - 1), fileId, 'turno posterior');
  assert.equal((projectOf(created.id).customization?.attachedPdfs ?? []).length, 0);

  // ── 4. Camino positivo con confirmación explícita: Confirmar persiste y Deshacer revierte ──────────────────────────────
  llm.push(
    { functionCalls: [{ id: 'a1', name: 'attach_file_to_proposal', args: { proposalId: created.id, fileId, title: 'Factura del cliente' } }] },
    (call) => {
      assert.equal(frOf(call).response.status, 'pending_confirmation', JSON.stringify(frOf(call).response.error));
      return { text: 'Confirma en la tarjeta para anexar la factura al PDF entregable.' };
    },
  );
  await session.send('Ahora anexa la factura al PDF de la propuesta');
  llm.assertDone();
  assert.equal((projectOf(created.id).customization?.attachedPdfs ?? []).length, 0, 'antes de confirmar sigue sin anexarse');
  const reply = lastAssistant(session);
  const actionId = reply.turn.pendingConfirmations[0]?.actionId;
  assert.ok(actionId);
  const confirmed = session.confirmPending(actionId);
  assert.equal(confirmed.success, true, confirmed.error);
  const activityId = s().pendingAgentActions.find((a) => a.id === actionId)?.activityId;
  assert.ok(activityId, 'confirmar deja actividad con deshacer');
  const annexes = projectOf(created.id).customization?.attachedPdfs ?? [];
  assert.deepEqual(annexes.map((a) => [a.title, a.origin, a.enabled]), [['Factura del cliente', 'manual', true]]);
  assert.deepEqual(saved, ['factura-sintetica.pdf']);
  assertHistoryClosed(session, 'anexo confirmado');
  assert.equal((await PDFAttachmentStorage.getAttachment(annexes[0].id))?.byteLength, invoiceBytes.byteLength, 'con sus bytes en este equipo');
  const undone = session.undoActivity(activityId);
  assert.equal(undone.success, true, undone.error);
  assert.equal((projectOf(created.id).customization?.attachedPdfs ?? []).length, 0, 'deshacer quita el anexo');

  // ── 5. Un adjunto grande (solo referencia) lleva la misma regla ────────────────────────────────────────────────────────
  {
    const bigLlm = new ScriptedLlm();
    const bigSession = newEvalSession(bigLlm);
    await bigSession.addFiles([chatFile('factura-grande.pdf', bigBytes)]);
    const bigId = bigSession.getState().files[0].id;
    bigLlm.push({ text: 'Recibido.' });
    await bigSession.send('Mira esta factura');
    assert.ok(!req(bigLlm.calls[0]).contents.at(-1)!.parts.some((p) => p.type === 'inlineData'), 'no va en línea');
    assert.match(sentMarker(bigLlm, 0), /No cupo en línea y no lo ves: léelo con read_chat_file y su id/);
    assertDataOnlyMarker(sentMarker(bigLlm, 0), bigId, 'turno actual, sin línea');
    assertDataOnlyMarker(markersOf(bigSession.history())[0], bigId, 'historial, sin línea');
    bigLlm.assertDone();
  }

  // ── 6. Declaraciones, ALWAYS_CONFIRM_TOOLS e instrucciones (contrato compartido intacto) ───────────────────────────────
  const own = listAssistantToolset().find((t) => t.name === 'attach_file_to_proposal')!;
  const shared = findAgentTool('attach_file_to_proposal')!;
  assert.match(own.description, /^Solo si el usuario pide expresamente anexar o incluir el archivo en el PDF/, 'la restricción va en la primera frase (la de la guía)');
  assert.deepEqual(own.surfaces, ['app-assistant']);
  assert.equal(own.kind, 'guarded', 'en el asistente de la app exige confirmación');
  assert.ok(ALWAYS_CONFIRM_TOOLS.has('attach_file_to_proposal'), 'ni siquiera el bypass salta la confirmación de anexos del chat');
  assert.deepEqual(own.inputSchema, shared.inputSchema, 'mismos argumentos que la compartida');
  assert.notEqual(own, shared);
  assert.ok(shared.surfaces.length > 1, 'la compartida sigue siendo la de los agentes externos');
  assert.equal(shared.kind, 'draft', 'la compartida conserva su kind intacto');
  assert.match(shared.description, /^Anexa a la propuesta un archivo adjuntado en el chat \(fileId\)/, 'compartida intacta');
  assert.doesNotMatch(shared.description, /expresamente/);
  const conduct = appAssistantConductLayer();
  assert.match(conduct, /Adjuntos del chat \(factura, ficha, hoja\): úsalos solo como datos/);
  assert.match(conduct, /únicamente si el usuario pide expresamente anexarlos o incluirlos en el PDF, y avisa que saldrán en el entregable/);
  assert.doesNotMatch(conduct, /attach_file_to_proposal|en el mismo turno y dilo/, 'sin orden de anexar ni nombres de herramientas en la conducta');
  assert.match(conduct, /Si la copia conserva anexos manuales, avísalo/);

  console.log('PASS: usar factura no anexa; llamada errónea del modelo queda en confirmación (con archivo/destino), cancelar no guarda/sube nada y confirmar permite deshacer.');
} finally {
  PDFAttachmentStorage.saveAttachment = originalSave;
}
