/**
 * Avisos de la sesión que detecta el transporte (`syncService.ts`) y atiende el store (`syncAuthSlice.ts`): token renovado,
 * sesión rechazada por la API (con su `code`) y contraseña temporal pendiente. Cada aviso lleva el servidor y el token de
 * la solicitud: quien escucha descarta los de una sesión que ya no es la suya.
 */
export interface SessionOrigin { serverUrl: string; token: string }

/** Oyentes de un aviso; el fallo de uno se registra y no impide los demás. */
function channel<Args extends unknown[]>(subject: string) {
  let listeners: ((...args: Args) => void)[] = [];
  return {
    register(listener: (...args: Args) => void): () => void {
      listeners.push(listener);
      return () => { listeners = listeners.filter((other) => other !== listener); };
    },
    notify(...args: Args): void {
      listeners.forEach((listener) => {
        try { listener(...args); } catch (err) { console.error(`Error en listener de ${subject}:`, err); }
      });
    },
  };
}

const tokenRenewed = channel<[newToken: string, origin?: SessionOrigin]>('renovación de token');
export const registerTokenRenewedListener = tokenRenewed.register;
export const notifyTokenRenewed = tokenRenewed.notify;

/** `code`: por qué lo rechazó la API (`session_expired`, `credentials_changed`, `account_disabled`…), si lo dijo. */
const sessionInvalidated = channel<[origin: SessionOrigin & { code?: string }]>('invalidación de sesión');
export const registerSessionInvalidatedListener = sessionInvalidated.register;
export const notifySessionInvalidated = sessionInvalidated.notify;

/** 403 `password_change_required` en una ruta de datos: la cuenta tiene una contraseña temporal pendiente. */
const passwordChangeRequired = channel<[origin: SessionOrigin]>('cambio de contraseña');
export const registerPasswordChangeRequiredListener = passwordChangeRequired.register;
export const notifyPasswordChangeRequired = passwordChangeRequired.notify;

/**
 * Credencial retenida: la sesión vigente tiene una contraseña temporal pendiente. El transporte responde por la API (el
 * mismo 403) sin enviar nada, salvo las rutas `/api/auth/*` que la puerta necesita. La regla la pone el store.
 */
type CredentialHold = (token: string) => boolean;
let credentialHold: CredentialHold = () => false;
export function registerCredentialHold(hold: CredentialHold): void { credentialHold = hold; }
export const credentialOnHold = (token: string): boolean => credentialHold(token);
