import React, { useId, useMemo, useState } from "react";
import type { EquipmentSupplierPrice, EquipmentType, SolarEquipmentItem } from "../../types/equipment";
import { Sun, Cpu, BatteryCharging, X, ChevronRight } from "lucide-react";
import { DEFAULT_BATTERY_EFFICIENCY_PCT } from "../../../shared/projectDefaults";
import { assumptionFields } from "../../../shared/assumptions";
import type { GenericPriceInfo } from "../../../shared/equipmentPrices";
import { useSimulationStore } from "../../store/useSimulationStore";
import { suggestedEquipmentName } from "../../features/equipmentPrices/offerForm";
import { EquipmentOffersEditor, offersSummary, resolvePendingOffer, type OfferEditing } from "./equipment/EquipmentOffersEditor";
import { EquipmentAssetsEditor, assetsSummary } from "./equipment/EquipmentAssetsEditor";
import { formatGenericDate, formatGenericUSD } from "./equipment/genericPriceFormat";
import { InfoTip } from "../simulator/params/ui/InfoTip";
import "./suppliers/suppliers.css";

/** Lo que el editor resuelve al confirmar y el guardado del catálogo aplica sobre `editingItem`. */
export interface EditorSaveOverrides {
  /** Ofertas con el borrador abierto ya incluido (si era válido). */
  supplierPrices?: EquipmentSupplierPrice[];
  /** Precio genérico a fijar con `setGenericPrice(…, 'manual')`; `null` = no cambia. */
  genericPriceUSD?: number | null;
}

type Draft = Partial<SolarEquipmentItem>;
const suggestionFor = (item: Draft) =>
  suggestedEquipmentName({ type: item.type ?? "panel", brand: item.brand, modelSeries: item.modelSeries, powerW: item.powerW, powerKW: item.powerKW, capacityKWh: item.capacityKWh });

/** El nombre sigue la sugerencia mientras esté vacío o sea exactamente la sugerencia (no se editó a mano). */
export function nameFollowsSuggestion(item: Draft): boolean {
  const name = item.displayName?.trim() ?? "";
  return !name || name === suggestionFor(item);
}

/** Aplica un cambio del formulario; si el nombre seguía la sugerencia, se recalcula en vivo. */
export function patchEquipmentDraft(previous: Draft, patch: Draft): Draft {
  const next = { ...previous, ...patch };
  if ("displayName" in patch || !nameFollowsSuggestion(previous)) return next;
  return { ...next, displayName: suggestionFor(next) };
}

const round2 = (value: number) => Math.round(value * 100) / 100;

/**
 * Precio genérico a fijar al guardar: solo con permiso (`canPriceEquipment`), solo si se escribió algo distinto del
 * vigente. Vacío no quita el vigente (eso es «Quitar precio genérico» en la ventana de precios).
 */
export function genericPriceUpdate(
  draft: string | null,
  current: GenericPriceInfo | null | undefined,
  allowed: boolean,
): { ok: true; priceUSD: number | null } | { ok: false; error: string } {
  if (!allowed || draft === null || !draft.trim()) return { ok: true, priceUSD: null };
  const value = Number(draft);
  if (!Number.isFinite(value) || value <= 0) return { ok: false, error: "Escribe un precio genérico mayor que cero o deja el campo vacío." };
  const priceUSD = round2(value);
  return { ok: true, priceUSD: current && round2(current.priceUSD) === priceUSD ? null : priceUSD };
}

interface EquipmentEditorModalProps {
  isDark: boolean;
  canEdit: boolean;
  isNewItem: boolean;
  editingItem: Partial<SolarEquipmentItem>;
  setEditingItem: React.Dispatch<React.SetStateAction<Partial<SolarEquipmentItem> | null>>;
  setIsEditorOpen: React.Dispatch<React.SetStateAction<boolean>>;
  handleSaveEditor: (e: React.FormEvent, overrides?: EditorSaveOverrides) => void;
  /** Precio genérico vigente (ADR 0006): `undefined` oculta la sección (sin sesión o sin permiso en un equipo nuevo). */
  genericPrice?: GenericPriceInfo | null;
  /** `canPriceEquipment`: el genérico se puede cambiar aquí mismo. */
  canPriceGeneric?: boolean;
  /** Motivo concreto de solo lectura (`readOnlyReason`), o `null`. */
  readOnlyReason?: string | null;
  feedbackMessage: { type: "success" | "error"; text: string } | null;
  allUniqueBrands: string[];
  equipmentCatalog: SolarEquipmentItem[];
  assetBusy: boolean;
  setAssetBusy: React.Dispatch<React.SetStateAction<boolean>>;
  editorRef: React.RefObject<HTMLDivElement>;
}

