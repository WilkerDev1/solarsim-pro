import { networkErrorMessage, restrictionText } from '../features/session/cloudAccess';
import { credentialOnHold } from './sessionEvents';
import { publishedNetMeteringRates, resolveNetMeteringRegime } from '../../shared/netMetering';
import { equipmentTotals, readEquipment } from '../../shared/equipment';
import { authorizeProposal, can } from '../../shared/permissions';
import { webHeaderLogo } from '../utils/documentLogo';
import { fetchWithSessionRetry } from './syncService';
import { serverBase } from './clientVersionGate';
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
  const logo = webHeaderLogo(project.customization || {}) || '';
  return {
    companyName: text('company.name'),
    companySlogan: text('company.slogan'),
    companyFooterText: text('company.footer'),
    companyPhone: text('company.phone'),
    companyEmail: text('company.email'),
    companyRnc: text('company.rnc'),
    companyWebsite: text('company.website'),
    companyInstagram: text('company.instagram'),
    webHeaderLogoBase64: logo,
    headerLogoBase64: logo,
    coverLogoBase64: project.customization?.coverLogoBase64 ?? ELECTSUN_LOGO_COLOR_BASE64,
  };
}

/** Textos de la propuesta que el enlace publica tal como están guardados; el resto de la personalización no viaja. */
const PUBLISHED_CUSTOMIZATION = [
  'contactName', 'clientPhone', 'clientEmail', 'regulatoryNote', 'validityNote', 'panelWarrantyText', 'inverterWarrantyText', 'batteryWarrantyText',
  'workmanshipWarrantyText', 'servicesIncludedText', 'projectSummarySubtitle', 'projectEngineeringScopeText', 'customProjectSummaryParagraph1',
  'customProjectSummaryParagraph2', 'aboutUsIntroText', 'aboutUsTransitionText', 'whyChooseUsText', 'showSelfConsumptionInProposal',
] as const satisfies readonly (keyof NonNullable<ProjectSimulation['customization']>)[];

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
  } catch { return serverBase(url); }
}

/** Destino de una solicitud con sesión: HTTPS, sin credenciales, consulta ni fragmento. */
function isSecureDestination(url: string): boolean {
  try {
    const { protocol, username, password, search, hash } = new URL(url);
    return protocol === 'https:' && !username && !password && !search && !hash;
  } catch { return false; }
}

const LINK_ID = /^[a-zA-Z0-9_-]{7,64}$/;
const isLinkId = (id: unknown): id is string => typeof id === 'string' && LINK_ID.test(id);
const LEGACY_LAST_SHARE_PREFIX = 'solarsim_last_share_';
const parseStored = (key: string) => JSON.parse(localStorage.getItem(key) || 'null');
const storedKeys = (prefix: string): string[] => Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index)).filter((key): key is string => !!key?.startsWith(prefix));
const isActive = (record: { expiresAt: string }) => new Date(record.expiresAt) > new Date();
/** Datos de relleno de un registro antiguo: se sustituyen por los de la propuesta o del Worker. */
const lacksName = ({ clientName }: SharedProposalRecord) => !clientName || ['Propuesta Solar', 'Cliente Solar', 'Cliente'].includes(clientName);
const lacksCode = ({ projectCode, projectId }: SharedProposalRecord) => !projectCode || projectCode === projectId || projectCode.startsWith('proj-');
const lacksQuote = ({ quoteNumber }: SharedProposalRecord) => !quoteNumber || quoteNumber === 'C-0001';

export class ShareProposalService {
  private static historyContext(): HistoryContext | null {
    const { syncSettings, sessionGeneration } = useSimulationStore.getState();
    const user = syncSettings.currentUser;
    if (!user?.organizationId) return null;
    const serverUrl = canonicalServer(syncSettings.serverUrl);
    return { serverUrl, organizationId: user.organizationId, userId: user.id, generation: sessionGeneration,
      key: `${SCOPED_HISTORY_PREFIX}${encodeURIComponent(serverUrl)}|${encodeURIComponent(user.organizationId)}` };
  }

