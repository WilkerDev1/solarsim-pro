import { canWrite } from '../../../shared/permissions';
import { assumptionFields } from '../../../shared/assumptions';
import React, { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  Building2,
  Search,
  Plus,
  Trash2,
  Pencil,
  X,
  Package,
  Sparkles,
} from "lucide-react";
import { useSimulationStore } from "../../store/useSimulationStore";
import { useShallow } from 'zustand/react/shallow';
import type {
  EquipmentSupplierPrice,
  SolarEquipmentItem,
} from "../../types/equipment";
import type { SimulationStore } from "../../store/types";
import { contentEqual } from "../../store/sync/projectDifferences";
import {
  STOCK_LABELS,
  offerKey,
  planSupplierOfferUpdates,
  type OfferReference,
  type StockStatus,
} from "../../utils/supplierOfferUpdates";
import {
  buildOffer,
  draftFromOffer,
  readOnlyReason,
  validateOfferDraft,
  type OfferDraft,
  type OfferValidation,
} from "../../features/equipmentPrices/offerForm";
import { SupplierOfferRow } from "./suppliers/SupplierOfferRow";
import { OfferFields } from "./equipment/OfferFields";
import { GenericPriceSuggestion } from "./equipment/GenericPrice";
import { genericSuggestionFor, type GenericSuggestion } from "../../store/slices/equipmentPriceSlice";
import { InfoTip } from "../simulator/params/ui/InfoTip";
import "./suppliers/suppliers.css";

type Props = { isDark: boolean };
type Offer = { equipment: SolarEquipmentItem; price: EquipmentSupplierPrice };
type DraftError = Extract<OfferValidation, { ok: false }>;
type LockState = Pick<SimulationStore, 'syncSettings' | 'equipmentConflicts'>;
const normalized = (name: string) => name.trim().toLocaleLowerCase("es");
const STOCK_OPTIONS = Object.entries(STOCK_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>);
const store = () => useSimulationStore.getState();
const findOffer = (equipmentId: string, offerId: string) =>
  store().equipmentCatalog.find((item) => item.id === equipmentId)?.supplierPrices?.find((price) => price.id === offerId);

/**
 * Por qué la cuenta no puede cambiar estas ofertas (texto para un ⓘ), o `null` si puede. Sin equipo responde por la
 * cuenta (rol); con equipo añade organización, servidor, conflicto y equipos de referencia (`readOnlyReason`).
 */
export function offerLockReason(state: LockState, item?: SolarEquipmentItem): string | null {
  const reason = readOnlyReason(state, item ?? { id: "" });
  if (reason) return reason;
  // Without an account (local mode) everything is writable; `readOnlyReason` already covers every signed-in case.
  return canWrite(state.syncSettings.currentUser) ? null : "Tu cuenta no puede modificar ofertas.";
}

/** El formulario de oferta no pasó la validación compartida (`validateOfferDraft`). */
export class OfferDraftError extends Error {
  constructor(readonly validation: DraftError) {
    super(validation.error);
  }
}

/** Texto del diálogo «Eliminar proveedor»: cuántas ofertas y de cuántos equipos. */
export function supplierRemovalText(offers: number, equipment: number): string {
  return `Se ${offers === 1 ? "eliminará" : "eliminarán"} ${offers} ${offers === 1 ? "oferta" : "ofertas"} de ${equipment} ${equipment === 1 ? "equipo" : "equipos"}.`;
}

/**
 * Guarda UNA oferta editada (edición rápida del precio o formulario completo). Falla si no hay permiso o si la oferta
 * cambió desde que se abrió la edición. Devuelve la sugerencia de precio genérico de la Regla 1 (ADR 0006), si toca.
 */
export function commitOfferEdit(reference: OfferReference, baseline: EquipmentSupplierPrice, next: EquipmentSupplierPrice): GenericSuggestion | null {
  const state = store();
  const item = state.equipmentCatalog.find((entry) => entry.id === reference.equipmentId);
  const latest = item?.supplierPrices?.find((offer) => offer.id === reference.offerId);
  if (!item || !latest) throw new Error("La oferta ya no está disponible para editar.");
  const lock = offerLockReason(state, item);
  if (lock) throw new Error(lock);
  if (!contentEqual(latest, baseline))
    throw new Error("La oferta cambió mientras la editabas. Cancela y revisa los valores actuales.");
  const supplierPrice = { ...next, id: reference.offerId };
  const recorded = state.batchUpdateSupplierPrices([{ equipmentId: reference.equipmentId, supplierPrice }]);
  if (!contentEqual(findOffer(reference.equipmentId, reference.offerId), supplierPrice))
    throw new Error("No se confirmó el guardado de la oferta.");
  return genericSuggestionFor(store(), recorded);
}

