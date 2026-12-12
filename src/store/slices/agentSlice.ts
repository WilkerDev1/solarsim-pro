import type { SimulationSlice } from '../types';
import type { AgentSource, AgentToolKind } from '../../../shared/agentTools/types';
import { compactAgentActivity } from '../agentActivity/compactActivity';

export type AgentPolicyLevel = 'allow' | 'confirm' | 'deny';
export interface AgentSourcePolicy {
  read: 'allow' | 'deny';
  draft: AgentPolicyLevel;
  /** Catalog, prices, deletions and commercial status. `allow` is the explicit "bypass" mode: no confirmation, validations and undo stay. */
  guarded: AgentPolicyLevel;
}
/**
 * Perfil del asistente de la app (F3b, ADR 0010). `live-edit`: lo que ocurre dentro de una propuesta (campos, equipos,
 * precios, margen, descuentos y extras, también un costo de equipo dictado por el usuario o su hoja) se aplica al momento
 * con diff y deshacer; `confirm-manual-prices` (el control estricto, apagado de fábrica desde 2.11.1): igual, salvo que un
 * costo de equipo escrito a mano espera confirmación; `confirm`: todos los precios piden confirmación. Solo lo lee la fuente `app-assistant`; los agentes externos nunca lo heredan.
 * Lo decide `decideAgentToolPermission` (src/features/agentTools/permissionProfile.ts).
 */
export type AppAssistantProfile = 'live-edit' | 'confirm-manual-prices' | 'confirm';

/** `internal` = in-app assistants; `external` = agents connected through the local MCP server. */
export interface AgentPolicy {
  internal: AgentSourcePolicy;
  external: AgentSourcePolicy;
  appAssistantProfile: AppAssistantProfile;
  /**
   * «Anexar archivos sin pedir confirmación» (apagado de fábrica): con él, el asistente de la app aplica al momento
   * `attach_file_to_proposal`, con actividad y deshacer. Solo lo lee la fuente `app-assistant` y manda sobre él la preferencia
   * de «Borradores» y «Cambios sensibles» de este equipo (`decideAgentToolPermission`).
   */
  appAssistantAttachWithoutConfirm: boolean;
}
export type AgentPolicySource = 'internal' | 'external';

export const DEFAULT_AGENT_POLICY: AgentPolicy = {
  internal: { read: 'allow', draft: 'allow', guarded: 'confirm' },
  external: { read: 'allow', draft: 'allow', guarded: 'confirm' },
  appAssistantProfile: 'live-edit',
  appAssistantAttachWithoutConfirm: false,
};

export function normalizeAgentPolicy(value: Partial<AgentPolicy> | undefined): AgentPolicy {
  const one = (raw: Partial<AgentSourcePolicy> | undefined, fallback: AgentSourcePolicy): AgentSourcePolicy => ({
    read: raw?.read === 'deny' ? 'deny' : 'allow',
    draft: raw?.draft === 'confirm' || raw?.draft === 'deny' ? raw.draft : fallback.draft,
    guarded: raw?.guarded === 'allow' || raw?.guarded === 'deny' ? raw.guarded : 'confirm',
  });
  return {
    internal: one(value?.internal, DEFAULT_AGENT_POLICY.internal), external: one(value?.external, DEFAULT_AGENT_POLICY.external),
    // Lo guardado antes de F3b no tiene el campo: edición en vivo (decisión nº 4); solo `confirm` explícito la apaga.
    appAssistantProfile: value?.appAssistantProfile === 'confirm' || value?.appAssistantProfile === 'confirm-manual-prices' ? value.appAssistantProfile : 'live-edit',
    // Privacidad del entregable: solo un `true` explícito quita la confirmación del anexo.
    appAssistantAttachWithoutConfirm: value?.appAssistantAttachWithoutConfirm === true,
  };
}

export const agentPolicyKey = (source: AgentSource): AgentPolicySource => (source === 'mcp' ? 'external' : 'internal');

