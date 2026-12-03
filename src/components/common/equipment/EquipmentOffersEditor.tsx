// Ofertas dentro del editor del equipo: lista (Editar / Eliminar) y el formulario único `OfferFields` con las mismas
// reglas que el modal de precios y la vista Proveedores (src/features/equipmentPrices/offerForm.ts). Las ofertas se
// guardan con el equipo; el borrador abierto lo guarda el modal (`resolvePendingOffer`) al confirmar el equipo.
import React from 'react';
import { Plus, Trash2 } from 'lucide-react';
import type { EquipmentSupplierPrice } from '../../../types/equipment';
import { buildOffer, draftFromOffer, validateOfferDraft, type OfferDraft, type OfferValidation } from '../../../features/equipmentPrices/offerForm';
import { STOCK_LABELS } from '../../../utils/supplierOfferUpdates';
import { OfferFields } from './OfferFields';
import { formatGenericUSD } from './genericPriceFormat';

/** Oferta abierta en el formulario: `id` al editar una existente. */
export interface OfferEditing {
  id?: string;
  draft: OfferDraft;
  error?: Extract<OfferValidation, { ok: false }> | null;
}
export type OfferCommit =
  | { ok: true; prices: EquipmentSupplierPrice[] }
  | { ok: false; error: Extract<OfferValidation, { ok: false }> };

const newOfferId = () => crypto.randomUUID();
const sameDraft = (a: OfferDraft, b: OfferDraft) =>
  a.supplierName.trim() === b.supplierName.trim() && a.currency === b.currency && Number(a.amount) === Number(b.amount) &&
  (a.currency === 'USD' || Number(a.rate) === Number(b.rate)) && a.stockStatus === b.stockStatus && a.sku.trim() === b.sku.trim() && a.notes.trim() === b.notes.trim();

/** Aplica el borrador a la lista: valida (proveedor repetido incluido) y, sin cambios reales, deja la lista igual. */
export function commitOfferDraft(prices: EquipmentSupplierPrice[], editing: OfferEditing, now: string, makeId: () => string = newOfferId): OfferCommit {
  const checked = validateOfferDraft(editing.draft, prices, editing.id);
  if (!checked.ok) return { ok: false, error: checked };
  const original = editing.id ? prices.find((offer) => offer.id === editing.id) : undefined;
  if (original && sameDraft(editing.draft, draftFromOffer(original, Number(editing.draft.rate)))) return { ok: true, prices };
  const offer = buildOffer(editing.draft, original, now);
  if (original) return { ok: true, prices: prices.map((entry) => (entry.id === original.id ? offer : entry)) };
  return { ok: true, prices: [...prices, { ...offer, id: makeId() }] };
}

const isBlank = (draft: OfferDraft) => !draft.supplierName.trim() && !draft.amount.trim() && !draft.sku.trim() && !draft.notes.trim();

/** Al guardar el equipo: un borrador nuevo vacío se descarta; cualquier otro se valida y se incluye. */
export function resolvePendingOffer(prices: EquipmentSupplierPrice[], editing: OfferEditing | null, now: string, makeId: () => string = newOfferId): OfferCommit {
  if (!editing || (!editing.id && isBlank(editing.draft))) return { ok: true, prices };
  return commitOfferDraft(prices, editing, now, makeId);
}

/** «US$ 520.00» o, si se cotizó en pesos, «RD$ 5,800 · US$ 96.67». */
export function formatOfferPrice(offer: Pick<EquipmentSupplierPrice, 'priceUSD' | 'currency' | 'priceDOP'>): string {
  if (offer.currency === 'DOP' && typeof offer.priceDOP === 'number' && offer.priceDOP > 0)
    return `RD$ ${offer.priceDOP.toLocaleString('es-DO', { maximumFractionDigits: 2 })} · ${formatGenericUSD(offer.priceUSD)}`;
  return formatGenericUSD(offer.priceUSD);
}

/** Resumen para el plegable cerrado: «Sin ofertas» o «2 ofertas · desde US$ 95.00». */
export function offersSummary(prices: readonly EquipmentSupplierPrice[]): string {
  if (!prices.length) return 'Sin ofertas';
  const priced = prices.filter((offer) => Number.isFinite(offer.priceUSD) && offer.priceUSD > 0).map((offer) => offer.priceUSD);
  const count = `${prices.length} ${prices.length === 1 ? 'oferta' : 'ofertas'}`;
  return priced.length ? `${count} · desde ${formatGenericUSD(Math.min(...priced))}` : count;
}

