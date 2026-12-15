/** Textos del turno del asistente: nombres de herramientas, resumen local y motivos de corte. */
import { isAnthropicModelId } from '../../../services/llm/models';
import type { LlmRequest } from '../../../services/llm/types';
import { appAssistantToolDefinitions } from '../../agentTools/appAssistant/definitions';
import { turnSummary, type TurnState } from '../../agentTools/appAssistant/turnEvents';
import type { LoopError, LoopOutcome } from './agentLoop';

/** Por qué se cortó un turno que nadie paró con Stop, según el motivo del corte (`AbortSignal.reason`). */
export const STOP_NOTICES: Partial<Record<string, string>> = {
  disabled: 'Detenido: el asistente se desactivó en Ajustes.',
  held: 'Detenido: cambia tu contraseña temporal para seguir.',
};

/**
 * Razonamiento por familia de modelo: resúmenes de pensamiento solo en Gemini 3 y 4 (los que aceptan `thinkingConfig` con
 * nivel, como `geminiGenerationConfig`); el nivel es el de fábrica de cada modelo (Hydrogen razona alto, Flash medio). Claude
 * razona a nivel medio: el suyo de fábrica puede ser alto, que en un turno con varias herramientas agota el plazo.
 */
export const thinkingFor = (model: string): Pick<LlmRequest, 'includeThoughts' | 'thinkingLevel'> => {
  if (isAnthropicModelId(model)) return { includeThoughts: true, thinkingLevel: 'medium' };
  return /^gemini-[34][.-]/.test(model) ? { includeThoughts: true } : {};
};

const definition = (name: string) => appAssistantToolDefinitions().find((d) => d.name === name);

/** ¿La herramienta escribe? (todo lo declarado que no es de lectura). */
export const isWriteTool = (name: string): boolean => definition(name)?.kind !== 'read';

/** Nombre legible de una herramienta del conjunto (su título declarado). */
export function assistantToolLabel(name: string): string {
  return definition(name)?.title ?? name.replace(/_/g, ' ');
}

export const joinText = (a: string, b: string): string => [a, b].filter(Boolean).join('\n\n');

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
