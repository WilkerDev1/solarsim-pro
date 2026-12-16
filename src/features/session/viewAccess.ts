/**
 * Vistas según los permisos por módulo (puro; ADR 0016). Una vista de un módulo sin acceso no se pinta ni se ofrece en
 * la navegación: `App` y `restoreShownView` caen a Inicio, que para una cuenta sin propuestas es el aterrizaje con sus
 * módulos (`ModuleLanding`). El panel, la empresa y los ajustes son de todos. `null` (modo local) lo ve todo.
 */
import { can, type PermissionModule, type PermissionSubject } from '../../../shared/permissions';
import type { AppView } from '../../store/types';

const VIEW_MODULES: Partial<Record<AppView, PermissionModule>> = {
  simulator: 'proposals',
  'pdf-preview': 'proposals',
  'project-hub': 'proposals',
  'clients-hub': 'clients',
  'quotations-hub': 'quotations',
  'quotation-editor': 'quotations',
  'quotation-library': 'quotations',
};

/** Módulo que hace falta ver para abrir la vista, o `null` si es de todos. */
export const viewModule = (view: AppView): PermissionModule | null => VIEW_MODULES[view] ?? null;

/** ¿Puede la cuenta abrir esta vista? */
export const viewAllowed = (view: AppView, subject: PermissionSubject | null | undefined): boolean => {
  const module = viewModule(view);
  return !module || can(subject, module, 'view');
};

/** La vista que se puede pintar: la pedida o, sin acceso, Inicio. */
export const allowedView = (view: AppView, subject: PermissionSubject | null | undefined): AppView => (viewAllowed(view, subject) ? view : 'dashboard');

/** Inicio sin propuestas: el aterrizaje con accesos a los módulos de la cuenta en lugar de la lista y el árbol. */
export const showsModuleLanding = (subject: PermissionSubject | null | undefined): boolean => !can(subject, 'proposals', 'view');