const TYPES: { value: EquipmentType; label: string; Icon: typeof Sun }[] = [
  { value: "panel", label: "Panel", Icon: Sun },
  { value: "inverter", label: "Inversor", Icon: Cpu },
  { value: "battery", label: "Batería", Icon: BatteryCharging },
];

type NumericKey = "powerW" | "efficiencyPct" | "tempCoeff" | "annualDegradation" | "powerKW" | "maxPvPowerKW" | "maxEfficiencyPct" | "mpptCount" | "capacityKWh" | "voltageV" | "capacityAh" | "dodPct" | "batteryEfficiencyPct" | "cycles";
interface NumericField { key: NumericKey; label: string; step: string; required?: boolean; integer?: boolean; placeholder?: string }
const TECHNICAL: Record<EquipmentType, NumericField[]> = {
  panel: [
    { key: "powerW", label: "Potencia (Wp)", step: "5", required: true },
    { key: "efficiencyPct", label: "Eficiencia (%)", step: "0.1" },
    { key: "tempCoeff", label: "Coef. temp. (%/°C)", step: "0.01" },
    { key: "annualDegradation", label: "Degradación (%/año)", step: "0.05" },
  ],
  inverter: [
    { key: "powerKW", label: "Potencia AC (kW)", step: "0.5", required: true },
    { key: "maxPvPowerKW", label: "Máx. FV en DC (kW)", step: "0.5" },
    { key: "maxEfficiencyPct", label: "Eficiencia (%)", step: "0.1" },
    { key: "mpptCount", label: "Cantidad de MPPT", step: "1", integer: true },
  ],
  battery: [
    { key: "capacityKWh", label: "Capacidad (kWh)", step: "0.1", required: true },
    { key: "voltageV", label: "Voltaje nominal (V)", step: "0.1" },
    { key: "capacityAh", label: "Capacidad (Ah)", step: "1" },
    { key: "dodPct", label: "Profundidad de descarga (%)", step: "5" },
    { key: "batteryEfficiencyPct", label: "Eficiencia (%)", step: "1", placeholder: String(DEFAULT_BATTERY_EFFICIENCY_PCT) },
    { key: "cycles", label: "Ciclos de vida", step: "500", integer: true },
  ],
};

function Collapsible({ title, summary, open, onToggle, children }: { title: string; summary: string; open: boolean; onToggle: (open: boolean) => void; children: React.ReactNode }) {
  return (
    <details open={open} onToggle={(event) => onToggle(event.currentTarget.open)} className="group border-t border-[var(--sp-line)]">
      <summary className="flex cursor-pointer list-none items-center gap-2 rounded-md py-3.5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--sp-green)] [&::-webkit-details-marker]:hidden">
        <ChevronRight size={16} aria-hidden="true" className="shrink-0 text-[color:var(--sp-muted)] transition-transform group-open:rotate-90 motion-reduce:transition-none" />
        <span className="text-[15px] font-semibold">{title}</span>
        <span className="ml-auto pl-3 text-right text-[13px] text-[color:var(--sp-muted)]">{summary}</span>
      </summary>
      <div className="pb-5 pl-6">{children}</div>
    </details>
  );
}

