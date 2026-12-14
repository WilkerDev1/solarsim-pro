import { networkErrorMessage } from '../../features/session/cloudAccess';
import { LOCK_LOST_TEXT } from '../../features/session/accessBootstrap';
import { GlobalTariffMatrix, UtilityDistributor, UtilityTariffDetails } from '../../types/tariffs';
import { DEFAULT_RD_TARIFF_MATRIX } from '../../data/rdTariffs';
import { SimulationSlice } from '../types';
import { normalizeStoredTariffMatrix } from '../../utils/tariffExtraction';
import { SyncService, type TransportOptions } from '../../services/syncService';
import { classifyTariffMatrix } from '../../data/factoryTariffMatrixVersions';

/** La matriz que guarda la organización en el servidor es una de fábrica anterior sin tocar (no se persiste). */
export interface OrganizationTariffOutdated {
  resolutionCode: string;
  effectiveDate: string;
}

export interface TariffSlice {
  tariffMatrix: GlobalTariffMatrix;
  tariffSyncStatus: 'idle' | 'syncing' | 'synced' | 'error';
  tariffSyncError: string | null;
  /** Última descarga: la organización guarda una matriz de fábrica anterior; el cliente calcula con la vigente. */
  organizationTariffOutdated: OrganizationTariffOutdated | null;

  updateTariffMatrixHeader: (
    updates: Partial<Pick<GlobalTariffMatrix, 'resolutionCode' | 'effectiveDate' | 'publishedBy' | 'notes'>>
  ) => void;
  updateDistributorTariff: (
    distributor: UtilityDistributor,
    tariffCode: string,
    updates: Partial<UtilityTariffDetails>
  ) => void;
  setTariffMatrix: (matrix: GlobalTariffMatrix) => void;
  resetToDefaultTariffs: () => void;
  syncTariffsWithServer: () => Promise<{ success: boolean; message: string }>;
  fetchTariffsFromServer: (options?: TransportOptions) => Promise<{ success: boolean; message: string }>;
}

type TariffResult = { success: boolean; message: string };
const IDLE = { tariffSyncStatus: 'idle' as const, tariffSyncError: null };
const SYNCED = { tariffSyncStatus: 'synced' as const, tariffSyncError: null, organizationTariffOutdated: null };

