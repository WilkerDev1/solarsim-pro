import { applyPermissionScope } from '../sync/permissionScope';
import { withoutCustomCredits } from '../initialData';
import { normalizeLocalImport } from '../sync/localImport';
import { normalizeCompanyProfiles } from './companyProfiles';
import { dropActiveWorkspaceArchive, initializeWorkspaces, workspaceScope as scopeOfSession } from '../sync/organizationWorkspace';
import { annexSessionKey, manualAnnexRegistry, remoteAnnexCacheIndex } from '../sync/manualAnnexRegistry';
import { purgeSessionAnnexCaches } from '../sync/remoteAnnexPurge';
import { equipmentPreviewCache } from '../../services/equipmentPreviewCache';
import { PRODUCTION_API_ORIGIN, pinnedApiOrigin } from '../../platform/runtime';
import type { SimulationStore } from '../types';
import type { SolarEquipmentItem } from '../../types/equipment';
import { serverBase } from '../../services/clientVersionGate';
import { reuseArray } from '../sync/structuralSharing';
import { changeSession } from '../sync/accountHandover';
import { canonicalServerText, downloadedArchiveScopes, sameApiOrigin, unifyEquivalentScopes } from './equivalentServerScopes';
import type { LegacyProjectSpecs, ProjectSimulation } from '../../types';
import { DEFAULT_EQUIPMENT_CATALOG } from '../../data/defaultEquipmentCatalog';
import { normalizeStoredTariffMatrix } from '../../utils/tariffExtraction';
import { DEFAULT_RD_TARIFF_MATRIX } from '../../data/rdTariffs';
import { upgradeRetiredFactoryTariffMatrix } from '../../data/factoryTariffMatrixVersions';
import { normalizeBrandName, inferBrandFromText } from '../../utils/equipmentBrandUtils';
import { DEFAULT_DOCUMENT_CUSTOMIZATION } from '../../constants/defaultDocumentCustomization';
import { migrateDefaultSimulationSettings } from '../defaultSimulationSettings';
import { normalizeAgentPolicy } from '../slices/agentSlice';
import { compactAgentActivity } from '../agentActivity/compactActivity';
import { migrateAppAssistantEnabled } from './appAssistantEnablement';
import { migrateLegacySpecs } from '../../../shared/equipment';
import { migrateStoredGeminiModel, normalizeAiProviderSettings } from '../slices/aiSlice';
import { normalizeVoiceSettings } from '../../services/llm/transcription';
import { normalizePriceState } from '../slices/equipmentPriceSlice';
import { isBootstrapDoneFor, migrateAccessBootstrap } from '../../features/session/accessBootstrap';

