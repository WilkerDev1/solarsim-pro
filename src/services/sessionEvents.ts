/**
 * Avisos de la sesión que detecta el transporte (`syncService.ts`) y atiende el store (`syncAuthSlice.ts`): token renovado,
 * sesión rechazada por la API (con su `code`) y contraseña temporal pendiente. Cada aviso lleva el servidor y el token de
 * la solicitud: quien escucha descarta los de una sesión que ya no es la suya.
 */
export type TokenRenewedCallback = (newToken: string, origin?: { serverUrl: string; token: string }) => void;
let tokenRenewedListeners: TokenRenewedCallback[] = [];

export function registerTokenRenewedListener(cb: TokenRenewedCallback): () => void {
  tokenRenewedListeners.push(cb);
  return () => {
    tokenRenewedListeners = tokenRenewedListeners.filter((l) => l !== cb);
  };
}

export function notifyTokenRenewed(newToken: string, origin?: { serverUrl: string; token: string }) {
  tokenRenewedListeners.forEach((cb) => {
    try {
      cb(newToken, origin);
    } catch (err) {
      console.error('Error en listener de renovación de token:', err);
    }
  });
}

/** `code`: por qué lo rechazó la API (`session_expired`, `credentials_changed`, `account_disabled`…), si lo dijo. */
export type SessionInvalidatedCallback = (origin: { serverUrl: string; token: string; code?: string }) => void;
let sessionInvalidatedListeners: SessionInvalidatedCallback[] = [];

export function registerSessionInvalidatedListener(cb: SessionInvalidatedCallback): () => void {
  sessionInvalidatedListeners.push(cb);
  return () => {
    sessionInvalidatedListeners = sessionInvalidatedListeners.filter((l) => l !== cb);
  };
}

export function notifySessionInvalidated(origin: { serverUrl: string; token: string; code?: string }) {
  sessionInvalidatedListeners.forEach((cb) => {
    try {
      cb(origin);
    } catch (err) {
      console.error('Error en listener de invalidación de sesión:', err);
    }
  });
}

/**
 * Credencial retenida: la sesión vigente tiene una contraseña temporal pendiente. El transporte responde por la API (el
 * mismo 403) sin enviar nada, salvo las rutas `/api/auth/*` que la puerta necesita. La regla la pone el store.
 */
type CredentialHold = (token: string) => boolean;
let credentialHold: CredentialHold = () => false;
export function registerCredentialHold(hold: CredentialHold): void { credentialHold = hold; }
export const credentialOnHold = (token: string): boolean => credentialHold(token);

/** 403 `password_change_required` en una ruta de datos: la cuenta tiene una contraseña temporal pendiente. */
type PasswordChangeRequiredCallback = (origin: { serverUrl: string; token: string }) => void;
let passwordChangeListeners: PasswordChangeRequiredCallback[] = [];
export function registerPasswordChangeRequiredListener(cb: PasswordChangeRequiredCallback): () => void {
  passwordChangeListeners.push(cb);
  return () => { passwordChangeListeners = passwordChangeListeners.filter((l) => l !== cb); };
}

export function notifyPasswordChangeRequired(origin: { serverUrl: string; token: string }): void {
  passwordChangeListeners.forEach((cb) => {
    try { cb(origin); } catch (err) { console.error('Error en listener de cambio de contraseña:', err); }
  });
}
