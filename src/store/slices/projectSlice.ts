import { createProjectId } from '../../utils/projectId';
import { canEditCommercial } from '../../features/proposals/commercial';
import { isProposalLink } from '../../../shared/proposalLinks';
import { applyDocumentClientEdit, applyProjectEdit, normalizeProjectEquipment, type ProjectEdit } from '../../domain/projectEdit';
import { commercialCopy, commercialState, isProposalCommercial } from '../../../shared/proposalCommercial';
import { companyDocumentCustomization, reusableDocumentTemplate, withoutCompanyIdentity } from '../../utils/companyDocumentTemplate';
import { brandedCompany } from '../../features/brand/electsunBrand';
import { DEFAULT_SIMULATION_SETTINGS } from '../defaultSimulationSettings';
import { energyCalculationMode } from '../../../shared/applicationFeatures';
import { effectiveFeatureSettings } from '../../features/application/featurePolicy';
import { SimulationSlice, ProjectSlice, SimulationStore, type CommitProjectEditsResult } from '../types';
import { applyProjectEdits, editBatchFingerprint } from '../../domain/projectEditTransaction';
import { createNewProposal, newProposalIdentity, settleConsumptionEstimate } from '../../domain/newProposal';
import { effectiveGenericPrice, priceFeatureActive } from './equipmentPriceSlice';
import { AttachedPDFDocument, CompanyProfile, DocumentCustomization, ProjectSimulation } from '../../types';
import { historyContentEqual } from '../../../shared/projectHistory';
import { authorizeProposal, can, type PermissionDecision, type ProposalAction } from '../../../shared/permissions';
import { withoutLock } from '../../features/proposals/proposalLock';
import { contentEqual } from '../sync/projectDifferences';
import { BENCHMARK_PROJECT } from '../../engine/referenceCase';
import { INITIAL_PROJECTS, generateNextProjectSequence, generateDuplicateProjectIdentifiers, withoutCustomCredits } from '../initialData';
import { calculateFinancialSummary } from '../../engine/financeEngine';
import { autoSync } from '../sync/collectionSync';
import { without } from '../sync/structuralSharing';
import { projectMutationMetadata } from '../sync/projectMutation';
import { notify } from '../notify';
import { serverBase } from '../../services/clientVersionGate';
import { DEFAULT_EDIT_COALESCE_KEY, activateJournal, recordUndo, undoAvailability, type UndoRecordOptions } from '../undo/projectUndoJournal';
import { DEFAULT_DOCUMENT_CUSTOMIZATION } from '../../constants/defaultDocumentCustomization';
import { canEditDocument } from '../../components/pdf/editor/documentEditorState';
import { normalizeDocumentLayout } from '../../../shared/documentLayout';
import { applyDocumentTextPatch, companyTemplateTextPatch, documentTextsPatch } from '../../../shared/documentTexts';
import { documentTextContextFor } from '../../utils/documentTextContext';
import { dockHighlightStore } from '../dockHighlightStore';
import { withEquipmentDatasheets, workspaceCatalog } from '../../utils/proposalAnnexes';


const ISSUER_MISSING = (action: 'guardar' | 'restablecer') => `Selecciona la empresa emisora de esta propuesta antes de ${action} su plantilla.`;
const firstActive = (projects: ProjectSimulation[]) => projects.find((p) => !p.isDeleted)?.id ?? '';
const genericPrices = (state: SimulationStore) => (equipmentId: string) => (priceFeatureActive(state) ? effectiveGenericPrice(state, equipmentId) : null);
const calculationMode = (state: SimulationStore) => energyCalculationMode(effectiveFeatureSettings(state));
const failed = (error: string) => ({ success: false, error });