/** Cambia la disponibilidad de una o varias ofertas (`planSupplierOfferUpdates`). En lote nunca sugiere un genérico. */
export function applyOfferStock(references: OfferReference[], stockStatus: StockStatus): void {
  if (!references.length) throw new Error("Selecciona al menos una oferta.");
  const state = store();
  for (const reference of references) {
    const item = state.equipmentCatalog.find((entry) => entry.id === reference.equipmentId);
    if (!item) throw new Error("Una oferta cambió o fue eliminada. Revisa la selección e inténtalo de nuevo.");
    const lock = offerLockReason(state, item);
    if (lock) throw new Error(lock);
  }
  const updates = planSupplierOfferUpdates(state.equipmentCatalog, references, { stockStatus });
  state.batchUpdateSupplierPrices(updates);
  if (!updates.every((update) => contentEqual(findOffer(update.equipmentId, update.supplierPrice.id), update.supplierPrice)))
    throw new Error("No se confirmó el guardado local. Revisa los permisos y vuelve a intentarlo.");
}

/** Agrega la oferta del borrador a un equipo (el proveedor va en `draft.supplierName`). Devuelve la sugerencia de genérico. */
export function addSupplierOffer(equipmentId: string, draft: OfferDraft): GenericSuggestion | null {
  const state = store();
  const item = state.equipmentCatalog.find((entry) => entry.id === equipmentId);
  if (!item) throw new Error("Elige el equipo de la oferta.");
  const lock = offerLockReason(state, item);
  if (lock) throw new Error(lock);
  const check = validateOfferDraft(draft, item.supplierPrices ?? []);
  if (!check.ok) throw new OfferDraftError(check);
  const id = `sp-${crypto.randomUUID()}`;
  const recorded = state.addOrUpdateSupplierPrice(equipmentId, { ...buildOffer(draft, undefined, new Date().toISOString()), id });
  if (!findOffer(equipmentId, id)) throw new Error("No se pudo guardar la oferta.");
  return genericSuggestionFor(store(), recorded);
}

export function SupplierManagerSection(props: Props) {
  const { workspaceScope, sessionGeneration, syncSettings } =
    useSimulationStore(useShallow((s) => ({ workspaceScope: s.workspaceScope, sessionGeneration: s.sessionGeneration, syncSettings: s.syncSettings })));
  return (
    <SupplierWorkspace
      key={`${workspaceScope}|${sessionGeneration}|${syncSettings.currentUser?.id || "local"}`}
      {...props}
    />
  );
}

