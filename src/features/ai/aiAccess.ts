/**
 * Cómo llega la app al modelo (ADR 0014). Única regla, pura: la usan todas las llamadas y todos los «¿hay IA configurada?».
 *
 * 1. Con sesión y clave de la organización: el proxy de la API (la clave nunca sale del servidor).
 * 2. Si no (sin sesión, sesión expirada, organización sin clave o API anterior): la clave guardada en este dispositivo.
 * 3. Si tampoco: `none`, con el motivo y lo que lo resuelve.
 */
import { isAdminRole } from '../../../shared/permissions';
import type { OrganizationAiKeyStatus } from '../../../shared/organizationAi';
import type { SyncSettings } from '../../types';
import { restrictionText, sessionStatus } from '../session/cloudAccess';

/** Estado de la clave de la organización en esta sesión. Nunca se guarda en el dispositivo ni contiene la clave. */
export interface OrganizationAiKeyState {
  /** Cuenta a la que pertenece (`aiKeyScope`); con otra, no cuenta. */
  scope: string;
  /** `unsupported`: API anterior a la 014 (404). `error`: no se pudo consultar. */
  state: 'loading' | 'ready' | 'unsupported' | 'error';
  status?: OrganizationAiKeyStatus;
}

export interface AiAccessInput {
  syncSettings: Pick<SyncSettings, 'serverUrl' | 'authToken' | 'currentUser'>;
  geminiApiKey: string;
  organizationAiKey: OrganizationAiKeyState | null;
}

export type AiUnavailableReason = 'missing' | 'checking' | 'reauth_required' | 'unavailable';
export type AiAccess =
  | { kind: 'organization'; scope: string; admin: boolean }
  | { kind: 'local'; apiKey: string }
  | { kind: 'none'; reason: AiUnavailableReason; message: string };

/** Servidor, organización y cuenta: cambia cualquiera y el estado anterior deja de valer. */
export function aiKeyScope(sync: AiAccessInput['syncSettings']): string | null {
  const user = sync.currentUser;
  return user ? `${sync.serverUrl.trim().replace(/\/+$/, '')}|${user.organizationId}|${user.id}` : null;
}

/** Estado de la clave de la organización de la cuenta actual (`null` si es de otra o no se ha consultado). */
export function currentOrganizationAiKey(input: AiAccessInput): OrganizationAiKeyState | null {
  const scope = aiKeyScope(input.syncSettings);
  return scope && input.organizationAiKey?.scope === scope ? input.organizationAiKey : null;
}

export const AI_MISSING_MESSAGE = 'Configura una API Key de Google Gemini en Ajustes → IA.';

export function resolveAiAccess(input: AiAccessInput): AiAccess {
  const session = sessionStatus(input.syncSettings);
  const organization = currentOrganizationAiKey(input);
  if (session === 'active' && organization?.status?.configured)
    return { kind: 'organization', scope: organization.scope, admin: isAdminRole(input.syncSettings.currentUser?.role) };
  const apiKey = input.geminiApiKey?.trim();
  if (apiKey) return { kind: 'local', apiKey };
  if (session === 'reauth_required') return { kind: 'none', reason: 'reauth_required', message: restrictionText('reauth_required', 'usar la IA').message };
  if (session === 'active' && (!organization || organization.state === 'loading')) return { kind: 'none', reason: 'checking', message: 'Comprobando la IA de tu organización…' };
  if (session === 'active' && organization?.state === 'error') return { kind: 'none', reason: 'unavailable', message: 'No se pudo comprobar la IA de tu organización. Revisa la conexión y vuelve a intentarlo.' };
  return { kind: 'none', reason: 'missing', message: AI_MISSING_MESSAGE };
}

/**
 * ¿Hay que volver a preguntar a la API antes de una llamada? Sin respuesta aún, siempre (la clave de la organización
 * manda sobre la local); con ella, solo si no queda ningún camino: un administrador pudo configurarla hace un momento.
 */
export function shouldCheckOrganizationAiKey(input: AiAccessInput): boolean {
  if (sessionStatus(input.syncSettings) !== 'active') return false;
  const organization = currentOrganizationAiKey(input);
  return !organization || organization.state === 'loading' || resolveAiAccess(input).kind === 'none';
}

/** ¿La interfaz puede pedir algo al modelo? Mientras se comprueba, sí: la llamada espera la respuesta. */
export const aiReady = (access: AiAccess): boolean => access.kind !== 'none' || access.reason === 'checking';

/** No hay camino al modelo: el mensaje dice por qué. */
export class AiUnavailableError extends Error {
  readonly reason: AiUnavailableReason;
  constructor(access: Extract<AiAccess, { kind: 'none' }>) {
    super(access.message);
    this.name = 'AiUnavailableError';
    this.reason = access.reason;
  }
}