export const createProjectSlice: SimulationSlice<ProjectSlice> = (set, get) => {
  const syncNow = autoSync(get, () => get().triggerAutoSync(true));
  const projectById = (id: string | null | undefined) => get().projects.find((p) => p.id === id);
  const openProject = () => projectById(get().activeProjectId || get().getActiveProject()?.id);
  /** Sello de una edición: espera a sincronizarse sobre la última versión confirmada. */
  const stamp = (project: ProjectSimulation, updatedAt = new Date().toISOString()) => ({ ...projectMutationMetadata(project, get().syncSettings), updatedAt });
  const edited = (id: string, change: (project: ProjectSimulation) => Partial<ProjectSimulation>, at?: string) =>
    get().projects.map((p) => (p.id === id ? { ...p, ...change(p), ...stamp(p, at) } : p));

  /**
   * Una edición que cambia los equipos lleva consigo sus fichas del catálogo (`withEquipmentDatasheets`): lo que se sube
   * nunca conserva la ficha del equipo anterior, esté o no abierta la vista PDF.
   */
  const withDatasheets = (state: SimulationStore, before: ProjectSimulation, after: ProjectSimulation) => {
    const { serverUrl, currentUser } = state.syncSettings;
    return withEquipmentDatasheets(before, after, workspaceCatalog(state.equipmentCatalog, serverUrl, currentUser?.organizationId), new Date().toISOString());
  };

  /**
   * Guarda de las acciones sobre una propuesta (ADR 0016): el nivel de Propuestas que pide la acción, la papelera (solo
   * lectura) y el bloqueo de un ADMIN (`lock`: contenido, estado técnico y papelera solo para un ADMIN).
   */
  const decide = (project: ProjectSimulation, action: ProposalAction): PermissionDecision =>
    authorizeProposal(get().syncSettings.currentUser, action, { isDeleted: !!project.isDeleted, lock: project.lock });
  const allowed = (project: ProjectSimulation | undefined, action: ProposalAction): project is ProjectSimulation =>
    !!project && decide(project, action).ok;
  /** Igual, y si lo frena el bloqueo lo dice (una acción del usuario que no hace nada sin explicar parece rota). */
  const allowedOrTell = (project: ProjectSimulation | undefined, action: ProposalAction): project is ProjectSimulation => {
    if (!project) return false;
    const decision = decide(project, action);
    if (!decision.ok && decision.code === 'proposal_locked') set({ saveFeedbackMessage: decision.message });
    return decision.ok;
  };

  /** Proposals in the trash are read-only until restored, whatever UI or tool calls the store. */
  const isActiveProjectTrashed = () => !!openProject()?.isDeleted;

  /** Same rule as the editor UI: writers only, never trashed or conflicted proposals. */
  const canEditActiveDocument = () => {
    const active = openProject();
    return !!active && canEditDocument({ project: active, user: get().syncSettings.currentUser });
  };

  /**
   * Diario de deshacer de la propuesta activa tras pasar de `before` a `after` (F2a1): si su diario no estaba activo se siembra
   * con el estado ANTERIOR, así el primer cambio también se deshace; luego se registra el nuevo, agrupado con la clave por
   * defecto. Va en el mismo `set` que la edición: una escritura del store, como antes.
   */
  const undoAfterEdit = (state: SimulationStore, before: ProjectSimulation, after: ProjectSimulation, options: UndoRecordOptions = { source: 'user', coalesceKey: DEFAULT_EDIT_COALESCE_KEY }) => {
    const undoHistory = recordUndo(activateJournal(state.undoHistory, before), after, { ...options, now: Date.now() });
    return undoHistory === state.undoHistory ? {} : { undoHistory, ...undoAvailability(undoHistory, state.activeProjectId) };
  };

  /**
   * Resultados de `commitProjectEdits` por `propuesta + idempotencyKey` (F2a2): repetir la clave no vuelve a aplicar. En
   * memoria y acotado (como el diario de deshacer, no se persiste); la huella del lote detecta una clave reutilizada.
   */
  const committedEdits = new Map<string, { fingerprint: string; result: CommitProjectEditsResult }>();
  const MAX_COMMITTED_EDITS = 200;
  const rememberCommit = (key: string | undefined, fingerprint: string, result: CommitProjectEditsResult) => {
    if (!key) return result;
    committedEdits.delete(key);
    committedEdits.set(key, { fingerprint, result });
    while (committedEdits.size > MAX_COMMITTED_EDITS) committedEdits.delete(committedEdits.keys().next().value!);
    return result;
  };

  /** Applies an edit to the active project, stamps mutation metadata, then auto-syncs and records undo. */
  const updateActiveProject = (edit: (project: ProjectSimulation, state: SimulationStore) => Partial<ProjectSimulation>) => {
    // Papelera, permisos y bloqueo: lo que cambia la propuesta abierta es contenido (`edit`).
    if (isActiveProjectTrashed() || !allowed(openProject(), 'edit')) return;
    let wrote = false;
    set((state) => {
      const before = state.projects.find((p) => p.id === state.activeProjectId);
      if (!before) return {};
      const after = withDatasheets(state, before, settleConsumptionEstimate(before, { ...before, ...edit(before, state), ...stamp(before) }));
      // Mismo contenido (solo cambiarían sellos): no es una edición; ni sello, ni subida, ni paso de deshacer.
      if (historyContentEqual(before, after)) return {};
      wrote = true;
      return { projects: state.projects.map((p) => (p === before ? after : p)), ...undoAfterEdit(state, before, after) };
    });
    if (wrote) get().triggerAutoSync(false);
  };

  /** Salida de propuestas de la lista activa: sus diarios de deshacer se olvidan y se abre la siguiente si hacía falta. */
  const settleRemoval = (ids: string[], projects: ProjectSimulation[], message: string, ms: number) => {
    const { activeProjectId } = get();
    notify(set, message, ms, { projects, activeProjectId: ids.includes(activeProjectId) ? firstActive(projects) : activeProjectId });
    ids.forEach((id) => get().forgetUndoJournal(id));
    const active = projectById(get().activeProjectId);
    if (active && !active.isDeleted) get().activateUndoJournal(active);
    syncNow();
  };

  /** Una propuesta nueva entra la primera de la lista, con su propia base de deshacer: Ctrl+Z nunca escribe en ella otra. */
  const addProject = (project: ProjectSimulation, patch: Partial<SimulationStore>, message: string, ms: number) => {
    notify(set, message, ms, { projects: [project, ...get().projects], ...patch });
    get().activateUndoJournal(project); // solo si quedó activa (si no, no hace nada)
    syncNow();
  };

  const signedServer = () => (get().syncSettings.currentUser ? serverBase(get().syncSettings.serverUrl) : undefined);

  const issuerId = (project: ProjectSimulation | undefined) => project?.companyProfileId || (get().companies.length === 1 ? get().companies[0].id : undefined);
  const brandedIssuer = (id: string | null | undefined): CompanyProfile | undefined => {
    const { companies } = get(), company = companies.find((item) => item.id === id);
    return company && brandedCompany(company, companies);
  };
  /** Empresa cuya plantilla se edita: la de la propuesta abierta o, sin ninguna, la activa. */
  const templateIssuer = () => {
    const project = projectById(get().activeProjectId);
    return brandedIssuer(project ? issuerId(project) : get().activeCompanyId);
  };
  const saveTemplate = (company: CompanyProfile, template: Partial<DocumentCustomization>, defaults: Partial<DocumentCustomization>, message: string) =>
    notify(set, message, 3000, {
      defaultDocumentCustomization: { ...(get().defaultDocumentCustomization || DEFAULT_DOCUMENT_CUSTOMIZATION), ...defaults },
      documentTemplatesByCompany: { ...get().documentTemplatesByCompany, [company.id]: withoutCompanyIdentity(template, company) },
    });
  const companyTemplate = (company: CompanyProfile) => companyDocumentCustomization(company, get().defaultDocumentCustomization, get().documentTemplatesByCompany);

  /** Quién firma un cambio comercial. */
  const consultant = () => {
    const { syncSettings: { currentUser: user }, localUserProfile } = get();
    return { id: user?.id, name: user?.name || localUserProfile.name || 'Consultor local' };
  };
  const editableCommercial = (id: string | null) => {
    const project = projectById(id);
    return project && canEditCommercial(project, get().syncSettings) ? project : undefined;
  };
  const writeProject = (id: string, change: (project: ProjectSimulation) => Partial<ProjectSimulation>, at?: string) => {
    const before = projectById(id);
    if (before && historyContentEqual(before, { ...before, ...change(before) })) return { success: true };
    set({ projects: edited(id, change, at) });
    get().triggerAutoSync();
    return { success: true };
  };

  /** ADR 0004: las reglas de la edición viven en `applyProjectEdit`; aquí solo se persiste, sincroniza y deshace. */
  const editActiveProject = (edit: ProjectEdit) =>
    updateActiveProject((p, state) => applyProjectEdit(p, edit, { equipmentCatalog: state.equipmentCatalog, tariffMatrix: state.tariffMatrix }));

  return {
  projects: INITIAL_PROJECTS,
  activeProjectId: '',
  activeView: 'simulator',
  searchQuery: '',
  statusFilter: 'All',
  defaultSimulationSettings: DEFAULT_SIMULATION_SETTINGS,
  defaultDocumentCustomization: DEFAULT_DOCUMENT_CUSTOMIZATION,
  documentTemplatesByCompany: {},

  isTrashActive: false,
  setIsTrashActive: (active) => set({ isTrashActive: active }),

  setActiveView: (view) => set({ activeView: view }),
  setActiveProject: (id, targetView = 'project-hub') => {
    set({ activeProjectId: id, activeView: targetView });
    const p = get().projects.find((proj) => proj.id === id);
    if (p) get().activateUndoJournal(p);
  },
  setSearchQuery: (query) => set({ searchQuery: query }),
  setStatusFilter: (filter) => set({ statusFilter: filter }),
  updateDefaultSimulationSettings: (patch) => set((state) => ({ defaultSimulationSettings: { ...state.defaultSimulationSettings, ...patch } })),

  updateDefaultDocumentCustomization: (patch) => {
    const company = templateIssuer();
    if (!company) return set({ saveFeedbackMessage: ISSUER_MISSING('guardar') });
    saveTemplate(company, { ...companyTemplate(company), ...reusableDocumentTemplate(patch) }, patch, '¡Plantilla de propuesta actualizada para futuros proyectos! 📑');
  },

  saveCurrentProjectAsDefaultDocumentTemplate: () => {
    const active = get().getActiveProject();
    if (!active) return;
    const company = brandedIssuer(issuerId(active));
    if (!company) return set({ saveFeedbackMessage: ISSUER_MISSING('guardar') });
    const template = reusableDocumentTemplate(active.customization || {});
    saveTemplate(company, structuredClone(template), template, '¡Configuración actual guardada como plantilla permanente para futuras propuestas! 🌟');
  },

  resetDefaultDocumentCustomization: () => {
    const company = templateIssuer();
    if (!company) return set({ saveFeedbackMessage: ISSUER_MISSING('restablecer') });
    notify(set, 'Plantilla de propuesta restablecida a los valores de fábrica originales 🔄', 3000, {
      defaultDocumentCustomization: DEFAULT_DOCUMENT_CUSTOMIZATION, documentTemplatesByCompany: without(get().documentTemplatesByCompany, company.id),
    });
  },

  updateProjectById: (id, edit, options) => {
    const target = projectById(id);
    if (!allowed(target, 'edit') || target.deletedAt) return false;
    let wrote = false;
    set((state) => {
      const before = state.projects.find((p) => p.id === id);
      if (!before) return {};
      const next = { ...before, ...stamp(before), ...edit(before) };
      // A restored snapshot is already a consistent project: merging it with the groups being undone would keep new data.
      const after = options?.restore ? next : withDatasheets(state, before, settleConsumptionEstimate(before, normalizeProjectEquipment(before, next)));
      // Same content: not an edit (no stamp, no upload, no undo step).
      if (historyContentEqual(before, after)) return {};
      wrote = true;
      // Solo la propuesta activa registra deshacer (como antes); una editada por id estando cerrada vuelve a sembrarse al abrirla.
      return { projects: state.projects.map((p) => (p === before ? after : p)), ...(id === state.activeProjectId ? undoAfterEdit(state, before, after) : {}) };
    });
    if (wrote) get().triggerAutoSync(false);
    return true;
  },

  setDerivedAnnexes: (id, attachedPdfs) => {
    const project = projectById(id);
    if (!allowed(project, 'edit') || project.deletedAt || project.syncStatus === 'conflict') return false;
    const current = project.customization?.attachedPdfs ?? [];
    // Solo lo derivado: las fichas del catálogo. Un anexo manual (añadido, quitado o cambiado) es una edición del usuario.
    const manual = (list: readonly AttachedPDFDocument[]) => list.filter((annex) => annex.origin !== 'catalog');
    if (!contentEqual(manual(current), manual(attachedPdfs))) return false;
    if (contentEqual(current, attachedPdfs)) return true;
    // Sin sello, sin estado pendiente, sin subida ni deshacer: mirar no actualiza la propuesta (viaja con la siguiente edición).
    // Un cambio de equipos ya trae sus fichas (`withDatasheets`); aquí solo llegan páginas, fichas nuevas del catálogo o
    // equipos que cambió otro cliente.
    set((state) => ({ projects: state.projects.map((p) => (p.id === id ? { ...p, customization: { ...(p.customization ?? {}), attachedPdfs } } : p)) }));
    return true;
  },

  commitProjectEdits: (projectId, edits, options) => {
    const reject = (message: string): CommitProjectEditsResult => ({ ok: false, errors: [{ path: '', message }], warnings: [] });
    const key = options.idempotencyKey ? `${projectId}\u0000${options.idempotencyKey}` : undefined;
    const fingerprint = editBatchFingerprint(edits);
    const previous = key ? committedEdits.get(key) : undefined;
    if (previous) {
      if (previous.fingerprint !== fingerprint) return reject('Esta clave de idempotencia ya se usó con otro lote de cambios; usa una clave nueva.');
      return previous.result.ok ? { ...previous.result, written: false, undoRecorded: false, duplicate: true } : previous.result;
    }
    const state = get();
    const before = state.projects.find((p) => p.id === projectId);
    if (!before) return reject('La propuesta no existe o ya no está disponible.');
    // La papelera es de solo lectura, como en updateActiveProject.
    if (before.isDeleted || before.deletedAt) return reject('La propuesta está en la papelera: restáurala para editarla.');
    // Módulo y bloqueo (ADR 0016), con el mensaje de `authorizeProposal`.
    const decision = decide(before, 'edit');
    if (!decision.ok) return reject(decision.message);
    // ADR 0004: las reglas viven en el dominio (applyProjectEdits → applyProjectEditPlan); aquí solo se persiste, sincroniza y deshace.
    const result = applyProjectEdits(before, edits, {
      equipmentCatalog: state.equipmentCatalog, tariffMatrix: state.tariffMatrix,
      // Elegir un modelo por ruta usa el precio genérico efectivo, como el selector del dock (sin sesión, apagado).
      genericPriceFor: genericPrices(state),
      calculationMode: calculationMode(state),
    }, { validation: options.validation, metrics: options.metrics });
    if (!result.ok) return result;
    if (result.changes.length === 0) return rememberCommit(key, fingerprint, { ...result, project: before, written: false, undoRecorded: false });
    const active = projectId === state.activeProjectId;
    const after: ProjectSimulation = withDatasheets(state, before, { ...settleConsumptionEstimate(before, result.project, options.consumptionStillEstimated), ...stamp(before) });
    // Una escritura: la propuesta y su paso de deshacer (rutas de la transacción, derivadas incluidas) en el mismo `set`.
    set((current) => ({
      projects: current.projects.map((p) => (p.id === projectId ? after : p)),
      ...(active ? undoAfterEdit(current, before, after, {
        source: options.source, coalesceKey: options.coalesceKey, turnId: options.turnId,
        fields: result.changes.map(({ path, before: from, after: to, derived }) => ({ path, before: from, after: to, derived })),
      }) : {}),
    }));
    get().triggerAutoSync(false);
    // F5a: lo que aplica el asistente se ve en vivo en el dock (destacado, sin navegar ni mover el foco). Solo el origen
    // «asistente»; el store del resaltado vive fuera de este (no añade escrituras al de propuestas).
    if (options.source === 'assistant') dockHighlightStore.publish(projectId, result.changes);
    return rememberCommit(key, fingerprint, { ...result, project: after, written: true, undoRecorded: active });
  },

  createNewProject: (payload) => {
    const state = get();
    if (!can(state.syncSettings.currentUser, 'proposals', 'edit')) return set({ saveFeedbackMessage: 'Tu cuenta no puede crear propuestas.' });
    const details = typeof payload === 'object' && payload ? payload : undefined;
    const issuer = state.getActiveCompany(); // con la marca de fábrica (nunca «Mi empresa»)
    // F2b (ADR 0009): la fábrica única del dominio, la misma que usan el asistente y los agentes. Aquí solo se leen el
    // estado (ajustes, catálogo, matriz, empresa), el reloj y el generador de ids.
    const project = createNewProposal({
      source: 'menu',
      defaults: state.defaultSimulationSettings,
      identity: {
        id: createProjectId(), now: new Date().toISOString(), sequence: generateNextProjectSequence(state.projects),
        user: state.syncSettings.currentUser, serverUrl: signedServer(),
      },
      tariffMatrix: state.tariffMatrix,
      catalog: state.equipmentCatalog,
      genericPriceFor: genericPrices(state),
      companyProfileId: issuer.id,
      customization: companyTemplate(issuer),
      client: {
        name: typeof payload === 'string' ? payload : details?.name,
        company: details?.company, province: details?.province, distributor: details?.distributor, tariffCode: details?.tariffCode, address: details?.address,
      },
    });
    addProject(project, { activeProjectId: project.id, activeView: 'simulator', isNewProjectModalOpen: false }, '¡Nueva propuesta creada con éxito! ✨', 2500);
  },

  duplicateProject: (id, options) => {
    const original = projectById(id);
    if (!allowed(original, 'duplicate')) return undefined;
    const { cleanName, versionSuffix, ...sequence } = generateDuplicateProjectIdentifiers(original, get().projects);
    const user = get().syncSettings.currentUser;
    const cloned: ProjectSimulation = {
      // La copia nace sin bloqueo (ADR 0016): es otra propuesta.
      ...withoutLock(original),
      commercial: commercialCopy(original, user || undefined),
      proposalLink: { parentId: original.id },
      // Identidad y sincronización de la copia: las mismas que una propuesta nueva (fábrica única, ADR 0009); sin sesión, la
      // autoría de la original.
      ...newProposalIdentity({ id: createProjectId(), now: new Date().toISOString(), sequence, user, serverUrl: signedServer() }),
      authorId: user?.id || original.authorId,
      authorName: user?.name || original.authorName || 'Ing. Solar',
      authorEmail: user?.email || original.authorEmail,
      client: { ...original.client, ...sequence, name: `${cleanName} (Copia)` },
      financials: withoutCustomCredits(original.financials),
    };
    addProject(cloned, options?.activate === false ? {} : { activeProjectId: cloned.id }, `¡Proyecto duplicado como versión ${versionSuffix}! ✨`, 3000);
    return cloned.id;
  },

  moveToTrash: (id) => {
    if (!allowedOrTell(projectById(id), 'trash')) return;
    const now = new Date().toISOString();
    const deletedBy = get().syncSettings.currentUser?.name || 'Ing. Solar';
    settleRemoval([id], edited(id, () => ({ isDeleted: true, deletedAt: now, deletedBy }), now), 'Proyecto movido a la papelera. 🗑️', 2500);
  },

  deleteProject: (id) => get().moveToTrash(id),

  restoreProject: (id) => {
    const target = projectById(id);
    if (!allowedOrTell(target, 'untrash')) return;
    notify(set, `Proyecto "${target.client?.name || 'Solar'}" restaurado exitosamente. ✨`, 3000, {
      projects: edited(id, () => ({ isDeleted: false, deletedAt: null, deletedBy: null })), activeProjectId: id,
    });
    get().activateUndoJournal(projectById(id)!); // base nueva: los pasos de antes de la papelera se olvidaron
    syncNow();
  },

  hardDeleteProject: (id) => {
    const target = projectById(id);
    if (!allowedOrTell(target, 'deletePermanently')) return;
    get().queueProjectDeletion(target);
    settleRemoval([id], get().projects.filter((p) => p.id !== id), 'Proyecto eliminado definitivamente.', 2500);
  },

  emptyTrash: () => {
    const trashed = get().projects.filter((p) => p.isDeleted && allowed(p, 'deletePermanently'));
    if (!trashed.length) return;
    trashed.forEach((project) => get().queueProjectDeletion(project));
    // Las bloqueadas que esta cuenta no puede borrar se quedan en la papelera (ADR 0016).
    const ids = new Set(trashed.map((p) => p.id));
    const kept = get().projects.filter((p) => p.isDeleted && !ids.has(p.id)).length;
    settleRemoval([...ids], get().projects.filter((p) => !ids.has(p.id)),
      `Se vació la papelera (${trashed.length} propuesta(s) eliminada(s)).${kept ? ` ${kept} bloqueada(s) por un administrador sigue(n) en la papelera.` : ''}`, 3000);
  },

  linkProposals: (id, parentId) => {
    if (!editableCommercial(id)) return failed('La propuesta no permite cambios.');
    if (parentId === null) return writeProject(id, (p) => ({ proposalLink: { parentId: null, color: p.proposalLink?.color } }));
    if (!editableCommercial(parentId)) return failed('La propuesta principal no está disponible para enlazar.');
    const visited = new Set([id]);
    for (let cursor = projectById(parentId); cursor; cursor = projectById(cursor.proposalLink?.parentId)) {
      if (visited.has(cursor.id)) return failed('No se puede crear un enlace circular.');
      visited.add(cursor.id);
    }
    return writeProject(id, () => ({ proposalLink: { parentId, color: undefined } }));
  },
  setProposalGroupColor: (id, color) => {
    if (!isProposalLink({ parentId: null, color })) return failed('Color de grupo inválido.');
    // El color vive en la propuesta principal del grupo.
    const visited = new Set<string>();
    let root = projectById(id);
    while (root?.proposalLink?.parentId && !visited.has(root.id)) {
      visited.add(root.id);
      const parent = projectById(root.proposalLink.parentId);
      if (!parent) break;
      root = parent;
    }
    if (!root || !editableCommercial(root.id)) return failed('El grupo no permite cambios.');
    return writeProject(root.id, (p) => ({ proposalLink: { parentId: p.proposalLink?.parentId || null, color } }));
  },
  addProposalCommercialReport: (id, report, updateCurrent) => {
    const project = editableCommercial(id);
    if (!project) return failed('La propuesta no permite cambios.');
    const current = commercialState(project), now = new Date().toISOString(), author = consultant(), note = report.note.trim();
    const reports = [...(current.reports || [])];
    // Preserve the pre-history note once, with its original state and attribution.
    if (!reports.length && current.note.trim()) {
      reports.push({
        id: `legacy-${project.id}`, projectId: id, status: current.status, note: current.note, ownerId: current.ownerId, ownerName: current.ownerName,
        createdAt: current.updatedAt || project.updatedAt, createdById: current.updatedById, createdByName: current.updatedByName,
      });
    }
    reports.push({ ...report, note, id: crypto.randomUUID(), projectId: id, createdAt: now, createdById: author.id, createdByName: author.name });
    const next = {
      ...current, ...(updateCurrent ? { status: report.status, ownerId: report.ownerId, ownerName: report.ownerName } : {}),
      note, reports, updatedAt: now, updatedById: author.id, updatedByName: author.name,
    };
    if (!isProposalCommercial(next)) return failed('Escribe una nota de hasta 4000 caracteres. Límite: 500 reportes por propuesta.');
    return writeProject(id, () => ({ commercial: next }), now);
  },
  setProposalCommercialState: (id, patch) => {
    const project = editableCommercial(id);
    if (!project) return failed('Esta propuesta no permite cambios. Revisa permisos, papelera o conflictos pendientes.');
    const previous = commercialState(project), now = new Date().toISOString(), author = consultant();
    const next = { ...previous, ...patch, updatedAt: now, updatedById: author.id, updatedByName: author.name };
    if (!isProposalCommercial(next)) return failed('Estado inválido o nota demasiado larga (máximo 4000 caracteres).');
    if ((['status', 'note', 'ownerId', 'ownerName'] as const).every((key) => previous[key] === next[key])) return { success: true };
    return writeProject(id, () => ({ commercial: next }), now);
  },

  setProjectStatus: (id, status) => {
    // El estado técnico es contenido de la propuesta: pide Editar, una en la papelera no cambia y el bloqueo lo congela.
    const project = projectById(id);
    if (!allowedOrTell(project, 'edit') || project.status === status) return;
    notify(set, `Estado actualizado a "${status}"`, 2000, { projects: edited(id, () => ({ status })) });
    syncNow();
  },

  // Todo se guarda al editar: «Guardar» solo confirma y sube lo pendiente, nunca sella una propuesta sin cambios.
  saveActiveProject: () => {
    notify(set, '¡Proyecto guardado con éxito! ✨', 2500, {});
    syncNow();
  },

  updateClient: (patch) => editActiveProject({ kind: 'client', patch }),
  updateSpecs: (patch) => editActiveProject({ kind: 'specs', patch }),
  updateRates: (patch) => editActiveProject({ kind: 'rates', patch }),
  updateFinancials: (patch) => editActiveProject({ kind: 'financials', patch }),

  updateMonthlyConsumption: (index, value) => updateActiveProject((p, state) => {
    const monthlyConsumption = [...p.monthlyConsumption];
    monthlyConsumption[index] = value;
    return applyProjectEdit(p, { kind: 'consumption', monthlyConsumption }, { equipmentCatalog: state.equipmentCatalog, tariffMatrix: state.tariffMatrix });
  }),

  updateAllMonthlyConsumption: (value) => editActiveProject({ kind: 'consumption', monthlyConsumption: Array(12).fill(value) }),

  setMonthlyConsumption: (monthlyConsumption, lockAutoPanels = false) => editActiveProject({ kind: 'consumption', monthlyConsumption, lockAutoPanels }),

  updateDocumentCustomization: (customizationPartial) => updateActiveProject((p, state) => {
    // Contacto, teléfono y correo del documento son espejo de los datos del cliente: esa parte es una edición `client` (ADR 0004).
    const client = { ...p.client };
    if (customizationPartial.clientPhone !== undefined) client.contactPhone = customizationPartial.clientPhone;
    if (customizationPartial.contactName !== undefined) client.contactPerson = customizationPartial.contactName;
    if (customizationPartial.clientEmail !== undefined) client.contactEmail = customizationPartial.clientEmail;
    return applyDocumentClientEdit(p, { customization: { ...(p.customization || {}), ...customizationPartial }, client }, { equipmentCatalog: state.equipmentCatalog });
  }),

  setDocumentLayout: (patch) => !canEditActiveDocument() ? undefined : updateActiveProject((p) => ({
    customization: { ...(p.customization || {}), layout: normalizeDocumentLayout({ ...(p.customization?.layout || {}), ...patch }) },
  })),

  setDocumentTexts: (values) => !canEditActiveDocument() ? undefined : updateActiveProject((p, state) => {
    const ctx = documentTextContextFor(state, p, calculationMode(state));
    const patch = documentTextsPatch(values, p, ctx);
    const next = applyDocumentTextPatch({ customization: p.customization || {}, client: p.client }, patch);
    return applyDocumentClientEdit(p, { customization: next.customization, client: next.client as ProjectSimulation['client'] }, { equipmentCatalog: state.equipmentCatalog });
  }),

  saveDocumentTextsToCompanyTemplate: (keys) => {
    const state = get();
    const active = state.getActiveProject();
    const company = brandedIssuer(issuerId(active));
    if (!active || !company) {
      set({ saveFeedbackMessage: ISSUER_MISSING('guardar') });
      return { saved: [], skipped: keys === 'all' ? [] : [...keys] };
    }
    const template = state.documentTemplatesByCompany[company.id] || reusableDocumentTemplate(companyTemplate(company));
    const { patch, saved, skipped } = companyTemplateTextPatch(keys, active, documentTextContextFor(state, active, calculationMode(state)), template);
    if (saved.length) {
      saveTemplate(company, { ...template, ...patch }, patch, saved.length === 1 ? 'Texto guardado en la plantilla de la empresa 📑' : `${saved.length} textos guardados en la plantilla de la empresa 📑`);
    }
    return { saved, skipped };
  },

  applySupplierPriceToProject: (equipmentType, supplierPrice, equipmentItem) => {
    if (isActiveProjectTrashed() || !allowedOrTell(openProject(), 'edit')) return;
    // Decisión (b) del ADR 0004: el precio es una edición más (normaliza, autodimensiona, sincroniza y se puede deshacer).
    editActiveProject({ kind: 'supplierPrice', equipmentType, supplierPrice, equipmentItem });
    notify(set, `¡Precio aplicado: ${supplierPrice.supplierName} ($${supplierPrice.priceUSD} USD)! 🏷️`);
  },

  getActiveProject: () => {
    const state = get();
    const activeProjects = state.projects.filter((p) => !p.isDeleted);
    const found = activeProjects.find((p) => p.id === state.activeProjectId);
    if (found && found.client && found.specs && found.rates) return found;
    return activeProjects[0] || state.projects[0] || BENCHMARK_PROJECT;
  },

  getFinancialSummary: () => {
    const p = get().getActiveProject();
    return calculateFinancialSummary(
      p.client?.province || 'Santo Domingo / Distrito Nacional',
      p.specs || BENCHMARK_PROJECT.specs,
      p.rates || BENCHMARK_PROJECT.rates,
      p.financials || BENCHMARK_PROJECT.financials,
      p.monthlyConsumption || BENCHMARK_PROJECT.monthlyConsumption,
      p.client?.customMonthlyHSP, calculationMode(get()),
    );
  },
};
};
