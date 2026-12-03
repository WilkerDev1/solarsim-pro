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

/** Registra los precios genéricos que salen del cambio `before` → `after` (ya escrito). Devuelve los registrados. */
export function recordAssistantGenericPrices(before: ProjectSimulation, after: ProjectSimulation): AssistantGenericPrice[] {
  const state = store();
  if (!priceRecordingContext(state)) return [];
  // Primero se resuelve el lote (un precio por equipo: el del último grupo que lo trae) y después se registra una sola vez por
  // equipo, así deshacer anula todo lo que el cambio registró.
  const wanted = new Map<string, { name: string; priceUSD: number }>();
  for (const [list, kind] of LISTS) {
    const previous = groupsOf(before, list);
    groupsOf(after, list).forEach((group, index) => {
      const price = group.unitPriceUSD;
      // Solo un precio escrito a mano: el de una oferta o el genérico ya vienen del catálogo.
      if (typeof price !== 'number' || !(price > 0) || group.manualModel || group.priceSource === 'supplier' || group.priceSource === 'generic') return;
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
