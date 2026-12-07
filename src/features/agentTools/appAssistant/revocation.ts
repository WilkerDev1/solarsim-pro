/**
 * Revocación de un enlace del visor desde el asistente (`revoke_proposal_link`). Como la publicación (`publication.ts`): el plan
 * confirmado es síncrono y revocar es una llamada de red, así que se lanza aquí y su estado REAL queda en memoria por
 * `owner + propuesta`. La llamada, los permisos y el historial son los de `ShareProposalService.revokeSharedLink`, el mismo camino
 * que el botón de «Enlaces compartidos»: un enlace solo se da por revocado cuando el visor lo confirma.
 */
import { ShareProposalService, type SharedProposalRecord } from '../../../services/shareProposalService';
import { networkErrorMessage } from '../../session/cloudAccess';
import { assistantOwner } from '../../assistant/tools';
import { publicationFor } from './publication';

export interface LiveLink { linkId: string; shareUrl: string; createdAt?: string; expiresAt?: string }
export interface RevocationState extends LiveLink { status: 'revoking' | 'revoked' | 'failed'; error?: string }
export type RevocationExecutor = (linkId: string) => Promise<{ success: boolean; error?: string; revoked?: boolean }>;

const defaultExecutor: RevocationExecutor = (linkId) => ShareProposalService.revokeSharedLink(linkId);
let executor: RevocationExecutor = defaultExecutor;
/** Sustituye la llamada al visor (evaluación sin red); sin argumento, la real. */
export function setRevocationExecutor(next?: RevocationExecutor): void { executor = next ?? defaultExecutor; }

const entries = new Map<string, { state: RevocationState; done: Promise<void> }>();
const keyOf = (owner: string, proposalId: string) => `${owner}\u0000${proposalId}`;
const MAX_ENTRIES = 30;

const isLive = (expiresAt: string | undefined) => !expiresAt || Date.parse(expiresAt) > Date.now();
const fromRecord = (r: SharedProposalRecord): LiveLink => ({ linkId: r.id, shareUrl: r.shareUrl, createdAt: r.createdAt, expiresAt: r.expiresAt });

/** Enlaces vigentes de la propuesta: los del historial de la organización y el recién publicado que aún no esté en él. */
export function liveLinks(owner: string, proposalId: string): LiveLink[] {
  const links = ShareProposalService.getSharedHistory()
    .filter((r) => r.projectId === proposalId && !ShareProposalService.isRecordRevoked(r) && isLive(r.expiresAt))
    .map(fromRecord);
  const published = publicationFor(owner, proposalId);
  if (published?.status === 'published' && published.shareUrl && isLive(published.expiresAt) && !ShareProposalService.isShareUrlRevoked(published.shareUrl) && !links.some((l) => l.shareUrl === published.shareUrl))
    links.push({ linkId: published.shareUrl.split('/').pop()!, shareUrl: published.shareUrl, createdAt: published.startedAt, expiresAt: published.expiresAt });
  return links;
}

export const revocationFor = (owner: string, proposalId: string): RevocationState | undefined => entries.get(keyOf(owner, proposalId))?.state;

/** Espera (acotado) a que termine una revocación en curso; devuelve su estado, o nada si no hay ninguna. */
export async function awaitRevocation(owner: string, proposalId: string, timeoutMs: number): Promise<RevocationState | undefined> {
  const entry = entries.get(keyOf(owner, proposalId));
  if (entry?.state.status === 'revoking') await Promise.race([entry.done, new Promise((resolve) => setTimeout(resolve, timeoutMs))]);
  return revocationFor(owner, proposalId);
}

/** Lanza la revocación (tras la confirmación humana). Se resuelve con el motivo si el visor no la confirma. */
export function startRevocation(owner: string, proposalId: string, link: LiveLink): Promise<string | undefined> {
  const key = keyOf(owner, proposalId);
  const outcome = (entry: { state: RevocationState; done: Promise<void> }) => entry.done.then(() => (entry.state.status === 'failed' ? entry.state.error : undefined));
  const running = entries.get(key);
  if (running?.state.status === 'revoking') {
    if (running.state.linkId === link.linkId) return outcome(running);
    throw new Error('Otra revocación de esta propuesta está en curso: espera unos segundos.');
  }
  const state: RevocationState = { ...link, status: 'revoking' };
  const done = (async () => {
    try {
      const result = await executor(link.linkId);
      // Lo que cuenta es lo que hizo el visor, también si entretanto cambió la sesión (el estado es de `owner`, nadie más lo lee).
      if (result.success || result.revoked) state.status = 'revoked';
      else if (assistantOwner() !== owner) Object.assign(state, { status: 'failed', error: 'El espacio o la sesión cambió durante la revocación.' });
      else Object.assign(state, { status: 'failed', error: result.error || 'El visor no confirmó la revocación.' });
    } catch (error) {
      Object.assign(state, { status: 'failed', error: networkErrorMessage(error, 'No se pudo revocar el enlace.') });
    }
  })();
  entries.delete(key);
  const entry = { state, done };
  entries.set(key, entry);
  while (entries.size > MAX_ENTRIES) entries.delete(entries.keys().next().value!);
  return outcome(entry);
}

export function resetRevocations(): void { entries.clear(); executor = defaultExecutor; }
