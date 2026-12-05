import React from "react";
import { Trash2 } from "lucide-react";
import type { SolarEquipmentItem } from "../../../types/equipment";
import { EquipmentPreviewThumb } from "./EquipmentPreviewThumb";
import type { EquipmentSlice } from "../../../store/types";
import type { GenericPriceInfo } from "../../../../shared/equipmentPrices";
import { formatGenericUSD, GENERIC_PRICE_TIP } from "./genericPriceFormat";
import { InfoTip } from "../../simulator/params/ui/InfoTip";
import { displayedEquipmentPrice } from "../../../utils/equipmentDisplay";

type EquipmentConflict = EquipmentSlice["equipmentConflicts"][string];

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** Una línea bajo el precio: de dónde sale y cuántas ofertas hay (y cuántas no sirven: agotadas o sin precio). */
export function priceOrigin(item: SolarEquipmentItem, price: ReturnType<typeof displayedEquipmentPrice>): string {
  const offers = item.supplierPrices ?? [];
  const soldOut = offers.filter((offer) => offer.stockStatus === "out_of_stock").length;
  const unpriced = offers.filter((offer) => offer.stockStatus !== "out_of_stock" && !(offer.priceUSD > 0)).length;
  const count = offers.length ? plural(offers.length, "oferta", "ofertas") : "sin ofertas";
  const unusable = [soldOut ? `${soldOut} ${soldOut === 1 ? "agotada" : "agotadas"}` : "", unpriced ? `${unpriced} sin precio` : ""].filter(Boolean).join(" · ");
  if (price.kind === "supplier") return `Oferta · ${price.supplierName} · ${count}`;
  if (price.kind === "generic") return `Genérico · ${count}${unusable ? ` · ${unusable}` : ""}`;
  if (!offers.length) return "Sin ofertas";
  return `${count}${unusable ? ` · ${unusable}` : ""}`;
}

