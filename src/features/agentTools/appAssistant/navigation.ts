/**
 * Navegación autorizada del asistente (`navigate_app_view`). Puro: sin store ni DOM. La lista de vistas es CERRADA: nunca
 * una URL, una ruta de archivo ni un comando; lo que no está en la lista se rechaza. `resolveNavigation` valida la petición
 * contra el estado (propuesta activa o visible, cotización visible, lo que oculta la organización) y devuelve el efecto que
 * la app aplica (`ports.navigate`) o el motivo del rechazo. Navegar nunca cierra la conversación (vive en la sesión, fuera
 * de React) ni cambia la propuesta activa, salvo que se pida abrir otra propuesta.
 *
 * Permisos por módulo (ADR 0016): una vista de un módulo sin acceso (`canView`) no se ofrece en la declaración
 * (`navigationTargets` recorta su lista) y se rechaza con `module_forbidden`. Sin `canView`, todo como antes.
 */
import { MODULE_LABELS, type PermissionModule } from '../../../../shared/permissions';

export const ASSISTANT_APP_VIEWS = [
  'dashboard', 'project-hub', 'simulator', 'pdf-preview', 'quotations-hub', 'quotation-editor', 'quotation-library',
  'clients-hub', 'companies-hub', 'trash', 'settings',
] as const;
export type AssistantAppView = (typeof ASSISTANT_APP_VIEWS)[number];

export const ASSISTANT_SETTINGS_TABS = ['sync', 'account', 'share', 'ai', 'equipment', 'cloudflare', 'features', 'agents'] as const;
export type AssistantSettingsTab = (typeof ASSISTANT_SETTINGS_TABS)[number];

const PROPOSAL_VIEWS: readonly AssistantAppView[] = ['project-hub', 'simulator', 'pdf-preview'];
const QUOTATION_VIEWS: readonly AssistantAppView[] = ['quotations-hub', 'quotation-editor', 'quotation-library'];
/** Vistas en las que el panel del asistente no se ve (un modal o la papelera encima): el turno sigue, el chat reaparece al salir. */
const CHAT_HIDDEN_VIEWS: readonly AssistantAppView[] = ['settings', 'trash'];

/** Módulo que pide cada vista (al menos Ver); las que no están aquí no piden ninguno (Empresa y marca, Ajustes). */
const VIEW_MODULE: Partial<Record<AssistantAppView, PermissionModule>> = {
  dashboard: 'proposals', 'project-hub': 'proposals', simulator: 'proposals', 'pdf-preview': 'proposals', trash: 'proposals',
  'quotations-hub': 'quotations', 'quotation-editor': 'quotations', 'quotation-library': 'quotations', 'clients-hub': 'clients',
};
/** Pestañas de Ajustes de un módulo: la del catálogo de equipos. */
const SETTINGS_TAB_MODULE: Partial<Record<AssistantSettingsTab, PermissionModule>> = { equipment: 'catalog' };

/** Vistas y pestañas de Ajustes que la cuenta puede abrir (las listas completas si puede verlo todo). */
export function navigationTargets(canView: (module: PermissionModule) => boolean): { views: AssistantAppView[]; settingsTabs: AssistantSettingsTab[] } {
  const reachable = (module: PermissionModule | undefined) => !module || canView(module);
  return {
    views: ASSISTANT_APP_VIEWS.filter((view) => reachable(VIEW_MODULE[view])),
    settingsTabs: ASSISTANT_SETTINGS_TABS.filter((tab) => reachable(SETTINGS_TAB_MODULE[tab])),
  };
}

export const VIEW_LABELS: Readonly<Record<AssistantAppView, string>> = {
  dashboard: 'Propuestas', 'project-hub': 'Resumen de la propuesta', simulator: 'Simulador', 'pdf-preview': 'Documento de la propuesta',
  'quotations-hub': 'Cotizaciones', 'quotation-editor': 'Editor de cotización', 'quotation-library': 'Biblioteca de cotizaciones',
  'clients-hub': 'Clientes', 'companies-hub': 'Empresa y marca', trash: 'Papelera', settings: 'Ajustes',
};

export interface NavigationRequest { view: string; proposalId?: string; quotationId?: string; settingsTab?: string; }

