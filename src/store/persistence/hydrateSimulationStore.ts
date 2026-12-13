import { normalizeLocalImport } from '../sync/localImport';
import { normalizeCompanyProfiles } from './companyProfiles';
import { dropActiveWorkspaceArchive, initializeWorkspaces, workspaceScope as scopeOfSession } from '../sync/organizationWorkspace';
import { annexSessionKey, manualAnnexRegistry, remoteAnnexCacheIndex } from '../sync/manualAnnexRegistry';
import { purgeSessionAnnexCaches } from '../sync/remoteAnnexPurge';
import { equipmentPreviewCache } from '../../services/equipmentPreviewCache';
import { PRODUCTION_API_ORIGIN, pinnedApiOrigin } from '../../platform/runtime';
import type { SimulationStore } from '../types';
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

/** Limpia una propuesta guardada por versiones anteriores (idempotente); la misma referencia si no hay nada que cambiar. */
function normalizeStoredProject(p: ProjectSimulation): ProjectSimulation {
  let updated = p;
  if (p.client?.name && /\((?:Copia|Copia Importada|COPIA)\)/i.test(p.client.name)) {
    const clean = p.client.name.replace(/\s*\((?:Copia|Copia Importada|COPIA)\)\s*/gi, '').trim();
    const baseProjId = (p.client.projectId || 'SP-2026-001').replace(/-(?:V|C)\d+$/i, '');
    const newProjId = p.client.projectId && (p.client.projectId.includes('-V') || p.client.projectId.includes('-C'))
      ? p.client.projectId
      : `${baseProjId}-V2`;
    updated = {
      ...updated,
      client: {
        ...updated.client,
        name: clean,
        projectId: newProjId,
      },
    };
  }
  if (updated.specs?.installationServicesDesc && updated.specs.installationServicesDesc.includes('Notas del Sistema:')) {
    const cleanDesc = updated.specs.installationServicesDesc.split('Notas del Sistema:')[0].trim().replace(/\.\s*$/, '') + '.';
    updated = {
      ...updated,
      specs: {
        ...updated.specs,
        installationServicesDesc: cleanDesc,
      },
    };
  }
  // Datos locales heredados (espejo de un solo modelo): se leen aquí, antes de migrarlos a grupos.
  const legacySpecs: LegacyProjectSpecs | undefined = updated.specs;
  if (
    legacySpecs?.batteryBrandModel &&
    (legacySpecs.batteryBrandModel.toLowerCase().includes('hinaess') ||
      legacySpecs.batteryBrandModel.toLowerCase().includes('powergem') ||
      legacySpecs.batteryBrandModel.toLowerCase().includes('banco de baterías de litio')) &&
    legacySpecs.batteryBrandModel !== 'Batería Hinaess 16 KwH-48 vdc.'
  ) {
    const renamed: LegacyProjectSpecs = {
      ...legacySpecs,
      batteryBrandModel: 'Batería Hinaess 16 KwH-48 vdc.',
      batteryCapacityKWh: legacySpecs.batteryCapacityKWh || 16.08,
    };
    updated = { ...updated, specs: renamed };
  }
  // Datos locales heredados: los equipos pasan a grupos una sola vez (idempotente; no cambia ningún resultado).
  if (updated.specs) {
    const migrated = migrateLegacySpecs(updated.specs);
    if (migrated !== updated.specs) {
      updated = { ...updated, specs: migrated };
    }
  }
  // Sanitize legacy ghost overrides from all stored projects to guarantee 100% dynamic calculation
  if (updated.financials && updated.id !== 'benchmark-centro-medico') {
    if (
      updated.financials.customITBISSavedUSD !== undefined ||
      updated.financials.customLey5707CreditUSD !== undefined ||
      updated.financials.customCostUSD !== undefined
    ) {
      const nextFin = { ...updated.financials };
      delete nextFin.customITBISSavedUSD;
      delete nextFin.customLey5707CreditUSD;
      delete nextFin.customCostUSD;
      updated = {
        ...updated,
        financials: nextFin,
      };
    }
  }
  return updated;
}

/** Propuestas e historial de un espacio archivado o de una parcela; no se reescribe lo que ya estaba al día. */
function normalizeStoredDocuments(workspace: Partial<Pick<SimulationStore, 'projects' | 'snapshotsByProject'>>): void {
  if (Array.isArray(workspace.projects)) {
    const projects = workspace.projects.map(normalizeStoredProject);
    if (projects.some((project, index) => project !== workspace.projects![index])) workspace.projects = projects;
  }
  for (const [id, points] of Object.entries(workspace.snapshotsByProject ?? {})) {
    if (!Array.isArray(points)) continue;
    const next = points.map((point) => {
      const specs = point?.data?.specs && migrateLegacySpecs(point.data.specs);
      return specs && specs !== point.data.specs ? { ...point, data: { ...point.data, specs } } : point;
    });
    if (next.some((point, index) => point !== points[index])) workspace.snapshotsByProject = { ...workspace.snapshotsByProject, [id]: next };
  }
}

