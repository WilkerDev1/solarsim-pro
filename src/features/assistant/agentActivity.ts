/**
 * Estado VISIBLE de un turno del asistente para las animaciones de estado (`components/AgentStates.tsx`). Puro: sin React,
 * sin store y sin reloj propio. Solo deriva hechos que la sesión ya registró (llamadas de herramienta con su estado, sus
 * argumentos, su hora de inicio y su duración del registro del turno, y el texto que está llegando). Nunca expone el
 * razonamiento interno del modelo (`thinking`) ni inventa pasos: un turno sin herramientas no tiene pasos.
 */
import type { SessionAssistantMessage } from './session/assistantSession';
import { recoveredToolCalls, type TurnToolCall } from '../agentTools/appAssistant/turnEvents';

/** Familia visual de una herramienta: leer archivos, buscar en los datos, o cualquier otra acción del producto. */
export type ToolFamily = 'files' | 'search' | 'tool';
export type StepState = 'running' | 'done' | 'error' | 'recovered' | 'pending' | 'interrupted';

/** Herramientas que leen un archivo adjunto en el chat (su `fileId` es un archivo real de la conversación). */
export const FILE_TOOLS: ReadonlySet<string> = new Set(['scan_document', 'extract_invoice', 'read_chat_file', 'attach_file_to_proposal']);
/** Herramientas de consulta (catálogo, ofertas, propuestas, clientes y tarifas). */
export const SEARCH_TOOLS: ReadonlySet<string> = new Set([
  'search_equipment', 'get_equipment', 'search_projects', 'get_project', 'search_clients', 'list_supplier_offers', 'get_price_history', 'audit_catalog', 'get_tariffs',
]);

/** Frases de una línea por herramienta: [en curso, terminada]. Nunca el nombre técnico de la herramienta. */
const STEP_PHRASES: Readonly<Record<string, readonly [string, string]>> = {
  scan_document: ['Leyendo PDF…', 'Documento leído'],
  extract_invoice: ['Leyendo factura…', 'Factura leída'],
  read_chat_file: ['Leyendo el archivo…', 'Archivo leído'],
  attach_file_to_proposal: ['Anexando documento…', 'Documento anexado'],
  get_proposal_deliverables: ['Generando PDF…', 'Propuesta lista'],
  publish_proposal_link: ['Preparando el enlace…', 'Enlace preparado'],
  revoke_proposal_link: ['Preparando la revocación…', 'Revocación preparada'],
  move_proposal_to_trash: ['Preparando el envío a la papelera…', 'Envío a la papelera preparado'],
  apply_scan_draft: ['Preparando el guardado en el catálogo…', 'Guardado en el catálogo preparado'],
  search_equipment: ['Buscando equipos…', 'Equipos consultados'],
  get_equipment: ['Consultando el equipo…', 'Equipo consultado'],
  search_projects: ['Buscando propuestas…', 'Propuestas consultadas'],
  get_project: ['Abriendo la propuesta…', 'Propuesta consultada'],
  search_clients: ['Buscando clientes…', 'Clientes consultados'],
  list_supplier_offers: ['Consultando ofertas…', 'Ofertas consultadas'],
  get_price_history: ['Consultando precios…', 'Precios consultados'],
  get_tariffs: ['Consultando tarifas…', 'Tarifas consultadas'],
  get_proposal_state: ['Revisando la propuesta…', 'Propuesta revisada'],
  create_proposal: ['Creando la propuesta…', 'Propuesta creada'],
  duplicate_proposal: ['Duplicando la propuesta…', 'Propuesta duplicada'],
  size_system: ['Dimensionando el sistema…', 'Sistema dimensionado'],
  edit_proposal: ['Preparando el cambio…', 'Cambio preparado'],
  suggest_equipment_alternative: ['Buscando una alternativa…', 'Alternativa propuesta'],
  open_proposal: ['Abriendo la propuesta…', 'Propuesta abierta'],
  navigate_app_view: ['Abriendo la vista…', 'Vista abierta'],
  list_document_texts: ['Consultando los textos…', 'Textos consultados'],
  set_document_texts: ['Editando los textos…', 'Textos editados'],
  set_document_layout: ['Ajustando el diseño…', 'Diseño ajustado'],
  list_proposal_attachments: ['Consultando los anexos…', 'Anexos consultados'],
  link_proposal_to_client: ['Enlazando con el cliente…', 'Cliente enlazado'],
};