  /**
   * Olvida en este equipo el historial de enlaces del espacio activo (registros, ocultos y último enlace por propuesta): la
   * cuenta perdió el acceso a Propuestas (ADR 0016). Los enlaces publicados siguen en el visor; nada se revoca.
   */
  public static forgetScopedHistory(): void {
    const context = this.historyContext();
    if (!context) return;
    try {
      for (const key of storedKeys(context.key)) if (key === context.key || key.startsWith(`${context.key}:`)) localStorage.removeItem(key);
    } catch { /* Sin almacenamiento no hay nada que olvidar. */ }
    this.notifyHistoryUpdated();
  }

  public static getHistoryScopeKey(): string | null {
    return this.historyContext()?.key || null;
  }

  private static contextIsCurrent(context: HistoryContext): boolean {
    const active = this.historyContext();
    return !!active && active.key === context.key && active.userId === context.userId && active.generation === context.generation;
  }

  public static hasQuarantinedLegacyHistory(): boolean {
    const unscoped = (record: any) => !record.organizationId || !record.serverUrl;
    try {
      return this.readRecords(STORAGE_SHARED_HISTORY_KEY).some(unscoped) || storedKeys(LEGACY_LAST_SHARE_PREFIX).some((key) => {
        try {
          const record = parseStored(key);
          return !!record?.id && unscoped(record);
        } catch { return false; /* Keep malformed data for manual recovery. */ }
      });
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

  private static clearLastShareIfMatches(context: HistoryContext, id: string): void {
    try {
      for (const key of storedKeys(`${context.key}:last:`)) {
        try { if (parseStored(key)?.id === id) localStorage.removeItem(key); } catch { /* ignore */ }
      }
    } catch { /* ignore */ }
  }

  /** Registro guardado de este enlace, aunque esté oculto. */
  private static storedRecord(context: HistoryContext, id: string): SharedProposalRecord | undefined {
    return this.readRecords(context.key).find((record) => record.id === id && this.recordBelongsTo(record, context));
  }

  /** Sustituye (o añade al principio) un registro y avisa; falso si este dispositivo no pudo guardarlo. */
  private static putRecord(context: HistoryContext, records: SharedProposalRecord[], record: SharedProposalRecord): boolean {
    const index = records.findIndex((entry) => entry.id === record.id);
    if (index >= 0) records[index] = record; else records.unshift(record);
    if (!this.writeRecords(context, records)) return false;
    this.notifyHistoryUpdated();
    return true;
  }

  public static isRecordRevoked(record: Pick<SharedProposalRecord, 'revokedAt'> | null | undefined): boolean {
    return typeof record?.revokedAt === 'string' && Number.isFinite(Date.parse(record.revokedAt));
  }

  public static isShareUrlRevoked(shareUrl: string | undefined): boolean {
    const id = shareUrl?.match(/\/p\/([a-zA-Z0-9_-]{7,64})(?:[?#].*)?$/)?.[1];
    const context = id ? this.historyContext() : null;
    return !!context && this.readRecords(context.key).some((record) => this.recordBelongsTo(record, context) && record.id === id && this.isRecordRevoked(record));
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
    for (const key of storedKeys(LEGACY_LAST_SHARE_PREFIX)) {
      const projectId = key.slice(LEGACY_LAST_SHARE_PREFIX.length);
      try {
        const item = parseStored(key);
        if (item?.id && typeof item.shareUrl === 'string') legacy.push({ ...item, projectId,
          projectCode: item.projectCode || projectId, quoteNumber: item.quoteNumber || 'C-0001', clientName: item.clientName || 'Propuesta Solar',
          createdAt: item.savedAt || item.createdAt || new Date().toISOString(),
          validityDays: item.validityDays || 7, systemKWp: item.systemKWp || 0, workerUrl: item.workerUrl || this.getWorkerUrl() });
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
    return runtimeShareViewerOrigin() || serverBase(localStorage.getItem(STORAGE_WORKER_URL_KEY) ?? '') || DEFAULT_WORKER_URL;
  }

  public static setWorkerUrl(url: string): void {
    if (url?.trim()) localStorage.setItem(STORAGE_WORKER_URL_KEY, serverBase(url));
    else localStorage.removeItem(STORAGE_WORKER_URL_KEY);
  }

  public static async shareProposal(
    project: ProjectSimulation,
    summary: FinancialSummaryResult,
    validityDays: number = 7,
    workerUrlOverride?: string
  ): Promise<ShareResult> {
    const refused = (error: string): ShareResult => ({ success: false, error });
    // Staging web (`shareViewerOrigin: ''`): no se publica en ningún visor, con el motivo a la vista.
    if (!isSharePublishingAllowedInRuntime()) return refused(SHARE_DISABLED_IN_RUNTIME_TEXT);
    const baseUrl = workerUrlOverride || this.getWorkerUrl();
    try {
      const initialState = useSimulationStore.getState();
      const initialSession = initialState.syncSettings;
      const publicationContext = this.historyContext();
      if (!publicationContext || !initialSession.currentUser || !initialSession.authToken) return refused('Inicia sesión en tu organización para publicar una propuesta.');
      if (!authorizeProposal(initialSession.currentUser, 'share', { isDeleted: !!project.isDeleted, lock: project.lock }).ok) return refused('Esta cuenta no tiene permiso para publicar propuestas.');
      if (!isSecureDestination(baseUrl)) return refused('La publicación autenticada requiere una URL HTTPS.');
      await useSimulationStore.getState().loadOrganizationFeaturePolicy();
      const state = useSimulationStore.getState();
      const session = state.syncSettings;
      if (!this.contextIsCurrent(publicationContext) || session.currentUser?.id !== initialSession.currentUser.id || session.currentUser.organizationId !== initialSession.currentUser.organizationId || session.serverUrl !== initialSession.serverUrl || !session.authToken) return refused('La sesión cambió. Vuelve a intentar la publicación.');
      const policy = state.organizationFeaturePolicies[featureScope(session.serverUrl, session.currentUser.organizationId)];
      if (!policy || state.featurePolicyRequest?.status === 'error') {
        const detail = state.featurePolicyRequest?.error;
        return refused(`No se pudo confirmar la configuración de simulación del servidor${detail ? `: ${detail}` : '.'}`);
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
          ...Object.fromEntries(PUBLISHED_CUSTOMIZATION.map((field) => [field, project.customization?.[field]])),
          // Textos editados en la hoja: el Worker solo acepta strings, así que se publican resueltos como doc:<clave>.
          ...publishedDocumentTexts(project, textCtx),
        },
      };

      // Este envío no pasa por `fetchWithSessionRetry`: la misma retención con la contraseña temporal pendiente.
      if (credentialOnHold(session.authToken)) return refused(restrictionText('password_change_required', 'publicar la propuesta').message);
      const response = await fetch(`${baseUrl}/api/share`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.authToken}` },
        body: JSON.stringify({ project: projectPayload, calculationSnapshot, summary: publishedSummary(summary, project.rates), validityDays }),
      });
      const sessionChanged = 'La sesión cambió durante la publicación. Vuelve a consultar el historial de la organización original.';
      if (!this.contextIsCurrent(publicationContext)) return refused(sessionChanged);
      if (!response.ok) return refused((await response.json().catch(() => null))?.error || `Error en el servidor (${response.status})`);

      const result = await response.json();
      if (!this.contextIsCurrent(publicationContext)) return refused(sessionChanged);
      if (!result?.success || !result.shareUrl || !isLinkId(result.id)) return refused(result?.error || 'No se recibió una URL válida del servidor.');
      const { client } = project;
      const published = {
        serverUrl: publicationContext.serverUrl,
        organizationId: publicationContext.organizationId,
        id: result.id,
        // Use the selected HTTPS publication origin. Proxy transport URLs or an
        // unrelated URL in a response must never become a QR/link destination.
        shareUrl: `${baseUrl}/p/${result.id}`,
        expiresAt: result.expiresAt || new Date(Date.now() + validityDays * 86400 * 1000).toISOString(),
        validityDays: result.validityDays || validityDays,
        projectCode: client?.projectId || project.id,
        quoteNumber: client?.quoteNumber || 'C-0001',
        systemKWp: Number(summary?.systemCapacityKWp || 0),
      };
      // Cache locally for the current project
      try {
        localStorage.setItem(this.lastShareKey(publicationContext, project.id), JSON.stringify({ ...published, savedAt: new Date().toISOString(), clientName: client?.name || 'Cliente' }));
      } catch { /* ignore cache error */ }
      // Guardar en el historial centralizado de enlaces
      this.saveSharedRecord({
        ...published,
        createdById: session.currentUser.id,
        createdByName: session.currentUser.name,
        projectId: project.id,
        clientName: client?.name || 'Cliente Solar',
        companyName: client?.company || '',
        location: client?.location || client?.province || 'República Dominicana',
        createdAt: new Date().toISOString(),
        workerUrl: baseUrl,
      });
      return { ...result, shareUrl: published.shareUrl };
    } catch (err: any) {
      console.error('Error in shareProposalService:', err);
      return refused(networkErrorMessage(err, 'Error de conexión con el servicio Cloudflare. Verifica tu conexión a internet o la URL del Worker.'));
    }
  }

  /** Revoca un enlace activo en el servidor (autenticado y verificado por organización/permiso) y limpia cachés locales. */
  public static async revokeSharedLink(id: string, workerUrlOverride?: string): Promise<RevokeShareResult> {
    const refused = (error: string): RevokeShareResult => ({ success: false, error });
    if (!isLinkId(id)) return refused('El identificador del enlace no es válido.');
    const context = this.historyContext();
    const { currentUser, authToken } = useSimulationStore.getState().syncSettings;
    if (!context || !currentUser || !authToken) return refused('Inicia sesión en tu organización para revocar un enlace.');
    if (!can(currentUser, 'proposals', 'edit')) return refused('Esta cuenta no tiene permiso para revocar enlaces compartidos.');
    const baseUrl = serverBase(workerUrlOverride || this.storedRecord(context, id)?.workerUrl || this.getWorkerUrl());
    if (!isSecureDestination(baseUrl)) return refused('La revocación autenticada requiere una URL HTTPS.');

    try {
      const response = await fetchWithSessionRetry(`${baseUrl}/api/share/${encodeURIComponent(id)}`, {
        method: 'DELETE', headers: { Authorization: `Bearer ${authToken}` }, signal: AbortSignal.timeout(12000),
      }, context.serverUrl);
      const data = await response.json().catch(() => null);
      if (!this.contextIsCurrent(context)) return { ...refused('La sesión cambió durante la revocación. Vuelve a intentarlo.'), ...(response.ok && data?.success ? { revoked: true } : {}) };
      if (!response.ok || !data?.success) return refused(data?.error || `Error en el servidor (${response.status})`);
      const revokedAt: string = this.isRecordRevoked(data) ? data.revokedAt : new Date().toISOString();
      const revokedById = typeof data.revokedById === 'string' ? data.revokedById : currentUser.id;
      const revokedByName = typeof data.revokedByName === 'string' ? data.revokedByName : currentUser.name;

      // Conserva el registro como revocado (auditoría) y limpia cualquier enlace activo en caché.
      const latest = this.readRecords(context.key);
      const index = latest.findIndex((entry) => entry.id === id && this.recordBelongsTo(entry, context));
      if (index >= 0) {
        latest[index] = { ...latest[index], revokedAt, revokedById, ...(revokedByName ? { revokedByName } : {}) };
        this.writeRecords(context, latest);
      }
      this.clearLastShareIfMatches(context, id);
      this.notifyLinkRevoked(id);
      this.notifyHistoryUpdated();
      return { success: true, id, revoked: true, alreadyRevoked: Boolean(data.alreadyRevoked), revokedAt };
    } catch (err) {
      return refused(networkErrorMessage(err, 'No se pudo revocar el enlace en el servidor. Verifica tu conexión.'));
    }
  }

  public static getLastSharedInfo(projectId: string): {
    id: string; shareUrl: string; expiresAt: string; validityDays: number; savedAt: string;
  } | null {
    const context = this.historyContext();
    if (!context) return null;
    try {
      const parsed = parseStored(this.lastShareKey(context, projectId));
      if (parsed && this.recordBelongsTo(parsed, context) && isActive(parsed)) {
        if (!this.isRecordRevoked(parsed) && !this.isRecordRevoked(this.storedRecord(context, parsed.id))) return parsed;
        localStorage.removeItem(this.lastShareKey(context, projectId));
      }
      // Explicitly scoped migrated history can replace an old single-project cache.
      const record = this.getSharedHistory().find((entry) => entry.projectId === projectId && !this.isRecordRevoked(entry) && isActive(entry));
      return record ? { ...record, savedAt: record.createdAt } : null;
    } catch { return null; }
  }

  /** Lists only the remembered authenticated organization's own links. Unscoped legacy is quarantined. */
  public static getSharedHistory(): SharedProposalRecord[] {
    try {
      const context = this.historyContext();
      if (!context) return [];
      const { hasChanges, updatedRecords } = this.reconcileWithLocalProjects(this.readScopedRecords(context));
      if (hasChanges) this.writeRecords(context, updatedRecords);
      return updatedRecords.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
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
      if (lacksName(result) && project.client?.name) result.clientName = project.client.name;
      if (lacksCode(result) && project.client?.projectId) result.projectCode = project.client.projectId;
      if (lacksQuote(result) && project.client?.quoteNumber) result.quoteNumber = project.client.quoteNumber;
      if (!result.systemKWp) result.systemKWp = Number(equipmentTotals(readEquipment(project.specs)).capacityKWp.toFixed(2));
      if (!result.location) result.location = project.client.province || project.client.location;
      if (!result.companyName) result.companyName = project.client.company;
      if (JSON.stringify(result) !== JSON.stringify(record)) hasChanges = true;
      return result;
    });
    if (hasChanges && !records && this.writeRecords(context, updatedRecords)) this.notifyHistoryUpdated();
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
      if (!isSecureDestination(base)) throw new Error('Se requiere una URL HTTPS válida.');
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
            if (!record || record.organizationId !== context.organizationId || !isLinkId(record.id) || !Number.isFinite(Date.parse(record.expiresAt)) || !Number.isFinite(Date.parse(record.createdAt))) continue;
            if (this.hiddenIds(context).has(record.id)) continue;
            const scoped = { ...record,serverUrl:context.serverUrl,organizationId:context.organizationId,workerUrl:base,shareUrl:`${base}/p/${record.id}` } as SharedProposalRecord;
            const old = this.readScopedRecords(context).find(r => r.id === record.id);
            const confirmed = old ? { ...old, ...scoped } : scoped;
            if (this.isRecordRevoked(confirmed)) {
              this.clearLastShareIfMatches(context, record.id);
              this.notifyLinkRevoked(record.id);
            }
            if (JSON.stringify(old) !== JSON.stringify(confirmed)) {
              if (!this.putRecord(context, this.readScopedRecords(context), confirmed)) throw new Error('No se pudo guardar el historial en este dispositivo.');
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
    const groups = new Map<string, SharedProposalRecord[]>();
    for (const record of this.getSharedHistory()) {
      if (!lacksName(record) && !lacksCode(record) && !lacksQuote(record) && record.systemKWp) continue;
      const base = (customWorkerUrl || record.workerUrl || this.getWorkerUrl()).replace(/\/+$/, '');
      groups.set(base, [...(groups.get(base) ?? []), record]);
    }
    let updatedCount = 0;
    let errors = 0;
    const apply = (metadata: Record<string, unknown>, expectedId: string): boolean => {
      if (!this.contextIsCurrent(context)) return false;
      // Read latest storage so late hydration never restores a deleted link or discards a newer publication.
      const latest = this.readScopedRecords(context);
      const previous = latest.find((record) => record.id === expectedId);
      if (!previous) return false;
      const next = { ...previous };
      for (const field of ['clientName', 'projectCode', 'quoteNumber', 'location', 'companyName'] as const) {
        if (typeof metadata[field] === 'string' && metadata[field]) next[field] = metadata[field];
      }
      if (typeof metadata.systemKWp === 'number' && Number.isFinite(metadata.systemKWp) && metadata.systemKWp > 0) next.systemKWp = metadata.systemKWp;
      return JSON.stringify(next) !== JSON.stringify(previous) && this.putRecord(context, latest, next);
    };
    const batches = [...groups].flatMap(([base, records]) =>
      Array.from({ length: Math.ceil(records.length / 50) }, (_, page) => [base, records.slice(page * 50, (page + 1) * 50)] as const));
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
    this.putRecord(context, records, { ...records.find((entry) => entry.id === record.id), ...scoped });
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
    const kept = history.filter((record) => this.isRecordRevoked(record) || isActive(record));
    if (!this.writeRecords(context, kept)) return 0;
    const expired = history.filter((record) => !kept.includes(record)).map((record) => record.id);
    this.hideRecords(context, expired);
    expired.forEach((id) => this.clearLastShareIfMatches(context, id));
    this.notifyHistoryUpdated();
    return expired.length;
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
    const ended = (text: string): RemainingTimeInfo => ({ isExpired: true, days: 0, hours: 0, minutes: 0, formattedText: text, percentRemaining: 0, color: 'rose', badgeText: text });
    if (this.isRecordRevoked({ revokedAt })) return { ...ended('Revocado'), isRevoked: true };
    const exp = new Date(expiresAt).getTime();
    const diffMs = exp - Date.now();
    if (diffMs <= 0) return ended('Expirado');

    const totalMinutes = Math.floor(diffMs / 60_000);
    const days = Math.floor(totalMinutes / 1440);
    const hours = Math.floor((totalMinutes % 1440) / 60);
    const minutes = totalMinutes % 60;
    const totalDuration = Math.max(exp - new Date(createdAt).getTime(), 86_400_000);
    const [color, badgeText] = days < 1 ? (['rose', 'Por Expirar'] as const) : days <= 2 ? (['amber', 'Poco Tiempo'] as const) : (['emerald', 'Activo'] as const);
    return {
      isExpired: false, days, hours, minutes, color, badgeText,
      formattedText: days > 0 ? `${days}d ${hours}h restantes` : hours > 0 ? `${hours}h ${minutes}m restantes` : `${Math.max(1, minutes)}m restantes`,
      percentRemaining: Math.max(0, Math.min(100, Math.round((diffMs / totalDuration) * 100))),
    };
  }

  /** Prueba de conexión activa con el microservicio Cloudflare Worker (/api/health). */
  public static async testWorkerConnection(workerUrl?: string): Promise<{ success: boolean; message: string; latencyMs?: number }> {
    const start = Date.now();
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 6000);
      const res = await fetch(`${(workerUrl || this.getWorkerUrl()).replace(/\/+$/, '')}/api/health`, { method: 'GET', signal: controller.signal });
      clearTimeout(timeout);
      const latencyMs = Date.now() - start;
      return { success: res.ok, message: res.ok ? `Servicio Cloudflare Worker operativo (${latencyMs}ms)` : `El Worker respondió con código HTTP ${res.status}`, latencyMs };
    } catch (err: any) {
      const message = err.name === 'AbortError' ? 'Tiempo de espera agotado (>6s) al conectar con el Worker.' : networkErrorMessage(err, 'No se pudo conectar con el servicio Cloudflare.');
      return { success: false, message, latencyMs: Date.now() - start };
    }
  }
}
