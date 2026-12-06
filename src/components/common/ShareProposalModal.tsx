import React, { useState, useEffect, useRef } from 'react';
import { useCloudAccess } from '../../features/session/useCloudAccess';
import { CloudRestrictionHint } from '../../features/session/components/CloudRestrictionHint';
import {
  X,
  Share2,
  Globe,
  Copy,
  Check,
  ExternalLink,
  MessageCircle,
  Clock,
  Settings,
  AlertCircle,
  RefreshCw,
  Ban,
} from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import { ProjectSimulation, FinancialSummaryResult } from '../../types';
import { ShareProposalService, ShareResult, DEFAULT_WORKER_URL } from '../../services/shareProposalService';
import { RevokeShareLinkDialog } from './RevokeShareLinkDialog';
import { useSimulationStore } from '../../store/useSimulationStore';
import { useShallow } from 'zustand/react/shallow';
import { openExternalUrl } from '../../utils/openExternalUrl';
import { energyCalculationMode } from '../../../shared/applicationFeatures';
import { effectiveFeatureSettings } from '../../features/application/featurePolicy';
import { createShareRequestGuard } from './shareRequestGuard';
import { isSharePublishingAllowedInRuntime, SHARE_DISABLED_IN_RUNTIME_TEXT } from '../../platform/runtime';

interface ShareProposalModalProps {
  isOpen?: boolean;
  onClose?: () => void;
  isDark?: boolean;
  project?: ProjectSimulation;
  summary?: FinancialSummaryResult;
}

