import React, { useEffect, useRef, useState } from "react";
import { Trash2 } from "lucide-react";
import { contentEqual } from "../../../store/sync/projectDifferences";
import type {
  EquipmentSupplierPrice,
  SolarEquipmentItem,
} from "../../../types/equipment";
import {
  STOCK_LABELS,
  type StockStatus,
} from "../../../utils/supplierOfferUpdates";
import {
  buildOffer,
  draftFromOffer,
  offerUsdEquivalent,
  validateOfferDraft,
} from "../../../features/equipmentPrices/offerForm";
import { EquipmentPreviewThumb } from "../equipment/EquipmentPreviewThumb";
import { InfoTip } from "../../simulator/params/ui/InfoTip";

const TYPE_LABELS = { panel: "Panel", inverter: "Inversor", battery: "Batería" } as const;

/** Importe con separador de miles; sin decimales si es entero, con dos si los tiene. */
const money = (value: number) => {
  const rounded = Math.round(value * 100) / 100;
  const decimals = Number.isInteger(rounded) ? 0 : 2;
  return rounded.toLocaleString("es-DO", { minimumFractionDigits: decimals, maximumFractionDigits: 2 });
};
const isDopOffer = (offer: EquipmentSupplierPrice) =>
  offer.currency === "DOP" && typeof offer.priceDOP === "number" && offer.priceDOP > 0 && offer.priceUSD > 0;

/** Texto del precio en la tabla: «US$ 520» o, si se cotizó en pesos, «RD$ 5,800 · US$ 96.67». */
export function formatOfferPrice(offer: EquipmentSupplierPrice): string {
  const usd = `US$ ${money(offer.priceUSD)}`;
  return isDopOffer(offer) ? `RD$ ${money(offer.priceDOP as number)} · ${usd}` : usd;
}

export type QuickPriceResult =
  | { ok: false; error: string }
  | { ok: true; changed: false }
  | { ok: true; changed: true; offer: EquipmentSupplierPrice };

/**
 * Edición rápida del precio: el importe se escribe en la moneda de la oferta (RD$ con su tasa implícita) y se guarda
 * con `buildOffer`, que conserva todo lo demás. El mismo importe no produce guardado (ni registro de precio).
 */
export function quickPriceResult(
  offer: EquipmentSupplierPrice,
  input: string,
  defaultRate: number,
  now: string,
): QuickPriceResult {
  const draft = draftFromOffer(offer, defaultRate);
  const next = { ...draft, amount: input.replace(/[\s,]/g, "") };
  const check = validateOfferDraft(next, [], offer.id);
  if (!check.ok) return { ok: false, error: check.error };
  if (Number(next.amount) === Number(draft.amount)) return { ok: true, changed: false };
  return { ok: true, changed: true, offer: buildOffer(next, offer, now) };
}

