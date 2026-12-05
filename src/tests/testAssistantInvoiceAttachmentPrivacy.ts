// P2 (privacidad): «usar los datos de la factura» no es «anexar la factura al entregable». Un anexo manual con `enabled`
// sale completo al final del PDF, se hereda al duplicar y se sube a la organización, así que NADA de lo adjuntado en el chat
// se anexa sin que el usuario lo pida. Sin modelo real (ScriptedLlm): se fija lo determinista.
//  · Crear una propuesta con una factura adjunta deja 0 anexos, no guarda bytes y no hay nada que subir.
//  · Los marcadores de los adjuntos (turno actual, en línea o no, y turnos anteriores) no invitan a anexar.
//  · La declaración del asistente de la app exige petición explícita; la compartida (agentes externos) queda como estaba.
//  · Si el usuario lo pide, anexar funciona y se puede deshacer.
import assert from 'node:assert/strict';
import { PDFDocument } from 'pdf-lib';
import { findAgentTool } from '../../shared/agentTools/definitions';
import { appAssistantConductLayer } from '../features/agentTools/appAssistant/instructions';
import { listAssistantToolset } from '../features/agentTools/appAssistant/toolset';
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

resetEvalStore({ catalog: offerCatalog(), view: 'dashboard' });

// ── 1. «Usa esta factura para crear una propuesta»: datos sí, anexo no ───────────────────────────────────────────────────
const llm = new ScriptedLlm();
const session: AssistantSession = newEvalSession(llm);
await session.addFiles([chatFile('factura-sintetica.pdf', invoiceBytes)]);
const fileId = session.getState().files[0].id;
// Las peticiones se revisan fuera del guion: dentro, el bucle convertiría un fallo de aserción en un turno fallido.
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

// Aun sincronizada con una organización, no hay ningún anexo manual que subir.
const SERVER = 'https://api.qa.invalid';
const synced: ProjectSimulation = { ...projectOf(created.id), organizationId: 'org-qa', syncServerUrl: SERVER, syncStatus: 'synced', version: 1, isDeleted: false };
const registry = createManualAnnexRegistry();
assert.deepEqual(manualAnnexCandidates([synced], SERVER, 'org-qa', true, registry, Date.now()), []);
const forbidden = async () => { throw new Error('no debe subirse nada'); };
const report = await runManualAnnexSync({
  serverUrl: SERVER, organizationId: 'org-qa', canWrite: true, projects: [synced], registry,
  attachmentBytes: forbidden, listLinks: forbidden, putLink: forbidden, upload: forbidden,
});
assert.equal(report.processed, 0);

// ── 2. Turnos siguientes: la referencia que queda en el historial tampoco invita a anexar ────────────────────────────────
assertDataOnlyMarker(markersOf(session.history())[0], fileId, 'historial');
assert.match(markersOf(session.history())[0], /Ya se envió en un turno anterior/);
llm.push({ text: 'Usé los doce consumos de la factura.' });
await session.send('¿Qué consumo usaste?');
llm.assertDone();
assertDataOnlyMarker(sentMarker(llm, llm.calls.length - 1), fileId, 'turno posterior');
assert.equal((projectOf(created.id).customization?.attachedPdfs ?? []).length, 0);

// ── 3. Camino positivo: si el usuario lo pide, se anexa, y se puede deshacer ──────────────────────────────────────────────
llm.push(
  { functionCalls: [{ id: 'a1', name: 'attach_file_to_proposal', args: { proposalId: created.id, fileId, title: 'Factura del cliente' } }] },
  (call) => {
    assert.equal(frOf(call).response.status, 'applied', JSON.stringify(frOf(call).response.error));
    return { text: 'Anexé la factura: saldrá en el PDF.' };
  },
);
await session.send('Ahora anexa la factura al PDF de la propuesta');
llm.assertDone();
const annexes = projectOf(created.id).customization?.attachedPdfs ?? [];
assert.deepEqual(annexes.map((a) => [a.title, a.origin, a.enabled]), [['Factura del cliente', 'manual', true]]);
assert.deepEqual(saved, ['factura-sintetica.pdf']);
assertHistoryClosed(session, 'anexo pedido');
assert.equal((await PDFAttachmentStorage.getAttachment(annexes[0].id))?.byteLength, invoiceBytes.byteLength, 'con sus bytes en este equipo');
const reply = lastAssistant(session);
const activityId = reply.turn.tools[reply.turn.toolOrder[0]].activityId!;
assert.ok(activityId, 'el anexo queda en la actividad, con deshacer');
const undone = session.undoActivity(activityId);
assert.equal(undone.success, true, undone.error);
assert.equal((projectOf(created.id).customization?.attachedPdfs ?? []).length, 0, 'deshacer quita el anexo');

// ── 4. Un adjunto grande (solo referencia) lleva la misma regla ──────────────────────────────────────────────────────────
{
  const bigLlm = new ScriptedLlm();
  const bigSession = newEvalSession(bigLlm);
  await bigSession.addFiles([chatFile('factura-grande.pdf', bigBytes)]);
  const bigId = bigSession.getState().files[0].id;
  bigLlm.push({ text: 'Recibido.' });
  await bigSession.send('Mira esta factura');
  assert.ok(!req(bigLlm.calls[0]).contents.at(-1)!.parts.some((p) => p.type === 'inlineData'), 'no va en línea');
  assert.match(sentMarker(bigLlm, 0), /No va en línea/);
  assertDataOnlyMarker(sentMarker(bigLlm, 0), bigId, 'turno actual, sin línea');
  assertDataOnlyMarker(markersOf(bigSession.history())[0], bigId, 'historial, sin línea');
  bigLlm.assertDone();
}

// ── 5. Declaraciones e instrucciones ─────────────────────────────────────────────────────────────────────────────────────
const own = listAssistantToolset().find((t) => t.name === 'attach_file_to_proposal')!;
const shared = findAgentTool('attach_file_to_proposal')!;
assert.match(own.description, /^Solo si el usuario pide expresamente anexar o incluir el archivo en el PDF/, 'la restricción va en la primera frase (la de la guía)');
assert.deepEqual(own.surfaces, ['app-assistant']);
assert.equal(own.kind, 'draft');
assert.deepEqual(own.inputSchema, shared.inputSchema, 'mismos argumentos que la compartida');
assert.notEqual(own, shared);
assert.ok(shared.surfaces.length > 1, 'la compartida sigue siendo la de los agentes externos');
assert.match(shared.description, /^Anexa a la propuesta un archivo adjuntado en el chat \(fileId\)/, 'compartida intacta');
assert.doesNotMatch(shared.description, /expresamente/);
const conduct = appAssistantConductLayer();
assert.match(conduct, /Adjuntos del chat \(factura, ficha, hoja\): úsalos solo como datos/);
assert.match(conduct, /únicamente si el usuario pide expresamente anexarlos o incluirlos en el PDF, y avisa que saldrán en el entregable/);
assert.doesNotMatch(conduct, /attach_file_to_proposal|en el mismo turno y dilo/, 'sin orden de anexar ni nombres de herramientas en la conducta');
assert.match(conduct, /Si la copia conserva anexos manuales, avísalo/);

PDFAttachmentStorage.saveAttachment = originalSave;
console.log('PASS: usar los datos de una factura no la anexa; anexar exige petición explícita y se puede deshacer.');
