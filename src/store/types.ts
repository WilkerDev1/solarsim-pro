import type { UndoHistory, UndoRecordOptions } from './undo/projectUndoJournal';
import type { ApplyProjectEditsOptions, ProjectEditSource, ProjectEditsResult, ProjectFieldEdit } from '../domain/projectEditTransaction';
import { StateCreator } from 'zustand';
import {
  ProjectSimulation,
  ClientInfo,
  SystemSpecs,
  UtilityRates,
  FinancialParams,
  FinancialSummaryResult,
  UpdateInfo,
  DocumentCustomization,
  DocumentLayoutSettings,
  SyncSettings,
  UserProfile,
  ProjectFolder,
  CompanyProfile,
  LocalUserProfile,
  DiffFieldChange,
  ProjectConflictInfo,
  TeamNotification,
} from '../types';
import { SolarEquipmentItem } from '../types/equipment';

export interface NewProjectPayload {
  name: string;
  company?: string;
  province?: string;
  distributor?: 'EDEESTE' | 'EDESUR' | 'EDENORTE' | 'CEPM';
  tariffCode?: string;
  address?: string;
}

export interface DefaultSimulationSettings {
  // 1. Proyecto y Cliente
  defaultProvince: string;
  defaultDistributor: 'EDEESTE' | 'EDESUR' | 'EDENORTE' | 'CEPM';
  defaultTariffCode: string;
  defaultQuoteValidityDays: number;

  // 2. Tarifas y Distribuidora
  defaultTargetCoveragePct: number;
  defaultZeroExport: boolean;
  defaultApplySieRetention: boolean;
  defaultEstimatedEnergyRateDOP: number;
  defaultEstimatedExportRateDOP: number;

  // 3. Equipamiento y Sistema
  defaultPanelPowerW: number;
  defaultPanelModel: string;
  defaultInverterPowerKW: number;
  defaultInverterModel?: string;
  defaultSystemLosses: number;
  defaultAnnualDegradation: number;
  defaultAutoCalculatePanels: boolean;
  defaultHasBattery: boolean;
  defaultBatteryCapacityKWh: number;
  defaultBatteryDOD: number;

  // 4. Costos y Margen de Venta
  defaultPricingMode: 'direct' | 'matrix';
  /** Set when the user picks the pricing mode in Ajustes; otherwise a stored "direct" migrates to "matrix". */
  pricingModeChosenByUser?: boolean;
  defaultDirectPriceUSDPerWp: number;
  defaultTargetMarginPct: number;
  defaultExcessEnergyDestiny: 'net_metering' | 'direct_sale';

  // 5. Finanzas e Incentivos (Ley 57-07)
  currency: 'USD' | 'DOP';
  taxRatePct: number;
  discountRatePct: number;
  applyITBISExemption: boolean;
  applyLey5707: boolean;
  ley5707AmortizationYears: number;
  lifespanYears: number;
  annualEnergyTariffEscalationPct: number;
}

/**
 * Vistas principales de la aplicación. `clients-hub` lo implementa el directorio de clientes; `quotations-hub` y
 * `quotation-editor`, el módulo de cotizaciones. `activeView` se persiste y `activeQuotationId` no: al hidratar,
 * `quotation-editor` pasa a `quotations-hub`.
 */
export type AppView = 'dashboard' | 'simulator' | 'pdf-preview' | 'project-hub' | 'companies-hub' | 'clients-hub' | 'quotations-hub' | 'quotation-editor' | 'quotation-library';
/** Pestañas del modal de Ajustes. `agents` agrupa permisos, actividad y conexión MCP. `home` es el índice de Ajustes en el móvil (en escritorio, Cuenta). */
export type SettingsTab = 'home' | 'sync' | 'account' | 'share' | 'ai' | 'equipment' | 'tariffs' | 'cloudflare' | 'features' | 'agents';

export interface CommitProjectEditsOptions extends ApplyProjectEditsOptions {
  source: ProjectEditSource;
  turnId?: string;
  /** Agrupa en un paso de deshacer con el registro anterior de la misma clave, fuente y turno (600 ms). */
  coalesceKey?: string;
  /** Repetir la clave (por propuesta) no vuelve a aplicar el lote. */
  idempotencyKey?: string;
  /** El lote ajusta un consumo estimado: conserva la marca (`settleConsumptionEstimate`). */
  consumptionStillEstimated?: boolean;
}

export type CommitProjectEditsResult =
  | (Extract<ProjectEditsResult, { ok: true }> & {
    /** Se escribió en el store (falso si el lote no cambiaba nada o era repetido). */
    written: boolean;
    /** Quedó un paso en el diario de deshacer (solo la propuesta activa lo registra). */
    undoRecorded: boolean;
    /** Respuesta guardada de una `idempotencyKey` ya usada: no se aplicó de nuevo. */
    duplicate?: boolean;
  })
  | Extract<ProjectEditsResult, { ok: false }>;

