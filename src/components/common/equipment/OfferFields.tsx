// Campos únicos de una oferta (proveedor o equipo, moneda, importe, tasa, disponibilidad y, plegados, SKU y notas).
// Los usan el modal «Precios del equipo», la vista Proveedores y el editor del equipo: mismas reglas en todos
// (src/features/equipmentPrices/offerForm.ts). Va dentro de un contenedor `.suppliers-workspace` (colores y tema).
import React, { useId } from 'react';
import { STOCK_LABELS } from '../../../utils/supplierOfferUpdates';
import { offerUsdEquivalent, switchOfferCurrency, type OfferDraft, type OfferValidation } from '../../../features/equipmentPrices/offerForm';
import { formatGenericUSD } from './genericPriceFormat';
import '../suppliers/equipment-offers.css';

export interface OfferFieldsProps {
  draft: OfferDraft;
  onChange: (next: OfferDraft) => void;
  /** Nombres de proveedores ya usados en el catálogo (sugerencias). */
  supplierNames: readonly string[];
  /** En la vista Proveedores el proveedor es fijo y se elige el equipo: este nodo sustituye al campo Proveedor. */
  subjectField?: React.ReactNode;
  error?: Extract<OfferValidation, { ok: false }> | null;
  /** «Editar su oferta» cuando el proveedor ya tiene una en este equipo. */
  onEditExisting?: (offerId: string) => void;
  disabled?: boolean;
  autoFocus?: boolean;
}

export function OfferFields({ draft, onChange, supplierNames, subjectField, error, onEditExisting, disabled, autoFocus }: OfferFieldsProps) {
  const id = useId();
  const set = (patch: Partial<OfferDraft>) => onChange({ ...draft, ...patch });
  const usd = draft.currency === 'DOP' ? offerUsdEquivalent(draft) : null;
  const errorId = `${id}-error`;
  const invalid = (field: string) => (error?.field === field ? { 'aria-invalid': true as const, 'aria-describedby': errorId } : {});
  return (
    <div className="offer-fields" data-offer-fields>
      {subjectField ?? (
        <label className="offer-field offer-field-wide">
          <span>Proveedor</span>
          <input
            autoFocus={autoFocus}
            maxLength={160}
            list={`${id}-suppliers`}
            value={draft.supplierName}
            disabled={disabled}
            placeholder="Elige uno o escribe un nombre nuevo"
            onChange={(event) => set({ supplierName: event.target.value })}
            {...invalid('supplierName')}
          />
          <datalist id={`${id}-suppliers`}>
            {supplierNames.map((name) => <option key={name} value={name} />)}
          </datalist>
        </label>
      )}
      <fieldset className="offer-field offer-currency" disabled={disabled}>
        <legend>Moneda</legend>
        <div role="radiogroup" aria-label="Moneda de la oferta">
          {(['USD', 'DOP'] as const).map((currency) => (
            <button
              key={currency} type="button" role="radio" aria-checked={draft.currency === currency}
              data-active={draft.currency === currency ? 'true' : undefined} onClick={() => onChange(switchOfferCurrency(draft, currency))}
            >
              {currency === 'USD' ? 'US$' : 'RD$'}
            </button>
          ))}
        </div>
      </fieldset>
      <label className="offer-field">
        <span>Precio por unidad ({draft.currency === 'USD' ? 'US$' : 'RD$'})</span>
        <input
          type="number" inputMode="decimal" min="0.01" step="0.01" value={draft.amount} disabled={disabled} placeholder="0.00"
          autoFocus={autoFocus && !!subjectField}
          onChange={(event) => set({ amount: event.target.value })}
          {...invalid('amount')}
        />
      </label>
      {draft.currency === 'DOP' && (
        <label className="offer-field">
          <span>Tasa (RD$ por US$)</span>
          <input type="number" inputMode="decimal" min="0.01" step="0.01" value={draft.rate} disabled={disabled} onChange={(event) => set({ rate: event.target.value })} {...invalid('rate')} />
          <small className="offer-hint" aria-live="polite">{usd !== null ? `Se guarda como ${formatGenericUSD(usd)}` : 'Escribe el precio para ver su equivalente en US$'}</small>
        </label>
      )}
      <label className="offer-field">
        <span>Disponibilidad</span>
        <select value={draft.stockStatus} disabled={disabled} onChange={(event) => set({ stockStatus: event.target.value as OfferDraft['stockStatus'] })}>
          {Object.entries(STOCK_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </label>
      <details className="offer-field-wide offer-more" open={!!(draft.sku || draft.notes) || undefined}>
        <summary>Más detalles <span>SKU y condiciones (opcional)</span></summary>
        <div className="offer-more-body">
          <label className="offer-field">
            <span>SKU o código del proveedor</span>
            <input value={draft.sku} maxLength={160} disabled={disabled} onChange={(event) => set({ sku: event.target.value })} />
          </label>
          <label className="offer-field offer-field-wide">
            <span>Condiciones y notas</span>
            <textarea rows={2} value={draft.notes} maxLength={2000} disabled={disabled} placeholder="Cantidad mínima, plazo de entrega o condiciones del precio" onChange={(event) => set({ notes: event.target.value })} />
          </label>
        </div>
      </details>
      {error && (
        <p id={errorId} role="alert" className="offer-error offer-field-wide">
          {error.error}
          {error.existingId && onEditExisting && (
            <button type="button" className="offers-link" onClick={() => onEditExisting(error.existingId as string)}>Editar su oferta</button>
          )}
        </p>
      )}
    </div>
  );
}
