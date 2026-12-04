/**
 * Registro y exportación de una conversación con el asistente (para depurar casos concretos y afinar las instrucciones).
 * Puro: sin React, sin store y sin reloj propio. La sesión anota en cada turno lo que pasó (`TurnLogEntry`: rondas del
 * modelo, razonamiento, texto, cada herramienta con sus argumentos, su resultado y su duración, reintentos, modelo de
 * respaldo y cierre) y `buildChatExport` lo escribe en un Markdown con una sección por petición del usuario.
 *
 * Nunca entra la clave de la API ni el contenido de los adjuntos (solo sus nombres); un resultado enorme se recorta.
 */
import type { LoopOutcome } from './session/agentLoop';
import type { SessionMessage } from './session/assistantSession';
import { recoveredToolCalls } from '../agentTools/appAssistant/turnEvents';

export type TurnLogEntry =
  /** Empieza una petición al modelo (también un reintento de la misma ronda). */
  | { at: number; type: 'round'; round: number; model: string }
  /** Resumen de razonamiento del modelo en la ronda en curso. */
  | { at: number; type: 'thought'; text: string }
  /** Texto visible que el modelo dio en una ronda aceptada. */
  | { at: number; type: 'text'; text: string }
  /** Una herramienta: `status` es `running` hasta que termina; `response` es lo que recibió el modelo (sin tarjetas). */
  | { at: number; type: 'tool'; callId: string; name: string; args: unknown; status: string; ms?: number; error?: { code: string; message: string }; response?: unknown }
  | { at: number; type: 'retry'; round: number; reason: string }
  | { at: number; type: 'fallback'; from: string; to: string; reason: string }
  /** Cierre del turno. */
  | { at: number; type: 'closed'; outcome: LoopOutcome; toolCalls: number; error?: { code: string; message: string }; truncated?: boolean; notice?: string };

/** Tope de caracteres del JSON de unos argumentos o de un resultado en el registro. */
export const LOG_VALUE_MAX_CHARS = 40_000;

/** Copia apta para el registro: sin tarjetas de interfaz ni datos en línea, y recortada si es enorme. */
export function logValue(value: unknown, maxChars = LOG_VALUE_MAX_CHARS): unknown {
  let json: string;
  try {
    json = JSON.stringify(value, (key, inner) => (key === 'cards' || key === 'inlineData' ? undefined : inner)) ?? 'null';
  } catch {
    return { unserializable: true };
  }
  if (json.length <= maxChars) return JSON.parse(json);
  return { truncated: true, chars: json.length, preview: json.slice(0, maxChars) };
}

/** Añade un fragmento de razonamiento: los seguidos de una misma ronda se juntan en una sola entrada. */
export function appendThought(log: readonly TurnLogEntry[], at: number, text: string): TurnLogEntry[] {
  const last = log.at(-1);
  if (last?.type === 'thought') return [...log.slice(0, -1), { ...last, text: last.text + text }];
  return [...log, { at, type: 'thought', text }];
}

/** Cierra la entrada `running` de una herramienta con su resultado. */
export function finishToolEntry(log: readonly TurnLogEntry[], callId: string, patch: { at: number; status: string; error?: { code: string; message: string }; response?: unknown }): TurnLogEntry[] {
  return log.map((entry) => (entry.type === 'tool' && entry.callId === callId && entry.status === 'running'
    ? { ...entry, status: patch.status, ms: Math.max(0, patch.at - entry.at), ...(patch.error ? { error: patch.error } : {}), ...(patch.response !== undefined ? { response: logValue(patch.response) } : {}) }
    : entry));
}

export interface ChatExportMeta {
  exportedAt: string;
  appVersion: string;
  /** Modelo configurado en Ajustes (cada turno dice además con cuál terminó). */
  model: string;
  transcriptionModel?: string;
  /** Perfil de permisos del asistente (`agentPolicy.appAssistantProfile`). */
  permissionProfile?: string;
  /** Vista y propuesta abiertas al exportar. */
  view?: string;
  proposal?: string;
  /** Instrucción de sistema vigente (la misma que recibe el modelo en cada turno). */
  systemInstruction?: string;
  tools?: readonly { name: string; kind: string; title?: string }[];
}

