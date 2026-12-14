import { openAiClient } from "../../features/ai/aiClient";
import { isWriterRole } from '../../../shared/permissions';
import { PriceCatalogUploadStep } from "./PriceCatalogUploadStep";
import { PriceCatalogSheetFooter, PriceCatalogSheetHeader } from "./PriceCatalogSheetChrome";
import { useShellMode } from "../../features/shell/useShellMode";
import "./suppliers/equipment-offers.css";
import React, { useState, useMemo, useRef, useEffect } from "react";
import { useSimulationStore } from "../../store/useSimulationStore";
import { activeAiModel } from "../../store/slices/aiSlice";
import { useShallow } from 'zustand/react/shallow';
import { GeminiPriceCatalogService } from "../../services/geminiPriceCatalogService";
import { resolveAssumptions } from "../../../shared/assumptions";
import type { ExtractedPriceCatalogResult, ExtractedPriceCatalogItem } from "../../types/equipment";
import { planPriceCatalogImport, isPriceCatalogPlanApplied, genericImportChoice, genericUpdatesFromImport } from "../../utils/priceCatalogImport";
import { effectiveGenericPrice, priceRecordingContext } from "../../store/slices/equipmentPriceSlice";
import { X, Sparkles, Check, CheckSquare, Square, AlertTriangle, RefreshCw, Cpu, Settings } from "lucide-react";
import { readFileAsDataUrl, useScanRun, withMember } from "./scanner/scanRun";

const PILL = "font-bold px-2 py-0.5 rounded-full";
const PILL_MATCH = `${PILL} bg-emerald-500/20 text-emerald-400 border border-emerald-500/30 flex items-center gap-1`;
const PILL_NEW = `${PILL} bg-purple-500/20 text-purple-400 border border-purple-500/30`;
const PILL_MUTED = `${PILL} bg-zinc-700/30 border border-zinc-600/40`;
const HEADER_BUTTON = "p-1.5 rounded-lg border transition-colors cursor-pointer border-slate-200 hover:bg-slate-100 text-slate-500 dark:border-zinc-700 dark:hover:bg-zinc-800 dark:text-zinc-400";
const TYPE_TONE = { panel: "amber", inverter: "emerald", battery: "cyan" } as const;
const TYPE_CLASS = {
  amber: "bg-amber-500/10 text-amber-400 border border-amber-500/20",
  emerald: "bg-emerald-500/10 text-emerald-400 border border-emerald-500/20",
  cyan: "bg-cyan-500/10 text-cyan-400 border border-cyan-500/20",
};
/** What the «Vincular» selector does to a row: omit it, create the equipment, or link it to a catalog item. */
const matchPatch = (target: string, displayName = ""): Partial<ExtractedPriceCatalogItem> =>
  target === "__ignore__" || target === "__create_new__"
    ? { matchedEquipmentId: undefined, matchedDisplayName: undefined, matchConfidence: 0, action: target === "__ignore__" ? "ignore" : "create_new" }
    : { matchedEquipmentId: target, matchedDisplayName: displayName, matchConfidence: 1.0, action: "update_price" };