/** Frases de una llamada concreta (algunas dependen de sus argumentos reales). */
export function stepPhrases(call: Pick<TurnToolCall, 'name' | 'args'>): { running?: string; done?: string } {
  const args = call.args ?? {};
  if (call.name === 'scan_document') return { running: 'Leyendo PDF…', done: args.kind === 'price_list' ? 'Lista de precios leída' : args.kind === 'datasheet' ? 'Ficha técnica leída' : 'Documento leído' };
  if (call.name === 'get_proposal_deliverables' && Array.isArray(args.include) && !args.include.includes('pdf'))
    return { running: 'Consultando el enlace…', done: 'Enlace consultado' };
  const phrases = STEP_PHRASES[call.name];
  return phrases ? { running: phrases[0], done: phrases[1] } : {};
}

/** El texto de un paso en una línea, según su estado real. */
export function stepText(step: Pick<TurnStep, 'label' | 'state' | 'running' | 'done'>): string {
  switch (step.state) {
    case 'running': return step.running ?? `${step.label}…`;
    case 'done': case 'recovered': return step.done ?? step.label;
    case 'pending': return `${step.label}: espera tu confirmación`;
    case 'error': return `${step.label}: no se completó`;
    case 'interrupted': return `${step.label}: interrumpido`;
  }
}

export const toolFamily = (name: string): ToolFamily => (FILE_TOOLS.has(name) ? 'files' : SEARCH_TOOLS.has(name) ? 'search' : 'tool');

export interface TurnStep {
  callId: string;
  /** Nombre real de la herramienta (`edit_proposal`…). */
  name: string;
  /** Título legible de la herramienta. */
  label: string;
  family: ToolFamily;
  state: StepState;
  /** Cuándo empezó (ms), del registro del turno. */
  startedAt?: number;
  /** Cuánto tardó, si terminó. */
  ms?: number;
  /** Nombres reales de archivo (familia `files`) o términos reales de la consulta (familia `search`). */
  chips: string[];
  /** Frase en curso («Leyendo PDF…») y al terminar («Lista de precios leída»); sin ellas, el título de la herramienta. */
  running?: string;
  done?: string;
}

/**
 * Fase del turno en curso:
 * - `thinking`: el modelo responde y aún no pidió ninguna herramienta (ni hay texto llegando);
 * - `writing`: está llegando el texto de la respuesta;
 * - `tool`: una herramienta se está ejecutando (`active`);
 * - `between`: ya corrió alguna herramienta y el modelo prepara el paso siguiente.
 */
export type TurnPhase = 'thinking' | 'writing' | 'tool' | 'between';

export interface TurnActivity {
  phase: TurnPhase;
  steps: TurnStep[];
  active?: TurnStep;
}

type ActivityMessage = Pick<SessionAssistantMessage, 'turn' | 'liveText' | 'log'>;

const SEARCH_ARG_KEYS = ['query', 'q', 'search', 'text', 'brand', 'model', 'type', 'equipmentType', 'category', 'status', 'supplierName', 'name', 'clientName', 'distributor', 'tariffCode', 'province'];
const MAX_CHIPS = 3;
const MAX_CHIP_CHARS = 40;
const clip = (value: string) => (value.length > MAX_CHIP_CHARS ? `${value.slice(0, MAX_CHIP_CHARS - 1)}…` : value);

