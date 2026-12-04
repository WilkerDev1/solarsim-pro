/**
 * Accesos de la portada del asistente y de la navegación móvil. Puro: una sola lista de destinos (vistas) y de acciones
 * rápidas, con su motivo cuando no están disponibles; `AssistantHome` y `MobileNavDrawer` la pintan y `performHomeAction` la
 * ejecuta contra el store que recibe. Abrir una vista pasa la superficie móvil a `view` sin tocar la propuesta activa ni la
 * conversación; lo que abre un modal (catálogo, ajustes, lectores de IA, nueva propuesta) deja la superficie como está.
 */
import type { AppView, SettingsTab } from '../../store/types';
import type { MobileSurface } from '../shell/shellMode';
import type { ProjectSimulation } from '../../types';
import { proposalActionBlock, proposalCompleteness } from '../../domain/proposalCompleteness';
import { equipmentTotals, readEquipment } from '../../../shared/equipment';

export type HomeActionId =
  | 'summary' | 'proposals' | 'simulator' | 'pdf-preview' | 'quotations' | 'clients' | 'company' | 'catalog' | 'settings'
  | 'new-proposal' | 'scan-datasheet' | 'scan-price-list' | 'proposal-pdf' | 'proposal-link';

/** Nombre del icono (lucide); el componente lo resuelve. */
export type HomeIcon = 'proposals' | 'simulator' | 'document' | 'quotations' | 'clients' | 'company' | 'catalog' | 'settings' | 'new' | 'datasheet' | 'prices' | 'pdf' | 'link';

export type HomeTarget =
  | { kind: 'view'; view: AppView }
  | { kind: 'settings'; tab: SettingsTab }
  | { kind: 'modal'; modal: 'new-proposal' | 'datasheet' | 'price-list' | 'share' };

export interface HomeAction {
  id: HomeActionId;
  label: string;
  /** Una línea de apoyo (solo las acciones rápidas). */
  hint?: string;
  /** Título corto de la tarjeta de acción rápida (sin él, `label`). */
  title?: string;
  /** Categoría discreta de la tarjeta de acción rápida. */
  tag?: string;
  icon: HomeIcon;
  target: HomeTarget;
  /** Motivo por el que no se puede usar ahora; con él, la acción se muestra deshabilitada y lo dice. */
  disabledReason?: string;
}

export interface HomeContext {
  /** Función `quotations` de la política efectiva (`useQuotationsFeature`). */
  quotations: boolean;
  /** Hay una propuesta abierta (existe y no está en la papelera). */
  hasActiveProposal: boolean;
  /** Motivo de `proposalActionBlock` si la propuesta abierta está incompleta. */
  proposalBlockedReason?: string | null;
}

/** Resumen de la propuesta abierta (la franja de estado de la portada y el contexto de la barra superior). */
export const PROPOSAL_SUMMARY_ACTION: HomeAction = { id: 'summary', label: 'Resumen', icon: 'proposals', target: { kind: 'view', view: 'project-hub' } };

export const NO_PROPOSAL_REASON = 'Abre una propuesta para usarlo.';

/** Destinos de navegación, en orden. Cotizaciones solo si la organización (o la preferencia local) las tiene activas. */
export function homeViewActions(context: HomeContext): HomeAction[] {
  const needsProposal = context.hasActiveProposal ? {} : { disabledReason: NO_PROPOSAL_REASON };
  const actions: (HomeAction | false)[] = [
    { id: 'proposals', label: 'Propuestas', icon: 'proposals', target: { kind: 'view', view: 'dashboard' } },
    { id: 'simulator', label: 'Simulador', icon: 'simulator', target: { kind: 'view', view: 'simulator' }, ...needsProposal },
    { id: 'pdf-preview', label: 'Vista previa PDF', icon: 'document', target: { kind: 'view', view: 'pdf-preview' }, ...needsProposal },
    context.quotations && { id: 'quotations', label: 'Cotizaciones', icon: 'quotations', target: { kind: 'view', view: 'quotations-hub' } },
    { id: 'clients', label: 'Clientes', icon: 'clients', target: { kind: 'view', view: 'clients-hub' } },
    { id: 'company', label: 'Empresa', icon: 'company', target: { kind: 'view', view: 'companies-hub' } },
    { id: 'catalog', label: 'Catálogo', icon: 'catalog', target: { kind: 'settings', tab: 'equipment' } },
    { id: 'settings', label: 'Ajustes', icon: 'settings', target: { kind: 'settings', tab: 'account' } },
  ];
  return actions.filter((action): action is HomeAction => !!action);
}

/** Acciones y modos de alta intención. */
export function homeQuickActions(context: HomeContext): HomeAction[] {
  const proposalOutput = !context.hasActiveProposal
    ? { disabledReason: NO_PROPOSAL_REASON }
    : context.proposalBlockedReason ? { disabledReason: context.proposalBlockedReason } : {};
  return [
    { id: 'new-proposal', label: 'Nueva propuesta', tag: 'Propuesta', hint: 'Cliente, consumo y equipos del catálogo', icon: 'new', target: { kind: 'modal', modal: 'new-proposal' } },
    { id: 'scan-datasheet', label: 'Escanear ficha técnica', title: 'Escanear ficha', tag: 'Catálogo', hint: 'Añade un equipo al catálogo desde su PDF o foto', icon: 'datasheet', target: { kind: 'modal', modal: 'datasheet' } },
    { id: 'scan-price-list', label: 'Escanear lista de precios', title: 'Lista de precios', tag: 'Ofertas', hint: 'Actualiza ofertas de proveedor', icon: 'prices', target: { kind: 'modal', modal: 'price-list' } },
    { id: 'proposal-pdf', label: 'PDF de la propuesta', title: 'PDF', tag: 'Entrega', hint: 'Revisa el documento y expórtalo', icon: 'pdf', target: { kind: 'view', view: 'pdf-preview' }, ...proposalOutput },
    { id: 'proposal-link', label: 'Enlace de la propuesta', title: 'Enlace web', tag: 'Entrega', hint: 'Publica la propuesta web para el cliente', icon: 'link', target: { kind: 'modal', modal: 'share' }, ...proposalOutput },
  ];
}