export interface ProjectSlice {
  projects: ProjectSimulation[];
  activeProjectId: string;
  activeView: AppView;
  searchQuery: string;
  statusFilter: string;
  defaultSimulationSettings: DefaultSimulationSettings;
  defaultDocumentCustomization: DocumentCustomization;
  documentTemplatesByCompany: Record<string, DocumentCustomization>;

  isTrashActive: boolean;
  setIsTrashActive: (active: boolean) => void;

  setActiveView: (view: AppView) => void;
  setActiveProject: (id: string, targetView?: 'simulator' | 'project-hub') => void;
  setSearchQuery: (query: string) => void;
  setStatusFilter: (filter: string) => void;
  updateDefaultSimulationSettings: (settings: Partial<DefaultSimulationSettings>) => void;
  updateDefaultDocumentCustomization: (customization: Partial<DocumentCustomization>) => void;
  saveCurrentProjectAsDefaultDocumentTemplate: () => void;
  resetDefaultDocumentCustomization: () => void;

  createNewProject: (payload?: string | NewProjectPayload) => void;
  /** Edits any proposal by id (agents); refuses trashed proposals. Returns false when nothing changed. */
  /** `restore: true` writes the sections verbatim (undo of a snapshot): no equipment normalization against the current groups. */
  updateProjectById: (id: string, edit: (project: ProjectSimulation) => Partial<ProjectSimulation>, options?: { restore?: boolean }) => boolean;
  /**
   * Fichas del catálogo derivadas al ver el PDF (`ProposalAnnexSync`) y su número de páginas: se guardan en este equipo sin
   * contar como edición (sin sello, sin estado pendiente, sin subida ni deshacer) y viajan con la siguiente edición real.
   * `false` si la propuesta no admite cambios o la lista toca un anexo manual (eso es una edición del usuario).
   */
  setDerivedAnnexes: (id: string, attachedPdfs: import('../types').AttachedPDFDocument[]) => boolean;
  /**
   * Transacción de edición (F2a2; ADR 0004): aplica un lote de ediciones por ruta con `applyProjectEdits` (todo o nada) y
   * lo escribe con UNA escritura del store, un sello `updatedAt`, un `triggerAutoSync(false)` y un paso del diario de
   * deshacer (si es la propuesta activa) con las rutas, derivadas incluidas. Un lote sin efecto no escribe. Repetir una
   * `idempotencyKey` devuelve el resultado anterior (`duplicate: true`) sin aplicar de nuevo.
   */
  commitProjectEdits: (projectId: string, edits: readonly ProjectFieldEdit[], options: CommitProjectEditsOptions) => CommitProjectEditsResult;
  /** Returns the new proposal id. `activate: false` keeps the user on the current proposal (agents). */
  duplicateProject: (id: string, options?: { activate?: boolean }) => string | undefined;
  moveToTrash: (id: string) => void;
  deleteProject: (id: string) => void; // Compatibilidad: delega en moveToTrash
  restoreProject: (id: string) => void;
  hardDeleteProject: (id: string) => void;
  emptyTrash: () => void;
  addProposalCommercialReport: (id: string, report: import('../../shared/proposalCommercial').ProposalReportInput, updateCurrent: boolean) => { success: boolean; error?: string };
  linkProposals: (id: string, parentId: string | null) => { success: boolean; error?: string };
  setProposalGroupColor: (id: string, color: string) => { success: boolean; error?: string };
  setProposalCommercialState: (id: string, patch: import('../../shared/proposalCommercial').ProposalCommercialPatch) => { success: boolean; error?: string };
  setProjectStatus: (id: string, status: 'Draft' | 'Final' | 'Archived') => void;
  saveActiveProject: () => void;

  updateClient: (client: Partial<ClientInfo>) => void;
  updateSpecs: (specs: Partial<SystemSpecs>) => void;
  updateRates: (rates: Partial<UtilityRates>) => void;
  updateFinancials: (financials: Partial<FinancialParams>) => void;
  updateMonthlyConsumption: (index: number, value: number) => void;
  updateAllMonthlyConsumption: (value: number) => void;
  setMonthlyConsumption: (monthlyConsumption: number[], lockAutoPanels?: boolean) => void;
  updateDocumentCustomization: (customization: Partial<DocumentCustomization>) => void;
  /** Diseño persistente del documento (secciones visibles, tema, cabecera/pie). Registra deshacer. */
  setDocumentLayout: (patch: Partial<DocumentLayoutSettings>) => void;
  /** Textos del documento por clave estable (`null` restablece). Registra deshacer. */
  setDocumentTexts: (values: Record<string, string | null>) => void;
  /** Guarda textos en la plantilla de la empresa emisora (con placeholders; nunca datos del cliente). */
  saveDocumentTextsToCompanyTemplate: (keys: readonly string[] | 'all') => { saved: string[]; skipped: string[] };
  applySupplierPriceToProject: (
    equipmentType: 'panel' | 'inverter' | 'battery',
    supplierPrice: import('../types/equipment').EquipmentSupplierPrice,
    equipmentItem?: import('../types/equipment').SolarEquipmentItem
  ) => void;

