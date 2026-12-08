// Revisión del PR #318 (R5): un archivo que sigue en el compositor o en la cola NO se ha enviado. Las herramientas que mandan
// bytes al proveedor (`read_chat_file`, `extract_invoice`, `scan_document`) y `attach_file_to_proposal` no lo resuelven, ni por
// su id (son correlativos: `file-3` se adivina) ni por su nombre, y el mensaje de «no encontrado» no revela que existe.
import assert from 'node:assert/strict';
import { forgetChatFiles, markChatFilesSent, missingChatFileMessage, registerChatFile, resolveChatFile } from '../features/assistant/chatFiles';
import { executeAssistantToolset } from '../features/agentTools/appAssistant/toolset';
import { assistantOwner } from '../features/assistant/tools';
import { newEvalSession, offerCatalog, resetEvalStore, seedFreshProposal } from './support/assistantHarness';
import { ScriptedLlm } from './support/scriptedLlm';

const pdf = (name: string) => {
  const bytes = new TextEncoder().encode(`%PDF-1.7 ${name}`);
  return { name, arrayBuffer: async () => bytes.buffer as ArrayBuffer };
};
let seq = 0;
const call = (name: string, args: Record<string, unknown>) =>
  executeAssistantToolset({ name, args }, { source: 'app-assistant', owner: assistantOwner(), turnId: 'sin-enviar', callId: `u-${++seq}` });

forgetChatFiles();
resetEvalStore({ catalog: offerCatalog(), view: 'dashboard' });
const proposalId = await seedFreshProposal();
const llm = new ScriptedLlm([{ text: 'Recibida.' }, { text: 'Leída.' }]);
const session = newEvalSession(llm);
await session.addFiles([pdf('hoja-enviada.pdf')]);
const sentId = session.getState().files[0].id;
await session.send('guarda esta hoja');
await session.addFiles([pdf('borrador-privado.pdf')]);
const draft = session.getState().files[0];
assert.equal(session.getState().files.length, 1, 'el borrador sigue en el compositor');

// Ninguna herramienta lo resuelve, por id ni por nombre; nada sale hacia el modelo.
const modelCalls = llm.calls.length;
for (const ref of [draft.id, draft.name]) {
  for (const [tool, args] of [
    ['read_chat_file', { fileId: ref }],
    ['extract_invoice', { fileId: ref }],
    ['scan_document', { fileId: ref, kind: 'price_list' }],
    ['attach_file_to_proposal', { proposalId, fileId: ref }],
  ] as const) {
    const r = await call(tool, args);
    assert.equal(r.status, 'error', `${tool} con «${ref}»: ${JSON.stringify(r).slice(0, 200)}`);
    const text = JSON.stringify(r);
    // El mensaje repite lo que pidió el modelo, pero nunca completa el otro dato del archivo sin enviar.
    assert.equal(text.includes(ref === draft.id ? draft.name : draft.id), false, `${tool}: no revela ${ref === draft.id ? 'el nombre' : 'el id'} del archivo sin enviar: ${text.slice(0, 300)}`);
    assert.match(text, /hoja-enviada\.pdf/, 'sí dice los que hay');
  }
}
assert.equal(llm.calls.length, modelCalls, 'sus bytes no viajan a ningún modelo');
assert.equal(resolveChatFile(draft.id), undefined);
assert.equal(resolveChatFile(draft.name), undefined);
assert.ok(resolveChatFile(sentId), 'el enviado sigue disponible');
assert.doesNotMatch(missingChatFileMessage('file-999'), /borrador-privado/);

// Enviado, ya es un archivo de la conversación.
await session.send('lee también esta');
assert.equal(resolveChatFile(draft.id)?.name, 'borrador-privado.pdf');
assert.match(missingChatFileMessage('file-999'), /borrador-privado\.pdf/);

// El registro, solo: sin enviar no existe para las herramientas; si vuelve al compositor (no hubo camino al modelo), tampoco.
forgetChatFiles();
const bytes = new TextEncoder().encode('%PDF-1.7 suelto').buffer as ArrayBuffer;
const pending = registerChatFile('pendiente.pdf', bytes, undefined, { unsent: true });
assert.equal(resolveChatFile(pending.id), undefined);
assert.equal(missingChatFileMessage(pending.id), 'No hay archivos adjuntos en el chat: pide que lo adjunten de nuevo.');
markChatFilesSent([pending.id]);
assert.equal(resolveChatFile(pending.id)?.id, pending.id);
markChatFilesSent([pending.id], false);
assert.equal(resolveChatFile('pendiente.pdf'), undefined);

console.log('PASS: los archivos del compositor y de la cola no existen para las herramientas hasta que se envían.');
