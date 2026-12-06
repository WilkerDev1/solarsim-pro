import type { SettingsTab } from '../../store/types';
import type { SettingsSectionId } from './settingsNavigation';

/**
 * Ajustes en el móvil, en dos niveles: el índice de secciones (`index`) y una sección (`section`). Puro, sin React.
 * El cajón abre el índice (`home`); los enlaces directos (Reauth, «Configurar IA», catálogo…) entran ya en la sección.
 */
export type SettingsMobileLevel = 'index' | 'section';

export const initialSettingsMobileLevel = (tab: SettingsTab): SettingsMobileLevel => (tab === 'home' ? 'index' : 'section');

/** Escape en Ajustes: en el escritorio, y en el índice del móvil, cierra; dentro de una sección del móvil vuelve al índice. */
export function settingsEscapeAction({ mobile, level }: { mobile: boolean; level: SettingsMobileLevel }): 'back' | 'close' {
  return mobile && level === 'section' ? 'back' : 'close';
}

/** Clave de la posición de desplazamiento de cada nivel: el índice y cada sección guardan la suya. */
export const settingsScrollKey = (level: SettingsMobileLevel, section: SettingsSectionId): string => (level === 'index' ? 'index' : section);

export interface SettingsIndexStatusInput {
  sessionStatus: 'active' | 'reauth_required' | 'signed_out';
  hasAiKey: boolean;
}

/** Estado breve de una fila del índice, solo cuando aporta (sesión expirada, sin clave de IA). */
export function settingsIndexStatus(input: SettingsIndexStatusInput): Partial<Record<SettingsSectionId, { text: string; tone: 'warn' | 'muted' }>> {
  const status: Partial<Record<SettingsSectionId, { text: string; tone: 'warn' | 'muted' }>> = {};
  if (input.sessionStatus === 'reauth_required') status.cuenta = { text: 'Sesión expirada', tone: 'warn' };
  if (!input.hasAiKey) status.integraciones = { text: 'Sin clave', tone: 'muted' };
  return status;
}
