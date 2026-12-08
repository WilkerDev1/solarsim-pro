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
import { fallbackModelForProvider, isAnthropicModelId } from '../../../services/llm/models';
import { assistantTurnContext } from '../../../../shared/agentTools/rules';
import { confirmsTool, isChatConfirmation, isDestructiveTool } from './chatConfirmation';
import type { LlmClient, LlmContent, LlmPart, LlmRequest, LlmToolDeclaration } from '../../../services/llm/types';
import { listAssistantToolset, executeAssistantToolset, type AssistantToolResponse } from '../../agentTools/appAssistant/toolset';
import { appAssistantToolDefinitions } from '../../agentTools/appAssistant/definitions';
import { buildSystemInstruction } from '../../agentTools/appAssistant/instructions';
import { setAssistantToolPorts } from '../../agentTools/appAssistant/ports';
import { catalogAlternativeNotice, undoAssistantActivity, type CatalogAlternative } from '../../agentTools/appAssistant/handlers';
import {
  initialTurnState, reduceTurnEvent, toolResponseEvents, turnSummary, type AssistantTurnEvent, type TurnState,
} from '../../agentTools/appAssistant/turnEvents';
import type { AssumptionReferences } from '../../agentTools/appAssistant/assumptions';
import { assistantOwner } from '../tools';
import { assistantProjectId } from '../assistantScope';
import { CHAT_FILE_LIMITS, detectChatFileType, forgetChatFiles, listChatFiles, markChatFilesSent, missingChatFileMessage, modelContent, registerChatFile, releaseOldChatFiles, resolveChatFile, toBase64, type ChatFile } from '../chatFiles';
import { reduceImageForModel, type ImageReducer } from '../imageForModel';
import { closedTurnAttachments, earlierChatFiles, fileMarker, turnStarts } from './fileMarkers';
import { readChatFileWithLlm } from './fileReading';
import { responseForModel } from '../../agentTools/appAssistant/modelView';
import { closedTurnProblems, runAgentLoop, type LoopError, type LoopLimits, type LoopOutcome } from './agentLoop';
import { changeCardInputFromResponse, type ChangeCardInput } from '../../assistantFeedback/changeCardModel';
import { toolCardFromResponse, type AssistantToolCard } from '../../assistantFeedback/toolCards';
import { scanChatFileWithLlm } from '../../agentTools/appAssistant/scanner';
import { dockHighlightStore } from '../../../store/dockHighlightStore';
import { extractInvoiceWithLlm } from './invoiceExtraction';
import { applyNavigationEffect, navigateToProposal, openProposalView } from './navigation';
import { createdProposalCard, createdProposalView, refreshCreatedProposalCard, turnUndoTargets, type CreatedProposalCardView } from '../panelState';
import { engineResults, proposalStateSummary } from '../../../domain/proposalSnapshot';
import { energyCalculationMode } from '../../../../shared/applicationFeatures';
import { effectiveFeatureSettings } from '../../application/featurePolicy';
import { appendThought, finishToolEntry, logValue, type TurnLogEntry } from '../chatExport';
import { DEFAULT_TRANSCRIPTION_MODEL, VOICE_NOTE_LIMITS, transcribeAudio } from '../../../services/llm/transcription';
import { isLlmError } from '../../../services/llm/errors';
import { createAiClient, currentAiAccess, ensureAiAccess } from '../../ai/aiClient';
import { AiUnavailableError, shouldCheckOrganizationAiKey, type AiAccess, type AiUnavailableReason } from '../../ai/aiAccess';

