// Lógica pura de las ofertas en la interfaz del catálogo: un solo formulario (modal de precios, vista Proveedores y
// editor del equipo), el resumen del precio que usan las propuestas, el motivo concreto de cada solo lectura y el
// nombre sugerido de un equipo nuevo. Sin React ni store.
import { isWriterRole } from '../../../shared/permissions';
import { REFERENCE_EQUIPMENT_IDS } from '../../../shared/referenceEquipment';
import { normalizeSupplierName, resolveAutoPrice, usableOffers, type GenericPriceInfo } from '../../../shared/equipmentPrices';
import type { EquipmentSupplierPrice, EquipmentType, SolarEquipmentItem } from '../../types/equipment';
import type { SimulationStore } from '../../store/types';

export type StockStatus = NonNullable<EquipmentSupplierPrice['stockStatus']>;

/** Lo que el formulario edita: texto tal cual se escribe, se valida al guardar. */
export interface OfferDraft {
  supplierName: string;
  currency: 'USD' | 'DOP';
  /** Importe en la moneda elegida. */
  amount: string;
  /** RD$ por US$ (solo con `DOP`). */
  rate: string;
  stockStatus: StockStatus;
  sku: string;
  notes: string;
}

const finite = (value: number) => Number.isFinite(value);
const round2 = (value: number) => Math.round(value * 100) / 100;
const isDop = (offer: Pick<EquipmentSupplierPrice, 'currency' | 'priceDOP'> | undefined) =>
  offer?.currency === 'DOP' && typeof offer.priceDOP === 'number' && offer.priceDOP > 0;

/** Borrador para una oferta nueva o existente. Una oferta en RD$ se edita en RD$ con la tasa implícita que guardó. */
export function draftFromOffer(offer: EquipmentSupplierPrice | undefined, defaultRate: number): OfferDraft {
  const dop = isDop(offer) && (offer as EquipmentSupplierPrice).priceUSD > 0;
  return {
    supplierName: offer?.supplierName ?? '',
    currency: dop ? 'DOP' : 'USD',
    amount: offer ? String(dop ? offer.priceDOP : offer.priceUSD) : '',
    rate: String(dop ? round2((offer!.priceDOP as number) / offer!.priceUSD) : defaultRate),
    stockStatus: offer ? (offer.stockStatus ?? 'consult') : 'in_stock',
    sku: offer?.sku ?? '',
    notes: offer?.notes ?? '',
  };
}

export type OfferValidation =
  | { ok: true }
  | { ok: false; field: 'supplierName' | 'amount' | 'rate'; error: string; existingId?: string };

/** Proveedor obligatorio y sin otra oferta en el equipo, importe > 0 y, en RD$, tasa > 0. */
export function validateOfferDraft(draft: OfferDraft, offers: readonly EquipmentSupplierPrice[], editingId?: string): OfferValidation {
  const name = draft.supplierName.trim();
  if (!name) return { ok: false, field: 'supplierName', error: 'Escribe el nombre del proveedor.' };
  const amount = Number(draft.amount);
  if (!draft.amount.trim() || !finite(amount) || amount <= 0) return { ok: false, field: 'amount', error: 'Escribe un precio mayor que cero.' };
  if (draft.currency === 'DOP') {
    const rate = Number(draft.rate);
    if (!finite(rate) || rate <= 0) return { ok: false, field: 'rate', error: 'Escribe la tasa RD$ por US$ (mayor que cero).' };
  }
  const key = normalizeSupplierName(name);
  const duplicate = offers.find((offer) => offer.id !== editingId && normalizeSupplierName(offer.supplierName) === key);
  if (duplicate) return { ok: false, field: 'supplierName', error: `${duplicate.supplierName} ya tiene una oferta para este equipo.`, existingId: duplicate.id };
  return { ok: true };
}

