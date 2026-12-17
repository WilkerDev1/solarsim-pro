import { networkErrorMessage } from '../../features/session/cloudAccess';
import { passwordChangePending, refusedBySession } from '../../features/session/accessGate';
import type { CollectionSyncOptions } from '../../services/syncService';
import type { ApiTransport } from '../../services/apiClient';
import { SKIPPED_SYNC, syncStepVisible, syncStepWritable, type ModuleSyncStep } from './moduleSync';
import type { UserProfile } from '../../types';
import type { SimulationStore } from '../types';
import { workspaceScope } from './organizationWorkspace';
import { contentEqual } from './projectDifferences';
import { reuseArray, reuseIfEqual, reuseRecord, without } from './structuralSharing';

/**
 * Sincronización de las colecciones de la organización. `createSyncRunner` es el arnés común (una pasada por sesión,
 * repetición si llegan ediciones, cambio de cuenta a mitad); `createFullListCollection`, el ciclo completo de una colección
 * que se descarga entera (clientes y carpetas): cola de borrados, cambios con CAS, conflictos y eliminaciones del servidor.
 */

export interface SyncResult { success: boolean; message: string }
type Get = () => SimulationStore;
type Set = (update: Partial<SimulationStore> | ((state: SimulationStore) => Partial<SimulationStore>)) => void;

export const SESSION_CHANGED: SyncResult = { success: false, message: 'La sesión cambió.' };
/** La respuesta que llega tras un cambio de cuenta, servidor o pestaña con el control se descarta entera. */
export class SessionChangedError extends Error {
  constructor() { super(SESSION_CHANGED.message); }
}
/** Tras cada escritura: la sesión sigue siendo la de la pasada, y un rechazo a la sesión no se anota como rechazo del cambio. */
export const sessionConfirmer = (ensure: () => void) => (result: { ok: boolean; status?: number; code?: string }) => {
  ensure();
  if (!result.ok && refusedBySession({ status: result.status ?? 0, code: result.code })) throw new SessionChangedError();
};

/** Contexto de una pasada: la sesión con la que empezó. */
export interface SyncPass<O extends CollectionSyncOptions = CollectionSyncOptions> {
  user: UserProfile;
  serverUrl: string;
  scope: string;
  options: O;
  current: () => boolean;
  /** Lanza `SessionChangedError` si la sesión ya no es la de esta pasada. Tras cada espera, antes de escribir. */
  ensure: () => void;
  own: (ownerId?: string) => boolean;
  token: () => string;
  /** Token leído tras una espera larga (calcular un hash): nunca el de otra sesión. */
  currentToken: () => string;
}

type FeedbackKey = 'clientSyncFeedback' | 'folderSyncFeedback' | 'quotationSyncFeedback' | 'quotationLibrarySyncFeedback';
type RunnerOptions = CollectionSyncOptions & { joinRunning?: boolean };
export interface SyncRunnerSpec<O extends RunnerOptions> {
  feedback: FeedbackKey;
  /**
   * Paso de la sincronización por módulo (`moduleSync.ts`, ADR 0016): sin «Ver» la pasada no sale (responde que se omitió);
   * con solo «Ver» descarga y lo pendiente espera sin enviarse.
   */
  step: ModuleSyncStep;
  texts: { signIn: string; failed: string };
  /** Con la contraseña temporal pendiente no sale nada: lo que falte espera al cambio, sin marcarse como rechazado. */
  holdWithTemporaryPassword?: boolean;
  /** Acción pública de la sincronización, para repetirla. */
  rerun: () => unknown;
  pass: (session: SyncPass<O>) => Promise<SyncResult>;
}