export interface SessionUserMessage {
  id: string;
  role: 'user';
  text: string;
  files: string[];
  /** Cuándo se envió (ISO). */
  at?: string;
  /** El texto salió de una nota de voz transcrita. */
  voice?: boolean;
  /** Cambios pendientes que este mensaje («sí») confirmó. */
  confirmed?: string[];
}
export interface SessionAssistantMessage {
  id: string;
  role: 'assistant';
  /** Estado del turno (eventos de F3c reducidos): texto aceptado, llamadas, confirmaciones, supuestos y resumen. */
  turn: TurnState;
  /** Texto que está llegando en la ronda en curso (aún no aceptado). */
  liveText: string;
  /**
   * Última nota del modelo en una ronda que terminó en herramientas («Voy a mirar…»): se ve mientras trabaja y no entra en la
   * respuesta final, salvo que el turno acabe sin texto final.
   */
  progressText?: string;
  /** Último resumen de pensamiento del modelo (se muestra mientras trabaja). */
  thinking?: string;
  outcome?: LoopOutcome;
  /** Explicación breve del cierre cuando no es una respuesta normal (Stop, límite, sin texto final). */
  notice?: string;
  error?: LoopError;
  /** Aviso discreto de modelo de respaldo. */
  modelNotice?: string;
  /** Se ofrece «Continuar» (límite de pasos o de tiempo). */
  canContinue?: boolean;
  /** Se ofrece «Reintentar»: solo si el turno no aplicó nada (reintentar no repite cambios). */
  retryText?: string;
  /** Confirmaciones resueltas desde el panel: `applied`, `rejected` o el error. */
  resolutions?: Record<string, string>;
  /** Cambios deshechos desde el panel (activityId → true). */
  undone?: Record<string, boolean>;
  /** Deshacer que falló desde el panel (activityId → motivo): la tarjeta lo muestra. */
  undoErrors?: Record<string, string>;
  /** De esos, los que fallan para siempre (la propuesta cambió después o ya no existe): no se vuelven a ofrecer. */
  undoBlocked?: Record<string, boolean>;
  /** Último fallo de «Deshacer todo el turno», junto al botón (se borra al deshacer algo del turno). */
  undoTurnError?: string;
  /** Tarjetas «Propuesta creada» de las `create_proposal` aplicadas del turno. */
  createdProposals?: { callId: string; card: CreatedProposalCardView }[];
  /** Tarjetas propias de herramientas (entregables: PDF y enlace; documento escaneado), en orden de llamada. */
  toolCards?: { callId: string; card: AssistantToolCard }[];
  /** Tarjetas de cambio (ChangeCard de F5a) de las respuestas de herramientas del turno, en orden de llamada. */
  changeCards?: { callId: string; input: ChangeCardInput }[];
  /** Propuesta abierta al pedirlo: un «sí» con otra abierta no confirma lo de esta. */
  openProposalId?: string;
  /** Propuestas que la propia sesión abrió en este turno (la creada, la copia): no cuentan como «el usuario abrió otra». */
  sessionOpened?: string[];
  /** Cuándo empezó el turno (ms). */
  startedAt?: number;
  /** Registro del turno para la exportación (`chatExport.ts`): rondas, razonamiento, herramientas con argumentos y resultado. */
  log?: TurnLogEntry[];
}
export type SessionMessage = SessionUserMessage | SessionAssistantMessage;

/** Estado de la sesión al terminar una grabación (ver `voiceCapture`). */
export interface VoiceCapture {
  generation: number;
  stops: number;
}

/** Mensaje escrito mientras el asistente trabaja: se entrega al terminar el paso en curso. */
export interface QueuedMessage {
  text: string;
  files: readonly ChatFile[];
}

export interface AssistantSessionState {
  owner: string;
  messages: readonly SessionMessage[];
  busy: boolean;
  /** Texto del compositor (sobrevive a remontar el panel). */
  draft: string;
  files: readonly ChatFile[];
  loadingFiles: number;
  /** Error del compositor (adjuntos). */
  composerError: string;
  panelOpen: boolean;
  expanded: boolean;
  /** Mensaje en cola mientras trabaja (`null` si no hay). */
  queued: QueuedMessage | null;
  /** Algo terminó con el panel cerrado (respuesta o cambios sin ver): la insignia del botón. */
  unseen: boolean;
  /** Ancho elegido de la columna acoplada (sin él, el de fábrica). */
  panelWidth?: number;
  /** Una entrada («Autocompletar con factura») pidió abrir el selector de archivos al abrir el panel. */
  filePickerRequested: boolean;
  /** Se está transcribiendo una nota de voz. */
  transcribing: boolean;
  /** El borrador viene (al menos en parte) de una nota de voz transcrita: el mensaje enviado lo recuerda. */
  voiceDraft: boolean;
}

export interface AssistantSessionDeps {
  /** Cliente del modelo a partir del acceso resuelto (por defecto `createAiClient`: proxy de la organización o clave local). */
  createClient?(access: AiAccess): LlmClient | Promise<LlmClient>;
  /** Espacio de trabajo y sesión (por defecto `assistantOwner`). */
  owner?(): string;
  newTurnId?(): string;
  limits?: Partial<LoopLimits>;
  sleep?(ms: number): Promise<void>;
  /** Copia reducida de una imagen para el modelo (por defecto `reduceImageForModel`; sin lienzo no hay copia). */
  reduceImage?: ImageReducer;
}

