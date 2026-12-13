import { networkErrorMessage, restrictionText } from '../features/session/cloudAccess';
import { credentialOnHold } from './sessionEvents';
import { publishedNetMeteringRates, resolveNetMeteringRegime } from '../../shared/netMetering';
import { equipmentTotals, readEquipment } from '../../shared/equipment';
import { isWriterRole } from '../../shared/permissions';
import { webHeaderLogo } from '../utils/documentLogo';
import { fetchWithSessionRetry } from './syncService';
import { isSharePublishingAllowedInRuntime, runtimeShareViewerOrigin, SHARE_DISABLED_IN_RUNTIME_TEXT } from '../platform/runtime';
import { ProjectSimulation, FinancialSummaryResult } from '../types';
import { ELECTSUN_LOGO_COLOR_BASE64 } from '../assets/electsunLogo';
import { useSimulationStore } from '../store/useSimulationStore';
import { energyCalculationMode, featureScope } from '../../shared/applicationFeatures';
import { effectiveFeatureSettings } from '../features/application/featurePolicy';
import { calculateProjectFinancialSummary } from '../engine/financeEngine';
import { PUBLISHED_ISSUER_SCHEMA, publishedDocumentTexts, resolveDocumentText, type DocumentTextContext } from '../../shared/documentTexts';
import { buildDocumentTextContext, documentCompany } from '../utils/documentTextContext';
import { gridConnectionFields, resolveGridConnection } from '../../shared/gridConnection';
import { hasSavingsComparison, publishedSupplyFields, resolveSavingsBasis } from '../../shared/offGridSupply';

/**
 * Resumen que se publica: las marcas de payback y TIR (`paybackReached`, `irrDefined`) solo viajan cuando son `false` y
 * hay comparación de ahorro (sin ella el visor no muestra el retorno). Así el resumen de un sistema que se recupera, o de
 * un aislado sin comparación, es idéntico al de 2.8.1 y lo acepta un visor que aún no conoce las marcas.
 */
export function publishedSummary(summary: FinancialSummaryResult, rates: ProjectSimulation['rates']): FinancialSummaryResult {
  const { paybackReached, irrDefined, ...rest } = summary;
  if (!hasSavingsComparison(resolveSavingsBasis(rates))) return rest as FinancialSummaryResult;
  return { ...rest, ...(paybackReached === false ? { paybackReached } : {}), ...(irrDefined === false ? { irrDefined } : {}) } as FinancialSummaryResult;
}

/**
 * Datos del emisor que viajan en el enlace publicado, ya resueltos como en el PDF (el visor no conoce el membrete): lo que
 * la propuesta no tiene sale del perfil de la empresa o de la marca de fábrica, y un dato vacío sigue vacío. Los logos,
 * para el fondo claro del visor web.
 */
export function publishedIssuerFields(project: ProjectSimulation, textCtx: DocumentTextContext) {
  const text = (key: string) => resolveDocumentText(key, project, textCtx).text;
  return {
    companyName: text('company.name'),
    companySlogan: text('company.slogan'),
    companyFooterText: text('company.footer'),
    companyPhone: text('company.phone'),
    companyEmail: text('company.email'),
    companyRnc: text('company.rnc'),
    companyWebsite: text('company.website'),
    companyInstagram: text('company.instagram'),
    webHeaderLogoBase64: webHeaderLogo(project.customization || {}) || "",
    headerLogoBase64: webHeaderLogo(project.customization || {}) || "",
    coverLogoBase64: project.customization?.coverLogoBase64 ?? ELECTSUN_LOGO_COLOR_BASE64,
  };
}

export interface ShareResult {
  success: boolean;
  id?: string;
  shareUrl?: string;
  expiresAt?: string;
  validityDays?: number;
  error?: string;
}

export interface RevokeShareResult {
  success: boolean;
  id?: string;
  revoked?: boolean;
  alreadyRevoked?: boolean;
  revokedAt?: string;
  error?: string;
}

export interface SharedProposalRecord {
  /** Missing only on legacy records retained without assigning an organization. */
  serverUrl?: string;
  organizationId?: string;
  createdById?: string;
  createdByName?: string;
  id: string;
  projectId: string;
  projectCode: string;
  quoteNumber: string;
  clientName: string;
  companyName?: string;
  location?: string;
  systemKWp: number;
  shareUrl: string;
  createdAt: string;
  expiresAt: string;
  validityDays: number;
  workerUrl: string;
  revokedAt?: string;
  revokedById?: string;
  revokedByName?: string;
}

export interface RemainingTimeInfo {
  isExpired: boolean;
  isRevoked?: boolean;
  days: number;
  hours: number;
  minutes: number;
  formattedText: string;
  percentRemaining: number;
  color: 'emerald' | 'amber' | 'rose';
  badgeText: string;
}

type RevokeListener = (id: string) => void;
const revokeListeners = new Set<RevokeListener>();
export function subscribeSharedLinkRevoked(listener: RevokeListener): () => void {
  revokeListeners.add(listener);
  return () => { revokeListeners.delete(listener); };
}