  getActiveProject: () => ProjectSimulation;
  getFinancialSummary: () => FinancialSummaryResult;
}

export interface EquipmentSlice {
  equipmentChanges: Record<string, { scope: string; baseVersion: number; revision: string }>;
  equipmentDeletionQueue: Array<{ scope: string; id: string; baseVersion: number; item?: SolarEquipmentItem }>;
  equipmentSyncFeedback: string | null;
  equipmentConflicts: Record<string, { serverItem?: SolarEquipmentItem; serverVersion?: number; reason: string }>;
  resolveEquipmentConflict: (id: string, resolution: 'accept_server' | 'keep_local' | 'fork') => void;
  equipmentCatalog: SolarEquipmentItem[];
  deletedEquipmentIds?: string[];

  /**
   * Las acciones que guardan ofertas devuelven los ids de los registros de precio que crearon (ADR 0006, Regla 1):
   * solo ofertas nuevas o con precio distinto que de verdad quedaron guardadas; `[]` sin sesión o sin permiso.
   */
  addEquipmentItem: (item: SolarEquipmentItem) => string[];
  addEquipmentBatch: (items: SolarEquipmentItem[]) => string[];
  /** `recordPrices: false` restaura sin registrar (deshacer de un agente). */
  updateEquipmentItem: (id: string, updates: Partial<SolarEquipmentItem>, options?: { recordPrices?: boolean }) => string[];
  removeEquipmentItem: (id: string) => void;
  resetEquipmentCatalogToDefaults: () => void;
  /** `transport: 'idle'`: descarga por inactividad (primera configuración, `accessBootstrap.ts`). */
  syncEquipmentWithServer: (options?: import('../services/syncService').CollectionSyncOptions) => Promise<{ success: boolean; message: string }>;

  // 🏷️ Gestión de Precios por Proveedor
  /** `priceSource: 'agent'` registra el cambio con la fuente del agente (`update_supplier_price`). */
  addOrUpdateSupplierPrice: (equipmentId: string, supplierPrice: Omit<import('../types/equipment').EquipmentSupplierPrice, 'id' | 'updatedAt'> & { id?: string }, options?: { priceSource?: 'agent' }) => string[];
  removeSupplierPrice: (equipmentId: string, supplierPriceId: string) => void;
  batchUpdateSupplierPrices: (updates: { equipmentId: string; supplierPrice: import('../types/equipment').EquipmentSupplierPrice }[]) => string[];
  setPreferredSupplier: (equipmentId: string, supplierPriceId?: string) => void;
  renameSupplier: (oldName: string, newName: string) => void;
  deleteSupplier: (supplierName: string) => void;
}

export interface SyncAuthSlice {
  workspaceScope: string;
  organizationWorkspaces: Record<string, import('./sync/organizationWorkspace').OrganizationWorkspace>;
  sessionGeneration: number;
  projectDeletionQueue: Array<{
    scope: string;
    id: string;
    baseVersion: number;
    /** Durable recovery copy; optional only for queues saved by older versions. */
    project?: ProjectSimulation;
    stage?: 'trash' | 'delete';
  }>;
  queueProjectDeletion: (project: ProjectSimulation) => void;
  /**
   * `serverTimestamp` de la última descarga de proyectos aplicada a este espacio de trabajo. Viaja con la caché de
   * proyectos de su alcance (URL del servidor + organización); sin él, o con otro alcance, la descarga es completa.
   */
  projectSyncCursor: { scope: string; serverTimestamp: string } | null;
  syncSettings: SyncSettings;
  isSyncing: boolean;
  syncFeedbackMessage: string | null;

