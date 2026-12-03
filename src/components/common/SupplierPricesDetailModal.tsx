// Ventana «Precios del equipo»: qué precio usan las propuestas y por qué, las ofertas de proveedores (con preferida),
// el precio genérico siempre a la vista y, en otra pestaña, el historial. Un solo formulario de oferta (OfferFields)
// con las mismas reglas que la vista Proveedores y el editor del equipo.
import { useEffect, useRef, useState } from "react";
import { X, Plus, Trash2, ArrowLeft, Sparkles, Building2, Star } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import { useSimulationStore } from "../../store/useSimulationStore";
import type { EquipmentSupplierPrice } from "../../types/equipment";
import { STOCK_LABELS } from "../../utils/supplierOfferUpdates";
import { canEditCommercial } from "../../features/proposals/commercial";
import { contentEqual } from "../../store/sync/projectDifferences";
import { assumptionFields } from "../../../shared/assumptions";
import "./suppliers/suppliers.css";
import "./suppliers/equipment-offers.css";
import { confirmAction } from "./confirmAction";
import { GenericPriceCard, GenericPriceSuggestion, useGenericPrice } from "./equipment/GenericPrice";
import { PriceHistoryView } from "./equipment/PriceHistory";
import { OfferFields } from "./equipment/OfferFields";
import { formatGenericUSD } from "./equipment/genericPriceFormat";
import { InfoTip } from "../simulator/params/ui/InfoTip";
import { genericSuggestionFor, priceFeatureActive, type GenericSuggestion } from "../../store/slices/equipmentPriceSlice";
import {
  buildOffer,
  draftFromOffer,
  priceSummary,
  readOnlyReason,
  validateOfferDraft,
  type OfferDraft,
  type OfferValidation,
} from "../../features/equipmentPrices/offerForm";