export const AIPriceCatalogScannerModal: React.FC = () => {
  const { isAIPriceCatalogModalOpen, closeAIPriceCatalogModal, openSettingsModal, equipmentCatalog, activeModel, sidebarTheme, getActiveProject, sessionGeneration, syncSettings } =
    useSimulationStore(useShallow((s) => ({ isAIPriceCatalogModalOpen: s.isAIPriceCatalogModalOpen, closeAIPriceCatalogModal: s.closeAIPriceCatalogModal, openSettingsModal: s.openSettingsModal, equipmentCatalog: s.equipmentCatalog, activeModel: activeAiModel(s), sidebarTheme: s.sidebarTheme, getActiveProject: s.getActiveProject, sessionGeneration: s.sessionGeneration, syncSettings: s.syncSettings, projects: s.projects, activeProjectId: s.activeProjectId })));

  const isDark = sidebarTheme === "dark";
  // Móvil: hoja a pantalla completa (100dvh), sin subtítulo ni modelo de IA, un solo scroll y pie fijo con la acción principal.
  const mobile = useShellMode() === "mobile";
  const canEdit = !syncSettings.currentUser || isWriterRole(syncSettings.currentUser.role);
  // Columna «Actualizar genérico» (ADR 0006 §4): solo con sesión y permiso de escritura.
  const priceState = useSimulationStore(useShallow((s) => ({ syncSettings: s.syncSettings, genericPrices: s.genericPrices, pricePending: s.pricePending })));
  const canSetGeneric = !!priceRecordingContext(priceState);
  const [genericOverrides, setGenericOverrides] = useState<Record<string, boolean>>({});
  const genericChoice = (item: ExtractedPriceCatalogItem) =>
    genericImportChoice(item.action === "update_price" && item.matchedEquipmentId ? effectiveGenericPrice(priceState, item.matchedEquipmentId)?.priceUSD : undefined, item.priceUSD);
  const genericChecked = (item: ExtractedPriceCatalogItem) => {
    const choice = genericChoice(item);
    return canSetGeneric && choice !== "hidden" && (genericOverrides[item.id] ?? choice === "checked");
  };
  const scan = useScanRun();

  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [fileBase64, setFileBase64] = useState<string | null>(null);
  const [fileMimeType, setFileMimeType] = useState("");
  const [manualSupplierName, setManualSupplierName] = useState("");
  const [assignedSupplierName, setAssignedSupplierName] = useState("");
  const [isEditingSupplierName, setIsEditingSupplierName] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [progressStatus, setProgressStatus] = useState("");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [scanResult, setScanResult] = useState<ExtractedPriceCatalogResult | null>(null);
  const [selectedItemIds, setSelectedItemIds] = useState<Set<string>>(new Set());
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Proveedores ya existentes en el catálogo, para sugerencias rápidas.
  const existingSupplierNames = useMemo(
    () => [...new Set(equipmentCatalog.flatMap((item) => (item.supplierPrices || []).map((sp) => sp.supplierName).filter(Boolean)))].sort(),
    [equipmentCatalog],
  );
  const applicableItemsCount = scanResult ? scanResult.items.filter((item) => selectedItemIds.has(item.id) && item.action !== "ignore").length : 0;
  const newItemsCount = scanResult ? scanResult.items.filter((item) => !item.matchedEquipmentId).length : 0;

  useEffect(() => {
    scan.cancel();
    setScanResult(null);
    setSelectedFile(null);
    setFileBase64(null);
    setSelectedItemIds(new Set());
    setIsProcessing(false);
    setErrorMessage(null);
    return scan.cancel;
  }, [isAIPriceCatalogModalOpen, sessionGeneration, scan]);

  if (!isAIPriceCatalogModalOpen) return null;

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!["application/pdf", "image/png", "image/jpeg", "image/webp"].includes(file.type) && !file.name.toLowerCase().endsWith(".pdf"))
      return setErrorMessage("Por favor selecciona un archivo PDF o una imagen (PNG, JPG, WebP).");
    if (file.size > 20 * 1024 * 1024) return setErrorMessage("El archivo no debe exceder los 20MB.");
    setErrorMessage(null);
    setSelectedFile(file);
    setFileMimeType(file.type || "application/pdf");
    setFileBase64(null);
    setScanResult(null);
    const live = scan.mark();
    void readFileAsDataUrl(file).then((b64) => { if (live()) setFileBase64(b64); }, () => undefined);
  };

  const handleStartScan = async () => {
    if (!fileBase64 || !selectedFile) return setErrorMessage("Selecciona primero un documento de cotización o lista de precios.");
    if (isProcessing) return;
    const run = scan.begin();
    setIsProcessing(true);
    setErrorMessage(null);
    setProgressStatus("Iniciando lectura multimodal con IA...");
    try {
      const dopRate = resolveAssumptions(getActiveProject()).dopExchangeRate;
      const client = await openAiClient();
      if (!run.live()) return;
      const result = await GeminiPriceCatalogService.scanAndMatchPriceCatalog({
        fileBase64, mimeType: fileMimeType, fileName: selectedFile.name, client, customModel: activeModel,
        manualSupplierName: manualSupplierName.trim() || undefined, existingSuppliers: existingSupplierNames, currentCatalog: equipmentCatalog, dopExchangeRate: dopRate,
        onProgress: (message) => { if (run.live()) setProgressStatus(message); },
        signal: run.signal,
      });
      if (!run.live()) return;
      setScanResult(result);
      setGenericOverrides({});
      // El proveedor escrito a mano manda; si no, el existente que coincide (>= 0.70), para no duplicar proveedores al subir
      // el mismo documento dos veces.
      setAssignedSupplierName(manualSupplierName.trim() || result.matchedExistingSupplier || result.detectedSupplierName || "Proveedor General");
      setIsEditingSupplierName(false);
      setSelectedItemIds(new Set(result.items.filter((i) => i.selected).map((i) => i.id)));
    } catch (err: any) {
      if (run.live()) setErrorMessage(err.message || "Error al procesar la lista de precios.");
    } finally {
      if (run.live()) {
        setIsProcessing(false);
        setProgressStatus("");
      }
    }
  };

  const handleToggleSelectAll = () => {
    if (scanResult) setSelectedItemIds(selectedItemIds.size === scanResult.items.length ? new Set() : new Set(scanResult.items.map((i) => i.id)));
  };
  const handleUpdateItemMatch = (itemId: string, targetCatalogId: string) => {
    if (!scanResult) return;
    const patch = matchPatch(targetCatalogId, equipmentCatalog.find((e) => e.id === targetCatalogId)?.displayName);
    setScanResult({ ...scanResult, items: scanResult.items.map((item) => (item.id === itemId ? { ...item, ...patch } : item)) });
    setSelectedItemIds((prev) => withMember(prev, itemId, targetCatalogId !== "__ignore__"));
  };
  /** «Omitir nuevos» / «Crear nuevos»: pasa todas las filas sin equipo del catálogo a `action` y las (des)selecciona. */
  const setAllNew = (action: "ignore" | "create_new") => {
    if (!scanResult) return;
    const other = action === "ignore" ? "create_new" : "ignore";
    const nextItemIds = new Set(selectedItemIds);
    const items = scanResult.items.map((item) => {
      if (item.matchedEquipmentId && item.action !== other) return item;
      if (action === "ignore") nextItemIds.delete(item.id);
      else nextItemIds.add(item.id);
      return { ...item, action };
    });
    setScanResult({ ...scanResult, items });
    setSelectedItemIds(nextItemIds);
  };

  const handleApplyPricesToCatalog = () => {
    if (!scanResult) return;
    const live = useSimulationStore.getState();
    const selected = scanResult.items.filter((item) => selectedItemIds.has(item.id) && item.action !== "ignore");
    const supplier = assignedSupplierName.trim() || manualSupplierName.trim() || scanResult.detectedSupplierName;
    try {
      const plan = planPriceCatalogImport(selected, live.equipmentCatalog, supplier, { user: live.syncSettings.currentUser, serverUrl: live.syncSettings.serverUrl });
      const recorded = new Set<string>();
      for (const item of plan.creates) for (const id of live.addEquipmentItem(item)) recorded.add(id);
      if (plan.updates.length) for (const id of live.batchUpdateSupplierPrices(plan.updates)) recorded.add(id);
      const fresh = useSimulationStore.getState();
      if (!isPriceCatalogPlanApplied(plan, fresh.equipmentCatalog))
        throw new Error(fresh.equipmentSyncFeedback || "No se pudo aplicar todo el lote. Revisa los permisos y las filas seleccionadas.");
      // Checked rows also set the generic price, derived from the record of the offer just saved (no extra dialog).
      const checked = new Set(selected.filter(genericChecked).map((item) => item.id));
      for (const { equipmentId, priceUSD } of genericUpdatesFromImport(plan, checked)) {
        const source = fresh.pricePending.observations.find((entry) => recorded.has(entry.id) && entry.equipmentId === equipmentId);
        fresh.setGenericPrice(equipmentId, priceUSD, "ai_scan", { derivedFromId: source?.id, supplierName: supplier.trim() || undefined, supplierOfferId: source?.supplierOfferId });
      }
      closeAIPriceCatalogModal();
    } catch (cause) {
      setErrorMessage(cause instanceof Error ? cause.message : "No se pudo importar el lote de precios.");
    }
  };

  const supplierChoice = !scanResult ? "" : assignedSupplierName === scanResult.matchedExistingSupplier ? "__matched__" : assignedSupplierName === scanResult.detectedSupplierName ? "__detected__" : existingSupplierNames.includes(assignedSupplierName) ? assignedSupplierName : "__custom__";
  const chooseSupplier = (value: string) => {
    if (!scanResult) return;
    if (value === "__matched__" && scanResult.matchedExistingSupplier) setAssignedSupplierName(scanResult.matchedExistingSupplier);
    else if (value === "__detected__") setAssignedSupplierName(scanResult.detectedSupplierName);
    else if (value === "__custom__") setIsEditingSupplierName(true);
    else setAssignedSupplierName(value);
  };

  return (
    <div className={mobile ? "scanner-sheet-backdrop fixed inset-0 z-[120] flex bg-black/60" : "fixed inset-0 z-[120] flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs animate-in fade-in duration-200"}>
      <div role="dialog" aria-modal="true" aria-label="Importar precios de proveedores"
        className={`${mobile ? "scanner-sheet" : "max-w-4xl rounded-2xl border shadow-2xl max-h-[92vh]"} w-full flex flex-col overflow-hidden bg-white border-slate-200 text-slate-800 dark:bg-[#181822] dark:border-[#2e2e3e] dark:text-zinc-100`}>
        {mobile ? (
          <PriceCatalogSheetHeader onOpenSettings={() => openSettingsModal("ai")} onClose={closeAIPriceCatalogModal} />
        ) : (
          <div className="p-5 border-b flex items-start justify-between gap-3 border-slate-100 bg-slate-50/80 dark:border-[#272736] dark:bg-[#14141c]">
            <div className="flex items-center gap-3">
              <div className="p-2.5 rounded-xl bg-purple-500/10 border border-purple-500/30 text-purple-400"><Sparkles className="w-5 h-5" /></div>
              <div>
                <h3 className="font-extrabold text-base leading-tight flex items-center gap-2">
                  Escáner Inteligente de Listas de Precios
                  <span className="text-[10.5px] px-2.5 py-0.5 rounded-full font-bold bg-purple-500/20 text-purple-400 border border-purple-500/30 flex items-center gap-1.5">
                    <Cpu className="w-3 h-3" />
                    <span>IA: {activeModel}</span>
                  </span>
                </h3>
                <p className="text-xs mt-0.5 text-slate-500 dark:text-zinc-400">Extrae modelos y precios de catálogos o cotizaciones de proveedores y compáralos con tu base de datos actual.</p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button type="button" onClick={() => openSettingsModal("ai")} className={`${HEADER_BUTTON} hover:text-slate-800 dark:hover:text-white`} title="Configurar Modelo y Clave de Inteligencia Artificial">
                <Settings className="w-4 h-4" />
              </button>
              <button type="button" onClick={closeAIPriceCatalogModal} className={HEADER_BUTTON}><X className="w-4 h-4" /></button>
            </div>
          </div>
        )}

        <div className={`overflow-y-auto space-y-5 flex-1 ${mobile ? "scanner-sheet-body" : "p-6"}`}>
          {errorMessage && (
            <div className="p-3.5 rounded-xl bg-red-500/10 border border-red-500/30 text-red-400 text-xs flex items-center gap-2.5">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{errorMessage}</span>
            </div>
          )}

          {!scanResult ? (
            <PriceCatalogUploadStep isDark={isDark} existingSupplierNames={existingSupplierNames} manualSupplierName={manualSupplierName} setManualSupplierName={setManualSupplierName}
              fileInputRef={fileInputRef} selectedFile={selectedFile} fileBase64={fileBase64} handleFileChange={handleFileChange} handleStartScan={handleStartScan}
              isProcessing={isProcessing} progressStatus={progressStatus} mobile={mobile} />
          ) : (
            /* Paso 2: resultados y confirmación de coincidencias */
            <div className="space-y-4 animate-in fade-in duration-200">
              {/* Identificación y vinculación del proveedor */}
              <div className={`p-4 rounded-xl border ${isDark ? "bg-[#1a1a28] border-[#34344c]" : "bg-white border-purple-200 shadow-xs"}`}>
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-zinc-800/40 dark:border-[#272736]">
                  <div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-xs font-bold uppercase tracking-wider text-purple-400 flex items-center gap-1.5">
                        <Sparkles className="w-3.5 h-3.5" />
                        Proveedor de la Lista / Factura
                      </span>
                      {scanResult.matchedExistingSupplier ? (
                        <span className={`text-[10.5px] ${PILL_MATCH}`}>
                          <Check className="w-3 h-3" />
                          Coincide en BD: {Math.round((scanResult.supplierMatchConfidence || 0.95) * 100)}%
                        </span>
                      ) : (
                        <span className={`text-[10.5px] ${PILL_NEW}`}>Nuevo Proveedor</span>
                      )}
                      <span className={`text-[10.5px] ${PILL_MUTED} text-zinc-300`}>{scanResult.items.length} equipos extraídos</span>
                    </div>
                    <div className="flex items-center gap-2 mt-1.5 flex-wrap text-xs">
                      <span className="text-slate-500 dark:text-zinc-400">Detectado en documento:</span>
                      <strong className="font-extrabold text-zinc-100 bg-zinc-800/60 px-2 py-0.5 rounded">"{scanResult.detectedSupplierName}"</strong>
                    </div>
                  </div>
                  <div className="flex items-center gap-3">
                    <div className="text-right text-[11px] text-zinc-400 hidden sm:block">
                      <div>Moneda: <strong className="text-zinc-200">{scanResult.currencyDetected}</strong></div>
                      {scanResult.documentDate && <div>Fecha: <strong className="text-zinc-200">{scanResult.documentDate}</strong></div>}
                    </div>
                    <button type="button" onClick={() => { setScanResult(null); setSelectedFile(null); }} className="text-xs font-semibold text-zinc-400 hover:text-zinc-200 flex items-center gap-1 cursor-pointer">
                      <RefreshCw className="w-3.5 h-3.5" />
                      <span>Escanear otro</span>
                    </button>
                  </div>
                </div>

                <div className="mt-3 p-3 rounded-lg border flex flex-col md:flex-row md:items-center justify-between gap-3 bg-slate-50 border-slate-200 dark:bg-[#12121c] dark:border-[#272738]">
                  <div className="flex-1 min-w-0">
                    <label className="text-[11px] font-bold text-zinc-300 block mb-1">Asignar ofertas comerciales a este proveedor en el catálogo:</label>
                    {isEditingSupplierName ? (
                      <div className="flex items-center gap-2 max-w-md">
                        <input type="text" value={assignedSupplierName} onChange={(e) => setAssignedSupplierName(e.target.value)} placeholder="Nombre del proveedor..." autoFocus
                          className="w-full px-2.5 py-1.5 text-xs font-bold rounded-lg border outline-none bg-white border-purple-400 text-slate-800 dark:bg-[#181824] dark:border-purple-500/50 dark:text-zinc-100" />
                        <button type="button" onClick={() => setIsEditingSupplierName(false)} className="px-3 py-1.5 text-xs font-bold rounded-lg bg-purple-600 hover:bg-purple-500 text-white cursor-pointer shrink-0">Listo</button>
                      </div>
                    ) : (
                      <div className="flex items-center gap-2 flex-wrap">
                        <select value={supplierChoice} onChange={(e) => chooseSupplier(e.target.value)}
                          className={`text-xs font-extrabold rounded-lg px-2.5 py-1.5 border outline-none cursor-pointer max-w-full ${isDark ? "bg-[#1e1e2c] border-[#38384a] text-zinc-100" : "bg-white border-slate-300 text-slate-800 shadow-2xs"}`}>
                          {scanResult.matchedExistingSupplier && <option value="__matched__">✓ Vincular con coincidencia: "{scanResult.matchedExistingSupplier}"</option>}
                          <option value="__detected__">{`Crear como nuevo proveedor: "${scanResult.detectedSupplierName}"`}</option>
                          {existingSupplierNames.length > 0 && (
                            <optgroup label="Sincronizar con otro proveedor existente...">
                              {existingSupplierNames.map((name) => <option key={name} value={name}>{name}</option>)}
                            </optgroup>
                          )}
                          <option value="__custom__">✎ Escribir otro nombre personalizado...</option>
                        </select>
                        <button type="button" onClick={() => setIsEditingSupplierName(true)} className="text-[11px] font-semibold text-purple-400 hover:text-purple-300 underline cursor-pointer">Editar nombre</button>
                      </div>
                    )}
                  </div>
                  <div className="text-[11px] text-zinc-400">
                    Proveedor asignado activo: <strong className="text-emerald-400 font-mono font-bold block sm:inline">{assignedSupplierName}</strong>
                  </div>
                </div>
              </div>

              {/* Tabla de comparación y coincidencias */}
              <div className={`border rounded-xl overflow-hidden ${isDark ? "border-[#2e2e40] bg-[#14141c]" : "border-slate-200 bg-white shadow-xs"}`}>
                <div className="p-3 border-b flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2 text-xs font-bold border-slate-200 bg-slate-100 dark:border-[#272736] dark:bg-[#101016]">
                  <div className="flex items-center gap-3 flex-wrap">
                    <div className="flex items-center gap-2">
                      <button type="button" onClick={handleToggleSelectAll} className={`cursor-pointer text-zinc-400 hover:text-zinc-200${mobile ? " scanner-sheet-check" : ""}`} title="Seleccionar o deseleccionar todos">
                        {selectedItemIds.size === scanResult.items.length ? <CheckSquare className="w-4 h-4 text-emerald-500" /> : <Square className="w-4 h-4" />}
                      </button>
                      <span>EQUIPO EXTRAÍDO ({applicableItemsCount} de {scanResult.items.length} a aplicar)</span>
                    </div>
                    {newItemsCount > 0 && (
                      <div className="flex items-center gap-1.5 text-[10.5px]">
                        <button type="button" onClick={() => setAllNew("ignore")} title="No agregar ningún equipo nuevo al catálogo (solo actualizar los existentes)"
                          className={`px-2 py-0.5 rounded font-semibold border transition-all cursor-pointer ${isDark ? "bg-zinc-800 hover:bg-zinc-700 text-zinc-300 border-zinc-700" : "bg-white hover:bg-slate-50 text-slate-700 border-slate-300 shadow-2xs"}`}>
                          🚫 Omitir nuevos ({newItemsCount})
                        </button>
                        <button type="button" onClick={() => setAllNew("create_new")} title="Marcar todos los no coincidentes para agregarlos al catálogo"
                          className="px-2 py-0.5 rounded font-semibold bg-purple-500/15 hover:bg-purple-500/25 text-purple-300 border border-purple-500/30 cursor-pointer">
                          + Crear nuevos
                        </button>
                      </div>
                    )}
                  </div>
                  <span className="text-[11px] text-zinc-400 font-semibold">VINCULACIÓN CON CATÁLOGO / PRECIO{canSetGeneric ? " / GENÉRICO" : ""}</span>
                </div>

                <div className={`divide-y divide-zinc-800/40 dark:divide-[#272736]${mobile ? "" : " max-h-[380px] overflow-y-auto"}`}>
                  {scanResult.items.map((item) => {
                    const isIgnored = item.action === "ignore";
                    const isChecked = selectedItemIds.has(item.id) && !isIgnored;
                    const rowTone = isIgnored ? (isDark ? "opacity-40 bg-[#101015]" : "opacity-45 bg-slate-100/70") : isChecked ? (isDark ? "bg-[#181824]" : "bg-white") : isDark ? "opacity-50 bg-[#121218]" : "opacity-50 bg-slate-50";
                    const selectTone = isIgnored ? (isDark ? "bg-zinc-800/80 border-zinc-700 text-zinc-400" : "bg-slate-200 border-slate-300 text-slate-500") : isDark ? "bg-[#1e1e2c] border-[#38384a] text-zinc-200" : "bg-slate-50 border-slate-300 text-slate-800";
                    return (
                      <div key={item.id} className={`p-3.5 flex flex-col md:flex-row items-start md:items-center justify-between gap-3 transition-colors ${rowTone}`}>
                        {/* Casilla y nombre en el documento */}
                        <div className="flex items-start gap-3 flex-1 min-w-0">
                          <button type="button" onClick={() => (isIgnored ? handleUpdateItemMatch(item.id, "__create_new__") : setSelectedItemIds((prev) => withMember(prev, item.id, !prev.has(item.id))))}
                            className={mobile ? "scanner-sheet-check -my-2 -ml-2 cursor-pointer text-zinc-400" : "mt-0.5 cursor-pointer text-zinc-400 hover:text-zinc-200"}
                            aria-label={mobile ? `Seleccionar ${item.extractedModelName}` : undefined} title={isIgnored ? "Clic para reactivar este equipo" : "Seleccionar"}>
                            {isChecked ? <CheckSquare className="w-4 h-4 text-emerald-500" /> : <Square className="w-4 h-4" />}
                          </button>
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className={`font-extrabold text-xs ${isIgnored ? "line-through text-zinc-500" : ""}`}>{item.extractedModelName}</span>
                              <span className={`text-[9.5px] px-1.5 py-0.2 rounded uppercase font-mono font-bold ${TYPE_CLASS[TYPE_TONE[item.equipmentType] ?? "cyan"]}`}>{item.equipmentType}</span>
                            </div>
                            <div className="text-[10.5px] mt-0.5 text-slate-500 dark:text-zinc-400">{item.brand} {item.sku && `• SKU: ${item.sku}`}{" "}{item.notes && `• ${item.notes}`}</div>
                          </div>
                        </div>

                        {/* Coincidencia, selector de catálogo y precio */}
                        <div className="flex items-center gap-3 w-full md:w-auto justify-between md:justify-end">
                          <div className="flex flex-col items-end">
                            <div className="flex items-center gap-1.5">
                              {isIgnored ? (
                                <span className={`text-[10px] ${PILL_MUTED} text-zinc-400`}>🚫 No agregar (Omitido)</span>
                              ) : item.matchConfidence >= 0.7 && item.matchedEquipmentId ? (
                                <span className={`text-[10px] ${PILL_MATCH}`}>
                                  <Check className="w-3 h-3" />
                                  {Math.round(item.matchConfidence * 100)}% Coincidencia
                                </span>
                              ) : (
                                <span className={`text-[10px] ${PILL_NEW}`}>+ Nuevo en Catálogo</span>
                              )}
                            </div>
                            <select value={isIgnored ? "__ignore__" : item.matchedEquipmentId || "__create_new__"} onChange={(e) => handleUpdateItemMatch(item.id, e.target.value)}
                              className={`mt-1 ${mobile ? "max-w-full min-h-[44px] text-sm" : "max-w-[260px] text-xs"} font-semibold rounded-lg px-2 py-1 border outline-none cursor-pointer ${selectTone}`}>
                              <option value="__ignore__">🚫 No agregar al catálogo (Omitir)</option>
                              <option value="__create_new__">+ Crear como nuevo equipo</option>
                              <optgroup label="Vincular con equipo existente en catálogo">
                                {equipmentCatalog.filter((e) => e.type === item.equipmentType).map((catItem) => <option key={catItem.id} value={catItem.id}>{catItem.displayName}</option>)}
                              </optgroup>
                            </select>
                          </div>
                          <div className="text-right min-w-[90px]">
                            <span className={`text-sm font-extrabold font-mono block ${isIgnored ? "text-zinc-500" : "text-emerald-500"}`}>${item.priceUSD.toFixed(2)}</span>
                            <span className="text-[10px] text-slate-400 dark:text-zinc-500">USD/ud</span>
                            {canSetGeneric && !isIgnored && genericChoice(item) !== "hidden" && (
                              <label className="mt-1 flex items-center justify-end gap-1 text-[10px] text-slate-500 dark:text-zinc-400 cursor-pointer">
                                <input type="checkbox" checked={genericChecked(item)} onChange={(event) => setGenericOverrides((previous) => ({ ...previous, [item.id]: event.target.checked }))} />
                                Actualizar genérico
                              </label>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Aplicar precios (en móvil va en el pie fijo) */}
              {!mobile && (
                <div className="flex items-center justify-between pt-2">
                  <p className="text-xs text-slate-500 dark:text-zinc-400">
                    Se actualizarán las ofertas comerciales para el proveedor <strong className="text-emerald-400">{assignedSupplierName || manualSupplierName || scanResult.detectedSupplierName}</strong>.
                  </p>
                  <div className="flex items-center gap-2">
                    <button type="button" onClick={closeAIPriceCatalogModal} className="px-4 py-2 text-xs font-semibold rounded-xl text-zinc-400 hover:text-zinc-200 cursor-pointer">Cancelar</button>
                    <button type="button" disabled={applicableItemsCount === 0 || !canEdit} onClick={handleApplyPricesToCatalog}
                      className="px-5 py-2.5 rounded-xl font-extrabold text-xs bg-emerald-600 hover:bg-emerald-500 text-white shadow-md disabled:opacity-50 transition-all flex items-center gap-2 cursor-pointer">
                      <Check className="w-4 h-4" />
                      <span>Aplicar {applicableItemsCount} Precios al Catálogo</span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
        {mobile && (
          <PriceCatalogSheetFooter onClose={closeAIPriceCatalogModal} hasResult={!!scanResult} applicableCount={applicableItemsCount} canApply={applicableItemsCount > 0 && canEdit}
            onApply={handleApplyPricesToCatalog} canScan={!!selectedFile && !!fileBase64 && !isProcessing} isProcessing={isProcessing} progressStatus={progressStatus} onScan={handleStartScan} />
        )}
      </div>
    </div>
  );
};