/** One model of the catalog table, plus its sync-conflict row when the server disagrees. */
export function CatalogEquipmentRow({
  item,
  conflict,
  genericPrice,
  canEdit,
  button,
  handleOpenEdit,
  openSupplierPriceModal,
  setItemToDelete,
  resolveEquipmentConflict,
  layout = "row",
}: {
  /** `row`: fila de la tabla (escritorio). `card`: tarjeta de la lista (shell móvil). */
  layout?: "row" | "card";
  item: SolarEquipmentItem;
  conflict?: EquipmentConflict;
  /** Precio genérico efectivo (ADR 0006); `null`/ausente sin sesión o sin genérico. */
  genericPrice?: GenericPriceInfo | null;
  canEdit: boolean;
  button: string;
  handleOpenEdit: (item: SolarEquipmentItem) => void;
  openSupplierPriceModal: (item: SolarEquipmentItem) => void;
  setItemToDelete: (item: SolarEquipmentItem) => void;
  resolveEquipmentConflict: (
    id: string,
    resolution: "accept_server" | "keep_local" | "fork",
  ) => void;
}) {
  const price = displayedEquipmentPrice(item, genericPrice);
  const nominal =
    item.type === "panel"
      ? `${item.powerW ?? "—"} Wp`
      : item.type === "inverter"
        ? `${item.powerKW ?? "—"} kW AC`
        : `${item.capacityKWh ?? "—"} kWh`;
  if (layout === "card") {
    const typeLabel = item.type === "panel" ? "Panel" : item.type === "inverter" ? "Inversor" : "Batería";
    const action = "inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl border border-slate-300 px-3 text-sm font-medium text-slate-700 disabled:opacity-50 dark:border-[#363b43] dark:text-zinc-200";
    return (
      <li className="flex flex-col gap-3 p-4" data-equipment-card={item.id}>
        <div className="flex items-start gap-3">
          <EquipmentPreviewThumb item={item} />
          <div className="min-w-0 flex-1">
            <p className="break-words font-semibold text-slate-900 dark:text-zinc-100">{item.displayName}</p>
            <p className="mt-0.5 text-xs text-slate-600 dark:text-zinc-400">{typeLabel} · <span className="tabular-nums">{nominal}</span></p>
          </div>
          <span className="inline-flex shrink-0 items-center gap-1 text-right">
            <span data-price-kind={price.kind} className={`font-semibold tabular-nums ${price.kind === "generic" ? "text-amber-700 dark:text-amber-300" : price.kind === "none" ? "font-medium text-slate-500 dark:text-zinc-400" : "text-slate-900 dark:text-zinc-100"}`}>
              {price.kind === "none" ? "Sin precio" : formatGenericUSD(price.priceUSD)}
            </span>
            {price.kind === "generic" && <InfoTip text={GENERIC_PRICE_TIP} label="Sobre el precio genérico" />}
          </span>
        </div>
        <div className="grid grid-cols-[1fr_1fr_44px] gap-2">
          <button type="button" className={action} onClick={() => openSupplierPriceModal(item)} aria-label={`Ver precios de ${item.displayName}`}>Precios</button>
          <button type="button" className={action} onClick={() => handleOpenEdit(item)}>{canEdit ? "Editar" : "Consultar"}</button>
          <button type="button" className={`${action} px-0`} disabled={!canEdit} aria-label={`Eliminar ${item.displayName}`} onClick={() => setItemToDelete(item)}>
            <Trash2 size={16} aria-hidden="true" />
          </button>
        </div>
        {conflict && (
          <div role="alert" className="rounded-xl bg-amber-50 p-3 text-amber-950 dark:bg-amber-950 dark:text-amber-100">
            <p className="mb-2 text-sm">Cambios de este equipo pendientes de resolver con el servidor.</p>
            <div className="flex flex-col gap-2">
              <button type="button" className={action} disabled={!canEdit || !conflict.serverItem} onClick={() => resolveEquipmentConflict(item.id, "accept_server")}>Usar servidor</button>
              <button type="button" className={action} disabled={!canEdit || !conflict.serverItem} onClick={() => resolveEquipmentConflict(item.id, "keep_local")}>Conservar local</button>
              <button type="button" className={action} disabled={!canEdit} onClick={() => resolveEquipmentConflict(item.id, "fork")}>Guardar copia</button>
            </div>
          </div>
        )}
      </li>
    );
  }
  return (
    <>
      <tr className="hover:bg-slate-50 dark:hover:bg-zinc-800/50">
        <td className="max-w-sm px-4 py-3">
          <div className="flex items-start gap-3">
            <EquipmentPreviewThumb item={item} />
            <div className="min-w-0">
              <button
                onClick={() => handleOpenEdit(item)}
                className={`text-left font-semibold hover:underline focus-visible:ring-2 focus-visible:ring-emerald-500 text-slate-900 dark:text-zinc-100`}
              >
                {item.displayName}
              </button>
              <p className={`mt-1 text-xs text-slate-600 dark:text-zinc-400`}>
                {item.brand || "Sin marca"} · {item.modelSeries || "Sin modelo"}{" "}
                ·{" "}
                {item.type === "panel"
                  ? "Panel"
                  : item.type === "inverter"
                    ? "Inversor"
                    : "Batería"}
              </p>
            </div>
          </div>
        </td>
        <td className="px-4 py-3 tabular-nums">
          <span className="font-medium">{nominal}</span>
          <p className={`mt-1 text-xs text-slate-600 dark:text-zinc-400`}>
            {item.type === "panel"
              ? item.efficiencyPct !== undefined
                ? `${item.efficiencyPct}% eficiencia`
                : "Eficiencia sin dato"
              : item.type === "inverter"
                ? item.mpptCount !== undefined
                  ? `${item.mpptCount} MPPT`
                  : "MPPT sin dato"
                : item.dodPct !== undefined
                  ? `${item.dodPct}% DoD`
                  : "DoD sin dato"}
          </p>
        </td>
        <td className="px-4 py-3">
          <span className="inline-flex items-center gap-1">
            <button
              data-price-kind={price.kind}
              aria-label={`Ver precios de ${item.displayName}`}
              className={`text-left font-semibold tabular-nums hover:underline focus-visible:ring-2 focus-visible:ring-emerald-500 ${price.kind === "generic" ? "text-amber-700 dark:text-amber-300" : price.kind === "none" ? "font-medium text-slate-500 dark:text-zinc-400" : ""}`}
              onClick={() => openSupplierPriceModal(item)}
            >
              {price.kind === "none" ? "Sin precio" : formatGenericUSD(price.priceUSD)}
            </button>
            {price.kind === "generic" && <InfoTip text={GENERIC_PRICE_TIP} label="Sobre el precio genérico" />}
          </span>
          <p className={`mt-1 text-xs text-slate-600 dark:text-zinc-400`}>{priceOrigin(item, price)}</p>
        </td>
        <td className="px-4 py-3">
          <div className="flex gap-2">
            <button className={button} onClick={() => openSupplierPriceModal(item)}>
              Precios
            </button>
            <button className={button} onClick={() => handleOpenEdit(item)}>
              {canEdit ? "Editar" : "Consultar"}
            </button>
            <button
              className={button}
              disabled={!canEdit}
              aria-label={`Eliminar ${item.displayName}`}
              onClick={() => setItemToDelete(item)}
            >
              <Trash2 size={15} />
            </button>
          </div>
        </td>
      </tr>
      {conflict && (
        <tr>
          <td
            colSpan={4}
            className={`px-4 py-3 bg-amber-50 text-amber-950 dark:bg-amber-950 dark:text-amber-100`}
          >
            <p className="mb-2 text-sm">
              Cambios de este equipo pendientes de resolver con el servidor.
            </p>
            <div className="flex flex-wrap gap-2">
              <button
                className={button}
                disabled={!canEdit || !conflict.serverItem}
                onClick={() =>
                  resolveEquipmentConflict(item.id, "accept_server")
                }
              >
                Usar servidor
              </button>
              <button
                className={button}
                disabled={!canEdit || !conflict.serverItem}
                onClick={() => resolveEquipmentConflict(item.id, "keep_local")}
              >
                Conservar local
              </button>
              <button
                className={button}
                disabled={!canEdit}
                onClick={() => resolveEquipmentConflict(item.id, "fork")}
              >
                Guardar copia
              </button>
            </div>
          </td>
        </tr>
      )}
    </>
  );
}
