import { can, type PermissionSubject } from '../../../../shared/permissions';

const canEditTariffs = (user: PermissionSubject | null | undefined) => can(user, 'tariffs', 'edit');
import { DEFAULT_GRID_EXPORT_FEE_PCT } from '../../../../shared/assumptions';
import React, { useState, useRef, useEffect, useMemo } from 'react';
import { useSimulationStore } from '../../../store/useSimulationStore';
import { useShallow } from 'zustand/react/shallow';
import { GlobalTariffMatrix, UtilityDistributor } from '../../../types/tariffs';
import { getTariffSource, gridUseChargeReference, tariffSourceFieldLabel } from '../../../utils/aiTariffContext';
import { activeAiModel } from '../../../store/slices/aiSlice';
import { GeminiTariffService } from '../../../services/geminiTariffService';
import { applyTariffScanReview, describeTariffSource, PENDING_TARIFF_SOURCE, summarizeTariffScan, tariffScanRowKey, type TariffProvenanceDecision, type TariffScanReview } from '../../../utils/tariffExtraction';
import { X, Sparkles, Upload, FileText, CheckCircle2, AlertCircle, RefreshCw, Cloud, Receipt } from 'lucide-react';
import { openAiClient } from '../../../features/ai/aiClient';
import { readFileAsDataUrl, useScanRun } from '../../common/scanner/scanRun';

interface AITariffResolutionModalProps { isOpen: boolean; onClose: () => void; }

const DISTRIBUTORS: UtilityDistributor[] = ['EDEESTE', 'EDESUR', 'EDENORTE', 'CEPM'];
const STALE_DRAFT = 'El pliego cambió desde la extracción. Vuelve a escanear para conservar los cambios recientes.';
const HINT = 'text-[11px] text-slate-500 dark:text-zinc-400';
const PROVENANCE_INPUT = 'px-3 py-1.5 rounded-lg border border-slate-200 dark:border-[#27272a] bg-white dark:bg-[#121214] font-mono disabled:opacity-50';
const NOTE = 'rounded-xl border p-3 text-xs';
const NOTE_AMBER = `${NOTE} border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200`;
const NOTE_EMERALD = `${NOTE} border-emerald-200 bg-emerald-50 text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/30 dark:text-emerald-200`;

