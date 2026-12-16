/**
 * Sesión del asistente de la app (F4, ADR 0011): un módulo FUERA de React, dueño de la conversación, del historial del modelo,
 * de los adjuntos y del turno en curso. La interfaz solo se suscribe (`subscribe`/`getState`, para `useSyncExternalStore`):
 * cambiar de vista, abrir otra propuesta, remontar el panel o cerrarlo no toca la sesión ni cancela el turno. Cambiar de
 * espacio de trabajo o de sesión (`assistantOwner`) sí la descarta, como antes (privacidad).
 *
 * Cada turno: declaraciones del conjunto de F3a fijadas al empezar (`listAssistantToolset`), instrucciones en tres capas
 * (`buildSystemInstruction('app-assistant', …)`), el bucle nuevo sobre LlmClient (`agentLoop.ts`) y cada llamada por
 * `executeAssistantToolset` con su turno y su número de llamada. Los eventos del turno se reducen con `reduceTurnEvent` (F3c)
 * con los Ajustes y la propuesta del turno como referencias de los supuestos. Al cerrar, el turno entra en el historial solo
 * si está bien formado (`closedTurnProblems`), con los adjuntos sustituidos por una referencia salvo las imágenes de los dos
 * últimos turnos (`fileMarkers.ts`); los archivos de turnos anteriores se listan por su id en el contexto del mensaje.
 *
 * Puertos de F3a que conecta: `openProposal` (navega: abre la propuesta en la vista pedida) y `extractInvoice` (lee la
 * factura adjunta con visión por LlmClient) y `readChatFile` (transcribe cualquier archivo del chat, `fileReading.ts`). Tras `create_proposal` aplicada con `openSimulator`, o `duplicate_proposal`
 * aplicada, la sesión abre el simulador en la propuesta nueva y se lo dice al modelo en el mismo resultado.
 *
 * El texto en streaming vive aquí, no en el store de la simulación: un fragmento no dispara los selectores del simulador.
 *
 * Panel completo (F5b): se puede escribir mientras trabaja. `send` con un turno en curso deja el mensaje en cola
 * (`queued`, varios se juntan en uno) y el bucle cede al terminar el paso en curso (`shouldYield`): el turno se cierra
 * `yielded` con las llamadas ejecutadas y su resultado real, y el mensaje encolado va como turno siguiente. Stop nunca
 * entrega nada: lo encolado vuelve al compositor (delante de lo escrito después). Cada respuesta de herramienta con cambios
 * deja su tarjeta (`changeCards`, la entrada de ChangeCard de F5a) y cada creación la suya (`createdProposals`); Deshacer
 * anota su fallo (`undoErrors`) y `undoTurn` deshace todo el turno. `unseen` marca lo que terminó con el panel cerrado (la
 * insignia).
 */
import { useSimulationStore } from '../../../store/useSimulationStore';
import type { AiProvider } from '../../../../shared/organizationAi';
import { activeAiModel } from '../../../store/slices/aiSlice';
import { fallbackModelForProvider } from '../../../services/llm/models';
import { assistantTurnContext } from '../../../../shared/agentTools/rules';
import { ALREADY_RESOLVED, confirmationContext, confirmsTool, isChatConfirmation, isDestructiveTool, mergeButtonOutcomes, NO_CONFIRMATION, noButtonOutcomes, noteButtonConfirm, noteButtonFailure, type ButtonOutcomes, type ChatConfirmation } from './chatConfirmation';
import type { LlmClient, LlmContent, LlmPart, LlmToolDeclaration } from '../../../services/llm/types';
import { listAssistantToolset, executeAssistantToolset, type AssistantToolResponse } from '../../agentTools/appAssistant/toolset';
import { agentModulePermissions } from '../../agentTools/toolAccess';
import { buildSystemInstruction } from '../../agentTools/appAssistant/instructions';
import { setAssistantToolPorts } from '../../agentTools/appAssistant/ports';
import { undoAssistantActivity } from '../../agentTools/appAssistant/handlers';
import { initialTurnState, reduceTurnEvent, toolResponseEvents, type AssistantTurnEvent, type TurnState } from '../../agentTools/appAssistant/turnEvents';
import type { AssumptionReferences } from '../../agentTools/appAssistant/assumptions';
import { assistantOwner } from '../tools';
import { assistantProjectId } from '../assistantScope';
import { CHAT_FILE_LIMITS, detectChatFileType, forgetChatFiles, listChatFiles, markChatFilesSent, missingChatFileMessage, modelContent, registerChatFile, releaseOldChatFiles, resolveChatFile, toBase64, type ChatFile } from '../chatFiles';
import { reduceImageForModel } from '../imageForModel';
import { closedTurnAttachments, earlierChatFiles, fileMarker, turnStarts } from './fileMarkers';
import { readChatFileWithLlm } from './fileReading';
import { responseForModel } from '../../agentTools/appAssistant/modelView';
import { closedTurnProblems, runAgentLoop, type LoopError } from './agentLoop';
import { scanChatFileWithLlm } from '../../agentTools/appAssistant/scanner';
import { extractInvoiceWithLlm } from './invoiceExtraction';
import { applyNavigationEffect, navigateToProposal } from './navigation';
import { createdProposalView, turnUndoTargets } from '../panelState';
import { engineResults, proposalStateSummary } from '../../../domain/proposalSnapshot';
import { energyCalculationMode } from '../../../../shared/applicationFeatures';
import { effectiveFeatureSettings } from '../../application/featurePolicy';
import { appendThought, finishToolEntry, logValue, type TurnLogEntry } from '../chatExport';
import { DEFAULT_TRANSCRIPTION_MODEL, VOICE_NOTE_LIMITS, transcribeAudio } from '../../../services/llm/transcription';
import { isLlmError } from '../../../services/llm/errors';
import { createAiClient, currentAiAccess, ensureAiAccess } from '../../ai/aiClient';
import type { AssistantSession, AssistantSessionDeps, AssistantSessionState, QueuedMessage, SessionAssistantMessage, SessionUserMessage } from './sessionTypes';
import { incompleteTracker, openResultingProposal, toolError, withToolCards } from './toolOutcome';
import { joinText, localTurnSummaryText, STOP_NOTICES, thinkingFor } from './turnText';
import { accessHold } from '../../session/accessGate';
import { AiUnavailableError, shouldCheckOrganizationAiKey, type AiUnavailableReason } from '../../ai/aiAccess';