  setSyncSettings: (settings: Partial<SyncSettings>) => void;
  loginUser: (email: string, password: string) => Promise<{ success: boolean; error?: string; code?: string }>;
  /**
   * La contraseña temporal se tecleó en esta sesión de la app: el paso «Crea tu nueva contraseña» no la vuelve a pedir. El
   * texto vive en una variable del slice, nunca en el estado ni en el disco; `matchesTemporaryPassword` la compara.
   */
  temporaryPasswordKnown: boolean;
  matchesTemporaryPassword: (value: string) => boolean;
  /** `POST /api/auth/password`; `currentPassword` solo si la temporal no se tecleó ahora. Sustituye el token y continúa. `unconfirmed`: sin respuesta, pudo cambiar. */
  changePassword: (newPassword: string, currentPassword?: string) => Promise<{ success: boolean; error?: string; code?: string; retryAfterSeconds?: number; unconfirmed?: boolean }>;
  /** Última cuenta conocida de este espacio (features/session/knownAccount.ts); viaja con él y se usa sin red. */
  knownAccount: import('../../shared/accounts').AccountProfile | null;
  /** Guarda la ficha que devolvió el servidor (la de otra cuenta se descarta). */
  applyAccountProfile: (profile: unknown) => void;
  /** `GET /api/me/profile` en segundo plano; sin red o con una API anterior queda la última conocida. */
  refreshKnownAccount: () => Promise<void>;
  /**
   * La app abrió sin que la API respondiera y la cuenta sigue sin confirmar: repite la comprobación del arranque al volver la
   * red. Con otra comprobación en curso espera a que termine y la repite una vez si sigue haciendo falta. Sin efecto con la
   * cuenta ya conocida, con un cambio de contraseña pendiente o si la API ya contestó que no tiene la ficha.
   */
  confirmKnownAccount: () => Promise<void>;
  /** Cuenta que usó este espacio por última vez: si entra otra, sus pendientes se apartan (store/sync/accountHandover.ts). */
  lastAccountId: string | null;
  /** Pendientes apartados, por `servidor|organización|cuenta`, hasta que su dueño vuelva a entrar en este equipo. */
  accountPending: Record<string, import('./sync/accountHandover').AccountParcel>;
  /** La última cuenta de este equipo fue suspendida o retirada por el servidor: sus datos quedan archivados. */
  accessBlock: AccessBlock | null;
  /** Aviso de cierre de sesión con cambios sin sincronizar (no se persiste). */
  signOutPrompt: { open: boolean; syncing: boolean; error: string | null };
  /** «Cerrar sesión» de la interfaz: sin pendientes cierra; con ellos abre el aviso. */
  requestSignOut: () => void;
  cancelSignOut: () => void;
  /** Sincroniza y cierra solo si no quedó nada sin subir. */
  syncAndSignOut: () => Promise<void>;
  /** Guarda en disco y cierra: los pendientes quedan archivados y se suben al volver a entrar con la misma cuenta. */
  keepAndSignOut: () => void;
  /** Cierra la sesión y vuelve a la puerta de acceso; el espacio de la organización queda archivado en este equipo. */
  logoutUser: () => void;
  /**
   * Primera configuración (persistida): `pending` hasta que los pasos críticos se descargan y un guardado en disco lo
   * confirma; `null` sin sesión en datos anteriores a la puerta. Ver src/features/session/accessBootstrap.ts.
   */
  accessBootstrap: import('../features/session/accessBootstrap').AccessBootstrap | null;
  /** Progreso visible de la primera configuración (no se persiste). */
  accessBootstrapRun: AccessBootstrapRun | null;
  /** Ejecuta (o reanuda) los pasos críticos y, al terminar, lanza los diferidos en segundo plano. */
  runAccessBootstrap: () => Promise<import('../features/session/accessBootstrap').BootstrapOutcome>;
  /** `fullPull` descarga toda la organización aunque haya cursor (resincronización manual). */
  syncProjectsWithServer: (silent?: boolean, options?: { fullPull?: boolean }) => Promise<{ success: boolean; message: string; reason?: import('../features/session/cloudAccess').CloudAccessReason }>;
  /**
   * Diálogo «Tu sesión expiró por seguridad» (no se persiste). `dismissedKey` = sesión expirada (`reauthKey`) para la
   * que el usuario eligió «Continuar sin conexión»: no se vuelve a abrir sola para ella, salvo una vez al reconectar si lo
   * descartó sin red (`dismissedOffline`).
   */
  reauthPrompt: { open: boolean; dismissedKey: string | null; dismissedOffline?: boolean; code?: string };
  /** Abre el diálogo si la sesión requiere reautenticación y no se descartó (arranque e invalidación). */
  ensureReauthPrompt: (options?: { reconnected?: boolean }) => void;
  dismissReauthPrompt: () => void;
  /** «Iniciar sesión» de una acción bloqueada: el diálogo si la sesión expiró; si no hay cuenta, Ajustes › Cuenta. */
  requestSignIn: () => void;
  triggerAutoSync: (immediate?: boolean) => void;
  validateSession: (options?: import('../services/syncService').TransportOptions) => Promise<{ valid: boolean; user?: UserProfile | null; error?: string }>;
}

export interface AccessBlock {
  /** Espacio archivado (`servidor|organización`). */
  scope: string;
  accountId: string;
  email: string;
  name: string;
  /** `account_disabled` u `organization_retired`. */
  code: string;
  at: string;
  pendingCount: number;
}

