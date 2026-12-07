import { openAiClient, useAiAccess } from "../../features/ai/aiClient";
import { aiReady } from "../../features/ai/aiAccess";
import { canWrite } from '../../../shared/permissions';
import React, { useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  Check,
  FileText,
  Loader2,
  Settings,
  Upload,
  X,
} from "lucide-react";
import { useSimulationStore } from "../../store/useSimulationStore";
import { useShallow } from 'zustand/react/shallow';
import {
  ExtractedDatasheetData,
  ExtractedEquipmentVariant,
} from "../../types/equipment";
import { activeAiModel } from "../../store/slices/aiSlice";
import { parseDatasheetWithGemini } from "../../services/geminiDatasheetService";
import { findCatalogMatchForVariant } from "../../utils/equipmentMatchingUtils";
import { datasheetTitle, refreshMaxPvEstimate } from "../../utils/datasheetImport";
import { attachImportedDatasheet, saveDatasheetLocally, type DatasheetImportReceipt } from "../../services/datasheetImportService";
import { useShellMode } from "../../features/shell/useShellMode";
import "./suppliers/equipment-offers.css";

const technicalFields = {
  panel: [
    ["powerW", "Potencia (W)"],
    ["efficiencyPct", "Eficiencia (%)"],
    ["tempCoeff", "Coef. temperatura (%/°C)"],
    ["annualDegradation", "Degradación anual (%)"],
    ["voc", "Voc (V)"],
    ["isc", "Isc (A)"],
    ["vmp", "Vmp (V)"],
    ["imp", "Imp (A)"],
  ],
  inverter: [
    ["powerKW", "Potencia AC (kW)"],
    ["maxAcPowerKW", "Máxima AC (kW)"],
    ["maxPvPowerKW", "Máxima FV (kW)"],
    ["maxEfficiencyPct", "Eficiencia (%)"],
    ["mpptCount", "Seguidores MPPT"],
    ["mpptMaxCurrentA", "Corriente máx. por MPPT (A)"],
    ["dcRatedVoltageV", "Tensión nominal DC (V)"],
  ],
  battery: [
    ["capacityKWh", "Capacidad (kWh)"],
    ["capacityAh", "Capacidad (Ah)"],
    ["voltageV", "Tensión (V)"],
    ["dodPct", "DoD (%)"],
    ["batteryEfficiencyPct", "Eficiencia (%)"],
    ["cycles", "Ciclos"],
    ["maxChargeCurrentA", "Corriente de carga (A)"],
  ],
} as const;

