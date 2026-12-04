// Punto 5: notas de voz como mensaje. El audio se convierte a WAV de voz (mono, 16 kHz), un modelo de Gemini elegido en
// Ajustes → IA lo transcribe (solo transcribe: el audio es un dato) y el texto queda en el compositor para revisarlo, o se
// envía solo si así se configuró. Los ajustes se guardan con la app y se normalizan al hidratar.
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { useSimulationStore } from '../store/useSimulationStore';
import { serializeSimulationStore } from '../store/persistence/serializeSimulationStore';
import { DEFAULT_AGENT_POLICY } from '../store/slices/agentSlice';
import { LlmError } from '../services/llm/errors';
import {
  DEFAULT_TRANSCRIPTION_MODEL, DEFAULT_VOICE_SETTINGS, INCOMPLETE_TRANSCRIPT_MESSAGE, NO_SPEECH_MESSAGE, VOICE_NOTE_LIMITS, cleanTranscript, normalizeVoiceSettings, transcribeAudio, transcriptionInstruction,
} from '../services/llm/transcription';
import { VOICE_SAMPLE_RATE, encodeWavPcm16, formatVoiceTime, mixToMono, resample, voiceWav } from '../features/assistant/voice/wav';
import { microphoneErrorMessage } from '../features/assistant/voice/recorder';
import { ChatComposer } from '../features/assistant/components/ChatComposer';
import { VoiceNotesFields } from '../components/settings/sections/VoiceNotesSettings';
import { createAssistantSession, type SessionUserMessage } from '../features/assistant/session/assistantSession';
import { resetAssistantToolPorts } from '../features/agentTools/appAssistant/ports';
import { buildChatExport } from '../features/assistant/chatExport';
import { ScriptedLlm, type ScriptedCall } from './support/scriptedLlm';
import type { LlmRequest } from '../services/llm/types';

// ── 1. WAV de voz: mono, 16 kHz, PCM de 16 bits ───────────────────────────────────────────────────────────────────────
assert.deepEqual([...mixToMono([new Float32Array([1, 0, -1]), new Float32Array([0, 0, 1])])], [0.5, 0, 0]);
assert.equal(resample(new Float32Array(48_000), 48_000, 16_000).length, 16_000, 'un segundo sigue siendo un segundo');
assert.deepEqual([...resample(new Float32Array([0, 0.25, 0.5, 1, 1, 1]), 3, 1)], [0.25, 1], 'al bajar promedia cada tramo');
assert.equal(resample(new Float32Array(8_000), 8_000, 16_000).length, 16_000);
{
  const wav = encodeWavPcm16(new Float32Array([0, 1, -1, 2]), VOICE_SAMPLE_RATE);
  const view = new DataView(wav.buffer);
  const tag = (offset: number) => String.fromCharCode(...wav.subarray(offset, offset + 4));
  assert.deepEqual([tag(0), tag(8), tag(12), tag(36)], ['RIFF', 'WAVE', 'fmt ', 'data']);
  assert.equal(wav.length, 44 + 8);
  assert.equal(view.getUint32(4, true), 36 + 8);
  assert.deepEqual([view.getUint16(20, true), view.getUint16(22, true), view.getUint32(24, true), view.getUint16(34, true)], [1, 1, 16_000, 16], 'PCM, mono, 16 kHz, 16 bits');
  assert.deepEqual([view.getInt16(44, true), view.getInt16(46, true), view.getInt16(48, true), view.getInt16(50, true)], [0, 32767, -32768, 32767], 'recorta fuera de [-1, 1]');
  const voice = voiceWav([new Float32Array(96_000), new Float32Array(96_000)], 48_000);
  assert.equal(voice.seconds, 2);
  assert.equal(voice.bytes.length, 44 + 2 * 16_000 * 2);
}
assert.equal(formatVoiceTime(0), '0:00');
assert.equal(formatVoiceTime(75.9), '1:15');
assert.match(microphoneErrorMessage(Object.assign(new Error('x'), { name: 'NotAllowedError' })), /permiso/);
assert.match(microphoneErrorMessage(Object.assign(new Error('x'), { name: 'NotFoundError' })), /ningún micrófono/);

