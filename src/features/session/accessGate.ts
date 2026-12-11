/**
 * Puerta de acceso de SolarSim (pura), igual en Electron y en web. Una instalación nueva entra con una cuenta de Electsun
 * (`loginUser`: misma organización, roles ADMIN/EDITOR/LECTOR) y descarga lo necesario antes de abrir la app (arranque
 * por pasos, `accessBootstrap.ts`); después la app funciona sin conexión donde se pueda. Ver docs/WEB_RUNTIME.md.
 */
import type { SyncSettings } from '../../types';
import type { WriterLockStatus } from '../../platform/webStorageGuard';
import { featureScope } from '../../../shared/applicationFeatures';
import { qaFixturesAllowedInBuild } from '../../platform/runtime';
import { isBootstrapDoneFor, type AccessBootstrap } from './accessBootstrap';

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
export function shouldShowAccessGate(sync: Pick<SyncSettings, 'currentUser' | 'serverUrl'>, bootstrap: Pick<AccessBootstrap, 'status' | 'scope'> | null | undefined, context: AccessGateContext): boolean {
  if (context.qaFixture) return false;
  return !sync.currentUser || !isBootstrapDoneFor(bootstrap, activeAccessScope(sync));
}

/** Qué muestra la puerta: el formulario (sin sesión utilizable) o la lista de pasos de la primera configuración. */
export function accessGateStage(sync: Pick<SyncSettings, 'currentUser' | 'authToken'>): 'sign_in' | 'bootstrap' {
  return sync.currentUser && sync.authToken ? 'bootstrap' : 'sign_in';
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