export interface NavigationState {
  /** Propuesta activa de la app (aunque la vista actual no la muestre). */
  activeProjectId?: string | null;
  /** ¿La propuesta existe y es visible en este espacio (`findVisibleProject`)? */
  isProposalVisible(id: string): boolean;
  isQuotationVisible(id: string): boolean;
  /** Política efectiva (la organización manda sobre lo local). */
  features: { quotations: boolean; clientsDirectory: boolean };
  /** ¿Puede la cuenta ver el módulo? Sin él, todos (espacio local o pruebas puras). */
  canView?: (module: PermissionModule) => boolean;
}

export type NavigationRejection = 'unknown_view' | 'needs_proposal' | 'needs_quotation' | 'hidden_by_organization' | 'invalid_settings_tab' | 'module_forbidden';

export type NavigationResolution =
  | { ok: true; view: AssistantAppView; proposalId?: string; quotationId?: string; settingsTab?: AssistantSettingsTab; chatHidden: boolean }
  | { ok: false; code: NavigationRejection; message: string };

const reject = (code: NavigationRejection, message: string): NavigationResolution => ({ ok: false, code, message });

export function resolveNavigation(request: NavigationRequest, state: NavigationState): NavigationResolution {
  const view = request.view as AssistantAppView;
  if (!(ASSISTANT_APP_VIEWS as readonly string[]).includes(request.view))
    return reject('unknown_view', `Vista desconocida. Vistas disponibles: ${ASSISTANT_APP_VIEWS.join(', ')}. No se abren URL ni rutas.`);
  const chatHidden = CHAT_HIDDEN_VIEWS.includes(view);
  const blocked = (module: PermissionModule | undefined) => !!module && !!state.canView && !state.canView(module);
  const forbidden = (module: PermissionModule) =>
    reject('module_forbidden', `Tu cuenta no tiene acceso a ${MODULE_LABELS[module]}: no le ofrezcas esa vista; si la pide, dile que lo pida a un administrador.`);
  const viewModule = VIEW_MODULE[view];
  if (viewModule && blocked(viewModule)) return forbidden(viewModule);
  if (QUOTATION_VIEWS.includes(view) && !state.features.quotations)
    return reject('hidden_by_organization', 'El módulo de cotizaciones está desactivado en la configuración de la organización: no se puede abrir.');
  if (view === 'clients-hub' && !state.features.clientsDirectory)
    return reject('hidden_by_organization', 'El directorio de clientes no está disponible en esta configuración.');
  if (PROPOSAL_VIEWS.includes(view)) {
    const proposalId = request.proposalId || state.activeProjectId || undefined;
    if (!proposalId) return reject('needs_proposal', `«${VIEW_LABELS[view]}» necesita una propuesta: indica proposalId (search_projects) o abre una antes.`);
    if (!state.isProposalVisible(proposalId))
      return reject('needs_proposal', 'Esa propuesta no está disponible en este espacio: busca otra con search_projects.');
    return { ok: true, view, proposalId, chatHidden };
  }
  if (view === 'quotation-editor') {
    if (!request.quotationId) return reject('needs_quotation', 'El editor de cotización necesita quotationId; sin él, abre quotations-hub.');
    if (!state.isQuotationVisible(request.quotationId)) return reject('needs_quotation', 'Esa cotización no está disponible en este espacio.');
    return { ok: true, view, quotationId: request.quotationId, chatHidden };
  }
  if (view === 'settings') {
    if (request.settingsTab === undefined) return { ok: true, view, chatHidden };
    if (!(ASSISTANT_SETTINGS_TABS as readonly string[]).includes(request.settingsTab))
      return reject('invalid_settings_tab', `Pestaña de Ajustes desconocida. Pestañas: ${ASSISTANT_SETTINGS_TABS.join(', ')}.`);
    const tabModule = SETTINGS_TAB_MODULE[request.settingsTab as AssistantSettingsTab];
    if (tabModule && blocked(tabModule)) return forbidden(tabModule);
    return { ok: true, view, settingsTab: request.settingsTab as AssistantSettingsTab, chatHidden };
  }
  return { ok: true, view, chatHidden };
}