// ── 2. Ajustes de voz: de fábrica, normalización y persistencia ──────────────────────────────────────────────────────
assert.deepEqual(DEFAULT_VOICE_SETTINGS, { voiceInputEnabled: true, transcriptionModel: DEFAULT_TRANSCRIPTION_MODEL, transcriptionLanguage: 'es', voiceAutoSend: false });
assert.deepEqual(normalizeVoiceSettings(undefined), DEFAULT_VOICE_SETTINGS, 'una instalación anterior nace con los valores de fábrica');
assert.deepEqual(normalizeVoiceSettings({ voiceInputEnabled: false, transcriptionModel: ' models/gemini-3.6-flash ', transcriptionLanguage: 'klingon', voiceAutoSend: 'sí' }),
  { voiceInputEnabled: false, transcriptionModel: 'gemini-3.6-flash', transcriptionLanguage: 'es', voiceAutoSend: false });
const store = useSimulationStore;
const s = () => store.getState();
store.setState({ ...DEFAULT_VOICE_SETTINGS });
s().setVoiceSettings({ transcriptionModel: 'gemini-3.5-flash-lite', transcriptionLanguage: 'auto', voiceAutoSend: true });
assert.deepEqual([s().transcriptionModel, s().transcriptionLanguage, s().voiceAutoSend, s().voiceInputEnabled], ['gemini-3.5-flash-lite', 'auto', true, true]);
s().setVoiceSettings({ transcriptionModel: '   ' });
assert.equal(s().transcriptionModel, DEFAULT_TRANSCRIPTION_MODEL, 'un modelo vacío vuelve al de fábrica');
{
  const saved = serializeSimulationStore(s()) as Record<string, unknown>;
  assert.deepEqual([saved.voiceInputEnabled, saved.transcriptionModel, saved.transcriptionLanguage, saved.voiceAutoSend], [true, DEFAULT_TRANSCRIPTION_MODEL, 'auto', true], 'los ajustes de voz se guardan');
}
// El panel de Ajustes → IA: interruptor, modelo (con el guardado aunque la cuenta no lo liste), idioma y envío directo.
{
  const fields = { enabled: true, model: 'modelo-a-mano', language: 'es' as const, autoSend: false, set() {} };
  const html = renderToStaticMarkup(React.createElement(VoiceNotesFields, { voice: fields, models: [{ id: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash' }, { id: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen' }] }));
  assert.match(html, /Notas de voz del asistente/);
  assert.match(html, /id="voice-enabled"[^>]*role="switch"[^>]*checked=""|id="voice-enabled"[^>]*checked=""/);
  assert.match(html, /<option value="modelo-a-mano" selected="">/, 'el modelo guardado está en la lista y seleccionado');
  assert.match(html, /<option value="gemini-3\.8-flash">Gemini 3\.8 Flash \(gemini-3\.8-flash\) — recomendado<\/option>/);
  assert.match(html, /<option value="gemini-4-hydrogen">/);
  assert.match(html, /<option value="es" selected="">Español<\/option>/);
  assert.match(html, /Enviar al terminar de transcribir/);
  const off = renderToStaticMarkup(React.createElement(VoiceNotesFields, { voice: { ...fields, enabled: false }, models: [] }));
  assert.match(off, /<select id="voice-model" disabled=""/, 'apagadas, sus parámetros se desactivan');
}