/** Ventana «Agregar equipo» / «Editar equipo» del catálogo. */
export function EquipmentEditorModal({
  isDark,
  canEdit,
  isNewItem,
  editingItem,
  setEditingItem,
  setIsEditorOpen,
  handleSaveEditor,
  genericPrice,
  canPriceGeneric = false,
  readOnlyReason = null,
  feedbackMessage,
  allUniqueBrands,
  equipmentCatalog,
  assetBusy,
  setAssetBusy,
  editorRef,
}: EquipmentEditorModalProps) {
  const id = useId();
  const readOnly = !canEdit || !!readOnlyReason;
  const reason = readOnlyReason ?? (readOnly ? "Tu cuenta solo puede consultar el catálogo." : null);
  const type = editingItem.type ?? "panel";
  const defaultRate = useSimulationStore((s) => assumptionFields(undefined, s.defaultSimulationSettings).specs.dopExchangeRate);
  const supplierNames = useMemo(
    () => Array.from(new Set(equipmentCatalog.flatMap((item) => (item.supplierPrices || []).map((price) => price.supplierName).filter(Boolean)))).sort((a, b) => a.localeCompare(b, "es")),
    [equipmentCatalog],
  );
  const [offerEditing, setOfferEditing] = useState<OfferEditing | null>(null);
  const [genericDraft, setGenericDraft] = useState<string | null>(null);
  const [genericError, setGenericError] = useState("");
  const [sections, setSections] = useState({ prices: false, generic: false, assets: false });
  const toggle = (key: keyof typeof sections) => (open: boolean) => setSections((previous) => (previous[key] === open ? previous : { ...previous, [key]: open }));

  const prices = editingItem.supplierPrices || [];
  const suggestion = suggestionFor(editingItem);
  const showSuggestion = !readOnly && !!suggestion && (editingItem.displayName?.trim() ?? "") !== suggestion;
  const patch = (values: Draft) => setEditingItem((previous) => (previous ? patchEquipmentDraft(previous, values) : previous));
  const close = () => {
    setIsEditorOpen(false);
    setEditingItem(null);
  };
  const setPrices = (next: EquipmentSupplierPrice[]) =>
    setEditingItem((previous) =>
      previous ? { ...previous, supplierPrices: next, preferredSupplierId: next.some((price) => price.id === previous.preferredSupplierId) ? previous.preferredSupplierId : undefined } : previous,
    );

  // The generic price has its own permission: a shared reference model is read-only in the catalog but priceable.
  const genericAllowed = canPriceGeneric;
  const genericValue = genericDraft ?? (genericPrice ? String(genericPrice.priceUSD) : "");
  const genericPending = genericPriceUpdate(genericDraft, genericPrice, genericAllowed);
  const genericSummary =
    genericPending.ok && genericPending.priceUSD !== null
      ? `${formatGenericUSD(genericPending.priceUSD)} al guardar`
      : genericPrice
        ? formatGenericUSD(genericPrice.priceUSD)
        : "Sin precio genérico";

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (readOnly) {
      // Only the generic price can change here (e.g. a shared reference model): set it without saving the model.
      const generic = genericPriceUpdate(genericDraft, genericPrice, genericAllowed);
      if (!generic.ok) {
        setGenericError(generic.error);
        setSections((previous) => ({ ...previous, generic: true }));
        return;
      }
      if (generic.priceUSD !== null && editingItem.id && !useSimulationStore.getState().setGenericPrice(editingItem.id, generic.priceUSD, "manual")) {
        setGenericError("No se pudo guardar. Revisa tus permisos.");
        return;
      }
      setGenericDraft(null);
      return;
    }
    const pending = resolvePendingOffer(prices, offerEditing, new Date().toISOString());
    if (!pending.ok) {
      setOfferEditing((previous) => (previous ? { ...previous, error: pending.error } : previous));
      setSections((previous) => ({ ...previous, prices: true }));
      return;
    }
    const generic = genericPriceUpdate(genericDraft, genericPrice, genericAllowed);
    if (!generic.ok) {
      setGenericError(generic.error);
      setSections((previous) => ({ ...previous, generic: true }));
      return;
    }
    const committed = pending.prices !== prices;
    if (committed) {
      setPrices(pending.prices);
      setOfferEditing(null);
    }
    handleSaveEditor(event, { ...(committed ? { supplierPrices: pending.prices } : {}), genericPriceUSD: generic.priceUSD });
  };

  const numeric = (field: NumericField) => {
    const value = editingItem[field.key];
    const inputId = `${id}-${field.key}`;
    return (
      <div key={field.key} className="offer-field">
        <label htmlFor={inputId} className="text-[13px] font-semibold">
          {field.label}
          {field.required && " *"}
          {field.key === "maxPvPowerKW" && editingItem.maxPvPowerSource === "estimated" && <span className="font-normal text-[color:var(--sp-muted)]"> · estimado</span>}
        </label>
        <input
          id={inputId}
          type="number"
          inputMode="decimal"
          step={field.step}
          aria-required={field.required || undefined}
          disabled={readOnly}
          placeholder={field.placeholder}
          value={typeof value === "number" && Number.isFinite(value) ? value : ""}
          onChange={(event) => {
            const raw = event.target.value;
            const parsed = field.integer ? parseInt(raw, 10) : parseFloat(raw);
            patch({ [field.key]: raw === "" || !Number.isFinite(parsed) ? undefined : parsed, ...(field.key === "maxPvPowerKW" ? { maxPvPowerSource: undefined } : {}) });
          }}
        />
      </div>
    );
  };

  const title = isNewItem ? "Agregar equipo" : readOnly ? "Consultar equipo" : "Editar equipo";
  return (
    <div className="mobile-sheet-backdrop fixed inset-0 z-[130] flex items-center justify-center bg-black/60 p-4">
      <div
        ref={editorRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${id}-title`}
        data-theme={isDark ? "dark" : "light"}
        className="mobile-sheet suppliers-workspace flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-[var(--sp-line)] bg-[var(--sp-bg)] shadow-2xl animate-in fade-in zoom-in-95 duration-150"
      >
        <div className="mobile-sheet-head flex shrink-0 items-start justify-between gap-3 border-b border-[var(--sp-line)] px-5 py-4">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <h2 id={`${id}-title`} className="text-[17px] font-semibold">{title}</h2>
              {reason && (
                <span className="inline-flex items-center gap-1 text-[12px] text-[color:var(--sp-muted)]">
                  Solo lectura
                  <InfoTip text={reason} label="Solo lectura" />
                </span>
              )}
            </div>
            <p className="mobile-hide text-[13px]">Modelo, datos técnicos, precios y archivos del catálogo.</p>
          </div>
          <button type="button" aria-label="Cerrar editor" title="Cerrar" onClick={close} className="mobile-icon-button supplier-icon">
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        <form id="equipment-editor-form" noValidate onSubmit={submit} className="mobile-sheet-body flex-1 space-y-6 overflow-y-auto px-5 pb-2 pt-5">
          {feedbackMessage?.type === "error" && (
            <p role="alert" className="rounded-lg border border-[var(--sp-danger)] px-3 py-2 text-[13px] !text-[color:var(--sp-danger)]">
              {feedbackMessage.text}
            </p>
          )}

          <section aria-labelledby={`${id}-model`} className="space-y-4">
            <h3 id={`${id}-model`} className="text-[15px] font-semibold">Tipo y modelo</h3>
            <fieldset className="offer-field offer-currency" disabled={readOnly}>
              <legend className="mb-1.5">Tipo de equipo</legend>
              <div role="radiogroup" aria-label="Tipo de equipo">
                {TYPES.map(({ value, label, Icon }) => (
                  <button
                    key={value}
                    type="button"
                    role="radio"
                    aria-checked={type === value}
                    data-active={type === value ? "true" : undefined}
                    onClick={() => patch({ type: value })}
                    className="inline-flex items-center justify-center gap-1.5"
                  >
                    <Icon size={15} aria-hidden="true" />
                    {label}
                  </button>
                ))}
              </div>
            </fieldset>
            <div className="grid gap-x-4 gap-y-3.5 sm:grid-cols-3">
              <div className="offer-field">
                <label htmlFor={`${id}-brand`} className="text-[13px] font-semibold">Marca *</label>
                <input
                  id={`${id}-brand`}
                  data-autofocus={readOnly ? undefined : ""}
                  aria-required="true"
                  list={`${id}-brands`}
                  maxLength={120}
                  disabled={readOnly}
                  placeholder="Ej. Canadian Solar"
                  value={editingItem.brand || ""}
                  onChange={(event) => patch({ brand: event.target.value })}
                />
                <datalist id={`${id}-brands`}>
                  {allUniqueBrands.map((brand) => <option key={brand} value={brand} />)}
                </datalist>
              </div>
              <div className="offer-field">
                <label htmlFor={`${id}-series`} className="text-[13px] font-semibold">Modelo o serie</label>
                <input id={`${id}-series`} maxLength={160} disabled={readOnly} placeholder="Ej. CS6.1-72TB" value={editingItem.modelSeries || ""} onChange={(event) => patch({ modelSeries: event.target.value })} />
              </div>
              <div className="offer-field">
                <label htmlFor={`${id}-category`} className="text-[13px] font-semibold">Categoría</label>
                <input id={`${id}-category`} maxLength={160} disabled={readOnly} placeholder="Ej. Bifacial N-Type TOPCon" value={editingItem.category || ""} onChange={(event) => patch({ category: event.target.value })} />
              </div>
              <div className="offer-field sm:col-span-3">
                <span className="flex items-center gap-1">
                  <label htmlFor={`${id}-name`} className="text-[13px] font-semibold">Nombre en el selector *</label>
                  <InfoTip label="Sobre el nombre en el selector" text="Es el nombre que se elige en las propuestas. Se completa solo con la marca, el modelo y la potencia mientras no lo cambies a mano." />
                </span>
                <input
                  id={`${id}-name`}
                  aria-required="true"
                  maxLength={200}
                  disabled={readOnly}
                  placeholder="Se completa con la marca, el modelo y la potencia"
                  value={editingItem.displayName || ""}
                  onChange={(event) => patch({ displayName: event.target.value })}
                />
                {showSuggestion && (
                  <span className="flex flex-wrap items-baseline gap-x-2 !text-[12px] !font-normal text-[color:var(--sp-muted)]">
                    <button type="button" className="offers-link text-[12px]" onClick={() => patch({ displayName: suggestion })}>Usar nombre sugerido</button>
                    <span className="[overflow-wrap:anywhere]">{suggestion}</span>
                  </span>
                )}
              </div>
            </div>
          </section>

          <section aria-labelledby={`${id}-technical`} className="space-y-4">
            <h3 id={`${id}-technical`} className="text-[15px] font-semibold">Datos técnicos</h3>
            <div className="grid grid-cols-2 gap-x-4 gap-y-3.5 sm:grid-cols-4">
              {TECHNICAL[type].map(numeric)}
              {type === "battery" && (
                <div className="offer-field">
                  <label htmlFor={`${id}-chemistry`} className="text-[13px] font-semibold">Química de celdas</label>
                  <input id={`${id}-chemistry`} maxLength={80} disabled={readOnly} placeholder="LFP (LiFePO4)" value={editingItem.chemistry || ""} onChange={(event) => patch({ chemistry: event.target.value })} />
                </div>
              )}
            </div>
          </section>

          <div>
            <Collapsible title="Precios (opcional)" summary={offersSummary(prices)} open={sections.prices} onToggle={toggle("prices")}>
              <EquipmentOffersEditor
                prices={prices}
                onChange={setPrices}
                editing={offerEditing}
                onEditingChange={setOfferEditing}
                supplierNames={supplierNames}
                defaultRate={defaultRate}
                disabled={readOnly || assetBusy}
              />
            </Collapsible>
            {genericPrice !== undefined && (
              <Collapsible title="Precio genérico (opcional)" summary={genericSummary} open={sections.generic} onToggle={toggle("generic")}>
                <div data-generic-price className="space-y-3">
                  <p className="text-[13px]">
                    {genericPrice ? `Vigente: ${formatGenericUSD(genericPrice.priceUSD)} · ${formatGenericDate(genericPrice.observedAt)}` : "Sin precio genérico."}
                  </p>
                  {genericAllowed && (
                    <div className="offer-field max-w-[260px]">
                      <span className="flex items-center gap-1">
                        <label htmlFor={`${id}-generic`} className="text-[13px] font-semibold">Precio genérico (US$)</label>
                        <InfoTip
                          label="Sobre el precio genérico"
                          text="Precio de referencia sin proveedor. Las propuestas lo usan solo si el equipo no tiene una oferta disponible. Se fija al guardar el equipo; para quitarlo, usa «Precios» en el catálogo."
                        />
                      </span>
                      <input
                        id={`${id}-generic`}
                        type="number"
                        inputMode="decimal"
                        min="0.01"
                        step="0.01"
                        placeholder="0.00"
                        value={genericValue}
                        aria-invalid={genericError ? true : undefined}
                        aria-describedby={genericError ? `${id}-generic-error` : undefined}
                        onChange={(event) => { setGenericDraft(event.target.value); setGenericError(""); }}
                      />
                    </div>
                  )}
                  {genericError && <p id={`${id}-generic-error`} role="alert" className="text-[13px] !text-[color:var(--sp-danger)]">{genericError}</p>}
                </div>
              </Collapsible>
            )}
            <Collapsible title="Ficha técnica e imágenes (opcional)" summary={assetsSummary(editingItem)} open={sections.assets} onToggle={toggle("assets")}>
              <EquipmentAssetsEditor item={editingItem} onChange={(values) => setEditingItem((previous) => (previous ? { ...previous, ...values } : previous))} disabled={readOnly} onBusy={setAssetBusy} />
            </Collapsible>
          </div>
        </form>

        <div className="mobile-sheet-foot flex shrink-0 items-center justify-end gap-2 border-t border-[var(--sp-line)] px-5 py-3.5">
          {readOnly ? (
            <>
              <button type="button" onClick={close} className="supplier-button">Cerrar</button>
              {genericAllowed && genericPrice !== undefined && (
                <button type="submit" form="equipment-editor-form" disabled={!genericPending.ok || genericPending.priceUSD === null} className="supplier-button supplier-primary">Guardar precio genérico</button>
              )}
            </>
          ) : (
            <>
              <button type="button" onClick={close} className="supplier-button">Cancelar</button>
              <button type="submit" form="equipment-editor-form" disabled={assetBusy} className="supplier-button supplier-primary">{isNewItem ? "Agregar equipo" : "Guardar cambios"}</button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
