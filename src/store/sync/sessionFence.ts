import type { SyncSettings } from '../../types';

export interface SessionHost {
  /** Cambia con cada sesión (entrar, salir, otra organización), también con la misma cuenta; renovar el token no la cambia. */
  sessionGeneration: number;
  syncSettings: Pick<SyncSettings, 'serverUrl' | 'authToken' | 'currentUser'>;
}

/** Cierto mientras la app siga en la sesión de ahora (entrada, servidor, cuenta y organización) y con token. Se mira tras cada espera. */
export function sessionFence(get: () => SessionHost): () => boolean {
  const { sessionGeneration: generation, syncSettings: { serverUrl, currentUser } } = get();
  return () => {
    const { sessionGeneration, syncSettings: live } = get();
    return sessionGeneration === generation && !!live.authToken && live.serverUrl === serverUrl
      && live.currentUser?.id === currentUser?.id && live.currentUser?.organizationId === currentUser?.organizationId;
  };
}