/** Una pasada a la vez por sesión: quien la pide durante otra se une, y una edición llegada entretanto la repite. */
export function createSyncRunner<O extends RunnerOptions = RunnerOptions>(set: Set, get: Get, spec: SyncRunnerSpec<O>) {
  let running: { generation: number; rerun: boolean; pullOnly: boolean; promise: Promise<SyncResult> } | null = null;
  const report = (message: string) => set({ [spec.feedback]: message } as Partial<SimulationStore>);

  return (options: O = {} as O): Promise<SyncResult> => {
    const { sessionGeneration: generation, syncSettings } = get();
    const { currentUser: user, serverUrl } = syncSettings;
    if (running?.generation === generation) {
      // Solo una edición llegada durante la pasada pide repetirla; quien solo quiere el estado al día se une a ella
      // (salvo que solo descargue y quien se une también quiera enviar).
      if (!options.pullOnly && (!options.joinRunning || running.pullOnly)) running.rerun = true;
      return running.promise;
    }
    if (!user || !syncSettings.authToken) return Promise.resolve({ success: false, message: spec.texts.signIn });
    if (!syncStepVisible(user, spec.step)) return Promise.resolve({ ...SKIPPED_SYNC });
    if (!options.pullOnly && !syncStepWritable(user, spec.step)) options = { ...options, pullOnly: true };
    const scope = workspaceScope(syncSettings);
    const current = () => {
      const { sessionGeneration, syncSettings: live } = get();
      // Los permisos vigentes también: una respuesta autorizada antes de que `/me` retirara el módulo no se instala.
      return sessionGeneration === generation && live.currentUser?.id === user.id && live.serverUrl === serverUrl && workspaceScope(live) === scope &&
        syncStepVisible(live.currentUser, spec.step) &&
        !(spec.holdWithTemporaryPassword && passwordChangePending(live)) && options.stillWriter?.() !== false;
    };
    const ensure = () => { if (!current()) throw new SessionChangedError(); };
    const token = () => get().syncSettings.authToken || '';
    const session: SyncPass<O> = {
      user, serverUrl, scope, options, current, ensure, token,
      own: (ownerId) => !ownerId || ownerId === user.id,
      currentToken: () => { ensure(); return token(); },
    };
    const promise = (async () => {
      try { return await spec.pass(session); } catch (error) {
        if (error instanceof SessionChangedError) return SESSION_CHANGED;
        const message = networkErrorMessage(error, spec.texts.failed);
        if (current()) report(message);
        return { success: false, message };
      }
    })().finally(() => {
      if (running?.promise !== promise) return;
      const { rerun } = running;
      running = null;
      // Repeat only when local edits arrived during a successful pass; errors require review.
      if (rerun && current() && !get()[spec.feedback]) queueMicrotask(() => { if (current()) void spec.rerun(); });
    });
    running = { generation, promise, rerun: false, pullOnly: !!options.pullOnly };
    return promise;
  };
}

/** Acción que publica una edición local sin esperar, si la cuenta sincroniza sola. */
export const autoSync = (get: Get, sync: () => unknown) => () => {
  const { authToken, autoSyncEnabled } = get().syncSettings;
  if (authToken && autoSyncEnabled) void sync();
};

/**
 * Recibo de una escritura: retira el cambio que confirma. Uno más nuevo sigue pendiente, con la versión confirmada como base.
 */
export function settleChange<C extends { revision: string; baseVersion: number }>(changes: Record<string, C>, id: string, revision: string, confirmed: Partial<C>, final = true) {
  const acknowledged = final && changes[id]?.revision === revision;
  return { acknowledged, changes: acknowledged ? without(changes, id) : changes[id] ? { ...changes, [id]: { ...changes[id], ...confirmed } } : changes };
}

interface Item {
  id: string;
  version?: number;
  baseVersion?: number;
  createdById?: string;
  createdBy?: string;
  createdAt: string;
}
interface Command { id: string; ownerId?: string; baseVersion: number }
/** El registro del servidor de un conflicto va en el campo persistido de cada colección (`serverClient`, `serverFolder`). */
type Change = Omit<Command, 'id'> & { revision: string; serverDeleted?: boolean };
interface View<T> { items: T[]; changes: Record<string, Change>; queue: Command[]; feedback: string | null; active: string | null }

