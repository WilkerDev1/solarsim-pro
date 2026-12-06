import { createContext, useContext } from 'react';
import type { SettingsSectionId } from './settingsNavigation';

/** Navegar a otra sección de Ajustes desde dentro de una sección (p. ej. «Ver historial web» → Propuestas web). */
export const SettingsNavigationContext = createContext<(id: SettingsSectionId) => void>(() => undefined);
export const useOpenSettingsSection = () => useContext(SettingsNavigationContext);