const STORAGE_WORKER_URL_KEY = 'solarsim_share_worker_url';
export const STORAGE_SHARED_HISTORY_KEY = 'solarsim_shared_links_history';
export const DEFAULT_WORKER_URL = 'https://propuesta.electsun.net';
const SCOPED_HISTORY_PREFIX = `${STORAGE_SHARED_HISTORY_KEY}_v2_`;

interface HistoryContext {
  key: string;
  serverUrl: string;
  organizationId: string;
  userId: string;
  generation: number;
}

function canonicalServer(url: string): string {
  try {
    const parsed = new URL(url.trim());
    return `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`;
  } catch { return url.trim().replace(/\/+$/, ''); }
}


export class ShareProposalService {
  private static historyContext(): HistoryContext | null {
    const state = useSimulationStore.getState();
    const user = state.syncSettings.currentUser;
    if (!user?.organizationId) return null;
    const serverUrl = canonicalServer(state.syncSettings.serverUrl);
    return { serverUrl, organizationId: user.organizationId, userId: user.id,
      generation: state.sessionGeneration,
      key: `${SCOPED_HISTORY_PREFIX}${encodeURIComponent(serverUrl)}|${encodeURIComponent(user.organizationId)}` };
  }

  public static getHistoryScopeKey(): string | null {
    return this.historyContext()?.key || null;
  }

  private static contextIsCurrent(context: HistoryContext): boolean {
    const active = this.historyContext();
    return !!active && active.key === context.key && active.userId === context.userId && active.generation === context.generation;
  }

  public static hasQuarantinedLegacyHistory(): boolean {
    try {
    if (this.readRecords(STORAGE_SHARED_HISTORY_KEY).some((record) => !record.organizationId || !record.serverUrl)) return true;
    for (let index = 0; index < localStorage.length; index++) {
      const key = localStorage.key(index);
      if (!key?.startsWith('solarsim_last_share_')) continue;
      try {
        const record = JSON.parse(localStorage.getItem(key) || 'null');
        if (record?.id && (!record.organizationId || !record.serverUrl)) return true;
      } catch { /* Keep malformed data for manual recovery. */ }
    }
    return false;
    } catch { return false; }
  }

  private static recordBelongsTo(record: SharedProposalRecord, context: HistoryContext): boolean {
    return !!record.serverUrl && record.organizationId === context.organizationId && canonicalServer(record.serverUrl) === context.serverUrl;
  }

  private static readRecords(key: string): SharedProposalRecord[] {
    try {
      const records: unknown = JSON.parse(localStorage.getItem(key) || '[]');
      return Array.isArray(records) ? records.filter((record) => record && typeof record === 'object' && typeof record.id === 'string' && typeof record.shareUrl === 'string') : [];
    } catch { return []; }
  }

  private static writeRecords(context: HistoryContext, records: SharedProposalRecord[]): boolean {
    try { localStorage.setItem(context.key, JSON.stringify(records)); return true; }
    catch { return false; }
  }