/** Cambia la moneda del borrador convirtiendo el importe escrito con la tasa (US$ × tasa = RD$), a dos decimales. */
export function switchOfferCurrency(draft: OfferDraft, currency: OfferDraft['currency']): OfferDraft {
  if (draft.currency === currency) return draft;
  const amount = Number(draft.amount);
  const rate = Number(draft.rate);
  if (!draft.amount.trim() || !finite(amount) || amount <= 0 || !finite(rate) || rate <= 0) return { ...draft, currency };
  return { ...draft, currency, amount: String(round2(currency === 'DOP' ? amount * rate : amount / rate)) };
}

/** Equivalente en US$ de lo escrito (para mostrarlo junto al importe en RD$); `null` si aún no hay número. */
export function offerUsdEquivalent(draft: OfferDraft): number | null {
  const amount = Number(draft.amount);
  if (!draft.amount.trim() || !finite(amount) || amount <= 0) return null;
  if (draft.currency === 'USD') return amount;
  const rate = Number(draft.rate);
  return finite(rate) && rate > 0 ? round2(amount / rate) : null;
}

/**
 * Oferta a guardar (sin `id` si es nueva). Al editar conserva todo lo que el formulario no toca; si el importe, la
 * moneda y la tasa no cambiaron, el US$ guardado se queda igual (nada de recalcular y crear un registro de precio falso).
 * Una oferta importada con IA solo pasa a `manual` si cambió su precio.
 */
export function buildOffer(draft: OfferDraft, original: EquipmentSupplierPrice | undefined, now: string): EquipmentSupplierPrice & { id: string } {
  const amount = Number(draft.amount);
  const before = original ? draftFromOffer(original, Number(draft.rate)) : undefined;
  const samePrice = !!before && before.currency === draft.currency && Number(before.amount) === amount && (draft.currency === 'USD' || Number(before.rate) === Number(draft.rate));
  const priceUSD = samePrice ? (original as EquipmentSupplierPrice).priceUSD : draft.currency === 'DOP' ? round2(amount / Number(draft.rate)) : amount;
  const out: Record<string, unknown> = { ...(original ?? {}) };
  out.supplierName = draft.supplierName.trim();
  out.priceUSD = priceUSD;
  out.currency = draft.currency;
  if (draft.currency === 'DOP') out.priceDOP = amount;
  else delete out.priceDOP;
  out.stockStatus = draft.stockStatus;
  const sku = draft.sku.trim();
  const notes = draft.notes.trim();
  if (sku) out.sku = sku;
  else delete out.sku;
  if (notes) out.notes = notes;
  else delete out.notes;
  out.updatedAt = now;
  out.source = samePrice ? (original?.source ?? 'manual') : 'manual';
  return out as unknown as EquipmentSupplierPrice & { id: string };
}

