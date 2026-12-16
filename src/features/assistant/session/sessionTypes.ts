/** Estado y contrato de la sesión del asistente (`assistantSession.ts`): lo que leen la interfaz, la exportación y las pruebas. */
import type { AiAccess } from '../../ai/aiAccess';
import type { LlmClient, LlmContent } from '../../../services/llm/types';
import type { TurnState } from '../../agentTools/appAssistant/turnEvents';
import type { ChangeCardInput } from '../../assistantFeedback/changeCardModel';
import type { AssistantToolCard } from '../../assistantFeedback/toolCards';
import type { ChatFile } from '../chatFiles';
import type { TurnLogEntry } from '../chatExport';
import type { ImageReducer } from '../imageForModel';
import type { CreatedProposalCardView } from '../panelState';
import type { LoopError, LoopLimits, LoopOutcome } from './agentLoop';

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
export interface VoiceCapture { generation: number; stops: number; }

/** Mensaje escrito mientras el asistente trabaja: se entrega al terminar el paso en curso. */
export interface QueuedMessage { text: string; files: readonly ChatFile[]; }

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