export interface FullListSpec<T extends Item> {
  /** Módulo de la colección (`moduleSync.ts`): decide si se descarga, si se envía y si se puede editar (`writable`). */
  step: ModuleSyncStep;
  fields: {
    items: 'clients' | 'folders'; changes: 'clientChanges' | 'folderChanges'; queue: 'clientDeletionQueue' | 'folderDeletionQueue';
    feedback: 'clientSyncFeedback' | 'folderSyncFeedback'; active: 'activeClientId' | 'activeFolderId';
    conflict: 'serverClient' | 'serverFolder';
    /** Enlace de una propuesta a un elemento de la colección. */
    link: 'clientId' | 'folderId';
  };
  idPrefix: string;
  /** Contenido editable, sin autoría ni metadatos de recibo. */
  content: (item: T) => unknown;
  texts: SyncRunnerSpec<RunnerOptions>['texts'] & { done: string; pending: (count: number) => string };
  api: {
    transport: (serverUrl: string, token: () => string, options: CollectionSyncOptions) => ApiTransport;
    list: (transport: ApiTransport, session: SyncPass) => Promise<{ items: T[]; deletedIds: string[] }>;
    /** `session`: la pasada en curso (p. ej. para subir antes una imagen y volver a comprobar la sesión). */
    put: (transport: ApiTransport, item: T, baseVersion: number, session: SyncPass) => Promise<{ ok: boolean; status: number; record: T | null }>;
    remove: (transport: ApiTransport, id: string, baseVersion: number) => Promise<{ ok: boolean; status: number; record: T | null }>;
  };
  /** Compara con la descarga también las altas sin enviar de otra cuenta de este equipo (nunca las envía). */
  reconcileForeignCreations?: boolean;
  /** Marca como cambio lo que falte por publicar, conocida la lista del servidor. */
  adopt?: (onServer: (id: string) => boolean) => void;
  rerun: () => unknown;
}