export interface AccessBootstrapStepView {
  status: 'waiting' | 'running' | 'done' | 'error';
  detail?: string;
  progress?: { done: number; total: number };
  /** Bytes recibidos mientras llega la respuesta (antes del recuento); `total` con `Content-Length`, si no `null`. */
  bytes?: { received: number; total: number | null };
}

export interface AccessBootstrapRun {
  scope: string;
  running: boolean;
  steps: Record<import('../features/session/accessBootstrap').CriticalBootstrapStep, AccessBootstrapStepView>;
  failure: { step: import('../features/session/accessBootstrap').CriticalBootstrapStep | 'save'; reason: import('../features/session/accessBootstrap').BootstrapFailureReason; message: string } | null;
}

export interface ImportExportSlice {
  pendingImportConflict: {
    incomingProject: ProjectSimulation;
    conflictingProject: ProjectSimulation;
    reason: string;
    /** Archivo con cotizaciones: se restauran al resolver, cuando ya se sabe a qué propuesta quedan unidas. */
    backup?: unknown;
  } | null;

  exportProjectAsJSON: (id?: string) => void;
  exportAllProjectsAsJSON: () => void;
  importProjectsFromJSON: (jsonData: any) => { success: boolean; message: string; count: number };
  resolveImportConflict: (strategy: 'next_sequence' | 'overwrite' | 'copy_version') => void;
  cancelImportConflict: () => void;
}

export interface AISlice {
  /** Proveedor con que trabajan el asistente y los escáneres (las notas de voz se transcriben siempre con Gemini). */
  aiProvider: import('../../shared/organizationAi').AiProvider;
  geminiApiKey: string;
  geminiModel: string;
  /** false: the install follows DEFAULT_GEMINI_MODEL, including future default changes. */
  geminiModelChosenByUser: boolean;
  anthropicApiKey: string;
  anthropicModel: string;
  /** false: sigue a DEFAULT_ANTHROPIC_MODEL, también si cambia en una versión posterior. */
  anthropicModelChosenByUser: boolean;

  /** Notas de voz del asistente (Ajustes → IA): se pueden grabar, con qué modelo se transcriben, idioma y envío directo. */
  voiceInputEnabled: boolean;
  transcriptionModel: string;
  transcriptionLanguage: import('../services/llm/transcription').TranscriptionLanguage;
  voiceAutoSend: boolean;

  setAiProvider: (provider: import('../../shared/organizationAi').AiProvider) => void;
  setGeminiApiKey: (key: string) => void;
  setGeminiModel: (model: string) => void;
  setAnthropicApiKey: (key: string) => void;
  setAnthropicModel: (model: string) => void;
  setVoiceSettings: (patch: Partial<import('../services/llm/transcription').VoiceSettings>) => void;
}

/** Pestaña del editor de cotización. */
export type QuotationEditorTab = 'content' | 'design' | 'attachments';
/** Pestaña del visor de la propuesta de origen dentro del editor. */
export type ProposalViewerTab = 'summary' | 'document' | 'parameters' | 'costs';
export interface QuotationEditorEntry { tab: QuotationEditorTab; viewer: ProposalViewerTab | null }
export interface QuotationReturn extends QuotationEditorEntry { quotationId: string; projectId: string }

export interface UISlice {
  /** Cotización abierta en el editor; no se persiste (al reabrir la app el editor vuelve al catálogo). */
  activeQuotationId: string | null;
  /** Abre una cotización en el editor. */
  openQuotation: (id: string) => void;
  /** Cierra el editor y vuelve al catálogo de cotizaciones. */
  closeQuotation: () => void;
  /** Punto del editor al que reabre `returnToQuotation` (o `openQuotation`, que lo reinicia). No se persiste. */
  quotationEditorEntry: QuotationEditorEntry | null;
  /** El editor la lee al montarse y la vacía: volver del gestor de plantillas o reabrir no la repite. */
  consumeQuotationEditorEntry: () => void;
  /**
   * Cotización desde la que se abrió su propuesta de origen («Abrir propuesta» en el visor): la vista de la propuesta
   * muestra «Volver a COT-…» mientras sea esa propuesta. No se persiste.
   */
  quotationReturn: QuotationReturn | null;
  /** Abre la propuesta completa (resumen) recordando la cotización y su pestaña para volver. */
  openProposalFromQuotation: (target: QuotationReturn) => void;
  /** Reabre el editor de la cotización recordada en la misma pestaña (y el visor, si estaba abierto). */
  returnToQuotation: () => void;
  /** Descarta «Volver a COT-…» sin abrir nada. */
  dismissQuotationReturn: () => void;
  /** Sección del gestor de plantillas, firmas y sellos (`quotation-library`). */
  quotationLibrarySection: 'templates' | 'signatures';
  /** Abre el gestor; al cerrarlo se vuelve al editor si había una cotización abierta, si no al catálogo. */
  openQuotationLibrary: (section?: 'templates' | 'signatures') => void;
  closeQuotationLibrary: () => void;
  appAssistantEnabled: boolean;
  /** El usuario usó el interruptor (F3b): su elección manda sobre la migración del encendido (`appAssistantEnablement.ts`). */
  appAssistantEnabledChosenByUser: boolean;
  /** Marca de la migración del encendido: 0 = no ha corrido en esta instalación. */
  appAssistantDefaultsVersion: number;
  setAppAssistantEnabled: (enabled: boolean) => void;
  /** Shell móvil (web con menos de 1024 px): la conversación o la vista activa. No se persiste. */
  mobileSurface: import('../features/shell/shellMode').MobileSurface;
  setMobileSurface: (surface: import('../features/shell/shellMode').MobileSurface) => void;
  isNewProjectModalOpen: boolean;
  isUpdateModalOpen: boolean;
  isAIDatasheetModalOpen: boolean;
  isAIPriceCatalogModalOpen: boolean;
  isShareModalOpen: boolean;
  isSettingsModalOpen: boolean;
  settingsActiveTab: SettingsTab;
  updateInfo: UpdateInfo;
  saveFeedbackMessage: string | null;

