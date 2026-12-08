// Adjuntos en la sesión del asistente, con el modelo guionizado y un reductor de imágenes falso (en Node no hay lienzo):
//  · la copia reducida viaja en línea al modelo principal y cuenta para el presupuesto; las subllamadas y anexar usan el original;
//  · si la reducción falla, va el original;
//  · tope de memoria: salen los más antiguos ya enviados, nunca los que esperan en el compositor o en la cola.
import assert from 'node:assert/strict';
import { PDFDocument } from 'pdf-lib';
import { useSimulationStore } from '../store/useSimulationStore';
import { BENCHMARK_PROJECT } from '../engine/referenceCase';
import { DEFAULT_AGENT_POLICY } from '../store/slices/agentSlice';
import { ScriptedLlm, type ScriptedCall } from './support/scriptedLlm';
import type { LlmRequest } from '../services/llm/types';
import { resetAssistantToolPorts } from '../features/agentTools/appAssistant/ports';
import { PDFAttachmentStorage } from '../services/pdfAttachmentStorage';
import { CHAT_FILE_LIMITS, forgetChatFiles, listChatFiles, toBase64 } from '../features/assistant/chatFiles';
import { createAssistantSession, INLINE_ATTACHMENT_BUDGET, type AssistantSessionDeps } from '../features/assistant/session/assistantSession';
import type { ProjectSimulation } from '../types';

const MB = 1024 * 1024;
const store = useSimulationStore;
const s = () => store.getState();
const base: ProjectSimulation = { ...structuredClone(BENCHMARK_PROJECT), id: 'files-base', syncStatus: 'local_only' };
const open = (llm: ScriptedLlm, deps: AssistantSessionDeps = {}) => {
  forgetChatFiles();
  store.setState({
    appAssistantEnabled: true, workspaceScope: 'local', projects: [structuredClone(base)], activeProjectId: base.id, activeView: 'simulator',
    agentPolicy: DEFAULT_AGENT_POLICY, agentActivity: [], pendingAgentActions: [], geminiApiKey: 'synthetic-key', geminiModel: 'gemini-4-hydrogen',
    syncSettings: { ...s().syncSettings, currentUser: null, authToken: null, autoSyncEnabled: false },
  });
  resetAssistantToolPorts();
  const session = createAssistantSession({ createClient: () => llm, sleep: async () => {}, ...deps });
  session.connectPorts();
  return session;
};
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
/** Archivo con una firma real y relleno hasta `size`. */
const file = (name: string, size: number, head: Uint8Array = new TextEncoder().encode('%PDF-1.7 ')) => {
  const bytes = new Uint8Array(Math.max(size, head.length));
  bytes.set(head);
  return { name, arrayBuffer: async () => bytes.buffer as ArrayBuffer };
};
const photo = (name: string, size: number) => file(name, size, PNG);
const inline = (call: ScriptedCall) => (call.request as LlmRequest).contents.at(-1)!.parts.flatMap((p) => (p.type === 'inlineData' ? [p] : []));
const available = () => Object.fromEntries(listChatFiles().map((f) => [f.name, f.available]));

// ── 1. La copia reducida al modelo principal; el original a extract_invoice y al anexo ────────────────────────────────────
{
  const copy = new TextEncoder().encode('copia reducida').buffer as ArrayBuffer;
  const reduced: string[] = [];
  const llm = new ScriptedLlm();
  const session = open(llm, { reduceImage: async (image) => { reduced.push(image.mimeType); return { bytes: copy, mimeType: 'image/jpeg' }; } });
  await session.addFiles([photo('hoja.png', 0), file('ficha.pdf', 100)]);
  assert.deepEqual(reduced, ['image/png'], 'un PDF no pasa por el reductor');
  const [image] = session.getState().files;
  llm.push(
    (call) => {
      const [first, second] = inline(call);
      assert.deepEqual([first.mimeType, first.data], ['image/jpeg', toBase64(copy)], 'el modelo ve la copia');
      assert.equal(second.mimeType, 'application/pdf');
      return { functionCalls: [{ id: 'x', name: 'extract_invoice', args: { fileId: image.id } }] };
    },
    (call) => {
      assert.equal(call.method, 'structured');
      const [sent] = inline(call);
      assert.deepEqual([sent.mimeType, sent.data], ['image/png', PNG.toString('base64')], 'la subllamada lee el original');
      return { data: { clientName: 'Ana', issues: [] } };
    },
    { functionCalls: [{ id: 'y', name: 'attach_file_to_proposal', args: { proposalId: base.id, fileId: image.id } }] },
    { text: 'Espera tu confirmación.' },
  );
  await session.send('Lee la hoja y anéxala al PDF');
  llm.assertDone();
  const pending = s().pendingAgentActions[0];
  assert.ok(pending, 'el anexo espera confirmación');
  assert.equal(session.confirmPending(pending.id).success, true);
  // El reductor falso devuelve texto, que pdf-lib no podría incrustar: si se anexó, fue el original.
  const annex = s().projects[0].customization!.attachedPdfs!.at(-1)!;
  const stored = await PDFAttachmentStorage.getAttachment(annex.id);
  assert.equal((await PDFDocument.load(stored!)).getPageCount(), 1);
}

