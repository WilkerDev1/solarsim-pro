/**
 * Puerta de acceso de SolarSim (pura), igual en Electron y en web. Una instalación nueva entra con una cuenta de Electsun
 * (`loginUser`: misma organización, roles ADMIN/EDITOR/LECTOR) y descarga lo necesario antes de abrir la app (arranque
 * por pasos, `accessBootstrap.ts`); después la app funciona sin conexión donde se pueda. Ver docs/WEB_RUNTIME.md.
 */
import type { SyncSettings } from '../../types';
import type { AccessBootstrap } from './accessBootstrap';

export interface AccessGateContext {
  /** Página de QA aislada (`scripts/qa/fixtures/`), que monta la app a su manera. */
  qaFixture: boolean;
}

/**
 * «Instalación nueva»: sin usuario recordado o con el arranque sin completar. Una sesión expirada (usuario sin token) con
 * el arranque completo no vuelve a la puerta: la app abre sin conexión y la atiende ReauthDialog. Nunca en las páginas de
 * QA.
 */
export function shouldShowAccessGate(sync: Pick<SyncSettings, 'currentUser'>, bootstrap: Pick<AccessBootstrap, 'status'> | null | undefined, context: AccessGateContext): boolean {
  if (context.qaFixture) return false;
  return !sync.currentUser || bootstrap?.status !== 'done';
}

/** Qué muestra la puerta: el formulario (sin sesión utilizable) o la lista de pasos de la primera configuración. */
export function accessGateStage(sync: Pick<SyncSettings, 'currentUser' | 'authToken'>): 'sign_in' | 'bootstrap' {
  return sync.currentUser && sync.authToken ? 'bootstrap' : 'sign_in';
}

/** Las páginas de QA aisladas se sirven bajo `/scripts/qa/fixtures/` o declaran `window.__SOLARSIM_QA_FIXTURE__`. */
export function isQaFixtureContext(target: { location?: { pathname?: string }; __SOLARSIM_QA_FIXTURE__?: unknown } | undefined = typeof window === 'undefined' ? undefined : window): boolean {
  if (!target) return false;
  return target.__SOLARSIM_QA_FIXTURE__ === true || !!target.location?.pathname?.startsWith('/scripts/qa/fixtures/');
}

/** Sin registro público en el cliente: las cuentas las crea un administrador (Solo Electsun). */
export const NO_ACCOUNT_TEXT = '¿No tienes cuenta u olvidaste la contraseña? Pídesela a un administrador de Electsun.';

declare global {
  interface Window {
    /** Lo declaran las páginas de QA aisladas que montan la app sin la puerta. */
    __SOLARSIM_QA_FIXTURE__?: boolean;
  }
}