/** Selector de equipo buscable: el campo «Equipo» del formulario (sustituye al de proveedor en `OfferFields`). */
function EquipmentPicker({ items, value, onChange, error }: { items: SolarEquipmentItem[]; value: string; onChange: (id: string) => void; error: string | null }) {
  const id = useId();
  const [search, setSearch] = useState("");
  const term = normalized(search);
  const matches = items.filter((item) => !term || normalized(`${item.displayName} ${item.brand} ${item.modelSeries ?? ""}`).includes(term));
  const chosen = items.find((item) => item.id === value);
  const options = chosen && !matches.includes(chosen) ? [chosen, ...matches] : matches;
  return (
    <div className="offer-field offer-field-wide supplier-picker">
      <span id={`${id}-label`}>Equipo</span>
      <div className="supplier-picker-controls">
        <label className="supplier-search">
          <Search size={16} aria-hidden="true" />
          <input
            type="search"
            aria-label="Buscar equipo"
            placeholder="Buscar por nombre o marca…"
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              const next = normalized(event.target.value);
              const found = items.filter((item) => !next || normalized(`${item.displayName} ${item.brand} ${item.modelSeries ?? ""}`).includes(next));
              if (found.length === 1) onChange(found[0].id);
            }}
          />
        </label>
        <select
          aria-labelledby={`${id}-label`}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${id}-error` : undefined}
          value={value}
          onChange={(event) => onChange(event.target.value)}
        >
          <option value="">
            {!items.length ? "No hay equipos disponibles" : matches.length ? `Elige un equipo (${matches.length})` : "Ningún equipo coincide"}
          </option>
          {options.map((item) => (
            <option key={item.id} value={item.id}>
              {item.displayName}
            </option>
          ))}
        </select>
      </div>
      {error && (
        <small id={`${id}-error`} role="alert" className="offer-error">
          {error}
        </small>
      )}
    </div>
  );
}

function SupplierWorkspace({ isDark }: Props) {
  const { equipmentCatalog, equipmentChanges, syncSettings, equipmentConflicts, defaultRate } = useSimulationStore(useShallow((s) => ({
    equipmentCatalog: s.equipmentCatalog,
    equipmentChanges: s.equipmentChanges,
    syncSettings: s.syncSettings,
    equipmentConflicts: s.equipmentConflicts,
    defaultRate: assumptionFields(undefined, s.defaultSimulationSettings).specs.dopExchangeRate,
  })));
  const lockState: LockState = { syncSettings, equipmentConflicts };
  const lockOf = (item?: SolarEquipmentItem) => offerLockReason(lockState, item);
  const [supplier, setSupplier] = useState("");
  const [supplierQuery, setSupplierQuery] = useState("");
  const [query, setQuery] = useState("");
  const [brand, setBrand] = useState("all");
  const [type, setType] = useState("all");
  const [stock, setStock] = useState("all");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkStock, setBulkStock] = useState<StockStatus>("in_stock");
  const [feedback, setFeedback] = useState<{ error: boolean; text: string } | null>(null);
  // Rule 1 (ADR 0006): at most one suggestion, from the latest save of ONE offer; it replaces that save's message.
  const [suggestion, setSuggestion] = useState<GenericSuggestion | null>(null);
  const [form, setForm] = useState<"new" | "add" | "rename" | null>(null);
  const [formName, setFormName] = useState("");
  const [formEquipment, setFormEquipment] = useState("");
  const [draft, setDraft] = useState<OfferDraft>(() => draftFromOffer(undefined, defaultRate));
  const [draftError, setDraftError] = useState<DraftError | null>(null);
  const [subjectError, setSubjectError] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ reference: OfferReference; baseline: EquipmentSupplierPrice; draft: OfferDraft; error: DraftError | null } | null>(null);
  const [confirmation, setConfirmation] = useState<{ title: string; name: string; text: string; action: string; reference?: OfferReference } | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const selectAll = useRef<HTMLInputElement>(null);
  const groups = useMemo(() => {
    const map = new Map<string, { name: string; offers: Offer[] }>();
    equipmentCatalog.forEach((equipment) =>
      equipment.supplierPrices?.forEach((price) => {
        const key = normalized(price.supplierName);
        if (!key) return;
        if (!map.has(key))
          map.set(key, { name: price.supplierName.trim(), offers: [] });
        map.get(key)!.offers.push({ equipment, price });
      }),
    );
    return [...map.entries()].sort((a, b) =>
      a[1].name.localeCompare(b[1].name, "es"),
    );
  }, [equipmentCatalog]);
  const activeKey = groups.some(([key]) => key === supplier)
    ? supplier
    : groups[0]?.[0] || "";
  const active = groups.find(([key]) => key === activeKey)?.[1];
  const offers = active?.offers || [];
  const brands = [...new Set(offers.map(({ equipment }) => equipment.brand || "Sin marca"))].sort();
  const visible = offers.filter(
    ({ equipment, price }) =>
      (brand === "all" || (equipment.brand || "Sin marca") === brand) &&
      (type === "all" || equipment.type === type) &&
      (stock === "all" || (price.stockStatus || "consult") === stock) &&
      (!query.trim() ||
        normalized(
          `${equipment.displayName} ${equipment.brand} ${price.sku || ""}`,
        ).includes(normalized(query))),
  );
  const references = visible.filter(({ equipment }) => !lockOf(equipment)).map(({ equipment, price }) => ({ equipmentId: equipment.id, offerId: price.id }));
  const selectedReferences = references.filter((reference) => selected.has(offerKey(reference)));
  const allSelected = references.length > 0 && selectedReferences.length === references.length;
  const accountLock = lockOf();
  const canEdit = !accountLock;
  const pending = offers.some(({ equipment }) => equipmentChanges[equipment.id]);
  const equipmentCount = new Set(offers.map(({ equipment }) => equipment.id)).size;
  const inStock = offers.filter(({ price }) => price.stockStatus === "in_stock").length;
  useEffect(() => {
    setSelected(new Set());
  }, [activeKey, query, brand, type, stock]);
  useEffect(() => {
    if (selectAll.current) selectAll.current.indeterminate = selectedReferences.length > 0 && !allSelected;
  }, [selectedReferences.length, allSelected]);
  useEffect(() => {
    if (confirmation) dialog.current?.showModal();
    else dialog.current?.close();
  }, [confirmation]);
  const fail = (error: unknown) => {
    setSuggestion(null);
    setFeedback({ error: true, text: error instanceof Error ? error.message : "No se pudieron guardar los cambios." });
  };
  /** Tras guardar UNA oferta: la sugerencia de genérico sustituye al aviso de guardado. */
  const saved = (offered: GenericSuggestion | null, text: string) => {
    setSuggestion(offered);
    setFeedback(offered ? null : { error: false, text });
  };
  function resetFilters() {
    setQuery("");
    setBrand("all");
    setType("all");
    setStock("all");
  }
  function openForm(mode: "new" | "add" | "rename") {
    setForm(mode);
    setEditing(null);
    setFormName(mode === "rename" ? active?.name || "" : "");
    setFormEquipment("");
    setDraft(draftFromOffer(undefined, defaultRate));
    setDraftError(null);
    setSubjectError(null);
    setFeedback(null);
    setSuggestion(null);
  }
  function startEdit(reference: OfferReference) {
    const offer = findOffer(reference.equipmentId, reference.offerId);
    if (!offer) return;
    setForm(null);
    setEditing({ reference, baseline: offer, draft: draftFromOffer(offer, defaultRate), error: null });
  }
  function saveEdit(event: React.FormEvent) {
    event.preventDefault();
    if (!editing) return;
    const { reference, baseline } = editing;
    const item = store().equipmentCatalog.find((entry) => entry.id === reference.equipmentId);
    const check = validateOfferDraft(editing.draft, item?.supplierPrices ?? [], reference.offerId);
    if (!check.ok) {
      setEditing({ ...editing, error: check });
      return;
    }
    const next = buildOffer(editing.draft, baseline, new Date().toISOString());
    if (contentEqual({ ...next, updatedAt: baseline.updatedAt }, baseline)) {
      setEditing(null);
      return;
    }
    try {
      saved(commitOfferEdit(reference, baseline, next), "Oferta guardada en este equipo; se enviará al sincronizar.");
      setEditing(null);
    } catch (error) {
      fail(error);
    }
  }
  function submitForm(event: React.FormEvent) {
    event.preventDefault();
    if (!canEdit) return;
    if (form === "rename") {
      const next = formName.trim();
      if (!next || !active) return;
      if (groups.some(([key]) => key === normalized(next) && key !== activeKey)) {
        fail(new Error("Ya existe un proveedor con ese nombre. Elige uno diferente."));
        return;
      }
      if (offers.some(({ equipment }) => lockOf(equipment))) {
        fail(new Error("No puedes renombrar ofertas de otra organización."));
        return;
      }
      store().renameSupplier(active.name, next);
      setSupplier(normalized(next));
      setForm(null);
      setSuggestion(null);
      setFeedback({ error: false, text: "Proveedor renombrado en este equipo; se enviará al sincronizar." });
      return;
    }
    const name = form === "new" ? formName.trim() : active?.name || "";
    const offerDraft = { ...draft, supplierName: name };
    if (form === "new" && name && groups.some(([key]) => key === normalized(name))) {
      setDraftError({ ok: false, field: "supplierName", error: "Ese proveedor ya existe. Selecciónalo y agrega una oferta." });
      return;
    }
    if (!formEquipment) {
      setSubjectError("Elige el equipo de la oferta.");
      return;
    }
    try {
      const offered = addSupplierOffer(formEquipment, offerDraft);
      setSupplier(normalized(name));
      resetFilters();
      setForm(null);
      setSelected(new Set());
      saved(offered, form === "new" ? "Proveedor creado con su primera oferta; se enviará al sincronizar." : "Oferta agregada en este equipo; se enviará al sincronizar.");
    } catch (error) {
      if (error instanceof OfferDraftError) setDraftError(error.validation);
      else fail(error);
    }
  }
  function confirmRemoval() {
    const current = store();
    if (!confirmation || !canEdit) return;
    if (confirmation.reference) {
      const ref = confirmation.reference;
      const lock = lockOf(current.equipmentCatalog.find((item) => item.id === ref.equipmentId));
      if (lock) {
        fail(new Error(lock));
        setConfirmation(null);
        return;
      }
      current.removeSupplierPrice(ref.equipmentId, ref.offerId);
      if (editing && offerKey(editing.reference) === offerKey(ref)) setEditing(null);
    } else {
      const affected = current.equipmentCatalog.filter((item) =>
        item.supplierPrices?.some(
          (price) => normalized(price.supplierName) === normalized(confirmation.name),
        ),
      );
      if (affected.some((item) => lockOf(item))) {
        fail(new Error("No puedes eliminar ofertas de otra organización."));
        setConfirmation(null);
        return;
      }
      current.deleteSupplier(confirmation.name);
      setEditing(null);
    }
    setConfirmation(null);
    setSelected(new Set());
    setSuggestion(null);
    setFeedback({
      error: false,
      text: confirmation.reference
        ? "Oferta eliminada. El equipo y las propuestas se conservan."
        : "Proveedor eliminado. Los equipos y las propuestas se conservan.",
    });
  }
  const availableEquipment = equipmentCatalog.filter(
    (item) =>
      !lockOf(item) &&
      (form === "new" ||
        !item.supplierPrices?.some(
          (price) => normalized(price.supplierName) === activeKey,
        )),
  );
  const supplierNames = groups.map(([, group]) => group.name);
  const editor = editing && (() => {
    const item = equipmentCatalog.find((entry) => entry.id === editing.reference.equipmentId);
    return (
      <form
        className="supplier-offer-editor"
        noValidate
        aria-label={`Editar oferta de ${item?.displayName ?? ""}`}
        onSubmit={saveEdit}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.stopPropagation();
            setEditing(null);
          }
        }}
      >
        <OfferFields
          draft={editing.draft}
          onChange={(next) => setEditing({ ...editing, draft: next, error: null })}
          supplierNames={supplierNames}
          subjectField={
            <p className="offer-field-wide supplier-editor-title">
              Oferta de <strong>{editing.baseline.supplierName}</strong> para <strong>{item?.displayName}</strong>
            </p>
          }
          error={editing.error}
          disabled={!canEdit}
          autoFocus
        />
        <div className="supplier-form-actions">
          <button type="button" className="supplier-button" onClick={() => setEditing(null)}>
            Cancelar
          </button>
          <button className="supplier-button supplier-primary" disabled={!canEdit}>
            Guardar cambios
          </button>
        </div>
      </form>
    );
  })();
  return (
    <section
      className="suppliers-workspace"
      data-theme={isDark ? "dark" : "light"}
      aria-label="Administración de proveedores"
    >
      <header className="suppliers-heading">
        <div>
          <h4>Proveedores y ofertas</h4>
          <p>Precios de compra y disponibilidad de cada proveedor.</p>
        </div>
      </header>
      {(feedback || suggestion) && (
      <div className="supplier-notices">
      {feedback && (
        <div
          className={`supplier-feedback ${feedback.error ? "supplier-error" : ""}`}
          role={feedback.error ? "alert" : "status"}
        >
          <span>{feedback.text}</span>
          <button
            type="button"
            className="supplier-icon"
            aria-label="Cerrar aviso"
            onClick={() => setFeedback(null)}
          >
            <X size={14} />
          </button>
        </div>
      )}
      {suggestion && (
        <GenericPriceSuggestion
          suggestion={suggestion}
          onDismiss={() => setSuggestion(null)}
        />
      )}
      </div>
      )}
      <div className="suppliers-layout">
        <aside className="supplier-directory" aria-label="Proveedores">
          <div className="supplier-directory-heading">
            <span>Proveedores <span className="supplier-count">{groups.length}</span></span>
          </div>
          <label className="supplier-search">
            <Search size={16} />
            <input
              aria-label="Buscar proveedor"
              placeholder="Buscar proveedor…"
              value={supplierQuery}
              onChange={(event) => setSupplierQuery(event.target.value)}
            />
          </label>
          <nav>
            {groups
              .filter(([, group]) =>
                normalized(group.name).includes(normalized(supplierQuery)),
              )
              .map(([key, group]) => (
                <button
                  key={key}
                  type="button"
                  className="supplier-directory-item"
                  aria-current={activeKey === key ? "true" : undefined}
                  onClick={() => {
                    setSupplier(key);
                    setForm(null);
                    setEditing(null);
                    resetFilters();
                    setFeedback(null);
                  }}
                >
                  <Building2 size={18} />
                  <span>
                    <strong>{group.name}</strong>
                    <small>{group.offers.length} {group.offers.length === 1 ? "equipo cotizado" : "equipos cotizados"}</small>
                  </span>
                </button>
              ))}
          </nav>
          {!groups.length && (
            <p className="supplier-directory-empty">
              Registra un proveedor con su primera oferta.
            </p>
          )}
          {!!groups.length &&
            !groups.some(([, group]) =>
              normalized(group.name).includes(normalized(supplierQuery)),
            ) && (
              <p className="supplier-directory-empty">
                No hay proveedores con ese nombre.
              </p>
            )}
          <button
            type="button"
            className="supplier-button supplier-create"
            disabled={!canEdit}
            onClick={() => openForm("new")}
          >
            <Plus size={16} />
            Nuevo proveedor
          </button>
        </aside>
        <div className="supplier-content">
          {active && (
            <header className="supplier-content-heading">
              <div className="supplier-title">
                <h5>{active.name}</h5>
                <p>
                  {equipmentCount} {equipmentCount === 1 ? "equipo" : "equipos"} · {inStock} en stock
                  {pending ? " · Cambios locales pendientes" : ""}
                </p>
                <div className="supplier-title-actions">
                  <button
                    type="button"
                    className="supplier-text-button"
                    disabled={!canEdit}
                    onClick={() => openForm("rename")}
                  >
                    <Pencil size={14} aria-hidden="true" />
                    Renombrar
                  </button>
                  <button
                    type="button"
                    className="supplier-text-button supplier-danger"
                    disabled={!canEdit}
                    onClick={() => {
                      const affected = equipmentCatalog.filter((item) =>
                        item.supplierPrices?.some((price) => normalized(price.supplierName) === activeKey),
                      );
                      const count = affected.reduce((total, item) => total + (item.supplierPrices ?? []).filter((price) => normalized(price.supplierName) === activeKey).length, 0);
                      setConfirmation({
                        title: "¿Eliminar proveedor?",
                        name: active.name,
                        text: supplierRemovalText(count, affected.length),
                        action: "Eliminar proveedor",
                      });
                    }}
                  >
                    <Trash2 size={14} aria-hidden="true" />
                    Eliminar proveedor
                  </button>
                </div>
              </div>
              <div className="supplier-heading-actions">
                {accountLock && (
                  <span className="supplier-readonly">
                    Solo lectura
                    <InfoTip label="Por qué es solo lectura" text={accountLock} />
                  </span>
                )}
                <button
                  type="button"
                  className="supplier-button"
                  disabled={!canEdit}
                  onClick={() => store().openAIPriceCatalogModal()}
                >
                  <Sparkles size={15} aria-hidden="true" />
                  Importar lista de precios
                </button>
                <button
                  type="button"
                  className="supplier-button supplier-primary"
                  disabled={!canEdit}
                  onClick={() => openForm("add")}
                >
                  <Plus size={16} aria-hidden="true" />
                  Agregar oferta
                </button>
              </div>
            </header>
          )}
          {form && (
            <form className="supplier-form" noValidate onSubmit={submitForm} onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.stopPropagation();
                setForm(null);
              }
            }}>
              <div className="supplier-form-heading">
                <h5>
                  {form === "new"
                    ? "Nuevo proveedor"
                    : form === "rename"
                      ? "Renombrar proveedor"
                      : `Agregar oferta de ${active?.name}`}
                </h5>
                <button
                  type="button"
                  className="supplier-icon"
                  onClick={() => setForm(null)}
                  aria-label="Cerrar formulario"
                >
                  <X size={18} />
                </button>
              </div>
              {form !== "add" && (
                <label className="offer-field supplier-name-field">
                  <span>Nombre del proveedor</span>
                  <input
                    autoFocus
                    required
                    maxLength={160}
                    value={formName}
                    aria-invalid={form === "new" && draftError?.field === "supplierName" ? true : undefined}
                    onChange={(event) => {
                      setFormName(event.target.value);
                      if (draftError?.field === "supplierName") setDraftError(null);
                    }}
                  />
                </label>
              )}
              {form !== "rename" && (
                <OfferFields
                  draft={draft}
                  onChange={(next) => {
                    setDraft(next);
                    setDraftError(null);
                  }}
                  supplierNames={supplierNames}
                  subjectField={
                    <EquipmentPicker
                      items={availableEquipment}
                      value={formEquipment}
                      onChange={(id) => {
                        setFormEquipment(id);
                        setSubjectError(null);
                      }}
                      error={subjectError}
                    />
                  }
                  error={draftError}
                  onEditExisting={(offerId) => {
                    const reference = { equipmentId: formEquipment, offerId };
                    setSupplier(activeKey);
                    resetFilters();
                    startEdit(reference);
                  }}
                  disabled={!canEdit}
                />
              )}
              {form !== "rename" && !availableEquipment.length && (
                <p className="supplier-form-note">
                  No hay equipos disponibles: todos tienen ya una oferta de este proveedor o son de solo lectura.
                </p>
              )}
              <div className="supplier-form-actions">
                <button
                  type="button"
                  className="supplier-button"
                  onClick={() => setForm(null)}
                >
                  Cancelar
                </button>
                <button
                  className="supplier-button supplier-primary"
                  disabled={
                    !canEdit ||
                    (form !== "rename" && !availableEquipment.length)
                  }
                >
                  {form === "rename" ? "Guardar nombre" : form === "new" ? "Crear proveedor" : "Agregar oferta"}
                </button>
              </div>
            </form>
          )}
          {active ? (
            <>
              <div className="supplier-filters">
                <label className="supplier-search">
                  <Search size={16} />
                  <input
                    aria-label="Buscar equipos del proveedor"
                    placeholder="Buscar equipo, marca o SKU…"
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                  />
                </label>
                <select
                  aria-label="Filtrar por tipo"
                  value={type}
                  onChange={(event) => setType(event.target.value)}
                >
                  <option value="all">Todos los tipos</option>
                  <option value="panel">Paneles</option>
                  <option value="inverter">Inversores</option>
                  <option value="battery">Baterías</option>
                </select>
                <select
                  aria-label="Filtrar por marca"
                  value={brand}
                  onChange={(event) => setBrand(event.target.value)}
                >
                  <option value="all">Todas las marcas</option>
                  {brands.map((name) => (
                    <option key={name}>{name}</option>
                  ))}
                </select>
                <select
                  aria-label="Filtrar por disponibilidad"
                  value={stock}
                  onChange={(event) => setStock(event.target.value)}
                >
                  <option value="all">Toda disponibilidad</option>
                  {STOCK_OPTIONS}
                </select>
              </div>
              <div
                className="supplier-bulk"
                data-active={selectedReferences.length > 0 || undefined}
              >
                {selectedReferences.length ? (
                  <>
                    <strong>{selectedReferences.length} {selectedReferences.length === 1 ? "seleccionado" : "seleccionados"}</strong>
                    <label>
                      <span className="sr-only">
                        Disponibilidad para la selección
                      </span>
                      <select
                        value={bulkStock}
                        onChange={(event) =>
                          setBulkStock(event.target.value as StockStatus)
                        }
                      >
                        {STOCK_OPTIONS}
                      </select>
                    </label>
                    <button
                      type="button"
                      className="supplier-button supplier-primary"
                      disabled={!canEdit}
                      onClick={() => {
                        try {
                          applyOfferStock(selectedReferences, bulkStock);
                          // Bulk changes never offer a generic price (ADR 0006).
                          setSuggestion(null);
                          setFeedback({ error: false, text: `Disponibilidad actualizada en ${selectedReferences.length} ofertas; se enviará al sincronizar.` });
                          setSelected(new Set());
                        } catch (error) {
                          fail(error);
                        }
                      }}
                    >
                      Aplicar a seleccionados
                    </button>
                    <button
                      type="button"
                      className="supplier-button"
                      onClick={() => setSelected(new Set())}
                    >
                      Deseleccionar
                    </button>
                  </>
                ) : (
                  <>
                    <span>{visible.length} de {offers.length} {offers.length === 1 ? "oferta" : "ofertas"}</span>
                    {canEdit && (
                      <span>
                        Clic en un precio para cambiarlo. Selecciona varias ofertas para cambiar su disponibilidad.
                      </span>
                    )}
                  </>
                )}
              </div>
              <div className="supplier-table-scroll">
                <table className="supplier-table">
                  <caption className="sr-only">
                    Ofertas de {active.name}. Precio por unidad en la moneda de la oferta y su equivalente en US$.
                  </caption>
                  <thead>
                    <tr>
                      <th>
                        <input
                          ref={selectAll}
                          type="checkbox"
                          aria-label="Seleccionar todas las ofertas visibles"
                          disabled={!canEdit || !references.length}
                          checked={allSelected}
                          onChange={() =>
                            setSelected(
                              allSelected
                                ? new Set()
                                : new Set(references.map(offerKey)),
                            )
                          }
                        />
                      </th>
                      <th>Equipo</th>
                      <th>Disponibilidad</th>
                      <th>Precio</th>
                      <th>Actualizada</th>
                      <th>
                        <span className="sr-only">Acciones</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {visible.map(({ equipment, price }) => {
                      const reference = {
                        equipmentId: equipment.id,
                        offerId: price.id,
                      };
                      const key = offerKey(reference);
                      const lock = lockOf(equipment);
                      const isEditing = !!editing && offerKey(editing.reference) === key;
                      return (
                        <SupplierOfferRow
                          key={key}
                          equipment={equipment}
                          offer={price}
                          selected={selected.has(key)}
                          locked={!!lock}
                          lockNote={lock && lock !== accountLock ? lock : null}
                          defaultRate={defaultRate}
                          editing={isEditing}
                          editor={isEditing ? editor : undefined}
                          onSelect={() =>
                            setSelected((previous) => {
                              const next = new Set(previous);
                              if (next.has(key)) next.delete(key);
                              else next.add(key);
                              return next;
                            })
                          }
                          onStock={(stockStatus) => {
                            try {
                              applyOfferStock([reference], stockStatus);
                              setSuggestion(null);
                              setFeedback({ error: false, text: "Disponibilidad actualizada; se enviará al sincronizar." });
                              return findOffer(reference.equipmentId, reference.offerId);
                            } catch (error) {
                              fail(error);
                              return undefined;
                            }
                          }}
                          onQuickSave={(baseline, next) => {
                            try {
                              saved(commitOfferEdit(reference, baseline, next), "Precio guardado en este equipo; se enviará al sincronizar.");
                              return null;
                            } catch (error) {
                              return error instanceof Error ? error.message : "No se pudo guardar el precio.";
                            }
                          }}
                          onEdit={() => (isEditing ? setEditing(null) : startEdit(reference))}
                          onRemove={() =>
                            setConfirmation({
                              title: "¿Eliminar la oferta?",
                              name: `${active.name} · ${equipment.displayName}`,
                              text: "Se eliminará esta oferta del catálogo.",
                              action: "Eliminar oferta",
                              reference,
                            })
                          }
                        />
                      );
                    })}
                  </tbody>
                </table>
              </div>
              {!visible.length && (
                <div className="supplier-empty">
                  <Package size={28} />
                  <h5>No hay ofertas con estos filtros</h5>
                  <p>
                    Prueba otra búsqueda o restablece los filtros del proveedor.
                  </p>
                  <button
                    type="button"
                    className="supplier-button"
                    onClick={resetFilters}
                  >
                    Restablecer filtros
                  </button>
                </div>
              )}
            </>
          ) : (
            !form && (
              <div className="supplier-empty">
                <Building2 size={32} />
                <h5>Organiza tus ofertas por proveedor</h5>
                <p>
                  Agrega la primera oferta para administrar precios y
                  disponibilidad desde aquí.
                </p>
                <button
                  type="button"
                  className="supplier-button supplier-primary"
                  disabled={!canEdit}
                  onClick={() => openForm("new")}
                >
                  <Plus size={16} />
                  Nuevo proveedor
                </button>
              </div>
            )
          )}
        </div>
      </div>
      <dialog
        ref={dialog}
        className="supplier-dialog"
        onCancel={() => setConfirmation(null)}
        onClose={() => setConfirmation(null)}
        aria-labelledby="supplier-removal-title"
      >
        <h4 id="supplier-removal-title">{confirmation?.title}</h4>
        <p>
          <strong>{confirmation?.name}</strong>
        </p>
        <p>
          {confirmation?.text} Los equipos y las propuestas existentes se conservan.
        </p>
        <div className="supplier-form-actions">
          <button
            type="button"
            className="supplier-button"
            autoFocus
            onClick={() => setConfirmation(null)}
          >
            Cancelar
          </button>
          <button
            type="button"
            className="supplier-button supplier-delete"
            onClick={confirmRemoval}
          >
            {confirmation?.action}
          </button>
        </div>
      </dialog>
    </section>
  );
}
