/**
 * Gancho SOLO de desarrollo: `window.solarsimSessionQA`, para ver la sesión expirada a mano sin servidor real. Se instala
 * únicamente en el servidor de Vite (`import.meta.env.MODE === 'development'`, `main.tsx`); en producción ni se importa,
 * aunque se compile con `NODE_ENV=development`. Todo va a un servidor ficticio
 * (`https://qa-sesion.solarsim.invalid`) con un transporte sintético: nunca sale a la red ni toca producción.
 *
 *   solarsimSessionQA.expire()      // inicia una sesión ficticia y la invalida como lo haría un 401 definitivo
 *   solarsimSessionQA.signOut()     // modo local
 *   // En el diálogo, la contraseña «qa» reanuda la sesión; cualquier otra la rechaza.
 */
import { useSimulationStore } from '../../store/useSimulationStore';
import { notifySessionInvalidated } from '../../services/syncService';
import type { UserProfile } from '../../types';
import { featureScope } from '../../../shared/applicationFeatures';
import { CRITICAL_BOOTSTRAP_STEPS } from './accessBootstrap';

const QA_SERVER = 'https://qa-sesion.solarsim.invalid';
const QA_USER = { id: 'qa-user', name: 'Usuario QA', email: 'qa@solarsim.invalid', role: 'ADMIN', organizationId: 'qa-org', organizationName: 'Organización QA' } as UserProfile;

export interface SessionQaApi {
  expire: () => void;
  signOut: () => void;
}

let fetchInstalled = false;
function installSyntheticTransport() {
  if (fetchInstalled) return;
  fetchInstalled = true;
  const real = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (!url.startsWith(QA_SERVER)) return real(input, init);
    if (url.includes('/api/auth/login')) {
      const body = JSON.parse(String(init?.body ?? '{}')) as { password?: string };
      return body.password === 'qa'
        ? Response.json({ success: true, token: `qa-token-${Date.now()}`, user: QA_USER })
        : Response.json({ success: false, error: 'Correo o contraseña incorrectos.' }, { status: 401 });
    }
    if (url.includes('/api/sync/pull')) return Response.json({ success: true, projects: [], deletedIds: [], serverTimestamp: new Date().toISOString() });
    if (url.includes('/api/organization/features')) return Response.json({ settings: {}, version: 1 });
    return Response.json({ success: true, items: [], clients: [], folders: [], quotations: [], deletedIds: [] });
  };
}

export function installSessionDevHook(): void {
  if (typeof window === 'undefined') return;
  installSyntheticTransport();
  const api: SessionQaApi = {
    expire: () => {
      const store = useSimulationStore.getState();
      const token = `qa-token-expira-${Date.now()}`;
      store.setSyncSettings({ serverUrl: QA_SERVER, authToken: token, currentUser: QA_USER, autoSyncEnabled: false });
      // Sesión ya configurada (no instalación nueva): la puerta de acceso no aparece y se ve ReauthDialog.
      useSimulationStore.setState({ accessBootstrap: { scope: featureScope(QA_SERVER, QA_USER.organizationId), status: 'done', completedAt: new Date().toISOString(), completedSteps: [...CRITICAL_BOOTSTRAP_STEPS] } });
      notifySessionInvalidated({ serverUrl: QA_SERVER, token });
    },
    signOut: () => useSimulationStore.getState().logoutUser(),
  };
  (window as unknown as { solarsimSessionQA: SessionQaApi }).solarsimSessionQA = api;
}