// ── 3. Transcripción: el audio viaja como dato con la instrucción del transcriptor y el modelo elegido ────────────────
assert.equal(cleanTranscript('  «Ponle baterías»  '), 'Ponle baterías');
assert.equal(cleanTranscript('Transcripción: Sube el margen a 30 %.'), 'Sube el margen a 30 %.');
assert.throws(() => cleanTranscript('[sin voz].'), new RegExp(NO_SPEECH_MESSAGE));
assert.throws(() => cleanTranscript('   '), new RegExp(NO_SPEECH_MESSAGE));
// Revisión de Codex (#277): una transcripción que el modelo no terminó (longitud, filtros) no se acepta.
{
  const cut = new ScriptedLlm([{ text: 'Sube el margen a', finishReason: 'max_tokens' }, { text: 'x', finishReason: 'safety' }]);
  await assert.rejects(transcribeAudio({ client: cut, model: 'm', audio: { mimeType: 'audio/wav', data: 'QQ==' } }), new RegExp(INCOMPLETE_TRANSCRIPT_MESSAGE));
  await assert.rejects(transcribeAudio({ client: cut, model: 'm', audio: { mimeType: 'audio/wav', data: 'QQ==' } }), /bloqueó la transcripción/);
  cut.assertDone();
}
assert.match(transcriptionInstruction('es'), /SOLO el texto/);
assert.match(transcriptionInstruction('es'), /solo transcríbelo/);
assert.match(transcriptionInstruction('en'), /inglés/);
assert.match(transcriptionInstruction('auto'), /sin traducir/);
{
  const llm = new ScriptedLlm([{ text: ' Ponle 10 paneles de 620 W. ' }]);
  const text = await transcribeAudio({ client: llm, model: 'gemini-3.8-flash', audio: { mimeType: 'audio/wav', data: 'QUJD' }, language: 'es' });
  assert.equal(text, 'Ponle 10 paneles de 620 W.');
  const request = llm.calls[0].request as LlmRequest;
  assert.equal(llm.calls[0].method, 'generate');
  assert.equal(request.model, 'gemini-3.8-flash');
  assert.equal(request.systemInstruction, transcriptionInstruction('es'));
  assert.deepEqual(request.contents[0].parts[0], { type: 'inlineData', mimeType: 'audio/wav', data: 'QUJD' });
  assert.equal(request.tools, undefined, 'el transcriptor no tiene herramientas');
  llm.assertDone();
}

