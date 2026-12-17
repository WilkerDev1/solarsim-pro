import { can } from '../../../shared/permissions';
import { SKIPPED_SYNC, syncStepVisible, syncStepWritable } from '../sync/moduleSync';
import { featureScope } from '../../../shared/applicationFeatures';
import type { EquipmentSlice, SimulationSlice, SimulationStore } from '../types';
import { DEFAULT_EQUIPMENT_CATALOG } from '../../data/defaultEquipmentCatalog';
import type { EquipmentSupplierPrice, SolarEquipmentItem } from '../../types/equipment';
import { serverBase } from '../../services/clientVersionGate';
import { SyncService } from '../../services/syncService';
import { LOCK_LOST_TEXT } from '../../features/session/accessBootstrap';
import { autoSync } from '../sync/collectionSync';
import { sessionFence } from '../sync/sessionFence';
import { reuseArray, reuseIfEqual, reuseRecord, without } from '../sync/structuralSharing';
import { offerObservations } from '../../../shared/equipmentPrices';

const supplierKey = (name: string) => name.toLowerCase().trim();
/** Ofertas con `price` en lugar de cualquier otra con su id o su mismo proveedor. */
const withOffer = (prices: EquipmentSupplierPrice[] | undefined, price: Omit<EquipmentSupplierPrice, 'id' | 'updatedAt'> & { id?: string }, updatedAt: string): EquipmentSupplierPrice[] => {
  const id = price.id || `sp-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`;
  const others = (Array.isArray(prices) ? prices : []).filter((other) => other.id !== id && supplierKey(other.supplierName) !== supplierKey(price.supplierName));
  return [...others, { ...price, id, updatedAt }];
};

