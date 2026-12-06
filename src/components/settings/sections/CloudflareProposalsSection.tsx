import React, { useState, useEffect, useMemo, useRef } from 'react';
import { useSimulationStore } from '../../../store/useSimulationStore';
import { useShallow } from 'zustand/react/shallow';
import { openExternalUrl } from '../../../utils/openExternalUrl';
import {
  ShareProposalService,
  SharedProposalRecord,
} from '../../../services/shareProposalService';
import { useShellMode } from '../../../features/shell/useShellMode';
import { useCloudAccess } from '../../../features/session/useCloudAccess';
import { CloudflareHistoryCards } from './CloudflareHistoryCards';
import { CloudflareWorkerConfigPanel } from './CloudflareWorkerConfigPanel';
import { ShareQrDialog } from './ShareQrDialog';
import { RevokeShareLinkDialog } from '../../common/RevokeShareLinkDialog';
import {
  Globe,
  ExternalLink,
  Copy,
  Check,
  Search,
  Trash2,
  Clock,
  Sparkles,
  QrCode,
  MessageSquare,
  Calendar,
  AlertTriangle,
  X,
  RefreshCw,
  Eye,
  EyeOff,
  Ban,
  Sliders,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';

export const CloudflareProposalsSection: React.FC = () => {
  const {
    projects,
    setActiveProject,
    setActiveView,
    closeSettingsModal,
    sidebarTheme,
    syncSettings,
    sessionGeneration,
  } = useSimulationStore(useShallow((s) => ({ projects: s.projects, setActiveProject: s.setActiveProject, setActiveView: s.setActiveView, closeSettingsModal: s.closeSettingsModal, sidebarTheme: s.sidebarTheme, syncSettings: s.syncSettings, sessionGeneration: s.sessionGeneration })));
  const historyScope = ShareProposalService.getHistoryScopeKey();
  const requestIdentity = `${historyScope}|${syncSettings.currentUser?.id || ""}|${sessionGeneration}`;
  const activeIdentity = useRef(requestIdentity);
  activeIdentity.current = requestIdentity;
  const isDark = sidebarTheme === 'dark';

  // Estado de lista de propuestas
  const writeAccess = useCloudAccess({ write: true });
  const mobile = useShellMode() === 'mobile';
  const [storedHistory, setHistory] = useState<SharedProposalRecord[]>([]);
  const [loadedScope, setLoadedScope] = useState<string | null>(null);
  const history = loadedScope === historyScope ? storedHistory : [];
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'expired' | 'revoked'>('all');
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Modal de visualización de QR
  const [selectedQRRecord, setSelectedQRRecord] = useState<SharedProposalRecord | null>(null);

  // Configuración del Worker
  const [workerUrlInput, setWorkerUrlInput] = useState<string>(ShareProposalService.getWorkerUrl());
  const [showWorkerConfig, setShowWorkerConfig] = useState(false);
  const [testingWorker, setTestingWorker] = useState(false);
  const [workerTestResult, setWorkerTestResult] = useState<{
    tested: boolean;
    success: boolean;
    message: string;
    latencyMs?: number;
  } | null>(null);

  // Confirmaciones y avisos
  const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null);
  const [revokeTarget, setRevokeTarget] = useState<SharedProposalRecord | null>(null);
  const [isRevoking, setIsRevoking] = useState(false);
  const [revokeError, setRevokeError] = useState<string | null>(null);
  const [showClearExpiredConfirm, setShowClearExpiredConfirm] = useState(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [isSyncing, setIsSyncing] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);

  // Cargar historial
  const loadHistory = () => {
    const list = ShareProposalService.getSharedHistory();
    setHistory(list);
    setLoadedScope(historyScope);
  };

  useEffect(() => {
    let active = true;
    setSelectedQRRecord(null);
    setDeleteConfirmId(null);
    setRevokeTarget(null);
    setIsRevoking(false);
    setRevokeError(null);
    setShowClearExpiredConfirm(false);
    setCopiedId(null);
    setToastMessage(null);
    setIsSyncing(false);
    setHistoryError(null);
    loadHistory();

    // Auto-hidratación retroactiva en segundo plano para recuperar datos reales desde Cloudflare KV
    const autoEnrich = async () => {
      try {
        const res = await ShareProposalService.syncSharedHistory(true);
        if (active && res.errors) setHistoryError(res.message || "No se pudo cargar el registro compartido.");
        if (active && res.updatedCount > 0) {
          loadHistory();
          showToast(`¡${res.updatedCount} propuesta${res.updatedCount > 1 ? 's' : ''} actualizada${res.updatedCount > 1 ? 's' : ''} con datos reales desde Cloudflare! ✨`);
        }
      } catch {
        // silencioso en auto
      }
    };
    autoEnrich();

    // Escuchar actualizaciones reactivas si otra parte de la app comparte una propuesta
    const handleStorageUpdate = () => loadHistory();
    window.addEventListener('solarsim_shared_links_updated', handleStorageUpdate);

    // Ticker cada 60s para refrescar los contadores de tiempo restante
    const intervalId = setInterval(() => {
      loadHistory();
    }, 60000);

    return () => {
      active = false;
      window.removeEventListener('solarsim_shared_links_updated', handleStorageUpdate);
      clearInterval(intervalId);
    };
  }, [requestIdentity]);

  // Sincronización manual forzada bajo demanda
  const handleSyncRealData = async () => {
    const capturedScope = historyScope;
    const capturedGeneration = sessionGeneration;
    const capturedUserId = syncSettings.currentUser?.id;
    const current = () => ShareProposalService.getHistoryScopeKey() === capturedScope && useSimulationStore.getState().sessionGeneration === capturedGeneration && useSimulationStore.getState().syncSettings.currentUser?.id === capturedUserId;
    setIsSyncing(true);
    try {
      // 1. Reconciliar con proyectos locales
      ShareProposalService.reconcileWithLocalProjects();
      loadHistory();

      // 2. Hidratar desde Cloudflare Workers
      const res = await ShareProposalService.syncSharedHistory(true);
      if (!current()) return;
      loadHistory();
      setHistoryError(res.errors ? res.message || "No se pudo consultar el registro compartido." : null);

      if (res.updatedCount > 0) {
        showToast(`¡${res.updatedCount} propuesta${res.updatedCount > 1 ? 's' : ''} sincronizada${res.updatedCount > 1 ? 's' : ''} con datos reales! ✨`);
      } else if (res.errors > 0) {
        showToast('No se pudieron consultar algunos enlaces. Puede que hayan vencido o que el servicio no esté disponible.');
      } else {
        showToast('Todas las propuestas activas ya tienen sus datos reales sincronizados ✅');
      }
    } catch {
      if (current()) showToast('Error al conectar con Cloudflare Workers para sincronizar ⚠️');
    } finally {
      if (current()) setIsSyncing(false);
    }
  };

  // Mostrar mensaje toast temporal
  const showToast = (msg: string) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(null), 3500);
  };

  // Copiar enlace al portapapeles
  const handleCopyLink = (url: string, id: string) => {
    navigator.clipboard.writeText(url);
    setCopiedId(id);
    showToast('¡Enlace web copiado al portapapeles! 📋');
    setTimeout(() => setCopiedId(null), 2500);
  };

  // Abrir enlace en el navegador
  const handleOpenBrowser = (url: string) => {
    void openExternalUrl(url);
  };

  // Compartir por WhatsApp
  const handleShareWhatsApp = (record: SharedProposalRecord) => {
    const cleanPhone = (record.location || '').replace(/[^0-9]/g, '');
    const clientName = record.clientName || 'Cliente';
    const quoteNumber = record.quoteNumber || 'C-0001';
    const systemKWp = record.systemKWp ? record.systemKWp.toFixed(2) : 'N/A';

    const text = encodeURIComponent(
      `☀️ *Propuesta Solar Fotovoltaica (${systemKWp} kWp)*\n` +
      `Estimado/a ${clientName}, le comparto nuevamente el enlace web interactivo a su propuesta técnica y económica (Cotización #${quoteNumber}):\n\n` +
      `🔗 ${record.shareUrl}\n\n` +
      `_Nota: Enlace web temporal generado mediante Cloudflare Workers._`
    );

    const whatsappUrl = cleanPhone ? `https://wa.me/${cleanPhone}?text=${text}` : `https://wa.me/?text=${text}`;
    handleOpenBrowser(whatsappUrl);
  };

  // Ocultar un registro individual (solo local, no revoca el enlace en servidor)
  const handleDeleteRecord = (id: string) => {
    ShareProposalService.deleteSharedRecord(id);
    setDeleteConfirmId(null);
    loadHistory();
    showToast('Enlace ocultado del historial local. El enlace en el servidor no cambió.');
  };

  // Revocar realmente un enlace en el servidor
  const handleConfirmRevoke = async () => {
    if (!revokeTarget) return;
    const capturedIdentity = requestIdentity;
    setIsRevoking(true);
    setRevokeError(null);
    try {
      const result = await ShareProposalService.revokeSharedLink(revokeTarget.id, revokeTarget.workerUrl);
      if (activeIdentity.current !== capturedIdentity) return;
      if (!result.success) {
        setRevokeError(result.error || 'No se pudo revocar el enlace en el servidor.');
        return;
      }
      if (selectedQRRecord?.id === revokeTarget.id) setSelectedQRRecord(null);
      setRevokeTarget(null);
      loadHistory();
      showToast(result.alreadyRevoked ? 'El enlace ya estaba revocado en el servidor.' : 'Enlace revocado en el servidor. Ya no es accesible.');
    } finally {
      if (activeIdentity.current === capturedIdentity) setIsRevoking(false);
    }
  };

  // Limpiar todos los expirados
  const handleClearExpired = () => {
    const count = ShareProposalService.clearExpiredRecords();
    setShowClearExpiredConfirm(false);
    loadHistory();
    showToast(`Se eliminaron ${count} enlaces expirados del historial.`);
  };

  // Guardar URL del Worker
  const handleSaveWorkerUrl = () => {
    ShareProposalService.setWorkerUrl(workerUrlInput);
    showToast('URL de Cloudflare Worker actualizada exitosamente.');
    setShowWorkerConfig(false);
  };

  // Probar conexión al Worker
  const handleTestWorker = async () => {
    setTestingWorker(true);
    setWorkerTestResult(null);
    try {
      const res = await ShareProposalService.testWorkerConnection(workerUrlInput);
      setWorkerTestResult({
        tested: true,
        success: res.success,
        message: res.message,
        latencyMs: res.latencyMs,
      });
    } catch (err: any) {
      setWorkerTestResult({
        tested: true,
        success: false,
        message: err?.message || 'Error al conectar con Cloudflare.',
      });
    } finally {
      setTestingWorker(false);
    }
  };

  // Cargar proyecto en el simulador
  const handleOpenProjectInSimulator = (projectId: string) => {
    const found = projects.find((p) => p.id === projectId);
    if (found) {
      setActiveProject(projectId);
      setActiveView('simulator');
      closeSettingsModal();
    } else {
      showToast('El proyecto original no se encuentra en el catálogo local.');
    }
  };

  // Filtrado y estadísticas
  const { activeCount, expiredCount, revokedCount, filteredRecords } = useMemo(() => {
    const now = new Date().getTime();
    let active = 0;
    let expired = 0;
    let revoked = 0;

    history.forEach((rec) => {
      if (ShareProposalService.isRecordRevoked(rec)) {
        revoked++;
      } else if (new Date(rec.expiresAt).getTime() > now) {
        active++;
      } else {
        expired++;
      }
    });

    const filtered = history.filter((rec) => {
      const isRevoked = ShareProposalService.isRecordRevoked(rec);
      const isExp = !isRevoked && new Date(rec.expiresAt).getTime() <= now;

      // Filtro de estado
      if (statusFilter === 'active' && (isExp || isRevoked)) return false;
      if (statusFilter === 'expired' && !isExp) return false;
      if (statusFilter === 'revoked' && !isRevoked) return false;

      // Filtro de búsqueda
      if (!searchQuery.trim()) return true;
      const q = searchQuery.toLowerCase().trim();
      return (
        rec.clientName?.toLowerCase().includes(q) ||
        rec.projectCode?.toLowerCase().includes(q) ||
        rec.quoteNumber?.toLowerCase().includes(q) ||
        rec.companyName?.toLowerCase().includes(q) ||
        rec.shareUrl?.toLowerCase().includes(q) ||
        rec.id?.toLowerCase().includes(q)
      );
    });

    return {
      activeCount: active,
      expiredCount: expired,
      revokedCount: revoked,
      filteredRecords: filtered,
    };
  }, [history, statusFilter, searchQuery]);

  // Descargar código QR como PNG
  const handleDownloadQRPng = () => {
    if (!selectedQRRecord) return;
    const svgElement = document.getElementById('qr-code-svg-element') as SVGSVGElement | null;
    if (!svgElement) return;

    const capturedIdentity = requestIdentity;
    const svgData = new XMLSerializer().serializeToString(svgElement);
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    const img = new Image();

    img.onload = () => {
      if (activeIdentity.current !== capturedIdentity) return;
      canvas.width = img.width + 40;
      canvas.height = img.height + 40;
      if (ctx) {
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 20, 20);
        const pngUrl = canvas.toDataURL('image/png');
        const downloadLink = document.createElement('a');
        downloadLink.href = pngUrl;
        downloadLink.download = `QR-Propuesta-${selectedQRRecord.quoteNumber || selectedQRRecord.projectCode}.png`;
        document.body.appendChild(downloadLink);
        downloadLink.click();
        document.body.removeChild(downloadLink);
        showToast('Código QR descargado en PNG 📥');
      }
    };

    img.src = `data:image/svg+xml;base64,${btoa(svgData)}`;
  };

  return (
    <section id="sec-cloudflare" className="flex flex-col gap-6 scroll-mt-6">
      {historyError && <p role="alert" className="p-3 rounded-lg border border-amber-300 bg-amber-50 text-amber-900 dark:bg-amber-950 dark:text-amber-100">{historyError}</p>}
      {/* Toast Feedback */}
      {toastMessage && (
        <div role="status" className="mobile-toast fixed bottom-6 right-6 z-50 px-4 py-2.5 rounded-xl bg-slate-900 text-white dark:bg-white dark:text-zinc-900 text-xs font-bold shadow-2xl flex items-center gap-2 animate-in fade-in slide-in-from-bottom-2 duration-200">
          <Sparkles className="w-4 h-4 text-amber-400" />
          <span>{toastMessage}</span>
        </div>
      )}

      {/* 🌐 Encabezado de Sección */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-2 border-b border-slate-200/80 dark:border-[#27272a] [[data-settings-shell=mobile]_&]:border-b-0 [[data-settings-shell=mobile]_&]:pb-0">
        <div data-settings-section-head="">
          <div className="flex items-center gap-2.5 mb-1">
            <span className="p-1.5 rounded-lg bg-orange-500/10 text-orange-500 dark:bg-orange-500/20 dark:text-orange-400 border border-orange-500/30">
              <Globe className="w-4 h-4" />
            </span>
            <h3 className="text-xl font-bold tracking-tight text-slate-900 dark:text-white">
              Propuestas Web (Cloudflare Workers)
            </h3>
            <span className="text-[10px] px-2 py-0.5 rounded-md font-mono font-bold bg-orange-500/10 text-orange-600 dark:text-orange-300 border border-orange-500/30">
              KV Serverless
            </span>
          </div>
          <p className="text-xs text-slate-500 dark:text-zinc-400">
            Historial de propuestas web interactivas generadas en Cloudflare KV, control de vigencia y tiempo de actividad restante.
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0" data-settings-stack="">
          <button
            type="button"
            aria-expanded={showWorkerConfig}
            onClick={() => setShowWorkerConfig(!showWorkerConfig)}
            className={`px-3 py-1.5 rounded-xl border text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer ${
              showWorkerConfig
                ? 'bg-orange-500/15 border-orange-500/40 text-orange-600 dark:text-orange-300'
                : 'border-slate-200 dark:border-zinc-800 text-slate-600 dark:text-zinc-400 hover:bg-slate-100 dark:hover:bg-zinc-800'
            }`}
          >
            <Sliders className="w-3.5 h-3.5" />
            <span>Configurar Worker</span>
            {showWorkerConfig ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
          </button>
        </div>
      </div>

      {ShareProposalService.hasQuarantinedLegacyHistory() && (
        <p role="note" className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200">
          Los enlaces antiguos sin organización identificada se conservan en este dispositivo. Por seguridad, no se mezclan con el historial de esta organización.
        </p>
      )}

      {/* 📊 Cuadrícula de Métricas y KPIs */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
        <div className="p-4 rounded-2xl border border-slate-200/80 dark:border-[#27272a] bg-white dark:bg-[#18181b] shadow-2xs">
          <span className="text-[11px] font-medium text-slate-500 dark:text-zinc-400 block mb-1">
            Total Enlaces Creados
          </span>
          <div className="flex items-baseline gap-2">
            <span className="text-2xl font-black text-slate-900 dark:text-white font-mono">
              {history.length}
            </span>
            <span className="text-[10px] text-slate-400 dark:text-zinc-500">propuestas</span>
          </div>
        </div>

        <div className="p-4 rounded-2xl border border-slate-200/80 dark:border-[#27272a] bg-white dark:bg-[#18181b] shadow-2xs">
          <span className="text-[11px] font-medium text-slate-500 dark:text-zinc-400 flex items-center gap-1.5 mb-1">
            <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse"></span>
            Enlaces Activos (Vigentes)
          </span>
          <div className="flex items-baseline gap-2">
            <span className="text-2xl font-black text-emerald-600 dark:text-emerald-400 font-mono">
              {activeCount}
            </span>
            <span className="text-[10px] text-emerald-600/70 dark:text-emerald-400/70">en la nube</span>
          </div>
        </div>

        <div className="p-4 rounded-2xl border border-slate-200/80 dark:border-[#27272a] bg-white dark:bg-[#18181b] shadow-2xs">
          <span className="text-[11px] font-medium text-slate-500 dark:text-zinc-400 flex items-center gap-1.5 mb-1">
            <Clock className="w-3 h-3 text-slate-400" />
            Enlaces Expirados
          </span>
          <div className="flex items-baseline gap-2">
            <span className="text-2xl font-black text-slate-600 dark:text-zinc-400 font-mono">
              {expiredCount}
            </span>
            <span className="text-[10px] text-slate-400 dark:text-zinc-500">vencidos</span>
          </div>
        </div>

        <div className="p-4 rounded-2xl border border-slate-200/80 dark:border-[#27272a] bg-white dark:bg-[#18181b] shadow-2xs">
          <span className="text-[11px] font-medium text-slate-500 dark:text-zinc-400 block mb-1">
            Endpoint Cloudflare
          </span>
          <div className="flex items-center justify-between gap-1">
            <span className="text-xs font-mono font-bold text-orange-600 dark:text-orange-400 truncate max-w-[130px]" title={ShareProposalService.getWorkerUrl()}>
              {ShareProposalService.getWorkerUrl().replace(/^https?:\/\//, '')}
            </span>
            <button
              type="button"
              onClick={handleTestWorker}
              disabled={testingWorker}
              className="p-1 rounded-md text-slate-400 hover:text-orange-500 hover:bg-orange-500/10 transition-colors cursor-pointer"
              title="Probar Conexión"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${testingWorker ? 'animate-spin text-orange-500' : ''}`} />
            </button>
          </div>
        </div>
      </div>

      {/* ⚙️ Cajón de Configuración del Worker (Colapsable) */}
      {showWorkerConfig && (
        <CloudflareWorkerConfigPanel
          workerUrlInput={workerUrlInput}
          onChangeUrl={setWorkerUrlInput}
          testingWorker={testingWorker}
          workerTestResult={workerTestResult}
          onTest={handleTestWorker}
          onSave={handleSaveWorkerUrl}
        />
      )}

      {/* 🔍 Barra de Búsqueda y Filtros de Estado */}
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
        {/* Buscador */}
        <div className="relative flex-1 max-w-md [[data-settings-shell=mobile]_&]:max-w-none">
          <Search className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Buscar por cliente, proyecto, cotización o ID..."
            className="w-full pl-9.5 pr-8 py-2 rounded-xl text-xs border border-slate-200/90 dark:border-[#27272a] bg-white dark:bg-[#18181b] text-slate-900 dark:text-white placeholder-slate-400 outline-none focus:border-emerald-500"
          />
          {searchQuery && (
            <button
              onClick={() => setSearchQuery('')}
              aria-label="Limpiar búsqueda"
              data-touch-exempt=""
              className="absolute right-2.5 top-1/2 [[data-settings-shell=mobile]_&]:right-0 [[data-settings-shell=mobile]_&]:grid [[data-settings-shell=mobile]_&]:h-11 [[data-settings-shell=mobile]_&]:w-11 [[data-settings-shell=mobile]_&]:place-items-center -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-zinc-200"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        {/* Filtros de Pestañas */}
        <div className="flex items-center gap-2 shrink-0 [[data-settings-shell=mobile]_&]:flex-wrap">
          <div className="p-1 rounded-xl bg-slate-100 dark:bg-[#141416] border border-slate-200/80 dark:border-[#27272a] flex items-center gap-1 [[data-settings-shell=mobile]_&]:w-full [[data-settings-shell=mobile]_&>button]:flex-1 [[data-settings-shell=mobile]_&>button]:justify-center">
            <button
              type="button"
              onClick={() => setStatusFilter('all')}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                statusFilter === 'all'
                  ? 'bg-white dark:bg-[#222226] text-slate-900 dark:text-white shadow-2xs'
                  : 'text-slate-500 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              Todos ({history.length})
            </button>
            <button
              type="button"
              onClick={() => setStatusFilter('active')}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer flex items-center gap-1.5 ${
                statusFilter === 'active'
                  ? 'bg-white dark:bg-[#222226] text-emerald-600 dark:text-emerald-400 shadow-2xs'
                  : 'text-slate-500 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500"></span>
              <span>Activos ({activeCount})</span>
            </button>
            <button
              type="button"
              onClick={() => setStatusFilter('expired')}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer flex items-center gap-1.5 ${
                statusFilter === 'expired'
                  ? 'bg-white dark:bg-[#222226] text-slate-900 dark:text-white shadow-2xs'
                  : 'text-slate-500 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              <Clock className="w-3 h-3 text-slate-400" />
              <span>Expirados ({expiredCount})</span>
            </button>
            <button
              type="button"
              onClick={() => setStatusFilter('revoked')}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer flex items-center gap-1.5 ${
                statusFilter === 'revoked'
                  ? 'bg-white dark:bg-[#222226] text-rose-600 dark:text-rose-400 shadow-2xs'
                  : 'text-slate-500 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              <Ban className="w-3 h-3 text-rose-400" />
              <span>Revocados ({revokedCount})</span>
            </button>
          </div>

          <button
            type="button"
            onClick={handleSyncRealData}
            disabled={isSyncing}
            className={`px-3 py-1.5 rounded-xl border border-slate-200 dark:border-zinc-800 text-slate-600 dark:text-zinc-400 hover:text-emerald-500 hover:border-emerald-300 dark:hover:border-emerald-900/50 hover:bg-emerald-500/5 text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer ${
              isSyncing ? 'opacity-60 cursor-not-allowed' : ''
            }`}
            title="Sincronizar nombres reales de clientes, IDs y cotizaciones desde la nube de Cloudflare"
            aria-label={isSyncing ? 'Sincronizando…' : 'Sincronizar nube'}
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isSyncing ? 'animate-spin text-emerald-500' : ''}`} />
            <span className="hidden sm:inline">
              {isSyncing ? 'Sincronizando...' : 'Sincronizar Nube'}
            </span>
          </button>

          {expiredCount > 0 && (
            <button
              type="button"
              onClick={() => setShowClearExpiredConfirm(true)}
              className="px-3 py-1.5 rounded-xl border border-slate-200 dark:border-zinc-800 text-slate-600 dark:text-zinc-400 hover:text-rose-500 hover:border-rose-300 dark:hover:border-rose-900/50 hover:bg-rose-500/5 text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer"
              title="Eliminar del historial los enlaces ya vencidos"
              aria-label="Limpiar expirados"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span className="hidden md:inline">Limpiar Expirados</span>
            </button>
          )}
        </div>
      </div>

      {/* 📋 Tabla Gráfica de Enlaces Creados */}
      <div className="border border-slate-200/90 dark:border-[#27272a] rounded-2xl bg-white dark:bg-[#18181b] shadow-xs overflow-hidden">
        {filteredRecords.length === 0 ? (
          <div className="p-12 flex flex-col items-center justify-center text-center gap-3">
            <div className="w-12 h-12 rounded-2xl bg-orange-500/10 text-orange-500 dark:bg-orange-500/20 dark:text-orange-400 flex items-center justify-center">
              <Globe className="w-6 h-6" />
            </div>
            <div className="space-y-1">
              <h4 className="text-sm font-bold text-slate-900 dark:text-white">
                {searchQuery
                  ? 'No se encontraron enlaces para esta búsqueda'
                  : statusFilter !== 'all'
                  ? `No hay propuestas en estado "${statusFilter}"`
                  : 'Aún no hay propuestas web registradas para esta organización'}
              </h4>
              <p className="text-xs text-slate-500 dark:text-zinc-400 max-w-md">
                {searchQuery
                  ? 'Prueba modificando el término de búsqueda o limpiando los filtros de estado.'
                  : 'Al pulsar "Compartir" en cualquier propuesta desde el visor PDF o desde las opciones del proyecto, se generará un enlace interactivo con código QR que quedará registrado aquí.'}
              </p>
            </div>
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="mt-2 px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-zinc-800 text-xs font-semibold text-slate-700 dark:text-zinc-300 hover:bg-slate-200 transition-colors cursor-pointer"
              >
                Limpiar Búsqueda
              </button>
            )}
          </div>
        ) : mobile ? (
          <CloudflareHistoryCards
            records={filteredRecords}
            copiedId={copiedId}
            canRevoke={writeAccess.ok}
            hasProject={(id) => projects.some((p) => p.id === id)}
            onCopy={handleCopyLink}
            onOpen={handleOpenBrowser}
            onQr={setSelectedQRRecord}
            onWhatsApp={handleShareWhatsApp}
            onOpenProject={handleOpenProjectInSimulator}
            onRevoke={(record) => { setRevokeError(null); setRevokeTarget(record); }}
            onHide={setDeleteConfirmId}
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-100 dark:border-[#27272a] bg-slate-50/70 dark:bg-[#141416] text-[11px] uppercase tracking-wider font-bold text-slate-500 dark:text-zinc-400">
                  <th className="py-3 px-4">Propuesta / Cliente</th>
                  <th className="py-3 px-4">Enlace Web & Acceso</th>
                  <th className="py-3 px-4">Emisión & Expiración</th>
                  <th className="py-3 px-4">Estado & Tiempo Restante</th>
                  <th className="py-3 px-4 text-right">Acciones</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-[#24242a] text-xs">
                {filteredRecords.map((record) => {
                  const isRevoked = ShareProposalService.isRecordRevoked(record);
                  const timeInfo = ShareProposalService.getRemainingTime(record.createdAt, record.expiresAt, record.revokedAt);
                  const isCopied = copiedId === record.id;
                  const projectInStore = projects.find((p) => p.id === record.projectId);

                  return (
                    <tr
                      key={record.id}
                      className="hover:bg-slate-50/80 dark:hover:bg-[#1f1f24] transition-colors group"
                    >
                      {/* 1. Propuesta / Cliente */}
                      <td className="py-3.5 px-4">
                        <div className="flex flex-col gap-1">
                          <div className="flex items-center gap-2">
                            <span className="font-extrabold text-slate-900 dark:text-white text-xs truncate max-w-[220px]">
                              {record.clientName || 'Cliente Sin Nombre'}
                            </span>
                            {record.companyName && (
                              <span className="text-[10px] text-slate-400 truncate max-w-[120px]">
                                • {record.companyName}
                              </span>
                            )}
                          </div>
                          <p className="text-xs text-slate-600 dark:text-zinc-300">Generado por {record.createdByName || record.createdById || 'Autor no registrado'}</p>
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-zinc-800 text-slate-700 dark:text-zinc-300 font-mono font-bold text-[10px]">
                              {record.projectCode}
                            </span>
                            <span className="px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 font-mono font-semibold text-[10px]">
                              {record.quoteNumber}
                            </span>
                            {record.systemKWp > 0 && (
                              <span className="px-1.5 py-0.5 rounded bg-blue-500/10 text-blue-600 dark:text-blue-400 font-mono font-semibold text-[10px]">
                                {record.systemKWp.toFixed(2)} kWp
                              </span>
                            )}
                          </div>
                        </div>
                      </td>

                      {/* 2. Enlace Web & Acceso Rápido */}
                      <td className="py-3.5 px-4">
                        <div className="flex flex-col gap-1.5">
                          <div className="flex items-center gap-1.5">
                            <span
                              className={`font-mono text-xs truncate max-w-[180px] ${
                                isRevoked
                                  ? 'line-through text-slate-400 dark:text-zinc-500'
                                  : 'text-orange-600 dark:text-orange-400 underline decoration-orange-500/30'
                              }`}
                              title={record.shareUrl}
                            >
                              /p/{record.id}
                            </span>
                            <button
                              type="button"
                              disabled={isRevoked}
                              onClick={() => handleCopyLink(record.shareUrl, record.id)}
                              className={`p-1 rounded-md transition-colors ${
                                isRevoked
                                  ? 'opacity-35 cursor-not-allowed text-slate-400'
                                  : isCopied
                                  ? 'bg-emerald-500 text-white cursor-pointer'
                                  : 'text-slate-400 hover:text-slate-700 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-zinc-800 cursor-pointer'
                              }`}
                              title={isRevoked ? 'Enlace revocado' : isCopied ? '¡Copiado!' : 'Copiar URL completa'}
                            >
                              {isCopied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                            </button>

                            <button
                              type="button"
                              disabled={isRevoked}
                              onClick={() => handleOpenBrowser(record.shareUrl)}
                              className={`p-1 rounded-md transition-colors ${isRevoked ? 'opacity-35 cursor-not-allowed text-slate-400' : 'text-slate-400 hover:text-blue-500 hover:bg-blue-500/10 cursor-pointer'}`}
                              title={isRevoked ? 'Enlace revocado' : 'Abrir propuesta interactiva en el navegador'}
                            >
                              <ExternalLink className="w-3.5 h-3.5" />
                            </button>

                            <button
                              type="button"
                              disabled={isRevoked}
                              onClick={() => setSelectedQRRecord(record)}
                              className={`p-1 rounded-md transition-colors ${isRevoked ? 'opacity-35 cursor-not-allowed text-slate-400' : 'text-slate-400 hover:text-emerald-500 hover:bg-emerald-500/10 cursor-pointer'}`}
                              title={isRevoked ? 'Enlace revocado' : 'Ver código QR para escanear con móvil'}
                            >
                              <QrCode className="w-3.5 h-3.5" />
                            </button>

                            <button
                              type="button"
                              disabled={isRevoked}
                              onClick={() => handleShareWhatsApp(record)}
                              className={`p-1 rounded-md transition-colors ${isRevoked ? 'opacity-35 cursor-not-allowed text-slate-400' : 'text-slate-400 hover:text-green-500 hover:bg-green-500/10 cursor-pointer'}`}
                              title={isRevoked ? 'Enlace revocado' : 'Reenviar por WhatsApp con mensaje predeterminado'}
                            >
                              <MessageSquare className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      </td>

                      {/* 3. Fechas de Emisión y Expiración */}
                      <td className="py-3.5 px-4 text-slate-600 dark:text-zinc-300">
                        <div className="flex flex-col gap-0.5">
                          <div className="flex items-center gap-1.5 text-[11px]">
                            <Calendar className="w-3 h-3 text-slate-400 shrink-0" />
                            <span>
                              {new Date(record.createdAt).toLocaleDateString('es-DO', {
                                day: '2-digit',
                                month: 'short',
                                year: 'numeric',
                              })}
                            </span>
                          </div>
                          <span className="text-[10px] text-slate-400 font-mono">
                            Expira:{' '}
                            {new Date(record.expiresAt).toLocaleDateString('es-DO', {
                              day: '2-digit',
                              month: 'short',
                            })}
                          </span>
                        </div>
                      </td>

                      {/* 4. Estado & Barra de Tiempo Restante */}
                      <td className="py-3.5 px-4">
                        <div className="flex flex-col gap-1.5 min-w-[150px]">
                          <div className="flex items-center justify-between gap-2">
                            <span
                              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-extrabold ${
                                timeInfo.isExpired
                                  ? 'bg-rose-500/10 text-rose-600 dark:text-rose-400 border border-rose-500/20'
                                  : timeInfo.color === 'rose'
                                  ? 'bg-amber-500/10 text-amber-600 dark:text-amber-400 border border-amber-500/20'
                                  : 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20'
                              }`}
                            >
                              {!timeInfo.isExpired && (
                                <span className="w-1.5 h-1.5 rounded-full bg-current animate-pulse"></span>
                              )}
                              <span>{timeInfo.badgeText}</span>
                            </span>

                            <span className="text-[10px] font-mono font-bold text-slate-500 dark:text-zinc-400">
                              {timeInfo.formattedText}
                            </span>
                          </div>

                          {/* Barra de progreso de vigencia */}
                          <div className="w-full h-1.5 rounded-full bg-slate-200 dark:bg-zinc-800 overflow-hidden">
                            <div
                              className={`h-full rounded-full transition-all duration-500 ${
                                timeInfo.isExpired
                                  ? 'bg-rose-500 w-full'
                                  : timeInfo.color === 'rose'
                                  ? 'bg-rose-500'
                                  : timeInfo.color === 'amber'
                                  ? 'bg-amber-500'
                                  : 'bg-emerald-500'
                              }`}
                              style={{ width: `${timeInfo.isExpired ? 100 : timeInfo.percentRemaining}%` }}
                            />
                          </div>
                        </div>
                      </td>

                      {/* 5. Acciones */}
                      <td className="py-3.5 px-4 text-right">
                        <div className="flex items-center justify-end gap-1.5">
                          {projectInStore && (
                            <button
                              type="button"
                              onClick={() => handleOpenProjectInSimulator(record.projectId)}
                              className="p-1.5 rounded-lg text-slate-500 hover:text-emerald-600 dark:hover:text-emerald-400 hover:bg-emerald-500/10 transition-colors cursor-pointer"
                              title="Abrir este proyecto en el Simulador"
                            >
                              <Eye className="w-4 h-4" />
                            </button>
                          )}

                          {writeAccess.ok && !timeInfo.isExpired && !isRevoked && (
                            <button
                              type="button"
                              onClick={() => { setRevokeError(null); setRevokeTarget(record); }}
                              className="px-2 py-1 rounded-lg border border-rose-500/30 text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 text-[11px] font-bold inline-flex items-center gap-1 transition-colors cursor-pointer"
                              title="Revocar este enlace en el servidor (desactiva el acceso público)"
                            >
                              <Ban className="w-3.5 h-3.5" />
                              <span>Revocar enlace</span>
                            </button>
                          )}

                          <button
                            type="button"
                            onClick={() => setDeleteConfirmId(record.id)}
                            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-zinc-200 hover:bg-slate-100 dark:hover:bg-zinc-800 transition-colors cursor-pointer"
                            title="Ocultar del historial (solo en este dispositivo, no revoca el enlace)"
                            aria-label="Ocultar del historial"
                          >
                            <EyeOff className="w-4 h-4" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* 📱 Modal Popover de Código QR */}
      {selectedQRRecord && loadedScope === historyScope && (
        <ShareQrDialog
          record={selectedQRRecord}
          onClose={() => setSelectedQRRecord(null)}
          onDownload={handleDownloadQRPng}
          onOpen={handleOpenBrowser}
        />
      )}

      {/* ⚠️ Diálogo de Confirmación para Revocar Enlace en el Servidor */}
      <RevokeShareLinkDialog
        open={Boolean(revokeTarget)}
        linkId={revokeTarget?.id || ''}
        label={revokeTarget ? `${revokeTarget.clientName || 'Cliente'} · ${revokeTarget.quoteNumber || revokeTarget.projectCode}` : ''}
        busy={isRevoking}
        error={revokeError}
        onCancel={() => { if (!isRevoking) { setRevokeTarget(null); setRevokeError(null); } }}
        onConfirm={handleConfirmRevoke}
      />

      {/* ⚠️ Diálogo de Confirmación para Ocultar del Historial Local */}
      {deleteConfirmId && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs animate-in fade-in duration-150">
          <div role="alertdialog" aria-modal="true" aria-labelledby="share-delete-title" onKeyDown={(event) => { if (event.key === 'Escape') { event.preventDefault(); setDeleteConfirmId(null); } }}
            className="mobile-dialog w-full max-w-sm rounded-2xl border border-amber-500/40 bg-white dark:bg-[#18181b] p-5 shadow-2xl flex flex-col gap-4">
            <div className="flex items-center gap-3">
              <div className="p-2.5 rounded-xl bg-amber-500/10 text-amber-600 dark:text-amber-400">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div>
                <h4 id="share-delete-title" className="text-sm font-bold text-slate-900 dark:text-white">
                  ¿Ocultar del historial?
                </h4>
                <p className="text-xs text-slate-500 dark:text-zinc-400">
                  Solo lo oculta de tu lista en este dispositivo. Si el enlace sigue vigente, seguirá abierto en el servidor; para desactivarlo usa «Revocar enlace».
                </p>
              </div>
            </div>

            <div className="mobile-actions flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                autoFocus
                onClick={() => setDeleteConfirmId(null)}
                className="px-3.5 py-2 rounded-xl text-xs font-semibold border border-slate-200 dark:border-zinc-700 text-slate-700 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-zinc-800 transition-colors cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={() => handleDeleteRecord(deleteConfirmId)}
                className="px-4 py-2 rounded-xl text-xs font-bold bg-slate-800 hover:bg-slate-700 dark:bg-zinc-200 dark:hover:bg-white dark:text-zinc-900 text-white transition-colors cursor-pointer"
              >
                Ocultar del historial
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ⚠️ Diálogo de Confirmación para Limpiar Expirados */}
      {showClearExpiredConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs animate-in fade-in duration-150">
          <div role="alertdialog" aria-modal="true" aria-labelledby="share-clear-title" onKeyDown={(event) => { if (event.key === 'Escape') { event.preventDefault(); setShowClearExpiredConfirm(false); } }}
            className="mobile-dialog w-full max-w-sm rounded-2xl border border-rose-500/40 bg-white dark:bg-[#18181b] p-5 shadow-2xl flex flex-col gap-4">
            <div className="flex items-center gap-3">
              <div className="p-2.5 rounded-xl bg-rose-500/10 text-rose-500">
                <Trash2 className="w-5 h-5" />
              </div>
              <div>
                <h4 id="share-clear-title" className="text-sm font-bold text-slate-900 dark:text-white">
                  ¿Limpiar Enlaces Expirados?
                </h4>
                <p className="text-xs text-slate-500 dark:text-zinc-400">
                  Se ocultarán en este dispositivo todas las propuestas cuya fecha de vigencia haya terminado ({expiredCount} enlaces).
                </p>
              </div>
            </div>

            <div className="mobile-actions flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                autoFocus
                onClick={() => setShowClearExpiredConfirm(false)}
                className="px-3.5 py-2 rounded-xl text-xs font-semibold border border-slate-200 dark:border-zinc-700 text-slate-700 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-zinc-800 transition-colors cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={handleClearExpired}
                className="px-4 py-2 rounded-xl text-xs font-bold bg-rose-600 hover:bg-rose-500 text-white transition-colors cursor-pointer"
              >
                Limpiar {expiredCount} Expirados
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
};