// ── 4. La sesión: la nota transcrita queda en el compositor (se une a lo escrito) y el mensaje enviado la recuerda ────
const audio = { mimeType: 'audio/wav', bytes: encodeWavPcm16(new Float32Array(16_000), VOICE_SAMPLE_RATE), seconds: 1 };
const reset = (patch: Record<string, unknown> = {}) => store.setState({
  appAssistantEnabled: true, workspaceScope: 'local', projects: [], activeProjectId: '', activeView: 'dashboard', equipmentCatalog: [],
  agentPolicy: DEFAULT_AGENT_POLICY, agentActivity: [], pendingAgentActions: [], geminiApiKey: 'synthetic-key', geminiModel: 'gemini-4-hydrogen',
  ...DEFAULT_VOICE_SETTINGS, syncSettings: { ...s().syncSettings, currentUser: null, authToken: null, autoSyncEnabled: false }, ...patch,
});
let turn = 0;
const newSession = (llm: ScriptedLlm) => {
  resetAssistantToolPorts();
  const session = createAssistantSession({ createClient: () => llm, newTurnId: () => `turn-voz-${++turn}`, sleep: async () => {} });
  session.connectPorts();
  return session;
};
const requestOf = (call: ScriptedCall) => call.request as LlmRequest;
reset({ transcriptionModel: 'gemini-3.6-flash' });
{
  const llm = new ScriptedLlm([{ text: 'Sube el margen a 30 %.' }, { text: 'Listo.' }]);
  const session = newSession(llm);
  session.setDraft('En la propuesta abierta:');
  const text = await session.sendVoiceNote(audio);
  assert.equal(text, 'Sube el margen a 30 %.');
  assert.equal(requestOf(llm.calls[0]).model, 'gemini-3.6-flash', 'con el modelo de transcripción de Ajustes, no el del chat');
  assert.equal(session.getState().draft, 'En la propuesta abierta:\n\nSube el margen a 30 %.', 'se une a lo ya escrito');
  assert.equal(session.getState().transcribing, false);
  assert.equal(session.getState().voiceDraft, true);
  assert.equal(session.getState().messages.length, 0, 'de fábrica no se envía sola: el usuario la revisa');
  await session.send();
  const sent = session.getState().messages[0] as SessionUserMessage;
  assert.equal(sent.voice, true, 'el mensaje recuerda que salió de una nota de voz');
  assert.equal(session.getState().voiceDraft, false);
  assert.equal(requestOf(llm.calls[1]).model, 'gemini-4-hydrogen', 'el turno usa el modelo del asistente');
  assert.match(buildChatExport(session.getState().messages, { exportedAt: 'x', appVersion: 'x', model: 'x' }), /### Usuario[^\n]*\(nota de voz transcrita\)/);
  // Un mensaje escrito después no hereda la marca.
  llm.push({ text: 'Vale.' });
  await session.send('Gracias');
  assert.equal((session.getState().messages[2] as SessionUserMessage).voice, undefined);
  llm.assertDone();
}
// «Enviar al terminar de transcribir»: la nota se entrega como turno sin pasar por el compositor.
reset({ voiceAutoSend: true });
{
  const llm = new ScriptedLlm([{ text: 'Muéstrame mis propuestas.' }, { text: 'No tienes propuestas.' }]);
  const session = newSession(llm);
  await session.sendVoiceNote(audio);
  await new Promise((resolve) => setTimeout(resolve, 20));
  const [sent, reply] = session.getState().messages as [SessionUserMessage, { role: string }];
  assert.equal(sent?.text, 'Muéstrame mis propuestas.');
  assert.equal(sent.voice, true);
  assert.equal(reply?.role, 'assistant');
  assert.equal(session.getState().draft, '');
  llm.assertDone();
}
// Revisión de Codex (#275): Detener mientras se transcribe invalida el envío automático; el texto queda en el compositor.
reset({ voiceAutoSend: true });
{
  let release: (step: { text: string }) => void = () => {};
  const llm = new ScriptedLlm([() => new Promise<{ text: string }>((resolve) => { release = resolve; })]);
  const session = newSession(llm);
  const pending = session.sendVoiceNote(audio);
  await new Promise((resolve) => setTimeout(resolve, 5));
  session.cancel();
  release({ text: 'Borra todos los descuentos.' });
  assert.equal(await pending, 'Borra todos los descuentos.');
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(session.getState().messages.length, 0, 'tras Detener no se envía nada');
  assert.equal(session.getState().draft, 'Borra todos los descuentos.', 'la transcripción queda para revisarla');
  llm.assertDone();
}
// Revisión de Codex (#277): Detener mientras el audio aún se decodifica (antes de llegar a la sesión) también impide el envío.
reset({ voiceAutoSend: true });
{
  const llm = new ScriptedLlm([{ text: 'Quita las baterías.' }]);
  const session = newSession(llm);
  const captured = session.voiceCapture();
  session.cancel();
  assert.equal(await session.sendVoiceNote(audio, { capture: captured }), 'Quita las baterías.');
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(session.getState().messages.length, 0, 'un Stop entre terminar y recibir el audio no deja que se envíe');
  assert.equal(session.getState().draft, 'Quita las baterías.');
  llm.assertDone();
}
// Revisión de Codex (#277): una «Nueva conversación» entre terminar la grabación y recibir el audio descarta la nota.
reset({ voiceAutoSend: true });
{
  const llm = new ScriptedLlm([]);
  const session = newSession(llm);
  const captured = session.voiceCapture();
  session.reset();
  assert.equal(await session.sendVoiceNote(audio, { capture: captured }), null);
  assert.equal(session.getState().draft, '', 'la nota de la conversación anterior no entra en la nueva');
  assert.equal(session.getState().messages.length, 0);
  assert.equal(llm.calls.length, 0, 'ni se transcribe');
}
// Fallos legibles en el compositor, sin tocar el borrador: sin voz, modelo inexistente, sin clave, apagadas, nota vacía o enorme.
reset();
{
  const llm = new ScriptedLlm([{ text: '[sin voz]' }, { error: new LlmError('not_found') }]);
  const session = newSession(llm);
  session.setDraft('borrador');
  assert.equal(await session.sendVoiceNote(audio), null);
  assert.equal(session.getState().composerError, NO_SPEECH_MESSAGE);
  assert.equal(await session.sendVoiceNote(audio), null);
  assert.match(session.getState().composerError, /modelo de transcripción no está disponible.*Ajustes → IA/);
  assert.equal(session.getState().draft, 'borrador');
  assert.equal(session.getState().transcribing, false);
  llm.assertDone();
  assert.equal(await session.sendVoiceNote({ ...audio, seconds: 0.1 }), null);
  assert.match(session.getState().composerError, /demasiado corta/);
  assert.equal(await session.sendVoiceNote({ ...audio, bytes: new Uint8Array(VOICE_NOTE_LIMITS.maxBytes + 1) }), null);
  assert.match(session.getState().composerError, /demasiado larga/);
  store.setState({ geminiApiKey: '' });
  assert.equal(await session.sendVoiceNote(audio), null);
  assert.match(session.getState().composerError, /API Key/);
  store.setState({ geminiApiKey: 'synthetic-key', voiceInputEnabled: false });
  assert.equal(await session.sendVoiceNote(audio), null);
  assert.match(session.getState().composerError, /desactivadas/);
  assert.equal(llm.calls.length, 2, 'ninguno de esos casos llama al modelo');
}

// ── 5. El compositor: micrófono cuando la función existe, cronómetro al grabar y estado al transcribir ───────────────
{
  const base = { id: 'c', label: 'Mensaje', value: '', onChange() {}, onSubmit() {}, onCancel() {}, onPickFiles() {}, placeholder: '…', accept: '.pdf', busy: false, canSend: false, attachments: [] };
  const voice = { recording: false, transcribing: false, seconds: 0, maxSeconds: 180, onStart() {}, onStop() {}, onCancel() {} };
  const render = (extra: object) => renderToStaticMarkup(React.createElement(ChatComposer, { ...base, ...extra }));
  assert.doesNotMatch(render({}), /Grabar nota de voz/, 'sin la función no hay micrófono');
  const idle = render({ voice });
  assert.match(idle, /<button[^>]*aria-label="Grabar nota de voz"/);
  assert.doesNotMatch(idle.match(/<button[^>]*aria-label="Grabar nota de voz"[^>]*>/)![0], /\sdisabled=""/);
  const noKey = render({ voice: { ...voice, disabledReason: 'Configura Gemini' } });
  assert.match(noKey.match(/<button[^>]*aria-label="Grabar nota de voz"[^>]*>/)![0], /\sdisabled=""/);
  const recording = render({ voice: { ...voice, recording: true, seconds: 7.4 } });
  assert.doesNotMatch(recording, /aria-label="Grabar nota de voz"/);
  assert.match(recording, /aria-label="Grabando, 7 segundos de 3:00 como máximo">0:07 \/ 3:00</, 'el límite es un valor junto al reloj');
  assert.doesNotMatch(recording, /Habla con naturalidad|nada se envía sin que lo revises|voice-sheet-hint/, 'sin instrucciones permanentes');
  assert.match(recording, /role="region" aria-label="Modo voz" data-state="recording"/, 'grabar abre el modo voz en todas las superficies');
  assert.match(recording, /aria-label="Descartar nota de voz"/);
  assert.match(recording, /aria-label="Terminar y transcribir"/);
  assert.match(render({ voice: { ...voice, transcribing: true } }), /Transcribiendo tu nota…/);
}

console.log('testAssistantVoiceNotes: ok');