const OUTCOME_LABELS: Readonly<Record<LoopOutcome, string>> = {
  finished: 'terminado', cancelled: 'detenido por el usuario', step_limit: 'límite de pasos', time_limit: 'límite de tiempo', failed: 'falló', yielded: 'pausado por un mensaje nuevo',
};
const time = (at: number | string | undefined) => (at === undefined ? '—' : new Date(at).toISOString());
const seconds = (ms: number) => `${(ms / 1000).toLocaleString('en-US', { maximumFractionDigits: 1 })} s`;
/** Bloque de código que no se rompe aunque el contenido traiga ```. */
function fenced(text: string, language = ''): string {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map((m) => m[0].length));
  const fence = '`'.repeat(longest + 1);
  return `${fence}${language}\n${text}\n${fence}`;
}
const json = (value: unknown) => fenced(JSON.stringify(value, null, 2) ?? 'null', 'json');
const quote = (text: string) => text.split('\n').map((line) => `> ${line}`).join('\n');

function turnSection(message: Extract<SessionMessage, { role: 'assistant' }>): string[] {
  const out: string[] = [];
  const log = message.log ?? [];
  const closed = log.find((entry): entry is Extract<TurnLogEntry, { type: 'closed' }> => entry.type === 'closed');
  const models = [...new Set(log.flatMap((entry) => (entry.type === 'round' ? [entry.model] : [])))];
  const started = log[0]?.at ?? message.startedAt;
  const ended = closed?.at ?? log.at(-1)?.at;
  out.push(`### Asistente — turno \`${message.turn.turnId}\``, '');
  out.push(`- Resultado: **${message.outcome ? OUTCOME_LABELS[message.outcome] : 'en curso'}**${message.error ? ` — \`${message.error.code}\`: ${message.error.message}` : ''}`);
  out.push(`- Modelo: ${models.length ? models.map((m) => `\`${m}\``).join(' → ') : '—'}`);
  out.push(`- Inicio: ${time(started)}${started !== undefined && ended !== undefined ? ` · duración ${seconds(ended - started)}` : ''}`);
  out.push(`- Herramientas: ${message.turn.toolOrder.length}`, '');

  out.push('#### Cadena de decisiones', '');
  if (!log.length) out.push('_Sin registro (el turno no llegó al modelo)._', '');
  let step = 0;
  for (const entry of log) {
    step++;
    const head = `${step}. \`${time(entry.at).slice(11, 23)}\``;
    switch (entry.type) {
      case 'round': out.push(`${head} **Petición al modelo** — ronda ${entry.round}, \`${entry.model}\``, ''); break;
      case 'thought': out.push(`${head} **Razonamiento**`, '', quote(entry.text.trim()), ''); break;
      case 'text': out.push(`${head} **Texto del modelo**`, '', quote(entry.text.trim()), ''); break;
      case 'retry': out.push(`${head} **Reintento de la ronda ${entry.round}** — motivo: \`${entry.reason}\``, ''); break;
      case 'fallback': out.push(`${head} **Modelo de respaldo** — \`${entry.from}\` → \`${entry.to}\` (motivo: \`${entry.reason}\`)`, ''); break;
      case 'tool':
        out.push(`${head} **Herramienta \`${entry.name}\`** (\`${entry.callId}\`) → **${entry.status}**${entry.ms !== undefined ? ` en ${entry.ms} ms` : ''}${entry.error ? ` — \`${entry.error.code}\`: ${entry.error.message}` : ''}`, '');
        out.push('Argumentos:', '', json(entry.args), '');
        if (entry.response !== undefined) out.push('Resultado (lo que recibió el modelo):', '', json(entry.response), '');
        break;
      case 'closed':
        out.push(`${head} **Cierre** — ${OUTCOME_LABELS[entry.outcome]}, ${entry.toolCalls} ${entry.toolCalls === 1 ? 'herramienta' : 'herramientas'}${entry.truncated ? ', respuesta cortada por longitud' : ''}${entry.error ? ` — \`${entry.error.code}\`: ${entry.error.message}` : ''}`, '');
        if (entry.notice) out.push(quote(entry.notice), '');
        break;
    }
  }

  out.push('#### Respuesta final', '', message.turn.text.trim() ? message.turn.text.trim() : `_${message.notice || 'Sin texto final del modelo.'}_`, '');

  const recovered = new Set(recoveredToolCalls(message.turn));
  const calls = message.turn.toolOrder.map((id) => message.turn.tools[id]);
  const failures = calls.filter((call) => call.status === 'error' || call.status === 'interrupted');
  out.push('#### Errores', '');
  if (!failures.length && !message.error) out.push('_Ninguno._', '');
  else {
    if (message.error) out.push(`- Turno: \`${message.error.code}\` — ${message.error.message}`);
    for (const call of failures)
      out.push(`- \`${call.name}\` (\`${call.callId}\`): ${call.status === 'interrupted' ? 'interrumpida' : `\`${call.error?.code ?? 'error'}\` — ${call.error?.message ?? 'sin mensaje'}`}${recovered.has(call.callId) ? ' — **recuperado**: un reintento posterior sí se completó' : ''}`);
    out.push('');
  }
  const summary = message.turn.summary;
  if (summary && (summary.changes.length || summary.assumptions.length || summary.pendingConfirmations.length || summary.missing.length)) {
    out.push('#### Resumen del turno', '');
    if (summary.changes.length) out.push(`- Cambios aplicados: ${summary.changes.length} (${[...new Set(summary.changes.map((c) => c.path))].slice(0, 30).map((p) => `\`${p}\``).join(', ')})`);
    if (summary.assumptions.length) out.push(`- Supuestos: ${summary.assumptions.map((a) => `${a.label} = ${JSON.stringify(a.value)} (${a.source})`).join('; ')}`);
    if (summary.pendingConfirmations.length) out.push(`- Esperan confirmación: ${summary.pendingConfirmations.map((p) => `${p.title}${message.resolutions?.[p.actionId] ? ` → ${message.resolutions[p.actionId]}` : ''}`).join('; ')}`);
    if (summary.missing.length) out.push(`- Falta: ${summary.missing.join(' ')}`);
    out.push('');
  }
  const undone = Object.keys(message.undone ?? {});
  if (undone.length) out.push(`- Deshecho desde el panel: ${undone.map((id) => `\`${id}\``).join(', ')}`, '');
  return out;
}

/** El Markdown de la conversación: cabecera, una sección por petición del usuario y, al final, instrucciones y herramientas. */
export function buildChatExport(messages: readonly SessionMessage[], meta: ChatExportMeta): string {
  const out: string[] = ['# Conversación con el asistente de SolarSim', ''];
  const requests = messages.filter((m) => m.role === 'user').length;
  out.push(`- Exportado: ${meta.exportedAt}`, `- Versión de la app: ${meta.appVersion}`, `- Modelo configurado: \`${meta.model}\``);
  if (meta.transcriptionModel) out.push(`- Modelo de transcripción: \`${meta.transcriptionModel}\``);
  if (meta.permissionProfile) out.push(`- Perfil de permisos: \`${meta.permissionProfile}\``);
  if (meta.view) out.push(`- Vista al exportar: \`${meta.view}\`${meta.proposal ? ` · propuesta ${meta.proposal}` : ''}`);
  out.push(`- Peticiones del usuario: ${requests}`, '');
  out.push('Cada «Petición» es un mensaje del usuario con el turno del asistente que lo atendió: la cadena de decisiones lista, en orden, cada petición al modelo, su razonamiento, cada herramienta con sus argumentos y su resultado, los reintentos y el cierre.', '');

  let request = 0;
  for (const message of messages) {
    if (message.role === 'user') {
      request++;
      out.push('---', '', `## Petición ${request}`, '', `### Usuario${message.at ? ` — ${time(message.at)}` : ''}${message.voice ? ' (nota de voz transcrita)' : ''}`, '', quote(message.text), '');
      if (message.files.length) out.push(`Adjuntos: ${message.files.map((name) => `\`${name}\``).join(', ')}`, '');
      if (message.confirmed?.length) out.push(`Confirmó con este mensaje: ${message.confirmed.join('; ')}`, '');
    } else out.push(...turnSection(message));
  }

  if (meta.tools?.length) out.push('---', '', '## Anexo: herramientas declaradas', '', ...meta.tools.map((tool) => `- \`${tool.name}\` (${tool.kind})${tool.title ? ` — ${tool.title}` : ''}`), '');
  if (meta.systemInstruction) out.push('---', '', '## Anexo: instrucción de sistema', '', fenced(meta.systemInstruction, 'text'), '');
  return `${out.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd()}\n`;
}

/** Nombre del archivo: `solarsim-chat-AAAAMMDD-HHMM.md` (hora local de quien exporta). */
export function chatExportFileName(now: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `solarsim-chat-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}.md`;
}
