/**
 * Puerta de acceso de SolarSim Web (puro). En web se entra con una cuenta existente de SolarSim (`loginUser`: misma
 * organización, roles ADMIN/EDITOR/LECTOR, política y proyectos sincronizados); el escritorio nunca la muestra.
 * Ver docs/WEB_RUNTIME.md.
 */
import type { SyncSettings } from '../../types';

export interface WebAccessGateContext {
  /** `isWebRuntime()` de src/platform/runtime.ts. */
  web: boolean;
  /** Página de QA aislada (`scripts/qa/fixtures/`), que monta la app a su manera. */
  qaFixture: boolean;
}

/**
 * Solo en web y sin usuario. Una sesión expirada (usuario sin token) no vuelve a la puerta: la atiende ReauthDialog,
 * como en el escritorio. Nunca en Electron ni en las páginas de QA.
 */
export function shouldShowWebAccessGate(sync: Pick<SyncSettings, 'currentUser'>, context: WebAccessGateContext): boolean {
  return context.web && !context.qaFixture && !sync.currentUser;
}

/** Las páginas de QA aisladas se sirven bajo `/scripts/qa/fixtures/` o declaran `window.__SOLARSIM_QA_FIXTURE__`. */
export function isQaFixtureContext(target: { location?: { pathname?: string }; __SOLARSIM_QA_FIXTURE__?: unknown } | undefined = typeof window === 'undefined' ? undefined : window): boolean {
  if (!target) return false;
  return target.__SOLARSIM_QA_FIXTURE__ === true || !!target.location?.pathname?.startsWith('/scripts/qa/fixtures/');
}

/** Texto del registro público (AGENTS.md: el registro crea siempre una organización nueva). */
export const WEB_REGISTER_NOTICE = 'Crea una organización nueva independiente; para unirte a una existente pide acceso a su administrador.';

declare global {
  interface Window {
    /** Lo declaran las páginas de QA aisladas que montan la app sin la puerta web. */
    __SOLARSIM_QA_FIXTURE__?: boolean;
  }
}