export interface AssistantSession {
  getState(): AssistantSessionState;
  subscribe(listener: () => void): () => void;
  /**
   * Envía `text` (o el borrador) como un turno nuevo y resuelve cuando se cierra (también los encolados detrás). Con un
   * turno en curso no espera: lo deja en cola y se entrega al terminar el paso en curso.
   */
  send(text?: string): Promise<void>;
  /** «Continuar» tras un límite: un turno propio que no reenvía el mensaje anterior. */
  continueTurn(): Promise<void>;
  /** Stop: cierra el turno en curso sin dejar llamadas a medias y sin reenviar nada; lo encolado vuelve al compositor. */
  cancel(): void;
  /** Saca el mensaje de la cola y lo devuelve al compositor (sin detener el turno). */
  unqueue(): void;
  /** Nueva conversación. */
  reset(): void;
  /** Descarta la sesión si cambió el espacio de trabajo o la sesión de la cuenta. */
  syncOwner(): void;
  /** Si el asistente se apagó en Ajustes, detiene el turno en curso (sin escrituras ni navegación posteriores). */
  syncEnabled(): void;
  setDraft(text: string): void;
  setPanelOpen(open: boolean): void;
  setExpanded(expanded: boolean): void;
  setPanelWidth(width: number | undefined): void;
  /** Pide abrir el selector de archivos cuando el panel esté listo (lo consume el panel). */
  requestFilePicker(): void;
  consumeFilePickerRequest(): void;
  addFiles(list: ReadonlyArray<Pick<File, 'name' | 'arrayBuffer'>>): Promise<void>;
  /**
   * Nota de voz: la transcribe con el modelo de Ajustes → IA y deja el texto en el compositor (o lo envía, con «enviar al
   * transcribir»). Un fallo queda como aviso del compositor. Resuelve con el texto, o `null` si no hubo transcripción.
   */
  sendVoiceNote(audio: { mimeType: string; bytes: Uint8Array; seconds: number }, options?: { capture?: VoiceCapture }): Promise<string | null>;
  /**
   * Lo que el panel anota al terminar una grabación y devuelve con su audio: la conversación (una «Nueva conversación» o un
   * cambio de espacio descartan la nota) y los Detener (uno posterior impide el envío automático y deja el texto para revisar).
   */
  voiceCapture(): VoiceCapture;
  removeFile(id: string): void;
  confirmPending(actionId: string): { success: boolean; error?: string };
  rejectPending(actionId: string): void;
  undoActivity(activityId: string): { success: boolean; error?: string };
  /** «Deshacer todo el turno»: revierte los cambios aún aplicados del turno (`turnUndoTargets`), del más reciente al primero. */
  undoTurn(turnId: string): { success: boolean; error?: string; undone: number };
  /** Historial del modelo (turnos cerrados). */
  history(): readonly LlmContent[];
  /** Conecta los puertos de F3a (navegación y lectura de facturas) a esta sesión. */
  connectPorts(): void;
  /** Cambia dependencias (fixtures de QA con un modelo falso). */
  configure(deps: Partial<AssistantSessionDeps>): void;
}

/** Turnos cerrados que se conservan para el modelo (los más antiguos salen enteros: nunca se parte un par llamada/respuesta). */
export const MAX_HISTORY_TURNS = 12;
/** Bytes de adjuntos que viajan en línea con el mensaje (las imágenes, ya reducidas); por encima, solo la referencia (el modelo lo lee con read_chat_file o extract_invoice). */
export const INLINE_ATTACHMENT_BUDGET = 6 * 1024 * 1024;
export const DISABLED_NOTICE = 'Detenido: el asistente se desactivó en Ajustes.';
/** Claude no recibe audio: sin Gemini no hay con qué transcribir, y la nota nunca se le envía. */
export const VOICE_NEEDS_GEMINI_MESSAGE = 'Las notas de voz requieren Google Gemini para transcribir audio. Configura una clave de Gemini en Ajustes → IA o escribe tu mensaje.';
/** Por qué no se puede transcribir: con otro proveedor activo, que falte la clave de Gemini necesita su explicación. */
export const voiceUnavailableMessage = (access: { reason: AiUnavailableReason; message: string }, activeProvider: AiProvider): string =>
  (access.reason === 'missing' && activeProvider !== 'gemini' ? VOICE_NEEDS_GEMINI_MESSAGE : access.message);
export const CONTINUE_PROMPT = 'Continúa con lo que faltaba del turno anterior.';