export interface HydrateOptions {
  /** Solo para pruebas: la bandera del encendido del asistente (por defecto, APP_ASSISTANT_ON_BY_DEFAULT). */
  appAssistantOnByDefault?: boolean;
}

export function hydrateSimulationStore(state: SimulationStore | undefined, options: HydrateOptions = {}): void {
  // `activeView` se guarda pero `activeQuotationId` no: reabrir en el editor dejaría una vista sin cotización.
  if (state?.activeView === 'quotation-editor') state.activeView = 'quotations-hub';
  if (state && state.projects && Array.isArray(state.projects)) {
    // Remove legacy hardcoded mock projects and purge expired trash projects (>30 days)
    const mockProjectIds = new Set(['benchmark-centro-medico', 'proj-logistics-hub', 'proj-residential-42']);
    const CUTOFF_30_DAYS = 30 * 24 * 60 * 60 * 1000;
    const isExpiredTrash = (p: any) => {
      if (!p.isDeleted) return false;
      if (!p.deletedAt && !p.updatedAt) return false;
      const raw = p.deletedAt || p.updatedAt;
      const t = new Date(raw).getTime();
      if (isNaN(t) || t <= 0) return false;
      return Date.now() - t > CUTOFF_30_DAYS;
    };
    state.projects = state.projects.filter((p) => !mockProjectIds.has(p.id) && !isExpiredTrash(p));

    // Clean legacy projects that had '(Copia)' embedded in client.name
    const cleaned = state.projects.map(normalizeStoredProject);
    if (cleaned.some((project, index) => project !== state.projects[index])) state.projects = cleaned;
    const activeProjects = state.projects.filter((p) => !p.isDeleted);
    if (activeProjects.length > 0 && (!state.activeProjectId || !activeProjects.some((p) => p.id === state.activeProjectId))) {
      state.activeProjectId = activeProjects[0].id;
    }
  }
  if (state) {
    // Encendido de una sola vez (F3b, encendido en F5b con APP_ASSISTANT_ON_BY_DEFAULT): lo no elegido se enciende una vez.
    Object.assign(state, migrateAppAssistantEnabled(state, { onByDefault: options.appAssistantOnByDefault }));
    if (!state.equipmentCatalog || !Array.isArray(state.equipmentCatalog) || state.equipmentCatalog.length === 0) {
      state.equipmentCatalog = DEFAULT_EQUIPMENT_CATALOG.filter((equipment) => !(state.deletedEquipmentIds || []).includes(equipment.id));
    } else {
      const legacyDefaultIdsToRemove = new Set([
        'eq-bat-hinaess-powergem-max', // Duplicado de eq-bat-hinaess-16k
        'eq-mod-ja-550', 'eq-mod-ja-545', 'eq-mod-ja-570', 'eq-mod-jinko-575', 'eq-mod-trina-580', 'eq-mod-longi-585',
        'eq-inv-solis-5k', 'eq-inv-solis-6k', 'eq-inv-solis-10k-3p', 'eq-inv-deye-8k-us', 'eq-inv-deye-12k-3p',
        'eq-inv-growatt-6k', 'eq-inv-growatt-10k', 'eq-inv-sungrow-50k', 'eq-inv-huawei-10k',
        'eq-bat-hinaess-14k', 'eq-bat-hinaess-5k', 'eq-bat-dyness-10k', 'eq-bat-felicity-10k', 'eq-bat-felicity-5k',
        'eq-bat-pylontech-5k', 'eq-bat-pylontech-3.5k', 'eq-bat-deye-5k', 'eq-bat-deye-6k', 'eq-bat-byd-4k', 'eq-bat-huawei-5k',
      ]);
      const deletedIds = new Set(state.deletedEquipmentIds || []);
      state.equipmentCatalog = state.equipmentCatalog.filter(
        (e) => !legacyDefaultIdsToRemove.has(e.id) && !deletedIds.has(e.id)
      );
      DEFAULT_EQUIPMENT_CATALOG.forEach((def) => {
        if (
          !legacyDefaultIdsToRemove.has(def.id) &&
          !deletedIds.has(def.id) &&
          !state.equipmentCatalog.some((e) => e.id === def.id || e.displayName === def.displayName)
        ) {
          state.equipmentCatalog.push(def);
        }
      });

      // Sanitización y normalización proactiva de Marcas (Brand) para todos los items
      state.equipmentCatalog = state.equipmentCatalog.map((item) => {
        const currentBrand = (item.brand || '').trim();
        if (!currentBrand || currentBrand.toLowerCase() === 'fabricante' || currentBrand.toLowerCase() === 'desconocido') {
          const inferred = inferBrandFromText(item.displayName, item.modelSeries);
          return { ...item, brand: inferred };
        }
        const normalized = normalizeBrandName(currentBrand);
        return normalized !== currentBrand ? { ...item, brand: normalized } : item;
      });
    }
    // Clean legacy mock test folders
    if (state.folders && Array.isArray(state.folders)) {
      const mockFolderIds = new Set(['folder-commercial', 'folder-electsun', 'folder-solarta']);
      state.folders = state.folders.filter((f) => !mockFolderIds.has(f.id));
    }

    // Auto-migrate legacy serverUrl to official Cloudflare domain: the old domain, an empty URL, or the exact pre-tunnel
    // LAN server (matched by fingerprint so the production address is not listed in the public repo).
    // Normalize to PRODUCTION_API_ORIGIN first so `pinWebApiOrigin` below can detect a cross-environment transition
    // (e.g. legacy production session opening staging) and invalidate the foreign session before pinning.
    if (state.syncSettings && (isLegacyServerUrl(state.syncSettings.serverUrl) || !state.syncSettings.serverUrl)) {
      state.syncSettings.serverUrl = PRODUCTION_API_ORIGIN;
    }

    // Ensure tariffMatrix is present and auto-migrate legacy CEPM schedules
    if (!state.tariffMatrix || !state.tariffMatrix.schedules) {
      state.tariffMatrix = DEFAULT_RD_TARIFF_MATRIX;
    } else {
      const cepmSchedule = state.tariffMatrix.schedules.CEPM;
      if (!cepmSchedule || !cepmSchedule.tariffs || !cepmSchedule.tariffs['RBT-1']) {
        state.tariffMatrix = {
          ...state.tariffMatrix,
          schedules: {
            ...state.tariffMatrix.schedules,
            CEPM: { ...DEFAULT_RD_TARIFF_MATRIX.schedules.CEPM, ...cepmSchedule, tariffs: { ...DEFAULT_RD_TARIFF_MATRIX.schedules.CEPM.tariffs, ...cepmSchedule?.tariffs } },
          },
        };
      }
    }

    // Datos de fábrica, no del usuario: una matriz que es exactamente una de fábrica anterior (nadie la editó, escaneó
    // ni descargó distinta) pasa a la vigente, aquí y en los espacios archivados de otras organizaciones. Cualquier otra
    // se conserva tal cual; Ajustes → Tarifas avisa si hay un pliego de fábrica más nuevo. Ver docs/AI_TARIFF_CONTEXT.md.
    state.tariffMatrix = upgradeRetiredFactoryTariffMatrix(state.tariffMatrix);
    for (const workspace of Object.values(state.organizationWorkspaces || {})) {
      if (workspace?.tariffMatrix) workspace.tariffMatrix = upgradeRetiredFactoryTariffMatrix(workspace.tariffMatrix);
    }

    try {
      state.tariffMatrix = normalizeStoredTariffMatrix(state.tariffMatrix);
    } catch {
      state.tariffSyncStatus = 'error';
      state.tariffSyncError = 'El pliego guardado requiere revisión: contiene datos incompletos o inválidos. Se conserva para corregirlo.';
    }

    if (!state.defaultDocumentCustomization) {
      state.defaultDocumentCustomization = DEFAULT_DOCUMENT_CUSTOMIZATION;
    } else {
      state.defaultDocumentCustomization = {
        ...DEFAULT_DOCUMENT_CUSTOMIZATION,
        ...state.defaultDocumentCustomization,
      };
    }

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

    // Validación y auto-renovación silenciosa de sesión en segundo plano al iniciar la app.
    if (typeof window !== 'undefined' && validatesSessionAfterHydrate(state)) {
      setTimeout(() => {
        state.validateSession().then((result) => { if (result.valid) return state.loadOrganizationFeaturePolicy(); }).catch(() => {});
      }, 1200);
    }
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
  const stored = (state.syncSettings.serverUrl || '').trim().replace(/\/+$/, '');
  if (stored === pinned) {
    state.syncSettings.serverUrl = pinned;
    return;
  }
  // El mismo servidor escrito de otra forma (mayúsculas en el host, `:443` explícito): no es otro servidor. Se conserva la
  // sesión; sus espacios ya pasaron a la forma canónica.
  if (sameApiOrigin(stored, pinned)) {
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