export const AIDatasheetScannerModal: React.FC = () => {
  const state = useSimulationStore(useShallow((s) => ({ isAIDatasheetModalOpen: s.isAIDatasheetModalOpen, closeAIDatasheetModal: s.closeAIDatasheetModal, equipmentCatalog: s.equipmentCatalog, activeModel: activeAiModel(s), sidebarTheme: s.sidebarTheme, syncSettings: s.syncSettings, sessionGeneration: s.sessionGeneration, openSettingsModal: s.openSettingsModal })));
  const {
    isAIDatasheetModalOpen: open,
    closeAIDatasheetModal,
    equipmentCatalog,
    activeModel,
    sidebarTheme,
  } = state;
  const ai = useAiAccess();
  const dark = sidebarTheme === "dark";
  // Móvil: hoja a pantalla completa (100dvh), un solo scroll y pie fijo con la acción principal.
  const mobile = useShellMode() === "mobile";
  const dialog = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const generation = useRef(0);
  const abort = useRef<AbortController | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<ExtractedDatasheetData | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<DatasheetImportReceipt | null>(null);
  const [attachmentPending, setAttachmentPending] = useState(false);
  const [linkDatasheet, setLinkDatasheet] = useState(true);
  const user = state.syncSettings.currentUser;
  const canEdit = canWrite(user);
  const control = `w-full rounded-lg border px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500 ${dark ? "bg-[#141619] border-[#363b43] text-zinc-100 placeholder:text-zinc-400" : "bg-white border-slate-300 text-slate-900 placeholder:text-slate-500"}`;
  const secondary = `rounded-lg border px-3 py-2 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 disabled:opacity-50 ${dark ? "border-[#363b43] hover:bg-zinc-800" : "border-slate-300 hover:bg-slate-100"}`;

  useEffect(() => {
    if (!open) {
      generation.current++;
      abort.current?.abort();
      return;
    }
    const previous = document.activeElement as HTMLElement | null;
    setFile(null);
    setBusy(false);
    setData(null);
    setSaved(null);
    setReceipt(null);
    setAttachmentPending(false);
    setLinkDatasheet(true);
    setError(null);
    dialog.current?.focus();
    const keyboard = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        closeAIDatasheetModal();
      }
      if (event.key === "Tab") {
        const elements = Array.from(
          dialog.current?.querySelectorAll<HTMLElement>(
            'button:not(:disabled), input:not(:disabled), select:not(:disabled), summary, [tabindex="0"]',
          ) || [],
        );
        const first = elements[0],
          last = elements.at(-1);
        if (!first) return;
        if (
          event.shiftKey &&
          (document.activeElement === first ||
            document.activeElement === dialog.current)
        ) {
          event.preventDefault();
          last?.focus();
        } else if (
          !event.shiftKey &&
          (document.activeElement === last ||
            document.activeElement === dialog.current)
        ) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener("keydown", keyboard, true);
    return () => {
      abort.current?.abort();
      generation.current++;
      document.removeEventListener("keydown", keyboard, true);
      previous?.focus();
    };
  }, [open, closeAIDatasheetModal, state.sessionGeneration]);

  if (!open) return null;
  const selectFile = (next?: File) => {
    if (!next || busy) return;
    if (
      !["application/pdf", "image/jpeg", "image/png", "image/webp"].includes(
        next.type,
      )
    ) {
      setError("Sube un PDF o una imagen PNG, JPG o WebP.");
      return;
    }
    if (next.size > 8 * 1024 * 1024) {
      setError(
        "El archivo supera 8 MB. Divide el PDF o usa una imagen más pequeña.",
      );
      return;
    }
    setFile(next);
    setData(null);
    setError(null);
    setSaved(null);
  };
  const scan = async () => {
    if (!file || busy) return;
    const request = ++generation.current;
    const session = state.sessionGeneration;
    abort.current?.abort();
    abort.current = new AbortController();
    setBusy(true);
    setError(null);
    setProgress("Preparando documento…");
    try {
      const fileBase64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(new Error("No se pudo leer el archivo."));
        reader.readAsDataURL(file);
      });
      if (request !== generation.current) return;
      const client = await openAiClient();
      if (request !== generation.current) return;
      const parsed = await parseDatasheetWithGemini(
        fileBase64,
        file.type,
        file.name,
        client,
        activeModel,
        (message) => {
          if (request === generation.current) setProgress(message);
        },
        abort.current.signal,
      );
      if (
        request !== generation.current ||
        session !== useSimulationStore.getState().sessionGeneration
      )
        return;
      const catalog = useSimulationStore.getState().equipmentCatalog;
      setData({
        ...parsed,
        variants: parsed.variants.map((variant) => {
          const match = findCatalogMatchForVariant(
            variant,
            parsed.equipmentType,
            parsed.brand,
            catalog,
          );
          return {
            ...variant,
            selected: true,
            action: match && match.score >= 0.95 ? "update" : "create_new",
            ...(match
              ? {
                  matchedEquipmentId: match.matchedItem.id,
                  matchedDisplayName: match.matchedItem.displayName,
                  matchScore: match.score,
                  matchReason: match.reason,
                }
              : {}),
          };
        }),
      });
    } catch (cause) {
      if (request === generation.current)
        setError(
          cause instanceof Error
            ? cause.message
            : "No se pudo analizar el documento.",
        );
    } finally {
      if (request === generation.current) setBusy(false);
    }
  };
  const edit = (id: string, updates: Partial<ExtractedEquipmentVariant>) => {
    setSaved(null);
    setData((old) =>
      old
        ? {
            ...old,
            variants: old.variants.map((v) =>
              v.id === id
                ? // Editing power, MPPT or DC inputs refreshes the optional FV máxima estimate.
                  refreshMaxPvEstimate({ ...v, ...updates }, old.equipmentType)
                : v,
            ),
          }
        : old,
    );
  };
  const attach = async (imported: DatasheetImportReceipt) => {
    if (!file) return;
    const request = ++generation.current;
    const controller = new AbortController();
    abort.current?.abort();
    abort.current = controller;
    setBusy(true);
    setProgress("Equipos guardados localmente. Adjuntando la ficha al servidor…");
    setError(null);
    const timeout = setTimeout(() => controller.abort(), 12000);
    try {
      await attachImportedDatasheet(imported, file, controller.signal);
      if (request !== generation.current) return;
      setAttachmentPending(false);
      setSaved(`${imported.updated} actualizados y ${imported.created} nuevos guardados localmente. Ficha adjunta; los cambios del catálogo se sincronizarán con el servidor.`);
    } catch (cause) {
      if (request !== generation.current || imported.session !== useSimulationStore.getState().sessionGeneration) return;
      setAttachmentPending(true);
      setError(`Los equipos ya están guardados en este dispositivo. No se pudo adjuntar la ficha al servidor. ${controller.signal.aborted ? "La conexión tardó demasiado." : cause instanceof Error ? cause.message : "Revisa la conexión."} Puedes reintentar solo el adjunto o volver al catálogo. Si cierras, podrás seleccionar la ficha desde la edición del equipo.`);
    } finally {
      clearTimeout(timeout);
      if (request === generation.current) setBusy(false);
    }
  };
  const save = () => {
    if (!data || !canEdit || busy || !file || receipt) return;
    setError(null);
    try {
      const imported = saveDatasheetLocally(data);
      setReceipt(imported);
      setSaved(`${imported.updated} actualizados y ${imported.created} nuevos guardados en este dispositivo. ${imported.userId ? "Pendientes de sincronizar cuando el servidor esté disponible." : "Sin cuenta: la ficha no se adjunta al servidor."}`);
      if (imported.userId && linkDatasheet) {
        setAttachmentPending(true);
        void attach(imported);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "No se pudo guardar el catálogo.");
    }
  };
  const count = data?.variants.filter((v) => v.selected).length || 0;

  return (
    <div className={mobile ? "scanner-sheet-backdrop fixed inset-0 z-[120] flex bg-black/60" : "fixed inset-0 z-[120] flex items-center justify-center bg-black/60 p-3 sm:p-6"}>
      <div
        ref={dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby="datasheet-title"
        tabIndex={-1}
        className={`${mobile ? "scanner-sheet" : "max-h-[92vh] max-w-4xl rounded-xl shadow-2xl"} flex w-full flex-col overflow-hidden outline-none ${dark ? "bg-[#1c1f23] text-zinc-100" : "bg-white text-slate-900"}`}
      >
        <header
          className={`${mobile ? "scanner-sheet-head" : "items-start gap-4 p-5"} flex justify-between border-b ${dark ? "border-[#363b43]" : "border-slate-200"}`}
        >
          <div className={mobile ? "min-w-0" : undefined}>
            <h2 id="datasheet-title" className="text-lg font-semibold">
              Importar ficha técnica
            </h2>
            {!mobile && <p
              className={`mt-1 text-sm ${dark ? "text-zinc-400" : "text-slate-600"}`}
            >
              Extrae modelos, revisa sus datos y decide cómo incorporarlos al
              catálogo.
            </p>}
          </div>
          <div className="flex gap-1">
            <button
              type="button"
              className={mobile ? "scanner-sheet-icon" : secondary}
              aria-label="Configurar inteligencia artificial"
              onClick={() => state.openSettingsModal("ai")}
            >
              <Settings size={16} />
            </button>
            <button
              type="button"
              className={mobile ? "scanner-sheet-icon" : secondary}
              aria-label="Cerrar ficha técnica"
              onClick={closeAIDatasheetModal}
            >
              <X size={16} />
            </button>
          </div>
        </header>
        {(error || saved) && (
          <div className={mobile ? "scanner-sheet-feedback space-y-2 px-4 pt-3" : "shrink-0 max-h-48 overflow-y-auto space-y-2 px-5 pt-4"}>
          {error && (
            <p
              role="alert"
              className={`flex gap-2 rounded-lg p-3 text-sm ${dark ? "bg-rose-950 text-rose-100" : "bg-rose-50 text-rose-800"}`}
            >
              <AlertCircle size={18} className="shrink-0" />
              {error}
            </p>
          )}
          {saved && (
            <p
              role="status"
              className={`flex gap-2 rounded-lg p-3 text-sm ${dark ? "bg-emerald-950 text-emerald-100" : "bg-emerald-50 text-emerald-900"}`}
            >
              <Check size={18} className="shrink-0" />
              {saved}
            </p>
          )}
          </div>
        )}
        <main className={`flex-1 space-y-5 overflow-y-auto ${mobile ? "scanner-sheet-body" : "p-5"}`}>
          {ai.kind === "none" && ai.reason !== "checking" && (
            <p
              className={`rounded-lg p-3 text-sm ${dark ? "bg-amber-950 text-amber-100" : "bg-amber-50 text-amber-900"}`}
            >
              {ai.message}
            </p>
          )}
          {!data && (
            <>
              <input
                ref={input}
                type="file"
                className="hidden"
                accept="application/pdf,image/png,image/jpeg,image/webp"
                onChange={(event) => selectFile(event.target.files?.[0])}
              />
              <button
                type="button"
                disabled={busy}
                onClick={() => input.current?.click()}
                onDragOver={(event) => event.preventDefault()}
                onDrop={(event) => {
                  event.preventDefault();
                  selectFile(event.dataTransfer.files[0]);
                }}
                className={`flex min-h-40 w-full flex-col items-center justify-center gap-3 rounded-xl border-2 border-dashed p-6 focus-visible:ring-2 focus-visible:ring-emerald-500 ${dark ? "border-zinc-600 bg-[#141619]" : "border-slate-300 bg-slate-50"}`}
              >
                {file ? <FileText size={26} /> : <Upload size={26} />}
                <span className="text-sm font-medium">
                  {file ? file.name : mobile ? "Elige una ficha" : "Elige una ficha o arrástrala aquí"}
                </span>
                <span
                  className={`text-sm ${dark ? "text-zinc-400" : "text-slate-600"}`}
                >
                  {file
                    ? `${(file.size / 1024 / 1024).toFixed(1)} MB · Cambiar archivo`
                    : "PDF, PNG, JPG o WebP · Hasta 8 MB"}
                </span>
              </button>
              {!mobile && <p
                className={`text-sm ${dark ? "text-zinc-400" : "text-slate-600"}`}
              >
                Los datos desconocidos quedan vacíos. Revisa las variantes antes
                de guardar; importar una ficha no cambia propuestas existentes.
              </p>}
            </>
          )}
          {busy && (
            <p
              role="status"
              aria-live="polite"
              className="flex items-center gap-2 text-sm"
            >
              <Loader2 size={18} className="animate-spin" />
              {progress}
            </p>
          )}
          {data && (
            <fieldset disabled={busy || !!receipt} className="space-y-5 min-w-0">
              <label className={`flex items-start gap-2 text-sm${mobile ? " scanner-sheet-row" : ""}`}>
                <input type="checkbox" checked={linkDatasheet} onChange={event => setLinkDatasheet(event.target.checked)} />
                <span>Vincular este documento a los equipos guardados
                  {!mobile && <small className="block opacity-75">Requiere cuenta y conexión para subirlo. Los equipos se guardan localmente aunque falle la conexión.</small>}
                </span>
              </label>
              <div className="grid gap-4 sm:grid-cols-2">
                <label className="text-sm font-medium">
                  Fabricante
                  <input
                    className={`${control} mt-1`}
                    value={data.brand}
                    onChange={(event) => {
                      setSaved(null);
                      setData({ ...data, brand: event.target.value });
                    }}
                  />
                </label>
                <div className="self-end">
                  <p className="text-sm font-medium">
                    {datasheetTitle(data)}
                  </p>
                  <p
                    className={`mt-1 text-sm ${dark ? "text-zinc-400" : "text-slate-600"}`}
                  >
                    {data.equipmentType === "panel"
                      ? "Paneles solares"
                      : data.equipmentType === "inverter"
                        ? "Inversores"
                        : "Baterías"}{" "}
                    · {data.variants.length} variantes
                  </p>
                </div>
              </div>
              {!!data.warnings?.length && (
                <div
                  role="status"
                  className={`rounded-lg p-3 text-sm ${dark ? "bg-[#30291c] text-amber-100" : "bg-amber-50 text-amber-950"}`}
                >
                  <p className="font-medium">
                    Algunos datos de la ficha no se pudieron usar:
                  </p>
                  <ul className="mt-1 list-disc space-y-0.5 pl-5">
                    {data.warnings.map((warning, i) => (
                      <li key={i}>{warning}</li>
                    ))}
                  </ul>
                  <p className="mt-1">Revísalos y complétalos a mano si hace falta.</p>
                </div>
              )}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <label className={`flex items-center gap-2 text-sm${mobile ? " scanner-sheet-row" : ""}`}>
                  <input
                    type="checkbox"
                    checked={count === data.variants.length}
                    onChange={(event) => {
                      setSaved(null);
                      setData({
                        ...data,
                        variants: data.variants.map((v) => ({
                          ...v,
                          selected: event.target.checked,
                        })),
                      });
                    }}
                  />
                  {count} de {data.variants.length} seleccionadas
                </label>
                <button
                  className={`${secondary}${mobile ? " min-h-[44px]" : ""}`}
                  onClick={() => {
                    setData(null);
                    setFile(null);
                    setSaved(null);
                    setError(null);
                  }}
                >
                  Analizar otro documento
                </button>
              </div>
              <div
                className={`divide-y border-y ${dark ? "divide-[#363b43] border-[#363b43]" : "divide-slate-200 border-slate-200"}`}
              >
                {data.variants.map((v, index) => (
                  <section key={v.id} className="space-y-3 py-4">
                    <div className="flex items-start gap-3">
                      {mobile ? (
                        <label className="scanner-sheet-check">
                          <input
                            type="checkbox"
                            aria-label={`Seleccionar ${v.displayName || v.modelCode}`}
                            checked={!!v.selected}
                            onChange={() => edit(v.id, { selected: !v.selected })}
                          />
                        </label>
                      ) : (
                      <input
                        type="checkbox"
                        aria-label={`Seleccionar ${v.displayName || v.modelCode}`}
                        checked={!!v.selected}
                        className="mt-3"
                        onChange={() => edit(v.id, { selected: !v.selected })}
                      />
                      )}
                      <div className="grid flex-1 gap-3 sm:grid-cols-[1fr_2fr]">
                        <label className="text-sm">
                          Modelo
                          <input
                            className={`${control} mt-1`}
                            value={v.modelCode}
                            onChange={(event) =>
                              edit(v.id, { modelCode: event.target.value })
                            }
                          />
                        </label>
                        <label className="text-sm">
                          Nombre en catálogo
                          <input
                            className={`${control} mt-1`}
                            value={v.displayName}
                            onChange={(event) =>
                              edit(v.id, { displayName: event.target.value })
                            }
                          />
                        </label>
                      </div>
                    </div>
                    <div className={`${mobile ? "ml-0" : "ml-7"} grid grid-cols-2 gap-3 sm:grid-cols-4`}>
                      {technicalFields[data.equipmentType]
                        .slice(0, 4)
                        .map(([key, label]) => (
                          <label key={key} className="text-sm">
                            {label}
                            {key === "maxPvPowerKW" &&
                              v.maxPvPowerSource === "estimated" && (
                                <strong className="ml-1 rounded bg-amber-100 px-1 text-xs text-amber-900">
                                  estimado
                                </strong>
                              )}
                            <input
                              type="number"
                              step="any"
                              value={v[key] ?? ""}
                              placeholder="Sin dato"
                              className={`${control} mt-1`}
                              onChange={(event) =>
                                edit(v.id, {
                                  [key]:
                                    event.target.value === ""
                                      ? undefined
                                      : Number(event.target.value),
                                  // Typing a value replaces the estimate and its mark.
                                  ...(key === "maxPvPowerKW"
                                    ? { maxPvPowerSource: undefined }
                                    : {}),
                                })
                              }
                            />
                          </label>
                        ))}
                    </div>
                    {data.equipmentType === "inverter" &&
                      v.maxPvPowerEstimateKW !== undefined &&
                      (v.maxPvPowerKW === undefined ||
                        v.maxPvPowerSource === "estimated") && (
                        <label className="ml-7 flex items-start gap-2 text-sm">
                          <input
                            type="checkbox"
                            className="mt-1"
                            checked={v.maxPvPowerSource === "estimated"}
                            onChange={(event) =>
                              edit(
                                v.id,
                                event.target.checked
                                  ? {
                                      maxPvPowerKW: v.maxPvPowerEstimateKW,
                                      maxPvPowerSource: "estimated",
                                    }
                                  : {
                                      maxPvPowerKW: undefined,
                                      maxPvPowerSource: undefined,
                                    },
                              )
                            }
                          />
                          <span>
                            Usar estimación: {v.maxPvPowerEstimateKW} kW
                            <small className="block opacity-75">
                              Estimado a partir de MPPT, corriente y tensión de
                              la ficha (la ficha no publica la FV máxima).
                            </small>
                          </span>
                        </label>
                      )}
                    <details className="ml-7 text-sm">
                      <summary className="cursor-pointer py-1 font-medium focus-visible:ring-2 focus-visible:ring-emerald-500">
                        Más especificaciones
                      </summary>
                      <div className="mt-2 grid grid-cols-2 gap-3 sm:grid-cols-4">
                        {technicalFields[data.equipmentType]
                          .slice(4)
                          .map(([key, label]) => (
                            <label key={key}>
                              {label}
                              <input
                                type="number"
                                step="any"
                                value={v[key] ?? ""}
                                placeholder="Sin dato"
                                className={`${control} mt-1`}
                                onChange={(event) =>
                                  edit(v.id, {
                                    [key]:
                                      event.target.value === ""
                                        ? undefined
                                        : Number(event.target.value),
                                  })
                                }
                              />
                            </label>
                          ))}
                        {["dimensions", "voltageMPPT", "batteryVoltageRange", "chemistry"]
                          .filter(
                            (key) =>
                              key === "dimensions" ||
                              (key === "voltageMPPT" || key === "batteryVoltageRange"
                                ? data.equipmentType === "inverter"
                                : data.equipmentType === "battery"),
                          )
                          .map((key) => (
                            <label key={key}>
                              {key === "dimensions"
                                ? "Dimensiones (mm)"
                                : key === "chemistry"
                                  ? "Química"
                                  : key === "batteryVoltageRange"
                                    ? "Tensión de batería"
                                    : "Rango MPPT"}
                              <input
                                value={String(
                                  v[key as keyof ExtractedEquipmentVariant] ??
                                    "",
                                )}
                                className={`${control} mt-1`}
                                placeholder="Sin dato"
                                onChange={(event) =>
                                  edit(v.id, {
                                    [key]: event.target.value || undefined,
                                  })
                                }
                              />
                            </label>
                          ))}
                      </div>
                    </details>
                    {v.matchedEquipmentId && (
                      <div
                        className={`ml-7 space-y-2 rounded-lg p-3 text-sm ${dark ? "bg-[#30291c] text-amber-100" : "bg-amber-50 text-amber-950"}`}
                      >
                        <p>
                          Posible coincidencia:{" "}
                          <strong>{v.matchedDisplayName}</strong>
                        </p>
                        <p>
                          {v.matchReason}. Revisa el modelo; similitud no
                          implica equivalencia.
                        </p>
                        <div className="flex flex-wrap gap-3">
                          {(["update", "create_new"] as const).map((action) => (
                            <label
                              key={action}
                              className="flex cursor-pointer items-center gap-2"
                            >
                              <input
                                type="radio"
                                name={`action-${index}`}
                                checked={v.action === action}
                                onChange={() => edit(v.id, { action })}
                              />
                              {action === "update"
                                ? "Actualizar este equipo"
                                : "Crear modelo independiente"}
                            </label>
                          ))}
                        </div>
                        <p>
                          {v.action === "update"
                            ? "Se actualizan nombre, modelo y datos presentes; se conservan ID, proveedores y precios."
                            : "Usa un nombre diferente si representa otra variante."}
                        </p>
                      </div>
                    )}
                  </section>
                ))}
              </div>
            </fieldset>
          )}
          {!canEdit && (
            <p className="text-sm">
              Tu cuenta solo puede consultar el catálogo.
            </p>
          )}
        </main>
        <footer
          className={`${mobile ? "scanner-sheet-foot" : "flex items-center justify-between gap-3 p-4"} border-t ${dark ? "border-[#363b43]" : "border-slate-200"}`}
        >
          <button className={mobile ? `${secondary} scanner-sheet-secondary` : secondary} onClick={closeAIDatasheetModal}>
            {saved ? "Volver al catálogo" : "Cerrar"}
          </button>
          {receipt ? (
            <div className="scanner-sheet-primary flex items-center gap-3 text-sm" role="status">
              <span>{busy ? "Guardado local · Adjuntando ficha…" : "Equipos guardados localmente"}</span>
              {attachmentPending && !busy && canEdit && (
                <button type="button" className={secondary} onClick={() => void attach(receipt)}>
                  Reintentar adjunto
                </button>
              )}
            </div>
          ) : data ? (
            <button
              type="button"
              onClick={save}
              disabled={!count || !canEdit || !!saved || busy}
              className="scanner-sheet-primary rounded-lg bg-emerald-700 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-800 focus-visible:ring-2 focus-visible:ring-emerald-500 disabled:opacity-50"
            >
              {busy ? "Guardando…" : `Guardar ${count} variantes`}
            </button>
          ) : (
            <button
              type="button"
              onClick={scan}
              disabled={!file || busy || !aiReady(ai)}
              className="scanner-sheet-primary rounded-lg bg-emerald-700 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-800 focus-visible:ring-2 focus-visible:ring-emerald-500 disabled:opacity-50"
            >
              {busy ? "Analizando…" : "Analizar ficha"}
            </button>
          )}
        </footer>
      </div>
    </div>
  );
};