export type * from './sessionTypes';
export { assistantToolLabel, isWriteTool, localTurnSummaryText, thinkingFor } from './turnText';

/** Turnos cerrados que se conservan para el modelo (los más antiguos salen enteros: nunca se parte un par llamada/respuesta). */
export const MAX_HISTORY_TURNS = 12;
/** Bytes de adjuntos que viajan en línea con el mensaje (las imágenes, ya reducidas); por encima, solo la referencia (el modelo lo lee con read_chat_file o extract_invoice). */
export const INLINE_ATTACHMENT_BUDGET = 6 * 1024 * 1024;
/** Claude no recibe audio: sin Gemini no hay con qué transcribir, y la nota nunca se le envía. */
export const VOICE_NEEDS_GEMINI_MESSAGE = 'Las notas de voz requieren Google Gemini para transcribir audio. Configura una clave de Gemini en Ajustes → IA o escribe tu mensaje.';
/** Por qué no se puede transcribir: con otro proveedor activo, que falte la clave de Gemini necesita su explicación. */
export const voiceUnavailableMessage = (access: { reason: AiUnavailableReason; message: string }, activeProvider: AiProvider): string =>
  (access.reason === 'missing' && activeProvider !== 'gemini' ? VOICE_NEEDS_GEMINI_MESSAGE : access.message);
export const CONTINUE_PROMPT = 'Continúa con lo que faltaba del turno anterior.';

const store = () => useSimulationStore.getState();
let turnCounter = 0;
const defaultTurnId = () => `turn-${Date.now().toString(36)}-${(turnCounter++).toString(36)}`;
let messageCounter = 0;
const messageId = () => `m-${Date.now().toString(36)}-${(messageCounter++).toString(36)}`;

/** Propuesta que el usuario tiene delante (ninguna en las vistas generales). */
const openProposalId = (): string | undefined => assistantProjectId(store().activeView, store().activeProjectId);


/** Contexto vivo de la app: el mismo objeto que la última parte del mensaje del usuario (`assistantTurnContext`). */
export function liveAppContext(): Record<string, unknown> {
  const s = store();
  return (JSON.parse(assistantTurnContext(assistantProjectId(s.activeView, s.activeProjectId), s.activeView)) as { appContext: Record<string, unknown> }).appContext;
}

const declarationsOf = (tools: ReturnType<typeof listAssistantToolset>): LlmToolDeclaration[] =>
  tools.map((tool) => ({ name: tool.name, description: tool.description, parameters: tool.inputSchema }));