  supplierPriceModalEquipment: SolarEquipmentItem | null;

  sidebarTheme: 'dark' | 'light';
  sidebarWidth: number;

  openNewProjectModal: () => void;
  closeNewProjectModal: () => void;
  openUpdateModal: () => void;
  closeUpdateModal: () => void;
  openAIDatasheetModal: () => void;
  closeAIDatasheetModal: () => void;
  openAIPriceCatalogModal: () => void;
  closeAIPriceCatalogModal: () => void;
  openSupplierPriceModal: (item: SolarEquipmentItem) => void;
  closeSupplierPriceModal: () => void;
  openAISettingsModal: () => void;
  closeAISettingsModal: () => void;
  openShareModal: () => void;
  closeShareModal: () => void;
  openSettingsModal: (tab?: SettingsTab) => void;
  closeSettingsModal: () => void;
  setSettingsActiveTab: (tab: SettingsTab) => void;
  setUpdateInfo: (info: UpdateInfo) => void;

  toggleSidebarTheme: () => void;
  setSidebarTheme: (theme: 'dark' | 'light') => void;
  setSidebarWidth: (width: number) => void;
}

export interface FolderSlice {
  folders: ProjectFolder[];
  /** `serverFolder`/`serverDeleted` describen un conflicto sin resolver: cambió o se borró en el servidor con cambios locales sin enviar. */
  folderChanges: Record<string, { revision: string; ownerId?: string; baseVersion: number; serverFolder?: ProjectFolder; serverDeleted?: boolean }>;
  folderDeletionQueue: { id: string; ownerId?: string; baseVersion: number }[];
  folderSyncFeedback: string | null;
  /** `discard_foreign`: un ADMIN descarta el conflicto de otra cuenta de este equipo (queda lo que diga el servidor). */
  resolveFolderConflict: (id: string, resolution: 'accept_server' | 'keep_local' | 'discard_foreign') => void;
  syncFoldersWithServer: (options?: import('../services/syncService').CollectionSyncOptions) => Promise<{ success: boolean; message: string }>;
  activeFolderId: string | null;
  activeTeamMemberFilter: string | null;

  setActiveFolderId: (folderId: string | null) => void;
  setActiveTeamMemberFilter: (member: string | null) => void;
  createFolder: (name: string, color?: string, description?: string, hideFromGeneral?: boolean, visibility?: 'public' | 'private') => ProjectFolder | null;
  updateFolder: (id: string, updates: Partial<ProjectFolder>) => void;
  deleteFolder: (id: string) => void;
  moveProjectToFolder: (projectId: string, targetFolderId: string | null) => void;
}

export interface CompanyProfileSlice {
  companies: CompanyProfile[];
  activeCompanyId: string;
  localUserProfile: LocalUserProfile;

  setActiveCompany: (id: string) => void;
  getActiveCompany: () => CompanyProfile;
  /** `prefetched`: perfil ya descargado con `/api/bootstrap` (primera configuración); no se vuelve a pedir. */
  syncOrganizationCompanyProfile: (options?: import('../services/syncService').TransportOptions & { prefetched?: { profile: Partial<import('../types').CompanyProfile>; version: number } }) => Promise<{ success: boolean; error?: string }>;
  /** `reason`: el servidor no respondió o la sesión expiró durante el guardado (no es un rechazo de los datos). */
  saveOrganizationCompanyProfile: (profile: Partial<CompanyProfile>, baseVersion: number) => Promise<{ success: boolean; error?: string; reason?: 'unreachable' | 'session' }>;

}

