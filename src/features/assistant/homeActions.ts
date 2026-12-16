/**
 * Accesos de la portada del asistente y de la navegación móvil. Puro: una sola lista de destinos (vistas, en el cajón) y de
 * acciones rápidas (en la portada), con su motivo cuando no están disponibles; `AssistantHome` y `MobileNavDrawer` la pintan y `performHomeAction` la
 * ejecuta contra el store que recibe. Abrir una vista pasa la superficie móvil a `view` sin tocar la propuesta activa ni la
 * conversación; lo que abre un modal (catálogo, ajustes, lectores de IA, nueva propuesta) deja la superficie como está.
 */
import type { AppView, SettingsTab } from '../../store/types';
import type { MobileSurface } from '../shell/shellMode';
import type { ProjectSimulation } from '../../types';
import { proposalActionBlock, proposalCompleteness } from '../../domain/proposalCompleteness';
import { equipmentTotals, readEquipment } from '../../../shared/equipment';
import { can, type PermissionSubject } from '../../../shared/permissions';
import { viewAllowed } from '../session/viewAccess';

export type HomeActionId =
  | 'summary' | 'proposals' | 'simulator' | 'pdf-preview' | 'quotations' | 'clients' | 'company' | 'catalog' | 'tariffs' | 'settings'
  | 'new-proposal' | 'scan-datasheet' | 'scan-price-list' | 'proposal-pdf' | 'proposal-link';

/** Nombre del icono (lucide); el componente lo resuelve. */
export type HomeIcon = 'proposals' | 'simulator' | 'document' | 'quotations' | 'clients' | 'company' | 'catalog' | 'tariffs' | 'settings' | 'new' | 'datasheet' | 'prices' | 'pdf' | 'link';

export type HomeTarget =
  | { kind: 'view'; view: AppView } | { kind: 'settings'; tab: SettingsTab } | { kind: 'modal'; modal: 'new-proposal' | 'datasheet' | 'price-list' | 'share' };

export interface HomeAction {
  id: HomeActionId;
  label: string;
  /** Título corto de la tarjeta de acción rápida (sin él, `label`). */
  title?: string;
  /** Texto de la píldora en la portada móvil (sin él, `title`); el nombre completo va en `aria-label`. */
  short?: string;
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
  /**
   * La cuenta con sus permisos por módulo (ADR 0016): lo que no puede ver no se ofrece. Sin ella (o `null`, modo local),
   * todo.
   */
  account?: PermissionSubject | null;
}

/** Resumen de la propuesta abierta (la franja de estado de la portada y el contexto de la barra superior). */
export const PROPOSAL_SUMMARY_ACTION: HomeAction = { id: 'summary', label: 'Resumen', icon: 'proposals', target: { kind: 'view', view: 'project-hub' } };

export const NO_PROPOSAL_REASON = 'Abre una propuesta para usarlo.';

/**
 * Destinos de navegación, en orden. Cotizaciones solo si la organización (o la preferencia local) las tiene activas; cada
 * vista, solo si la cuenta ve su módulo (`viewAllowed`). Sin Propuestas, Inicio es el aterrizaje con Catálogo y Tarifas.
 */
