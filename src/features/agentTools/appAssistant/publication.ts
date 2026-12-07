/**
 * Publicación del enlace del visor desde el asistente (`publish_proposal_link`). El plan confirmado es síncrono (como toda
 * confirmación), y publicar es una llamada de red: este ejecutor la lanza y guarda su estado REAL en memoria por
 * `owner + propuesta` (`publishing` → `published` con la URL que devolvió el visor, o `failed` con su error). La tarjeta y
 * `get_proposal_deliverables` leen de aquí y del historial de enlaces: nunca hay una URL que no haya devuelto el servicio.
 * Nada se persiste; cambiar de espacio o de sesión descarta el resultado.
 */
import type { FinancialSummaryResult, ProjectSimulation } from '../../../types';
import { energyCalculationMode } from '../../../../shared/applicationFeatures';
import { effectiveFeatureSettings } from '../../application/featurePolicy';
import { calculateProjectFinancialSummary } from '../../../engine/financeEngine';
import { ShareProposalService, subscribeSharedLinkRevoked, type ShareResult } from '../../../services/shareProposalService';
import { networkErrorMessage } from '../../session/cloudAccess';
import { assistantOwner } from '../../assistant/tools';
import { store } from '../nativeTools';

export type PublicationValidityDays = 7 | 15 | 30;
export const PUBLICATION_VALIDITY_DAYS: readonly PublicationValidityDays[] = [7, 15, 30];
export const DEFAULT_PUBLICATION_VALIDITY_DAYS: PublicationValidityDays = 15;

export interface PublicationState {
  proposalId: string;
  status: 'publishing' | 'published' | 'failed';
  validityDays: PublicationValidityDays;
  startedAt: string;
  /** Solo con `published`: la URL que devolvió el visor. */
  shareUrl?: string;
  expiresAt?: string;
  /** Solo con `failed`. */
  error?: string;
}

export type PublicationExecutor = (project: ProjectSimulation, summary: FinancialSummaryResult, validityDays: number) => Promise<ShareResult>;

const defaultExecutor: PublicationExecutor = (project, summary, validityDays) => ShareProposalService.shareProposal(project, summary, validityDays);
let executor: PublicationExecutor = defaultExecutor;
/** Sustituye la llamada al visor (pruebas: transporte sintético); sin argumento, la real. */
export function setPublicationExecutor(next?: PublicationExecutor): void {
  executor = next ?? defaultExecutor;
}

const entries = new Map<string, { state: PublicationState; done: Promise<void> }>();
const listeners = new Set<() => void>();
const keyOf = (owner: string, proposalId: string) => `${owner}\u0000${proposalId}`;
const MAX_ENTRIES = 30;
let version = 0;
const emit = () => { version++; listeners.forEach((listener) => listener()); };

export function subscribePublications(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
/** Cambia con cada actualización (para `useSyncExternalStore`). */
export const publicationsVersion = (): number => version;

export function publicationFor(owner: string, proposalId: string): PublicationState | undefined {
  return entries.get(keyOf(owner, proposalId))?.state;
}

/** Espera (acotado) a que termine una publicación en curso; devuelve su estado, o nada si no hay ninguna. */
export async function awaitPublication(owner: string, proposalId: string, timeoutMs: number): Promise<PublicationState | undefined> {
  const entry = entries.get(keyOf(owner, proposalId));
  if (!entry) return undefined;
  if (entry.state.status === 'publishing') await Promise.race([entry.done, new Promise((resolve) => setTimeout(resolve, timeoutMs))]);
  return publicationFor(owner, proposalId);
}

/** Lanza la publicación (tras la confirmación humana) y devuelve su estado inicial. Una en curso no se duplica; con otra vigencia, se rechaza. */
export function startPublication(owner: string, proposalId: string, validityDays: PublicationValidityDays): PublicationState {
  const key = keyOf(owner, proposalId);
  const running = entries.get(key);
  if (running?.state.status === 'publishing') {
    if (running.state.validityDays === validityDays) return running.state;
    throw new Error(`Ya hay una publicación en curso con vigencia de ${running.state.validityDays} días: espera unos segundos.`);
  }
  const project = store().projects.find((p) => p.id === proposalId);
  if (!project) throw new Error('Propuesta no disponible en este espacio.');
  const initial: PublicationState = { proposalId, status: 'publishing', validityDays, startedAt: new Date().toISOString() };
  const settle = (patch: Partial<PublicationState>) => {
    const current = entries.get(key);
    // Otra publicación posterior, o un cambio de espacio/sesión: este resultado ya no es de nadie.
    if (!current || current.state.startedAt !== initial.startedAt) return;
    entries.set(key, { ...current, state: { ...initial, ...patch } });
    emit();
  };
  // Guardar la entrada antes del trabajo asíncrono (await Promise.resolve()) para que un fallo síncrono en el cálculo
  // encuentre el registro y nunca deje la propuesta atascada en `publishing`.
  const done = (async () => {
    await Promise.resolve();
    try {
      const summary = calculateProjectFinancialSummary(project, energyCalculationMode(effectiveFeatureSettings(store())));
      const result = await executor(structuredClone(project), summary, validityDays);
      if (assistantOwner() !== owner) return settle({ status: 'failed', error: 'El espacio o la sesión cambió durante la publicación.' });
      if (result.success && result.shareUrl) settle({ status: 'published', shareUrl: result.shareUrl, ...(result.expiresAt ? { expiresAt: result.expiresAt } : {}) });
      else settle({ status: 'failed', error: result.error || 'El visor no devolvió un enlace.' });
    } catch (error) {
      settle({ status: 'failed', error: networkErrorMessage(error, 'No se pudo publicar el enlace.') });
    }
  })();
  entries.delete(key);
  entries.set(key, { state: initial, done });
  while (entries.size > MAX_ENTRIES) entries.delete(entries.keys().next().value!);
  emit();
  return initial;
}

/** Elimina de la caché en memoria del asistente cualquier publicación cuyo enlace haya sido revocado. */
export function clearPublicationByShareId(shareId: string): void {
  const suffix = `/p/${shareId}`;
  let removed = false;
  for (const [key, entry] of entries.entries()) {
    if (entry.state.shareUrl && entry.state.shareUrl.endsWith(suffix)) {
      entries.delete(key);
      removed = true;
    }
  }
  if (removed) emit();
}
subscribeSharedLinkRevoked(clearPublicationByShareId);

/** Sin publicaciones recordadas y con el ejecutor real (pruebas). */
export function resetPublications(): void {
  entries.clear();
  executor = defaultExecutor;
  emit();
}
