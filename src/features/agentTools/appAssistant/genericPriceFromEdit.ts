/**
 * Precio genérico a partir de un precio que el asistente de la app escribe en una propuesta (ADR 0006 §4, fila del asistente).
 *
 * Cuando `edit_proposal` deja en un equipo DEL CATÁLOGO un costo unitario escrito a mano (el que dicta el usuario o el de su
 * hoja), el equipo NO tiene ofertas de proveedor (está sin precio o solo tiene precio genérico) y ese precio no es su genérico
 * vigente, el asistente tiene autoridad para guardarlo como precio genérico de ese equipo: lo añade si no tenía y lo actualiza
 * si era otro. Un equipo con ofertas no se toca. Es un
 * registro `generic` de fuente `agent`; deshacer el cambio de la propuesta lo anula (el genérico vuelve al anterior).
 *
 * Nada se registra sin sesión con permiso de escritura (la función de precios está apagada en modo local), en un equipo fuera
 * del catálogo o reescrito a mano, ni en uno al que la organización no puede ponerle precio.
 */
import { genericPriceDecision } from '../../../../shared/equipmentPrices';
import { canPriceEquipment, effectiveGenericPrice, priceRecordingContext } from '../../../store/slices/equipmentPriceSlice';
import { resolveGroupCatalogItem } from '../../../utils/equipmentGroups';
import type { ProjectSimulation } from '../../../types';
import { store } from '../nativeTools';

export interface AssistantGenericPrice {
  equipmentId: string;
  name: string;
  priceUSD: number;
  /** Precio genérico anterior, o `null` si no tenía. */
  previousUSD: number | null;
  observationId: string;
}

const LISTS = [['panels', 'panel'], ['inverters', 'inverter'], ['batteries', 'battery']] as const;
type PricedGroup = { id?: string; catalogItemId?: string; manualModel?: boolean; brandModel?: string; unitPriceUSD?: number | null; priceSource?: string };
const groupsOf = (project: ProjectSimulation, list: (typeof LISTS)[number][0]) => ((project.specs as unknown as Record<string, PricedGroup[] | undefined>)[list] ?? []);

/**
 * Filas (`panels[0]`…) cuyo costo unitario escribe el lote de forma EXPLÍCITA: un `set` de `unitPriceUSD` de la fila, o un
 * `set` de la lista entera cuya fila trae `unitPriceUSD`. Un precio que la app estima o resuelve sola (añadir un equipo sin
 * elegirlo, una oferta, el genérico) no es un precio dictado y nunca se guarda como genérico.
 */
export function explicitCostRows(ops: readonly { op?: string; path?: string; valueJson?: string }[]): Set<string> {
  const rows = new Set<string>();
  for (const op of ops) {
    if (op?.op !== 'set' || typeof op.path !== 'string') continue;
    const row = /^specs\.(panels|inverters|batteries)\[(\d+)\]\.unitPriceUSD$/.exec(op.path);
    if (row) { rows.add(`${row[1]}[${Number(row[2])}]`); continue; }
    const whole = /^specs\.(panels|inverters|batteries)$/.exec(op.path);
    if (!whole) continue;
    try {
      const list = JSON.parse(op.valueJson ?? 'null');
      if (Array.isArray(list)) list.forEach((group, index) => { if (typeof group?.unitPriceUSD === 'number') rows.add(`${whole[1]}[${index}]`); });
    } catch { /* un valor ilegible no escribe ningún costo */ }
  }
  return rows;
}

/**
 * Registra los precios genéricos que salen del cambio `before` → `after` (ya escrito), solo en las filas cuyo costo escribió
 * el lote (`explicit`, de `explicitCostRows`). Devuelve los registrados.
 */
export function recordAssistantGenericPrices(before: ProjectSimulation, after: ProjectSimulation, explicit: ReadonlySet<string>): AssistantGenericPrice[] {
  const state = store();
  if (!priceRecordingContext(state) || !explicit.size) return [];
  // Primero se resuelve el lote (un precio por equipo: el del último grupo que lo trae) y después se registra una sola vez por
  // equipo, así deshacer anula todo lo que el cambio registró.
  const wanted = new Map<string, { name: string; priceUSD: number }>();
  for (const [list, kind] of LISTS) {
    const previous = groupsOf(before, list);
    groupsOf(after, list).forEach((group, index) => {
      if (!explicit.has(`${list}[${index}]`)) return;
      const price = group.unitPriceUSD;
      // El lote escribió este costo de forma explícita (`explicit`): cuenta aunque una lista entera haya conservado la
      // procedencia anterior de la fila («generic» o «supplier»); el genérico de un equipo con ofertas no se toca más abajo.
      if (typeof price !== 'number' || !(price > 0) || group.manualModel) return;
      const was = (group.id ? previous.find((g) => g.id === group.id) : undefined) ?? previous[index];
      if (was && was.unitPriceUSD === price && was.catalogItemId === group.catalogItemId) return;
      const item = resolveGroupCatalogItem(group, kind, state.equipmentCatalog);
      if (!item || !canPriceEquipment(state, item)) return;
      // Solo equipos SIN ofertas de proveedor (sin precio, o solo con precio genérico): con ofertas, el precio del equipo es
      // cosa de sus proveedores y un precio dictado para una propuesta suele ser uno negociado (decisión del dueño, 2026-12-03).
      if ((item.supplierPrices ?? []).some((offer) => Number.isFinite(offer.priceUSD) && offer.priceUSD > 0)) return;
      wanted.set(item.id, { name: item.displayName, priceUSD: price });
    });
  }
  const recorded: AssistantGenericPrice[] = [];
  for (const [equipmentId, { name, priceUSD }] of wanted) {
    const current = effectiveGenericPrice(store(), equipmentId);
    if (genericPriceDecision(current?.priceUSD, priceUSD) === 'none') continue;
    const observationId = store().setGenericPrice(equipmentId, priceUSD, 'agent', { originalCurrency: 'USD', originalPrice: priceUSD });
    if (observationId) recorded.push({ equipmentId, name, priceUSD, previousUSD: current?.priceUSD ?? null, observationId });
  }
  return recorded;
}

const usd = (value: number) => `US$ ${value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
/** Aviso para el resultado y la tarjeta: qué precio genérico quedó guardado. */
export const genericPriceNotice = (entry: AssistantGenericPrice): string =>
  entry.previousUSD === null
    ? `Precio genérico de «${entry.name}» guardado en el catálogo: ${usd(entry.priceUSD)} (no tenía).`
    : `Precio genérico de «${entry.name}» actualizado en el catálogo: ${usd(entry.priceUSD)} (antes ${usd(entry.previousUSD)}).`;