interface EquipmentOffersEditorProps {
  prices: EquipmentSupplierPrice[];
  onChange: (prices: EquipmentSupplierPrice[]) => void;
  editing: OfferEditing | null;
  onEditingChange: (editing: OfferEditing | null) => void;
  supplierNames: readonly string[];
  /** Tasa RD$/US$ de una oferta nueva (`assumptionFields(...).specs.dopExchangeRate`). */
  defaultRate: number;
  disabled: boolean;
}

export function EquipmentOffersEditor({ prices, onChange, editing, onEditingChange, supplierNames, defaultRate, disabled }: EquipmentOffersEditorProps) {
  const open = (id?: string) => onEditingChange({ id, draft: draftFromOffer(id ? prices.find((offer) => offer.id === id) : undefined, defaultRate) });
  const save = () => {
    if (!editing) return;
    const result = commitOfferDraft(prices, editing, new Date().toISOString());
    if (!result.ok) { onEditingChange({ ...editing, error: result.error }); return; }
    onChange(result.prices);
    onEditingChange(null);
  };
  const editingOriginal = editing?.id ? prices.find((offer) => offer.id === editing.id) : undefined;
  const form = editing && (
    <div
      role="group"
      aria-label={editingOriginal ? `Editar oferta de ${editingOriginal.supplierName}` : 'Nueva oferta'}
      className="space-y-3 rounded-lg border border-[var(--sp-line)] bg-[var(--sp-subtle)] p-4"
      // Dentro del formulario del equipo: Enter guarda la oferta, no el equipo.
      onKeyDown={(event) => {
        if (event.key === 'Enter' && (event.target as HTMLElement).tagName === 'INPUT') { event.preventDefault(); save(); }
      }}
    >
      <p className="text-[13px] font-semibold !text-[color:var(--sp-text)]">{editingOriginal ? `Editar oferta de ${editingOriginal.supplierName}` : 'Nueva oferta'}</p>
      <OfferFields
        draft={editing.draft}
        onChange={(draft) => onEditingChange({ ...editing, draft, error: null })}
        supplierNames={supplierNames}
        error={editing.error}
        onEditExisting={(id) => open(id)}
        disabled={disabled}
        autoFocus
      />
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" className="supplier-button" onClick={() => onEditingChange(null)}>Cancelar</button>
        <button type="button" className="supplier-button supplier-primary" disabled={disabled} onClick={save}>{editingOriginal ? 'Guardar oferta' : 'Agregar oferta'}</button>
      </div>
    </div>
  );
  return (
    <div className="space-y-3" data-equipment-offers>
      <p className="text-[13px]">Precio de compra por unidad de cada proveedor. Se guardan junto con el equipo.</p>
      {prices.length > 0 && (
        <ul className="divide-y divide-[var(--sp-line)] border-y border-[var(--sp-line)]">
          {prices.map((offer) =>
            editingOriginal?.id === offer.id ? (
              <li key={offer.id} className="py-3">{form}</li>
            ) : (
              <li key={offer.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2.5">
                <div className="min-w-0 flex-1">
                  <strong className="block text-[14px] font-semibold [overflow-wrap:anywhere]">{offer.supplierName || 'Proveedor sin nombre'}</strong>
                  <span className="text-[12px] text-[color:var(--sp-muted)]">
                    {STOCK_LABELS[offer.stockStatus ?? 'consult']}
                    {offer.sku ? ` · SKU ${offer.sku}` : ''}
                  </span>
                </div>
                <span className="text-[14px] tabular-nums">{formatOfferPrice(offer)}</span>
                {!disabled && (
                  <span className="flex items-center gap-1">
                    <button type="button" className="supplier-button !min-h-[32px] !py-1" aria-label={`Editar oferta de ${offer.supplierName}`} disabled={!!editing} onClick={() => open(offer.id)}>Editar</button>
                    <button type="button" className="supplier-icon supplier-danger" aria-label={`Eliminar oferta de ${offer.supplierName}`} title="Eliminar oferta" disabled={!!editing} onClick={() => onChange(prices.filter((entry) => entry.id !== offer.id))}>
                      <Trash2 size={16} aria-hidden="true" />
                    </button>
                  </span>
                )}
              </li>
            ),
          )}
        </ul>
      )}
      {!prices.length && !editing && <p className="text-[13px]">Aún no hay ofertas.</p>}
      {editing && !editingOriginal && form}
      {!editing && !disabled && (
        <button type="button" className="supplier-button" onClick={() => open()}>
          <Plus size={15} aria-hidden="true" />
          Agregar oferta
        </button>
      )}
    </div>
  );
}