export function createFullListCollection<T extends Item>(set: Set, get: Get, spec: FullListSpec<T>) {
  const { fields } = spec;
  const read = (state: SimulationStore): View<T> => {
    const raw = state as unknown as Record<string, any>;
    return { items: raw[fields.items], changes: raw[fields.changes], queue: raw[fields.queue], feedback: raw[fields.feedback], active: raw[fields.active] };
  };
  const named = (view: Partial<View<T>>) => Object.fromEntries(Object.entries(view).map(([key, value]) => [fields[key as keyof View<T>], value])) as Partial<SimulationStore>;
  const patch = (update: (view: View<T>) => Partial<View<T>>) => set((state) => named(update(read(state))));
  const serverOf = (change: Change | undefined) => (change as Record<string, unknown> | undefined)?.[fields.conflict] as T | undefined;
  const inConflict = (change: Change) => !!serverOf(change) || !!change.serverDeleted;
  const account = () => get().syncSettings.currentUser;
  const newChange = (baseVersion: number, ownerId = account()?.id): Change => ({ revision: crypto.randomUUID(), ownerId, baseVersion });
  const versionOf = (item: T) => item.baseVersion ?? item.version ?? 0;
  const publish = autoSync(get, spec.rerun);

  /** Sin el enlace a elementos eliminados: la copia local pierde solo el enlace muerto (el envío lo rechazaría). Estado y base no cambian. */
  const unlinked = ({ projects }: SimulationStore, gone: (id: string) => boolean): Partial<SimulationStore> => {
    const dead = (project: SimulationStore['projects'][number]) => !!project[fields.link] && gone(project[fields.link]!);
    return projects.some(dead) ? { projects: projects.map((project) => (dead(project) ? { ...project, [fields.link]: undefined } : project)) } : {};
  };

  const sync = createSyncRunner(set, get, {
    feedback: fields.feedback, step: spec.step, texts: spec.texts, rerun: spec.rerun,
    pass: async (session) => {
      const { user, serverUrl, options, ensure, own, token } = session;
      const transport = spec.api.transport(serverUrl, token, options);
      const listed = await spec.api.list(transport, session);
      ensure();
      const remote = new Map(listed.items.map((item) => [item.id, item]));
      const deleted = new Set(listed.deletedIds);
      spec.adopt?.((id) => remote.has(id) || deleted.has(id));
      // Sent and refused without a conflict record. Conflicts are counted at the end, from the definitive ones: one may
      // appear in the final reconciliation, or be resolved by the user while this pass was sending.
      const refused = new Set<string>();
      const mark = (id: string, server: T | undefined, baseVersion = 0) => patch(({ changes }) => ({
        changes: { ...changes, [id]: { ...(changes[id] ?? newChange(baseVersion, user.id)), [fields.conflict]: server, ...(server ? {} : { serverDeleted: true }) } },
      }));
      // The receipt is stored with the change it clears, so a later failure in this pass cannot orphan it.
      const install = (id: string, revision: string, server: T) => patch(({ items, changes, queue }) => {
        const settled = settleChange(changes, id, revision, { baseVersion: server.version ?? changes[id]?.baseVersion });
        return {
          items: items.map((item) => (item.id !== id ? item : settled.acknowledged ? server : { ...item, version: server.version, baseVersion: server.version })),
          changes: settled.changes,
          queue: queue.map((command) => (command.id === id ? { ...command, baseVersion: server.version ?? command.baseVersion } : command)),
        };
      });

      for (const { id, ownerId, baseVersion } of [...read(get()).queue]) {
        ensure();
        if (!own(ownerId)) continue;
        const release = () => patch(({ queue }) => ({ queue: queue.filter((command) => command.id !== id) }));
        if (deleted.has(id) || (!remote.has(id) && baseVersion === 0)) { release(); continue; }
        if (options.pullOnly) continue;
        const result = await spec.api.remove(transport, id, baseVersion);
        ensure();
        if (result.ok) {
          remote.delete(id);
          deleted.add(id);
          release();
        } else if (result.status === 409 && result.record) {
          // A stale deletion is never applied blindly: the server record returns for review.
          const server = result.record;
          patch(({ items }) => ({ items: [...items.filter((item) => item.id !== id), server] }));
          release();
          mark(id, server, baseVersion);
        } else refused.add(id);
      }

      for (const [id, change] of Object.entries(read(get()).changes)) {
        ensure();
        const local = read(get()).items.find((item) => item.id === id);
        if (!local) continue;
        // Deleted by a teammate while this device holds unsynced edits: kept for review (by its owner), never pushed. An
        // earlier update conflict is superseded: the server record no longer exists.
        if (deleted.has(id)) {
          if (!change.serverDeleted) mark(id, undefined);
          continue;
        }
        // Another account's work is never sent. Its creation may still be reconciled with the download, so that a lost
        // receipt does not keep hiding that the server already has it.
        const foreign = !own(change.ownerId);
        if (inConflict(change) || (foreign && !(spec.reconcileForeignCreations && change.baseVersion === 0))) continue;
        const server = remote.get(id);
        // Recover a lost PUT receipt only from identical authoritative content.
        if (server && contentEqual(spec.content(server), spec.content(local))) { install(id, change.revision, server); continue; }
        // A lost creation ACK or legacy definition must not discard divergent local work.
        if (server && change.baseVersion === 0) { mark(id, server); continue; }
        if (options.pullOnly || foreign) continue;
        const saved = await spec.api.put(transport, local, change.baseVersion, session);
        ensure();
        if (saved.ok && saved.record) {
          remote.set(id, saved.record);
          install(id, change.revision, saved.record);
        } else if (saved.status === 409 && saved.record) mark(id, saved.record);
        else refused.add(id);
      }

      ensure();
      let failures = 0;
      set((state) => {
        const view = read(state);
        // Unsynced edits to a tombstone stay as a deletion conflict (also those made while this pass awaited another
        // request); everything else about it is dropped.
        const changes = reuseRecord(view.changes, Object.fromEntries(Object.entries(view.changes).filter(([id]) => !deleted.has(id) || view.items.some((item) => item.id === id))
          .map(([id, change]) => [id, !deleted.has(id) || change.serverDeleted ? change : { ...change, [fields.conflict]: undefined, serverDeleted: true }])));
        const pending = view.items.filter(({ id }) => changes[id]);
        failures = new Set([...refused, ...pending.filter(({ id }) => inConflict(changes[id]) && own(changes[id].ownerId)).map(({ id }) => id)]).size;
        const kept = new Set([...pending, ...view.queue].map(({ id }) => id));
        const items = reuseArray(view.items, [
          ...pending,
          ...[...remote.values()].filter(({ id }) => !kept.has(id)).map((item) => reuseIfEqual(view.items.find(({ id }) => id === item.id), item)),
        ]);
        return {
          ...named({ items, changes, active: items.some(({ id }) => id === view.active) ? view.active : null, feedback: failures ? spec.texts.pending(failures) : null }),
          // The API unlinked the proposals in the same deletion; the server's own revision arrives with the project pull.
          ...unlinked(state, (id) => deleted.has(id)),
        };
      });
      return { success: !!options.pullOnly || failures === 0, message: failures ? read(get()).feedback! : spec.texts.done };
    },
  });

  return {
    sync,
    publish,
    unlinked,
    writable: () => syncStepWritable(account(), spec.step),
    /** Cambios con una revisión nueva de `id`; conserva la base de uno ya pendiente. */
    dirty: (id: string, item?: T): Partial<SimulationStore> => {
      const { changes } = read(get());
      return named({ changes: { ...changes, [id]: newChange(item ? changes[id]?.baseVersion ?? versionOf(item) : 0) } });
    },
    /** Retira el elemento de la lista y encola su borrado con la versión conocida. */
    removed: (item: T): Partial<SimulationStore> => {
      const { items, changes, queue, active } = read(get());
      return named({
        items: items.filter(({ id }) => id !== item.id),
        changes: without(changes, item.id),
        queue: [...queue.filter(({ id }) => id !== item.id), { id: item.id, ownerId: account()?.id, baseVersion: versionOf(item) }],
        active: active === item.id ? null : active,
      });
    },
    /**
     * Resuelve un conflicto ya autorizado por el llamador. `afterDeletion` completa el estado cuando el servidor borró el
     * elemento: su id no revive, así que conservar la copia local crea otro (`copyId`).
     */
    resolve: (id: string, keepLocal: boolean, afterDeletion?: (state: SimulationStore, copyId: string | null) => Partial<SimulationStore>): void => {
      const state = get(), { items, changes } = read(state), change = changes[id], server = serverOf(change);
      const rest = without(changes, id);
      if (change.serverDeleted) {
        const local = items.find((item) => item.id === id), user = account();
        const copy: T | null = keepLocal && local ? {
          ...local, id: `${spec.idPrefix}-${crypto.randomUUID()}`, createdById: user?.id, createdBy: user?.name || 'Local',
          createdAt: new Date().toISOString(), version: undefined, updatedAt: undefined, baseVersion: 0,
        } : null;
        set({
          ...named({ items: [...items.filter((item) => item.id !== id), ...(copy ? [copy] : [])], changes: copy ? { ...rest, [copy.id]: newChange(0) } : rest, feedback: null }),
          ...afterDeletion?.(state, copy?.id ?? null),
        });
        if (copy) publish();
      } else if (keepLocal) {
        set(named({ changes: { ...changes, [id]: newChange(versionOf(server!), change.ownerId) }, feedback: null }));
        publish();
      } else {
        set(named({ items: items.some((item) => item.id === id) ? items.map((item) => (item.id === id ? server! : item)) : [...items, server!], changes: rest, feedback: null }));
      }
    },
  };
}