export const createEquipmentSlice: SimulationSlice<EquipmentSlice> = (baseSet, get) => {
  let inFlight: { generation: number; promise: Promise<{ success: boolean; message: string }> } | null = null;
  const set: typeof baseSet = (update, replace) => baseSet((state) => {
    const patch = typeof update === 'function' ? update(state) : update;
    if (!patch.equipmentCatalog || patch.equipmentCatalog === state.equipmentCatalog) return patch;
    const user = state.syncSettings.currentUser;
    if (user && !can(user, 'catalog', 'edit')) return { equipmentSyncFeedback: 'Tu cuenta solo puede consultar el catálogo.' };
    const scope = user ? featureScope(state.syncSettings.serverUrl, user.organizationId) : 'local';
    const elsewhere = ({ syncServerUrl }: SolarEquipmentItem) => !!syncServerUrl && serverBase(syncServerUrl) !== serverBase(state.syncSettings.serverUrl);
    const prior = new Map(state.equipmentCatalog.map((item) => [item.id, item]));
    const changes = { ...state.equipmentChanges };
    const deleted = [...state.equipmentDeletionQueue];
    let next = patch.equipmentCatalog.map((item) => {
      const old = prior.get(item.id);
      if (old && JSON.stringify(old) === JSON.stringify(item)) return item;
      if (user && old && ((old.organizationId && old.organizationId !== user.organizationId) || elsewhere(old))) return old;
      const baseVersion = changes[item.id]?.baseVersion ?? old?.baseVersion ?? old?.version ?? 0;
      changes[item.id] = { scope, baseVersion, revision: crypto.randomUUID() };
      return { ...item, organizationId: user?.organizationId, syncServerUrl: user ? state.syncSettings.serverUrl : undefined, baseVersion };
    });
    // A tenant cannot remove another tenant's cached document or route its deletion to the active server.
    const protectedItems = state.equipmentCatalog.filter((item) => !!user && (
      (!!item.organizationId && item.organizationId !== user.organizationId && item.organizationId !== 'org-electsun-default') || elsewhere(item)));
    next = [...next, ...protectedItems.filter((item) => !next.some((entry) => entry.id === item.id))];
    const remaining = new Set(next.map((item) => item.id));
    for (const item of state.equipmentCatalog) if (!remaining.has(item.id)) {
      if (user) deleted.push({ scope, id: item.id, baseVersion: item.baseVersion ?? item.version ?? 0, item: structuredClone(item) });
      delete changes[item.id];
    }
    return { ...patch, deletedEquipmentIds: patch.deletedEquipmentIds?.filter((id) => !protectedItems.some((item) => item.id === id)) ?? state.deletedEquipmentIds, equipmentCatalog: next, equipmentChanges: changes, equipmentDeletionQueue: deleted };
  }, replace);
  /**
   * ADR 0006, Regla 1: registra las ofertas nuevas o con precio distinto que de verdad quedaron guardadas, comparando el
   * catálogo antes y después de la escritura (el `set` envuelto puede rechazar en silencio equipos ajenos o a un
   * LECTOR). Solo lo llaman las acciones explícitas; descargar, hidratar, resolver conflictos o restablecer, nunca.
   */
  const recordLandedOffers = (before: SolarEquipmentItem[], source?: 'agent'): string[] => {
    const after = get().equipmentCatalog;
    if (after === before) return [];
    const previous = new Map(before.map((item) => [item.id, item]));
    const byName = new Map(before.map((item) => [item.displayName?.trim().toLowerCase(), item]));
    const drafts = after.flatMap((item) => {
      const old = previous.get(item.id);
      if (old === item) return [];
      return offerObservations(old ?? byName.get(item.displayName?.trim().toLowerCase()), item).map((candidate) => (source ? { ...candidate, source } : candidate));
    });
    return drafts.length ? get().recordPriceObservations(drafts) : [];
  };
  const publish = autoSync(get, () => get().syncEquipmentWithServer());
  /**
   * Edición explícita del catálogo: la guarda, avisa unos segundos, registra las ofertas que quedaron (`record`, con su
   * origen) y sincroniza el catálogo y, después, los registros de precio que haya en cola.
   */
  const commit = (edit: (state: SimulationStore, now: string) => Partial<SimulationStore>, { feedbackMs, record }: { feedbackMs?: number; record?: 'manual' | 'agent' } = {}): string[] => {
    const before = get().equipmentCatalog;
    set((state) => edit(state, new Date().toISOString()));
    const recorded = record ? recordLandedOffers(before, record === 'agent' ? record : undefined) : [];
    if (feedbackMs) setTimeout(() => set({ saveFeedbackMessage: null }), feedbackMs);
    if (!recorded.length) publish();
    else autoSync(get, () => get().syncEquipmentWithServer().then(() => get().syncPriceObservations({ refresh: false })))();
    return recorded;
  };
  const editItem = (catalog: SolarEquipmentItem[], id: string, edit: (item: SolarEquipmentItem) => Partial<SolarEquipmentItem>, updatedAt: string) =>
    catalog.map((item) => (item.id === id ? { ...item, ...edit(item), updatedAt } : item));
  return {
  equipmentCatalog: DEFAULT_EQUIPMENT_CATALOG, deletedEquipmentIds: [],
  equipmentChanges: {}, equipmentDeletionQueue: [], equipmentSyncFeedback: null, equipmentConflicts: {},
  resolveEquipmentConflict: (id, resolution) => {
    const state = get();
    const conflict = state.equipmentConflicts[id];
    const local = state.equipmentCatalog.find((item) => item.id === id);
    if (!conflict || !local) return;
    const user = state.syncSettings.currentUser;
    if (!user || !can(user, 'catalog', 'edit')) return;
    const scope = featureScope(state.syncSettings.serverUrl, user.organizationId);
    const settled = without(state.equipmentChanges, id);
    let changes = settled, catalog = state.equipmentCatalog;
    if (resolution === 'accept_server' && conflict.serverItem) {
      catalog = catalog.map((item) => item.id === id ? { ...conflict.serverItem!, baseVersion: conflict.serverVersion, syncServerUrl: state.syncSettings.serverUrl } : item);
    } else if (resolution === 'keep_local' && conflict.serverItem?.organizationId === user.organizationId && conflict.serverVersion) {
      changes = { ...settled, [id]: { scope, baseVersion: conflict.serverVersion, revision: crypto.randomUUID() } };
      catalog = catalog.map((item) => item.id === id ? { ...item, baseVersion: conflict.serverVersion, version: conflict.serverVersion } : item);
    } else if (resolution === 'fork') {
      const forkId = `eq-${crypto.randomUUID()}`;
      const fork = { ...local, id: forkId, organizationId: user.organizationId, baseVersion: 0, version: 1, displayName: `${local.displayName} (copia local)` };
      changes = { ...settled, [forkId]: { scope, baseVersion: 0, revision: crypto.randomUUID() } };
      catalog = [...catalog.filter((item) => item.id !== id), ...(conflict.serverItem ? [conflict.serverItem] : []), fork];
    } else return;
    baseSet({ equipmentCatalog: catalog, equipmentChanges: changes, equipmentConflicts: without(state.equipmentConflicts, id) });
    if (state.syncSettings.autoSyncEnabled) void get().syncEquipmentWithServer();
  },
  addEquipmentItem: (item) => commit((state, updatedAt) => {
    const same = (other: SolarEquipmentItem) => other.id === item.id || other.displayName === item.displayName;
    return {
      equipmentCatalog: state.equipmentCatalog.some(same) ? state.equipmentCatalog.map((other) => (same(other) ? { ...item, updatedAt } : other)) : [item, ...state.equipmentCatalog],
      deletedEquipmentIds: (state.deletedEquipmentIds || []).filter((id) => id !== item.id),
      saveFeedbackMessage: `¡Equipo "${item.displayName}" guardado en el catálogo! ✨`,
    };
  }, { feedbackMs: 3000, record: 'manual' }),

  addEquipmentBatch: (items) => commit((state) => ({
    equipmentCatalog: [...new Map([...state.equipmentCatalog, ...items].map((item) => [item.displayName.toLowerCase(), item])).values()],
    deletedEquipmentIds: (state.deletedEquipmentIds || []).filter((id) => !items.some((item) => item.id === id)),
    saveFeedbackMessage: `¡${items.length} variantes agregadas exitosamente al catálogo! ⚡`,
  }), { feedbackMs: 3500, record: 'manual' }),

  updateEquipmentItem: (id, updates, options = {}) => commit((state, now) => ({
    equipmentCatalog: editItem(state.equipmentCatalog, id, () => updates, now),
    saveFeedbackMessage: '¡Equipo actualizado con éxito! ✨',
    // An agent undo restores the previous offers: that is not a new price seen (ADR 0006 §4).
  }), { feedbackMs: 3000, record: options.recordPrices === false ? undefined : 'manual' }),

  removeEquipmentItem: (id) => {
    commit((state) => ({
      equipmentCatalog: state.equipmentCatalog.filter((item) => item.id !== id),
      deletedEquipmentIds: [...new Set([...(state.deletedEquipmentIds || []), id])],
      saveFeedbackMessage: 'Equipo eliminado del catálogo',
    }), { feedbackMs: 3000 });
  },

  resetEquipmentCatalogToDefaults: () => {
    commit(() => ({ equipmentCatalog: DEFAULT_EQUIPMENT_CATALOG, deletedEquipmentIds: [], saveFeedbackMessage: 'Catálogo restablecido a modelos verificados oficiales' }), { feedbackMs: 3000 });
  },

  syncEquipmentWithServer: async (options = {}) => {
    const generation = get().sessionGeneration;
    if (inFlight?.generation === generation) return inFlight.promise;
    const session = get().syncSettings;
    const { serverUrl, authToken, currentUser } = session;
    if (!authToken || !currentUser) return { success: false, message: 'Inicia sesión para sincronizar el catálogo.' };
    // Sin «Ver» en Catálogo no se pide (ADR 0016); con solo «Ver», descarga y lo pendiente espera.
    if (!syncStepVisible(currentUser, 'catalog')) return { ...SKIPPED_SYNC };
    const scope = featureScope(serverUrl, currentUser.organizationId);
    const canWrite = syncStepWritable(currentUser, 'catalog') && !options.pullOnly;
    const sameSession = sessionFence(get);
    const ensureSession = () => {
      // También si `/me` retiró el Catálogo con la descarga en vuelo: su respuesta ya no se instala.
      if (!sameSession() || !syncStepVisible(get().syncSettings.currentUser, 'catalog')) throw new Error('La sesión cambió durante la sincronización del catálogo.');
      // Primera configuración: una pestaña que perdió el cerrojo no escribe ni envía lo pendiente.
      if (options.stillWriter && !options.stillWriter()) throw new Error(LOCK_LOST_TEXT);
    };
    const run = async () => {
      let deletionErrors = 0;
      let conflictCount = 0;
      const releaseDeletion = (id: string) => baseSet((state) => ({ equipmentDeletionQueue: state.equipmentDeletionQueue.filter((item) => item.scope !== scope || item.id !== id) }));
      const change = (baseVersion: number) => ({ scope, baseVersion, revision: crypto.randomUUID() });
      const recoverDeletion = (deletion: EquipmentSlice['equipmentDeletionQueue'][number], serverItem?: SolarEquipmentItem) => {
        conflictCount++;
        baseSet((state) => ({
          equipmentDeletionQueue: state.equipmentDeletionQueue.filter((item) => item.scope !== scope || item.id !== deletion.id),
          deletedEquipmentIds: (state.deletedEquipmentIds || []).filter((id) => id !== deletion.id),
          equipmentCatalog: deletion.item ? [...state.equipmentCatalog.filter((item) => item.id !== deletion.id), deletion.item] : state.equipmentCatalog,
          equipmentChanges: deletion.item ? { ...state.equipmentChanges, [deletion.id]: change(deletion.baseVersion) } : state.equipmentChanges,
          equipmentConflicts: { ...state.equipmentConflicts, [deletion.id]: { reason: 'deletion_version_conflict', serverItem, serverVersion: serverItem?.version } },
        }));
      };
      try {
        const pulled = await SyncService.pullEquipment(serverUrl, get().syncSettings.authToken!, options);
        ensureSession();
        if (!pulled.success || !pulled.items) throw new Error(pulled.error || 'No se pudo descargar el catálogo.');
        baseSet((state) => {
          const queued = new Set(state.equipmentDeletionQueue.filter((item) => item.scope === scope).map((item) => item.id));
          const deleted = new Set([...(state.deletedEquipmentIds || []), ...(pulled.deletedIds || []), ...queued]);
          const conflicts = { ...state.equipmentConflicts };
          const local = new Map(state.equipmentCatalog.filter((item) => {
            if (!deleted.has(item.id)) return true;
            // A remote deletion wins, but unsent work remains recoverable as a new fork.
            if (!queued.has(item.id) && state.equipmentChanges[item.id]?.scope === scope && item.organizationId === currentUser.organizationId) {
              if (!conflicts[item.id]) conflictCount++;
              conflicts[item.id] = { reason: 'deleted' };
              return true;
            }
            return false;
          }).map((item) => [item.id, item]));
          for (const item of pulled.items!) if (!deleted.has(item.id) && !state.equipmentChanges[item.id]) local.set(item.id, reuseIfEqual(local.get(item.id), { ...item, syncServerUrl: serverUrl, baseVersion: item.version ?? 1 }));
          const recoverable = new Set([...local.values()].filter((item) => conflicts[item.id]?.reason === 'deleted' && state.equipmentChanges[item.id]?.scope === scope).map((item) => item.id));
          return {
            equipmentCatalog: reuseArray(state.equipmentCatalog, Array.from(local.values())),
            equipmentConflicts: reuseRecord(state.equipmentConflicts, conflicts),
            deletedEquipmentIds: reuseArray(state.deletedEquipmentIds || [], [...deleted].filter((id) => !recoverable.has(id))),
          };
        });
        ensureSession();
        if (canWrite) for (const captured of get().equipmentDeletionQueue.filter((item) => item.scope === scope)) {
          let deletion = captured;
          if (pulled.deletedIds?.includes(deletion.id)) { releaseDeletion(deletion.id); continue; }
          const serverItem = pulled.items.find((item) => item.id === deletion.id);
          if (!deletion.item && serverItem) {
            deletion = { ...deletion, item: structuredClone(serverItem) };
            baseSet((state) => ({ equipmentDeletionQueue: state.equipmentDeletionQueue.map((item) => item === captured ? deletion : item) }));
          }
          if (serverItem?.organizationId === currentUser.organizationId && serverItem.version !== deletion.baseVersion) { recoverDeletion(deletion, serverItem); continue; }
          // DELETE creates a tenant-scoped tombstone even for an ID never uploaded.
          const success = await SyncService.deleteEquipment(serverUrl, get().syncSettings.authToken!, deletion.id, deletion.baseVersion);
          ensureSession();
          if (success) { releaseDeletion(deletion.id); continue; }
          const latest = await SyncService.pullEquipment(serverUrl, get().syncSettings.authToken!);
          ensureSession();
          if (latest.success && latest.deletedIds?.includes(deletion.id)) { releaseDeletion(deletion.id); continue; }
          const changed = latest.items?.find((item) => item.id === deletion.id);
          if (changed?.organizationId === currentUser.organizationId && changed.version !== deletion.baseVersion) recoverDeletion(deletion, changed);
          else deletionErrors++;
        }
        const capturedChanges = get().equipmentChanges;
        const sent = canWrite ? get().equipmentCatalog.filter((item) => capturedChanges[item.id]?.scope === scope && item.organizationId === currentUser.organizationId && !get().equipmentConflicts[item.id]) : [];
        if (sent.length) {
          ensureSession();
          const pushed = await SyncService.pushEquipmentBatch(serverUrl, get().syncSettings.authToken!, sent);
          ensureSession();
          if (!pushed.success || !pushed.results) throw new Error(pushed.error || 'El servidor no confirmó los cambios del catálogo.');
          // A create/update response must acknowledge deletion intent even when its row disappeared.
          const recoveredDeletionIds = new Set<string>();
          for (const result of pushed.results) if (result.status === 'conflict') {
            const deletion = get().equipmentDeletionQueue.find((item) => item.scope === scope && item.id === result.id);
            if (deletion) {
              if (result.reason === 'deleted') releaseDeletion(deletion.id);
              else { recoverDeletion(deletion, result.serverItem); recoveredDeletionIds.add(result.id); }
            }
          }
          baseSet((state) => {
            const results = new Map(pushed.results!.map((result) => [result.id, result]));
            const changes = { ...state.equipmentChanges };
            const conflicts = { ...state.equipmentConflicts };
            const equipmentCatalog = state.equipmentCatalog.map((item) => {
              const result = results.get(item.id);
              if (!result) return item;
              if (recoveredDeletionIds.has(item.id)) return item;
              if (result.status === 'conflict') { conflictCount++; conflicts[item.id] = { serverItem: result.serverItem, serverVersion: result.serverVersion, reason: result.reason }; return item; }
              if (changes[item.id]?.revision !== capturedChanges[item.id]?.revision) {
                if (changes[item.id]) changes[item.id] = { ...changes[item.id], baseVersion: result.version };
                return { ...item, baseVersion: result.version, version: result.version };
              }
              delete changes[item.id];
              delete conflicts[item.id];
              return { ...result.item, syncServerUrl: serverUrl, baseVersion: result.version };
            });
            const equipmentDeletionQueue = state.equipmentDeletionQueue.map((deletion) => {
              const result = results.get(deletion.id);
              if (deletion.scope !== scope || !result || result.status === 'conflict') return deletion;
              return { ...deletion, baseVersion: result.version, item: deletion.item ? { ...deletion.item, version: result.version, baseVersion: result.version } : undefined };
            });
            return { equipmentCatalog, equipmentChanges: changes, equipmentConflicts: conflicts, equipmentDeletionQueue };
          });
          if (pushed.results.length !== sent.length) throw new Error('Hay cambios del catálogo sin confirmar.');
        }
        const message = deletionErrors ? `${deletionErrors} eliminación(es) pendientes; otros equipos procesados.` : conflictCount ? `${conflictCount} equipo(s) tienen cambios remotos. Los cambios locales se conservaron; revisa las ofertas antes de reemplazarlas.` : 'Catálogo sincronizado.';
        baseSet({ equipmentSyncFeedback: message });
        return { success: !!options.pullOnly || (!deletionErrors && !conflictCount), message };
      } catch (error) {
        const message = error instanceof Error ? error.message : 'No se pudo sincronizar el catálogo.';
        if (generation === get().sessionGeneration) baseSet({ equipmentSyncFeedback: message });
        return { success: false, message };
      }
    };
    const promise = run();
    inFlight = { generation, promise };
    try {
      const result = await promise;
      if (result.success && generation === get().sessionGeneration && get().syncSettings.autoSyncEnabled && canWrite &&
        (get().equipmentDeletionQueue.some((item) => item.scope === scope) || get().equipmentCatalog.some((item) => get().equipmentChanges[item.id]?.scope === scope && !get().equipmentConflicts[item.id]))) {
        setTimeout(() => { if (generation === get().sessionGeneration && get().syncSettings.autoSyncEnabled) void get().syncEquipmentWithServer(); }, 0);
      }
      return result;
    } finally { if (inFlight?.promise === promise) inFlight = null; }
  },

  addOrUpdateSupplierPrice: (equipmentId, supplierPrice, options = {}) => commit((state, now) => {
    if (!state.equipmentCatalog.some((item) => item.id === equipmentId)) return state;
    return {
      equipmentCatalog: editItem(state.equipmentCatalog, equipmentId, (item) => ({ supplierPrices: withOffer(item.supplierPrices, supplierPrice, now) }), now),
      saveFeedbackMessage: `¡Precio de ${supplierPrice.supplierName} ($${supplierPrice.priceUSD} USD) guardado! 💰`,
    };
  }, { feedbackMs: 3000, record: options.priceSource ?? 'manual' }),

  removeSupplierPrice: (equipmentId, supplierPriceId) => {
    commit((state, now) => {
      if (!state.equipmentCatalog.find((item) => item.id === equipmentId)?.supplierPrices) return state;
      return {
        equipmentCatalog: editItem(state.equipmentCatalog, equipmentId, ({ supplierPrices, preferredSupplierId }) => ({
          supplierPrices: supplierPrices!.filter((price) => price.id !== supplierPriceId),
          preferredSupplierId: preferredSupplierId === supplierPriceId ? undefined : preferredSupplierId,
        }), now),
        saveFeedbackMessage: 'Oferta de proveedor eliminada',
      };
    }, { feedbackMs: 3000 });
  },

  batchUpdateSupplierPrices: (updates) => commit((state, now) => ({
    equipmentCatalog: updates.reduce((catalog, { equipmentId, supplierPrice }) =>
      editItem(catalog, equipmentId, (item) => ({ supplierPrices: withOffer(item.supplierPrices, supplierPrice, supplierPrice.updatedAt || now) }), now), state.equipmentCatalog),
    saveFeedbackMessage: `¡${updates.length} precios de proveedores actualizados en el catálogo! 🏷️`,
  }), { feedbackMs: 4000, record: 'manual' }),

  setPreferredSupplier: (equipmentId, supplierPriceId) => {
    commit((state, now) => ({ equipmentCatalog: editItem(state.equipmentCatalog, equipmentId, () => ({ preferredSupplierId: supplierPriceId }), now) }));
  },

  renameSupplier: (oldName, newName) => {
    const from = oldName.trim(), to = newName.trim();
    if (!from || !to || supplierKey(from) === supplierKey(to)) return;
    commit((state, updatedAt) => {
      let renamed = 0;
      const equipmentCatalog = state.equipmentCatalog.map((item) => {
        if (!item.supplierPrices?.some((price) => supplierKey(price.supplierName) === supplierKey(from))) return item;
        // El nombre nuevo puede existir ya en el equipo: queda una oferta por proveedor, la renombrada más barata.
        const prices = new Map<string, EquipmentSupplierPrice>();
        for (const price of item.supplierPrices) {
          const key = supplierKey(price.supplierName);
          if (key !== supplierKey(from)) {
            if (!prices.has(key)) prices.set(key, price);
            continue;
          }
          renamed++;
          const existing = prices.get(supplierKey(to));
          if (!existing || price.priceUSD < existing.priceUSD) prices.set(supplierKey(to), { ...price, supplierName: to, updatedAt });
        }
        return { ...item, supplierPrices: [...prices.values()], updatedAt };
      });
      return { equipmentCatalog, saveFeedbackMessage: `Proveedor "${from}" renombrado a "${to}" en ${renamed} ofertas.` };
    }, { feedbackMs: 3500 });
  },

  deleteSupplier: (supplierName) => {
    if (!supplierKey(supplierName)) return;
    const theirs = (price: EquipmentSupplierPrice) => supplierKey(price.supplierName) === supplierKey(supplierName);
    commit((state, updatedAt) => {
      let deleted = 0;
      const equipmentCatalog = state.equipmentCatalog.map((item) => {
        const removed = item.supplierPrices?.filter(theirs) ?? [];
        if (!removed.length) return item;
        deleted += removed.length;
        return {
          ...item, updatedAt, supplierPrices: item.supplierPrices!.filter((price) => !theirs(price)),
          preferredSupplierId: removed.some((price) => price.id === item.preferredSupplierId) ? undefined : item.preferredSupplierId,
        };
      });
      return { equipmentCatalog, saveFeedbackMessage: `Proveedor "${supplierName}" y sus ${deleted} ofertas eliminadas del catálogo.` };
    }, { feedbackMs: 3500 });
  },
};
};