export interface AgentChange {
  label: string;
  value: string;
}

export interface AgentActivityEntry {
  id: string;
  at: string;
  source: AgentSource;
  clientLabel?: string;
  tool: string;
  kind: AgentToolKind;
  targetType: 'project' | 'equipment' | 'client';
  targetId: string;
  title: string;
  changes: AgentChange[];
  /** Propuesta afectada (cambios de textos del documento), con la marca de «no era la abierta» al aplicarlos. */
  subject?: { proposalId: string; label: string; outsideOpen: boolean };
  status: 'applied' | 'undone';
  /** Turno del asistente que hizo el cambio (F3a): «deshacer todo el turno». */
  turnId?: string;
  /** Clave del paso en el diario de deshacer de la propuesta (`coalesceKey` del registro), si quedó uno. */
  editKey?: string;
  /**
   * `fields` (default): restore the touched sections if they still match the fingerprint taken right after the change;
   * `fields` lists them so absent values survive JSON persistence.
   * `trash`: the agent created the proposal, so undo moves it to the trash. `restore`: the agent trashed it, undo restores it.
   * `catalog`: a batch over several catalog items (scanned price list or datasheet); `before` is a `CatalogBatchBefore`
   * (`features/agentTools/catalogBatchUndo.ts`) and undo is all-or-nothing.
   */
  undo?: {
    op?: 'fields' | 'trash' | 'restore' | 'catalog';
    before: Record<string, unknown>;
    fields?: string[];
    /** Resumen de las secciones tras el cambio (`digestFingerprint`), nunca su contenido; lo heredado se resume al hidratar. */
    afterFingerprint: string;
    /** Registros de precio (ADR 0006) que creó un cambio explícito de catálogo: deshacer los anula. */
    priceObservationIds?: string[];
  };
}

export type PendingAgentActionStatus = 'pending' | 'applied' | 'rejected' | 'expired' | 'failed';
export interface PendingAgentAction {
  id: string;
  source: AgentSource;
  clientLabel?: string;
  tool: string;
  kind: AgentToolKind;
  title: string;
  changes: AgentChange[];
  /** Opaque, revalidated plan (features/assistant AssistantAction). */
  plan: unknown;
  createdAt: string;
  expiresAt: string;
  status: PendingAgentActionStatus;
  error?: string;
  activityId?: string;
  /** Aplicada, pero su efecto sigue en la red (revocar un enlace): aún no se puede dar por hecha. */
  running?: boolean;
}

export interface AgentActionResult {
  success: boolean;
  error?: string;
  activityId?: string;
  /** Ver `NativeExecution.settled`. */
  settled?: Promise<string | undefined>;
  /** No se intentó: la puerta tiene parada la app (`accessHold`). La acción sigue esperando su confirmación. */
  held?: true;
}

/** Apply/undo live in features/agentTools (they need the planners); the store only delegates to them. */
export interface AgentRuntime {
  apply(action: PendingAgentAction): AgentActionResult;
  undo(entry: AgentActivityEntry): AgentActionResult;
}
let runtime: AgentRuntime | undefined;
export function installAgentRuntime(next: AgentRuntime) {
  runtime = next;
}

export const MAX_AGENT_ACTIVITY = 300;
const MAX_PENDING = 50;
const newId = () => globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;

export interface AgentSlice {
  agentPolicy: AgentPolicy;
  agentActivity: AgentActivityEntry[];
  pendingAgentActions: PendingAgentAction[];
  setAgentPolicy: (patch: Partial<AgentPolicy>) => void;
  recordAgentActivity: (entry: Omit<AgentActivityEntry, 'id' | 'at' | 'status'>) => string;
  queueAgentAction: (action: Omit<PendingAgentAction, 'createdAt' | 'expiresAt' | 'status'>) => void;
  confirmAgentAction: (id: string) => AgentActionResult;
  rejectAgentAction: (id: string) => void;
  undoAgentActivity: (id: string) => AgentActionResult;
}

