/**
 * Cómo llega la app al modelo (ADR 0014). Única regla, pura: la usan todas las llamadas y todos los «¿hay IA configurada?».
 *
 * Siempre para un proveedor (el activo en Ajustes, salvo que quien llama pida otro); nunca se pasa al otro por su cuenta:
 * 1. Con sesión y clave de la organización para él: el proxy de la API (la clave nunca sale del servidor).
 * 2. Si no (sin sesión, sesión expirada, organización sin clave o API anterior): su clave guardada en este dispositivo.
 * 3. Si tampoco: `none`, con el motivo y lo que lo resuelve.
 */
import { isAdministrator } from '../../../shared/permissions';
import type { AiProvider, OrganizationAiKeyStatus } from '../../../shared/organizationAi';
import { LLM_PROVIDER_NAMES } from '../../services/llm/errors';
import type { SyncSettings } from '../../types';
import { restrictionText, sessionStatus } from '../session/cloudAccess';

/** Estado de las claves de la organización en esta sesión. Nunca se guarda en el dispositivo ni contiene una clave. */
export interface OrganizationAiKeysState {
  /** Cuenta a la que pertenece (`aiKeyScope`); con otra, no cuenta. */
  scope: string;
  /** `unsupported`: API sin claves por proveedor (404). `error`: no se pudo consultar. */
  state: 'loading' | 'ready' | 'unsupported' | 'error';
  statuses?: Record<AiProvider, OrganizationAiKeyStatus>;
}
/** Lo mismo, visto desde un proveedor. */
export interface OrganizationAiKeyState extends Pick<OrganizationAiKeysState, 'scope' | 'state'> { status?: OrganizationAiKeyStatus; }

export interface AiAccessInput {
  syncSettings: Pick<SyncSettings, 'serverUrl' | 'authToken' | 'currentUser'>;
  aiProvider: AiProvider;
  geminiApiKey: string;
  anthropicApiKey: string;
  organizationAiKeys: OrganizationAiKeysState | null;
}

export type AiUnavailableReason = 'missing' | 'checking' | 'reauth_required' | 'password_change_required' | 'unavailable';
export type AiAccess =
  | { provider: AiProvider; kind: 'organization'; scope: string; admin: boolean }
  | { provider: AiProvider; kind: 'local'; apiKey: string }
  | { provider: AiProvider; kind: 'none'; reason: AiUnavailableReason; message: string };

/** Servidor, organización y cuenta: cambia cualquiera y el estado anterior deja de valer. */
export function aiKeyScope(sync: AiAccessInput['syncSettings']): string | null {
  const user = sync.currentUser;
  return user ? `${sync.serverUrl.trim().replace(/\/+$/, '')}|${user.organizationId}|${user.id}` : null;
}

/** Estado de las claves de la organización de la cuenta actual (`null` si es de otra o no se ha consultado). */
export function currentOrganizationAiKeys(input: Pick<AiAccessInput, 'syncSettings' | 'organizationAiKeys'>): OrganizationAiKeysState | null {
  const scope = aiKeyScope(input.syncSettings);
  return scope && input.organizationAiKeys?.scope === scope ? input.organizationAiKeys : null;
}

/** El de un proveedor (por defecto, el activo). Devuelve un objeto nuevo: en un componente, con `useShallow`. */
export function currentOrganizationAiKey(input: AiAccessInput, provider: AiProvider = input.aiProvider): OrganizationAiKeyState | null {
  const keys = currentOrganizationAiKeys(input);
  return keys && { scope: keys.scope, state: keys.state, status: keys.statuses?.[provider] };
}

export const aiMissingMessage = (provider: AiProvider): string => `Configura una API Key de ${LLM_PROVIDER_NAMES[provider]} en Ajustes → IA.`;

export function resolveAiAccess(input: AiAccessInput, provider: AiProvider = input.aiProvider): AiAccess {
  const session = sessionStatus(input.syncSettings);
  const organization = currentOrganizationAiKey(input, provider);
  if (session === 'active' && organization?.status?.configured)
    return { provider, kind: 'organization', scope: organization.scope, admin: !!input.syncSettings.currentUser && isAdministrator(input.syncSettings.currentUser) };
  const apiKey = (provider === 'anthropic' ? input.anthropicApiKey : input.geminiApiKey)?.trim();
  if (apiKey) return { provider, kind: 'local', apiKey };
  if (session === 'reauth_required') return { provider, kind: 'none', reason: 'reauth_required', message: restrictionText('reauth_required', 'usar la IA').message };
  if (session === 'active' && (!organization || organization.state === 'loading')) return { provider, kind: 'none', reason: 'checking', message: 'Comprobando la IA de tu organización…' };
  if (session === 'active' && organization?.state === 'error') return { provider, kind: 'none', reason: 'unavailable', message: 'No se pudo comprobar la IA de tu organización. Revisa la conexión y vuelve a intentarlo.' };
  return { provider, kind: 'none', reason: 'missing', message: aiMissingMessage(provider) };
}

/**
 * ¿Hay que volver a preguntar a la API antes de una llamada? Sin respuesta aún, siempre (la clave de la organización
 * manda sobre la local); con ella, solo si no queda ningún camino: un administrador pudo configurarla hace un momento.
 */
export function shouldCheckOrganizationAiKey(input: AiAccessInput, provider: AiProvider = input.aiProvider): boolean {
  if (sessionStatus(input.syncSettings) !== 'active') return false;
  const organization = currentOrganizationAiKeys(input);
  return !organization || organization.state === 'loading' || resolveAiAccess(input, provider).kind === 'none';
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