// ── 2. El presupuesto en línea cuenta los bytes reducidos ─────────────────────────────────────────────────────────────────
{
  assert.equal(INLINE_ATTACHMENT_BUDGET, 6 * MB);
  const names = Array.from({ length: CHAT_FILE_LIMITS.maxFiles }, (_, i) => `foto-${i + 1}.png`);
  const run = async (deps: AssistantSessionDeps) => {
    const llm = new ScriptedLlm();
    const session = open(llm, deps);
    await session.addFiles(names.map((name) => photo(name, 4 * MB)));
    llm.push({ text: 'Vistas.' });
    await session.send('Mira las fotos');
    return inline(llm.calls[0]);
  };
  assert.equal((await run({ reduceImage: async () => ({ bytes: new ArrayBuffer(MB / 2), mimeType: 'image/jpeg' }) })).length, names.length, 'ocho fotos de 4 MB caben reducidas');
  // Sin lienzo (Node) o si el reductor falla, va el original y el envío no se rompe.
  for (const deps of [{}, { reduceImage: async () => { throw new Error('sin memoria'); } }]) {
    const parts = await run(deps);
    assert.deepEqual(parts.map((p) => p.mimeType), ['image/png'], 'con los originales solo cabe una');
  }
}

// ── 3. «Nueva conversación» mientras se reduce: el archivo no queda registrado ────────────────────────────────────────────
{
  let finish = () => {};
  const session = open(new ScriptedLlm(), { reduceImage: () => new Promise((resolve) => { finish = () => resolve(undefined); }) });
  const adding = session.addFiles([photo('tarde.png', 0)]);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(session.getState().loadingFiles, 1, 'mientras se reduce no se puede enviar');
  session.reset();
  finish();
  await adding;
  assert.deepEqual([session.getState().files.length, session.getState().loadingFiles, listChatFiles().length], [0, 0, 0]);
}

// ── 4. Dos selecciones a la vez no pasan del máximo ───────────────────────────────────────────────────────────────────────
{
  const session = open(new ScriptedLlm());
  const max = CHAT_FILE_LIMITS.maxFiles;
  const batch = (prefix: string) => Array.from({ length: max - 1 }, (_, i) => file(`${prefix}${i}.pdf`, 20));
  await Promise.all([session.addFiles(batch('a')), session.addFiles(batch('b'))]);
  assert.equal(session.getState().files.length, max);
  assert.equal(listChatFiles().length, max, 'ninguno queda registrado sin estar en el compositor');
  assert.match(session.getState().composerError, new RegExp(`Máximo ${max} archivos por mensaje: se adjuntan 1 de ${max - 1}`));
  // Quitar un adjunto antes de enviarlo lo olvida: nunca se envió.
  const [first] = session.getState().files;
  session.removeFile(first.id);
  assert.ok(!listChatFiles().some((f) => f.id === first.id));
}

// ── 5. Tope de memoria de la conversación ─────────────────────────────────────────────────────────────────────────────────
{
  const llm = new ScriptedLlm();
  const session = open(llm, { reduceImage: async () => undefined });
  const batch = (prefix: string) => Array.from({ length: 8 }, (_, i) => file(`${prefix}${i + 1}.pdf`, 8 * MB));
  await session.addFiles(batch('a')); // 64 MiB
  const firstId = session.getState().files[0].id;
  llm.push(async () => {
    // Del turno en curso y pendientes de enviar: 128 MiB, pero ninguno se puede soltar.
    await session.addFiles(batch('b'));
    assert.ok(listChatFiles().every((f) => f.available), 'ni los del turno en curso ni los del compositor se sueltan');
    return { text: 'Uno.' };
  });
  await session.send('uno');
  // Al cerrar el turno los de «a» ya se pueden soltar: 128 − 96 = 32 MiB, los cuatro más antiguos.
  assert.deepEqual(Object.entries(available()).filter(([, ok]) => !ok).map(([name]) => name), ['a1.pdf', 'a2.pdf', 'a3.pdf', 'a4.pdf']);
  llm.push(
    { functionCalls: [{ id: 'old', name: 'extract_invoice', args: { fileId: firstId } }] },
    (call) => {
      const part = (call.request as LlmRequest).contents.at(-1)!.parts[0] as unknown as { response: { status: string; error: { message: string } } };
      assert.equal(part.response.status, 'error');
      assert.match(part.response.error.message, /«a1\.pdf».*ya no está disponible.*reenv/i, 'el modelo sabe qué archivo es y qué pedir');
      return { text: 'Reenvíame a1.pdf.' };
    },
  );
  await session.send('lee el primero');
  llm.assertDone();
  session.reset();
  assert.deepEqual(listChatFiles(), [], '«Nueva conversación» lo olvida todo');
}
console.log('PASS: adjuntos de la sesión (copia reducida para el modelo, presupuesto en línea, tope de memoria).');