export interface VersionHistorySlice {
  /** Diario de deshacer por propuesta, solo en memoria (src/store/undo/projectUndoJournal.ts; ADR 0004). */
  undoHistory: UndoHistory;
  /** Si la propuesta activa tiene pasos que deshacer o rehacer en su propio diario. */
  canUndo: boolean;
  canRedo: boolean;
  activeConflict: ProjectConflictInfo | null;
  projectConflicts: Record<string, ProjectConflictInfo>;
  openProjectConflict: (projectId: string) => Promise<{ success: boolean; error?: string }>;

  /** Registra el estado actual de la propuesta activa en su diario (sin opciones: fuente `user`, agrupado con la clave por defecto). */
  recordUndoState: (project: ProjectSimulation, options?: UndoRecordOptions) => void;
  /** Activa el diario de la propuesta que acaba de quedar activa (abrir, crear, duplicar…): siembra su base, nunca hereda otra. */
  activateUndoJournal: (project: ProjectSimulation) => void;
  /** Olvida el diario de una propuesta (papelera, borrado). */
  forgetUndoJournal: (projectId: string) => void;
  undo: () => void;
  redo: () => void;
  /**
   * Devuelve la propuesta a un punto de su historial en la nube (`POST /api/projects/:id/history/:entryId/restore`, CAS
   * con su `baseVersion`). Solo escritura, fuera de la papelera y sin cambios locales por subir; la restauración queda en el
   * historial como un cambio más.
   */
  restoreProjectFromHistory: (projectId: string, entryId: string) => Promise<{ success: boolean; error?: string }>;
  /**
   * Bloquea o desbloquea una propuesta en la nube (ADR 0016, solo ADMIN): `PUT /api/projects/:id/lock` con CAS sobre su
   * `baseVersion`. Con cambios sin subir sincroniza antes; si la nube cambió, recarga la propuesta y reintenta una vez.
   */
  setProposalLock: (projectId: string, locked: boolean) => Promise<{ success: boolean; error?: string }>;
  setActiveConflict: (conflict: ProjectConflictInfo | null) => void;
  /**
   * `accept_server` con cambios de contenido en este equipo los guarda antes como una copia (propuesta nueva enlazada) salvo
   * `keepLocalCopy: false`; un lector no crea copias. Lo que nunca llegó a la nube no está en el historial de cambios.
   */
  resolveConflict: (resolution: 'keep_local' | 'accept_server' | 'fork', options?: { keepLocalCopy?: boolean }) => void;
}

export interface NotificationSlice {
  notifications: TeamNotification[];
  unreadNotificationsCount: number;

  addNotification: (notification: Omit<TeamNotification, 'id' | 'timestamp' | 'read'>) => void;
  markAsRead: (id: string) => void;
  markAllAsRead: () => void;
  clearNotifications: () => void;
}

import { TariffSlice } from './slices/tariffSlice';
import { ClientSlice } from './slices/clientSlice';
import type { QuotationContent, QuotationStatus } from '../../shared/quotations';
import type { QuotationChange, QuotationDeletionCommand, QuotationMutationResult, QuotationRecord, QuotationSyncCursor } from '../types/quotation';

import type { QuotationAssetIssue } from './sync/quotationAssets';
import type {
  LibraryKind, LibraryMutationResult, QuotationLibraryState, QuotationSignature, QuotationSignatureContent, QuotationTemplate, QuotationTemplateContent,
} from '../types/quotationLibrary';

export type QuotationActionResult = { ok: true } | { ok: false; error: string };

/** Cotizaciones (docs/QUOTATIONS.md): API pura, llamable fuera de React; las reglas viven en `shared/quotations`. */
export interface QuotationSlice {
  quotations: QuotationRecord[];
  quotationChanges: Record<string, QuotationChange>;
  quotationDeletionQueue: QuotationDeletionCommand[];
  /** Cursor `since` de la última descarga aplicada entera en este espacio de trabajo. */
  quotationSyncCursor: QuotationSyncCursor | null;
  /** Espacio local: última secuencia usada por año (`'2026' → 147`); nunca baja aunque se borre una cotización. */
  quotationNumberCounters: Record<string, number>;
  quotationSyncFeedback: string | null;
  /** Imágenes o adjuntos que el servidor rechazó de forma definitiva en la última publicación, por cotización (no se guarda). */
  quotationAssetIssues: Record<string, QuotationAssetIssue[]>;
  createQuotationRecord: (overrides?: Partial<QuotationContent>) => QuotationMutationResult;
  /** Edita el contenido de un borrador; nunca cambia `status`. */
  updateQuotationRecord: (id: string, patch: Partial<QuotationContent>) => QuotationMutationResult;
  setQuotationStatus: (id: string, status: QuotationStatus) => QuotationMutationResult;
  duplicateQuotationRecord: (id: string) => QuotationMutationResult;
  deleteQuotationRecord: (id: string) => QuotationActionResult;
  /** Enlace opcional; los datos impresos `client` nunca cambian. */
  linkQuotationToClient: (id: string, clientId: string | null) => QuotationActionResult;
  moveQuotationToFolder: (id: string, folderId: string | null) => QuotationActionResult;
  resolveQuotationConflict: (id: string, resolution: 'accept_server' | 'keep_local') => void;
  /**
   * Una pasada a la vez. Una llamada durante la pasada (una edición) la repite al terminar; con `joinRunning` (apertura del
   * catálogo, sincronización global) se une a la pasada en curso sin repetirla.
   */
  syncQuotationsWithServer: (options?: import('../services/syncService').CollectionSyncOptions & { joinRunning?: boolean }) => Promise<{ success: boolean; message: string }>;
}