/** Lo que `performHomeAction` necesita del store (`useSimulationStore.getState()` lo cumple). */
export interface HomeActionStore {
  setActiveView: (view: AppView) => void;
  setIsTrashActive: (active: boolean) => void;
  setMobileSurface: (surface: MobileSurface) => void;
  openSettingsModal: (tab?: SettingsTab) => void;
  openNewProjectModal: () => void;
  openAIDatasheetModal: () => void;
  openAIPriceCatalogModal: () => void;
  openShareModal: () => void;
}

/** Ejecuta un acceso. Devuelve `false` (sin hacer nada) si está deshabilitado. */
export function performHomeAction(action: HomeAction, store: HomeActionStore): boolean {
  if (action.disabledReason) return false;
  const { target } = action;
  if (target.kind === 'view') {
    store.setIsTrashActive(false);
    store.setActiveView(target.view);
    store.setMobileSurface('view');
  } else if (target.kind === 'settings') store.openSettingsModal(target.tab);
  else if (target.modal === 'new-proposal') store.openNewProjectModal();
  else if (target.modal === 'datasheet') store.openAIDatasheetModal();
  else if (target.modal === 'price-list') store.openAIPriceCatalogModal();
  else store.openShareModal();
  return true;
}

type HomeState = { projects: readonly ProjectSimulation[]; activeProjectId?: string | null };

/** La propuesta abierta: existe y no está en la papelera. */
export const activeProposal = (state: HomeState): ProjectSimulation | undefined =>
  state.projects.find((project) => project.id === state.activeProjectId && !project.isDeleted);

/** Contexto de los accesos a partir del estado del store. */
export function homeContextFor(state: HomeState, quotations: boolean): HomeContext {
  const active = activeProposal(state);
  return { quotations, hasActiveProposal: !!active, proposalBlockedReason: active ? proposalActionBlock(active).reason : null };
}

/** Estado de la propuesta abierta para la portada y la barra superior. La potencia solo si hay paneles (nunca un 0 kWp). */
export interface HomeProposalStatus {
  name: string;
  code: string;
  /** «9.92 kWp», o vacío. */
  capacity: string;
  /** «Completa» o «Incompleta: faltan N datos» (`proposalCompleteness`). */
  completeness: string;
  incomplete: boolean;
}

export function homeProposalStatus(project: ProjectSimulation): HomeProposalStatus {
  const { incomplete, reasons } = proposalCompleteness(project);
  const kwp = equipmentTotals(readEquipment(project.specs ?? {})).capacityKWp;
  return {
    name: project.client?.name?.trim() || 'Propuesta sin cliente',
    code: project.client?.projectId ?? '',
    capacity: kwp > 0 ? `${kwp.toLocaleString('en-US', { maximumFractionDigits: 2 })} kWp` : '',
    completeness: !incomplete ? 'Completa' : reasons.length === 1 ? 'Incompleta: falta 1 dato' : `Incompleta: faltan ${reasons.length} datos`,
    incomplete,
  };
}

/** Todo lo que pinta la portada (`AssistantHomeView`). */
export interface HomeModel {
  greeting: string;
  /** Línea sobre el saludo: la organización con sesión, o el espacio local. */
  subtitle: string;
  proposal: HomeProposalStatus | null;
  views: HomeAction[];
  quick: HomeAction[];
  /** Por qué hay destinos deshabilitados, o vacío. */
  gateNote: string;
}

export function homeModel(state: HomeState & { currentUser?: { name?: string; organizationName?: string } | null }, quotations: boolean): HomeModel {
  const context = homeContextFor(state, quotations);
  const active = activeProposal(state);
  const views = homeViewActions(context);
  const gated = views.filter((action) => action.disabledReason).map((action) => action.label);
  const firstName = state.currentUser?.name?.trim().split(/\s+/)[0] ?? '';
  const organization = state.currentUser?.organizationName?.trim();
  return {
    greeting: firstName ? `Hola, ${firstName}` : 'Hola',
    subtitle: organization || 'Espacio local',
    proposal: active ? homeProposalStatus(active) : null,
    views,
    quick: homeQuickActions(context),
    gateNote: gated.length ? `${gated.join(' y ')}: abre una propuesta para usarlos.` : '',
  };
}

/** Estado REAL del agente en la portada (cápsula bajo el orbe): conexión, IA configurada y propuesta abierta. */
export interface HomeAgentStatus {
  state: 'online' | 'offline' | 'unconfigured';
  /** «SolarSim IA en línea», «Sin conexión» o «IA sin configurar». */
  label: string;
  /** La propuesta abierta (código y kWp, o su nombre) o «Listo para empezar». */
  detail: string;
}

export function homeAgentStatus(input: { aiReady: boolean; online: boolean; proposal: HomeProposalStatus | null }): HomeAgentStatus {
  const state = !input.online ? 'offline' : input.aiReady ? 'online' : 'unconfigured';
  const label = state === 'online' ? 'SolarSim IA en línea' : state === 'offline' ? 'Sin conexión' : 'IA sin configurar';
  const proposal = input.proposal;
  const detail = proposal ? ([proposal.code, proposal.capacity].filter(Boolean).join(' · ') || proposal.name) : 'Listo para empezar';
  return { state, label, detail };
}