const AUTO_PRICE_TIP = "Las propuestas usan la oferta marcada como preferida; si no hay o está agotada, la oferta disponible más económica";
const autoPriceTip = (withGeneric: boolean) => `${AUTO_PRICE_TIP}${withGeneric ? "; sin ofertas disponibles, el precio genérico." : "."}`;
const SYNC_TIP = "Los precios se guardan en este equipo y se envían al sincronizar el catálogo con tu organización.";
const TYPE_LABELS = { panel: "Panel", inverter: "Inversor", battery: "Batería" } as const;
const formatDOP = (value: number) => `RD$ ${value.toLocaleString("es-DO", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export function SupplierPricesDetailModal() {
  const { supplierPriceModalEquipment, workspaceScope, sessionGeneration } = useSimulationStore(
    useShallow((s) => ({ supplierPriceModalEquipment: s.supplierPriceModalEquipment, workspaceScope: s.workspaceScope, sessionGeneration: s.sessionGeneration })),
  );
  if (!supplierPriceModalEquipment) return null;
  return <EquipmentPrices key={`${workspaceScope}|${sessionGeneration}|${supplierPriceModalEquipment.id}`} equipmentId={supplierPriceModalEquipment.id} />;
}

function EquipmentPrices({ equipmentId }: { equipmentId: string }) {
  const state = useSimulationStore(
    useShallow((s) => ({
      equipmentCatalog: s.equipmentCatalog, syncSettings: s.syncSettings, equipmentConflicts: s.equipmentConflicts, closeSupplierPriceModal: s.closeSupplierPriceModal,
      projects: s.projects, activeProjectId: s.activeProjectId, activeView: s.activeView, isSettingsModalOpen: s.isSettingsModalOpen, sidebarTheme: s.sidebarTheme,
      addOrUpdateSupplierPrice: s.addOrUpdateSupplierPrice, openAIPriceCatalogModal: s.openAIPriceCatalogModal, applySupplierPriceToProject: s.applySupplierPriceToProject,
      removeSupplierPrice: s.removeSupplierPrice, setPreferredSupplier: s.setPreferredSupplier, defaultSimulationSettings: s.defaultSimulationSettings, historyAvailable: priceFeatureActive(s),
    })),
  );
  const item = state.equipmentCatalog.find((entry) => entry.id === equipmentId);
  const dialog = useRef<HTMLDialogElement>(null);
  const defaultRate = assumptionFields(undefined, state.defaultSimulationSettings).specs.dopExchangeRate;
  const [editor, setEditor] = useState<{ id?: string; original?: EquipmentSupplierPrice; initial: OfferDraft } | null>(null);
  const [draft, setDraft] = useState<OfferDraft>(() => draftFromOffer(undefined, defaultRate));
  const [error, setError] = useState<Extract<OfferValidation, { ok: false }> | null>(null);
  const [feedback, setFeedback] = useState("");
  const [suggestion, setSuggestion] = useState<GenericSuggestion | null>(null);
  const [tab, setTab] = useState<"prices" | "history">("prices");
  const { generic } = useGenericPrice(item?.id);
  const reason = item ? readOnlyReason(state, item) : null;
  // Offers: writer role, own (or local) equipment, no pending conflict. The generic card checks its own permission.
  const writable = !!item && !reason;
  // Save notices fade on their own; a stale «Oferta guardada.» never sits next to later actions.
  useEffect(() => {
    if (!feedback || editor) return;
    const timer = setTimeout(() => setFeedback(""), 4000);
    return () => clearTimeout(timer);
  }, [feedback, editor]);
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  const dirty = !!editor && JSON.stringify(draft) !== JSON.stringify(editor.initial);
  const abandon = async () => !dirty || confirmAction({ title: "Descartar oferta", message: "¿Descartar los cambios de la oferta?", confirmLabel: "Descartar", tone: "danger" });
  const close = async () => {
    if (await abandon()) state.closeSupplierPriceModal();
  };
  const open = (offer?: EquipmentSupplierPrice) => {
    const initial = draftFromOffer(offer, defaultRate);
    setEditor({ id: offer?.id, original: offer ? structuredClone(offer) : undefined, initial });
    setDraft(initial);
    setError(null);
    setFeedback("");
    setSuggestion(null);
  };
  const offers = item?.supplierPrices || [];
  const names = [...new Set(state.equipmentCatalog.flatMap((entry) => entry.supplierPrices?.map((offer) => offer.supplierName) || []))].sort((a, b) => a.localeCompare(b, "es"));
  const project = state.projects.find((entry) => entry.id === state.activeProjectId && !entry.isDeleted);
  const canApply = !!project && state.activeView === "simulator" && !state.isSettingsModalOpen && canEditCommercial(project, state.syncSettings);
  const summary = item ? priceSummary(item, state.historyAvailable ? generic : null) : null;

  const save = () => {
    if (!item || !editor || !writable) return;
    const latest = useSimulationStore.getState().equipmentCatalog.find((entry) => entry.id === equipmentId);
    if (!latest || (editor.id && !contentEqual(latest.supplierPrices?.find((offer) => offer.id === editor.id), editor.original))) {
      setFeedback("La oferta cambió mientras la editabas. Vuelve a la lista para cargarla de nuevo.");
      return;
    }
    const checked = validateOfferDraft(draft, latest.supplierPrices ?? [], editor.id);
    if (!checked.ok) return setError(checked);
    const { updatedAt: _updatedAt, ...offer } = buildOffer(draft, editor.original, new Date().toISOString());
    const recorded = state.addOrUpdateSupplierPrice(equipmentId, { ...offer, id: editor.id });
    const saved = useSimulationStore.getState().equipmentCatalog.find((entry) => entry.id === equipmentId)?.supplierPrices?.find((entry) => entry.supplierName === offer.supplierName);
    if (!saved || saved.priceUSD !== offer.priceUSD || saved.stockStatus !== offer.stockStatus) {
      setFeedback("No se pudo guardar. Revisa tus permisos y vuelve a intentarlo.");
      return;
    }
    setEditor(null);
    // Rule 1 (ADR 0006): one compact suggestion in place of the saved message, never a blocking dialog.
    const offered = genericSuggestionFor(useSimulationStore.getState(), recorded);
    setSuggestion(offered);
    setFeedback(offered ? "" : "Oferta guardada.");
  };

  return (
    <dialog
      ref={dialog}
      className="equipment-offers suppliers-workspace"
      data-theme={state.sidebarTheme}
      aria-labelledby="equipment-offers-title"
      onCancel={(event) => {
        event.preventDefault();
        void close();
      }}
    >
      <header className="offers-header">
        <div>
          <h2 id="equipment-offers-title">Precios del equipo</h2>
          <p>{item?.displayName || "Equipo no disponible"}</p>
          {item && <small>{[item.brand, TYPE_LABELS[item.type]].filter(Boolean).join(" · ")}</small>}
        </div>
        <button className="supplier-icon" aria-label="Cerrar precios" onClick={close}>
          <X size={18} />
        </button>
      </header>
      {item && state.historyAvailable && !editor && (
        <div className="offers-tabs" role="tablist" aria-label="Secciones de precios">
          {([["prices", "Precios"], ["history", "Historial"]] as const).map(([key, label]) => (
            <button key={key} type="button" role="tab" id={`offers-tab-${key}`} aria-selected={tab === key} aria-controls="offers-panel" tabIndex={tab === key ? 0 : -1} onClick={() => setTab(key)}>
              {label}
            </button>
          ))}
        </div>
      )}
      <div className="offers-body" id="offers-panel" role={state.historyAvailable && !editor ? "tabpanel" : undefined} aria-labelledby={state.historyAvailable && !editor ? `offers-tab-${tab}` : undefined}>
        {!item ? (
          <p role="alert">Este equipo ya no está en el catálogo. Cierra la ventana y revisa la lista actual.</p>
        ) : tab === "history" && !editor ? (
          <PriceHistoryView item={item} />
        ) : editor ? (
          <form
            id="equipment-offer-form"
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              save();
            }}
          >
            <button
              type="button"
              className="offers-back"
              onClick={async () => {
                if (await abandon()) {
                  setEditor(null);
                  setFeedback("");
                }
              }}
            >
              <ArrowLeft size={15} />
              Volver a precios
            </button>
            <h3>{editor.id ? `Editar oferta de ${editor.original?.supplierName}` : "Agregar oferta"}</h3>
            <OfferFields
              draft={draft}
              onChange={(next) => {
                setDraft(next);
                if (error) setError(null);
              }}
              supplierNames={names}
              error={error}
              disabled={!writable}
              autoFocus
              onEditExisting={(id) => open(offers.find((offer) => offer.id === id))}
            />
            {feedback && <p role="alert" className="offers-feedback">{feedback}</p>}
          </form>
        ) : (
          <>
            {reason && (
              <p className="offers-readonly">
                Solo lectura <InfoTip text={reason} label="Por qué es de solo lectura" />
                <span className="sr-only">{reason}</span>
              </p>
            )}
            {summary && (
              <section className="offers-auto" data-auto-price data-kind={summary.kind} aria-labelledby="offers-auto-title">
                <h3 id="offers-auto-title">
                  Precio automático <InfoTip text={autoPriceTip(state.historyAvailable)} label="Cómo se elige el precio automático" />
                </h3>
                {summary.kind === "none" ? (
                  <>
                    <strong className="offers-auto-value offers-auto-none">Sin precio</strong>
                    <p>Agrega una oferta{state.historyAvailable ? " o un precio genérico" : ""} para que las propuestas tengan precio.</p>
                  </>
                ) : (
                  <>
                    <strong className={`offers-auto-value ${summary.kind === "generic" ? "text-amber-700 dark:text-amber-300" : ""}`}>{formatGenericUSD(summary.priceUSD)}</strong>
                    <p>{summary.kind === "generic" ? summary.label : `${summary.label} · ${summary.supplierName}`}</p>
                    {summary.kind !== "generic" && summary.note && <p className="offers-auto-note">{summary.note}</p>}
                  </>
                )}
              </section>
            )}
            {feedback && <p role="status" className="offers-feedback">{feedback}</p>}
            {suggestion && <GenericPriceSuggestion suggestion={suggestion} onDismiss={() => setSuggestion(null)} />}
            <section className="offers-section" aria-labelledby="offers-list-title">
              <div className="offers-section-head">
                <h3 id="offers-list-title">Ofertas de proveedores ({offers.length})</h3>
                {writable && (
                  <button className="supplier-button supplier-primary" onClick={() => open()}>
                    <Plus size={15} />
                    Agregar oferta
                  </button>
                )}
              </div>
              {!offers.length ? (
                <div className="offers-empty">
                  <Building2 size={24} />
                  <p>Este equipo aún no tiene ofertas. Una oferta es el precio de compra de un proveedor.</p>
                </div>
              ) : (
                <ul className="offers-list">
                  {[...offers]
                    .sort((a, b) => a.priceUSD - b.priceUSD)
                    .map((offer) => {
                      const preferred = item.preferredSupplierId === offer.id;
                      const peso = offer.currency === "DOP" && typeof offer.priceDOP === "number" && offer.priceDOP > 0;
                      return (
                        <li key={offer.id} data-offer={offer.id} data-preferred={preferred ? "true" : undefined} data-in-use={summary && "offerId" in summary && summary.offerId === offer.id ? "true" : undefined}>
                          <div className="offers-offer-main">
                            <h4>
                              {offer.supplierName}
                              {summary && "offerId" in summary && summary.offerId === offer.id && <span className="offers-badge" title="Este es el precio que usan las propuestas">En uso</span>}
                            </h4>
                            <p>
                              <span className="offers-stock" data-stock={offer.stockStatus || "consult"}>{STOCK_LABELS[offer.stockStatus || "consult"]}</span> · Actualizada el{" "}
                              {new Date(offer.updatedAt).toLocaleDateString("es-DO")}
                            </p>
                            {(offer.sku || offer.notes) && <small>{[offer.sku && `SKU ${offer.sku}`, offer.notes].filter(Boolean).join(" · ")}</small>}
                          </div>
                          <div className="offers-price">
                            <strong>{peso ? formatDOP(offer.priceDOP as number) : formatGenericUSD(offer.priceUSD)}</strong>
                            <small>{peso ? `≈ ${formatGenericUSD(offer.priceUSD)} por unidad` : "por unidad"}</small>
                          </div>
                          <div className="offers-row-actions">
                            {canApply && (
                              <button
                                className="supplier-button"
                                onClick={() => {
                                  state.applySupplierPriceToProject(item.type, offer, item);
                                  setFeedback("Precio aplicado a la propuesta activa.");
                                }}
                              >
                                Usar en la propuesta
                              </button>
                            )}
                            {writable && (
                              <>
                                <button
                                  className="supplier-button supplier-quiet offers-star"
                                  aria-pressed={preferred}
                                  aria-label={preferred ? `${offer.supplierName} es la oferta preferida (quitar preferencia)` : `Marcar ${offer.supplierName} como preferida`}
                                  title={preferred ? "Las propuestas usan esta oferta mientras esté disponible" : "Usar siempre esta oferta en las propuestas mientras esté disponible"}
                                  onClick={() => state.setPreferredSupplier(equipmentId, preferred ? undefined : offer.id)}
                                >
                                  <Star size={15} fill={preferred ? "currentColor" : "none"} aria-hidden="true" />
                                  {preferred ? "Preferida" : "Preferir"}
                                </button>
                                <button className="supplier-button" aria-label={`Editar oferta de ${offer.supplierName}`} onClick={() => open(offer)}>
                                  Editar
                                </button>
                                <button
                                  className="supplier-icon supplier-danger"
                                  aria-label={`Eliminar oferta de ${offer.supplierName}`}
                                  title="Eliminar oferta"
                                  onClick={async () => {
                                    if (await confirmAction({ title: "Eliminar oferta", message: `¿Eliminar la oferta de ${offer.supplierName} para este equipo?`, confirmLabel: "Eliminar", tone: "danger" }))
                                      state.removeSupplierPrice(equipmentId, offer.id);
                                  }}
                                >
                                  <Trash2 size={16} />
                                </button>
                              </>
                            )}
                          </div>
                        </li>
                      );
                    })}
                </ul>
              )}
            </section>
            <GenericPriceCard item={item} active={summary?.kind === "generic"} />
          </>
        )}
      </div>
      <footer className="offers-footer">
        {editor ? (
          <>
            <p className="offers-footer-note">
              Se guarda en este equipo <InfoTip text={SYNC_TIP} label="Cuándo se envía al servidor" />
            </p>
            <div className="offers-actions offers-footer-actions">
              <button
                type="button"
                className="supplier-button"
                onClick={async () => {
                  if (await abandon()) setEditor(null);
                }}
              >
                Cancelar
              </button>
              <button type="submit" form="equipment-offer-form" className="supplier-button supplier-primary" disabled={!writable}>
                {editor.id ? "Guardar cambios" : "Guardar oferta"}
              </button>
            </div>
          </>
        ) : (
          <>
            {writable ? (
              <button
                className="supplier-button"
                onClick={() => {
                  state.closeSupplierPriceModal();
                  state.openAIPriceCatalogModal();
                }}
              >
                <Sparkles size={15} />
                Importar lista de precios
              </button>
            ) : (
              <span />
            )}
            <button className="supplier-button" onClick={close}>
              Cerrar
            </button>
          </>
        )}
      </footer>
    </dialog>
  );
}
