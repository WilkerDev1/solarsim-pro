// Contract for agent tools implemented directly against the store (beyond the legacy assistant planners).
import type { AgentSource } from '../../../shared/agentTools/types';
import { readOnlyMessage } from '../session/cloudAccess';
import type { AgentCard } from '../../../shared/agentCards';
import type { AgentActivityEntry, AgentChange } from '../../store/slices/agentSlice';
import { useSimulationStore } from '../../store/useSimulationStore';
import { isWriterRole } from '../../../shared/permissions';
import { canEditCommercial } from '../proposals/commercial';
import { visibleAssistantEquipment, visibleAssistantProjects } from '../assistant/tools';

export interface AgentToolContext {
  source: AgentSource;
  /** Workspace/session owner captured when the request started; a change invalidates the call. */
  owner: string;
  clientLabel?: string;
  signal?: AbortSignal;
  /** Turno del asistente y número de llamada (F3a): idempotencia y «deshacer todo el turno». */
  turnId?: string;
  callId?: string;
  /** Lo que escribió el usuario en este turno y la respuesta anterior del asistente: para comprobar lo que de verdad pidió. */
  userText?: string;
  previousReply?: string;
}

export interface NativeExecution {
  targetId: string;
  data?: unknown;
  cards?: AgentCard[];
  undo?: AgentActivityEntry['undo'];
  /** Cambios tal como quedaron al aplicar (antes → después reales); sustituyen a los de la preparación en el registro. */
  changes?: AgentChange[];
  subject?: AgentActivityEntry['subject'];
  /** Turno y clave del paso en el diario de deshacer (F3a), para que `undo_change` encuentre el cambio. */
  activity?: Pick<AgentActivityEntry, 'turnId' | 'editKey'>;
  /** El efecto termina en la red: se resuelve con el motivo si falló, o con nada si se hizo. Hasta entonces, «en curso». */
  settled?: Promise<string | undefined>;
}

/** A mutation prepared by a tool. `execute` revalidates everything because confirmation may happen minutes later. */
export interface NativePlan {
  title: string;
  changes: AgentChange[];
  targetType: 'project' | 'equipment' | 'client';
  /** Solo puede esperar una con esta clave (misma herramienta): al preparar otra, la anterior queda rechazada. */
  replacesPending?: string;
  execute(): NativeExecution;
}

export interface NativeResult {
  data?: unknown;
  cards?: AgentCard[];
  plan?: NativePlan;
}

/** Preparation may be async (e.g. reading a PDF); `execute` stays synchronous so confirmation can apply it immediately. */
export type NativeHandler = (args: Record<string, any>, ctx: AgentToolContext) => NativeResult | Promise<NativeResult>;

export const store = () => useSimulationStore.getState();
/**
 * Huella de un valor para saber si cambió: JSON canónico, con las claves de cada objeto ordenadas por punto de código (no
 * `localeCompare`) y los arreglos en su orden. Al sincronizar, PostgreSQL JSONB reordena las claves y el ACK o el pull
 * sustituyen al objeto local con los mismos valores: la huella no debe cambiar por eso. `undefined` cuenta como ausente
 * (igual que en JSON) y `null` no.
 */
export const fingerprint = (value: unknown): string =>
  JSON.stringify(value ?? null, (_key, current) =>
    current && typeof current === 'object' && !Array.isArray(current)
      ? Object.fromEntries(Object.keys(current as Record<string, unknown>).sort().map((k) => [k, (current as Record<string, unknown>)[k]]))
      : current,
  );
/**
 * ¿`current` sigue siendo lo que guardó la huella `stored`? Se recanoniza la guardada: las persistidas antes de la huella
 * canónica (JSON con el orden de claves de entonces) siguen valiendo. Una huella ilegible nunca coincide.
 */
export const matchesFingerprint = (stored: string, current: unknown): boolean => {
  try {
    return fingerprint(JSON.parse(stored)) === fingerprint(current);
  } catch {
    return false;
  }
};

export function canWriteWorkspace(): boolean {
  const s = store();
  const user = s.syncSettings.currentUser;
  return user ? !!s.syncSettings.authToken && isWriterRole(user.role) : s.workspaceScope === 'local';
}

/** Motivo de `canWriteWorkspace() === false`: sesión expirada o rol de solo lectura. */
export const workspaceReadOnlyMessage = (): string => readOnlyMessage(store().syncSettings);

export function findVisibleProject(id: string) {
  const project = visibleAssistantProjects().find((p) => p.id === id);
  if (!project) throw new Error('Propuesta no disponible en este espacio.');
  return project;
}

/** Writer role, same organization, not trashed and not in conflict. */
export function requireEditableProject(id: string) {
  const project = findVisibleProject(id);
  // El motivo exacto: con uno genérico el asistente mandaba a un LECTOR a revisar la papelera o a duplicar la propuesta.
  if (!canWriteWorkspace()) throw new Error(workspaceReadOnlyMessage());
  if (!canEditCommercial(project, store().syncSettings))
    throw new Error('Esta propuesta no admite cambios: revisa permisos, papelera o conflictos pendientes.');
  return project;
}

export function findVisibleEquipment(id: string) {
  const item = visibleAssistantEquipment().find((e) => e.id === id);
  if (!item) throw new Error('Equipo no disponible en este espacio.');
  return item;
}

export const proposalCard = (p: { id: string; status?: string; commercial?: { status?: string }; client: { name: string; projectId?: string } }): AgentCard => ({
  type: 'proposal', id: p.id, title: p.client.name, detail: p.client.projectId, status: p.status, commercialStatus: p.commercial?.status,
});

export const PROJECT_SECTIONS = ['client', 'specs', 'rates', 'financials', 'monthlyConsumption', 'consumptionEstimate', 'customization'] as const;
export const pickFields = (source: object, keys: readonly string[]) =>
  Object.fromEntries(keys.map((k) => [k, structuredClone((source as Record<string, unknown>)[k])]));