  private static notifyHistoryUpdated(): void {
    if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('solarsim_shared_links_updated'));
  }

  private static notifyLinkRevoked(id: string): void {
    revokeListeners.forEach((listener) => listener(id));
  }

  private static lastShareKey(context: HistoryContext, projectId: string): string {
    return `${context.key}:last:${encodeURIComponent(projectId)}`;
  }

  private static clearLastShareIfMatches(context: HistoryContext, id: string, projectId?: string): void {
    try {
      const checkKey = (key: string) => {
        try {
          const parsed = JSON.parse(localStorage.getItem(key) || 'null');
          if (parsed?.id === id) localStorage.removeItem(key);
        } catch { /* ignore */ }
      };
      if (projectId) checkKey(this.lastShareKey(context, projectId));
      const prefix = `${context.key}:last:`;
      const matchingKeys: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key?.startsWith(prefix)) matchingKeys.push(key);
      }
      for (const key of matchingKeys) checkKey(key);
    } catch { /* ignore */ }
  }

  public static isRecordRevoked(record: Pick<SharedProposalRecord, 'revokedAt'> | null | undefined): boolean {
    return typeof record?.revokedAt === 'string' && Number.isFinite(Date.parse(record.revokedAt));
  }

  public static isShareUrlRevoked(shareUrl: string | undefined): boolean {
    if (!shareUrl) return false;
    const match = shareUrl.match(/\/p\/([a-zA-Z0-9_-]{7,64})(?:[?#].*)?$/);
    if (!match) return false;
    const context = this.historyContext();
    if (!context) return false;
    const id = match[1];
    return this.readRecords(context.key).some((record) => this.recordBelongsTo(record, context) && record.id === id && this.isRecordRevoked(record));
  }

  /** Legacy entries stay untouched unless they carry explicit, verifiable scope metadata. */
  private static hiddenIds(context: HistoryContext): Set<string> {
    try { return new Set(JSON.parse(localStorage.getItem(context.key + ':hidden') || '[]')); } catch { return new Set(); }
  }
  private static hideRecords(context: HistoryContext, ids: string[]): void {
    const hidden = this.hiddenIds(context); ids.forEach(id => hidden.add(id));
    localStorage.setItem(context.key + ':hidden', JSON.stringify([...hidden]));
  }
  private static readScopedRecords(context: HistoryContext): SharedProposalRecord[] {
    const records = this.readRecords(context.key).filter((record) => this.recordBelongsTo(record, context) && !this.hiddenIds(context).has(record.id));
    try { if (localStorage.getItem(context.key) !== null) return records; } catch { return records; }
    const legacy = this.readRecords(STORAGE_SHARED_HISTORY_KEY);
    for (let index = 0; index < localStorage.length; index++) {
      const key = localStorage.key(index);
      if (!key?.startsWith('solarsim_last_share_')) continue;
      try {
        const item = JSON.parse(localStorage.getItem(key) || 'null');
        if (item?.id && typeof item.shareUrl === 'string') legacy.push({ ...item,
          projectId: key.slice('solarsim_last_share_'.length),
          projectCode: item.projectCode || key.slice('solarsim_last_share_'.length),
          quoteNumber: item.quoteNumber || 'C-0001', clientName: item.clientName || 'Propuesta Solar',
          createdAt: item.savedAt || item.createdAt || new Date().toISOString(),
          validityDays: item.validityDays || 7, systemKWp: item.systemKWp || 0,
          workerUrl: item.workerUrl || this.getWorkerUrl() });
      } catch { /* Preserve malformed legacy data as well. */ }
    }
    for (const record of legacy) {
      if (this.recordBelongsTo(record, context) && !records.some((existing) => existing.id === record.id)) {
        records.push({ ...record, serverUrl: context.serverUrl });
      }
    }
    this.writeRecords(context, records);
    return records;
  }

  public static getWorkerUrl(): string {
    // Web con `shareViewerOrigin` en /runtime-config.json: manda el visor del despliegue.
    const runtimeViewer = runtimeShareViewerOrigin();
    if (runtimeViewer) return runtimeViewer;
    const customUrl = localStorage.getItem(STORAGE_WORKER_URL_KEY);
    if (customUrl && customUrl.trim()) {
      return customUrl.trim().replace(/\/+$/, '');
    }
    return DEFAULT_WORKER_URL;
  }

  public static setWorkerUrl(url: string): void {
    if (!url || !url.trim()) {
      localStorage.removeItem(STORAGE_WORKER_URL_KEY);
    } else {
      localStorage.setItem(STORAGE_WORKER_URL_KEY, url.trim().replace(/\/+$/, ''));
    }
  }

  public static async shareProposal(
    project: ProjectSimulation,
    summary: FinancialSummaryResult,
    validityDays: number = 7,
    workerUrlOverride?: string
  ): Promise<ShareResult> {
    // Staging web (`shareViewerOrigin: ''`): no se publica en ningún visor, con el motivo a la vista.
    if (!isSharePublishingAllowedInRuntime()) return { success: false, error: SHARE_DISABLED_IN_RUNTIME_TEXT };
    const baseUrl = workerUrlOverride || this.getWorkerUrl();
    const endpoint = `${baseUrl}/api/share`;

    try {
      const initialState = useSimulationStore.getState();
      const initialSession = initialState.syncSettings;
      const publicationContext = this.historyContext();
      if (!publicationContext || !initialSession.currentUser || !initialSession.authToken) return { success: false, error: 'Inicia sesión en tu organización para publicar una propuesta.' };
      if (!isWriterRole(initialSession.currentUser.role)) return { success: false, error: 'Esta cuenta no tiene permiso para publicar propuestas.' };
      const destination = new URL(baseUrl);
      if (destination.protocol !== 'https:' || destination.username || destination.password || destination.search || destination.hash) return { success: false, error: 'La publicación autenticada requiere una URL HTTPS.' };
      await useSimulationStore.getState().loadOrganizationFeaturePolicy();
      const state = useSimulationStore.getState();
      const session = state.syncSettings;
      if (!this.contextIsCurrent(publicationContext) || session.currentUser?.id !== initialSession.currentUser.id || session.currentUser.organizationId !== initialSession.currentUser.organizationId || session.serverUrl !== initialSession.serverUrl || !session.authToken) return { success: false, error: 'La sesión cambió. Vuelve a intentar la publicación.' };
      const policy = state.organizationFeaturePolicies[featureScope(session.serverUrl, session.currentUser.organizationId)];
      if (!policy || state.featurePolicyRequest?.status === 'error') {
        const detail = state.featurePolicyRequest?.error;
        return {
          success: false,
          error: detail
            ? `No se pudo confirmar la configuración de simulación del servidor: ${detail}`
            : 'No se pudo confirmar la configuración de simulación del servidor.',
        };
      }
      const mode = energyCalculationMode(effectiveFeatureSettings(state));
      // One immutable publication captures both the confirmed policy and its financial result.
      // The caller's preview may have been calculated before settings changed.
      summary = calculateProjectFinancialSummary(project, mode);
      // El régimen de medición neta queda en el snapshot (el visor lo usa si el enlace no trae la nota publicada).
      const calculationSnapshot = { mode, organizationId: session.currentUser.organizationId, policyVersion: policy.version, capturedAt: new Date().toISOString(), netMeteringRegime: resolveNetMeteringRegime(project.rates?.netMeteringRegime), issuerSchema: PUBLISHED_ISSUER_SCHEMA };
      const textCtx = buildDocumentTextContext(project, summary, { currentDateStr: '', company: documentCompany(state.companies, project) });
      // Remove large unnecessary base64 or temporary buffers from project payload if needed
      const projectPayload = {
        id: project.id,
        createdAt: project.createdAt,
        updatedAt: project.updatedAt,
        client: project.client,
        specs: project.specs,
        // El enlace lleva el tipo de conexión explícito y coherente con `isZeroExport` (un Worker anterior solo lee este último),
        // el régimen y el cargo efectivo materializados (inmutabilidad del enlace) y la alternativa de suministro saneada
        // (solo un costo de generador válido y una alternativa conocida: mismo predicado que el Worker).
        rates: publishedSupplyFields(publishedNetMeteringRates({ ...project.rates, ...gridConnectionFields(resolveGridConnection(project.rates)) })),
        financials: project.financials,
        monthlyConsumption: project.monthlyConsumption,
        customization: {
          ...publishedIssuerFields(project, textCtx),
          contactName: project.customization?.contactName,
          clientPhone: project.customization?.clientPhone,
          clientEmail: project.customization?.clientEmail,
          regulatoryNote: project.customization?.regulatoryNote,
          validityNote: project.customization?.validityNote,
          panelWarrantyText: project.customization?.panelWarrantyText,
          inverterWarrantyText: project.customization?.inverterWarrantyText,
          batteryWarrantyText: project.customization?.batteryWarrantyText,
          workmanshipWarrantyText: project.customization?.workmanshipWarrantyText,
          servicesIncludedText: project.customization?.servicesIncludedText,
          // Page 6 & Custom engineering descriptions
          projectSummarySubtitle: project.customization?.projectSummarySubtitle,
          projectEngineeringScopeText: project.customization?.projectEngineeringScopeText,
          customProjectSummaryParagraph1: project.customization?.customProjectSummaryParagraph1,
          customProjectSummaryParagraph2: project.customization?.customProjectSummaryParagraph2,
          aboutUsIntroText: project.customization?.aboutUsIntroText,
          aboutUsTransitionText: project.customization?.aboutUsTransitionText,
          whyChooseUsText: project.customization?.whyChooseUsText,
          showSelfConsumptionInProposal: project.customization?.showSelfConsumptionInProposal,
          // Textos editados en la hoja: el Worker solo acepta strings, así que se publican resueltos como doc:<clave>.
          ...publishedDocumentTexts(project, textCtx),
        },
      };

      // Este envío no pasa por `fetchWithSessionRetry`: la misma retención con la contraseña temporal pendiente.
      if (credentialOnHold(session.authToken)) return { success: false, error: restrictionText('password_change_required', 'publicar la propuesta').message };
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session.authToken}`,
        },
        body: JSON.stringify({
          project: projectPayload,
          calculationSnapshot,
          summary: publishedSummary(summary, project.rates),
          validityDays,
        }),
      });

      if (!this.contextIsCurrent(publicationContext)) return { success: false, error: 'La sesión cambió durante la publicación. Vuelve a consultar el historial de la organización original.' };
      if (!response.ok) {
        let errorMsg = `Error en el servidor (${response.status})`;
        try {
          const errJson = await response.json();
          if (errJson?.error) errorMsg = errJson.error;
        } catch {
          // ignore json parse error
        }
        return { success: false, error: errorMsg };
      }

      const result = await response.json();
      if (!this.contextIsCurrent(publicationContext)) return { success: false, error: 'La sesión cambió durante la publicación. Vuelve a consultar el historial de la organización original.' };
      if (result && result.success && result.shareUrl && typeof result.id === 'string' && /^[a-zA-Z0-9_-]{7,64}$/.test(result.id)) {
        const resolvedExpiresAt =
          result.expiresAt || new Date(Date.now() + validityDays * 86400 * 1000).toISOString();
        const resolvedId = result.id;
        // Use the selected HTTPS publication origin. Proxy transport URLs or an
        // unrelated URL in a response must never become a QR/link destination.
        const shareUrl = `${baseUrl}/p/${resolvedId}`;

        // Cache locally for the current project
        try {
          localStorage.setItem(
            this.lastShareKey(publicationContext, project.id),
            JSON.stringify({
              serverUrl: publicationContext.serverUrl,
              organizationId: publicationContext.organizationId,
              id: resolvedId,
              shareUrl,
              expiresAt: resolvedExpiresAt,
              validityDays: result.validityDays || validityDays,
              savedAt: new Date().toISOString(),
              clientName: project.client?.name || 'Cliente',
              projectCode: project.client?.projectId || project.id,
              quoteNumber: project.client?.quoteNumber || 'C-0001',
              systemKWp: Number(summary?.systemCapacityKWp || 0),
            })
          );
        } catch {
          // ignore cache error
        }

        // Guardar en el historial centralizado de enlaces
        const newRecord: SharedProposalRecord = {
          serverUrl: publicationContext.serverUrl,
          organizationId: publicationContext.organizationId,
          id: resolvedId,
          createdById: session.currentUser.id,
          createdByName: session.currentUser.name,
          projectId: project.id,
          projectCode: project.client?.projectId || project.id,
          quoteNumber: project.client?.quoteNumber || 'C-0001',
          clientName: project.client?.name || 'Cliente Solar',
          companyName: project.client?.company || '',
          location: project.client?.location || project.client?.province || 'República Dominicana',
          systemKWp: Number(summary?.systemCapacityKWp || 0),
          shareUrl,
          createdAt: new Date().toISOString(),
          expiresAt: resolvedExpiresAt,
          validityDays: result.validityDays || validityDays,
          workerUrl: baseUrl,
        };
        this.saveSharedRecord(newRecord);

        return { ...result, shareUrl };
      }

      return {
        success: false,
        error: result?.error || 'No se recibió una URL válida del servidor.',
      };
    } catch (err: any) {
      console.error('Error in shareProposalService:', err);
      return {
        success: false,
        error: networkErrorMessage(err, 'Error de conexión con el servicio Cloudflare. Verifica tu conexión a internet o la URL del Worker.'),
      };
    }
  }

  /** Revoca un enlace activo en el servidor (autenticado y verificado por organización/permiso) y limpia cachés locales. */
  public static async revokeSharedLink(id: string, workerUrlOverride?: string): Promise<RevokeShareResult> {
    if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{7,64}$/.test(id)) {
      return { success: false, error: 'El identificador del enlace no es válido.' };
    }
    const context = this.historyContext();
    const session = useSimulationStore.getState().syncSettings;
    if (!context || !session.currentUser || !session.authToken) {
      return { success: false, error: 'Inicia sesión en tu organización para revocar un enlace.' };
    }
    if (!isWriterRole(session.currentUser.role)) {
      return { success: false, error: 'Esta cuenta no tiene permiso para revocar enlaces compartidos.' };
    }

    const existingRecords = this.readRecords(context.key);
    const existing = existingRecords.find((entry) => entry.id === id && this.recordBelongsTo(entry, context));
    const baseUrl = (workerUrlOverride || existing?.workerUrl || this.getWorkerUrl()).trim().replace(/\/+$/, '');
    try {
      const destination = new URL(baseUrl);
      if (destination.protocol !== 'https:' || destination.username || destination.password || destination.search || destination.hash) {
        return { success: false, error: 'La revocación autenticada requiere una URL HTTPS.' };
      }
    } catch {
      return { success: false, error: 'La revocación autenticada requiere una URL HTTPS.' };
    }

    try {
      const response = await fetchWithSessionRetry(`${baseUrl}/api/share/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${session.authToken}` },
        signal: AbortSignal.timeout(12000),
      }, context.serverUrl);
      const data = await response.json().catch(() => null);
      if (!this.contextIsCurrent(context)) {
        return { success: false, error: 'La sesión cambió durante la revocación. Vuelve a intentarlo.', ...(response.ok && data?.success ? { revoked: true } : {}) };
      }
      if (!response.ok || !data?.success) {
        return { success: false, error: data?.error || `Error en el servidor (${response.status})` };
      }
      const revokedAt = typeof data.revokedAt === 'string' && Number.isFinite(Date.parse(data.revokedAt))
        ? data.revokedAt
        : new Date().toISOString();
      const revokedById = typeof data.revokedById === 'string' ? data.revokedById : session.currentUser.id;
      const revokedByName = typeof data.revokedByName === 'string' ? data.revokedByName : session.currentUser.name;

      // Actualiza el registro en caché local (conservando el historial de auditoría como revocado) y limpia cualquier enlace activo en caché.
      const latest = this.readRecords(context.key);
      const index = latest.findIndex((entry) => entry.id === id && this.recordBelongsTo(entry, context));
      if (index >= 0) {
        latest[index] = { ...latest[index], revokedAt, revokedById, ...(revokedByName ? { revokedByName } : {}) };
        this.writeRecords(context, latest);
      }
      this.clearLastShareIfMatches(context, id, existing?.projectId);
      this.notifyLinkRevoked(id);
      this.notifyHistoryUpdated();

      return {
        success: true,
        id,
        revoked: true,
        alreadyRevoked: Boolean(data.alreadyRevoked),
        revokedAt,
      };
    } catch (err: any) {
      return {
        success: false,
        error: networkErrorMessage(err, 'No se pudo revocar el enlace en el servidor. Verifica tu conexión.'),
      };
    }
  }

  public static getLastSharedInfo(projectId: string): {
    id: string; shareUrl: string; expiresAt: string; validityDays: number; savedAt: string;
  } | null {
    const context = this.historyContext();
    if (!context) return null;
    try {
      const parsed = JSON.parse(localStorage.getItem(this.lastShareKey(context, projectId)) || 'null');
      if (parsed && this.recordBelongsTo(parsed, context) && new Date(parsed.expiresAt) > new Date()) {
        const storedRecord = this.readRecords(context.key).find((entry) => entry.id === parsed.id && this.recordBelongsTo(entry, context));
        if (!this.isRecordRevoked(parsed) && !this.isRecordRevoked(storedRecord)) return parsed;
        localStorage.removeItem(this.lastShareKey(context, projectId));
      }
      // Explicitly scoped migrated history can replace an old single-project cache.
      const record = this.getSharedHistory().find((entry) => entry.projectId === projectId && !this.isRecordRevoked(entry) && new Date(entry.expiresAt) > new Date());
      return record ? { ...record, savedAt: record.createdAt } : null;
    } catch { return null; }
  }

  /** Lists only the remembered authenticated organization's own links. Unscoped legacy is quarantined. */
  public static getSharedHistory(): SharedProposalRecord[] {
    try {
    const context = this.historyContext();
    if (!context) return [];
    const records = this.readScopedRecords(context);
    const reconciled = this.reconcileWithLocalProjects(records);
    if (reconciled.hasChanges) this.writeRecords(context, reconciled.updatedRecords);
    return reconciled.updatedRecords.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    } catch { return []; }
  }

  public static reconcileWithLocalProjects(records?: SharedProposalRecord[]): {
    updatedRecords: SharedProposalRecord[]; hasChanges: boolean;
  } {
    const context = this.historyContext();
    if (!context) return { updatedRecords: [], hasChanges: false };
    const projects = useSimulationStore.getState().projects.filter((project) =>
      project.organizationId === context.organizationId && !!project.syncServerUrl && canonicalServer(project.syncServerUrl) === context.serverUrl);
    const list = (records || this.readScopedRecords(context)).filter((record) => this.recordBelongsTo(record, context));
    let hasChanges = false;
    const updatedRecords = list.map((record) => {
      const project = projects.find((item) => item.id === record.projectId);
      if (!project) return record;
      const result = { ...record };
      if ((!result.clientName || ['Propuesta Solar', 'Cliente Solar', 'Cliente'].includes(result.clientName)) && project.client?.name) result.clientName = project.client.name;
      if ((!result.projectCode || result.projectCode === result.projectId || result.projectCode.startsWith('proj-')) && project.client?.projectId) result.projectCode = project.client.projectId;
      if ((!result.quoteNumber || result.quoteNumber === 'C-0001') && project.client?.quoteNumber) result.quoteNumber = project.client.quoteNumber;
      if (!result.systemKWp) result.systemKWp = Number(equipmentTotals(readEquipment(project.specs)).capacityKWp.toFixed(2));
      if (!result.location) result.location = project.client.province || project.client.location;
      if (!result.companyName) result.companyName = project.client.company;
      if (JSON.stringify(result) !== JSON.stringify(record)) hasChanges = true;
      return result;
    });
    if (hasChanges && !records) {
      if (this.writeRecords(context, updatedRecords)) this.notifyHistoryUpdated();
    }
    return { updatedRecords, hasChanges };
  }

  /** Discover the organization's server register, including links created on other devices. */
  public static async syncSharedHistory(recoverLegacy = false): Promise<{ updatedCount: number; errors: number; message?: string }> {
    const context = this.historyContext();
    const session = useSimulationStore.getState().syncSettings;
    if (!context || !session.authToken) return { updatedCount:0,errors:1,message:'Inicia sesión para consultar las propuestas de la organización.' };
    const base = this.getWorkerUrl();
    let updatedCount = 0;
    try {
      const url = new URL(base);
      if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) throw new Error('Se requiere una URL HTTPS válida.');
      for (const route of recoverLegacy ? ['history-recover','history'] : ['history']) {
        let cursor: string | null = null;
        const cursors = new Set<string>();
        // A bounded page size and a loop keep KV discovery complete without one unbounded request.
        do {
          if (!this.contextIsCurrent(context)) return { updatedCount:0,errors:0 };
          const response = await fetchWithSessionRetry(`${base}/api/share/${route}${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`, {
            headers:{ Authorization:`Bearer ${useSimulationStore.getState().syncSettings.authToken}` },signal:AbortSignal.timeout(12000),
          }, context.serverUrl);
          const data = await response.json().catch(() => null);
          if (!this.contextIsCurrent(context)) return { updatedCount:0,errors:0 };
          if (!response.ok || !data?.success || !Array.isArray(data.proposals)) throw new Error(data?.error || 'Actualiza el Worker y la API para consultar el historial compartido.');
          for (const record of data.proposals) {
            if (!record || record.organizationId !== context.organizationId || typeof record.id !== 'string' || !/^[a-zA-Z0-9_-]{7,64}$/.test(record.id) || !Number.isFinite(Date.parse(record.expiresAt)) || !Number.isFinite(Date.parse(record.createdAt))) continue;
            if (this.hiddenIds(context).has(record.id)) continue;
            const scoped = { ...record,serverUrl:context.serverUrl,organizationId:context.organizationId,workerUrl:base,shareUrl:`${base}/p/${record.id}` } as SharedProposalRecord;
            const old = this.readScopedRecords(context).find(r => r.id === record.id);
            const confirmed = old ? { ...old, ...scoped } : scoped;
            if (this.isRecordRevoked(confirmed)) {
              this.clearLastShareIfMatches(context, record.id, confirmed.projectId);
              this.notifyLinkRevoked(record.id);
            }
            if (JSON.stringify(old) !== JSON.stringify(confirmed)) {
              const records = this.readScopedRecords(context);
              const index = records.findIndex(r => r.id === record.id);
              if (index >= 0) records[index] = confirmed; else records.unshift(confirmed);
              if (!this.writeRecords(context, records)) throw new Error('No se pudo guardar el historial en este dispositivo.');
              this.notifyHistoryUpdated();
              updatedCount++;
            }
          }
          cursor = typeof data.cursor === 'string' && data.cursor ? data.cursor : null;
          if (cursor && cursors.has(cursor)) throw new Error('El servicio repitió una página del historial.');
          if (cursor) cursors.add(cursor);
        } while (cursor);
      }
      return { updatedCount,errors:0 };
    } catch(error) { return { updatedCount,errors:1,message:error instanceof Error ? error.message : 'No se pudo consultar el historial.' }; }
  }

  /** Hydrates the captured scope only; changes of identity, organization or session discard pending responses. */
  public static async hydrateFromCloudflare(customWorkerUrl?: string): Promise<{ updatedCount: number; errors: number }> {
    const context = this.historyContext();
    if (!context) return { updatedCount: 0, errors: 0 };
    const history = this.getSharedHistory();
    const candidates = history.filter((record) => !record.clientName || ['Propuesta Solar', 'Cliente Solar', 'Cliente'].includes(record.clientName) || !record.projectCode || record.projectCode === record.projectId || record.projectCode.startsWith('proj-') || !record.quoteNumber || record.quoteNumber === 'C-0001' || !record.systemKWp);
    const groups = new Map<string, SharedProposalRecord[]>();
    for (const record of candidates) {
      const base = (customWorkerUrl || record.workerUrl || this.getWorkerUrl()).replace(/\/+$/, '');
      const group = groups.get(base) || [];
      group.push(record);
      groups.set(base, group);
    }
    let updatedCount = 0;
    let errors = 0;
    const apply = (metadata: Record<string, unknown>, expectedId: string): boolean => {
      if (!this.contextIsCurrent(context)) return false;
      // Read latest storage so late hydration never restores a deleted link or discards a newer publication.
      const latest = this.readScopedRecords(context);
      const index = latest.findIndex((record) => record.id === expectedId);
      if (index < 0) return false;
      const previous = latest[index];
      const next = { ...previous };
      for (const field of ['clientName', 'projectCode', 'quoteNumber', 'location', 'companyName'] as const) {
        if (typeof metadata[field] === 'string' && metadata[field]) next[field] = metadata[field];
      }
      if (typeof metadata.systemKWp === 'number' && Number.isFinite(metadata.systemKWp) && metadata.systemKWp > 0) next.systemKWp = metadata.systemKWp;
      if (JSON.stringify(next) === JSON.stringify(previous)) return false;
      latest[index] = next;
      if (!this.writeRecords(context, latest)) return false;
      this.notifyHistoryUpdated();
      return true;
    };
    const batches = [...groups.entries()].flatMap(([base, records]) => {
      const result: [string, SharedProposalRecord[]][] = [];
      for (let offset = 0; offset < records.length; offset += 50) result.push([base, records.slice(offset, offset + 50)]);
      return result;
    });
    for (const [base, records] of batches) {
      if (!this.contextIsCurrent(context)) return { updatedCount: 0, errors: 0 };
      let hydrated = false;
      try {
        if (new URL(base).protocol !== 'https:') throw new Error('HTTPS requerido para consultar enlaces.');
        const response = await fetch(`${base}/api/share/hydrate`, {
          signal: AbortSignal.timeout(8000), method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids: records.map((record) => record.id) }),
        });
        const data = response.ok ? await response.json() : null;
        if (!this.contextIsCurrent(context)) return { updatedCount: 0, errors: 0 };
        if (data?.success && Array.isArray(data.proposals)) {
          const expected = new Set(records.map((record) => record.id));
          const received = new Set<string>();
          for (const metadata of data.proposals) {
            if (!metadata || !expected.has(metadata.id) || received.has(metadata.id)) continue;
            received.add(metadata.id);
            if (apply(metadata, metadata.id)) updatedCount++;
          }
          errors += expected.size - received.size;
          hydrated = true;
        }
      } catch { /* Older Workers may require the individual endpoint. */ }
      if (hydrated) continue;
      for (const record of records) {
        if (!this.contextIsCurrent(context)) return { updatedCount: 0, errors: 0 };
        try {
          if (new URL(base).protocol !== 'https:') throw new Error('HTTPS requerido.');
          const response = await fetch(`${base}/api/share/${encodeURIComponent(record.id)}`, { signal: AbortSignal.timeout(8000) });
          const data = response.ok ? await response.json() : null;
          if (!this.contextIsCurrent(context)) return { updatedCount: 0, errors: 0 };
          if (data?.success) { if (apply(data, record.id)) updatedCount++; }
          else errors++;
        } catch { errors++; }
      }
    }
    return { updatedCount, errors };
  }

  public static saveSharedRecord(record: SharedProposalRecord): void {
    const context = this.historyContext();
    if (!context) return;
    if (this.hiddenIds(context).has(record.id)) return;
    // This method creates new local records; existing legacy storage is never passed here for migration.
    const scoped = { ...record, serverUrl: record.serverUrl ? canonicalServer(record.serverUrl) : context.serverUrl, organizationId: record.organizationId || context.organizationId };
    if (!this.recordBelongsTo(scoped, context)) return;
    const records = this.readScopedRecords(context);
    const index = records.findIndex((entry) => entry.id === record.id);
    if (index >= 0) records[index] = { ...records[index], ...scoped };
    else records.unshift(scoped);
    if (this.writeRecords(context, records)) this.notifyHistoryUpdated();
  }

  public static deleteSharedRecord(id: string): void {
    const context = this.historyContext();
    if (!context) return;
    const history = this.getSharedHistory();
    const record = history.find((entry) => entry.id === id);
    this.hideRecords(context, [id]);
    if (!this.writeRecords(context, history.filter((entry) => entry.id !== id))) return;
    if (record) localStorage.removeItem(this.lastShareKey(context, record.projectId));
    this.notifyHistoryUpdated();
  }

  public static clearExpiredRecords(): number {
    const context = this.historyContext();
    if (!context) return 0;
    const history = this.getSharedHistory();
    const kept = history.filter((record) => this.isRecordRevoked(record) || new Date(record.expiresAt) > new Date());
    if (!this.writeRecords(context, kept)) return 0;
    this.hideRecords(context, history.filter(record => !kept.includes(record)).map(record => record.id));
    for (const record of history.filter((record) => !kept.includes(record))) this.clearLastShareIfMatches(context, record.id, record.projectId);
    this.notifyHistoryUpdated();
    return history.length - kept.length;
  }

  public static clearAllSharedRecords(): void {
    const context = this.historyContext();
    if (!context) return;
    this.hideRecords(context, this.getSharedHistory().map(record => record.id));
    for (const record of this.getSharedHistory()) localStorage.removeItem(this.lastShareKey(context, record.projectId));
    this.writeRecords(context, []);
    this.notifyHistoryUpdated();
  }

  /**
   * Calcula el tiempo restante de actividad de un enlace y su porcentaje de vida útil.
   */
  public static getRemainingTime(createdAt: string, expiresAt: string, revokedAt?: string): RemainingTimeInfo {
    if (revokedAt && Number.isFinite(Date.parse(revokedAt))) {
      return {
        isExpired: true,
        isRevoked: true,
        days: 0,
        hours: 0,
        minutes: 0,
        formattedText: 'Revocado',
        percentRemaining: 0,
        color: 'rose',
        badgeText: 'Revocado',
      };
    }
    const now = new Date().getTime();
    const exp = new Date(expiresAt).getTime();
    const created = new Date(createdAt).getTime();
    const diffMs = exp - now;

    if (diffMs <= 0) {
      return {
        isExpired: true,
        days: 0,
        hours: 0,
        minutes: 0,
        formattedText: 'Expirado',
        percentRemaining: 0,
        color: 'rose',
        badgeText: 'Expirado',
      };
    }

    const totalDuration = Math.max(exp - created, 86400000);
    const percentRemaining = Math.max(0, Math.min(100, Math.round((diffMs / totalDuration) * 100)));

    const days = Math.floor(diffMs / (1000 * 60 * 60 * 24));
    const hours = Math.floor((diffMs % (1000 * 60 * 60 * 24)) / (1000 * 60 * 60));
    const minutes = Math.floor((diffMs % (1000 * 60 * 60)) / (1000 * 60));

    let formattedText = '';
    if (days > 0) {
      formattedText = `${days}d ${hours}h restantes`;
    } else if (hours > 0) {
      formattedText = `${hours}h ${minutes}m restantes`;
    } else {
      formattedText = `${Math.max(1, minutes)}m restantes`;
    }

    let color: 'emerald' | 'amber' | 'rose' = 'emerald';
    let badgeText = 'Activo';

    if (days < 1) {
      color = 'rose';
      badgeText = 'Por Expirar';
    } else if (days <= 2) {
      color = 'amber';
      badgeText = 'Poco Tiempo';
    }

    return {
      isExpired: false,
      days,
      hours,
      minutes,
      formattedText,
      percentRemaining,
      color,
      badgeText,
    };
  }

  /**
   * Prueba de conexión activa con el microservicio Cloudflare Worker (/api/health).
   */
  public static async testWorkerConnection(workerUrl?: string): Promise<{
    success: boolean;
    message: string;
    latencyMs?: number;
  }> {
    const url = (workerUrl || this.getWorkerUrl()).replace(/\/+$/, '');
    const startTime = Date.now();
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 6000);
      const res = await fetch(`${url}/api/health`, {
        method: 'GET',
        signal: controller.signal,
      });
      clearTimeout(timeoutId);
      const latencyMs = Date.now() - startTime;

      if (res.ok) {
        return {
          success: true,
          message: `Servicio Cloudflare Worker operativo (${latencyMs}ms)`,
          latencyMs,
        };
      } else {
        return {
          success: false,
          message: `El Worker respondió con código HTTP ${res.status}`,
          latencyMs,
        };
      }
    } catch (err: any) {
      const latencyMs = Date.now() - startTime;
      return {
        success: false,
        message:
          err.name === 'AbortError'
            ? 'Tiempo de espera agotado (>6s) al conectar con el Worker.'
            : (networkErrorMessage(err, 'No se pudo conectar con el servicio Cloudflare.')),
        latencyMs,
      };
    }
  }
}