/** Chips reales de una llamada: el archivo que lee o los términos que consulta. Sin datos reales, ninguno. */
export function stepChips(call: Pick<TurnToolCall, 'name' | 'args'>, resolveFileName: (ref: string) => string | undefined, turnFiles: readonly string[] = []): string[] {
  const args = call.args ?? {};
  const family = toolFamily(call.name);
  if (family === 'files') {
    const ref = typeof args.fileId === 'string' ? args.fileId : undefined;
    const named = (ref && resolveFileName(ref)) || (typeof args.fileName === 'string' ? args.fileName : undefined);
    if (named) return [clip(named)];
    // Sin referencia resoluble: los archivos que el usuario envió en este turno (son los que la herramienta puede leer).
    return turnFiles.slice(0, MAX_CHIPS).map(clip);
  }
  if (family === 'search') {
    const terms = SEARCH_ARG_KEYS.map((key) => args[key]).filter((value): value is string => typeof value === 'string' && value.trim().length > 0).map((value) => clip(value.trim()));
    return [...new Set(terms)].slice(0, MAX_CHIPS);
  }
  return [];
}

const stepState = (call: TurnToolCall, recovered: ReadonlySet<string>): StepState => {
  if (call.status === 'running') return 'running';
  if (call.status === 'interrupted') return 'interrupted';
  if (call.status === 'pending_confirmation') return 'pending';
  if (call.status === 'error') return recovered.has(call.callId) ? 'recovered' : 'error';
  return 'done';
};

/** Pasos reales del turno (una llamada de herramienta cada uno), en orden, con tiempos del registro. */
export function turnStepsOf(message: ActivityMessage, options: { label: (name: string) => string; resolveFileName?: (ref: string) => string | undefined; turnFiles?: readonly string[] }): TurnStep[] {
  const recovered = new Set(recoveredToolCalls(message.turn));
  const timing = new Map<string, { at: number; ms?: number }>();
  for (const entry of message.log ?? []) if (entry.type === 'tool') timing.set(entry.callId, { at: entry.at, ...(entry.ms !== undefined ? { ms: entry.ms } : {}) });
  const resolve = options.resolveFileName ?? (() => undefined);
  return message.turn.toolOrder.map((callId) => {
    const call = message.turn.tools[callId];
    const time = timing.get(callId);
    return {
      callId,
      name: call.name,
      label: options.label(call.name),
      family: toolFamily(call.name),
      state: stepState(call, recovered),
      ...(time ? { startedAt: time.at, ...(time.ms !== undefined ? { ms: time.ms } : {}) } : {}),
      chips: stepChips(call, resolve, options.turnFiles),
      ...stepPhrases(call),
    };
  });
}

/**
 * Fase y pasos del turno en curso. El paso fallido de una escritura (`isWrite`) no se adelanta: el modelo suele corregirlo en la
 * ronda siguiente y, si no, sale en la traza y en la tarjeta al cerrar el turno.
 */
export function turnActivity(message: ActivityMessage, options: Parameters<typeof turnStepsOf>[1] & { isWrite?: (name: string) => boolean }): TurnActivity {
  const steps = turnStepsOf(message, options).filter((step) => !(step.state === 'error' && options.isWrite?.(step.name)));
  const active = [...steps].reverse().find((step) => step.state === 'running');
  if (active) return { phase: 'tool', steps, active };
  if (message.liveText.trim()) return { phase: 'writing', steps };
  return { phase: steps.length ? 'between' : 'thinking', steps };
}

/** Etiqueta de la fase sin herramienta en curso (nunca el contenido del razonamiento). */
export function phaseLabel(phase: Exclude<TurnPhase, 'tool'>): string {
  // Un solo estado de espera, haya o no pasos previos: «Pensando…».
  return phase === 'writing' ? 'Generando respuesta…' : 'Pensando…';
}

/** Duración legible: «0:07», «1:42». */
export function formatClock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

/** Duración corta de un paso terminado: «0.4 s», «12 s». */
export function formatStepDuration(ms: number): string {
  return ms < 10_000 ? `${(Math.max(0, ms) / 1000).toFixed(1)} s` : `${Math.round(ms / 1000)} s`;
}