/**
 * Razonamiento por familia de modelo: resúmenes de pensamiento solo en Gemini 3 y 4 (los que aceptan `thinkingConfig` con
 * nivel, como `geminiGenerationConfig`); el nivel es el de fábrica de cada modelo (Hydrogen razona alto, Flash medio). Claude
 * razona a nivel medio: el suyo de fábrica puede ser alto, que en un turno con varias herramientas agota el plazo.
 */
export const thinkingFor = (model: string): Pick<LlmRequest, 'includeThoughts' | 'thinkingLevel'> => {
  if (isAnthropicModelId(model)) return { includeThoughts: true, thinkingLevel: 'medium' };
  return /^gemini-[34][.-]/.test(model) ? { includeThoughts: true } : {};
};

const store = () => useSimulationStore.getState();
let turnCounter = 0;
const defaultTurnId = () => `turn-${Date.now().toString(36)}-${(turnCounter++).toString(36)}`;
let messageCounter = 0;
const messageId = () => `m-${Date.now().toString(36)}-${(messageCounter++).toString(36)}`;

/** Lo que llena una propuesta recién creada (cliente, tarifa, consumo y equipos): lo que destaca el dock al abrirla. */
const CREATED_PROPOSAL_HIGHLIGHTS = [
  { path: 'client.name', label: 'Cliente' }, { path: 'rates.distributor', label: 'Distribuidora' }, { path: 'monthlyConsumption[0]', label: 'Consumo' },
  { path: 'specs.panels[0].count', label: 'Paneles' }, { path: 'specs.inverters[0].count', label: 'Inversores' },
] as const;

const toolKind = (name: string) => appAssistantToolDefinitions().find((d) => d.name === name)?.kind;

/** ¿La herramienta escribe? (todo lo declarado que no es de lectura). */
export const isWriteTool = (name: string): boolean => toolKind(name) !== 'read';

/** Nombre legible de una herramienta del conjunto (su título declarado). */
export function assistantToolLabel(name: string): string {
  return appAssistantToolDefinitions().find((d) => d.name === name)?.title ?? name.replace(/_/g, ' ');
}

/** Propuesta que el usuario tiene delante (ninguna en las vistas generales). */
const openProposalId = (): string | undefined => assistantProjectId(store().activeView, store().activeProjectId);

/** Lo que hizo un «sí» con lo pendiente: títulos de lo aplicado, de lo confirmado que sigue en la red (revocar) y de lo que espera su botón. */
interface ChatConfirmation { applied: string[]; running: string[]; held: string[]; failed: { title: string; error: string }[] }
const ALREADY_RESOLVED = 'Este cambio ya se resolvió.';
const NO_CONFIRMATION: ChatConfirmation = { applied: [], running: [], held: [], failed: [] };
const FAILED_NOTE = 'El usuario quiso confirmar esto y NO se aplicó, por el motivo de error. Díselo; si caducó, vuelve a prepararlo.';
const RUNNING_NOTE = 'El usuario acaba de confirmar esto y la app lo está haciendo: aún no hay resultado y puede fallar. No lo prepares otra vez; compruébalo con get_proposal_deliverables (include: ["link"]) antes de darlo por hecho.';
const BUTTON_CONFIRMED_NOTE = 'confirmedByButton: el usuario los confirmó con el botón de su tarjeta y la app ya los aplicó; ya no están pendientes, no los repitas.';
const BUTTON_REJECTED_NOTE = 'rejectedByButton: el usuario los rechazó con el botón de su tarjeta; no se aplicaron y ya no están pendientes.';
const HELD_NOTE = 'La app NO aplicó estos cambios pendientes con este mensaje: no está claro a cuál se refiere (hay varios, se abrió otra propuesta o pidió otra cosa). Siguen esperando: no los prepares otra vez ni los des por hechos; nómbralos y pide que pulse el botón de la tarjeta que corresponda.';

/** Contexto vivo de la app: el mismo objeto que la última parte del mensaje del usuario (`assistantTurnContext`). */
export function liveAppContext(): Record<string, unknown> {
  const s = store();
  return (JSON.parse(assistantTurnContext(assistantProjectId(s.activeView, s.activeProjectId), s.activeView)) as { appContext: Record<string, unknown> }).appContext;
}

const declarationsOf = (tools: ReturnType<typeof listAssistantToolset>): LlmToolDeclaration[] =>
  tools.map((tool) => ({ name: tool.name, description: tool.description, parameters: tool.inputSchema }));

function joinText(a: string, b: string) {
  if (!a) return b;
  if (!b) return a;
  return `${a}\n\n${b}`;
}

