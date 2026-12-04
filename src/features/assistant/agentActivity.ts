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
export const FILE_TOOLS: ReadonlySet<string> = new Set(['scan_document', 'extract_invoice', 'attach_file_to_proposal']);
/** Herramientas de consulta (catálogo, ofertas, propuestas, clientes y tarifas). */
export const SEARCH_TOOLS: ReadonlySet<string> = new Set([
  'search_equipment', 'get_equipment', 'search_projects', 'get_project', 'search_clients', 'list_supplier_offers', 'get_price_history', 'audit_catalog', 'get_tariffs',
]);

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
    };
  });
}

/** Fase y pasos del turno en curso. */
export function turnActivity(message: ActivityMessage, options: Parameters<typeof turnStepsOf>[1]): TurnActivity {
  const steps = turnStepsOf(message, options);
  const active = [...steps].reverse().find((step) => step.state === 'running');
  if (active) return { phase: 'tool', steps, active };
  if (message.liveText.trim()) return { phase: 'writing', steps };
  return { phase: steps.length ? 'between' : 'thinking', steps };
}

/** Etiqueta de la fase sin herramienta en curso (nunca el contenido del razonamiento). */
export function phaseLabel(phase: Exclude<TurnPhase, 'tool'>): string {
  return phase === 'writing' ? 'Generando respuesta…' : phase === 'between' ? 'Trabajando…' : 'Pensando…';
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
