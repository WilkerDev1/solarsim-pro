import { mapDocumentAssetFields } from '../../../shared/documentAssets';
import type { AgentActivityEntry } from '../slices/agentSlice';
import { digestFingerprint } from './undoFingerprint';

/**
 * Caracteres que pueden ocupar los datos de deshacer de un espacio. El navegador da ~5 millones por sitio para TODO lo
 * guardado (propuestas, catálogo…), sin relación con el disco libre: el registro nunca debe impedir guardar una propuesta.
 */
export const AGENT_UNDO_BUDGET = 1_500_000;

type Undo = NonNullable<AgentActivityEntry['undo']>;
const weights = new WeakMap<object, { text: number; images: string[] }>();

/** Lo que ocupa un `before`: su texto y, aparte, sus imágenes, que la persistencia guarda una sola vez. */
function weigh(before: Undo['before'] | null | undefined) {
  if (!before || typeof before !== 'object') return { text: 0, images: [] };
  let weight = weights.get(before);
  if (!weight) {
    const images: string[] = [];
    const bare = mapDocumentAssetFields(before, (image) => { images.push(image); return ''; });
    weights.set(before, (weight = { text: JSON.stringify(bare).length, images }));
  }
  return weight;
}

/**
 * Registro de actividad (del más reciente al más antiguo) listo para guardar: huellas resumidas y, pasado el tope, sin los
 * datos de deshacer más antiguos (la entrada se conserva). El cambio más reciente siempre se puede deshacer, y lo que no
 * guarda datos (papelera, restaurar) también. Sin cambios devuelve la misma referencia.
 */
export function compactAgentActivity(entries: AgentActivityEntry[]): AgentActivityEntry[] {
  const seen = new Set<string>();
  let total = 0;
  let first = true;
  let full = false;
  let changed = false;
  const next = entries.map((entry) => {
    const undo = entry?.undo;
    if (!undo || undo.op === 'trash' || undo.op === 'restore') return entry;
    const { text, images } = weigh(undo.before);
    total += text;
    for (const image of images) if (!seen.has(image)) { seen.add(image); total += image.length; }
    full ||= !first && total > AGENT_UNDO_BUDGET;
    first = false;
    if (full) {
      changed = true;
      const { undo: _dropped, ...rest } = entry;
      return rest;
    }
    const afterFingerprint = typeof undo.afterFingerprint === 'string' ? digestFingerprint(undo.afterFingerprint) : '';
    if (afterFingerprint === undo.afterFingerprint) return entry;
    changed = true;
    return { ...entry, undo: { ...undo, afterFingerprint } };
  });
  return changed ? next : entries;
}