export function createAssistantSession(initial: AssistantSessionDeps = {}): AssistantSession {
  let deps: AssistantSessionDeps = { ...initial };
  const ownerNow = () => (deps.owner ?? assistantOwner)();
  let state: AssistantSessionState = {
    owner: ownerNow(), messages: [], busy: false, draft: '', files: [], loadingFiles: 0, composerError: '', panelOpen: false, expanded: false,
    queued: null, unseen: false, filePickerRequested: false, transcribing: false, voiceDraft: false,
  };
  let history: LlmContent[] = [];
  const listeners = new Set<() => void>();
  const sessionFiles = new Set<string>();
  let controller: AbortController | undefined;
  // Cliente y modelo del turno en curso (los usa el puerto de lectura de facturas). Es un objeto POR TURNO: un turno viejo
  // (tras «Nueva conversación») solo puede borrar o cambiar el suyo, nunca el del turno que corre ahora.
  let activeTurn: { client: LlmClient; model: string } | undefined;
  let generation = 0;
  // Cada Stop invalida el envío automático de una nota de voz que aún se está transcribiendo (Stop no entrega nada).
  let stops = 0;

  const set = (patch: Partial<AssistantSessionState>) => {
    state = { ...state, ...patch };
    for (const listener of [...listeners]) listener();
  };
  const patchMessage = (id: string, update: (m: SessionAssistantMessage) => SessionAssistantMessage) =>
    set({ messages: state.messages.map((m) => (m.id === id && m.role === 'assistant' ? update(m) : m)) });

  const repliesNewestFirst = () => state.messages.filter((m): m is SessionAssistantMessage => m.role === 'assistant').reverse();
  /** La respuesta cuya tarjeta espera esa confirmación. */
  const replyAwaiting = (actionId: string) => repliesNewestFirst().find((m) => m.turn.pendingConfirmations.some((p) => p.actionId === actionId));
  const pendingAction = (actionId: string | undefined) => store().pendingAgentActions.find((a) => a.id === actionId);

  const clearAll = () => {
    controller?.abort('reset');
    generation++;
    activeTurn = undefined;
    forgetChatFiles([...sessionFiles]);
    sessionFiles.clear();
    turnFiles = [];
    history = [];
    byButton = noButtonOutcomes();
    set({ messages: [], busy: false, draft: '', files: [], loadingFiles: 0, composerError: '', queued: null, unseen: false, transcribing: false, voiceDraft: false });
  };

  const syncOwner = () => {
    const owner = ownerNow();
    if (owner === state.owner) return;
    clearAll();
    set({ owner });
  };

  /** Único camino al modelo de la sesión (turno, notas de voz y herramientas que leen documentos). */
  const openClient = async (provider: AiProvider): Promise<LlmClient> => {
    const access = await ensureAiAccess(undefined, provider);
    if (access.kind === 'none') throw new AiUnavailableError(access);
    return (deps.createClient ?? createAiClient)(access);
  };

  /**
   * Cliente y modelo para leer un documento: los del turno en curso o, sin él, los de Ajustes. Siempre juntos: si el proveedor se
   * cambia en Ajustes a mitad del turno, el modelo nuevo no existe en el cliente con que el turno empezó.
   */
  const documentReader = async (): Promise<{ client: LlmClient; model: string }> => {
    if (activeTurn) return { ...activeTurn };
    const s = store();
    return { client: await openClient(s.aiProvider), model: activeAiModel(s) };
  };

  const assistantEnabled = () => store().appAssistantEnabled === true;
  /** La puerta tiene parada la app (contraseña temporal): ni modelo ni herramientas, aunque el panel siga montado detrás. */
  const held = () => accessHold(store());
  const syncEnabled = () => {
    if (!state.busy) return;
    if (!assistantEnabled()) controller?.abort('disabled');
    else if (held()) controller?.abort('held');
  };

  const references = (turn: TurnState): AssumptionReferences => {
    const s = store();
    const proposalId = turn.toolOrder.map((id) => turn.tools[id].proposalId).filter(Boolean).at(-1) ?? s.activeProjectId;
    const project = s.projects.find((p) => p.id === proposalId);
    return { settings: s.defaultSimulationSettings, ...(project ? { project } : {}) };
  };

  /** Adjuntos que se quitan antes de enviarlos: se olvidan (no quedan registrados hasta «Nueva conversación»). */
  const forgetFiles = (list: readonly ChatFile[]) => {
    if (!list.length) return;
    forgetChatFiles(list.map((f) => f.id));
    for (const f of list) sessionFiles.delete(f.id);
  };
  /** Archivos del turno en curso: sus herramientas aún pueden leerlos. */
  let turnFiles: readonly ChatFile[] = [];
  /**
   * Lo que el usuario resolvió con el BOTÓN de una tarjeta desde el último turno: el modelo no lo ve pasar (el resultado de la
   * herramienta sigue diciendo «pendiente»), así que el turno siguiente se lo dice en su contexto, una sola vez.
   */
  let byButton: ButtonOutcomes = noButtonOutcomes();
  /** Aplica el tope de memoria sin soltar nada que esté por enviarse o en uso. */
  const releaseOldFiles = () => releaseOldChatFiles(new Set([...state.files, ...(state.queued?.files ?? []), ...turnFiles].map((f) => f.id)));
  const maxFilesText = `Máximo ${CHAT_FILE_LIMITS.maxFiles} archivos por mensaje`;
  const tooManyFiles = (kept: number, total: number) => `${maxFilesText}: quedan ${kept} de ${total}.`;

  /** Más adjuntos de los que caben en un mensaje (solo pasa al devolver la cola): no se envía hasta quitar los que sobran. */
  const removeExtraFiles = (total: number) => `${maxFilesText}: quita ${total - CHAT_FILE_LIMITS.maxFiles} para enviar.`;

  /**
   * Devuelve lo encolado al compositor (Stop, apagado): primero lo encolado, que se escribió antes. No se descarta ningún
   * adjunto: si entre la cola y el compositor pasan del máximo, se quedan todos y el envío espera a que se quiten los que sobran.
   */
  const returnQueueToComposer = () => {
    const queued = state.queued;
    if (!queued) return;
    const all = [...queued.files, ...state.files];
    set({
      queued: null, draft: joinText(queued.text, state.draft), files: all,
      ...(all.length > CHAT_FILE_LIMITS.maxFiles ? { composerError: removeExtraFiles(all.length) } : {}),
    });
  };

  /** `fromQueue`: el texto y los archivos salen de la cola, así que el compositor (lo que se escribe ahora) no se toca. */
  async function runTurn(text: string, files: readonly ChatFile[], fromQueue = false, confirmation: ChatConfirmation = NO_CONFIRMATION, voice = false): Promise<void> {
    const confirmedTitles = [...confirmation.applied, ...confirmation.running];
    const owner = state.owner;
    const myGeneration = generation;
    const turnId = (deps.newTurnId ?? defaultTurnId)();
    const userMessage: SessionUserMessage = {
      id: messageId(), role: 'user', text, files: files.map((f) => f.name), at: new Date().toISOString(),
      ...(voice ? { voice: true } : {}), ...(confirmedTitles.length ? { confirmed: confirmedTitles } : {}),
    };
    const previousReply = repliesNewestFirst()[0]?.turn.text ?? '';
    const assistantId = turnId;
    let assistant: SessionAssistantMessage = { id: assistantId, role: 'assistant', turn: initialTurnState(turnId), liveText: '', startedAt: Date.now(), openProposalId: openProposalId(), log: [] };
    const stale = () => myGeneration !== generation;
    const update = (fn: (m: SessionAssistantMessage) => SessionAssistantMessage) => {
      if (stale()) return;
      assistant = fn(assistant);
      patchMessage(assistantId, () => assistant);
    };
    /** Anota en el registro del turno (exportación). */
    const logEntries = (fn: (log: TurnLogEntry[]) => TurnLogEntry[]) => update((m) => ({ ...m, log: fn(m.log ?? []) }));
    const reduce = (events: AssistantTurnEvent | AssistantTurnEvent[]) =>
      update((m) => ({ ...m, turn: (Array.isArray(events) ? events : [events]).reduce((turn, event) => reduceTurnEvent(turn, event, references(turn)), m.turn) }));

    const s = store();
    const known = currentAiAccess();
    // Con sesión, la organización puede tener clave aunque aún no se sepa: se comprueba dentro del turno.
    if (known.kind === 'none' && !shouldCheckOrganizationAiKey(s)) {
      const error = { code: known.reason === 'missing' ? 'missing_key' : known.reason, message: known.message };
      assistant = { ...assistant, log: [{ at: Date.now(), type: 'closed', outcome: 'failed', toolCalls: 0, error }], outcome: 'failed', error, retryText: text, turn: reduceTurnEvent(assistant.turn, { type: 'recoverable_error', code: error.code, message: error.message, recoverable: false }) };
      set({ messages: [...state.messages, userMessage, assistant], busy: false, ...(fromQueue ? {} : { draft: '', voiceDraft: false }), ...(state.panelOpen ? {} : { unseen: true }) });
      return;
    }

    const abort = new AbortController();
    controller = abort;
    const stopNotice = () => STOP_NOTICES[String(abort.signal.reason)];
    turnFiles = files;
    set({ messages: [...state.messages, userMessage, assistant], busy: true, ...(fromQueue ? {} : { draft: '', files: [], composerError: '', voiceDraft: false }) });
    // Lo que el turno aplicó o dejó incompleto, para el resumen (`missing`) y para decidir si se ofrece reintentar.
    const incomplete = incompleteTracker();
    let toolCount = 0;
    let turnRef: { client: LlmClient; model: string } | undefined;
    try {
      // Proveedor y modelo son los de Ajustes al enviar: un cambio posterior vale para el turno siguiente.
      const client = await openClient(s.aiProvider);
      if (abort.signal.aborted || stale()) throw new DOMException('cancelled', 'AbortError');
      const model = activeAiModel(s);
      turnRef = { client, model };
      activeTurn = turnRef;
      const fallbackModel = fallbackModelForProvider(s.aiProvider, model);
      // Fijos para todo el turno.
      const tools = listAssistantToolset();
      const systemInstruction = buildSystemInstruction('app-assistant', { tools, permissions: agentModulePermissions() });
      let inlineBudget = INLINE_ATTACHMENT_BUDGET;
      // Desde aquí los adjuntos del mensaje son archivos de la conversación: las herramientas ya pueden resolverlos.
      markChatFilesSent(files.map((f) => f.id));
      const fileParts = files.flatMap((f): LlmPart[] => {
        // Una imagen viaja en su copia reducida; anexar y las subllamadas usan el original.
        const sent = modelContent(f);
        const inline = sent.bytes.byteLength <= inlineBudget;
        if (inline) inlineBudget -= sent.bytes.byteLength;
        return [{ type: 'text', text: fileMarker(f, inline) }, ...(inline ? [{ type: 'inlineData' as const, mimeType: sent.mimeType, data: toBase64(sent.bytes) }] : [])];
      });
      // Los archivos de turnos anteriores siguen disponibles por su id: ni los de este mensaje (llevan marcador) ni los que aún no se enviaron.
      const unsent = new Set([...files, ...state.files, ...(state.queued?.files ?? [])].map((f) => f.id));
      const earlierFiles = earlierChatFiles(listChatFiles(), (fileId) => sessionFiles.has(fileId) && !unsent.has(fileId));
      // Lo resuelto con el botón desde el último turno se entrega aquí y se olvida (si el turno no llega a salir, se conserva).
      const button = byButton;
      byButton = noButtonOutcomes();
      const user: LlmContent = {
        role: 'user',
        parts: [
          { type: 'text', text: text.slice(0, 12000) },
          ...fileParts,
          // Contexto de la app: última parte del mensaje del usuario (después viaja dentro de cada resultado).
          { type: 'text', text: JSON.stringify({ appContext: { ...liveAppContext(), ...earlierFiles, ...confirmationContext(confirmation, button) } }) },
        ],
      };

      const result = await runAgentLoop({
        client, model, fallbackModel, systemInstruction, tools: declarationsOf(tools), history, user,
        signal: abort.signal,
        limits: deps.limits,
        sleep: deps.sleep,
        // Escribir mientras trabaja: el turno cede al terminar el paso en curso.
        shouldYield: () => !!state.queued,
        liveContext: liveAppContext,
        thinking: thinkingFor,
        closingText: (outcome, error) => localTurnSummaryText(assistant.turn, outcome, toolCount, error),
        onEvent: (event) => {
          const at = Date.now();
          if (event.type === 'round_started') {
            if (turnRef) turnRef.model = event.model;
            update((m) => ({ ...m, liveText: '', log: [...(m.log ?? []), { at, type: 'round', round: event.round, model: event.model }] }));
          } else if (event.type === 'text') update((m) => ({ ...m, liveText: m.liveText + event.text }));
          else if (event.type === 'thought') update((m) => ({ ...m, thinking: `${m.thinking ?? ''}${event.text}`.slice(-240), log: appendThought(m.log ?? [], at, event.text) }));
          else if (event.type === 'round_finished') {
            // En una sola escritura: la burbuja pasa de «llegando» a nota o a respuesta sin quedarse vacía en medio.
            const note = event.toolCalls > 0;
            update((m) => ({
              ...m, liveText: '', thinking: undefined,
              ...(event.text ? { log: [...(m.log ?? []), { at, type: 'text' as const, text: event.text }] } : {}),
              ...(event.text.trim() ? (note ? { progressText: event.text } : { turn: reduceTurnEvent(m.turn, { type: 'text_delta', text: event.text }, references(m.turn)) }) : {}),
            }));
          } else if (event.type === 'round_retry') logEntries((log) => [...log, { at, type: 'retry', round: event.round, reason: event.reason }]);
          else if (event.type === 'model_fallback')
            update((m) => ({
              ...m, modelNotice: `El modelo ${event.from} no respondió; este turno usa ${event.to}.`,
              log: [...(m.log ?? []), { at, type: 'fallback', from: event.from, to: event.to, reason: event.reason }],
            }));
        },
        execute: async (call, signal) => {
          toolCount++;
          reduce({ type: 'tool_call_started', callId: call.callId, name: call.name, args: call.args });
          logEntries((log) => [...log, { at: Date.now(), type: 'tool', callId: call.callId, name: call.name, args: logValue(call.args), status: 'running' }]);
          const logDone = (done: AssistantToolResponse) => {
            const { cards: _c, ...logged } = done;
            logEntries((log) => finishToolEntry(log, call.callId, { at: Date.now(), status: done.status, ...(done.error ? { error: { code: done.error.code, message: done.error.message } } : {}), response: logged }));
          };
          const refused = (response: AssistantToolResponse) => {
            reduce(toolResponseEvents(call.callId, response, { args: call.args }));
            logDone(response);
          };
          // Apagado en Ajustes a mitad de turno: nada se ejecuta y el turno se cierra (no depende solo de la suscripción).
          if (!assistantEnabled()) {
            abort.abort('disabled');
            const off = toolError(call.name, 'assistant_disabled', 'El asistente se desactivó en Ajustes: no se ejecutó.');
            refused(off);
            return off as unknown as Record<string, unknown>;
          }
          let response: AssistantToolResponse;
          try {
            response = await executeAssistantToolset({ name: call.name, args: call.args }, { source: 'app-assistant', owner, signal, turnId, callId: call.callId, userText: text, previousReply });
          } catch (error) {
            // El bucle devuelve el error al modelo; aquí queda en el estado del turno y en el registro.
            refused(toolError(call.name, 'tool_failed', error instanceof Error ? error.message : 'La herramienta falló.'));
            throw error;
          }
          const outcome = signal.aborted || stale() || !assistantEnabled() ? { response } : openResultingProposal(call, response);
          response = outcome.response;
          const { forModel, openedId } = outcome as ReturnType<typeof openResultingProposal>;
          // La abrió la sesión: un «sí» posterior a lo pendiente sobre otra propuesta sigue valiendo.
          if (openedId) update((m) => ({ ...m, sessionOpened: [...(m.sessionOpened ?? []), openedId] }));
          incomplete.note(response);
          const project = response.proposalId ? store().projects.find((p) => p.id === response.proposalId) : undefined;
          const knownAssumptions = assistant.turn.assumptions.length;
          reduce(toolResponseEvents(call.callId, response, { ...(project ? { project } : {}), args: call.args }));
          logDone({ ...response, ...forModel });
          update((m) => withToolCards(m, call, response, knownAssumptions));
          // Las tarjetas son de la interfaz (ya salieron de `response`): el modelo recibe la forma común sin ellas ni las rutas de contabilidad.
          return responseForModel({ ...response, ...forModel });
        },
      });
      if (stale()) return;
      // El turno cerrado entra en el historial solo si está bien formado (nunca un functionCall huérfano).
      if (result.contents.length) {
        // Los adjuntos de un turno cerrado quedan como referencia, salvo las imágenes de los dos últimos turnos (`fileMarkers.ts`).
        const closed = closedTurnAttachments([...history, ...result.contents]);
        if (!closedTurnProblems(closed).length) {
          history = closed;
          const starts = turnStarts(history);
          if (starts.length > MAX_HISTORY_TURNS) history = history.slice(starts[starts.length - MAX_HISTORY_TURNS]);
        }
      } else byButton = mergeButtonOutcomes(button, byButton);
      // Sin texto final (a veces Gemini, o un turno cortado), la última nota es la respuesta.
      if (!assistant.turn.text.trim() && assistant.progressText) reduce({ type: 'text_delta', text: assistant.progressText });
      if (result.outcome === 'failed') reduce({ type: 'recoverable_error', code: result.error?.code ?? 'failed', message: result.error?.message ?? 'No se pudo completar.', recoverable: false });
      else reduce({ type: 'turn_finished', summary: { missing: incomplete.missing() } });
      const appliedSomething = Object.values(assistant.turn.tools).some((call) => call.status === 'applied' || call.status === 'pending_confirmation');
      const notice = result.outcome === 'finished'
        ? (assistant.turn.text.trim() ? undefined : localTurnSummaryText(assistant.turn, 'finished', toolCount))
        : result.outcome === 'cancelled' && stopNotice()
          ? localTurnSummaryText(assistant.turn, 'cancelled', toolCount).replace(/^Detenido\./, stopNotice()!)
          : localTurnSummaryText(assistant.turn, result.outcome, toolCount, result.error);
      update((m) => ({
        ...m, liveText: '', progressText: undefined, thinking: undefined, outcome: result.outcome,
        log: [...(m.log ?? []), {
          at: Date.now(), type: 'closed', outcome: result.outcome, toolCalls: result.toolCalls,
          ...(result.error ? { error: { code: result.error.code, message: result.error.message } } : {}), ...(result.truncated ? { truncated: true } : {}), ...(notice ? { notice } : {}),
        }],
        ...(notice ? { notice } : {}),
        ...(result.truncated ? { notice: joinText(notice ?? '', 'La respuesta quedó cortada por su longitud.') } : {}),
        ...(result.error ? { error: result.error } : {}),
        ...(result.outcome === 'step_limit' || result.outcome === 'time_limit' ? { canContinue: true } : {}),
        ...(result.outcome === 'failed' && !appliedSomething ? { retryText: text } : {}),
      }));
    } catch (error) {
      if (stale()) return;
      const cancelled = abort.signal.aborted;
      // Sin camino al modelo no se envió nada: los adjuntos vuelven al compositor para reintentar con ellos.
      const unavailable = !cancelled && error instanceof AiUnavailableError;
      if (unavailable) {
        markChatFilesSent(files.map((f) => f.id), false);
        set({ files: [...files, ...state.files] });
      }
      const loopError: LoopError = { code: cancelled ? 'cancelled' : unavailable ? (error.reason === 'missing' ? 'missing_key' : error.reason) : 'failed', message: error instanceof Error ? error.message : 'No se pudo completar la consulta.' };
      if (cancelled) reduce({ type: 'turn_finished', summary: {} });
      else reduce({ type: 'recoverable_error', code: loopError.code, message: loopError.message, recoverable: false });
      update((m) => ({ ...m, log: [...(m.log ?? []), { at: Date.now(), type: 'closed', outcome: cancelled ? 'cancelled' : 'failed', toolCalls: toolCount, ...(cancelled ? {} : { error: loopError }) }], liveText: '', progressText: undefined, thinking: undefined, outcome: cancelled ? 'cancelled' : 'failed', ...(cancelled ? { notice: stopNotice() ?? 'Detenido.' } : { error: loopError, retryText: text }) }));
    } finally {
      if (controller === abort) controller = undefined;
      if (activeTurn === turnRef) activeTurn = undefined;
      if (turnFiles === files) {
        turnFiles = [];
        releaseOldFiles();
      }
      // Con un mensaje en cola el turno siguiente arranca enseguida: `busy` no baja (nadie puede colar otro envío en medio).
      if (!stale()) set({ busy: !!state.queued && !abort.signal.aborted, ...(state.panelOpen ? {} : { unseen: true }) });
    }
  }

  /** Recalcula las tarjetas «Propuesta creada» del turno desde el estado vivo tras confirmar o deshacer un cambio. */
  function syncCreatedProposals(m: SessionAssistantMessage): SessionAssistantMessage {
    if (!m.createdProposals?.length) return m;
    const s = store();
    const mode = energyCalculationMode(effectiveFeatureSettings(s));
    return {
      ...m,
      createdProposals: m.createdProposals.map((entry) => {
        const project = s.projects.find((p) => p.id === entry.card.proposalId);
        if (!project || project.isDeleted) return entry;
        return {
          ...entry,
          card: createdProposalView(project.id, proposalStateSummary(project, { open: project.id === s.activeProjectId }), engineResults(project, mode)),
        };
      }),
    };
  }

  /**
   * Confirma los cambios aún pendientes de la ÚLTIMA respuesta del asistente: los títulos de los aplicados y los que un «sí» dejó
   * esperando su botón. Ante la duda de a qué se refiere el «sí», no confirma: con algo destructivo entre varias acciones, ninguna;
   * y si desde entonces se abrió otra propuesta, tampoco lo que era de la anterior. Lo que falla o caducó se devuelve con su motivo.
   */
  function confirmLatestPending(text: string): ChatConfirmation {
    const last = repliesNewestFirst()[0];
    const waiting = (last?.turn.pendingConfirmations ?? []).flatMap((pending) => {
      const action = last?.resolutions?.[pending.actionId] ? undefined : pendingAction(pending.actionId);
      return action?.status === 'pending' ? [action] : [];
    });
    const open = openProposalId();
    const movedOn = (actionId: string) => {
      const target = last?.changeCards?.find((c) => c.input.actionId === actionId)?.input.proposalId;
      return !!target && !!open && open !== target && open !== last?.openProposalId && !last?.sessionOpened?.includes(open);
    };
    const ambiguous = waiting.length > 1 && waiting.some((action) => isDestructiveTool(action.tool));
    const result: ChatConfirmation = { applied: [], running: [], held: [], failed: [] };
    if (!isChatConfirmation(text)) return result;
    for (const action of waiting) {
      if (ambiguous || movedOn(action.id) || !confirmsTool(text, action.tool)) { result.held.push(action.title); continue; }
      // Una caducada también pasa por aquí: no se aplica, y su tarjeta y el modelo reciben el motivo.
      const outcome = confirmAction(action.id);
      if (!outcome.success) { result.failed.push({ title: action.title, error: outcome.error || 'No se pudo aplicar.' }); continue; }
      (pendingAction(action.id)?.running ? result.running : result.applied).push(action.title);
    }
    return result;
  }

  /** Aplica una confirmación pendiente y lo deja en su mensaje (la tarjeta). La usan el botón y el «sí» escrito. */
  function confirmAction(actionId: string, onSettledError?: (error: string) => void): { success: boolean; error?: string } {
    const message = replyAwaiting(actionId);
    if (message?.resolutions?.[actionId]) return { success: false, error: ALREADY_RESOLVED };
    const result = store().confirmAgentAction(actionId);
    if (result.held) return result;
    if (message) patchMessage(message.id, (m) => {
      const next: SessionAssistantMessage = { ...m, resolutions: { ...m.resolutions, [actionId]: result.success ? 'applied' : result.error || 'No se pudo aplicar.' } };
      return result.success ? syncCreatedProposals(next) : next;
    });
    // El fallo de lo que siguió en la red queda en el mensaje: la acción puede salir de la cola y la tarjeta no debe decir «Aplicado».
    if (message) void result.settled?.then((error) => {
      if (!error) return;
      patchMessage(message.id, (m) => ({ ...m, resolutions: { ...m.resolutions, [actionId]: error } }));
      onSettledError?.(error);
    });
    return result;
  }

  const session: AssistantSession = {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    async send(input) {
      syncOwner();
      // El panel queda detrás de la puerta: lo escrito sigue en el compositor.
      if (held() || state.loadingFiles > 0) return;
      const text = (input ?? state.draft).trim();
      if (!text) return;
      if (state.busy) {
        // Escribir mientras trabaja: a la cola (varios mensajes se juntan); se entrega al terminar el paso en curso. Los
        // adjuntos que no caben en el mensaje encolado se quedan en el compositor, con su aviso (nunca se pierden).
        const previous = state.queued;
        const all = [...(previous?.files ?? []), ...state.files];
        const queuedFiles = all.slice(0, CHAT_FILE_LIMITS.maxFiles);
        const left = all.slice(CHAT_FILE_LIMITS.maxFiles);
        set({
          queued: { text: previous ? `${previous.text}\n\n${text}` : text, files: queuedFiles },
          files: left, composerError: left.length ? tooManyFiles(queuedFiles.length, all.length) : '', ...(input === undefined ? { draft: '', voiceDraft: false } : {}),
        });
        return;
      }
      if (state.files.length > CHAT_FILE_LIMITS.maxFiles) { set({ composerError: removeExtraFiles(state.files.length) }); return; }
      const myGeneration = generation;
      let next: QueuedMessage = { text, files: [...state.files] };
      let fromQueue = false;
      // Un «sí» a lo que espera confirmación en la última respuesta equivale a pulsar «Confirmar» (lo decide el texto del usuario).
      let confirmed = confirmLatestPending(text);
      // Solo el borrador del compositor recuerda si salió de una nota de voz (un texto pasado a mano, no).
      let voice = input === undefined && state.voiceDraft;
      for (;;) {
        await runTurn(next.text, next.files, fromQueue, confirmed, voice);
        confirmed = NO_CONFIRMATION;
        voice = false;
        if (myGeneration !== generation) return;
        const queued = state.queued;
        if (!queued) { if (state.busy && !controller) set({ busy: false }); return; }
        // Apagado en Ajustes (o contraseña temporal) mientras esperaba: no se envía; vuelve al compositor.
        if (!assistantEnabled() || held()) { returnQueueToComposer(); set({ busy: false }); return; }
        set({ queued: null });
        next = { text: queued.text, files: [...queued.files] };
        fromQueue = true;
      }
    },
    continueTurn() { return state.busy ? Promise.resolve() : session.send(CONTINUE_PROMPT); },
    cancel() {
      stops++;
      if (!state.busy) return;
      // Stop no entrega nada: ni reenvía el mensaje del turno ni el encolado, que vuelve al compositor.
      returnQueueToComposer();
      controller?.abort('stop');
    },
    unqueue: returnQueueToComposer,
    reset: clearAll,
    syncOwner,
    syncEnabled,
    // Vaciar el borrador olvida que venía de una nota de voz.
    setDraft: (draft) => { if (draft !== state.draft) set({ draft, ...(draft.trim() ? {} : { voiceDraft: false }) }); },
    voiceCapture: () => ({ generation, stops }),
    async sendVoiceNote(audio, options = {}) {
      syncOwner();
      if (state.transcribing) return null;
      const s = store();
      const fail = (message: string) => { set({ composerError: message }); return null; };
      if (s.voiceInputEnabled === false) return fail('Las notas de voz están desactivadas en Ajustes → IA.');
      // Siempre Gemini, sea cual sea el proveedor activo.
      const access = currentAiAccess('gemini');
      if (access.kind === 'none' && !shouldCheckOrganizationAiKey(s, 'gemini')) return fail(voiceUnavailableMessage(access, s.aiProvider));
      if (audio.seconds < VOICE_NOTE_LIMITS.minSeconds || !audio.bytes.length) return fail('La nota de voz es demasiado corta.');
      if (audio.bytes.length > VOICE_NOTE_LIMITS.maxBytes) return fail('La nota de voz es demasiado larga: graba una más corta.');
      // Desde que se terminó de grabar (no desde que llega el audio, que tarda en decodificarse): una conversación nueva desde
      // entonces descarta la nota.
      if (options.capture && options.capture.generation !== generation) return null;
      const myGeneration = generation;
      const myStops = options.capture?.stops ?? stops;
      set({ transcribing: true, composerError: '' });
      try {
        const client = await openClient('gemini');
        // Una conversación o una cuenta nuevas durante la espera descartan la nota antes de enviarla.
        if (myGeneration !== generation) return null;
        const text = await transcribeAudio({
          client, model: s.transcriptionModel?.trim() || DEFAULT_TRANSCRIPTION_MODEL, language: s.transcriptionLanguage,
          audio: { mimeType: audio.mimeType, data: toBase64(audio.bytes.slice().buffer as ArrayBuffer) },
        });
        if (myGeneration !== generation) return null;
        // La transcripción se une a lo que ya hubiera escrito; el usuario la revisa y envía (o se envía sola, según Ajustes).
        set({ transcribing: false, draft: joinText(state.draft.trim(), text), voiceDraft: true });
        // Tras un Stop el texto se queda en el compositor para revisarlo: nunca se envía solo.
        if (s.voiceAutoSend && state.loadingFiles === 0 && myStops === stops) void session.send();
        return text;
      } catch (error) {
        if (myGeneration !== generation) return null;
        const detail = isLlmError(error, 'not_found')
          ? 'El modelo de transcripción no está disponible: elige otro en Ajustes → IA → Notas de voz.'
          : error instanceof AiUnavailableError ? voiceUnavailableMessage(error, s.aiProvider)
            : error instanceof Error ? error.message : 'No se pudo transcribir la nota de voz.';
        set({ transcribing: false, composerError: detail });
        return null;
      }
    },
    setPanelOpen: (panelOpen) => { if (panelOpen !== state.panelOpen || (panelOpen && state.unseen)) set({ panelOpen, ...(panelOpen ? { unseen: false } : {}) }); },
    setExpanded: (expanded) => { if (expanded !== state.expanded) set({ expanded }); },
    setPanelWidth: (panelWidth) => { if (panelWidth !== state.panelWidth) set({ panelWidth }); },
    requestFilePicker: () => set({ filePickerRequested: true }),
    consumeFilePickerRequest: () => { if (state.filePickerRequested) set({ filePickerRequested: false }); },
    async addFiles(list) {
      set({ composerError: '' });
      const selected = Array.from(list);
      // Los que aún se leen (otra selección sin terminar) también ocupan sitio.
      const free = Math.max(0, CHAT_FILE_LIMITS.maxFiles - state.files.length - state.loadingFiles);
      if (selected.length > free) set({ composerError: `${maxFilesText}: se adjuntan ${free} de ${selected.length}.` });
      const batch = selected.slice(0, free);
      const myGeneration = generation;
      set({ loadingFiles: state.loadingFiles + batch.length });
      for (const file of batch) {
        try {
          const bytes = await file.arrayBuffer();
          const mimeType = detectChatFileType(bytes);
          // Si la reducción falla, el modelo recibe el original.
          const copy = mimeType?.startsWith('image/') && bytes.byteLength <= CHAT_FILE_LIMITS.maxBytes
            ? await (deps.reduceImage ?? reduceImageForModel)({ bytes, mimeType }).catch(() => undefined) : undefined;
          if (myGeneration !== generation) continue;
          const registered = registerChatFile(file.name, bytes, copy, { unsent: true });
          sessionFiles.add(registered.id);
          // Si mientras se leía volvió la cola al compositor (Stop), se queda igual y se pide quitar los que sobran.
          const files = [...state.files, registered];
          set({ files, ...(files.length > CHAT_FILE_LIMITS.maxFiles ? { composerError: removeExtraFiles(files.length) } : {}) });
          releaseOldFiles();
        } catch (e) {
          set({ composerError: e instanceof Error ? e.message : 'No se pudo adjuntar el archivo.' });
        } finally {
          if (myGeneration === generation) set({ loadingFiles: Math.max(0, state.loadingFiles - 1) });
        }
      }
    },
    removeFile(id) {
      const files = state.files.filter((f) => f.id !== id);
      forgetFiles(state.files.filter((f) => f.id === id));
      // El aviso de «quita N» sigue a los que quedan: cuenta los que aún sobran y se va cuando ya caben.
      const asked = state.composerError === removeExtraFiles(state.files.length);
      set({ files, ...(asked ? { composerError: files.length > CHAT_FILE_LIMITS.maxFiles ? removeExtraFiles(files.length) : '' } : {}) });
    },
    confirmPending(actionId) {
      // El botón de la tarjeta: además de aplicar, queda anotado para decírselo al modelo en el turno siguiente.
      const title = pendingAction(actionId)?.title;
      const mine = !!replyAwaiting(actionId);
      // Falló después, en la red: va al acumulador vigente (el turno siguiente pudo llevarse ya el anterior).
      const at = generation; // tras «Nueva conversación» o un cambio de cuenta, el fallo ya no es de esta conversación
      const result = confirmAction(actionId, (error) => { if (title && mine && at === generation) noteButtonFailure(byButton, title, error); });
      if (title && mine) noteButtonConfirm(byButton, title, result, !!pendingAction(actionId)?.running);
      return result;
    },
    rejectPending(actionId) {
      const title = store().pendingAgentActions.find((a) => a.id === actionId && a.status === 'pending')?.title;
      store().rejectAgentAction(actionId);
      const message = replyAwaiting(actionId);
      if (message && title && !message.resolutions?.[actionId]) byButton.rejected.push(title);
      if (message) patchMessage(message.id, (m) => ({ ...m, resolutions: { ...m.resolutions, [actionId]: 'rejected' } }));
    },
    undoActivity(activityId) {
      const result = undoAssistantActivity(activityId);
      const message = repliesNewestFirst().find((m) =>
        Object.values(m.turn.tools).some((call) => call.activityId === activityId) || !!m.changeCards?.some((c) => c.input.activityId === activityId
          // Un cambio confirmado desde la tarjeta: su actividad la dice la cola de confirmaciones.
          || (!!c.input.actionId && pendingAction(c.input.actionId)?.activityId === activityId)));
      // También el fallo: la tarjeta lo muestra (sin él, el botón fallaría en silencio); el permanente deja de ofrecerse.
      if (message) patchMessage(message.id, (m) => {
        if (result.success) {
          const { [activityId]: _e, ...undoErrors } = m.undoErrors ?? {};
          const { [activityId]: _b, ...undoBlocked } = m.undoBlocked ?? {};
          return syncCreatedProposals({ ...m, undone: { ...m.undone, [activityId]: true }, undoErrors, undoBlocked, undoTurnError: undefined });
        }
        return {
          ...m, undoErrors: { ...m.undoErrors, [activityId]: result.error || 'No se pudo deshacer.' },
          undoBlocked: result.permanent ? { ...m.undoBlocked, [activityId]: true } : m.undoBlocked,
        };
      });
      return { success: result.success, ...(result.error ? { error: result.error } : {}) };
    },
    undoTurn(turnId) {
      let undone = 0;
      const message = () => repliesNewestFirst().find((m) => m.id === turnId);
      const fail = (error: string | undefined) => {
        const text = error || 'No se pudo deshacer.';
        // El fallo queda junto al botón; si fue permanente, el cambio sale de la lista y, con menos de dos, el botón se retira.
        if (message()) patchMessage(turnId, (m) => ({ ...m, undoTurnError: text }));
        return { success: false, undone, error: text };
      };
      for (const id of turnUndoTargets(turnId, store().agentActivity, message()?.undoBlocked)) {
        const result = session.undoActivity(id);
        if (!result.success) return fail(undone ? `Se deshicieron ${undone} cambios; el resto no: ${result.error}` : result.error);
        undone++;
      }
      if (!undone) return fail('No queda nada de este turno que deshacer.');
      return { success: true, undone };
    },
    history: () => history,
    connectPorts() {
      setAssistantToolPorts({
        openProposal: navigateToProposal,
        navigate: applyNavigationEffect,
        async scanDocument({ file, kind, supplierName, signal }) {
          return scanChatFileWithLlm({ ...await documentReader(), file, kind, supplierName, signal });
        },
        async readChatFile({ file, question, signal }) { return readChatFileWithLlm({ ...await documentReader(), file, question, signal }); },
        async extractInvoice({ fileId, signal }) {
          const file = resolveChatFile(fileId);
          if (!file) throw new Error(missingChatFileMessage(fileId));
          return extractInvoiceWithLlm({ ...await documentReader(), file, signal });
        },
      });
    },
    configure(next) { deps = { ...deps, ...next }; },
  };
  return session;
}

let singleton: AssistantSession | undefined;
/** La sesión única de la app: se crea al primer uso, conecta los puertos y sigue al espacio de trabajo/sesión. */
export function assistantSession(): AssistantSession {
  if (!singleton) {
    singleton = createAssistantSession();
    singleton.connectPorts();
    useSimulationStore.subscribe(() => { singleton!.syncOwner(); singleton!.syncEnabled(); });
  }
  return singleton;
}