export const ShareProposalModal: React.FC<ShareProposalModalProps> = (props) => {
  const store = useSimulationStore(useShallow((s) => ({ isShareModalOpen: s.isShareModalOpen, closeShareModal: s.closeShareModal, sidebarTheme: s.sidebarTheme, getActiveProject: s.getActiveProject, getFinancialSummary: s.getFinancialSummary, syncSettings: s.syncSettings, sessionGeneration: s.sessionGeneration, openSettingsModal: s.openSettingsModal, projects: s.projects, activeProjectId: s.activeProjectId, energyMode: energyCalculationMode(effectiveFeatureSettings(s)) })));
  const isOpen = props.isOpen !== undefined ? props.isOpen : store.isShareModalOpen;
  const closeModal = props.onClose || store.closeShareModal;
  const isDark = props.isDark !== undefined ? props.isDark : store.sidebarTheme === 'dark';
  const project = props.project || store.getActiveProject();
  const summary = props.summary || store.getFinancialSummary();

  // Publicar escribe en la organización: sin sesión activa, versión válida, conexión o rol de edición, se explica antes.
  const access = useCloudAccess({ write: true });
  const [validityDays, setValidityDays] = useState<number>(7);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [storedShareResult, setShareResult] = useState<ShareResult | null>(null);
  const [resultScope, setResultScope] = useState<string>('');
  const requestScope = `${ShareProposalService.getHistoryScopeKey()}|${store.syncSettings.currentUser?.id || ''}|${store.sessionGeneration}|${project.id}`;
  const requestGuard = useRef(createShareRequestGuard());
  requestGuard.current.update(requestScope, isOpen);
  const onClose = () => {
    requestGuard.current.invalidate();
    closeModal();
  };
  useEffect(() => {
    requestGuard.current.update(requestScope, isOpen);
    return () => requestGuard.current.invalidate();
  }, []);
  const shareResult = resultScope === requestScope ? storedShareResult : null;
  const [copied, setCopied] = useState<boolean>(false);
  const [showSettings, setShowSettings] = useState<boolean>(false);
  const [workerUrl, setWorkerUrl] = useState<string>(ShareProposalService.getWorkerUrl());
  const [showRevokeConfirm, setShowRevokeConfirm] = useState<boolean>(false);
  const [isRevoking, setIsRevoking] = useState<boolean>(false);
  const [revokeError, setRevokeError] = useState<string | null>(null);
  const [revokedNotice, setRevokedNotice] = useState<string | null>(null);

  useEffect(() => {
    if (isOpen) {
      setIsLoading(false);
      setResultScope(requestScope);
      // Check if there is an active cached share link for this project
      const cached = ShareProposalService.getLastSharedInfo(project.id);
      if (cached) {
        setShareResult({
          success: true,
          id: cached.id,
          shareUrl: cached.shareUrl,
          expiresAt: cached.expiresAt,
          validityDays: cached.validityDays,
        });
        setValidityDays(cached.validityDays || 7);
      } else {
        setShareResult(null);
      }
      setWorkerUrl(ShareProposalService.getWorkerUrl());
      setCopied(false);
      setShowSettings(false);
      setShowRevokeConfirm(false);
      setIsRevoking(false);
      setRevokeError(null);
      setRevokedNotice(null);
    }
  }, [isOpen, requestScope]);

  // El foco entra en el diálogo para que Escape lo cierre (y no llegue a Ajustes ni a la vista de detrás).
  const dialogRef = useRef<HTMLDivElement>(null);
  useEffect(() => { if (isOpen) dialogRef.current?.focus({ preventScroll: true }); }, [isOpen]);
  if (!isOpen) return null;
  const sharingAllowed = isSharePublishingAllowedInRuntime();

  const handleGenerateLink = async () => {
    const capturedScope = requestScope;
    const current = requestGuard.current.begin();
    setIsLoading(true);
    setCopied(false);
    setRevokedNotice(null);
    try {
      const result = await ShareProposalService.shareProposal(
        project,
        summary,
        validityDays,
        workerUrl
      );
      if (current()) { setResultScope(capturedScope); setShareResult(result); }
    } catch (err: any) {
      if (!current()) return;
      setResultScope(capturedScope);
      setShareResult({
        success: false,
        error: err?.message || 'Error inesperado al conectar con el servicio.',
      });
    } finally {
      if (current()) setIsLoading(false);
    }
  };

  const handleCopyLink = () => {
    if (!shareResult?.shareUrl) return;
    navigator.clipboard.writeText(shareResult.shareUrl);
    setCopied(true);
    setTimeout(() => setCopied(false), 2500);
  };

  const handleOpenBrowser = () => {
    if (!shareResult?.shareUrl) return;
    void openExternalUrl(shareResult.shareUrl);
  };

  const handleSaveWorkerUrl = () => {
    ShareProposalService.setWorkerUrl(workerUrl);
    setShowSettings(false);
  };

  const handleConfirmRevoke = async () => {
    if (!shareResult?.id) return;
    const capturedScope = requestScope;
    const current = requestGuard.current.begin();
    setIsRevoking(true);
    setRevokeError(null);
    try {
      const res = await ShareProposalService.revokeSharedLink(shareResult.id, workerUrl);
      if (!current()) return;
      if (!res.success) {
        setRevokeError(res.error || 'No se pudo revocar el enlace en el servidor.');
        return;
      }
      setShowRevokeConfirm(false);
      setResultScope(capturedScope);
      setShareResult(null);
      setRevokedNotice('Enlace revocado en el servidor. Ya no es accesible públicamente.');
    } finally {
      if (current()) setIsRevoking(false);
    }
  };

  const systemKWp = Number(summary?.systemCapacityKWp || 0).toFixed(2);
  const clientName = project.client?.name || 'Cliente';
  const quoteNumber = project.client?.quoteNumber || 'C-0001';
  const cleanClientPhone = (project.client?.contactPhone || '').replace(/[^0-9]/g, '');

  const whatsappText = encodeURIComponent(
    `☀️ *Propuesta Solar Fotovoltaica (${systemKWp} kWp)*\n` +
    `Estimado/a ${clientName}, le comparto el enlace web interactivo a su propuesta técnica y económica (Cotización #${quoteNumber}):\n\n` +
    `🔗 ${shareResult?.shareUrl || ''}\n\n` +
    `_Nota: Este enlace web interactivo tiene una vigencia temporal de ${validityDays} días._`
  );

  const whatsappUrl = cleanClientPhone
    ? `https://wa.me/${cleanClientPhone}?text=${whatsappText}`
    : `https://wa.me/?text=${whatsappText}`;

  const formattedExpiration = shareResult?.expiresAt
    ? new Date(shareResult.expiresAt).toLocaleDateString('es-DO', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      })
    : '';

  return (
    <div className="mobile-sheet-backdrop fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-xs animate-in fade-in duration-200">
      <div
        ref={dialogRef}
        role="dialog" aria-modal="true" aria-label="Compartir propuesta web"
        tabIndex={-1}
        onKeyDown={(event) => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onClose(); } }}
        className={`mobile-sheet w-full max-w-lg rounded-3xl focus:outline-none border shadow-2xl overflow-hidden transition-all flex flex-col bg-white border-slate-200 text-slate-900 dark:bg-[#14141a] dark:border-[#2a2a36] dark:text-zinc-100`}
      >
        {/* Header */}
        <div
          className={`mobile-sheet-head px-6 py-4 border-b flex items-center justify-between border-slate-100 bg-slate-50 dark:border-[#242432] dark:bg-[#101015]`}
        >
          <div className="flex min-w-0 flex-1 items-center gap-3">
            <div className="mobile-hide w-10 h-10 rounded-2xl bg-gradient-to-tr from-emerald-600 to-teal-500 flex items-center justify-center text-white shadow-md shadow-emerald-950/40">
              <Globe className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h2 className={`font-extrabold text-base tracking-tight flex items-center gap-2 text-slate-900 dark:text-white`}>
                Compartir Propuesta Web
                <span className="mobile-hide text-[10px] font-mono font-bold text-emerald-400 bg-emerald-950/80 px-2 py-0.5 rounded-full border border-emerald-800/60">
                  Cloudflare
                </span>
              </h2>
              <p className={`truncate text-xs text-slate-600 dark:text-slate-300`}>
                {clientName} • {systemKWp} kWp
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1">
            <button
              onClick={() => setShowSettings(!showSettings)}
              aria-label="Configurar servidor Cloudflare"
              aria-expanded={showSettings}
              className={`mobile-icon-button p-2 rounded-xl border transition-colors cursor-pointer ${
                showSettings
                  ? 'bg-emerald-500/20 border-emerald-500/40 text-emerald-400'
                  : isDark
                  ? 'border-[#2e2e3e] text-zinc-400 hover:text-zinc-200 hover:bg-[#20202c]'
                  : 'border-slate-200 text-slate-500 hover:text-slate-800 hover:bg-slate-100'
              }`}
              title="Configurar servidor Cloudflare"
            >
              <Settings className="w-4 h-4" />
            </button>

            <button
              onClick={onClose}
              aria-label="Cerrar publicación web"
              className={`mobile-icon-button p-2 rounded-xl border transition-colors cursor-pointer border-slate-200 text-slate-500 hover:text-slate-900 hover:bg-slate-100 dark:border-[#2e2e3e] dark:text-zinc-400 dark:hover:text-white dark:hover:bg-[#20202c]`}
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Settings Collapsible (Worker URL) */}
        {showSettings && (
          <div
            className={`p-4 border-b text-xs space-y-2.5 animate-in slide-in-from-top-2 duration-150 bg-slate-100 border-slate-200 dark:bg-[#181822] dark:border-[#2a2a36]`}
          >
            <div className="flex items-center justify-between">
              <span className={`font-bold text-slate-700 dark:text-slate-300`}>URL del Worker Cloudflare:</span>
              <button
                onClick={() => setWorkerUrl(DEFAULT_WORKER_URL)}
                className="mobile-touch text-[11px] text-emerald-500 hover:underline cursor-pointer"
              >
                Restablecer por defecto
              </button>
            </div>
            <div className="flex gap-2">
              <input
                type="text"
                value={workerUrl}
                onChange={(e) => setWorkerUrl(e.target.value)}
                placeholder="https://propuesta.electsun.net"
                className={`flex-1 px-3 py-2 rounded-xl font-mono text-xs border focus:outline-hidden focus:ring-1 focus:ring-emerald-500 bg-white border-slate-300 text-slate-800 dark:bg-[#101015] dark:border-[#2e2e3e] dark:text-zinc-200`}
              />
              <button
                onClick={handleSaveWorkerUrl}
                className="px-4 py-2 bg-emerald-700 hover:bg-emerald-600 text-white font-bold rounded-xl text-xs transition-colors cursor-pointer"
              >
                Guardar
              </button>
            </div>
          </div>
        )}

        {/* Main Body */}
        <div className="mobile-sheet-body p-6 space-y-5 overflow-y-auto max-h-[75vh]">
          {/* Validity Selector */}
          <div>
            <label className={`block text-xs font-bold uppercase tracking-wider mb-2 flex items-center gap-1.5 text-slate-600 dark:text-slate-300`}>
              <Clock className="w-3.5 h-3.5 text-emerald-400" />
              Tiempo de Vigencia del Enlace
            </label>
            {/* Vigencia: 4 columnas en escritorio, 2 × 2 en el móvil. */}
            <div className="grid grid-cols-4 gap-2 [[data-mobile-shell]_&]:grid-cols-2">
              {[3, 7, 15, 30].map((days) => (
                <button
                  key={days}
                  type="button"
                  onClick={() => setValidityDays(days)}
                  className={`py-2.5 px-3 rounded-xl text-xs font-bold transition-all border cursor-pointer ${
                    validityDays === days
                      ? 'bg-emerald-600 border-emerald-500 text-white shadow-md shadow-emerald-950/40 scale-[1.02]'
                      : isDark
                      ? 'bg-[#1a1a24] border-[#2a2a36] text-zinc-400 hover:text-zinc-200 hover:bg-[#222230]'
                      : 'bg-slate-100 border-slate-200 text-slate-600 hover:bg-slate-200 hover:text-slate-900'
                  }`}
                >
                  {days} Días
                  {days === 7 && <span className="block text-[9px] font-normal opacity-80 mt-0.5">Recomendado</span>}
                </button>
              ))}
            </div>
          </div>

          {/* Action to Generate or Result */}
          {!shareResult?.success ? (
            <div className="pt-2">
              {revokedNotice && (
                <div role="status" className="p-3.5 rounded-2xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-700 dark:text-emerald-300 text-xs mb-4 flex items-start gap-2.5">
                  <Check className="w-4 h-4 text-emerald-500 shrink-0 mt-0.5" />
                  <div className="leading-relaxed">{revokedNotice}</div>
                </div>
              )}
              {shareResult?.error && (
                <div className="p-3.5 rounded-2xl bg-rose-500/10 border border-rose-500/20 text-rose-300 text-xs mb-4 flex items-start gap-2.5">
                  <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                  <div className="leading-relaxed">{shareResult.error}</div>
                </div>
              )}

              {!access.ok && <CloudRestrictionHint reason={access.reason} action="compartir la propuesta" className="mb-3" />}
              {!sharingAllowed && <p role="note" className="mb-3 text-xs text-amber-800 dark:text-amber-200">{SHARE_DISABLED_IN_RUNTIME_TEXT}</p>}
              <button
                onClick={handleGenerateLink}
                disabled={isLoading || !access.ok || !sharingAllowed}
                className="w-full py-3.5 px-6 rounded-2xl bg-gradient-to-r from-emerald-600 via-emerald-500 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white font-extrabold text-sm shadow-xl shadow-emerald-950/50 transition-all flex items-center justify-center gap-2 cursor-pointer active:scale-[0.98] disabled:opacity-50"
              >
                {isLoading ? (
                  <>
                    <RefreshCw className="w-4 h-4 animate-spin" />
                    <span>Publicando en Cloudflare Workers...</span>
                  </>
                ) : (
                  <>
                    <Share2 className="w-4 h-4" />
                    <span>Generar Enlace Web y Código QR ({validityDays} Días)</span>
                  </>
                )}
              </button>
            </div>
          ) : (
            <div className="space-y-5 animate-in fade-in duration-300">
              {/* QR Code Card */}
              <div className={`flex flex-col sm:flex-row items-center gap-5 p-4 rounded-2xl border bg-slate-50 border-slate-200 dark:bg-slate-950/60 dark:border-slate-800`}>
                <div className="p-3 bg-white rounded-2xl shadow-lg shrink-0 flex items-center justify-center">
                  <QRCodeSVG
                    value={shareResult.shareUrl || ''}
                    size={130}
                    level="M"
                    includeMargin={false}
                  />
                </div>

                <div className="flex-1 text-center sm:text-left space-y-1.5">
                  <div className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-emerald-950 border border-emerald-800/80 text-emerald-400 text-[10px] font-bold">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse"></span>
                    Enlace Activo
                  </div>
                  <h4 className={`text-sm font-bold text-slate-900 dark:text-white`}>Escaneo Instantáneo</h4>
                  <p className={`text-xs leading-relaxed text-slate-600 dark:text-slate-300`}>
                    El cliente puede escanear este código QR con la cámara de su teléfono móvil para ver la propuesta interactiva.
                  </p>
                  {formattedExpiration && (
                    <p className={`text-[11px] font-mono pt-1 text-slate-600 dark:text-slate-400`}>
                      Expira: {formattedExpiration}
                    </p>
                  )}
                </div>
              </div>

              {/* URL Input with Copy Button */}
              <div className="space-y-1.5">
                <label className={`block text-xs font-semibold text-slate-600 dark:text-slate-300`}>
                  Enlace Público Compartible:
                </label>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    aria-label="Enlace público de la propuesta"
                    readOnly
                    value={shareResult.shareUrl}
                    className={`flex-1 px-3.5 py-2.5 rounded-xl font-mono text-xs border focus:outline-hidden ${
                      isDark
                        ? 'bg-[#101015] border-[#2e2e3e] text-emerald-400'
                        : 'bg-slate-50 border-slate-300 text-emerald-700 font-bold'
                    }`}
                  />
                  <button
                    onClick={handleCopyLink}
                    className={`px-4 py-2.5 rounded-xl font-bold text-xs flex items-center gap-1.5 transition-all cursor-pointer ${
                      copied
                        ? 'bg-emerald-600 text-white'
                        : isDark
                        ? 'bg-[#20202c] border border-[#343444] text-zinc-200 hover:bg-[#282838] hover:text-white'
                        : 'bg-slate-100 border border-slate-300 text-slate-700 hover:bg-slate-200'
                    }`}
                  >
                    {copied ? (
                      <>
                        <Check className="w-3.5 h-3.5" />
                        <span>¡Copiado!</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" />
                        <span>Copiar</span>
                      </>
                    )}
                  </button>
                </div>
              </div>

              {/* WhatsApp & Browser Action Buttons */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                <a
                  href={whatsappUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="py-3 px-4 rounded-xl bg-emerald-700 hover:bg-emerald-600 text-white font-bold text-xs shadow-md shadow-emerald-950/40 transition-all flex items-center justify-center gap-2 cursor-pointer active:scale-98"
                >
                  <MessageCircle className="w-4 h-4 fill-current" />
                  <span>Enviar por WhatsApp</span>
                </a>

                <button
                  onClick={handleOpenBrowser}
                  className={`py-3 px-4 rounded-xl font-bold text-xs transition-all flex items-center justify-center gap-2 border cursor-pointer bg-slate-100 border-slate-300 text-slate-700 hover:bg-slate-200 hover:text-slate-900 dark:bg-[#1c1c26] dark:border-[#303042] dark:text-zinc-200 dark:hover:bg-[#242432] dark:hover:text-white`}
                >
                  <ExternalLink className="w-4 h-4 text-emerald-400" />
                  <span>Abrir en Navegador</span>
                </button>
              </div>

              {/* Regenerate, Revoke & History Links */}
              <div className="flex flex-col items-center gap-1.5 pt-2">
                <button
                  type="button"
                  onClick={handleGenerateLink}
                  disabled={isLoading || isRevoking}
                  className="mobile-touch text-xs text-slate-500 hover:text-emerald-400 transition-colors inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <RefreshCw className={`w-3 h-3 ${isLoading ? 'animate-spin' : ''}`} />
                  <span>Regenerar con nueva vigencia ({validityDays} días)</span>
                </button>

                {access.ok && shareResult?.id && (
                  <button
                    type="button"
                    onClick={() => { setRevokeError(null); setShowRevokeConfirm(true); }}
                    disabled={isLoading || isRevoking}
                    className="mobile-touch text-xs font-semibold text-rose-600 dark:text-rose-400 hover:text-rose-500 transition-colors inline-flex items-center gap-1.5 cursor-pointer pt-0.5"
                  >
                    <Ban className="w-3.5 h-3.5" />
                    <span>Revocar enlace en el servidor</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    store.openSettingsModal('cloudflare');
                  }}
                  className="mobile-touch text-[11px] text-slate-400 hover:text-orange-400 dark:hover:text-orange-300 transition-colors inline-flex items-center gap-1.5 cursor-pointer pt-1"
                >
                  <Globe className="w-3 h-3" />
                  <span>Ver historial completo de propuestas en Ajustes</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      <RevokeShareLinkDialog
        open={showRevokeConfirm && Boolean(shareResult?.id)}
        linkId={shareResult?.id || ''}
        label={`${clientName} · ${quoteNumber}`}
        busy={isRevoking}
        error={revokeError}
        onCancel={() => { if (!isRevoking) { setShowRevokeConfirm(false); setRevokeError(null); } }}
        onConfirm={handleConfirmRevoke}
      />
    </div>
  );
};