/**
 * Plantillas, firmas y sellos de cotización (docs/QUOTATIONS.md#plantillas-firmas-y-sellos): recursos del espacio de
 * trabajo; sin cuenta todo funciona en este equipo, con sesión se sincronizan con CAS como las cotizaciones.
 */
export interface QuotationLibrarySlice {
  quotationLibrary: QuotationLibraryState;
  quotationLibrarySyncFeedback: string | null;
  createQuotationTemplate: (content: Partial<QuotationTemplateContent>) => LibraryMutationResult<QuotationTemplate>;
  updateQuotationTemplate: (id: string, changes: Partial<QuotationTemplateContent>) => LibraryMutationResult<QuotationTemplate>;
  duplicateQuotationTemplate: (id: string) => LibraryMutationResult<QuotationTemplate>;
  /** Marca la predeterminada (desmarca las demás); `null` deja ninguna. */
  setDefaultQuotationTemplate: (id: string | null) => QuotationActionResult;
  deleteQuotationTemplate: (id: string) => QuotationActionResult;
  createQuotationSignature: (content: Partial<QuotationSignatureContent>) => LibraryMutationResult<QuotationSignature>;
  updateQuotationSignature: (id: string, changes: Partial<QuotationSignatureContent>) => LibraryMutationResult<QuotationSignature>;
  /** Una predeterminada por tipo: firma y sello. */
  setDefaultQuotationSignature: (id: string) => QuotationActionResult;
  deleteQuotationSignature: (id: string) => QuotationActionResult;
  resolveQuotationLibraryConflict: (kind: LibraryKind, id: string, resolution: 'accept_server' | 'keep_local') => void;
  syncQuotationLibraryWithServer: (options?: import('../services/syncService').CollectionSyncOptions) => Promise<{ success: boolean; message: string }>;
}

/** Importación explícita de lo guardado en este equipo sin cuenta (docs/WEB_RUNTIME.md, «Propuestas de este equipo sin cuenta»). */
export interface LocalImportSlice {
  /** De la instalación, no de un espacio ni de una cuenta. */
  localImport: import('./sync/localImport').LocalImportState;
  importLocalProposals: () => Promise<{ ok: true } & import('./sync/localImport').LocalImportOffer | { ok: false; error: string }>;
  declineLocalImport: () => void;
  acknowledgeReaderLocalImport: () => void;
  /** Copias intactas que chocaron con el servidor: gana el servidor; las de un id de otra organización (`foreign`) reciben otro. Devuelve cuántas propuestas dejaron de estar en conflicto. */
  settleLocalImport: (foreign?: import('./sync/localImportForeign').ForeignIds) => number;
}

import { FeatureSettingsSlice } from './slices/featureSettingsSlice';
import type { OrganizationAiKeySlice } from './slices/organizationAiKeySlice';
import { AgentSlice } from './slices/agentSlice';
import { EquipmentPriceSlice } from './slices/equipmentPriceSlice';
import type { ModulePermissionsSlice } from './slices/modulePermissionsSlice';

export type SimulationStore = ProjectSlice &
  EquipmentSlice &
  SyncAuthSlice &
  ImportExportSlice &
  AISlice &
  UISlice &
  FolderSlice &
  ClientSlice &
  QuotationSlice &
  QuotationLibrarySlice &
  TariffSlice &
  CompanyProfileSlice &
  VersionHistorySlice &
  NotificationSlice &
  FeatureSettingsSlice &
  OrganizationAiKeySlice &
  AgentSlice &
  LocalImportSlice &
  EquipmentPriceSlice &
  ModulePermissionsSlice;

export type SimulationState = SimulationStore;
export type SimulationSlice<T> = StateCreator<SimulationStore, [], [], T>;