const money = (value: number) => value.toLocaleString('es-DO', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Precio de una oferta igual en todas las pantallas: «US$ 520.00» o, cotizada en pesos, «RD$ 5,800.00 ≈ US$ 96.67». */
export function formatOfferPrice(offer: Pick<EquipmentSupplierPrice, 'priceUSD' | 'currency' | 'priceDOP'>): string {
  const usd = `US$ ${money(offer.priceUSD)}`;
  return isDop(offer) && offer.priceUSD > 0 ? `RD$ ${money(offer.priceDOP as number)} ≈ ${usd}` : usd;
}

export type PriceSummary =
  | { kind: 'preferred' | 'cheapest'; priceUSD: number; supplierName: string; offerId: string; label: string; unusable: number; note?: string }
  | { kind: 'generic'; priceUSD: number; label: string; unusable: number }
  | { kind: 'none'; label: string; unusable: number };

/**
 * Qué precio usarán las propuestas automáticas y por qué, con el mismo resolvedor (`resolveAutoPrice`): oferta
 * preferida → oferta disponible más económica → precio genérico → sin precio.
 */
export function priceSummary(item: Pick<SolarEquipmentItem, 'supplierPrices' | 'preferredSupplierId'>, generic: GenericPriceInfo | null | undefined): PriceSummary {
  const offers = item.supplierPrices ?? [];
  const unusable = offers.length - usableOffers(item).length;
  const resolved = resolveAutoPrice(item, generic);
  if (!resolved) return { kind: 'none', label: 'Sin precio', unusable };
  if (resolved.kind === 'generic') return { kind: 'generic', priceUSD: resolved.priceUSD, label: 'Precio genérico (sin proveedor)', unusable };
  const preferred = resolved.offer.id === item.preferredSupplierId;
  const wanted = item.preferredSupplierId ? offers.find((offer) => offer.id === item.preferredSupplierId) : undefined;
  return {
    kind: preferred ? 'preferred' : 'cheapest',
    priceUSD: resolved.priceUSD,
    supplierName: resolved.offer.supplierName,
    offerId: resolved.offer.id,
    label: preferred ? 'Oferta preferida' : 'Oferta disponible más económica',
    unusable,
    ...(!preferred && wanted ? { note: `La oferta preferida (${wanted.supplierName}) está agotada o sin precio: se usa la más económica disponible.` } : {}),
  };
}

const REFERENCE_IDS = new Set<string>(REFERENCE_EQUIPMENT_IDS);
const sameServer = (a: string, b: string) => a.trim().replace(/\/+$/, '') === b.trim().replace(/\/+$/, '');

/** Por qué no se pueden editar las ofertas de este equipo (texto para un ⓘ), o `null` si se puede. */
export function readOnlyReason(state: Pick<SimulationStore, 'syncSettings' | 'equipmentConflicts'>, item: Pick<SolarEquipmentItem, 'id' | 'organizationId' | 'syncServerUrl'>): string | null {
  const user = state.syncSettings.currentUser;
  if (!user) return null;
  if (!isWriterRole(user.role)) return 'Tu rol es Lector: puedes consultar precios, no cambiarlos.';
  if (state.equipmentConflicts?.[item.id]) return 'Hay un conflicto de sincronización pendiente en este equipo: resuélvelo en el catálogo para editar sus ofertas.';
  if (REFERENCE_IDS.has(item.id) && (!item.organizationId || item.organizationId === 'org-electsun-default') && user.organizationId !== 'org-electsun-default')
    return 'Equipo de referencia compartido: puedes fijar su precio genérico, no sus ofertas.';
  if (item.organizationId && item.organizationId !== user.organizationId) return 'Este equipo es de otra organización: solo lectura.';
  if (item.syncServerUrl && !sameServer(item.syncServerUrl, state.syncSettings.serverUrl)) return 'Este equipo es de otro servidor: solo lectura.';
  return null;
}

const trimNumber = (value: number) => String(Math.round(value * 1000) / 1000);

/** Nombre del selector con el formato del catálogo: «Módulos Marca Modelo (590W)», «Inversor … (8 kW)», «Batería … (4.8 kWh)». */
export function suggestedEquipmentName(input: { type: EquipmentType; brand?: string; modelSeries?: string; powerW?: number; powerKW?: number; capacityKWh?: number }): string {
  const brand = input.brand?.trim() ?? '';
  if (!brand) return '';
  const model = input.modelSeries?.trim();
  const head = [input.type === 'panel' ? 'Módulos' : input.type === 'inverter' ? 'Inversor' : 'Batería', brand, model].filter(Boolean).join(' ');
  const rating =
    input.type === 'panel' ? (input.powerW && input.powerW > 0 ? `${trimNumber(input.powerW)}W` : '')
      : input.type === 'inverter' ? (input.powerKW && input.powerKW > 0 ? `${trimNumber(input.powerKW)} kW` : '')
        : input.capacityKWh && input.capacityKWh > 0 ? `${trimNumber(input.capacityKWh)} kWh` : '';
  return rating ? `${head} (${rating})` : head;
}