export function SupplierOfferRow({
  equipment,
  offer,
  selected,
  locked,
  lockNote,
  defaultRate,
  editing,
  editor,
  onSelect,
  onStock,
  onQuickSave,
  onEdit,
  onRemove,
}: {
  equipment: SolarEquipmentItem;
  offer: EquipmentSupplierPrice;
  selected: boolean;
  /** Sin permiso para cambiar esta oferta. */
  locked: boolean;
  /** Motivo propio de esta fila (otra organización, conflicto…); el de toda la cuenta va en la cabecera. */
  lockNote?: string | null;
  defaultRate: number;
  /** Formulario completo abierto debajo de la fila. */
  editing: boolean;
  editor?: React.ReactNode;
  onSelect: () => void;
  onStock: (stock: StockStatus) => EquipmentSupplierPrice | undefined;
  /** Guarda el precio: `null` si quedó guardado, o el motivo del fallo. */
  onQuickSave: (baseline: EquipmentSupplierPrice, next: EquipmentSupplierPrice) => string | null;
  onEdit: () => void;
  onRemove: () => void;
}) {
  const [quick, setQuick] = useState<string | null>(null);
  const [quickError, setQuickError] = useState<string | null>(null);
  const baseline = useRef(offer);
  const priceButton = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  const name = equipment.displayName;
  const dop = isDopOffer(offer);
  const symbol = dop ? "RD$" : "US$";
  const formatted = formatOfferPrice(offer);
  useEffect(() => {
    if (quick === null && restoreFocus.current) {
      restoreFocus.current = false;
      priceButton.current?.focus();
    }
  }, [quick]);
  const startQuick = () => {
    baseline.current = offer;
    setQuick(draftFromOffer(offer, defaultRate).amount);
    setQuickError(null);
  };
  const closeQuick = (focus: boolean) => {
    restoreFocus.current = focus;
    setQuick(null);
    setQuickError(null);
  };
  const commitQuick = () => {
    if (quick === null) return;
    const result = quickPriceResult(baseline.current, quick, defaultRate, new Date().toISOString());
    if (!result.ok) return setQuickError(result.error);
    if (!result.changed) return closeQuick(true);
    const error = onQuickSave(baseline.current, result.offer);
    if (error) setQuickError(error);
    else closeQuick(true);
  };
  const preview = quick !== null && dop
    ? offerUsdEquivalent({ ...draftFromOffer(baseline.current, defaultRate), amount: quick.replace(/[\s,]/g, "") })
    : null;
  const date = new Date(offer.updatedAt);
  return (
    <>
      <tr data-selected={selected || undefined} data-editing={editing || undefined}>
        <td>
          <input
            type="checkbox"
            aria-label={`Seleccionar ${name}`}
            checked={selected}
            disabled={locked}
            onChange={onSelect}
          />
        </td>
        <td className="supplier-model">
          <div className="supplier-model-layout">
            <EquipmentPreviewThumb
              item={equipment}
              size={36}
              className="equipment-preview-thumb"
            />
            <div>
              <strong>{name}</strong>
              <span>
                {equipment.brand || "Sin marca"} · {TYPE_LABELS[equipment.type] ?? "Equipo"}
                {offer.sku ? ` · ${offer.sku}` : ""}
              </span>
              {offer.notes && !editing && (
                <span className="supplier-note">{offer.notes}</span>
              )}
            </div>
          </div>
        </td>
        <td>
          <select
            aria-label={`Disponibilidad de ${name}`}
            className={`supplier-stock supplier-stock-${offer.stockStatus || "consult"}`}
            value={offer.stockStatus || "consult"}
            disabled={locked}
            onChange={(event) => {
              const unchanged = contentEqual(offer, baseline.current);
              const saved = onStock(event.target.value as StockStatus);
              // An open quick price edit keeps working on top of the stock change it just saved.
              if (saved && unchanged) baseline.current = saved;
            }}
          >
            {Object.entries(STOCK_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </td>
        <td className="supplier-price-cell">
          {quick === null ? (
            locked ? (
              <span className="supplier-price-text">
                {formatted}
                {lockNote && <InfoTip label={`Solo lectura: ${name}`} text={lockNote} />}
              </span>
            ) : (
              <button
                ref={priceButton}
                type="button"
                className="supplier-price-button"
                aria-label={`Editar precio de ${name}: ${formatted}`}
                title="Clic para cambiar el precio"
                onClick={startQuick}
              >{formatted}</button>
            )
          ) : (
            <div className="supplier-price-edit">
              <label data-invalid={quickError ? "true" : undefined}>
                <span aria-hidden="true">{symbol}</span>
                <input
                  autoFocus
                  type="text"
                  inputMode="decimal"
                  aria-label={`Precio en ${symbol} de ${name}`}
                  aria-invalid={quickError ? true : undefined}
                  aria-describedby={`quick-${offer.id}`}
                  value={quick}
                  onFocus={(event) => event.currentTarget.select()}
                  onChange={(event) => {
                    setQuick(event.target.value);
                    setQuickError(null);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      commitQuick();
                    } else if (event.key === "Escape") {
                      event.preventDefault();
                      event.stopPropagation();
                      closeQuick(true);
                    }
                  }}
                  onBlur={() => {
                    // Leaving without changes closes; a typed change stays open until Enter or Esc.
                    if (Number(quick.replace(/[\s,]/g, "")) === Number(draftFromOffer(baseline.current, defaultRate).amount)) closeQuick(false);
                  }}
                />
              </label>
              <small id={`quick-${offer.id}`} className={quickError ? "supplier-price-error" : "supplier-price-hint"} role={quickError ? "alert" : undefined}>
                {quickError ?? (preview !== null ? `≈ US$ ${money(preview)} · Enter guarda · Esc cancela` : "Enter guarda · Esc cancela")}
              </small>
            </div>
          )}
        </td>
        <td className="supplier-date">
          {Number.isNaN(date.getTime())
            ? "Sin fecha"
            : date.toLocaleDateString("es-DO", {
                day: "2-digit",
                month: "short",
                year: "numeric",
              })}
        </td>
        <td>
          <div className="supplier-row-actions">
            <button
              className="supplier-text-button"
              type="button"
              disabled={locked}
              onClick={onEdit}
              aria-expanded={editing}
              aria-label={`Editar oferta de ${name}`}
              title="Moneda, SKU y notas"
            >
              Editar
            </button>
            <button
              className="supplier-icon supplier-danger"
              disabled={locked}
              type="button"
              onClick={onRemove}
              aria-label={`Eliminar oferta de ${name}`}
              title="Eliminar oferta"
            >
              <Trash2 size={16} />
            </button>
          </div>
        </td>
      </tr>
      {editing && editor && (
        <tr className="supplier-edit-row">
          <td colSpan={6}>{editor}</td>
        </tr>
      )}
    </>
  );
}