export const AITariffResolutionModal: React.FC<AITariffResolutionModalProps> = ({ isOpen, onClose }) => {
  const { activeModel, setTariffMatrix, syncTariffsWithServer, syncSettings, tariffMatrix, sessionGeneration } =
    useSimulationStore(useShallow((s) => ({ activeModel: activeAiModel(s), setTariffMatrix: s.setTariffMatrix, syncTariffsWithServer: s.syncTariffsWithServer, syncSettings: s.syncSettings, tariffMatrix: s.tariffMatrix, sessionGeneration: s.sessionGeneration })));

  const [file, setFile] = useState<File | null>(null);
  const [fileBase64, setFileBase64] = useState<string | null>(null);
  const [mimeType, setMimeType] = useState('application/pdf');
  const [userNotes, setUserNotes] = useState('');
  const [isProcessing, setIsProcessing] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [review, setReview] = useState<TariffScanReview | null>(null);
  // Procedencia que confirma el usuario cuando el documento no cita resolución (prellenada, nunca aplicada sola).
  const [provenanceKind, setProvenanceKind] = useState<TariffProvenanceDecision['kind']>('resolution');
  const [provenanceResolution, setProvenanceResolution] = useState('');
  const [provenanceDate, setProvenanceDate] = useState('');
  const [provenancePeriod, setProvenancePeriod] = useState('');
  const [selectedDistributorTab, setSelectedDistributorTab] = useState<UtilityDistributor>('EDEESTE');
  const [isSyncingCloud, setIsSyncingCloud] = useState(false);
  const [appliedSuccess, setAppliedSuccess] = useState(false);
  const [reviewConfirmed, setReviewConfirmed] = useState(false);
  const draftBasis = useRef<GlobalTariffMatrix | null>(null);
  const scan = useScanRun();
  useEffect(() => {
    scan.cancel(); setIsProcessing(false);
    setIsSyncingCloud(false); setReview(null); setReviewConfirmed(false); setAppliedSuccess(false); draftBasis.current = null;
    return scan.cancel;
  }, [isOpen, sessionGeneration, scan]);

  // Matriz que se aplicaría con la procedencia y las tarifas nuevas elegidas; un error de procedencia bloquea aplicar.
  const { extractedMatrix, previewError } = useMemo(() => {
    if (!review) return { extractedMatrix: null, previewError: null };
    const decision: TariffProvenanceDecision = provenanceKind === 'resolution'
      ? { kind: 'resolution', resolutionCode: provenanceResolution, effectiveDate: provenanceDate }
      : { kind: 'distributor_table', period: provenancePeriod };
    try { return { extractedMatrix: applyTariffScanReview(review, decision), previewError: null }; } catch (error: any) { return { extractedMatrix: null, previewError: String(error?.message || error) }; }
  }, [review, provenanceKind, provenanceResolution, provenanceDate, provenancePeriod]);
  // Cambiar la procedencia invalida el contraste confirmado.
  const editReview = <T,>(setter: (value: T) => void) => (value: T) => { setter(value); setReviewConfirmed(false); setAppliedSuccess(false); };

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  // El foco entra en el diálogo: su Escape es suyo (aria-modal) y no cierra ni retrocede Ajustes.
  const dialogRef = useRef<HTMLDivElement>(null);
  useEffect(() => { if (isOpen) dialogRef.current?.focus({ preventScroll: true }); }, [isOpen]);
  if (!isOpen) return null;

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const selected = e.target.files?.[0];
    if (!selected) return;
    scan.cancel();
    setIsProcessing(false);
    setFileBase64(null);
    setReviewConfirmed(false);
    const live = scan.current();
    if (selected.size > 20 * 1024 * 1024) { setFile(null); setErrorMessage('El documento no puede superar 20 MB.'); return; }
    setFile(selected);
    setErrorMessage(null);
    setReview(null);
    setAppliedSuccess(false);
    setMimeType(selected.type || (selected.name.endsWith('.pdf') ? 'application/pdf' : 'image/jpeg'));
    void readFileAsDataUrl(selected).then(
      (result) => { if (live()) setFileBase64(result.split(',')[1]); },
      () => { if (live()) setErrorMessage('Error al leer el archivo seleccionado.'); },
    );
  };

  const handleScan = async () => {
    if (!fileBase64) return setErrorMessage('Por favor selecciona un archivo PDF o imagen de la resolución tarifaria.');
    const run = scan.begin();
    const session = useSimulationStore.getState().sessionGeneration;
    const isCurrent = () => run.live() && session === useSimulationStore.getState().sessionGeneration;
    setReviewConfirmed(false);
    draftBasis.current = tariffMatrix;
    setIsProcessing(true);
    setErrorMessage(null);
    setReview(null);
    setAppliedSuccess(false);
    try {
      const client = await openAiClient();
      if (!isCurrent()) return;
      const scanned = await GeminiTariffService.scanTariffDocument({ fileBase64, mimeType, userPromptNotes: userNotes, client, preferredModel: activeModel, currentMatrix: tariffMatrix, signal: run.signal });
      if (!isCurrent()) return;
      const decision = scanned.defaultDecision;
      setProvenanceKind(decision.kind);
      setProvenanceResolution(decision.kind === 'resolution' ? decision.resolutionCode : '');
      setProvenanceDate(decision.kind === 'resolution' ? decision.effectiveDate : scanned.document.effectiveDate ?? '');
      setProvenancePeriod(decision.kind === 'distributor_table' ? decision.period : scanned.document.effectiveDate?.slice(0, 7) ?? '');
      setReview(scanned);
      setSelectedDistributorTab(scanned.rows[0]?.distributor ?? scanned.gridUseCharges[0]?.distributor ?? 'EDEESTE');
    } catch (err: any) {
      if (isCurrent()) setErrorMessage(err.message || 'Error al procesar el pliego tarifario con IA.');
    } finally {
      if (isCurrent()) setIsProcessing(false);
    }
  };

  /** Aplica la matriz revisada en este dispositivo; falla si el pliego cambió desde que se extrajo el borrador. */
  const applyLocal = () => {
    if (!extractedMatrix || !reviewConfirmed) return false;
    if (draftBasis.current !== useSimulationStore.getState().tariffMatrix) { setErrorMessage(STALE_DRAFT); return false; }
    setTariffMatrix(extractedMatrix);
    draftBasis.current = useSimulationStore.getState().tariffMatrix;
    return true;
  };
  const handleApplyLocal = () => { if (applyLocal()) setAppliedSuccess(true); };
  const handleApplyAndSyncCloud = async () => {
    if (!applyLocal()) return;
    const live = scan.current();
    const session = useSimulationStore.getState().sessionGeneration;
    setIsSyncingCloud(true);
    try {
      const res = await syncTariffsWithServer();
      if (!live() || session !== useSimulationStore.getState().sessionGeneration) return;
      if (res.success) setAppliedSuccess(true);
      else setErrorMessage(`Aplicado localmente, pero falló la sincronización en la nube: ${res.message}`);
    } finally {
      if (live()) setIsSyncingCloud(false);
    }
  };

  const tableMatrix = review ? extractedMatrix ?? review.preview : null;
  const schedule = tableMatrix?.schedules[selectedDistributorTab];
  const rowStatus = new Map((review?.rows ?? []).map((row) => [tariffScanRowKey(row), row]));
  const unsupportedRows = (review?.rows ?? []).filter((row) => row.status === 'unsupported');
  const suggestionId = review?.suggestion ? 'tariff-provenance-suggestion' : undefined;

  return (
    <div className="mobile-sheet-backdrop fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/70 backdrop-blur-xs animate-fadeIn">
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="ai-tariff-title" tabIndex={-1} onKeyDown={(event) => { if (event.key === 'Escape') { event.preventDefault(); onClose(); } }}
        className="mobile-sheet bg-white dark:bg-[#18181b] border border-slate-200 dark:border-[#27272a] rounded-3xl w-full max-w-4xl max-h-[90vh] flex flex-col shadow-2xl overflow-hidden focus:outline-none">
        <div className="mobile-sheet-head p-6 pb-4 border-b border-slate-100 dark:border-[#27272a] flex items-center justify-between">
          <div className="flex min-w-0 items-center gap-3">
            <div className="mobile-hide w-10 h-10 rounded-2xl bg-amber-500/10 dark:bg-amber-500/20 text-amber-600 dark:text-amber-400 flex items-center justify-center"><Sparkles className="w-5 h-5" /></div>
            <div>
              <h3 id="ai-tariff-title" className="text-lg font-bold text-slate-900 dark:text-white flex items-center gap-2">
                Escanear Resolución Tarifaria con IA
                <span className="mobile-hide text-[10px] px-2 py-0.5 rounded-full bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300 font-semibold uppercase tracking-wider border border-amber-200/50">Admin & Regulaciones</span>
              </h3>
              <p className="mobile-hide text-xs text-slate-500 dark:text-zinc-400">Extrae un borrador del documento y revisa sus cargos antes de actualizar el pliego.</p>
            </div>
          </div>
          <button onClick={onClose} aria-label="Cerrar" className="mobile-icon-button p-2 rounded-xl text-slate-400 hover:text-slate-700 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-[#27272a] transition-colors cursor-pointer">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="mobile-sheet-body p-6 overflow-y-auto flex flex-col gap-6">
          {errorMessage && (
            <div className="p-4 rounded-2xl bg-rose-50 border border-rose-200 dark:bg-rose-950/30 dark:border-rose-900/50 text-rose-800 dark:text-rose-300 text-xs flex items-start gap-3">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <div className="flex-1">{errorMessage}</div>
            </div>
          )}
          {appliedSuccess && (
            <div className="p-4 rounded-2xl bg-emerald-50 border border-emerald-200 dark:bg-emerald-950/30 dark:border-emerald-900/50 text-emerald-800 dark:text-emerald-300 text-xs flex items-center gap-3">
              <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
              <span className="font-semibold">¡Pliego tarifario aplicado y actualizado exitosamente!</span>
            </div>
          )}

          {/* Carga del documento */}
          {!review && (
            <div className="flex flex-col gap-4">
              <div onClick={() => fileInputRef.current?.click()}
                className={`border-2 border-dashed rounded-3xl p-8 flex flex-col items-center justify-center text-center cursor-pointer transition-all ${file ? 'border-amber-400 bg-amber-50/20 dark:border-amber-500/40 dark:bg-amber-950/10' : 'border-slate-300 dark:border-[#27272a] hover:border-amber-400 dark:hover:border-amber-500/50 hover:bg-slate-50 dark:hover:bg-[#222226]'}`}>
                <input ref={fileInputRef} type="file" accept="application/pdf,image/png,image/jpeg,image/webp" onChange={handleFileChange} className="hidden" />
                <div className="w-14 h-14 rounded-2xl bg-amber-500/10 dark:bg-amber-500/20 text-amber-600 dark:text-amber-400 flex items-center justify-center mb-3">
                  {file ? <FileText className="w-7 h-7" /> : <Upload className="w-7 h-7" />}
                </div>
                {file ? (
                  <div>
                    <p className="text-sm font-bold text-slate-800 dark:text-zinc-200">{file.name}</p>
                    <p className="text-xs text-slate-400 mt-1">{(file.size / 1024 / 1024).toFixed(2)} MB • Clic para cambiar archivo</p>
                  </div>
                ) : (
                  <div>
                    <p className="text-sm font-semibold text-slate-700 dark:text-zinc-300">Selecciona el PDF o imagen de la resolución</p>
                    <p className="text-xs text-slate-400 mt-1">Resoluciones de la SIE (ej. SIE-121-2026-TF), cuadros de EDEESTE, EDESUR o EDENORTE, o tarifarios de CEPM (PDF, JPG, PNG). Solo República Dominicana.</p>
                  </div>
                )}
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-zinc-300 mb-1.5">Notas o consideraciones específicas para la IA (Opcional)</label>
                <input type="text" placeholder="Ej: Pliego correspondiente a agosto 2026 para EDESUR y EDEESTE..." value={userNotes} onChange={(e) => setUserNotes(e.target.value)}
                  className="w-full px-4 py-2.5 rounded-xl text-xs border border-slate-200 dark:border-[#27272a] bg-white dark:bg-[#121214] text-slate-800 dark:text-zinc-200 focus:outline-hidden" />
              </div>
              <button onClick={handleScan} disabled={!fileBase64 || isProcessing}
                className="w-full py-3.5 px-6 rounded-2xl text-sm font-bold flex items-center justify-center gap-2 cursor-pointer transition-all bg-gradient-to-r from-amber-600 to-amber-500 text-white hover:from-amber-500 hover:to-amber-400 shadow-md disabled:opacity-50 disabled:cursor-not-allowed">
                {isProcessing ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
                <span>{isProcessing ? 'Analizando resolución con IA...' : 'Extraer Pliego Tarifario con IA'}</span>
              </button>
            </div>
          )}

          {/* Revisión de la matriz extraída */}
          {review && tableMatrix && (
            <div className="flex flex-col gap-5 animate-fadeIn">
              <div className="bg-slate-50 dark:bg-[#1f1f23] p-4 rounded-2xl border border-slate-200/80 dark:border-[#2b2b30] flex flex-col md:flex-row md:items-center justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <Receipt className="w-4 h-4 text-amber-500" />
                    <span className="text-sm font-bold text-slate-900 dark:text-white">{review.document.resolutionCode ?? 'El documento no cita resolución'}</span>
                    <span className="text-[11px] px-2 py-0.5 rounded-md bg-emerald-100 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300 font-semibold font-mono">Vigencia: {review.document.effectiveDate ?? 'no indicada'}</span>
                  </div>
                  <p className="text-xs text-slate-500 dark:text-zinc-400 mt-1">
                    Publicado por: <span className="font-semibold text-slate-700 dark:text-zinc-300">{review.document.publishedBy ?? 'no indicado'}</span>
                  </p>
                  <p className={`${HINT} mt-0.5`} data-testid="tariff-scan-origin">
                    Origen: {review.origin.country ?? 'país no indicado'} · {review.origin.regulator ? `regulador ${review.origin.regulator}` : 'regulador no citado'} · {review.origin.currency ?? 'moneda por tarifa'}
                  </p>
                  {review.notes && <p className={`${HINT} mt-0.5 italic`}>{review.notes}</p>}
                </div>
                <button onClick={() => setReview(null)} className="text-xs font-semibold text-amber-600 dark:text-amber-400 hover:underline cursor-pointer self-start md:self-auto">Volver a escanear</button>
              </div>

              <div data-testid="tariff-scan-summary" className={review.priceChanges ? NOTE_AMBER : NOTE_EMERALD}>{summarizeTariffScan(review)}</div>

              {review.provenanceRequired && (
                <fieldset className="rounded-xl border border-slate-200 dark:border-[#27272a] p-3 text-xs text-slate-700 dark:text-zinc-300 flex flex-col gap-2" data-testid="tariff-scan-provenance" aria-describedby="tariff-provenance-help">
                  <legend className="px-1 font-semibold">Procedencia del cuadro (obligatoria)</legend>
                  <p id="tariff-provenance-help" className={HINT}>
                    El documento no {review.document.resolutionCode ? 'indica una fecha de inicio válida' : 'cita la resolución'}. Indica la resolución que lo respalda o márcalo como cuadro de la distribuidora sin resolución citada. Nada se aplica hasta que lo confirmes.
                  </p>
                  <div className="flex flex-col gap-1.5">
                    <label className="flex items-center gap-2">
                      <input type="radio" name="tariff-provenance" aria-describedby={suggestionId} checked={provenanceKind === 'resolution'} onChange={() => editReview(setProvenanceKind)('resolution')} />
                      <span>Resolución que lo respalda</span>
                    </label>
                    <div className="pl-6 flex flex-col sm:flex-row gap-2">
                      <div className="flex-1 flex flex-col gap-1">
                        <label htmlFor="tariff-provenance-resolution" className={HINT}>Resolución</label>
                        <input id="tariff-provenance-resolution" type="text" placeholder="Ej: SIE-121-2026-TF" aria-describedby={suggestionId} value={provenanceResolution}
                          disabled={provenanceKind !== 'resolution'} onChange={(event) => editReview(setProvenanceResolution)(event.target.value)} className={PROVENANCE_INPUT} />
                      </div>
                      <div className="flex flex-col gap-1">
                        <label htmlFor="tariff-provenance-date" className={HINT}>Fecha de inicio</label>
                        <input id="tariff-provenance-date" type="date" aria-describedby={suggestionId} value={provenanceDate}
                          disabled={provenanceKind !== 'resolution'} onChange={(event) => editReview(setProvenanceDate)(event.target.value)} className={PROVENANCE_INPUT} />
                      </div>
                    </div>
                    {review.suggestion && (
                      <p id="tariff-provenance-suggestion" className={`pl-6 ${HINT}`}>
                        Sugerida: <span className="font-mono">{review.suggestion.resolutionCode}</span> ({review.suggestion.reason}). Compruébala antes de aplicar.
                      </p>
                    )}
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <label className="flex items-center gap-2">
                      <input type="radio" name="tariff-provenance" aria-describedby="tariff-provenance-period-help" checked={provenanceKind === 'distributor_table'} onChange={() => editReview(setProvenanceKind)('distributor_table')} />
                      <span>Cuadro de la distribuidora sin resolución citada</span>
                    </label>
                    <div className="pl-6 flex flex-col gap-1">
                      <label htmlFor="tariff-provenance-period" className={HINT}>Vigencia (mes y año, obligatoria)</label>
                      <input id="tariff-provenance-period" type="month" aria-describedby="tariff-provenance-period-help" value={provenancePeriod}
                        disabled={provenanceKind !== 'distributor_table'} onChange={(event) => editReview(setProvenancePeriod)(event.target.value)} className={`w-full sm:w-48 ${PROVENANCE_INPUT}`} />
                      <p id="tariff-provenance-period-help" className={HINT}>Se guarda como «Cuadro de la distribuidora sin resolución citada (AAAA-MM)», vigente desde el día 1 de ese mes.</p>
                    </div>
                  </div>
                </fieldset>
              )}

              {previewError && <div className={`${NOTE} border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-900/50 dark:bg-rose-950/30 dark:text-rose-300`}>{previewError}</div>}

              {unsupportedRows.length > 0 && (
                <div className={`${NOTE} border-sky-200 bg-sky-50 text-sky-900 dark:border-sky-900/50 dark:bg-sky-950/30 dark:text-sky-200 flex flex-col gap-1`} data-testid="tariff-scan-unsupported">
                  <span className="font-semibold">Tarifa no soportada todavía por SolarSim: no se incorpora</span>
                  <ul className="list-disc pl-4 space-y-0.5">
                    {unsupportedRows.map((row) => (
                      <li key={tariffScanRowKey(row)}><span className="font-mono font-semibold">{tariffScanRowKey(row)}</span>{row.name !== row.code ? ` · ${row.name}` : ''}</li>
                    ))}
                  </ul>
                </div>
              )}

              <div className={NOTE_AMBER}>Solo las tarifas documentadas se actualizan. Las restantes conservan su fuente anterior; la fecha de inicio no garantiza vigencia actual.</div>
              <div className="flex items-center gap-2 border-b border-slate-200 dark:border-[#27272a] pb-2">
                {DISTRIBUTORS.map((dist) => (
                  <button key={dist} onClick={() => setSelectedDistributorTab(dist)}
                    className={`px-3.5 py-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer ${selectedDistributorTab === dist ? 'bg-amber-500 text-white shadow-xs' : 'text-slate-600 dark:text-zinc-400 hover:bg-slate-100 dark:hover:bg-[#27272a]'}`}>
                    {dist}
                  </button>
                ))}
              </div>

              {/* Tarifas de la distribuidora seleccionada */}
              {schedule && (
                <div className="border border-slate-200/80 dark:border-[#27272a] rounded-2xl overflow-hidden bg-white dark:bg-[#121214]">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-50 dark:bg-[#1a1a1e] border-b border-slate-200 dark:border-[#27272a] text-slate-500 dark:text-zinc-400 font-semibold">
                      <tr>{['Código & Tipo', 'Tarifa Energía', 'Cargo Fijo', 'Cargo Potencia', 'Retención Excedentes', 'Fuente de la fila'].map((title) => <th key={title} className="p-3">{title}</th>)}</tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-[#222226] text-slate-700 dark:text-zinc-300">
                      {Object.values(schedule.tariffs ?? {}).map((tariff) => {
                        const scanned = rowStatus.get(`${selectedDistributorTab}/${tariff.code}`);
                        const source = getTariffSource(tableMatrix, tariff);
                        return (
                          <tr key={tariff.code} className="hover:bg-slate-50/60 dark:hover:bg-[#1a1a1e]/60">
                            <td className="p-3 font-semibold">
                              <span className="font-mono text-emerald-600 dark:text-emerald-400">{tariff.code}</span>
                              <span className="block text-[10px] text-slate-400 font-normal">{tariff.name}</span>
                              <span className="block text-[10px] font-normal mt-0.5">
                                {!scanned ? 'No figura en el documento' : scanned.status === 'unchanged' ? 'Sin cambios de precio' : `Cambia: ${scanned.changedFields.map(tariffSourceFieldLabel).join(', ')}`}
                              </span>
                            </td>
                            <td className="p-3 font-mono font-medium">
                              {tariff.currency === 'USD' ? <span>${tariff.baseEnergyRateUSD?.toFixed(3)} USD/kWh</span> : <span>RD$ {tariff.baseEnergyRateDOP?.toFixed(2)}/kWh</span>}
                              {tariff.blocks && tariff.blocks.length > 0 && <span className="block text-[10px] text-amber-600 dark:text-amber-400 font-sans">Escalonada ({tariff.blocks.length} bloques)</span>}
                            </td>
                            <td className="p-3 font-mono">
                              {tariff.currency === 'USD' ? `$${tariff.fixedChargeUSD?.toFixed(2) || '0.00'} USD` : `RD$ ${tariff.fixedChargeDOP?.toFixed(2) || '0.00'}`}
                              {tariff.fixedChargeTiersDOP && tariff.fixedChargeTiersDOP.length > 0 && (
                                <ul className="mt-1 space-y-0.5 text-[10px] font-sans text-amber-600 dark:text-amber-400" aria-label="Cargo fijo por rango de consumo">
                                  {tariff.fixedChargeTiersDOP.map((tier) => (
                                    <li key={tier.minKWh}>{tier.maxKWh === null ? `≥ ${tier.minKWh} kWh` : `${tier.minKWh}–${tier.maxKWh} kWh`}: RD$ {tier.chargeDOP.toFixed(2)}</li>
                                  ))}
                                </ul>
                              )}
                            </td>
                            <td className="p-3 font-mono">
                              {tariff.demandChargePerKWDOP ? `RD$ ${tariff.demandChargePerKWDOP.toFixed(2)}/kW` : tariff.demandChargePerKWUSD ? `$${tariff.demandChargePerKWUSD.toFixed(2)} USD/kW` : '—'}
                            </td>
                            <td className="p-3">
                              <span className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-[#27272a] text-[11px] font-semibold text-slate-600 dark:text-zinc-400">{tariff.netMeteringRetentionPct ?? DEFAULT_GRID_EXPORT_FEE_PCT}%</span>
                              {tariff.source?.fields && !tariff.source.fields.includes('netMeteringRetentionPct') && <span className="block text-[10px] mt-1">Política conservada; no extraída</span>}
                            </td>
                            <td className="p-3 text-xs">
                              {describeTariffSource(source)}
                              {source.fieldSources && <ul className="mt-2 space-y-1">{Object.entries(source.fieldSources).map(([field, fieldSource]) => <li key={field}>{tariffSourceFieldLabel(field)}: {describeTariffSource(fieldSource)}</li>)}</ul>}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}

              {schedule && (() => {
                const charge = gridUseChargeReference(tableMatrix, selectedDistributorTab);
                const fromDocument = charge.origin === 'matrix' && schedule.gridUseChargeSource?.resolutionCode === tableMatrix.resolutionCode;
                return (
                  <div className="rounded-xl border border-slate-200 dark:border-[#27272a] p-3 text-xs text-slate-700 dark:text-zinc-300" data-testid="grid-use-charge-review">
                    <span className="font-semibold">Cargo por uso de la red (SIE-007-2026) · {selectedDistributorTab}: </span>
                    <span className="font-mono">RD$ {charge.dopPerKWh.toFixed(2)}/kWh inyectado</span>
                    <span className={`block ${HINT} mt-0.5`}>
                      {fromDocument
                        ? `Leído del documento (${charge.resolutionCode === PENDING_TARIFF_SOURCE ? 'procedencia pendiente' : charge.resolutionCode}). Contrástalo con la tabla de la resolución.`
                        : charge.origin === 'matrix'
                          ? `No figura en este documento; se conserva el leído de ${charge.resolutionCode}.`
                          : `No figura en este documento; se mantiene el de fábrica (${charge.resolutionCode}, ${charge.period}).`}
                      {' '}Solo aplica a tarifas de un solo precio; cada propuesta guarda su propio cargo.
                    </span>
                  </div>
                );
              })()}

              <label className="flex items-start gap-2 text-xs text-slate-700 dark:text-zinc-300"><input type="checkbox" checked={reviewConfirmed} disabled={!extractedMatrix} onChange={(event) => setReviewConfirmed(event.target.checked)} />He contrastado cargos, rangos de cargo fijo, cargo por uso de la red, moneda, bloques, fechas y procedencia con el documento.</label>
              <div className="mobile-sticky-foot flex flex-col sm:flex-row items-center justify-end gap-3 pt-3 border-t border-slate-100 bg-white dark:border-[#27272a] dark:bg-[#18181b]">
                <button onClick={handleApplyLocal} disabled={isSyncingCloud || !reviewConfirmed || !extractedMatrix}
                  className="w-full sm:w-auto px-5 py-2.5 rounded-xl text-xs font-bold border border-slate-300 dark:border-[#3f3f46] text-slate-700 dark:text-zinc-200 hover:bg-slate-100 dark:hover:bg-[#27272a] transition-all cursor-pointer">
                  Aplicar tarifas revisadas
                </button>
                <button onClick={handleApplyAndSyncCloud} disabled={isSyncingCloud || !reviewConfirmed || !extractedMatrix || !syncSettings.authToken || !canEditTariffs(syncSettings.currentUser)}
                  className="w-full sm:w-auto px-5 py-2.5 rounded-xl text-xs font-bold bg-emerald-600 hover:bg-emerald-500 text-white flex items-center justify-center gap-2 shadow-sm transition-all cursor-pointer">
                  {isSyncingCloud ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Cloud className="w-3.5 h-3.5" />}
                  <span>{isSyncingCloud ? 'Sincronizando en la Nube...' : 'Aplicar & Sincronizar en la Nube'}</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