/** Resumen local del turno, en español (cierre sin texto final del modelo, límite o Stop). */
export function localTurnSummaryText(turn: TurnState, outcome: LoopOutcome, toolCount: number, error?: LoopError): string {
  const summary = turn.summary ?? turnSummary(turn);
  const applied = turn.toolOrder.map((id) => turn.tools[id]).filter((call) => call.status === 'applied');
  const done = applied.length ? `Hecho: ${[...new Set(applied.map((call) => assistantToolLabel(call.name).toLowerCase()))].join(', ')}.` : 'No se aplicó ningún cambio.';
  const pending = summary.pendingConfirmations.length ? ` ${summary.pendingConfirmations.length === 1 ? 'Un cambio espera' : `${summary.pendingConfirmations.length} cambios esperan`} tu confirmación.` : '';
  switch (outcome) {
    case 'cancelled': return `Detenido. ${done}${pending}`;
    case 'yielded': return `Pausé aquí para leer tu mensaje. ${done}${pending}`;
    case 'step_limit': return `Llegué al límite de ${toolCount} pasos de este turno. ${done}${pending} Puedo continuar si me lo pides.`;
    case 'time_limit': return `Se agotó el tiempo de este turno. ${done}${pending} Puedo continuar si me lo pides.`;
    case 'failed': return `No pude terminar${error ? `: ${error.message.replace(/[.\s]+$/, '')}` : ''}. ${done}${pending}`;
    default: return `${done}${pending}`;
  }
}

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
  const findAssistant = (id: string) => state.messages.find((m): m is SessionAssistantMessage => m.id === id && m.role === 'assistant');

  const clearAll = () => {
    controller?.abort('reset');
    generation++;
    activeTurn = undefined;
    forgetChatFiles([...sessionFiles]);
    sessionFiles.clear();
    turnFiles = [];
    history = [];
    byButton = { confirmed: [], rejected: [], failed: [] };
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
  const syncEnabled = () => {
    if (!assistantEnabled() && state.busy) controller?.abort('disabled');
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
  let byButton: { confirmed: string[]; rejected: string[]; failed: { title: string; error: string }[] } = { confirmed: [], rejected: [], failed: [] };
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
    const confirmedByUser = confirmation.applied;
    const confirmedTitles = [...confirmedByUser, ...confirmation.running];
    const owner = state.owner;
    const myGeneration = generation;
    const turnId = (deps.newTurnId ?? defaultTurnId)();
    const userMessage: SessionUserMessage = {
      id: messageId(), role: 'user', text, files: files.map((f) => f.name), at: new Date().toISOString(),
      ...(voice ? { voice: true } : {}), ...(confirmedTitles.length ? { confirmed: confirmedTitles } : {}),
    };
    const previousReply = state.messages.filter((m): m is SessionAssistantMessage => m.role === 'assistant').at(-1)?.turn.text ?? '';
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
    turnFiles = files;
    set({ messages: [...state.messages, userMessage, assistant], busy: true, ...(fromQueue ? {} : { draft: '', files: [], composerError: '', voiceDraft: false }) });
    // Lo que el turno aplicó o dejó incompleto, para el resumen (`missing`) y para decidir si se ofrece reintentar.
    const incomplete = new Map<string, string[]>();
    const knownBefore = new Map<string, Set<string>>();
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
      const systemInstruction = buildSystemInstruction('app-assistant', { tools });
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
      byButton = { confirmed: [], rejected: [], failed: [] };
      const failedConfirmations = [...confirmation.failed, ...button.failed];
      const buttonNote = [button.confirmed.length ? BUTTON_CONFIRMED_NOTE : '', button.rejected.length ? BUTTON_REJECTED_NOTE : ''].filter(Boolean).join(' ');
      const user: LlmContent = {
        role: 'user',
        parts: [
          { type: 'text', text: text.slice(0, 12000) },
          ...fileParts,
          // Contexto de la app: última parte del mensaje del usuario (después viaja dentro de cada resultado).
          { type: 'text', text: JSON.stringify({ appContext: { ...liveAppContext(), ...earlierFiles, ...(confirmedByUser.length ? { confirmedByUser, note: 'El usuario acaba de confirmar esos cambios pendientes con este mensaje y la app ya los aplicó: no los repitas.' } : {}), ...(confirmation.running.length ? { confirmedInProgress: confirmation.running, confirmedInProgressNote: RUNNING_NOTE } : {}), ...(confirmation.held.length ? { notConfirmed: confirmation.held, notConfirmedNote: HELD_NOTE } : {}), ...(failedConfirmations.length ? { confirmationFailed: failedConfirmations, confirmationFailedNote: FAILED_NOTE } : {}), ...(button.confirmed.length ? { confirmedByButton: button.confirmed } : {}), ...(button.rejected.length ? { rejectedByButton: button.rejected } : {}), ...(buttonNote ? { buttonNote } : {}) } }) },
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
          // Apagado en Ajustes a mitad de turno: nada se ejecuta y el turno se cierra (no depende solo de la suscripción).
          if (!assistantEnabled()) {
            abort.abort('disabled');
            const off: AssistantToolResponse = {
              status: 'error', tool: call.name, changes: [], results: { before: null, after: null }, warnings: [], proposal: null,
              error: { code: 'assistant_disabled', message: 'El asistente se desactivó en Ajustes: no se ejecutó.' },
            };
            reduce(toolResponseEvents(call.callId, off, { args: call.args }));
            logDone(off);
            return off as unknown as Record<string, unknown>;
          }
          let response: AssistantToolResponse;
          try {
            response = await executeAssistantToolset({ name: call.name, args: call.args }, { source: 'app-assistant', owner, signal, turnId, callId: call.callId, userText: text, previousReply });
          } catch (error) {
            // El bucle devuelve el error al modelo; aquí queda en el estado del turno y en el registro.
            const message = error instanceof Error ? error.message : 'La herramienta falló.';
            const thrown: AssistantToolResponse = { status: 'error', tool: call.name, changes: [], results: { before: null, after: null }, warnings: [], proposal: null, error: { code: 'tool_failed', message } };
            reduce(toolResponseEvents(call.callId, thrown, { args: call.args }));
            logDone(thrown);
            throw error;
          }
          // create_proposal aplicada: la sesión abre el simulador en la propuesta nueva y el resultado lo dice.
          const data = response.data as { openSimulator?: boolean; next?: string } | undefined;
          if (call.name === 'create_proposal' && response.status === 'applied' && response.proposalId && data?.openSimulator && !signal.aborted && !stale() && assistantEnabled()) {
            openProposalView({ proposalId: response.proposalId, view: 'simulator' });
            const createdId = response.proposalId;
            update((m) => ({ ...m, sessionOpened: [...(m.sessionOpened ?? []), createdId] }));
            // La creación no pasa por un lote por ruta: el dock destaca aquí las secciones que llenó (F5a; las rutas sin ancla
            // no destacan nada).
            dockHighlightStore.publish(response.proposalId, response.changes.length ? response.changes.map((c) => ({ path: c.path, label: c.label })) : CREATED_PROPOSAL_HIGHLIGHTS);
            const { next: _next, ...rest } = data;
            response = {
              ...response,
              data: { ...rest, opened: 'simulator', note: 'La app ya la abrió en el simulador: el usuario la está viendo.' },
              ...(response.proposal ? { proposal: { ...response.proposal, open: true } } : {}),
            };
          }
          // duplicate_proposal aplicada: la copia queda abierta y es la propuesta activa. Solo cambia lo que recibe el modelo
          // (que pase a hablar de la copia); las tarjetas y el estado del turno siguen con la respuesta de la herramienta.
          let opened: Partial<AssistantToolResponse> | undefined;
          const copyId = call.name === 'duplicate_proposal' && response.status === 'applied' ? (response.data as { proposalId?: string } | undefined)?.proposalId : undefined;
          const copy = copyId ? store().projects.find((p) => p.id === copyId) : undefined;
          if (copy && !signal.aborted && !stale() && assistantEnabled()) {
            openProposalView({ proposalId: copy.id, view: 'simulator' });
            // La copia la abrió la sesión: un «sí» posterior a lo pendiente sobre la original sigue valiendo.
            update((m) => ({ ...m, sessionOpened: [...(m.sessionOpened ?? []), copy.id] }));
            opened = {
              proposalId: copy.id,
              data: { ...(response.data as object), sourceProposalId: response.proposalId, opened: 'simulator', note: 'La app ya abrió la copia en el simulador: es la propuesta activa y el usuario la está viendo. No hace falta abrirla.' },
              proposal: proposalStateSummary(copy, { open: true, mode: energyCalculationMode(effectiveFeatureSettings(store())) }),
            };
          }
          const { before, after } = response.results ?? { before: null, after: null };
          // Una vista previa (size_system, previewOnly) no deja nada pendiente: su «después» no es el estado de la propuesta.
          const hypothetical = (response.data as { applied?: boolean } | undefined)?.applied === false;
          if (response.proposalId && after && !hypothetical) {
            // Lo que ya faltaba antes del turno no es de este turno: se marca solo lo que el turno deja pendiente.
            if (!knownBefore.has(response.proposalId)) knownBefore.set(response.proposalId, new Set(before && !before.complete ? before.reasons.map((r) => r.message) : []));
            const already = knownBefore.get(response.proposalId)!;
            incomplete.set(response.proposalId, after.complete ? [] : after.reasons.map((r) => r.message).filter((m) => !already.has(m)));
          }
          const project = response.proposalId ? store().projects.find((p) => p.id === response.proposalId) : undefined;
          const knownAssumptions = assistant.turn.assumptions.length;
          reduce(toolResponseEvents(call.callId, response, { ...(project ? { project } : {}), args: call.args }));
          logDone({ ...response, ...opened });
          // La tarjeta de cambio (F5a) con los datos reales de la respuesta: diff, resultados antes/después, avisos y los
          // supuestos que esta llamada declaró. Una consulta no tiene tarjeta; un error solo si la herramienta escribe.
          const title = typeof call.args.title === 'string' && call.args.title.trim() ? call.args.title.trim() : assistantToolLabel(call.name);
          // Alternativa de catálogo: la tarjeta dice a la vista qué se pidió y que no está (lo demás, como cualquier cambio).
          const alternative = (response.data as { catalogAlternative?: CatalogAlternative } | undefined)?.catalogAlternative;
          // Lo que siempre se confirma sin diff de propuesta (publicar el enlace, guardar un escaneo) dice qué se va a hacer.
          const confirmNotice = (response.data as { confirmNotice?: string } | undefined)?.confirmNotice;
          const notice = alternative ? catalogAlternativeNotice(alternative) : response.status === 'pending_confirmation' ? confirmNotice : undefined;
          const card = response.duplicate ? null : changeCardInputFromResponse(response, {
            title: alternative ? 'Alternativa del catálogo' : title, ...(notice ? { notice } : {}),
            assumptions: assistant.turn.assumptions.slice(knownAssumptions),
          });
          if (card && (card.status !== 'error' || isWriteTool(call.name)))
            update((m) => ({ ...m, changeCards: [...(m.changeCards ?? []), { callId: call.callId, input: card }] }));
          // Entregables (PDF fusionado y enlace real) y documento escaneado: su tarjeta propia. Los bytes del PDF no van aquí.
          const toolCard = response.duplicate ? null : toolCardFromResponse(response);
          if (toolCard) update((m) => ({ ...m, toolCards: [...(m.toolCards ?? []), { callId: call.callId, card: toolCard }] }));
          // La creación no tiene diff por ruta: su tarjeta es «Propuesta creada» (equipos y cifras del motor si está completa).
          const created = response.duplicate ? null : createdProposalCard(response);
          if (created) update((m) => ({ ...m, createdProposals: [...(m.createdProposals ?? []), { callId: call.callId, card: created }] }));
          // Un cambio posterior del mismo turno sobre una propuesta creada (quitar baterías, inyección cero…) pone su tarjeta al
          // día: nunca muestra la configuración inicial contraria a la que quedó guardada.
          else if (response.status === 'applied' && response.proposalId)
            update((m) => (m.createdProposals?.some((c) => c.card.proposalId === response.proposalId)
              ? { ...m, createdProposals: m.createdProposals.map((c) => ({ ...c, card: refreshCreatedProposalCard(c.card, response) })) }
              : m));
          // Las tarjetas son de la interfaz (ya salieron de `response`): el modelo recibe la forma común sin ellas ni las rutas de contabilidad.
          return responseForModel({ ...response, ...opened });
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
      }
      // Sin texto final (a veces Gemini, o un turno cortado), la última nota es la respuesta.
      if (!assistant.turn.text.trim() && assistant.progressText) reduce({ type: 'text_delta', text: assistant.progressText });
      const missing = [...new Set([...incomplete.values()].flat())];
      if (result.outcome === 'failed') reduce({ type: 'recoverable_error', code: result.error?.code ?? 'failed', message: result.error?.message ?? 'No se pudo completar.', recoverable: false });
      else reduce({ type: 'turn_finished', summary: { missing } });
      const appliedSomething = Object.values(assistant.turn.tools).some((call) => call.status === 'applied' || call.status === 'pending_confirmation');
      const notice = result.outcome === 'finished'
        ? (assistant.turn.text.trim() ? undefined : localTurnSummaryText(assistant.turn, 'finished', toolCount))
        : result.outcome === 'cancelled' && abort.signal.reason === 'disabled'
          ? localTurnSummaryText(assistant.turn, 'cancelled', toolCount).replace(/^Detenido\./, DISABLED_NOTICE)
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
      const disabled = abort.signal.reason === 'disabled';
      if (cancelled) reduce({ type: 'turn_finished', summary: {} });
      else reduce({ type: 'recoverable_error', code: loopError.code, message: loopError.message, recoverable: false });
      update((m) => ({ ...m, log: [...(m.log ?? []), { at: Date.now(), type: 'closed', outcome: cancelled ? 'cancelled' : 'failed', toolCalls: toolCount, ...(cancelled ? {} : { error: loopError }) }], liveText: '', progressText: undefined, thinking: undefined, outcome: cancelled ? 'cancelled' : 'failed', ...(cancelled ? { notice: disabled ? DISABLED_NOTICE : 'Detenido.' } : { error: loopError, retryText: text }) }));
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
    const last = [...state.messages].reverse().find((m): m is SessionAssistantMessage => m.role === 'assistant');
    const waiting = (last?.turn.pendingConfirmations ?? []).flatMap((pending) => {
      const action = last?.resolutions?.[pending.actionId] ? undefined : store().pendingAgentActions.find((a) => a.id === pending.actionId);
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
      (store().pendingAgentActions.find((a) => a.id === action.id)?.running ? result.running : result.applied).push(action.title);
    }
    return result;
  }

  /** Aplica una confirmación pendiente y lo deja en su mensaje (la tarjeta). La usan el botón y el «sí» escrito. */
  function confirmAction(actionId: string, onSettledError?: (error: string) => void): { success: boolean; error?: string } {
    const message = state.messages.find((m): m is SessionAssistantMessage => m.role === 'assistant' && m.turn.pendingConfirmations.some((p) => p.actionId === actionId));
    if (message?.resolutions?.[actionId]) return { success: false, error: ALREADY_RESOLVED };
    const result = store().confirmAgentAction(actionId);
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
      if (state.loadingFiles > 0) return;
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
        // Apagado en Ajustes mientras esperaba: no se envía; vuelve al compositor.
        if (!assistantEnabled()) { returnQueueToComposer(); set({ busy: false }); return; }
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
      const title = store().pendingAgentActions.find((a) => a.id === actionId)?.title;
      const mine = state.messages.some((m) => m.role === 'assistant' && m.turn.pendingConfirmations.some((p) => p.actionId === actionId));
      const told = byButton;
      const result = confirmAction(actionId, (error) => {
        // Falló después, en la red: deja de contarse como aplicado.
        if (!title || !told.confirmed.includes(title)) return;
        told.confirmed.splice(told.confirmed.indexOf(title), 1);
        told.failed.push({ title, error });
      });
      if (title && mine && result.error !== ALREADY_RESOLVED) {
        if (result.success) told.confirmed.push(title);
        else told.failed.push({ title, error: result.error || 'No se pudo aplicar.' });
      }
      return result;
    },
    rejectPending(actionId) {
      const title = store().pendingAgentActions.find((a) => a.id === actionId && a.status === 'pending')?.title;
      store().rejectAgentAction(actionId);
      const message = state.messages.find((m): m is SessionAssistantMessage => m.role === 'assistant' && m.turn.pendingConfirmations.some((p) => p.actionId === actionId));
      if (message && title && !message.resolutions?.[actionId]) byButton.rejected.push(title);
      if (message) patchMessage(message.id, (m) => ({ ...m, resolutions: { ...m.resolutions, [actionId]: 'rejected' } }));
    },
    undoActivity(activityId) {
      const result = undoAssistantActivity(activityId);
      const message = state.messages.find((m): m is SessionAssistantMessage => m.role === 'assistant' && (
        Object.values(m.turn.tools).some((call) => call.activityId === activityId) || !!m.changeCards?.some((c) => c.input.activityId === activityId
          // Un cambio confirmado desde la tarjeta: su actividad la dice la cola de confirmaciones.
          || (!!c.input.actionId && store().pendingAgentActions.find((a) => a.id === c.input.actionId)?.activityId === activityId))));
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
      const message = () => state.messages.find((m): m is SessionAssistantMessage => m.role === 'assistant' && m.id === turnId);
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
        async readChatFile({ file, question, signal }) {
          return readChatFileWithLlm({ ...await documentReader(), file, question, signal });
        },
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
