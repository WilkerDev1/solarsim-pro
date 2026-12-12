/**
 * Puerta de acceso de SolarSim (pura), igual en Electron y en web. Una instalación nueva entra con una cuenta de Electsun
 * (`loginUser`: misma organización, roles ADMIN/EDITOR/LECTOR) y descarga lo necesario antes de abrir la app (arranque
 * por pasos, `accessBootstrap.ts`); después la app funciona sin conexión donde se pueda. Ver docs/WEB_RUNTIME.md.
 */
import type { SyncSettings } from '../../types';
import type { WriterLockStatus } from '../../platform/webStorageGuard';
import type { AccessBlock } from '../../store/types';
import { featureScope } from '../../../shared/applicationFeatures';
import { qaFixturesAllowedInBuild } from '../../platform/runtime';
import { isBootstrapDoneFor, type AccessBootstrap } from './accessBootstrap';
import { restrictionText } from './cloudAccess';

export interface AccessGateContext {
  /** Página de QA aislada (`scripts/qa/fixtures/`), que monta la app a su manera. */
  qaFixture: boolean;
}

/** Espacio activo (servidor|organización, o `local` sin usuario); el mismo cálculo que `workspaceScope`. */
export function activeAccessScope(sync: Pick<SyncSettings, 'currentUser' | 'serverUrl'>): string {
  return sync.currentUser ? featureScope(sync.serverUrl, sync.currentUser.organizationId) : 'local';
}

/**
 * «Instalación nueva»: sin usuario recordado o con el arranque sin completar PARA ESTE ESPACIO (un marcador de otra
 * organización o servidor no vale). Una sesión expirada (usuario sin token) con el arranque completo no vuelve a la
 * puerta: la app abre sin conexión y la atiende ReauthDialog. Nunca en las páginas de QA.
 */
export function shouldShowAccessGate(sync: Pick<SyncSettings, 'currentUser' | 'serverUrl'> & Partial<Pick<SyncSettings, 'authToken'>>, bootstrap: Pick<AccessBootstrap, 'status' | 'scope'> | null | undefined, context: AccessGateContext): boolean {
  if (context.qaFixture) return false;
  return passwordChangePending(sync) || !sync.currentUser || !isBootstrapDoneFor(bootstrap, activeAccessScope(sync));
}

/** Sesión válida con contraseña temporal: la API responde 403 `password_change_required` a todo salvo el cambio. */
export function passwordChangePending(sync: Partial<Pick<SyncSettings, 'currentUser' | 'authToken'>>): boolean {
  return !!sync.authToken && sync.currentUser?.mustChangePassword === true;
}

/**
 * El servidor respondió por la SESIÓN (contraseña temporal pendiente, o una credencial que ya no vale) y no por lo que se
 * subía: una cola nunca lo anota como rechazo definitivo de un cambio. Vale también si llega con la contraseña ya cambiada.
 */
export const refusedBySession = (result: { status: number; code?: string }): boolean => result.status === 401 || result.code === 'password_change_required';

export type AccessGateStage = 'sign_in' | 'blocked' | 'password_change' | 'bootstrap';

/**
 * Qué muestra la puerta: la cuenta suspendida de este equipo, el formulario (sin sesión utilizable), el cambio de la
 * contraseña temporal (antes de descargar nada) o la lista de pasos de la primera configuración.
 */
export function accessGateStage(sync: Pick<SyncSettings, 'currentUser' | 'authToken'>, block: AccessBlock | null = null): AccessGateStage {
  if (passwordChangePending(sync)) return 'password_change';
  if (sync.currentUser && sync.authToken) return 'bootstrap';
  return !sync.currentUser && block ? 'blocked' : 'sign_in';
}

/**
 * La puerta tiene parada la app entera: contraseña temporal sin cambiar (con App montada detrás del modal, para no perder
 * borradores) o cuenta suspendida. Nadie actúa en nombre de la persona hasta que se resuelva: lo comprueban el puente MCP,
 * las herramientas de agentes, el asistente y el acceso a la IA; la red la retiene el transporte (`credentialOnHold`).
 * `null` si la app se puede usar (también sin sesión o con ella caducada: eso no bloquea lo local).
 */
export function accessHold(state: { syncSettings: Pick<SyncSettings, 'currentUser' | 'authToken'>; accessBlock: AccessBlock | null }): { code: 'password_change_required' | 'account_blocked'; message: string } | null {
  const stage = accessGateStage(state.syncSettings, state.accessBlock);
  if (stage === 'password_change') return { code: 'password_change_required', message: restrictionText('password_change_required').message };
  if (stage === 'blocked') return { code: 'account_blocked', message: 'Esta cuenta ya no tiene acceso a SolarSim en este equipo. Sus datos se conservan.' };
  return null;
}

/**
 * Las páginas de QA aisladas se sirven bajo `/scripts/qa/fixtures/` o declaran `window.__SOLARSIM_QA_FIXTURE__`. Solo
 * existen en el servidor de desarrollo de Vite (o en una compilación `--mode qa`): en `build:web` de producción esa ruta
 * recibe el SPA por el fallback del servidor y en Electron empaquetado no hay fixtures, así que ahí nunca cuenta.
 */
export function isQaFixtureContext(
  target: { location?: { pathname?: string }; __SOLARSIM_QA_FIXTURE__?: unknown } | undefined = typeof window === 'undefined' ? undefined : window,
  allowed: boolean = qaFixturesAllowedInBuild(),
): boolean {
  if (!target || !allowed) return false;
  return target.__SOLARSIM_QA_FIXTURE__ === true || !!target.location?.pathname?.startsWith('/scripts/qa/fixtures/');
}

/** Una pestaña web sin el cerrojo de escritura no descarga ni guarda nada (pisaría a la que lo tiene). */
export const canRunBootstrapInTab = (status: WriterLockStatus) => status === 'owner' || status === 'unsupported';

/** Sin registro público en el cliente: las cuentas las crea un administrador (Solo Electsun). */
export const NO_ACCOUNT_TEXT = '¿No tienes cuenta u olvidaste la contraseña? Pídesela a un administrador de Electsun.';

declare global {
  interface Window {
    /** Lo declaran las páginas de QA aisladas que montan la app sin la puerta. */
    __SOLARSIM_QA_FIXTURE__?: boolean;
  }
}