export function homeViewActions(context: HomeContext): HomeAction[] {
  const needsProposal = context.hasActiveProposal ? {} : { disabledReason: NO_PROPOSAL_REASON };
  const sees = (view: AppView) => viewAllowed(view, context.account);
  const proposals = can(context.account, 'proposals', 'view');
  const actions: (HomeAction | false)[] = [
    { id: 'proposals', label: proposals ? 'Propuestas' : 'Inicio', icon: 'proposals', target: { kind: 'view', view: 'dashboard' } },
    sees('simulator') && { id: 'simulator', label: 'Simulador', icon: 'simulator', target: { kind: 'view', view: 'simulator' }, ...needsProposal },
    sees('pdf-preview') && { id: 'pdf-preview', label: 'Vista previa PDF', icon: 'document', target: { kind: 'view', view: 'pdf-preview' }, ...needsProposal },
    context.quotations && sees('quotations-hub') && { id: 'quotations', label: 'Cotizaciones', icon: 'quotations', target: { kind: 'view', view: 'quotations-hub' } },
    sees('clients-hub') && { id: 'clients', label: 'Clientes', icon: 'clients', target: { kind: 'view', view: 'clients-hub' } },
    { id: 'company', label: 'Empresa', icon: 'company', target: { kind: 'view', view: 'companies-hub' } },
    can(context.account, 'catalog', 'view') && { id: 'catalog', label: 'Catálogo', icon: 'catalog', target: { kind: 'settings', tab: 'equipment' } },
    !proposals && can(context.account, 'tariffs', 'view') && { id: 'tariffs', label: 'Tarifas', icon: 'tariffs', target: { kind: 'settings', tab: 'tariffs' } },
    { id: 'settings', label: 'Ajustes', icon: 'settings', target: { kind: 'settings', tab: 'account' } },
  ];
  return actions.filter((action): action is HomeAction => !!action);
}

/** Acciones y modos de alta intención. */
export function homeQuickActions(context: HomeContext): HomeAction[] {
  const proposalOutput = !context.hasActiveProposal
    ? { disabledReason: NO_PROPOSAL_REASON }
    : context.proposalBlockedReason ? { disabledReason: context.proposalBlockedReason } : {};
  const proposals = can(context.account, 'proposals', 'view');
  const actions: (HomeAction | false)[] = [
    can(context.account, 'proposals', 'edit') && { id: 'new-proposal', label: 'Nueva propuesta', icon: 'new', target: { kind: 'modal', modal: 'new-proposal' } },
    { id: 'scan-datasheet', label: 'Escanear ficha técnica', title: 'Escanear ficha', icon: 'datasheet', target: { kind: 'modal', modal: 'datasheet' } },
    { id: 'scan-price-list', label: 'Escanear lista de precios', title: 'Escanear precios', icon: 'prices', target: { kind: 'modal', modal: 'price-list' } },
    proposals && { id: 'proposal-pdf', label: 'PDF de la propuesta', short: 'PDF', icon: 'pdf', target: { kind: 'view', view: 'pdf-preview' }, ...proposalOutput },
    proposals && { id: 'proposal-link', label: 'Enlace de la propuesta', short: 'Enlace', icon: 'link', target: { kind: 'modal', modal: 'share' }, ...proposalOutput },
  ];
  return actions.filter((action): action is HomeAction => !!action);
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

type HomeState = { projects: readonly ProjectSimulation[]; activeProjectId?: string | null; currentUser?: PermissionSubject | null };

/** La propuesta abierta: existe y no está en la papelera. */
export const activeProposal = (state: HomeState): ProjectSimulation | undefined =>
  state.projects.find((project) => project.id === state.activeProjectId && !project.isDeleted);

/** Contexto de los accesos a partir del estado del store. */
export function homeContextFor(state: HomeState, quotations: boolean): HomeContext {
  const active = activeProposal(state);
  return { quotations, hasActiveProposal: !!active, proposalBlockedReason: active ? proposalActionBlock(active).reason : null, ...(state.currentUser ? { account: state.currentUser } : {}) };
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
export interface HomeModel { greeting: string; proposal: HomeProposalStatus | null; quick: HomeAction[]; }

export function homeModel(state: HomeState & { currentUser?: (PermissionSubject & { name?: string; organizationName?: string }) | null }, quotations: boolean): HomeModel {
  const context = homeContextFor(state, quotations);
  const active = activeProposal(state);
  const firstName = state.currentUser?.name?.trim().split(/\s+/)[0] ?? '';
  return { greeting: firstName ? `Hola, ${firstName}` : 'Hola', proposal: active ? homeProposalStatus(active) : null, quick: homeQuickActions(context) };
}