export const createTariffSlice: SimulationSlice<TariffSlice> = (set, get) => {
  let requestSequence = 0;
  /**
   * Petición de tarifas de la sesión actual. Si cambió la sesión (o la pestaña perdió el cerrojo) se descarta: el indicador
   * se suelta solo si no salió otra petición después.
   */
  const request = async <R extends { success: boolean; error?: string }>(
    { signIn, failed, refused = failed }: { signIn: string; failed: string; refused?: string },
    send: (serverUrl: string, token: string) => Promise<R>,
    apply: (result: R, unchanged: boolean) => TariffResult,
    options: TransportOptions = {},
  ): Promise<TariffResult> => {
    const { syncSettings: { serverUrl, authToken, currentUser }, sessionGeneration, tariffMatrix } = get();
    if (!authToken) return { success: false, message: signIn };
    const sequence = ++requestSequence;
    set({ tariffSyncStatus: 'syncing', tariffSyncError: null });
    const discarded = (): TariffResult | null => {
      const { syncSettings: live, sessionGeneration: generation } = get();
      const current = generation === sessionGeneration && live.serverUrl === serverUrl && live.currentUser?.organizationId === currentUser?.organizationId;
      if (current && options.stillWriter?.() !== false) return null;
      if (sequence === requestSequence && get().tariffSyncStatus === 'syncing') set({ tariffSyncStatus: 'idle' });
      return { success: false, message: current ? LOCK_LOST_TEXT : 'La sesión cambió durante la consulta.' };
    };
    try {
      const result = await send(serverUrl, authToken);
      const stopped = discarded();
      if (stopped) return stopped;
      if (result.success) return apply(result, get().tariffMatrix === tariffMatrix);
      set({ tariffSyncStatus: 'error', tariffSyncError: result.error || failed });
      return { success: false, message: result.error || refused };
    } catch (error) {
      const stopped = discarded();
      if (stopped) return stopped;
      const message = networkErrorMessage(error, 'Error de conexión');
      set({ tariffSyncStatus: 'error', tariffSyncError: message });
      return { success: false, message };
    }
  };

  return {
    tariffMatrix: DEFAULT_RD_TARIFF_MATRIX,
    tariffSyncStatus: 'idle',
    tariffSyncError: null,
    organizationTariffOutdated: null,

    updateTariffMatrixHeader: (updates) => set((state) => ({ tariffMatrix: { ...state.tariffMatrix, ...updates, lastUpdatedAt: new Date().toISOString() } })),

    updateDistributorTariff: (distributor, tariffCode, updates) => set((state) => {
      const matrix = state.tariffMatrix || DEFAULT_RD_TARIFF_MATRIX;
      const schedule = matrix.schedules[distributor] || DEFAULT_RD_TARIFF_MATRIX.schedules[distributor];
      const current = schedule.tariffs[tariffCode] || {};
      const tariff = { ...current, ...updates, code: tariffCode } as UtilityTariffDetails;
      // Cambiar el cargo fijo sin traer rangos: el último rango (abierto) sigue siendo ese cargo.
      const tiers = current.fixedChargeTiersDOP;
      if (updates.fixedChargeDOP !== undefined && updates.fixedChargeTiersDOP === undefined && tiers?.length)
        tariff.fixedChargeTiersDOP = tiers.map((tier, index) => (index === tiers.length - 1 ? { ...tier, chargeDOP: updates.fixedChargeDOP as number } : tier));
      return {
        tariffMatrix: {
          ...matrix, lastUpdatedAt: new Date().toISOString(),
          schedules: { ...matrix.schedules, [distributor]: { ...schedule, tariffs: { ...schedule.tariffs, [tariffCode]: tariff } } },
        },
      };
    }),

    setTariffMatrix: (matrix) => set({ tariffMatrix: { ...normalizeStoredTariffMatrix(matrix), lastUpdatedAt: new Date().toISOString() } }),
    resetToDefaultTariffs: () => set({ tariffMatrix: DEFAULT_RD_TARIFF_MATRIX, ...IDLE }),

    syncTariffsWithServer: () => request(
      { signIn: 'Inicia sesión para sincronizar pliegos tarifarios en la nube', failed: 'Error al sincronizar tarifas', refused: 'Error al guardar tarifas' },
      (serverUrl, token) => SyncService.syncTariffMatrix(serverUrl, token, get().tariffMatrix),
      (_result, unchanged) => {
        set(unchanged ? SYNCED : { ...IDLE, organizationTariffOutdated: null });
        return { success: true, message: unchanged ? 'Pliego tarifario sincronizado en la nube' : 'Se guardó el pliego enviado. Hay cambios locales posteriores pendientes de sincronizar.' };
      },
    ),

    fetchTariffsFromServer: (options = {}) => request(
      { signIn: 'Inicia sesión para descargar pliegos tarifarios de la nube', failed: 'Error al consultar tarifas' },
      (serverUrl, token) => SyncService.fetchTariffMatrix(serverUrl, token, options),
      ({ matrix }, unchanged) => {
        if (!unchanged) {
          set(IDLE);
          return { success: false, message: 'El pliego cambió localmente durante la descarga. Reintenta para revisar la versión de la nube.' };
        }
        if (matrix && classifyTariffMatrix(matrix) === 'retired_factory') {
          // La organización guarda una matriz de fábrica anterior sin tocar: se calcula con la vigente y no se escribe
          // en el servidor; Ajustes → Tarifas ofrece subirla con una acción explícita.
          const { resolutionCode, effectiveDate } = matrix;
          set({ ...SYNCED, tariffMatrix: DEFAULT_RD_TARIFF_MATRIX, organizationTariffOutdated: { resolutionCode, effectiveDate } });
          return {
            success: true,
            message: `La organización guarda el pliego de fábrica anterior (${resolutionCode}). Se usa el vigente (${DEFAULT_RD_TARIFF_MATRIX.resolutionCode}); súbelo a la nube para actualizar el de la organización.`,
          };
        }
        set({ ...SYNCED, tariffMatrix: matrix ? normalizeStoredTariffMatrix(matrix) : DEFAULT_RD_TARIFF_MATRIX });
        return { success: true, message: matrix ? 'Pliego tarifario actualizado desde la nube' : 'La nube no tiene un pliego personalizado. Se usa el pliego base de referencia; confirma su vigencia.' };
      },
      options,
    ),
  };
};