/** FNV-1a de 32 bits en hexadecimal: identifica una URL sin escribirla en el código. */
export function serverUrlFingerprint(url: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < url.length; i++) {
    hash ^= url.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

/** Huella de la URL exacta del servidor LAN anterior al túnel; la dirección no se publica en el repositorio. */
const RETIRED_LAN_SERVER_FINGERPRINT = '37709f52';

/** Servidores retirados: el dominio anterior y la URL exacta del servidor LAN previo al túnel (no otros servidores de la red). */
function isLegacyServerUrl(url: string | undefined): boolean {
  if (url === 'https://api.electsun.com') return true;
  return !!url && url.startsWith('http://10.') && serverUrlFingerprint(url) === RETIRED_LAN_SERVER_FINGERPRINT;
}

const COPY_MARK = /\s*\((?:Copia|Copia Importada)\)\s*/gi;
const HINAESS_BATTERY = 'Batería Hinaess 16 KwH-48 vdc.';
const HINAESS_ALIASES = ['hinaess', 'powergem', 'banco de baterías de litio'];
const BENCHMARK_ID = 'benchmark-centro-medico';

/** Especificaciones heredadas (espejo de un solo modelo): se leen aquí y pasan a grupos una sola vez, sin cambiar ningún resultado. */
function normalizeStoredSpecs(stored: ProjectSimulation['specs']): ProjectSimulation['specs'] {
  let specs: LegacyProjectSpecs = stored;
  if (specs.installationServicesDesc?.includes('Notas del Sistema:'))
    specs = { ...specs, installationServicesDesc: specs.installationServicesDesc.split('Notas del Sistema:')[0].trim().replace(/\.\s*$/, '') + '.' };
  const battery = specs.batteryBrandModel?.toLowerCase();
  if (battery && specs.batteryBrandModel !== HINAESS_BATTERY && HINAESS_ALIASES.some((alias) => battery.includes(alias)))
    specs = { ...specs, batteryBrandModel: HINAESS_BATTERY, batteryCapacityKWh: specs.batteryCapacityKWh || 16.08 };
  return migrateLegacySpecs(specs);
}

/** Limpia una propuesta guardada por versiones anteriores (idempotente); la misma referencia si no hay nada que cambiar. */
function normalizeStoredProject(p: ProjectSimulation): ProjectSimulation {
  const changes: Partial<ProjectSimulation> = {};
  const { name, projectId } = p.client ?? {};
  const cleanName = name?.replace(COPY_MARK, '');
  if (name && cleanName !== name) {
    const versioned = projectId && (projectId.includes('-V') || projectId.includes('-C'));
    changes.client = { ...p.client, name: cleanName!.trim(), projectId: versioned ? projectId : `${(projectId || 'SP-2026-001').replace(/-(?:V|C)\d+$/i, '')}-V2` };
  }
  const specs = p.specs && normalizeStoredSpecs(p.specs);
  if (specs !== p.specs) changes.specs = specs;
  // Sanitize legacy ghost overrides from all stored projects to guarantee 100% dynamic calculation
  const { customITBISSavedUSD, customLey5707CreditUSD, customCostUSD } = p.financials ?? {};
  if (p.id !== BENCHMARK_ID && [customITBISSavedUSD, customLey5707CreditUSD, customCostUSD].some((value) => value !== undefined))
    changes.financials = withoutCustomCredits(p.financials);
  return Object.keys(changes).length ? { ...p, ...changes } : p;
}

/** Propuestas de un espacio archivado o de una parcela; no se reescribe lo que ya estaba al día. */
function normalizeStoredDocuments(workspace: Partial<Pick<SimulationStore, 'projects'>>): void {
  dropLocalVersionHistory(workspace);
  if (Array.isArray(workspace.projects)) {
    const projects = workspace.projects.map(normalizeStoredProject);
    if (projects.some((project, index) => project !== workspace.projects![index])) workspace.projects = projects;
  }
}

/**
 * Hasta la 2.19 cada propuesta guardaba en este equipo sus «versiones locales» (copias enteras, `snapshotsByProject`). El
 * historial vive ahora en el servidor (migración 018): lo guardado se descarta al abrir y deja de ocupar el almacenamiento.
 */
function dropLocalVersionHistory(holder: object | null | undefined): void {
  if (holder && typeof holder === 'object' && 'snapshotsByProject' in holder) delete (holder as Record<string, unknown>).snapshotsByProject;
}

export interface HydrateOptions {
  /** Solo para pruebas: la bandera del encendido del asistente (por defecto, APP_ASSISTANT_ON_BY_DEFAULT). */
  appAssistantOnByDefault?: boolean;
}

const MOCK_PROJECT_IDS = new Set([BENCHMARK_ID, 'proj-logistics-hub', 'proj-residential-42']);
const MOCK_FOLDER_IDS = new Set(['folder-commercial', 'folder-electsun', 'folder-solarta']);
const TRASH_DAYS_MS = 30 * 24 * 60 * 60 * 1000;
const RETIRED_EQUIPMENT_IDS = new Set([
  'eq-bat-hinaess-powergem-max', // Duplicado de eq-bat-hinaess-16k
  'eq-mod-ja-550', 'eq-mod-ja-545', 'eq-mod-ja-570', 'eq-mod-jinko-575', 'eq-mod-trina-580', 'eq-mod-longi-585',
  'eq-inv-solis-5k', 'eq-inv-solis-6k', 'eq-inv-solis-10k-3p', 'eq-inv-deye-8k-us', 'eq-inv-deye-12k-3p',
  'eq-inv-growatt-6k', 'eq-inv-growatt-10k', 'eq-inv-sungrow-50k', 'eq-inv-huawei-10k',
  'eq-bat-hinaess-14k', 'eq-bat-hinaess-5k', 'eq-bat-dyness-10k', 'eq-bat-felicity-10k', 'eq-bat-felicity-5k',
  'eq-bat-pylontech-5k', 'eq-bat-pylontech-3.5k', 'eq-bat-deye-5k', 'eq-bat-deye-6k', 'eq-bat-byd-4k', 'eq-bat-huawei-5k',
]);

/** Papelera de más de 30 días; sin una fecha legible se conserva. */
function isExpiredTrash(p: ProjectSimulation): boolean {
  const since = p.isDeleted ? new Date(p.deletedAt || p.updatedAt || '').getTime() : 0;
  return since > 0 && Date.now() - since > TRASH_DAYS_MS;
}

function hydrateProjects(state: SimulationStore): void {
  // Remove legacy hardcoded mock projects and purge expired trash projects (>30 days)
  state.projects = state.projects.filter((p) => !MOCK_PROJECT_IDS.has(p.id) && !isExpiredTrash(p));
  // Clean legacy projects that had '(Copia)' embedded in client.name
  state.projects = reuseArray(state.projects, state.projects.map(normalizeStoredProject));
  const active = state.projects.filter((p) => !p.isDeleted);
  if (active.length && !active.some((p) => p.id === state.activeProjectId)) state.activeProjectId = active[0].id;
}

function hydrateCatalog(state: SimulationStore): void {
  const deleted = new Set(state.deletedEquipmentIds || []);
  if (!Array.isArray(state.equipmentCatalog) || !state.equipmentCatalog.length) {
    state.equipmentCatalog = DEFAULT_EQUIPMENT_CATALOG.filter((item) => !deleted.has(item.id));
    return;
  }
  const allowed = (item: SolarEquipmentItem) => !RETIRED_EQUIPMENT_IDS.has(item.id) && !deleted.has(item.id);
  const catalog = state.equipmentCatalog.filter(allowed);
  for (const item of DEFAULT_EQUIPMENT_CATALOG) if (allowed(item) && !catalog.some((e) => e.id === item.id || e.displayName === item.displayName)) catalog.push(item);
  // Sanitización y normalización proactiva de Marcas (Brand) para todos los items
  state.equipmentCatalog = catalog.map((item) => {
    const brand = (item.brand || '').trim();
    if (['', 'fabricante', 'desconocido'].includes(brand.toLowerCase())) return { ...item, brand: inferBrandFromText(item.displayName, item.modelSeries) };
    const normalized = normalizeBrandName(brand);
    return normalized !== brand ? { ...item, brand: normalized } : item;
  });
}

/** Ensure tariffMatrix is present and auto-migrate legacy CEPM schedules. */
function hydrateTariffs(state: SimulationStore): void {
  const factory = DEFAULT_RD_TARIFF_MATRIX, { schedules } = state.tariffMatrix ?? {};
  if (!schedules) state.tariffMatrix = factory;
  else if (!schedules.CEPM?.tariffs?.['RBT-1']) {
    const CEPM = { ...factory.schedules.CEPM, ...schedules.CEPM, tariffs: { ...factory.schedules.CEPM.tariffs, ...schedules.CEPM?.tariffs } };
    state.tariffMatrix = { ...state.tariffMatrix, schedules: { ...schedules, CEPM } };
  }
  // Datos de fábrica, no del usuario: una matriz que es exactamente una de fábrica anterior (nadie la editó, escaneó
  // ni descargó distinta) pasa a la vigente, aquí y en los espacios archivados de otras organizaciones. Cualquier otra
  // se conserva tal cual; Ajustes → Tarifas avisa si hay un pliego de fábrica más nuevo. Ver docs/AI_TARIFF_CONTEXT.md.
  for (const workspace of [state, ...Object.values(state.organizationWorkspaces || {})])
    if (workspace?.tariffMatrix) workspace.tariffMatrix = upgradeRetiredFactoryTariffMatrix(workspace.tariffMatrix);
  try { state.tariffMatrix = normalizeStoredTariffMatrix(state.tariffMatrix); } catch {
    state.tariffSyncStatus = 'error';
    state.tariffSyncError = 'El pliego guardado requiere revisión: contiene datos incompletos o inválidos. Se conserva para corregirlo.';
  }
}

export function hydrateSimulationStore(state: SimulationStore | undefined, options: HydrateOptions = {}): void {
  if (!state) return;
  dropLocalVersionHistory(state);
  // Hasta la 2.20 Inicio alternaba tarjetas/lista y guardaba la elección: la mezcla del persist la reintroduciría.
  delete (state as SimulationStore & { dashboardViewMode?: unknown }).dashboardViewMode;
  // `activeView` se guarda pero `activeQuotationId` no: reabrir en el editor dejaría una vista sin cotización.
  if (state.activeView === 'quotation-editor') state.activeView = 'quotations-hub';
  if (Array.isArray(state.projects)) hydrateProjects(state);
  // Encendido de una sola vez (F3b, encendido en F5b con APP_ASSISTANT_ON_BY_DEFAULT): lo no elegido se enciende una vez.
  Object.assign(state, migrateAppAssistantEnabled(state, { onByDefault: options.appAssistantOnByDefault }));
  hydrateCatalog(state);
  // Clean legacy mock test folders
  if (Array.isArray(state.folders)) state.folders = state.folders.filter((f) => !MOCK_FOLDER_IDS.has(f.id));

  // Auto-migrate legacy serverUrl to official Cloudflare domain: the old domain, an empty URL, or the exact pre-tunnel
  // LAN server (matched by fingerprint so the production address is not listed in the public repo).
  // Normalize to PRODUCTION_API_ORIGIN first so `pinWebApiOrigin` below can detect a cross-environment transition
  // (e.g. legacy production session opening staging) and invalidate the foreign session before pinning.
  if (state.syncSettings && (isLegacyServerUrl(state.syncSettings.serverUrl) || !state.syncSettings.serverUrl)) { state.syncSettings.serverUrl = PRODUCTION_API_ORIGIN; }

  hydrateTariffs(state);
  state.defaultDocumentCustomization = { ...DEFAULT_DOCUMENT_CUSTOMIZATION, ...state.defaultDocumentCustomization };
  state.documentTemplatesByCompany ||= {};
  state.agentPolicy = normalizeAgentPolicy(state.agentPolicy);
  // Hasta la 2.17.0 cada cambio guardaba la propuesta entera como huella: compactarlo al abrir libera ese espacio.
  state.agentActivity = Array.isArray(state.agentActivity) ? compactAgentActivity(state.agentActivity) : [];
  state.pendingAgentActions = [];
  Object.assign(state, migrateStoredGeminiModel(state.geminiModel, state.geminiModelChosenByUser));
  Object.assign(state, normalizeAiProviderSettings(state));
  Object.assign(state, normalizeVoiceSettings(state));
  if (state.defaultSimulationSettings) state.defaultSimulationSettings = migrateDefaultSimulationSettings(state.defaultSimulationSettings);
  Object.assign(state, normalizePriceState(state));
  for (const workspace of Object.values(state.organizationWorkspaces || {})) {
    if (Array.isArray(workspace?.agentActivity)) workspace.agentActivity = compactAgentActivity(workspace.agentActivity);
    if (workspace?.defaultSimulationSettings) workspace.defaultSimulationSettings = migrateDefaultSimulationSettings(workspace.defaultSimulationSettings);
    if (workspace && ('genericPrices' in workspace || 'pricePending' in workspace || 'proposalPriceLive' in workspace)) Object.assign(workspace, normalizePriceState(workspace));
  }
  state.companies = normalizeCompanyProfiles(state.companies, true);
  if (!state.companies.some(c => c.id === state.activeCompanyId)) state.activeCompanyId = state.companies.find(c => c.isDefault)!.id;
  state.localUserProfile = { ...state.localUserProfile, activeCompanyId: state.activeCompanyId };
  state.accountPending ||= {};
  state.localImport = normalizeLocalImport(state.localImport);
  for (const parcel of Object.values(state.accountPending)) {
    if (!parcel || !('pricePending' in parcel)) continue;
    const { pricePending, proposalPriceLive } = normalizePriceState(parcel);
    Object.assign(parcel, { pricePending, proposalPriceLive });
  }
  initializeWorkspaces(state);
  // También lo archivado y lo apartado: pasa al espacio activo, o se importa, sin volver a hidratarse.
  for (const workspace of [...Object.values(state.organizationWorkspaces ?? {}), ...Object.values(state.accountPending)]) if (workspace) normalizeStoredDocuments(workspace);
  dropActiveWorkspaceArchive(state);
  const downloadedScopes = downloadedArchiveScopes(state, pinnedApiOrigin());
  pinWebApiOrigin(state);
  sweepForeignAnnexCache(state);
  // Puerta de acceso: datos sin marcador (2.17.1 o anteriores) con usuario recordado cuentan como arranque completo
  // (también los espacios archivados de otras organizaciones que completaron su descarga).
  state.accessBootstrap = migrateAccessBootstrap(state.accessBootstrap, !!state.syncSettings?.currentUser, scopeOfSession(state.syncSettings), downloadedScopes);
  // Permisos por módulo (ADR 0016): lo guardado de un módulo que la cuenta ya no ve no se vuelve a mostrar, aunque la app
  // se cerrara antes de ajustarlo. La validación de la sesión lo repite con los permisos al día.
  state.restrictedArchive ||= {};
  if (state.syncSettings?.currentUser) {
    const scope = scopeOfSession(state.syncSettings);
    Object.assign(state, applyPermissionScope(state, { scope, accountId: state.syncSettings.currentUser.id, subject: state.syncSettings.currentUser, now: new Date().toISOString() }).patch);
  }

  // Validación y auto-renovación silenciosa de sesión en segundo plano al iniciar la app.
  if (typeof window !== 'undefined' && validatesSessionAfterHydrate(state)) {
    setTimeout(() => {
      state.validateSession().then((result) => { if (result.valid) return state.loadOrganizationFeaturePolicy(); }).catch(() => {});
    }, 1200);
  }
}

/**
 * La validación silenciosa tras hidratar (y su consulta de funciones) solo corre con sesión y el arranque completo de ESTE
 * espacio. Con la primera configuración pendiente la hace la puerta (pasos «Cuenta» y «Funciones»): una consulta paralela
 * reemplazaría la del paso y lo haría fallar.
 */
export function validatesSessionAfterHydrate(state: Pick<SimulationStore, 'syncSettings' | 'accessBootstrap'>): boolean {
  return !!state.syncSettings?.authToken && isBootstrapDoneFor(state.accessBootstrap, scopeOfSession(state.syncSettings));
}

type AnnexPurge = (options?: { previousScope?: string; keepSession?: string }) => unknown;

/**
 * Servidor fijado (`pinnedApiOrigin`): web con `apiOrigin` (`/runtime-config.json`) y Electron (producción, salvo el
 * override de desarrollo `VITE_SOLARSIM_DESKTOP_API_ORIGIN`). El mismo servidor escrito de otra forma (mayúsculas,
 * `:443`) se normaliza conservando sesión y espacio, y los espacios de la misma organización guardados con distintas formas
 * se fusionan (`unifyEquivalentScopes`). Lo guardado que apunte a otro servidor pasa al fijado y
 * suelta su sesión (era de otro servidor); el espacio de trabajo de ese servidor se archiva sin perder nada, como al
 * cambiar de servidor en Ajustes, y se purga la caché de anexos de la cuenta anterior (bytes descargados, vínculos y
 * vistas previas de su espacio). Solo una web sin `apiOrigin` (Vite en desarrollo) no cambia nada.
 */
export function pinWebApiOrigin(state: SimulationStore, deps: { pinned?: string | null; purge?: AnnexPurge } = {}): void {
  const pinned = deps.pinned !== undefined ? deps.pinned : pinnedApiOrigin();
  if (!pinned || !state.syncSettings) return;
  const canonical = canonicalServerText(pinned);
  // Antes de unir espacios: al hacerlo se anota de quién es cada anexo sin subir, ya con el servidor canónico.
  manualAnnexRegistry.rekey(canonical);
  // Siempre, aunque el servidor activo ya sea el canónico: el archivo de otra forma de la URL quedaría inalcanzable.
  unifyEquivalentScopes(state, pinned, normalizeStoredProject);
  // Lo mismo en lo que se guarda fuera del store, y antes de cualquier barrido: los anexos que esta cuenta descargó son
  // suyos aunque el índice los nombre con otra forma del servidor. La organización y el usuario no se tocan.
  remoteAnnexCacheIndex.rekey(canonical);
  void equipmentPreviewCache.rekeyScopes(canonical);
  const stored = serverBase(state.syncSettings.serverUrl || '');
  // El mismo servidor escrito de otra forma (mayúsculas en el host, `:443` explícito): no es otro servidor. Se conserva la
  // sesión; sus espacios ya pasaron a la forma canónica.
  if (stored === pinned || sameApiOrigin(stored, pinned)) {
    state.syncSettings.serverUrl = pinned;
    return;
  }
  const previousScope = state.workspaceScope || scopeOfSession(state.syncSettings);
  const syncSettings = { ...state.syncSettings, serverUrl: pinned, authToken: null, currentUser: null, lastSyncTimestamp: null };
  Object.assign(state, changeSession(state, syncSettings), { syncSettings });
  // Otro servidor y sin sesión: nada de lo descargado por la cuenta anterior se queda en este equipo.
  void (deps.purge ?? purgeSessionAnnexCaches)({ previousScope });
}

/**
 * Barrido ligero al arrancar: lo que el índice de anexos descargados tenga de una sesión que no es la activa (otra cuenta,
 * organización o servidor, o ninguna sesión) se purga; lo de la sesión activa y los anexos propios de este equipo se
 * conservan. Sin entradas ajenas en el índice no toca IndexedDB.
 */
export function sweepForeignAnnexCache(state: Pick<SimulationStore, 'syncSettings'>, purge: AnnexPurge = purgeSessionAnnexCaches): void {
  const sync = state.syncSettings;
  const keepSession = sync ? annexSessionKey(sync.serverUrl || '', sync.currentUser?.organizationId, sync.currentUser?.id) : '';
  void purge(keepSession ? { keepSession } : {});
}