export const createAgentSlice: SimulationSlice<AgentSlice> = (set, get) => {
  const patchPending = (id: string, patch: Partial<PendingAgentAction>) =>
    set((s) => ({ pendingAgentActions: s.pendingAgentActions.map((a) => (a.id === id ? { ...a, ...patch } : a)) }));
  return {
    agentPolicy: DEFAULT_AGENT_POLICY,
    agentActivity: [],
    pendingAgentActions: [],
    setAgentPolicy: (patch) => set((s) => ({ agentPolicy: normalizeAgentPolicy({ ...s.agentPolicy, ...patch }) })),
    recordAgentActivity: (entry) => {
      const id = newId();
      set((s) => ({ agentActivity: compactAgentActivity([{ ...entry, id, at: new Date().toISOString(), status: 'applied' as const }, ...s.agentActivity].slice(0, MAX_AGENT_ACTIVITY)) }));
      return id;
    },
    queueAgentAction: (action) => {
      const now = Date.now();
      set((s) => ({
        pendingAgentActions: [
          { ...action, createdAt: new Date(now).toISOString(), expiresAt: new Date(now + 10 * 60_000).toISOString(), status: 'pending' as const },
          ...s.pendingAgentActions.filter((a) => a.id !== action.id),
          // Lo que sigue en la red no sale de la cola: su tarjeta espera el resultado.
        ].filter((a, i) => i < MAX_PENDING || ('running' in a && a.running)),
      }));
    },
    confirmAgentAction: (id) => {
      const action = get().pendingAgentActions.find((a) => a.id === id);
      if (!action || action.status !== 'pending') return { success: false, error: 'La acción ya no está disponible; pide al agente que la prepare de nuevo.' };
      if (Date.parse(action.expiresAt) < Date.now()) {
        patchPending(id, { status: 'expired' });
        return { success: false, error: 'La acción caducó. Pide al agente que la prepare de nuevo.' };
      }
      if (!runtime) return { success: false, error: 'Agentes no disponibles.' };
      const result = runtime.apply(action);
      if (result.held) return result;
      patchPending(id, result.success ? { status: 'applied', activityId: result.activityId, ...(result.settled ? { running: true } : {}) } : { status: 'failed', error: result.error });
      void result.settled?.then((error) => {
        patchPending(id, error ? { status: 'failed', error, running: false } : { running: false });
        // La actividad solo guarda lo que pasó; si entretanto se cambió de organización, la entrada está en el espacio archivado.
        if (!error) return;
        const without = (entries: AgentActivityEntry[]) => entries.filter((a) => a.id !== result.activityId);
        set((s) => ({
          agentActivity: without(s.agentActivity),
          organizationWorkspaces: Object.fromEntries(Object.entries(s.organizationWorkspaces).map(([scope, workspace]) =>
            [scope, workspace.agentActivity?.some((a) => a.id === result.activityId) ? { ...workspace, agentActivity: without(workspace.agentActivity) } : workspace])),
        }));
      });
      return result;
    },
    rejectAgentAction: (id) => {
      const action = get().pendingAgentActions.find((a) => a.id === id);
      if (action?.status === 'pending') patchPending(id, { status: 'rejected' });
    },
    undoAgentActivity: (id) => {
      const entry = get().agentActivity.find((a) => a.id === id);
      if (!entry || entry.status !== 'applied' || !entry.undo) return { success: false, error: 'Este cambio no se puede deshacer.' };
      if (!runtime) return { success: false, error: 'Agentes no disponibles.' };
      const result = runtime.undo(entry);
      if (result.success)
        set((s) => ({ agentActivity: s.agentActivity.map((a) => (a.id === id ? { ...a, status: 'undone' as const } : a)) }));
      return result;
    },
  };
};
